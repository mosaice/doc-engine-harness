import { describe, expect, it } from "vitest";
import { parseHtmlClipboardFragment } from "../../src/adapters/codecs/index.ts";
import {
  DEFAULT_SECTION_PROPS,
  type DocumentNode,
  type ParagraphNode,
  type SectionBreakNode,
  type TextNode,
  validateDocumentInvariants,
} from "../../src/l0-model/index.ts";
import {
  DocumentEngineCoordinator,
  stepFormatPainterStatechart,
} from "../../src/l1-input/index.ts";
import {
  commitSelectionWrite,
  FocusOwnerStatechart,
  type SelectionCandidate,
} from "../../src/l2-selection/index.ts";
import { buildTaggedDoc, tatom, tcell, tp, trow, tsec, ttable } from "../helpers/doc-dsl.ts";
import { asUtf8ByteOffset, utf16OffsetFromUtf8Bytes } from "../helpers/utf8-encoding.ts";

function countEmptyTextLeaves(doc: DocumentNode): number {
  let count = 0;
  for (const block of doc.children) {
    if (block.kind === "paragraph") {
      for (const child of block.children) {
        if (child.kind === "text" && child.text.length === 0) count += 1;
      }
    } else if (block.kind === "table") {
      for (const row of block.children) {
        for (const cell of row.children) {
          for (const cb of cell.children) {
            if (cb.kind === "paragraph") {
              for (const child of cb.children) {
                if (child.kind === "text" && child.text.length === 0) count += 1;
              }
            }
          }
        }
      }
    }
  }
  return count;
}

function paragraphText(para: ParagraphNode): string {
  return para.children
    .filter((c): c is TextNode => c.kind === "text")
    .map((c) => c.text)
    .join("");
}

function findBookmark(
  engine: DocumentEngineCoordinator,
  id: string,
): { start: number; end: number } | undefined {
  const entry = engine.getState().annotations.find((a) => a.kind === "bookmark" && a.id === id);
  return entry ? { start: entry.start, end: entry.end } : undefined;
}

function makeEngineFromDsl(
  blocks: Parameters<typeof buildTaggedDoc>[0],
  docAttrs?: Parameters<typeof buildTaggedDoc>[1],
  initialSelectionOverride?: SelectionCandidate,
): DocumentEngineCoordinator {
  const built = buildTaggedDoc(blocks, docAttrs);
  const engine = new DocumentEngineCoordinator(built.doc, built.annotations);
  if (initialSelectionOverride) {
    engine.setSelection(initialSelectionOverride);
  } else {
    engine.setSelection(
      built.selection.kind === "cell"
        ? {
            kind: "cell",
            tablePos: built.selection.tablePos,
            anchorCellPos: built.selection.anchorCellPos,
            headCellPos: built.selection.headCellPos,
          }
        : built.selection.kind === "node"
          ? { kind: "node", pos: built.selection.from }
          : {
              kind: "text",
              anchor: built.selection.anchor,
              head: built.selection.head,
              affinity: built.selection.affinity,
              storedMarks: built.selection.storedMarks,
            },
    );
  }
  return engine;
}

describe("Top-15 Adversarial Litmus Suite", () => {
  describe("ADR-01 / Case #01: Flat Token Addressing, Law G1 & Selection Gate", () => {
    it("toggle_bold on collapsed caret stores mark without empty TextNode and applies on next insert_text", () => {
      const engine = makeEngineFromDsl([tp("Hello <a>world")]);

      const toggleRes = engine.dispatchCommand("toggle_bold");
      expect(toggleRes.status).toBe("selection_only");
      expect(engine.getState().selection.storedMarks).toContain("bold");
      expect(countEmptyTextLeaves(engine.getState().doc)).toBe(0);

      const insertRes = engine.dispatchCommand("insert_text", { text: "BIG " });
      expect(insertRes.status).toBe("executed");
      expect(countEmptyTextLeaves(engine.getState().doc)).toBe(0);

      const p = engine.getState().doc.children[0] as ParagraphNode;
      const inserted = p.children.find(
        (c): c is TextNode => c.kind === "text" && c.text === "BIG ",
      );
      expect(inserted).toBeDefined();
      expect(inserted?.marks).toContain("bold");
    });

    it("snaps boundary pos 0 to canonical inline pos 1", () => {
      const built = buildTaggedDoc([tp("Hello")]);
      const sel = commitSelectionWrite(built.doc, { kind: "text", anchor: 0, head: 0 }, "init");
      expect(sel.kind).toBe("text");
      expect(sel.anchor).toBe(1);
      expect(sel.head).toBe(1);
    });

    it("promotes single inline_image range to NodeSelection while mixed text+image stays TextSelection", () => {
      const built = buildTaggedDoc([tp(["A", tatom("inline_image", { refId: "img1" }), "B"])]);
      // Paragraph starts at 0, "A" is at pos 1, inline_image is at [2, 3], "B" is at pos 3
      const soleImage = commitSelectionWrite(
        built.doc,
        { kind: "text", anchor: 2, head: 3 },
        "pointer_hit",
      );
      expect(soleImage.kind).toBe("node");
      if (soleImage.kind === "node") {
        expect(soleImage.nodeKind).toBe("inline_image");
        expect(soleImage.from).toBe(2);
        expect(soleImage.to).toBe(3);
      }

      const mixed = commitSelectionWrite(
        built.doc,
        { kind: "text", anchor: 1, head: 3 },
        "pointer_hit",
      );
      expect(mixed.kind).toBe("text");
    });
  });

  describe("ADR-04 / Case #04: Bookmark/Comment Settlement, 4-Step Cell Clear, 0-Row Table & UTF-8/16", () => {
    it("removes empty point bookmark at doc start (pos 1) on delete, retains interior point bookmark", () => {
      // Case A: docStart empty point bookmark at pos === 1
      const engineDocStart = makeEngineFromDsl([tp("<bm:docStart/><a>A<b>BC")]);
      expect(findBookmark(engineDocStart, "docStart")).toEqual({ start: 1, end: 1 });
      const resA = engineDocStart.dispatchCommand("delete_forward");
      expect(resA.status).toBe("executed");
      expect(findBookmark(engineDocStart, "docStart")).toBeUndefined();

      // Case B: paragraph 2 start empty point bookmark retained when adjacent text is deleted
      const engineMidPara = makeEngineFromDsl([tp("First"), tp("<bm:midPara/><a>X<b>Y")]);
      const midBefore = findBookmark(engineMidPara, "midPara");
      expect(midBefore).toBeDefined();
      expect(midBefore!.start).toBeGreaterThan(1);

      const resB = engineMidPara.dispatchCommand("delete_forward");
      expect(resB.status).toBe("executed");
      expect(findBookmark(engineMidPara, "midPara")).toEqual(midBefore);
    });

    it("typing at empty bookmark inserts after; typing at non-empty start expands, at end does not", () => {
      // Empty bookmark [p, p]: typing inserts AFTER the bookmark
      const emptyBm = makeEngineFromDsl([tp("ab<a><bm:pt/>cd")]);
      const ptBefore = findBookmark(emptyBm, "pt")!;
      expect(emptyBm.dispatchCommand("insert_text", { text: "XX" }).status).toBe("executed");
      expect(findBookmark(emptyBm, "pt")).toEqual(ptBefore);

      // Non-empty bookmark [s, e]: typing at start expands [s, e + len]
      const nonEmptyStart = makeEngineFromDsl([tp("ab<a><bm:rng>cd</bm:rng>ef")]);
      const startBefore = findBookmark(nonEmptyStart, "rng")!;
      expect(nonEmptyStart.dispatchCommand("insert_text", { text: "123" }).status).toBe("executed");
      expect(findBookmark(nonEmptyStart, "rng")).toEqual({
        start: startBefore.start,
        end: startBefore.end + 3,
      });

      // Non-empty bookmark [s, e]: typing at end does NOT expand [s, e]
      const nonEmptyEnd = makeEngineFromDsl([tp("ab<bm:rng>cd</bm:rng><a>ef")]);
      const endBefore = findBookmark(nonEmptyEnd, "rng")!;
      expect(nonEmptyEnd.dispatchCommand("insert_text", { text: "ZZ" }).status).toBe("executed");
      expect(findBookmark(nonEmptyEnd, "rng")).toEqual(endBefore);
    });

    it("comment survives partial text deletion while comment_ref survives, retires when comment_ref is deleted", () => {
      // Built doc: p starts at 0 -> pos 1: "A", pos 2: "B", pos 3: "C", pos 4: comment_ref(c1), pos 5: "D"
      const built = buildTaggedDoc([
        tp(["<cm:c1>ABC", tatom("comment_ref", { commentId: "c1" }), "D</cm:c1>"]),
      ]);
      const engine = makeEngineFromDsl([
        tp(["<cm:c1>ABC", tatom("comment_ref", { commentId: "c1" }), "D</cm:c1>"]),
      ]);
      expect(built.annotations.some((a) => a.id === "c1" && a.kind === "comment")).toBe(true);

      // Delete "A" (pos 1..2): comment_ref survives -> comment survives
      engine.setSelection({ kind: "text", anchor: 1, head: 2 });
      expect(engine.dispatchCommand("delete_forward").status).toBe("executed");
      expect(engine.getState().annotations.some((a) => a.id === "c1")).toBe(true);

      // Now comment_ref shifted from 4 to 3..4; delete it -> comment retired
      engine.setSelection({ kind: "text", anchor: 3, head: 4 });
      expect(engine.dispatchCommand("delete_forward").status).toBe("executed");
      expect(engine.getState().annotations.some((a) => a.id === "c1")).toBe(false);
    });

    it("cross-cell selection promotes to CellSelection, clears via 4-step plan with cross-cell bookmark intact, and undo restores all", () => {
      const built = buildTaggedDoc([ttable(trow([tcell(tp("A1")), tcell(tp("B1"))]))]);
      // table@0, row@1, cell0@2, p@3, "A1"@4..6, </p>@6, </cell0>@7, cell1@8, p@9, "B1"@10..12
      const engine = new DocumentEngineCoordinator(built.doc, [
        {
          id: "cross",
          kind: "bookmark",
          start: 4,
          end: 11,
          startAssoc: -1,
          endAssoc: -1,
        },
      ]);

      engine.setSelection({ kind: "text", anchor: 4, head: 11 });
      expect(engine.getState().selection.kind).toBe("cell");

      const clearRes = engine.dispatchCommand("clear_table_cells");
      expect(clearRes.status).toBe("executed");
      expect(
        validateDocumentInvariants(engine.getState().doc, engine.getState().annotations),
      ).toEqual([]);

      // Bookmark endpoint survives and stays strictly valid inside the doc
      const bmAfter = findBookmark(engine, "cross");
      expect(bmAfter).toBeDefined();
      expect(bmAfter!.start).toBeLessThanOrEqual(bmAfter!.end);

      // Undo restores both cell texts and original bookmark bounds
      expect(engine.undo()).toBe(true);
      const table = engine.getState().doc.children[0];
      expect(table?.kind).toBe("table");
      if (table?.kind === "table") {
        const c0 = table.children[0]!.children[0]!.children[0] as ParagraphNode;
        const c1 = table.children[0]!.children[1]!.children[0] as ParagraphNode;
        expect(paragraphText(c0)).toBe("A1");
        expect(paragraphText(c1)).toBe("B1");
      }
      expect(findBookmark(engine, "cross")).toEqual({ start: 4, end: 11 });
    });

    it("deleting the only row of a 1-row table triggers Stage 2 post-fixer to remove the 0-row table", () => {
      const engine = makeEngineFromDsl([
        tp("Before"),
        ttable(trow([tcell(tp("<a>OnlyCell"))])),
        tp("After"),
      ]);
      const res = engine.dispatchCommand("delete_table_row");
      expect(res.status).toBe("executed");
      expect(engine.getState().doc.children.some((b) => b.kind === "table")).toBe(false);
      expect(
        validateDocumentInvariants(engine.getState().doc, engine.getState().annotations),
      ).toEqual([]);
    });

    it("converts UTF-8 byte offsets to UTF-16 accurately including CJK and astral emoji, rejecting split bytes", () => {
      expect(utf16OffsetFromUtf8Bytes("前文ABC", asUtf8ByteOffset(6))).toBe(2);
      // "😀" is 4 UTF-8 bytes and 2 UTF-16 code units
      expect(utf16OffsetFromUtf8Bytes("😀A", asUtf8ByteOffset(4))).toBe(2);
      expect(utf16OffsetFromUtf8Bytes("😀A", asUtf8ByteOffset(5))).toBe(3);
      expect(() => utf16OffsetFromUtf8Bytes("前文ABC", asUtf8ByteOffset(4))).toThrow(RangeError);
    });
  });

  describe("ADR-05 & ADR-07 / Case #08: Native Forward Section Break, preserve-left & Hide Whitespace", () => {
    it("insert_section_break preserves left paragraph id, inserts explicit section_break, denies inside table, and removes break cleanly on backward delete", () => {
      const engine = makeEngineFromDsl([tp("Hello<a>World", {}, "p-left-orig")]);
      const origLeftId = engine.getState().doc.children[0]!.id;

      const splitRes = engine.dispatchCommand("insert_section_break", {
        sectionType: "nextPage",
      });
      expect(splitRes.status).toBe("executed");
      expect(engine.getState().doc.children.length).toBe(3);

      const leftPara = engine.getState().doc.children[0] as ParagraphNode;
      const sectionBreak = engine.getState().doc.children[1] as SectionBreakNode;
      const rightPara = engine.getState().doc.children[2] as ParagraphNode;
      expect(leftPara.id).toBe(origLeftId);
      expect(sectionBreak.kind).toBe("section_break");
      expect(sectionBreak.attrs.sectionProps.sectionType).toBe("nextPage");
      expect(rightPara.kind).toBe("paragraph");

      // Deleting the trailing paragraph content and backspacing across section_break merges cleanly back to 1 paragraph
      const rightOpen = 1 + paragraphText(leftPara).length + 1 + 1; // leftPara + section_break (1 token)
      const rightEnd = rightOpen + 1 + paragraphText(rightPara).length;
      engine.setSelection({ kind: "text", anchor: rightEnd, head: rightEnd });
      for (let i = 0; i < paragraphText(rightPara).length + 1; i += 1) {
        engine.dispatchCommand("delete_backward");
      }
      expect(engine.getState().doc.children.length).toBe(1);
      expect(engine.getState().doc.attrs.sectionProps.sectionType).toBe("nextPage");

      // Inside table cell: SECTION_BREAK_INSIDE_TABLE_FORBIDDEN
      const tableEngine = makeEngineFromDsl([ttable(trow([tcell(tp("<a>InCell"))]))]);
      const denied = tableEngine.dispatchCommand("insert_section_break");
      expect(denied.status).toBe("denied");
      if (denied.status === "denied") {
        expect(denied.denialCode).toBe("SECTION_BREAK_INSIDE_TABLE_FORBIDDEN");
      }
    });

    it("explicit section_break takes 0 list increment, 0 LineBox, starts new section page, and keeps L8 PageBox === across whitespace crop", () => {
      const customSec = { ...DEFAULT_SECTION_PROPS, sectionType: "nextPage" as const };
      const engine = makeEngineFromDsl([
        tp("Item one", { listNumId: 2 }),
        tsec(customSec, "sb-explicit-1"),
        tp("Item two", { listNumId: 2 }),
      ]);

      const sectionBreak = engine.getState().doc.children[1] as SectionBreakNode;
      expect(sectionBreak.kind).toBe("section_break");

      const layout = engine.getLayout();
      const allLines = layout.pages.flatMap((p) => p.lines);
      const listMarkers = allLines
        .map((l) => l.listMarkerText)
        .filter((m): m is string => m !== undefined);
      expect(listMarkers).toEqual(["1.", "2."]);
      expect(allLines.some((l) => l.blockId === sectionBreak.id)).toBe(false);
      expect(layout.pages.map((p) => p.sectionIndex)).toEqual([0, 1]);

      // Hide page whitespace shrinks non-final page while keeping final page full body height & L8 PageBox ===
      const pagesBefore = [...layout.pages];
      const shownPlacements = engine.setHidePageWhitespace(false);
      const hiddenPlacements = engine.setHidePageWhitespace(true);

      expect(hiddenPlacements.placements.length).toBeGreaterThanOrEqual(2);
      expect(hiddenPlacements.placements[0]!.canonicalVisibleBounds.visibleHeight).toBeLessThan(
        shownPlacements.placements[0]!.canonicalVisibleBounds.visibleHeight,
      );
      const finalIdx = hiddenPlacements.placements.length - 1;
      const finalPage = hiddenPlacements.placements[finalIdx]!;
      expect(finalPage.canonicalVisibleBounds.visibleHeight).toBe(
        finalPage.page.pageHeight - finalPage.page.marginTop - finalPage.page.marginBottom,
      );
      for (let i = 0; i < pagesBefore.length; i += 1) {
        expect(engine.getLayout().pages[i]).toBe(pagesBefore[i]);
      }
    });
  });

  describe("ADR-06 / Case #09: Dynamic {PAGE} Bounding-Box Hit-Testing & 2-Step Removal", () => {
    it("clicking inside {PAGE} snaps to posFrom, clicking whitespace to the right lands at posTo; Backspace uses 2-step removal", () => {
      const engine = makeEngineFromDsl([tp(["Page ", tatom("page_number")])]);
      const layout = engine.getLayout();
      const line = layout.pages[0]!.lines[0]!;
      const pageFrag = line.fragments.find((f) => f.isDynamicField);
      expect(pageFrag).toBeDefined();

      const insideX = pageFrag!.x + pageFrag!.width / 2;
      const insideY = pageFrag!.y + pageFrag!.height / 2;
      const hitInside = engine.clickScreenPoint(
        engine.getPlacements().placements[0]!.displayOffsetY + insideX,
        engine.getPlacements().placements[0]!.displayOffsetY + insideY,
      );
      // Compute screenX accurately honoring horizontal padding & centering
      const pl = engine.getPlacements();
      const pageLeft = 24 + (pl.totalCanvasWidth - 48 - pl.placements[0]!.page.pageWidth) / 2;
      const insideScreen = engine.clickScreenPoint(
        pageLeft + insideX,
        pl.placements[0]!.displayOffsetY + insideY,
      );
      expect(insideScreen.hitDynamicField).toBe(true);
      expect(insideScreen.pos).toBe(pageFrag!.posFrom);
      void hitInside;

      const rightScreen = engine.clickScreenPoint(
        pageLeft + pageFrag!.x + pageFrag!.width + 30,
        pl.placements[0]!.displayOffsetY + insideY,
      );
      expect(rightScreen.pos).toBe(pageFrag!.posTo);

      // 2-step removal: first Backspace selects field without deleting; second deletes it
      const step1 = engine.dispatchCommand("delete_backward");
      expect(step1.status).toBe("selection_only");
      expect(engine.getState().selection.from).toBe(pageFrag!.posFrom);
      expect(engine.getState().selection.to).toBe(pageFrag!.posTo);

      const step2 = engine.dispatchCommand("delete_backward");
      expect(step2.status).toBe("executed");
      const paraAfter = engine.getState().doc.children[0] as ParagraphNode;
      expect(paraAfter.children.some((c) => c.kind === "page_number")).toBe(false);
    });
  });

  describe("ADR-08 / Case #11: Incremental Layout PageBox === Early-Exit & Float Warm-Start", () => {
    it("editing page 1 without overflowing reuses page 2+ PageBox by === and warm-starts distant floating obstacles", () => {
      const blocks = [
        tp("Header line on page 1", {
          floatingObstacles: [{ id: "float-p1", width: 80, height: 40, offsetY: 0 }],
        }),
        ...Array.from({ length: 34 }, (_, i) => tp(`Body line number ${i + 1} on the document`)),
        tp("Anchor on page 2 with floating obstacle", {
          floatingObstacles: [{ id: "float-p2", width: 80, height: 40, offsetY: 0 }],
        }),
      ];
      const engine = makeEngineFromDsl(blocks);
      const layoutBefore = engine.getLayout();
      expect(layoutBefore.pages.length).toBeGreaterThanOrEqual(2);

      // Edit 1 char at start of page 1 (no overflow)
      engine.setSelection({ kind: "text", anchor: 1, head: 1 });
      const res = engine.dispatchCommand("insert_text", { text: "!" });
      expect(res.status).toBe("executed");

      const layoutAfter = engine.getLayout();
      expect(layoutAfter.pages.length).toBe(layoutBefore.pages.length);
      expect(layoutAfter.pages[1]).toBe(layoutBefore.pages[1]);
      expect(layoutAfter.diagnostics.reusedPagesCount).toBeGreaterThanOrEqual(1);
      expect(layoutAfter.diagnostics.reusedFloatingObstacles).toBeGreaterThanOrEqual(1);
    });
  });

  describe("ADR-09 / Case #05: 5-Stage Inbound Clipboard Staging Ledger", () => {
    const validSvg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const fakePng = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]);
    const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    it("rejects paste on read-only doc at Stage 1", () => {
      const engine = makeEngineFromDsl([tp("Locked")], { readOnly: true });
      const out = engine.paste({ plainText: "Hello" });
      expect(out.status).toBe("rejected");
      if (out.status === "rejected") {
        expect(out.denialCode).toBe("READ_ONLY_DOCUMENT");
      }
    });

    it("falls back corrupt privateJson -> html -> plainText", () => {
      const engine = makeEngineFromDsl([tp("Start ")]);
      const htmlOut = engine.paste({
        privateJson: "{broken-json",
        html: "<p>From HTML</p>",
        htmlParser: parseHtmlClipboardFragment,
        plainText: "From Plain",
      });
      expect(htmlOut.status).toBe("committed");
      if (htmlOut.status === "committed") {
        expect(htmlOut.usedCarrier).toBe("html_fallback");
        expect(htmlOut.degradations.length).toBeGreaterThan(0);
      }

      const plainOut = engine.paste({
        privateJson: JSON.stringify({ schemaVersion: 99, paragraphs: [] }),
        plainText: "Plain only",
      });
      expect(plainOut.status).toBe("committed");
      if (plainOut.status === "committed") {
        expect(plainOut.usedCarrier).toBe("plain_text_fallback");
      }
    });

    it("handles bad magic bytes, >20MB cap, SVG PNG fallback receipt, and duplicate bookmark ID remapping", () => {
      const engine = makeEngineFromDsl([tp("Doc <bm:dup1>keep</bm:dup1><a>")]);

      // Overwriting existing image with fake PNG rejects & preserves doc
      const rejectOverwrite = engine.paste({
        privateJson: JSON.stringify({
          schemaVersion: 1,
          paragraphs: [""],
          imageRefs: ["fake"],
        }),
        resources: [{ localRefId: "fake", bytes: fakePng, claimedFileName: "bad.png" }],
        isOverwritingExistingImage: true,
      });
      expect(rejectOverwrite.status).toBe("rejected");
      if (rejectOverwrite.status === "rejected") {
        expect(rejectOverwrite.denialCode).toBe("RESOURCE_MAGIC_MIME_UNSUPPORTED");
      }

      // Inserting new image with fake PNG commits placeholder_failed
      const placeholderInsert = engine.paste({
        privateJson: JSON.stringify({
          schemaVersion: 1,
          paragraphs: ["with bad img"],
          imageRefs: ["fake2"],
        }),
        resources: [{ localRefId: "fake2", bytes: fakePng, claimedFileName: "bad.png" }],
        isOverwritingExistingImage: false,
      });
      expect(placeholderInsert.status).toBe("committed");
      if (placeholderInsert.status === "committed") {
        expect(placeholderInsert.ledger.get("fake2")?.status).toBe("placeholder_failed");
      }

      // >20MB asset triggers RESOURCE_TOO_LARGE_20MB
      const huge = new Uint8Array(20 * 1024 * 1024 + 1);
      huge.set(validPng, 0);
      const tooBig = engine.paste({
        privateJson: JSON.stringify({
          schemaVersion: 1,
          paragraphs: [""],
          imageRefs: ["huge"],
        }),
        resources: [{ localRefId: "huge", bytes: huge }],
        isOverwritingExistingImage: true,
      });
      expect(tooBig.status).toBe("rejected");
      if (tooBig.status === "rejected") {
        expect(tooBig.denialCode).toBe("RESOURCE_TOO_LARGE_20MB");
      }

      // SVG asset records hasPngFallbackReceipt: true & duplicate bookmark ID remaps cleanly
      const svgAndBm = engine.paste({
        privateJson: JSON.stringify({
          schemaVersion: 1,
          paragraphs: ["svg"],
          imageRefs: ["s1"],
          bookmarks: [{ id: "dup1", relOffset: 0 }],
        }),
        resources: [{ localRefId: "s1", bytes: validSvg }],
      });
      expect(svgAndBm.status).toBe("committed");
      if (svgAndBm.status === "committed") {
        expect(svgAndBm.ledger.get("s1")?.format).toBe("svg");
        expect(svgAndBm.ledger.get("s1")?.hasPngFallbackReceipt).toBe(true);
        const remapped = svgAndBm.remappedBookmarkIds.dup1;
        expect(remapped).toBeDefined();
        expect(remapped).not.toBe("dup1");
      }
    });
  });

  describe("ADR-11 / Case #15: Format Painter Statechart & Focus Owner Epoch", () => {
    it("verifies single vs continuous Format Painter modes and clean terminal outcomes", () => {
      expect(stepFormatPainterStatechart("single", "escape_key")).toEqual({
        nextMode: "inactive",
        applyFormatting: false,
        outcomeStatus: "ok",
      });
      expect(stepFormatPainterStatechart("continuous", "escape_key")).toEqual({
        nextMode: "inactive",
        applyFormatting: false,
        outcomeStatus: "ok",
      });
      expect(
        stepFormatPainterStatechart("single", "lost_pointer_capture_buttons_released"),
      ).toEqual({
        nextMode: "inactive",
        applyFormatting: false,
        outcomeStatus: "ok",
      });
      expect(
        stepFormatPainterStatechart("continuous", "lost_pointer_capture_buttons_released"),
      ).toEqual({
        nextMode: "continuous",
        applyFormatting: false,
        outcomeStatus: "ok",
      });
    });

    it("FocusOwnerStatechart ignores stale handBack(oldEpoch)", () => {
      const focus = new FocusOwnerStatechart();
      const oldEpoch = focus.holdSurface("dialog-1", "open");
      const newEpoch = focus.holdSurface("dialog-2", "nested-open");

      const staleAttempt = focus.handBack(oldEpoch, "stale-timer");
      expect(staleAttempt.owner).toBe("overlay:dialog-2");
      expect(staleAttempt.epoch).toBe(newEpoch);

      const validAttempt = focus.handBack(newEpoch, "escape");
      expect(validAttempt.owner).toBe("document_surface");
    });
  });
});
