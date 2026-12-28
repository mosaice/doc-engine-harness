/**
 * Shared tooltip attributes: native `title` (always present for a11y + tests),
 * `data-tooltip` (consumed by <TooltipLayer /> for an instant styled tooltip)
 * and `aria-label` so screen readers announce the same explanation.
 */
export interface TipAttrs {
  readonly title: string;
  readonly "data-tooltip": string;
  readonly "aria-label": string;
}

export function tipAttrs(text: string, ariaLabel?: string): TipAttrs {
  return {
    title: text,
    "data-tooltip": text,
    "aria-label": ariaLabel ?? text,
  };
}
