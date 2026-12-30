/**
 * Plain-language rendering of kernel step/packet summaries for the Architecture Lab.
 *
 * `formatStepSummary` (L5) and the OT lab bridge emit developer-facing tokens such as
 * `toggle_bold (Mark(add bold 27..48))` or `Delivered A→B: insert_text (Replace(2..2, slice=1)) (v3)`.
 * The lab shows a friendly, localized sentence as the primary text and keeps the raw payload
 * available on hover / as a secondary line for developers.
 */
import { formatCopy, type Locale, UI_COPY } from "./i18n.ts";

function names(locale: Locale): Readonly<Record<string, string>> {
  return UI_COPY[locale].steps.names;
}

function markLabel(locale: Locale, mark: string): string {
  const copy = UI_COPY[locale].steps;
  if (mark === "bold") return copy.markBold;
  if (mark === "italic") return copy.markItalic;
  if (mark === "underline") return copy.markUnderline;
  if (mark === "text_color") return copy.markTextColor;
  if (mark.startsWith("text_color{")) {
    const colorMatch = /"color":"([^"]+)"/.exec(mark);
    return colorMatch ? `${copy.markTextColor} (${colorMatch[1]})` : copy.markTextColor;
  }
  return mark;
}

/** Maps a raw command / action / mark id to its plain-language name (falls back to the raw id). */
export function friendlyStepName(locale: Locale, rawId: string): string {
  return names(locale)[rawId] ?? rawId;
}

/** Localized label for a raw L5 step kind (`replace` / `mark` / `attr` / `annotation`). */
export function friendlyStepKind(locale: Locale, stepKind: string): string {
  const copy = UI_COPY[locale].steps;
  if (stepKind === "replace") return copy.kindReplace;
  if (stepKind === "mark") return copy.kindMark;
  if (stepKind === "attr") return copy.kindAttr;
  if (stepKind === "annotation") return copy.kindAnnotation;
  return stepKind;
}

/** Localized sentence for a `formatStepSummary` string; unknown shapes are returned verbatim. */
export function friendlyStepDescription(locale: Locale, raw: string): string {
  const copy = UI_COPY[locale].steps;
  const replace = /^Replace\((\d+)\.\.(\d+), slice=(\d+)\)$/.exec(raw);
  if (replace) {
    return formatCopy(copy.replaceSummary, {
      from: Number(replace[1]),
      to: Number(replace[2]),
      n: Number(replace[3]),
    });
  }
  const attr = /^Attr\(pos=(-?\d+)\)$/.exec(raw);
  if (attr) {
    const pos = Number(attr[1]);
    return pos < 0 ? copy.attrSummaryRoot : formatCopy(copy.attrSummary, { pos });
  }
  const mark = /^Mark\((add|remove) (\S+) (\d+)\.\.(\d+)\)$/.exec(raw);
  if (mark) {
    return formatCopy(copy.markSummary, {
      op: mark[1] === "add" ? copy.opAdd : copy.opRemove,
      mark: markLabel(locale, mark[2] ?? ""),
      from: Number(mark[3]),
      to: Number(mark[4]),
    });
  }
  const annotation = /^Annotation\((\w+) (\w+):\S+ \[(\d+)\.\.(\d+)\]\)$/.exec(raw);
  if (annotation) {
    return formatCopy(copy.annotationSummary, {
      action: friendlyStepName(locale, annotation[1] ?? ""),
      kind: friendlyStepName(locale, annotation[2] ?? ""),
      from: Number(annotation[3]),
      to: Number(annotation[4]),
    });
  }
  return raw;
}

/** Localized rendering of one `summarizeSteps` fragment (command label + optional step detail). */
function friendlyStepFragment(locale: Locale, fragment: string): string {
  const copy = UI_COPY[locale].steps;
  const trimmed = fragment.trim();
  if (trimmed.length === 0) return trimmed;
  if (trimmed === "noop" || trimmed === "no-op") return copy.noChange;

  const more = /^(.*) \(\+(\d+) more\)$/.exec(trimmed);
  if (more) {
    const head = friendlyStepFragment(locale, more[1] ?? "");
    return formatCopy(copy.withMore, {
      label: head,
      more: formatCopy(copy.moreSteps, { n: Number(more[2]) }),
    });
  }

  const withDetail = /^([a-z_]+) \((.*)\)$/.exec(trimmed);
  if (withDetail) {
    return formatCopy(copy.withDetail, {
      label: friendlyStepName(locale, withDetail[1] ?? ""),
      detail: friendlyStepDescription(locale, withDetail[2] ?? ""),
    });
  }

  if (/^(Replace|Attr|Mark|Annotation)\(/.test(trimmed)) {
    return friendlyStepDescription(locale, trimmed);
  }
  if (/^[a-z_]+$/.test(trimmed) && trimmed in copy.names) {
    return friendlyStepName(locale, trimmed);
  }
  return trimmed;
}

/**
 * Localized rendering of an OT-lab in-flight packet or delivery-log summary
 * (`<fragment>`, `Delivered A→B: <fragment> (v3)`, `Rebased A→B: <fragment> (v2→v3)`).
 */
export function friendlyPacketSummary(locale: Locale, raw: string): string {
  const copy = UI_COPY[locale].steps;
  const rebased = /^Rebased ([AB])→([AB]): (.*) \(v(\d+)→v(\d+)\)$/.exec(raw);
  if (rebased) {
    return formatCopy(copy.deliveryRebased, {
      from: rebased[1] ?? "",
      to: rebased[2] ?? "",
      summary: friendlyStepFragment(locale, rebased[3] ?? ""),
      fromV: Number(rebased[4]),
      toV: Number(rebased[5]),
    });
  }
  const delivered = /^Delivered ([AB])→([AB]): (.*) \(v(\d+)\)$/.exec(raw);
  if (delivered) {
    return formatCopy(copy.deliveryDelivered, {
      from: delivered[1] ?? "",
      to: delivered[2] ?? "",
      summary: friendlyStepFragment(locale, delivered[3] ?? ""),
      v: Number(delivered[4]),
    });
  }
  return friendlyStepFragment(locale, raw);
}
