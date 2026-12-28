import type {
  MountedDocumentEditor,
  PageReuseStatus,
  PageTraceEntry,
  PipelineTraceSnapshot,
  TimeTravelController,
} from "../host/index.ts";

/**
 * Returns the host-owned Time-Travel controller (`editor.getTimeTravel()`), which always exposes
 * at least the baseline frame and owns read-only scrub locking + buffered remote packet replay.
 */
export function resolveActiveTimeTravel(editor: MountedDocumentEditor): TimeTravelController {
  return editor.getTimeTravel();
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
