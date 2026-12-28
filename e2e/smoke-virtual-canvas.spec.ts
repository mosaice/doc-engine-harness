import type { Page } from "@playwright/test";
import { TEST_IDS, toolbarBtnTestId } from "../host/test-ids.ts";
import { expect, test } from "./fixtures.ts";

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

interface OcclusionProbe {
  readonly visibleCanvases: number;
  readonly violations: readonly string[];
}

async function probeCanvasOcclusion(page: Page): Promise<OcclusionProbe> {
  return page.evaluate(() => {
    const violations: string[] = [];
    let visibleCanvases = 0;
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const frames = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid^="page-frame-"]'),
    );

    for (const canvas of Array.from(document.querySelectorAll<HTMLCanvasElement>("canvas"))) {
      if (canvas.style.display === "none" || canvas.width <= 0 || canvas.height <= 0) continue;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;

      // Sample the center of the canvas area actually visible inside its scroll stage + viewport
      const stageEl = canvas.closest('[data-testid="editor-stage"]');
      const stageBox = stageEl
        ? stageEl.getBoundingClientRect()
        : { left: 0, top: 0, right: viewportW, bottom: viewportH };
      const visLeft = Math.max(rect.left, stageBox.left, 0);
      const visRight = Math.min(rect.right, stageBox.right, viewportW);
      const visTop = Math.max(rect.top, stageBox.top, 0);
      const visBottom = Math.min(rect.bottom, stageBox.bottom, viewportH);
      if (visRight - visLeft < 8 || visBottom - visTop < 8) continue;
      visibleCanvases += 1;
      const cx = (visLeft + visRight) / 2;
      const cy = (visTop + visBottom) / 2;

      const stack = document.elementsFromPoint(cx, cy);
      const top = stack[0] ?? null;
      const topIsCanvas = top === canvas;
      const canvasZ = Number.parseFloat(canvas.style.zIndex || "0") || 0;

      let stackingOk = true;
      for (const frame of frames) {
        const fr = frame.getBoundingClientRect();
        if (cx < fr.left || cx > fr.right || cy < fr.top || cy > fr.bottom) continue;
        const frameZ = Number.parseFloat(frame.style.zIndex || "0") || 0;
        if (frameZ > canvasZ) {
          stackingOk = false;
        } else if (frameZ === canvasZ) {
          // Same z-index: later DOM sibling paints on top. Violation if the frame follows the canvas.
          const rel = frame.compareDocumentPosition(canvas);
          if ((rel & Node.DOCUMENT_POSITION_PRECEDING) !== 0) stackingOk = false;
        }
      }

      if (!topIsCanvas || !stackingOk) {
        const topEl = top as HTMLElement | null;
        violations.push(
          `slot=${canvas.getAttribute("data-canvas-slot")} point=(${Math.round(cx)},${Math.round(cy)}) ` +
            `top=${topEl?.tagName ?? "NONE"}[${topEl?.getAttribute?.("data-testid") ?? ""}] ` +
            `topIsCanvas=${topIsCanvas} stackingOk=${stackingOk} canvasZ=${canvasZ}`,
        );
      }
    }

    return { visibleCanvases, violations };
  });
}

async function findVisiblePageClip(page: Page): Promise<{
  readonly pageIndex: number;
  readonly clip: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
} | null> {
  return page.evaluate(() => {
    const h = window.__DOC_ENGINE_HARNESS__;
    const stage = document.querySelector<HTMLElement>('[data-testid="editor-stage"]');
    const stageRect = stage?.getBoundingClientRect();
    if (!h || !stageRect) return null;
    let best: {
      pageIndex: number;
      clip: { x: number; y: number; width: number; height: number };
      area: number;
    } | null = null;
    for (const visible of h.getVisibleLayoutSlice()) {
      const r = visible.screenRect;
      const left = Math.max(r.left, stageRect.left, 0);
      const top = Math.max(r.top, stageRect.top, 0);
      const right = Math.min(r.left + r.width, stageRect.right, window.innerWidth);
      const bottom = Math.min(r.top + r.height, stageRect.bottom, window.innerHeight);
      const width = right - left;
      const height = bottom - top;
      if (width < 80 || height < 80) continue;
      const area = width * height;
      if (!best || area > best.area) {
        best = {
          pageIndex: visible.pageIndex,
          clip: { x: left + 2, y: top + 2, width: width - 4, height: height - 4 },
          area,
        };
      }
    }
    return best ? { pageIndex: best.pageIndex, clip: best.clip } : null;
  });
}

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
      const occlusion = await probeCanvasOcclusion(page);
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
        screenshotBytes: sample.screenshotBytes,
        stats: sample.stats,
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
