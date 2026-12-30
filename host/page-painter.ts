import { nodeSize, resolvePos } from "../src/l0-model/index.ts";
import type {
  EngineStateSnapshot,
  HeaderFooterSubflowSessionManager,
  ImeCompositionState,
} from "../src/l1-input/index.ts";
import {
  computeLinePosX,
  type HeaderFooterBandLayout,
  type LayoutSnapshot,
  type ResolvedFontStyle,
  resolveEffectivePageTokenDelta,
  resolveFragmentFontSpec,
  toCssFontString,
} from "../src/l8-layout/index.ts";
import {
  type PlacementStack,
  paintFormOfCaret,
  paintFormOfSelectionRects,
  type ScreenSelectionRect,
} from "../src/l9-view/index.ts";
import { CANVAS_COPY, type CanvasCopy, type CanvasLocale } from "./canvas-copy.ts";
import type { CanvasTextMeasurer } from "./canvas-measurer.ts";
import type { ActiveFloatDragPreview } from "./float-interaction.ts";
import type { DebugOverlayOptions, PageReuseStatus } from "./harness-contracts.ts";
import {
  computePageFrameMetrics,
  computeSafeBackingScale,
  DEFAULT_CANVAS_PAD_X,
} from "./stage-geometry.ts";
import type { CanvasPoolSlot } from "./viewport-pool.ts";

export interface PagePaintContext {
  readonly state: EngineStateSnapshot;
  readonly ime: ImeCompositionState;
  readonly layout: LayoutSnapshot;
  readonly stack: PlacementStack;
  readonly subflowManager: HeaderFooterSubflowSessionManager;
  readonly measurer: CanvasTextMeasurer;
  readonly fontFamily: string;
  readonly caretVisible: boolean;
  readonly debugOverlays: DebugOverlayOptions;
  readonly locale: CanvasLocale;
  readonly screenSelectionRects: readonly ScreenSelectionRect[];
  readonly pageTraceMap: ReadonlyMap<number, PageReuseStatus>;
  readonly selectedFloat: { readonly floatId: string; readonly pageIndex: number } | null;
  readonly dragPreview: ActiveFloatDragPreview | null;
}

function drawWavyUnderline(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  color: string,
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  const step = 4;
  const amp = 1.5;
  ctx.moveTo(x, y);
  let dir = 1;
  for (let cx = x + step / 2; cx <= x + width; cx += step / 2) {
    ctx.lineTo(cx, y + dir * amp);
    dir = -dir;
  }
  ctx.stroke();
  ctx.restore();
}

function drawDynamicFieldPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  showDebugOutline: boolean,
): void {
  ctx.save();
  ctx.fillStyle = "rgba(251, 191, 36, 0.22)";
  ctx.strokeStyle = showDebugOutline ? "#7c3aed" : "rgba(217, 119, 6, 0.55)";
  ctx.lineWidth = showDebugOutline ? 1.5 : 1;
  ctx.fillRect(x - 1, y + 2, Math.max(8, width + 2), Math.max(12, height - 4));
  ctx.strokeRect(x - 0.5, y + 2.5, Math.max(7, width + 1), Math.max(11, height - 5));
  ctx.restore();
}

function drawDebugBadgePill(
  ctx: CanvasRenderingContext2D,
  pageWidth: number,
  status: PageReuseStatus,
  pageIndex: number,
  copy: CanvasCopy,
): void {
  const isReused = status === "untouched_prefix" || status === "reused_suffix";
  const isEarlyExit = status === "early_exit_boundary";
  const pageNumber = pageIndex + 1;
  const label = isEarlyExit
    ? copy.badgeEarlyExit(pageNumber)
    : isReused
      ? copy.badgeReused(pageNumber)
      : copy.badgeReflowed(pageNumber);
  const borderColor = isReused || isEarlyExit ? "#10b981" : "#f59e0b";
  const bgColor = isReused || isEarlyExit ? "rgba(16, 185, 129, 0.14)" : "rgba(245, 158, 11, 0.16)";
  const textColor = isReused || isEarlyExit ? "#047857" : "#b45309";

  ctx.save();
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = isEarlyExit ? 2.5 : 1.5;
  ctx.strokeRect(
    1,
    1,
    pageWidth - 2,
    ctx.canvas.height / Math.max(1, window.devicePixelRatio || 1) - 2,
  );

  ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
  const textW = ctx.measureText(label).width;
  const pillW = Math.ceil(textW + 14);
  const pillH = 18;
  const px = Math.max(6, pageWidth - pillW - 8);
  const py = 6;
  ctx.fillStyle = bgColor;
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 1;
  ctx.fillRect(px, py, pillW, pillH);
  ctx.strokeRect(px + 0.5, py + 0.5, pillW - 1, pillH - 1);
  ctx.fillStyle = textColor;
  ctx.fillText(label, px + 7, py + 12.5);
  ctx.restore();
}

function drawBandOnCanvas(
  ctx: CanvasRenderingContext2D,
  band: HeaderFooterBandLayout,
  toLocalY: (localY: number) => number,
  isActiveBand: boolean,
  activeSelection: { readonly from: number; readonly to: number; readonly head: number } | null,
  caretVisible: boolean,
  fontFamily: string,
  measurer: CanvasTextMeasurer,
  imePreedit: string,
  showSubflowGuide: boolean,
): void {
  const bx = band.x;
  const by = toLocalY(band.y);

  ctx.save();
  if (showSubflowGuide && !isActiveBand) {
    ctx.fillStyle = "rgba(99, 102, 241, 0.06)";
    ctx.fillRect(bx - 4, by - 2, band.width + 8, band.height + 4);
    ctx.strokeStyle = "rgba(99, 102, 241, 0.45)";
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.strokeRect(bx - 4, by - 2, band.width + 8, band.height + 4);
    ctx.setLineDash([]);
  }

  if (isActiveBand) {
    ctx.fillStyle = "rgba(79, 140, 255, 0.08)";
    ctx.fillRect(bx - 4, by - 2, band.width + 8, band.height + 4);
    ctx.strokeStyle = "#4f8cff";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(bx - 4, by - 2, band.width + 8, band.height + 4);
    ctx.setLineDash([]);
  }

  for (const line of band.lines) {
    const ly = toLocalY(line.y);

    if (isActiveBand && activeSelection && activeSelection.to > activeSelection.from) {
      const ovFrom = Math.max(line.posFrom, activeSelection.from);
      const ovTo = Math.min(line.posTo, activeSelection.to);
      if (ovTo > ovFrom) {
        const sx1 = computeLinePosX(line, ovFrom, 0, measurer);
        const sx2 = computeLinePosX(line, ovTo, 0, measurer);
        ctx.fillStyle = "rgba(59, 130, 246, 0.25)";
        ctx.fillRect(sx1, ly + 1, Math.max(3, sx2 - sx1), line.height - 2);
      }
    }

    for (const frag of line.fragments) {
      const fx = frag.x;
      const fy = toLocalY(frag.y);
      if (frag.isDynamicField) {
        drawDynamicFieldPill(ctx, fx, fy, frag.width, frag.height, false);
      }
      const baseStyle = resolveFragmentFontSpec(frag.marks, undefined, fontFamily);
      const style: ResolvedFontStyle = { ...baseStyle, fontSizePx: 11 };
      ctx.font = toCssFontString(style);
      ctx.fillStyle = frag.isDynamicField
        ? "#9c5700"
        : (style.color ?? (isActiveBand ? "#1a1f2c" : "#6c768c"));
      ctx.fillText(frag.text, fx, fy + 13);
    }

    if (
      isActiveBand &&
      activeSelection !== null &&
      activeSelection.head >= line.posFrom &&
      activeSelection.head <= line.posTo
    ) {
      const cx = computeLinePosX(line, activeSelection.head, 0, measurer);
      if (imePreedit.length > 0) {
        const preeditStyle: ResolvedFontStyle = {
          fontFamily,
          fontSizePx: 11,
          fontWeight: 400,
          fontStyle: "normal",
        };
        const preeditW = Math.max(10, measurer.measureWidth(imePreedit, preeditStyle));
        ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
        ctx.fillRect(cx, ly + 1, preeditW + 4, line.height - 2);
        ctx.font = toCssFontString(preeditStyle);
        ctx.fillStyle = "#1d4ed8";
        ctx.fillText(imePreedit, cx + 2, ly + 13);
        drawWavyUnderline(ctx, cx + 2, ly + line.height - 3, preeditW, "#2563eb");
      } else if (caretVisible) {
        ctx.fillStyle = "#2563eb";
        ctx.fillRect(cx, ly + 1, 2, line.height - 2);
      }
    }
  }
  ctx.restore();
}

/**
 * Projects the active body selection (including multi-cell `CellSelection`) into screen rects.
 */
export function computeBodySelectionScreenRects(
  state: EngineStateSnapshot,
  layout: LayoutSnapshot,
  stack: PlacementStack,
  measurer: CanvasTextMeasurer,
): ScreenSelectionRect[] {
  if (state.selection.empty) return [];
  if (state.selection.kind === "cell") {
    const rects: ScreenSelectionRect[] = [];
    for (const cellPos of state.selection.cellPositions) {
      const resolved = resolvePos(state.doc, cellPos);
      const cellNode = resolved.nodeAfter;
      if (!cellNode) continue;
      rects.push(
        ...paintFormOfSelectionRects(
          layout,
          stack,
          cellPos,
          cellPos + nodeSize(cellNode),
          DEFAULT_CANVAS_PAD_X,
          measurer,
        ),
      );
    }
    return rects;
  }
  return [
    ...paintFormOfSelectionRects(
      layout,
      stack,
      state.selection.from,
      state.selection.to,
      DEFAULT_CANVAS_PAD_X,
      measurer,
    ),
  ];
}

/**
 * Pure Canvas 2D painter for a single page onto a recycled `CanvasPoolSlot`.
 */
export function paintPageOntoSlot(
  slot: CanvasPoolSlot,
  pageIndex: number,
  paintCtx: PagePaintContext,
): void {
  const {
    state,
    ime,
    layout,
    stack,
    subflowManager,
    measurer,
    fontFamily,
    caretVisible,
    debugOverlays,
    locale,
    screenSelectionRects,
    pageTraceMap,
    selectedFloat,
    dragPreview,
  } = paintCtx;
  const ctx = slot.ctx;
  const pl = stack.placements[pageIndex];
  const metrics = computePageFrameMetrics(stack, pageIndex, DEFAULT_CANVAS_PAD_X);
  if (!ctx || !pl || !metrics) {
    slot.canvas.style.display = "none";
    return;
  }

  const rawDpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const effectiveDpr = computeSafeBackingScale(metrics.height, rawDpr);
  const backingW = Math.ceil(metrics.width * effectiveDpr);
  const backingH = Math.ceil(metrics.height * effectiveDpr);

  slot.canvas.style.display = "block";
  slot.canvas.style.left = `${metrics.left}px`;
  slot.canvas.style.top = `${metrics.top}px`;
  slot.canvas.style.width = `${metrics.width}px`;
  slot.canvas.style.height = `${metrics.height}px`;

  if (slot.canvas.width !== backingW || slot.canvas.height !== backingH) {
    slot.canvas.width = backingW;
    slot.canvas.height = backingH;
  }
  slot.lastWidthPx = metrics.width;
  slot.lastHeightPx = metrics.height;
  slot.lastDpr = effectiveDpr;

  ctx.setTransform(effectiveDpr, 0, 0, effectiveDpr, 0, 0);

  const activeSubflow = subflowManager.getActiveSession();
  const page = pl.page;
  const cropTop = metrics.cropTop;
  const toLocalY = (y: number): number => y - cropTop;

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, metrics.width, metrics.height);
  ctx.clip();

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, metrics.width, metrics.height);

  if (pl.showHeaderFooter) {
    const bands = subflowManager.layoutPageBands(page.pageIndex);
    const isHeaderActive = activeSubflow !== null && activeSubflow.kind === "header";
    const isFooterActive = activeSubflow !== null && activeSubflow.kind === "footer";
    const activeSubSel = activeSubflow
      ? {
          from: activeSubflow.state.selection.from,
          to: activeSubflow.state.selection.to,
          head: activeSubflow.state.selection.head,
        }
      : null;
    drawBandOnCanvas(
      ctx,
      bands.header,
      toLocalY,
      isHeaderActive,
      isHeaderActive && activeSubflow.pageIndex === page.pageIndex ? activeSubSel : null,
      caretVisible,
      fontFamily,
      measurer,
      isHeaderActive && ime.active ? ime.preeditText : "",
      debugOverlays.showSubflowRegions,
    );
    drawBandOnCanvas(
      ctx,
      bands.footer,
      toLocalY,
      isFooterActive,
      isFooterActive && activeSubflow.pageIndex === page.pageIndex ? activeSubSel : null,
      caretVisible,
      fontFamily,
      measurer,
      isFooterActive && ime.active ? ime.preeditText : "",
      debugOverlays.showSubflowRegions,
    );
  }

  if (activeSubflow !== null) {
    ctx.save();
    ctx.globalAlpha = 0.5;
  }

  // Floating obstacle cards (+ selection highlight & live drag preview)
  for (const fl of page.floats) {
    const isSelected = selectedFloat?.floatId === fl.id && selectedFloat.pageIndex === pageIndex;
    const isDraggingThis = dragPreview?.floatId === fl.id && dragPreview.pageIndex === pageIndex;
    const fx = fl.x;
    const fy = toLocalY(fl.y);

    ctx.save();
    if (debugOverlays.showFloatObstacles) {
      ctx.strokeStyle = "rgba(217, 70, 239, 0.7)";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(fx - 6, fy - 6, fl.width + 12, fl.height + 12);
      ctx.setLineDash([]);
    }
    ctx.fillStyle = isSelected ? "rgba(37, 99, 235, 0.14)" : "rgba(59, 130, 246, 0.08)";
    ctx.strokeStyle = isSelected
      ? "#1d4ed8"
      : debugOverlays.showFloatObstacles
        ? "#c026d3"
        : "#60a5fa";
    ctx.lineWidth = isSelected ? 2 : 1;
    ctx.setLineDash(isSelected ? [] : [4, 3]);
    ctx.fillRect(fx, fy, fl.width, fl.height);
    ctx.strokeRect(fx + 0.5, fy + 0.5, fl.width - 1, fl.height - 1);
    ctx.setLineDash([]);
    ctx.font = toCssFontString({
      fontFamily,
      fontSizePx: 11,
      fontWeight: 700,
      fontStyle: "normal",
    });
    ctx.fillStyle = isSelected ? "#1d4ed8" : "#2563eb";
    const floatCopy = CANVAS_COPY[locale];
    ctx.fillText(isSelected ? floatCopy.floatDragLabel : floatCopy.floatLabel, fx + 6, fy + 15);
    ctx.restore();

    if (isDraggingThis && dragPreview) {
      const px = dragPreview.previewX;
      const py = toLocalY(dragPreview.previewY);
      ctx.save();
      ctx.fillStyle = "rgba(37, 99, 235, 0.16)";
      ctx.strokeStyle = "#1d4ed8";
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 3]);
      ctx.fillRect(px, py, dragPreview.width, dragPreview.height);
      ctx.strokeRect(px + 0.5, py + 0.5, dragPreview.width - 1, dragPreview.height - 1);
      ctx.restore();
    }
  }

  // Table cell borders
  if (page.tableCells) {
    for (const cell of page.tableCells) {
      const cx = cell.x;
      const cy = toLocalY(cell.y);
      if (cell.isRepeatedTableHeader) {
        ctx.fillStyle = "rgba(241, 245, 249, 0.9)";
        ctx.fillRect(cx, cy, cell.width, cell.height);
      }
      ctx.strokeStyle = "#94a3b8";
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (cell.borders.topClosed) {
        ctx.moveTo(cx, cy + 0.5);
        ctx.lineTo(cx + cell.width, cy + 0.5);
      }
      if (cell.borders.bottomClosed) {
        ctx.moveTo(cx, cy + cell.height - 0.5);
        ctx.lineTo(cx + cell.width, cy + cell.height - 0.5);
      }
      if (cell.borders.leftClosed) {
        ctx.moveTo(cx + 0.5, cy);
        ctx.lineTo(cx + 0.5, cy + cell.height);
      }
      if (cell.borders.rightClosed) {
        ctx.moveTo(cx + cell.width - 0.5, cy);
        ctx.lineTo(cx + cell.width - 0.5, cy + cell.height);
      }
      ctx.stroke();
    }
  }

  const pageDelta = resolveEffectivePageTokenDelta(layout, page.pageIndex);

  // Annotation range background highlights & optional L8 line boxes overlay
  for (const line of page.lines) {
    const ly = toLocalY(line.y);
    const lineFrom = line.posFrom + pageDelta;
    const lineTo = line.posTo + pageDelta;

    if (debugOverlays.showLineBoxes) {
      ctx.save();
      ctx.strokeStyle = "rgba(6, 182, 212, 0.55)";
      ctx.lineWidth = 0.75;
      ctx.strokeRect(line.x, ly, Math.max(8, line.width), line.height);
      ctx.restore();
    }

    for (const ann of state.annotations) {
      const ovFrom = Math.max(lineFrom, ann.start);
      const ovTo = Math.min(lineTo, ann.end);
      if (ovTo > ovFrom) {
        const rx1 = computeLinePosX(line, ovFrom, pageDelta, measurer);
        const rx2 = computeLinePosX(line, ovTo, pageDelta, measurer);
        ctx.fillStyle =
          ann.kind === "comment" ? "rgba(250, 204, 21, 0.28)" : "rgba(56, 189, 248, 0.2)";
        ctx.fillRect(rx1, ly + 1, Math.max(2, rx2 - rx1), line.height - 2);
      }
    }
  }

  // Character-exact L9 projected selection highlights converted to page-local canvas coords
  ctx.fillStyle = "rgba(59, 130, 246, 0.24)";
  for (const sRect of screenSelectionRects) {
    if (sRect.pageIndex !== page.pageIndex) continue;
    ctx.fillRect(
      sRect.screenX - metrics.left,
      sRect.screenY - metrics.top,
      Math.max(3, sRect.width),
      sRect.height,
    );
  }

  // Lines, list markers, text fragments, dynamic pills, underline strokes
  for (const line of page.lines) {
    const ly = toLocalY(line.y);
    const baselineY = ly + Math.round(line.height * 0.72);

    if (line.listMarkerText) {
      const markerStyle = resolveFragmentFontSpec([], line.outlineLevel, fontFamily);
      ctx.font = toCssFontString(markerStyle);
      ctx.fillStyle = "#475569";
      ctx.fillText(line.listMarkerText, line.x - 18, baselineY);
    }

    for (const frag of line.fragments) {
      const fx = frag.x;
      const fy = toLocalY(frag.y);
      if (frag.isDynamicField) {
        drawDynamicFieldPill(ctx, fx, fy, frag.width, frag.height, debugOverlays.showDynamicAtoms);
      }
      const style = resolveFragmentFontSpec(
        frag.marks,
        frag.outlineLevel ?? line.outlineLevel,
        fontFamily,
      );
      if (style.backgroundColor && !frag.isDynamicField) {
        ctx.fillStyle = style.backgroundColor;
        ctx.fillRect(fx, fy + 2, Math.max(2, frag.width), Math.max(12, frag.height - 4));
      }
      ctx.font = toCssFontString(style);
      ctx.fillStyle = frag.isDynamicField ? "#9c5700" : (style.color ?? "#0f172a");
      ctx.fillText(frag.text, fx, baselineY);

      if (style.underline) {
        const textWidth = measurer.measureWidth(frag.text, style);
        ctx.strokeStyle = style.color ?? "#0f172a";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(fx, baselineY + 2);
        ctx.lineTo(fx + Math.max(frag.width, textWidth), baselineY + 2);
        ctx.stroke();
      }
    }
  }

  if (activeSubflow !== null) {
    ctx.restore();
  }

  // Paint active body caret onto its owning page canvas
  if (activeSubflow === null) {
    const caret = paintFormOfCaret(
      layout,
      stack,
      state.selection.head,
      state.selection.affinity,
      DEFAULT_CANVAS_PAD_X,
      measurer,
    );
    if (caret.pageIndex === pageIndex) {
      const localCx = caret.screenX - metrics.left;
      const localCy = caret.screenY - metrics.top;
      if (ime.active && ime.preeditText.length > 0) {
        const preeditStyle = resolveFragmentFontSpec([], undefined, fontFamily);
        const preeditW = Math.max(12, measurer.measureWidth(ime.preeditText, preeditStyle));
        ctx.save();
        ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
        ctx.fillRect(localCx, localCy + 1, preeditW + 4, caret.height - 2);
        ctx.font = toCssFontString(preeditStyle);
        ctx.fillStyle = "#1d4ed8";
        ctx.fillText(ime.preeditText, localCx + 2, localCy + Math.round(caret.height * 0.72));
        drawWavyUnderline(ctx, localCx + 2, localCy + caret.height - 3, preeditW, "#2563eb");
        ctx.restore();
      } else if (caretVisible) {
        ctx.fillStyle = "#0f172a";
        ctx.fillRect(localCx, localCy + 2, 2, caret.height - 4);
      }
    }
  }

  if (debugOverlays.showPageReuseBadges) {
    const status = pageTraceMap.get(pageIndex) ?? "reflowed";
    drawDebugBadgePill(ctx, metrics.width, status, pageIndex, CANVAS_COPY[locale]);
  }

  ctx.restore();
}
