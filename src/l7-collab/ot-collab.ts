import {
  type AnnotationTable,
  type DocumentNode,
  validateDocumentInvariants,
} from "../l0-model/index.ts";
import { type CanonicalSelection, mapSelectionThroughMapping } from "../l2-selection/index.ts";
import {
  applyStep,
  getStepMap,
  invertStep,
  type KernelDocState,
  Mapping,
  rebaseStep,
  type Step,
  type StepMap,
} from "../l5-step/index.ts";

export interface UnconfirmedStepEntry {
  readonly step: Step;
  readonly inverseSteps: readonly Step[];
  readonly historyEntryId?: number;
}

export interface CollabClientState {
  readonly clientId: string;
  readonly version: number;
  readonly unconfirmed: readonly UnconfirmedStepEntry[];
}

export interface WireStepEnvelope {
  readonly version: number;
  readonly clientId: string;
  readonly step: Step;
}

export interface SendableBatch {
  readonly baseVersion: number;
  readonly clientId: string;
  readonly steps: readonly Step[];
}

export function createCollabClientState(clientId: string, initialVersion = 0): CollabClientState {
  return {
    clientId,
    version: initialVersion,
    unconfirmed: [],
  };
}

/** Queues locally applied L5 atomic steps for outbound authoritative sync. */
export function recordLocalCollabSteps(
  collab: CollabClientState,
  stateBeforeSteps: KernelDocState,
  steps: readonly Step[],
  historyEntryId?: number,
): CollabClientState {
  if (steps.length === 0) return collab;
  let cursor = stateBeforeSteps;
  const entries: UnconfirmedStepEntry[] = [];
  for (const step of steps) {
    const inverseSteps = invertStep(cursor, step);
    cursor = applyStep(cursor, step);
    entries.push({
      step,
      inverseSteps,
      ...(historyEntryId !== undefined ? { historyEntryId } : {}),
    });
  }
  return {
    ...collab,
    unconfirmed: [...collab.unconfirmed, ...entries],
  };
}

export function getSendableSteps(collab: CollabClientState): SendableBatch | null {
  if (collab.unconfirmed.length === 0) return null;
  return {
    baseVersion: collab.version,
    clientId: collab.clientId,
    steps: collab.unconfirmed.map((u) => u.step),
  };
}

/**
 * Retags unconfirmed L7 steps carrying `prevEntryId` to `nextEntryId` when L6 history
 * coalesces consecutive edits and advances the merged item's `entryId`.
 */
export function retagUnconfirmedHistoryEntryId(
  collab: CollabClientState,
  prevEntryId: number,
  nextEntryId: number,
): CollabClientState {
  if (prevEntryId === nextEntryId || collab.unconfirmed.length === 0) return collab;
  let changed = false;
  const nextUnconfirmed = collab.unconfirmed.map((u) => {
    if (u.historyEntryId === prevEntryId) {
      changed = true;
      return { ...u, historyEntryId: nextEntryId };
    }
    return u;
  });
  return changed ? { ...collab, unconfirmed: nextUnconfirmed } : collab;
}

export interface RebasedHistoryStepGroup {
  readonly forwardSteps: readonly Step[];
  readonly inverseSteps: readonly Step[];
}

export interface CollabReceiveResult {
  readonly collab: CollabClientState;
  readonly doc: DocumentNode;
  readonly annotations: AnnotationTable;
  readonly selection: CanonicalSelection;
  /** Pure mapping of remote peer steps at the confirmed base (contains ZERO local rollback maps). */
  readonly remoteOnlyMappingAtBase: Mapping;
  /** Net mapping from previous local state to new rebased local state (for L8 incremental layout). */
  readonly netMappingFromPreviousLocal: Mapping;
  /** History entry IDs whose unconfirmed steps participated in this rebase pass. */
  readonly rebasedHistoryIdsInvolved: ReadonlySet<number>;
  /** Exact rebased forward & inverse steps per unconfirmed `historyEntryId`. */
  readonly rebasedByHistoryId: ReadonlyMap<number, RebasedHistoryStepGroup>;
  readonly droppedConflictSteps: number;
  /**
   * For every surviving entry of the returned `collab.unconfirmed`, the index of the entry it
   * originated from in the *input* `collab.unconfirmed` list. Lets callers (L7 sandbox wire
   * accounting, telemetry) tell which sent steps a rebase acknowledged, rebased or dropped.
   */
  readonly unconfirmedProvenance: readonly number[];
}

/**
 * Authoritative Server OT Rebase (`prosemirror-collab` paradigm + L7 Structural Safety Gate).
 * Notice: `l7-collab` has ZERO imports from `l3-commands` or `l4-arbitration`! Remote replay
 * never re-runs local business admission or section/marker post-fixers.
 */
export function receiveAuthoritativeSteps(
  collab: CollabClientState,
  currentState: KernelDocState,
  currentSelection: CanonicalSelection,
  envelopes: readonly WireStepEnvelope[],
): CollabReceiveResult {
  const emptySet = new Set<number>();
  const emptyMap = new Map<number, RebasedHistoryStepGroup>();
  const fresh = envelopes.filter((e) => e.version > collab.version);
  if (fresh.length === 0) {
    return {
      collab,
      doc: currentState.doc,
      annotations: currentState.annotations,
      selection: currentSelection,
      remoteOnlyMappingAtBase: new Mapping(),
      netMappingFromPreviousLocal: new Mapping(),
      rebasedHistoryIdsInvolved: emptySet,
      rebasedByHistoryId: emptyMap,
      droppedConflictSteps: 0,
      unconfirmedProvenance: collab.unconfirmed.map((_, index) => index),
    };
  }

  // Fast path: pure acknowledgement of our own prefix steps with zero interleaving remote steps
  let ackCount = 0;
  while (
    ackCount < fresh.length &&
    ackCount < collab.unconfirmed.length &&
    fresh[ackCount]!.clientId === collab.clientId
  ) {
    ackCount += 1;
  }

  if (ackCount === fresh.length) {
    return {
      collab: {
        ...collab,
        version: fresh[fresh.length - 1]!.version,
        unconfirmed: collab.unconfirmed.slice(ackCount),
      },
      doc: currentState.doc,
      annotations: currentState.annotations,
      selection: currentSelection,
      remoteOnlyMappingAtBase: new Mapping(),
      netMappingFromPreviousLocal: new Mapping(),
      rebasedHistoryIdsInvolved: emptySet,
      rebasedByHistoryId: emptyMap,
      droppedConflictSteps: 0,
      unconfirmedProvenance: collab.unconfirmed.slice(ackCount).map((_, index) => index + ackCount),
    };
  }

  // Split mixed batches into contiguous own-ack vs remote runs so that:
  // (a) leading own acks confirm before remote rebasing (no bogus order swap), and
  // (b) remote steps rebase & prune conflicting local unconfirmed steps BEFORE subsequent own acks!
  const firstIsOwn = fresh[0]!.clientId === collab.clientId;
  let splitIdx = 1;
  while (
    splitIdx < fresh.length &&
    (fresh[splitIdx]!.clientId === collab.clientId) === firstIsOwn
  ) {
    splitIdx += 1;
  }
  if (splitIdx < fresh.length) {
    const firstRes = receiveAuthoritativeSteps(
      collab,
      currentState,
      currentSelection,
      fresh.slice(0, splitIdx),
    );
    const restRes = receiveAuthoritativeSteps(
      firstRes.collab,
      { doc: firstRes.doc, annotations: firstRes.annotations },
      firstRes.selection,
      fresh.slice(splitIdx),
    );
    const mergedIds = new Set<number>([
      ...firstRes.rebasedHistoryIdsInvolved,
      ...restRes.rebasedHistoryIdsInvolved,
    ]);
    const mergedById = new Map<number, RebasedHistoryStepGroup>(firstRes.rebasedByHistoryId);
    for (const [k, v] of restRes.rebasedByHistoryId) {
      mergedById.set(k, v);
    }
    return {
      collab: restRes.collab,
      doc: restRes.doc,
      annotations: restRes.annotations,
      selection: restRes.selection,
      remoteOnlyMappingAtBase: firstRes.remoteOnlyMappingAtBase.appendMapping(
        restRes.remoteOnlyMappingAtBase,
      ),
      netMappingFromPreviousLocal: firstRes.netMappingFromPreviousLocal.appendMapping(
        restRes.netMappingFromPreviousLocal,
      ),
      rebasedHistoryIdsInvolved: mergedIds,
      rebasedByHistoryId: mergedById,
      droppedConflictSteps: firstRes.droppedConflictSteps + restRes.droppedConflictSteps,
      unconfirmedProvenance: restRes.unconfirmedProvenance.map(
        (index) => firstRes.unconfirmedProvenance[index] ?? index,
      ),
    };
  }

  // Full OT Rebase:
  // 1. Invert all remaining local unconfirmed steps back to `confirmedBaseState`
  let workingState = currentState;
  let rollbackMapping = new Mapping();
  for (let i = collab.unconfirmed.length - 1; i >= 0; i -= 1) {
    for (const inv of collab.unconfirmed[i]!.inverseSteps) {
      workingState = applyStep(workingState, inv);
      rollbackMapping = rollbackMapping.appendMap(getStepMap(inv));
    }
  }

  // 2. Apply authoritative server steps in strict server sequence, advancing `unconfirmedIdx` for our own acks
  let unconfirmedIdx = 0;
  let remoteOnlyMappingAtBase = new Mapping();
  let allServerMapping = new Mapping();

  for (const env of fresh) {
    workingState = applyStep(workingState, env.step);
    const map = getStepMap(env.step);
    allServerMapping = allServerMapping.appendMap(map);
    if (env.clientId === collab.clientId && unconfirmedIdx < collab.unconfirmed.length) {
      unconfirmedIdx += 1;
    } else {
      remoteOnlyMappingAtBase = remoteOnlyMappingAtBase.appendMap(map);
    }
  }

  // 3. Rebase remaining unconfirmed local steps over `remoteOnlyMappingAtBase`
  const remainingLocal = collab.unconfirmed.slice(unconfirmedIdx);
  const rebasedHistoryIdsInvolved = new Set<number>();
  const groupedForward = new Map<number, Step[]>();
  const groupedPerStepInverses = new Map<number, Array<readonly Step[]>>();

  for (const r of remainingLocal) {
    if (r.historyEntryId !== undefined) {
      rebasedHistoryIdsInvolved.add(r.historyEntryId);
    }
  }

  const nextUnconfirmed: UnconfirmedStepEntry[] = [];
  const nextUnconfirmedProvenance: number[] = [];
  let rebaseFrontierMapping = remoteOnlyMappingAtBase;
  let replayForwardMapping = new Mapping();
  let droppedConflictSteps = 0;

  const prependRollbackToFrontier = (
    frontier: Mapping,
    rollbackMap: StepMap,
    rebasedMap?: StepMap,
  ): Mapping => {
    const shiftedMirrors = new Map<number, number>();
    for (const [k, v] of frontier.mirrors) {
      shiftedMirrors.set(k + 1, v + 1);
    }
    if (rebasedMap) {
      const rebasedIdx = frontier.maps.length + 1;
      shiftedMirrors.set(0, rebasedIdx);
      return new Mapping([rollbackMap, ...frontier.maps, rebasedMap], shiftedMirrors);
    }
    return new Mapping([rollbackMap, ...frontier.maps], shiftedMirrors);
  };

  for (let localOffset = 0; localOffset < remainingLocal.length; localOffset += 1) {
    const pending = remainingLocal[localOffset]!;
    const originalMap = getStepMap(pending.step);
    const rebased = rebaseStep(pending.step, rebaseFrontierMapping, workingState.doc);

    if (!rebased) {
      droppedConflictSteps += 1;
      rebaseFrontierMapping = prependRollbackToFrontier(
        rebaseFrontierMapping,
        originalMap.invert(),
      );
      continue;
    }

    const candidateState = applyStep(workingState, rebased);
    if (validateDocumentInvariants(candidateState.doc, candidateState.annotations).length > 0) {
      droppedConflictSteps += 1;
      rebaseFrontierMapping = prependRollbackToFrontier(
        rebaseFrontierMapping,
        originalMap.invert(),
      );
      continue;
    }

    const inv = invertStep(workingState, rebased);
    const rebasedMap = getStepMap(rebased);
    workingState = candidateState;
    nextUnconfirmed.push({
      step: rebased,
      inverseSteps: inv,
      ...(pending.historyEntryId !== undefined ? { historyEntryId: pending.historyEntryId } : {}),
    });
    nextUnconfirmedProvenance.push(unconfirmedIdx + localOffset);

    if (pending.historyEntryId !== undefined) {
      const hid = pending.historyEntryId;
      if (!groupedForward.has(hid)) {
        groupedForward.set(hid, []);
        groupedPerStepInverses.set(hid, []);
      }
      groupedForward.get(hid)!.push(rebased);
      groupedPerStepInverses.get(hid)!.push(inv);
    }

    replayForwardMapping = replayForwardMapping.appendMap(rebasedMap);
    rebaseFrontierMapping = prependRollbackToFrontier(
      rebaseFrontierMapping,
      originalMap.invert(),
      rebasedMap,
    );
  }

  const rebasedByHistoryId = new Map<number, RebasedHistoryStepGroup>();
  for (const [hid, fwd] of groupedForward.entries()) {
    const perStepInvs = groupedPerStepInverses.get(hid) ?? [];
    const invFlat: Step[] = [];
    for (let i = perStepInvs.length - 1; i >= 0; i -= 1) {
      invFlat.push(...perStepInvs[i]!);
    }
    rebasedByHistoryId.set(hid, { forwardSteps: fwd, inverseSteps: invFlat });
  }

  const netMappingFromPreviousLocal = rollbackMapping
    .appendMapping(allServerMapping)
    .appendMapping(replayForwardMapping);
  const nextSelection = mapSelectionThroughMapping(
    workingState.doc,
    currentSelection,
    netMappingFromPreviousLocal,
  );

  return {
    collab: {
      clientId: collab.clientId,
      version: fresh[fresh.length - 1]!.version,
      unconfirmed: nextUnconfirmed,
    },
    doc: workingState.doc,
    annotations: workingState.annotations,
    selection: nextSelection,
    remoteOnlyMappingAtBase,
    netMappingFromPreviousLocal,
    rebasedHistoryIdsInvolved,
    rebasedByHistoryId,
    droppedConflictSteps,
    unconfirmedProvenance: nextUnconfirmedProvenance,
  };
}

/**
 * Reference Authoritative Sequencer Server (used by DST simulation & Workbench dual-client mode).
 * Rejects stale `baseVersion !== serverVersion` (`409 Conflict` -> client rebases & retries!) and
 * enforces L0 Schema invariants so corrupt trees can never pollute the canonical log.
 */
export class AuthoritativeCollabServer {
  private state: KernelDocState;
  private log: WireStepEnvelope[] = [];

  public constructor(initialState: KernelDocState) {
    this.state = initialState;
  }

  public getVersion(): number {
    return this.log.length;
  }

  public getCanonicalState(): KernelDocState {
    return this.state;
  }

  public getStepsSince(version: number): readonly WireStepEnvelope[] {
    return this.log.slice(version);
  }

  public submitBatch(batch: SendableBatch):
    | {
        readonly accepted: true;
        readonly version: number;
        readonly newEnvelopes: readonly WireStepEnvelope[];
      }
    | { readonly accepted: false; readonly reason: "version_mismatch" | "schema_invalid" } {
    if (batch.baseVersion !== this.log.length) {
      return { accepted: false, reason: "version_mismatch" };
    }

    let candidate = this.state;
    for (const step of batch.steps) {
      candidate = applyStep(candidate, step);
    }
    if (validateDocumentInvariants(candidate.doc, candidate.annotations).length > 0) {
      return { accepted: false, reason: "schema_invalid" };
    }

    const added: WireStepEnvelope[] = [];
    for (const step of batch.steps) {
      const env: WireStepEnvelope = {
        version: this.log.length + 1,
        clientId: batch.clientId,
        step,
      };
      this.log.push(env);
      added.push(env);
    }
    this.state = candidate;
    return { accepted: true, version: this.log.length, newEnvelopes: added };
  }
}
