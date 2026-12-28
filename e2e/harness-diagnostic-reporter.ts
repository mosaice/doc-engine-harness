import fs from "node:fs";
import path from "node:path";
import type { Reporter, TestCase, TestResult } from "@playwright/test/reporter";
import type {
  CaretScreenRect,
  MountedCanvasDiagnostic,
  PipelineTraceSnapshot,
  VisiblePageLayoutDump,
} from "../host/harness-contracts.ts";

export const MAX_REPORT_BYTES = 30 * 1024;
export const DIAGNOSTICS_ROOT_REL = "test-results/agent-diagnostics";

export interface MountedCanvasWithPixels
  extends Omit<MountedCanvasDiagnostic, "lineBoxInkRatio" | "marginBgRatio"> {
  readonly lineBoxInkRatio?: number | null;
  readonly marginBgRatio?: number | null;
}

export interface CoordinateProbeRecord {
  readonly expectedCaretRect: CaretScreenRect | null;
  readonly clickedPoint: { readonly x: number; readonly y: number } | null;
  readonly actualSelectionAfterClick: {
    readonly kind: string;
    readonly anchor: number;
    readonly head: number;
    readonly zone: string;
  } | null;
  readonly documentTextSnippet: string;
}

export interface ViewportAndModeDiagnostic {
  readonly url: string;
  readonly activeElementTag: string;
  readonly activeMode: string;
  readonly activeZone: string;
  readonly pageCount: number;
  readonly renderSeq: number;
}

export interface CompactStepDiagnostic {
  readonly stepKind: string;
  readonly from: number;
  readonly to: number;
  readonly description: string;
}

export interface CompactTransactionDiagnostic {
  readonly txSeq: number;
  readonly origin: string;
  readonly commandId?: string;
  readonly activeZone: string;
  readonly reusedPagesCount: number;
  readonly reflowedPagesCount: number;
  readonly steps: readonly CompactStepDiagnostic[];
}

export interface CollabStatusDiagnostic {
  readonly mode: string;
  readonly clientId: string;
  readonly leaderId: string | null;
  readonly isLeader: boolean;
  readonly term: number;
  readonly version: number;
}

export interface RawDiagnosticPayload {
  readonly testTitle: string;
  readonly file: string;
  readonly errorMessage: string;
  readonly errorStackSnippet: string;
  readonly viewportAndMode: ViewportAndModeDiagnostic;
  readonly mountedCanvases: readonly MountedCanvasWithPixels[];
  readonly coordinateProbe: CoordinateProbeRecord | null;
  readonly visibleLayoutSlice: readonly VisiblePageLayoutDump[];
  readonly recentTransactions: readonly (PipelineTraceSnapshot | CompactTransactionDiagnostic)[];
  readonly collabStatus: CollabStatusDiagnostic | null;
  readonly consoleAndPageErrors: readonly string[];
  readonly screenshots?: readonly string[];
}

export interface BoundedDiagnosticReport {
  readonly testTitle: string;
  readonly file: string;
  readonly errorMessage: string;
  readonly errorStackSnippet: string;
  readonly viewportAndMode: ViewportAndModeDiagnostic;
  readonly mountedCanvases: readonly MountedCanvasWithPixels[];
  readonly coordinateProbe: CoordinateProbeRecord | null;
  readonly visibleLayoutSlice: readonly VisiblePageLayoutDump[];
  readonly recentTransactions: readonly CompactTransactionDiagnostic[];
  readonly collabStatus: CollabStatusDiagnostic | null;
  readonly consoleAndPageErrors: readonly string[];
  readonly screenshots: readonly string[];
  readonly truncated: boolean;
}

export function sanitizeTestSlug(rawTitle: string): string {
  const cleaned = rawTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (cleaned.length === 0) return "unnamed-test";
  return cleaned.slice(0, 96);
}

function truncateStr(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  if (maxLen <= 3) return value.slice(0, maxLen);
  return `${value.slice(0, maxLen - 3)}...`;
}

function compactTransaction(
  tx: PipelineTraceSnapshot | CompactTransactionDiagnostic,
  maxSteps: number,
  maxStepDescLen: number,
): CompactTransactionDiagnostic {
  const steps: CompactStepDiagnostic[] = tx.steps.slice(0, maxSteps).map((s) => ({
    stepKind: s.stepKind,
    from: s.from,
    to: s.to,
    description: truncateStr(s.description, maxStepDescLen),
  }));
  const base: CompactTransactionDiagnostic = {
    txSeq: tx.txSeq,
    origin: tx.origin,
    activeZone: tx.activeZone,
    reusedPagesCount: tx.reusedPagesCount,
    reflowedPagesCount: tx.reflowedPagesCount,
    steps,
  };
  if (tx.commandId !== undefined) {
    return { ...base, commandId: truncateStr(tx.commandId, 64) };
  }
  return base;
}

function compactCanvas(canvas: MountedCanvasWithPixels): MountedCanvasWithPixels {
  const base: MountedCanvasWithPixels = {
    slotIndex: canvas.slotIndex,
    pageIndex: canvas.pageIndex,
    widthPx: canvas.widthPx,
    heightPx: canvas.heightPx,
    dpr: canvas.dpr,
    visible: canvas.visible,
  };
  const withInk =
    canvas.lineBoxInkRatio !== undefined
      ? { ...base, lineBoxInkRatio: canvas.lineBoxInkRatio }
      : base;
  const withSamples =
    canvas.lineBoxInkSamples !== undefined
      ? { ...withInk, lineBoxInkSamples: canvas.lineBoxInkSamples }
      : withInk;
  return canvas.marginBgRatio !== undefined
    ? { ...withSamples, marginBgRatio: canvas.marginBgRatio }
    : withSamples;
}

function compactVisiblePage(page: VisiblePageLayoutDump, maxFloats: number): VisiblePageLayoutDump {
  return {
    pageIndex: page.pageIndex,
    status: page.status,
    lineCount: page.lineCount,
    floatIds: page.floatIds.slice(0, maxFloats).map((id) => truncateStr(id, 48)),
    headerPresent: page.headerPresent,
    footerPresent: page.footerPresent,
    screenRect: {
      left: Math.round(page.screenRect.left * 100) / 100,
      top: Math.round(page.screenRect.top * 100) / 100,
      width: Math.round(page.screenRect.width * 100) / 100,
      height: Math.round(page.screenRect.height * 100) / 100,
    },
  };
}

function compactProbe(
  probe: CoordinateProbeRecord | null,
  maxSnippetLen: number,
): CoordinateProbeRecord | null {
  if (!probe) return null;
  return {
    expectedCaretRect: probe.expectedCaretRect,
    clickedPoint: probe.clickedPoint,
    actualSelectionAfterClick: probe.actualSelectionAfterClick,
    documentTextSnippet: truncateStr(probe.documentTextSnippet, maxSnippetLen),
  };
}

/**
 * On-disk serialization (pretty-printed, exactly what `writeDiagnosticBundle` writes).
 * The `<= MAX_REPORT_BYTES` bound is measured against THIS string, not a compact JSON preview.
 */
export function serializeDiagnosticReport(report: BoundedDiagnosticReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

function byteLengthOf(report: BoundedDiagnosticReport): number {
  return Buffer.byteLength(serializeDiagnosticReport(report), "utf8");
}

/**
 * Produces a strictly bounded (<= 30 KB UTF-8 JSON) self-repair diagnostic report
 * while preserving all high-signal fields (mountedCanvases, coordinateProbe,
 * visibleLayoutSlice, consoleAndPageErrors).
 */
export function buildBoundedDiagnosticReport(
  raw: RawDiagnosticPayload,
  maxBytes: number = MAX_REPORT_BYTES,
): BoundedDiagnosticReport {
  let truncated =
    raw.mountedCanvases.length > 10 ||
    raw.visibleLayoutSlice.length > 5 ||
    raw.recentTransactions.length > 8 ||
    raw.consoleAndPageErrors.length > 25;

  let report: BoundedDiagnosticReport = {
    testTitle: truncateStr(raw.testTitle, 240),
    file: truncateStr(raw.file, 240),
    errorMessage: truncateStr(raw.errorMessage, 1000),
    errorStackSnippet: truncateStr(raw.errorStackSnippet, 1500),
    viewportAndMode: {
      url: truncateStr(raw.viewportAndMode.url, 240),
      activeElementTag: truncateStr(raw.viewportAndMode.activeElementTag, 32),
      activeMode: truncateStr(raw.viewportAndMode.activeMode, 32),
      activeZone: truncateStr(raw.viewportAndMode.activeZone, 32),
      pageCount: raw.viewportAndMode.pageCount,
      renderSeq: raw.viewportAndMode.renderSeq,
    },
    mountedCanvases: raw.mountedCanvases.slice(0, 10).map(compactCanvas),
    coordinateProbe: compactProbe(raw.coordinateProbe, 280),
    visibleLayoutSlice: raw.visibleLayoutSlice.slice(0, 5).map((p) => compactVisiblePage(p, 12)),
    recentTransactions: raw.recentTransactions
      .slice(-8)
      .map((tx) => compactTransaction(tx, 5, 160)),
    collabStatus: raw.collabStatus,
    consoleAndPageErrors: raw.consoleAndPageErrors.slice(-25).map((err) => truncateStr(err, 320)),
    screenshots: (raw.screenshots ?? []).slice(0, 6).map((s) => truncateStr(s, 200)),
    truncated,
  };

  if (byteLengthOf(report) <= maxBytes) {
    return report;
  }

  truncated = true;
  const shrinkSteps: Array<() => BoundedDiagnosticReport> = [
    () => ({
      ...report,
      truncated: true,
      recentTransactions: raw.recentTransactions
        .slice(-4)
        .map((tx) => compactTransaction(tx, 3, 80)),
      errorStackSnippet: truncateStr(raw.errorStackSnippet, 700),
    }),
    () => ({
      ...report,
      truncated: true,
      recentTransactions: raw.recentTransactions
        .slice(-2)
        .map((tx) => compactTransaction(tx, 2, 48)),
      visibleLayoutSlice: raw.visibleLayoutSlice.slice(0, 3).map((p) => compactVisiblePage(p, 4)),
      consoleAndPageErrors: raw.consoleAndPageErrors.slice(-12).map((err) => truncateStr(err, 180)),
    }),
    () => ({
      ...report,
      truncated: true,
      recentTransactions: [],
      errorMessage: truncateStr(raw.errorMessage, 400),
      errorStackSnippet: truncateStr(raw.errorStackSnippet, 280),
      visibleLayoutSlice: raw.visibleLayoutSlice.slice(0, 2).map((p) => compactVisiblePage(p, 2)),
      consoleAndPageErrors: raw.consoleAndPageErrors.slice(-6).map((err) => truncateStr(err, 120)),
      coordinateProbe: compactProbe(raw.coordinateProbe, 120),
    }),
    () => ({
      ...report,
      truncated: true,
      mountedCanvases: raw.mountedCanvases.slice(0, 4).map(compactCanvas),
      visibleLayoutSlice: raw.visibleLayoutSlice.slice(0, 1).map((p) => compactVisiblePage(p, 1)),
      consoleAndPageErrors: raw.consoleAndPageErrors.slice(-3).map((err) => truncateStr(err, 80)),
      errorMessage: truncateStr(raw.errorMessage, 200),
      errorStackSnippet: truncateStr(raw.errorStackSnippet, 100),
      coordinateProbe: compactProbe(raw.coordinateProbe, 64),
    }),
  ];

  for (const shrink of shrinkSteps) {
    report = shrink();
    if (byteLengthOf(report) <= maxBytes) {
      return report;
    }
  }

  // Last-resort bound: drop optional bulk fields and trim strings until the serialized file fits.
  report = {
    ...report,
    truncated: true,
    mountedCanvases: [],
    coordinateProbe: null,
    visibleLayoutSlice: [],
    recentTransactions: [],
    collabStatus: null,
    consoleAndPageErrors: [],
    screenshots: [],
  };
  let trim = 400;
  while (byteLengthOf(report) > maxBytes && trim >= 8) {
    report = {
      ...report,
      testTitle: truncateStr(report.testTitle, 120),
      file: truncateStr(report.file, 120),
      errorMessage: truncateStr(report.errorMessage, trim),
      errorStackSnippet: truncateStr(report.errorStackSnippet, trim),
    };
    trim = Math.floor(trim / 2);
  }
  return report;
}

export function writeDiagnosticBundle(
  rootDir: string,
  slug: string,
  report: BoundedDiagnosticReport,
): string {
  const dir = path.join(rootDir, DIAGNOSTICS_ROOT_REL, slug);
  fs.mkdirSync(dir, { recursive: true });
  const reportPath = path.join(dir, "report.json");
  fs.writeFileSync(reportPath, serializeDiagnosticReport(report), "utf8");
  return reportPath;
}

export class HarnessDiagnosticReporter implements Reporter {
  private readonly rootDir: string;

  public constructor(options?: { readonly rootDir?: string }) {
    this.rootDir = options?.rootDir ?? process.cwd();
  }

  public onTestEnd(test: TestCase, result: TestResult): void {
    if (result.status === "passed" || result.status === "skipped") {
      return;
    }

    const slug = sanitizeTestSlug(test.title);
    const relPath = `${DIAGNOSTICS_ROOT_REL}/${slug}/report.json`;
    const absPath = path.join(this.rootDir, relPath);

    if (!fs.existsSync(absPath)) {
      const firstError = result.errors[0] ?? result.error;
      const report = buildBoundedDiagnosticReport({
        testTitle: test.title,
        file: path.relative(this.rootDir, test.location.file),
        errorMessage: firstError?.message ?? `Test ended with status '${result.status}'`,
        errorStackSnippet: firstError?.stack ?? "",
        viewportAndMode: {
          url: "unavailable",
          activeElementTag: "unavailable",
          activeMode: "unknown",
          activeZone: "unknown",
          pageCount: 0,
          renderSeq: 0,
        },
        mountedCanvases: [],
        coordinateProbe: null,
        visibleLayoutSlice: [],
        recentTransactions: [],
        collabStatus: null,
        consoleAndPageErrors: [],
        screenshots: [],
      });
      writeDiagnosticBundle(this.rootDir, slug, report);
    }

    console.log(`[HARNESS-SELF-REPAIR] Diagnostic bundle written to ${relPath}`);
  }
}

export default HarnessDiagnosticReporter;
