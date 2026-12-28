import { type DefaultTreeAdapterTypes, parseFragment, serialize } from "parse5";
import {
  type BlockNode,
  createAtom,
  createText,
  type InlineNode,
  type MarkType,
  type ParagraphAttrs,
  type ParagraphNode,
  type TableNode,
} from "../../l0-model/index.ts";
import {
  buildParagraphFromInlines,
  buildTableFromRowInputs,
  mergeAdjacentTextInlines,
  type ParsedTableRowInput,
} from "./types.ts";

type ChildNode = DefaultTreeAdapterTypes.ChildNode;
type ElementNode = DefaultTreeAdapterTypes.Element;
type TextNode = DefaultTreeAdapterTypes.TextNode;
type DocumentFragmentNode = DefaultTreeAdapterTypes.DocumentFragment;

const DROPPED_SUBTREE_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "noscript",
  "template",
  "svg",
  "math",
]);

const ALLOWED_TAGS = new Set([
  "p",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "br",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
]);

const XHTML_NS = "http://www.w3.org/1999/xhtml" as ElementNode["namespaceURI"];

function isElement(node: ChildNode): node is ElementNode {
  return "tagName" in node;
}

function isTextNode(node: ChildNode): node is TextNode {
  return node.nodeName === "#text";
}

function mapTagToMark(tag: string): MarkType | null {
  if (tag === "b" || tag === "strong") return "bold";
  if (tag === "i" || tag === "em") return "italic";
  if (tag === "u") return "underline";
  return null;
}

function activeMarksArray(marks: ReadonlySet<MarkType>): MarkType[] {
  const out: MarkType[] = [];
  if (marks.has("bold")) out.push("bold");
  if (marks.has("italic")) out.push("italic");
  if (marks.has("underline")) out.push("underline");
  return out;
}

function isHeadingTag(tag: string): boolean {
  return (
    tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4" || tag === "h5" || tag === "h6"
  );
}

/**
 * Pure AST-based HTML fragment sanitizer & parser powered by `parse5`.
 * Completely drops `<script>`, `<style>`, comments, and all attributes (`on*`, `javascript:`, etc.)
 * at the AST level with zero regex HTML parsing.
 */
export function parseHtmlFragmentToBlocks(html: string): readonly BlockNode[] {
  if (typeof html !== "string" || html.trim().length === 0) {
    return [buildParagraphFromInlines([])];
  }

  const fragment = parseFragment(html);
  const blocks: BlockNode[] = [];
  const listStack: number[] = [];

  let activeParaAttrs: ParagraphAttrs | null = null;
  let activeInlines: InlineNode[] = [];

  const flushTopParagraph = (): void => {
    const merged = mergeAdjacentTextInlines(activeInlines);
    if (activeParaAttrs !== null || merged.length > 0) {
      blocks.push(buildParagraphFromInlines(merged, activeParaAttrs ?? {}));
    }
    activeParaAttrs = null;
    activeInlines = [];
  };

  const collectInlineChildren = (
    nodes: readonly ChildNode[],
    marks: Set<MarkType>,
    target: InlineNode[],
  ): void => {
    for (const node of nodes) {
      if (isTextNode(node)) {
        if (node.value.length > 0) {
          target.push(createText(node.value, activeMarksArray(marks)));
        }
        continue;
      }
      if (!isElement(node)) continue; // Drops comments, doctypes, etc.
      const tag = node.tagName.toLowerCase();
      if (DROPPED_SUBTREE_TAGS.has(tag)) continue;

      if (tag === "br") {
        target.push(createAtom("hard_break"));
        continue;
      }

      const mark = mapTagToMark(tag);
      if (mark) {
        const had = marks.has(mark);
        marks.add(mark);
        collectInlineChildren(node.childNodes, marks, target);
        if (!had) marks.delete(mark);
        continue;
      }

      // Allowed or unknown inline wrappers: recurse into children, discard tag & all attributes.
      collectInlineChildren(node.childNodes, marks, target);
    }
  };

  const collectTableRows = (nodes: readonly ChildNode[], outRows: ParsedTableRowInput[]): void => {
    for (const node of nodes) {
      if (!isElement(node)) continue;
      const tag = node.tagName.toLowerCase();
      if (DROPPED_SUBTREE_TAGS.has(tag)) continue;
      if (tag === "thead" || tag === "tbody" || tag === "tfoot") {
        collectTableRows(node.childNodes, outRows);
        continue;
      }
      if (tag === "tr") {
        const cells: { inlines: InlineNode[]; isHeader: boolean }[] = [];
        for (const child of node.childNodes) {
          if (!isElement(child)) continue;
          const cTag = child.tagName.toLowerCase();
          if (cTag === "th" || cTag === "td") {
            const cellInlines: InlineNode[] = [];
            collectInlineChildren(child.childNodes, new Set<MarkType>(), cellInlines);
            cells.push({
              inlines: [...mergeAdjacentTextInlines(cellInlines)],
              isHeader: cTag === "th",
            });
          }
        }
        if (cells.length > 0) {
          outRows.push({
            isHeader: cells.some((c) => c.isHeader),
            cells: cells.map((c) => ({ inlines: c.inlines })),
          });
        }
      }
    }
  };

  const walkBlockChildren = (nodes: readonly ChildNode[], marks: Set<MarkType>): void => {
    for (const node of nodes) {
      if (isTextNode(node)) {
        const value = node.value;
        if (value.length === 0) continue;
        if (value.trim().length === 0 && activeParaAttrs === null && activeInlines.length === 0) {
          continue;
        }
        activeInlines.push(createText(value, activeMarksArray(marks)));
        continue;
      }

      if (!isElement(node)) continue; // Drops comments, etc.
      const tag = node.tagName.toLowerCase();
      if (DROPPED_SUBTREE_TAGS.has(tag)) continue;

      if (!ALLOWED_TAGS.has(tag)) {
        // Unwrap unknown non-dangerous elements (e.g., <a>, <span>) and discard attributes.
        walkBlockChildren(node.childNodes, marks);
        continue;
      }

      if (tag === "br") {
        activeInlines.push(createAtom("hard_break"));
        continue;
      }

      const mark = mapTagToMark(tag);
      if (mark) {
        const had = marks.has(mark);
        marks.add(mark);
        collectInlineChildren(node.childNodes, marks, activeInlines);
        if (!had) marks.delete(mark);
        continue;
      }

      if (tag === "ul" || tag === "ol") {
        flushTopParagraph();
        listStack.push(tag === "ul" ? 1 : 2);
        walkBlockChildren(node.childNodes, marks);
        listStack.pop();
        flushTopParagraph();
        continue;
      }

      if (tag === "table") {
        flushTopParagraph();
        const rows: ParsedTableRowInput[] = [];
        collectTableRows(node.childNodes, rows);
        const table = buildTableFromRowInputs(rows);
        if (table) blocks.push(table);
        continue;
      }

      if (tag === "li" || tag === "p" || tag === "div" || isHeadingTag(tag)) {
        flushTopParagraph();
        const attrs: ParagraphAttrs =
          tag === "li"
            ? { listNumId: listStack[listStack.length - 1] ?? 1 }
            : isHeadingTag(tag)
              ? { outlineLevel: Number(tag[1]) }
              : {};
        activeParaAttrs = attrs;
        collectInlineChildren(node.childNodes, new Set<MarkType>(marks), activeInlines);
        flushTopParagraph();
        continue;
      }

      walkBlockChildren(node.childNodes, marks);
    }
  };

  walkBlockChildren(fragment.childNodes, new Set<MarkType>());
  flushTopParagraph();
  return blocks.length > 0 ? blocks : [buildParagraphFromInlines([])];
}

function makeTextNode(value: string, parentNode: DocumentFragmentNode | ElementNode): TextNode {
  return {
    nodeName: "#text",
    value,
    parentNode,
  };
}

function makeElement(
  tagName: string,
  parentNode: DocumentFragmentNode | ElementNode,
  buildChildren?: (el: ElementNode) => ChildNode[],
): ElementNode {
  const el: ElementNode = {
    nodeName: tagName,
    tagName,
    attrs: [],
    namespaceURI: XHTML_NS,
    childNodes: [],
    parentNode,
  };
  if (buildChildren) {
    el.childNodes = buildChildren(el);
  }
  return el;
}

function inlineNodeToAst(node: InlineNode, parent: ElementNode): ChildNode | null {
  if (node.kind === "hard_break") {
    return makeElement("br", parent);
  }
  if (node.kind === "page_number") {
    return makeTextNode("{PAGE}", parent);
  }
  if (node.kind === "num_pages") {
    return makeTextNode("{NUMPAGES}", parent);
  }
  if (node.kind !== "text") return null;

  let current: ChildNode = makeTextNode(node.text, parent);
  const wrap = (tag: string): void => {
    const wrapper = makeElement(tag, parent);
    current.parentNode = wrapper;
    wrapper.childNodes = [current];
    current = wrapper;
  };
  if (node.marks.includes("underline")) wrap("u");
  if (node.marks.includes("italic")) wrap("i");
  if (node.marks.includes("bold")) wrap("b");
  return current;
}

function paragraphChildrenToAst(p: ParagraphNode, parent: ElementNode): ChildNode[] {
  const out: ChildNode[] = [];
  for (const child of p.children) {
    const astNode = inlineNodeToAst(child, parent);
    if (astNode) out.push(astNode);
  }
  return out;
}

function tableToAst(table: TableNode, parent: DocumentFragmentNode): ElementNode {
  return makeElement("table", parent, (tableEl) =>
    table.children.map((row) =>
      makeElement("tr", tableEl, (trEl) => {
        const cellTag = row.attrs.isHeader ? "th" : "td";
        return row.children.map((cell) =>
          makeElement(cellTag, trEl, (cellEl) => {
            const nodes: ChildNode[] = [];
            cell.children.forEach((blk, bIdx) => {
              if (bIdx > 0) {
                nodes.push(makeElement("br", cellEl));
              }
              if (blk.kind === "paragraph") {
                nodes.push(...paragraphChildrenToAst(blk, cellEl));
              }
            });
            return nodes;
          }),
        );
      }),
    ),
  );
}

/**
 * Serializes L0 blocks into an HTML fragment using `parse5.serialize`
 * so all escaping is 100% spec-compliant.
 */
export function serializeBlocksToHtmlFragment(blocks: readonly BlockNode[]): string {
  const fragment: DocumentFragmentNode = {
    nodeName: "#document-fragment",
    childNodes: [],
  };

  let i = 0;
  while (i < blocks.length) {
    const blk = blocks[i]!;
    if (blk.kind === "table") {
      fragment.childNodes.push(tableToAst(blk, fragment));
      i += 1;
      continue;
    }

    if (blk.attrs.listNumId === 1 || blk.attrs.listNumId === 2) {
      const listNumId = blk.attrs.listNumId;
      const listTag = listNumId === 1 ? "ul" : "ol";
      const items: ParagraphNode[] = [];
      while (i < blocks.length) {
        const cur = blocks[i]!;
        if (cur.kind !== "paragraph" || cur.attrs.listNumId !== listNumId) break;
        items.push(cur);
        i += 1;
      }
      fragment.childNodes.push(
        makeElement(listTag, fragment, (listEl) =>
          items.map((item) =>
            makeElement("li", listEl, (liEl) => paragraphChildrenToAst(item, liEl)),
          ),
        ),
      );
      continue;
    }

    const level = blk.attrs.outlineLevel;
    const tag = level !== undefined && level >= 1 && level <= 6 ? `h${level}` : "p";
    fragment.childNodes.push(makeElement(tag, fragment, (el) => paragraphChildrenToAst(blk, el)));
    i += 1;
  }

  return serialize(fragment);
}
