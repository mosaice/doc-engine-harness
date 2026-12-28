import {
  createBrowserBroadcastBus,
  createBrowserLeaderLease,
  createDraftStorageAdapter,
  type DraftStorageAdapter,
  type MountedDocumentEditor,
} from "../host/index.ts";
import { CanonicalJsonCodec } from "../src/adapters/codecs/index.ts";
import {
  BroadcastSequencerCore,
  type BroadcastWireMessage,
  isBroadcastWireMessage,
  type BroadcastMessageBus as SequencerBus,
  type LeaderLeaseProvider as SequencerLease,
} from "../src/adapters/transports/index.ts";
import { type DocumentNode, nodeSize } from "../src/l0-model/index.ts";
import { Slice } from "../src/l5-step/index.ts";
import type { HeaderFooterCatalog, HeaderFooterSlotKey } from "../src/l8-layout/index.ts";

export const DRAFT_STORAGE_KEY = "docengine-editor-draft-v1";
const BROADCAST_CHANNEL_NAME = "docengine-live-room-v1";
const LEADER_LOCK_NAME = "docengine-leader-v1";

export interface LiveSyncStatus {
  readonly active: boolean;
  readonly mode: string;
  readonly clientId: string;
  readonly leaderId: string | null;
  readonly isLeader: boolean;
  readonly hasPeers: boolean;
  readonly term: number;
  readonly version: number;
}

function createSyncLeaseAdapter(
  lockName: string,
  onAfterLeaseChange?: () => void,
): {
  readonly lease: SequencerLease;
  readonly dispose: () => void;
} {
  const raw = createBrowserLeaderLease(lockName);
  let heldByClient: string | null = null;
  let releaseFn: (() => void) | null = null;
  let cancelAttempt: (() => void) | null = null;
  const listeners = new Set<(isLeader: boolean) => void>();

  const notify = (isLeader: boolean): void => {
    for (const listener of listeners) listener(isLeader);
    onAfterLeaseChange?.();
  };

  return {
    lease: {
      tryAcquire(clientId: string): boolean {
        if (heldByClient === clientId) return true;
        if (cancelAttempt) return false;
        cancelAttempt = raw.tryAcquire(
          (release) => {
            heldByClient = clientId;
            releaseFn = release;
            notify(true);
          },
          () => {
            heldByClient = null;
            releaseFn = null;
            cancelAttempt = null;
            notify(false);
          },
        );
        return heldByClient === clientId;
      },
      release(clientId: string): void {
        if (heldByClient !== clientId) return;
        const fn = releaseFn;
        heldByClient = null;
        releaseFn = null;
        cancelAttempt = null;
        fn?.();
      },
      isHeldBy(clientId: string): boolean {
        return heldByClient === clientId;
      },
      onLeaseChange(listener: (isLeader: boolean) => void): () => void {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    dispose(): void {
      const fn = releaseFn;
      const cancel = cancelAttempt;
      heldByClient = null;
      releaseFn = null;
      cancelAttempt = null;
      fn?.();
      cancel?.();
    },
  };
}

function isMessageFromOtherPeer(msg: BroadcastWireMessage, ownClientId: string): boolean {
  switch (msg.kind) {
    case "LEADER_CLAIM":
    case "LEADER_READY":
    case "SNAPSHOT":
      return msg.leaderId !== ownClientId;
    case "PEER_STATE":
      return msg.peerId !== ownClientId;
    case "PROPOSE":
    case "JOIN_REQ":
    case "GAP_REQ":
    case "SUBFLOW_PROPOSE":
      return msg.clientId !== ownClientId;
    case "COMMIT":
    case "SUBFLOW_COMMIT":
      return msg.envelopes.some((e) => e.clientId !== ownClientId);
  }
}

function createSequencerBusAdapter(
  channelName: string,
  onIncoming?: (msg: BroadcastWireMessage) => void,
): {
  readonly bus: SequencerBus;
  readonly close: () => void;
} {
  const raw = createBrowserBroadcastBus(channelName);
  return {
    bus: {
      publish(msg: BroadcastWireMessage): void {
        raw.postMessage(msg);
      },
      subscribe(listener: (msg: BroadcastWireMessage) => void): () => void {
        return raw.subscribe((incoming) => {
          // Structured-clone boundary: never trust the wire payload shape blindly.
          if (isBroadcastWireMessage(incoming)) {
            onIncoming?.(incoming);
            listener(incoming);
          }
        });
      },
    },
    close(): void {
      raw.close();
    },
  };
}

/**
 * Multi-tab live sync & local draft persistence controller.
 * Wires `BroadcastSequencerCore` + browser `BroadcastChannel` + Web Locks lease
 * without leaking transport details into React view components.
 */
export class LiveSyncController {
  public readonly clientId: string;
  private readonly draftAdapter: DraftStorageAdapter;
  private editor: MountedDocumentEditor | null = null;
  private isTimeTravelReadOnly: () => boolean = () => false;
  private onSnapshotApplied: (version: number) => void = () => {};

  private syncActive = false;
  private hasPeers = false;
  private batchInFlight = false;
  private sequencer: BroadcastSequencerCore | null = null;
  private busAdapter: ReturnType<typeof createSequencerBusAdapter> | null = null;
  private leaseAdapter: ReturnType<typeof createSyncLeaseAdapter> | null = null;
  private unsubCommit: (() => void) | null = null;
  private unsubSubflowCommit: (() => void) | null = null;
  private unsubSnap: (() => void) | null = null;
  private unsubReady: (() => void) | null = null;
  private readonly lastSyncedSubflowJson = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private cachedStatus: LiveSyncStatus;

  public constructor(clientId?: string, draftAdapter?: DraftStorageAdapter) {
    this.clientId = clientId ?? `tab_${Math.random().toString(36).slice(2, 8)}`;
    this.draftAdapter =
      draftAdapter ??
      createDraftStorageAdapter(typeof window !== "undefined" ? window.localStorage : undefined);
    this.cachedStatus = this.computeStatus();
  }

  public bindEditor(
    editor: MountedDocumentEditor,
    hooks: {
      readonly isTimeTravelReadOnly: () => boolean;
      readonly onSnapshotApplied: (version: number) => void;
    },
  ): void {
    this.editor = editor;
    this.isTimeTravelReadOnly = hooks.isTimeTravelReadOnly;
    this.onSnapshotApplied = hooks.onSnapshotApplied;
  }

  public getDraftStorage(): DraftStorageAdapter {
    return this.draftAdapter;
  }

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getStatus = (): LiveSyncStatus => this.cachedStatus;

  private emit(): void {
    this.cachedStatus = this.computeStatus();
    for (const listener of this.listeners) {
      listener();
    }
  }

  private computeStatus(): LiveSyncStatus {
    if (!this.syncActive || !this.sequencer) {
      return {
        active: false,
        mode: "standalone",
        clientId: this.clientId,
        leaderId: null,
        isLeader: false,
        hasPeers: false,
        term: 0,
        version: this.editor ? this.editor.getEngine().getCollabState().version : 0,
      };
    }
    return {
      active: true,
      mode: this.sequencer.getMode(),
      clientId: this.clientId,
      leaderId: this.sequencer.getActiveLeaderId(),
      isLeader: this.sequencer.getIsLeader(),
      hasPeers: this.hasPeers,
      term: this.sequencer.getTerm(),
      version: this.sequencer.getVersion(),
    };
  }

  public persistDraftIfAllowed(): void {
    if (!this.editor || this.isTimeTravelReadOnly()) return;
    if (this.syncActive && this.sequencer && !this.sequencer.getIsLeader()) {
      return;
    }
    try {
      const state = this.editor.getEngine().getState();
      const subflows = this.editor.getSubflowManager().getCatalog();
      this.sequencer?.setSubflows(subflows);
      const json = CanonicalJsonCodec.serialize({
        doc: state.doc,
        annotations: state.annotations,
        subflows,
      });
      this.draftAdapter.set(DRAFT_STORAGE_KEY, json);
    } catch {
      // Ignore storage quota errors in restricted browser contexts.
    }
  }

  public clearDraft(): void {
    this.draftAdapter.clear(DRAFT_STORAGE_KEY);
  }

  public drainLocalBatches(): void {
    if (!this.editor || !this.syncActive || !this.sequencer || this.isTimeTravelReadOnly()) {
      return;
    }
    if (this.batchInFlight) return;
    if (this.sequencer.getMode() !== "LIVE") return;
    if (!this.sequencer.getIsLeader() && this.sequencer.getActiveLeaderId() === null) return;

    const batch = this.editor.getEngine().flushSendableCollabBatch();
    if (batch && batch.steps.length > 0) {
      this.batchInFlight = true;
      this.sequencer.setSubflows(this.editor.getSubflowManager().getCatalog());
      this.sequencer.sendSteps(batch);
    }
    this.emit();
  }

  private syncActiveSubflowIfChanged(): void {
    if (!this.editor || !this.syncActive || !this.sequencer || this.isTimeTravelReadOnly()) {
      return;
    }
    if (this.sequencer.getMode() !== "LIVE") return;
    const active = this.editor.getSubflowManager().getActiveSession();
    if (!active) return;
    const key = `${active.ownerSectionIndex}:${active.slotKey}`;
    const nextDoc = active.state.doc;
    const nextJson = JSON.stringify(nextDoc.children);
    if (this.lastSyncedSubflowJson.get(key) === nextJson) return;

    const prevDoc: DocumentNode | undefined = this.sequencer.getSubflowZoneDoc(
      active.slotKey,
      active.ownerSectionIndex,
    );
    const prevEnd = prevDoc ? prevDoc.children.reduce((sum, b) => sum + nodeSize(b), 0) : 2;
    this.lastSyncedSubflowJson.set(key, nextJson);
    this.sequencer.applyAndProposeSubflowSteps(
      active.slotKey,
      [
        {
          kind: "replace",
          from: 0,
          to: prevEnd,
          slice: new Slice(nextDoc.children, 0, 0),
        },
      ],
      active.ownerSectionIndex,
    );
  }

  public onEditorChanged(): void {
    this.drainLocalBatches();
    this.syncActiveSubflowIfChanged();
    this.persistDraftIfAllowed();
    this.emit();
  }

  public start(): void {
    this.stop();
    if (!this.editor) return;
    const editor = this.editor;
    const engine = editor.getEngine();
    const state = engine.getState();
    const subflows = editor.getSubflowManager().getCatalog();

    this.busAdapter = createSequencerBusAdapter(BROADCAST_CHANNEL_NAME, (msg) => {
      if (!this.hasPeers && isMessageFromOtherPeer(msg, this.clientId)) {
        this.hasPeers = true;
        this.emit();
      }
    });
    this.leaseAdapter = createSyncLeaseAdapter(LEADER_LOCK_NAME, () => {
      this.emit();
    });

    this.sequencer = new BroadcastSequencerCore({
      clientId: this.clientId,
      initialState: { doc: state.doc, annotations: state.annotations },
      initialSubflows: subflows,
      initialVersion: engine.getCollabState().version,
      bus: this.busAdapter.bus,
      lease: this.leaseAdapter.lease,
      settleMs: 120,
      onLeaderPersistDraft: (bundle) => {
        try {
          this.draftAdapter.set(DRAFT_STORAGE_KEY, CanonicalJsonCodec.serialize(bundle));
        } catch {
          // Ignore storage errors
        }
      },
    });

    this.unsubCommit = this.sequencer.onCommit((envelopes) => {
      const containsOwnAck = envelopes.some((e) => e.clientId === this.clientId);
      if (envelopes.length > 0) {
        // Route remote OT through the host queue: applied immediately when live, but buffered
        // while read-only time-travel scrubbing so historical preview is never mutated and the
        // remote steps replay on Return-to-Live (no divergence / data loss).
        editor.enqueueRemoteSyncPacket(() => {
          engine.receiveRemoteCollabSteps(envelopes);
          editor.getSubflowManager().setHostDocument(engine.getState().doc);
        });
      }
      if (containsOwnAck) {
        this.batchInFlight = false;
      }
      this.drainLocalBatches();
      this.emit();
    });

    this.unsubSubflowCommit = this.sequencer.onSubflowCommit(
      (zoneId: HeaderFooterSlotKey, sectionIndex: number, envelopes, doc: DocumentNode) => {
        const key = `${sectionIndex}:${zoneId}`;
        this.lastSyncedSubflowJson.set(key, JSON.stringify(doc.children));
        const subflowMgr = editor.getSubflowManager();
        const active = subflowMgr.getActiveSession();
        const onlyOwnEcho =
          envelopes.length > 0 && envelopes.every((e) => e.clientId === this.clientId);
        if (
          onlyOwnEcho &&
          active?.ownerSectionIndex === sectionIndex &&
          active.slotKey === zoneId
        ) {
          this.emit();
          return;
        }
        editor.enqueueRemoteSyncPacket(() => {
          const prevCatalog = subflowMgr.getCatalog();
          const nextSections = prevCatalog.sections.slice();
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
          const nextCatalog: HeaderFooterCatalog = {
            ...(prevCatalog.oddAndEvenPages !== undefined
              ? { oddAndEvenPages: prevCatalog.oddAndEvenPages }
              : {}),
            sections: nextSections,
          };
          subflowMgr.loadHostState(engine.getState().doc, nextCatalog);
        });
        this.emit();
      },
    );

    this.unsubSnap = this.sequencer.onSnapshot((bundle, version) => {
      this.batchInFlight = false;
      editor.enqueueRemoteSyncPacket(() => {
        editor.loadDocument(bundle, version);
      });
      this.onSnapshotApplied(version);
      this.drainLocalBatches();
      this.emit();
    });

    this.unsubReady = this.sequencer.onLeaderReady(() => {
      this.batchInFlight = false;
      this.drainLocalBatches();
      this.emit();
    });

    this.syncActive = true;
    const acquiredImmediately = this.sequencer.campaignForLeader();
    if (!acquiredImmediately) {
      this.sequencer.requestJoin();
    }
    this.emit();
  }

  public stop(): void {
    this.syncActive = false;
    this.hasPeers = false;
    this.batchInFlight = false;
    this.unsubCommit?.();
    this.unsubCommit = null;
    this.unsubSubflowCommit?.();
    this.unsubSubflowCommit = null;
    this.lastSyncedSubflowJson.clear();
    this.unsubSnap?.();
    this.unsubSnap = null;
    this.unsubReady?.();
    this.unsubReady = null;
    this.sequencer?.dispose();
    this.sequencer = null;
    this.busAdapter?.close();
    this.busAdapter = null;
    this.leaseAdapter?.dispose();
    this.leaseAdapter = null;
    this.emit();
  }

  public toggle(): boolean {
    if (this.syncActive) {
      this.stop();
      return false;
    }
    this.start();
    return true;
  }

  public restartIfActive(): void {
    if (this.syncActive) {
      this.start();
    }
  }

  public dispose(): void {
    this.stop();
    this.listeners.clear();
  }
}
