import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assignCanvasPoolSlots,
  clampFloatDragPosition,
  computePageFrameMetrics,
  computePageReuseTrace,
  computeSafeBackingScale,
  findFloatHitAtPoint,
  findVisiblePageWindow,
  mapClientPointToPage,
  mountEditor,
} from "../../host/index.ts";
import {
  createDocument,
  createParagraph,
  createText,
  DEFAULT_SECTION_PROPS,
  extractPlainText,
} from "../../src/l0-model/index.ts";
import { layoutDocument, type PageBox } from "../../src/l8-layout/index.ts";
import { computePageViewPlacements, type PlacementStack } from "../../src/l9-view/index.ts";

function makePageBox(
  pageIndex: number,
  width: number,
  height: number,
  floats: PageBox["floats"] = [],
): PageBox {
  return {
    pageIndex,
    displayPageNumber: pageIndex + 1,
    sectionIndex: 0,
    pageWidth: width,
    pageHeight: height,
    marginTop: 72,
    marginBottom: 72,
    marginLeft: 72,
    marginRight: 72,
    headerText: "",
    footerText: "",
    incomingBreakKey: "",
    outgoingBreakToken: null,
    startBlockIndex: 0,
    startBlockOpenPos: 0,
    endBlockIndexExclusive: 0,
    collapsedCarriers: [],
    lines: [],
    floats,
  };
}

function makeSyntheticStack(
  heights: readonly number[],
  widths?: readonly number[],
): PlacementStack {
  let cursorY = 24;
  let maxWidth = 0;
  const placements = heights.map((h, i) => {
    const w = widths?.[i] ?? 794;
    if (w > maxWidth) maxWidth = w;
    const page = makePageBox(i, w, h);
    const pl = {
      pageIndex: i,
      page,
      canonicalVisibleBounds: {
        cropTop: 0,
        cropBottom: h,
        visibleHeight: h,
        width: w,
      },
      displayOffsetY: cursorY,
      showHeaderFooter: true,
    };
    cursorY += h + (i === heights.length - 1 ? 24 : 24);
    return pl;
  });

  return {
    hidePageWhitespace: false,
    totalCanvasWidth: maxWidth + 48,
    totalCanvasHeight: cursorY,
    placements,
  };
}

class FakeElement {
  public readonly tagName: string;
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public clientHeight = 800;
  public clientWidth = 900;
  public value = "";
  public tabIndex = -1;
  public parent: FakeElement | null = null;
  private readonly listeners = new Map<string, Array<(ev: unknown) => void>>();

  public constructor(tagName: string) {
    this.tagName = tagName.toLowerCase();
  }

  public setAttribute(name: string, val: string): void {
    this.attributes.set(name, val);
  }
  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  public appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  public insertBefore(child: FakeElement, reference: FakeElement | null): FakeElement {
    child.parent = this;
    const refIdx = reference ? this.children.indexOf(reference) : -1;
    if (refIdx === -1) {
      this.children.push(child);
    } else {
      this.children.splice(refIdx, 0, child);
    }
    return child;
  }
  public remove(): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx !== -1) this.parent.children.splice(idx, 1);
    this.parent = null;
  }
  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx !== -1) arr.splice(idx, 1);
  }
  public dispatch(type: string, ev: unknown): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(ev);
    }
  }
  public focus(): void {
    this.dispatch("focus", {});
  }
  public blur(): void {
    this.dispatch("blur", {});
  }
  public setPointerCapture(): void {}
  public releasePointerCapture(): void {}
  public getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return {
      left: 0,
      top: -this.scrollTop,
      width: Number.parseFloat(this.style.width || "0") || this.clientWidth,
      height: Number.parseFloat(this.style.height || "0") || this.clientHeight,
    };
  }
  public getContext(): CanvasRenderingContext2D | null {
    return {
      canvas: this as unknown as HTMLCanvasElement,
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      rect: () => {},
      clip: () => {},
      fillRect: () => {},
      strokeRect: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => {},
      fillText: () => {},
      setLineDash: () => {},
      setTransform: () => {},
      measureText: (t: string) => ({ width: t.length * 6 }),
      getImageData: () => ({ data: new Uint8ClampedArray(16).fill(255) }),
    } as unknown as CanvasRenderingContext2D;
  }
}

function findByTestId(root: FakeElement, testId: string): FakeElement | null {
  if (root.getAttribute("data-testid") === testId) return root;
  for (const ch of root.children) {
    const found = findByTestId(ch, testId);
    if (found) return found;
  }
  return null;
}

describe("Virtualized 7-canvas stage geometry & pool", () => {
  it("binary-searches 109 pages synchronously and recycles a 7-canvas pool with zero overlap", () => {
    const stack = makeSyntheticStack(new Array<number>(109).fill(1123));
    const winStart = findVisiblePageWindow(stack, 0, 900, 2);
    expect(winStart.firstVisible).toBe(0);
    expect(winStart.startIndex).toBe(0);
    expect(winStart.endIndex).toBeLessThanOrEqual(4);

    let slots: (number | null)[] = new Array<number | null>(7).fill(null);
    slots = assignCanvasPoolSlots(slots, winStart);
    expect(slots.filter((p) => p !== null).length).toBeLessThanOrEqual(7);
    expect(slots).toContain(0);

    // Jump straight from page 1 to page 109
    const p108Top = stack.placements[108]!.displayOffsetY;
    const winEnd = findVisiblePageWindow(stack, p108Top, 900, 2);
    expect(winEnd.firstVisible).toBe(108);
    expect(winEnd.lastVisible).toBe(108);
    expect(winEnd.startIndex).toBe(106);
    expect(winEnd.endIndex).toBe(108);

    slots = assignCanvasPoolSlots(slots, winEnd);
    expect(slots).toContain(108);
    expect(slots).not.toContain(0);
    expect(slots.filter((p) => p !== null).length).toBe(3);

    // Adjacent scroll preserves existing slot binding (no flash/remount)
    const winAdj = findVisiblePageWindow(stack, stack.placements[107]!.displayOffsetY, 900, 2);
    const slotOf108Before = slots.indexOf(108);
    const nextSlots = assignCanvasPoolSlots(slots, winAdj);
    expect(nextSlots.indexOf(108)).toBe(slotOf108Before);
  });

  it("caps backing scale so Chromium GPU canvas height never exceeds 16384px", () => {
    expect(computeSafeBackingScale(1123, 2)).toBe(2);
    const capped = computeSafeBackingScale(12000, 2);
    expect(12000 * capped).toBeLessThanOrEqual(16384);
  });

  it("maps client points accurately across scale(), Landscape centering (164.5px), and inter-page gaps", () => {
    // Page 0: Portrait (794px), Page 1: Landscape (1123px) -> difference = 329px -> centering offset = 164.5px!
    const stack = makeSyntheticStack([1123, 794], [794, 1123]);
    const p0Metrics = computePageFrameMetrics(stack, 0, 24)!;
    const p1Metrics = computePageFrameMetrics(stack, 1, 24)!;
    expect(p0Metrics.left - p1Metrics.left).toBeCloseTo(164.5, 1);

    // Click at exact left content edge of Portrait page 0 at scale 0.5
    const scale = 0.5;
    const stackRect = { left: 100, top: 50, width: stack.totalCanvasWidth * scale };
    const mappedP0 = mapClientPointToPage(
      stack,
      stackRect.left + p0Metrics.left * scale,
      stackRect.top + (p0Metrics.top + 100) * scale,
      stackRect,
      24,
    );
    expect(mappedP0.pageIndex).toBe(0);
    expect(mappedP0.pageLocalX).toBeCloseTo(0, 1);
    expect(mappedP0.pageLocalY).toBeCloseTo(100, 1);

    // Click inside Landscape page 1 -> zero 164.5px drift
    const mappedP1 = mapClientPointToPage(
      stack,
      stackRect.left + (p1Metrics.left + 200) * scale,
      stackRect.top + (p1Metrics.top + 50) * scale,
      stackRect,
      24,
    );
    expect(mappedP1.pageIndex).toBe(1);
    expect(mappedP1.pageLocalX).toBeCloseTo(200, 1);
    expect(mappedP1.pageLocalY).toBeCloseTo(50, 1);

    // Click in inter-page gap clamps cleanly to nearest page edge
    const gapY = p0Metrics.top + p0Metrics.height + 12;
    const mappedGap = mapClientPointToPage(
      stack,
      stackRect.left + p0Metrics.left * scale,
      stackRect.top + gapY * scale,
      stackRect,
      24,
    );
    expect(mappedGap.inInterPageGap).toBe(true);
    expect(mappedGap.pageLocalY).toBeGreaterThanOrEqual(0);
  });

  it("hit-tests and clamps floating obstacles inside page content bounds", () => {
    const page = makePageBox(0, 794, 1123, [
      {
        id: "flt_1",
        sourceBlockId: "p1",
        sourceBlockFrom: 0,
        sourceBlockTo: 5,
        x: 500,
        y: 120,
        width: 140,
        height: 80,
      },
    ]);
    expect(findFloatHitAtPoint(page, 520, 150)?.id).toBe("flt_1");
    expect(findFloatHitAtPoint(page, 100, 150)).toBeNull();

    const clamped = clampFloatDragPosition(page, page.floats[0]!, -50, 2000);
    expect(clamped.x).toBe(72);
    expect(clamped.y).toBe(1123 - 72 - 80);
  });

  it("computes real PageTraceEntry statuses via === reference identity", () => {
    const doc1 = createDocument([createParagraph([createText("Hello world")])], {
      sectionProps: DEFAULT_SECTION_PROPS,
    });
    const layout1 = layoutDocument(doc1, null, null);
    const traceInit = computePageReuseTrace(null, layout1);
    expect(traceInit[0]?.status).toBe("reflowed");

    const traceSame = computePageReuseTrace(layout1, layout1);
    expect(traceSame[0]?.status).toBe("untouched_prefix");

    const stack = computePageViewPlacements(layout1);
    expect(stack.placements.length).toBeGreaterThanOrEqual(1);
  });
});

describe("mountEditor virtualized pool, time-travel lock & harness global", () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  afterEach(() => {
    vi.restoreAllMocks();
    (globalThis as unknown as { document?: unknown }).document = origDoc;
    (globalThis as unknown as { window?: unknown }).window = origWin;
  });

  it("locks mutations and buffers remote packets while scrubbing time-travel, and protects primary harness global", () => {
    const fakeDoc = {
      createElement: (tag: string) => new FakeElement(tag),
    };
    const fakeWin = {
      devicePixelRatio: 1,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (globalThis as unknown as { document: unknown }).document = fakeDoc;
    (globalThis as unknown as { window: unknown }).window = fakeWin;

    const root = new FakeElement("div");
    const secondaryRoot = new FakeElement("div");
    const primary = mountEditor(root as unknown as HTMLElement, {
      initialDoc: createDocument([createParagraph([createText("Alpha")])], {
        sectionProps: DEFAULT_SECTION_PROPS,
      }),
      canvasPoolSize: 7,
    });

    // Harness global registered for primary editor
    const harness = (
      fakeWin as unknown as { __DOC_ENGINE_HARNESS__?: typeof window.__DOC_ENGINE_HARNESS__ }
    ).__DOC_ENGINE_HARNESS__;
    expect(harness).toBeDefined();
    expect(harness?.getPageCount()).toBe(1);
    expect(harness?.getMountedCanvasDiagnostics().length).toBe(7);

    // Secondary peer MUST NOT overwrite primary harness global
    const secondary = mountEditor(secondaryRoot as unknown as HTMLElement, {
      isSecondaryPeer: true,
    });
    expect(
      (fakeWin as unknown as { __DOC_ENGINE_HARNESS__?: unknown }).__DOC_ENGINE_HARNESS__,
    ).toBe(harness);
    secondary.destroy();

    // Stage & page-stack test IDs exist
    expect(findByTestId(root, "editor-stage")).not.toBeNull();
    expect(findByTestId(root, "page-stack")).not.toBeNull();

    // Make an edit -> creates time-travel frame
    let subCalls = 0;
    const unsub = primary.subscribe(() => {
      subCalls += 1;
    });
    primary.dispatch("insert_text", { text: "!" });
    expect(subCalls).toBeGreaterThanOrEqual(1);
    expect(extractPlainText(primary.getEngine().getState().doc)).toBe("!Alpha");

    const tt = primary.getTimeTravel();
    expect(tt.getFrames().length).toBe(2);
    expect(tt.isScrubbingReadOnly()).toBe(false);

    // Scrub to baseline (read-only lock ON)
    tt.scrubTo(0);
    expect(tt.isScrubbingReadOnly()).toBe(true);
    expect(extractPlainText(primary.getEngine().getState().doc)).toBe("Alpha");

    // Local edit MUST be denied during read-only scrub
    const denied = primary.dispatch("insert_text", { text: "BLOCKED" });
    expect(denied.status).toBe("denied");
    expect(extractPlainText(primary.getEngine().getState().doc)).toBe("Alpha");

    // Remote packet MUST be buffered instead of mutating historical view
    let remoteApplied = false;
    primary.enqueueRemoteSyncPacket(() => {
      remoteApplied = true;
    });
    expect(remoteApplied).toBe(false);
    expect(tt.getBufferedRemotePacketCount()).toBe(1);

    // Return to live -> restores live state AND replays buffered remote packet
    tt.returnToLive();
    expect(tt.isScrubbingReadOnly()).toBe(false);
    expect(tt.getBufferedRemotePacketCount()).toBe(0);
    expect(remoteApplied).toBe(true);
    expect(extractPlainText(primary.getEngine().getState().doc)).toBe("!Alpha");

    unsub();
    primary.destroy();
    expect(
      (fakeWin as unknown as { __DOC_ENGINE_HARNESS__?: unknown }).__DOC_ENGINE_HARNESS__,
    ).toBeUndefined();
  });

  it("paints page frames behind canvas layers, clamps pool size, and exposes overlay/time-travel diagnostics", () => {
    const fakeDoc = {
      createElement: (tag: string) => new FakeElement(tag),
    };
    const fakeWin = {
      devicePixelRatio: 1,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (globalThis as unknown as { document: unknown }).document = fakeDoc;
    (globalThis as unknown as { window: unknown }).window = fakeWin;

    const root = new FakeElement("div");
    const editor = mountEditor(root as unknown as HTMLElement, {
      initialDoc: createDocument([createParagraph([createText("Alpha")])], {
        sectionProps: DEFAULT_SECTION_PROPS,
      }),
      canvasPoolSize: 999,
    });

    // Pool size is clamped to sane bounds on both ends
    expect(editor.getMountedCanvasDiagnostics().length).toBe(10);
    const lowerRoot = new FakeElement("div");
    const lowerEditor = mountEditor(lowerRoot as unknown as HTMLElement, {
      isSecondaryPeer: true,
      canvasPoolSize: 1,
    });
    expect(lowerEditor.getMountedCanvasDiagnostics().length).toBe(3);
    lowerEditor.destroy();

    // DOM painting order: every page frame precedes every canvas AND has a lower z-index,
    // so opaque page frames can never cover the visible canvas layers.
    const stage = root.children[0];
    const pageStackEl = stage?.children[0];
    expect(pageStackEl?.getAttribute("data-testid")).toBe("page-stack");
    const children = pageStackEl?.children ?? [];
    const firstCanvasIdx = children.findIndex((c) => c.tagName === "canvas");
    const frameIdxs: number[] = [];
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (!child) continue;
      if (child.getAttribute("data-testid")?.startsWith("page-frame-")) frameIdxs.push(i);
    }
    expect(frameIdxs.length).toBeGreaterThan(0);
    expect(firstCanvasIdx).toBeGreaterThan(0);
    expect(Math.max(...frameIdxs)).toBeLessThan(firstCanvasIdx);
    for (const idx of frameIdxs) {
      expect(children[idx]?.style.zIndex).toBe("0");
    }
    for (const child of children) {
      if (child.tagName !== "canvas") continue;
      expect(child.style.zIndex).toBe("1");
      expect(child.style.pointerEvents).toBe("auto");
    }

    // Harness diagnostics expose live overlay flags & time-travel buffering state
    editor.setDebugOverlays({ showLineBoxes: true });
    const harness = (
      fakeWin as unknown as { __DOC_ENGINE_HARNESS__?: typeof window.__DOC_ENGINE_HARNESS__ }
    ).__DOC_ENGINE_HARNESS__;
    expect(harness?.getDebugOverlays?.().showLineBoxes).toBe(true);
    expect(harness?.getDebugOverlays?.().showFloatObstacles).toBe(false);
    expect(harness?.getTimeTravelInfo?.().isScrubbingReadOnly).toBe(false);
    expect(harness?.getTimeTravelInfo?.().bufferedRemotePacketCount).toBe(0);

    editor.destroy();
  });
});
