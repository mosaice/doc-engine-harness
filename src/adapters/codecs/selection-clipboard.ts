import {
  type BlockNode,
  contentSize,
  createDocument,
  createParagraph,
  createText,
  type DocumentNode,
  extractParagraphPlainText,
  nodeSize,
  resolvePos,
  sliceParagraphNode,
} from "../../l0-model/index.ts";
import { CanonicalJsonCodec } from "./canonical-json-codec.ts";
import {
  parseHtmlFragmentToBlocks,
  serializeBlocksToHtmlFragment,
} from "./html-clipboard-codec.ts";

export interface SerializedSelectionPayload {
  readonly privateJson?: string;
  readonly html?: string;
  readonly plainText: string;
}

export interface NormalizedClipboardPastePayload {
  readonly privateJson?: string;
  readonly richBlocks?: readonly BlockNode[];
  readonly html?: string;
  readonly plainText?: string;
}

/**
 * Extracts the document blocks and plain text covered by the range `[from, to)`
 * (handling single-table-cell slices, top-level paragraphs, whole tables, and partial table slices).
 */
export function extractSelectionBlocksAndText(
  doc: DocumentNode,
  from: number,
  to: number,
): { readonly blocks: BlockNode[]; readonly plainText: string } {
  const blocks: BlockNode[] = [];
  const paragraphs: string[] = [];

  const $from = resolvePos(doc, Math.max(0, Math.min(contentSize(doc), from)));
  const $to = resolvePos(doc, Math.max(0, Math.min(contentSize(doc), to)));
  if (
    $from.parent.kind === "paragraph" &&
    $to.parent.kind === "paragraph" &&
    $from.depth >= 2 &&
    $from.path[1]!.node.kind === "table" &&
    $from.path[$from.depth - 1]!.node === $to.path[$to.depth - 1]!.node
  ) {
    const paraOpenPos = $from.path[$from.depth]!.contentStartPos - 1;
    const sliced = sliceParagraphNode($from.parent, paraOpenPos, from, to);
    return { blocks: [sliced.block], plainText: sliced.text };
  }

  let cursor = 0;
  for (const block of doc.children) {
    const bSize = nodeSize(block);
    const bEnd = cursor + bSize;
    if (bEnd <= from || cursor >= to) {
      cursor = bEnd;
      continue;
    }

    if (block.kind === "paragraph") {
      const sliced = sliceParagraphNode(block, cursor, from, to);
      paragraphs.push(sliced.text);
      blocks.push(sliced.block);
    } else if (block.kind === "section_break") {
      if (from <= cursor && to >= bEnd) {
        blocks.push(block);
      }
    } else if (block.kind === "table") {
      if (from <= cursor && to >= bEnd) {
        blocks.push(block);
        paragraphs.push("[table]");
      } else {
        let rowCursor = cursor + 1;
        for (const row of block.children) {
          let cellCursor = rowCursor + 1;
          for (const cell of row.children) {
            let pCursor = cellCursor + 1;
            for (const inner of cell.children) {
              const pEnd = pCursor + nodeSize(inner);
              if (inner.kind === "paragraph" && pEnd > from && pCursor < to) {
                const sliced = sliceParagraphNode(inner, pCursor, from, to);
                paragraphs.push(sliced.text);
                blocks.push(sliced.block);
              }
              pCursor = pEnd;
            }
            cellCursor += nodeSize(cell);
          }
          rowCursor += nodeSize(row);
        }
      }
    }

    cursor = bEnd;
  }

  return { blocks, plainText: paragraphs.join("\n") };
}

/**
 * Serializes `[from, to)` into multi-carrier clipboard payloads (`privateJson`, sanitized `html`,
 * and `plainText`). Returns `null` for collapsed or inverted ranges.
 */
export function serializeSelectionRange(
  doc: DocumentNode,
  from: number,
  to: number,
): SerializedSelectionPayload | null {
  if (to <= from) return null;

  const { blocks, plainText } = extractSelectionBlocksAndText(doc, from, to);
  const html =
    blocks.length > 0
      ? serializeBlocksToHtmlFragment(blocks)
      : serializeBlocksToHtmlFragment([createParagraph([createText(plainText)])]);

  let privateJson: string;
  try {
    privateJson = CanonicalJsonCodec.serialize({ doc: createDocument(blocks), annotations: [] });
  } catch {
    privateJson = JSON.stringify({ schemaVersion: 1, paragraphs: plainText.split("\n") });
  }

  return { privateJson, html, plainText };
}

/**
 * Normalizes raw browser clipboard carriers into rich L0 blocks + fallback carriers
 * suitable for `DocumentEngineCoordinator.paste(...)`.
 */
export function normalizeClipboardPastePayload(payload: {
  readonly privateJson?: string;
  readonly html?: string;
  readonly plainText?: string;
}): NormalizedClipboardPastePayload {
  let html = payload.html;
  let plainText = payload.plainText;
  let privateJson = payload.privateJson;
  let richBlocks: readonly BlockNode[] | undefined;

  if (privateJson) {
    try {
      const decoded = CanonicalJsonCodec.deserialize(privateJson);
      richBlocks = decoded.doc.children;
      const firstPara = decoded.doc.children.find((b) => b.kind === "paragraph");
      if (!plainText && firstPara && firstPara.kind === "paragraph") {
        plainText = extractParagraphPlainText(firstPara);
      }
      if (!html) {
        html = serializeBlocksToHtmlFragment(decoded.doc.children);
      }
    } catch {
      // Fall back to HTML / plain text carriers
    }
  }

  if (!richBlocks && html) {
    const parsedBlocks = parseHtmlFragmentToBlocks(html);
    if (parsedBlocks.length > 0) {
      richBlocks = parsedBlocks;
      html = serializeBlocksToHtmlFragment(parsedBlocks);
      try {
        privateJson = CanonicalJsonCodec.serialize({
          doc: createDocument(parsedBlocks),
          annotations: [],
        });
      } catch {
        // Keep richBlocks directly
      }
    }
  }

  return {
    ...(privateJson !== undefined ? { privateJson } : {}),
    ...(richBlocks !== undefined ? { richBlocks } : {}),
    ...(html !== undefined ? { html } : {}),
    ...(plainText !== undefined ? { plainText } : {}),
  };
}

/**
 * Extracts flattened single-line plain text from a clipboard payload for header/footer subflows.
 */
export function extractSubflowPasteText(payload: {
  readonly html?: string;
  readonly plainText?: string;
}): string {
  let subText = payload.plainText ?? "";
  if (!subText && payload.html) {
    const blocks = parseHtmlFragmentToBlocks(payload.html);
    subText = blocks
      .map((b) => (b.kind === "paragraph" ? extractParagraphPlainText(b) : ""))
      .join(" ");
  }
  return subText.replace(/\r?\n/g, " ");
}
