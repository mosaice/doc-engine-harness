import {
  type AnnotationTable,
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
import type {
  HostDependencyCatalog,
  InboundBookmarkEntry,
  InboundCommentEntry,
  InboundCommentRef,
  InboundDependencyManifest,
  InboundNoteRef,
  NoteDefinition,
  NumberingDefinition,
  StyleDefinition,
} from "../../l1-input/dependency-reconciliation.ts";
import { CanonicalJsonCodec } from "./canonical-json-codec.ts";
import {
  parseHtmlClipboardFragment,
  parseHtmlFragmentToBlocks,
  serializeBlocksToHtmlFragment,
} from "./html-clipboard-codec.ts";

export interface ClipboardResourceInput {
  readonly localRefId: string;
  readonly bytes: Uint8Array;
  readonly claimedFileName?: string;
  readonly declaredByteLength?: number;
}

export interface SerializedSelectionPayload {
  readonly privateJson?: string;
  readonly html?: string;
  readonly plainText: string;
  readonly dependencies?: InboundDependencyManifest;
}

export interface NormalizedClipboardPastePayload {
  readonly privateJson?: string;
  readonly richBlocks?: readonly BlockNode[];
  readonly richBlocksCarrier?: "private_json" | "html_fallback";
  readonly imageRefs?: readonly string[];
  readonly html?: string;
  readonly plainText?: string;
  readonly resources?: readonly ClipboardResourceInput[];
  readonly dependencies?: InboundDependencyManifest;
  readonly hostCatalog?: HostDependencyCatalog;
  readonly isOverwritingExistingImage?: boolean;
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

function computeBlocksSliceSpan(blocks: readonly BlockNode[]): number {
  if (blocks.length === 0) return 0;
  const hasStructural = blocks.some((b) => b.kind === "table" || b.kind === "section_break");
  if (hasStructural) {
    return blocks.reduce((acc, b) => acc + nodeSize(b), 0);
  }
  if (blocks.length === 1 && blocks[0]!.kind === "paragraph") {
    return contentSize(blocks[0]!);
  }
  return Math.max(0, blocks.reduce((acc, b) => acc + nodeSize(b), 0) - 2);
}

function deriveNumberingDependenciesFromBlocks(
  blocks: readonly BlockNode[],
): Pick<InboundDependencyManifest, "numbering" | "paragraphNumbering"> | undefined {
  const seenNumIds = new Set<number>();
  const numbering: NumberingDefinition[] = [];
  const paragraphNumbering: Record<number, number> = {};

  for (let idx = 0; idx < blocks.length; idx += 1) {
    const block = blocks[idx]!;
    if (block.kind !== "paragraph") continue;
    const numId = block.attrs.listNumId;
    if (typeof numId === "number" && Number.isInteger(numId) && numId > 0) {
      paragraphNumbering[idx] = numId;
      if (!seenNumIds.has(numId)) {
        seenNumIds.add(numId);
        numbering.push({
          numId,
          format: numId === 1 ? "bullet" : "decimal",
        });
      }
    }
  }

  if (numbering.length === 0) return undefined;
  return { numbering, paragraphNumbering };
}

function buildSelectionDependencyManifest(
  blocks: readonly BlockNode[],
  from: number,
  to: number,
  annotations: AnnotationTable,
): InboundDependencyManifest | undefined {
  const numberingDeps = deriveNumberingDependenciesFromBlocks(blocks);
  const sliceSpan = computeBlocksSliceSpan(blocks);

  const commentById = new Map<string, (typeof annotations)[number]>();
  const bookmarks: InboundBookmarkEntry[] = [];
  for (const ann of annotations) {
    if (ann.kind === "comment") {
      commentById.set(ann.id, ann);
    } else if (ann.kind === "bookmark") {
      if (ann.start >= from && ann.end <= to) {
        const relStart = ann.start - from;
        const relEnd = ann.end - from;
        if (relStart >= 0 && relEnd >= relStart && relEnd <= sliceSpan) {
          bookmarks.push({
            id: ann.id,
            start: relStart,
            end: relEnd,
            startAssoc: ann.startAssoc,
            endAssoc: ann.endAssoc,
          });
        }
      }
    }
  }

  const comments: InboundCommentEntry[] = [];
  const commentRefs: InboundCommentRef[] = [];
  const seenCommentIds = new Set<string>();
  for (let pIdx = 0; pIdx < blocks.length; pIdx += 1) {
    const block = blocks[pIdx]!;
    if (block.kind !== "paragraph") continue;
    let textOffset = 0;
    for (const child of block.children) {
      if (child.kind === "text") {
        textOffset += child.text.length;
      } else if (child.kind === "comment_ref") {
        const cid = child.attrs.commentId;
        if (typeof cid === "string" && !seenCommentIds.has(cid)) {
          const ann = commentById.get(cid);
          if (ann) {
            seenCommentIds.add(cid);
            const relStart = Math.max(0, Math.min(sliceSpan, ann.start - from));
            const relEnd = Math.max(relStart, Math.min(sliceSpan, ann.end - from));
            comments.push({
              id: ann.id,
              start: relStart,
              end: relEnd,
              startAssoc: ann.startAssoc,
              endAssoc: ann.endAssoc,
              ...(ann.text !== undefined ? { text: ann.text } : {}),
            });
            commentRefs.push({
              id: ann.id,
              paragraphIndex: pIdx,
              relOffset: textOffset,
            });
          }
        }
      }
    }
  }

  if (
    numberingDeps === undefined &&
    bookmarks.length === 0 &&
    comments.length === 0 &&
    commentRefs.length === 0
  ) {
    return undefined;
  }

  return {
    ...(numberingDeps ?? {}),
    ...(comments.length > 0 ? { comments, commentRefs } : {}),
    ...(bookmarks.length > 0 ? { bookmarks } : {}),
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAssoc(value: unknown): value is -1 | 1 {
  return value === -1 || value === 1;
}

function isFiniteInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function parseStyleArray(raw: unknown): StyleDefinition[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: StyleDefinition[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) return undefined;
    if (typeof item.styleId !== "string" || typeof item.signatureHash !== "string") {
      return undefined;
    }
    if (item.basedOn !== undefined && typeof item.basedOn !== "string") return undefined;
    out.push({
      styleId: item.styleId,
      signatureHash: item.signatureHash,
      ...(item.basedOn !== undefined ? { basedOn: item.basedOn } : {}),
    });
  }
  return out;
}

function parseNumberingArray(raw: unknown): NumberingDefinition[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: NumberingDefinition[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item) || !isFiniteInt(item.numId)) return undefined;
    if (item.abstractNumId !== undefined && typeof item.abstractNumId !== "string") {
      return undefined;
    }
    if (item.format !== undefined && typeof item.format !== "string") return undefined;
    out.push({
      numId: item.numId,
      ...(item.abstractNumId !== undefined ? { abstractNumId: item.abstractNumId } : {}),
      ...(item.format !== undefined ? { format: item.format } : {}),
    });
  }
  return out;
}

function parseNoteArray(raw: unknown): NoteDefinition[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: NoteDefinition[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item) || typeof item.id !== "string" || typeof item.bodyText !== "string") {
      return undefined;
    }
    out.push({ id: item.id, bodyText: item.bodyText });
  }
  return out;
}

function parseNoteRefArray(raw: unknown): InboundNoteRef[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: InboundNoteRef[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item) || typeof item.id !== "string") return undefined;
    if (item.paragraphIndex !== undefined && !isFiniteInt(item.paragraphIndex)) return undefined;
    if (item.relOffset !== undefined && !isFiniteInt(item.relOffset)) return undefined;
    out.push({
      id: item.id,
      ...(item.paragraphIndex !== undefined ? { paragraphIndex: item.paragraphIndex } : {}),
      ...(item.relOffset !== undefined ? { relOffset: item.relOffset } : {}),
    });
  }
  return out;
}

function parseCommentArray(raw: unknown): InboundCommentEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: InboundCommentEntry[] = [];
  for (const item of raw) {
    if (
      !isPlainRecord(item) ||
      typeof item.id !== "string" ||
      !isFiniteInt(item.start) ||
      !isFiniteInt(item.end)
    ) {
      return undefined;
    }
    if (item.startAssoc !== undefined && !isAssoc(item.startAssoc)) return undefined;
    if (item.endAssoc !== undefined && !isAssoc(item.endAssoc)) return undefined;
    if (item.text !== undefined && typeof item.text !== "string") return undefined;
    out.push({
      id: item.id,
      start: item.start,
      end: item.end,
      ...(item.startAssoc !== undefined ? { startAssoc: item.startAssoc } : {}),
      ...(item.endAssoc !== undefined ? { endAssoc: item.endAssoc } : {}),
      ...(item.text !== undefined ? { text: item.text } : {}),
    });
  }
  return out;
}

function parseBookmarkArray(raw: unknown): InboundBookmarkEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: InboundBookmarkEntry[] = [];
  for (const item of raw) {
    if (
      !isPlainRecord(item) ||
      typeof item.id !== "string" ||
      !isFiniteInt(item.start) ||
      !isFiniteInt(item.end)
    ) {
      return undefined;
    }
    if (item.startAssoc !== undefined && !isAssoc(item.startAssoc)) return undefined;
    if (item.endAssoc !== undefined && !isAssoc(item.endAssoc)) return undefined;
    out.push({
      id: item.id,
      start: item.start,
      end: item.end,
      ...(item.startAssoc !== undefined ? { startAssoc: item.startAssoc } : {}),
      ...(item.endAssoc !== undefined ? { endAssoc: item.endAssoc } : {}),
    });
  }
  return out;
}

function parseInboundDependencyManifest(raw: unknown): InboundDependencyManifest | undefined {
  if (!isPlainRecord(raw)) return undefined;

  const styles = raw.styles !== undefined ? parseStyleArray(raw.styles) : undefined;
  if (raw.styles !== undefined && !styles) return undefined;

  let referencedStyleIds: string[] | undefined;
  if (raw.referencedStyleIds !== undefined) {
    if (
      !Array.isArray(raw.referencedStyleIds) ||
      !raw.referencedStyleIds.every((x): x is string => typeof x === "string")
    ) {
      return undefined;
    }
    referencedStyleIds = raw.referencedStyleIds;
  }

  const numbering = raw.numbering !== undefined ? parseNumberingArray(raw.numbering) : undefined;
  if (raw.numbering !== undefined && !numbering) return undefined;

  let referencedNumberingIds: number[] | undefined;
  if (raw.referencedNumberingIds !== undefined) {
    if (
      !Array.isArray(raw.referencedNumberingIds) ||
      !raw.referencedNumberingIds.every((x): x is number => isFiniteInt(x))
    ) {
      return undefined;
    }
    referencedNumberingIds = raw.referencedNumberingIds;
  }

  let paragraphNumbering: Record<number, number> | undefined;
  if (raw.paragraphNumbering !== undefined) {
    if (!isPlainRecord(raw.paragraphNumbering)) return undefined;
    paragraphNumbering = {};
    for (const [k, v] of Object.entries(raw.paragraphNumbering)) {
      const idx = Number(k);
      if (!Number.isInteger(idx) || idx < 0 || !isFiniteInt(v)) return undefined;
      paragraphNumbering[idx] = v;
    }
  }

  const footnotes = raw.footnotes !== undefined ? parseNoteArray(raw.footnotes) : undefined;
  if (raw.footnotes !== undefined && !footnotes) return undefined;

  const footnoteRefs =
    raw.footnoteRefs !== undefined ? parseNoteRefArray(raw.footnoteRefs) : undefined;
  if (raw.footnoteRefs !== undefined && !footnoteRefs) return undefined;

  const endnotes = raw.endnotes !== undefined ? parseNoteArray(raw.endnotes) : undefined;
  if (raw.endnotes !== undefined && !endnotes) return undefined;

  const endnoteRefs =
    raw.endnoteRefs !== undefined ? parseNoteRefArray(raw.endnoteRefs) : undefined;
  if (raw.endnoteRefs !== undefined && !endnoteRefs) return undefined;

  const comments = raw.comments !== undefined ? parseCommentArray(raw.comments) : undefined;
  if (raw.comments !== undefined && !comments) return undefined;

  const commentRefs =
    raw.commentRefs !== undefined ? parseNoteRefArray(raw.commentRefs) : undefined;
  if (raw.commentRefs !== undefined && !commentRefs) return undefined;

  const bookmarks = raw.bookmarks !== undefined ? parseBookmarkArray(raw.bookmarks) : undefined;
  if (raw.bookmarks !== undefined && !bookmarks) return undefined;

  return {
    ...(styles !== undefined ? { styles } : {}),
    ...(referencedStyleIds !== undefined ? { referencedStyleIds } : {}),
    ...(numbering !== undefined ? { numbering } : {}),
    ...(referencedNumberingIds !== undefined ? { referencedNumberingIds } : {}),
    ...(paragraphNumbering !== undefined ? { paragraphNumbering } : {}),
    ...(footnotes !== undefined ? { footnotes } : {}),
    ...(footnoteRefs !== undefined ? { footnoteRefs } : {}),
    ...(endnotes !== undefined ? { endnotes } : {}),
    ...(endnoteRefs !== undefined ? { endnoteRefs } : {}),
    ...(comments !== undefined ? { comments } : {}),
    ...(commentRefs !== undefined ? { commentRefs } : {}),
    ...(bookmarks !== undefined ? { bookmarks } : {}),
  };
}

function extractDependenciesFromPrivateJson(raw: string): InboundDependencyManifest | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed) || parsed.dependencies === undefined) return undefined;
    return parseInboundDependencyManifest(parsed.dependencies);
  } catch {
    return undefined;
  }
}

/**
 * Serializes `[from, to)` into multi-carrier clipboard payloads (`privateJson`, sanitized `html`,
 * `plainText`, and cross-document `dependencies` manifest). Returns `null` for collapsed or inverted ranges.
 */
export function serializeSelectionRange(
  doc: DocumentNode,
  from: number,
  to: number,
  annotations: AnnotationTable = [],
): SerializedSelectionPayload | null {
  if (to <= from) return null;

  const { blocks, plainText } = extractSelectionBlocksAndText(doc, from, to);
  const html =
    blocks.length > 0
      ? serializeBlocksToHtmlFragment(blocks)
      : serializeBlocksToHtmlFragment([createParagraph([createText(plainText)])]);
  const dependencies = buildSelectionDependencyManifest(blocks, from, to, annotations);

  let privateJson: string;
  try {
    const baseJson = CanonicalJsonCodec.serialize({ doc: createDocument(blocks), annotations: [] });
    if (dependencies !== undefined) {
      const envelope = JSON.parse(baseJson) as Record<string, unknown>;
      privateJson = JSON.stringify({ ...envelope, dependencies }, null, 2);
    } else {
      privateJson = baseJson;
    }
  } catch {
    privateJson = JSON.stringify({
      schemaVersion: 1,
      paragraphs: plainText.split("\n"),
      ...(dependencies !== undefined ? { dependencies } : {}),
    });
  }

  return {
    privateJson,
    html,
    plainText,
    ...(dependencies !== undefined ? { dependencies } : {}),
  };
}

/**
 * Normalizes raw browser clipboard carriers into rich L0 blocks, staged binary resources,
 * and cross-document dependency manifests suitable for `DocumentEngineCoordinator.paste(...)`.
 */
export function normalizeClipboardPastePayload(payload: {
  readonly privateJson?: string;
  readonly html?: string;
  readonly plainText?: string;
  readonly resources?: readonly ClipboardResourceInput[];
  readonly dependencies?: InboundDependencyManifest;
  readonly hostCatalog?: HostDependencyCatalog;
  readonly isOverwritingExistingImage?: boolean;
}): NormalizedClipboardPastePayload {
  let html = payload.html;
  let plainText = payload.plainText;
  let privateJson = payload.privateJson;
  let richBlocks: readonly BlockNode[] | undefined;
  let richBlocksCarrier: "private_json" | "html_fallback" | undefined;
  let imageRefs: readonly string[] | undefined;
  let dependencies: InboundDependencyManifest | undefined = payload.dependencies;

  if (privateJson) {
    try {
      const decoded = CanonicalJsonCodec.deserialize(privateJson);
      richBlocks = decoded.doc.children;
      richBlocksCarrier = "private_json";
      if (!dependencies) {
        dependencies = extractDependenciesFromPrivateJson(privateJson);
      }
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
    const parsedHtml = parseHtmlClipboardFragment(html);
    if (parsedHtml && parsedHtml.blocks.length > 0) {
      richBlocks = parsedHtml.blocks;
      richBlocksCarrier = "html_fallback";
      if (parsedHtml.imageRefs.length > 0) {
        imageRefs = parsedHtml.imageRefs;
      }
      html = serializeBlocksToHtmlFragment(parsedHtml.blocks);
      try {
        privateJson = CanonicalJsonCodec.serialize({
          doc: createDocument(parsedHtml.blocks),
          annotations: [],
        });
      } catch {
        // Keep richBlocks directly
      }
    }
  }

  if (richBlocks && !dependencies) {
    dependencies = deriveNumberingDependenciesFromBlocks(richBlocks);
  }

  return {
    ...(privateJson !== undefined ? { privateJson } : {}),
    ...(richBlocks !== undefined ? { richBlocks } : {}),
    ...(richBlocksCarrier !== undefined ? { richBlocksCarrier } : {}),
    ...(imageRefs !== undefined ? { imageRefs } : {}),
    ...(html !== undefined ? { html } : {}),
    ...(plainText !== undefined ? { plainText } : {}),
    ...(payload.resources !== undefined && payload.resources.length > 0
      ? { resources: payload.resources }
      : {}),
    ...(dependencies !== undefined ? { dependencies } : {}),
    ...(payload.hostCatalog !== undefined ? { hostCatalog: payload.hostCatalog } : {}),
    ...(payload.isOverwritingExistingImage !== undefined
      ? { isOverwritingExistingImage: payload.isOverwritingExistingImage }
      : {}),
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
