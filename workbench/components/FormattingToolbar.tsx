import { TEST_IDS, toolbarBtnTestId } from "../../host/index.ts";
import type { CommandStateSnapshot } from "../../src/l3-commands/index.ts";
import {
  executeToolbarAction,
  resolveToolbarButtonState,
  TOOLBAR_GROUPS,
  type ToolbarActionContext,
} from "../toolbar-defs.ts";
import { preventBlur } from "./prevent-blur.ts";

export interface FormattingToolbarProps {
  readonly commandSnapshot: CommandStateSnapshot;
  readonly actionContext: ToolbarActionContext;
  readonly onAfterAction: () => void;
}

export function FormattingToolbar(props: FormattingToolbarProps) {
  return (
    <section
      data-testid={TEST_IDS.editorToolbar}
      aria-label="Formatting Toolbar"
      className="flex flex-wrap items-center gap-y-1 border-b border-slate-200 bg-slate-50/90 px-3 py-1.5"
    >
      {TOOLBAR_GROUPS.map((group, groupIdx) => (
        <fieldset
          key={group.id}
          className="m-0 flex items-center gap-1 border-0 p-0"
          aria-label={group.label}
        >
          {group.items.map((item) => {
            const state = resolveToolbarButtonState(
              item,
              props.commandSnapshot,
              props.actionContext,
            );
            return (
              <button
                key={item.testIdKey}
                type="button"
                data-testid={toolbarBtnTestId(item.testIdKey)}
                disabled={state.disabled}
                aria-pressed={state.active}
                title={state.title}
                onMouseDown={preventBlur}
                onClick={() => {
                  executeToolbarAction(item, props.actionContext);
                  props.onAfterAction();
                }}
                onDoubleClick={
                  item.kind === "format_painter"
                    ? () => {
                        if (!props.actionContext.isTimeTravelReadOnly) {
                          props.actionContext.editor.doubleClickFormatPainter();
                          props.onAfterAction();
                        }
                      }
                    : undefined
                }
                className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
                  state.disabled
                    ? "cursor-not-allowed text-slate-400 opacity-55"
                    : state.active
                      ? "cursor-pointer border border-blue-300 bg-blue-100 text-blue-800 shadow-2xs"
                      : "cursor-pointer border border-transparent text-slate-700 hover:border-slate-200 hover:bg-white"
                }`}
              >
                {state.label}
              </button>
            );
          })}
          {groupIdx < TOOLBAR_GROUPS.length - 1 && (
            <div className="mx-1.5 h-4 w-px bg-slate-300/80" aria-hidden="true" />
          )}
        </fieldset>
      ))}
    </section>
  );
}
