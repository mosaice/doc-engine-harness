import type { HeaderFooterSubflowSessionManager } from "../src/l1-input/index.ts";
import type { LayoutSnapshot, PageBox } from "../src/l8-layout/index.ts";
import type { PlacementStack } from "../src/l9-view/index.ts";
import type {
  MountedCanvasDiagnostic,
  PipelineTraceSnapshot,
  VisiblePageLayoutDump,
} from "./harness-contracts.ts";
import {
  assignCanvasPoolSlots,
  computePageFrameMetrics,
  DEFAULT_CANVAS_PAD_X,
  DEFAULT_CANVAS_POOL_SIZE,
  DEFAULT_OVERSCAN_PAGES,
  findVisiblePageWindow,
  mapClientPointToPage,
  type StagePointMapping,
} from "./stage-geometry.ts";
import { pageFrameTestId, TEST_IDS } from "./test-ids.ts";

const MIN_CANVAS_POOL_SIZE = 3;
const MAX_CANVAS_POOL_SIZE = 10;
export const VIEWPORT_SCROLL_PAD_PX = 28;

export interface CanvasPoolSlot {
  readonly slotIndex: number;
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D | null;
  pageIndex: number | null;
  lastWidthPx: number;
  lastHeightPx: number;
  lastDpr: number;
}

function sampleCanvasPixelRatios(
  slot: CanvasPoolSlot,
  page: PageBox | undefined,
  cropTop: number,
): {
  readonly lineBoxInkRatio?: number;
  readonly lineBoxInkSamples?: number;
  readonly marginBgRatio?: number;
} {
  const ctx = slot.ctx;
  if (!ctx || !page || slot.canvas.width === 0 || slot.canvas.height === 0) {
    return {};
  }
  try {
    const scaleX = slot.canvas.width / Math.max(1, page.pageWidth);
    const scaleY = slot.canvas.height / Math.max(1, slot.lastHeightPx);

    // 1) Sample clean margin strip (left margin at midpoint Y)
    let marginBgRatio: number | undefined;
    const marginW = Math.max(2, Math.floor(Math.min(page.marginLeft * 0.6, 20) * scaleX));
    const marginH = Math.max(2, Math.floor(Math.min(40, slot.lastHeightPx * 0.25) * scaleY));
    const marginX = Math.max(0, Math.floor(4 * scaleX));
    const marginY = Math.max(
      0,
      Math.floor(Math.min(slot.canvas.height - marginH, slot.canvas.height * 0.4)),
    );
    if (marginX + marginW <= slot.canvas.width && marginY + marginH <= slot.canvas.height) {
      const data = ctx.getImageData(marginX, marginY, marginW, marginH).data;
      let brightCount = 0;
      const total = data.length / 4;
      for (let i = 0; i < data.length; i += 4) {
        const lum = 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
        if (lum > 240) brightCount += 1;
      }
      if (total > 0) marginBgRatio = brightCount / total;
    }

    // 2) Strict body-text ink: sample ONLY inside glyph fragment spans of pure text lines
    //    (no list markers, no repeated table headers, no dynamic atoms, no float/table overlap).
    const MAX_INK_LINES = 5;
    const intersects = (
      a: { x: number; y: number; width: number; height: number },
      b: { x: number; y: number; width: number; height: number },
    ): boolean =>
      a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
    const obstacles: Array<{ x: number; y: number; width: number; height: number }> = [
      ...page.floats.map((f) => ({ x: f.x, y: f.y, width: f.width, height: f.height })),
      ...(page.tableCells ?? []).map((c) => ({
        x: c.x,
        y: c.y,
        width: c.width,
        height: c.height,
      })),
    ];
    const lineRatios: number[] = [];
    for (const line of page.lines) {
      if (lineRatios.length >= MAX_INK_LINES) break;
      if (line.listMarkerText || line.isRepeatedTableHeader) continue;
      if (line.fragments.some((f) => f.isDynamicField)) continue;
      const glyphFragments = line.fragments.filter((f) => f.text.trim().length > 0 && f.width > 0);
      if (glyphFragments.length === 0) continue;
      const lineRect = { x: line.x, y: line.y, width: line.width, height: line.height };
      if (obstacles.some((o) => intersects(lineRect, o))) continue;

      const sy0 = Math.max(0, Math.floor((line.y - cropTop) * scaleY));
      const sy1 = Math.min(
        slot.canvas.height,
        Math.ceil((line.y + line.height - cropTop) * scaleY),
      );
      if (sy1 - sy0 < 2) continue;
      let inkPixels = 0;
      let totalPixels = 0;
      for (const frag of glyphFragments) {
        const sx0 = Math.max(0, Math.floor(frag.x * scaleX));
        const sx1 = Math.min(slot.canvas.width, Math.ceil((frag.x + frag.width) * scaleX));
        if (sx1 - sx0 < 1) continue;
        const data = ctx.getImageData(sx0, sy0, sx1 - sx0, sy1 - sy0).data;
        for (let i = 0; i < data.length; i += 4) {
          if ((data[i + 3] ?? 0) <= 128) continue;
          const lum = 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
          totalPixels += 1;
          if (lum < 140) inkPixels += 1;
        }
      }
      if (totalPixels > 0) lineRatios.push(inkPixels / totalPixels);
    }

    let lineBoxInkRatio: number | undefined;
    let lineBoxInkSamples: number | undefined;
    if (lineRatios.length > 0) {
      const sorted = [...lineRatios].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const median =
        sorted.length % 2 === 0
          ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
          : (sorted[mid] ?? 0);
      lineBoxInkRatio = median;
      lineBoxInkSamples = lineRatios.length;
    }

    return {
      ...(lineBoxInkRatio !== undefined ? { lineBoxInkRatio } : {}),
      ...(lineBoxInkSamples !== undefined ? { lineBoxInkSamples } : {}),
      ...(marginBgRatio !== undefined ? { marginBgRatio } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Owns the virtualized scrollable stage (`editor-stage`), page stack (`page-stack`),
 * lightweight per-page backdrop frames (`page-frame-${i}`), and bounded recycled `<canvas>` pool.
 */
export class ViewportPool {
  public readonly stage: HTMLDivElement;
  public readonly pageStack: HTMLDivElement;
  public readonly slots: readonly CanvasPoolSlot[];
  private readonly pageFrames: HTMLDivElement[] = [];
  private readonly resizeObserver: ResizeObserver | null;
  private readonly onScrollBound: () => void;

  public constructor(
    container: HTMLElement,
    requestedPoolSize: number | undefined,
    onViewportChanged: () => void,
  ) {
    const rawSize = requestedPoolSize ?? DEFAULT_CANVAS_POOL_SIZE;
    const poolSize = Number.isFinite(rawSize)
      ? Math.min(MAX_CANVAS_POOL_SIZE, Math.max(MIN_CANVAS_POOL_SIZE, Math.floor(rawSize)))
      : DEFAULT_CANVAS_POOL_SIZE;

    const stage = document.createElement("div");
    stage.setAttribute("data-testid", TEST_IDS.editorStage);
    stage.style.position = "relative";
    stage.style.overflow = "auto";
    stage.style.width = "100%";
    stage.style.height = "100%";
    stage.style.minHeight = "240px";
    stage.style.background = "#f1f5f9";
    stage.style.userSelect = "none";
    stage.style.touchAction = "none";
    stage.style.boxSizing = "border-box";
    container.appendChild(stage);
    this.stage = stage;

    const pageStack = document.createElement("div");
    pageStack.setAttribute("data-testid", TEST_IDS.pageStack);
    pageStack.style.position = "relative";
    pageStack.style.margin = "0 auto";
    pageStack.style.transformOrigin = "top center";
    stage.appendChild(pageStack);
    this.pageStack = pageStack;

    const slots: CanvasPoolSlot[] = [];
    for (let i = 0; i < poolSize; i += 1) {
      const c = document.createElement("canvas");
      c.setAttribute("data-canvas-slot", String(i));
      c.style.position = "absolute";
      c.style.top = "0";
      c.style.left = "0";
      c.style.display = "none";
      c.style.cursor = "text";
      c.style.pointerEvents = "auto";
      c.style.zIndex = "1";
      pageStack.appendChild(c);
      slots.push({
        slotIndex: i,
        canvas: c,
        ctx: c.getContext("2d"),
        pageIndex: null,
        lastWidthPx: 0,
        lastHeightPx: 0,
        lastDpr: 1,
      });
    }
    this.slots = slots;

    this.onScrollBound = () => onViewportChanged();
    stage.addEventListener("scroll", this.onScrollBound, { passive: true });
    this.resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => onViewportChanged()) : null;
    this.resizeObserver?.observe(stage);
  }

  public syncPageFrameDom(stack: PlacementStack): void {
    const needed = stack.placements.length;
    while (this.pageFrames.length < needed) {
      const idx = this.pageFrames.length;
      const frame = document.createElement("div");
      frame.setAttribute("data-testid", pageFrameTestId(idx));
      frame.setAttribute("data-page-index", String(idx));
      frame.style.position = "absolute";
      frame.style.background = "#ffffff";
      frame.style.border = "1px solid #cbd5e1";
      frame.style.boxShadow = "0 1px 4px rgba(15, 23, 42, 0.08)";
      frame.style.boxSizing = "border-box";
      frame.style.pointerEvents = "none";
      frame.style.zIndex = "0";
      this.pageStack.insertBefore(frame, this.slots[0]?.canvas ?? null);
      this.pageFrames.push(frame);
    }
    while (this.pageFrames.length > needed) {
      this.pageFrames.pop()?.remove();
    }

    this.pageStack.style.width = `${stack.totalCanvasWidth}px`;
    this.pageStack.style.height = `${stack.totalCanvasHeight}px`;

    for (let i = 0; i < needed; i += 1) {
      const metrics = computePageFrameMetrics(stack, i, DEFAULT_CANVAS_PAD_X);
      if (!metrics) continue;
      const frame = this.pageFrames[i]!;
      frame.style.left = `${metrics.left}px`;
      frame.style.top = `${metrics.top}px`;
      frame.style.width = `${metrics.width}px`;
      frame.style.height = `${metrics.height}px`;
    }
  }

  public assignVisibleSlots(
    stack: PlacementStack,
    onPaintSlot: (slot: CanvasPoolSlot, pageIndex: number) => void,
  ): void {
    const viewportH = this.stage.clientHeight || 800;
    const win = findVisiblePageWindow(
      stack,
      this.stage.scrollTop,
      viewportH,
      DEFAULT_OVERSCAN_PAGES,
    );
    const nextAssignments = assignCanvasPoolSlots(
      this.slots.map((s) => s.pageIndex),
      win,
    );
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i]!;
      const targetPage = nextAssignments[i] ?? null;
      slot.pageIndex = targetPage;
      if (targetPage === null) {
        slot.canvas.style.display = "none";
      } else {
        onPaintSlot(slot, targetPage);
      }
    }
  }

  public getStackRectAndScale(stack: PlacementStack): {
    readonly stackRect: { readonly left: number; readonly top: number; readonly width: number };
    readonly scale: number;
  } {
    const stackRect = this.pageStack.getBoundingClientRect();
    const logicalW = Math.max(1, stack.totalCanvasWidth);
    const scale = stackRect.width > 0 ? stackRect.width / logicalW : 1;
    return { stackRect, scale };
  }

  public mapClientPoint(
    stack: PlacementStack,
    clientX: number,
    clientY: number,
  ): StagePointMapping {
    const stackRect = this.pageStack.getBoundingClientRect();
    return mapClientPointToPage(stack, clientX, clientY, stackRect, DEFAULT_CANVAS_PAD_X);
  }

  public scrollToPage(stack: PlacementStack, pageIndex: number): boolean {
    const metrics = computePageFrameMetrics(stack, pageIndex, DEFAULT_CANVAS_PAD_X);
    if (!metrics) return false;
    this.stage.scrollTop = Math.max(0, metrics.top - VIEWPORT_SCROLL_PAD_PX);
    return true;
  }

  public ensureYVisible(y: number, lineHeight = 22): void {
    const viewTop = this.stage.scrollTop;
    const viewHeight = this.stage.clientHeight || 600;
    if (y < viewTop + VIEWPORT_SCROLL_PAD_PX) {
      this.stage.scrollTop = Math.max(0, y - VIEWPORT_SCROLL_PAD_PX);
    } else if (y + lineHeight > viewTop + viewHeight - VIEWPORT_SCROLL_PAD_PX) {
      this.stage.scrollTop = Math.max(0, y + lineHeight - viewHeight + VIEWPORT_SCROLL_PAD_PX);
    }
  }

  public getMountedCanvasDiagnostics(
    layout: LayoutSnapshot,
    stack: PlacementStack,
  ): readonly MountedCanvasDiagnostic[] {
    return this.slots.map((slot) => {
      const page = slot.pageIndex !== null ? layout.pages[slot.pageIndex] : undefined;
      const pl = slot.pageIndex !== null ? stack.placements[slot.pageIndex] : undefined;
      const visible = slot.pageIndex !== null && slot.canvas.style.display !== "none";
      const ratios =
        visible && page && pl
          ? sampleCanvasPixelRatios(slot, page, pl.canonicalVisibleBounds.cropTop)
          : {};
      return {
        slotIndex: slot.slotIndex,
        pageIndex: slot.pageIndex,
        widthPx: slot.lastWidthPx,
        heightPx: slot.lastHeightPx,
        dpr: slot.lastDpr,
        visible,
        ...ratios,
      };
    });
  }

  public getHeaderFooterBandScreenRect(
    stack: PlacementStack,
    subflowManager: HeaderFooterSubflowSessionManager,
    pageIndex: number,
    slot: "header" | "footer",
  ): {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  } | null {
    const metrics = computePageFrameMetrics(stack, pageIndex, DEFAULT_CANVAS_PAD_X);
    const pl = stack.placements[pageIndex];
    if (!metrics || !pl?.showHeaderFooter) return null;
    const bands = subflowManager.layoutPageBands(pageIndex);
    const band = slot === "header" ? bands.header : bands.footer;
    const { stackRect, scale } = this.getStackRectAndScale(stack);
    return {
      left: stackRect.left + (metrics.left + band.x) * scale,
      top: stackRect.top + (metrics.top + (band.y - metrics.cropTop)) * scale,
      width: band.width * scale,
      height: band.height * scale,
    };
  }

  public getFloatObstacleScreenRect(
    stack: PlacementStack,
    layout: LayoutSnapshot,
    pageIndex: number,
    floatId?: string,
  ): {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
    readonly floatId: string;
  } | null {
    const page = layout.pages[pageIndex];
    const metrics = computePageFrameMetrics(stack, pageIndex, DEFAULT_CANVAS_PAD_X);
    if (!page || !metrics || page.floats.length === 0) return null;
    const fl = floatId ? page.floats.find((f) => f.id === floatId) : page.floats[0];
    if (!fl) return null;
    const { stackRect, scale } = this.getStackRectAndScale(stack);
    return {
      left: stackRect.left + (metrics.left + fl.x) * scale,
      top: stackRect.top + (metrics.top + (fl.y - metrics.cropTop)) * scale,
      width: fl.width * scale,
      height: fl.height * scale,
      floatId: fl.id,
    };
  }

  public getVisibleLayoutSlice(
    stack: PlacementStack,
    layout: LayoutSnapshot,
    subflowManager: HeaderFooterSubflowSessionManager,
    latestTrace: PipelineTraceSnapshot | undefined,
  ): readonly VisiblePageLayoutDump[] {
    const { stackRect, scale } = this.getStackRectAndScale(stack);
    const win = findVisiblePageWindow(
      stack,
      this.stage.scrollTop,
      this.stage.clientHeight || 800,
      0,
    );
    const out: VisiblePageLayoutDump[] = [];
    for (let i = win.firstVisible; i <= win.lastVisible; i += 1) {
      const page = layout.pages[i];
      const metrics = computePageFrameMetrics(stack, i, DEFAULT_CANVAS_PAD_X);
      if (!page || !metrics) continue;
      const bands = subflowManager.layoutPageBands(i);
      const traceStatus =
        latestTrace?.pageTraces.find((t) => t.pageIndex === i)?.status ?? "reflowed";
      out.push({
        pageIndex: i,
        status: traceStatus,
        lineCount: page.lines.length,
        floatIds: page.floats.map((f) => f.id),
        headerPresent: bands.header.lines.length > 0,
        footerPresent: bands.footer.lines.length > 0,
        screenRect: {
          left: stackRect.left + metrics.left * scale,
          top: stackRect.top + metrics.top * scale,
          width: metrics.width * scale,
          height: metrics.height * scale,
        },
      });
    }
    return out;
  }

  public destroy(): void {
    this.resizeObserver?.disconnect();
    this.stage.removeEventListener("scroll", this.onScrollBound);
    this.stage.remove();
  }
}
