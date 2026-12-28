import type { Page } from "@playwright/test";

/**
 * Shared visual-probe helpers for E2E specs that verify what is actually composited on screen.
 * Kept in one module so smoke/deep specs cannot drift into duplicated (dv-flagged) copies.
 */

export interface CompositedRegionClip {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ExcludedOverlayRegion {
  readonly label: string;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface VisiblePageClip {
  readonly pageIndex: number;
  readonly clip: CompositedRegionClip;
  /** Fixed/sticky/status UI regions that were cropped out of the page clip. */
  readonly excludedOverlays: readonly ExcludedOverlayRegion[];
}

export interface CanvasOcclusionProbe {
  readonly visibleCanvases: number;
  readonly violations: readonly string[];
}

const MIN_CLIP_DIMENSION_PX = 80;
const CLIP_INSET_PX = 2;
const OVERLAY_EXCLUSION_MARGIN_PX = 4;
const MIN_CLEAN_CLIP_DIMENSION_PX = 120;

/**
 * Returns a clip rectangle that lies strictly inside the currently visible page canvas and does
 * NOT overlap any painted fixed/sticky/`role="status"` UI (e.g. the transient bottom-center toast).
 * The clip therefore cannot be satisfied by surrounding chrome — only by real canvas pixels.
 */
export async function findVisiblePageClip(page: Page): Promise<VisiblePageClip | null> {
  return page.evaluate(
    ({ minDimension, clipInset, overlayMargin, minCleanDimension }) => {
      const h = window.__DOC_ENGINE_HARNESS__;
      const stage = document.querySelector<HTMLElement>('[data-testid="editor-stage"]');
      const stageRect = stage?.getBoundingClientRect();
      if (!h || !stageRect) return null;
      const viewportW = window.innerWidth;
      const viewportH = window.innerHeight;

      // Pick the mounted editor canvas with the largest visible area inside the scroll stage and
      // viewport. Sampling the canvas' own rect keeps the clip strictly on page-canvas pixels.
      let best: {
        pageIndex: number;
        left: number;
        top: number;
        right: number;
        bottom: number;
        area: number;
      } | null = null;
      for (const diag of h.getMountedCanvasDiagnostics()) {
        if (!diag.visible || diag.pageIndex === null) continue;
        const canvas = document.querySelector<HTMLCanvasElement>(
          `canvas[data-canvas-slot="${diag.slotIndex}"]`,
        );
        if (!canvas?.closest('[data-testid="editor-stage"]')) continue;
        const rect = canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const left = Math.max(rect.left, stageRect.left, 0);
        const top = Math.max(rect.top, stageRect.top, 0);
        const right = Math.min(rect.right, stageRect.right, viewportW);
        const bottom = Math.min(rect.bottom, stageRect.bottom, viewportH);
        const width = right - left;
        const height = bottom - top;
        if (width < minDimension || height < minDimension) continue;
        const area = width * height;
        if (!best || area > best.area) {
          best = { pageIndex: diag.pageIndex, left, top, right, bottom, area };
        }
      }
      if (!best) return null;

      let left = best.left + clipInset;
      let top = best.top + clipInset;
      let right = best.right - clipInset;
      let bottom = best.bottom - clipInset;

      // Collect painted fixed/sticky/status UI that could paint over the page clip (e.g. the
      // transient "Loaded template" toast) and crop the clip rectangle so none of them overlap it.
      const overlays: ExcludedOverlayRegion[] = [];
      for (const el of Array.from(document.querySelectorAll<HTMLElement>("*"))) {
        if (el === document.body || el === document.documentElement) continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        if (
          r.right <= left - overlayMargin ||
          r.left >= right + overlayMargin ||
          r.bottom <= top - overlayMargin ||
          r.top >= bottom + overlayMargin
        ) {
          continue;
        }
        const cs = window.getComputedStyle(el);
        const floating = cs.position === "fixed" || cs.position === "sticky";
        const status = el.getAttribute("role") === "status";
        if (!floating && !status) continue;
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        if (Number.parseFloat(cs.opacity) === 0) continue;
        const bg = cs.backgroundColor;
        const alphaMatch = /rgba?\(([^)]+)\)/.exec(bg);
        const bgParts = alphaMatch?.[1]?.split(",") ?? [];
        const bgAlpha = bgParts.length >= 4 ? Number.parseFloat(bgParts[3] ?? "1") : 1;
        const paintsBackground = bg !== "transparent" && (bgParts.length < 3 || bgAlpha > 0);
        const paintsImage = cs.backgroundImage !== "none";
        const paintsContent = (el.textContent ?? "").trim().length > 0;
        if (!paintsBackground && !paintsImage && !paintsContent) continue;
        overlays.push({
          label: `${el.tagName.toLowerCase()}[testid=${el.getAttribute("data-testid") ?? ""}][role=${el.getAttribute("role") ?? ""}]`,
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
        });
      }

      const excludedOverlays: ExcludedOverlayRegion[] = [];
      for (let guard = 0; guard < 32; guard += 1) {
        const hit = overlays.find(
          (o) => o.right > left && o.left < right && o.bottom > top && o.top < bottom,
        );
        if (!hit) break;
        excludedOverlays.push(hit);
        const lossTop = hit.bottom - top;
        const lossBottom = bottom - hit.top;
        const lossLeft = hit.right - left;
        const lossRight = right - hit.left;
        const leastLoss = Math.min(lossTop, lossBottom, lossLeft, lossRight);
        if (leastLoss === lossTop) top = hit.bottom + overlayMargin;
        else if (leastLoss === lossBottom) bottom = hit.top - overlayMargin;
        else if (leastLoss === lossLeft) left = hit.right + overlayMargin;
        else right = hit.left - overlayMargin;
        if (right - left < minCleanDimension || bottom - top < minCleanDimension) return null;
      }

      const roundedLeft = Math.round(left);
      const roundedTop = Math.round(top);
      const clip: CompositedRegionClip = {
        x: roundedLeft,
        y: roundedTop,
        width: Math.floor(right) - roundedLeft,
        height: Math.floor(bottom) - roundedTop,
      };
      if (clip.width < minCleanDimension || clip.height < minCleanDimension) return null;
      return { pageIndex: best.pageIndex, clip, excludedOverlays };
    },
    {
      minDimension: MIN_CLIP_DIMENSION_PX,
      clipInset: CLIP_INSET_PX,
      overlayMargin: OVERLAY_EXCLUSION_MARGIN_PX,
      minCleanDimension: MIN_CLEAN_CLIP_DIMENSION_PX,
    },
  );
}

/**
 * Probes every mounted visible canvas: the canvas must be the top hit at its visible center and no
 * `page-frame-*` backdrop may paint above it (z-index / DOM-order stacking).
 */
export async function probeVisibleCanvasOcclusion(page: Page): Promise<CanvasOcclusionProbe> {
  return page.evaluate(() => {
    const violations: string[] = [];
    let visibleCanvases = 0;
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const frames = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid^="page-frame-"]'),
    );

    for (const canvas of Array.from(document.querySelectorAll<HTMLCanvasElement>("canvas"))) {
      if (canvas.style.display === "none" || canvas.width <= 0 || canvas.height <= 0) continue;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;

      // Sample the center of the canvas area actually visible inside its scroll stage + viewport
      const stageEl = canvas.closest('[data-testid="editor-stage"]');
      const stageBox = stageEl
        ? stageEl.getBoundingClientRect()
        : { left: 0, top: 0, right: viewportW, bottom: viewportH };
      const visLeft = Math.max(rect.left, stageBox.left, 0);
      const visRight = Math.min(rect.right, stageBox.right, viewportW);
      const visTop = Math.max(rect.top, stageBox.top, 0);
      const visBottom = Math.min(rect.bottom, stageBox.bottom, viewportH);
      if (visRight - visLeft < 8 || visBottom - visTop < 8) continue;
      visibleCanvases += 1;
      const cx = (visLeft + visRight) / 2;
      const cy = (visTop + visBottom) / 2;

      const stack = document.elementsFromPoint(cx, cy);
      const top = stack[0] ?? null;
      const topIsCanvas = top === canvas;
      const canvasZ = Number.parseFloat(canvas.style.zIndex || "0") || 0;

      let stackingOk = true;
      for (const frame of frames) {
        const fr = frame.getBoundingClientRect();
        if (cx < fr.left || cx > fr.right || cy < fr.top || cy > fr.bottom) continue;
        const frameZ = Number.parseFloat(frame.style.zIndex || "0") || 0;
        if (frameZ > canvasZ) {
          stackingOk = false;
        } else if (frameZ === canvasZ) {
          // Same z-index: later DOM sibling paints on top. Violation if the frame follows the canvas.
          const rel = frame.compareDocumentPosition(canvas);
          if ((rel & Node.DOCUMENT_POSITION_PRECEDING) !== 0) stackingOk = false;
        }
      }

      if (!topIsCanvas || !stackingOk) {
        const topEl = top as HTMLElement | null;
        violations.push(
          `slot=${canvas.getAttribute("data-canvas-slot")} point=(${Math.round(cx)},${Math.round(cy)}) ` +
            `top=${topEl?.tagName ?? "NONE"}[${topEl?.getAttribute?.("data-testid") ?? ""}] ` +
            `topIsCanvas=${topIsCanvas} stackingOk=${stackingOk} canvasZ=${canvasZ}`,
        );
      }
    }

    return { visibleCanvases, violations };
  });
}
