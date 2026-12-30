import { describe, expect, it } from "vitest";
import {
  createAtom,
  createDocument,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  nodeSize,
  type TableNode,
} from "../../src/l0-model/index.ts";
import { layoutDocument } from "../../src/l8-layout/index.ts";
import {
  type PaginateTableGridResult,
  paginateTableGrid,
  resolveTableGrid,
  type SplitCellBorderClosurePolicy,
  serializeTableGridBreakKey,
  type TableGridBreakToken,
  type TableInlineFragmentBox,
} from "../../src/l8-layout/table-grid.ts";

function paginateWholeTable(
  table: TableNode,
  tableOpenPos: number,
  availableWidth: number,
  pageHeight: number,
  policy: SplitCellBorderClosurePolicy = "close_at_page_break",
  maxPages = 200,
): readonly PaginateTableGridResult[] {
  const grid = resolveTableGrid(table, tableOpenPos, availableWidth);
  const pages: PaginateTableGridResult[] = [];
  let token: TableGridBreakToken | null = null;

  for (let p = 0; p < maxPages; p += 1) {
    const res = paginateTableGrid(grid, {
      tableBlockIndex: 0,
      xStart: 56,
      cursorY: 56,
      bodyBottom: 56 + pageHeight,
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
  return pages;
}

function collectExpectedTextTokens(
  table: TableNode,
  tableOpenPos: number,
): readonly { readonly posFrom: number; readonly posTo: number; readonly text: string }[] {
  const expected: { posFrom: number; posTo: number; text: string }[] = [];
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
              expected.push({
                posFrom: cursor,
                posTo: cursor + child.text.length,
                text: child.text,
              });
              cursor += child.text.length;
            } else {
              cursor += 1;
            }
          }
        } else if (block.kind === "table") {
          expected.push(...collectExpectedTextTokens(block, blockPos));
        }
        blockPos += nodeSize(block);
      }
      cellPos += nodeSize(cell);
    }
    rowPos += nodeSize(row);
  }
  return expected;
}

function collectNonHeaderTextFragments(
  pages: readonly PaginateTableGridResult[],
): readonly TableInlineFragmentBox[] {
  const frags: TableInlineFragmentBox[] = [];
  for (const page of pages) {
    for (const line of page.lines) {
      if (line.isRepeatedTableHeader) continue;
      for (const f of line.fragments) {
        if (f.kind === "text") frags.push(f);
      }
    }
  }
  return frags;
}

describe("Track 2B: Cross-page rowSpan/colSpan table grid & pagination", () => {
  it("resolves colSpan=2 + rowSpan=3 L-shaped and checkerboard merged grids without occupancy conflicts", () => {
    // Row 0: A(c=0, r=0..2, rowSpan=3), B(c=1..2, colSpan=2)
    // Row 1: C(c=1, rowSpan=2), D(c=2)
    // Row 2: E(c=2)
    const tbl = createTable(
      [
        createTableRow(
          [
            createTableCell(
              [createParagraph([createText("A")])],
              { rowSpan: 3, widthPct: 20 },
              "cA",
            ),
            createTableCell([createParagraph([createText("B")])], { colSpan: 2 }, "cB"),
          ],
          {},
          "r0",
        ),
        createTableRow(
          [
            createTableCell(
              [createParagraph([createText("C")])],
              { rowSpan: 2, widthPct: 30 },
              "cC",
            ),
            createTableCell([createParagraph([createText("D")])], {}, "cD"),
          ],
          {},
          "r1",
        ),
        createTableRow([createTableCell([createParagraph([createText("E")])], {}, "cE")], {}, "r2"),
      ],
      {},
      "tbl_lshape",
    );

    const grid = resolveTableGrid(tbl, 0, 500);
    expect(grid.numRows).toBe(3);
    expect(grid.numCols).toBe(3);
    expect(grid.colWidths.reduce((a, b) => a + b, 0)).toBeCloseTo(500, 6);
    expect(grid.colWidths[0]).toBeCloseTo(100, 6);
    expect(grid.colWidths[1]).toBeCloseTo(150, 6);
    expect(grid.colWidths[2]).toBeCloseTo(250, 6);

    const byId = new Map(grid.cells.map((c) => [c.cell.id, c]));
    expect(byId.get("cA")).toMatchObject({
      originRow: 0,
      endRowExclusive: 3,
      gridCol: 0,
      colSpan: 1,
      effectiveRowSpan: 3,
      xOffset: 0,
      width: 100,
    });
    expect(byId.get("cB")).toMatchObject({
      originRow: 0,
      endRowExclusive: 1,
      gridCol: 1,
      colSpan: 2,
      effectiveRowSpan: 1,
      xOffset: 100,
      width: 400,
    });
    expect(byId.get("cC")).toMatchObject({
      originRow: 1,
      endRowExclusive: 3,
      gridCol: 1,
      colSpan: 1,
      effectiveRowSpan: 2,
      xOffset: 100,
      width: 150,
    });
    expect(byId.get("cD")).toMatchObject({ originRow: 1, gridCol: 2, xOffset: 250, width: 250 });
    expect(byId.get("cE")).toMatchObject({ originRow: 2, gridCol: 2, xOffset: 250, width: 250 });

    // Verify every (r, c) slot in the 3x3 occupancy matrix maps to the exact owner
    expect(grid.occupancy[0]!.map((c) => c?.cell.id)).toEqual(["cA", "cB", "cB"]);
    expect(grid.occupancy[1]!.map((c) => c?.cell.id)).toEqual(["cA", "cC", "cD"]);
    expect(grid.occupancy[2]!.map((c) => c?.cell.id)).toEqual(["cA", "cC", "cE"]);
  });

  it("splits across the middle of a rowSpan=3 cell across pages with border closure and 100% token conservation", () => {
    // Cell (0,0) has rowSpan=3 and 3 distinct paragraphs (3 lines);
    // Page budget = 70px -> fits rows 0..1 (32+32=64px <= 70px), row 2 overflows to page 2!
    const tbl = createTable(
      [
        createTableRow(
          [
            createTableCell(
              [
                createParagraph([createText("SpanLine1")]),
                createParagraph([createText("SpanLine2")]),
                createParagraph([createText("SpanLine3")]),
              ],
              { rowSpan: 3 },
              "span_0_0",
            ),
            createTableCell([createParagraph([createText("R0C1")])], {}, "r0_c1"),
          ],
          {},
          "r0",
        ),
        createTableRow(
          [createTableCell([createParagraph([createText("R1C1")])], {}, "r1_c1")],
          {},
          "r1",
        ),
        createTableRow(
          [createTableCell([createParagraph([createText("R2C1")])], {}, "r2_c1")],
          {},
          "r2",
        ),
      ],
      {},
      "tbl_split_rowspan",
    );

    // Default policy: Word-compatible "close_at_page_break"
    const pagesClosed = paginateWholeTable(tbl, 0, 400, 70, "close_at_page_break");
    expect(pagesClosed.length).toBe(2);

    const p1Span = pagesClosed[0]!.cells.find((c) => c.cellId === "span_0_0")!;
    const p2Span = pagesClosed[1]!.cells.find((c) => c.cellId === "span_0_0")!;
    expect(p1Span).toBeDefined();
    expect(p2Span).toBeDefined();

    expect(p1Span.sliceStartRow).toBe(0);
    expect(p1Span.sliceEndRowExclusive).toBe(2);
    expect(p1Span.continuesOnNextPage).toBe(true);
    expect(p1Span.isContinuationFromPrevPage).toBe(false);
    expect(p1Span.borders).toEqual({
      topClosed: true,
      bottomClosed: true,
      leftClosed: true,
      rightClosed: true,
    });

    expect(p2Span.sliceStartRow).toBe(2);
    expect(p2Span.sliceEndRowExclusive).toBe(3);
    expect(p2Span.gridCol).toBe(0);
    expect(p2Span.isContinuationFromPrevPage).toBe(true);
    expect(p2Span.continuesOnNextPage).toBe(false);
    expect(p2Span.borders).toEqual({
      topClosed: true,
      bottomClosed: true,
      leftClosed: true,
      rightClosed: true,
    });

    // Exact line partition with zero duplicate or dropped lines
    expect(p1Span.consumedLineStart).toBe(0);
    expect(p1Span.consumedLineEnd).toBe(p2Span.consumedLineStart);
    expect(p2Span.consumedLineEnd).toBe(3);
    expect(pagesClosed[0]!.outgoingToken?.nextGridRow).toBe(2);
    expect(pagesClosed[0]!.outgoingToken?.cellLineOffsets.span_0_0).toBe(p1Span.consumedLineEnd);

    // Also verify "open_seam" border policy sets bottomClosed: false on p1 and topClosed: false on p2
    const pagesOpen = paginateWholeTable(tbl, 0, 400, 70, "open_seam");
    const p1Open = pagesOpen[0]!.cells.find((c) => c.cellId === "span_0_0")!;
    const p2Open = pagesOpen[1]!.cells.find((c) => c.cellId === "span_0_0")!;
    expect(p1Open.borders.bottomClosed).toBe(false);
    expect(p1Open.borders.topClosed).toBe(true);
    expect(p2Open.borders.topClosed).toBe(false);
    expect(p2Open.borders.bottomClosed).toBe(true);

    // 100% token conservation across all pages with zero duplicates
    const expectedTokens = collectExpectedTextTokens(tbl, 0);
    const actualFrags = collectNonHeaderTextFragments(pagesClosed);
    const expectedByPos = new Map(expectedTokens.map((t) => [`${t.posFrom}:${t.posTo}`, t.text]));
    const seenKeys = new Set<string>();
    for (const f of actualFrags) {
      const k = `${f.posFrom}:${f.posTo}`;
      expect(seenKeys.has(k)).toBe(false);
      seenKeys.add(k);
      expect(expectedByPos.get(k)).toBe(f.text);
    }
    expect(seenKeys.size).toBe(expectedByPos.size);
  });

  it("repeats multi-row merged headers on continuation pages and skips repeat if header >= page budget", () => {
    const tbl = createTable(
      [
        createTableRow(
          [
            createTableCell([createParagraph([createText("Group")])], { rowSpan: 2 }, "hdr_grp"),
            createTableCell([createParagraph([createText("Metrics")])], { colSpan: 2 }, "hdr_met"),
          ],
          { isHeader: true },
          "h0",
        ),
        createTableRow(
          [
            createTableCell([createParagraph([createText("Q1")])], {}, "hdr_q1"),
            createTableCell([createParagraph([createText("Q2")])], {}, "hdr_q2"),
          ],
          { isHeader: true },
          "h1",
        ),
        createTableRow(
          [
            createTableCell([createParagraph([createText("Alpha")])], {}, "b0_0"),
            createTableCell([createParagraph([createText("10")])], {}, "b0_1"),
            createTableCell([createParagraph([createText("20")])], {}, "b0_2"),
          ],
          {},
          "b0",
        ),
        createTableRow(
          [
            createTableCell([createParagraph([createText("Beta")])], {}, "b1_0"),
            createTableCell([createParagraph([createText("30")])], {}, "b1_1"),
            createTableCell([createParagraph([createText("40")])], {}, "b1_2"),
          ],
          {},
          "b1",
        ),
      ],
      {},
      "tbl_multi_hdr",
    );

    const grid = resolveTableGrid(tbl, 0, 420);
    expect(grid.headerRowCount).toBe(2);

    // Page height 105px fits 3 rows (96px): page 1 gets h0+h1+b0, page 2 gets repeated h0+h1 + b1
    const pages = paginateWholeTable(tbl, 0, 420, 105);
    expect(pages.length).toBe(2);

    const p2RepeatedCells = pages[1]!.cells.filter((c) => c.isRepeatedTableHeader);
    expect(p2RepeatedCells.map((c) => c.cellId)).toEqual([
      "hdr_grp",
      "hdr_met",
      "hdr_q1",
      "hdr_q2",
    ]);
    for (const rc of p2RepeatedCells) {
      expect(rc.borders).toEqual({
        topClosed: true,
        bottomClosed: true,
        leftClosed: true,
        rightClosed: true,
      });
    }
    expect(pages[1]!.lines.some((l) => l.isRepeatedTableHeader === true)).toBe(true);

    // When page height (64px) cannot fit header (64px) + at least 1 body row (32px), skip repeated header!
    const tightPages = paginateWholeTable(tbl, 0, 420, 64);
    expect(tightPages.length).toBeGreaterThanOrEqual(2);
    for (let p = 1; p < tightPages.length; p += 1) {
      expect(tightPages[p]!.cells.some((c) => c.isRepeatedTableHeader)).toBe(false);
    }

    // All-header table caps headerRowCount strictly below table.children.length
    const allHdrTable = createTable(
      [
        createTableRow([createTableCell([createParagraph([createText("H1")])])], {
          isHeader: true,
        }),
        createTableRow([createTableCell([createParagraph([createText("H2")])])], {
          isHeader: true,
        }),
      ],
      {},
      "tbl_all_hdr",
    );
    const allHdrGrid = resolveTableGrid(allHdrTable, 0, 300);
    expect(allHdrGrid.headerRowCount).toBeLessThan(allHdrTable.children.length);
  });

  it("splits an oversized 40-line cell taller than 1 page at line granularity with strict forward progress", () => {
    const fortyParagraphs = Array.from({ length: 40 }, (_, i) =>
      createParagraph([createText(`Line_${String(i + 1).padStart(2, "0")}`)], {}, `p_${i}`),
    );
    const tbl = createTable(
      [
        createTableRow(
          [
            createTableCell(fortyParagraphs, {}, "tall_cell"),
            createTableCell([createParagraph([createText("ShortSibling")])], {}, "short_cell"),
          ],
          {},
          "tall_row",
        ),
      ],
      {},
      "tbl_oversized",
    );

    const pageHeight = 160; // fits (160 - 8) / 24 = 6 lines per page
    const pages = paginateWholeTable(tbl, 0, 400, pageHeight);
    expect(pages.length).toBeGreaterThanOrEqual(7);

    let prevOffset = 0;
    const seenBreakKeys = new Set<string>();
    for (let p = 0; p < pages.length; p += 1) {
      const res = pages[p]!;
      expect(res.consumedHeight).toBeLessThanOrEqual(pageHeight);
      expect(seenBreakKeys.has(res.breakKeyFragment)).toBe(false);
      seenBreakKeys.add(res.breakKeyFragment);

      const tallBox = res.cells.find((c) => c.cellId === "tall_cell")!;
      expect(tallBox.consumedLineStart).toBe(prevOffset);
      expect(tallBox.consumedLineEnd).toBeGreaterThan(prevOffset);
      prevOffset = tallBox.consumedLineEnd;

      if (p < pages.length - 1) {
        expect(res.outgoingToken?.nextGridRow).toBe(0);
        expect(tallBox.continuesOnNextPage).toBe(true);
        expect(res.breakKeyFragment).toBe(serializeTableGridBreakKey(res.outgoingToken));
      } else {
        expect(res.outgoingToken).toBeNull();
        expect(tallBox.continuesOnNextPage).toBe(false);
        expect(res.breakKeyFragment).toBe("done");
      }
    }

    expect(prevOffset).toBe(40);
    const textFrags = collectNonHeaderTextFragments(pages).map((f) => f.text);
    expect(textFrags.filter((t) => t === "ShortSibling")).toHaveLength(1);
    for (let i = 1; i <= 40; i += 1) {
      const label = `Line_${String(i).padStart(2, "0")}`;
      expect(textFrags.filter((t) => t === label)).toHaveLength(1);
    }
  });

  it("clamps overhanging rowSpan=99 on last row and normalizes invalid/non-finite spans without ghost rows", () => {
    const tbl = createTable(
      [
        createTableRow(
          [
            createTableCell(
              [createParagraph([createText("BadZero")])],
              { colSpan: 0, rowSpan: -5 },
              "c0",
            ),
            createTableCell(
              [createParagraph([createText("BadNaN")])],
              { colSpan: Number.NaN, rowSpan: Number.POSITIVE_INFINITY },
              "c1",
            ),
          ],
          {},
          "r0",
        ),
        createTableRow(
          [
            createTableCell([createParagraph([createText("Overhang")])], { rowSpan: 99 }, "c2"),
            createTableCell([createParagraph([createText("Tail")])], {}, "c3"),
          ],
          {},
          "r1",
        ),
      ],
      {},
      "tbl_clamp",
    );

    const grid = resolveTableGrid(tbl, 0, 300);
    expect(grid.numRows).toBe(2);
    expect(grid.occupancy.length).toBe(2);

    const byId = new Map(grid.cells.map((c) => [c.cell.id, c]));
    expect(byId.get("c0")).toMatchObject({ colSpan: 1, effectiveRowSpan: 1, endRowExclusive: 1 });
    expect(byId.get("c1")).toMatchObject({ colSpan: 1, effectiveRowSpan: 1, endRowExclusive: 1 });
    expect(byId.get("c2")).toMatchObject({ colSpan: 1, effectiveRowSpan: 1, endRowExclusive: 2 });

    const pages = paginateWholeTable(tbl, 0, 300, 200);
    expect(pages.length).toBe(1);
    expect(pages[0]!.outgoingToken).toBeNull();
  });

  it("preserves exact document token posFrom/posTo inside recursive nested tables", () => {
    const nested = createTable(
      [
        createTableRow([
          createTableCell([createParagraph([createText("InnerA")])], {}, "inA"),
          createTableCell([createParagraph([createText("InnerB")])], {}, "inB"),
        ]),
      ],
      {},
      "nested_tbl",
    );
    const outer = createTable(
      [
        createTableRow([
          createTableCell([createParagraph([createText("Outer")]), nested], {}, "outCell"),
        ]),
      ],
      {},
      "outer_tbl",
    );
    const doc = createDocument([outer]);
    expect(doc.children.length).toBe(1);

    const pages = paginateWholeTable(outer, 0, 400, 300);
    const expected = collectExpectedTextTokens(outer, 0);
    const actual = collectNonHeaderTextFragments(pages);

    expect(actual.map((f) => ({ posFrom: f.posFrom, posTo: f.posTo, text: f.text }))).toEqual(
      expected,
    );
  });

  it("D-1(a): does not duplicate tokens when {PAGE} widens from '9' to '10' across a split cell", () => {
    // Width chosen so `"A".repeat(20)` (170px) + `"9"` (18px) = 188px fits on 1 line (contentMaxWidth = 190px),
    // while `"A".repeat(20)` + `"10"` (25px) = 195px wraps onto 2 lines!
    const tbl = createTable(
      [
        createTableRow(
          [
            createTableCell(
              [
                createParagraph([createText("A".repeat(20)), createAtom("page_number")]),
                createParagraph([createText("SECOND_PARA")]),
              ],
              {},
              "c_widen",
            ),
          ],
          {},
          "r0",
        ),
      ],
      {},
      "tbl_d1a",
    );

    const grid = resolveTableGrid(tbl, 0, 202); // cell width 202 -> contentMaxWidth = 190
    // Page 1 (page "9"): fits 1 line (32px <= 40px), so para0 finishes on page 1 and para1 overflows
    const p1 = paginateTableGrid(grid, {
      tableBlockIndex: 0,
      xStart: 56,
      cursorY: 56,
      bodyBottom: 56 + 40,
      displayPageStr: "9",
      totalPagesStr: "20",
      incomingToken: null,
      pageHasPriorContent: false,
    });
    expect(p1.outgoingToken).not.toBeNull();

    // Page 2 (page "10"): resumes strictly after consumed token watermark
    const p2 = paginateTableGrid(grid, {
      tableBlockIndex: 0,
      xStart: 56,
      cursorY: 56,
      bodyBottom: 56 + 200,
      displayPageStr: "10",
      totalPagesStr: "20",
      incomingToken: p1.outgoingToken,
      pageHasPriorContent: false,
    });
    expect(p2.outgoingToken).toBeNull();

    const allFrags = [...p1.lines, ...p2.lines]
      .filter((l) => !l.isRepeatedTableHeader)
      .flatMap((l) => l.fragments);

    // Every single token position across both pages must appear once and only once
    const seenPositions = new Set<number>();
    for (const f of allFrags) {
      for (let pos = f.posFrom; pos < f.posTo; pos += 1) {
        expect(seenPositions.has(pos)).toBe(false);
        seenPositions.add(pos);
      }
    }
    // 20 ('A's) + 1 (page_number) + 11 ('SECOND_PARA') = 32 tokens total
    expect(seenPositions.size).toBe(32);
    expect(allFrags.filter((f) => f.kind === "page_number")).toHaveLength(1);
    expect(allFrags.some((f) => f.text === "SECOND_PARA")).toBe(true);
  });

  it("D-1(b): does not drop tokens when {PAGE} narrows from '10' to '1' across a split cell", () => {
    // With displayPageStr="10", `"A".repeat(20)` (170px) fits line 1 while `page_number` (25px) + `"TAIL"` wraps to line 2.
    // On page 2 with displayPageStr="1" (18px), full para WOULD fit on 1 line, so line-index resume would drop `page_number + "TAIL"`!
    const tbl = createTable(
      [
        createTableRow(
          [
            createTableCell(
              [
                createParagraph([
                  createText("A".repeat(20)),
                  createAtom("page_number"),
                  createText("TAIL"),
                ]),
              ],
              {},
              "c_narrow",
            ),
          ],
          {},
          "r0",
        ),
      ],
      {},
      "tbl_d1b",
    );

    const grid = resolveTableGrid(tbl, 0, 202); // contentMaxWidth = 190
    const p1 = paginateTableGrid(grid, {
      tableBlockIndex: 0,
      xStart: 56,
      cursorY: 56,
      bodyBottom: 56 + 40,
      displayPageStr: "10",
      totalPagesStr: "20",
      incomingToken: null,
      pageHasPriorContent: false,
    });
    expect(p1.outgoingToken).not.toBeNull();

    const p2 = paginateTableGrid(grid, {
      tableBlockIndex: 0,
      xStart: 56,
      cursorY: 56,
      bodyBottom: 56 + 200,
      displayPageStr: "1",
      totalPagesStr: "20",
      incomingToken: p1.outgoingToken,
      pageHasPriorContent: false,
    });
    expect(p2.outgoingToken).toBeNull();

    const allFrags = [...p1.lines, ...p2.lines]
      .filter((l) => !l.isRepeatedTableHeader)
      .flatMap((l) => l.fragments);

    const seenPositions = new Set<number>();
    for (const f of allFrags) {
      for (let pos = f.posFrom; pos < f.posTo; pos += 1) {
        expect(seenPositions.has(pos)).toBe(false);
        seenPositions.add(pos);
      }
    }
    // 20 ('A's) + 1 (page_number) + 4 ('TAIL') = 25 tokens total (zero dropped!)
    expect(seenPositions.size).toBe(25);
    expect(allFrags.filter((f) => f.kind === "page_number")).toHaveLength(1);
    const tailText = allFrags
      .filter((f) => f.kind === "text")
      .map((f) => f.text)
      .join("");
    expect(tailText).toBe(`${"A".repeat(20)}TAIL`);
  });

  it("D-2: defers whole table to next page instead of emitting an orphan header at page bottom when pageHasPriorContent is true", () => {
    const tbl = createTable(
      [
        createTableRow(
          [createTableCell([createParagraph([createText("HeaderCol")])], {}, "h0_c0")],
          { isHeader: true },
          "h0",
        ),
        createTableRow(
          [createTableCell([createParagraph([createText("BodyRow1")])], {}, "b0_c0")],
          {},
          "b0",
        ),
        createTableRow(
          [createTableCell([createParagraph([createText("BodyRow2")])], {}, "b1_c0")],
          {},
          "b1",
        ),
      ],
      {},
      "tbl_orphan_hdr",
    );

    const grid = resolveTableGrid(tbl, 0, 300);
    // Remaining budget = 40px: fits header row (32px) alone, but NOT header + body row (64px)
    const p1 = paginateTableGrid(grid, {
      tableBlockIndex: 2,
      xStart: 56,
      cursorY: 500,
      bodyBottom: 540,
      incomingToken: null,
      pageHasPriorContent: true,
    });

    expect(p1.lines).toHaveLength(0);
    expect(p1.cells).toHaveLength(0);
    expect(p1.consumedHeight).toBe(0);
    expect(p1.outgoingToken).not.toBeNull();
    expect(p1.outgoingToken?.nextGridRow).toBe(0);

    // Next fresh page (`pageHasPriorContent: false`) renders header + body together!
    const p2 = paginateTableGrid(grid, {
      tableBlockIndex: 2,
      xStart: 56,
      cursorY: 56,
      bodyBottom: 56 + 200,
      incomingToken: p1.outgoingToken,
      pageHasPriorContent: false,
    });
    expect(p2.outgoingToken).toBeNull();
    expect(p2.cells.map((c) => c.cellId)).toEqual(["h0_c0", "b0_c0", "b1_c0"]);

    // When `pageHasPriorContent: false` on a tiny 40px page, still makes forward progress (no infinite loop)
    const tinyP1 = paginateTableGrid(grid, {
      tableBlockIndex: 2,
      xStart: 56,
      cursorY: 56,
      bodyBottom: 56 + 40,
      incomingToken: null,
      pageHasPriorContent: false,
    });
    expect(tinyP1.cells.length).toBeGreaterThan(0);
    expect(tinyP1.outgoingToken?.nextGridRow).toBe(1);
  });

  it("Round 3 E2E: layoutDocument paginates rowSpan/colSpan tables across pages and populates PageBox.tableCells", () => {
    const tbl = createTable(
      [
        createTableRow(
          [
            createTableCell(
              [
                createParagraph([createText("SpanA")]),
                createParagraph([createText("SpanB")]),
                createParagraph([createText("SpanC")]),
              ],
              { rowSpan: 3 },
              "e2e_span",
            ),
            createTableCell([createParagraph([createText("R0")])], {}, "e2e_r0"),
          ],
          {},
          "er0",
        ),
        createTableRow(
          [createTableCell([createParagraph([createText("R1")])], {}, "e2e_r1")],
          {},
          "er1",
        ),
        createTableRow(
          [createTableCell([createParagraph([createText("R2")])], {}, "e2e_r2")],
          {},
          "er2",
        ),
      ],
      {},
      "e2e_tbl",
    );

    const doc = createDocument([tbl], {
      sectionProps: {
        sectionType: "nextPage",
        orientation: "portrait",
        pageWidth: 500,
        pageHeight: 170,
        marginTop: 50,
        marginBottom: 50,
        marginLeft: 50,
        marginRight: 50,
        columns: 1,
      },
    });

    const snap = layoutDocument(doc);
    expect(snap.pages.length).toBe(2);
    expect(
      snap.pages[0]!.tableCells?.some((c) => c.cellId === "e2e_span" && c.continuesOnNextPage),
    ).toBe(true);
    expect(
      snap.pages[1]!.tableCells?.some(
        (c) => c.cellId === "e2e_span" && c.isContinuationFromPrevPage,
      ),
    ).toBe(true);
  });
});
