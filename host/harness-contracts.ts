/**
 * Frozen cross-track contracts shared across Tracks 5A (host/ + src/adapters/),
 * 5B (workbench/ + index.html), and 5C (e2e/ + docs/ + README.md).
 * Strictly typed with zero `any`.
 */

import type { SurfaceZone } from "./types.ts";

export interface DebugOverlayOptions {
  readonly showPageReuseBadges: boolean;
  readonly showLineBoxes: boolean;
  readonly showFloatObstacles: boolean;
  readonly showDynamicAtoms: boolean;
  readonly showSubflowRegions: boolean;
}

export const DEFAULT_DEBUG_OVERLAY_OPTIONS: DebugOverlayOptions = {
  showPageReuseBadges: false,
  showLineBoxes: false,
  showFloatObstacles: false,
  showDynamicAtoms: false,
  showSubflowRegions: false,
};

export type PageReuseStatus =
  "untouched_prefix" | "reflowed" | "early_exit_boundary" | "reused_suffix";

export interface PageTraceEntry {
  readonly pageIndex: number;
  readonly status: PageReuseStatus;
  readonly lineCount: number;
  readonly floatCount: number;
  readonly tokenRange: { readonly start: number; readonly end: number };
  readonly earlyExitMatched?: boolean;
}

export interface SealStageSummary {
  readonly stage: string;
  readonly passed: boolean;
  readonly repairsApplied: number;
  readonly notes?: string;
}

export interface WaistStepSummary {
  readonly stepKind: string;
  readonly from: number;
  readonly to: number;
  readonly sliceSize?: number;
  readonly mapRanges?: number;
  readonly description: string;
}

export interface PipelineTraceSnapshot {
  readonly txSeq: number;
  readonly timestampMs: number;
  readonly origin: "local" | "remote" | "undo" | "redo" | "load" | "time_travel";
  readonly commandId?: string;
  readonly activeZone: SurfaceZone;
  readonly admitted: boolean;
  readonly denialCode?: string;
  readonly sealStages: readonly SealStageSummary[];
  readonly steps: readonly WaistStepSummary[];
  readonly pageTraces: readonly PageTraceEntry[];
  readonly layoutDurationMs?: number;
  readonly reusedPagesCount: number;
  readonly reflowedPagesCount: number;
}

export interface TimeTravelFrameInfo {
  readonly index: number;
  readonly txSeq: number;
  readonly label: string;
  readonly origin: "initial" | "local" | "remote" | "undo" | "redo" | "load";
  readonly stepCount: number;
  readonly timestampMs: number;
}

export interface TimeTravelController {
  getFrames(): readonly TimeTravelFrameInfo[];
  getCurrentFrameIndex(): number;
  isScrubbingReadOnly(): boolean;
  getBufferedRemotePacketCount(): number;
  scrubTo(index: number): void;
  stepPrev(): void;
  stepNext(): void;
  returnToLive(): void;
}

export interface InFlightPacketInfo {
  readonly packetId: string;
  readonly fromPeer: "A" | "B";
  readonly toPeer: "A" | "B";
  readonly baseVersion: number;
  readonly stepCount: number;
  readonly summary: string;
  readonly enqueuedAtMs: number;
}

export interface RebaseDeliveryRecord {
  readonly recordSeq: number;
  readonly packetId: string;
  readonly targetPeer: "A" | "B";
  readonly originalVersion: number;
  readonly appliedVersion: number;
  readonly rebasedOverSteps: number;
  readonly summary: string;
  readonly deliveredAtMs: number;
}

export type OtConflictPresetId = "concurrent_format_and_insert" | "concurrent_edit_selective_undo";

export interface InterceptableSyncSnapshot {
  readonly inFlight: readonly InFlightPacketInfo[];
  readonly history: readonly RebaseDeliveryRecord[];
  readonly peerAVersion: number;
  readonly peerBVersion: number;
  readonly authorityVersion: number;
  readonly converged: boolean;
}

export interface InterceptableSyncCluster {
  getSnapshot(): InterceptableSyncSnapshot;
  subscribe(listener: () => void): () => void;
  deliverPacket(packetId: string): boolean;
  deliverOutOfOrder(): boolean;
  flushAll(): number;
  reset(): void;
  dispose(): void;
}

/**
 * Round 1 stub factory exported from host/index.ts so Track 5B can code against
 * the final contract signature before Round 2 Track 5A wires the real OT flight queue.
 */
export function createInterceptableSyncCluster(): InterceptableSyncCluster {
  const listeners = new Set<() => void>();
  const emptySnapshot: InterceptableSyncSnapshot = {
    inFlight: [],
    history: [],
    peerAVersion: 0,
    peerBVersion: 0,
    authorityVersion: 0,
    converged: true,
  };
  return {
    getSnapshot: () => emptySnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    deliverPacket: () => false,
    deliverOutOfOrder: () => false,
    flushAll: () => 0,
    reset: () => {
      for (const listener of listeners) listener();
    },
    dispose: () => {
      listeners.clear();
    },
  };
}

export interface MountedCanvasDiagnostic {
  readonly slotIndex: number;
  readonly pageIndex: number | null;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly dpr: number;
  readonly visible: boolean;
  readonly lineBoxInkRatio?: number;
  readonly lineBoxInkSamples?: number;
  readonly marginBgRatio?: number;
}

export interface CaretScreenRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly zone: SurfaceZone;
  readonly pos: number;
}

export interface TimeTravelDiagnostic {
  readonly frameCount: number;
  readonly currentFrameIndex: number;
  readonly isScrubbingReadOnly: boolean;
  readonly bufferedRemotePacketCount: number;
}

export interface TableCellCaretProbe {
  readonly pageIndex: number;
  readonly pos: number;
  readonly rect: CaretScreenRect;
}

export interface VisiblePageLayoutDump {
  readonly pageIndex: number;
  readonly status: PageReuseStatus;
  readonly lineCount: number;
  readonly floatIds: readonly string[];
  readonly headerPresent: boolean;
  readonly footerPresent: boolean;
  readonly screenRect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
}

export interface DocEngineHarnessGlobal {
  isIdle(): boolean;
  getRenderSeq(): number;
  getActiveMode(): "editor" | "architecture_lab";
  setActiveMode?(mode: "editor" | "architecture_lab"): void;
  getActiveZone(): string;
  getSelectionSummary(): {
    readonly kind: string;
    readonly anchor: number;
    readonly head: number;
    readonly zone: string;
  };
  getDocumentText(zone?: string): string;
  getPageCount(): number;
  getCaretScreenRect(zone: string, pos: number): CaretScreenRect | null;
  getHeaderFooterBandScreenRect(
    pageIndex: number,
    slot: "header" | "footer",
  ): {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  } | null;
  getFloatObstacleScreenRect(
    pageIndex: number,
    floatId?: string,
  ): {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
    readonly floatId: string;
  } | null;
  getMountedCanvasDiagnostics(): readonly MountedCanvasDiagnostic[];
  getDebugOverlays?(): DebugOverlayOptions;
  getTimeTravelInfo?(): TimeTravelDiagnostic;
  getTableCellCaretProbe?(): TableCellCaretProbe | null;
  getVisibleLayoutSlice(): readonly VisiblePageLayoutDump[];
  getRecentTransactions(): readonly PipelineTraceSnapshot[];
  getCollabStatus(): {
    readonly mode: string;
    readonly clientId: string;
    readonly leaderId: string | null;
    readonly isLeader: boolean;
    readonly term: number;
    readonly version: number;
  };
}

declare global {
  interface Window {
    __DOC_ENGINE_HARNESS__?: DocEngineHarnessGlobal;
  }
}
