import commandsSpecJson from "../../spec/commands-and-denials.json" with { type: "json" };
import {
  type AnnotationEntry,
  type BlockNode,
  contentSize,
  createAtom,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  type DocumentNode,
  type InlineNode,
  type ParagraphAttrs,
  type ParagraphNode,
  resolvePos,
} from "../l0-model/index.ts";
import type { DenialCode } from "../l3-commands/contracts.ts";
import {
  buildCellClearFourStepPlan,
  type EngineStateSnapshot,
  evaluateCommandAdmission,
  type SealedTransaction,
  sealTransaction,
} from "../l4-arbitration/index.ts";
import { Slice, type Step } from "../l5-step/index.ts";
import {
  type HostDependencyCatalog,
  type InboundBookmarkEntry,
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
  /** Optional declared byte length when a host avoids buffering huge files (>20MB) into RAM. */
  readonly declaredByteLength?: number;
}

export interface ParsedHtmlCarrier {
  readonly blocks?: readonly BlockNode[];
  readonly paragraphs?: readonly string[];
  readonly imageRefs?: readonly string[];
}

export type HtmlCarrierParser = (rawHtml: string) => ParsedHtmlCarrier | null;

export interface ClipboardInboundEnvelope {
  /** Optional internal lossless carrier (treated strictly as an optimization, NEVER a hard gate!). */
  readonly privateJson?: string;
  /** Optional pre-parsed rich AST blocks (preserves marks, headings, lists, align, atoms, tables). */
  readonly richBlocks?: readonly BlockNode[];
  /** Originating carrier when `richBlocks` was pre-parsed by an adapter codec. */
  readonly richBlocksCarrier?: "private_json" | "html_fallback";
  /** Optional pre-extracted image resource reference IDs (from HTML `data-ref` or attached files). */
  readonly imageRefs?: readonly string[];
  readonly html?: string;
  /** Authoritative AST HTML parser port injected by codecs/host (zero regex HTML parsing in L1). */
  readonly htmlParser?: HtmlCarrierParser;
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
      readonly usedCarrier:
        | "private_json"
        | "html_fallback"
        | "plain_text_fallback"
        | "resource_binary";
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
  readonly richBlocks?: readonly BlockNode[];
  readonly imageRefs: readonly string[];
  readonly bookmarks: readonly { id: string; relOffset: number }[];
}

function tryParsePrivateJson(raw: string): ParsedInboundFragment | null {
  try {
    const obj = JSON.parse(raw) as {
      schemaVersion?: unknown;
      format?: unknown;
      doc?: { children?: unknown };
      paragraphs?: unknown;
      imageRefs?: unknown;
      bookmarks?: unknown;
    };
    if (obj.schemaVersion !== 1) return null;

    // Support CanonicalJsonCodec envelopes with rich BlockNode[] AST
    if (
      obj.format === "docengine-canonical-json" &&
      obj.doc &&
      typeof obj.doc === "object" &&
      Array.isArray(obj.doc.children) &&
      obj.doc.children.every(
        (b) =>
          b !== null &&
          typeof b === "object" &&
          ((b as { kind?: unknown }).kind === "section_break" ||
            Array.isArray((b as { children?: unknown }).children)),
      )
    ) {
      const richBlocks = obj.doc.children as BlockNode[];
      const paragraphs = richBlocks.map((b) =>
        b.kind === "paragraph"
          ? b.children.map((c) => (c.kind === "text" ? c.text : "")).join("")
          : "",
      );
      return {
        paragraphs,
        richBlocks,
        imageRefs: [],
        bookmarks: [],
      };
    }

    if (!Array.isArray(obj.paragraphs)) return null;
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

function paragraphsFromBlocks(blocks: readonly BlockNode[]): readonly string[] {
  return blocks.map((b) =>
    b.kind === "paragraph" ? b.children.map((c) => (c.kind === "text" ? c.text : "")).join("") : "",
  );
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

interface PlacedCommentRef {
  readonly id: string;
  readonly relOffset: number;
  readonly order: number;
}

function reconcileRichBlocks(
  rawBlocks: readonly BlockNode[],
  reconciled: ReconciledDependencyResult,
  commentRefsByParagraph: ReadonlyMap<number, readonly PlacedCommentRef[]>,
  singleImplicitNumId: number | undefined,
  effectiveImageRefs: readonly string[],
  ledger: ReadonlyMap<string, StagedResourceRecord>,
): readonly BlockNode[] {
  const existingImageRefs = new Set<string>();
  const presentCommentRefIds = new Set<string>();

  const remapParagraph = (para: ParagraphNode, topLevelIdx?: number): ParagraphNode => {
    const mappedChildren: InlineNode[] = para.children.map((child) => {
      if (child.kind === "comment_ref") {
        const rawId = child.attrs.commentId;
        if (typeof rawId === "string" && reconciled.commentIdMap[rawId] !== undefined) {
          const targetId = reconciled.commentIdMap[rawId]!;
          presentCommentRefIds.add(targetId);
          return createAtom("comment_ref", {
            ...child.attrs,
            commentId: targetId,
          });
        }
      }
      if (child.kind === "inline_image" && typeof child.attrs.refId === "string") {
        existingImageRefs.add(child.attrs.refId);
      }
      return child;
    });
    if (topLevelIdx !== undefined) {
      const extraCommentRefs = commentRefsByParagraph
        .get(topLevelIdx)
        ?.filter((cref) => !presentCommentRefIds.has(cref.id));
      if (extraCommentRefs && extraCommentRefs.length > 0) {
        for (const cref of extraCommentRefs) {
          presentCommentRefIds.add(cref.id);
          mappedChildren.push(createAtom("comment_ref", { commentId: cref.id }));
        }
      }
    }
    const mappedNumId =
      (topLevelIdx !== undefined ? reconciled.paragraphNumberingMap[topLevelIdx] : undefined) ??
      (para.attrs.listNumId !== undefined
        ? reconciled.numberingIdMap[para.attrs.listNumId]
        : undefined) ??
      (topLevelIdx !== undefined ? singleImplicitNumId : undefined);
    const nextAttrs: ParagraphAttrs =
      mappedNumId !== undefined ? { ...para.attrs, listNumId: mappedNumId } : para.attrs;
    return createParagraph(mappedChildren, nextAttrs);
  };

  const transformed: BlockNode[] = rawBlocks.map((block, idx) => {
    if (block.kind === "paragraph") return remapParagraph(block, idx);
    if (block.kind === "table") {
      return createTable(
        block.children.map((row) =>
          createTableRow(
            row.children.map((cell) =>
              createTableCell(
                cell.children.map((inner) =>
                  inner.kind === "paragraph" ? remapParagraph(inner) : inner,
                ),
                cell.attrs,
                cell.id,
              ),
            ),
            row.attrs,
            row.id,
          ),
        ),
        block.attrs,
        block.id,
      );
    }
    return block;
  });

  const missingImageAtoms: InlineNode[] = [];
  for (const refId of effectiveImageRefs) {
    if (existingImageRefs.has(refId)) continue;
    const rec = ledger.get(refId);
    missingImageAtoms.push(
      createAtom("inline_image", {
        refId,
        status: rec?.status ?? "placeholder_failed",
        format: rec?.format ?? "unknown",
        failureCode: rec?.failureReasonCode ?? "",
      }),
    );
  }
  if (missingImageAtoms.length > 0) {
    const lastIdx = transformed.length - 1;
    const lastBlock = transformed[lastIdx];
    if (lastBlock && lastBlock.kind === "paragraph") {
      transformed[lastIdx] = createParagraph(
        [...lastBlock.children, ...missingImageAtoms],
        lastBlock.attrs,
      );
    } else {
      transformed.push(createParagraph(missingImageAtoms));
    }
  }
  return transformed;
}

function collectDocumentNumberingIds(doc: DocumentNode): number[] {
  const ids = new Set<number>();
  const walkBlocks = (blocks: readonly BlockNode[]): void => {
    for (const block of blocks) {
      if (block.kind === "paragraph") {
        if (block.attrs.listNumId !== undefined) {
          ids.add(block.attrs.listNumId);
        }
      } else if (block.kind === "table") {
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
  let usedCarrier:
    | "private_json"
    | "html_fallback"
    | "plain_text_fallback"
    | "resource_binary"
    | null = null;
  let parsed: ParsedInboundFragment | null = null;

  if (!parsed && envelope.richBlocks && envelope.richBlocks.length > 0) {
    parsed = {
      paragraphs: paragraphsFromBlocks(envelope.richBlocks),
      richBlocks: envelope.richBlocks,
      imageRefs: [...(envelope.imageRefs ?? [])],
      bookmarks: [],
    };
    usedCarrier = envelope.richBlocksCarrier ?? "private_json";
  }
  if (!parsed && envelope.privateJson !== undefined) {
    parsed = tryParsePrivateJson(envelope.privateJson);
    if (parsed) {
      usedCarrier = "private_json";
    } else {
      degradations.push("private_json_invalid_fell_back_to_standard_carrier");
    }
  }
  if (!parsed && envelope.html !== undefined) {
    if (envelope.htmlParser) {
      const htmlParsed = envelope.htmlParser(envelope.html);
      if (htmlParsed) {
        const htmlBlocks =
          htmlParsed.blocks && htmlParsed.blocks.length > 0 ? htmlParsed.blocks : undefined;
        const paragraphs =
          htmlParsed.paragraphs && htmlParsed.paragraphs.length > 0
            ? htmlParsed.paragraphs
            : htmlBlocks
              ? paragraphsFromBlocks(htmlBlocks)
              : [""];
        parsed = {
          paragraphs,
          ...(htmlBlocks ? { richBlocks: htmlBlocks } : {}),
          imageRefs: [...(htmlParsed.imageRefs ?? []), ...(envelope.imageRefs ?? [])],
          bookmarks: [],
        };
        usedCarrier = "html_fallback";
      }
    } else {
      degradations.push("html_parser_not_configured_fell_back");
    }
  }
  if (!parsed && envelope.plainText !== undefined) {
    parsed = normalizePlainText(envelope.plainText);
    if (parsed) usedCarrier = "plain_text_fallback";
  }
  if (
    !parsed &&
    ((envelope.resources && envelope.resources.length > 0) ||
      (envelope.imageRefs && envelope.imageRefs.length > 0))
  ) {
    parsed = {
      paragraphs: [""],
      imageRefs: [
        ...(envelope.imageRefs ?? []),
        ...(envelope.resources ?? []).map((r) => r.localRefId),
      ],
      bookmarks: [],
    };
    usedCarrier = "resource_binary";
  }

  if (!parsed || !usedCarrier) {
    return {
      status: "rejected",
      denialCode: "CLIPBOARD_PAYLOAD_CORRUPT",
      messageZh: commandsSpecJson.denialCodes.CLIPBOARD_PAYLOAD_CORRUPT.messageZh,
    };
  }

  // Merge any attached binary resources into effective imageRefs (deduplicated, preserving order)
  const effectiveImageRefSet = new Set<string>(parsed.imageRefs);
  for (const refId of envelope.imageRefs ?? []) {
    effectiveImageRefSet.add(refId);
  }
  for (const res of envelope.resources ?? []) {
    effectiveImageRefSet.add(res.localRefId);
  }
  const effectiveImageRefs = [...effectiveImageRefSet];

  // Auto-detect image overwrite from NodeSelection(inline_image) unless caller overrides explicitly
  const isOverwritingExistingImage =
    envelope.isOverwritingExistingImage ??
    (state.selection.kind === "node" && state.selection.nodeKind === "inline_image");

  // Stage 3: Resource Ingress Staging Ledger BEFORE AST node conversion!
  const ledger = new Map<string, StagedResourceRecord>();
  for (const res of envelope.resources ?? []) {
    const effectiveByteLength = Math.max(res.bytes.byteLength, res.declaredByteLength ?? 0);
    if (effectiveByteLength > UNIFIED_IMAGE_MAX_BYTES) {
      if (isOverwritingExistingImage) {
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
      if (isOverwritingExistingImage) {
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
  if (isOverwritingExistingImage) {
    for (const refId of effectiveImageRefs) {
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

  const mergedBookmarks: InboundBookmarkEntry[] = [
    ...(envelope.dependencies?.bookmarks ?? []),
    ...parsed.bookmarks.map((bm) => ({
      id: bm.id,
      start: bm.relOffset,
      end: bm.relOffset,
    })),
  ];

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
  const rejectCorrupt = (
    reconciliationErrorCode?: ReconciliationErrorCode,
  ): ClipboardPasteOutcome => ({
    status: "rejected",
    denialCode: "CLIPBOARD_PAYLOAD_CORRUPT",
    messageZh: commandsSpecJson.denialCodes.CLIPBOARD_PAYLOAD_CORRUPT.messageZh,
    ...(reconciliationErrorCode !== undefined ? { reconciliationErrorCode } : {}),
  });

  // Validate footnote/endnote ref placement bounds Fail-Closed
  for (const nref of [...reconciled.footnoteRefs, ...reconciled.endnoteRefs]) {
    if (nref.paragraphIndex !== undefined) {
      if (
        !Number.isInteger(nref.paragraphIndex) ||
        nref.paragraphIndex < 0 ||
        nref.paragraphIndex >= parsed.paragraphs.length
      ) {
        return rejectCorrupt("DANGLING_NOTE_REFERENCE");
      }
      if (nref.relOffset !== undefined) {
        const lineLen = parsed.paragraphs[nref.paragraphIndex]!.length;
        if (!Number.isInteger(nref.relOffset) || nref.relOffset < 0 || nref.relOffset > lineLen) {
          return rejectCorrupt("DANGLING_NOTE_REFERENCE");
        }
      }
    }
  }

  // Validate & group comment_ref placements Fail-Closed (no silent clamping!)
  const commentRefsByParagraph = new Map<number, PlacedCommentRef[]>();
  for (let i = 0; i < reconciled.commentRefs.length; i += 1) {
    const cref = reconciled.commentRefs[i]!;
    const pIdx = cref.paragraphIndex ?? 0;
    if (!Number.isInteger(pIdx) || pIdx < 0 || pIdx >= parsed.paragraphs.length) {
      return rejectCorrupt("DANGLING_COMMENT_REFERENCE");
    }
    const lineText = parsed.paragraphs[pIdx]!;
    const relOffset = cref.relOffset ?? lineText.length;
    if (!Number.isInteger(relOffset) || relOffset < 0 || relOffset > lineText.length) {
      return rejectCorrupt("DANGLING_COMMENT_REFERENCE");
    }
    const list = commentRefsByParagraph.get(pIdx);
    const placed: PlacedCommentRef = { id: cref.id, relOffset, order: i };
    if (list) {
      list.push(placed);
    } else {
      commentRefsByParagraph.set(pIdx, [placed]);
    }
  }

  const singleImplicitNumId =
    envelope.dependencies?.paragraphNumbering === undefined &&
    envelope.dependencies?.referencedNumberingIds?.length === 1
      ? reconciled.numberingIdMap[envelope.dependencies.referencedNumberingIds[0]!]
      : undefined;

  const builtParagraphs: ParagraphNode[] = parsed.paragraphs.map((lineText, idx) => {
    const inlines: InlineNode[] = [];
    const paraCommentRefs = commentRefsByParagraph.get(idx);
    if (paraCommentRefs && paraCommentRefs.length > 0) {
      const sortedRefs = [...paraCommentRefs].sort(
        (a, b) => a.relOffset - b.relOffset || a.order - b.order,
      );
      let cursor = 0;
      for (const placed of sortedRefs) {
        if (placed.relOffset > cursor) {
          inlines.push(createText(lineText.slice(cursor, placed.relOffset)));
        }
        inlines.push(createAtom("comment_ref", { commentId: placed.id }));
        cursor = placed.relOffset;
      }
      if (cursor < lineText.length) {
        inlines.push(createText(lineText.slice(cursor)));
      }
    } else if (lineText.length > 0) {
      inlines.push(createText(lineText));
    }

    if (idx === parsed.paragraphs.length - 1) {
      for (const refId of effectiveImageRefs) {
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

  // Apply reconciled numbering, remapped comment_ref IDs (including table cells), and staged inline_image atoms to richBlocks
  const richBlocks: readonly BlockNode[] | undefined = parsed.richBlocks
    ? reconcileRichBlocks(
        parsed.richBlocks,
        reconciled,
        commentRefsByParagraph,
        singleImplicitNumId,
        effectiveImageRefs,
        ledger,
      )
    : undefined;

  const steps: Step[] = [];
  let replaceFrom: number;
  let replaceTo: number;
  let isCrossParagraph = false;
  let canApplyFirstParaNumId = false;
  let targetParaOpenPos = -1;
  let targetParaAttrs: ParagraphAttrs = {};

  if (state.selection.kind === "cell") {
    const firstCell = state.selection.cellPositions[0]!;
    steps.push(...buildCellClearFourStepPlan(state.doc, state.annotations, firstCell));
    replaceFrom = firstCell + 2;
    replaceTo = firstCell + 2;
    isCrossParagraph = false;
    canApplyFirstParaNumId = true;
    targetParaOpenPos = firstCell + 1;
    targetParaAttrs = {};
  } else {
    replaceFrom = state.selection.from;
    replaceTo = state.selection.to;
    const $from = resolvePos(state.doc, replaceFrom);
    const $to = resolvePos(state.doc, replaceTo);
    isCrossParagraph = $from.parent !== $to.parent;

    if (builtParagraphs.length > 1 || isCrossParagraph) {
      let sharedDepth = 0;
      const minDepth = Math.min($from.depth, $to.depth);
      while (
        sharedDepth < minDepth &&
        $from.path[sharedDepth + 1]!.node === $to.path[sharedDepth + 1]!.node
      ) {
        sharedDepth += 1;
      }
      if (
        $from.parent.kind !== "paragraph" ||
        $to.parent.kind !== "paragraph" ||
        $from.depth !== $to.depth ||
        $from.depth - 1 > sharedDepth
      ) {
        return rejectCorrupt();
      }
    }

    if ($from.parent.kind === "paragraph") {
      // Only overwrite host paragraph listNumId when replacing from paragraph start or into an empty paragraph
      canApplyFirstParaNumId = $from.parentOffset === 0 || contentSize($from.parent) === 0;
      targetParaOpenPos = $from.path[$from.depth]!.contentStartPos - 1;
      targetParaAttrs = $from.parent.attrs;
    }
  }

  const hasStructuralBlockInRich = Boolean(
    richBlocks?.some((b) => b.kind === "table" || b.kind === "section_break"),
  );
  let slice: Slice;

  if (
    hasStructuralBlockInRich &&
    richBlocks &&
    richBlocks.length > 0 &&
    state.selection.kind !== "cell"
  ) {
    const $from = resolvePos(state.doc, replaceFrom);
    const $to = resolvePos(state.doc, replaceTo);
    if ($from.parent.kind === "paragraph" && $to.parent.kind === "paragraph") {
      const fromParaStart = $from.path[$from.depth]!.contentStartPos - 1;
      const toParaEnd = $to.path[$to.depth]!.contentStartPos + contentSize($to.parent) + 1;
      const blocksToInsert: BlockNode[] = [];

      // Preserve unselected inline prefix before $from
      if ($from.parentOffset > 0) {
        const prefixInlines: InlineNode[] = [];
        let cursor = 0;
        for (const child of $from.parent.children) {
          if (child.kind === "text") {
            if (cursor < $from.parentOffset) {
              const take = Math.min(child.text.length, $from.parentOffset - cursor);
              prefixInlines.push(createText(child.text.slice(0, take), child.marks));
            }
            cursor += child.text.length;
          } else {
            if (cursor < $from.parentOffset) prefixInlines.push(child);
            cursor += 1;
          }
        }
        if (prefixInlines.length > 0) {
          blocksToInsert.push(createParagraph(prefixInlines, $from.parent.attrs));
        }
      }

      blocksToInsert.push(...richBlocks);

      // Preserve unselected inline suffix after $to
      const toLen = contentSize($to.parent);
      if ($to.parentOffset < toLen) {
        const suffixInlines: InlineNode[] = [];
        let cursor = 0;
        for (const child of $to.parent.children) {
          if (child.kind === "text") {
            const end = cursor + child.text.length;
            if (end > $to.parentOffset) {
              const start = Math.max(0, $to.parentOffset - cursor);
              suffixInlines.push(createText(child.text.slice(start), child.marks));
            }
            cursor = end;
          } else {
            if (cursor >= $to.parentOffset) suffixInlines.push(child);
            cursor += 1;
          }
        }
        if (suffixInlines.length > 0) {
          blocksToInsert.push(createParagraph(suffixInlines, $to.parent.attrs));
        }
      }

      replaceFrom = fromParaStart;
      replaceTo = toParaEnd;
      slice = new Slice(blocksToInsert, 0, 0);
    } else {
      slice = new Slice(richBlocks, 0, 0);
    }
  } else {
    slice =
      richBlocks && richBlocks.length > 0
        ? hasStructuralBlockInRich
          ? new Slice(richBlocks, 0, 0)
          : richBlocks.length === 1 && richBlocks[0]!.kind === "paragraph" && !isCrossParagraph
            ? new Slice(richBlocks[0]!.children, 0, 0)
            : new Slice(richBlocks, 1, 1)
        : builtParagraphs.length === 1 && !isCrossParagraph
          ? new Slice(builtParagraphs[0]!.children, 0, 0)
          : new Slice(builtParagraphs, 1, 1);
  }

  // Prevent host document annotation spillover: inbound offsets MUST stay within pasted slice [0, slice.size]
  const pastedSpan = slice.size;
  for (const bm of reconciled.bookmarks) {
    if (bm.start < 0 || bm.end < bm.start || bm.end > pastedSpan) {
      return rejectCorrupt("INVALID_BOOKMARK_RANGE");
    }
  }
  for (const cmt of reconciled.comments) {
    if (cmt.start < 0 || cmt.end < cmt.start || cmt.end > pastedSpan) {
      return rejectCorrupt("DANGLING_COMMENT_REFERENCE");
    }
  }

  steps.push({
    kind: "replace",
    from: replaceFrom,
    to: replaceTo,
    slice,
  });

  // Propagate reconciled first-paragraph attrs (outlineLevel, align, listNumId) when pasting safely
  const firstRichPara =
    !hasStructuralBlockInRich && richBlocks?.[0]?.kind === "paragraph" ? richBlocks[0] : null;
  const firstParaListNumId = builtParagraphs[0]?.attrs.listNumId ?? firstRichPara?.attrs.listNumId;
  if (
    canApplyFirstParaNumId &&
    targetParaOpenPos >= 0 &&
    (firstParaListNumId !== undefined ||
      firstRichPara?.attrs.outlineLevel !== undefined ||
      firstRichPara?.attrs.align !== undefined)
  ) {
    steps.push({
      kind: "attr",
      pos: targetParaOpenPos,
      attrs: {
        ...targetParaAttrs,
        ...(firstRichPara ? firstRichPara.attrs : {}),
        ...(firstParaListNumId !== undefined ? { listNumId: firstParaListNumId } : {}),
      },
    });
  }

  const toAbsoluteAnnotation = (entry: AnnotationEntry): AnnotationEntry => ({
    ...entry,
    start: replaceFrom + entry.start,
    end: replaceFrom + entry.end,
  });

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

  const caretAfter = replaceFrom + slice.size;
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
