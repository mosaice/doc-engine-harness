import {
  createBrowserBroadcastBus,
  createBrowserLeaderLease,
  createDraftStorageAdapter,
  mountEditor,
} from "../host/index.ts";
import { CanonicalJsonCodec, MarkdownCodec } from "../src/adapters/codecs/index.ts";
import {
  BroadcastSequencerCore,
  type BroadcastWireMessage,
  type BroadcastMessageBus as SequencerBus,
  type LeaderLeaseProvider as SequencerLease,
} from "../src/adapters/transports/index.ts";
import type { CommandId, CommandParams } from "../src/l3-commands/index.ts";
import type { HeaderFooterSlotKey } from "../src/l8-layout/index.ts";
import { buildTemplatePreset, TEMPLATE_PRESETS, type TemplateId } from "./templates.ts";
import { WorkbenchController } from "./workbench-controller.ts";

const DRAFT_STORAGE_KEY = "docengine-editor-draft-v1";
const BROADCAST_CHANNEL_NAME = "docengine-live-room-v1";
const LEADER_LOCK_NAME = "docengine-leader-v1";

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing DOM element #${id}`);
  return el as T;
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

/**
 * Adapts `host/browser-broadcast-bus` Web Locks wrapper to the synchronous
 * `LeaderLeaseProvider` interface required by `BroadcastSequencerCore`.
 */
function createSyncLeaseAdapter(lockName: string): {
  readonly lease: SequencerLease;
  readonly dispose: () => void;
} {
  const raw = createBrowserLeaderLease(lockName);
  let heldByClient: string | null = null;
  let releaseFn: (() => void) | null = null;
  let cancelAttempt: (() => void) | null = null;
  const listeners = new Set<(isLeader: boolean) => void>();

  const notify = (isLeader: boolean): void => {
    for (const l of listeners) l(isLeader);
  };

  return {
    lease: {
      tryAcquire(clientId: string): boolean {
        if (heldByClient === clientId) return true;
        if (cancelAttempt) return false;
        cancelAttempt = raw.tryAcquire(
          (release) => {
            heldByClient = clientId;
            releaseFn = release;
            notify(true);
          },
          () => {
            heldByClient = null;
            releaseFn = null;
            cancelAttempt = null;
            notify(false);
          },
        );
        return heldByClient === clientId;
      },
      release(clientId: string): void {
        if (heldByClient !== clientId) return;
        const fn = releaseFn;
        heldByClient = null;
        releaseFn = null;
        cancelAttempt = null;
        fn?.();
      },
      isHeldBy(clientId: string): boolean {
        return heldByClient === clientId;
      },
      onLeaseChange(listener: (isLeader: boolean) => void): () => void {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    dispose(): void {
      const fn = releaseFn;
      const cancel = cancelAttempt;
      heldByClient = null;
      releaseFn = null;
      cancelAttempt = null;
      fn?.();
      cancel?.();
    },
  };
}

function createSequencerBusAdapter(channelName: string): {
  readonly bus: SequencerBus;
  readonly close: () => void;
} {
  const raw = createBrowserBroadcastBus(channelName);
  return {
    bus: {
      publish(msg: BroadcastWireMessage): void {
        raw.postMessage(msg);
      },
      subscribe(listener: (msg: BroadcastWireMessage) => void): () => void {
        return raw.subscribe((incoming) => {
          listener(incoming as BroadcastWireMessage);
        });
      },
    },
    close(): void {
      raw.close();
    },
  };
}

// ---------------------------------------------------------------------------
// DOM References
// ---------------------------------------------------------------------------
const btnNewBlank = byId<HTMLButtonElement>("btn-new-blank");
const templateSelect = byId<HTMLSelectElement>("template-select");
const btnOpenDocJson = byId<HTMLButtonElement>("btn-open-docjson");
const btnSaveDocJson = byId<HTMLButtonElement>("btn-save-docjson");
const btnImportMd = byId<HTMLButtonElement>("btn-import-md");
const btnExportMd = byId<HTMLButtonElement>("btn-export-md");
const btnClearDraft = byId<HTMLButtonElement>("btn-clear-draft");
const fileInputDocJson = byId<HTMLInputElement>("file-input-docjson");
const fileInputMd = byId<HTMLInputElement>("file-input-md");

const syncStatusPill = byId<HTMLButtonElement>("sync-status-pill");
const btnToggleAnnotations = byId<HTMLButtonElement>("btn-toggle-annotations");
const btnToggleDevtools = byId<HTMLButtonElement>("btn-toggle-devtools");
const editorToolbar = byId<HTMLElement>("editor-toolbar");
const inlineAnnBar = byId<HTMLElement>("inline-annotation-bar");
const inlineAnnLabel = byId<HTMLElement>("inline-annotation-label");
const inlineAnnInput = byId<HTMLInputElement>("inline-annotation-input");
const inlineAnnConfirm = byId<HTMLButtonElement>("inline-annotation-confirm");
const inlineAnnCancel = byId<HTMLButtonElement>("inline-annotation-cancel");
const toastBanner = byId<HTMLElement>("toast-banner");

const zoneIndicator = byId<HTMLElement>("zone-indicator");
const btnInheritPrev = byId<HTMLButtonElement>("btn-inherit-prev");
const btnExitSubflow = byId<HTMLButtonElement>("btn-exit-subflow");
const caretStatus = byId<HTMLElement>("caret-status");
const editorMount = byId<HTMLElement>("editor-mount");

const annotationsPanel = byId<HTMLElement>("annotations-panel");
const annotationsList = byId<HTMLElement>("annotations-list");
const btnCloseAnnotations = byId<HTMLButtonElement>("btn-close-annotations");

const devtoolsDrawer = byId<HTMLElement>("devtools-drawer");
const btnCloseDevtools = byId<HTMLButtonElement>("btn-close-devtools");
const btnToggleSandbox = byId<HTMLButtonElement>("btn-toggle-sandbox");
const dtSandboxScenarios = byId<HTMLElement>("dt-sandbox-scenarios");
const dtSandboxControls = byId<HTMLElement>("dt-sandbox-controls");
const dtTtPrev = byId<HTMLButtonElement>("dt-tt-prev");
const dtTtSlider = byId<HTMLInputElement>("dt-tt-slider");
const dtTtNext = byId<HTMLButtonElement>("dt-tt-next");
const dtTtLive = byId<HTMLButtonElement>("dt-tt-live");
const dtTtReadout = byId<HTMLElement>("dt-tt-readout");
const dtLayoutTelemetry = byId<HTMLElement>("dt-layout-telemetry");
const dtPagePills = byId<HTMLElement>("dt-page-pills");
const dtCommands = byId<HTMLElement>("dt-commands");
const dtTraces = byId<HTMLElement>("dt-traces");

// ---------------------------------------------------------------------------
// Draft Persistence + Initial Preset
// ---------------------------------------------------------------------------
const draftAdapter = createDraftStorageAdapter(
  typeof window !== "undefined" ? window.localStorage : undefined,
);

const initialPreset = buildTemplatePreset("report");
let initialDoc = initialPreset.doc;
let initialAnnotations = initialPreset.annotations;
let initialSubflows = initialPreset.subflows;

try {
  const saved = draftAdapter.get(DRAFT_STORAGE_KEY);
  if (saved) {
    const bundle = CanonicalJsonCodec.deserialize(saved);
    initialDoc = bundle.doc;
    initialAnnotations = bundle.annotations;
    if (bundle.subflows) initialSubflows = bundle.subflows;
  }
} catch {
  // Ignore corrupted local draft and start from clean template.
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
function showToast(msg: string): void {
  toastBanner.textContent = msg;
  toastBanner.classList.remove("hidden");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastBanner.classList.add("hidden"), 2600);
}

// ---------------------------------------------------------------------------
// Mount Primary Editor + Optional Multi-Tab Live Sync
// ---------------------------------------------------------------------------
const tabClientId = `tab_${Math.random().toString(36).slice(2, 8)}`;
let hideWhitespace = false;
let pendingAnnotationKind: "comment" | "bookmark" | null = null;

let syncActive = false;
let sequencer: BroadcastSequencerCore | null = null;
let busAdapter: ReturnType<typeof createSequencerBusAdapter> | null = null;
let leaseAdapter: ReturnType<typeof createSyncLeaseAdapter> | null = null;
let unsubSequencerCommit: (() => void) | null = null;
let unsubSequencerSnap: (() => void) | null = null;
let lastFlushedCollabVersion = -1;

const sandboxController = new WorkbenchController();

const editor = mountEditor(editorMount, {
  initialDoc,
  initialAnnotations,
  initialHeaderFooterCatalog: initialSubflows,
  clientId: tabClientId,
  onChange: () => {
    handleEditorStateChanged();
  },
});

function persistDraftIfAllowed(): void {
  if (syncActive && sequencer && !sequencer.getIsLeader()) {
    return;
  }
  try {
    const engine = editor.getEngine();
    const state = engine.getState();
    const json = CanonicalJsonCodec.serialize({
      doc: state.doc,
      annotations: state.annotations,
      subflows: editor.getSubflowManager().getCatalog(),
    });
    draftAdapter.set(DRAFT_STORAGE_KEY, json);
  } catch {
    // Ignore storage quota errors in restricted browser contexts.
  }
}

function updateSyncPill(): void {
  if (!syncActive || !sequencer) {
    syncStatusPill.className = "sync-pill sync-standalone";
    syncStatusPill.textContent = "Standalone";
    return;
  }
  syncStatusPill.className = "sync-pill sync-live";
  const role = sequencer.getIsLeader() ? "Leader" : "Peer";
  syncStatusPill.textContent = `Multi-Tab Sync: LIVE (${role} · Term #${sequencer.getTerm()} · v${sequencer.getVersion()})`;
}

function flushLocalBatchToSequencer(): void {
  if (!syncActive || !sequencer) return;
  const engine = editor.getEngine();
  const batch = engine.flushSendableCollabBatch();
  if (batch && batch.steps.length > 0 && batch.baseVersion !== lastFlushedCollabVersion) {
    lastFlushedCollabVersion = batch.baseVersion;
    sequencer.sendSteps(batch);
  }
  updateSyncPill();
}

function stopLiveSync(): void {
  syncActive = false;
  unsubSequencerCommit?.();
  unsubSequencerCommit = null;
  unsubSequencerSnap?.();
  unsubSequencerSnap = null;
  sequencer?.dispose();
  sequencer = null;
  busAdapter?.close();
  busAdapter = null;
  leaseAdapter?.dispose();
  leaseAdapter = null;
  updateSyncPill();
}

function startLiveSync(): void {
  stopLiveSync();
  const engine = editor.getEngine();
  const state = engine.getState();
  busAdapter = createSequencerBusAdapter(BROADCAST_CHANNEL_NAME);
  leaseAdapter = createSyncLeaseAdapter(LEADER_LOCK_NAME);

  sequencer = new BroadcastSequencerCore({
    clientId: tabClientId,
    initialState: { doc: state.doc, annotations: state.annotations },
    initialVersion: engine.getCollabState().version,
    bus: busAdapter.bus,
    lease: leaseAdapter.lease,
    settleMs: 120,
    onLeaderPersistDraft: (bundle) => {
      try {
        draftAdapter.set(DRAFT_STORAGE_KEY, CanonicalJsonCodec.serialize(bundle));
      } catch {
        // Ignore storage errors
      }
    },
    onSnapshotHydrated: (bundle, committedVersion) => {
      engine.loadDocumentState(bundle.doc, bundle.annotations, committedVersion);
      editor.getSubflowManager().setHostDocument(bundle.doc);
      editor.render();
      refreshUI();
      showToast(`Synced live document snapshot (v${committedVersion})`);
    },
  });

  unsubSequencerCommit = sequencer.onCommit((envelopes) => {
    if (envelopes.length === 0) return;
    engine.receiveRemoteCollabSteps(envelopes);
    editor.getSubflowManager().setHostDocument(engine.getState().doc);
    editor.render();
    refreshUI();
  });

  unsubSequencerSnap = sequencer.onSnapshot((bundle, version) => {
    engine.loadDocumentState(bundle.doc, bundle.annotations, version);
    editor.getSubflowManager().setHostDocument(bundle.doc);
    editor.render();
    refreshUI();
  });

  syncActive = true;
  updateSyncPill();
}

function handleEditorStateChanged(): void {
  flushLocalBatchToSequencer();
  persistDraftIfAllowed();
  refreshUI();
}

// ---------------------------------------------------------------------------
// Toolbar Construction (preventDefault on mousedown preserves IME & focus!)
// ---------------------------------------------------------------------------
interface ToolbarDef {
  readonly label: string;
  readonly onClick: () => void;
  readonly onDblClick?: () => void;
  readonly isActive?: () => boolean;
  readonly isDisabled?: () => boolean;
  readonly sepAfter?: boolean;
}

function makeButton(def: ToolbarDef): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.className = "tb-btn";
  btn.textContent = def.label;
  btn.addEventListener("mousedown", (ev) => {
    // Keep hidden textarea focused so CJK IME composition never drops!
    ev.preventDefault();
  });
  btn.addEventListener("click", () => {
    def.onClick();
    refreshUI();
  });
  if (def.onDblClick) {
    btn.addEventListener("dblclick", () => {
      def.onDblClick?.();
      refreshUI();
    });
  }
  return btn;
}

function runCmd(id: CommandId, params?: CommandParams): void {
  const res = editor.dispatch(id, params);
  if (res.status === "denied") {
    showToast(res.messageZh);
  }
}

const toolbarDefs: readonly ToolbarDef[] = [
  {
    label: "Undo",
    onClick: () => {
      const sub = editor.getSubflowManager();
      if (sub.getActiveSession()) sub.undoSubflow();
      else editor.getEngine().undo();
      editor.render();
      handleEditorStateChanged();
    },
  },
  {
    label: "Redo",
    onClick: () => {
      const sub = editor.getSubflowManager();
      if (sub.getActiveSession()) sub.redoSubflow();
      else editor.getEngine().redo();
      editor.render();
      handleEditorStateChanged();
    },
  },
  {
    label: "Format Painter",
    onClick: () => {
      editor.clickFormatPainter();
    },
    onDblClick: () => {
      editor.doubleClickFormatPainter();
    },
    isActive: () => editor.getFormatPainterMode() !== "inactive",
    sepAfter: true,
  },
  { label: "Bold", onClick: () => runCmd("toggle_bold") },
  { label: "Italic", onClick: () => runCmd("toggle_italic") },
  { label: "Underline", onClick: () => runCmd("toggle_underline"), sepAfter: true },
  {
    label: "Body",
    onClick: () => runCmd("set_heading_level", { level: 0 }),
  },
  {
    label: "H1",
    onClick: () => runCmd("set_heading_level", { level: 1 }),
  },
  {
    label: "H2",
    onClick: () => runCmd("set_heading_level", { level: 2 }),
    sepAfter: true,
  },
  { label: "Align L", onClick: () => runCmd("set_paragraph_align", { align: "left" }) },
  { label: "Align C", onClick: () => runCmd("set_paragraph_align", { align: "center" }) },
  {
    label: "Align R",
    onClick: () => runCmd("set_paragraph_align", { align: "right" }),
    sepAfter: true,
  },
  { label: "• List", onClick: () => runCmd("toggle_list", { listNumId: 1 }) },
  { label: "1. List", onClick: () => runCmd("toggle_list", { listNumId: 2 }), sepAfter: true },
  { label: "+ Table", onClick: () => runCmd("insert_table") },
  { label: "+ Row", onClick: () => runCmd("insert_table_row") },
  { label: "- Row", onClick: () => runCmd("delete_table_row") },
  { label: "Clear Cells", onClick: () => runCmd("clear_table_cells"), sepAfter: true },
  { label: "+ Float Box", onClick: () => runCmd("insert_floating_box") },
  { label: "+ Partition Break", onClick: () => runCmd("insert_section_break") },
  {
    label: "Portrait/Landscape",
    onClick: () => {
      runCmd("set_section_orientation");
    },
  },
  { label: "+ {PAGE}", onClick: () => runCmd("insert_page_number") },
  {
    label: "+ {TOTAL}",
    onClick: () => runCmd("insert_num_pages"),
    sepAfter: true,
  },
  {
    label: "Edit Header",
    onClick: () => {
      const sub = editor.getSubflowManager();
      const opened = sub.openSubflowSession(0, "header");
      if (opened.opened) {
        editor.render();
      }
    },
    isActive: () => editor.getActiveZone() === "header",
  },
  {
    label: "Edit Footer",
    onClick: () => {
      const sub = editor.getSubflowManager();
      const opened = sub.openSubflowSession(0, "footer");
      if (opened.opened) {
        editor.render();
      }
    },
    isActive: () => editor.getActiveZone() === "footer",
    sepAfter: true,
  },
  {
    label: "Crop Whitespace",
    onClick: () => {
      hideWhitespace = !hideWhitespace;
      editor.getEngine().setHidePageWhitespace(hideWhitespace);
      editor.render();
    },
    isActive: () => hideWhitespace,
  },
  {
    label: "Revision Guard",
    onClick: () => {
      const cur = Boolean(editor.getEngine().getState().doc.attrs.trackRevisions);
      editor.getEngine().setDocumentFlags({ trackRevisions: !cur });
      editor.getSubflowManager().setHostDocument(editor.getEngine().getState().doc);
      editor.render();
    },
    isActive: () => Boolean(editor.getEngine().getState().doc.attrs.trackRevisions),
  },
  {
    label: "Read-Only",
    onClick: () => {
      const cur = Boolean(editor.getEngine().getState().doc.attrs.readOnly);
      editor.getEngine().setDocumentFlags({ readOnly: !cur });
      editor.getSubflowManager().setHostDocument(editor.getEngine().getState().doc);
      editor.render();
    },
    isActive: () => Boolean(editor.getEngine().getState().doc.attrs.readOnly),
    sepAfter: true,
  },
  {
    label: "+ Comment",
    onClick: () => openInlineAnnotationBar("comment"),
  },
  {
    label: "+ Bookmark",
    onClick: () => openInlineAnnotationBar("bookmark"),
  },
];

const toolbarButtons: Array<{ readonly def: ToolbarDef; readonly el: HTMLButtonElement }> = [];
for (const def of toolbarDefs) {
  const el = makeButton(def);
  editorToolbar.appendChild(el);
  toolbarButtons.push({ def, el });
  if (def.sepAfter) {
    const sep = document.createElement("div");
    sep.className = "tb-sep";
    editorToolbar.appendChild(sep);
  }
}

function openInlineAnnotationBar(kind: "comment" | "bookmark"): void {
  pendingAnnotationKind = kind;
  inlineAnnLabel.textContent = kind === "comment" ? "Add Comment" : "Add Bookmark";
  inlineAnnInput.value = "";
  inlineAnnBar.classList.remove("hidden");
  inlineAnnInput.focus();
}

function closeInlineAnnotationBar(): void {
  pendingAnnotationKind = null;
  inlineAnnBar.classList.add("hidden");
  editor.focus();
}

inlineAnnConfirm.addEventListener("mousedown", (ev) => ev.preventDefault());
inlineAnnConfirm.addEventListener("click", () => {
  const kind = pendingAnnotationKind;
  const val = inlineAnnInput.value.trim();
  if (kind && val.length > 0) {
    runCmd("add_annotation", { annotationKind: kind, text: val });
    annotationsPanel.classList.remove("hidden");
  }
  closeInlineAnnotationBar();
  refreshUI();
});

inlineAnnCancel.addEventListener("mousedown", (ev) => ev.preventDefault());
inlineAnnCancel.addEventListener("click", () => {
  closeInlineAnnotationBar();
});

// ---------------------------------------------------------------------------
// Templates & Codec File Actions
// ---------------------------------------------------------------------------
for (const preset of TEMPLATE_PRESETS) {
  const opt = document.createElement("option");
  opt.value = preset.id;
  opt.textContent = preset.label;
  if (preset.id === "report") opt.selected = true;
  templateSelect.appendChild(opt);
}

function loadTemplate(id: TemplateId): void {
  const preset = buildTemplatePreset(id);
  const engine = editor.getEngine();
  engine.loadDocumentState(preset.doc, preset.annotations, 0);
  editor.getSubflowManager().closeSubflowSession("load_template");
  editor.getSubflowManager().setHostDocument(preset.doc);
  editor.render();
  persistDraftIfAllowed();
  refreshUI();
  showToast(`Loaded template: ${preset.label}`);
}

btnNewBlank.addEventListener("click", () => loadTemplate("blank"));
templateSelect.addEventListener("change", () => {
  loadTemplate(templateSelect.value as TemplateId);
});

btnOpenDocJson.addEventListener("click", () => fileInputDocJson.click());
fileInputDocJson.addEventListener("change", async () => {
  const file = fileInputDocJson.files?.[0];
  if (!file) return;
  try {
    const raw = await file.text();
    const bundle = CanonicalJsonCodec.deserialize(raw);
    editor.getEngine().loadDocumentState(bundle.doc, bundle.annotations, 0);
    editor.getSubflowManager().setHostDocument(bundle.doc);
    editor.render();
    persistDraftIfAllowed();
    refreshUI();
    showToast(`Opened ${file.name}`);
  } catch (err) {
    showToast(`Failed to open .docjson: ${err instanceof Error ? err.message : String(err)}`);
  }
  fileInputDocJson.value = "";
});

btnSaveDocJson.addEventListener("click", () => {
  const state = editor.getEngine().getState();
  const content = CanonicalJsonCodec.serialize({
    doc: state.doc,
    annotations: state.annotations,
    subflows: editor.getSubflowManager().getCatalog(),
  });
  downloadTextFile("document.docjson", content, "application/vnd.docengine+json");
  showToast("Saved document.docjson");
});

btnImportMd.addEventListener("click", () => fileInputMd.click());
fileInputMd.addEventListener("change", async () => {
  const file = fileInputMd.files?.[0];
  if (!file) return;
  try {
    const raw = await file.text();
    const bundle = MarkdownCodec.deserialize(raw);
    editor.getEngine().loadDocumentState(bundle.doc, bundle.annotations, 0);
    editor.getSubflowManager().setHostDocument(bundle.doc);
    editor.render();
    persistDraftIfAllowed();
    refreshUI();
    showToast(`Imported ${file.name}`);
  } catch (err) {
    showToast(`Failed to import .md: ${err instanceof Error ? err.message : String(err)}`);
  }
  fileInputMd.value = "";
});

btnExportMd.addEventListener("click", () => {
  const state = editor.getEngine().getState();
  const md = MarkdownCodec.serialize({
    doc: state.doc,
    annotations: state.annotations,
  });
  downloadTextFile("document.md", md, "text/markdown");
  showToast("Exported document.md");
});

btnClearDraft.addEventListener("click", () => {
  draftAdapter.clear(DRAFT_STORAGE_KEY);
  showToast("Cleared saved local draft");
});

syncStatusPill.addEventListener("click", () => {
  if (syncActive) {
    stopLiveSync();
    showToast("Switched to Standalone mode");
  } else {
    startLiveSync();
    showToast("Multi-Tab Live Sync enabled");
  }
});

// ---------------------------------------------------------------------------
// Panels & Subflow Controls
// ---------------------------------------------------------------------------
btnToggleAnnotations.addEventListener("click", () => {
  annotationsPanel.classList.toggle("hidden");
  refreshAnnotationsPanel();
});
btnCloseAnnotations.addEventListener("click", () => annotationsPanel.classList.add("hidden"));

btnToggleDevtools.addEventListener("click", () => {
  devtoolsDrawer.classList.toggle("hidden");
  refreshDevtools();
});
btnCloseDevtools.addEventListener("click", () => devtoolsDrawer.classList.add("hidden"));

btnExitSubflow.addEventListener("mousedown", (ev) => ev.preventDefault());
btnExitSubflow.addEventListener("click", () => {
  editor.getSubflowManager().closeSubflowSession("toolbar_exit");
  editor.render();
  refreshUI();
});

btnInheritPrev.addEventListener("mousedown", (ev) => ev.preventDefault());
btnInheritPrev.addEventListener("click", () => {
  const sub = editor.getSubflowManager();
  const active = sub.getActiveSession();
  if (!active || active.sectionIndex === 0) return;
  const slotKey: HeaderFooterSlotKey = active.slotKey;
  sub.setLinkToPrevious(active.sectionIndex, slotKey, !active.inherited);
  editor.render();
  refreshUI();
});

// ---------------------------------------------------------------------------
// DevTools Sandbox Controls
// ---------------------------------------------------------------------------
btnToggleSandbox.addEventListener("click", () => {
  const next = sandboxController.getViewMode() === "dual" ? "single" : "dual";
  sandboxController.setViewMode(next);
  btnToggleSandbox.textContent = next === "dual" ? "Sandbox: Dual A|B" : "Manual Flight-Queue";
  refreshDevtools();
});

for (const sc of [1, 2, 3, 4, 5, 6, 7] as const) {
  const b = document.createElement("button");
  b.className = "mini-btn";
  b.textContent = `S${sc}`;
  b.addEventListener("click", () => {
    const res = sandboxController.runScenario(sc);
    showToast(`Sandbox S${sc}: ${res.message}`);
    refreshDevtools();
  });
  dtSandboxScenarios.appendChild(b);
}

dtTtPrev.addEventListener("click", () => {
  sandboxController.scrubTimeline(sandboxController.getScrubIndex() - 1);
  refreshDevtools();
});
dtTtNext.addEventListener("click", () => {
  sandboxController.scrubTimeline(sandboxController.getScrubIndex() + 1);
  refreshDevtools();
});
dtTtSlider.addEventListener("input", () => {
  sandboxController.scrubTimeline(Number(dtTtSlider.value));
  refreshDevtools();
});
dtTtLive.addEventListener("click", () => {
  sandboxController.resumeLiveTimeline();
  refreshDevtools();
});

// ---------------------------------------------------------------------------
// UI Refresh Loop
// ---------------------------------------------------------------------------
function refreshAnnotationsPanel(): void {
  const annotations = editor.getEngine().getState().annotations;
  annotationsList.innerHTML = "";
  if (annotations.length === 0) {
    const empty = document.createElement("div");
    empty.className = "status-mono";
    empty.textContent = "No annotations yet. Select text and click + Comment or + Bookmark.";
    annotationsList.appendChild(empty);
    return;
  }

  for (const ann of annotations) {
    const item = document.createElement("div");
    item.className = "ann-item";
    const head = document.createElement("div");
    head.className = "ann-item-head";
    head.textContent = `${ann.kind.toUpperCase()} [${ann.start}..${ann.end}]`;

    const rmBtn = document.createElement("button");
    rmBtn.className = "mini-btn";
    rmBtn.textContent = "Remove";
    rmBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      runCmd("remove_annotation", { id: ann.id });
      refreshUI();
    });
    head.appendChild(rmBtn);

    const body = document.createElement("div");
    body.className = "ann-item-body";
    body.textContent = ann.text ?? ann.id;

    item.appendChild(head);
    item.appendChild(body);
    item.addEventListener("click", () => {
      editor.setSelection({ kind: "text", anchor: ann.start, head: ann.end, affinity: "forward" });
      editor.focus();
    });
    annotationsList.appendChild(item);
  }
}

function refreshDevtools(): void {
  if (devtoolsDrawer.classList.contains("hidden")) return;

  const engine = editor.getEngine();
  const layout = engine.getLayout();
  const state = engine.getState();

  // Time-travel readout from sandbox controller
  const totalFrames = sandboxController.getTimelineHeadIndex();
  const cursor = sandboxController.getScrubIndex();
  const isScrubbing = sandboxController.isTimeTraveling();
  dtTtSlider.max = String(totalFrames);
  dtTtSlider.value = String(cursor);
  dtTtReadout.textContent = `Frame ${cursor} / ${totalFrames} ${isScrubbing ? "(Frozen)" : "(Live)"}`;
  dtTtLive.classList.toggle("hidden", !isScrubbing);

  // Sandbox queue status
  const net = sandboxController.getNetworkStatus();
  dtSandboxControls.innerHTML = "";
  const flushBtn = document.createElement("button");
  flushBtn.className = "mini-btn";
  const inFlight =
    net.pendingOutboundA + net.pendingOutboundB + net.pendingInboundA + net.pendingInboundB;
  flushBtn.textContent = `Deliver (${inFlight})`;
  flushBtn.addEventListener("click", () => {
    sandboxController.deliverServerToClient(sandboxController.getActiveClientId());
    refreshDevtools();
  });
  const syncBtn = document.createElement("button");
  syncBtn.className = "mini-btn";
  syncBtn.textContent = "Flush All";
  syncBtn.addEventListener("click", () => {
    sandboxController.syncAllNetwork();
    refreshDevtools();
  });
  dtSandboxControls.appendChild(flushBtn);
  dtSandboxControls.appendChild(syncBtn);

  // Layout telemetry from primary editor
  dtLayoutTelemetry.innerHTML = "";
  const metrics = [
    ["Pages", String(layout.diagnostics.totalPages)],
    ["Reused ===", String(layout.diagnostics.reusedPagesCount)],
    ["Reflowed", String(layout.diagnostics.reflowedPagesCount)],
    ["Revision", String(state.revision)],
  ];
  for (const [k, v] of metrics) {
    const box = document.createElement("div");
    box.className = "kv-box";
    box.textContent = `${k}: ${v}`;
    dtLayoutTelemetry.appendChild(box);
  }

  dtPagePills.innerHTML = "";
  for (const p of layout.pages) {
    const pill = document.createElement("span");
    const reused = p.pageIndex >= layout.diagnostics.reflowedPagesCount;
    pill.className = `reuse-pill ${reused ? "reuse-hit" : "reuse-miss"}`;
    pill.textContent = `P${p.displayPageNumber} ${reused ? "===" : "reflow"}`;
    dtPagePills.appendChild(pill);
  }

  // Command snapshot
  const cmds = engine.getCommandStates();
  dtCommands.innerHTML = "";
  for (const id of Object.keys(cmds.items) as CommandId[]) {
    const item = cmds.items[id];
    const row = document.createElement("div");
    row.className = "trace-item";
    row.textContent = `${item.id}: ${item.enabled ? "ON" : `DENY(${item.denialCode})`}`;
    dtCommands.appendChild(row);
  }

  // Transaction trace stream
  dtTraces.innerHTML = "";
  for (const tr of engine.getTraces()) {
    const row = document.createElement("div");
    row.className = "trace-item";
    row.textContent = `#${tr.seq} [${tr.source}] ${tr.label} · ${tr.stepsSummary.join(", ") || "no-step"}`;
    dtTraces.appendChild(row);
  }
}

function refreshUI(): void {
  const zone = editor.getActiveZone();
  const activeSub = editor.getSubflowManager().getActiveSession();
  const sel = activeSub ? activeSub.state.selection : editor.getEngine().getState().selection;

  zoneIndicator.textContent =
    zone === "body"
      ? "Body"
      : `${zone === "header" ? "Header" : "Footer"} (Sec ${(activeSub?.sectionIndex ?? 0) + 1})`;
  btnExitSubflow.classList.toggle("hidden", zone === "body");
  btnInheritPrev.classList.toggle("hidden", !activeSub || activeSub.sectionIndex === 0);
  if (activeSub && activeSub.sectionIndex > 0) {
    btnInheritPrev.textContent = `Inherit Prev: ${activeSub.inherited ? "ON" : "OFF"}`;
  }

  caretStatus.textContent = `pos=${sel.head}${sel.empty ? "" : ` [${sel.from}..${sel.to}]`}`;

  for (const { def, el } of toolbarButtons) {
    el.classList.toggle("active", def.isActive ? def.isActive() : false);
    el.disabled = def.isDisabled ? def.isDisabled() : false;
  }

  updateSyncPill();
  if (!annotationsPanel.classList.contains("hidden")) {
    refreshAnnotationsPanel();
  }
  refreshDevtools();
}

// Start with Multi-Tab Live Sync active by default when BroadcastChannel is available.
if (typeof BroadcastChannel !== "undefined") {
  startLiveSync();
}
refreshUI();
editor.focus();
