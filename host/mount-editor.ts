import type { CanonicalDocBundle } from "../src/adapters/codecs/index.ts";
import type { AnnotationTable, DocumentNode } from "../src/l0-model/index.ts";
import {
  type CommandExecutionOutcome,
  type CommandId,
  type CommandParams,
  DocumentEngineCoordinator,
  type EngineStateSnapshot,
  type EngineTransactionEvent,
  type FormatPainterMode,
  HeaderFooterSubflowSessionManager,
  type SubflowCommandOutcome,
  summarizeStepsForTrace,
} from "../src/l1-input/index.ts";
import type { SelectionCandidate } from "../src/l2-selection/index.ts";
import { DEFAULT_EDITOR_FONT_FAMILY, type HeaderFooterCatalog } from "../src/l8-layout/index.ts";
import { type CanvasLocale, isCanvasLocale } from "./canvas-copy.ts";
import { CanvasTextMeasurer } from "./canvas-measurer.ts";
import { CaretImeCoordinator, FormatPainterHostController } from "./caret-ime-coordinator.ts";
import {
  bindStagePointerSession,
  FloatInteractionController,
  type SelectedFloatInfo,
} from "./float-interaction.ts";
import {
  DEFAULT_DEBUG_OVERLAY_OPTIONS,
  type DebugOverlayOptions,
  type MountedCanvasDiagnostic,
  type PageReuseStatus,
  type PipelineTraceSnapshot,
  type TimeTravelController,
} from "./harness-contracts.ts";
import {
  createDocEngineHarnessGlobal,
  HostTimeTravelSession,
  PipelineTraceRecorder,
} from "./harness-runtime.ts";
import type { TextareaLike } from "./ime-clipboard-bridge.ts";
import { computeBodySelectionScreenRects, paintPageOntoSlot } from "./page-painter.ts";
import type { SelectionAnchorHead } from "./pointer-selection-controller.ts";
import type { SurfaceZone } from "./types.ts";
import { ViewportPool } from "./viewport-pool.ts";

export type { SelectedFloatInfo };

export interface MountEditorOptions {
  readonly engine?: DocumentEngineCoordinator;
  readonly initialDoc?: DocumentNode;
  readonly initialAnnotations?: AnnotationTable;
  readonly initialHeaderFooterCatalog?: HeaderFooterCatalog;
  readonly clientId?: string;
  readonly measurer?: CanvasTextMeasurer;
  readonly fontFamily?: string;
  readonly baseFontSizePx?: number;
  readonly caretBlinkMs?: number;
  readonly onChange?: () => void;
  readonly textarea?: TextareaLike;
  readonly debugOverlays?: Partial<DebugOverlayOptions>;
  readonly canvasPoolSize?: number;
  /** Locale for strings painted onto the canvas (page reuse badges, float labels). Defaults to `"zh"`. */
  readonly locale?: CanvasLocale;
  /** When true, this instance will NOT overwrite `window.__DOC_ENGINE_HARNESS__`. */
  readonly isSecondaryPeer?: boolean;
  readonly getActiveMode?: () => "editor" | "architecture_lab";
  readonly setActiveMode?: (mode: "editor" | "architecture_lab") => void;
  readonly getCollabStatus?: () => {
    readonly mode: string;
    readonly clientId: string;
    readonly leaderId: string | null;
    readonly isLeader: boolean;
    readonly term: number;
    readonly version: number;
  };
}

export interface MountedDocumentEditor {
  getEngine(): DocumentEngineCoordinator;
  getSubflowManager(): HeaderFooterSubflowSessionManager;
  getMeasurer(): CanvasTextMeasurer;
  getActiveZone(): SurfaceZone;
  getCaretPageIndex(): number;
  getFormatPainterMode(): FormatPainterMode;
  clickFormatPainter(): FormatPainterMode;
  doubleClickFormatPainter(): FormatPainterMode;
  cancelFormatPainter(): FormatPainterMode;
  getSelectedFloat(): SelectedFloatInfo | null;
  clearSelectedFloat(): void;
  getRenderSeq(): number;
  getMountedCanvasDiagnostics(): readonly MountedCanvasDiagnostic[];
  enqueueRemoteSyncPacket(applyFn: () => void): void;
  dispatch(
    commandId: CommandId,
    params?: CommandParams,
  ): CommandExecutionOutcome | SubflowCommandOutcome;
  undo(): boolean;
  redo(): boolean;
  loadDocument(bundle: CanonicalDocBundle, syncedCollabVersion?: number): void;
  setDocumentFlags(flags: {
    readonly readOnly?: boolean;
    readonly trackRevisions?: boolean;
  }): EngineStateSnapshot;
  setSelection(candidate: SelectionCandidate): void;
  setDebugOverlays(overlays: Partial<DebugOverlayOptions>): void;
  getDebugOverlays(): DebugOverlayOptions;
  /** Switch the locale of canvas-painted strings; repaints the visible canvases in place. */
  setLocale(locale: CanvasLocale): void;
  getLocale(): CanvasLocale;
  getPipelineTrace(): readonly PipelineTraceSnapshot[];
  getTimeTravel(): TimeTravelController;
  subscribe(listener: () => void): () => void;
  scrollToPage(pageIndex: number): void;
  scrollToPosition(zone: SurfaceZone, pos: number): void;
  focus(): void;
  render(): void;
  destroy(): void;
}

/**
 * Embeddable Document Editor Runtime Host (`mountEditor`).
 * Thin coordinator assembling `ViewportPool`, `PagePainter`, `CaretImeCoordinator`,
 * `FloatInteractionController`, `HostTimeTravelSession`, and `window.__DOC_ENGINE_HARNESS__`.
 */
export function mountEditor(
  container: HTMLElement,
  options: MountEditorOptions = {},
): MountedDocumentEditor {
  const fontFamily = options.fontFamily ?? DEFAULT_EDITOR_FONT_FAMILY;

  let destroyed = false;
  let renderSeq = 0;
  let isIdle = true;
  let debugOverlays: DebugOverlayOptions = {
    ...DEFAULT_DEBUG_OVERLAY_OPTIONS,
    ...options.debugOverlays,
  };
  let canvasLocale: CanvasLocale = isCanvasLocale(options.locale) ? options.locale : "zh";
  const subscribers = new Set<() => void>();

  const notifySubscribers = (): void => {
    for (const listener of subscribers) listener();
  };
  const notifyAll = (): void => {
    notifySubscribers();
    options.onChange?.();
  };

  const ownsMeasurer = !options.measurer;
  const measurer =
    options.measurer ??
    new CanvasTextMeasurer({
      onFontReady: () => {
        if (destroyed) return;
        engine.setTextMeasurer(measurer);
        subflowManager.setTextMeasurer(measurer);
        render();
      },
    });

  const engine =
    options.engine ??
    new DocumentEngineCoordinator(
      options.initialDoc,
      options.initialAnnotations,
      options.clientId ?? "host_client",
      measurer,
    );
  const subflowManager = new HeaderFooterSubflowSessionManager(
    engine.getState().doc,
    options.initialHeaderFooterCatalog,
    engine.getFocusOwner(),
    measurer,
  );
  if (options.engine && engine.getTextMeasurer().measurerId !== measurer.measurerId) {
    engine.setTextMeasurer(measurer);
  }

  const getActiveZone = (): SurfaceZone => subflowManager.getActiveSession()?.kind ?? "body";
  const getActiveDoc = (): DocumentNode =>
    subflowManager.getActiveSession()?.state.doc ?? engine.getState().doc;

  const getZoneSelection = (zone: SurfaceZone): SelectionAnchorHead => {
    const sel =
      zone !== "body" && subflowManager.getActiveSession()
        ? subflowManager.getActiveSession()!.state.selection
        : engine.getState().selection;
    return { anchor: sel.anchor, head: sel.head, affinity: sel.affinity };
  };

  const traceRecorder = new PipelineTraceRecorder(engine.getLayout());
  traceRecorder.record("load", getActiveZone(), engine.getLayout(), {
    admitted: true,
    prevLayout: null,
  });

  const timeTravelSession = new HostTimeTravelSession({
    engine,
    subflowManager,
    onScrubbed: (commandId) => {
      traceRecorder.record("time_travel", getActiveZone(), engine.getLayout(), {
        commandId,
        admitted: true,
      });
      render();
      notifyAll();
    },
    onNotify: notifySubscribers,
  });

  const unsubscribeEngineTx = engine.subscribeTransactions((event: EngineTransactionEvent) => {
    timeTravelSession.recordEngineTransaction(event, traceRecorder.getNextTxSeq());
  });

  const viewportPool = new ViewportPool(container, options.canvasPoolSize, () => {
    if (!destroyed) renderVisiblePoolOnly();
  });
  const floatController = new FloatInteractionController();
  const formatPainter = new FormatPainterHostController();

  const ensureCaretVisibleInViewport = (): void => {
    if (destroyed) return;
    const zone = getActiveZone();
    const pt = caretIme.getCaretVisualPoint(zone, getZoneSelection(zone).head);
    if (pt) viewportPool.ensureYVisible(pt.y);
  };

  const setZoneSelection = (
    zone: SurfaceZone,
    anchor: number,
    head: number,
    affinity: "backward" | "forward",
  ): void => {
    if (zone !== "body" && subflowManager.getActiveSession()) {
      subflowManager.setSubflowSelection({ kind: "text", anchor, head, affinity });
    } else {
      engine.setSelection({ kind: "text", anchor, head, affinity });
    }
    caretIme.resetCaretBlink();
    render();
    notifyAll();
  };

  const dispatchActive = (
    commandId: CommandId,
    params?: CommandParams,
  ): CommandExecutionOutcome | SubflowCommandOutcome => {
    if (timeTravelSession.isScrubbing()) {
      traceRecorder.record("local", getActiveZone(), engine.getLayout(), {
        commandId,
        admitted: false,
        denialCode: "READ_ONLY_TIME_TRAVEL",
      });
      notifySubscribers();
      return {
        status: "denied",
        denialCode: "READ_ONLY_DOCUMENT",
        messageZh: "时间旅行只读回放模式下禁止编辑",
      };
    }
    pointerSession.pointerController.resetGoalColumnX();
    formatPainter.notifyExternalCommand();

    const prevLayout = engine.getLayout();
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const res = subflowManager.getActiveSession()
      ? subflowManager.dispatchSubflowCommand(commandId, params)
      : engine.dispatchCommand(commandId, params);
    const durationMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
    traceRecorder.setLastDurationMs(durationMs);

    if (!subflowManager.getActiveSession()) {
      subflowManager.setHostDocument(engine.getState().doc);
    }
    const admitted = res.status === "executed";
    const stepSummaries =
      "transaction" in res && res.transaction
        ? summarizeStepsForTrace(res.transaction.steps)
        : undefined;
    const denialCode =
      !admitted && "denialCode" in res && typeof res.denialCode === "string"
        ? res.denialCode
        : undefined;
    traceRecorder.record("local", getActiveZone(), engine.getLayout(), {
      commandId,
      admitted,
      ...(denialCode !== undefined ? { denialCode } : {}),
      ...(stepSummaries ? { stepSummaries } : {}),
      prevLayout,
      layoutDurationMs: durationMs,
    });
    caretIme.resetCaretBlink();
    render();
    ensureCaretVisibleInViewport();
    notifyAll();
    return res;
  };

  const performHistoryOp = (kind: "undo" | "redo"): boolean => {
    if (timeTravelSession.isScrubbing()) return false;
    pointerSession.pointerController.resetGoalColumnX();
    formatPainter.notifyExternalCommand();
    const prevLayout = engine.getLayout();
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    let ok = false;
    if (subflowManager.getActiveSession()) {
      ok = kind === "undo" ? subflowManager.undoSubflow() : subflowManager.redoSubflow();
    } else {
      ok = kind === "undo" ? engine.undo() : engine.redo();
      subflowManager.setHostDocument(engine.getState().doc);
    }
    const durationMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
    traceRecorder.setLastDurationMs(durationMs);
    if (ok) {
      traceRecorder.record(kind, getActiveZone(), engine.getLayout(), {
        commandId: kind,
        admitted: true,
        prevLayout,
        layoutDurationMs: durationMs,
      });
    }
    caretIme.resetCaretBlink();
    render();
    ensureCaretVisibleInViewport();
    notifyAll();
    return ok;
  };

  const pointerSession = bindStagePointerSession({
    viewportPool,
    floatController,
    engine,
    subflowManager,
    measurer,
    getActiveZone,
    getZoneSelection,
    setZoneSelection,
    getCaretVisualPoint: (zone, pos) => caretIme.getCaretVisualPoint(zone, pos),
    isTimeTravelScrubbing: () => timeTravelSession.isScrubbing(),
    focusInput: () => caretIme.focus(),
    onZoneSwitched: () => {
      caretIme.resetCaretBlink();
      render();
      notifyAll();
    },
    onFloatCommitted: (prevLayout, stepSummaries, durationMs) => {
      traceRecorder.setLastDurationMs(durationMs);
      traceRecorder.record("local", getActiveZone(), engine.getLayout(), {
        commandId: "move_floating_box",
        admitted: true,
        stepSummaries,
        prevLayout,
        layoutDurationMs: durationMs,
      });
      render();
      notifyAll();
    },
    onTextDragLanded: () => {
      const zone = getActiveZone();
      if (
        formatPainter.applyOnLanding(
          zone,
          getZoneSelection(zone),
          timeTravelSession.isScrubbing(),
          engine,
          subflowManager,
        )
      ) {
        render();
        notifyAll();
      }
    },
    onRenderVisible: () => renderVisiblePoolOnly(),
    onNotify: notifySubscribers,
  });

  const caretIme = new CaretImeCoordinator({
    stage: viewportPool.stage,
    ...(options.textarea ? { textarea: options.textarea } : {}),
    ...(options.caretBlinkMs !== undefined ? { caretBlinkMs: options.caretBlinkMs } : {}),
    engine,
    subflowManager,
    measurer,
    getActiveZone,
    getActiveDoc,
    getZoneSelection,
    setZoneSelection,
    isTimeTravelScrubbing: () => timeTravelSession.isScrubbing(),
    dispatchCommand: dispatchActive,
    undo: () => performHistoryOp("undo"),
    redo: () => performHistoryOp("redo"),
    resetGoalColumnX: () => pointerSession.pointerController.resetGoalColumnX(),
    moveVertical: (dir, shiftKey) => pointerSession.pointerController.moveVertical(dir, shiftKey),
    onEscapeKey: () => {
      if (floatController.clearSelection()) {
        renderVisiblePoolOnly();
        notifySubscribers();
        return;
      }
      if (formatPainter.getMode() !== "inactive") {
        formatPainter.cancel();
        renderVisiblePoolOnly();
        notifyAll();
        return;
      }
      if (subflowManager.getActiveSession()) {
        pointerSession.pointerController.resetGoalColumnX();
        subflowManager.closeSubflowSession("escape_key");
        caretIme.resetCaretBlink();
        render();
        notifyAll();
      }
    },
    onBlinkToggle: () => renderVisiblePoolOnly(),
    onRenderVisible: () => renderVisiblePoolOnly(),
    onAfterCommit: (commandId) => {
      traceRecorder.record("local", getActiveZone(), engine.getLayout(), {
        commandId,
        admitted: true,
      });
      render();
      ensureCaretVisibleInViewport();
      notifyAll();
    },
    ensureCaretVisible: ensureCaretVisibleInViewport,
  });

  const renderVisiblePoolOnly = (): void => {
    if (destroyed) return;
    isIdle = false;
    try {
      const state = engine.getState();
      const layout = engine.getLayout();
      const stack = engine.getPlacements();
      const screenSelectionRects =
        subflowManager.getActiveSession() === null
          ? computeBodySelectionScreenRects(state, layout, stack, measurer)
          : [];
      const pageTraceMap = new Map<number, PageReuseStatus>();
      for (const pt of traceRecorder.getLatest()?.pageTraces ?? []) {
        pageTraceMap.set(pt.pageIndex, pt.status);
      }
      const paintCtx = {
        state,
        ime: engine.getImeState(),
        layout,
        stack,
        subflowManager,
        measurer,
        fontFamily,
        caretVisible: caretIme.isCaretVisible(),
        debugOverlays,
        locale: canvasLocale,
        screenSelectionRects,
        pageTraceMap,
        selectedFloat: floatController.getSelectedRef(),
        dragPreview: floatController.getDragPreview(),
      };
      viewportPool.assignVisibleSlots(stack, (slot, pageIndex) =>
        paintPageOntoSlot(slot, pageIndex, paintCtx),
      );
      caretIme.syncImeTextareaPosition();
      renderSeq += 1;
    } finally {
      isIdle = true;
    }
  };

  const render = (): void => {
    if (destroyed) return;
    viewportPool.syncPageFrameDom(engine.getPlacements());
    renderVisiblePoolOnly();
  };

  const getMountedCanvasDiagnostics = (): readonly MountedCanvasDiagnostic[] =>
    viewportPool.getMountedCanvasDiagnostics(engine.getLayout(), engine.getPlacements());

  const harnessGlobal = createDocEngineHarnessGlobal({
    engine,
    subflowManager,
    viewportPool,
    caretIme,
    timeTravel: timeTravelSession.controller,
    traceHistory: traceRecorder.getHistory(),
    getIsIdle: () => isIdle,
    getRenderSeq: () => renderSeq,
    getActiveZone,
    getZoneSelection,
    getDebugOverlays: () => debugOverlays,
    getMountedCanvasDiagnostics,
    ...(options.getActiveMode ? { getActiveMode: options.getActiveMode } : {}),
    ...(options.setActiveMode ? { setActiveMode: options.setActiveMode } : {}),
    ...(options.getCollabStatus ? { getCollabStatus: options.getCollabStatus } : {}),
  });

  if (typeof window !== "undefined" && options.isSecondaryPeer !== true) {
    window.__DOC_ENGINE_HARNESS__ = harnessGlobal;
  }

  const triggerFormatPainter = (
    event: "toolbar_single_click" | "toolbar_double_click",
  ): FormatPainterMode => {
    const isReadOnly = Boolean(
      engine.getState().doc.attrs.readOnly || getActiveDoc().attrs.readOnly,
    );
    const prev = formatPainter.getMode();
    const sel = getZoneSelection(getActiveZone());
    const samplePos = sel.anchor !== sel.head ? Math.min(sel.anchor, sel.head) : sel.head;
    const next = formatPainter.trigger(event, isReadOnly, getActiveDoc(), samplePos);
    if (!isReadOnly || next !== prev) {
      renderVisiblePoolOnly();
      notifyAll();
    }
    return next;
  };

  caretIme.resetCaretBlink();
  render();

  return {
    getEngine: () => engine,
    getSubflowManager: () => subflowManager,
    getMeasurer: () => measurer,
    getActiveZone,
    getCaretPageIndex: () => engine.getCaretPageIndex(),
    getFormatPainterMode: () => formatPainter.getMode(),
    clickFormatPainter: () => triggerFormatPainter("toolbar_single_click"),
    doubleClickFormatPainter: () => triggerFormatPainter("toolbar_double_click"),
    cancelFormatPainter: () => {
      const next = formatPainter.cancel();
      renderVisiblePoolOnly();
      notifyAll();
      return next;
    },
    getSelectedFloat: () => floatController.getSelectedInfo(engine.getLayout()),
    clearSelectedFloat: () => {
      if (!floatController.clearSelection()) return;
      renderVisiblePoolOnly();
      notifySubscribers();
    },
    getRenderSeq: () => renderSeq,
    getMountedCanvasDiagnostics,
    enqueueRemoteSyncPacket: (applyFn) => {
      timeTravelSession.enqueueRemotePacket(applyFn, () => {
        render();
        notifySubscribers();
      });
    },
    dispatch: dispatchActive,
    undo: () => performHistoryOp("undo"),
    redo: () => performHistoryOp("redo"),
    loadDocument: (bundle: CanonicalDocBundle, syncedCollabVersion = 0) => {
      pointerSession.pointerController.resetGoalColumnX();
      floatController.reset();
      formatPainter.notifyExternalCommand();
      engine.loadDocumentState(bundle.doc, bundle.annotations, syncedCollabVersion);
      subflowManager.loadHostState(bundle.doc, bundle.subflows);
      timeTravelSession.resetForLoadedDocument(traceRecorder.getNextTxSeq());
      traceRecorder.record("load", getActiveZone(), engine.getLayout(), {
        admitted: true,
        prevLayout: null,
      });
      caretIme.resetCaretBlink();
      render();
      notifyAll();
    },
    setDocumentFlags: (flags) => {
      const nextState = engine.setDocumentFlags(flags);
      if (flags.readOnly === true) {
        if (formatPainter.getMode() !== "inactive") formatPainter.cancel();
        floatController.cancelDrag();
      }
      const hostDoc = timeTravelSession.applyGovernanceFlags(
        flags,
        nextState.doc,
        nextState.revision,
      );
      subflowManager.setHostDocument(hostDoc);
      render();
      notifyAll();
      return nextState;
    },
    setSelection: (candidate: SelectionCandidate) => {
      pointerSession.pointerController.resetGoalColumnX();
      if (subflowManager.getActiveSession()) subflowManager.setSubflowSelection(candidate);
      else engine.setSelection(candidate);
      caretIme.resetCaretBlink();
      render();
      notifyAll();
    },
    setDebugOverlays: (overlays) => {
      debugOverlays = { ...debugOverlays, ...overlays };
      renderVisiblePoolOnly();
      notifySubscribers();
    },
    getDebugOverlays: () => debugOverlays,
    setLocale: (locale) => {
      const next: CanvasLocale = isCanvasLocale(locale) ? locale : "zh";
      if (next === canvasLocale) return;
      canvasLocale = next;
      render();
    },
    getLocale: () => canvasLocale,
    getPipelineTrace: () => traceRecorder.getHistory(),
    getTimeTravel: () => timeTravelSession.controller,
    subscribe: (listener) => {
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    },
    scrollToPage: (pageIndex) => {
      if (viewportPool.scrollToPage(engine.getPlacements(), pageIndex)) renderVisiblePoolOnly();
    },
    scrollToPosition: (zone, pos) => {
      const pt = caretIme.getCaretVisualPoint(zone, pos);
      if (pt) viewportPool.ensureYVisible(pt.y);
      renderVisiblePoolOnly();
    },
    focus: () => caretIme.focus(),
    render,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      unsubscribeEngineTx();
      subscribers.clear();
      pointerSession.destroy();
      caretIme.destroy();
      viewportPool.destroy();
      if (ownsMeasurer) measurer.dispose();
      if (
        typeof window !== "undefined" &&
        options.isSecondaryPeer !== true &&
        window.__DOC_ENGINE_HARNESS__ === harnessGlobal
      ) {
        delete window.__DOC_ENGINE_HARNESS__;
      }
    },
  };
}
