import elementSpecJson from "../../../spec/element-behaviors.json" with { type: "json" };
import {
  type AnnotationEntry,
  type AnnotationTable,
  type BlockNode,
  contentSize,
  createDocument,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  DEFAULT_SECTION_PROPS,
  type DocumentNode,
  type InlineNode,
  isValidMark,
  type ParagraphAttrs,
  type ParagraphNode,
  sameMarks,
  type TableNode,
  validateDocumentInvariants,
} from "../../l0-model/index.ts";
import type { HeaderFooterCatalog, HeaderFooterSlotKey } from "../../l8-layout/header-footer.ts";

export interface CanonicalDocBundle {
  readonly doc: DocumentNode;
  readonly annotations: AnnotationTable;
  readonly subflows?: HeaderFooterCatalog;
}

export interface DocumentCodec<TRaw = string> {
  readonly formatId: string;
  readonly label: string;
  readonly fileExtension: string;
  readonly mimeType: string;
  serialize(bundle: CanonicalDocBundle): TRaw;
  deserialize(raw: TRaw): CanonicalDocBundle;
}

export class CodecValidationError extends Error {
  public readonly code: string;

  public constructor(code: string, message: string) {
    super(message);
    this.name = "CodecValidationError";
    this.code = code;
  }
}

interface ElementBehaviorRule {
  readonly isContainer: boolean;
  readonly isInline: boolean;
  readonly minChildren: number;
  readonly allowedChildren: ReadonlySet<string>;
}

const ELEMENT_RULES: ReadonlyMap<string, ElementBehaviorRule> = new Map(
  Object.entries(elementSpecJson.elements).map(([kind, spec]) => [
    kind,
    {
      isContainer: spec.isContainer,
      isInline: spec.isInline,
      minChildren: spec.minChildren,
      allowedChildren: new Set(spec.allowedChildren),
    },
  ]),
);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateNodeTree(
  node: unknown,
  parentAllowedChildren: ReadonlySet<string> | null,
  path: string,
): void {
  if (!isPlainRecord(node)) {
    throw new CodecValidationError("INVALID_NODE", `Expected object node at ${path}.`);
  }
  const kind = node.kind;
  if (typeof kind !== "string") {
    throw new CodecValidationError("INVALID_NODE_KIND", `Missing string 'kind' at ${path}.`);
  }
  const rule = ELEMENT_RULES.get(kind);
  if (!rule) {
    throw new CodecValidationError(
      "UNKNOWN_NODE_KIND",
      `Unknown element kind '${kind}' at ${path}.`,
    );
  }
  if (parentAllowedChildren !== null && !parentAllowedChildren.has(kind)) {
    throw new CodecValidationError(
      "DISALLOWED_CHILD_KIND",
      `Element '${kind}' is not allowed inside parent at ${path}.`,
    );
  }
  if (typeof node.id !== "string" || node.id.length === 0) {
    throw new CodecValidationError("INVALID_NODE_ID", `Missing non-empty string 'id' at ${path}.`);
  }

  if (kind === "text") {
    if (typeof node.text !== "string") {
      throw new CodecValidationError(
        "INVALID_TEXT_NODE",
        `Text node missing string 'text' at ${path}.`,
      );
    }
    if (!Array.isArray(node.marks) || !node.marks.every((m) => isValidMark(m))) {
      throw new CodecValidationError("INVALID_MARKS", `Invalid marks array at ${path}.`);
    }
    return;
  }

  if (rule.isInline) {
    if (!isPlainRecord(node.attrs)) {
      throw new CodecValidationError(
        "INVALID_ATTRS",
        `Inline atom '${kind}' missing object 'attrs' at ${path}.`,
      );
    }
    if (!Array.isArray(node.marks) || !node.marks.every((m) => isValidMark(m))) {
      throw new CodecValidationError("INVALID_MARKS", `Invalid marks array at ${path}.`);
    }
    return;
  }

  if (!isPlainRecord(node.attrs)) {
    throw new CodecValidationError(
      "INVALID_ATTRS",
      `Block '${kind}' missing object 'attrs' at ${path}.`,
    );
  }
  if (!rule.isContainer) {
    if (kind === "section_break" && !isPlainRecord(node.attrs.sectionProps)) {
      throw new CodecValidationError(
        "INVALID_SECTION_PROPS",
        `Section break missing 'attrs.sectionProps' at ${path}.`,
      );
    }
    return;
  }
  if (kind === "document" && !isPlainRecord(node.attrs.sectionProps)) {
    throw new CodecValidationError(
      "INVALID_SECTION_PROPS",
      `Document missing 'attrs.sectionProps' at ${path}.`,
    );
  }
  if (!Array.isArray(node.children)) {
    throw new CodecValidationError(
      "INVALID_CHILDREN",
      `Container '${kind}' missing 'children' array at ${path}.`,
    );
  }
  if (node.children.length < rule.minChildren) {
    throw new CodecValidationError(
      "TOO_FEW_CHILDREN",
      `Container '${kind}' requires at least ${rule.minChildren} children at ${path}.`,
    );
  }
  for (let i = 0; i < node.children.length; i += 1) {
    validateNodeTree(node.children[i], rule.allowedChildren, `${path}.children[${i}]`);
  }
}

function validateAnnotationsArray(
  annotations: unknown,
  doc: DocumentNode,
): asserts annotations is AnnotationTable {
  if (!Array.isArray(annotations)) {
    throw new CodecValidationError("INVALID_ANNOTATIONS", "Bundle 'annotations' must be an array.");
  }
  const maxPos = contentSize(doc);
  const seenIds = new Set<string>();
  for (let i = 0; i < annotations.length; i += 1) {
    const raw = annotations[i];
    if (!isPlainRecord(raw)) {
      throw new CodecValidationError(
        "INVALID_ANNOTATION",
        `Annotation at index ${i} must be an object.`,
      );
    }
    const entry = raw as Partial<AnnotationEntry>;
    if (typeof entry.id !== "string" || entry.id.length === 0) {
      throw new CodecValidationError(
        "INVALID_ANNOTATION_ID",
        `Annotation at index ${i} missing id.`,
      );
    }
    if (seenIds.has(entry.id)) {
      throw new CodecValidationError(
        "DUPLICATE_ANNOTATION_ID",
        `Duplicate annotation id '${entry.id}'.`,
      );
    }
    seenIds.add(entry.id);
    if (entry.kind !== "bookmark" && entry.kind !== "comment") {
      throw new CodecValidationError(
        "INVALID_ANNOTATION_KIND",
        `Invalid annotation kind at index ${i}.`,
      );
    }
    if (
      typeof entry.start !== "number" ||
      typeof entry.end !== "number" ||
      !Number.isInteger(entry.start) ||
      !Number.isInteger(entry.end) ||
      entry.start < 0 ||
      entry.end < entry.start ||
      entry.end > maxPos
    ) {
      throw new CodecValidationError(
        "ANNOTATION_OUT_OF_BOUNDS",
        `Annotation '${entry.id}' range [${String(entry.start)}, ${String(entry.end)}] outside [0, ${maxPos}].`,
      );
    }
    if (entry.startAssoc !== -1 && entry.startAssoc !== 1) {
      throw new CodecValidationError(
        "INVALID_ANNOTATION_ASSOC",
        `Annotation '${entry.id}' has invalid startAssoc.`,
      );
    }
    if (entry.endAssoc !== -1 && entry.endAssoc !== 1) {
      throw new CodecValidationError(
        "INVALID_ANNOTATION_ASSOC",
        `Annotation '${entry.id}' has invalid endAssoc.`,
      );
    }
    if (entry.text !== undefined && typeof entry.text !== "string") {
      throw new CodecValidationError(
        "INVALID_ANNOTATION_TEXT",
        `Annotation '${entry.id}' text must be a string.`,
      );
    }
  }
}

function validateSubflowCatalog(subflows: unknown): asserts subflows is HeaderFooterCatalog {
  if (!isPlainRecord(subflows)) {
    throw new CodecValidationError("INVALID_SUBFLOWS", "Bundle 'subflows' must be an object.");
  }
  if (!Array.isArray(subflows.sections)) {
    throw new CodecValidationError(
      "INVALID_SUBFLOWS",
      "Bundle 'subflows.sections' must be an array.",
    );
  }
  for (let s = 0; s < subflows.sections.length; s += 1) {
    const sec = subflows.sections[s];
    if (!isPlainRecord(sec)) {
      throw new CodecValidationError(
        "INVALID_SUBFLOW_SECTION",
        `Subflow section ${s} must be an object.`,
      );
    }
    if (sec.slots !== undefined) {
      if (!isPlainRecord(sec.slots)) {
        throw new CodecValidationError(
          "INVALID_SUBFLOW_SLOTS",
          `Subflow section ${s} 'slots' must be an object.`,
        );
      }
      for (const [slotKey, slotDoc] of Object.entries(sec.slots)) {
        if (slotDoc === undefined) continue;
        validateDocumentNode(
          slotDoc,
          `subflows.sections[${s}].slots["${slotKey}" as ${slotKey as HeaderFooterSlotKey}]`,
          [],
        );
      }
    }
  }
}

export function validateDocumentNode(
  rawDoc: unknown,
  path: string,
  annotations: AnnotationTable,
): asserts rawDoc is DocumentNode {
  validateNodeTree(rawDoc, null, path);
  const doc = rawDoc as DocumentNode;
  if (doc.kind !== "document") {
    throw new CodecValidationError(
      "INVALID_ROOT_KIND",
      `Expected root kind 'document' at ${path}.`,
    );
  }
  const issues = validateDocumentInvariants(doc, annotations);
  if (issues.length > 0) {
    const first = issues[0]!;
    throw new CodecValidationError(
      "DOCUMENT_INVARIANT_VIOLATION",
      `${path}: [${first.code}] ${first.message}`,
    );
  }
}

export function validateCanonicalBundle(raw: unknown): CanonicalDocBundle {
  if (!isPlainRecord(raw)) {
    throw new CodecValidationError("INVALID_BUNDLE", "CanonicalDocBundle must be an object.");
  }
  validateNodeTree(raw.doc, null, "doc");
  const doc = raw.doc as DocumentNode;
  if (doc.kind !== "document") {
    throw new CodecValidationError("INVALID_ROOT_KIND", "Bundle 'doc' must have kind 'document'.");
  }
  validateAnnotationsArray(raw.annotations, doc);
  const issues = validateDocumentInvariants(doc, raw.annotations);
  if (issues.length > 0) {
    const first = issues[0]!;
    throw new CodecValidationError(
      "DOCUMENT_INVARIANT_VIOLATION",
      `[${first.code}] ${first.message}`,
    );
  }
  if (raw.subflows !== undefined) {
    validateSubflowCatalog(raw.subflows);
  }
  return {
    doc,
    annotations: raw.annotations,
    ...(raw.subflows !== undefined ? { subflows: raw.subflows } : {}),
  };
}

/** Shared URL allowlist sanitizer for Markdown and HTML clipboard codecs. */
export function isSafeHref(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed.length === 0) return false;
  // Block ASCII control characters / obfuscated schemes (e.g. `java\tscript:`)
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) return true;
  return /^(?:https?|mailto):/i.test(trimmed);
}

/** Shared CSS color allowlist sanitizer for Markdown and HTML clipboard codecs. */
export function isSafeCssColor(raw: string): boolean {
  const value = raw.trim();
  return (
    /^#[0-9a-fA-F]{3,8}$/.test(value) ||
    /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/.test(value) ||
    /^[a-zA-Z]{3,20}$/.test(value)
  );
}

/** Shared helper ensuring any block array produces a valid non-empty DocumentNode. */
export function buildBundleFromBlocks(blocks: readonly BlockNode[]): CanonicalDocBundle {
  const safeBlocks: readonly BlockNode[] = blocks.length > 0 ? blocks : [createParagraph([])];
  const doc = createDocument(safeBlocks, { sectionProps: DEFAULT_SECTION_PROPS });
  return validateCanonicalBundle({ doc, annotations: [] });
}

/** Shared helper for valid Unicode numeric entities (rejects surrogates & > 0x10FFFF). */
export function decodeSafeNumericEntity(numStr: string, isHex: boolean): string {
  const cp = Number.parseInt(numStr, isHex ? 16 : 10);
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return "";
  }
  return String.fromCodePoint(cp);
}

export function decodeHtmlEntities(raw: string): string {
  return raw.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g, (_match, hex, dec, named) => {
    if (hex !== undefined) return decodeSafeNumericEntity(hex, true);
    if (dec !== undefined) return decodeSafeNumericEntity(dec, false);
    switch (named) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      case "nbsp":
        return " ";
      default:
        return "";
    }
  });
}

export function escapeTextAngleBrackets(text: string): string {
  return text.replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function escapeHtmlFull(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildParagraphFromInlines(
  inlines: readonly InlineNode[],
  attrs: ParagraphAttrs = {},
): ParagraphNode {
  return createParagraph(inlines, attrs);
}

export interface ParsedTableRowInput {
  readonly isHeader: boolean;
  readonly cells: readonly {
    readonly inlines: readonly InlineNode[];
    readonly align?: "left" | "center" | "right";
  }[];
}

export function buildTableFromRowInputs(rows: readonly ParsedTableRowInput[]): TableNode | null {
  if (rows.length === 0) return null;
  const builtRows = rows
    .filter((r) => r.cells.length > 0)
    .map((row) =>
      createTableRow(
        row.cells.map((cell) =>
          createTableCell([createParagraph(cell.inlines, cell.align ? { align: cell.align } : {})]),
        ),
        row.isHeader ? { isHeader: true } : {},
      ),
    );
  return builtRows.length > 0 ? createTable(builtRows) : null;
}

export function mergeAdjacentTextInlines(inlines: readonly InlineNode[]): readonly InlineNode[] {
  const out: InlineNode[] = [];
  for (const node of inlines) {
    if (node.kind === "text") {
      if (node.text.length === 0) continue;
      const prev = out[out.length - 1];
      if (prev && prev.kind === "text" && sameMarks(prev.marks, node.marks)) {
        out[out.length - 1] = createText(prev.text + node.text, prev.marks, prev.id);
        continue;
      }
    }
    out.push(node);
  }
  return out;
}
