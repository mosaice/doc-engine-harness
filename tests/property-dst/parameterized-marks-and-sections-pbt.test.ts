import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CanonicalJsonCodec,
  MarkdownCodec,
  parseHtmlFragmentToBlocks,
  serializeBlocksToHtmlFragment,
} from "../../src/adapters/index.ts";
import {
  type AnyDocNode,
  addMark,
  type BlockNode,
  canonicalizeMarks,
  contentSize,
  createDocument,
  createParagraph,
  createSectionBreak,
  createText,
  DEFAULT_SECTION_PROPS,
  extractPlainText,
  type Mark,
  mergeMarks,
  normalizeMark,
  removeMark,
  sameMarks,
  serializeMarkSetKey,
  validateDocumentInvariants,
} from "../../src/l0-model/index.ts";
import { DocumentEngineCoordinator } from "../../src/l1-input/index.ts";
import {
  applyStep,
  invertStep,
  type KernelDocState,
  type MarkStep,
} from "../../src/l5-step/index.ts";
import { AuthoritativeCollabServer } from "../../src/l7-collab/index.ts";

const NUM_RUNS = Number(process.env.DST_RUNS ?? "80");

const SAFE_COLORS = ["#e11d48", "#2563eb", "#059669", "#d97706", "#7c3aed"] as const;
const SAFE_URLS = [
  "https://docengine.dev/spec",
  "https://example.org/docs",
  "mailto:team@example.org",
  "/guide/sections",
] as const;
const SAFE_FAMILIES = ["Georgia", "Menlo", "Helvetica"] as const;

const markArb: fc.Arbitrary<Mark> = fc.oneof(
  fc.constantFrom<Mark>("bold", "italic", "underline"),
  fc.constantFrom<Mark>({ type: "bold" }, { type: "italic", attrs: {} }),
  fc
    .constantFrom(...SAFE_COLORS)
    .map((color) => ({ type: "text_color" as const, attrs: { color } })),
  fc
    .constantFrom(...SAFE_COLORS)
    .map((color) => ({ type: "highlight" as const, attrs: { color } })),
  fc
    .integer({ min: 10, max: 28 })
    .map((sizePx) => ({ type: "font_size" as const, attrs: { sizePx } })),
  fc
    .constantFrom(...SAFE_FAMILIES)
    .map((family) => ({ type: "font_family" as const, attrs: { family } })),
  fc
    .tuple(
      fc.constantFrom(...SAFE_URLS),
      fc.option(fc.constantFrom("Docs", "Guide"), { nil: undefined }),
    )
    .map(([href, title]) =>
      title !== undefined
        ? { type: "link" as const, attrs: { title, href } }
        : { type: "link" as const, attrs: { href } },
    ),
);

function projectCanonicalTree(node: AnyDocNode): unknown {
  if (node.kind === "text") {
    return { kind: "text", text: node.text, marks: node.marks };
  }
  if (node.kind === "section_break") {
    return { kind: "section_break", attrs: node.attrs };
  }
  if ("children" in node) {
    return {
      kind: node.kind,
      attrs: node.attrs,
      children: node.children.map(projectCanonicalTree),
    };
  }
  return { kind: node.kind, attrs: node.attrs, marks: node.marks };
}

describe("Property-Based Tests: Parameterized Marks & Native Forward Sectioning", () => {
  it("L0 mark normalization, equality, merge, and serialization keys obey algebraic laws", async () => {
    await fc.assert(
      fc.property(
        fc.array(markArb, { minLength: 0, maxLength: 8 }),
        fc.array(markArb, { minLength: 0, maxLength: 8 }),
        fc.array(markArb, { minLength: 0, maxLength: 8 }),
        (aRaw, bRaw, cRaw) => {
          const a = canonicalizeMarks(aRaw);
          const b = canonicalizeMarks(bRaw);
          const c = canonicalizeMarks(cRaw);

          // Idempotence
          expect(sameMarks(canonicalizeMarks(a), a)).toBe(true);
          expect(serializeMarkSetKey(a)).toBe(serializeMarkSetKey(canonicalizeMarks(a)));

          // Key equivalence with sameMarks
          expect(sameMarks(a, b)).toBe(serializeMarkSetKey(a) === serializeMarkSetKey(b));

          // Associativity of mergeMarks
          const ab_c = mergeMarks(mergeMarks(a, b), c);
          const a_bc = mergeMarks(a, mergeMarks(b, c));
          expect(sameMarks(ab_c, a_bc)).toBe(true);

          // addMark followed by removeMark of the same exact mark never retains that mark
          for (const m of aRaw) {
            const added = addMark(b, m);
            const removed = removeMark(added, normalizeMark(m));
            expect(sameMarks(removed, removeMark(removed, m))).toBe(true);
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("L5 parameterized MarkStep sequences invert algebraically back to the exact initial tree", async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            text: fc.stringMatching(/^[a-zA-Z0-9]{1,6}$/),
            marks: fc.array(markArb, { minLength: 0, maxLength: 3 }),
          }),
          { minLength: 1, maxLength: 5 },
        ),
        fc.array(
          fc.record({
            op: fc.constantFrom<"add" | "remove">("add", "remove"),
            mark: fc.oneof(
              markArb,
              fc.constantFrom<Mark>("text_color", "highlight", "font_size", "font_family", "link"),
            ),
            fracStart: fc.double({ min: 0, max: 1, noNaN: true }),
            fracEnd: fc.double({ min: 0, max: 1, noNaN: true }),
          }),
          { minLength: 1, maxLength: 12 },
        ),
        (segments, rawOps) => {
          const doc = createDocument([
            createParagraph(segments.map((s) => createText(s.text, s.marks))),
          ]);
          const initial: KernelDocState = { doc, annotations: [] };
          const maxPos = contentSize(doc);
          const innerEnd = Math.max(1, maxPos - 1);

          let cur = initial;
          const inverseStack: Array<readonly MarkStep[]> = [];

          for (const op of rawOps) {
            const p1 = 1 + Math.floor(op.fracStart * (innerEnd - 1));
            const p2 = 1 + Math.floor(op.fracEnd * (innerEnd - 1));
            const from = Math.min(p1, p2);
            const to = Math.max(p1, p2);
            if (from >= to) continue;

            const step: MarkStep = {
              kind: "mark",
              op: op.op,
              from,
              to,
              mark: op.mark,
            };
            const inv = invertStep(cur, step) as readonly MarkStep[];
            cur = applyStep(cur, step);
            expect(validateDocumentInvariants(cur.doc, cur.annotations)).toEqual([]);
            inverseStack.push(inv);
          }

          for (let i = inverseStack.length - 1; i >= 0; i -= 1) {
            for (const invStep of inverseStack[i]!) {
              cur = applyStep(cur, invStep);
              expect(validateDocumentInvariants(cur.doc, cur.annotations)).toEqual([]);
            }
          }

          expect(projectCanonicalTree(cur.doc)).toEqual(projectCanonicalTree(initial.doc));
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("L7 two-peer OT converges across concurrent parameterized marks, text edits, and native section_break operations", async () => {
    type PeerOp =
      | { readonly kind: "insert"; readonly text: string; readonly frac: number }
      | { readonly kind: "mark"; readonly mark: Mark; readonly op: "add" | "remove" }
      | { readonly kind: "section_break" }
      | { readonly kind: "orientation" };

    const opArb: fc.Arbitrary<PeerOp> = fc.oneof(
      fc.record({
        kind: fc.constant<"insert">("insert"),
        text: fc.constantFrom("A", "B", "XY"),
        frac: fc.double({ min: 0, max: 1, noNaN: true }),
      }),
      fc.record({
        kind: fc.constant<"mark">("mark"),
        mark: markArb,
        op: fc.constantFrom<"add" | "remove">("add", "remove"),
      }),
      fc.constant<PeerOp>({ kind: "section_break" }),
      fc.constant<PeerOp>({ kind: "orientation" }),
    );

    await fc.assert(
      fc.property(
        fc.array(opArb, { minLength: 1, maxLength: 6 }),
        fc.array(opArb, { minLength: 1, maxLength: 6 }),
        fc.boolean(),
        (opsA, opsB, flushAFirst) => {
          const initDoc = createDocument([createParagraph([createText("AlphaBetaGamma")])]);
          const server = new AuthoritativeCollabServer({ doc: initDoc, annotations: [] });
          const peerA = new DocumentEngineCoordinator(initDoc, [], "A");
          const peerB = new DocumentEngineCoordinator(initDoc, [], "B");

          const applyOp = (peer: DocumentEngineCoordinator, op: PeerOp): void => {
            const doc = peer.getState().doc;
            const max = Math.max(1, contentSize(doc) - 1);
            if (op.kind === "insert") {
              const pos = 1 + Math.floor(op.frac * (max - 1));
              peer.setSelection({ kind: "text", anchor: pos, head: pos });
              peer.dispatchCommand("insert_text", { text: op.text });
            } else if (op.kind === "mark") {
              const a = Math.min(2, max);
              const b = Math.min(Math.max(a + 1, Math.min(max, a + 4)), max);
              peer.setSelection({ kind: "text", anchor: a, head: b });
              peer.dispatchCommand("set_mark", { mark: op.mark, op: op.op });
            } else if (op.kind === "section_break") {
              const pos = Math.min(Math.max(1, Math.floor(max / 2)), max);
              peer.setSelection({ kind: "text", anchor: pos, head: pos });
              peer.dispatchCommand("insert_section_break", { sectionType: "nextPage" });
            } else {
              const pos = Math.max(1, max - 1);
              peer.setSelection({ kind: "text", anchor: pos, head: pos });
              peer.dispatchCommand("set_section_orientation");
            }
          };

          for (const op of opsA) applyOp(peerA, op);
          for (const op of opsB) applyOp(peerB, op);

          const sync = (first: DocumentEngineCoordinator, second: DocumentEngineCoordinator) => {
            for (let round = 0; round < 6; round += 1) {
              const b1 = first.flushSendableCollabBatch();
              if (b1) {
                const res = server.submitBatch(b1);
                if (res.accepted) {
                  first.receiveRemoteCollabSteps(res.newEnvelopes);
                  second.receiveRemoteCollabSteps(res.newEnvelopes);
                } else {
                  first.receiveRemoteCollabSteps(
                    server.getStepsSince(first.getCollabState().version),
                  );
                }
              }
              const b2 = second.flushSendableCollabBatch();
              if (b2) {
                const res = server.submitBatch(b2);
                if (res.accepted) {
                  first.receiveRemoteCollabSteps(res.newEnvelopes);
                  second.receiveRemoteCollabSteps(res.newEnvelopes);
                } else {
                  second.receiveRemoteCollabSteps(
                    server.getStepsSince(second.getCollabState().version),
                  );
                }
              }
              if (
                first.getCollabState().unconfirmed.length === 0 &&
                second.getCollabState().unconfirmed.length === 0 &&
                first.getCollabState().version === server.getVersion() &&
                second.getCollabState().version === server.getVersion()
              ) {
                break;
              }
            }
          };

          if (flushAFirst) sync(peerA, peerB);
          else sync(peerB, peerA);

          expect(validateDocumentInvariants(peerA.getState().doc)).toEqual([]);
          expect(validateDocumentInvariants(peerB.getState().doc)).toEqual([]);
          expect(extractPlainText(peerA.getState().doc)).toBe(
            extractPlainText(peerB.getState().doc),
          );
          expect(projectCanonicalTree(peerA.getState().doc)).toEqual(
            projectCanonicalTree(peerB.getState().doc),
          );
        },
      ),
      { numRuns: Math.min(NUM_RUNS, 40) },
    );
  });

  it("Codecs preserve invariants across arbitrary parameterized marks and native section_break blocks", async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            text: fc.stringMatching(/^[a-zA-Z0-9]{1,10}$/),
            marks: fc.array(markArb, { minLength: 0, maxLength: 4 }),
            breakAfter: fc.boolean(),
          }),
          { minLength: 1, maxLength: 4 },
        ),
        (items) => {
          const blocks: BlockNode[] = [];
          for (let i = 0; i < items.length; i += 1) {
            const it = items[i]!;
            blocks.push(createParagraph([createText(it.text, it.marks)]));
            if (it.breakAfter && i < items.length - 1) {
              blocks.push(createSectionBreak(DEFAULT_SECTION_PROPS));
            }
          }
          const doc = createDocument(blocks);

          // CanonicalJsonCodec exact round-trip
          const decodedJson = CanonicalJsonCodec.deserialize(
            CanonicalJsonCodec.serialize({ doc, annotations: [] }),
          );
          expect(validateDocumentInvariants(decodedJson.doc)).toEqual([]);
          expect(decodedJson.doc).toEqual(doc);

          // HTML clipboard codec round-trip stays invariant-valid
          const htmlBlocks = parseHtmlFragmentToBlocks(serializeBlocksToHtmlFragment(doc.children));
          expect(validateDocumentInvariants(createDocument(htmlBlocks))).toEqual([]);

          // Markdown codec round-trip stays invariant-valid
          const md = MarkdownCodec.serialize({ doc, annotations: [] });
          const fromMd = MarkdownCodec.deserialize(md);
          expect(validateDocumentInvariants(fromMd.doc)).toEqual([]);
        },
      ),
      { numRuns: Math.min(NUM_RUNS, 40) },
    );
  });
});
