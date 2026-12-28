import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TEST_IDS, toolbarBtnTestId } from "../host/test-ids.ts";
import { expect, test } from "./fixtures.ts";

test.describe("@deep Multi-Tab Failover, Codec Roundtrips, IME & HTML Paste", () => {
  test("3-tab concurrent sync, late-join SNAPSHOT, leader kill failover, and reload draft persistence @deep", async ({
    context,
    page: pageA,
    harness,
  }) => {
    await pageA.goto("/");
    await harness.waitForHarnessReady(pageA);
    const blankSeq = await harness.getRenderSeq(pageA);
    await pageA.getByTestId(TEST_IDS.btnNewBlank).click();
    await harness.waitForRenderBump(pageA, blankSeq);

    const pageB = await context.newPage();
    await pageB.goto("/");
    await harness.waitForHarnessReady(pageB);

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
        { timeout: 5_000 },
      )
      .toBe(true);

    // Interleaved edits on Tab A and Tab B
    const rectA = await pageA.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getCaretScreenRect("body", 1) ?? null,
    );
    expect(rectA, "Tab A must expose a body caret rect").not.toBeNull();
    await pageA.mouse.click(rectA!.left + 1, rectA!.top + rectA!.height / 2);
    await pageA.keyboard.type("AlphaEdit ");
    const rectB = await pageB.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getCaretScreenRect("body", 1) ?? null,
    );
    expect(rectB, "Tab B must expose a body caret rect").not.toBeNull();
    await pageB.mouse.click(rectB!.left + 1, rectB!.top + rectB!.height / 2);
    await pageB.keyboard.type("BetaEdit ");

    // Header subflow edit on Tab A
    const hdrA = await pageA.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getHeaderFooterBandScreenRect(0, "header") ?? null,
    );
    expect(hdrA, "Tab A must expose a header band screen rect").not.toBeNull();
    await pageA.mouse.dblclick(hdrA!.left + hdrA!.width / 2, hdrA!.top + hdrA!.height / 2);
    await expect(pageA.getByTestId(TEST_IDS.subflowBanner)).toBeVisible();
    await pageA.keyboard.type("FailoverHeader");
    await pageA.getByTestId(TEST_IDS.btnExitSubflow).click();

    // Select text and add comment annotation on Tab A via the real toolbar button
    await pageA.keyboard.press("ControlOrMeta+a");
    const addCommentA = pageA.getByTestId(toolbarBtnTestId("add_comment"));
    await expect(addCommentA).toBeEnabled();
    await addCommentA.click();
    await expect(pageA.getByTestId(TEST_IDS.inlineAnnotationBar)).toBeVisible();
    await pageA.getByTestId(TEST_IDS.inlineAnnotationInput).fill("CollabNote");
    const collabAnnSeq = await harness.getRenderSeq(pageA);
    await pageA.getByTestId(TEST_IDS.inlineAnnotationConfirm).click();
    await harness.waitForRenderBump(pageA, collabAnnSeq);
    await expect(pageA.locator('[data-testid^="annotation-card-"]').first()).toContainText(
      "CollabNote",
    );

    // Late-joining Tab C receives full SNAPSHOT (body + header)
    const pageC = await context.newPage();
    await pageC.goto("/");
    await harness.waitForHarnessReady(pageC);

    await expect
      .poll(
        async () => {
          const [bodyA, bodyC, hdrC] = await Promise.all([
            pageA.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
            pageC.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
            pageC.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("header") ?? ""),
          ]);
          return {
            bodyMatches:
              bodyA === bodyC && bodyC.includes("AlphaEdit") && bodyC.includes("BetaEdit"),
            headerSynced: hdrC.includes("FailoverHeader"),
          };
        },
        { timeout: 5_000, message: "Late-joining Tab C must receive full SNAPSHOT" },
      )
      .toEqual({ bodyMatches: true, headerSynced: true });

    // Identify Leader and close it to force failover
    const statusesBefore = await Promise.all([
      pageA.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getCollabStatus() ?? null),
      pageB.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getCollabStatus() ?? null),
      pageC.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getCollabStatus() ?? null),
    ]);
    const prevTerm = Math.max(...statusesBefore.map((s) => s?.term ?? 0));
    const tabs = [pageA, pageB, pageC];
    const leaderIdx = statusesBefore.findIndex((s) => s?.isLeader);
    const killIdx = Math.max(leaderIdx, 0);
    const leaderTab = tabs[killIdx]!;
    const survivors = tabs.filter((_, idx) => idx !== killIdx);
    const survivor1 = survivors[0]!;
    const survivor2 = survivors[1]!;

    await leaderTab.close();

    // Assert surviving tab promotes to Leader with incremented term
    await expect
      .poll(
        async () => {
          const [s1, s2] = await Promise.all([
            survivor1.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getCollabStatus() ?? null),
            survivor2.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getCollabStatus() ?? null),
          ]);
          const hasLeader = Boolean(s1?.isLeader || s2?.isLeader);
          const sameLeader = Boolean(s1?.leaderId && s1.leaderId === s2?.leaderId);
          const termBumped = Math.max(s1?.term ?? 0, s2?.term ?? 0) > prevTerm;
          return { hasLeader, sameLeader, termBumped };
        },
        { timeout: 8_000, message: "Survivor must promote to new Leader with incremented term" },
      )
      .toEqual({ hasLeader: true, sameLeader: true, termBumped: true });

    // Subsequent edits between surviving tabs continue converging
    const s1Rect = await survivor1.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getCaretScreenRect("body", 1) ?? null,
    );
    expect(s1Rect, "Survivor tab must expose a body caret rect").not.toBeNull();
    await survivor1.mouse.click(s1Rect!.left + 1, s1Rect!.top + s1Rect!.height / 2);
    await survivor1.keyboard.type("PostFailover ");

    await expect
      .poll(
        async () => {
          const [t1, t2] = await Promise.all([
            survivor1.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
            survivor2.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
          ]);
          return t1 === t2 && t1.includes("PostFailover");
        },
        { timeout: 4_000 },
      )
      .toBe(true);

    // Reload surviving tab and verify localStorage draft survives
    await survivor1.reload();
    await harness.waitForHarnessReady(survivor1);
    const persistedBody = await survivor1.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(persistedBody).toContain("PostFailover");

    await survivor2.close();
    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });

  test("remote OT edit during read-only time travel buffers in the host and converges after Return-to-Live @deep", async ({
    context,
    page: pageA,
    harness,
  }) => {
    await pageA.goto("/");
    await harness.waitForHarnessReady(pageA);
    const blankSeq = await harness.getRenderSeq(pageA);
    await pageA.getByTestId(TEST_IDS.btnNewBlank).click();
    await harness.waitForRenderBump(pageA, blankSeq);

    const pageB = await context.newPage();
    await pageB.goto("/");
    await harness.waitForHarnessReady(pageB);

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

    // Tab A types a local edit and converges to Tab B
    const caretA = await pageA.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getCaretScreenRect("body", 1) ?? null,
    );
    expect(caretA, "Tab A must expose a body caret rect").not.toBeNull();
    await pageA.mouse.click(caretA!.left + 1, caretA!.top + caretA!.height / 2);
    await pageA.keyboard.type("LOCALBASE ");
    await expect
      .poll(
        () => pageB.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
        { timeout: 4_000, message: "Tab B must receive Tab A's LOCALBASE edit" },
      )
      .toContain("LOCALBASE");

    // Tab A enters read-only time-travel scrubbing (Architecture Lab -> X-Ray -> Prev)
    await pageA.getByTestId(TEST_IDS.modeSwitchArchLab).click();
    await expect(pageA.getByTestId(TEST_IDS.xrayPanel)).toBeVisible();
    const ttFrames = await pageA.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getTimeTravelInfo?.().frameCount ?? 0,
    );
    expect(
      ttFrames,
      "Time travel must record at least baseline + local edit frames",
    ).toBeGreaterThanOrEqual(2);
    await pageA.getByTestId(TEST_IDS.timeTravelPrev).click();
    await expect(pageA.getByTestId(TEST_IDS.timeTravelReadOnlyBanner)).toBeVisible();
    expect(
      await pageA.evaluate(
        () => window.__DOC_ENGINE_HARNESS__?.getTimeTravelInfo?.().isScrubbingReadOnly ?? false,
      ),
    ).toBe(true);

    // Tab B edits while Tab A is read-only scrubbing
    const caretB = await pageB.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getCaretScreenRect("body", 1) ?? null,
    );
    expect(caretB, "Tab B must expose a body caret rect").not.toBeNull();
    await pageB.mouse.click(caretB!.left + 1, caretB!.top + caretB!.height / 2);
    await pageB.keyboard.type("REMOTEEDIT ");
    await expect
      .poll(
        () => pageB.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
        { timeout: 4_000, message: "Tab B must apply its own REMOTEEDIT locally" },
      )
      .toContain("REMOTEEDIT");

    // Tab A MUST buffer the remote OT packet instead of mutating the historical preview
    await expect
      .poll(
        () =>
          pageA.evaluate(
            () =>
              window.__DOC_ENGINE_HARNESS__?.getTimeTravelInfo?.().bufferedRemotePacketCount ?? 0,
          ),
        {
          timeout: 5_000,
          message: "Remote OT packet must be buffered while Tab A scrubs read-only",
        },
      )
      .toBeGreaterThan(0);

    const aDuringScrub = await pageA.evaluate(() => ({
      text: window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
      tt: window.__DOC_ENGINE_HARNESS__?.getTimeTravelInfo?.() ?? null,
    }));
    expect(aDuringScrub.text).not.toContain("REMOTEEDIT");
    expect(aDuringScrub.tt?.isScrubbingReadOnly).toBe(true);
    expect(aDuringScrub.tt?.bufferedRemotePacketCount ?? 0).toBeGreaterThan(0);

    // Return to live -> buffered remote packets replay cleanly and both tabs converge
    await pageA.getByTestId(TEST_IDS.timeTravelReturnLive).click();
    await expect(pageA.getByTestId(TEST_IDS.timeTravelReadOnlyBanner)).not.toBeVisible();

    await expect
      .poll(
        async () => {
          const [textA, textB, ttA] = await Promise.all([
            pageA.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
            pageB.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
            pageA.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getTimeTravelInfo?.() ?? null),
          ]);
          return {
            converged:
              textA === textB && textA.includes("LOCALBASE") && textA.includes("REMOTEEDIT"),
            buffered: ttA?.bufferedRemotePacketCount ?? -1,
            scrubbing: ttA?.isScrubbingReadOnly ?? true,
          };
        },
        {
          timeout: 6_000,
          message:
            "After Return-to-Live, Tab A must replay buffered remote OT and converge with Tab B",
        },
      )
      .toEqual({ converged: true, buffered: 0, scrubbing: false });

    await pageB.close();
    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });

  test("real browser download and upload roundtrips for .docjson and .md @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    const tplSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.templateSelect).selectOption("report");
    await harness.waitForRenderBump(page, tplSeq);

    const origBody = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    const origHeader = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("header") ?? "",
    );

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "doc-engine-e2e-codec-"));
    try {
      // .docjson download -> clear -> re-upload
      const [docJsonDownload] = await Promise.all([
        page.waitForEvent("download"),
        page.getByTestId(TEST_IDS.btnSaveDocJson).click(),
      ]);
      const docJsonPath = path.join(
        tmpDir,
        docJsonDownload.suggestedFilename() || "export.docjson",
      );
      await docJsonDownload.saveAs(docJsonPath);
      const docJsonRaw = fs.readFileSync(docJsonPath, "utf8");
      expect(() => JSON.parse(docJsonRaw) as unknown).not.toThrow();

      const clearSeq1 = await harness.getRenderSeq();
      await page.getByTestId(TEST_IDS.btnNewBlank).click();
      await harness.waitForRenderBump(page, clearSeq1);

      const uploadSeq1 = await harness.getRenderSeq();
      await page.locator(`[data-testid="${TEST_IDS.fileInputDocJson}"]`).setInputFiles(docJsonPath);
      await harness.waitForRenderBump(page, uploadSeq1);

      const restoredBodyJson = await page.evaluate(
        () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
      );
      const restoredHeaderJson = await page.evaluate(
        () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("header") ?? "",
      );
      expect(restoredBodyJson).toBe(origBody);
      expect(restoredHeaderJson).toBe(origHeader);

      // .md download -> clear -> re-upload
      const [mdDownload] = await Promise.all([
        page.waitForEvent("download"),
        page.getByTestId(TEST_IDS.btnExportMd).click(),
      ]);
      const mdPath = path.join(tmpDir, mdDownload.suggestedFilename() || "export.md");
      await mdDownload.saveAs(mdPath);
      const mdRaw = fs.readFileSync(mdPath, "utf8");
      expect(mdRaw.length).toBeGreaterThan(20);

      const clearSeq2 = await harness.getRenderSeq();
      await page.getByTestId(TEST_IDS.btnNewBlank).click();
      await harness.waitForRenderBump(page, clearSeq2);

      const uploadSeq2 = await harness.getRenderSeq();
      await page.locator(`[data-testid="${TEST_IDS.fileInputMd}"]`).setInputFiles(mdPath);
      await harness.waitForRenderBump(page, uploadSeq2);

      const restoredBodyMd = await page.evaluate(
        () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
      );
      expect(restoredBodyMd).toContain("Quarterly Architecture Summary");
      expect(restoredBodyMd).toContain("Metric");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });

  test("CJK IME composition commits once and rich HTML paste strips XSS while preserving structure @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    const clearSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.btnNewBlank).click();
    await harness.waitForRenderBump(page, clearSeq);

    await harness.probeClickAndVerify(page, "body", 1);

    // Dispatch Chromium IME lifecycle on focused <textarea>
    const imeSeq = await harness.getRenderSeq();
    await page.evaluate(() => {
      const ta = document.activeElement;
      if (!(ta instanceof HTMLTextAreaElement)) {
        throw new Error("Expected focused HTMLTextAreaElement for IME test");
      }
      ta.dispatchEvent(new CompositionEvent("compositionstart", { data: "" }));
      ta.value = "nihao";
      ta.dispatchEvent(new CompositionEvent("compositionupdate", { data: "nihao" }));
      ta.value = "你好";
      ta.dispatchEvent(new CompositionEvent("compositionupdate", { data: "你好" }));
      ta.dispatchEvent(new CompositionEvent("compositionend", { data: "你好" }));
    });
    await harness.waitForRenderBump(page, imeSeq);

    const textAfterIme = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    const occurrences = textAfterIme.split("你好").length - 1;
    expect(occurrences).toBe(1);

    // Dispatch rich HTML paste with XSS script payload
    const pasteSeq = await harness.getRenderSeq();
    await page.evaluate(() => {
      const ta = document.activeElement;
      if (!(ta instanceof HTMLTextAreaElement)) {
        throw new Error("Expected focused HTMLTextAreaElement for paste test");
      }
      const dt = new DataTransfer();
      dt.setData(
        "text/html",
        "<script>window.__xss=1</script><p><b>Rich</b> <i>HTML</i></p><table><tr><td>A1</td><td>B1</td></tr></table>",
      );
      dt.setData("text/plain", "Rich HTML A1 B1");
      const evt = new ClipboardEvent("paste", {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
      });
      ta.dispatchEvent(evt);
    });
    await harness.waitForRenderBump(page, pasteSeq);

    const postPaste = await page.evaluate(() => ({
      xss: (window as unknown as { __xss?: unknown }).__xss,
      body: window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    }));
    expect(postPaste.xss).toBeUndefined();
    expect(postPaste.body).toContain("Rich");
    expect(postPaste.body).toContain("HTML");
    expect(postPaste.body).toContain("A1");
    expect(postPaste.body).toContain("B1");

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });
});
