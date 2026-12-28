import { describe, expect, it } from "vitest";
import { CanvasTextMeasurer } from "../../host/canvas-measurer.ts";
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
  createText,
  type DocumentNode,
} from "../../src/l0-model/index.ts";
import {
  DocumentEngineCoordinator,
  HeaderFooterSubflowSessionManager,
  stepFormatPainterStatechart,
} from "../../src/l1-input/index.ts";
import { resolveTextUnitRange, stepVerticalCaret } from "../../src/l8-layout/index.ts";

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
});
