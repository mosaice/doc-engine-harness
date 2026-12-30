import { describe, expect, it } from "vitest";
import type { MountedDocumentEditor } from "../../host/index.ts";
import { DEFAULT_DEBUG_OVERLAY_OPTIONS, type DebugOverlayOptions } from "../../host/index.ts";
import {
  createDocument,
  createParagraph,
  createText,
  extractPlainText,
  validateDocumentInvariants,
} from "../../src/l0-model/index.ts";
import {
  buildSubflowSyncReplaceSteps,
  DocumentEngineCoordinator,
  type FormatPainterMode,
  HeaderFooterSubflowSessionManager,
  stepFormatPainterStatechart,
} from "../../src/l1-input/index.ts";
import { DETERMINISTIC_TEXT_MEASURER } from "../../src/l8-layout/index.ts";
import { DualCanvasOtLabBridge } from "../../workbench/ot-lab-bridge.ts";
import { buildTemplatePreset, TEMPLATE_PRESETS } from "../../workbench/templates.ts";
import {
  resolveActiveTimeTravel,
  resolveLatestPipelineTrace,
} from "../../workbench/time-travel-bridge.ts";
import {
  executeToolbarAction,
  getCaretPageIndex,
  getProjectedToolbarButton,
  resolveToolbarButtonState,
  TOOLBAR_GROUPS,
  type ToolbarActionContext,
} from "../../workbench/toolbar-defs.ts";

/**
 * Minimal headless `MountedDocumentEditor` backed by real `DocumentEngineCoordinator`
 * and `HeaderFooterSubflowSessionManager` (zero DOM required for unit testing).
 */
function createHeadlessMountedEditor(clientId: string): MountedDocumentEditor {
  const initialDoc = createDocument([createParagraph([createText("Initial text")])]);
  const engine = new DocumentEngineCoordinator(
    initialDoc,
    [],
    clientId,
    DETERMINISTIC_TEXT_MEASURER,
  );
  const subflowManager = new HeaderFooterSubflowSessionManager(initialDoc, { sections: [{}] });
  let fpMode: FormatPainterMode = "inactive";
  let overlays: DebugOverlayOptions = { ...DEFAULT_DEBUG_OVERLAY_OPTIONS };
  const timeTravelStub = {
    getFrames: () => [],
    getCurrentFrameIndex: () => 0,
    isScrubbingReadOnly: () => false,
    getBufferedRemotePacketCount: () => 0,
    scrubTo: () => {},
    stepPrev: () => {},
    stepNext: () => {},
    returnToLive: () => {},
  };
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const l of listeners) l();
  };

  return {
    getEngine: () => engine,
    getSubflowManager: () => subflowManager,
    getMeasurer: () => DETERMINISTIC_TEXT_MEASURER as never,
    getActiveZone: () => subflowManager.getActiveSession()?.kind ?? "body",
    getCaretPageIndex: () => engine.getCaretPageIndex(),
    getFormatPainterMode: () => fpMode,
    clickFormatPainter: () => {
      fpMode = stepFormatPainterStatechart(fpMode, "toolbar_single_click").nextMode;
      notify();
      return fpMode;
    },
    doubleClickFormatPainter: () => {
      fpMode = stepFormatPainterStatechart(fpMode, "toolbar_double_click").nextMode;
      notify();
      return fpMode;
    },
    cancelFormatPainter: () => {
      fpMode = stepFormatPainterStatechart(fpMode, "escape_key").nextMode;
      notify();
      return fpMode;
    },
    getSelectedFloat: () => null,
    clearSelectedFloat: () => {},
    getRenderSeq: () => 0,
    getMountedCanvasDiagnostics: () => [],
    enqueueRemoteSyncPacket: (applyFn) => {
      applyFn();
    },
    dispatch: (commandId, params) => {
      const res = engine.dispatchCommand(commandId, params);
      notify();
      return res;
    },
    undo: () => {
      const ok = engine.undo();
      notify();
      return ok;
    },
    redo: () => {
      const ok = engine.redo();
      notify();
      return ok;
    },
    loadDocument: (bundle, version = 0) => {
      engine.loadDocumentState(bundle.doc, bundle.annotations, version);
      subflowManager.loadHostState(bundle.doc, bundle.subflows);
      notify();
    },
    setDocumentFlags: (flags) => {
      const next = engine.setDocumentFlags(flags);
      subflowManager.setHostDocument(next.doc);
      notify();
      return next;
    },
    setSelection: (candidate) => {
      engine.setSelection(candidate);
      notify();
    },
    setDebugOverlays: (next) => {
      overlays = { ...overlays, ...next };
      notify();
    },
    getDebugOverlays: () => overlays,
    setLocale: () => {},
    getLocale: () => "zh",
    getPipelineTrace: () => [],
    getTimeTravel: () => timeTravelStub,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    scrollToPage: () => {},
    scrollToPosition: () => {},
    focus: () => {},
    render: () => {},
    destroy: () => {
      listeners.clear();
    },
  };
}

describe("Workbench UI Bridges & Data-Driven Modules", () => {
  it("builds all 6 template presets in both zh and en with zero document invariant violations", () => {
    expect(TEMPLATE_PRESETS.map((p) => p.id)).toEqual([
      "report",
      "editorial_float",
      "bilingual",
      "stress_167_floats",
      "all_elements",
      "blank",
    ]);
    for (const entry of TEMPLATE_PRESETS) {
      const zhPreset = buildTemplatePreset(entry.id, "zh");
      const enPreset = buildTemplatePreset(entry.id, "en");
      expect(validateDocumentInvariants(zhPreset.doc, zhPreset.annotations)).toEqual([]);
      expect(validateDocumentInvariants(enPreset.doc, enPreset.annotations)).toEqual([]);

      const zhText = extractPlainText(zhPreset.doc);
      const enText = extractPlainText(enPreset.doc);
      if (entry.id === "blank") {
        expect(zhText).toBe("");
        expect(enText).toBe("");
      } else {
        expect(zhText.length).toBeGreaterThan(0);
        expect(enText.length).toBeGreaterThan(0);
        expect(zhText, `${entry.id} zh and en text must differ`).not.toBe(enText);
        expect(/[\u4e00-\u9fff]/.test(zhText), `${entry.id} zh must contain CJK`).toBe(true);
      }
    }

    // Verify all_elements showcase includes headings, marks, alignments, list, float, table, fields, subflows, and annotations
    const allElZh = buildTemplatePreset("all_elements", "zh");
    expect(
      allElZh.doc.children.some((b) => b.kind === "paragraph" && b.attrs.outlineLevel === 1),
    ).toBe(true);
    expect(
      allElZh.doc.children.some((b) => b.kind === "paragraph" && b.attrs.outlineLevel === 2),
    ).toBe(true);
    expect(
      allElZh.doc.children.some((b) => b.kind === "paragraph" && b.attrs.align === "center"),
    ).toBe(true);
    expect(
      allElZh.doc.children.some((b) => b.kind === "paragraph" && b.attrs.align === "right"),
    ).toBe(true);
    expect(
      allElZh.doc.children.some(
        (b) => b.kind === "paragraph" && (b.attrs.floatingObstacles?.length ?? 0) > 0,
      ),
    ).toBe(true);
    expect(allElZh.doc.children.some((b) => b.kind === "table")).toBe(true);
    expect(allElZh.annotations.some((a) => a.kind === "comment")).toBe(true);
    expect(allElZh.annotations.some((a) => a.kind === "bookmark")).toBe(true);
    expect(allElZh.subflows.sections[0]?.slots?.["header:default"]).toBeDefined();
    expect(allElZh.subflows.sections[0]?.slots?.["footer:default"]).toBeDefined();
  });

  it("DualCanvasOtLabBridge Preset 1 delivers out-of-order, rebases, and converges DocA === DocB", () => {
    const peerA = createHeadlessMountedEditor("peer_A");
    const peerB = createHeadlessMountedEditor("peer_B");
    const bridge = new DualCanvasOtLabBridge();
    bridge.attachEditors(peerA, peerB);

    bridge.loadConflictPreset("concurrent_format_and_insert");
    const staged = bridge.getSnapshot();
    expect(staged.inFlight).toHaveLength(2);
    expect(staged.converged).toBe(false);

    // Deliver Peer B first (out-of-order), then flush Peer A (triggers OT rebase)
    expect(bridge.deliverOutOfOrder()).toBe(true);
    expect(bridge.flushAll()).toBe(1);

    const finalSnap = bridge.getSnapshot();
    expect(finalSnap.converged).toBe(true);
    expect(finalSnap.inFlight).toHaveLength(0);
    expect(finalSnap.history.some((r) => r.rebasedOverSteps > 0)).toBe(true);

    const textA = extractPlainText(peerA.getEngine().getState().doc);
    const textB = extractPlainText(peerB.getEngine().getState().doc);
    expect(textA).toBe(textB);
    expect(textA).toContain("[Live] ");
  });

  it("DualCanvasOtLabBridge Preset 2 supports Selective Undo Peer A while preserving Peer B's edit", () => {
    const peerA = createHeadlessMountedEditor("peer_A");
    const peerB = createHeadlessMountedEditor("peer_B");
    const bridge = new DualCanvasOtLabBridge();
    bridge.attachEditors(peerA, peerB);

    bridge.loadConflictPreset("concurrent_edit_selective_undo");
    expect(bridge.deliverOutOfOrder()).toBe(true);
    bridge.flushAll();

    expect(bridge.getSnapshot().converged).toBe(true);
    expect(extractPlainText(peerA.getEngine().getState().doc)).toContain("Alice: ");
    expect(extractPlainText(peerA.getEngine().getState().doc)).toContain(" [BobEdit]");

    // Selective Undo Peer A only -> stages undo packet -> flush converges both peers
    expect(bridge.undoPeer("A")).toBe(true);
    expect(bridge.getSnapshot().inFlight).toHaveLength(1);
    bridge.flushAll();

    const finalTextA = extractPlainText(peerA.getEngine().getState().doc);
    const finalTextB = extractPlainText(peerB.getEngine().getState().doc);
    expect(bridge.getSnapshot().converged).toBe(true);
    expect(finalTextA).toBe(finalTextB);
    expect(finalTextA).not.toContain("Alice: ");
    expect(finalTextA).toContain(" [BobEdit]");
  });

  it("TOOLBAR_GROUPS have unique testIdKeys and resolveToolbarButtonState respects Read-Only & Time-Travel", () => {
    const allItems = TOOLBAR_GROUPS.flatMap((g) => g.items);
    const keys = allItems.map((i) => i.testIdKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(allItems.length).toBeGreaterThanOrEqual(22);

    const editor = createHeadlessMountedEditor("tb_test");
    const baseCtx: ToolbarActionContext = {
      editor,
      isTimeTravelReadOnly: false,
      hideWhitespace: false,
      onToggleHideWhitespace: () => {},
      onOpenAnnotationBar: () => {},
      onNotify: () => {},
    };

    // During Time-Travel Read-Only: Bold disabled, Crop Whitespace still enabled
    const boldItem = allItems.find((i) => i.testIdKey === "toggle_bold")!;
    const cropItem = allItems.find((i) => i.testIdKey === "crop_whitespace")!;
    const snap = editor.getEngine().getCommandStates();

    const ttBold = resolveToolbarButtonState(boldItem, snap, {
      ...baseCtx,
      isTimeTravelReadOnly: true,
    });
    expect(ttBold.disabled).toBe(true);
    expect(ttBold.title).toContain("Time-Travel Read-Only");

    const ttCrop = resolveToolbarButtonState(cropItem, snap, {
      ...baseCtx,
      isTimeTravelReadOnly: true,
    });
    expect(ttCrop.disabled).toBe(false);

    // When document is Read-Only, command snapshot disables Bold with DenialCode tooltip
    editor.getEngine().setDocumentFlags({ readOnly: true });
    const roSnap = editor.getEngine().getCommandStates();
    const roBold = resolveToolbarButtonState(boldItem, roSnap, baseCtx);
    expect(roBold.disabled).toBe(true);
    expect(roBold.title).toContain("Unavailable");
    expect(roBold.title).toContain("read-only mode");
    expect(roBold.title).not.toContain("READ_ONLY_DOCUMENT");
    expect(roBold.denialCode).toBe("READ_ONLY_DOCUMENT");

    // Read-Only also disables undo, redo, and format_painter with plain-language ZH/EN tooltips
    for (const key of ["undo", "redo", "format_painter"] as const) {
      const targetItem = allItems.find((i) => i.testIdKey === key)!;
      const roEn = resolveToolbarButtonState(targetItem, roSnap, baseCtx, "en");
      expect(roEn.disabled, `${key} (en) must be disabled in read-only`).toBe(true);
      expect(roEn.active).toBe(false);
      expect(roEn.denialCode).toBe("READ_ONLY_DOCUMENT");
      expect(roEn.title).toContain("read-only mode");
      expect(roEn.title).not.toContain("READ_ONLY_DOCUMENT");

      const roZh = resolveToolbarButtonState(targetItem, roSnap, baseCtx, "zh");
      expect(roZh.disabled, `${key} (zh) must be disabled in read-only`).toBe(true);
      expect(roZh.active).toBe(false);
      expect(roZh.denialCode).toBe("READ_ONLY_DOCUMENT");
      expect(roZh.title).toContain("只读模式");
      expect(roZh.title).not.toContain("READ_ONLY_DOCUMENT");
    }

    // Format painter single/double click state transitions reflected in button label
    editor.getEngine().setDocumentFlags({ readOnly: false });
    const fpItem = allItems.find((i) => i.testIdKey === "format_painter")!;
    executeToolbarAction(fpItem, baseCtx);
    expect(
      resolveToolbarButtonState(fpItem, editor.getEngine().getCommandStates(), baseCtx).label,
    ).toBe("Painter (Armed)");
    editor.doubleClickFormatPainter();
    expect(
      resolveToolbarButtonState(fpItem, editor.getEngine().getCommandStates(), baseCtx).label,
    ).toBe("Painter (Locked)");
  });

  it("setDocumentFlags patches root AttrStep(pos=-1) in L6 History so undo/redo keep live governance flags", () => {
    const editor = createHeadlessMountedEditor("flag_history_test");
    const engine = editor.getEngine();
    engine.setSelection({ kind: "text", anchor: 1, head: 1 });
    const res = engine.dispatchCommand("set_section_orientation");
    expect(res.status).toBe("executed");

    // Enable trackRevisions after a root AttrStep(pos === -1) was recorded
    engine.setDocumentFlags({ trackRevisions: true });
    expect(engine.getState().doc.attrs.trackRevisions).toBe(true);

    expect(engine.undo()).toBe(true);
    expect(engine.getState().doc.attrs.trackRevisions).toBe(true);

    expect(engine.redo()).toBe(true);
    expect(engine.getState().doc.attrs.trackRevisions).toBe(true);
  });

  it("DocumentEngineCoordinator blocks undo and redo fail-closed when doc.attrs.readOnly is true", () => {
    const editor = createHeadlessMountedEditor("ro_undo_redo_test");
    const engine = editor.getEngine();
    engine.setSelection({ kind: "text", anchor: 1, head: 1 });
    engine.dispatchCommand("insert_text", { text: "LOCKED_" });
    const lockedText = extractPlainText(engine.getState().doc);
    expect(lockedText).toContain("LOCKED_");

    engine.setDocumentFlags({ readOnly: true });
    expect(engine.undo()).toBe(false);
    expect(extractPlainText(engine.getState().doc)).toBe(lockedText);

    engine.setDocumentFlags({ readOnly: false });
    expect(engine.undo()).toBe(true);
    expect(extractPlainText(engine.getState().doc)).not.toContain("LOCKED_");

    engine.setDocumentFlags({ readOnly: true });
    expect(engine.redo()).toBe(false);
    expect(extractPlainText(engine.getState().doc)).not.toContain("LOCKED_");
  });

  it("resolveActiveTimeTravel delegates to the host time-travel controller and trace resolves from live layout", () => {
    const editor = createHeadlessMountedEditor("tt_test");
    const hostTt = editor.getTimeTravel();
    expect(resolveActiveTimeTravel(editor)).toBe(hostTt);

    editor.setSelection({ kind: "text", anchor: 1, head: 1 });
    editor.dispatch("insert_text", { text: "Hello " });
    expect(extractPlainText(editor.getEngine().getState().doc)).toContain("Hello ");

    const trace = resolveLatestPipelineTrace(editor);
    expect(trace.pageTraces.length).toBeGreaterThanOrEqual(1);
  });

  it("wires toolbar heading/align/list/denial state through L9 projectToolbarViewModel & CommandStateSnapshot and exposes safe L1 subflow sync helpers", () => {
    const editor = createHeadlessMountedEditor("l9_wiring_test");
    const baseCtx: ToolbarActionContext = {
      editor,
      isTimeTravelReadOnly: false,
      hideWhitespace: false,
      onToggleHideWhitespace: () => {},
      onOpenAnnotationBar: () => {},
      onNotify: () => {},
    };
    const allItems = TOOLBAR_GROUPS.flatMap((g) => g.items);
    const byKey = (key: string) => allItems.find((i) => i.testIdKey === key)!;

    editor.setSelection({ kind: "text", anchor: 1, head: 1 });
    editor.dispatch("set_heading_level", { level: 2 });
    editor.dispatch("set_paragraph_align", { align: "center" });
    editor.dispatch("toggle_list", { listNumId: 2 });

    const snap = editor.getEngine().getCommandStates();
    expect(snap.activeHeadingLevel).toBe(2);
    expect(snap.activeParagraphAlign).toBe("center");
    expect(snap.activeListNumId).toBe(2);
    expect(snap.selectionEmpty).toBe(true);

    // L9 projectToolbarViewModel projection matches CommandStateSnapshot
    const boldVm = getProjectedToolbarButton(snap, "toggle_bold");
    expect(boldVm?.disabled).toBe(false);
    expect(resolveToolbarButtonState(byKey("heading_2"), snap, baseCtx).active).toBe(true);
    expect(resolveToolbarButtonState(byKey("heading_0"), snap, baseCtx).active).toBe(false);
    expect(resolveToolbarButtonState(byKey("align_center"), snap, baseCtx).active).toBe(true);
    expect(resolveToolbarButtonState(byKey("list_ordered"), snap, baseCtx).active).toBe(true);
    expect(resolveToolbarButtonState(byKey("add_comment"), snap, baseCtx).disabled).toBe(true);
    expect(getCaretPageIndex(editor)).toBe(0);

    // High-level L1 subflow sync helpers replace direct L0/L5/L8 construction in live-sync.ts
    const prevDoc = createDocument([createParagraph([createText("Old header")])]);
    const nextDoc = createDocument([createParagraph([createText("Synced header")])]);
    const steps = buildSubflowSyncReplaceSteps(prevDoc, nextDoc);
    expect(steps).toHaveLength(1);
    expect(steps[0]?.kind).toBe("replace");

    const subMgr = editor.getSubflowManager();
    subMgr.applyRemoteSubflowSlot(0, "header:default", nextDoc, editor.getEngine().getState().doc);
    expect(extractPlainText(subMgr.getCatalog().sections[0]!.slots!["header:default"]!)).toBe(
      "Synced header",
    );
  });
});
