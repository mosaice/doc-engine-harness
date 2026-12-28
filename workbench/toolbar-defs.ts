import type { MountedDocumentEditor } from "../host/index.ts";
import { resolvePos } from "../src/l0-model/index.ts";
import type {
  CommandEvaluationItem,
  CommandId,
  CommandParams,
  CommandStateSnapshot,
} from "../src/l3-commands/index.ts";
import { queryCaretGeometry } from "../src/l8-layout/index.ts";

export interface ToolbarActionContext {
  readonly editor: MountedDocumentEditor;
  readonly isTimeTravelReadOnly: boolean;
  readonly hideWhitespace: boolean;
  readonly onToggleHideWhitespace: () => void;
  readonly onOpenAnnotationBar: (kind: "comment" | "bookmark") => void;
  readonly onNotify: (message: string) => void;
}

export interface ToolbarButtonDescriptor {
  readonly testIdKey: string;
  readonly label: string;
  readonly shortLabel?: string;
  readonly commandId?: CommandId;
  readonly params?: CommandParams;
  readonly kind:
    | "command"
    | "undo"
    | "redo"
    | "format_painter"
    | "edit_header"
    | "edit_footer"
    | "crop_whitespace"
    | "revision_guard"
    | "read_only"
    | "add_comment"
    | "add_bookmark";
  readonly activeCheck?: (ctx: ToolbarActionContext) => boolean;
}

export interface ToolbarGroupDescriptor {
  readonly id: string;
  readonly label: string;
  readonly items: readonly ToolbarButtonDescriptor[];
}

function getActiveParagraphAttrs(editor: MountedDocumentEditor): {
  readonly outlineLevel?: number;
  readonly align?: "left" | "center" | "right";
  readonly listNumId?: number;
} {
  const activeSub = editor.getSubflowManager().getActiveSession();
  const state = activeSub ? activeSub.state : editor.getEngine().getState();
  const $pos = resolvePos(state.doc, state.selection.head);
  return $pos.parent.kind === "paragraph" ? $pos.parent.attrs : {};
}

export function getCaretPageIndex(editor: MountedDocumentEditor): number {
  const engine = editor.getEngine();
  const sel = engine.getState().selection;
  const geom = queryCaretGeometry(engine.getLayout(), sel.head, sel.affinity, editor.getMeasurer());
  return geom.pageIndex;
}

export const TOOLBAR_GROUPS: readonly ToolbarGroupDescriptor[] = [
  {
    id: "history",
    label: "History & Format Painter",
    items: [
      { testIdKey: "undo", label: "Undo", kind: "undo" },
      { testIdKey: "redo", label: "Redo", kind: "redo" },
      {
        testIdKey: "format_painter",
        label: "Format Painter",
        kind: "format_painter",
        activeCheck: (ctx) => ctx.editor.getFormatPainterMode() !== "inactive",
      },
    ],
  },
  {
    id: "marks",
    label: "Inline Formatting",
    items: [
      {
        testIdKey: "toggle_bold",
        label: "Bold",
        shortLabel: "B",
        commandId: "toggle_bold",
        kind: "command",
      },
      {
        testIdKey: "toggle_italic",
        label: "Italic",
        shortLabel: "I",
        commandId: "toggle_italic",
        kind: "command",
      },
      {
        testIdKey: "toggle_underline",
        label: "Underline",
        shortLabel: "U",
        commandId: "toggle_underline",
        kind: "command",
      },
    ],
  },
  {
    id: "headings",
    label: "Outline Level",
    items: [
      {
        testIdKey: "heading_0",
        label: "Body",
        commandId: "set_heading_level",
        params: { level: 0 },
        kind: "command",
        activeCheck: (ctx) => {
          const lvl = getActiveParagraphAttrs(ctx.editor).outlineLevel;
          return lvl === undefined || lvl === 0;
        },
      },
      {
        testIdKey: "heading_1",
        label: "H1",
        commandId: "set_heading_level",
        params: { level: 1 },
        kind: "command",
        activeCheck: (ctx) => getActiveParagraphAttrs(ctx.editor).outlineLevel === 1,
      },
      {
        testIdKey: "heading_2",
        label: "H2",
        commandId: "set_heading_level",
        params: { level: 2 },
        kind: "command",
        activeCheck: (ctx) => getActiveParagraphAttrs(ctx.editor).outlineLevel === 2,
      },
    ],
  },
  {
    id: "alignment",
    label: "Alignment",
    items: [
      {
        testIdKey: "align_left",
        label: "Align L",
        commandId: "set_paragraph_align",
        params: { align: "left" },
        kind: "command",
        activeCheck: (ctx) => (getActiveParagraphAttrs(ctx.editor).align ?? "left") === "left",
      },
      {
        testIdKey: "align_center",
        label: "Align C",
        commandId: "set_paragraph_align",
        params: { align: "center" },
        kind: "command",
        activeCheck: (ctx) => getActiveParagraphAttrs(ctx.editor).align === "center",
      },
      {
        testIdKey: "align_right",
        label: "Align R",
        commandId: "set_paragraph_align",
        params: { align: "right" },
        kind: "command",
        activeCheck: (ctx) => getActiveParagraphAttrs(ctx.editor).align === "right",
      },
    ],
  },
  {
    id: "lists",
    label: "Lists",
    items: [
      {
        testIdKey: "list_bullet",
        label: "• List",
        commandId: "toggle_list",
        params: { listNumId: 1 },
        kind: "command",
        activeCheck: (ctx) => getActiveParagraphAttrs(ctx.editor).listNumId === 1,
      },
      {
        testIdKey: "list_ordered",
        label: "1. List",
        commandId: "toggle_list",
        params: { listNumId: 2 },
        kind: "command",
        activeCheck: (ctx) => getActiveParagraphAttrs(ctx.editor).listNumId === 2,
      },
    ],
  },
  {
    id: "table",
    label: "Table Operations",
    items: [
      { testIdKey: "insert_table", label: "+ Table", commandId: "insert_table", kind: "command" },
      {
        testIdKey: "insert_table_row",
        label: "+ Row",
        commandId: "insert_table_row",
        kind: "command",
      },
      {
        testIdKey: "delete_table_row",
        label: "- Row",
        commandId: "delete_table_row",
        kind: "command",
      },
      {
        testIdKey: "clear_table_cells",
        label: "Clear Cells",
        commandId: "clear_table_cells",
        kind: "command",
      },
    ],
  },
  {
    id: "layout",
    label: "Floats, Sections & Dynamic Fields",
    items: [
      {
        testIdKey: "insert_floating_box",
        label: "+ Float Box",
        commandId: "insert_floating_box",
        kind: "command",
      },
      {
        testIdKey: "insert_section_break",
        label: "+ Partition Break",
        commandId: "insert_section_break",
        kind: "command",
      },
      {
        testIdKey: "set_section_orientation",
        label: "Portrait/Landscape",
        commandId: "set_section_orientation",
        kind: "command",
      },
      {
        testIdKey: "insert_page_number",
        label: "+ {PAGE}",
        commandId: "insert_page_number",
        kind: "command",
      },
      {
        testIdKey: "insert_num_pages",
        label: "+ {TOTAL}",
        commandId: "insert_num_pages",
        kind: "command",
      },
    ],
  },
  {
    id: "subflows",
    label: "Header & Footer Subflows",
    items: [
      {
        testIdKey: "edit_header",
        label: "Edit Header",
        kind: "edit_header",
        activeCheck: (ctx) => ctx.editor.getActiveZone() === "header",
      },
      {
        testIdKey: "edit_footer",
        label: "Edit Footer",
        kind: "edit_footer",
        activeCheck: (ctx) => ctx.editor.getActiveZone() === "footer",
      },
    ],
  },
  {
    id: "guards",
    label: "View & Protection Guards",
    items: [
      {
        testIdKey: "crop_whitespace",
        label: "Crop Whitespace",
        kind: "crop_whitespace",
        activeCheck: (ctx) => ctx.hideWhitespace,
      },
      {
        testIdKey: "revision_guard",
        label: "Revision Guard",
        kind: "revision_guard",
        activeCheck: (ctx) => Boolean(ctx.editor.getEngine().getState().doc.attrs.trackRevisions),
      },
      {
        testIdKey: "read_only",
        label: "Read-Only",
        kind: "read_only",
        activeCheck: (ctx) => Boolean(ctx.editor.getEngine().getState().doc.attrs.readOnly),
      },
    ],
  },
  {
    id: "annotations",
    label: "Annotations",
    items: [
      {
        testIdKey: "add_comment",
        label: "+ Comment",
        commandId: "add_annotation",
        kind: "add_comment",
      },
      {
        testIdKey: "add_bookmark",
        label: "+ Bookmark",
        commandId: "add_annotation",
        kind: "add_bookmark",
      },
    ],
  },
];

export interface ResolvedToolbarButtonState {
  readonly active: boolean;
  readonly disabled: boolean;
  readonly title: string;
  readonly label: string;
}

export function resolveToolbarButtonState(
  item: ToolbarButtonDescriptor,
  snapshot: CommandStateSnapshot,
  ctx: ToolbarActionContext,
): ResolvedToolbarButtonState {
  const cmdEntry: CommandEvaluationItem | undefined = item.commandId
    ? snapshot.items[item.commandId]
    : undefined;

  let label = item.label;
  if (item.kind === "format_painter") {
    const mode = ctx.editor.getFormatPainterMode();
    if (mode === "continuous") {
      label = "Painter (Locked)";
    } else if (mode === "single") {
      label = "Painter (Armed)";
    }
  }

  const active = item.activeCheck ? item.activeCheck(ctx) : Boolean(cmdEntry?.active);

  const isViewOnly = item.kind === "crop_whitespace";
  if (ctx.isTimeTravelReadOnly && !isViewOnly) {
    return {
      active,
      disabled: true,
      title: `${item.label} — Disabled during Time-Travel Read-Only Preview`,
      label,
    };
  }

  if (cmdEntry) {
    const disabled = !cmdEntry.enabled;
    const title = disabled
      ? `${item.label} — Blocked [${cmdEntry.denialCode ?? "DENIED"}]`
      : item.label;
    return { active, disabled, title, label };
  }

  return { active, disabled: false, title: item.label, label };
}

export function executeToolbarAction(
  item: ToolbarButtonDescriptor,
  ctx: ToolbarActionContext,
): void {
  const { editor, isTimeTravelReadOnly } = ctx;
  if (isTimeTravelReadOnly && item.kind !== "crop_whitespace") {
    ctx.onNotify("Return to Live mode to edit the document.");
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
      editor.getEngine().setDocumentFlags({ trackRevisions: !cur });
      editor.getSubflowManager().setHostDocument(editor.getEngine().getState().doc);
      editor.render();
      return;
    }
    case "read_only": {
      const cur = Boolean(editor.getEngine().getState().doc.attrs.readOnly);
      editor.getEngine().setDocumentFlags({ readOnly: !cur });
      editor.getSubflowManager().setHostDocument(editor.getEngine().getState().doc);
      editor.render();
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
        ctx.onNotify(`[${res.denialCode}] ${res.messageZh}`);
      }
      return;
    }
  }
}
