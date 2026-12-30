import {
  type ElementKind,
  findMarkByType,
  getMarkAttrs,
  hasMarkType,
  isDynamicLayoutFeedbackKind,
  isZeroWidthMarkerKind,
  type MarkSet,
  type ParagraphNode,
} from "../l0-model/index.ts";

export interface ResolvedFontStyle {
  readonly fontFamily: string;
  readonly fontSizePx: number;
  readonly fontWeight: 400 | 700;
  readonly fontStyle: "normal" | "italic";
  readonly underline?: boolean;
  readonly color?: string;
  readonly backgroundColor?: string;
}

export interface TextMeasurer {
  readonly measurerId: string;
  measureWidth(text: string, style: ResolvedFontStyle): number;
  /** Cumulative advance widths for text.slice(0, k) for k in 0..text.length (length === text.length + 1). */
  measurePrefixes(text: string, style: ResolvedFontStyle): readonly number[];
}

export const DEFAULT_EDITOR_FONT_FAMILY =
  'system-ui, -apple-system, "PingFang SC", "Noto Sans CJK SC", sans-serif';

export function resolveFragmentFontSpec(
  marks: MarkSet,
  outlineLevel?: number,
  fontFamily: string = DEFAULT_EDITOR_FONT_FAMILY,
): ResolvedFontStyle {
  const fontSizeMark = findMarkByType(marks, "font_size");
  const fontSizeAttr = fontSizeMark ? getMarkAttrs(fontSizeMark)?.sizePx : undefined;
  const fontSizePx =
    outlineLevel === 1
      ? 22
      : outlineLevel === 2
        ? 18
        : typeof fontSizeAttr === "number" && Number.isFinite(fontSizeAttr) && fontSizeAttr > 0
          ? fontSizeAttr
          : 14;
  const fontFamilyMark = findMarkByType(marks, "font_family");
  const fontFamilyAttr = fontFamilyMark ? getMarkAttrs(fontFamilyMark)?.family : undefined;
  const resolvedFamily =
    typeof fontFamilyAttr === "string" && fontFamilyAttr.length > 0 ? fontFamilyAttr : fontFamily;
  const fontWeight: 400 | 700 =
    outlineLevel === 1 || outlineLevel === 2 || hasMarkType(marks, "bold") ? 700 : 400;
  const fontStyle: "normal" | "italic" = hasMarkType(marks, "italic") ? "italic" : "normal";
  const hasLink = hasMarkType(marks, "link");
  const underline = hasMarkType(marks, "underline") || hasLink;
  const colorMark = findMarkByType(marks, "text_color");
  const colorAttr = colorMark ? getMarkAttrs(colorMark)?.color : undefined;
  const resolvedColor =
    typeof colorAttr === "string" && colorAttr.length > 0
      ? colorAttr
      : hasLink
        ? "#1d4ed8"
        : undefined;
  const highlightMark = findMarkByType(marks, "highlight");
  const highlightAttr = highlightMark ? getMarkAttrs(highlightMark)?.color : undefined;
  const resolvedBg =
    typeof highlightAttr === "string" && highlightAttr.length > 0 ? highlightAttr : undefined;
  return {
    fontFamily: resolvedFamily,
    fontSizePx,
    fontWeight,
    fontStyle,
    ...(underline ? { underline: true } : {}),
    ...(resolvedColor !== undefined ? { color: resolvedColor } : {}),
    ...(resolvedBg !== undefined ? { backgroundColor: resolvedBg } : {}),
  };
}

export function resolveLineHeightForOutlineLevel(outlineLevel?: number): number {
  if (outlineLevel === 1) return 32;
  if (outlineLevel === 2) return 28;
  return DEFAULT_LINE_HEIGHT;
}

export function toCssFontString(style: ResolvedFontStyle): string {
  return `${style.fontStyle} ${style.fontWeight} ${style.fontSizePx}px ${style.fontFamily}`;
}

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
  readonly outlineLevel?: number;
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
  readonly outlineLevel?: number;
  readonly align?: "left" | "center" | "right";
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
  const bold = hasMarkType(marks, "bold");
  let w = 0;
  for (let i = 0; i < str.length; i += 1) {
    const cp = str.codePointAt(i)!;
    if (cp > 0xffff) i += 1;
    w += charAdvanceWidth(cp, bold);
  }
  return Math.ceil(w);
}

/**
 * Deterministic cross-platform fallback `TextMeasurer`.
 * Preserves exact baseline `charAdvanceWidth` (`15` for `cp > 0x2e7f`, `8.5` otherwise, `* 1.06` bold, `Math.ceil`)
 * at body size (`14px`) and scales proportionally for heading sizes (`22px` / `18px`).
 */
export const DETERMINISTIC_TEXT_MEASURER: TextMeasurer = Object.freeze({
  measurerId: "deterministic-v1",
  measureWidth(text: string, style: ResolvedFontStyle): number {
    const bold = style.fontWeight >= 700;
    const scale = style.fontSizePx === 14 ? 1 : style.fontSizePx / 14;
    let w = 0;
    for (let i = 0; i < text.length; i += 1) {
      const cp = text.codePointAt(i)!;
      if (cp > 0xffff) i += 1;
      w += charAdvanceWidth(cp, bold) * scale;
    }
    return Math.ceil(w);
  },
  measurePrefixes(text: string, style: ResolvedFontStyle): readonly number[] {
    const bold = style.fontWeight >= 700;
    const scale = style.fontSizePx === 14 ? 1 : style.fontSizePx / 14;
    const prefixes = new Array<number>(text.length + 1);
    prefixes[0] = 0;
    let acc = 0;
    let i = 0;
    while (i < text.length) {
      const cp = text.codePointAt(i)!;
      const step = cp > 0xffff ? 2 : 1;
      const prevAcc = acc;
      acc += charAdvanceWidth(cp, bold) * scale;
      if (step === 2) {
        prefixes[i + 1] = prevAcc;
        prefixes[i + 2] = acc;
      } else {
        prefixes[i + 1] = acc;
      }
      i += step;
    }
    return prefixes;
  },
});

export function clampUtf16OffsetToCodePointBoundary(text: string, rawOffset: number): number {
  const clamped = Math.max(0, Math.min(text.length, Math.floor(rawOffset)));
  if (clamped > 0 && clamped < text.length) {
    const cur = text.charCodeAt(clamped);
    const prev = text.charCodeAt(clamped - 1);
    if (cur >= 0xdc00 && cur <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff) {
      return clamped - 1;
    }
  }
  return clamped;
}

export function collectCodePointBoundaries(text: string): readonly number[] {
  const boundaries: number[] = [0];
  let i = 0;
  while (i < text.length) {
    const cp = text.codePointAt(i)!;
    i += cp > 0xffff ? 2 : 1;
    boundaries.push(i);
  }
  return boundaries;
}

export interface MeasurableTextFragment {
  readonly text: string;
  readonly marks: MarkSet;
  readonly posFrom: number;
  readonly posTo: number;
  readonly x: number;
  readonly width: number;
  readonly bidiLevel?: number;
  readonly outlineLevel?: number;
}

/**
 * Computes the visual X coordinate for a UTF-16 offset within a text fragment using
 * `measurer.measurePrefixes` (mirrored for odd RTL embedding levels and clamping mid-surrogates).
 */
export function measureFragmentOffsetX(
  frag: MeasurableTextFragment,
  rawUtf16Offset: number,
  measurer: TextMeasurer = DETERMINISTIC_TEXT_MEASURER,
): number {
  const isRtl = (frag.bidiLevel ?? 0) % 2 === 1;
  const offset = clampUtf16OffsetToCodePointBoundary(frag.text, rawUtf16Offset);
  if (offset <= 0) return isRtl ? frag.x + frag.width : frag.x;
  if (offset >= frag.text.length) return isRtl ? frag.x : frag.x + frag.width;

  const style = resolveFragmentFontSpec(frag.marks, frag.outlineLevel);
  const prefixes = measurer.measurePrefixes(frag.text, style);
  const rawTotal = prefixes[frag.text.length] ?? 0;
  const rawPrefix = prefixes[offset] ?? 0;

  let dx: number;
  if (rawTotal <= 0) {
    dx = (frag.width * offset) / frag.text.length;
  } else if (
    measurer === DETERMINISTIC_TEXT_MEASURER &&
    Math.abs(Math.ceil(rawTotal) - frag.width) <= 1
  ) {
    dx = Math.min(frag.width, Math.ceil(rawPrefix));
  } else if (rawTotal !== frag.width) {
    dx = (rawPrefix / rawTotal) * frag.width;
  } else {
    dx = rawPrefix;
  }

  return isRtl ? frag.x + frag.width - dx : frag.x + dx;
}

/**
 * Binary-searches valid UTF-16 code-point boundaries using `measurer.measurePrefixes` midpoints
 * `(p_a + p_b) / 2` (mirrored from `frag.x + frag.width` when `(frag.bidiLevel ?? 0) % 2 === 1`).
 */
export function hitTestTextFragment(
  frag: MeasurableTextFragment,
  clickX: number,
  measurer: TextMeasurer = DETERMINISTIC_TEXT_MEASURER,
): { readonly pos: number; readonly affinity: "backward" | "forward" } {
  const boundaries = collectCodePointBoundaries(frag.text);
  const numClusters = boundaries.length - 1;
  if (numClusters <= 0) {
    return { pos: frag.posFrom, affinity: "forward" };
  }

  const isRtl = (frag.bidiLevel ?? 0) % 2 === 1;
  const style = resolveFragmentFontSpec(frag.marks, frag.outlineLevel);
  const prefixes = measurer.measurePrefixes(frag.text, style);
  const rawTotal = prefixes[frag.text.length] ?? 0;
  const scale = rawTotal > 0 ? frag.width / rawTotal : 1;
  const localX = isRtl ? frag.x + frag.width - clickX : clickX - frag.x;

  const scaledPrefix = (boundaryIdx: number): number => {
    const utf16Off = boundaries[boundaryIdx]!;
    return (prefixes[utf16Off] ?? 0) * scale;
  };

  let lo = 0;
  let hi = numClusters - 1;
  let chosenBoundary = numClusters;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const midX = (scaledPrefix(mid) + scaledPrefix(mid + 1)) / 2;
    if (localX <= midX) {
      chosenBoundary = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  if (chosenBoundary >= numClusters) {
    return { pos: frag.posTo, affinity: "backward" };
  }
  return { pos: frag.posFrom + boundaries[chosenBoundary]!, affinity: "forward" };
}

export interface BreakParagraphOptions {
  readonly lineHeight?: number;
  readonly skipRel?: number;
  readonly measurer?: TextMeasurer;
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
  const outlineLevel = para.attrs.outlineLevel;
  const lineHeight = options?.lineHeight ?? resolveLineHeightForOutlineLevel(outlineLevel);
  const skipRel = options?.skipRel ?? 0;
  const measurer = options?.measurer ?? DETERMINISTIC_TEXT_MEASURER;
  const hasCustomFontSize = para.children.some(
    (c) => findMarkByType(c.marks, "font_size") !== undefined,
  );
  const isDefaultBodyDeterministic =
    measurer === DETERMINISTIC_TEXT_MEASURER &&
    outlineLevel !== 1 &&
    outlineLevel !== 2 &&
    !hasCustomFontSize;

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
      const style = resolveFragmentFontSpec(child.marks, outlineLevel);
      const atomWidth = Math.max(18, measurer.measureWidth(label, style) + 8);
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

    if (isDefaultBodyDeterministic) {
      let segStart = startInChild;
      let segWidth = 0;
      let i = startInChild;

      while (i < text.length) {
        const cp = text.codePointAt(i)!;
        const step = cp > 0xffff ? 2 : 1;
        const cw = charAdvanceWidth(cp, hasMarkType(child.marks, "bold"));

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
    } else {
      const style = resolveFragmentFontSpec(child.marks, outlineLevel);
      let segStart = startInChild;

      while (segStart < text.length) {
        const remaining = text.slice(segStart);
        const prefixes = measurer.measurePrefixes(remaining, style);
        const boundaries = collectCodePointBoundaries(remaining);
        let fitEndRel = 0;
        let overflowed = false;

        for (let bi = 1; bi < boundaries.length; bi += 1) {
          const candRelEnd = boundaries[bi]!;
          const candWidth = prefixes[candRelEnd] ?? 0;
          if (lineX + candWidth > maxWidth && (currentFrags.length > 0 || fitEndRel > 0)) {
            overflowed = true;
            break;
          }
          fitEndRel = candRelEnd;
        }

        if (overflowed) {
          // Prefer wrapping at the last ASCII whitespace boundary so English words stay intact.
          if (fitEndRel > 0 && fitEndRel < remaining.length) {
            const nextCh = remaining[fitEndRel];
            if (nextCh !== " " && nextCh !== "\t") {
              let lastWsEnd = -1;
              for (let wi = fitEndRel - 1; wi >= 0; wi -= 1) {
                const ch = remaining[wi];
                if (ch === " " || ch === "\t") {
                  lastWsEnd = wi + 1;
                  break;
                }
              }
              if (lastWsEnd > 0) {
                fitEndRel = lastWsEnd;
              }
            }
          }
          if (fitEndRel > 0) {
            const sub = remaining.slice(0, fitEndRel);
            const w = measurer.measureWidth(sub, style);
            currentFrags.push({
              kind: "text",
              text: sub,
              marks: child.marks,
              relFrom: relCursor + segStart,
              relTo: relCursor + segStart + fitEndRel,
              width: w,
              isDynamicField: false,
            });
          }
          flushLine(relCursor + segStart + fitEndRel);
          segStart += fitEndRel;
        } else {
          const w = measurer.measureWidth(remaining, style);
          currentFrags.push({
            kind: "text",
            text: remaining,
            marks: child.marks,
            relFrom: relCursor + segStart,
            relTo: childEnd,
            width: w,
            isDynamicField: false,
          });
          lineX += w;
          segStart = text.length;
        }
      }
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
  readonly measurer?: TextMeasurer;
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
  const measurer = options?.measurer ?? DETERMINISTIC_TEXT_MEASURER;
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

      const hit = hitTestTextFragment(frag, pageLocalX, measurer);
      return { pos: hit.pos, affinity: hit.affinity, hitDynamicField: false };
    }
  }

  const firstFrag = bestLine.fragments[0]!;
  if (pageLocalX < firstFrag.x) {
    return { pos: firstFrag.posFrom, affinity: "forward", hitDynamicField: false };
  }

  const lastFrag = bestLine.fragments[bestLine.fragments.length - 1]!;
  return { pos: lastFrag.posTo, affinity: "backward", hitDynamicField: false };
}
