import { TEST_IDS, toolbarBtnTestId } from "../host/test-ids.ts";
import { type CompositedInkSample, expect, test } from "./fixtures.ts";
import { findVisiblePageClip, probeVisibleCanvasOcclusion } from "./page-visual-probes.ts";

// Real-browser page count for stress_167_floats under the proportional CanvasTextMeasurer
// (the deterministic Node perf benchmark measurer paginates the same corpus to 109 pages).
const STRESS_REAL_BROWSER_PAGE_COUNT = 88;

// Body paragraph glyphs are dark ink (#0f172a) covering a meaningful fraction of each text-glyph
// span. Measuring strictly inside glyph spans of pure text lines means disabling body-text
// rendering (fillText) drops the ratio to ~0 and fails the check — margin art, float labels,
// list markers, table borders, headers/footers or highlights can never satisfy it.
const MIN_BODY_TEXT_INK_RATIO = 0.04;
const MIN_BODY_TEXT_INK_LINES = 2;

// Composited-screen ink (decoded PNG of real `page.screenshot({ clip })`): a blank white page
// (e.g. opaque page frames covering canvases) yields 0 dark pixels and fails hard.
const MIN_COMPOSITED_DARK_INK_RATIO = 0.005;
const MIN_COMPOSITED_DARK_PIXELS = 1500;
const MIN_COMPOSITED_PAPER_LIGHT_RATIO = 0.5;

// Hidden-canvas negative control: with every canvas overlapping the clip forced to opacity 0, the
// same composited clip must lose its dark ink (residual <= 5% of the good sample and strictly
// below the absolute ink threshold). This fails hard if the "ink" came from fixed UI instead.
const MAX_HIDDEN_CANVAS_RESIDUAL_DARK_RATIO = 0.05;

test.describe("@smoke Virtualized HiDPI Canvas Pool & Clean Boot", () => {
  test("cold-boot clean state and 88-page stress_167_floats virtualized composited canvas pixel sanity @smoke", async ({
    page,
    harness,
  }, testInfo) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    // Cold-boot clean Editor Mode invariants
    await expect(page.getByTestId(TEST_IDS.appShell)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.editorToolbar)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.inlineAnnotationBar)).not.toBeVisible();
    await expect(page.getByTestId(TEST_IDS.annotationsPanel)).not.toBeVisible();
    await expect(page.getByTestId(TEST_IDS.xrayPanel)).not.toBeVisible();
    await expect(page.getByTestId(toolbarBtnTestId("toggle_bold"))).toBeVisible();

    const initialMode = await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getActiveMode());
    expect(initialMode).toBe("editor");

    // Switch to stress_167_floats corpus
    const prevSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.templateSelect).selectOption("stress_167_floats");
    await harness.waitForRenderBump(page, prevSeq);

    // Exact real-browser page count (proportional CanvasTextMeasurer), not a loose >= 65 bound.
    await expect
      .poll(() => page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getPageCount() ?? 0), {
        timeout: 10_000,
        message: `stress_167_floats must paginate to exactly ${STRESS_REAL_BROWSER_PAGE_COUNT} pages in real Chromium`,
      })
      .toBe(STRESS_REAL_BROWSER_PAGE_COUNT);
    const pageCount = await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getPageCount() ?? 0);
    expect(pageCount).toBe(STRESS_REAL_BROWSER_PAGE_COUNT);

    // Bounded virtualized canvas pool (never 88 canvases and never 1 giant 250,000px canvas)
    const mountedCanvases = await page.evaluate(() => {
      const canvases = Array.from(document.querySelectorAll("canvas"));
      return canvases.map((c) => ({
        width: c.width,
        height: c.height,
        dpr: window.devicePixelRatio || 1,
      }));
    });
    expect(mountedCanvases.length).toBeGreaterThan(0);
    expect(mountedCanvases.length).toBeLessThanOrEqual(10);
    for (const c of mountedCanvases) {
      expect(c.width).toBeGreaterThan(0);
      expect(c.height).toBeGreaterThan(0);
      expect(c.height).toBeLessThanOrEqual(16384);
      expect(c.dpr).toBe(2);
    }

    // Semantic pixel sanity at Page 1, Page 55, and last page
    const checkpoints = [0, Math.min(54, pageCount - 1), pageCount - 1];
    const compositedProof: Array<Record<string, unknown>> = [];

    for (const targetPageIndex of checkpoints) {
      await harness.scrollToPage(page, targetPageIndex);

      // Scroll events repaint asynchronously: wait until the target page's canvas slot is actually
      // mounted/positioned before probing occlusion + composited pixels.
      await expect
        .poll(
          () =>
            page.evaluate((idx) => {
              const list = window.__DOC_ENGINE_HARNESS__?.getMountedCanvasDiagnostics() ?? [];
              return list.some((d) => d.visible && d.pageIndex === idx);
            }, targetPageIndex),
          {
            timeout: 5_000,
            message: `Canvas slot for page ${targetPageIndex} must be mounted after scroll`,
          },
        )
        .toBe(true);

      // (a) Backing-store glyph ink (strict body-text spans) + light paper margins
      await expect
        .poll(
          async () => {
            const samples = await harness.sampleCanvasPixelSanity(page);
            return samples.some(
              (s) =>
                s.lineBoxInkRatio >= MIN_BODY_TEXT_INK_RATIO &&
                s.lineBoxInkSamples >= MIN_BODY_TEXT_INK_LINES &&
                s.marginBgRatio > 0.7,
            );
          },
          {
            timeout: 8_000,
            message: `Expected real body-text glyph ink (>= ${MIN_BODY_TEXT_INK_RATIO} over >= ${MIN_BODY_TEXT_INK_LINES} pure text lines) + light paper margin pixels at pageIndex=${targetPageIndex}`,
          },
        )
        .toBe(true);

      // (b) Occlusion / stacking: the visible canvas must be the top hit at page centers,
      //     never covered by an opaque `page-frame-*` backdrop.
      const occlusion = await probeVisibleCanvasOcclusion(page);
      expect(
        occlusion.visibleCanvases,
        `Expected visible canvases at checkpoint ${targetPageIndex}`,
      ).toBeGreaterThan(0);
      expect(
        occlusion.violations,
        `Visible canvas must not be occluded by page frames at checkpoint ${targetPageIndex}`,
      ).toEqual([]);

      // (c) REAL composited screen check: screenshot the page region and decode the PNG.
      const visible = await findVisiblePageClip(page);
      expect(
        visible,
        `Expected a visible page clip at checkpoint ${targetPageIndex}`,
      ).not.toBeNull();
      if (!visible) continue;
      const sample = await harness.sampleCompositedInk(page, visible.clip);

      // (d) Hidden-canvas negative control: make every page canvas overlapping the clip transparent
      //     and re-sample the SAME clip. Dark ink must collapse, proving the "good" sample above came
      //     from the visible page canvas and not from fixed UI (toast/toolbar/status bar).
      const hiddenCanvasCount = await harness.hideCanvasesOverlapping(page, visible.clip);
      expect(
        hiddenCanvasCount,
        `Expected at least one visible page canvas overlapping the clip at checkpoint ${targetPageIndex}`,
      ).toBeGreaterThan(0);
      let hiddenSample: CompositedInkSample;
      try {
        hiddenSample = await harness.sampleCompositedInk(page, visible.clip);
      } finally {
        await harness.restoreHiddenCanvases(page);
      }
      const hiddenResidualDarkLimit = Math.min(
        MIN_COMPOSITED_DARK_PIXELS - 1,
        Math.floor(sample.stats.darkPixels * MAX_HIDDEN_CANVAS_RESIDUAL_DARK_RATIO),
      );
      expect(
        hiddenSample.stats.darkPixels,
        `Hidden-canvas negative control must collapse composited dark ink at pageIndex=${visible.pageIndex}: good=${JSON.stringify(sample.stats)} hidden=${JSON.stringify(hiddenSample.stats)}`,
      ).toBeLessThanOrEqual(hiddenResidualDarkLimit);

      expect(
        sample.stats.darkPixels,
        `Composited screenshot must contain real dark text ink at pageIndex=${visible.pageIndex}: ${JSON.stringify(sample.stats)}`,
      ).toBeGreaterThanOrEqual(MIN_COMPOSITED_DARK_PIXELS);
      expect(
        sample.stats.darkRatio,
        `Composited dark ink ratio must be >= ${MIN_COMPOSITED_DARK_INK_RATIO} at pageIndex=${visible.pageIndex}: ${JSON.stringify(sample.stats)}`,
      ).toBeGreaterThanOrEqual(MIN_COMPOSITED_DARK_INK_RATIO);
      expect(
        sample.stats.lightRatio,
        `Composited paper background must be predominantly light at pageIndex=${visible.pageIndex}: ${JSON.stringify(sample.stats)}`,
      ).toBeGreaterThan(MIN_COMPOSITED_PAPER_LIGHT_RATIO);

      compositedProof.push({
        checkpoint: targetPageIndex,
        pageIndex: visible.pageIndex,
        clip: sample.clip,
        excludedOverlays: visible.excludedOverlays,
        screenshotBytes: sample.screenshotBytes,
        stats: sample.stats,
        hiddenCanvasCount,
        hiddenCanvasStats: hiddenSample.stats,
        hiddenResidualDarkLimit,
      });
    }

    console.log(
      `[composited-ink-proof] pageCount=${pageCount} samples=${JSON.stringify(compositedProof)}`,
    );
    await testInfo.attach("composited-ink-proof", {
      body: JSON.stringify({ pageCount, samples: compositedProof }, null, 2),
      contentType: "application/json",
    });

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });
});
