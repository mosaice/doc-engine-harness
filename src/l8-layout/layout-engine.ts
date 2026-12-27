import {
  type BlockNode,
  contentSize,
  type DocumentNode,
  isBodySectionBoundaryCarrier,
  nodeSize,
  type ParagraphNode,
  type SectionProps,
  type TableNode,
} from "../l0-model/index.ts";
import type { Mapping } from "../l5-step/index.ts";
import {
  type BidiRawFragment,
  type BidiVisualFragment,
  classifyBidiCodePoint,
  hitTestBidiFragments,
  layoutLineVisualFragments,
  queryBidiCaretX,
} from "./bidi.ts";
import {
  type BreakToken,
  breakParagraphIntoLines,
  type CollapsedCarrierAnchor,
  DEFAULT_LINE_HEIGHT,
  type HitTestResult,
  hitTestLines,
  type InlineFragmentBox,
  type LineBox,
  measureStringWidth,
  type PageBox,
  type RawMeasuredFragment,
  type RawMeasuredLine,
  type RealizedFloatingBox,
  type RealizedTableCellBox,
} from "./primitives.ts";
import { paginateTableGrid, resolveTableGrid, serializeTableGridBreakKey } from "./table-grid.ts";

export * from "./bidi.ts";
export * from "./header-footer.ts";
export * from "./primitives.ts";
export {
  type PaginateTableGridOptions,
  type PaginateTableGridResult,
  paginateTableGrid,
  type ResolvedGridCell,
  type ResolvedTableGrid,
  resolveTableGrid,
  serializeTableGridBreakKey,
  type TableInlineFragmentBox,
  type TableLineBox,
} from "./table-grid.ts";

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
  /**
   * Per-page token offset delta applied transparently to `===`-reused `PageBox` instances
   * so token coordinates remain exact in O(1) without cloning pages (`0` for reflowed pages).
   */
  readonly pageTokenDeltas: readonly number[];
  readonly diagnostics: LayoutDiagnostics;
  /** Internal warm-start caches carried transparently on immutable snapshot for next incremental pass. */
  readonly _paragraphLineCache: ReadonlyMap<ParagraphNode, CachedParagraphLines>;
  readonly _floatingObstacles: readonly RealizedFloatingBox[];
}

export function resolveEffectivePageTokenDelta(layout: LayoutSnapshot, pageIndex: number): number {
  return layout.pageTokenDeltas[pageIndex] ?? 0;
}

interface CachedParagraphLines {
  readonly maxWidth: number;
  readonly displayPageStr: string;
  readonly totalPagesStr: string;
  readonly lines: readonly RawMeasuredLine[];
}

const MAX_LAYOUT_FEEDBACK_PASSES = 3;

const BIDI_TRIGGER_CLASSES = new Set([
  "R",
  "AL",
  "AN",
  "RLE",
  "RLO",
  "RLI",
  "FSI",
  "LRE",
  "LRO",
  "LRI",
  "RLM",
]);

function rawLineNeedsBidi(fragments: readonly RawMeasuredFragment[]): boolean {
  for (const rf of fragments) {
    if (rf.kind !== "text") continue;
    for (let i = 0; i < rf.text.length; i += 1) {
      const cp = rf.text.codePointAt(i)!;
      if (cp > 0xffff) i += 1;
      if (BIDI_TRIGGER_CLASSES.has(classifyBidiCodePoint(cp))) {
        return true;
      }
    }
  }
  return false;
}

function toBidiVisualFragments(
  fragments: readonly InlineFragmentBox[],
): readonly BidiVisualFragment[] {
  return fragments.map((f) => {
    const level = f.bidiLevel ?? 0;
    return {
      kind: f.kind,
      text: f.text,
      marks: f.marks,
      posFrom: f.posFrom,
      posTo: f.posTo,
      x: f.x,
      width: f.width,
      bidiLevel: level,
      direction: level % 2 === 0 ? "ltr" : "rtl",
      isDynamicField: f.isDynamicField,
      y: f.y,
      height: f.height,
    };
  });
}

interface BlockSectionMeta {
  readonly block: BlockNode;
  readonly blockIndex: number;
  readonly openPos: number;
  readonly sectionIndex: number;
  readonly sectionProps: SectionProps;
  readonly endsSectionWithBreak: SectionProps | null;
  readonly listLabel?: string;
  /** Snapshot of active list counters immediately before this block (for sound `PageBox ===` reuse). */
  readonly listCounterSig: string;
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

    // Capture incoming list counter state before this block consumes a number so `PageBox ===`
    // suffix reuse automatically invalidates when an upstream edit shifts list numbering.
    let listCounterSig = "";
    if (listCounters.size > 0) {
      const parts: string[] = [];
      for (const [id, count] of listCounters) {
        parts.push(`${id}=${count}`);
      }
      parts.sort();
      listCounterSig = parts.join(",");
    }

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
      listCounterSig,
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
  tableBreakKeyFragment = "",
  listCounterSig = "",
): string {
  const tblSuffix = tableBreakKeyFragment ? `:tg[${tableBreakKeyFragment}]` : "";
  const listSuffix = listCounterSig ? `:lc[${listCounterSig}]` : "";
  return `b${blockIndex}:s${subIndex}:sec${sectionIndex}[${sectionPropsSignature(secProps)}]:p${displayPageNumber}:tot${totalPagesEstimate}${tblSuffix}${listSuffix}`;
}

function rebaseTableBreakKeyOffsets(breakKey: string, delta: number): string {
  if (delta === 0 || !breakKey.includes(":t[")) return breakKey;
  return breakKey.replace(/:t\[([^\]]*)\]/g, (_match, body: string) => {
    const shifted = body.replace(/=(-?\d+)/g, (_m, n: string) => `=${Number(n) + delta}`);
    return `:t[${shifted}]`;
  });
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
  pageTokenDeltas: number[];
  nextParagraphCache: Map<ParagraphNode, CachedParagraphLines>;
  realizedFloats: RealizedFloatingBox[];
  reusedPagesCount: number;
  reflowedPagesCount: number;
  paragraphCacheHits: number;
} {
  const pages: PageBox[] = [];
  const pageTokenDeltas: number[] = [];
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
    const tableKeyFrag = resumeToken?.tableGridToken
      ? serializeTableGridBreakKey(resumeToken.tableGridToken)
      : "";
    const incomingKey = makeBreakKey(
      blockIdx,
      subIdx,
      startMeta.sectionIndex,
      secProps,
      currentDisplayPage,
      breakKeyTotal,
      tableKeyFrag,
      startMeta.listCounterSig,
    );

    // Tier-3 Acceleration: Page-level Early-Exit & `PageBox ===` Reference Suffix Reuse!
    // Skip early-exit if a mid-table BreakToken is active (its `cellTokenOffsets` holds absolute positions).
    if (
      canEarlyExitReuseSuffix &&
      prevSnapshot &&
      !resumeToken?.tableGridToken &&
      sectionPropsSignature(doc.attrs.sectionProps) ===
        sectionPropsSignature(prevSnapshot.doc.attrs.sectionProps)
    ) {
      const matchingOldIdx = prevSnapshot.pages.findIndex(
        (oldP) => oldP.incomingBreakKey === incomingKey,
      );
      if (matchingOldIdx !== -1) {
        let allRemainingBlocksIdentical = doc.children.length === prevSnapshot.doc.children.length;
        if (allRemainingBlocksIdentical) {
          for (let checkIdx = blockIdx; checkIdx < doc.children.length; checkIdx += 1) {
            if (doc.children[checkIdx] !== prevSnapshot.doc.children[checkIdx]) {
              allRemainingBlocksIdentical = false;
              break;
            }
          }
        }
        if (allRemainingBlocksIdentical) {
          for (let p = matchingOldIdx; p < prevSnapshot.pages.length; p += 1) {
            const oldPage = prevSnapshot.pages[p]!;
            const newStartMeta = schedule[oldPage.startBlockIndex];
            const pageDelta = newStartMeta ? newStartMeta.openPos - oldPage.startBlockOpenPos : 0;
            const prevPageDelta = prevSnapshot.pageTokenDeltas[p] ?? 0;
            const nextBreakKey = rebaseTableBreakKeyOffsets(
              oldPage.incomingBreakKey,
              pageDelta - prevPageDelta,
            );
            // Exact `===` PageBox object reference reuse when pageIndex & incomingBreakKey match!
            if (oldPage.pageIndex === pages.length && nextBreakKey === oldPage.incomingBreakKey) {
              pages.push(oldPage);
            } else {
              pages.push({
                ...oldPage,
                pageIndex: pages.length,
                incomingBreakKey: nextBreakKey,
              });
            }
            pageTokenDeltas.push(pageDelta);
            reusedPagesCount += 1;
          }
          break;
        }
      }
    }

    const pageIndex = pages.length;
    const pageStartBlockOpenPos = resumeToken ? resumeToken.blockOpenPos : startMeta.openPos;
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
    const pageTableCells: RealizedTableCellBox[] = [];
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
        // Record anchored floating obstacles if not already warm-started at the exact same geometry & offset
        if (block.attrs.floatingObstacles) {
          const blockSize = nodeSize(block);
          for (const fl of block.attrs.floatingObstacles) {
            const expectedX = bodyX + bodyWidth - fl.width;
            const expectedY = cursorY + fl.offsetY;
            const existingIdx = realizedFloats.findIndex((rf) => rf.id === fl.id);
            const existing = existingIdx !== -1 ? realizedFloats[existingIdx]! : undefined;
            const canReuseExisting =
              existing !== undefined &&
              existing.x === expectedX &&
              existing.y === expectedY &&
              existing.width === fl.width &&
              existing.height === fl.height &&
              existing.sourceBlockId === block.id &&
              existing.sourceBlockFrom === meta.openPos &&
              existing.sourceBlockTo === meta.openPos + blockSize;
            const box: RealizedFloatingBox = canReuseExisting
              ? existing
              : {
                  id: fl.id,
                  sourceBlockId: block.id,
                  sourceBlockFrom: meta.openPos,
                  sourceBlockTo: meta.openPos + blockSize,
                  x: expectedX,
                  y: expectedY,
                  width: fl.width,
                  height: fl.height,
                };
            if (!canReuseExisting) {
              if (existingIdx !== -1) {
                realizedFloats[existingIdx] = box;
              } else {
                realizedFloats.push(box);
              }
            }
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
          let frags: readonly InlineFragmentBox[];
          if (rawLineNeedsBidi(rl.fragments)) {
            const rawBidiFrags: BidiRawFragment[] = rl.fragments.map((rf) => ({
              kind: rf.kind,
              text: rf.text,
              marks: rf.marks,
              posFrom: innerStart + rf.relFrom,
              posTo: innerStart + rf.relTo,
              width: rf.width,
              isDynamicField: rf.isDynamicField,
              y: cursorY,
              height: rl.height,
            }));
            const visualFrags = layoutLineVisualFragments(
              rawBidiFrags,
              bodyX + listOffset,
              Math.max(0, effectiveWidth - listOffset),
              "auto",
            );
            frags = visualFrags.map((vf) => ({
              kind: vf.kind,
              text: vf.text,
              marks: vf.marks,
              posFrom: vf.posFrom,
              posTo: vf.posTo,
              x: vf.x,
              y: cursorY,
              width: vf.width,
              height: rl.height,
              isDynamicField: vf.isDynamicField,
              bidiLevel: vf.bidiLevel,
            }));
          } else {
            let fx = bodyX + listOffset;
            frags = rl.fragments.map((rf) => {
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
          }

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

      // 2D Table Grid pagination with rowSpan/colSpan, repeated header groups & mid-row splits
      const table = block as TableNode;
      const grid = resolveTableGrid(table, meta.openPos, bodyWidth);
      const incomingTableToken =
        resumeToken && resumeToken.blockIndex === blockIdx
          ? (resumeToken.tableGridToken ?? null)
          : null;
      const tableSlice = paginateTableGrid(grid, {
        tableBlockIndex: blockIdx,
        xStart: bodyX,
        cursorY,
        bodyBottom,
        displayPageStr,
        totalPagesStr,
        incomingToken: incomingTableToken,
        pageHasPriorContent: pageLines.length > 0,
      });

      pageLines.push(...tableSlice.lines);
      pageTableCells.push(...tableSlice.cells);
      cursorY += tableSlice.consumedHeight;

      if (tableSlice.outgoingToken !== null) {
        outgoingToken = {
          blockIndex: blockIdx,
          blockId: table.id,
          blockOpenPos: meta.openPos,
          subIndex: tableSlice.outgoingToken.nextGridRow,
          tableGridToken: tableSlice.outgoingToken,
        };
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
      startBlockOpenPos: pageStartBlockOpenPos,
      endBlockIndexExclusive: outgoingToken ? blockIdx + 1 : blockIdx,
      lines: pageLines,
      floats: pageFloats,
      collapsedCarriers,
      ...(pageTableCells.length > 0 ? { tableCells: pageTableCells } : {}),
    });
    pageTokenDeltas.push(0);
    reflowedPagesCount += 1;
  }

  // Deterministically assemble final `_floatingObstacles` from all realized final `pages`
  // (reflowed prefix pages + early-exit reused suffix pages with `pageTokenDeltas` applied)
  // so `_floatingObstacles` is 100% cold-identical even when `lastMapping === null` or at boundaries.
  const finalRealizedFloats: RealizedFloatingBox[] = [];
  const seenFloatIds = new Set<string>();
  for (let p = 0; p < pages.length; p += 1) {
    const page = pages[p]!;
    const pageDelta = pageTokenDeltas[p] ?? 0;
    for (const fl of page.floats) {
      if (seenFloatIds.has(fl.id)) continue;
      seenFloatIds.add(fl.id);
      if (pageDelta === 0) {
        finalRealizedFloats.push(fl);
      } else {
        finalRealizedFloats.push({
          ...fl,
          sourceBlockFrom: fl.sourceBlockFrom + pageDelta,
          sourceBlockTo: fl.sourceBlockTo + pageDelta,
        });
      }
    }
  }

  return {
    pages,
    pageTokenDeltas,
    nextParagraphCache,
    realizedFloats: finalRealizedFloats,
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
      const isPureInsertion = dirtyOld.oldFrom === dirtyOld.oldTo;
      for (const fl of prevCompleteSnapshot._floatingObstacles) {
        const intersects = isPureInsertion
          ? fl.sourceBlockTo >= dirtyOld.oldFrom && fl.sourceBlockFrom <= dirtyOld.oldTo
          : fl.sourceBlockTo > dirtyOld.oldFrom && fl.sourceBlockFrom < dirtyOld.oldTo;
        if (intersects) {
          invalidatedFloatingObstacles += 1;
        } else {
          const mappedFrom = lastMapping.map(fl.sourceBlockFrom, 1);
          const mappedTo = lastMapping.map(fl.sourceBlockTo, -1);
          kept.push(
            mappedFrom === fl.sourceBlockFrom && mappedTo === fl.sourceBlockTo
              ? fl
              : { ...fl, sourceBlockFrom: mappedFrom, sourceBlockTo: mappedTo },
          );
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
    pageTokenDeltas: lastResult.pageTokenDeltas,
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

/**
 * Geometry-first pointer hit-testing (`hitTestPagePoint`, Case #09 & Domain 06 R5).
 * Checks physical bounding boxes `PageBox -> LineBox -> InlineFragmentBox`:
 * - Clicking INSIDE a dynamic layout-feedback field (`PAGE` / `NUMPAGES`) snaps cleanly to `posFrom` (before field);
 * - Clicking in whitespace to the right of the field lands naturally at `posTo` (after field / line end);
 * - Lines containing RTL / BiDi fragments delegate to UAX #9 visual hit-testing.
 */
export function hitTestPagePoint(
  layout: LayoutSnapshot,
  pageIndex: number,
  pageLocalX: number,
  pageLocalY: number,
): HitTestResult {
  const maxPos = contentSize(layout.doc);
  const clampedIdx = Math.max(0, Math.min(layout.pages.length - 1, pageIndex));
  const page = layout.pages[clampedIdx];
  if (!page || page.lines.length === 0) {
    return { pos: Math.min(1, maxPos), affinity: "forward", hitDynamicField: false };
  }

  const pageDelta = resolveEffectivePageTokenDelta(layout, clampedIdx);
  const hit = hitTestLines(page.lines, Math.max(0, maxPos - pageDelta), pageLocalX, pageLocalY, {
    skipRepeatedTableHeaders: true,
    hitTestLineFragments: (line, clickX) => {
      if (!line.fragments.some((f) => (f.bidiLevel ?? 0) > 0)) {
        return null;
      }
      return hitTestBidiFragments(
        toBidiVisualFragments(line.fragments),
        line.posFrom,
        line.x,
        clickX,
      );
    },
  });
  return pageDelta === 0 ? hit : { ...hit, pos: hit.pos + pageDelta };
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
    const pageDelta = resolveEffectivePageTokenDelta(layout, page.pageIndex);
    const localPos = pos - pageDelta;

    for (const carrier of page.collapsedCarriers) {
      if (carrier.caretPos === localPos) {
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
      if (localPos < line.posFrom || localPos > line.posTo) continue;

      // Soft-wrap boundary disambiguation via `affinity`:
      // If `localPos === line.posTo` and next line starts at `localPos` (`nextLine.posFrom === localPos`),
      // `backward` stays at end of `line`, while `forward` advances to start of `nextLine`!
      const nextLine = page.lines[li + 1];
      if (
        localPos === line.posTo &&
        affinity === "forward" &&
        nextLine &&
        !nextLine.isRepeatedTableHeader &&
        nextLine.posFrom === localPos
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

      if (line.fragments.some((f) => (f.bidiLevel ?? 0) > 0)) {
        const visualFrags = toBidiVisualFragments(line.fragments);
        const firstLevel = visualFrags[0]?.bidiLevel ?? 0;
        const baseDir = firstLevel % 2 === 1 ? "rtl" : "ltr";
        return {
          pageIndex: page.pageIndex,
          x: queryBidiCaretX(
            visualFrags,
            line.posFrom,
            line.x,
            line.width,
            baseDir,
            localPos,
            affinity,
          ),
          y: line.y,
          height: line.height,
          isProjectedCollapsedCarrier: false,
        };
      }

      for (const frag of line.fragments) {
        if (localPos >= frag.posFrom && localPos <= frag.posTo) {
          if (localPos === frag.posFrom) {
            return {
              pageIndex: page.pageIndex,
              x: frag.x,
              y: frag.y,
              height: frag.height,
              isProjectedCollapsedCarrier: false,
            };
          }
          if (localPos === frag.posTo) {
            return {
              pageIndex: page.pageIndex,
              x: frag.x + frag.width,
              y: frag.y,
              height: frag.height,
              isProjectedCollapsedCarrier: false,
            };
          }
          if (frag.kind === "text") {
            const sub = frag.text.slice(0, localPos - frag.posFrom);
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
