import { describe, expect, it, vi } from "vitest";
import {
  type BroadcastMessageBus,
  BroadcastSequencerCore,
  type BroadcastWireMessage,
  CanonicalJsonCodec,
  CodecValidationError,
  isBroadcastWireMessage,
  type LeaderLeaseProvider,
  MarkdownCodec,
  parseHtmlFragmentToBlocks,
  SandboxFlightQueueTransport,
  StandaloneTransport,
  serializeBlocksToHtmlFragment,
} from "../../src/adapters/index.ts";
import {
  type AnnotationTable,
  contentSize,
  createAtom,
  createDocument,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  DEFAULT_SECTION_PROPS,
  extractPlainText,
  validateDocumentInvariants,
} from "../../src/l0-model/index.ts";
import { Slice } from "../../src/l5-step/index.ts";
import { CollabNetworkSandbox } from "../../src/l7-collab/index.ts";
import type { HeaderFooterCatalog } from "../../src/l8-layout/header-footer.ts";

class InMemoryBus implements BroadcastMessageBus {
  private readonly listeners = new Set<(msg: BroadcastWireMessage) => void>();
  public readonly published: BroadcastWireMessage[] = [];
  public dropPredicate: ((msg: BroadcastWireMessage) => boolean) | undefined;

  public publish(msg: BroadcastWireMessage): void {
    this.published.push(msg);
    if (this.dropPredicate?.(msg)) return;
    for (const listener of [...this.listeners]) {
      listener(msg);
    }
  }

  public subscribe(listener: (msg: BroadcastWireMessage) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

class InMemoryLease implements LeaderLeaseProvider {
  public owner: string | null = null;

  public tryAcquire(clientId: string): boolean {
    if (this.owner === null || this.owner === clientId) {
      this.owner = clientId;
      return true;
    }
    return false;
  }

  public release(clientId: string): void {
    if (this.owner === clientId) {
      this.owner = null;
    }
  }

  public isHeldBy(clientId: string): boolean {
    return this.owner === clientId;
  }
}

describe("DocumentCodecs (.docjson, .md, HTML clipboard)", () => {
  it("round-trips a rich bundle losslessly via CanonicalJsonCodec", () => {
    const table = createTable([
      createTableRow([createTableCell([createParagraph([createText("Header A")])])], {
        isHeader: true,
      }),
      createTableRow([createTableCell([createParagraph([createText("Cell B")])])]),
    ]);
    const doc = createDocument(
      [
        createParagraph(
          [
            createText("Hello ", ["bold"]),
            createAtom("page_number"),
            createText(" of "),
            createAtom("num_pages"),
          ],
          {
            outlineLevel: 1,
            floatingObstacles: [{ id: "flt_1", width: 100, height: 60, offsetY: 12 }],
          },
        ),
        table,
      ],
      { sectionProps: DEFAULT_SECTION_PROPS },
    );
    const annotations: AnnotationTable = [
      {
        id: "bm_1",
        kind: "bookmark",
        start: 1,
        end: 6,
        startAssoc: -1,
        endAssoc: 1,
      },
    ];
    const subflows: HeaderFooterCatalog = {
      sections: [
        {
          slots: {
            "header:default": createDocument([createParagraph([createText("Top Header")])], {
              sectionProps: DEFAULT_SECTION_PROPS,
            }),
          },
        },
      ],
    };

    const raw = CanonicalJsonCodec.serialize({ doc, annotations, subflows });
    const decoded = CanonicalJsonCodec.deserialize(raw);

    expect(decoded.doc).toEqual(doc);
    expect(decoded.annotations).toEqual(annotations);
    expect(decoded.subflows).toEqual(subflows);
    expect(validateDocumentInvariants(decoded.doc, decoded.annotations)).toEqual([]);
  });

  it("rejects tampered/corrupt Canonical DocJSON inputs with CodecValidationError", () => {
    expect(() => CanonicalJsonCodec.deserialize("{not json")).toThrow(CodecValidationError);
    expect(() =>
      CanonicalJsonCodec.deserialize(
        JSON.stringify({ schemaVersion: 99, format: "docengine-canonical-json" }),
      ),
    ).toThrow(CodecValidationError);
    expect(() =>
      CanonicalJsonCodec.deserialize(JSON.stringify({ schemaVersion: 1, format: "wrong-format" })),
    ).toThrow(CodecValidationError);

    const doc = createDocument([createParagraph([createText("abc")])], {
      sectionProps: DEFAULT_SECTION_PROPS,
    });
    const base = JSON.parse(CanonicalJsonCodec.serialize({ doc, annotations: [] })) as {
      doc: Record<string, unknown>;
      annotations: unknown[];
    };

    // Disallowed child kind inside document (text directly in document)
    const badChild = structuredClone(base);
    (badChild.doc.children as unknown[]).push({
      kind: "text",
      id: "bad_t",
      text: "illegal",
      marks: [],
    });
    expect(() => CanonicalJsonCodec.deserialize(JSON.stringify(badChild))).toThrow(
      CodecValidationError,
    );

    // Out-of-bounds annotation
    const badAnnot = structuredClone(base);
    badAnnot.annotations = [
      { id: "bm_oob", kind: "bookmark", start: 0, end: 9999, startAssoc: -1, endAssoc: 1 },
    ];
    expect(() => CanonicalJsonCodec.deserialize(JSON.stringify(badAnnot))).toThrow(
      CodecValidationError,
    );

    // Invalid annotation assoc
    const badAssoc = structuredClone(base);
    badAssoc.annotations = [
      { id: "bm_assoc", kind: "bookmark", start: 0, end: 1, startAssoc: 0, endAssoc: 1 },
    ];
    expect(() => CanonicalJsonCodec.deserialize(JSON.stringify(badAssoc))).toThrow(
      CodecValidationError,
    );

    // Corrupt subflow slot
    const badSubflow = {
      ...base,
      subflows: {
        sections: [
          { slots: { "header:default": { kind: "paragraph", id: "x", attrs: {}, children: [] } } },
        ],
      },
    };
    expect(() => CanonicalJsonCodec.deserialize(JSON.stringify(badSubflow))).toThrow(
      CodecValidationError,
    );
  });

  it("round-trips Markdown headings, lists, marks, atoms, raw angle brackets, and GFM tables", () => {
    const md = [
      "# Title",
      "## Subtitle",
      "- Bullet item",
      "1. Ordered item",
      "Plain **bold** *italic* <u>under</u> and <br>page {PAGE} of {NUMPAGES} &lt;tag&gt;",
      "| H1 | H2 |\n| --- | :---: |\n| c1 | c2 |",
    ].join("\n\n");

    const parsed = MarkdownCodec.deserialize(md);
    expect(validateDocumentInvariants(parsed.doc, parsed.annotations)).toEqual([]);
    expect(parsed.doc.children[0]?.kind).toBe("paragraph");
    if (parsed.doc.children[0]?.kind === "paragraph") {
      expect(parsed.doc.children[0].attrs.outlineLevel).toBe(1);
    }
    if (parsed.doc.children[2]?.kind === "paragraph") {
      expect(parsed.doc.children[2].attrs.listNumId).toBe(1);
    }
    if (parsed.doc.children[3]?.kind === "paragraph") {
      expect(parsed.doc.children[3].attrs.listNumId).toBe(2);
    }

    const tableBlock = parsed.doc.children[5];
    expect(tableBlock?.kind).toBe("table");
    if (tableBlock?.kind === "table") {
      expect(tableBlock.children[0]?.attrs.isHeader).toBe(true);
      expect(tableBlock.children[1]?.attrs.isHeader).toBeUndefined();
    }

    const reserialized = MarkdownCodec.serialize(parsed);
    expect(reserialized).toContain("# Title");
    expect(reserialized).toContain("**bold**");
    expect(reserialized).toContain("<u>under</u>");
    expect(reserialized).toContain("{PAGE}");
    expect(reserialized).toContain("{NUMPAGES}");
    expect(reserialized).toContain("&lt;tag&gt;");
    expect(reserialized).toContain("| H1 | H2 |");
    expect(reserialized).toMatch(/\|\s*-+\s*\|\s*:-+:\s*\|/);

    // Empty markdown produces valid 1-empty-paragraph document
    const empty = MarkdownCodec.deserialize("");
    expect(empty.doc.children.length).toBe(1);
    expect(contentSize(empty.doc)).toBe(2);
    expect(validateDocumentInvariants(empty.doc, [])).toEqual([]);
  });

  it("handles two-space trailing hard break in Markdown", () => {
    const parsed = MarkdownCodec.deserialize("hello  \nworld");
    const p = parsed.doc.children[0];
    expect(p?.kind).toBe("paragraph");
    if (p?.kind === "paragraph") {
      expect(p.children.some((c) => c.kind === "hard_break")).toBe(true);
    }
  });

  it("handles nested marks, GFM escaped pipes, and nested XSS payloads via remark/parse5 ASTs", () => {
    // Nested marks + GFM escaped pipe in table
    const md = [
      "***bold-italic*** and <u>**bold-underline**</u>",
      "",
      "| Col A | Col B |",
      "| --- | --- |",
      "| a\\|b | c |",
    ].join("\n");
    const parsedMd = MarkdownCodec.deserialize(md);
    expect(validateDocumentInvariants(parsedMd.doc, [])).toEqual([]);
    const p0 = parsedMd.doc.children[0];
    expect(p0?.kind).toBe("paragraph");
    if (p0?.kind === "paragraph") {
      const bi = p0.children.find((c) => c.kind === "text" && c.text.includes("bold-italic"));
      expect(bi?.kind === "text" && bi.marks.includes("bold") && bi.marks.includes("italic")).toBe(
        true,
      );
      const bu = p0.children.find((c) => c.kind === "text" && c.text.includes("bold-underline"));
      expect(
        bu?.kind === "text" && bu.marks.includes("bold") && bu.marks.includes("underline"),
      ).toBe(true);
    }
    const tbl = parsedMd.doc.children[1];
    expect(tbl?.kind).toBe("table");
    if (tbl?.kind === "table") {
      const firstBodyCell = tbl.children[1]?.children[0]?.children[0];
      expect(firstBodyCell?.kind === "paragraph" ? extractPlainText(parsedMd.doc) : "").toContain(
        "a|b",
      );
    }

    // Nested XSS payloads via parse5 AST
    const xss =
      `<div><svg onload="alert(1)"><script>alert(2)</script></svg>` +
      `<iframe src="javascript:alert(3)">x</iframe>` +
      `<p><img src=x onerror=alert(4)><b><u>safe</u></b></p></div>`;
    const blocks = parseHtmlFragmentToBlocks(xss);
    const out = serializeBlocksToHtmlFragment(blocks);
    expect(out).not.toContain("script");
    expect(out).not.toContain("svg");
    expect(out).not.toContain("iframe");
    expect(out).not.toContain("onerror");
    expect(out).not.toContain("onload");
    expect(out).not.toContain("javascript:");
    expect(out).toContain("<b><u>safe</u></b>");
  });

  it("sanitizes XSS vectors and out-of-range numeric entities in HtmlClipboardCodec", () => {
    const malicious =
      `<!-- comment -->` +
      `<script>alert(1)</script>` +
      `<style>body{display:none}</style>` +
      `<p onclick="evil()">Hello <a href="javascript:alert(1)">world</a> ` +
      `<b>bold</b> <em>ital</em> <u>u</u><br>&#xFFFFFF;&#xD800;&#65;</p>` +
      `<ul><li>item1</li><li>item2</li></ul>` +
      `<table><tr><th>H</th></tr><tr><td>D</td></tr></table>`;

    const blocks = parseHtmlFragmentToBlocks(malicious);
    const serialized = serializeBlocksToHtmlFragment(blocks);
    expect(serialized).not.toContain("<script");
    expect(serialized).not.toContain("alert(1)");
    expect(serialized).not.toContain("<style");
    expect(serialized).not.toContain("onclick");
    expect(serialized).not.toContain("javascript:");
    expect(serialized).toContain("<b>bold</b>");
    expect(serialized).toContain("<i>ital</i>");
    expect(serialized).toContain("<u>u</u>");
    expect(serialized).toContain("<br>");
    expect(serialized).toContain("A"); // &#65;
    expect(serialized).toContain("<ul><li>item1</li><li>item2</li></ul>");
    expect(serialized).toContain("<table><tr><th>H</th></tr><tr><td>D</td></tr></table>");
  });
});

describe("CollabTransports & BroadcastSequencerCore", () => {
  const makeInitialState = (text = "Start") => ({
    doc: createDocument([createParagraph([createText(text)])], {
      sectionProps: DEFAULT_SECTION_PROPS,
    }),
    annotations: [] as AnnotationTable,
  });

  it("supports StandaloneTransport and SandboxFlightQueueTransport", () => {
    const standalone = new StandaloneTransport("solo");
    const received: number[] = [];
    standalone.onCommit((envs) => {
      received.push(...envs.map((e) => e.version));
    });
    standalone.sendSteps({
      baseVersion: 0,
      clientId: "solo",
      steps: [{ kind: "replace", from: 1, to: 1, slice: new Slice([createText("!")], 0, 0) }],
    });
    expect(received).toEqual([1]);
    standalone.dispose();

    const sandbox = new CollabNetworkSandbox(makeInitialState("Hi"), ["a", "b"]);
    const tA = new SandboxFlightQueueTransport(sandbox, "a");
    tA.sendSteps({
      baseVersion: 0,
      clientId: "a",
      steps: [{ kind: "replace", from: 3, to: 3, slice: new Slice([createText("!")], 0, 0) }],
    });
    const report = tA.flushAll();
    expect(report.allOnlineConverged).toBe(true);
    expect(report.serverPlainText).toBe("Hi!");
    tA.dispose();
  });

  it("enforces fenced election, single-leader persistence, late-join hydration, and gap recovery", () => {
    const bus = new InMemoryBus();
    const lease = new InMemoryLease();
    const persistA = vi.fn();
    const persistB = vi.fn();
    const hydratedC = vi.fn();

    const tabA = new BroadcastSequencerCore({
      clientId: "tab_a",
      initialState: makeInitialState("Init"),
      bus,
      lease,
      settleMs: 0,
      onLeaderPersistDraft: persistA,
    });
    const tabB = new BroadcastSequencerCore({
      clientId: "tab_b",
      initialState: makeInitialState("Init"),
      bus,
      lease,
      settleMs: 0,
      onLeaderPersistDraft: persistB,
    });

    expect(tabA.campaignForLeader()).toBe(true);
    expect(tabA.getIsLeader()).toBe(true);
    expect(tabA.getTerm()).toBe(1);

    // Concurrent edits from A and B
    tabA.applyAndProposeLocalSteps([
      { kind: "replace", from: 5, to: 5, slice: new Slice([createText(" A")], 0, 0) },
    ]);
    tabB.applyAndProposeLocalSteps([
      { kind: "replace", from: 5, to: 5, slice: new Slice([createText(" B")], 0, 0) },
    ]);

    expect(persistA).toHaveBeenCalledTimes(2);
    expect(persistB).not.toHaveBeenCalled();
    expect(extractPlainText(tabA.getState().doc)).toBe(extractPlainText(tabB.getState().doc));
    expect(tabA.getVersion()).toBe(2);

    // Drop a stale-term message from an old term (term 0 < 1)
    bus.publish({
      kind: "COMMIT",
      term: 0,
      envelopes: [
        {
          version: 99,
          clientId: "ghost",
          step: { kind: "replace", from: 1, to: 1, slice: new Slice([createText("Z")], 0, 0) },
        },
      ],
    });
    expect(tabB.getVersion()).toBe(2);

    // Late-joining Tab C starts in SYNCING and receives leader snapshot
    const tabC = new BroadcastSequencerCore({
      clientId: "tab_c",
      initialState: makeInitialState(""),
      bus,
      lease,
      settleMs: 0,
      lateJoin: true,
      onSnapshotHydrated: hydratedC,
    });
    expect(hydratedC).toHaveBeenCalledTimes(1);
    expect(tabC.getMode()).toBe("LIVE");
    expect(tabC.getVersion()).toBe(2);
    expect(extractPlainText(tabC.getState().doc)).toBe(extractPlainText(tabA.getState().doc));

    // Drop one COMMIT packet to force GAP_REQ recovery on Tab B
    let droppedOnce = false;
    bus.dropPredicate = (msg) => {
      if (msg.kind === "COMMIT" && msg.envelopes[0]?.version === 3 && !droppedOnce) {
        droppedOnce = true;
        return true;
      }
      return false;
    };
    tabA.applyAndProposeLocalSteps([
      { kind: "replace", from: 1, to: 1, slice: new Slice([createText("1")], 0, 0) },
    ]);
    bus.dropPredicate = undefined;
    tabA.applyAndProposeLocalSteps([
      { kind: "replace", from: 1, to: 1, slice: new Slice([createText("2")], 0, 0) },
    ]);
    expect(tabB.getVersion()).toBe(4);
    expect(extractPlainText(tabB.getState().doc)).toBe(extractPlainText(tabA.getState().doc));

    // Simulate leader Tab A crash & failover to Tab B at term 2
    tabA.dispose();
    expect(tabB.campaignForLeader()).toBe(true);
    expect(tabB.getTerm()).toBe(2);
    tabB.applyAndProposeLocalSteps([
      { kind: "replace", from: 1, to: 1, slice: new Slice([createText("!")], 0, 0) },
    ]);
    expect(persistB).toHaveBeenCalledTimes(1);
    expect(extractPlainText(tabC.getState().doc)).toBe(extractPlainText(tabB.getState().doc));
    expect(tabC.getVersion()).toBe(5);

    tabB.dispose();
    tabC.dispose();
  });

  it("scopes Header/Footer subflow OT rebasing per zoneId without shifting body offsets", () => {
    const bus = new InMemoryBus();
    const lease = new InMemoryLease();
    const initialSubflows: HeaderFooterCatalog = {
      sections: [
        {
          slots: {
            "header:default": createDocument([createParagraph([createText("HDR")])], {
              sectionProps: DEFAULT_SECTION_PROPS,
            }),
          },
        },
      ],
    };

    const tabA = new BroadcastSequencerCore({
      clientId: "tab_a",
      initialState: makeInitialState("BODY123"),
      initialSubflows,
      bus,
      lease,
      settleMs: 0,
    });
    const tabB = new BroadcastSequencerCore({
      clientId: "tab_b",
      initialState: makeInitialState("BODY123"),
      initialSubflows,
      bus,
      lease,
      settleMs: 0,
    });

    expect(tabA.campaignForLeader()).toBe(true);

    // Edit header at pos=2 (must NOT shift body pos=5!)
    tabA.applyAndProposeSubflowSteps("header:default", [
      { kind: "replace", from: 2, to: 2, slice: new Slice([createText("XYZ")], 0, 0) },
    ]);
    // Edit body at pos=5 on Tab B
    tabB.applyAndProposeLocalSteps([
      { kind: "replace", from: 5, to: 5, slice: new Slice([createText("!")], 0, 0) },
    ]);

    expect(tabA.getSubflowZoneVersion("header:default")).toBe(1);
    expect(tabB.getSubflowZoneVersion("header:default")).toBe(1);
    expect(tabA.getVersion()).toBe(1);
    expect(tabB.getVersion()).toBe(1);

    const hdrA = tabA.getSubflowZoneDoc("header:default");
    const hdrB = tabB.getSubflowZoneDoc("header:default");
    expect(hdrA && extractPlainText(hdrA)).toBe("HXYZDR");
    expect(hdrB && extractPlainText(hdrB)).toBe("HXYZDR");
    expect(extractPlainText(tabA.getState().doc)).toBe("BODY!123");
    expect(extractPlainText(tabB.getState().doc)).toBe("BODY!123");

    // Late-joining Tab C receives BOTH body and subflows in SNAPSHOT
    const tabC = new BroadcastSequencerCore({
      clientId: "tab_c",
      initialState: makeInitialState(""),
      bus,
      lease,
      settleMs: 0,
      lateJoin: true,
    });
    expect(extractPlainText(tabC.getState().doc)).toBe("BODY!123");
    const hdrC = tabC.getSubflowZoneDoc("header:default");
    expect(hdrC && extractPlainText(hdrC)).toBe("HXYZDR");

    tabA.dispose();
    tabB.dispose();
    tabC.dispose();
  });

  it("isBroadcastWireMessage rejects malformed structured-clone payloads instead of blind-casting", () => {
    expect(isBroadcastWireMessage({ kind: "COMMIT", term: 1, envelopes: [] })).toBe(true);
    expect(
      isBroadcastWireMessage({
        kind: "LEADER_CLAIM",
        term: 2,
        leaderId: "tab_a",
        knownVersion: 0,
      }),
    ).toBe(true);
    expect(isBroadcastWireMessage(null)).toBe(false);
    expect(isBroadcastWireMessage("COMMIT")).toBe(false);
    expect(isBroadcastWireMessage({ kind: "COMMIT", term: "1", envelopes: [] })).toBe(false);
    expect(isBroadcastWireMessage({ kind: "COMMIT", term: 1, envelopes: [{ version: "x" }] })).toBe(
      false,
    );
    expect(
      isBroadcastWireMessage({
        kind: "PROPOSE",
        term: 1,
        clientId: "a",
        reqId: "r",
        baseVersion: 0,
        steps: "not-an-array",
      }),
    ).toBe(false);
    expect(isBroadcastWireMessage({ kind: "UNKNOWN_KIND", term: 1 })).toBe(false);
  });
});
