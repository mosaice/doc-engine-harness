import { describe, expect, it } from "vitest";
import { CANVAS_COPY, type MountedDocumentEditor } from "../../host/index.ts";
import commandsSpecJson from "../../spec/commands-and-denials.json" with { type: "json" };
import { createDocument, createParagraph, createText } from "../../src/l0-model/index.ts";
import type {
  CommandEvaluationItem,
  CommandId,
  CommandStateSnapshot,
} from "../../src/l3-commands/index.ts";
import {
  DEFAULT_LOCALE,
  DENIAL_COPY,
  describeDenial,
  formatCopy,
  isLocale,
  LOCALE_STORAGE_KEY,
  ONBOARDING_DISMISSED_KEY,
  readOnboardingDismissed,
  readStoredLocale,
  storeLocale,
  storeOnboardingDismissed,
  UI_COPY,
} from "../../workbench/i18n.ts";
import {
  friendlyPacketSummary,
  friendlyStepDescription,
  friendlyStepKind,
} from "../../workbench/step-copy.ts";
import { TEMPLATE_PRESETS } from "../../workbench/templates.ts";
import {
  applyTextColorAction,
  executeToolbarAction,
  isToolbarToggleButton,
  resolveTextColorControlState,
  resolveToolbarButtonState,
  TEXT_COLOR_SWATCHES,
  TOOLBAR_GROUPS,
  type ToolbarActionContext,
} from "../../workbench/toolbar-defs.ts";

function makeMemoryStorage(initial: Record<string, string> = {}): {
  data: Record<string, string>;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
} {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? (data[key] ?? null) : null),
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

function makeEditorStub(overrides: {
  readonly formatPainterMode?: () => "inactive" | "single" | "continuous";
  readonly activeZone?: () => "body" | "header" | "footer";
  readonly dispatchResult?: () => { status: "denied"; denialCode: string; messageZh: string };
}): MountedDocumentEditor {
  const doc = createDocument([createParagraph([createText("Hello")])]);
  return {
    getFormatPainterMode: overrides.formatPainterMode ?? (() => "inactive"),
    clickFormatPainter: () => "single",
    doubleClickFormatPainter: () => "continuous",
    getActiveZone: overrides.activeZone ?? (() => "body"),
    getCaretPageIndex: () => 0,
    getSubflowManager: () => ({ getActiveSession: () => null }),
    getEngine: () => ({
      getState: () => ({ doc, selection: { head: 1, anchor: 1, kind: "text" } }),
      getLayout: () => ({ pages: [{}] }),
    }),
    getMeasurer: () => ({}),
    dispatch: () => overrides.dispatchResult?.() ?? { status: "noop" },
  } as unknown as MountedDocumentEditor;
}

function makeSnapshot(
  entries: Partial<
    Record<CommandId, boolean | { enabled: boolean; denialCode: string | null }>
  > = {},
  activeTextColor: string | null = null,
  extra: Partial<
    Pick<
      CommandStateSnapshot,
      "activeHeadingLevel" | "activeParagraphAlign" | "activeListNumId" | "selectionEmpty"
    >
  > = {},
): CommandStateSnapshot {
  const defaultItem = (id: string): CommandEvaluationItem => ({
    id: id as CommandId,
    label: id,
    enabled: true,
    active: false,
    denialCode: null,
  });
  const resolve = (id: string): CommandEvaluationItem => {
    const override = entries[id as CommandId];
    if (override === undefined) return defaultItem(id);
    if (typeof override === "boolean") return { ...defaultItem(id), enabled: override };
    return {
      ...defaultItem(id),
      enabled: override.enabled,
      denialCode: override.denialCode as never,
    };
  };
  return {
    revision: 1,
    activeSectionOrientation: "portrait",
    activeTextColor,
    activeHeadingLevel: extra.activeHeadingLevel ?? 0,
    activeParagraphAlign: extra.activeParagraphAlign ?? "left",
    activeListNumId: extra.activeListNumId ?? null,
    selectionEmpty: extra.selectionEmpty ?? true,
    selectionSummary: "",
    items: new Proxy({} as Record<CommandId, CommandEvaluationItem>, {
      get: (_target, prop: string) => resolve(prop),
    }),
  };
}

function makeActionContext(
  editor: MountedDocumentEditor,
  overrides: Partial<ToolbarActionContext> = {},
): ToolbarActionContext & { readonly notifications: string[] } {
  const notifications: string[] = [];
  return {
    editor,
    isTimeTravelReadOnly: false,
    hideWhitespace: false,
    onToggleHideWhitespace: () => {},
    onOpenAnnotationBar: () => {},
    onNotify: (msg) => {
      notifications.push(msg);
    },
    notifications,
    ...overrides,
  };
}

const allToolbarItems = TOOLBAR_GROUPS.flatMap((g) => g.items);
const itemByKey = (key: string) => {
  const item = allToolbarItems.find((i) => i.testIdKey === key);
  if (!item) throw new Error(`missing toolbar item ${key}`);
  return item;
};

describe("i18n locale storage and copy completeness", () => {
  it("defaults to Chinese, validates locales, persists and tolerates storage failures", () => {
    expect(DEFAULT_LOCALE).toBe("zh");
    expect(isLocale("zh")).toBe(true);
    expect(isLocale("en")).toBe(true);
    expect(isLocale("fr")).toBe(false);
    expect(isLocale(null)).toBe(false);

    const storage = makeMemoryStorage();
    expect(readStoredLocale(storage)).toBe("zh");
    storeLocale("en", storage);
    expect(storage.data[LOCALE_STORAGE_KEY]).toBe("en");
    expect(readStoredLocale(storage)).toBe("en");
    storage.setItem(LOCALE_STORAGE_KEY, "garbage");
    expect(readStoredLocale(storage)).toBe("zh");

    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readStoredLocale(throwing)).toBe("zh");
    expect(() => storeLocale("en", throwing)).not.toThrow();
  });

  it("keeps zh and en copy structurally identical with non-empty strings", () => {
    const walk = (zh: unknown, en: unknown, path: string): void => {
      if (typeof zh === "string") {
        expect(typeof en, `${path} must be a string in EN`).toBe("string");
        expect(zh.trim().length, `${path} zh must be non-empty`).toBeGreaterThan(0);
        expect((en as string).trim().length, `${path} en must be non-empty`).toBeGreaterThan(0);
        const zhPlaceholders = [...zh.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
        const enPlaceholders = [...(en as string).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
        expect(enPlaceholders, `${path} placeholder parity`).toEqual(zhPlaceholders);
        return;
      }
      if (Array.isArray(zh)) {
        expect(Array.isArray(en), `${path} must be an array in EN`).toBe(true);
        expect((en as unknown[]).length, `${path} array length parity`).toBe(zh.length);
        zh.forEach((entry, idx) => {
          walk(entry, (en as unknown[])[idx], `${path}[${idx}]`);
        });
        return;
      }
      if (zh && typeof zh === "object") {
        expect(en && typeof en === "object", `${path} must be an object in EN`).toBe(true);
        const zhKeys = Object.keys(zh).sort();
        const enKeys = Object.keys(en as Record<string, unknown>).sort();
        expect(enKeys, `${path} key parity`).toEqual(zhKeys);
        for (const key of zhKeys) {
          walk(
            (zh as Record<string, unknown>)[key],
            (en as Record<string, unknown>)[key],
            `${path}.${key}`,
          );
        }
        return;
      }
      expect(zh, `${path} unexpected primitive`).toBe(en);
    };
    walk(UI_COPY.zh, UI_COPY.en, "UI_COPY");
  });

  it("formatCopy replaces known placeholders and preserves unknown ones", () => {
    expect(formatCopy("第 {page}/{total} 页 · 位置 {pos}", { page: 1, total: 3, pos: 7 })).toBe(
      "第 1/3 页 · 位置 7",
    );
    expect(formatCopy("当前 {n} 条 / {missing}", { n: 2 })).toBe("当前 2 条 / {missing}");
  });

  it("maps every spec denial code to plain-language zh and en explanations", () => {
    const codes = Object.keys(commandsSpecJson.denialCodes);
    expect(codes.length).toBeGreaterThanOrEqual(12);
    for (const code of codes) {
      expect(DENIAL_COPY[code], `DENIAL_COPY missing ${code}`).toBeDefined();
      const zh = describeDenial("zh", code);
      const en = describeDenial("en", code);
      expect(zh.length).toBeGreaterThan(4);
      expect(en.length).toBeGreaterThan(4);
      // Plain language: never leak the raw engine code as the primary message.
      expect(zh).not.toContain(code);
      expect(en).not.toContain(code);
    }
    expect(describeDenial("zh", "UNKNOWN_CODE")).toContain("UNKNOWN_CODE");
    expect(describeDenial("en", undefined)).toBe("Not available in this state");
  });

  it("template presets expose both Chinese and English labels", () => {
    for (const preset of TEMPLATE_PRESETS) {
      expect(preset.labelZh.length).toBeGreaterThan(1);
      expect(preset.label.length).toBeGreaterThan(1);
      expect(/[\u4e00-\u9fff]/.test(preset.labelZh), `${preset.id} zh label`).toBe(true);
    }
  });
});

describe("grouped bilingual toolbar descriptors & tooltip resolution", () => {
  it("exposes familiar Chinese group labels and complete zh/en tooltip metadata per item", () => {
    expect(TOOLBAR_GROUPS.map((g) => g.id)).toEqual([
      "history",
      "style",
      "paragraph",
      "table",
      "layout",
      "fields",
      "subflows",
      "review",
    ]);
    expect(TOOLBAR_GROUPS.map((g) => g.labelZh)).toEqual([
      "历史 / 剪贴板",
      "文字样式",
      "段落",
      "插入 · 表格",
      "插入 · 图框 / 分节",
      "动态域 · 页码",
      "页眉 / 页脚",
      "审阅与视图",
    ]);
    for (const group of TOOLBAR_GROUPS) {
      expect(group.labelZh.length).toBeGreaterThan(0);
      expect(group.labelEn.length).toBeGreaterThan(0);
    }
    for (const item of allToolbarItems) {
      expect(item.labelZh ?? "", `${item.testIdKey} needs labelZh`).not.toBe("");
      expect(item.tipZh ?? "", `${item.testIdKey} needs tipZh`).not.toBe("");
      expect(item.tipEn ?? "", `${item.testIdKey} needs tipEn`).not.toBe("");
      expect(/[\u4e00-\u9fff]/.test(item.labelZh ?? ""), `${item.testIdKey} zh label`).toBe(true);
    }
  });

  it("resolves Chinese labels, shortcut hints, disabled reasons and time-travel explanations", () => {
    const editor = makeEditorStub({});
    const ctx = makeActionContext(editor, { locale: "zh" });
    const snapshot = makeSnapshot();

    const bold = resolveToolbarButtonState(itemByKey("toggle_bold"), snapshot, ctx, "zh");
    expect(bold.label).toBe("加粗");
    expect(bold.disabled).toBe(false);
    expect(bold.title).toContain("加粗");
    expect(bold.title).toContain("Ctrl/⌘+B");
    expect(bold.title).toContain("把选中的文字加粗");

    const undo = resolveToolbarButtonState(itemByKey("undo"), snapshot, ctx, "zh");
    expect(undo.title).toContain("撤销上一步操作");
    expect(undo.title).toContain("Ctrl/⌘+Z");

    const redo = resolveToolbarButtonState(itemByKey("redo"), snapshot, ctx, "zh");
    expect(redo.title).toContain("Ctrl/⌘+Shift+Z");
    expect(redo.title).toContain("Ctrl/⌘+Y");

    // Disabled in a table-focused state: plain Chinese reason, no raw denial code
    const roSnap = makeSnapshot({
      toggle_bold: { enabled: false, denialCode: "READ_ONLY_DOCUMENT" },
      insert_table_row: { enabled: false, denialCode: "NO_TABLE_IN_CONTEXT" },
    });
    const roBold = resolveToolbarButtonState(itemByKey("toggle_bold"), roSnap, ctx, "zh");
    expect(roBold.disabled).toBe(true);
    expect(roBold.title).toContain("只读模式");
    expect(roBold.title).not.toContain("READ_ONLY_DOCUMENT");
    const noTable = resolveToolbarButtonState(itemByKey("insert_table_row"), roSnap, ctx, "zh");
    expect(noTable.title).toContain("仅当光标在表格内");

    // Time-travel read-only blocks editing with a readable explanation, crop stays usable
    const ttCtx = makeActionContext(editor, { isTimeTravelReadOnly: true, locale: "zh" });
    const ttBold = resolveToolbarButtonState(itemByKey("toggle_bold"), snapshot, ttCtx, "zh");
    expect(ttBold.disabled).toBe(true);
    expect(ttBold.title).toContain("历史快照回溯");
    expect(ttBold.title).toContain("回到实时");
    const ttCrop = resolveToolbarButtonState(itemByKey("crop_whitespace"), snapshot, ttCtx, "zh");
    expect(ttCrop.disabled).toBe(false);

    // Default locale (legacy callers) keeps English wording: plain language, no raw denial code
    const legacyBold = resolveToolbarButtonState(itemByKey("toggle_bold"), roSnap, ctx);
    expect(legacyBold.title).toContain("Unavailable");
    expect(legacyBold.title).not.toContain("READ_ONLY_DOCUMENT");
    expect(legacyBold.title).not.toMatch(/\[[A-Z_]{6,}\]/);
    expect(legacyBold.denialCode).toBe("READ_ONLY_DOCUMENT");

    const enCtx = makeActionContext(editor, { locale: "en" });
    const enNoTable = resolveToolbarButtonState(itemByKey("insert_table_row"), roSnap, enCtx, "en");
    expect(enNoTable.title).toContain("Add Row Below — Unavailable");
    expect(enNoTable.title).toContain("Only available when the cursor is inside a table");
    expect(enNoTable.title).not.toContain("NO_TABLE_IN_CONTEXT");
    expect(enNoTable.denialCode).toBe("NO_TABLE_IN_CONTEXT");

    // English time-travel tooltip keeps purpose + a concrete recovery instruction
    const enTtCtx = makeActionContext(editor, { isTimeTravelReadOnly: true, locale: "en" });
    const enTtBold = resolveToolbarButtonState(itemByKey("toggle_bold"), snapshot, enTtCtx, "en");
    expect(enTtBold.disabled).toBe(true);
    expect(enTtBold.title).toContain("Time-Travel Read-Only");
    expect(enTtBold.title).toContain("Return to Live");
    expect(enTtBold.title).not.toMatch(/\[[A-Z_]{6,}\]/);
  });

  it("localizes format painter click/double-click lock labels in both languages", () => {
    let mode: "inactive" | "single" | "continuous" = "inactive";
    const editor = makeEditorStub({ formatPainterMode: () => mode });
    const snapshot = makeSnapshot();
    const ctx = makeActionContext(editor, { locale: "zh" });
    const fp = itemByKey("format_painter");

    expect(resolveToolbarButtonState(fp, snapshot, ctx, "zh").label).toBe("格式刷");
    mode = "single";
    expect(resolveToolbarButtonState(fp, snapshot, ctx, "zh").label).toBe("格式刷（已就绪）");
    mode = "continuous";
    const locked = resolveToolbarButtonState(fp, snapshot, ctx, "zh");
    expect(locked.label).toBe("格式刷（连续锁定）");
    expect(locked.active).toBe(true);
    expect(locked.title).toContain("单击");
    expect(locked.title).toContain("双击");

    mode = "single";
    expect(resolveToolbarButtonState(fp, snapshot, ctx, "en").label).toBe("Painter (Armed)");
    mode = "continuous";
    expect(resolveToolbarButtonState(fp, snapshot, ctx, "en").label).toBe("Painter (Locked)");
  });

  it("localizes toast notifications for time-travel blocking and mapped command denials", () => {
    const editor = makeEditorStub({
      dispatchResult: () => ({
        status: "denied",
        denialCode: "ANNOTATION_RANGE_INVALID",
        messageZh: "raw engine message",
      }),
    });
    const ttCtx = makeActionContext(editor, { isTimeTravelReadOnly: true, locale: "zh" });
    executeToolbarAction(itemByKey("insert_table"), ttCtx);
    expect(ttCtx.notifications[0]).toContain("回到实时");
    expect(ttCtx.notifications[0]).not.toContain("Return to Live");

    const enCtx = makeActionContext(editor, { isTimeTravelReadOnly: true, locale: "en" });
    executeToolbarAction(itemByKey("insert_table"), enCtx);
    expect(enCtx.notifications[0]).toBe(UI_COPY.en.toasts.timeTravelBlocked);
    expect(enCtx.notifications[0]).toContain("Return to Live");

    if (itemByKey("insert_table").kind !== "command") throw new Error("expected command kind");
    const denyCtx = makeActionContext(editor, { locale: "zh" });
    executeToolbarAction(itemByKey("insert_table"), denyCtx);
    expect(denyCtx.notifications[0]).toContain("请先选中一段文字");
    expect(denyCtx.notifications[0]).not.toContain("ANNOTATION_RANGE_INVALID");
  });
});

describe("toggle semantics: aria-pressed only on real two-state toolbar buttons", () => {
  it("classifies toggles vs. one-shot actions", () => {
    const toggles = [
      "format_painter",
      "heading_0",
      "heading_1",
      "heading_2",
      "toggle_bold",
      "toggle_italic",
      "toggle_underline",
      "align_left",
      "align_center",
      "align_right",
      "list_bullet",
      "list_ordered",
      "set_section_orientation",
      "crop_whitespace",
      "revision_guard",
      "read_only",
      "edit_header",
      "edit_footer",
    ];
    const actions = [
      "undo",
      "redo",
      "insert_table",
      "insert_table_row",
      "delete_table_row",
      "clear_table_cells",
      "insert_floating_box",
      "insert_section_break",
      "insert_page_number",
      "insert_num_pages",
      "add_comment",
      "add_bookmark",
      "text_color",
    ];
    for (const key of toggles) {
      expect(isToolbarToggleButton(itemByKey(key)), `${key} must be a toggle`).toBe(true);
    }
    for (const key of actions) {
      expect(isToolbarToggleButton(itemByKey(key)), `${key} must be an action`).toBe(false);
    }
    expect(allToolbarItems.filter(isToolbarToggleButton).length + actions.length).toBe(
      allToolbarItems.length,
    );
  });
});

describe("canvas-painted strings localize (badges + float label)", () => {
  it("never shows a bare unexplained === marker and keeps both locales complete", () => {
    expect(CANVAS_COPY.zh.badgeReused(1)).toBe("第 1 页 · 复用");
    expect(CANVAS_COPY.zh.badgeReflowed(2)).toBe("第 2 页 · 重排");
    expect(CANVAS_COPY.zh.badgeEarlyExit(3)).toBe("第 3 页 · 收敛边界");
    expect(CANVAS_COPY.zh.floatLabel).toBe("环绕图框");
    expect(CANVAS_COPY.zh.floatDragLabel).toBe("拖动环绕图框");
    for (const text of [
      CANVAS_COPY.zh.badgeReused(1),
      CANVAS_COPY.zh.badgeReflowed(1),
      CANVAS_COPY.zh.badgeEarlyExit(1),
    ]) {
      expect(text).not.toContain("===");
      expect(/[\u4e00-\u9fff]/.test(text)).toBe(true);
    }

    expect(CANVAS_COPY.en.badgeReused(1)).toBe("P1 · Reused");
    expect(CANVAS_COPY.en.badgeReflowed(12)).toBe("P12 · Reflowed");
    expect(CANVAS_COPY.en.badgeEarlyExit(4)).toBe("P4 · Early-Exit Boundary");
    expect(CANVAS_COPY.en.floatLabel).toBe("Floating Box");
    expect(CANVAS_COPY.en.floatDragLabel).toBe("Drag Floating Box");
  });
});

describe("onboarding dismissal persists through the guarded storage helper", () => {
  it("reads, writes and tolerates throwing storage", () => {
    const storage = makeMemoryStorage();
    expect(readOnboardingDismissed(storage)).toBe(false);
    storeOnboardingDismissed(storage);
    expect(storage.data[ONBOARDING_DISMISSED_KEY]).toBe("1");
    expect(readOnboardingDismissed(storage)).toBe(true);

    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readOnboardingDismissed(throwing)).toBe(false);
    expect(() => storeOnboardingDismissed(throwing)).not.toThrow();
  });
});

describe("plain-language step summaries for the Architecture Lab", () => {
  it("localizes L5 step kinds and descriptions", () => {
    expect(friendlyStepKind("zh", "replace")).toBe("替换文字");
    expect(friendlyStepKind("zh", "mark")).toBe("改格式");
    expect(friendlyStepKind("en", "replace")).toBe("Replace text");
    expect(friendlyStepKind("en", "unknown_kind")).toBe("unknown_kind");

    expect(friendlyStepDescription("zh", "Replace(32..32, slice=7)")).toBe(
      "替换第 32–32 字，写入 7 字",
    );
    expect(friendlyStepDescription("en", "Replace(2..4, slice=0)")).toBe(
      "Replace chars 2–4 with 0 chars",
    );
    expect(friendlyStepDescription("zh", "Mark(add bold 27..48)")).toBe("应用加粗 · 第 27–48 字");
    expect(friendlyStepDescription("en", "Mark(remove italic 5..9)")).toBe(
      "Remove italic · chars 5–9",
    );
    expect(friendlyStepDescription("zh", "Attr(pos=-1)")).toBe("修改整篇文档的属性");
    expect(friendlyStepDescription("en", "Attr(pos=12)")).toBe("Change block attributes at 12");
    expect(friendlyStepDescription("en", "Annotation(upsert comment:c_1 [48..109])")).toBe(
      "Save (comment) · chars 48–109",
    );
    expect(friendlyStepDescription("zh", 'Mark(add text_color{"color":"#dc2626"} 1..6)')).toBe(
      "应用文字颜色 (#dc2626) · 第 1–6 字",
    );
    expect(friendlyStepDescription("en", "Mark(remove text_color 1..6)")).toBe(
      "Remove text color · chars 1–6",
    );
    expect(friendlyStepDescription("en", "SomethingUnknown(1)")).toBe("SomethingUnknown(1)");
  });

  it("localizes OT packet and delivery summaries", () => {
    expect(friendlyPacketSummary("zh", "toggle_bold (Mark(add bold 27..48))")).toBe(
      "加粗：应用加粗 · 第 27–48 字",
    );
    expect(friendlyPacketSummary("en", "insert_text (Replace(32..32, slice=7))")).toBe(
      "Insert text: Replace chars 32–32 with 7 chars",
    );
    expect(
      friendlyPacketSummary("en", "Delivered B→A: insert_text (Replace(32..32, slice=7)) (v2)"),
    ).toBe("Delivered B→A: Insert text: Replace chars 32–32 with 7 chars (v2)");
    expect(
      friendlyPacketSummary("zh", "Rebased A→B: toggle_bold (Mark(add bold 27..48)) (v2→v3)"),
    ).toBe("重排 A→B：加粗：应用加粗 · 第 27–48 字（v2→v3）");
    expect(friendlyPacketSummary("en", "toggle_bold (+2 more)")).toBe("Bold (2 more steps)");
    expect(friendlyPacketSummary("zh", "noop")).toBe("无变化");
  });
});

describe("subflow forbidden commands and collapsed add_comment guard", () => {
  it("disables section break/orientation inside an active header/footer subflow", () => {
    const doc = createDocument([createParagraph([createText("Header")])]);
    const editor = {
      getFormatPainterMode: () => "inactive",
      getActiveZone: () => "header",
      getSubflowManager: () => ({
        getActiveSession: () => ({
          kind: "header",
          state: { doc, selection: { head: 1, anchor: 1, kind: "text" } },
        }),
      }),
      getEngine: () => ({
        getState: () => ({ doc, selection: { head: 1, anchor: 1, kind: "text" } }),
        getLayout: () => ({ pages: [{}] }),
      }),
    } as unknown as MountedDocumentEditor;
    const ctx = makeActionContext(editor, { locale: "zh" });
    const snapshot = makeSnapshot();

    const brk = resolveToolbarButtonState(itemByKey("insert_section_break"), snapshot, ctx, "zh");
    expect(brk.disabled).toBe(true);
    expect(brk.denialCode).toBe("SECTION_BREAK_IN_SUBFLOW_FORBIDDEN");
    expect(brk.title).toContain("页眉/页脚");
    expect(brk.title).not.toContain("SECTION_BREAK_IN_SUBFLOW_FORBIDDEN");

    const ori = resolveToolbarButtonState(
      itemByKey("set_section_orientation"),
      snapshot,
      ctx,
      "en",
    );
    expect(ori.disabled).toBe(true);
    expect(ori.denialCode).toBe("SECTION_ORIENTATION_IN_SUBFLOW_FORBIDDEN");
    expect(ori.title).toContain("Return to the body");
    expect(ori.title).not.toContain("SECTION_ORIENTATION_IN_SUBFLOW_FORBIDDEN");
  });

  it("disables add_comment when selection is collapsed and enables it when expanded", () => {
    const doc = createDocument([createParagraph([createText("Hello world")])]);
    const editor = {
      getFormatPainterMode: () => "inactive",
      getActiveZone: () => "body",
      getCaretPageIndex: () => 0,
      getSubflowManager: () => ({ getActiveSession: () => null }),
      getEngine: () => ({
        getState: () => ({ doc, selection: { head: 1, anchor: 1, kind: "text" as const } }),
        getLayout: () => ({ pages: [{}] }),
      }),
    } as unknown as MountedDocumentEditor;
    const ctx = makeActionContext(editor, { locale: "zh" });

    const collapsed = resolveToolbarButtonState(
      itemByKey("add_comment"),
      makeSnapshot({}, null, { selectionEmpty: true }),
      ctx,
      "zh",
    );
    expect(collapsed.disabled).toBe(true);
    expect(collapsed.denialCode).toBe("ANNOTATION_RANGE_INVALID");
    expect(collapsed.title).toContain("请先选中一段文字");

    const expanded = resolveToolbarButtonState(
      itemByKey("add_comment"),
      makeSnapshot({}, null, { selectionEmpty: false }),
      ctx,
      "zh",
    );
    expect(expanded.disabled).toBe(false);
    expect(expanded.denialCode).toBeUndefined();
  });

  it("disables add_comment and add_bookmark inside an active subflow even with expanded selection", () => {
    const doc = createDocument([createParagraph([createText("Header title")])]);
    const editor = {
      getFormatPainterMode: () => "inactive",
      getActiveZone: () => "header",
      getSubflowManager: () => ({
        getActiveSession: () => ({
          kind: "header",
          state: { doc, selection: { head: 1, anchor: 8, kind: "text" } },
        }),
      }),
      getEngine: () => ({
        getState: () => ({ doc, selection: { head: 1, anchor: 8, kind: "text" } }),
        getLayout: () => ({ pages: [{}] }),
      }),
    } as unknown as MountedDocumentEditor;
    const ctx = makeActionContext(editor, { locale: "zh" });
    const snapshot = makeSnapshot();

    const commentZh = resolveToolbarButtonState(itemByKey("add_comment"), snapshot, ctx, "zh");
    expect(commentZh.disabled).toBe(true);
    expect(commentZh.active).toBe(false);
    expect(commentZh.title).toContain("页眉");

    const bookmarkEn = resolveToolbarButtonState(itemByKey("add_bookmark"), snapshot, ctx, "en");
    expect(bookmarkEn.disabled).toBe(true);
    expect(bookmarkEn.active).toBe(false);
    expect(bookmarkEn.title.toLowerCase()).toContain("header");
  });

  it("projects Text Color control state from L9 CommandStateSnapshot in both locales and handles read-only/time-travel", () => {
    const dispatched: Array<{ cmd: string; params: unknown }> = [];
    const editor = {
      ...makeEditorStub({}),
      dispatch: (cmd: string, params?: unknown) => {
        dispatched.push({ cmd, params });
        return { status: "noop" };
      },
    } as unknown as MountedDocumentEditor;
    const ctx = makeActionContext(editor, { locale: "zh" });

    expect(TEXT_COLOR_SWATCHES.length).toBeGreaterThanOrEqual(6);
    const activeSnap = makeSnapshot({}, "#dc2626");
    const zhState = resolveTextColorControlState(activeSnap, ctx, "zh");
    expect(zhState.activeColor).toBe("#dc2626");
    expect(zhState.disabled).toBe(false);
    expect(zhState.label).toBe("颜色");
    expect(zhState.title).toContain("颜色");

    // Text Color is declared inside TOOLBAR_GROUPS["style"] and resolves identically via resolveToolbarButtonState
    const styleGroup = TOOLBAR_GROUPS.find((g) => g.id === "style");
    const colorItem = styleGroup?.items.find((i) => i.kind === "text_color");
    expect(colorItem?.testIdKey).toBe("text_color");
    const resolvedColorBtn = resolveToolbarButtonState(colorItem!, activeSnap, ctx, "zh");
    expect(resolvedColorBtn.active).toBe(true);
    expect(resolvedColorBtn.disabled).toBe(false);
    expect(resolvedColorBtn.label).toBe("颜色");
    expect(resolvedColorBtn.title).toBe(zhState.title);

    const enState = resolveTextColorControlState(activeSnap, ctx, "en");
    expect(enState.label).toBe("Color");
    expect(enState.activeColor).toBe("#dc2626");

    const roSnap = makeSnapshot({
      set_mark: { enabled: false, denialCode: "READ_ONLY_DOCUMENT" },
    });
    const roState = resolveTextColorControlState(roSnap, ctx, "zh");
    expect(roState.disabled).toBe(true);
    expect(roState.denialCode).toBe("READ_ONLY_DOCUMENT");
    expect(roState.title).toContain("只读模式");
    expect(roState.title).not.toContain("READ_ONLY_DOCUMENT");

    const ttState = resolveTextColorControlState(
      activeSnap,
      makeActionContext(editor, { isTimeTravelReadOnly: true, locale: "en" }),
      "en",
    );
    expect(ttState.disabled).toBe(true);
    expect(ttState.title).toContain("Return to Live");

    applyTextColorAction("#dc2626", ctx);
    applyTextColorAction(null, ctx);
    expect(dispatched).toEqual([
      {
        cmd: "set_mark",
        params: { mark: { type: "text_color", attrs: { color: "#dc2626" } }, op: "add" },
      },
      { cmd: "set_mark", params: { mark: "text_color", op: "remove" } },
    ]);
  });
});
