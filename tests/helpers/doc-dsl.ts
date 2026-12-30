import {
  type AnnotationEntry,
  type BlockNode,
  createAtom,
  createDocument,
  createParagraph,
  createSectionBreak,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  DEFAULT_SECTION_PROPS,
  type DocumentAttrs,
  type DocumentNode,
  type InlineAtomKind,
  type InlineNode,
  type Mark,
  nodeSize,
  type ParagraphAttrs,
  type SectionProps,
  type TableCellNode,
  type TableRowAttrs,
  type TableRowNode,
} from "../../src/l0-model/index.ts";
import { type CanonicalSelection, commitSelectionWrite } from "../../src/l2-selection/index.ts";

/**
 * ProseMirror-inspired Declarative Tagged Document Test DSL (`tests/helpers/doc-dsl.ts`).
 *
 * Eliminates fragile hand-written JSON AST fixtures (High-Frequency Root Cause #5 in retrospective-kb).
 * Supports inline tags inside strings:
 *   - `<a>` : selection anchor (or collapsed caret if `<b>` omitted)
 *   - `<b>` : selection head
 *   - `<bm:id>` ... `</bm:id>` : bookmark range (or `<bm:id/>` for empty point bookmark!)
 *   - `<cm:id>` ... `</cm:id>` : comment range
 *
 * Example:
 *   const s = buildTaggedDoc([
 *     tp("Hello <a><bm:k1>world</bm:k1><b>!"),
 *     ttable(trow(tcell(tp("A1")), tcell(tp("B1"))))
 *   ]);
 */

export type TaggedChild =
  string | { readonly __dslInline: InlineNode } | { readonly __dslBold: string };

export interface DslParagraphSpec {
  readonly __dslKind: "p";
  readonly children: readonly TaggedChild[];
  readonly attrs?: ParagraphAttrs;
  readonly id?: string;
}

export interface DslCellSpec {
  readonly __dslKind: "cell";
  readonly blocks: readonly (DslParagraphSpec | DslTableSpec)[];
}

export interface DslRowSpec {
  readonly __dslKind: "row";
  readonly cells: readonly DslCellSpec[];
  readonly attrs?: TableRowAttrs;
}

export interface DslTableSpec {
  readonly __dslKind: "table";
  readonly rows: readonly DslRowSpec[];
  readonly id?: string;
}

export interface DslSectionBreakSpec {
  readonly __dslKind: "section_break";
  readonly sectionProps?: SectionProps;
  readonly id?: string;
}

export type DslBlockSpec = DslParagraphSpec | DslTableSpec | DslSectionBreakSpec;

export function tsec(sectionProps?: SectionProps, id?: string): DslSectionBreakSpec {
  return {
    __dslKind: "section_break",
    ...(sectionProps !== undefined ? { sectionProps } : {}),
    ...(id !== undefined ? { id } : {}),
  };
}

export function tp(
  children: string | readonly TaggedChild[] = "",
  attrs?: ParagraphAttrs,
  id?: string,
): DslParagraphSpec {
  const arr = typeof children === "string" ? [children] : children;
  return {
    __dslKind: "p",
    children: arr,
    ...(attrs !== undefined ? { attrs } : {}),
    ...(id !== undefined ? { id } : {}),
  };
}

export function tbold(text: string): TaggedChild {
  return { __dslBold: text };
}

export function tatom(
  kind: InlineAtomKind,
  attrs: Readonly<Record<string, string | number | boolean>> = {},
): TaggedChild {
  return { __dslInline: createAtom(kind, attrs) };
}

export function tcell(...blocks: readonly (DslParagraphSpec | DslTableSpec)[]): DslCellSpec {
  return { __dslKind: "cell", blocks };
}

export function trow(cells: readonly DslCellSpec[], attrs?: TableRowAttrs): DslRowSpec {
  return {
    __dslKind: "row",
    cells,
    ...(attrs !== undefined ? { attrs } : {}),
  };
}

export function ttable(...rows: readonly DslRowSpec[]): DslTableSpec {
  return { __dslKind: "table", rows };
}

export interface BuiltTaggedState {
  readonly doc: DocumentNode;
  readonly annotations: readonly AnnotationEntry[];
  readonly selection: CanonicalSelection;
  readonly tags: Readonly<Record<string, number>>;
}

const TAG_REGEX = /<(\/?)(a|b|bm:[A-Za-z0-9_-]+|cm:[A-Za-z0-9_-]+)(\/?)>/g;

export function buildTaggedDoc(
  blocks: readonly DslBlockSpec[],
  docAttrs?: Partial<DocumentAttrs>,
): BuiltTaggedState {
  const tags: Record<string, number> = {};
  const openRanges = new Map<string, { kind: "bookmark" | "comment"; id: string; start: number }>();
  const annotations: AnnotationEntry[] = [];

  const parseTaggedText = (
    raw: string,
    marks: readonly Mark[],
    basePos: number,
  ): { inlines: InlineNode[]; consumedTokens: number } => {
    let lastIndex = 0;
    let localOffset = 0;
    const inlines: InlineNode[] = [];

    TAG_REGEX.lastIndex = 0;
    let match = TAG_REGEX.exec(raw);
    while (match !== null) {
      const plainChunk = raw.slice(lastIndex, match.index);
      if (plainChunk.length > 0) {
        inlines.push(createText(plainChunk, marks));
        localOffset += plainChunk.length;
      }

      const isClosing = match[1] === "/";
      const tagName = match[2]!;
      const isSelfClosing = match[3] === "/";
      const absPos = basePos + localOffset;

      if (tagName === "a" || tagName === "b") {
        tags[tagName] = absPos;
      } else if (tagName.startsWith("bm:") || tagName.startsWith("cm:")) {
        const kind = tagName.startsWith("bm:") ? "bookmark" : "comment";
        const id = tagName.slice(3);
        if (isSelfClosing) {
          annotations.push({
            id,
            kind,
            start: absPos,
            end: absPos,
            startAssoc: -1,
            endAssoc: -1,
          });
        } else if (!isClosing) {
          openRanges.set(`${kind}:${id}`, { kind, id, start: absPos });
        } else {
          const opened = openRanges.get(`${kind}:${id}`);
          if (!opened) {
            throw new Error(`Closing tag </${tagName}> without matching open tag.`);
          }
          openRanges.delete(`${kind}:${id}`);
          annotations.push({
            id,
            kind,
            start: opened.start,
            end: absPos,
            startAssoc: -1,
            endAssoc: -1,
          });
        }
      }

      lastIndex = match.index + match[0].length;
      match = TAG_REGEX.exec(raw);
    }

    const tail = raw.slice(lastIndex);
    if (tail.length > 0) {
      inlines.push(createText(tail, marks));
      localOffset += tail.length;
    }

    return { inlines, consumedTokens: localOffset };
  };

  const compileBlock = (spec: DslBlockSpec, openPos: number): BlockNode => {
    if (spec.__dslKind === "section_break") {
      return createSectionBreak(spec.sectionProps ?? DEFAULT_SECTION_PROPS, spec.id);
    }
    if (spec.__dslKind === "p") {
      let innerCursor = openPos + 1;
      const inlines: InlineNode[] = [];
      for (const ch of spec.children) {
        if (typeof ch === "string") {
          const parsed = parseTaggedText(ch, [], innerCursor);
          inlines.push(...parsed.inlines);
          innerCursor += parsed.consumedTokens;
        } else if ("__dslBold" in ch) {
          const parsed = parseTaggedText(ch.__dslBold, ["bold"], innerCursor);
          inlines.push(...parsed.inlines);
          innerCursor += parsed.consumedTokens;
        } else {
          inlines.push(ch.__dslInline);
          innerCursor += nodeSize(ch.__dslInline);
        }
      }
      return createParagraph(inlines, spec.attrs ?? {}, spec.id);
    }

    // Table
    let rowCursor = openPos + 1;
    const builtRows: TableRowNode[] = [];
    for (const r of spec.rows) {
      let cellCursor = rowCursor + 1;
      const builtCells: TableCellNode[] = [];
      for (const c of r.cells) {
        let bCursor = cellCursor + 1;
        const cellBlocks: BlockNode[] = [];
        for (const cb of c.blocks) {
          const built = compileBlock(cb, bCursor);
          cellBlocks.push(built);
          bCursor += nodeSize(built);
        }
        const cellNode = createTableCell(cellBlocks);
        builtCells.push(cellNode);
        cellCursor += nodeSize(cellNode);
      }
      const rowNode = createTableRow(builtCells, r.attrs ?? {});
      builtRows.push(rowNode);
      rowCursor += nodeSize(rowNode);
    }
    return createTable(builtRows, {}, spec.id);
  };

  let cursor = 0;
  const builtBlocks: BlockNode[] = [];
  for (const b of blocks) {
    const node = compileBlock(b, cursor);
    builtBlocks.push(node);
    cursor += nodeSize(node);
  }

  if (openRanges.size > 0) {
    throw new Error(`Unclosed annotation tags: ${[...openRanges.keys()].join(", ")}`);
  }

  const doc = createDocument(builtBlocks, docAttrs);
  const anchor = tags.a ?? 1;
  const head = tags.b ?? anchor;
  const selection = commitSelectionWrite(doc, { kind: "text", anchor, head }, "init");

  return { doc, annotations, selection, tags };
}
