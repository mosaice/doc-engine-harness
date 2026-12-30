import commandsSpecJson from "../../spec/commands-and-denials.json" with { type: "json" };
import type { CommandId, CommandStateSnapshot, DenialCode } from "../l3-commands/contracts.ts";
import {
  type LayoutSnapshot,
  type PageBox,
  queryCaretGeometry,
  querySelectionRects,
  type TextMeasurer,
} from "../l8-layout/index.ts";

export interface ViewPreferences {
  readonly hidePageWhitespace: boolean;
  readonly pageGap: number;
}

export interface VisibleCropBounds {
  readonly cropTop: number;
  readonly cropBottom: number;
  readonly visibleHeight: number;
  readonly width: number;
}

export interface PageViewPlacement {
  readonly pageIndex: number;
  readonly page: PageBox;
  readonly canonicalVisibleBounds: VisibleCropBounds;
  readonly displayOffsetY: number;
  readonly showHeaderFooter: boolean;
}

export interface PlacementStack {
  readonly hidePageWhitespace: boolean;
  readonly totalCanvasWidth: number;
  readonly totalCanvasHeight: number;
  readonly placements: readonly PageViewPlacement[];
}

/**
 * L9 Pure View Whitespace Cropping (`computePageViewPlacements`, Domain 05 §2.4).
 * Zero layout intrusion: L8 `PageBox` pagination, line breaks, and page numbers remain 100% untouched.
 * In `hidePageWhitespace` mode:
 * - Every NON-FINAL page shrinks vertically to `[marginTop, lastLineBottom]`, hiding headers/footers & vertical margins;
 * - The FINAL page retains its full body height (`pageHeight - marginTop`);
 * - Pages stack seamlessly (`gap = 0`) with cumulative `displayOffsetY`.
 */
export function computePageViewPlacements(
  layout: LayoutSnapshot,
  prefs: ViewPreferences = { hidePageWhitespace: false, pageGap: 24 },
): PlacementStack {
  const placements: PageViewPlacement[] = [];
  const edgeGap = prefs.pageGap;
  let cursorY = edgeGap;
  let maxWidth = 0;

  for (let i = 0; i < layout.pages.length; i += 1) {
    const page = layout.pages[i]!;
    if (page.pageWidth > maxWidth) maxWidth = page.pageWidth;
    const isFinalPage = i === layout.pages.length - 1;

    let cropTop = 0;
    let cropBottom = page.pageHeight;

    if (prefs.hidePageWhitespace) {
      cropTop = page.marginTop;
      if (isFinalPage) {
        cropBottom = page.pageHeight - page.marginBottom;
      } else {
        const lastLine = page.lines[page.lines.length - 1];
        cropBottom = lastLine
          ? Math.max(cropTop + 24, lastLine.y + lastLine.height + 4)
          : cropTop + 24;
      }
    }

    const visibleHeight = Math.max(24, cropBottom - cropTop);
    placements.push({
      pageIndex: i,
      page,
      canonicalVisibleBounds: {
        cropTop,
        cropBottom,
        visibleHeight,
        width: page.pageWidth,
      },
      displayOffsetY: cursorY,
      showHeaderFooter: !prefs.hidePageWhitespace,
    });

    cursorY +=
      visibleHeight + (isFinalPage ? edgeGap : prefs.hidePageWhitespace ? 0 : prefs.pageGap);
  }

  return {
    hidePageWhitespace: prefs.hidePageWhitespace,
    totalCanvasWidth: maxWidth + edgeGap * 2,
    totalCanvasHeight: cursorY,
    placements,
  };
}

/** Shared pure L9 helper computing a page's horizontal left origin inside the centered canvas stack. */
export function computePageLeft(
  stack: PlacementStack,
  pageWidth: number,
  horizontalPad = 24,
): number {
  return horizontalPad + (stack.totalCanvasWidth - horizontalPad * 2 - pageWidth) / 2;
}

export interface ScreenCaretOverlay {
  readonly screenX: number;
  readonly screenY: number;
  readonly height: number;
  readonly pageIndex: number;
}

/**
 * `paintFormOfCaret` (Case #01 & Domain 05): translates L8 caret geometry through L9 `PlacementStack`
 * into exact canvas screen coordinates without ever touching or mutating model selection.
 */
export function paintFormOfCaret(
  layout: LayoutSnapshot,
  stack: PlacementStack,
  modelPos: number,
  affinity: "backward" | "forward" = "forward",
  horizontalPad = 24,
  measurer?: TextMeasurer,
): ScreenCaretOverlay {
  const local = queryCaretGeometry(layout, modelPos, affinity, measurer);
  const placement = stack.placements[local.pageIndex] ?? stack.placements[0]!;
  const pageLeft = computePageLeft(stack, placement.page.pageWidth, horizontalPad);
  const clampedLocalY = Math.max(
    placement.canonicalVisibleBounds.cropTop,
    Math.min(placement.canonicalVisibleBounds.cropBottom - local.height, local.y),
  );
  const screenY =
    placement.displayOffsetY + (clampedLocalY - placement.canonicalVisibleBounds.cropTop);

  return {
    screenX: pageLeft + local.x,
    screenY,
    height: local.height,
    pageIndex: local.pageIndex,
  };
}

export interface ScreenSelectionRect {
  readonly pageIndex: number;
  readonly screenX: number;
  readonly screenY: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Pure L9 screen-space selection highlight projection (`paintFormOfSelectionRects`).
 * Translates and vertically clips L8 `querySelectionRects` through `PlacementStack`
 * (`canonicalVisibleBounds` + `displayOffsetY`) with zero domain branching.
 */
export function paintFormOfSelectionRects(
  layout: LayoutSnapshot,
  stack: PlacementStack,
  fromPos: number,
  toPos: number,
  horizontalPad = 24,
  measurer?: TextMeasurer,
): readonly ScreenSelectionRect[] {
  const pageRects = querySelectionRects(layout, fromPos, toPos, measurer);
  const out: ScreenSelectionRect[] = [];

  for (const rect of pageRects) {
    const placement = stack.placements[rect.pageIndex];
    if (!placement) continue;
    const { cropTop, cropBottom } = placement.canonicalVisibleBounds;
    const visTop = Math.max(cropTop, rect.y);
    const visBottom = Math.min(cropBottom, rect.y + rect.height);
    if (visBottom <= visTop) continue;

    const pageLeft = computePageLeft(stack, placement.page.pageWidth, horizontalPad);
    out.push({
      pageIndex: rect.pageIndex,
      screenX: pageLeft + rect.x,
      screenY: placement.displayOffsetY + (visTop - cropTop),
      width: rect.width,
      height: visBottom - visTop,
    });
  }

  return out;
}

/** Inverse screen -> page-local coordinate conversion honoring `canonicalVisibleBounds`. */
export function screenPointToPageLocal(
  stack: PlacementStack,
  screenX: number,
  screenY: number,
  horizontalPad = 24,
): { readonly pageIndex: number; readonly pageLocalX: number; readonly pageLocalY: number } {
  let chosen = stack.placements[0]!;
  for (const pl of stack.placements) {
    if (screenY >= pl.displayOffsetY) {
      chosen = pl;
    }
  }
  const pageLeft = computePageLeft(stack, chosen.page.pageWidth, horizontalPad);
  const pageLocalX = screenX - pageLeft;
  const offsetInsideVisible = Math.max(
    0,
    Math.min(chosen.canonicalVisibleBounds.visibleHeight, screenY - chosen.displayOffsetY),
  );
  const pageLocalY = chosen.canonicalVisibleBounds.cropTop + offsetInsideVisible;

  return {
    pageIndex: chosen.pageIndex,
    pageLocalX,
    pageLocalY,
  };
}

export interface ToolbarButtonViewModel {
  readonly id: CommandId;
  readonly label: string;
  readonly disabled: boolean;
  readonly pressed: boolean;
  readonly denialCode: DenialCode | null;
  readonly tooltipZh: string;
}

export interface TextColorControlViewModel {
  readonly commandId: "set_mark";
  readonly activeColor: string | null;
  readonly disabled: boolean;
  readonly denialCode: DenialCode | null;
  readonly tooltipZh: string;
}

/**
 * Pure L9 Read-Only Text Color Control Projection (`projectTextColorViewModel`).
 * Consumes ONLY `CommandStateSnapshot` (never inspects `DocumentNode` or `Selection`).
 */
export function projectTextColorViewModel(
  snapshot: CommandStateSnapshot,
): TextColorControlViewModel {
  const item = snapshot.items.set_mark;
  const tooltipZh = item.denialCode
    ? commandsSpecJson.denialCodes[item.denialCode].messageZh
    : item.label;
  return {
    commandId: "set_mark",
    activeColor: snapshot.activeTextColor,
    disabled: !item.enabled,
    denialCode: item.denialCode,
    tooltipZh,
  };
}

/**
 * Pure L9 Toolbar View-Model Projection (`projectToolbarViewModel`, Domain 01 & 09).
 * Notice: ZERO imports from `l0-model` or `l4-arbitration`, ZERO `if/else` on editing model kinds!
 * Button availability and denial tooltips are 100% projected from `CommandStateSnapshot`.
 */
export function projectToolbarViewModel(
  snapshot: CommandStateSnapshot,
): readonly ToolbarButtonViewModel[] {
  const ids = Object.keys(commandsSpecJson.commands) as CommandId[];
  const out: ToolbarButtonViewModel[] = [];
  for (const id of ids) {
    const item = snapshot.items[id];
    if (!item) continue;
    const tooltipZh = item.denialCode
      ? commandsSpecJson.denialCodes[item.denialCode].messageZh
      : item.label;
    out.push({
      id: item.id,
      label: item.label,
      disabled: !item.enabled,
      pressed: item.active,
      denialCode: item.denialCode,
      tooltipZh,
    });
  }
  return out;
}
