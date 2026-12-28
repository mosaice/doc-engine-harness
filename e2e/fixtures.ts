import fs from "node:fs";
import path from "node:path";
import { test as base, expect, type Page } from "@playwright/test";
import type {
  CaretScreenRect,
  DocEngineHarnessGlobal,
  MountedCanvasDiagnostic,
  PipelineTraceSnapshot,
  VisiblePageLayoutDump,
} from "../host/harness-contracts.ts";
import { pageFrameTestId, TEST_IDS } from "../host/test-ids.ts";
import {
  buildBoundedDiagnosticReport,
  type CollabStatusDiagnostic,
  type CoordinateProbeRecord,
  DIAGNOSTICS_ROOT_REL,
  type MountedCanvasWithPixels,
  sanitizeTestSlug,
  writeDiagnosticBundle,
} from "./harness-diagnostic-reporter.ts";
import type { CompositedRegionClip } from "./page-visual-probes.ts";
import { type CompositedInkStats, measureCompositedInk } from "./png-probe.ts";

export type { CompositedRegionClip } from "./page-visual-probes.ts";

export interface CanvasPixelSanity {
  readonly pageIndex: number | null;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly dpr: number;
  readonly visible: boolean;
  readonly lineBoxInkRatio: number;
  readonly lineBoxInkSamples: number;
  readonly marginBgRatio: number;
}

export interface CompositedInkSample {
  readonly clip: CompositedRegionClip;
  readonly screenshotBytes: number;
  readonly stats: CompositedInkStats;
}

export interface HarnessHelper {
  waitForHarnessReady(targetPage?: Page): Promise<void>;
  waitForIdle(targetPage?: Page): Promise<void>;
  waitForRenderBump(targetPage: Page, prevSeq: number): Promise<number>;
  getRenderSeq(targetPage?: Page): Promise<number>;
  scrollToPage(targetPage: Page, pageIndex: number): Promise<void>;
  sampleCanvasPixelSanity(targetPage?: Page): Promise<readonly CanvasPixelSanity[]>;
  sampleCompositedInk(
    targetPage: Page | undefined,
    clip: CompositedRegionClip,
  ): Promise<CompositedInkSample>;
  /** Forces every canvas overlapping `clip` to opacity 0 and returns how many were hidden. */
  hideCanvasesOverlapping(targetPage: Page, clip: CompositedRegionClip): Promise<number>;
  /** Restores the inline opacity of every canvas hidden by `hideCanvasesOverlapping`. */
  restoreHiddenCanvases(targetPage: Page): Promise<number>;
  recordCoordinateProbe(probe: CoordinateProbeRecord): void;
  probeClickAndVerify(
    targetPage: Page,
    zone: string,
    pos: number,
    options?: { readonly typeChar?: string },
  ): Promise<CoordinateProbeRecord>;
  getConsoleAndPageErrors(): readonly string[];
}

interface HarnessFixtures {
  harness: HarnessHelper;
  autoDiagnostics: undefined;
}

async function samplePageCanvasPixels(page: Page): Promise<readonly MountedCanvasWithPixels[]> {
  return page.evaluate(() => {
    const h = window.__DOC_ENGINE_HARNESS__;
    const diagList: readonly MountedCanvasDiagnostic[] = h ? h.getMountedCanvasDiagnostics() : [];
    const canvases = Array.from(document.querySelectorAll("canvas"));

    const sampleCanvas = (
      canvas: HTMLCanvasElement | undefined,
    ): { lineBoxInkRatio: number | null; marginBgRatio: number | null } => {
      if (!canvas || canvas.width <= 0 || canvas.height <= 0) {
        return { lineBoxInkRatio: null, marginBgRatio: null };
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return { lineBoxInkRatio: null, marginBgRatio: null };

      try {
        // Sample clean top-left paper margin region (e.g. 6..26px x 6..26px in backing pixels)
        const marginW = Math.max(1, Math.min(24, Math.floor(canvas.width * 0.08)));
        const marginH = Math.max(1, Math.min(24, Math.floor(canvas.height * 0.05)));
        const marginData = ctx.getImageData(4, 4, marginW, marginH).data;
        let lightCount = 0;
        const marginPixels = marginW * marginH;
        for (let i = 0; i < marginData.length; i += 4) {
          const r = marginData[i] ?? 255;
          const g = marginData[i + 1] ?? 255;
          const b = marginData[i + 2] ?? 255;
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          if (lum > 240) lightCount += 1;
        }
        const marginBgRatio = marginPixels > 0 ? lightCount / marginPixels : 0;

        // Sample central body band where LineBoxes render (10%..90% X, 8%..82% Y)
        const bodyX = Math.floor(canvas.width * 0.1);
        const bodyY = Math.floor(canvas.height * 0.08);
        const bodyW = Math.max(1, Math.floor(canvas.width * 0.8));
        const bodyH = Math.max(1, Math.floor(canvas.height * 0.74));
        const bodyData = ctx.getImageData(bodyX, bodyY, bodyW, bodyH).data;
        let darkCount = 0;
        let sampledCount = 0;
        // Stride by 4 pixels to keep sampling sub-millisecond on HiDPI canvases
        for (let i = 0; i < bodyData.length; i += 16) {
          const r = bodyData[i] ?? 255;
          const g = bodyData[i + 1] ?? 255;
          const b = bodyData[i + 2] ?? 255;
          const a = bodyData[i + 3] ?? 0;
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          if (a > 128 && lum < 140) darkCount += 1;
          sampledCount += 1;
        }
        const lineBoxInkRatio = sampledCount > 0 ? darkCount / sampledCount : 0;
        return {
          lineBoxInkRatio: Math.round(lineBoxInkRatio * 10000) / 10000,
          marginBgRatio: Math.round(marginBgRatio * 10000) / 10000,
        };
      } catch {
        return { lineBoxInkRatio: null, marginBgRatio: null };
      }
    };

    if (diagList.length > 0) {
      return diagList.slice(0, 10).map((entry, idx) => {
        const matchedCanvas =
          entry.pageIndex !== null
            ? ((document.querySelector(
                `[data-testid="page-frame-${entry.pageIndex}"] canvas`,
              ) as HTMLCanvasElement | null) ?? canvases[idx])
            : canvases[idx];
        const ratios = sampleCanvas(matchedCanvas ?? undefined);
        return {
          ...entry,
          // Trust the host's strict glyph-span sampler (body text ink only) when present.
          lineBoxInkRatio: entry.lineBoxInkRatio ?? ratios.lineBoxInkRatio,
          lineBoxInkSamples: entry.lineBoxInkSamples ?? 0,
          marginBgRatio: entry.marginBgRatio ?? ratios.marginBgRatio,
        };
      });
    }

    return canvases.slice(0, 10).map((canvas, idx) => {
      const ratios = sampleCanvas(canvas);
      const rect = canvas.getBoundingClientRect();
      return {
        slotIndex: idx,
        pageIndex: idx,
        widthPx: canvas.width,
        heightPx: canvas.height,
        dpr: window.devicePixelRatio || 1,
        visible: rect.width > 0 && rect.height > 0,
        lineBoxInkRatio: ratios.lineBoxInkRatio,
        marginBgRatio: ratios.marginBgRatio,
      };
    });
  });
}

async function capturePageDiagnosticState(page: Page): Promise<{
  readonly viewportAndMode: {
    readonly url: string;
    readonly activeElementTag: string;
    readonly activeMode: string;
    readonly activeZone: string;
    readonly pageCount: number;
    readonly renderSeq: number;
  };
  readonly mountedCanvases: readonly MountedCanvasWithPixels[];
  readonly visibleLayoutSlice: readonly VisiblePageLayoutDump[];
  readonly recentTransactions: readonly PipelineTraceSnapshot[];
  readonly collabStatus: CollabStatusDiagnostic | null;
}> {
  const mountedCanvases = await samplePageCanvasPixels(page);
  const snapshot = await page.evaluate(() => {
    const h: DocEngineHarnessGlobal | undefined = window.__DOC_ENGINE_HARNESS__;
    return {
      viewportAndMode: {
        url: window.location.href,
        activeElementTag: document.activeElement?.tagName ?? "NONE",
        activeMode: h ? h.getActiveMode() : "unavailable",
        activeZone: h ? h.getActiveZone() : "unavailable",
        pageCount: h ? h.getPageCount() : 0,
        renderSeq: h ? h.getRenderSeq() : 0,
      },
      visibleLayoutSlice: h ? h.getVisibleLayoutSlice().slice(0, 5) : [],
      recentTransactions: h ? h.getRecentTransactions().slice(-8) : [],
      collabStatus: h ? h.getCollabStatus() : null,
    };
  });
  return {
    ...snapshot,
    mountedCanvases,
  };
}

export const test = base.extend<HarnessFixtures>({
  harness: async ({ page, context }, use, testInfo) => {
    const errors: string[] = [];
    let lastProbe: CoordinateProbeRecord | null = null;
    const attachedPages = new WeakSet<Page>();

    const attachListeners = (p: Page): void => {
      if (attachedPages.has(p)) return;
      attachedPages.add(p);
      p.on("console", (msg) => {
        if (msg.type() === "error") {
          errors.push(`[console.error] ${msg.text()}`);
        }
      });
      p.on("pageerror", (err) => {
        errors.push(`[pageerror] ${err.message}`);
      });
    };

    for (const p of context.pages()) {
      attachListeners(p);
    }
    attachListeners(page);
    context.on("page", (newPage) => {
      attachListeners(newPage);
    });

    const waitForHarnessReady = async (targetPage: Page = page): Promise<void> => {
      await expect
        .poll(
          () =>
            targetPage.evaluate(() => typeof window.__DOC_ENGINE_HARNESS__?.isIdle === "function"),
          { timeout: 10_000, message: "Waiting for window.__DOC_ENGINE_HARNESS__ to mount" },
        )
        .toBe(true);
      await waitForIdle(targetPage);
    };

    const waitForIdle = async (targetPage: Page = page): Promise<void> => {
      await expect
        .poll(() => targetPage.evaluate(() => window.__DOC_ENGINE_HARNESS__?.isIdle() ?? false), {
          timeout: 10_000,
          message: "Waiting for harness isIdle() === true",
        })
        .toBe(true);
    };

    const getRenderSeq = async (targetPage: Page = page): Promise<number> => {
      return targetPage.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getRenderSeq() ?? 0);
    };

    const waitForRenderBump = async (targetPage: Page, prevSeq: number): Promise<number> => {
      await expect
        .poll(() => targetPage.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getRenderSeq() ?? 0), {
          timeout: 10_000,
          message: `Waiting for renderSeq > ${prevSeq}`,
        })
        .toBeGreaterThan(prevSeq);
      await waitForIdle(targetPage);
      return getRenderSeq(targetPage);
    };

    const scrollToPage = async (targetPage: Page, pageIndex: number): Promise<void> => {
      const frame = targetPage.getByTestId(pageFrameTestId(pageIndex));
      if ((await frame.count()) > 0) {
        await frame.scrollIntoViewIfNeeded();
      } else {
        await targetPage.evaluate(
          ({ stageId, idx }) => {
            const stage = document.querySelector(`[data-testid="${stageId}"]`);
            if (!stage) return;
            const totalPages = Math.max(1, window.__DOC_ENGINE_HARNESS__?.getPageCount() ?? 1);
            const ratio = idx / Math.max(1, totalPages - 1);
            stage.scrollTop = Math.round(
              ratio * Math.max(0, stage.scrollHeight - stage.clientHeight),
            );
          },
          { stageId: TEST_IDS.editorStage, idx: pageIndex },
        );
      }
      await waitForIdle(targetPage);
    };

    const sampleCanvasPixelSanity = async (
      targetPage: Page = page,
    ): Promise<readonly CanvasPixelSanity[]> => {
      const raw = await samplePageCanvasPixels(targetPage);
      return raw
        .filter((entry) => entry.visible)
        .map((entry) => ({
          pageIndex: entry.pageIndex,
          widthPx: entry.widthPx,
          heightPx: entry.heightPx,
          dpr: entry.dpr,
          visible: entry.visible,
          lineBoxInkRatio: entry.lineBoxInkRatio ?? 0,
          lineBoxInkSamples: entry.lineBoxInkSamples ?? 0,
          marginBgRatio: entry.marginBgRatio ?? 0,
        }));
    };

    const sampleCompositedInk = async (
      targetPage: Page | undefined,
      clip: CompositedRegionClip,
    ): Promise<CompositedInkSample> => {
      const target = targetPage ?? page;
      const rounded: CompositedRegionClip = {
        x: Math.round(clip.x),
        y: Math.round(clip.y),
        width: Math.max(1, Math.round(clip.width)),
        height: Math.max(1, Math.round(clip.height)),
      };
      const png = await target.screenshot({ clip: rounded, type: "png" });
      return {
        clip: rounded,
        screenshotBytes: png.length,
        stats: measureCompositedInk(png),
      };
    };

    const recordCoordinateProbe = (probe: CoordinateProbeRecord): void => {
      lastProbe = probe;
    };

    const flushCompositorFrame = async (targetPage: Page): Promise<void> => {
      await targetPage.evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          }),
      );
    };

    const hideCanvasesOverlapping = async (
      targetPage: Page,
      clip: CompositedRegionClip,
    ): Promise<number> => {
      const hidden = await targetPage.evaluate((region) => {
        let count = 0;
        for (const canvas of Array.from(document.querySelectorAll<HTMLCanvasElement>("canvas"))) {
          if (canvas.style.display === "none") continue;
          const rect = canvas.getBoundingClientRect();
          const overlapW =
            Math.min(rect.right, region.x + region.width) - Math.max(rect.left, region.x);
          const overlapH =
            Math.min(rect.bottom, region.y + region.height) - Math.max(rect.top, region.y);
          if (overlapW <= 0 || overlapH <= 0) continue;
          canvas.dataset.almaProbeSavedOpacity = canvas.style.opacity;
          canvas.style.opacity = "0";
          count += 1;
        }
        return count;
      }, clip);
      await flushCompositorFrame(targetPage);
      return hidden;
    };

    const restoreHiddenCanvases = async (targetPage: Page): Promise<number> => {
      const restored = await targetPage.evaluate(() => {
        let count = 0;
        for (const canvas of Array.from(
          document.querySelectorAll<HTMLCanvasElement>("canvas[data-alma-probe-saved-opacity]"),
        )) {
          canvas.style.opacity = canvas.dataset.almaProbeSavedOpacity ?? "";
          delete canvas.dataset.almaProbeSavedOpacity;
          count += 1;
        }
        return count;
      });
      await flushCompositorFrame(targetPage);
      return restored;
    };

    const probeClickAndVerify = async (
      targetPage: Page,
      zone: string,
      pos: number,
      options?: { readonly typeChar?: string },
    ): Promise<CoordinateProbeRecord> => {
      await waitForIdle(targetPage);
      const rect: CaretScreenRect | null = await targetPage.evaluate(
        ({ z, p }) => window.__DOC_ENGINE_HARNESS__?.getCaretScreenRect(z, p) ?? null,
        { z: zone, p: pos },
      );
      expect(rect, `Expected non-null getCaretScreenRect("${zone}", ${pos})`).not.toBeNull();
      if (!rect) {
        throw new Error(`getCaretScreenRect("${zone}", ${pos}) returned null`);
      }

      const clickX = rect.left + 1;
      const clickY = rect.top + rect.height / 2;
      await targetPage.mouse.click(clickX, clickY);
      await waitForIdle(targetPage);

      const postClick = await targetPage.evaluate((z) => {
        const h = window.__DOC_ENGINE_HARNESS__;
        return {
          activeTag: document.activeElement?.tagName ?? "NONE",
          selection: h ? h.getSelectionSummary() : null,
          text: h ? h.getDocumentText(z) : "",
        };
      }, zone);

      const probe: CoordinateProbeRecord = {
        expectedCaretRect: rect,
        clickedPoint: { x: clickX, y: clickY },
        actualSelectionAfterClick: postClick.selection,
        documentTextSnippet: postClick.text.slice(0, 200),
      };
      lastProbe = probe;

      expect(postClick.activeTag, "Hidden <textarea> must retain focus after canvas click").toBe(
        "TEXTAREA",
      );
      expect(postClick.selection?.head, "Selection head must match clicked token pos").toBe(pos);

      if (options?.typeChar) {
        const beforeText = postClick.text;
        const prevSeq = await getRenderSeq(targetPage);
        await targetPage.keyboard.type(options.typeChar);
        await waitForRenderBump(targetPage, prevSeq);
        const afterText = await targetPage.evaluate(
          (z) => window.__DOC_ENGINE_HARNESS__?.getDocumentText(z) ?? "",
          zone,
        );
        expect(afterText.length).toBeGreaterThan(beforeText.length);
        expect(afterText).toContain(options.typeChar);
        lastProbe = {
          ...probe,
          documentTextSnippet: afterText.slice(0, 200),
        };
      }

      return lastProbe;
    };

    const helper: HarnessHelper = {
      waitForHarnessReady,
      waitForIdle,
      waitForRenderBump,
      getRenderSeq,
      scrollToPage,
      sampleCanvasPixelSanity,
      sampleCompositedInk,
      hideCanvasesOverlapping,
      restoreHiddenCanvases,
      recordCoordinateProbe,
      probeClickAndVerify,
      getConsoleAndPageErrors: () => [...errors],
    };

    await use(helper);

    // Self-repair diagnostic capture on failure BEFORE pages close
    if (testInfo.status !== testInfo.expectedStatus && testInfo.status !== "skipped") {
      const rootDir = process.cwd();
      const slug = sanitizeTestSlug(testInfo.title);
      const outDir = path.join(rootDir, DIAGNOSTICS_ROOT_REL, slug);
      fs.mkdirSync(outDir, { recursive: true });

      const openPages = context.pages().filter((p) => !p.isClosed());
      const screenshotRelPaths: string[] = [];

      for (let idx = 0; idx < openPages.length; idx += 1) {
        const p = openPages[idx];
        if (!p) continue;
        const shotFile = `failure-tab-${idx}.png`;
        const shotAbs = path.join(outDir, shotFile);
        try {
          await p.screenshot({ path: shotAbs, fullPage: false, timeout: 4000 });
          screenshotRelPaths.push(`${DIAGNOSTICS_ROOT_REL}/${slug}/${shotFile}`);
        } catch {
          // Page may already be crashing or closing
        }
      }

      const primaryPage = openPages[0];
      let capturedState: Awaited<ReturnType<typeof capturePageDiagnosticState>> | null = null;
      if (primaryPage) {
        try {
          capturedState = await capturePageDiagnosticState(primaryPage);
        } catch {
          capturedState = null;
        }
      }

      const report = buildBoundedDiagnosticReport({
        testTitle: testInfo.title,
        file: path.relative(rootDir, testInfo.file),
        errorMessage: testInfo.error?.message ?? `Failed with status '${testInfo.status}'`,
        errorStackSnippet: testInfo.error?.stack ?? "",
        viewportAndMode: capturedState?.viewportAndMode ?? {
          url: primaryPage ? primaryPage.url() : "closed",
          activeElementTag: "unavailable",
          activeMode: "unavailable",
          activeZone: "unavailable",
          pageCount: 0,
          renderSeq: 0,
        },
        mountedCanvases: capturedState?.mountedCanvases ?? [],
        coordinateProbe: lastProbe,
        visibleLayoutSlice: capturedState?.visibleLayoutSlice ?? [],
        recentTransactions: capturedState?.recentTransactions ?? [],
        collabStatus: capturedState?.collabStatus ?? null,
        consoleAndPageErrors: errors,
        screenshots: screenshotRelPaths,
      });

      const reportAbs = writeDiagnosticBundle(rootDir, slug, report);
      await testInfo.attach("agent-diagnostic-report", {
        path: reportAbs,
        contentType: "application/json",
      });
    }
  },
  autoDiagnostics: [
    async ({ harness }, use) => {
      void harness;
      await use(undefined);
    },
    { auto: true },
  ],
});

export { expect };
