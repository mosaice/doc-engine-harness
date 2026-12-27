import commandsSpecJson from "../../spec/commands-and-denials.json" with { type: "json" };
import {
  type AnnotationTable,
  createDocument,
  createParagraph,
  createText,
  type DocumentNode,
} from "../l0-model/index.ts";
import {
  type CommandFocusEffect,
  commitSelectionWrite,
  FocusOwnerStatechart,
  type SelectionCandidate,
} from "../l2-selection/index.ts";
import {
  type CommandExecutionOutcome,
  type CommandId,
  type CommandParams,
  type CommandStateSnapshot,
  evaluateCommandStates,
  executeCommand,
} from "../l3-commands/index.ts";
import type { EngineStateSnapshot } from "../l4-arbitration/index.ts";
import { Mapping, type Step } from "../l5-step/index.ts";
import {
  createHistoryState,
  type HistoryState,
  performRedo,
  performUndo,
  rebaseHistoryAcrossRemote,
  recordLocalHistoryTransaction,
} from "../l6-history/index.ts";
import {
  type CollabClientState,
  createCollabClientState,
  getSendableSteps,
  receiveAuthoritativeSteps,
  recordLocalCollabSteps,
  type SendableBatch,
  type WireStepEnvelope,
} from "../l7-collab/index.ts";
import { hitTestPagePoint, type LayoutSnapshot, layoutDocument } from "../l8-layout/index.ts";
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
  private layout: LayoutSnapshot;
  private viewPrefs: ViewPreferences = { hidePageWhitespace: false, pageGap: 24 };
  private placements: PlacementStack;
  private ime: ImeCompositionState = { active: false, preeditText: "" };
  private hasReceivedRemoteEdits = false;
  private traceSeq = 1;
  private readonly traces: TransactionTraceEntry[] = [];

  public constructor(
    initialDoc?: DocumentNode,
    initialAnnotations: AnnotationTable = [],
    clientId = "client_A",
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
    this.layout = layoutDocument(doc, null, null);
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
        this.collab = {
          ...this.collab,
          unconfirmed: this.collab.unconfirmed.map((u) =>
            u.historyEntryId === prevTopId ? { ...u, historyEntryId: topEntryId } : u,
          ),
        };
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
    }
    return res;
  }

  public undo(): boolean {
    const beforeDocState = { doc: this.state.doc, annotations: this.state.annotations };
    const pop = performUndo(
      this.history,
      beforeDocState,
      this.state.selection,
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
    return true;
  }

  public redo(): boolean {
    const beforeDocState = { doc: this.state.doc, annotations: this.state.annotations };
    const pop = performRedo(this.history, beforeDocState, this.state.selection);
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
    return true;
  }

  public flushSendableCollabBatch(): SendableBatch | null {
    return getSendableSteps(this.collab);
  }

  public receiveRemoteCollabSteps(envelopes: readonly WireStepEnvelope[]): void {
    const hadPeerSteps = envelopes.some(
      (e) => e.version > this.collab.version && e.clientId !== this.collab.clientId,
    );
    const res = receiveAuthoritativeSteps(
      this.collab,
      { doc: this.state.doc, annotations: this.state.annotations },
      this.state.selection,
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
    }
  }

  private refreshLayout(mapping: Mapping): void {
    this.layout = layoutDocument(this.state.doc, this.layout, mapping);
    this.placements = computePageViewPlacements(this.layout, this.viewPrefs);
  }

  private pushTrace(
    source: TransactionTraceEntry["source"],
    label: string,
    steps: readonly Step[],
    mapping: Mapping,
  ): void {
    const stepsSummary = steps.map((s) =>
      s.kind === "replace"
        ? `Replace(${s.from}..${s.to}, slice=${s.slice.size})`
        : s.kind === "attr"
          ? `Attr(pos=${s.pos})`
          : s.kind === "mark"
            ? `Mark(${s.op} ${s.mark} ${s.from}..${s.to})`
            : `Annotation(${s.action} ${s.entry.kind}:${s.entry.id} [${s.entry.start}..${s.entry.end}])`,
    );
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
