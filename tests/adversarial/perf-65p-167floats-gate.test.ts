import { describe, expect, it } from "vitest";
import { createParagraph, createText, nodeSize } from "../../src/l0-model/index.ts";
import {
  applyStep,
  getStepMap,
  Mapping,
  type ReplaceStep,
  Slice,
} from "../../src/l5-step/index.ts";
import { layoutDocument } from "../../src/l8-layout/index.ts";
import {
  build65Page167FloatCorpus,
  compareIncrementalVsColdLayout,
  evaluateIncrementalKeystrokeBenchmark,
  PERFORMANCE_BUDGETS,
} from "../../src/l8-layout/perf-harness.ts";

describe("65-Page / 167-Float Performance & Incremental Layout Equivalence Gate", () => {
  it("builds a deterministic corpus with >= 65 pages, exactly 167 floats, sections, lists, BiDi, fields, and span tables", () => {
    const doc = build65Page167FloatCorpus();
    const layout = layoutDocument(doc, null, null);

    expect(layout.diagnostics.totalPages).toBeGreaterThanOrEqual(
      PERFORMANCE_BUDGETS.corpus.targetMinPages,
    );
    expect(layout._floatingObstacles.length).toBe(
      PERFORMANCE_BUDGETS.corpus.targetFloatingObstacles,
    );

    const hasListMarker = layout.pages.some((p) => p.lines.some((l) => l.listMarkerText));
    const hasCollapsedCarrier = layout.pages.some((p) => p.collapsedCarriers.length > 0);
    const hasBidiFragment = layout.pages.some((p) =>
      p.lines.some((l) => l.fragments.some((f) => (f.bidiLevel ?? 0) > 0)),
    );
    const hasDynamicField = layout.pages.some((p) =>
      p.lines.some((l) => l.fragments.some((f) => f.isDynamicField)),
    );
    const hasTableCells = layout.pages.some((p) => (p.tableCells?.length ?? 0) > 0);

    expect(hasListMarker).toBe(true);
    expect(hasCollapsedCarrier).toBe(true);
    expect(hasBidiFragment).toBe(true);
    expect(hasDynamicField).toBe(true);
    expect(hasTableCells).toBe(true);
  });

  it("passes all declarative performance budgets on a Page 1 keystroke with 0 cold/incremental discrepancies", () => {
    const report = evaluateIncrementalKeystrokeBenchmark({
      nowMs: () => performance.now(),
    });

    console.info(
      `[perf-65p-167f] pages=${report.totalPagesCold}->${report.totalPagesIncremental} ` +
        `floats=${report.totalFloatingObstacles} ` +
        `pageBoxReuse=${report.strictPageBoxRefReuseCount}/${report.totalPagesIncremental} (${(report.pageBoxReuseRatio * 100).toFixed(2)}%) ` +
        `reflowed=${report.reflowedPagesCount} ` +
        `floatWarmStart=${report.reusedFloatingObstacles}/${report.totalFloatingObstacles} (${(report.floatWarmStartRetentionRatio * 100).toFixed(2)}%) ` +
        `cacheHits=${report.paragraphCacheHits} passes=${report.feedbackPasses} ` +
        `cold=${report.elapsedColdMs.toFixed(2)}ms inc=${report.elapsedIncrementalMs.toFixed(2)}ms`,
    );

    expect(report.violations).toEqual([]);
    expect(report.passesBudgets).toBe(true);
    expect(report.totalPagesCold).toBeGreaterThanOrEqual(PERFORMANCE_BUDGETS.corpus.targetMinPages);
    expect(report.totalFloatingObstacles).toBe(PERFORMANCE_BUDGETS.corpus.targetFloatingObstacles);
    expect(report.pageBoxReuseRatio).toBeGreaterThanOrEqual(
      PERFORMANCE_BUDGETS.budgets.minPageBoxReuseRatioFirstPageEdit,
    );
    expect(report.reflowedPagesCount).toBeLessThanOrEqual(
      PERFORMANCE_BUDGETS.budgets.maxReflowedPagesFirstPageEdit,
    );
    expect(report.floatWarmStartRetentionRatio).toBeGreaterThanOrEqual(
      PERFORMANCE_BUDGETS.budgets.minFloatWarmStartRetentionRatio,
    );
    expect(report.feedbackPasses).toBeLessThanOrEqual(
      PERFORMANCE_BUDGETS.budgets.maxFeedbackPasses,
    );
    expect(report.elapsedIncrementalMs).toBeLessThanOrEqual(
      PERFORMANCE_BUDGETS.budgets.maxIncrementalKeystrokeMs,
    );
    expect(report.equivalence.equivalent).toBe(true);
    expect(report.equivalence.discrepancyCount).toBe(0);
  });

  it("reuses trailing pages (33..N) via strict === identity after a mid-document edit on Page ~32", () => {
    const doc = build65Page167FloatCorpus();
    const cold = layoutDocument(doc, null, null);
    const targetPageIndex = Math.min(31, cold.pages.length - 4);
    const targetPage = cold.pages[targetPageIndex]!;
    const targetLine = targetPage.lines.find((l) => l.fragments.some((f) => f.kind === "text"))!;
    const insertPos = targetLine.posFrom;

    const editStep: ReplaceStep = {
      kind: "replace",
      from: insertPos,
      to: insertPos,
      slice: new Slice([createText("Z", [], "mid_edit_txt")], 0, 0),
    };
    const afterDoc = applyStep({ doc, annotations: [] }, editStep).doc;
    const mapping = new Mapping([getStepMap(editStep)]);

    const inc = layoutDocument(afterDoc, cold, mapping);

    expect(inc.pages.length).toBe(cold.pages.length);
    for (let i = targetPageIndex + 1; i < inc.pages.length; i += 1) {
      expect(inc.pages[i]).toBe(cold.pages[i]);
    }

    const eq = compareIncrementalVsColdLayout(afterDoc, inc);
    expect(eq.equivalent).toBe(true);
    expect(eq.discrepancyCount).toBe(0);
  });

  it("handles +1 page pagination shift cleanly with updated pageIndex and 100% cold equivalence", () => {
    const doc = build65Page167FloatCorpus();
    const cold = layoutDocument(doc, null, null);

    // Insert a dedicated single-line page between Page 1 Paragraph 0 and Paragraph 1 so every
    // subsequent page shifts cleanly by +1 page index (102 -> 103).
    const insertPos = nodeSize(doc.children[0]!);
    const pb1 = createParagraph([], { isPageBreakOnly: true }, "shift_pb_1");
    const insertedPageBody = createParagraph(
      [createText("Inserted full page notice.", [], "shift_txt")],
      {},
      "shift_p_2",
    );
    const pb2 = createParagraph([], { isPageBreakOnly: true }, "shift_pb_2");
    const editStep: ReplaceStep = {
      kind: "replace",
      from: insertPos,
      to: insertPos,
      slice: new Slice([pb1, insertedPageBody, pb2], 0, 0),
    };
    const afterDoc = applyStep({ doc, annotations: [] }, editStep).doc;
    const mapping = new Mapping([getStepMap(editStep)]);

    const inc = layoutDocument(afterDoc, cold, mapping);

    expect(inc.pages.length).toBe(cold.pages.length + 1);
    for (let i = 0; i < inc.pages.length; i += 1) {
      expect(inc.pages[i]!.pageIndex).toBe(i);
    }

    const eq = compareIncrementalVsColdLayout(afterDoc, inc);
    expect(eq.equivalent).toBe(true);
    expect(eq.discrepancyCount).toBe(0);
  });

  it("detects stale geometry discrepancies in compareIncrementalVsColdLayout", () => {
    const doc = build65Page167FloatCorpus();
    const cold = layoutDocument(doc, null, null);
    const firstPage = cold.pages[0]!;
    const firstLine = firstPage.lines[0]!;

    const tamperedLayout = {
      ...cold,
      pages: [
        {
          ...firstPage,
          lines: [{ ...firstLine, y: firstLine.y + 7 }, ...firstPage.lines.slice(1)],
        },
        ...cold.pages.slice(1),
      ],
    };

    const eq = compareIncrementalVsColdLayout(doc, tamperedLayout);
    expect(eq.equivalent).toBe(false);
    expect(eq.discrepancyCount).toBeGreaterThanOrEqual(1);
    expect(eq.discrepancies[0]?.path).toBe("pages[0].lines[0].y");
  });
});
