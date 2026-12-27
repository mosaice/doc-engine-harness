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
import { buildTaggedDoc, tatom, tcell, tp, trow, ttable } from "../helpers/doc-dsl.ts";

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

  describe("Round 2 Rework Regressions (Fail-Closed, Cross-Paragraph, Spillover, Mid-Paragraph)", () => {
    it("rejects DANGLING_NUMBERING_REFERENCE when numbering is [] or undefined", () => {
      const emptyDefs = reconcileInboundDependencies(
        { numberingIds: [1] },
        { numbering: [], referencedNumberingIds: [1] },
      );
      expect(emptyDefs.ok).toBe(false);
      if (!emptyDefs.ok) {
        expect(emptyDefs.errorCode).toBe("DANGLING_NUMBERING_REFERENCE");
      }

      const omittedDefs = reconcileInboundDependencies(
        { numberingIds: [1] },
        { paragraphNumbering: { 0: 1 } },
      );
      expect(omittedDefs.ok).toBe(false);
      if (!omittedDefs.ok) {
        expect(omittedDefs.errorCode).toBe("DANGLING_NUMBERING_REFERENCE");
      }
    });

    it("rejects DANGLING_STYLE_REFERENCE, INVALID_NUMBERING_ID, and DUPLICATE_INBOUND_DEFINITION_ID", () => {
      const danglingStyle = reconcileInboundDependencies(
        {},
        { styles: [], referencedStyleIds: ["MissingStyle"] },
      );
      expect(danglingStyle.ok).toBe(false);
      if (!danglingStyle.ok) {
        expect(danglingStyle.errorCode).toBe("DANGLING_STYLE_REFERENCE");
      }

      const invalidNum = reconcileInboundDependencies(
        {},
        { numbering: [{ numId: 0 }], referencedNumberingIds: [0] },
      );
      expect(invalidNum.ok).toBe(false);
      if (!invalidNum.ok) {
        expect(invalidNum.errorCode).toBe("INVALID_NUMBERING_ID");
      }

      const dupDef = reconcileInboundDependencies(
        {},
        {
          bookmarks: [
            { id: "bm_dup", start: 0, end: 1 },
            { id: "bm_dup", start: 1, end: 2 },
          ],
        },
      );
      expect(dupDef.ok).toBe(false);
      if (!dupDef.ok) {
        expect(dupDef.errorCode).toBe("DUPLICATE_INBOUND_DEFINITION_ID");
      }

      // Clipboard pipeline must NOT pre-deduplicate duplicate bookmark IDs between dependencies & privateJson
      const built = buildTaggedDoc([tp("Base <a>")]);
      const engine = new DocumentEngineCoordinator(built.doc, built.annotations);
      engine.setSelection({
        kind: "text",
        anchor: built.selection.anchor,
        head: built.selection.head,
      });
      const dupPaste = engine.paste({
        privateJson: JSON.stringify({
          schemaVersion: 1,
          paragraphs: ["Text"],
          bookmarks: [{ id: "bm_same", relOffset: 0 }],
        }),
        dependencies: {
          bookmarks: [{ id: "bm_same", start: 0, end: 2 }],
        },
      });
      expect(dupPaste.status).toBe("rejected");
      if (dupPaste.status === "rejected") {
        expect(dupPaste.denialCode).toBe("CLIPBOARD_PAYLOAD_CORRUPT");
        expect(dupPaste.reconciliationErrorCode).toBe("DUPLICATE_INBOUND_DEFINITION_ID");
      }
    });

    it("commits single-paragraph and multi-paragraph pastes across a cross-paragraph non-collapsed selection", () => {
      const doc = createDocument([
        createParagraph([createText("First paragraph")]),
        createParagraph([createText("Second paragraph")]),
      ]);
      const engine = new DocumentEngineCoordinator(doc, []);
      // Cross-paragraph selection from middle of para 0 (pos 7) to middle of para 1 (pos 19)
      engine.setSelection({ kind: "text", anchor: 7, head: 19 });

      const singleParaPaste = engine.paste({
        plainText: "REPLACED",
      });
      expect(singleParaPaste.status).toBe("committed");
      expect(
        validateDocumentInvariants(engine.getState().doc, engine.getState().annotations),
      ).toEqual([]);
      expect(engine.getState().doc.children).toHaveLength(1);

      // Undo and test multi-paragraph paste over the same cross-paragraph selection
      expect(engine.undo()).toBe(true);
      engine.setSelection({ kind: "text", anchor: 7, head: 19 });
      const multiParaPaste = engine.paste({
        plainText: "LineOne\nLineTwo",
      });
      expect(multiParaPaste.status).toBe("committed");
      expect(
        validateDocumentInvariants(engine.getState().doc, engine.getState().annotations),
      ).toEqual([]);
      expect(engine.getState().doc.children).toHaveLength(2);

      // CellSelection paste commits cleanly without throwing RangeError
      const tblBuilt = buildTaggedDoc([
        ttable(trow([tcell(tp("A1")), tcell(tp("B1"))])),
        tp("After"),
      ]);
      const tblEngine = new DocumentEngineCoordinator(tblBuilt.doc, tblBuilt.annotations);
      // Table opens at 0, row at 1, cell0 at 2, cell1 at 8
      tblEngine.setSelection({
        kind: "cell",
        tablePos: 0,
        anchorCellPos: 2,
        headCellPos: 8,
      });
      const cellPaste = tblEngine.paste({ plainText: "CellVal" });
      expect(cellPaste.status).toBe("committed");
      expect(
        validateDocumentInvariants(tblEngine.getState().doc, tblEngine.getState().annotations),
      ).toEqual([]);
    });

    it("splices multi-paragraph comment_ref atoms at exact interior relOffset and rejects out-of-range paragraphIndex/relOffset", () => {
      const built = buildTaggedDoc([tp("<a>")]);
      const engine = new DocumentEngineCoordinator(built.doc, built.annotations);
      engine.setSelection({
        kind: "text",
        anchor: built.selection.anchor,
        head: built.selection.head,
      });

      // Out-of-range paragraphIndex -> Fail-Closed
      const badParaIdx = engine.paste({
        plainText: "OnlyOne",
        dependencies: {
          comments: [{ id: "c_oob_p", start: 0, end: 3, text: "oob" }],
          commentRefs: [{ id: "c_oob_p", paragraphIndex: 3, relOffset: 0 }],
        },
      });
      expect(badParaIdx.status).toBe("rejected");
      if (badParaIdx.status === "rejected") {
        expect(badParaIdx.denialCode).toBe("CLIPBOARD_PAYLOAD_CORRUPT");
      }

      // Out-of-range relOffset -> Fail-Closed
      const badRelOffset = engine.paste({
        plainText: "Short",
        dependencies: {
          comments: [{ id: "c_oob_r", start: 0, end: 3, text: "oob" }],
          commentRefs: [{ id: "c_oob_r", paragraphIndex: 0, relOffset: 99 }],
        },
      });
      expect(badRelOffset.status).toBe("rejected");
      if (badRelOffset.status === "rejected") {
        expect(badRelOffset.denialCode).toBe("CLIPBOARD_PAYLOAD_CORRUPT");
      }

      // Valid multi-paragraph paste with interior relOffset on paragraph 1 ("Wo" + comment_ref + "rld")
      const okPaste = engine.paste({
        plainText: "Hello\nWorld",
        dependencies: {
          comments: [{ id: "c_mid", start: 7, end: 11, text: "Interior comment" }],
          commentRefs: [{ id: "c_mid", paragraphIndex: 1, relOffset: 2 }],
        },
      });
      expect(okPaste.status).toBe("committed");
      if (okPaste.status !== "committed") return;

      const para1 = engine.getState().doc.children[1] as ParagraphNode;
      expect(para1.children.map((c) => c.kind)).toEqual(["text", "comment_ref", "text"]);
      expect(para1.children[0]?.kind === "text" ? para1.children[0].text : "").toBe("Wo");
      expect(para1.children[2]?.kind === "text" ? para1.children[2].text : "").toBe("rld");
      expect(
        validateDocumentInvariants(engine.getState().doc, engine.getState().annotations),
      ).toEqual([]);
    });

    it("rejects Fail-Closed when inbound bookmark or comment end spills past pasted slice span (end: 999)", () => {
      const hostDoc = createDocument([
        createParagraph([createText("Long host paragraph with lots of existing text")]),
        createParagraph([createText("Second host paragraph that must never be overlapped")]),
      ]);
      const engine = new DocumentEngineCoordinator(hostDoc, []);
      engine.setSelection({ kind: "text", anchor: 1, head: 1 });

      const bmSpillover = engine.paste({
        plainText: "Hi",
        dependencies: {
          bookmarks: [{ id: "bm_spill", start: 0, end: 999 }],
        },
      });
      expect(bmSpillover.status).toBe("rejected");
      if (bmSpillover.status === "rejected") {
        expect(bmSpillover.denialCode).toBe("CLIPBOARD_PAYLOAD_CORRUPT");
        expect(bmSpillover.reconciliationErrorCode).toBe("INVALID_BOOKMARK_RANGE");
      }

      const cmtSpillover = engine.paste({
        plainText: "Hi",
        dependencies: {
          comments: [{ id: "c_spill", start: 0, end: 999, text: "spill" }],
          commentRefs: [{ id: "c_spill", paragraphIndex: 0, relOffset: 1 }],
        },
      });
      expect(cmtSpillover.status).toBe("rejected");
      if (cmtSpillover.status === "rejected") {
        expect(cmtSpillover.denialCode).toBe("CLIPBOARD_PAYLOAD_CORRUPT");
        expect(cmtSpillover.reconciliationErrorCode).toBe("DANGLING_COMMENT_REFERENCE");
      }
    });

    it("preserves host paragraph listNumId on mid-paragraph paste while isolating subsequent pasted list paragraphs", () => {
      const hostDoc = createDocument([
        createParagraph([createText("Host item prefix")], { listNumId: 1 }),
      ]);
      const engine = new DocumentEngineCoordinator(hostDoc, []);
      // Caret mid-paragraph (parentOffset > 0)
      engine.setSelection({ kind: "text", anchor: 6, head: 6 });

      const out = engine.paste({
        plainText: " mid\nNew list item",
        dependencies: {
          numbering: [{ numId: 1, format: "decimal" }],
          paragraphNumbering: { 0: 1, 1: 1 },
        },
      });
      expect(out.status).toBe("committed");
      if (out.status !== "committed") return;

      const blocks = engine.getState().doc.children as readonly ParagraphNode[];
      // Host paragraph 0 MUST retain its existing listNumId: 1!
      expect(blocks[0]?.attrs.listNumId).toBe(1);
      // Newly created paragraph 1 receives the isolated reconciled numId > 1!
      const isolatedNumId = out.reconciledDependencies.numberingIdMap[1];
      expect(isolatedNumId).toBeGreaterThan(1);
      expect(blocks[1]?.attrs.listNumId).toBe(isolatedNumId);
      expect(
        validateDocumentInvariants(engine.getState().doc, engine.getState().annotations),
      ).toEqual([]);
    });
  });
});
