import { type DefaultTreeAdapterTypes, parseFragment, serialize } from "parse5";
import {
  addMark,
  type BlockNode,
  canonicalizeMarks,
  createAtom,
  createText,
  findMarkByType,
  getMarkAttrs,
  hasMarkType,
  type InlineNode,
  type Mark,
  type MarkSet,
  type MarkType,
  type ParagraphAttrs,
  type ParagraphNode,
  type TableNode,
} from "../../l0-model/index.ts";
import {
  buildParagraphFromInlines,
  buildTableFromRowInputs,
  isSafeCssColor,
  isSafeHref,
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
  "form",
  "link",
  "meta",
  "base",
  "applet",
  "title",
  "textarea",
  "xmp",
  "noembed",
  "noframes",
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
  "a",
  "span",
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

function isSafeResourceRef(raw: string): boolean {
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 256 && /^[a-zA-Z0-9._:/-]+$/.test(trimmed);
}

export interface ParsedHtmlClipboardFragment {
  readonly blocks: readonly BlockNode[];
  readonly imageRefs: readonly string[];
  readonly sanitizedHtml: string;
}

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

function isSafeCssFontFamily(raw: string): boolean {
  const value = raw.trim();
  return (
    value.length > 0 && value.length <= 120 && !/[;{}<>\\]|url\s*\(|expression\s*\(/i.test(value)
  );
}

function getElementAttr(node: ElementNode, name: string): string | undefined {
  for (const attr of node.attrs) {
    if (attr.name.toLowerCase() === name) return attr.value;
  }
  return undefined;
}

function parseSafeLinkAttrs(
  node: ElementNode,
): { readonly href: string; readonly title?: string } | null {
  const href = getElementAttr(node, "href")?.trim();
  if (!href || !isSafeHref(href)) return null;
  const title = getElementAttr(node, "title")?.trim();
  return title && title.length > 0 ? { href, title } : { href };
}

interface ParsedSpanStyle {
  readonly color?: string;
  readonly backgroundColor?: string;
  readonly fontSizePx?: number;
  readonly fontFamily?: string;
}

function parseSafeSpanStyle(node: ElementNode): ParsedSpanStyle {
  const style = getElementAttr(node, "style");
  if (!style) return {};
  let color: string | undefined;
  let backgroundColor: string | undefined;
  let fontSizePx: number | undefined;
  let fontFamily: string | undefined;
  for (const decl of style.split(";")) {
    const colon = decl.indexOf(":");
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (prop === "color" && isSafeCssColor(val)) {
      color = val;
    } else if (prop === "background-color" && isSafeCssColor(val)) {
      backgroundColor = val;
    } else if (prop === "font-size") {
      const pxMatch = /^(\d+(?:\.\d+)?)px$/i.exec(val);
      if (pxMatch) {
        const sizePx = Number(pxMatch[1]);
        if (Number.isFinite(sizePx) && sizePx >= 6 && sizePx <= 200) {
          fontSizePx = sizePx;
        }
      }
    } else if (prop === "font-family" && isSafeCssFontFamily(val)) {
      fontFamily = val;
    }
  }
  return {
    ...(color !== undefined ? { color } : {}),
    ...(backgroundColor !== undefined ? { backgroundColor } : {}),
    ...(fontSizePx !== undefined ? { fontSizePx } : {}),
    ...(fontFamily !== undefined ? { fontFamily } : {}),
  };
}

function extractMarksFromElement(node: ElementNode, tag: string): readonly Mark[] {
  const marks: Mark[] = [];
  const simple = mapTagToMark(tag);
  if (simple) {
    marks.push(simple);
  }
  if (tag === "a") {
    const link = parseSafeLinkAttrs(node);
    if (link) {
      marks.push({
        type: "link",
        attrs: {
          href: link.href,
          ...(link.title !== undefined ? { title: link.title } : {}),
        },
      });
    }
  }
  if (tag === "span") {
    const s = parseSafeSpanStyle(node);
    if (s.color !== undefined) marks.push({ type: "text_color", attrs: { color: s.color } });
    if (s.backgroundColor !== undefined) {
      marks.push({ type: "highlight", attrs: { color: s.backgroundColor } });
    }
    if (s.fontSizePx !== undefined) {
      marks.push({ type: "font_size", attrs: { sizePx: s.fontSizePx } });
    }
    if (s.fontFamily !== undefined) {
      marks.push({ type: "font_family", attrs: { family: s.fontFamily } });
    }
  }
  return marks;
}

function applyElementMarks(base: MarkSet, added: readonly Mark[]): MarkSet {
  let next = base;
  for (const m of added) {
    next = addMark(next, m);
  }
  return next;
}

function isHeadingTag(tag: string): boolean {
  return (
    tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4" || tag === "h5" || tag === "h6"
  );
}

function sanitizeElementAttrs(
  node: ElementNode,
  tag: string,
): Array<{ name: string; value: string }> {
  if (tag === "a") {
    const link = parseSafeLinkAttrs(node);
    if (!link) return [];
    const attrs: Array<{ name: string; value: string }> = [{ name: "href", value: link.href }];
    if (link.title !== undefined) attrs.push({ name: "title", value: link.title });
    return attrs;
  }
  if (tag === "span") {
    const s = parseSafeSpanStyle(node);
    const safeDecls: string[] = [];
    if (s.color !== undefined) safeDecls.push(`color:${s.color}`);
    if (s.backgroundColor !== undefined) safeDecls.push(`background-color:${s.backgroundColor}`);
    if (s.fontSizePx !== undefined) safeDecls.push(`font-size:${s.fontSizePx}px`);
    if (s.fontFamily !== undefined) safeDecls.push(`font-family:${s.fontFamily}`);
    return safeDecls.length > 0 ? [{ name: "style", value: safeDecls.join(";") }] : [];
  }
  if (tag === "img") {
    const ref = getElementAttr(node, "data-ref")?.trim();
    return ref && isSafeResourceRef(ref) ? [{ name: "data-ref", value: ref }] : [];
  }
  return [];
}

function buildSanitizedFragmentAst(rawHtml: string): DocumentFragmentNode {
  const inputFragment = parseFragment(rawHtml);
  const outFragment: DocumentFragmentNode = {
    nodeName: "#document-fragment",
    childNodes: [],
  };

  const sanitizeNodes = (
    nodes: readonly ChildNode[],
    parent: DocumentFragmentNode | ElementNode,
  ): ChildNode[] => {
    const out: ChildNode[] = [];
    for (const node of nodes) {
      if (isTextNode(node)) {
        if (node.value.length > 0) {
          out.push(makeTextNode(node.value, parent));
        }
        continue;
      }
      if (!isElement(node)) continue; // Drops comments, doctypes, etc.
      const tag = node.tagName.toLowerCase();
      if (DROPPED_SUBTREE_TAGS.has(tag)) continue;

      if (tag === "img") {
        const safeAttrs = sanitizeElementAttrs(node, tag);
        if (safeAttrs.length > 0) {
          out.push(makeElement("img", parent, undefined, safeAttrs));
        }
        continue;
      }

      if (!ALLOWED_TAGS.has(tag)) {
        out.push(...sanitizeNodes(node.childNodes, parent));
        continue;
      }

      const safeAttrs = sanitizeElementAttrs(node, tag);
      const cleanEl = makeElement(
        tag,
        parent,
        (el) => sanitizeNodes(node.childNodes, el),
        safeAttrs,
      );
      out.push(cleanEl);
    }
    return out;
  };

  outFragment.childNodes = sanitizeNodes(inputFragment.childNodes, outFragment);
  return outFragment;
}

/**
 * Single authoritative HTML fragment sanitizer powered exclusively by `parse5` AST.
 * Drops dangerous subtrees (`script`, `style`, `svg`, `iframe`, `math`, `form`, etc.),
 * strips all comments/event handlers/unsafe URLs/raw styles, and re-serializes strictly
 * allowlisted tags and validated attributes.
 */
export function sanitizeHtmlFragment(rawHtml: string): string {
  if (typeof rawHtml !== "string" || rawHtml.trim().length === 0) {
    return "";
  }
  return serialize(buildSanitizedFragmentAst(rawHtml));
}

/**
 * Parses and sanitizes an inbound HTML clipboard fragment via the single `parse5` AST exit,
 * returning structured L0 blocks, referenced `data-ref` image IDs, and sanitized HTML.
 * Returns `null` when the sanitized fragment has neither textual/structural content nor image refs.
 */
export function parseHtmlClipboardFragment(rawHtml: string): ParsedHtmlClipboardFragment | null {
  if (typeof rawHtml !== "string" || rawHtml.trim().length === 0) {
    return null;
  }

  const fragment = buildSanitizedFragmentAst(rawHtml);
  const sanitizedHtml = serialize(fragment);
  if (sanitizedHtml.trim().length === 0) {
    return null;
  }
  const blocks: BlockNode[] = [];
  const imageRefs: string[] = [];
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

  const collectImageRef = (node: ElementNode): void => {
    const ref = getElementAttr(node, "data-ref")?.trim();
    if (ref && isSafeResourceRef(ref)) {
      imageRefs.push(ref);
    }
  };

  const collectInlineChildren = (
    nodes: readonly ChildNode[],
    marks: MarkSet,
    target: InlineNode[],
  ): void => {
    for (const node of nodes) {
      if (isTextNode(node)) {
        if (node.value.length > 0) {
          target.push(createText(node.value, marks));
        }
        continue;
      }
      if (!isElement(node)) continue; // Drops comments, doctypes, etc.
      const tag = node.tagName.toLowerCase();
      if (DROPPED_SUBTREE_TAGS.has(tag)) continue;

      if (tag === "img") {
        collectImageRef(node);
        continue;
      }

      if (tag === "br") {
        target.push(createAtom("hard_break"));
        continue;
      }

      const elemMarks = extractMarksFromElement(node, tag);
      if (elemMarks.length > 0) {
        collectInlineChildren(node.childNodes, applyElementMarks(marks, elemMarks), target);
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
            collectInlineChildren(child.childNodes, canonicalizeMarks([]), cellInlines);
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

  const walkBlockChildren = (nodes: readonly ChildNode[], marks: MarkSet): void => {
    for (const node of nodes) {
      if (isTextNode(node)) {
        const value = node.value;
        if (value.length === 0) continue;
        if (value.trim().length === 0 && activeParaAttrs === null && activeInlines.length === 0) {
          continue;
        }
        activeInlines.push(createText(value, marks));
        continue;
      }

      if (!isElement(node)) continue; // Drops comments, etc.
      const tag = node.tagName.toLowerCase();
      if (DROPPED_SUBTREE_TAGS.has(tag)) continue;

      if (tag === "img") {
        collectImageRef(node);
        continue;
      }

      if (!ALLOWED_TAGS.has(tag)) {
        // Unwrap unknown non-dangerous elements and discard attributes.
        walkBlockChildren(node.childNodes, marks);
        continue;
      }

      if (tag === "br") {
        activeInlines.push(createAtom("hard_break"));
        continue;
      }

      const elemMarks = extractMarksFromElement(node, tag);
      if (elemMarks.length > 0 || tag === "a" || tag === "span") {
        collectInlineChildren(
          node.childNodes,
          elemMarks.length > 0 ? applyElementMarks(marks, elemMarks) : marks,
          activeInlines,
        );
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
        collectInlineChildren(node.childNodes, marks, activeInlines);
        flushTopParagraph();
        continue;
      }

      walkBlockChildren(node.childNodes, marks);
    }
  };

  walkBlockChildren(fragment.childNodes, canonicalizeMarks([]));
  flushTopParagraph();

  const hasBlockContent = blocks.some((b) =>
    b.kind === "paragraph" ? b.children.length > 0 : true,
  );
  if (!hasBlockContent && imageRefs.length === 0) {
    return null;
  }

  return {
    blocks: blocks.length > 0 ? blocks : [buildParagraphFromInlines([])],
    imageRefs,
    sanitizedHtml,
  };
}

/**
 * Pure AST-based HTML fragment sanitizer & parser powered by `parse5`.
 * Completely drops `<script>`, `<style>`, comments, and all attributes (`on*`, `javascript:`, etc.)
 * at the AST level with zero regex HTML parsing.
 */
export function parseHtmlFragmentToBlocks(html: string): readonly BlockNode[] {
  const parsed = parseHtmlClipboardFragment(html);
  return parsed ? parsed.blocks : [buildParagraphFromInlines([])];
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
  attrs: Array<{ name: string; value: string }> = [],
): ElementNode {
  const el: ElementNode = {
    nodeName: tagName,
    tagName,
    attrs,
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
  const wrap = (tag: string, attrs: Array<{ name: string; value: string }> = []): void => {
    const wrapper = makeElement(tag, parent, undefined, attrs);
    current.parentNode = wrapper;
    wrapper.childNodes = [current];
    current = wrapper;
  };
  if (hasMarkType(node.marks, "underline")) wrap("u");
  if (hasMarkType(node.marks, "italic")) wrap("i");
  if (hasMarkType(node.marks, "bold")) wrap("b");

  const styles: string[] = [];
  const colorMark = findMarkByType(node.marks, "text_color");
  const colorVal = colorMark ? getMarkAttrs(colorMark)?.color : undefined;
  if (typeof colorVal === "string" && isSafeCssColor(colorVal)) {
    styles.push(`color:${colorVal}`);
  }
  const highlightMark = findMarkByType(node.marks, "highlight");
  const highlightVal = highlightMark ? getMarkAttrs(highlightMark)?.color : undefined;
  if (typeof highlightVal === "string" && isSafeCssColor(highlightVal)) {
    styles.push(`background-color:${highlightVal}`);
  }
  const fontSizeMark = findMarkByType(node.marks, "font_size");
  const sizeVal = fontSizeMark ? getMarkAttrs(fontSizeMark)?.sizePx : undefined;
  if (typeof sizeVal === "number" && Number.isFinite(sizeVal) && sizeVal >= 6 && sizeVal <= 200) {
    styles.push(`font-size:${sizeVal}px`);
  }
  const fontFamilyMark = findMarkByType(node.marks, "font_family");
  const familyVal = fontFamilyMark ? getMarkAttrs(fontFamilyMark)?.family : undefined;
  if (typeof familyVal === "string" && isSafeCssFontFamily(familyVal)) {
    styles.push(`font-family:${familyVal}`);
  }
  if (styles.length > 0) {
    wrap("span", [{ name: "style", value: styles.join(";") }]);
  }

  const linkMark = findMarkByType(node.marks, "link");
  const linkAttrs = linkMark ? getMarkAttrs(linkMark) : undefined;
  const href = typeof linkAttrs?.href === "string" ? linkAttrs.href : undefined;
  if (href && isSafeHref(href)) {
    const aAttrs: Array<{ name: string; value: string }> = [{ name: "href", value: href }];
    if (typeof linkAttrs?.title === "string" && linkAttrs.title.length > 0) {
      aAttrs.push({ name: "title", value: linkAttrs.title });
    }
    wrap("a", aAttrs);
  }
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
    if (blk.kind === "section_break") {
      i += 1;
      continue;
    }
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
