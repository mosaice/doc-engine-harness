/**
 * Localized copy for strings painted directly onto the page canvas
 * (page-reuse badges and floating-box labels). The host SDK never imports the
 * workbench i18n bundle, so the few canvas-only strings live here as a tiny
 * self-contained table keyed by the active UI locale.
 */

export type CanvasLocale = "zh" | "en";

export interface CanvasCopy {
  /** Reuse badge: the page exactly reuses the previous frame's layout (`===`). */
  readonly badgeReused: (page: number) => string;
  /** Reflow badge: the page was laid out again after this edit. */
  readonly badgeReflowed: (page: number) => string;
  /** Convergence boundary badge: previous frame and this frame are identical. */
  readonly badgeEarlyExit: (page: number) => string;
  /** Plain label drawn inside a floating wrap box. */
  readonly floatLabel: string;
  /** Label drawn inside the currently selected / dragged floating wrap box. */
  readonly floatDragLabel: string;
}

export const CANVAS_COPY: Readonly<Record<CanvasLocale, CanvasCopy>> = {
  zh: {
    badgeReused: (page) => `第 ${page} 页 · 复用`,
    badgeReflowed: (page) => `第 ${page} 页 · 重排`,
    badgeEarlyExit: (page) => `第 ${page} 页 · 收敛边界`,
    floatLabel: "环绕图框",
    floatDragLabel: "拖动环绕图框",
  },
  en: {
    badgeReused: (page) => `P${page} · Reused`,
    badgeReflowed: (page) => `P${page} · Reflowed`,
    badgeEarlyExit: (page) => `P${page} · Early-Exit Boundary`,
    floatLabel: "Floating Box",
    floatDragLabel: "Drag Floating Box",
  },
};

export function isCanvasLocale(value: unknown): value is CanvasLocale {
  return value === "zh" || value === "en";
}
