import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type DebugOverlayOptions,
  type DocEngineHarnessGlobal,
  type MountedDocumentEditor,
  mountEditor,
  TEST_IDS,
} from "../host/index.ts";
import { CanonicalJsonCodec, MarkdownCodec } from "../src/adapters/codecs/index.ts";
import {
  type AnnotationEntry,
  type AnnotationTable,
  type DocumentNode,
  extractPlainText,
} from "../src/l0-model/index.ts";
import type { HeaderFooterSlotKey } from "../src/l8-layout/index.ts";
import { AnnotationsSidebar } from "./components/AnnotationsSidebar.tsx";
import { DualCanvasOtLab } from "./components/DualCanvasOtLab.tsx";
import { EditorViewport } from "./components/EditorViewport.tsx";
import { FormattingToolbar } from "./components/FormattingToolbar.tsx";
import { HelpGuideModal } from "./components/HelpGuideModal.tsx";
import { preventBlur } from "./components/prevent-blur.ts";
import { TooltipLayer } from "./components/TooltipLayer.tsx";
import { type AppMode, type ArchSubView, TopBar } from "./components/TopBar.tsx";
import { XRayDrawer } from "./components/XRayDrawer.tsx";
import {
  describeDenial,
  formatCopy,
  type Locale,
  readOnboardingDismissed,
  readStoredLocale,
  storeLocale,
  storeOnboardingDismissed,
  UI_COPY,
} from "./i18n.ts";
import { DRAFT_STORAGE_KEY, LiveSyncController } from "./live-sync.ts";
import { buildTemplatePreset, TEMPLATE_PRESETS, type TemplateId } from "./templates.ts";
import { resolveActiveTimeTravel, resolveLatestPipelineTrace } from "./time-travel-bridge.ts";
import { getCaretPageIndex } from "./toolbar-defs.ts";

type DocSource =
  | { readonly kind: "template"; readonly id: TemplateId; readonly pristine: boolean }
  | { readonly kind: "custom" };

interface PristineSnapshot {
  readonly children: DocumentNode["children"];
  readonly annotations: AnnotationTable;
  readonly subflowJson: string;
}

const DOC_SOURCE_STORAGE_KEY = "docengine.docSource";

function isTemplateId(value: unknown): value is TemplateId {
  return typeof value === "string" && TEMPLATE_PRESETS.some((p) => p.id === value);
}

function readStoredDocSource(): DocSource {
  try {
    const hasDraft = Boolean(localStorage.getItem(DRAFT_STORAGE_KEY));
    if (!hasDraft) return { kind: "template", id: "report", pristine: true };
    const raw = localStorage.getItem(DOC_SOURCE_STORAGE_KEY);
    if (!raw) return { kind: "template", id: "report", pristine: false };
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      const rec = parsed as { kind?: unknown; id?: unknown; pristine?: unknown };
      if (rec.kind === "custom") return { kind: "custom" };
      if (rec.kind === "template" && isTemplateId(rec.id)) {
        return { kind: "template", id: rec.id, pristine: rec.pristine === true };
      }
    }
    return { kind: "template", id: "report", pristine: false };
  } catch {
    // Ignore storage or JSON parse errors.
    return { kind: "template", id: "report", pristine: false };
  }
}

function storeDocSource(source: DocSource): void {
  try {
    localStorage.setItem(DOC_SOURCE_STORAGE_KEY, JSON.stringify(source));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

function clearStoredDocSource(): void {
  try {
    localStorage.removeItem(DOC_SOURCE_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function App() {
  const mountContainerRef = useRef<HTMLDivElement | null>(null);
  const syncControllerRef = useRef<LiveSyncController | null>(null);
  if (syncControllerRef.current === null) {
    syncControllerRef.current = new LiveSyncController();
  }
  const syncController = syncControllerRef.current;

  const [editor, setEditor] = useState<MountedDocumentEditor | null>(null);
  const [renderTick, setRenderTick] = useState(0);
  const bumpTick = useCallback(() => setRenderTick((t) => t + 1), []);

  const [locale, setLocale] = useState<Locale>(() => readStoredLocale());
  const localeRef = useRef<Locale>(locale);
  localeRef.current = locale;
  const [helpOpen, setHelpOpen] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState<boolean>(() =>
    readOnboardingDismissed(),
  );

  const [mode, setMode] = useState<AppMode>("editor");
  const modeRef = useRef<AppMode>(mode);
  modeRef.current = mode;

  const [archSubView, setArchSubView] = useState<ArchSubView>("xray");
  const docSourceRef = useRef<DocSource | null>(null);
  if (docSourceRef.current === null) {
    docSourceRef.current = readStoredDocSource();
  }
  const pristineSnapshotRef = useRef<PristineSnapshot | null>(null);
  const [selectedTemplate, setSelectedTemplate] = useState<TemplateId>(() =>
    docSourceRef.current?.kind === "template" ? docSourceRef.current.id : "report",
  );
  const [hideWhitespace, setHideWhitespace] = useState(false);
  const [annotationsOpen, setAnnotationsOpen] = useState(false);
  const [inlineAnnotationKind, setInlineAnnotationKind] = useState<"comment" | "bookmark" | null>(
    null,
  );
  const [inlineAnnotationText, setInlineAnnotationText] = useState("");
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copy = UI_COPY[locale];

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMessage(null), 2600);
  }, []);

  const syncStatus = useSyncExternalStore(syncController.subscribe, syncController.getStatus);

  // Persist & reflect the active interface language
  useEffect(() => {
    storeLocale(locale);
    if (typeof document !== "undefined") {
      document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
    }
  }, [locale]);

  // Sync canvas-painted strings (page-reuse badges, float tags) in the same commit as the DOM
  // language switch, so the repaint caused by the relayout never flashes the previous language.
  useLayoutEffect(() => {
    if (!editor) return;
    editor.setLocale(locale);
    bumpTick();
  }, [locale, editor, bumpTick]);

  const closeHelp = useCallback(() => setHelpOpen(false), []);
  const openHelp = useCallback(() => setHelpOpen(true), []);
  const dismissOnboardingHint = useCallback(() => {
    storeOnboardingDismissed();
    setOnboardingDismissed(true);
  }, []);

  // Mount primary editor once
  useEffect(() => {
    const container = mountContainerRef.current;
    if (!container) return;

    const initialPreset = buildTemplatePreset("report", localeRef.current);
    let initialDoc = initialPreset.doc;
    let initialAnnotations = initialPreset.annotations;
    let initialSubflows = initialPreset.subflows;

    let loadedDraft = false;
    try {
      const saved = syncController.getDraftStorage().get(DRAFT_STORAGE_KEY);
      if (saved) {
        const bundle = CanonicalJsonCodec.deserialize(saved);
        initialDoc = bundle.doc;
        initialAnnotations = bundle.annotations;
        if (bundle.subflows) initialSubflows = bundle.subflows;
        loadedDraft = true;
      }
    } catch {
      // Ignore corrupted local draft and fall back to report preset.
    }

    if (!loadedDraft) {
      docSourceRef.current = { kind: "template", id: "report", pristine: true };
    }

    let mounted: MountedDocumentEditor | null = null;
    mounted = mountEditor(container, {
      initialDoc,
      initialAnnotations,
      initialHeaderFooterCatalog: initialSubflows,
      clientId: syncController.clientId,
      locale: localeRef.current,
      onChange: () => {
        if (mounted) {
          const src = docSourceRef.current;
          const snap = pristineSnapshotRef.current;
          if (src?.kind === "template" && src.pristine && snap !== null) {
            const st = mounted.getEngine().getState();
            const curSubflowJson = JSON.stringify(mounted.getSubflowManager().getCatalog());
            if (
              st.doc.children !== snap.children ||
              st.annotations !== snap.annotations ||
              curSubflowJson !== snap.subflowJson
            ) {
              docSourceRef.current = { kind: "template", id: src.id, pristine: false };
              pristineSnapshotRef.current = null;
              storeDocSource(docSourceRef.current);
            }
          }
        }
        syncController.onEditorChanged();
        bumpTick();
      },
    });

    const initialSrc = docSourceRef.current;
    if (initialSrc?.kind === "template" && initialSrc.pristine) {
      const initialState = mounted.getEngine().getState();
      pristineSnapshotRef.current = {
        children: initialState.doc.children,
        annotations: initialState.annotations,
        subflowJson: JSON.stringify(mounted.getSubflowManager().getCatalog()),
      };
    } else {
      pristineSnapshotRef.current = null;
    }

    syncController.bindEditor(mounted, {
      isTimeTravelReadOnly: () => resolveActiveTimeTravel(mounted).isScrubbingReadOnly(),
      onSnapshotApplied: (version) => {
        showToast(formatCopy(UI_COPY[localeRef.current].toasts.snapshotSynced, { v: version }));
        bumpTick();
      },
    });
    syncController.start();

    const unsubEditor = mounted.subscribe(bumpTick);
    setEditor(mounted);

    return () => {
      unsubEditor();
      syncController.dispose();
      mounted.destroy();
      setEditor(null);
    };
  }, [bumpTick, showToast, syncController]);

  // Enrich window.__DOC_ENGINE_HARNESS__ with mode switching & live collab status
  useEffect(() => {
    if (!editor || typeof window === "undefined") return;
    const existing = window.__DOC_ENGINE_HARNESS__;
    const harness: DocEngineHarnessGlobal = existing
      ? {
          ...existing,
          getActiveMode: () => modeRef.current,
          setActiveMode: (nextMode) => setMode(nextMode),
          getCollabStatus: () => {
            const st = syncController.getStatus();
            return {
              mode: st.mode,
              clientId: st.clientId,
              leaderId: st.leaderId,
              isLeader: st.isLeader,
              term: st.term,
              version: st.version,
            };
          },
        }
      : {
          isIdle: () => true,
          getRenderSeq: () => renderTick,
          getActiveMode: () => modeRef.current,
          setActiveMode: (nextMode) => setMode(nextMode),
          getActiveZone: () => editor.getActiveZone(),
          getSelectionSummary: () => {
            const sel = editor.getEngine().getState().selection;
            return {
              kind: sel.kind,
              anchor: sel.anchor,
              head: sel.head,
              zone: editor.getActiveZone(),
            };
          },
          getDocumentText: () => extractPlainText(editor.getEngine().getState().doc),
          getPageCount: () => editor.getEngine().getLayout().pages.length,
          getCaretScreenRect: () => null,
          getHeaderFooterBandScreenRect: () => null,
          getFloatObstacleScreenRect: () => null,
          getMountedCanvasDiagnostics: () => [],
          getDebugOverlays: () => ({ ...editor.getDebugOverlays() }),
          getVisibleLayoutSlice: () => [],
          getRecentTransactions: () => editor.getPipelineTrace(),
          getCollabStatus: () => {
            const st = syncController.getStatus();
            return {
              mode: st.mode,
              clientId: st.clientId,
              leaderId: st.leaderId,
              isLeader: st.isLeader,
              term: st.term,
              version: st.version,
            };
          },
        };
    window.__DOC_ENGINE_HARNESS__ = harness;
  }, [editor, renderTick, syncController]);

  const handleChangeMode = useCallback(
    (nextMode: AppMode) => {
      setMode(nextMode);
      if (nextMode === "architecture_lab" && editor) {
        editor.setDebugOverlays({ showPageReuseBadges: true });
        bumpTick();
      }
    },
    [bumpTick, editor],
  );

  const resetStageScroll = useCallback(() => {
    editor?.scrollToPage(0);
    const stage = mountContainerRef.current?.querySelector<HTMLElement>(
      `[data-testid="${TEST_IDS.editorStage}"]`,
    );
    if (stage) {
      stage.scrollTop = 0;
      stage.scrollLeft = 0;
    }
  }, [editor]);

  const loadTemplate = useCallback(
    (id: TemplateId, nextLocale?: Locale) => {
      if (!editor) return;
      const targetLocale = nextLocale ?? localeRef.current;
      const preset = buildTemplatePreset(id, targetLocale);
      setInlineAnnotationKind(null);
      setInlineAnnotationText("");
      setSelectedTemplate(id);
      editor.loadDocument(
        { doc: preset.doc, annotations: preset.annotations, subflows: preset.subflows },
        0,
      );
      const loadedState = editor.getEngine().getState();
      pristineSnapshotRef.current = {
        children: loadedState.doc.children,
        annotations: loadedState.annotations,
        subflowJson: JSON.stringify(editor.getSubflowManager().getCatalog()),
      };
      docSourceRef.current = { kind: "template", id, pristine: true };
      storeDocSource(docSourceRef.current);
      resetStageScroll();
      syncController.restartIfActive();
      syncController.persistDraftIfAllowed();
      bumpTick();
      showToast(
        formatCopy(UI_COPY[targetLocale].toasts.templateLoaded, {
          name: targetLocale === "zh" ? preset.labelZh : preset.label,
        }),
      );
    },
    [bumpTick, editor, resetStageScroll, showToast, syncController],
  );

  const handleChangeLocale = useCallback(
    (nextLocale: Locale) => {
      if (nextLocale === localeRef.current) return;
      localeRef.current = nextLocale;
      setLocale(nextLocale);
      storeLocale(nextLocale);
      if (!editor) return;
      editor.setLocale(nextLocale);
      const attrs = editor.getEngine().getState().doc.attrs;
      const st = syncController.getStatus();
      const syncingWithPeersOrVersioned =
        st.active &&
        (st.hasPeers ||
          st.version > 0 ||
          st.mode === "SYNCING" ||
          (!st.isLeader && st.leaderId !== null));
      const currentSource = docSourceRef.current;
      if (
        currentSource?.kind === "template" &&
        currentSource.pristine &&
        !attrs.readOnly &&
        !syncingWithPeersOrVersioned
      ) {
        const hadTrackRevisions = Boolean(attrs.trackRevisions);
        loadTemplate(currentSource.id, nextLocale);
        if (hadTrackRevisions) {
          editor.setDocumentFlags({ trackRevisions: true });
        }
      }
      bumpTick();
    },
    [bumpTick, editor, loadTemplate, syncController],
  );

  const handleOpenDocJsonFile = useCallback(
    async (file: File) => {
      if (!editor) return;
      try {
        const raw = await file.text();
        const bundle = CanonicalJsonCodec.deserialize(raw);
        setInlineAnnotationKind(null);
        setInlineAnnotationText("");
        pristineSnapshotRef.current = null;
        docSourceRef.current = { kind: "custom" };
        storeDocSource(docSourceRef.current);
        editor.loadDocument(bundle, 0);
        resetStageScroll();
        syncController.restartIfActive();
        syncController.persistDraftIfAllowed();
        bumpTick();
        showToast(formatCopy(copy.toasts.openedFile, { name: file.name }));
      } catch (err) {
        showToast(
          formatCopy(copy.toasts.openFailed, {
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    },
    [bumpTick, copy.toasts, editor, resetStageScroll, showToast, syncController],
  );

  const handleSaveDocJson = useCallback(() => {
    if (!editor) return;
    const st = editor.getEngine().getState();
    const content = CanonicalJsonCodec.serialize({
      doc: st.doc,
      annotations: st.annotations,
      subflows: editor.getSubflowManager().getCatalog(),
    });
    downloadTextFile("document.docjson", content, "application/vnd.docengine+json");
    showToast(copy.toasts.saved);
  }, [copy.toasts.saved, editor, showToast]);

  const handleImportMdFile = useCallback(
    async (file: File) => {
      if (!editor) return;
      try {
        const raw = await file.text();
        const bundle = MarkdownCodec.deserialize(raw);
        setInlineAnnotationKind(null);
        setInlineAnnotationText("");
        pristineSnapshotRef.current = null;
        docSourceRef.current = { kind: "custom" };
        storeDocSource(docSourceRef.current);
        editor.loadDocument(bundle, 0);
        resetStageScroll();
        syncController.restartIfActive();
        syncController.persistDraftIfAllowed();
        bumpTick();
        showToast(formatCopy(copy.toasts.imported, { name: file.name }));
      } catch (err) {
        showToast(
          formatCopy(copy.toasts.importFailed, {
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    },
    [bumpTick, copy.toasts, editor, resetStageScroll, showToast, syncController],
  );

  const handleExportMd = useCallback(() => {
    if (!editor) return;
    const st = editor.getEngine().getState();
    const md = MarkdownCodec.serialize({ doc: st.doc, annotations: st.annotations });
    downloadTextFile("document.md", md, "text/markdown");
    showToast(copy.toasts.exported);
  }, [copy.toasts.exported, editor, showToast]);

  const handleClearDraft = useCallback(() => {
    syncController.clearDraft();
    clearStoredDocSource();
    showToast(copy.toasts.draftCleared);
  }, [copy.toasts.draftCleared, showToast, syncController]);

  const handleToggleSync = useCallback(() => {
    const enabled = syncController.toggle();
    showToast(enabled ? copy.toasts.syncEnabled : copy.toasts.syncDisabled);
  }, [copy.toasts, showToast, syncController]);

  const handleConfirmInlineAnnotation = useCallback(() => {
    if (!editor || !inlineAnnotationKind) return;
    if (editor.getSubflowManager().getActiveSession()) {
      setInlineAnnotationKind(null);
      setInlineAnnotationText("");
      return;
    }
    const trimmed = inlineAnnotationText.trim();
    if (trimmed.length > 0) {
      const res = editor.dispatch("add_annotation", {
        annotationKind: inlineAnnotationKind,
        text: trimmed,
      });
      if (res.status === "denied") {
        showToast(describeDenial(locale, res.denialCode));
        return;
      }
      setAnnotationsOpen(true);
    }
    setInlineAnnotationKind(null);
    setInlineAnnotationText("");
    editor.focus();
    bumpTick();
  }, [bumpTick, editor, inlineAnnotationKind, inlineAnnotationText, locale, showToast]);

  const handleCancelInlineAnnotation = useCallback(() => {
    setInlineAnnotationKind(null);
    setInlineAnnotationText("");
    editor?.focus();
  }, [editor]);

  const handleSelectAnnotation = useCallback(
    (entry: AnnotationEntry) => {
      if (!editor) return;
      if (editor.getSubflowManager().getActiveSession()) {
        editor.getSubflowManager().closeSubflowSession("annotation_jump");
      }
      editor.setSelection({ kind: "text", anchor: entry.start, head: entry.end });
      editor.scrollToPosition("body", entry.start);
      editor.focus();
      bumpTick();
    },
    [bumpTick, editor],
  );

  const handleToggleOverlay = useCallback(
    (key: keyof DebugOverlayOptions) => {
      if (!editor) return;
      const cur = editor.getDebugOverlays();
      editor.setDebugOverlays({ [key]: !cur[key] });
      bumpTick();
    },
    [bumpTick, editor],
  );

  // Derive live view state directly from engine (zero duplicated shadow state)
  void renderTick;
  const activeTimeTravel = editor ? resolveActiveTimeTravel(editor) : null;
  const isTimeTravelReadOnly = activeTimeTravel?.isScrubbingReadOnly() ?? false;
  const activeZone = editor?.getActiveZone() ?? "body";
  const engineState = editor?.getEngine().getState();
  const annotations = engineState?.annotations ?? [];
  const activeSubflow = editor?.getSubflowManager().getActiveSession() ?? null;
  const inSubflow = activeSubflow !== null;
  useEffect(() => {
    if (inSubflow) {
      setInlineAnnotationKind(null);
      setInlineAnnotationText("");
    }
  }, [inSubflow]);
  const commandSnapshot = activeSubflow
    ? (editor?.getSubflowManager().evaluateSubflowCommandStates() ?? null)
    : (editor?.getEngine().getCommandStates() ?? null);

  let caretStatusText = formatCopy(copy.viewport.caretStatus, { page: 1, total: 1 });
  let caretStatusTip = formatCopy(copy.viewport.caretStatusTip, { page: 1, total: 1, pos: 1 });
  let caretPos = 1;
  let selectedFloatInfo: {
    readonly id: string;
    readonly width: number;
    readonly height: number;
    readonly offsetY: number;
  } | null = null;

  if (editor && engineState) {
    const sel = activeSubflow ? activeSubflow.state.selection : engineState.selection;
    const pageIdx = getCaretPageIndex(editor);
    const totalPages = editor.getEngine().getLayout().pages.length;
    caretPos = sel.head;
    caretStatusText = formatCopy(copy.viewport.caretStatus, {
      page: pageIdx + 1,
      total: totalPages,
    });
    caretStatusTip = formatCopy(copy.viewport.caretStatusTip, {
      page: pageIdx + 1,
      total: totalPages,
      pos: sel.head,
    });

    const selFloat = !activeSubflow ? editor.getSelectedFloat() : null;
    if (selFloat) {
      selectedFloatInfo = {
        id: selFloat.floatId,
        width: selFloat.width,
        height: selFloat.height,
        offsetY: selFloat.y,
      };
    }
  }

  const showDualOtView = mode === "architecture_lab" && archSubView === "dual_ot";
  const showXrayDrawer = mode === "architecture_lab" && archSubView === "xray";

  return (
    <div
      data-testid={TEST_IDS.appShell}
      data-locale={locale}
      className="flex h-screen w-screen flex-col overflow-hidden bg-slate-100"
    >
      <TopBar
        locale={locale}
        onChangeLocale={handleChangeLocale}
        mode={mode}
        onChangeMode={handleChangeMode}
        selectedTemplate={selectedTemplate}
        onSelectTemplate={loadTemplate}
        onNewBlank={() => loadTemplate("blank")}
        onOpenDocJsonFile={handleOpenDocJsonFile}
        onSaveDocJson={handleSaveDocJson}
        onImportMdFile={handleImportMdFile}
        onExportMd={handleExportMd}
        onClearDraft={handleClearDraft}
        syncStatus={syncStatus}
        onToggleSync={handleToggleSync}
        annotationsOpen={annotationsOpen}
        annotationCount={annotations.length}
        onToggleAnnotations={() => setAnnotationsOpen((prev) => !prev)}
        onOpenHelp={openHelp}
      />

      {/* Architecture Lab Sub-View Bar (only shown in Architecture Lab mode) */}
      {mode === "architecture_lab" && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-indigo-200 bg-indigo-50/80 px-3 py-1.5">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-bold tracking-wide text-indigo-900">
              {copy.lab.subviewBarLabel}
            </span>
            <button
              type="button"
              data-testid={TEST_IDS.archViewXray}
              aria-pressed={archSubView === "xray"}
              title={copy.lab.viewXrayTip}
              data-tooltip={copy.lab.viewXrayTip}
              aria-label={copy.lab.viewXrayLabel}
              onMouseDown={preventBlur}
              onClick={() => {
                setArchSubView("xray");
                editor?.setDebugOverlays({ showPageReuseBadges: true });
                bumpTick();
              }}
              className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                archSubView === "xray"
                  ? "bg-indigo-600 text-white shadow-2xs"
                  : "bg-white text-indigo-800 hover:bg-indigo-100"
              }`}
            >
              {copy.lab.viewXrayLabel}
            </button>
            <button
              type="button"
              data-testid={TEST_IDS.archViewDualOt}
              aria-pressed={archSubView === "dual_ot"}
              title={copy.lab.viewDualOtTip}
              data-tooltip={copy.lab.viewDualOtTip}
              aria-label={copy.lab.viewDualOtLabel}
              onMouseDown={preventBlur}
              onClick={() => setArchSubView("dual_ot")}
              className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                archSubView === "dual_ot"
                  ? "bg-indigo-600 text-white shadow-2xs"
                  : "bg-white text-indigo-800 hover:bg-indigo-100"
              }`}
            >
              {copy.lab.viewDualOtLabel}
            </button>
          </div>
          <span className="max-w-[640px] text-[11px] text-indigo-700">
            {archSubView === "xray" ? copy.lab.xraySummary : copy.lab.dualOtSummary}
          </span>
        </div>
      )}

      {/* Formatting Toolbar (shown whenever primary editor is visible) */}
      {!showDualOtView && editor && commandSnapshot && (
        <FormattingToolbar
          locale={locale}
          commandSnapshot={commandSnapshot}
          actionContext={{
            editor,
            isTimeTravelReadOnly,
            hideWhitespace,
            locale,
            onToggleHideWhitespace: () => {
              const next = !hideWhitespace;
              setHideWhitespace(next);
              editor.getEngine().setHidePageWhitespace(next);
              editor.render();
            },
            onOpenAnnotationBar: (kind) => {
              if (editor.getSubflowManager().getActiveSession()) return;
              setInlineAnnotationKind(kind);
              setInlineAnnotationText("");
            },
            onNotify: showToast,
          }}
          onAfterAction={bumpTick}
          onOpenArchLab={() => handleChangeMode("architecture_lab")}
        />
      )}

      {/* Toast Notification Banner */}
      {toastMessage !== null && (
        <div
          role="status"
          className="pointer-events-none fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-full bg-slate-900/90 px-4 py-1.5 text-xs font-medium text-white shadow-lg"
        >
          {toastMessage}
        </div>
      )}

      {/* Main Content Area */}
      <main className="flex min-h-0 flex-1 overflow-hidden">
        {/* Keep primary editor mounted (hidden only during Dual-Canvas OT Lab) so state & scroll survive mode switches */}
        <div className={showDualOtView ? "hidden" : "flex min-h-0 min-w-0 flex-1"}>
          <EditorViewport
            locale={locale}
            showOnboardingHint={!onboardingDismissed && mode === "editor"}
            onDismissOnboardingHint={dismissOnboardingHint}
            mountContainerRef={mountContainerRef}
            editor={editor}
            activeZone={activeZone}
            caretStatusText={caretStatusText}
            caretStatusTip={caretStatusTip}
            caretPos={caretPos}
            subflowInfo={
              activeSubflow
                ? {
                    sectionIndex: activeSubflow.sectionIndex,
                    kind: activeSubflow.kind,
                    slotKey: activeSubflow.slotKey,
                    inherited: activeSubflow.inherited,
                  }
                : null
            }
            selectedFloatInfo={selectedFloatInfo}
            inlineAnnotationKind={inlineAnnotationKind}
            inlineAnnotationText={inlineAnnotationText}
            onChangeInlineAnnotationText={setInlineAnnotationText}
            onConfirmInlineAnnotation={handleConfirmInlineAnnotation}
            onCancelInlineAnnotation={handleCancelInlineAnnotation}
            onToggleInheritPrevious={() => {
              if (!editor || !activeSubflow) return;
              editor
                .getSubflowManager()
                .setLinkToPrevious(
                  activeSubflow.sectionIndex,
                  activeSubflow.slotKey as HeaderFooterSlotKey,
                  !activeSubflow.inherited,
                );
              editor.render();
              editor.focus();
              bumpTick();
            }}
            onExitSubflow={() => {
              if (!editor) return;
              editor.getSubflowManager().closeSubflowSession("toolbar_exit");
              editor.render();
              editor.focus();
              bumpTick();
            }}
          />

          {annotationsOpen && (
            <AnnotationsSidebar
              locale={locale}
              annotations={annotations}
              onSelectAnnotation={handleSelectAnnotation}
              onClose={() => setAnnotationsOpen(false)}
            />
          )}

          {showXrayDrawer && editor && activeTimeTravel && (
            <XRayDrawer
              locale={locale}
              overlays={editor.getDebugOverlays()}
              onToggleOverlay={handleToggleOverlay}
              trace={resolveLatestPipelineTrace(editor)}
              timeTravel={activeTimeTravel}
              onScrollToPage={(pageIdx) => editor.scrollToPage(pageIdx)}
              onTimeTravelAction={bumpTick}
            />
          )}
        </div>

        {showDualOtView && <DualCanvasOtLab locale={locale} />}
      </main>

      {helpOpen && <HelpGuideModal locale={locale} onClose={closeHelp} />}
      <TooltipLayer />
    </div>
  );
}
