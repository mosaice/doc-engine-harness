import { TEST_IDS } from "../host/test-ids.ts";
import { expect, test } from "./fixtures.ts";

test.describe("@smoke Multi-Tab Live OT Collaboration", () => {
  test("two real tabs converge body edits and header subflow edits live @smoke", async ({
    context,
    page: pageA,
    harness,
  }) => {
    await pageA.goto("/");
    await harness.waitForHarnessReady(pageA);
    await expect(pageA.getByTestId(TEST_IDS.syncStatusPill)).toBeVisible();

    // Start from clean blank document
    const blankSeq = await harness.getRenderSeq(pageA);
    await pageA.getByTestId(TEST_IDS.btnNewBlank).click();
    await harness.waitForRenderBump(pageA, blankSeq);

    // Open second real Chromium tab in the same BrowserContext
    const pageB = await context.newPage();
    await pageB.goto("/");
    await harness.waitForHarnessReady(pageB);
    await expect(pageB.getByTestId(TEST_IDS.syncStatusPill)).toBeVisible();

    // Wait for both tabs to connect to BroadcastChannel leader
    await expect
      .poll(
        async () => {
          const [a, b] = await Promise.all([
            pageA.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getCollabStatus() ?? null),
            pageB.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getCollabStatus() ?? null),
          ]);
          return Boolean(
            a?.leaderId &&
              b?.leaderId &&
              a.leaderId === b.leaderId &&
              a.mode === "LIVE" &&
              b.mode === "LIVE",
          );
        },
        {
          timeout: 5_000,
          message: "Waiting for Tab A and Tab B to share a BroadcastChannel leader",
        },
      )
      .toBe(true);

    // Focus body in Tab A and type "FromTabA "
    const caretA = await pageA.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getCaretScreenRect("body", 1) ?? null,
    );
    expect(caretA).not.toBeNull();
    if (caretA) {
      await pageA.mouse.click(caretA.left + 1, caretA.top + caretA.height / 2);
      await pageA.keyboard.type("FromTabA ");
    }

    // Focus body in Tab B and type "FromTabB"
    const caretB = await pageB.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getCaretScreenRect("body", 1) ?? null,
    );
    expect(caretB).not.toBeNull();
    if (caretB) {
      await pageB.mouse.click(caretB.left + 1, caretB.top + caretB.height / 2);
      await pageB.keyboard.type("FromTabB");
    }

    // Assert convergence in < 2s
    await expect
      .poll(
        async () => {
          const [textA, textB] = await Promise.all([
            pageA.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
            pageB.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
          ]);
          return {
            converged: textA === textB,
            hasA: textA.includes("FromTabA "),
            hasB: textA.includes("FromTabB"),
          };
        },
        { timeout: 2_000, message: "Body text must converge identically across Tab A and Tab B" },
      )
      .toEqual({ converged: true, hasA: true, hasB: true });

    // Edit Header subflow in Tab A and verify live convergence in Tab B
    const headerBandA = await pageA.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getHeaderFooterBandScreenRect(0, "header") ?? null,
    );
    expect(headerBandA).not.toBeNull();
    if (headerBandA) {
      await pageA.mouse.dblclick(
        headerBandA.left + headerBandA.width / 2,
        headerBandA.top + headerBandA.height / 2,
      );
      await expect(pageA.getByTestId(TEST_IDS.subflowBanner)).toBeVisible();
      await pageA.keyboard.type("SharedHeaderSync");

      await expect
        .poll(
          () =>
            pageB.evaluate(() =>
              (window.__DOC_ENGINE_HARNESS__?.getDocumentText("header") ?? "").includes(
                "SharedHeaderSync",
              ),
            ),
          { timeout: 2_000, message: "Header subflow edit must converge live to Tab B" },
        )
        .toBe(true);
    }

    await pageB.close();
    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });
});
