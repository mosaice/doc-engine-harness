import { useRef } from "react";
import { TEST_IDS } from "../../host/index.ts";
import type { LiveSyncStatus } from "../live-sync.ts";
import { TEMPLATE_PRESETS, type TemplateId } from "../templates.ts";
import { preventBlur } from "./prevent-blur.ts";

export type AppMode = "editor" | "architecture_lab";
export type ArchSubView = "xray" | "dual_ot";

export interface TopBarProps {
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
}

export function TopBar(props: TopBarProps) {
  const docJsonInputRef = useRef<HTMLInputElement | null>(null);
  const mdInputRef = useRef<HTMLInputElement | null>(null);

  const syncRole = props.syncStatus.isLeader ? "Leader" : "Follower";
  const syncLabel = props.syncStatus.active
    ? `LIVE · ${syncRole} T${props.syncStatus.term} v${props.syncStatus.version}`
    : "Standalone";

  const actionBtnClass =
    "whitespace-nowrap rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 active:bg-slate-100 transition-colors cursor-pointer";

  return (
    <header className="flex flex-nowrap items-center justify-between gap-2 overflow-x-auto border-b border-slate-200 bg-white px-3 py-1.5 shadow-2xs">
      <div className="flex flex-nowrap items-center gap-1.5">
        <span className="mr-1 text-sm font-bold tracking-tight text-slate-900">DocEngine</span>

        {/* Prominent Segmented Mode Switch */}
        <div
          className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5"
          role="tablist"
          aria-label="Workspace Mode"
        >
          <button
            type="button"
            role="tab"
            aria-selected={props.mode === "editor"}
            data-testid={TEST_IDS.modeSwitchEditor}
            onMouseDown={preventBlur}
            onClick={() => props.onChangeMode("editor")}
            className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-all cursor-pointer ${
              props.mode === "editor"
                ? "bg-white text-slate-900 shadow-2xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Editor Mode
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={props.mode === "architecture_lab"}
            data-testid={TEST_IDS.modeSwitchArchLab}
            onMouseDown={preventBlur}
            onClick={() => props.onChangeMode("architecture_lab")}
            className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-all cursor-pointer ${
              props.mode === "architecture_lab"
                ? "bg-indigo-600 text-white shadow-2xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Architecture Lab
          </button>
        </div>

        <div className="mx-1 h-4 w-px bg-slate-200" />

        {/* Document actions */}
        <button
          type="button"
          data-testid={TEST_IDS.btnNewBlank}
          onMouseDown={preventBlur}
          onClick={props.onNewBlank}
          className={actionBtnClass}
          title="Start a blank document"
        >
          New Blank
        </button>

        <select
          data-testid={TEST_IDS.templateSelect}
          aria-label="Document Templates"
          value={props.selectedTemplate}
          onChange={(e) => props.onSelectTemplate(e.target.value as TemplateId)}
          className="max-w-[240px] truncate rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:border-slate-300 focus:border-blue-500 focus:outline-none"
        >
          {TEMPLATE_PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.label}
            </option>
          ))}
        </select>

        <div className="mx-0.5 h-4 w-px bg-slate-200" />

        <button
          type="button"
          data-testid={TEST_IDS.btnOpenDocJson}
          onMouseDown={preventBlur}
          onClick={() => docJsonInputRef.current?.click()}
          className={actionBtnClass}
        >
          Open .docjson
        </button>
        <button
          type="button"
          data-testid={TEST_IDS.btnSaveDocJson}
          onMouseDown={preventBlur}
          onClick={props.onSaveDocJson}
          className={actionBtnClass}
        >
          Save .docjson
        </button>
        <button
          type="button"
          data-testid={TEST_IDS.btnImportMd}
          onMouseDown={preventBlur}
          onClick={() => mdInputRef.current?.click()}
          className={actionBtnClass}
        >
          Import .md
        </button>
        <button
          type="button"
          data-testid={TEST_IDS.btnExportMd}
          onMouseDown={preventBlur}
          onClick={props.onExportMd}
          className={actionBtnClass}
        >
          Export .md
        </button>
        <button
          type="button"
          data-testid={TEST_IDS.btnClearDraft}
          onMouseDown={preventBlur}
          onClick={props.onClearDraft}
          className="rounded-md border border-transparent px-2 py-1 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          title="Clear saved local draft"
        >
          Clear Draft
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

      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid={TEST_IDS.syncStatusPill}
          onMouseDown={preventBlur}
          onClick={props.onToggleSync}
          title="Toggle multi-tab live OT synchronization"
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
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
          {syncLabel}
        </button>

        <button
          type="button"
          data-testid={TEST_IDS.btnToggleAnnotations}
          onMouseDown={preventBlur}
          onClick={props.onToggleAnnotations}
          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
            props.annotationsOpen
              ? "border-blue-300 bg-blue-50 text-blue-700"
              : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          <span>Annotations</span>
          <span className="rounded-full bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
            {props.annotationCount}
          </span>
        </button>
      </div>
    </header>
  );
}
