import {
  type AnnotationTable,
  contentSize,
  type DocumentNode,
  extractPlainText,
  type SchemaValidationIssue,
  validateDocumentInvariants,
} from "../l0-model/index.ts";
import {
  type CanonicalSelection,
  commitSelectionWrite,
  mapSelectionThroughMapping,
} from "../l2-selection/index.ts";
import {
  applyStep,
  getStepMap,
  type KernelDocState,
  Mapping,
  type Step,
} from "../l5-step/index.ts";
import {
  AuthoritativeCollabServer,
  type CollabClientState,
  type CollabReceiveResult,
  createCollabClientState,
  getSendableSteps,
  receiveAuthoritativeSteps,
  recordLocalCollabSteps,
  type SendableBatch,
  type WireStepEnvelope,
} from "./index.ts";

export type ReceiveRemoteResult = CollabReceiveResult;

export interface SandboxPeerState {
  readonly clientId: string;
  readonly doc: DocumentNode;
  readonly annotations: AnnotationTable;
  readonly selection: CanonicalSelection;
  readonly collab: CollabClientState;
  readonly online: boolean;
}

export interface QueuedOutboundPacket {
  readonly packetId: string;
  readonly clientId: string;
  readonly baseVersion: number;
  readonly steps: readonly Step[];
  readonly createdSeq: number;
}

export interface QueuedInboundEnvelope {
  readonly deliveryId: string;
  readonly targetClientId: string;
  readonly envelope: WireStepEnvelope;
}

export interface ApplyLocalStepsResult {
  readonly peer: SandboxPeerState;
  readonly mapping: Mapping;
  readonly stagedPacket: QueuedOutboundPacket | null;
}

export interface OutboundDeliveryResult {
  readonly status:
    | "accepted"
    | "superseded_after_rebase"
    | "rejected_schema_invalid"
    | "client_offline"
    | "not_found";
  readonly packetId: string;
  readonly clientId: string;
  readonly serverVersion: number;
  readonly acceptedEnvelopes: readonly WireStepEnvelope[];
  readonly rebasedBeforeAccept: boolean;
  readonly receiveResults: readonly CollabReceiveResult[];
}

export interface InboundDeliveryResult {
  readonly clientId: string;
  readonly deliveredCount: number;
  readonly deliveredEnvelopes: readonly WireStepEnvelope[];
  readonly receiveResult: CollabReceiveResult | null;
  readonly skippedOffline: boolean;
}

export interface ClientConvergenceSummary {
  readonly clientId: string;
  readonly online: boolean;
  readonly version: number;
  readonly unconfirmedCount: number;
  readonly pendingInboundCount: number;
  readonly pendingOutboundCount: number;
  readonly docSize: number;
  readonly plainText: string;
  readonly annotationCount: number;
  readonly invariantIssues: readonly SchemaValidationIssue[];
  readonly convergedWithServer: boolean;
}

export interface ConvergenceReport {
  readonly isQuiescent: boolean;
  readonly allOnlineConverged: boolean;
  readonly serverVersion: number;
  readonly serverDocSize: number;
  readonly serverPlainText: string;
  readonly serverInvariantIssues: readonly SchemaValidationIssue[];
  readonly perClientSummary: readonly ClientConvergenceSummary[];
}

export interface FlushQuiescenceResult {
  readonly rounds: number;
  readonly deliveredOutboundCount: number;
  readonly deliveredInboundCount: number;
  readonly rejectedSchemaInvalidCount: number;
  readonly receiveResultsByClient: ReadonlyMap<string, readonly CollabReceiveResult[]>;
  readonly convergence: ConvergenceReport;
}

function canonicalAnnotationSignature(annotations: AnnotationTable): string {
  return [...annotations]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(
      (a) => `${a.kind}:${a.id}:${a.start}..${a.end}:${a.startAssoc}:${a.endAssoc}:${a.text ?? ""}`,
    )
    .join("|");
}

/**
 * Pure L7 Deterministic Collaborative Network Flight-Queue Sandbox.
 * Models N peers and an `AuthoritativeCollabServer` with inspectable outbound/inbound queues,
 * manual packet reordering, offline edit accumulation, OT rebase on version mismatch, and
 * fail-closed schema validation. Zero imports from `l1`, `l3`, `l4`, or `l6`.
 */
export class CollabNetworkSandbox {
  private readonly server: AuthoritativeCollabServer;
  private readonly peerOrder: readonly string[];
  private readonly peers = new Map<string, SandboxPeerState>();
  private readonly outboundQueue: QueuedOutboundPacket[] = [];
  private readonly inboundQueues = new Map<string, QueuedInboundEnvelope[]>();
  private nextPacketSeq = 1;
  private nextDeliverySeq = 1;

  public constructor(
    initialState: KernelDocState,
    peerIds: readonly string[] = ["client_A", "client_B"],
    initialSelection?: CanonicalSelection,
  ) {
    if (peerIds.length === 0) {
      throw new RangeError("CollabNetworkSandbox requires at least one peerId.");
    }
    const uniquePeers = new Set(peerIds);
    if (uniquePeers.size !== peerIds.length) {
      throw new RangeError("CollabNetworkSandbox peerIds must be unique.");
    }

    const baseDocSize = contentSize(initialState.doc);
    const defaultPos = baseDocSize > 0 ? 1 : 0;
    const baseSelection =
      initialSelection ??
      commitSelectionWrite(
        initialState.doc,
        { kind: "text", anchor: defaultPos, head: defaultPos },
        "init",
      );

    this.server = new AuthoritativeCollabServer(initialState);
    this.peerOrder = [...peerIds];

    for (const clientId of peerIds) {
      this.peers.set(clientId, {
        clientId,
        doc: initialState.doc,
        annotations: initialState.annotations,
        selection: baseSelection,
        collab: createCollabClientState(clientId, 0),
        online: true,
      });
      this.inboundQueues.set(clientId, []);
    }
  }

  public getServer(): AuthoritativeCollabServer {
    return this.server;
  }

  public getServerVersion(): number {
    return this.server.getVersion();
  }

  public getServerState(): KernelDocState {
    return this.server.getCanonicalState();
  }

  public getPeerIds(): readonly string[] {
    return this.peerOrder;
  }

  public getPeer(clientId: string): SandboxPeerState {
    const peer = this.peers.get(clientId);
    if (!peer) {
      throw new Error(`Unknown collab sandbox peer '${clientId}'.`);
    }
    return peer;
  }

  public getOutboundQueue(): readonly QueuedOutboundPacket[] {
    return [...this.outboundQueue];
  }

  public getInboundQueue(clientId: string): readonly QueuedInboundEnvelope[] {
    const queue = this.inboundQueues.get(clientId);
    if (!queue) {
      throw new Error(`Unknown collab sandbox peer '${clientId}'.`);
    }
    return [...queue];
  }

  /**
   * Applies local L5 atomic steps on `clientId` and records them into `client.collab`.
   * If `clientId` is online, stages a sendable packet into the Outbound Flight Queue
   * without auto-delivering to the server so callers/tests can inspect & reorder packets.
   */
  public applyLocalSteps(
    clientId: string,
    steps: readonly Step[],
    nextSelection?: CanonicalSelection,
    historyEntryId?: number,
  ): ApplyLocalStepsResult {
    const peer = this.getPeer(clientId);
    if (steps.length === 0) {
      return { peer, mapping: new Mapping(), stagedPacket: null };
    }

    const beforeState: KernelDocState = { doc: peer.doc, annotations: peer.annotations };
    let working = beforeState;
    let mapping = new Mapping();
    for (const step of steps) {
      working = applyStep(working, step);
      mapping = mapping.appendMap(getStepMap(step));
    }

    const resolvedSelection =
      nextSelection ?? mapSelectionThroughMapping(working.doc, peer.selection, mapping);
    const nextCollab = recordLocalCollabSteps(peer.collab, beforeState, steps, historyEntryId);

    const updatedPeer: SandboxPeerState = {
      ...peer,
      doc: working.doc,
      annotations: working.annotations,
      selection: resolvedSelection,
      collab: nextCollab,
    };
    this.peers.set(clientId, updatedPeer);

    const stagedPacket = updatedPeer.online ? this.stageOutboundBatch(clientId) : null;
    return { peer: updatedPeer, mapping, stagedPacket };
  }

  /**
   * Stages the peer's current `getSendableSteps` batch into the Outbound Flight Queue.
   * Offline peers or peers with 0 unconfirmed steps return `null`.
   */
  public stageOutboundBatch(clientId: string): QueuedOutboundPacket | null {
    const peer = this.getPeer(clientId);
    if (!peer.online) return null;
    const batch = getSendableSteps(peer.collab);
    if (!batch) return null;

    // Avoid staging an exact duplicate of the latest already-queued packet for this client
    for (let i = this.outboundQueue.length - 1; i >= 0; i -= 1) {
      const existing = this.outboundQueue[i]!;
      if (existing.clientId === clientId) {
        if (
          existing.baseVersion === batch.baseVersion &&
          existing.steps.length === batch.steps.length
        ) {
          return existing;
        }
        break;
      }
    }

    const seq = this.nextPacketSeq;
    this.nextPacketSeq += 1;
    const packet: QueuedOutboundPacket = {
      packetId: `pkt_${seq}`,
      clientId,
      baseVersion: batch.baseVersion,
      steps: batch.steps,
      createdSeq: seq,
    };
    this.outboundQueue.push(packet);
    return packet;
  }

  /**
   * Toggles a peer's online/offline network status.
   * Offline peers keep accumulating local unconfirmed edits without staging/receiving packets;
   * reconnecting (`online: true`) stages any accumulated unconfirmed batch for outbound delivery.
   */
  public setClientOnline(
    clientId: string,
    online: boolean,
  ): { readonly peer: SandboxPeerState; readonly stagedPacket: QueuedOutboundPacket | null } {
    const peer = this.getPeer(clientId);
    const updatedPeer: SandboxPeerState = { ...peer, online };
    this.peers.set(clientId, updatedPeer);
    const stagedPacket = online ? this.stageOutboundBatch(clientId) : null;
    return { peer: updatedPeer, stagedPacket };
  }

  /**
   * Submits a specific queued outbound packet to `AuthoritativeCollabServer`.
   * On `version_mismatch`, drains pending downlink envelopes to rebase the peer first,
   * then submits the freshly rebased `getSendableSteps` batch (Fail-Closed on `schema_invalid`).
   */
  public deliverOutboundPacketToServer(packetId: string): OutboundDeliveryResult {
    const idx = this.outboundQueue.findIndex((p) => p.packetId === packetId);
    if (idx === -1) {
      return {
        status: "not_found",
        packetId,
        clientId: "",
        serverVersion: this.server.getVersion(),
        acceptedEnvelopes: [],
        rebasedBeforeAccept: false,
        receiveResults: [],
      };
    }

    const packet = this.outboundQueue[idx]!;
    const peer = this.getPeer(packet.clientId);
    if (!peer.online) {
      return {
        status: "client_offline",
        packetId,
        clientId: packet.clientId,
        serverVersion: this.server.getVersion(),
        acceptedEnvelopes: [],
        rebasedBeforeAccept: false,
        receiveResults: [],
      };
    }

    this.outboundQueue.splice(idx, 1);

    const initialBatch: SendableBatch = {
      baseVersion: packet.baseVersion,
      clientId: packet.clientId,
      steps: packet.steps,
    };
    const firstOutcome = this.server.submitBatch(initialBatch);

    if (firstOutcome.accepted) {
      this.broadcastEnvelopes(firstOutcome.newEnvelopes);
      return {
        status: "accepted",
        packetId,
        clientId: packet.clientId,
        serverVersion: firstOutcome.version,
        acceptedEnvelopes: firstOutcome.newEnvelopes,
        rebasedBeforeAccept: false,
        receiveResults: [],
      };
    }

    if (firstOutcome.reason === "schema_invalid") {
      return {
        status: "rejected_schema_invalid",
        packetId,
        clientId: packet.clientId,
        serverVersion: this.server.getVersion(),
        acceptedEnvelopes: [],
        rebasedBeforeAccept: false,
        receiveResults: [],
      };
    }

    // `version_mismatch`: deliver pending downlink envelopes to rebase this peer first
    const receiveResults: CollabReceiveResult[] = [];
    const inboundRes = this.deliverInboundToClient(packet.clientId);
    if (inboundRes.receiveResult) {
      receiveResults.push(inboundRes.receiveResult);
    }

    // Ensure peer is caught up to server head if any envelopes were missing from its queue
    const syncedPeer = this.getPeer(packet.clientId);
    if (syncedPeer.collab.version < this.server.getVersion()) {
      const missingEnvelopes = this.server.getStepsSince(syncedPeer.collab.version);
      if (missingEnvelopes.length > 0) {
        const catchup = receiveAuthoritativeSteps(
          syncedPeer.collab,
          { doc: syncedPeer.doc, annotations: syncedPeer.annotations },
          syncedPeer.selection,
          missingEnvelopes,
        );
        this.peers.set(packet.clientId, {
          ...syncedPeer,
          doc: catchup.doc,
          annotations: catchup.annotations,
          selection: catchup.selection,
          collab: catchup.collab,
        });
        receiveResults.push(catchup);
      }
    }

    const rebasedPeer = this.getPeer(packet.clientId);
    const rebasedBatch = getSendableSteps(rebasedPeer.collab);
    if (!rebasedBatch) {
      return {
        status: "superseded_after_rebase",
        packetId,
        clientId: packet.clientId,
        serverVersion: this.server.getVersion(),
        acceptedEnvelopes: [],
        rebasedBeforeAccept: true,
        receiveResults,
      };
    }

    const retryOutcome = this.server.submitBatch(rebasedBatch);
    if (!retryOutcome.accepted) {
      return {
        status: "rejected_schema_invalid",
        packetId,
        clientId: packet.clientId,
        serverVersion: this.server.getVersion(),
        acceptedEnvelopes: [],
        rebasedBeforeAccept: true,
        receiveResults,
      };
    }

    this.broadcastEnvelopes(retryOutcome.newEnvelopes);
    return {
      status: "accepted",
      packetId,
      clientId: packet.clientId,
      serverVersion: retryOutcome.version,
      acceptedEnvelopes: retryOutcome.newEnvelopes,
      rebasedBeforeAccept: true,
      receiveResults,
    };
  }

  /** Delivers the earliest queued outbound packet belonging to `clientId`. */
  public deliverNextOutboundForClient(clientId: string): OutboundDeliveryResult | null {
    this.getPeer(clientId);
    const packet = this.outboundQueue.find((p) => p.clientId === clientId);
    if (!packet) return null;
    return this.deliverOutboundPacketToServer(packet.packetId);
  }

  /**
   * Delivers up to `maxCount` (default: all) queued inbound `WireStepEnvelope`s to `clientId`
   * via `receiveAuthoritativeSteps`, returning the full `CollabReceiveResult` so outer
   * coordinators / L6 history can rebase selective Undo stacks.
   */
  public deliverInboundToClient(clientId: string, maxCount?: number): InboundDeliveryResult {
    const peer = this.getPeer(clientId);
    if (!peer.online) {
      return {
        clientId,
        deliveredCount: 0,
        deliveredEnvelopes: [],
        receiveResult: null,
        skippedOffline: true,
      };
    }

    const queue = this.inboundQueues.get(clientId)!;
    if (queue.length === 0 || (maxCount !== undefined && maxCount <= 0)) {
      return {
        clientId,
        deliveredCount: 0,
        deliveredEnvelopes: [],
        receiveResult: null,
        skippedOffline: false,
      };
    }

    const takeCount = maxCount === undefined ? queue.length : Math.min(maxCount, queue.length);
    const taken = queue.splice(0, takeCount);
    const envelopes = taken.map((item) => item.envelope);

    const receiveResult = receiveAuthoritativeSteps(
      peer.collab,
      { doc: peer.doc, annotations: peer.annotations },
      peer.selection,
      envelopes,
    );

    this.peers.set(clientId, {
      ...peer,
      doc: receiveResult.doc,
      annotations: receiveResult.annotations,
      selection: receiveResult.selection,
      collab: receiveResult.collab,
    });

    return {
      clientId,
      deliveredCount: taken.length,
      deliveredEnvelopes: envelopes,
      receiveResult,
      skippedOffline: false,
    };
  }

  /**
   * Deterministically drains all online peers' outbound and inbound queues until
   * zero in-flight packets remain for online peers.
   */
  public flushAllQueuesToQuiescence(maxRounds = 256): FlushQuiescenceResult {
    let rounds = 0;
    let deliveredOutboundCount = 0;
    let deliveredInboundCount = 0;
    let rejectedSchemaInvalidCount = 0;
    const receiveResultsByClient = new Map<string, CollabReceiveResult[]>();

    const recordReceive = (clientId: string, result: CollabReceiveResult): void => {
      let list = receiveResultsByClient.get(clientId);
      if (!list) {
        list = [];
        receiveResultsByClient.set(clientId, list);
      }
      list.push(result);
    };

    const rejectedClients = new Set<string>();

    while (rounds < maxRounds) {
      let madeProgress = false;

      // 1. Stage any unstaged unconfirmed edits for online peers
      for (const clientId of this.peerOrder) {
        if (rejectedClients.has(clientId)) continue;
        const peer = this.getPeer(clientId);
        if (
          peer.online &&
          peer.collab.unconfirmed.length > 0 &&
          !this.outboundQueue.some((p) => p.clientId === clientId)
        ) {
          this.stageOutboundBatch(clientId);
        }
      }

      // 2. Deliver the next outbound packet from an online peer
      const nextOnlinePacket = this.outboundQueue.find((p) => this.getPeer(p.clientId).online);
      if (nextOnlinePacket) {
        const res = this.deliverOutboundPacketToServer(nextOnlinePacket.packetId);
        madeProgress = true;
        for (const r of res.receiveResults) {
          recordReceive(nextOnlinePacket.clientId, r);
        }
        if (res.status === "accepted") {
          deliveredOutboundCount += 1;
        } else if (res.status === "rejected_schema_invalid") {
          rejectedSchemaInvalidCount += 1;
          rejectedClients.add(nextOnlinePacket.clientId);
        }
      }

      // 3. Deliver all pending inbound envelopes to online peers
      for (const clientId of this.peerOrder) {
        const peer = this.getPeer(clientId);
        if (!peer.online) continue;
        const queue = this.inboundQueues.get(clientId)!;
        if (queue.length > 0) {
          const inRes = this.deliverInboundToClient(clientId);
          if (inRes.deliveredCount > 0) {
            madeProgress = true;
            deliveredInboundCount += inRes.deliveredCount;
            if (inRes.receiveResult) {
              recordReceive(clientId, inRes.receiveResult);
            }
          }
        }
      }

      rounds += 1;
      if (!madeProgress) break;
    }

    return {
      rounds,
      deliveredOutboundCount,
      deliveredInboundCount,
      rejectedSchemaInvalidCount,
      receiveResultsByClient,
      convergence: this.inspectConvergence(),
    };
  }

  /**
   * Inspects quiescence, L0 document invariants, and canonical text/size/annotation parity
   * across the authoritative server and all peers.
   */
  public inspectConvergence(): ConvergenceReport {
    const serverState = this.server.getCanonicalState();
    const serverVersion = this.server.getVersion();
    const serverDocSize = contentSize(serverState.doc);
    const serverPlainText = extractPlainText(serverState.doc);
    const serverAnnotationSig = canonicalAnnotationSignature(serverState.annotations);
    const serverInvariantIssues = validateDocumentInvariants(
      serverState.doc,
      serverState.annotations,
    );

    const perClientSummary: ClientConvergenceSummary[] = [];
    let isQuiescent = true;
    let allOnlineConverged = serverInvariantIssues.length === 0;

    for (const clientId of this.peerOrder) {
      const peer = this.getPeer(clientId);
      const pendingInboundCount = this.inboundQueues.get(clientId)!.length;
      const pendingOutboundCount = this.outboundQueue.filter((p) => p.clientId === clientId).length;
      const docSize = contentSize(peer.doc);
      const plainText = extractPlainText(peer.doc);
      const annotationSig = canonicalAnnotationSignature(peer.annotations);
      const invariantIssues = validateDocumentInvariants(peer.doc, peer.annotations);

      const convergedWithServer =
        serverInvariantIssues.length === 0 &&
        invariantIssues.length === 0 &&
        peer.collab.version === serverVersion &&
        peer.collab.unconfirmed.length === 0 &&
        docSize === serverDocSize &&
        plainText === serverPlainText &&
        annotationSig === serverAnnotationSig;

      if (peer.online) {
        if (
          pendingInboundCount > 0 ||
          pendingOutboundCount > 0 ||
          peer.collab.unconfirmed.length > 0
        ) {
          isQuiescent = false;
        }
        if (!convergedWithServer) {
          allOnlineConverged = false;
        }
      }

      perClientSummary.push({
        clientId,
        online: peer.online,
        version: peer.collab.version,
        unconfirmedCount: peer.collab.unconfirmed.length,
        pendingInboundCount,
        pendingOutboundCount,
        docSize,
        plainText,
        annotationCount: peer.annotations.length,
        invariantIssues,
        convergedWithServer,
      });
    }

    return {
      isQuiescent,
      allOnlineConverged,
      serverVersion,
      serverDocSize,
      serverPlainText,
      serverInvariantIssues,
      perClientSummary,
    };
  }

  private broadcastEnvelopes(envelopes: readonly WireStepEnvelope[]): void {
    for (const env of envelopes) {
      for (const clientId of this.peerOrder) {
        const seq = this.nextDeliverySeq;
        this.nextDeliverySeq += 1;
        this.inboundQueues.get(clientId)!.push({
          deliveryId: `dlv_${seq}`,
          targetClientId: clientId,
          envelope: env,
        });
      }
    }
  }
}
