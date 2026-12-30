import { describe, expect, it } from "vitest";
import { createDocument, createParagraph, createText } from "../../src/l0-model/index.ts";
import {
  type BidiRawFragment,
  buildVisualCaretStops,
  classifyBidiCodePoint,
  hitTestBidiFragments,
  layoutLineVisualFragments,
  queryBidiCaretX,
  reorderVisualRuns,
  resolveBaseDirection,
  resolveBidiRuns,
  stepVisualCaret,
} from "../../src/l8-layout/bidi.ts";
import {
  hitTestPagePoint,
  layoutDocument,
  queryCaretGeometry,
  stepVisualHorizontalInLayout,
} from "../../src/l8-layout/index.ts";

function measureSimple(text: string): number {
  let w = 0;
  for (let i = 0; i < text.length; i += 1) {
    const cp = text.codePointAt(i)!;
    if (cp > 0xffff) i += 1;
    w += cp > 0x2e7f ? 15 : 8.5;
  }
  return Math.ceil(w);
}

describe("UAX #9 BiDi direction, split-caret affinity & hit-testing", () => {
  it("classifies core Unicode BiDi ranges from spec/bidi-direction.json", () => {
    expect(classifyBidiCodePoint(0x0041)).toBe("L"); // 'A'
    expect(classifyBidiCodePoint(0x05d0)).toBe("R"); // Hebrew Alef
    expect(classifyBidiCodePoint(0xfb1d)).toBe("R"); // Hebrew presentation form
    expect(classifyBidiCodePoint(0x0633)).toBe("AL"); // Arabic Seen
    expect(classifyBidiCodePoint(0x0031)).toBe("EN"); // ASCII '1'
    expect(classifyBidiCodePoint(0x0661)).toBe("AN"); // Arabic-Indic '١'
    expect(classifyBidiCodePoint(0x2066)).toBe("LRI");
    expect(classifyBidiCodePoint(0x2067)).toBe("RLI");
    expect(classifyBidiCodePoint(0x2068)).toBe("FSI");
    expect(classifyBidiCodePoint(0x2069)).toBe("PDI");
    expect(classifyBidiCodePoint(0x200e)).toBe("LRM");
    expect(classifyBidiCodePoint(0x200f)).toBe("RLM");
  });

  it("keeps digits LTR (level 2) inside Arabic RTL sentence (level 1): 'السعر 123 ريال'", () => {
    const sentence = "السعر 123 ريال";
    expect(resolveBaseDirection(sentence, "auto")).toBe("rtl");

    const runs = resolveBidiRuns(sentence, "rtl");
    expect(runs.length).toBe(3);

    expect(runs[0]).toMatchObject({
      text: "السعر ",
      level: 1,
      direction: "rtl",
      logicalStart: 0,
      logicalEnd: 6,
    });
    expect(runs[1]).toMatchObject({
      text: "123",
      level: 2,
      direction: "ltr",
      logicalStart: 6,
      logicalEnd: 9,
    });
    expect(runs[2]).toMatchObject({
      text: " ريال",
      level: 1,
      direction: "rtl",
      logicalStart: 9,
      logicalEnd: 14,
    });

    const visual = reorderVisualRuns(runs);
    expect(visual.map((r) => r.text)).toEqual([" ريال", "123", "السعر "]);
    expect(visual.map((r) => r.level)).toEqual([1, 2, 1]);
  });

  it("resolves LTR + Hebrew/Arabic mixed sentences and reorders via UAX #9 L2", () => {
    const mixed = "Hello שלום world";
    const runs = resolveBidiRuns(mixed, "ltr");
    expect(runs.map((r) => ({ text: r.text, level: r.level, dir: r.direction }))).toEqual([
      { text: "Hello ", level: 0, dir: "ltr" },
      { text: "שלום", level: 1, dir: "rtl" },
      { text: " world", level: 0, dir: "ltr" },
    ]);

    const visual = reorderVisualRuns(runs);
    expect(visual.map((r) => r.text)).toEqual(["Hello ", "שלום", " world"]);
  });

  it("resolves neutrals between same-direction runs vs opposing runs and respects isolates", () => {
    // Space between Hebrew words stays RTL (level 1) in LTR base
    const hebrewPair = resolveBidiRuns("שלום עולם", "ltr");
    expect(hebrewPair.length).toBe(1);
    expect(hebrewPair[0]?.level).toBe(1);
    expect(hebrewPair[0]?.direction).toBe("rtl");

    // Space between LTR and RTL in LTR base takes embedding direction (level 0 LTR)
    const ltrThenRtl = resolveBidiRuns("ab גד", "ltr");
    expect(ltrThenRtl.map((r) => ({ text: r.text, level: r.level }))).toEqual([
      { text: "ab ", level: 0 },
      { text: "גד", level: 1 },
    ]);

    // First-strong auto skips leading isolate block
    const withIsolate = "\u2067שלום\u2069 Hello";
    expect(resolveBaseDirection(withIsolate, "auto")).toBe("ltr");
  });

  it("disambiguates split-caret backward vs forward affinity at LTR/RTL boundaries", () => {
    // Build a line where LTR "abc" is immediately followed by RTL "שלום" followed by LTR "xyz"
    const text = "abcשלוםxyz";
    const raw: BidiRawFragment[] = [
      {
        kind: "text",
        text,
        marks: [],
        posFrom: 1,
        posTo: 1 + text.length,
        width: measureSimple(text),
        isDynamicField: false,
      },
    ];

    const visual = layoutLineVisualFragments(raw, 40, 400, "ltr");
    expect(visual.map((f) => ({ text: f.text, level: f.bidiLevel, dir: f.direction }))).toEqual([
      { text: "abc", level: 0, dir: "ltr" },
      { text: "שלום", level: 1, dir: "rtl" },
      { text: "xyz", level: 0, dir: "ltr" },
    ]);

    const boundaryPos = 1 + 3; // between "abc" (pos 1..4) and "שלום" (pos 4..8)
    const xBackward = queryBidiCaretX(visual, 1, 40, 400, "ltr", boundaryPos, "backward");
    const xForward = queryBidiCaretX(visual, 1, 40, 400, "ltr", boundaryPos, "forward");

    // Trailing edge of LTR "abc" is on the LEFT of "שלום";
    // Leading edge of RTL "שלום" is on the RIGHT of "שלום"!
    expect(xBackward).toBe(visual[0]!.x + visual[0]!.width);
    expect(xForward).toBe(visual[1]!.x + visual[1]!.width);
    expect(xForward).toBeGreaterThan(xBackward);

    // Interior of RTL fragment "שלום" moves strictly right-to-left
    const xStartRtl = queryBidiCaretX(visual, 1, 40, 400, "ltr", 5, "forward");
    const xMidRtl = queryBidiCaretX(visual, 1, 40, 400, "ltr", 6, "forward");
    const xEndRtl = queryBidiCaretX(visual, 1, 40, 400, "ltr", 7, "forward");
    expect(xStartRtl).toBeGreaterThan(xMidRtl);
    expect(xMidRtl).toBeGreaterThan(xEndRtl);
  });

  it("right-aligns RTL base lines and snaps dynamic {PAGE} field inside RTL to posFrom (ADR-06)", () => {
    const prefix = "صفحة ";
    const suffix = " من";
    const fieldWidth = 28;
    const lineStartX = 50;
    const lineWidth = 400;

    const raw: BidiRawFragment[] = [
      {
        kind: "text",
        text: prefix,
        marks: [],
        posFrom: 1,
        posTo: 1 + prefix.length,
        width: measureSimple(prefix),
        isDynamicField: false,
      },
      {
        kind: "page_number",
        text: "3",
        marks: [],
        posFrom: 1 + prefix.length,
        posTo: 1 + prefix.length + 1,
        width: fieldWidth,
        isDynamicField: true,
      },
      {
        kind: "text",
        text: suffix,
        marks: [],
        posFrom: 1 + prefix.length + 1,
        posTo: 1 + prefix.length + 1 + suffix.length,
        width: measureSimple(suffix),
        isDynamicField: false,
      },
    ];

    const visual = layoutLineVisualFragments(raw, lineStartX, lineWidth, "rtl");
    const totalWidth = raw.reduce((s, r) => s + r.width, 0);

    // RTL base line aligns to right edge: lineStartX + lineWidth - totalWidth
    expect(visual[0]!.x).toBe(lineStartX + lineWidth - totalWidth);
    expect(visual[visual.length - 1]!.x + visual[visual.length - 1]!.width).toBe(
      lineStartX + lineWidth,
    );

    const fieldFrag = visual.find((f) => f.isDynamicField)!;
    expect(fieldFrag).toBeDefined();
    expect(fieldFrag.bidiLevel).toBe(1);

    // Clicking anywhere inside {PAGE} snaps strictly to posFrom (ADR-06)
    const hitLeft = hitTestBidiFragments(visual, 1, lineStartX, fieldFrag.x + 2);
    const hitCenter = hitTestBidiFragments(
      visual,
      1,
      lineStartX,
      fieldFrag.x + fieldFrag.width / 2,
    );
    const hitRight = hitTestBidiFragments(visual, 1, lineStartX, fieldFrag.x + fieldFrag.width - 2);
    for (const hit of [hitLeft, hitCenter, hitRight]) {
      expect(hit.pos).toBe(fieldFrag.posFrom);
      expect(hit.hitDynamicField).toBe(true);
    }

    // Clicking near right edge of RTL prefix hits lower logical offset (near posFrom),
    // clicking near left edge hits higher logical offset (near posTo).
    const rtlPrefix = visual.find((f) => f.text === prefix)!;
    const hitNearRight = hitTestBidiFragments(
      visual,
      1,
      lineStartX,
      rtlPrefix.x + rtlPrefix.width - 2,
    );
    const hitNearLeft = hitTestBidiFragments(visual, 1, lineStartX, rtlPrefix.x + 2);
    expect(hitNearRight.pos).toBe(rtlPrefix.posFrom);
    expect(hitNearLeft.pos).toBe(rtlPrefix.posTo);
  });

  it("sweeps visual caret left-to-right and right-to-left cleanly across mixed LTR/RTL/digits", () => {
    const text = "السعر 123 ريال";
    const raw: BidiRawFragment[] = [
      {
        kind: "text",
        text,
        marks: [],
        posFrom: 0,
        posTo: text.length,
        width: measureSimple(text),
        isDynamicField: false,
      },
    ];
    const visual = layoutLineVisualFragments(raw, 0, 500, "rtl");
    const stops = buildVisualCaretStops(visual, 0);
    expect(stops.length).toBeGreaterThan(text.length);

    // Forward sweep from leftmost stop
    const forwardVisited = [stops[0]!];
    for (let i = 0; i < stops.length * 2; i += 1) {
      const cur = forwardVisited[forwardVisited.length - 1]!;
      const next = stepVisualCaret(visual, 0, cur.pos, cur.affinity, "right");
      if (next.pos === cur.pos && next.affinity === cur.affinity) break;
      forwardVisited.push(next);
    }
    expect(forwardVisited).toEqual(stops);

    // Reverse sweep from rightmost stop is exact inverse
    const backwardVisited = [forwardVisited[forwardVisited.length - 1]!];
    for (let i = 0; i < stops.length * 2; i += 1) {
      const cur = backwardVisited[backwardVisited.length - 1]!;
      const prev = stepVisualCaret(visual, 0, cur.pos, cur.affinity, "left");
      if (prev.pos === cur.pos && prev.affinity === cur.affinity) break;
      backwardVisited.push(prev);
    }
    expect([...backwardVisited].reverse()).toEqual(forwardVisited);
  });

  it("C-1: classifies SMP astral RTL scripts and resolves them to level 1", () => {
    expect(classifyBidiCodePoint(0x10800)).toBe("R"); // Cypriot
    expect(classifyBidiCodePoint(0x10900)).toBe("R"); // Phoenician
    expect(classifyBidiCodePoint(0x10a00)).toBe("R"); // Kharoshthi
    expect(classifyBidiCodePoint(0x1e900)).toBe("R"); // Adlam
    expect(classifyBidiCodePoint(0x1ee00)).toBe("AL"); // Arabic Mathematical Alphabetic Symbols

    expect(resolveBaseDirection("\u{10900}\u{10901}", "auto")).toBe("rtl");

    const runs = resolveBidiRuns("abc \u{10900}\u{10901} xyz", "ltr");
    expect(runs.map((r) => ({ text: r.text, level: r.level, dir: r.direction }))).toEqual([
      { text: "abc ", level: 0, dir: "ltr" },
      { text: "\u{10900}\u{10901}", level: 1, dir: "rtl" },
      { text: " xyz", level: 0, dir: "ltr" },
    ]);
  });

  it("C-2: clamps mid-surrogate offsets and never teleports in stepVisualCaret on surrogate pairs", () => {
    const text = "a😀ש😀b";
    const posFrom = 10;
    const raw: BidiRawFragment[] = [
      {
        kind: "text",
        text,
        marks: [],
        posFrom,
        posTo: posFrom + text.length, // 17
        width: measureSimple(text),
        isDynamicField: false,
      },
    ];

    const visual = layoutLineVisualFragments(raw, 0, 400, "ltr");
    // Mid-surrogate offset 12 (low surrogate of first emoji at [11..13)) clamps to 11
    const xMid = queryBidiCaretX(visual, posFrom, 0, 400, "ltr", 12, "forward");
    const xHigh = queryBidiCaretX(visual, posFrom, 0, 400, "ltr", 11, "forward");
    expect(xMid).toBe(xHigh);

    // Stepping right from mid-surrogate 12 must NOT teleport to end of line (pos 17)
    const stepped = stepVisualCaret(visual, posFrom, 12, "backward", "right");
    expect(stepped.pos).not.toBe(17);
  });

  it("C-3: tracks overflowIsolateCount & overflowEmbeddingCount beyond MAX_DEPTH=125 (UAX #9 X5a-X6a)", () => {
    const deep = `${"\u2067".repeat(130)}X${"\u2069".repeat(65)}abc${"\u2069".repeat(65)}`;
    const runs = resolveBidiRuns(deep, "ltr");
    const abcRun = runs.find((r) => r.text.includes("abc"));
    expect(abcRun).toBeDefined();
    // Active RLI stack must stay at odd RTL level 125 (so strong 'L' resolves to 126 via I2, never 0!)
    expect(abcRun!.level).toBeGreaterThanOrEqual(125);
  });

  it("C-4: treats LRI..PDI as neutral ON in outer Isolating Run Sequence (UAX #9 BD13/X10)", () => {
    const text = "א \u2066abc\u2069 ב";
    const visual = reorderVisualRuns(resolveBidiRuns(text, "ltr"));
    const visualTexts = visual.map((r) => r.text);
    const betIdx = visualTexts.findIndex((t) => t.includes("ב"));
    const abcIdx = visualTexts.findIndex((t) => t.includes("abc"));
    const alefIdx = visualTexts.findIndex((t) => t.includes("א"));
    expect(betIdx).toBeGreaterThanOrEqual(0);
    expect(abcIdx).toBeGreaterThan(betIdx);
    expect(alefIdx).toBeGreaterThan(abcIdx);
  });

  it("C-5: resets trailing whitespace to baseLevel (L1) and deduplicates same-direction caret stops", () => {
    const trailing = "Hello \u202Eworld 123   ";
    const runs = resolveBidiRuns(trailing, "ltr");
    const lastRun = runs[runs.length - 1]!;
    expect(lastRun.text.endsWith("   ")).toBe(true);
    expect(lastRun.level).toBe(0);

    // Adjacent same-direction LTR fragments (bold "ab" + plain "cd") must NOT emit duplicate stop at pos=3
    const sameDirRaw: BidiRawFragment[] = [
      {
        kind: "text",
        text: "ab",
        marks: ["bold"],
        posFrom: 1,
        posTo: 3,
        width: measureSimple("ab"),
        isDynamicField: false,
      },
      {
        kind: "text",
        text: "cd",
        marks: [],
        posFrom: 3,
        posTo: 5,
        width: measureSimple("cd"),
        isDynamicField: false,
      },
    ];
    const visual = layoutLineVisualFragments(sameDirRaw, 0, 200, "ltr");
    const stops = buildVisualCaretStops(visual, 1);
    const stopsAtBoundary = stops.filter((s) => s.pos === 3);
    expect(stopsAtBoundary.length).toBe(1);
  });

  it("Round 3 E2E: layoutDocument + hitTestPagePoint + queryCaretGeometry wire BiDi reordering and split-caret affinity", () => {
    const doc = createDocument([createParagraph([createText("Hello שלום World")])]);
    const snap = layoutDocument(doc);
    const line = snap.pages[0]!.lines[0]!;
    expect(line.fragments.some((f) => (f.bidiLevel ?? 0) === 1)).toBe(true);

    // Boundary between LTR "Hello " (pos 1..7) and RTL "שלום" (pos 7..11) has split-caret X!
    const backwardCaret = queryCaretGeometry(snap, 7, "backward");
    const forwardCaret = queryCaretGeometry(snap, 7, "forward");
    expect(forwardCaret.x).not.toBe(backwardCaret.x);

    // Hit-testing inside the RTL fragment lands within its logical token range [7..11]
    const rtlFrag = line.fragments.find((f) => (f.bidiLevel ?? 0) === 1)!;
    const hit = hitTestPagePoint(snap, 0, rtlFrag.x + rtlFrag.width / 2, rtlFrag.y + 5);
    expect(hit.pos).toBeGreaterThanOrEqual(rtlFrag.posFrom);
    expect(hit.pos).toBeLessThanOrEqual(rtlFrag.posTo);
  });

  it("stepVisualHorizontalInLayout crosses soft-wrapped LTR+RTL line ends cleanly in both directions without trapping in RTL", () => {
    const doc = createDocument([
      createParagraph([
        createText("中文排版与 English mixed script，以及从右到左脚本："),
        createText("مرحبا بالعالم שלום עולם"),
        createText(" — trailing continuation onto wrapped line two."),
      ]),
    ]);
    const snap = layoutDocument(doc);
    const lines = snap.pages[0]!.lines;
    expect(lines.length).toBeGreaterThanOrEqual(2);
    const line0 = lines[0]!;
    const line1 = lines[1]!;
    expect(line0.fragments.some((f) => (f.bidiLevel ?? 0) > 0)).toBe(true);

    // At the visual rightmost stop of line0 (which ends in an RTL run), ArrowRight must advance
    // to line1's first stop instead of returning null (which would fall back to pos+1 inside RTL!).
    const line0Stops = buildVisualCaretStops(
      line0.fragments.map((f) => ({
        kind: f.kind,
        text: f.text,
        marks: f.marks,
        posFrom: f.posFrom,
        posTo: f.posTo,
        x: f.x,
        y: f.y,
        width: f.width,
        isDynamicField: f.isDynamicField,
        bidiLevel: f.bidiLevel ?? 0,
        direction: (f.bidiLevel ?? 0) % 2 === 1 ? "rtl" : "ltr",
      })),
      line0.posFrom,
    );
    const lastVisualStopOnLine0 = line0Stops[line0Stops.length - 1]!;
    const steppedToLine1 = stepVisualHorizontalInLayout(
      snap,
      lastVisualStopOnLine0.pos,
      lastVisualStopOnLine0.affinity,
      "right",
    );
    expect(steppedToLine1).not.toBeNull();
    const caretOnLine1 = queryCaretGeometry(snap, steppedToLine1!.pos, steppedToLine1!.affinity);
    expect(caretOnLine1.y).toBe(line1.y);

    // Pressing ArrowLeft from the start of line1 must step cleanly back to line0's visual rightmost stop
    const steppedBackToLine0 = stepVisualHorizontalInLayout(
      snap,
      steppedToLine1!.pos,
      steppedToLine1!.affinity,
      "left",
    );
    expect(steppedBackToLine0).toEqual(lastVisualStopOnLine0);
  });
});
