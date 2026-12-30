import commandsSpecJson from "../../spec/commands-and-denials.json" with { type: "json" };
import {
  type AnnotationTable,
  createDocument,
  createParagraph,
  createText,
  type DocumentNode,
  extractPlainText,
  type FloatingObstacleSpec,
  findOwningParagraphForFloat,
  type MarkSet,
} from "../l0-model/index.ts";
import {
  type CanonicalSelection,
  type CommandFocusEffect,
  commitSelectionWrite,
  FocusOwnerStatechart,
  type SelectionCandidate,
} from "../l2-selection/index.ts";
import {
  applyFormatPainterMarks as applyFormatPainterMarksL3,
  type CommandExecutionOutcome,
  type CommandId,
  type CommandParams,
  type CommandStateSnapshot,
  evaluateCommandStates,
  executeCommand,
} from "../l3-commands/index.ts";
import type { EngineStateSnapshot } from "../l4-arbitration/index.ts";
import {
  type AttrStep,
  applyStep,
  formatStepSummary,
  getStepMap,
  Mapping,
  patchRootGovernanceFlagsInStepPairs,
  type Step,
} from "../l5-step/index.ts";
import {
  createHistoryState,
  type HistoryState,
  performRedo,
  performUndo,
  rebaseHistoryAcrossRemote,
  recordLocalHistoryTransaction,
  sealTopHistoryCoalescing,
} from "../l6-history/index.ts";
import {
  type CollabClientState,
  createCollabClientState,
  getSendableSteps,
  receiveAuthoritativeSteps,
  recordLocalCollabSteps,
  retagUnconfirmedHistoryEntryId,
  type SendableBatch,
  type WireStepEnvelope,
} from "../l7-collab/index.ts";
import {
  DETERMINISTIC_TEXT_MEASURER,
  hitTestPagePoint,
  type LayoutSnapshot,
  layoutDocument,
  queryCaretGeometry,
  type TextMeasurer,
} from "../l8-layout/index.ts";
import {
  computePageViewPlacements,
  type PlacementStack,
  projectToolbarViewModel,
  screenPointToPageLocal,
  type ToolbarButtonViewModel,
  type ViewPreferences,
} from "../l9-view/index.ts";
import {
  type ClipboardInboundEnvelope,
  type ClipboardPasteOutcome,
  executeInboundPastePipeline,
} from "./clipboard-staging.ts";

export interface ImeCompositionState {
  readonly active: boolean;
  readonly preeditText: string;
}

export interface EngineTransactionEvent {
  readonly beforeDoc: DocumentNode;
  readonly beforeAnnotations: AnnotationTable;
  readonly beforeSelection: CanonicalSelection;
  readonly afterSelection: CanonicalSelection;
  readonly steps: readonly Step[];
  readonly label: string;
  readonly source: "command" | "paste" | "undo" | "redo" | "remote_ot";
}

export interface EngineFullSnapshot {
  readonly state: EngineStateSnapshot;
  readonly history: HistoryState;
  readonly collab: CollabClientState;
  readonly hasReceivedRemoteEdits: boolean;
}

export interface TraceStepSummary {
  readonly stepKind: string;
  readonly from: number;
  readonly to: number;
  readonly mapRanges: number;
  readonly description: string;
}

/** Projects L5 `Step[]` into lightweight trace summaries without exposing L5 internals to hosts. */
export function summarizeStepsForTrace(
  steps: readonly Step[] | undefined,
): readonly TraceStepSummary[] {
  if (!steps || steps.length === 0) return [];
  return steps.map((step) => {
    const sMap = getStepMap(step);
    return {
      stepKind: step.kind,
      from:
        "from" in step && typeof step.from === "number" ? step.from : "pos" in step ? step.pos : 0,
      to: "to" in step && typeof step.to === "number" ? step.to : "pos" in step ? step.pos : 0,
      mapRanges: sMap.ranges.length,
      description: formatStepSummary(step),
    };
  });
}

export interface TransactionTraceEntry {
  readonly seq: number;
  readonly source: "command" | "paste" | "undo" | "redo" | "remote_ot" | "pointer";
  readonly label: string;
  readonly stepsSummary: readonly string[];
  readonly mapRanges: readonly string[];
  readonly reusedPages: number;
  readonly reflowedPages: number;
}

/**
 * Top-level Engine Coordinator Shell (`L1 -> L9` unidirectional runtime loop).
 * Maintains dual layout isolation (`lastCompleteLayout` vs `viewPlacements`) and live trace records.
 */
export class DocumentEngineCoordinator {
  private state: EngineStateSnapshot;
  private history: HistoryState = createHistoryState();
  private collab: CollabClientState;
  private readonly focusOwner = new FocusOwnerStatechart();
  private measurer: TextMeasurer;
  private layout: LayoutSnapshot;
  private viewPrefs: ViewPreferences = { hidePageWhitespace: false, pageGap: 24 };
  private placements: PlacementStack;
  private ime: ImeCompositionState = { active: false, preeditText: "" };
  private hasReceivedRemoteEdits = false;
  private traceSeq = 1;
  private readonly traces: TransactionTraceEntry[] = [];
  private readonly txListeners = new Set<(event: EngineTransactionEvent) => void>();

  public subscribeTransactions(listener: (event: EngineTransactionEvent) => void): () => void {
    this.txListeners.add(listener);
    return () => this.txListeners.delete(listener);
  }

  /** Captures a full engine snapshot (used by non-destructive Time-Travel resume). */
  public captureFullSnapshot(): EngineFullSnapshot {
    return {
      state: this.state,
      history: this.history,
      collab: this.collab,
      hasReceivedRemoteEdits: this.hasReceivedRemoteEdits,
    };
  }

  /** Restores a previously captured full engine snapshot (used by non-destructive Time-Travel resume). */
  public restoreFullSnapshot(snapshot: EngineFullSnapshot): void {
    this.state = snapshot.state;
    this.history = snapshot.history;
    this.collab = snapshot.collab;
    this.hasReceivedRemoteEdits = snapshot.hasReceivedRemoteEdits;
    this.layout = layoutDocument(this.state.doc, null, null, this.measurer);
    this.placements = computePageViewPlacements(this.layout, this.viewPrefs);
  }

  /**
   * Synchronizes the active non-empty selection's inline marks with `targetMarks`
   * through the single L3 `applyFormatPainterMarks` exit as ONE atomic transaction
   * (single L6 History Undo/Redo step, single L7 collab batch, single layout refresh).
   */
  public applyFormatPainterMarks(targetMarks: MarkSet): CommandExecutionOutcome {
    const beforeState = this.state;
    const outcome = applyFormatPainterMarksL3(beforeState, targetMarks);
    return this.commitCommandOutcome(beforeState, "set_mark", outcome);
  }

  /**
   * Moves an anchored floating obstacle vertically by `deltaY` in a single undoable transaction,
   * updating L6 history, L7 collab, L8/L9 layout, and notifying transaction subscribers.
   */
  public moveFloatingObstacle(
    floatId: string,
    deltaY: number,
  ): { readonly moved: boolean; readonly stepSummaries: readonly TraceStepSummary[] } {
    if (this.state.doc.attrs.readOnly || Math.abs(deltaY) < 1) {
      return { moved: false, stepSummaries: [] };
    }
    const curState = this.state;
    const owner = findOwningParagraphForFloat(curState.doc, floatId);
    if (!owner?.para.attrs.floatingObstacles) {
      return { moved: false, stepSummaries: [] };
    }
    const prevSpec = owner.para.attrs.floatingObstacles[owner.specIndex]!;
    const updatedSpec: FloatingObstacleSpec = {
      ...prevSpec,
      offsetY: Math.max(0, Math.round(prevSpec.offsetY + deltaY)),
    };
    const nextList = owner.para.attrs.floatingObstacles.map((s, idx) =>
      idx === owner.specIndex ? updatedSpec : s,
    );
    const step: AttrStep = {
      kind: "attr",
      pos: owner.pos,
      attrs: {
        ...owner.para.attrs,
        floatingObstacles: nextList,
      },
    };
    const beforeDocState = { doc: curState.doc, annotations: curState.annotations };
    const nextDocState = applyStep(beforeDocState, step);
    this.history = recordLocalHistoryTransaction(
      this.history,
      beforeDocState,
      curState.selection,
      curState.selection,
      [step],
      "move_floating_box",
      false,
    );
    this.collab = recordLocalCollabSteps(this.collab, beforeDocState, [step]);
    this.state = {
      revision: curState.revision + 1,
      doc: nextDocState.doc,
      annotations: nextDocState.annotations,
      selection: curState.selection,
    };
    this.layout = layoutDocument(this.state.doc, null, null, this.measurer);
    this.placements = computePageViewPlacements(this.layout, this.viewPrefs);
    this.pushTrace("command", "move_floating_box", [step], new Mapping());
    this.emitTransaction({
      beforeDoc: curState.doc,
      beforeAnnotations: curState.annotations,
      beforeSelection: curState.selection,
      afterSelection: curState.selection,
      steps: [step],
      label: "move_floating_box",
      source: "command",
    });
    return { moved: true, stepSummaries: summarizeStepsForTrace([step]) };
  }

  public getHasReceivedRemoteEdits(): boolean {
    return this.hasReceivedRemoteEdits;
  }

  private emitTransaction(event: EngineTransactionEvent): void {
    if (event.steps.length === 0) return;
    for (const l of this.txListeners) l(event);
  }

  public constructor(
    initialDoc?: DocumentNode,
    initialAnnotations: AnnotationTable = [],
    clientId = "client_A",
    measurer: TextMeasurer = DETERMINISTIC_TEXT_MEASURER,
  ) {
    const doc =
      initialDoc ??
      createDocument([
        createParagraph([createText("DocEngine Harness: L1-L9 Reference Foundation")]),
      ]);
    const selection = commitSelectionWrite(doc, { kind: "text", anchor: 1, head: 1 }, "init");
    this.state = {
      revision: 0,
      doc,
      annotations: initialAnnotations,
      selection,
    };
    this.collab = createCollabClientState(clientId, 0);
    this.measurer = measurer;
    this.layout = layoutDocument(doc, null, null, this.measurer);
    this.placements = computePageViewPlacements(this.layout, this.viewPrefs);
  }

  public getTextMeasurer(): TextMeasurer {
    return this.measurer;
  }

  public setTextMeasurer(measurer: TextMeasurer): void {
    this.measurer = measurer;
    this.layout = layoutDocument(this.state.doc, null, null, this.measurer);
    this.placements = computePageViewPlacements(this.layout, this.viewPrefs);
  }

  /**
   * Atomically replaces the active document, annotations, and synced collab base version
   * (clearing stale L6 undo/redo stacks and recomputing full L8/L9 layout).
   */
  public loadDocumentState(
    doc: DocumentNode,
    annotations: AnnotationTable,
    syncedCollabVersion = 0,
  ): void {
    const selection = commitSelectionWrite(doc, { kind: "text", anchor: 1, head: 1 }, "init");
    this.state = {
      revision: 0,
      doc,
      annotations,
      selection,
    };
    this.history = createHistoryState();
    this.collab = createCollabClientState(this.collab.clientId, syncedCollabVersion);
    this.hasReceivedRemoteEdits = false;
    this.ime = { active: false, preeditText: "" };
    this.layout = layoutDocument(doc, null, null, this.measurer);
    this.placements = computePageViewPlacements(this.layout, this.viewPrefs);
  }

  public getState(): EngineStateSnapshot {
    return this.state;
  }

  public getLayout(): LayoutSnapshot {
    return this.layout;
  }

  public getPlacements(): PlacementStack {
    return this.placements;
  }

  public getCommandStates(): CommandStateSnapshot {
    return evaluateCommandStates(this.state);
  }

  public getToolbarViewModel(): readonly ToolbarButtonViewModel[] {
    return projectToolbarViewModel(this.getCommandStates());
  }

  public getCaretPageIndex(): number {
    const sel = this.state.selection;
    return queryCaretGeometry(this.layout, sel.head, sel.affinity, this.measurer).pageIndex;
  }

  public getPlainText(): string {
    return extractPlainText(this.state.doc);
  }

  public getHistory(): HistoryState {
    return this.history;
  }

  public getCollabState(): CollabClientState {
    return this.collab;
  }

  public getFocusOwner(): FocusOwnerStatechart {
    return this.focusOwner;
  }

  public getImeState(): ImeCompositionState {
    return this.ime;
  }

  public getTraces(): readonly TransactionTraceEntry[] {
    return this.traces;
  }

  public setHidePageWhitespace(hide: boolean): PlacementStack {
    this.viewPrefs = { ...this.viewPrefs, hidePageWhitespace: hide };
    // Pure L9 placement recomputation: ZERO L8 `layoutDocument` call!
    this.placements = computePageViewPlacements(this.layout, this.viewPrefs);
    return this.placements;
  }

  /** Updates session/document governance flags (Read-Only / Track Revisions) without wiping History, Collab, or Caret. */
  public setDocumentFlags(flags: {
    readonly readOnly?: boolean;
    readonly trackRevisions?: boolean;
  }): EngineStateSnapshot {
    const nextDoc: DocumentNode = {
      ...this.state.doc,
      attrs: {
        ...this.state.doc.attrs,
        ...(flags.readOnly !== undefined ? { readOnly: flags.readOnly } : {}),
        ...(flags.trackRevisions !== undefined ? { trackRevisions: flags.trackRevisions } : {}),
      },
    };
    this.history = {
      ...this.history,
      undoBranch: patchRootGovernanceFlagsInStepPairs(this.history.undoBranch, flags),
      redoBranch: patchRootGovernanceFlagsInStepPairs(this.history.redoBranch, flags),
    };
    this.state = {
      ...this.state,
      revision: this.state.revision + 1,
      doc: nextDoc,
    };
    return this.state;
  }

  public setSelection(candidate: SelectionCandidate): void {
    const sel = commitSelectionWrite(this.state.doc, candidate, "keyboard_nav");
    this.state = { ...this.state, selection: sel };
  }

  /** Screen pointer click -> L9 inverse placement -> L8 geometry bounding-box `hitTest` -> L2 `commitSelectionWrite`. */
  public clickScreenPoint(
    screenX: number,
    screenY: number,
  ): { pos: number; hitDynamicField: boolean } {
    const pageCoord = screenPointToPageLocal(this.placements, screenX, screenY);
    const hit = hitTestPagePoint(
      this.layout,
      pageCoord.pageIndex,
      pageCoord.pageLocalX,
      pageCoord.pageLocalY,
      this.measurer,
    );
    const sel = commitSelectionWrite(
      this.state.doc,
      { kind: "text", anchor: hit.pos, head: hit.pos, affinity: hit.affinity },
      "pointer_hit",
    );
    this.state = { ...this.state, selection: sel };
    this.pushTrace(
      "pointer",
      `Click -> pos=${hit.pos}${hit.hitDynamicField ? " (snapped before dynamic field)" : ""}`,
      [],
      new Mapping(),
    );
    return { pos: hit.pos, hitDynamicField: hit.hitDynamicField };
  }

  /** IME Preedit lifecycle: composing text stays out of L6 History and L7 Collab until `endComposition`! */
  public startComposition(): void {
    this.ime = { active: true, preeditText: "" };
  }

  public updateComposition(preeditText: string): void {
    this.ime = { active: true, preeditText };
  }

  public endComposition(committedText: string): CommandExecutionOutcome {
    this.ime = { active: false, preeditText: "" };
    return this.dispatchCommand("insert_text", { text: committedText });
  }

  public dispatchCommand(commandId: CommandId, params?: CommandParams): CommandExecutionOutcome {
    const beforeState = this.state;
    const outcome = executeCommand(beforeState, commandId, params);
    return this.commitCommandOutcome(beforeState, commandId, outcome);
  }

  private commitCommandOutcome(
    beforeState: EngineStateSnapshot,
    commandId: CommandId,
    outcome: CommandExecutionOutcome,
  ): CommandExecutionOutcome {
    if (outcome.status === "executed") {
      const tr = outcome.transaction;
      const beforeUndoLen = this.history.undoBranch.length;
      const prevTopId =
        beforeUndoLen > 0 ? this.history.undoBranch[beforeUndoLen - 1]?.entryId : undefined;
      this.history = recordLocalHistoryTransaction(
        this.history,
        { doc: beforeState.doc, annotations: beforeState.annotations },
        beforeState.selection,
        tr.after.selection,
        tr.steps,
        commandId,
        tr.historyCoalesce,
      );
      const topEntryId = this.history.undoBranch[this.history.undoBranch.length - 1]?.entryId;
      // Only rewrite unconfirmed `historyEntryId` when `recordLocalHistoryTransaction` ACTUALLY coalesced!
      const didCoalesce = beforeUndoLen > 0 && this.history.undoBranch.length === beforeUndoLen;
      if (
        didCoalesce &&
        prevTopId !== undefined &&
        topEntryId !== undefined &&
        prevTopId !== topEntryId
      ) {
        this.collab = retagUnconfirmedHistoryEntryId(this.collab, prevTopId, topEntryId);
      }
      this.collab = recordLocalCollabSteps(
        this.collab,
        { doc: beforeState.doc, annotations: beforeState.annotations },
        tr.steps,
        topEntryId,
      );
      this.state = tr.after;
      const rawEffect = commandsSpecJson.commands[commandId].effect;
      const effect: CommandFocusEffect =
        rawEffect === "ui" || rawEffect === "host_side_effect" ? rawEffect : "document_mutation";
      this.focusOwner.settleAfterCommand(effect, commandId);
      this.refreshLayout(tr.mapping);
      this.pushTrace("command", commandId, tr.steps, tr.mapping);
      this.emitTransaction({
        beforeDoc: beforeState.doc,
        beforeAnnotations: beforeState.annotations,
        beforeSelection: beforeState.selection,
        afterSelection: tr.after.selection,
        steps: tr.steps,
        label: commandId,
        source: "command",
      });
    } else if (outcome.status === "selection_only") {
      this.state = outcome.nextState;
    }

    return outcome;
  }

  public paste(envelope: ClipboardInboundEnvelope): ClipboardPasteOutcome {
    const beforeState = this.state;
    const res = executeInboundPastePipeline(beforeState, envelope);
    if (res.status === "committed") {
      const tr = res.transaction;
      this.history = recordLocalHistoryTransaction(
        this.history,
        { doc: beforeState.doc, annotations: beforeState.annotations },
        beforeState.selection,
        tr.after.selection,
        tr.steps,
        "paste_fragment",
        false,
      );
      const topPasteId = this.history.undoBranch[this.history.undoBranch.length - 1]?.entryId;
      this.collab = recordLocalCollabSteps(
        this.collab,
        { doc: beforeState.doc, annotations: beforeState.annotations },
        tr.steps,
        topPasteId,
      );
      this.state = tr.after;
      this.refreshLayout(tr.mapping);
      this.pushTrace("paste", `paste (${res.usedCarrier})`, tr.steps, tr.mapping);
      this.emitTransaction({
        beforeDoc: beforeState.doc,
        beforeAnnotations: beforeState.annotations,
        beforeSelection: beforeState.selection,
        afterSelection: tr.after.selection,
        steps: tr.steps,
        label: `paste (${res.usedCarrier})`,
        source: "paste",
      });
    }
    return res;
  }

  public undo(): boolean {
    if (this.state.doc.attrs.readOnly) return false;
    const beforeState = this.state;
    const beforeDocState = { doc: beforeState.doc, annotations: beforeState.annotations };
    const pop = performUndo(
      this.history,
      beforeDocState,
      beforeState.selection,
      this.hasReceivedRemoteEdits,
    );
    if (!pop.performed) return false;
    this.history = pop.history;
    this.collab = recordLocalCollabSteps(this.collab, beforeDocState, pop.appliedSteps);
    this.state = {
      revision: this.state.revision + 1,
      doc: pop.doc,
      annotations: pop.annotations,
      selection: pop.selection,
    };
    this.refreshLayout(pop.mapping);
    this.pushTrace("undo", "selective_undo", pop.appliedSteps, pop.mapping);
    this.emitTransaction({
      beforeDoc: beforeState.doc,
      beforeAnnotations: beforeState.annotations,
      beforeSelection: beforeState.selection,
      afterSelection: pop.selection,
      steps: pop.appliedSteps,
      label: "selective_undo",
      source: "undo",
    });
    return true;
  }

  public redo(): boolean {
    if (this.state.doc.attrs.readOnly) return false;
    const beforeState = this.state;
    const beforeDocState = { doc: beforeState.doc, annotations: beforeState.annotations };
    const pop = performRedo(this.history, beforeDocState, beforeState.selection);
    if (!pop.performed) return false;
    this.history = pop.history;
    this.collab = recordLocalCollabSteps(this.collab, beforeDocState, pop.appliedSteps);
    this.state = {
      revision: this.state.revision + 1,
      doc: pop.doc,
      annotations: pop.annotations,
      selection: pop.selection,
    };
    this.refreshLayout(pop.mapping);
    this.pushTrace("redo", "selective_redo", pop.appliedSteps, pop.mapping);
    this.emitTransaction({
      beforeDoc: beforeState.doc,
      beforeAnnotations: beforeState.annotations,
      beforeSelection: beforeState.selection,
      afterSelection: pop.selection,
      steps: pop.appliedSteps,
      label: "selective_redo",
      source: "redo",
    });
    return true;
  }

  public flushSendableCollabBatch(): SendableBatch | null {
    const batch = getSendableSteps(this.collab);
    if (batch) {
      this.history = sealTopHistoryCoalescing(this.history);
    }
    return batch;
  }

  public receiveRemoteCollabSteps(envelopes: readonly WireStepEnvelope[]): void {
    const beforeState = this.state;
    const hadPeerSteps = envelopes.some(
      (e) => e.version > this.collab.version && e.clientId !== this.collab.clientId,
    );
    const res = receiveAuthoritativeSteps(
      this.collab,
      { doc: beforeState.doc, annotations: beforeState.annotations },
      beforeState.selection,
      envelopes,
    );
    this.collab = res.collab;
    if (hadPeerSteps) {
      this.hasReceivedRemoteEdits = true;
      this.history = rebaseHistoryAcrossRemote(
        this.history,
        res.remoteOnlyMappingAtBase,
        res.rebasedHistoryIdsInvolved,
        res.rebasedByHistoryId,
      );
    }
    this.state = {
      revision: this.state.revision + 1,
      doc: res.doc,
      annotations: res.annotations,
      selection: res.selection,
    };
    this.refreshLayout(res.netMappingFromPreviousLocal);
    if (hadPeerSteps) {
      this.pushTrace(
        "remote_ot",
        `ot_rebase (v=${res.collab.version})`,
        envelopes.map((e) => e.step),
        res.netMappingFromPreviousLocal,
      );
      this.emitTransaction({
        beforeDoc: beforeState.doc,
        beforeAnnotations: beforeState.annotations,
        beforeSelection: beforeState.selection,
        afterSelection: res.selection,
        steps: envelopes.map((e) => e.step),
        label: `ot_rebase (v=${res.collab.version})`,
        source: "remote_ot",
      });
    }
  }

  private refreshLayout(mapping: Mapping): void {
    this.layout = layoutDocument(this.state.doc, this.layout, mapping, this.measurer);
    this.placements = computePageViewPlacements(this.layout, this.viewPrefs);
  }

  private pushTrace(
    source: TransactionTraceEntry["source"],
    label: string,
    steps: readonly Step[],
    mapping: Mapping,
  ): void {
    const stepsSummary = steps.map(formatStepSummary);
    const mapRanges = mapping.maps.flatMap((m) =>
      m.ranges.map(([f, o, n]) => `[${f}, -${o}, +${n}]`),
    );
    this.traces.unshift({
      seq: this.traceSeq++,
      source,
      label,
      stepsSummary,
      mapRanges,
      reusedPages: this.layout.diagnostics.reusedPagesCount,
      reflowedPages: this.layout.diagnostics.reflowedPagesCount,
    });
    if (this.traces.length > 30) this.traces.length = 30;
  }
}
