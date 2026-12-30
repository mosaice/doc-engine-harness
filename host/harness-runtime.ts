import { type DocumentNode, extractDocumentPlainTextFlat } from "../src/l0-model/index.ts";
import type {
  DocumentEngineCoordinator,
  EngineFullSnapshot,
  EngineTransactionEvent,
  HeaderFooterSubflowSessionManager,
  TraceStepSummary,
} from "../src/l1-input/index.ts";
import {
  createTimeTravelLog,
  patchTimeTravelGovernanceFlags,
  recordTimeTravelTransaction,
  scrubToFrame as scrubTimeTravelTo,
  type TransactionTimeTravelLog,
} from "../src/l6-history/time-travel.ts";
import type { LayoutSnapshot } from "../src/l8-layout/index.ts";
import type { CaretImeCoordinator } from "./caret-ime-coordinator.ts";
import type {
  DebugOverlayOptions,
  DocEngineHarnessGlobal,
  MountedCanvasDiagnostic,
  PipelineTraceSnapshot,
  TimeTravelController,
  TimeTravelFrameInfo,
} from "./harness-contracts.ts";
import type { SelectionAnchorHead } from "./pointer-selection-controller.ts";
import { buildPipelineTraceSnapshot } from "./stage-geometry.ts";
import type { SurfaceZone } from "./types.ts";
import type { ViewportPool } from "./viewport-pool.ts";

const MAX_TRACE_ENTRIES = 40;

export class PipelineTraceRecorder {
  private readonly history: PipelineTraceSnapshot[] = [];
  private txSeq = 0;
  private lastLayout: LayoutSnapshot | null;
  private lastDurationMs = 0;

  public constructor(initialLayout: LayoutSnapshot) {
    this.lastLayout = initialLayout;
  }

  public getHistory(): readonly PipelineTraceSnapshot[] {
    return this.history;
  }

  public getLatest(): PipelineTraceSnapshot | undefined {
    return this.history[0];
  }

  public getNextTxSeq(): number {
    return this.txSeq + 1;
  }

  public setLastDurationMs(ms: number): void {
    this.lastDurationMs = ms;
  }

  public record(
    origin: PipelineTraceSnapshot["origin"],
    activeZone: SurfaceZone,
    nextLayout: LayoutSnapshot,
    opts: {
      readonly commandId?: string;
      readonly admitted?: boolean;
      readonly denialCode?: string;
      readonly stepSummaries?: readonly TraceStepSummary[];
      readonly layoutDurationMs?: number;
      readonly prevLayout?: LayoutSnapshot | null;
    } = {},
  ): void {
    this.txSeq += 1;
    const entry = buildPipelineTraceSnapshot({
      txSeq: this.txSeq,
      origin,
      activeZone,
      prevLayout: opts.prevLayout !== undefined ? opts.prevLayout : this.lastLayout,
      nextLayout,
      layoutDurationMs: opts.layoutDurationMs ?? this.lastDurationMs,
      ...(opts.commandId !== undefined ? { commandId: opts.commandId } : {}),
      ...(opts.admitted !== undefined ? { admitted: opts.admitted } : {}),
      ...(opts.denialCode !== undefined ? { denialCode: opts.denialCode } : {}),
      ...(opts.stepSummaries !== undefined ? { stepSummaries: opts.stepSummaries } : {}),
    });
    this.history.unshift(entry);
    if (this.history.length > MAX_TRACE_ENTRIES) this.history.length = MAX_TRACE_ENTRIES;
    this.lastLayout = nextLayout;
  }
}

const TIME_TRAVEL_ORIGIN_MAP: Readonly<Record<string, TimeTravelFrameInfo["origin"]>> = {
  init: "initial",
  command: "local",
  paste: "local",
  undo: "undo",
  redo: "redo",
  remote_ot: "remote",
  custom: "local",
};

/**
 * Manages non-destructive read-only time-travel scrubbing, remote sync packet buffering
 * while scrubbed, and live snapshot restoration for `mountEditor`.
 */
export class HostTimeTravelSession {
  private readonly engine: DocumentEngineCoordinator;
  private readonly subflowManager: HeaderFooterSubflowSessionManager;
  private readonly onScrubbed: (commandId: string) => void;
  private readonly onNotify: () => void;
  private log: TransactionTimeTravelLog;
  private liveSnapshot: EngineFullSnapshot;
  private scrubbing = false;
  private suppressRecording = false;
  private readonly frameTimestamps: number[] = [Date.now()];
  private readonly frameTxSeqs: number[] = [0];
  private readonly bufferedRemotePackets: Array<() => void> = [];
  public readonly controller: TimeTravelController;

  public constructor(deps: {
    readonly engine: DocumentEngineCoordinator;
    readonly subflowManager: HeaderFooterSubflowSessionManager;
    readonly onScrubbed: (commandId: string) => void;
    readonly onNotify: () => void;
  }) {
    this.engine = deps.engine;
    this.subflowManager = deps.subflowManager;
    this.onScrubbed = deps.onScrubbed;
    this.onNotify = deps.onNotify;

    const initState = this.engine.getState();
    this.log = createTimeTravelLog(
      { doc: initState.doc, annotations: initState.annotations },
      initState.selection,
      "Initial Document",
    );
    this.liveSnapshot = this.engine.captureFullSnapshot();

    this.controller = {
      getFrames: (): readonly TimeTravelFrameInfo[] => [
        {
          index: 0,
          txSeq: this.frameTxSeqs[0] ?? 0,
          label: this.log.baseline.label,
          origin: "initial",
          stepCount: 0,
          timestampMs: this.frameTimestamps[0] ?? 0,
        },
        ...this.log.frames.map((f) => ({
          index: f.frameIndex,
          txSeq: this.frameTxSeqs[f.frameIndex] ?? f.frameIndex,
          label: f.label,
          origin: TIME_TRAVEL_ORIGIN_MAP[f.source] ?? "local",
          stepCount: f.forwardSteps.length,
          timestampMs: this.frameTimestamps[f.frameIndex] ?? 0,
        })),
      ],
      getCurrentFrameIndex: () => this.log.cursorIndex,
      isScrubbingReadOnly: () => this.scrubbing,
      getBufferedRemotePacketCount: () => this.bufferedRemotePackets.length,
      scrubTo: (index) => this.scrubToFrame(index),
      stepPrev: () => this.scrubToFrame(this.log.cursorIndex - 1),
      stepNext: () => this.scrubToFrame(this.log.cursorIndex + 1),
      returnToLive: () => this.returnToLive(),
    };
  }

  public isScrubbing(): boolean {
    return this.scrubbing;
  }

  public recordEngineTransaction(event: EngineTransactionEvent, nextTxSeq: number): void {
    if (this.suppressRecording || this.scrubbing) return;
    this.log = recordTimeTravelTransaction(this.log, {
      beforeState: { doc: event.beforeDoc, annotations: event.beforeAnnotations },
      beforeSelection: event.beforeSelection,
      afterSelection: event.afterSelection,
      steps: event.steps,
      label: event.label,
      source: event.source,
    });
    this.frameTimestamps.push(Date.now());
    this.frameTxSeqs.push(nextTxSeq);
    this.liveSnapshot = this.engine.captureFullSnapshot();
  }

  public enqueueRemotePacket(applyFn: () => void, onApplied: () => void): void {
    if (this.scrubbing) {
      this.bufferedRemotePackets.push(applyFn);
      this.onNotify();
      return;
    }
    applyFn();
    onApplied();
  }

  public resetForLoadedDocument(nextTxSeq: number): void {
    this.scrubbing = false;
    this.bufferedRemotePackets.length = 0;
    const nextState = this.engine.getState();
    this.log = createTimeTravelLog(
      { doc: nextState.doc, annotations: nextState.annotations },
      nextState.selection,
      "Loaded Document",
    );
    this.frameTimestamps.splice(0, this.frameTimestamps.length, Date.now());
    this.frameTxSeqs.splice(0, this.frameTxSeqs.length, nextTxSeq);
    this.liveSnapshot = this.engine.captureFullSnapshot();
  }

  public applyGovernanceFlags(
    flags: { readonly readOnly?: boolean; readonly trackRevisions?: boolean },
    nextDoc: DocumentNode,
    nextRevision: number,
  ): DocumentNode {
    this.log = patchTimeTravelGovernanceFlags(this.log, flags, this.scrubbing, nextDoc);
    if (!this.scrubbing) {
      this.liveSnapshot = this.engine.captureFullSnapshot();
      return nextDoc;
    }
    this.liveSnapshot = {
      ...this.liveSnapshot,
      state: {
        ...this.liveSnapshot.state,
        revision: nextRevision,
        doc: {
          ...this.liveSnapshot.state.doc,
          attrs: {
            ...this.liveSnapshot.state.doc.attrs,
            ...(flags.readOnly !== undefined ? { readOnly: flags.readOnly } : {}),
            ...(flags.trackRevisions !== undefined ? { trackRevisions: flags.trackRevisions } : {}),
          },
        },
      },
    };
    return this.liveSnapshot.state.doc;
  }

  private scrubToFrame(index: number): void {
    const maxIdx = this.log.frames.length;
    const clamped = Math.max(0, Math.min(maxIdx, Math.floor(index)));
    if (clamped >= maxIdx && this.scrubbing) {
      this.returnToLive();
      return;
    }
    if (!this.scrubbing && clamped < maxIdx) {
      this.liveSnapshot = this.engine.captureFullSnapshot();
      this.scrubbing = true;
    }
    const res = scrubTimeTravelTo(this.log, clamped);
    this.log = res.log;
    this.suppressRecording = true;
    try {
      this.engine.restoreFullSnapshot({
        ...this.liveSnapshot,
        state: {
          revision: this.liveSnapshot.state.revision,
          doc: res.snapshot.doc,
          annotations: res.snapshot.annotations,
          selection: res.snapshot.selection,
        },
      });
      this.subflowManager.setHostDocument(res.snapshot.doc);
    } finally {
      this.suppressRecording = false;
    }
    this.onScrubbed(`scrub_to_${clamped}`);
  }

  private returnToLive(): void {
    if (!this.scrubbing) return;
    this.log = scrubTimeTravelTo(this.log, this.log.frames.length).log;
    this.scrubbing = false;
    this.suppressRecording = true;
    try {
      this.engine.restoreFullSnapshot(this.liveSnapshot);
      this.subflowManager.setHostDocument(this.liveSnapshot.state.doc);
    } finally {
      this.suppressRecording = false;
    }
    for (const applyFn of this.bufferedRemotePackets.splice(0)) applyFn();
    this.onScrubbed("return_to_live");
  }
}

export function createDocEngineHarnessGlobal(deps: {
  readonly engine: DocumentEngineCoordinator;
  readonly subflowManager: HeaderFooterSubflowSessionManager;
  readonly viewportPool: ViewportPool;
  readonly caretIme: CaretImeCoordinator;
  readonly timeTravel: TimeTravelController;
  readonly traceHistory: readonly PipelineTraceSnapshot[];
  readonly getIsIdle: () => boolean;
  readonly getRenderSeq: () => number;
  readonly getActiveZone: () => SurfaceZone;
  readonly getZoneSelection: (zone: SurfaceZone) => SelectionAnchorHead;
  readonly getDebugOverlays: () => DebugOverlayOptions;
  readonly getMountedCanvasDiagnostics: () => readonly MountedCanvasDiagnostic[];
  readonly getActiveMode?: () => "editor" | "architecture_lab";
  readonly setActiveMode?: (mode: "editor" | "architecture_lab") => void;
  readonly getCollabStatus?: () => {
    readonly mode: string;
    readonly clientId: string;
    readonly leaderId: string | null;
    readonly isLeader: boolean;
    readonly term: number;
    readonly version: number;
  };
}): DocEngineHarnessGlobal {
  return {
    isIdle: deps.getIsIdle,
    getRenderSeq: deps.getRenderSeq,
    getActiveMode: () => deps.getActiveMode?.() ?? "editor",
    ...(deps.setActiveMode ? { setActiveMode: deps.setActiveMode } : {}),
    getActiveZone: deps.getActiveZone,
    getSelectionSummary: () => {
      const zone = deps.getActiveZone();
      const sel = deps.getZoneSelection(zone);
      return {
        kind: zone !== "body" ? "text" : deps.engine.getState().selection.kind,
        anchor: sel.anchor,
        head: sel.head,
        zone,
      };
    },
    getDocumentText: (zone?: string) => {
      if (zone && zone !== "body") {
        const active = deps.subflowManager.getActiveSession();
        if (active && active.kind === zone) return extractDocumentPlainTextFlat(active.state.doc);
        if (zone === "header" || zone === "footer") {
          const slotKey = zone === "header" ? "header:default" : "footer:default";
          for (const sec of deps.subflowManager.getCatalog().sections) {
            const slotDoc = sec?.slots?.[slotKey];
            if (slotDoc) return extractDocumentPlainTextFlat(slotDoc);
          }
        }
        return "";
      }
      return extractDocumentPlainTextFlat(deps.engine.getState().doc);
    },
    getPageCount: () => deps.engine.getLayout().pages.length,
    getCaretScreenRect: (zone, pos) => {
      const targetZone: SurfaceZone = zone === "header" || zone === "footer" ? zone : "body";
      const { stackRect, scale } = deps.viewportPool.getStackRectAndScale(
        deps.engine.getPlacements(),
      );
      return deps.caretIme.computeCaretScreenRect(targetZone, pos, stackRect, scale);
    },
    getDebugOverlays: () => ({ ...deps.getDebugOverlays() }),
    getTimeTravelInfo: () => ({
      frameCount: deps.timeTravel.getFrames().length,
      currentFrameIndex: deps.timeTravel.getCurrentFrameIndex(),
      isScrubbingReadOnly: deps.timeTravel.isScrubbingReadOnly(),
      bufferedRemotePacketCount: deps.timeTravel.getBufferedRemotePacketCount(),
    }),
    getTableCellCaretProbe: () => {
      const { stackRect, scale } = deps.viewportPool.getStackRectAndScale(
        deps.engine.getPlacements(),
      );
      return deps.caretIme.findTableCellCaretProbe(stackRect, scale);
    },
    getHeaderFooterBandScreenRect: (pageIndex, slot) =>
      deps.viewportPool.getHeaderFooterBandScreenRect(
        deps.engine.getPlacements(),
        deps.subflowManager,
        pageIndex,
        slot,
      ),
    getFloatObstacleScreenRect: (pageIndex, floatId) =>
      deps.viewportPool.getFloatObstacleScreenRect(
        deps.engine.getPlacements(),
        deps.engine.getLayout(),
        pageIndex,
        floatId,
      ),
    getMountedCanvasDiagnostics: deps.getMountedCanvasDiagnostics,
    getVisibleLayoutSlice: () =>
      deps.viewportPool.getVisibleLayoutSlice(
        deps.engine.getPlacements(),
        deps.engine.getLayout(),
        deps.subflowManager,
        deps.traceHistory[0],
      ),
    getRecentTransactions: () => deps.traceHistory,
    getCollabStatus: () =>
      deps.getCollabStatus?.() ?? {
        mode: "standalone",
        clientId: deps.engine.getCollabState().clientId,
        leaderId: null,
        isLeader: true,
        term: 1,
        version: deps.engine.getCollabState().version,
      },
  };
}
