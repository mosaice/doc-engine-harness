import type { Page } from "@playwright/test";
import { TEST_IDS, textColorSwatchTestId, toolbarBtnTestId } from "../host/test-ids.ts";
import { expect, test } from "./fixtures.ts";
import type { CompositedRegionClip } from "./page-visual-probes.ts";
import { type CompositedRgbColorStats, measureCompositedRgbChannels } from "./png-probe.ts";

const FIRST_WORD = "CRIMSON_ALPHA";
const SECOND_WORD = "TARGET_BETA";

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
      const right = Math.ceil(Math.max(start.left, end.left) + 4);
      const top = Math.max(0, Math.floor(Math.min(start.top, end.top) - 2));
      const bottom = Math.ceil(Math.max(start.top + start.height, end.top + end.height) + 4);
      return {
        x: left,
        y: top,
        width: Math.max(12, right - left),
        height: Math.max(14, bottom - top),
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

test.describe("@deep End-to-End Text Color Extension Proof (L0-L9 + Real RGB Canvas Pixels)", () => {
  test("pick, switch, undo to default ink, redo, format painter, clear, read-only guard, and toolbar chrome geometry @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    // 1) Top chrome geometry regression check: toolbar stays compact (no height growth or extra wrap)
    const chromeMetrics = await page.evaluate(
      ({ toolbarId, hintId, stageId, underlineId, colorId }) => {
        const toolbar = document.querySelector(`[data-testid="${toolbarId}"]`);
        const hint = document.querySelector(`[data-testid="${hintId}"]`);
        const stage = document.querySelector(`[data-testid="${stageId}"]`);
        const underline = document.querySelector(`[data-testid="${underlineId}"]`);
        const color = document.querySelector(`[data-testid="${colorId}"]`);
        if (!toolbar || !stage || !underline || !color) return null;
        const uRect = underline.getBoundingClientRect();
        const cRect = color.getBoundingClientRect();
        return {
          toolbarHeight: Math.round(toolbar.getBoundingClientRect().height),
          hintBottom: hint ? hint.getBoundingClientRect().bottom : null,
          stageTop: stage.getBoundingClientRect().top,
          sameRowAsUnderline: Math.abs(cRect.top - uRect.top) <= 1,
          heightDeltaVsUnderline: Math.abs(cRect.height - uRect.height),
        };
      },
      {
        toolbarId: TEST_IDS.editorToolbar,
        hintId: TEST_IDS.onboardingHint,
        stageId: TEST_IDS.editorStage,
        underlineId: toolbarBtnTestId("toggle_underline"),
        colorId: TEST_IDS.textColorTrigger,
      },
    );
    expect(chromeMetrics).not.toBeNull();
    expect(chromeMetrics!.toolbarHeight).toBeLessThanOrEqual(108);
    expect(chromeMetrics!.sameRowAsUnderline).toBe(true);
    expect(chromeMetrics!.heightDeltaVsUnderline).toBeLessThanOrEqual(1);
    if (chromeMetrics!.hintBottom !== null) {
      expect(chromeMetrics!.hintBottom).toBeLessThanOrEqual(chromeMetrics!.stageTop + 0.5);
    }

    // Text color trigger exists in formatting group with clear label, tooltip & L9 state attribute
    const colorTrigger = page.getByTestId(TEST_IDS.textColorTrigger);
    await expect(colorTrigger).toBeVisible();
    await expect(colorTrigger).toContainText("颜色");
    expect((await colorTrigger.getAttribute("title")) ?? "").toContain("颜色");

    // 2) Switch to blank template and type bold test words on a clean white page
    const blankSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.templateSelect).selectOption("blank");
    await harness.waitForRenderBump(page, blankSeq);

    await harness.probeClickAndVerify(page, "body", 1);
    await page.getByTestId(toolbarBtnTestId("toggle_bold")).click();
    const typeSeq = await harness.getRenderSeq();
    await page.keyboard.type(`${FIRST_WORD}  ${SECOND_WORD}`);
    await harness.waitForRenderBump(page, typeSeq);

    const firstStart = 1;
    const firstEnd = firstStart + FIRST_WORD.length;
    const secondStart = firstEnd + 2;
    const secondEnd = secondStart + SECOND_WORD.length;

    const firstClip = await computeTokenSpanClip(page, firstStart, firstEnd);
    const secondClip = await computeTokenSpanClip(page, secondStart, secondEnd);

    // Park caret at end of line (outside firstClip) so caret & selection highlight never bias RGB sampling
    await harness.probeClickAndVerify(page, "body", secondEnd);

    // Baseline: default dark ink (#0f172a), zero red/blue colored glyphs
    const baselineRgb = await sampleSpanRgb(page, firstClip);
    expect(baselineRgb.neutralDarkPixels).toBeGreaterThan(40);
    expect(baselineRgb.redDominantPixels).toBe(0);
    expect(baselineRgb.blueDominantPixels).toBe(0);

    // 3) Select FIRST_WORD -> pick Crimson (#dc2626) -> verify L9 CommandStateSnapshot + real red RGB pixels
    await dragSelectRange(page, firstStart, firstEnd);
    await colorTrigger.click();
    await expect(page.getByTestId(TEST_IDS.textColorPopover)).toBeVisible();
    const crimsonSeq = await harness.getRenderSeq();
    await page.getByTestId(textColorSwatchTestId("crimson")).click();
    await harness.waitForRenderBump(page, crimsonSeq);
    await expect(page.getByTestId(TEST_IDS.textColorPopover)).toHaveCount(0);

    // L9 read-only CommandStateSnapshot reflects activeTextColor === "#dc2626"
    await expect(colorTrigger).toHaveAttribute("data-active-color", "#dc2626");

    // Park caret at secondEnd so selection blue overlay clears, then sample composited RGB
    await harness.probeClickAndVerify(page, "body", secondEnd);
    const crimsonRgb = await sampleSpanRgb(page, firstClip);
    expect(
      crimsonRgb.redDominantPixels,
      `Expected real red ink pixels for Crimson text: ${JSON.stringify(crimsonRgb)}`,
    ).toBeGreaterThan(40);
    expect(crimsonRgb.blueDominantPixels).toBe(0);

    // Hidden-canvas negative control: hiding the page canvas collapses red pixels to 0
    const hiddenCount = await harness.hideCanvasesOverlapping(page, firstClip);
    expect(hiddenCount).toBeGreaterThan(0);
    let hiddenRgb: CompositedRgbColorStats;
    try {
      hiddenRgb = await sampleSpanRgb(page, firstClip);
    } finally {
      await harness.restoreHiddenCanvases(page);
    }
    expect(hiddenRgb.redDominantPixels).toBe(0);

    // 4) Switch FIRST_WORD color to Cobalt (#2563eb) -> red collapses, blue pixels appear
    await dragSelectRange(page, firstStart, firstEnd);
    await expect(colorTrigger).toHaveAttribute("data-active-color", "#dc2626");
    await colorTrigger.click();
    const cobaltSeq = await harness.getRenderSeq();
    await page.getByTestId(textColorSwatchTestId("cobalt")).click();
    await harness.waitForRenderBump(page, cobaltSeq);
    await expect(colorTrigger).toHaveAttribute("data-active-color", "#2563eb");

    await harness.probeClickAndVerify(page, "body", secondEnd);
    const cobaltRgb = await sampleSpanRgb(page, firstClip);
    expect(
      cobaltRgb.blueDominantPixels,
      `Expected real blue ink pixels for Cobalt text: ${JSON.stringify(cobaltRgb)}`,
    ).toBeGreaterThan(40);
    expect(cobaltRgb.redDominantPixels).toBe(0);

    // 5) Undo #1 -> restores Crimson (#dc2626); Undo #2 -> restores default neutral ink (#0f172a)
    const undo1Seq = await harness.getRenderSeq();
    await page.getByTestId(toolbarBtnTestId("undo")).click();
    await harness.waitForRenderBump(page, undo1Seq);
    await harness.probeClickAndVerify(page, "body", secondEnd);
    const afterUndo1Rgb = await sampleSpanRgb(page, firstClip);
    expect(afterUndo1Rgb.redDominantPixels).toBeGreaterThan(40);
    expect(afterUndo1Rgb.blueDominantPixels).toBe(0);

    const undo2Seq = await harness.getRenderSeq();
    await page.getByTestId(toolbarBtnTestId("undo")).click();
    await harness.waitForRenderBump(page, undo2Seq);
    await harness.probeClickAndVerify(page, "body", secondEnd);
    const afterUndo2Rgb = await sampleSpanRgb(page, firstClip);
    expect(afterUndo2Rgb.redDominantPixels).toBe(0);
    expect(afterUndo2Rgb.blueDominantPixels).toBe(0);
    expect(afterUndo2Rgb.neutralDarkPixels).toBeGreaterThan(40);

    // Clicking inside FIRST_WORD confirms L9 activeColor returned to empty (default ink)
    await harness.probeClickAndVerify(page, "body", firstStart + 2);
    await expect(colorTrigger).toHaveAttribute("data-active-color", "");

    // 6) Redo -> restores Crimson (#dc2626) on FIRST_WORD
    const redoSeq = await harness.getRenderSeq();
    await page.getByTestId(toolbarBtnTestId("redo")).click();
    await harness.waitForRenderBump(page, redoSeq);
    await harness.probeClickAndVerify(page, "body", firstStart + 2);
    await expect(colorTrigger).toHaveAttribute("data-active-color", "#dc2626");

    // 7) Format Painter: copy Crimson from FIRST_WORD onto SECOND_WORD -> SECOND_WORD renders red pixels
    await page.getByTestId(toolbarBtnTestId("format_painter")).click();
    await expect(page.getByTestId(toolbarBtnTestId("format_painter"))).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const fpSeq = await harness.getRenderSeq();
    await dragSelectRange(page, secondStart, secondEnd);
    await harness.waitForRenderBump(page, fpSeq);
    await expect(page.getByTestId(toolbarBtnTestId("format_painter"))).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await harness.probeClickAndVerify(page, "body", firstStart);
    const paintedSecondRgb = await sampleSpanRgb(page, secondClip);
    expect(
      paintedSecondRgb.redDominantPixels,
      `Format Painter must transfer Crimson text_color onto SECOND_WORD: ${JSON.stringify(paintedSecondRgb)}`,
    ).toBeGreaterThan(40);

    // 8) Clear color on FIRST_WORD -> restores default ink pixels
    await dragSelectRange(page, firstStart, firstEnd);
    await colorTrigger.click();
    const clearSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.textColorClear).click();
    await harness.waitForRenderBump(page, clearSeq);
    await harness.probeClickAndVerify(page, "body", secondEnd);
    const clearedFirstRgb = await sampleSpanRgb(page, firstClip);
    expect(clearedFirstRgb.redDominantPixels).toBe(0);
    expect(clearedFirstRgb.neutralDarkPixels).toBeGreaterThan(40);

    // 9) Read-Only disables Text Color trigger via L9 CommandStateSnapshot & bilingual switch updates label
    const roBtn = page.getByTestId(toolbarBtnTestId("read_only"));
    await roBtn.click();
    await expect(colorTrigger).toHaveAttribute("aria-disabled", "true");
    await expect(colorTrigger).toHaveAttribute("data-denial-code", "READ_ONLY_DOCUMENT");
    await roBtn.click();
    await expect(colorTrigger).toHaveAttribute("aria-disabled", "false");

    await page.getByTestId(TEST_IDS.btnLangEn).click();
    await expect(colorTrigger).toContainText("Color");
    const enGeometry = await page.evaluate(
      ({ toolbarId, underlineId, colorId }) => {
        const toolbar = document.querySelector(`[data-testid="${toolbarId}"]`);
        const u = document.querySelector(`[data-testid="${underlineId}"]`);
        const c = document.querySelector(`[data-testid="${colorId}"]`);
        if (!toolbar || !u || !c) return null;
        const uRect = u.getBoundingClientRect();
        const cRect = c.getBoundingClientRect();
        return {
          toolbarHeight: Math.round(toolbar.getBoundingClientRect().height),
          sameRowAsUnderline: Math.abs(cRect.top - uRect.top) <= 1,
          heightDeltaVsUnderline: Math.abs(cRect.height - uRect.height),
        };
      },
      {
        toolbarId: TEST_IDS.editorToolbar,
        underlineId: toolbarBtnTestId("toggle_underline"),
        colorId: TEST_IDS.textColorTrigger,
      },
    );
    expect(enGeometry).not.toBeNull();
    expect(enGeometry!.sameRowAsUnderline).toBe(true);
    expect(enGeometry!.heightDeltaVsUnderline).toBeLessThanOrEqual(1);
    expect(enGeometry!.toolbarHeight).toBeLessThanOrEqual(156);
    await page.getByTestId(TEST_IDS.btnLangZh).click();
    await expect(colorTrigger).toContainText("颜色");

    // 10) Codec round-trip in browser: import Markdown containing sanitized <span style="color:#dc2626">
    const mdImportSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.fileInputMd).setInputFiles({
      name: "colored.md",
      mimeType: "text/markdown",
      buffer: Buffer.from('<span style="color:#dc2626">**IMPORTED_RED**</span> plain\n', "utf8"),
    });
    await harness.waitForRenderBump(page, mdImportSeq);
    const importedClip = await computeTokenSpanClip(page, 1, 1 + "IMPORTED_RED".length);
    await harness.probeClickAndVerify(page, "body", 1 + "IMPORTED_RED plain".length);
    const importedRgb = await sampleSpanRgb(page, importedClip);
    expect(importedRgb.redDominantPixels).toBeGreaterThan(40);
    await harness.probeClickAndVerify(page, "body", 3);
    await expect(colorTrigger).toHaveAttribute("data-active-color", "#dc2626");

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });
});
