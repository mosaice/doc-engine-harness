import { useEffect, useRef } from "react";
import { TEST_IDS } from "../../host/index.ts";
import { type Locale, UI_COPY } from "../i18n.ts";
import { tipAttrs } from "./a11y.ts";
import { Icon } from "./icons.tsx";
import { preventBlur } from "./prevent-blur.ts";

export interface HelpGuideModalProps {
  readonly locale: Locale;
  readonly onClose: () => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]):not([tabindex="-1"]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function HelpGuideModal(props: HelpGuideModalProps) {
  const copy = UI_COPY[props.locale].help;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const { onClose } = props;

  // Focus the Close button once, on open only: `onClose` is a stable callback and the
  // focus move is split from the key listener so unrelated re-renders never yank focus.
  // Restore focus to the element that opened the dialog when it unmounts.
  useEffect(() => {
    const prevFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeBtnRef.current?.focus();
    return () => {
      if (prevFocused?.isConnected) {
        prevFocused.focus();
      } else {
        document.querySelector<HTMLElement>(`[data-testid="${TEST_IDS.btnHelpGuide}"]`)?.focus();
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      // Trap Tab inside the dialog so keyboard users never tab into the inert background.
      const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !dialog.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !dialog.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      <button
        type="button"
        tabIndex={-1}
        aria-label={copy.closeLabel}
        onClick={props.onClose}
        className="absolute inset-0 cursor-default bg-slate-900/45"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="help-guide-title"
        data-testid={TEST_IDS.helpGuideModal}
        className="relative flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3">
          <div className="min-w-0">
            <h2 id="help-guide-title" className="text-base font-bold text-slate-900">
              {copy.title}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">{copy.subtitle}</p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            data-testid={TEST_IDS.helpGuideClose}
            {...tipAttrs(copy.closeTip, copy.closeLabel)}
            onMouseDown={preventBlur}
            onClick={props.onClose}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            <Icon name="close" />
            <span>{copy.closeLabel}</span>
          </button>
        </div>

        <div className="doc-scroll space-y-5 overflow-y-auto px-5 py-4 text-xs leading-relaxed text-slate-700">
          {/* 1. What is this */}
          <section
            data-testid={TEST_IDS.helpSectionIntro}
            className="rounded-xl bg-indigo-50/60 p-3.5"
          >
            <h3 className="mb-1 text-sm font-bold text-indigo-950">{copy.introTitle}</h3>
            <p className="text-[12px] text-slate-700">{copy.introBody}</p>
          </section>

          {/* 2. Three steps */}
          <section data-testid={TEST_IDS.helpSectionSteps}>
            <h3 className="mb-2 text-sm font-bold text-slate-900">{copy.stepsTitle}</h3>
            <div className="grid gap-2 sm:grid-cols-3">
              {[
                { t: copy.step1Title, b: copy.step1Body },
                { t: copy.step2Title, b: copy.step2Body },
                { t: copy.step3Title, b: copy.step3Body },
              ].map((step) => (
                <div
                  key={step.t}
                  className="rounded-lg border border-slate-200 bg-white p-3 shadow-2xs"
                >
                  <div className="mb-1 text-xs font-bold text-slate-900">{step.t}</div>
                  <p className="text-[11px] text-slate-600">{step.b}</p>
                </div>
              ))}
            </div>
          </section>

          {/* 3. Special capability entry guide */}
          <section data-testid={TEST_IDS.helpSectionCapabilities}>
            <h3 className="mb-1 text-sm font-bold text-slate-900">{copy.capsTitle}</h3>
            <p className="mb-2 text-[11px] text-slate-500">{copy.capsHint}</p>
            <div className="overflow-hidden rounded-lg border border-slate-200">
              <table className="w-full table-fixed border-collapse text-left text-[11px]">
                <thead className="bg-slate-100 text-slate-600">
                  <tr>
                    <th className="w-[20%] border-b border-slate-200 px-3 py-1.5 font-semibold">
                      {copy.capsColumns[0]}
                    </th>
                    <th className="w-[45%] border-b border-slate-200 px-3 py-1.5 font-semibold">
                      {copy.capsColumns[1]}
                    </th>
                    <th className="w-[35%] border-b border-slate-200 px-3 py-1.5 font-semibold">
                      {copy.capsColumns[2]}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {copy.caps.map((cap) => (
                    <tr key={cap.entry} className="align-top even:bg-slate-50/60">
                      <td className="border-b border-slate-100 px-3 py-2 font-semibold text-slate-900">
                        {cap.entry}
                      </td>
                      <td className="border-b border-slate-100 px-3 py-2 text-slate-700">
                        {cap.what}
                      </td>
                      <td className="border-b border-slate-100 px-3 py-2 text-slate-600">
                        {cap.tryIt}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* 4. Shortcuts */}
          <section data-testid={TEST_IDS.helpSectionShortcuts}>
            <h3 className="mb-2 text-sm font-bold text-slate-900">{copy.shortcutsTitle}</h3>
            <div className="flex flex-wrap gap-1.5">
              {copy.shortcuts.map((sc) => (
                <span
                  key={sc.keys}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-1"
                >
                  <kbd className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-800 shadow-2xs">
                    {sc.keys}
                  </kbd>
                  <span className="text-[11px] text-slate-600">{sc.action}</span>
                </span>
              ))}
            </div>
          </section>

          {/* 5. Verification entry */}
          <section data-testid={TEST_IDS.helpSectionVerification}>
            <h3 className="mb-1 text-sm font-bold text-slate-900">{copy.verifyTitle}</h3>
            <p className="mb-2 text-[11px] text-slate-500">{copy.verifyHint}</p>
            <div className="space-y-1.5">
              {copy.verifyRows.map((row) => (
                <div
                  key={row.cmd}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
                >
                  <code className="block font-mono text-[11px] font-semibold break-all text-indigo-800">
                    {row.cmd}
                  </code>
                  <p className="mt-0.5 text-[11px] text-slate-600">{row.what}</p>
                </div>
              ))}
            </div>
            <div className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50/70 p-3">
              <div className="mb-0.5 text-xs font-bold text-emerald-950">
                {copy.verifyWhereTitle}
              </div>
              <p className="text-[11px] text-emerald-900">{copy.verifyWhere}</p>
              <p className="mt-1 text-[11px] text-emerald-900/80">{copy.readmeHint}</p>
              <p className="mt-1 text-[11px] text-emerald-900/80">{copy.archNote}</p>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
