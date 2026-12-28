import { describe, expect, it } from "vitest";
import {
  buildWpAnchorXml as barrelBuildWpAnchorXml,
  normalizeInboundFloatingOrWatermark as barrelNormalizeInbound,
  reconcileInboundDependencies as barrelReconcileDeps,
} from "../../src/adapters/ooxml-dialect/index.ts";
import {
  buildWpAnchorXml,
  EMU_PER_POINT,
  MAX_EXTENT_EMU,
  normalizeInboundFloatingOrWatermark,
  type RelativeFromH,
  type RelativeFromV,
  validateWpAnchorInput,
  type WrapMode,
  withSectionWatermarkMetadata,
} from "../../src/adapters/ooxml-dialect/ooxml-vml-anticorruption.ts";
import {
  contentSize,
  createDocument,
  createParagraph,
  createText,
} from "../../src/l0-model/index.ts";

describe("OOXML/VML Anti-Corruption & Sole wp:anchor Constructor (Domain 07 & 08)", () => {
  describe("Legacy VML watermark & unit normalization", () => {
    it("normalizes VML text watermark with rotation:315 and pt units accurately to EMU + pt", () => {
      const vml =
        `<v:shape id="PowerPlusWaterMarkObject1" ` +
        `style="position:absolute;width:312pt;height:96pt;rotation:315;z-index:-251654144;` +
        `mso-position-horizontal:center;mso-position-horizontal-relative:margin;` +
        `mso-position-vertical:center;mso-position-vertical-relative:margin">` +
        `<v:textpath string="CONFIDENTIAL"/>` +
        `</v:shape>`;

      const res = normalizeInboundFloatingOrWatermark(vml, { context: "header" });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.kind).toBe("watermark");
      if (res.value.kind !== "watermark") return;

      expect(res.value.mode).toBe("text");
      expect(res.value.sourceMorphology).toBe("vml");
      expect(res.value.text).toBe("CONFIDENTIAL");
      expect(res.value.widthEmu).toBe(312 * EMU_PER_POINT);
      expect(res.value.heightEmu).toBe(96 * EMU_PER_POINT);
      expect(res.value.widthPt).toBe(312);
      expect(res.value.heightPt).toBe(96);
      expect(res.value.rotationDeg).toBe(315);
      expect(res.value.relativeFromH).toBe("margin");
      expect(res.value.relativeFromV).toBe("margin");
      expect(res.value.horizontalAlign).toBe("center");
      expect(res.value.verticalAlign).toBe("center");
      expect(res.value.behindDoc).toBe(true);
      expect(Object.isFrozen(res.value)).toBe(true);
    });

    it("converts in, mm, px, dxa, and emu unit variants accurately to EMU and layout points", () => {
      const cases = [
        { w: "2in", h: "50mm", expW: 2 * 914400, expH: 50 * 36000 },
        { w: "96px", h: "1440dxa", expW: 96 * 9525, expH: 1440 * 635 },
        { w: "127000emu", h: "254000emu", expW: 127000, expH: 254000 },
      ];

      for (const c of cases) {
        const vml = `<v:shape id="PowerPlusWaterMarkObject" style="position:absolute;width:${c.w};height:${c.h}"><v:textpath string="DRAFT"/></v:shape>`;
        const res = normalizeInboundFloatingOrWatermark(vml);
        expect(res.ok).toBe(true);
        if (!res.ok || res.value.kind !== "watermark") continue;
        expect(res.value.widthEmu).toBe(c.expW);
        expect(res.value.heightEmu).toBe(c.expH);
        expect(res.value.widthPt).toBeCloseTo(c.expW / EMU_PER_POINT, 6);
        expect(res.value.heightPt).toBeCloseTo(c.expH / EMU_PER_POINT, 6);
      }
    });

    it("normalizes VML picture watermark and distinguishes body floating VML graphics", () => {
      const picWmVml =
        `<v:shape id="WordPictureWatermark42" ` +
        `style="position:absolute;width:4in;height:3in;z-index:-251658240">` +
        `<v:imagedata r:id="rId7" o:washout="t"/>` +
        `</v:shape>`;

      const wmRes = normalizeInboundFloatingOrWatermark(picWmVml, { context: "header" });
      expect(wmRes.ok).toBe(true);
      if (wmRes.ok && wmRes.value.kind === "watermark") {
        expect(wmRes.value.mode).toBe("picture");
        expect(wmRes.value.imageRelId).toBe("rId7");
        expect(wmRes.value.widthEmu).toBe(4 * 914400);
        expect(wmRes.value.heightEmu).toBe(3 * 914400);
      }

      const bodyVml =
        `<v:shape id="Picture1" style="position:absolute;margin-left:18pt;margin-top:12pt;width:120pt;height:80pt">` +
        `<v:imagedata r:id="rId9"/>` +
        `</v:shape>`;
      const floatRes = normalizeInboundFloatingOrWatermark(bodyVml, { context: "body" });
      expect(floatRes.ok).toBe(true);
      if (floatRes.ok) {
        expect(floatRes.value.kind).toBe("floating_anchor");
        if (floatRes.value.kind === "floating_anchor") {
          expect(floatRes.value.sourceMorphology).toBe("vml");
          expect(floatRes.value.extentCx).toBe(120 * EMU_PER_POINT);
          expect(floatRes.value.extentCy).toBe(80 * EMU_PER_POINT);
          expect(floatRes.value.posOffsetH).toBe(18 * EMU_PER_POINT);
          expect(floatRes.value.posOffsetV).toBe(12 * EMU_PER_POINT);
          expect(floatRes.value.imageRelId).toBe("rId9");
        }
      }
    });
  });

  describe("Sole wp:anchor constructor & DrawingML round-trip equivalence", () => {
    it("round-trips canonical wp:anchor XML back to identical EMU geometry and metadata", () => {
      const built = buildWpAnchorXml({
        extentCx: 914400,
        extentCy: 457200,
        relativeFromH: "column",
        relativeFromV: "paragraph",
        posOffsetH: 127000,
        posOffsetV: -63500,
        wrapMode: "wrapSquare",
        distT: 12700,
        distB: 12700,
        distL: 114300,
        distR: 114300,
        behindDoc: false,
        relativeHeight: 251659264,
        docPrId: 7,
        docPrName: "Diagram 1",
        docPrDescr: "Architecture overview",
        rotationDeg: 45,
        imageRelId: "rId12",
      });

      expect(built.ok).toBe(true);
      if (!built.ok) return;

      const parsed = normalizeInboundFloatingOrWatermark(built.xml);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok || parsed.value.kind !== "floating_anchor") return;

      expect(parsed.value.sourceMorphology).toBe("drawingml");
      expect(parsed.value.extentCx).toBe(914400);
      expect(parsed.value.extentCy).toBe(457200);
      expect(parsed.value.widthPt).toBe(72);
      expect(parsed.value.heightPt).toBe(36);
      expect(parsed.value.relativeFromH).toBe("column");
      expect(parsed.value.relativeFromV).toBe("paragraph");
      expect(parsed.value.posOffsetH).toBe(127000);
      expect(parsed.value.posOffsetV).toBe(-63500);
      expect(parsed.value.wrapMode).toBe("wrapSquare");
      expect(parsed.value.distT).toBe(12700);
      expect(parsed.value.distB).toBe(12700);
      expect(parsed.value.distL).toBe(114300);
      expect(parsed.value.distR).toBe(114300);
      expect(parsed.value.behindDoc).toBe(false);
      expect(parsed.value.rotationDeg).toBe(45);
      expect(parsed.value.docPrId).toBe(7);
      expect(parsed.value.docPrName).toBe("Diagram 1");
      expect(parsed.value.docPrDescr).toBe("Architecture overview");
      expect(parsed.value.imageRelId).toBe("rId12");
    });

    it("normalizes DrawingML header behindDoc anchor to NormalizedWatermarkSpec", () => {
      const built = buildWpAnchorXml({
        extentCx: 312 * EMU_PER_POINT,
        extentCy: 96 * EMU_PER_POINT,
        relativeFromH: "margin",
        relativeFromV: "margin",
        posOffsetH: 0,
        posOffsetV: 0,
        wrapMode: "wrapNone",
        behindDoc: true,
        rotationDeg: 315,
        watermarkText: "INTERNAL ONLY",
      });
      expect(built.ok).toBe(true);
      if (!built.ok) return;

      const parsed = normalizeInboundFloatingOrWatermark(built.xml, { context: "header" });
      expect(parsed.ok).toBe(true);
      if (!parsed.ok || parsed.value.kind !== "watermark") return;

      expect(parsed.value.sourceMorphology).toBe("drawingml");
      expect(parsed.value.mode).toBe("text");
      expect(parsed.value.text).toBe("INTERNAL ONLY");
      expect(parsed.value.widthPt).toBe(312);
      expect(parsed.value.heightPt).toBe(96);
      expect(parsed.value.rotationDeg).toBe(315);
    });

    it("deterministically escapes XML injection payloads in attributes and text", () => {
      const hostile = 'Evil" name="injected" /><wp:extent cx="1" cy="1"/><a:t>&\'<script>';
      const built = buildWpAnchorXml({
        extentCx: 914400,
        extentCy: 914400,
        relativeFromH: "page",
        relativeFromV: "page",
        posOffsetH: 0,
        posOffsetV: 0,
        wrapMode: "wrapNone",
        docPrName: hostile,
        docPrDescr: hostile,
        watermarkText: hostile,
      });

      expect(built.ok).toBe(true);
      if (!built.ok) return;

      // Raw injection markers must not appear unescaped
      expect(built.xml).not.toContain("<script>");
      expect(built.xml).toContain("&lt;script&gt;");
      expect(built.xml).toContain("&quot;");
      expect(built.xml).toContain("&apos;");
      expect(built.xml).toContain("&amp;");

      const parsed = normalizeInboundFloatingOrWatermark(built.xml);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok || parsed.value.kind !== "floating_anchor") return;
      expect(parsed.value.docPrName).toBe(hostile);
      expect(parsed.value.docPrDescr).toBe(hostile);
      expect(parsed.value.watermarkText).toBe(hostile);
    });
  });

  describe("Fail-Closed rejection of corrupt geometry and unsupported enums", () => {
    it("rejects corrupt VML widths/heights (0pt, -20pt, auto, NaN, missing, huge) with VML_CORRUPT_GEOMETRY", () => {
      const corruptStyles = [
        "position:absolute;width:0pt;height:96pt",
        "position:absolute;width:-20pt;height:96pt",
        "position:absolute;width:auto;height:96pt",
        "position:absolute;width:NaNpt;height:96pt",
        "position:absolute;width:100pt;height:0in",
        "position:absolute;width:100pt",
        "position:absolute;width:50%;height:50%",
        "position:absolute;width:99999in;height:1in",
        "position:absolute;width:100pt;height:50pt;rotation:bogus",
      ];

      for (const style of corruptStyles) {
        const vml = `<v:shape id="wm" style="${style}"><v:textpath string="DRAFT"/></v:shape>`;
        const res = normalizeInboundFloatingOrWatermark(vml);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.errorCode).toBe("VML_CORRUPT_GEOMETRY");
        }
      }
    });

    it("rejects empty watermark payloads with WATERMARK_PAYLOAD_EMPTY", () => {
      const emptyTextVml = `<v:shape id="wm" style="width:100pt;height:40pt"><v:textpath string="   "/></v:shape>`;
      const r1 = normalizeInboundFloatingOrWatermark(emptyTextVml);
      expect(r1.ok).toBe(false);
      if (!r1.ok) expect(r1.errorCode).toBe("WATERMARK_PAYLOAD_EMPTY");

      const emptyImgVml = `<v:shape id="WordPictureWatermark" style="width:100pt;height:40pt"><v:imagedata r:id=""/></v:shape>`;
      const r2 = normalizeInboundFloatingOrWatermark(emptyImgVml);
      expect(r2.ok).toBe(false);
      if (!r2.ok) expect(r2.errorCode).toBe("WATERMARK_PAYLOAD_EMPTY");
    });

    it("rejects NaN, Infinity, non-positive extents, negative dist, and unsupported enums Fail-Closed", () => {
      const base = {
        extentCx: 914400,
        extentCy: 914400,
        relativeFromH: "column" as RelativeFromH,
        relativeFromV: "paragraph" as RelativeFromV,
        posOffsetH: 0,
        posOffsetV: 0,
        wrapMode: "wrapSquare" as WrapMode,
      };

      const invalidGeometries = [
        { ...base, extentCx: 0 },
        { ...base, extentCy: -1 },
        { ...base, extentCx: Number.NaN },
        { ...base, extentCy: Number.POSITIVE_INFINITY },
        { ...base, posOffsetH: Number.NEGATIVE_INFINITY },
        { ...base, distT: -1 },
        { ...base, distB: -10 },
        { ...base, distL: Number.NaN },
        { ...base, distR: -5 },
        { ...base, extentCx: MAX_EXTENT_EMU + 1 },
      ];

      for (const bad of invalidGeometries) {
        const res = buildWpAnchorXml(bad);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.errorCode).toBe("ANCHOR_GEOMETRY_INVALID");
        }
      }

      const badRelH = validateWpAnchorInput({
        ...base,
        relativeFromH: "insideMargin" as RelativeFromH,
      });
      expect(badRelH.ok).toBe(false);
      if (!badRelH.ok) expect(badRelH.errorCode).toBe("ANCHOR_ENUM_UNSUPPORTED");

      const badRelV = validateWpAnchorInput({
        ...base,
        relativeFromV: "topMargin" as RelativeFromV,
      });
      expect(badRelV.ok).toBe(false);
      if (!badRelV.ok) expect(badRelV.errorCode).toBe("ANCHOR_ENUM_UNSUPPORTED");

      const badWrap = validateWpAnchorInput({
        ...base,
        wrapMode: "wrapThrough" as WrapMode,
      });
      expect(badWrap.ok).toBe(false);
      if (!badWrap.ok) expect(badWrap.errorCode).toBe("ANCHOR_ENUM_UNSUPPORTED");
    });
  });

  describe("Zero body-token pollution for section watermark metadata", () => {
    it("attaches, replaces, and clears section watermark without mutating DocumentNode token size or block === identity", () => {
      const p1 = createParagraph([createText("First paragraph body text.")]);
      const p2 = createParagraph([createText("Second paragraph body text.")]);
      const doc = createDocument([p1, p2]);
      const initialTokenSize = contentSize(doc);

      const wm1 = normalizeInboundFloatingOrWatermark(
        `<v:shape id="PowerPlusWaterMarkObject1" style="width:312pt;height:96pt;rotation:315"><v:textpath string="DRAFT"/></v:shape>`,
      );
      expect(wm1.ok).toBe(true);
      if (!wm1.ok || wm1.value.kind !== "watermark") return;

      const env1 = withSectionWatermarkMetadata(doc, wm1.value, "section-0");
      expect(env1.doc).toBe(doc);
      expect(contentSize(env1.doc)).toBe(initialTokenSize);
      expect(env1.doc.children[0]).toBe(p1);
      expect(env1.doc.children[1]).toBe(p2);
      expect(env1.sectionWatermarks["section-0"]?.text).toBe("DRAFT");

      const wm2 = normalizeInboundFloatingOrWatermark(
        `<v:shape id="WordPictureWatermark1" style="width:2in;height:2in"><v:imagedata r:id="rId5" o:washout="t"/></v:shape>`,
      );
      expect(wm2.ok).toBe(true);
      if (!wm2.ok || wm2.value.kind !== "watermark") return;

      const env2 = withSectionWatermarkMetadata(env1, wm2.value, "section-0");
      expect(env2.doc).toBe(doc);
      expect(contentSize(env2.doc)).toBe(initialTokenSize);
      expect(env2.doc.children[0]).toBe(p1);
      expect(env2.sectionWatermarks["section-0"]?.mode).toBe("picture");
      // Previous envelope remains immutable
      expect(env1.sectionWatermarks["section-0"]?.mode).toBe("text");

      const env3 = withSectionWatermarkMetadata(env2, null, "section-0");
      expect(env3.doc).toBe(doc);
      expect(contentSize(env3.doc)).toBe(initialTokenSize);
      expect(env3.sectionWatermarks["section-0"]).toBeUndefined();
    });
  });

  describe("Round 2 Review Regressions (P1/P2 Fail-Closed & XML edge cases)", () => {
    it("parses VML fixed-point fd rotation units (20643840fd -> 315 deg, 315fd -> 315/65536 deg)", () => {
      const vmlFull =
        `<v:shape id="PowerPlusWaterMarkObject1" style="width:312pt;height:96pt;rotation:20643840fd">` +
        `<v:textpath string="CONFIDENTIAL"/></v:shape>`;
      const r1 = normalizeInboundFloatingOrWatermark(vmlFull, { context: "header" });
      expect(r1.ok).toBe(true);
      if (r1.ok && r1.value.kind === "watermark") {
        expect(r1.value.rotationDeg).toBe(315);
      }

      const vmlSmall =
        `<v:shape id="PowerPlusWaterMarkObject2" style="width:312pt;height:96pt;rotation:315fd">` +
        `<v:textpath string="DRAFT"/></v:shape>`;
      const r2 = normalizeInboundFloatingOrWatermark(vmlSmall, { context: "header" });
      expect(r2.ok).toBe(true);
      if (r2.ok && r2.value.kind === "watermark") {
        expect(r2.value.rotationDeg).toBeCloseTo(315 / 65536, 10);
      }
    });

    it("never throws RangeError on out-of-range or surrogate numeric XML entities and rejects Fail-Closed", () => {
      const hostileEntities = [
        `<v:shape id="wm" style="width:100pt;height:40pt"><v:textpath string="&#x110000;"/></v:shape>`,
        `<v:shape id="wm" style="width:100pt;height:40pt"><v:textpath string="&#99999999;"/></v:shape>`,
        `<v:shape id="wm" style="width:100pt;height:40pt"><v:textpath string="&#xD800;"/></v:shape>`,
        `<v:shape id="wm" style="width:100pt;height:40pt"><v:textpath string="&#X110000;"/></v:shape>`,
      ];

      for (const xml of hostileEntities) {
        expect(() => normalizeInboundFloatingOrWatermark(xml)).not.toThrow();
        const res = normalizeInboundFloatingOrWatermark(xml);
        expect(res.ok).toBe(false);
      }

      // Uppercase hex entity &#X41; decodes cleanly to 'A'
      const upperHexVml = `<v:shape id="wm" style="width:100pt;height:40pt"><v:textpath string="&#X41;&#x42;"/></v:shape>`;
      const valid = normalizeInboundFloatingOrWatermark(upperHexVml);
      expect(valid.ok).toBe(true);
      if (valid.ok && valid.value.kind === "watermark") {
        expect(valid.value.text).toBe("AB");
      }
    });

    it("rejects negative fractional distT/B/L/R in [-0.5, 0) Fail-Closed and never emits -0", () => {
      const base = {
        extentCx: 914400,
        extentCy: 914400,
        relativeFromH: "column" as RelativeFromH,
        relativeFromV: "paragraph" as RelativeFromV,
        posOffsetH: -0,
        posOffsetV: -0,
        wrapMode: "wrapSquare" as WrapMode,
      };

      const negFrac = buildWpAnchorXml({ ...base, distT: -0.4 });
      expect(negFrac.ok).toBe(false);
      if (!negFrac.ok) {
        expect(negFrac.errorCode).toBe("ANCHOR_GEOMETRY_INVALID");
      }

      const zeroBuild = buildWpAnchorXml({ ...base, distT: -0, distB: 0 });
      expect(zeroBuild.ok).toBe(true);
      if (zeroBuild.ok) {
        expect(Object.is(zeroBuild.input.distT, -0)).toBe(false);
        expect(Object.is(zeroBuild.input.posOffsetH, -0)).toBe(false);
        expect(Object.is(zeroBuild.input.posOffsetV, -0)).toBe(false);
      }
    });

    it("parses quoted '>' inside XML attributes, <a:t xml:space='preserve'>, and uppercase CSS enums", () => {
      const vmlWithGt =
        `<v:shape id="PowerPlusWaterMarkObject1" ` +
        `style="width:200pt;height:60pt;mso-position-horizontal-relative:MARGIN;mso-position-vertical-relative:Page">` +
        `<v:textpath string="A > B"/>` +
        `</v:shape>`;
      const vmlRes = normalizeInboundFloatingOrWatermark(vmlWithGt, { context: "header" });
      expect(vmlRes.ok).toBe(true);
      if (vmlRes.ok && vmlRes.value.kind === "watermark") {
        expect(vmlRes.value.text).toBe("A > B");
        expect(vmlRes.value.relativeFromH).toBe("margin");
        expect(vmlRes.value.relativeFromV).toBe("page");
      }

      const dmlWithXmlSpace =
        `<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="1">` +
        `<wp:positionH relativeFrom="margin"><wp:posOffset>0</wp:posOffset></wp:positionH>` +
        `<wp:positionV relativeFrom="margin"><wp:posOffset>0</wp:posOffset></wp:positionV>` +
        `<wp:extent cx="914400" cy="457200"/>` +
        `<wp:wrapNone/>` +
        `<wp:docPr id="1" name="A > B"/>` +
        `<a:graphic><a:graphicData><a:t xml:space="preserve">CONFIDENTIAL</a:t></a:graphicData></a:graphic>` +
        `</wp:anchor>`;
      const dmlRes = normalizeInboundFloatingOrWatermark(dmlWithXmlSpace, { context: "header" });
      expect(dmlRes.ok).toBe(true);
      if (dmlRes.ok && dmlRes.value.kind === "watermark") {
        expect(dmlRes.value.text).toBe("CONFIDENTIAL");
      }
    });

    it("re-exports anti-corruption and dependency reconciliation APIs cleanly from src/l1-input/index.ts", () => {
      expect(barrelBuildWpAnchorXml).toBe(buildWpAnchorXml);
      expect(barrelNormalizeInbound).toBe(normalizeInboundFloatingOrWatermark);
      expect(typeof barrelReconcileDeps).toBe("function");
    });
  });
});
