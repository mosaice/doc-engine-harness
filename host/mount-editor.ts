import {
  type AnnotationTable,
  contentSize,
  type DocumentNode,
  nodeSize,
  type ParagraphNode,
  resolvePos,
} from "../src/l0-model/index.ts";
import {
  DocumentEngineCoordinator,
  HeaderFooterSubflowSessionManager,
  type SubflowCommandOutcome,
} from "../src/l1-input/index.ts";
import type { SelectionCandidate } from "../src/l2-selection/index.ts";
import type {
  CommandExecutionOutcome,
  CommandId,
  CommandParams,
} from "../src/l3-commands/index.ts";
import {
  detectMarginBandDoubleClick,
  type HeaderFooterBandLayout,
  type HeaderFooterCatalog,
  hitTestHeaderFooterPoint,
  hitTestPagePoint,
  type LayoutSnapshot,
  type LineBox,
  resolveEffectivePageTokenDelta,
} from "../src/l8-layout/index.ts";
import { paintFormOfCaret, screenPointToPageLocal } from "../src/l9-view/index.ts";
import { CanvasTextMeasurer, formatCanonicalFontCss } from "./canvas-measurer.ts";
import {
  type EditorKeyAction,
  ImeClipboardBridge,
  type TextareaLike,
} from "./ime-clipboard-bridge.ts";
import {
  type CaretVisualPoint,
  type PointerHitResult,
  PointerSelectionController,
  type SelectionAnchorHead,
} from "./pointer-selection-controller.ts";
import type {
  ClipboardPastePayload,
  ClipboardSerializeResult,
  ResolvedFontStyle,
  SurfaceZone,
  TextUnitRange,
} from "./types.ts";

export interface MountEditorOptions {
  readonly engine?: DocumentEngineCoordinator;
  readonly initialDoc?: DocumentNode;
  readonly initialAnnotations?: AnnotationTable;
  readonly initialHeaderFooterCatalog?: HeaderFooterCatalog;
  readonly clientId?: string;
  readonly measurer?: CanvasTextMeasurer;
  readonly fontFamily?: string;
  readonly baseFontSizePx?: number;
  readonly caretBlinkMs?: number;
  readonly onChange?: () => void;
  readonly textarea?: TextareaLike;
}

export interface MountedDocumentEditor {
  getEngine(): DocumentEngineCoordinator;
  getSubflowManager(): HeaderFooterSubflowSessionManager;
  getMeasurer(): CanvasTextMeasurer;
  getActiveZone(): SurfaceZone;
  dispatch(
    commandId: CommandId,
    params?: CommandParams,
  ): CommandExecutionOutcome | SubflowCommandOutcome;
  setSelection(candidate: SelectionCandidate): void;
  focus(): void;
  render(): void;
  destroy(): void;
}

const DEFAULT_FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
const DEFAULT_BASE_FONT_SIZE_PX = 14;
const DEFAULT_CARET_BLINK_MS = 530;
const CANVAS_PAD_X = 24;

function resolveParagraphFontSize(para: ParagraphNode | null, baseSize: number): number {
  const level = para?.attrs.outlineLevel;
  if (level === 1) return Math.round(baseSize * 1.6);
  if (level === 2) return Math.round(baseSize * 1.35);
  if (level === 3) return Math.round(baseSize * 1.15);
  return baseSize;
}

function buildParagraphLookup(doc: DocumentNode): ReadonlyMap<string, ParagraphNode> {
  const map = new Map<string, ParagraphNode>();
  for (const block of doc.children) {
    if (block.kind === "paragraph") {
      map.set(block.id, block);
    } else {
      for (const row of block.children) {
        for (const cell of row.children) {
          for (const inner of cell.children) {
            if (inner.kind === "paragraph") {
              map.set(inner.id, inner);
            }
          }
        }
      }
    }
  }
  return map;
}

function extractParagraphPlainText(para: ParagraphNode): string {
  let out = "";
  for (const child of para.children) {
    if (child.kind === "text") {
      out += child.text;
    } else if (child.kind === "hard_break") {
      out += "\n";
    } else {
      out += " ";
    }
  }
  return out;
}

function isWordChar(ch: string): boolean {
  return /[\p{L}\p{N}_]/u.test(ch);
}

function resolveUnitRangeInDoc(
  doc: DocumentNode,
  pos: number,
  unit: "word" | "paragraph",
): TextUnitRange {
  const maxPos = contentSize(doc);
  const clamped = Math.max(0, Math.min(maxPos, pos));
  const resolved = resolvePos(doc, clamped);
  const parent = resolved.parent;

  if (parent.kind !== "paragraph") {
    return { from: clamped, to: clamped };
  }

  const paraContentStart = resolved.pos - resolved.parentOffset;
  const paraContentEnd = paraContentStart + contentSize(parent);

  if (unit === "paragraph") {
    return { from: paraContentStart, to: paraContentEnd };
  }

  const text = extractParagraphPlainText(parent);
  if (text.length === 0) {
    return { from: paraContentStart, to: paraContentEnd };
  }

  const rel = Math.max(0, Math.min(text.length, clamped - paraContentStart));
  let start = rel;
  let end = rel;

  if (start < text.length && isWordChar(text[start]!)) {
    while (start > 0 && isWordChar(text[start - 1]!)) start -= 1;
    while (end < text.length && isWordChar(text[end]!)) end += 1;
  } else if (start > 0 && isWordChar(text[start - 1]!)) {
    start -= 1;
    while (start > 0 && isWordChar(text[start - 1]!)) start -= 1;
  } else if (end < text.length) {
    end += 1;
  }

  return {
    from: paraContentStart + start,
    to: paraContentStart + end,
  };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function serializeSelectionRange(
  doc: DocumentNode,
  from: number,
  to: number,
): ClipboardSerializeResult | null {
  if (to <= from) return null;

  const paragraphs: string[] = [];
  const htmlParts: string[] = [];
  let cursor = 0;

  for (const block of doc.children) {
    const bSize = nodeSize(block);
    const bEnd = cursor + bSize;
    if (bEnd <= from || cursor >= to) {
      cursor = bEnd;
      continue;
    }

    if (block.kind === "paragraph") {
      let pText = "";
      let pHtml = "";
      let inlineCursor = cursor + 1;
      for (const child of block.children) {
        if (child.kind === "text") {
          const cEnd = inlineCursor + child.text.length;
          const s = Math.max(inlineCursor, from);
          const e = Math.min(cEnd, to);
          if (e > s) {
            const slice = child.text.slice(s - inlineCursor, e - inlineCursor);
            pText += slice;
            let chunk = escapeHtml(slice);
            if (child.marks.includes("bold")) chunk = `<strong>${chunk}</strong>`;
            if (child.marks.includes("italic")) chunk = `<em>${chunk}</em>`;
            if (child.marks.includes("underline")) chunk = `<u>${chunk}</u>`;
            pHtml += chunk;
          }
          inlineCursor = cEnd;
        } else {
          const cEnd = inlineCursor + 1;
          if (inlineCursor >= from && cEnd <= to) {
            if (child.kind === "hard_break") {
              pText += "\n";
              pHtml += "<br>";
            }
          }
          inlineCursor = cEnd;
        }
      }
      paragraphs.push(pText);
      htmlParts.push(`<p>${pHtml}</p>`);
    }

    cursor = bEnd;
  }

  const plainText = paragraphs.join("\n");
  return {
    privateJson: JSON.stringify({ paragraphs }),
    html: htmlParts.join(""),
    plainText,
  };
}

function stepHorizontalPos(doc: DocumentNode, currentPos: number, delta: -1 | 1): number {
  const maxPos = Math.max(1, contentSize(doc) - 1);
  let next = Math.max(1, Math.min(maxPos, currentPos + delta));

  // Avoid landing inside a UTF-16 surrogate pair when stepping through text.
  const resolved = resolvePos(doc, next);
  if (resolved.parent.kind === "paragraph") {
    const text = extractParagraphPlainText(resolved.parent);
    const rel = resolved.parentOffset;
    if (rel > 0 && rel < text.length) {
      const prevCode = text.charCodeAt(rel - 1);
      const currCode = text.charCodeAt(rel);
      if (prevCode >= 0xd800 && prevCode <= 0xdbff && currCode >= 0xdc00 && currCode <= 0xdfff) {
        next = Math.max(1, Math.min(maxPos, next + delta));
      }
    }
  }
  return next;
}

function computeLinePosX(line: LineBox, modelPos: number, pageDelta: number): number {
  const localPos = modelPos - pageDelta;
  if (localPos <= line.posFrom) return line.x;
  if (localPos >= line.posTo) {
    const last = line.fragments[line.fragments.length - 1];
    return last ? last.x + last.width : line.x;
  }
  for (const frag of line.fragments) {
    if (localPos <= frag.posFrom) return frag.x;
    if (localPos <= frag.posTo) {
      const span = Math.max(1, frag.posTo - frag.posFrom);
      const ratio = (localPos - frag.posFrom) / span;
      return frag.x + frag.width * ratio;
    }
  }
  return line.x + line.width;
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

function drawBandOnCanvas(
  ctx: CanvasRenderingContext2D,
  band: HeaderFooterBandLayout,
  pageLeft: number,
  toScreenY: (localY: number) => number,
  isActiveBand: boolean,
  activeCaretPos: number | null,
  caretVisible: boolean,
  fontFamily: string,
): void {
  const bx = pageLeft + band.x;
  const by = toScreenY(band.y);

  ctx.save();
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
    const ly = toScreenY(line.y);
    for (const frag of line.fragments) {
      const fx = pageLeft + frag.x;
      const fy = toScreenY(frag.y);
      const style: ResolvedFontStyle = {
        fontFamily,
        fontSizePx: 11,
        fontWeight: frag.marks.includes("bold") ? 700 : 400,
        fontStyle: frag.marks.includes("italic") ? "italic" : "normal",
      };
      ctx.font = formatCanonicalFontCss(style);
      ctx.fillStyle = isActiveBand ? "#1a1f2c" : "#6c768c";
      ctx.fillText(frag.text, fx, fy + 13);
    }

    if (
      isActiveBand &&
      caretVisible &&
      activeCaretPos !== null &&
      activeCaretPos >= line.posFrom &&
      activeCaretPos <= line.posTo
    ) {
      const cx = pageLeft + computeLinePosX(line, activeCaretPos, 0);
      ctx.fillStyle = "#2563eb";
      ctx.fillRect(cx, ly + 1, 2, line.height - 2);
    }
  }
  ctx.restore();
}

/**
 * Embeddable Document Editor Runtime Host (`mountEditor`).
 * Wires `DocumentEngineCoordinator`, `HeaderFooterSubflowSessionManager`, `CanvasTextMeasurer`,
 * `ImeClipboardBridge`, and `PointerSelectionController` into a HiDPI Canvas shell.
 */
export function mountEditor(
  container: HTMLElement,
  options: MountEditorOptions = {},
): MountedDocumentEditor {
  const engine =
    options.engine ??
    new DocumentEngineCoordinator(
      options.initialDoc,
      options.initialAnnotations,
      options.clientId ?? "host_client",
    );
  const subflowManager = new HeaderFooterSubflowSessionManager(
    engine.getState().doc,
    options.initialHeaderFooterCatalog,
    engine.getFocusOwner(),
  );

  const fontFamily = options.fontFamily ?? DEFAULT_FONT_FAMILY;
  const baseFontSizePx = options.baseFontSizePx ?? DEFAULT_BASE_FONT_SIZE_PX;
  const caretBlinkMs = options.caretBlinkMs ?? DEFAULT_CARET_BLINK_MS;

  let caretVisible = true;
  let caretBlinkTimer: ReturnType<typeof setInterval> | null = null;
  let destroyed = false;

  const ownsMeasurer = !options.measurer;
  const measurer =
    options.measurer ??
    new CanvasTextMeasurer({
      onFontReady: () => {
        if (!destroyed) render();
      },
    });

  // Ensure container can host an absolutely positioned hidden `<textarea>` cleanly.
  if (container.style.position === "" || container.style.position === "static") {
    container.style.position = "relative";
  }

  const canvas = document.createElement("canvas");
  canvas.style.display = "block";
  canvas.style.cursor = "text";
  container.appendChild(canvas);
  const ctx = canvas.getContext("2d");

  const getActiveZone = (): SurfaceZone => {
    const active = subflowManager.getActiveSession();
    return active ? active.kind : "body";
  };

  const resetCaretBlink = (): void => {
    caretVisible = true;
    if (caretBlinkTimer !== null) {
      clearInterval(caretBlinkTimer);
    }
    caretBlinkTimer = setInterval(() => {
      if (destroyed) return;
      caretVisible = !caretVisible;
      render();
    }, caretBlinkMs);
  };

  const getActiveDoc = (): DocumentNode => {
    const active = subflowManager.getActiveSession();
    return active ? active.state.doc : engine.getState().doc;
  };

  const getZoneSelection = (zone: SurfaceZone): SelectionAnchorHead => {
    if (zone !== "body") {
      const active = subflowManager.getActiveSession();
      if (active) {
        return {
          anchor: active.state.selection.anchor,
          head: active.state.selection.head,
          affinity: active.state.selection.affinity,
        };
      }
    }
    const sel = engine.getState().selection;
    return { anchor: sel.anchor, head: sel.head, affinity: sel.affinity };
  };

  const setZoneSelection = (
    zone: SurfaceZone,
    anchor: number,
    head: number,
    affinity: "backward" | "forward",
  ): void => {
    if (zone !== "body" && subflowManager.getActiveSession()) {
      subflowManager.setSubflowSelection({ kind: "text", anchor, head, affinity });
    } else {
      engine.setSelection({ kind: "text", anchor, head, affinity });
    }
    resetCaretBlink();
    render();
    options.onChange?.();
  };

  const getCaretVisualPoint = (zone: SurfaceZone, pos: number): CaretVisualPoint | null => {
    if (zone !== "body") {
      const active = subflowManager.getActiveSession();
      if (!active) return null;
      const bands = subflowManager.layoutPageBands(active.pageIndex);
      const band = active.kind === "header" ? bands.header : bands.footer;
      const stack = engine.getPlacements();
      const pl = stack.placements[active.pageIndex] ?? stack.placements[0];
      if (!pl) return null;
      const pageLeft =
        CANVAS_PAD_X + (stack.totalCanvasWidth - CANVAS_PAD_X * 2 - pl.page.pageWidth) / 2;
      for (const line of band.lines) {
        if (pos >= line.posFrom && pos <= line.posTo) {
          return {
            x: pageLeft + computeLinePosX(line, pos, 0),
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
      engine.getLayout(),
      engine.getPlacements(),
      pos,
      engine.getState().selection.affinity,
      CANVAS_PAD_X,
    );
    return { x: caret.screenX, y: caret.screenY };
  };

  const hitTestVerticalInBody = (
    layout: LayoutSnapshot,
    currentPos: number,
    goalColumnX: number,
    direction: "up" | "down",
  ): PointerHitResult | null => {
    const stack = engine.getPlacements();
    const flatLines: Array<{
      readonly pageIndex: number;
      readonly pageLeft: number;
      readonly line: LineBox;
      readonly delta: number;
    }> = [];

    for (const pl of stack.placements) {
      const pageLeft =
        CANVAS_PAD_X + (stack.totalCanvasWidth - CANVAS_PAD_X * 2 - pl.page.pageWidth) / 2;
      const delta = resolveEffectivePageTokenDelta(layout, pl.pageIndex);
      for (const line of pl.page.lines) {
        flatLines.push({ pageIndex: pl.pageIndex, pageLeft, line, delta });
      }
    }

    let currentIdx = -1;
    for (let i = 0; i < flatLines.length; i += 1) {
      const entry = flatLines[i]!;
      const from = entry.line.posFrom + entry.delta;
      const to = entry.line.posTo + entry.delta;
      if (currentPos >= from && currentPos <= to) {
        currentIdx = i;
        break;
      }
    }
    if (currentIdx === -1) return null;

    const targetIdx = direction === "up" ? currentIdx - 1 : currentIdx + 1;
    if (targetIdx < 0 || targetIdx >= flatLines.length) return null;

    const target = flatLines[targetIdx]!;
    const hit = hitTestPagePoint(
      layout,
      target.pageIndex,
      goalColumnX - target.pageLeft,
      target.line.y + target.line.height / 2,
    );
    return { pos: hit.pos, affinity: hit.affinity };
  };

  const pointerController = new PointerSelectionController({
    getActiveZone,
    classifyZone: (x, y) => {
      const pageCoord = screenPointToPageLocal(engine.getPlacements(), x, y, CANVAS_PAD_X);
      const page = engine.getLayout().pages[pageCoord.pageIndex];
      if (!page) return "body";
      return detectMarginBandDoubleClick(page, pageCoord.pageLocalX, pageCoord.pageLocalY);
    },
    getSelection: getZoneSelection,
    hitTest: (zone, x, y) => {
      const pageCoord = screenPointToPageLocal(engine.getPlacements(), x, y, CANVAS_PAD_X);
      if (zone !== "body") {
        const active = subflowManager.getActiveSession();
        if (active) {
          const bands = subflowManager.layoutPageBands(active.pageIndex);
          const band = active.kind === "header" ? bands.header : bands.footer;
          const hit = hitTestHeaderFooterPoint(band, pageCoord.pageLocalX, pageCoord.pageLocalY);
          return { pos: hit.pos, affinity: hit.affinity };
        }
      }
      const hit = hitTestPagePoint(
        engine.getLayout(),
        pageCoord.pageIndex,
        pageCoord.pageLocalX,
        pageCoord.pageLocalY,
      );
      return { pos: hit.pos, affinity: hit.affinity };
    },
    resolveUnitRange: (zone, pos, unit) => {
      const doc =
        zone !== "body" && subflowManager.getActiveSession()
          ? subflowManager.getActiveSession()!.state.doc
          : engine.getState().doc;
      return resolveUnitRangeInDoc(doc, pos, unit);
    },
    onSetSelection: setZoneSelection,
    onSwitchSurfaceZone: (targetZone, x, y) => {
      const pageCoord = screenPointToPageLocal(engine.getPlacements(), x, y, CANVAS_PAD_X);
      if (targetZone === "body") {
        subflowManager.closeSubflowSession("double_click_body");
        const hit = hitTestPagePoint(
          engine.getLayout(),
          pageCoord.pageIndex,
          pageCoord.pageLocalX,
          pageCoord.pageLocalY,
        );
        engine.setSelection({
          kind: "text",
          anchor: hit.pos,
          head: hit.pos,
          affinity: hit.affinity,
        });
      } else {
        const res = subflowManager.openSubflowSession(pageCoord.pageIndex, targetZone);
        if (res.opened) {
          subflowManager.clickSubflowPoint(pageCoord.pageLocalX, pageCoord.pageLocalY);
        }
      }
      resetCaretBlink();
      render();
      options.onChange?.();
    },
    getCaretPoint: getCaretVisualPoint,
    hitTestVerticalStep: (zone, currentPos, goalColumnX, direction) => {
      if (zone !== "body") return null;
      return hitTestVerticalInBody(engine.getLayout(), currentPos, goalColumnX, direction);
    },
  });

  const dispatchActive = (
    commandId: CommandId,
    params?: CommandParams,
  ): CommandExecutionOutcome | SubflowCommandOutcome => {
    pointerController.resetGoalColumnX();
    const res = subflowManager.getActiveSession()
      ? subflowManager.dispatchSubflowCommand(commandId, params)
      : engine.dispatchCommand(commandId, params);
    if (!subflowManager.getActiveSession()) {
      subflowManager.setHostDocument(engine.getState().doc);
    }
    resetCaretBlink();
    render();
    options.onChange?.();
    return res;
  };

  const handleKeyAction = (action: EditorKeyAction): void => {
    const zone = getActiveZone();
    switch (action.type) {
      case "enter":
        dispatchActive("enter_key");
        break;
      case "shift_enter":
        dispatchActive("insert_text", { text: "\n" });
        break;
      case "backspace":
        dispatchActive("delete_backward");
        break;
      case "delete":
        dispatchActive("delete_forward");
        break;
      case "bold":
        dispatchActive("toggle_bold");
        break;
      case "italic":
      case "underline":
        // Reserved for Round 2 L3 formatting command bindings.
        break;
      case "undo":
        pointerController.resetGoalColumnX();
        if (subflowManager.getActiveSession()) {
          subflowManager.undoSubflow();
        } else {
          engine.undo();
          subflowManager.setHostDocument(engine.getState().doc);
        }
        resetCaretBlink();
        render();
        options.onChange?.();
        break;
      case "redo":
        pointerController.resetGoalColumnX();
        if (subflowManager.getActiveSession()) {
          subflowManager.redoSubflow();
        } else {
          engine.redo();
          subflowManager.setHostDocument(engine.getState().doc);
        }
        resetCaretBlink();
        render();
        options.onChange?.();
        break;
      case "select_all": {
        pointerController.resetGoalColumnX();
        const doc = getActiveDoc();
        const maxPos = Math.max(1, contentSize(doc) - 1);
        setZoneSelection(zone, 1, maxPos, "forward");
        break;
      }
      case "escape":
        if (subflowManager.getActiveSession()) {
          pointerController.resetGoalColumnX();
          subflowManager.closeSubflowSession("escape_key");
          resetCaretBlink();
          render();
          options.onChange?.();
        }
        break;
      case "arrow":
        if (action.direction === "up" || action.direction === "down") {
          pointerController.moveVertical(action.direction, action.shiftKey);
        } else {
          pointerController.resetGoalColumnX();
          const doc = getActiveDoc();
          const sel = getZoneSelection(zone);
          const nextPos = stepHorizontalPos(doc, sel.head, action.direction === "left" ? -1 : 1);
          const anchor = action.shiftKey ? sel.anchor : nextPos;
          setZoneSelection(
            zone,
            anchor,
            nextPos,
            action.direction === "left" ? "backward" : "forward",
          );
        }
        break;
    }
  };

  const imeBridge = new ImeClipboardBridge({
    container,
    ...(options.textarea ? { textarea: options.textarea } : {}),
    handlers: {
      onCompositionStart: () => {
        engine.startComposition();
        resetCaretBlink();
        render();
      },
      onCompositionUpdate: (preeditText) => {
        engine.updateComposition(preeditText);
        resetCaretBlink();
        render();
      },
      onCompositionEnd: (committedText) => {
        pointerController.resetGoalColumnX();
        if (subflowManager.getActiveSession()) {
          engine.endComposition("");
          if (committedText.length > 0) {
            subflowManager.dispatchSubflowCommand("insert_text", { text: committedText });
          }
        } else if (committedText.length > 0) {
          engine.endComposition(committedText);
          subflowManager.setHostDocument(engine.getState().doc);
        } else {
          engine.endComposition("");
        }
        resetCaretBlink();
        render();
        options.onChange?.();
      },
      onInsertText: (text) => {
        dispatchActive("insert_text", { text });
      },
      onKeyAction: (action) => {
        handleKeyAction(action);
      },
      onCopy: () => {
        const active = subflowManager.getActiveSession();
        const state = active ? active.state : engine.getState();
        return serializeSelectionRange(state.doc, state.selection.from, state.selection.to);
      },
      onCut: () => {
        const active = subflowManager.getActiveSession();
        const state = active ? active.state : engine.getState();
        if (state.doc.attrs.readOnly || state.selection.empty) return;
        dispatchActive("delete_backward");
      },
      onPaste: (payload: ClipboardPastePayload) => {
        pointerController.resetGoalColumnX();
        if (subflowManager.getActiveSession()) {
          if (payload.plainText) {
            subflowManager.dispatchSubflowCommand("insert_text", { text: payload.plainText });
          }
        } else {
          engine.paste({
            ...(payload.privateJson !== undefined ? { privateJson: payload.privateJson } : {}),
            ...(payload.html !== undefined ? { html: payload.html } : {}),
            ...(payload.plainText !== undefined ? { plainText: payload.plainText } : {}),
          });
          subflowManager.setHostDocument(engine.getState().doc);
        }
        resetCaretBlink();
        render();
        options.onChange?.();
      },
    },
  });

  const canvasCoords = (e: MouseEvent): { readonly x: number; readonly y: number } => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const onCanvasMouseDown = (e: MouseEvent): void => {
    imeBridge.focusEditorInput();
    const pt = canvasCoords(e);
    pointerController.handleMouseDown({
      x: pt.x,
      y: pt.y,
      detail: e.detail,
      shiftKey: e.shiftKey,
      button: e.button,
    });
  };

  const onCanvasDoubleClick = (): void => {
    pointerController.handleDoubleClick();
  };

  const onWindowMouseMove = (e: MouseEvent): void => {
    if (!pointerController.isDragActive()) return;
    const pt = canvasCoords(e);
    pointerController.handleMouseMove(pt.x, pt.y);
  };

  const onWindowMouseUp = (): void => {
    pointerController.handleMouseUp();
  };

  canvas.addEventListener("mousedown", onCanvasMouseDown);
  canvas.addEventListener("dblclick", onCanvasDoubleClick);
  window.addEventListener("mousemove", onWindowMouseMove);
  window.addEventListener("mouseup", onWindowMouseUp);

  const render = (): void => {
    if (destroyed || !ctx) return;
    const state = engine.getState();
    const layout = engine.getLayout();
    const stack = engine.getPlacements();
    const ime = engine.getImeState();
    const activeSubflow = subflowManager.getActiveSession();
    const paraMap = buildParagraphLookup(state.doc);

    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    canvas.width = Math.ceil(stack.totalCanvasWidth * dpr);
    canvas.height = Math.ceil(stack.totalCanvasHeight * dpr);
    canvas.style.width = `${stack.totalCanvasWidth}px`;
    canvas.style.height = `${stack.totalCanvasHeight}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = "#f1f5f9";
    ctx.fillRect(0, 0, stack.totalCanvasWidth, stack.totalCanvasHeight);

    for (const pl of stack.placements) {
      const page = pl.page;
      const pageLeft =
        CANVAS_PAD_X + (stack.totalCanvasWidth - CANVAS_PAD_X * 2 - page.pageWidth) / 2;
      const cropTop = pl.canonicalVisibleBounds.cropTop;
      const visH = pl.canonicalVisibleBounds.visibleHeight;
      const toScreenY = (localY: number): number => pl.displayOffsetY + (localY - cropTop);

      ctx.save();
      ctx.beginPath();
      ctx.rect(pageLeft, pl.displayOffsetY, page.pageWidth, visH);
      ctx.clip();

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(pageLeft, pl.displayOffsetY, page.pageWidth, visH);
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 1;
      ctx.strokeRect(pageLeft + 0.5, pl.displayOffsetY + 0.5, page.pageWidth - 1, visH - 1);

      if (pl.showHeaderFooter) {
        const bands = subflowManager.layoutPageBands(page.pageIndex);
        const isHeaderActive = activeSubflow !== null && activeSubflow.kind === "header";
        const isFooterActive = activeSubflow !== null && activeSubflow.kind === "footer";
        drawBandOnCanvas(
          ctx,
          bands.header,
          pageLeft,
          toScreenY,
          isHeaderActive,
          isHeaderActive && activeSubflow.pageIndex === page.pageIndex
            ? activeSubflow.state.selection.head
            : null,
          caretVisible,
          fontFamily,
        );
        drawBandOnCanvas(
          ctx,
          bands.footer,
          pageLeft,
          toScreenY,
          isFooterActive,
          isFooterActive && activeSubflow.pageIndex === page.pageIndex
            ? activeSubflow.state.selection.head
            : null,
          caretVisible,
          fontFamily,
        );
      }

      if (activeSubflow !== null) {
        ctx.save();
        ctx.globalAlpha = 0.5;
      }

      const pageDelta = resolveEffectivePageTokenDelta(layout, page.pageIndex);
      for (const line of page.lines) {
        const ly = toScreenY(line.y);
        const lineFrom = line.posFrom + pageDelta;
        const lineTo = line.posTo + pageDelta;

        // Annotation range highlight tint
        for (const ann of state.annotations) {
          const ovFrom = Math.max(lineFrom, ann.start);
          const ovTo = Math.min(lineTo, ann.end);
          if (ovTo > ovFrom) {
            const rx1 = pageLeft + computeLinePosX(line, ovFrom, pageDelta);
            const rx2 = pageLeft + computeLinePosX(line, ovTo, pageDelta);
            ctx.fillStyle =
              ann.kind === "comment" ? "rgba(250, 204, 21, 0.28)" : "rgba(56, 189, 248, 0.2)";
            ctx.fillRect(rx1, ly + 1, Math.max(2, rx2 - rx1), line.height - 2);
          }
        }

        // Character-accurate selection rectangle
        if (!state.selection.empty && activeSubflow === null) {
          const ovFrom = Math.max(lineFrom, state.selection.from);
          const ovTo = Math.min(lineTo, state.selection.to);
          if (ovTo > ovFrom) {
            const sx1 = pageLeft + computeLinePosX(line, ovFrom, pageDelta);
            const sx2 = pageLeft + computeLinePosX(line, ovTo, pageDelta);
            ctx.fillStyle = "rgba(59, 130, 246, 0.25)";
            ctx.fillRect(sx1, ly + 1, Math.max(3, sx2 - sx1), line.height - 2);
          }
        }

        const para = paraMap.get(line.blockId) ?? null;
        const fontSizePx = resolveParagraphFontSize(para, baseFontSizePx);

        for (const frag of line.fragments) {
          const fx = pageLeft + frag.x;
          const fy = toScreenY(frag.y);
          const style: ResolvedFontStyle = {
            fontFamily,
            fontSizePx,
            fontWeight: frag.marks.includes("bold") ? 700 : 400,
            fontStyle: frag.marks.includes("italic") ? "italic" : "normal",
          };
          ctx.font = formatCanonicalFontCss(style);
          ctx.fillStyle = frag.isDynamicField ? "#9c5700" : "#0f172a";
          const baselineY = fy + Math.round(line.height * 0.72);
          ctx.fillText(frag.text, fx, baselineY);

          if (frag.marks.includes("underline")) {
            const textWidth = measurer.measureWidth(frag.text, style);
            ctx.strokeStyle = "#0f172a";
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
      ctx.restore();
    }

    // Paint active body caret + inline wavy-underlined IME preedit preview
    if (activeSubflow === null) {
      const caret = paintFormOfCaret(
        layout,
        stack,
        state.selection.head,
        state.selection.affinity,
        CANVAS_PAD_X,
      );
      imeBridge.updateCaretPosition(caret.screenX, caret.screenY, caret.height);

      if (ime.active && ime.preeditText.length > 0) {
        const preeditStyle: ResolvedFontStyle = {
          fontFamily,
          fontSizePx: baseFontSizePx,
          fontWeight: 400,
          fontStyle: "normal",
        };
        const preeditW = Math.max(12, measurer.measureWidth(ime.preeditText, preeditStyle));
        ctx.save();
        ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
        ctx.fillRect(caret.screenX, caret.screenY + 1, preeditW + 4, caret.height - 2);
        ctx.font = formatCanonicalFontCss(preeditStyle);
        ctx.fillStyle = "#1d4ed8";
        ctx.fillText(
          ime.preeditText,
          caret.screenX + 2,
          caret.screenY + Math.round(caret.height * 0.72),
        );
        drawWavyUnderline(
          ctx,
          caret.screenX + 2,
          caret.screenY + caret.height - 3,
          preeditW,
          "#2563eb",
        );
        ctx.restore();
      } else if (caretVisible) {
        ctx.fillStyle = caret.isProjectedCollapsedCarrier ? "#f59e0b" : "#0f172a";
        ctx.fillRect(caret.screenX, caret.screenY + 2, 2, caret.height - 4);
      }
    } else {
      const pt = getCaretVisualPoint(activeSubflow.kind, activeSubflow.state.selection.head);
      if (pt) {
        imeBridge.updateCaretPosition(pt.x, pt.y, 18);
      }
    }
  };

  resetCaretBlink();
  render();

  return {
    getEngine: () => engine,
    getSubflowManager: () => subflowManager,
    getMeasurer: () => measurer,
    getActiveZone,
    dispatch: dispatchActive,
    setSelection: (candidate: SelectionCandidate) => {
      pointerController.resetGoalColumnX();
      if (subflowManager.getActiveSession()) {
        subflowManager.setSubflowSelection(candidate);
      } else {
        engine.setSelection(candidate);
      }
      resetCaretBlink();
      render();
      options.onChange?.();
    },
    focus: () => {
      imeBridge.focusEditorInput();
    },
    render,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      if (caretBlinkTimer !== null) {
        clearInterval(caretBlinkTimer);
        caretBlinkTimer = null;
      }
      canvas.removeEventListener("mousedown", onCanvasMouseDown);
      canvas.removeEventListener("dblclick", onCanvasDoubleClick);
      window.removeEventListener("mousemove", onWindowMouseMove);
      window.removeEventListener("mouseup", onWindowMouseUp);
      imeBridge.destroy();
      if (ownsMeasurer) {
        measurer.dispose();
      }
      canvas.remove();
    },
  };
}
