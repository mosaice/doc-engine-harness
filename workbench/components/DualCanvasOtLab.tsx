import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type MountedDocumentEditor, mountEditor, TEST_IDS } from "../../host/index.ts";
import { formatCopy, type Locale, UI_COPY } from "../i18n.ts";
import { DualCanvasOtLabBridge } from "../ot-lab-bridge.ts";
import { friendlyPacketSummary } from "../step-copy.ts";
import { tipAttrs } from "./a11y.ts";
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

export interface DualCanvasOtLabProps {
  readonly locale: Locale;
}

export function DualCanvasOtLab(props: DualCanvasOtLabProps) {
  const copy = UI_COPY[props.locale].otLab;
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
  const localeRef = useRef(props.locale);
  localeRef.current = props.locale;
  const peersRef = useRef<{
    peerA: MountedDocumentEditor | null;
    peerB: MountedDocumentEditor | null;
  }>({ peerA: null, peerB: null });

  useEffect(() => {
    const elA = mountARef.current;
    const elB = mountBRef.current;
    if (!elA || !elB) return;

    const peerA = mountEditor(elA, {
      clientId: "peer_A",
      locale: localeRef.current,
      isSecondaryPeer: true,
    });
    const peerB = mountEditor(elB, {
      clientId: "peer_B",
      locale: localeRef.current,
      isSecondaryPeer: true,
    });
    peersRef.current = { peerA, peerB };
    bridge.attachEditors(peerA, peerB);
    bridge.loadConflictPreset("concurrent_format_and_insert");

    return () => {
      bridge.detachEditors();
      peerA.destroy();
      peerB.destroy();
      peersRef.current = { peerA: null, peerB: null };
    };
  }, [bridge]);

  // Canvas-painted labels (float tags) follow the active interface language.
  useEffect(() => {
    peersRef.current.peerA?.setLocale(props.locale);
    peersRef.current.peerB?.setLocale(props.locale);
  }, [props.locale]);

  const queueEmpty = snapshot.inFlight.length === 0;

  return (
    <section
      data-testid={TEST_IDS.otLabContainer}
      className="flex min-h-0 flex-1 flex-col bg-slate-100"
    >
      {/* Top Preset & Convergence Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold text-slate-700">{copy.presetsLabel}</span>
          <button
            type="button"
            data-testid={TEST_IDS.otLabPreset1}
            {...tipAttrs(copy.preset1Tip, copy.preset1Label)}
            onMouseDown={preventBlur}
            onClick={() => bridge.loadConflictPreset("concurrent_format_and_insert")}
            className="cursor-pointer rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
          >
            {copy.preset1Label}
          </button>
          <button
            type="button"
            data-testid={TEST_IDS.otLabPreset2}
            {...tipAttrs(copy.preset2Tip, copy.preset2Label)}
            onMouseDown={preventBlur}
            onClick={() => bridge.loadConflictPreset("concurrent_edit_selective_undo")}
            className="cursor-pointer rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
          >
            {copy.preset2Label}
          </button>
        </div>

        <div
          data-testid={TEST_IDS.otLabConvergenceBadge}
          {...tipAttrs(copy.convergenceTip)}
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
            ? formatCopy(copy.convergedLabel, { n: snapshot.authorityVersion })
            : formatCopy(copy.divergedLabel, { n: snapshot.inFlight.length })}
        </div>
      </div>

      {/* 3-Column Dual-Canvas + Center Flight Queue Layout */}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_330px_minmax(0,1fr)] gap-3 p-3">
        {/* Peer A Canvas Pane */}
        <div className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-2xs">
          <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-1.5">
            <span {...tipAttrs(copy.peerATip)} className="text-xs font-bold text-slate-800">
              {copy.peerALabel}
            </span>
            <span
              {...tipAttrs(copy.versionTip)}
              className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-500"
            >
              v{snapshot.peerAVersion}
            </span>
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
            <h3 className="mb-1.5 text-xs font-bold text-slate-800">{copy.queueTitle}</h3>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid={TEST_IDS.otLabDeliverOutOfOrder}
                aria-disabled={queueEmpty}
                {...tipAttrs(copy.deliverOutOfOrderTip, copy.deliverOutOfOrderLabel)}
                onMouseDown={preventBlur}
                onClick={() => {
                  if (queueEmpty) return;
                  bridge.deliverOutOfOrder();
                }}
                className={`rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 ${
                  queueEmpty ? "cursor-not-allowed opacity-40" : "cursor-pointer"
                }`}
              >
                {copy.deliverOutOfOrderLabel}
              </button>
              <button
                type="button"
                data-testid={TEST_IDS.otLabFlushAll}
                aria-disabled={queueEmpty}
                {...tipAttrs(copy.flushAllTip, copy.flushAllLabel)}
                onMouseDown={preventBlur}
                onClick={() => {
                  if (queueEmpty) return;
                  bridge.flushAll();
                }}
                className={`rounded bg-indigo-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700 ${
                  queueEmpty ? "cursor-not-allowed opacity-40" : "cursor-pointer"
                }`}
              >
                {copy.flushAllLabel}
              </button>
              <button
                type="button"
                data-testid={TEST_IDS.otLabUndoPeerA}
                {...tipAttrs(copy.undoPeerATip, copy.undoPeerALabel)}
                onMouseDown={preventBlur}
                onClick={() => bridge.undoPeer("A")}
                className="cursor-pointer rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
              >
                {copy.undoPeerALabel}
              </button>
              <button
                type="button"
                data-testid={TEST_IDS.otLabUndoPeerB}
                {...tipAttrs(copy.undoPeerBTip, copy.undoPeerBLabel)}
                onMouseDown={preventBlur}
                onClick={() => bridge.undoPeer("B")}
                className="cursor-pointer rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
              >
                {copy.undoPeerBLabel}
              </button>
            </div>
          </div>

          {/* Queued In-Flight Packets */}
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="mb-1 flex items-center justify-between text-[10px] font-bold tracking-wide text-slate-500">
              <span>{copy.inFlightTitle}</span>
              <span className="font-mono">{snapshot.inFlight.length}</span>
            </div>
            <div
              data-testid={TEST_IDS.otLabFlightQueue}
              className="doc-scroll flex-1 space-y-1.5 overflow-y-auto rounded bg-slate-50 p-2"
            >
              {snapshot.inFlight.length === 0 ? (
                <p className="py-4 text-center text-[11px] text-slate-400">{copy.queueEmpty}</p>
              ) : (
                snapshot.inFlight.map((pkt) => (
                  <div
                    key={pkt.packetId}
                    className="rounded border border-slate-200 bg-white p-2 text-[11px] shadow-2xs"
                  >
                    <div className="mb-1 flex items-center justify-between gap-1">
                      <span
                        {...tipAttrs(
                          formatCopy(copy.deliverTip, {
                            summary: friendlyPacketSummary(props.locale, pkt.summary),
                          }),
                        )}
                        className="font-mono font-bold text-indigo-700"
                      >
                        {formatCopy(copy.packetOrigin, {
                          from: pkt.fromPeer,
                          v: pkt.baseVersion,
                        })}
                      </span>
                      <button
                        type="button"
                        {...tipAttrs(
                          formatCopy(copy.deliverTip, {
                            summary: friendlyPacketSummary(props.locale, pkt.summary),
                          }),
                        )}
                        onMouseDown={preventBlur}
                        onClick={() => bridge.deliverPacket(pkt.packetId)}
                        className="cursor-pointer rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-700"
                      >
                        {copy.deliverLabel}
                      </button>
                    </div>
                    <div
                      className="truncate text-[11px] text-slate-600"
                      {...tipAttrs(friendlyPacketSummary(props.locale, pkt.summary))}
                    >
                      {friendlyPacketSummary(props.locale, pkt.summary)}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Rebase Transformation Log */}
          <div className="flex h-36 flex-col">
            <div
              className="mb-1 text-[10px] font-bold tracking-wide text-slate-500"
              {...tipAttrs(copy.rebaseRebasedHint)}
            >
              {copy.rebaseLogTitle}
            </div>
            <div
              data-testid={TEST_IDS.otLabRebaseDiffList}
              className="doc-scroll flex-1 space-y-1 overflow-y-auto rounded bg-slate-900 p-2 font-mono text-[10px] text-slate-200"
            >
              {snapshot.history.length === 0 ? (
                <p className="text-slate-400">{copy.rebaseEmpty}</p>
              ) : (
                snapshot.history.map((rec) => (
                  <div
                    key={rec.recordSeq}
                    {...tipAttrs(
                      formatCopy(copy.rebaseEntryTip, {
                        seq: rec.recordSeq,
                        summary: friendlyPacketSummary(props.locale, rec.summary),
                      }),
                    )}
                    className={`rounded px-1.5 py-1 ${
                      rec.rebasedOverSteps > 0
                        ? "bg-amber-500/20 text-amber-200"
                        : "bg-slate-800 text-slate-200"
                    }`}
                  >
                    #{rec.recordSeq} {friendlyPacketSummary(props.locale, rec.summary)}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Peer B Canvas Pane */}
        <div className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-2xs">
          <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-1.5">
            <span {...tipAttrs(copy.peerBTip)} className="text-xs font-bold text-slate-800">
              {copy.peerBLabel}
            </span>
            <span
              {...tipAttrs(copy.versionTip)}
              className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-500"
            >
              v{snapshot.peerBVersion}
            </span>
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
