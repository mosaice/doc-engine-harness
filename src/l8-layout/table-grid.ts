import {
  type ElementKind,
  isDynamicLayoutFeedbackKind,
  isZeroWidthMarkerKind,
  type MarkSet,
  nodeSize,
  type ParagraphNode,
  type TableCellNode,
  type TableNode,
} from "../l0-model/index.ts";

/**
 * Structurally identical to `InlineFragmentBox` in `src/l8-layout/index.ts`.
 * Declared locally to avoid circular imports once `src/l8-layout/index.ts` imports this module.
 */
export interface TableInlineFragmentBox {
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
}

/**
 * Structurally identical to `LineBox` in `src/l8-layout/index.ts`.
 */
export interface TableLineBox {
  readonly blockId: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly posFrom: number;
  readonly posTo: number;
  readonly listMarkerText?: string;
  readonly isRepeatedTableHeader?: boolean;
  readonly fragments: readonly TableInlineFragmentBox[];
}

export interface ResolvedGridCell {
  readonly cell: TableCellNode;
  readonly cellOpenPos: number;
  readonly originRow: number;
  readonly endRowExclusive: number;
  readonly gridCol: number;
  readonly colSpan: number;
  readonly effectiveRowSpan: number;
  readonly xOffset: number;
  readonly width: number;
}

export interface ResolvedTableGrid {
  readonly table: TableNode;
  readonly tableOpenPos: number;
  readonly availableWidth: number;
  readonly numRows: number;
  readonly numCols: number;
  readonly colWidths: readonly number[];
  readonly cells: readonly ResolvedGridCell[];
  readonly occupancy: readonly (readonly (ResolvedGridCell | null)[])[];
  readonly headerRowCount: number;
  readonly rowOpenPositions: readonly number[];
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

export interface PaginateTableGridOptions {
  readonly tableBlockIndex: number;
  readonly xStart: number;
  readonly cursorY: number;
  readonly bodyBottom: number;
  readonly displayPageStr?: string;
  readonly totalPagesStr?: string;
  readonly incomingToken: TableGridBreakToken | null;
  readonly pageHasPriorContent?: boolean;
  readonly splitCellBorderClosure?: SplitCellBorderClosurePolicy;
}

export interface PaginateTableGridResult {
  readonly lines: readonly TableLineBox[];
  readonly cells: readonly RealizedTableCellBox[];
  readonly consumedHeight: number;
  readonly outgoingToken: TableGridBreakToken | null;
  readonly breakKeyFragment: string;
}

interface RawMeasuredFragment {
  readonly kind: ElementKind;
  readonly text: string;
  readonly marks: MarkSet;
  readonly relFrom: number;
  readonly relTo: number;
  readonly width: number;
  readonly isDynamicField: boolean;
}

interface RawMeasuredLine {
  readonly relFrom: number;
  readonly relTo: number;
  readonly height: number;
  readonly fragments: readonly RawMeasuredFragment[];
}

interface MeasuredLineTemplate {
  readonly blockId: string;
  readonly relX: number;
  readonly relY: number;
  readonly width: number;
  readonly height: number;
  readonly posFrom: number;
  readonly posTo: number;
  readonly fragments: readonly {
    readonly kind: ElementKind;
    readonly text: string;
    readonly marks: MarkSet;
    readonly posFrom: number;
    readonly posTo: number;
    readonly relX: number;
    readonly width: number;
    readonly height: number;
    readonly isDynamicField: boolean;
  }[];
}

/**
 * One vertical slice unit inside a measured cell.
 * For normal paragraphs this is a single wrapped line; for a nested table row
 * it holds all sibling cell lines at that vertical band.
 */
interface MeasuredCellBand {
  readonly height: number;
  /** Document token position watermark immediately after consuming this band. */
  readonly endDocPos: number;
  readonly lineTemplates: readonly MeasuredLineTemplate[];
}

interface MeasuredGridCell {
  readonly resolved: ResolvedGridCell;
  readonly bands: readonly MeasuredCellBand[];
  readonly totalContentHeight: number;
}

const DEFAULT_LINE_HEIGHT = 24;
const TABLE_ROW_PADDING_V = 8;
const CELL_PADDING_H = 6;
const MIN_COLUMN_WIDTH_TARGET = 24;

function normalizeSpan(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw) || raw < 1) {
    return 1;
  }
  return Math.floor(raw);
}

function isValidWidthPct(raw: number | undefined): raw is number {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 && raw <= 100;
}

function charAdvanceWidth(cp: number, bold: boolean): number {
  // Matches `src/l8-layout/index.ts` deterministic cross-platform metric model
  const base = cp > 0x2e7f ? 15 : 8.5;
  return bold ? base * 1.06 : base;
}

function measureStringWidth(str: string, marks: MarkSet): number {
  const bold = marks.includes("bold");
  let w = 0;
  for (let i = 0; i < str.length; i += 1) {
    const cp = str.codePointAt(i)!;
    if (cp > 0xffff) i += 1;
    w += charAdvanceWidth(cp, bold);
  }
  return Math.ceil(w);
}

function breakParagraphIntoLinesFrom(
  para: ParagraphNode,
  skipRel: number,
  maxWidth: number,
  displayPageStr: string,
  totalPagesStr: string,
): readonly RawMeasuredLine[] {
  if (para.children.length === 0) {
    return skipRel === 0
      ? [{ relFrom: 0, relTo: 0, height: DEFAULT_LINE_HEIGHT, fragments: [] }]
      : [];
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
      height: DEFAULT_LINE_HEIGHT,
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

  if (currentFrags.length > 0 || (lines.length === 0 && skipRel < relCursor)) {
    flushLine(relCursor);
  }

  return lines;
}

interface PreliminaryCell {
  readonly cell: TableCellNode;
  readonly cellOpenPos: number;
  readonly originRow: number;
  readonly endRowExclusive: number;
  readonly gridCol: number;
  readonly colSpan: number;
  readonly effectiveRowSpan: number;
}

function solveColumnWidths(
  numCols: number,
  availableWidth: number,
  prelimCells: readonly PreliminaryCell[],
): readonly number[] {
  if (numCols <= 0) return [];
  const minColWidth = Math.min(MIN_COLUMN_WIDTH_TARGET, availableWidth / numCols);

  const requestedPct: (number | null)[] = new Array<number | null>(numCols).fill(null);

  // Pass 1: single-column cells with valid widthPct
  for (const pc of prelimCells) {
    if (pc.colSpan === 1 && isValidWidthPct(pc.cell.attrs.widthPct)) {
      if (requestedPct[pc.gridCol] === null) {
        requestedPct[pc.gridCol] = pc.cell.attrs.widthPct;
      }
    }
  }

  // Pass 2: multi-column cells with valid widthPct distribute remaining pct across unset columns
  for (const pc of prelimCells) {
    if (pc.colSpan > 1 && isValidWidthPct(pc.cell.attrs.widthPct)) {
      let knownPct = 0;
      const unsetCols: number[] = [];
      for (let dc = 0; dc < pc.colSpan; dc += 1) {
        const colIdx = pc.gridCol + dc;
        const existing = requestedPct[colIdx];
        if (existing !== null && existing !== undefined) {
          knownPct += existing;
        } else {
          unsetCols.push(colIdx);
        }
      }
      if (unsetCols.length > 0) {
        const remainingPct = pc.cell.attrs.widthPct - knownPct;
        if (remainingPct > 0) {
          const share = remainingPct / unsetCols.length;
          for (const colIdx of unsetCols) {
            requestedPct[colIdx] = share;
          }
        }
      }
    }
  }

  const specifiedCols: number[] = [];
  const unsetCols: number[] = [];
  for (let c = 0; c < numCols; c += 1) {
    if (requestedPct[c] !== null) {
      specifiedCols.push(c);
    } else {
      unsetCols.push(c);
    }
  }

  const widths = new Array<number>(numCols).fill(0);

  if (specifiedCols.length === 0) {
    const equal = availableWidth / numCols;
    for (let c = 0; c < numCols; c += 1) {
      widths[c] = equal;
    }
  } else if (unsetCols.length === 0) {
    // All columns have requested percentages: scale proportionally respecting minColWidth floor
    const raw = specifiedCols.map((c) => (requestedPct[c]! / 100) * availableWidth);
    const totalRaw = raw.reduce((acc, v) => acc + v, 0);
    const scalablePool = Math.max(0, availableWidth - numCols * minColWidth);
    const rawExcess = raw.map((v) => Math.max(0, v - minColWidth));
    const totalExcess = rawExcess.reduce((acc, v) => acc + v, 0);

    for (let i = 0; i < specifiedCols.length; i += 1) {
      const c = specifiedCols[i]!;
      if (totalRaw > 0 && raw.every((v) => (v / totalRaw) * availableWidth >= minColWidth)) {
        widths[c] = (raw[i]! / totalRaw) * availableWidth;
      } else if (totalExcess > 0) {
        widths[c] = minColWidth + (rawExcess[i]! / totalExcess) * scalablePool;
      } else {
        widths[c] = availableWidth / numCols;
      }
    }
  } else {
    // Mix of specified and unspecified columns
    const reservedForUnset = unsetCols.length * minColWidth;
    const maxForSpecified = Math.max(
      specifiedCols.length * minColWidth,
      availableWidth - reservedForUnset,
    );
    const rawSpec = specifiedCols.map((c) =>
      Math.max(minColWidth, (requestedPct[c]! / 100) * availableWidth),
    );
    const sumRawSpec = rawSpec.reduce((acc, v) => acc + v, 0);

    if (sumRawSpec <= maxForSpecified) {
      for (let i = 0; i < specifiedCols.length; i += 1) {
        widths[specifiedCols[i]!] = rawSpec[i]!;
      }
    } else {
      const specFloorTotal = specifiedCols.length * minColWidth;
      const specPool = Math.max(0, maxForSpecified - specFloorTotal);
      const excess = rawSpec.map((v) => Math.max(0, v - minColWidth));
      const excessTotal = excess.reduce((acc, v) => acc + v, 0);
      for (let i = 0; i < specifiedCols.length; i += 1) {
        const c = specifiedCols[i]!;
        widths[c] =
          excessTotal > 0
            ? minColWidth + (excess[i]! / excessTotal) * specPool
            : minColWidth + specPool / specifiedCols.length;
      }
    }

    const usedBySpec = specifiedCols.reduce((acc, c) => acc + widths[c]!, 0);
    const remainingForUnset = Math.max(0, availableWidth - usedBySpec);
    const eachUnset = remainingForUnset / unsetCols.length;
    for (const c of unsetCols) {
      widths[c] = eachUnset;
    }
  }

  // Eliminate tiny floating-point sum drift on the final column
  if (numCols > 0) {
    let prefixSum = 0;
    for (let c = 0; c < numCols - 1; c += 1) {
      prefixSum += widths[c]!;
    }
    widths[numCols - 1] = Math.max(minColWidth, availableWidth - prefixSum);
  }

  return widths;
}

function computeHeaderRowCount(table: TableNode, cells: readonly ResolvedGridCell[]): number {
  const numRows = table.children.length;
  if (numRows <= 1) return 0;

  let h = 0;
  while (h < numRows && table.children[h]!.attrs.isHeader === true) {
    h += 1;
  }
  if (h === 0) return 0;

  // Extend header group if any header cell's rowSpan spans beyond current h
  let changed = true;
  while (changed) {
    changed = false;
    for (const c of cells) {
      if (c.originRow < h && c.endRowExclusive > h) {
        h = c.endRowExclusive;
        changed = true;
      }
    }
  }

  // Cap strictly below numRows so an all-header table still paginates body rows
  if (h >= numRows) {
    h = numRows - 1;
  }

  // Ensure no cell inside [0 .. h-1] crosses the header/body boundary h
  while (h > 0) {
    let crossesBoundary = false;
    for (const c of cells) {
      if (c.originRow < h && c.endRowExclusive > h) {
        crossesBoundary = true;
        break;
      }
    }
    if (!crossesBoundary) break;
    h -= 1;
  }

  return h;
}

/**
 * 2D Table Grid Occupancy & Column Solver (Track 2B).
 * Resolves `colSpan` / `rowSpan` into a conflict-free 2D occupancy grid,
 * clamps trailing `rowSpan` strictly to remaining table rows, solves column widths,
 * and computes the contiguous leading header row group.
 */
export function resolveTableGrid(
  table: TableNode,
  tableOpenPos: number,
  availableWidth: number,
): ResolvedTableGrid {
  const safeAvailableWidth =
    Number.isFinite(availableWidth) && availableWidth > 0 ? availableWidth : 400;
  const numRows = table.children.length;

  if (numRows === 0) {
    return {
      table,
      tableOpenPos,
      availableWidth: safeAvailableWidth,
      numRows: 0,
      numCols: 0,
      colWidths: [],
      cells: [],
      occupancy: [],
      headerRowCount: 0,
      rowOpenPositions: [],
    };
  }

  const rowOpenPositions: number[] = [];
  const rawOccupancy: (number | null)[][] = Array.from({ length: numRows }, () => []);
  const prelimCells: PreliminaryCell[] = [];

  let maxCols = 0;
  let rowOpenPos = tableOpenPos + 1;

  for (let r = 0; r < numRows; r += 1) {
    const row = table.children[r]!;
    rowOpenPositions.push(rowOpenPos);
    const rowOcc = rawOccupancy[r]!;

    let cellOpenPos = rowOpenPos + 1;
    let cursorCol = 0;

    for (const cell of row.children) {
      const colSpan = normalizeSpan(cell.attrs.colSpan);
      const rawRowSpan = normalizeSpan(cell.attrs.rowSpan);
      const effectiveRowSpan = Math.min(rawRowSpan, numRows - r);
      const endRowExclusive = r + effectiveRowSpan;

      // Find the next conflict-free column slot where all [cursorCol .. cursorCol + colSpan) are free
      while (true) {
        let slotFree = true;
        for (let dc = 0; dc < colSpan; dc += 1) {
          if (rowOcc[cursorCol + dc] !== undefined && rowOcc[cursorCol + dc] !== null) {
            slotFree = false;
            break;
          }
        }
        if (slotFree) break;
        cursorCol += 1;
      }

      const cellIdx = prelimCells.length;
      prelimCells.push({
        cell,
        cellOpenPos,
        originRow: r,
        endRowExclusive,
        gridCol: cursorCol,
        colSpan,
        effectiveRowSpan,
      });

      for (let dr = 0; dr < effectiveRowSpan; dr += 1) {
        const targetRowOcc = rawOccupancy[r + dr]!;
        for (let dc = 0; dc < colSpan; dc += 1) {
          targetRowOcc[cursorCol + dc] = cellIdx;
        }
      }

      if (cursorCol + colSpan > maxCols) {
        maxCols = cursorCol + colSpan;
      }

      cursorCol += colSpan;
      cellOpenPos += nodeSize(cell);
    }

    rowOpenPos += nodeSize(row);
  }

  const numCols = Math.max(1, maxCols);
  const colWidths = solveColumnWidths(numCols, safeAvailableWidth, prelimCells);

  const colXOffsets: number[] = new Array<number>(numCols).fill(0);
  let accX = 0;
  for (let c = 0; c < numCols; c += 1) {
    colXOffsets[c] = accX;
    accX += colWidths[c]!;
  }

  const resolvedCells: ResolvedGridCell[] = prelimCells.map((pc) => {
    let width = 0;
    for (let dc = 0; dc < pc.colSpan; dc += 1) {
      width += colWidths[pc.gridCol + dc]!;
    }
    return {
      cell: pc.cell,
      cellOpenPos: pc.cellOpenPos,
      originRow: pc.originRow,
      endRowExclusive: pc.endRowExclusive,
      gridCol: pc.gridCol,
      colSpan: pc.colSpan,
      effectiveRowSpan: pc.effectiveRowSpan,
      xOffset: colXOffsets[pc.gridCol]!,
      width,
    };
  });

  const occupancy: (ResolvedGridCell | null)[][] = rawOccupancy.map((rowArr) => {
    const dense = new Array<ResolvedGridCell | null>(numCols).fill(null);
    for (let c = 0; c < numCols; c += 1) {
      const idx = rowArr[c];
      if (idx !== undefined && idx !== null) {
        dense[c] = resolvedCells[idx]!;
      }
    }
    return dense;
  });

  const headerRowCount = computeHeaderRowCount(table, resolvedCells);

  return {
    table,
    tableOpenPos,
    availableWidth: safeAvailableWidth,
    numRows,
    numCols,
    colWidths,
    cells: resolvedCells,
    occupancy,
    headerRowCount,
    rowOpenPositions,
  };
}

function measureCellBands(
  resolvedCell: ResolvedGridCell,
  tableId: string,
  displayPageStr: string,
  totalPagesStr: string,
  consumedTokenWatermark = 0,
): MeasuredGridCell {
  const bands: MeasuredCellBand[] = [];
  let blockOpenCursor = resolvedCell.cellOpenPos + 1;
  const contentMaxWidth = Math.max(40, resolvedCell.width - CELL_PADDING_H * 2);

  for (const block of resolvedCell.cell.children) {
    const blockEnd = blockOpenCursor + nodeSize(block);
    if (consumedTokenWatermark >= blockEnd) {
      blockOpenCursor = blockEnd;
      continue;
    }

    if (block.kind === "paragraph") {
      const innerContentStart = blockOpenCursor + 1;
      const skipRel = Math.max(0, consumedTokenWatermark - innerContentStart);
      const rawLines = breakParagraphIntoLinesFrom(
        block,
        skipRel,
        contentMaxWidth,
        displayPageStr,
        totalPagesStr,
      );
      for (let li = 0; li < rawLines.length; li += 1) {
        const rl = rawLines[li]!;
        let fx = CELL_PADDING_H;
        const frags = rl.fragments.map((rf) => {
          const f = {
            kind: rf.kind,
            text: rf.text,
            marks: rf.marks,
            posFrom: innerContentStart + rf.relFrom,
            posTo: innerContentStart + rf.relTo,
            relX: fx,
            width: rf.width,
            height: rl.height,
            isDynamicField: rf.isDynamicField,
          };
          fx += rf.width;
          return f;
        });
        const endDocPos = li === rawLines.length - 1 ? blockEnd : innerContentStart + rl.relTo;
        bands.push({
          height: rl.height,
          endDocPos,
          lineTemplates: [
            {
              blockId: tableId,
              relX: 0,
              relY: 0,
              width: resolvedCell.width,
              height: rl.height,
              posFrom: innerContentStart + rl.relFrom,
              posTo: innerContentStart + rl.relTo,
              fragments: frags,
            },
          ],
        });
      }
    } else {
      // Recursive nested table inside table_cell
      const nestedWidth = Math.max(40, resolvedCell.width - 8);
      const nestedGrid = resolveTableGrid(block, blockOpenCursor, nestedWidth);
      const nestedMeasured = measureAllGridCells(nestedGrid, displayPageStr, totalPagesStr);
      const nestedRowHeights = solveRowHeights(nestedGrid.numRows, nestedMeasured);

      // Compute cumulative Y for each nested row
      const nestedRowY: number[] = [];
      let ny = 0;
      for (let r = 0; r < nestedGrid.numRows; r += 1) {
        nestedRowY.push(ny);
        ny += nestedRowHeights[r]!;
      }

      const nestedTemplates: MeasuredLineTemplate[] = [];
      for (const nm of nestedMeasured) {
        let lineY = nestedRowY[nm.resolved.originRow]! + TABLE_ROW_PADDING_V / 2;
        for (const nb of nm.bands) {
          for (const tmpl of nb.lineTemplates) {
            nestedTemplates.push({
              blockId: tmpl.blockId,
              relX: 4 + nm.resolved.xOffset + tmpl.relX,
              relY: lineY + tmpl.relY,
              width: tmpl.width,
              height: tmpl.height,
              posFrom: tmpl.posFrom,
              posTo: tmpl.posTo,
              fragments: tmpl.fragments,
            });
          }
          lineY += nb.height;
        }
      }

      bands.push({
        height: Math.max(DEFAULT_LINE_HEIGHT, ny),
        endDocPos: blockEnd,
        lineTemplates: nestedTemplates,
      });
    }

    blockOpenCursor = blockEnd;
  }

  if (bands.length === 0 && consumedTokenWatermark === 0) {
    bands.push({
      height: DEFAULT_LINE_HEIGHT,
      endDocPos: resolvedCell.cellOpenPos + nodeSize(resolvedCell.cell),
      lineTemplates: [
        {
          blockId: tableId,
          relX: 0,
          relY: 0,
          width: resolvedCell.width,
          height: DEFAULT_LINE_HEIGHT,
          posFrom: resolvedCell.cellOpenPos + 1,
          posTo: resolvedCell.cellOpenPos + 1,
          fragments: [],
        },
      ],
    });
  }

  let totalContentHeight = 0;
  for (const b of bands) {
    totalContentHeight += b.height;
  }

  return {
    resolved: resolvedCell,
    bands,
    totalContentHeight,
  };
}

function measureAllGridCells(
  grid: ResolvedTableGrid,
  displayPageStr: string,
  totalPagesStr: string,
  tokenWatermarks: Readonly<Record<string, number>> = {},
): readonly MeasuredGridCell[] {
  return grid.cells.map((c) =>
    measureCellBands(
      c,
      grid.table.id,
      displayPageStr,
      totalPagesStr,
      tokenWatermarks[c.cell.id] ?? 0,
    ),
  );
}

function solveRowHeights(
  numRows: number,
  measuredCells: readonly MeasuredGridCell[],
  startRow = 0,
): readonly number[] {
  const heights = new Array<number>(numRows).fill(DEFAULT_LINE_HEIGHT + TABLE_ROW_PADDING_V);

  const remainingHeightOf = (mc: MeasuredGridCell): number => {
    if (mc.bands.length === 0) {
      return DEFAULT_LINE_HEIGHT + TABLE_ROW_PADDING_V;
    }
    return Math.max(DEFAULT_LINE_HEIGHT, mc.totalContentHeight) + TABLE_ROW_PADDING_V;
  };

  // Pass 1: cells whose remaining span covers exactly 1 row
  for (const mc of measuredCells) {
    if (mc.resolved.endRowExclusive <= startRow) continue;
    const effStart = Math.max(mc.resolved.originRow, startRow);
    const effSpan = mc.resolved.endRowExclusive - effStart;
    if (effSpan === 1) {
      const need = remainingHeightOf(mc);
      if (need > heights[effStart]!) {
        heights[effStart] = need;
      }
    }
  }

  // Pass 2: cells whose remaining span covers >= 2 rows (sorted by span length ascending)
  const multiRowCells = measuredCells
    .filter((mc) => {
      if (mc.resolved.endRowExclusive <= startRow) return false;
      const effStart = Math.max(mc.resolved.originRow, startRow);
      return mc.resolved.endRowExclusive - effStart > 1;
    })
    .sort((a, b) => {
      const spanA = a.resolved.endRowExclusive - Math.max(a.resolved.originRow, startRow);
      const spanB = b.resolved.endRowExclusive - Math.max(b.resolved.originRow, startRow);
      return spanA - spanB;
    });

  for (const mc of multiRowCells) {
    const effStart = Math.max(mc.resolved.originRow, startRow);
    const effEnd = mc.resolved.endRowExclusive;
    let spannedSum = 0;
    for (let r = effStart; r < effEnd; r += 1) {
      spannedSum += heights[r]!;
    }
    const need = remainingHeightOf(mc);
    if (need > spannedSum) {
      heights[effEnd - 1] = heights[effEnd - 1]! + (need - spannedSum);
    }
  }

  return heights;
}

function materializeCellSliceLines(
  mc: MeasuredGridCell,
  bandStart: number,
  bandEnd: number,
  cellX: number,
  cellY: number,
  isRepeatedHeader: boolean,
  outLines: TableLineBox[],
): void {
  let yCursor = cellY + TABLE_ROW_PADDING_V / 2;
  for (let b = bandStart; b < bandEnd; b += 1) {
    const band = mc.bands[b]!;
    for (const tmpl of band.lineTemplates) {
      const lineX = cellX + tmpl.relX;
      const lineY = yCursor + tmpl.relY;
      const frags: TableInlineFragmentBox[] = tmpl.fragments.map((rf) => ({
        kind: rf.kind,
        text: rf.text,
        marks: rf.marks,
        posFrom: rf.posFrom,
        posTo: rf.posTo,
        x: lineX + rf.relX,
        y: lineY,
        width: rf.width,
        height: rf.height,
        isDynamicField: rf.isDynamicField,
      }));
      outLines.push({
        blockId: tmpl.blockId,
        x: lineX,
        y: lineY,
        width: tmpl.width,
        height: tmpl.height,
        posFrom: tmpl.posFrom,
        posTo: tmpl.posTo,
        ...(isRepeatedHeader ? { isRepeatedTableHeader: true } : {}),
        fragments: frags,
      });
    }
    yCursor += band.height;
  }
}

function buildBorders(
  isContinuationFromPrevPage: boolean,
  continuesOnNextPage: boolean,
  policy: SplitCellBorderClosurePolicy,
): TableCellBorderState {
  const closeAtBreak = policy === "close_at_page_break";
  return {
    topClosed: isContinuationFromPrevPage ? closeAtBreak : true,
    bottomClosed: continuesOnNextPage ? closeAtBreak : true,
    leftClosed: true,
    rightClosed: true,
  };
}

/**
 * Deterministic serializer for `TableGridBreakToken` used by L8 `incomingBreakKey`
 * so `PageBox ===` suffix caching remains 100% sound across row & mid-row splits.
 */
export function serializeTableGridBreakKey(token: TableGridBreakToken | null): string {
  if (!token) return "done";
  const lineEntries = Object.entries(token.cellLineOffsets)
    .filter(([, offset]) => offset > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const tokenEntries = Object.entries(token.cellTokenOffsets)
    .filter(([, offset]) => offset > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const linesPart = lineEntries.map(([id, off]) => `${id}=${off}`).join(",");
  const tokensPart = tokenEntries.map(([id, off]) => `${id}=${off}`).join(",");
  return `tbl:${token.tableId}@b${token.tableBlockIndex}:r${token.nextGridRow}:o[${linesPart}]:t[${tokensPart}]`;
}

/**
 * Cross-Page `rowSpan / colSpan` Table Paginator (Track 2B).
 * Paginates one page slice `[cursorY .. bodyBottom]` of a `ResolvedTableGrid`,
 * handling repeated multi-row merged headers, cross-page splits through active
 * `rowSpan` cells, and mid-row line-granularity splits for oversized tall cells.
 */
export function paginateTableGrid(
  grid: ResolvedTableGrid,
  options: PaginateTableGridOptions,
): PaginateTableGridResult {
  if (grid.numRows === 0) {
    return {
      lines: [],
      cells: [],
      consumedHeight: 0,
      outgoingToken: null,
      breakKeyFragment: serializeTableGridBreakKey(null),
    };
  }

  const displayPageStr = options.displayPageStr ?? "1";
  const totalPagesStr = options.totalPagesStr ?? "1";
  const borderPolicy: SplitCellBorderClosurePolicy =
    options.splitCellBorderClosure ?? "close_at_page_break";
  const incomingToken = options.incomingToken;
  const startRow = incomingToken ? incomingToken.nextGridRow : 0;

  if (startRow >= grid.numRows) {
    return {
      lines: [],
      cells: [],
      consumedHeight: 0,
      outgoingToken: null,
      breakKeyFragment: serializeTableGridBreakKey(null),
    };
  }

  const incomingLineOffsets: Readonly<Record<string, number>> = incomingToken
    ? incomingToken.cellLineOffsets
    : {};
  const incomingTokenOffsets: Readonly<Record<string, number>> = incomingToken
    ? incomingToken.cellTokenOffsets
    : {};

  const remMeasuredCells = measureAllGridCells(
    grid,
    displayPageStr,
    totalPagesStr,
    incomingTokenOffsets,
  );
  const remRowHeights = solveRowHeights(grid.numRows, remMeasuredCells, startRow);

  const pageLines: TableLineBox[] = [];
  const realizedCells: RealizedTableCellBox[] = [];
  let localY = options.cursorY;

  // 1. Continuation page repeated header group (skipped if header >= page budget to guarantee forward progress)
  if (incomingToken !== null && grid.headerRowCount > 0 && startRow >= grid.headerRowCount) {
    const headerMeasuredCells = measureAllGridCells(grid, displayPageStr, totalPagesStr);
    const fullRowHeights = solveRowHeights(grid.numRows, headerMeasuredCells);
    let headerHeight = 0;
    for (let r = 0; r < grid.headerRowCount; r += 1) {
      headerHeight += fullRowHeights[r]!;
    }
    const minBodyBudget = DEFAULT_LINE_HEIGHT + TABLE_ROW_PADDING_V;
    if (localY + headerHeight + minBodyBudget <= options.bodyBottom) {
      const headerRowTopY: number[] = [];
      let hy = localY;
      for (let r = 0; r < grid.headerRowCount; r += 1) {
        headerRowTopY.push(hy);
        hy += fullRowHeights[r]!;
      }

      for (const mc of headerMeasuredCells) {
        if (mc.resolved.originRow >= grid.headerRowCount) continue;
        const cStart = mc.resolved.originRow;
        const cEnd = Math.min(mc.resolved.endRowExclusive, grid.headerRowCount);
        const cellX = options.xStart + mc.resolved.xOffset;
        const cellY = headerRowTopY[cStart]!;
        const cellH = headerRowTopY[cEnd - 1]! + fullRowHeights[cEnd - 1]! - cellY;

        materializeCellSliceLines(mc, 0, mc.bands.length, cellX, cellY, true, pageLines);
        realizedCells.push({
          cellId: mc.resolved.cell.id,
          cellOpenPos: mc.resolved.cellOpenPos,
          originRow: mc.resolved.originRow,
          endRowExclusive: mc.resolved.endRowExclusive,
          sliceStartRow: cStart,
          sliceEndRowExclusive: cEnd,
          gridCol: mc.resolved.gridCol,
          colSpan: mc.resolved.colSpan,
          effectiveRowSpan: mc.resolved.effectiveRowSpan,
          x: cellX,
          y: cellY,
          width: mc.resolved.width,
          height: cellH,
          isRepeatedTableHeader: true,
          isContinuationFromPrevPage: false,
          continuesOnNextPage: false,
          consumedLineStart: 0,
          consumedLineEnd: mc.bands.length,
          totalMeasuredLines: mc.bands.length,
          borders: {
            topClosed: true,
            bottomClosed: true,
            leftClosed: true,
            rightClosed: true,
          },
        });
      }

      localY += headerHeight;
    }
  }

  const remainingBudget = options.bodyBottom - localY;

  // 2. Pack as many whole grid rows as fit in `remainingBudget`
  let endRow = startRow;
  let usedBodyHeight = 0;
  while (endRow < grid.numRows && usedBodyHeight + remRowHeights[endRow]! <= remainingBudget) {
    usedBodyHeight += remRowHeights[endRow]!;
    endRow += 1;
  }

  // D-2: Never emit an orphaned table header group alone at the bottom of a page that already has
  // prior content when zero body rows fit below the header. Push the entire table to the next page.
  if (
    startRow === 0 &&
    grid.headerRowCount > 0 &&
    options.pageHasPriorContent &&
    localY === options.cursorY &&
    endRow <= grid.headerRowCount
  ) {
    const deferToken: TableGridBreakToken = {
      tableBlockIndex: options.tableBlockIndex,
      tableId: grid.table.id,
      tableOpenPos: grid.tableOpenPos,
      nextGridRow: 0,
      cellLineOffsets: {},
      cellTokenOffsets: {},
    };
    return {
      lines: [],
      cells: [],
      consumedHeight: 0,
      outgoingToken: deferToken,
      breakKeyFragment: serializeTableGridBreakKey(deferToken),
    };
  }

  // Case A: At least one whole grid row fits on this page
  if (endRow > startRow) {
    const rowTopY = new Map<number, number>();
    let ry = localY;
    for (let r = startRow; r < endRow; r += 1) {
      rowTopY.set(r, ry);
      ry += remRowHeights[r]!;
    }

    const nextCellLineOffsets: Record<string, number> = {};
    const nextCellTokenOffsets: Record<string, number> = {};

    for (const mc of remMeasuredCells) {
      if (mc.resolved.originRow >= endRow || mc.resolved.endRowExclusive <= startRow) {
        continue;
      }

      const sliceStartRow = Math.max(mc.resolved.originRow, startRow);
      const sliceEndRowExclusive = Math.min(mc.resolved.endRowExclusive, endRow);
      const cellX = options.xStart + mc.resolved.xOffset;
      const cellY = rowTopY.get(sliceStartRow)!;
      const lastRowTop = rowTopY.get(sliceEndRowExclusive - 1)!;
      const cellH = lastRowTop + remRowHeights[sliceEndRowExclusive - 1]! - cellY;

      const prevConsumedLines = incomingLineOffsets[mc.resolved.cell.id] ?? 0;
      const prevWatermark = incomingTokenOffsets[mc.resolved.cell.id] ?? 0;
      const continuesOnNextPage = mc.resolved.endRowExclusive > endRow;
      const isContinuationFromPrevPage =
        mc.resolved.originRow < startRow || prevConsumedLines > 0 || prevWatermark > 0;

      let consumeCount: number;
      if (!continuesOnNextPage) {
        // All remaining bands are guaranteed to fit because `remRowHeights` covers `remainingHeightOf(mc)`
        consumeCount = mc.bands.length;
      } else {
        // Consume as many remaining bands as fit inside this partial row-span slice
        const availContentH = Math.max(0, cellH - TABLE_ROW_PADDING_V);
        let accH = 0;
        let idx = 0;
        while (idx < mc.bands.length && accH + mc.bands[idx]!.height <= availContentH) {
          accH += mc.bands[idx]!.height;
          idx += 1;
        }
        consumeCount = idx;
      }

      const newLineOffset = prevConsumedLines + consumeCount;
      const newWatermark = consumeCount > 0 ? mc.bands[consumeCount - 1]!.endDocPos : prevWatermark;

      if (continuesOnNextPage) {
        if (newLineOffset > 0) {
          nextCellLineOffsets[mc.resolved.cell.id] = newLineOffset;
        }
        if (newWatermark > 0) {
          nextCellTokenOffsets[mc.resolved.cell.id] = newWatermark;
        }
      }

      materializeCellSliceLines(mc, 0, consumeCount, cellX, cellY, false, pageLines);
      realizedCells.push({
        cellId: mc.resolved.cell.id,
        cellOpenPos: mc.resolved.cellOpenPos,
        originRow: mc.resolved.originRow,
        endRowExclusive: mc.resolved.endRowExclusive,
        sliceStartRow,
        sliceEndRowExclusive,
        gridCol: mc.resolved.gridCol,
        colSpan: mc.resolved.colSpan,
        effectiveRowSpan: mc.resolved.effectiveRowSpan,
        x: cellX,
        y: cellY,
        width: mc.resolved.width,
        height: cellH,
        isRepeatedTableHeader: false,
        isContinuationFromPrevPage,
        continuesOnNextPage,
        consumedLineStart: prevConsumedLines,
        consumedLineEnd: newLineOffset,
        totalMeasuredLines: prevConsumedLines + mc.bands.length,
        borders: buildBorders(isContinuationFromPrevPage, continuesOnNextPage, borderPolicy),
      });
    }

    localY = ry;

    const outgoingToken: TableGridBreakToken | null =
      endRow < grid.numRows
        ? {
            tableBlockIndex: options.tableBlockIndex,
            tableId: grid.table.id,
            tableOpenPos: grid.tableOpenPos,
            nextGridRow: endRow,
            cellLineOffsets: nextCellLineOffsets,
            cellTokenOffsets: nextCellTokenOffsets,
          }
        : null;

    return {
      lines: pageLines,
      cells: realizedCells,
      consumedHeight: localY - options.cursorY,
      outgoingToken,
      breakKeyFragment: serializeTableGridBreakKey(outgoingToken),
    };
  }

  // Case B: Even the single row `startRow` does not fit in `remainingBudget`
  // If prior content exists on this page (and we haven't placed anything yet), defer to next page
  if (options.pageHasPriorContent && localY === options.cursorY) {
    const deferLineOffsets: Record<string, number> = {};
    for (const [k, v] of Object.entries(incomingLineOffsets)) {
      if (v > 0) deferLineOffsets[k] = v;
    }
    const deferTokenOffsets: Record<string, number> = {};
    for (const [k, v] of Object.entries(incomingTokenOffsets)) {
      if (v > 0) deferTokenOffsets[k] = v;
    }
    const deferToken: TableGridBreakToken = {
      tableBlockIndex: options.tableBlockIndex,
      tableId: grid.table.id,
      tableOpenPos: grid.tableOpenPos,
      nextGridRow: startRow,
      cellLineOffsets: deferLineOffsets,
      cellTokenOffsets: deferTokenOffsets,
    };
    return {
      lines: [],
      cells: [],
      consumedHeight: 0,
      outgoingToken: deferToken,
      breakKeyFragment: serializeTableGridBreakKey(deferToken),
    };
  }

  // Mid-row line-granularity split at `startRow` (guarantees strict forward progress on oversized cells)
  const activeCells = remMeasuredCells.filter(
    (mc) => mc.resolved.originRow <= startRow && startRow < mc.resolved.endRowExclusive,
  );
  const contentBudget = Math.max(DEFAULT_LINE_HEIGHT, remainingBudget - TABLE_ROW_PADDING_V);

  const plannedSlices: Array<{
    readonly mc: MeasuredGridCell;
    readonly prevConsumedLines: number;
    readonly prevWatermark: number;
    readonly consumeCount: number;
    readonly sliceContentH: number;
  }> = [];

  let maxSliceContentH = 0;
  let anyEndingCellIncomplete = false;

  for (const mc of activeCells) {
    const prevConsumedLines = incomingLineOffsets[mc.resolved.cell.id] ?? 0;
    const prevWatermark = incomingTokenOffsets[mc.resolved.cell.id] ?? 0;
    let accH = 0;
    let idx = 0;
    while (idx < mc.bands.length && accH + mc.bands[idx]!.height <= contentBudget) {
      accH += mc.bands[idx]!.height;
      idx += 1;
    }
    // Guarantee forward progress even if a single band exceeds `contentBudget`
    if (idx === 0 && mc.bands.length > 0) {
      accH += mc.bands[0]!.height;
      idx = 1;
    }
    if (accH > maxSliceContentH) {
      maxSliceContentH = accH;
    }
    if (mc.resolved.endRowExclusive === startRow + 1 && idx < mc.bands.length) {
      anyEndingCellIncomplete = true;
    }
    plannedSlices.push({
      mc,
      prevConsumedLines,
      prevWatermark,
      consumeCount: idx,
      sliceContentH: accH,
    });
  }

  const sliceHeight = Math.max(DEFAULT_LINE_HEIGHT, maxSliceContentH) + TABLE_ROW_PADDING_V;
  const nextCellLineOffsets: Record<string, number> = {};
  const nextCellTokenOffsets: Record<string, number> = {};

  for (const ps of plannedSlices) {
    const cellX = options.xStart + ps.mc.resolved.xOffset;
    const cellY = localY;
    const isContinuationFromPrevPage =
      ps.mc.resolved.originRow < startRow || ps.prevConsumedLines > 0 || ps.prevWatermark > 0;
    const continuesOnNextPage =
      anyEndingCellIncomplete || ps.mc.resolved.endRowExclusive > startRow + 1;

    const newLineOffset = ps.prevConsumedLines + ps.consumeCount;
    const newWatermark =
      ps.consumeCount > 0 ? ps.mc.bands[ps.consumeCount - 1]!.endDocPos : ps.prevWatermark;

    if (continuesOnNextPage) {
      if (newLineOffset > 0) {
        nextCellLineOffsets[ps.mc.resolved.cell.id] = newLineOffset;
      }
      if (newWatermark > 0) {
        nextCellTokenOffsets[ps.mc.resolved.cell.id] = newWatermark;
      }
    }

    materializeCellSliceLines(ps.mc, 0, ps.consumeCount, cellX, cellY, false, pageLines);
    realizedCells.push({
      cellId: ps.mc.resolved.cell.id,
      cellOpenPos: ps.mc.resolved.cellOpenPos,
      originRow: ps.mc.resolved.originRow,
      endRowExclusive: ps.mc.resolved.endRowExclusive,
      sliceStartRow: startRow,
      sliceEndRowExclusive: startRow + 1,
      gridCol: ps.mc.resolved.gridCol,
      colSpan: ps.mc.resolved.colSpan,
      effectiveRowSpan: ps.mc.resolved.effectiveRowSpan,
      x: cellX,
      y: cellY,
      width: ps.mc.resolved.width,
      height: sliceHeight,
      isRepeatedTableHeader: false,
      isContinuationFromPrevPage,
      continuesOnNextPage,
      consumedLineStart: ps.prevConsumedLines,
      consumedLineEnd: newLineOffset,
      totalMeasuredLines: ps.prevConsumedLines + ps.mc.bands.length,
      borders: buildBorders(isContinuationFromPrevPage, continuesOnNextPage, borderPolicy),
    });
  }

  localY += sliceHeight;

  const nextGridRow = anyEndingCellIncomplete ? startRow : startRow + 1;
  const outgoingToken: TableGridBreakToken | null =
    nextGridRow < grid.numRows
      ? {
          tableBlockIndex: options.tableBlockIndex,
          tableId: grid.table.id,
          tableOpenPos: grid.tableOpenPos,
          nextGridRow,
          cellLineOffsets: nextCellLineOffsets,
          cellTokenOffsets: nextCellTokenOffsets,
        }
      : null;

  return {
    lines: pageLines,
    cells: realizedCells,
    consumedHeight: localY - options.cursorY,
    outgoingToken,
    breakKeyFragment: serializeTableGridBreakKey(outgoingToken),
  };
}
