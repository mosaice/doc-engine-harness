import { useEffect, useState } from "react";
import { TEST_IDS } from "../../host/test-ids.ts";

interface TipState {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly placement: "top" | "bottom";
}

const TIP_DELAY_MS = 180;

/**
 * Instant, styled tooltip layer for any element carrying `data-tooltip`.
 * While a custom tooltip is visible the element's native `title` is parked so
 * browsers never show a second delayed tooltip, then restored on leave.
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<TipState | null>(null);

  useEffect(() => {
    let activeEl: HTMLElement | null = null;
    let pendingEl: HTMLElement | null = null;
    let showTimer: ReturnType<typeof setTimeout> | null = null;
    let currentText = "";

    const clearTimer = (): void => {
      if (showTimer !== null) {
        clearTimeout(showTimer);
        showTimer = null;
      }
      pendingEl = null;
    };

    const restoreNativeTitle = (): void => {
      if (!activeEl) return;
      const parked = activeEl.dataset.tooltipParkedTitle;
      if (parked !== undefined) {
        activeEl.setAttribute("title", parked);
        delete activeEl.dataset.tooltipParkedTitle;
      }
    };

    const hide = (): void => {
      clearTimer();
      restoreNativeTitle();
      activeEl = null;
      currentText = "";
      setTip(null);
    };

    const positionFor = (el: HTMLElement, text: string): TipState => {
      const r = el.getBoundingClientRect();
      const placement: "top" | "bottom" = r.top > 96 ? "top" : "bottom";
      const half = Math.min(160, Math.max(80, text.length * 5));
      const x = Math.min(Math.max(r.left + r.width / 2, half + 8), window.innerWidth - half - 8);
      return {
        text,
        x,
        y: placement === "top" ? r.top - 8 : r.bottom + 8,
        placement,
      };
    };

    const showNow = (el: HTMLElement, text: string): void => {
      clearTimer();
      if (!el.isConnected) return;
      if (activeEl !== el) {
        restoreNativeTitle();
        activeEl = el;
        const native = el.getAttribute("title");
        if (native !== null) {
          el.dataset.tooltipParkedTitle = native;
          el.removeAttribute("title");
        }
      }
      currentText = text;
      setTip(positionFor(el, text));
    };

    const findTarget = (target: EventTarget | null): HTMLElement | null => {
      if (!(target instanceof Element)) return null;
      return target.closest<HTMLElement>("[data-tooltip]");
    };

    const onPointerOver = (ev: Event): void => {
      const el = findTarget(ev.target);
      if (!el) return;
      const text = el.dataset.tooltip ?? "";
      if (text.length === 0) return;
      if (activeEl === el && currentText === text) return;
      if (pendingEl === el && showTimer !== null) return;
      if (!el.contains((ev as MouseEvent).relatedTarget as Node | null) || pendingEl === null) {
        clearTimer();
        pendingEl = el;
        showTimer = setTimeout(() => {
          showTimer = null;
          pendingEl = null;
          if (!el.isConnected) return;
          showNow(el, text);
        }, TIP_DELAY_MS);
      }
    };

    const onPointerOut = (ev: Event): void => {
      const el = findTarget((ev as MouseEvent).relatedTarget);
      if (activeEl && el !== activeEl) hide();
      else if (pendingEl && el !== pendingEl) clearTimer();
    };

    const onFocusIn = (ev: FocusEvent): void => {
      const el = findTarget(ev.target);
      if (!el) return;
      const text = el.dataset.tooltip ?? "";
      if (text.length > 0) showNow(el, text);
    };

    const onFocusOut = (): void => {
      hide();
    };

    document.addEventListener("mouseover", onPointerOver, true);
    document.addEventListener("mouseout", onPointerOut, true);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("keydown", hide, true);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    window.addEventListener("blur", hide);

    return () => {
      clearTimer();
      restoreNativeTitle();
      document.removeEventListener("mouseover", onPointerOver, true);
      document.removeEventListener("mouseout", onPointerOut, true);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("keydown", hide, true);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
      window.removeEventListener("blur", hide);
    };
  }, []);

  if (!tip) return null;

  return (
    <div
      role="tooltip"
      data-testid={TEST_IDS.hoverTooltip}
      className="pointer-events-none fixed z-[120] max-w-[340px] rounded-md border border-slate-700 bg-slate-900/95 px-2.5 py-1.5 text-[11px] leading-relaxed text-slate-50 shadow-xl"
      style={{
        left: tip.x,
        top: tip.y,
        transform: tip.placement === "top" ? "translate(-50%, -100%)" : "translate(-50%, 0)",
      }}
    >
      {tip.text}
    </div>
  );
}
