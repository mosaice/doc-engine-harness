import type { Page } from "@playwright/test";
import { TEST_IDS, toolbarBtnTestId } from "../host/test-ids.ts";
import { expect, test } from "./fixtures.ts";

// Edges of the scrollable editor stage keep caret-derived probes at least this far inside.
const STAGE_EDGE_INSET_PX = 8;
// Unique text anchor from the report template's table header row (used to derive the table's
// position in the flattened body text instead of hardcoding a document position bound).
const REPORT_TABLE_HEADER_ANCHOR_TEXT = "Q1 Target";

async function findVisibleCaretPosInViewport(
  page: Page,
  startPos: number,
  endPos: number,
): Promise<number | null> {
  return page.evaluate(
    ({ from, to, stageId }) => {
      const h = window.__DOC_ENGINE_HARNESS__;
      if (!h) return null;
      const stageEl = document.querySelector(`[data-testid="${stageId}"]`);
      const bounds = stageEl?.getBoundingClientRect() ?? {
        left: 0,
        top: 0,
        right: window.innerWidth,
        bottom: window.innerHeight,
      };
      for (let pos = from; pos <= to; pos += 1) {
        const rect = h.getCaretScreenRect("body", pos);
        if (
          rect &&
          rect.height > 4 &&
          rect.left >= bounds.left + 2 &&
          rect.left <= bounds.right - 4 &&
          rect.top >= bounds.top + 8 &&
          rect.top + rect.height <= bounds.bottom - 8
        ) {
          return pos;
        }
      }
      return null;
    },
    { from: startPos, to: endPos, stageId: TEST_IDS.editorStage },
  );
}

test.describe("@smoke Cross-Feature Roundtrip & 3-Way Triangle Invariant", () => {
  test("3-way click/type triangle on ASCII+CJK, table cell, and landscape page + header subflow + float drag undo + two-step PAGE delete @smoke", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    // Load report template (proportional text, 2D table, landscape section, header/footer subflows)
    const seq0 = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.templateSelect).selectOption("report");
    await harness.waitForRenderBump(page, seq0);

    // 1a. 3-Way Triangle on proportional ASCII + CJK text on Page 1
    await harness.scrollToPage(page, 0);
    const p1Pos = await findVisibleCaretPosInViewport(page, 2, 30);
    expect(p1Pos).not.toBeNull();
    await harness.probeClickAndVerify(page, "body", p1Pos!, { typeChar: "中文Z" });

    // 1b. 3-Way Triangle inside a REAL table cell (layout-derived probe, not a guessed position)
    const tableProbe = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getTableCellCaretProbe?.() ?? null,
    );
    expect(
      tableProbe,
      "Expected a layout-derived table-cell caret probe in the report template",
    ).not.toBeNull();
    const reportBodyText = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    const tableAnchorTextOffset = reportBodyText.indexOf(REPORT_TABLE_HEADER_ANCHOR_TEXT);
    expect(
      tableAnchorTextOffset,
      `Expected the report body text to contain the table header anchor "${REPORT_TABLE_HEADER_ANCHOR_TEXT}"`,
    ).toBeGreaterThan(-1);
    expect(tableProbe!.pos).toBeGreaterThanOrEqual(tableAnchorTextOffset);
    await harness.scrollToPage(page, tableProbe!.pageIndex);
    const visibleTableProbe = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getTableCellCaretProbe?.() ?? null,
    );
    expect(visibleTableProbe).not.toBeNull();
    const stageBounds = await page.evaluate(() => {
      const stage = document.querySelector<HTMLElement>('[data-testid="editor-stage"]');
      if (!stage) return null;
      const rect = stage.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    });
    expect(stageBounds, "Expected the editor stage to be mounted").not.toBeNull();
    expect(visibleTableProbe!.rect.top).toBeGreaterThanOrEqual(
      stageBounds!.top + STAGE_EDGE_INSET_PX,
    );
    expect(visibleTableProbe!.rect.top + visibleTableProbe!.rect.height).toBeLessThanOrEqual(
      stageBounds!.bottom - STAGE_EDGE_INSET_PX,
    );
    const tableClick = await harness.probeClickAndVerify(page, "body", visibleTableProbe!.pos, {
      typeChar: "Z",
    });
    expect(tableClick.actualSelectionAfterClick?.head).toBe(visibleTableProbe!.pos);

    // 1c. 3-Way Triangle on the Landscape section (last page of report)
    const pageCount = await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getPageCount() ?? 1);
    await harness.scrollToPage(page, pageCount - 1);
    const bodyLen = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body").length ?? 0,
    );
    const landscapePos = await findVisibleCaretPosInViewport(
      page,
      Math.max(1, bodyLen - 220),
      bodyLen + 200,
    );
    expect(landscapePos).not.toBeNull();
    await harness.probeClickAndVerify(page, "body", landscapePos!, { typeChar: "Z" });

    // 2. Header Subflow Double-Click -> Type -> Exit -> Persisted
    await harness.scrollToPage(page, 0);
    await page.evaluate((stageId) => {
      const stage = document.querySelector(`[data-testid="${stageId}"]`);
      if (stage) stage.scrollTop = 0;
    }, TEST_IDS.editorStage);
    await harness.waitForIdle();
    const headerBand = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getHeaderFooterBandScreenRect(0, "header") ?? null,
    );
    expect(headerBand).not.toBeNull();
    await page.mouse.dblclick(
      headerBand!.left + headerBand!.width / 2,
      headerBand!.top + headerBand!.height / 2,
    );
    await expect(page.getByTestId(TEST_IDS.subflowBanner)).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getActiveZone()))
      .toBe("header");

    const hdrSeq = await harness.getRenderSeq();
    await page.keyboard.type("LiveHeader");
    await harness.waitForRenderBump(page, hdrSeq);

    // Exit header subflow by double-clicking body caret area
    const bodyCaret = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getCaretScreenRect("body", 2) ?? null,
    );
    expect(bodyCaret, "Body caret must be available to exit the header subflow").not.toBeNull();
    await page.mouse.dblclick(bodyCaret!.left + 4, bodyCaret!.top + bodyCaret!.height / 2);
    await expect
      .poll(() => page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getActiveZone()))
      .toBe("body");

    const headerText = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("header") ?? "",
    );
    expect(headerText).toContain("LiveHeader");

    // 3. Float Box Drag + Single-Step Mod+Z Undo
    let floatBefore = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getFloatObstacleScreenRect(0) ?? null,
    );
    if (!floatBefore) {
      const fSeq = await harness.getRenderSeq();
      await page.getByTestId(toolbarBtnTestId("insert_floating_box")).click();
      await harness.waitForRenderBump(page, fSeq);
      floatBefore = await page.evaluate(
        () => window.__DOC_ENGINE_HARNESS__?.getFloatObstacleScreenRect(0) ?? null,
      );
    }
    expect(floatBefore, "Expected a floating obstacle box on Page 1").not.toBeNull();
    const startX = floatBefore!.left + floatBefore!.width / 2;
    const startY = floatBefore!.top + floatBefore!.height / 2;
    const dragSeq = await harness.getRenderSeq();
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 80, startY + 40, { steps: 6 });
    await page.mouse.up();
    await harness.waitForRenderBump(page, dragSeq);

    const floatAfter = await page.evaluate(
      (fid) => window.__DOC_ENGINE_HARNESS__?.getFloatObstacleScreenRect(0, fid) ?? null,
      floatBefore!.floatId,
    );
    expect(floatAfter, "Float box must still be reported after drag").not.toBeNull();
    const movedDist =
      Math.abs(floatAfter!.left - floatBefore!.left) + Math.abs(floatAfter!.top - floatBefore!.top);
    expect(movedDist).toBeGreaterThan(20);

    // Single-step Mod+Z Undo restores original float position
    const undoSeq = await harness.getRenderSeq();
    await page.keyboard.press("ControlOrMeta+z");
    await harness.waitForRenderBump(page, undoSeq);

    const floatRestored = await page.evaluate(
      (fid) => window.__DOC_ENGINE_HARNESS__?.getFloatObstacleScreenRect(0, fid) ?? null,
      floatBefore!.floatId,
    );
    expect(floatRestored, "Float box must be reported after undo").not.toBeNull();
    expect(Math.abs(floatRestored!.left - floatBefore!.left)).toBeLessThanOrEqual(3);
    expect(Math.abs(floatRestored!.top - floatBefore!.top)).toBeLessThanOrEqual(3);

    // 4. Dynamic {PAGE} Pill Two-Step Backspace Guard
    const p1Reset = await findVisibleCaretPosInViewport(page, 2, 20);
    expect(p1Reset).not.toBeNull();
    await harness.probeClickAndVerify(page, "body", p1Reset!);
    const insPageSeq = await harness.getRenderSeq();
    await page.getByTestId(toolbarBtnTestId("insert_page_number")).click();
    await harness.waitForRenderBump(page, insPageSeq);

    const selAfterInsert = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getSelectionSummary() ?? null,
    );
    expect(selAfterInsert).not.toBeNull();
    const posAfterAtom = selAfterInsert?.head ?? 0;

    // First Backspace: selects the {PAGE} atom (range of 1), does NOT delete it yet
    const bs1Seq = await harness.getRenderSeq();
    await page.keyboard.press("Backspace");
    await harness.waitForRenderBump(page, bs1Seq);

    const selAfterFirstBs = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getSelectionSummary() ?? null,
    );
    expect(selAfterFirstBs).not.toBeNull();
    expect(selAfterFirstBs?.anchor).not.toBe(selAfterFirstBs?.head);
    expect(Math.abs((selAfterFirstBs?.head ?? 0) - (selAfterFirstBs?.anchor ?? 0))).toBe(1);

    // Second Backspace: deletes the selected {PAGE} atom cleanly
    const bs2Seq = await harness.getRenderSeq();
    await page.keyboard.press("Backspace");
    await harness.waitForRenderBump(page, bs2Seq);

    const selAfterSecondBs = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getSelectionSummary() ?? null,
    );
    expect(selAfterSecondBs?.anchor).toBe(selAfterSecondBs?.head);
    expect(selAfterSecondBs?.head).toBe(posAfterAtom - 1);

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });
});
