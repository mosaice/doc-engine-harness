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
  rebaseStep,
  type Step,
  type StepMap,
} from "../l5-step/index.ts";
import {
  AuthoritativeCollabServer,
  type CollabClientState,
  type CollabReceiveResult,
  createCollabClientState,
  receiveAuthoritativeSteps,
  recordLocalCollabSteps,
  retagUnconfirmedHistoryEntryId,
  type UnconfirmedStepEntry,
  type WireStepEnvelope,
} from "./ot-collab.ts";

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
    | "blocked_by_earlier_peer_packet"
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

interface UnstagedPeerBuffer {
  baseVersion: number;
  steps: Step[];
}

interface PacketWireTracking {
  /** Index in `peer.collab.unconfirmed` of this packet's first still-unconfirmed step. */
  firstEntryIndex: number;
  /** Number of consecutive unconfirmed entries this packet currently owns. */
  entryCount: number;
}

function canonicalAnnotationSignature(annotations: AnnotationTable): string {
  return [...annotations]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(
      (a) => `${a.kind}:${a.id}:${a.start}..${a.end}:${a.startAssoc}:${a.endAssoc}:${a.text ?? ""}`,
    )
    .join("|");
}

export function prependRollbackToFrontier(
  frontier: Mapping,
  rollbackMap: StepMap,
  rebasedMap?: StepMap,
): Mapping {
  const shiftedMirrors = new Map<number, number>();
  for (const [k, v] of frontier.mirrors) {
    shiftedMirrors.set(k + 1, v + 1);
  }
  if (rebasedMap) {
    const rebasedIdx = frontier.maps.length + 1;
    shiftedMirrors.set(0, rebasedIdx);
    return new Mapping([rollbackMap, ...frontier.maps, rebasedMap], shiftedMirrors);
  }
  return new Mapping([rollbackMap, ...frontier.maps], shiftedMirrors);
}

/**
 * Pure L7 Deterministic Collaborative Network Flight-Queue Sandbox.
 * Models N peers and an `AuthoritativeCollabServer` with inspectable outbound/inbound queues,
 * manual packet reordering, offline edit accumulation, wire-side per-packet OT rebase on version
 * mismatch (without silently draining the sender's downlink queue or smuggling later packets),
 * and fail-closed schema validation. Zero imports from `l1`, `l3`, `l4`, or `l6`.
 */
export class CollabNetworkSandbox {
  private readonly server: AuthoritativeCollabServer;
  private readonly peerOrder: readonly string[];
  private readonly peers = new Map<string, SandboxPeerState>();
  private readonly outboundQueue: QueuedOutboundPacket[] = [];
  private readonly inboundQueues = new Map<string, QueuedInboundEnvelope[]>();
  private readonly unstagedBuffers = new Map<string, UnstagedPeerBuffer>();
  private readonly packetTracking = new Map<string, PacketWireTracking>();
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
      this.unstagedBuffers.set(clientId, { baseVersion: 0, steps: [] });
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
   * Retags unconfirmed L7 steps carrying `prevEntryId` to `nextEntryId` on `clientId`
   * when L6 history coalesces consecutive local edits and advances the merged item's identity.
   */
  public retagPeerHistoryEntryId(
    clientId: string,
    prevEntryId: number,
    nextEntryId: number,
  ): SandboxPeerState {
    const peer = this.getPeer(clientId);
    const nextCollab = retagUnconfirmedHistoryEntryId(peer.collab, prevEntryId, nextEntryId);
    if (nextCollab === peer.collab) return peer;
    const updatedPeer: SandboxPeerState = { ...peer, collab: nextCollab };
    this.peers.set(clientId, updatedPeer);
    return updatedPeer;
  }

  /**
   * Applies local L5 atomic steps on `clientId` and records them into `client.collab`.
   * If `clientId` is online, stages ONLY the newly added step slice into the Outbound Flight Queue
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

    const buffer = this.unstagedBuffers.get(clientId)!;
    if (buffer.steps.length === 0) {
      buffer.baseVersion = updatedPeer.collab.version;
    }
    buffer.steps.push(...steps);

    const stagedPacket = updatedPeer.online ? this.stageOutboundBatch(clientId) : null;
    return { peer: updatedPeer, mapping, stagedPacket };
  }

  /**
   * Stages any unstaged local step slice for `clientId` into the Outbound Flight Queue.
   * Offline peers or peers with 0 unstaged steps return `null`.
   * Each packet remembers which slice of `peer.collab.unconfirmed` it owns so the wire-side
   * delivery can resolve exactly those entries after rebasing the client over the server head.
   */
  public stageOutboundBatch(clientId: string): QueuedOutboundPacket | null {
    const peer = this.getPeer(clientId);
    if (!peer.online) return null;

    const buffer = this.unstagedBuffers.get(clientId)!;
    if (buffer.steps.length === 0) return null;

    const stepsToStage = [...buffer.steps];
    const baseVersion = buffer.baseVersion;
    buffer.steps = [];
    const tracking: PacketWireTracking = {
      firstEntryIndex: peer.collab.unconfirmed.length - stepsToStage.length,
      entryCount: stepsToStage.length,
    };

    const seq = this.nextPacketSeq;
    this.nextPacketSeq += 1;
    const packet: QueuedOutboundPacket = {
      packetId: `pkt_${seq}`,
      clientId,
      baseVersion,
      steps: stepsToStage,
      createdSeq: seq,
    };
    this.outboundQueue.push(packet);
    this.packetTracking.set(packet.packetId, tracking);
    return packet;
  }

  /**
   * Toggles a peer's online/offline network status.
   * Offline peers keep accumulating local unconfirmed edits without staging/receiving packets;
   * reconnecting (`online: true`) stages any accumulated unconfirmed slice for outbound delivery.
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
   * Submits ONLY the chosen `packetId`'s step slice to `AuthoritativeCollabServer`.
   * Whenever the packet is stale relative to the server head, the OT rebase onto the authoritative
   * doc is computed by replaying the client's own receive-rebase on a throw-away clone over
   * `server.getStepsSince(peer.collab.version)` — so the wire steps, the conflict drops and the
   * mirrors are exactly those the client will apply itself when the envelopes arrive, and the
   * real peer's local state / inbound downlink queue is never touched or drained. Later queued
   * packets of the same client are never smuggled into this batch; they resolve their own slice
   * when their turn comes.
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

    // Preserve per-client FIFO causal ordering when the same client has an earlier queued packet
    const hasEarlierFromSamePeer = this.outboundQueue.some(
      (p) => p.clientId === packet.clientId && p.createdSeq < packet.createdSeq,
    );
    if (hasEarlierFromSamePeer) {
      return {
        status: "blocked_by_earlier_peer_packet",
        packetId,
        clientId: packet.clientId,
        serverVersion: this.server.getVersion(),
        acceptedEnvelopes: [],
        rebasedBeforeAccept: false,
        receiveResults: [],
      };
    }

    this.outboundQueue.splice(idx, 1);

    const tracking = this.packetTracking.get(packetId);
    this.packetTracking.delete(packetId);
    const presentedRangeStart = tracking?.firstEntryIndex ?? -1;
    const presentedRangeEnd = presentedRangeStart + (tracking?.entryCount ?? 0);

    const prevServerVersion = this.server.getVersion();
    // Simulate the client's own rebase over every authoritative step it has not received yet, on a
    // throw-away clone: the real peer's local doc, unconfirmed list and downlink queue stay
    // untouched. This yields the exact rebased wire steps for THIS packet's unconfirmed slice, with
    // the same conflict drops / mirrors the client itself will apply when the envelopes arrive.
    const clone = receiveAuthoritativeSteps(
      peer.collab,
      { doc: peer.doc, annotations: peer.annotations },
      peer.selection,
      this.server.getStepsSince(peer.collab.version),
    );

    const wireSteps: Step[] = [];
    const strandedPrefix: UnconfirmedStepEntry[] = [];
    for (let entryIdx = 0; entryIdx < clone.collab.unconfirmed.length; entryIdx += 1) {
      const origin = clone.unconfirmedProvenance[entryIdx] ?? entryIdx;
      const entry = clone.collab.unconfirmed[entryIdx]!;
      if (presentedRangeStart >= 0 && origin >= presentedRangeStart && origin < presentedRangeEnd) {
        wireSteps.push(entry.step);
      } else if (
        presentedRangeStart >= 0 &&
        origin < presentedRangeStart &&
        entry.step.kind === "replace"
      ) {
        // Earlier unconfirmed entries that neither got acknowledged nor dropped by the clone:
        // roll them back so this packet's steps land directly on the authoritative head doc.
        strandedPrefix.push(entry);
      }
    }

    let stepsToSubmit: Step[] = wireSteps;
    let rebasedBeforeAccept =
      packet.baseVersion !== prevServerVersion || peer.collab.version !== prevServerVersion;
    if (strandedPrefix.length > 0) {
      let frontier = new Mapping();
      for (let i = strandedPrefix.length - 1; i >= 0; i -= 1) {
        for (const inverseStep of strandedPrefix[i]!.inverseSteps) {
          frontier = frontier.appendMap(getStepMap(inverseStep));
        }
      }
      let workingState = this.server.getCanonicalState();
      const rebasedSteps: Step[] = [];
      for (const step of wireSteps) {
        const originalMap = getStepMap(step);
        const rebased = rebaseStep(step, frontier, workingState.doc);
        if (rebased) {
          const candidate = applyStep(workingState, rebased);
          if (validateDocumentInvariants(candidate.doc, candidate.annotations).length === 0) {
            workingState = candidate;
            rebasedSteps.push(rebased);
            frontier = prependRollbackToFrontier(
              frontier,
              originalMap.invert(),
              getStepMap(rebased),
            );
            continue;
          }
        }
        frontier = prependRollbackToFrontier(frontier, originalMap.invert());
      }
      stepsToSubmit = rebasedSteps;
      rebasedBeforeAccept = true;
    }

    if (stepsToSubmit.length === 0) {
      return {
        status: "superseded_after_rebase",
        packetId,
        clientId: packet.clientId,
        serverVersion: this.server.getVersion(),
        acceptedEnvelopes: [],
        rebasedBeforeAccept: true,
        receiveResults: [],
      };
    }

    const outcome = this.server.submitBatch({
      baseVersion: prevServerVersion,
      clientId: packet.clientId,
      steps: stepsToSubmit,
    });
    if (!outcome.accepted) {
      return {
        status: "rejected_schema_invalid",
        packetId,
        clientId: packet.clientId,
        serverVersion: this.server.getVersion(),
        acceptedEnvelopes: [],
        rebasedBeforeAccept,
        receiveResults: [],
      };
    }

    this.broadcastEnvelopes(outcome.newEnvelopes);

    return {
      status: "accepted",
      packetId,
      clientId: packet.clientId,
      serverVersion: outcome.version,
      acceptedEnvelopes: outcome.newEnvelopes,
      rebasedBeforeAccept,
      receiveResults: [],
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
    this.reindexQueuedPacketRanges(clientId, receiveResult.unconfirmedProvenance);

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

      // 1. Stage any unstaged edits for online peers
      for (const clientId of this.peerOrder) {
        if (rejectedClients.has(clientId)) continue;
        const peer = this.getPeer(clientId);
        if (peer.online && this.unstagedBuffers.get(clientId)!.steps.length > 0) {
          this.stageOutboundBatch(clientId);
        }
      }

      // 2. Deliver the next outbound packet from an online peer (FIFO per peer)
      const nextOnlinePacket = this.outboundQueue.find(
        (p) => this.getPeer(p.clientId).online && !rejectedClients.has(p.clientId),
      );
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

  /**
   * Re-anchors every queued packet's unconfirmed-entry slice onto the shrunk/reordered list after a
   * receive: `provenance[newIndex] = oldIndex` (entries acked or conflict-dropped are absent).
   */
  private reindexQueuedPacketRanges(clientId: string, provenance: readonly number[]): void {
    if (this.outboundQueue.length === 0) return;
    for (const queued of this.outboundQueue) {
      if (queued.clientId !== clientId) continue;
      const tracking = this.packetTracking.get(queued.packetId);
      if (!tracking) continue;
      const rangeStart = tracking.firstEntryIndex;
      const rangeEnd = rangeStart + tracking.entryCount;
      let nextFirst = 0;
      let nextCount = 0;
      for (const origin of provenance) {
        if (origin < rangeStart) nextFirst += 1;
        else if (origin < rangeEnd) nextCount += 1;
      }
      tracking.firstEntryIndex = nextFirst;
      tracking.entryCount = nextCount;
    }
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
