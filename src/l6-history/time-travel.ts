import {
  type AnnotationTable,
  type AnyDocNode,
  type DocumentNode,
  sameMarks,
  validateDocumentInvariants,
} from "../l0-model/index.ts";
import type { CanonicalSelection } from "../l2-selection/index.ts";
import {
  applyStep,
  formatStepSummary,
  getStepMap,
  invertStep,
  type KernelDocState,
  Mapping,
  patchRootGovernanceFlagsInStepPairs,
  type Step,
} from "../l5-step/index.ts";

export type TimeTravelSource =
  "init" | "command" | "paste" | "undo" | "redo" | "remote_ot" | "custom";

export interface TimeTravelBaseline {
  readonly frameIndex: 0;
  readonly doc: DocumentNode;
  readonly annotations: AnnotationTable;
  readonly selection: CanonicalSelection;
  readonly label: string;
  readonly source: "init";
}

/**
 * Step-level timeline frame: stores ONLY forward/inverse L5 `Step` chains, `Mapping`,
 * and canonical selections — ZERO full-tree `DocumentNode` clones per frame.
 */
export interface TimeTravelFrame {
  readonly frameIndex: number;
  readonly label: string;
  readonly source: TimeTravelSource;
  readonly forwardSteps: readonly Step[];
  readonly inverseSteps: readonly Step[];
  readonly mapping: Mapping;
  readonly selectionBefore: CanonicalSelection;
  readonly selectionAfter: CanonicalSelection;
}

export interface TimeTravelCursorState {
  readonly frameIndex: number;
  readonly doc: DocumentNode;
  readonly annotations: AnnotationTable;
  readonly selection: CanonicalSelection;
}

export interface TransactionTimeTravelLog {
  readonly baseline: TimeTravelBaseline;
  readonly frames: readonly TimeTravelFrame[];
  readonly cursorIndex: number;
  readonly cursorState: TimeTravelCursorState;
}

export interface RecordTimeTravelInput {
  readonly beforeState: KernelDocState;
  readonly beforeSelection?: CanonicalSelection;
  readonly afterSelection: CanonicalSelection;
  readonly steps: readonly Step[];
  readonly label: string;
  readonly source: TimeTravelSource;
}

export interface TimeTravelFrameMeta {
  readonly frameIndex: number;
  readonly label: string;
  readonly source: TimeTravelSource;
}

export interface TimeTravelSnapshot {
  readonly frameIndex: number;
  readonly maxFrameIndex: number;
  readonly isHistoricalScrub: boolean;
  readonly doc: DocumentNode;
  readonly annotations: AnnotationTable;
  readonly selection: CanonicalSelection;
  readonly frameMeta: TimeTravelFrameMeta;
}

export interface ScrubTimeTravelResult {
  readonly log: TransactionTimeTravelLog;
  readonly stepsAppliedCount: number;
  readonly snapshot: TimeTravelSnapshot;
}

export interface FrameDiffSummary {
  readonly fromFrame: number;
  readonly toFrame: number;
  readonly frameCount: number;
  readonly direction: "forward" | "backward" | "none";
  readonly mapping: Mapping;
  readonly touchedRange: { readonly oldFrom: number; readonly oldTo: number } | null;
  readonly stepSummaries: readonly string[];
}

/**
 * Creates a new immutable `TransactionTimeTravelLog` anchored at `frame 0`.
 */
export function createTimeTravelLog(
  initialState: KernelDocState,
  initialSelection: CanonicalSelection,
  label = "Initial Baseline",
): TransactionTimeTravelLog {
  const issues = validateDocumentInvariants(initialState.doc, initialState.annotations);
  if (issues.length > 0) {
    throw new Error(
      `Cannot initialize TimeTravelLog with invalid baseline document: ${issues[0]!.code} - ${issues[0]!.message}`,
    );
  }
  const baseline: TimeTravelBaseline = {
    frameIndex: 0,
    doc: initialState.doc,
    annotations: initialState.annotations,
    selection: initialSelection,
    label,
    source: "init",
  };
  return {
    baseline,
    frames: [],
    cursorIndex: 0,
    cursorState: {
      frameIndex: 0,
      doc: initialState.doc,
      annotations: initialState.annotations,
      selection: initialSelection,
    },
  };
}

function docsStructurallyEqual(a: AnyDocNode, b: AnyDocNode): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  if (a.kind === "text" && b.kind === "text") {
    return a.text === b.text && sameMarks(a.marks, b.marks);
  }
  if (a.id !== b.id) return false;
  if ("children" in a && "children" in b) {
    if (a.children.length !== b.children.length) return false;
    if (JSON.stringify(a.attrs) !== JSON.stringify(b.attrs)) return false;
    for (let i = 0; i < a.children.length; i += 1) {
      if (!docsStructurallyEqual(a.children[i]!, b.children[i]!)) return false;
    }
    return true;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Appends frame `N + 1` to the live timeline using L5 `invertStep` at record time
 * (zero full-tree snapshots stored per frame).
 * If `log.cursorIndex < log.frames.length` (historically scrubbed), the live timeline remains
 * append-only and `cursorIndex` stays pinned without silent data loss.
 */
export function recordTimeTravelTransaction(
  log: TransactionTimeTravelLog,
  input: RecordTimeTravelInput,
): TransactionTimeTravelLog {
  if (log.cursorIndex < log.frames.length) {
    throw new RangeError(
      "Cannot record new transaction while scrubbed at historical frame; call forkTimelineAtCursor or scrubToFrame(frames.length) first.",
    );
  }
  if (
    input.beforeState.doc !== log.cursorState.doc &&
    !docsStructurallyEqual(input.beforeState.doc, log.cursorState.doc)
  ) {
    throw new Error(
      "Cannot record transaction: beforeState.doc does not match current TimeTravelLog head cursorState.doc.",
    );
  }
  if (input.steps.length === 0) return log;

  let working: KernelDocState = input.beforeState;
  let mapping = new Mapping();
  const perStepInverses: Array<readonly Step[]> = [];

  for (const step of input.steps) {
    perStepInverses.push(invertStep(working, step));
    working = applyStep(working, step);
    mapping = mapping.appendMap(getStepMap(step));
  }

  const issues = validateDocumentInvariants(working.doc, working.annotations);
  if (issues.length > 0) {
    throw new Error(
      `TimeTravelLog refused invalid transaction '${input.label}': ${issues[0]!.code} - ${issues[0]!.message}`,
    );
  }

  const inverseSteps: Step[] = [];
  for (let i = perStepInverses.length - 1; i >= 0; i -= 1) {
    inverseSteps.push(...perStepInverses[i]!);
  }

  const prevHeadFrame = log.frames[log.frames.length - 1];
  const selectionBefore =
    input.beforeSelection ??
    (prevHeadFrame ? prevHeadFrame.selectionAfter : log.baseline.selection);
  const nextFrameIndex = log.frames.length + 1;

  const frame: TimeTravelFrame = {
    frameIndex: nextFrameIndex,
    label: input.label,
    source: input.source,
    forwardSteps: [...input.steps],
    inverseSteps,
    mapping,
    selectionBefore,
    selectionAfter: input.afterSelection,
  };

  const nextFrames = [...log.frames, frame];
  const wasAtHead = log.cursorIndex === log.frames.length;

  return {
    baseline: log.baseline,
    frames: nextFrames,
    cursorIndex: wasAtHead ? nextFrameIndex : log.cursorIndex,
    cursorState: wasAtHead
      ? {
          frameIndex: nextFrameIndex,
          doc: working.doc,
          annotations: working.annotations,
          selection: input.afterSelection,
        }
      : log.cursorState,
  };
}

/**
 * Explicitly forks the timeline at `log.cursorIndex`, discarding frames after the cursor.
 * Scrubbing never discards frames unless this function is explicitly invoked.
 */
export function forkTimelineAtCursor(log: TransactionTimeTravelLog): TransactionTimeTravelLog {
  if (log.cursorIndex === log.frames.length) return log;
  return {
    baseline: log.baseline,
    frames: log.frames.slice(0, log.cursorIndex),
    cursorIndex: log.cursorIndex,
    cursorState: log.cursorState,
  };
}

/**
 * Scrubs to `targetFrameIndex` in `O(|target - current|)` frames by replaying `forwardSteps`
 * or rolling back `inverseSteps` from `log.cursorState`, validating L0 document invariants and
 * restoring the exact recorded `CanonicalSelection`.
 */
export function scrubToFrame(
  log: TransactionTimeTravelLog,
  targetFrameIndex: number,
): ScrubTimeTravelResult {
  const maxFrameIndex = log.frames.length;
  if (
    !Number.isInteger(targetFrameIndex) ||
    targetFrameIndex < 0 ||
    targetFrameIndex > maxFrameIndex
  ) {
    throw new RangeError(
      `Invalid targetFrameIndex ${targetFrameIndex}; valid range is [0, ${maxFrameIndex}].`,
    );
  }

  const metaFor = (idx: number): TimeTravelFrameMeta =>
    idx === 0
      ? { frameIndex: 0, label: log.baseline.label, source: log.baseline.source }
      : {
          frameIndex: idx,
          label: log.frames[idx - 1]!.label,
          source: log.frames[idx - 1]!.source,
        };

  if (targetFrameIndex === log.cursorIndex) {
    return {
      log,
      stepsAppliedCount: 0,
      snapshot: {
        frameIndex: targetFrameIndex,
        maxFrameIndex,
        isHistoricalScrub: targetFrameIndex < maxFrameIndex,
        doc: log.cursorState.doc,
        annotations: log.cursorState.annotations,
        selection: log.cursorState.selection,
        frameMeta: metaFor(targetFrameIndex),
      },
    };
  }

  let working: KernelDocState = {
    doc: log.cursorState.doc,
    annotations: log.cursorState.annotations,
  };
  let stepsAppliedCount = 0;

  if (targetFrameIndex > log.cursorIndex) {
    for (let f = log.cursorIndex + 1; f <= targetFrameIndex; f += 1) {
      const frame = log.frames[f - 1]!;
      for (const step of frame.forwardSteps) {
        working = applyStep(working, step);
        stepsAppliedCount += 1;
      }
    }
  } else {
    for (let f = log.cursorIndex; f > targetFrameIndex; f -= 1) {
      const frame = log.frames[f - 1]!;
      for (const invStep of frame.inverseSteps) {
        working = applyStep(working, invStep);
        stepsAppliedCount += 1;
      }
    }
  }

  const issues = validateDocumentInvariants(working.doc, working.annotations);
  if (issues.length > 0) {
    throw new Error(
      `TimeTravel scrub to frame ${targetFrameIndex} violated invariants: ${issues[0]!.code} - ${issues[0]!.message}`,
    );
  }

  const selection =
    targetFrameIndex === 0
      ? log.baseline.selection
      : log.frames[targetFrameIndex - 1]!.selectionAfter;

  const updatedCursorState: TimeTravelCursorState = {
    frameIndex: targetFrameIndex,
    doc: working.doc,
    annotations: working.annotations,
    selection,
  };

  const updatedLog: TransactionTimeTravelLog = {
    baseline: log.baseline,
    frames: log.frames,
    cursorIndex: targetFrameIndex,
    cursorState: updatedCursorState,
  };

  return {
    log: updatedLog,
    stepsAppliedCount,
    snapshot: {
      frameIndex: targetFrameIndex,
      maxFrameIndex,
      isHistoricalScrub: targetFrameIndex < maxFrameIndex,
      doc: working.doc,
      annotations: working.annotations,
      selection,
      frameMeta: metaFor(targetFrameIndex),
    },
  };
}

/**
 * Composes `Mapping` across `(fromFrame .. toFrame]` (forward or backward) returning
 * net `touchedRange` and human-readable step summaries.
 */
export function summarizeFrameDiff(
  log: TransactionTimeTravelLog,
  fromFrame: number,
  toFrame: number,
): FrameDiffSummary {
  const maxFrameIndex = log.frames.length;
  if (!Number.isInteger(fromFrame) || fromFrame < 0 || fromFrame > maxFrameIndex) {
    throw new RangeError(`Invalid fromFrame ${fromFrame}; valid range is [0, ${maxFrameIndex}].`);
  }
  if (!Number.isInteger(toFrame) || toFrame < 0 || toFrame > maxFrameIndex) {
    throw new RangeError(`Invalid toFrame ${toFrame}; valid range is [0, ${maxFrameIndex}].`);
  }

  if (fromFrame === toFrame) {
    return {
      fromFrame,
      toFrame,
      frameCount: 0,
      direction: "none",
      mapping: new Mapping(),
      touchedRange: null,
      stepSummaries: [],
    };
  }

  let composed = new Mapping();
  const stepSummaries: string[] = [];

  if (toFrame > fromFrame) {
    for (let f = fromFrame + 1; f <= toFrame; f += 1) {
      const frame = log.frames[f - 1]!;
      composed = composed.appendMapping(frame.mapping);
      for (const step of frame.forwardSteps) {
        stepSummaries.push(formatStepSummary(step));
      }
    }
    return {
      fromFrame,
      toFrame,
      frameCount: toFrame - fromFrame,
      direction: "forward",
      mapping: composed,
      touchedRange: composed.touchedRangeInOldDoc(),
      stepSummaries,
    };
  }

  for (let f = fromFrame; f > toFrame; f -= 1) {
    const frame = log.frames[f - 1]!;
    composed = composed.appendMapping(frame.mapping.invert());
    for (const invStep of frame.inverseSteps) {
      stepSummaries.push(formatStepSummary(invStep));
    }
  }

  return {
    fromFrame,
    toFrame,
    frameCount: fromFrame - toFrame,
    direction: "backward",
    mapping: composed,
    touchedRange: composed.touchedRangeInOldDoc(),
    stepSummaries,
  };
}

export interface GovernanceFlagsPatch {
  readonly readOnly?: boolean;
  readonly trackRevisions?: boolean;
}

/**
 * Single-exit governance flag (`readOnly` / `trackRevisions`) patcher for a `DocumentNode`,
 * shared across live-snapshot synchronization and historical playback frames.
 */
export function patchDocumentGovernanceFlags(
  doc: DocumentNode,
  flags: GovernanceFlagsPatch,
): DocumentNode {
  return {
    ...doc,
    attrs: {
      ...doc.attrs,
      ...(flags.readOnly !== undefined ? { readOnly: flags.readOnly } : {}),
      ...(flags.trackRevisions !== undefined ? { trackRevisions: flags.trackRevisions } : {}),
    },
  };
}

/**
 * Synchronizes root governance flags (`readOnly` / `trackRevisions`) across baseline,
 * recorded step pairs, and current cursor state without invalidating historical playback.
 */
export function patchTimeTravelGovernanceFlags(
  log: TransactionTimeTravelLog,
  flags: GovernanceFlagsPatch,
  isScrubbing: boolean,
  liveDoc?: DocumentNode,
): TransactionTimeTravelLog {
  return {
    ...log,
    baseline: {
      ...log.baseline,
      doc: patchDocumentGovernanceFlags(log.baseline.doc, flags),
    },
    frames: patchRootGovernanceFlagsInStepPairs(log.frames, flags),
    cursorState: {
      ...log.cursorState,
      doc:
        isScrubbing || !liveDoc
          ? patchDocumentGovernanceFlags(log.cursorState.doc, flags)
          : liveDoc,
    },
  };
}

/**
 * Atomically synchronizes governance flags across both the time-travel log and the paused
 * live document snapshot when scrubbing (single owner in L6, zero `doc.attrs` mutation in `host/`).
 */
export function syncTimeTravelGovernanceFlags(
  log: TransactionTimeTravelLog,
  flags: GovernanceFlagsPatch,
  isScrubbing: boolean,
  liveDoc: DocumentNode,
): { readonly log: TransactionTimeTravelLog; readonly syncedLiveDoc: DocumentNode } {
  const nextLog = patchTimeTravelGovernanceFlags(log, flags, isScrubbing, liveDoc);
  const syncedLiveDoc = isScrubbing ? patchDocumentGovernanceFlags(liveDoc, flags) : liveDoc;
  return { log: nextLog, syncedLiveDoc };
}
