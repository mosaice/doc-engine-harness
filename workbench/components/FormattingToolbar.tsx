import { useEffect, useRef, useState } from "react";
import {
  TEST_IDS,
  textColorSwatchTestId,
  toolbarBtnTestId,
  toolbarGroupTestId,
} from "../../host/index.ts";
import type { CommandStateSnapshot } from "../../src/l1-input/index.ts";
import { formatCopy, type Locale, UI_COPY } from "../i18n.ts";
import {
  applyTextColorAction,
  executeToolbarAction,
  isToolbarToggleButton,
  resolveTextColorControlState,
  resolveToolbarButtonState,
  TEXT_COLOR_SWATCHES,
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
  const [colorMenuOpen, setColorMenuOpen] = useState(false);
  const colorPickerRef = useRef<HTMLSpanElement | null>(null);
  const textColorState = resolveTextColorControlState(
    props.commandSnapshot,
    props.actionContext,
    locale,
  );

  useEffect(() => {
    if (textColorState.disabled && colorMenuOpen) {
      setColorMenuOpen(false);
    }
  }, [textColorState.disabled, colorMenuOpen]);

  useEffect(() => {
    if (!colorMenuOpen) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (colorPickerRef.current && !colorPickerRef.current.contains(ev.target as Node)) {
        setColorMenuOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setColorMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [colorMenuOpen]);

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
                  if (item.kind === "text_color") {
                    return (
                      <span
                        key={item.testIdKey}
                        ref={colorPickerRef}
                        className="relative inline-flex items-center"
                      >
                        {item.dividerBefore ? (
                          <span aria-hidden="true" className="mx-1 h-4 w-px bg-slate-200" />
                        ) : null}
                        <button
                          type="button"
                          data-testid={TEST_IDS.textColorTrigger}
                          aria-haspopup="menu"
                          aria-expanded={colorMenuOpen}
                          aria-disabled={textColorState.disabled}
                          data-denial-code={textColorState.denialCode}
                          data-active-color={textColorState.activeColor ?? ""}
                          {...tipAttrs(textColorState.title)}
                          onMouseDown={preventBlur}
                          onClick={() => {
                            if (textColorState.disabled) return;
                            setColorMenuOpen((prev) => !prev);
                          }}
                          className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                            textColorState.disabled
                              ? "cursor-not-allowed border-transparent text-slate-400 opacity-60"
                              : textColorState.activeColor !== null || colorMenuOpen
                                ? "cursor-pointer border-blue-300 bg-blue-100 text-blue-800 shadow-2xs"
                                : "cursor-pointer border-transparent text-slate-700 hover:border-slate-200 hover:bg-slate-100"
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className="inline-flex flex-col items-center leading-none"
                          >
                            <span className="text-[11px] font-bold">A</span>
                            <span
                              className="mt-px h-[2.5px] w-3 rounded-xs"
                              style={{ backgroundColor: textColorState.activeColor ?? "#0f172a" }}
                            />
                          </span>
                          <span>{textColorState.label}</span>
                        </button>
                        {colorMenuOpen && !textColorState.disabled && (
                          <div
                            role="menu"
                            data-testid={TEST_IDS.textColorPopover}
                            aria-label={copy.toolbar.textColorPopoverAria}
                            className="absolute top-full left-0 z-40 mt-1 flex flex-col gap-1.5 rounded-lg border border-slate-200 bg-white p-2 shadow-lg"
                          >
                            <div className="flex items-center gap-1">
                              {TEXT_COLOR_SWATCHES.map((swatch) => {
                                const swatchName =
                                  locale === "zh" ? swatch.labelZh : swatch.labelEn;
                                const isSelected =
                                  textColorState.activeColor?.toLowerCase() ===
                                  swatch.hex.toLowerCase();
                                const swatchTip = formatCopy(copy.toolbar.textColorSwatchTip, {
                                  name: swatchName,
                                  hex: swatch.hex,
                                });
                                return (
                                  <button
                                    key={swatch.id}
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={isSelected}
                                    data-testid={textColorSwatchTestId(swatch.id)}
                                    data-color-hex={swatch.hex}
                                    {...tipAttrs(swatchTip)}
                                    onMouseDown={preventBlur}
                                    onClick={() => {
                                      applyTextColorAction(swatch.hex, props.actionContext);
                                      setColorMenuOpen(false);
                                      props.onAfterAction();
                                    }}
                                    className={`h-5 w-5 cursor-pointer rounded-sm border transition-transform hover:scale-110 ${
                                      isSelected
                                        ? "border-slate-900 ring-2 ring-blue-400"
                                        : "border-slate-300"
                                    }`}
                                    style={{ backgroundColor: swatch.hex }}
                                  />
                                );
                              })}
                            </div>
                            <button
                              type="button"
                              role="menuitem"
                              data-testid={TEST_IDS.textColorClear}
                              {...tipAttrs(copy.toolbar.textColorClearTip)}
                              onMouseDown={preventBlur}
                              onClick={() => {
                                applyTextColorAction(null, props.actionContext);
                                setColorMenuOpen(false);
                                props.onAfterAction();
                              }}
                              className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium whitespace-nowrap text-slate-700 hover:bg-slate-100"
                            >
                              <span
                                aria-hidden="true"
                                className="inline-block h-2.5 w-2.5 rounded-xs bg-slate-900"
                              />
                              <span>{copy.toolbar.textColorClearLabel}</span>
                            </button>
                          </div>
                        )}
                      </span>
                    );
                  }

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
