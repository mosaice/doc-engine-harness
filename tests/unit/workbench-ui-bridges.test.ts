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
  DocumentEngineCoordinator,
  type FormatPainterMode,
  HeaderFooterSubflowSessionManager,
  stepFormatPainterStatechart,
} from "../../src/l1-input/index.ts";
import { DETERMINISTIC_TEXT_MEASURER } from "../../src/l8-layout/index.ts";
import { DualCanvasOtLabBridge } from "../../workbench/ot-lab-bridge.ts";
import { buildTemplatePreset, TEMPLATE_PRESETS } from "../../workbench/templates.ts";
import {
  LocalTimeTravelFallback,
  resolveLatestPipelineTrace,
} from "../../workbench/time-travel-bridge.ts";
import {
  executeToolbarAction,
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
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const l of listeners) l();
  };

  return {
    getEngine: () => engine,
    getSubflowManager: () => subflowManager,
    getMeasurer: () => DETERMINISTIC_TEXT_MEASURER as never,
    getActiveZone: () => subflowManager.getActiveSession()?.kind ?? "body",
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
    setSelection: (candidate) => {
      engine.setSelection(candidate);
      notify();
    },
    setDebugOverlays: (next) => {
      overlays = { ...overlays, ...next };
      notify();
    },
    getDebugOverlays: () => overlays,
    getPipelineTrace: () => [],
    getTimeTravel: () => ({
      getFrames: () => [],
      getCurrentFrameIndex: () => 0,
      isScrubbingReadOnly: () => false,
      getBufferedRemotePacketCount: () => 0,
      scrubTo: () => {},
      stepPrev: () => {},
      stepNext: () => {},
      returnToLive: () => {},
    }),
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
  it("builds all 5 template presets with zero document invariant violations", () => {
    expect(TEMPLATE_PRESETS.map((p) => p.id)).toEqual([
      "blank",
      "report",
      "bidi_annotations",
      "editorial_float",
      "stress_167_floats",
    ]);
    for (const entry of TEMPLATE_PRESETS) {
      const preset = buildTemplatePreset(entry.id);
      const issues = validateDocumentInvariants(preset.doc, preset.annotations);
      expect(issues).toEqual([]);
    }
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
    expect(roBold.title).toContain("Blocked [");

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

  it("LocalTimeTravelFallback scrubs to historical frames and restores live state cleanly", () => {
    const editor = createHeadlessMountedEditor("tt_test");
    let ticks = 0;
    const tt = new LocalTimeTravelFallback(editor, () => {
      ticks += 1;
    });

    const baseline = extractPlainText(editor.getEngine().getState().doc);
    editor.setSelection({ kind: "text", anchor: 1, head: 1 });
    editor.dispatch("insert_text", { text: "Hello " });
    const afterEdit = extractPlainText(editor.getEngine().getState().doc);
    expect(afterEdit).toContain("Hello ");

    expect(tt.getFrames()).toHaveLength(2);
    expect(tt.isScrubbingReadOnly()).toBe(false);

    tt.stepPrev();
    expect(tt.isScrubbingReadOnly()).toBe(true);
    expect(extractPlainText(editor.getEngine().getState().doc)).toBe(baseline);

    tt.returnToLive();
    expect(tt.isScrubbingReadOnly()).toBe(false);
    expect(extractPlainText(editor.getEngine().getState().doc)).toBe(afterEdit);
    expect(ticks).toBeGreaterThan(0);

    const trace = resolveLatestPipelineTrace(editor);
    expect(trace.pageTraces.length).toBeGreaterThanOrEqual(1);
    tt.dispose();
  });
});
