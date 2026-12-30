import { describe, expect, it } from "vitest";
import {
  type AnnotationEntry,
  addMark,
  canonicalizeMarks,
  createAtom,
  createDocument,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  DEFAULT_SECTION_PROPS,
  isValidMark,
  type Mark,
  mergeMarks,
  normalizeMark,
  removeMark,
  sameMark,
  serializeMarkSetKey,
} from "../../src/l0-model/index.ts";
import { commitSelectionWrite, FocusOwnerStatechart } from "../../src/l2-selection/index.ts";
import {
  type AttrStep,
  applyStep,
  formatStepSummary,
  getStepMap,
  invertStep,
  type KernelDocState,
  Mapping,
  type MarkStep,
  patchRootGovernanceFlagsInStepPairs,
  type ReplaceStep,
  rebaseStep,
  Slice,
  type Step,
  StepMap,
} from "../../src/l5-step/index.ts";
import {
  createHistoryState,
  performRedo,
  performUndo,
  rebaseHistoryAcrossRemote,
  recordLocalHistoryTransaction,
  sealTopHistoryCoalescing,
} from "../../src/l6-history/index.ts";
import {
  AuthoritativeCollabServer,
  createCollabClientState,
  getSendableSteps,
  prependRollbackToFrontier,
  receiveAuthoritativeSteps,
  recordLocalCollabSteps,
  retagUnconfirmedHistoryEntryId,
  type WireStepEnvelope,
} from "../../src/l7-collab/index.ts";

function makeKernelState(
  doc = createDocument([createParagraph([createText("Hello World")])]),
  annotations: readonly AnnotationEntry[] = [],
): KernelDocState {
  return { doc, annotations };
}

describe("L2 FocusOwnerStatechart — full state transition & epoch coverage", () => {
  it("tracks surface/overlay transitions, monotonic epochs, and command settlement", () => {
    const chart = new FocusOwnerStatechart();
    expect(chart.getSnapshot()).toEqual({
      owner: "document_surface",
      epoch: 0,
      lastCause: "init",
    });

    // Document mutation while already on document_surface must NOT bump epoch or overwrite cause
    const noOpSettle = chart.settleAfterCommand("document_mutation", "insert_text");
    expect(noOpSettle).toEqual({
      owner: "document_surface",
      epoch: 0,
      lastCause: "init",
    });

    // Hold surface for overlay
    const epoch1 = chart.holdSurface("color_popover", "open_popover");
    expect(epoch1).toBe(1);
    expect(chart.getSnapshot()).toEqual({
      owner: "overlay:color_popover",
      epoch: 1,
      lastCause: "open_popover",
    });

    // UI / host_side_effect commands do NOT steal focus back from overlay
    expect(chart.settleAfterCommand("ui", "toggle_panel").owner).toBe("overlay:color_popover");
    expect(chart.getSnapshot().epoch).toBe(1);
    expect(chart.settleAfterCommand("host_side_effect", "save_file").owner).toBe(
      "overlay:color_popover",
    );
    expect(chart.getSnapshot().epoch).toBe(1);

    // Stale epoch handBack is ignored
    expect(chart.handBack(999, "stale_timer")).toEqual({
      owner: "overlay:color_popover",
      epoch: 1,
      lastCause: "open_popover",
    });

    // Matching epoch handBack returns focus and increments epoch to 2
    const afterHandBack = chart.handBack(1, "popover_close");
    expect(afterHandBack).toEqual({
      owner: "document_surface",
      epoch: 2,
      lastCause: "popover_close",
    });

    // Hold again and settle via document_mutation command
    const epoch3 = chart.holdSurface("dialog", "open_dialog");
    expect(epoch3).toBe(3);
    const settled = chart.settleAfterCommand("document_mutation", "insert_text");
    expect(settled).toEqual({
      owner: "document_surface",
      epoch: 4,
      lastCause: "command:insert_text",
    });
  });
});

describe("L7 prependRollbackToFrontier — mirror shift & rollback composition", () => {
  it("shifts existing frontier mirrors by +1 and preserves rollback + frontier maps without rebasedMap", () => {
    const m0 = new StepMap([[1, 0, 2]]);
    const m1 = new StepMap([[1, 2, 0]]);
    const frontier = new Mapping([m0, m1], new Map([[0, 1]]));
    const rollback = new StepMap([[5, 3, 0]]);

    const withoutRebased = prependRollbackToFrontier(frontier, rollback);
    expect(withoutRebased.maps).toEqual([rollback, m0, m1]);
    expect(withoutRebased.mirrors.get(1)).toBe(2);
    expect(withoutRebased.mirrors.get(0)).toBeUndefined();
    // Mapping position 10 goes through rollback (10 -> 7), m0 (7 -> 9), m1 (9 -> 7)
    expect(withoutRebased.map(10, 1)).toBe(7);

    const rebased = new StepMap([[5, 0, 3]]);
    const withRebased = prependRollbackToFrontier(frontier, rollback, rebased);
    expect(withRebased.maps).toEqual([rollback, m0, m1, rebased]);
    expect(withRebased.mirrors.get(0)).toBe(3);
    expect(withRebased.mirrors.get(1)).toBe(2);
  });
});

describe("L0 marks — edge validation, normalization identity, and serialization", () => {
  it("validates bare and structured marks strictly against invalid shapes and attr values", () => {
    expect(isValidMark("bold")).toBe(true);
    expect(isValidMark("unknown_mark")).toBe(false);
    expect(isValidMark(null)).toBe(false);
    expect(isValidMark([])).toBe(false);
    expect(isValidMark(42)).toBe(false);
    expect(isValidMark({ type: "text_color", extraKey: 1 })).toBe(false);
    expect(isValidMark({ type: "text_color", attrs: null })).toBe(false);
    expect(isValidMark({ type: "text_color", attrs: [] })).toBe(false);
    expect(isValidMark({ type: "font_size", attrs: { size: Number.NaN } })).toBe(false);
    expect(isValidMark({ type: "font_size", attrs: { size: Number.POSITIVE_INFINITY } })).toBe(
      false,
    );
    expect(isValidMark({ type: "font_size", attrs: { nested: {} } })).toBe(false);
    expect(
      isValidMark({
        type: "font_size",
        attrs: { size: 14, bold: true, label: "h1", optional: undefined },
      }),
    ).toBe(false);
    expect(
      isValidMark({
        type: "font_size",
        attrs: { sizePx: 14, optional: undefined },
      }),
    ).toBe(true);
  });

  it("preserves reference identity for already-canonical marks and strips undefined/unsorted attrs", () => {
    const canonical: Mark = { type: "link", attrs: { a: "1", b: "2" } };
    expect(normalizeMark(canonical)).toBe(canonical);

    const withUndefined: Mark = {
      type: "link",
      attrs: { a: "1", b: undefined as unknown as string },
    };
    const normUndefined = normalizeMark(withUndefined);
    expect(normUndefined).not.toBe(withUndefined);
    expect(normUndefined).toEqual({ type: "link", attrs: { a: "1" } });

    const allUndefined: Mark = {
      type: "link",
      attrs: { a: undefined as unknown as string },
    };
    expect(normalizeMark(allUndefined)).toBe("link");

    const unsorted: Mark = { type: "link", attrs: { z: "last", a: "first" } };
    const normUnsorted = normalizeMark(unsorted);
    expect(normUnsorted).not.toBe(unsorted);
    expect(Object.keys((normUnsorted as { attrs: Record<string, unknown> }).attrs)).toEqual([
      "a",
      "z",
    ]);

    // sameMark edge branches
    expect(sameMark(canonical, { type: "link", attrs: { a: "1" } })).toBe(false);
    expect(sameMark(canonical, { type: "link", attrs: { a: "1", b: "999" } })).toBe(false);
    expect(sameMark(canonical, { type: "highlight", attrs: { a: "1", b: "2" } })).toBe(false);
    expect(sameMark("bold", canonical)).toBe(false);
  });

  it("handles canonicalizeMarks, addMark/removeMark identity, mergeMarks, and serializeMarkSetKey", () => {
    expect(canonicalizeMarks([])).toEqual([]);
    expect(canonicalizeMarks(undefined)).toEqual([]);

    const base: readonly Mark[] = ["bold", { type: "text_color", attrs: { color: "#dc2626" } }];
    // Adding identical mark returns exact same array reference
    expect(addMark(base, "bold")).toBe(base);
    expect(addMark(base, { type: "text_color", attrs: { color: "#dc2626" } })).toBe(base);

    // Removing absent or mismatched parameterized mark returns exact same reference
    expect(removeMark(base, "italic")).toBe(base);
    expect(removeMark(base, { type: "text_color", attrs: { color: "#000000" } })).toBe(base);
    expect(removeMark(base, { type: "text_color", attrs: { color: "#dc2626" } })).toEqual(["bold"]);
    expect(removeMark(base, "text_color")).toEqual(["bold"]);

    expect(mergeMarks(base, [])).toEqual(base);
    expect(mergeMarks(base, ["italic"])).toEqual([
      "bold",
      "italic",
      { type: "text_color", attrs: { color: "#dc2626" } },
    ]);

    expect(serializeMarkSetKey([])).toBe("");
    expect(serializeMarkSetKey(base)).toBe('bold,text_color{"color":"#dc2626"}');
  });
});

describe("L5 steps — applyStep, invertStep, rebaseStep, formatStepSummary, governance patching", () => {
  it("formats all 4 step kinds deterministically and produces EMPTY StepMap for no-op replace", () => {
    const rStep: ReplaceStep = { kind: "replace", from: 2, to: 4, slice: Slice.EMPTY };
    const aStep: AttrStep = { kind: "attr", pos: 0, attrs: { align: "center" } };
    const mStep: MarkStep = {
      kind: "mark",
      op: "add",
      from: 1,
      to: 5,
      mark: { type: "text_color", attrs: { color: "#dc2626" } },
    };
    const annStep: Step = {
      kind: "annotation",
      action: "upsert",
      entry: { id: "c1", kind: "comment", start: 1, end: 4, startAssoc: 1, endAssoc: -1 },
    };
    expect(formatStepSummary(rStep)).toBe("Replace(2..4, slice=0)");
    expect(formatStepSummary(aStep)).toBe("Attr(pos=0)");
    expect(formatStepSummary(mStep)).toBe('Mark(add text_color{"color":"#dc2626"} 1..5)');
    expect(formatStepSummary(annStep)).toBe("Annotation(upsert comment:c1 [1..4])");

    const noopReplace: ReplaceStep = { kind: "replace", from: 3, to: 3, slice: Slice.EMPTY };
    expect(getStepMap(noopReplace)).toBe(StepMap.EMPTY);
    expect(getStepMap(aStep)).toBe(StepMap.EMPTY);
  });

  it("updates nested container attrs (table cell & paragraph), throws on invalid pos, and preserves sibling identity", () => {
    const doc = createDocument([
      createParagraph([createText("Before")]),
      createTable([
        createTableRow([
          createTableCell([createParagraph([createText("CellA")])]),
          createTableCell([createParagraph([createText("CellB")])]),
        ]),
      ]),
    ]);
    const state = makeKernelState(doc);
    // Paragraph 0 is [0..8) (size 8). Table opens at 8, row opens at 9, cell0 opens at 10, para inside cell0 opens at 11
    const step: AttrStep = { kind: "attr", pos: 11, attrs: { align: "right" } };
    const after = applyStep(state, step);
    expect(after.doc.children[0]).toBe(doc.children[0]); // untouched sibling keeps ===
    const table = after.doc.children[1]!;
    expect(table.kind).toBe("table");
    if (table.kind === "table") {
      const row = table.children[0]!;
      expect(row.children[1]).toBe((doc.children[1] as typeof table).children[0]!.children[1]);
      expect(row.children[0]!.children[0]!.kind).toBe("paragraph");
      if (row.children[0]!.children[0]!.kind === "paragraph") {
        expect(row.children[0]!.children[0]!.attrs.align).toBe("right");
      }
    }

    // Exact inverse restores original attrs
    const inv = invertStep(state, step);
    expect(inv).toHaveLength(1);
    const restored = applyStep(after, inv[0]!);
    expect(restored.doc).toEqual(doc);

    // Invalid pos throws RangeError with diagnostic message
    expect(() => applyStep(state, { kind: "attr", pos: 999, attrs: { align: "left" } })).toThrow(
      /AttrStep target container not found at opening token pos 999/,
    );
  });

  it("applies and inverts MarkStep on partial text splits, inline atoms, and nested table paragraphs while preserving === on untouched subtrees", () => {
    const atom = createAtom("page_number");
    const doc = createDocument([
      createParagraph([createText("abcdef"), atom]),
      createParagraph([createText("untouched")]),
      createTable([createTableRow([createTableCell([createParagraph([createText("tbl")])])])]),
    ]);
    const state = makeKernelState(doc);

    // Empty / reversed range returns exact same state ref
    expect(applyStep(state, { kind: "mark", op: "add", from: 3, to: 3, mark: "bold" })).toBe(state);
    expect(applyStep(state, { kind: "mark", op: "add", from: 5, to: 2, mark: "bold" })).toBe(state);

    // Partial split on "abcdef" [3..5) ("cd") + atom at [7..8)
    const addMid: MarkStep = { kind: "mark", op: "add", from: 3, to: 8, mark: "bold" };
    const afterMid = applyStep(state, addMid);
    expect(afterMid.doc.children[1]).toBe(doc.children[1]); // untouched paragraph ===
    expect(afterMid.doc.children[2]).toBe(doc.children[2]); // untouched table ===
    const p0 = afterMid.doc.children[0]!;
    if (p0.kind === "paragraph") {
      expect(p0.children.length).toBe(3);
      expect(p0.children[0]!.kind === "text" && p0.children[0]!.text).toBe("ab");
      expect(p0.children[0]!.id.endsWith("_l")).toBe(true);
      expect(p0.children[1]!.kind === "text" && p0.children[1]!.text).toBe("cdef");
      expect(p0.children[1]!.marks).toEqual(["bold"]);
      expect(p0.children[2]!.kind).toBe("page_number");
      expect(p0.children[2]!.marks).toEqual(["bold"]);
    }

    // Also test right suffix split `_r` by marking only [1..3) ("ab")
    const afterPrefixMark = applyStep(state, {
      kind: "mark",
      op: "add",
      from: 1,
      to: 3,
      mark: "italic",
    });
    const p0Pref = afterPrefixMark.doc.children[0]!;
    if (p0Pref.kind === "paragraph") {
      expect(p0Pref.children[0]!.kind === "text" && p0Pref.children[0]!.text).toBe("ab");
      expect(p0Pref.children[1]!.kind === "text" && p0Pref.children[1]!.text).toBe("cdef");
      expect(p0Pref.children[1]!.id.endsWith("_r")).toBe(true);
    }

    // Re-applying identical mark over same range is a strict === no-op (both text & atom)
    expect(applyStep(afterMid, addMid)).toBe(afterMid);
    // Removing a mark not present on range is a strict === no-op
    expect(
      applyStep(afterMid, { kind: "mark", op: "remove", from: 1, to: 8, mark: "italic" }),
    ).toBe(afterMid);

    // Overwriting parameterized mark (#dc2626 -> #2563eb) inverts back to #dc2626
    const addRed: MarkStep = {
      kind: "mark",
      op: "add",
      from: 2,
      to: 6,
      mark: { type: "text_color", attrs: { color: "#dc2626" } },
    };
    const afterRed = applyStep(afterMid, addRed);
    const addBlue: MarkStep = {
      kind: "mark",
      op: "add",
      from: 1,
      to: 7,
      mark: { type: "text_color", attrs: { color: "#2563eb" } },
    };
    const afterBlue = applyStep(afterRed, addBlue);
    const stripIds = (para: (typeof doc.children)[number]) =>
      para.kind === "paragraph"
        ? para.children.map((c) =>
            c.kind === "text"
              ? { kind: c.kind, text: c.text, marks: c.marks }
              : { kind: c.kind, marks: c.marks },
          )
        : [];

    const invBlue = invertStep(afterRed, addBlue);
    let restoredRed = afterBlue;
    for (const s of invBlue) restoredRed = applyStep(restoredRed, s);
    expect(stripIds(restoredRed.doc.children[0]!)).toEqual(stripIds(afterRed.doc.children[0]!));

    // Removing red mark inverts back to adding red mark
    const removeRed: MarkStep = { kind: "mark", op: "remove", from: 2, to: 6, mark: "text_color" };
    const afterRemoved = applyStep(afterRed, removeRed);
    const invRemoveRed = invertStep(afterRed, removeRed);
    let restoredFromRemove = afterRemoved;
    for (const s of invRemoveRed) restoredFromRemove = applyStep(restoredFromRemove, s);
    expect(stripIds(restoredFromRemove.doc.children[0]!)).toEqual(
      stripIds(afterRed.doc.children[0]!),
    );

    // Mark text inside table cell (document -> table -> row -> cell -> paragraph)
    // p0 size = 9 ([0..9)), p1 size = 11 ([9..20)), table opens at 20, row 21, cell 22, para 23, "tbl" at [24..27)
    const tableMark: MarkStep = { kind: "mark", op: "add", from: 24, to: 27, mark: "italic" };
    const afterTableMark = applyStep(state, tableMark);
    expect(afterTableMark.doc.children[0]).toBe(doc.children[0]);
    expect(afterTableMark.doc.children[1]).toBe(doc.children[1]);
    const tNode = afterTableMark.doc.children[2]!;
    if (tNode.kind === "table") {
      const cellP = tNode.children[0]!.children[0]!.children[0]!;
      expect(cellP.kind === "paragraph" && cellP.children[0]!.marks).toEqual(["italic"]);
    }
  });

  it("handles ReplaceStep no-op identity, AnnotationStep upsert/remove/invert, and affected-annotation restore", () => {
    const ann1: AnnotationEntry = {
      id: "a1",
      kind: "comment",
      start: 2,
      end: 5,
      startAssoc: 1,
      endAssoc: -1,
      text: "orig",
    };
    const ann2: AnnotationEntry = {
      id: "a2",
      kind: "bookmark",
      start: 8,
      end: 10,
      startAssoc: -1,
      endAssoc: 1,
    };
    const state = makeKernelState(createDocument([createParagraph([createText("0123456789ab")])]), [
      ann1,
      ann2,
    ]);

    // No-op replace keeps exact === state reference
    const noop: ReplaceStep = { kind: "replace", from: 4, to: 4, slice: Slice.EMPTY };
    expect(applyStep(state, noop)).toBe(state);

    // Pure insertion at pos 12 (after both annotations) leaves annotation coordinates unchanged
    const insTail: ReplaceStep = {
      kind: "replace",
      from: 13,
      to: 13,
      slice: new Slice([createText("XY")], 0, 0),
    };
    const afterIns = applyStep(state, insTail);
    expect(afterIns.annotations).toBe(state.annotations);
    // Pure insertion invert produces ONLY 1 replace step (no spurious annotation upserts)
    expect(invertStep(state, insTail)).toHaveLength(1);

    // Deleting [1..6) covers ann1 [2..5] -> invertStep emits annotation upsert for ann1 ONLY
    const delHead: ReplaceStep = { kind: "replace", from: 1, to: 6, slice: Slice.EMPTY };
    const invDel = invertStep(state, delHead);
    expect(invDel.some((s) => s.kind === "annotation" && s.entry.id === "a1")).toBe(true);
    expect(invDel.some((s) => s.kind === "annotation" && s.entry.id === "a2")).toBe(false);
    const afterDel = applyStep(state, delHead);
    let undone = afterDel;
    for (const s of invDel) undone = applyStep(undone, s);
    expect(undone.annotations).toEqual(state.annotations);

    // AnnotationStep remove missing -> strict === no-op, invert -> []
    const rmMissing: Step = {
      kind: "annotation",
      action: "remove",
      entry: { ...ann1, id: "nope" },
    };
    expect(applyStep(state, rmMissing)).toBe(state);
    expect(invertStep(state, rmMissing)).toEqual([]);

    // AnnotationStep upsert existing -> replaces in place, invert restores prev
    const updatedAnn1: AnnotationEntry = { ...ann1, text: "edited" };
    const upsertExisting: Step = { kind: "annotation", action: "upsert", entry: updatedAnn1 };
    const afterUpsert = applyStep(state, upsertExisting);
    expect(afterUpsert.annotations.find((a) => a.id === "a1")?.text).toBe("edited");
    expect(invertStep(state, upsertExisting)).toEqual([
      { kind: "annotation", action: "upsert", entry: ann1 },
    ]);

    // AnnotationStep upsert brand-new -> appends, invert removes
    const ann3: AnnotationEntry = { ...ann1, id: "a3" };
    const upsertNew: Step = { kind: "annotation", action: "upsert", entry: ann3 };
    expect(invertStep(state, upsertNew)).toEqual([
      { kind: "annotation", action: "remove", entry: ann3 },
    ]);
  });

  it("enforces L7 Structural Safety Gate in rebaseStep across Replace/Attr/Mark/Annotation", () => {
    const doc = createDocument([
      createParagraph([createText("Hello")]),
      createTable([createTableRow([createTableCell([createParagraph([createText("C")])])])]),
      createParagraph([createText("World")]),
    ]);
    // Pure deletion subsumed by remote deletion returns null
    const subMap = new Mapping([new StepMap([[1, 5, 0]])]);
    expect(rebaseStep({ kind: "replace", from: 2, to: 4, slice: Slice.EMPTY }, subMap)).toBeNull();

    // Structural split (openStart=1, openEnd=0) or join (openStart=0, openEnd=1) in deleted region -> null
    const openStartOnly: ReplaceStep = {
      kind: "replace",
      from: 2,
      to: 2,
      slice: new Slice([createParagraph([])], 1, 0),
    };
    expect(rebaseStep(openStartOnly, subMap)).toBeNull();
    const openEndOnly: ReplaceStep = {
      kind: "replace",
      from: 2,
      to: 4,
      slice: new Slice([createParagraph([])], 0, 1),
    };
    expect(rebaseStep(openEndOnly, subMap)).toBeNull();

    // targetDoc checks: out-of-bounds -> null
    expect(
      rebaseStep(
        { kind: "replace", from: 999, to: 999, slice: new Slice([createText("x")], 0, 0) },
        new Mapping(),
        doc,
      ),
    ).toBeNull();

    // Empty slice across different depths (p0 text pos 2, depth 1 -> table cell text pos 11, depth 4) -> null
    expect(
      rebaseStep({ kind: "replace", from: 2, to: 11, slice: Slice.EMPTY }, new Mapping(), doc),
    ).toBeNull();

    // Open wrapper mismatch on openStart > 0 (table_row slice inside paragraph target) -> null
    expect(
      rebaseStep(
        {
          kind: "replace",
          from: 2,
          to: 3,
          slice: new Slice([createTableRow([createTableCell([createParagraph([])])])], 1, 1),
        },
        new Mapping(),
        doc,
      ),
    ).toBeNull();

    // Mismatched openStart vs openEnd depths -> null
    expect(
      rebaseStep(
        {
          kind: "replace",
          from: 2,
          to: 3,
          slice: new Slice([createParagraph([])], 1, 0),
        },
        new Mapping(),
        doc,
      ),
    ).toBeNull();

    // AttrStep: pos === -1 passes through; deleted pos -> null; inline/out-of-bounds pos in targetDoc -> null
    const rootAttr: AttrStep = {
      kind: "attr",
      pos: -1,
      attrs: { readOnly: true, sectionProps: DEFAULT_SECTION_PROPS },
    };
    expect(rebaseStep(rootAttr, subMap, doc)).toBe(rootAttr);
    const delBlockMap = new Mapping([new StepMap([[0, 7, 0]])]);
    expect(
      rebaseStep({ kind: "attr", pos: 0, attrs: { align: "center" } }, delBlockMap, doc),
    ).toBeNull();
    // Inline position (pos=2 inside "Hello") is NOT a container opening -> null
    expect(
      rebaseStep({ kind: "attr", pos: 2, attrs: { align: "center" } }, new Mapping(), doc),
    ).toBeNull();
    // Out-of-bounds pos -> null
    expect(
      rebaseStep({ kind: "attr", pos: 500, attrs: { align: "center" } }, new Mapping(), doc),
    ).toBeNull();
    // Valid block opening pos=0 passes
    expect(
      rebaseStep({ kind: "attr", pos: 0, attrs: { align: "center" } }, new Mapping(), doc),
    ).toEqual({ kind: "attr", pos: 0, attrs: { align: "center" } });

    // MarkStep: collapsed range returns null; valid range shifts & normalizes
    expect(
      rebaseStep({ kind: "mark", op: "add", from: 2, to: 4, mark: "bold" }, subMap),
    ).toBeNull();
    const shiftMap = new Mapping([new StepMap([[1, 0, 3]])]);
    expect(
      rebaseStep(
        {
          kind: "mark",
          op: "add",
          from: 2,
          to: 5,
          mark: { type: "link", attrs: { z: "1", a: "2" } },
        },
        shiftMap,
      ),
    ).toEqual({
      kind: "mark",
      op: "add",
      from: 5,
      to: 8,
      mark: { type: "link", attrs: { a: "2", z: "1" } },
    });

    // AnnotationStep: remove passes through; upsert maps endpoints with clamp
    const rmAnn: Step = {
      kind: "annotation",
      action: "remove",
      entry: { id: "a", kind: "comment", start: 2, end: 4, startAssoc: 1, endAssoc: -1 },
    };
    expect(rebaseStep(rmAnn, shiftMap)).toBe(rmAnn);
    const upAnn: Step = {
      kind: "annotation",
      action: "upsert",
      entry: { id: "b", kind: "comment", start: 2, end: 4, startAssoc: 1, endAssoc: -1 },
    };
    expect(rebaseStep(upAnn, subMap)).toEqual({
      kind: "annotation",
      action: "upsert",
      entry: { id: "b", kind: "comment", start: 1, end: 1, startAssoc: 1, endAssoc: -1 },
    });
  });

  it("patches root governance flags selectively in step pairs while preserving identity when untouched", () => {
    const items = [
      {
        forwardSteps: [{ kind: "attr", pos: 0, attrs: { align: "left" } }] as readonly Step[],
        inverseSteps: [
          {
            kind: "attr",
            pos: -1,
            attrs: {
              readOnly: false,
              trackRevisions: false,
              sectionProps: DEFAULT_SECTION_PROPS,
            },
          },
        ] as readonly Step[],
      },
      {
        forwardSteps: [
          { kind: "mark", op: "add", from: 1, to: 2, mark: "bold" },
        ] as readonly Step[],
        inverseSteps: [
          { kind: "mark", op: "remove", from: 1, to: 2, mark: "bold" },
        ] as readonly Step[],
      },
    ];

    // No flags provided -> exact === return
    expect(patchRootGovernanceFlagsInStepPairs(items, {})).toBe(items);

    // Patching items with no root AttrStep -> exact === return
    const noRootOnly = [items[1]!];
    expect(patchRootGovernanceFlagsInStepPairs(noRootOnly, { readOnly: true })).toBe(noRootOnly);

    // Patch readOnly only: leaves trackRevisions intact, preserves untouched item[1] reference
    const patchedRo = patchRootGovernanceFlagsInStepPairs(items, { readOnly: true });
    expect(patchedRo[1]).toBe(items[1]);
    expect(patchedRo[0]!.forwardSteps).toBe(items[0]!.forwardSteps);
    expect((patchedRo[0]!.inverseSteps[0] as AttrStep).attrs).toEqual({
      readOnly: true,
      trackRevisions: false,
      sectionProps: DEFAULT_SECTION_PROPS,
    });

    // Patch trackRevisions only
    const patchedRev = patchRootGovernanceFlagsInStepPairs(items, { trackRevisions: true });
    expect((patchedRev[0]!.inverseSteps[0] as AttrStep).attrs).toEqual({
      readOnly: false,
      trackRevisions: true,
      sectionProps: DEFAULT_SECTION_PROPS,
    });
  });
});

describe("L6 history — coalescing, fail-closed undo, selection restore, and remote rebase", () => {
  it("handles sealTopHistoryCoalescing, empty transactions, storedMarks selection, and fail-closed invalid undo", () => {
    const h0 = createHistoryState();
    expect(sealTopHistoryCoalescing(h0)).toBe(h0);

    const state0 = makeKernelState(createDocument([createParagraph([createText("ab")])]));
    const sel0 = commitSelectionWrite(
      state0.doc,
      { kind: "text", anchor: 3, head: 3, storedMarks: ["bold"] },
      "init",
    );
    // Empty steps returns exact same history ref
    expect(recordLocalHistoryTransaction(h0, state0, sel0, sel0, [], "insert_text", true)).toBe(h0);

    // Empty undo/redo returns performed: false
    expect(performUndo(h0, state0, sel0).performed).toBe(false);
    expect(performRedo(h0, state0, sel0).performed).toBe(false);

    // Record coalescable insert "c" then "d"
    const stepC: ReplaceStep = {
      kind: "replace",
      from: 3,
      to: 3,
      slice: new Slice([createText("c")], 0, 0),
    };
    const state1 = applyStep(state0, stepC);
    const sel1 = commitSelectionWrite(
      state1.doc,
      { kind: "text", anchor: 4, head: 4 },
      "local_command",
    );
    const h1 = recordLocalHistoryTransaction(h0, state0, sel0, sel1, [stepC], "insert_text", true);
    expect(h1.nextEntryId).toBe(2);
    expect(h1.undoBranch[0]!.selectionBefore).toMatchObject({ storedMarks: ["bold"] });

    const stepD: ReplaceStep = {
      kind: "replace",
      from: 4,
      to: 4,
      slice: new Slice([createText("d")], 0, 0),
    };
    const state2 = applyStep(state1, stepD);
    const sel2 = commitSelectionWrite(
      state2.doc,
      { kind: "text", anchor: 5, head: 5 },
      "local_command",
    );
    const h2 = recordLocalHistoryTransaction(h1, state1, sel1, sel2, [stepD], "insert_text", true);
    expect(h2.undoBranch).toHaveLength(1);
    expect(h2.undoBranch[0]!.entryId).toBe(2);
    expect(h2.nextEntryId).toBe(3);
    expect(h2.undoBranch[0]!.forwardSteps).toHaveLength(2);
    expect(h2.undoBranch[0]!.inverseSteps).toHaveLength(2);

    // Sealing top coalescing marks coalescable=false; calling again returns === ref
    const sealed = sealTopHistoryCoalescing(h2);
    expect(sealed.undoBranch[0]!.coalescable).toBe(false);
    expect(sealTopHistoryCoalescing(sealed)).toBe(sealed);

    // Undo with hasConcurrentRemoteEdits=false restores recorded selectionBefore (with storedMarks!)
    const undoLocal = performUndo(sealed, state2, sel2, false);
    expect(undoLocal.performed).toBe(true);
    expect(undoLocal.selection.head).toBe(3);
    expect(undoLocal.selection.storedMarks).toEqual(["bold"]);
    expect(undoLocal.history.nextEntryId).toBe(4);
    expect(undoLocal.history.redoBranch[0]!.coalescable).toBe(false);

    // Undo with hasConcurrentRemoteEdits=true maps selection instead of restoring selectionBefore
    const selElsewhere = commitSelectionWrite(
      state2.doc,
      { kind: "text", anchor: 1, head: 1 },
      "keyboard_nav",
    );
    const undoRemote = performUndo(sealed, state2, selElsewhere, true);
    expect(undoRemote.performed).toBe(true);
    expect(undoRemote.selection.head).toBe(1);

    // Redo restores state2
    const redoRes = performRedo(
      undoLocal.history,
      { doc: undoLocal.doc, annotations: undoLocal.annotations },
      undoLocal.selection,
    );
    expect(redoRes.performed).toBe(true);
    expect(redoRes.doc).toEqual(state2.doc);

    // Fail-closed: corrupt inverse step throwing Error during applyStep drops item safely without throwing
    const throwingHistory = {
      nextEntryId: 10,
      undoBranch: [
        {
          entryId: 9,
          commandId: "bad",
          coalescable: false,
          forwardSteps: [],
          inverseSteps: [{ kind: "attr", pos: 999, attrs: { align: "left" } }] as readonly Step[],
          selectionBefore: { kind: "text", anchor: 1, head: 1 } as const,
          selectionBeforeKey: "text:1:1",
          selectionAfterKey: "text:1:1",
        },
      ],
      redoBranch: [],
    };
    const failedThrow = performUndo(throwingHistory, state0, sel0);
    expect(failedThrow.performed).toBe(false);
    expect(failedThrow.history.undoBranch).toHaveLength(0);
    expect(failedThrow.doc).toBe(state0.doc);

    // Fail-closed: inverse step violating L0 schema invariants (emptying document to 0 blocks) is rejected
    const emptyDocStep: ReplaceStep = { kind: "replace", from: 0, to: 4, slice: Slice.EMPTY };
    const invalidSchemaHistory = {
      nextEntryId: 11,
      undoBranch: [
        {
          entryId: 10,
          commandId: "empty_doc",
          coalescable: false,
          forwardSteps: [],
          inverseSteps: [emptyDocStep],
          selectionBefore: { kind: "text", anchor: 1, head: 1 } as const,
          selectionBeforeKey: "text:1:1",
          selectionAfterKey: "text:1:1",
        },
      ],
      redoBranch: [],
    };
    const failedSchema = performUndo(invalidSchemaHistory, state0, sel0);
    expect(failedSchema.performed).toBe(false);
    expect(failedSchema.history.undoBranch).toHaveLength(0);
    expect(failedSchema.doc).toBe(state0.doc);
  });

  it("rebases partially confirmed coalesced history items and drops invalidated items cleanly", () => {
    const state0 = makeKernelState(createDocument([createParagraph([createText("Hello")])]));
    const sel0 = commitSelectionWrite(state0.doc, { kind: "text", anchor: 6, head: 6 }, "init");
    const h0 = createHistoryState();

    // Empty rebase returns exact same history ref
    expect(rebaseHistoryAcrossRemote(h0, new Mapping())).toBe(h0);

    // Build a 2-step coalesced history item
    const s1: ReplaceStep = {
      kind: "replace",
      from: 6,
      to: 6,
      slice: new Slice([createText("1")], 0, 0),
    };
    const st1 = applyStep(state0, s1);
    const sel1 = commitSelectionWrite(
      st1.doc,
      { kind: "text", anchor: 7, head: 7 },
      "local_command",
    );
    const h1 = recordLocalHistoryTransaction(h0, state0, sel0, sel1, [s1], "insert_text", true);

    const s2: ReplaceStep = {
      kind: "replace",
      from: 7,
      to: 7,
      slice: new Slice([createText("2")], 0, 0),
    };
    const st2 = applyStep(st1, s2);
    const sel2 = commitSelectionWrite(
      st2.doc,
      { kind: "text", anchor: 8, head: 8 },
      "local_command",
    );
    const h2 = recordLocalHistoryTransaction(h1, st1, sel1, sel2, [s2], "insert_text", true);

    const entryId = h2.undoBranch[0]!.entryId;
    // Simulate remote insert of 2 chars at pos 1 while ONLY s2 was unconfirmed (s1 already confirmed)
    const remoteMap = new Mapping([new StepMap([[1, 0, 2]])]);
    const rebasedS2: ReplaceStep = {
      kind: "replace",
      from: 9,
      to: 9,
      slice: new Slice([createText("2")], 0, 0),
    };
    const rebasedInvS2: ReplaceStep = { kind: "replace", from: 9, to: 10, slice: Slice.EMPTY };

    const rebased = rebaseHistoryAcrossRemote(
      h2,
      remoteMap,
      new Set([entryId]),
      new Map([[entryId, { forwardSteps: [rebasedS2], inverseSteps: [rebasedInvS2] }]]),
    );
    expect(rebased.undoBranch).toHaveLength(1);
    expect(rebased.undoBranch[0]!.coalescable).toBe(false);
    expect(rebased.undoBranch[0]!.forwardSteps).toHaveLength(2);
    expect(rebased.undoBranch[0]!.inverseSteps).toHaveLength(2);
    expect(rebased.undoBranch[0]!.selectionBefore).toMatchObject({ anchor: 8, head: 8 });

    // Simulate remote deleting the entire paragraph text so confirmed item's inverse drops to null
    const wipeMap = new Mapping([new StepMap([[1, 10, 0]])]);
    const afterWipe = rebaseHistoryAcrossRemote(h2, wipeMap);
    expect(afterWipe.undoBranch).toHaveLength(0);
  });
});

describe("L7 ot-collab — retagging, mixed own/remote acks, conflict drops, and AuthoritativeCollabServer", () => {
  it("retags unconfirmed historyEntryIds selectively and skips no-op calls with reference identity", () => {
    const c0 = createCollabClientState("A", 0);
    const st0 = makeKernelState(createDocument([createParagraph([createText("Hi")])]));
    expect(recordLocalCollabSteps(c0, st0, [])).toBe(c0);
    expect(retagUnconfirmedHistoryEntryId(c0, 1, 2)).toBe(c0);
    expect(getSendableSteps(c0)).toBeNull();

    const step1: ReplaceStep = {
      kind: "replace",
      from: 3,
      to: 3,
      slice: new Slice([createText("!")], 0, 0),
    };
    const c1 = recordLocalCollabSteps(c0, st0, [step1], 10);
    expect(retagUnconfirmedHistoryEntryId(c1, 10, 10)).toBe(c1);
    expect(retagUnconfirmedHistoryEntryId(c1, 99, 100)).toBe(c1);

    const cRetagged = retagUnconfirmedHistoryEntryId(c1, 10, 11);
    expect(cRetagged.unconfirmed[0]!.historyEntryId).toBe(11);
  });

  it("handles stale envelopes, pure partial own acks, mixed [own, remote, own] batches, and schema-invalid rebase drops", () => {
    const st0 = makeKernelState(createDocument([createParagraph([createText("abc")])]));
    const sel0 = commitSelectionWrite(st0.doc, { kind: "text", anchor: 4, head: 4 }, "init");
    const c0 = createCollabClientState("A", 2);

    // Stale envelope (version <= collab.version) is ignored cleanly
    const staleRes = receiveAuthoritativeSteps(c0, st0, sel0, [
      {
        version: 2,
        clientId: "B",
        step: { kind: "replace", from: 1, to: 1, slice: new Slice([createText("X")], 0, 0) },
      },
    ]);
    expect(staleRes.collab).toBe(c0);
    expect(staleRes.doc).toBe(st0.doc);

    // Queue 2 local steps on A
    const stepA1: ReplaceStep = {
      kind: "replace",
      from: 4,
      to: 4,
      slice: new Slice([createText("1")], 0, 0),
    };
    const st1 = applyStep(st0, stepA1);
    const stepA2: ReplaceStep = {
      kind: "replace",
      from: 5,
      to: 5,
      slice: new Slice([createText("2")], 0, 0),
    };
    const st2 = applyStep(st1, stepA2);
    const sel2 = commitSelectionWrite(
      st2.doc,
      { kind: "text", anchor: 6, head: 6 },
      "local_command",
    );

    const cWith2 = recordLocalCollabSteps(
      recordLocalCollabSteps(c0, st0, [stepA1], 1),
      st1,
      [stepA2],
      2,
    );

    // Partial pure own-ack (1 of 2): version advances to 3, provenance maps surviving entry to index 1
    const partialAck = receiveAuthoritativeSteps(cWith2, st2, sel2, [
      { version: 3, clientId: "A", step: stepA1 },
    ]);
    expect(partialAck.collab.version).toBe(3);
    expect(partialAck.collab.unconfirmed).toHaveLength(1);
    expect(partialAck.unconfirmedProvenance).toEqual([1]);

    // Mixed batch [own(A1), remote(B), remote(B2)] splits into own-ack then remote-rebase
    const stepB: ReplaceStep = {
      kind: "replace",
      from: 1,
      to: 1,
      slice: new Slice([createText("Z")], 0, 0),
    };
    const mixedEnvs: WireStepEnvelope[] = [
      { version: 3, clientId: "A", step: stepA1 },
      { version: 4, clientId: "B", step: stepB },
    ];
    const mixedRes = receiveAuthoritativeSteps(cWith2, st2, sel2, mixedEnvs);
    expect(mixedRes.collab.version).toBe(4);
    expect(mixedRes.collab.unconfirmed).toHaveLength(1);
    expect(mixedRes.unconfirmedProvenance).toEqual([1]);
    expect(mixedRes.rebasedHistoryIdsInvolved.has(2)).toBe(true);
    expect(mixedRes.rebasedByHistoryId.get(2)?.forwardSteps).toHaveLength(1);
    expect(mixedRes.doc.children[0]!.kind).toBe("paragraph");
    if (mixedRes.doc.children[0]!.kind === "paragraph") {
      const text = mixedRes.doc.children[0]!.children.map((c) =>
        c.kind === "text" ? c.text : "",
      ).join("");
      expect(text).toBe("Zabc12");
    }

    // Mixed batch [remote(B), own] where remote deletes A's target region -> conflict drop counted cleanly
    const delAllStep: ReplaceStep = { kind: "replace", from: 1, to: 4, slice: Slice.EMPTY };
    const markStepA: MarkStep = { kind: "mark", op: "add", from: 1, to: 4, mark: "bold" };
    const stMarked = applyStep(st0, markStepA);
    const cMarked = recordLocalCollabSteps(c0, st0, [markStepA], 7);
    const dropRes = receiveAuthoritativeSteps(cMarked, stMarked, sel0, [
      { version: 3, clientId: "B", step: delAllStep },
    ]);
    expect(dropRes.droppedConflictSteps).toBe(1);
    expect(dropRes.collab.unconfirmed).toHaveLength(0);
    expect(dropRes.unconfirmedProvenance).toEqual([]);

    // Multiple unconfirmed steps sharing ONE historyEntryId rebase together into grouped forward & reversed inverse steps
    const cSameHid = recordLocalCollabSteps(
      recordLocalCollabSteps(c0, st0, [stepA1], 42),
      st1,
      [stepA2],
      42,
    );
    const sameHidRes = receiveAuthoritativeSteps(cSameHid, st2, sel2, [
      { version: 3, clientId: "B", step: stepB },
    ]);
    expect(sameHidRes.collab.unconfirmed).toHaveLength(2);
    expect(sameHidRes.collab.unconfirmed[0]!.historyEntryId).toBe(42);
    expect(sameHidRes.collab.unconfirmed[1]!.historyEntryId).toBe(42);
    const grouped42 = sameHidRes.rebasedByHistoryId.get(42);
    expect(grouped42?.forwardSteps).toHaveLength(2);
    expect(grouped42?.inverseSteps).toHaveLength(2);
    // Applying the grouped inverse steps in order undoes stepA2 then stepA1 cleanly
    let undone42: KernelDocState = { doc: sameHidRes.doc, annotations: sameHidRes.annotations };
    for (const inv of grouped42!.inverseSteps) {
      undone42 = applyStep(undone42, inv);
    }
    const afterBOnly = applyStep(st0, stepB);
    expect(undone42.doc).toEqual(afterBOnly.doc);
  });

  it("AuthoritativeCollabServer enforces version_mismatch, schema_invalid, and slices getStepsSince", () => {
    const st0 = makeKernelState(createDocument([createParagraph([createText("Hi")])]));
    const server = new AuthoritativeCollabServer(st0);

    const step1: ReplaceStep = {
      kind: "replace",
      from: 3,
      to: 3,
      slice: new Slice([createText("!")], 0, 0),
    };
    const step2: ReplaceStep = {
      kind: "replace",
      from: 4,
      to: 4,
      slice: new Slice([createText("?")], 0, 0),
    };
    const ok1 = server.submitBatch({ baseVersion: 0, clientId: "A", steps: [step1] });
    expect(ok1.accepted).toBe(true);
    const ok2 = server.submitBatch({ baseVersion: 1, clientId: "B", steps: [step2] });
    expect(ok2.accepted).toBe(true);

    // getStepsSince(1) must return ONLY version 2 (not full log!)
    const since1 = server.getStepsSince(1);
    expect(since1).toHaveLength(1);
    expect(since1[0]!.version).toBe(2);

    // Stale baseVersion rejected
    expect(server.submitBatch({ baseVersion: 0, clientId: "A", steps: [step1] })).toEqual({
      accepted: false,
      reason: "version_mismatch",
    });

    // Schema-invalid batch (empties document to 0 blocks) rejected
    const badBatch = server.submitBatch({
      baseVersion: 2,
      clientId: "A",
      steps: [{ kind: "replace", from: 0, to: 6, slice: Slice.EMPTY }],
    });
    expect(badBatch).toEqual({ accepted: false, reason: "schema_invalid" });
  });
});
