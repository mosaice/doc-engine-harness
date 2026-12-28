import type { SurfaceZone, TextUnitRange } from "./types.ts";

export interface PointerHitResult {
  readonly pos: number;
  readonly affinity: "backward" | "forward";
}

export interface SelectionAnchorHead {
  readonly anchor: number;
  readonly head: number;
  readonly affinity: "backward" | "forward";
}

export interface CaretVisualPoint {
  readonly x: number;
  readonly y: number;
}

export interface PointerDownEventLike {
  readonly x: number;
  readonly y: number;
  readonly detail: number;
  readonly shiftKey: boolean;
  readonly button?: number;
}

export interface PointerSelectionDelegate {
  readonly getActiveZone: () => SurfaceZone;
  readonly classifyZone: (x: number, y: number) => SurfaceZone;
  readonly getSelection: (zone: SurfaceZone) => SelectionAnchorHead;
  readonly hitTest: (zone: SurfaceZone, x: number, y: number) => PointerHitResult;
  readonly resolveUnitRange: (
    zone: SurfaceZone,
    pos: number,
    unit: "word" | "paragraph",
  ) => TextUnitRange;
  readonly onSetSelection: (
    zone: SurfaceZone,
    anchor: number,
    head: number,
    affinity: "backward" | "forward",
  ) => void;
  readonly onSwitchSurfaceZone: (targetZone: SurfaceZone, x: number, y: number) => void;
  readonly getCaretPoint?: (zone: SurfaceZone, pos: number) => CaretVisualPoint | null;
  readonly hitTestVerticalStep?: (
    zone: SurfaceZone,
    currentPos: number,
    goalColumnX: number,
    direction: "up" | "down",
  ) => PointerHitResult | null;
}

type DragMode = "none" | "char" | "word" | "paragraph";

/**
 * Zone-First Multi-Click, Drag-Selection & Subflow Pointer State Machine.
 * - Classifies `(x, y)` into `"header" | "footer" | "body"` BEFORE touching selection.
 * - Cross-zone single-click (`detail === 1`) is a strict no-op (never clamps to body `pos = 0`).
 * - Cross-zone double-click (`detail === 2`) switches surface zone with collapsed caret and
 *   stamps `zoneSwitchedGestureId` so `mousemove`, `mouseup`, `dblclick`, and `detail >= 3`
 *   in the same click train cannot trigger word/paragraph selection.
 * - Same-zone `detail === 1` supports collapsed caret, `Shift+Click` extension, and char drag.
 * - Same-zone `detail === 2` selects word and supports word-snapping drag.
 * - Same-zone `detail >= 3` selects paragraph and supports paragraph-snapping drag.
 * - Owns `goalColumnX` for consecutive vertical caret navigation (`ArrowUp` / `ArrowDown`).
 */
export class PointerSelectionController {
  private readonly delegate: PointerSelectionDelegate;
  private isDragging = false;
  private dragMode: DragMode = "none";
  private dragZone: SurfaceZone = "body";
  private dragAnchorFrom = 0;
  private dragAnchorTo = 0;

  private gestureSeq = 0;
  private activeGestureId = 0;
  private zoneSwitchedGestureId: number | null = null;
  private suppressClickTrain = false;

  private goalColumnX: number | null = null;

  public constructor(delegate: PointerSelectionDelegate) {
    this.delegate = delegate;
  }

  public isDragActive(): boolean {
    return this.isDragging;
  }

  public getZoneSwitchedGestureId(): number | null {
    return this.zoneSwitchedGestureId;
  }

  public getGoalColumnX(): number | null {
    return this.goalColumnX;
  }

  public resetGoalColumnX(): void {
    this.goalColumnX = null;
  }

  public handleMouseDown(e: PointerDownEventLike): void {
    // Ignore non-primary mouse buttons (e.g., right-click context menu).
    if (e.button !== undefined && e.button !== 0) return;

    const detail = Math.max(1, e.detail);
    const activeZone = this.delegate.getActiveZone();
    const targetZone = this.delegate.classifyZone(e.x, e.y);

    this.gestureSeq += 1;
    this.activeGestureId = this.gestureSeq;

    // Fresh primary single click starts a new gesture train, clearing any prior zone-switch suppression.
    if (detail === 1 && this.suppressClickTrain) {
      this.suppressClickTrain = false;
      this.zoneSwitchedGestureId = null;
    }

    // 1) Cross-Zone Protection (Red-Team Bug #2.3A): classify zone FIRST!
    if (targetZone !== activeZone) {
      this.isDragging = false;
      this.dragMode = "none";
      if (detail === 1) {
        // Strict no-op: never clamp header/footer click into body pos=0!
        return;
      }
      if (detail === 2) {
        this.goalColumnX = null;
        this.zoneSwitchedGestureId = this.activeGestureId;
        this.suppressClickTrain = true;
        this.delegate.onSwitchSurfaceZone(targetZone, e.x, e.y);
      }
      return;
    }

    // 2) Suppress trailing multi-click (`detail >= 2`) from a just-completed zone-switch click train.
    if (this.suppressClickTrain) {
      if (detail > 1) {
        this.isDragging = false;
        this.dragMode = "none";
        return;
      }
      // Fresh `detail === 1` click starts a brand-new gesture train.
      this.suppressClickTrain = false;
      this.zoneSwitchedGestureId = null;
    }

    // 3) Same-Zone Selection & Drag
    this.goalColumnX = null;
    const hit = this.delegate.hitTest(activeZone, e.x, e.y);

    if (detail === 1) {
      const prevSel = this.delegate.getSelection(activeZone);
      const anchor = e.shiftKey ? prevSel.anchor : hit.pos;
      this.delegate.onSetSelection(activeZone, anchor, hit.pos, hit.affinity);
      this.isDragging = true;
      this.dragMode = "char";
      this.dragZone = activeZone;
      this.dragAnchorFrom = anchor;
      this.dragAnchorTo = anchor;
      return;
    }

    if (detail === 2) {
      const range = this.delegate.resolveUnitRange(activeZone, hit.pos, "word");
      this.delegate.onSetSelection(activeZone, range.from, range.to, "forward");
      this.isDragging = true;
      this.dragMode = "word";
      this.dragZone = activeZone;
      this.dragAnchorFrom = range.from;
      this.dragAnchorTo = range.to;
      return;
    }

    // detail >= 3: paragraph selection
    const range = this.delegate.resolveUnitRange(activeZone, hit.pos, "paragraph");
    this.delegate.onSetSelection(activeZone, range.from, range.to, "forward");
    this.isDragging = true;
    this.dragMode = "paragraph";
    this.dragZone = activeZone;
    this.dragAnchorFrom = range.from;
    this.dragAnchorTo = range.to;
  }

  public handleMouseMove(x: number, y: number): void {
    if (!this.isDragging) return;
    if (this.zoneSwitchedGestureId === this.activeGestureId) return;

    const activeZone = this.delegate.getActiveZone();
    if (activeZone !== this.dragZone) {
      this.isDragging = false;
      this.dragMode = "none";
      return;
    }

    const hit = this.delegate.hitTest(activeZone, x, y);

    if (this.dragMode === "char") {
      this.delegate.onSetSelection(activeZone, this.dragAnchorFrom, hit.pos, hit.affinity);
      return;
    }

    if (this.dragMode === "word" || this.dragMode === "paragraph") {
      const unit = this.delegate.resolveUnitRange(activeZone, hit.pos, this.dragMode);
      if (unit.from < this.dragAnchorFrom) {
        this.delegate.onSetSelection(activeZone, this.dragAnchorTo, unit.from, "backward");
      } else if (unit.to > this.dragAnchorTo) {
        this.delegate.onSetSelection(activeZone, this.dragAnchorFrom, unit.to, "forward");
      } else {
        this.delegate.onSetSelection(activeZone, this.dragAnchorFrom, this.dragAnchorTo, "forward");
      }
    }
  }

  public handleMouseUp(): void {
    this.isDragging = false;
    this.dragMode = "none";
  }

  /**
   * Guard for native `dblclick` events: returns `false` if this double-click was already
   * consumed by a cross-zone surface switch so callers never run duplicate word selection.
   */
  public handleDoubleClick(): boolean {
    if (this.suppressClickTrain || this.zoneSwitchedGestureId === this.activeGestureId) {
      return false;
    }
    return true;
  }

  /**
   * Moves caret vertically across lines while retaining `goalColumnX` across consecutive
   * `ArrowUp` / `ArrowDown` presses. `Shift+ArrowUp/Down` extends `head` while keeping `anchor`.
   */
  public moveVertical(direction: "up" | "down", shiftKey: boolean): boolean {
    const activeZone = this.delegate.getActiveZone();
    const sel = this.delegate.getSelection(activeZone);

    if (this.goalColumnX === null) {
      const pt = this.delegate.getCaretPoint?.(activeZone, sel.head);
      if (!pt) return false;
      this.goalColumnX = pt.x;
    }

    const next = this.delegate.hitTestVerticalStep?.(
      activeZone,
      sel.head,
      this.goalColumnX,
      direction,
    );
    if (!next) return false;

    const anchor = shiftKey ? sel.anchor : next.pos;
    this.delegate.onSetSelection(activeZone, anchor, next.pos, next.affinity);
    return true;
  }
}
