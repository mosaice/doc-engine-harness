import commandsSpecJson from "../../spec/commands-and-denials.json" with { type: "json" };
import {
  type AnnotationEntry,
  type BlockNode,
  contentSize,
  createAtom,
  createParagraph,
  createText,
  type DocumentNode,
  type InlineNode,
  type ParagraphAttrs,
  type ParagraphNode,
  resolvePos,
} from "../l0-model/index.ts";
import type { DenialCode } from "../l3-commands/contracts.ts";
import {
  type EngineStateSnapshot,
  evaluateCommandAdmission,
  type SealedTransaction,
  sealTransaction,
} from "../l4-arbitration/index.ts";
import { Slice, type Step } from "../l5-step/index.ts";
import {
  type HostDependencyCatalog,
  type InboundBookmarkEntry,
  type InboundCommentRef,
  type InboundDependencyManifest,
  type ReconciledDependencyResult,
  type ReconciliationErrorCode,
  reconcileInboundDependencies,
} from "./dependency-reconciliation.ts";

export const UNIFIED_IMAGE_MAX_BYTES = 20 * 1024 * 1024; // 20MB (Domain 08 §2.2)

export interface RawResourceAsset {
  readonly localRefId: string;
  readonly bytes: Uint8Array;
  readonly claimedFileName?: string;
}

export interface ClipboardInboundEnvelope {
  /** Optional internal lossless carrier (treated strictly as an optimization, NEVER a hard gate!). */
  readonly privateJson?: string;
  readonly html?: string;
  readonly plainText?: string;
  readonly resources?: readonly RawResourceAsset[];
  /** Whether paste is replacing an existing selected image vs inserting new content (`G-failure-by-commit`). */
  readonly isOverwritingExistingImage?: boolean;
  /** Optional 6-category cross-document dependency manifest (styles, numbering, notes, comments, bookmarks). */
  readonly dependencies?: InboundDependencyManifest;
  /** Optional host dependency catalog for collision detection & style reuse. */
  readonly hostCatalog?: HostDependencyCatalog;
}

export type DetectedImageFormat = "png" | "jpeg" | "gif" | "svg";

/**
 * Stage 3 Resource Magic-Byte Sniffer (Domain 08 §2.2: never trust file extensions!).
 */
export function sniffImageFormatByMagicBytes(bytes: Uint8Array): DetectedImageFormat | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return "gif";
  }
  // Check leading ASCII for `<svg`
  const head = new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.subarray(0, 128))
    .trimStart();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) {
    return "svg";
  }
  return null;
}

export interface StagedResourceRecord {
  readonly localRefId: string;
  readonly status: "committed" | "placeholder_failed";
  readonly format?: DetectedImageFormat;
  /** SVG requires paired PNG fallback receipt (`Domain 08 §2.2 SVG dual-write`). */
  readonly hasPngFallbackReceipt?: boolean;
  readonly failureReasonCode?: DenialCode;
}

export type ClipboardPasteOutcome =
  | {
      readonly status: "committed";
      readonly usedCarrier: "private_json" | "html_fallback" | "plain_text_fallback";
      readonly degradations: readonly string[];
      readonly ledger: ReadonlyMap<string, StagedResourceRecord>;
      readonly remappedBookmarkIds: Readonly<Record<string, string>>;
      readonly reconciledDependencies: ReconciledDependencyResult;
      readonly transaction: SealedTransaction;
    }
  | {
      readonly status: "rejected";
      readonly denialCode: DenialCode;
      readonly messageZh: string;
      readonly reconciliationErrorCode?: ReconciliationErrorCode;
    };

interface ParsedInboundFragment {
  readonly paragraphs: readonly string[];
  readonly imageRefs: readonly string[];
  readonly bookmarks: readonly { id: string; relOffset: number }[];
}

function tryParsePrivateJson(raw: string): ParsedInboundFragment | null {
  try {
    const obj = JSON.parse(raw) as {
      schemaVersion?: unknown;
      paragraphs?: unknown;
      imageRefs?: unknown;
      bookmarks?: unknown;
    };
    if (obj.schemaVersion !== 1 || !Array.isArray(obj.paragraphs)) return null;
    if (!obj.paragraphs.every((p) => typeof p === "string")) return null;
    return {
      paragraphs: obj.paragraphs as string[],
      imageRefs: Array.isArray(obj.imageRefs)
        ? (obj.imageRefs.filter((x) => typeof x === "string") as string[])
        : [],
      bookmarks: Array.isArray(obj.bookmarks)
        ? (obj.bookmarks as Array<{ id: string; relOffset: number }>)
        : [],
    };
  } catch {
    return null;
  }
}

function parseHtmlFallback(html: string): ParsedInboundFragment | null {
  const trimmed = html.trim();
  if (trimmed.length === 0) return null;
  const imgRefs: string[] = [];
  const imgRegex = /<img[^>]*data-ref=["']([^"']+)["'][^>]*>/gi;
  let match = imgRegex.exec(trimmed);
  while (match !== null) {
    imgRefs.push(match[1]!);
    match = imgRegex.exec(trimmed);
  }

  const normalized = trimmed
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>\s*<p[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  if (normalized.length === 0 && imgRefs.length === 0) return null;
  return {
    paragraphs: normalized.length > 0 ? normalized.split(/\r?\n/) : [""],
    imageRefs: imgRefs,
    bookmarks: [],
  };
}

function normalizePlainText(plain: string): ParsedInboundFragment | null {
  if (plain.length === 0) return null;
  // Domain 04 §2.2: LF/CR/CRLF -> paragraph break, U+2028 -> space, strip single trailing newline
  const cleaned = plain
    .replace(/\u2028/g, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/\n$/, "");
  return {
    paragraphs: cleaned.split("\n"),
    imageRefs: [],
    bookmarks: [],
  };
}

function collectDocumentNumberingIds(doc: DocumentNode): number[] {
  const ids = new Set<number>();
  const walkBlocks = (blocks: readonly BlockNode[]): void => {
    for (const block of blocks) {
      if (block.kind === "paragraph") {
        if (block.attrs.listNumId !== undefined) {
          ids.add(block.attrs.listNumId);
        }
      } else {
        for (const row of block.children) {
          for (const cell of row.children) {
            walkBlocks(cell.children);
          }
        }
      }
    }
  };
  walkBlocks(doc.children);
  return [...ids];
}

/**
 * Five-Stage Unidirectional Inbound Clipboard Pipeline (`executeInboundPastePipeline`, Domain 04 & 08):
 * 1. Target Admission Gate (`G-two-phase`: reject read-only targets BEFORE parsing or staging assets!)
 * 2. Multi-carrier Fallback (`privateJson` optimization -> `html` -> `plainText`)
 * 3. Resource Ingress Staging Ledger (magic-byte sniff, 20MB cap, SVG paired PNG fallback, `G-failure-by-commit`)
 * 4. Dependency ID Remapping & Bidirectional Reconciliation (zero duplicate bookmark ID collisions)
 * 5. Single-transaction L4 `sealTransaction` commit!
 */
export function executeInboundPastePipeline(
  state: EngineStateSnapshot,
  envelope: ClipboardInboundEnvelope,
): ClipboardPasteOutcome {
  // Stage 1: Target Admission Gate FIRST (`G-two-phase`)
  const admission = evaluateCommandAdmission(state, "insert_text");
  if (!admission.allowed) {
    return {
      status: "rejected",
      denialCode: admission.denialCode,
      messageZh: commandsSpecJson.denialCodes[admission.denialCode].messageZh,
    };
  }

  // Stage 2: Multi-carrier Fallback Parsing
  const degradations: string[] = [];
  let usedCarrier: "private_json" | "html_fallback" | "plain_text_fallback" | null = null;
  let parsed: ParsedInboundFragment | null = null;

  if (envelope.privateJson !== undefined) {
    parsed = tryParsePrivateJson(envelope.privateJson);
    if (parsed) {
      usedCarrier = "private_json";
    } else {
      degradations.push("private_json_invalid_fell_back_to_standard_carrier");
    }
  }
  if (!parsed && envelope.html !== undefined) {
    parsed = parseHtmlFallback(envelope.html);
    if (parsed) usedCarrier = "html_fallback";
  }
  if (!parsed && envelope.plainText !== undefined) {
    parsed = normalizePlainText(envelope.plainText);
    if (parsed) usedCarrier = "plain_text_fallback";
  }

  if (!parsed || !usedCarrier) {
    return {
      status: "rejected",
      denialCode: "CLIPBOARD_PAYLOAD_CORRUPT",
      messageZh: commandsSpecJson.denialCodes.CLIPBOARD_PAYLOAD_CORRUPT.messageZh,
    };
  }

  // Stage 3: Resource Ingress Staging Ledger BEFORE AST node conversion!
  const ledger = new Map<string, StagedResourceRecord>();
  for (const res of envelope.resources ?? []) {
    if (res.bytes.byteLength > UNIFIED_IMAGE_MAX_BYTES) {
      if (envelope.isOverwritingExistingImage) {
        return {
          status: "rejected",
          denialCode: "RESOURCE_TOO_LARGE_20MB",
          messageZh: commandsSpecJson.denialCodes.RESOURCE_TOO_LARGE_20MB.messageZh,
        };
      }
      degradations.push(`resource_${res.localRefId}_exceeded_20mb_placeholder`);
      ledger.set(res.localRefId, {
        localRefId: res.localRefId,
        status: "placeholder_failed",
        failureReasonCode: "RESOURCE_TOO_LARGE_20MB",
      });
      continue;
    }

    const fmt = sniffImageFormatByMagicBytes(res.bytes);
    if (!fmt) {
      if (envelope.isOverwritingExistingImage) {
        // `G-failure-by-commit`: overwriting existing image with bad bytes rejects & preserves original!
        return {
          status: "rejected",
          denialCode: "RESOURCE_MAGIC_MIME_UNSUPPORTED",
          messageZh: commandsSpecJson.denialCodes.RESOURCE_MAGIC_MIME_UNSUPPORTED.messageZh,
        };
      }
      degradations.push(`resource_${res.localRefId}_bad_magic_placeholder`);
      ledger.set(res.localRefId, {
        localRefId: res.localRefId,
        status: "placeholder_failed",
        failureReasonCode: "RESOURCE_MAGIC_MIME_UNSUPPORTED",
      });
      continue;
    }

    ledger.set(res.localRefId, {
      localRefId: res.localRefId,
      status: "committed",
      format: fmt,
      hasPngFallbackReceipt: fmt === "svg",
    });
  }

  // Enforce `G-failure-by-commit`: if overwriting an existing image and referenced asset is missing from payload, reject & preserve original!
  if (envelope.isOverwritingExistingImage) {
    for (const refId of parsed.imageRefs) {
      if (!ledger.has(refId)) {
        return {
          status: "rejected",
          denialCode: "RESOURCE_MAGIC_MIME_UNSUPPORTED",
          messageZh: commandsSpecJson.denialCodes.RESOURCE_MAGIC_MIME_UNSUPPORTED.messageZh,
        };
      }
    }
  }

  // Stage 4: 6-Category Cross-Document Dependency Reconciliation & Bidirectional Accounting
  const docNumIds = collectDocumentNumberingIds(state.doc);
  const effectiveHostCatalog: HostDependencyCatalog = {
    ...(envelope.hostCatalog ?? {}),
    numberingIds: [...new Set([...(envelope.hostCatalog?.numberingIds ?? []), ...docNumIds])],
  };

  const mergedBookmarks: InboundBookmarkEntry[] = [...(envelope.dependencies?.bookmarks ?? [])];
  const explicitBookmarkIds = new Set(mergedBookmarks.map((b) => b.id));
  for (const bm of parsed.bookmarks) {
    if (!explicitBookmarkIds.has(bm.id)) {
      const offset = Math.max(0, bm.relOffset);
      mergedBookmarks.push({
        id: bm.id,
        start: offset,
        end: offset,
      });
      explicitBookmarkIds.add(bm.id);
    }
  }

  const effectiveInboundManifest: InboundDependencyManifest = {
    ...(envelope.dependencies ?? {}),
    ...(mergedBookmarks.length > 0 ? { bookmarks: mergedBookmarks } : {}),
  };

  const reconciledOutcome = reconcileInboundDependencies(
    effectiveHostCatalog,
    effectiveInboundManifest,
    state.annotations,
  );
  if (!reconciledOutcome.ok) {
    return {
      status: "rejected",
      denialCode: "CLIPBOARD_PAYLOAD_CORRUPT",
      messageZh: commandsSpecJson.denialCodes.CLIPBOARD_PAYLOAD_CORRUPT.messageZh,
      reconciliationErrorCode: reconciledOutcome.errorCode,
    };
  }

  const reconciled = reconciledOutcome.result;
  degradations.push(...reconciled.degradations);
  const remappedBookmarkIds: Readonly<Record<string, string>> = reconciled.bookmarkIdMap;

  // Stage 5: Convert consuming finalized Staging Ledger & Reconciled Dependencies, commit in ONE sealed transaction
  const commentRefsByParagraph = new Map<number, InboundCommentRef[]>();
  const lastParaIdx = Math.max(0, parsed.paragraphs.length - 1);
  for (const cref of reconciled.commentRefs) {
    const targetIdx = Math.min(Math.max(0, cref.paragraphIndex ?? 0), lastParaIdx);
    const list = commentRefsByParagraph.get(targetIdx);
    if (list) {
      list.push(cref);
    } else {
      commentRefsByParagraph.set(targetIdx, [cref]);
    }
  }

  const singleImplicitNumId =
    envelope.dependencies?.paragraphNumbering === undefined &&
    envelope.dependencies?.referencedNumberingIds?.length === 1
      ? reconciled.numberingIdMap[envelope.dependencies.referencedNumberingIds[0]!]
      : undefined;

  const builtParagraphs: ParagraphNode[] = parsed.paragraphs.map((lineText, idx) => {
    const inlines: InlineNode[] = [];
    if (lineText.length > 0) inlines.push(createText(lineText));
    const paraCommentRefs = commentRefsByParagraph.get(idx);
    if (paraCommentRefs) {
      for (const cref of paraCommentRefs) {
        inlines.push(createAtom("comment_ref", { commentId: cref.id }));
      }
    }
    if (idx === parsed.paragraphs.length - 1) {
      for (const refId of parsed.imageRefs) {
        const rec = ledger.get(refId);
        inlines.push(
          createAtom("inline_image", {
            refId,
            status: rec?.status ?? "placeholder_failed",
            format: rec?.format ?? "unknown",
            failureCode: rec?.failureReasonCode ?? "",
          }),
        );
      }
    }
    const targetNumId = reconciled.paragraphNumberingMap[idx] ?? singleImplicitNumId;
    const paraAttrs: ParagraphAttrs = targetNumId !== undefined ? { listNumId: targetNumId } : {};
    return createParagraph(inlines, paraAttrs);
  });

  const slice =
    builtParagraphs.length === 1
      ? new Slice(builtParagraphs[0]!.children, 0, 0)
      : new Slice(builtParagraphs, 1, 1);

  const steps: Step[] = [
    {
      kind: "replace",
      from: state.selection.from,
      to: state.selection.to,
      slice,
    },
  ];

  // Propagate reconciled listNumId for the first pasted paragraph onto the enclosing host paragraph
  const firstParaListNumId = builtParagraphs[0]?.attrs.listNumId;
  if (firstParaListNumId !== undefined) {
    const $from = resolvePos(state.doc, state.selection.from);
    if ($from.parent.kind === "paragraph") {
      const paraOpenPos = $from.path[$from.depth]!.contentStartPos - 1;
      steps.push({
        kind: "attr",
        pos: paraOpenPos,
        attrs: {
          ...$from.parent.attrs,
          listNumId: firstParaListNumId,
        },
      });
    }
  }

  const basePos = state.selection.from;
  const maxPosAfter =
    contentSize(state.doc) - (state.selection.to - state.selection.from) + slice.size;

  const toAbsoluteAnnotation = (entry: AnnotationEntry): AnnotationEntry => {
    const start = Math.min(basePos + entry.start, maxPosAfter);
    const end = Math.min(Math.max(start, basePos + entry.end), maxPosAfter);
    return {
      ...entry,
      start,
      end,
    };
  };

  for (const bm of reconciled.bookmarks) {
    steps.push({
      kind: "annotation",
      action: "upsert",
      entry: toAbsoluteAnnotation(bm),
    });
  }
  for (const cmt of reconciled.comments) {
    steps.push({
      kind: "annotation",
      action: "upsert",
      entry: toAbsoluteAnnotation(cmt),
    });
  }

  const caretAfter = state.selection.from + slice.size;
  const sealed = sealTransaction({
    before: state,
    commandId: "insert_text",
    historyCoalesce: false,
    draftSteps: steps,
    selectionAfter: { kind: "text", anchor: caretAfter, head: caretAfter },
  });

  if (!sealed.ok) {
    return {
      status: "rejected",
      denialCode: sealed.denialCode,
      messageZh: commandsSpecJson.denialCodes[sealed.denialCode].messageZh,
    };
  }

  return {
    status: "committed",
    usedCarrier,
    degradations,
    ledger,
    remappedBookmarkIds,
    reconciledDependencies: reconciled,
    transaction: sealed.transaction,
  };
}
