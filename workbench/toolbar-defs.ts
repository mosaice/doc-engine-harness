import type { MountedDocumentEditor } from "../host/index.ts";
import type { CommandId, CommandParams, CommandStateSnapshot } from "../src/l1-input/index.ts";
import {
  projectTextColorViewModel,
  projectToolbarViewModel,
  type ToolbarButtonViewModel,
} from "../src/l9-view/index.ts";
import type { IconName } from "./components/icons.tsx";
import type { Locale } from "./i18n.ts";
import { describeDenial, formatCopy, UI_COPY } from "./i18n.ts";

export interface ToolbarActionContext {
  readonly editor: MountedDocumentEditor;
  readonly isTimeTravelReadOnly: boolean;
  readonly hideWhitespace: boolean;
  readonly onToggleHideWhitespace: () => void;
  readonly onOpenAnnotationBar: (kind: "comment" | "bookmark") => void;
  readonly onNotify: (message: string) => void;
  /** Active UI locale used for denial toasts; defaults to English for legacy callers. */
  readonly locale?: Locale;
}

export interface ToolbarButtonDescriptor {
  readonly testIdKey: string;
  /** Legacy / English base label (kept stable for unit tests and default-locale callers). */
  readonly label: string;
  readonly shortLabel?: string;
  readonly labelZh?: string;
  readonly tipZh?: string;
  readonly tipEn?: string;
  readonly shortcut?: string;
  readonly icon?: IconName;
  /** Render a thin divider before this button inside its group. */
  readonly dividerBefore?: boolean;
  readonly commandId?: CommandId;
  readonly params?: CommandParams;
  readonly kind:
    | "command"
    | "undo"
    | "redo"
    | "format_painter"
    | "text_color"
    | "edit_header"
    | "edit_footer"
    | "crop_whitespace"
    | "revision_guard"
    | "read_only"
    | "add_comment"
    | "add_bookmark";
  readonly activeCheck?: (ctx: ToolbarActionContext, snapshot: CommandStateSnapshot) => boolean;
  /**
   * True for buttons with a real two-state (pressed / not pressed) meaning whose pressed state
   * comes from the command snapshot (e.g. Bold, Italic) rather than `activeCheck`.
   */
  readonly isToggle?: boolean;
}

/** Whether a toolbar button carries a meaningful `aria-pressed` state (toggle vs. plain action). */
export function isToolbarToggleButton(item: ToolbarButtonDescriptor): boolean {
  return item.isToggle === true || item.activeCheck !== undefined;
}

export interface ToolbarGroupDescriptor {
  readonly id: string;
  readonly label: string;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly items: readonly ToolbarButtonDescriptor[];
}

const projectedToolbarCache = new WeakMap<
  CommandStateSnapshot,
  ReadonlyMap<CommandId, ToolbarButtonViewModel>
>();

/**
 * Projects `CommandStateSnapshot` through pure L9 `projectToolbarViewModel` and indexes
 * the resulting `ToolbarButtonViewModel` list by `CommandId` (cached per immutable snapshot).
 */
export function getProjectedToolbarButton(
  snapshot: CommandStateSnapshot,
  commandId: CommandId,
): ToolbarButtonViewModel | undefined {
  let byId = projectedToolbarCache.get(snapshot);
  if (!byId) {
    const map = new Map<CommandId, ToolbarButtonViewModel>();
    for (const vm of projectToolbarViewModel(snapshot)) {
      map.set(vm.id, vm);
    }
    projectedToolbarCache.set(snapshot, map);
    byId = map;
  }
  return byId.get(commandId);
}

export function getCaretPageIndex(editor: MountedDocumentEditor): number {
  return editor.getCaretPageIndex();
}

const SHORTCUT_UNDO = "Ctrl/⌘+Z";
const SHORTCUT_REDO = "Ctrl/⌘+Shift+Z / Ctrl/⌘+Y";
const SHORTCUT_BOLD = "Ctrl/⌘+B";
const SHORTCUT_ITALIC = "Ctrl/⌘+I";
const SHORTCUT_UNDERLINE = "Ctrl/⌘+U";

export const TOOLBAR_GROUPS: readonly ToolbarGroupDescriptor[] = [
  {
    id: "history",
    label: "History & Clipboard",
    labelZh: "历史 / 剪贴板",
    labelEn: "History / Clipboard",
    items: [
      {
        testIdKey: "undo",
        label: "Undo",
        labelZh: "撤销",
        tipZh: "撤销上一步操作",
        tipEn: "Undo the last change",
        shortcut: SHORTCUT_UNDO,
        icon: "undo",
        kind: "undo",
      },
      {
        testIdKey: "redo",
        label: "Redo",
        labelZh: "重做",
        tipZh: "恢复刚刚撤销的操作",
        tipEn: "Redo the change you just undid",
        shortcut: SHORTCUT_REDO,
        icon: "redo",
        kind: "redo",
      },
      {
        testIdKey: "format_painter",
        label: "Format Painter",
        labelZh: "格式刷",
        tipZh:
          "复制当前光标处的格式并刷给下一处选中文字：单击只用一次，双击可连续刷多段（再点一次或按 Esc 取消）",
        tipEn:
          "Copy the formatting at the caret to the next selection: click once to use once, double-click to lock for repeated painting (click again or press Esc to cancel)",
        icon: "brush",
        kind: "format_painter",
        activeCheck: (ctx) => ctx.editor.getFormatPainterMode() !== "inactive",
      },
    ],
  },
  {
    id: "style",
    label: "Text Style",
    labelZh: "文字样式",
    labelEn: "Text Style",
    items: [
      {
        testIdKey: "heading_0",
        label: "Body",
        labelZh: "正文",
        tipZh: "设为普通正文段落（取消标题级别）",
        tipEn: "Set as a normal body paragraph (clear heading level)",
        commandId: "set_heading_level",
        params: { level: 0 },
        kind: "command",
        activeCheck: (_ctx, snapshot) => snapshot.activeHeadingLevel === 0,
      },
      {
        testIdKey: "heading_1",
        label: "H1",
        labelZh: "标题 1",
        tipZh: "把当前段落设为一级标题（大标题）",
        tipEn: "Set the current paragraph as Heading 1",
        commandId: "set_heading_level",
        params: { level: 1 },
        kind: "command",
        activeCheck: (_ctx, snapshot) => snapshot.activeHeadingLevel === 1,
      },
      {
        testIdKey: "heading_2",
        label: "H2",
        labelZh: "标题 2",
        tipZh: "把当前段落设为二级标题（小节标题）",
        tipEn: "Set the current paragraph as Heading 2",
        commandId: "set_heading_level",
        params: { level: 2 },
        kind: "command",
        activeCheck: (_ctx, snapshot) => snapshot.activeHeadingLevel === 2,
      },
      {
        testIdKey: "toggle_bold",
        label: "Bold",
        labelZh: "加粗",
        tipZh: "把选中的文字加粗；再点一次取消加粗",
        tipEn: "Make the selected text bold; click again to remove bold",
        shortcut: SHORTCUT_BOLD,
        dividerBefore: true,
        commandId: "toggle_bold",
        kind: "command",
        isToggle: true,
      },
      {
        testIdKey: "toggle_italic",
        label: "Italic",
        labelZh: "斜体",
        tipZh: "把选中的文字设为斜体；再点一次取消",
        tipEn: "Italicize the selected text; click again to remove italic",
        shortcut: SHORTCUT_ITALIC,
        commandId: "toggle_italic",
        kind: "command",
        isToggle: true,
      },
      {
        testIdKey: "toggle_underline",
        label: "Underline",
        labelZh: "下划线",
        tipZh: "给选中的文字加下划线；再点一次取消",
        tipEn: "Underline the selected text; click again to remove underline",
        shortcut: SHORTCUT_UNDERLINE,
        commandId: "toggle_underline",
        kind: "command",
        isToggle: true,
      },
      {
        testIdKey: "text_color",
        label: UI_COPY.en.toolbar.textColorLabel,
        labelZh: UI_COPY.zh.toolbar.textColorLabel,
        tipZh: UI_COPY.zh.toolbar.textColorTip,
        tipEn: UI_COPY.en.toolbar.textColorTip,
        commandId: "set_mark",
        kind: "text_color",
      },
    ],
  },
  {
    id: "paragraph",
    label: "Paragraph",
    labelZh: "段落",
    labelEn: "Paragraph",
    items: [
      {
        testIdKey: "align_left",
        label: "Align Left",
        labelZh: "左对齐",
        tipZh: "当前段落左对齐",
        tipEn: "Align the current paragraph to the left",
        icon: "alignLeft",
        commandId: "set_paragraph_align",
        params: { align: "left" },
        kind: "command",
        activeCheck: (_ctx, snapshot) => snapshot.activeParagraphAlign === "left",
      },
      {
        testIdKey: "align_center",
        label: "Align Center",
        labelZh: "居中",
        tipZh: "当前段落居中对齐",
        tipEn: "Center the current paragraph",
        icon: "alignCenter",
        commandId: "set_paragraph_align",
        params: { align: "center" },
        kind: "command",
        activeCheck: (_ctx, snapshot) => snapshot.activeParagraphAlign === "center",
      },
      {
        testIdKey: "align_right",
        label: "Align Right",
        labelZh: "右对齐",
        tipZh: "当前段落右对齐",
        tipEn: "Align the current paragraph to the right",
        icon: "alignRight",
        commandId: "set_paragraph_align",
        params: { align: "right" },
        kind: "command",
        activeCheck: (_ctx, snapshot) => snapshot.activeParagraphAlign === "right",
      },
      {
        testIdKey: "list_bullet",
        label: "Bullet List",
        labelZh: "无序列表",
        tipZh: "切换为项目符号列表（•）",
        tipEn: "Toggle a bulleted list (•)",
        icon: "bulletList",
        dividerBefore: true,
        commandId: "toggle_list",
        params: { listNumId: 1 },
        kind: "command",
        activeCheck: (_ctx, snapshot) => snapshot.activeListNumId === 1,
      },
      {
        testIdKey: "list_ordered",
        label: "Numbered List",
        labelZh: "有序列表",
        tipZh: "切换为编号列表（1. 2. 3.）",
        tipEn: "Toggle a numbered list (1. 2. 3.)",
        icon: "orderedList",
        commandId: "toggle_list",
        params: { listNumId: 2 },
        kind: "command",
        activeCheck: (_ctx, snapshot) => snapshot.activeListNumId === 2,
      },
    ],
  },
  {
    id: "table",
    label: "Insert Table",
    labelZh: "插入 · 表格",
    labelEn: "Insert · Table",
    items: [
      {
        testIdKey: "insert_table",
        label: "Insert Table",
        labelZh: "插入表格",
        tipZh: "在光标处插入一张 3×3 表格（光标已在表格内时不可嵌套）",
        tipEn: "Insert a 3×3 table at the caret (nesting inside a table is not supported)",
        icon: "table",
        commandId: "insert_table",
        kind: "command",
      },
      {
        testIdKey: "insert_table_row",
        label: "Add Row Below",
        labelZh: "下方加行",
        tipZh: "在当前表格行的下方插入一行；仅当光标在表格内可用",
        tipEn: "Insert a row below the current table row; only available inside a table",
        icon: "rowPlus",
        commandId: "insert_table_row",
        kind: "command",
      },
      {
        testIdKey: "delete_table_row",
        label: "Delete Row",
        labelZh: "删除当前行",
        tipZh: "删除光标所在的整行表格；仅当光标在表格内可用",
        tipEn: "Delete the table row containing the caret; only available inside a table",
        icon: "rowMinus",
        commandId: "delete_table_row",
        kind: "command",
      },
      {
        testIdKey: "clear_table_cells",
        label: "Clear Cells",
        labelZh: "清空单元格",
        tipZh: "清空当前选中（或光标所在）单元格里的内容；仅当光标在表格内可用",
        tipEn: "Clear the selected (or caret) table cells; only available inside a table",
        icon: "eraser",
        commandId: "clear_table_cells",
        kind: "command",
      },
    ],
  },
  {
    id: "layout",
    label: "Floats & Sections",
    labelZh: "插入 · 图框 / 分节",
    labelEn: "Insert · Float / Section",
    items: [
      {
        testIdKey: "insert_floating_box",
        label: "Floating Wrap Box",
        labelZh: "环绕图框",
        tipZh: "在页面正文旁插入可拖拽的浮动图形框，正文会自动环绕它排版；可拖动并一键撤销",
        tipEn:
          "Insert a draggable floating box beside the body text; text wraps around it automatically and it can be dragged and undone in one step",
        icon: "floatBox",
        commandId: "insert_floating_box",
        kind: "command",
      },
      {
        testIdKey: "insert_section_break",
        label: "Section Break",
        labelZh: "插入分节符",
        tipZh: "在光标处另起一个新节；新节可以有独立的纸张方向与页眉页脚（表格内不可用）",
        tipEn:
          "Start a new section at the caret; a section can have its own page orientation and header/footer (not inside tables)",
        icon: "sectionBreak",
        commandId: "insert_section_break",
        kind: "command",
      },
      {
        testIdKey: "set_section_orientation",
        label: "Portrait / Landscape",
        labelZh: "切换横/竖版",
        tipZh: "把光标所在的这一节在纵向与横向之间切换（只影响当前节）",
        tipEn:
          "Toggle the current section between portrait and landscape (affects this section only)",
        icon: "orientation",
        commandId: "set_section_orientation",
        kind: "command",
        isToggle: true,
      },
    ],
  },
  {
    id: "fields",
    label: "Dynamic Fields",
    labelZh: "动态域 · 页码",
    labelEn: "Dynamic Fields",
    items: [
      {
        testIdKey: "insert_page_number",
        label: "Page {PAGE}",
        labelZh: "当前页码 {PAGE}",
        tipZh: "插入会自动随分页更新的当前页码字段；退格需按两次以防误删，字段内部不能直接打字",
        tipEn:
          "Insert an auto-updating current page number field; press Backspace twice to delete it, and you cannot type inside it",
        icon: "pageNumber",
        commandId: "insert_page_number",
        kind: "command",
      },
      {
        testIdKey: "insert_num_pages",
        label: "Total {NUMPAGES}",
        labelZh: "总页数 {NUMPAGES}",
        tipZh: "插入会自动随分页更新的总页数字段；退格需按两次以防误删",
        tipEn: "Insert an auto-updating total-page-count field; press Backspace twice to delete it",
        icon: "totalPages",
        commandId: "insert_num_pages",
        kind: "command",
      },
    ],
  },
  {
    id: "subflows",
    label: "Header & Footer",
    labelZh: "页眉 / 页脚",
    labelEn: "Header / Footer",
    items: [
      {
        testIdKey: "edit_header",
        label: "Edit Header",
        labelZh: "编辑页眉",
        tipZh: "进入当前页所在节的页眉进行编辑；也可以直接双击页面顶部空白边缘进入",
        tipEn:
          "Edit the header of the current page's section; you can also double-click the top page margin",
        icon: "header",
        kind: "edit_header",
        activeCheck: (ctx) => ctx.editor.getActiveZone() === "header",
      },
      {
        testIdKey: "edit_footer",
        label: "Edit Footer",
        labelZh: "编辑页脚",
        tipZh: "进入当前页所在节的页脚进行编辑；也可以直接双击页面底部空白边缘进入",
        tipEn:
          "Edit the footer of the current page's section; you can also double-click the bottom page margin",
        icon: "footer",
        kind: "edit_footer",
        activeCheck: (ctx) => ctx.editor.getActiveZone() === "footer",
      },
    ],
  },
  {
    id: "review",
    label: "Review & View",
    labelZh: "审阅与视图",
    labelEn: "Review & View",
    items: [
      {
        testIdKey: "add_comment",
        label: "Add Comment",
        labelZh: "添加批注",
        tipZh: "为选中的文字添加一条批注；需先选中一段文字",
        tipEn: "Attach a comment to the selected text; select some text first",
        icon: "comment",
        commandId: "add_annotation",
        kind: "add_comment",
      },
      {
        testIdKey: "add_bookmark",
        label: "Add Bookmark",
        labelZh: "添加书签",
        tipZh: "为选中的文字添加书签，方便之后在「批注」面板里一键跳回；需先选中文字",
        tipEn:
          "Attach a bookmark to the selected text so you can jump back from the Comments panel",
        icon: "bookmark",
        commandId: "add_annotation",
        kind: "add_bookmark",
      },
      {
        testIdKey: "crop_whitespace",
        label: "Hide Whitespace",
        labelZh: "隐藏空白页边",
        tipZh: "开启后压缩非末页多余的空白页边距，让长文档浏览更紧凑；只影响显示，不改正文",
        tipEn:
          "Compress extra blank margins on non-final pages so long documents read tighter; display only, never edits content",
        icon: "hideMargin",
        dividerBefore: true,
        kind: "crop_whitespace",
        activeCheck: (ctx) => ctx.hideWhitespace,
      },
      {
        testIdKey: "revision_guard",
        label: "Structural Guard",
        labelZh: "结构保护",
        tipZh:
          "开启后拦截分节、表格行增删等结构性改动（修订守卫），定稿阶段防误改；正文文字仍可修改",
        tipEn:
          "Structural Guard (Revision Guard): blocks structural edits such as section breaks and table row insertion/deletion while finalizing; body text stays editable",
        icon: "shield",
        kind: "revision_guard",
        activeCheck: (ctx) => Boolean(ctx.editor.getEngine().getState().doc.attrs.trackRevisions),
      },
      {
        testIdKey: "read_only",
        label: "Read-Only",
        labelZh: "只读模式",
        tipZh: "开启后整篇文档禁止编辑，适合演示或评审时防误操作；再点一次恢复可编辑",
        tipEn:
          "Lock the whole document against editing for demos or review; click again to restore",
        icon: "lock",
        kind: "read_only",
        activeCheck: (ctx) => Boolean(ctx.editor.getEngine().getState().doc.attrs.readOnly),
      },
    ],
  },
];

function pick(locale: Locale, zh: string, en: string): string {
  return locale === "zh" ? zh : en;
}

function labelFor(item: ToolbarButtonDescriptor, locale: Locale): string {
  if (locale === "zh" && item.labelZh) return item.labelZh;
  return item.label;
}

const FORMAT_PAINTER_LABELS: Readonly<
  Record<Locale, Readonly<Record<"armed" | "locked", string>>>
> = {
  zh: { armed: "格式刷（已就绪）", locked: "格式刷（连续锁定）" },
  en: { armed: "Painter (Armed)", locked: "Painter (Locked)" },
};

export interface ResolvedToolbarButtonState {
  readonly active: boolean;
  readonly disabled: boolean;
  readonly title: string;
  readonly label: string;
  /**
   * Machine-readable denial code for `data-denial-code` (developer hook). It is never
   * shown to people: the visible tooltip stays plain-language in both locales.
   */
  readonly denialCode?: string;
}

export function resolveToolbarButtonState(
  item: ToolbarButtonDescriptor,
  snapshot: CommandStateSnapshot,
  ctx: ToolbarActionContext,
  locale: Locale = "en",
): ResolvedToolbarButtonState {
  if (item.kind === "text_color") {
    const colorState = resolveTextColorControlState(snapshot, ctx, locale);
    return {
      active: colorState.activeColor !== null,
      disabled: colorState.disabled,
      title: colorState.title,
      label: colorState.label,
      ...(colorState.denialCode ? { denialCode: colorState.denialCode } : {}),
    };
  }

  const cmdVm: ToolbarButtonViewModel | undefined = item.commandId
    ? getProjectedToolbarButton(snapshot, item.commandId)
    : undefined;

  let label = labelFor(item, locale);
  if (item.kind === "format_painter") {
    const mode = ctx.editor.getFormatPainterMode();
    if (mode === "continuous") {
      label = FORMAT_PAINTER_LABELS[locale].locked;
    } else if (mode === "single") {
      label = FORMAT_PAINTER_LABELS[locale].armed;
    }
  }

  const toolbarCopy = UI_COPY[locale].toolbar;
  const active = item.activeCheck ? item.activeCheck(ctx, snapshot) : Boolean(cmdVm?.pressed);
  const tip = pick(locale, item.tipZh ?? item.labelZh ?? item.label, item.tipEn ?? item.label);
  const shortcutSuffix = item.shortcut
    ? formatCopy(toolbarCopy.shortcutSuffix, { shortcut: item.shortcut })
    : "";
  const enabledTitle = formatCopy(toolbarCopy.titleEnabled, {
    label,
    tip,
    shortcut: shortcutSuffix,
  });

  const isViewOnly = item.kind === "crop_whitespace";
  if (ctx.isTimeTravelReadOnly && !isViewOnly) {
    return {
      active,
      disabled: true,
      title: formatCopy(toolbarCopy.titleTimeTravel, { label }),
      label,
    };
  }

  const isReadOnly =
    getProjectedToolbarButton(snapshot, "insert_text")?.denialCode === "READ_ONLY_DOCUMENT";
  if (
    isReadOnly &&
    (item.kind === "undo" || item.kind === "redo" || item.kind === "format_painter")
  ) {
    return {
      active: false,
      disabled: true,
      title: formatCopy(toolbarCopy.titleUnavailable, {
        label,
        reason: describeDenial(locale, "READ_ONLY_DOCUMENT"),
      }),
      label,
      denialCode: "READ_ONLY_DOCUMENT",
    };
  }

  const activeSubflow = ctx.editor.getSubflowManager().getActiveSession();
  if (activeSubflow) {
    if (item.kind === "add_comment" || item.kind === "add_bookmark") {
      return {
        active: false,
        disabled: true,
        title: formatCopy(toolbarCopy.titleUnavailable, {
          label,
          reason: toolbarCopy.annotationInSubflowReason,
        }),
        label,
      };
    }
    const subflowDenial =
      item.commandId === "insert_section_break"
        ? "SECTION_BREAK_IN_SUBFLOW_FORBIDDEN"
        : item.commandId === "set_section_orientation"
          ? "SECTION_ORIENTATION_IN_SUBFLOW_FORBIDDEN"
          : undefined;
    if (subflowDenial) {
      const reason = describeDenial(locale, subflowDenial);
      return {
        active: false,
        disabled: true,
        title: formatCopy(toolbarCopy.titleUnavailable, { label, reason }),
        label,
        denialCode: subflowDenial,
      };
    }
  }

  if (item.kind === "add_comment" && snapshot.selectionEmpty) {
    const reason = describeDenial(locale, "ANNOTATION_RANGE_INVALID");
    return {
      active: false,
      disabled: true,
      title: formatCopy(toolbarCopy.titleUnavailable, { label, reason }),
      label,
      denialCode: "ANNOTATION_RANGE_INVALID",
    };
  }

  if (cmdVm) {
    if (cmdVm.disabled) {
      const reason = describeDenial(locale, cmdVm.denialCode ?? undefined);
      return {
        active,
        disabled: true,
        title: formatCopy(toolbarCopy.titleUnavailable, { label, reason }),
        label,
        ...(cmdVm.denialCode ? { denialCode: cmdVm.denialCode } : {}),
      };
    }
    return { active, disabled: false, title: enabledTitle, label };
  }

  return { active, disabled: false, title: enabledTitle, label };
}

export interface TextColorSwatch {
  readonly id: string;
  readonly hex: string;
  readonly labelZh: string;
  readonly labelEn: string;
}

export const TEXT_COLOR_SWATCHES: readonly TextColorSwatch[] = [
  { id: "crimson", hex: "#dc2626", labelZh: "朱红", labelEn: "Crimson Red" },
  { id: "cobalt", hex: "#2563eb", labelZh: "宝蓝", labelEn: "Cobalt Blue" },
  { id: "emerald", hex: "#16a34a", labelZh: "翠绿", labelEn: "Emerald Green" },
  { id: "amber", hex: "#d97706", labelZh: "琥珀橙", labelEn: "Amber" },
  { id: "violet", hex: "#7c3aed", labelZh: "紫罗兰", labelEn: "Violet" },
  { id: "slate", hex: "#475569", labelZh: "深灰", labelEn: "Slate Gray" },
];

export interface ResolvedTextColorControlState {
  readonly activeColor: string | null;
  readonly disabled: boolean;
  readonly label: string;
  readonly title: string;
  readonly denialCode?: string;
}

/**
 * Projects the read-only Text Color picker state exclusively from L9 `projectTextColorViewModel`
 * (driven by L3 `CommandStateSnapshot`) + session time-travel flag. Zero direct L0 AST reads.
 */
export function resolveTextColorControlState(
  snapshot: CommandStateSnapshot,
  ctx: ToolbarActionContext,
  locale: Locale = "en",
): ResolvedTextColorControlState {
  const vm = projectTextColorViewModel(snapshot);
  const toolbarCopy = UI_COPY[locale].toolbar;
  const label = toolbarCopy.textColorLabel;

  if (ctx.isTimeTravelReadOnly) {
    return {
      activeColor: vm.activeColor,
      disabled: true,
      label,
      title: formatCopy(toolbarCopy.titleTimeTravel, { label }),
    };
  }

  if (vm.disabled) {
    const reason = describeDenial(locale, vm.denialCode ?? undefined);
    return {
      activeColor: vm.activeColor,
      disabled: true,
      label,
      title: formatCopy(toolbarCopy.titleUnavailable, { label, reason }),
      ...(vm.denialCode ? { denialCode: vm.denialCode } : {}),
    };
  }

  return {
    activeColor: vm.activeColor,
    disabled: false,
    label,
    title: formatCopy(toolbarCopy.titleEnabled, {
      label,
      tip: toolbarCopy.textColorTip,
      shortcut: "",
    }),
  };
}

/**
 * Dispatches a text color change (`hex !== null`) or clear (`hex === null`) through L3 `set_mark`.
 */
export function applyTextColorAction(hex: string | null, ctx: ToolbarActionContext): void {
  const locale = ctx.locale ?? "en";
  if (ctx.isTimeTravelReadOnly) {
    ctx.onNotify(UI_COPY[locale].toasts.timeTravelBlocked);
    return;
  }
  const res =
    hex === null
      ? ctx.editor.dispatch("set_mark", { mark: "text_color", op: "remove" })
      : ctx.editor.dispatch("set_mark", {
          mark: { type: "text_color", attrs: { color: hex } },
          op: "add",
        });
  if (res.status === "denied") {
    ctx.onNotify(describeDenial(locale, res.denialCode ?? undefined));
  }
}

export function executeToolbarAction(
  item: ToolbarButtonDescriptor,
  ctx: ToolbarActionContext,
): void {
  const { editor, isTimeTravelReadOnly } = ctx;
  const locale = ctx.locale ?? "en";
  if (isTimeTravelReadOnly && item.kind !== "crop_whitespace") {
    ctx.onNotify(UI_COPY[locale].toasts.timeTravelBlocked);
    return;
  }

  switch (item.kind) {
    case "undo":
      editor.undo();
      return;
    case "redo":
      editor.redo();
      return;
    case "format_painter":
      editor.clickFormatPainter();
      return;
    case "text_color":
      return;
    case "edit_header": {
      const opened = editor
        .getSubflowManager()
        .openSubflowSession(getCaretPageIndex(editor), "header");
      if (opened.opened) {
        editor.render();
        editor.focus();
      }
      return;
    }
    case "edit_footer": {
      const opened = editor
        .getSubflowManager()
        .openSubflowSession(getCaretPageIndex(editor), "footer");
      if (opened.opened) {
        editor.render();
        editor.focus();
      }
      return;
    }
    case "crop_whitespace":
      ctx.onToggleHideWhitespace();
      return;
    case "revision_guard": {
      const cur = Boolean(editor.getEngine().getState().doc.attrs.trackRevisions);
      editor.setDocumentFlags({ trackRevisions: !cur });
      return;
    }
    case "read_only": {
      const cur = Boolean(editor.getEngine().getState().doc.attrs.readOnly);
      editor.setDocumentFlags({ readOnly: !cur });
      return;
    }
    case "add_comment":
      ctx.onOpenAnnotationBar("comment");
      return;
    case "add_bookmark":
      ctx.onOpenAnnotationBar("bookmark");
      return;
    case "command": {
      if (!item.commandId) return;
      const res = editor.dispatch(item.commandId, item.params);
      if (res.status === "denied") {
        ctx.onNotify(describeDenial(locale, res.denialCode ?? undefined));
      }
      return;
    }
  }
}
