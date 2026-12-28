import antiCorruptionSpecJson from "../../../spec/ooxml-vml-anticorruption.json" with {
  type: "json",
};
import type { DocumentNode } from "../../l0-model/index.ts";

export type RelativeFromH = "column" | "page" | "margin" | "character";
export type RelativeFromV = "paragraph" | "page" | "margin" | "line";
export type WrapMode = "wrapNone" | "wrapSquare" | "wrapTopAndBottom" | "wrapTight";
export type LengthUnit = keyof typeof antiCorruptionSpecJson.unitToEmu;
export type WatermarkMode = "text" | "picture";
export type AntiCorruptionErrorCode = keyof typeof antiCorruptionSpecJson.errorCodes;

const ALLOWED_RELATIVE_FROM_H: ReadonlySet<string> = new Set(antiCorruptionSpecJson.relativeFromH);
const ALLOWED_RELATIVE_FROM_V: ReadonlySet<string> = new Set(antiCorruptionSpecJson.relativeFromV);
const ALLOWED_WRAP_MODES: ReadonlySet<string> = new Set(antiCorruptionSpecJson.wrapMode);
const UNIT_TO_EMU: Readonly<Record<string, number>> = antiCorruptionSpecJson.unitToEmu;

export const EMU_PER_POINT = antiCorruptionSpecJson.unitToEmu.pt;
export const MAX_EXTENT_EMU = antiCorruptionSpecJson.bounds.maxExtentEmu;
export const MAX_OFFSET_EMU = antiCorruptionSpecJson.bounds.maxOffsetEmu;
export const MAX_DIST_EMU = antiCorruptionSpecJson.bounds.maxDistEmu;

const DEFAULT_RELATIVE_FROM_H = antiCorruptionSpecJson.defaults.relativeFromH as RelativeFromH;
const DEFAULT_RELATIVE_FROM_V = antiCorruptionSpecJson.defaults.relativeFromV as RelativeFromV;
const DEFAULT_WRAP_MODE = antiCorruptionSpecJson.defaults.wrapMode as WrapMode;
const DEFAULT_RELATIVE_HEIGHT = antiCorruptionSpecJson.defaults.relativeHeight;
const DEFAULT_DOC_PR_ID = antiCorruptionSpecJson.defaults.docPrId;
const DEFAULT_DOC_PR_NAME = antiCorruptionSpecJson.defaults.docPrName;

const ROTATION_UNITS_PER_DEGREE = antiCorruptionSpecJson.rotationUnits.drawingMlDivisor;
const VML_ROTATION_FD_DIVISOR = antiCorruptionSpecJson.rotationUnits.fdDivisor;

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

function isValidXmlCodePoint(cp: number): boolean {
  return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff);
}

function hasInvalidXmlNumericEntity(raw: string): boolean {
  const re = /&#(?:[xX]([0-9a-fA-F]+)|(\d+));/g;
  let match = re.exec(raw);
  while (match !== null) {
    const cp =
      match[1] !== undefined ? Number.parseInt(match[1], 16) : Number.parseInt(match[2] ?? "", 10);
    if (!isValidXmlCodePoint(cp)) return true;
    match = re.exec(raw);
  }
  return false;
}

export interface AntiCorruptionError {
  readonly ok: false;
  readonly errorCode: AntiCorruptionErrorCode;
  readonly diagnostic: string;
}

export type AntiCorruptionResult<T> =
  { readonly ok: true; readonly value: T } | AntiCorruptionError;

export interface WpAnchorInput {
  readonly extentCx: number;
  readonly extentCy: number;
  readonly relativeFromH: RelativeFromH;
  readonly relativeFromV: RelativeFromV;
  readonly posOffsetH: number;
  readonly posOffsetV: number;
  readonly wrapMode: WrapMode;
  readonly distT?: number;
  readonly distB?: number;
  readonly distL?: number;
  readonly distR?: number;
  readonly behindDoc?: boolean;
  readonly relativeHeight?: number;
  readonly docPrId?: number;
  readonly docPrName?: string;
  readonly docPrDescr?: string;
  readonly rotationDeg?: number;
  readonly watermarkText?: string;
  readonly imageRelId?: string;
}

export interface ValidatedWpAnchorInput {
  readonly extentCx: number;
  readonly extentCy: number;
  readonly relativeFromH: RelativeFromH;
  readonly relativeFromV: RelativeFromV;
  readonly posOffsetH: number;
  readonly posOffsetV: number;
  readonly wrapMode: WrapMode;
  readonly distT: number;
  readonly distB: number;
  readonly distL: number;
  readonly distR: number;
  readonly behindDoc: boolean;
  readonly relativeHeight: number;
  readonly docPrId: number;
  readonly docPrName: string;
  readonly docPrDescr?: string;
  readonly rotationDeg: number;
  readonly watermarkText?: string;
  readonly imageRelId?: string;
}

export type WpAnchorBuildOutcome =
  | {
      readonly ok: true;
      readonly xml: string;
      readonly input: ValidatedWpAnchorInput;
    }
  | AntiCorruptionError;

export interface NormalizedWatermarkSpec {
  readonly kind: "watermark";
  readonly mode: WatermarkMode;
  readonly sourceMorphology: "vml" | "drawingml";
  readonly widthEmu: number;
  readonly heightEmu: number;
  readonly widthPt: number;
  readonly heightPt: number;
  readonly rotationDeg: number;
  readonly relativeFromH: RelativeFromH;
  readonly relativeFromV: RelativeFromV;
  readonly behindDoc: true;
  readonly horizontalAlign?: string;
  readonly verticalAlign?: string;
  readonly text?: string;
  readonly imageRelId?: string;
}

export interface NormalizedFloatingAnchorSpec {
  readonly kind: "floating_anchor";
  readonly sourceMorphology: "vml" | "drawingml";
  readonly extentCx: number;
  readonly extentCy: number;
  readonly widthPt: number;
  readonly heightPt: number;
  readonly relativeFromH: RelativeFromH;
  readonly relativeFromV: RelativeFromV;
  readonly posOffsetH: number;
  readonly posOffsetV: number;
  readonly wrapMode: WrapMode;
  readonly distT: number;
  readonly distB: number;
  readonly distL: number;
  readonly distR: number;
  readonly behindDoc: boolean;
  readonly relativeHeight: number;
  readonly rotationDeg: number;
  readonly docPrId: number;
  readonly docPrName: string;
  readonly docPrDescr?: string;
  readonly watermarkText?: string;
  readonly imageRelId?: string;
}

export type NormalizedInboundObject = NormalizedWatermarkSpec | NormalizedFloatingAnchorSpec;

export interface NormalizeInboundOptions {
  readonly context?: "header" | "body";
}

export interface SectionWatermarkEnvelope {
  readonly doc: DocumentNode;
  readonly sectionWatermarks: Readonly<Record<string, NormalizedWatermarkSpec>>;
}

function fail(errorCode: AntiCorruptionErrorCode, diagnostic: string): AntiCorruptionError {
  return Object.freeze({ ok: false, errorCode, diagnostic });
}

function isRelativeFromH(value: string): value is RelativeFromH {
  return ALLOWED_RELATIVE_FROM_H.has(value);
}

function isRelativeFromV(value: string): value is RelativeFromV {
  return ALLOWED_RELATIVE_FROM_V.has(value);
}

function isWrapMode(value: string): value is WrapMode {
  return ALLOWED_WRAP_MODES.has(value);
}

export function escapeXml(raw: string): string {
  return raw.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&apos;";
      default:
        return ch;
    }
  });
}

export function unescapeXml(raw: string): string {
  return raw.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#[xX][0-9a-fA-F]+);/g, (entity) => {
    switch (entity) {
      case "&amp;":
        return "&";
      case "&lt;":
        return "<";
      case "&gt;":
        return ">";
      case "&quot;":
        return '"';
      case "&apos;":
        return "'";
      default: {
        const isHex = entity.startsWith("&#x") || entity.startsWith("&#X");
        const cp = Number.parseInt(entity.slice(isHex ? 3 : 2, -1), isHex ? 16 : 10);
        return isValidXmlCodePoint(cp) ? String.fromCodePoint(cp) : entity;
      }
    }
  });
}

export function emuToPoints(emu: number): number {
  return emu / EMU_PER_POINT;
}

export function convertUnitToEmu(value: number, unit: LengthUnit): AntiCorruptionResult<number> {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fail(
      "VML_CORRUPT_GEOMETRY",
      `Length value must be finite, received '${String(value)}'.`,
    );
  }
  const factor = UNIT_TO_EMU[unit];
  if (factor === undefined) {
    return fail("VML_CORRUPT_GEOMETRY", `Unsupported length unit '${String(unit)}'.`);
  }
  const emu = Math.round(value * factor);
  if (!Number.isFinite(emu)) {
    return fail("VML_CORRUPT_GEOMETRY", `Converted EMU is non-finite for '${value}${unit}'.`);
  }
  return { ok: true, value: emu };
}

function parseLengthTokenToEmu(
  raw: string,
  fieldName: string,
  requirePositive: boolean,
): AntiCorruptionResult<number> {
  const trimmed = raw.trim();
  const match = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*([a-zA-Z]+)$/.exec(trimmed);
  if (!match) {
    return fail(
      "VML_CORRUPT_GEOMETRY",
      `Unparseable VML length '${raw}' for '${fieldName}'. Expected finite number with legal unit.`,
    );
  }
  const num = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  const factor = UNIT_TO_EMU[unit];
  if (!Number.isFinite(num) || factor === undefined) {
    return fail(
      "VML_CORRUPT_GEOMETRY",
      `Unsupported unit or non-finite value '${raw}' for '${fieldName}'.`,
    );
  }
  const emu = Math.round(num * factor);
  if (!Number.isFinite(emu)) {
    return fail("VML_CORRUPT_GEOMETRY", `Overflow converting '${raw}' for '${fieldName}' to EMU.`);
  }
  if (requirePositive) {
    if (emu <= 0 || emu > MAX_EXTENT_EMU) {
      return fail(
        "VML_CORRUPT_GEOMETRY",
        `Geometry '${fieldName}' (${raw} -> ${emu} EMU) must be in (0, ${MAX_EXTENT_EMU}].`,
      );
    }
  } else if (Math.abs(emu) > MAX_OFFSET_EMU) {
    return fail(
      "VML_CORRUPT_GEOMETRY",
      `Offset '${fieldName}' (${raw} -> ${emu} EMU) exceeds bound [-${MAX_OFFSET_EMU}, ${MAX_OFFSET_EMU}].`,
    );
  }
  return { ok: true, value: emu };
}

function validateExtentEmu(value: number, fieldName: string): AntiCorruptionResult<number> {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fail(
      "ANCHOR_GEOMETRY_INVALID",
      `${fieldName} must be a finite positive number, received '${String(value)}'.`,
    );
  }
  const rounded = Math.round(value);
  if (rounded <= 0 || rounded > MAX_EXTENT_EMU) {
    return fail(
      "ANCHOR_GEOMETRY_INVALID",
      `${fieldName} (${value}) must be strictly positive and <= ${MAX_EXTENT_EMU} EMU.`,
    );
  }
  return { ok: true, value: rounded };
}

function validateOffsetEmu(value: number, fieldName: string): AntiCorruptionResult<number> {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fail(
      "ANCHOR_GEOMETRY_INVALID",
      `${fieldName} must be a finite number, received '${String(value)}'.`,
    );
  }
  const rounded = normalizeZero(Math.round(value));
  if (Math.abs(rounded) > MAX_OFFSET_EMU) {
    return fail(
      "ANCHOR_GEOMETRY_INVALID",
      `${fieldName} (${value}) exceeds offset bound [-${MAX_OFFSET_EMU}, ${MAX_OFFSET_EMU}] EMU.`,
    );
  }
  return { ok: true, value: rounded };
}

function validateDistEmu(
  value: number | undefined,
  fieldName: string,
): AntiCorruptionResult<number> {
  const actual = value ?? 0;
  if (typeof actual !== "number" || !Number.isFinite(actual)) {
    return fail(
      "ANCHOR_GEOMETRY_INVALID",
      `${fieldName} must be a finite non-negative number, received '${String(actual)}'.`,
    );
  }
  if (actual < 0) {
    return fail(
      "ANCHOR_GEOMETRY_INVALID",
      `${fieldName} (${actual}) must be in [0, ${MAX_DIST_EMU}] EMU.`,
    );
  }
  const rounded = normalizeZero(Math.round(actual));
  if (rounded > MAX_DIST_EMU) {
    return fail(
      "ANCHOR_GEOMETRY_INVALID",
      `${fieldName} (${actual}) must be in [0, ${MAX_DIST_EMU}] EMU.`,
    );
  }
  return { ok: true, value: rounded };
}

/**
 * Fail-Closed validation for `WpAnchorInput` against `spec/ooxml-vml-anticorruption.json`.
 */
export function validateWpAnchorInput(
  input: WpAnchorInput,
): AntiCorruptionResult<ValidatedWpAnchorInput> {
  if (!isRelativeFromH(input.relativeFromH)) {
    return fail(
      "ANCHOR_ENUM_UNSUPPORTED",
      `Unsupported relativeFromH '${String(input.relativeFromH)}'.`,
    );
  }
  if (!isRelativeFromV(input.relativeFromV)) {
    return fail(
      "ANCHOR_ENUM_UNSUPPORTED",
      `Unsupported relativeFromV '${String(input.relativeFromV)}'.`,
    );
  }
  if (!isWrapMode(input.wrapMode)) {
    return fail("ANCHOR_ENUM_UNSUPPORTED", `Unsupported wrapMode '${String(input.wrapMode)}'.`);
  }

  const cx = validateExtentEmu(input.extentCx, "extentCx");
  if (!cx.ok) return cx;
  const cy = validateExtentEmu(input.extentCy, "extentCy");
  if (!cy.ok) return cy;

  const offH = validateOffsetEmu(input.posOffsetH, "posOffsetH");
  if (!offH.ok) return offH;
  const offV = validateOffsetEmu(input.posOffsetV, "posOffsetV");
  if (!offV.ok) return offV;

  const distT = validateDistEmu(input.distT, "distT");
  if (!distT.ok) return distT;
  const distB = validateDistEmu(input.distB, "distB");
  if (!distB.ok) return distB;
  const distL = validateDistEmu(input.distL, "distL");
  if (!distL.ok) return distL;
  const distR = validateDistEmu(input.distR, "distR");
  if (!distR.ok) return distR;

  const relativeHeight = input.relativeHeight ?? DEFAULT_RELATIVE_HEIGHT;
  if (
    typeof relativeHeight !== "number" ||
    !Number.isFinite(relativeHeight) ||
    relativeHeight < 0
  ) {
    return fail(
      "ANCHOR_GEOMETRY_INVALID",
      `relativeHeight must be finite and >= 0, received '${String(relativeHeight)}'.`,
    );
  }

  const docPrId = input.docPrId ?? DEFAULT_DOC_PR_ID;
  if (typeof docPrId !== "number" || !Number.isFinite(docPrId) || docPrId < 0) {
    return fail(
      "ANCHOR_GEOMETRY_INVALID",
      `docPrId must be finite and >= 0, received '${String(docPrId)}'.`,
    );
  }

  const rotationDeg = input.rotationDeg ?? 0;
  if (typeof rotationDeg !== "number" || !Number.isFinite(rotationDeg)) {
    return fail(
      "ANCHOR_GEOMETRY_INVALID",
      `rotationDeg must be finite, received '${String(rotationDeg)}'.`,
    );
  }

  const validated: ValidatedWpAnchorInput = Object.freeze({
    extentCx: cx.value,
    extentCy: cy.value,
    relativeFromH: input.relativeFromH,
    relativeFromV: input.relativeFromV,
    posOffsetH: offH.value,
    posOffsetV: offV.value,
    wrapMode: input.wrapMode,
    distT: distT.value,
    distB: distB.value,
    distL: distL.value,
    distR: distR.value,
    behindDoc: input.behindDoc ?? false,
    relativeHeight: normalizeZero(Math.round(relativeHeight)),
    docPrId: normalizeZero(Math.round(docPrId)),
    docPrName: input.docPrName ?? DEFAULT_DOC_PR_NAME,
    rotationDeg: normalizeZero(rotationDeg),
    ...(input.docPrDescr !== undefined ? { docPrDescr: input.docPrDescr } : {}),
    ...(input.watermarkText !== undefined ? { watermarkText: input.watermarkText } : {}),
    ...(input.imageRelId !== undefined ? { imageRelId: input.imageRelId } : {}),
  });

  return { ok: true, value: validated };
}

function renderWrapElement(wrapMode: WrapMode): string {
  switch (wrapMode) {
    case "wrapNone":
      return "<wp:wrapNone/>";
    case "wrapSquare":
      return '<wp:wrapSquare wrapText="bothSides"/>';
    case "wrapTopAndBottom":
      return "<wp:wrapTopAndBottom/>";
    case "wrapTight":
      return '<wp:wrapTight wrapText="bothSides"/>';
  }
}

/**
 * Sole authoritative constructor for OOXML `<wp:anchor>` elements (enforced by `G-SOLE-WP-ANCHOR-CONSTRUCTOR`).
 */
export function buildWpAnchorXml(input: WpAnchorInput): WpAnchorBuildOutcome {
  const validated = validateWpAnchorInput(input);
  if (!validated.ok) return validated;

  const v = validated.value;
  const descrAttr = v.docPrDescr !== undefined ? ` descr="${escapeXml(v.docPrDescr)}"` : "";
  const rotAttr =
    v.rotationDeg !== 0 ? ` rot="${Math.round(v.rotationDeg * ROTATION_UNITS_PER_DEGREE)}"` : "";
  const xfrmXml =
    rotAttr.length > 0
      ? `<a:xfrm${rotAttr}><a:ext cx="${v.extentCx}" cy="${v.extentCy}"/></a:xfrm>`
      : "";
  const blipXml =
    v.imageRelId !== undefined ? `<a:blip r:embed="${escapeXml(v.imageRelId)}"/>` : "";
  const textXml = v.watermarkText !== undefined ? `<a:t>${escapeXml(v.watermarkText)}</a:t>` : "";
  const graphicPayload = `${xfrmXml}${blipXml}${textXml}`;
  const graphicXml =
    graphicPayload.length > 0
      ? `<a:graphic><a:graphicData>${graphicPayload}</a:graphicData></a:graphic>`
      : "";

  const xml =
    `<wp:anchor distT="${v.distT}" distB="${v.distB}" distL="${v.distL}" distR="${v.distR}" ` +
    `simplePos="0" relativeHeight="${v.relativeHeight}" behindDoc="${v.behindDoc ? "1" : "0"}" ` +
    `locked="0" layoutInCell="1" allowOverlap="1">` +
    `<wp:simplePos x="0" y="0"/>` +
    `<wp:positionH relativeFrom="${v.relativeFromH}"><wp:posOffset>${v.posOffsetH}</wp:posOffset></wp:positionH>` +
    `<wp:positionV relativeFrom="${v.relativeFromV}"><wp:posOffset>${v.posOffsetV}</wp:posOffset></wp:positionV>` +
    `<wp:extent cx="${v.extentCx}" cy="${v.extentCy}"/>` +
    `${renderWrapElement(v.wrapMode)}` +
    `<wp:docPr id="${v.docPrId}" name="${escapeXml(v.docPrName)}"${descrAttr}/>` +
    `${graphicXml}` +
    `</wp:anchor>`;

  return { ok: true, xml, input: v };
}

function readXmlAttr(attrChunk: string, attrName: string): string | undefined {
  const escapedName = attrName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|\\s)${escapedName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const match = re.exec(attrChunk);
  if (!match) return undefined;
  return unescapeXml(match[1] ?? match[2] ?? "");
}

function parseStrictFiniteNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function parseVmlStyle(styleRaw: string): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const decl of styleRaw.split(";")) {
    const colonIdx = decl.indexOf(":");
    if (colonIdx === -1) continue;
    const key = decl.slice(0, colonIdx).trim().toLowerCase();
    const val = decl.slice(colonIdx + 1).trim();
    if (key.length > 0 && val.length > 0) {
      map.set(key, val);
    }
  }
  return map;
}

function normalizeVmlShape(
  rawXml: string,
  options: NormalizeInboundOptions | undefined,
): AntiCorruptionResult<NormalizedInboundObject> {
  if (hasInvalidXmlNumericEntity(rawXml)) {
    return fail(
      "VML_CORRUPT_GEOMETRY",
      "Inbound VML contains an out-of-range or surrogate numeric XML character reference.",
    );
  }

  const shapeMatch = /<v:shape\b((?:[^>"']|"[^"]*"|'[^']*')*)(?:\/>|>([\s\S]*?)<\/v:shape>)/i.exec(
    rawXml,
  );
  if (!shapeMatch) {
    return fail("VML_CORRUPT_GEOMETRY", "Malformed <v:shape> element.");
  }

  const shapeAttrs = shapeMatch[1] ?? "";
  const shapeBody = shapeMatch[2] ?? "";
  const shapeId = readXmlAttr(shapeAttrs, "id") ?? "";
  const styleAttr = readXmlAttr(shapeAttrs, "style");

  if (!styleAttr) {
    return fail("VML_CORRUPT_GEOMETRY", "VML <v:shape> is missing required 'style' geometry.");
  }

  const style = parseVmlStyle(styleAttr);
  const rawWidth = style.get("width");
  const rawHeight = style.get("height");
  if (!rawWidth || !rawHeight) {
    return fail("VML_CORRUPT_GEOMETRY", "VML <v:shape> style is missing width or height.");
  }

  const widthRes = parseLengthTokenToEmu(rawWidth, "width", true);
  if (!widthRes.ok) return widthRes;
  const heightRes = parseLengthTokenToEmu(rawHeight, "height", true);
  if (!heightRes.ok) return heightRes;

  let posOffsetH = 0;
  const rawLeft = style.get("margin-left") ?? style.get("left");
  if (rawLeft !== undefined) {
    const leftRes = parseLengthTokenToEmu(rawLeft, "margin-left", false);
    if (!leftRes.ok) return leftRes;
    posOffsetH = normalizeZero(leftRes.value);
  }

  let posOffsetV = 0;
  const rawTop = style.get("margin-top") ?? style.get("top");
  if (rawTop !== undefined) {
    const topRes = parseLengthTokenToEmu(rawTop, "margin-top", false);
    if (!topRes.ok) return topRes;
    posOffsetV = normalizeZero(topRes.value);
  }

  let rotationDeg = 0;
  const rawRot = style.get("rotation");
  if (rawRot !== undefined) {
    const trimmedRot = rawRot.trim();
    if (/fd$/i.test(trimmedRot)) {
      const rotFd = parseStrictFiniteNumber(trimmedRot.slice(0, -2));
      if (rotFd === null) {
        return fail("VML_CORRUPT_GEOMETRY", `Invalid VML fd rotation value '${rawRot}'.`);
      }
      rotationDeg = normalizeZero(rotFd / VML_ROTATION_FD_DIVISOR);
    } else {
      const stripped = trimmedRot.replace(/deg$/i, "");
      const rot = parseStrictFiniteNumber(stripped);
      if (rot === null) {
        return fail("VML_CORRUPT_GEOMETRY", `Invalid VML rotation value '${rawRot}'.`);
      }
      rotationDeg = normalizeZero(rot);
    }
  }

  const rawRelH = (
    style.get("mso-position-horizontal-relative") ?? DEFAULT_RELATIVE_FROM_H
  ).toLowerCase();
  if (!isRelativeFromH(rawRelH)) {
    return fail("ANCHOR_ENUM_UNSUPPORTED", `Unsupported VML relativeFromH '${rawRelH}'.`);
  }
  const rawRelV = (
    style.get("mso-position-vertical-relative") ?? DEFAULT_RELATIVE_FROM_V
  ).toLowerCase();
  if (!isRelativeFromV(rawRelV)) {
    return fail("ANCHOR_ENUM_UNSUPPORTED", `Unsupported VML relativeFromV '${rawRelV}'.`);
  }

  const horizontalAlign = style.get("mso-position-horizontal");
  const verticalAlign = style.get("mso-position-vertical");
  const rawZIndex = style.get("z-index");
  let behindDoc = false;
  if (rawZIndex !== undefined) {
    const zVal = parseStrictFiniteNumber(rawZIndex);
    if (zVal === null) {
      return fail("VML_CORRUPT_GEOMETRY", `Invalid VML z-index '${rawZIndex}'.`);
    }
    behindDoc = zVal < 0;
  }

  const textpathMatch = /<v:textpath\b((?:[^>"']|"[^"]*"|'[^']*')*)\/?>/i.exec(shapeBody);
  if (textpathMatch) {
    const text = readXmlAttr(textpathMatch[1] ?? "", "string");
    if (text === undefined || text.trim().length === 0) {
      return fail("WATERMARK_PAYLOAD_EMPTY", "VML <v:textpath> is missing a non-empty string.");
    }
    const watermark: NormalizedWatermarkSpec = Object.freeze({
      kind: "watermark",
      mode: "text",
      sourceMorphology: "vml",
      widthEmu: widthRes.value,
      heightEmu: heightRes.value,
      widthPt: emuToPoints(widthRes.value),
      heightPt: emuToPoints(heightRes.value),
      rotationDeg,
      relativeFromH: rawRelH,
      relativeFromV: rawRelV,
      behindDoc: true,
      text,
      ...(horizontalAlign !== undefined ? { horizontalAlign } : {}),
      ...(verticalAlign !== undefined ? { verticalAlign } : {}),
    });
    return { ok: true, value: watermark };
  }

  const imagedataMatch = /<v:imagedata\b((?:[^>"']|"[^"]*"|'[^']*')*)\/?>/i.exec(shapeBody);
  if (imagedataMatch) {
    const imgAttrs = imagedataMatch[1] ?? "";
    const imageRelId = readXmlAttr(imgAttrs, "r:id") ?? readXmlAttr(imgAttrs, "o:relid");
    if (imageRelId === undefined || imageRelId.trim().length === 0) {
      return fail(
        "WATERMARK_PAYLOAD_EMPTY",
        "VML <v:imagedata> is missing a non-empty r:id or o:relid reference.",
      );
    }
    const isWatermark =
      options?.context === "header" ||
      /watermark/i.test(shapeId) ||
      behindDoc ||
      readXmlAttr(imgAttrs, "o:washout") === "t";

    if (isWatermark) {
      const watermark: NormalizedWatermarkSpec = Object.freeze({
        kind: "watermark",
        mode: "picture",
        sourceMorphology: "vml",
        widthEmu: widthRes.value,
        heightEmu: heightRes.value,
        widthPt: emuToPoints(widthRes.value),
        heightPt: emuToPoints(heightRes.value),
        rotationDeg,
        relativeFromH: rawRelH,
        relativeFromV: rawRelV,
        behindDoc: true,
        imageRelId,
        ...(horizontalAlign !== undefined ? { horizontalAlign } : {}),
        ...(verticalAlign !== undefined ? { verticalAlign } : {}),
      });
      return { ok: true, value: watermark };
    }

    const floating: NormalizedFloatingAnchorSpec = Object.freeze({
      kind: "floating_anchor",
      sourceMorphology: "vml",
      extentCx: widthRes.value,
      extentCy: heightRes.value,
      widthPt: emuToPoints(widthRes.value),
      heightPt: emuToPoints(heightRes.value),
      relativeFromH: rawRelH,
      relativeFromV: rawRelV,
      posOffsetH,
      posOffsetV,
      wrapMode: DEFAULT_WRAP_MODE,
      distT: 0,
      distB: 0,
      distL: 0,
      distR: 0,
      behindDoc,
      relativeHeight: DEFAULT_RELATIVE_HEIGHT,
      rotationDeg,
      docPrId: DEFAULT_DOC_PR_ID,
      docPrName: shapeId || DEFAULT_DOC_PR_NAME,
      imageRelId,
    });
    return { ok: true, value: floating };
  }

  if (options?.context === "header" || /watermark/i.test(shapeId)) {
    return fail(
      "WATERMARK_PAYLOAD_EMPTY",
      "VML watermark <v:shape> contains neither <v:textpath> nor <v:imagedata>.",
    );
  }
  return fail(
    "VML_CORRUPT_GEOMETRY",
    "VML <v:shape> contains no recognized <v:textpath> or <v:imagedata> payload.",
  );
}

function parseAnchorNumericAttr(
  attrs: string,
  attrName: string,
  defaultValue?: number,
): AntiCorruptionResult<number> {
  const raw = readXmlAttr(attrs, attrName);
  if (raw === undefined) {
    if (defaultValue !== undefined) return { ok: true, value: defaultValue };
    return fail("ANCHOR_GEOMETRY_INVALID", `Missing required attribute '${attrName}'.`);
  }
  const num = parseStrictFiniteNumber(raw);
  if (num === null) {
    return fail("ANCHOR_GEOMETRY_INVALID", `Invalid numeric attribute ${attrName}='${raw}'.`);
  }
  return { ok: true, value: num };
}

function normalizeDrawingMlAnchor(
  rawXml: string,
  options: NormalizeInboundOptions | undefined,
): AntiCorruptionResult<NormalizedInboundObject> {
  if (hasInvalidXmlNumericEntity(rawXml)) {
    return fail(
      "ANCHOR_GEOMETRY_INVALID",
      "Inbound DrawingML anchor contains an out-of-range or surrogate numeric XML character reference.",
    );
  }

  const anchorMatch = /<wp:anchor\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/wp:anchor>/.exec(
    rawXml,
  );
  if (!anchorMatch) {
    return fail("ANCHOR_GEOMETRY_INVALID", "Malformed <wp:anchor> element.");
  }

  const anchorAttrs = anchorMatch[1] ?? "";
  const anchorBody = anchorMatch[2] ?? "";

  const distTRaw = parseAnchorNumericAttr(anchorAttrs, "distT", 0);
  if (!distTRaw.ok) return distTRaw;
  const distBRaw = parseAnchorNumericAttr(anchorAttrs, "distB", 0);
  if (!distBRaw.ok) return distBRaw;
  const distLRaw = parseAnchorNumericAttr(anchorAttrs, "distL", 0);
  if (!distLRaw.ok) return distLRaw;
  const distRRaw = parseAnchorNumericAttr(anchorAttrs, "distR", 0);
  if (!distRRaw.ok) return distRRaw;
  const relHeightRaw = parseAnchorNumericAttr(
    anchorAttrs,
    "relativeHeight",
    DEFAULT_RELATIVE_HEIGHT,
  );
  if (!relHeightRaw.ok) return relHeightRaw;

  const behindAttr = readXmlAttr(anchorAttrs, "behindDoc");
  const behindDoc = behindAttr === "1" || behindAttr === "true";

  const extentMatch = /<wp:extent\b((?:[^>"']|"[^"]*"|'[^']*')*)\/?>/.exec(anchorBody);
  if (!extentMatch) {
    return fail("ANCHOR_GEOMETRY_INVALID", "Missing required <wp:extent> element.");
  }
  const cxRaw = parseAnchorNumericAttr(extentMatch[1] ?? "", "cx");
  if (!cxRaw.ok) return cxRaw;
  const cyRaw = parseAnchorNumericAttr(extentMatch[1] ?? "", "cy");
  if (!cyRaw.ok) return cyRaw;

  const posHMatch = /<wp:positionH\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/wp:positionH>/.exec(
    anchorBody,
  );
  if (!posHMatch) {
    return fail("ANCHOR_GEOMETRY_INVALID", "Missing required <wp:positionH> element.");
  }
  const relH = readXmlAttr(posHMatch[1] ?? "", "relativeFrom") ?? "";
  if (!isRelativeFromH(relH)) {
    return fail("ANCHOR_ENUM_UNSUPPORTED", `Unsupported <wp:positionH relativeFrom="${relH}">.`);
  }
  const posOffsetHMatch = /<wp:posOffset>([^<]*)<\/wp:posOffset>/.exec(posHMatch[2] ?? "");
  const alignHMatch = /<wp:align>([^<]*)<\/wp:align>/.exec(posHMatch[2] ?? "");
  let posOffsetH = 0;
  if (posOffsetHMatch) {
    const parsed = parseStrictFiniteNumber(posOffsetHMatch[1] ?? "");
    if (parsed === null) {
      return fail(
        "ANCHOR_GEOMETRY_INVALID",
        `Invalid horizontal <wp:posOffset> '${posOffsetHMatch[1] ?? ""}'.`,
      );
    }
    posOffsetH = parsed;
  } else if (!alignHMatch) {
    return fail("ANCHOR_GEOMETRY_INVALID", "Missing <wp:posOffset> or <wp:align> in positionH.");
  }

  const posVMatch = /<wp:positionV\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/wp:positionV>/.exec(
    anchorBody,
  );
  if (!posVMatch) {
    return fail("ANCHOR_GEOMETRY_INVALID", "Missing required <wp:positionV> element.");
  }
  const relV = readXmlAttr(posVMatch[1] ?? "", "relativeFrom") ?? "";
  if (!isRelativeFromV(relV)) {
    return fail("ANCHOR_ENUM_UNSUPPORTED", `Unsupported <wp:positionV relativeFrom="${relV}">.`);
  }
  const posOffsetVMatch = /<wp:posOffset>([^<]*)<\/wp:posOffset>/.exec(posVMatch[2] ?? "");
  const alignVMatch = /<wp:align>([^<]*)<\/wp:align>/.exec(posVMatch[2] ?? "");
  let posOffsetV = 0;
  if (posOffsetVMatch) {
    const parsed = parseStrictFiniteNumber(posOffsetVMatch[1] ?? "");
    if (parsed === null) {
      return fail(
        "ANCHOR_GEOMETRY_INVALID",
        `Invalid vertical <wp:posOffset> '${posOffsetVMatch[1] ?? ""}'.`,
      );
    }
    posOffsetV = parsed;
  } else if (!alignVMatch) {
    return fail("ANCHOR_GEOMETRY_INVALID", "Missing <wp:posOffset> or <wp:align> in positionV.");
  }

  const wrapMatch = /<wp:(wrap[A-Za-z]+)\b/.exec(anchorBody);
  if (!wrapMatch || !isWrapMode(wrapMatch[1]!)) {
    return fail(
      "ANCHOR_ENUM_UNSUPPORTED",
      `Missing or unsupported wrap element '<wp:${wrapMatch?.[1] ?? "none"}>'.`,
    );
  }
  const wrapMode = wrapMatch[1];

  const docPrMatch = /<wp:docPr\b((?:[^>"']|"[^"]*"|'[^']*')*)\/?>/.exec(anchorBody);
  let docPrId = DEFAULT_DOC_PR_ID;
  let docPrName = DEFAULT_DOC_PR_NAME;
  let docPrDescr: string | undefined;
  if (docPrMatch) {
    const docPrAttrs = docPrMatch[1] ?? "";
    const parsedId = parseAnchorNumericAttr(docPrAttrs, "id", DEFAULT_DOC_PR_ID);
    if (!parsedId.ok) return parsedId;
    docPrId = parsedId.value;
    docPrName = readXmlAttr(docPrAttrs, "name") ?? DEFAULT_DOC_PR_NAME;
    docPrDescr = readXmlAttr(docPrAttrs, "descr");
  }

  let rotationDeg = 0;
  const xfrmMatch = /<a:xfrm\b((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(anchorBody);
  if (xfrmMatch) {
    const rawRot = readXmlAttr(xfrmMatch[1] ?? "", "rot");
    if (rawRot !== undefined) {
      const parsedRot = parseStrictFiniteNumber(rawRot);
      if (parsedRot === null) {
        return fail("ANCHOR_GEOMETRY_INVALID", `Invalid <a:xfrm rot="${rawRot}">.`);
      }
      rotationDeg = normalizeZero(parsedRot / ROTATION_UNITS_PER_DEGREE);
    }
  }

  const blipMatch = /<a:blip\b((?:[^>"']|"[^"]*"|'[^']*')*)\/?>/.exec(anchorBody);
  const imageRelId = blipMatch
    ? (readXmlAttr(blipMatch[1] ?? "", "r:embed") ?? readXmlAttr(blipMatch[1] ?? "", "r:link"))
    : undefined;

  const textMatch = /<a:t\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/a:t>/.exec(anchorBody);
  const watermarkText = textMatch ? unescapeXml(textMatch[1] ?? "") : undefined;

  const validated = validateWpAnchorInput({
    extentCx: cxRaw.value,
    extentCy: cyRaw.value,
    relativeFromH: relH,
    relativeFromV: relV,
    posOffsetH,
    posOffsetV,
    wrapMode,
    distT: distTRaw.value,
    distB: distBRaw.value,
    distL: distLRaw.value,
    distR: distRRaw.value,
    behindDoc,
    relativeHeight: relHeightRaw.value,
    docPrId,
    docPrName,
    rotationDeg,
    ...(docPrDescr !== undefined ? { docPrDescr } : {}),
    ...(watermarkText !== undefined ? { watermarkText } : {}),
    ...(imageRelId !== undefined ? { imageRelId } : {}),
  });
  if (!validated.ok) return validated;

  const v = validated.value;

  if (options?.context === "header" && v.behindDoc) {
    const hAlign = alignHMatch?.[1]?.trim();
    const vAlign = alignVMatch?.[1]?.trim();
    if (v.watermarkText !== undefined) {
      if (v.watermarkText.trim().length === 0) {
        return fail("WATERMARK_PAYLOAD_EMPTY", "DrawingML header watermark text is empty.");
      }
      const wm: NormalizedWatermarkSpec = Object.freeze({
        kind: "watermark",
        mode: "text",
        sourceMorphology: "drawingml",
        widthEmu: v.extentCx,
        heightEmu: v.extentCy,
        widthPt: emuToPoints(v.extentCx),
        heightPt: emuToPoints(v.extentCy),
        rotationDeg: v.rotationDeg,
        relativeFromH: v.relativeFromH,
        relativeFromV: v.relativeFromV,
        behindDoc: true,
        text: v.watermarkText,
        ...(hAlign !== undefined && hAlign.length > 0 ? { horizontalAlign: hAlign } : {}),
        ...(vAlign !== undefined && vAlign.length > 0 ? { verticalAlign: vAlign } : {}),
      });
      return { ok: true, value: wm };
    }
    if (v.imageRelId !== undefined) {
      if (v.imageRelId.trim().length === 0) {
        return fail("WATERMARK_PAYLOAD_EMPTY", "DrawingML header watermark imageRelId is empty.");
      }
      const wm: NormalizedWatermarkSpec = Object.freeze({
        kind: "watermark",
        mode: "picture",
        sourceMorphology: "drawingml",
        widthEmu: v.extentCx,
        heightEmu: v.extentCy,
        widthPt: emuToPoints(v.extentCx),
        heightPt: emuToPoints(v.extentCy),
        rotationDeg: v.rotationDeg,
        relativeFromH: v.relativeFromH,
        relativeFromV: v.relativeFromV,
        behindDoc: true,
        imageRelId: v.imageRelId,
        ...(hAlign !== undefined && hAlign.length > 0 ? { horizontalAlign: hAlign } : {}),
        ...(vAlign !== undefined && vAlign.length > 0 ? { verticalAlign: vAlign } : {}),
      });
      return { ok: true, value: wm };
    }
    return fail(
      "WATERMARK_PAYLOAD_EMPTY",
      "DrawingML header watermark anchor has neither text nor image payload.",
    );
  }

  const normalized: NormalizedFloatingAnchorSpec = Object.freeze({
    kind: "floating_anchor",
    sourceMorphology: "drawingml",
    extentCx: v.extentCx,
    extentCy: v.extentCy,
    widthPt: emuToPoints(v.extentCx),
    heightPt: emuToPoints(v.extentCy),
    relativeFromH: v.relativeFromH,
    relativeFromV: v.relativeFromV,
    posOffsetH: v.posOffsetH,
    posOffsetV: v.posOffsetV,
    wrapMode: v.wrapMode,
    distT: v.distT,
    distB: v.distB,
    distL: v.distL,
    distR: v.distR,
    behindDoc: v.behindDoc,
    relativeHeight: v.relativeHeight,
    rotationDeg: v.rotationDeg,
    docPrId: v.docPrId,
    docPrName: v.docPrName,
    ...(v.docPrDescr !== undefined ? { docPrDescr: v.docPrDescr } : {}),
    ...(v.watermarkText !== undefined ? { watermarkText: v.watermarkText } : {}),
    ...(v.imageRelId !== undefined ? { imageRelId: v.imageRelId } : {}),
  });
  return { ok: true, value: normalized };
}

/**
 * Inbound Anti-Corruption Normalizer for legacy Word VML `<v:shape>` and modern OOXML `<wp:anchor>`.
 * Fail-Closed: rejects corrupt/0/negative/unparseable geometry instead of fabricating fallback boxes.
 */
export function normalizeInboundFloatingOrWatermark(
  rawXml: string,
  options?: NormalizeInboundOptions,
): AntiCorruptionResult<NormalizedInboundObject> {
  if (typeof rawXml !== "string" || rawXml.trim().length === 0) {
    return fail("VML_CORRUPT_GEOMETRY", "Inbound XML payload is empty.");
  }
  if (/<wp:anchor\b/.test(rawXml)) {
    return normalizeDrawingMlAnchor(rawXml, options);
  }
  if (/<v:shape\b/i.test(rawXml)) {
    return normalizeVmlShape(rawXml, options);
  }
  return fail(
    "VML_CORRUPT_GEOMETRY",
    "Inbound XML contains neither a recognized <v:shape> nor <wp:anchor> element.",
  );
}

/**
 * Pure helper attaching or replacing section-level decorative watermark metadata
 * without mutating body `DocumentNode` token size or block `===` identity.
 */
export function withSectionWatermarkMetadata(
  target: DocumentNode | SectionWatermarkEnvelope,
  watermark: NormalizedWatermarkSpec | null,
  sectionKey = "default",
): SectionWatermarkEnvelope {
  const doc: DocumentNode = "doc" in target ? target.doc : target;
  const prevMap: Readonly<Record<string, NormalizedWatermarkSpec>> =
    "doc" in target ? target.sectionWatermarks : {};

  const nextMap: Record<string, NormalizedWatermarkSpec> = { ...prevMap };
  if (watermark === null) {
    delete nextMap[sectionKey];
  } else {
    nextMap[sectionKey] = Object.freeze({ ...watermark });
  }

  return Object.freeze({
    doc,
    sectionWatermarks: Object.freeze(nextMap),
  });
}
