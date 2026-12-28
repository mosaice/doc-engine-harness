import type { Page } from "@playwright/test";
import {
  heatmapCellTestId,
  overlayToggleTestId,
  TEST_IDS,
  toolbarBtnTestId,
} from "../host/test-ids.ts";
import { expect, test } from "./fixtures.ts";
import { countChangedPixels } from "./png-probe.ts";

async function visiblePageClip(page: Page): Promise<{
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

async function probeAllVisibleCanvasOcclusion(page: Page): Promise<{
  readonly visibleCanvases: number;
  readonly violations: readonly string[];
}> {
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

      const top = document.elementsFromPoint(cx, cy)[0] ?? null;
      const topIsCanvas = top === canvas;
      const canvasZ = Number.parseFloat(canvas.style.zIndex || "0") || 0;
      let stackingOk = true;
      for (const frame of frames) {
        const fr = frame.getBoundingClientRect();
        if (cx < fr.left || cx > fr.right || cy < fr.top || cy > fr.bottom) continue;
        const frameZ = Number.parseFloat(frame.style.zIndex || "0") || 0;
        if (frameZ > canvasZ) stackingOk = false;
        else if (
          frameZ === canvasZ &&
          (frame.compareDocumentPosition(canvas) & Node.DOCUMENT_POSITION_PRECEDING) !== 0
        ) {
          stackingOk = false;
        }
      }
      if (!topIsCanvas || !stackingOk) {
        const topEl = top as HTMLElement | null;
        violations.push(
          `slot=${canvas.getAttribute("data-canvas-slot")} top=${topEl?.tagName ?? "NONE"} topIsCanvas=${topIsCanvas} stackingOk=${stackingOk}`,
        );
      }
    }
    return { visibleCanvases, violations };
  });
}

test.describe("@deep Cross-Page Drag, Comments, Whitespace Crop & Architecture Lab", () => {
  test("cross-page drag selection, comment jump, and whitespace crop hit-testing @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    const tplSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.templateSelect).selectOption("report");
    await harness.waitForRenderBump(page, tplSeq);

    const reportPageCount = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getPageCount() ?? 0,
    );
    expect(reportPageCount).toBeGreaterThanOrEqual(3);

    // Position viewport so Page 1 bottom and Page 2 top straddle the visible screen
    const crossPoints = await page.evaluate(() => {
      const h = window.__DOC_ENGINE_HARNESS__;
      const stage = document.querySelector(`[data-testid="${"editor-stage"}"]`);
      if (!h || !stage) return null;
      const pages = h.getVisibleLayoutSlice();
      if (pages.length < 1) return null;
      // Scroll to near bottom of page 0
      const p0 = pages[0];
      if (!p0) return null;
      stage.scrollTop = Math.max(0, Math.round(p0.screenRect.height * 0.72));
      return true;
    });
    expect(crossPoints).toBe(true);
    await harness.waitForIdle();

    // Find a valid caret point on Page 1 (top half of viewport) and Page 2 (bottom half of viewport)
    const dragEndpoints = await page.evaluate(() => {
      const h = window.__DOC_ENGINE_HARNESS__;
      if (!h) return null;
      const stage = document.querySelector(`[data-testid="${"editor-stage"}"]`);
      const bounds = stage?.getBoundingClientRect() ?? {
        left: 0,
        top: 80,
        right: window.innerWidth,
        bottom: window.innerHeight,
      };
      const stageH = bounds.bottom - bounds.top;
      let startRect: { left: number; top: number; height: number; pos: number } | null = null;
      let endRect: { left: number; top: number; height: number; pos: number } | null = null;

      for (let pos = 1; pos < 1200; pos += 3) {
        const r = h.getCaretScreenRect("body", pos);
        if (!r || r.height <= 4) continue;
        if (!startRect && r.top >= bounds.top + 8 && r.top <= bounds.top + stageH * 0.42) {
          startRect = r;
        }
        if (
          startRect &&
          r.top >= bounds.top + stageH * 0.58 &&
          r.top + r.height <= bounds.bottom - 8
        ) {
          endRect = r;
          break;
        }
      }
      if (!startRect || !endRect) return null;
      return { startRect, endRect };
    });
    expect(
      dragEndpoints,
      "Expected caret endpoints across the Page 1 / Page 2 boundary",
    ).not.toBeNull();
    const { startRect, endRect } = dragEndpoints!;

    // Drag selection physically across the page boundary
    await page.mouse.move(startRect.left + 2, startRect.top + startRect.height / 2);
    await page.mouse.down();
    await page.mouse.move(endRect.left + 2, endRect.top + endRect.height / 2, { steps: 10 });
    await page.mouse.up();
    await harness.waitForIdle();

    const sel = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getSelectionSummary() ?? null,
    );
    expect(sel).not.toBeNull();
    expect(sel!.kind).toBe("text");
    expect(sel!.anchor).not.toBe(sel!.head);
    expect(Math.abs(sel!.head - sel!.anchor)).toBeGreaterThan(5);
    const selectionStart = Math.min(sel!.anchor, sel!.head);
    const selectionEnd = Math.max(sel!.anchor, sel!.head);

    // Create a Comment through the real toolbar button -> inlineAnnotationBar -> card
    const addCommentBtn = page.getByTestId(toolbarBtnTestId("add_comment"));
    await expect(addCommentBtn).toBeVisible();
    await expect(addCommentBtn).toBeEnabled();
    await addCommentBtn.click();
    await expect(page.getByTestId(TEST_IDS.inlineAnnotationBar)).toBeVisible();
    await page.getByTestId(TEST_IDS.inlineAnnotationInput).fill("Cross-page review comment");
    const annSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.inlineAnnotationConfirm).click();
    await harness.waitForRenderBump(page, annSeq);

    const card = page.locator('[data-testid^="annotation-card-"]').first();
    await expect(card).toBeVisible();
    await expect(card).toContainText("Cross-page review comment");
    await expect(page.getByTestId(TEST_IDS.annotationsPanel)).toBeVisible();

    // Scroll away to the last page, then click the annotation card to jump back to the range
    await harness.scrollToPage(page, reportPageCount - 1);
    const pagesBeforeJump = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getVisibleLayoutSlice().map((p) => p.pageIndex) ?? [],
    );
    expect(pagesBeforeJump).not.toContain(0);

    await card.click();
    await harness.waitForIdle();

    const afterJump = await page.evaluate(() => {
      const h = window.__DOC_ENGINE_HARNESS__;
      return {
        visiblePages: h?.getVisibleLayoutSlice().map((p) => p.pageIndex) ?? [],
        selection: h?.getSelectionSummary() ?? null,
      };
    });
    expect(afterJump.visiblePages).toContain(0);
    expect(afterJump.selection).not.toBeNull();
    expect(afterJump.selection!.anchor).toBe(selectionStart);
    expect(afterJump.selection!.head).toBe(selectionEnd);

    // Toggle Crop Whitespace (real command id: crop_whitespace) and verify 3-way hit-test on Page 2
    const cropBtn = page.getByTestId(toolbarBtnTestId("crop_whitespace"));
    await expect(cropBtn).toBeVisible();
    await expect(cropBtn).toBeEnabled();
    const cropSeq = await harness.getRenderSeq();
    await cropBtn.click();
    await harness.waitForRenderBump(page, cropSeq);
    await expect(cropBtn).toHaveAttribute("aria-pressed", "true");

    await harness.scrollToPage(page, 1);
    const p2Pos = await page.evaluate(() => {
      const h = window.__DOC_ENGINE_HARNESS__;
      const stage = document.querySelector('[data-testid="editor-stage"]');
      const bounds = stage?.getBoundingClientRect();
      if (!h || !bounds) return null;
      for (let pos = 100; pos < 900; pos += 2) {
        const r = h.getCaretScreenRect("body", pos);
        if (
          r &&
          r.height > 4 &&
          r.left >= bounds.left + 2 &&
          r.left <= bounds.right - 4 &&
          r.top >= bounds.top + 8 &&
          r.top + r.height <= bounds.bottom - 8
        ) {
          return pos;
        }
      }
      return null;
    });
    expect(p2Pos, "Expected a visible caret position on cropped Page 2").not.toBeNull();
    const clicked = await harness.probeClickAndVerify(page, "body", p2Pos!, { typeChar: "W" });
    expect(clicked.actualSelectionAfterClick?.head).toBe(p2Pos);
    const textAfterCropClick = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(textAfterCropClick).toContain("W");

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });

  test("Architecture Lab X-Ray heatmap, waist inspector, overlays, time-travel read-only guard, and Dual-Canvas OT Lab @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    // Switch to Architecture Lab -> X-Ray
    await page.getByTestId(TEST_IDS.modeSwitchArchLab).click();
    await expect(page.getByTestId(TEST_IDS.archViewXray)).toBeVisible();
    await page.getByTestId(TEST_IDS.archViewXray).click();
    await expect(page.getByTestId(TEST_IDS.xrayPanel)).toBeVisible();

    // Load stress_167_floats and type 1 character on Page 1
    const stressSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.templateSelect).selectOption("stress_167_floats");
    await harness.waitForRenderBump(page, stressSeq);

    await harness.scrollToPage(page, 0);
    await harness.probeClickAndVerify(page, "body", 2, { typeChar: "Q" });

    // Verify heatmap strip renders 65+ cells and clicking cell 40 scrolls to Page 41
    await expect(page.getByTestId(TEST_IDS.xrayHeatmapStrip)).toBeVisible();
    const cellCount = await page.locator('[data-testid^="heatmap-cell-"]').count();
    expect(cellCount).toBeGreaterThanOrEqual(65);

    await page.getByTestId(heatmapCellTestId(40)).click();
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            (window.__DOC_ENGINE_HARNESS__?.getVisibleLayoutSlice() ?? []).some(
              (p) => p.pageIndex === 40,
            ),
          ),
        { timeout: 5_000, message: "Clicking heatmap cell 40 must scroll Page 41 into view" },
      )
      .toBe(true);
    await harness.waitForIdle();

    // Waist inspector & L4 seal summary
    const waistText = await page.getByTestId(TEST_IDS.xrayWaistInspector).innerText();
    expect(waistText.toLowerCase()).toContain("replace");
    await expect(page.getByTestId(TEST_IDS.xraySealSummary)).toBeVisible();

    // Canvas is not occluded by page frames before we toggle overlays
    const preOcclusion = await probeAllVisibleCanvasOcclusion(page);
    expect(preOcclusion.visibleCanvases).toBeGreaterThan(0);
    expect(preOcclusion.violations).toEqual([]);

    // Baseline composited screenshot of the visible page region
    const overlayClip = await visiblePageClip(page);
    expect(overlayClip).not.toBeNull();
    const beforePng = await page.screenshot({ clip: overlayClip!.clip, type: "png" });

    // Toggle all 5 canvas layout overlays: each click must flip the host flag AND aria-pressed
    const overlayKeys = [
      "showPageReuseBadges",
      "showLineBoxes",
      "showFloatObstacles",
      "showDynamicAtoms",
      "showSubflowRegions",
    ] as const;
    const readOverlayFlag = (key: (typeof overlayKeys)[number]) =>
      page.evaluate((k) => {
        const overlays = window.__DOC_ENGINE_HARNESS__?.getDebugOverlays?.();
        if (!overlays) return null;
        return overlays[k as keyof typeof overlays];
      }, key);

    for (const key of overlayKeys) {
      const toggle = page.getByTestId(overlayToggleTestId(key));
      await expect(toggle).toBeVisible();
      const beforeFlag = await readOverlayFlag(key);
      expect(beforeFlag, `Host must expose overlay state for ${key}`).not.toBeNull();
      await expect(toggle).toHaveAttribute("aria-pressed", beforeFlag ? "true" : "false");
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", beforeFlag ? "false" : "true");
      await expect
        .poll(() => readOverlayFlag(key), {
          message: `Host flag ${key} must flip after clicking its toggle`,
        })
        .toBe(!beforeFlag);
      await harness.waitForIdle();
    }

    // Ensure all 5 overlays are ON for the visual delta assertion
    for (const key of overlayKeys) {
      if ((await readOverlayFlag(key)) !== true) {
        await page.getByTestId(overlayToggleTestId(key)).click();
      }
      await expect.poll(() => readOverlayFlag(key)).toBe(true);
    }
    await harness.waitForIdle();

    // Real composited pixel delta: overlays must visibly change the rendered canvas
    const afterPng = await page.screenshot({ clip: overlayClip!.clip, type: "png" });
    const overlayDelta = countChangedPixels(beforePng, afterPng);
    expect(
      overlayDelta.changedPixels,
      `Enabling the 5 overlays must visibly change composited pixels: ${JSON.stringify(overlayDelta)}`,
    ).toBeGreaterThan(500);

    const overlaysVisibleViolations = (await probeAllVisibleCanvasOcclusion(page)).violations;
    expect(overlaysVisibleViolations).toEqual([]);

    // Time-travel read-only guard
    const textAtLive = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    await page.getByTestId(TEST_IDS.timeTravelPrev).click();
    await expect(page.getByTestId(TEST_IDS.timeTravelReadOnlyBanner)).toBeVisible();

    const textWhileScrubbing = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    await page.keyboard.type("BLOCKED_WHILE_SCRUBBING");
    await harness.waitForIdle();
    const textAfterBlockedType = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(textAfterBlockedType).toBe(textWhileScrubbing);
    expect(textAfterBlockedType).not.toContain("BLOCKED_WHILE_SCRUBBING");

    // Return to live -> live typing resumes
    await page.getByTestId(TEST_IDS.timeTravelReturnLive).click();
    await expect(page.getByTestId(TEST_IDS.timeTravelReadOnlyBanner)).not.toBeVisible();
    const textResumed = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(textResumed).toBe(textAtLive);

    // Switch to Dual-Canvas OT Lab
    await page.getByTestId(TEST_IDS.archViewDualOt).click();
    await expect(page.getByTestId(TEST_IDS.otLabContainer)).toBeVisible();

    // Both peer canvases must be visible (not blanked by opaque page frames) with real composited ink
    const otOcclusion = await probeAllVisibleCanvasOcclusion(page);
    expect(otOcclusion.visibleCanvases).toBeGreaterThanOrEqual(2);
    expect(otOcclusion.violations).toEqual([]);

    for (const mountId of [TEST_IDS.otLabPeerAMount, TEST_IDS.otLabPeerBMount]) {
      const peerClip = await page.evaluate((id) => {
        const mount = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        const frame = mount?.querySelector<HTMLElement>('[data-testid="page-frame-0"]');
        if (!frame) return null;
        const r = frame.getBoundingClientRect();
        const left = Math.max(0, r.left);
        const top = Math.max(0, r.top);
        const right = Math.min(window.innerWidth, r.right);
        const bottom = Math.min(window.innerHeight, r.bottom);
        if (right - left < 60 || bottom - top < 60) return null;
        return { x: left + 2, y: top + 2, width: right - left - 4, height: bottom - top - 4 };
      }, mountId);
      expect(peerClip, `Expected visible page frame in ${mountId}`).not.toBeNull();
      const sample = await harness.sampleCompositedInk(page, peerClip!);
      expect(
        sample.stats.darkPixels,
        `Peer canvas ${mountId} must show real composited text ink: ${JSON.stringify(sample.stats)}`,
      ).toBeGreaterThan(200);
    }

    // Preset 1: out-of-order delivery -> rebase diff list -> CONVERGED
    await page.getByTestId(TEST_IDS.otLabPreset1).click();
    await expect
      .poll(
        async () => (await page.getByTestId(TEST_IDS.otLabFlightQueue).innerText()).trim().length,
      )
      .toBeGreaterThan(0);

    await page.getByTestId(TEST_IDS.otLabDeliverOutOfOrder).click();
    await page.getByTestId(TEST_IDS.otLabFlushAll).click();

    await expect(page.getByTestId(TEST_IDS.otLabConvergenceBadge)).toContainText(/converged/i);
    await expect
      .poll(
        async () =>
          (await page.getByTestId(TEST_IDS.otLabRebaseDiffList).innerText()).trim().length,
      )
      .toBeGreaterThan(0);

    // Preset 2: selective undo Peer A -> Peer B edit preserved & CONVERGED
    await page.getByTestId(TEST_IDS.otLabPreset2).click();
    await page.getByTestId(TEST_IDS.otLabFlushAll).click();
    await page.getByTestId(TEST_IDS.otLabUndoPeerA).click();
    await page.getByTestId(TEST_IDS.otLabFlushAll).click();
    await expect(page.getByTestId(TEST_IDS.otLabConvergenceBadge)).toContainText(/converged/i);

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });
});
