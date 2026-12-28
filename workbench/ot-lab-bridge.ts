import type {
  InFlightPacketInfo,
  InterceptableSyncSnapshot,
  MountedDocumentEditor,
  OtConflictPresetId,
  RebaseDeliveryRecord,
} from "../host/index.ts";
import {
  createDocument,
  createParagraph,
  createText,
  type DocumentNode,
  extractPlainText,
} from "../src/l0-model/index.ts";
import { formatStepSummary, type Step } from "../src/l5-step/index.ts";
import { CollabNetworkSandbox, type OutboundDeliveryResult } from "../src/l7-collab/index.ts";

export type OtLabPeerKey = "A" | "B";

const PEER_CLIENT_IDS: Readonly<Record<OtLabPeerKey, string>> = {
  A: "peer_A",
  B: "peer_B",
};

function toPeerKey(clientId: string): OtLabPeerKey {
  return clientId === PEER_CLIENT_IDS.A ? "A" : "B";
}

function summarizeSteps(steps: readonly Step[], label?: string): string {
  if (steps.length === 0) return label ?? "noop";
  const first = formatStepSummary(steps[0]!);
  if (steps.length === 1) return label ? `${label} (${first})` : first;
  return `${label ?? first} (+${steps.length - 1} more)`;
}

function createPreset1Document(): DocumentNode {
  return createDocument([
    createParagraph([createText("Concurrent OT Convergence Lab", ["bold"])], { outlineLevel: 1 }),
    createParagraph([
      createText(
        "Collaborative OT converges concurrent formatting and text edits cleanly across peers.",
      ),
    ]),
  ]);
}

function createPreset2Document(): DocumentNode {
  return createDocument([
    createParagraph([createText("Selective Collaborative Undo Lab", ["bold"])], {
      outlineLevel: 1,
    }),
    createParagraph([createText("Shared Document — Peer A and Peer B edit concurrently.")]),
  ]);
}

/**
 * Bridges two live `MountedDocumentEditor` canvases (`Peer A` and `Peer B`) through
 * the real L7 `CollabNetworkSandbox` without duplicating any OT math.
 */
export class DualCanvasOtLabBridge {
  private sandbox: CollabNetworkSandbox;
  private peerA: MountedDocumentEditor | null = null;
  private peerB: MountedDocumentEditor | null = null;
  private unsubA: (() => void) | null = null;
  private unsubB: (() => void) | null = null;

  private suppressingLocalCapture = false;
  private readonly packetSummaries = new Map<string, string>();
  private readonly packetTimestamps = new Map<string, number>();
  private readonly history: RebaseDeliveryRecord[] = [];
  private recordSeq = 1;
  private readonly listeners = new Set<() => void>();
  private cachedSnapshot: InterceptableSyncSnapshot;

  public constructor(initialDoc?: DocumentNode) {
    const doc = initialDoc ?? createPreset1Document();
    this.sandbox = new CollabNetworkSandbox({ doc, annotations: [] }, [
      PEER_CLIENT_IDS.A,
      PEER_CLIENT_IDS.B,
    ]);
    this.cachedSnapshot = this.buildSnapshot();
  }

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getSnapshot = (): InterceptableSyncSnapshot => this.cachedSnapshot;

  private emit(): void {
    this.cachedSnapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }

  public attachEditors(peerA: MountedDocumentEditor, peerB: MountedDocumentEditor): void {
    this.detachEditors();
    this.peerA = peerA;
    this.peerB = peerB;

    this.unsubA = this.bindPeerTransactions("A", peerA);
    this.unsubB = this.bindPeerTransactions("B", peerB);
    this.emit();
  }

  public detachEditors(): void {
    this.unsubA?.();
    this.unsubA = null;
    this.unsubB?.();
    this.unsubB = null;
    this.peerA = null;
    this.peerB = null;
  }

  private bindPeerTransactions(peerKey: OtLabPeerKey, editor: MountedDocumentEditor): () => void {
    const clientId = PEER_CLIENT_IDS[peerKey];
    return editor.getEngine().subscribeTransactions((ev) => {
      if (this.suppressingLocalCapture || ev.source === "remote_ot" || ev.steps.length === 0) {
        return;
      }
      const res = this.sandbox.applyLocalSteps(clientId, ev.steps, ev.afterSelection);
      if (res.stagedPacket) {
        this.packetSummaries.set(res.stagedPacket.packetId, summarizeSteps(ev.steps, ev.label));
        this.packetTimestamps.set(res.stagedPacket.packetId, Date.now());
      }
      this.emit();
    });
  }

  public resetWithDocument(doc: DocumentNode): void {
    this.suppressingLocalCapture = true;
    try {
      this.sandbox = new CollabNetworkSandbox({ doc, annotations: [] }, [
        PEER_CLIENT_IDS.A,
        PEER_CLIENT_IDS.B,
      ]);
      this.packetSummaries.clear();
      this.packetTimestamps.clear();
      this.history.length = 0;
      this.recordSeq = 1;

      const bundle = { doc, annotations: [], subflows: { sections: [{}] } };
      this.peerA?.loadDocument(bundle, 0);
      this.peerB?.loadDocument(bundle, 0);
    } finally {
      this.suppressingLocalCapture = false;
    }
    this.emit();
  }

  public loadConflictPreset(presetId: OtConflictPresetId): void {
    if (!this.peerA || !this.peerB) return;

    if (presetId === "concurrent_format_and_insert") {
      const doc = createPreset1Document();
      this.resetWithDocument(doc);
      // Paragraph 2 starts at pos 32 ("Concurrent OT Convergence Lab" = 29 chars + 2 open/close = 31, para2 open = 31, text starts at 32)
      // Peer A toggles Bold on "concurrent formatting"
      const bodyStart = 32;
      this.peerA.setSelection({ kind: "text", anchor: bodyStart + 27, head: bodyStart + 48 });
      this.peerA.dispatch("toggle_bold");

      // Peer B inserts "[Live] " at the start of paragraph 2
      this.peerB.setSelection({ kind: "text", anchor: bodyStart, head: bodyStart });
      this.peerB.dispatch("insert_text", { text: "[Live] " });
      return;
    }

    // Preset 2: Concurrent Edits + Selective Undo Peer A
    const doc = createPreset2Document();
    this.resetWithDocument(doc);
    // Paragraph 1 = "Selective Collaborative Undo Lab" (32 chars -> size 34), para 2 text starts at 35
    const bodyStart = 35;
    this.peerA.setSelection({ kind: "text", anchor: bodyStart, head: bodyStart });
    this.peerA.dispatch("insert_text", { text: "Alice: " });

    const bodyEnd = bodyStart + "Shared Document — Peer A and Peer B edit concurrently.".length;
    this.peerB.setSelection({ kind: "text", anchor: bodyEnd, head: bodyEnd });
    this.peerB.dispatch("insert_text", { text: " [BobEdit]" });
  }

  private syncInboundToEditors(): void {
    const pairs: ReadonlyArray<readonly [OtLabPeerKey, MountedDocumentEditor | null]> = [
      ["A", this.peerA],
      ["B", this.peerB],
    ];
    this.suppressingLocalCapture = true;
    try {
      for (const [peerKey, editor] of pairs) {
        const clientId = PEER_CLIENT_IDS[peerKey];
        const inbound = this.sandbox.deliverInboundToClient(clientId);
        if (inbound.deliveredEnvelopes.length > 0 && editor) {
          const engine = editor.getEngine();
          engine.receiveRemoteCollabSteps(inbound.deliveredEnvelopes);
          editor.getSubflowManager().setHostDocument(engine.getState().doc);
          editor.render();
        }
      }
    } finally {
      this.suppressingLocalCapture = false;
    }
  }

  private recordDelivery(
    packetId: string,
    originalVersion: number,
    summary: string,
    outcome: OutboundDeliveryResult,
  ): void {
    const fromKey = toPeerKey(outcome.clientId);
    const targetPeer: OtLabPeerKey = fromKey === "A" ? "B" : "A";
    const rebasedOverSteps = outcome.rebasedBeforeAccept
      ? Math.max(1, outcome.serverVersion - originalVersion - outcome.acceptedEnvelopes.length)
      : 0;

    this.history.unshift({
      recordSeq: this.recordSeq++,
      packetId,
      targetPeer,
      originalVersion,
      appliedVersion: outcome.serverVersion,
      rebasedOverSteps,
      summary: outcome.rebasedBeforeAccept
        ? `Rebased ${fromKey}→${targetPeer}: ${summary} (v${originalVersion}→v${outcome.serverVersion})`
        : `Delivered ${fromKey}→${targetPeer}: ${summary} (v${outcome.serverVersion})`,
      deliveredAtMs: Date.now(),
    });
    if (this.history.length > 24) {
      this.history.length = 24;
    }
  }

  public deliverPacket(packetId: string): boolean {
    const queued = this.sandbox.getOutboundQueue().find((p) => p.packetId === packetId);
    if (!queued) return false;

    const summary = this.packetSummaries.get(packetId) ?? summarizeSteps(queued.steps);
    const outcome = this.sandbox.deliverOutboundPacketToServer(packetId);
    if (outcome.status !== "accepted" && outcome.status !== "superseded_after_rebase") {
      return false;
    }

    this.syncInboundToEditors();
    this.recordDelivery(packetId, queued.baseVersion, summary, outcome);
    this.emit();
    return true;
  }

  /**
   * Delivers the newest queued packet (e.g., Peer B before Peer A) so concurrent
   * edits trigger a genuine 409 version-mismatch OT rebase.
   */
  public deliverOutOfOrder(): boolean {
    const queue = this.sandbox.getOutboundQueue();
    if (queue.length === 0) return false;
    // Prefer the last distinct peer's earliest packet so per-peer FIFO is preserved while reordering across peers
    const lastPeerId = queue[queue.length - 1]!.clientId;
    const earliestOfLastPeer = queue.find((p) => p.clientId === lastPeerId);
    if (!earliestOfLastPeer) return false;
    return this.deliverPacket(earliestOfLastPeer.packetId);
  }

  public flushAll(): number {
    let delivered = 0;
    let guard = 0;
    while (this.sandbox.getOutboundQueue().length > 0 && guard < 128) {
      const next = this.sandbox.getOutboundQueue()[0];
      if (!next) break;
      if (!this.deliverPacket(next.packetId)) break;
      delivered += 1;
      guard += 1;
    }
    this.syncInboundToEditors();
    this.emit();
    return delivered;
  }

  public undoPeer(peerKey: OtLabPeerKey): boolean {
    const editor = peerKey === "A" ? this.peerA : this.peerB;
    if (!editor) return false;
    const ok = editor.undo();
    this.emit();
    return ok;
  }

  private buildSnapshot(): InterceptableSyncSnapshot {
    const outbound = this.sandbox.getOutboundQueue();
    const inFlight: InFlightPacketInfo[] = outbound.map((pkt) => {
      const fromPeer = toPeerKey(pkt.clientId);
      const toPeer: OtLabPeerKey = fromPeer === "A" ? "B" : "A";
      return {
        packetId: pkt.packetId,
        fromPeer,
        toPeer,
        baseVersion: pkt.baseVersion,
        stepCount: pkt.steps.length,
        summary: this.packetSummaries.get(pkt.packetId) ?? summarizeSteps(pkt.steps),
        enqueuedAtMs: this.packetTimestamps.get(pkt.packetId) ?? 0,
      };
    });

    const peerASandbox = this.sandbox.getPeer(PEER_CLIENT_IDS.A);
    const peerBSandbox = this.sandbox.getPeer(PEER_CLIENT_IDS.B);
    const peerAText = this.peerA
      ? extractPlainText(this.peerA.getEngine().getState().doc)
      : extractPlainText(peerASandbox.doc);
    const peerBText = this.peerB
      ? extractPlainText(this.peerB.getEngine().getState().doc)
      : extractPlainText(peerBSandbox.doc);

    const converged =
      inFlight.length === 0 &&
      this.sandbox.getInboundQueue(PEER_CLIENT_IDS.A).length === 0 &&
      this.sandbox.getInboundQueue(PEER_CLIENT_IDS.B).length === 0 &&
      peerAText === peerBText;

    return {
      inFlight,
      history: [...this.history],
      peerAVersion: peerASandbox.collab.version,
      peerBVersion: peerBSandbox.collab.version,
      authorityVersion: this.sandbox.getServerVersion(),
      converged,
    };
  }
}
