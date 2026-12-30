import headerFooterSpecJson from "../../spec/header-footer-subflow.json" with { type: "json" };
import {
  contentSize,
  createDocument,
  createParagraph,
  createText,
  DEFAULT_SECTION_PROPS,
  type DocumentNode,
  nodeSize,
  type SectionProps,
} from "../l0-model/index.ts";
import {
  breakParagraphIntoLines,
  DETERMINISTIC_TEXT_MEASURER,
  type HitTestResult,
  hitTestLines,
  type InlineFragmentBox,
  type LineBox,
  type PageBox,
  type TextMeasurer,
} from "./primitives.ts";
import { paginateTableGrid, resolveTableGrid } from "./table-grid.ts";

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
 * Extracts section properties in forward section-index order from a body `DocumentNode`:
 * `doc.attrs.sectionProps` always governs Section 0, and each `section_break` block opens
 * the next section carrying its own `attrs.sectionProps`.
 */
export function extractSectionPropsList(doc: DocumentNode): readonly SectionProps[] {
  const out: SectionProps[] = [doc.attrs.sectionProps];
  for (const block of doc.children) {
    if (block.kind === "section_break") {
      out.push(block.attrs.sectionProps);
    }
  }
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
 * Resolves the authoritative header/footer subflow for an explicit `slotKey` using backward
 * `linkToPrevious` inheritance across sections.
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
 * Resolves the authoritative header/footer subflow for a page using backward
 * `linkToPrevious` inheritance across sections.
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

function layoutSingleBand(
  resolved: ResolvedHeaderFooterSubflow,
  bandX: number,
  bandY: number,
  bandWidth: number,
  bandHeight: number,
  displayPageNumber: number,
  totalPages: number,
  measurer: TextMeasurer = DETERMINISTIC_TEXT_MEASURER,
): HeaderFooterBandLayout {
  const displayPageStr = String(displayPageNumber);
  const totalPagesStr = String(Math.max(1, totalPages));
  const lines: LineBox[] = [];
  let cursorY = bandY;
  let openPos = 0;
  let overflowed = false;
  const bandBottom = bandY + bandHeight;

  for (let blockIdx = 0; blockIdx < resolved.subflowDoc.children.length; blockIdx += 1) {
    const block = resolved.subflowDoc.children[blockIdx]!;
    if (block.kind === "paragraph") {
      const innerStart = openPos + 1;
      const rawLines = breakParagraphIntoLines(block, bandWidth, displayPageStr, totalPagesStr, {
        lineHeight: BAND_LINE_HEIGHT,
        measurer,
      });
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
    } else if (block.kind === "table") {
      const grid = resolveTableGrid(block, openPos, bandWidth);
      const measured = paginateTableGrid(grid, {
        tableBlockIndex: blockIdx,
        xStart: bandX,
        cursorY,
        bodyBottom: cursorY + 100_000,
        displayPageStr,
        totalPagesStr,
        incomingToken: null,
        pageHasPriorContent: false,
        measurer,
      });
      if (cursorY + measured.consumedHeight > bandBottom && lines.length > 0) {
        overflowed = true;
      }
      lines.push(...measured.lines);
      cursorY += measured.consumedHeight;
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
  measurer: TextMeasurer = DETERMINISTIC_TEXT_MEASURER,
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
    measurer,
  );

  const footer = layoutSingleBand(
    resolvedFooter,
    bandX,
    footerTopY,
    bandWidth,
    footerHeight,
    pageBox.displayPageNumber,
    totalPages,
    measurer,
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
  measurer: TextMeasurer = DETERMINISTIC_TEXT_MEASURER,
): HitTestResult {
  const maxPos = contentSize(bandLayout.subflowDoc);
  return hitTestLines(bandLayout.lines, maxPos, pageLocalX, pageLocalY, { measurer });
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
