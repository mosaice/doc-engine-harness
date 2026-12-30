import {
  extractSubflowPasteText,
  normalizeClipboardPastePayload,
  serializeSelectionRange,
} from "../src/adapters/codecs/index.ts";
import {
  contentSize,
  type DocumentNode,
  extractMarksAtPos,
  type MarkSet,
} from "../src/l0-model/index.ts";
import {
  type CommandId,
  type CommandParams,
  type DocumentEngineCoordinator,
  type FormatPainterMode,
  type HeaderFooterSubflowSessionManager,
  stepFormatPainterStatechart,
} from "../src/l1-input/index.ts";
import { stepHorizontalPosFallback } from "../src/l2-selection/index.ts";
import { computeLinePosX, stepVisualHorizontalInLayout } from "../src/l8-layout/index.ts";
import { computePageLeft, paintFormOfCaret } from "../src/l9-view/index.ts";
import type { CanvasTextMeasurer } from "./canvas-measurer.ts";
import type { CaretScreenRect, TableCellCaretProbe } from "./harness-contracts.ts";
import {
  type EditorKeyAction,
  ImeClipboardBridge,
  type TextareaLike,
} from "./ime-clipboard-bridge.ts";
import type { CaretVisualPoint, SelectionAnchorHead } from "./pointer-selection-controller.ts";
import { DEFAULT_CANVAS_PAD_X } from "./stage-geometry.ts";
import type { ClipboardPastePayload, SurfaceZone } from "./types.ts";

const DEFAULT_CARET_BLINK_MS = 530;

export interface CaretImeCoordinatorDeps {
  readonly stage: HTMLElement;
  readonly textarea?: TextareaLike;
  readonly caretBlinkMs?: number;
  readonly engine: DocumentEngineCoordinator;
  readonly subflowManager: HeaderFooterSubflowSessionManager;
  readonly measurer: CanvasTextMeasurer;
  readonly getActiveZone: () => SurfaceZone;
  readonly getActiveDoc: () => DocumentNode;
  readonly getZoneSelection: (zone: SurfaceZone) => SelectionAnchorHead;
  readonly setZoneSelection: (
    zone: SurfaceZone,
    anchor: number,
    head: number,
    affinity: "backward" | "forward",
  ) => void;
  readonly isTimeTravelScrubbing: () => boolean;
  readonly dispatchCommand: (commandId: CommandId, params?: CommandParams) => void;
  readonly undo: () => void;
  readonly redo: () => void;
  readonly resetGoalColumnX: () => void;
  readonly moveVertical: (direction: "up" | "down", shiftKey: boolean) => void;
  readonly onEscapeKey: () => void;
  readonly onBlinkToggle: () => void;
  readonly onRenderVisible: () => void;
  readonly onAfterCommit: (commandId: string) => void;
  readonly ensureCaretVisible: () => void;
}

/**
 * Coordinates the hidden `<textarea>` IME/clipboard bridge, caret blink timer,
 * visual/logical keyboard navigation, and caret screen-rect probes.
 */
export class CaretImeCoordinator {
  private readonly deps: CaretImeCoordinatorDeps;
  private readonly imeBridge: ImeClipboardBridge;
  private readonly caretBlinkMs: number;
  private caretVisible = true;
  private caretBlinkTimer: ReturnType<typeof setInterval> | null = null;
  private destroyed = false;

  public constructor(deps: CaretImeCoordinatorDeps) {
    this.deps = deps;
    this.caretBlinkMs = deps.caretBlinkMs ?? DEFAULT_CARET_BLINK_MS;

    this.imeBridge = new ImeClipboardBridge({
      container: deps.stage,
      ...(deps.textarea ? { textarea: deps.textarea } : {}),
      handlers: {
        onCompositionStart: () => {
          if (this.deps.isTimeTravelScrubbing()) return;
          this.deps.engine.startComposition();
          this.resetCaretBlink();
          this.deps.onRenderVisible();
        },
        onCompositionUpdate: (preeditText) => {
          if (this.deps.isTimeTravelScrubbing()) return;
          this.deps.engine.updateComposition(preeditText);
          this.resetCaretBlink();
          this.deps.onRenderVisible();
        },
        onCompositionEnd: (committedText) => {
          if (this.deps.isTimeTravelScrubbing()) return;
          this.deps.resetGoalColumnX();
          if (this.deps.subflowManager.getActiveSession()) {
            this.deps.engine.endComposition("");
            if (committedText.length > 0) {
              this.deps.subflowManager.dispatchSubflowCommand("insert_text", {
                text: committedText,
              });
            }
          } else if (committedText.length > 0) {
            this.deps.engine.endComposition(committedText);
            this.deps.subflowManager.setHostDocument(this.deps.engine.getState().doc);
          } else {
            this.deps.engine.endComposition("");
          }
          this.resetCaretBlink();
          this.deps.onAfterCommit("ime_commit");
        },
        onInsertText: (text) => {
          this.deps.dispatchCommand("insert_text", { text });
        },
        onKeyAction: (action) => {
          this.handleKeyAction(action);
        },
        onCopy: () => {
          const active = this.deps.subflowManager.getActiveSession();
          const state = active ? active.state : this.deps.engine.getState();
          return serializeSelectionRange(
            state.doc,
            state.selection.from,
            state.selection.to,
            state.annotations,
          );
        },
        onCut: () => {
          if (this.deps.isTimeTravelScrubbing()) return;
          const active = this.deps.subflowManager.getActiveSession();
          const state = active ? active.state : this.deps.engine.getState();
          if (state.doc.attrs.readOnly || state.selection.empty) return;
          this.deps.dispatchCommand("delete_backward");
        },
        onPaste: (payload: ClipboardPastePayload) => {
          if (this.deps.isTimeTravelScrubbing()) return;
          this.deps.resetGoalColumnX();
          if (this.deps.subflowManager.getActiveSession()) {
            const cleaned = extractSubflowPasteText(payload);
            if (cleaned.length > 0) {
              this.deps.subflowManager.dispatchSubflowCommand("insert_text", { text: cleaned });
            }
          } else {
            const normalized = normalizeClipboardPastePayload(payload);
            this.deps.engine.paste(normalized);
            this.deps.subflowManager.setHostDocument(this.deps.engine.getState().doc);
          }
          this.resetCaretBlink();
          this.deps.onAfterCommit("paste");
        },
      },
    });
  }

  public isCaretVisible(): boolean {
    return this.caretVisible;
  }

  public resetCaretBlink(): void {
    this.caretVisible = true;
    if (this.caretBlinkTimer !== null) {
      clearInterval(this.caretBlinkTimer);
    }
    this.caretBlinkTimer = setInterval(() => {
      if (this.destroyed) return;
      this.caretVisible = !this.caretVisible;
      this.deps.onBlinkToggle();
    }, this.caretBlinkMs);
  }

  public focus(): void {
    this.imeBridge.focusEditorInput();
  }

  public getCaretVisualPoint(zone: SurfaceZone, pos: number): CaretVisualPoint | null {
    if (zone !== "body") {
      const active = this.deps.subflowManager.getActiveSession();
      if (!active) return null;
      const bands = this.deps.subflowManager.layoutPageBands(active.pageIndex);
      const band = active.kind === "header" ? bands.header : bands.footer;
      const stack = this.deps.engine.getPlacements();
      const pl = stack.placements[active.pageIndex] ?? stack.placements[0];
      if (!pl) return null;
      const pageLeft = computePageLeft(stack, pl.page.pageWidth, DEFAULT_CANVAS_PAD_X);
      for (const line of band.lines) {
        if (pos >= line.posFrom && pos <= line.posTo) {
          return {
            x: pageLeft + computeLinePosX(line, pos, 0, this.deps.measurer),
            y: pl.displayOffsetY + (line.y - pl.canonicalVisibleBounds.cropTop),
          };
        }
      }
      return {
        x: pageLeft + band.x,
        y: pl.displayOffsetY + (band.y - pl.canonicalVisibleBounds.cropTop),
      };
    }

    const caret = paintFormOfCaret(
      this.deps.engine.getLayout(),
      this.deps.engine.getPlacements(),
      pos,
      this.deps.engine.getState().selection.affinity,
      DEFAULT_CANVAS_PAD_X,
      this.deps.measurer,
    );
    return { x: caret.screenX, y: caret.screenY };
  }

  public syncImeTextareaPosition(): void {
    const activeSubflow = this.deps.subflowManager.getActiveSession();
    if (activeSubflow === null) {
      const state = this.deps.engine.getState();
      const caret = paintFormOfCaret(
        this.deps.engine.getLayout(),
        this.deps.engine.getPlacements(),
        state.selection.head,
        state.selection.affinity,
        DEFAULT_CANVAS_PAD_X,
        this.deps.measurer,
      );
      this.imeBridge.updateCaretPosition(caret.screenX, caret.screenY, caret.height);
    } else {
      const pt = this.getCaretVisualPoint(activeSubflow.kind, activeSubflow.state.selection.head);
      if (pt) {
        this.imeBridge.updateCaretPosition(pt.x, pt.y, 18);
      }
    }
  }

  public computeCaretScreenRect(
    targetZone: SurfaceZone,
    pos: number,
    stackRect: { readonly left: number; readonly top: number },
    scale: number,
  ): CaretScreenRect | null {
    const pt = this.getCaretVisualPoint(targetZone, pos);
    if (!pt) return null;
    return {
      left: stackRect.left + pt.x * scale,
      top: stackRect.top + pt.y * scale,
      width: Math.max(1, 2 * scale),
      height: 18 * scale,
      zone: targetZone,
      pos,
    };
  }

  public findTableCellCaretProbe(
    stackRect: { readonly left: number; readonly top: number },
    scale: number,
  ): TableCellCaretProbe | null {
    const layout = this.deps.engine.getLayout();
    for (let pageIdx = 0; pageIdx < layout.pages.length; pageIdx += 1) {
      const page = layout.pages[pageIdx];
      if (!page?.tableCells || page.tableCells.length === 0) continue;
      for (const cell of page.tableCells) {
        if (cell.isRepeatedTableHeader) continue;
        for (const line of page.lines) {
          if (line.listMarkerText || line.isRepeatedTableHeader) continue;
          if (line.width <= 0) continue;
          const sampleX = line.x + Math.min(12, line.width / 2);
          const sampleY = line.y + line.height / 2;
          if (sampleX < cell.x || sampleX > cell.x + cell.width) continue;
          if (sampleY < cell.y || sampleY > cell.y + cell.height) continue;
          for (const pos of [line.posFrom, line.posFrom + 1, line.posTo - 1]) {
            if (pos < 0) continue;
            const rect = this.computeCaretScreenRect("body", pos, stackRect, scale);
            if (rect) return { pageIndex: pageIdx, pos, rect };
          }
        }
      }
    }
    return null;
  }

  private handleKeyAction(action: EditorKeyAction): void {
    const zone = this.deps.getActiveZone();
    switch (action.type) {
      case "enter":
        this.deps.dispatchCommand("enter_key");
        break;
      case "shift_enter":
        this.deps.dispatchCommand("insert_hard_break");
        break;
      case "backspace":
        this.deps.dispatchCommand("delete_backward");
        break;
      case "delete":
        this.deps.dispatchCommand("delete_forward");
        break;
      case "bold":
        this.deps.dispatchCommand("toggle_bold");
        break;
      case "italic":
        this.deps.dispatchCommand("toggle_italic");
        break;
      case "underline":
        this.deps.dispatchCommand("toggle_underline");
        break;
      case "undo":
        this.deps.undo();
        break;
      case "redo":
        this.deps.redo();
        break;
      case "select_all": {
        this.deps.resetGoalColumnX();
        const doc = this.deps.getActiveDoc();
        const maxPos = Math.max(1, contentSize(doc) - 1);
        this.deps.setZoneSelection(zone, 1, maxPos, "forward");
        break;
      }
      case "escape":
        this.deps.onEscapeKey();
        break;
      case "arrow":
        if (action.direction === "up" || action.direction === "down") {
          this.deps.moveVertical(action.direction, action.shiftKey);
          this.deps.ensureCaretVisible();
        } else {
          this.deps.resetGoalColumnX();
          const doc = this.deps.getActiveDoc();
          const sel = this.deps.getZoneSelection(zone);
          if (!action.shiftKey && sel.anchor !== sel.head) {
            const edge =
              action.direction === "left"
                ? Math.min(sel.anchor, sel.head)
                : Math.max(sel.anchor, sel.head);
            this.deps.setZoneSelection(
              zone,
              edge,
              edge,
              action.direction === "left" ? "backward" : "forward",
            );
            this.deps.ensureCaretVisible();
            break;
          }
          const visual =
            zone === "body"
              ? stepVisualHorizontalInLayout(
                  this.deps.engine.getLayout(),
                  sel.head,
                  sel.affinity,
                  action.direction,
                )
              : null;
          const nextPos =
            visual?.pos ??
            stepHorizontalPosFallback(doc, sel.head, action.direction === "left" ? -1 : 1);
          const nextAffinity =
            visual?.affinity ?? (action.direction === "left" ? "backward" : "forward");
          const anchor = action.shiftKey ? sel.anchor : nextPos;
          this.deps.setZoneSelection(zone, anchor, nextPos, nextAffinity);
          this.deps.ensureCaretVisible();
        }
        break;
    }
  }

  public destroy(): void {
    this.destroyed = true;
    if (this.caretBlinkTimer !== null) {
      clearInterval(this.caretBlinkTimer);
      this.caretBlinkTimer = null;
    }
    this.imeBridge.destroy();
  }
}

/**
 * Thin host wrapper over `stepFormatPainterStatechart` (L1) + `applyFormatPainterMarks` (L1/L3).
 * Never hardcodes `MarkType` names.
 */
export class FormatPainterHostController {
  private mode: FormatPainterMode = "inactive";
  private marks: MarkSet = [];

  public getMode(): FormatPainterMode {
    return this.mode;
  }

  public trigger(
    event: "toolbar_single_click" | "toolbar_double_click",
    isReadOnly: boolean,
    doc: DocumentNode,
    headPos: number,
  ): FormatPainterMode {
    if (isReadOnly) return this.mode;
    if (this.mode === "inactive") {
      this.marks = extractMarksAtPos(doc, headPos);
    }
    this.mode = stepFormatPainterStatechart(this.mode, event).nextMode;
    return this.mode;
  }

  public cancel(): FormatPainterMode {
    this.mode = stepFormatPainterStatechart(this.mode, "escape_key").nextMode;
    return this.mode;
  }

  public notifyExternalCommand(): void {
    if (this.mode !== "inactive") {
      this.mode = stepFormatPainterStatechart(this.mode, "undo_or_external_command").nextMode;
    }
  }

  public applyOnLanding(
    zone: SurfaceZone,
    sel: SelectionAnchorHead,
    isScrubbing: boolean,
    engine: DocumentEngineCoordinator,
    subflowManager: HeaderFooterSubflowSessionManager,
  ): boolean {
    if (this.mode === "inactive" || sel.anchor === sel.head) return false;
    const transition = stepFormatPainterStatechart(this.mode, "valid_target_landing");
    if (transition.applyFormatting && !isScrubbing) {
      if (zone !== "body" && subflowManager.getActiveSession()) {
        subflowManager.applySubflowFormatPainterMarks(this.marks);
      } else {
        engine.applyFormatPainterMarks(this.marks);
        subflowManager.setHostDocument(engine.getState().doc);
      }
    }
    this.mode = transition.nextMode;
    return true;
  }
}
