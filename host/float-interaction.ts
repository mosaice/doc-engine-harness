import type {
  DocumentEngineCoordinator,
  HeaderFooterSubflowSessionManager,
  TraceStepSummary,
} from "../src/l1-input/index.ts";
import {
  detectMarginBandDoubleClick,
  hitTestHeaderFooterPoint,
  hitTestPagePoint,
  type LayoutSnapshot,
  type PageBox,
  queryCaretGeometry,
  resolveTextUnitRange,
  stepVerticalCaret,
} from "../src/l8-layout/index.ts";
import { computePageLeft } from "../src/l9-view/index.ts";
import type { CanvasTextMeasurer } from "./canvas-measurer.ts";
import {
  type CaretVisualPoint,
  PointerSelectionController,
  type SelectionAnchorHead,
} from "./pointer-selection-controller.ts";
import {
  clampFloatDragPosition,
  DEFAULT_CANVAS_PAD_X,
  findFloatHitAtPoint,
  type PageFloatBox,
} from "./stage-geometry.ts";
import type { SurfaceZone } from "./types.ts";
import type { ViewportPool } from "./viewport-pool.ts";

const AUTO_SCROLL_EDGE_PX = 40;
const AUTO_SCROLL_STEP_PX = 18;

export interface SelectedFloatInfo {
  readonly floatId: string;
  readonly pageIndex: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ActiveFloatDragPreview {
  readonly floatId: string;
  readonly pageIndex: number;
  readonly sourceBlockPos: number;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly origX: number;
  readonly origY: number;
  readonly width: number;
  readonly height: number;
  previewX: number;
  previewY: number;
  moved: boolean;
}

/**
 * Interactive floating-obstacle selection & drag controller for the browser host.
 * Delegates all actual document mutations back to `DocumentEngineCoordinator.moveFloatingObstacle`.
 */
export class FloatInteractionController {
  private selected: { readonly floatId: string; readonly pageIndex: number } | null = null;
  private activeDrag: ActiveFloatDragPreview | null = null;

  public getSelectedRef(): { readonly floatId: string; readonly pageIndex: number } | null {
    return this.selected;
  }

  public getDragPreview(): ActiveFloatDragPreview | null {
    return this.activeDrag;
  }

  public isDragging(): boolean {
    return this.activeDrag !== null;
  }

  public getSelectedInfo(layout: LayoutSnapshot): SelectedFloatInfo | null {
    if (!this.selected) return null;
    const page = layout.pages[this.selected.pageIndex];
    const fl = page?.floats.find((f) => f.id === this.selected!.floatId);
    if (!fl) return null;
    return {
      floatId: fl.id,
      pageIndex: this.selected.pageIndex,
      x: fl.x,
      y: fl.y,
      width: fl.width,
      height: fl.height,
    };
  }

  public clearSelection(): boolean {
    if (this.selected === null) return false;
    this.selected = null;
    return true;
  }

  public cancelDrag(): void {
    this.activeDrag = null;
  }

  public reset(): void {
    this.selected = null;
    this.activeDrag = null;
  }

  public handlePointerDown(
    page: PageBox | undefined,
    pageIndex: number,
    pageLocalX: number,
    pageLocalY: number,
    clientX: number,
    clientY: number,
  ): "captured" | "cleared" | "none" {
    if (page) {
      const hitFloat: PageFloatBox | null = findFloatHitAtPoint(page, pageLocalX, pageLocalY);
      if (hitFloat) {
        this.selected = { floatId: hitFloat.id, pageIndex };
        this.activeDrag = {
          floatId: hitFloat.id,
          pageIndex,
          sourceBlockPos: hitFloat.sourceBlockFrom,
          startClientX: clientX,
          startClientY: clientY,
          origX: hitFloat.x,
          origY: hitFloat.y,
          width: hitFloat.width,
          height: hitFloat.height,
          previewX: hitFloat.x,
          previewY: hitFloat.y,
          moved: false,
        };
        return "captured";
      }
    }
    if (this.selected !== null) {
      this.selected = null;
      return "cleared";
    }
    return "none";
  }

  public handlePointerMove(
    clientX: number,
    clientY: number,
    scale: number,
    layout: LayoutSnapshot,
  ): boolean {
    if (!this.activeDrag) return false;
    const dx = (clientX - this.activeDrag.startClientX) / scale;
    const dy = (clientY - this.activeDrag.startClientY) / scale;
    const page = layout.pages[this.activeDrag.pageIndex];
    if (page) {
      const clamped = clampFloatDragPosition(
        page,
        {
          id: this.activeDrag.floatId,
          sourceBlockId: "",
          sourceBlockFrom: this.activeDrag.sourceBlockPos,
          sourceBlockTo: this.activeDrag.sourceBlockPos,
          x: this.activeDrag.origX,
          y: this.activeDrag.origY,
          width: this.activeDrag.width,
          height: this.activeDrag.height,
        },
        this.activeDrag.origX + dx,
        this.activeDrag.origY + dy,
      );
      this.activeDrag.previewX = clamped.x;
      this.activeDrag.previewY = clamped.y;
      this.activeDrag.moved =
        Math.abs(clamped.x - this.activeDrag.origX) >= 1 ||
        Math.abs(clamped.y - this.activeDrag.origY) >= 1;
    }
    return true;
  }

  public completePointerUp(): {
    readonly wasDragging: boolean;
    readonly floatId?: string;
    readonly deltaY?: number;
  } {
    if (!this.activeDrag) return { wasDragging: false };
    const completed = this.activeDrag;
    this.activeDrag = null;
    if (!completed.moved) return { wasDragging: true };
    const deltaY = completed.previewY - completed.origY;
    if (Math.abs(deltaY) < 1) return { wasDragging: true };
    return { wasDragging: true, floatId: completed.floatId, deltaY };
  }
}

export interface StagePointerBindingDeps {
  readonly viewportPool: ViewportPool;
  readonly floatController: FloatInteractionController;
  readonly engine: DocumentEngineCoordinator;
  readonly subflowManager: HeaderFooterSubflowSessionManager;
  readonly measurer: CanvasTextMeasurer;
  readonly getActiveZone: () => SurfaceZone;
  readonly getZoneSelection: (zone: SurfaceZone) => SelectionAnchorHead;
  readonly setZoneSelection: (
    zone: SurfaceZone,
    anchor: number,
    head: number,
    affinity: "backward" | "forward",
  ) => void;
  readonly getCaretVisualPoint: (zone: SurfaceZone, pos: number) => CaretVisualPoint | null;
  readonly isTimeTravelScrubbing: () => boolean;
  readonly focusInput: () => void;
  readonly onZoneSwitched: () => void;
  readonly onFloatCommitted: (
    prevLayout: LayoutSnapshot,
    stepSummaries: readonly TraceStepSummary[],
    durationMs: number,
  ) => void;
  readonly onTextDragLanded: () => void;
  readonly onRenderVisible: () => void;
  readonly onNotify: () => void;
}

export interface StagePointerSession {
  readonly pointerController: PointerSelectionController;
  destroy(): void;
}

/**
 * Binds stage-level pointer capture, float selection/drag, text selection drag + auto-scroll,
 * and header/footer margin-band double-click switching onto `ViewportPool.stage`.
 */
export function bindStagePointerSession(deps: StagePointerBindingDeps): StagePointerSession {
  let destroyed = false;
  let autoScrollRaf: number | null = null;
  let lastPointerClientX = 0;
  let lastPointerClientY = 0;

  const pointerController = new PointerSelectionController({
    getActiveZone: deps.getActiveZone,
    classifyZone: (clientX, clientY) => {
      const mapped = deps.viewportPool.mapClientPoint(
        deps.engine.getPlacements(),
        clientX,
        clientY,
      );
      const page = deps.engine.getLayout().pages[mapped.pageIndex];
      return page
        ? detectMarginBandDoubleClick(page, mapped.pageLocalX, mapped.pageLocalY)
        : "body";
    },
    getSelection: deps.getZoneSelection,
    hitTest: (zone, clientX, clientY) => {
      const mapped = deps.viewportPool.mapClientPoint(
        deps.engine.getPlacements(),
        clientX,
        clientY,
      );
      if (zone !== "body") {
        const active = deps.subflowManager.getActiveSession();
        if (active) {
          const bands = deps.subflowManager.layoutPageBands(active.pageIndex);
          const band = active.kind === "header" ? bands.header : bands.footer;
          const hit = hitTestHeaderFooterPoint(
            band,
            mapped.pageLocalX,
            mapped.pageLocalY,
            deps.measurer,
          );
          return { pos: hit.pos, affinity: hit.affinity };
        }
      }
      const hit = hitTestPagePoint(
        deps.engine.getLayout(),
        mapped.pageIndex,
        mapped.pageLocalX,
        mapped.pageLocalY,
        deps.measurer,
      );
      return { pos: hit.pos, affinity: hit.affinity };
    },
    resolveUnitRange: (zone, pos, unit) => {
      const doc =
        zone !== "body" && deps.subflowManager.getActiveSession()
          ? deps.subflowManager.getActiveSession()!.state.doc
          : deps.engine.getState().doc;
      return resolveTextUnitRange(doc, pos, unit);
    },
    onSetSelection: deps.setZoneSelection,
    onSwitchSurfaceZone: (targetZone, clientX, clientY) => {
      const mapped = deps.viewportPool.mapClientPoint(
        deps.engine.getPlacements(),
        clientX,
        clientY,
      );
      if (targetZone === "body") {
        deps.subflowManager.closeSubflowSession("double_click_body");
        const hit = hitTestPagePoint(
          deps.engine.getLayout(),
          mapped.pageIndex,
          mapped.pageLocalX,
          mapped.pageLocalY,
          deps.measurer,
        );
        deps.engine.setSelection({
          kind: "text",
          anchor: hit.pos,
          head: hit.pos,
          affinity: hit.affinity,
        });
      } else {
        deps.floatController.clearSelection();
        const res = deps.subflowManager.openSubflowSession(mapped.pageIndex, targetZone);
        if (res.opened) deps.subflowManager.clickSubflowPoint(mapped.pageLocalX, mapped.pageLocalY);
      }
      deps.onZoneSwitched();
    },
    getCaretPoint: deps.getCaretVisualPoint,
    hitTestVerticalStep: (zone, currentPos, goalColumnX, direction) => {
      const stack = deps.engine.getPlacements();
      if (zone !== "body") {
        const active = deps.subflowManager.getActiveSession();
        if (!active) return null;
        const bands = deps.subflowManager.layoutPageBands(active.pageIndex);
        const band = active.kind === "header" ? bands.header : bands.footer;
        if (band.lines.length <= 1) return null;
        const lineIdx = band.lines.findIndex(
          (l) => currentPos >= l.posFrom && currentPos <= l.posTo,
        );
        const nextIdx = direction === "up" ? lineIdx - 1 : lineIdx + 1;
        if (lineIdx === -1 || nextIdx < 0 || nextIdx >= band.lines.length) return null;
        const targetLine = band.lines[nextIdx]!;
        const pl = stack.placements[active.pageIndex] ?? stack.placements[0];
        const pageLeft = pl
          ? computePageLeft(stack, pl.page.pageWidth, DEFAULT_CANVAS_PAD_X)
          : DEFAULT_CANVAS_PAD_X;
        const hit = hitTestHeaderFooterPoint(
          band,
          goalColumnX - pageLeft,
          targetLine.y + targetLine.height / 2,
          deps.measurer,
        );
        return { pos: hit.pos, affinity: hit.affinity };
      }
      const layout = deps.engine.getLayout();
      const sel = deps.engine.getState().selection;
      const caretGeom = queryCaretGeometry(layout, currentPos, sel.affinity, deps.measurer);
      const pl = stack.placements[caretGeom.pageIndex] ?? stack.placements[0];
      const pageLeft = pl
        ? computePageLeft(stack, pl.page.pageWidth, DEFAULT_CANVAS_PAD_X)
        : DEFAULT_CANVAS_PAD_X;
      const step = stepVerticalCaret(
        layout,
        currentPos,
        direction,
        goalColumnX - pageLeft,
        sel.affinity,
        deps.measurer,
      );
      return { pos: step.pos, affinity: step.affinity };
    },
  });

  const stopAutoScroll = (): void => {
    if (autoScrollRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(autoScrollRaf);
    }
    autoScrollRaf = null;
  };

  const stepAutoScroll = (): void => {
    autoScrollRaf = null;
    if (destroyed || !pointerController.isDragActive()) return;
    const stageRect = deps.viewportPool.stage.getBoundingClientRect();
    let deltaY = 0;
    if (lastPointerClientY < stageRect.top + AUTO_SCROLL_EDGE_PX) deltaY = -AUTO_SCROLL_STEP_PX;
    else if (lastPointerClientY > stageRect.bottom - AUTO_SCROLL_EDGE_PX) {
      deltaY = AUTO_SCROLL_STEP_PX;
    }
    if (deltaY !== 0) {
      deps.viewportPool.stage.scrollTop += deltaY;
      pointerController.handleMouseMove(lastPointerClientX, lastPointerClientY);
      if (typeof requestAnimationFrame === "function") {
        autoScrollRaf = requestAnimationFrame(stepAutoScroll);
      }
    }
  };

  const trySetCapture = (pointerId: number): void => {
    if (typeof deps.viewportPool.stage.setPointerCapture !== "function") return;
    try {
      deps.viewportPool.stage.setPointerCapture(pointerId);
    } catch {
      // Ignore synthetic event capture errors
    }
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (e.button === 0) e.preventDefault();
    deps.focusInput();
    lastPointerClientX = e.clientX;
    lastPointerClientY = e.clientY;

    if (
      e.button === 0 &&
      deps.getActiveZone() === "body" &&
      !deps.isTimeTravelScrubbing() &&
      !deps.engine.getState().doc.attrs.readOnly
    ) {
      const mapped = deps.viewportPool.mapClientPoint(
        deps.engine.getPlacements(),
        e.clientX,
        e.clientY,
      );
      const action = deps.floatController.handlePointerDown(
        deps.engine.getLayout().pages[mapped.pageIndex],
        mapped.pageIndex,
        mapped.pageLocalX,
        mapped.pageLocalY,
        e.clientX,
        e.clientY,
      );
      if (action === "captured") {
        trySetCapture(e.pointerId);
        deps.onRenderVisible();
        deps.onNotify();
        return;
      }
      if (action === "cleared") {
        deps.onRenderVisible();
        deps.onNotify();
      }
    }

    if (e.button === 0) trySetCapture(e.pointerId);
    pointerController.handleMouseDown({
      x: e.clientX,
      y: e.clientY,
      detail: e.detail,
      shiftKey: e.shiftKey,
      button: e.button,
    });
  };

  const onPointerMove = (e: PointerEvent): void => {
    lastPointerClientX = e.clientX;
    lastPointerClientY = e.clientY;
    if (deps.floatController.isDragging()) {
      const { scale } = deps.viewportPool.getStackRectAndScale(deps.engine.getPlacements());
      deps.floatController.handlePointerMove(e.clientX, e.clientY, scale, deps.engine.getLayout());
      deps.onRenderVisible();
      return;
    }
    if (!pointerController.isDragActive()) return;
    pointerController.handleMouseMove(e.clientX, e.clientY);
    const stageRect = deps.viewportPool.stage.getBoundingClientRect();
    const nearEdge =
      e.clientY < stageRect.top + AUTO_SCROLL_EDGE_PX ||
      e.clientY > stageRect.bottom - AUTO_SCROLL_EDGE_PX;
    if (nearEdge && autoScrollRaf === null && typeof requestAnimationFrame === "function") {
      autoScrollRaf = requestAnimationFrame(stepAutoScroll);
    } else if (!nearEdge) {
      stopAutoScroll();
    }
  };

  const onPointerUp = (e: PointerEvent): void => {
    stopAutoScroll();
    if (typeof deps.viewportPool.stage.releasePointerCapture === "function") {
      try {
        deps.viewportPool.stage.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if not captured
      }
    }

    const floatDone = deps.floatController.completePointerUp();
    if (floatDone.wasDragging) {
      if (
        !deps.isTimeTravelScrubbing() &&
        floatDone.floatId !== undefined &&
        floatDone.deltaY !== undefined
      ) {
        const prevLayout = deps.engine.getLayout();
        const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
        const moved = deps.engine.moveFloatingObstacle(floatDone.floatId, floatDone.deltaY);
        const durationMs =
          (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
        if (moved.moved) {
          deps.subflowManager.setHostDocument(deps.engine.getState().doc);
          deps.onFloatCommitted(prevLayout, moved.stepSummaries, durationMs);
          return;
        }
      }
      deps.onRenderVisible();
      return;
    }

    if (!pointerController.isDragActive()) return;
    pointerController.handleMouseUp();
    deps.onTextDragLanded();
  };

  const onDoubleClick = (e: MouseEvent): void => {
    if (pointerController.handleDoubleClick()) {
      pointerController.handleMouseDown({
        x: e.clientX,
        y: e.clientY,
        detail: 2,
        shiftKey: e.shiftKey,
        button: e.button,
      });
    }
  };

  const stage = deps.viewportPool.stage;
  stage.addEventListener("pointerdown", onPointerDown);
  stage.addEventListener("pointermove", onPointerMove);
  stage.addEventListener("pointerup", onPointerUp);
  stage.addEventListener("pointercancel", onPointerUp);
  stage.addEventListener("dblclick", onDoubleClick);

  return {
    pointerController,
    destroy: () => {
      destroyed = true;
      stopAutoScroll();
      stage.removeEventListener("pointerdown", onPointerDown);
      stage.removeEventListener("pointermove", onPointerMove);
      stage.removeEventListener("pointerup", onPointerUp);
      stage.removeEventListener("pointercancel", onPointerUp);
      stage.removeEventListener("dblclick", onDoubleClick);
    },
  };
}
