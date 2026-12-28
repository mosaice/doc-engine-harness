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
  decodeHtmlEntities,
  escapeHtmlFull,
  mergeAdjacentTextInlines,
  type ParsedTableRowInput,
} from "./types.ts";

interface HtmlToken {
  readonly kind: "open" | "close" | "self_close" | "text";
  readonly tag?: string;
  readonly text?: string;
}

const SELF_CLOSING_TAGS = new Set(["br"]);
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

/**
 * Strips dangerous containers (`<script>`, `<style>`, HTML comments), event handler attrs (`on*`),
 * and `javascript:` URLs using pure ECMAScript (zero DOM dependency).
 */
function stripDangerousHtml(raw: string): string {
  return raw
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, "")
    .replace(/<script\b[^>]*\/?>/gi, "")
    .replace(/<style\b[^>]*\/?>/gi, "");
}

function sanitizeAttributes(attrChunk: string): string {
  // Purely strip on* handlers and javascript: URLs (we don't retain arbitrary attributes in the AST)
  return attrChunk
    .replace(/\bon[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript\s*:/gi, "");
}

function tokenizeHtml(raw: string): HtmlToken[] {
  const cleaned = stripDangerousHtml(raw);
  const tokens: HtmlToken[] = [];
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)(\/?)>/g;
  let lastIndex = 0;
  let match = tagRe.exec(cleaned);

  while (match !== null) {
    if (match.index > lastIndex) {
      const text = cleaned.slice(lastIndex, match.index);
      if (text.length > 0) {
        tokens.push({ kind: "text", text });
      }
    }
    const full = match[0];
    const tag = match[1]!.toLowerCase();
    const attrs = match[2] ?? "";
    const selfClose = match[3] === "/" || SELF_CLOSING_TAGS.has(tag);
    sanitizeAttributes(attrs);

    if (ALLOWED_TAGS.has(tag)) {
      if (full.startsWith("</")) {
        tokens.push({ kind: "close", tag });
      } else if (selfClose) {
        tokens.push({ kind: "self_close", tag });
      } else {
        tokens.push({ kind: "open", tag });
      }
    }
    lastIndex = match.index + full.length;
    match = tagRe.exec(cleaned);
  }

  if (lastIndex < cleaned.length) {
    tokens.push({ kind: "text", text: cleaned.slice(lastIndex) });
  }
  return tokens;
}

/**
 * Pure zero-DOM HTML fragment sanitizer & parser.
 */
export function parseHtmlFragmentToBlocks(html: string): readonly BlockNode[] {
  if (typeof html !== "string" || html.trim().length === 0) {
    return [buildParagraphFromInlines([])];
  }

  const tokens = tokenizeHtml(html);
  const blocks: BlockNode[] = [];
  const markStack: MarkType[] = [];
  const listStack: number[] = [];

  let activeParaAttrs: ParagraphAttrs | null = null;
  let activeInlines: InlineNode[] = [];

  let inTable = false;
  let tableRows: ParsedTableRowInput[] = [];
  let activeRowCells: { inlines: InlineNode[]; isHeader: boolean }[] | null = null;
  let activeCellIsHeader = false;
  let activeCellInlines: InlineNode[] | null = null;

  const currentMarks = (): MarkType[] => {
    const set = new Set<MarkType>(markStack);
    const out: MarkType[] = [];
    if (set.has("bold")) out.push("bold");
    if (set.has("italic")) out.push("italic");
    if (set.has("underline")) out.push("underline");
    return out;
  };

  const pushInline = (node: InlineNode): void => {
    if (activeCellInlines !== null) {
      activeCellInlines.push(node);
    } else {
      activeInlines.push(node);
    }
  };

  const flushParagraph = (): void => {
    const merged = mergeAdjacentTextInlines(activeInlines);
    if (activeParaAttrs !== null || merged.length > 0) {
      blocks.push(buildParagraphFromInlines(merged, activeParaAttrs ?? {}));
    }
    activeParaAttrs = null;
    activeInlines = [];
  };

  const flushCell = (): void => {
    if (activeCellInlines !== null && activeRowCells !== null) {
      activeRowCells.push({
        inlines: [...mergeAdjacentTextInlines(activeCellInlines)],
        isHeader: activeCellIsHeader,
      });
    }
    activeCellInlines = null;
    activeCellIsHeader = false;
  };

  const flushRow = (): void => {
    flushCell();
    if (activeRowCells !== null && activeRowCells.length > 0) {
      tableRows.push({
        isHeader: activeRowCells.some((c) => c.isHeader),
        cells: activeRowCells.map((c) => ({ inlines: c.inlines })),
      });
    }
    activeRowCells = null;
  };

  const flushTable = (): void => {
    flushRow();
    const table = buildTableFromRowInputs(tableRows);
    if (table) blocks.push(table);
    tableRows = [];
    inTable = false;
  };

  const mapTagToMark = (tag: string): MarkType | null => {
    if (tag === "b" || tag === "strong") return "bold";
    if (tag === "i" || tag === "em") return "italic";
    if (tag === "u") return "underline";
    return null;
  };

  for (const tok of tokens) {
    if (tok.kind === "text") {
      const decoded = decodeHtmlEntities(tok.text ?? "");
      if (decoded.length === 0) continue;
      // Ignore pure formatting whitespace between block/table tags
      if (
        /^\s+$/.test(decoded) &&
        activeParaAttrs === null &&
        activeCellInlines === null &&
        inTable
      ) {
        continue;
      }
      if (/^\s+$/.test(decoded) && activeParaAttrs === null && activeInlines.length === 0) {
        continue;
      }
      pushInline(createText(decoded, currentMarks()));
      continue;
    }

    const tag = tok.tag!;
    const mark = mapTagToMark(tag);
    if (mark) {
      if (tok.kind === "open") {
        markStack.push(mark);
      } else if (tok.kind === "close") {
        const idx = markStack.lastIndexOf(mark);
        if (idx !== -1) markStack.splice(idx, 1);
      }
      continue;
    }

    if (tag === "br") {
      pushInline(createAtom("hard_break"));
      continue;
    }

    if (tag === "ul" || tag === "ol") {
      if (tok.kind === "open") {
        flushParagraph();
        listStack.push(tag === "ul" ? 1 : 2);
      } else if (tok.kind === "close") {
        flushParagraph();
        listStack.pop();
      }
      continue;
    }

    if (tag === "table") {
      if (tok.kind === "open") {
        flushParagraph();
        inTable = true;
        tableRows = [];
      } else if (tok.kind === "close") {
        flushTable();
      }
      continue;
    }

    if (inTable && tag === "tr") {
      if (tok.kind === "open") {
        flushRow();
        activeRowCells = [];
      } else if (tok.kind === "close") {
        flushRow();
      }
      continue;
    }

    if (inTable && (tag === "th" || tag === "td")) {
      if (tok.kind === "open") {
        flushCell();
        if (activeRowCells === null) activeRowCells = [];
        activeCellIsHeader = tag === "th";
        activeCellInlines = [];
      } else if (tok.kind === "close") {
        flushCell();
      }
      continue;
    }

    if (tag === "p" || tag === "div" || tag === "li" || /^h[1-6]$/.test(tag)) {
      if (tok.kind === "open") {
        flushParagraph();
        if (tag === "li") {
          activeParaAttrs = { listNumId: listStack[listStack.length - 1] ?? 1 };
        } else if (/^h[1-6]$/.test(tag)) {
          activeParaAttrs = { outlineLevel: Number(tag[1]) };
        } else {
          activeParaAttrs = {};
        }
      } else if (tok.kind === "close") {
        flushParagraph();
      }
    }
  }

  if (inTable) flushTable();
  flushParagraph();
  return blocks.length > 0 ? blocks : [buildParagraphFromInlines([])];
}

function serializeInlineToHtml(node: InlineNode): string {
  if (node.kind === "hard_break") return "<br>";
  if (node.kind === "page_number") return "{PAGE}";
  if (node.kind === "num_pages") return "{NUMPAGES}";
  if (node.kind !== "text") return "";

  let out = escapeHtmlFull(node.text);
  if (node.marks.includes("underline")) out = `<u>${out}</u>`;
  if (node.marks.includes("italic")) out = `<i>${out}</i>`;
  if (node.marks.includes("bold")) out = `<b>${out}</b>`;
  return out;
}

function serializeParagraphInnerHtml(p: ParagraphNode): string {
  return p.children.map(serializeInlineToHtml).join("");
}

function serializeTableToHtml(table: TableNode): string {
  const rowsHtml = table.children
    .map((row) => {
      const tag = row.attrs.isHeader ? "th" : "td";
      const cellsHtml = row.children
        .map((cell) => {
          const inner = cell.children
            .map((blk) => (blk.kind === "paragraph" ? serializeParagraphInnerHtml(blk) : ""))
            .join("<br>");
          return `<${tag}>${inner}</${tag}>`;
        })
        .join("");
      return `<tr>${cellsHtml}</tr>`;
    })
    .join("");
  return `<table>${rowsHtml}</table>`;
}

export function serializeBlocksToHtmlFragment(blocks: readonly BlockNode[]): string {
  const parts: string[] = [];
  let i = 0;

  while (i < blocks.length) {
    const blk = blocks[i]!;
    if (blk.kind === "table") {
      parts.push(serializeTableToHtml(blk));
      i += 1;
      continue;
    }

    if (blk.attrs.listNumId === 1 || blk.attrs.listNumId === 2) {
      const listNumId = blk.attrs.listNumId;
      const listTag = listNumId === 1 ? "ul" : "ol";
      const items: string[] = [];
      while (i < blocks.length) {
        const cur = blocks[i]!;
        if (cur.kind !== "paragraph" || cur.attrs.listNumId !== listNumId) break;
        items.push(`<li>${serializeParagraphInnerHtml(cur)}</li>`);
        i += 1;
      }
      parts.push(`<${listTag}>${items.join("")}</${listTag}>`);
      continue;
    }

    const level = blk.attrs.outlineLevel;
    if (level !== undefined && level >= 1 && level <= 6) {
      parts.push(`<h${level}>${serializeParagraphInnerHtml(blk)}</h${level}>`);
    } else {
      parts.push(`<p>${serializeParagraphInnerHtml(blk)}</p>`);
    }
    i += 1;
  }

  return parts.join("");
}
