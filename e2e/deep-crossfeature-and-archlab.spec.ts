import {
  heatmapCellTestId,
  overlayToggleTestId,
  TEST_IDS,
  toolbarBtnTestId,
} from "../host/test-ids.ts";
import { expect, test } from "./fixtures.ts";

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
        if (startRect && r.top >= bounds.top + stageH * 0.58 && r.top + r.height <= bounds.bottom - 8) {
          endRect = r;
          break;
        }
      }
      if (!startRect || !endRect) return null;
      return { startRect, endRect };
    });

    if (dragEndpoints) {
      const { startRect, endRect } = dragEndpoints;
      await page.mouse.move(startRect.left + 2, startRect.top + startRect.height / 2);
      await page.mouse.down();
      await page.mouse.move(endRect.left + 2, endRect.top + endRect.height / 2, { steps: 10 });
      await page.mouse.up();
      await harness.waitForIdle();

      const sel = await page.evaluate(
        () => window.__DOC_ENGINE_HARNESS__?.getSelectionSummary() ?? null,
      );
      expect(sel).not.toBeNull();
      expect(sel?.anchor).not.toBe(sel?.head);
      expect(Math.abs((sel?.head ?? 0) - (sel?.anchor ?? 0))).toBeGreaterThan(5);

      // Add a Comment via inlineAnnotationBar
      if (await page.getByTestId(TEST_IDS.inlineAnnotationBar).isVisible()) {
        const annSeq = await harness.getRenderSeq();
        await page.getByTestId(TEST_IDS.inlineAnnotationInput).fill("Cross-page review comment");
        await page.getByTestId(TEST_IDS.inlineAnnotationConfirm).click();
        await harness.waitForRenderBump(page, annSeq);

        // Open annotations panel, scroll away, click annotation card to jump back
        await page.getByTestId(TEST_IDS.btnToggleAnnotations).click();
        await expect(page.getByTestId(TEST_IDS.annotationsPanel)).toBeVisible();

        const pageCount = await page.evaluate(
          () => window.__DOC_ENGINE_HARNESS__?.getPageCount() ?? 1,
        );
        await harness.scrollToPage(page, pageCount - 1);

        const firstCard = page.locator('[data-testid^="annotation-card-"]').first();
        await expect(firstCard).toBeVisible();
        await firstCard.click();
        await harness.waitForIdle();

        const visibleAfterJump = await page.evaluate(
          () =>
            window.__DOC_ENGINE_HARNESS__?.getVisibleLayoutSlice().map((p) => p.pageIndex) ?? [],
        );
        expect(visibleAfterJump.some((idx) => idx <= 1)).toBe(true);
      }
    }

    // Toggle Crop Whitespace (hide_page_whitespace) and verify 3-way hit-test on Page 2
    const cropBtn = page.getByTestId(toolbarBtnTestId("hide_page_whitespace"));
    if (await cropBtn.isVisible()) {
      const cropSeq = await harness.getRenderSeq();
      await cropBtn.click();
      await harness.waitForRenderBump(page, cropSeq);

      await harness.scrollToPage(page, 1);
      const p2Pos = await page.evaluate(() => {
        const h = window.__DOC_ENGINE_HARNESS__;
        if (!h) return null;
        const vh = window.innerHeight;
        for (let pos = 100; pos < 900; pos += 2) {
          const r = h.getCaretScreenRect("body", pos);
          if (r && r.height > 4 && r.top >= 80 && r.top <= vh - 80) {
            return pos;
          }
        }
        return null;
      });
      if (p2Pos !== null) {
        await harness.probeClickAndVerify(page, "body", p2Pos, { typeChar: "W" });
      }
    }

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

    // Waist inspector & L4 seal summary
    const waistText = await page.getByTestId(TEST_IDS.xrayWaistInspector).innerText();
    expect(waistText.toLowerCase()).toContain("replace");
    await expect(page.getByTestId(TEST_IDS.xraySealSummary)).toBeVisible();

    // Toggle all 5 canvas layout overlays with 0 console errors
    const overlayKeys = [
      "showPageReuseBadges",
      "showLineBoxes",
      "showFloatObstacles",
      "showDynamicAtoms",
      "showSubflowRegions",
    ];
    for (const key of overlayKeys) {
      const toggle = page.getByTestId(overlayToggleTestId(key));
      await expect(toggle).toBeVisible();
      await toggle.click();
    }
    await harness.waitForIdle();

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
