import {
  type ElementKind,
  isDynamicLayoutFeedbackKind,
  isZeroWidthMarkerKind,
  type MarkSet,
  type ParagraphNode,
} from "../l0-model/index.ts";

export interface InlineFragmentBox {
  readonly kind: ElementKind;
  readonly text: string;
  readonly marks: MarkSet;
  readonly posFrom: number;
  readonly posTo: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly isDynamicField: boolean;
  readonly bidiLevel?: number;
}

export interface LineBox {
  readonly blockId: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly posFrom: number;
  readonly posTo: number;
  readonly listMarkerText?: string;
  readonly isRepeatedTableHeader?: boolean;
  readonly fragments: readonly InlineFragmentBox[];
}

export interface HitTestResult {
  readonly pos: number;
  readonly affinity: "backward" | "forward";
  readonly hitDynamicField: boolean;
}

export interface RawMeasuredFragment {
  readonly kind: ElementKind;
  readonly text: string;
  readonly marks: MarkSet;
  readonly relFrom: number;
  readonly relTo: number;
  readonly width: number;
  readonly isDynamicField: boolean;
}

export interface RawMeasuredLine {
  readonly relFrom: number;
  readonly relTo: number;
  readonly height: number;
  readonly fragments: readonly RawMeasuredFragment[];
}

export interface TableGridBreakToken {
  readonly tableBlockIndex: number;
  readonly tableId: string;
  readonly tableOpenPos: number;
  readonly nextGridRow: number;
  readonly cellLineOffsets: Readonly<Record<string, number>>;
  /** Authoritative consumed document token watermark (`posTo` / block end) per continued cell. */
  readonly cellTokenOffsets: Readonly<Record<string, number>>;
}

export type SplitCellBorderClosurePolicy = "close_at_page_break" | "open_seam";

export interface TableCellBorderState {
  readonly topClosed: boolean;
  readonly bottomClosed: boolean;
  readonly leftClosed: boolean;
  readonly rightClosed: boolean;
}

export interface RealizedTableCellBox {
  readonly cellId: string;
  readonly cellOpenPos: number;
  readonly originRow: number;
  readonly endRowExclusive: number;
  readonly sliceStartRow: number;
  readonly sliceEndRowExclusive: number;
  readonly gridCol: number;
  readonly colSpan: number;
  readonly effectiveRowSpan: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly isRepeatedTableHeader: boolean;
  readonly isContinuationFromPrevPage: boolean;
  readonly continuesOnNextPage: boolean;
  readonly consumedLineStart: number;
  readonly consumedLineEnd: number;
  readonly totalMeasuredLines: number;
  readonly borders: TableCellBorderState;
}

export interface BreakToken {
  readonly blockIndex: number;
  readonly blockId: string;
  readonly blockOpenPos: number;
  /** Next line index inside a split paragraph, or next row index inside a split table. */
  readonly subIndex: number;
  /** Detailed 2D table break token when splitting a table across pages. */
  readonly tableGridToken?: TableGridBreakToken;
}

export interface CollapsedCarrierAnchor {
  readonly paragraphId: string;
  readonly caretPos: number;
  readonly projectedX: number;
  readonly projectedY: number;
}

export interface RealizedFloatingBox {
  readonly id: string;
  readonly sourceBlockId: string;
  readonly sourceBlockFrom: number;
  readonly sourceBlockTo: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PageBox {
  readonly pageIndex: number;
  readonly displayPageNumber: number;
  readonly sectionIndex: number;
  readonly pageWidth: number;
  readonly pageHeight: number;
  readonly marginTop: number;
  readonly marginBottom: number;
  readonly marginLeft: number;
  readonly marginRight: number;
  readonly headerText: string;
  readonly footerText: string;
  readonly incomingBreakKey: string;
  readonly outgoingBreakToken: BreakToken | null;
  readonly startBlockIndex: number;
  readonly startBlockOpenPos: number;
  readonly endBlockIndexExclusive: number;
  readonly lines: readonly LineBox[];
  readonly floats: readonly RealizedFloatingBox[];
  readonly collapsedCarriers: readonly CollapsedCarrierAnchor[];
  readonly tableCells?: readonly RealizedTableCellBox[];
}

export const DEFAULT_LINE_HEIGHT = 24;
export const TABLE_ROW_PADDING_V = 8;

/**
 * Deterministic cross-platform glyph advance width (CJK wide = 15px, ASCII = 8.5px)
 * so headless tests, Workers, and Canvas align 100%.
 */
export function charAdvanceWidth(cp: number, bold: boolean): number {
  const base = cp > 0x2e7f ? 15 : 8.5;
  return bold ? base * 1.06 : base;
}

export function measureStringWidth(str: string, marks: MarkSet): number {
  const bold = marks.includes("bold");
  let w = 0;
  for (let i = 0; i < str.length; i += 1) {
    const cp = str.codePointAt(i)!;
    if (cp > 0xffff) i += 1;
    w += charAdvanceWidth(cp, bold);
  }
  return Math.ceil(w);
}

export interface BreakParagraphOptions {
  readonly lineHeight?: number;
  readonly skipRel?: number;
}

/**
 * Canonical paragraph line breaker shared by body flow, 2D table cells, and header/footer subflows.
 * Supports resuming strictly after an already-consumed inline token offset `skipRel` (D-1 invariant).
 */
export function breakParagraphIntoLines(
  para: ParagraphNode,
  maxWidth: number,
  displayPageStr: string,
  totalPagesStr: string,
  options?: BreakParagraphOptions,
): readonly RawMeasuredLine[] {
  const lineHeight = options?.lineHeight ?? DEFAULT_LINE_HEIGHT;
  const skipRel = options?.skipRel ?? 0;

  if (para.children.length === 0) {
    return skipRel === 0 ? [{ relFrom: 0, relTo: 0, height: lineHeight, fragments: [] }] : [];
  }

  const lines: RawMeasuredLine[] = [];
  let currentFrags: RawMeasuredFragment[] = [];
  let lineX = 0;
  let lineStartRel = skipRel;
  let relCursor = 0;

  const flushLine = (endRel: number): void => {
    lines.push({
      relFrom: lineStartRel,
      relTo: endRel,
      height: lineHeight,
      fragments: currentFrags,
    });
    currentFrags = [];
    lineX = 0;
    lineStartRel = endRel;
  };

  for (const child of para.children) {
    if (child.kind !== "text") {
      const childEnd = relCursor + 1;
      if (childEnd <= skipRel) {
        relCursor = childEnd;
        continue;
      }

      if (isZeroWidthMarkerKind(child.kind)) {
        relCursor = childEnd;
        continue;
      }

      if (child.kind === "hard_break") {
        relCursor = childEnd;
        flushLine(relCursor);
        continue;
      }

      const label =
        child.kind === "page_number"
          ? displayPageStr
          : child.kind === "num_pages"
            ? totalPagesStr
            : child.kind === "inline_image"
              ? "[IMG]"
              : `[${String(child.attrs.latex ?? "MATH")}]`;
      const atomWidth = Math.max(18, measureStringWidth(label, child.marks) + 8);
      if (lineX + atomWidth > maxWidth && currentFrags.length > 0) {
        flushLine(relCursor);
      }
      currentFrags.push({
        kind: child.kind,
        text: label,
        marks: child.marks,
        relFrom: relCursor,
        relTo: childEnd,
        width: atomWidth,
        isDynamicField: isDynamicLayoutFeedbackKind(child.kind),
      });
      lineX += atomWidth;
      relCursor = childEnd;
      continue;
    }

    const text = child.text;
    const childEnd = relCursor + text.length;
    if (childEnd <= skipRel) {
      relCursor = childEnd;
      continue;
    }

    const startInChild = Math.max(0, skipRel - relCursor);
    let segStart = startInChild;
    let segWidth = 0;
    let i = startInChild;

    while (i < text.length) {
      const cp = text.codePointAt(i)!;
      const step = cp > 0xffff ? 2 : 1;
      const cw = charAdvanceWidth(cp, child.marks.includes("bold"));

      if (lineX + segWidth + cw > maxWidth && (currentFrags.length > 0 || i > segStart)) {
        if (i > segStart) {
          currentFrags.push({
            kind: "text",
            text: text.slice(segStart, i),
            marks: child.marks,
            relFrom: relCursor + segStart,
            relTo: relCursor + i,
            width: Math.ceil(segWidth),
            isDynamicField: false,
          });
        }
        flushLine(relCursor + i);
        segStart = i;
        segWidth = 0;
      }

      segWidth += cw;
      i += step;
    }

    if (segStart < text.length) {
      const w = Math.ceil(segWidth);
      currentFrags.push({
        kind: "text",
        text: text.slice(segStart),
        marks: child.marks,
        relFrom: relCursor + segStart,
        relTo: childEnd,
        width: w,
        isDynamicField: false,
      });
      lineX += w;
    }

    relCursor = childEnd;
  }

  if (currentFrags.length > 0 || (lines.length === 0 && (skipRel === 0 || skipRel < relCursor))) {
    flushLine(relCursor);
  }

  return lines;
}

export interface HitTestLinesOptions {
  readonly skipRepeatedTableHeaders?: boolean;
  readonly hitTestLineFragments?: (line: LineBox, clickX: number) => HitTestResult | null;
}

/**
 * Shared geometry-first line & fragment hit-tester (ADR-06 / Case #09):
 * - Clicking inside a dynamic field bbox snaps strictly to `posFrom`;
 * - Clicking in whitespace right of the last fragment lands at `posTo`.
 */
export function hitTestLines(
  lines: readonly LineBox[],
  maxPos: number,
  pageLocalX: number,
  pageLocalY: number,
  options?: HitTestLinesOptions,
): HitTestResult {
  const skipRepeated = options?.skipRepeatedTableHeaders ?? false;
  let bestLine: LineBox | null = null;
  let bestDistY = Number.POSITIVE_INFINITY;
  let bestDistX = Number.POSITIVE_INFINITY;

  for (const line of lines) {
    if (skipRepeated && line.isRepeatedTableHeader) continue;
    const distY =
      pageLocalY < line.y
        ? line.y - pageLocalY
        : pageLocalY > line.y + line.height
          ? pageLocalY - (line.y + line.height)
          : 0;
    const distX =
      pageLocalX < line.x
        ? line.x - pageLocalX
        : pageLocalX > line.x + line.width
          ? pageLocalX - (line.x + line.width)
          : 0;
    if (distY < bestDistY || (distY === bestDistY && distX < bestDistX)) {
      bestDistY = distY;
      bestDistX = distX;
      bestLine = line;
    }
  }

  if (!bestLine) {
    return { pos: Math.min(1, maxPos), affinity: "forward", hitDynamicField: false };
  }

  if (bestLine.fragments.length === 0) {
    return { pos: bestLine.posFrom, affinity: "forward", hitDynamicField: false };
  }

  if (options?.hitTestLineFragments) {
    const custom = options.hitTestLineFragments(bestLine, pageLocalX);
    if (custom) return custom;
  }

  for (const frag of bestLine.fragments) {
    if (pageLocalX >= frag.x && pageLocalX <= frag.x + frag.width) {
      if (frag.isDynamicField) {
        return { pos: frag.posFrom, affinity: "forward", hitDynamicField: true };
      }

      if (frag.kind !== "text" || frag.text.length === 0) {
        const mid = frag.x + frag.width / 2;
        return pageLocalX <= mid
          ? { pos: frag.posFrom, affinity: "forward", hitDynamicField: false }
          : { pos: frag.posTo, affinity: "backward", hitDynamicField: false };
      }

      let accX = frag.x;
      const bold = frag.marks.includes("bold");
      let i = 0;
      while (i < frag.text.length) {
        const cp = frag.text.codePointAt(i)!;
        const step = cp > 0xffff ? 2 : 1;
        const gw = charAdvanceWidth(cp, bold);
        if (pageLocalX <= accX + gw / 2) {
          return { pos: frag.posFrom + i, affinity: "forward", hitDynamicField: false };
        }
        accX += gw;
        i += step;
      }
      return { pos: frag.posTo, affinity: "backward", hitDynamicField: false };
    }
  }

  const firstFrag = bestLine.fragments[0]!;
  if (pageLocalX < firstFrag.x) {
    return { pos: firstFrag.posFrom, affinity: "forward", hitDynamicField: false };
  }

  const lastFrag = bestLine.fragments[bestLine.fragments.length - 1]!;
  return { pos: lastFrag.posTo, affinity: "backward", hitDynamicField: false };
}
