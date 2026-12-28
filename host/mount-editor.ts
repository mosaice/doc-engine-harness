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
  type FloatingObstacleSpec,
  type InlineNode,
  type MarkSet,
  nodeSize,
  type ParagraphNode,
  resolvePos,
} from "../src/l0-model/index.ts";
import {
  DocumentEngineCoordinator,
  type EngineTransactionEvent,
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
import type { EngineStateSnapshot } from "../src/l4-arbitration/index.ts";
import {
  type AttrStep,
  applyStep,
  formatStepSummary,
  getStepMap,
  patchRootGovernanceFlagsInStepPairs,
  type Step,
} from "../src/l5-step/index.ts";
import {
  createTimeTravelLog,
  type HistoryState,
  recordLocalHistoryTransaction,
  recordTimeTravelTransaction,
  scrubToFrame as scrubTimeTravelTo,
  type TransactionTimeTravelLog,
} from "../src/l6-history/index.ts";
import { type CollabClientState, recordLocalCollabSteps } from "../src/l7-collab/index.ts";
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
  type PageBox,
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
  type PlacementStack,
  paintFormOfCaret,
  paintFormOfSelectionRects,
  type ScreenSelectionRect,
} from "../src/l9-view/index.ts";
import { CANVAS_COPY, type CanvasCopy, type CanvasLocale, isCanvasLocale } from "./canvas-copy.ts";
import { CanvasTextMeasurer } from "./canvas-measurer.ts";
import {
  type CaretScreenRect,
  DEFAULT_DEBUG_OVERLAY_OPTIONS,
  type DebugOverlayOptions,
  type DocEngineHarnessGlobal,
  type MountedCanvasDiagnostic,
  type PageReuseStatus,
  type PageTraceEntry,
  type PipelineTraceSnapshot,
  type SealStageSummary,
  type TableCellCaretProbe,
  type TimeTravelController,
  type TimeTravelFrameInfo,
  type VisiblePageLayoutDump,
  type WaistStepSummary,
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
import {
  assignCanvasPoolSlots,
  clampFloatDragPosition,
  computePageFrameMetrics,
  computePageReuseTrace,
  computeSafeBackingScale,
  DEFAULT_CANVAS_PAD_X,
  DEFAULT_CANVAS_POOL_SIZE,
  DEFAULT_OVERSCAN_PAGES,
  findFloatHitAtPoint,
  findVisiblePageWindow,
  mapClientPointToPage,
  type PageFloatBox,
} from "./stage-geometry.ts";
import { pageFrameTestId, TEST_IDS } from "./test-ids.ts";
import type { ClipboardPastePayload, ClipboardSerializeResult, SurfaceZone } from "./types.ts";

export interface SelectedFloatInfo {
  readonly floatId: string;
  readonly pageIndex: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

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
  readonly canvasPoolSize?: number;
  /** Locale for strings painted onto the canvas (page reuse badges, float labels). Defaults to `"zh"`. */
  readonly locale?: CanvasLocale;
  /** When true, this instance will NOT overwrite `window.__DOC_ENGINE_HARNESS__`. */
  readonly isSecondaryPeer?: boolean;
  readonly getActiveMode?: () => "editor" | "architecture_lab";
  readonly setActiveMode?: (mode: "editor" | "architecture_lab") => void;
  readonly getCollabStatus?: () => {
    readonly mode: string;
    readonly clientId: string;
    readonly leaderId: string | null;
    readonly isLeader: boolean;
    readonly term: number;
    readonly version: number;
  };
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
  getSelectedFloat(): SelectedFloatInfo | null;
  clearSelectedFloat(): void;
  getRenderSeq(): number;
  getMountedCanvasDiagnostics(): readonly MountedCanvasDiagnostic[];
  enqueueRemoteSyncPacket(applyFn: () => void): void;
  dispatch(
    commandId: CommandId,
    params?: CommandParams,
  ): CommandExecutionOutcome | SubflowCommandOutcome;
  undo(): boolean;
  redo(): boolean;
  loadDocument(bundle: CanonicalDocBundle, syncedCollabVersion?: number): void;
  setDocumentFlags(flags: {
    readonly readOnly?: boolean;
    readonly trackRevisions?: boolean;
  }): EngineStateSnapshot;
  setSelection(candidate: SelectionCandidate): void;
  setDebugOverlays(overlays: Partial<DebugOverlayOptions>): void;
  getDebugOverlays(): DebugOverlayOptions;
  /** Switch the locale of canvas-painted strings; repaints the visible canvases in place. */
  setLocale(locale: CanvasLocale): void;
  getLocale(): CanvasLocale;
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
const MIN_CANVAS_POOL_SIZE = 3;
const MAX_CANVAS_POOL_SIZE = 10;
const AUTO_SCROLL_EDGE_PX = 40;
const AUTO_SCROLL_STEP_PX = 18;
const VIEWPORT_SCROLL_PAD_PX = 28;
const MAX_TRACE_ENTRIES = 40;

interface CanvasPoolSlot {
  readonly slotIndex: number;
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D | null;
  pageIndex: number | null;
  lastWidthPx: number;
  lastHeightPx: number;
  lastDpr: number;
}

interface ActiveFloatDragState {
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

interface LiveEngineSnapshot {
  readonly state: EngineStateSnapshot;
  readonly history: HistoryState;
  readonly collab: CollabClientState;
  readonly hasReceivedRemoteEdits: boolean;
}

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

  return { privateJson, html, plainText };
}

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

function extractDocumentPlainTextFlat(doc: DocumentNode): string {
  const lines: string[] = [];
  for (const blk of doc.children) {
    if (blk.kind === "paragraph") {
      lines.push(extractParagraphPlainText(blk));
    } else if (blk.kind === "table") {
      for (const row of blk.children) {
        const cellTexts = row.children.map((cell) =>
          cell.children
            .map((inner) => (inner.kind === "paragraph" ? extractParagraphPlainText(inner) : ""))
            .join(" "),
        );
        lines.push(cellTexts.join("\t"));
      }
    }
  }
  return lines.join("\n");
}

function findOwningParagraphForFloat(
  doc: DocumentNode,
  floatId: string,
): { readonly pos: number; readonly para: ParagraphNode; readonly specIndex: number } | null {
  let cursor = 0;
  for (const block of doc.children) {
    if (block.kind === "paragraph") {
      const list = block.attrs.floatingObstacles;
      if (list) {
        const idx = list.findIndex((f) => f.id === floatId);
        if (idx !== -1) {
          return { pos: cursor, para: block, specIndex: idx };
        }
      }
    }
    cursor += nodeSize(block);
  }
  return null;
}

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
    //    (no list markers, no repeated table headers, no dynamic atoms, no float/table overlap),
    //    so the ratio can only be satisfied by real painted paragraph text. Median over up to
    //    `MAX_INK_LINES` lines keeps a single caret/selection line from skewing the reading.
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
 * Embeddable Document Editor Runtime Host (`mountEditor`).
 * Features a virtualized 7-canvas recycled pool, scale-aware stage pointer capture,
 * interactive float drag-reposition with single-step undo, debug overlays,
 * live `PipelineTraceSnapshot`, read-only locked `TimeTravelController`,
 * and `window.__DOC_ENGINE_HARNESS__` automation diagnostics.
 */
export function mountEditor(
  container: HTMLElement,
  options: MountEditorOptions = {},
): MountedDocumentEditor {
  const fontFamily = options.fontFamily ?? DEFAULT_EDITOR_FONT_FAMILY;
  const caretBlinkMs = options.caretBlinkMs ?? DEFAULT_CARET_BLINK_MS;
  const requestedPoolSize = options.canvasPoolSize ?? DEFAULT_CANVAS_POOL_SIZE;
  const poolSize = Number.isFinite(requestedPoolSize)
    ? Math.min(MAX_CANVAS_POOL_SIZE, Math.max(MIN_CANVAS_POOL_SIZE, Math.floor(requestedPoolSize)))
    : DEFAULT_CANVAS_POOL_SIZE;

  let caretVisible = true;
  let caretBlinkTimer: ReturnType<typeof setInterval> | null = null;
  let destroyed = false;
  let formatPainterMode: FormatPainterMode = "inactive";
  let formatPainterMarks: MarkSet = [];
  let renderSeq = 0;
  let txSeq = 0;
  let isIdle = true;
  let lastLayoutSnapshot: LayoutSnapshot | null = null;
  let lastLayoutDurationMs = 0;
  let selectedFloat: { readonly floatId: string; readonly pageIndex: number } | null = null;
  let activeFloatDrag: ActiveFloatDragState | null = null;
  let autoScrollRaf: number | null = null;
  let lastPointerClientX = 0;
  let lastPointerClientY = 0;

  let debugOverlays: DebugOverlayOptions = {
    ...DEFAULT_DEBUG_OVERLAY_OPTIONS,
    ...options.debugOverlays,
  };
  let canvasLocale: CanvasLocale = isCanvasLocale(options.locale) ? options.locale : "zh";
  const subscribers = new Set<() => void>();
  const traceHistory: PipelineTraceSnapshot[] = [];
  const bufferedRemotePackets: Array<() => void> = [];

  const notifySubscribers = (): void => {
    for (const listener of subscribers) {
      listener();
    }
  };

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

  if (options.engine && engine.getTextMeasurer().measurerId !== measurer.measurerId) {
    engine.setTextMeasurer(measurer);
  }

  lastLayoutSnapshot = engine.getLayout();

  // Initialize Time-Travel Log anchored at live baseline
  const initState = engine.getState();
  let timeTravelLog: TransactionTimeTravelLog = createTimeTravelLog(
    { doc: initState.doc, annotations: initState.annotations },
    initState.selection,
    "Initial Document",
  );
  let liveSnapshot: LiveEngineSnapshot = {
    state: initState,
    history: engine.getHistory(),
    collab: engine.getCollabState(),
    hasReceivedRemoteEdits: engine.getHasReceivedRemoteEdits(),
  };
  let isTimeTravelScrubbing = false;
  let suppressTimeTravelRecording = false;
  const frameTimestamps: number[] = [Date.now()];
  const frameTxSeqs: number[] = [0];

  const getActiveZone = (): SurfaceZone => {
    const active = subflowManager.getActiveSession();
    return active ? active.kind : "body";
  };

  const recordPipelineTrace = (
    origin: PipelineTraceSnapshot["origin"],
    opts: {
      readonly commandId?: string;
      readonly admitted?: boolean;
      readonly denialCode?: string;
      readonly steps?: readonly Step[];
      readonly layoutDurationMs?: number;
      readonly prevLayout?: LayoutSnapshot | null;
      readonly nextLayout?: LayoutSnapshot;
    } = {},
  ): void => {
    txSeq += 1;
    const prevL = opts.prevLayout ?? lastLayoutSnapshot;
    const nextL = opts.nextLayout ?? engine.getLayout();
    const pageTraces: readonly PageTraceEntry[] = computePageReuseTrace(prevL, nextL);
    const steps: readonly WaistStepSummary[] = (opts.steps ?? []).map((step) => {
      const sMap = getStepMap(step);
      return {
        stepKind: step.kind,
        from:
          "from" in step && typeof step.from === "number"
            ? step.from
            : "pos" in step
              ? step.pos
              : 0,
        to: "to" in step && typeof step.to === "number" ? step.to : "pos" in step ? step.pos : 0,
        mapRanges: sMap.ranges.length,
        description: formatStepSummary(step),
      };
    });
    const admitted = opts.admitted ?? true;
    const sealStages: readonly SealStageSummary[] = [
      {
        stage: "admission",
        passed: admitted,
        repairsApplied: 0,
        ...(opts.denialCode ? { notes: opts.denialCode } : {}),
      },
      {
        stage: "marker_settlement",
        passed: admitted,
        repairsApplied: 0,
      },
      {
        stage: "structural_seal",
        passed: admitted,
        repairsApplied: 0,
      },
    ];

    const entry: PipelineTraceSnapshot = {
      txSeq,
      timestampMs: Date.now(),
      origin,
      ...(opts.commandId !== undefined ? { commandId: opts.commandId } : {}),
      activeZone: getActiveZone(),
      admitted,
      ...(opts.denialCode !== undefined ? { denialCode: opts.denialCode } : {}),
      sealStages,
      steps,
      pageTraces,
      layoutDurationMs: opts.layoutDurationMs ?? lastLayoutDurationMs,
      reusedPagesCount: nextL.diagnostics.reusedPagesCount,
      reflowedPagesCount: nextL.diagnostics.reflowedPagesCount,
    };

    traceHistory.unshift(entry);
    if (traceHistory.length > MAX_TRACE_ENTRIES) {
      traceHistory.length = MAX_TRACE_ENTRIES;
    }
    lastLayoutSnapshot = nextL;
  };

  // Seed initial load trace entry
  recordPipelineTrace("load", {
    admitted: true,
    prevLayout: null,
    nextLayout: engine.getLayout(),
  });

  // Subscribe to engine transactions so TimeTravelLog stays automatically synchronized
  const unsubscribeEngineTx = engine.subscribeTransactions((event: EngineTransactionEvent) => {
    if (suppressTimeTravelRecording || isTimeTravelScrubbing) return;
    timeTravelLog = recordTimeTravelTransaction(timeTravelLog, {
      beforeState: { doc: event.beforeDoc, annotations: event.beforeAnnotations },
      beforeSelection: event.beforeSelection,
      afterSelection: event.afterSelection,
      steps: event.steps,
      label: event.label,
      source: event.source,
    });
    frameTimestamps.push(Date.now());
    frameTxSeqs.push(txSeq + 1);
    liveSnapshot = {
      state: engine.getState(),
      history: engine.getHistory(),
      collab: engine.getCollabState(),
      hasReceivedRemoteEdits: engine.getHasReceivedRemoteEdits(),
    };
  });

  // Build virtualized DOM structure:
  // outer scrollable stage (`data-testid="editor-stage"`) -> positioned page stack (`data-testid="page-stack"`)
  // -> lightweight per-page frame divs (`data-testid="page-frame-${i}"`) + 7 recycled <canvas> slots.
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

  const pageStack = document.createElement("div");
  pageStack.setAttribute("data-testid", TEST_IDS.pageStack);
  pageStack.style.position = "relative";
  pageStack.style.margin = "0 auto";
  pageStack.style.transformOrigin = "top center";
  stage.appendChild(pageStack);

  const pageFrames: HTMLDivElement[] = [];
  const canvasPool: CanvasPoolSlot[] = [];
  for (let i = 0; i < poolSize; i += 1) {
    const c = document.createElement("canvas");
    c.setAttribute("data-canvas-slot", String(i));
    c.style.position = "absolute";
    c.style.top = "0";
    c.style.left = "0";
    c.style.display = "none";
    c.style.cursor = "text";
    // Canvas layers paint ABOVE the opaque page-frame background divs (z-index 1 vs 0) and stay
    // hit-testable so `document.elementsFromPoint` reports the visible canvas, not a covering frame.
    // Stage pointer handlers read clientX/clientY off bubbled events, so bubbling from canvas is safe.
    c.style.pointerEvents = "auto";
    c.style.zIndex = "1";
    pageStack.appendChild(c);
    canvasPool.push({
      slotIndex: i,
      canvas: c,
      ctx: c.getContext("2d"),
      pageIndex: null,
      lastWidthPx: 0,
      lastHeightPx: 0,
      lastDpr: 1,
    });
  }

  const syncPageFrameDom = (stack: PlacementStack): void => {
    const needed = stack.placements.length;
    while (pageFrames.length < needed) {
      const idx = pageFrames.length;
      const frame = document.createElement("div");
      frame.setAttribute("data-testid", pageFrameTestId(idx));
      frame.setAttribute("data-page-index", String(idx));
      frame.style.position = "absolute";
      frame.style.background = "#ffffff";
      frame.style.border = "1px solid #cbd5e1";
      frame.style.boxShadow = "0 1px 4px rgba(15, 23, 42, 0.08)";
      frame.style.boxSizing = "border-box";
      frame.style.pointerEvents = "none";
      // Page frames are pure paper backdrops: they MUST paint behind every canvas layer.
      // Insert before the first canvas (DOM order) AND pin z-index 0 < canvas z-index 1.
      frame.style.zIndex = "0";
      pageStack.insertBefore(frame, canvasPool[0]?.canvas ?? null);
      pageFrames.push(frame);
    }
    while (pageFrames.length > needed) {
      const removed = pageFrames.pop();
      removed?.remove();
    }

    pageStack.style.width = `${stack.totalCanvasWidth}px`;
    pageStack.style.height = `${stack.totalCanvasHeight}px`;

    for (let i = 0; i < needed; i += 1) {
      const metrics = computePageFrameMetrics(stack, i, DEFAULT_CANVAS_PAD_X);
      if (!metrics) continue;
      const frame = pageFrames[i]!;
      frame.style.left = `${metrics.left}px`;
      frame.style.top = `${metrics.top}px`;
      frame.style.width = `${metrics.width}px`;
      frame.style.height = `${metrics.height}px`;
    }
  };

  const resetCaretBlink = (): void => {
    caretVisible = true;
    if (caretBlinkTimer !== null) {
      clearInterval(caretBlinkTimer);
    }
    caretBlinkTimer = setInterval(() => {
      if (destroyed) return;
      caretVisible = !caretVisible;
      renderVisiblePoolOnly();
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

  const getCaretVisualPoint = (zone: SurfaceZone, pos: number): CaretVisualPoint | null => {
    if (zone !== "body") {
      const active = subflowManager.getActiveSession();
      if (!active) return null;
      const bands = subflowManager.layoutPageBands(active.pageIndex);
      const band = active.kind === "header" ? bands.header : bands.footer;
      const stack = engine.getPlacements();
      const pl = stack.placements[active.pageIndex] ?? stack.placements[0];
      if (!pl) return null;
      const pageLeft = computePageLeft(stack, pl.page.pageWidth, DEFAULT_CANVAS_PAD_X);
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
      DEFAULT_CANVAS_PAD_X,
      measurer,
    );
    return { x: caret.screenX, y: caret.screenY };
  };

  const ensureCaretVisibleInViewport = (): void => {
    if (destroyed) return;
    const zone = getActiveZone();
    const sel = getZoneSelection(zone);
    const pt = getCaretVisualPoint(zone, sel.head);
    if (!pt) return;

    const viewTop = stage.scrollTop;
    const viewHeight = stage.clientHeight || 600;
    const caretTop = pt.y;
    const caretBottom = pt.y + 22;

    if (caretTop < viewTop + VIEWPORT_SCROLL_PAD_PX) {
      stage.scrollTop = Math.max(0, caretTop - VIEWPORT_SCROLL_PAD_PX);
    } else if (caretBottom > viewTop + viewHeight - VIEWPORT_SCROLL_PAD_PX) {
      stage.scrollTop = Math.max(0, caretBottom - viewHeight + VIEWPORT_SCROLL_PAD_PX);
    }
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
    notifySubscribers();
    options.onChange?.();
  };

  const applyFormatPainterMarks = (zone: SurfaceZone): void => {
    if (
      isTimeTravelScrubbing ||
      engine.getState().doc.attrs.readOnly ||
      getActiveDoc().attrs.readOnly
    ) {
      return;
    }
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

  const mapPointerClientToStage = (clientX: number, clientY: number) => {
    const stackRect = pageStack.getBoundingClientRect();
    return mapClientPointToPage(
      engine.getPlacements(),
      clientX,
      clientY,
      stackRect,
      DEFAULT_CANVAS_PAD_X,
    );
  };

  const pointerController = new PointerSelectionController({
    getActiveZone,
    classifyZone: (clientX, clientY) => {
      const mapped = mapPointerClientToStage(clientX, clientY);
      const page = engine.getLayout().pages[mapped.pageIndex];
      if (!page) return "body";
      return detectMarginBandDoubleClick(page, mapped.pageLocalX, mapped.pageLocalY);
    },
    getSelection: getZoneSelection,
    hitTest: (zone, clientX, clientY) => {
      const mapped = mapPointerClientToStage(clientX, clientY);
      if (zone !== "body") {
        const active = subflowManager.getActiveSession();
        if (active) {
          const bands = subflowManager.layoutPageBands(active.pageIndex);
          const band = active.kind === "header" ? bands.header : bands.footer;
          const hit = hitTestHeaderFooterPoint(
            band,
            mapped.pageLocalX,
            mapped.pageLocalY,
            measurer,
          );
          return { pos: hit.pos, affinity: hit.affinity };
        }
      }
      const hit = hitTestPagePoint(
        engine.getLayout(),
        mapped.pageIndex,
        mapped.pageLocalX,
        mapped.pageLocalY,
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
    onSwitchSurfaceZone: (targetZone, clientX, clientY) => {
      const mapped = mapPointerClientToStage(clientX, clientY);
      if (targetZone === "body") {
        subflowManager.closeSubflowSession("double_click_body");
        const hit = hitTestPagePoint(
          engine.getLayout(),
          mapped.pageIndex,
          mapped.pageLocalX,
          mapped.pageLocalY,
          measurer,
        );
        engine.setSelection({
          kind: "text",
          anchor: hit.pos,
          head: hit.pos,
          affinity: hit.affinity,
        });
      } else {
        selectedFloat = null;
        const res = subflowManager.openSubflowSession(mapped.pageIndex, targetZone);
        if (res.opened) {
          subflowManager.clickSubflowPoint(mapped.pageLocalX, mapped.pageLocalY);
        }
      }
      resetCaretBlink();
      render();
      notifySubscribers();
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
          ? computePageLeft(stack, pl.page.pageWidth, DEFAULT_CANVAS_PAD_X)
          : DEFAULT_CANVAS_PAD_X;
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
      const caretGeom = queryCaretGeometry(layout, currentPos, sel.affinity, measurer);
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
        measurer,
      );
      return { pos: step.pos, affinity: step.affinity };
    },
  });

  const commitFloatDragTransaction = (drag: ActiveFloatDragState): boolean => {
    if (isTimeTravelScrubbing || !drag.moved || engine.getState().doc.attrs.readOnly) return false;
    const curState = engine.getState();
    const owner = findOwningParagraphForFloat(curState.doc, drag.floatId);
    if (!owner?.para.attrs.floatingObstacles) return false;

    const deltaY = drag.previewY - drag.origY;
    if (Math.abs(deltaY) < 1) return false;

    const prevSpec = owner.para.attrs.floatingObstacles[owner.specIndex]!;
    const updatedSpec: FloatingObstacleSpec = {
      ...prevSpec,
      offsetY: Math.max(0, Math.round(prevSpec.offsetY + deltaY)),
    };
    const nextList = owner.para.attrs.floatingObstacles.map((s, idx) =>
      idx === owner.specIndex ? updatedSpec : s,
    );

    const step: AttrStep = {
      kind: "attr",
      pos: owner.pos,
      attrs: {
        ...owner.para.attrs,
        floatingObstacles: nextList,
      },
    };

    const prevLayout = engine.getLayout();
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const beforeDocState = { doc: curState.doc, annotations: curState.annotations };
    const nextDocState = applyStep(beforeDocState, step);
    const nextHistory = recordLocalHistoryTransaction(
      engine.getHistory(),
      beforeDocState,
      curState.selection,
      curState.selection,
      [step],
      "move_floating_box",
      false,
    );
    const nextCollab = recordLocalCollabSteps(engine.getCollabState(), beforeDocState, [step]);

    suppressTimeTravelRecording = true;
    try {
      engine.restoreFullSnapshot({
        state: {
          revision: curState.revision + 1,
          doc: nextDocState.doc,
          annotations: nextDocState.annotations,
          selection: curState.selection,
        },
        history: nextHistory,
        collab: nextCollab,
        hasReceivedRemoteEdits: engine.getHasReceivedRemoteEdits(),
      });
    } finally {
      suppressTimeTravelRecording = false;
    }

    lastLayoutDurationMs =
      (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;

    timeTravelLog = recordTimeTravelTransaction(timeTravelLog, {
      beforeState: beforeDocState,
      beforeSelection: curState.selection,
      afterSelection: curState.selection,
      steps: [step],
      label: "move_floating_box",
      source: "command",
    });
    frameTimestamps.push(Date.now());
    frameTxSeqs.push(txSeq + 1);
    liveSnapshot = {
      state: engine.getState(),
      history: engine.getHistory(),
      collab: engine.getCollabState(),
      hasReceivedRemoteEdits: engine.getHasReceivedRemoteEdits(),
    };

    recordPipelineTrace("local", {
      commandId: "move_floating_box",
      admitted: true,
      steps: [step],
      prevLayout,
      nextLayout: engine.getLayout(),
      layoutDurationMs: lastLayoutDurationMs,
    });
    subflowManager.setHostDocument(engine.getState().doc);
    return true;
  };

  const dispatchActive = (
    commandId: CommandId,
    params?: CommandParams,
  ): CommandExecutionOutcome | SubflowCommandOutcome => {
    if (isTimeTravelScrubbing) {
      recordPipelineTrace("local", {
        commandId,
        admitted: false,
        denialCode: "READ_ONLY_TIME_TRAVEL",
      });
      notifySubscribers();
      return {
        status: "denied",
        denialCode: "READ_ONLY_DOCUMENT",
        messageZh: "时间旅行只读回放模式下禁止编辑",
      };
    }
    pointerController.resetGoalColumnX();
    if (formatPainterMode !== "inactive") {
      formatPainterMode = stepFormatPainterStatechart(
        formatPainterMode,
        "undo_or_external_command",
      ).nextMode;
    }
    const prevLayout = engine.getLayout();
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const res = subflowManager.getActiveSession()
      ? subflowManager.dispatchSubflowCommand(commandId, params)
      : engine.dispatchCommand(commandId, params);
    lastLayoutDurationMs =
      (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;

    if (!subflowManager.getActiveSession()) {
      subflowManager.setHostDocument(engine.getState().doc);
    }
    const admitted = res.status === "executed";
    const steps = "transaction" in res && res.transaction ? res.transaction.steps : undefined;
    const denialCode =
      !admitted && "denialCode" in res && typeof res.denialCode === "string"
        ? res.denialCode
        : undefined;
    recordPipelineTrace("local", {
      commandId,
      admitted,
      ...(denialCode !== undefined ? { denialCode } : {}),
      ...(steps ? { steps } : {}),
      prevLayout,
      nextLayout: engine.getLayout(),
      layoutDurationMs: lastLayoutDurationMs,
    });

    resetCaretBlink();
    render();
    ensureCaretVisibleInViewport();
    notifySubscribers();
    options.onChange?.();
    return res;
  };

  const performUndo = (): boolean => {
    if (isTimeTravelScrubbing) return false;
    pointerController.resetGoalColumnX();
    formatPainterMode = stepFormatPainterStatechart(
      formatPainterMode,
      "undo_or_external_command",
    ).nextMode;
    const prevLayout = engine.getLayout();
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    let ok = false;
    if (subflowManager.getActiveSession()) {
      ok = subflowManager.undoSubflow();
    } else {
      ok = engine.undo();
      subflowManager.setHostDocument(engine.getState().doc);
    }
    lastLayoutDurationMs =
      (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
    if (ok) {
      recordPipelineTrace("undo", {
        commandId: "undo",
        admitted: true,
        prevLayout,
        nextLayout: engine.getLayout(),
        layoutDurationMs: lastLayoutDurationMs,
      });
    }
    resetCaretBlink();
    render();
    ensureCaretVisibleInViewport();
    notifySubscribers();
    options.onChange?.();
    return ok;
  };

  const performRedo = (): boolean => {
    if (isTimeTravelScrubbing) return false;
    pointerController.resetGoalColumnX();
    formatPainterMode = stepFormatPainterStatechart(
      formatPainterMode,
      "undo_or_external_command",
    ).nextMode;
    const prevLayout = engine.getLayout();
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    let ok = false;
    if (subflowManager.getActiveSession()) {
      ok = subflowManager.redoSubflow();
    } else {
      ok = engine.redo();
      subflowManager.setHostDocument(engine.getState().doc);
    }
    lastLayoutDurationMs =
      (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
    if (ok) {
      recordPipelineTrace("redo", {
        commandId: "redo",
        admitted: true,
        prevLayout,
        nextLayout: engine.getLayout(),
        layoutDurationMs: lastLayoutDurationMs,
      });
    }
    resetCaretBlink();
    render();
    ensureCaretVisibleInViewport();
    notifySubscribers();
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
        if (selectedFloat !== null) {
          selectedFloat = null;
          renderVisiblePoolOnly();
          notifySubscribers();
          break;
        }
        if (formatPainterMode !== "inactive") {
          formatPainterMode = stepFormatPainterStatechart(formatPainterMode, "escape_key").nextMode;
          renderVisiblePoolOnly();
          notifySubscribers();
          options.onChange?.();
          break;
        }
        if (subflowManager.getActiveSession()) {
          pointerController.resetGoalColumnX();
          subflowManager.closeSubflowSession("escape_key");
          resetCaretBlink();
          render();
          notifySubscribers();
          options.onChange?.();
        }
        break;
      case "arrow":
        if (action.direction === "up" || action.direction === "down") {
          pointerController.moveVertical(action.direction, action.shiftKey);
          ensureCaretVisibleInViewport();
        } else {
          pointerController.resetGoalColumnX();
          const doc = getActiveDoc();
          const sel = getZoneSelection(zone);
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
            ensureCaretVisibleInViewport();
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
          ensureCaretVisibleInViewport();
        }
        break;
    }
  };

  const imeBridge = new ImeClipboardBridge({
    container: stage,
    ...(options.textarea ? { textarea: options.textarea } : {}),
    handlers: {
      onCompositionStart: () => {
        if (isTimeTravelScrubbing) return;
        engine.startComposition();
        resetCaretBlink();
        renderVisiblePoolOnly();
      },
      onCompositionUpdate: (preeditText) => {
        if (isTimeTravelScrubbing) return;
        engine.updateComposition(preeditText);
        resetCaretBlink();
        renderVisiblePoolOnly();
      },
      onCompositionEnd: (committedText) => {
        if (isTimeTravelScrubbing) return;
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
        recordPipelineTrace("local", { commandId: "ime_commit", admitted: true });
        resetCaretBlink();
        render();
        ensureCaretVisibleInViewport();
        notifySubscribers();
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
        if (isTimeTravelScrubbing) return;
        const active = subflowManager.getActiveSession();
        const state = active ? active.state : engine.getState();
        if (state.doc.attrs.readOnly || state.selection.empty) return;
        dispatchActive("delete_backward");
      },
      onPaste: (payload: ClipboardPastePayload) => {
        if (isTimeTravelScrubbing) return;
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
        recordPipelineTrace("local", { commandId: "paste", admitted: true });
        resetCaretBlink();
        render();
        ensureCaretVisibleInViewport();
        notifySubscribers();
        options.onChange?.();
      },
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
    const stageRect = stage.getBoundingClientRect();
    let deltaY = 0;
    if (lastPointerClientY < stageRect.top + AUTO_SCROLL_EDGE_PX) {
      deltaY = -AUTO_SCROLL_STEP_PX;
    } else if (lastPointerClientY > stageRect.bottom - AUTO_SCROLL_EDGE_PX) {
      deltaY = AUTO_SCROLL_STEP_PX;
    }
    if (deltaY !== 0) {
      stage.scrollTop += deltaY;
      pointerController.handleMouseMove(lastPointerClientX, lastPointerClientY);
      if (typeof requestAnimationFrame === "function") {
        autoScrollRaf = requestAnimationFrame(stepAutoScroll);
      }
    }
  };

  const onStagePointerDown = (e: PointerEvent): void => {
    if (e.button === 0) {
      e.preventDefault();
    }
    imeBridge.focusEditorInput();
    lastPointerClientX = e.clientX;
    lastPointerClientY = e.clientY;

    // Interactive float selection & drag (ONLY in active body zone, never in subflow or read-only scrub)
    if (
      e.button === 0 &&
      getActiveZone() === "body" &&
      !isTimeTravelScrubbing &&
      !engine.getState().doc.attrs.readOnly
    ) {
      const mapped = mapPointerClientToStage(e.clientX, e.clientY);
      const page = engine.getLayout().pages[mapped.pageIndex];
      if (page) {
        const hitFloat: PageFloatBox | null = findFloatHitAtPoint(
          page,
          mapped.pageLocalX,
          mapped.pageLocalY,
        );
        if (hitFloat) {
          selectedFloat = { floatId: hitFloat.id, pageIndex: mapped.pageIndex };
          activeFloatDrag = {
            floatId: hitFloat.id,
            pageIndex: mapped.pageIndex,
            sourceBlockPos: hitFloat.sourceBlockFrom,
            startClientX: e.clientX,
            startClientY: e.clientY,
            origX: hitFloat.x,
            origY: hitFloat.y,
            width: hitFloat.width,
            height: hitFloat.height,
            previewX: hitFloat.x,
            previewY: hitFloat.y,
            moved: false,
          };
          if (typeof stage.setPointerCapture === "function") {
            try {
              stage.setPointerCapture(e.pointerId);
            } catch {
              // Ignore synthetic event capture errors
            }
          }
          renderVisiblePoolOnly();
          notifySubscribers();
          return;
        }
      }
      if (selectedFloat !== null) {
        selectedFloat = null;
        renderVisiblePoolOnly();
        notifySubscribers();
      }
    }

    if (e.button === 0 && typeof stage.setPointerCapture === "function") {
      try {
        stage.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic event capture errors
      }
    }

    pointerController.handleMouseDown({
      x: e.clientX,
      y: e.clientY,
      detail: e.detail,
      shiftKey: e.shiftKey,
      button: e.button,
    });
  };

  const onStagePointerMove = (e: PointerEvent): void => {
    lastPointerClientX = e.clientX;
    lastPointerClientY = e.clientY;

    if (activeFloatDrag) {
      const stackRect = pageStack.getBoundingClientRect();
      const logicalWidth = Math.max(1, engine.getPlacements().totalCanvasWidth);
      const scale = stackRect.width > 0 ? stackRect.width / logicalWidth : 1;
      const dx = (e.clientX - activeFloatDrag.startClientX) / scale;
      const dy = (e.clientY - activeFloatDrag.startClientY) / scale;
      const page = engine.getLayout().pages[activeFloatDrag.pageIndex];
      if (page) {
        const clamped = clampFloatDragPosition(
          page,
          {
            id: activeFloatDrag.floatId,
            sourceBlockId: "",
            sourceBlockFrom: activeFloatDrag.sourceBlockPos,
            sourceBlockTo: activeFloatDrag.sourceBlockPos,
            x: activeFloatDrag.origX,
            y: activeFloatDrag.origY,
            width: activeFloatDrag.width,
            height: activeFloatDrag.height,
          },
          activeFloatDrag.origX + dx,
          activeFloatDrag.origY + dy,
        );
        activeFloatDrag.previewX = clamped.x;
        activeFloatDrag.previewY = clamped.y;
        activeFloatDrag.moved =
          Math.abs(clamped.x - activeFloatDrag.origX) >= 1 ||
          Math.abs(clamped.y - activeFloatDrag.origY) >= 1;
        renderVisiblePoolOnly();
      }
      return;
    }

    if (!pointerController.isDragActive()) return;
    pointerController.handleMouseMove(e.clientX, e.clientY);

    const stageRect = stage.getBoundingClientRect();
    const nearEdge =
      e.clientY < stageRect.top + AUTO_SCROLL_EDGE_PX ||
      e.clientY > stageRect.bottom - AUTO_SCROLL_EDGE_PX;
    if (nearEdge && autoScrollRaf === null && typeof requestAnimationFrame === "function") {
      autoScrollRaf = requestAnimationFrame(stepAutoScroll);
    } else if (!nearEdge) {
      stopAutoScroll();
    }
  };

  const onStagePointerUp = (e: PointerEvent): void => {
    stopAutoScroll();
    if (typeof stage.releasePointerCapture === "function") {
      try {
        stage.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if not captured
      }
    }

    if (activeFloatDrag) {
      const completed = activeFloatDrag;
      activeFloatDrag = null;
      if (commitFloatDragTransaction(completed)) {
        render();
        notifySubscribers();
        options.onChange?.();
      } else {
        renderVisiblePoolOnly();
      }
      return;
    }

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
        notifySubscribers();
        options.onChange?.();
      }
    }
  };

  const onStageDoubleClick = (e: MouseEvent): void => {
    const shouldHandle = pointerController.handleDoubleClick();
    if (shouldHandle) {
      pointerController.handleMouseDown({
        x: e.clientX,
        y: e.clientY,
        detail: 2,
        shiftKey: e.shiftKey,
        button: e.button,
      });
    }
  };

  const onStageScroll = (): void => {
    renderVisiblePoolOnly();
  };

  stage.addEventListener("pointerdown", onStagePointerDown);
  stage.addEventListener("pointermove", onStagePointerMove);
  stage.addEventListener("pointerup", onStagePointerUp);
  stage.addEventListener("pointercancel", onStagePointerUp);
  stage.addEventListener("dblclick", onStageDoubleClick);
  stage.addEventListener("scroll", onStageScroll, { passive: true });

  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          if (destroyed) return;
          renderVisiblePoolOnly();
        })
      : null;
  resizeObserver?.observe(stage);

  const paintPageOntoSlot = (
    slot: CanvasPoolSlot,
    pageIndex: number,
    stack: PlacementStack,
    layout: LayoutSnapshot,
    screenSelectionRects: readonly ScreenSelectionRect[],
    pageTraceMap: ReadonlyMap<number, PageReuseStatus>,
  ): void => {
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

    const state = engine.getState();
    const ime = engine.getImeState();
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
      const isDraggingThis =
        activeFloatDrag?.floatId === fl.id && activeFloatDrag.pageIndex === pageIndex;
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
      const floatCopy = CANVAS_COPY[canvasLocale];
      ctx.fillText(isSelected ? floatCopy.floatDragLabel : floatCopy.floatLabel, fx + 6, fy + 15);
      ctx.restore();

      if (isDraggingThis && activeFloatDrag) {
        const px = activeFloatDrag.previewX;
        const py = toLocalY(activeFloatDrag.previewY);
        ctx.save();
        ctx.fillStyle = "rgba(37, 99, 235, 0.16)";
        ctx.strokeStyle = "#1d4ed8";
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 3]);
        ctx.fillRect(px, py, activeFloatDrag.width, activeFloatDrag.height);
        ctx.strokeRect(px + 0.5, py + 0.5, activeFloatDrag.width - 1, activeFloatDrag.height - 1);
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
          drawDynamicFieldPill(
            ctx,
            fx,
            fy,
            frag.width,
            frag.height,
            debugOverlays.showDynamicAtoms,
          );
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
          ctx.fillStyle = caret.isProjectedCollapsedCarrier ? "#f59e0b" : "#0f172a";
          ctx.fillRect(localCx, localCy + 2, 2, caret.height - 4);
        }
      }
    }

    // Optional debug reuse badge overlay
    if (debugOverlays.showPageReuseBadges) {
      const status = pageTraceMap.get(pageIndex) ?? "reflowed";
      drawDebugBadgePill(ctx, metrics.width, status, pageIndex, CANVAS_COPY[canvasLocale]);
    }

    ctx.restore();
  };

  const renderVisiblePoolOnly = (): void => {
    if (destroyed) return;
    isIdle = false;
    try {
      const state = engine.getState();
      const layout = engine.getLayout();
      const stack = engine.getPlacements();
      const activeSubflow = subflowManager.getActiveSession();

      let screenSelectionRects: ScreenSelectionRect[] = [];
      if (!state.selection.empty && activeSubflow === null) {
        if (state.selection.kind === "cell") {
          for (const cellPos of state.selection.cellPositions) {
            const resolved = resolvePos(state.doc, cellPos);
            const cellNode = resolved.nodeAfter;
            if (!cellNode) continue;
            const rects = paintFormOfSelectionRects(
              layout,
              stack,
              cellPos,
              cellPos + nodeSize(cellNode),
              DEFAULT_CANVAS_PAD_X,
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
              DEFAULT_CANVAS_PAD_X,
              measurer,
            ),
          ];
        }
      }

      const pageTraceMap = new Map<number, PageReuseStatus>();
      const latestTrace = traceHistory[0];
      if (latestTrace) {
        for (const pt of latestTrace.pageTraces) {
          pageTraceMap.set(pt.pageIndex, pt.status);
        }
      }

      const viewportH = stage.clientHeight || 800;
      const win = findVisiblePageWindow(stack, stage.scrollTop, viewportH, DEFAULT_OVERSCAN_PAGES);
      const currentAssignments = canvasPool.map((s) => s.pageIndex);
      const nextAssignments = assignCanvasPoolSlots(currentAssignments, win);

      for (let i = 0; i < canvasPool.length; i += 1) {
        const slot = canvasPool[i]!;
        const targetPage = nextAssignments[i] ?? null;
        slot.pageIndex = targetPage;
        if (targetPage === null) {
          slot.canvas.style.display = "none";
        } else {
          paintPageOntoSlot(slot, targetPage, stack, layout, screenSelectionRects, pageTraceMap);
        }
      }

      // Sync hidden IME textarea caret position inside stage coordinates
      if (activeSubflow === null) {
        const caret = paintFormOfCaret(
          layout,
          stack,
          state.selection.head,
          state.selection.affinity,
          DEFAULT_CANVAS_PAD_X,
          measurer,
        );
        imeBridge.updateCaretPosition(caret.screenX, caret.screenY, caret.height);
      } else {
        const pt = getCaretVisualPoint(activeSubflow.kind, activeSubflow.state.selection.head);
        if (pt) {
          imeBridge.updateCaretPosition(pt.x, pt.y, 18);
        }
      }

      renderSeq += 1;
    } finally {
      isIdle = true;
    }
  };

  const render = (): void => {
    if (destroyed) return;
    syncPageFrameDom(engine.getPlacements());
    renderVisiblePoolOnly();
  };

  const scrubToFrame = (index: number): void => {
    const maxIdx = timeTravelLog.frames.length;
    const clamped = Math.max(0, Math.min(maxIdx, Math.floor(index)));

    if (clamped >= maxIdx && isTimeTravelScrubbing) {
      returnToLive();
      return;
    }

    if (!isTimeTravelScrubbing && clamped < maxIdx) {
      // Save live state before entering read-only historical scrub
      liveSnapshot = {
        state: engine.getState(),
        history: engine.getHistory(),
        collab: engine.getCollabState(),
        hasReceivedRemoteEdits: engine.getHasReceivedRemoteEdits(),
      };
      isTimeTravelScrubbing = true;
    }

    const res = scrubTimeTravelTo(timeTravelLog, clamped);
    timeTravelLog = res.log;
    suppressTimeTravelRecording = true;
    try {
      engine.restoreFullSnapshot({
        state: {
          revision: liveSnapshot.state.revision,
          doc: res.snapshot.doc,
          annotations: res.snapshot.annotations,
          selection: res.snapshot.selection,
        },
        history: liveSnapshot.history,
        collab: liveSnapshot.collab,
        hasReceivedRemoteEdits: liveSnapshot.hasReceivedRemoteEdits,
      });
    } finally {
      suppressTimeTravelRecording = false;
    }

    recordPipelineTrace("time_travel", {
      commandId: `scrub_to_${clamped}`,
      admitted: true,
    });
    render();
    notifySubscribers();
    options.onChange?.();
  };

  const returnToLive = (): void => {
    if (!isTimeTravelScrubbing) return;
    const maxIdx = timeTravelLog.frames.length;
    timeTravelLog = scrubTimeTravelTo(timeTravelLog, maxIdx).log;
    isTimeTravelScrubbing = false;

    suppressTimeTravelRecording = true;
    try {
      engine.restoreFullSnapshot(liveSnapshot);
      subflowManager.setHostDocument(liveSnapshot.state.doc);
    } finally {
      suppressTimeTravelRecording = false;
    }

    // Drain any remote sync packets buffered while read-only locked
    const pending = bufferedRemotePackets.splice(0, bufferedRemotePackets.length);
    for (const applyFn of pending) {
      applyFn();
    }

    recordPipelineTrace("time_travel", {
      commandId: "return_to_live",
      admitted: true,
    });
    render();
    notifySubscribers();
    options.onChange?.();
  };

  const timeTravelController: TimeTravelController = {
    getFrames: (): readonly TimeTravelFrameInfo[] => {
      const list: TimeTravelFrameInfo[] = [
        {
          index: 0,
          txSeq: frameTxSeqs[0] ?? 0,
          label: timeTravelLog.baseline.label,
          origin: "initial",
          stepCount: 0,
          timestampMs: frameTimestamps[0] ?? 0,
        },
      ];
      for (let i = 0; i < timeTravelLog.frames.length; i += 1) {
        const f = timeTravelLog.frames[i]!;
        const originMap: Record<string, TimeTravelFrameInfo["origin"]> = {
          init: "initial",
          command: "local",
          paste: "local",
          undo: "undo",
          redo: "redo",
          remote_ot: "remote",
          custom: "local",
        };
        list.push({
          index: f.frameIndex,
          txSeq: frameTxSeqs[f.frameIndex] ?? f.frameIndex,
          label: f.label,
          origin: originMap[f.source] ?? "local",
          stepCount: f.forwardSteps.length,
          timestampMs: frameTimestamps[f.frameIndex] ?? 0,
        });
      }
      return list;
    },
    getCurrentFrameIndex: () => timeTravelLog.cursorIndex,
    isScrubbingReadOnly: () => isTimeTravelScrubbing,
    getBufferedRemotePacketCount: () => bufferedRemotePackets.length,
    scrubTo: scrubToFrame,
    stepPrev: () => scrubToFrame(timeTravelLog.cursorIndex - 1),
    stepNext: () => scrubToFrame(timeTravelLog.cursorIndex + 1),
    returnToLive,
  };

  const getMountedCanvasDiagnostics = (): readonly MountedCanvasDiagnostic[] => {
    const layout = engine.getLayout();
    const stack = engine.getPlacements();
    return canvasPool.map((slot) => {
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
  };

  const computeCaretScreenRect = (targetZone: SurfaceZone, pos: number): CaretScreenRect | null => {
    const pt = getCaretVisualPoint(targetZone, pos);
    if (!pt) return null;
    const stackRect = pageStack.getBoundingClientRect();
    const logicalW = Math.max(1, engine.getPlacements().totalCanvasWidth);
    const scale = stackRect.width > 0 ? stackRect.width / logicalW : 1;
    return {
      left: stackRect.left + pt.x * scale,
      top: stackRect.top + pt.y * scale,
      width: Math.max(1, 2 * scale),
      height: 18 * scale,
      zone: targetZone,
      pos,
    };
  };

  const findTableCellCaretProbe = (): TableCellCaretProbe | null => {
    const layout = engine.getLayout();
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
            const rect = computeCaretScreenRect("body", pos);
            if (rect) return { pageIndex: pageIdx, pos, rect };
          }
        }
      }
    }
    return null;
  };

  const harnessGlobal: DocEngineHarnessGlobal = {
    isIdle: () => isIdle,
    getRenderSeq: () => renderSeq,
    getActiveMode: () => options.getActiveMode?.() ?? "editor",
    ...(options.setActiveMode ? { setActiveMode: options.setActiveMode } : {}),
    getActiveZone: () => getActiveZone(),
    getSelectionSummary: () => {
      const zone = getActiveZone();
      const sel = getZoneSelection(zone);
      return {
        kind: zone !== "body" ? "text" : engine.getState().selection.kind,
        anchor: sel.anchor,
        head: sel.head,
        zone,
      };
    },
    getDocumentText: (zone?: string) => {
      if (zone && zone !== "body") {
        const active = subflowManager.getActiveSession();
        if (active && active.kind === zone) {
          return extractDocumentPlainTextFlat(active.state.doc);
        }
        if (zone === "header" || zone === "footer") {
          const slotKey = zone === "header" ? "header:default" : "footer:default";
          const catalog = subflowManager.getCatalog();
          for (let i = 0; i < catalog.sections.length; i += 1) {
            const slotDoc = catalog.sections[i]?.slots?.[slotKey];
            if (slotDoc) {
              return extractDocumentPlainTextFlat(slotDoc);
            }
          }
        }
        return "";
      }
      return extractDocumentPlainTextFlat(engine.getState().doc);
    },
    getPageCount: () => engine.getLayout().pages.length,
    getCaretScreenRect: (zone: string, pos: number): CaretScreenRect | null => {
      const targetZone: SurfaceZone = zone === "header" || zone === "footer" ? zone : "body";
      return computeCaretScreenRect(targetZone, pos);
    },
    getDebugOverlays: () => ({ ...debugOverlays }),
    getTimeTravelInfo: () => ({
      frameCount: timeTravelController.getFrames().length,
      currentFrameIndex: timeTravelController.getCurrentFrameIndex(),
      isScrubbingReadOnly: timeTravelController.isScrubbingReadOnly(),
      bufferedRemotePacketCount: timeTravelController.getBufferedRemotePacketCount(),
    }),
    getTableCellCaretProbe: () => findTableCellCaretProbe(),
    getHeaderFooterBandScreenRect: (pageIndex: number, slot: "header" | "footer") => {
      const stack = engine.getPlacements();
      const metrics = computePageFrameMetrics(stack, pageIndex, DEFAULT_CANVAS_PAD_X);
      const pl = stack.placements[pageIndex];
      if (!metrics || !pl?.showHeaderFooter) return null;
      const bands = subflowManager.layoutPageBands(pageIndex);
      const band = slot === "header" ? bands.header : bands.footer;
      const stackRect = pageStack.getBoundingClientRect();
      const logicalW = Math.max(1, stack.totalCanvasWidth);
      const scale = stackRect.width > 0 ? stackRect.width / logicalW : 1;
      return {
        left: stackRect.left + (metrics.left + band.x) * scale,
        top: stackRect.top + (metrics.top + (band.y - metrics.cropTop)) * scale,
        width: band.width * scale,
        height: band.height * scale,
      };
    },
    getFloatObstacleScreenRect: (pageIndex: number, floatId?: string) => {
      const stack = engine.getPlacements();
      const page = engine.getLayout().pages[pageIndex];
      const metrics = computePageFrameMetrics(stack, pageIndex, DEFAULT_CANVAS_PAD_X);
      if (!page || !metrics || page.floats.length === 0) return null;
      const fl = floatId ? page.floats.find((f) => f.id === floatId) : page.floats[0];
      if (!fl) return null;
      const stackRect = pageStack.getBoundingClientRect();
      const logicalW = Math.max(1, stack.totalCanvasWidth);
      const scale = stackRect.width > 0 ? stackRect.width / logicalW : 1;
      return {
        left: stackRect.left + (metrics.left + fl.x) * scale,
        top: stackRect.top + (metrics.top + (fl.y - metrics.cropTop)) * scale,
        width: fl.width * scale,
        height: fl.height * scale,
        floatId: fl.id,
      };
    },
    getMountedCanvasDiagnostics,
    getVisibleLayoutSlice: (): readonly VisiblePageLayoutDump[] => {
      const stack = engine.getPlacements();
      const layout = engine.getLayout();
      const stackRect = pageStack.getBoundingClientRect();
      const logicalW = Math.max(1, stack.totalCanvasWidth);
      const scale = stackRect.width > 0 ? stackRect.width / logicalW : 1;
      const win = findVisiblePageWindow(stack, stage.scrollTop, stage.clientHeight || 800, 0);
      const latestTrace = traceHistory[0];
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
    },
    getRecentTransactions: () => traceHistory,
    getCollabStatus: () =>
      options.getCollabStatus?.() ?? {
        mode: "standalone",
        clientId: engine.getCollabState().clientId,
        leaderId: null,
        isLeader: true,
        term: 1,
        version: engine.getCollabState().version,
      },
  };

  if (typeof window !== "undefined" && options.isSecondaryPeer !== true) {
    window.__DOC_ENGINE_HARNESS__ = harnessGlobal;
  }

  resetCaretBlink();
  render();

  return {
    getEngine: () => engine,
    getSubflowManager: () => subflowManager,
    getMeasurer: () => measurer,
    getActiveZone,
    getFormatPainterMode: () => formatPainterMode,
    clickFormatPainter: () => {
      if (engine.getState().doc.attrs.readOnly || getActiveDoc().attrs.readOnly) {
        return formatPainterMode;
      }
      if (formatPainterMode === "inactive") {
        const zone = getActiveZone();
        const sel = getZoneSelection(zone);
        formatPainterMarks = extractMarksAtPos(getActiveDoc(), sel.head);
      }
      formatPainterMode = stepFormatPainterStatechart(
        formatPainterMode,
        "toolbar_single_click",
      ).nextMode;
      renderVisiblePoolOnly();
      notifySubscribers();
      options.onChange?.();
      return formatPainterMode;
    },
    doubleClickFormatPainter: () => {
      if (engine.getState().doc.attrs.readOnly || getActiveDoc().attrs.readOnly) {
        return formatPainterMode;
      }
      if (formatPainterMode === "inactive") {
        const zone = getActiveZone();
        const sel = getZoneSelection(zone);
        formatPainterMarks = extractMarksAtPos(getActiveDoc(), sel.head);
      }
      formatPainterMode = stepFormatPainterStatechart(
        formatPainterMode,
        "toolbar_double_click",
      ).nextMode;
      renderVisiblePoolOnly();
      notifySubscribers();
      options.onChange?.();
      return formatPainterMode;
    },
    cancelFormatPainter: () => {
      formatPainterMode = stepFormatPainterStatechart(formatPainterMode, "escape_key").nextMode;
      renderVisiblePoolOnly();
      notifySubscribers();
      options.onChange?.();
      return formatPainterMode;
    },
    getSelectedFloat: (): SelectedFloatInfo | null => {
      if (!selectedFloat) return null;
      const page = engine.getLayout().pages[selectedFloat.pageIndex];
      const fl = page?.floats.find((f) => f.id === selectedFloat!.floatId);
      if (!fl) return null;
      return {
        floatId: fl.id,
        pageIndex: selectedFloat.pageIndex,
        x: fl.x,
        y: fl.y,
        width: fl.width,
        height: fl.height,
      };
    },
    clearSelectedFloat: () => {
      if (selectedFloat === null) return;
      selectedFloat = null;
      renderVisiblePoolOnly();
      notifySubscribers();
    },
    getRenderSeq: () => renderSeq,
    getMountedCanvasDiagnostics,
    enqueueRemoteSyncPacket: (applyFn: () => void) => {
      if (isTimeTravelScrubbing) {
        bufferedRemotePackets.push(applyFn);
        notifySubscribers();
        return;
      }
      applyFn();
      render();
      notifySubscribers();
    },
    dispatch: dispatchActive,
    undo: performUndo,
    redo: performRedo,
    loadDocument: (bundle: CanonicalDocBundle, syncedCollabVersion = 0) => {
      pointerController.resetGoalColumnX();
      selectedFloat = null;
      activeFloatDrag = null;
      isTimeTravelScrubbing = false;
      bufferedRemotePackets.length = 0;
      formatPainterMode = stepFormatPainterStatechart(
        formatPainterMode,
        "undo_or_external_command",
      ).nextMode;
      engine.loadDocumentState(bundle.doc, bundle.annotations, syncedCollabVersion);
      subflowManager.loadHostState(bundle.doc, bundle.subflows);
      const nextState = engine.getState();
      timeTravelLog = createTimeTravelLog(
        { doc: nextState.doc, annotations: nextState.annotations },
        nextState.selection,
        "Loaded Document",
      );
      frameTimestamps.length = 0;
      frameTxSeqs.length = 0;
      frameTimestamps.push(Date.now());
      frameTxSeqs.push(txSeq + 1);
      liveSnapshot = {
        state: nextState,
        history: engine.getHistory(),
        collab: engine.getCollabState(),
        hasReceivedRemoteEdits: engine.getHasReceivedRemoteEdits(),
      };
      recordPipelineTrace("load", {
        admitted: true,
        prevLayout: null,
        nextLayout: engine.getLayout(),
      });
      resetCaretBlink();
      render();
      notifySubscribers();
      options.onChange?.();
    },
    setDocumentFlags: (flags: {
      readonly readOnly?: boolean;
      readonly trackRevisions?: boolean;
    }): EngineStateSnapshot => {
      const nextState = engine.setDocumentFlags(flags);
      if (flags.readOnly === true) {
        if (formatPainterMode !== "inactive") {
          formatPainterMode = stepFormatPainterStatechart(formatPainterMode, "escape_key").nextMode;
        }
        activeFloatDrag = null;
      }
      const patchDocAttrs = (doc: DocumentNode): DocumentNode => ({
        ...doc,
        attrs: {
          ...doc.attrs,
          ...(flags.readOnly !== undefined ? { readOnly: flags.readOnly } : {}),
          ...(flags.trackRevisions !== undefined ? { trackRevisions: flags.trackRevisions } : {}),
        },
      });
      timeTravelLog = {
        ...timeTravelLog,
        baseline: {
          ...timeTravelLog.baseline,
          doc: patchDocAttrs(timeTravelLog.baseline.doc),
        },
        frames: patchRootGovernanceFlagsInStepPairs(timeTravelLog.frames, flags),
        cursorState: {
          ...timeTravelLog.cursorState,
          doc: isTimeTravelScrubbing ? patchDocAttrs(timeTravelLog.cursorState.doc) : nextState.doc,
        },
      };
      if (!isTimeTravelScrubbing) {
        liveSnapshot = {
          state: nextState,
          history: engine.getHistory(),
          collab: engine.getCollabState(),
          hasReceivedRemoteEdits: engine.getHasReceivedRemoteEdits(),
        };
      } else {
        liveSnapshot = {
          ...liveSnapshot,
          state: {
            ...liveSnapshot.state,
            revision: nextState.revision,
            doc: patchDocAttrs(liveSnapshot.state.doc),
          },
        };
      }
      subflowManager.setHostDocument(
        isTimeTravelScrubbing ? liveSnapshot.state.doc : nextState.doc,
      );
      render();
      notifySubscribers();
      options.onChange?.();
      return nextState;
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
      notifySubscribers();
      options.onChange?.();
    },
    setDebugOverlays: (overlays: Partial<DebugOverlayOptions>) => {
      debugOverlays = { ...debugOverlays, ...overlays };
      renderVisiblePoolOnly();
      notifySubscribers();
    },
    getDebugOverlays: () => debugOverlays,
    setLocale: (locale: CanvasLocale) => {
      const next: CanvasLocale = isCanvasLocale(locale) ? locale : "zh";
      if (next === canvasLocale) return;
      canvasLocale = next;
      render();
    },
    getLocale: () => canvasLocale,
    getPipelineTrace: () => traceHistory,
    getTimeTravel: () => timeTravelController,
    subscribe: (listener: () => void) => {
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },
    scrollToPage: (pageIndex: number) => {
      const stack = engine.getPlacements();
      const metrics = computePageFrameMetrics(stack, pageIndex, DEFAULT_CANVAS_PAD_X);
      if (!metrics) return;
      stage.scrollTop = Math.max(0, metrics.top - VIEWPORT_SCROLL_PAD_PX);
      renderVisiblePoolOnly();
    },
    scrollToPosition: (zone: SurfaceZone, pos: number) => {
      const pt = getCaretVisualPoint(zone, pos);
      if (!pt) return;
      const viewTop = stage.scrollTop;
      const viewH = stage.clientHeight || 600;
      if (
        pt.y < viewTop + VIEWPORT_SCROLL_PAD_PX ||
        pt.y + 22 > viewTop + viewH - VIEWPORT_SCROLL_PAD_PX
      ) {
        stage.scrollTop = Math.max(0, pt.y - VIEWPORT_SCROLL_PAD_PX);
      }
      renderVisiblePoolOnly();
    },
    focus: () => {
      imeBridge.focusEditorInput();
    },
    render,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      stopAutoScroll();
      unsubscribeEngineTx();
      resizeObserver?.disconnect();
      subscribers.clear();
      if (caretBlinkTimer !== null) {
        clearInterval(caretBlinkTimer);
        caretBlinkTimer = null;
      }
      stage.removeEventListener("pointerdown", onStagePointerDown);
      stage.removeEventListener("pointermove", onStagePointerMove);
      stage.removeEventListener("pointerup", onStagePointerUp);
      stage.removeEventListener("pointercancel", onStagePointerUp);
      stage.removeEventListener("dblclick", onStageDoubleClick);
      stage.removeEventListener("scroll", onStageScroll);
      imeBridge.destroy();
      if (ownsMeasurer) {
        measurer.dispose();
      }
      if (
        typeof window !== "undefined" &&
        options.isSecondaryPeer !== true &&
        window.__DOC_ENGINE_HARNESS__ === harnessGlobal
      ) {
        delete window.__DOC_ENGINE_HARNESS__;
      }
      stage.remove();
    },
  };
}
