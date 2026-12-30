import { describe, expect, it } from "vitest";
import { parseHtmlClipboardFragment } from "../../src/adapters/codecs/index.ts";
import {
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  DEFAULT_SECTION_PROPS,
  extractPlainText,
} from "../../src/l0-model/index.ts";
import {
  DocumentEngineCoordinator,
  type FormatPainterEvent,
  type FormatPainterMode,
  stepFormatPainterStatechart,
} from "../../src/l1-input/index.ts";
import { commitSelectionWrite } from "../../src/l2-selection/index.ts";
import { evaluateCommandAdmission, sealTransaction } from "../../src/l4-arbitration/index.ts";
import { Mapping, Slice, StepMap } from "../../src/l5-step/index.ts";
import { AuthoritativeCollabServer } from "../../src/l7-collab/index.ts";
import { layoutDocument } from "../../src/l8-layout/index.ts";
import { buildTaggedDoc, tatom, tcell, tp, trow, ttable } from "../helpers/doc-dsl.ts";
import {
  asUtf8ByteOffset,
  asUtf16Offset,
  utf8BytesFromUtf16Offset,
  utf16OffsetFromUtf8Bytes,
} from "../helpers/utf8-encoding.ts";

describe("Vertical Seam Contracts & Blind-Review Ratchets (L0-L9)", () => {
  it("Domain 05 R3: Enter at the start of a leading table's first cell inserts an empty paragraph BEFORE the table", () => {
    const built = buildTaggedDoc([
      ttable(
        trow([tcell(tp("<a>Header A")), tcell(tp("Header B"))]),
        trow([tcell(tp("Cell 1")), tcell(tp("Cell 2"))]),
      ),
    ]);

    const engine = new DocumentEngineCoordinator(built.doc, built.annotations);
    engine.setSelection({ kind: "text", anchor: built.tags.a!, head: built.tags.a! });

    const out = engine.dispatchCommand("enter_key");
    expect(out.status).toBe("executed");

    const nextDoc = engine.getState().doc;
    expect(nextDoc.children[0]?.kind).toBe("paragraph");
    expect(nextDoc.children[1]?.kind).toBe("table");
    expect(engine.getState().selection.from).toBe(1);
  });

  it("Domain 03 §2.1: Find-and-replace clamps partially overlapping bookmark end before replacement text", () => {
    const built = buildTaggedDoc([tp("Prefix <bm:b1>Hello<a> World</bm:b1><b> Suffix")]);
    const state = {
      revision: 0,
      doc: built.doc,
      annotations: built.annotations,
      selection: built.selection,
    };

    const sealed = sealTransaction({
      before: state,
      commandId: "insert_text",
      historyCoalesce: false,
      isFindReplace: true,
      draftSteps: [
        {
          kind: "replace",
          from: built.tags.a!,
          to: built.tags.b!,
          slice: new Slice([createText("REPLACED")], 0, 0),
        },
      ],
    });

    expect(sealed.ok).toBe(true);
    if (sealed.ok) {
      const bm = sealed.transaction.after.annotations.find((a) => a.id === "b1")!;
      expect(bm.end).toBe(built.tags.a!);
    }
  });

  it("L8 BreakToken Table Pagination + Nested Table Support: splits tall table with repeated header and renders nested table", () => {
    const shortPage = {
      ...DEFAULT_SECTION_PROPS,
      pageWidth: 460,
      pageHeight: 190,
      marginTop: 30,
      marginBottom: 30,
      marginLeft: 30,
      marginRight: 30,
    };

    const nestedTable = createTable([
      createTableRow([createTableCell([createParagraph([createText("NestedCell")])])]),
    ]);

    const rows = [
      createTableRow(
        [
          createTableCell([createParagraph([createText("ColA")])]),
          createTableCell([createParagraph([createText("ColB")])]),
        ],
        { isHeader: true },
      ),
      createTableRow([
        createTableCell([nestedTable]),
        createTableCell([createParagraph([createText("Row_1_B")])]),
      ]),
      ...Array.from({ length: 5 }, (_, i) =>
        createTableRow([
          createTableCell([createParagraph([createText(`Row_${i + 2}_A`)])]),
          createTableCell([createParagraph([createText(`Row_${i + 2}_B`)])]),
        ]),
      ),
    ];

    const built = buildTaggedDoc([tp("Intro")], { sectionProps: shortPage });
    const docWithTable = {
      ...built.doc,
      children: [...built.doc.children, createTable(rows)],
    };

    const layout = layoutDocument(docWithTable, null, null);
    expect(layout.pages.length).toBeGreaterThanOrEqual(2);
    expect(layout.pages[0]?.outgoingBreakToken).not.toBeNull();

    const allTexts = layout.pages.flatMap((p) =>
      p.lines.flatMap((l) => l.fragments.map((f) => f.text)),
    );
    expect(allTexts).toContain("NestedCell");

    const page2RepeatedHeaders = layout.pages[1]!.lines.filter((l) => l.isRepeatedTableHeader);
    expect(page2RepeatedHeaders.length).toBeGreaterThan(0);
    expect(page2RepeatedHeaders[0]?.fragments[0]?.text).toBe("ColA");
  });

  it("L8 Bounded Feedback Convergence: resolves {NUMPAGES} dynamic field across multi-page layout within <= 3 passes", () => {
    const tinyPage = {
      ...DEFAULT_SECTION_PROPS,
      pageWidth: 420,
      pageHeight: 150,
      marginTop: 28,
      marginBottom: 28,
      marginLeft: 28,
      marginRight: 28,
    };

    const built = buildTaggedDoc(
      [tp(["Total=", tatom("num_pages")]), tp("Line 2"), tp("Line 3"), tp("Line 4"), tp("Line 5")],
      { sectionProps: tinyPage },
    );

    const layout = layoutDocument(built.doc);
    expect(layout.pages.length).toBeGreaterThan(1);
    expect(layout.diagnostics.feedbackPasses).toBeGreaterThanOrEqual(2);
    expect(layout.diagnostics.feedbackPasses).toBeLessThanOrEqual(3);
    expect(layout.diagnostics.oscillationClamped).toBe(false);

    const numPagesFrag = layout.pages[0]!.lines[0]!.fragments.find((f) => f.kind === "num_pages")!;
    expect(numPagesFrag.text).toBe(String(layout.pages.length));
  });

  it("L1 IME Preedit Isolation: active composition does not pollute L6 Undo or L7 Collab until compositionend", () => {
    const built = buildTaggedDoc([tp("<a>Base")]);
    const engine = new DocumentEngineCoordinator(built.doc);

    engine.startComposition();
    engine.updateComposition("pin");
    engine.updateComposition("pinyin");

    expect(engine.getImeState()).toEqual({ active: true, preeditText: "pinyin" });
    expect(engine.getHistory().undoBranch.length).toBe(0);
    expect(engine.flushSendableCollabBatch()).toBeNull();
    expect(extractPlainText(engine.getState().doc)).toBe("Base");

    engine.endComposition("拼音");
    expect(engine.getImeState()).toEqual({ active: false, preeditText: "" });
    expect(engine.getHistory().undoBranch.length).toBe(1);
    expect(engine.flushSendableCollabBatch()?.steps.length).toBeGreaterThan(0);
    expect(extractPlainText(engine.getState().doc)).toBe("拼音Base");
  });

  it("L5/L6 Ratchet (seed 616852437): joining empty paragraph before explicit section_break round-trips section_break across Undo and Redo", () => {
    const built = buildTaggedDoc([tp("<a>Start 测试")]);
    const engine = new DocumentEngineCoordinator(built.doc);

    engine.dispatchCommand("insert_section_break", { sectionType: "nextPage" });
    engine.setSelection({ kind: "text", anchor: 1, head: 1 });
    engine.dispatchCommand("enter_key");
    expect(extractPlainText(engine.getState().doc)).toBe("\n\nStart 测试");

    engine.dispatchCommand("delete_backward");
    expect(extractPlainText(engine.getState().doc)).toBe("\nStart 测试");
    const sbBlock = engine.getState().doc.children[1];
    expect(sbBlock?.kind === "section_break" ? sbBlock.attrs.sectionProps.sectionType : null).toBe(
      "nextPage",
    );

    expect(engine.undo()).toBe(true);
    expect(extractPlainText(engine.getState().doc)).toBe("\n\nStart 测试");
    expect(engine.redo()).toBe(true);
    expect(extractPlainText(engine.getState().doc)).toBe("\nStart 测试");
    const redoneSb = engine.getState().doc.children[1];
    expect(
      redoneSb?.kind === "section_break" ? redoneSb.attrs.sectionProps.sectionType : null,
    ).toBe("nextPage");
  });

  it("Blind-Review Ratchet 1: set_section_orientation invalidates stale PageBox === reuse and reflows Landscape geometry immediately", () => {
    const built = buildTaggedDoc([tp("<a>Orientation Check")]);
    const engine = new DocumentEngineCoordinator(built.doc);
    expect(engine.getLayout().pages[0]?.pageWidth).toBe(595);
    expect(engine.getLayout().pages[0]?.pageHeight).toBe(842);

    const out = engine.dispatchCommand("set_section_orientation");
    expect(out.status).toBe("executed");
    expect(engine.getLayout().pages[0]?.pageWidth).toBe(842);
    expect(engine.getLayout().pages[0]?.pageHeight).toBe(595);
    expect(engine.getLayout().diagnostics.reusedPagesCount).toBe(0);
  });

  it("Blind-Review Ratchet 2: non-coalesced insert_text across caret move keeps distinct Undo entries across concurrent OT rebase", () => {
    const built = buildTaggedDoc([tp("012345")]);
    const server = new AuthoritativeCollabServer({ doc: built.doc, annotations: [] });
    const clientA = new DocumentEngineCoordinator(built.doc, [], "client_A");
    const clientB = new DocumentEngineCoordinator(built.doc, [], "client_B");

    // A types "X" at start (entry 1), moves caret to end (breaking coalescing!), types "Y" (entry 2)
    clientA.setSelection({ kind: "text", anchor: 1, head: 1 });
    clientA.dispatchCommand("insert_text", { text: "X" });
    clientA.setSelection({ kind: "text", anchor: 8, head: 8 });
    clientA.dispatchCommand("insert_text", { text: "Y" });
    expect(clientA.getHistory().undoBranch.length).toBe(2);

    // Peer B concurrently inserts "!" in middle and flushes first
    clientB.setSelection({ kind: "text", anchor: 4, head: 4 });
    clientB.dispatchCommand("insert_text", { text: "!" });
    const accB = server.submitBatch(clientB.flushSendableCollabBatch()!);
    expect(accB.accepted).toBe(true);
    if (accB.accepted) {
      clientA.receiveRemoteCollabSteps(accB.newEnvelopes);
    }

    // Both of A's distinct undo entries MUST remain separate (`length === 2`)!
    expect(clientA.getHistory().undoBranch.length).toBe(2);
    expect(extractPlainText(clientA.getState().doc)).toBe("X012!345Y");

    // First undo reverts ONLY "Y", keeping "X" and Peer B's "!"
    expect(clientA.undo()).toBe(true);
    expect(extractPlainText(clientA.getState().doc)).toBe("X012!345");
  });

  it("Blind-Review Ratchet 3: overwriting existing image with missing asset ref rejects to preserve original image", () => {
    const built = buildTaggedDoc([tp(["<a>", tatom("inline_image", { refId: "orig" })])]);
    const engine = new DocumentEngineCoordinator(built.doc);
    engine.setSelection({ kind: "node", pos: 1 });

    const out = engine.paste({
      html: '<p><img data-ref="missing_asset" /></p>',
      htmlParser: parseHtmlClipboardFragment,
      resources: [],
      isOverwritingExistingImage: true,
    });
    expect(out.status).toBe("rejected");
    if (out.status === "rejected") {
      expect(out.denialCode).toBe("RESOURCE_MAGIC_MIME_UNSUPPORTED");
    }
  });

  it("L5 StepMap & Mapping exact boundary deleted/affinity & touchedRangeInOldDoc matrix (kills boundary mutants)", () => {
    expect(StepMap.EMPTY.isEmpty()).toBe(true);
    expect(new Mapping().touchedRangeInOldDoc()).toBeNull();

    // Pure insertion at 5 of length 3
    const insMap = new StepMap([[5, 0, 3]]);
    expect(insMap.isEmpty()).toBe(false);
    expect(insMap.mapResult(4, 1)).toEqual({ pos: 4, deleted: false });
    expect(insMap.mapResult(5, -1)).toEqual({ pos: 5, deleted: false });
    expect(insMap.mapResult(5, 1)).toEqual({ pos: 8, deleted: false });
    expect(insMap.mapResult(6, 1)).toEqual({ pos: 9, deleted: false });

    // Multi-range deletion + replacement: `[2, 4, 1]` (2..6 -> 2..3, diff=-3) and `[10, 2, 0]` (10..12 -> 7..7, diff=-5)
    const delMap = new StepMap([
      [2, 4, 1],
      [10, 2, 0],
    ]);
    expect(delMap.mapResult(1, 1)).toEqual({ pos: 1, deleted: false });
    expect(delMap.mapResult(2, -1)).toEqual({ pos: 2, deleted: false });
    expect(delMap.mapResult(2, 1)).toEqual({ pos: 3, deleted: true });
    expect(delMap.mapResult(4, -1)).toEqual({ pos: 2, deleted: true });
    expect(delMap.mapResult(4, 1)).toEqual({ pos: 3, deleted: true });
    expect(delMap.mapResult(6, 1)).toEqual({ pos: 3, deleted: false });
    expect(delMap.mapResult(6, -1)).toEqual({ pos: 2, deleted: true });
    expect(delMap.mapResult(8, 1)).toEqual({ pos: 5, deleted: false });
    expect(delMap.mapResult(11, 1)).toEqual({ pos: 7, deleted: true });
    expect(delMap.mapResult(15, 1)).toEqual({ pos: 10, deleted: false });

    // Multi-step Mapping: appendMapping & touchedRangeInOldDoc
    const m1 = new Mapping([new StepMap([[4, 0, 2]])]); // inserts 2 at old pos 4
    const m2 = new Mapping([new StepMap([[10, 3, 0]])]); // deletes 10..13 (which corresponds to old 8..11!)
    const combined = m1.appendMapping(m2).appendMapping(new Mapping());
    expect(combined.touchedRangeInOldDoc()).toEqual({ oldFrom: 4, oldTo: 11 });
    expect(combined.mapResult(5, 1).deleted).toBe(false);
    expect(combined.mapResult(9, 1).deleted).toBe(true);

    // Editing a paragraph that anchors a floating obstacle invalidates ONLY that intersecting float
    const pWithFloat = createParagraph([createText("FloatAnchor")], {
      floatingObstacles: [{ id: "fl_1", width: 80, height: 40, offsetY: 0 }],
    });
    const pOtherFloat = createParagraph([createText("OtherFloat")], {
      floatingObstacles: [{ id: "fl_2", width: 80, height: 40, offsetY: 0 }],
    });
    const engine = new DocumentEngineCoordinator({
      ...buildTaggedDoc([tp("dummy")]).doc,
      children: [pWithFloat, pOtherFloat],
    });
    engine.setSelection({ kind: "text", anchor: 1, head: 1 });
    engine.dispatchCommand("insert_text", { text: "Z" });
    expect(engine.getLayout().diagnostics.invalidatedFloatingObstacles).toBe(1);
    expect(engine.getLayout().diagnostics.reusedFloatingObstacles).toBe(1);
  });

  it("L2 Bidirectional UTF-8 <-> UTF-16 Converter full 1/2/3/4-byte & RangeError matrix", () => {
    // 1-byte ('A'), 2-byte ('é'=2, 'α'=2), 3-byte ('中'=3), 4-byte ('🚀'=4 UTF-8 bytes, 2 UTF-16 code units)
    const sample = "Aéα中🚀Z";
    const expectedPairs: ReadonlyArray<readonly [number, number]> = [
      [0, 0],
      [1, 1], // after 'A'
      [3, 2], // after 'é'
      [5, 3], // after 'α'
      [8, 4], // after '中'
      [12, 6], // after '🚀' (surrogate pair = 2 UTF-16 units)
      [13, 7], // after 'Z'
    ];

    for (const [b, u] of expectedPairs) {
      expect(utf16OffsetFromUtf8Bytes(sample, asUtf8ByteOffset(b))).toBe(u);
      expect(utf8BytesFromUtf16Offset(sample, asUtf16Offset(u))).toBe(b);
    }

    // Invalid negative / float / out-of-bounds / mid-sequence / mid-surrogate checks
    expect(() => asUtf8ByteOffset(-1)).toThrow(RangeError);
    expect(() => asUtf8ByteOffset(1.5)).toThrow(RangeError);
    expect(() => asUtf16Offset(-1)).toThrow(RangeError);
    expect(() => asUtf16Offset(2.5)).toThrow(RangeError);
    expect(() => utf16OffsetFromUtf8Bytes(sample, asUtf8ByteOffset(2))).toThrow(RangeError);
    expect(() => utf16OffsetFromUtf8Bytes(sample, asUtf8ByteOffset(6))).toThrow(RangeError);
    expect(() => utf16OffsetFromUtf8Bytes(sample, asUtf8ByteOffset(10))).toThrow(RangeError);
    expect(() => utf16OffsetFromUtf8Bytes(sample, asUtf8ByteOffset(14))).toThrow(RangeError);
    expect(() => utf8BytesFromUtf16Offset(sample, asUtf16Offset(5))).toThrow(RangeError); // inside '🚀' surrogate pair!
    expect(() => utf8BytesFromUtf16Offset(sample, asUtf16Offset(8))).toThrow(RangeError);
  });

  it("L1 Format Painter Statechart exhaustive 3x8 transition matrix", () => {
    const expected: Record<
      FormatPainterMode,
      Record<FormatPainterEvent, { nextMode: FormatPainterMode; applyFormatting: boolean }>
    > = {
      inactive: {
        toolbar_single_click: { nextMode: "single", applyFormatting: false },
        toolbar_double_click: { nextMode: "continuous", applyFormatting: false },
        escape_key: { nextMode: "inactive", applyFormatting: false },
        undo_or_external_command: { nextMode: "inactive", applyFormatting: false },
        valid_target_landing: { nextMode: "inactive", applyFormatting: false },
        blank_area_click: { nextMode: "inactive", applyFormatting: false },
        lost_pointer_capture_buttons_released: { nextMode: "inactive", applyFormatting: false },
        navigation_or_scroll: { nextMode: "inactive", applyFormatting: false },
      },
      single: {
        toolbar_single_click: { nextMode: "inactive", applyFormatting: false },
        toolbar_double_click: { nextMode: "continuous", applyFormatting: false },
        escape_key: { nextMode: "inactive", applyFormatting: false },
        undo_or_external_command: { nextMode: "inactive", applyFormatting: false },
        valid_target_landing: { nextMode: "inactive", applyFormatting: true },
        blank_area_click: { nextMode: "single", applyFormatting: false },
        lost_pointer_capture_buttons_released: { nextMode: "inactive", applyFormatting: false },
        navigation_or_scroll: { nextMode: "single", applyFormatting: false },
      },
      continuous: {
        toolbar_single_click: { nextMode: "inactive", applyFormatting: false },
        toolbar_double_click: { nextMode: "inactive", applyFormatting: false },
        escape_key: { nextMode: "inactive", applyFormatting: false },
        undo_or_external_command: { nextMode: "inactive", applyFormatting: false },
        valid_target_landing: { nextMode: "continuous", applyFormatting: true },
        blank_area_click: { nextMode: "continuous", applyFormatting: false },
        lost_pointer_capture_buttons_released: { nextMode: "continuous", applyFormatting: false },
        navigation_or_scroll: { nextMode: "continuous", applyFormatting: false },
      },
    };

    for (const mode of Object.keys(expected) as FormatPainterMode[]) {
      for (const ev of Object.keys(expected[mode]) as FormatPainterEvent[]) {
        expect(stepFormatPainterStatechart(mode, ev)).toEqual({
          ...expected[mode][ev],
          outcomeStatus: "ok",
        });
      }
    }
  });

  it("L4 Admission exact boundary matrix (mid-paragraph mixed forward allowed, backward mixed allowed, whole-table allowed)", () => {
    const built = buildTaggedDoc([
      tp("BodyText"),
      ttable(trow([tcell(tp("R1"))]), trow([tcell(tp("R2"))])),
    ]);
    // Body `<p>` is [0..10], content [1..9]; Table is [10..], R1 cell p is at 14, R2 cell p is at 22
    const r1Caret = 14;
    const r2Caret = 22;

    // 1. Mid-paragraph (anchor=3, NOT paragraph start!) forward into R1 -> ALLOWED!
    const midForwardSel = commitSelectionWrite(built.doc, {
      kind: "text",
      anchor: 3,
      head: r1Caret,
    });
    expect(
      evaluateCommandAdmission(
        { revision: 0, doc: built.doc, annotations: [], selection: midForwardSel },
        "insert_text",
      ),
    ).toEqual({ allowed: true });

    // 2. Paragraph start (anchor=1) forward covering ENTIRE table (into last row R2) -> ALLOWED!
    const fullTableSel = commitSelectionWrite(built.doc, {
      kind: "text",
      anchor: 1,
      head: r2Caret,
    });
    expect(
      evaluateCommandAdmission(
        { revision: 0, doc: built.doc, annotations: [], selection: fullTableSel },
        "insert_text",
      ),
    ).toEqual({ allowed: true });

    // 3. Backward selection from R1 out to paragraph start (anchor=r1Caret, head=1) -> ALLOWED!
    const backwardMixedSel = commitSelectionWrite(built.doc, {
      kind: "text",
      anchor: r1Caret,
      head: 1,
    });
    expect(
      evaluateCommandAdmission(
        { revision: 0, doc: built.doc, annotations: [], selection: backwardMixedSel },
        "insert_text",
      ),
    ).toEqual({ allowed: true });

    // 4. `insert_section_break` when `from` is in body (1) and `to` is inside cell (r1Caret) -> DENIED!
    expect(
      evaluateCommandAdmission(
        { revision: 0, doc: built.doc, annotations: [], selection: midForwardSel },
        "insert_section_break",
      ),
    ).toEqual({ allowed: false, denialCode: "SECTION_BREAK_INSIDE_TABLE_FORBIDDEN" });
  });

  it("L5 Mapping mirror-pair OT recovery (setMirror, appendMap mirrorIndex, appendMapping offset shift, boundary clamping)", () => {
    // Rollback deletes [5..7] (size 2), remote inserts 3 at pos 2, rebased inserts [8..10] (size 2)
    const rollback = new StepMap([[5, 2, 0]]);
    const remote = new StepMap([[2, 0, 3]]);
    const rebased = new StepMap([[8, 0, 2]]);

    // Via appendMap(..., mirrorIndex)
    const mirrored = new Mapping().appendMap(rollback).appendMap(remote).appendMap(rebased, 0);

    // Position 6 inside deleted [5..7] recovers to 8 + (6 - 5) = 9 with deleted: false!
    expect(mirrored.mapResult(6, 1)).toEqual({ pos: 9, deleted: false });
    expect(mirrored.mapResult(6, -1)).toEqual({ pos: 9, deleted: false });
    // Position outside rollback [5..7] maps normally through all 3 maps
    expect(mirrored.mapResult(1, 1)).toEqual({ pos: 1, deleted: false });
    expect(mirrored.mapResult(9, 1)).toEqual({ pos: 12, deleted: false });

    // Via setMirror + trailing map after mirror target (verifies jump to mirrorIdx + 1)
    const afterRemote = new StepMap([[0, 0, 1]]);
    const withTrailing = new Mapping([rollback, remote, rebased, afterRemote]).setMirror(0, 2);
    expect(withTrailing.mapResult(6, 1)).toEqual({ pos: 10, deleted: false });

    // Clamping when rebased newSize < oldSize (e.g. rollback [5, 4, 0], rebased [8, 0, 2])
    const shrinkMirror = new Mapping([
      new StepMap([[5, 4, 0]]),
      new StepMap([[8, 0, 2]]),
    ]).setMirror(0, 1);
    expect(shrinkMirror.mapResult(8, 1)).toEqual({ pos: 10, deleted: false });

    // appendMapping shifts mirror indices by prefix length
    const prefix = new Mapping([new StepMap([[0, 0, 1]])]);
    const shifted = prefix.appendMapping(mirrored);
    expect(shifted.mirrors.get(1)).toBe(3);
    expect(shifted.mapResult(5, 1)).toEqual({ pos: 9, deleted: false });

    // Unmirrored deletion still reports deleted: true
    const unmirrored = new Mapping([rollback, remote]);
    expect(unmirrored.mapResult(6, 1)).toEqual({ pos: 8, deleted: true });

    // Invalid mirror target (mirrorIdx <= i or out-of-bounds or empty target ranges) falls back to deleted: true
    const badMirrorBack = new Mapping([rollback, remote]).setMirror(0, 0);
    expect(badMirrorBack.mapResult(6, 1)).toEqual({ pos: 8, deleted: true });
    const badMirrorOob = new Mapping([rollback, remote]).setMirror(0, 9);
    expect(badMirrorOob.mapResult(6, 1)).toEqual({ pos: 8, deleted: true });
    const badMirrorEmpty = new Mapping([rollback, StepMap.EMPTY]).setMirror(0, 1);
    expect(badMirrorEmpty.mapResult(6, 1)).toEqual({ pos: 5, deleted: true });
  });

  it("L5 StepMap.mapResult touching-range assoc > 0 law (touching deletions & co-located insertions)", () => {
    const touchingDeletes = new StepMap([
      [12, 2, 0],
      [14, 8, 0],
    ]);
    // p = 22 forward then inverse round-trips cleanly to 22
    const mapped22 = touchingDeletes.map(22, 1);
    expect(mapped22).toBe(12);
    expect(touchingDeletes.invert().map(mapped22, 1)).toBe(22);

    // p = 14 with assoc = 1 enters the touching second triple [14, 8, 0] -> deleted: true
    expect(touchingDeletes.mapResult(14, 1)).toEqual({ pos: 12, deleted: true });
    // p = 12 with assoc = -1 stays attached to the left of [12, 2, 0] -> deleted: false
    expect(touchingDeletes.mapResult(12, -1)).toEqual({ pos: 12, deleted: false });

    // Co-located zero-oldSize insertions [[12, 0, 2], [12, 0, 8]]
    const colocatedInserts = new StepMap([
      [12, 0, 2],
      [12, 0, 8],
    ]);
    expect(colocatedInserts.mapResult(12, -1)).toEqual({ pos: 12, deleted: false });
    expect(colocatedInserts.mapResult(12, 1)).toEqual({ pos: 22, deleted: false });
  });
});
