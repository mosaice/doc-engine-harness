import {
  heatmapCellTestId,
  overlayToggleTestId,
  TEST_IDS,
  toolbarBtnTestId,
  toolbarGroupTestId,
} from "../host/test-ids.ts";
import { expect, test } from "./fixtures.ts";

const TOOLBAR_LABELS_ZH: Readonly<Record<string, string>> = {
  undo: "撤销",
  redo: "重做",
  format_painter: "格式刷",
  heading_0: "正文",
  heading_1: "标题 1",
  heading_2: "标题 2",
  toggle_bold: "加粗",
  toggle_italic: "斜体",
  toggle_underline: "下划线",
  align_left: "左对齐",
  align_center: "居中",
  align_right: "右对齐",
  list_bullet: "无序列表",
  list_ordered: "有序列表",
  insert_table: "插入表格",
  insert_table_row: "下方加行",
  delete_table_row: "删除当前行",
  clear_table_cells: "清空单元格",
  insert_floating_box: "环绕图框",
  insert_section_break: "插入分节符",
  set_section_orientation: "切换横/竖版",
  insert_page_number: "当前页码 {PAGE}",
  insert_num_pages: "总页数 {NUMPAGES}",
  edit_header: "编辑页眉",
  edit_footer: "编辑页脚",
  add_comment: "添加批注",
  add_bookmark: "添加书签",
  crop_whitespace: "隐藏空白页边",
  revision_guard: "结构保护",
  read_only: "只读模式",
};

const GROUP_LABELS_ZH: ReadonlyArray<readonly [string, string]> = [
  ["history", "历史 / 剪贴板"],
  ["style", "文字样式"],
  ["paragraph", "段落"],
  ["table", "插入 · 表格"],
  ["layout", "插入 · 图框 / 分节"],
  ["fields", "动态域 · 页码"],
  ["subflows", "页眉 / 页脚"],
  ["review", "审阅与视图"],
];

test.describe("@deep UX Clarity, Hover Tooltips, Help Guide & Bilingual UI", () => {
  test("cold boot stays clean; grouped toolbar + every chrome control exposes a plain-language tooltip @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    // Cold boot: no modal / debug panel opened by default, subtle onboarding hint present
    await expect(page.getByTestId(TEST_IDS.helpGuideModal)).toHaveCount(0);
    await expect(page.getByTestId(TEST_IDS.annotationsPanel)).toHaveCount(0);
    await expect(page.getByTestId(TEST_IDS.xrayPanel)).toHaveCount(0);
    await expect(page.getByTestId(TEST_IDS.otLabContainer)).toHaveCount(0);
    await expect(page.getByTestId(TEST_IDS.onboardingHint)).toBeVisible();

    // Familiar grouped ribbon labels in Chinese (default locale)
    for (const [id, label] of GROUP_LABELS_ZH) {
      const groupLabel = page.getByTestId(toolbarGroupTestId(id));
      await expect(groupLabel).toBeVisible();
      await expect(groupLabel).toHaveText(label);
    }

    // Every toolbar button keeps its frozen test id, plain Chinese label and explanatory tooltip
    for (const [key, label] of Object.entries(TOOLBAR_LABELS_ZH)) {
      const btn = page.getByTestId(toolbarBtnTestId(key));
      await expect(btn).toBeVisible();
      await expect(btn).toHaveText(label);
    }

    const toolbarButtons = page.locator(`[data-testid="${TEST_IDS.editorToolbar}"] button`);
    const toolbarCount = await toolbarButtons.count();
    expect(toolbarCount).toBeGreaterThanOrEqual(30);
    for (let i = 0; i < toolbarCount; i += 1) {
      const btn = toolbarButtons.nth(i);
      const title = (await btn.getAttribute("title")) ?? "";
      const tipAttr = (await btn.getAttribute("data-tooltip")) ?? "";
      const aria = (await btn.getAttribute("aria-label")) ?? "";
      const name = (await btn.innerText()).trim();
      expect(title.length, `toolbar button "${name}" must explain itself in title`).toBeGreaterThan(
        6,
      );
      expect(tipAttr, `toolbar button "${name}" data-tooltip must mirror title`).toBe(title);
      expect(aria.length, `toolbar button "${name}" needs an aria-label`).toBeGreaterThan(6);
    }

    // Key capability tooltips actually explain the capability (not just repeat the label)
    const expectTitle = async (key: string, ...fragments: string[]) => {
      const title = (await page.getByTestId(toolbarBtnTestId(key)).getAttribute("title")) ?? "";
      for (const fragment of fragments) {
        expect(title, `${key} tooltip must mention "${fragment}"`).toContain(fragment);
      }
    };
    await expectTitle("format_painter", "单击", "双击");
    await expectTitle("insert_floating_box", "环绕", "拖动");
    await expectTitle("insert_section_break", "新节", "页眉页脚");
    await expectTitle("set_section_orientation", "纵向", "横向");
    await expectTitle("insert_page_number", "退格需按两次");
    await expectTitle("insert_num_pages", "总页数");
    await expectTitle("edit_header", "双击");
    await expectTitle("edit_footer", "双击");
    await expectTitle("crop_whitespace", "压缩", "不改正文");
    await expectTitle("revision_guard", "拦截", "结构");
    await expectTitle("read_only", "禁止编辑");
    await expectTitle("add_comment", "选中");
    await expectTitle("add_bookmark", "选中");
    await expectTitle("toggle_bold", "Ctrl/⌘+B");
    await expectTitle("undo", "Ctrl/⌘+Z");
    await expectTitle("redo", "Ctrl/⌘+Shift+Z", "Ctrl/⌘+Y");

    // Disabled-by-state buttons explain WHY instead of only showing a raw denial code
    const addRowBtn = page.getByTestId(toolbarBtnTestId("insert_table_row"));
    await expect(addRowBtn).toHaveAttribute("aria-disabled", "true");
    expect(await addRowBtn.getAttribute("title")).toContain("仅当光标在表格内");

    // Every top-bar control explains itself too (mode switch, file actions, sync, lang, help)
    const headerControls = page.locator("header button, header select");
    const headerCount = await headerControls.count();
    expect(headerCount).toBeGreaterThanOrEqual(14);
    for (let i = 0; i < headerCount; i += 1) {
      const ctrl = headerControls.nth(i);
      const title = (await ctrl.getAttribute("title")) ?? "";
      const aria = (await ctrl.getAttribute("aria-label")) ?? "";
      const id = (await ctrl.getAttribute("data-testid")) ?? "(no testid)";
      expect(title.length, `header control ${id} needs a tooltip`).toBeGreaterThan(6);
      expect(aria.length, `header control ${id} needs aria-label`).toBeGreaterThan(0);
    }
    const labSwitchTitle =
      (await page.getByTestId(TEST_IDS.modeSwitchArchLab).getAttribute("title")) ?? "";
    expect(labSwitchTitle).toContain("九层");
    expect(labSwitchTitle).toContain("验收");
    const syncTitle = (await page.getByTestId(TEST_IDS.syncStatusPill).getAttribute("title")) ?? "";
    expect(syncTitle).toContain("主标签");
    expect(syncTitle).toContain("Leader");
    expect(syncTitle).toContain("Follower");

    // Instant styled tooltip appears on hover and mirrors the native title
    const floatBtn = page.getByTestId(toolbarBtnTestId("insert_floating_box"));
    await floatBtn.hover();
    const hoverTip = page.getByTestId("hover-tooltip");
    await expect(hoverTip).toBeVisible();
    await expect(hoverTip).toContainText("环绕图框");
    await expect(hoverTip).toContainText("环绕");
    await page.mouse.move(720, 520);
    await expect(hoverTip).toHaveCount(0);

    // The onboarding hint lives in the status bar above the canvas (zero layout shift, no overlap)
    const layout = await page.evaluate(() => {
      const stage = document.querySelector('[data-testid="editor-stage"]');
      const hint = document.querySelector('[data-testid="onboarding-hint"]');
      const canvas = stage?.querySelector("canvas");
      if (!stage || !hint || !canvas) return null;
      const sr = stage.getBoundingClientRect();
      const hr = hint.getBoundingClientRect();
      const cr = canvas.getBoundingClientRect();
      const hit = document.elementFromPoint(
        cr.left + cr.width / 2,
        Math.min(cr.top + 60, cr.bottom - 4),
      );
      return {
        hintBottom: hr.bottom,
        stageTop: sr.top,
        canvasHitTag: hit?.tagName ?? null,
        hintText: (hint.textContent ?? "").trim(),
      };
    });
    expect(layout, "Expected stage, onboarding hint and a mounted canvas").not.toBeNull();
    expect(layout!.hintBottom).toBeLessThanOrEqual(layout!.stageTop + 0.5);
    expect(layout!.canvasHitTag).toBe("CANVAS");
    expect(layout!.hintText).toContain("帮助");

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });

  test("Help / Quick Start modal explains capabilities and verification entries, closes via Escape and button @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    await expect(page.getByTestId(TEST_IDS.helpGuideModal)).toHaveCount(0);
    await page.getByTestId(TEST_IDS.btnHelpGuide).click();
    const modal = page.getByTestId(TEST_IDS.helpGuideModal);
    await expect(modal).toBeVisible();

    // What is this + three steps
    await expect(modal).toContainText("这是什么");
    await expect(modal).toContainText("多页分页文档引擎 v0.1");
    await expect(modal).toContainText("三步上手");
    await expect(modal).toContainText("直接在白纸上打字");
    await expect(modal).toContainText("试试顶部工具栏");
    await expect(modal).toContainText("体验进阶能力");

    // Special capability entry table: one row per engine-specific capability
    await expect(modal).toContainText("特殊能力入口对照表");
    const capsSection = modal.getByTestId("help-section-capabilities");
    for (const entry of [
      "环绕图框",
      "插入分节符 / 切换横竖版",
      "当前页码 {PAGE} / 总页数 {NUMPAGES}",
      "隐藏空白页边",
      "只读模式",
      "结构保护（修订守卫）",
      "添加批注 / 添加书签",
      "多标签页实时协同",
      "格式刷（单击 / 双击）",
    ]) {
      await expect(capsSection).toContainText(entry);
    }
    await expect(capsSection.locator("tbody tr")).toHaveCount(9);

    // Verification entry section lists exact commands and where results live
    await expect(modal).toContainText("验证入口（开发者 / 验收）");
    const verifySection = modal.getByTestId("help-section-verification");
    for (const cmd of [
      "pnpm exec playwright test",
      "REQUIRE_DV=1 node scripts/gate.ts --force deep",
      "node scripts/check-no-lore.ts",
      "pnpm exec vite build",
    ]) {
      await expect(verifySection).toContainText(cmd);
    }
    await expect(verifySection).toContainText("test-results/agent-diagnostics/");
    await expect(verifySection).toContainText("README.md");

    // Dismiss with Escape and with the close button
    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);
    await page.getByTestId(TEST_IDS.btnHelpGuide).click();
    await expect(modal).toBeVisible();
    await page.getByTestId(TEST_IDS.helpGuideClose).click();
    await expect(modal).toHaveCount(0);

    // Dismissing the onboarding hint keeps the editor fully interactive (3-way click/type probe)
    await page.getByTestId(TEST_IDS.onboardingDismiss).click();
    await expect(page.getByTestId(TEST_IDS.onboardingHint)).toHaveCount(0);
    const seq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.templateSelect).selectOption("report");
    await harness.waitForRenderBump(page, seq);
    const probe = await harness.probeClickAndVerify(page, "body", 2, { typeChar: "Z" });
    expect(probe.actualSelectionAfterClick?.head).toBe(2);
    const text = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(text).toContain("Z");

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });

  test("中文 / EN switch translates top bar, toolbar, tooltips, help guide and Architecture Lab, and persists @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    // Default locale is Chinese
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByTestId(TEST_IDS.btnLangZh)).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId(toolbarBtnTestId("undo"))).toHaveText("撤销");
    await expect(page.getByTestId(TEST_IDS.modeSwitchEditor)).toHaveText("编辑文档");
    await expect(page.getByTestId(TEST_IDS.btnHelpGuide)).toHaveText("帮助");

    // Switch to English
    await page.getByTestId(TEST_IDS.btnLangEn).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByTestId(TEST_IDS.btnLangEn)).toHaveAttribute("aria-pressed", "true");
    expect(await page.evaluate(() => localStorage.getItem("docengine.locale"))).toBe("en");

    for (const [key, label] of [
      ["undo", "Undo"],
      ["redo", "Redo"],
      ["format_painter", "Format Painter"],
      ["toggle_bold", "Bold"],
      ["insert_table", "Insert Table"],
      ["insert_floating_box", "Floating Wrap Box"],
      ["insert_section_break", "Section Break"],
      ["set_section_orientation", "Portrait / Landscape"],
      ["insert_page_number", "Page {PAGE}"],
      ["insert_num_pages", "Total {NUMPAGES}"],
      ["edit_header", "Edit Header"],
      ["edit_footer", "Edit Footer"],
      ["crop_whitespace", "Hide Whitespace"],
      ["revision_guard", "Structural Guard"],
      ["read_only", "Read-Only"],
      ["add_comment", "Add Comment"],
      ["add_bookmark", "Add Bookmark"],
    ] as const) {
      await expect(page.getByTestId(toolbarBtnTestId(key))).toHaveText(label);
    }
    await expect(page.getByTestId(toolbarGroupTestId("history"))).toHaveText("History / Clipboard");
    await expect(page.getByTestId(toolbarGroupTestId("review"))).toHaveText("Review & View");
    await expect(page.getByTestId(TEST_IDS.modeSwitchEditor)).toHaveText("Edit Document");
    await expect(page.getByTestId(TEST_IDS.modeSwitchArchLab)).toHaveText("Architecture Lab");
    await expect(page.getByTestId(TEST_IDS.btnHelpGuide)).toHaveText("Help");
    await expect(page.getByTestId(TEST_IDS.btnNewBlank)).toHaveText("New");

    // English tooltips keep shortcut + explanation; disabled reasons are in English too
    const fpTitle =
      (await page.getByTestId(toolbarBtnTestId("format_painter")).getAttribute("title")) ?? "";
    expect(fpTitle).toContain("click once");
    expect(fpTitle).toContain("double-click");
    const boldTitle =
      (await page.getByTestId(toolbarBtnTestId("toggle_bold")).getAttribute("title")) ?? "";
    expect(boldTitle).toContain("Bold");
    expect(boldTitle).toContain("Ctrl/⌘+B");
    const addRowTitle =
      (await page.getByTestId(toolbarBtnTestId("insert_table_row")).getAttribute("title")) ?? "";
    expect(addRowTitle).toContain("inside a table");
    const selectText = await page.evaluate(() => {
      const el = document.querySelector<HTMLSelectElement>('[data-testid="template-select"]');
      return el?.selectedOptions[0]?.textContent ?? "";
    });
    expect(selectText).toContain("Paged Report");

    // Help modal is fully English
    await page.getByTestId(TEST_IDS.btnHelpGuide).click();
    const modal = page.getByTestId(TEST_IDS.helpGuideModal);
    await expect(modal).toContainText("Help / Quick Start");
    await expect(modal).toContainText("What is this?");
    await expect(modal).toContainText("Three steps to start");
    await expect(modal).toContainText("Special capability entry guide");
    await expect(modal).toContainText("Floating Wrap Box");
    await expect(modal).toContainText("Verification entry (developer / acceptance)");
    await expect(modal).toContainText("REQUIRE_DV=1 node scripts/gate.ts --force deep");
    await page.getByTestId(TEST_IDS.helpGuideClose).click();
    await expect(modal).toHaveCount(0);

    // Architecture Lab in English
    await page.getByTestId(TEST_IDS.modeSwitchArchLab).click();
    await page.getByTestId(TEST_IDS.archViewXray).click();
    const xrayPanel = page.getByTestId(TEST_IDS.xrayPanel);
    await expect(xrayPanel).toContainText("Live X-Ray Inspector");
    await expect(xrayPanel).toContainText("Page Reuse Heatmap (===)");
    await expect(xrayPanel).toContainText("Transaction Narrow Waist (L4 → L5)");
    await expect(xrayPanel).toContainText("History Time Travel (Read-Only)");
    await expect(page.getByTestId(overlayToggleTestId("showPageReuseBadges"))).toHaveText(
      "Page Reuse Badges",
    );
    await page.getByTestId(TEST_IDS.archViewDualOt).click();
    const otLab = page.getByTestId(TEST_IDS.otLabContainer);
    await expect(otLab).toContainText("In-Flight Packet Queue");
    await expect(otLab).toContainText("Preset 1: Concurrent format + text insert");
    await expect(otLab).toContainText("Peer A (Collaborator A)");
    await expect(otLab).toContainText("Peer B (Collaborator B)");

    // Switch back to Chinese: everything reverts
    await page.getByTestId(TEST_IDS.modeSwitchEditor).click();
    await page.getByTestId(TEST_IDS.btnLangZh).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByTestId(toolbarBtnTestId("undo"))).toHaveText("撤销");
    await expect(page.getByTestId(toolbarGroupTestId("history"))).toHaveText("历史 / 剪贴板");
    await expect(page.getByTestId(TEST_IDS.btnHelpGuide)).toHaveText("帮助");
    expect(await page.evaluate(() => localStorage.getItem("docengine.locale"))).toBe("zh");

    // English choice survives a reload (localStorage memory)
    await page.getByTestId(TEST_IDS.btnLangEn).click();
    await expect(page.getByTestId(toolbarBtnTestId("undo"))).toHaveText("Undo");
    await page.reload();
    await harness.waitForHarnessReady();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByTestId(toolbarBtnTestId("undo"))).toHaveText("Undo");
    await expect(page.getByTestId(toolbarGroupTestId("style"))).toHaveText("Text Style");
    await page.getByTestId(TEST_IDS.btnLangZh).click();
    await expect(page.getByTestId(toolbarBtnTestId("undo"))).toHaveText("撤销");

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });

  test("Architecture Lab shows plain-language titles, explainer subtitles and tooltips on every control @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();
    await page.getByTestId(TEST_IDS.modeSwitchArchLab).click();
    await page.getByTestId(TEST_IDS.archViewXray).click();

    // Renamed Chinese pane titles + explainer subtitle
    const xrayPanel = page.getByTestId(TEST_IDS.xrayPanel);
    await expect(xrayPanel).toBeVisible();
    await expect(xrayPanel).toContainText("实时透视检查器");
    await expect(xrayPanel).toContainText("分页复用热力图（===）");
    await expect(xrayPanel).toContainText(
      "绿色 = 精确复用上一帧排版结果（===），橙色 = 本次击键后重新排版；点击任意页码格跳转到该页",
    );
    await expect(xrayPanel).toContainText("事务窄腰检查器（L4 → L5）");
    await expect(xrayPanel).toContainText("历史快照回溯（只读）");

    // Overlay toggle labels are intuitive Chinese and explain themselves
    const overlayLabels: ReadonlyArray<readonly [string, string]> = [
      ["showPageReuseBadges", "页码复用角标"],
      ["showLineBoxes", "行盒边界"],
      ["showFloatObstacles", "浮图排斥区域"],
      ["showDynamicAtoms", "动态域热区"],
      ["showSubflowRegions", "页眉/页脚区域"],
    ];
    for (const [key, label] of overlayLabels) {
      const toggle = page.getByTestId(overlayToggleTestId(key));
      await expect(toggle).toHaveText(label);
      const title = (await toggle.getAttribute("title")) ?? "";
      expect(title.length, `overlay toggle ${key} needs an explanatory tooltip`).toBeGreaterThan(8);
      expect(await toggle.getAttribute("aria-label")).toBeTruthy();
    }

    // Heatmap cells explain status + page and stay clickable
    const cell0 = page.getByTestId(heatmapCellTestId(0));
    expect(await cell0.getAttribute("title")).toContain("第 1 页");
    await expect(xrayPanel.locator("button")).not.toHaveCount(0);
    const xrayButtons = xrayPanel.locator("button");
    const xrayBtnCount = await xrayButtons.count();
    for (let i = 0; i < xrayBtnCount; i += 1) {
      const btn = xrayButtons.nth(i);
      const text = (await btn.innerText()).trim();
      const title = (await btn.getAttribute("title")) ?? "";
      expect(title.length, `xray button "${text}" needs a tooltip`).toBeGreaterThan(6);
      expect(await btn.getAttribute("aria-label")).toBeTruthy();
    }

    // Time-travel controls: tooltips on prev / next / slider, and Return-to-Live appears on scrub
    expect(await page.getByTestId(TEST_IDS.timeTravelPrev).getAttribute("title")).toContain(
      "上一步",
    );
    expect(await page.getByTestId(TEST_IDS.timeTravelNext).getAttribute("title")).toContain(
      "下一步",
    );
    expect(await page.getByTestId(TEST_IDS.timeTravelSlider).getAttribute("title")).toContain(
      "只读预览",
    );
    const stressSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.templateSelect).selectOption("stress_167_floats");
    await harness.waitForRenderBump(page, stressSeq);
    await harness.scrollToPage(page, 0);
    await harness.probeClickAndVerify(page, "body", 2, { typeChar: "Q" });
    await page.getByTestId(TEST_IDS.timeTravelPrev).click();
    await expect(page.getByTestId(TEST_IDS.timeTravelReadOnlyBanner)).toBeVisible();
    const returnLive = page.getByTestId(TEST_IDS.timeTravelReturnLive);
    await expect(returnLive).toHaveText("回到实时");
    expect(await returnLive.getAttribute("title")).toContain("回到最新状态");
    await returnLive.click();
    await expect(page.getByTestId(TEST_IDS.timeTravelReadOnlyBanner)).toHaveCount(0);

    // Architecture Lab switch explains itself on hover
    const labSwitchTitle =
      (await page.getByTestId(TEST_IDS.modeSwitchArchLab).getAttribute("title")) ?? "";
    expect(labSwitchTitle).toContain("九层");
    // Toolbar quick-jump entry points at the lab
    const jumpTitle = (await page.getByTestId(TEST_IDS.toolbarJumpLab).getAttribute("title")) ?? "";
    expect(jumpTitle).toContain("架构透视");

    // Dual-Canvas OT Lab: renamed panes, presets, controls, all with tooltips
    await page.getByTestId(TEST_IDS.archViewDualOt).click();
    const otLab = page.getByTestId(TEST_IDS.otLabContainer);
    await expect(otLab).toBeVisible();
    await expect(otLab).toContainText("在途同步包队列");
    await expect(otLab).toContainText("重排记录（OT）");
    await expect(otLab).toContainText("Peer A（协作者 A）");
    await expect(otLab).toContainText("Peer B（协作者 B）");
    await expect(page.getByTestId(TEST_IDS.otLabPreset1)).toHaveText(
      "预设 1：同时改格式 + 输入文字",
    );
    await expect(page.getByTestId(TEST_IDS.otLabPreset2)).toHaveText(
      "预设 2：同时输入 + 仅撤销 Peer A",
    );
    expect(await page.getByTestId(TEST_IDS.otLabPreset1).getAttribute("title")).toContain("演示");
    expect(await page.getByTestId(TEST_IDS.otLabPreset2).getAttribute("title")).toContain("只撤销");
    expect(await page.getByTestId(TEST_IDS.otLabDeliverOutOfOrder).getAttribute("title")).toContain(
      "倒序",
    );
    expect(await page.getByTestId(TEST_IDS.otLabFlushAll).getAttribute("title")).toContain(
      "按顺序",
    );
    expect(await page.getByTestId(TEST_IDS.otLabUndoPeerA).getAttribute("title")).toContain(
      "只撤销 Peer A",
    );
    expect(await page.getByTestId(TEST_IDS.otLabUndoPeerB).getAttribute("title")).toContain(
      "只撤销 Peer B",
    );
    expect(await page.getByTestId(TEST_IDS.otLabConvergenceBadge).getAttribute("title")).toContain(
      "CONVERGED",
    );

    // Convergence badge stays green-converged after a real out-of-order preset round-trip
    await page.getByTestId(TEST_IDS.otLabPreset1).click();
    await page.getByTestId(TEST_IDS.otLabDeliverOutOfOrder).click();
    await page.getByTestId(TEST_IDS.otLabFlushAll).click();
    await expect(page.getByTestId(TEST_IDS.otLabConvergenceBadge)).toContainText("已收敛");
    await expect(page.getByTestId(TEST_IDS.otLabConvergenceBadge)).toContainText(/CONVERGED/);

    const otButtons = otLab.locator("button");
    const otBtnCount = await otButtons.count();
    expect(otBtnCount).toBeGreaterThanOrEqual(6);
    for (let i = 0; i < otBtnCount; i += 1) {
      const btn = otButtons.nth(i);
      const text = (await btn.innerText()).trim();
      const title = (await btn.getAttribute("title")) ?? "";
      expect(title.length, `OT Lab button "${text}" needs a tooltip`).toBeGreaterThan(6);
      expect(await btn.getAttribute("aria-label")).toBeTruthy();
    }

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });
});
