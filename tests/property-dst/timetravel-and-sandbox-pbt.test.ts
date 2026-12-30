import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type AnnotationEntry,
  type AnnotationTable,
  type AnyDocNode,
  contentSize,
  createDocument,
  createParagraph,
  createText,
  type DocumentNode,
  extractPlainText,
  type MarkType,
  resolvePos,
  validateDocumentInvariants,
} from "../../src/l0-model/index.ts";
import {
  type CanonicalSelection,
  commitSelectionWrite,
  selectionComparisonKey,
} from "../../src/l2-selection/index.ts";
import { applyStep, type KernelDocState, Slice, type Step } from "../../src/l5-step/index.ts";
import {
  createTimeTravelLog,
  recordTimeTravelTransaction,
  scrubToFrame,
} from "../../src/l6-history/time-travel.ts";
import { CollabNetworkSandbox } from "../../src/l7-collab/network-sandbox.ts";

const NUM_RUNS = Number(process.env.DST_RUNS ?? "60");
const SAMPLE_TEXTS = ["x", "Hi", "字", "AB", "🚀", "12"] as const;
const MARKS: readonly MarkType[] = ["bold", "italic", "underline"];

/**
 * Canonical structural tree projection preserving all container IDs, kinds, attrs, marks,
 * and text content while ignoring ephemeral `TextNode.id` reassigned by `normalizeInlineChildren`.
 */
function canonicalDocTree(node: AnyDocNode): unknown {
  if (node.kind === "text") {
    return { kind: "text", text: node.text, marks: node.marks };
  }
  if ("children" in node) {
    return {
      kind: node.kind,
      id: node.id,
      attrs: node.attrs,
      children: node.children.map((ch) => canonicalDocTree(ch)),
    };
  }
  if (node.kind === "section_break") {
    return {
      kind: node.kind,
      id: node.id,
      attrs: node.attrs,
    };
  }
  return {
    kind: node.kind,
    id: node.id,
    attrs: node.attrs,
    marks: node.marks,
  };
}

function canonicalAnnotations(annotations: AnnotationTable): AnnotationTable {
  return [...annotations].sort((a, b) => a.id.localeCompare(b.id));
}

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

type SyntheticOp =
  | { readonly kind: "insert"; readonly posRatio: number; readonly textIdx: number }
  | { readonly kind: "delete"; readonly posRatio: number; readonly len: number }
  | {
      readonly kind: "mark";
      readonly op: "add" | "remove";
      readonly markIdx: number;
      readonly fromRatio: number;
      readonly len: number;
    }
  | {
      readonly kind: "bookmark";
      readonly idNum: number;
      readonly fromRatio: number;
      readonly len: number;
    };

const syntheticOpArb: fc.Arbitrary<SyntheticOp> = fc.oneof(
  fc.record({
    kind: fc.constant("insert" as const),
    posRatio: fc.integer({ min: 0, max: 100 }),
    textIdx: fc.integer({ min: 0, max: SAMPLE_TEXTS.length - 1 }),
  }),
  fc.record({
    kind: fc.constant("delete" as const),
    posRatio: fc.integer({ min: 0, max: 100 }),
    len: fc.integer({ min: 1, max: 3 }),
  }),
  fc.record({
    kind: fc.constant("mark" as const),
    op: fc.constantFrom("add" as const, "remove" as const),
    markIdx: fc.integer({ min: 0, max: MARKS.length - 1 }),
    fromRatio: fc.integer({ min: 0, max: 100 }),
    len: fc.integer({ min: 1, max: 4 }),
  }),
  fc.record({
    kind: fc.constant("bookmark" as const),
    idNum: fc.integer({ min: 1, max: 6 }),
    fromRatio: fc.integer({ min: 0, max: 100 }),
    len: fc.integer({ min: 0, max: 4 }),
  }),
);

function buildValidStepForDoc(state: KernelDocState, op: SyntheticOp): Step | null {
  const positions = collectParagraphCaretPositions(state.doc);
  if (positions.length === 0) return null;

  if (op.kind === "insert") {
    const pos = positions[op.posRatio % positions.length]!;
    const text = SAMPLE_TEXTS[op.textIdx]!;
    return {
      kind: "replace",
      from: pos,
      to: pos,
      slice: new Slice([createParagraph([createText(text)])], 1, 1),
    };
  }

  if (op.kind === "delete") {
    if (positions.length < 2) return null;
    const startIdx = op.posRatio % (positions.length - 1);
    const from = positions[startIdx]!;
    const $from = resolvePos(state.doc, from);
    // Keep delete within same paragraph to guarantee valid L0 schema
    const paraFrame = $from.path[$from.path.length - 1]!;
    const paraEnd = paraFrame.contentStartPos + contentSize(paraFrame.node);
    const to = Math.min(from + op.len, paraEnd);
    if (to <= from) return null;
    return { kind: "replace", from, to, slice: Slice.EMPTY };
  }

  if (op.kind === "mark") {
    const startIdx = op.fromRatio % positions.length;
    const from = positions[startIdx]!;
    const $from = resolvePos(state.doc, from);
    const paraFrame = $from.path[$from.path.length - 1]!;
    const paraEnd = paraFrame.contentStartPos + contentSize(paraFrame.node);
    const to = Math.min(from + op.len, paraEnd);
    if (to <= from) return null;
    return { kind: "mark", op: op.op, from, to, mark: MARKS[op.markIdx]! };
  }

  // Bookmark upsert/remove
  const id = `bm_${op.idNum}`;
  const existing = state.annotations.find((a) => a.id === id);
  if (existing && op.len === 0) {
    return { kind: "annotation", action: "remove", entry: existing };
  }
  const from = positions[op.fromRatio % positions.length]!;
  const max = contentSize(state.doc);
  const end = Math.min(max, from + op.len);
  const entry: AnnotationEntry = {
    id,
    kind: "bookmark",
    start: from,
    end,
    startAssoc: -1,
    endAssoc: 1,
  };
  return { kind: "annotation", action: "upsert", entry };
}

describe("Property-DST: L6 Time-Travel & L7 CollabNetworkSandbox", () => {
  it("Property (a): random walk of 20 scrubToFrame(k) jumps restores bit-exact {doc, annotations, selectionComparisonKey} for any 1..25 recorded transactions", async () => {
    await fc.assert(
      fc.property(
        fc.array(syntheticOpArb, { minLength: 1, maxLength: 25 }),
        fc.array(fc.integer({ min: 0, max: 1000 }), { minLength: 20, maxLength: 20 }),
        (ops, jumpSeeds) => {
          const baseDoc = createDocument([
            createParagraph([createText("Hello World")]),
            createParagraph([createText("Second Para")]),
          ]);
          const baseSelection = commitSelectionWrite(
            baseDoc,
            { kind: "text", anchor: 1, head: 1 },
            "init",
          );
          let currentState: KernelDocState = { doc: baseDoc, annotations: [] };
          let currentSel: CanonicalSelection = baseSelection;

          let log = createTimeTravelLog(currentState, currentSel);
          const oracle: Array<{
            readonly doc: DocumentNode;
            readonly annotations: AnnotationTable;
            readonly selectionKey: string;
          }> = [
            {
              doc: currentState.doc,
              annotations: currentState.annotations,
              selectionKey: selectionComparisonKey(currentSel),
            },
          ];

          for (let i = 0; i < ops.length; i += 1) {
            const step = buildValidStepForDoc(currentState, ops[i]!);
            if (!step) continue;

            const nextState = applyStep(currentState, step);
            if (validateDocumentInvariants(nextState.doc, nextState.annotations).length > 0) {
              continue;
            }
            const nextPositions = collectParagraphCaretPositions(nextState.doc);
            const caretPos = nextPositions[i % nextPositions.length] ?? 1;
            const nextSel = commitSelectionWrite(
              nextState.doc,
              { kind: "text", anchor: caretPos, head: caretPos },
              "keyboard_nav",
            );

            log = recordTimeTravelTransaction(log, {
              beforeState: currentState,
              beforeSelection: currentSel,
              afterSelection: nextSel,
              steps: [step],
              label: `tx_${i + 1}`,
              source: "command",
            });

            currentState = nextState;
            currentSel = nextSel;
            oracle.push({
              doc: nextState.doc,
              annotations: nextState.annotations,
              selectionKey: selectionComparisonKey(nextSel),
            });
          }

          const maxFrame = log.frames.length;
          expect(oracle.length).toBe(maxFrame + 1);

          // Execute 20 random scrubToFrame(k) jumps
          for (const seed of jumpSeeds) {
            const target = seed % (maxFrame + 1);
            const prev = log.cursorIndex;

            // Compute exact expected step count for O(|target - prev|) traversal
            let expectedSteps = 0;
            if (target > prev) {
              for (let f = prev + 1; f <= target; f += 1) {
                expectedSteps += log.frames[f - 1]!.forwardSteps.length;
              }
            } else if (target < prev) {
              for (let f = prev; f > target; f -= 1) {
                expectedSteps += log.frames[f - 1]!.inverseSteps.length;
              }
            }

            const res = scrubToFrame(log, target);
            log = res.log;

            expect(res.stepsAppliedCount).toBe(expectedSteps);
            expect(res.snapshot.frameIndex).toBe(target);
            expect(res.snapshot.isHistoricalScrub).toBe(target < maxFrame);
            expect(canonicalDocTree(res.snapshot.doc)).toEqual(
              canonicalDocTree(oracle[target]!.doc),
            );
            expect(canonicalAnnotations(res.snapshot.annotations)).toEqual(
              canonicalAnnotations(oracle[target]!.annotations),
            );
            expect(selectionComparisonKey(res.snapshot.selection)).toBe(
              oracle[target]!.selectionKey,
            );
            expect(
              validateDocumentInvariants(res.snapshot.doc, res.snapshot.annotations),
            ).toHaveLength(0);
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("Property (b): random permutations of outbound/inbound packet deliveries + offline toggles always converge 100% with 0 invariant issues", async () => {
    type NetworkEvent =
      | { readonly kind: "edit"; readonly peerIdx: number; readonly op: SyntheticOp }
      | { readonly kind: "deliver_outbound"; readonly queueIdx: number }
      | { readonly kind: "deliver_inbound"; readonly peerIdx: number; readonly maxCount: number }
      | { readonly kind: "toggle_online"; readonly peerIdx: number; readonly online: boolean };

    const networkEventArb: fc.Arbitrary<NetworkEvent> = fc.oneof(
      {
        weight: 5,
        arbitrary: fc.record({
          kind: fc.constant("edit" as const),
          peerIdx: fc.integer({ min: 0, max: 2 }),
          op: syntheticOpArb,
        }),
      },
      {
        weight: 4,
        arbitrary: fc.record({
          kind: fc.constant("deliver_outbound" as const),
          queueIdx: fc.integer({ min: 0, max: 100 }),
        }),
      },
      {
        weight: 3,
        arbitrary: fc.record({
          kind: fc.constant("deliver_inbound" as const),
          peerIdx: fc.integer({ min: 0, max: 2 }),
          maxCount: fc.integer({ min: 1, max: 4 }),
        }),
      },
      {
        weight: 2,
        arbitrary: fc.record({
          kind: fc.constant("toggle_online" as const),
          peerIdx: fc.integer({ min: 0, max: 2 }),
          online: fc.boolean(),
        }),
      },
    );

    const propertyBody = fc.property(
      fc.constantFrom(
        ["client_A", "client_B"] as const,
        ["client_A", "client_B", "client_C"] as const,
      ),
      fc.array(networkEventArb, { minLength: 5, maxLength: 35 }),
      (peerIds, events) => {
        const initialDoc = createDocument([
          createParagraph([createText("Start Text")]),
          createParagraph([createText("More Content")]),
        ]);
        const sandbox = new CollabNetworkSandbox({ doc: initialDoc, annotations: [] }, peerIds);

        for (const ev of events) {
          if (ev.kind === "edit") {
            const clientId = peerIds[ev.peerIdx % peerIds.length]!;
            const peer = sandbox.getPeer(clientId);
            const step = buildValidStepForDoc(
              { doc: peer.doc, annotations: peer.annotations },
              ev.op,
            );
            if (!step) continue;
            const candidate = applyStep({ doc: peer.doc, annotations: peer.annotations }, step);
            if (validateDocumentInvariants(candidate.doc, candidate.annotations).length > 0) {
              continue;
            }
            sandbox.applyLocalSteps(clientId, [step]);
          } else if (ev.kind === "deliver_outbound") {
            const queue = sandbox.getOutboundQueue();
            if (queue.length === 0) continue;
            const chosen = queue[ev.queueIdx % queue.length]!;
            sandbox.deliverOutboundPacketToServer(chosen.packetId);
          } else if (ev.kind === "deliver_inbound") {
            const clientId = peerIds[ev.peerIdx % peerIds.length]!;
            sandbox.deliverInboundToClient(clientId, ev.maxCount);
          } else {
            const clientId = peerIds[ev.peerIdx % peerIds.length]!;
            sandbox.setClientOnline(clientId, ev.online);
          }
        }

        // Reconnect all peers and flush all queues to quiescence
        for (const clientId of peerIds) {
          sandbox.setClientOnline(clientId, true);
        }
        const flush = sandbox.flushAllQueuesToQuiescence();
        const report = flush.convergence;

        expect(flush.rejectedSchemaInvalidCount).toBe(0);
        expect(report.isQuiescent).toBe(true);
        expect(report.allOnlineConverged).toBe(true);
        expect(report.serverInvariantIssues).toHaveLength(0);

        const serverPlain = extractPlainText(sandbox.getServerState().doc);
        for (const summary of report.perClientSummary) {
          expect(summary.convergedWithServer).toBe(true);
          expect(summary.invariantIssues).toHaveLength(0);
          expect(summary.plainText).toBe(serverPlain);
          expect(summary.unconfirmedCount).toBe(0);
          expect(summary.pendingInboundCount).toBe(0);
          expect(summary.pendingOutboundCount).toBe(0);
        }
      },
    );

    await fc.assert(propertyBody, { numRuns: NUM_RUNS });
    // HT-R3.1-2: Lock exact counterexample seed 1593384104 using Property (b)'s exact networkEventArb
    await fc.assert(propertyBody, { seed: 1593384104, numRuns: 100 });
    // Round 4 Bonus Ratchet: Lock exact counterexample seed 9186688
    await fc.assert(propertyBody, { seed: 9186688, numRuns: 100 });
    // Round 3.5: Lock exact counterexample seed 909266742 (queued-packet wire rebase accounting)
    await fc.assert(propertyBody, { seed: 909266742, numRuns: 200 });
  });

  it("locks previously failing PBT seeds (1593384104, -1529788699, -455882283, -517933146) at numRuns=100", async () => {
    const arbEvent = fc.oneof(
      fc.record({
        kind: fc.constant("edit" as const),
        peerIdx: fc.integer({ min: 0, max: 2 }),
        op: fc.oneof(
          fc.record({
            kind: fc.constant("insert" as const),
            posRatio: fc.double({ min: 0, max: 1, noNaN: true }),
            textIdx: fc.integer({ min: 0, max: 5 }),
          }),
          fc.record({
            kind: fc.constant("delete" as const),
            posRatio: fc.double({ min: 0, max: 1, noNaN: true }),
            len: fc.integer({ min: 1, max: 4 }),
          }),
          fc.record({
            kind: fc.constant("mark" as const),
            op: fc.constantFrom("add" as const, "remove" as const),
            markIdx: fc.integer({ min: 0, max: 2 }),
            fromRatio: fc.double({ min: 0, max: 1, noNaN: true }),
            len: fc.integer({ min: 1, max: 6 }),
          }),
          fc.record({
            kind: fc.constant("bookmark" as const),
            idNum: fc.integer({ min: 1, max: 3 }),
            fromRatio: fc.double({ min: 0, max: 1, noNaN: true }),
            len: fc.integer({ min: 0, max: 5 }),
          }),
        ),
      }),
      fc.record({
        kind: fc.constant("deliver_outbound" as const),
        queueIdx: fc.integer({ min: 0, max: 5 }),
      }),
      fc.record({
        kind: fc.constant("deliver_inbound" as const),
        peerIdx: fc.integer({ min: 0, max: 2 }),
        maxCount: fc.integer({ min: 1, max: 3 }),
      }),
      fc.record({
        kind: fc.constant("toggle_online" as const),
        peerIdx: fc.integer({ min: 0, max: 2 }),
        online: fc.boolean(),
      }),
    );
    const texts = ["X", "YZ", "!", "ab", "12", "中"];
    const marks: readonly ("bold" | "italic" | "underline")[] = ["bold", "italic", "underline"];

    for (const seed of [1593384104, -1529788699, -455882283, -517933146]) {
      await fc.assert(
        fc.property(
          fc.constantFrom(
            ["client_A", "client_B"] as const,
            ["client_A", "client_B", "client_C"] as const,
          ),
          fc.array(arbEvent, { minLength: 1, maxLength: 20 }),
          (peerIds, events) => {
            const initDoc = createDocument([createParagraph([createText("Alpha Beta Gamma")])]);
            const sandbox = new CollabNetworkSandbox({ doc: initDoc, annotations: [] }, peerIds);
            for (const ev of events) {
              if (ev.kind === "edit") {
                const clientId = peerIds[ev.peerIdx % peerIds.length]!;
                const peer = sandbox.getPeer(clientId);
                const maxPos = Math.max(1, contentSize(peer.doc) - 1);
                if (ev.op.kind === "insert") {
                  const pos = Math.max(
                    1,
                    Math.min(maxPos, 1 + Math.floor(ev.op.posRatio * (maxPos - 1))),
                  );
                  sandbox.applyLocalSteps(clientId, [
                    {
                      kind: "replace",
                      from: pos,
                      to: pos,
                      slice: new Slice([createText(texts[ev.op.textIdx]!)], 0, 0),
                    },
                  ]);
                } else if (ev.op.kind === "delete") {
                  if (maxPos <= 1) continue;
                  const from = Math.max(
                    1,
                    Math.min(maxPos - 1, 1 + Math.floor(ev.op.posRatio * (maxPos - 2))),
                  );
                  const to = Math.min(maxPos, from + ev.op.len);
                  if (to > from) {
                    sandbox.applyLocalSteps(clientId, [
                      { kind: "replace", from, to, slice: new Slice([], 0, 0) },
                    ]);
                  }
                } else if (ev.op.kind === "mark") {
                  if (maxPos <= 1) continue;
                  const from = Math.max(
                    1,
                    Math.min(maxPos - 1, 1 + Math.floor(ev.op.fromRatio * (maxPos - 2))),
                  );
                  const to = Math.min(maxPos, from + ev.op.len);
                  if (to > from) {
                    sandbox.applyLocalSteps(clientId, [
                      { kind: "mark", op: ev.op.op, from, to, mark: marks[ev.op.markIdx]! },
                    ]);
                  }
                } else {
                  const start = Math.max(
                    1,
                    Math.min(maxPos, 1 + Math.floor(ev.op.fromRatio * Math.max(0, maxPos - 1))),
                  );
                  const end = Math.min(maxPos, start + ev.op.len);
                  sandbox.applyLocalSteps(clientId, [
                    {
                      kind: "annotation",
                      action: "upsert",
                      entry: {
                        id: `bm_${ev.op.idNum}`,
                        kind: "bookmark",
                        start,
                        end,
                        startAssoc: -1,
                        endAssoc: 1,
                      },
                    },
                  ]);
                }
              } else if (ev.kind === "deliver_outbound") {
                const queue = sandbox.getOutboundQueue();
                if (queue.length > 0)
                  sandbox.deliverOutboundPacketToServer(
                    queue[ev.queueIdx % queue.length]!.packetId,
                  );
              } else if (ev.kind === "deliver_inbound") {
                sandbox.deliverInboundToClient(peerIds[ev.peerIdx % peerIds.length]!, ev.maxCount);
              } else {
                sandbox.setClientOnline(peerIds[ev.peerIdx % peerIds.length]!, ev.online);
              }
            }
            for (const clientId of peerIds) sandbox.setClientOnline(clientId, true);
            const flush = sandbox.flushAllQueuesToQuiescence();
            expect(flush.convergence.allOnlineConverged).toBe(true);
          },
        ),
        { numRuns: 100, seed },
      );
    }
  });
});
