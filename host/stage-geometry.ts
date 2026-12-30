import type { TraceStepSummary } from "../src/l1-input/index.ts";
import type { LayoutSnapshot, PageBox } from "../src/l8-layout/index.ts";
import { computePageLeft, type PlacementStack } from "../src/l9-view/index.ts";
import type {
  PageReuseStatus,
  PageTraceEntry,
  PipelineTraceSnapshot,
  SealStageSummary,
} from "./harness-contracts.ts";
import type { SurfaceZone } from "./types.ts";

export type PageFloatBox = PageBox["floats"][number];

export const DEFAULT_CANVAS_POOL_SIZE = 7;
export const DEFAULT_OVERSCAN_PAGES = 2;
export const MAX_CANVAS_BACKING_HEIGHT_PX = 16384;
export const DEFAULT_CANVAS_PAD_X = 24;

export interface VisiblePageWindow {
  readonly firstVisible: number;
  readonly lastVisible: number;
  readonly startIndex: number;
  readonly endIndex: number;
}

export interface PageFrameMetrics {
  readonly pageIndex: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly cropTop: number;
  readonly cropBottom: number;
  readonly showHeaderFooter: boolean;
}

export interface StagePointMapping {
  readonly pageIndex: number;
  readonly pageLocalX: number;
  readonly pageLocalY: number;
  readonly logicalX: number;
  readonly logicalY: number;
  readonly inInterPageGap: boolean;
}

/**
 * Pure helper computing unified CSS frame geometry for a page inside the stage stack.
 * Honors `hidePageWhitespace` cropped height AND per-page `pageWidth` horizontal centering.
 */
export function computePageFrameMetrics(
  stack: PlacementStack,
  pageIndex: number,
  horizontalPad = DEFAULT_CANVAS_PAD_X,
): PageFrameMetrics | null {
  const pl = stack.placements[pageIndex];
  if (!pl) return null;
  const width = pl.page.pageWidth;
  const left = computePageLeft(stack, width, horizontalPad);
  return {
    pageIndex,
    left,
    top: pl.displayOffsetY,
    width,
    height: pl.canonicalVisibleBounds.visibleHeight,
    cropTop: pl.canonicalVisibleBounds.cropTop,
    cropBottom: pl.canonicalVisibleBounds.cropBottom,
    showHeaderFooter: pl.showHeaderFooter,
  };
}

/**
 * Synchronous binary search over cumulative page `displayOffsetY` bounds.
 * Returns both the strictly visible range `[firstVisible, lastVisible]` and the
 * overscanned pool window `[startIndex, endIndex]` (`visible ± overscan`).
 */
export function findVisiblePageWindow(
  stack: PlacementStack,
  scrollTop: number,
  viewportHeight: number,
  overscan = DEFAULT_OVERSCAN_PAGES,
): VisiblePageWindow {
  const count = stack.placements.length;
  if (count === 0) {
    return { firstVisible: 0, lastVisible: -1, startIndex: 0, endIndex: -1 };
  }

  const viewTop = Math.max(0, scrollTop);
  const viewBottom = viewTop + Math.max(1, viewportHeight);

  // Binary search for the first page whose bottom > viewTop
  let lo = 0;
  let hi = count - 1;
  let firstVisible = count - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const pl = stack.placements[mid]!;
    const bottom = pl.displayOffsetY + pl.canonicalVisibleBounds.visibleHeight;
    if (bottom > viewTop) {
      firstVisible = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  // Binary search for the last page whose top < viewBottom
  lo = firstVisible;
  hi = count - 1;
  let lastVisible = firstVisible;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const pl = stack.placements[mid]!;
    if (pl.displayOffsetY < viewBottom) {
      lastVisible = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const startIndex = Math.max(0, firstVisible - overscan);
  const endIndex = Math.min(count - 1, lastVisible + overscan);
  return { firstVisible, lastVisible, startIndex, endIndex };
}

/**
 * Pure recycled canvas slot assignment keeping existing page->slot mappings intact
 * so scrolling across pages never flashes or remounts already-drawn visible canvases.
 */
export function assignCanvasPoolSlots(
  currentAssignments: readonly (number | null)[],
  window: VisiblePageWindow,
): (number | null)[] {
  const poolSize = currentAssignments.length;
  const next: (number | null)[] = new Array(poolSize).fill(null);
  const assignedPages = new Set<number>();

  if (window.endIndex < window.startIndex || poolSize === 0) {
    return next;
  }

  // Build desired page list prioritizing strictly visible pages first, then overscan pages
  const desired: number[] = [];
  for (let p = window.firstVisible; p <= window.lastVisible; p += 1) {
    desired.push(p);
  }
  for (let p = window.startIndex; p < window.firstVisible; p += 1) {
    desired.push(p);
  }
  for (let p = window.lastVisible + 1; p <= window.endIndex; p += 1) {
    desired.push(p);
  }
  const cappedDesired = desired.slice(0, poolSize);
  const desiredSet = new Set(cappedDesired);

  // Pass 1: retain existing slot bindings for still-desired pages
  for (let s = 0; s < poolSize; s += 1) {
    const existingPage = currentAssignments[s];
    if (existingPage !== null && existingPage !== undefined && desiredSet.has(existingPage)) {
      next[s] = existingPage;
      assignedPages.add(existingPage);
    }
  }

  // Pass 2: assign remaining desired pages into free/evicted slots
  let slotCursor = 0;
  for (const pageIndex of cappedDesired) {
    if (assignedPages.has(pageIndex)) continue;
    while (slotCursor < poolSize && next[slotCursor] !== null) {
      slotCursor += 1;
    }
    if (slotCursor >= poolSize) break;
    next[slotCursor] = pageIndex;
    assignedPages.add(pageIndex);
    slotCursor += 1;
  }

  return next;
}

/**
 * Caps effective DPR so canvas backing height never exceeds GPU max texture height (16384px).
 */
export function computeSafeBackingScale(
  pageCssHeight: number,
  requestedDpr: number,
  maxBackingHeight = MAX_CANVAS_BACKING_HEIGHT_PX,
): number {
  const safeHeight = Math.max(1, pageCssHeight);
  const safeDpr = Math.max(1, Number.isFinite(requestedDpr) ? requestedDpr : 1);
  if (safeHeight * safeDpr <= maxBackingHeight) {
    return safeDpr;
  }
  return Math.max(0.5, maxBackingHeight / safeHeight);
}

/**
 * Maps client coordinates to logical stage coordinates and `(pageIndex, pageLocalX, pageLocalY)`
 * accounting for:
 * - CSS `transform: scale(...)` (`scale = stackRectWidth / logicalCanvasWidth`)
 * - Per-page width centering (`pages[pageIndex].width`, preventing Landscape X drift)
 * - Unified `hidePageWhitespace` `displayOffsetY` / cropped bounds
 * - Clamping inter-page gaps cleanly to the nearest page edge during active drag selection.
 */
export function mapClientPointToPage(
  stack: PlacementStack,
  clientX: number,
  clientY: number,
  stackRect: { readonly left: number; readonly top: number; readonly width: number },
  horizontalPad = DEFAULT_CANVAS_PAD_X,
): StagePointMapping {
  const logicalWidth = Math.max(1, stack.totalCanvasWidth);
  const scale = stackRect.width > 0 ? stackRect.width / logicalWidth : 1;
  const logicalX = (clientX - stackRect.left) / scale;
  const logicalY = (clientY - stackRect.top) / scale;

  const count = stack.placements.length;
  if (count === 0) {
    return {
      pageIndex: 0,
      pageLocalX: logicalX,
      pageLocalY: logicalY,
      logicalX,
      logicalY,
      inInterPageGap: false,
    };
  }

  // Binary search for the nearest page containing or preceding logicalY
  let lo = 0;
  let hi = count - 1;
  let candidateIdx = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const pl = stack.placements[mid]!;
    if (logicalY >= pl.displayOffsetY) {
      candidateIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  let chosen = stack.placements[candidateIdx]!;
  let inInterPageGap = false;
  const chosenBottom = chosen.displayOffsetY + chosen.canonicalVisibleBounds.visibleHeight;

  if (logicalY < chosen.displayOffsetY) {
    inInterPageGap = true;
  } else if (logicalY > chosenBottom) {
    inInterPageGap = true;
    const nextPl = stack.placements[candidateIdx + 1];
    if (nextPl) {
      const distToCurr = logicalY - chosenBottom;
      const distToNext = nextPl.displayOffsetY - logicalY;
      if (distToNext < distToCurr) {
        chosen = nextPl;
      }
    }
  }

  const pageLeft = computePageLeft(stack, chosen.page.pageWidth, horizontalPad);
  const pageLocalX = logicalX - pageLeft;
  const offsetInsideVisible = Math.max(
    0,
    Math.min(chosen.canonicalVisibleBounds.visibleHeight, logicalY - chosen.displayOffsetY),
  );
  const pageLocalY = chosen.canonicalVisibleBounds.cropTop + offsetInsideVisible;

  return {
    pageIndex: chosen.pageIndex,
    pageLocalX,
    pageLocalY,
    logicalX,
    logicalY,
    inInterPageGap,
  };
}

/**
 * Returns the topmost `FloatingObstacleBox` hit by `(pageLocalX, pageLocalY)` on a page.
 */
export function findFloatHitAtPoint(
  page: PageBox,
  pageLocalX: number,
  pageLocalY: number,
): PageFloatBox | null {
  for (let i = page.floats.length - 1; i >= 0; i -= 1) {
    const fl = page.floats[i]!;
    if (
      pageLocalX >= fl.x &&
      pageLocalX <= fl.x + fl.width &&
      pageLocalY >= fl.y &&
      pageLocalY <= fl.y + fl.height
    ) {
      return fl;
    }
  }
  return null;
}

/**
 * Clamps a dragged float's top-left `(x, y)` inside the page content bounds.
 */
export function clampFloatDragPosition(
  page: PageBox,
  fl: PageFloatBox,
  nextX: number,
  nextY: number,
): { readonly x: number; readonly y: number } {
  const minX = page.marginLeft;
  const maxX = Math.max(minX, page.pageWidth - page.marginRight - fl.width);
  const minY = page.marginTop;
  const maxY = Math.max(minY, page.pageHeight - page.marginBottom - fl.height);
  return {
    x: Math.round(Math.max(minX, Math.min(maxX, nextX))),
    y: Math.round(Math.max(minY, Math.min(maxY, nextY))),
  };
}

/**
 * Computes real per-page reuse status comparing previous and current `LayoutSnapshot.pages`
 * by strict `===` reference identity.
 */
export function computePageReuseTrace(
  prevLayout: LayoutSnapshot | null,
  nextLayout: LayoutSnapshot,
): readonly PageTraceEntry[] {
  const prevPages = prevLayout?.pages ?? [];
  const entries: PageTraceEntry[] = [];
  let sawReflowed = false;
  let sawEarlyExitBoundary = false;

  for (let i = 0; i < nextLayout.pages.length; i += 1) {
    const page = nextLayout.pages[i]!;
    const prevPage = prevPages[i];
    const isExactRef = prevPage !== undefined && prevPage === page;
    let status: PageReuseStatus;

    if (prevLayout === null) {
      status = "reflowed";
    } else if (isExactRef) {
      if (!sawReflowed) {
        status = "untouched_prefix";
      } else if (!sawEarlyExitBoundary) {
        status = "early_exit_boundary";
        sawEarlyExitBoundary = true;
      } else {
        status = "reused_suffix";
      }
    } else {
      sawReflowed = true;
      status = "reflowed";
    }

    const firstLine = page.lines[0];
    const lastLine = page.lines[page.lines.length - 1];
    entries.push({
      pageIndex: i,
      status,
      lineCount: page.lines.length,
      floatCount: page.floats.length,
      tokenRange: {
        start: firstLine ? firstLine.posFrom : 0,
        end: lastLine ? lastLine.posTo : 0,
      },
      ...(status === "early_exit_boundary" ? { earlyExitMatched: true } : {}),
    });
  }

  return entries;
}

/** Builds a bounded `PipelineTraceSnapshot` from layout reuse comparison and L1 step summaries. */
export function buildPipelineTraceSnapshot(input: {
  readonly txSeq: number;
  readonly origin: PipelineTraceSnapshot["origin"];
  readonly activeZone: SurfaceZone;
  readonly prevLayout: LayoutSnapshot | null;
  readonly nextLayout: LayoutSnapshot;
  readonly layoutDurationMs: number;
  readonly commandId?: string;
  readonly admitted?: boolean;
  readonly denialCode?: string;
  readonly stepSummaries?: readonly TraceStepSummary[];
}): PipelineTraceSnapshot {
  const admitted = input.admitted ?? true;
  const sealStages: readonly SealStageSummary[] = [
    {
      stage: "admission",
      passed: admitted,
      repairsApplied: 0,
      ...(input.denialCode ? { notes: input.denialCode } : {}),
    },
    { stage: "marker_settlement", passed: admitted, repairsApplied: 0 },
    { stage: "structural_seal", passed: admitted, repairsApplied: 0 },
  ];
  return {
    txSeq: input.txSeq,
    timestampMs: Date.now(),
    origin: input.origin,
    ...(input.commandId !== undefined ? { commandId: input.commandId } : {}),
    activeZone: input.activeZone,
    admitted,
    ...(input.denialCode !== undefined ? { denialCode: input.denialCode } : {}),
    sealStages,
    steps: input.stepSummaries ?? [],
    pageTraces: computePageReuseTrace(input.prevLayout, input.nextLayout),
    layoutDurationMs: input.layoutDurationMs,
    reusedPagesCount: input.nextLayout.diagnostics.reusedPagesCount,
    reflowedPagesCount: input.nextLayout.diagnostics.reflowedPagesCount,
  };
}
