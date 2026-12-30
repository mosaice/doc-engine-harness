import perfBudgetsJson from "../../spec/performance-budgets.json" with { type: "json" };
import {
  type BlockNode,
  createAtom,
  createDocument,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  DEFAULT_SECTION_PROPS,
  type DocumentNode,
  type FloatingObstacleSpec,
  type InlineNode,
  type SectionProps,
} from "../../src/l0-model/index.ts";
import {
  applyStep,
  getStepMap,
  Mapping,
  type ReplaceStep,
  Slice,
} from "../../src/l5-step/index.ts";
import {
  hitTestPagePoint,
  type LayoutSnapshot,
  layoutDocument,
  queryCaretGeometry,
  resolveEffectivePageTokenDelta,
} from "../../src/l8-layout/index.ts";

export type PerformanceBudgetDiagnosticCode = keyof typeof perfBudgetsJson.diagnostics;

export interface PerformanceBudgetSpec {
  readonly schemaVersion: number;
  readonly corpus: {
    readonly targetMinPages: number;
    readonly targetFloatingObstacles: number;
  };
  readonly budgets: {
    readonly minPageBoxReuseRatioFirstPageEdit: number;
    readonly maxReflowedPagesFirstPageEdit: number;
    readonly minFloatWarmStartRetentionRatio: number;
    readonly maxFeedbackPasses: number;
    readonly maxIncrementalKeystrokeMs: number;
    readonly maxColdFullLayoutMs: number;
  };
}

export const PERFORMANCE_BUDGETS: PerformanceBudgetSpec = perfBudgetsJson;

export interface LayoutDiscrepancy {
  readonly path: string;
  readonly expected: string;
  readonly actual: string;
}

export interface LayoutEquivalenceReport {
  readonly equivalent: boolean;
  readonly discrepancyCount: number;
  readonly discrepancies: readonly LayoutDiscrepancy[];
  readonly coldSnapshot: LayoutSnapshot;
}

export interface IncrementalBenchmarkOptions {
  /** Optional external monotonic clock in milliseconds (defaults to `() => 0` for pure headless use). */
  readonly nowMs?: () => number;
  /** Optional pre-built corpus document. Defaults to `build65Page167FloatCorpus()`. */
  readonly corpusDoc?: DocumentNode;
  /** Optional single-character text inserted at the start of Page 1 Paragraph 0. Defaults to `"x"`. */
  readonly keystrokeText?: string;
}

export interface IncrementalBenchmarkViolation {
  readonly code: PerformanceBudgetDiagnosticCode;
  readonly message: string;
}

export interface IncrementalKeystrokeBenchmarkReport {
  readonly totalPagesCold: number;
  readonly totalPagesIncremental: number;
  readonly totalFloatingObstacles: number;
  readonly strictPageBoxRefReuseCount: number;
  readonly pageBoxReuseRatio: number;
  readonly reflowedPagesCount: number;
  readonly reusedFloatingObstacles: number;
  readonly invalidatedFloatingObstacles: number;
  readonly floatWarmStartRetentionRatio: number;
  readonly paragraphCacheHits: number;
  readonly feedbackPasses: number;
  readonly elapsedColdMs: number;
  readonly elapsedIncrementalMs: number;
  readonly equivalence: LayoutEquivalenceReport;
  readonly passesBudgets: boolean;
  readonly violations: readonly string[];
  readonly structuredViolations: readonly IncrementalBenchmarkViolation[];
  readonly coldSnapshot: LayoutSnapshot;
  readonly incrementalSnapshot: LayoutSnapshot;
  readonly afterDoc: DocumentNode;
}

const MAX_RECORDED_DISCREPANCIES = 50;

function makeSpanTable(tableId: string): BlockNode {
  const headerRow = createTableRow(
    [
      createTableCell(
        [
          createParagraph(
            [createText("Metric", ["bold"], `${tableId}_h0_t`)],
            {},
            `${tableId}_h0_p`,
          ),
        ],
        { widthPct: 30 },
        `${tableId}_h0`,
      ),
      createTableCell(
        [
          createParagraph(
            [createText("Q1-Q2 Summary", ["bold"], `${tableId}_h1_t`)],
            {},
            `${tableId}_h1_p`,
          ),
        ],
        { colSpan: 2, widthPct: 70 },
        `${tableId}_h1`,
      ),
    ],
    { isHeader: true },
    `${tableId}_r0`,
  );

  const bodyRow1 = createTableRow(
    [
      createTableCell(
        [
          createParagraph(
            [createText("Region Group A (rowSpan=2)", [], `${tableId}_b10_t`)],
            {},
            `${tableId}_b10_p`,
          ),
        ],
        { rowSpan: 2, widthPct: 30 },
        `${tableId}_b10`,
      ),
      createTableCell(
        [
          createParagraph(
            [createText("Alpha 42.1%", [], `${tableId}_b11_t`)],
            {},
            `${tableId}_b11_p`,
          ),
        ],
        { widthPct: 35 },
        `${tableId}_b11`,
      ),
      createTableCell(
        [
          createParagraph(
            [createText("Beta 57.9%", [], `${tableId}_b12_t`)],
            {},
            `${tableId}_b12_p`,
          ),
        ],
        { widthPct: 35 },
        `${tableId}_b12`,
      ),
    ],
    {},
    `${tableId}_r1`,
  );

  const bodyRow2 = createTableRow(
    [
      createTableCell(
        [
          createParagraph(
            [createText("Gamma 61.3%", [], `${tableId}_b21_t`)],
            {},
            `${tableId}_b21_p`,
          ),
        ],
        { widthPct: 35 },
        `${tableId}_b21`,
      ),
      createTableCell(
        [
          createParagraph(
            [createText("Delta 38.7%", [], `${tableId}_b22_t`)],
            {},
            `${tableId}_b22_p`,
          ),
        ],
        { widthPct: 35 },
        `${tableId}_b22`,
      ),
    ],
    {},
    `${tableId}_r2`,
  );

  return createTable([headerRow, bodyRow1, bodyRow2], {}, tableId);
}

/**
 * Deterministically constructs a realistic multi-section heavy document producing >= 65 pages
 * with exactly 167 anchored `floatingObstacles`, `{PAGE}` / `{NUMPAGES}` feedback fields,
 * numbered list items, collapsed section carriers, BiDi mixed runs, and `rowSpan`/`colSpan` tables.
 */
export function build65Page167FloatCorpus(): DocumentNode {
  const targetFloats = PERFORMANCE_BUDGETS.corpus.targetFloatingObstacles;
  const blocks: BlockNode[] = [];

  // Keep Page 1 Paragraph 0 short and float-free so a single-character keystroke tests clean
  // PageBox === suffix reuse across pages 1..N-1 with maximum float warm-start retention.
  blocks.push(
    createParagraph(
      [createText("Executive Overview: Incremental Layout Gate", ["bold"], "corpus_p0_t")],
      {},
      "corpus_p0",
    ),
  );

  const section0Props: SectionProps = {
    ...DEFAULT_SECTION_PROPS,
    sectionType: "nextPage",
    orientation: "portrait",
    headerText: "Section 1 — Architecture Benchmark",
    footerText: "DocEngine Harness",
  };

  const section1Props: SectionProps = {
    ...DEFAULT_SECTION_PROPS,
    sectionType: "nextPage",
    orientation: "portrait",
    pageNumberStart: 1,
    headerText: "Section 2 — Regional BiDi & Tables",
    footerText: "DocEngine Harness",
  };

  const totalContentParagraphs = 230;
  let floatSeq = 0;

  const allocFloat = (): readonly FloatingObstacleSpec[] | undefined => {
    if (floatSeq >= targetFloats) return undefined;
    floatSeq += 1;
    return [
      {
        id: `float_${String(floatSeq).padStart(3, "0")}`,
        width: 112,
        height: 44,
        offsetY: (floatSeq % 3) * 4,
      },
    ];
  };

  const bodyFiller =
    "Deterministic pagination preserves exact object identity across untouched blocks so incremental reflow finishes within interactive frame budgets. ";
  const repeatedFiller = bodyFiller.repeat(4);

  for (let i = 1; i <= totalContentParagraphs; i += 1) {
    // Insert collapsed empty section boundary carriers between sections
    if (i === 76) {
      blocks.push(createParagraph([], { sectionProps: section0Props }, "corpus_sec_carrier_1"));
    } else if (i === 152) {
      blocks.push(createParagraph([], { sectionProps: section1Props }, "corpus_sec_carrier_2"));
    }

    // Periodically insert rowSpan/colSpan tables with repeated headers
    if (i % 28 === 0) {
      blocks.push(makeSpanTable(`corpus_tbl_${i}`));
    }

    const inlines: InlineNode[] = [];
    if (i % 10 === 0) {
      inlines.push(
        createText(`Section Entry ${i} (Page `, ["bold"], `corpus_t_${i}_a`),
        createAtom("page_number", {}, [], `corpus_pg_${i}`),
        createText(" of ", [], `corpus_t_${i}_b`),
        createAtom("num_pages", {}, [], `corpus_np_${i}`),
        createText("): ", [], `corpus_t_${i}_c`),
        createText(repeatedFiller, [], `corpus_t_${i}_d`),
      );
    } else if (i % 12 === 0) {
      inlines.push(
        createText(
          `BiDi Sample ${i}: English مرحبا بالعالم 2026 שלום עולם — ${repeatedFiller}`,
          [],
          `corpus_t_${i}_bidi`,
        ),
      );
    } else {
      inlines.push(createText(`Paragraph ${i}: ${repeatedFiller}`, [], `corpus_t_${i}_body`));
    }

    const floatingObstacles = allocFloat();
    const isListItem = i % 7 === 0;
    blocks.push(
      createParagraph(
        inlines,
        {
          ...(isListItem ? { listNumId: 1 } : {}),
          ...(floatingObstacles ? { floatingObstacles } : {}),
        },
        `corpus_p_${i}`,
      ),
    );
  }

  // Safety guarantee: if floatSeq < targetFloats, attach remaining floats cleanly to distinct trailing blocks.
  while (floatSeq < targetFloats) {
    const fl = allocFloat()!;
    blocks.push(
      createParagraph(
        [
          createText(
            `Appendix Anchor Block ${floatSeq}: ${bodyFiller}`,
            [],
            `corpus_app_t_${floatSeq}`,
          ),
        ],
        { floatingObstacles: fl },
        `corpus_app_p_${floatSeq}`,
      ),
    );
  }

  return createDocument(blocks, { sectionProps: section0Props }, "corpus_doc_65p_167f");
}

function recordDiscrepancy(
  out: LayoutDiscrepancy[],
  path: string,
  expected: unknown,
  actual: unknown,
): void {
  if (out.length < MAX_RECORDED_DISCREPANCIES) {
    out.push({
      path,
      expected: String(expected),
      actual: String(actual),
    });
  }
}

/**
 * Deep structural comparator asserting that `incrementalSnapshot` matches a fresh cold
 * `layoutDocument(afterDoc, null, null)` across page keys, lines, fragments, floats,
 * 2D table cells, and collapsed section carriers.
 */
export function compareIncrementalVsColdLayout(
  afterDoc: DocumentNode,
  incrementalSnapshot: LayoutSnapshot,
): LayoutEquivalenceReport {
  const coldSnapshot = layoutDocument(afterDoc, null, null);
  const discrepancies: LayoutDiscrepancy[] = [];
  let totalDiscrepancies = 0;

  const checkEq = (path: string, expected: unknown, actual: unknown): void => {
    if (!Object.is(expected, actual)) {
      totalDiscrepancies += 1;
      recordDiscrepancy(discrepancies, path, expected, actual);
    }
  };

  checkEq("pages.length", coldSnapshot.pages.length, incrementalSnapshot.pages.length);
  const pageCount = Math.min(coldSnapshot.pages.length, incrementalSnapshot.pages.length);

  for (let p = 0; p < pageCount; p += 1) {
    const cp = coldSnapshot.pages[p]!;
    const ip = incrementalSnapshot.pages[p]!;
    const cDelta = resolveEffectivePageTokenDelta(coldSnapshot, p);
    const iDelta = resolveEffectivePageTokenDelta(incrementalSnapshot, p);
    const pPrefix = `pages[${p}]`;

    checkEq(`${pPrefix}.displayPageNumber`, cp.displayPageNumber, ip.displayPageNumber);
    checkEq(`${pPrefix}.incomingBreakKey`, cp.incomingBreakKey, ip.incomingBreakKey);

    // Lines & Fragments
    checkEq(`${pPrefix}.lines.length`, cp.lines.length, ip.lines.length);
    const lineCount = Math.min(cp.lines.length, ip.lines.length);
    for (let l = 0; l < lineCount; l += 1) {
      const cl = cp.lines[l]!;
      const il = ip.lines[l]!;
      const lPrefix = `${pPrefix}.lines[${l}]`;

      checkEq(`${lPrefix}.x`, cl.x, il.x);
      checkEq(`${lPrefix}.y`, cl.y, il.y);
      checkEq(`${lPrefix}.width`, cl.width, il.width);
      checkEq(`${lPrefix}.height`, cl.height, il.height);
      checkEq(`${lPrefix}.posFrom`, cl.posFrom + cDelta, il.posFrom + iDelta);
      checkEq(`${lPrefix}.posTo`, cl.posTo + cDelta, il.posTo + iDelta);
      checkEq(`${lPrefix}.listMarkerText`, cl.listMarkerText, il.listMarkerText);
      checkEq(
        `${lPrefix}.isRepeatedTableHeader`,
        cl.isRepeatedTableHeader,
        il.isRepeatedTableHeader,
      );

      checkEq(`${lPrefix}.fragments.length`, cl.fragments.length, il.fragments.length);
      const fragCount = Math.min(cl.fragments.length, il.fragments.length);
      for (let f = 0; f < fragCount; f += 1) {
        const cf = cl.fragments[f]!;
        const inf = il.fragments[f]!;
        const fPrefix = `${lPrefix}.fragments[${f}]`;

        checkEq(`${fPrefix}.kind`, cf.kind, inf.kind);
        checkEq(`${fPrefix}.text`, cf.text, inf.text);
        checkEq(`${fPrefix}.posFrom`, cf.posFrom + cDelta, inf.posFrom + iDelta);
        checkEq(`${fPrefix}.posTo`, cf.posTo + cDelta, inf.posTo + iDelta);
        checkEq(`${fPrefix}.x`, cf.x, inf.x);
        checkEq(`${fPrefix}.y`, cf.y, inf.y);
        checkEq(`${fPrefix}.width`, cf.width, inf.width);
        checkEq(`${fPrefix}.bidiLevel`, cf.bidiLevel, inf.bidiLevel);
      }
    }

    // Verify hitTestPagePoint & queryCaretGeometry parity on first non-header line of each page
    const sampleLine = cp.lines.find((l) => !l.isRepeatedTableHeader && l.fragments.length > 0);
    if (sampleLine) {
      const sampleX = sampleLine.x + Math.min(12, sampleLine.width / 2);
      const sampleY = sampleLine.y + sampleLine.height / 2;
      const coldHit = hitTestPagePoint(coldSnapshot, p, sampleX, sampleY);
      const incHit = hitTestPagePoint(incrementalSnapshot, p, sampleX, sampleY);
      checkEq(`${pPrefix}.hitTest.pos`, coldHit.pos, incHit.pos);
      checkEq(`${pPrefix}.hitTest.affinity`, coldHit.affinity, incHit.affinity);
      checkEq(
        `${pPrefix}.hitTest.hitDynamicField`,
        coldHit.hitDynamicField,
        incHit.hitDynamicField,
      );

      const samplePos = sampleLine.posFrom + cDelta;
      const coldCaret = queryCaretGeometry(coldSnapshot, samplePos, "forward");
      const incCaret = queryCaretGeometry(incrementalSnapshot, samplePos, "forward");
      checkEq(`${pPrefix}.caret.pageIndex`, coldCaret.pageIndex, incCaret.pageIndex);
      checkEq(`${pPrefix}.caret.x`, coldCaret.x, incCaret.x);
      checkEq(`${pPrefix}.caret.y`, coldCaret.y, incCaret.y);
    }

    // Floats
    checkEq(`${pPrefix}.floats.length`, cp.floats.length, ip.floats.length);
    const floatCount = Math.min(cp.floats.length, ip.floats.length);
    for (let fl = 0; fl < floatCount; fl += 1) {
      const cf = cp.floats[fl]!;
      const inf = ip.floats[fl]!;
      const flPrefix = `${pPrefix}.floats[${fl}]`;

      checkEq(`${flPrefix}.id`, cf.id, inf.id);
      checkEq(`${flPrefix}.sourceBlockId`, cf.sourceBlockId, inf.sourceBlockId);
      checkEq(
        `${flPrefix}.sourceBlockFrom`,
        cf.sourceBlockFrom + cDelta,
        inf.sourceBlockFrom + iDelta,
      );
      checkEq(`${flPrefix}.sourceBlockTo`, cf.sourceBlockTo + cDelta, inf.sourceBlockTo + iDelta);
      checkEq(`${flPrefix}.x`, cf.x, inf.x);
      checkEq(`${flPrefix}.y`, cf.y, inf.y);
      checkEq(`${flPrefix}.width`, cf.width, inf.width);
      checkEq(`${flPrefix}.height`, cf.height, inf.height);
    }

    // Table Cells
    const cCells = cp.tableCells ?? [];
    const iCells = ip.tableCells ?? [];
    checkEq(`${pPrefix}.tableCells.length`, cCells.length, iCells.length);
    const cellCount = Math.min(cCells.length, iCells.length);
    for (let tc = 0; tc < cellCount; tc += 1) {
      const cc = cCells[tc]!;
      const ic = iCells[tc]!;
      const tcPrefix = `${pPrefix}.tableCells[${tc}]`;

      checkEq(`${tcPrefix}.cellId`, cc.cellId, ic.cellId);
      checkEq(`${tcPrefix}.cellOpenPos`, cc.cellOpenPos + cDelta, ic.cellOpenPos + iDelta);
      checkEq(`${tcPrefix}.originRow`, cc.originRow, ic.originRow);
      checkEq(`${tcPrefix}.endRowExclusive`, cc.endRowExclusive, ic.endRowExclusive);
      checkEq(`${tcPrefix}.sliceStartRow`, cc.sliceStartRow, ic.sliceStartRow);
      checkEq(`${tcPrefix}.sliceEndRowExclusive`, cc.sliceEndRowExclusive, ic.sliceEndRowExclusive);
      checkEq(`${tcPrefix}.gridCol`, cc.gridCol, ic.gridCol);
      checkEq(`${tcPrefix}.colSpan`, cc.colSpan, ic.colSpan);
      checkEq(`${tcPrefix}.effectiveRowSpan`, cc.effectiveRowSpan, ic.effectiveRowSpan);
      checkEq(`${tcPrefix}.x`, cc.x, ic.x);
      checkEq(`${tcPrefix}.y`, cc.y, ic.y);
      checkEq(`${tcPrefix}.width`, cc.width, ic.width);
      checkEq(`${tcPrefix}.height`, cc.height, ic.height);
      checkEq(
        `${tcPrefix}.isRepeatedTableHeader`,
        cc.isRepeatedTableHeader,
        ic.isRepeatedTableHeader,
      );
      checkEq(
        `${tcPrefix}.isContinuationFromPrevPage`,
        cc.isContinuationFromPrevPage,
        ic.isContinuationFromPrevPage,
      );
      checkEq(`${tcPrefix}.continuesOnNextPage`, cc.continuesOnNextPage, ic.continuesOnNextPage);
      checkEq(`${tcPrefix}.consumedLineStart`, cc.consumedLineStart, ic.consumedLineStart);
      checkEq(`${tcPrefix}.consumedLineEnd`, cc.consumedLineEnd, ic.consumedLineEnd);
      checkEq(`${tcPrefix}.totalMeasuredLines`, cc.totalMeasuredLines, ic.totalMeasuredLines);
      checkEq(`${tcPrefix}.borders.topClosed`, cc.borders.topClosed, ic.borders.topClosed);
      checkEq(`${tcPrefix}.borders.bottomClosed`, cc.borders.bottomClosed, ic.borders.bottomClosed);
      checkEq(`${tcPrefix}.borders.leftClosed`, cc.borders.leftClosed, ic.borders.leftClosed);
      checkEq(`${tcPrefix}.borders.rightClosed`, cc.borders.rightClosed, ic.borders.rightClosed);
    }

    // Collapsed Section Carriers
    checkEq(
      `${pPrefix}.collapsedCarriers.length`,
      cp.collapsedCarriers.length,
      ip.collapsedCarriers.length,
    );
    const carrierCount = Math.min(cp.collapsedCarriers.length, ip.collapsedCarriers.length);
    for (let k = 0; k < carrierCount; k += 1) {
      const ck = cp.collapsedCarriers[k]!;
      const ik = ip.collapsedCarriers[k]!;
      const kPrefix = `${pPrefix}.collapsedCarriers[${k}]`;

      checkEq(`${kPrefix}.paragraphId`, ck.paragraphId, ik.paragraphId);
      checkEq(`${kPrefix}.caretPos`, ck.caretPos + cDelta, ik.caretPos + iDelta);
      checkEq(`${kPrefix}.projectedX`, ck.projectedX, ik.projectedX);
      checkEq(`${kPrefix}.projectedY`, ck.projectedY, ik.projectedY);
    }
  }

  // Verify `_floatingObstacles` warm-start cache matches cold full layout 100%
  const coldFloats = coldSnapshot._floatingObstacles;
  const incFloats = incrementalSnapshot._floatingObstacles;
  checkEq("_floatingObstacles.length", coldFloats.length, incFloats.length);
  const sharedFloatCount = Math.min(coldFloats.length, incFloats.length);
  for (let i = 0; i < sharedFloatCount; i += 1) {
    const cf = coldFloats[i]!;
    const inf = incFloats[i]!;
    const prefix = `_floatingObstacles[${i}]`;
    checkEq(`${prefix}.id`, cf.id, inf.id);
    checkEq(`${prefix}.sourceBlockId`, cf.sourceBlockId, inf.sourceBlockId);
    checkEq(`${prefix}.sourceBlockFrom`, cf.sourceBlockFrom, inf.sourceBlockFrom);
    checkEq(`${prefix}.sourceBlockTo`, cf.sourceBlockTo, inf.sourceBlockTo);
    checkEq(`${prefix}.x`, cf.x, inf.x);
    checkEq(`${prefix}.y`, cf.y, inf.y);
    checkEq(`${prefix}.width`, cf.width, inf.width);
    checkEq(`${prefix}.height`, cf.height, inf.height);
  }

  return {
    equivalent: totalDiscrepancies === 0,
    discrepancyCount: totalDiscrepancies,
    discrepancies,
    coldSnapshot,
  };
}

/**
 * Runs the 65-page / 167-float incremental keystroke benchmark against `spec/performance-budgets.json`.
 * Pure ECMAScript: callers provide `nowMs` (e.g. `() => performance.now()`) for wall-clock telemetry.
 */
export function evaluateIncrementalKeystrokeBenchmark(
  options: IncrementalBenchmarkOptions = {},
): IncrementalKeystrokeBenchmarkReport {
  const nowMs = options.nowMs ?? (() => 0);
  const corpusDoc = options.corpusDoc ?? build65Page167FloatCorpus();
  const keystrokeText = options.keystrokeText ?? "x";
  const spec = PERFORMANCE_BUDGETS;

  const coldStartMs = nowMs();
  const coldSnapshot = layoutDocument(corpusDoc, null, null);
  const elapsedColdMs = Math.max(0, nowMs() - coldStartMs);

  const editStep: ReplaceStep = {
    kind: "replace",
    from: 1,
    to: 1,
    slice: new Slice([createText(keystrokeText, [], "perf_keystroke_txt")], 0, 0),
  };
  const nextState = applyStep({ doc: corpusDoc, annotations: [] }, editStep);
  const stepMapping = new Mapping([getStepMap(editStep)]);

  const incStartMs = nowMs();
  const incrementalSnapshot = layoutDocument(nextState.doc, coldSnapshot, stepMapping);
  const elapsedIncrementalMs = Math.max(0, nowMs() - incStartMs);

  // Mechanically verify strict `PageBox ===` reference identity across trailing pages
  let strictPageBoxRefReuseCount = 0;
  const maxSharedPages = Math.min(coldSnapshot.pages.length, incrementalSnapshot.pages.length);
  for (let i = 0; i < maxSharedPages; i += 1) {
    if (incrementalSnapshot.pages[i] === coldSnapshot.pages[i]) {
      strictPageBoxRefReuseCount += 1;
    }
  }

  const totalPagesCold = coldSnapshot.pages.length;
  const totalPagesIncremental = incrementalSnapshot.pages.length;
  const totalFloatingObstacles = coldSnapshot._floatingObstacles.length;
  const pageBoxReuseRatio =
    totalPagesIncremental > 0 ? strictPageBoxRefReuseCount / totalPagesIncremental : 0;

  const {
    reflowedPagesCount,
    reusedFloatingObstacles,
    invalidatedFloatingObstacles,
    paragraphCacheHits,
    feedbackPasses,
  } = incrementalSnapshot.diagnostics;
  const floatWarmStartRetentionRatio =
    totalFloatingObstacles > 0 ? reusedFloatingObstacles / totalFloatingObstacles : 1;

  const equivalence = compareIncrementalVsColdLayout(nextState.doc, incrementalSnapshot);

  const structuredViolations: IncrementalBenchmarkViolation[] = [];
  const pushViolation = (code: PerformanceBudgetDiagnosticCode, detail: string): void => {
    structuredViolations.push({
      code,
      message: `${code}: ${detail}`,
    });
  };

  if (totalPagesCold < spec.corpus.targetMinPages) {
    pushViolation(
      "CORPUS_BELOW_MIN_PAGES",
      `got ${totalPagesCold} pages, required >= ${spec.corpus.targetMinPages}`,
    );
  }
  if (totalFloatingObstacles !== spec.corpus.targetFloatingObstacles) {
    pushViolation(
      "CORPUS_FLOAT_COUNT_MISMATCH",
      `got ${totalFloatingObstacles} floats, required === ${spec.corpus.targetFloatingObstacles}`,
    );
  }
  if (pageBoxReuseRatio < spec.budgets.minPageBoxReuseRatioFirstPageEdit) {
    pushViolation(
      "PAGEBOX_REUSE_RATIO_BELOW_BUDGET",
      `got ${(pageBoxReuseRatio * 100).toFixed(2)}%, required >= ${(spec.budgets.minPageBoxReuseRatioFirstPageEdit * 100).toFixed(2)}%`,
    );
  }
  if (reflowedPagesCount > spec.budgets.maxReflowedPagesFirstPageEdit) {
    pushViolation(
      "REFLOWED_PAGES_EXCEEDED_BUDGET",
      `reflowed ${reflowedPagesCount} pages, required <= ${spec.budgets.maxReflowedPagesFirstPageEdit}`,
    );
  }
  if (floatWarmStartRetentionRatio < spec.budgets.minFloatWarmStartRetentionRatio) {
    pushViolation(
      "FLOAT_WARM_START_RATIO_BELOW_BUDGET",
      `got ${(floatWarmStartRetentionRatio * 100).toFixed(2)}%, required >= ${(spec.budgets.minFloatWarmStartRetentionRatio * 100).toFixed(2)}%`,
    );
  }
  if (feedbackPasses > spec.budgets.maxFeedbackPasses) {
    pushViolation(
      "FEEDBACK_PASSES_EXCEEDED_BUDGET",
      `took ${feedbackPasses} passes, required <= ${spec.budgets.maxFeedbackPasses}`,
    );
  }
  if (elapsedIncrementalMs > spec.budgets.maxIncrementalKeystrokeMs) {
    pushViolation(
      "INCREMENTAL_KEYSTROKE_TIMEOUT",
      `took ${elapsedIncrementalMs.toFixed(2)}ms, required <= ${spec.budgets.maxIncrementalKeystrokeMs}ms`,
    );
  }
  if (elapsedColdMs > spec.budgets.maxColdFullLayoutMs) {
    pushViolation(
      "COLD_FULL_LAYOUT_TIMEOUT",
      `took ${elapsedColdMs.toFixed(2)}ms, required <= ${spec.budgets.maxColdFullLayoutMs}ms`,
    );
  }
  if (!equivalence.equivalent) {
    pushViolation(
      "INCREMENTAL_COLD_MISMATCH",
      `${equivalence.discrepancyCount} discrepancies (first: ${equivalence.discrepancies[0]?.path})`,
    );
  }

  return {
    totalPagesCold,
    totalPagesIncremental,
    totalFloatingObstacles,
    strictPageBoxRefReuseCount,
    pageBoxReuseRatio,
    reflowedPagesCount,
    reusedFloatingObstacles,
    invalidatedFloatingObstacles,
    floatWarmStartRetentionRatio,
    paragraphCacheHits,
    feedbackPasses,
    elapsedColdMs,
    elapsedIncrementalMs,
    equivalence,
    passesBudgets: structuredViolations.length === 0,
    violations: structuredViolations.map((v) => v.message),
    structuredViolations,
    coldSnapshot,
    incrementalSnapshot,
    afterDoc: nextState.doc,
  };
}
