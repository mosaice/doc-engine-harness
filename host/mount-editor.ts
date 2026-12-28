import {
  type CanonicalDocBundle,
  CanonicalJsonCodec,
  parseHtmlFragmentToBlocks,
  serializeBlocksToHtmlFragment,
} from "../src/adapters/codecs/index.ts";
import {
  type AnnotationTable,
  type BlockNode,
  contentSize,
  createDocument,
  createParagraph,
  createText,
  type DocumentNode,
  type InlineNode,
  type MarkSet,
  nodeSize,
  type ParagraphNode,
  resolvePos,
} from "../src/l0-model/index.ts";
import {
  DocumentEngineCoordinator,
  type FormatPainterMode,
  HeaderFooterSubflowSessionManager,
  type SubflowCommandOutcome,
  stepFormatPainterStatechart,
} from "../src/l1-input/index.ts";
import type { SelectionCandidate } from "../src/l2-selection/index.ts";
import type {
  CommandExecutionOutcome,
  CommandId,
  CommandParams,
} from "../src/l3-commands/index.ts";
import {
  type BidiVisualFragment,
  DEFAULT_EDITOR_FONT_FAMILY,
  detectMarginBandDoubleClick,
  type HeaderFooterBandLayout,
  type HeaderFooterCatalog,
  hitTestHeaderFooterPoint,
  hitTestPagePoint,
  type LayoutSnapshot,
  type LineBox,
  measureFragmentOffsetX,
  queryCaretGeometry,
  type ResolvedFontStyle,
  resolveEffectivePageTokenDelta,
  resolveFragmentFontSpec,
  resolveTextUnitRange,
  stepVerticalCaret,
  stepVisualCaret,
  toCssFontString,
} from "../src/l8-layout/index.ts";
import {
  computePageLeft,
  paintFormOfCaret,
  paintFormOfSelectionRects,
  type ScreenSelectionRect,
  screenPointToPageLocal,
} from "../src/l9-view/index.ts";
import { CanvasTextMeasurer } from "./canvas-measurer.ts";
import {
  DEFAULT_DEBUG_OVERLAY_OPTIONS,
  type DebugOverlayOptions,
  type PipelineTraceSnapshot,
  type TimeTravelController,
} from "./harness-contracts.ts";
import {
  type EditorKeyAction,
  ImeClipboardBridge,
  type TextareaLike,
} from "./ime-clipboard-bridge.ts";
import {
  type CaretVisualPoint,
  PointerSelectionController,
  type SelectionAnchorHead,
} from "./pointer-selection-controller.ts";
import type { ClipboardPastePayload, ClipboardSerializeResult, SurfaceZone } from "./types.ts";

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
  readonly debugOverlays?: Partial<DebugOverlayOptions>;
}

export interface MountedDocumentEditor {
  getEngine(): DocumentEngineCoordinator;
  getSubflowManager(): HeaderFooterSubflowSessionManager;
  getMeasurer(): CanvasTextMeasurer;
  getActiveZone(): SurfaceZone;
  getFormatPainterMode(): FormatPainterMode;
  clickFormatPainter(): FormatPainterMode;
  doubleClickFormatPainter(): FormatPainterMode;
  cancelFormatPainter(): FormatPainterMode;
  dispatch(
    commandId: CommandId,
    params?: CommandParams,
  ): CommandExecutionOutcome | SubflowCommandOutcome;
  undo(): boolean;
  redo(): boolean;
  loadDocument(bundle: CanonicalDocBundle, syncedCollabVersion?: number): void;
  setSelection(candidate: SelectionCandidate): void;
  setDebugOverlays(overlays: Partial<DebugOverlayOptions>): void;
  getDebugOverlays(): DebugOverlayOptions;
  getPipelineTrace(): readonly PipelineTraceSnapshot[];
  getTimeTravel(): TimeTravelController;
  subscribe(listener: () => void): () => void;
  scrollToPage(pageIndex: number): void;
  scrollToPosition(zone: SurfaceZone, pos: number): void;
  focus(): void;
  render(): void;
  destroy(): void;
}

const DEFAULT_CARET_BLINK_MS = 530;
const CANVAS_PAD_X = 24;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function sliceParagraphNode(
  para: ParagraphNode,
  paraOpenPos: number,
  from: number,
  to: number,
): { readonly block: ParagraphNode; readonly text: string } {
  const children: InlineNode[] = [];
  let pText = "";
  let inlineCursor = paraOpenPos + 1;
  for (const child of para.children) {
    if (child.kind === "text") {
      const cEnd = inlineCursor + child.text.length;
      const s = Math.max(inlineCursor, from);
      const e = Math.min(cEnd, to);
      if (e > s) {
        const slice = child.text.slice(s - inlineCursor, e - inlineCursor);
        pText += slice;
        children.push(createText(slice, child.marks));
      }
      inlineCursor = cEnd;
    } else {
      const cEnd = inlineCursor + 1;
      if (inlineCursor >= from && cEnd <= to) {
        children.push(child);
        if (child.kind === "hard_break") {
          pText += "\n";
        } else if (child.kind === "page_number") {
          pText += "{PAGE}";
        } else if (child.kind === "num_pages") {
          pText += "{NUMPAGES}";
        }
      }
      inlineCursor = cEnd;
    }
  }
  return {
    block: createParagraph(children.length > 0 ? children : [createText("")], para.attrs),
    text: pText,
  };
}

function extractSelectionBlocksAndText(
  doc: DocumentNode,
  from: number,
  to: number,
): { readonly blocks: BlockNode[]; readonly plainText: string } {
  const blocks: BlockNode[] = [];
  const paragraphs: string[] = [];

  // Intra-cell selection: extract only the selected paragraph slice inside that cell (never clone full table!)
  const $from = resolvePos(doc, Math.max(0, Math.min(contentSize(doc), from)));
  const $to = resolvePos(doc, Math.max(0, Math.min(contentSize(doc), to)));
  if (
    $from.parent.kind === "paragraph" &&
    $to.parent.kind === "paragraph" &&
    $from.depth >= 2 &&
    $from.path[1]!.node.kind === "table" &&
    $from.path[$from.depth - 1]!.node === $to.path[$to.depth - 1]!.node
  ) {
    const paraOpenPos = $from.path[$from.depth]!.contentStartPos - 1;
    const sliced = sliceParagraphNode($from.parent, paraOpenPos, from, to);
    return { blocks: [sliced.block], plainText: sliced.text };
  }

  let cursor = 0;
  for (const block of doc.children) {
    const bSize = nodeSize(block);
    const bEnd = cursor + bSize;
    if (bEnd <= from || cursor >= to) {
      cursor = bEnd;
      continue;
    }

    if (block.kind === "paragraph") {
      const sliced = sliceParagraphNode(block, cursor, from, to);
      paragraphs.push(sliced.text);
      blocks.push(sliced.block);
    } else if (block.kind === "table") {
      if (from <= cursor && to >= bEnd) {
        blocks.push(block);
        paragraphs.push("[table]");
      } else {
        // Partial table span: collect intersecting cell paragraphs
        let rowCursor = cursor + 1;
        for (const row of block.children) {
          let cellCursor = rowCursor + 1;
          for (const cell of row.children) {
            let pCursor = cellCursor + 1;
            for (const inner of cell.children) {
              const pEnd = pCursor + nodeSize(inner);
              if (inner.kind === "paragraph" && pEnd > from && pCursor < to) {
                const sliced = sliceParagraphNode(inner, pCursor, from, to);
                paragraphs.push(sliced.text);
                blocks.push(sliced.block);
              }
              pCursor = pEnd;
            }
            cellCursor += nodeSize(cell);
          }
          rowCursor += nodeSize(row);
        }
      }
    }

    cursor = bEnd;
  }

  return { blocks, plainText: paragraphs.join("\n") };
}

function serializeSelectionRange(
  doc: DocumentNode,
  from: number,
  to: number,
): ClipboardSerializeResult | null {
  if (to <= from) return null;

  const { blocks, plainText } = extractSelectionBlocksAndText(doc, from, to);
  const html =
    blocks.length > 0 ? serializeBlocksToHtmlFragment(blocks) : `<p>${escapeHtml(plainText)}</p>`;

  let privateJson: string;
  try {
    privateJson = CanonicalJsonCodec.serialize({ doc: createDocument(blocks), annotations: [] });
  } catch {
    privateJson = JSON.stringify({ schemaVersion: 1, paragraphs: plainText.split("\n") });
  }

  return {
    privateJson,
    html,
    plainText,
  };
}

/** Samples inline marks strictly forward (`parentOffset < end`) on `[from, to)` so run boundaries stay exact. */
function extractMarksAtPos(doc: DocumentNode, pos: number): MarkSet {
  const maxPos = contentSize(doc);
  const clamped = Math.max(0, Math.min(maxPos, pos));
  const resolved = resolvePos(doc, clamped);
  if (resolved.parent.kind !== "paragraph") return [];
  let cursor = 0;
  for (const child of resolved.parent.children) {
    if (child.kind === "text") {
      const end = cursor + child.text.length;
      if (resolved.parentOffset >= cursor && resolved.parentOffset < end) {
        return [...child.marks];
      }
      cursor = end;
    } else {
      cursor += 1;
    }
  }
  return [];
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

/**
 * Advances horizontally across paragraph and table-cell boundaries until landing inside a
 * valid `"paragraph"` content position without splitting UTF-16 surrogate pairs.
 */
function stepHorizontalPosFallback(doc: DocumentNode, currentPos: number, delta: -1 | 1): number {
  const maxPos = Math.max(1, contentSize(doc) - 1);
  let next = currentPos + delta;

  while (next >= 1 && next <= maxPos) {
    const resolved = resolvePos(doc, next);
    if (resolved.parent.kind === "paragraph") {
      const text = extractParagraphPlainText(resolved.parent);
      const rel = resolved.parentOffset;
      if (rel > 0 && rel < text.length) {
        const prevCode = text.charCodeAt(rel - 1);
        const currCode = text.charCodeAt(rel);
        if (prevCode >= 0xd800 && prevCode <= 0xdbff && currCode >= 0xdc00 && currCode <= 0xdfff) {
          next += delta;
          continue;
        }
      }
      return next;
    }
    next += delta;
  }
  return currentPos;
}

function stepVisualHorizontalInLayout(
  layout: LayoutSnapshot,
  currentPos: number,
  currentAffinity: "backward" | "forward",
  arrow: "left" | "right",
): { readonly pos: number; readonly affinity: "backward" | "forward" } | null {
  for (const page of layout.pages) {
    const delta = resolveEffectivePageTokenDelta(layout, page.pageIndex);
    for (const line of page.lines) {
      const lineFrom = line.posFrom + delta;
      const lineTo = line.posTo + delta;
      if (currentPos < lineFrom || currentPos > lineTo) continue;

      const hasBidi = line.fragments.some((f) => (f.bidiLevel ?? 0) > 0);
      if (!hasBidi) return null;

      const visualFrags: BidiVisualFragment[] = line.fragments.map((f) => ({
        kind: f.kind,
        text: f.text,
        marks: f.marks,
        posFrom: f.posFrom + delta,
        posTo: f.posTo + delta,
        x: f.x,
        y: f.y,
        width: f.width,
        height: f.height,
        isDynamicField: f.isDynamicField,
        bidiLevel: f.bidiLevel ?? 0,
        direction: (f.bidiLevel ?? 0) % 2 === 1 ? "rtl" : "ltr",
      }));
      const stepped = stepVisualCaret(visualFrags, lineFrom, currentPos, currentAffinity, arrow);
      if (stepped.pos !== currentPos || stepped.affinity !== currentAffinity) {
        return { pos: stepped.pos, affinity: stepped.affinity };
      }
      // At visual line boundary: let fallback cross cleanly to adjacent paragraph/line.
      return null;
    }
  }
  return null;
}

function computeLinePosX(
  line: LineBox,
  modelPos: number,
  pageDelta: number,
  measurer?: CanvasTextMeasurer,
): number {
  const localPos = modelPos - pageDelta;
  if (localPos <= line.posFrom) return line.x;
  if (localPos >= line.posTo) {
    const last = line.fragments[line.fragments.length - 1];
    return last ? last.x + last.width : line.x;
  }
  for (const frag of line.fragments) {
    if (localPos <= frag.posFrom) return frag.x;
    if (localPos <= frag.posTo) {
      if (measurer && frag.kind === "text") {
        return measureFragmentOffsetX(frag, localPos - frag.posFrom, measurer);
      }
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

function drawDynamicFieldPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  ctx.save();
  ctx.fillStyle = "rgba(251, 191, 36, 0.22)";
  ctx.strokeStyle = "rgba(217, 119, 6, 0.55)";
  ctx.lineWidth = 1;
  ctx.fillRect(x - 1, y + 2, Math.max(8, width + 2), Math.max(12, height - 4));
  ctx.strokeRect(x - 0.5, y + 2.5, Math.max(7, width + 1), Math.max(11, height - 5));
  ctx.restore();
}

function drawBandOnCanvas(
  ctx: CanvasRenderingContext2D,
  band: HeaderFooterBandLayout,
  pageLeft: number,
  toScreenY: (localY: number) => number,
  isActiveBand: boolean,
  activeSelection: { readonly from: number; readonly to: number; readonly head: number } | null,
  caretVisible: boolean,
  fontFamily: string,
  measurer: CanvasTextMeasurer,
  imePreedit: string,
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

    // Proportional selection highlight rectangle inside active subflow band
    if (isActiveBand && activeSelection && activeSelection.to > activeSelection.from) {
      const ovFrom = Math.max(line.posFrom, activeSelection.from);
      const ovTo = Math.min(line.posTo, activeSelection.to);
      if (ovTo > ovFrom) {
        const sx1 = pageLeft + computeLinePosX(line, ovFrom, 0, measurer);
        const sx2 = pageLeft + computeLinePosX(line, ovTo, 0, measurer);
        ctx.fillStyle = "rgba(59, 130, 246, 0.25)";
        ctx.fillRect(sx1, ly + 1, Math.max(3, sx2 - sx1), line.height - 2);
      }
    }

    for (const frag of line.fragments) {
      const fx = pageLeft + frag.x;
      const fy = toScreenY(frag.y);
      if (frag.isDynamicField) {
        drawDynamicFieldPill(ctx, fx, fy, frag.width, frag.height);
      }
      const style: ResolvedFontStyle = {
        fontFamily,
        fontSizePx: 11,
        fontWeight: frag.marks.includes("bold") ? 700 : 400,
        fontStyle: frag.marks.includes("italic") ? "italic" : "normal",
      };
      ctx.font = toCssFontString(style);
      ctx.fillStyle = frag.isDynamicField ? "#9c5700" : isActiveBand ? "#1a1f2c" : "#6c768c";
      ctx.fillText(frag.text, fx, fy + 13);
    }

    if (
      isActiveBand &&
      activeSelection !== null &&
      activeSelection.head >= line.posFrom &&
      activeSelection.head <= line.posTo
    ) {
      const cx = pageLeft + computeLinePosX(line, activeSelection.head, 0, measurer);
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
 * Embeddable Document Editor Runtime Host (`mountEditor`).
 * Wires `DocumentEngineCoordinator`, `HeaderFooterSubflowSessionManager`, `CanvasTextMeasurer`,
 * `ImeClipboardBridge`, `PointerSelectionController`, and `FormatPainterStatechart`
 * into a HiDPI Canvas shell.
 */
export function mountEditor(
  container: HTMLElement,
  options: MountEditorOptions = {},
): MountedDocumentEditor {
  const fontFamily = options.fontFamily ?? DEFAULT_EDITOR_FONT_FAMILY;
  const caretBlinkMs = options.caretBlinkMs ?? DEFAULT_CARET_BLINK_MS;

  let caretVisible = true;
  let caretBlinkTimer: ReturnType<typeof setInterval> | null = null;
  let destroyed = false;
  let formatPainterMode: FormatPainterMode = "inactive";
  let formatPainterMarks: MarkSet = [];

  const ownsMeasurer = !options.measurer;
  const measurer =
    options.measurer ??
    new CanvasTextMeasurer({
      onFontReady: () => {
        if (destroyed) return;
        engine.setTextMeasurer(measurer);
        subflowManager.setTextMeasurer(measurer);
        render();
      },
    });

  const engine =
    options.engine ??
    new DocumentEngineCoordinator(
      options.initialDoc,
      options.initialAnnotations,
      options.clientId ?? "host_client",
      measurer,
    );
  const subflowManager = new HeaderFooterSubflowSessionManager(
    engine.getState().doc,
    options.initialHeaderFooterCatalog,
    engine.getFocusOwner(),
    measurer,
  );

  // If a custom engine was passed without this measurer, synchronize it.
  if (options.engine && engine.getTextMeasurer().measurerId !== measurer.measurerId) {
    engine.setTextMeasurer(measurer);
  }

  // Dedicated canvas stage keeps canvas and hidden `<textarea>` in an identical (0, 0) coordinate frame
  // even when the outer container uses flexbox centering or padding.
  const stage = document.createElement("div");
  stage.style.position = "relative";
  stage.style.display = "inline-block";
  stage.style.flexShrink = "0";
  container.appendChild(stage);

  const canvas = document.createElement("canvas");
  canvas.style.display = "block";
  canvas.style.cursor = "text";
  stage.appendChild(canvas);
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

  const applyFormatPainterMarks = (zone: SurfaceZone): void => {
    const doc = getActiveDoc();
    const sel = getZoneSelection(zone);
    if (sel.anchor === sel.head) return;

    const currentMarks = extractMarksAtPos(doc, Math.min(sel.anchor, sel.head));
    const wantsBold = formatPainterMarks.includes("bold");
    const wantsItalic = formatPainterMarks.includes("italic");
    const wantsUnderline = formatPainterMarks.includes("underline");

    const run = (cmd: CommandId): void => {
      if (zone !== "body" && subflowManager.getActiveSession()) {
        subflowManager.dispatchSubflowCommand(cmd);
      } else {
        engine.dispatchCommand(cmd);
      }
    };

    if (wantsBold !== currentMarks.includes("bold")) run("toggle_bold");
    if (wantsItalic !== currentMarks.includes("italic")) run("toggle_italic");
    if (wantsUnderline !== currentMarks.includes("underline")) run("toggle_underline");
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
      const pageLeft = computePageLeft(stack, pl.page.pageWidth, CANVAS_PAD_X);
      for (const line of band.lines) {
        if (pos >= line.posFrom && pos <= line.posTo) {
          return {
            x: pageLeft + computeLinePosX(line, pos, 0, measurer),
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
      measurer,
    );
    return { x: caret.screenX, y: caret.screenY };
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
          const hit = hitTestHeaderFooterPoint(
            band,
            pageCoord.pageLocalX,
            pageCoord.pageLocalY,
            measurer,
          );
          return { pos: hit.pos, affinity: hit.affinity };
        }
      }
      const hit = hitTestPagePoint(
        engine.getLayout(),
        pageCoord.pageIndex,
        pageCoord.pageLocalX,
        pageCoord.pageLocalY,
        measurer,
      );
      return { pos: hit.pos, affinity: hit.affinity };
    },
    resolveUnitRange: (zone, pos, unit) => {
      const doc =
        zone !== "body" && subflowManager.getActiveSession()
          ? subflowManager.getActiveSession()!.state.doc
          : engine.getState().doc;
      return resolveTextUnitRange(doc, pos, unit);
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
          measurer,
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
      if (zone !== "body") {
        const active = subflowManager.getActiveSession();
        if (!active) return null;
        const bands = subflowManager.layoutPageBands(active.pageIndex);
        const band = active.kind === "header" ? bands.header : bands.footer;
        if (band.lines.length <= 1) return null;
        const lineIdx = band.lines.findIndex(
          (l) => currentPos >= l.posFrom && currentPos <= l.posTo,
        );
        if (lineIdx === -1) return null;
        const nextIdx = direction === "up" ? lineIdx - 1 : lineIdx + 1;
        if (nextIdx < 0 || nextIdx >= band.lines.length) return null;
        const targetLine = band.lines[nextIdx]!;
        const stack = engine.getPlacements();
        const pl = stack.placements[active.pageIndex] ?? stack.placements[0];
        const pageLeft = pl
          ? computePageLeft(stack, pl.page.pageWidth, CANVAS_PAD_X)
          : CANVAS_PAD_X;
        const hit = hitTestHeaderFooterPoint(
          band,
          goalColumnX - pageLeft,
          targetLine.y + targetLine.height / 2,
          measurer,
        );
        return { pos: hit.pos, affinity: hit.affinity };
      }

      const layout = engine.getLayout();
      const stack = engine.getPlacements();
      const sel = engine.getState().selection;
      // Use the caret's ACTUAL pageIndex placement so Landscape pages have zero X drift!
      const caretGeom = queryCaretGeometry(layout, currentPos, sel.affinity, measurer);
      const pl = stack.placements[caretGeom.pageIndex] ?? stack.placements[0];
      const pageLeft = pl ? computePageLeft(stack, pl.page.pageWidth, CANVAS_PAD_X) : CANVAS_PAD_X;
      const step = stepVerticalCaret(
        layout,
        currentPos,
        direction,
        goalColumnX - pageLeft,
        sel.affinity,
        measurer,
      );
      return { pos: step.pos, affinity: step.affinity };
    },
  });

  const dispatchActive = (
    commandId: CommandId,
    params?: CommandParams,
  ): CommandExecutionOutcome | SubflowCommandOutcome => {
    pointerController.resetGoalColumnX();
    if (formatPainterMode !== "inactive") {
      formatPainterMode = stepFormatPainterStatechart(
        formatPainterMode,
        "undo_or_external_command",
      ).nextMode;
    }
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

  const performUndo = (): boolean => {
    pointerController.resetGoalColumnX();
    formatPainterMode = stepFormatPainterStatechart(
      formatPainterMode,
      "undo_or_external_command",
    ).nextMode;
    let ok = false;
    if (subflowManager.getActiveSession()) {
      ok = subflowManager.undoSubflow();
    } else {
      ok = engine.undo();
      subflowManager.setHostDocument(engine.getState().doc);
    }
    resetCaretBlink();
    render();
    options.onChange?.();
    return ok;
  };

  const performRedo = (): boolean => {
    pointerController.resetGoalColumnX();
    formatPainterMode = stepFormatPainterStatechart(
      formatPainterMode,
      "undo_or_external_command",
    ).nextMode;
    let ok = false;
    if (subflowManager.getActiveSession()) {
      ok = subflowManager.redoSubflow();
    } else {
      ok = engine.redo();
      subflowManager.setHostDocument(engine.getState().doc);
    }
    resetCaretBlink();
    render();
    options.onChange?.();
    return ok;
  };

  const handleKeyAction = (action: EditorKeyAction): void => {
    const zone = getActiveZone();
    switch (action.type) {
      case "enter":
        dispatchActive("enter_key");
        break;
      case "shift_enter":
        dispatchActive("insert_hard_break");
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
        dispatchActive("toggle_italic");
        break;
      case "underline":
        dispatchActive("toggle_underline");
        break;
      case "undo":
        performUndo();
        break;
      case "redo":
        performRedo();
        break;
      case "select_all": {
        pointerController.resetGoalColumnX();
        const doc = getActiveDoc();
        const maxPos = Math.max(1, contentSize(doc) - 1);
        setZoneSelection(zone, 1, maxPos, "forward");
        break;
      }
      case "escape":
        if (formatPainterMode !== "inactive") {
          formatPainterMode = stepFormatPainterStatechart(formatPainterMode, "escape_key").nextMode;
          render();
          options.onChange?.();
          break;
        }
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
          // Plain arrow on a non-empty selection collapses cleanly to its leading/trailing edge.
          if (!action.shiftKey && sel.anchor !== sel.head) {
            const edge =
              action.direction === "left"
                ? Math.min(sel.anchor, sel.head)
                : Math.max(sel.anchor, sel.head);
            setZoneSelection(
              zone,
              edge,
              edge,
              action.direction === "left" ? "backward" : "forward",
            );
            break;
          }
          const visual =
            zone === "body"
              ? stepVisualHorizontalInLayout(
                  engine.getLayout(),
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
          setZoneSelection(zone, anchor, nextPos, nextAffinity);
        }
        break;
    }
  };

  const imeBridge = new ImeClipboardBridge({
    container: stage,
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
          let subText = payload.plainText ?? "";
          if (!subText && payload.html) {
            const blocks = parseHtmlFragmentToBlocks(payload.html);
            subText = blocks
              .map((b) =>
                b.kind === "paragraph"
                  ? b.children.map((c) => (c.kind === "text" ? c.text : "")).join("")
                  : "",
              )
              .join(" ");
          }
          if (subText.length > 0) {
            const cleaned = subText.replace(/\r?\n/g, " ");
            subflowManager.dispatchSubflowCommand("insert_text", { text: cleaned });
          }
        } else {
          let html = payload.html;
          let plainText = payload.plainText;
          let privateJson = payload.privateJson;
          let richBlocks: readonly BlockNode[] | undefined;

          if (privateJson) {
            try {
              const decoded = CanonicalJsonCodec.deserialize(privateJson);
              richBlocks = decoded.doc.children;
              const firstPara = decoded.doc.children.find((b) => b.kind === "paragraph");
              if (!plainText && firstPara && firstPara.kind === "paragraph") {
                plainText = extractParagraphPlainText(firstPara);
              }
              if (!html) {
                html = serializeBlocksToHtmlFragment(decoded.doc.children);
              }
            } catch {
              // Fall back to HTML / plain text carriers
            }
          }

          if (!richBlocks && html) {
            const parsedBlocks = parseHtmlFragmentToBlocks(html);
            if (parsedBlocks.length > 0) {
              richBlocks = parsedBlocks;
              html = serializeBlocksToHtmlFragment(parsedBlocks);
              try {
                privateJson = CanonicalJsonCodec.serialize({
                  doc: createDocument(parsedBlocks),
                  annotations: [],
                });
              } catch {
                // Keep richBlocks directly
              }
            }
          }

          engine.paste({
            ...(privateJson !== undefined ? { privateJson } : {}),
            ...(richBlocks !== undefined ? { richBlocks } : {}),
            ...(html !== undefined ? { html } : {}),
            ...(plainText !== undefined ? { plainText } : {}),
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
    // Prevent Chromium's default mousedown action on non-focusable <canvas> from blurring the hidden <textarea>.
    if (e.button === 0) {
      e.preventDefault();
    }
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
    if (!pointerController.isDragActive()) return;
    pointerController.handleMouseUp();
    if (formatPainterMode !== "inactive") {
      const zone = getActiveZone();
      const sel = getZoneSelection(zone);
      if (sel.anchor !== sel.head) {
        const transition = stepFormatPainterStatechart(formatPainterMode, "valid_target_landing");
        if (transition.applyFormatting) {
          applyFormatPainterMarks(zone);
        }
        formatPainterMode = transition.nextMode;
        render();
        options.onChange?.();
      }
    }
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

    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    canvas.width = Math.ceil(stack.totalCanvasWidth * dpr);
    canvas.height = Math.ceil(stack.totalCanvasHeight * dpr);
    canvas.style.width = `${stack.totalCanvasWidth}px`;
    canvas.style.height = `${stack.totalCanvasHeight}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = "#f1f5f9";
    ctx.fillRect(0, 0, stack.totalCanvasWidth, stack.totalCanvasHeight);

    let screenSelectionRects: ScreenSelectionRect[] = [];
    if (!state.selection.empty && activeSubflow === null) {
      if (state.selection.kind === "cell") {
        // Rectangular CellSelection: compute selection rects STRICTLY per selected cell!
        for (const cellPos of state.selection.cellPositions) {
          const resolved = resolvePos(state.doc, cellPos);
          const cellNode = resolved.nodeAfter;
          if (!cellNode) continue;
          const rects = paintFormOfSelectionRects(
            layout,
            stack,
            cellPos,
            cellPos + nodeSize(cellNode),
            CANVAS_PAD_X,
            measurer,
          );
          screenSelectionRects.push(...rects);
        }
      } else {
        screenSelectionRects = [
          ...paintFormOfSelectionRects(
            layout,
            stack,
            state.selection.from,
            state.selection.to,
            CANVAS_PAD_X,
            measurer,
          ),
        ];
      }
    }

    for (const pl of stack.placements) {
      const page = pl.page;
      const pageLeft = computePageLeft(stack, page.pageWidth, CANVAS_PAD_X);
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

      // Header & footer subflow margin bands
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
          pageLeft,
          toScreenY,
          isHeaderActive,
          isHeaderActive && activeSubflow.pageIndex === page.pageIndex ? activeSubSel : null,
          caretVisible,
          fontFamily,
          measurer,
          isHeaderActive && ime.active ? ime.preeditText : "",
        );
        drawBandOnCanvas(
          ctx,
          bands.footer,
          pageLeft,
          toScreenY,
          isFooterActive,
          isFooterActive && activeSubflow.pageIndex === page.pageIndex ? activeSubSel : null,
          caretVisible,
          fontFamily,
          measurer,
          isFooterActive && ime.active ? ime.preeditText : "",
        );
      }

      if (activeSubflow !== null) {
        ctx.save();
        ctx.globalAlpha = 0.5;
      }

      // Floating obstacle cards
      for (const fl of page.floats) {
        const fx = pageLeft + fl.x;
        const fy = toScreenY(fl.y);
        ctx.save();
        ctx.fillStyle = "rgba(59, 130, 246, 0.08)";
        ctx.strokeStyle = "#60a5fa";
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.fillRect(fx, fy, fl.width, fl.height);
        ctx.strokeRect(fx + 0.5, fy + 0.5, fl.width - 1, fl.height - 1);
        ctx.setLineDash([]);
        ctx.font = toCssFontString({
          fontFamily,
          fontSizePx: 11,
          fontWeight: 700,
          fontStyle: "normal",
        });
        ctx.fillStyle = "#2563eb";
        ctx.fillText("FLOAT", fx + 6, fy + 15);
        ctx.restore();
      }

      // Table cell borders (respecting cross-page split closure flags)
      if (page.tableCells) {
        for (const cell of page.tableCells) {
          const cx = pageLeft + cell.x;
          const cy = toScreenY(cell.y);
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

      // Annotation range background highlights
      for (const line of page.lines) {
        const ly = toScreenY(line.y);
        const lineFrom = line.posFrom + pageDelta;
        const lineTo = line.posTo + pageDelta;

        for (const ann of state.annotations) {
          const ovFrom = Math.max(lineFrom, ann.start);
          const ovTo = Math.min(lineTo, ann.end);
          if (ovTo > ovFrom) {
            const rx1 = pageLeft + computeLinePosX(line, ovFrom, pageDelta, measurer);
            const rx2 = pageLeft + computeLinePosX(line, ovTo, pageDelta, measurer);
            ctx.fillStyle =
              ann.kind === "comment" ? "rgba(250, 204, 21, 0.28)" : "rgba(56, 189, 248, 0.2)";
            ctx.fillRect(rx1, ly + 1, Math.max(2, rx2 - rx1), line.height - 2);
          }
        }
      }

      // Character-exact L9 projected selection highlights
      ctx.fillStyle = "rgba(59, 130, 246, 0.24)";
      for (const sRect of screenSelectionRects) {
        if (sRect.pageIndex !== page.pageIndex) continue;
        ctx.fillRect(sRect.screenX, sRect.screenY, Math.max(3, sRect.width), sRect.height);
      }

      // Lines, list markers, text fragments, dynamic pills, underline strokes
      for (const line of page.lines) {
        const ly = toScreenY(line.y);
        const baselineY = ly + Math.round(line.height * 0.72);

        if (line.listMarkerText) {
          const markerStyle = resolveFragmentFontSpec([], line.outlineLevel, fontFamily);
          ctx.font = toCssFontString(markerStyle);
          ctx.fillStyle = "#475569";
          const markerX = pageLeft + line.x - 18;
          ctx.fillText(line.listMarkerText, markerX, baselineY);
        }

        for (const frag of line.fragments) {
          const fx = pageLeft + frag.x;
          const fy = toScreenY(frag.y);
          if (frag.isDynamicField) {
            drawDynamicFieldPill(ctx, fx, fy, frag.width, frag.height);
          }
          const style = resolveFragmentFontSpec(
            frag.marks,
            frag.outlineLevel ?? line.outlineLevel,
            fontFamily,
          );
          ctx.font = toCssFontString(style);
          ctx.fillStyle = frag.isDynamicField ? "#9c5700" : "#0f172a";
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
        measurer,
      );
      imeBridge.updateCaretPosition(caret.screenX, caret.screenY, caret.height);

      if (ime.active && ime.preeditText.length > 0) {
        const preeditStyle = resolveFragmentFontSpec([], undefined, fontFamily);
        const preeditW = Math.max(12, measurer.measureWidth(ime.preeditText, preeditStyle));
        ctx.save();
        ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
        ctx.fillRect(caret.screenX, caret.screenY + 1, preeditW + 4, caret.height - 2);
        ctx.font = toCssFontString(preeditStyle);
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

  let debugOverlays: DebugOverlayOptions = {
    ...DEFAULT_DEBUG_OVERLAY_OPTIONS,
    ...options.debugOverlays,
  };
  const subscribers = new Set<() => void>();
  const emptyPipelineTrace: readonly PipelineTraceSnapshot[] = [];
  const timeTravelStub: TimeTravelController = {
    getFrames: () => [],
    getCurrentFrameIndex: () => 0,
    isScrubbingReadOnly: () => false,
    getBufferedRemotePacketCount: () => 0,
    scrubTo: () => {},
    stepPrev: () => {},
    stepNext: () => {},
    returnToLive: () => {},
  };

  resetCaretBlink();
  render();

  return {
    getEngine: () => engine,
    getSubflowManager: () => subflowManager,
    getMeasurer: () => measurer,
    getActiveZone,
    getFormatPainterMode: () => formatPainterMode,
    clickFormatPainter: () => {
      if (formatPainterMode === "inactive") {
        const zone = getActiveZone();
        const sel = getZoneSelection(zone);
        formatPainterMarks = extractMarksAtPos(getActiveDoc(), sel.head);
      }
      formatPainterMode = stepFormatPainterStatechart(
        formatPainterMode,
        "toolbar_single_click",
      ).nextMode;
      render();
      options.onChange?.();
      return formatPainterMode;
    },
    doubleClickFormatPainter: () => {
      if (formatPainterMode === "inactive") {
        const zone = getActiveZone();
        const sel = getZoneSelection(zone);
        formatPainterMarks = extractMarksAtPos(getActiveDoc(), sel.head);
      }
      formatPainterMode = stepFormatPainterStatechart(
        formatPainterMode,
        "toolbar_double_click",
      ).nextMode;
      render();
      options.onChange?.();
      return formatPainterMode;
    },
    cancelFormatPainter: () => {
      formatPainterMode = stepFormatPainterStatechart(formatPainterMode, "escape_key").nextMode;
      render();
      options.onChange?.();
      return formatPainterMode;
    },
    dispatch: dispatchActive,
    undo: performUndo,
    redo: performRedo,
    loadDocument: (bundle: CanonicalDocBundle, syncedCollabVersion = 0) => {
      pointerController.resetGoalColumnX();
      formatPainterMode = stepFormatPainterStatechart(
        formatPainterMode,
        "undo_or_external_command",
      ).nextMode;
      engine.loadDocumentState(bundle.doc, bundle.annotations, syncedCollabVersion);
      subflowManager.loadHostState(bundle.doc, bundle.subflows);
      resetCaretBlink();
      render();
      options.onChange?.();
    },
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
    setDebugOverlays: (overlays: Partial<DebugOverlayOptions>) => {
      debugOverlays = { ...debugOverlays, ...overlays };
      render();
      for (const listener of subscribers) listener();
    },
    getDebugOverlays: () => debugOverlays,
    getPipelineTrace: () => emptyPipelineTrace,
    getTimeTravel: () => timeTravelStub,
    subscribe: (listener: () => void) => {
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },
    scrollToPage: (_pageIndex: number) => {},
    scrollToPosition: (_zone: SurfaceZone, _pos: number) => {},
    focus: () => {
      imeBridge.focusEditorInput();
    },
    render,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      subscribers.clear();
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
      stage.remove();
    },
  };
}
