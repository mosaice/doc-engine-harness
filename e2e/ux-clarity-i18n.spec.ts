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
    const hoverTip = page.getByTestId(TEST_IDS.hoverTooltip);
    await expect(hoverTip).toBeVisible();
    await expect(hoverTip).toContainText("环绕图框");
    await expect(hoverTip).toContainText("环绕");
    await page.mouse.move(720, 520);
    await expect(hoverTip).toHaveCount(0);

    // One-shot actions carry no aria-pressed; real toggles expose it as false until switched on
    for (const actionKey of ["undo", "redo", "insert_table", "add_comment"]) {
      expect(
        await page.getByTestId(toolbarBtnTestId(actionKey)).getAttribute("aria-pressed"),
        `action button ${actionKey} must not claim a pressed state`,
      ).toBeNull();
    }
    for (const toggleKey of ["read_only", "crop_whitespace", "align_center"]) {
      await expect(page.getByTestId(toolbarBtnTestId(toggleKey))).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    }
    // Bold reflects the caret: it is a toggle, so the attribute exists with a boolean value
    expect(["true", "false"]).toContain(
      await page.getByTestId(toolbarBtnTestId("toggle_bold")).getAttribute("aria-pressed"),
    );

    // The onboarding hint lives in the status bar above the canvas (zero layout shift, no overlap)
    const layout = await page.evaluate(
      ({ stageId, hintId }) => {
        const stage = document.querySelector(`[data-testid="${stageId}"]`);
        const hint = document.querySelector(`[data-testid="${hintId}"]`);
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
      },
      { stageId: TEST_IDS.editorStage, hintId: TEST_IDS.onboardingHint },
    );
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

    // Focus moves to Close once on open and Tab stays trapped inside the dialog
    const closeBtn = page.getByTestId(TEST_IDS.helpGuideClose);
    await expect(closeBtn).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(closeBtn).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(closeBtn).toBeFocused();

    // An unrelated re-render must NOT yank focus back to Close: park focus on the backdrop,
    // flip the workspace mode through the harness (re-renders App) and check focus stays put.
    await page.evaluate((modalId) => {
      const dialog = document.querySelector(`[data-testid="${modalId}"]`);
      const backdrop = dialog?.parentElement?.querySelector("button");
      backdrop?.focus();
      window.__DOC_ENGINE_HARNESS__?.setActiveMode?.("architecture_lab");
    }, TEST_IDS.helpGuideModal);
    // The mode flip is applied by a React re-render; wait for it before reading focus.
    await expect
      .poll(() => page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getActiveMode() ?? null))
      .toBe("architecture_lab");
    const parkedFocus = await page.evaluate((modalId) => {
      const dialog = document.querySelector(`[data-testid="${modalId}"]`);
      const backdrop = dialog?.parentElement?.querySelector("button");
      return {
        parked: backdrop !== null && document.activeElement === backdrop,
        activeTestId:
          (document.activeElement as HTMLElement | null)?.getAttribute("data-testid") ?? null,
      };
    }, TEST_IDS.helpGuideModal);
    expect(parkedFocus.parked).toBe(true);
    expect(parkedFocus.activeTestId).not.toBe(TEST_IDS.helpGuideClose);
    await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.setActiveMode?.("editor"));
    await expect
      .poll(() => page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getActiveMode() ?? null))
      .toBe("editor");
    await expect(closeBtn).toBeVisible();

    // Streamlined Help modal points to the loaded living doc and keeps Shortcuts + Verification
    await expect(modal).toContainText("快捷键与验证参考");
    await expect(modal).toContainText("项目总览与九层架构");
    const shortcutsSection = modal.getByTestId(TEST_IDS.helpSectionShortcuts);
    await expect(shortcutsSection).toContainText("常用快捷键");
    await expect(shortcutsSection).toContainText("Ctrl/⌘ + Z");

    // Verification entry section lists exact commands and where results live
    await expect(modal).toContainText("验证命令与诊断路径");
    const verifySection = modal.getByTestId(TEST_IDS.helpSectionVerification);
    for (const cmd of [
      "pnpm exec playwright test --retries=0",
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

    // The dismissal is remembered locally: a reload must not bring the hint back
    expect(await page.evaluate(() => localStorage.getItem("docengine.onboarding.dismissed"))).toBe(
      "1",
    );
    await page.reload();
    await harness.waitForHarnessReady();
    await expect(page.getByTestId(TEST_IDS.onboardingHint)).toHaveCount(0);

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

    // Disabled buttons explain themselves in plain English: no raw [DENIAL_CODE] brackets
    const enAddRow = page.getByTestId(toolbarBtnTestId("insert_table_row"));
    await expect(enAddRow).toHaveAttribute("aria-disabled", "true");
    await expect(enAddRow).toHaveAttribute("data-denial-code", "NO_TABLE_IN_CONTEXT");
    expect(addRowTitle).toContain("Add Row Below — Unavailable");
    expect(addRowTitle).not.toContain("NO_TABLE_IN_CONTEXT");
    expect(addRowTitle).not.toMatch(/\[[A-Z_]{6,}\]/);

    // No visible title / tooltip / aria-label in the editor chrome leaks an internal UPPER_CASE code
    const leakedCodeHints = await page.evaluate(() => {
      const stripPlaceholders = (text: string) => text.replace(/\{[A-Z]+\}/g, "");
      const leak = /\[[A-Z_]{6,}\]|\b[A-Z][A-Z_]{5,}\b/;
      const hits: string[] = [];
      const nodes = Array.from(
        document.querySelectorAll<HTMLElement>("[title], [data-tooltip], [aria-label]"),
      );
      for (const el of nodes) {
        for (const attr of ["title", "data-tooltip", "aria-label"] as const) {
          const raw = el.getAttribute(attr);
          if (!raw) continue;
          if (leak.test(stripPlaceholders(raw))) hits.push(`${attr}: ${raw}`);
        }
      }
      return hits;
    });
    expect(leakedCodeHints).toEqual([]);

    // Hovering the disabled button shows the same plain-language sentence (instant tooltip)
    await enAddRow.hover();
    const enHoverTip = page.getByTestId(TEST_IDS.hoverTooltip);
    await expect(enHoverTip).toBeVisible();
    await expect(enHoverTip).toContainText("Unavailable");
    await expect(enHoverTip).toContainText("inside a table");
    expect(await enHoverTip.innerText()).not.toMatch(/[A-Z_]{6,}/);
    await page.mouse.move(720, 520);
    await expect(enHoverTip).toHaveCount(0);

    const selectText = await page.evaluate((selectId) => {
      const el = document.querySelector<HTMLSelectElement>(`[data-testid="${selectId}"]`);
      return el?.selectedOptions[0]?.textContent ?? "";
    }, TEST_IDS.templateSelect);
    expect(selectText).toContain("Overview & 9-Layer Architecture");

    // Switching language also reloads the active document in the target language
    const enDocBody = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(enDocBody).toContain("Overview & 9-Layer Architecture");
    expect(enDocBody).not.toContain("项目总览与九层架构");

    // Help modal is fully English (streamlined reference)
    await page.getByTestId(TEST_IDS.btnHelpGuide).click();
    const modal = page.getByTestId(TEST_IDS.helpGuideModal);
    await expect(modal).toContainText("Shortcuts & Verification Reference");
    await expect(modal).toContainText("Overview & 9-Layer Architecture");
    await expect(modal).toContainText("Keyboard shortcuts");
    await expect(modal).toContainText("Verification commands & diagnostic paths");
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

    // Switch back to Chinese: both UI and loaded document revert
    await page.getByTestId(TEST_IDS.modeSwitchEditor).click();
    await page.getByTestId(TEST_IDS.btnLangZh).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByTestId(toolbarBtnTestId("undo"))).toHaveText("撤销");
    await expect(page.getByTestId(toolbarGroupTestId("history"))).toHaveText("历史 / 剪贴板");
    await expect(page.getByTestId(TEST_IDS.btnHelpGuide)).toHaveText("帮助");
    expect(await page.evaluate(() => localStorage.getItem("docengine.locale"))).toBe("zh");
    const zhDocBody = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(zhDocBody).toContain("项目总览与九层架构");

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

  test("canvas-drawn labels localize, toolbar toggles own aria-pressed, and editor focus survives toolbar hover/click @deep", async ({
    page,
    harness,
  }) => {
    // Record every string painted onto a 2D canvas so the real drawn copy can be asserted
    // (canvas text is not DOM text, so ink alone would not prove which words were painted).
    await page.addInitScript(() => {
      const store: string[] = [];
      (window as unknown as { __drawnCanvasTexts: string[] }).__drawnCanvasTexts = store;
      const proto = CanvasRenderingContext2D.prototype;
      const original = proto.fillText;
      proto.fillText = function patchedFillText(
        this: CanvasRenderingContext2D,
        text: string,
        x: number,
        y: number,
        maxWidth?: number,
      ): void {
        store.push(String(text));
        if (store.length > 12000) store.splice(0, 4000);
        if (maxWidth === undefined) original.call(this, text, x, y);
        else original.call(this, text, x, y, maxWidth);
      };
    });
    await page.goto("/");
    await harness.waitForHarnessReady();

    const drawnTexts = (): Promise<string[]> =>
      page.evaluate(
        () => (window as unknown as { __drawnCanvasTexts?: string[] }).__drawnCanvasTexts ?? [],
      );
    const clearDrawnTexts = (): Promise<void> =>
      page.evaluate(() => {
        const store = (window as unknown as { __drawnCanvasTexts?: string[] }).__drawnCanvasTexts;
        if (store) store.length = 0;
      });

    // Clicking into the page focuses the hidden IME textarea
    await harness.probeClickAndVerify(page, "body", 2);
    const hiddenTextarea = page.getByTestId(TEST_IDS.hiddenTextarea);
    await expect(hiddenTextarea).toBeFocused();

    // Hovering a toolbar button parks its native title while the styled tooltip is up,
    // restores it when the pointer leaves, and never steals editor focus.
    const boldBtn = page.getByTestId(toolbarBtnTestId("toggle_bold"));
    const boldTitle = (await boldBtn.getAttribute("title")) ?? "";
    expect(boldTitle.length).toBeGreaterThan(6);
    await boldBtn.hover();
    const hoverTip = page.getByTestId(TEST_IDS.hoverTooltip);
    await expect(hoverTip).toBeVisible();
    await expect(hoverTip).toContainText("加粗");
    await expect(hiddenTextarea).toBeFocused();
    expect(await boldBtn.getAttribute("title")).toBeNull();
    await page.mouse.move(720, 520);
    await expect(hoverTip).toHaveCount(0);
    await expect(boldBtn).toHaveAttribute("title", boldTitle);
    await expect(hiddenTextarea).toBeFocused();

    // Clicking a real toggle flips aria-pressed without pulling focus out of the editor
    const cropBtn = page.getByTestId(toolbarBtnTestId("crop_whitespace"));
    await expect(cropBtn).toHaveAttribute("aria-pressed", "false");
    await cropBtn.click();
    await expect(cropBtn).toHaveAttribute("aria-pressed", "true");
    await expect(hiddenTextarea).toBeFocused();
    await cropBtn.click();
    await expect(cropBtn).toHaveAttribute("aria-pressed", "false");
    await expect(hiddenTextarea).toBeFocused();

    // Enter Architecture Lab: the page-reuse badge turns on and must be painted in Chinese
    const labSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.modeSwitchArchLab).click();
    await harness.waitForRenderBump(page, labSeq);
    const zhDrawn = await drawnTexts();
    const zhBadge = /第 \d+ 页 · (复用|重排|收敛边界)/;
    const enBadge = /P\d+ · (Reused|Reflowed|Early-Exit Boundary)/;
    expect(
      zhDrawn.some((text) => zhBadge.test(text)),
      "ZH reuse badge must be painted",
    ).toBe(true);
    expect(zhDrawn.some((text) => enBadge.test(text))).toBe(false);

    // Switching to English repaints the same badge in English (no stale Chinese canvas copy)
    await clearDrawnTexts();
    const enSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.btnLangEn).click();
    await harness.waitForRenderBump(page, enSeq);
    const enDrawn = await drawnTexts();
    // A resize repaint can land between the click and the locale commit, so assert on paint
    // ORDER: the final badges painted on the canvases must be the English ones.
    const badgeOrder = enDrawn
      .map((text) => (enBadge.test(text) ? "en" : zhBadge.test(text) ? "zh" : null))
      .filter((tag): tag is "en" | "zh" => tag !== null);
    expect(badgeOrder.length, "expected reuse badges to be repainted").toBeGreaterThan(0);
    expect(badgeOrder.lastIndexOf("en"), "EN badge must be painted").toBeGreaterThan(-1);
    expect(
      badgeOrder.lastIndexOf("zh"),
      `no Chinese badge may be painted after the English one: ${badgeOrder.join(",")}`,
    ).toBeLessThan(badgeOrder.lastIndexOf("en"));

    // Back in the editor: insert a floating wrap box; its on-canvas tag is English ("Floating Box")
    await page.getByTestId(TEST_IDS.modeSwitchEditor).click();
    await harness.waitForIdle();
    await clearDrawnTexts();
    const floatSeq = await harness.getRenderSeq();
    await page.getByTestId(toolbarBtnTestId("insert_floating_box")).click();
    await harness.waitForRenderBump(page, floatSeq);
    expect(await drawnTexts()).toContain("Floating Box");

    // Switching to Chinese repaints that float tag as 环绕图框 without any English tag left
    await clearDrawnTexts();
    const zhSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.btnLangZh).click();
    await harness.waitForRenderBump(page, zhSeq);
    const zhFloatDrawn = await drawnTexts();
    expect(zhFloatDrawn, "zh float tag must be painted").toContain("环绕图框");
    // The last float tag painted must be the Chinese one (an earlier resize repaint may still
    // carry the English tag captured before the locale commit).
    expect(zhFloatDrawn.lastIndexOf("环绕图框")).toBeGreaterThan(
      zhFloatDrawn.lastIndexOf("Floating Box"),
    );

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });

  test("Op 6.6 regressions: lang tooltip, nested hover timer, subflow toolbar state, float HUD, help focus restore, OT tooltips @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    // P1-1: Language switcher tooltip reports the ACTIVE language on both buttons
    const btnLangEn = page.getByTestId(TEST_IDS.btnLangEn);
    await expect(btnLangEn).toHaveAttribute("data-tooltip", /当前：中文/);
    await expect(btnLangEn).not.toHaveAttribute("data-tooltip", /当前：EN/);
    await btnLangEn.click();
    const btnLangZh = page.getByTestId(TEST_IDS.btnLangZh);
    await expect(btnLangZh).toHaveAttribute("data-tooltip", /current: EN/);
    await expect(btnLangZh).not.toHaveAttribute("data-tooltip", /current: 中文/);
    await btnLangZh.click();

    // P1-2: 2-step pointer move from button padding onto inner <span>/<svg> keeps tooltip timer alive
    const helpBtn = page.getByTestId(TEST_IDS.btnHelpGuide);
    const helpBox = await helpBtn.boundingBox();
    expect(helpBox).not.toBeNull();
    await page.mouse.move(helpBox!.x + 2, helpBox!.y + helpBox!.height / 2);
    await page.mouse.move(helpBox!.x + helpBox!.width / 2, helpBox!.y + helpBox!.height / 2);
    const hoverTip = page.getByTestId(TEST_IDS.hoverTooltip);
    await expect(hoverTip).toBeVisible();
    await page.mouse.move(720, 520);
    await expect(hoverTip).toHaveCount(0);

    // P2-4: Opening Help from the editor and pressing Escape restores focus so typing lands in doc
    await harness.probeClickAndVerify(page, "body", 2);
    await expect(page.getByTestId(TEST_IDS.hiddenTextarea)).toBeFocused();
    await helpBtn.click();
    await expect(page.getByTestId(TEST_IDS.helpGuideModal)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId(TEST_IDS.helpGuideModal)).toHaveCount(0);
    await expect(page.getByTestId(TEST_IDS.hiddenTextarea)).toBeFocused();
    const focusTypeSeq = await harness.getRenderSeq();
    await page.keyboard.type("F");
    await harness.waitForRenderBump(page, focusTypeSeq);
    expect(
      await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
    ).toContain("F");

    // P1-4: Header/footer subflow toolbar state reflects subflow, not body bold heading
    await harness.probeClickAndVerify(page, "body", 2);
    await expect(page.getByTestId(toolbarBtnTestId("toggle_bold"))).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const headerBand = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getHeaderFooterBandScreenRect(0, "header") ?? null,
    );
    expect(headerBand).not.toBeNull();
    await page.mouse.dblclick(
      headerBand!.left + headerBand!.width / 2,
      headerBand!.top + headerBand!.height / 2,
    );
    await expect(page.getByTestId(TEST_IDS.subflowBanner)).toBeVisible();
    await expect(page.getByTestId(toolbarBtnTestId("toggle_bold"))).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    const brkBtn = page.getByTestId(toolbarBtnTestId("insert_section_break"));
    await expect(brkBtn).toHaveAttribute("aria-disabled", "true");
    await expect(brkBtn).toHaveAttribute("data-denial-code", "SECTION_BREAK_IN_SUBFLOW_FORBIDDEN");
    expect(await brkBtn.getAttribute("title")).toContain("页眉/页脚");
    const oriBtn = page.getByTestId(toolbarBtnTestId("set_section_orientation"));
    await expect(oriBtn).toHaveAttribute("aria-disabled", "true");
    await expect(oriBtn).toHaveAttribute(
      "data-denial-code",
      "SECTION_ORIENTATION_IN_SUBFLOW_FORBIDDEN",
    );
    await page.getByTestId(TEST_IDS.btnExitSubflow).click();
    await expect(page.getByTestId(TEST_IDS.subflowBanner)).toHaveCount(0);

    // P1-5: Float selection HUD tracks real canvas float selection (hidden on load, shown on click, hidden on Esc)
    const floatLoadSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.templateSelect).selectOption("editorial_float");
    await harness.waitForRenderBump(page, floatLoadSeq);
    const hud = page.getByTestId(TEST_IDS.floatSelectionHud);
    await expect(hud).toHaveCount(0);
    const floatRect = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getFloatObstacleScreenRect(0) ?? null,
    );
    expect(floatRect).not.toBeNull();
    await page.mouse.click(
      floatRect!.left + floatRect!.width / 2,
      floatRect!.top + floatRect!.height / 2,
    );
    await expect(hud).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(hud).toHaveCount(0);

    // P1-3: OT Lab in-flight packet & rebase log tooltips in ZH contain no raw AST tokens
    await page.getByTestId(TEST_IDS.modeSwitchArchLab).click();
    await page.getByTestId(TEST_IDS.archViewDualOt).click();
    await page.getByTestId(TEST_IDS.otLabPreset1).click();
    const queueTips = await page.evaluate((queueId) => {
      const q = document.querySelector(`[data-testid="${queueId}"]`);
      if (!q) return [];
      return Array.from(q.querySelectorAll("[data-tooltip], [title]")).map(
        (el) => `${el.getAttribute("data-tooltip") ?? ""} | ${el.getAttribute("title") ?? ""}`,
      );
    }, TEST_IDS.otLabFlightQueue);
    expect(queueTips.length).toBeGreaterThan(0);
    for (const tip of queueTips) {
      expect(tip).not.toContain("Mark(add");
    }
    await page.getByTestId(TEST_IDS.otLabDeliverOutOfOrder).click();
    await page.getByTestId(TEST_IDS.otLabFlushAll).click();
    const rebaseTips = await page.evaluate((listId) => {
      const el = document.querySelector(`[data-testid="${listId}"]`);
      if (!el) return [];
      return Array.from(el.querySelectorAll("[data-tooltip], [title]")).map(
        (n) => `${n.getAttribute("data-tooltip") ?? ""} | ${n.getAttribute("title") ?? ""}`,
      );
    }, TEST_IDS.otLabRebaseDiffList);
    expect(rebaseTips.length).toBeGreaterThan(0);
    for (const tip of rebaseTips) {
      expect(tip).not.toContain("Mark(add");
    }

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });

  test("multi-tab snapshot sync toast is localized in Chinese @deep", async ({
    browser,
    harness,
  }) => {
    const context = await browser.newContext();
    try {
      const pageA = await context.newPage();
      await pageA.goto("/");
      await harness.waitForHarnessReady(pageA);
      await harness.probeClickAndVerify(pageA, "body", 2, { typeChar: "S" });

      const pageB = await context.newPage();
      await pageB.goto("/");
      await harness.waitForHarnessReady(pageB);

      const statusToast = pageB.getByRole("status");
      await expect(statusToast).toContainText("已同步实时文档快照");
      await expect(statusToast).not.toContainText("Synced live document snapshot");
      expect(harness.getConsoleAndPageErrors()).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("document flag toggles, time-travel return-to-live edits, and subflow annotation guards @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    // 1a) revision_guard ON -> type "A" -> 0 pageerrors, text lands, renderSeq advances
    const revBtn = page.getByTestId(toolbarBtnTestId("revision_guard"));
    await revBtn.click();
    await expect(revBtn).toHaveAttribute("aria-pressed", "true");
    const seqBeforeA = await harness.getRenderSeq();
    await harness.probeClickAndVerify(page, "body", 2, { typeChar: "A" });
    await harness.waitForRenderBump(page, seqBeforeA);
    const textAfterA = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(textAfterA).toContain("A");
    expect(harness.getConsoleAndPageErrors()).toEqual([]);
    await revBtn.click();
    await expect(revBtn).toHaveAttribute("aria-pressed", "false");

    // 1b) read_only ON -> OFF -> type "B" -> 0 pageerrors, text lands, renderSeq advances
    const roBtn = page.getByTestId(toolbarBtnTestId("read_only"));
    await roBtn.click();
    await expect(roBtn).toHaveAttribute("aria-pressed", "true");
    await roBtn.click();
    await expect(roBtn).toHaveAttribute("aria-pressed", "false");
    const seqBeforeB = await harness.getRenderSeq();
    await harness.probeClickAndVerify(page, "body", 2, { typeChar: "B" });
    await harness.waitForRenderBump(page, seqBeforeB);
    const textAfterB = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(textAfterB).toContain("B");
    expect(harness.getConsoleAndPageErrors()).toEqual([]);

    // 1c) Scrub Time-Travel back 1 step -> Return to Live -> type "C" -> 0 pageerrors, text lands
    await page.getByTestId(TEST_IDS.modeSwitchArchLab).click();
    await page.getByTestId(TEST_IDS.archViewXray).click();
    await expect(page.getByTestId(TEST_IDS.timeTravelPrev)).toBeVisible();
    await page.getByTestId(TEST_IDS.timeTravelPrev).click();
    await expect(page.getByTestId(TEST_IDS.timeTravelReturnLive)).toBeVisible();
    await page.getByTestId(TEST_IDS.timeTravelReturnLive).click();
    await expect(page.getByTestId(TEST_IDS.timeTravelReadOnlyBanner)).toHaveCount(0);
    const seqBeforeC = await harness.getRenderSeq();
    await harness.probeClickAndVerify(page, "body", 2, { typeChar: "C" });
    await harness.waitForRenderBump(page, seqBeforeC);
    const textAfterC = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(textAfterC).toContain("C");
    expect(harness.getConsoleAndPageErrors()).toEqual([]);

    // 3) Header subflow with expanded selection disables add_comment and add_bookmark
    await page.getByTestId(toolbarBtnTestId("edit_header")).click();
    await expect(page.getByTestId(TEST_IDS.subflowBanner)).toBeVisible();
    const mod = process.platform === "darwin" ? "Meta" : "Control";
    await page.keyboard.press(`${mod}+a`);
    await harness.waitForIdle();
    const addCommentBtn = page.getByTestId(toolbarBtnTestId("add_comment"));
    const addBookmarkBtn = page.getByTestId(toolbarBtnTestId("add_bookmark"));
    await expect(addCommentBtn).toHaveAttribute("aria-disabled", "true");
    await expect(addBookmarkBtn).toHaveAttribute("aria-disabled", "true");
    const commentTip = (await addCommentBtn.getAttribute("title")) ?? "";
    const bookmarkTip = (await addBookmarkBtn.getAttribute("title")) ?? "";
    expect(commentTip).toContain("页眉");
    expect(bookmarkTip).toContain("页眉");
    await page.getByTestId(TEST_IDS.btnExitSubflow).click();
    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });

  test("orientation AttrStep(pos:-1) + trackRevisions survives time-travel scrub/return, and read-only blocks undo/redo/painter @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    // 1) NEW-P1-1-R2: blank 1-section doc -> toggle orientation -> revision_guard ON
    //    -> Architecture Lab -> Time-Travel Prev -> Return to Live -> type "Z"
    const seqBlank = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.templateSelect).selectOption("blank");
    await harness.waitForRenderBump(page, seqBlank);

    const seqOrient = await harness.getRenderSeq();
    await page.getByTestId(toolbarBtnTestId("set_section_orientation")).click();
    await harness.waitForRenderBump(page, seqOrient);

    const revBtn = page.getByTestId(toolbarBtnTestId("revision_guard"));
    await revBtn.click();
    await expect(revBtn).toHaveAttribute("aria-pressed", "true");

    await page.getByTestId(TEST_IDS.modeSwitchArchLab).click();
    await page.getByTestId(TEST_IDS.archViewXray).click();
    await expect(page.getByTestId(TEST_IDS.timeTravelPrev)).toBeVisible();
    await page.getByTestId(TEST_IDS.timeTravelPrev).click();
    await expect(page.getByTestId(TEST_IDS.timeTravelReturnLive)).toBeVisible();
    await page.getByTestId(TEST_IDS.timeTravelReturnLive).click();
    await expect(page.getByTestId(TEST_IDS.timeTravelReadOnlyBanner)).toHaveCount(0);

    const seqBeforeZ = await harness.getRenderSeq();
    await harness.probeClickAndVerify(page, "body", 1, { typeChar: "Z" });
    await harness.waitForRenderBump(page, seqBeforeZ);
    const textAfterZ = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(textAfterZ).toContain("Z");
    await expect(revBtn).toHaveAttribute("aria-pressed", "true");
    expect(harness.getConsoleAndPageErrors()).toEqual([]);

    // Turn off revision_guard for the Read-Only check
    await revBtn.click();
    await expect(revBtn).toHaveAttribute("aria-pressed", "false");

    // 2) NEW-P1-2: type "LOCKED_TEXT" -> read_only ON -> undo/redo/format_painter disabled
    //    -> click undo & press Mod+Z -> "LOCKED_TEXT" remains intact
    const seqLock = await harness.getRenderSeq();
    await harness.probeClickAndVerify(page, "body", 1);
    await page.keyboard.type("LOCKED_TEXT");
    await harness.waitForRenderBump(page, seqLock);
    const textBeforeLock = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(textBeforeLock).toContain("LOCKED_TEXT");

    const roBtn = page.getByTestId(toolbarBtnTestId("read_only"));
    await roBtn.click();
    await expect(roBtn).toHaveAttribute("aria-pressed", "true");

    for (const key of ["undo", "redo", "format_painter"] as const) {
      const btn = page.getByTestId(toolbarBtnTestId(key));
      await expect(btn).toHaveAttribute("aria-disabled", "true");
      await expect(btn).toHaveAttribute("data-denial-code", "READ_ONLY_DOCUMENT");
    }

    const undoBtn = page.getByTestId(toolbarBtnTestId("undo"));
    await undoBtn.click({ force: true });
    const mod = process.platform === "darwin" ? "Meta" : "Control";
    await page.keyboard.press(`${mod}+z`);
    await harness.waitForIdle();

    const textAfterAttemptedUndo = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(textAfterAttemptedUndo).toContain("LOCKED_TEXT");
    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });

  test("all_elements showcase renders headings, marks, table, float box, and pre-populated annotations in both ZH and EN @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    const loadSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.templateSelect).selectOption("all_elements");
    await harness.waitForRenderBump(page, loadSeq);

    const zhBody = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(zhBody).toContain("全量元素交互示例");
    expect(zhBody).toContain("结构化表格");
    expect(zhBody).toContain("浮图环绕示例");

    const floatRect = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getFloatObstacleScreenRect(0) ?? null,
    );
    expect(floatRect).not.toBeNull();

    // Pre-populated comment + bookmark annotations are listed in the sidebar
    await page.getByTestId(TEST_IDS.btnToggleAnnotations).click();
    const list = page.getByTestId(TEST_IDS.annotationsList);
    await expect(list).toBeVisible();
    await expect(list).toContainText("示例批注");
    await expect(list).toContainText("书签");

    // Switching to EN reloads the showcase document in English with English annotations
    const enSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.btnLangEn).click();
    await harness.waitForRenderBump(page, enSeq);
    const enBody = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
    );
    expect(enBody).toContain("All-Elements Interactive Showcase");
    expect(enBody).toContain("Structured Table");
    await expect(list).toContainText("Sample comment");
    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });

  test("Op 7.1 regressions: inline bar closes, read-only persists on locale switch, scroll resets, template select persists on reload, and page counts match @deep", async ({
    page,
    harness,
  }) => {
    await page.goto("/");
    await harness.waitForHarnessReady();

    // 5a) EN report renders exactly 3 pages (no orphan Page 4)
    const enReportSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.btnLangEn).click();
    await harness.waitForRenderBump(page, enReportSeq);
    const enReportPages = await page.evaluate(
      () => window.__DOC_ENGINE_HARNESS__?.getPageCount() ?? 0,
    );
    expect(enReportPages).toBe(3);

    // 3) Scroll down to Page 3 of report -> switch locale/template -> editor-stage.scrollTop === 0
    await harness.scrollToPage(page, 2);
    const scrolledTop = await page.evaluate(
      (stageId) => document.querySelector(`[data-testid="${stageId}"]`)?.scrollTop ?? 0,
      TEST_IDS.editorStage,
    );
    expect(scrolledTop).toBeGreaterThan(200);
    const zhReportSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.btnLangZh).click();
    await harness.waitForRenderBump(page, zhReportSeq);
    const resetTop = await page.evaluate(
      (stageId) => document.querySelector(`[data-testid="${stageId}"]`)?.scrollTop ?? -1,
      TEST_IDS.editorStage,
    );
    expect(resetTop).toBe(0);

    // 1) Open inline annotation bar -> switch locale EN -> bar closes cleanly
    await harness.probeClickAndVerify(page, "body", 2);
    const mod = process.platform === "darwin" ? "Meta" : "Control";
    await page.keyboard.press(`${mod}+a`);
    await harness.waitForIdle();
    await page.getByTestId(toolbarBtnTestId("add_comment")).click();
    await expect(page.getByTestId(TEST_IDS.inlineAnnotationBar)).toBeVisible();
    const closeBarSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.btnLangEn).click();
    await harness.waitForRenderBump(page, closeBarSeq);
    await expect(page.getByTestId(TEST_IDS.inlineAnnotationBar)).toHaveCount(0);

    // 2) Read-Only mode ON -> switch locale ZH -> Read-Only stays ON, UI switches without unlocking
    const roBtn = page.getByTestId(toolbarBtnTestId("read_only"));
    await roBtn.click();
    await expect(roBtn).toHaveAttribute("aria-pressed", "true");
    const roLangSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.btnLangZh).click();
    await harness.waitForRenderBump(page, roLangSeq);
    await expect(roBtn).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId(TEST_IDS.btnHelpGuide)).toHaveText("帮助");
    await roBtn.click();
    await expect(roBtn).toHaveAttribute("aria-pressed", "false");

    // 5b) all_elements renders 1 page in both ZH and EN
    const allZhSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.templateSelect).selectOption("all_elements");
    await harness.waitForRenderBump(page, allZhSeq);
    expect(await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getPageCount() ?? 0)).toBe(1);

    const allEnSeq = await harness.getRenderSeq();
    await page.getByTestId(TEST_IDS.btnLangEn).click();
    await harness.waitForRenderBump(page, allEnSeq);
    expect(await page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getPageCount() ?? 0)).toBe(1);

    // 4) Reload page after selecting all_elements -> <select> restores "all_elements"
    await page.reload();
    await harness.waitForHarnessReady();
    await expect(page.getByTestId(TEST_IDS.templateSelect)).toHaveValue("all_elements");

    expect(harness.getConsoleAndPageErrors()).toEqual([]);
  });

  test("Op 7.2 regressions: edited draft survives reload+locale switch, standalone edit survives, header subflow edit survives, 2-tab v0 leader keeps lease on locale switch @deep", async ({
    browser,
    harness,
  }) => {
    // 1) Single-tab edit -> page reload (restored at v0) -> click EN -> saved draft preserved
    const ctx1 = await browser.newContext();
    try {
      const page = await ctx1.newPage();
      await page.goto("/");
      await harness.waitForHarnessReady(page);
      const typeSeq = await harness.getRenderSeq(page);
      await harness.probeClickAndVerify(page, "body", 2);
      await page.keyboard.type("USER_SAVED_WORK_");
      await harness.waitForRenderBump(page, typeSeq);
      await expect
        .poll(() =>
          page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
        )
        .toContain("USER_SAVED_WORK_");

      await page.reload();
      await harness.waitForHarnessReady(page);
      await expect
        .poll(() =>
          page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
        )
        .toContain("USER_SAVED_WORK_");

      await page.getByTestId(TEST_IDS.btnLangEn).click();
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await expect(page.getByTestId(TEST_IDS.btnHelpGuide)).toHaveText("Help");
      const textAfterEn = await page.evaluate(
        () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
      );
      expect(textAfterEn).toContain("USER_SAVED_WORK_");
      expect(harness.getConsoleAndPageErrors()).toEqual([]);
    } finally {
      await ctx1.close();
    }

    // 2) Standalone mode (live sync OFF) -> edit -> click EN -> offline edit preserved
    const ctx2 = await browser.newContext();
    try {
      const page = await ctx2.newPage();
      await page.goto("/");
      await harness.waitForHarnessReady(page);
      await page.getByTestId(TEST_IDS.syncStatusPill).click();
      await expect
        .poll(() => page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getCollabStatus?.()?.mode))
        .toBe("standalone");

      const typeSeq = await harness.getRenderSeq(page);
      await harness.probeClickAndVerify(page, "body", 2);
      await page.keyboard.type("OFFLINE_EDIT_");
      await harness.waitForRenderBump(page, typeSeq);
      await expect
        .poll(() =>
          page.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? ""),
        )
        .toContain("OFFLINE_EDIT_");

      await page.getByTestId(TEST_IDS.btnLangEn).click();
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await expect(page.getByTestId(TEST_IDS.btnHelpGuide)).toHaveText("Help");
      const textAfterEn = await page.evaluate(
        () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
      );
      expect(textAfterEn).toContain("OFFLINE_EDIT_");
      expect(harness.getConsoleAndPageErrors()).toEqual([]);
    } finally {
      await ctx2.close();
    }

    // 3) Header subflow edit -> click EN -> header edit preserved
    const ctx3 = await browser.newContext();
    try {
      const page = await ctx3.newPage();
      await page.goto("/");
      await harness.waitForHarnessReady(page);
      await page.getByTestId(toolbarBtnTestId("edit_header")).click();
      await expect(page.getByTestId(TEST_IDS.subflowBanner)).toBeVisible();
      const hdrSeq = await harness.getRenderSeq(page);
      await page.keyboard.type("HDR_EDIT_");
      await harness.waitForRenderBump(page, hdrSeq);
      await page.getByTestId(TEST_IDS.btnExitSubflow).click();
      await expect(page.getByTestId(TEST_IDS.subflowBanner)).toHaveCount(0);

      await page.getByTestId(TEST_IDS.btnLangEn).click();
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await expect(page.getByTestId(TEST_IDS.btnHelpGuide)).toHaveText("Help");

      await page.getByTestId(toolbarBtnTestId("edit_header")).click();
      await expect(page.getByTestId(TEST_IDS.subflowBanner)).toBeVisible();
      const headerText = await page.evaluate(
        () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("header") ?? "",
      );
      expect(headerText).toContain("HDR_EDIT_");
      await page.getByTestId(TEST_IDS.btnExitSubflow).click();
      expect(harness.getConsoleAndPageErrors()).toEqual([]);
    } finally {
      await ctx3.close();
    }

    // 4) 2-tab v0 Live Sync (Tab A Leader + Tab B Follower both at v0 in ZH) -> Tab A clicks EN
    //    -> Tab A stays Leader (no failover / snap-back), UI switches to EN cleanly
    const ctx4 = await browser.newContext();
    try {
      const pageA = await ctx4.newPage();
      await pageA.goto("/");
      await harness.waitForHarnessReady(pageA);
      await expect
        .poll(() =>
          pageA.evaluate(() => window.__DOC_ENGINE_HARNESS__?.getCollabStatus?.()?.isLeader),
        )
        .toBe(true);
      const statusABefore = await pageA.evaluate(() =>
        window.__DOC_ENGINE_HARNESS__?.getCollabStatus?.(),
      );
      expect(statusABefore?.version).toBe(0);

      const pageB = await ctx4.newPage();
      await pageB.goto("/");
      await harness.waitForHarnessReady(pageB);
      await expect
        .poll(() =>
          pageB.evaluate(() => {
            const st = window.__DOC_ENGINE_HARNESS__?.getCollabStatus?.();
            return st && st.mode === "LIVE" && !st.isLeader ? st.leaderId : null;
          }),
        )
        .toBe(statusABefore?.clientId ?? "");

      await pageA.getByTestId(TEST_IDS.btnLangEn).click();
      await expect(pageA.locator("html")).toHaveAttribute("lang", "en");
      await expect(pageA.getByTestId(TEST_IDS.btnHelpGuide)).toHaveText("Help");

      // Wait for any BroadcastChannel election/snapshot bounce to settle if a bug exists
      await expect
        .poll(
          () =>
            pageA.evaluate(() => {
              const st = window.__DOC_ENGINE_HARNESS__?.getCollabStatus?.();
              return st ? `${st.isLeader}:${st.term}:${st.leaderId}` : "";
            }),
          { timeout: 2000 },
        )
        .toBe(`true:${statusABefore?.term}:${statusABefore?.clientId}`);

      const statusAAfter = await pageA.evaluate(() =>
        window.__DOC_ENGINE_HARNESS__?.getCollabStatus?.(),
      );
      expect(statusAAfter?.isLeader).toBe(true);
      expect(statusAAfter?.term).toBe(statusABefore?.term);
      expect(statusAAfter?.leaderId).toBe(statusABefore?.clientId);

      // Tab A did not reload template over live room: UI is EN, body stays the synced ZH doc
      const bodyA = await pageA.evaluate(
        () => window.__DOC_ENGINE_HARNESS__?.getDocumentText("body") ?? "",
      );
      expect(bodyA).toContain("项目总览与九层架构");
      expect(harness.getConsoleAndPageErrors()).toEqual([]);
    } finally {
      await ctx4.close();
    }
  });
});
