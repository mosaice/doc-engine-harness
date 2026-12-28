import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type BroadcastMessageBus,
  BroadcastSequencerCore,
  type BroadcastWireMessage,
  CanonicalJsonCodec,
  type LeaderLeaseProvider,
  MarkdownCodec,
} from "../../src/adapters/index.ts";
import {
  type AnnotationTable,
  createDocument,
  createParagraph,
  createText,
  DEFAULT_SECTION_PROPS,
  extractPlainText,
  validateDocumentInvariants,
} from "../../src/l0-model/index.ts";
import { Slice } from "../../src/l5-step/index.ts";

class InMemoryBus implements BroadcastMessageBus {
  private readonly listeners = new Set<(msg: BroadcastWireMessage) => void>();
  public publish(msg: BroadcastWireMessage): void {
    for (const listener of [...this.listeners]) {
      listener(msg);
    }
  }
  public subscribe(listener: (msg: BroadcastWireMessage) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

class InMemoryLease implements LeaderLeaseProvider {
  public owner: string | null = null;
  public tryAcquire(clientId: string): boolean {
    if (this.owner === null || this.owner === clientId) {
      this.owner = clientId;
      return true;
    }
    return false;
  }
  public release(clientId: string): void {
    if (this.owner === clientId) this.owner = null;
  }
  public isHeldBy(clientId: string): boolean {
    return this.owner === clientId;
  }
}

describe("Property-based tests: Codecs & Multi-Tab BroadcastSequencerCore", () => {
  it("CanonicalJsonCodec preserves invariants and plain text across arbitrary paragraphs", async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 0, maxLength: 32 }), { minLength: 1, maxLength: 6 }),
        (lines) => {
          const doc = createDocument(
            lines.map((line) => createParagraph(line.length > 0 ? [createText(line)] : [])),
            { sectionProps: DEFAULT_SECTION_PROPS },
          );
          const raw = CanonicalJsonCodec.serialize({ doc, annotations: [] });
          const decoded = CanonicalJsonCodec.deserialize(raw);
          expect(validateDocumentInvariants(decoded.doc, decoded.annotations)).toEqual([]);
          expect(extractPlainText(decoded.doc)).toBe(extractPlainText(doc));
        },
      ),
      { numRuns: 40 },
    );
  });

  it("MarkdownCodec always yields invariant-valid documents for arbitrary safe text", async () => {
    const safeChar = fc.stringMatching(/^[a-zA-Z0-9 ]{1,20}$/);
    await fc.assert(
      fc.property(fc.array(safeChar, { minLength: 0, maxLength: 5 }), (lines) => {
        const md = lines.join("\n\n");
        const parsed = MarkdownCodec.deserialize(md);
        expect(validateDocumentInvariants(parsed.doc, parsed.annotations)).toEqual([]);
        const roundTripped = MarkdownCodec.deserialize(MarkdownCodec.serialize(parsed));
        expect(validateDocumentInvariants(roundTripped.doc, roundTripped.annotations)).toEqual([]);
      }),
      { numRuns: 40 },
    );
  });

  it("BroadcastSequencerCore converges with late-joining Tab C at v25 and mid-flight leader failover", async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            peer: fc.constantFrom("A", "B"),
            ch: fc.constantFrom("a", "b", "c", "x", "y", "z"),
          }),
          { minLength: 28, maxLength: 35 },
        ),
        (ops) => {
          const bus = new InMemoryBus();
          const lease = new InMemoryLease();
          const init = {
            doc: createDocument([createParagraph([createText("ROOT")])], {
              sectionProps: DEFAULT_SECTION_PROPS,
            }),
            annotations: [] as AnnotationTable,
          };

          const tabA = new BroadcastSequencerCore({
            clientId: "tab_A",
            initialState: init,
            bus,
            lease,
            settleMs: 0,
          });
          const tabB = new BroadcastSequencerCore({
            clientId: "tab_B",
            initialState: init,
            bus,
            lease,
            settleMs: 0,
          });
          let tabC: BroadcastSequencerCore | null = null;
          let failoverDone = false;

          expect(tabA.campaignForLeader()).toBe(true);

          for (let i = 0; i < ops.length; i += 1) {
            const op = ops[i]!;
            const step = {
              kind: "replace" as const,
              from: 1,
              to: 1,
              slice: new Slice([createText(op.ch)], 0, 0),
            };

            if (!failoverDone && op.peer === "A") {
              tabA.applyAndProposeLocalSteps([step]);
            } else {
              tabB.applyAndProposeLocalSteps([step]);
            }

            // Tab C late-joins around v25 while edits are still in flight
            if (tabC === null && tabB.getVersion() >= 25) {
              tabC = new BroadcastSequencerCore({
                clientId: "tab_C",
                initialState: init,
                bus,
                lease,
                settleMs: 0,
                lateJoin: true,
              });
            }

            // Leader Tab A crashes mid-flight and Tab B takes over lease at term + 1
            if (!failoverDone && i === 26) {
              tabA.dispose();
              expect(tabB.campaignForLeader()).toBe(true);
              expect(tabB.getTerm()).toBeGreaterThanOrEqual(2);
              failoverDone = true;
            }
          }

          if (tabC === null) {
            tabC = new BroadcastSequencerCore({
              clientId: "tab_C",
              initialState: init,
              bus,
              lease,
              settleMs: 0,
              lateJoin: true,
            });
          }

          expect(
            validateDocumentInvariants(tabB.getState().doc, tabB.getState().annotations),
          ).toEqual([]);
          expect(
            validateDocumentInvariants(tabC.getState().doc, tabC.getState().annotations),
          ).toEqual([]);
          expect(tabC.getVersion()).toBe(tabB.getVersion());
          expect(extractPlainText(tabC.getState().doc)).toBe(extractPlainText(tabB.getState().doc));

          tabB.dispose();
          tabC.dispose();
        },
      ),
      { numRuns: 15 },
    );
  });
});
