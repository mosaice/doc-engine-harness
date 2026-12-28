import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type MountedDocumentEditor, mountEditor, TEST_IDS } from "../../host/index.ts";
import { DualCanvasOtLabBridge } from "../ot-lab-bridge.ts";
import { preventBlur } from "./prevent-blur.ts";

const NOMINAL_PAGE_WIDTH_PX = 644;

function useFitScale(ref: React.RefObject<HTMLDivElement | null>): number {
  const [scale, setScale] = useState(1);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;

    const update = (): void => {
      const avail = el.clientWidth - 16;
      if (avail > 0) {
        setScale(Math.min(1, Math.max(0.45, avail / NOMINAL_PAGE_WIDTH_PX)));
      }
    };
    update();

    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  return scale;
}

export function DualCanvasOtLab() {
  const bridgeRef = useRef<DualCanvasOtLabBridge | null>(null);
  if (bridgeRef.current === null) {
    bridgeRef.current = new DualCanvasOtLabBridge();
  }
  const bridge = bridgeRef.current;

  const paneARef = useRef<HTMLDivElement | null>(null);
  const paneBRef = useRef<HTMLDivElement | null>(null);
  const mountARef = useRef<HTMLDivElement | null>(null);
  const mountBRef = useRef<HTMLDivElement | null>(null);

  const scaleA = useFitScale(paneARef);
  const scaleB = useFitScale(paneBRef);

  const snapshot = useSyncExternalStore(bridge.subscribe, bridge.getSnapshot);

  useEffect(() => {
    const elA = mountARef.current;
    const elB = mountBRef.current;
    if (!elA || !elB) return;

    let peerA: MountedDocumentEditor | null = null;
    let peerB: MountedDocumentEditor | null = null;

    peerA = mountEditor(elA, { clientId: "peer_A" });
    peerB = mountEditor(elB, { clientId: "peer_B" });
    bridge.attachEditors(peerA, peerB);
    bridge.loadConflictPreset("concurrent_format_and_insert");

    return () => {
      bridge.detachEditors();
      peerA?.destroy();
      peerB?.destroy();
    };
  }, [bridge]);

  return (
    <section
      data-testid={TEST_IDS.otLabContainer}
      className="flex min-h-0 flex-1 flex-col bg-slate-100"
    >
      {/* Top Preset & Convergence Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold tracking-wide text-slate-700 uppercase">
            OT Conflict Presets:
          </span>
          <button
            type="button"
            data-testid={TEST_IDS.otLabPreset1}
            onMouseDown={preventBlur}
            onClick={() => bridge.loadConflictPreset("concurrent_format_and_insert")}
            className="rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
          >
            Preset 1: Concurrent Format + Text Insert
          </button>
          <button
            type="button"
            data-testid={TEST_IDS.otLabPreset2}
            onMouseDown={preventBlur}
            onClick={() => bridge.loadConflictPreset("concurrent_edit_selective_undo")}
            className="rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
          >
            Preset 2: Concurrent Edits + Selective Undo Peer A
          </button>
        </div>

        <div
          data-testid={TEST_IDS.otLabConvergenceBadge}
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-xs font-bold ${
            snapshot.converged
              ? "border-emerald-300 bg-emerald-50 text-emerald-800"
              : "border-amber-300 bg-amber-50 text-amber-800"
          }`}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              snapshot.converged ? "bg-emerald-500" : "bg-amber-500"
            }`}
          />
          {snapshot.converged
            ? `CONVERGED: DocA === DocB (v${snapshot.authorityVersion})`
            : `DIVERGED / IN-FLIGHT (${snapshot.inFlight.length} packets queued)`}
        </div>
      </div>

      {/* 3-Column Dual-Canvas + Center Flight Queue Layout */}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_310px_minmax(0,1fr)] gap-3 p-3">
        {/* Peer A Canvas Pane */}
        <div className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-2xs">
          <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-1.5">
            <span className="text-xs font-bold text-slate-800">Peer A (Client A)</span>
            <span className="font-mono text-[11px] text-slate-500">v{snapshot.peerAVersion}</span>
          </div>
          <div ref={paneARef} className="doc-scroll flex-1 overflow-auto bg-slate-200/60 p-2">
            <div
              style={{
                width: `${NOMINAL_PAGE_WIDTH_PX}px`,
                transform: `scale(${scaleA})`,
                transformOrigin: "top left",
              }}
            >
              <div ref={mountARef} data-testid={TEST_IDS.otLabPeerAMount} />
            </div>
          </div>
        </div>

        {/* Center Flight Queue & Interceptor Column */}
        <div className="flex min-h-0 flex-col gap-3 overflow-hidden rounded-lg border border-slate-200 bg-white p-3 shadow-2xs">
          <div>
            <h3 className="mb-1.5 text-xs font-bold tracking-wide text-slate-800 uppercase">
              L7 Flight-Queue Interceptor
            </h3>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid={TEST_IDS.otLabDeliverOutOfOrder}
                disabled={snapshot.inFlight.length === 0}
                onMouseDown={preventBlur}
                onClick={() => bridge.deliverOutOfOrder()}
                className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-40 cursor-pointer"
              >
                Deliver Out-of-Order
              </button>
              <button
                type="button"
                data-testid={TEST_IDS.otLabFlushAll}
                disabled={snapshot.inFlight.length === 0}
                onMouseDown={preventBlur}
                onClick={() => bridge.flushAll()}
                className="rounded bg-indigo-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-40 cursor-pointer"
              >
                Flush All
              </button>
              <button
                type="button"
                data-testid={TEST_IDS.otLabUndoPeerA}
                onMouseDown={preventBlur}
                onClick={() => bridge.undoPeer("A")}
                className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                Undo Peer A Only
              </button>
              <button
                type="button"
                data-testid={TEST_IDS.otLabUndoPeerB}
                onMouseDown={preventBlur}
                onClick={() => bridge.undoPeer("B")}
                className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                Undo Peer B Only
              </button>
            </div>
          </div>

          {/* Queued In-Flight Packets */}
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="mb-1 flex items-center justify-between text-[10px] font-bold tracking-wide text-slate-500 uppercase">
              <span>In-Flight Packets</span>
              <span className="font-mono">{snapshot.inFlight.length}</span>
            </div>
            <div
              data-testid={TEST_IDS.otLabFlightQueue}
              className="doc-scroll flex-1 space-y-1.5 overflow-y-auto rounded bg-slate-50 p-2"
            >
              {snapshot.inFlight.length === 0 ? (
                <p className="py-4 text-center text-[11px] text-slate-400">
                  Queue empty — type in Peer A or Peer B, or load a preset.
                </p>
              ) : (
                snapshot.inFlight.map((pkt) => (
                  <div
                    key={pkt.packetId}
                    className="rounded border border-slate-200 bg-white p-2 text-[11px] shadow-2xs"
                  >
                    <div className="mb-1 flex items-center justify-between">
                      <span className="font-mono font-bold text-indigo-700">
                        {pkt.fromPeer} → Server (v{pkt.baseVersion})
                      </span>
                      <button
                        type="button"
                        onMouseDown={preventBlur}
                        onClick={() => bridge.deliverPacket(pkt.packetId)}
                        className="rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                      >
                        Deliver
                      </button>
                    </div>
                    <div
                      className="truncate font-mono text-[10px] text-slate-600"
                      title={pkt.summary}
                    >
                      {pkt.summary}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Rebase Transformation Log */}
          <div className="flex h-36 flex-col">
            <div className="mb-1 text-[10px] font-bold tracking-wide text-slate-500 uppercase">
              Rebase Transformation Log
            </div>
            <div
              data-testid={TEST_IDS.otLabRebaseDiffList}
              className="doc-scroll flex-1 space-y-1 overflow-y-auto rounded bg-slate-900 p-2 font-mono text-[10px] text-slate-200"
            >
              {snapshot.history.length === 0 ? (
                <p className="text-slate-400">No packets delivered yet.</p>
              ) : (
                snapshot.history.map((rec) => (
                  <div
                    key={rec.recordSeq}
                    className={`rounded px-1.5 py-1 ${
                      rec.rebasedOverSteps > 0
                        ? "bg-amber-500/20 text-amber-200"
                        : "bg-slate-800 text-slate-200"
                    }`}
                  >
                    #{rec.recordSeq} {rec.summary}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Peer B Canvas Pane */}
        <div className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-2xs">
          <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-1.5">
            <span className="text-xs font-bold text-slate-800">Peer B (Client B)</span>
            <span className="font-mono text-[11px] text-slate-500">v{snapshot.peerBVersion}</span>
          </div>
          <div ref={paneBRef} className="doc-scroll flex-1 overflow-auto bg-slate-200/60 p-2">
            <div
              style={{
                width: `${NOMINAL_PAGE_WIDTH_PX}px`,
                transform: `scale(${scaleB})`,
                transformOrigin: "top left",
              }}
            >
              <div ref={mountBRef} data-testid={TEST_IDS.otLabPeerBMount} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
