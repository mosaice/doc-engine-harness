import {
  type AnnotationTable,
  type DocumentNode,
  validateDocumentInvariants,
} from "../l0-model/index.ts";
import {
  type CanonicalSelection,
  commitSelectionWrite,
  mapSelectionThroughMapping,
  type SelectionCandidate,
  selectionComparisonKey,
} from "../l2-selection/index.ts";
import {
  applyStep,
  getStepMap,
  invertStep,
  type KernelDocState,
  Mapping,
  rebaseStep,
  type Step,
} from "../l5-step/index.ts";

export interface HistoryItem {
  readonly entryId: number;
  readonly commandId: string;
  readonly coalescable: boolean;
  /** Steps applied in forward direction (needed to rebase inverse steps cleanly). */
  readonly forwardSteps: readonly Step[];
  /** Inverse steps restoring the state prior to this history item. */
  readonly inverseSteps: readonly Step[];
  /** Canonical pre-projection selection candidate & comparison key (Case S14). */
  readonly selectionBefore: SelectionCandidate;
  readonly selectionBeforeKey: string;
  readonly selectionAfterKey: string;
}

export interface HistoryState {
  readonly nextEntryId: number;
  readonly undoBranch: readonly HistoryItem[];
  readonly redoBranch: readonly HistoryItem[];
}

export function createHistoryState(): HistoryState {
  return {
    nextEntryId: 1,
    undoBranch: [],
    redoBranch: [],
  };
}

/**
 * Seals the top `undoBranch` item (`coalescable: false`) so subsequent edits cannot coalesce
 * into a batch whose steps have already been flushed/sent over collaborative sync.
 */
export function sealTopHistoryCoalescing(history: HistoryState): HistoryState {
  if (history.undoBranch.length === 0) return history;
  const top = history.undoBranch[history.undoBranch.length - 1]!;
  if (!top.coalescable) return history;
  return {
    ...history,
    undoBranch: [...history.undoBranch.slice(0, -1), { ...top, coalescable: false }],
  };
}

function toSelectionCandidate(sel: CanonicalSelection): SelectionCandidate {
  if (sel.kind === "cell") {
    return {
      kind: "cell",
      tablePos: sel.tablePos,
      anchorCellPos: sel.anchorCellPos,
      headCellPos: sel.headCellPos,
    };
  }
  if (sel.kind === "node") {
    return { kind: "node", pos: sel.from };
  }
  return {
    kind: "text",
    anchor: sel.anchor,
    head: sel.head,
    affinity: sel.affinity,
    ...(sel.storedMarks.length > 0 || sel.storedMarksExplicit
      ? { storedMarks: sel.storedMarks }
      : {}),
  };
}

/**
 * Records a local sealed batch of steps onto L6 History.
 * Note: `l6-history` has ZERO dependency on `l3-commands` or `l4-arbitration`!
 * Implements Domain 02 §2.4 Coalescing Identity Law: when consecutive `coalescable` text edits
 * merge, the merged record adopts the NEW incoming `entryId` (invalidating stale undo tokens).
 */
export function recordLocalHistoryTransaction(
  history: HistoryState,
  beforeDocState: KernelDocState,
  beforeSelection: CanonicalSelection,
  afterSelection: CanonicalSelection,
  steps: readonly Step[],
  commandId: string,
  coalescable: boolean,
): HistoryState {
  if (steps.length === 0) return history;

  // Compute exact step-by-step inverse in reverse application order
  let cursorState = beforeDocState;
  const perStepInverses: Array<readonly Step[]> = [];
  for (const s of steps) {
    perStepInverses.push(invertStep(cursorState, s));
    cursorState = applyStep(cursorState, s);
  }

  const inverseSteps: Step[] = [];
  for (let i = perStepInverses.length - 1; i >= 0; i -= 1) {
    inverseSteps.push(...perStepInverses[i]!);
  }

  const incomingId = history.nextEntryId;
  const beforeKey = selectionComparisonKey(beforeSelection);
  const afterKey = selectionComparisonKey(afterSelection);

  const top = history.undoBranch[history.undoBranch.length - 1];
  if (
    coalescable &&
    top?.coalescable &&
    top.commandId === commandId &&
    top.selectionAfterKey === beforeKey
  ) {
    const mergedItem: HistoryItem = {
      entryId: incomingId, // Advance identity!
      commandId,
      coalescable: true,
      forwardSteps: [...top.forwardSteps, ...steps],
      inverseSteps: [...inverseSteps, ...top.inverseSteps],
      selectionBefore: top.selectionBefore,
      selectionBeforeKey: top.selectionBeforeKey,
      selectionAfterKey: afterKey,
    };
    return {
      nextEntryId: incomingId + 1,
      undoBranch: [...history.undoBranch.slice(0, -1), mergedItem],
      redoBranch: [],
    };
  }

  const freshItem: HistoryItem = {
    entryId: incomingId,
    commandId,
    coalescable,
    forwardSteps: steps,
    inverseSteps,
    selectionBefore: toSelectionCandidate(beforeSelection),
    selectionBeforeKey: beforeKey,
    selectionAfterKey: afterKey,
  };

  return {
    nextEntryId: incomingId + 1,
    undoBranch: [...history.undoBranch, freshItem],
    redoBranch: [],
  };
}

export interface HistoryPopOutcome {
  readonly performed: boolean;
  readonly history: HistoryState;
  readonly doc: DocumentNode;
  readonly annotations: AnnotationTable;
  readonly selection: CanonicalSelection;
  readonly appliedSteps: readonly Step[];
  readonly mapping: Mapping;
}

function applyHistoryBranchPop(
  sourceBranch: readonly HistoryItem[],
  targetBranch: readonly HistoryItem[],
  nextEntryId: number,
  currentState: KernelDocState,
  currentSelection: CanonicalSelection,
  restoreRecordedSelection: boolean,
): HistoryPopOutcome {
  if (sourceBranch.length === 0) {
    return {
      performed: false,
      history: { nextEntryId, undoBranch: sourceBranch, redoBranch: targetBranch },
      doc: currentState.doc,
      annotations: currentState.annotations,
      selection: currentSelection,
      appliedSteps: [],
      mapping: new Mapping(),
    };
  }

  const item = sourceBranch[sourceBranch.length - 1]!;
  let working = currentState;
  let mapping = new Mapping();
  const applied: Step[] = [];
  const reverseInverses: Array<readonly Step[]> = [];

  try {
    for (const invStep of item.inverseSteps) {
      reverseInverses.push(invertStep(working, invStep));
      working = applyStep(working, invStep);
      mapping = mapping.appendMap(getStepMap(invStep));
      applied.push(invStep);
    }
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    return {
      performed: false,
      history: {
        nextEntryId,
        undoBranch: sourceBranch.slice(0, -1),
        redoBranch: targetBranch,
      },
      doc: currentState.doc,
      annotations: currentState.annotations,
      selection: currentSelection,
      appliedSteps: [],
      mapping: new Mapping(),
    };
  }

  // Fail-closed schema safety check: if concurrent remote edit rendered this history item invalid, skip safely
  if (validateDocumentInvariants(working.doc, working.annotations).length > 0) {
    return {
      performed: false,
      history: {
        nextEntryId,
        undoBranch: sourceBranch.slice(0, -1),
        redoBranch: targetBranch,
      },
      doc: currentState.doc,
      annotations: currentState.annotations,
      selection: currentSelection,
      appliedSteps: [],
      mapping: new Mapping(),
    };
  }

  const mirrorInverseSteps: Step[] = [];
  for (let i = reverseInverses.length - 1; i >= 0; i -= 1) {
    mirrorInverseSteps.push(...reverseInverses[i]!);
  }

  let nextSelection: CanonicalSelection;
  if (restoreRecordedSelection) {
    try {
      nextSelection = commitSelectionWrite(working.doc, item.selectionBefore, "history_restore");
    } catch (err) {
      if (!(err instanceof RangeError)) throw err;
      nextSelection = mapSelectionThroughMapping(working.doc, currentSelection, mapping);
    }
  } else {
    nextSelection = mapSelectionThroughMapping(working.doc, currentSelection, mapping);
  }

  const mirrorItem: HistoryItem = {
    entryId: nextEntryId,
    commandId: item.commandId,
    coalescable: false,
    forwardSteps: applied,
    inverseSteps: mirrorInverseSteps,
    selectionBefore: toSelectionCandidate(currentSelection),
    selectionBeforeKey: selectionComparisonKey(currentSelection),
    selectionAfterKey: selectionComparisonKey(nextSelection),
  };

  return {
    performed: true,
    history: {
      nextEntryId: nextEntryId + 1,
      undoBranch: sourceBranch.slice(0, -1),
      redoBranch: [...targetBranch, mirrorItem],
    },
    doc: working.doc,
    annotations: working.annotations,
    selection: nextSelection,
    appliedSteps: applied,
    mapping,
  };
}

export function performUndo(
  history: HistoryState,
  currentState: KernelDocState,
  currentSelection: CanonicalSelection,
  hasConcurrentRemoteEdits = false,
): HistoryPopOutcome {
  return applyHistoryBranchPop(
    history.undoBranch,
    history.redoBranch,
    history.nextEntryId,
    currentState,
    currentSelection,
    !hasConcurrentRemoteEdits,
  );
}

export function performRedo(
  history: HistoryState,
  currentState: KernelDocState,
  currentSelection: CanonicalSelection,
): HistoryPopOutcome {
  const res = applyHistoryBranchPop(
    history.redoBranch,
    history.undoBranch,
    history.nextEntryId,
    currentState,
    currentSelection,
    false,
  );
  return {
    ...res,
    history: {
      nextEntryId: res.history.nextEntryId,
      undoBranch: res.history.redoBranch,
      redoBranch: res.history.undoBranch,
    },
  };
}

export interface RebasedHistoryGroupInput {
  readonly forwardSteps: readonly Step[];
  readonly inverseSteps: readonly Step[];
}

function rebaseBranchItems(
  branch: readonly HistoryItem[],
  remoteOnlyMappingAtBase: Mapping,
  rebasedHistoryIdsInvolved: ReadonlySet<number>,
  rebasedByHistoryId: ReadonlyMap<number, RebasedHistoryGroupInput>,
): readonly HistoryItem[] {
  if (remoteOnlyMappingAtBase.maps.length === 0 && rebasedHistoryIdsInvolved.size === 0) {
    return branch;
  }
  if (branch.length === 0) return branch;

  const out: HistoryItem[] = [];
  for (const item of branch) {
    if (rebasedHistoryIdsInvolved.has(item.entryId)) {
      const group = rebasedByHistoryId.get(item.entryId);
      const unconfirmedInvCount = group ? group.inverseSteps.length : 0;
      const rebasedOlderInverses: Step[] = [];
      let olderDropped = false;

      // Preserve & rebase any already-confirmed (or un-retagged) older prefix of a coalesced HistoryItem.
      // `inverseSteps` is stored newest-first: `[...unconfirmedSuffixInverses, ...confirmedOlderPrefixInverses]`.
      if (item.inverseSteps.length > unconfirmedInvCount) {
        const olderInverses = item.inverseSteps.slice(unconfirmedInvCount);
        for (const inv of olderInverses) {
          const mapped = rebaseStep(inv, remoteOnlyMappingAtBase);
          if (!mapped) {
            olderDropped = true;
            break;
          }
          rebasedOlderInverses.push(mapped);
        }
      }

      const combinedInverses: Step[] = [
        ...(group ? group.inverseSteps : []),
        ...(olderDropped ? [] : rebasedOlderInverses),
      ];
      if (combinedInverses.length === 0) continue;

      const unconfirmedFwdCount = group ? group.forwardSteps.length : 0;
      const olderFwdCount = Math.max(0, item.forwardSteps.length - unconfirmedFwdCount);
      const rebasedOlderForwards: Step[] = [];
      for (const fwd of item.forwardSteps.slice(0, olderFwdCount)) {
        const mapped = rebaseStep(fwd, remoteOnlyMappingAtBase);
        if (mapped) rebasedOlderForwards.push(mapped);
      }

      let rebasedSel = item.selectionBefore;
      if (rebasedSel.kind === "text") {
        rebasedSel = {
          ...rebasedSel,
          anchor: remoteOnlyMappingAtBase.map(rebasedSel.anchor, 1),
          head: remoteOnlyMappingAtBase.map(rebasedSel.head, 1),
        };
      }
      out.push({
        ...item,
        coalescable: false,
        forwardSteps: [...rebasedOlderForwards, ...(group ? group.forwardSteps : [])],
        inverseSteps: combinedInverses,
        selectionBefore: rebasedSel,
      });
      continue;
    }

    const rebasedInverses: Step[] = [];
    let dropped = false;
    for (const inv of item.inverseSteps) {
      const mapped = rebaseStep(inv, remoteOnlyMappingAtBase);
      if (!mapped) {
        dropped = true;
        break;
      }
      rebasedInverses.push(mapped);
    }
    if (dropped || rebasedInverses.length === 0) continue;

    let rebasedSelBefore = item.selectionBefore;
    if (rebasedSelBefore.kind === "text") {
      rebasedSelBefore = {
        ...rebasedSelBefore,
        anchor: remoteOnlyMappingAtBase.map(rebasedSelBefore.anchor, 1),
        head: remoteOnlyMappingAtBase.map(rebasedSelBefore.head, 1),
      };
    }

    out.push({
      ...item,
      coalescable: false,
      inverseSteps: rebasedInverses,
      selectionBefore: rebasedSelBefore,
    });
  }
  return out;
}

/**
 * Rebases local Undo/Redo stacks across remote collaborative `Mapping` (Selective Collaborative Undo).
 * Confirmed items shift across `remoteOnlyMappingAtBase` (zero rollback deletion contamination),
 * while unconfirmed items adopt their freshly rebased forward/inverse steps!
 */
export function rebaseHistoryAcrossRemote(
  history: HistoryState,
  remoteOnlyMappingAtBase: Mapping,
  rebasedHistoryIdsInvolved: ReadonlySet<number> = new Set(),
  rebasedByHistoryId: ReadonlyMap<number, RebasedHistoryGroupInput> = new Map(),
): HistoryState {
  if (remoteOnlyMappingAtBase.maps.length === 0 && rebasedHistoryIdsInvolved.size === 0) {
    return history;
  }
  return {
    nextEntryId: history.nextEntryId,
    undoBranch: rebaseBranchItems(
      history.undoBranch,
      remoteOnlyMappingAtBase,
      rebasedHistoryIdsInvolved,
      rebasedByHistoryId,
    ),
    redoBranch: rebaseBranchItems(
      history.redoBranch,
      remoteOnlyMappingAtBase,
      rebasedHistoryIdsInvolved,
      rebasedByHistoryId,
    ),
  };
}

export * from "./time-travel.ts";
