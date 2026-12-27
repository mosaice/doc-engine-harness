import commandsSpecJson from "../../spec/commands-and-denials.json" with { type: "json" };
import {
  type AnnotationEntry,
  allocateNodeId,
  createAtom,
  createParagraph,
  createText,
  type InlineNode,
  type ParagraphNode,
} from "../l0-model/index.ts";
import type { DenialCode } from "../l3-commands/contracts.ts";
import {
  type EngineStateSnapshot,
  evaluateCommandAdmission,
  type SealedTransaction,
  sealTransaction,
} from "../l4-arbitration/index.ts";
import { Slice, type Step } from "../l5-step/index.ts";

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
      readonly transaction: SealedTransaction;
    }
  | {
      readonly status: "rejected";
      readonly denialCode: DenialCode;
      readonly messageZh: string;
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

  // Stage 4: Dependency Bidirectional Reconciliation (remap colliding bookmark IDs)
  const existingAnnIds = new Set(state.annotations.map((a) => a.id));
  const remappedBookmarkIds: Record<string, string> = {};
  const reconciledBookmarks: AnnotationEntry[] = [];

  for (const bm of parsed.bookmarks) {
    const newId = existingAnnIds.has(bm.id) ? allocateNodeId(`${bm.id}_copy`) : bm.id;
    existingAnnIds.add(newId);
    remappedBookmarkIds[bm.id] = newId;
    const anchorPos = state.selection.from + Math.max(0, bm.relOffset);
    reconciledBookmarks.push({
      id: newId,
      kind: "bookmark",
      start: anchorPos,
      end: anchorPos,
      startAssoc: -1,
      endAssoc: -1,
    });
  }

  // Bidirectional assertion: every source bookmark has a unique target entry
  if (Object.keys(remappedBookmarkIds).length !== parsed.bookmarks.length) {
    throw new Error("fragment-reconciliation-unaccounted: bookmark remap count mismatch.");
  }

  // Stage 5: Convert consuming finalized Staging Ledger conclusions & commit in ONE sealed transaction
  const builtParagraphs: ParagraphNode[] = parsed.paragraphs.map((lineText, idx) => {
    const inlines: InlineNode[] = [];
    if (lineText.length > 0) inlines.push(createText(lineText));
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
    return createParagraph(inlines);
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
    ...reconciledBookmarks.map(
      (entry): Step => ({
        kind: "annotation",
        action: "upsert",
        entry,
      }),
    ),
  ];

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
    transaction: sealed.transaction,
  };
}
