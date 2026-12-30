import { describe, expect, it } from "vitest";
import { HostTimeTravelSession } from "../../host/harness-runtime.ts";
import {
  CanonicalJsonCodec,
  isSafeCssColor as codecIsSafeCssColor,
  isSafeHref as codecIsSafeHref,
  MarkdownCodec,
  parseHtmlFragmentToBlocks,
  serializeBlocksToHtmlFragment,
} from "../../src/adapters/codecs/index.ts";
import {
  createDocument,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  extractMarksAtPos,
  findMarkByType,
  getMarkAttrs,
  hasExactMark,
  hasMarkType,
  isSafeCssColor,
  isSafeHref,
  isValidMark,
  type Mark,
  nodeSize,
  validateDocumentInvariants,
} from "../../src/l0-model/index.ts";
import {
  DocumentEngineCoordinator,
  HeaderFooterSubflowSessionManager,
} from "../../src/l1-input/index.ts";
import { commitSelectionWrite } from "../../src/l2-selection/index.ts";
import {
  applyFormatPainterMarks,
  evaluateCommandStates,
  executeCommand,
} from "../../src/l3-commands/index.ts";
import { evaluateCommandAdmission } from "../../src/l4-arbitration/index.ts";
import {
  createTimeTravelLog,
  patchDocumentGovernanceFlags,
  recordTimeTravelTransaction,
  scrubToFrame,
  syncTimeTravelGovernanceFlags,
} from "../../src/l6-history/time-travel.ts";
import { resolveFragmentFontSpec } from "../../src/l8-layout/index.ts";
import { projectTextColorViewModel } from "../../src/l9-view/index.ts";

describe("Phase 4 Audit Hardening", () => {
  it("executeSetMark validates mark payloads with isValidMark and returns INVALID_MARK_PAYLOAD", () => {
    const doc = createDocument([createParagraph([createText("Hello world")])]);
    const selection = commitSelectionWrite(doc, { kind: "text", anchor: 1, head: 6 }, "init");
    const state = { revision: 0, doc, annotations: [], selection };

    const invalidPayloads: readonly unknown[] = [
      "strikethrough",
      null,
      123,
      { type: "unknown_mark", attrs: { color: "#dc2626" } },
      { type: "text_color", attrs: { color: "#dc2626" }, unexpected: true },
      { type: "font_size", attrs: { sizePx: Number.NaN } },
      { type: "font_size", attrs: { sizePx: Number.POSITIVE_INFINITY } },
      { type: "text_color", attrs: { nested: { color: "#dc2626" } } },
    ];

    for (const badMark of invalidPayloads) {
      const outcome = executeCommand(state, "set_mark", {
        mark: badMark as Mark,
        op: "add",
      });
      expect(outcome.status, `invalid mark ${JSON.stringify(badMark)} must be denied`).toBe(
        "denied",
      );
      if (outcome.status === "denied") {
        expect(outcome.denialCode).toBe("INVALID_MARK_PAYLOAD");
      }
    }

    const missingMark = executeCommand(state, "set_mark");
    expect(missingMark.status).toBe("noop");

    const badOp = executeCommand(state, "set_mark", {
      mark: { type: "text_color", attrs: { color: "#dc2626" } },
      op: "toggle" as "add",
    });
    expect(badOp.status).toBe("denied");
    if (badOp.status === "denied") {
      expect(badOp.denialCode).toBe("INVALID_MARK_PAYLOAD");
    }

    // Valid mark still succeeds cleanly
    const ok = executeCommand(state, "set_mark", {
      mark: { type: "text_color", attrs: { color: "#dc2626" } },
      op: "add",
    });
    expect(ok.status).toBe("executed");

    // op: "add" rejects bare parameterized marks or empty attrs (missing required schema fields)
    const missingRequiredAddPayloads: readonly Mark[] = [
      "text_color",
      "highlight",
      "font_size",
      "font_family",
      "link",
      { type: "text_color" },
      { type: "text_color", attrs: {} },
      { type: "highlight", attrs: {} },
      { type: "font_size", attrs: {} },
      { type: "font_family", attrs: {} },
      { type: "link", attrs: {} },
      { type: "text_color", attrs: { color: undefined as unknown as string } },
    ];
    for (const badAdd of missingRequiredAddPayloads) {
      const res = executeCommand(state, "set_mark", { mark: badAdd, op: "add" });
      expect(res.status, `set_mark(add) must reject ${JSON.stringify(badAdd)}`).toBe("denied");
      if (res.status === "denied") {
        expect(res.denialCode).toBe("INVALID_MARK_PAYLOAD");
      }
    }

    // op: "add" still allows bare simple marks and op: "remove" allows bare parameterized marks
    expect(executeCommand(state, "set_mark", { mark: "bold", op: "add" }).status).toBe("executed");
    expect(executeCommand(state, "set_mark", { mark: "text_color", op: "remove" }).status).toBe(
      "executed",
    );
    expect(
      executeCommand(state, "set_mark", { mark: { type: "text_color" }, op: "remove" }).status,
    ).toBe("executed");

    // applyFormatPainterMarks also denies bare parameterized marks lacking required attrs
    const fpBareDenied = applyFormatPainterMarks(state, ["text_color"]);
    expect(fpBareDenied.status).toBe("denied");
    if (fpBareDenied.status === "denied") {
      expect(fpBareDenied.denialCode).toBe("INVALID_MARK_PAYLOAD");
    }
  });

  it("enforces per-MarkType attribute schemas in L0 isValidMark and shares single-exit sanitizers with codecs", () => {
    // Codecs re-export the exact L0 sanitizer functions (single authoritative source)
    expect(codecIsSafeCssColor).toBe(isSafeCssColor);
    expect(codecIsSafeHref).toBe(isSafeHref);

    // isSafeCssColor positive & negative coverage
    for (const validColor of [
      "#f0a",
      "#dc2626",
      "#dc262680",
      " #2563eb ",
      "rgb(220, 38, 38)",
      "rgba(220, 38, 38, 0.5)",
      "rgba(0,0,0,0)",
      "rgba(0,0,0,1)",
      "rgba(10, 20, 30, .25)",
      "red",
      "Crimson",
      "rebeccapurple",
    ]) {
      expect(isSafeCssColor(validColor), `valid color ${validColor}`).toBe(true);
    }
    for (const invalidColor of [
      "",
      "   ",
      "#12",
      "#123456789",
      "#ggg",
      "rgb(1, 2)",
      "rgba(1, 2, 3, 2)",
      "ab",
      "a".repeat(21),
      "red;background:url(x)",
      "expression(alert(1))",
      "javascript:alert(1)",
    ]) {
      expect(isSafeCssColor(invalidColor), `invalid color ${invalidColor}`).toBe(false);
    }

    // isSafeHref positive & negative coverage
    for (const validHref of [
      "https://example.com/docs",
      "http://example.com",
      "HTTPS://EXAMPLE.COM",
      "mailto:team@example.org",
      "/docs/guide",
      "#section-1",
      "  https://example.com/trimmed  ",
      "/path/with~tilde",
    ]) {
      expect(isSafeHref(validHref), `valid href ${validHref}`).toBe(true);
    }
    for (const invalidHref of [
      "",
      "   ",
      "javascript:alert(1)",
      "java\tscript:alert(1)",
      "https://example.com/a\x1fb",
      "/docs/\x7fbad",
      "https://example.com/\x00null",
      "data:text/html,hi",
      "ftp://example.com",
      "xhttps://example.com",
      "example.com",
    ]) {
      expect(isSafeHref(invalidHref), `invalid href ${invalidHref}`).toBe(false);
    }

    // Bare MarkType strings remain valid (required for removeMark and set_mark op:"remove")
    for (const bare of [
      "bold",
      "italic",
      "underline",
      "text_color",
      "highlight",
      "font_size",
      "font_family",
      "link",
    ]) {
      expect(isValidMark(bare), `bare mark ${bare}`).toBe(true);
    }

    // Simple marks: empty / omitted / undefined-only attrs allowed; any non-empty attrs forbidden
    expect(isValidMark({ type: "bold" })).toBe(true);
    expect(isValidMark({ type: "italic", attrs: {} })).toBe(true);
    expect(isValidMark({ type: "underline", attrs: { unused: undefined } })).toBe(true);
    expect(isValidMark({ type: "bold", attrs: { weight: 700 } })).toBe(false);
    expect(isValidMark({ type: "italic", attrs: { style: "oblique" } })).toBe(false);
    expect(isValidMark({ type: "underline", attrs: { color: "#dc2626" } })).toBe(false);

    // text_color & highlight: only key `color` with non-empty safe CSS color
    expect(isValidMark({ type: "text_color", attrs: { color: "#dc2626" } })).toBe(true);
    expect(isValidMark({ type: "highlight", attrs: { color: "rgba(254, 240, 138, 0.8)" } })).toBe(
      true,
    );
    expect(isValidMark({ type: "text_color", attrs: {} })).toBe(true);
    expect(isValidMark({ type: "text_color", attrs: { color: "" } })).toBe(false);
    expect(isValidMark({ type: "text_color", attrs: { color: "   " } })).toBe(false);
    expect(isValidMark({ type: "text_color", attrs: { color: 123 } })).toBe(false);
    expect(isValidMark({ type: "text_color", attrs: { color: "expression(alert(1))" } })).toBe(
      false,
    );
    expect(isValidMark({ type: "text_color", attrs: { color: "#dc2626", extra: "1" } })).toBe(
      false,
    );
    expect(isValidMark({ type: "text_color", attrs: { hex: "#dc2626" } })).toBe(false);
    expect(isValidMark({ type: "highlight", attrs: { bg: "#fef08a" } })).toBe(false);
    expect(isValidMark({ type: "highlight", attrs: { color: "red;position:fixed" } })).toBe(false);

    // font_size: only key `sizePx` with finite number in (0, 512]
    expect(isValidMark({ type: "font_size", attrs: { sizePx: 0.5 } })).toBe(true);
    expect(isValidMark({ type: "font_size", attrs: { sizePx: 14 } })).toBe(true);
    expect(isValidMark({ type: "font_size", attrs: { sizePx: 512 } })).toBe(true);
    expect(isValidMark({ type: "font_size", attrs: { sizePx: 0 } })).toBe(false);
    expect(isValidMark({ type: "font_size", attrs: { sizePx: -12 } })).toBe(false);
    expect(isValidMark({ type: "font_size", attrs: { sizePx: 512.1 } })).toBe(false);
    expect(isValidMark({ type: "font_size", attrs: { sizePx: 513 } })).toBe(false);
    expect(isValidMark({ type: "font_size", attrs: { sizePx: Number.NaN } })).toBe(false);
    expect(isValidMark({ type: "font_size", attrs: { sizePx: Number.POSITIVE_INFINITY } })).toBe(
      false,
    );
    expect(isValidMark({ type: "font_size", attrs: { sizePx: Number.NEGATIVE_INFINITY } })).toBe(
      false,
    );
    expect(isValidMark({ type: "font_size", attrs: { sizePx: "14px" } })).toBe(false);
    expect(isValidMark({ type: "font_size", attrs: { size: 14 } })).toBe(false);
    expect(isValidMark({ type: "font_size", attrs: { sizePx: 14, unit: "px" } })).toBe(false);

    // font_family: only key `family` with non-empty string without ; { } or ASCII control chars
    expect(isValidMark({ type: "font_family", attrs: { family: "Georgia" } })).toBe(true);
    expect(isValidMark({ type: "font_family", attrs: { family: "Times New Roman" } })).toBe(true);
    expect(isValidMark({ type: "font_family", attrs: { family: "Font~Name" } })).toBe(true);
    expect(isValidMark({ type: "font_family", attrs: { family: "" } })).toBe(false);
    expect(isValidMark({ type: "font_family", attrs: { family: "   " } })).toBe(false);
    expect(isValidMark({ type: "font_family", attrs: { family: "Georgia;color:red" } })).toBe(
      false,
    );
    expect(isValidMark({ type: "font_family", attrs: { family: "Georgia{x}" } })).toBe(false);
    expect(isValidMark({ type: "font_family", attrs: { family: "Georgia}" } })).toBe(false);
    expect(isValidMark({ type: "font_family", attrs: { family: "Georgia\n" } })).toBe(false);
    expect(isValidMark({ type: "font_family", attrs: { family: "Georgia\x1f" } })).toBe(false);
    expect(isValidMark({ type: "font_family", attrs: { family: "Georgia\x7f" } })).toBe(false);
    expect(isValidMark({ type: "font_family", attrs: { family: 123 } })).toBe(false);
    expect(isValidMark({ type: "font_family", attrs: { name: "Georgia" } })).toBe(false);
    expect(isValidMark({ type: "font_family", attrs: { family: "Georgia", extra: "1" } })).toBe(
      false,
    );

    // link: required safe `href` plus optional string `title`; no other keys
    expect(isValidMark({ type: "link", attrs: { href: "https://example.com" } })).toBe(true);
    expect(isValidMark({ type: "link", attrs: { href: "/docs", title: "Docs" } })).toBe(true);
    expect(isValidMark({ type: "link", attrs: { href: "#top", title: undefined } })).toBe(true);
    expect(isValidMark({ type: "link", attrs: { title: "MissingHref" } })).toBe(false);
    expect(isValidMark({ type: "link", attrs: { href: "" } })).toBe(false);
    expect(isValidMark({ type: "link", attrs: { href: "javascript:alert(1)" } })).toBe(false);
    expect(isValidMark({ type: "link", attrs: { href: 42 } })).toBe(false);
    expect(isValidMark({ type: "link", attrs: { href: "https://example.com", title: 123 } })).toBe(
      false,
    );
    expect(
      isValidMark({ type: "link", attrs: { href: "https://example.com", extra: "bad" } }),
    ).toBe(false);
  });

  it("insert_section_break is explicitly disabled inside table_cell (text, mixed, and CellSelection)", () => {
    const pBefore = createParagraph([createText("Before")]);
    const table = createTable([
      createTableRow([
        createTableCell([createParagraph([createText("A1")])]),
        createTableCell([createParagraph([createText("B1")])]),
      ]),
      createTableRow([
        createTableCell([createParagraph([createText("A2")])]),
        createTableCell([createParagraph([createText("B2")])]),
      ]),
    ]);
    const doc = createDocument([pBefore, table]);
    const tablePos = nodeSize(pBefore);
    const cellA1Pos = tablePos + 2;
    const cellB1Pos = cellA1Pos + nodeSize(table.children[0]!.children[0]!);
    const insideCellA1Pos = cellA1Pos + 2;

    // 1) Collapsed caret inside table_cell
    const caretInCellState = {
      revision: 0,
      doc,
      annotations: [],
      selection: commitSelectionWrite(
        doc,
        { kind: "text", anchor: insideCellA1Pos, head: insideCellA1Pos },
        "init",
      ),
    };
    const snapInCell = evaluateCommandStates(caretInCellState);
    expect(snapInCell.items.insert_section_break.enabled).toBe(false);
    expect(snapInCell.items.insert_section_break.denialCode).toBe(
      "SECTION_BREAK_INSIDE_TABLE_FORBIDDEN",
    );
    const execInCell = executeCommand(caretInCellState, "insert_section_break");
    expect(execInCell.status).toBe("denied");
    if (execInCell.status === "denied") {
      expect(execInCell.denialCode).toBe("SECTION_BREAK_INSIDE_TABLE_FORBIDDEN");
    }

    // 2) Mixed selection from body paragraph into table_cell
    const mixedState = {
      revision: 0,
      doc,
      annotations: [],
      selection: commitSelectionWrite(
        doc,
        { kind: "text", anchor: 2, head: insideCellA1Pos + 1 },
        "init",
      ),
    };
    const snapMixed = evaluateCommandStates(mixedState);
    expect(snapMixed.items.insert_section_break.enabled).toBe(false);
    expect(snapMixed.items.insert_section_break.denialCode).toBe(
      "SECTION_BREAK_INSIDE_TABLE_FORBIDDEN",
    );

    // 3) Multi-cell CellSelection (selection.from/to sit on table_row boundaries)
    const cellSelState = {
      revision: 0,
      doc,
      annotations: [],
      selection: commitSelectionWrite(
        doc,
        {
          kind: "cell",
          tablePos,
          anchorCellPos: cellA1Pos,
          headCellPos: cellB1Pos,
        },
        "init",
      ),
    };
    expect(cellSelState.selection.kind).toBe("cell");
    const cellAdmission = evaluateCommandAdmission(cellSelState, "insert_section_break");
    expect(cellAdmission).toEqual({
      allowed: false,
      denialCode: "SECTION_BREAK_INSIDE_TABLE_FORBIDDEN",
    });
    const snapCellSel = evaluateCommandStates(cellSelState);
    expect(snapCellSel.items.insert_section_break.enabled).toBe(false);
    expect(snapCellSel.items.insert_section_break.denialCode).toBe(
      "SECTION_BREAK_INSIDE_TABLE_FORBIDDEN",
    );
    expect(snapCellSel.items.insert_table.enabled).toBe(false);
    expect(snapCellSel.items.insert_table.denialCode).toBe("NESTED_TABLE_UNSUPPORTED");

    const execCellSel = executeCommand(cellSelState, "insert_section_break");
    expect(execCellSel.status).toBe("denied");
    if (execCellSel.status === "denied") {
      expect(execCellSel.denialCode).toBe("SECTION_BREAK_INSIDE_TABLE_FORBIDDEN");
    }

    // 4) Normal body paragraph outside table stays enabled
    const bodyState = {
      revision: 0,
      doc,
      annotations: [],
      selection: commitSelectionWrite(doc, { kind: "text", anchor: 2, head: 2 }, "init"),
    };
    expect(evaluateCommandStates(bodyState).items.insert_section_break.enabled).toBe(true);
    expect(executeCommand(bodyState, "insert_section_break").status).toBe("executed");
  });

  it("syncTimeTravelGovernanceFlags consolidates doc.attrs governance patching in L6 during scrubbing", () => {
    const initialDoc = createDocument([createParagraph([createText("Alpha")])]);
    const engine = new DocumentEngineCoordinator(initialDoc);
    const subflows = new HeaderFooterSubflowSessionManager(initialDoc);
    const session = new HostTimeTravelSession({
      engine,
      subflowManager: subflows,
      onScrubbed: () => {},
      onNotify: () => {},
    });
    engine.subscribeTransactions((ev) => session.recordEngineTransaction(ev, 1));

    // Direct L6 helper check
    const patched = patchDocumentGovernanceFlags(initialDoc, {
      readOnly: true,
      trackRevisions: true,
    });
    expect(patched.attrs.readOnly).toBe(true);
    expect(patched.attrs.trackRevisions).toBe(true);
    expect(patched.attrs.sectionProps).toEqual(initialDoc.attrs.sectionProps);

    // Record 2 transactions (including root orientation AttrStep pos:-1)
    engine.setSelection({ kind: "text", anchor: 6, head: 6 });
    expect(engine.dispatchCommand("insert_text", { text: " Beta" }).status).toBe("executed");
    expect(engine.dispatchCommand("set_section_orientation").status).toBe("executed");

    // Verify syncTimeTravelGovernanceFlags directly on a scrubbed log
    let log = createTimeTravelLog(
      { doc: initialDoc, annotations: [] },
      commitSelectionWrite(initialDoc, { kind: "text", anchor: 1, head: 1 }, "init"),
    );
    const insertRes = executeCommand(
      {
        revision: 0,
        doc: initialDoc,
        annotations: [],
        selection: commitSelectionWrite(initialDoc, { kind: "text", anchor: 6, head: 6 }, "init"),
      },
      "insert_text",
      { text: " Gamma" },
    );
    expect(insertRes.status).toBe("executed");
    if (insertRes.status === "executed") {
      log = recordTimeTravelTransaction(log, {
        beforeState: { doc: initialDoc, annotations: [] },
        afterSelection: insertRes.nextState.selection,
        steps: insertRes.transaction.steps,
        label: "insert_text",
        source: "command",
      });
      const scrubbed = scrubToFrame(log, 0);
      const synced = syncTimeTravelGovernanceFlags(
        scrubbed.log,
        { readOnly: true, trackRevisions: true },
        true,
        insertRes.nextState.doc,
      );
      expect(synced.syncedLiveDoc.attrs.readOnly).toBe(true);
      expect(synced.syncedLiveDoc.attrs.trackRevisions).toBe(true);
      expect(synced.log.baseline.doc.attrs.readOnly).toBe(true);
      expect(synced.log.cursorState.doc.attrs.trackRevisions).toBe(true);
    }

    // Verify HostTimeTravelSession scrub -> applyGovernanceFlags -> returnToLive preserves flags on live doc
    session.controller.scrubTo(0);
    expect(session.isScrubbing()).toBe(true);
    const nextState = engine.setDocumentFlags({ readOnly: true, trackRevisions: true });
    const syncedLiveDoc = session.applyGovernanceFlags(
      { readOnly: true, trackRevisions: true },
      nextState.doc,
      nextState.revision,
    );
    expect(syncedLiveDoc.attrs.readOnly).toBe(true);
    expect(syncedLiveDoc.attrs.trackRevisions).toBe(true);

    session.controller.returnToLive();
    expect(session.isScrubbing()).toBe(false);
    expect(engine.getState().doc.attrs.readOnly).toBe(true);
    expect(engine.getState().doc.attrs.trackRevisions).toBe(true);
    expect(engine.getState().doc.attrs.sectionProps.orientation).toBe("landscape");
  });
});

describe("Phase 4 End-to-End Text Color Extension Proof (L0-L9 + Codecs)", () => {
  const crimson: Mark = { type: "text_color", attrs: { color: "#dc2626" } };
  const cobalt: Mark = { type: "text_color", attrs: { color: "#2563eb" } };

  it("supports pick, switch, clear, Undo/Redo, collapsed caret clear, and L9 read-only projection", () => {
    const doc = createDocument([createParagraph([createText("Color Proof Text")])]);
    const engine = new DocumentEngineCoordinator(doc);

    // Select "Color" [1..6]
    engine.setSelection({ kind: "text", anchor: 1, head: 6 });
    expect(projectTextColorViewModel(engine.getCommandStates()).activeColor).toBeNull();

    // 1) Pick Crimson
    const r1 = engine.dispatchCommand("set_mark", { mark: crimson, op: "add" });
    expect(r1.status).toBe("executed");
    const vm1 = projectTextColorViewModel(engine.getCommandStates());
    expect(vm1.activeColor).toBe("#dc2626");
    expect(vm1.disabled).toBe(false);
    expect(resolveFragmentFontSpec(extractMarksAtPos(engine.getState().doc, 2)).color).toBe(
      "#dc2626",
    );

    // 2) Switch to Cobalt
    const r2 = engine.dispatchCommand("set_mark", { mark: cobalt, op: "add" });
    expect(r2.status).toBe("executed");
    expect(projectTextColorViewModel(engine.getCommandStates()).activeColor).toBe("#2563eb");

    // 3) Clear color
    const r3 = engine.dispatchCommand("set_mark", { mark: "text_color", op: "remove" });
    expect(r3.status).toBe("executed");
    expect(projectTextColorViewModel(engine.getCommandStates()).activeColor).toBeNull();
    expect(hasMarkType(extractMarksAtPos(engine.getState().doc, 2), "text_color")).toBe(false);

    // 4) Undo chain: null -> Cobalt -> Crimson -> null; Redo -> Crimson -> Cobalt
    expect(engine.undo()).toBe(true);
    expect(projectTextColorViewModel(engine.getCommandStates()).activeColor).toBe("#2563eb");
    expect(engine.undo()).toBe(true);
    expect(projectTextColorViewModel(engine.getCommandStates()).activeColor).toBe("#dc2626");
    expect(engine.undo()).toBe(true);
    expect(projectTextColorViewModel(engine.getCommandStates()).activeColor).toBeNull();
    expect(engine.redo()).toBe(true);
    expect(projectTextColorViewModel(engine.getCommandStates()).activeColor).toBe("#dc2626");

    // 5) Collapsed caret right after colored text: clearing color overrides adjacent mark
    engine.setSelection({ kind: "text", anchor: 6, head: 6 });
    expect(projectTextColorViewModel(engine.getCommandStates()).activeColor).toBe("#dc2626");
    const clearPending = engine.dispatchCommand("set_mark", { mark: "text_color", op: "remove" });
    expect(clearPending.status).toBe("selection_only");
    expect(projectTextColorViewModel(engine.getCommandStates()).activeColor).toBeNull();
    expect(engine.dispatchCommand("insert_text", { text: "X" }).status).toBe("executed");
    expect(hasMarkType(extractMarksAtPos(engine.getState().doc, 6), "text_color")).toBe(false);
    expect(hasExactMark(extractMarksAtPos(engine.getState().doc, 2), crimson)).toBe(true);

    // 5b) Regression check: undoing an edit at a normal collapsed caret inside colored text must
    // NOT flip storedMarksExplicit=true or suppress adjacent marks on subsequent typing.
    engine.setSelection({ kind: "text", anchor: 4, head: 4 });
    expect(engine.dispatchCommand("insert_text", { text: "Q" }).status).toBe("executed");
    expect(engine.undo()).toBe(true);
    expect(projectTextColorViewModel(engine.getCommandStates()).activeColor).toBe("#dc2626");
    expect(engine.dispatchCommand("insert_text", { text: "R" }).status).toBe("executed");
    expect(hasExactMark(extractMarksAtPos(engine.getState().doc, 4), crimson)).toBe(true);

    // 6) Read-Only disables L9 text color control with READ_ONLY_DOCUMENT
    engine.setDocumentFlags({ readOnly: true });
    const roVm = projectTextColorViewModel(engine.getCommandStates());
    expect(roVm.disabled).toBe(true);
    expect(roVm.denialCode).toBe("READ_ONLY_DOCUMENT");
  });

  it("transfers and clears text_color through Format Painter and header/footer subflows", () => {
    const doc = createDocument([createParagraph([createText("Source Target Plain")])]);
    const engine = new DocumentEngineCoordinator(doc);

    // Style "Source" [1..7] with bold + crimson
    engine.setSelection({ kind: "text", anchor: 1, head: 7 });
    engine.dispatchCommand("toggle_bold");
    engine.dispatchCommand("set_mark", { mark: crimson, op: "add" });

    // Sample marks from "Source" and paint onto "Target" [8..14]
    const sampledColored = extractMarksAtPos(engine.getState().doc, 1);
    engine.setSelection({ kind: "text", anchor: 8, head: 14 });
    engine.applyFormatPainterMarks(sampledColored);
    expect(hasMarkType(extractMarksAtPos(engine.getState().doc, 9), "bold")).toBe(true);
    expect(hasExactMark(extractMarksAtPos(engine.getState().doc, 9), crimson)).toBe(true);

    // Sample marks from "Plain" [15..20] and paint onto "Target" [8..14] -> removes bold + crimson
    const sampledPlain = extractMarksAtPos(engine.getState().doc, 15);
    engine.setSelection({ kind: "text", anchor: 8, head: 14 });
    engine.applyFormatPainterMarks(sampledPlain);
    expect(hasMarkType(extractMarksAtPos(engine.getState().doc, 9), "bold")).toBe(false);
    expect(hasMarkType(extractMarksAtPos(engine.getState().doc, 9), "text_color")).toBe(false);

    // Header subflow text color + L9 snapshot + undo
    const subflows = new HeaderFooterSubflowSessionManager(engine.getState().doc);
    const opened = subflows.openSubflowSession(0, "header");
    expect(opened.opened).toBe(true);
    subflows.dispatchSubflowCommand("insert_text", { text: "HeaderTitle" });
    subflows.setSubflowSelection({ kind: "text", anchor: 1, head: 7 });
    const subRes = subflows.dispatchSubflowCommand("set_mark", { mark: cobalt, op: "add" });
    expect(subRes.status).toBe("executed");
    const subSnap = subflows.evaluateSubflowCommandStates();
    expect(subSnap).not.toBeNull();
    expect(projectTextColorViewModel(subSnap!).activeColor).toBe("#2563eb");
    expect(subflows.undoSubflow()).toBe(true);
    expect(
      projectTextColorViewModel(subflows.evaluateSubflowCommandStates()!).activeColor,
    ).toBeNull();
  });

  it("round-trips text_color cleanly across CanonicalJsonCodec, MarkdownCodec, and HtmlClipboardCodec while rejecting unsafe colors", () => {
    const doc = createDocument([
      createParagraph([
        createText("Plain "),
        createText("RedBold", ["bold", crimson]),
        createText(" "),
        createText("BlueItalic", ["italic", cobalt]),
      ]),
    ]);

    // 1) CanonicalJsonCodec
    const jsonRaw = CanonicalJsonCodec.serialize({ doc, annotations: [] });
    const fromJson = CanonicalJsonCodec.deserialize(jsonRaw);
    expect(validateDocumentInvariants(fromJson.doc, fromJson.annotations)).toEqual([]);
    expect(hasExactMark(extractMarksAtPos(fromJson.doc, 8), crimson)).toBe(true);
    expect(hasExactMark(extractMarksAtPos(fromJson.doc, 16), cobalt)).toBe(true);

    // 2) MarkdownCodec
    const mdRaw = MarkdownCodec.serialize({ doc, annotations: [] });
    expect(mdRaw).toContain('<span style="color:#dc2626">');
    expect(mdRaw).toContain('<span style="color:#2563eb">');
    const fromMd = MarkdownCodec.deserialize(mdRaw);
    expect(validateDocumentInvariants(fromMd.doc, fromMd.annotations)).toEqual([]);
    const mdRedMarks = extractMarksAtPos(fromMd.doc, 8);
    expect(hasMarkType(mdRedMarks, "bold")).toBe(true);
    expect(getMarkAttrs(findMarkByType(mdRedMarks, "text_color")!)?.color).toBe("#dc2626");
    const mdBlueMarks = extractMarksAtPos(fromMd.doc, 16);
    expect(hasMarkType(mdBlueMarks, "italic")).toBe(true);
    expect(getMarkAttrs(findMarkByType(mdBlueMarks, "text_color")!)?.color).toBe("#2563eb");
    expect(hasMarkType(extractMarksAtPos(fromMd.doc, 2), "text_color")).toBe(false);

    // MarkdownCodec rejects unsafe/XSS span attributes or multi-property style injections
    const unsafeMd = MarkdownCodec.deserialize(
      '<span style="color:red;background:url(javascript:alert(1))">Bad1</span> ' +
        '<span onclick="alert(1)" style="color:#dc2626">Bad2</span> ' +
        '<span style="color:expression(alert(1))">Bad3</span>',
    );
    expect(hasMarkType(extractMarksAtPos(unsafeMd.doc, 2), "text_color")).toBe(false);
    expect(hasMarkType(extractMarksAtPos(unsafeMd.doc, 7), "text_color")).toBe(false);
    expect(hasMarkType(extractMarksAtPos(unsafeMd.doc, 12), "text_color")).toBe(false);

    // 3) HtmlClipboardCodec (parseHtmlFragmentToBlocks / serializeBlocksToHtmlFragment)
    const htmlRaw = serializeBlocksToHtmlFragment(doc.children);
    expect(htmlRaw).toContain("color:#dc2626");
    expect(htmlRaw).toContain("color:#2563eb");
    const htmlBlocks = parseHtmlFragmentToBlocks(htmlRaw);
    const fromHtmlDoc = createDocument(htmlBlocks);
    expect(validateDocumentInvariants(fromHtmlDoc, [])).toEqual([]);
    expect(hasExactMark(extractMarksAtPos(fromHtmlDoc, 8), crimson)).toBe(true);
    expect(hasExactMark(extractMarksAtPos(fromHtmlDoc, 16), cobalt)).toBe(true);
  });
});
