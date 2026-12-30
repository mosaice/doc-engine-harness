import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { TEST_IDS, textColorSwatchTestId, toolbarBtnTestId } from "../host/test-ids.ts";
import { expect, test } from "./fixtures.ts";
import { type CompositedRegionClip, probeVisibleCanvasOcclusion } from "./page-visual-probes.ts";
import { type CompositedRgbColorStats, measureCompositedRgbChannels } from "./png-probe.ts";

async function dragSelectRange(page: Page, fromPos: number, toPos: number): Promise<void> {
  const rects = await page.evaluate(
    ({ from, to }) => {
      const h = window.__DOC_ENGINE_HARNESS__;
      return {
        start: h?.getCaretScreenRect("body", from) ?? null,
        end: h?.getCaretScreenRect("body", to) ?? null,
      };
    },
    { from: fromPos, to: toPos },
  );
  expect(rects.start, `Expected caret rect at pos=${fromPos}`).not.toBeNull();
  expect(rects.end, `Expected caret rect at pos=${toPos}`).not.toBeNull();
  const s = rects.start!;
  const e = rects.end!;
  await page.mouse.move(s.left + 1, s.top + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(e.left + 1, e.top + e.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const sel = window.__DOC_ENGINE_HARNESS__?.getSelectionSummary();
        return sel ? Math.abs(sel.head - sel.anchor) : 0;
      }),
    )
    .toBeGreaterThan(0);
}

async function computeTokenSpanClip(
  page: Page,
  fromPos: number,
  toPos: number,
): Promise<CompositedRegionClip> {
  const clip = await page.evaluate(
    ({ from, to }) => {
      const h = window.__DOC_ENGINE_HARNESS__;
      const start = h?.getCaretScreenRect("body", from) ?? null;
      const end = h?.getCaretScreenRect("body", to) ?? null;
      if (!start || !end) return null;
      const left = Math.max(0, Math.floor(Math.min(start.left, end.left) - 2));
      const right = Math.ceil(Math.max(start.left, end.left) + 6);
      const top = Math.max(0, Math.floor(Math.min(start.top, end.top) - 2));
      const bottom = Math.ceil(Math.max(start.top + start.height, end.top + end.height) + 4);
      return {
        x: left,
        y: top,
        width: Math.max(16, right - left),
        height: Math.max(16, bottom - top),
      };
    },
    { from: fromPos, to: toPos },
  );
  expect(clip, `Expected valid clip for token span [${fromPos}..${toPos}]`).not.toBeNull();
  return clip!;
}

async function sampleSpanRgb(
  page: Page,
  clip: CompositedRegionClip,
): Promise<CompositedRgbColorStats> {
  const png = await page.screenshot({ clip, type: "png" });
  return measureCompositedRgbChannels(png);
}

test.describe("@deep Blind-Spot Real Chromium Coverage (5 Core Scenarios)", () => {
  test("1. section break, landscape orientation geometry, footer linkToPrevious inheritance, and {NUMPAGES} two-step delete @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    // Start from blank document (1 portrait page)
    const blankSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.btnNewBlank).click();
    await harness.waitForRenderBump(page, blankSeq);

    expect(await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getPageCount() ?? 0)).toBe(1);
    const p0Portrait = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getVisibleLayoutSlice()[0]?.screenRect ?? null,
    );
    expect(p0Portrait).not.toBeNull();
    expect(p0Portrait!.height).toBeGreaterThan(p0Portrait!.width);

    // Type Section 1 body text
    await harness.probeClickAndVerify(page, "body", 1, { typeChar: "SectionOneBody" });

    // Enter Section 1 Footer via toolbar, type shared footer text + {NUMPAGES}, then exit
    await page.getByTestId(toolbarBtnTestId("edit_footer")).click();
    await expect(page.getByTestId(TEST_IDS.subflowBanner)).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getActiveZone()))
      .toBe("footer");
    // Section 1 has no previous section so inherit-prev toggle must not appear
    await expect(page.getByTestId(TEST_IDS.btnInheritPrev)).toHaveCount(0);

    const footerTypeSeq = await harness.getRenderSeq();
    await page.keyboard.type("SharedFooterBase ");
    await harness.waitForRenderBump(page, footerTypeSeq);

    const footerNumSeq = await harness.getRenderSeq();
    await page.getByTestId(toolbarBtnTestId("insert_num_pages")).click();
    await harness.waitForRenderBump(page, footerNumSeq);
    const footerSelAfterNum = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getSelectionSummary() ?? null,
    );
    // Caret advanced past "SharedFooterBase " (17 chars) + {NUMPAGES} atom (1 token) = pos 19
    expect(footerSelAfterNum?.head).toBe(1 + "SharedFooterBase ".length + 1);

    await page.getByTestId(TEST_IDS.btnExitSubflow).click();
    await expect(page.getByTestId(TEST_IDS.subflowBanner)).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getActiveZone()))
      .toBe("body");

    // Insert Section Break -> pageCount becomes 2
    const secSeq = await harness.getRenderSeq();
    await page.getByTestId(toolbarBtnTestId("insert_section_break")).click();
    await harness.waitForRenderBump(page, secSeq);

    expect(await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getPageCount() ?? 0)).toBe(2);

    // Type on Section 2 and toggle Section 2 to Landscape
    const sec2TypeSeq = await harness.getRenderSeq();
    await page.keyboard.type("SectionTwoLandscape");
    await harness.waitForRenderBump(page, sec2TypeSeq);

    const orientBtn = page.getByTestId(toolbarBtnTestId("set_section_orientation"));
    const orientSeq = await harness.getRenderSeq();
    await orientBtn.click();
    await harness.waitForRenderBump(page, orientSeq);

    // Verify Page 0 stays Portrait while Page 1 becomes Landscape (width > height)
    await harness.scrollToPage(page, 0);
    const p0After = await page.evaluate(
      () =>
        window.__DOC_ENGINE_HARNESS__?.getVisibleLayoutSlice().find((p) => p.pageIndex === 0)
          ?.screenRect ?? null,
    );
    expect(p0After).not.toBeNull();
    expect(p0After!.height).toBeGreaterThan(p0After!.width);

    await harness.scrollToPage(page, 1);
    const p1After = await page.evaluate(
      () =>
        window.__DOC_ENGINE_HARNESS__?.getVisibleLayoutSlice().find((p) => p.pageIndex === 1)
          ?.screenRect ?? null,
    );
    expect(p1After).not.toBeNull();
    expect(p1After!.width).toBeGreaterThan(p1After!.height);
    expect(p1After!.width).toBeGreaterThan(p0After!.width + 80);

    // Verify landscape Page 1 paints real ink on canvas without occlusion
    const landscapeOcclusion = await probeVisibleCanvasOcclusion(page);
    expect(landscapeOcclusion.violations).toEqual([]);
    const p1Canvas = (await harness.sampleCanvasPixelSanity(page)).find((c) => c.pageIndex === 1);
    expect(p1Canvas).toBeDefined();
    expect(p1Canvas!.lineBoxInkRatio).toBeGreaterThan(0);

    // Open Section 2 Footer (Page 1): verify linkToPrevious starts inherited with Section 1 text
    const sec2FooterBand = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getHeaderFooterBandScreenRect(1, "footer") ?? null,
    );
    expect(sec2FooterBand, "Section 2 footer band rect must be exposed").not.toBeNull();
    // Verify Page 2's inherited footer band actually paints composited ink (including resolved {NUMPAGES})
    const sec2FooterInk = await harness.sampleCompositedInk(page, {
      x: sec2FooterBand!.left,
      y: sec2FooterBand!.top,
      width: sec2FooterBand!.width,
      height: sec2FooterBand!.height,
    });
    expect(
      sec2FooterInk.stats.darkPixels,
      `Inherited footer on landscape Page 2 must render composited ink: ${JSON.stringify(sec2FooterInk.stats)}`,
    ).toBeGreaterThan(20);
    await page.mouse.dblclick(
      sec2FooterBand!.left + sec2FooterBand!.width / 2,
      sec2FooterBand!.top + sec2FooterBand!.height / 2,
    );
    await expect(page.getByTestId(TEST_IDS.subflowBanner)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.btnInheritPrev)).toBeVisible();

    const inheritedText = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("footer") ?? "",
    );
    expect(inheritedText).toContain("SharedFooterBase");

    // Break linkToPrevious on Section 2 and edit Section 2 footer independently
    const inheritBtn = page.getByTestId(TEST_IDS.btnInheritPrev);
    const beforeInheritLabel = await inheritBtn.innerText();
    await inheritBtn.click();
    await expect(inheritBtn).not.toHaveText(beforeInheritLabel);

    const sec2FooterEditSeq = await harness.getRenderSeq();
    await page.keyboard.type("Sec2OnlyOverride ");
    await harness.waitForRenderBump(page, sec2FooterEditSeq);

    const sec2CustomFooter = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("footer") ?? "",
    );
    expect(sec2CustomFooter).toContain("Sec2OnlyOverride");

    // Exit Section 2 footer and verify Section 1 footer was NOT mutated by Section 2 override
    await page.getByTestId(TEST_IDS.btnExitSubflow).click();
    await expect(page.getByTestId(TEST_IDS.subflowBanner)).toHaveCount(0);

    await harness.scrollToPage(page, 0);
    const sec1FooterBand = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getHeaderFooterBandScreenRect(0, "footer") ?? null,
    );
    expect(sec1FooterBand).not.toBeNull();
    await page.mouse.dblclick(
      sec1FooterBand!.left + sec1FooterBand!.width / 2,
      sec1FooterBand!.top + sec1FooterBand!.height / 2,
    );
    await expect(page.getByTestId(TEST_IDS.subflowBanner)).toBeVisible();
    const sec1FooterText = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("footer") ?? "",
    );
    expect(sec1FooterText).toContain("SharedFooterBase");
    expect(sec1FooterText).not.toContain("Sec2OnlyOverride");
    await page.getByTestId(TEST_IDS.btnExitSubflow).click();

    // Re-enter Section 2 footer and re-enable linkToPrevious -> reverts to Section 1 footer
    await harness.scrollToPage(page, 1);
    const sec2FooterBandAgain = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getHeaderFooterBandScreenRect(1, "footer") ?? null,
    );
    expect(sec2FooterBandAgain).not.toBeNull();
    await page.mouse.dblclick(
      sec2FooterBandAgain!.left + sec2FooterBandAgain!.width / 2,
      sec2FooterBandAgain!.top + sec2FooterBandAgain!.height / 2,
    );
    await expect(page.getByTestId(TEST_IDS.btnInheritPrev)).toBeVisible();
    await page.getByTestId(TEST_IDS.btnInheritPrev).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("footer") ?? ""),
      )
      .not.toContain("Sec2OnlyOverride");
    await page.getByTestId(TEST_IDS.btnExitSubflow).click();

    // Verify {NUMPAGES} two-step Backspace protection in body (scroll stage back to top of Page 0)
    await harness.scrollToPage(page, 0);
    await page.evaluate((stageId) => {
      const stage = document.querySelector(`[data-testid="${stageId}"]`);
      if (stage) stage.scrollTop = 0;
    }, TEST_IDS.editorStage);
    await harness.waitForIdle();
    await harness.probeClickAndVerify(page, "body", 5);
    const insNumSeq = await harness.getRenderSeq();
    await page.getByTestId(toolbarBtnTestId("insert_num_pages")).click();
    await harness.waitForRenderBump(page, insNumSeq);

    const selAfterNum = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getSelectionSummary() ?? null,
    );
    expect(selAfterNum).not.toBeNull();
    const posAfterNum = selAfterNum!.head;

    // First Backspace selects the {NUMPAGES} atom (length 1) without deleting it
    const bs1Seq = await harness.getRenderSeq();
    await page.keyboard.press("Backspace");
    await harness.waitForRenderBump(page, bs1Seq);
    const selAfterBs1 = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getSelectionSummary() ?? null,
    );
    expect(selAfterBs1).not.toBeNull();
    expect(Math.abs(selAfterBs1!.head - selAfterBs1!.anchor)).toBe(1);

    // Second Backspace removes the {NUMPAGES} atom cleanly
    const bs2Seq = await harness.getRenderSeq();
    await page.keyboard.press("Backspace");
    await harness.waitForRenderBump(page, bs2Seq);
    const selAfterBs2 = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getSelectionSummary() ?? null,
    );
    expect(selAfterBs2).not.toBeNull();
    expect(selAfterBs2!.anchor).toBe(selAfterBs2!.head);
    expect(selAfterBs2!.head).toBe(posAfterNum - 1);

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });

  test("2. table full lifecycle (insert/add-row/clear-cells/delete-row), nested denials, and revision_guard enforcement @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    const blankSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.btnNewBlank).click();
    await harness.waitForRenderBump(page, blankSeq);

    await harness.probeClickAndVerify(page, "body", 1, { typeChar: "BeforeTable" });

    const btnInsertTable = page.getByTestId(toolbarBtnTestId("insert_table"));
    const btnAddRow = page.getByTestId(toolbarBtnTestId("insert_table_row"));
    const btnDelRow = page.getByTestId(toolbarBtnTestId("delete_table_row"));
    const btnClearCells = page.getByTestId(toolbarBtnTestId("clear_table_cells"));
    const btnSectionBreak = page.getByTestId(toolbarBtnTestId("insert_section_break"));
    const btnOrient = page.getByTestId(toolbarBtnTestId("set_section_orientation"));
    const btnRevGuard = page.getByTestId(toolbarBtnTestId("revision_guard"));

    // Outside table: row/cell commands disabled with NO_TABLE_IN_CONTEXT; insert_table enabled
    await expect(btnInsertTable).toHaveAttribute("aria-disabled", "false");
    for (const btn of [btnAddRow, btnDelRow, btnClearCells]) {
      await expect(btn).toHaveAttribute("aria-disabled", "true");
      await expect(btn).toHaveAttribute("data-denial-code", "NO_TABLE_IN_CONTEXT");
    }

    // Insert 3x3 table: caret lands inside first cell
    const tblSeq = await harness.getRenderSeq();
    await btnInsertTable.click();
    await harness.waitForRenderBump(page, tblSeq);

    const probeAfterInsert = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getTableCellCaretProbe?.() ?? null,
    );
    expect(
      probeAfterInsert,
      "Inserted table must produce a layout-derived cell probe",
    ).not.toBeNull();

    // Inside table: nested table & section break are denied; row/cell operations are enabled
    await expect(btnInsertTable).toHaveAttribute("aria-disabled", "true");
    await expect(btnInsertTable).toHaveAttribute("data-denial-code", "NESTED_TABLE_UNSUPPORTED");
    await expect(btnSectionBreak).toHaveAttribute("aria-disabled", "true");
    await expect(btnSectionBreak).toHaveAttribute(
      "data-denial-code",
      "SECTION_BREAK_INSIDE_TABLE_FORBIDDEN",
    );
    for (const btn of [btnAddRow, btnDelRow, btnClearCells]) {
      await expect(btn).toHaveAttribute("aria-disabled", "false");
    }

    // Type into row 1 cell 1
    const r1Seq = await harness.getRenderSeq();
    await page.keyboard.type("CELL_R1C1");
    await harness.waitForRenderBump(page, r1Seq);
    expect(
      await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
    ).toContain("CELL_R1C1");

    // Add Row Below -> caret moves into new row -> type CELL_R2C1
    const addRowSeq = await harness.getRenderSeq();
    await btnAddRow.click();
    await harness.waitForRenderBump(page, addRowSeq);

    const r2Seq = await harness.getRenderSeq();
    await page.keyboard.type("CELL_R2C1");
    await harness.waitForRenderBump(page, r2Seq);
    const bodyWithTwoRows = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(bodyWithTwoRows).toContain("CELL_R1C1");
    expect(bodyWithTwoRows).toContain("CELL_R2C1");

    // Clear current cell -> removes CELL_R2C1 while preserving CELL_R1C1
    const clearSeq = await harness.getRenderSeq();
    await btnClearCells.click();
    await harness.waitForRenderBump(page, clearSeq);
    const bodyAfterClear = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(bodyAfterClear).toContain("CELL_R1C1");
    expect(bodyAfterClear).not.toContain("CELL_R2C1");

    // Type marker into that row and delete the entire row
    const delRowPrepSeq = await harness.getRenderSeq();
    await page.keyboard.type("ROW_TO_DELETE");
    await harness.waitForRenderBump(page, delRowPrepSeq);
    expect(
      await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
    ).toContain("ROW_TO_DELETE");

    const delRowSeq = await harness.getRenderSeq();
    await btnDelRow.click();
    await harness.waitForRenderBump(page, delRowSeq);
    const bodyAfterDelRow = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(bodyAfterDelRow).not.toContain("ROW_TO_DELETE");
    expect(bodyAfterDelRow).toContain("CELL_R1C1");

    // Click explicitly inside the table cell probe before enabling revision_guard
    const cellProbe = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getTableCellCaretProbe?.() ?? null,
    );
    expect(cellProbe).not.toBeNull();
    await harness.probeClickAndVerify(page, "body", cellProbe!.pos);

    // Enable Structural Guard (revision_guard)
    await btnRevGuard.click();
    await expect(btnRevGuard).toHaveAttribute("aria-pressed", "true");

    // Structural table/section commands must be denied with REVISION_STRUCTURAL_UNSUPPORTED
    for (const structuralBtn of [btnAddRow, btnDelRow, btnOrient]) {
      await expect(structuralBtn).toHaveAttribute("aria-disabled", "true");
      await expect(structuralBtn).toHaveAttribute(
        "data-denial-code",
        "REVISION_STRUCTURAL_UNSUPPORTED",
      );
    }
    // Non-structural clear_table_cells and plain typing inside cell MUST remain allowed
    await expect(btnClearCells).toHaveAttribute("aria-disabled", "false");
    const guardedTypeSeq = await harness.getRenderSeq();
    await page.keyboard.type("GUARDED_OK");
    await harness.waitForRenderBump(page, guardedTypeSeq);
    expect(
      await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
    ).toContain("GUARDED_OK");

    // Move caret back to top paragraph ("BeforeTable"): insert_table & section_break also blocked by revision_guard
    await harness.probeClickAndVerify(page, "body", 3);
    await expect(btnInsertTable).toHaveAttribute("aria-disabled", "true");
    await expect(btnInsertTable).toHaveAttribute(
      "data-denial-code",
      "REVISION_STRUCTURAL_UNSUPPORTED",
    );
    await expect(btnSectionBreak).toHaveAttribute("aria-disabled", "true");
    await expect(btnSectionBreak).toHaveAttribute(
      "data-denial-code",
      "REVISION_STRUCTURAL_UNSUPPORTED",
    );

    // Disable Structural Guard -> structural commands re-enable
    await btnRevGuard.click();
    await expect(btnRevGuard).toHaveAttribute("aria-pressed", "false");
    await expect(btnInsertTable).toHaveAttribute("aria-disabled", "false");
    await expect(btnSectionBreak).toHaveAttribute("aria-disabled", "false");

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });

  test("3. bilingual BiDi (CJK + Latin + Arabic + Hebrew) real canvas rendering and visual caret traversal @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    const tplSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.templateSelect).selectOption("bilingual");
    await harness.waitForRenderBump(page, tplSeq);

    const bodyText = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    const arabicPhrase = "مرحبا بالعالم";
    const hebrewPhrase = "שלום עולם";
    expect(bodyText).toContain(arabicPhrase);
    expect(bodyText).toContain(hebrewPhrase);
    expect(bodyText).toContain("English");

    // Verify zero canvas occlusion and healthy pixel ratios on Page 0
    const occlusion = await probeVisibleCanvasOcclusion(page);
    expect(occlusion.visibleCanvases).toBeGreaterThan(0);
    expect(occlusion.violations).toEqual([]);
    const sanity = await harness.sampleCanvasPixelSanity(page);
    expect(sanity.length).toBeGreaterThan(0);
    expect(sanity[0]!.lineBoxInkRatio).toBeGreaterThan(0);
    expect(sanity[0]!.marginBgRatio).toBeGreaterThan(0.85);

    // Locate the exact flat token offset of the Arabic/Hebrew RTL phrase by scanning paragraph 2
    const rtlBounds = await page.evaluate((rtl) => {
      const h = window.__DOC_ENGINE_HARNESS__;
      if (!h) return null;
      const flat = h.getDocumentText("body");
      const firstNewline = flat.indexOf("\n");
      const idx = flat.indexOf(rtl);
      if (idx < 0 || firstNewline < 0) return null;
      // Paragraph 0 opens at pos=0 (text starts at 1, closes at firstNewline+1).
      // Paragraph 1 opens at firstNewline+2, text starts at firstNewline+3.
      // Because flat text uses "\n" between paragraphs (1 char) while tree has 2 boundary tokens
      // (close p0 + open p1), tokenPos = idx + 2 for paragraph 1!
      const approxStart = idx + 2;
      const approxEnd = approxStart + rtl.length;
      const startRect = h.getCaretScreenRect("body", approxStart);
      const endRect = h.getCaretScreenRect("body", approxEnd);
      if (!startRect || !endRect) return null;
      return { approxStart, approxEnd, startRect, endRect };
    }, `${arabicPhrase} ${hebrewPhrase}`);
    expect(
      rtlBounds,
      "Expected valid caret rects bounding the RTL Arabic+Hebrew span",
    ).not.toBeNull();

    // Sample real composited ink across the RTL span bounding box + negative hidden-canvas control
    const rtlClip = await computeTokenSpanClip(page, rtlBounds!.approxStart, rtlBounds!.approxEnd);
    const rtlInk = await harness.sampleCompositedInk(page, rtlClip);
    expect(
      rtlInk.stats.darkPixels,
      `Expected real composited ink for Arabic/Hebrew RTL glyphs: ${JSON.stringify(rtlInk.stats)}`,
    ).toBeGreaterThan(40);

    const hidden = await harness.hideCanvasesOverlapping(page, rtlClip);
    expect(hidden).toBeGreaterThan(0);
    let hiddenInkDark = -1;
    try {
      hiddenInkDark = (await harness.sampleCompositedInk(page, rtlClip)).stats.darkPixels;
    } finally {
      await harness.restoreHiddenCanvases(page);
    }
    expect(hiddenInkDark).toBe(0);

    // Visual caret traversal with ArrowRight across LTR -> RTL (Arabic + Hebrew) -> post-RTL
    const startPos = Math.max(1, rtlBounds!.approxStart - 3);
    await harness.probeClickAndVerify(page, "body", startPos);

    const rightTrace: Array<{ pos: number; left: number; top: number }> = [];
    const stepCount = `${arabicPhrase} ${hebrewPhrase}`.length + 8;
    for (let i = 0; i < stepCount; i += 1) {
      await page.keyboard.press("ArrowRight");
      await harness.waitForIdle();
      const sample = await page.evaluate(() => {
        const h = window.__DOC_ENGINE_HARNESS__;
        if (!h) return null;
        const sel = h.getSelectionSummary();
        const rect = h.getCaretScreenRect("body", sel.head);
        return rect ? { pos: sel.head, left: rect.left, top: rect.top } : null;
      });
      expect(sample, `ArrowRight step ${i} must produce a valid caret rect`).not.toBeNull();
      rightTrace.push(sample!);
    }

    // Traversal must visit many distinct positions inside the RTL span without getting stuck
    const visitedInRtl = new Set(
      rightTrace
        .map((s) => s.pos)
        .filter((p) => p >= rtlBounds!.approxStart && p <= rtlBounds!.approxEnd),
    );
    expect(visitedInRtl.size).toBeGreaterThanOrEqual(10);

    // Within any contiguous same-line segment of ArrowRight steps, visual X must never regress
    // (proving visual BiDi order rather than backwards logical-order jumping!)
    let sameLineSteps = 0;
    for (let i = 1; i < rightTrace.length; i += 1) {
      const prev = rightTrace[i - 1]!;
      const curr = rightTrace[i]!;
      if (Math.abs(curr.top - prev.top) <= 2) {
        sameLineSteps += 1;
        expect(
          curr.left,
          `ArrowRight on the same visual line must not jump backwards (step ${i}: ${prev.pos}@${prev.left} -> ${curr.pos}@${curr.left})`,
        ).toBeGreaterThanOrEqual(prev.left - 1);
      }
    }
    expect(sameLineSteps).toBeGreaterThanOrEqual(8);

    // Step back leftward with ArrowLeft and verify visual X does not jump forwards on same line
    const leftTrace: Array<{ pos: number; left: number; top: number }> = [];
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press("ArrowLeft");
      await harness.waitForIdle();
      const sample = await page.evaluate(() => {
        const h = window.__DOC_ENGINE_HARNESS__;
        if (!h) return null;
        const sel = h.getSelectionSummary();
        const rect = h.getCaretScreenRect("body", sel.head);
        return rect ? { pos: sel.head, left: rect.left, top: rect.top } : null;
      });
      expect(sample).not.toBeNull();
      leftTrace.push(sample!);
    }
    expect(new Set(leftTrace.map((s) => s.pos)).size).toBeGreaterThanOrEqual(6);
    for (let i = 1; i < leftTrace.length; i += 1) {
      const prev = leftTrace[i - 1]!;
      const curr = leftTrace[i]!;
      if (Math.abs(curr.top - prev.top) <= 2) {
        expect(curr.left).toBeLessThanOrEqual(prev.left + 1);
      }
    }

    // Typing inside the bilingual paragraph commits cleanly without losing the RTL runs
    const typeSeq = await harness.getRenderSeq();
    await page.keyboard.type("BIDI_OK");
    await harness.waitForRenderBump(page, typeSeq);
    const updatedBody = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(updatedBody).toContain("BIDI_OK");
    // Caret may land inside the Arabic/Hebrew RTL run depending on platform font wrap points;
    // removing the inserted token must recover the exact original text with zero RTL loss.
    expect(updatedBody.replace("BIDI_OK", "")).toBe(bodyText);

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });

  test("4. read-only mode guard, corrupt clipboard fallback/rejection, and invalid .docjson import resilience @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    const blankSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.btnNewBlank).click();
    await harness.waitForRenderBump(page, blankSeq);

    await harness.probeClickAndVerify(page, "body", 1, { typeChar: "ProtectedBaseline" });

    // Part A: Read-Only Mode blocks toolbar commands, keyboard typing, Backspace, and paste
    const roBtn = page.getByTestId(toolbarBtnTestId("read_only"));
    await roBtn.click();
    await expect(roBtn).toHaveAttribute("aria-pressed", "true");

    for (const testId of [
      toolbarBtnTestId("toggle_bold"),
      toolbarBtnTestId("insert_table"),
      toolbarBtnTestId("insert_section_break"),
      toolbarBtnTestId("undo"),
      toolbarBtnTestId("format_painter"),
      TEST_IDS.textColorTrigger,
    ]) {
      const ctrl = page.getByTestId(testId);
      await expect(ctrl).toHaveAttribute("aria-disabled", "true");
      await expect(ctrl).toHaveAttribute("data-denial-code", "READ_ONLY_DOCUMENT");
    }

    // Attempt typing, Backspace, and paste while read-only
    await page.keyboard.type("BLOCKED_RO_INPUT");
    await page.keyboard.press("Backspace");
    await page.evaluate((taId) => {
      const ta = document.querySelector<HTMLTextAreaElement>(`[data-testid="${taId}"]`);
      if (!ta) throw new Error("Missing hidden textarea");
      const dt = new DataTransfer();
      dt.setData("text/plain", "BLOCKED_RO_PASTE");
      dt.setData("text/html", "<p>BLOCKED_RO_HTML</p>");
      ta.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
      );
    }, TEST_IDS.hiddenTextarea);
    await harness.waitForIdle();

    const bodyWhileRo = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(bodyWhileRo).toBe("ProtectedBaseline");

    // Exit Read-Only Mode
    await roBtn.click();
    await expect(roBtn).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId(toolbarBtnTestId("toggle_bold"))).toHaveAttribute(
      "aria-disabled",
      "false",
    );

    // Part B: Corrupt Clipboard Payloads
    // B1: ONLY corrupt private JSON with zero HTML/plain fallback -> fail-closed, doc untouched
    await harness.probeClickAndVerify(page, "body", 1 + "ProtectedBaseline".length);
    await page.evaluate((taId) => {
      const ta = document.querySelector<HTMLTextAreaElement>(`[data-testid="${taId}"]`);
      if (!ta) throw new Error("Missing hidden textarea");
      const dt = new DataTransfer();
      dt.setData("application/x-docengine-json", "{corrupt-private-json!!!");
      ta.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
      );
    }, TEST_IDS.hiddenTextarea);
    await harness.waitForIdle();
    expect(
      await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
    ).toBe("ProtectedBaseline");

    // B2: Corrupt private JSON WITH clean text/plain fallback -> graceful fallback commits text
    const fallbackSeq = await harness.getRenderSeq();
    await page.evaluate((taId) => {
      const ta = document.querySelector<HTMLTextAreaElement>(`[data-testid="${taId}"]`);
      if (!ta) throw new Error("Missing hidden textarea");
      const dt = new DataTransfer();
      dt.setData("application/x-docengine-json", '{"schemaVersion":999,"doc":null}');
      dt.setData("text/plain", " FALLBACK_OK");
      ta.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
      );
    }, TEST_IDS.hiddenTextarea);
    await harness.waitForRenderBump(page, fallbackSeq);
    expect(
      await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
    ).toBe("ProtectedBaseline FALLBACK_OK");

    // B3: Malicious HTML paste strips iframe/onerror while keeping safe text
    const xssSeq = await harness.getRenderSeq();
    await page.evaluate((taId) => {
      const ta = document.querySelector<HTMLTextAreaElement>(`[data-testid="${taId}"]`);
      if (!ta) throw new Error("Missing hidden textarea");
      const dt = new DataTransfer();
      dt.setData(
        "text/html",
        '<iframe src="javascript:alert(1)"></iframe><img src="x" onerror="window.__xssCorrupt=1"><p>SAFE_PASTE</p>',
      );
      ta.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
      );
    }, TEST_IDS.hiddenTextarea);
    await harness.waitForRenderBump(page, xssSeq);
    const afterXss = await page.evaluate(() => ({
      xss: (window as unknown as { __xssCorrupt?: unknown }).__xssCorrupt,
      body: window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    }));
    expect(afterXss.xss).toBeUndefined();
    expect(afterXss.body).toContain("ProtectedBaseline FALLBACK_OK");
    expect(afterXss.body).toContain("SAFE_PASTE");

    // Part C: Invalid .docjson Imports (syntax error + schema error) must show error toast & preserve doc
    const bodyBeforeInvalidImport = afterXss.body;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "doc-engine-e2e-invalid-"));
    try {
      const syntaxBadPath = path.join(tmpDir, "broken-syntax.docjson");
      fs.writeFileSync(syntaxBadPath, "{not valid json at all", "utf8");
      await page.getByTestId(TEST_IDS.fileInputDocJson).setInputFiles(syntaxBadPath);
      const toast = page.locator('[role="status"]');
      await expect(toast).toBeVisible();
      await expect(toast).toContainText(/失败|failed/i);
      expect(
        await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
      ).toBe(bodyBeforeInvalidImport);

      const schemaBadPath = path.join(tmpDir, "broken-schema.docjson");
      fs.writeFileSync(
        schemaBadPath,
        JSON.stringify({
          schemaVersion: 99,
          format: "docengine-canonical-v1",
          doc: { kind: "bad" },
        }),
        "utf8",
      );
      await page.getByTestId(TEST_IDS.fileInputDocJson).setInputFiles(schemaBadPath);
      await expect(toast).toBeVisible();
      await expect(toast).toContainText(/失败|failed/i);
      expect(
        await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
      ).toBe(bodyBeforeInvalidImport);

      // Recovery: exporting valid .docjson, clearing, and re-importing restores the document cleanly
      const [validDownload] = await Promise.all([
        page.waitForEvent("download"),
        page.getByTestId(TEST_IDS.btnSaveDocJson).click(),
      ]);
      const validPath = path.join(tmpDir, "recovered.docjson");
      await validDownload.saveAs(validPath);

      const resetSeq = await harness.getRenderSeq();
      await page.getByTestId(TEST_IDS.btnNewBlank).click();
      await harness.waitForRenderBump(page, resetSeq);

      const recoverSeq = await harness.getRenderSeq();
      await page.getByTestId(TEST_IDS.fileInputDocJson).setInputFiles(validPath);
      await harness.waitForRenderBump(page, recoverSeq);
      expect(
        await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
      ).toBe(bodyBeforeInvalidImport);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });

  test("5. format painter double-click continuous lock with block and inline style combinations @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    const blankSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.btnNewBlank).click();
    await harness.waitForRenderBump(page, blankSeq);

    // Build 4 paragraphs: SOURCE_STYLED / TARGET_ONE / TARGET_TWO / TARGET_UNPAINTED
    await harness.probeClickAndVerify(page, "body", 1);
    const p1Text = "SOURCE_STYLED";
    const p2Text = "TARGET_ONE";
    const p3Text = "TARGET_TWO";
    const p4Text = "TARGET_UNPAINTED";

    const typeAllSeq = await harness.getRenderSeq();
    await page.keyboard.type(p1Text);
    await page.keyboard.press("Enter");
    await page.keyboard.type(p2Text);
    await page.keyboard.press("Enter");
    await page.keyboard.type(p3Text);
    await page.keyboard.press("Enter");
    await page.keyboard.type(p4Text);
    await harness.waitForRenderBump(page, typeAllSeq);

    // Exact flat token offsets for 4 paragraphs:
    // P1: open 0, text [1 .. 1+p1.len], close 1+p1.len
    // P2: open 2+p1.len, text [3+p1.len .. 3+p1.len+p2.len]
    const p1Start = 1;
    const p1End = p1Start + p1Text.length;
    const p2Start = p1End + 2;
    const p2End = p2Start + p2Text.length;
    const p3Start = p2End + 2;
    const p3End = p3Start + p3Text.length;
    const p4Start = p3End + 2;
    const p4End = p4Start + p4Text.length;

    const btnH1 = page.getByTestId(toolbarBtnTestId("heading_1"));
    const btnH2 = page.getByTestId(toolbarBtnTestId("heading_2"));
    const btnBody = page.getByTestId(toolbarBtnTestId("heading_0"));
    const btnAlignLeft = page.getByTestId(toolbarBtnTestId("align_left"));
    const btnAlignCenter = page.getByTestId(toolbarBtnTestId("align_center"));
    const btnAlignRight = page.getByTestId(toolbarBtnTestId("align_right"));
    const btnListBullet = page.getByTestId(toolbarBtnTestId("list_bullet"));
    const btnListOrdered = page.getByTestId(toolbarBtnTestId("list_ordered"));
    const btnBold = page.getByTestId(toolbarBtnTestId("toggle_bold"));
    const btnItalic = page.getByTestId(toolbarBtnTestId("toggle_italic"));
    const btnUnderline = page.getByTestId(toolbarBtnTestId("toggle_underline"));
    const colorTrigger = page.getByTestId(TEST_IDS.textColorTrigger);
    const btnFormatPainter = page.getByTestId(toolbarBtnTestId("format_painter"));

    // Apply block styles to Paragraph 1: H1 -> H2 -> H1, Center -> Right -> Center, Ordered -> Bullet
    await harness.probeClickAndVerify(page, "body", p1Start + 2);
    await expect(btnBody).toHaveAttribute("aria-pressed", "true");
    await expect(btnAlignLeft).toHaveAttribute("aria-pressed", "true");

    await btnH1.click();
    await expect(btnH1).toHaveAttribute("aria-pressed", "true");
    await expect(btnBody).toHaveAttribute("aria-pressed", "false");
    await btnH2.click();
    await expect(btnH2).toHaveAttribute("aria-pressed", "true");
    await expect(btnH1).toHaveAttribute("aria-pressed", "false");
    await btnH1.click();
    await expect(btnH1).toHaveAttribute("aria-pressed", "true");

    await btnAlignRight.click();
    await expect(btnAlignRight).toHaveAttribute("aria-pressed", "true");
    await btnAlignCenter.click();
    await expect(btnAlignCenter).toHaveAttribute("aria-pressed", "true");
    await expect(btnAlignRight).toHaveAttribute("aria-pressed", "false");

    await btnListOrdered.click();
    await expect(btnListOrdered).toHaveAttribute("aria-pressed", "true");
    await btnListBullet.click();
    await expect(btnListBullet).toHaveAttribute("aria-pressed", "true");
    await expect(btnListOrdered).toHaveAttribute("aria-pressed", "false");

    // Apply inline style combination to Paragraph 1: Bold + Italic + Underline + Crimson Text Color
    await dragSelectRange(page, p1Start, p1End);
    await btnBold.click();
    await btnItalic.click();
    await btnUnderline.click();
    await colorTrigger.click();
    const crimsonSeq = await harness.getRenderSeq();
    await page.getByTestId(textColorSwatchTestId("crimson")).click();
    await harness.waitForRenderBump(page, crimsonSeq);

    await expect(btnBold).toHaveAttribute("aria-pressed", "true");
    await expect(btnItalic).toHaveAttribute("aria-pressed", "true");
    await expect(btnUnderline).toHaveAttribute("aria-pressed", "true");
    await expect(colorTrigger).toHaveAttribute("data-active-color", "#dc2626");

    // Compute pixel clips after block styles settled
    const p2Clip = await computeTokenSpanClip(page, p2Start, p2End);
    const p3Clip = await computeTokenSpanClip(page, p3Start, p3End);
    const p4Clip = await computeTokenSpanClip(page, p4Start, p4End);

    // Park caret inside styled P1 and DOUBLE-CLICK Format Painter to enter continuous lock mode
    await harness.probeClickAndVerify(page, "body", p1Start + 3);
    await btnFormatPainter.dblclick();
    await expect(btnFormatPainter).toHaveAttribute("aria-pressed", "true");
    await expect(btnFormatPainter).toContainText(/连续锁定|Locked/);

    // Paint #1 onto TARGET_ONE: must apply ALL inline styles AND remain continuously locked!
    const paint1Seq = await harness.getRenderSeq();
    await dragSelectRange(page, p2Start, p2End);
    await harness.waitForRenderBump(page, paint1Seq);

    await expect(btnFormatPainter).toHaveAttribute("aria-pressed", "true");
    await expect(btnFormatPainter).toContainText(/连续锁定|Locked/);
    await expect(btnBold).toHaveAttribute("aria-pressed", "true");
    await expect(btnItalic).toHaveAttribute("aria-pressed", "true");
    await expect(btnUnderline).toHaveAttribute("aria-pressed", "true");
    await expect(colorTrigger).toHaveAttribute("data-active-color", "#dc2626");

    // Paint #2 onto TARGET_TWO (without re-clicking Format Painter!): must ALSO apply & stay locked!
    const paint2Seq = await harness.getRenderSeq();
    await dragSelectRange(page, p3Start, p3End);
    await harness.waitForRenderBump(page, paint2Seq);

    await expect(btnFormatPainter).toHaveAttribute("aria-pressed", "true");
    await expect(btnFormatPainter).toContainText(/连续锁定|Locked/);
    await expect(btnBold).toHaveAttribute("aria-pressed", "true");
    await expect(btnItalic).toHaveAttribute("aria-pressed", "true");
    await expect(btnUnderline).toHaveAttribute("aria-pressed", "true");
    await expect(colorTrigger).toHaveAttribute("data-active-color", "#dc2626");

    // Press Escape to exit continuous lock cleanly
    await page.keyboard.press("Escape");
    await expect(btnFormatPainter).toHaveAttribute("aria-pressed", "false");
    await expect(btnFormatPainter).not.toContainText(/连续锁定|Locked/);

    // Selecting TARGET_UNPAINTED after Escape must NOT paint it
    await dragSelectRange(page, p4Start, p4End);
    await expect(btnBold).toHaveAttribute("aria-pressed", "false");
    await expect(btnItalic).toHaveAttribute("aria-pressed", "false");
    await expect(btnUnderline).toHaveAttribute("aria-pressed", "false");
    await expect(colorTrigger).toHaveAttribute("data-active-color", "");

    // Park caret at end of P4 so blue selection overlay clears, then assert real RGB canvas ink:
    // P2 & P3 rendered in Crimson red; P4 remains default dark neutral ink (0 red pixels)!
    await harness.probeClickAndVerify(page, "body", p4End);
    const p2Rgb = await sampleSpanRgb(page, p2Clip);
    const p3Rgb = await sampleSpanRgb(page, p3Clip);
    const p4Rgb = await sampleSpanRgb(page, p4Clip);

    expect(
      p2Rgb.redDominantPixels,
      `TARGET_ONE must render real red RGB pixels after continuous paint #1: ${JSON.stringify(p2Rgb)}`,
    ).toBeGreaterThan(40);
    expect(
      p3Rgb.redDominantPixels,
      `TARGET_TWO must render real red RGB pixels after continuous paint #2: ${JSON.stringify(p3Rgb)}`,
    ).toBeGreaterThan(40);
    expect(
      p4Rgb.redDominantPixels,
      `TARGET_UNPAINTED must remain unpainted after Escape: ${JSON.stringify(p4Rgb)}`,
    ).toBe(0);
    expect(p4Rgb.neutralDarkPixels).toBeGreaterThan(40);

    // Paragraph 1 still preserves its block styles (H1 + Center + Bullet List),
    // while P2/P3 received inline marks without mutating their paragraph block styles (Body + Left)
    await harness.probeClickAndVerify(page, "body", p2Start + 2);
    await expect(btnBody).toHaveAttribute("aria-pressed", "true");
    await expect(btnAlignLeft).toHaveAttribute("aria-pressed", "true");
    await expect(btnListBullet).toHaveAttribute("aria-pressed", "false");
    await expect(btnBold).toHaveAttribute("aria-pressed", "true");
    await expect(colorTrigger).toHaveAttribute("data-active-color", "#dc2626");

    await harness.probeClickAndVerify(page, "body", p3Start + 2);
    await expect(btnBody).toHaveAttribute("aria-pressed", "true");
    await expect(btnAlignLeft).toHaveAttribute("aria-pressed", "true");
    await expect(btnListBullet).toHaveAttribute("aria-pressed", "false");
    await expect(btnBold).toHaveAttribute("aria-pressed", "true");
    await expect(colorTrigger).toHaveAttribute("data-active-color", "#dc2626");

    await harness.probeClickAndVerify(page, "body", p1Start + 2);
    await expect(btnH1).toHaveAttribute("aria-pressed", "true");
    await expect(btnAlignCenter).toHaveAttribute("aria-pressed", "true");
    await expect(btnListBullet).toHaveAttribute("aria-pressed", "true");

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });
});
