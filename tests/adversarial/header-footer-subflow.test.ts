import { describe, expect, it } from "vitest";
import {
  type BlockNode,
  createAtom,
  createDocument,
  createParagraph,
  createSectionBreak,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  DEFAULT_SECTION_PROPS,
  extractPlainText,
  type SectionProps,
} from "../../src/l0-model/index.ts";
import { HeaderFooterSubflowSessionManager } from "../../src/l1-input/subflow-session.ts";
import { FocusOwnerStatechart } from "../../src/l2-selection/focus-owner.ts";
import {
  computePageOffsetInSection,
  detectMarginBandDoubleClick,
  extractSectionPropsList,
  type HeaderFooterCatalog,
  hitTestHeaderFooterPoint,
  layoutPageHeaderFooterBands,
  resolveEffectiveSubflow,
} from "../../src/l8-layout/header-footer.ts";
import { layoutDocument } from "../../src/l8-layout/index.ts";

function makeSectionProps(overrides: Partial<SectionProps> = {}): SectionProps {
  return {
    ...DEFAULT_SECTION_PROPS,
    pageHeight: 260,
    marginTop: 56,
    marginBottom: 56,
    ...overrides,
  };
}

function makeThreeSectionBodyDoc(readOnly = false) {
  const sec0Props = makeSectionProps({
    headerText: "Sec0 Fallback Header",
    footerText: "Sec0 Fallback Footer",
  });
  const sec1Props = makeSectionProps({
    headerText: "Sec1 Fallback Header",
    footerText: "Sec1 Fallback Footer",
  });
  const sec2Props = makeSectionProps({
    pageNumberStart: 1,
    headerText: "Sec2 Fallback Header",
    footerText: "Sec2 Fallback Footer",
  });

  // Section 0: 3 pages (page 0 -> display 1 [first], page 1 -> display 2 [even], page 2 -> display 3 [default])
  const blocks: BlockNode[] = [
    createParagraph([createText("Section 0 Page 1")]),
    createParagraph([], { isPageBreakOnly: true }),
    createParagraph([createText("Section 0 Page 2")]),
    createParagraph([], { isPageBreakOnly: true }),
    createParagraph([createText("Section 0 Page 3")]),
    createSectionBreak(sec1Props),
    // Section 1: 2 pages (page 3 -> display 4 [even], page 4 -> display 5 [default])
    createParagraph([createText("Section 1 Page 1")]),
    createParagraph([], { isPageBreakOnly: true }),
    createParagraph([createText("Section 1 Page 2")]),
    createSectionBreak(sec2Props),
    // Section 2: 2 pages with pageNumberStart: 1 (page 5 -> display 1 [default], page 6 -> display 2 [even])
    createParagraph([createText("Section 2 Page 1")]),
    createParagraph([], { isPageBreakOnly: true }),
    createParagraph([createText("Section 2 Page 2")]),
  ];

  return createDocument(blocks, { sectionProps: sec0Props, readOnly });
}

describe("Header/Footer Subflows: Inheritance, Margin-Band Layout & Interactive Session", () => {
  it("resolves 3-section differentFirstPage + oddAndEvenPages + pageNumberStart reset & multi-hop linkToPrevious (with rogue sec0 guard)", () => {
    const bodyDoc = makeThreeSectionBodyDoc();
    const layout = layoutDocument(bodyDoc);
    expect(layout.pages.length).toBe(7);

    // Verify display page numbers reset to 1 on section 2
    expect(layout.pages.map((p) => p.displayPageNumber)).toEqual([1, 2, 3, 4, 5, 1, 2]);
    expect(layout.pages.map((p) => p.sectionIndex)).toEqual([0, 0, 0, 1, 1, 2, 2]);

    const headerFirstDoc = createDocument([createParagraph([createText("Cover Header")])]);
    const headerEvenDoc = createDocument([
      createParagraph([
        createText("Even Page "),
        createAtom("page_number"),
        createText(" / "),
        createAtom("num_pages"),
      ]),
    ]);
    const headerDefaultDoc = createDocument([
      createParagraph([
        createText("Default Header "),
        createAtom("page_number"),
        createText(" of "),
        createAtom("num_pages"),
      ]),
    ]);
    const footerDefaultDoc = createDocument([
      createParagraph([createText("Footer P"), createAtom("page_number")]),
    ]);

    const catalog: HeaderFooterCatalog = {
      oddAndEvenPages: true,
      sections: [
        {
          differentFirstPage: true,
          // Rogue sec0 linkToPrevious: true must NEVER underflow or crash!
          linkToPrevious: {
            "header:default": true,
            "header:first": true,
            "header:even": true,
            "footer:default": true,
          },
          slots: {
            "header:first": headerFirstDoc,
            "header:even": headerEvenDoc,
            "header:default": headerDefaultDoc,
            "footer:default": footerDefaultDoc,
          },
        },
        {
          // Sec 1 links all slots to Sec 0
          linkToPrevious: {
            "header:default": true,
            "header:even": true,
            "footer:default": true,
          },
        },
        {
          // Sec 2 links all slots to Sec 1 -> multi-hop walk sec2 -> sec1 -> sec0!
          linkToPrevious: {
            "header:default": true,
            "header:even": true,
            "footer:default": true,
          },
        },
      ],
    };

    const sectionPropsList = extractSectionPropsList(bodyDoc);

    // Page 0: sec0, offset 0, display 1 -> header:first (owner 0, not inherited)
    const p0Header = resolveEffectiveSubflow(
      catalog,
      sectionPropsList,
      layout.pages[0]!.sectionIndex,
      computePageOffsetInSection(layout.pages, 0),
      layout.pages[0]!.displayPageNumber,
      "header",
    );
    expect(p0Header.variant).toBe("first");
    expect(p0Header.ownerSectionIndex).toBe(0);
    expect(p0Header.inherited).toBe(false);

    // Page 1: sec0, offset 1, display 2 -> header:even (owner 0, not inherited)
    const p1Header = resolveEffectiveSubflow(
      catalog,
      sectionPropsList,
      layout.pages[1]!.sectionIndex,
      computePageOffsetInSection(layout.pages, 1),
      layout.pages[1]!.displayPageNumber,
      "header",
    );
    expect(p1Header.variant).toBe("even");
    expect(p1Header.ownerSectionIndex).toBe(0);

    // Page 5: sec2, offset 0, display 1 (reset!) -> header:default inherited from sec0 (multi-hop sec2->sec1->sec0)
    const p5Header = resolveEffectiveSubflow(
      catalog,
      sectionPropsList,
      layout.pages[5]!.sectionIndex,
      computePageOffsetInSection(layout.pages, 5),
      layout.pages[5]!.displayPageNumber,
      "header",
    );
    expect(p5Header.variant).toBe("default");
    expect(p5Header.ownerSectionIndex).toBe(0);
    expect(p5Header.inherited).toBe(true);

    // Page 6: sec2, offset 1, display 2 -> header:even inherited from sec0
    const p6Header = resolveEffectiveSubflow(
      catalog,
      sectionPropsList,
      layout.pages[6]!.sectionIndex,
      computePageOffsetInSection(layout.pages, 6),
      layout.pages[6]!.displayPageNumber,
      "header",
    );
    expect(p6Header.variant).toBe("even");
    expect(p6Header.ownerSectionIndex).toBe(0);
    expect(p6Header.inherited).toBe(true);

    // Verify {PAGE} and {NUMPAGES} dynamic field substitution per page
    const p5Footer = resolveEffectiveSubflow(
      catalog,
      sectionPropsList,
      layout.pages[5]!.sectionIndex,
      computePageOffsetInSection(layout.pages, 5),
      layout.pages[5]!.displayPageNumber,
      "footer",
    );
    const p5Bands = layoutPageHeaderFooterBands(
      layout.pages[5]!,
      p5Header,
      p5Footer,
      layout.pages.length,
    );
    expect(p5Bands.header.renderedText).toBe("Default Header 1 of 7");
    expect(p5Bands.footer.renderedText).toBe("Footer P1");
    expect(p5Bands.header.y).toBe(16);
    expect(p5Bands.header.y + p5Bands.header.height).toBe(layout.pages[5]!.marginTop);
    expect(p5Bands.footer.y).toBe(layout.pages[5]!.pageHeight - layout.pages[5]!.marginBottom);
    expect(p5Bands.footer.y + p5Bands.footer.height).toBe(layout.pages[5]!.pageHeight - 16);

    const p6Bands = layoutPageHeaderFooterBands(
      layout.pages[6]!,
      p6Header,
      p5Footer,
      layout.pages.length,
    );
    expect(p6Bands.header.renderedText).toBe("Even Page 2 / 7");
  });

  it("synthesizes deterministic fallback at section 0 without mutating catalog", () => {
    const bodyDoc = makeThreeSectionBodyDoc();
    const sectionPropsList = extractSectionPropsList(bodyDoc);
    const catalog: HeaderFooterCatalog = Object.freeze({
      oddAndEvenPages: false,
      sections: [Object.freeze({ linkToPrevious: { "header:default": true } })],
    });

    const resolved = resolveEffectiveSubflow(catalog, sectionPropsList, 2, 0, 1, "header");
    expect(resolved.ownerSectionIndex).toBe(0);
    expect(resolved.synthesizedFallback).toBe(true);
    // E-1: linked section 2 inherits owner section 0's fallback headerText, NOT section 2's!
    expect(extractPlainText(resolved.subflowDoc)).toBe("Sec0 Fallback Header");
    expect(catalog.sections[0]?.slots).toBeUndefined();
  });

  it("[E-1] no-op open/close on fallback-synthesized subflow does NOT clobber catalog.sections[0].slots", () => {
    const bodyDoc = makeThreeSectionBodyDoc();
    const mgr = new HeaderFooterSubflowSessionManager(bodyDoc, {
      sections: [
        {},
        { linkToPrevious: { "header:default": true } },
        { linkToPrevious: { "header:default": true } },
      ],
    });

    // Open section 2 fallback header (inherits sec 0's "Sec0 Fallback Header"), make ZERO edits, and close
    mgr.openSubflowSession(5, "header");
    expect(mgr.layoutPageBands(5).header.renderedText).toBe("Sec0 Fallback Header");
    const closeRes = mgr.closeSubflowSession("double_click_body");
    expect(closeRes.closed).toBe(true);
    expect(closeRes.committedOwnerSectionIndex).toBeNull();
    expect(mgr.getCatalog().sections[0]?.slots).toBeUndefined();
  });

  it("[E-2] setLinkToPrevious on intermediate sec1 re-anchors active sec2 session & FocusOwnerStatechart; external modal blocks openSubflowSession", () => {
    const bodyDoc = makeThreeSectionBodyDoc();
    const focusOwner = new FocusOwnerStatechart();
    const mgr = new HeaderFooterSubflowSessionManager(
      bodyDoc,
      {
        sections: [
          {
            slots: { "header:default": createDocument([createParagraph([createText("Sec0 H")])]) },
          },
          { linkToPrevious: { "header:default": true } },
          { linkToPrevious: { "header:default": true } },
        ],
      },
      focusOwner,
    );

    // Open header on Section 2 (page 5) -> initially owned by Section 0
    mgr.openSubflowSession(5, "header");
    expect(mgr.getActiveSession()!.ownerSectionIndex).toBe(0);
    expect(focusOwner.getSnapshot().owner).toBe("overlay:subflow:header:sec0:default");

    // Detach intermediate Section 1 -> Section 2 (linked to Sec 1) must re-anchor owner 0 -> 1 & refresh FocusOwner!
    mgr.setLinkToPrevious(1, "header:default", false);
    expect(mgr.getActiveSession()!.ownerSectionIndex).toBe(1);
    expect(mgr.getActiveSession()!.surfaceId).toBe("subflow:header:sec1:default");
    expect(focusOwner.getSnapshot().owner).toBe("overlay:subflow:header:sec1:default");
    expect(focusOwner.getSnapshot().epoch).toBe(mgr.getActiveSession()!.focusEpoch);

    // Re-link Section 1 -> Section 2 re-anchors back to owner 0 & refreshes FocusOwner!
    mgr.setLinkToPrevious(1, "header:default", true);
    expect(mgr.getActiveSession()!.ownerSectionIndex).toBe(0);
    expect(focusOwner.getSnapshot().owner).toBe("overlay:subflow:header:sec0:default");
    expect(focusOwner.getSnapshot().epoch).toBe(mgr.getActiveSession()!.focusEpoch);

    mgr.closeSubflowSession("double_click_body");
    expect(focusOwner.getSnapshot().owner).toBe("document_surface");

    // External modal holds focus -> openSubflowSession MUST NOT steal focus!
    const modalEpoch = focusOwner.holdSurface("modal:settings", "open_settings");
    const stealAttempt = mgr.openSubflowSession(0, "header");
    expect(stealAttempt).toMatchObject({ opened: false, reason: "focus_held_by_external_overlay" });
    expect(mgr.getActiveSession()).toBeNull();
    expect(focusOwner.getSnapshot().owner).toBe("overlay:modal:settings");
    expect(focusOwner.getSnapshot().epoch).toBe(modalEpoch);
  });

  it("[E-3] rejects set_section_orientation in subflow and propagates host trackRevisions to block delete_table_row", () => {
    const bodyDoc = makeThreeSectionBodyDoc(false);
    const headerTableDoc = createDocument([
      createTable([
        createTableRow([createTableCell([createParagraph([createText("Left")])])]),
        createTableRow([createTableCell([createParagraph([createText("Row2")])])]),
      ]),
    ]);
    const mgr = new HeaderFooterSubflowSessionManager(bodyDoc, {
      sections: [{ slots: { "header:default": headerTableDoc } }],
    });

    mgr.openSubflowSession(0, "header");

    // set_section_orientation must be rejected Fail-Closed inside header/footer subflow
    const orientRes = mgr.dispatchSubflowCommand("set_section_orientation");
    expect(orientRes.status).toBe("denied");
    if (orientRes.status === "denied") {
      expect(orientRes.denialCode).toBe("SECTION_ORIENTATION_IN_SUBFLOW_FORBIDDEN");
    }

    // Turn ON host trackRevisions -> delete_table_row inside header table must be denied with REVISION_STRUCTURAL_UNSUPPORTED
    const trackedHostDoc = {
      ...bodyDoc,
      attrs: { ...bodyDoc.attrs, trackRevisions: true },
    };
    mgr.setHostDocument(trackedHostDoc);
    // Caret inside first cell's paragraph (doc -> table(0) -> row(1) -> cell(2) -> para(3) -> content starts at 4)
    mgr.setSubflowSelection({ kind: "text", anchor: 4, head: 4 });
    const delRowRes = mgr.dispatchSubflowCommand("delete_table_row");
    expect(delRowRes.status).toBe("denied");
    if (delRowRes.status === "denied") {
      expect(delRowRes.denialCode).toBe("REVISION_STRUCTURAL_UNSUPPORTED");
    }
  });

  it("[E-4] lays out TableNode blocks inside header/footer margin bands with {PAGE}/{NUMPAGES} and ADR-06 hit-test", () => {
    const bodyDoc = makeThreeSectionBodyDoc();
    const tableHeaderDoc = createDocument([
      createTable([
        createTableRow([
          createTableCell([createParagraph([createText("Doc Title")])]),
          createTableCell([
            createParagraph([
              createText("P"),
              createAtom("page_number"),
              createText("/"),
              createAtom("num_pages"),
            ]),
          ]),
        ]),
      ]),
    ]);
    const mgr = new HeaderFooterSubflowSessionManager(bodyDoc, {
      sections: [{ slots: { "header:default": tableHeaderDoc } }],
    });

    const bands = mgr.layoutPageBands(5); // Section 2 page 1 -> displayPageNumber=1, totalPages=7
    expect(bands.header.lines.length).toBe(2);
    expect(bands.header.renderedText).toContain("Doc Title");
    expect(bands.header.renderedText).toContain("P1/7");

    // Verify ADR-06 dynamic field hit-testing inside the right-hand table cell
    const pageFieldFrag = bands.header.lines
      .flatMap((l) => l.fragments)
      .find((f) => f.kind === "page_number");
    expect(pageFieldFrag).toBeDefined();
    expect(pageFieldFrag!.text).toBe("1");

    const hitInside = hitTestHeaderFooterPoint(
      bands.header,
      pageFieldFrag!.x + pageFieldFrag!.width / 2,
      pageFieldFrag!.y + 6,
    );
    expect(hitInside.hitDynamicField).toBe(true);
    expect(hitInside.pos).toBe(pageFieldFrag!.posFrom);
  });

  it("editing linked section 2 updates owner section 0, whereas setLinkToPrevious(false) detaches & isolates edits", () => {
    const bodyDoc = makeThreeSectionBodyDoc();
    const initialCatalog: HeaderFooterCatalog = {
      oddAndEvenPages: false,
      sections: [
        {
          slots: {
            "header:default": createDocument([createParagraph([createText("Shared")])]),
          },
        },
        { linkToPrevious: { "header:default": true } },
        { linkToPrevious: { "header:default": true } },
      ],
    };

    const mgr = new HeaderFooterSubflowSessionManager(bodyDoc, initialCatalog);

    // 1. Open header on Section 2 (page index 5) while linked -> edits owner Section 0!
    const linkedOpen = mgr.openSubflowSession(5, "header");
    expect(linkedOpen.opened).toBe(true);
    if (!linkedOpen.opened) return;
    expect(linkedOpen.session.ownerSectionIndex).toBe(0);
    expect(linkedOpen.session.inherited).toBe(true);
    expect(mgr.getFocusOwner().getSnapshot().owner).toBe("overlay:subflow:header:sec0:default");

    mgr.setSubflowSelection({ kind: "text", anchor: 7, head: 7 });
    const editRes = mgr.dispatchSubflowCommand("insert_text", { text: " v2" });
    expect(editRes.status).toBe("executed");
    mgr.closeSubflowSession("double_click_body");

    // Both page 0 (sec 0) and page 5 (sec 2) now reflect "Shared v2"
    expect(mgr.layoutPageBands(0).header.renderedText).toBe("Shared v2");
    expect(mgr.layoutPageBands(5).header.renderedText).toBe("Shared v2");

    // 2. Detach Section 2 via setLinkToPrevious(2, "header:default", false)
    mgr.setLinkToPrevious(2, "header:default", false);
    // Current rendered text is preserved immediately after detach
    expect(mgr.layoutPageBands(5).header.renderedText).toBe("Shared v2");

    // 3. Edit Section 2 now -> owns section 2 and does NOT mutate Section 0!
    const detachedOpen = mgr.openSubflowSession(5, "header");
    expect(detachedOpen.opened).toBe(true);
    if (!detachedOpen.opened) return;
    expect(detachedOpen.session.ownerSectionIndex).toBe(2);
    expect(detachedOpen.session.inherited).toBe(false);
    expect(mgr.getFocusOwner().getSnapshot().owner).toBe("overlay:subflow:header:sec2:default");

    mgr.setSubflowSelection({ kind: "text", anchor: 10, head: 10 });
    expect(mgr.dispatchSubflowCommand("insert_text", { text: " (Sec2 Only)" }).status).toBe(
      "executed",
    );
    mgr.closeSubflowSession("double_click_body");

    expect(mgr.layoutPageBands(0).header.renderedText).toBe("Shared v2");
    expect(mgr.layoutPageBands(3).header.renderedText).toBe("Shared v2");
    expect(mgr.layoutPageBands(5).header.renderedText).toBe("Shared v2 (Sec2 Only)");
  });

  it("supports {PAGE}/{NUMPAGES} ADR-06 bbox hit-test, two-step Backspace, toggle_bold, and Undo/Redo inside header", () => {
    const bodyDoc = makeThreeSectionBodyDoc();
    const headerDoc = createDocument([
      createParagraph([createText("Pg "), createAtom("page_number")]),
    ]);
    const mgr = new HeaderFooterSubflowSessionManager(bodyDoc, {
      sections: [{ slots: { "header:default": headerDoc } }],
    });

    mgr.openSubflowSession(0, "header");
    const bands = mgr.layoutPageBands(0);
    const line = bands.header.lines[0]!;
    const fieldFrag = line.fragments.find((f) => f.isDynamicField)!;
    expect(fieldFrag).toBeDefined();
    expect(fieldFrag.text).toBe("1");

    // Clicking INSIDE {PAGE} bbox snaps strictly to posFrom (before field)
    const insideHit = hitTestHeaderFooterPoint(
      bands.header,
      fieldFrag.x + fieldFrag.width / 2,
      fieldFrag.y + 8,
    );
    expect(insideHit.hitDynamicField).toBe(true);
    expect(insideHit.pos).toBe(fieldFrag.posFrom);

    // Clicking in trailing whitespace to the RIGHT of {PAGE} lands at posTo (after field)
    const rightHit = mgr.clickSubflowPoint(fieldFrag.x + fieldFrag.width + 20, fieldFrag.y + 8)!;
    expect(rightHit.hitDynamicField).toBe(false);
    expect(rightHit.pos).toBe(fieldFrag.posTo);

    // Two-step Backspace: 1st press selects the dynamic field (selection_only), 2nd press deletes it!
    const firstBs = mgr.dispatchSubflowCommand("delete_backward");
    expect(firstBs.status).toBe("selection_only");
    expect(mgr.getActiveSession()!.state.selection.from).toBe(fieldFrag.posFrom);
    expect(mgr.getActiveSession()!.state.selection.to).toBe(fieldFrag.posTo);

    const secondBs = mgr.dispatchSubflowCommand("delete_backward");
    expect(secondBs.status).toBe("executed");
    expect(extractPlainText(mgr.getActiveSession()!.state.doc)).toBe("Pg ");

    // Undo restores {PAGE}, Redo removes it again
    expect(mgr.undoSubflow()).toBe(true);
    expect(extractPlainText(mgr.getActiveSession()!.state.doc)).toBe("Pg {PAGE}");
    expect(mgr.redoSubflow()).toBe(true);
    expect(extractPlainText(mgr.getActiveSession()!.state.doc)).toBe("Pg ");

    // Re-insert {PAGE} via insert_page_number and apply bold to "Pg"
    expect(mgr.dispatchSubflowCommand("insert_page_number").status).toBe("executed");
    expect(extractPlainText(mgr.getActiveSession()!.state.doc)).toBe("Pg {PAGE}");
    mgr.setSubflowSelection({ kind: "text", anchor: 1, head: 3 });
    expect(mgr.dispatchSubflowCommand("toggle_bold").status).toBe("executed");
    const firstPara = mgr.getActiveSession()!.state.doc.children[0]!;
    expect(firstPara.kind === "paragraph" && firstPara.children[0]?.marks.includes("bold")).toBe(
      true,
    );
  });

  it("Fail-Closed rejects insert_section_break and readOnly mutations inside subflow", () => {
    const bodyDoc = makeThreeSectionBodyDoc(false);
    const mgr = new HeaderFooterSubflowSessionManager(bodyDoc, {
      sections: [
        { slots: { "header:default": createDocument([createParagraph([createText("H")])]) } },
      ],
    });

    mgr.openSubflowSession(0, "header");
    const secBreakRes = mgr.dispatchSubflowCommand("insert_section_break");
    expect(secBreakRes.status).toBe("denied");
    if (secBreakRes.status === "denied") {
      expect(secBreakRes.denialCode).toBe("SECTION_BREAK_IN_SUBFLOW_FORBIDDEN");
    }

    // Switch host document to readOnly -> mutations & undo/redo rejected Fail-Closed
    const readOnlyDoc = makeThreeSectionBodyDoc(true);
    mgr.setHostDocument(readOnlyDoc);
    const roEdit = mgr.dispatchSubflowCommand("insert_text", { text: "Blocked" });
    expect(roEdit.status).toBe("denied");
    if (roEdit.status === "denied") {
      expect(roEdit.denialCode).toBe("READ_ONLY_DOCUMENT");
    }
    expect(mgr.undoSubflow()).toBe(false);
    expect(extractPlainText(mgr.getActiveSession()!.state.doc)).toBe("H");
  });

  it("enforces FocusOwnerStatechart stale-epoch handBack protection and double-click band detection", () => {
    const bodyDoc = makeThreeSectionBodyDoc();
    const focusOwner = new FocusOwnerStatechart();
    const mgr = new HeaderFooterSubflowSessionManager(bodyDoc, { sections: [{}] }, focusOwner);
    const page0 = mgr.getHostLayout().pages[0]!;

    expect(detectMarginBandDoubleClick(page0, 100, 20)).toBe("header");
    expect(detectMarginBandDoubleClick(page0, 100, page0.pageHeight - 20)).toBe("footer");
    expect(detectMarginBandDoubleClick(page0, 100, page0.marginTop + 20)).toBe("body");

    // Double-click header opens subflow and acquires focus epoch
    const enterHeader = mgr.handlePageDoubleClick(0, 100, 20);
    expect(enterHeader.target).toBe("header");
    const heldEpoch = enterHeader.session!.focusEpoch;
    expect(focusOwner.getSnapshot().owner).toBe("overlay:subflow:header:sec0:default");

    // Stale epoch cannot close session or steal focus back to document_surface
    const staleClose = mgr.closeSubflowSession("stale_timer", heldEpoch - 1);
    expect(staleClose.closed).toBe(false);
    expect(staleClose.reason).toBe("stale_focus_epoch");
    expect(mgr.getActiveSession()).not.toBeNull();
    expect(focusOwner.getSnapshot().owner).toBe("overlay:subflow:header:sec0:default");

    // External overlay advancing epoch prevents stale subflow close from stealing focus
    const modalEpoch = focusOwner.holdSurface("modal:page_setup", "open_modal");
    const blockedClose = mgr.closeSubflowSession("double_click_body");
    expect(blockedClose.closed).toBe(false);
    expect(focusOwner.getSnapshot().owner).toBe("overlay:modal:page_setup");
    expect(focusOwner.getSnapshot().epoch).toBe(modalEpoch);

    // Cleanly hand back modal, then reopen and double-click body to return to document_surface
    focusOwner.handBack(modalEpoch, "close_modal");
    const enterFooter = mgr.handlePageDoubleClick(0, 100, page0.pageHeight - 20);
    expect(enterFooter.target).toBe("footer");
    expect(focusOwner.getSnapshot().owner).toBe("overlay:subflow:footer:sec0:default");

    const exitToBody = mgr.handlePageDoubleClick(0, 100, page0.marginTop + 20);
    expect(exitToBody.target).toBe("body");
    expect(exitToBody.session).toBeNull();
    expect(focusOwner.getSnapshot().owner).toBe("document_surface");
  });
});
