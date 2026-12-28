import { describe, expect, it } from "vitest";
import {
  contentSize,
  createAtom,
  createDocument,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  DEFAULT_SECTION_PROPS,
  resolvePos,
  type TableNode,
} from "../../src/l0-model/index.ts";
import { commitSelectionWrite } from "../../src/l2-selection/index.ts";
import { evaluateCommandStates, executeCommand } from "../../src/l3-commands/index.ts";
import type { EngineStateSnapshot } from "../../src/l4-arbitration/index.ts";
import {
  DEFAULT_EDITOR_FONT_FAMILY,
  DETERMINISTIC_TEXT_MEASURER,
  hitTestPagePoint,
  layoutDocument,
  layoutPageHeaderFooterBands,
  queryCaretGeometry,
  querySelectionRects,
  type ResolvedFontStyle,
  resolveEffectiveSubflow,
  resolveFragmentFontSpec,
  resolveTextUnitRange,
  stepVerticalCaret,
  type TextMeasurer,
  toCssFontString,
} from "../../src/l8-layout/index.ts";
import { computePageViewPlacements, paintFormOfSelectionRects } from "../../src/l9-view/index.ts";

function makeState(
  doc: ReturnType<typeof createDocument>,
  anchor = 1,
  head = anchor,
): EngineStateSnapshot {
  return {
    revision: 0,
    doc,
    annotations: [],
    selection: commitSelectionWrite(doc, { kind: "text", anchor, head }, "local_command"),
  };
}

/**
 * Custom kerning-non-additive proportional TextMeasurer:
 * - width("AV") < width("A") + width("V") (negative kerning -4px)
 * - astral characters (surrogate pairs) have width 18px
 * - scales cleanly with fontSizePx & bold
 */
function createKerningProportionalMeasurer(measurerId = "kerning-prop-v1"): TextMeasurer {
  const charW = (cp: number, style: ResolvedFontStyle): number => {
    const scale = style.fontSizePx / 14;
    const boldMul = style.fontWeight >= 700 ? 1.1 : 1;
    let base: number;
    if (cp > 0xffff) base = 18;
    else if (cp > 0x2e7f) base = 16;
    else if (cp === 0x69 || cp === 0x6c)
      base = 4.5; // 'i', 'l'
    else if (cp === 0x57 || cp === 0x4d)
      base = 13; // 'W', 'M'
    else base = 9;
    return base * scale * boldMul;
  };

  const measurePrefixes = (text: string, style: ResolvedFontStyle): readonly number[] => {
    const scale = style.fontSizePx / 14;
    const prefixes = new Array<number>(text.length + 1);
    prefixes[0] = 0;
    let acc = 0;
    let prevCp = -1;
    let i = 0;
    while (i < text.length) {
      const cp = text.codePointAt(i)!;
      const step = cp > 0xffff ? 2 : 1;
      const prevAcc = acc;
      let adv = charW(cp, style);
      // Kerning pair "AV" or "VA": reduce advance by 4px * scale
      if ((prevCp === 0x41 && cp === 0x56) || (prevCp === 0x56 && cp === 0x41)) {
        adv = Math.max(2, adv - 4 * scale);
      }
      acc += adv;
      if (step === 2) {
        prefixes[i + 1] = prevAcc;
        prefixes[i + 2] = acc;
      } else {
        prefixes[i + 1] = acc;
      }
      prevCp = cp;
      i += step;
    }
    return prefixes;
  };

  return {
    measurerId,
    measureWidth(text, style) {
      const p = measurePrefixes(text, style);
      return Math.ceil(p[text.length] ?? 0);
    },
    measurePrefixes,
  };
}

describe("L3 Extended Editing Commands (12 new commands)", () => {
  it("toggle_italic & toggle_underline update storedMarks on empty caret, MarkStep on range, and evaluateCommandStates", () => {
    const doc = createDocument([createParagraph([createText("Hello")])]);
    let state = makeState(doc, 1, 1);

    const rItalicCaret = executeCommand(state, "toggle_italic");
    expect(rItalicCaret.status).toBe("selection_only");
    if (rItalicCaret.status !== "selection_only") return;
    state = rItalicCaret.nextState;
    expect(state.selection.storedMarks).toContain("italic");
    expect(evaluateCommandStates(state).items.toggle_italic.active).toBe(true);
    expect(evaluateCommandStates(state).items.toggle_underline.active).toBe(false);

    const rUnderCaret = executeCommand(state, "toggle_underline");
    expect(rUnderCaret.status).toBe("selection_only");
    if (rUnderCaret.status !== "selection_only") return;
    state = rUnderCaret.nextState;
    expect(state.selection.storedMarks).toEqual(["italic", "underline"]);
    expect(evaluateCommandStates(state).items.toggle_underline.active).toBe(true);

    // Range mark application & removal
    const rangeState = makeState(doc, 1, 6);
    const rApplyItalic = executeCommand(rangeState, "toggle_italic");
    expect(rApplyItalic.status).toBe("executed");
    if (rApplyItalic.status !== "executed") return;
    expect(evaluateCommandStates(rApplyItalic.nextState).items.toggle_italic.active).toBe(true);

    const rApplyUnder = executeCommand(rApplyItalic.nextState, "toggle_underline");
    expect(rApplyUnder.status).toBe("executed");
    if (rApplyUnder.status !== "executed") return;
    expect(evaluateCommandStates(rApplyUnder.nextState).items.toggle_underline.active).toBe(true);

    const rRemoveItalic = executeCommand(rApplyUnder.nextState, "toggle_italic");
    expect(rRemoveItalic.status).toBe("executed");
    if (rRemoveItalic.status !== "executed") return;
    expect(evaluateCommandStates(rRemoveItalic.nextState).items.toggle_italic.active).toBe(false);
    expect(evaluateCommandStates(rRemoveItalic.nextState).items.toggle_underline.active).toBe(true);
  });

  it("insert_hard_break & insert_num_pages insert atoms and respect blockedOnForwardMixedTable", () => {
    const doc = createDocument([createParagraph([createText("AB")])]);
    const state = makeState(doc, 2, 2);

    const rBreak = executeCommand(state, "insert_hard_break");
    expect(rBreak.status).toBe("executed");
    if (rBreak.status !== "executed") return;
    const layout = layoutDocument(rBreak.nextState.doc);
    expect(layout.pages[0]!.lines.length).toBe(2);

    const rNum = executeCommand(rBreak.nextState, "insert_num_pages");
    expect(rNum.status).toBe("executed");
    if (rNum.status !== "executed") return;
    const p0 = rNum.nextState.doc.children[0]!;
    expect(p0.kind).toBe("paragraph");
    if (p0.kind === "paragraph") {
      expect(p0.children.some((c) => c.kind === "num_pages")).toBe(true);
    }

    // Forward mixed selection from paragraph start into partial table is denied for both
    const mixedDoc = createDocument([
      createParagraph([createText("Intro")]),
      createTable([
        createTableRow([createTableCell([createParagraph([createText("R1")])])]),
        createTableRow([createTableCell([createParagraph([createText("R2")])])]),
      ]),
      createParagraph([]),
    ]);
    // anchor=1 (para start), head=11 (inside first row cell)
    const mixedState = makeState(mixedDoc, 1, 11);
    const dBreak = executeCommand(mixedState, "insert_hard_break");
    expect(dBreak.status).toBe("denied");
    if (dBreak.status === "denied") {
      expect(dBreak.denialCode).toBe("MIXED_FORWARD_TABLE_ROW_REJECTED");
    }
    const dNum = executeCommand(mixedState, "insert_num_pages");
    expect(dNum.status).toBe("denied");
    if (dNum.status === "denied") {
      expect(dNum.denialCode).toBe("MIXED_FORWARD_TABLE_ROW_REJECTED");
    }
  });

  it("set_paragraph_align, set_heading_level, and toggle_list update attrs and L8 geometry", () => {
    const doc = createDocument([
      createParagraph([createText("Title")]),
      createParagraph([createText("Item 1")]),
    ]);
    let state = makeState(doc, 1, 1);

    const rAlign = executeCommand(state, "set_paragraph_align", { align: "center" });
    expect(rAlign.status).toBe("executed");
    if (rAlign.status !== "executed") return;
    state = rAlign.nextState;

    const rH1 = executeCommand(state, "set_heading_level", { level: 1 });
    expect(rH1.status).toBe("executed");
    if (rH1.status !== "executed") return;
    state = rH1.nextState;
    expect(evaluateCommandStates(state).items.set_heading_level.active).toBe(true);

    const layoutH1 = layoutDocument(state.doc);
    const h1Line = layoutH1.pages[0]!.lines[0]!;
    expect(h1Line.outlineLevel).toBe(1);
    expect(h1Line.align).toBe("center");
    expect(h1Line.height).toBe(32);
    expect(h1Line.x).toBeGreaterThan(layoutH1.pages[0]!.marginLeft);
    expect(h1Line.fragments[0]!.x).toBeGreaterThan(layoutH1.pages[0]!.marginLeft);

    const rClearH = executeCommand(state, "set_heading_level", { level: 0 });
    expect(rClearH.status).toBe("executed");
    if (rClearH.status !== "executed") return;
    state = rClearH.nextState;
    expect(evaluateCommandStates(state).items.set_heading_level.active).toBe(false);

    const rRight = executeCommand(state, "set_paragraph_align", { align: "right" });
    expect(rRight.status).toBe("executed");
    if (rRight.status !== "executed") return;
    const layoutRight = layoutDocument(rRight.nextState.doc);
    const rightLine = layoutRight.pages[0]!.lines[0]!;
    const rightFrag = rightLine.fragments[0]!;
    const bodyRight = layoutRight.pages[0]!.pageWidth - layoutRight.pages[0]!.marginRight;
    expect(Math.abs(rightFrag.x + rightFrag.width - bodyRight)).toBeLessThanOrEqual(1);

    // toggle_list on range covering both paragraphs -> sets listNumId=2, then toggles off
    const bothState = makeState(state.doc, 1, contentSize(state.doc) - 1);
    const rListOn = executeCommand(bothState, "toggle_list", { listNumId: 2 });
    expect(rListOn.status).toBe("executed");
    if (rListOn.status !== "executed") return;
    expect(evaluateCommandStates(rListOn.nextState).items.toggle_list.active).toBe(true);
    const rListOff = executeCommand(rListOn.nextState, "toggle_list", { listNumId: 2 });
    expect(rListOff.status).toBe("executed");
    if (rListOff.status !== "executed") return;
    expect(evaluateCommandStates(rListOff.nextState).items.toggle_list.active).toBe(false);
  });

  it("insert_table & insert_table_row handle placement, colSpan budget, and denials cleanly", () => {
    const doc = createDocument([createParagraph([createText("Start")])]);
    let state = makeState(doc, 3, 3);

    // Outside table: insert_table_row is denied
    expect(evaluateCommandStates(state).items.insert_table_row.enabled).toBe(false);
    const dRowOutside = executeCommand(state, "insert_table_row");
    expect(dRowOutside.status).toBe("denied");
    if (dRowOutside.status === "denied") {
      expect(dRowOutside.denialCode).toBe("NO_TABLE_IN_CONTEXT");
    }

    // Insert clamped 2x3 table; caret lands inside cell (0,0)'s paragraph
    const rTable = executeCommand(state, "insert_table", { rows: 2, cols: 3 });
    expect(rTable.status).toBe("executed");
    if (rTable.status !== "executed") return;
    state = rTable.nextState;

    const tbl = state.doc.children[1] as TableNode;
    expect(tbl.kind).toBe("table");
    expect(tbl.children.length).toBe(2);
    expect(tbl.children[0]!.children.length).toBe(3);

    const $caret = resolvePos(state.doc, state.selection.from);
    expect($caret.parent.kind).toBe("paragraph");
    expect($caret.depth).toBe(4); // doc -> table -> row -> cell -> para

    // Inside table cell: nested insert_table is denied
    expect(evaluateCommandStates(state).items.insert_table.enabled).toBe(false);
    const dNested = executeCommand(state, "insert_table", { rows: 2, cols: 2 });
    expect(dNested.status).toBe("denied");
    if (dNested.status === "denied") {
      expect(dNested.denialCode).toBe("NESTED_TABLE_UNSUPPORTED");
    }

    // insert_table_row below & above
    const rRowBelow = executeCommand(state, "insert_table_row", { position: "below" });
    expect(rRowBelow.status).toBe("executed");
    if (rRowBelow.status !== "executed") return;
    const tblAfterBelow = rRowBelow.nextState.doc.children[1] as TableNode;
    expect(tblAfterBelow.children.length).toBe(3);
    expect(tblAfterBelow.children[1]!.children.length).toBe(3);

    const rRowAbove = executeCommand(rRowBelow.nextState, "insert_table_row", {
      position: "above",
    });
    expect(rRowAbove.status).toBe("executed");
    if (rRowAbove.status !== "executed") return;
    const tblAfterAbove = rRowAbove.nextState.doc.children[1] as TableNode;
    expect(tblAfterAbove.children.length).toBe(4);

    // Track changes & readOnly denials
    const tcDoc = createDocument([createParagraph([createText("TC")])], { trackRevisions: true });
    const tcRes = executeCommand(makeState(tcDoc, 1, 1), "insert_table");
    expect(tcRes.status).toBe("denied");
    if (tcRes.status === "denied") {
      expect(tcRes.denialCode).toBe("REVISION_STRUCTURAL_UNSUPPORTED");
    }

    const roDoc = createDocument([createParagraph([createText("RO")])], { readOnly: true });
    const roRes = executeCommand(makeState(roDoc, 1, 1), "toggle_italic");
    expect(roRes.status).toBe("denied");
    if (roRes.status === "denied") {
      expect(roRes.denialCode).toBe("READ_ONLY_DOCUMENT");
    }
  });

  it("insert_floating_box, add_annotation, and remove_annotation behave accurately", () => {
    const doc = createDocument([createParagraph([createText("Annotated text")])]);
    let state = makeState(doc, 1, 1);

    // insert_floating_box appends obstacle and realizes in L8
    const rFloat = executeCommand(state, "insert_floating_box", {
      id: "fl_1",
      width: 140,
      height: 84,
      offsetY: 4,
    });
    expect(rFloat.status).toBe("executed");
    if (rFloat.status !== "executed") return;
    state = rFloat.nextState;
    const layout = layoutDocument(state.doc);
    expect(layout.pages[0]!.floats.some((f) => f.id === "fl_1" && f.width === 140)).toBe(true);

    // Comment on empty selection -> ANNOTATION_RANGE_INVALID
    const dComment = executeCommand(state, "add_annotation", {
      annotationKind: "comment",
      text: "Invalid empty",
    });
    expect(dComment.status).toBe("denied");
    if (dComment.status === "denied") {
      expect(dComment.denialCode).toBe("ANNOTATION_RANGE_INVALID");
    }

    // Bookmark on empty selection -> succeeds
    const rBm = executeCommand(state, "add_annotation", {
      annotationKind: "bookmark",
      id: "bm_1",
    });
    expect(rBm.status).toBe("executed");
    if (rBm.status !== "executed") return;
    expect(rBm.nextState.annotations.some((a) => a.id === "bm_1" && a.kind === "bookmark")).toBe(
      true,
    );

    // Comment on non-empty range -> succeeds
    const rangeState: EngineStateSnapshot = {
      ...rBm.nextState,
      selection: commitSelectionWrite(
        rBm.nextState.doc,
        { kind: "text", anchor: 1, head: 10 },
        "local_command",
      ),
    };
    const rCmt = executeCommand(rangeState, "add_annotation", {
      annotationKind: "comment",
      id: "cmt_1",
      text: "Check wording",
    });
    expect(rCmt.status).toBe("executed");
    if (rCmt.status !== "executed") return;
    expect(
      rCmt.nextState.annotations.some((a) => a.id === "cmt_1" && a.text === "Check wording"),
    ).toBe(true);

    // Remove existing vs missing
    const rRm = executeCommand(rCmt.nextState, "remove_annotation", { id: "cmt_1" });
    expect(rRm.status).toBe("executed");
    if (rRm.status !== "executed") return;
    expect(rRm.nextState.annotations.some((a) => a.id === "cmt_1")).toBe(false);

    const rNoop = executeCommand(rRm.nextState, "remove_annotation", { id: "missing_id" });
    expect(rNoop.status).toBe("noop");
  });
});

describe("L8 Proportional TextMeasurer, HitTest, SelectionRects, VerticalCaret, TextUnits & L9 Projection", () => {
  it("resolves font specs, CSS strings, kerning non-additivity, surrogate pairs, and measurerId cache invalidation", () => {
    const h1Spec = resolveFragmentFontSpec([], 1);
    expect(h1Spec.fontSizePx).toBe(22);
    expect(h1Spec.fontWeight).toBe(700);
    expect(h1Spec.fontFamily).toBe(DEFAULT_EDITOR_FONT_FAMILY);
    expect(toCssFontString(h1Spec)).toContain("700 22px");

    const italicBody = resolveFragmentFontSpec(["italic"]);
    expect(italicBody.fontSizePx).toBe(14);
    expect(italicBody.fontStyle).toBe("italic");

    const kern = createKerningProportionalMeasurer("kern-1");
    expect(kern.measureWidth("AV", italicBody)).toBeLessThan(
      kern.measureWidth("A", italicBody) + kern.measureWidth("V", italicBody),
    );

    // Surrogate pair "𝐀𝐁" (UTF-16 length 4, 2 code points)
    const doc = createDocument([createParagraph([createText("AV𝐀𝐁")])]);
    const layoutDet = layoutDocument(doc, null, null, DETERMINISTIC_TEXT_MEASURER);
    expect(layoutDet.measurerId).toBe(DETERMINISTIC_TEXT_MEASURER.measurerId);

    // Switching measurer MUST invalidate cache & produce new geometry
    const layoutKern = layoutDocument(doc, layoutDet, null, kern);
    expect(layoutKern.measurerId).toBe("kern-1");
    expect(layoutKern).not.toBe(layoutDet);
    expect(layoutKern.pages[0]).not.toBe(layoutDet.pages[0]);

    // Same measurer & same doc returns cached snapshot ===
    expect(layoutDocument(doc, layoutKern, null, kern)).toBe(layoutKern);

    // Caret at mid-surrogate offset (pos 4 is between high/low surrogate of '𝐀' at rel 2..4) clamps cleanly to pos 3
    const cAt3 = queryCaretGeometry(layoutKern, 3, "forward", kern);
    const cAtMidSurrogate = queryCaretGeometry(layoutKern, 4, "forward", kern);
    const cAt5 = queryCaretGeometry(layoutKern, 5, "forward", kern);
    expect(cAtMidSurrogate.x).toBe(cAt3.x);
    expect(cAt5.x).toBeGreaterThan(cAt3.x);

    // Hit-testing midpoint between 'A' and 'V' resolves exact boundary
    const line = layoutKern.pages[0]!.lines[0]!;
    const hitA = hitTestPagePoint(layoutKern, 0, line.x + 1, line.y + 4, kern);
    expect(hitA.pos).toBe(1);
    const hitAfterAstral = hitTestPagePoint(layoutKern, 0, cAt5.x + 1, line.y + 4, kern);
    expect(hitAfterAstral.pos).toBe(5);

    // Header/Footer band threads custom measurer for {PAGE}/{NUMPAGES}
    const hfCatalog = {
      sections: [
        {
          slots: {
            "header:default": createDocument([
              createParagraph([createText("AV "), createAtom("page_number")]),
            ]),
          },
        },
      ],
    };
    const resHeader = resolveEffectiveSubflow(
      hfCatalog,
      [DEFAULT_SECTION_PROPS],
      0,
      0,
      1,
      "header",
    );
    const resFooter = resolveEffectiveSubflow(
      hfCatalog,
      [DEFAULT_SECTION_PROPS],
      0,
      0,
      1,
      "footer",
    );
    const hfDet = layoutPageHeaderFooterBands(
      layoutDet.pages[0]!,
      resHeader,
      resFooter,
      1,
      DETERMINISTIC_TEXT_MEASURER,
    );
    const hfKern = layoutPageHeaderFooterBands(layoutKern.pages[0]!, resHeader, resFooter, 1, kern);
    expect(hfKern.header.lines[0]!.fragments[0]!.width).not.toBe(
      hfDet.header.lines[0]!.fragments[0]!.width,
    );
  });

  it("computes discontiguous mixed LTR/RTL selection rects, empty paragraph rects, and L9 screen clipping", () => {
    const doc = createDocument([
      createParagraph([createText("Hello שלום World")]),
      createParagraph([]),
      createParagraph([createText("Tail")]),
    ]);
    const layout = layoutDocument(doc);

    // Select from inside "Hello" (pos 3) across "שלום" into "World" (pos 11):
    // In visual order "Hello " [RTL "שלום"] " World", partial RTL + LTR produces discontiguous rects!
    const bidiRects = querySelectionRects(layout, 3, 10);
    expect(bidiRects.length).toBeGreaterThanOrEqual(2);

    // Select across empty paragraph -> includes 6px indicator rect on line 2
    const fullRects = querySelectionRects(layout, 1, contentSize(doc) - 1);
    expect(fullRects.some((r) => r.width === 6)).toBe(true);

    // L9 projection in both normal & hidePageWhitespace modes
    const stackNormal = computePageViewPlacements(layout, {
      hidePageWhitespace: false,
      pageGap: 24,
    });
    const screenNormal = paintFormOfSelectionRects(layout, stackNormal, 1, contentSize(doc) - 1);
    expect(screenNormal.length).toBe(fullRects.length);
    for (const sr of screenNormal) {
      expect(sr.width).toBeGreaterThan(0);
      expect(sr.height).toBeGreaterThan(0);
    }

    const stackCropped = computePageViewPlacements(layout, {
      hidePageWhitespace: true,
      pageGap: 24,
    });
    const screenCropped = paintFormOfSelectionRects(layout, stackCropped, 1, contentSize(doc) - 1);
    expect(screenCropped.length).toBe(fullRects.length);
    expect(screenCropped[0]!.screenY).toBeLessThan(screenNormal[0]!.screenY);
  });

  it("stepVerticalCaret preserves sticky goalColumnX across empty lines and page breaks", () => {
    const doc = createDocument(
      [
        createParagraph([createText("First line with plenty of text here")]),
        createParagraph([]),
        createParagraph([createText("Third line with plenty of text here")]),
      ],
      {
        sectionProps: {
          ...DEFAULT_SECTION_PROPS,
          pageHeight: 170,
          marginTop: 50,
          marginBottom: 50,
        },
      },
    );
    const layout = layoutDocument(doc);
    // Start near column 18 on line 1
    const startPos = 18;
    const startX = queryCaretGeometry(layout, startPos, "forward").x;

    // Step down onto empty line 2 -> pos lands on empty line, retainedGoalX === startX
    const step1 = stepVerticalCaret(layout, startPos, "down", null);
    expect(step1.retainedGoalX).toBe(startX);

    // Step down again onto line 3 (possibly on page 2) -> lands near startX!
    const step2 = stepVerticalCaret(layout, step1.pos, "down", step1.retainedGoalX);
    expect(step2.retainedGoalX).toBe(startX);
    const landedX = queryCaretGeometry(layout, step2.pos, step2.affinity).x;
    expect(Math.abs(landedX - startX)).toBeLessThanOrEqual(10);

    // Step back up twice returns near startPos
    const up1 = stepVerticalCaret(layout, step2.pos, "up", step2.retainedGoalX, step2.affinity);
    const up2 = stepVerticalCaret(layout, up1.pos, "up", up1.retainedGoalX, up1.affinity);
    expect(Math.abs(up2.pos - startPos)).toBeLessThanOrEqual(1);
  });

  it("resolveTextUnitRange resolves CJK chars, Latin identifiers, punctuation runs, atoms, and paragraphs", () => {
    const doc = createDocument([
      createParagraph([createText("hello_world123... 中文测试 "), createAtom("page_number")]),
    ]);
    // Content starts at pos 1:
    // "hello_world123" -> [1..15)
    // "..." -> [15..18)
    // " " -> [18..19)
    // "中" -> [19..20)
    // "文" -> [20..21)
    // page_number -> [24..25)
    expect(resolveTextUnitRange(doc, 5, "word")).toEqual({ from: 1, to: 15 });
    expect(resolveTextUnitRange(doc, 16, "word")).toEqual({ from: 15, to: 18 });
    expect(resolveTextUnitRange(doc, 19, "word")).toEqual({ from: 19, to: 20 });
    expect(resolveTextUnitRange(doc, 24, "word")).toEqual({ from: 24, to: 25 });
    expect(resolveTextUnitRange(doc, 5, "paragraph")).toEqual({ from: 1, to: 25 });
  });
});
