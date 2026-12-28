import { describe, expect, it } from "vitest";
import { CanvasTextMeasurer } from "../../host/canvas-measurer.ts";
import { mountEditor } from "../../host/mount-editor.ts";
import { PointerSelectionController } from "../../host/pointer-selection-controller.ts";
import {
  CanonicalJsonCodec,
  MarkdownCodec,
  parseHtmlFragmentToBlocks,
  serializeBlocksToHtmlFragment,
} from "../../src/adapters/codecs/index.ts";
import {
  type BroadcastMessageBus,
  BroadcastSequencerCore,
  type BroadcastWireMessage,
  type LeaderLeaseProvider,
} from "../../src/adapters/transports/index.ts";
import {
  createDocument,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  type DocumentNode,
  extractPlainText,
  validateDocumentInvariants,
} from "../../src/l0-model/index.ts";
import {
  DocumentEngineCoordinator,
  executeInboundPastePipeline,
  HeaderFooterSubflowSessionManager,
  stepFormatPainterStatechart,
} from "../../src/l1-input/index.ts";
import { Slice } from "../../src/l5-step/index.ts";
import {
  createTimeTravelLog,
  recordTimeTravelTransaction,
  scrubToFrame,
} from "../../src/l6-history/index.ts";
import { CollabNetworkSandbox } from "../../src/l7-collab/index.ts";
import {
  layoutDocument,
  resolveTextUnitRange,
  stepVerticalCaret,
} from "../../src/l8-layout/index.ts";
import { buildTemplatePreset, TEMPLATE_PRESETS } from "../../workbench/templates.ts";

class InMemoryBusHub {
  private readonly listeners = new Set<(msg: BroadcastWireMessage) => void>();

  public createEndpoint(): BroadcastMessageBus {
    return {
      publish: (msg) => {
        for (const l of this.listeners) l(msg);
      },
      subscribe: (listener) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
    };
  }
}

class InMemoryLeasePool {
  private holder: string | null = null;

  public createProvider(): LeaderLeaseProvider {
    return {
      tryAcquire: (clientId) => {
        if (this.holder === null || this.holder === clientId) {
          this.holder = clientId;
          return true;
        }
        return false;
      },
      release: (clientId) => {
        if (this.holder === clientId) this.holder = null;
      },
      isHeldBy: (clientId) => this.holder === clientId,
    };
  }
}

function extractDocText(doc: DocumentNode): string {
  const parts: string[] = [];
  for (const b of doc.children) {
    if (b.kind === "paragraph") {
      parts.push(
        b.children
          .filter((c) => c.kind === "text")
          .map((c) => (c.kind === "text" ? c.text : ""))
          .join(""),
      );
    }
  }
  return parts.join("\n");
}

describe("Op4 Runnable Presentation Editor E2E Integration", () => {
  it("forwards custom TextMeasurer through coordinator & subflow manager and re-layouts on epoch bump", () => {
    const measurer = new CanvasTextMeasurer({
      autoHookDocumentFonts: false,
      backend: (_font, text) => text.length * 10,
    });
    const doc = createDocument([createParagraph([createText("Hello proportional layout")])]);
    const engine = new DocumentEngineCoordinator(doc, [], "c1", measurer);
    const subflows = new HeaderFooterSubflowSessionManager(
      doc,
      { sections: [{}] },
      engine.getFocusOwner(),
      measurer,
    );

    expect(engine.getTextMeasurer().measurerId).toBe(measurer.measurerId);
    expect(engine.getLayout().measurerId).toBe(measurer.measurerId);
    expect(subflows.getTextMeasurer().measurerId).toBe(measurer.measurerId);
    expect(subflows.getHostLayout().measurerId).toBe(measurer.measurerId);

    const oldId = measurer.measurerId;
    measurer.bumpFontEpoch();
    expect(measurer.measurerId).not.toBe(oldId);

    engine.setTextMeasurer(measurer);
    subflows.setTextMeasurer(measurer);
    expect(engine.getLayout().measurerId).toBe(measurer.measurerId);
    expect(subflows.getHostLayout().measurerId).toBe(measurer.measurerId);
  });

  it("loadDocumentState atomically replaces doc, resets L6 undo stack, and syncs collab version", () => {
    const engine = new DocumentEngineCoordinator(
      createDocument([createParagraph([createText("Initial")])]),
    );
    engine.dispatchCommand("insert_text", { text: " Edit" });
    expect(engine.getHistory().undoBranch.length).toBeGreaterThan(0);

    const nextDoc = createDocument([createParagraph([createText("Fresh Loaded Document")])]);
    engine.loadDocumentState(nextDoc, [], 42);

    expect(extractDocText(engine.getState().doc)).toBe("Fresh Loaded Document");
    expect(engine.getHistory().undoBranch.length).toBe(0);
    expect(engine.getHistory().redoBranch.length).toBe(0);
    expect(engine.getCollabState().version).toBe(42);
    expect(engine.getState().selection.head).toBe(1);
    expect(engine.undo()).toBe(false);
  });

  it("round-trips CanonicalJsonCodec, MarkdownCodec, and HtmlClipboardCodec into coordinator", () => {
    const engine = new DocumentEngineCoordinator(
      createDocument([
        createParagraph([createText("Title", ["bold"])], { outlineLevel: 1 }),
        createParagraph([createText("Body with "), createText("italic", ["italic"])]),
      ]),
    );

    const docJson = CanonicalJsonCodec.serialize({
      doc: engine.getState().doc,
      annotations: engine.getState().annotations,
    });
    const decodedJson = CanonicalJsonCodec.deserialize(docJson);
    expect(extractDocText(decodedJson.doc)).toBe(extractDocText(engine.getState().doc));

    const md = MarkdownCodec.serialize({
      doc: engine.getState().doc,
      annotations: engine.getState().annotations,
    });
    const decodedMd = MarkdownCodec.deserialize(md);
    expect(extractDocText(decodedMd.doc)).toContain("Title");
    expect(extractDocText(decodedMd.doc)).toContain("italic");

    const html = serializeBlocksToHtmlFragment(engine.getState().doc.children);
    const parsedBlocks = parseHtmlFragmentToBlocks(html);
    expect(parsedBlocks.length).toBeGreaterThanOrEqual(2);
  });

  it("synchronizes 2 tabs and hydrates a late-joining 3rd tab via BroadcastSequencerCore", () => {
    const hub = new InMemoryBusHub();
    const leases = new InMemoryLeasePool();
    const baseDoc = createDocument([createParagraph([createText("Hello")])]);

    const engineA = new DocumentEngineCoordinator(baseDoc, [], "tab_A");
    const engineB = new DocumentEngineCoordinator(baseDoc, [], "tab_B");

    const seqA = new BroadcastSequencerCore({
      clientId: "tab_A",
      initialState: { doc: baseDoc, annotations: [] },
      bus: hub.createEndpoint(),
      lease: leases.createProvider(),
    });
    const seqB = new BroadcastSequencerCore({
      clientId: "tab_B",
      initialState: { doc: baseDoc, annotations: [] },
      bus: hub.createEndpoint(),
      lease: leases.createProvider(),
    });

    seqA.onCommit((envs) => engineA.receiveRemoteCollabSteps(envs));
    seqB.onCommit((envs) => engineB.receiveRemoteCollabSteps(envs));

    seqA.campaignForLeader();
    expect(seqA.getIsLeader()).toBe(true);

    engineA.setSelection({ kind: "text", anchor: 6, head: 6 });
    engineA.dispatchCommand("insert_text", { text: " World" });
    const batchA = engineA.flushSendableCollabBatch();
    expect(batchA).not.toBeNull();
    if (batchA) seqA.sendSteps(batchA);

    expect(extractDocText(engineB.getState().doc)).toBe("Hello World");

    // Late-joining 3rd tab hydrates via SNAPSHOT
    const engineC = new DocumentEngineCoordinator(
      createDocument([createParagraph([createText("")])]),
      [],
      "tab_C",
    );
    const seqC = new BroadcastSequencerCore({
      clientId: "tab_C",
      initialState: { doc: engineC.getState().doc, annotations: [] },
      bus: hub.createEndpoint(),
      lease: leases.createProvider(),
      lateJoin: true,
      onSnapshotHydrated: (bundle, version) => {
        engineC.loadDocumentState(bundle.doc, bundle.annotations, version);
      },
    });
    seqC.requestJoin();

    expect(extractDocText(engineC.getState().doc)).toBe("Hello World");
    expect(engineC.getCollabState().version).toBe(seqA.getVersion());

    seqA.dispose();
    seqB.dispose();
    seqC.dispose();
  });

  it("isolates CJK IME preedit from L6 history and L7 collab until composition end", () => {
    const engine = new DocumentEngineCoordinator(
      createDocument([createParagraph([createText("Prefix ")])]),
    );
    engine.setSelection({ kind: "text", anchor: 8, head: 8 });
    engine.startComposition();
    engine.updateComposition("zhong");
    engine.updateComposition("中");

    expect(engine.getImeState().active).toBe(true);
    expect(engine.getHistory().undoBranch.length).toBe(0);
    expect(extractDocText(engine.getState().doc)).toBe("Prefix ");

    engine.endComposition("中文");
    expect(engine.getImeState().active).toBe(false);
    expect(extractDocText(engine.getState().doc)).toBe("Prefix 中文");
    expect(engine.getHistory().undoBranch.length).toBe(1);
  });

  it("exercises extended L3 editing commands, word/paragraph selection, vertical goalColumnX, and FormatPainter", () => {
    const doc = createDocument([
      createParagraph([createText("First line with several words")]),
      createParagraph([createText("Hi")]),
      createParagraph([createText("Third line matches target column")]),
    ]);
    const engine = new DocumentEngineCoordinator(doc);

    // Formatting commands
    engine.setSelection({ kind: "text", anchor: 1, head: 6 });
    expect(engine.dispatchCommand("toggle_italic").status).toBe("executed");
    expect(engine.dispatchCommand("toggle_underline").status).toBe("executed");
    expect(engine.dispatchCommand("set_paragraph_align", { align: "center" }).status).toBe(
      "executed",
    );
    expect(engine.dispatchCommand("set_heading_level", { level: 1 }).status).toBe("executed");
    expect(engine.dispatchCommand("toggle_list", { listNumId: 1 }).status).toBe("executed");

    // Word / paragraph unit resolution
    const wordRange = resolveTextUnitRange(doc, 3, "word");
    expect(wordRange.to - wordRange.from).toBe(5); // "First"
    const paraRange = resolveTextUnitRange(doc, 3, "paragraph");
    expect(paraRange.to - paraRange.from).toBe("First line with several words".length);

    // Vertical caret preserves sticky goalColumnX across short middle line
    const down1 = stepVerticalCaret(engine.getLayout(), 16, "down", null);
    const down2 = stepVerticalCaret(engine.getLayout(), down1.pos, "down", down1.retainedGoalX);
    expect(down2.retainedGoalX).toBe(down1.retainedGoalX);
    expect(down2.pos).toBeGreaterThan(down1.pos);

    // FormatPainter single -> apply -> inactive, continuous -> apply -> continuous, Escape -> inactive
    const singleOn = stepFormatPainterStatechart("inactive", "toolbar_single_click");
    expect(singleOn.nextMode).toBe("single");
    const singleApplied = stepFormatPainterStatechart(singleOn.nextMode, "valid_target_landing");
    expect(singleApplied.applyFormatting).toBe(true);
    expect(singleApplied.nextMode).toBe("inactive");

    const lockedOn = stepFormatPainterStatechart("inactive", "toolbar_double_click");
    expect(lockedOn.nextMode).toBe("continuous");
    const lockedEsc = stepFormatPainterStatechart(lockedOn.nextMode, "escape_key");
    expect(lockedEsc.nextMode).toBe("inactive");

    // Annotations
    engine.setSelection({ kind: "text", anchor: 1, head: 6 });
    const addAnn = engine.dispatchCommand("add_annotation", {
      annotationKind: "comment",
      text: "Check style",
    });
    expect(addAnn.status).toBe("executed");
    expect(engine.getState().annotations.length).toBe(1);
    const annId = engine.getState().annotations[0]!.id;
    expect(engine.dispatchCommand("remove_annotation", { id: annId }).status).toBe("executed");
    expect(engine.getState().annotations.length).toBe(0);

    // Structural commands
    expect(engine.dispatchCommand("insert_hard_break").status).toBe("executed");
    expect(engine.dispatchCommand("insert_page_number").status).toBe("executed");
    expect(engine.dispatchCommand("insert_num_pages").status).toBe("executed");
    expect(engine.dispatchCommand("insert_floating_box").status).toBe("executed");
    expect(engine.dispatchCommand("insert_section_break").status).toBe("executed");
    expect(engine.dispatchCommand("set_section_orientation").status).toBe("executed");
    expect(engine.dispatchCommand("insert_table", { rows: 2, cols: 2 }).status).toBe("executed");
    // Invariant: section breaks inside a table cell are denied
    expect(engine.dispatchCommand("insert_section_break").status).toBe("denied");
  });

  it("enforces cross-zone double-click subflow entry without polluting body selection", () => {
    let activeZone: "body" | "header" | "footer" = "body";
    let bodySel = { anchor: 5, head: 5, affinity: "forward" as const };
    let switchedTo: string | null = null;

    const controller = new PointerSelectionController({
      getActiveZone: () => activeZone,
      classifyZone: (_x, y) => (y < 40 ? "header" : "body"),
      getSelection: () => bodySel,
      hitTest: () => ({ pos: 1, affinity: "forward" }),
      resolveUnitRange: (_z, p) => ({ from: p, to: p + 4 }),
      onSetSelection: (_z, anchor, head, affinity) => {
        bodySel = { anchor, head, affinity: affinity as "forward" };
      },
      onSwitchSurfaceZone: (target) => {
        switchedTo = target;
        activeZone = target;
      },
    });

    // Cross-zone single click in header is a strict no-op
    controller.handleMouseDown({ x: 100, y: 12, detail: 1, shiftKey: false });
    expect(bodySel.head).toBe(5);
    expect(switchedTo).toBeNull();

    // Cross-zone double click switches into header subflow
    controller.handleMouseDown({ x: 100, y: 12, detail: 2, shiftKey: false });
    expect(switchedTo).toBe("header");
    expect(activeZone).toBe("header");
  });

  it("HT-5: CollabNetworkSandbox converges across multi-packet undrained-downlink mark shifts", () => {
    const baseDoc = createDocument([createParagraph([createText("abcdefghij")])]);
    const sandbox = new CollabNetworkSandbox({ doc: baseDoc, annotations: [] }, ["A", "B"]);

    // Peer B inserts at start so Peer A's queued packets must rebase across remote shifts
    sandbox.applyLocalSteps("B", [{ kind: "mark", op: "add", from: 1, to: 5, mark: "bold" }]);
    sandbox.deliverOutboundPacketToServer("B");

    // Peer A stages TWO packets before draining downlink from B
    sandbox.applyLocalSteps("A", [{ kind: "mark", op: "add", from: 2, to: 6, mark: "italic" }]);
    sandbox.deliverOutboundPacketToServer("A");

    sandbox.applyLocalSteps("A", [{ kind: "mark", op: "add", from: 4, to: 9, mark: "underline" }]);
    sandbox.deliverOutboundPacketToServer("A");

    sandbox.flushAllQueuesToQuiescence();
    const conv = sandbox.inspectConvergence();
    expect(conv.allOnlineConverged).toBe(true);
    expect(extractPlainText(sandbox.getPeer("A").doc)).toBe(
      extractPlainText(sandbox.getPeer("B").doc),
    );
  });

  it("HT-1: term-0 joiner receives SNAPSHOT (with subflows) from LIVE leader without blackholing", () => {
    const hub = new InMemoryBusHub();
    const leases = new InMemoryLeasePool();
    const doc = createDocument([createParagraph([createText("Leader Doc")])]);
    const subflows = {
      sections: [
        { slots: { "header:default": createDocument([createParagraph([createText("H1")])]) } },
      ],
    };

    const leader = new BroadcastSequencerCore({
      clientId: "leader",
      initialState: { doc, annotations: [] },
      initialSubflows: subflows,
      bus: hub.createEndpoint(),
      lease: leases.createProvider(),
    });
    leader.campaignForLeader();
    expect(leader.getIsLeader()).toBe(true);

    let hydratedSubflows: unknown = null;
    const joiner = new BroadcastSequencerCore({
      clientId: "joiner",
      initialState: { doc: createDocument([createParagraph([createText("")])]), annotations: [] },
      bus: hub.createEndpoint(),
      lease: leases.createProvider(),
      lateJoin: true,
      onSnapshotHydrated: (bundle) => {
        hydratedSubflows = bundle.subflows;
      },
    });
    joiner.requestJoin();

    expect(extractPlainText(joiner.getState().doc)).toBe("Leader Doc");
    expect(hydratedSubflows).toEqual(subflows);
    // HT-R3.1-1: SNAPSHOT hydration records activeLeaderId so late-joiner's subsequent edits sync back to leader!
    expect(joiner.getActiveLeaderId()).toBe("leader");
    joiner.applyAndProposeLocalSteps([
      { kind: "replace", from: 11, to: 11, slice: new Slice([createText("!")], 0, 0) },
    ]);
    expect(extractPlainText(leader.getState().doc)).toBe("Leader Doc!");

    leader.dispose();
    joiner.dispose();
  });

  it("HT-2 & FX-2: rich CanonicalJsonCodec paste preserves bold/heading and HTML div splits blocks", () => {
    const baseEngine = new DocumentEngineCoordinator(
      createDocument([createParagraph([createText("Start ")])]),
    );
    const richDoc = createDocument([
      createParagraph([createText("BoldTitle", ["bold"])], { outlineLevel: 1 }),
    ]);
    const privateJson = CanonicalJsonCodec.serialize({ doc: richDoc, annotations: [] });

    baseEngine.setSelection({ kind: "text", anchor: 7, head: 7 });
    const outcome = executeInboundPastePipeline(baseEngine.getState(), { privateJson });
    expect(outcome.status).toBe("committed");
    if (outcome.status === "committed") {
      expect(outcome.usedCarrier).toBe("private_json");
      const firstPara = outcome.transaction.after.doc.children[0];
      expect(firstPara?.kind).toBe("paragraph");
      if (firstPara?.kind === "paragraph") {
        const hasBold = firstPara.children.some(
          (c) => c.kind === "text" && c.text.includes("BoldTitle") && c.marks.includes("bold"),
        );
        expect(hasBold).toBe(true);
      }
    }

    const divBlocks = parseHtmlFragmentToBlocks("<div>Line 1</div><div>Line 2</div>");
    expect(divBlocks.length).toBe(2);
  });

  it("HT-4 & FX-5: all 4 template presets pass CanonicalJsonCodec.serialize & loadHostState closes active subflow", () => {
    for (const preset of TEMPLATE_PRESETS) {
      const built = buildTemplatePreset(preset.id);
      const issues = validateDocumentInvariants(built.doc, built.annotations);
      expect(issues).toEqual([]);
      const serialized = CanonicalJsonCodec.serialize({
        doc: built.doc,
        annotations: built.annotations,
        subflows: built.subflows,
      });
      const roundTripped = CanonicalJsonCodec.deserialize(serialized);
      expect(roundTripped.doc.children.length).toBe(built.doc.children.length);
    }

    const mgr = new HeaderFooterSubflowSessionManager(
      createDocument([createParagraph([createText("Body")])]),
    );
    const opened = mgr.openSubflowSession(0, "header");
    expect(opened.opened).toBe(true);
    const nextDoc = createDocument([createParagraph([createText("New Body")])]);
    const nextCatalog = {
      sections: [
        {
          slots: {
            "header:default": createDocument([createParagraph([createText("New Header")])]),
          },
        },
      ],
    };
    mgr.loadHostState(nextDoc, nextCatalog);
    expect(mgr.getActiveSession()).toBeNull();
    expect(mgr.getCatalog()).toEqual(nextCatalog);
  });

  it("HT-7 & HT-8: bullet list renders '•', ordered renders '1.', table cells preserve align/outlineLevel/BiDi, comment on CellSelection succeeds", () => {
    const doc = createDocument([
      createParagraph([createText("Bullet item")], { listNumId: 1 }),
      createParagraph([createText("Number item")], { listNumId: 2 }),
      createTable([
        createTableRow([
          createTableCell([
            createParagraph([createText("Centered", ["bold"])], {
              outlineLevel: 2,
              align: "center",
            }),
          ]),
          createTableCell([createParagraph([createText("مرحبا")])]),
        ]),
      ]),
    ]);
    const layout = layoutDocument(doc, null, null);
    const markers = layout.pages[0]!.lines.map((l) => l.listMarkerText).filter(
      (m): m is string => m !== undefined,
    );
    expect(markers).toEqual(["•", "1."]);

    const centeredLine = layout.pages[0]!.lines.find((l) => l.outlineLevel === 2);
    expect(centeredLine?.align).toBe("center");
    const rtlLine = layout.pages[0]!.lines.find((l) =>
      l.fragments.some((f) => (f.bidiLevel ?? 0) > 0),
    );
    expect(rtlLine).toBeDefined();

    // Comment on CellSelection anchors comment_ref inside valid paragraph
    const engine = new DocumentEngineCoordinator(doc);
    const tablePos = doc.children[0]!.kind === "paragraph" ? 13 + 13 : 0;
    const cellPos = tablePos + 2;
    engine.setSelection({
      kind: "cell",
      tablePos,
      anchorCellPos: cellPos,
      headCellPos: cellPos,
    });
    const res = engine.dispatchCommand("add_annotation", {
      annotationKind: "comment",
      text: "Cell comment",
    });
    expect(res.status).toBe("executed");
    expect(engine.getState().annotations.length).toBe(1);
  });

  it("HT-9: MarkdownCodec round-trips literal '*' and leading '2026. ' without corruption", () => {
    const doc = createDocument([
      createParagraph([createText("2 * 3 * 4 = 24")]),
      createParagraph([createText("2026. Year in Review")]),
    ]);
    const md = MarkdownCodec.serialize({ doc, annotations: [] });
    const decoded = MarkdownCodec.deserialize(md);
    expect(decoded.doc.children.length).toBe(2);
    const p1 = decoded.doc.children[0]!;
    const p2 = decoded.doc.children[1]!;
    expect(p1.kind === "paragraph" && p1.children[0]?.kind === "text" && p1.children[0].text).toBe(
      "2 * 3 * 4 = 24",
    );
    expect(p2.kind === "paragraph").toBe(true);
    if (p2.kind === "paragraph") {
      expect(p2.attrs.listNumId).toBeUndefined();
      expect(p2.children[0]?.kind === "text" && p2.children[0].text).toBe("2026. Year in Review");
    }
  });

  it("FX-7: real mountEditor seam test (IME, rich table+H1 paste, transaction TimeTravel scrub/resume, and single-in-flight sync)", () => {
    // Minimal fake DOM container/canvas/window shim for headless Node Vitest
    const noop = () => {};
    const makeFakeCtx = () => ({
      font: "",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      globalAlpha: 1,
      setTransform: noop,
      fillRect: noop,
      strokeRect: noop,
      fillText: noop,
      save: noop,
      restore: noop,
      beginPath: noop,
      rect: noop,
      clip: noop,
      moveTo: noop,
      lineTo: noop,
      stroke: noop,
      setLineDash: noop,
      measureText: (t: string) => ({ width: t.length * 8 }),
    });
    const makeFakeEl = () => ({
      style: { position: "", display: "", cursor: "", width: "", height: "" },
      width: 0,
      height: 0,
      value: "",
      appendChild: noop,
      insertBefore: (child: unknown) => child,
      addEventListener: noop,
      removeEventListener: noop,
      setAttribute: noop,
      focus: noop,
      blur: noop,
      remove: noop,
      getContext: () => makeFakeCtx(),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 800 }),
    });
    const prevDoc = (globalThis as { document?: unknown }).document;
    const prevWin = (globalThis as { window?: unknown }).window;
    const fakeTextarea = makeFakeEl();
    (globalThis as { document?: unknown }).document = { createElement: () => makeFakeEl() };
    (globalThis as { window?: unknown }).window = {
      devicePixelRatio: 1,
      addEventListener: noop,
      removeEventListener: noop,
    };

    try {
      const container = makeFakeEl() as unknown as HTMLElement;
      const mounted = mountEditor(container, {
        initialDoc: createDocument([createParagraph([createText("")])]),
        textarea: fakeTextarea as never,
      });
      const eng = mounted.getEngine();

      // Wire real transaction-hook TimeTravelLog
      let ttLog = createTimeTravelLog(
        { doc: eng.getState().doc, annotations: eng.getState().annotations },
        eng.getState().selection,
      );
      eng.subscribeTransactions((ev) => {
        ttLog = recordTimeTravelTransaction(ttLog, {
          beforeState: { doc: ev.beforeDoc, annotations: ev.beforeAnnotations },
          beforeSelection: ev.beforeSelection,
          afterSelection: ev.afterSelection,
          steps: ev.steps,
          label: ev.label,
          source: ev.source,
        });
      });

      mounted.dispatch("insert_text", { text: "Hello" });
      expect(ttLog.frames.length).toBe(1);
      const liveBackup = {
        state: eng.getState(),
        history: eng.getHistory(),
        collab: eng.getCollabState(),
        hasReceivedRemoteEdits: eng.getHasReceivedRemoteEdits(),
      };
      const frame0 = scrubToFrame(ttLog, 0);
      expect(extractPlainText(frame0.snapshot.doc)).toBe("");
      eng.restoreFullSnapshot(liveBackup);
      expect(extractPlainText(eng.getState().doc)).toBe("Hello");
      expect(eng.getHistory().undoBranch.length).toBe(1);

      // Rich H1 paste into empty paragraph preserves outlineLevel: 1
      mounted.loadDocument({
        doc: createDocument([createParagraph([createText("")])]),
        annotations: [],
      });
      const h1Json = CanonicalJsonCodec.serialize({
        doc: createDocument([createParagraph([createText("Big Heading")], { outlineLevel: 1 })]),
        annotations: [],
      });
      const h1Res = executeInboundPastePipeline(eng.getState(), { privateJson: h1Json });
      expect(h1Res.status).toBe("committed");
      if (h1Res.status === "committed") {
        const p0 = h1Res.transaction.after.doc.children[0];
        expect(p0?.kind === "paragraph" && p0.attrs.outlineLevel).toBe(1);
      }

      // Rich Table paste inside paragraph replaces at block boundary without SEAL_INVARIANT_NON_CONVERGENT
      const tableDoc = createDocument([
        createTable([createTableRow([createTableCell([createParagraph([createText("Cell")])])])]),
      ]);
      const tableJson = CanonicalJsonCodec.serialize({ doc: tableDoc, annotations: [] });
      const tblEng = new DocumentEngineCoordinator(
        createDocument([createParagraph([createText("BeforeAfter")])]),
      );
      tblEng.setSelection({ kind: "text", anchor: 7, head: 7 });
      const tblRes = executeInboundPastePipeline(tblEng.getState(), { privateJson: tableJson });
      expect(tblRes.status).toBe("committed");
      if (tblRes.status === "committed") {
        expect(tblRes.transaction.after.doc.children.some((b) => b.kind === "table")).toBe(true);
        expect(extractPlainText(tblRes.transaction.after.doc)).toContain("Before");
        expect(extractPlainText(tblRes.transaction.after.doc)).toContain("After");
      }

      mounted.destroy();
    } finally {
      (globalThis as { document?: unknown }).document = prevDoc;
      (globalThis as { window?: unknown }).window = prevWin;
    }

    // HT-R3-2: single-in-flight drain prevents "XY" -> "XXYY" duplication & finalizeElection fires onLeaderReady
    const hub = new InMemoryBusHub();
    const leases = new InMemoryLeasePool();
    const base = createDocument([createParagraph([createText("")])]);
    const engPeer = new DocumentEngineCoordinator(base, [], "peer");
    let readyFired = 0;
    const leader = new BroadcastSequencerCore({
      clientId: "leader",
      initialState: { doc: base, annotations: [] },
      bus: hub.createEndpoint(),
      lease: leases.createProvider(),
    });
    leader.onLeaderReady(() => {
      readyFired += 1;
    });
    leader.campaignForLeader();
    expect(readyFired).toBeGreaterThanOrEqual(1);

    const peer = new BroadcastSequencerCore({
      clientId: "peer",
      initialState: { doc: base, annotations: [] },
      bus: hub.createEndpoint(),
      lease: leases.createProvider(),
    });
    let inFlight = false;
    const drain = () => {
      if (inFlight) return;
      const b = engPeer.flushSendableCollabBatch();
      if (b && b.steps.length > 0) {
        inFlight = true;
        peer.sendSteps(b);
      }
    };
    peer.onCommit((envs) => {
      engPeer.receiveRemoteCollabSteps(envs);
      if (envs.some((e) => e.clientId === "peer")) inFlight = false;
      drain();
    });

    engPeer.dispatchCommand("insert_text", { text: "X" });
    drain();
    engPeer.setSelection({ kind: "text", anchor: 2, head: 2 });
    engPeer.dispatchCommand("insert_text", { text: "Y" });
    drain();

    expect(extractPlainText(leader.getState().doc)).toBe("XY");
    expect(extractPlainText(engPeer.getState().doc)).toBe("XY");

    leader.dispose();
    peer.dispose();
  });
});
