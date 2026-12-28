import { useRef } from "react";
import { TEST_IDS } from "../../host/index.ts";
import { formatCopy, type Locale, UI_COPY } from "../i18n.ts";
import type { LiveSyncStatus } from "../live-sync.ts";
import { TEMPLATE_PRESETS, type TemplateId } from "../templates.ts";
import { tipAttrs } from "./a11y.ts";
import { Icon } from "./icons.tsx";
import { preventBlur } from "./prevent-blur.ts";

export type AppMode = "editor" | "architecture_lab";
export type ArchSubView = "xray" | "dual_ot";

export interface TopBarProps {
  readonly locale: Locale;
  readonly onChangeLocale: (locale: Locale) => void;
  readonly mode: AppMode;
  readonly onChangeMode: (mode: AppMode) => void;
  readonly selectedTemplate: TemplateId;
  readonly onSelectTemplate: (id: TemplateId) => void;
  readonly onNewBlank: () => void;
  readonly onOpenDocJsonFile: (file: File) => void;
  readonly onSaveDocJson: () => void;
  readonly onImportMdFile: (file: File) => void;
  readonly onExportMd: () => void;
  readonly onClearDraft: () => void;
  readonly syncStatus: LiveSyncStatus;
  readonly onToggleSync: () => void;
  readonly annotationsOpen: boolean;
  readonly annotationCount: number;
  readonly onToggleAnnotations: () => void;
  readonly onOpenHelp: () => void;
}

export function TopBar(props: TopBarProps) {
  const docJsonInputRef = useRef<HTMLInputElement | null>(null);
  const mdInputRef = useRef<HTMLInputElement | null>(null);
  const copy = UI_COPY[props.locale].topbar;
  const zh = props.locale === "zh";

  const syncRole = props.syncStatus.isLeader ? copy.syncRoleLeader : copy.syncRoleFollower;
  const currentLang = zh ? copy.langZhLabel : copy.langEnLabel;
  const syncPillLabel = props.syncStatus.active
    ? formatCopy(copy.syncLiveLabel, { role: syncRole })
    : copy.syncStandaloneLabel;
  const syncTip = props.syncStatus.active
    ? formatCopy(copy.syncLiveTip, { v: props.syncStatus.version })
    : copy.syncStandaloneTip;

  const fileBtnClass =
    "inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-transparent px-1.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-slate-200 hover:bg-slate-100 cursor-pointer";

  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-slate-200 bg-white px-3 py-1.5 shadow-2xs">
      {/* Left: brand + template selector */}
      <div className="flex items-center gap-2">
        <div className="flex items-center gap-1.5">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-indigo-600 text-white">
            <Icon name="grid" />
          </span>
          <span className="flex flex-col leading-tight">
            <span className="text-sm font-bold tracking-tight text-slate-900">
              {UI_COPY[props.locale].app.brand}
            </span>
            <span className="text-[10px] font-medium text-slate-500">
              {UI_COPY[props.locale].app.tagline}
            </span>
          </span>
        </div>

        <div aria-hidden="true" className="h-7 w-px bg-slate-200" />

        <label className="flex items-center gap-1.5">
          <span className="text-xs font-medium whitespace-nowrap text-slate-500">
            {copy.templateLabel}
          </span>
          <select
            data-testid={TEST_IDS.templateSelect}
            {...tipAttrs(copy.templateTip, copy.templateAria)}
            value={props.selectedTemplate}
            onChange={(e) => props.onSelectTemplate(e.target.value as TemplateId)}
            className="max-w-[200px] cursor-pointer truncate rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:border-slate-300 focus:border-blue-500 focus:outline-none"
          >
            {TEMPLATE_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {zh ? preset.labelZh : preset.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Center: prominent segmented mode switch */}
      <div className="mx-auto flex justify-center">
        <div
          className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5"
          role="tablist"
          aria-label={copy.modeGroupAria}
        >
          <button
            type="button"
            role="tab"
            aria-selected={props.mode === "editor"}
            data-testid={TEST_IDS.modeSwitchEditor}
            {...tipAttrs(copy.modeEditorTip, copy.modeEditorLabel)}
            onMouseDown={preventBlur}
            onClick={() => props.onChangeMode("editor")}
            className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold whitespace-nowrap transition-all ${
              props.mode === "editor"
                ? "bg-white text-slate-900 shadow-2xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Icon name="heading" />
            <span>{copy.modeEditorLabel}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={props.mode === "architecture_lab"}
            data-testid={TEST_IDS.modeSwitchArchLab}
            {...tipAttrs(copy.modeLabTip, copy.modeLabLabel)}
            onMouseDown={preventBlur}
            onClick={() => props.onChangeMode("architecture_lab")}
            className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold whitespace-nowrap transition-all ${
              props.mode === "architecture_lab"
                ? "bg-indigo-600 text-white shadow-2xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Icon name="lab" />
            <span>{copy.modeLabLabel}</span>
          </button>
        </div>
      </div>

      {/* Right: file actions, annotations, sync, language, help */}
      <div className="flex flex-wrap items-center gap-1.5">
        <fieldset
          className="m-0 flex items-center gap-0.5 border-0 p-0"
          aria-label={copy.fileGroupAria}
        >
          <legend className="sr-only">{copy.fileGroupAria}</legend>
          <button
            type="button"
            data-testid={TEST_IDS.btnNewBlank}
            {...tipAttrs(copy.newTip, copy.newLabel)}
            onMouseDown={preventBlur}
            onClick={props.onNewBlank}
            className={fileBtnClass}
          >
            <Icon name="plus" />
            <span>{copy.newLabel}</span>
          </button>
          <button
            type="button"
            data-testid={TEST_IDS.btnOpenDocJson}
            {...tipAttrs(copy.openTip, copy.openLabel)}
            onMouseDown={preventBlur}
            onClick={() => docJsonInputRef.current?.click()}
            className={fileBtnClass}
          >
            <Icon name="folderOpen" />
            <span>{copy.openLabel}</span>
          </button>
          <button
            type="button"
            data-testid={TEST_IDS.btnSaveDocJson}
            {...tipAttrs(copy.saveTip, copy.saveLabel)}
            onMouseDown={preventBlur}
            onClick={props.onSaveDocJson}
            className={fileBtnClass}
          >
            <Icon name="save" />
            <span>{copy.saveLabel}</span>
          </button>
          <button
            type="button"
            data-testid={TEST_IDS.btnImportMd}
            {...tipAttrs(copy.importTip, copy.importLabel)}
            onMouseDown={preventBlur}
            onClick={() => mdInputRef.current?.click()}
            className={fileBtnClass}
          >
            <Icon name="importFile" />
            <span>{copy.importLabel}</span>
          </button>
          <button
            type="button"
            data-testid={TEST_IDS.btnExportMd}
            {...tipAttrs(copy.exportTip, copy.exportLabel)}
            onMouseDown={preventBlur}
            onClick={props.onExportMd}
            className={fileBtnClass}
          >
            <Icon name="exportFile" />
            <span>{copy.exportLabel}</span>
          </button>
          <button
            type="button"
            data-testid={TEST_IDS.btnClearDraft}
            {...tipAttrs(copy.clearDraftTip, copy.clearDraftLabel)}
            onMouseDown={preventBlur}
            onClick={props.onClearDraft}
            className="inline-flex cursor-pointer items-center rounded-md border border-transparent px-1.5 py-1 text-xs font-medium text-slate-400 transition-colors hover:border-slate-200 hover:bg-slate-100 hover:text-slate-700"
          >
            <Icon name="trash" />
          </button>
        </fieldset>

        <div aria-hidden="true" className="h-5 w-px bg-slate-200" />

        <button
          type="button"
          data-testid={TEST_IDS.btnToggleAnnotations}
          aria-pressed={props.annotationsOpen}
          {...tipAttrs(
            formatCopy(copy.annotationsTip, { n: props.annotationCount }),
            copy.annotationsAria,
          )}
          onMouseDown={preventBlur}
          onClick={props.onToggleAnnotations}
          className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
            props.annotationsOpen
              ? "border-blue-300 bg-blue-50 text-blue-700"
              : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          <Icon name="comment" />
          <span>{copy.annotationsLabel}</span>
          <span className="rounded-full bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
            {props.annotationCount}
          </span>
        </button>

        <button
          type="button"
          data-testid={TEST_IDS.syncStatusPill}
          {...tipAttrs(syncTip, syncPillLabel)}
          onMouseDown={preventBlur}
          onClick={props.onToggleSync}
          className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold whitespace-nowrap transition-colors ${
            props.syncStatus.active
              ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
              : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
          }`}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              props.syncStatus.active ? "bg-emerald-500" : "bg-slate-400"
            }`}
          />
          {syncPillLabel}
        </button>

        <fieldset
          aria-label={copy.langGroupAria}
          data-testid={TEST_IDS.langSwitch}
          className="m-0 inline-flex items-center rounded-md border border-slate-200 bg-slate-100 p-0.5"
        >
          <legend className="sr-only">{copy.langGroupAria}</legend>
          <button
            type="button"
            data-testid={TEST_IDS.btnLangZh}
            aria-pressed={props.locale === "zh"}
            {...tipAttrs(formatCopy(copy.langTip, { current: currentLang }), copy.langZhLabel)}
            onMouseDown={preventBlur}
            onClick={() => props.onChangeLocale("zh")}
            className={`cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-semibold transition-colors ${
              props.locale === "zh"
                ? "bg-white text-slate-900 shadow-2xs"
                : "text-slate-500 hover:text-slate-800"
            }`}
          >
            {copy.langZhLabel}
          </button>
          <button
            type="button"
            data-testid={TEST_IDS.btnLangEn}
            aria-pressed={props.locale === "en"}
            {...tipAttrs(formatCopy(copy.langTip, { current: currentLang }), copy.langEnLabel)}
            onMouseDown={preventBlur}
            onClick={() => props.onChangeLocale("en")}
            className={`cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-semibold transition-colors ${
              props.locale === "en"
                ? "bg-white text-slate-900 shadow-2xs"
                : "text-slate-500 hover:text-slate-800"
            }`}
          >
            {copy.langEnLabel}
          </button>
        </fieldset>

        <button
          type="button"
          data-testid={TEST_IDS.btnHelpGuide}
          {...tipAttrs(copy.helpTip, copy.helpAria)}
          onMouseDown={preventBlur}
          onClick={props.onOpenHelp}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-xs font-semibold whitespace-nowrap text-indigo-800 transition-colors hover:bg-indigo-100"
        >
          <Icon name="help" />
          <span>{copy.helpLabel}</span>
        </button>

        <input
          ref={docJsonInputRef}
          data-testid={TEST_IDS.fileInputDocJson}
          type="file"
          accept=".docjson,application/json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) props.onOpenDocJsonFile(file);
            e.target.value = "";
          }}
        />
        <input
          ref={mdInputRef}
          data-testid={TEST_IDS.fileInputMd}
          type="file"
          accept=".md,.markdown,text/markdown"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) props.onImportMdFile(file);
            e.target.value = "";
          }}
        />
      </div>
    </header>
  );
}
