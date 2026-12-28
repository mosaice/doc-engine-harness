import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type BidiBaseDirection,
  type BidiRawFragment,
  buildVisualCaretStops,
  layoutLineVisualFragments,
  queryBidiCaretX,
  stepVisualCaret,
} from "../../src/l8-layout/bidi.ts";

const BIDI_CHAR_POOL = [
  "a",
  "b",
  "c",
  "Z",
  "0",
  "5",
  "9",
  " ",
  "-",
  ",",
  ".",
  "א",
  "ב",
  "ש",
  "ם",
  "س",
  "ع",
  "ر",
  "ي",
  "١",
  "٢",
  "😀",
  "\u{10900}",
];

const bidiTextArb = fc
  .array(fc.constantFrom(...BIDI_CHAR_POOL), { minLength: 1, maxLength: 24 })
  .map((chars) => chars.join(""));

function validCodePointBoundaries(text: string, posFrom: number): number[] {
  const out = [posFrom];
  let i = 0;
  while (i < text.length) {
    const cp = text.codePointAt(i)!;
    i += cp > 0xffff ? 2 : 1;
    out.push(posFrom + i);
  }
  return out;
}

const baseDirArb: fc.Arbitrary<"ltr" | "rtl"> = fc.constantFrom("ltr", "rtl");

function measureApprox(text: string): number {
  let w = 0;
  for (let i = 0; i < text.length; i += 1) {
    const cp = text.codePointAt(i)!;
    if (cp > 0xffff) i += 1;
    w += cp > 0x2e7f ? 15 : 8.5;
  }
  return Math.ceil(w);
}

describe("UAX #9 BiDi property-based invariants (fast-check)", () => {
  it("visual fragment boxes are non-overlapping and exactly partition logical character coverage", async () => {
    await fc.assert(
      fc.property(bidiTextArb, baseDirArb, (text, baseDir: BidiBaseDirection) => {
        const lineStartX = 24;
        const lineWidth = 600;
        const posFrom = 5;
        const raw: BidiRawFragment[] = [
          {
            kind: "text",
            text,
            marks: [],
            posFrom,
            posTo: posFrom + text.length,
            width: measureApprox(text),
            isDynamicField: false,
          },
        ];

        const visual = layoutLineVisualFragments(raw, lineStartX, lineWidth, baseDir);
        expect(visual.length).toBeGreaterThanOrEqual(1);

        // Non-overlapping in visual left-to-right order
        for (let i = 1; i < visual.length; i += 1) {
          const prev = visual[i - 1]!;
          const cur = visual[i]!;
          expect(prev.x + prev.width).toBeLessThanOrEqual(cur.x + 1e-6);
        }

        // Exact logical partition of [posFrom, posFrom + text.length)
        const byLogical = [...visual].sort((a, b) => a.posFrom - b.posFrom);
        expect(byLogical[0]!.posFrom).toBe(posFrom);
        expect(byLogical[byLogical.length - 1]!.posTo).toBe(posFrom + text.length);
        for (let i = 1; i < byLogical.length; i += 1) {
          expect(byLogical[i]!.posFrom).toBe(byLogical[i - 1]!.posTo);
        }
        const totalCovered = byLogical.reduce((acc, f) => acc + f.text.length, 0);
        expect(totalCovered).toBe(text.length);
      }),
      { numRuns: 150 },
    );
  });

  it("queryBidiCaretX is strictly monotonic inside every single-direction text fragment", async () => {
    await fc.assert(
      fc.property(bidiTextArb, baseDirArb, (text, baseDir) => {
        const posFrom = 1;
        const raw: BidiRawFragment[] = [
          {
            kind: "text",
            text,
            marks: [],
            posFrom,
            posTo: posFrom + text.length,
            width: measureApprox(text),
            isDynamicField: false,
          },
        ];

        const visual = layoutLineVisualFragments(raw, 0, 600, baseDir);
        for (const frag of visual) {
          if (frag.kind !== "text" || frag.posTo - frag.posFrom < 2) continue;

          const singleFrag = [frag];
          const xs: number[] = [];
          const boundaries = validCodePointBoundaries(frag.text, frag.posFrom);
          for (const pos of boundaries) {
            const affinity = pos === frag.posTo ? "backward" : "forward";
            xs.push(queryBidiCaretX(singleFrag, frag.posFrom, 0, 600, baseDir, pos, affinity));
          }

          for (let i = 1; i < xs.length; i += 1) {
            if (frag.direction === "ltr") {
              expect(xs[i]!).toBeGreaterThan(xs[i - 1]!);
            } else {
              expect(xs[i]!).toBeLessThan(xs[i - 1]!);
            }
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  it("stepVisualCaret('right') visits every logical boundary without cycles and 'left' is its exact inverse", async () => {
    await fc.assert(
      fc.property(bidiTextArb, baseDirArb, (text, baseDir) => {
        const posFrom = 0;
        const raw: BidiRawFragment[] = [
          {
            kind: "text",
            text,
            marks: [],
            posFrom,
            posTo: text.length,
            width: measureApprox(text),
            isDynamicField: false,
          },
        ];

        const visual = layoutLineVisualFragments(raw, 0, 600, baseDir);
        const stops = buildVisualCaretStops(visual, posFrom);
        expect(stops.length).toBeGreaterThanOrEqual(2);

        const maxSteps = stops.length + 4;
        const visitedRight = [stops[0]!];
        const seenKeys = new Set<string>([`${stops[0]!.pos}:${stops[0]!.affinity}`]);

        for (let step = 0; step < maxSteps; step += 1) {
          const cur = visitedRight[visitedRight.length - 1]!;
          const next = stepVisualCaret(visual, posFrom, cur.pos, cur.affinity, "right");
          if (next.pos === cur.pos && next.affinity === cur.affinity) {
            break;
          }
          const key = `${next.pos}:${next.affinity}`;
          expect(seenKeys.has(key)).toBe(false);
          seenKeys.add(key);
          visitedRight.push(next);
        }

        // Every stop visited without cycle
        expect(visitedRight).toEqual(stops);

        // Every valid code-point caret boundary visited at least once
        const visitedPositions = new Set(visitedRight.map((s) => s.pos));
        for (const p of validCodePointBoundaries(text, posFrom)) {
          expect(visitedPositions.has(p)).toBe(true);
        }

        // Stepping left from rightmost stop is the exact inverse
        const visitedLeft = [visitedRight[visitedRight.length - 1]!];
        for (let step = 0; step < maxSteps; step += 1) {
          const cur = visitedLeft[visitedLeft.length - 1]!;
          const prev = stepVisualCaret(visual, posFrom, cur.pos, cur.affinity, "left");
          if (prev.pos === cur.pos && prev.affinity === cur.affinity) {
            break;
          }
          visitedLeft.push(prev);
        }

        expect([...visitedLeft].reverse()).toEqual(visitedRight);
      }),
      { numRuns: 150 },
    );
  });
});
