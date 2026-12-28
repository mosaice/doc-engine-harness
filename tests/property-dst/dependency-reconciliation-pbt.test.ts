import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  collectCommentRefPositions,
  createDocument,
  createParagraph,
  createText,
  validateDocumentInvariants,
} from "../../src/l0-model/index.ts";
import {
  type HostDependencyCatalog,
  type InboundBookmarkEntry,
  type InboundCommentEntry,
  type InboundCommentRef,
  type InboundDependencyManifest,
  type InboundNoteRef,
  type NoteDefinition,
  type NumberingDefinition,
  reconcileInboundDependencies,
  type StyleDefinition,
  verifyBidirectionalReconciliation,
} from "../../src/l1-input/dependency-reconciliation.ts";
import { DocumentEngineCoordinator } from "../../src/l1-input/index.ts";

const NUM_RUNS = Number(process.env.DST_RUNS ?? "80");

const idPoolArb = fc.uniqueArray(fc.constantFrom("id1", "id2", "id3", "id4", "id5", "id6"), {
  maxLength: 5,
});

const styleHashArb = fc.constantFrom("sigA", "sigB", "sigC");

const hostAndInboundArb = fc
  .record({
    hostStyleIds: idPoolArb,
    hostStyleHashes: fc.array(styleHashArb, { minLength: 6, maxLength: 6 }),
    inboundStyleIds: idPoolArb,
    inboundStyleHashes: fc.array(styleHashArb, { minLength: 6, maxLength: 6 }),
    hostNumIds: fc.uniqueArray(fc.integer({ min: 1, max: 10 }), { maxLength: 5 }),
    inboundNumIds: fc.uniqueArray(fc.integer({ min: 1, max: 10 }), { maxLength: 5 }),
    hostFnIds: idPoolArb,
    inboundFnIds: idPoolArb,
    hostEnIds: idPoolArb,
    inboundEnIds: idPoolArb,
    hostCmtIds: idPoolArb,
    inboundCmtIds: idPoolArb,
    hostBmIds: idPoolArb,
    inboundBmIds: idPoolArb,
  })
  .map((raw) => {
    const hostStyles: StyleDefinition[] = raw.hostStyleIds.map((styleId, idx) => ({
      styleId,
      signatureHash: raw.hostStyleHashes[idx]!,
    }));

    // Build acyclic inbound style chain (each style may optionally depend on an earlier style in the array)
    const inboundStyles: StyleDefinition[] = raw.inboundStyleIds.map((styleId, idx) => ({
      styleId,
      ...(idx > 0 && idx % 2 === 1 ? { basedOn: raw.inboundStyleIds[idx - 1]! } : {}),
      signatureHash: raw.inboundStyleHashes[idx]!,
    }));
    const referencedStyleIds = inboundStyles
      .slice(0, Math.max(0, inboundStyles.length - 1))
      .map((s) => s.styleId);

    const numbering: NumberingDefinition[] = raw.inboundNumIds.map((numId) => ({
      numId,
      format: "decimal",
    }));
    const referencedNumberingIds = raw.inboundNumIds.slice(
      0,
      Math.max(0, raw.inboundNumIds.length),
    );

    const footnotes: NoteDefinition[] = raw.inboundFnIds.map((id) => ({
      id,
      bodyText: `fn body ${id}`,
    }));
    const footnoteRefs: InboundNoteRef[] = raw.inboundFnIds
      .slice(0, Math.ceil(raw.inboundFnIds.length / 2))
      .map((id) => ({ id, paragraphIndex: 0 }));

    const endnotes: NoteDefinition[] = raw.inboundEnIds.map((id) => ({
      id,
      bodyText: `en body ${id}`,
    }));
    const endnoteRefs: InboundNoteRef[] = raw.inboundEnIds
      .slice(0, Math.ceil(raw.inboundEnIds.length / 2))
      .map((id) => ({ id, paragraphIndex: 0 }));

    const comments: InboundCommentEntry[] = raw.inboundCmtIds.map((id, idx) => ({
      id,
      start: idx,
      end: idx + 2,
      text: `comment ${id}`,
    }));
    const commentRefs: InboundCommentRef[] = raw.inboundCmtIds
      .slice(0, Math.ceil(raw.inboundCmtIds.length / 2))
      .map((id) => ({ id, paragraphIndex: 0 }));

    const bookmarks: InboundBookmarkEntry[] = raw.inboundBmIds.map((id, idx) => ({
      id,
      start: idx,
      end: idx + 1,
    }));

    const host: HostDependencyCatalog = {
      styles: hostStyles,
      numberingIds: raw.hostNumIds,
      footnoteIds: raw.hostFnIds,
      endnoteIds: raw.hostEnIds,
      commentIds: raw.hostCmtIds,
      bookmarkIds: raw.hostBmIds,
    };

    const inbound: InboundDependencyManifest = {
      styles: inboundStyles,
      referencedStyleIds,
      numbering,
      referencedNumberingIds,
      footnotes,
      footnoteRefs,
      endnotes,
      endnoteRefs,
      comments,
      commentRefs,
      bookmarks,
    };

    return { host, inbound };
  });

describe("6-Category Dependency Reconciliation Property-Based Tests", () => {
  it("guarantees zero ID collisions, injective active mappings, and style reuse equivalence across randomized 6-category manifests", async () => {
    await fc.assert(
      fc.property(hostAndInboundArb, ({ host, inbound }) => {
        const outcome = reconcileInboundDependencies(host, inbound, []);
        expect(outcome.ok).toBe(true);
        if (!outcome.ok) return;

        const { result } = outcome;
        const verify = verifyBidirectionalReconciliation(host, inbound, [], result);
        expect(verify.ok).toBe(true);
        expect(verify.violations).toEqual([]);

        // 1) Style reuse equivalence: reused styles must match host signatureHash & resolved basedOn
        const hostStyleMap = new Map((host.styles ?? []).map((s) => [s.styleId, s]));
        const inboundStyleMap = new Map((inbound.styles ?? []).map((s) => [s.styleId, s]));
        for (const reusedId of result.reusedStyleIds) {
          const hs = hostStyleMap.get(reusedId);
          const is = inboundStyleMap.get(reusedId);
          expect(hs).toBeDefined();
          if (is && hs) {
            const resolvedBase = is.basedOn ? result.styleIdMap[is.basedOn] : undefined;
            expect(hs.signatureHash).toBe(is.signatureHash);
            expect(hs.basedOn).toBe(resolvedBase);
          }
        }

        // 2) Numbering collision isolation: colliding numId > maxHostNumId
        const hostNumSet = new Set(host.numberingIds ?? []);
        const maxHostNum = hostNumSet.size > 0 ? Math.max(...hostNumSet) : 0;
        for (const [srcStr, targetNum] of Object.entries(result.numberingIdMap)) {
          const srcNum = Number(srcStr);
          expect(hostNumSet.has(targetNum)).toBe(false);
          if (hostNumSet.has(srcNum)) {
            expect(targetNum).toBeGreaterThan(maxHostNum);
          }
        }

        // 3) Unified AnnotationTable disjointness (comments + bookmarks vs host annotations)
        const hostAnnSet = new Set([...(host.commentIds ?? []), ...(host.bookmarkIds ?? [])]);
        const emittedAnnIds = [
          ...result.comments.map((c) => c.id),
          ...result.bookmarks.map((b) => b.id),
        ];
        expect(new Set(emittedAnnIds).size).toBe(emittedAnnIds.length);
        for (const id of emittedAnnIds) {
          expect(hostAnnSet.has(id)).toBe(false);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("maintains repeated paste safety and single-Ctrl+Z undo atomicity over randomized colliding manifests", async () => {
    await fc.assert(
      fc.property(
        fc.record({
          commentIds: fc.uniqueArray(fc.constantFrom("c1", "c2", "c3"), {
            minLength: 1,
            maxLength: 3,
          }),
          bookmarkIds: fc.uniqueArray(fc.constantFrom("b1", "b2", "c1"), {
            minLength: 1,
            maxLength: 3,
          }),
          listNumId: fc.integer({ min: 1, max: 3 }),
        }),
        ({ commentIds, bookmarkIds, listNumId }) => {
          const doc = createDocument([
            createParagraph([createText("Host list item")], { listNumId: 1 }),
            createParagraph([createText("Target ")]),
          ]);
          const engine = new DocumentEngineCoordinator(doc, [
            {
              id: "b1",
              kind: "bookmark",
              start: 1,
              end: 5,
              startAssoc: -1,
              endAssoc: -1,
            },
          ]);
          const p0Size = 2 + "Host list item".length;
          engine.setSelection({ kind: "text", anchor: p0Size + 1, head: p0Size + 1 });

          const envelope = {
            plainText: "Alpha\nBeta",
            dependencies: {
              numbering: [{ numId: listNumId }],
              paragraphNumbering: { 0: listNumId, 1: listNumId },
              comments: commentIds.map((id) => ({ id, start: 0, end: 3, text: `note ${id}` })),
              commentRefs: commentIds.map((id, i) => ({ id, paragraphIndex: i % 2 })),
              bookmarks: bookmarkIds.map((id) => ({ id, start: 0, end: 2 })),
            },
          };

          const first = engine.paste(envelope);
          expect(first.status).toBe("committed");
          expect(
            validateDocumentInvariants(engine.getState().doc, engine.getState().annotations),
          ).toEqual([]);

          const second = engine.paste(envelope);
          expect(second.status).toBe("committed");
          const afterTwo = engine.getState();
          expect(validateDocumentInvariants(afterTwo.doc, afterTwo.annotations)).toEqual([]);

          // All annotation IDs remain unique and all comment annotations have matching tree comment_refs
          const ids = afterTwo.annotations.map((a) => a.id);
          expect(new Set(ids).size).toBe(ids.length);
          const treeRefs = collectCommentRefPositions(afterTwo.doc);
          for (const ann of afterTwo.annotations) {
            if (ann.kind === "comment") {
              expect(treeRefs.has(ann.id)).toBe(true);
            }
          }

          // Two undos restore the exact initial annotation count (1 host bookmark)
          expect(engine.undo()).toBe(true);
          expect(engine.undo()).toBe(true);
          expect(engine.getState().annotations.map((a) => a.id)).toEqual(["b1"]);
          expect(
            validateDocumentInvariants(engine.getState().doc, engine.getState().annotations),
          ).toEqual([]);
        },
      ),
      { numRuns: Math.min(NUM_RUNS, 40) },
    );
  });

  it("enforces Fail-Closed rejection across randomized dangling references, invalid numbering IDs, and inverted bookmark ranges", async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: 1, max: 20 }).map((numId) => ({
            kind: "dangling_numbering" as const,
            manifest: { referencedNumberingIds: [numId] } satisfies InboundDependencyManifest,
            expectedCode: "DANGLING_NUMBERING_REFERENCE" as const,
          })),
          fc.integer({ min: -10, max: 0 }).map((badNumId) => ({
            kind: "invalid_num" as const,
            manifest: {
              numbering: [{ numId: badNumId }],
              referencedNumberingIds: [badNumId],
            } satisfies InboundDependencyManifest,
            expectedCode: "INVALID_NUMBERING_ID" as const,
          })),
          fc.constantFrom("s1", "s2", "s3").map((styleId) => ({
            kind: "dangling_style" as const,
            manifest: {
              styles: [],
              referencedStyleIds: [styleId],
            } satisfies InboundDependencyManifest,
            expectedCode: "DANGLING_STYLE_REFERENCE" as const,
          })),
          fc.constantFrom("fn1", "fn2").map((id) => ({
            kind: "dangling_note" as const,
            manifest: {
              footnotes: [],
              footnoteRefs: [{ id }],
            } satisfies InboundDependencyManifest,
            expectedCode: "DANGLING_NOTE_REFERENCE" as const,
          })),
          fc.constantFrom("c1", "c2").map((id) => ({
            kind: "dangling_comment" as const,
            manifest: {
              comments: [],
              commentRefs: [{ id }],
            } satisfies InboundDependencyManifest,
            expectedCode: "DANGLING_COMMENT_REFERENCE" as const,
          })),
          fc
            .tuple(fc.integer({ min: 1, max: 20 }), fc.integer({ min: 1, max: 10 }))
            .map(([start, delta]) => ({
              kind: "inverted_bm" as const,
              manifest: {
                bookmarks: [{ id: "bm_inv", start: start + delta, end: start }],
              } satisfies InboundDependencyManifest,
              expectedCode: "INVALID_BOOKMARK_RANGE" as const,
            })),
        ),
        ({ manifest, expectedCode }) => {
          const outcome = reconcileInboundDependencies({}, manifest, []);
          expect(outcome.ok).toBe(false);
          if (!outcome.ok) {
            expect(outcome.errorCode).toBe(expectedCode);
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
