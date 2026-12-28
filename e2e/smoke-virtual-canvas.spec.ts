import { TEST_IDS, toolbarBtnTestId } from "../host/test-ids.ts";
import { expect, test } from "./fixtures.ts";

// Body paragraph glyphs are dark ink (#0f172a) covering a meaningful fraction of each text-glyph
// span. Measuring strictly inside glyph spans of pure text lines means disabling body-text
// rendering (fillText) drops the ratio to ~0 and fails the check — margin art, float labels,
// list markers, table borders, headers/footers or highlights can never satisfy it.
const MIN_BODY_TEXT_INK_RATIO = 0.04;
const MIN_BODY_TEXT_INK_LINES = 2;

test.describe("@smoke Virtualized HiDPI Canvas Pool & Clean Boot", () => {
  test("cold-boot clean state and 100+ page stress_167_floats virtualized canvas pixel sanity @smoke", async ({
    page,
    harness,
  }) => {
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

    // Switch to 100+ page stress_167_floats corpus
    const prevSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.templateSelect).selectOption("stress_167_floats");
    await harness.waitForRenderBump(page, prevSeq);

    await expect
      .poll(() => page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getPageCount() ?? 0), {
        timeout: 10_000,
      })
      .toBeGreaterThanOrEqual(65);

    const pageCount = await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getPageCount() ?? 0);

    // Bounded virtualized canvas pool (never 109 canvases and never 1 giant 250,000px canvas)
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
    for (const targetPageIndex of checkpoints) {
      await harness.scrollToPage(page, targetPageIndex);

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
    }

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });
});
