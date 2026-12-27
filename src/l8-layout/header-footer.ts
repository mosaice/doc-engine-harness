import headerFooterSpecJson from "../../spec/header-footer-subflow.json" with { type: "json" };
import {
  contentSize,
  createDocument,
  createParagraph,
  createText,
  DEFAULT_SECTION_PROPS,
  type DocumentNode,
  type ElementKind,
  isDynamicLayoutFeedbackKind,
  isZeroWidthMarkerKind,
  type MarkSet,
  nodeSize,
  type ParagraphNode,
  type SectionProps,
  type TableRowNode,
} from "../l0-model/index.ts";
import type { HitTestResult, InlineFragmentBox, LineBox, PageBox } from "./index.ts";

export type SubflowKind = "header" | "footer";
export type HeaderFooterSlotVariant = "default" | "first" | "even";
export type HeaderFooterSlotKey = `${SubflowKind}:${HeaderFooterSlotVariant}`;

export interface SectionHeaderFooterDef {
  readonly differentFirstPage?: boolean;
  readonly linkToPrevious?: Readonly<Partial<Record<HeaderFooterSlotKey, boolean>>>;
  readonly slots?: Readonly<Partial<Record<HeaderFooterSlotKey, DocumentNode>>>;
}

export interface HeaderFooterCatalog {
  readonly oddAndEvenPages?: boolean;
  readonly sections: readonly SectionHeaderFooterDef[];
}

export interface ResolvedHeaderFooterSubflow {
  readonly ownerSectionIndex: number;
  readonly kind: SubflowKind;
  readonly variant: HeaderFooterSlotVariant;
  readonly slotKey: HeaderFooterSlotKey;
  readonly subflowDoc: DocumentNode;
  readonly inherited: boolean;
  readonly synthesizedFallback: boolean;
}

export interface HeaderFooterBandLayout {
  readonly kind: SubflowKind;
  readonly ownerSectionIndex: number;
  readonly variant: HeaderFooterSlotVariant;
  readonly slotKey: HeaderFooterSlotKey;
  readonly inherited: boolean;
  readonly subflowDoc: DocumentNode;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly lines: readonly LineBox[];
  readonly renderedText: string;
  readonly overflowed: boolean;
}

export interface PageHeaderFooterLayout {
  readonly pageIndex: number;
  readonly displayPageNumber: number;
  readonly totalPages: number;
  readonly header: HeaderFooterBandLayout;
  readonly footer: HeaderFooterBandLayout;
}

const HEADER_TOP_OFFSET = headerFooterSpecJson.layoutDefaults.headerTopOffset;
const FOOTER_BOTTOM_OFFSET = headerFooterSpecJson.layoutDefaults.footerBottomOffset;
const MIN_BAND_HEIGHT = headerFooterSpecJson.layoutDefaults.minBandHeight;
const BAND_LINE_HEIGHT = headerFooterSpecJson.layoutDefaults.lineHeight;
const SECTION_0_DEFAULT_LINK = headerFooterSpecJson.inheritance.section0DefaultLinkToPrevious;
const SUBSEQUENT_DEFAULT_LINK =
  headerFooterSpecJson.inheritance.subsequentSectionDefaultLinkToPrevious;

export function makeHeaderFooterSlotKey(
  kind: SubflowKind,
  variant: HeaderFooterSlotVariant,
): HeaderFooterSlotKey {
  return `${kind}:${variant}`;
}

/**
 * Extracts OOXML section properties in section index order from a body `DocumentNode`:
 * each paragraph carrying `attrs.sectionProps` closes a preceding section, and `doc.attrs.sectionProps`
 * governs the final section.
 */
export function extractSectionPropsList(doc: DocumentNode): readonly SectionProps[] {
  const out: SectionProps[] = [];
  for (const block of doc.children) {
    if (block.kind === "paragraph" && block.attrs.sectionProps) {
      out.push(block.attrs.sectionProps);
    }
  }
  out.push(doc.attrs.sectionProps);
  return out;
}

/**
 * Computes the 0-based page offset of `pageIndex` within its section (`0` for the first page of a section).
 */
export function computePageOffsetInSection(pages: readonly PageBox[], pageIndex: number): number {
  const target = pages[pageIndex];
  if (!target) return 0;
  let offset = 0;
  for (let i = pageIndex - 1; i >= 0; i -= 1) {
    if (pages[i]?.sectionIndex === target.sectionIndex) {
      offset += 1;
    } else {
      break;
    }
  }
  return offset;
}

/**
 * Determines which header/footer slot variant (`first` | `even` | `default`) applies to a page.
 */
export function resolveHeaderFooterVariant(
  catalog: HeaderFooterCatalog,
  sectionIndex: number,
  pageOffsetInSection: number,
  displayPageNumber: number,
): HeaderFooterSlotVariant {
  if (pageOffsetInSection === 0 && catalog.sections[sectionIndex]?.differentFirstPage === true) {
    return "first";
  }
  if (catalog.oddAndEvenPages === true && displayPageNumber % 2 === 0) {
    return "even";
  }
  return "default";
}

function synthesizeFallbackSubflowDoc(
  sectionProps: SectionProps | undefined,
  kind: SubflowKind,
  variant: HeaderFooterSlotVariant,
  ownerSectionIndex: number,
): DocumentNode {
  const rawText =
    variant === "default"
      ? ((kind === "header" ? sectionProps?.headerText : sectionProps?.footerText) ?? "")
      : "";
  const idPrefix = `hf_fallback_${kind}_${variant}_sec${ownerSectionIndex}`;
  const inlineChildren = rawText.length > 0 ? [createText(rawText, [], `${idPrefix}_txt`)] : [];
  const para = createParagraph(inlineChildren, {}, `${idPrefix}_p`);
  return createDocument(
    [para],
    { sectionProps: sectionProps ?? DEFAULT_SECTION_PROPS },
    `${idPrefix}_doc`,
  );
}

/**
 * Resolves the authoritative header/footer subflow for an explicit `slotKey` using OOXML backward
 * `linkToPrevious` inheritance.
 */
export function resolveEffectiveSubflowForSlot(
  catalog: HeaderFooterCatalog,
  sectionPropsList: readonly SectionProps[],
  sectionIndex: number,
  slotKey: HeaderFooterSlotKey,
): ResolvedHeaderFooterSubflow {
  const safeSectionIndex = Math.max(0, sectionIndex);
  const [kind, variant] = slotKey.split(":") as [SubflowKind, HeaderFooterSlotVariant];

  for (let s = safeSectionIndex; s >= 0; s -= 1) {
    const secDef = catalog.sections[s];
    const explicitLink = secDef?.linkToPrevious?.[slotKey];
    const explicitSlot = secDef?.slots?.[slotKey];

    // Section 0 is strictly non-linked to prevent underflow regardless of rogue input.
    const isLinked =
      s === 0
        ? SECTION_0_DEFAULT_LINK
        : explicitLink !== undefined
          ? explicitLink
          : explicitSlot !== undefined
            ? false
            : SUBSEQUENT_DEFAULT_LINK;

    if (isLinked) {
      continue;
    }

    if (explicitSlot !== undefined) {
      return {
        ownerSectionIndex: s,
        kind,
        variant,
        slotKey,
        subflowDoc: explicitSlot,
        inherited: s !== safeSectionIndex,
        synthesizedFallback: false,
      };
    }

    // Explicitly unlinked at section `s` (or reached section 0) with no rich DocumentNode slot:
    // synthesize a deterministic 1-paragraph DocumentNode from owner section `s` without mutating `catalog`.
    const fallbackDoc = synthesizeFallbackSubflowDoc(
      sectionPropsList[s] ?? sectionPropsList[safeSectionIndex],
      kind,
      variant,
      s,
    );
    return {
      ownerSectionIndex: s,
      kind,
      variant,
      slotKey,
      subflowDoc: fallbackDoc,
      inherited: s !== safeSectionIndex,
      synthesizedFallback: true,
    };
  }

  // Unreachable because s === 0 always has isLinked === false; defensive fallback.
  const fallbackDoc = synthesizeFallbackSubflowDoc(
    sectionPropsList[0] ?? sectionPropsList[safeSectionIndex],
    kind,
    variant,
    0,
  );
  return {
    ownerSectionIndex: 0,
    kind,
    variant,
    slotKey,
    subflowDoc: fallbackDoc,
    inherited: safeSectionIndex !== 0,
    synthesizedFallback: true,
  };
}

/**
 * Resolves the authoritative header/footer subflow for a page using OOXML backward
 * `linkToPrevious` inheritance.
 *
 * Invariants:
 * - Section 0 NEVER links to previous (even if caller passed `linkToPrevious[slotKey] = true`).
 * - Always terminates in `<= sectionIndex + 1` hops with `0 <= ownerSectionIndex <= sectionIndex`.
 * - Never mutates `catalog` or `sectionPropsList`.
 */
export function resolveEffectiveSubflow(
  catalog: HeaderFooterCatalog,
  sectionPropsList: readonly SectionProps[],
  sectionIndex: number,
  pageOffsetInSection: number,
  displayPageNumber: number,
  kind: SubflowKind,
): ResolvedHeaderFooterSubflow {
  const safeSectionIndex = Math.max(0, sectionIndex);
  const variant = resolveHeaderFooterVariant(
    catalog,
    safeSectionIndex,
    pageOffsetInSection,
    displayPageNumber,
  );
  const slotKey = makeHeaderFooterSlotKey(kind, variant);
  return resolveEffectiveSubflowForSlot(catalog, sectionPropsList, safeSectionIndex, slotKey);
}

interface BandMeasuredFragment {
  readonly kind: ElementKind;
  readonly text: string;
  readonly marks: MarkSet;
  readonly relFrom: number;
  readonly relTo: number;
  readonly width: number;
  readonly isDynamicField: boolean;
}

interface BandMeasuredLine {
  readonly relFrom: number;
  readonly relTo: number;
  readonly height: number;
  readonly fragments: readonly BandMeasuredFragment[];
}

function charAdvanceWidth(cp: number, bold: boolean): number {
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

function breakSubflowParagraph(
  para: ParagraphNode,
  maxWidth: number,
  displayPageStr: string,
  totalPagesStr: string,
): readonly BandMeasuredLine[] {
  if (para.children.length === 0) {
    return [{ relFrom: 0, relTo: 0, height: BAND_LINE_HEIGHT, fragments: [] }];
  }

  const lines: BandMeasuredLine[] = [];
  let currentFrags: BandMeasuredFragment[] = [];
  let lineX = 0;
  let lineStartRel = 0;
  let relCursor = 0;

  const flushLine = (endRel: number): void => {
    lines.push({
      relFrom: lineStartRel,
      relTo: endRel,
      height: BAND_LINE_HEIGHT,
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

function materializeSubflowTableRowLines(
  row: TableRowNode,
  rowOpenPos: number,
  tableId: string,
  xStart: number,
  yStart: number,
  availableWidth: number,
  displayPageStr: string,
  totalPagesStr: string,
): { readonly lines: readonly LineBox[]; readonly rowHeight: number } {
  const colCount = Math.max(1, row.children.length);
  const colWidth = Math.floor(availableWidth / colCount);
  const lines: LineBox[] = [];
  let maxCellHeight = BAND_LINE_HEIGHT;
  let cellOpenCursor = rowOpenPos + 1;

  for (let c = 0; c < row.children.length; c += 1) {
    const cell = row.children[c]!;
    const cellX = xStart + c * colWidth;
    let cellY = yStart;
    let blockOpenCursor = cellOpenCursor + 1;

    for (const block of cell.children) {
      if (block.kind === "paragraph") {
        const innerStart = blockOpenCursor + 1;
        const rawLines = breakSubflowParagraph(
          block,
          Math.max(40, colWidth - 8),
          displayPageStr,
          totalPagesStr,
        );
        for (const rl of rawLines) {
          let fx = cellX + 4;
          const frags: InlineFragmentBox[] = rl.fragments.map((rf) => {
            const box: InlineFragmentBox = {
              kind: rf.kind,
              text: rf.text,
              marks: rf.marks,
              posFrom: innerStart + rf.relFrom,
              posTo: innerStart + rf.relTo,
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
            posFrom: innerStart + rl.relFrom,
            posTo: innerStart + rl.relTo,
            fragments: frags,
          });
          cellY += rl.height;
        }
      } else {
        let nestedRowPos = blockOpenCursor + 1;
        for (const nestedRow of block.children) {
          const nested = materializeSubflowTableRowLines(
            nestedRow,
            nestedRowPos,
            block.id,
            cellX + 4,
            cellY,
            Math.max(40, colWidth - 8),
            displayPageStr,
            totalPagesStr,
          );
          lines.push(...nested.lines);
          cellY += nested.rowHeight;
          nestedRowPos += nodeSize(nestedRow);
        }
      }
      blockOpenCursor += nodeSize(block);
    }

    const usedHeight = cellY - yStart;
    if (usedHeight > maxCellHeight) maxCellHeight = usedHeight;
    cellOpenCursor += nodeSize(cell);
  }

  return { lines, rowHeight: maxCellHeight };
}

function layoutSingleBand(
  resolved: ResolvedHeaderFooterSubflow,
  bandX: number,
  bandY: number,
  bandWidth: number,
  bandHeight: number,
  displayPageNumber: number,
  totalPages: number,
): HeaderFooterBandLayout {
  const displayPageStr = String(displayPageNumber);
  const totalPagesStr = String(Math.max(1, totalPages));
  const lines: LineBox[] = [];
  let cursorY = bandY;
  let openPos = 0;
  let overflowed = false;
  const bandBottom = bandY + bandHeight;

  for (const block of resolved.subflowDoc.children) {
    if (block.kind === "paragraph") {
      const innerStart = openPos + 1;
      const rawLines = breakSubflowParagraph(block, bandWidth, displayPageStr, totalPagesStr);
      for (const rl of rawLines) {
        if (cursorY + rl.height > bandBottom && lines.length > 0) {
          overflowed = true;
        }
        let fx = bandX;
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

        lines.push({
          blockId: block.id,
          x: bandX,
          y: cursorY,
          width: bandWidth,
          height: rl.height,
          posFrom: innerStart + rl.relFrom,
          posTo: innerStart + rl.relTo,
          fragments: frags,
        });
        cursorY += rl.height;
      }
    } else {
      let rowOpenPos = openPos + 1;
      for (const row of block.children) {
        const measured = materializeSubflowTableRowLines(
          row,
          rowOpenPos,
          block.id,
          bandX,
          cursorY,
          bandWidth,
          displayPageStr,
          totalPagesStr,
        );
        if (cursorY + measured.rowHeight > bandBottom && lines.length > 0) {
          overflowed = true;
        }
        lines.push(...measured.lines);
        cursorY += measured.rowHeight;
        rowOpenPos += nodeSize(row);
      }
    }
    openPos += nodeSize(block);
  }

  const renderedText = lines
    .map((line) => line.fragments.map((frag) => frag.text).join(""))
    .join("\n");

  return {
    kind: resolved.kind,
    ownerSectionIndex: resolved.ownerSectionIndex,
    variant: resolved.variant,
    slotKey: resolved.slotKey,
    inherited: resolved.inherited,
    subflowDoc: resolved.subflowDoc,
    x: bandX,
    y: bandY,
    width: bandWidth,
    height: bandHeight,
    lines,
    renderedText,
    overflowed,
  };
}

/**
 * Lays out the resolved header subflow into the top margin band `[headerTopY, pageBox.marginTop)`
 * and the resolved footer subflow into the bottom margin band
 * `[pageBox.pageHeight - pageBox.marginBottom, pageBox.pageHeight - footerBottomOffset]`,
 * substituting `{PAGE}` and `{NUMPAGES}` dynamic fields accurately per page.
 */
export function layoutPageHeaderFooterBands(
  pageBox: PageBox,
  resolvedHeader: ResolvedHeaderFooterSubflow,
  resolvedFooter: ResolvedHeaderFooterSubflow,
  totalPages: number,
): PageHeaderFooterLayout {
  const bandX = pageBox.marginLeft;
  const bandWidth = Math.max(80, pageBox.pageWidth - pageBox.marginLeft - pageBox.marginRight);

  const headerTopY = Math.max(0, Math.min(HEADER_TOP_OFFSET, pageBox.marginTop - MIN_BAND_HEIGHT));
  const headerBottomY = Math.max(headerTopY + MIN_BAND_HEIGHT, pageBox.marginTop);
  const headerHeight = headerBottomY - headerTopY;

  const footerTopY = pageBox.pageHeight - pageBox.marginBottom;
  const footerBottomY = Math.max(
    footerTopY + MIN_BAND_HEIGHT,
    pageBox.pageHeight - FOOTER_BOTTOM_OFFSET,
  );
  const footerHeight = footerBottomY - footerTopY;

  const header = layoutSingleBand(
    resolvedHeader,
    bandX,
    headerTopY,
    bandWidth,
    headerHeight,
    pageBox.displayPageNumber,
    totalPages,
  );

  const footer = layoutSingleBand(
    resolvedFooter,
    bandX,
    footerTopY,
    bandWidth,
    footerHeight,
    pageBox.displayPageNumber,
    totalPages,
  );

  return {
    pageIndex: pageBox.pageIndex,
    displayPageNumber: pageBox.displayPageNumber,
    totalPages: Math.max(1, totalPages),
    header,
    footer,
  };
}

/**
 * Geometry-first pointer hit-test inside a header or footer margin band (ADR-06):
 * - Clicking inside a `{PAGE}` / `{NUMPAGES}` dynamic field bbox snaps strictly to `posFrom`;
 * - Clicking in trailing whitespace to the right of the field lands at `posTo`.
 */
export function hitTestHeaderFooterPoint(
  bandLayout: HeaderFooterBandLayout,
  pageLocalX: number,
  pageLocalY: number,
): HitTestResult {
  const maxPos = contentSize(bandLayout.subflowDoc);
  if (bandLayout.lines.length === 0) {
    return { pos: Math.min(1, maxPos), affinity: "forward", hitDynamicField: false };
  }

  let bestLine = bandLayout.lines[0]!;
  let bestDistY = Number.POSITIVE_INFINITY;
  let bestDistX = Number.POSITIVE_INFINITY;
  for (const line of bandLayout.lines) {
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

  if (bestLine.fragments.length === 0) {
    return { pos: bestLine.posFrom, affinity: "forward", hitDynamicField: false };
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

/**
 * Classifies a double-click at page-local coordinates into `"header"`, `"footer"`, or `"body"`.
 */
export function detectMarginBandDoubleClick(
  pageBox: PageBox,
  pageLocalX: number,
  pageLocalY: number,
): "header" | "footer" | "body" {
  if (pageLocalX < 0 || pageLocalX > pageBox.pageWidth) {
    return "body";
  }
  if (pageLocalY >= 0 && pageLocalY < pageBox.marginTop) {
    return "header";
  }
  if (pageLocalY >= pageBox.pageHeight - pageBox.marginBottom && pageLocalY <= pageBox.pageHeight) {
    return "footer";
  }
  return "body";
}
