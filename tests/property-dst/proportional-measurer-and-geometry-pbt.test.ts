import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  contentSize,
  createDocument,
  createParagraph,
  createText,
  DEFAULT_SECTION_PROPS,
} from "../../src/l0-model/index.ts";
import { commitSelectionWrite } from "../../src/l2-selection/index.ts";
import { executeCommand } from "../../src/l3-commands/index.ts";
import type { EngineStateSnapshot } from "../../src/l4-arbitration/index.ts";
import {
  hitTestPagePoint,
  type LayoutSnapshot,
  layoutDocument,
  queryCaretGeometry,
  querySelectionRects,
  type ResolvedFontStyle,
  resolveEffectivePageTokenDelta,
  stepVerticalCaret,
  type TextMeasurer,
} from "../../src/l8-layout/index.ts";
import { computePageViewPlacements, paintFormOfSelectionRects } from "../../src/l9-view/index.ts";

function createDeterministicKerningMeasurer(id: string, narrowScale: number): TextMeasurer {
  const measurePrefixes = (text: string, style: ResolvedFontStyle): readonly number[] => {
    const scale = (style.fontSizePx / 14) * narrowScale * (style.fontWeight >= 700 ? 1.08 : 1);
    const out = new Array<number>(text.length + 1);
    out[0] = 0;
    let acc = 0;
    let prevCp = -1;
    let i = 0;
    while (i < text.length) {
      const cp = text.codePointAt(i)!;
      const step = cp > 0xffff ? 2 : 1;
      const prevAcc = acc;
      let w = cp > 0xffff ? 17 : cp > 0x2e7f ? 15 : cp === 0x69 ? 4.5 : 8.5;
      if (prevCp === 0x41 && cp === 0x56) {
        w -= 3.5;
      }
      acc += Math.max(2, w * scale);
      if (step === 2) {
        out[i + 1] = prevAcc;
        out[i + 2] = acc;
      } else {
        out[i + 1] = acc;
      }
      prevCp = cp;
      i += step;
    }
    return out;
  };
  return {
    measurerId: id,
    measureWidth(text, style) {
      const p = measurePrefixes(text, style);
      return Math.ceil(p[text.length] ?? 0);
    },
    measurePrefixes,
  };
}

function normalizeSnapshotGeometry(layout: LayoutSnapshot) {
  return layout.pages.map((p, idx) => {
    const delta = resolveEffectivePageTokenDelta(layout, idx);
    return {
      pageIndex: p.pageIndex,
      displayPageNumber: p.displayPageNumber,
      lines: p.lines.map((l) => ({
        x: Math.round(l.x * 100) / 100,
        y: Math.round(l.y * 100) / 100,
        height: l.height,
        posFrom: l.posFrom + delta,
        posTo: l.posTo + delta,
        outlineLevel: l.outlineLevel,
        align: l.align,
        fragments: l.fragments.map((f) => ({
          text: f.text,
          x: Math.round(f.x * 100) / 100,
          width: f.width,
          posFrom: f.posFrom + delta,
          posTo: f.posTo + delta,
        })),
      })),
    };
  });
}

describe("Proportional TextMeasurer & Geometry Invariants (PBT)", () => {
  it("incremental layout matches cold layout 100% under a kerning proportional TextMeasurer across L3 edits", async () => {
    const measurer = createDeterministicKerningMeasurer("pbt-kern-1", 1.05);

    await fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.record({
              op: fc.constant("insert" as const),
              text: fc.constantFrom("AV", "hi ", "中文", "𝐀𝐁"),
            }),
            fc.record({
              op: fc.constant("align" as const),
              align: fc.constantFrom("left" as const, "center" as const, "right" as const),
            }),
            fc.record({
              op: fc.constant("heading" as const),
              level: fc.constantFrom(0 as const, 1 as const, 2 as const),
            }),
            fc.record({ op: fc.constant("enter" as const) }),
          ),
          { minLength: 3, maxLength: 10 },
        ),
        (ops) => {
          const doc = createDocument(
            [
              createParagraph([createText("AV Initial paragraph one")]),
              createParagraph([createText("Second paragraph with 中文 text")]),
              createParagraph([createText("Third paragraph tail")]),
            ],
            {
              sectionProps: {
                ...DEFAULT_SECTION_PROPS,
                pageHeight: 220,
                marginTop: 40,
                marginBottom: 40,
              },
            },
          );
          let state: EngineStateSnapshot = {
            revision: 0,
            doc,
            annotations: [],
            selection: commitSelectionWrite(
              doc,
              { kind: "text", anchor: 3, head: 3 },
              "local_command",
            ),
          };
          let prevLayout = layoutDocument(state.doc, null, null, measurer);

          for (const action of ops) {
            const outcome =
              action.op === "insert"
                ? executeCommand(state, "insert_text", { text: action.text })
                : action.op === "align"
                  ? executeCommand(state, "set_paragraph_align", { align: action.align })
                  : action.op === "heading"
                    ? executeCommand(state, "set_heading_level", { level: action.level })
                    : executeCommand(state, "enter_key");
            if (outcome.status === "executed") {
              state = outcome.nextState;
              const inc = layoutDocument(
                state.doc,
                prevLayout,
                outcome.transaction.mapping,
                measurer,
              );
              const cold = layoutDocument(state.doc, null, null, measurer);
              expect(normalizeSnapshotGeometry(inc)).toEqual(normalizeSnapshotGeometry(cold));
              prevLayout = inc;
            }
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  it("hitTestPagePoint never lands on mid-surrogate UTF-16 offsets and selection/vertical-caret invariants hold", async () => {
    const measurer = createDeterministicKerningMeasurer("pbt-kern-2", 1.0);
    const samplePieces = fc.array(fc.constantFrom("AV", "i", "W", "中", "𝐀", "𝐁", " ", "שלום"), {
      minLength: 1,
      maxLength: 10,
    });

    await fc.assert(
      fc.property(
        fc.array(samplePieces, { minLength: 2, maxLength: 5 }),
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: 0, max: 500 }),
        (paraPieces, rawFrom, rawTo) => {
          const paras = paraPieces.map((arr) => createParagraph([createText(arr.join(""))]));
          const doc = createDocument(paras);
          const layout = layoutDocument(doc, null, null, measurer);
          const maxPos = contentSize(doc);

          // 1. Hit-testing across every page line never lands mid-surrogate
          for (const page of layout.pages) {
            for (const line of page.lines) {
              for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
                const x = line.x + line.width * frac;
                const hit = hitTestPagePoint(
                  layout,
                  page.pageIndex,
                  x,
                  line.y + line.height / 2,
                  measurer,
                );
                expect(hit.pos).toBeGreaterThanOrEqual(0);
                expect(hit.pos).toBeLessThanOrEqual(maxPos);
                // Verify not mid-surrogate in any text fragment
                const delta = resolveEffectivePageTokenDelta(layout, page.pageIndex);
                for (const frag of line.fragments) {
                  if (frag.kind !== "text") continue;
                  const rel = hit.pos - (frag.posFrom + delta);
                  if (rel > 0 && rel < frag.text.length) {
                    const c = frag.text.charCodeAt(rel);
                    const prev = frag.text.charCodeAt(rel - 1);
                    expect(c >= 0xdc00 && c <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff).toBe(
                      false,
                    );
                  }
                }
              }
            }
          }

          // 2. Selection rects symmetry & L9 vertical clipping bounds
          const a = rawFrom % (maxPos + 1);
          const b = rawTo % (maxPos + 1);
          const rAB = querySelectionRects(layout, a, b, measurer);
          const rBA = querySelectionRects(layout, b, a, measurer);
          expect(rAB).toEqual(rBA);
          if (a === b) {
            expect(rAB.length).toBe(0);
          }
          const stack = computePageViewPlacements(layout, {
            hidePageWhitespace: true,
            pageGap: 16,
          });
          const screenRects = paintFormOfSelectionRects(layout, stack, a, b, 24, measurer);
          for (const sr of screenRects) {
            const pl = stack.placements[sr.pageIndex]!;
            expect(sr.screenY).toBeGreaterThanOrEqual(pl.displayOffsetY - 0.01);
            expect(sr.screenY + sr.height).toBeLessThanOrEqual(
              pl.displayOffsetY + pl.canonicalVisibleBounds.visibleHeight + 0.01,
            );
          }

          // 3. stepVerticalCaret preserves sticky retainedGoalX and stays within [0..maxPos]
          let pos = Math.min(1, maxPos);
          let goalX: number | null = queryCaretGeometry(layout, pos, "forward", measurer).x;
          const initialGoal = goalX;
          let affinity: "backward" | "forward" = "forward";
          for (const dir of ["down", "down", "up", "up"] as const) {
            const res = stepVerticalCaret(layout, pos, dir, goalX, affinity, measurer);
            expect(res.retainedGoalX).toBe(initialGoal);
            expect(res.pos).toBeGreaterThanOrEqual(0);
            expect(res.pos).toBeLessThanOrEqual(maxPos);
            pos = res.pos;
            goalX = res.retainedGoalX;
            affinity = res.affinity;
          }
        },
      ),
      { numRuns: 25 },
    );
  });
});
