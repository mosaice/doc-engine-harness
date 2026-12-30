import { describe, expect, it } from "vitest";
import {
  CanvasTextMeasurer,
  type ClipboardDataLike,
  type ClipboardFileLike,
  type ClipboardItemLike,
  type ClipboardPastePayload,
  type ClipboardSerializeResult,
  createBrowserBroadcastBus,
  createBrowserLeaderLease,
  createDraftStorageAdapter,
  type EditorKeyAction,
  formatCanonicalFontCss,
  ImeClipboardBridge,
  PointerSelectionController,
  type ResolvedFontStyle,
  type SurfaceZone,
  sanitizeInboundHtml,
  type TextareaLike,
  type TextareaStyleLike,
} from "../../host/index.ts";
import {
  normalizeClipboardPastePayload,
  sanitizeHtmlFragment,
} from "../../src/adapters/codecs/index.ts";
import {
  createAtom,
  createDocument,
  createParagraph,
  createText,
  validateDocumentInvariants,
} from "../../src/l0-model/index.ts";
import {
  type ClipboardPasteOutcome,
  DocumentEngineCoordinator,
  UNIFIED_IMAGE_MAX_BYTES,
} from "../../src/l1-input/index.ts";
import { breakParagraphIntoLines } from "../../src/l8-layout/index.ts";

class FakeTextarea implements TextareaLike {
  public value = "";
  public focusCalls: Array<{ preventScroll?: boolean } | undefined> = [];
  public blurCalls = 0;
  public readonly style: TextareaStyleLike = {
    opacity: "",
    position: "",
    width: "",
    height: "",
    left: "",
    top: "",
    pointerEvents: "",
    zIndex: "",
    border: "",
    padding: "",
    margin: "",
    resize: "",
    overflow: "",
    background: "",
    color: "",
  };

  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  public focus(options?: { preventScroll?: boolean }): void {
    this.focusCalls.push(options);
    this.emit("focus", {});
  }

  public blur(): void {
    this.blurCalls += 1;
    this.emit("blur", {});
  }

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  public removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  public emit(type: string, event: unknown): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of set) {
      fn(event);
    }
  }
}

class FakeClipboardData implements ClipboardDataLike {
  public readonly store = new Map<string, string>();
  public files: ClipboardFileLike[] = [];
  public items: ClipboardItemLike[] = [];
  public getData(format: string): string {
    return this.store.get(format) ?? "";
  }
  public setData(format: string, data: string): void {
    this.store.set(format, data);
  }
}

function makeFakeClipboardFile(
  bytes: Uint8Array,
  name: string,
  type: string,
  sizeOverride?: number,
): ClipboardFileLike {
  return {
    name,
    type,
    size: sizeOverride ?? bytes.byteLength,
    arrayBuffer: async () => new Uint8Array(bytes).buffer,
  };
}

describe("CanvasTextMeasurer", () => {
  const baseStyle: ResolvedFontStyle = {
    fontFamily: "Inter, sans-serif",
    fontSizePx: 14,
    fontWeight: 400,
    fontStyle: "normal",
  };

  it("formats canonical CSS font strings and caches measureWidth & measurePrefixes", () => {
    expect(formatCanonicalFontCss(baseStyle)).toBe("normal 400 14px Inter, sans-serif");

    let calls = 0;
    const measurer = new CanvasTextMeasurer({
      autoHookDocumentFonts: false,
      backend: (fontCss, text) => {
        calls += 1;
        expect(fontCss).toBe("normal 400 14px Inter, sans-serif");
        return text.length * 8;
      },
    });

    const p1 = measurer.measurePrefixes("abc", baseStyle);
    expect(p1).toEqual([0, 8, 16, 24]);
    expect(calls).toBe(3);

    // Cached prefix hit: zero additional backend calls
    const p2 = measurer.measurePrefixes("abc", baseStyle);
    expect(p2).toBe(p1);
    expect(calls).toBe(3);

    // Full string width was populated by measurePrefixes
    expect(measurer.measureWidth("abc", baseStyle)).toBe(24);
    expect(calls).toBe(3);
  });

  it("never splits UTF-16 surrogate pairs and enforces monotonic non-decreasing prefixes", () => {
    const observedSlices: string[] = [];
    const text = "你好🚀A"; // UTF-16 indices: 0:'你', 1:'好', 2:high, 3:low, 4:'A' (length 5)

    const measurer = new CanvasTextMeasurer({
      autoHookDocumentFonts: false,
      backend: (_fontCss, slice) => {
        observedSlices.push(slice);
        // Simulate slight negative kerning dip on final 'A' to verify monotonic clamp
        if (slice === "你好🚀A") return 40;
        if (slice === "你好🚀") return 42;
        if (slice === "你好") return 28;
        if (slice === "你") return 14;
        return slice.length * 10;
      },
    });

    const prefixes = measurer.measurePrefixes(text, baseStyle);
    expect(prefixes).toHaveLength(text.length + 1);
    expect(prefixes[0]).toBe(0);
    expect(prefixes[1]).toBe(14);
    expect(prefixes[2]).toBe(28);
    // Low-surrogate index 3 must equal index 2 (never split surrogate pair!)
    expect(prefixes[3]).toBe(28);
    expect(prefixes[4]).toBe(42);
    // Monotonic non-decreasing clamp: 40 clamped up to 42
    expect(prefixes[5]).toBe(42);

    // Verify backend was NEVER called with an unpaired high surrogate slice
    expect(observedSlices).toEqual(["你", "你好", "你好🚀", "你好🚀A"]);
  });

  it("increments measurerId and clears cache on bumpFontEpoch()", () => {
    let calls = 0;
    const measurer = new CanvasTextMeasurer({
      autoHookDocumentFonts: false,
      backend: (_fontCss, text) => {
        calls += 1;
        return text.length * 9;
      },
    });

    expect(measurer.measurerId).toBe("canvas-measurer-v1");
    expect(measurer.measureWidth("hello", baseStyle)).toBe(45);
    expect(calls).toBe(1);

    const nextId = measurer.bumpFontEpoch();
    expect(nextId).toBe("canvas-measurer-v2");
    expect(measurer.measurerId).toBe("canvas-measurer-v2");
    expect(measurer.getCacheStats()).toEqual({ widthEntries: 0, prefixEntries: 0 });

    // Re-measures after epoch bump
    expect(measurer.measureWidth("hello", baseStyle)).toBe(45);
    expect(calls).toBe(2);
  });
});

describe("ImeClipboardBridge", () => {
  it("handles full CJK IME lifecycle with zero duplicate commits and zero L6/L7 mutations during preedit", async () => {
    const engine = new DocumentEngineCoordinator(
      createDocument([createParagraph([createText("Hi ")])]),
    );
    engine.setSelection({ kind: "text", anchor: 4, head: 4 });

    const textarea = new FakeTextarea();
    const keyActions: EditorKeyAction[] = [];
    const committedEvents: string[] = [];
    const directInserts: string[] = [];

    const bridge = new ImeClipboardBridge({
      textarea,
      handlers: {
        onCompositionStart: () => engine.startComposition(),
        onCompositionUpdate: (preedit) => engine.updateComposition(preedit),
        onCompositionEnd: (committed) => {
          committedEvents.push(committed);
          engine.endComposition(committed);
        },
        onInsertText: (text) => {
          directInserts.push(text);
          engine.dispatchCommand("insert_text", { text });
        },
        onKeyAction: (action) => keyActions.push(action),
        onCopy: () => null,
        onCut: () => {},
        onPaste: () => {},
      },
    });

    // 1. compositionstart
    textarea.emit("compositionstart", { preventDefault: () => {} });
    expect(bridge.isComposing()).toBe(true);
    expect(engine.getImeState()).toEqual({ active: true, preeditText: "" });

    // 2. compositionupdate("ni") -> compositionupdate("nihao")
    textarea.emit("compositionupdate", { data: "ni", preventDefault: () => {} });
    textarea.emit("compositionupdate", { data: "nihao", preventDefault: () => {} });
    expect(engine.getImeState()).toEqual({ active: true, preeditText: "nihao" });

    // Zero L6 History or L7 Collab mutations during preedit!
    expect(engine.getHistory().undoBranch).toHaveLength(0);
    expect(engine.getCollabState().unconfirmed).toHaveLength(0);

    // 3. keydown(Enter) during composition (both isComposing=true and keyCode=229) must be ignored
    let enterPrevented = false;
    textarea.emit("keydown", {
      key: "Enter",
      keyCode: 13,
      isComposing: true,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      preventDefault: () => {
        enterPrevented = true;
      },
    });
    textarea.emit("keydown", {
      key: "Enter",
      keyCode: 229,
      isComposing: false,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      preventDefault: () => {
        enterPrevented = true;
      },
    });
    expect(enterPrevented).toBe(false);
    expect(keyActions).toHaveLength(0);

    // 4. compositionend("你好") followed synchronously by Blink trailing input("你好")
    textarea.value = "你好";
    textarea.emit("compositionend", { data: "你好", preventDefault: () => {} });
    textarea.value = "你好";
    textarea.emit("input", {
      isComposing: false,
      inputType: "insertText",
      data: "你好",
      preventDefault: () => {},
    });

    expect(committedEvents).toEqual(["你好"]);
    expect(directInserts).toEqual([]);
    expect(engine.getHistory().undoBranch).toHaveLength(1);
    expect(engine.getCollabState().unconfirmed).toHaveLength(1);

    const firstPara = engine.getState().doc.children[0];
    expect(firstPara?.kind).toBe("paragraph");
    if (firstPara?.kind === "paragraph") {
      const text = firstPara.children.map((c) => (c.kind === "text" ? c.text : "")).join("");
      expect(text).toBe("Hi 你好");
    }

    // 5. After microtask drains, normal direct input works again
    await Promise.resolve();
    textarea.value = "!";
    textarea.emit("input", {
      isComposing: false,
      inputType: "insertText",
      data: "!",
      preventDefault: () => {},
    });
    expect(directInserts).toEqual(["!"]);
    bridge.destroy();
  });

  it("routes copy/cut/paste cleanly and enforces zero focus stealing on blur", () => {
    const textarea = new FakeTextarea();
    const pasted: ClipboardPastePayload[] = [];
    let cutCount = 0;
    const serialized: ClipboardSerializeResult = {
      privateJson: JSON.stringify({ paragraphs: ["Hello"] }),
      html: "<p><strong>Hello</strong></p>",
      plainText: "Hello",
    };

    const bridge = new ImeClipboardBridge({
      textarea,
      handlers: {
        onCompositionStart: () => {},
        onCompositionUpdate: () => {},
        onCompositionEnd: () => {},
        onInsertText: () => {},
        onKeyAction: () => {},
        onCopy: () => serialized,
        onCut: () => {
          cutCount += 1;
        },
        onPaste: (payload) => pasted.push(payload),
      },
    });

    // Focus discipline: explicit focus uses preventScroll; blur NEVER auto-refocuses
    bridge.focusEditorInput();
    expect(textarea.focusCalls).toEqual([{ preventScroll: true }]);
    expect(bridge.isFocused()).toBe(true);

    textarea.blur();
    expect(bridge.isFocused()).toBe(false);
    expect(textarea.focusCalls).toHaveLength(1); // ZERO auto-refocus on blur!

    // Copy
    const copyData = new FakeClipboardData();
    let copyPrevented = false;
    textarea.emit("copy", {
      clipboardData: copyData,
      preventDefault: () => {
        copyPrevented = true;
      },
    });
    expect(copyPrevented).toBe(true);
    expect(copyData.getData("application/x-docengine-json")).toBe(serialized.privateJson);
    expect(copyData.getData("text/html")).toBe(serialized.html);
    expect(copyData.getData("text/plain")).toBe("Hello");

    // Cut
    const cutData = new FakeClipboardData();
    let cutPrevented = false;
    textarea.emit("cut", {
      clipboardData: cutData,
      preventDefault: () => {
        cutPrevented = true;
      },
    });
    expect(cutPrevented).toBe(true);
    expect(cutData.getData("text/plain")).toBe("Hello");
    expect(cutCount).toBe(1);

    // Paste with malicious script/onclick stripped
    const pasteData = new FakeClipboardData();
    pasteData.setData("text/html", '<p onclick="alert(1)">Safe</p><script>evil()</script>');
    pasteData.setData("text/plain", "Safe");
    let pastePrevented = false;
    textarea.emit("paste", {
      clipboardData: pasteData,
      preventDefault: () => {
        pastePrevented = true;
      },
    });
    expect(pastePrevented).toBe(true);
    expect(pasted).toHaveLength(1);
    expect(pasted[0]?.plainText).toBe("Safe");
    expect(pasted[0]?.html).not.toContain("<script");
    expect(pasted[0]?.html).not.toContain("onclick");
    expect(sanitizeInboundHtml).toBe(sanitizeHtmlFragment);

    bridge.destroy();
  });

  it("streams clipboardData.files and clipboardData.items bytes into Stage 3 magic-byte sniffer and 20MB ledger", async () => {
    const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const validSvg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const fakePng = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]); // MZ header disguised as .png

    const engine = new DocumentEngineCoordinator(
      createDocument([createParagraph([createText("Before ")])]),
    );
    engine.setSelection({ kind: "text", anchor: 8, head: 8 });

    const textarea = new FakeTextarea();
    const outcomes: ClipboardPasteOutcome[] = [];
    let resolveNextPaste: (() => void) | null = null;
    const waitNextPaste = (): Promise<void> =>
      new Promise((resolve) => {
        resolveNextPaste = resolve;
      });

    const bridge = new ImeClipboardBridge({
      textarea,
      handlers: {
        onCompositionStart: () => {},
        onCompositionUpdate: () => {},
        onCompositionEnd: () => {},
        onInsertText: () => {},
        onKeyAction: () => {},
        onCopy: () => null,
        onCut: () => {},
        onPaste: (payload) => {
          const normalized = normalizeClipboardPastePayload(payload);
          outcomes.push(engine.paste(normalized));
          resolveNextPaste?.();
          resolveNextPaste = null;
        },
      },
    });

    // 1) Valid PNG via clipboardData.files (also present in items to ensure zero duplication)
    const pngFile = makeFakeClipboardFile(validPng, "shot.png", "image/png");
    const pngData = new FakeClipboardData();
    pngData.files = [pngFile];
    pngData.items = [{ kind: "file", type: "image/png", getAsFile: () => pngFile }];
    const p1 = waitNextPaste();
    textarea.emit("paste", { clipboardData: pngData, preventDefault: () => {} });
    await p1;

    const out1 = outcomes[0];
    expect(out1?.status).toBe("committed");
    if (out1?.status === "committed") {
      expect(out1.ledger.size).toBe(1);
      const rec = [...out1.ledger.values()][0];
      expect(rec?.status).toBe("committed");
      expect(rec?.format).toBe("png");
    }
    expect(validateDocumentInvariants(engine.getState().doc, [])).toEqual([]);

    // 2) Valid SVG via clipboardData.items only -> commits with hasPngFallbackReceipt: true
    const svgFile = makeFakeClipboardFile(validSvg, "diagram.svg", "image/svg+xml");
    const svgData = new FakeClipboardData();
    svgData.items = [{ kind: "file", type: "image/svg+xml", getAsFile: () => svgFile }];
    const p2 = waitNextPaste();
    textarea.emit("paste", { clipboardData: svgData, preventDefault: () => {} });
    await p2;

    const out2 = outcomes[1];
    expect(out2?.status).toBe("committed");
    if (out2?.status === "committed") {
      const rec = [...out2.ledger.values()][0];
      expect(rec?.format).toBe("svg");
      expect(rec?.hasPngFallbackReceipt).toBe(true);
    }

    // 3) Spoofed .png (bad magic bytes) on normal caret -> placeholder_failed with RESOURCE_MAGIC_MIME_UNSUPPORTED
    const fakeData = new FakeClipboardData();
    fakeData.files = [makeFakeClipboardFile(fakePng, "spoofed.png", "image/png")];
    const p3 = waitNextPaste();
    textarea.emit("paste", { clipboardData: fakeData, preventDefault: () => {} });
    await p3;

    const out3 = outcomes[2];
    expect(out3?.status).toBe("committed");
    if (out3?.status === "committed") {
      const rec = [...out3.ledger.values()][0];
      expect(rec?.status).toBe("placeholder_failed");
      expect(rec?.failureReasonCode).toBe("RESOURCE_MAGIC_MIME_UNSUPPORTED");
    }

    // 4) Overwriting an existing selected inline_image (NodeSelection) with spoofed .png OR >20MB rejects & preserves original!
    const imgDoc = createDocument([
      createParagraph([createAtom("inline_image", { refId: "existing_img" })]),
    ]);
    engine.loadDocumentState(imgDoc, []);
    engine.setSelection({ kind: "node", pos: 1 });
    expect(engine.getState().selection.kind).toBe("node");

    const badOverwriteData = new FakeClipboardData();
    badOverwriteData.files = [makeFakeClipboardFile(fakePng, "spoof.png", "image/png")];
    const p4 = waitNextPaste();
    textarea.emit("paste", { clipboardData: badOverwriteData, preventDefault: () => {} });
    await p4;

    const out4 = outcomes[3];
    expect(out4?.status).toBe("rejected");
    if (out4?.status === "rejected") {
      expect(out4.denialCode).toBe("RESOURCE_MAGIC_MIME_UNSUPPORTED");
    }

    // 5) >20MB file triggers RESOURCE_TOO_LARGE_20MB without OOMing on declared size
    const hugeOverwriteData = new FakeClipboardData();
    hugeOverwriteData.files = [
      makeFakeClipboardFile(
        new Uint8Array(0),
        "huge.png",
        "image/png",
        UNIFIED_IMAGE_MAX_BYTES + 1,
      ),
    ];
    const p5 = waitNextPaste();
    textarea.emit("paste", { clipboardData: hugeOverwriteData, preventDefault: () => {} });
    await p5;

    const out5 = outcomes[4];
    expect(out5?.status).toBe("rejected");
    if (out5?.status === "rejected") {
      expect(out5.denialCode).toBe("RESOURCE_TOO_LARGE_20MB");
    }

    // Original inline_image remained intact across both rejected overwrites
    const p0 = engine.getState().doc.children[0];
    expect(p0?.kind).toBe("paragraph");
    if (p0?.kind === "paragraph") {
      expect(p0.children[0]?.kind).toBe("inline_image");
      if (p0.children[0]?.kind === "inline_image") {
        expect(p0.children[0].attrs.refId).toBe("existing_img");
      }
    }

    // 6) Stale async file paste is dropped when superseded by a newer paste
    let resolveSlowFile!: (buf: ArrayBuffer) => void;
    const slowFile: ClipboardFileLike = {
      name: "slow.png",
      type: "image/png",
      size: validPng.byteLength,
      arrayBuffer: () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveSlowFile = resolve;
        }),
    };
    const slowData = new FakeClipboardData();
    slowData.files = [slowFile];
    const supersededPayloads: ClipboardPastePayload[] = [];
    const raceTextarea = new FakeTextarea();
    const raceBridge = new ImeClipboardBridge({
      textarea: raceTextarea,
      handlers: {
        onCompositionStart: () => {},
        onCompositionUpdate: () => {},
        onCompositionEnd: () => {},
        onInsertText: () => {},
        onKeyAction: () => {},
        onCopy: () => null,
        onCut: () => {},
        onPaste: (payload) => supersededPayloads.push(payload),
      },
    });
    raceTextarea.emit("paste", { clipboardData: slowData, preventDefault: () => {} });
    const newerTextData = new FakeClipboardData();
    newerTextData.setData("text/plain", "newer");
    raceTextarea.emit("paste", { clipboardData: newerTextData, preventDefault: () => {} });
    resolveSlowFile(new Uint8Array(validPng).buffer);
    await Promise.resolve();
    await Promise.resolve();
    expect(supersededPayloads).toHaveLength(1);
    expect(supersededPayloads[0]?.plainText).toBe("newer");
    raceBridge.destroy();

    bridge.destroy();
  });
});

describe("PointerSelectionController", () => {
  function createHarness() {
    let activeZone: SurfaceZone = "body";
    const selections: Record<
      SurfaceZone,
      { anchor: number; head: number; affinity: "backward" | "forward" }
    > = {
      body: { anchor: 5, head: 5, affinity: "forward" },
      header: { anchor: 1, head: 1, affinity: "forward" },
      footer: { anchor: 1, head: 1, affinity: "forward" },
    };
    const selectionCalls: Array<{
      zone: SurfaceZone;
      anchor: number;
      head: number;
      affinity: "backward" | "forward";
    }> = [];
    const switchCalls: Array<{ zone: SurfaceZone; x: number; y: number }> = [];
    const verticalQueries: Array<{ pos: number; goalX: number; dir: "up" | "down" }> = [];

    const controller = new PointerSelectionController({
      getActiveZone: () => activeZone,
      classifyZone: (_x, y) => (y < 60 ? "header" : y > 500 ? "footer" : "body"),
      getSelection: (zone) => selections[zone],
      hitTest: (_zone, x, _y) => ({ pos: Math.max(1, Math.round(x / 10)), affinity: "forward" }),
      resolveUnitRange: (_zone, pos, unit) => {
        if (unit === "word") {
          const wordStart = Math.floor((pos - 1) / 5) * 5 + 1;
          return { from: wordStart, to: wordStart + 4 };
        }
        return { from: 1, to: 40 };
      },
      onSetSelection: (zone, anchor, head, affinity) => {
        selections[zone] = { anchor, head, affinity };
        selectionCalls.push({ zone, anchor, head, affinity });
      },
      onSwitchSurfaceZone: (targetZone, x, y) => {
        switchCalls.push({ zone: targetZone, x, y });
        activeZone = targetZone;
        selections[targetZone] = { anchor: 1, head: 1, affinity: "forward" };
      },
      getCaretPoint: (_zone, pos) => ({ x: pos * 10, y: 100 }),
      hitTestVerticalStep: (_zone, currentPos, goalColumnX, direction) => {
        verticalQueries.push({ pos: currentPos, goalX: goalColumnX, dir: direction });
        const nextPos = direction === "down" ? currentPos + 20 : Math.max(1, currentPos - 20);
        return { pos: nextPos, affinity: "forward" };
      },
    });

    return {
      controller,
      getActiveZone: () => activeZone,
      selections,
      selectionCalls,
      switchCalls,
      verticalQueries,
    };
  }

  it("enforces cross-zone protection: single-click is no-op, double-click switches zone cleanly without selecting body word 0", () => {
    const h = createHarness();

    // Single-click in header while in body -> strict NO-OP!
    h.controller.handleMouseDown({ x: 30, y: 20, detail: 1, shiftKey: false });
    h.controller.handleMouseMove(80, 20);
    h.controller.handleMouseUp();
    expect(h.getActiveZone()).toBe("body");
    expect(h.selectionCalls).toHaveLength(0);
    expect(h.switchCalls).toHaveLength(0);
    expect(h.selections.body).toEqual({ anchor: 5, head: 5, affinity: "forward" });

    // Double-click in header -> switches zone with collapsed caret, suppresses drag/dblclick/triple-click
    h.controller.handleMouseDown({ x: 30, y: 20, detail: 2, shiftKey: false });
    expect(h.getActiveZone()).toBe("header");
    expect(h.switchCalls).toHaveLength(1);
    expect(h.controller.getZoneSwitchedGestureId()).not.toBeNull();
    expect(h.controller.isDragActive()).toBe(false);

    // Trailing mousemove, dblclick, and detail=3 in same click train must be suppressed!
    h.controller.handleMouseMove(120, 20);
    expect(h.controller.handleDoubleClick()).toBe(false);
    h.controller.handleMouseDown({ x: 30, y: 20, detail: 3, shiftKey: false });
    h.controller.handleMouseUp();
    expect(h.selectionCalls).toHaveLength(0);
    expect(h.selections.header).toEqual({ anchor: 1, head: 1, affinity: "forward" });
  });

  it("handles same-zone click+drag, Shift+Click extension, double-click word drag, and triple-click paragraph", () => {
    const h = createHarness();

    // Single-click + drag
    h.controller.handleMouseDown({ x: 40, y: 120, detail: 1, shiftKey: false });
    expect(h.selections.body).toEqual({ anchor: 4, head: 4, affinity: "forward" });
    h.controller.handleMouseMove(110, 120);
    expect(h.selections.body).toEqual({ anchor: 4, head: 11, affinity: "forward" });
    h.controller.handleMouseUp();
    expect(h.controller.isDragActive()).toBe(false);

    // Shift+Click extends from existing anchor (4) to new head (18)
    h.controller.handleMouseDown({ x: 180, y: 120, detail: 1, shiftKey: true });
    h.controller.handleMouseUp();
    expect(h.selections.body).toEqual({ anchor: 4, head: 18, affinity: "forward" });

    // Double-click selects word [6, 10] and dragging snaps by word boundary
    h.controller.handleMouseDown({ x: 70, y: 120, detail: 2, shiftKey: false });
    expect(h.selections.body).toEqual({ anchor: 6, head: 10, affinity: "forward" });
    h.controller.handleMouseMove(130, 120); // word [11, 15]
    expect(h.selections.body).toEqual({ anchor: 6, head: 15, affinity: "forward" });
    h.controller.handleMouseUp();

    // Triple-click selects paragraph [1, 40]
    h.controller.handleMouseDown({ x: 70, y: 120, detail: 3, shiftKey: false });
    h.controller.handleMouseUp();
    expect(h.selections.body).toEqual({ anchor: 1, head: 40, affinity: "forward" });
  });

  it("retains goalColumnX across ArrowUp/Down (with Shift extension) and resets on horizontal/click", () => {
    const h = createHarness();

    // Start at pos=5 -> goalColumnX = 50
    expect(h.controller.moveVertical("down", false)).toBe(true);
    expect(h.controller.getGoalColumnX()).toBe(50);
    expect(h.selections.body).toEqual({ anchor: 25, head: 25, affinity: "forward" });

    // Second ArrowDown retains goalColumnX = 50 even though pos is now 25 (x=250)
    expect(h.controller.moveVertical("down", true)).toBe(true);
    expect(h.controller.getGoalColumnX()).toBe(50);
    expect(h.selections.body).toEqual({ anchor: 25, head: 45, affinity: "forward" });
    expect(h.verticalQueries.map((q) => q.goalX)).toEqual([50, 50]);

    // Reset on horizontal arrow
    h.controller.resetGoalColumnX();
    expect(h.controller.getGoalColumnX()).toBeNull();

    // Set goalColumnX again, then reset on pointer click
    expect(h.controller.moveVertical("up", false)).toBe(true);
    expect(h.controller.getGoalColumnX()).toBe(450);
    h.controller.handleMouseDown({ x: 90, y: 120, detail: 1, shiftKey: false });
    h.controller.handleMouseUp();
    expect(h.controller.getGoalColumnX()).toBeNull();
  });
});

describe("Browser Broadcast Bus, Leader Lease & Draft Storage", () => {
  it("falls back safely in headless environments and enforces leader lease mutual exclusion", async () => {
    const bus = createBrowserBroadcastBus("doc-engine-test-channel");
    const unsub = bus.subscribe(() => {});
    bus.postMessage({ type: "ping" });
    unsub();
    bus.close();

    const lease = createBrowserLeaderLease("doc-engine-test-lock");
    const events: string[] = [];
    const releases: Array<() => void> = [];

    let resolveFirstAcquired: (() => void) | null = null;
    const firstAcquired = new Promise<void>((r) => {
      resolveFirstAcquired = r;
    });
    let resolveSecondAcquired: (() => void) | null = null;
    const secondAcquired = new Promise<void>((r) => {
      resolveSecondAcquired = r;
    });

    const dispose1 = lease.tryAcquire(
      (rel) => {
        events.push("acquired:1");
        releases.push(rel);
        resolveFirstAcquired?.();
      },
      () => events.push("lost:1"),
    );
    const dispose2 = lease.tryAcquire(
      () => {
        events.push("acquired:2");
        resolveSecondAcquired?.();
      },
      () => events.push("lost:2"),
    );

    await firstAcquired;
    expect(events).toEqual(["acquired:1"]);

    releases[0]?.();
    await secondAcquired;
    expect(events).toEqual(["acquired:1", "lost:1", "acquired:2"]);

    dispose1();
    dispose2();
    expect(events).toEqual(["acquired:1", "lost:1", "acquired:2", "lost:2"]);
  });

  it("handles DraftStorageAdapter reads/writes and catches QuotaExceededError cleanly", () => {
    const map = new Map<string, string>();
    const okStorage = createDraftStorageAdapter({
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => {
        map.set(k, v);
      },
      removeItem: (k) => {
        map.delete(k);
      },
    });
    expect(okStorage.set("draft", "hello")).toBe(true);
    expect(okStorage.get("draft")).toBe("hello");
    expect(okStorage.clear("draft")).toBe(true);
    expect(okStorage.get("draft")).toBeNull();

    const throwingStorage = createDraftStorageAdapter({
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    });
    expect(throwingStorage.set("draft", "hello")).toBe(false);
    expect(throwingStorage.get("draft")).toBeNull();
    expect(throwingStorage.clear("draft")).toBe(false);
  });

  it("wraps ASCII words at whitespace boundaries with proportional CanvasTextMeasurer", () => {
    const measurer = new CanvasTextMeasurer({
      autoHookDocumentFonts: false,
      backend: (_fontCss, text) => text.length * 8,
    });
    const para = createParagraph([createText("repeating table headers across page boundaries")]);
    // 34 chars * 8px = 272px -> "repeating table headers across pag" fits, "page" must wrap intact!
    const lines = breakParagraphIntoLines(para, 272, "1", "1", { measurer });
    expect(lines.length).toBe(2);
    expect(lines[0]!.fragments.map((f) => f.text).join("")).toBe("repeating table headers across ");
    expect(lines[1]!.fragments.map((f) => f.text).join("")).toBe("page boundaries");
  });
});
