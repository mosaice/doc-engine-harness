import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  type DebugOverlayOptions,
  type DocEngineHarnessGlobal,
  type MountedDocumentEditor,
  mountEditor,
  TEST_IDS,
} from "../host/index.ts";
import { CanonicalJsonCodec, MarkdownCodec } from "../src/adapters/codecs/index.ts";
import { type AnnotationEntry, extractPlainText, resolvePos } from "../src/l0-model/index.ts";
import type { HeaderFooterSlotKey } from "../src/l8-layout/index.ts";
import { AnnotationsSidebar } from "./components/AnnotationsSidebar.tsx";
import { DualCanvasOtLab } from "./components/DualCanvasOtLab.tsx";
import { EditorViewport } from "./components/EditorViewport.tsx";
import { FormattingToolbar } from "./components/FormattingToolbar.tsx";
import { preventBlur } from "./components/prevent-blur.ts";
import { type AppMode, type ArchSubView, TopBar } from "./components/TopBar.tsx";
import { XRayDrawer } from "./components/XRayDrawer.tsx";
import { DRAFT_STORAGE_KEY, LiveSyncController } from "./live-sync.ts";
import { buildTemplatePreset, type TemplateId } from "./templates.ts";
import {
  LocalTimeTravelFallback,
  resolveActiveTimeTravel,
  resolveLatestPipelineTrace,
} from "./time-travel-bridge.ts";
import { getCaretPageIndex } from "./toolbar-defs.ts";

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
  const ttFallbackRef = useRef<LocalTimeTravelFallback | null>(null);
  const [renderTick, setRenderTick] = useState(0);
  const bumpTick = useCallback(() => setRenderTick((t) => t + 1), []);

  const [mode, setMode] = useState<AppMode>("editor");
  const modeRef = useRef<AppMode>(mode);
  modeRef.current = mode;

  const [archSubView, setArchSubView] = useState<ArchSubView>("xray");
  const [selectedTemplate, setSelectedTemplate] = useState<TemplateId>("report");
  const [hideWhitespace, setHideWhitespace] = useState(false);
  const [annotationsOpen, setAnnotationsOpen] = useState(false);
  const [inlineAnnotationKind, setInlineAnnotationKind] = useState<"comment" | "bookmark" | null>(
    null,
  );
  const [inlineAnnotationText, setInlineAnnotationText] = useState("");
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMessage(null), 2600);
  }, []);

  const syncStatus = useSyncExternalStore(syncController.subscribe, syncController.getStatus);

  // Mount primary editor once
  useEffect(() => {
    const container = mountContainerRef.current;
    if (!container) return;

    const initialPreset = buildTemplatePreset("report");
    let initialDoc = initialPreset.doc;
    let initialAnnotations = initialPreset.annotations;
    let initialSubflows = initialPreset.subflows;

    try {
      const saved = syncController.getDraftStorage().get(DRAFT_STORAGE_KEY);
      if (saved) {
        const bundle = CanonicalJsonCodec.deserialize(saved);
        initialDoc = bundle.doc;
        initialAnnotations = bundle.annotations;
        if (bundle.subflows) initialSubflows = bundle.subflows;
      }
    } catch {
      // Ignore corrupted local draft and fall back to report preset.
    }

    const mounted = mountEditor(container, {
      initialDoc,
      initialAnnotations,
      initialHeaderFooterCatalog: initialSubflows,
      clientId: syncController.clientId,
      onChange: () => {
        syncController.onEditorChanged();
        bumpTick();
      },
    });

    const fallbackTt = new LocalTimeTravelFallback(mounted, bumpTick);
    ttFallbackRef.current = fallbackTt;

    syncController.bindEditor(mounted, {
      isTimeTravelReadOnly: () =>
        resolveActiveTimeTravel(mounted, fallbackTt).isScrubbingReadOnly(),
      onNotify: showToast,
      onSnapshotApplied: () => {
        fallbackTt.resetFromEditor();
        bumpTick();
      },
    });
    syncController.start();

    const unsubEditor = mounted.subscribe(bumpTick);
    setEditor(mounted);

    return () => {
      unsubEditor();
      fallbackTt.dispose();
      ttFallbackRef.current = null;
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

  const loadTemplate = useCallback(
    (id: TemplateId) => {
      if (!editor) return;
      const preset = buildTemplatePreset(id);
      setSelectedTemplate(id);
      editor.loadDocument(
        { doc: preset.doc, annotations: preset.annotations, subflows: preset.subflows },
        0,
      );
      if (mountContainerRef.current) {
        mountContainerRef.current.scrollTop = 0;
        mountContainerRef.current.scrollLeft = 0;
      }
      ttFallbackRef.current?.resetFromEditor();
      syncController.restartIfActive();
      syncController.persistDraftIfAllowed();
      bumpTick();
      showToast(`Loaded template: ${preset.label}`);
    },
    [bumpTick, editor, showToast, syncController],
  );

  const handleOpenDocJsonFile = useCallback(
    async (file: File) => {
      if (!editor) return;
      try {
        const raw = await file.text();
        const bundle = CanonicalJsonCodec.deserialize(raw);
        editor.loadDocument(bundle, 0);
        ttFallbackRef.current?.resetFromEditor();
        syncController.restartIfActive();
        syncController.persistDraftIfAllowed();
        bumpTick();
        showToast(`Opened ${file.name}`);
      } catch (err) {
        showToast(`Failed to open .docjson: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [bumpTick, editor, showToast, syncController],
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
    showToast("Saved document.docjson");
  }, [editor, showToast]);

  const handleImportMdFile = useCallback(
    async (file: File) => {
      if (!editor) return;
      try {
        const raw = await file.text();
        const bundle = MarkdownCodec.deserialize(raw);
        editor.loadDocument(bundle, 0);
        ttFallbackRef.current?.resetFromEditor();
        syncController.restartIfActive();
        syncController.persistDraftIfAllowed();
        bumpTick();
        showToast(`Imported ${file.name}`);
      } catch (err) {
        showToast(`Failed to import .md: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [bumpTick, editor, showToast, syncController],
  );

  const handleExportMd = useCallback(() => {
    if (!editor) return;
    const st = editor.getEngine().getState();
    const md = MarkdownCodec.serialize({ doc: st.doc, annotations: st.annotations });
    downloadTextFile("document.md", md, "text/markdown");
    showToast("Exported document.md");
  }, [editor, showToast]);

  const handleClearDraft = useCallback(() => {
    syncController.clearDraft();
    showToast("Cleared saved local draft");
  }, [showToast, syncController]);

  const handleToggleSync = useCallback(() => {
    const enabled = syncController.toggle();
    showToast(enabled ? "Multi-Tab Live Sync enabled" : "Switched to Standalone mode");
  }, [showToast, syncController]);

  const handleConfirmInlineAnnotation = useCallback(() => {
    if (!editor || !inlineAnnotationKind) return;
    const trimmed = inlineAnnotationText.trim();
    if (trimmed.length > 0) {
      const res = editor.dispatch("add_annotation", {
        annotationKind: inlineAnnotationKind,
        text: trimmed,
      });
      if (res.status === "denied") {
        showToast(`[${res.denialCode}] ${res.messageZh}`);
      } else {
        setAnnotationsOpen(true);
      }
    }
    setInlineAnnotationKind(null);
    setInlineAnnotationText("");
    editor.focus();
    bumpTick();
  }, [bumpTick, editor, inlineAnnotationKind, inlineAnnotationText, showToast]);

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
  const activeTimeTravel =
    editor && ttFallbackRef.current ? resolveActiveTimeTravel(editor, ttFallbackRef.current) : null;
  const isTimeTravelReadOnly = activeTimeTravel?.isScrubbingReadOnly() ?? false;
  const activeZone = editor?.getActiveZone() ?? "body";
  const engineState = editor?.getEngine().getState();
  const annotations = engineState?.annotations ?? [];
  const commandSnapshot = editor?.getEngine().getCommandStates() ?? null;
  const activeSubflow = editor?.getSubflowManager().getActiveSession() ?? null;

  let caretStatusText = "pos=1";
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
    caretStatusText = `Page ${pageIdx + 1}/${totalPages} · pos=${sel.head} (${sel.kind})`;

    if (!activeSubflow) {
      const $pos = resolvePos(engineState.doc, sel.head);
      if (
        $pos.parent.kind === "paragraph" &&
        $pos.parent.attrs.floatingObstacles &&
        $pos.parent.attrs.floatingObstacles.length > 0
      ) {
        const fl = $pos.parent.attrs.floatingObstacles[0]!;
        selectedFloatInfo = {
          id: fl.id,
          width: fl.width,
          height: fl.height,
          offsetY: fl.offsetY,
        };
      }
    }
  }

  const showDualOtView = mode === "architecture_lab" && archSubView === "dual_ot";
  const showXrayDrawer = mode === "architecture_lab" && archSubView === "xray";

  return (
    <div
      data-testid={TEST_IDS.appShell}
      className="flex h-screen w-screen flex-col overflow-hidden bg-slate-100"
    >
      <TopBar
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
      />

      {/* Architecture Lab Sub-View Bar (only shown in Architecture Lab mode) */}
      {mode === "architecture_lab" && (
        <div className="flex items-center justify-between border-b border-indigo-200 bg-indigo-50/80 px-3 py-1.5">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-bold tracking-wide text-indigo-900 uppercase">
              Architecture Lab View:
            </span>
            <button
              type="button"
              data-testid={TEST_IDS.archViewXray}
              onMouseDown={preventBlur}
              onClick={() => {
                setArchSubView("xray");
                editor?.setDebugOverlays({ showPageReuseBadges: true });
                bumpTick();
              }}
              className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                archSubView === "xray"
                  ? "bg-indigo-600 text-white shadow-2xs"
                  : "bg-white text-indigo-800 hover:bg-indigo-100"
              }`}
            >
              Live X-Ray Inspector
            </button>
            <button
              type="button"
              data-testid={TEST_IDS.archViewDualOt}
              onMouseDown={preventBlur}
              onClick={() => setArchSubView("dual_ot")}
              className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                archSubView === "dual_ot"
                  ? "bg-indigo-600 text-white shadow-2xs"
                  : "bg-white text-indigo-800 hover:bg-indigo-100"
              }`}
            >
              Dual-Canvas OT &amp; Selective Undo Lab
            </button>
          </div>
          <span className="text-[11px] text-indigo-700">
            {archSubView === "xray"
              ? "Type or format in the live document to inspect L4→L5 steps & L8 PageBox === early-exit."
              : "Edit either canvas or load a preset to intercept, reorder & rebase L7 OT packets."}
          </span>
        </div>
      )}

      {/* Formatting Toolbar (shown whenever primary editor is visible) */}
      {!showDualOtView && editor && commandSnapshot && (
        <FormattingToolbar
          commandSnapshot={commandSnapshot}
          actionContext={{
            editor,
            isTimeTravelReadOnly,
            hideWhitespace,
            onToggleHideWhitespace: () => {
              const next = !hideWhitespace;
              setHideWhitespace(next);
              editor.getEngine().setHidePageWhitespace(next);
              editor.render();
            },
            onOpenAnnotationBar: (kind) => {
              setInlineAnnotationKind(kind);
              setInlineAnnotationText("");
            },
            onNotify: showToast,
          }}
          onAfterAction={bumpTick}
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
            mountContainerRef={mountContainerRef}
            editor={editor}
            activeZone={activeZone}
            caretStatusText={caretStatusText}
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
              annotations={annotations}
              onSelectAnnotation={handleSelectAnnotation}
              onClose={() => setAnnotationsOpen(false)}
            />
          )}

          {showXrayDrawer && editor && activeTimeTravel && (
            <XRayDrawer
              overlays={editor.getDebugOverlays()}
              onToggleOverlay={handleToggleOverlay}
              trace={resolveLatestPipelineTrace(editor)}
              timeTravel={activeTimeTravel}
              onScrollToPage={(pageIdx) => editor.scrollToPage(pageIdx)}
              onTimeTravelAction={bumpTick}
            />
          )}
        </div>

        {showDualOtView && <DualCanvasOtLab />}
      </main>
    </div>
  );
}
