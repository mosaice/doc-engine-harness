declare const __brand: unique symbol;

/** Compile-time Branded Type helper (zero runtime overhead). */
export type Brand<T, B extends string> = T & { readonly [__brand]: B };

/** Flat integer position in the document token stream [0 .. contentSize(doc)]. */
export type TokenPos = Brand<number, "TokenPos">;

/** UTF-8 byte offset (external FFI / storage boundary only; never mix with UTF-16). */
export type Utf8ByteOffset = Brand<number, "Utf8ByteOffset">;

/** UTF-16 code-unit offset (JS string / DOM / EditContext boundary). */
export type Utf16Offset = Brand<number, "Utf16Offset">;

export type SimpleMarkType = "bold" | "italic" | "underline";
export type ParameterizedMarkType =
  "text_color" | "highlight" | "font_size" | "font_family" | "link";
export type MarkType = SimpleMarkType | ParameterizedMarkType;

export type MarkAttrValue = string | number | boolean;
export type MarkAttrs = Readonly<Record<string, MarkAttrValue>>;

export interface MarkObject {
  readonly type: MarkType;
  readonly attrs?: MarkAttrs;
}

/**
 * Mark primitive supporting parameter-free string marks (`"bold"`, `"italic"`, `"underline"`)
 * as well as structured marks carrying optional `attrs` (e.g. `link`, `text_color`, `font_size`).
 */
export type Mark = MarkType | MarkObject;
export type MarkSet = readonly Mark[];

export type SectionBreakType = "nextPage" | "continuous" | "evenPage" | "oddPage";
export type PageOrientation = "portrait" | "landscape";
export type WritingDirection =
  "horizontal" | "vertical-rl" | "vertical-lr" | "rotate-90" | "rotate-270";

export interface SectionProps {
  readonly sectionType: SectionBreakType;
  readonly orientation: PageOrientation;
  readonly pageWidth: number;
  readonly pageHeight: number;
  readonly marginTop: number;
  readonly marginBottom: number;
  readonly marginLeft: number;
  readonly marginRight: number;
  readonly columns: number;
  readonly headerText?: string;
  readonly footerText?: string;
  readonly pageNumberStart?: number;
}

export interface FloatingObstacleSpec {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly offsetY: number;
}

export interface ParagraphAttrs {
  readonly align?: "left" | "center" | "right";
  readonly listNumId?: number;
  readonly outlineLevel?: number;
  readonly textDirection?: "horizontal" | "vertical-rl" | "vertical-lr";
  readonly isPageBreakOnly?: boolean;
  /** Optional anchored floating objects used by L8 intersection warm-start layout. */
  readonly floatingObstacles?: readonly FloatingObstacleSpec[];
}

export interface SectionBreakAttrs {
  /** Section properties governing the new section opened by this explicit break. */
  readonly sectionProps: SectionProps;
}

export interface TableAttrs {
  readonly preferredWidthMode?: "auto" | "pct" | "px";
  readonly preferredWidthValue?: number;
  readonly tblLayout?: "autofit" | "fixed";
}

export interface TableRowAttrs {
  readonly isHeader?: boolean;
}

export interface TableCellAttrs {
  readonly colSpan?: number;
  readonly rowSpan?: number;
  readonly widthPct?: number;
  readonly textDirection?: WritingDirection;
}

export interface DocumentAttrs {
  /** Section 0 properties carried on the document root. */
  readonly sectionProps: SectionProps;
  readonly trackRevisions?: boolean;
  readonly readOnly?: boolean;
}

export type InlineAtomKind =
  "inline_image" | "inline_math" | "page_number" | "num_pages" | "comment_ref" | "hard_break";

export interface TextNode {
  readonly kind: "text";
  readonly id: string;
  readonly text: string;
  readonly marks: MarkSet;
}

export interface InlineAtomNode {
  readonly kind: InlineAtomKind;
  readonly id: string;
  readonly attrs: Readonly<Record<string, string | number | boolean>>;
  readonly marks: MarkSet;
}

export type InlineNode = TextNode | InlineAtomNode;

export interface ParagraphNode {
  readonly kind: "paragraph";
  readonly id: string;
  readonly attrs: ParagraphAttrs;
  readonly children: readonly InlineNode[];
}

export interface TableCellNode {
  readonly kind: "table_cell";
  readonly id: string;
  readonly attrs: TableCellAttrs;
  readonly children: readonly BlockNode[];
}

export interface TableRowNode {
  readonly kind: "table_row";
  readonly id: string;
  readonly attrs: TableRowAttrs;
  readonly children: readonly TableCellNode[];
}

export interface TableNode {
  readonly kind: "table";
  readonly id: string;
  readonly attrs: TableAttrs;
  readonly children: readonly TableRowNode[];
}

export interface SectionBreakNode {
  readonly kind: "section_break";
  readonly id: string;
  readonly attrs: SectionBreakAttrs;
}

export type BlockNode = ParagraphNode | TableNode | SectionBreakNode;

export interface DocumentNode {
  readonly kind: "document";
  readonly id: string;
  readonly attrs: DocumentAttrs;
  readonly children: readonly BlockNode[];
}

export type ContainerNode = DocumentNode | TableNode | TableRowNode | TableCellNode | ParagraphNode;

export type AnyDocNode = ContainerNode | InlineNode | SectionBreakNode;

export type AnnotationKind = "bookmark" | "comment";

export interface AnnotationEntry {
  readonly id: string;
  readonly kind: AnnotationKind;
  readonly start: number;
  readonly end: number;
  readonly startAssoc: -1 | 1;
  readonly endAssoc: -1 | 1;
  readonly text?: string;
}

export type AnnotationTable = readonly AnnotationEntry[];

export interface PathFrame {
  readonly node: ContainerNode;
  readonly childIndex: number;
  /** Token position of the first child inside `node` (0 for root document). */
  readonly contentStartPos: number;
}

export interface ResolvedPos {
  readonly pos: TokenPos;
  /** Number of non-root container ancestors (0 = directly inside root document). */
  readonly depth: number;
  readonly parent: ContainerNode;
  /** Token offset from the start of `parent`'s content. */
  readonly parentOffset: number;
  /** Index of the child immediately after `pos` inside `parent` (or children.length at end). */
  readonly index: number;
  /** Offset inside a split text node when `pos` falls strictly inside a TextNode; otherwise 0. */
  readonly textOffset: number;
  /** Full ancestor chain from root `document` (index 0) down to `parent` (index `depth`). */
  readonly path: readonly PathFrame[];
  readonly nodeBefore: AnyDocNode | null;
  readonly nodeAfter: AnyDocNode | null;
}

export const DEFAULT_SECTION_PROPS: SectionProps = Object.freeze({
  sectionType: "nextPage",
  orientation: "portrait",
  pageWidth: 595,
  pageHeight: 842,
  marginTop: 56,
  marginBottom: 56,
  marginLeft: 56,
  marginRight: 56,
  columns: 1,
  headerText: "DocEngine Harness",
  footerText: "Confidential Reference",
});
