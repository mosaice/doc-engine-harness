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
  type MarkStep,
  type ReplaceStep,
  Slice,
} from "../../src/l5-step/index.ts";
import {
  createHistoryState,
  performUndo,
  rebaseHistoryAcrossRemote,
  recordLocalHistoryTransaction,
} from "../../src/l6-history/index.ts";
import {
  createTimeTravelLog,
  forkTimelineAtCursor,
  recordTimeTravelTransaction,
  scrubToFrame,
  summarizeFrameDiff,
} from "../../src/l6-history/time-travel.ts";
import { CollabNetworkSandbox } from "../../src/l7-collab/network-sandbox.ts";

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

    // Now deliver A's stale baseVersion=0 packet: triggers version_mismatch -> rebase -> accept
    const deliverA = sandbox.deliverOutboundPacketToServer(resA.stagedPacket!.packetId);
    expect(deliverA.status).toBe("accepted");
    expect(deliverA.rebasedBeforeAccept).toBe(true);
    expect(deliverA.serverVersion).toBe(2);
    expect(deliverA.receiveResults.length).toBeGreaterThanOrEqual(1);

    // Drain remaining inbound downlink envelopes to both peers
    const inA = sandbox.deliverInboundToClient("client_A");
    const inB = sandbox.deliverInboundToClient("client_B");
    expect(inA.deliveredCount).toBe(1);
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

    // Append frame 3 at head while cursor is still scrubbed at frame 1: MUST NOT destroy frame 2!
    const s3 = makeInsertTextStep(5, "E");
    log = recordTimeTravelTransaction(log, {
      beforeState: { doc: headDocBeforeScrub, annotations: headAnnsBeforeScrub },
      afterSelection: headSelBeforeScrub,
      steps: [s3],
      label: "Append E at head",
      source: "command",
    });
    expect(log.frames).toHaveLength(3);
    expect(log.cursorIndex).toBe(1);

    // Explicit fork at cursor 1 discards frames 2 and 3
    const forked = forkTimelineAtCursor(log);
    expect(forked.frames).toHaveLength(1);
    expect(forked.cursorIndex).toBe(1);
    expect(extractPlainText(forked.cursorState.doc)).toBe("ABCD");

    // Out-of-bounds scrub throws RangeError
    expect(() => scrubToFrame(forked, 2)).toThrow(RangeError);
    expect(() => scrubToFrame(forked, -1)).toThrow(RangeError);
  });
});
