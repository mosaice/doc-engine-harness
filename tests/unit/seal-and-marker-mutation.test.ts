import { describe, expect, it } from "vitest";
import {
  type AnnotationEntry,
  contentSize,
  createAtom,
  createDocument,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  DEFAULT_SECTION_PROPS,
  nodeSize,
  validateDocumentInvariants,
} from "../../src/l0-model/index.ts";
import { commitSelectionWrite } from "../../src/l2-selection/index.ts";
import {
  buildCellClearFourStepPlan,
  type EngineStateSnapshot,
  sealTransaction,
  settleRemovalMarkers,
} from "../../src/l4-arbitration/index.ts";
import {
  applyStep,
  getStepMap,
  type KernelDocState,
  Mapping,
  Slice,
  type Step,
} from "../../src/l5-step/index.ts";
import { buildTaggedDoc, tatom, tcell, tp, trow, ttable } from "../helpers/doc-dsl.ts";

function makeState(
  doc: ReturnType<typeof createDocument>,
  annotations: readonly AnnotationEntry[] = [],
  selection?: ReturnType<typeof commitSelectionWrite>,
): EngineStateSnapshot {
  const sel =
    selection ??
    commitSelectionWrite(
      doc,
      {
        kind: "text",
        anchor: doc.children.length > 0 ? 1 : 0,
        head: doc.children.length > 0 ? 1 : 0,
      },
      "init",
    );
  return {
    revision: 0,
    doc,
    annotations,
    selection: sel,
  };
}

function applyAllSteps(state: KernelDocState, steps: readonly Step[]): KernelDocState {
  let cur = state;
  for (const s of steps) {
    cur = applyStep(cur, s);
  }
  return cur;
}

describe("L4 sealTransaction — Stage 2 Structural Post-Fix & Convergence", () => {
  it("empty document (children.length === 0) auto-inserts an editable paragraph", () => {
    const emptyDoc = createDocument([]);
    const before: EngineStateSnapshot = {
      revision: 0,
      doc: emptyDoc,
      annotations: [],
      selection: commitSelectionWrite(emptyDoc, { kind: "text", anchor: 0, head: 0 }, "init"),
    };

    const outcome = sealTransaction({
      before,
      commandId: "insert_text",
      historyCoalesce: false,
      draftSteps: [],
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.transaction.after.doc.children.length).toBe(1);
    expect(outcome.transaction.after.doc.children[0]?.kind).toBe("paragraph");
    expect(outcome.transaction.after.revision).toBe(1);
    expect(outcome.transaction.origin).toBe("local");
    expect(outcome.transaction.commandId).toBe("insert_text");
    expect(outcome.transaction.historyCoalesce).toBe(false);
    expect(outcome.transaction.steps.length).toBe(1);
    expect(validateDocumentInvariants(outcome.transaction.after.doc, [])).toEqual([]);
  });

  it("removes a 0-row table and preserves a following paragraph", () => {
    const emptyTable = createTable([]);
    const tailPara = createParagraph([createText("KeepMe")]);
    const doc = createDocument([emptyTable, tailPara]);
    const before = makeState(doc);

    const outcome = sealTransaction({
      before,
      commandId: "delete_backward",
      historyCoalesce: true,
      draftSteps: [],
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.transaction.historyCoalesce).toBe(true);
    expect(outcome.transaction.after.doc.children.length).toBe(1);
    expect(outcome.transaction.after.doc.children[0]?.kind).toBe("paragraph");
    expect(outcome.transaction.after.doc.children[0]).toBe(tailPara);
    expect(outcome.transaction.steps.length).toBe(1);
    expect(outcome.transaction.steps[0]?.kind).toBe("replace");
  });

  it("removes a 0-row table positioned after a paragraph (cursor accumulation)", () => {
    const headPara = createParagraph([createText("Hello")]);
    const emptyTable = createTable([]);
    const tailPara = createParagraph([createText("World")]);
    const doc = createDocument([headPara, emptyTable, tailPara]);
    const before = makeState(doc);

    const outcome = sealTransaction({
      before,
      commandId: "delete_backward",
      historyCoalesce: false,
      draftSteps: [],
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.transaction.after.doc.children.length).toBe(2);
    expect(outcome.transaction.after.doc.children[0]).toBe(headPara);
    expect(outcome.transaction.after.doc.children[1]).toBe(tailPara);
    const fixStep = outcome.transaction.steps[0];
    expect(fixStep?.kind).toBe("replace");
    if (fixStep?.kind === "replace") {
      expect(fixStep.from).toBe(nodeSize(headPara));
      expect(fixStep.to).toBe(nodeSize(headPara) + nodeSize(emptyTable));
    }
  });

  it("appends a trailing editable paragraph after a trailing table", () => {
    const table = createTable([
      createTableRow([createTableCell([createParagraph([createText("A")])])]),
    ]);
    const doc = createDocument([table]);
    const before = makeState(doc);

    const outcome = sealTransaction({
      before,
      commandId: "delete_backward",
      historyCoalesce: false,
      draftSteps: [],
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.transaction.after.doc.children.length).toBe(2);
    expect(outcome.transaction.after.doc.children[0]).toBe(table);
    expect(outcome.transaction.after.doc.children[1]?.kind).toBe("paragraph");
    const step = outcome.transaction.steps[0];
    expect(step?.kind).toBe("replace");
    if (step?.kind === "replace") {
      expect(step.from).toBe(nodeSize(table));
      expect(step.to).toBe(nodeSize(table));
    }
  });

  it("converges in exactly 2 passes: 0-row table removal leaving trailing table -> pass 2 appends paragraph", () => {
    const validTable = createTable([
      createTableRow([createTableCell([createParagraph([createText("Cell")])])]),
    ]);
    const emptyTable = createTable([]);
    const doc = createDocument([validTable, emptyTable]);
    const before = makeState(doc);

    const outcome = sealTransaction({
      before,
      commandId: "delete_backward",
      historyCoalesce: false,
      draftSteps: [],
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.transaction.steps.length).toBe(2);
    expect(outcome.transaction.after.doc.children.length).toBe(2);
    expect(outcome.transaction.after.doc.children[0]).toBe(validTable);
    expect(outcome.transaction.after.doc.children[1]?.kind).toBe("paragraph");
  });

  it("fails closed with SEAL_INVARIANT_NON_CONVERGENT when structural post-fix requires more than MAX_STRUCTURAL_PASSES (2)", () => {
    // Two 0-row tables followed by a valid table:
    // Pass 1 removes first 0-row table; Pass 2 removes second 0-row table;
    // After 2 passes, trailing validTable still needs a paragraph -> non-convergent!
    const validTable = createTable([
      createTableRow([createTableCell([createParagraph([createText("Cell")])])]),
    ]);
    const doc = createDocument([createTable([]), createTable([]), validTable]);
    const before = makeState(doc);

    const outcome = sealTransaction({
      before,
      commandId: "delete_backward",
      historyCoalesce: false,
      draftSteps: [],
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.denialCode).toBe("SEAL_INVARIANT_NON_CONVERGENT");
    expect(outcome.diagnostic.length).toBeGreaterThan(0);
    expect(outcome.diagnostic).toContain("2 passes");
  });

  it("catches exception thrown by malformed draft step and fails closed", () => {
    const built = buildTaggedDoc([tp("Hello")]);
    const before = makeState(built.doc, built.annotations, built.selection);

    const outcome = sealTransaction({
      before,
      commandId: "insert_text",
      historyCoalesce: false,
      draftSteps: [
        {
          kind: "replace",
          from: 999,
          to: 1005,
          slice: Slice.EMPTY,
        },
      ],
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.denialCode).toBe("SEAL_INVARIANT_NON_CONVERGENT");
    expect(outcome.diagnostic.length).toBeGreaterThan(0);
  });

  it("final invariant gate fails closed with formatted diagnostic when post-seal annotations are invalid", () => {
    const built = buildTaggedDoc([tp("Hi")]);
    const badAnnotation: AnnotationEntry = {
      id: "bad_bm",
      kind: "bookmark",
      start: 2,
      end: 1, // inverted range!
      startAssoc: -1,
      endAssoc: -1,
    };
    const before = makeState(built.doc, [badAnnotation], built.selection);

    const outcome = sealTransaction({
      before,
      commandId: "insert_text",
      historyCoalesce: false,
      draftSteps: [],
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.denialCode).toBe("SEAL_INVARIANT_NON_CONVERGENT");
    expect(outcome.diagnostic).toContain(": ");
  });
});

describe("L4 sealTransaction — Stage 3 Section Ownership Seal", () => {
  it("promotes lastBlock.attrs.sectionProps to doc.attrs.sectionProps and strips only sectionProps across multi-block doc", () => {
    const customSection = {
      ...DEFAULT_SECTION_PROPS,
      sectionType: "nextPage" as const,
      pageWidth: 842,
      pageHeight: 595,
    };
    const p1 = createParagraph([createText("First paragraph")]);
    const p2 = createParagraph([createText("Second paragraph")], { align: "center" });
    const p3 = createParagraph([createText("Final carrier")], {
      align: "right",
      listNumId: 7,
      sectionProps: customSection,
    });
    const doc = createDocument([p1, p2, p3], { trackRevisions: true });
    const before = makeState(doc);

    const outcome = sealTransaction({
      before,
      commandId: "delete_forward",
      historyCoalesce: false,
      draftSteps: [],
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    const afterDoc = outcome.transaction.after.doc;
    expect(afterDoc.attrs.sectionProps).toEqual(customSection);
    expect(afterDoc.attrs.trackRevisions).toBe(true);

    const lastPara = afterDoc.children[2];
    expect(lastPara?.kind).toBe("paragraph");
    if (lastPara?.kind === "paragraph") {
      expect(lastPara.attrs.sectionProps).toBeUndefined();
      expect(lastPara.attrs.align).toBe("right");
      expect(lastPara.attrs.listNumId).toBe(7);
    }

    // Verify openPos accumulation was exact
    const expectedOpenPos = nodeSize(p1) + nodeSize(p2);
    expect(outcome.transaction.steps.length).toBe(2);
    expect(outcome.transaction.steps[0]).toEqual({
      kind: "attr",
      pos: -1,
      attrs: {
        ...doc.attrs,
        sectionProps: customSection,
      },
    });
    expect(outcome.transaction.steps[1]).toEqual({
      kind: "attr",
      pos: expectedOpenPos,
      attrs: {
        align: "right",
        listNumId: 7,
      },
    });
  });

  it("does NOT promote sectionProps when a non-final paragraph carries sectionProps", () => {
    const carried = { ...DEFAULT_SECTION_PROPS, sectionType: "continuous" as const };
    const p1 = createParagraph([createText("Carrier")], { sectionProps: carried });
    const p2 = createParagraph([createText("After carrier")]);
    const doc = createDocument([p1, p2]);
    const before = makeState(doc);

    const outcome = sealTransaction({
      before,
      commandId: "insert_text",
      historyCoalesce: false,
      draftSteps: [],
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.transaction.steps.length).toBe(0);
    const first = outcome.transaction.after.doc.children[0];
    expect(first?.kind === "paragraph" ? first.attrs.sectionProps : undefined).toEqual(carried);
  });
});

describe("L4 sealTransaction — Post-Draft Selection Mapping", () => {
  it("maps before.selection through mapping when selectionAfter is omitted", () => {
    const built = buildTaggedDoc([tp("<a>Hello")]);
    const before = makeState(built.doc, built.annotations, built.selection);

    const outcome = sealTransaction({
      before,
      commandId: "insert_text",
      historyCoalesce: false,
      draftSteps: [
        {
          kind: "replace",
          from: 1,
          to: 1,
          slice: new Slice([createText("ABC")], 0, 0),
        },
      ],
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.transaction.after.selection.kind).toBe("text");
    expect(outcome.transaction.after.selection.anchor).toBe(4);
    expect(outcome.transaction.after.selection.head).toBe(4);
  });

  it("commits selectionAfter directly when postDraftMaps.length === 0", () => {
    const built = buildTaggedDoc([tp("<a>Hello World")]);
    const before = makeState(built.doc, built.annotations, built.selection);

    const outcome = sealTransaction({
      before,
      commandId: "insert_text",
      historyCoalesce: false,
      draftSteps: [
        {
          kind: "replace",
          from: 1,
          to: 1,
          slice: new Slice([createText("XX")], 0, 0),
        },
      ],
      selectionAfter: { kind: "text", anchor: 5, head: 9 },
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.transaction.after.selection.kind).toBe("text");
    expect(outcome.transaction.after.selection.anchor).toBe(5);
    expect(outcome.transaction.after.selection.head).toBe(9);
  });

  it("maps text selectionAfter forward through postDraftMaps when post-fix runs", () => {
    // 0-row table at pos 0 (size 2) followed by paragraph "Hello" (pos 2..9)
    // Post-fix removes 0-row table -> shifts all positions in "Hello" left by -2
    const emptyTable = createTable([]);
    const para = createParagraph([createText("Hello")]);
    const doc = createDocument([emptyTable, para]);
    const before = makeState(doc);

    const outcome = sealTransaction({
      before,
      commandId: "delete_backward",
      historyCoalesce: false,
      draftSteps: [],
      selectionAfter: { kind: "text", anchor: 4, head: 6 },
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.transaction.after.selection.kind).toBe("text");
    expect(outcome.transaction.after.selection.anchor).toBe(2);
    expect(outcome.transaction.after.selection.head).toBe(4);
  });

  it("falls back to mapSelectionThroughMapping(before.selection) when selectionAfter is non-text and postDraftMaps.length > 0", () => {
    // 0-row table at pos 0 (size 2) followed by paragraph with an inline_image at pos 3
    const emptyTable = createTable([]);
    const para = createParagraph([
      createText("A"),
      createAtom("inline_image", { refId: "img1" }),
      createText("B"),
    ]);
    const doc = createDocument([emptyTable, para]);
    const initialSel = commitSelectionWrite(doc, { kind: "text", anchor: 5, head: 5 }, "init");
    const before = makeState(doc, [], initialSel);

    const outcome = sealTransaction({
      before,
      commandId: "delete_backward",
      historyCoalesce: false,
      draftSteps: [],
      // Non-text selectionAfter triggers fallback to mapSelectionThroughMapping(doc, before.selection, mapping)
      selectionAfter: { kind: "node", pos: 4 },
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.transaction.after.selection.kind).toBe("text");
    expect(outcome.transaction.after.selection.anchor).toBe(3);
    expect(outcome.transaction.after.selection.head).toBe(3);
  });
});

describe("L4 settleRemovalMarkers — Comments & Bookmarks Boundary Matrix", () => {
  it("comment survives when comment_ref survives and clamps out-of-bounds start/end to [0, maxAfterPos]", () => {
    const built = buildTaggedDoc([tp(["Hi ", tatom("comment_ref", { commentId: "c1" }), " end"])]);
    const maxPos = contentSize(built.doc);
    const outOfBoundsComment: AnnotationEntry = {
      id: "c1",
      kind: "comment",
      start: maxPos + 5,
      end: maxPos + 10,
      startAssoc: -1,
      endAssoc: -1,
    };

    const steps = settleRemovalMarkers({
      beforeDoc: built.doc,
      beforeAnnotations: [outOfBoundsComment],
      afterDoc: built.doc,
      afterAnnotations: [outOfBoundsComment],
      draftSteps: [],
      draftMapping: new Mapping(),
    });

    expect(steps.length).toBe(1);
    expect(steps[0]).toEqual({
      kind: "annotation",
      action: "upsert",
      entry: {
        ...outOfBoundsComment,
        start: maxPos,
        end: maxPos,
      },
    });
  });

  it("comment with negative start clamps start to 0 and keeps valid end", () => {
    const built = buildTaggedDoc([tp(["Hi ", tatom("comment_ref", { commentId: "c_neg" })])]);
    const negComment: AnnotationEntry = {
      id: "c_neg",
      kind: "comment",
      start: -3,
      end: 3,
      startAssoc: -1,
      endAssoc: -1,
    };

    const steps = settleRemovalMarkers({
      beforeDoc: built.doc,
      beforeAnnotations: [negComment],
      afterDoc: built.doc,
      afterAnnotations: [negComment],
      draftSteps: [],
      draftMapping: new Mapping(),
    });

    expect(steps).toEqual([
      {
        kind: "annotation",
        action: "upsert",
        entry: { ...negComment, start: 0, end: 3 },
      },
    ]);
  });

  it("comment whose ref survives and bounds are valid emits NO fixup step", () => {
    const built = buildTaggedDoc([tp(["A", tatom("comment_ref", { commentId: "c_ok" }), "B"])]);
    const okComment: AnnotationEntry = {
      id: "c_ok",
      kind: "comment",
      start: 1,
      end: 2,
      startAssoc: -1,
      endAssoc: -1,
    };

    const steps = settleRemovalMarkers({
      beforeDoc: built.doc,
      beforeAnnotations: [okComment],
      afterDoc: built.doc,
      afterAnnotations: [okComment],
      draftSteps: [],
      draftMapping: new Mapping(),
    });

    expect(steps).toEqual([]);
  });

  it("comment whose comment_ref is deleted is removed, and skipped cleanly if already absent in afterAnnotations", () => {
    const built = buildTaggedDoc([tp("No comment ref here")]);
    const cm: AnnotationEntry = {
      id: "c_gone",
      kind: "comment",
      start: 1,
      end: 4,
      startAssoc: -1,
      endAssoc: -1,
    };

    const removeSteps = settleRemovalMarkers({
      beforeDoc: built.doc,
      beforeAnnotations: [cm],
      afterDoc: built.doc,
      afterAnnotations: [cm],
      draftSteps: [],
      draftMapping: new Mapping(),
    });
    expect(removeSteps).toEqual([{ kind: "annotation", action: "remove", entry: cm }]);

    const alreadyGoneSteps = settleRemovalMarkers({
      beforeDoc: built.doc,
      beforeAnnotations: [cm],
      afterDoc: built.doc,
      afterAnnotations: [],
      draftSteps: [],
      draftMapping: new Mapping(),
    });
    expect(alreadyGoneSteps).toEqual([]);
  });

  it("removes non-empty bookmark when fully covered by deletion (including exact boundary match)", () => {
    const built = buildTaggedDoc([tp("0<a><bm:b1>1234</bm:b1><b>5")]);
    const step: Step = {
      kind: "replace",
      from: built.tags.a!,
      to: built.tags.b!,
      slice: Slice.EMPTY,
    };
    const applied = applyStep({ doc: built.doc, annotations: built.annotations }, step);
    const mapping = new Mapping([getStepMap(step)]);

    const fixups = settleRemovalMarkers({
      beforeDoc: built.doc,
      beforeAnnotations: built.annotations,
      afterDoc: applied.doc,
      afterAnnotations: applied.annotations,
      draftSteps: [step],
      draftMapping: mapping,
    });

    expect(fixups.length).toBe(1);
    expect(fixups[0]?.kind).toBe("annotation");
    if (fixups[0]?.kind === "annotation") {
      expect(fixups[0].action).toBe("remove");
      expect(fixups[0].entry.id).toBe("b1");
    }
  });

  it("shrinks partially covered non-empty bookmark without removing it when isFindReplace is false", () => {
    const built = buildTaggedDoc([tp("0<bm:b1>12<a>34</bm:b1>5<b>6")]);
    const step: Step = {
      kind: "replace",
      from: built.tags.a!,
      to: built.tags.b!,
      slice: new Slice([createText("REPLACED")], 0, 0),
    };
    const applied = applyStep({ doc: built.doc, annotations: built.annotations }, step);
    const mapping = new Mapping([getStepMap(step)]);

    const fixups = settleRemovalMarkers({
      beforeDoc: built.doc,
      beforeAnnotations: built.annotations,
      afterDoc: applied.doc,
      afterAnnotations: applied.annotations,
      draftSteps: [step],
      draftMapping: mapping,
      isFindReplace: false,
    });

    expect(fixups).toEqual([]);
  });

  it("clamps partially overlapping bookmark end under isFindReplace: true (exact boundary oldAnn.end === del.to)", () => {
    const built = buildTaggedDoc([tp("0<bm:b1>12<a>34</bm:b1><b>5")]);
    // With endAssoc: 1, applyStep expands the bookmark over replacement text "XYZ",
    // so settleRemovalMarkers MUST clamp it back to built.tags.a!
    const expandedAnnotations: readonly AnnotationEntry[] = built.annotations.map((a) => ({
      ...a,
      endAssoc: 1 as const,
    }));
    const step: Step = {
      kind: "replace",
      from: built.tags.a!,
      to: built.tags.b!,
      slice: new Slice([createText("XYZ")], 0, 0),
    };
    const applied = applyStep({ doc: built.doc, annotations: expandedAnnotations }, step);
    const mapping = new Mapping([getStepMap(step)]);

    const fixups = settleRemovalMarkers({
      beforeDoc: built.doc,
      beforeAnnotations: expandedAnnotations,
      afterDoc: applied.doc,
      afterAnnotations: applied.annotations,
      draftSteps: [step],
      draftMapping: mapping,
      isFindReplace: true,
    });

    expect(fixups.length).toBe(1);
    expect(fixups[0]?.kind).toBe("annotation");
    if (fixups[0]?.kind === "annotation") {
      expect(fixups[0].action).toBe("upsert");
      expect(fixups[0].entry.end).toBe(built.tags.a!);
    }
  });

  it("does NOT clamp bookmark under isFindReplace when del touches only bookmark end (oldAnn.end === del.from)", () => {
    const built = buildTaggedDoc([tp("0<bm:b1>12</bm:b1><a>34<b>5")]);
    const step: Step = {
      kind: "replace",
      from: built.tags.a!,
      to: built.tags.b!,
      slice: new Slice([createText("XYZ")], 0, 0),
    };
    const applied = applyStep({ doc: built.doc, annotations: built.annotations }, step);
    const mapping = new Mapping([getStepMap(step)]);

    const fixups = settleRemovalMarkers({
      beforeDoc: built.doc,
      beforeAnnotations: built.annotations,
      afterDoc: applied.doc,
      afterAnnotations: applied.annotations,
      draftSteps: [step],
      draftMapping: mapping,
      isFindReplace: true,
    });

    expect(fixups).toEqual([]);
  });

  it("point bookmark strictly inside removed range is removed", () => {
    const built = buildTaggedDoc([tp("AB<a>CD<bm:p1/>EF<b>GH")]);
    const step: Step = {
      kind: "replace",
      from: built.tags.a!,
      to: built.tags.b!,
      slice: Slice.EMPTY,
    };
    const applied = applyStep({ doc: built.doc, annotations: built.annotations }, step);
    const mapping = new Mapping([getStepMap(step)]);

    const fixups = settleRemovalMarkers({
      beforeDoc: built.doc,
      beforeAnnotations: built.annotations,
      afterDoc: applied.doc,
      afterAnnotations: applied.annotations,
      draftSteps: [step],
      draftMapping: mapping,
    });

    expect(fixups.length).toBe(1);
    expect(fixups[0]?.kind).toBe("annotation");
    if (fixups[0]?.kind === "annotation") {
      expect(fixups[0].action).toBe("remove");
      expect(fixups[0].entry.id).toBe("p1");
    }
  });

  it("point bookmark at document start (pos === 1) is removed when deletion starts at pos <= 1 and extends past it", () => {
    const built = buildTaggedDoc([tp("<a><bm:p_start/>Hello<b>")]);
    expect(built.annotations[0]?.start).toBe(1);
    const step: Step = {
      kind: "replace",
      from: built.tags.a!,
      to: built.tags.b!,
      slice: Slice.EMPTY,
    };
    const applied = applyStep({ doc: built.doc, annotations: built.annotations }, step);
    const mapping = new Mapping([getStepMap(step)]);

    const fixups = settleRemovalMarkers({
      beforeDoc: built.doc,
      beforeAnnotations: built.annotations,
      afterDoc: applied.doc,
      afterAnnotations: applied.annotations,
      draftSteps: [step],
      draftMapping: mapping,
    });

    expect(fixups.length).toBe(1);
    expect(fixups[0]?.kind).toBe("annotation");
    if (fixups[0]?.kind === "annotation") {
      expect(fixups[0].action).toBe("remove");
      expect(fixups[0].entry.id).toBe("p_start");
    }
  });

  it("point bookmark at interior boundary (p > 1) touching del.from or del.to is preserved", () => {
    const built = buildTaggedDoc([tp("AB<bm:at_from/><a>CD<b><bm:at_to/>EF")]);
    const step: Step = {
      kind: "replace",
      from: built.tags.a!,
      to: built.tags.b!,
      slice: Slice.EMPTY,
    };
    const applied = applyStep({ doc: built.doc, annotations: built.annotations }, step);
    const mapping = new Mapping([getStepMap(step)]);

    const fixups = settleRemovalMarkers({
      beforeDoc: built.doc,
      beforeAnnotations: built.annotations,
      afterDoc: applied.doc,
      afterAnnotations: applied.annotations,
      draftSteps: [step],
      draftMapping: mapping,
    });

    expect(fixups).toEqual([]);
  });

  it("pure insertion step (to === from) never removes point bookmark at doc start", () => {
    const built = buildTaggedDoc([tp("<a><bm:p1/>Hello")]);
    const step: Step = {
      kind: "replace",
      from: 1,
      to: 1,
      slice: new Slice([createText("X")], 0, 0),
    };
    const applied = applyStep({ doc: built.doc, annotations: built.annotations }, step);
    const mapping = new Mapping([getStepMap(step)]);

    const fixups = settleRemovalMarkers({
      beforeDoc: built.doc,
      beforeAnnotations: built.annotations,
      afterDoc: applied.doc,
      afterAnnotations: applied.annotations,
      draftSteps: [step],
      draftMapping: mapping,
    });

    expect(fixups).toEqual([]);
  });

  it("tracks prefixMapping inversion across multiple sequential draft steps", () => {
    // Doc: "0123456789" (positions 1..11)
    // Bookmark b1 covers "678" (pos 7..10)
    // Step 1 inserts "XX" at pos 1 (shifting b1 to 9..12)
    // Step 2 deletes pos 9..12 (which maps back to old 7..10 via prefixMapping.invert()!)
    const built = buildTaggedDoc([tp("012345<bm:b1>678</bm:b1>9")]);
    const s1: Step = {
      kind: "replace",
      from: 1,
      to: 1,
      slice: new Slice([createText("XX")], 0, 0),
    };
    const s2: Step = {
      kind: "replace",
      from: 9,
      to: 12,
      slice: Slice.EMPTY,
    };
    const state1 = applyStep({ doc: built.doc, annotations: built.annotations }, s1);
    const state2 = applyStep(state1, s2);
    const mapping = new Mapping([getStepMap(s1), getStepMap(s2)]);

    const fixups = settleRemovalMarkers({
      beforeDoc: built.doc,
      beforeAnnotations: built.annotations,
      afterDoc: state2.doc,
      afterAnnotations: state2.annotations,
      draftSteps: [s1, s2],
      draftMapping: mapping,
    });

    expect(fixups.length).toBe(1);
    expect(fixups[0]?.kind).toBe("annotation");
    if (fixups[0]?.kind === "annotation") {
      expect(fixups[0].action).toBe("remove");
      expect(fixups[0].entry.id).toBe("b1");
    }
  });
});

describe("L4 buildCellClearFourStepPlan — 4-Step Container Clearing", () => {
  it("throws RangeError if cellOpenPos does not point to a table_cell", () => {
    const built = buildTaggedDoc([tp("Not a cell")]);
    expect(() => buildCellClearFourStepPlan(built.doc, [], 0)).toThrow(RangeError);
  });

  it("removes enclosed non-empty bookmark, relocates enclosed point bookmark & cross-cell bookmarks, and preserves invariants", () => {
    // Layout:
    // table open=0, row open=1
    // cell1 open=2, content=[3..9] (para "ABCD" -> open=3, text 4..8, close=8 -> size=6, cellContentEnd=9, cell close=9)
    // cell2 open=10, content=[11..17] (para "EFGH" -> open=11, text 12..16, close=16 -> cell close=17)
    const built = buildTaggedDoc([ttable(trow([tcell(tp("ABCD")), tcell(tp("EFGH"))]))]);
    const cell1OpenPos = 2;
    const cellContentStart = 3;
    const cellContentEnd = 9;
    const freshInnerSlotBeforeOldRemoval = cellContentEnd + 1; // 10
    const expectedSlotAfterOldRemoval = cellContentStart + 1; // 4

    const annotations: AnnotationEntry[] = [
      // 1. Enclosed non-empty bookmark -> removed
      { id: "enclosed_range", kind: "bookmark", start: 4, end: 7, startAssoc: -1, endAssoc: -1 },
      // 2. Enclosed point bookmark -> relocated to fresh inner slot
      { id: "enclosed_point", kind: "bookmark", start: 5, end: 5, startAssoc: -1, endAssoc: -1 },
      // 3. Cross-cell bookmark starting inside cell1, ending in cell2 -> start relocated
      { id: "cross_start", kind: "bookmark", start: 6, end: 14, startAssoc: -1, endAssoc: -1 },
      // 4. Cross-cell bookmark starting before cell1, ending inside cell1 -> end relocated
      { id: "cross_end", kind: "bookmark", start: 1, end: 6, startAssoc: -1, endAssoc: -1 },
      // 5. Completely outside bookmark in cell2 -> untouched
      { id: "outside", kind: "bookmark", start: 12, end: 15, startAssoc: -1, endAssoc: -1 },
      // 6. Comment inside cell1 -> ignored by buildCellClearFourStepPlan
      { id: "cm_ignored", kind: "comment", start: 4, end: 6, startAssoc: -1, endAssoc: -1 },
    ];

    const steps = buildCellClearFourStepPlan(built.doc, annotations, cell1OpenPos);
    // Step 0: insert fresh empty paragraph
    expect(steps[0]?.kind).toBe("replace");
    if (steps[0]?.kind === "replace") {
      expect(steps[0].from).toBe(cellContentEnd);
      expect(steps[0].to).toBe(cellContentEnd);
      expect(steps[0].slice.content.length).toBe(1);
    }

    // Verify intermediate annotation steps point at freshInnerSlotBeforeOldRemoval (10)
    const annSteps = steps.slice(1, -1);
    expect(annSteps.length).toBe(4);
    expect(annSteps).toEqual([
      { kind: "annotation", action: "remove", entry: annotations[0] },
      {
        kind: "annotation",
        action: "upsert",
        entry: {
          ...annotations[1]!,
          start: freshInnerSlotBeforeOldRemoval,
          end: freshInnerSlotBeforeOldRemoval,
        },
      },
      {
        kind: "annotation",
        action: "upsert",
        entry: { ...annotations[2]!, start: freshInnerSlotBeforeOldRemoval, end: 16 },
      },
      {
        kind: "annotation",
        action: "upsert",
        entry: { ...annotations[3]!, end: freshInnerSlotBeforeOldRemoval },
      },
    ]);

    // Last step removes old children [cellContentStart, cellContentEnd]
    const lastStep = steps[steps.length - 1];
    expect(lastStep).toEqual({
      kind: "replace",
      from: cellContentStart,
      to: cellContentEnd,
      slice: Slice.EMPTY,
    });

    // Execute all 4 steps and verify final document & bookmark annotations are valid!
    const after = applyAllSteps({ doc: built.doc, annotations }, steps);
    expect(
      validateDocumentInvariants(
        after.doc,
        after.annotations.filter((a) => a.kind === "bookmark"),
      ),
    ).toEqual([]);

    expect(after.annotations.find((a) => a.id === "enclosed_range")).toBeUndefined();
    const point = after.annotations.find((a) => a.id === "enclosed_point")!;
    expect(point.start).toBe(expectedSlotAfterOldRemoval);
    expect(point.end).toBe(expectedSlotAfterOldRemoval);

    const crossStart = after.annotations.find((a) => a.id === "cross_start")!;
    expect(crossStart.start).toBe(expectedSlotAfterOldRemoval);
    // old end=14 shifted by +2 (fresh <p></p> inserted at 9) then -6 (old content 3..9 removed) => 10
    expect(crossStart.end).toBe(10);

    const crossEnd = after.annotations.find((a) => a.id === "cross_end")!;
    expect(crossEnd.start).toBe(1);
    expect(crossEnd.end).toBe(expectedSlotAfterOldRemoval);

    const outside = after.annotations.find((a) => a.id === "outside")!;
    expect(outside.start).toBe(8);
    expect(outside.end).toBe(11);
  });
});
