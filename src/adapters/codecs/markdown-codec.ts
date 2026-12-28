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
  buildBundleFromBlocks,
  buildParagraphFromInlines,
  buildTableFromRowInputs,
  type CanonicalDocBundle,
  type DocumentCodec,
  decodeHtmlEntities,
  escapeTextAngleBrackets,
  mergeAdjacentTextInlines,
  type ParsedTableRowInput,
} from "./types.ts";

function serializeInline(node: InlineNode): string {
  if (node.kind === "hard_break") return "<br>";
  if (node.kind === "page_number") return "{PAGE}";
  if (node.kind === "num_pages") return "{NUMPAGES}";
  if (node.kind !== "text") return "";

  let out = escapeTextAngleBrackets(node.text).replace(/\\/g, "\\\\").replace(/\*/g, "\\*");
  const marks = node.marks;
  if (marks.includes("underline")) out = `<u>${out}</u>`;
  if (marks.includes("italic")) out = `*${out}*`;
  if (marks.includes("bold")) out = `**${out}**`;
  return out;
}

function serializeParagraph(p: ParagraphNode): string {
  const body = p.children.map(serializeInline).join("");
  const level = p.attrs.outlineLevel;
  if (level !== undefined && level >= 1 && level <= 6) {
    return `${"#".repeat(level)} ${body}`;
  }
  if (p.attrs.listNumId === 1) {
    return `- ${body}`;
  }
  if (p.attrs.listNumId === 2) {
    return `1. ${body}`;
  }
  // Escape leading block markers on plain paragraphs so literal text round-trips losslessly.
  return body
    .replace(/^(#{1,6})(\s)/, "\\$1$2")
    .replace(/^([-*])(\s)/, "\\$1$2")
    .replace(/^(\d+)\.(\s)/, "$1\\.$2");
}

function alignmentDelimiter(align: "left" | "center" | "right" | undefined): string {
  if (align === "center") return ":---:";
  if (align === "right") return "---:";
  if (align === "left") return ":---";
  return "---";
}

function serializeTable(table: TableNode): string {
  const rows = table.children;
  if (rows.length === 0) return "";

  const cellText = (rowIdx: number, colIdx: number): string => {
    const cell = rows[rowIdx]?.children[colIdx];
    if (!cell) return "";
    return cell.children
      .map((blk) => (blk.kind === "paragraph" ? blk.children.map(serializeInline).join("") : ""))
      .join("<br>")
      .replace(/\|/g, "\\|");
  };

  const colCount = Math.max(...rows.map((r) => r.children.length));
  const lines: string[] = [];

  const headerRow = rows[0]!;
  const headerCells: string[] = [];
  const delimCells: string[] = [];
  for (let c = 0; c < colCount; c += 1) {
    headerCells.push(cellText(0, c));
    const firstPara = headerRow.children[c]?.children[0];
    const align = firstPara?.kind === "paragraph" ? firstPara.attrs.align : undefined;
    delimCells.push(alignmentDelimiter(align));
  }
  lines.push(`| ${headerCells.join(" | ")} |`);
  lines.push(`| ${delimCells.join(" | ")} |`);

  for (let r = 1; r < rows.length; r += 1) {
    const cells: string[] = [];
    for (let c = 0; c < colCount; c += 1) {
      cells.push(cellText(r, c));
    }
    lines.push(`| ${cells.join(" | ")} |`);
  }
  return lines.join("\n");
}

function parseMarkdownInlines(raw: string): readonly InlineNode[] {
  const out: InlineNode[] = [];
  let i = 0;
  let bold = false;
  let italic = false;
  let underline = false;
  let buf = "";

  const currentMarks = (): MarkType[] => {
    const marks: MarkType[] = [];
    if (bold) marks.push("bold");
    if (italic) marks.push("italic");
    if (underline) marks.push("underline");
    return marks;
  };

  const flush = (): void => {
    if (buf.length > 0) {
      out.push(createText(decodeHtmlEntities(buf), currentMarks()));
      buf = "";
    }
  };

  while (i < raw.length) {
    // Dynamic fields
    if (raw.startsWith("{PAGE}", i)) {
      flush();
      out.push(createAtom("page_number"));
      i += 6;
      continue;
    }
    if (raw.startsWith("{NUMPAGES}", i)) {
      flush();
      out.push(createAtom("num_pages"));
      i += 10;
      continue;
    }
    // Strict inline <br> / <br/>
    const brMatch = /^<br\s*\/?>/i.exec(raw.slice(i));
    if (brMatch) {
      flush();
      out.push(createAtom("hard_break"));
      i += brMatch[0].length;
      continue;
    }
    // Strict inline <u> / </u> only
    if (raw.startsWith("<u>", i) || raw.startsWith("<U>", i)) {
      flush();
      underline = true;
      i += 3;
      continue;
    }
    if (raw.startsWith("</u>", i) || raw.startsWith("</U>", i)) {
      flush();
      underline = false;
      i += 4;
      continue;
    }
    // Two trailing spaces at end of line -> hard_break
    if (raw[i] === " " && raw[i + 1] === " " && i + 2 === raw.length) {
      flush();
      out.push(createAtom("hard_break"));
      i += 2;
      continue;
    }
    // Escaped literal characters (\\, \*, \#, \-, \., \|)
    if (raw[i] === "\\" && i + 1 < raw.length) {
      const next = raw[i + 1]!;
      if (
        next === "\\" ||
        next === "*" ||
        next === "#" ||
        next === "-" ||
        next === "." ||
        next === "|"
      ) {
        buf += next;
        i += 2;
        continue;
      }
    }
    // Bold **
    if (raw.startsWith("**", i)) {
      flush();
      bold = !bold;
      i += 2;
      continue;
    }
    // Italic *
    if (raw[i] === "*") {
      flush();
      italic = !italic;
      i += 1;
      continue;
    }
    buf += raw[i]!;
    i += 1;
  }
  flush();
  return mergeAdjacentTextInlines(out);
}

function splitPipeRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === "\\" && trimmed[i + 1] === "|") {
      current += "\\|";
      i += 1;
      continue;
    }
    if (trimmed[i] === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += trimmed[i]!;
  }
  cells.push(current.trim());
  return cells;
}

function parseDelimiterAlign(cell: string): "left" | "center" | "right" | undefined | null {
  const trimmed = cell.trim();
  if (!/^:?-{3,}:?$/.test(trimmed)) return null;
  const left = trimmed.startsWith(":");
  const right = trimmed.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  if (left) return "left";
  return undefined;
}

function isTableHeaderPair(
  lines: readonly string[],
  idx: number,
): ("left" | "center" | "right" | undefined)[] | null {
  const header = lines[idx];
  const delim = lines[idx + 1];
  if (!header || !delim) return null;
  if (!header.includes("|") || !delim.includes("|")) return null;
  const delimCells = splitPipeRow(delim);
  if (delimCells.length === 0) return null;
  const aligns: ("left" | "center" | "right" | undefined)[] = [];
  for (const dc of delimCells) {
    const a = parseDelimiterAlign(dc);
    if (a === null) return null;
    aligns.push(a);
  }
  return aligns;
}

export const MarkdownCodec: DocumentCodec<string> = {
  formatId: "markdown",
  label: "Markdown",
  fileExtension: ".md",
  mimeType: "text/markdown",

  serialize(bundle: CanonicalDocBundle): string {
    return bundle.doc.children
      .map((block) =>
        block.kind === "paragraph" ? serializeParagraph(block) : serializeTable(block),
      )
      .join("\n\n");
  },

  deserialize(raw: string): CanonicalDocBundle {
    const normalized = raw.replace(/\r\n?/g, "\n");
    if (normalized.trim().length === 0) {
      return buildBundleFromBlocks([]);
    }

    const lines = normalized.split("\n");
    const blocks: BlockNode[] = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i]!;
      if (line.trim().length === 0) {
        i += 1;
        continue;
      }

      // GFM pipe table
      const tableAligns = isTableHeaderPair(lines, i);
      if (tableAligns) {
        const headerCells = splitPipeRow(line);
        const rows: ParsedTableRowInput[] = [
          {
            isHeader: true,
            cells: headerCells.map((text, cIdx) => {
              const align = tableAligns[cIdx];
              return {
                inlines: parseMarkdownInlines(text),
                ...(align !== undefined ? { align } : {}),
              };
            }),
          },
        ];
        i += 2;
        while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim().length > 0) {
          const rowCells = splitPipeRow(lines[i]!);
          rows.push({
            isHeader: false,
            cells: rowCells.map((text, cIdx) => {
              const align = tableAligns[cIdx];
              return {
                inlines: parseMarkdownInlines(text),
                ...(align !== undefined ? { align } : {}),
              };
            }),
          });
          i += 1;
        }
        const table = buildTableFromRowInputs(rows);
        if (table) blocks.push(table);
        continue;
      }

      // Heading
      const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line);
      if (headingMatch) {
        const level = headingMatch[1]!.length;
        blocks.push(
          buildParagraphFromInlines(parseMarkdownInlines(headingMatch[2]!), {
            outlineLevel: level,
          }),
        );
        i += 1;
        continue;
      }

      // Unordered list
      const ulMatch = /^[-*]\s+(.*)$/.exec(line);
      if (ulMatch) {
        blocks.push(buildParagraphFromInlines(parseMarkdownInlines(ulMatch[1]!), { listNumId: 1 }));
        i += 1;
        continue;
      }

      // Ordered list
      const olMatch = /^\d+\.\s+(.*)$/.exec(line);
      if (olMatch) {
        blocks.push(buildParagraphFromInlines(parseMarkdownInlines(olMatch[1]!), { listNumId: 2 }));
        i += 1;
        continue;
      }

      // Plain paragraph (preserve two-space trailing hard break inside line)
      const attrs: ParagraphAttrs = {};
      blocks.push(buildParagraphFromInlines(parseMarkdownInlines(line), attrs));
      i += 1;
    }

    return buildBundleFromBlocks(blocks);
  },
};
