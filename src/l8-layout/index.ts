import {
  type BlockNode,
  contentSize,
  type DocumentNode,
  type ElementKind,
  isBodySectionBoundaryCarrier,
  isDynamicLayoutFeedbackKind,
  isZeroWidthMarkerKind,
  type MarkSet,
  nodeSize,
  type ParagraphNode,
  type SectionProps,
  type TableNode,
  type TableRowNode,
} from "../l0-model/index.ts";
import type { Mapping } from "../l5-step/index.ts";

export interface BreakToken {
  readonly blockIndex: number;
  readonly blockId: string;
  readonly blockOpenPos: number;
  /** Next line index inside a split paragraph, or next row index inside a split table. */
  readonly subIndex: number;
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
  readonly endBlockIndexExclusive: number;
  readonly lines: readonly LineBox[];
  readonly floats: readonly RealizedFloatingBox[];
  readonly collapsedCarriers: readonly CollapsedCarrierAnchor[];
}

export interface LayoutDiagnostics {
  readonly totalPages: number;
  readonly feedbackPasses: number;
  readonly oscillationClamped: boolean;
  readonly reusedPagesCount: number;
  readonly reflowedPagesCount: number;
  readonly reusedFloatingObstacles: number;
  readonly invalidatedFloatingObstacles: number;
  readonly paragraphCacheHits: number;
}

export interface LayoutSnapshot {
  readonly doc: DocumentNode;
  readonly pages: readonly PageBox[];
  readonly diagnostics: LayoutDiagnostics;
  /** Internal warm-start caches carried transparently on immutable snapshot for next incremental pass. */
  readonly _paragraphLineCache: ReadonlyMap<ParagraphNode, CachedParagraphLines>;
  readonly _floatingObstacles: readonly RealizedFloatingBox[];
}

interface CachedParagraphLines {
  readonly maxWidth: number;
  readonly displayPageStr: string;
  readonly totalPagesStr: string;
  readonly lines: readonly RawMeasuredLine[];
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

const DEFAULT_LINE_HEIGHT = 24;
const TABLE_ROW_PADDING_V = 8;
const MAX_LAYOUT_FEEDBACK_PASSES = 3;

function charAdvanceWidth(cp: number, bold: boolean): number {
  // Deterministic cross-platform metric model (CJK wide = 15px, ASCII = 8.5px) so headless & Canvas align 100%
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

function breakParagraphIntoLines(
  para: ParagraphNode,
  maxWidth: number,
  displayPageStr: string,
  totalPagesStr: string,
): readonly RawMeasuredLine[] {
  if (para.children.length === 0) {
    return [{ relFrom: 0, relTo: 0, height: DEFAULT_LINE_HEIGHT, fragments: [] }];
  }

  const lines: RawMeasuredLine[] = [];
  let currentFrags: RawMeasuredFragment[] = [];
  let lineX = 0;
  let lineStartRel = 0;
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
    if (isZeroWidthMarkerKind(child.kind)) {
      relCursor += 1;
      continue;
    }

    if (child.kind === "hard_break") {
      relCursor += 1;
      flushLine(relCursor);
      continue;
    }

    if (child.kind !== "text") {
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
        relTo: relCursor + 1,
        width: atomWidth,
        isDynamicField: isDynamicLayoutFeedbackKind(child.kind),
      });
      lineX += atomWidth;
      relCursor += 1;
      continue;
    }

    // Text run: wrap cleanly by grapheme/code-point against `maxWidth`
    const text = child.text;
    let segStart = 0;
    let segWidth = 0;
    let i = 0;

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
        relTo: relCursor + text.length,
        width: w,
        isDynamicField: false,
      });
      lineX += w;
    }

    relCursor += text.length;
  }

  if (currentFrags.length > 0 || lines.length === 0) {
    flushLine(relCursor);
  }

  return lines;
}

interface BlockSectionMeta {
  readonly block: BlockNode;
  readonly blockIndex: number;
  readonly openPos: number;
  readonly sectionIndex: number;
  readonly sectionProps: SectionProps;
  readonly endsSectionWithBreak: SectionProps | null;
  readonly listLabel?: string;
}

function buildBlockSectionSchedule(doc: DocumentNode): readonly BlockSectionMeta[] {
  // Pre-scan OOXML section boundaries: each paragraph carrying `attrs.sectionProps` closes a section;
  // trailing blocks belong to `doc.attrs.sectionProps`!
  const sectionPropsByEndBlock: Array<{ endIdx: number; props: SectionProps }> = [];
  for (let i = 0; i < doc.children.length; i += 1) {
    const b = doc.children[i]!;
    if (b.kind === "paragraph" && b.attrs.sectionProps) {
      sectionPropsByEndBlock.push({ endIdx: i, props: b.attrs.sectionProps });
    }
  }
  sectionPropsByEndBlock.push({
    endIdx: doc.children.length - 1,
    props: doc.attrs.sectionProps,
  });

  const out: BlockSectionMeta[] = [];
  let secPtr = 0;
  let openPos = 0;
  const listCounters = new Map<number, number>();

  for (let i = 0; i < doc.children.length; i += 1) {
    while (
      secPtr < sectionPropsByEndBlock.length - 1 &&
      i > sectionPropsByEndBlock[secPtr]!.endIdx
    ) {
      secPtr += 1;
    }
    const block = doc.children[i]!;
    const activeSec = sectionPropsByEndBlock[secPtr]!;

    // Domain 05 §2.2 Invariant: empty section carrier (`isBodySectionBoundaryCarrier`) NEVER increments list numbering!
    let listLabel: string | undefined;
    if (
      block.kind === "paragraph" &&
      block.attrs.listNumId &&
      block.attrs.listNumId > 0 &&
      !isBodySectionBoundaryCarrier(block) &&
      !block.attrs.isPageBreakOnly
    ) {
      const nextNum = (listCounters.get(block.attrs.listNumId) ?? 0) + 1;
      listCounters.set(block.attrs.listNumId, nextNum);
      listLabel = `${nextNum}.`;
    }

    const endsSectionWithBreak =
      block.kind === "paragraph" && block.attrs.sectionProps ? block.attrs.sectionProps : null;

    out.push({
      block,
      blockIndex: i,
      openPos,
      sectionIndex: secPtr,
      sectionProps: activeSec.props,
      endsSectionWithBreak,
      ...(listLabel !== undefined ? { listLabel } : {}),
    });

    openPos += nodeSize(block);
  }

  return out;
}

function sectionPropsSignature(sec: SectionProps): string {
  return `${sec.orientation}:${sec.pageWidth}x${sec.pageHeight}:${sec.marginTop},${sec.marginRight},${sec.marginBottom},${sec.marginLeft}:${sec.headerText ?? ""}:${sec.footerText ?? ""}`;
}

function makeBreakKey(
  blockIndex: number,
  subIndex: number,
  sectionIndex: number,
  secProps: SectionProps,
  displayPageNumber: number,
  totalPagesEstimate: number,
): string {
  return `b${blockIndex}:s${subIndex}:sec${sectionIndex}[${sectionPropsSignature(secProps)}]:p${displayPageNumber}:tot${totalPagesEstimate}`;
}

function materializeTableRowLines(
  row: TableRowNode,
  rowOpenPos: number,
  tableId: string,
  xStart: number,
  yStart: number,
  availableWidth: number,
  displayPageStr: string,
  totalPagesStr: string,
  isRepeatedHeader: boolean,
): { lines: LineBox[]; rowHeight: number } {
  const colCount = Math.max(1, row.children.length);
  const colWidth = Math.floor(availableWidth / colCount);
  const lines: LineBox[] = [];
  let maxCellHeight = DEFAULT_LINE_HEIGHT;
  let cellOpenCursor = rowOpenPos + 1;

  for (let c = 0; c < row.children.length; c += 1) {
    const cell = row.children[c]!;
    const cellX = xStart + c * colWidth;
    let cellY = yStart + TABLE_ROW_PADDING_V / 2;
    let blockOpenCursor = cellOpenCursor + 1;

    for (const block of cell.children) {
      if (block.kind === "paragraph") {
        const innerContentStart = blockOpenCursor + 1;
        const rawLines = breakParagraphIntoLines(
          block,
          Math.max(40, colWidth - 12),
          displayPageStr,
          totalPagesStr,
        );
        for (const rl of rawLines) {
          let fx = cellX + 6;
          const frags: InlineFragmentBox[] = rl.fragments.map((rf) => {
            const box: InlineFragmentBox = {
              kind: rf.kind,
              text: rf.text,
              marks: rf.marks,
              posFrom: innerContentStart + rf.relFrom,
              posTo: innerContentStart + rf.relTo,
              x: fx,
              y: cellY,
              width: rf.width,
              height: rl.height,
              isDynamicField: rf.isDynamicField,
            };
            fx += rf.width;
            return box;
          });
          lines.push({
            blockId: tableId,
            x: cellX,
            y: cellY,
            width: colWidth,
            height: rl.height,
            posFrom: innerContentStart + rl.relFrom,
            posTo: innerContentStart + rl.relTo,
            ...(isRepeatedHeader ? { isRepeatedTableHeader: true } : {}),
            fragments: frags,
          });
          cellY += rl.height;
        }
      } else {
        // Recursive nested table inside table_cell
        let nestedRowPos = blockOpenCursor + 1;
        for (const nestedRow of block.children) {
          const nested = materializeTableRowLines(
            nestedRow,
            nestedRowPos,
            block.id,
            cellX + 4,
            cellY,
            Math.max(40, colWidth - 8),
            displayPageStr,
            totalPagesStr,
            isRepeatedHeader,
          );
          lines.push(...nested.lines);
          cellY += nested.rowHeight;
          nestedRowPos += nodeSize(nestedRow);
        }
      }
      blockOpenCursor += nodeSize(block);
    }

    const usedHeight = cellY - yStart + TABLE_ROW_PADDING_V / 2;
    if (usedHeight > maxCellHeight) maxCellHeight = usedHeight;
    cellOpenCursor += nodeSize(cell);
  }

  return { lines, rowHeight: maxCellHeight };
}

function runSinglePaginationPass(
  doc: DocumentNode,
  schedule: readonly BlockSectionMeta[],
  totalPagesEstimate: number,
  hasNumPages: boolean,
  prevSnapshot: LayoutSnapshot | null,
  canEarlyExitReuseSuffix: boolean,
  prevParagraphCache: ReadonlyMap<ParagraphNode, CachedParagraphLines>,
  warmFloats: readonly RealizedFloatingBox[],
): {
  pages: PageBox[];
  nextParagraphCache: Map<ParagraphNode, CachedParagraphLines>;
  realizedFloats: RealizedFloatingBox[];
  reusedPagesCount: number;
  reflowedPagesCount: number;
  paragraphCacheHits: number;
} {
  const pages: PageBox[] = [];
  const nextParagraphCache = new Map<ParagraphNode, CachedParagraphLines>();
  const realizedFloats: RealizedFloatingBox[] = [...warmFloats];
  const totalPagesStr = hasNumPages ? String(Math.max(1, totalPagesEstimate)) : "0";
  const breakKeyTotal = hasNumPages ? totalPagesEstimate : 0;

  let blockIdx = 0;
  let resumeToken: BreakToken | null = null;
  let reusedPagesCount = 0;
  let reflowedPagesCount = 0;
  let paragraphCacheHits = 0;
  let currentDisplayPage = schedule[0]?.sectionProps.pageNumberStart ?? 1;

  while (blockIdx < schedule.length) {
    const startMeta = schedule[blockIdx]!;
    const secProps = startMeta.sectionProps;
    const subIdx = resumeToken ? resumeToken.subIndex : 0;
    const incomingKey = makeBreakKey(
      blockIdx,
      subIdx,
      startMeta.sectionIndex,
      secProps,
      currentDisplayPage,
      breakKeyTotal,
    );

    // Tier-3 Acceleration: Page-level Early-Exit & `PageBox ===` Reference Suffix Reuse!
    if (
      canEarlyExitReuseSuffix &&
      prevSnapshot &&
      sectionPropsSignature(doc.attrs.sectionProps) ===
        sectionPropsSignature(prevSnapshot.doc.attrs.sectionProps)
    ) {
      const matchingOldIdx = prevSnapshot.pages.findIndex(
        (oldP) => oldP.incomingBreakKey === incomingKey,
      );
      if (matchingOldIdx !== -1) {
        let allRemainingBlocksIdentical = true;
        for (let checkIdx = blockIdx; checkIdx < doc.children.length; checkIdx += 1) {
          if (doc.children[checkIdx] !== prevSnapshot.doc.children[checkIdx]) {
            allRemainingBlocksIdentical = false;
            break;
          }
        }
        if (allRemainingBlocksIdentical) {
          for (let p = matchingOldIdx; p < prevSnapshot.pages.length; p += 1) {
            const oldPage = prevSnapshot.pages[p]!;
            // Exact `===` PageBox object reference reuse when pageIndex matches!
            if (oldPage.pageIndex === pages.length) {
              pages.push(oldPage);
            } else {
              pages.push({ ...oldPage, pageIndex: pages.length });
            }
            reusedPagesCount += 1;
          }
          break;
        }
      }
    }

    const pageIndex = pages.length;
    const bodyX = secProps.marginLeft;
    const bodyWidth = Math.max(80, secProps.pageWidth - secProps.marginLeft - secProps.marginRight);
    const bodyTop = secProps.marginTop;
    const bodyBottom = Math.max(
      bodyTop + DEFAULT_LINE_HEIGHT * 2,
      secProps.pageHeight - secProps.marginBottom,
    );

    let cursorY = bodyTop;
    const pageLines: LineBox[] = [];
    const pageFloats: RealizedFloatingBox[] = [];
    const collapsedCarriers: CollapsedCarrierAnchor[] = [];
    let outgoingToken: BreakToken | null = null;
    const pageStartBlockIdx = blockIdx;
    const displayPageStr = String(currentDisplayPage);

    while (blockIdx < schedule.length) {
      const meta = schedule[blockIdx]!;
      // If we crossed into a new section whose preceding carrier demanded `nextPage`/`evenPage`/`oddPage`,
      // break to a fresh page!
      if (blockIdx > pageStartBlockIdx && meta.sectionIndex !== startMeta.sectionIndex) {
        const prevMeta = schedule[blockIdx - 1]!;
        if (
          prevMeta.endsSectionWithBreak &&
          prevMeta.endsSectionWithBreak.sectionType !== "continuous"
        ) {
          break;
        }
      }

      const block = meta.block;

      if (block.kind === "paragraph") {
        // Record anchored floating obstacles if not already warm-started
        if (block.attrs.floatingObstacles) {
          for (const fl of block.attrs.floatingObstacles) {
            const existing = realizedFloats.find((rf) => rf.id === fl.id);
            const box: RealizedFloatingBox = existing ?? {
              id: fl.id,
              sourceBlockId: block.id,
              sourceBlockFrom: meta.openPos,
              sourceBlockTo: meta.openPos + nodeSize(block),
              x: bodyX + bodyWidth - fl.width,
              y: cursorY + fl.offsetY,
              width: fl.width,
              height: fl.height,
            };
            if (!existing) realizedFloats.push(box);
            pageFloats.push(box);
          }
        }

        // Domain 05 §2.2: Empty section boundary carrier folds to 0 standalone line height!
        // Projects its caret coordinate onto the end of the previous visible line (`paintFormOf`).
        if (isBodySectionBoundaryCarrier(block)) {
          const prevLine = pageLines[pageLines.length - 1];
          const lastFrag = prevLine?.fragments[prevLine.fragments.length - 1];
          collapsedCarriers.push({
            paragraphId: block.id,
            caretPos: meta.openPos + 1,
            projectedX: lastFrag ? lastFrag.x + lastFrag.width : bodyX,
            projectedY: prevLine ? prevLine.y : cursorY,
          });
          blockIdx += 1;
          resumeToken = null;
          if (block.attrs.sectionProps && block.attrs.sectionProps.sectionType !== "continuous") {
            break;
          }
          continue;
        }

        // Domain 05 §2.3 R1: Standalone page-break paragraph forces page break after consuming marker
        if (block.attrs.isPageBreakOnly) {
          pageLines.push({
            blockId: block.id,
            x: bodyX,
            y: cursorY,
            width: bodyWidth,
            height: DEFAULT_LINE_HEIGHT,
            posFrom: meta.openPos + 1,
            posTo: meta.openPos + 1,
            fragments: [],
          });
          blockIdx += 1;
          resumeToken = null;
          break;
        }

        // Compute effective line width reduced by any intersecting floating obstacle on this Y band
        const intersectingFloat = pageFloats.find(
          (f) => cursorY < f.y + f.height && cursorY + DEFAULT_LINE_HEIGHT > f.y,
        );
        const effectiveWidth = intersectingFloat
          ? Math.max(60, bodyWidth - intersectingFloat.width - 12)
          : bodyWidth;

        // Tier-1 Acceleration: O(1) Paragraph Line Cache lookup by `block ===` reference
        const cached = prevParagraphCache.get(block);
        let rawLines: readonly RawMeasuredLine[];
        if (
          cached &&
          cached.maxWidth === effectiveWidth &&
          cached.displayPageStr === displayPageStr &&
          cached.totalPagesStr === totalPagesStr
        ) {
          rawLines = cached.lines;
          paragraphCacheHits += 1;
        } else {
          rawLines = breakParagraphIntoLines(block, effectiveWidth, displayPageStr, totalPagesStr);
        }
        nextParagraphCache.set(block, {
          maxWidth: effectiveWidth,
          displayPageStr,
          totalPagesStr,
          lines: rawLines,
        });

        const startLineIdx: number =
          resumeToken && resumeToken.blockIndex === blockIdx ? resumeToken.subIndex : 0;
        const innerStart = meta.openPos + 1;
        let splitMidParagraph = false;

        for (let l = startLineIdx; l < rawLines.length; l += 1) {
          const rl = rawLines[l]!;
          if (cursorY + rl.height > bodyBottom && pageLines.length > 0) {
            outgoingToken = {
              blockIndex: blockIdx,
              blockId: block.id,
              blockOpenPos: meta.openPos,
              subIndex: l,
            };
            splitMidParagraph = true;
            break;
          }

          const listOffset = l === 0 && meta.listLabel ? 24 : 0;
          let fx = bodyX + listOffset;
          const frags: InlineFragmentBox[] = rl.fragments.map((rf) => {
            const box: InlineFragmentBox = {
              kind: rf.kind,
              text: rf.text,
              marks: rf.marks,
              posFrom: innerStart + rf.relFrom,
              posTo: innerStart + rf.relTo,
              x: fx,
              y: cursorY,
              width: rf.width,
              height: rl.height,
              isDynamicField: rf.isDynamicField,
            };
            fx += rf.width;
            return box;
          });

          pageLines.push({
            blockId: block.id,
            x: bodyX,
            y: cursorY,
            width: effectiveWidth,
            height: rl.height,
            posFrom: innerStart + rl.relFrom,
            posTo: innerStart + rl.relTo,
            ...(l === 0 && meta.listLabel ? { listMarkerText: meta.listLabel } : {}),
            fragments: frags,
          });
          cursorY += rl.height;
        }

        if (splitMidParagraph) {
          resumeToken = outgoingToken;
          break;
        }

        blockIdx += 1;
        resumeToken = null;
        if (meta.endsSectionWithBreak && meta.endsSectionWithBreak.sectionType !== "continuous") {
          break;
        }
        continue;
      }

      // Table pagination with `BreakToken` row splitting & automatic repeated header rows!
      const table = block as TableNode;
      const startRowIdx: number =
        resumeToken && resumeToken.blockIndex === blockIdx ? resumeToken.subIndex : 0;

      // Locate header row (if `row[0].attrs.isHeader === true`) and pre-compute each row's openPos
      const rowPositions: number[] = [];
      let rPos = meta.openPos + 1;
      for (const r of table.children) {
        rowPositions.push(rPos);
        rPos += nodeSize(r);
      }

      if (startRowIdx > 0 && table.children[0]?.attrs.isHeader) {
        const headerMeasure = materializeTableRowLines(
          table.children[0],
          rowPositions[0]!,
          table.id,
          bodyX,
          cursorY,
          bodyWidth,
          displayPageStr,
          totalPagesStr,
          true,
        );
        if (cursorY + headerMeasure.rowHeight <= bodyBottom) {
          pageLines.push(...headerMeasure.lines);
          cursorY += headerMeasure.rowHeight;
        }
      }

      let splitMidTable = false;
      for (let r = startRowIdx; r < table.children.length; r += 1) {
        const row = table.children[r]!;
        const measured = materializeTableRowLines(
          row,
          rowPositions[r]!,
          table.id,
          bodyX,
          cursorY,
          bodyWidth,
          displayPageStr,
          totalPagesStr,
          false,
        );

        if (cursorY + measured.rowHeight > bodyBottom && pageLines.length > 0) {
          outgoingToken = {
            blockIndex: blockIdx,
            blockId: table.id,
            blockOpenPos: meta.openPos,
            subIndex: r,
          };
          splitMidTable = true;
          break;
        }

        pageLines.push(...measured.lines);
        cursorY += measured.rowHeight;
      }

      if (splitMidTable) {
        resumeToken = outgoingToken;
        break;
      }

      blockIdx += 1;
      resumeToken = null;
    }

    // Domain 06 §2.4 R3: If next page enters a new section with explicit `pageNumberStart`, apply it!
    const nextSecMeta = blockIdx < schedule.length ? schedule[blockIdx]! : null;
    const thisPageDisplayNum = currentDisplayPage;
    if (
      nextSecMeta &&
      nextSecMeta.sectionIndex !== startMeta.sectionIndex &&
      nextSecMeta.sectionProps.pageNumberStart !== undefined
    ) {
      currentDisplayPage = nextSecMeta.sectionProps.pageNumberStart;
    } else {
      currentDisplayPage += 1;
    }

    pages.push({
      pageIndex,
      displayPageNumber: thisPageDisplayNum,
      sectionIndex: startMeta.sectionIndex,
      pageWidth: secProps.pageWidth,
      pageHeight: secProps.pageHeight,
      marginTop: secProps.marginTop,
      marginBottom: secProps.marginBottom,
      marginLeft: secProps.marginLeft,
      marginRight: secProps.marginRight,
      headerText: secProps.headerText ?? "",
      footerText: secProps.footerText ?? "",
      incomingBreakKey: incomingKey,
      outgoingBreakToken: outgoingToken,
      startBlockIndex: pageStartBlockIdx,
      endBlockIndexExclusive: outgoingToken ? blockIdx + 1 : blockIdx,
      lines: pageLines,
      floats: pageFloats,
      collapsedCarriers,
    });
    reflowedPagesCount += 1;
  }

  return {
    pages,
    nextParagraphCache,
    realizedFloats,
    reusedPagesCount,
    reflowedPagesCount,
    paragraphCacheHits,
  };
}

function docContainsNumPagesField(doc: DocumentNode): boolean {
  for (const b of doc.children) {
    if (b.kind === "paragraph") {
      if (b.children.some((c) => c.kind === "num_pages")) return true;
    } else {
      for (const r of b.children) {
        for (const c of r.children) {
          for (const cb of c.children) {
            if (cb.kind === "paragraph" && cb.children.some((ch) => ch.kind === "num_pages")) {
              return true;
            }
          }
        }
      }
    }
  }
  return false;
}

/**
 * Pure Functional Dual-Tree Pagination Engine (`layoutDocument`, L8).
 * Combines LayoutNG `BreakToken` slicing, floating-obstacle intersection warm-start (Case #11: 9s -> 1.1s),
 * page-level `PageBox ===` suffix early-exit, and bounded feedback convergence (`MAX_LAYOUT_FEEDBACK_PASSES = 3`).
 */
export function layoutDocument(
  doc: DocumentNode,
  prevCompleteSnapshot: LayoutSnapshot | null = null,
  lastMapping: Mapping | null = null,
): LayoutSnapshot {
  if (prevCompleteSnapshot && prevCompleteSnapshot.doc === doc) {
    return prevCompleteSnapshot;
  }

  const schedule = buildBlockSectionSchedule(doc);
  const prevCache = prevCompleteSnapshot?._paragraphLineCache ?? new Map();

  // Tier-2 Acceleration: Floating obstacle intersection warm-start (Case #11)!
  // Only invalidate floating obstacles whose anchor block intersects `touchedRangeInOldDoc()`.
  let warmFloats: readonly RealizedFloatingBox[] = [];
  let invalidatedFloatingObstacles = 0;
  let reusedFloatingObstacles = 0;

  if (prevCompleteSnapshot && lastMapping) {
    const dirtyOld = lastMapping.touchedRangeInOldDoc();
    if (dirtyOld) {
      const kept: RealizedFloatingBox[] = [];
      for (const fl of prevCompleteSnapshot._floatingObstacles) {
        const intersects =
          fl.sourceBlockTo >= dirtyOld.oldFrom && fl.sourceBlockFrom <= dirtyOld.oldTo;
        if (intersects) {
          invalidatedFloatingObstacles += 1;
        } else {
          kept.push(fl);
          reusedFloatingObstacles += 1;
        }
      }
      warmFloats = kept;
    } else {
      warmFloats = prevCompleteSnapshot._floatingObstacles;
      reusedFloatingObstacles = warmFloats.length;
    }
  }

  const hasNumPages = docContainsNumPagesField(doc);
  let totalPagesEstimate = prevCompleteSnapshot?.pages.length ?? 1;
  let pass = 0;
  let oscillationClamped = false;
  let lastResult = runSinglePaginationPass(
    doc,
    schedule,
    totalPagesEstimate,
    hasNumPages,
    prevCompleteSnapshot,
    true,
    prevCache,
    warmFloats,
  );
  pass = 1;

  // Bounded feedback convergence loop for `{NUMPAGES}` dynamic width changes
  while (hasNumPages && lastResult.pages.length !== totalPagesEstimate) {
    if (pass >= MAX_LAYOUT_FEEDBACK_PASSES) {
      oscillationClamped = true;
      break;
    }
    totalPagesEstimate = lastResult.pages.length;
    lastResult = runSinglePaginationPass(
      doc,
      schedule,
      totalPagesEstimate,
      hasNumPages,
      null,
      false,
      lastResult.nextParagraphCache,
      warmFloats,
    );
    pass += 1;
  }

  return {
    doc,
    pages: lastResult.pages,
    diagnostics: {
      totalPages: lastResult.pages.length,
      feedbackPasses: pass,
      oscillationClamped,
      reusedPagesCount: lastResult.reusedPagesCount,
      reflowedPagesCount: lastResult.reflowedPagesCount,
      reusedFloatingObstacles,
      invalidatedFloatingObstacles,
      paragraphCacheHits: lastResult.paragraphCacheHits,
    },
    _paragraphLineCache: lastResult.nextParagraphCache,
    _floatingObstacles: lastResult.realizedFloats,
  };
}

export interface HitTestResult {
  readonly pos: number;
  readonly affinity: "backward" | "forward";
  readonly hitDynamicField: boolean;
}

/**
 * Geometry-first pointer hit-testing (`hitTestPagePoint`, Case #09 & Domain 06 R5).
 * Checks physical bounding boxes `PageBox -> LineBox -> InlineFragmentBox`:
 * - Clicking INSIDE a dynamic layout-feedback field (`PAGE` / `NUMPAGES`) snaps cleanly to `posFrom` (before field);
 * - Clicking in whitespace to the right of the field lands naturally at `posTo` (after field / line end)!
 */
export function hitTestPagePoint(
  layout: LayoutSnapshot,
  pageIndex: number,
  pageLocalX: number,
  pageLocalY: number,
): HitTestResult {
  const maxPos = contentSize(layout.doc);
  const page = layout.pages[Math.max(0, Math.min(layout.pages.length - 1, pageIndex))];
  if (!page || page.lines.length === 0) {
    return { pos: Math.min(1, maxPos), affinity: "forward", hitDynamicField: false };
  }

  // 1. Find closest line vertically (preferring line whose `[y, y+height]` band contains `pageLocalY`)
  let bestLine = page.lines[0]!;
  let bestDistY = Number.POSITIVE_INFINITY;
  for (const line of page.lines) {
    if (line.isRepeatedTableHeader) continue;
    const dist =
      pageLocalY < line.y
        ? line.y - pageLocalY
        : pageLocalY > line.y + line.height
          ? pageLocalY - (line.y + line.height)
          : 0;
    if (
      dist < bestDistY ||
      (dist === 0 && Math.abs(pageLocalX - line.x) < Math.abs(pageLocalX - bestLine.x))
    ) {
      bestDistY = dist;
      bestLine = line;
    }
  }

  if (bestLine.fragments.length === 0) {
    return { pos: bestLine.posFrom, affinity: "forward", hitDynamicField: false };
  }

  // 2. Check fragment bounding boxes horizontally
  for (const frag of bestLine.fragments) {
    if (pageLocalX >= frag.x && pageLocalX <= frag.x + frag.width) {
      if (frag.isDynamicField) {
        // Case #09 Law: inside dynamic field bounding box -> snap strictly to `posFrom` (before field)!
        return { pos: frag.posFrom, affinity: "forward", hitDynamicField: true };
      }

      if (frag.kind !== "text" || frag.text.length === 0) {
        const mid = frag.x + frag.width / 2;
        return pageLocalX <= mid
          ? { pos: frag.posFrom, affinity: "forward", hitDynamicField: false }
          : { pos: frag.posTo, affinity: "backward", hitDynamicField: false };
      }

      // Midline-left rule (Domain 02 §2.3) per glyph inside text fragment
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

  // Right of the last fragment (including whitespace right of a PAGE number!) -> lands AFTER last fragment!
  const lastFrag = bestLine.fragments[bestLine.fragments.length - 1]!;
  return { pos: lastFrag.posTo, affinity: "backward", hitDynamicField: false };
}

export interface PageLocalCaretRect {
  readonly pageIndex: number;
  readonly x: number;
  readonly y: number;
  readonly height: number;
  readonly isProjectedCollapsedCarrier: boolean;
}

/**
 * Projects a model token position + affinity into page-local caret coordinates without mutating
 * model selection (`paintFormOf` support for soft-wrap boundaries & collapsed section carriers).
 */
export function queryCaretGeometry(
  layout: LayoutSnapshot,
  pos: number,
  affinity: "backward" | "forward" = "forward",
): PageLocalCaretRect {
  for (const page of layout.pages) {
    for (const carrier of page.collapsedCarriers) {
      if (carrier.caretPos === pos) {
        return {
          pageIndex: page.pageIndex,
          x: carrier.projectedX,
          y: carrier.projectedY,
          height: DEFAULT_LINE_HEIGHT,
          isProjectedCollapsedCarrier: true,
        };
      }
    }

    for (let li = 0; li < page.lines.length; li += 1) {
      const line = page.lines[li]!;
      if (line.isRepeatedTableHeader) continue;
      if (pos < line.posFrom || pos > line.posTo) continue;

      // Soft-wrap boundary disambiguation via `affinity`:
      // If `pos === line.posTo` and next line starts at `pos` (`nextLine.posFrom === pos`),
      // `backward` stays at end of `line`, while `forward` advances to start of `nextLine`!
      const nextLine = page.lines[li + 1];
      if (
        pos === line.posTo &&
        affinity === "forward" &&
        nextLine &&
        !nextLine.isRepeatedTableHeader &&
        nextLine.posFrom === pos
      ) {
        continue;
      }

      if (line.fragments.length === 0) {
        return {
          pageIndex: page.pageIndex,
          x: line.x,
          y: line.y,
          height: line.height,
          isProjectedCollapsedCarrier: false,
        };
      }

      for (const frag of line.fragments) {
        if (pos >= frag.posFrom && pos <= frag.posTo) {
          if (pos === frag.posFrom) {
            return {
              pageIndex: page.pageIndex,
              x: frag.x,
              y: frag.y,
              height: frag.height,
              isProjectedCollapsedCarrier: false,
            };
          }
          if (pos === frag.posTo) {
            return {
              pageIndex: page.pageIndex,
              x: frag.x + frag.width,
              y: frag.y,
              height: frag.height,
              isProjectedCollapsedCarrier: false,
            };
          }
          if (frag.kind === "text") {
            const sub = frag.text.slice(0, pos - frag.posFrom);
            const dx = measureStringWidth(sub, frag.marks);
            return {
              pageIndex: page.pageIndex,
              x: frag.x + dx,
              y: frag.y,
              height: frag.height,
              isProjectedCollapsedCarrier: false,
            };
          }
        }
      }

      const last = line.fragments[line.fragments.length - 1]!;
      return {
        pageIndex: page.pageIndex,
        x: last.x + last.width,
        y: line.y,
        height: line.height,
        isProjectedCollapsedCarrier: false,
      };
    }
  }

  const firstPage = layout.pages[0];
  return {
    pageIndex: 0,
    x: firstPage?.marginLeft ?? 56,
    y: firstPage?.marginTop ?? 56,
    height: DEFAULT_LINE_HEIGHT,
    isProjectedCollapsedCarrier: false,
  };
}
