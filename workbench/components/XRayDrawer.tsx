import {
  type DebugOverlayOptions,
  heatmapCellTestId,
  overlayToggleTestId,
  type PageReuseStatus,
  type PipelineTraceSnapshot,
  TEST_IDS,
  type TimeTravelController,
} from "../../host/index.ts";
import { preventBlur } from "./prevent-blur.ts";

interface OverlayDescriptor {
  readonly key: keyof DebugOverlayOptions;
  readonly label: string;
}

const OVERLAY_DESCRIPTORS: readonly OverlayDescriptor[] = [
  { key: "showPageReuseBadges", label: "Page === Reuse" },
  { key: "showLineBoxes", label: "Line Boxes" },
  { key: "showFloatObstacles", label: "Float Obstacles" },
  { key: "showDynamicAtoms", label: "Dynamic Atoms" },
  { key: "showSubflowRegions", label: "Subflow Bands" },
];

const HEATMAP_CELL_CLASSES: Readonly<Record<PageReuseStatus, string>> = {
  untouched_prefix: "bg-slate-300 text-slate-700 border-slate-400/50",
  reflowed: "bg-amber-400 text-amber-950 border-amber-500",
  early_exit_boundary:
    "bg-emerald-500 text-white border-emerald-600 ring-2 ring-emerald-400 ring-offset-1 font-bold",
  reused_suffix: "bg-emerald-400/85 text-emerald-950 border-emerald-500/70",
};

const HEATMAP_STATUS_LABELS: Readonly<Record<PageReuseStatus, string>> = {
  untouched_prefix: "Untouched Prefix",
  reflowed: "Reflowed",
  early_exit_boundary: "Early-Exit Boundary (prev === next)",
  reused_suffix: "Reused Suffix (===)",
};

export interface XRayDrawerProps {
  readonly overlays: DebugOverlayOptions;
  readonly onToggleOverlay: (key: keyof DebugOverlayOptions) => void;
  readonly trace: PipelineTraceSnapshot;
  readonly timeTravel: TimeTravelController;
  readonly onScrollToPage: (pageIndex: number) => void;
  readonly onTimeTravelAction: () => void;
}

export function XRayDrawer(props: XRayDrawerProps) {
  const { trace, timeTravel } = props;
  const totalPages = trace.pageTraces.length;
  const reusePct =
    totalPages > 0 ? ((trace.reusedPagesCount / totalPages) * 100).toFixed(1) : "0.0";
  const layoutMs =
    trace.layoutDurationMs !== undefined ? `${trace.layoutDurationMs.toFixed(2)}ms` : "—";

  const frames = timeTravel.getFrames();
  const maxFrameIdx = Math.max(0, frames.length - 1);
  const currentFrameIdx = Math.min(timeTravel.getCurrentFrameIndex(), maxFrameIdx);
  const isReadOnly = timeTravel.isScrubbingReadOnly();
  const bufferedPackets = timeTravel.getBufferedRemotePacketCount();

  return (
    <aside
      data-testid={TEST_IDS.xrayPanel}
      className="doc-scroll flex w-[360px] shrink-0 flex-col gap-3 overflow-y-auto border-l border-slate-200 bg-slate-50 p-3"
    >
      {/* Header & Overlay Toggles */}
      <section className="rounded-lg border border-slate-200 bg-white p-3 shadow-2xs">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-xs font-bold tracking-wide text-slate-800 uppercase">
            L8/L9 Visual Overlays
          </h2>
          <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-700">
            Live X-Ray
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {OVERLAY_DESCRIPTORS.map((desc) => {
            const active = props.overlays[desc.key];
            return (
              <button
                key={desc.key}
                type="button"
                data-testid={overlayToggleTestId(desc.key)}
                aria-pressed={active}
                onMouseDown={preventBlur}
                onClick={() => props.onToggleOverlay(desc.key)}
                className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                  active
                    ? "border-indigo-300 bg-indigo-600 text-white"
                    : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                }`}
              >
                {desc.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* PageBox === Convergence Heatmap Strip */}
      <section className="rounded-lg border border-slate-200 bg-white p-3 shadow-2xs">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold tracking-wide text-slate-800 uppercase">
            PageBox === Convergence
          </h3>
          <span className="font-mono text-[10px] font-semibold text-emerald-700">
            Reused: {trace.reusedPagesCount} / {totalPages} ({reusePct}%) · Layout: {layoutMs}
          </span>
        </div>

        <div
          data-testid={TEST_IDS.xrayHeatmapStrip}
          className="grid max-h-36 grid-cols-12 gap-1 overflow-y-auto rounded bg-slate-50 p-1.5"
        >
          {trace.pageTraces.map((pt) => (
            <button
              key={pt.pageIndex}
              type="button"
              data-testid={heatmapCellTestId(pt.pageIndex)}
              onMouseDown={preventBlur}
              onClick={() => props.onScrollToPage(pt.pageIndex)}
              title={`Page ${pt.pageIndex + 1}: ${HEATMAP_STATUS_LABELS[pt.status]} · ${pt.lineCount} lines · ${pt.floatCount} floats`}
              className={`h-5 rounded border text-[9px] font-mono transition-transform hover:scale-110 cursor-pointer ${HEATMAP_CELL_CLASSES[pt.status]}`}
            >
              {pt.pageIndex + 1}
            </button>
          ))}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500">
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-xs bg-slate-300" /> Prefix
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-xs bg-amber-400" /> Reflowed
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-xs bg-emerald-500 ring-1 ring-emerald-400" />{" "}
            Early-Exit
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-xs bg-emerald-400/85" /> Reused ===
          </span>
        </div>
      </section>

      {/* Hourglass Narrow Waist (L4 Arbitration -> L5 Step & StepMap) */}
      <section
        data-testid={TEST_IDS.xrayWaistInspector}
        className="rounded-lg border border-slate-200 bg-white p-3 shadow-2xs"
      >
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-bold tracking-wide text-slate-800 uppercase">
            L4 → L5 Narrow Waist
          </h3>
          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
            tx #{trace.txSeq} · {trace.origin} · {trace.activeZone}
          </span>
        </div>

        <div data-testid={TEST_IDS.xraySealSummary} className="mb-2 space-y-1">
          {trace.sealStages.map((stage) => (
            <div
              key={stage.stage}
              className="flex items-center justify-between rounded bg-slate-50 px-2 py-1 text-[11px]"
            >
              <span className="font-medium text-slate-700">{stage.stage}</span>
              <span
                className={`font-mono text-[10px] font-semibold ${
                  stage.passed ? "text-emerald-700" : "text-rose-700"
                }`}
              >
                {stage.passed ? "PASS" : "FAIL"} ({stage.repairsApplied} repairs)
              </span>
            </div>
          ))}
        </div>

        <div className="space-y-1">
          <div className="text-[10px] font-semibold tracking-wide text-slate-500 uppercase">
            L5 Atomic Steps ({trace.steps.length})
          </div>
          {trace.steps.length === 0 ? (
            <p className="rounded bg-slate-50 px-2 py-1.5 font-mono text-[11px] text-slate-400">
              Type or format to inspect L5 Step &amp; StepMap deltas.
            </p>
          ) : (
            trace.steps.map((step) => (
              <div
                key={`${trace.txSeq}-${step.stepKind}-${step.from}-${step.to}-${step.description}`}
                className="rounded border border-slate-200/80 bg-slate-50 px-2 py-1 font-mono text-[10px] text-slate-700"
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-indigo-700">{step.stepKind}</span>
                  <span className="text-slate-500">
                    [{step.from}..{step.to}]
                    {step.sliceSize !== undefined ? ` · slice:${step.sliceSize}` : ""}
                  </span>
                </div>
                <div className="truncate text-slate-600" title={step.description}>
                  {step.description}
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Read-Only Locked L6 Step Time-Travel */}
      <section className="rounded-lg border border-slate-200 bg-white p-3 shadow-2xs">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-bold tracking-wide text-slate-800 uppercase">
            L6 Step Time-Travel
          </h3>
          {isReadOnly && (
            <button
              type="button"
              data-testid={TEST_IDS.timeTravelReturnLive}
              onMouseDown={preventBlur}
              onClick={() => {
                timeTravel.returnToLive();
                props.onTimeTravelAction();
              }}
              className="rounded bg-amber-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-amber-700 cursor-pointer"
            >
              Return to Live
            </button>
          )}
        </div>

        {isReadOnly && (
          <div
            data-testid={TEST_IDS.timeTravelReadOnlyBanner}
            className="mb-2 rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] font-medium text-amber-900"
          >
            Historical Frame {currentFrameIdx} / {maxFrameIdx} (Read-Only Preview ·{" "}
            {bufferedPackets} remote packets buffered)
          </div>
        )}

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid={TEST_IDS.timeTravelPrev}
            disabled={currentFrameIdx <= 0}
            onMouseDown={preventBlur}
            onClick={() => {
              timeTravel.stepPrev();
              props.onTimeTravelAction();
            }}
            className="rounded border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
          >
            ◀
          </button>
          <input
            data-testid={TEST_IDS.timeTravelSlider}
            type="range"
            min={0}
            max={maxFrameIdx}
            value={currentFrameIdx}
            onChange={(e) => {
              timeTravel.scrubTo(Number(e.target.value));
              props.onTimeTravelAction();
            }}
            className="flex-1 accent-indigo-600"
          />
          <button
            type="button"
            data-testid={TEST_IDS.timeTravelNext}
            disabled={currentFrameIdx >= maxFrameIdx}
            onMouseDown={preventBlur}
            onClick={() => {
              timeTravel.stepNext();
              props.onTimeTravelAction();
            }}
            className="rounded border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
          >
            ▶
          </button>
        </div>

        <div
          data-testid={TEST_IDS.timeTravelReadout}
          className="mt-1.5 font-mono text-[11px] text-slate-600"
        >
          Frame {currentFrameIdx} / {maxFrameIdx} ({isReadOnly ? "Read-Only Preview" : "Live"})
        </div>
      </section>
    </aside>
  );
}
