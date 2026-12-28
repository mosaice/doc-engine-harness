import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildBoundedDiagnosticReport,
  MAX_REPORT_BYTES,
  type RawDiagnosticPayload,
  sanitizeTestSlug,
  serializeDiagnosticReport,
  writeDiagnosticBundle,
} from "../../e2e/harness-diagnostic-reporter.ts";
import { runLoreAndFlakeCheck } from "../../scripts/check-no-lore.ts";

describe("Bounded Agent Self-Repair Diagnostic Reporter", () => {
  it("caps a massive 109-page / 500-transaction payload to <= 30 KB while preserving all required diagnostic fields", () => {
    const hugeVisiblePages = Array.from({ length: 109 }, (_, idx) => ({
      pageIndex: idx,
      status: idx === 0 ? ("reflowed" as const) : ("reused_suffix" as const),
      lineCount: 42,
      floatIds: Array.from({ length: 20 }, (__, fIdx) => `float-obstacle-page-${idx}-item-${fIdx}`),
      headerPresent: true,
      footerPresent: true,
      screenRect: { left: 120, top: idx * 900, width: 794, height: 1123 },
    }));

    const hugeTransactions = Array.from({ length: 500 }, (_, idx) => ({
      txSeq: idx + 1,
      timestampMs: 1_700_000_000_000 + idx * 10,
      origin: "local" as const,
      commandId: "insert_text",
      activeZone: "body" as const,
      admitted: true,
      sealStages: [
        { stage: "marker_settlement", passed: true, repairsApplied: 0 },
        { stage: "structural_repair", passed: true, repairsApplied: 0 },
        { stage: "section_promotion", passed: true, repairsApplied: 0 },
      ],
      steps: Array.from({ length: 12 }, (__, sIdx) => ({
        stepKind: "replace",
        from: idx + sIdx,
        to: idx + sIdx + 1,
        description: `ReplaceStep synthetic payload detail #${sIdx} ${"x".repeat(200)}`,
      })),
      pageTraces: [],
      reusedPagesCount: 108,
      reflowedPagesCount: 1,
    }));

    const hugeCanvases = Array.from({ length: 25 }, (_, idx) => ({
      slotIndex: idx,
      pageIndex: idx,
      widthPx: 1588,
      heightPx: 2246,
      dpr: 2,
      visible: idx < 7,
      lineBoxInkRatio: 0.045,
      marginBgRatio: 0.99,
    }));

    const rawPayload: RawDiagnosticPayload = {
      testTitle: "stress_167_floats virtualized canvas pixel sanity check",
      file: "e2e/smoke-virtual-canvas.spec.ts",
      errorMessage: `AssertionError: Expected caret head 42 to match clicked position ${"E".repeat(4000)}`,
      errorStackSnippet: Array.from(
        { length: 80 },
        (_, i) => `    at frame${i} (/Users/dev/project/e2e/smoke-virtual-canvas.spec.ts:${i}:12)`,
      ).join("\n"),
      viewportAndMode: {
        url: "http://127.0.0.1:4173/",
        activeElementTag: "TEXTAREA",
        activeMode: "editor",
        activeZone: "body",
        pageCount: 109,
        renderSeq: 412,
      },
      mountedCanvases: hugeCanvases,
      coordinateProbe: {
        expectedCaretRect: { left: 210, top: 180, width: 2, height: 18, zone: "body", pos: 42 },
        clickedPoint: { x: 211, y: 189 },
        actualSelectionAfterClick: { kind: "text", anchor: 40, head: 40, zone: "body" },
        documentTextSnippet: `Quarterly Architecture Summary ${"A".repeat(2000)}`,
      },
      visibleLayoutSlice: hugeVisiblePages,
      recentTransactions: hugeTransactions,
      collabStatus: {
        mode: "broadcast",
        clientId: "client-a",
        leaderId: "client-a",
        isLeader: true,
        term: 3,
        version: 500,
      },
      consoleAndPageErrors: Array.from(
        { length: 60 },
        (_, i) => `[console.error] Synthetic error #${i}: ${"M".repeat(300)}`,
      ),
      screenshots: [
        "test-results/agent-diagnostics/stress/failure-tab-0.png",
        "test-results/agent-diagnostics/stress/failure-tab-1.png",
      ],
    };

    const report = buildBoundedDiagnosticReport(rawPayload);
    const serialized = serializeDiagnosticReport(report);
    const byteLen = Buffer.byteLength(serialized, "utf8");
    expect(byteLen).toBeLessThanOrEqual(MAX_REPORT_BYTES);

    // The cap must hold for the ACTUAL on-disk (pretty-printed) file, not a compact preview.
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "doc-engine-reporter-test-"));
    try {
      const reportPath = writeDiagnosticBundle(tmpDir, "stress-payload", report);
      const onDiskBytes = fs.statSync(reportPath).size;
      expect(onDiskBytes).toBeLessThanOrEqual(MAX_REPORT_BYTES);
      const parsed = JSON.parse(fs.readFileSync(reportPath, "utf8")) as typeof report;
      expect(parsed.truncated).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    expect(report.truncated).toBe(true);
    expect(report.mountedCanvases.length).toBeGreaterThan(0);
    expect(report.mountedCanvases.length).toBeLessThanOrEqual(10);
    expect(report.visibleLayoutSlice.length).toBeGreaterThan(0);
    expect(report.visibleLayoutSlice.length).toBeLessThanOrEqual(5);
    expect(report.coordinateProbe).not.toBeNull();
    expect(report.coordinateProbe?.expectedCaretRect?.pos).toBe(42);
    expect(report.consoleAndPageErrors.length).toBeGreaterThan(0);
    expect(report.collabStatus?.leaderId).toBe("client-a");
    expect(report.recentTransactions.length).toBeLessThanOrEqual(8);
  });

  it("sanitizes test titles into filesystem-safe slugs", () => {
    expect(sanitizeTestSlug("Smoke: Page 1 -> Page 55 (@smoke)")).toBe(
      "smoke-page-1-page-55-smoke",
    );
    expect(sanitizeTestSlug("   ")).toBe("unnamed-test");
  });
});

describe("Repo-Wide Lore Purge & E2E Flake-Sleep Gate", () => {
  it("catches synthetic internal lore strings and e2e waitForTimeout calls", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "doc-engine-lore-test-"));
    try {
      fs.mkdirSync(path.join(tmpRoot, "docs"), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, "e2e"), { recursive: true });

      const syntheticLoreA = ["770", "条", "历史记录"].join(" ");
      const syntheticLoreB = ["Blog", "#91", "summary"].join(" ");
      const syntheticSleep = ["await page.", "waitFor", "Timeout(500);"].join("");

      fs.writeFileSync(
        path.join(tmpRoot, "docs", "sample.md"),
        `# Clean heading\nContains ${syntheticLoreA}\nAlso ${syntheticLoreB}\n`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpRoot, "e2e", "sample.spec.ts"),
        `export async function run(page: { [k: string]: (ms: number) => Promise<void> }) {\n  ${syntheticSleep}\n}\n`,
        "utf8",
      );

      const result = runLoreAndFlakeCheck(tmpRoot, ["docs", "e2e"]);
      expect(result.ok).toBe(false);
      expect(result.violations.length).toBe(3);
      expect(result.violations.some((v) => v.rule === "no-internal-lore" && v.line === 2)).toBe(
        true,
      );
      expect(result.violations.some((v) => v.rule === "no-internal-lore" && v.line === 3)).toBe(
        true,
      );
      expect(
        result.violations.some((v) => v.rule === "no-e2e-wait-for-timeout" && v.line === 2),
      ).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
