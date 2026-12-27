import dependencySpecJson from "../../spec/dependency-reconciliation.json" with { type: "json" };
import type { AnnotationEntry, AnnotationTable } from "../l0-model/index.ts";

export type DependencyCategory = keyof typeof dependencySpecJson.categories;
export type ReconciliationErrorCode = keyof typeof dependencySpecJson.errorCodes;

export interface StyleDefinition {
  readonly styleId: string;
  readonly basedOn?: string;
  readonly signatureHash: string;
}

export interface NumberingDefinition {
  readonly numId: number;
  readonly abstractNumId?: string;
  readonly format?: string;
}

export interface NoteDefinition {
  readonly id: string;
  readonly bodyText: string;
}

export interface InboundNoteRef {
  readonly id: string;
  readonly paragraphIndex?: number;
  readonly relOffset?: number;
}

export interface InboundCommentEntry {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly startAssoc?: -1 | 1;
  readonly endAssoc?: -1 | 1;
  readonly text?: string;
}

export interface InboundCommentRef {
  readonly id: string;
  readonly paragraphIndex?: number;
  readonly relOffset?: number;
}

export interface InboundBookmarkEntry {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly startAssoc?: -1 | 1;
  readonly endAssoc?: -1 | 1;
}

export interface HostDependencyCatalog {
  readonly styles?: readonly StyleDefinition[];
  readonly numberingIds?: readonly number[];
  readonly footnoteIds?: readonly string[];
  readonly endnoteIds?: readonly string[];
  readonly commentIds?: readonly string[];
  readonly bookmarkIds?: readonly string[];
}

export interface InboundDependencyManifest {
  readonly styles?: readonly StyleDefinition[];
  readonly referencedStyleIds?: readonly string[];
  readonly numbering?: readonly NumberingDefinition[];
  readonly referencedNumberingIds?: readonly number[];
  readonly paragraphNumbering?: Readonly<Record<number, number>>;
  readonly footnotes?: readonly NoteDefinition[];
  readonly footnoteRefs?: readonly InboundNoteRef[];
  readonly endnotes?: readonly NoteDefinition[];
  readonly endnoteRefs?: readonly InboundNoteRef[];
  readonly comments?: readonly InboundCommentEntry[];
  readonly commentRefs?: readonly InboundCommentRef[];
  readonly bookmarks?: readonly InboundBookmarkEntry[];
}

export interface ReconciledDependencyResult {
  readonly styleIdMap: Readonly<Record<string, string>>;
  readonly admittedStyles: readonly StyleDefinition[];
  readonly reusedStyleIds: readonly string[];

  readonly numberingIdMap: Readonly<Record<number, number>>;
  readonly admittedNumbering: readonly NumberingDefinition[];
  readonly paragraphNumberingMap: Readonly<Record<number, number>>;

  readonly footnoteIdMap: Readonly<Record<string, string>>;
  readonly footnotes: readonly NoteDefinition[];
  readonly footnoteRefs: readonly InboundNoteRef[];

  readonly endnoteIdMap: Readonly<Record<string, string>>;
  readonly endnotes: readonly NoteDefinition[];
  readonly endnoteRefs: readonly InboundNoteRef[];

  readonly commentIdMap: Readonly<Record<string, string>>;
  readonly comments: readonly AnnotationEntry[];
  readonly commentRefs: readonly InboundCommentRef[];

  readonly bookmarkIdMap: Readonly<Record<string, string>>;
  readonly bookmarks: readonly AnnotationEntry[];

  readonly degradations: readonly string[];
}

export type DependencyReconciliationOutcome =
  | { readonly ok: true; readonly result: ReconciledDependencyResult }
  | {
      readonly ok: false;
      readonly errorCode: ReconciliationErrorCode;
      readonly message: string;
    };

export interface BidirectionalVerificationResult {
  readonly ok: boolean;
  readonly violations: readonly string[];
}

function fail(
  errorCode: ReconciliationErrorCode,
  detail?: string,
): DependencyReconciliationOutcome {
  const specMessage = dependencySpecJson.errorCodes[errorCode].messageEn;
  return {
    ok: false,
    errorCode,
    message: detail ? `${specMessage} (${detail})` : specMessage,
  };
}

function allocateFreshStringId(baseId: string, used: ReadonlySet<string>): string {
  if (!used.has(baseId)) return baseId;
  let seq = 1;
  while (used.has(`${baseId}__imp_${seq}`)) {
    seq += 1;
  }
  return `${baseId}__imp_${seq}`;
}

function isPositiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0;
}

function isValidRelativeRange(start: number, end: number): boolean {
  return Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end;
}

interface NoteReconciliationSuccess {
  readonly ok: true;
  readonly idMap: Readonly<Record<string, string>>;
  readonly bodies: readonly NoteDefinition[];
  readonly refs: readonly InboundNoteRef[];
}

function reconcileNoteCategory(
  category: "footnote" | "endnote",
  hostIds: readonly string[] | undefined,
  definitions: readonly NoteDefinition[] | undefined,
  refs: readonly InboundNoteRef[] | undefined,
  degradations: string[],
):
  | NoteReconciliationSuccess
  | { readonly ok: false; readonly errorCode: ReconciliationErrorCode; readonly detail: string } {
  const defMap = new Map<string, NoteDefinition>();
  for (const def of definitions ?? []) {
    if (defMap.has(def.id)) {
      return {
        ok: false,
        errorCode: "DUPLICATE_INBOUND_DEFINITION_ID",
        detail: `${category}:${def.id}`,
      };
    }
    defMap.set(def.id, def);
  }

  const refMap = new Map<string, InboundNoteRef>();
  const orderedRefs: InboundNoteRef[] = [];
  for (const ref of refs ?? []) {
    if (refMap.has(ref.id)) {
      return {
        ok: false,
        errorCode: "DUPLICATE_INBOUND_DEFINITION_ID",
        detail: `${category}_ref:${ref.id}`,
      };
    }
    if (!defMap.has(ref.id)) {
      return {
        ok: false,
        errorCode: "DANGLING_NOTE_REFERENCE",
        detail: `${category}:${ref.id}`,
      };
    }
    refMap.set(ref.id, ref);
    orderedRefs.push(ref);
  }

  for (const def of definitions ?? []) {
    if (!refMap.has(def.id)) {
      degradations.push(`${category}_orphan_body_pruned:${def.id}`);
    }
  }

  const hostSet = new Set(hostIds ?? []);
  const usedTargetIds = new Set(hostSet);
  const idMap: Record<string, string> = {};

  // Pass 1: preserve non-colliding IDs so remapped IDs cannot steal them
  for (const ref of orderedRefs) {
    if (!hostSet.has(ref.id)) {
      idMap[ref.id] = ref.id;
      usedTargetIds.add(ref.id);
    }
  }
  // Pass 2: deterministically remap colliding IDs
  for (const ref of orderedRefs) {
    if (hostSet.has(ref.id)) {
      const targetId = allocateFreshStringId(ref.id, usedTargetIds);
      idMap[ref.id] = targetId;
      usedTargetIds.add(targetId);
    }
  }

  const reconciledBodies: NoteDefinition[] = [];
  const reconciledRefs: InboundNoteRef[] = [];
  for (const ref of orderedRefs) {
    const targetId = idMap[ref.id]!;
    const body = defMap.get(ref.id)!;
    reconciledBodies.push({
      id: targetId,
      bodyText: body.bodyText,
    });
    reconciledRefs.push({
      id: targetId,
      ...(ref.paragraphIndex !== undefined ? { paragraphIndex: ref.paragraphIndex } : {}),
      ...(ref.relOffset !== undefined ? { relOffset: ref.relOffset } : {}),
    });
  }

  return {
    ok: true,
    idMap,
    bodies: reconciledBodies,
    refs: reconciledRefs,
  };
}

/**
 * Mechanically verifies strict bidirectional accounting across all 6 dependency categories:
 * - Every active referenced inbound ID maps to a unique target ID (injective mapping).
 * - Zero target ID collides with the host catalog (except explicitly reused identical styles).
 * - Every emitted target item traces back to an inbound source item.
 * - Footnotes, endnotes, and comments maintain strict 1-to-1 body/ref pairing.
 * - Comments and bookmarks are pairwise disjoint across the unified AnnotationTable ID space.
 */
export function verifyBidirectionalReconciliation(
  host: HostDependencyCatalog,
  inbound: InboundDependencyManifest,
  existingAnnotations: AnnotationTable,
  result: ReconciledDependencyResult,
): BidirectionalVerificationResult {
  const violations: string[] = [];

  // 1) Styles verification
  const hostStyleMap = new Map<string, StyleDefinition>();
  for (const hs of host.styles ?? []) hostStyleMap.set(hs.styleId, hs);
  const inboundStyleMap = new Map<string, StyleDefinition>();
  for (const is of inbound.styles ?? []) inboundStyleMap.set(is.styleId, is);

  const reusedSet = new Set(result.reusedStyleIds);
  const admittedStyleMap = new Map<string, StyleDefinition>();
  for (const as of result.admittedStyles) {
    if (admittedStyleMap.has(as.styleId)) {
      violations.push(`style: duplicate admitted target styleId '${as.styleId}'`);
    }
    if (hostStyleMap.has(as.styleId)) {
      violations.push(`style: admitted target styleId '${as.styleId}' collides with host catalog`);
    }
    admittedStyleMap.set(as.styleId, as);
  }

  const mappedStyleTargets = new Set<string>();
  for (const [srcId, targetId] of Object.entries(result.styleIdMap)) {
    if (mappedStyleTargets.has(targetId)) {
      violations.push(`style: non-injective target styleId '${targetId}' for source '${srcId}'`);
    }
    mappedStyleTargets.add(targetId);
    const isReused = reusedSet.has(targetId);
    const isAdmitted = admittedStyleMap.has(targetId);
    if (!isReused && !isAdmitted) {
      violations.push(`style: target '${targetId}' for '${srcId}' neither reused nor admitted`);
    }
    if (isReused && isAdmitted) {
      violations.push(`style: target '${targetId}' marked both reused and admitted`);
    }
    if (isReused && !hostStyleMap.has(targetId)) {
      violations.push(`style: reused target '${targetId}' missing from host catalog`);
    }
  }

  for (const as of result.admittedStyles) {
    if (!mappedStyleTargets.has(as.styleId)) {
      violations.push(`style: admitted style '${as.styleId}' has no inbound source mapping`);
    }
    if (
      as.basedOn !== undefined &&
      !hostStyleMap.has(as.basedOn) &&
      !admittedStyleMap.has(as.basedOn)
    ) {
      violations.push(
        `style: admitted style '${as.styleId}' has unresolved basedOn '${as.basedOn}'`,
      );
    }
  }

  for (const refStyleId of inbound.referencedStyleIds ?? []) {
    if (result.styleIdMap[refStyleId] === undefined) {
      violations.push(`style: referenced inbound style '${refStyleId}' missing from styleIdMap`);
    }
  }

  // 2) Numbering verification
  const hostNumSet = new Set(host.numberingIds ?? []);
  const activeSrcNums = new Set<number>();
  for (const n of inbound.referencedNumberingIds ?? []) activeSrcNums.add(n);
  for (const n of Object.values(inbound.paragraphNumbering ?? {})) activeSrcNums.add(n);

  const mappedNumTargets = new Set<number>();
  for (const srcNum of activeSrcNums) {
    const targetNum = result.numberingIdMap[srcNum];
    if (targetNum === undefined || !isPositiveInteger(targetNum)) {
      violations.push(`numbering: active source numId ${srcNum} lacks valid target numId`);
      continue;
    }
    if (hostNumSet.has(targetNum)) {
      violations.push(`numbering: target numId ${targetNum} collides with host catalog`);
    }
    if (mappedNumTargets.has(targetNum)) {
      violations.push(`numbering: non-injective target numId ${targetNum}`);
    }
    mappedNumTargets.add(targetNum);
  }
  if (Object.keys(result.numberingIdMap).length !== activeSrcNums.size) {
    violations.push("numbering: numberingIdMap cardinality mismatch with active references");
  }
  for (const admitted of result.admittedNumbering) {
    if (!mappedNumTargets.has(admitted.numId)) {
      violations.push(`numbering: admitted numId ${admitted.numId} has no inbound source mapping`);
    }
  }

  // 3) Footnotes & 4) Endnotes verification
  const verifyNotes = (
    label: "footnote" | "endnote",
    hostIds: readonly string[] | undefined,
    inboundRefs: readonly InboundNoteRef[] | undefined,
    idMap: Readonly<Record<string, string>>,
    bodies: readonly NoteDefinition[],
    refs: readonly InboundNoteRef[],
  ): void => {
    const hostSet = new Set(hostIds ?? []);
    const expectedCount = inboundRefs?.length ?? 0;
    if (
      Object.keys(idMap).length !== expectedCount ||
      bodies.length !== expectedCount ||
      refs.length !== expectedCount
    ) {
      violations.push(`${label}: 1-to-1 pairing count mismatch`);
    }
    const targetSet = new Set<string>();
    for (const targetId of Object.values(idMap)) {
      if (hostSet.has(targetId)) {
        violations.push(`${label}: target '${targetId}' collides with host catalog`);
      }
      if (targetSet.has(targetId)) {
        violations.push(`${label}: non-injective target '${targetId}'`);
      }
      targetSet.add(targetId);
    }
    const bodyIds = new Set(bodies.map((b) => b.id));
    const refIds = new Set(refs.map((r) => r.id));
    for (const tid of targetSet) {
      if (!bodyIds.has(tid) || !refIds.has(tid)) {
        violations.push(`${label}: target '${tid}' missing paired body or ref`);
      }
    }
  };

  verifyNotes(
    "footnote",
    host.footnoteIds,
    inbound.footnoteRefs,
    result.footnoteIdMap,
    result.footnotes,
    result.footnoteRefs,
  );
  verifyNotes(
    "endnote",
    host.endnoteIds,
    inbound.endnoteRefs,
    result.endnoteIdMap,
    result.endnotes,
    result.endnoteRefs,
  );

  // 5) Comments & 6) Bookmarks verification (shared AnnotationTable ID space)
  const hostAnnotationIds = new Set<string>([
    ...(host.commentIds ?? []),
    ...(host.bookmarkIds ?? []),
    ...existingAnnotations.map((a) => a.id),
  ]);
  const allEmittedAnnotationIds = new Set<string>();

  const expectedComments = inbound.commentRefs?.length ?? 0;
  if (
    Object.keys(result.commentIdMap).length !== expectedComments ||
    result.comments.length !== expectedComments ||
    result.commentRefs.length !== expectedComments
  ) {
    violations.push("comment: 1-to-1 pairing count mismatch");
  }
  const commentTargetSet = new Set<string>();
  for (const targetId of Object.values(result.commentIdMap)) {
    if (hostAnnotationIds.has(targetId)) {
      violations.push(`comment: target '${targetId}' collides with host annotations`);
    }
    if (commentTargetSet.has(targetId) || allEmittedAnnotationIds.has(targetId)) {
      violations.push(`comment: duplicate target '${targetId}'`);
    }
    commentTargetSet.add(targetId);
    allEmittedAnnotationIds.add(targetId);
  }
  const emittedCommentBodyIds = new Set(result.comments.map((c) => c.id));
  const emittedCommentRefIds = new Set(result.commentRefs.map((r) => r.id));
  for (const tid of commentTargetSet) {
    if (!emittedCommentBodyIds.has(tid) || !emittedCommentRefIds.has(tid)) {
      violations.push(`comment: target '${tid}' missing paired annotation entry or comment_ref`);
    }
  }

  const expectedBookmarks = inbound.bookmarks?.length ?? 0;
  if (
    Object.keys(result.bookmarkIdMap).length !== expectedBookmarks ||
    result.bookmarks.length !== expectedBookmarks
  ) {
    violations.push("bookmark: count mismatch between inbound bookmarks and reconciled output");
  }
  const bookmarkTargetSet = new Set<string>();
  for (const targetId of Object.values(result.bookmarkIdMap)) {
    if (hostAnnotationIds.has(targetId)) {
      violations.push(`bookmark: target '${targetId}' collides with host annotations`);
    }
    if (bookmarkTargetSet.has(targetId) || allEmittedAnnotationIds.has(targetId)) {
      violations.push(`bookmark: duplicate or cross-annotation colliding target '${targetId}'`);
    }
    bookmarkTargetSet.add(targetId);
    allEmittedAnnotationIds.add(targetId);
  }
  for (const bm of result.bookmarks) {
    if (!bookmarkTargetSet.has(bm.id)) {
      violations.push(`bookmark: emitted bookmark '${bm.id}' has no inbound source mapping`);
    }
    if (!isValidRelativeRange(bm.start, bm.end)) {
      violations.push(
        `bookmark: emitted bookmark '${bm.id}' has invalid range [${bm.start}, ${bm.end}]`,
      );
    }
  }

  return {
    ok: violations.length === 0,
    violations,
  };
}

/**
 * Pure 6-Category Cross-Document Dependency Reconciliation Engine.
 * Reconciles `styles`, `numbering`, `footnotes`, `endnotes`, `comments`, and `bookmarks`
 * against the host catalog & existing annotations according to `spec/dependency-reconciliation.json`,
 * and enforces strict bidirectional accounting before returning `{ ok: true, result }`.
 */
export function reconcileInboundDependencies(
  host: HostDependencyCatalog,
  inbound: InboundDependencyManifest,
  existingAnnotations: AnnotationTable = [],
): DependencyReconciliationOutcome {
  const degradations: string[] = [];

  // -------------------------------------------------------------------------
  // Category 1: Styles (reuse_when_structurally_equal_else_remap + basedOn cascade)
  // -------------------------------------------------------------------------
  const hostStyleMap = new Map<string, StyleDefinition>();
  for (const hs of host.styles ?? []) {
    hostStyleMap.set(hs.styleId, hs);
  }

  const inboundStyleMap = new Map<string, StyleDefinition>();
  for (const is of inbound.styles ?? []) {
    if (inboundStyleMap.has(is.styleId)) {
      return fail("DUPLICATE_INBOUND_DEFINITION_ID", `style:${is.styleId}`);
    }
    inboundStyleMap.set(is.styleId, is);
  }

  const activeInboundStyleIds = new Set<string>();
  const directHostReusedStyleIds = new Set<string>();
  const queue: string[] = [...(inbound.referencedStyleIds ?? [])];
  const visitedRefs = new Set<string>();

  while (queue.length > 0) {
    const styleId = queue.shift()!;
    if (visitedRefs.has(styleId)) continue;
    visitedRefs.add(styleId);

    const inboundDef = inboundStyleMap.get(styleId);
    if (inboundDef) {
      activeInboundStyleIds.add(styleId);
      if (inboundDef.basedOn !== undefined) {
        queue.push(inboundDef.basedOn);
      }
    } else if (hostStyleMap.has(styleId)) {
      directHostReusedStyleIds.add(styleId);
    } else {
      return fail("DANGLING_STYLE_REFERENCE", `style:${styleId}`);
    }
  }

  for (const is of inbound.styles ?? []) {
    if (!activeInboundStyleIds.has(is.styleId)) {
      degradations.push(`style_unreferenced_pruned:${is.styleId}`);
    }
  }

  // Topological sort of active inbound styles (base style before derived style) with cycle detection
  const topoOrder: string[] = [];
  const visitState = new Map<string, 1 | 2>();

  const dfsStyle = (styleId: string): boolean => {
    const state = visitState.get(styleId);
    if (state === 2) return true;
    if (state === 1) return false; // cycle detected
    visitState.set(styleId, 1);

    const def = inboundStyleMap.get(styleId)!;
    if (def.basedOn !== undefined && activeInboundStyleIds.has(def.basedOn)) {
      if (!dfsStyle(def.basedOn)) return false;
    }
    visitState.set(styleId, 2);
    topoOrder.push(styleId);
    return true;
  };

  for (const styleId of activeInboundStyleIds) {
    if (!dfsStyle(styleId)) {
      return fail("STYLE_CYCLE_DETECTED", `style:${styleId}`);
    }
  }

  const styleIdMap: Record<string, string> = {};
  const admittedStyles: StyleDefinition[] = [];
  const reusedStyleIds: string[] = [];
  const reservedStyleIds = new Set<string>([...hostStyleMap.keys(), ...activeInboundStyleIds]);

  for (const directHostId of directHostReusedStyleIds) {
    styleIdMap[directHostId] = directHostId;
    reusedStyleIds.push(directHostId);
  }

  for (const srcStyleId of topoOrder) {
    const def = inboundStyleMap.get(srcStyleId)!;
    const resolvedBasedOn =
      def.basedOn !== undefined
        ? (styleIdMap[def.basedOn] ?? (hostStyleMap.has(def.basedOn) ? def.basedOn : undefined))
        : undefined;

    if (def.basedOn !== undefined && resolvedBasedOn === undefined) {
      return fail("DANGLING_STYLE_REFERENCE", `style:${srcStyleId}->basedOn:${def.basedOn}`);
    }

    const hostDef = hostStyleMap.get(srcStyleId);
    if (!hostDef) {
      // Host lacks this styleId: admit as-is
      styleIdMap[srcStyleId] = srcStyleId;
      admittedStyles.push({
        styleId: srcStyleId,
        ...(resolvedBasedOn !== undefined ? { basedOn: resolvedBasedOn } : {}),
        signatureHash: def.signatureHash,
      });
    } else if (hostDef.signatureHash === def.signatureHash && hostDef.basedOn === resolvedBasedOn) {
      // Structurally equal: reuse host styleId without duplication
      styleIdMap[srcStyleId] = srcStyleId;
      reusedStyleIds.push(srcStyleId);
    } else {
      // Conflicting definition under same styleId: deterministically remap & cascade
      const freshId = allocateFreshStringId(srcStyleId, reservedStyleIds);
      reservedStyleIds.add(freshId);
      styleIdMap[srcStyleId] = freshId;
      admittedStyles.push({
        styleId: freshId,
        ...(resolvedBasedOn !== undefined ? { basedOn: resolvedBasedOn } : {}),
        signatureHash: def.signatureHash,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Category 2: Numbering (isolate_or_remap_on_collision)
  // -------------------------------------------------------------------------
  const hostNumSet = new Set<number>();
  let maxHostNumId = 0;
  for (const hn of host.numberingIds ?? []) {
    if (isPositiveInteger(hn)) {
      hostNumSet.add(hn);
      if (hn > maxHostNumId) maxHostNumId = hn;
    }
  }

  const inboundNumberingMap = new Map<number, NumberingDefinition>();
  for (const def of inbound.numbering ?? []) {
    if (!isPositiveInteger(def.numId)) {
      return fail("INVALID_NUMBERING_ID", `numId:${def.numId}`);
    }
    if (inboundNumberingMap.has(def.numId)) {
      return fail("DUPLICATE_INBOUND_DEFINITION_ID", `numbering:${def.numId}`);
    }
    inboundNumberingMap.set(def.numId, def);
  }

  const activeSourceNumIds = new Set<number>();
  for (const n of inbound.referencedNumberingIds ?? []) {
    if (!isPositiveInteger(n)) {
      return fail("INVALID_NUMBERING_ID", `referencedNumId:${n}`);
    }
    activeSourceNumIds.add(n);
  }
  for (const [pIdx, n] of Object.entries(inbound.paragraphNumbering ?? {})) {
    if (!isPositiveInteger(n)) {
      return fail("INVALID_NUMBERING_ID", `paragraph[${pIdx}]:${n}`);
    }
    activeSourceNumIds.add(n);
  }

  if (inbound.numbering !== undefined) {
    for (const srcNum of activeSourceNumIds) {
      if (!inboundNumberingMap.has(srcNum)) {
        return fail("DANGLING_NUMBERING_REFERENCE", `numId:${srcNum}`);
      }
    }
    for (const def of inbound.numbering) {
      if (!activeSourceNumIds.has(def.numId)) {
        degradations.push(`numbering_unreferenced_pruned:${def.numId}`);
      }
    }
  }

  const sortedActiveNums = [...activeSourceNumIds].sort((a, b) => a - b);
  const usedTargetNumIds = new Set<number>(hostNumSet);
  const numberingIdMap: Record<number, number> = {};

  // Pass 1: keep non-colliding numbering IDs
  for (const srcNum of sortedActiveNums) {
    if (!hostNumSet.has(srcNum)) {
      numberingIdMap[srcNum] = srcNum;
      usedTargetNumIds.add(srcNum);
    }
  }
  // Pass 2: allocate collision-free positive integer > maxHostNumId for colliding IDs
  let nextFreshNumId = maxHostNumId + 1;
  for (const srcNum of sortedActiveNums) {
    if (hostNumSet.has(srcNum)) {
      while (usedTargetNumIds.has(nextFreshNumId)) {
        nextFreshNumId += 1;
      }
      numberingIdMap[srcNum] = nextFreshNumId;
      usedTargetNumIds.add(nextFreshNumId);
      nextFreshNumId += 1;
    }
  }

  const admittedNumbering: NumberingDefinition[] = sortedActiveNums.map((srcNum) => {
    const targetNumId = numberingIdMap[srcNum]!;
    const srcDef = inboundNumberingMap.get(srcNum);
    return {
      numId: targetNumId,
      ...(srcDef?.abstractNumId !== undefined ? { abstractNumId: srcDef.abstractNumId } : {}),
      ...(srcDef?.format !== undefined ? { format: srcDef.format } : {}),
    };
  });

  const paragraphNumberingMap: Record<number, number> = {};
  for (const [pIdxStr, srcNum] of Object.entries(inbound.paragraphNumbering ?? {})) {
    const pIdx = Number(pIdxStr);
    paragraphNumberingMap[pIdx] = numberingIdMap[srcNum]!;
  }

  // -------------------------------------------------------------------------
  // Category 3 & 4: Footnotes & Endnotes (remap_and_require_paired_body_and_ref)
  // -------------------------------------------------------------------------
  const fnOutcome = reconcileNoteCategory(
    "footnote",
    host.footnoteIds,
    inbound.footnotes,
    inbound.footnoteRefs,
    degradations,
  );
  if (!fnOutcome.ok) return fail(fnOutcome.errorCode, fnOutcome.detail);

  const enOutcome = reconcileNoteCategory(
    "endnote",
    host.endnoteIds,
    inbound.endnotes,
    inbound.endnoteRefs,
    degradations,
  );
  if (!enOutcome.ok) return fail(enOutcome.errorCode, enOutcome.detail);

  // -------------------------------------------------------------------------
  // Category 5 & 6: Comments & Bookmarks (shared AnnotationTable ID space)
  // -------------------------------------------------------------------------
  const hostAnnotationIds = new Set<string>([
    ...(host.commentIds ?? []),
    ...(host.bookmarkIds ?? []),
    ...existingAnnotations.map((a) => a.id),
  ]);

  const inboundCommentMap = new Map<string, InboundCommentEntry>();
  for (const c of inbound.comments ?? []) {
    if (inboundCommentMap.has(c.id)) {
      return fail("DUPLICATE_INBOUND_DEFINITION_ID", `comment:${c.id}`);
    }
    inboundCommentMap.set(c.id, c);
  }

  const commentRefSet = new Set<string>();
  const orderedCommentRefs: InboundCommentRef[] = [];
  for (const ref of inbound.commentRefs ?? []) {
    if (commentRefSet.has(ref.id)) {
      return fail("DUPLICATE_INBOUND_DEFINITION_ID", `comment_ref:${ref.id}`);
    }
    const payload = inboundCommentMap.get(ref.id);
    if (!payload) {
      return fail("DANGLING_COMMENT_REFERENCE", `comment:${ref.id}`);
    }
    if (!isValidRelativeRange(payload.start, payload.end)) {
      return fail("DANGLING_COMMENT_REFERENCE", `comment_invalid_range:${ref.id}`);
    }
    commentRefSet.add(ref.id);
    orderedCommentRefs.push(ref);
  }

  for (const c of inbound.comments ?? []) {
    if (!commentRefSet.has(c.id)) {
      degradations.push(`comment_orphan_payload_pruned:${c.id}`);
    }
  }

  const inboundBookmarkIds = new Set<string>();
  const orderedBookmarks: InboundBookmarkEntry[] = [];
  for (const bm of inbound.bookmarks ?? []) {
    if (inboundBookmarkIds.has(bm.id)) {
      return fail("DUPLICATE_INBOUND_DEFINITION_ID", `bookmark:${bm.id}`);
    }
    if (!isValidRelativeRange(bm.start, bm.end)) {
      return fail("INVALID_BOOKMARK_RANGE", `bookmark:${bm.id} [${bm.start}, ${bm.end}]`);
    }
    inboundBookmarkIds.add(bm.id);
    orderedBookmarks.push(bm);
  }

  const usedAnnotationIds = new Set<string>(hostAnnotationIds);
  const commentIdMap: Record<string, string> = {};
  const bookmarkIdMap: Record<string, string> = {};

  // Pass 1: preserve non-colliding comment IDs, then non-colliding bookmark IDs
  for (const ref of orderedCommentRefs) {
    if (!usedAnnotationIds.has(ref.id)) {
      commentIdMap[ref.id] = ref.id;
      usedAnnotationIds.add(ref.id);
    }
  }
  for (const bm of orderedBookmarks) {
    if (!usedAnnotationIds.has(bm.id)) {
      bookmarkIdMap[bm.id] = bm.id;
      usedAnnotationIds.add(bm.id);
    }
  }
  // Pass 2: deterministically remap colliding comment IDs & bookmark IDs
  for (const ref of orderedCommentRefs) {
    if (commentIdMap[ref.id] === undefined) {
      const targetId = allocateFreshStringId(ref.id, usedAnnotationIds);
      commentIdMap[ref.id] = targetId;
      usedAnnotationIds.add(targetId);
    }
  }
  for (const bm of orderedBookmarks) {
    if (bookmarkIdMap[bm.id] === undefined) {
      const targetId = allocateFreshStringId(bm.id, usedAnnotationIds);
      bookmarkIdMap[bm.id] = targetId;
      usedAnnotationIds.add(targetId);
    }
  }

  const reconciledComments: AnnotationEntry[] = [];
  const reconciledCommentRefs: InboundCommentRef[] = [];
  for (const ref of orderedCommentRefs) {
    const targetId = commentIdMap[ref.id]!;
    const payload = inboundCommentMap.get(ref.id)!;
    reconciledComments.push({
      id: targetId,
      kind: "comment",
      start: payload.start,
      end: payload.end,
      startAssoc: payload.startAssoc ?? -1,
      endAssoc: payload.endAssoc ?? 1,
      ...(payload.text !== undefined ? { text: payload.text } : {}),
    });
    reconciledCommentRefs.push({
      id: targetId,
      ...(ref.paragraphIndex !== undefined ? { paragraphIndex: ref.paragraphIndex } : {}),
      ...(ref.relOffset !== undefined ? { relOffset: ref.relOffset } : {}),
    });
  }

  const reconciledBookmarks: AnnotationEntry[] = orderedBookmarks.map((bm) => ({
    id: bookmarkIdMap[bm.id]!,
    kind: "bookmark",
    start: bm.start,
    end: bm.end,
    startAssoc: bm.startAssoc ?? -1,
    endAssoc: bm.endAssoc ?? -1,
  }));

  const result: ReconciledDependencyResult = {
    styleIdMap,
    admittedStyles,
    reusedStyleIds,
    numberingIdMap,
    admittedNumbering,
    paragraphNumberingMap,
    footnoteIdMap: fnOutcome.idMap,
    footnotes: fnOutcome.bodies,
    footnoteRefs: fnOutcome.refs,
    endnoteIdMap: enOutcome.idMap,
    endnotes: enOutcome.bodies,
    endnoteRefs: enOutcome.refs,
    commentIdMap,
    comments: reconciledComments,
    commentRefs: reconciledCommentRefs,
    bookmarkIdMap,
    bookmarks: reconciledBookmarks,
    degradations,
  };

  // Strict Bidirectional Accounting Invariant check before returning
  const verification = verifyBidirectionalReconciliation(
    host,
    inbound,
    existingAnnotations,
    result,
  );
  if (!verification.ok) {
    return fail("BIDIRECTIONAL_ACCOUNTING_VIOLATION", verification.violations.join("; "));
  }

  return { ok: true, result };
}
