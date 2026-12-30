import {
  type AnnotationTable,
  type AnyDocNode,
  createDocument,
  createParagraph,
  type DocumentNode,
  isValidMark,
  validateDocumentInvariants,
} from "../../l0-model/index.ts";
import {
  type CanonicalSelection,
  commitSelectionWrite,
  mapSelectionThroughMapping,
} from "../../l2-selection/index.ts";
import {
  applyStep,
  getStepMap,
  type KernelDocState,
  Mapping,
  rebaseStep,
  Slice,
  type Step,
} from "../../l5-step/index.ts";
import {
  type CollabClientState,
  type CollabReceiveResult,
  createCollabClientState,
  prependRollbackToFrontier,
  receiveAuthoritativeSteps,
  recordLocalCollabSteps,
  type SendableBatch,
  type WireStepEnvelope,
} from "../../l7-collab/index.ts";
import type { HeaderFooterCatalog, HeaderFooterSlotKey } from "../../l8-layout/header-footer.ts";
import { CanonicalJsonCodec } from "../codecs/canonical-json-codec.ts";
import type { CanonicalDocBundle } from "../codecs/types.ts";
import type { CollabTransport } from "./types.ts";

export type SequencerNodeMode = "LIVE" | "SYNCING" | "ELECTING";

export type BroadcastWireMessage =
  | {
      readonly kind: "LEADER_CLAIM";
      readonly term: number;
      readonly leaderId: string;
      readonly knownVersion: number;
    }
  | {
      readonly kind: "PEER_STATE";
      readonly term: number;
      readonly peerId: string;
      readonly committedVersion: number;
      readonly canonicalJson: string;
    }
  | {
      readonly kind: "LEADER_READY";
      readonly term: number;
      readonly leaderId: string;
      readonly committedVersion: number;
    }
  | {
      readonly kind: "PROPOSE";
      readonly term: number;
      readonly clientId: string;
      readonly reqId: string;
      readonly baseVersion: number;
      readonly steps: readonly Step[];
    }
  | {
      readonly kind: "COMMIT";
      readonly term: number;
      readonly envelopes: readonly WireStepEnvelope[];
    }
  | {
      readonly kind: "JOIN_REQ";
      readonly term: number;
      readonly clientId: string;
    }
  | {
      readonly kind: "SNAPSHOT";
      readonly term: number;
      readonly leaderId: string;
      readonly targetClientId: string;
      readonly committedVersion: number;
      readonly canonicalJson: string;
    }
  | {
      readonly kind: "GAP_REQ";
      readonly term: number;
      readonly clientId: string;
      readonly fromVersion: number;
    }
  | {
      readonly kind: "SUBFLOW_PROPOSE";
      readonly term: number;
      readonly clientId: string;
      readonly reqId: string;
      readonly zoneId: HeaderFooterSlotKey;
      readonly sectionIndex?: number;
      readonly baseVersion: number;
      readonly steps: readonly Step[];
    }
  | {
      readonly kind: "SUBFLOW_COMMIT";
      readonly term: number;
      readonly zoneId: HeaderFooterSlotKey;
      readonly sectionIndex?: number;
      readonly envelopes: readonly WireStepEnvelope[];
    };

export interface BroadcastMessageBus {
  publish(msg: BroadcastWireMessage): void;
  subscribe(listener: (msg: BroadcastWireMessage) => void): () => void;
}

export interface LeaderLeaseProvider {
  tryAcquire(clientId: string): boolean;
  release(clientId: string): void;
  isHeldBy(clientId: string): boolean;
  onLeaseChange?(listener: (isLeader: boolean) => void): () => void;
}

export interface BroadcastSequencerOptions {
  readonly clientId: string;
  readonly initialState: KernelDocState;
  readonly initialSubflows?: HeaderFooterCatalog;
  readonly initialVersion?: number;
  readonly bus: BroadcastMessageBus;
  readonly lease: LeaderLeaseProvider;
  /** Set to 0 (default) for immediate synchronous election settle in deterministic tests. */
  readonly settleMs?: number;
  /** Maximum number of envelopes retained in leader ring buffer for rebasing & GAP_REQ recovery. */
  readonly maxRetainedSteps?: number;
  /** Start as a late-joining peer (`SYNCING`, sends `JOIN_REQ` immediately). */
  readonly lateJoin?: boolean;
  /** Invoked ONLY by the active leader when a committed version advances. */
  readonly onLeaderPersistDraft?: (
    bundle: CanonicalDocBundle,
    committedVersion: number,
    term: number,
  ) => void;
  /** Invoked when a late-joining or gapped peer hydrates from a leader snapshot. */
  readonly onSnapshotHydrated?: (bundle: CanonicalDocBundle, committedVersion: number) => void;
  /** Optional observer invoked whenever local state updates from remote commits. */
  readonly onStateChanged?: (
    state: KernelDocState,
    selection: CanonicalSelection,
    version: number,
    receiveResult?: CollabReceiveResult,
  ) => void;
}

interface WireSlicePayload {
  readonly content: unknown;
  readonly openStart: unknown;
  readonly openEnd: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Structural validator for a structured-cloned document node coming off `BroadcastChannel`.
 * Containers carry `attrs` + recursive `children`; inline nodes carry `marks` plus either
 * `text` (text node) or `attrs` (inline atom). Rejects prototypes/class instances and malformed
 * payloads instead of trusting a blind cast at the transport boundary.
 */
function isDocNodeShape(value: unknown, depth = 0): value is AnyDocNode {
  if (!isRecord(value) || depth > 64) return false;
  if (typeof value.kind !== "string" || typeof value.id !== "string") return false;
  if ("children" in value) {
    if (!isRecord(value.attrs) || !Array.isArray(value.children)) return false;
    return value.children.every((child) => isDocNodeShape(child, depth + 1));
  }
  if (value.kind === "section_break") {
    return isRecord(value.attrs) && isRecord(value.attrs.sectionProps);
  }
  if (!Array.isArray(value.marks)) return false;
  if (value.marks.some((mark) => !isValidMark(mark))) return false;
  if (typeof value.text === "string") return true;
  return isRecord(value.attrs);
}

function isWireStepEnvelopeShape(value: unknown): value is WireStepEnvelope {
  if (!isRecord(value)) return false;
  if (!isFiniteNumber(value.version) || typeof value.clientId !== "string") return false;
  return isRecord(value.step) && typeof value.step.kind === "string";
}

function isWireEnvelopeArray(value: unknown): value is readonly WireStepEnvelope[] {
  return Array.isArray(value) && value.every(isWireStepEnvelopeShape);
}

function isStepArray(value: unknown): value is readonly Step[] {
  return Array.isArray(value) && value.every((s) => isRecord(s) && typeof s.kind === "string");
}

/**
 * Runtime discriminator check for messages received from a structured-clone bus.
 * Rejects anything that is not a well-formed `BroadcastWireMessage` variant.
 */
export function isBroadcastWireMessage(value: unknown): value is BroadcastWireMessage {
  if (!isRecord(value) || typeof value.kind !== "string" || !isFiniteNumber(value.term)) {
    return false;
  }
  switch (value.kind) {
    case "LEADER_CLAIM":
      return typeof value.leaderId === "string" && isFiniteNumber(value.knownVersion);
    case "PEER_STATE":
      return (
        typeof value.peerId === "string" &&
        isFiniteNumber(value.committedVersion) &&
        typeof value.canonicalJson === "string"
      );
    case "LEADER_READY":
      return typeof value.leaderId === "string" && isFiniteNumber(value.committedVersion);
    case "PROPOSE":
      return (
        typeof value.clientId === "string" &&
        typeof value.reqId === "string" &&
        isFiniteNumber(value.baseVersion) &&
        isStepArray(value.steps)
      );
    case "COMMIT":
      return isWireEnvelopeArray(value.envelopes);
    case "JOIN_REQ":
      return typeof value.clientId === "string";
    case "SNAPSHOT":
      return (
        typeof value.leaderId === "string" &&
        typeof value.targetClientId === "string" &&
        isFiniteNumber(value.committedVersion) &&
        typeof value.canonicalJson === "string"
      );
    case "GAP_REQ":
      return typeof value.clientId === "string" && isFiniteNumber(value.fromVersion);
    case "SUBFLOW_PROPOSE":
      return (
        typeof value.clientId === "string" &&
        typeof value.reqId === "string" &&
        typeof value.zoneId === "string" &&
        isFiniteNumber(value.baseVersion) &&
        isStepArray(value.steps)
      );
    case "SUBFLOW_COMMIT":
      return typeof value.zoneId === "string" && isWireEnvelopeArray(value.envelopes);
    default:
      return false;
  }
}

function readWireSlicePayload(value: object): WireSlicePayload | null {
  if (!("content" in value) || !("openStart" in value) || !("openEnd" in value)) return null;
  return {
    content: value.content,
    openStart: value.openStart,
    openEnd: value.openEnd,
  };
}

function reviveWireSlice(raw: unknown): Slice | null {
  if (!isRecord(raw)) return null;
  const payload = readWireSlicePayload(raw);
  if (!payload) return null;
  if (!Array.isArray(payload.content)) return null;
  if (typeof payload.openStart !== "number" || typeof payload.openEnd !== "number") return null;
  if (!Number.isInteger(payload.openStart) || !Number.isInteger(payload.openEnd)) return null;
  const content: AnyDocNode[] = [];
  for (const item of payload.content) {
    if (!isDocNodeShape(item)) return null;
    content.push(item);
  }
  return new Slice(content, payload.openStart, payload.openEnd);
}

/**
 * `BroadcastChannel` structured-clones wire messages, which strips the `Slice` class prototype from
 * `replace` steps. Rebuild a real `Slice` instance from the plain payload before applying the step.
 */
function rehydrateWireStep(step: Step): Step {
  if (step.kind === "replace" && !(step.slice instanceof Slice)) {
    const revived = reviveWireSlice(step.slice);
    if (revived) return { ...step, slice: revived };
  }
  return step;
}

function rehydrateWireEnvelopes(
  envelopes: readonly WireStepEnvelope[],
): readonly WireStepEnvelope[] {
  let changed = false;
  const out = envelopes.map((env) => {
    const nextStep = rehydrateWireStep(env.step);
    if (nextStep !== env.step) {
      changed = true;
      return { ...env, step: nextStep };
    }
    return env;
  });
  return changed ? out : envelopes;
}

interface PendingProposalRecord {
  readonly reqId: string;
  readonly clientId: string;
  readonly baseVersion: number;
  readonly steps: readonly Step[];
}

interface SubflowZoneSequencerState {
  collab: CollabClientState;
  doc: DocumentNode;
  leaderDoc: DocumentNode;
  leaderVersion: number;
  retainedLog: WireStepEnvelope[];
}

function subflowMapKey(sectionIndex: number, zoneId: HeaderFooterSlotKey): string {
  return `${sectionIndex}:${zoneId}`;
}

/**
 * Pure ECMAScript deterministic multi-tab OT sequencer & fenced election state machine.
 * Zero DOM/Browser globals — hosts wrap `BroadcastChannel` and Web Locks into `{ bus, lease }`.
 */
export class BroadcastSequencerCore implements CollabTransport {
  public readonly transportId: string;
  public readonly mode = "broadcast_tab" as const;
  public readonly clientId: string;

  private readonly bus: BroadcastMessageBus;
  private readonly lease: LeaderLeaseProvider;
  private readonly settleMs: number;
  private readonly maxRetainedSteps: number;
  private readonly onLeaderPersistDraft?: (
    bundle: CanonicalDocBundle,
    committedVersion: number,
    term: number,
  ) => void;
  private readonly onSnapshotHydrated?: (
    bundle: CanonicalDocBundle,
    committedVersion: number,
  ) => void;
  private readonly onStateChanged?: (
    state: KernelDocState,
    selection: CanonicalSelection,
    version: number,
    receiveResult?: CollabReceiveResult,
  ) => void;

  private readonly unsubscribeBus: () => void;
  private readonly unsubscribeLease?: () => void;
  private readonly commitListeners = new Set<(envelopes: readonly WireStepEnvelope[]) => void>();
  private readonly subflowCommitListeners = new Set<
    (
      zoneId: HeaderFooterSlotKey,
      sectionIndex: number,
      envelopes: readonly WireStepEnvelope[],
      doc: DocumentNode,
      version: number,
    ) => void
  >();
  private readonly snapshotListeners = new Set<
    (bundle: CanonicalDocBundle, committedVersion: number) => void
  >();
  private readonly leaderReadyListeners = new Set<() => void>();

  // Client replica state
  private doc: DocumentNode;
  private annotations: AnnotationTable;
  private subflows?: HeaderFooterCatalog;
  private readonly subflowZones = new Map<string, SubflowZoneSequencerState>();
  private selection: CanonicalSelection;
  private collab: CollabClientState;
  private nodeMode: SequencerNodeMode = "LIVE";
  private disposed = false;

  // Fenced election state
  private maxSeenTerm = 0;
  private activeLeaderId: string | null = null;
  private isLeader = false;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private bestCandidateState: { version: number; canonicalJson: string } | null = null;

  // Leader-only sequencer state
  private leaderCanonicalState: KernelDocState;
  private leaderCommittedVersion = 0;
  private retainedLog: WireStepEnvelope[] = [];
  private readonly seenProposalKeys = new Set<string>();
  private readonly seenProposalOrder: string[] = [];

  // Late-join & gap recovery state
  private syncBuffer: WireStepEnvelope[] = [];
  private pendingProposals = new Map<string, PendingProposalRecord>();
  private nextReqSeq = 1;

  public constructor(options: BroadcastSequencerOptions) {
    this.clientId = options.clientId;
    this.transportId = `broadcast:${options.clientId}`;
    this.bus = options.bus;
    this.lease = options.lease;
    this.settleMs = options.settleMs ?? 0;
    this.maxRetainedSteps = options.maxRetainedSteps ?? 500;
    if (options.onLeaderPersistDraft) {
      this.onLeaderPersistDraft = options.onLeaderPersistDraft;
    }
    if (options.onSnapshotHydrated) {
      this.onSnapshotHydrated = options.onSnapshotHydrated;
    }
    if (options.onStateChanged) {
      this.onStateChanged = options.onStateChanged;
    }

    const initVer = options.initialVersion ?? 0;
    this.doc = options.initialState.doc;
    this.annotations = options.initialState.annotations;
    if (options.initialSubflows !== undefined) {
      this.subflows = options.initialSubflows;
    }
    this.selection = commitSelectionWrite(this.doc, { kind: "text", anchor: 0, head: 0 }, "init");
    this.collab = createCollabClientState(this.clientId, initVer);
    this.leaderCanonicalState = options.initialState;
    this.leaderCommittedVersion = initVer;

    this.unsubscribeBus = this.bus.subscribe((msg) => this.handleMessage(msg));
    if (this.lease.onLeaseChange) {
      this.unsubscribeLease = this.lease.onLeaseChange((isOwner) => {
        if (this.disposed) return;
        if (isOwner) {
          this.campaignForLeader();
        } else if (this.isLeader) {
          this.stepDown();
        }
      });
    }

    if (options.lateJoin) {
      this.requestJoin();
    }
  }

  public getMode(): SequencerNodeMode {
    return this.nodeMode;
  }

  public getTerm(): number {
    return this.maxSeenTerm;
  }

  public getActiveLeaderId(): string | null {
    return this.activeLeaderId;
  }

  public getIsLeader(): boolean {
    return this.isLeader;
  }

  public getVersion(): number {
    return this.collab.version;
  }

  public getLeaderCommittedVersion(): number {
    return this.leaderCommittedVersion;
  }

  public getState(): KernelDocState {
    return { doc: this.doc, annotations: this.annotations };
  }

  public getUnconfirmedCount(): number {
    return this.collab.unconfirmed.length;
  }

  public getSelection(): CanonicalSelection {
    return this.selection;
  }

  public onCommit(listener: (envelopes: readonly WireStepEnvelope[]) => void): () => void {
    this.commitListeners.add(listener);
    return () => {
      this.commitListeners.delete(listener);
    };
  }

  public onSubflowCommit(
    listener: (
      zoneId: HeaderFooterSlotKey,
      sectionIndex: number,
      envelopes: readonly WireStepEnvelope[],
      doc: DocumentNode,
      version: number,
    ) => void,
  ): () => void {
    this.subflowCommitListeners.add(listener);
    return () => {
      this.subflowCommitListeners.delete(listener);
    };
  }

  public getSubflows(): HeaderFooterCatalog | undefined {
    return this.subflows;
  }

  public getSubflowZoneVersion(zoneId: HeaderFooterSlotKey, sectionIndex = 0): number {
    return this.subflowZones.get(subflowMapKey(sectionIndex, zoneId))?.collab.version ?? 0;
  }

  public getSubflowZoneDoc(
    zoneId: HeaderFooterSlotKey,
    sectionIndex = 0,
  ): DocumentNode | undefined {
    const tracked = this.subflowZones.get(subflowMapKey(sectionIndex, zoneId));
    if (tracked) return tracked.doc;
    return this.subflows?.sections[sectionIndex]?.slots?.[zoneId];
  }

  private getOrCreateSubflowZone(
    sectionIndex: number,
    zoneId: HeaderFooterSlotKey,
  ): SubflowZoneSequencerState {
    const key = subflowMapKey(sectionIndex, zoneId);
    const existing = this.subflowZones.get(key);
    if (existing) return existing;

    const initialDoc =
      this.subflows?.sections[sectionIndex]?.slots?.[zoneId] ?? createDocument([createParagraph()]);
    const created: SubflowZoneSequencerState = {
      collab: createCollabClientState(this.clientId, 0),
      doc: initialDoc,
      leaderDoc: initialDoc,
      leaderVersion: 0,
      retainedLog: [],
    };
    this.subflowZones.set(key, created);
    return created;
  }

  private writeSubflowCatalogSlot(
    sectionIndex: number,
    zoneId: HeaderFooterSlotKey,
    doc: DocumentNode,
  ): void {
    const prevSections = this.subflows?.sections ?? [];
    const nextSections = [...prevSections];
    while (nextSections.length <= sectionIndex) {
      nextSections.push({});
    }
    const target = nextSections[sectionIndex] ?? {};
    nextSections[sectionIndex] = {
      ...target,
      slots: {
        ...target.slots,
        [zoneId]: doc,
      },
    };
    this.subflows = { sections: nextSections };
  }

  /**
   * Applies local L5 atomic steps to a Header/Footer subflow zone and broadcasts
   * them scoped strictly to `(sectionIndex, zoneId)` so body OT offsets are never shifted.
   */
  public applyAndProposeSubflowSteps(
    zoneId: HeaderFooterSlotKey,
    steps: readonly Step[],
    sectionIndex = 0,
  ): void {
    if (this.disposed || steps.length === 0) return;
    const zone = this.getOrCreateSubflowZone(sectionIndex, zoneId);
    const beforeState: KernelDocState = { doc: zone.doc, annotations: [] };
    let working = beforeState;
    for (const step of steps) {
      working = applyStep(working, step);
    }
    const prevVersion = zone.collab.version;
    zone.collab = recordLocalCollabSteps(zone.collab, beforeState, steps);
    zone.doc = working.doc;
    this.writeSubflowCatalogSlot(sectionIndex, zoneId, working.doc);

    const reqId = `${this.clientId}_sf_${this.nextReqSeq}`;
    this.nextReqSeq += 1;
    const msg: Extract<BroadcastWireMessage, { kind: "SUBFLOW_PROPOSE" }> = {
      kind: "SUBFLOW_PROPOSE",
      term: this.maxSeenTerm,
      clientId: this.clientId,
      reqId,
      zoneId,
      sectionIndex,
      baseVersion: prevVersion,
      steps,
    };
    if (this.isLeader && this.nodeMode === "LIVE") {
      this.handleLeaderSubflowProposal(msg);
    } else {
      this.bus.publish(msg);
    }
  }

  private handleLeaderSubflowProposal(
    msg: Extract<BroadcastWireMessage, { kind: "SUBFLOW_PROPOSE" }>,
  ): void {
    if (!this.isLeader || this.nodeMode !== "LIVE") return;
    const sectionIndex = msg.sectionIndex ?? 0;
    const dedupKey = `sf:${sectionIndex}:${msg.zoneId}:${msg.clientId}:${msg.reqId}`;
    if (!this.rememberProposalKey(dedupKey)) return;

    const zone = this.getOrCreateSubflowZone(sectionIndex, msg.zoneId);
    let stepsToApply: readonly Step[] = msg.steps;
    if (msg.baseVersion < zone.leaderVersion) {
      const missing = zone.retainedLog.filter((e) => e.version > msg.baseVersion);
      let frontier = new Mapping();
      for (const env of missing) {
        frontier = frontier.appendMap(getStepMap(env.step));
      }
      let working: KernelDocState = { doc: zone.leaderDoc, annotations: [] };
      const rebased: Step[] = [];
      for (const step of msg.steps) {
        const origMap = getStepMap(step);
        const mapped = rebaseStep(step, frontier, working.doc);
        if (!mapped) {
          frontier = prependRollbackToFrontier(frontier, origMap.invert());
          continue;
        }
        const cand = applyStep(working, mapped);
        if (validateDocumentInvariants(cand.doc, cand.annotations).length > 0) {
          frontier = prependRollbackToFrontier(frontier, origMap.invert());
          continue;
        }
        working = cand;
        rebased.push(mapped);
        frontier = prependRollbackToFrontier(frontier, origMap.invert(), getStepMap(mapped));
      }
      stepsToApply = rebased;
    } else if (msg.baseVersion > zone.leaderVersion) {
      return;
    }

    if (stepsToApply.length === 0) return;
    let candidate: KernelDocState = { doc: zone.leaderDoc, annotations: [] };
    for (const step of stepsToApply) {
      candidate = applyStep(candidate, step);
    }
    if (validateDocumentInvariants(candidate.doc, candidate.annotations).length > 0) {
      return;
    }

    const envelopes: WireStepEnvelope[] = [];
    for (const step of stepsToApply) {
      zone.leaderVersion += 1;
      const env: WireStepEnvelope = {
        version: zone.leaderVersion,
        clientId: msg.clientId,
        step,
      };
      zone.retainedLog.push(env);
      if (zone.retainedLog.length > this.maxRetainedSteps) {
        zone.retainedLog.splice(0, zone.retainedLog.length - this.maxRetainedSteps);
      }
      envelopes.push(env);
    }
    zone.leaderDoc = candidate.doc;
    this.writeSubflowCatalogSlot(sectionIndex, msg.zoneId, candidate.doc);

    if (this.onLeaderPersistDraft) {
      this.onLeaderPersistDraft(
        {
          doc: this.leaderCanonicalState.doc,
          annotations: this.leaderCanonicalState.annotations,
          ...(this.subflows !== undefined ? { subflows: this.subflows } : {}),
        },
        this.leaderCommittedVersion,
        this.maxSeenTerm,
      );
    }

    this.applyIncomingSubflowCommit(sectionIndex, msg.zoneId, envelopes);
    this.bus.publish({
      kind: "SUBFLOW_COMMIT",
      term: this.maxSeenTerm,
      zoneId: msg.zoneId,
      sectionIndex,
      envelopes,
    });
  }

  private applyIncomingSubflowCommit(
    sectionIndex: number,
    zoneId: HeaderFooterSlotKey,
    envelopes: readonly WireStepEnvelope[],
  ): void {
    if (envelopes.length === 0) return;
    const zone = this.getOrCreateSubflowZone(sectionIndex, zoneId);
    const fresh = envelopes.filter((e) => e.version > zone.collab.version);
    if (fresh.length === 0) return;

    const dummySel = commitSelectionWrite(zone.doc, { kind: "text", anchor: 0, head: 0 }, "init");
    const res = receiveAuthoritativeSteps(
      zone.collab,
      { doc: zone.doc, annotations: [] },
      dummySel,
      fresh,
    );
    zone.collab = res.collab;
    zone.doc = res.doc;
    this.writeSubflowCatalogSlot(sectionIndex, zoneId, res.doc);

    for (const listener of this.subflowCommitListeners) {
      listener(zoneId, sectionIndex, fresh, res.doc, res.collab.version);
    }
  }

  public onSnapshot(
    listener: (bundle: CanonicalDocBundle, committedVersion: number) => void,
  ): () => void {
    this.snapshotListeners.add(listener);
    return () => {
      this.snapshotListeners.delete(listener);
    };
  }

  /**
   * Attempts to acquire the leader lease and runs fenced election (`LEADER_CLAIM` -> `PEER_STATE` -> `LEADER_READY`).
   */
  public campaignForLeader(): boolean {
    if (this.disposed) return false;
    if (!this.lease.tryAcquire(this.clientId)) {
      return false;
    }

    this.maxSeenTerm += 1;
    const electionTerm = this.maxSeenTerm;
    this.isLeader = true;
    this.activeLeaderId = this.clientId;
    this.nodeMode = "ELECTING";
    this.bestCandidateState = {
      version: Math.max(this.leaderCommittedVersion, this.collab.version),
      canonicalJson: CanonicalJsonCodec.serialize({
        doc: this.doc,
        annotations: this.annotations,
      }),
    };

    this.bus.publish({
      kind: "LEADER_CLAIM",
      term: electionTerm,
      leaderId: this.clientId,
      knownVersion: this.bestCandidateState.version,
    });

    if (this.settleMs <= 0) {
      this.finalizeElection(electionTerm);
    } else {
      if (this.settleTimer !== null) clearTimeout(this.settleTimer);
      this.settleTimer = setTimeout(() => {
        this.settleTimer = null;
        this.finalizeElection(electionTerm);
      }, this.settleMs);
    }
    return true;
  }

  private finalizeElection(electionTerm: number): void {
    if (this.disposed || !this.isLeader || electionTerm !== this.maxSeenTerm) return;

    const best = this.bestCandidateState;
    this.bestCandidateState = null;

    if (best && best.version > this.leaderCommittedVersion) {
      const hydrated = CanonicalJsonCodec.deserialize(best.canonicalJson);
      this.leaderCanonicalState = { doc: hydrated.doc, annotations: hydrated.annotations };
      this.leaderCommittedVersion = best.version;
      this.retainedLog = [];
      this.syncReplicaToSnapshot(hydrated, best.version);
    } else {
      this.leaderCanonicalState = { doc: this.doc, annotations: this.annotations };
      this.leaderCommittedVersion = Math.max(this.leaderCommittedVersion, this.collab.version);
    }

    this.nodeMode = "LIVE";

    // Notify everyone that the new leader is open for traffic
    this.bus.publish({
      kind: "LEADER_READY",
      term: electionTerm,
      leaderId: this.clientId,
      committedVersion: this.leaderCommittedVersion,
    });

    // If this newly promoted leader still has unconfirmed local steps, sequence them now
    this.reproposeUnconfirmedSteps();
    for (const listener of this.leaderReadyListeners) {
      listener();
    }
  }

  public stepDown(): void {
    if (this.settleTimer !== null) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
    this.isLeader = false;
    this.bestCandidateState = null;
    if (this.activeLeaderId === this.clientId) {
      this.activeLeaderId = null;
    }
    if (this.nodeMode === "ELECTING") {
      this.nodeMode = "LIVE";
    }
    this.lease.release(this.clientId);
  }

  /**
   * Transitions this tab into `SYNCING`, buffers incoming `COMMIT`s, and requests a leader `SNAPSHOT`.
   */
  public requestJoin(): void {
    if (this.disposed) return;
    this.nodeMode = "SYNCING";
    this.syncBuffer = [];
    this.bus.publish({
      kind: "JOIN_REQ",
      term: this.maxSeenTerm,
      clientId: this.clientId,
    });
  }

  /**
   * Applies local L5 atomic steps on this tab and proposes them to the active leader.
   */
  public applyAndProposeLocalSteps(
    steps: readonly Step[],
    nextSelection?: CanonicalSelection,
  ): void {
    if (this.disposed || steps.length === 0) return;
    const beforeState: KernelDocState = { doc: this.doc, annotations: this.annotations };
    let working = beforeState;
    let mapping = new Mapping();
    for (const step of steps) {
      working = applyStep(working, step);
      mapping = mapping.appendMap(getStepMap(step));
    }

    const prevVersion = this.collab.version;
    this.collab = recordLocalCollabSteps(this.collab, beforeState, steps);
    this.doc = working.doc;
    this.annotations = working.annotations;
    this.selection = nextSelection ?? mapSelectionThroughMapping(this.doc, this.selection, mapping);

    this.sendSteps({
      baseVersion: prevVersion,
      clientId: this.clientId,
      steps,
    });
  }

  public setSubflows(subflows: HeaderFooterCatalog): void {
    this.subflows = subflows;
  }

  public onLeaderReady(listener: () => void): () => void {
    this.leaderReadyListeners.add(listener);
    return () => this.leaderReadyListeners.delete(listener);
  }

  private dispatchProposal(msg: Extract<BroadcastWireMessage, { kind: "PROPOSE" }>): void {
    if (this.isLeader && this.nodeMode === "LIVE") {
      this.handleLeaderProposal(msg);
    } else {
      this.bus.publish(msg);
    }
  }

  public sendSteps(batch: SendableBatch): void {
    if (this.disposed || batch.steps.length === 0) return;
    const reqId = `${this.clientId}_req_${this.nextReqSeq}`;
    this.nextReqSeq += 1;

    const record: PendingProposalRecord = {
      reqId,
      clientId: batch.clientId,
      baseVersion: batch.baseVersion,
      steps: batch.steps,
    };
    this.pendingProposals.set(reqId, record);

    this.dispatchProposal({
      kind: "PROPOSE",
      term: this.maxSeenTerm,
      clientId: batch.clientId,
      reqId,
      baseVersion: batch.baseVersion,
      steps: batch.steps,
    });
  }

  private reproposeUnconfirmedSteps(): void {
    if (this.collab.unconfirmed.length === 0) return;
    const steps = this.collab.unconfirmed.map((u) => u.step);
    const reqId = `${this.clientId}_reprop_${this.nextReqSeq}`;
    this.nextReqSeq += 1;
    this.dispatchProposal({
      kind: "PROPOSE",
      term: this.maxSeenTerm,
      clientId: this.clientId,
      reqId,
      baseVersion: this.collab.version,
      steps,
    });
  }

  private recordRetainedEnvelope(env: WireStepEnvelope): void {
    this.retainedLog.push(env);
    if (this.retainedLog.length > this.maxRetainedSteps) {
      this.retainedLog.splice(0, this.retainedLog.length - this.maxRetainedSteps);
    }
  }

  private rememberProposalKey(key: string): boolean {
    if (this.seenProposalKeys.has(key)) return false;
    this.seenProposalKeys.add(key);
    this.seenProposalOrder.push(key);
    const maxDedup = this.maxRetainedSteps * 4;
    if (this.seenProposalOrder.length > maxDedup) {
      const oldest = this.seenProposalOrder.shift();
      if (oldest !== undefined) this.seenProposalKeys.delete(oldest);
    }
    return true;
  }

  private handleLeaderProposal(msg: Extract<BroadcastWireMessage, { kind: "PROPOSE" }>): void {
    if (!this.isLeader || this.nodeMode !== "LIVE") return;
    const dedupKey = `${msg.clientId}:${msg.reqId}`;
    if (!this.rememberProposalKey(dedupKey)) {
      return;
    }

    let stepsToApply: readonly Step[] = msg.steps;
    if (msg.baseVersion < this.leaderCommittedVersion) {
      const earliestRetained =
        this.retainedLog.length > 0
          ? this.retainedLog[0]!.version - 1
          : this.leaderCommittedVersion;
      if (msg.baseVersion < earliestRetained) {
        // Proposal base version predates retained ring buffer: send snapshot so peer re-syncs cleanly
        this.sendSnapshotToPeer(msg.clientId);
        return;
      }
      const missing = this.retainedLog.filter((e) => e.version > msg.baseVersion);
      let frontier = new Mapping();
      for (const env of missing) {
        frontier = frontier.appendMap(getStepMap(env.step));
      }
      let working = this.leaderCanonicalState;
      const rebased: Step[] = [];
      for (const step of msg.steps) {
        const origMap = getStepMap(step);
        const mapped = rebaseStep(step, frontier, working.doc);
        if (!mapped) {
          frontier = prependRollbackToFrontier(frontier, origMap.invert());
          continue;
        }
        const cand = applyStep(working, mapped);
        if (validateDocumentInvariants(cand.doc, cand.annotations).length > 0) {
          frontier = prependRollbackToFrontier(frontier, origMap.invert());
          continue;
        }
        working = cand;
        rebased.push(mapped);
        frontier = prependRollbackToFrontier(frontier, origMap.invert(), getStepMap(mapped));
      }
      stepsToApply = rebased;
    } else if (msg.baseVersion > this.leaderCommittedVersion) {
      return;
    }

    if (stepsToApply.length === 0) return;

    let candidate = this.leaderCanonicalState;
    for (const step of stepsToApply) {
      candidate = applyStep(candidate, step);
    }
    if (validateDocumentInvariants(candidate.doc, candidate.annotations).length > 0) {
      return;
    }

    const envelopes: WireStepEnvelope[] = [];
    for (const step of stepsToApply) {
      this.leaderCommittedVersion += 1;
      const env: WireStepEnvelope = {
        version: this.leaderCommittedVersion,
        clientId: msg.clientId,
        step,
      };
      this.recordRetainedEnvelope(env);
      envelopes.push(env);
    }
    this.leaderCanonicalState = candidate;

    // ONLY the active leader persists draft autosaves!
    if (this.onLeaderPersistDraft) {
      this.onLeaderPersistDraft(
        {
          doc: candidate.doc,
          annotations: candidate.annotations,
          ...(this.subflows !== undefined ? { subflows: this.subflows } : {}),
        },
        this.leaderCommittedVersion,
        this.maxSeenTerm,
      );
    }

    const commitMsg: BroadcastWireMessage = {
      kind: "COMMIT",
      term: this.maxSeenTerm,
      envelopes,
    };
    this.applyIncomingCommit(envelopes);
    this.bus.publish(commitMsg);
  }

  private sendSnapshotToPeer(targetClientId: string): void {
    const canonicalJson = CanonicalJsonCodec.serialize({
      doc: this.leaderCanonicalState.doc,
      annotations: this.leaderCanonicalState.annotations,
      ...(this.subflows !== undefined ? { subflows: this.subflows } : {}),
    });
    this.bus.publish({
      kind: "SNAPSHOT",
      term: this.maxSeenTerm,
      leaderId: this.clientId,
      targetClientId,
      committedVersion: this.leaderCommittedVersion,
      canonicalJson,
    });
  }

  private syncReplicaToSnapshot(bundle: CanonicalDocBundle, committedVersion: number): void {
    this.doc = bundle.doc;
    this.annotations = bundle.annotations;
    if (bundle.subflows !== undefined) {
      this.subflows = bundle.subflows;
      this.subflowZones.clear();
    }
    this.collab = createCollabClientState(this.clientId, committedVersion);
    this.selection = commitSelectionWrite(this.doc, { kind: "text", anchor: 0, head: 0 }, "init");
    this.pendingProposals.clear();
    if (this.onSnapshotHydrated) {
      this.onSnapshotHydrated(bundle, committedVersion);
    }
    for (const listener of this.snapshotListeners) {
      listener(bundle, committedVersion);
    }
    if (this.onStateChanged) {
      this.onStateChanged(
        { doc: this.doc, annotations: this.annotations },
        this.selection,
        this.collab.version,
      );
    }
  }

  private applyIncomingCommit(envelopes: readonly WireStepEnvelope[]): void {
    if (envelopes.length === 0) return;

    const fresh = envelopes.filter((e) => e.version > this.collab.version);
    if (fresh.length === 0) return;

    // Detect intermediate gap on live follower -> request GAP_REQ
    const first = fresh[0]!;
    if (!this.isLeader && first.version > this.collab.version + 1) {
      this.bus.publish({
        kind: "GAP_REQ",
        term: this.maxSeenTerm,
        clientId: this.clientId,
        fromVersion: this.collab.version + 1,
      });
      return;
    }

    const res = receiveAuthoritativeSteps(
      this.collab,
      { doc: this.doc, annotations: this.annotations },
      this.selection,
      fresh,
    );
    this.collab = res.collab;
    this.doc = res.doc;
    this.annotations = res.annotations;
    this.selection = res.selection;

    if (this.collab.unconfirmed.length === 0) {
      this.pendingProposals.clear();
    }

    for (const listener of this.commitListeners) {
      listener(fresh);
    }
    if (this.onStateChanged) {
      this.onStateChanged(
        { doc: this.doc, annotations: this.annotations },
        this.selection,
        this.collab.version,
        res,
      );
    }
  }

  private handleMessage(msg: BroadcastWireMessage): void {
    if (this.disposed) return;

    // Late-join requests are always answered by the active LIVE leader regardless of requester's initial term
    if (msg.kind === "JOIN_REQ") {
      if (this.isLeader && this.nodeMode === "LIVE" && msg.clientId !== this.clientId) {
        this.sendSnapshotToPeer(msg.clientId);
      }
      return;
    }

    // Uninitialized joiners (term === 0) must still reach the LIVE leader so they can hydrate / catch up.
    const isUninitializedClientRequest =
      msg.term === 0 && (msg.kind === "GAP_REQ" || msg.kind === "PROPOSE");
    if (msg.term < this.maxSeenTerm && !isUninitializedClientRequest) {
      return;
    }

    if (msg.kind === "LEADER_CLAIM") {
      if (msg.leaderId === this.clientId) return;
      if (msg.term > this.maxSeenTerm) {
        this.maxSeenTerm = msg.term;
        if (this.isLeader) {
          this.stepDown();
        }
      }
      this.activeLeaderId = msg.leaderId;
      // Reply with our current committed version + serialized canonical state so new leader can adopt highest state
      const canonicalJson = CanonicalJsonCodec.serialize({
        doc: this.doc,
        annotations: this.annotations,
        ...(this.subflows !== undefined ? { subflows: this.subflows } : {}),
      });
      this.bus.publish({
        kind: "PEER_STATE",
        term: msg.term,
        peerId: this.clientId,
        committedVersion: this.collab.version,
        canonicalJson,
      });
      return;
    }

    if (msg.kind === "PEER_STATE") {
      if (this.isLeader && this.nodeMode === "ELECTING" && msg.term === this.maxSeenTerm) {
        if (!this.bestCandidateState || msg.committedVersion > this.bestCandidateState.version) {
          this.bestCandidateState = {
            version: msg.committedVersion,
            canonicalJson: msg.canonicalJson,
          };
        }
      }
      return;
    }

    if (msg.kind === "LEADER_READY") {
      if (msg.term > this.maxSeenTerm) {
        this.maxSeenTerm = msg.term;
      }
      this.activeLeaderId = msg.leaderId;
      if (msg.leaderId !== this.clientId) {
        if (this.isLeader) this.stepDown();
        if (this.nodeMode === "SYNCING") {
          // Our earlier JOIN_REQ may have arrived while the leader was still ELECTING.
          this.requestJoin();
        } else if (this.nodeMode === "LIVE") {
          // Re-propose any unconfirmed local steps under the new term
          this.reproposeUnconfirmedSteps();
        }
      }
      for (const listener of this.leaderReadyListeners) {
        listener();
      }
      return;
    }

    if (msg.kind === "PROPOSE") {
      if (this.isLeader && this.nodeMode === "LIVE") {
        this.handleLeaderProposal({ ...msg, steps: msg.steps.map(rehydrateWireStep) });
      }
      return;
    }

    if (msg.kind === "GAP_REQ") {
      if (!this.isLeader || this.nodeMode !== "LIVE") return;
      const earliest =
        this.retainedLog.length > 0
          ? this.retainedLog[0]!.version
          : this.leaderCommittedVersion + 1;
      if (msg.fromVersion < earliest) {
        this.sendSnapshotToPeer(msg.clientId);
      } else {
        const missing = this.retainedLog.filter((e) => e.version >= msg.fromVersion);
        if (missing.length > 0) {
          this.bus.publish({
            kind: "COMMIT",
            term: this.maxSeenTerm,
            envelopes: missing,
          });
        }
      }
      return;
    }

    if (msg.kind === "SNAPSHOT") {
      if (msg.targetClientId !== this.clientId) return;
      if (msg.term > this.maxSeenTerm) this.maxSeenTerm = msg.term;
      this.activeLeaderId = msg.leaderId;
      // Ignore duplicate/stale SNAPSHOT when already LIVE and caught up (prevents wiping unconfirmed local edits).
      if (this.nodeMode === "LIVE" && msg.committedVersion <= this.collab.version) {
        return;
      }
      const hydrated = CanonicalJsonCodec.deserialize(msg.canonicalJson);
      this.nodeMode = "LIVE";
      this.syncReplicaToSnapshot(hydrated, msg.committedVersion);

      const buffered = this.syncBuffer
        .filter((e) => e.version > msg.committedVersion)
        .sort((a, b) => a.version - b.version);
      this.syncBuffer = [];

      // Deduplicate buffered envelopes by version and replay sequentially
      const deduped: WireStepEnvelope[] = [];
      let lastV = msg.committedVersion;
      for (const env of buffered) {
        if (env.version > lastV) {
          deduped.push(env);
          lastV = env.version;
        }
      }
      if (deduped.length > 0) {
        this.applyIncomingCommit(deduped);
      }
      return;
    }

    if (msg.kind === "COMMIT") {
      if (msg.term > this.maxSeenTerm) {
        this.maxSeenTerm = msg.term;
      }
      const hydratedEnvelopes = rehydrateWireEnvelopes(msg.envelopes);
      if (this.nodeMode === "SYNCING") {
        this.syncBuffer.push(...hydratedEnvelopes);
        return;
      }
      this.applyIncomingCommit(hydratedEnvelopes);
      return;
    }

    if (msg.kind === "SUBFLOW_PROPOSE") {
      if (this.isLeader && this.nodeMode === "LIVE") {
        this.handleLeaderSubflowProposal({ ...msg, steps: msg.steps.map(rehydrateWireStep) });
      }
      return;
    }

    if (msg.kind === "SUBFLOW_COMMIT") {
      if (msg.term > this.maxSeenTerm) {
        this.maxSeenTerm = msg.term;
      }
      if (this.nodeMode === "SYNCING") {
        return;
      }
      this.applyIncomingSubflowCommit(
        msg.sectionIndex ?? 0,
        msg.zoneId,
        rehydrateWireEnvelopes(msg.envelopes),
      );
    }
  }

  public dispose(): void {
    this.disposed = true;
    if (this.settleTimer !== null) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
    this.unsubscribeBus();
    this.unsubscribeLease?.();
    if (this.isLeader) {
      this.lease.release(this.clientId);
      this.isLeader = false;
    }
    this.commitListeners.clear();
    this.subflowCommitListeners.clear();
    this.snapshotListeners.clear();
  }
}
