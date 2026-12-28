import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import specJson from "../../spec/ooxml-vml-anticorruption.json" with { type: "json" };
import {
  buildWpAnchorXml,
  EMU_PER_POINT,
  MAX_DIST_EMU,
  MAX_EXTENT_EMU,
  MAX_OFFSET_EMU,
  normalizeInboundFloatingOrWatermark,
  type RelativeFromH,
  type RelativeFromV,
  type WrapMode,
} from "../../src/adapters/ooxml-dialect/ooxml-vml-anticorruption.ts";

const arbRelH = fc.constantFrom<RelativeFromH>(...(specJson.relativeFromH as RelativeFromH[]));
const arbRelV = fc.constantFrom<RelativeFromV>(...(specJson.relativeFromV as RelativeFromV[]));
const arbWrapMode = fc.constantFrom<WrapMode>(...(specJson.wrapMode as WrapMode[]));

const arbValidAnchorInput = fc.record({
  extentCx: fc.integer({ min: 1, max: MAX_EXTENT_EMU }),
  extentCy: fc.integer({ min: 1, max: MAX_EXTENT_EMU }),
  relativeFromH: arbRelH,
  relativeFromV: arbRelV,
  posOffsetH: fc.integer({ min: -MAX_OFFSET_EMU, max: MAX_OFFSET_EMU }),
  posOffsetV: fc.integer({ min: -MAX_OFFSET_EMU, max: MAX_OFFSET_EMU }),
  wrapMode: arbWrapMode,
  distT: fc.integer({ min: 0, max: MAX_DIST_EMU }),
  distB: fc.integer({ min: 0, max: MAX_DIST_EMU }),
  distL: fc.integer({ min: 0, max: MAX_DIST_EMU }),
  distR: fc.integer({ min: 0, max: MAX_DIST_EMU }),
  behindDoc: fc.boolean(),
  docPrId: fc.integer({ min: 0, max: 1_000_000 }),
  docPrName: fc.string({ minLength: 1, maxLength: 40 }),
});

describe("OOXML/VML Anti-Corruption Property-Based Tests (fast-check)", () => {
  it("Property 1: all valid WpAnchorInput round-trip through buildWpAnchorXml -> normalizeInboundFloatingOrWatermark identically", async () => {
    await fc.assert(
      fc.property(arbValidAnchorInput, (input) => {
        const built = buildWpAnchorXml(input);
        expect(built.ok).toBe(true);
        if (!built.ok) return;

        expect(built.xml.startsWith("<wp:anchor ")).toBe(true);
        expect(built.xml.endsWith("</wp:anchor>")).toBe(true);

        const parsed = normalizeInboundFloatingOrWatermark(built.xml);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok || parsed.value.kind !== "floating_anchor") return;

        expect(parsed.value.extentCx).toBe(input.extentCx);
        expect(parsed.value.extentCy).toBe(input.extentCy);
        expect(parsed.value.posOffsetH).toBe(input.posOffsetH);
        expect(parsed.value.posOffsetV).toBe(input.posOffsetV);
        expect(parsed.value.relativeFromH).toBe(input.relativeFromH);
        expect(parsed.value.relativeFromV).toBe(input.relativeFromV);
        expect(parsed.value.wrapMode).toBe(input.wrapMode);
        expect(parsed.value.distT).toBe(input.distT);
        expect(parsed.value.distB).toBe(input.distB);
        expect(parsed.value.distL).toBe(input.distL);
        expect(parsed.value.distR).toBe(input.distR);
        expect(parsed.value.behindDoc).toBe(input.behindDoc);
        expect(parsed.value.docPrId).toBe(input.docPrId);
        expect(parsed.value.docPrName).toBe(input.docPrName);
      }),
      { numRuns: 200 },
    );
  });

  it("Property 2: any non-positive or non-finite extentCx/extentCy is 100% rejected Fail-Closed", async () => {
    const arbInvalidExtent = fc.oneof(
      fc.integer({ min: -10_000_000, max: 0 }),
      fc.constant(Number.NaN),
      fc.constant(Number.POSITIVE_INFINITY),
      fc.constant(Number.NEGATIVE_INFINITY),
      fc.double({ min: -1e9, max: 0, noNaN: true }),
    );

    await fc.assert(
      fc.property(
        arbValidAnchorInput,
        arbInvalidExtent,
        fc.boolean(),
        (valid, badExtent, corruptCx) => {
          const input = corruptCx
            ? { ...valid, extentCx: badExtent }
            : { ...valid, extentCy: badExtent };
          const res = buildWpAnchorXml(input);
          expect(res.ok).toBe(false);
          if (!res.ok) {
            expect(res.errorCode).toBe("ANCHOR_GEOMETRY_INVALID");
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("Property 3: any negative distT/B/L/R (including fractional [-1, 0)) is 100% rejected Fail-Closed", async () => {
    const arbNegDist = fc.oneof(
      fc.integer({ min: -1_000_000, max: -1 }),
      fc.double({ min: -1, max: -1e-6, noNaN: true }),
    );
    await fc.assert(
      fc.property(
        arbValidAnchorInput,
        arbNegDist,
        fc.constantFrom<"distT" | "distB" | "distL" | "distR">("distT", "distB", "distL", "distR"),
        (valid, negDist, field) => {
          const res = buildWpAnchorXml({ ...valid, [field]: negDist });
          expect(res.ok).toBe(false);
          if (!res.ok) {
            expect(res.errorCode).toBe("ANCHOR_GEOMETRY_INVALID");
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("Property 4: valid VML unit dimensions convert accurately to EMU + pt, and non-positive VML dimensions are 100% rejected", async () => {
    const unitEntries = Object.entries(specJson.unitToEmu) as [
      keyof typeof specJson.unitToEmu,
      number,
    ][];
    const arbUnitEntry = fc.constantFrom(...unitEntries);

    await fc.assert(
      fc.property(
        arbUnitEntry,
        fc.integer({ min: 1, max: 200 }),
        fc.integer({ min: 1, max: 200 }),
        ([unit, factor], w, h) => {
          const vml = `<v:shape id="PowerPlusWaterMarkObject" style="width:${w}${unit};height:${h}${unit}"><v:textpath string="OK"/></v:shape>`;
          const res = normalizeInboundFloatingOrWatermark(vml);
          expect(res.ok).toBe(true);
          if (!res.ok || res.value.kind !== "watermark") return;

          expect(res.value.widthEmu).toBe(w * factor);
          expect(res.value.heightEmu).toBe(h * factor);
          expect(res.value.widthPt).toBeCloseTo((w * factor) / EMU_PER_POINT, 6);
          expect(res.value.heightPt).toBeCloseTo((h * factor) / EMU_PER_POINT, 6);
        },
      ),
      { numRuns: 150 },
    );

    await fc.assert(
      fc.property(arbUnitEntry, fc.integer({ min: -500, max: 0 }), ([unit], badW) => {
        const vml = `<v:shape id="PowerPlusWaterMarkObject" style="width:${badW}${unit};height:10pt"><v:textpath string="BAD"/></v:shape>`;
        const res = normalizeInboundFloatingOrWatermark(vml);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.errorCode).toBe("VML_CORRUPT_GEOMETRY");
        }
      }),
      { numRuns: 100 },
    );
  });
});
