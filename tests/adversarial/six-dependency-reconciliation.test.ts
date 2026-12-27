import { describe, expect, it } from "vitest";
import dependencySpecJson from "../../spec/dependency-reconciliation.json" with { type: "json" };
import {
  collectCommentRefPositions,
  createDocument,
  createParagraph,
  createText,
  type ParagraphNode,
  validateDocumentInvariants,
} from "../../src/l0-model/index.ts";
import {
  type HostDependencyCatalog,
  type InboundDependencyManifest,
  reconcileInboundDependencies,
  verifyBidirectionalReconciliation,
} from "../../src/l1-input/dependency-reconciliation.ts";
import { DocumentEngineCoordinator } from "../../src/l1-input/index.ts";
import { buildTaggedDoc, tatom, tp } from "../helpers/doc-dsl.ts";

describe("6-Category Cross-Document Dependency Reconciliation (Adversarial Suite)", () => {
  describe("Spec Single Source of Truth", () => {
    it("declares all 6 dependency categories and required collision/orphan policies", () => {
      const categories = Object.keys(dependencySpecJson.categories);
      expect(categories).toEqual([
        "style",
        "numbering",
        "footnote",
        "endnote",
        "comment",
        "bookmark",
      ]);
      expect(dependencySpecJson.categories.style.collisionPolicy).toBe(
        "reuse_when_structurally_equal_else_remap",
      );
      expect(dependencySpecJson.categories.numbering.collisionPolicy).toBe(
        "isolate_or_remap_on_collision",
      );
      expect(dependencySpecJson.categories.footnote.collisionPolicy).toBe(
        "remap_and_require_paired_body_and_ref",
      );
      expect(dependencySpecJson.categories.endnote.collisionPolicy).toBe(
        "remap_and_require_paired_body_and_ref",
      );
      expect(dependencySpecJson.categories.comment.collisionPolicy).toBe(
        "remap_and_require_paired_body_and_ref",
      );
      expect(dependencySpecJson.categories.bookmark.collisionPolicy).toBe("remap_on_id_collision");
    });
  });

  describe("Category 1: Styles (reuse vs remap + basedOn cascade + orphan pruning)", () => {
    it("reuses structurally identical styles, remaps conflicting same-ID styles, cascades basedOn, and prunes unreferenced definitions", () => {
      const host: HostDependencyCatalog = {
        styles: [
          { styleId: "Normal", signatureHash: "sig_normal_v1" },
          { styleId: "Heading1", basedOn: "Normal", signatureHash: "sig_h1_host" },
        ],
      };

      const inbound: InboundDependencyManifest = {
        styles: [
          // Identical to host -> should REUSE without duplication
          { styleId: "Normal", signatureHash: "sig_normal_v1" },
          // Conflicting definition under same styleId -> should REMAP
          { styleId: "Heading1", basedOn: "Normal", signatureHash: "sig_h1_inbound_blue" },
          // Child style whose basedOn points to conflicting Heading1 -> basedOn MUST cascade!
          { styleId: "Heading1Sub", basedOn: "Heading1", signatureHash: "sig_h1sub" },
          // Unreferenced style -> MUST be pruned & recorded in degradations
          { styleId: "UnusedQuote", basedOn: "Normal", signatureHash: "sig_quote" },
        ],
        referencedStyleIds: ["Heading1Sub"],
      };

      const outcome = reconcileInboundDependencies(host, inbound, []);
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;

      const { result } = outcome;
      // Normal is reused without duplication
      expect(result.reusedStyleIds).toContain("Normal");
      expect(result.styleIdMap.Normal).toBe("Normal");
      expect(result.admittedStyles.some((s) => s.styleId === "Normal")).toBe(false);

      // Heading1 conflicted -> remapped to fresh ID
      const remappedH1 = result.styleIdMap.Heading1;
      expect(remappedH1).toBeDefined();
      expect(remappedH1).not.toBe("Heading1");

      // Heading1Sub was not in host -> admitted as-is, with basedOn cascaded to remapped Heading1
      expect(result.styleIdMap.Heading1Sub).toBe("Heading1Sub");
      const admittedSub = result.admittedStyles.find((s) => s.styleId === "Heading1Sub");
      expect(admittedSub?.basedOn).toBe(remappedH1);

      // UnusedQuote pruned with degradation record
      expect(result.styleIdMap.UnusedQuote).toBeUndefined();
      expect(result.admittedStyles.some((s) => s.styleId === "UnusedQuote")).toBe(false);
      expect(result.degradations).toContain("style_unreferenced_pruned:UnusedQuote");
    });

    it("rejects cyclic basedOn style chains Fail-Closed", () => {
      const outcome = reconcileInboundDependencies(
        {},
        {
          styles: [
            { styleId: "A", basedOn: "B", signatureHash: "hA" },
            { styleId: "B", basedOn: "A", signatureHash: "hB" },
          ],
          referencedStyleIds: ["A"],
        },
      );
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.errorCode).toBe("STYLE_CYCLE_DETECTED");
      }
    });
  });

  describe("Category 2: Numbering (listNumId collision isolation)", () => {
    it("isolates colliding pasted numbered list against host listNumId: 1 while grouping inbound paragraphs onto the SAME target numId", () => {
      const hostDoc = createDocument([
        createParagraph([createText("Host item 1")], { listNumId: 1 }),
        createParagraph([]),
      ]);
      const engine = new DocumentEngineCoordinator(hostDoc, []);
      // Place caret inside the second (empty) paragraph
      const hostPara0Size = 2 + "Host item 1".length;
      engine.setSelection({ kind: "text", anchor: hostPara0Size + 1, head: hostPara0Size + 1 });

      const pasteOut = engine.paste({
        plainText: "Pasted item A\nPasted item B",
        dependencies: {
          numbering: [
            { numId: 1, abstractNumId: "abs_decimal", format: "decimal" },
            { numId: 99, abstractNumId: "abs_orphan", format: "bullet" },
          ],
          paragraphNumbering: {
            0: 1,
            1: 1,
          },
        },
      });

      expect(pasteOut.status).toBe("committed");
      if (pasteOut.status !== "committed") return;

      const targetNumId = pasteOut.reconciledDependencies.numberingIdMap[1];
      expect(targetNumId).toBeDefined();
      expect(targetNumId).toBeGreaterThan(1);
      expect(pasteOut.degradations).toContain("numbering_unreferenced_pruned:99");

      // Host paragraph 0 keeps listNumId: 1 intact; both pasted paragraphs share the SAME targetNumId
      const blocks = engine.getState().doc.children as readonly ParagraphNode[];
      expect(blocks[0]?.attrs.listNumId).toBe(1);
      expect(blocks[1]?.attrs.listNumId).toBe(targetNumId);
      expect(blocks[2]?.attrs.listNumId).toBe(targetNumId);
      expect(
        validateDocumentInvariants(engine.getState().doc, engine.getState().annotations),
      ).toEqual([]);
    });
  });

  describe("Categories 3 & 4: Footnotes & Endnotes (dangling Fail-Closed vs orphan body pruning)", () => {
    it("rejects dangling footnote and endnote inline references Fail-Closed both standalone and via paste pipeline", () => {
      const fnFail = reconcileInboundDependencies(
        { footnoteIds: ["fn1"] },
        {
          footnotes: [],
          footnoteRefs: [{ id: "fn_missing", paragraphIndex: 0 }],
        },
      );
      expect(fnFail.ok).toBe(false);
      if (!fnFail.ok) {
        expect(fnFail.errorCode).toBe("DANGLING_NOTE_REFERENCE");
      }

      const enFail = reconcileInboundDependencies(
        { endnoteIds: ["en1"] },
        {
          endnotes: [],
          endnoteRefs: [{ id: "en_missing", paragraphIndex: 0 }],
        },
      );
      expect(enFail.ok).toBe(false);
      if (!enFail.ok) {
        expect(enFail.errorCode).toBe("DANGLING_NOTE_REFERENCE");
      }

      // Via clipboard paste pipeline -> Fail-Closed CLIPBOARD_PAYLOAD_CORRUPT, doc unchanged
      const built = buildTaggedDoc([tp("Original <a>text")]);
      const engine = new DocumentEngineCoordinator(built.doc, built.annotations);
      engine.setSelection({
        kind: "text",
        anchor: built.selection.anchor,
        head: built.selection.head,
      });
      const beforeDoc = engine.getState().doc;

      const pasteReject = engine.paste({
        plainText: "Bad footnote paste",
        dependencies: {
          footnotes: [],
          footnoteRefs: [{ id: "fn_dangling" }],
        },
      });
      expect(pasteReject.status).toBe("rejected");
      if (pasteReject.status === "rejected") {
        expect(pasteReject.denialCode).toBe("CLIPBOARD_PAYLOAD_CORRUPT");
        expect(pasteReject.reconciliationErrorCode).toBe("DANGLING_NOTE_REFERENCE");
      }
      expect(engine.getState().doc).toBe(beforeDoc);
    });

    it("prunes unreferenced orphan footnote/endnote bodies while remapping colliding paired notes", () => {
      const outcome = reconcileInboundDependencies(
        { footnoteIds: ["fn1"], endnoteIds: ["en1"] },
        {
          footnotes: [
            { id: "fn1", bodyText: "Paired footnote body" },
            { id: "fn_orphan", bodyText: "Orphan footnote body" },
          ],
          footnoteRefs: [{ id: "fn1", paragraphIndex: 0 }],
          endnotes: [
            { id: "en1", bodyText: "Paired endnote body" },
            { id: "en_orphan", bodyText: "Orphan endnote body" },
          ],
          endnoteRefs: [{ id: "en1", paragraphIndex: 0 }],
        },
      );

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;

      expect(outcome.result.footnoteIdMap.fn1).not.toBe("fn1");
      expect(outcome.result.footnotes).toHaveLength(1);
      expect(outcome.result.footnotes[0]?.id).toBe(outcome.result.footnoteIdMap.fn1);
      expect(outcome.result.footnoteRefs[0]?.id).toBe(outcome.result.footnoteIdMap.fn1);
      expect(outcome.result.degradations).toContain("footnote_orphan_body_pruned:fn_orphan");

      expect(outcome.result.endnoteIdMap.en1).not.toBe("en1");
      expect(outcome.result.endnotes).toHaveLength(1);
      expect(outcome.result.endnotes[0]?.id).toBe(outcome.result.endnoteIdMap.en1);
      expect(outcome.result.degradations).toContain("endnote_orphan_body_pruned:en_orphan");
    });
  });

  describe("Categories 5 & 6: Comments & Bookmarks (dangling reject, repeated paste, single-Ctrl+Z atomicity)", () => {
    it("rejects dangling comment references and invalid bookmark ranges Fail-Closed", () => {
      const built = buildTaggedDoc([tp("Safe <a>host")]);
      const engine = new DocumentEngineCoordinator(built.doc, built.annotations);
      engine.setSelection({
        kind: "text",
        anchor: built.selection.anchor,
        head: built.selection.head,
      });

      const danglingComment = engine.paste({
        plainText: "Text with dangling comment",
        dependencies: {
          comments: [],
          commentRefs: [{ id: "c_missing", paragraphIndex: 0 }],
        },
      });
      expect(danglingComment.status).toBe("rejected");
      if (danglingComment.status === "rejected") {
        expect(danglingComment.denialCode).toBe("CLIPBOARD_PAYLOAD_CORRUPT");
        expect(danglingComment.reconciliationErrorCode).toBe("DANGLING_COMMENT_REFERENCE");
      }

      const invalidBookmark = engine.paste({
        plainText: "Text with inverted bookmark",
        dependencies: {
          bookmarks: [{ id: "bm_bad", start: 5, end: 2 }],
        },
      });
      expect(invalidBookmark.status).toBe("rejected");
      if (invalidBookmark.status === "rejected") {
        expect(invalidBookmark.denialCode).toBe("CLIPBOARD_PAYLOAD_CORRUPT");
        expect(invalidBookmark.reconciliationErrorCode).toBe("INVALID_BOOKMARK_RANGE");
      }
    });

    it("pastes colliding comment + bookmark IDs twice with 100% distinct annotations and single-Ctrl+Z atomicity", () => {
      const built = buildTaggedDoc([
        tp(["Host ", tatom("comment_ref", { commentId: "c1" }), "<bm:bm1>base</bm:bm1><a>"]),
      ]);
      const initialAnnotations = [
        ...built.annotations,
        {
          id: "c1",
          kind: "comment" as const,
          start: 1,
          end: 6,
          startAssoc: -1 as const,
          endAssoc: 1 as const,
          text: "Host comment",
        },
      ];
      const engine = new DocumentEngineCoordinator(built.doc, initialAnnotations);
      engine.setSelection({
        kind: "text",
        anchor: built.selection.anchor,
        head: built.selection.head,
      });

      const envelope = {
        plainText: " Pasted",
        dependencies: {
          comments: [{ id: "c1", start: 0, end: 7, text: "Inbound comment" }],
          commentRefs: [{ id: "c1", paragraphIndex: 0 }],
          bookmarks: [{ id: "bm1", start: 0, end: 7 }],
        },
      };

      const firstPaste = engine.paste(envelope);
      expect(firstPaste.status).toBe("committed");
      if (firstPaste.status !== "committed") return;
      const firstCommentId = firstPaste.reconciledDependencies.commentIdMap.c1!;
      const firstBookmarkId = firstPaste.remappedBookmarkIds.bm1!;
      expect(firstCommentId).not.toBe("c1");
      expect(firstBookmarkId).not.toBe("bm1");

      const stateAfterFirst = engine.getState();
      expect(validateDocumentInvariants(stateAfterFirst.doc, stateAfterFirst.annotations)).toEqual(
        [],
      );

      // Paste the EXACT same colliding fragment a SECOND time
      const secondPaste = engine.paste(envelope);
      expect(secondPaste.status).toBe("committed");
      if (secondPaste.status !== "committed") return;
      const secondCommentId = secondPaste.reconciledDependencies.commentIdMap.c1!;
      const secondBookmarkId = secondPaste.remappedBookmarkIds.bm1!;

      // All 3 comment IDs and all 3 bookmark IDs must be 100% distinct!
      const allAnnIds = engine.getState().annotations.map((a) => a.id);
      expect(new Set(allAnnIds).size).toBe(6);
      expect(new Set(["c1", firstCommentId, secondCommentId]).size).toBe(3);
      expect(new Set(["bm1", firstBookmarkId, secondBookmarkId]).size).toBe(3);

      // Every comment annotation has a matching comment_ref atom in the document tree
      const commentRefsInTree = collectCommentRefPositions(engine.getState().doc);
      expect(commentRefsInTree.has("c1")).toBe(true);
      expect(commentRefsInTree.has(firstCommentId)).toBe(true);
      expect(commentRefsInTree.has(secondCommentId)).toBe(true);
      expect(
        validateDocumentInvariants(engine.getState().doc, engine.getState().annotations),
      ).toEqual([]);

      // Single Ctrl+Z atomically reverts the entire second paste (text + comment_ref + comment + bookmark)
      expect(engine.undo()).toBe(true);
      expect(
        engine
          .getState()
          .annotations.map((a) => a.id)
          .sort(),
      ).toEqual(["bm1", "c1", firstBookmarkId, firstCommentId].sort());
      expect(
        validateDocumentInvariants(engine.getState().doc, engine.getState().annotations),
      ).toEqual([]);

      // Second Ctrl+Z atomically reverts the first paste back to original host state
      expect(engine.undo()).toBe(true);
      expect(
        engine
          .getState()
          .annotations.map((a) => a.id)
          .sort(),
      ).toEqual(["bm1", "c1"]);
      expect(
        validateDocumentInvariants(engine.getState().doc, engine.getState().annotations),
      ).toEqual([]);
    });
  });

  describe("Strict Bidirectional Accounting Verifier", () => {
    it("detects host collision or non-injective target tampering in verifyBidirectionalReconciliation", () => {
      const host: HostDependencyCatalog = { numberingIds: [1], bookmarkIds: ["bm1"] };
      const inbound: InboundDependencyManifest = {
        numbering: [{ numId: 1 }],
        referencedNumberingIds: [1],
        bookmarks: [{ id: "bm1", start: 0, end: 2 }],
      };
      const good = reconcileInboundDependencies(host, inbound, []);
      expect(good.ok).toBe(true);
      if (!good.ok) return;

      // Tamper numberingIdMap to collide with host numId 1
      const tampered = {
        ...good.result,
        numberingIdMap: { 1: 1 },
      };
      const check = verifyBidirectionalReconciliation(host, inbound, [], tampered);
      expect(check.ok).toBe(false);
      expect(check.violations.some((v) => v.includes("collides with host catalog"))).toBe(true);
    });
  });
});
