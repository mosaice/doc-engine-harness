import {
  type DebugOverlayOptions,
  heatmapCellTestId,
  overlayToggleTestId,
  type PageReuseStatus,
  type PipelineTraceSnapshot,
  TEST_IDS,
  type TimeTravelController,
} from "../../host/index.ts";
import { formatCopy, type Locale, UI_COPY } from "../i18n.ts";
import { friendlyStepDescription, friendlyStepKind } from "../step-copy.ts";
import { tipAttrs } from "./a11y.ts";
import { preventBlur } from "./prevent-blur.ts";

interface OverlayDescriptor {
  readonly key: keyof DebugOverlayOptions;
  readonly labelKey:
    | "overlayReuseLabel"
    | "overlayLineBoxesLabel"
    | "overlayFloatObstaclesLabel"
    | "overlayDynamicAtomsLabel"
    | "overlaySubflowRegionsLabel";
  readonly tipKey:
    | "overlayReuseTip"
    | "overlayLineBoxesTip"
    | "overlayFloatObstaclesTip"
    | "overlayDynamicAtomsTip"
    | "overlaySubflowRegionsTip";
}

const OVERLAY_DESCRIPTORS: readonly OverlayDescriptor[] = [
  {
    key: "showPageReuseBadges",
    labelKey: "overlayReuseLabel",
    tipKey: "overlayReuseTip",
  },
  {
    key: "showLineBoxes",
    labelKey: "overlayLineBoxesLabel",
    tipKey: "overlayLineBoxesTip",
  },
  {
    key: "showFloatObstacles",
    labelKey: "overlayFloatObstaclesLabel",
    tipKey: "overlayFloatObstaclesTip",
  },
  {
    key: "showDynamicAtoms",
    labelKey: "overlayDynamicAtomsLabel",
    tipKey: "overlayDynamicAtomsTip",
  },
  {
    key: "showSubflowRegions",
    labelKey: "overlaySubflowRegionsLabel",
    tipKey: "overlaySubflowRegionsTip",
  },
];

const HEATMAP_CELL_CLASSES: Readonly<Record<PageReuseStatus, string>> = {
  untouched_prefix: "bg-slate-300 text-slate-700 border-slate-400/50",
  reflowed: "bg-amber-400 text-amber-950 border-amber-500",
  early_exit_boundary:
    "bg-emerald-500 text-white border-emerald-600 ring-2 ring-emerald-400 ring-offset-1 font-bold",
  reused_suffix: "bg-emerald-400/85 text-emerald-950 border-emerald-500/70",
};

const HEATMAP_STATUS_KEYS: Readonly<
  Record<
    PageReuseStatus,
    "statusUntouchedPrefix" | "statusReflowed" | "statusEarlyExit" | "statusReusedSuffix"
  >
> = {
  untouched_prefix: "statusUntouchedPrefix",
  reflowed: "statusReflowed",
  early_exit_boundary: "statusEarlyExit",
  reused_suffix: "statusReusedSuffix",
};

const SEAL_STAGE_KEYS: Readonly<
  Record<string, "stageAdmission" | "stageMarkerSettlement" | "stageStructuralSeal" | undefined>
> = {
  admission: "stageAdmission",
  marker_settlement: "stageMarkerSettlement",
  structural_seal: "stageStructuralSeal",
};

export interface XRayDrawerProps {
  readonly locale: Locale;
  readonly overlays: DebugOverlayOptions;
  readonly onToggleOverlay: (key: keyof DebugOverlayOptions) => void;
  readonly trace: PipelineTraceSnapshot;
  readonly timeTravel: TimeTravelController;
  readonly onScrollToPage: (pageIndex: number) => void;
  readonly onTimeTravelAction: () => void;
}

export function XRayDrawer(props: XRayDrawerProps) {
  const copy = UI_COPY[props.locale].xray;
  const stepsCopy = UI_COPY[props.locale].steps;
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

  const originLabel =
    trace.origin === "local"
      ? copy.originLocal
      : trace.origin === "remote"
        ? copy.originRemote
        : trace.origin === "undo"
          ? copy.originUndo
          : trace.origin === "redo"
            ? copy.originRedo
            : trace.origin === "load"
              ? copy.originLoad
              : copy.originTimeTravel;
  const zoneLabel =
    trace.activeZone === "body"
      ? copy.zoneBody
      : trace.activeZone === "header"
        ? copy.zoneHeader
        : copy.zoneFooter;

  const prevDisabled = currentFrameIdx <= 0;
  const nextDisabled = currentFrameIdx >= maxFrameIdx;

  return (
    <aside
      data-testid={TEST_IDS.xrayPanel}
      aria-label={copy.panelAria}
      className="doc-scroll flex w-[380px] shrink-0 flex-col gap-3 overflow-y-auto border-l border-slate-200 bg-slate-50 p-3"
    >
      {/* Panel header + one-line explainer */}
      <section className="rounded-lg border border-indigo-200 bg-indigo-50/70 p-3">
        <div className="mb-1 flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-indigo-950">{copy.panelTitle}</h2>
          <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
            {copy.liveBadge}
          </span>
        </div>
        <p className="text-[11px] leading-relaxed text-indigo-900">{copy.panelSubtitle}</p>
      </section>

      {/* Header & Overlay Toggles */}
      <section className="rounded-lg border border-slate-200 bg-white p-3 shadow-2xs">
        <div className="mb-1 flex items-center justify-between">
          <h2 className="text-xs font-bold tracking-wide text-slate-800">{copy.overlaysTitle}</h2>
        </div>
        <p className="mb-2 text-[10px] text-slate-500">{copy.overlaysSubtitle}</p>
        <div className="flex flex-wrap gap-1.5">
          {OVERLAY_DESCRIPTORS.map((desc) => {
            const active = props.overlays[desc.key];
            return (
              <button
                key={desc.key}
                type="button"
                data-testid={overlayToggleTestId(desc.key)}
                aria-pressed={active}
                {...tipAttrs(copy[desc.tipKey], copy[desc.labelKey])}
                onMouseDown={preventBlur}
                onClick={() => props.onToggleOverlay(desc.key)}
                className={`cursor-pointer rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  active
                    ? "border-indigo-300 bg-indigo-600 text-white"
                    : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                }`}
              >
                {copy[desc.labelKey]}
              </button>
            );
          })}
        </div>
      </section>

      {/* PageBox === Convergence Heatmap Strip */}
      <section className="rounded-lg border border-slate-200 bg-white p-3 shadow-2xs">
        <div className="mb-1 flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold tracking-wide text-slate-800">{copy.heatmapTitle}</h3>
        </div>
        <p className="mb-1.5 text-[10px] leading-relaxed text-slate-500">{copy.heatmapSubtitle}</p>
        <div className="mb-1.5 font-mono text-[10px] font-semibold text-emerald-700">
          {formatCopy(copy.heatmapSummary, {
            reused: trace.reusedPagesCount,
            total: totalPages,
            pct: reusePct,
            ms: layoutMs,
          })}
        </div>

        <div
          data-testid={TEST_IDS.xrayHeatmapStrip}
          className="grid max-h-36 grid-cols-12 gap-1 overflow-y-auto rounded bg-slate-50 p-1.5"
        >
          {trace.pageTraces.map((pt) => {
            const statusLabel = copy[HEATMAP_STATUS_KEYS[pt.status]];
            const cellTitle = formatCopy(copy.cellTip, {
              page: pt.pageIndex + 1,
              status: statusLabel,
              lines: pt.lineCount,
              floats: pt.floatCount,
            });
            return (
              <button
                key={pt.pageIndex}
                type="button"
                data-testid={heatmapCellTestId(pt.pageIndex)}
                {...tipAttrs(cellTitle)}
                onMouseDown={preventBlur}
                onClick={() => props.onScrollToPage(pt.pageIndex)}
                className={`h-5 cursor-pointer rounded border font-mono text-[9px] transition-transform hover:scale-110 ${HEATMAP_CELL_CLASSES[pt.status]}`}
              >
                {pt.pageIndex + 1}
              </button>
            );
          })}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500">
          <span>{copy.legendPrefix}</span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-xs bg-slate-300" /> {copy.statusUntouchedPrefix}
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-xs bg-amber-400" /> {copy.statusReflowed}
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-xs bg-emerald-500 ring-1 ring-emerald-400" />{" "}
            {copy.statusEarlyExit}
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-xs bg-emerald-400/85" /> {copy.statusReusedSuffix}
          </span>
        </div>
      </section>

      {/* Hourglass Narrow Waist (L4 Arbitration -> L5 Step & StepMap) */}
      <section
        data-testid={TEST_IDS.xrayWaistInspector}
        className="rounded-lg border border-slate-200 bg-white p-3 shadow-2xs"
      >
        <h3 className="mb-1 text-xs font-bold tracking-wide text-slate-800">{copy.waistTitle}</h3>
        <p className="mb-2 text-[10px] leading-relaxed text-slate-500">{copy.waistSubtitle}</p>
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[10px] text-slate-500">L4 → L5</span>
          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
            {formatCopy(copy.txBadge, {
              seq: trace.txSeq,
              origin: originLabel,
              zone: zoneLabel,
            })}
          </span>
        </div>

        <div data-testid={TEST_IDS.xraySealSummary} className="mb-2 space-y-1">
          {trace.sealStages.map((stage) => {
            const stageKey = SEAL_STAGE_KEYS[stage.stage];
            const stageLabel = stageKey ? copy[stageKey] : stage.stage;
            return (
              <div
                key={stage.stage}
                className="flex items-center justify-between rounded bg-slate-50 px-2 py-1 text-[11px]"
              >
                <span className="font-medium text-slate-700">{stageLabel}</span>
                <span
                  className={`font-mono text-[10px] font-semibold ${
                    stage.passed ? "text-emerald-700" : "text-rose-700"
                  }`}
                >
                  {stage.passed ? copy.stagePassed : copy.stageFailed} ·{" "}
                  {formatCopy(copy.stageRepairs, { n: stage.repairsApplied })}
                </span>
              </div>
            );
          })}
        </div>

        <div className="space-y-1">
          <div className="text-[10px] font-semibold tracking-wide text-slate-500">
            {formatCopy(copy.stepsTitle, { n: trace.steps.length })}
          </div>
          {trace.steps.length === 0 ? (
            <p className="rounded bg-slate-50 px-2 py-1.5 font-mono text-[11px] text-slate-400">
              {copy.stepsEmpty}
            </p>
          ) : (
            trace.steps.map((step) => (
              <div
                key={`${trace.txSeq}-${step.stepKind}-${step.from}-${step.to}-${step.description}`}
                {...tipAttrs(`${stepsCopy.rawStepLabel} · ${step.stepKind} · ${step.description}`)}
                className="rounded border border-slate-200/80 bg-slate-50 px-2 py-1 text-[10px] text-slate-700"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-indigo-700">
                    {friendlyStepKind(props.locale, step.stepKind)}
                  </span>
                </div>
                <div className="text-[11px] text-slate-700">
                  {friendlyStepDescription(props.locale, step.description)}
                </div>
                <div className="truncate font-mono text-[10px] text-slate-400">
                  {step.description}
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Read-Only Locked L6 Step Time-Travel */}
      <section className="rounded-lg border border-slate-200 bg-white p-3 shadow-2xs">
        <div className="mb-1 flex items-center justify-between">
          <h3 className="text-xs font-bold tracking-wide text-slate-800">{copy.travelTitle}</h3>
          {isReadOnly && (
            <button
              type="button"
              data-testid={TEST_IDS.timeTravelReturnLive}
              {...tipAttrs(copy.returnLiveTip, copy.returnLiveLabel)}
              onMouseDown={preventBlur}
              onClick={() => {
                timeTravel.returnToLive();
                props.onTimeTravelAction();
              }}
              className="cursor-pointer rounded bg-amber-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-amber-700"
            >
              {copy.returnLiveLabel}
            </button>
          )}
        </div>
        <p className="mb-2 text-[10px] leading-relaxed text-slate-500">{copy.travelSubtitle}</p>

        {isReadOnly && (
          <div
            data-testid={TEST_IDS.timeTravelReadOnlyBanner}
            className="mb-2 rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] font-medium text-amber-900"
          >
            {formatCopy(copy.readOnlyBanner, {
              cur: currentFrameIdx,
              max: maxFrameIdx,
              n: bufferedPackets,
            })}
          </div>
        )}

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid={TEST_IDS.timeTravelPrev}
            aria-disabled={prevDisabled}
            {...tipAttrs(copy.prevTip, copy.prevLabel)}
            onMouseDown={preventBlur}
            onClick={() => {
              if (prevDisabled) return;
              timeTravel.stepPrev();
              props.onTimeTravelAction();
            }}
            className={`rounded border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-700 ${
              prevDisabled ? "cursor-not-allowed opacity-40" : "cursor-pointer hover:bg-slate-50"
            }`}
          >
            ◀
          </button>
          <input
            data-testid={TEST_IDS.timeTravelSlider}
            {...tipAttrs(copy.sliderTip, copy.sliderAria)}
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
            aria-disabled={nextDisabled}
            {...tipAttrs(copy.nextTip, copy.nextLabel)}
            onMouseDown={preventBlur}
            onClick={() => {
              if (nextDisabled) return;
              timeTravel.stepNext();
              props.onTimeTravelAction();
            }}
            className={`rounded border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-700 ${
              nextDisabled ? "cursor-not-allowed opacity-40" : "cursor-pointer hover:bg-slate-50"
            }`}
          >
            ▶
          </button>
        </div>

        <div
          data-testid={TEST_IDS.timeTravelReadout}
          className="mt-1.5 font-mono text-[11px] text-slate-600"
        >
          {formatCopy(isReadOnly ? copy.readoutReadonly : copy.readoutLive, {
            cur: currentFrameIdx,
            max: maxFrameIdx,
          })}
        </div>
      </section>
    </aside>
  );
}
