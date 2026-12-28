import * as fc from "fast-check";
import { describe, it } from "vitest";
import {
  type BlockNode,
  contentSize,
  createAtom,
  createDocument,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  DEFAULT_SECTION_PROPS,
  type DocumentNode,
  type InlineNode,
  nodeSize,
} from "../../src/l0-model/index.ts";
import { commitSelectionWrite } from "../../src/l2-selection/index.ts";
import { type CommandParams, executeCommand } from "../../src/l3-commands/index.ts";
import type { EngineStateSnapshot } from "../../src/l4-arbitration/index.ts";
import { getStepMap, Mapping } from "../../src/l5-step/index.ts";
import { layoutDocument } from "../../src/l8-layout/index.ts";
import { compareIncrementalVsColdLayout } from "../../src/l8-layout/perf-harness.ts";

type EditOpKind =
  "insert_text" | "enter_key" | "delete_backward" | "insert_section_break" | "insert_page_number";

interface RandomEditOp {
  readonly kind: EditOpKind;
  readonly cursorRatio: number;
  readonly text: string;
}

function collectSafeTextPositions(doc: DocumentNode): readonly number[] {
  const positions: number[] = [];
  let cursor = 0;

  for (const block of doc.children) {
    const bSize = nodeSize(block);
    if (block.kind === "paragraph") {
      // Valid caret offsets inside paragraph content: [open+1 .. open+bSize-1]
      const start = cursor + 1;
      const end = cursor + bSize - 1;
      positions.push(start);
      if (end > start) {
        positions.push(Math.floor((start + end) / 2));
        positions.push(end);
      }
    }
    cursor += bSize;
  }

  return positions.length > 0 ? positions : [Math.min(1, contentSize(doc))];
}

function buildGeneratedMultiPageDoc(
  seedParagraphs: readonly {
    readonly text: string;
    readonly hasFloat: boolean;
    readonly hasPageFields: boolean;
    readonly hasBidi: boolean;
    readonly hasList: boolean;
  }[],
  includeSpanTable: boolean,
  includeSectionBreak: boolean,
): DocumentNode {
  const blocks: BlockNode[] = [];
  const filler =
    "Incremental pagination equivalence check across multiple blocks and wrapped lines. ".repeat(3);

  for (let i = 0; i < seedParagraphs.length; i += 1) {
    const spec = seedParagraphs[i]!;
    if (includeSectionBreak && i === Math.floor(seedParagraphs.length / 2)) {
      blocks.push(
        createParagraph(
          [],
          {
            sectionProps: {
              ...DEFAULT_SECTION_PROPS,
              sectionType: "nextPage",
              pageNumberStart: 1,
            },
          },
          `pbt_sec_${i}`,
        ),
      );
    }

    const inlines: InlineNode[] = [];
    if (spec.hasPageFields) {
      inlines.push(
        createText("P", [], `pbt_pf_a_${i}`),
        createAtom("page_number", {}, [], `pbt_pg_${i}`),
        createText("/", [], `pbt_pf_b_${i}`),
        createAtom("num_pages", {}, [], `pbt_np_${i}`),
        createText(" ", [], `pbt_pf_c_${i}`),
      );
    }

    const bidiSnippet = spec.hasBidi ? " مرحبا 2026 שלום " : " ";
    inlines.push(createText(`${spec.text}${bidiSnippet}${filler}`, [], `pbt_txt_${i}`));

    blocks.push(
      createParagraph(
        inlines,
        {
          ...(spec.hasList ? { listNumId: 1 } : {}),
          ...(spec.hasFloat
            ? {
                floatingObstacles: [
                  {
                    id: `pbt_fl_${i}`,
                    width: 96,
                    height: 36,
                    offsetY: (i % 3) * 4,
                  },
                ],
              }
            : {}),
        },
        `pbt_p_${i}`,
      ),
    );

    if (includeSpanTable && i === 3) {
      blocks.push(
        createTable(
          [
            createTableRow(
              [
                createTableCell(
                  [createParagraph([createText("H1", ["bold"], "pbt_th0_t")], {}, "pbt_th0_p")],
                  { widthPct: 40 },
                  "pbt_th0",
                ),
                createTableCell(
                  [
                    createParagraph(
                      [createText("H2-Span", ["bold"], "pbt_th1_t")],
                      {},
                      "pbt_th1_p",
                    ),
                  ],
                  { colSpan: 2, widthPct: 60 },
                  "pbt_th1",
                ),
              ],
              { isHeader: true },
              "pbt_tr0",
            ),
            createTableRow(
              [
                createTableCell(
                  [createParagraph([createText("RowSpan", [], "pbt_td0_t")], {}, "pbt_td0_p")],
                  { rowSpan: 2, widthPct: 40 },
                  "pbt_td0",
                ),
                createTableCell(
                  [createParagraph([createText("A1", [], "pbt_td1_t")], {}, "pbt_td1_p")],
                  { widthPct: 30 },
                  "pbt_td1",
                ),
                createTableCell(
                  [createParagraph([createText("B1", [], "pbt_td2_t")], {}, "pbt_td2_p")],
                  { widthPct: 30 },
                  "pbt_td2",
                ),
              ],
              {},
              "pbt_tr1",
            ),
            createTableRow(
              [
                createTableCell(
                  [createParagraph([createText("A2", [], "pbt_td3_t")], {}, "pbt_td3_p")],
                  { widthPct: 30 },
                  "pbt_td3",
                ),
                createTableCell(
                  [createParagraph([createText("B2", [], "pbt_td4_t")], {}, "pbt_td4_p")],
                  { widthPct: 30 },
                  "pbt_td4",
                ),
              ],
              {},
              "pbt_tr2",
            ),
          ],
          {},
          "pbt_tbl",
        ),
      );
    }
  }

  return createDocument(blocks, { sectionProps: DEFAULT_SECTION_PROPS }, "pbt_equiv_doc");
}

const arbParagraphSpec = fc.record({
  text: fc.stringMatching(/^[A-Za-z0-9 ]{4,24}$/),
  hasFloat: fc.boolean(),
  hasPageFields: fc.boolean(),
  hasBidi: fc.boolean(),
  hasList: fc.boolean(),
});

const arbEditOp: fc.Arbitrary<RandomEditOp> = fc.record({
  kind: fc.constantFrom<EditOpKind>(
    "insert_text",
    "enter_key",
    "delete_backward",
    "insert_section_break",
    "insert_page_number",
  ),
  cursorRatio: fc.double({ min: 0, max: 1, noNaN: true }),
  text: fc.stringMatching(/^[A-Za-z0-9]{1,8}$/),
});

const DST_RUNS = Number(process.env.DST_RUNS ?? 80);
const INCREMENTAL_PBT_RUNS = Math.max(25, Math.floor(DST_RUNS / 2));
// Scale the vitest timeout with DST_RUNS so high-iteration deep runs (e.g. 2500) never false-timeout.
const INCREMENTAL_PBT_TIMEOUT_MS = Math.max(5_000, DST_RUNS * 40);

describe("Incremental vs Cold Layout Equivalence Oracle (PBT)", () => {
  it(
    "matches fresh cold layoutDocument(doc, null, null) 100% after every randomized L3/L5 edit",
    async () => {
      await fc.assert(
        fc.property(
          fc.array(arbParagraphSpec, { minLength: 10, maxLength: 18 }),
          fc.boolean(),
          fc.boolean(),
          fc.array(arbEditOp, { minLength: 5, maxLength: 12 }),
          (paraSpecs, includeSpanTable, includeSectionBreak, ops) => {
            const initialDoc = buildGeneratedMultiPageDoc(
              paraSpecs,
              includeSpanTable,
              includeSectionBreak,
            );
            let state: EngineStateSnapshot = {
              doc: initialDoc,
              annotations: [],
              selection: commitSelectionWrite(initialDoc, { kind: "text", anchor: 1, head: 1 }),
              revision: 0,
            };
            let prevLayout = layoutDocument(state.doc, null, null);

            for (let stepIdx = 0; stepIdx < ops.length; stepIdx += 1) {
              const op = ops[stepIdx]!;
              const safePositions = collectSafeTextPositions(state.doc);
              const chosenIdx = Math.min(
                safePositions.length - 1,
                Math.floor(op.cursorRatio * safePositions.length),
              );
              const pos = safePositions[chosenIdx]!;
              const caretState: EngineStateSnapshot = {
                ...state,
                selection: commitSelectionWrite(state.doc, {
                  kind: "text",
                  anchor: pos,
                  head: pos,
                }),
              };

              const params: CommandParams =
                op.kind === "insert_text"
                  ? { text: op.text }
                  : op.kind === "insert_section_break"
                    ? { sectionType: "nextPage" }
                    : undefined;

              const outcome = executeCommand(caretState, op.kind, params);
              if (outcome.status !== "executed") {
                continue;
              }

              state = outcome.nextState;
              const mapping = new Mapping(outcome.transaction.steps.map((s) => getStepMap(s)));
              const incrementalLayout = layoutDocument(state.doc, prevLayout, mapping);
              const report = compareIncrementalVsColdLayout(state.doc, incrementalLayout);

              if (!report.equivalent) {
                throw new Error(
                  `Incremental layout diverged from cold at op[${stepIdx}]=${op.kind} pos=${pos}: ` +
                    JSON.stringify(report.discrepancies.slice(0, 5)),
                );
              }

              prevLayout = incrementalLayout;
            }
          },
        ),
        { numRuns: INCREMENTAL_PBT_RUNS },
      );
    },
    INCREMENTAL_PBT_TIMEOUT_MS,
  );
});
