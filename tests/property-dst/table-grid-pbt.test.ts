import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  nodeSize,
  type TableCellNode,
  type TableNode,
  type TableRowNode,
} from "../../src/l0-model/index.ts";
import {
  type PaginateTableGridResult,
  paginateTableGrid,
  type RealizedTableCellBox,
  resolveTableGrid,
  type TableGridBreakToken,
} from "../../src/l8-layout/table-grid.ts";

interface SpecCell {
  readonly colSpan: number;
  readonly rowSpan: number;
  readonly paragraphs: readonly string[];
  readonly widthPct?: number;
}

interface SpecRow {
  readonly isHeader: boolean;
  readonly cells: readonly SpecCell[];
}

const arbSpecCell: fc.Arbitrary<SpecCell> = fc
  .record({
    colSpan: fc.integer({ min: 1, max: 3 }),
    rowSpan: fc.integer({ min: 1, max: 4 }),
    paragraphs: fc.array(fc.stringMatching(/^[A-Za-z0-9]{1,18}$/), { minLength: 1, maxLength: 4 }),
    widthPct: fc.option(fc.integer({ min: 10, max: 60 }), { nil: undefined }),
  })
  .map((rec) =>
    rec.widthPct !== undefined
      ? {
          colSpan: rec.colSpan,
          rowSpan: rec.rowSpan,
          paragraphs: rec.paragraphs,
          widthPct: rec.widthPct,
        }
      : {
          colSpan: rec.colSpan,
          rowSpan: rec.rowSpan,
          paragraphs: rec.paragraphs,
        },
  );

const arbSpecTable: fc.Arbitrary<{
  readonly rows: readonly SpecRow[];
  readonly availableWidth: number;
  readonly pageHeight: number;
  readonly policy: "close_at_page_break" | "open_seam";
}> = fc.record({
  rows: fc.array(
    fc.record({
      isHeader: fc.boolean(),
      cells: fc.array(arbSpecCell, { minLength: 1, maxLength: 4 }),
    }),
    { minLength: 1, maxLength: 8 },
  ),
  availableWidth: fc.integer({ min: 180, max: 600 }),
  pageHeight: fc.integer({ min: 48, max: 240 }),
  policy: fc.constantFrom("close_at_page_break" as const, "open_seam" as const),
});

function buildTableFromSpec(rows: readonly SpecRow[]): TableNode {
  let seq = 0;
  const tableRows: TableRowNode[] = rows.map((r, rIdx) => {
    const cells: TableCellNode[] = r.cells.map((c, cIdx) => {
      seq += 1;
      const paras = c.paragraphs.map((txt, pIdx) =>
        createParagraph([createText(txt, [], `t_${seq}_${pIdx}`)], {}, `p_${seq}_${pIdx}`),
      );
      return createTableCell(
        paras,
        {
          colSpan: c.colSpan,
          rowSpan: c.rowSpan,
          ...(c.widthPct !== undefined ? { widthPct: c.widthPct } : {}),
        },
        `cell_${rIdx}_${cIdx}_${seq}`,
      );
    });
    return createTableRow(cells, r.isHeader ? { isHeader: true } : {}, `row_${rIdx}`);
  });
  return createTable(tableRows, {}, "pbt_tbl");
}

function rectsOverlap(a: RealizedTableCellBox, b: RealizedTableCellBox): boolean {
  const eps = 1e-6;
  const xOverlap = a.x + eps < b.x + b.width && b.x + eps < a.x + a.width;
  const yOverlap = a.y + eps < b.y + b.height && b.y + eps < a.y + a.height;
  return xOverlap && yOverlap;
}

function expectedCellCharMap(table: TableNode, tableOpenPos: number): Map<number, string> {
  const byPos = new Map<number, string>();
  let rowPos = tableOpenPos + 1;
  for (const row of table.children) {
    let cellPos = rowPos + 1;
    for (const cell of row.children) {
      let blockPos = cellPos + 1;
      for (const block of cell.children) {
        if (block.kind === "paragraph") {
          let cursor = blockPos + 1;
          for (const child of block.children) {
            if (child.kind === "text") {
              for (let i = 0; i < child.text.length; i += 1) {
                byPos.set(cursor + i, child.text[i]!);
              }
              cursor += child.text.length;
            } else {
              cursor += 1;
            }
          }
        }
        blockPos += nodeSize(block);
      }
      cellPos += nodeSize(cell);
    }
    rowPos += nodeSize(row);
  }
  return byPos;
}

describe("Track 2B PBT: Randomized rowSpan/colSpan table pagination invariants", () => {
  it("always terminates in finite pages, never overlaps non-header cell boxes, and conserves all tokens 1-to-1", () => {
    fc.assert(
      fc.property(arbSpecTable, ({ rows, availableWidth, pageHeight, policy }) => {
        const table = buildTableFromSpec(rows);
        const tableOpenPos = 0;
        const grid = resolveTableGrid(table, tableOpenPos, availableWidth);

        // Grid-level invariants
        expect(grid.numRows).toBe(rows.length);
        expect(grid.headerRowCount).toBeLessThan(grid.numRows);
        expect(grid.colWidths.reduce((a, b) => a + b, 0)).toBeCloseTo(availableWidth, 4);
        for (const c of grid.cells) {
          expect(c.endRowExclusive).toBeLessThanOrEqual(grid.numRows);
        }

        // (a) Pagination must terminate in finite pages
        const MAX_PAGES = 300;
        const pages: PaginateTableGridResult[] = [];
        let token: TableGridBreakToken | null = null;
        for (let p = 0; p < MAX_PAGES; p += 1) {
          const res = paginateTableGrid(grid, {
            tableBlockIndex: 0,
            xStart: 40,
            cursorY: 40,
            bodyBottom: 40 + pageHeight,
            displayPageStr: String(p + 1),
            totalPagesStr: "?",
            incomingToken: token,
            pageHasPriorContent: false,
            splitCellBorderClosure: policy,
          });
          pages.push(res);
          token = res.outgoingToken;
          if (token === null) break;
        }
        expect(token).toBeNull();
        expect(pages.length).toBeGreaterThanOrEqual(1);
        expect(pages.length).toBeLessThan(MAX_PAGES);

        // (b) On every page, no two non-header RealizedTableCellBox rectangles overlap geometrically
        for (const page of pages) {
          const bodyCells = page.cells.filter((c) => !c.isRepeatedTableHeader);
          for (let i = 0; i < bodyCells.length; i += 1) {
            for (let j = i + 1; j < bodyCells.length; j += 1) {
              expect(rectsOverlap(bodyCells[i]!, bodyCells[j]!)).toBe(false);
            }
          }
        }

        // (c) Concatenating all non-repeated-header InlineFragmentBox ranges across all pages
        // reproduces every cell's exact token content 1-to-1 (zero drops, zero duplicates)
        const expected = expectedCellCharMap(table, tableOpenPos);
        const actual = new Map<number, string>();
        for (const page of pages) {
          for (const line of page.lines) {
            if (line.isRepeatedTableHeader) continue;
            for (const frag of line.fragments) {
              if (frag.kind !== "text") continue;
              expect(frag.posTo - frag.posFrom).toBe(frag.text.length);
              for (let i = 0; i < frag.text.length; i += 1) {
                const pos = frag.posFrom + i;
                // Zero duplicate token emissions
                expect(actual.has(pos)).toBe(false);
                actual.set(pos, frag.text[i]!);
              }
            }
          }
        }

        expect(actual.size).toBe(expected.size);
        for (const [pos, ch] of expected) {
          expect(actual.get(pos)).toBe(ch);
        }
      }),
      { numRuns: 150, seed: 20261228 },
    );
  });
});
