import type {
  AlignType,
  BlockContent,
  ListItem,
  Paragraph,
  PhrasingContent,
  Root,
  Table,
  TableCell,
  TableRow,
} from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import {
  addMark,
  type BlockNode,
  canonicalizeMarks,
  createAtom,
  createSectionBreak,
  createText,
  findMarkByType,
  getMarkAttrs,
  hasMarkType,
  type InlineNode,
  type Mark,
  type MarkSet,
  type ParagraphAttrs,
  type ParagraphNode,
  removeMark,
  type TableNode,
} from "../../l0-model/index.ts";
import {
  buildBundleFromBlocks,
  buildParagraphFromInlines,
  buildTableFromRowInputs,
  type CanonicalDocBundle,
  type DocumentCodec,
  escapeTextAngleBrackets,
  isSafeCssColor,
  isSafeHref,
  mergeAdjacentTextInlines,
  type ParsedTableRowInput,
} from "./types.ts";

const markdownParser = unified().use(remarkParse).use(remarkGfm);
const markdownStringifier = unified()
  .use(remarkGfm, { tableCellPadding: true, tablePipeAlign: false })
  .use(remarkStringify, { bullet: "-", emphasis: "*", strong: "*" });

function pushTextWithDynamicTokens(text: string, marks: MarkSet, out: InlineNode[]): void {
  if (text.length === 0) return;
  let i = 0;
  let buf = "";

  const flushBuf = (): void => {
    if (buf.length > 0) {
      out.push(createText(buf, marks));
      buf = "";
    }
  };

  while (i < text.length) {
    if (text.startsWith("{PAGE}", i)) {
      flushBuf();
      out.push(createAtom("page_number"));
      i += 6;
      continue;
    }
    if (text.startsWith("{NUMPAGES}", i)) {
      flushBuf();
      out.push(createAtom("num_pages"));
      i += 10;
      continue;
    }
    buf += text[i]!;
    i += 1;
  }
  flushBuf();
}

const SAFE_COLOR_SPAN_OPEN_RE = /^<span\s+style=(?:"([^"]*)"|'([^']*)')\s*>$/i;

function parseSafeColorSpanTag(rawTag: string): string | null {
  const match = SAFE_COLOR_SPAN_OPEN_RE.exec(rawTag.trim());
  if (!match) return null;
  const styleText = (match[1] ?? match[2] ?? "").trim();
  const decls = styleText
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (decls.length !== 1) return null;
  const decl = decls[0]!;
  const colon = decl.indexOf(":");
  if (colon === -1) return null;
  const prop = decl.slice(0, colon).trim().toLowerCase();
  const val = decl.slice(colon + 1).trim();
  if (prop !== "color" || !isSafeCssColor(val)) return null;
  return val;
}

function collectInlinesFromPhrasing(
  nodes: readonly PhrasingContent[],
  activeMarks: MarkSet,
  out: InlineNode[],
): void {
  let currentMarks = activeMarks;
  const colorStack: Array<Mark | undefined> = [];
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        pushTextWithDynamicTokens(node.value, currentMarks, out);
        break;
      case "strong": {
        collectInlinesFromPhrasing(node.children, addMark(currentMarks, "bold"), out);
        break;
      }
      case "emphasis": {
        collectInlinesFromPhrasing(node.children, addMark(currentMarks, "italic"), out);
        break;
      }
      case "delete":
        collectInlinesFromPhrasing(node.children, currentMarks, out);
        break;
      case "link": {
        const nextMarks = isSafeHref(node.url)
          ? addMark(currentMarks, {
              type: "link",
              attrs: {
                href: node.url.trim(),
                ...(typeof node.title === "string" && node.title.length > 0
                  ? { title: node.title }
                  : {}),
              },
            })
          : currentMarks;
        collectInlinesFromPhrasing(node.children, nextMarks, out);
        break;
      }
      case "inlineCode":
        pushTextWithDynamicTokens(node.value, currentMarks, out);
        break;
      case "break":
        out.push(createAtom("hard_break"));
        break;
      case "html": {
        const rawTrimmed = node.value.trim();
        const tag = rawTrimmed.toLowerCase();
        if (tag === "<u>") {
          currentMarks = addMark(currentMarks, "underline");
        } else if (tag === "</u>") {
          currentMarks = removeMark(currentMarks, "underline");
        } else if (tag === "</span>") {
          if (colorStack.length > 0) {
            const prevColor = colorStack.pop();
            currentMarks = prevColor
              ? addMark(currentMarks, prevColor)
              : removeMark(currentMarks, "text_color");
          }
        } else if (tag === "<br>" || tag === "<br/>" || tag === "<br />") {
          out.push(createAtom("hard_break"));
        } else {
          const safeColor = parseSafeColorSpanTag(rawTrimmed);
          if (safeColor !== null) {
            colorStack.push(findMarkByType(currentMarks, "text_color"));
            currentMarks = addMark(currentMarks, {
              type: "text_color",
              attrs: { color: safeColor },
            });
          }
        }
        break;
      }
      default:
        break;
    }
  }
}

function phrasingToInlines(nodes: readonly PhrasingContent[]): readonly InlineNode[] {
  const out: InlineNode[] = [];
  collectInlinesFromPhrasing(nodes, canonicalizeMarks([]), out);
  return mergeAdjacentTextInlines(out);
}

function normalizeAlign(align: AlignType | undefined): "left" | "center" | "right" | undefined {
  if (align === "left" || align === "center" || align === "right") return align;
  return undefined;
}

function convertMdastBlock(node: BlockContent, out: BlockNode[]): void {
  switch (node.type) {
    case "heading": {
      const attrs: ParagraphAttrs = { outlineLevel: node.depth };
      out.push(buildParagraphFromInlines(phrasingToInlines(node.children), attrs));
      break;
    }
    case "paragraph": {
      out.push(buildParagraphFromInlines(phrasingToInlines(node.children), {}));
      break;
    }
    case "list": {
      const listNumId = node.ordered ? 2 : 1;
      for (const item of node.children) {
        if (item.children.length === 0) {
          out.push(buildParagraphFromInlines([], { listNumId }));
          continue;
        }
        for (const child of item.children) {
          if (child.type === "paragraph") {
            out.push(buildParagraphFromInlines(phrasingToInlines(child.children), { listNumId }));
          } else if (child.type === "heading") {
            out.push(
              buildParagraphFromInlines(phrasingToInlines(child.children), {
                listNumId,
                outlineLevel: child.depth,
              }),
            );
          } else {
            convertMdastBlock(child as BlockContent, out);
          }
        }
      }
      break;
    }
    case "table": {
      const aligns = node.align ?? [];
      const rows: ParsedTableRowInput[] = node.children.map((row, rowIdx) => ({
        isHeader: rowIdx === 0,
        cells: row.children.map((cell, colIdx) => {
          const align = normalizeAlign(aligns[colIdx]);
          return {
            inlines: phrasingToInlines(cell.children),
            ...(align !== undefined ? { align } : {}),
          };
        }),
      }));
      const built = buildTableFromRowInputs(rows);
      if (built) out.push(built);
      break;
    }
    case "code": {
      out.push(buildParagraphFromInlines([createText(node.value)], {}));
      break;
    }
    case "blockquote": {
      for (const child of node.children) {
        convertMdastBlock(child as BlockContent, out);
      }
      break;
    }
    case "thematicBreak": {
      out.push(createSectionBreak());
      break;
    }
    case "html": {
      // Ignore raw block-level HTML for safety.
      break;
    }
    default:
      break;
  }
}

function inlineNodeToPhrasing(node: InlineNode): PhrasingContent[] {
  if (node.kind === "hard_break") {
    return [{ type: "html", value: "<br>" }];
  }
  if (node.kind === "page_number") {
    return [{ type: "text", value: "{PAGE}" }];
  }
  if (node.kind === "num_pages") {
    return [{ type: "text", value: "{NUMPAGES}" }];
  }
  if (node.kind !== "text") {
    return [];
  }

  let content: PhrasingContent[] =
    node.text.includes("<") || node.text.includes(">")
      ? [{ type: "html", value: escapeTextAngleBrackets(node.text) }]
      : [{ type: "text", value: node.text }];

  if (hasMarkType(node.marks, "underline")) {
    content = [{ type: "html", value: "<u>" }, ...content, { type: "html", value: "</u>" }];
  }
  if (hasMarkType(node.marks, "italic")) {
    content = [{ type: "emphasis", children: content }];
  }
  if (hasMarkType(node.marks, "bold")) {
    content = [{ type: "strong", children: content }];
  }
  const colorMark: Mark | undefined = findMarkByType(node.marks, "text_color");
  const colorVal = colorMark ? getMarkAttrs(colorMark)?.color : undefined;
  if (typeof colorVal === "string" && isSafeCssColor(colorVal)) {
    content = [
      { type: "html", value: `<span style="color:${colorVal}">` },
      ...content,
      { type: "html", value: "</span>" },
    ];
  }
  const linkMark: Mark | undefined = findMarkByType(node.marks, "link");
  const linkAttrs = linkMark ? getMarkAttrs(linkMark) : undefined;
  const href = typeof linkAttrs?.href === "string" ? linkAttrs.href : undefined;
  if (href && isSafeHref(href)) {
    const title = typeof linkAttrs?.title === "string" ? linkAttrs.title : null;
    content = [{ type: "link", url: href, title, children: content }];
  }
  return content;
}

function paragraphInlinesToPhrasing(p: ParagraphNode): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  for (const child of p.children) {
    out.push(...inlineNodeToPhrasing(child));
  }
  return out;
}

function tableNodeToMdast(table: TableNode): Table {
  const rows = table.children;
  const colCount = rows.reduce((max, r) => Math.max(max, r.children.length), 0);
  const aligns: AlignType[] = [];
  const headerRow = rows[0];
  for (let c = 0; c < colCount; c += 1) {
    const firstPara = headerRow?.children[c]?.children[0];
    const align = firstPara?.kind === "paragraph" ? firstPara.attrs.align : undefined;
    aligns.push(align ?? null);
  }

  const mdastRows: TableRow[] = rows.map((row) => {
    const cells: TableCell[] = [];
    for (let c = 0; c < colCount; c += 1) {
      const cell = row.children[c];
      const cellChildren: PhrasingContent[] = [];
      if (cell) {
        cell.children.forEach((blk, bIdx) => {
          if (bIdx > 0) {
            cellChildren.push({ type: "html", value: "<br>" });
          }
          if (blk.kind === "paragraph") {
            cellChildren.push(...paragraphInlinesToPhrasing(blk));
          }
        });
      }
      cells.push({ type: "tableCell", children: cellChildren });
    }
    return { type: "tableRow", children: cells };
  });

  return { type: "table", align: aligns, children: mdastRows };
}

function blocksToMdastRoot(blocks: readonly BlockNode[]): Root {
  const children: Root["children"] = [];
  let i = 0;

  while (i < blocks.length) {
    const blk = blocks[i]!;
    if (blk.kind === "section_break") {
      children.push({ type: "thematicBreak" });
      i += 1;
      continue;
    }
    if (blk.kind === "table") {
      if (blk.children.length > 0) {
        children.push(tableNodeToMdast(blk));
      }
      i += 1;
      continue;
    }

    if (blk.attrs.listNumId === 1 || blk.attrs.listNumId === 2) {
      const listNumId = blk.attrs.listNumId;
      const ordered = listNumId === 2;
      const items: ListItem[] = [];
      while (i < blocks.length) {
        const cur = blocks[i]!;
        if (cur.kind !== "paragraph" || cur.attrs.listNumId !== listNumId) break;
        const p: Paragraph = { type: "paragraph", children: paragraphInlinesToPhrasing(cur) };
        items.push({ type: "listItem", spread: false, children: [p] });
        i += 1;
      }
      children.push({ type: "list", ordered, spread: false, children: items });
      continue;
    }

    const level = blk.attrs.outlineLevel;
    if (level !== undefined && level >= 1 && level <= 6) {
      children.push({
        type: "heading",
        depth: level as 1 | 2 | 3 | 4 | 5 | 6,
        children: paragraphInlinesToPhrasing(blk),
      });
    } else {
      children.push({
        type: "paragraph",
        children: paragraphInlinesToPhrasing(blk),
      });
    }
    i += 1;
  }

  return { type: "root", children };
}

export const MarkdownCodec: DocumentCodec<string> = {
  formatId: "markdown",
  label: "Markdown",
  fileExtension: ".md",
  mimeType: "text/markdown",

  serialize(bundle: CanonicalDocBundle): string {
    const root = blocksToMdastRoot(bundle.doc.children);
    return markdownStringifier.stringify(root).trimEnd();
  },

  deserialize(raw: string): CanonicalDocBundle {
    const normalized = raw.replace(/\r\n?/g, "\n");
    if (normalized.trim().length === 0) {
      return buildBundleFromBlocks([]);
    }

    const tree = markdownParser.parse(normalized);
    const blocks: BlockNode[] = [];
    for (const child of tree.children) {
      convertMdastBlock(child as BlockContent, blocks);
    }

    return buildBundleFromBlocks(blocks);
  },
};
