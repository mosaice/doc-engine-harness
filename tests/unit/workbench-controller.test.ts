import { describe, expect, it } from "vitest";
import { extractPlainText } from "../../src/l0-model/index.ts";
import { WorkbenchController } from "../../workbench/workbench-controller.ts";

describe("WorkbenchController (Headless L1-L9 Dual-Client & Time-Travel Lab)", () => {
  it("drives dual-client manual packet queuing, out-of-order B-before-A OT rebase, and Selective Undo A preserving B", () => {
    const ctrl = new WorkbenchController();
    ctrl.runScenario(3);

    expect(ctrl.getViewMode()).toBe("dual");
    expect(ctrl.isAutoSync()).toBe(false);

    const initialNet = ctrl.getNetworkStatus();
    expect(initialNet.convergenceStatus).toBe("IN_FLIGHT_DIVERGED");
    expect(initialNet.serverVersion).toBe(0);
    expect(initialNet.pendingOutboundA).toBeGreaterThan(0);
    expect(initialNet.pendingOutboundB).toBeGreaterThan(0);

    // 1. Deliberately deliver Client B to Server BEFORE Client A!
    const sendB = ctrl.sendClientToServer("B");
    expect(sendB.ok).toBe(true);
    expect(sendB.reason).toBe("sent");
    expect(sendB.stepsTransferred).toBeGreaterThan(0);

    const afterBNet = ctrl.getNetworkStatus();
    expect(afterBNet.serverVersion).toBeGreaterThan(0);
    expect(afterBNet.pendingOutboundB).toBe(0);
    expect(afterBNet.pendingOutboundA).toBeGreaterThan(0);
    expect(afterBNet.pendingInboundA).toBeGreaterThan(0);

    // 2. Stepwise deliver Server -> A (A rebases its local unconfirmed edit over B!)
    const delivA = ctrl.deliverServerToClient("A");
    expect(delivA.ok).toBe(true);
    expect(delivA.rebasedOverServer).toBe(true);
    expect(ctrl.getPlainText("A")).toContain("Alice:Shared Document [BobPeerEdit]");

    // 3. Send A's rebased batch -> Server, then deliver to B
    const sendA = ctrl.sendClientToServer("A");
    expect(sendA.ok).toBe(true);
    const delivB = ctrl.deliverServerToClient("B");
    expect(delivB.ok).toBe(true);

    expect(ctrl.getNetworkStatus().convergenceStatus).toBe("CONVERGED");
    expect(ctrl.getPlainText("A")).toBe(ctrl.getPlainText("B"));
    expect(ctrl.getPlainText("A")).toContain("Alice:Shared Document [BobPeerEdit]");

    // 4. Selective Collaborative Undo on Client A: Alice undoes ONLY her prefix; Bob's edit survives!
    expect(ctrl.undo("A")).toBe(true);
    expect(ctrl.getPlainText("A")).not.toContain("Alice:");
    expect(ctrl.getPlainText("A")).toContain("Shared Document [BobPeerEdit]");

    // 5. Sync remaining Undo step to Server & Client B -> full convergence!
    const finalNet = ctrl.syncAllNetwork();
    expect(finalNet.convergenceStatus).toBe("CONVERGED");
    expect(ctrl.getPlainText("A")).toBe(ctrl.getPlainText("B"));
    expect(extractPlainText(ctrl.getServer().getCanonicalState().doc)).toBe(ctrl.getPlainText("A"));
    expect(ctrl.getPlainText("B")).toContain("Shared Document [BobPeerEdit]");
    expect(ctrl.getPlainText("B")).not.toContain("Alice:");
  });

  it("handles offline/online buffering without losing edits and converges on reconnect", () => {
    const ctrl = new WorkbenchController();
    ctrl.runScenario(3);
    ctrl.syncAllNetwork();
    expect(ctrl.getNetworkStatus().convergenceStatus).toBe("CONVERGED");

    // Take Client B offline
    ctrl.setClientOnline("B", false);
    expect(ctrl.isClientOnline("B")).toBe(false);

    // Both A and B edit while B is offline
    ctrl.setSelection({ kind: "text", anchor: 1, head: 1 }, "A");
    ctrl.dispatchCommand("insert_text", { text: "[OnlineA]" }, "A");
    ctrl.sendClientToServer("A");

    ctrl.setSelection({ kind: "text", anchor: 1, head: 1 }, "B");
    ctrl.dispatchCommand("insert_text", { text: "[OfflineB]" }, "B");

    const offlineNet = ctrl.getNetworkStatus();
    expect(offlineNet.convergenceStatus).toBe("OFFLINE_BUFFERED");
    expect(offlineNet.pendingOutboundB).toBeGreaterThan(0);
    expect(offlineNet.pendingInboundB).toBeGreaterThan(0);

    // Attempting to send or deliver while B is offline must fail cleanly
    expect(ctrl.sendClientToServer("B").reason).toBe("offline");
    expect(ctrl.deliverServerToClient("B").reason).toBe("offline");

    // Reconnect B and drain queues to quiescence
    ctrl.setClientOnline("B", true);
    const synced = ctrl.syncAllNetwork();
    expect(synced.convergenceStatus).toBe("CONVERGED");
    expect(ctrl.getPlainText("A")).toBe(ctrl.getPlainText("B"));
    expect(ctrl.getPlainText("A")).toContain("[OnlineA]");
    expect(ctrl.getPlainText("A")).toContain("[OfflineB]");
  });

  it("automatically rebases on 409 version_mismatch when sendClientToServer is called out-of-order directly", () => {
    const ctrl = new WorkbenchController();
    ctrl.runScenario(3);

    // Send B first -> server v1
    const sendB = ctrl.sendClientToServer("B");
    expect(sendB.ok).toBe(true);
    expect(sendB.rebasedOverServer).toBe(false);

    // Directly send A without manually calling deliverServerToClient("A") first -> 409 auto-rebase!
    const sendA = ctrl.sendClientToServer("A");
    expect(sendA.ok).toBe(true);
    expect(sendA.rebasedOverServer).toBe(true);
    expect(ctrl.getPlainText("A")).toContain("Alice:Shared Document [BobPeerEdit]");

    // Deliver A's rebased edit to B -> converged!
    ctrl.deliverServerToClient("B");
    expect(ctrl.getNetworkStatus().convergenceStatus).toBe("CONVERGED");
    expect(ctrl.getPlainText("A")).toBe(ctrl.getPlainText("B"));
  });

  it("scrubs Transaction Step Time-Travel 0..N..k..N via step deltas and enforces Read-Only guard in the past", () => {
    const ctrl = new WorkbenchController();
    const baselineText = ctrl.getPlainText("A");
    expect(ctrl.getTimelineHeadIndex("A")).toBe(0);

    // Frame 1: insert "AAA"
    ctrl.setSelection({ kind: "text", anchor: 1, head: 1 }, "A");
    ctrl.dispatchCommand("insert_text", { text: "AAA" }, "A");
    const frame1Text = ctrl.getPlainText("A");

    // Frame 2: insert "BBB"
    ctrl.dispatchCommand("insert_text", { text: "BBB" }, "A");
    const frame2Text = ctrl.getPlainText("A");

    // Frame 3: Undo
    expect(ctrl.undo("A")).toBe(true);
    const frame3Text = ctrl.getPlainText("A");

    expect(ctrl.getTimelineHeadIndex("A")).toBe(3);
    const frames = ctrl.getTimelineFrames("A");
    expect(frames).toHaveLength(3);
    for (const f of frames) {
      expect(f.forwardSteps.length).toBeGreaterThan(0);
      expect(f.inverseSteps.length).toBeGreaterThan(0);
    }

    // Scrub to Frame 0 (baseline)
    const p0 = ctrl.scrubTimeline(0, "A");
    expect(p0).not.toBeNull();
    expect(ctrl.isTimeTraveling("A")).toBe(true);
    expect(ctrl.getTimeTravelBanner("A")).toBe("TIME-TRAVEL PREVIEW (Frame 0 / 3 — Read-Only)");
    expect(ctrl.getPlainText("A")).toBe(baselineText);

    // Read-only guard blocks mutations while scrubbed into the past!
    const blockedCmd = ctrl.dispatchCommand("insert_text", { text: "NOPE" }, "A");
    expect(blockedCmd.status).toBe("blocked_time_travel");
    const blockedPaste = ctrl.paste({ plainText: "NOPE" }, "A");
    expect(blockedPaste.status).toBe("blocked_time_travel");
    expect(ctrl.undo("A")).toBe(false);
    expect(ctrl.redo("A")).toBe(false);
    expect(ctrl.sendClientToServer("A").reason).toBe("blocked_time_travel");
    expect(ctrl.deliverServerToClient("A").reason).toBe("blocked_time_travel");

    // Scrub to Frame 2 -> exact historical projection
    const p2 = ctrl.scrubTimeline(2, "A");
    expect(p2).not.toBeNull();
    expect(ctrl.getTimeTravelBanner("A")).toBe("TIME-TRAVEL PREVIEW (Frame 2 / 3 — Read-Only)");
    expect(ctrl.getPlainText("A")).toBe(frame2Text);
    expect(p2!.layout.pages.length).toBeGreaterThan(0);
    expect(p2!.placements.placements.length).toBe(p2!.layout.pages.length);

    // Scrub to Frame 1 -> exact historical projection
    ctrl.scrubTimeline(1, "A");
    expect(ctrl.getPlainText("A")).toBe(frame1Text);

    // Scrub back to Head (N) -> automatically resumes live mode!
    expect(ctrl.scrubTimeline(3, "A")).toBeNull();
    expect(ctrl.isTimeTraveling("A")).toBe(false);
    expect(ctrl.getTimeTravelBanner("A")).toBeNull();
    expect(ctrl.getPlainText("A")).toBe(frame3Text);

    // Scrub into past again and resume via resumeLiveTimeline()
    ctrl.scrubTimeline(0, "A");
    expect(ctrl.isTimeTraveling("A")).toBe(true);
    ctrl.resumeLiveTimeline("A");
    expect(ctrl.isTimeTraveling("A")).toBe(false);

    // Editing works again after resuming live
    const liveCmd = ctrl.dispatchCommand("insert_text", { text: "LIVE" }, "A");
    expect(liveCmd.status).toBe("executed");
    expect(ctrl.getTimelineHeadIndex("A")).toBe(4);
  });

  it("supports Header/Footer Subflow enter, edit, linkToPrevious detach, {PAGE} hit-test, and exit", () => {
    const ctrl = new WorkbenchController();
    ctrl.runScenario(5);

    const mgr = ctrl.getSubflowManager("A");
    const session = mgr.getActiveSession();
    expect(session).not.toBeNull();
    expect(session!.kind).toBe("header");
    expect(session!.sectionIndex).toBe(1);
    expect(session!.ownerSectionIndex).toBe(0);
    expect(session!.inherited).toBe(true);

    // Typing via active surface edits the shared Section 0 header -> reflected on BOTH Page 1 & Page 2
    const editRes = ctrl.dispatchActiveSurfaceCommand("insert_text", { text: "[LIVE] " }, "A");
    expect(editRes.status).toBe("executed");

    const p1Bands = ctrl.getPageHeaderFooterBands("A", 0);
    const p2Bands = ctrl.getPageHeaderFooterBands("A", 1);
    expect(p1Bands.header.renderedText).toContain("[LIVE] Corp Report · Page 1 of 2");
    expect(p2Bands.header.renderedText).toContain("[LIVE] Corp Report · Page 2 of 2");

    // Hit-test inside the {PAGE} dynamic field in header band snaps cleanly (ADR-06)
    const pageFieldFrag = p2Bands.header.lines[0]!.fragments.find((f) => f.isDynamicField);
    expect(pageFieldFrag).toBeDefined();
    const clickHit = mgr.clickSubflowPoint(
      pageFieldFrag!.x + pageFieldFrag!.width / 2,
      pageFieldFrag!.y + pageFieldFrag!.height / 2,
    );
    expect(clickHit).not.toBeNull();
    expect(clickHit!.hitDynamicField).toBe(true);
    expect(clickHit!.pos).toBe(pageFieldFrag!.posFrom);

    // Detach Section 2 (index 1) from Section 1 (`linkToPrevious = false`)
    ctrl.setSubflowLinkToPrevious(1, "header:default", false, "A");
    const detachedSession = mgr.getActiveSession();
    expect(detachedSession!.ownerSectionIndex).toBe(1);
    expect(detachedSession!.inherited).toBe(false);

    // Edit Section 2 header -> Section 1 header remains untouched!
    ctrl.dispatchActiveSurfaceCommand("insert_text", { text: "[SEC2] " }, "A");
    expect(ctrl.getPageHeaderFooterBands("A", 1).header.renderedText).toContain("[SEC2] ");
    expect(ctrl.getPageHeaderFooterBands("A", 0).header.renderedText).not.toContain("[SEC2] ");

    // Toggle exits subflow and returns focus cleanly to document_surface
    ctrl.toggleHeaderFooterSubflow("header", 0, "A");
    expect(mgr.getActiveSession()).toBeNull();
    expect(mgr.getFocusOwner().getSnapshot().owner).toBe("document_surface");

    // Double-click in top margin band of Page 1 re-enters header subflow
    const page1Placement = ctrl.getClientRenderSnapshot("A").placements.placements[0]!;
    const dbl = ctrl.handleCanvasDoubleClick("A", 120, page1Placement.displayOffsetY + 12);
    expect(dbl.target).toBe("header");
    expect(dbl.session).not.toBeNull();
  });

  it("supports BiDi split-caret affinity toggle and visual ArrowLeft/ArrowRight stepping", () => {
    const ctrl = new WorkbenchController();
    ctrl.runScenario(4);

    const initialSel = ctrl.getClientRenderSnapshot("A").selection;
    expect(initialSel.head).toBe(5);
    expect(initialSel.affinity).toBe("forward");

    // Toggle split-caret affinity
    expect(ctrl.toggleCaretAffinity("A")).toBe("backward");
    expect(ctrl.getClientRenderSnapshot("A").selection.affinity).toBe("backward");

    // Step visually right across the BiDi line without stalling, then verify ArrowLeft reverses the last step cleanly
    const visited: Array<{ pos: number; affinity: "backward" | "forward" }> = [];
    for (let i = 0; i < 6; i += 1) {
      visited.push(ctrl.stepVisualArrow("right", "A"));
    }
    expect(new Set(visited.map((s) => `${s.pos}:${s.affinity}`)).size).toBeGreaterThanOrEqual(4);

    // Step visually left back to the exact previous visual stop
    const prevStop = visited[visited.length - 2]!;
    const leftStep = ctrl.stepVisualArrow("left", "A");
    expect(leftStep.pos).toBe(prevStop.pos);
    expect(leftStep.affinity).toBe(prevStop.affinity);
    expect(ctrl.getClientRenderSnapshot("A").selection.head).toBe(prevStop.pos);
    expect(ctrl.getClientRenderSnapshot("A").selection.affinity).toBe(prevStop.affinity);
  });

  it("executes all 6 interactive Showcase Scenarios cleanly", () => {
    const ctrl = new WorkbenchController();

    // Scenario 1: Multi-Domain Showcase (Floats + {PAGE}/{NUMPAGES} + Collapsed Carrier + Merged Table + BiDi)
    const s1 = ctrl.runScenario(1);
    expect(s1.scenarioId).toBe(1);
    const snap1 = ctrl.getClientRenderSnapshot("A");
    expect(snap1.layout.pages.length).toBeGreaterThanOrEqual(2);
    expect(snap1.layout.pages[0]!.floats.length).toBeGreaterThan(0);
    const allCells = snap1.layout.pages.flatMap((p) => p.tableCells ?? []);
    expect(allCells.some((c) => c.colSpan > 1)).toBe(true);
    expect(allCells.some((c) => c.effectiveRowSpan > 1)).toBe(true);
    const allFrags = snap1.layout.pages.flatMap((p) => p.lines.flatMap((l) => l.fragments));
    expect(allFrags.some((f) => (f.bidiLevel ?? 0) > 0)).toBe(true);

    // Scenario 2: Page 1 Edit -> PageBox === Early-Exit
    const s2 = ctrl.runScenario(2);
    expect(s2.scenarioId).toBe(2);
    const diag2 = ctrl.getClientRenderSnapshot("A").layout.diagnostics;
    expect(diag2.reusedPagesCount).toBeGreaterThanOrEqual(1);

    // Scenario 3: Dual-Client Manual Queue
    const s3 = ctrl.runScenario(3);
    expect(s3.scenarioId).toBe(3);
    expect(ctrl.getViewMode()).toBe("dual");
    expect(ctrl.getNetworkStatus().convergenceStatus).toBe("IN_FLIGHT_DIVERGED");

    // Scenario 4: BiDi Split-Caret & Arrows
    const s4 = ctrl.runScenario(4);
    expect(s4.scenarioId).toBe(4);
    expect(ctrl.getPlainText("A")).toContain("שלום");

    // Scenario 5: Header/Footer Subflow
    const s5 = ctrl.runScenario(5);
    expect(s5.scenarioId).toBe(5);
    expect(ctrl.getSubflowManager("A").getActiveSession()).not.toBeNull();

    // Scenario 6: 6-Category Paste Reconciliation & Corrupt Fallback
    ctrl.runScenario(1);
    const s6 = ctrl.runScenario(6);
    expect(s6.scenarioId).toBe(6);
    expect(s6.message).toContain("html_fallback");
    expect(ctrl.getPlainText("A")).toContain("ReconciledPaste");
    const bmIds = ctrl
      .getClientRenderSnapshot("A")
      .annotations.filter((a) => a.kind === "bookmark")
      .map((a) => a.id);
    expect(bmIds).toContain("bm_spine");
    expect(bmIds.length).toBeGreaterThanOrEqual(2);
  });

  it("E-1: blocks setSubflowLinkToPrevious, toggleHeaderFooterSubflow, setDocumentFlags, and returns unchanged affinity during time-travel", () => {
    const ctrl = new WorkbenchController();
    ctrl.runScenario(5);

    // Exit subflow and create 1 body edit so we can scrub back to Frame 0
    ctrl.toggleHeaderFooterSubflow("header", 0, "A");
    expect(ctrl.getSubflowManager("A").getActiveSession()).toBeNull();
    ctrl.setSelection({ kind: "text", anchor: 1, head: 1 }, "A");
    ctrl.dispatchCommand("insert_text", { text: "Edit1 " }, "A");

    const beforeCatalog = ctrl.getSubflowManager("A").getCatalog();
    const beforeFocus = ctrl.getSubflowManager("A").getFocusOwner().getSnapshot();
    const beforeFlags = {
      readOnly: Boolean(ctrl.getEngine("A").getState().doc.attrs.readOnly),
      trackRevisions: Boolean(ctrl.getEngine("A").getState().doc.attrs.trackRevisions),
    };
    const beforeAffinity = ctrl.getEngine("A").getState().selection.affinity;

    // Scrub to Frame 0 (Read-Only Time-Travel Preview)
    ctrl.scrubTimeline(0, "A");
    expect(ctrl.isTimeTraveling("A")).toBe(true);

    // 1. setSubflowLinkToPrevious must be a no-op returning unchanged catalog
    const catalogRes = ctrl.setSubflowLinkToPrevious(1, "header:default", false, "A");
    expect(catalogRes).toBe(beforeCatalog);
    expect(ctrl.getSubflowManager("A").getCatalog()).toBe(beforeCatalog);

    // 2. toggleHeaderFooterSubflow must NOT open a session or mutate FocusOwnerStatechart
    const toggleRes = ctrl.toggleHeaderFooterSubflow("header", 0, "A");
    expect("status" in toggleRes && toggleRes.status === "blocked_time_travel").toBe(true);
    expect(ctrl.getSubflowManager("A").getActiveSession()).toBeNull();
    expect(ctrl.getSubflowManager("A").getFocusOwner().getSnapshot().epoch).toBe(beforeFocus.epoch);

    // 3. setDocumentFlags must NOT mutate doc.attrs.readOnly / trackRevisions
    ctrl.setDocumentFlags({ readOnly: true, trackRevisions: true }, "A");
    expect(Boolean(ctrl.getEngine("A").getState().doc.attrs.readOnly)).toBe(beforeFlags.readOnly);
    expect(Boolean(ctrl.getEngine("A").getState().doc.attrs.trackRevisions)).toBe(
      beforeFlags.trackRevisions,
    );

    // 4. toggleCaretAffinity must return the UNCHANGED sel.affinity during time-travel
    expect(ctrl.toggleCaretAffinity("A")).toBe(beforeAffinity);
    expect(ctrl.getEngine("A").getState().selection.affinity).toBe(beforeAffinity);
  });

  it("E-2: autoSync drains deferred peer edits to CONVERGED when Client A exits time-travel via resumeLiveTimeline or scrubTimeline(head)", () => {
    const ctrl = new WorkbenchController();
    expect(ctrl.isAutoSync()).toBe(true);

    // Create Frame 1 on Client A (auto-synced to B)
    ctrl.setSelection({ kind: "text", anchor: 1, head: 1 }, "A");
    ctrl.dispatchCommand("insert_text", { text: "[BaseA] " }, "A");
    expect(ctrl.getNetworkStatus().convergenceStatus).toBe("CONVERGED");

    // Client A scrubs into Frame 0 (time-traveling)
    ctrl.scrubTimeline(0, "A");
    expect(ctrl.isTimeTraveling("A")).toBe(true);

    // Meanwhile, Client B makes an edit while autoSync is ON
    ctrl.setSelection({ kind: "text", anchor: 1, head: 1 }, "B");
    ctrl.dispatchCommand("insert_text", { text: "[PeerB] " }, "B");

    // B's edit reached server (syncAllNetwork still syncs non-time-traveling peer B),
    // while A has deferred inbound waiting until A exits time-travel!
    const midNet = ctrl.getNetworkStatus();
    expect(midNet.pendingOutboundB).toBe(0);
    expect(midNet.pendingInboundA).toBeGreaterThan(0);
    expect(midNet.convergenceStatus).toBe("IN_FLIGHT_DIVERGED");

    // Client A resumes live timeline -> autoSync automatically drains to CONVERGED!
    ctrl.resumeLiveTimeline("A");
    expect(ctrl.isTimeTraveling("A")).toBe(false);
    expect(ctrl.getNetworkStatus().convergenceStatus).toBe("CONVERGED");
    expect(ctrl.getPlainText("A")).toBe(ctrl.getPlainText("B"));
    expect(ctrl.getPlainText("A")).toContain("[PeerB] ");

    // Verify the exact same auto-drain when exiting time-travel via scrubTimeline(headIndex)
    ctrl.scrubTimeline(0, "A");
    ctrl.dispatchCommand("insert_text", { text: "[PeerB2] " }, "B");
    expect(ctrl.getNetworkStatus().convergenceStatus).toBe("IN_FLIGHT_DIVERGED");

    ctrl.scrubTimeline(ctrl.getTimelineHeadIndex("A"), "A");
    expect(ctrl.isTimeTraveling("A")).toBe(false);
    expect(ctrl.getNetworkStatus().convergenceStatus).toBe("CONVERGED");
    expect(ctrl.getPlainText("A")).toBe(ctrl.getPlainText("B"));
    expect(ctrl.getPlainText("A")).toContain("[PeerB2] ");
  });

  it("E-3: getPageHeaderFooterBands projects historical {PAGE}/{NUMPAGES} page count during time-travel", () => {
    const ctrl = new WorkbenchController();
    ctrl.runScenario(5);
    // Exit subflow so we edit body
    ctrl.toggleHeaderFooterSubflow("header", 0, "A");

    // Baseline Frame 0 has 2 pages with header "Corp Report · Page {PAGE} of {NUMPAGES}"
    expect(ctrl.getClientRenderSnapshot("A").layout.pages.length).toBe(2);
    expect(ctrl.getPageHeaderFooterBands("A", 0).header.renderedText).toBe(
      "Corp Report · Page 1 of 2",
    );

    // Insert two nextPage section breaks to grow the live document to 4 pages
    ctrl.setSelection({ kind: "text", anchor: 1, head: 1 }, "A");
    ctrl.dispatchCommand("insert_section_break", { sectionType: "nextPage" }, "A");
    ctrl.dispatchCommand("insert_section_break", { sectionType: "nextPage" }, "A");
    expect(ctrl.getClientRenderSnapshot("A").layout.pages.length).toBe(4);
    expect(ctrl.getPageHeaderFooterBands("A", 0).header.renderedText).toBe(
      "Corp Report · Page 1 of 4",
    );

    // Scrub back to Frame 0 (2-page historical doc) -> header MUST show "Page 1 of 2", NEVER "Page 1 of 4"!
    ctrl.scrubTimeline(0, "A");
    expect(ctrl.getClientRenderSnapshot("A").layout.pages.length).toBe(2);
    expect(ctrl.getPageHeaderFooterBands("A", 0).header.renderedText).toBe(
      "Corp Report · Page 1 of 2",
    );
    expect(ctrl.getPageHeaderFooterBands("A", 1).header.renderedText).toBe(
      "Corp Report · Page 2 of 2",
    );
  });

  it("E-4a: stepVisualArrow applies pageTokenDelta on === reused Page 2+ after a +10 char Page 1 edit", () => {
    const ctrl = new WorkbenchController();
    ctrl.runScenario(1);
    const beforeLayout = ctrl.getEngine("A").getLayout();
    expect(beforeLayout.pages.length).toBeGreaterThanOrEqual(2);
    const reusedIdx = beforeLayout.pages.length - 1;
    const trailingPageBefore = beforeLayout.pages[reusedIdx]!;

    // Insert +10 chars on Page 1 so the trailing page is === reference-reused with pageTokenDelta === 10
    ctrl.setSelection({ kind: "text", anchor: 1, head: 1 }, "A");
    ctrl.dispatchCommand("insert_text", { text: "0123456789" }, "A");
    const afterLayout = ctrl.getEngine("A").getLayout();
    expect(afterLayout.pages[reusedIdx]).toBe(trailingPageBefore);
    expect(afterLayout.pageTokenDeltas[reusedIdx]).toBe(10);

    // Place caret at the adjusted start of the reused trailing page's first non-header line
    const firstBodyLine = trailingPageBefore.lines.find((l) => !l.isRepeatedTableHeader)!;
    const adjustedStart = firstBodyLine.posFrom + 10;
    ctrl.setSelection({ kind: "text", anchor: adjustedStart, head: adjustedStart }, "A");

    const steppedRight = ctrl.stepVisualArrow("right", "A");
    expect(steppedRight.pos).toBe(adjustedStart + 1);
    const steppedLeft = ctrl.stepVisualArrow("left", "A");
    expect(steppedLeft.pos).toBe(adjustedStart);
  });

  it("E-4b: flushSendableCollabBatch seals top history coalescing so Client A undo after sync never traps un-undoable text", () => {
    const ctrl = new WorkbenchController();
    ctrl.runScenario(3); // Manual queue mode, Client A has "Alice:" and Client B has " [BobPeerEdit]"

    // Flush Client A's "Alice:" to server (seals top history item!)
    expect(ctrl.sendClientToServer("A").ok).toBe(true);

    // Client A immediately types "SecondA:" (would have coalesced into "Alice:" if unsealed!)
    ctrl.dispatchCommand("insert_text", { text: "SecondA:" }, "A");

    // Sync all queues with Client B
    const net = ctrl.syncAllNetwork();
    expect(net.convergenceStatus).toBe("CONVERGED");
    expect(ctrl.getPlainText("A")).toContain("Alice:SecondA:");
    expect(ctrl.getPlainText("A")).toContain("[BobPeerEdit]");

    // First Undo removes ONLY "SecondA:" while cleanly preserving "Alice:" and Bob's peer edit
    expect(ctrl.undo("A")).toBe(true);
    expect(ctrl.getPlainText("A")).toContain("Alice:");
    expect(ctrl.getPlainText("A")).not.toContain("SecondA:");
    expect(ctrl.getPlainText("A")).toContain("[BobPeerEdit]");

    // Second Undo removes "Alice:" cleanly while still preserving Bob's peer edit
    expect(ctrl.undo("A")).toBe(true);
    expect(ctrl.getPlainText("A")).not.toContain("Alice:");
    expect(ctrl.getPlainText("A")).toContain("[BobPeerEdit]");
  });

  it("Scenario 7: runs 65p/167-float incremental keystroke benchmark and reports PASS telemetry", () => {
    const ctrl = new WorkbenchController();
    const res = ctrl.runScenario(7);
    expect(res.scenarioId).toBe(7);
    expect(res.message).toContain("PASSED");
    expect(res.message).toContain("167 floats");
    expect(res.message).toContain("=== reuse");
  });
});
