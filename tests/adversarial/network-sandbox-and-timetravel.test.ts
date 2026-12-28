import { describe, expect, it } from "vitest";
import {
  type AnnotationEntry,
  type AnnotationTable,
  contentSize,
  createDocument,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  extractPlainText,
  nodeSize,
  validateDocumentInvariants,
} from "../../src/l0-model/index.ts";
import { DocumentEngineCoordinator } from "../../src/l1-input/index.ts";
import {
  type CanonicalSelection,
  commitSelectionWrite,
  selectionComparisonKey,
} from "../../src/l2-selection/index.ts";
import {
  type AnnotationStep,
  applyStep,
  type MarkStep,
  type ReplaceStep,
  Slice,
} from "../../src/l5-step/index.ts";
import {
  createHistoryState,
  performUndo,
  rebaseHistoryAcrossRemote,
  recordLocalHistoryTransaction,
  sealTopHistoryCoalescing,
} from "../../src/l6-history/index.ts";
import {
  createTimeTravelLog,
  forkTimelineAtCursor,
  recordTimeTravelTransaction,
  scrubToFrame,
  summarizeFrameDiff,
} from "../../src/l6-history/time-travel.ts";
import { CollabNetworkSandbox } from "../../src/l7-collab/network-sandbox.ts";
import {
  createCollabClientState,
  receiveAuthoritativeSteps,
  recordLocalCollabSteps,
} from "../../src/l7-collab/ot-collab.ts";

function makeInsertTextStep(pos: number, text: string): ReplaceStep {
  return {
    kind: "replace",
    from: pos,
    to: pos,
    slice: new Slice([createParagraph([createText(text)])], 1, 1),
  };
}

function makeDeleteStep(from: number, to: number): ReplaceStep {
  return {
    kind: "replace",
    from,
    to,
    slice: Slice.EMPTY,
  };
}

describe("L7 CollabNetworkSandbox (Adversarial)", () => {
  it("handles manual out-of-order delivery (B delivered before A) with automatic rebase and 100% convergence", () => {
    const initialDoc = createDocument([createParagraph([createText("Hello World")])]);
    const sandbox = new CollabNetworkSandbox({ doc: initialDoc, annotations: [] });

    // Client A inserts " [A]" at the end of "Hello World" (pos 12)
    const resA = sandbox.applyLocalSteps("client_A", [makeInsertTextStep(12, " [A]")]);
    // Client B inserts "[B] " at the start of "Hello World" (pos 1)
    const resB = sandbox.applyLocalSteps("client_B", [makeInsertTextStep(1, "[B] ")]);

    expect(resA.stagedPacket).not.toBeNull();
    expect(resB.stagedPacket).not.toBeNull();

    // Inspect Outbound Flight Queue before any delivery: 2 packets in flight, server still at v0
    const outbound = sandbox.getOutboundQueue();
    expect(outbound).toHaveLength(2);
    expect(outbound[0]!.clientId).toBe("client_A");
    expect(outbound[1]!.clientId).toBe("client_B");
    expect(sandbox.getServerVersion()).toBe(0);

    const preReport = sandbox.inspectConvergence();
    expect(preReport.isQuiescent).toBe(false);
    expect(preReport.allOnlineConverged).toBe(false);

    // Deliver B BEFORE A (out-of-order!)
    const deliverB = sandbox.deliverOutboundPacketToServer(resB.stagedPacket!.packetId);
    expect(deliverB.status).toBe("accepted");
    expect(deliverB.rebasedBeforeAccept).toBe(false);
    expect(deliverB.serverVersion).toBe(1);

    // Now deliver A's stale baseVersion=0 packet: triggers wire-side OT rebase without draining client_A's downlink
    const deliverA = sandbox.deliverOutboundPacketToServer(resA.stagedPacket!.packetId);
    expect(deliverA.status).toBe("accepted");
    expect(deliverA.rebasedBeforeAccept).toBe(true);
    expect(deliverA.serverVersion).toBe(2);
    expect(deliverA.receiveResults).toHaveLength(0);

    // Drain remaining inbound downlink envelopes to both peers (both receive v1 and v2)
    const inA = sandbox.deliverInboundToClient("client_A");
    const inB = sandbox.deliverInboundToClient("client_B");
    expect(inA.deliveredCount).toBe(2);
    expect(inB.deliveredCount).toBe(2);
    expect(inB.receiveResult).not.toBeNull();

    const finalReport = sandbox.inspectConvergence();
    expect(finalReport.isQuiescent).toBe(true);
    expect(finalReport.allOnlineConverged).toBe(true);
    expect(finalReport.serverPlainText).toBe("[B] Hello World [A]");
    expect(finalReport.serverInvariantIssues).toHaveLength(0);
    for (const summary of finalReport.perClientSummary) {
      expect(summary.convergedWithServer).toBe(true);
      expect(summary.plainText).toBe("[B] Hello World [A]");
      expect(summary.invariantIssues).toHaveLength(0);
    }
  });

  it("accumulates 5 offline edits + local undo while peer edits online, then converges & preserves selective undo", () => {
    const initialDoc = createDocument([createParagraph([createText("Base")])]);
    const sandbox = new CollabNetworkSandbox({ doc: initialDoc, annotations: [] });

    let historyA = createHistoryState();

    // Go offline on Client A
    const offRes = sandbox.setClientOnline("client_A", false);
    expect(offRes.peer.online).toBe(false);
    expect(offRes.stagedPacket).toBeNull();

    // Client A performs 5 offline edits (passing explicit historyEntryId = historyA.nextEntryId)
    for (let i = 1; i <= 5; i += 1) {
      const peerA = sandbox.getPeer("client_A");
      const endPos = contentSize(peerA.doc) - 1;
      const step = makeInsertTextStep(endPos, `-A${i}`);
      const nextHistoryId = historyA.nextEntryId;
      const beforeDocState = { doc: peerA.doc, annotations: peerA.annotations };
      const applied = sandbox.applyLocalSteps("client_A", [step], undefined, nextHistoryId);
      // Offline peer MUST NOT stage outbound packets
      expect(applied.stagedPacket).toBeNull();
      historyA = recordLocalHistoryTransaction(
        historyA,
        beforeDocState,
        peerA.selection,
        applied.peer.selection,
        [step],
        `insert_A${i}`,
        false,
      );
    }

    expect(sandbox.getOutboundQueue()).toHaveLength(0);
    expect(extractPlainText(sandbox.getPeer("client_A").doc)).toBe("Base-A1-A2-A3-A4-A5");

    // Client A performs a local Undo while still offline (undoes "-A5")
    const beforeUndoA = sandbox.getPeer("client_A");
    const undoPop = performUndo(
      historyA,
      { doc: beforeUndoA.doc, annotations: beforeUndoA.annotations },
      beforeUndoA.selection,
      false,
    );
    expect(undoPop.performed).toBe(true);
    historyA = undoPop.history;
    const undoApply = sandbox.applyLocalSteps("client_A", undoPop.appliedSteps, undoPop.selection);
    expect(undoApply.stagedPacket).toBeNull();
    expect(extractPlainText(sandbox.getPeer("client_A").doc)).toBe("Base-A1-A2-A3-A4");

    // Meanwhile, Client B (online) edits the beginning of the document and delivers to server
    sandbox.applyLocalSteps("client_B", [makeInsertTextStep(1, "B1:")]);
    sandbox.applyLocalSteps("client_B", [makeInsertTextStep(4, "B2:")]);
    const bOut = sandbox.deliverNextOutboundForClient("client_B");
    expect(bOut?.status).toBe("accepted");
    sandbox.deliverInboundToClient("client_B");

    // Attempting to deliver inbound to offline Client A must skip without mutating A
    const skippedIn = sandbox.deliverInboundToClient("client_A");
    expect(skippedIn.skippedOffline).toBe(true);
    expect(skippedIn.deliveredCount).toBe(0);
    expect(extractPlainText(sandbox.getPeer("client_A").doc)).toBe("Base-A1-A2-A3-A4");

    // Reconnect Client A and flush all queues to quiescence
    const reconnectRes = sandbox.setClientOnline("client_A", true);
    expect(reconnectRes.peer.online).toBe(true);
    expect(reconnectRes.stagedPacket).not.toBeNull();

    const flush = sandbox.flushAllQueuesToQuiescence();
    expect(flush.convergence.isQuiescent).toBe(true);
    expect(flush.convergence.allOnlineConverged).toBe(true);
    expect(flush.convergence.serverPlainText).toBe("B1:B2:Base-A1-A2-A3-A4");

    // Rebase Client A's L6 HistoryState using the CollabReceiveResults collected during flush
    const aReceives = flush.receiveResultsByClient.get("client_A") ?? [];
    expect(aReceives.length).toBeGreaterThan(0);
    for (const r of aReceives) {
      historyA = rebaseHistoryAcrossRemote(
        historyA,
        r.remoteOnlyMappingAtBase,
        r.rebasedHistoryIdsInvolved,
        r.rebasedByHistoryId,
      );
    }

    // Selective Undo on Client A: undoes ONLY "-A4", preserving 100% of Client B's "B1:B2:" prefix!
    const afterSyncA = sandbox.getPeer("client_A");
    const selectiveUndo = performUndo(
      historyA,
      { doc: afterSyncA.doc, annotations: afterSyncA.annotations },
      afterSyncA.selection,
      true,
    );
    expect(selectiveUndo.performed).toBe(true);
    expect(extractPlainText(selectiveUndo.doc)).toBe("B1:B2:Base-A1-A2-A3");

    // Broadcast Client A's selective undo and confirm convergence again
    sandbox.applyLocalSteps("client_A", selectiveUndo.appliedSteps, selectiveUndo.selection);
    const postUndoFlush = sandbox.flushAllQueuesToQuiescence();
    expect(postUndoFlush.convergence.allOnlineConverged).toBe(true);
    expect(postUndoFlush.convergence.serverPlainText).toBe("B1:B2:Base-A1-A2-A3");
  });

  it("fails closed on schema_invalid packets without corrupting server or broadcasting", () => {
    const initialDoc = createDocument([createParagraph([createText("Safe")])]);
    const sandbox = new CollabNetworkSandbox({ doc: initialDoc, annotations: [] });

    // Orphaned comment annotation without a matching `comment_ref` atom violates `COMMENT_ORPHAN_WITHOUT_REF`
    const orphanComment: AnnotationStep = {
      kind: "annotation",
      action: "upsert",
      entry: {
        id: "cmt_orphan",
        kind: "comment",
        start: 1,
        end: 5,
        startAssoc: -1,
        endAssoc: 1,
        text: "invalid without ref",
      },
    };
    const staged = sandbox.applyLocalSteps("client_A", [orphanComment]);
    expect(staged.stagedPacket).not.toBeNull();

    const delivery = sandbox.deliverOutboundPacketToServer(staged.stagedPacket!.packetId);
    expect(delivery.status).toBe("rejected_schema_invalid");
    expect(delivery.acceptedEnvelopes).toHaveLength(0);
    expect(sandbox.getServerVersion()).toBe(0);
    expect(
      validateDocumentInvariants(
        sandbox.getServerState().doc,
        sandbox.getServerState().annotations,
      ),
    ).toHaveLength(0);
    expect(sandbox.getInboundQueue("client_A")).toHaveLength(0);
    expect(sandbox.getInboundQueue("client_B")).toHaveLength(0);
  });

  it("supports 3 peers with partial inbound delivery and coordinator composition", () => {
    const initialDoc = createDocument([createParagraph([createText("Alpha")])]);
    const sandbox = new CollabNetworkSandbox({ doc: initialDoc, annotations: [] }, [
      "client_A",
      "client_B",
      "client_C",
    ]);

    const coordA = new DocumentEngineCoordinator(initialDoc, [], "client_A");
    coordA.setSelection({ kind: "text", anchor: 6, head: 6 });
    const cmdOut = coordA.dispatchCommand("insert_text", { text: " Beta" });
    expect(cmdOut.status).toBe("executed");
    if (cmdOut.status === "executed") {
      sandbox.applyLocalSteps(
        "client_A",
        cmdOut.transaction.steps,
        cmdOut.transaction.after.selection,
      );
    }

    sandbox.applyLocalSteps("client_B", [makeInsertTextStep(1, "Pre-")]);
    sandbox.applyLocalSteps("client_C", [makeInsertTextStep(6, "!")]);

    // Deliver C, then A, then B (full scramble)
    expect(sandbox.deliverNextOutboundForClient("client_C")?.status).toBe("accepted");
    expect(sandbox.deliverNextOutboundForClient("client_A")?.status).toBe("accepted");
    expect(sandbox.deliverNextOutboundForClient("client_B")?.status).toBe("accepted");

    // Partial inbound delivery (1 envelope at a time) to client_C
    const partial = sandbox.deliverInboundToClient("client_C", 1);
    expect(partial.deliveredCount).toBe(1);
    expect(sandbox.inspectConvergence().isQuiescent).toBe(false);

    const flush = sandbox.flushAllQueuesToQuiescence();
    expect(flush.convergence.isQuiescent).toBe(true);
    expect(flush.convergence.allOnlineConverged).toBe(true);
    expect(flush.convergence.perClientSummary).toHaveLength(3);
  });

  it("D-1: delivering P_A1 after P_B1 commits ONLY P_A1, leaves P_A2 queued & client_A downlink intact, then converges on P_A2", () => {
    const initialDoc = createDocument([createParagraph([createText("Hello")])]);
    const sandbox = new CollabNetworkSandbox({ doc: initialDoc, annotations: [] });

    // Client A stages P_A1 (" A1") and P_A2 (" A2") separately
    const resA1 = sandbox.applyLocalSteps("client_A", [makeInsertTextStep(6, " A1")]);
    const resA2 = sandbox.applyLocalSteps("client_A", [makeInsertTextStep(9, " A2")]);
    // Client B stages P_B1 ("B1 ")
    const resB1 = sandbox.applyLocalSteps("client_B", [makeInsertTextStep(1, "B1 ")]);

    expect(resA1.stagedPacket).not.toBeNull();
    expect(resA2.stagedPacket).not.toBeNull();
    expect(resB1.stagedPacket).not.toBeNull();
    expect(sandbox.getOutboundQueue()).toHaveLength(3);

    // 1. Deliver P_B1 first -> server v1 = "B1 Hello"
    const delB1 = sandbox.deliverOutboundPacketToServer(resB1.stagedPacket!.packetId);
    expect(delB1.status).toBe("accepted");
    expect(extractPlainText(sandbox.getServerState().doc)).toBe("B1 Hello");
    expect(sandbox.getInboundQueue("client_A")).toHaveLength(1);

    // 2. Deliver P_A1 -> MUST commit ONLY P_A1 ("B1 Hello A1"), leave P_A2 queued, and NOT drain client_A's inboundQueue!
    const delA1 = sandbox.deliverOutboundPacketToServer(resA1.stagedPacket!.packetId);
    expect(delA1.status).toBe("accepted");
    expect(delA1.rebasedBeforeAccept).toBe(true);
    expect(extractPlainText(sandbox.getServerState().doc)).toBe("B1 Hello A1");
    expect(sandbox.getOutboundQueue().map((p) => p.packetId)).toEqual([
      resA2.stagedPacket!.packetId,
    ]);
    // client_A's downlink queue was NOT silently drained: it now holds both B1 (v1) and A1' (v2)
    expect(sandbox.getInboundQueue("client_A")).toHaveLength(2);
    expect(sandbox.getPeer("client_A").collab.version).toBe(0);

    // 3. Deliver P_A2 and flush all queues -> 100% convergence to "B1 Hello A1 A2"
    const delA2 = sandbox.deliverOutboundPacketToServer(resA2.stagedPacket!.packetId);
    expect(delA2.status).toBe("accepted");
    expect(extractPlainText(sandbox.getServerState().doc)).toBe("B1 Hello A1 A2");

    const flush = sandbox.flushAllQueuesToQuiescence();
    expect(flush.convergence.isQuiescent).toBe(true);
    expect(flush.convergence.allOnlineConverged).toBe(true);
    expect(flush.convergence.serverPlainText).toBe("B1 Hello A1 A2");
  });

  it("D-2: coalesced typing + OT rebase preserves all coalesced steps in Selective Undo (even when earlier step was confirmed or un-retagged)", () => {
    const initialDoc = createDocument([createParagraph([createText("Base")])]);
    const sandbox = new CollabNetworkSandbox({ doc: initialDoc, annotations: [] });
    let historyA = createHistoryState();

    // A types "X" (coalescable=true) -> entryId 1
    {
      const peerA = sandbox.getPeer("client_A");
      const stepX = makeInsertTextStep(5, "X");
      const nextId = historyA.nextEntryId;
      const applied = sandbox.applyLocalSteps("client_A", [stepX], undefined, nextId);
      historyA = recordLocalHistoryTransaction(
        historyA,
        { doc: peerA.doc, annotations: peerA.annotations },
        peerA.selection,
        applied.peer.selection,
        [stepX],
        "insert_text",
        true,
      );
    }

    // A types "Y" (coalescable=true) -> coalesces into entryId 2 (without retagging stepX, simulating confirmed/un-retagged prefix!)
    {
      const peerA = sandbox.getPeer("client_A");
      const stepY = makeInsertTextStep(6, "Y");
      const nextId = historyA.nextEntryId;
      const applied = sandbox.applyLocalSteps("client_A", [stepY], undefined, nextId);
      historyA = recordLocalHistoryTransaction(
        historyA,
        { doc: peerA.doc, annotations: peerA.annotations },
        peerA.selection,
        applied.peer.selection,
        [stepY],
        "insert_text",
        true,
      );
    }

    expect(historyA.undoBranch).toHaveLength(1);
    expect(historyA.undoBranch[0]!.entryId).toBe(2);
    expect(historyA.undoBranch[0]!.inverseSteps).toHaveLength(2);

    // B types "B!" at pos 1 and delivers before A
    const resB = sandbox.applyLocalSteps("client_B", [makeInsertTextStep(1, "B!")]);
    expect(sandbox.deliverOutboundPacketToServer(resB.stagedPacket!.packetId).status).toBe(
      "accepted",
    );

    // Flush all queues to quiescence and rebase A's history
    const flush = sandbox.flushAllQueuesToQuiescence();
    expect(flush.convergence.allOnlineConverged).toBe(true);
    expect(flush.convergence.serverPlainText).toBe("B!BaseXY");

    for (const r of flush.receiveResultsByClient.get("client_A") ?? []) {
      historyA = rebaseHistoryAcrossRemote(
        historyA,
        r.remoteOnlyMappingAtBase,
        r.rebasedHistoryIdsInvolved,
        r.rebasedByHistoryId,
      );
    }

    // Selective Undo on A must remove BOTH "X" and "Y", leaving "B!Base"!
    const syncedA = sandbox.getPeer("client_A");
    const undoRes = performUndo(
      historyA,
      { doc: syncedA.doc, annotations: syncedA.annotations },
      syncedA.selection,
      true,
    );
    expect(undoRes.performed).toBe(true);
    expect(extractPlainText(undoRes.doc)).toBe("B!Base");
  });

  it("D-2b: retagPeerHistoryEntryId + sealTopHistoryCoalescing cleanly separate flushed batches and preserve coalesced Selective Undo", () => {
    const initialDoc = createDocument([createParagraph([createText("Base")])]);
    const sandbox = new CollabNetworkSandbox({ doc: initialDoc, annotations: [] });
    let historyA = createHistoryState();

    // A types "X" (entryId 1) and "Y" (coalesced -> entryId 2) with explicit retagPeerHistoryEntryId
    {
      const peerA = sandbox.getPeer("client_A");
      const stepX = makeInsertTextStep(5, "X");
      const id1 = historyA.nextEntryId;
      const applied = sandbox.applyLocalSteps("client_A", [stepX], undefined, id1);
      historyA = recordLocalHistoryTransaction(
        historyA,
        { doc: peerA.doc, annotations: peerA.annotations },
        peerA.selection,
        applied.peer.selection,
        [stepX],
        "insert_text",
        true,
      );
    }
    {
      const peerA = sandbox.getPeer("client_A");
      const stepY = makeInsertTextStep(6, "Y");
      const prevTopId = historyA.undoBranch[historyA.undoBranch.length - 1]!.entryId;
      const id2 = historyA.nextEntryId;
      const applied = sandbox.applyLocalSteps("client_A", [stepY], undefined, id2);
      historyA = recordLocalHistoryTransaction(
        historyA,
        { doc: peerA.doc, annotations: peerA.annotations },
        peerA.selection,
        applied.peer.selection,
        [stepY],
        "insert_text",
        true,
      );
      sandbox.retagPeerHistoryEntryId("client_A", prevTopId, id2);
      expect(
        sandbox.getPeer("client_A").collab.unconfirmed.every((u) => u.historyEntryId === id2),
      ).toBe(true);
    }

    // Seal top coalescing before a third edit "Z" so "Z" becomes a distinct HistoryItem
    historyA = sealTopHistoryCoalescing(historyA);
    expect(historyA.undoBranch[0]!.coalescable).toBe(false);
    {
      const peerA = sandbox.getPeer("client_A");
      const stepZ = makeInsertTextStep(7, "Z");
      const id3 = historyA.nextEntryId;
      const applied = sandbox.applyLocalSteps("client_A", [stepZ], undefined, id3);
      historyA = recordLocalHistoryTransaction(
        historyA,
        { doc: peerA.doc, annotations: peerA.annotations },
        peerA.selection,
        applied.peer.selection,
        [stepZ],
        "insert_text",
        true,
      );
    }
    expect(historyA.undoBranch).toHaveLength(2);

    // Peer B inserts "B!" concurrently
    const resB = sandbox.applyLocalSteps("client_B", [makeInsertTextStep(1, "B!")]);
    expect(sandbox.deliverOutboundPacketToServer(resB.stagedPacket!.packetId).status).toBe(
      "accepted",
    );

    const flush = sandbox.flushAllQueuesToQuiescence();
    expect(flush.convergence.allOnlineConverged).toBe(true);
    expect(flush.convergence.serverPlainText).toBe("B!BaseXYZ");

    for (const r of flush.receiveResultsByClient.get("client_A") ?? []) {
      historyA = rebaseHistoryAcrossRemote(
        historyA,
        r.remoteOnlyMappingAtBase,
        r.rebasedHistoryIdsInvolved,
        r.rebasedByHistoryId,
      );
    }

    // 1st Undo removes "Z" -> "B!BaseXY"; 2nd Undo removes coalesced "XY" -> "B!Base"
    const a1 = sandbox.getPeer("client_A");
    const u1 = performUndo(
      historyA,
      { doc: a1.doc, annotations: a1.annotations },
      a1.selection,
      true,
    );
    expect(u1.performed).toBe(true);
    expect(extractPlainText(u1.doc)).toBe("B!BaseXY");

    const u2 = performUndo(
      u1.history,
      { doc: u1.doc, annotations: u1.annotations },
      u1.selection,
      true,
    );
    expect(u2.performed).toBe(true);
    expect(extractPlainText(u2.doc)).toBe("B!Base");
  });

  it("Round 3.5: queued same-client packets with mixed baseVersions rebase with valid delta frontier accounting (bookmark survives)", () => {
    const initialDoc = createDocument([
      createParagraph([createText("Alpha Beta Gamma")]),
      createParagraph([createText("Second Sentence")]),
    ]);
    const sandbox = new CollabNetworkSandbox({ doc: initialDoc, annotations: [] }, [
      "client_A",
      "client_B",
      "client_C",
    ]);

    // client_C stages an insert that becomes authoritative v1
    const resC = sandbox.applyLocalSteps("client_C", [makeInsertTextStep(1, "> ")]);
    expect(sandbox.deliverOutboundPacketToServer(resC.stagedPacket!.packetId).status).toBe(
      "accepted",
    );
    expect(sandbox.getServerVersion()).toBe(1);

    // client_B stages a packet at base 0 before receiving C's step
    const resB1 = sandbox.applyLocalSteps("client_B", [makeDeleteStep(1, 2)]);
    expect(resB1.stagedPacket).not.toBeNull();

    // Partial downlink drain: client_B receives only C's envelope, advancing its confirmed version
    const partial = sandbox.deliverInboundToClient("client_B", 1);
    expect(partial.deliveredCount).toBe(1);
    expect(sandbox.getPeer("client_B").collab.version).toBe(1);

    // Two more packets staged at baseVersion 1 while pkt_B1 (base 0) is still queued ahead of them
    const resB2 = sandbox.applyLocalSteps("client_B", [makeDeleteStep(2, 3)]);
    const resB3 = sandbox.applyLocalSteps("client_B", [
      {
        kind: "annotation",
        action: "upsert",
        entry: {
          id: "bm_track",
          kind: "bookmark",
          start: 1,
          end: 2,
          startAssoc: -1,
          endAssoc: 1,
        },
      } satisfies AnnotationStep,
    ]);
    expect(resB2.stagedPacket).not.toBeNull();
    expect(resB3.stagedPacket).not.toBeNull();
    expect(sandbox.getPeer("client_B").collab.version).toBe(1);

    // Deliver client_B's stale base-0 packet first, then flush everything to quiescence
    expect(sandbox.deliverOutboundPacketToServer(resB1.stagedPacket!.packetId).status).toBe(
      "accepted",
    );
    const flush = sandbox.flushAllQueuesToQuiescence();
    expect(flush.rejectedSchemaInvalidCount).toBe(0);
    expect(flush.convergence.isQuiescent).toBe(true);
    expect(flush.convergence.allOnlineConverged).toBe(true);
    expect(flush.convergence.serverInvariantIssues).toHaveLength(0);

    // The bookmark staged in a queued base-1 packet must be rebased (not silently dropped)
    expect(sandbox.getServerState().annotations.map((a) => a.id)).toContain("bm_track");
    for (const summary of flush.convergence.perClientSummary) {
      expect(summary.convergedWithServer).toBe(true);
      expect(summary.unconfirmedCount).toBe(0);
      expect(summary.pendingInboundCount).toBe(0);
      expect(summary.pendingOutboundCount).toBe(0);
      expect(summary.invariantIssues).toHaveLength(0);
    }
  });
});

describe("L7 Collab OT Receive Provenance (Adversarial)", () => {
  it("maps every surviving unconfirmed entry back to its input index across acks, rebases and conflict drops", () => {
    const baseDoc = createDocument([createParagraph([createText("Hello World")])]);
    const baseState = { doc: baseDoc, annotations: [] as AnnotationTable };
    const selection = commitSelectionWrite(baseDoc, { kind: "text", anchor: 1, head: 1 }, "init");
    // Client A applies two local steps: delete "H" at 1..2, then insert "!" at the end of the text.
    const localSteps = [makeDeleteStep(1, 2), makeInsertTextStep(3, "!")];
    let state = baseState;
    for (const step of localSteps) {
      state = applyStep(state, step);
    }
    const recorded = recordLocalCollabSteps(
      createCollabClientState("client_A", 0),
      baseState,
      localSteps,
    );
    expect(recorded.unconfirmed).toHaveLength(2);

    // 1) Empty fresh batch: provenance is the identity over the current unconfirmed list.
    const noop = receiveAuthoritativeSteps(recorded, state, selection, []);
    expect(noop.unconfirmedProvenance).toEqual([0, 1]);

    // 2) Remote peer B deletes the same "H": A's delete entry is conflict-dropped, the insert survives.
    const rebased = receiveAuthoritativeSteps(recorded, state, selection, [
      { version: 1, clientId: "client_B", step: makeDeleteStep(1, 2) },
    ]);
    expect(rebased.collab.unconfirmed).toHaveLength(1);
    expect(rebased.droppedConflictSteps).toBe(1);
    expect(rebased.unconfirmedProvenance).toEqual([1]);

    // 3) Pure acknowledgement of A's own first step (fast path): the remaining entry shifts to 1.
    const acked = receiveAuthoritativeSteps(recorded, state, selection, [
      { version: 1, clientId: "client_A", step: makeDeleteStep(1, 2) },
    ]);
    expect(acked.collab.unconfirmed).toHaveLength(1);
    expect(acked.unconfirmedProvenance).toEqual([1]);
  });
});

describe("L6 TransactionTimeTravelLog (Adversarial)", () => {
  it("scrubs 0 -> N -> 3 -> 0 -> N across text, marks, bookmarks, table cell clear, and section breaks with zero full-doc clone bloat", () => {
    const initialDoc = createDocument([
      createParagraph([createText("Intro text")]),
      createTable([
        createTableRow([
          createTableCell([createParagraph([createText("CellA")])]),
          createTableCell([createParagraph([createText("CellB")])]),
        ]),
      ]),
      createParagraph([createText("Outro")]),
    ]);
    const initialAnnotations: AnnotationTable = [];
    const coord = new DocumentEngineCoordinator(initialDoc, initialAnnotations, "client_A");

    const capturedFrames: Array<{
      doc: typeof initialDoc;
      annotations: AnnotationTable;
      selectionKey: string;
    }> = [
      {
        doc: coord.getState().doc,
        annotations: coord.getState().annotations,
        selectionKey: selectionComparisonKey(coord.getState().selection),
      },
    ];

    let log = createTimeTravelLog(
      { doc: coord.getState().doc, annotations: coord.getState().annotations },
      coord.getState().selection,
      "Initial Baseline",
    );

    const recordCommand = (
      commandId: Parameters<DocumentEngineCoordinator["dispatchCommand"]>[0],
      params?: Parameters<DocumentEngineCoordinator["dispatchCommand"]>[1],
      label?: string,
    ): void => {
      const before = coord.getState();
      const out = coord.dispatchCommand(commandId, params);
      expect(out.status).toBe("executed");
      if (out.status !== "executed") return;
      log = recordTimeTravelTransaction(log, {
        beforeState: { doc: before.doc, annotations: before.annotations },
        beforeSelection: before.selection,
        afterSelection: out.transaction.after.selection,
        steps: out.transaction.steps,
        label: label ?? commandId,
        source: "command",
      });
      capturedFrames.push({
        doc: out.transaction.after.doc,
        annotations: out.transaction.after.annotations,
        selectionKey: selectionComparisonKey(out.transaction.after.selection),
      });
    };

    // Frame 1: Insert text
    coord.setSelection({ kind: "text", anchor: 11, head: 11 });
    recordCommand("insert_text", { text: "!" }, "Insert exclamation");

    // Frame 2: Toggle bold mark on "Intro"
    coord.setSelection({ kind: "text", anchor: 1, head: 6 });
    recordCommand("toggle_bold", undefined, "Bold Intro");

    // Frame 3: Add a bookmark annotation (via raw AnnotationStep)
    {
      const cur = coord.getState();
      const bmEntry: AnnotationEntry = {
        id: "bm_1",
        kind: "bookmark",
        start: 1,
        end: 6,
        startAssoc: -1,
        endAssoc: 1,
        text: "IntroBookmark",
      };
      const bmStep: AnnotationStep = { kind: "annotation", action: "upsert", entry: bmEntry };
      const afterSel: CanonicalSelection = commitSelectionWrite(
        cur.doc,
        { kind: "text", anchor: 6, head: 6 },
        "keyboard_nav",
      );
      log = recordTimeTravelTransaction(log, {
        beforeState: { doc: cur.doc, annotations: cur.annotations },
        beforeSelection: cur.selection,
        afterSelection: afterSel,
        steps: [bmStep],
        label: "Add bookmark bm_1",
        source: "custom",
      });
      capturedFrames.push({
        doc: log.cursorState.doc,
        annotations: log.cursorState.annotations,
        selectionKey: selectionComparisonKey(log.cursorState.selection),
      });
    }

    // Sync a fresh coordinator from frame 3's state for table cell clear & section break
    const coord2 = new DocumentEngineCoordinator(
      log.cursorState.doc,
      log.cursorState.annotations,
      "client_A",
    );
    const recordCoord2 = (
      commandId: Parameters<DocumentEngineCoordinator["dispatchCommand"]>[0],
      params?: Parameters<DocumentEngineCoordinator["dispatchCommand"]>[1],
      label?: string,
    ): void => {
      const before = coord2.getState();
      const out = coord2.dispatchCommand(commandId, params);
      expect(out.status).toBe("executed");
      if (out.status !== "executed") return;
      log = recordTimeTravelTransaction(log, {
        beforeState: { doc: before.doc, annotations: before.annotations },
        beforeSelection: before.selection,
        afterSelection: out.transaction.after.selection,
        steps: out.transaction.steps,
        label: label ?? commandId,
        source: "command",
      });
      capturedFrames.push({
        doc: out.transaction.after.doc,
        annotations: out.transaction.after.annotations,
        selectionKey: selectionComparisonKey(out.transaction.after.selection),
      });
    };

    // Frame 4: Table cell clear via cell selection + delete_backward
    const firstBlockSize = nodeSize(coord2.getState().doc.children[0]!);
    const tablePos = firstBlockSize;
    const cellAPos = tablePos + 2; // table open (+1), row open (+1)
    coord2.setSelection({
      kind: "cell",
      tablePos,
      anchorCellPos: cellAPos,
      headCellPos: cellAPos,
    });
    recordCoord2("delete_backward", undefined, "Clear table cell A");

    // Frame 5: Section break at end of document
    const docEnd = contentSize(coord2.getState().doc) - 1;
    coord2.setSelection({ kind: "text", anchor: docEnd, head: docEnd });
    recordCoord2("insert_section_break", undefined, "Insert section break");

    // Frame 6: Delete "!" from first paragraph
    const delStep = makeDeleteStep(11, 12);
    const beforeFrame6 = { doc: log.cursorState.doc, annotations: log.cursorState.annotations };
    const afterFrame6Sel = commitSelectionWrite(
      coord2.getState().doc,
      { kind: "text", anchor: 11, head: 11 },
      "keyboard_nav",
    );
    log = recordTimeTravelTransaction(log, {
      beforeState: beforeFrame6,
      afterSelection: afterFrame6Sel,
      steps: [delStep],
      label: "Delete exclamation",
      source: "custom",
    });
    capturedFrames.push({
      doc: log.cursorState.doc,
      annotations: log.cursorState.annotations,
      selectionKey: selectionComparisonKey(log.cursorState.selection),
    });

    const N = log.frames.length;
    expect(N).toBe(6);

    // Zero full-doc clone bloat: NO frame stores `doc` or `annotations`
    for (const frame of log.frames) {
      expect("doc" in frame).toBe(false);
      expect("annotations" in frame).toBe(false);
      expect(frame.forwardSteps.length).toBeGreaterThan(0);
      expect(frame.inverseSteps.length).toBeGreaterThan(0);
    }

    // Scrub sequence: N -> 3 -> 0 -> N -> 4 -> 2 -> 0 -> N
    const scrubTargets = [N, 3, 0, N, 4, 2, 0, N];
    for (const target of scrubTargets) {
      const prevCursor = log.cursorIndex;
      const res = scrubToFrame(log, target);
      log = res.log;

      const expected = capturedFrames[target]!;
      expect(res.snapshot.frameIndex).toBe(target);
      expect(res.snapshot.isHistoricalScrub).toBe(target < N);
      expect(res.snapshot.doc).toEqual(expected.doc);
      expect(res.snapshot.annotations).toEqual(expected.annotations);
      expect(selectionComparisonKey(res.snapshot.selection)).toBe(expected.selectionKey);
      expect(validateDocumentInvariants(res.snapshot.doc, res.snapshot.annotations)).toHaveLength(
        0,
      );

      if (target === prevCursor) {
        expect(res.stepsAppliedCount).toBe(0);
      } else {
        expect(res.stepsAppliedCount).toBeGreaterThan(0);
      }
    }

    // Summarize frame diff (forward, backward, and zero)
    const forwardDiff = summarizeFrameDiff(log, 0, 3);
    expect(forwardDiff.direction).toBe("forward");
    expect(forwardDiff.frameCount).toBe(3);
    expect(forwardDiff.stepSummaries.length).toBeGreaterThanOrEqual(3);
    expect(forwardDiff.touchedRange).not.toBeNull();

    const backwardDiff = summarizeFrameDiff(log, 3, 0);
    expect(backwardDiff.direction).toBe("backward");
    expect(backwardDiff.frameCount).toBe(3);

    const zeroDiff = summarizeFrameDiff(log, 2, 2);
    expect(zeroDiff.direction).toBe("none");
    expect(zeroDiff.touchedRange).toBeNull();
  });

  it("keeps live timeline append-only while historically scrubbed and supports explicit forkTimelineAtCursor", () => {
    const doc = createDocument([createParagraph([createText("ABC")])]);
    const sel0 = commitSelectionWrite(doc, { kind: "text", anchor: 4, head: 4 }, "init");
    let log = createTimeTravelLog({ doc, annotations: [] }, sel0);

    const s1 = makeInsertTextStep(4, "D");
    log = recordTimeTravelTransaction(log, {
      beforeState: { doc: log.cursorState.doc, annotations: log.cursorState.annotations },
      afterSelection: commitSelectionWrite(
        createDocument([createParagraph([createText("ABCD")])]),
        { kind: "text", anchor: 5, head: 5 },
        "keyboard_nav",
      ),
      steps: [s1],
      label: "Append D",
      source: "command",
    });

    const s2: MarkStep = { kind: "mark", op: "add", from: 1, to: 5, mark: "italic" };
    log = recordTimeTravelTransaction(log, {
      beforeState: { doc: log.cursorState.doc, annotations: log.cursorState.annotations },
      afterSelection: log.cursorState.selection,
      steps: [s2],
      label: "Italicize ABCD",
      source: "command",
    });

    const headDocBeforeScrub = log.cursorState.doc;
    const headAnnsBeforeScrub = log.cursorState.annotations;
    const headSelBeforeScrub = log.cursorState.selection;

    // Scrub back to frame 1
    const scrubbed = scrubToFrame(log, 1);
    log = scrubbed.log;
    expect(log.cursorIndex).toBe(1);
    expect(scrubbed.snapshot.isHistoricalScrub).toBe(true);
    expect(log.frames).toHaveLength(2);

    // D-3 Fail-Closed: recording while scrubbed at historical frame MUST throw RangeError
    const s3 = makeInsertTextStep(5, "E");
    expect(() =>
      recordTimeTravelTransaction(log, {
        beforeState: { doc: headDocBeforeScrub, annotations: headAnnsBeforeScrub },
        afterSelection: headSelBeforeScrub,
        steps: [s3],
        label: "Append E while scrubbed",
        source: "command",
      }),
    ).toThrow(RangeError);
    expect(log.frames).toHaveLength(2);
    expect(log.cursorIndex).toBe(1);

    // D-3 Fail-Closed: recording at head with mismatched beforeState.doc MUST throw
    const backAtHead = scrubToFrame(log, 2).log;
    expect(() =>
      recordTimeTravelTransaction(backAtHead, {
        beforeState: { doc, annotations: [] },
        afterSelection: headSelBeforeScrub,
        steps: [makeInsertTextStep(4, "Z")],
        label: "Mismatched beforeState",
        source: "command",
      }),
    ).toThrow();

    // Explicit fork at cursor 1 discards frame 2 and allows recording cleanly from frame 1
    const forked = forkTimelineAtCursor(log);
    expect(forked.frames).toHaveLength(1);
    expect(forked.cursorIndex).toBe(1);
    expect(extractPlainText(forked.cursorState.doc)).toBe("ABCD");

    const afterForkRecord = recordTimeTravelTransaction(forked, {
      beforeState: { doc: forked.cursorState.doc, annotations: forked.cursorState.annotations },
      afterSelection: forked.cursorState.selection,
      steps: [s3],
      label: "Append E after fork",
      source: "command",
    });
    expect(afterForkRecord.frames).toHaveLength(2);
    expect(extractPlainText(afterForkRecord.cursorState.doc)).toBe("ABCDE");

    // Out-of-bounds scrub throws RangeError
    expect(() => scrubToFrame(forked, 2)).toThrow(RangeError);
    expect(() => scrubToFrame(forked, -1)).toThrow(RangeError);
  });
});
