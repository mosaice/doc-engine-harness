import { describe, expect, it } from "vitest";
import {
  type BroadcastMessageBus,
  BroadcastSequencerCore,
  type BroadcastWireMessage,
  CanonicalJsonCodec,
  CodecValidationError,
  type LeaderLeaseProvider,
  MarkdownCodec,
  parseHtmlFragmentToBlocks,
  serializeBlocksToHtmlFragment,
} from "../../src/adapters/index.ts";
import {
  addMark,
  canonicalizeMarks,
  createDocument,
  createParagraph,
  createSectionBreak,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  DEFAULT_SECTION_PROPS,
  extractMarksAtPos,
  extractPlainText,
  findMarkByType,
  hasExactMark,
  hasMarkType,
  isValidMark,
  type Mark,
  mergeMarks,
  normalizeMark,
  removeMark,
  type SectionBreakNode,
  sameMark,
  sameMarks,
  serializeMarkKey,
  serializeMarkSetKey,
  validateDocumentInvariants,
} from "../../src/l0-model/index.ts";
import {
  DocumentEngineCoordinator,
  HeaderFooterSubflowSessionManager,
} from "../../src/l1-input/index.ts";
import { commitSelectionWrite, selectionComparisonKey } from "../../src/l2-selection/index.ts";
import {
  applyFormatPainterMarks,
  planFormatPainterMarkOperations,
  resolveGoverningSectionProps,
} from "../../src/l3-commands/index.ts";
import {
  applyStep,
  invertStep,
  type KernelDocState,
  type MarkStep,
  Slice,
} from "../../src/l5-step/index.ts";
import { AuthoritativeCollabServer } from "../../src/l7-collab/index.ts";
import {
  extractSectionPropsList,
  layoutDocument,
  resolveFragmentFontSpec,
} from "../../src/l8-layout/index.ts";

class InMemoryBus implements BroadcastMessageBus {
  private readonly listeners = new Set<(msg: BroadcastWireMessage) => void>();
  public publish(msg: BroadcastWireMessage): void {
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
    if (this.owner === clientId) this.owner = null;
  }
  public isHeldBy(clientId: string): boolean {
    return this.owner === clientId;
  }
}

describe("Phase 3: Native Table Width Mode (px), Forward Sectioning & Parameterized Marks", () => {
  it("supports native preferredWidthMode 'px' alongside 'auto' and 'pct'", () => {
    const tblPx = createTable(
      [createTableRow([createTableCell([createParagraph([createText("A")])])])],
      { preferredWidthMode: "px", preferredWidthValue: 480, tblLayout: "fixed" },
    );
    const tblPct = createTable(
      [createTableRow([createTableCell([createParagraph([createText("B")])])])],
      { preferredWidthMode: "pct", preferredWidthValue: 80 },
    );
    const tblAuto = createTable(
      [createTableRow([createTableCell([createParagraph([createText("C")])])])],
      { preferredWidthMode: "auto" },
    );
    const doc = createDocument([tblPx, tblPct, tblAuto]);
    expect(validateDocumentInvariants(doc)).toEqual([]);

    const decoded = CanonicalJsonCodec.deserialize(
      CanonicalJsonCodec.serialize({ doc, annotations: [] }),
    );
    expect(decoded.doc).toEqual(doc);
  });

  it("governs Section 0 from doc.attrs.sectionProps and subsequent sections from explicit section_break blocks", () => {
    const sec0 = { ...DEFAULT_SECTION_PROPS, headerText: "S0" };
    const sec1 = {
      ...DEFAULT_SECTION_PROPS,
      orientation: "landscape" as const,
      pageWidth: 842,
      pageHeight: 595,
      headerText: "S1",
      pageNumberStart: 10,
    };
    const sec2 = {
      ...DEFAULT_SECTION_PROPS,
      sectionType: "continuous" as const,
      headerText: "S2",
    };

    const doc = createDocument(
      [
        createParagraph([createText("Intro")]),
        createSectionBreak(sec1, "sb_1"),
        createParagraph([createText("Wide")]),
        createSectionBreak(sec2, "sb_2"),
        createParagraph([createText("Cont")]),
      ],
      { sectionProps: sec0 },
    );

    expect(extractSectionPropsList(doc)).toEqual([sec0, sec1, sec2]);

    // Section 0 position (inside "Intro")
    const gov0 = resolveGoverningSectionProps(doc, 2);
    expect(gov0.ownerPos).toBe(-1);
    expect(gov0.sectionIndex).toBe(0);
    expect(gov0.props.orientation).toBe("portrait");

    // Section 1 position (inside "Wide": p0=[0..7), sb1=[7..8), p1=[8..14))
    const gov1 = resolveGoverningSectionProps(doc, 9);
    expect(gov1.ownerPos).toBe(7);
    expect(gov1.sectionIndex).toBe(1);
    expect(gov1.props.orientation).toBe("landscape");

    // Layout: sec0 -> page 0 (portrait, display 1); sec1 (nextPage) -> page 1 (landscape, display 10);
    // sec2 (continuous) stays on page 1 without breaking!
    const layout = layoutDocument(doc);
    expect(layout.pages.length).toBe(2);
    expect(layout.pages[0]?.pageWidth).toBe(595);
    expect(layout.pages[0]?.displayPageNumber).toBe(1);
    expect(layout.pages[1]?.pageWidth).toBe(842);
    expect(layout.pages[1]?.displayPageNumber).toBe(10);
    expect(layout.pages[1]?.lines.map((l) => l.fragments.map((f) => f.text).join(""))).toEqual([
      "Wide",
      "Cont",
    ]);

    // Toggling orientation in Section 1 modifies ONLY sb_1, leaving doc.attrs.sectionProps intact
    const engine = new DocumentEngineCoordinator(doc);
    engine.setSelection({ kind: "text", anchor: 9, head: 9 });
    const orientRes = engine.dispatchCommand("set_section_orientation");
    expect(orientRes.status).toBe("executed");
    expect(engine.getState().doc.attrs.sectionProps.orientation).toBe("portrait");
    const updatedSb = engine.getState().doc.children[1] as SectionBreakNode;
    expect(updatedSb.attrs.sectionProps.orientation).toBe("portrait");
    expect(updatedSb.attrs.sectionProps.pageWidth).toBe(595);

    // Undo restores landscape on sb_1
    expect(engine.undo()).toBe(true);
    const restoredSb = engine.getState().doc.children[1] as SectionBreakNode;
    expect(restoredSb.attrs.sectionProps.orientation).toBe("landscape");
  });

  it("handles forward Delete and backward Backspace across section_break (including next to tables)", () => {
    const doc = createDocument([
      createParagraph([createText("Left")]),
      createSectionBreak(DEFAULT_SECTION_PROPS),
      createParagraph([createText("Right")]),
    ]);
    const engine = new DocumentEngineCoordinator(doc);

    // Forward Delete at end of "Left" (pos 5) deletes section_break and joins paragraphs
    engine.setSelection({ kind: "text", anchor: 5, head: 5 });
    expect(engine.dispatchCommand("delete_forward").status).toBe("executed");
    expect(engine.getState().doc.children.length).toBe(1);
    expect(extractPlainText(engine.getState().doc)).toBe("LeftRight");

    // Undo restores explicit section_break
    expect(engine.undo()).toBe(true);
    expect(engine.getState().doc.children.length).toBe(3);
    expect(engine.getState().doc.children[1]?.kind).toBe("section_break");

    // Standalone section_break after a table: Backspace at start of following paragraph removes only the break
    const tableDoc = createDocument([
      createTable([createTableRow([createTableCell([createParagraph([createText("T")])])])]),
      createSectionBreak(DEFAULT_SECTION_PROPS),
      createParagraph([createText("After")]),
    ]);
    const tblEngine = new DocumentEngineCoordinator(tableDoc);
    // Table size = 2 (tbl) + 2 (tr) + 2 (tc) + 3 (<p>T</p>) = 9; sb at [9..10); p opens at 10, inner start = 11
    tblEngine.setSelection({ kind: "text", anchor: 11, head: 11 });
    expect(tblEngine.dispatchCommand("delete_backward").status).toBe("executed");
    expect(tblEngine.getState().doc.children.map((b) => b.kind)).toEqual(["table", "paragraph"]);
    expect(validateDocumentInvariants(tblEngine.getState().doc)).toEqual([]);
  });

  it("rejects section_break inside table_cell at L0 validation and Codec deserialization", () => {
    const illegalDoc = createDocument([
      createTable([createTableRow([createTableCell([createSectionBreak(DEFAULT_SECTION_PROPS)])])]),
    ]);
    expect(
      validateDocumentInvariants(illegalDoc).some((i) => i.code === "SCHEMA_ILLEGAL_CHILD"),
    ).toBe(true);
    expect(() => CanonicalJsonCodec.serialize({ doc: illegalDoc, annotations: [] })).toThrow(
      CodecValidationError,
    );
  });

  it("normalizes, compares, merges, and validates parameterized Marks through L0 single-exit utilities", () => {
    expect(normalizeMark({ type: "bold" })).toBe("bold");
    expect(normalizeMark({ type: "bold", attrs: {} })).toBe("bold");

    const linkA: Mark = { type: "link", attrs: { title: "Docs", href: "https://doc.dev" } };
    const linkB: Mark = { type: "link", attrs: { href: "https://doc.dev", title: "Docs" } };
    expect(sameMark(linkA, linkB)).toBe(true);
    expect(serializeMarkKey(linkA)).toBe(serializeMarkKey(linkB));

    const red: Mark = { type: "text_color", attrs: { color: "#e11d48" } };
    const blue: Mark = { type: "text_color", attrs: { color: "#2563eb" } };
    expect(sameMark(red, blue)).toBe(false);

    // Same-type replacement in canonicalizeMarks & addMark
    const set1 = canonicalizeMarks([linkA, "italic", red, "bold", blue]);
    expect(sameMarks(addMark(set1, blue), set1)).toBe(true);
    expect(serializeMarkSetKey(set1)).toContain("text_color");
    expect(set1).toEqual([
      "bold",
      "italic",
      { type: "text_color", attrs: { color: "#2563eb" } },
      { type: "link", attrs: { href: "https://doc.dev", title: "Docs" } },
    ]);
    expect(hasMarkType(set1, "text_color")).toBe(true);
    expect(hasExactMark(set1, blue)).toBe(true);
    expect(hasExactMark(set1, red)).toBe(false);
    expect(findMarkByType(set1, "link")).toEqual(normalizeMark(linkB));

    // Exact vs type-level removal
    expect(sameMarks(removeMark(set1, red), set1)).toBe(true); // mismatched attrs -> no-op
    expect(hasMarkType(removeMark(set1, blue), "text_color")).toBe(false);
    expect(hasMarkType(removeMark(set1, "link"), "link")).toBe(false);

    // Merge preserves non-overlapping marks and overrides matching MarkType
    const merged = mergeMarks(set1, [red, { type: "font_size", attrs: { sizePx: 18 } }]);
    expect(hasExactMark(merged, red)).toBe(true);
    expect(hasExactMark(merged, { type: "font_size", attrs: { sizePx: 18 } })).toBe(true);
    expect(hasMarkType(merged, "bold")).toBe(true);

    // Runtime validation rejects malformed marks
    expect(isValidMark("bold")).toBe(true);
    expect(isValidMark(linkA)).toBe(true);
    expect(isValidMark("unknown_mark")).toBe(false);
    expect(isValidMark({ type: "link", attrs: { href: "ok" }, extra: 1 })).toBe(false);
    expect(isValidMark({ type: "font_size", attrs: { sizePx: Number.NaN } })).toBe(false);
    expect(isValidMark({ type: "link", attrs: { nested: { a: 1 } } })).toBe(false);

    // L8 resolveFragmentFontSpec reflects parameterized marks, and layoutDocument wraps wider font_size
    const style = resolveFragmentFontSpec(merged);
    expect(style.fontWeight).toBe(700);
    expect(style.fontStyle).toBe("italic");
    expect(style.fontSizePx).toBe(18);
    expect(style.color).toBe("#e11d48");
    expect(style.underline).toBe(true); // link implies underline

    const sampleText = "Parameterized font size line wrapping check ".repeat(3);
    const defaultLayout = layoutDocument(
      createDocument([createParagraph([createText(sampleText)])]),
    );
    const largeLayout = layoutDocument(
      createDocument([
        createParagraph([createText(sampleText, [{ type: "font_size", attrs: { sizePx: 24 } }])]),
      ]),
    );
    expect(largeLayout.pages[0]!.lines.length).toBeGreaterThan(
      defaultLayout.pages[0]!.lines.length,
    );
  });

  it("inverts parameterized MarkStep accurately across mixed/overwritten spans", () => {
    const red: Mark = { type: "text_color", attrs: { color: "#e11d48" } };
    const blue: Mark = { type: "text_color", attrs: { color: "#2563eb" } };
    const link: Mark = { type: "link", attrs: { href: "https://example.com" } };
    const doc = createDocument([
      createParagraph([
        createText("AA", [red]),
        createText("BB", []),
        createText("CC", [blue, link]),
      ]),
    ]);
    const initial: KernelDocState = { doc, annotations: [] };

    const projectRuns = (d: typeof doc) => {
      const p = d.children[0];
      return p && p.kind === "paragraph"
        ? p.children.map((c) => (c.kind === "text" ? { text: c.text, marks: c.marks } : c))
        : [];
    };

    // Overwrite color across "AABBCC" [1..7) with blue
    const stepAdd: MarkStep = { kind: "mark", op: "add", from: 1, to: 7, mark: blue };
    const afterAdd = applyStep(initial, stepAdd);
    const invAdd = invertStep(initial, stepAdd);
    let restored = afterAdd;
    for (const inv of invAdd) {
      restored = applyStep(restored, inv);
    }
    expect(projectRuns(restored.doc)).toEqual(projectRuns(initial.doc));
    expect(validateDocumentInvariants(restored.doc)).toEqual([]);

    // Bare remove "link" across [1..7) restores exact link attrs on "CC"
    const stepRem: MarkStep = { kind: "mark", op: "remove", from: 1, to: 7, mark: "link" };
    const afterRem = applyStep(initial, stepRem);
    expect(extractMarksAtPos(afterRem.doc, 5)).toEqual([blue]);
    const invRem = invertStep(initial, stepRem);
    let restoredRem = afterRem;
    for (const inv of invRem) {
      restoredRem = applyStep(restoredRem, inv);
    }
    expect(projectRuns(restoredRem.doc)).toEqual(projectRuns(initial.doc));
    expect(validateDocumentInvariants(restoredRem.doc)).toEqual([]);
  });

  it("supports parameterized marks in L2 storedMarks, selectionComparisonKey, FormatPainter, and subflows", () => {
    const red: Mark = { type: "text_color", attrs: { color: "#e11d48" } };
    const blue: Mark = { type: "text_color", attrs: { color: "#2563eb" } };
    const link: Mark = { type: "link", attrs: { href: "https://docengine.dev", title: "Home" } };

    const doc = createDocument([
      createParagraph([
        createText("Source ", ["bold", red, link]),
        createText("Target", ["italic", blue]),
      ]),
    ]);

    // Distinct parameterized storedMarks MUST produce distinct selectionComparisonKey (no [object Object] collision)
    const selRed = commitSelectionWrite(doc, {
      kind: "text",
      anchor: 1,
      head: 1,
      storedMarks: [red],
    });
    const selBlue = commitSelectionWrite(doc, {
      kind: "text",
      anchor: 1,
      head: 1,
      storedMarks: [blue],
    });
    expect(selectionComparisonKey(selRed)).not.toBe(selectionComparisonKey(selBlue));

    // set_mark on collapsed caret updates storedMarks and stamps inserted text
    const engine = new DocumentEngineCoordinator(doc);
    engine.setSelection({ kind: "text", anchor: 8, head: 8 });
    const pendingRes = engine.dispatchCommand("set_mark", { mark: link, op: "add" });
    expect(pendingRes.status).toBe("selection_only");
    expect(hasExactMark(engine.getState().selection.storedMarks, link)).toBe(true);
    engine.dispatchCommand("insert_text", { text: "X" });
    expect(hasExactMark(extractMarksAtPos(engine.getState().doc, 8), link)).toBe(true);

    // FormatPainter copies parameterized marks & removes target-only marks
    const sourceMarks = extractMarksAtPos(doc, 2);
    const ops = planFormatPainterMarkOperations(doc, 8, 14, sourceMarks);
    expect(ops.length).toBeGreaterThanOrEqual(4);

    const fpRes = applyFormatPainterMarks(
      {
        revision: 0,
        doc,
        annotations: [],
        selection: commitSelectionWrite(doc, { kind: "text", anchor: 8, head: 14 }, "init"),
      },
      sourceMarks,
    );
    expect(fpRes.status).toBe("executed");
    if (fpRes.status === "executed") {
      expect(fpRes.transaction.steps.length).toBeGreaterThanOrEqual(4);
      expect(extractMarksAtPos(fpRes.nextState.doc, 9)).toEqual(canonicalizeMarks(sourceMarks));
    }

    // Subflow FormatPainter also applies parameterized marks in a single undoable step
    const subflows = new HeaderFooterSubflowSessionManager(doc);
    expect(subflows.openSubflowSession(0, "header").opened).toBe(true);
    subflows.setSubflowSelection({ kind: "text", anchor: 1, head: 5 });
    const subOutcome = subflows.applySubflowFormatPainterMarks(["bold", red]);
    expect(subOutcome.status).toBe("executed");
    if (subOutcome.status === "executed") {
      expect(subOutcome.transaction.steps.length).toBeGreaterThanOrEqual(2);
    }
    expect(extractMarksAtPos(subflows.getActiveSession()!.state.doc, 2)).toEqual(
      canonicalizeMarks(["bold", red]),
    );
    expect(subflows.undoSubflow()).toBe(true);
    expect(extractMarksAtPos(subflows.getActiveSession()!.state.doc, 2)).toEqual([]);
  });

  it("converges concurrent parameterized MarkSteps across OT rebase and selective undo", () => {
    const initialDoc = createDocument([createParagraph([createText("HelloWorld")])]);
    const server = new AuthoritativeCollabServer({ doc: initialDoc, annotations: [] });
    const peerA = new DocumentEngineCoordinator(initialDoc, [], "peer_A");
    const peerB = new DocumentEngineCoordinator(initialDoc, [], "peer_B");

    const linkA: Mark = { type: "link", attrs: { href: "https://a.example" } };
    const colorB: Mark = { type: "text_color", attrs: { color: "#059669" } };

    // Peer A applies link to "World" [6..11)
    peerA.setSelection({ kind: "text", anchor: 6, head: 11 });
    peerA.dispatchCommand("set_mark", { mark: linkA, op: "add" });

    // Peer B concurrently inserts ">>" at start and colors "Hello" [3..8)
    peerB.setSelection({ kind: "text", anchor: 1, head: 1 });
    peerB.dispatchCommand("insert_text", { text: ">>" });
    peerB.setSelection({ kind: "text", anchor: 3, head: 13 });
    peerB.dispatchCommand("set_mark", { mark: colorB, op: "add" });

    // Flush B first -> server accepts -> A rebases -> A flushes -> B receives
    const accB = server.submitBatch(peerB.flushSendableCollabBatch()!);
    expect(accB.accepted).toBe(true);
    if (accB.accepted) {
      peerA.receiveRemoteCollabSteps(accB.newEnvelopes);
      peerB.receiveRemoteCollabSteps(accB.newEnvelopes);
    }
    const accA = server.submitBatch(peerA.flushSendableCollabBatch()!);
    expect(accA.accepted).toBe(true);
    if (accA.accepted) {
      peerA.receiveRemoteCollabSteps(accA.newEnvelopes);
      peerB.receiveRemoteCollabSteps(accA.newEnvelopes);
    }

    expect(extractPlainText(peerA.getState().doc)).toBe(">>HelloWorld");
    expect(extractPlainText(peerB.getState().doc)).toBe(">>HelloWorld");
    // "World" shifted by +2 -> pos 8..13 has BOTH colorB and linkA on both peers
    expect(extractMarksAtPos(peerA.getState().doc, 9)).toEqual(canonicalizeMarks([colorB, linkA]));
    expect(extractMarksAtPos(peerB.getState().doc, 9)).toEqual(canonicalizeMarks([colorB, linkA]));

    // Peer A selective undo removes ONLY linkA, keeping Peer B's ">>" and colorB!
    expect(peerA.undo()).toBe(true);
    expect(extractPlainText(peerA.getState().doc)).toBe(">>HelloWorld");
    expect(extractMarksAtPos(peerA.getState().doc, 9)).toEqual([colorB]);
  });

  it("round-trips parameterized marks and section_break through Codecs and BroadcastSequencerCore", () => {
    const red: Mark = { type: "text_color", attrs: { color: "#e11d48" } };
    const highlight: Mark = { type: "highlight", attrs: { color: "#fef08a" } };
    const fontSize: Mark = { type: "font_size", attrs: { sizePx: 18 } };
    const link: Mark = { type: "link", attrs: { href: "https://docengine.dev", title: "Spec" } };

    const doc = createDocument([
      createParagraph([
        createText("Visit ", ["bold", red]),
        createText("Docs", [highlight, fontSize, link]),
      ]),
      createSectionBreak({
        ...DEFAULT_SECTION_PROPS,
        orientation: "landscape",
        pageWidth: 842,
        pageHeight: 595,
      }),
      createParagraph([createText("Page Two")]),
    ]);

    // 1. CanonicalJsonCodec round-trip & malformed mark rejection
    const json = CanonicalJsonCodec.serialize({ doc, annotations: [] });
    const decodedJson = CanonicalJsonCodec.deserialize(json);
    expect(decodedJson.doc).toEqual(doc);

    const corruptMarkPayload = JSON.parse(json) as {
      doc: { children: Array<{ children?: Array<{ marks?: unknown[] }> }> };
    };
    corruptMarkPayload.doc.children[0]!.children![0]!.marks = [
      { type: "link", attrs: { bad: { nested: true } } },
    ];
    expect(() => CanonicalJsonCodec.deserialize(JSON.stringify(corruptMarkPayload))).toThrow(
      CodecValidationError,
    );

    // 2. MarkdownCodec round-trips link mark + thematicBreak section_break and drops javascript: links
    const md = MarkdownCodec.serialize({ doc, annotations: [] });
    expect(md).toContain('[Docs](https://docengine.dev "Spec")');
    expect(md).toContain("***");
    const fromMd = MarkdownCodec.deserialize(md);
    expect(validateDocumentInvariants(fromMd.doc)).toEqual([]);
    expect(fromMd.doc.children.some((b) => b.kind === "section_break")).toBe(true);
    const mdLinkMarks = extractMarksAtPos(fromMd.doc, 8);
    expect(hasExactMark(mdLinkMarks, link)).toBe(true);

    const unsafeMd = MarkdownCodec.deserialize("[click](javascript:alert(1))");
    expect(hasMarkType(extractMarksAtPos(unsafeMd.doc, 2), "link")).toBe(false);

    // 3. HtmlClipboardCodec round-trips parameterized marks while sanitizing XSS vectors
    const html = serializeBlocksToHtmlFragment(doc.children);
    expect(html).toContain('href="https://docengine.dev"');
    expect(html).toContain("color:#e11d48");
    expect(html).toContain("background-color:#fef08a");
    expect(html).toContain("font-size:18px");

    const parsedHtmlBlocks = parseHtmlFragmentToBlocks(html);
    const htmlDoc = createDocument(parsedHtmlBlocks);
    expect(hasExactMark(extractMarksAtPos(htmlDoc, 2), red)).toBe(true);
    expect(hasExactMark(extractMarksAtPos(htmlDoc, 8), link)).toBe(true);
    expect(hasExactMark(extractMarksAtPos(htmlDoc, 8), highlight)).toBe(true);
    expect(hasExactMark(extractMarksAtPos(htmlDoc, 8), fontSize)).toBe(true);

    const xssHtml = parseHtmlFragmentToBlocks(
      '<p><a href="javascript:alert(1)" onclick="evil()">bad</a>' +
        '<span style="color:expression(alert(1));font-family:url(evil)">ok</span></p>',
    );
    const xssDoc = createDocument(xssHtml);
    expect(hasMarkType(extractMarksAtPos(xssDoc, 2), "link")).toBe(false);
    expect(hasMarkType(extractMarksAtPos(xssDoc, 5), "text_color")).toBe(false);
    expect(hasMarkType(extractMarksAtPos(xssDoc, 5), "font_family")).toBe(false);

    // 4. BroadcastSequencerCore propagates section_break ReplaceStep & parameterized MarkStep
    const bus = new InMemoryBus();
    const lease = new InMemoryLease();
    const init = {
      doc: createDocument([createParagraph([createText("TabSync")])]),
      annotations: [],
    };
    const tabA = new BroadcastSequencerCore({
      clientId: "tab_a",
      initialState: init,
      bus,
      lease,
      settleMs: 0,
    });
    const tabB = new BroadcastSequencerCore({
      clientId: "tab_b",
      initialState: init,
      bus,
      lease,
      settleMs: 0,
    });
    expect(tabA.campaignForLeader()).toBe(true);

    tabA.applyAndProposeLocalSteps([
      { kind: "mark", op: "add", from: 1, to: 8, mark: link },
      {
        kind: "replace",
        from: 4,
        to: 4,
        slice: new Slice(
          [createParagraph([]), createSectionBreak(DEFAULT_SECTION_PROPS), createParagraph([])],
          1,
          1,
        ),
      },
    ]);

    expect(tabB.getState().doc.children.map((b) => b.kind)).toEqual([
      "paragraph",
      "section_break",
      "paragraph",
    ]);
    expect(hasExactMark(extractMarksAtPos(tabB.getState().doc, 2), link)).toBe(true);
    tabA.dispose();
    tabB.dispose();
  });
});
