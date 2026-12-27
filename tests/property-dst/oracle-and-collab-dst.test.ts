import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import commandsSpecJson from "../../spec/commands-and-denials.json" with { type: "json" };
import {
  type AnnotationTable,
  contentSize,
  createAtom,
  createDocument,
  createParagraph,
  createText,
  type DocumentNode,
  extractPlainText,
  nodeSize,
  resolvePos,
  validateDocumentInvariants,
} from "../../src/l0-model/index.ts";
import { DocumentEngineCoordinator } from "../../src/l1-input/index.ts";
import { commitSelectionWrite, selectionComparisonKey } from "../../src/l2-selection/index.ts";
import {
  type CommandId,
  type CommandParams,
  evaluateCommandStates,
  executeCommand,
} from "../../src/l3-commands/index.ts";
import type { EngineStateSnapshot } from "../../src/l4-arbitration/index.ts";
import {
  applyStep,
  type DiffTriple,
  getStepMap,
  invertStep,
  type KernelDocState,
  Slice,
  type Step,
  StepMap,
  sliceDoc,
} from "../../src/l5-step/index.ts";
import { AuthoritativeCollabServer } from "../../src/l7-collab/index.ts";
import { layoutDocument } from "../../src/l8-layout/index.ts";
import { computePageViewPlacements } from "../../src/l9-view/index.ts";
import { buildTaggedDoc, tatom, tbold, tcell, tp, trow, ttable } from "../helpers/doc-dsl.ts";

const NUM_RUNS = Number(process.env.DST_RUNS ?? "80");

const ALL_COMMAND_IDS = Object.keys(commandsSpecJson.commands) as CommandId[];

const SAMPLE_TEXTS = ["a", "Hello", "中文", "测试文本", "👨‍👩‍👧", "🚀", "Hi字", "123"] as const;

/** Collects valid paragraph-inline token positions (caret slots) in document order. */
function collectParagraphCaretPositions(doc: DocumentNode): number[] {
  const positions: number[] = [];
  const max = contentSize(doc);
  for (let p = 0; p <= max; p += 1) {
    const $p = resolvePos(doc, p);
    if ($p.parent.kind === "paragraph") {
      positions.push(p);
    }
  }
  return positions;
}

/** Collects per-paragraph inline intervals `{ openPos, innerStart, innerEnd }` for top-level paragraphs. */
function collectTopLevelParagraphSpans(
  doc: DocumentNode,
): Array<{ openPos: number; innerStart: number; innerEnd: number }> {
  const spans: Array<{ openPos: number; innerStart: number; innerEnd: number }> = [];
  let cursor = 0;
  for (const block of doc.children) {
    const size = nodeSize(block);
    if (block.kind === "paragraph") {
      spans.push({
        openPos: cursor,
        innerStart: cursor + 1,
        innerEnd: cursor + size - 1,
      });
    }
    cursor += size;
  }
  return spans;
}

/** Canonicalizes annotations order for equality comparison. */
function canonicalAnnotationsJson(annotations: AnnotationTable): string {
  const sorted = [...annotations].sort((a, b) => a.id.localeCompare(b.id));
  return JSON.stringify(sorted);
}

/** Generates valid non-overlapping, ascending `StepMap` triples. */
const stepMapTriplesArb: fc.Arbitrary<DiffTriple[]> = fc
  .array(
    fc.record({
      gap: fc.integer({ min: 0, max: 12 }),
      oldSize: fc.integer({ min: 0, max: 8 }),
      newSize: fc.integer({ min: 0, max: 8 }),
    }),
    { minLength: 0, maxLength: 6 },
  )
  .map((items) => {
    const triples: DiffTriple[] = [];
    let cursor = 0;
    for (const item of items) {
      const start = cursor + item.gap;
      triples.push([start, item.oldSize, item.newSize]);
      cursor = start + item.oldSize;
    }
    return triples;
  });

const textChunkArb = fc.constantFrom(...SAMPLE_TEXTS);

const randomInlineArb = fc.oneof(
  textChunkArb.map((t) => createText(t)),
  textChunkArb.map((t) => createText(t, ["bold"])),
  fc
    .constantFrom("page_number", "num_pages", "inline_image")
    .map((k) => createAtom(k as "page_number" | "num_pages" | "inline_image")),
);

const randomMultiParagraphKernelArb: fc.Arbitrary<KernelDocState> = fc
  .array(fc.array(randomInlineArb, { minLength: 0, maxLength: 4 }), {
    minLength: 2,
    maxLength: 4,
  })
  .chain((paraInlines) => {
    const doc = createDocument(paraInlines.map((children) => createParagraph(children)));
    const carets = collectParagraphCaretPositions(doc);
    return fc
      .array(
        fc.record({
          sIdx: fc.integer({ min: 0, max: Math.max(0, carets.length - 1) }),
          eIdx: fc.integer({ min: 0, max: Math.max(0, carets.length - 1) }),
        }),
        { minLength: 0, maxLength: 3 },
      )
      .map((bmSpecs) => {
        const annotations = bmSpecs.map((b, i) => {
          const a = carets[b.sIdx] ?? 1;
          const z = carets[b.eIdx] ?? a;
          return {
            id: `bm_${i}`,
            kind: "bookmark" as const,
            start: Math.min(a, z),
            end: Math.max(a, z),
            startAssoc: -1 as const,
            endAssoc: -1 as const,
          };
        });
        return { doc, annotations };
      });
  });

/**
 * Helper to flush a single client's unconfirmed steps to the authoritative server,
 * rebasing on `version_mismatch` until all local steps are confirmed or dropped.
 */
function flushClientToServer(
  client: DocumentEngineCoordinator,
  server: AuthoritativeCollabServer,
  maxAttempts = 12,
): {
  accepted: boolean;
  newEnvelopes: ReturnType<AuthoritativeCollabServer["getStepsSince"]>;
} {
  let lastNewEnvelopes: ReturnType<AuthoritativeCollabServer["getStepsSince"]> = [];
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const batch = client.flushSendableCollabBatch();
    if (!batch) {
      return { accepted: true, newEnvelopes: lastNewEnvelopes };
    }
    const res = server.submitBatch(batch);
    if (res.accepted) {
      client.receiveRemoteCollabSteps(res.newEnvelopes);
      lastNewEnvelopes = res.newEnvelopes;
      return { accepted: true, newEnvelopes: lastNewEnvelopes };
    }
    if (res.reason === "version_mismatch") {
      client.receiveRemoteCollabSteps(server.getStepsSince(client.getCollabState().version));
      continue;
    }
    // schema_invalid: should never occur if client invariants hold
    throw new Error(`Authoritative server rejected batch as schema_invalid`);
  }
  return { accepted: false, newEnvelopes: lastNewEnvelopes };
}

function deliverServerToClient(
  client: DocumentEngineCoordinator,
  server: AuthoritativeCollabServer,
  maxCount?: number,
): void {
  const since = client.getCollabState().version;
  const envelopes = server.getStepsSince(since);
  if (envelopes.length === 0) return;
  const slice = maxCount !== undefined ? envelopes.slice(0, maxCount) : envelopes;
  if (slice.length > 0) {
    client.receiveRemoteCollabSteps(slice);
  }
}

describe("Property-Based Oracle & Collaborative DST Falsifier", () => {
  describe("1. L5 StepMap & ReplaceStep Algebraic Laws", () => {
    it("StepMap monotonicity and affinity law", async () => {
      await fc.assert(
        fc.property(
          stepMapTriplesArb,
          fc.integer({ min: 0, max: 60 }),
          fc.integer({ min: 1, max: 20 }),
          (triples, p1, delta) => {
            const p2 = p1 + delta;
            const map = new StepMap(triples);

            expect(map.map(p1, -1)).toBeLessThanOrEqual(map.map(p2, -1));
            expect(map.map(p1, 1)).toBeLessThanOrEqual(map.map(p2, 1));

            for (const [start, oldSize] of triples) {
              if (oldSize === 0) {
                expect(map.map(start, -1)).toBeLessThanOrEqual(map.map(start, 1));
              }
            }
          },
        ),
        { numRuns: NUM_RUNS },
      );
    });

    it("StepMap double-invert identity law and non-deleted position round-trip", async () => {
      await fc.assert(
        fc.property(stepMapTriplesArb, fc.integer({ min: 0, max: 80 }), (triples, p) => {
          const map = new StepMap(triples);
          const inv = map.invert();
          expect(inv.invert().ranges).toEqual(map.ranges);

          const res = map.mapResult(p, 1);
          if (!res.deleted) {
            expect(inv.map(res.pos, 1)).toBe(p);
          }
        }),
        { numRuns: NUM_RUNS },
      );
    });

    it("ReplaceStep token conservation and exact inverse law (intra- and cross-paragraph)", async () => {
      await fc.assert(
        fc.property(
          randomMultiParagraphKernelArb,
          fc.boolean(),
          fc.integer({ min: 0, max: 100 }),
          fc.integer({ min: 0, max: 100 }),
          textChunkArb,
          fc.boolean(),
          (before, crossParagraph, rawA, rawB, insertText, boldInsert) => {
            const spans = collectTopLevelParagraphSpans(before.doc);
            expect(spans.length).toBeGreaterThanOrEqual(2);

            let from: number;
            let to: number;
            let slice: Slice;

            if (!crossParagraph) {
              const span = spans[rawA % spans.length]!;
              const width = span.innerEnd - span.innerStart;
              const p1 = span.innerStart + (rawA % (width + 1));
              const p2 = span.innerStart + (rawB % (width + 1));
              from = Math.min(p1, p2);
              to = Math.max(p1, p2);
              slice =
                insertText.length > 0
                  ? new Slice([createText(insertText, boldInsert ? ["bold"] : [])], 0, 0)
                  : Slice.EMPTY;
            } else {
              const firstIdx = rawA % (spans.length - 1);
              const secondIdx = firstIdx + 1;
              const s1 = spans[firstIdx]!;
              const s2 = spans[secondIdx]!;
              from = s1.innerStart + (rawA % (s1.innerEnd - s1.innerStart + 1));
              to = s2.innerStart + (rawB % (s2.innerEnd - s2.innerStart + 1));
              const replacementInlines =
                insertText.length > 0 ? [createText(insertText, boldInsert ? ["bold"] : [])] : [];
              slice = new Slice([createParagraph(replacementInlines)], 1, 1);
            }

            const step: Step = { kind: "replace", from, to, slice };
            const after = applyStep(before, step);

            // Token Conservation Law
            expect(contentSize(after.doc)).toBe(contentSize(before.doc) - (to - from) + slice.size);
            expect(validateDocumentInvariants(after.doc, after.annotations)).toEqual([]);

            // Exact Inverse Law
            const invSteps = invertStep(before, step);
            let restored = after;
            for (const inv of invSteps) {
              restored = applyStep(restored, inv);
            }

            expect(extractPlainText(restored.doc)).toBe(extractPlainText(before.doc));
            expect(contentSize(restored.doc)).toBe(contentSize(before.doc));
            expect(canonicalAnnotationsJson(restored.annotations)).toBe(
              canonicalAnnotationsJson(before.annotations),
            );
            expect(validateDocumentInvariants(restored.doc, restored.annotations)).toEqual([]);

            // Also sanity check getStepMap agrees with sliceDoc round-trip size
            const extracted = sliceDoc(before.doc, from, to);
            expect(extracted.size).toBe(to - from);
            expect(getStepMap(step).map(contentSize(before.doc), 1)).toBe(contentSize(after.doc));
          },
        ),
        { numRuns: NUM_RUNS },
      );
    });
  });

  describe("2. Display === Execution Truth Invariant (evaluateCommandStates ⇔ executeCommand)", () => {
    it("matches enabled/disabled and denialCode for every CommandId across randomized states", async () => {
      const scenarios = [
        "body_caret",
        "body_range",
        "inside_cell",
        "mixed_forward_partial_table",
        "cell_selection",
      ] as const;

      await fc.assert(
        fc.property(
          fc.boolean(),
          fc.boolean(),
          fc.constantFrom(...scenarios),
          (readOnly, trackRevisions, scenario) => {
            const built = buildTaggedDoc(
              [
                tp("Header <a>text<b>"),
                ttable(
                  trow([tcell(tp("R1C1")), tcell(tp("R1C2"))]),
                  trow([tcell(tp("R2C1")), tcell(tp("R2C2"))]),
                ),
                tp(["Footer ", tbold("end"), tatom("page_number")]),
              ],
              { readOnly, trackRevisions },
            );

            const tableBlock = built.doc.children[1]!;
            if (tableBlock.kind !== "table") {
              throw new Error("Expected table at index 1");
            }
            const bodyParaSize = nodeSize(built.doc.children[0]!);
            const tableOpenPos = bodyParaSize;
            const r1c1OpenPos = tableOpenPos + 2; // <tbl><tr><tc>
            const r1c1CaretPos = r1c1OpenPos + 2; // <tbl><tr><tc><p>
            const r1c2OpenPos = r1c1OpenPos + nodeSize(tableBlock.children[0]!.children[0]!);
            const r2c2OpenPos =
              tableOpenPos +
              1 +
              nodeSize(tableBlock.children[0]!) +
              1 +
              nodeSize(tableBlock.children[1]!.children[0]!);

            let selection = built.selection;
            if (scenario === "body_caret") {
              selection = commitSelectionWrite(built.doc, { kind: "text", anchor: 1, head: 1 });
            } else if (scenario === "body_range") {
              selection = commitSelectionWrite(built.doc, { kind: "text", anchor: 1, head: 7 });
            } else if (scenario === "inside_cell") {
              selection = commitSelectionWrite(built.doc, {
                kind: "text",
                anchor: r1c1CaretPos,
                head: r1c1CaretPos,
              });
            } else if (scenario === "mixed_forward_partial_table") {
              // Anchor at body paragraph start (pos 1) forward into row 1 cell 1
              selection = commitSelectionWrite(built.doc, {
                kind: "text",
                anchor: 1,
                head: r1c1CaretPos,
              });
            } else if (scenario === "cell_selection") {
              selection = commitSelectionWrite(built.doc, {
                kind: "cell",
                tablePos: tableOpenPos,
                anchorCellPos: r1c1OpenPos,
                headCellPos: r2c2OpenPos,
              });
              // Sanity check unused ref is avoided via reading cell 2
              expect(r1c2OpenPos).toBeGreaterThan(r1c1OpenPos);
            }

            const state: EngineStateSnapshot = {
              revision: 1,
              doc: built.doc,
              annotations: built.annotations,
              selection,
            };

            const cmdState = evaluateCommandStates(state);

            for (const cmdId of ALL_COMMAND_IDS) {
              const item = cmdState.items[cmdId];
              const params: CommandParams =
                cmdId === "insert_text"
                  ? { text: "X" }
                  : cmdId === "insert_section_break"
                    ? { sectionType: "nextPage" }
                    : undefined;

              const outcome = executeCommand(state, cmdId, params);

              if (!item.enabled) {
                expect(outcome.status, `Command ${cmdId} in ${scenario}`).toBe("denied");
                if (outcome.status === "denied") {
                  expect(outcome.denialCode).toBe(item.denialCode);
                }
              } else {
                expect(item.denialCode).toBeNull();
                expect(outcome.status, `Command ${cmdId} in ${scenario}`).not.toBe("denied");
              }
            }
          },
        ),
        { numRuns: NUM_RUNS },
      );
    });
  });

  describe("3. Stateful Command + Undo/Redo Model-Based Testing", () => {
    type ModelSnapshot = {
      plainText: string;
      docSize: number;
      annotationsJson: string;
    };

    type Op =
      | { kind: "insert_text"; text: string }
      | { kind: "enter_key" }
      | { kind: "delete_backward" }
      | { kind: "delete_forward" }
      | { kind: "toggle_bold" }
      | { kind: "insert_section_break" }
      | { kind: "set_section_orientation" }
      | { kind: "insert_page_number" }
      | { kind: "undo" }
      | { kind: "redo" }
      | { kind: "move_caret"; posSeed: number };

    const opArb: fc.Arbitrary<Op> = fc.oneof(
      {
        weight: 4,
        arbitrary: textChunkArb.map((text) => ({ kind: "insert_text" as const, text })),
      },
      { weight: 2, arbitrary: fc.constant<Op>({ kind: "enter_key" }) },
      { weight: 2, arbitrary: fc.constant<Op>({ kind: "delete_backward" }) },
      { weight: 2, arbitrary: fc.constant<Op>({ kind: "delete_forward" }) },
      { weight: 2, arbitrary: fc.constant<Op>({ kind: "toggle_bold" }) },
      { weight: 1, arbitrary: fc.constant<Op>({ kind: "insert_section_break" }) },
      { weight: 1, arbitrary: fc.constant<Op>({ kind: "set_section_orientation" }) },
      { weight: 1, arbitrary: fc.constant<Op>({ kind: "insert_page_number" }) },
      { weight: 2, arbitrary: fc.constant<Op>({ kind: "undo" }) },
      { weight: 1, arbitrary: fc.constant<Op>({ kind: "redo" }) },
      {
        weight: 2,
        arbitrary: fc
          .integer({ min: 0, max: 500 })
          .map((posSeed) => ({ kind: "move_caret" as const, posSeed })),
      },
    );

    const snapshotOf = (coord: DocumentEngineCoordinator): ModelSnapshot => {
      const s = coord.getState();
      return {
        plainText: extractPlainText(s.doc),
        docSize: contentSize(s.doc),
        annotationsJson: canonicalAnnotationsJson(s.annotations),
      };
    };

    const assertLayoutAndPlacementsValid = (coord: DocumentEngineCoordinator): void => {
      const layout = layoutDocument(coord.getState().doc, null, null);
      expect(layout.pages.length).toBeGreaterThanOrEqual(1);

      const shown = computePageViewPlacements(layout, { hidePageWhitespace: false, pageGap: 24 });
      const hidden = computePageViewPlacements(layout, { hidePageWhitespace: true, pageGap: 24 });

      expect(shown.totalCanvasHeight).toBeGreaterThan(0);
      expect(hidden.totalCanvasHeight).toBeGreaterThan(0);
      expect(shown.placements.length).toBe(layout.pages.length);
      expect(hidden.placements.length).toBe(layout.pages.length);

      for (const pl of shown.placements) {
        expect(pl.canonicalVisibleBounds.visibleHeight).toBeGreaterThan(0);
      }
      for (const pl of hidden.placements) {
        expect(pl.canonicalVisibleBounds.visibleHeight).toBeGreaterThan(0);
      }
    };

    it("maintains document invariants, layout validity, and exact undo/redo round-trips", async () => {
      await fc.assert(
        fc.property(fc.array(opArb, { minLength: 15, maxLength: 25 }), (ops) => {
          const initialDoc = createDocument([createParagraph([createText("Start 测试")])]);
          const coord = new DocumentEngineCoordinator(initialDoc);

          const oracleUndoStack: Array<{
            before: ModelSnapshot;
            commandId: CommandId;
            coalescable: boolean;
            afterSelKey: string;
          }> = [];
          const oracleRedoStack: ModelSnapshot[] = [];

          for (const op of ops) {
            const beforeSnap = snapshotOf(coord);
            const beforeSelKey = selectionComparisonKey(coord.getState().selection);

            if (op.kind === "move_caret") {
              const carets = collectParagraphCaretPositions(coord.getState().doc);
              const target = carets[op.posSeed % carets.length] ?? 1;
              coord.setSelection({ kind: "text", anchor: target, head: target });
            } else if (op.kind === "undo") {
              const didUndo = coord.undo();
              expect(didUndo).toBe(oracleUndoStack.length > 0);
              if (didUndo) {
                const expected = oracleUndoStack.pop()!;
                oracleRedoStack.push(beforeSnap);
                expect(snapshotOf(coord)).toEqual(expected.before);
              }
            } else if (op.kind === "redo") {
              const didRedo = coord.redo();
              expect(didRedo).toBe(oracleRedoStack.length > 0);
              if (didRedo) {
                const expectedAfter = oracleRedoStack.pop()!;
                oracleUndoStack.push({
                  before: beforeSnap,
                  commandId: "insert_text",
                  coalescable: false,
                  afterSelKey: "",
                });
                expect(snapshotOf(coord)).toEqual(expectedAfter);
              }
            } else {
              const params: CommandParams =
                op.kind === "insert_text"
                  ? { text: op.text }
                  : op.kind === "insert_section_break"
                    ? { sectionType: "nextPage" }
                    : undefined;
              const outcome = coord.dispatchCommand(op.kind, params);
              if (outcome.status === "executed") {
                const afterSelKey = selectionComparisonKey(outcome.transaction.after.selection);
                const coalescable = outcome.transaction.historyCoalesce;
                const top = oracleUndoStack[oracleUndoStack.length - 1];
                if (
                  coalescable &&
                  top?.coalescable &&
                  top.commandId === op.kind &&
                  top.afterSelKey === beforeSelKey
                ) {
                  oracleUndoStack[oracleUndoStack.length - 1] = {
                    before: top.before,
                    commandId: op.kind,
                    coalescable: true,
                    afterSelKey,
                  };
                } else {
                  oracleUndoStack.push({
                    before: beforeSnap,
                    commandId: op.kind,
                    coalescable,
                    afterSelKey,
                  });
                }
                oracleRedoStack.length = 0;
              }
            }

            const afterState = coord.getState();
            expect(validateDocumentInvariants(afterState.doc, afterState.annotations)).toEqual([]);
            assertLayoutAndPlacementsValid(coord);
          }

          // Final undo -> redo round-trip verification without drift
          const snapshotBeforeRoundTrip = snapshotOf(coord);
          let undone = 0;
          while (oracleUndoStack.length > 0) {
            const ok = coord.undo();
            expect(ok).toBe(true);
            const expected = oracleUndoStack.pop()!;
            expect(snapshotOf(coord)).toEqual(expected.before);
            undone += 1;
          }
          for (let i = 0; i < undone; i += 1) {
            expect(coord.redo()).toBe(true);
          }
          expect(snapshotOf(coord)).toEqual(snapshotBeforeRoundTrip);
        }),
        { numRuns: NUM_RUNS },
      );
    });
  });

  describe("4. 3-Client Chaotic Network DST & Selective Collaborative Undo", () => {
    type DstEvent =
      | {
          kind: "edit";
          clientIdx: 0 | 1 | 2;
          action: "insert" | "bold" | "enter" | "delete" | "move";
          text: string;
          posSeed: number;
        }
      | { kind: "flush"; clientIdx: 0 | 1 | 2; broadcastMask: number }
      | { kind: "deliver"; clientIdx: 0 | 1 | 2; maxCount: number }
      | { kind: "undo"; clientIdx: 0 | 1 | 2 };

    const dstEventArb: fc.Arbitrary<DstEvent> = fc.oneof(
      {
        weight: 5,
        arbitrary: fc.record({
          kind: fc.constant("edit" as const),
          clientIdx: fc.constantFrom<0 | 1 | 2>(0, 1, 2),
          action: fc.constantFrom<"insert" | "bold" | "enter" | "delete" | "move">(
            "insert",
            "bold",
            "enter",
            "delete",
            "move",
          ),
          text: fc.constantFrom("A", "B", "字", "🚀", "xy"),
          posSeed: fc.integer({ min: 0, max: 200 }),
        }),
      },
      {
        weight: 3,
        arbitrary: fc.record({
          kind: fc.constant("flush" as const),
          clientIdx: fc.constantFrom<0 | 1 | 2>(0, 1, 2),
          broadcastMask: fc.integer({ min: 0, max: 7 }),
        }),
      },
      {
        weight: 3,
        arbitrary: fc.record({
          kind: fc.constant("deliver" as const),
          clientIdx: fc.constantFrom<0 | 1 | 2>(0, 1, 2),
          maxCount: fc.integer({ min: 1, max: 4 }),
        }),
      },
      {
        weight: 1,
        arbitrary: fc.record({
          kind: fc.constant("undo" as const),
          clientIdx: fc.constantFrom<0 | 1 | 2>(0, 1, 2),
        }),
      },
    );

    it("converges identically across 3 clients and authoritative server under chaotic schedules", async () => {
      await fc.assert(
        fc.property(fc.array(dstEventArb, { minLength: 10, maxLength: 28 }), (events) => {
          const seedDoc = createDocument([createParagraph([createText("Base")])]);
          const server = new AuthoritativeCollabServer({ doc: seedDoc, annotations: [] });
          const clients = [
            new DocumentEngineCoordinator(seedDoc, [], "client_A"),
            new DocumentEngineCoordinator(seedDoc, [], "client_B"),
            new DocumentEngineCoordinator(seedDoc, [], "client_C"),
          ] as const;

          for (const ev of events) {
            const client = clients[ev.clientIdx]!;

            if (ev.kind === "edit") {
              if (ev.action === "move") {
                const carets = collectParagraphCaretPositions(client.getState().doc);
                const pos = carets[ev.posSeed % carets.length] ?? 1;
                client.setSelection({ kind: "text", anchor: pos, head: pos });
              } else if (ev.action === "insert") {
                client.dispatchCommand("insert_text", { text: ev.text });
              } else if (ev.action === "bold") {
                const carets = collectParagraphCaretPositions(client.getState().doc);
                if (carets.length >= 2) {
                  const a = carets[ev.posSeed % carets.length]!;
                  const b = carets[(ev.posSeed + 1) % carets.length]!;
                  client.setSelection({
                    kind: "text",
                    anchor: Math.min(a, b),
                    head: Math.max(a, b),
                  });
                }
                client.dispatchCommand("toggle_bold");
              } else if (ev.action === "enter") {
                client.dispatchCommand("enter_key");
              } else {
                client.dispatchCommand("delete_backward");
              }
            } else if (ev.kind === "flush") {
              const { newEnvelopes } = flushClientToServer(client, server);
              if (newEnvelopes.length > 0) {
                for (let peerIdx = 0; peerIdx < clients.length; peerIdx += 1) {
                  if (peerIdx === ev.clientIdx) continue;
                  if ((ev.broadcastMask & (1 << peerIdx)) !== 0) {
                    deliverServerToClient(clients[peerIdx]!, server);
                  }
                }
              }
            } else if (ev.kind === "deliver") {
              deliverServerToClient(client, server, ev.maxCount);
            } else {
              client.undo();
            }

            const s = client.getState();
            expect(validateDocumentInvariants(s.doc, s.annotations)).toEqual([]);
          }

          // Final quiescence: flush all remaining unconfirmed steps and deliver full server log
          for (const client of clients) {
            const res = flushClientToServer(client, server);
            expect(res.accepted).toBe(true);
          }
          for (const client of clients) {
            deliverServerToClient(client, server);
            expect(client.getCollabState().unconfirmed.length).toBe(0);
            expect(client.getCollabState().version).toBe(server.getVersion());
          }

          const serverState = server.getCanonicalState();
          const serverText = extractPlainText(serverState.doc);
          const serverSize = contentSize(serverState.doc);

          expect(validateDocumentInvariants(serverState.doc, serverState.annotations)).toEqual([]);

          for (const client of clients) {
            const cs = client.getState();
            expect(validateDocumentInvariants(cs.doc, cs.annotations)).toEqual([]);
            expect(extractPlainText(cs.doc)).toBe(serverText);
            expect(contentSize(cs.doc)).toBe(serverSize);
          }
        }),
        { numRuns: NUM_RUNS },
      );
    });

    it("Ratchet seed 342649523: enter + local undo + concurrent remote edit converges without unbalanced stitch error", async () => {
      await fc.assert(
        fc.property(fc.array(dstEventArb, { minLength: 10, maxLength: 28 }), (events) => {
          const seedDoc = createDocument([createParagraph([createText("Base")])]);
          const server = new AuthoritativeCollabServer({ doc: seedDoc, annotations: [] });
          const clients = [
            new DocumentEngineCoordinator(seedDoc, [], "client_A"),
            new DocumentEngineCoordinator(seedDoc, [], "client_B"),
            new DocumentEngineCoordinator(seedDoc, [], "client_C"),
          ] as const;

          for (const ev of events) {
            const client = clients[ev.clientIdx]!;
            if (ev.kind === "edit") {
              if (ev.action === "move") {
                const carets = collectParagraphCaretPositions(client.getState().doc);
                const pos = carets[ev.posSeed % carets.length] ?? 1;
                client.setSelection({ kind: "text", anchor: pos, head: pos });
              } else if (ev.action === "insert") {
                client.dispatchCommand("insert_text", { text: ev.text });
              } else if (ev.action === "bold") {
                const carets = collectParagraphCaretPositions(client.getState().doc);
                if (carets.length >= 2) {
                  const a = carets[ev.posSeed % carets.length]!;
                  const b = carets[(ev.posSeed + 1) % carets.length]!;
                  client.setSelection({
                    kind: "text",
                    anchor: Math.min(a, b),
                    head: Math.max(a, b),
                  });
                }
                client.dispatchCommand("toggle_bold");
              } else if (ev.action === "enter") {
                client.dispatchCommand("enter_key");
              } else {
                client.dispatchCommand("delete_backward");
              }
            } else if (ev.kind === "flush") {
              const { newEnvelopes } = flushClientToServer(client, server);
              if (newEnvelopes.length > 0) {
                for (let peerIdx = 0; peerIdx < clients.length; peerIdx += 1) {
                  if (peerIdx === ev.clientIdx) continue;
                  if ((ev.broadcastMask & (1 << peerIdx)) !== 0) {
                    deliverServerToClient(clients[peerIdx]!, server);
                  }
                }
              }
            } else if (ev.kind === "deliver") {
              deliverServerToClient(client, server, ev.maxCount);
            } else {
              client.undo();
            }

            const s = client.getState();
            expect(validateDocumentInvariants(s.doc, s.annotations)).toEqual([]);
          }

          for (const client of clients) {
            const res = flushClientToServer(client, server);
            expect(res.accepted).toBe(true);
          }
          for (const client of clients) {
            deliverServerToClient(client, server);
            expect(client.getCollabState().unconfirmed.length).toBe(0);
            expect(client.getCollabState().version).toBe(server.getVersion());
          }

          const serverState = server.getCanonicalState();
          const serverText = extractPlainText(serverState.doc);
          const serverSize = contentSize(serverState.doc);
          for (const client of clients) {
            const cs = client.getState();
            expect(validateDocumentInvariants(cs.doc, cs.annotations)).toEqual([]);
            expect(extractPlainText(cs.doc)).toBe(serverText);
            expect(contentSize(cs.doc)).toBe(serverSize);
          }
        }),
        { seed: 342649523, numRuns: 1 },
      );
    });

    it("preserves peer edits under selective collaborative undo isolation", async () => {
      await fc.assert(
        fc.property(
          fc.stringMatching(/^[A-Za-z0-9中文]{2,16}$/),
          fc.integer({ min: 0, max: 30 }),
          fc.integer({ min: 0, max: 30 }),
          fc.boolean(),
          (baseText, rawPosA, rawPosB, aFirst) => {
            const len = baseText.length;
            const posA = 1 + (rawPosA % (len + 1));
            let posB = 1 + (rawPosB % (len + 1));
            if (posB === posA) {
              posB = posA < 1 + len ? posA + 1 : posA - 1;
            }

            const seedDoc = createDocument([createParagraph([createText(baseText)])]);
            const server = new AuthoritativeCollabServer({ doc: seedDoc, annotations: [] });
            const clientA = new DocumentEngineCoordinator(seedDoc, [], "client_A");
            const clientB = new DocumentEngineCoordinator(seedDoc, [], "client_B");

            clientA.setSelection({ kind: "text", anchor: posA, head: posA });
            clientA.dispatchCommand("insert_text", { text: "«A»" });

            clientB.setSelection({ kind: "text", anchor: posB, head: posB });
            clientB.dispatchCommand("insert_text", { text: "«B»" });

            if (aFirst) {
              expect(flushClientToServer(clientA, server).accepted).toBe(true);
              expect(flushClientToServer(clientB, server).accepted).toBe(true);
            } else {
              expect(flushClientToServer(clientB, server).accepted).toBe(true);
              expect(flushClientToServer(clientA, server).accepted).toBe(true);
            }

            deliverServerToClient(clientA, server);
            deliverServerToClient(clientB, server);

            expect(extractPlainText(clientA.getState().doc)).toContain("«A»");
            expect(extractPlainText(clientA.getState().doc)).toContain("«B»");
            expect(extractPlainText(clientB.getState().doc)).toBe(
              extractPlainText(clientA.getState().doc),
            );

            // Client A performs selective local undo and syncs
            expect(clientA.undo()).toBe(true);
            expect(flushClientToServer(clientA, server).accepted).toBe(true);
            deliverServerToClient(clientA, server);
            deliverServerToClient(clientB, server);

            const serverDoc = server.getCanonicalState();
            const finalServerText = extractPlainText(serverDoc.doc);
            const finalAText = extractPlainText(clientA.getState().doc);
            const finalBText = extractPlainText(clientB.getState().doc);

            expect(finalAText).toBe(finalServerText);
            expect(finalBText).toBe(finalServerText);
            expect(finalServerText).toContain("«B»");
            expect(finalServerText).not.toContain("«A»");

            expect(validateDocumentInvariants(serverDoc.doc, serverDoc.annotations)).toEqual([]);
            expect(
              validateDocumentInvariants(clientA.getState().doc, clientA.getState().annotations),
            ).toEqual([]);
            expect(
              validateDocumentInvariants(clientB.getState().doc, clientB.getState().annotations),
            ).toEqual([]);
          },
        ),
        { numRuns: NUM_RUNS },
      );
    });
  });
});
