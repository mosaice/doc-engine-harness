import type {
  Mark,
  MarkAttrs,
  MarkAttrValue,
  MarkObject,
  MarkSet,
  MarkType,
  ParameterizedMarkType,
  SimpleMarkType,
} from "./types.ts";

export const SIMPLE_MARK_TYPES: readonly SimpleMarkType[] = ["bold", "italic", "underline"];

export const PARAMETERIZED_MARK_TYPES: readonly ParameterizedMarkType[] = [
  "text_color",
  "highlight",
  "font_size",
  "font_family",
  "link",
];

/** Single authoritative mark ordering across L0, L2, L3, L5, and codecs. */
export const MARK_ORDER: readonly MarkType[] = [...SIMPLE_MARK_TYPES, ...PARAMETERIZED_MARK_TYPES];

const MARK_TYPE_SET: ReadonlySet<string> = new Set<string>(MARK_ORDER);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** Single-exit URL allowlist sanitizer shared across L0 mark schema and codecs. */
export function isSafeHref(url: string): boolean {
  const trimmed = url.trim();
  if (hasAsciiControlChar(trimmed)) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) return true;
  return /^(?:https?|mailto):/i.test(trimmed);
}

/** Single-exit CSS color allowlist sanitizer shared across L0 mark schema and codecs. */
export function isSafeCssColor(raw: string): boolean {
  const value = raw.trim();
  return (
    /^#[0-9a-fA-F]{3,8}$/.test(value) ||
    /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/.test(value) ||
    /^[a-zA-Z]{3,20}$/.test(value)
  );
}

function isSafeFontFamily(raw: string): boolean {
  if (raw.trim().length === 0) return false;
  if (hasAsciiControlChar(raw)) return false;
  return !/[;{}]/.test(raw);
}

function isValidMarkAttrsForType(
  type: MarkType,
  entries: readonly (readonly [string, unknown])[],
): boolean {
  switch (type) {
    case "bold":
    case "italic":
    case "underline":
      return false;
    case "text_color":
    case "highlight": {
      if (entries.length !== 1) return false;
      const [key, val] = entries[0]!;
      return key === "color" && typeof val === "string" && isSafeCssColor(val);
    }
    case "font_size": {
      if (entries.length !== 1) return false;
      const [key, val] = entries[0]!;
      return key === "sizePx" && typeof val === "number" && val > 0 && val <= 512;
    }
    case "font_family": {
      if (entries.length !== 1) return false;
      const [key, val] = entries[0]!;
      return key === "family" && typeof val === "string" && isSafeFontFamily(val);
    }
    case "link": {
      let hasHref = false;
      for (const [key, val] of entries) {
        if (key === "href") {
          if (typeof val !== "string" || !isSafeHref(val)) return false;
          hasHref = true;
        } else if (key === "title") {
          if (typeof val !== "string") return false;
        } else {
          return false;
        }
      }
      return hasHref;
    }
  }
}

const SIMPLE_MARK_TYPE_SET: ReadonlySet<string> = new Set<string>(SIMPLE_MARK_TYPES);

export function isSimpleMarkType(type: MarkType): type is SimpleMarkType {
  return SIMPLE_MARK_TYPE_SET.has(type);
}

export function isKnownMarkType(value: unknown): value is MarkType {
  return typeof value === "string" && MARK_TYPE_SET.has(value);
}

/** Single-exit runtime validator for bare `MarkType` strings and structured `{ type, attrs? }` marks. */
export function isValidMark(value: unknown): value is Mark {
  if (typeof value === "string") {
    return MARK_TYPE_SET.has(value);
  }
  if (!isPlainObject(value)) return false;
  if (!isKnownMarkType(value.type)) return false;
  for (const key of Object.keys(value)) {
    if (key !== "type" && key !== "attrs") return false;
  }
  if (value.attrs !== undefined) {
    if (!isPlainObject(value.attrs)) return false;
    const definedEntries = Object.entries(value.attrs).filter(([, v]) => v !== undefined);
    if (definedEntries.length > 0 && !isValidMarkAttrsForType(value.type, definedEntries)) {
      return false;
    }
  }
  return true;
}

export function getMarkType(mark: Mark): MarkType {
  return typeof mark === "string" ? mark : mark.type;
}

export function getMarkAttrs(mark: Mark): MarkAttrs | undefined {
  const norm = normalizeMark(mark);
  return typeof norm === "string" ? undefined : norm.attrs;
}

/**
 * Single-exit mark normalization:
 * - Parameter-free marks collapse to bare `MarkType` strings (preserving compatibility with `"bold"` etc.).
 * - Parameterized marks emit a canonical `{ type, attrs }` object with keys sorted lexicographically.
 */
export function normalizeMark(mark: Mark): Mark {
  if (typeof mark === "string") return mark;
  const rawAttrs = mark.attrs;
  if (!rawAttrs) return mark.type;
  const rawKeys = Object.keys(rawAttrs);
  const definedKeys = rawKeys.filter((k) => rawAttrs[k] !== undefined);
  if (definedKeys.length === 0) return mark.type;
  const sortedKeys = [...definedKeys].sort();
  const alreadyCanonical =
    rawKeys.length === sortedKeys.length && sortedKeys.every((k, idx) => k === rawKeys[idx]);
  if (alreadyCanonical) return mark;
  const sorted: Record<string, MarkAttrValue> = {};
  for (const k of sortedKeys) {
    sorted[k] = rawAttrs[k]!;
  }
  const normalized: MarkObject = { type: mark.type, attrs: sorted };
  return normalized;
}

/** Single-exit canonical deep equality for two marks (handles bare strings and structured `attrs`). */
export function sameMark(a: Mark, b: Mark): boolean {
  const na = normalizeMark(a);
  const nb = normalizeMark(b);
  if (typeof na === "string" || typeof nb === "string") {
    return na === nb;
  }
  if (na.type !== nb.type) return false;
  const attrsA = na.attrs;
  const attrsB = nb.attrs;
  if (attrsA === attrsB) return true;
  if (!attrsA || !attrsB) return false;
  const keysA = Object.keys(attrsA);
  const keysB = Object.keys(attrsB);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (attrsA[k] !== attrsB[k]) return false;
  }
  return true;
}

/** Single-exit canonicalization of a `MarkSet`: normalizes, deduplicates by `MarkType` (last wins), and sorts by `MARK_ORDER`. */
export function canonicalizeMarks(marks?: readonly Mark[]): MarkSet {
  if (!marks || marks.length === 0) return [];
  const byType = new Map<MarkType, Mark>();
  for (const raw of marks) {
    const norm = normalizeMark(raw);
    byType.set(getMarkType(norm), norm);
  }
  const out: Mark[] = [];
  for (const type of MARK_ORDER) {
    const entry = byType.get(type);
    if (entry !== undefined) out.push(entry);
  }
  return out;
}

/** Single-exit canonical equality of two `MarkSet`s. */
export function sameMarks(a: MarkSet, b: MarkSet): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!sameMark(a[i]!, b[i]!)) return false;
  }
  return true;
}

export function findMarkByType(marks: MarkSet, type: MarkType): Mark | undefined {
  for (const m of marks) {
    if (getMarkType(m) === type) return m;
  }
  return undefined;
}

export function hasMarkType(marks: MarkSet, type: MarkType): boolean {
  return findMarkByType(marks, type) !== undefined;
}

export function hasExactMark(marks: MarkSet, target: Mark): boolean {
  const existing = findMarkByType(marks, getMarkType(target));
  return existing !== undefined && sameMark(existing, target);
}

/** Single-exit add/update of a mark onto a `MarkSet` (replaces existing mark of same `MarkType`). */
export function addMark(marks: MarkSet, mark: Mark): MarkSet {
  const norm = normalizeMark(mark);
  const existing = findMarkByType(marks, getMarkType(norm));
  if (existing !== undefined && sameMark(existing, norm)) {
    return marks;
  }
  return canonicalizeMarks([...marks, norm]);
}

/**
 * Single-exit removal of a mark from a `MarkSet`:
 * - Bare `MarkType` removes any mark of that type (regardless of attrs).
 * - Parameterized `{ type, attrs }` removes ONLY when an equal mark is present.
 */
export function removeMark(marks: MarkSet, mark: Mark): MarkSet {
  const norm = normalizeMark(mark);
  const targetType = getMarkType(norm);
  const existing = findMarkByType(marks, targetType);
  if (existing === undefined) return marks;
  if (typeof norm !== "string" && !sameMark(existing, norm)) {
    return marks;
  }
  return marks.filter((m) => getMarkType(m) !== targetType);
}

/** Single-exit merge of two `MarkSet`s (marks in `overlay` add to or override same-type marks in `base`). */
export function mergeMarks(base: MarkSet, overlay: MarkSet): MarkSet {
  if (overlay.length === 0) return canonicalizeMarks(base);
  return canonicalizeMarks([...base, ...overlay]);
}

/** Deterministic string key for a single mark (used in selection comparison keys & step summaries). */
export function serializeMarkKey(mark: Mark): string {
  const norm = normalizeMark(mark);
  if (typeof norm === "string") return norm;
  return `${norm.type}${JSON.stringify(norm.attrs)}`;
}

/** Deterministic string key for a `MarkSet` (backward-compatible with comma-joined simple mark names). */
export function serializeMarkSetKey(marks: MarkSet): string {
  const canonical = canonicalizeMarks(marks);
  if (canonical.length === 0) return "";
  return canonical.map(serializeMarkKey).join(",");
}
