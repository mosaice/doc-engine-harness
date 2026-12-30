import { describe, expect, it } from "vitest";
import {
  extractSelectionBlocksAndText,
  extractSubflowPasteText,
  normalizeClipboardPastePayload,
  serializeSelectionRange,
} from "../../src/adapters/codecs/index.ts";
import {
  type AnnotationTable,
  collectCommentRefPositions,
  createAtom,
  createDocument,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  extractDocumentPlainTextFlat,
  extractMarksAtPos,
  extractParagraphPlainText,
  findOwningParagraphForFloat,
  type ParagraphNode,
  sliceParagraphNode,
  validateDocumentInvariants,
} from "../../src/l0-model/index.ts";
import {
  DocumentEngineCoordinator,
  executeInboundPastePipeline,
  HeaderFooterSubflowSessionManager,
} from "../../src/l1-input/index.ts";
import { commitSelectionWrite, stepHorizontalPosFallback } from "../../src/l2-selection/index.ts";
import {
  applyFormatPainterMarks,
  planFormatPainterMarkCommands,
} from "../../src/l3-commands/index.ts";
import {
  computeLinePosX,
  DETERMINISTIC_TEXT_MEASURER,
  layoutDocument,
  stepVisualHorizontalInLayout,
} from "../../src/l8-layout/index.ts";

describe("Repatriated L0 model query helpers", () => {
  it("sliceParagraphNode preserves marks, paragraph attrs, and inline atoms across partial ranges", () => {
    const para = createParagraph(
      [
        createText("Hello ", ["bold"]),
        createAtom("hard_break"),
        createAtom("page_number"),
        createText("/"),
        createAtom("num_pages"),
        createText(" world", ["italic", "underline"]),
      ],
      { align: "center", outlineLevel: 2 },
    );
    // Paragraph open tag at pos 0:
    // "Hello " => [1..7), hard_break => [7..8), page_number => [8..9), "/" => [9..10),
    // num_pages => [10..11), " world" => [11..17)
    const sliced = sliceParagraphNode(para, 0, 3, 14);
    expect(sliced.text).toBe("llo \n{PAGE}/{NUMPAGES} wo");
    expect(sliced.block.attrs).toEqual({ align: "center", outlineLevel: 2 });
    expect(sliced.block.children[0]).toMatchObject({ kind: "text", text: "llo ", marks: ["bold"] });
    expect(sliced.block.children[1]).toMatchObject({ kind: "hard_break" });
    expect(sliced.block.children[2]).toMatchObject({ kind: "page_number" });
    expect(sliced.block.children[4]).toMatchObject({ kind: "num_pages" });
    expect(sliced.block.children[5]).toMatchObject({
      kind: "text",
      text: " wo",
      marks: ["italic", "underline"],
    });

    // Out-of-range slice produces empty normalized paragraph
    const empty = sliceParagraphNode(para, 0, 20, 25);
    expect(empty.text).toBe("");
    expect(empty.block.children).toEqual([]);
  });

  it("extractMarksAtPos returns exact marks, handles atoms, and clamps out-of-range positions", () => {
    const doc = createDocument([
      createParagraph([
        createText("AB", ["bold"]),
        createAtom("page_number"),
        createText("CD", ["italic", "underline"]),
      ]),
    ]);
    // pos 1 => 'A', pos 2 => 'B', pos 3 => page_number atom, pos 4 => 'C', pos 5 => 'D', pos 6 => para close
    expect(extractMarksAtPos(doc, 1)).toEqual(["bold"]);
    expect(extractMarksAtPos(doc, 2)).toEqual(["bold"]);
    expect(extractMarksAtPos(doc, 3)).toEqual([]);
    expect(extractMarksAtPos(doc, 4)).toEqual(["italic", "underline"]);
    expect(extractMarksAtPos(doc, 0)).toEqual([]);
    expect(extractMarksAtPos(doc, 999)).toEqual([]);
  });

  it("extractParagraphPlainText and extractDocumentPlainTextFlat flatten paragraphs, atoms, and tables", () => {
    const p1 = createParagraph([
      createText("Line1"),
      createAtom("hard_break"),
      createText("Line2"),
      createAtom("page_number"),
    ]);
    expect(extractParagraphPlainText(p1)).toBe("Line1\nLine2 ");

    const doc = createDocument([
      createParagraph([createText("Header")]),
      createTable([
        createTableRow([
          createTableCell([
            createParagraph([createText("A1")]),
            createParagraph([createText("A2")]),
          ]),
          createTableCell([createParagraph([createText("B1")])]),
        ]),
      ]),
      createParagraph([createText("Footer")]),
    ]);
    expect(extractDocumentPlainTextFlat(doc)).toBe("Header\nA1 A2\tB1\nFooter");
  });

  it("findOwningParagraphForFloat locates owning paragraph open position and spec index", () => {
    const p1 = createParagraph([createText("First")]);
    const p2 = createParagraph([createText("Second")], {
      floatingObstacles: [
        { id: "fl_a", width: 100, height: 60, offsetY: 10 },
        { id: "fl_b", width: 120, height: 80, offsetY: 40 },
      ],
    });
    const doc = createDocument([p1, p2]);
    // p1 occupies 2 + 5 = 7 tokens => p2 opens at pos 7
    const found = findOwningParagraphForFloat(doc, "fl_b");
    expect(found).not.toBeNull();
    expect(found?.pos).toBe(7);
    expect(found?.specIndex).toBe(1);
    expect(found?.para.id).toBe(p2.id);
    expect(findOwningParagraphForFloat(doc, "missing_float")).toBeNull();
  });
});

describe("Repatriated L2 selection horizontal stepping fallback", () => {
  it("steps across surrogate pairs without splitting UTF-16 code units and crosses paragraphs", () => {
    // "A🚀B": 'A'(len 1), '🚀'(len 2: high+low), 'B'(len 1) => offsets 0..4 inside p1 (doc pos 1..5)
    // p1 nodeSize = 2 + 4 = 6; p2 opens at 6, content starts at 7
    const doc = createDocument([
      createParagraph([createText("A🚀B")]),
      createParagraph([createText("Z")]),
    ]);

    expect(stepHorizontalPosFallback(doc, 1, 1)).toBe(2); // after 'A'
    expect(stepHorizontalPosFallback(doc, 2, 1)).toBe(4); // skips inside surrogate pair (3) -> lands after '🚀'
    expect(stepHorizontalPosFallback(doc, 4, 1)).toBe(5); // after 'B'
    expect(stepHorizontalPosFallback(doc, 5, 1)).toBe(7); // crosses container boundary into p2 start
    expect(stepHorizontalPosFallback(doc, 4, -1)).toBe(2); // backward skips inside surrogate pair
    expect(stepHorizontalPosFallback(doc, 1, -1)).toBe(1); // clamps at document start
  });
});

describe("Repatriated L8 layout visual horizontal stepping and line pos X", () => {
  it("stepVisualHorizontalInLayout returns null on pure LTR lines and steps visually on BiDi lines", () => {
    const ltrDoc = createDocument([createParagraph([createText("Hello World")])]);
    const ltrLayout = layoutDocument(ltrDoc);
    expect(stepVisualHorizontalInLayout(ltrLayout, 2, "forward", "right")).toBeNull();

    const bidiDoc = createDocument([createParagraph([createText("Hello שלום World")])]);
    const bidiLayout = layoutDocument(bidiDoc);
    const stepped = stepVisualHorizontalInLayout(bidiLayout, 7, "forward", "right");
    expect(stepped).not.toBeNull();
    expect(stepped!.pos).not.toBe(7);
  });

  it("computeLinePosX honors pageDelta, bounds, and TextMeasurer prefix widths", () => {
    const doc = createDocument([createParagraph([createText("abcdef")])]);
    const layout = layoutDocument(doc, null, null, DETERMINISTIC_TEXT_MEASURER);
    const line = layout.pages[0]!.lines[0]!;

    const xStart = computeLinePosX(line, line.posFrom, 0, DETERMINISTIC_TEXT_MEASURER);
    const xMid = computeLinePosX(line, line.posFrom + 3, 0, DETERMINISTIC_TEXT_MEASURER);
    const xEnd = computeLinePosX(line, line.posTo, 0, DETERMINISTIC_TEXT_MEASURER);

    expect(xStart).toBe(line.x);
    expect(xMid).toBeGreaterThan(xStart);
    expect(xEnd).toBeGreaterThan(xMid);

    // Shifting by synthetic reused-page pageDelta = 10 produces identical X when modelPos shifts by +10
    const xMidShifted = computeLinePosX(line, line.posFrom + 13, 10, DETERMINISTIC_TEXT_MEASURER);
    expect(xMidShifted).toBe(xMid);
  });
});

describe("Repatriated codecs selection serialization & clipboard normalization", () => {
  it("extractSelectionBlocksAndText and serializeSelectionRange handle paragraphs, single cells, and whole tables", () => {
    const doc = createDocument([
      createParagraph([createText("Hello ", ["bold"]), createText("world")]),
      createTable([
        createTableRow([
          createTableCell([createParagraph([createText("CellOne")])]),
          createTableCell([createParagraph([createText("CellTwo")])]),
        ]),
      ]),
    ]);

    expect(serializeSelectionRange(doc, 5, 5)).toBeNull();
    expect(serializeSelectionRange(doc, 6, 3)).toBeNull();

    // Partial paragraph range
    const pSerialized = serializeSelectionRange(doc, 4, 10);
    expect(pSerialized).not.toBeNull();
    expect(pSerialized!.plainText).toBe("lo wor");
    expect(pSerialized!.html).toContain("<b>lo </b>wor");
    expect(pSerialized!.privateJson).toBeTruthy();

    // Single table cell slice
    // p1 size = 2 + 11 = 13; table open=13, row open=14, cell1 open=15, cell1 para open=16, "CellOne"=[17..24)
    const cellSlice = extractSelectionBlocksAndText(doc, 18, 22);
    expect(cellSlice.plainText).toBe("ellO");
    expect(cellSlice.blocks).toHaveLength(1);
    expect(cellSlice.blocks[0]?.kind).toBe("paragraph");
  });

  it("normalizeClipboardPastePayload and extractSubflowPasteText decode privateJson and HTML cleanly", () => {
    const normalizedHtml = normalizeClipboardPastePayload({
      html: "<p><b>Bold</b> text</p><script>alert(1)</script>",
    });
    expect(normalizedHtml.richBlocks).toHaveLength(1);
    expect(normalizedHtml.html).toContain("<b>Bold</b>");
    expect(normalizedHtml.html).not.toContain("script");
    expect(normalizedHtml.privateJson).toBeTruthy();

    const normalizedPrivate = normalizeClipboardPastePayload({
      privateJson: normalizedHtml.privateJson!,
    });
    expect(normalizedPrivate.plainText).toBe("Bold text");
    expect(normalizedPrivate.richBlocks).toHaveLength(1);

    expect(extractSubflowPasteText({ html: "<p>Line 1</p><p>Line 2</p>" })).toBe("Line 1 Line 2");
    expect(extractSubflowPasteText({ plainText: "A\r\nB\nC" })).toBe("A B C");
  });

  it("forwards selection dependencies (bookmarks, comments+refs, numbering) to trigger dependency-reconciliation on paste", () => {
    const doc = createDocument([
      createParagraph(
        [createText("Item "), createAtom("comment_ref", { commentId: "c1" }), createText("one")],
        { listNumId: 1 },
      ),
      createParagraph([]),
    ]);
    // p0: open=0, "Item "=[1..6), comment_ref=[6..7), "one"=[7..10), close=10; p1: open=11, content=12
    const annotations: AnnotationTable = [
      { id: "bm1", kind: "bookmark", start: 1, end: 6, startAssoc: -1, endAssoc: 1 },
      {
        id: "c1",
        kind: "comment",
        start: 1,
        end: 7,
        startAssoc: -1,
        endAssoc: 1,
        text: "Review note",
      },
    ];

    const copied = serializeSelectionRange(doc, 1, 10, annotations);
    expect(copied).not.toBeNull();
    expect(copied?.dependencies?.bookmarks).toHaveLength(1);
    expect(copied?.dependencies?.comments).toHaveLength(1);
    expect(copied?.dependencies?.commentRefs).toHaveLength(1);
    expect(copied?.dependencies?.numbering).toHaveLength(1);

    const engine = new DocumentEngineCoordinator(doc, annotations);
    engine.setSelection({ kind: "text", anchor: 12, head: 12 });

    const normalized = normalizeClipboardPastePayload({
      privateJson: copied!.privateJson!,
      html: copied!.html!,
      plainText: copied!.plainText,
    });
    expect(normalized.dependencies?.bookmarks?.[0]?.id).toBe("bm1");
    expect(normalized.dependencies?.comments?.[0]?.id).toBe("c1");

    const pasted = engine.paste(normalized);
    expect(pasted.status).toBe("committed");
    if (pasted.status !== "committed") return;

    // Colliding bookmark, comment, and listNumId were deterministically remapped by dependency-reconciliation.ts
    expect(pasted.remappedBookmarkIds.bm1).toBeDefined();
    expect(pasted.remappedBookmarkIds.bm1).not.toBe("bm1");
    const remappedCmt = pasted.reconciledDependencies.commentIdMap.c1;
    expect(remappedCmt).toBeDefined();
    expect(remappedCmt).not.toBe("c1");
    const remappedNum = pasted.reconciledDependencies.numberingIdMap[1];
    expect(remappedNum).toBeGreaterThan(1);

    const afterState = engine.getState();
    expect(validateDocumentInvariants(afterState.doc, afterState.annotations)).toEqual([]);
    const commentRefs = collectCommentRefPositions(afterState.doc);
    expect(commentRefs.has("c1")).toBe(true);
    expect(commentRefs.has(remappedCmt!)).toBe(true);
    const p1 = afterState.doc.children[1] as ParagraphNode;
    expect(p1.attrs.listNumId).toBe(remappedNum);

    // HTML list paste also derives numbering dependencies and isolates from host listNumId: 1
    const htmlListEngine = new DocumentEngineCoordinator(
      createDocument([
        createParagraph([createText("Host bullet")], { listNumId: 1 }),
        createParagraph([]),
      ]),
    );
    const hostEnd = 2 + "Host bullet".length + 1;
    htmlListEngine.setSelection({ kind: "text", anchor: hostEnd, head: hostEnd });
    const htmlListNormalized = normalizeClipboardPastePayload({
      html: "<ul><li>External A</li><li>External B</li></ul>",
    });
    const htmlListRes = htmlListEngine.paste(htmlListNormalized);
    expect(htmlListRes.status).toBe("committed");
    if (htmlListRes.status === "committed") {
      const targetNum = htmlListRes.reconciledDependencies.numberingIdMap[1];
      expect(targetNum).toBeGreaterThan(1);
      const blocks = htmlListEngine.getState().doc.children as readonly ParagraphNode[];
      expect(blocks[0]?.attrs.listNumId).toBe(1);
      expect(blocks[1]?.attrs.listNumId).toBe(targetNum);
      expect(blocks[2]?.attrs.listNumId).toBe(targetNum);
    }

    // Malformed dependencies inside untrusted privateJson are rejected at trust boundary without throwing
    const basePrivate = JSON.parse(copied!.privateJson!) as Record<string, unknown>;
    const tamperedPrivate = JSON.stringify({
      ...basePrivate,
      dependencies: { bookmarks: "not-an-array", numbering: [{ numId: "bad" }] },
    });
    const normalizedTampered = normalizeClipboardPastePayload({ privateJson: tamperedPrivate });
    expect(normalizedTampered.dependencies?.bookmarks).toBeUndefined();
    expect(normalizedTampered.richBlocks).toHaveLength(1);

    // Fail-closed L1 check: raw untrusted HTML without htmlParser NEVER regex-strips <script> into text
    const rawEngine = new DocumentEngineCoordinator(createDocument([createParagraph([])]));
    const rawOutcome = executeInboundPastePipeline(rawEngine.getState(), {
      html: "<script>alert(1)</script><p>Safe</p>",
    });
    expect(rawOutcome.status).toBe("rejected");
    if (rawOutcome.status === "rejected") {
      expect(rawOutcome.denialCode).toBe("CLIPBOARD_PAYLOAD_CORRUPT");
    }
  });
});

describe("Repatriated L3 & L1 Format Painter mark planning and application", () => {
  it("planFormatPainterMarkCommands computes exact minimal toggle commands across all MarkTypes", () => {
    const doc = createDocument([createParagraph([createText("Target", ["bold"])])]);
    expect(planFormatPainterMarkCommands(doc, 1, 1, ["italic"])).toEqual([]);
    expect(planFormatPainterMarkCommands(doc, 1, 7, ["bold"])).toEqual([]);
    expect(planFormatPainterMarkCommands(doc, 1, 7, ["italic", "underline"])).toEqual([
      "toggle_bold",
      "toggle_italic",
      "toggle_underline",
    ]);
  });

  it("applyFormatPainterMarks applies target marks via single atomic L3 transaction and respects readOnly", () => {
    const doc = createDocument([createParagraph([createText("Alpha", ["bold"])])]);
    const sel = commitSelectionWrite(doc, { kind: "text", anchor: 1, head: 6 }, "init");
    const res = applyFormatPainterMarks({ revision: 0, doc, annotations: [], selection: sel }, [
      "italic",
      "underline",
    ]);
    expect(res.status).toBe("executed");
    if (res.status === "executed") {
      expect(res.transaction.steps).toHaveLength(3);
      expect(extractMarksAtPos(res.nextState.doc, 2)).toEqual(["italic", "underline"]);
    }

    const roDoc = createDocument([createParagraph([createText("Alpha")])], { readOnly: true });
    const roSel = commitSelectionWrite(roDoc, { kind: "text", anchor: 1, head: 6 }, "init");
    const roRes = applyFormatPainterMarks(
      { revision: 0, doc: roDoc, annotations: [], selection: roSel },
      ["bold"],
    );
    expect(roRes.status).toBe("denied");
    if (roRes.status === "denied") {
      expect(roRes.denialCode).toBe("READ_ONLY_DOCUMENT");
    }
  });

  it("Format Painter multi-mark application (simple + parameterized + heterogeneous target) undoes & redoes in ONE atomic step in body and subflows", () => {
    const crimson = { type: "text_color" as const, attrs: { color: "#dc2626" } };
    const cobalt = { type: "text_color" as const, attrs: { color: "#2563eb" } };
    const doc = createDocument([
      createParagraph([
        createText("Src ", ["bold", "italic", crimson]),
        createText("He", ["underline"]),
        createText("ter", [cobalt]),
      ]),
    ]);
    const engine = new DocumentEngineCoordinator(doc);
    const sourceMarks = extractMarksAtPos(engine.getState().doc, 1);

    // Select heterogeneous "Heter" [5..10): "He" has underline, "ter" has cobalt text_color
    engine.setSelection({ kind: "text", anchor: 5, head: 10 });
    const undoLenBefore = engine.getHistory().undoBranch.length;
    const outcome = engine.applyFormatPainterMarks(sourceMarks);
    expect(outcome.status).toBe("executed");
    if (outcome.status === "executed") {
      // Removes underline, adds bold + italic + crimson (replaces cobalt) in ONE sealed transaction
      expect(outcome.transaction.steps.length).toBeGreaterThanOrEqual(4);
    }
    // Single history item recorded for all marks combined (and all collab steps share one historyEntryId)
    expect(engine.getHistory().undoBranch.length).toBe(undoLenBefore + 1);
    const fpEntryId =
      engine.getHistory().undoBranch[engine.getHistory().undoBranch.length - 1]!.entryId;
    const fpUnconfirmed = engine.getCollabState().unconfirmed;
    expect(fpUnconfirmed.length).toBeGreaterThanOrEqual(4);
    expect(new Set(fpUnconfirmed.map((u) => u.historyEntryId))).toEqual(new Set([fpEntryId]));
    expect(extractMarksAtPos(engine.getState().doc, 5)).toEqual(["bold", "italic", crimson]);
    expect(extractMarksAtPos(engine.getState().doc, 8)).toEqual(["bold", "italic", crimson]);

    // ONE single Undo restores BOTH heterogeneous runs back to their original marks
    expect(engine.undo()).toBe(true);
    expect(extractMarksAtPos(engine.getState().doc, 5)).toEqual(["underline"]);
    expect(extractMarksAtPos(engine.getState().doc, 8)).toEqual([cobalt]);
    expect(engine.getHistory().undoBranch.length).toBe(undoLenBefore);

    // ONE single Redo restores all painted marks atomically
    expect(engine.redo()).toBe(true);
    expect(extractMarksAtPos(engine.getState().doc, 5)).toEqual(["bold", "italic", crimson]);
    expect(extractMarksAtPos(engine.getState().doc, 8)).toEqual(["bold", "italic", crimson]);

    // Subflow multi-mark Format Painter also commits & undoes in ONE atomic step
    const subflows = new HeaderFooterSubflowSessionManager(engine.getState().doc);
    expect(subflows.applySubflowFormatPainterMarks(["bold"]).status).toBe("denied");
    const opened = subflows.openSubflowSession(0, "header");
    expect(opened.opened).toBe(true);
    subflows.dispatchSubflowCommand("insert_text", { text: "HeaderText" });
    subflows.setSubflowSelection({ kind: "text", anchor: 1, head: 7 });
    const subUndoBefore = subflows.getActiveSession()!.history.undoBranch.length;
    const subOutcome = subflows.applySubflowFormatPainterMarks(["bold", "underline", crimson]);
    expect(subOutcome.status).toBe("executed");
    expect(subflows.getActiveSession()!.history.undoBranch.length).toBe(subUndoBefore + 1);
    expect(extractMarksAtPos(subflows.getActiveSession()!.state.doc, 2)).toEqual([
      "bold",
      "underline",
      crimson,
    ]);

    // ONE single subflow Undo removes all 3 marks together
    expect(subflows.undoSubflow()).toBe(true);
    expect(extractMarksAtPos(subflows.getActiveSession()!.state.doc, 2)).toEqual([]);
    expect(subflows.redoSubflow()).toBe(true);
    expect(extractMarksAtPos(subflows.getActiveSession()!.state.doc, 2)).toEqual([
      "bold",
      "underline",
      crimson,
    ]);
  });

  it("DocumentEngineCoordinator.applyFormatPainterMarks, moveFloatingObstacle, and subflow format painter work end-to-end", () => {
    const doc = createDocument([
      createParagraph([createText("Source ", ["bold", "italic"]), createText("Target")], {
        floatingObstacles: [{ id: "fl_1", width: 120, height: 60, offsetY: 20 }],
      }),
    ]);
    const engine = new DocumentEngineCoordinator(doc);
    const sourceMarks = extractMarksAtPos(engine.getState().doc, 2);
    expect(sourceMarks).toEqual(["bold", "italic"]);

    engine.setSelection({ kind: "text", anchor: 8, head: 14 });
    const outcome = engine.applyFormatPainterMarks(sourceMarks);
    expect(outcome.status).toBe("executed");
    if (outcome.status === "executed") {
      expect(outcome.transaction.steps).toHaveLength(2);
    }
    expect(extractMarksAtPos(engine.getState().doc, 9)).toEqual(["bold", "italic"]);

    // Float move via coordinator is undoable and emits trace summary
    const moveRes = engine.moveFloatingObstacle("fl_1", 35);
    expect(moveRes.moved).toBe(true);
    expect(moveRes.stepSummaries).toHaveLength(1);
    expect(
      findOwningParagraphForFloat(engine.getState().doc, "fl_1")?.para.attrs.floatingObstacles?.[0]
        ?.offsetY,
    ).toBe(55);
    expect(engine.undo()).toBe(true);
    expect(
      findOwningParagraphForFloat(engine.getState().doc, "fl_1")?.para.attrs.floatingObstacles?.[0]
        ?.offsetY,
    ).toBe(20);

    // Float move is blocked when document is readOnly
    engine.setDocumentFlags({ readOnly: true });
    expect(engine.moveFloatingObstacle("fl_1", 40).moved).toBe(false);
    engine.setDocumentFlags({ readOnly: false });

    // Subflow format painter marks
    const subflows = new HeaderFooterSubflowSessionManager(engine.getState().doc);
    const opened = subflows.openSubflowSession(0, "header");
    expect(opened.opened).toBe(true);
    subflows.setSubflowSelection({ kind: "text", anchor: 1, head: 5 });
    const subRes = subflows.applySubflowFormatPainterMarks(["underline"]);
    expect(subRes.status).toBe("executed");
    expect(extractMarksAtPos(subflows.getActiveSession()!.state.doc, 2)).toEqual(["underline"]);
  });
});
