import type {
  MountedDocumentEditor,
  PageReuseStatus,
  PageTraceEntry,
  PipelineTraceSnapshot,
  TimeTravelController,
  TimeTravelFrameInfo,
} from "../host/index.ts";
import type { EngineStateSnapshot } from "../src/l4-arbitration/index.ts";
import {
  createTimeTravelLog,
  type HistoryState,
  recordTimeTravelTransaction,
  scrubToFrame,
  type TransactionTimeTravelLog,
} from "../src/l6-history/index.ts";
import type { CollabClientState } from "../src/l7-collab/index.ts";

interface LiveBackup {
  readonly state: EngineStateSnapshot;
  readonly history: HistoryState;
  readonly collab: CollabClientState;
  readonly hasReceivedRemoteEdits: boolean;
}

/**
 * Fallback local Time-Travel controller used ONLY when `editor.getTimeTravel().getFrames()`
 * is empty (e.g. Round 1 host stub before Track 5A merges). When the host provides real frames,
 * callers use `editor.getTimeTravel()` directly.
 */
export class LocalTimeTravelFallback implements TimeTravelController {
  private readonly editor: MountedDocumentEditor;
  private readonly onChanged: () => void;
  private log: TransactionTimeTravelLog;
  private currentIndex = 0;
  private backup: LiveBackup | null = null;
  private readonly unsubTx: () => void;

  public constructor(editor: MountedDocumentEditor, onChanged: () => void) {
    this.editor = editor;
    this.onChanged = onChanged;
    const st = editor.getEngine().getState();
    this.log = createTimeTravelLog({ doc: st.doc, annotations: st.annotations }, st.selection);
    this.unsubTx = editor.getEngine().subscribeTransactions((ev) => {
      if (this.isScrubbingReadOnly()) return;
      if (this.editor.getTimeTravel().getFrames().length > 0) return;
      this.log = recordTimeTravelTransaction(this.log, {
        beforeState: { doc: ev.beforeDoc, annotations: ev.beforeAnnotations },
        beforeSelection: ev.beforeSelection,
        afterSelection: ev.afterSelection,
        steps: ev.steps,
        label: ev.label,
        source: ev.source,
      });
      this.currentIndex = this.log.frames.length;
      this.onChanged();
    });
  }

  public resetFromEditor(): void {
    const st = this.editor.getEngine().getState();
    this.log = createTimeTravelLog({ doc: st.doc, annotations: st.annotations }, st.selection);
    this.currentIndex = 0;
    this.backup = null;
    this.onChanged();
  }

  public getFrames(): readonly TimeTravelFrameInfo[] {
    const initial: TimeTravelFrameInfo = {
      index: 0,
      txSeq: 0,
      label: "Initial Document",
      origin: "initial",
      stepCount: 0,
      timestampMs: 0,
    };
    const rest: TimeTravelFrameInfo[] = this.log.frames.map((frame, idx) => ({
      index: idx + 1,
      txSeq: frame.frameIndex,
      label: frame.label,
      origin:
        frame.source === "remote_ot"
          ? "remote"
          : frame.source === "undo"
            ? "undo"
            : frame.source === "redo"
              ? "redo"
              : "local",
      stepCount: frame.forwardSteps.length,
      timestampMs: 0,
    }));
    return [initial, ...rest];
  }

  public getCurrentFrameIndex(): number {
    return this.currentIndex;
  }

  public isScrubbingReadOnly(): boolean {
    return this.currentIndex < this.log.frames.length;
  }

  public getBufferedRemotePacketCount(): number {
    return 0;
  }

  public scrubTo(index: number): void {
    const maxIdx = this.log.frames.length;
    const clamped = Math.max(0, Math.min(maxIdx, Math.floor(index)));
    const engine = this.editor.getEngine();

    if (clamped < maxIdx && this.backup === null) {
      this.backup = {
        state: engine.getState(),
        history: engine.getHistory(),
        collab: engine.getCollabState(),
        hasReceivedRemoteEdits: engine.getHasReceivedRemoteEdits(),
      };
    }

    this.currentIndex = clamped;
    if (clamped >= maxIdx && this.backup !== null) {
      const saved = this.backup;
      this.backup = null;
      engine.restoreFullSnapshot(saved);
      this.editor.getSubflowManager().setHostDocument(saved.state.doc);
      this.editor.render();
      this.onChanged();
      return;
    }

    const scrubbed = scrubToFrame(this.log, clamped);
    engine.loadDocumentState(scrubbed.snapshot.doc, scrubbed.snapshot.annotations, 0);
    this.editor.getSubflowManager().setHostDocument(scrubbed.snapshot.doc);
    this.editor.render();
    this.onChanged();
  }

  public stepPrev(): void {
    this.scrubTo(this.currentIndex - 1);
  }

  public stepNext(): void {
    this.scrubTo(this.currentIndex + 1);
  }

  public returnToLive(): void {
    this.scrubTo(this.log.frames.length);
  }

  public dispose(): void {
    this.unsubTx();
  }
}

export function resolveActiveTimeTravel(
  editor: MountedDocumentEditor,
  fallback: LocalTimeTravelFallback,
): TimeTravelController {
  const hostTt = editor.getTimeTravel();
  return hostTt.getFrames().length > 0 ? hostTt : fallback;
}

/**
 * Resolves the latest `PipelineTraceSnapshot`, preferring `editor.getPipelineTrace()`
 * from the host when populated and deriving a live fallback from `engine.getLayout()` +
 * `engine.getTraces()` otherwise.
 */
export function resolveLatestPipelineTrace(editor: MountedDocumentEditor): PipelineTraceSnapshot {
  const hostTraces = editor.getPipelineTrace();
  if (hostTraces.length > 0) {
    return hostTraces[0]!;
  }

  const engine = editor.getEngine();
  const layout = engine.getLayout();
  const engineTraces = engine.getTraces();
  const latest = engineTraces[engineTraces.length - 1];
  const reflowedCount = layout.diagnostics.reflowedPagesCount;
  const reusedCount = layout.diagnostics.reusedPagesCount;

  const pageTraces: PageTraceEntry[] = layout.pages.map((page, idx) => {
    const delta = layout.pageTokenDeltas[idx] ?? 0;
    const isReusedSuffix = reusedCount > 0 && (delta !== 0 || idx >= reflowedCount);
    let status: PageReuseStatus;
    let earlyExitMatched = false;

    if (!isReusedSuffix) {
      status = "reflowed";
    } else if (idx === reflowedCount) {
      earlyExitMatched = true;
      status = "early_exit_boundary";
    } else {
      status = "reused_suffix";
    }

    const firstLine = page.lines[0];
    const lastLine = page.lines[page.lines.length - 1];
    return {
      pageIndex: idx,
      status,
      lineCount: page.lines.length,
      floatCount: page.floats.length,
      tokenRange: {
        start: firstLine?.posFrom ?? 0,
        end: lastLine?.posTo ?? 0,
      },
      earlyExitMatched,
    };
  });

  const steps = (latest?.stepsSummary ?? []).map((desc, idx) => ({
    stepKind: desc.split("(")[0]?.trim() || "step",
    from: 0,
    to: 0,
    mapRanges: latest?.mapRanges[idx] ? 1 : 0,
    description: desc,
  }));

  return {
    txSeq: latest?.seq ?? 0,
    timestampMs: 0,
    origin:
      latest?.source === "remote_ot"
        ? "remote"
        : latest?.source === "undo"
          ? "undo"
          : latest?.source === "redo"
            ? "redo"
            : "local",
    ...(latest ? { commandId: latest.label } : {}),
    activeZone: editor.getActiveZone(),
    admitted: true,
    sealStages: [
      { stage: "1. Marker Settlement", passed: true, repairsApplied: 0 },
      { stage: "2. Bounded Structural Repair", passed: true, repairsApplied: 0 },
      { stage: "3. Section Attr Promotion", passed: true, repairsApplied: 0 },
    ],
    steps,
    pageTraces,
    reusedPagesCount: layout.diagnostics.reusedPagesCount,
    reflowedPagesCount: layout.diagnostics.reflowedPagesCount,
  };
}
