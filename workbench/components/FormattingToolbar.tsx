import { TEST_IDS, toolbarBtnTestId, toolbarGroupTestId } from "../../host/index.ts";
import type { CommandStateSnapshot } from "../../src/l3-commands/index.ts";
import { type Locale, UI_COPY } from "../i18n.ts";
import {
  executeToolbarAction,
  isToolbarToggleButton,
  resolveToolbarButtonState,
  TOOLBAR_GROUPS,
  type ToolbarActionContext,
} from "../toolbar-defs.ts";
import { tipAttrs } from "./a11y.ts";
import { Icon } from "./icons.tsx";
import { preventBlur } from "./prevent-blur.ts";

export interface FormattingToolbarProps {
  readonly locale: Locale;
  readonly commandSnapshot: CommandStateSnapshot;
  readonly actionContext: ToolbarActionContext;
  readonly onAfterAction: () => void;
  readonly onOpenArchLab: () => void;
}

export function FormattingToolbar(props: FormattingToolbarProps) {
  const copy = UI_COPY[props.locale];
  const { locale } = props;

  return (
    <section
      data-testid={TEST_IDS.editorToolbar}
      aria-label={copy.toolbar.aria}
      className="flex flex-wrap items-stretch gap-x-2 gap-y-1 border-b border-slate-200 bg-white px-3 py-1.5 shadow-2xs"
    >
      {TOOLBAR_GROUPS.map((group, groupIdx) => {
        const groupLabel = locale === "zh" ? group.labelZh : group.labelEn;
        return (
          <div key={group.id} className="flex items-stretch gap-2">
            <fieldset
              className="m-0 flex min-w-0 flex-col gap-0.5 border-0 p-0"
              aria-label={groupLabel}
            >
              <legend className="sr-only">{groupLabel}</legend>
              <span
                data-testid={toolbarGroupTestId(group.id)}
                className="px-1 text-[10px] font-semibold tracking-wide text-slate-400"
              >
                {groupLabel}
              </span>
              <div className="flex items-center gap-0.5">
                {group.items.map((item) => {
                  const state = resolveToolbarButtonState(
                    item,
                    props.commandSnapshot,
                    props.actionContext,
                    locale,
                  );
                  const isToggle = isToolbarToggleButton(item);
                  return (
                    <span key={item.testIdKey} className="inline-flex items-center">
                      {item.dividerBefore ? (
                        <span aria-hidden="true" className="mx-1 h-4 w-px bg-slate-200" />
                      ) : null}
                      <button
                        type="button"
                        data-testid={toolbarBtnTestId(item.testIdKey)}
                        aria-pressed={isToggle ? state.active : undefined}
                        aria-disabled={state.disabled}
                        data-denial-code={state.denialCode}
                        {...tipAttrs(state.title)}
                        onMouseDown={preventBlur}
                        onClick={() => {
                          if (state.disabled) return;
                          executeToolbarAction(item, props.actionContext);
                          props.onAfterAction();
                        }}
                        onDoubleClick={
                          item.kind === "format_painter"
                            ? () => {
                                if (!state.disabled && !props.actionContext.isTimeTravelReadOnly) {
                                  props.actionContext.editor.doubleClickFormatPainter();
                                  props.onAfterAction();
                                }
                              }
                            : undefined
                        }
                        className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                          state.disabled
                            ? "cursor-not-allowed border-transparent text-slate-400 opacity-60"
                            : state.active
                              ? "cursor-pointer border-blue-300 bg-blue-100 text-blue-800 shadow-2xs"
                              : "cursor-pointer border-transparent text-slate-700 hover:border-slate-200 hover:bg-slate-100"
                        }`}
                      >
                        {item.icon ? <Icon name={item.icon} /> : null}
                        <span>{state.label}</span>
                      </button>
                    </span>
                  );
                })}
              </div>
            </fieldset>
            {groupIdx < TOOLBAR_GROUPS.length - 1 && (
              <div aria-hidden="true" className="w-px self-stretch bg-slate-200" />
            )}
          </div>
        );
      })}

      {/* Jump to Architecture Lab (verification / developer entry) */}
      <div className="flex items-stretch">
        <div aria-hidden="true" className="mr-2 w-px self-stretch bg-slate-200" />
        <fieldset className="m-0 flex min-w-0 flex-col gap-0.5 border-0 p-0">
          <legend className="sr-only">{copy.toolbar.acceptanceGroupLabel}</legend>
          <span className="px-1 text-[10px] font-semibold tracking-wide text-slate-400">
            {copy.toolbar.acceptanceGroupLabel}
          </span>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              data-testid={TEST_IDS.toolbarJumpLab}
              {...tipAttrs(copy.toolbar.openLabTip)}
              onMouseDown={preventBlur}
              onClick={props.onOpenArchLab}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-xs font-semibold whitespace-nowrap text-indigo-800 transition-colors hover:bg-indigo-100"
            >
              <Icon name="lab" />
              <span>{copy.toolbar.openLabLabel}</span>
            </button>
          </div>
        </fieldset>
      </div>
    </section>
  );
}
