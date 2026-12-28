import { useEffect, useRef } from "react";
import type { MountedDocumentEditor } from "../../host/index.ts";
import { TEST_IDS } from "../../host/index.ts";
import { formatCopy, type Locale, UI_COPY } from "../i18n.ts";
import { tipAttrs } from "./a11y.ts";
import { Icon } from "./icons.tsx";
import { preventBlur } from "./prevent-blur.ts";

export interface EditorViewportProps {
  readonly locale: Locale;
  readonly showOnboardingHint: boolean;
  readonly onDismissOnboardingHint: () => void;
  readonly mountContainerRef: React.RefObject<HTMLDivElement | null>;
  readonly editor: MountedDocumentEditor | null;
  readonly activeZone: string;
  readonly caretStatusText: string;
  readonly caretStatusTip: string;
  readonly caretPos: number;
  readonly subflowInfo: {
    readonly sectionIndex: number;
    readonly kind: "header" | "footer";
    readonly slotKey: string;
    readonly inherited: boolean;
  } | null;
  readonly selectedFloatInfo: {
    readonly id: string;
    readonly width: number;
    readonly height: number;
    readonly offsetY: number;
  } | null;
  readonly inlineAnnotationKind: "comment" | "bookmark" | null;
  readonly inlineAnnotationText: string;
  readonly onChangeInlineAnnotationText: (val: string) => void;
  readonly onConfirmInlineAnnotation: () => void;
  readonly onCancelInlineAnnotation: () => void;
  readonly onToggleInheritPrevious: () => void;
  readonly onExitSubflow: () => void;
}

export function EditorViewport(props: EditorViewportProps) {
  const annotationInputRef = useRef<HTMLInputElement | null>(null);
  const copy = UI_COPY[props.locale].viewport;
  const onboarding = UI_COPY[props.locale].onboarding;

  useEffect(() => {
    if (props.inlineAnnotationKind !== null) {
      annotationInputRef.current?.focus();
    }
  }, [props.inlineAnnotationKind]);

  const zoneLabel =
    props.activeZone === "body"
      ? copy.zoneBody
      : props.activeZone === "header"
        ? copy.zoneHeader
        : copy.zoneFooter;
  const zoneTip =
    props.activeZone === "body"
      ? copy.zoneTipBody
      : props.activeZone === "header"
        ? copy.zoneTipHeader
        : copy.zoneTipFooter;

  return (
    <section className="relative flex min-w-0 flex-1 flex-col bg-slate-200/75">
      {/* Contextual Header/Footer Subflow Banner */}
      {props.subflowInfo !== null && (
        <div
          data-testid={TEST_IDS.subflowBanner}
          className="flex items-center justify-between gap-3 border-b border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs text-indigo-900"
        >
          <div className="flex items-center gap-2 font-medium">
            <span className="rounded bg-indigo-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
              {copy.subflowBadge}
            </span>
            <span>
              {formatCopy(
                props.subflowInfo.kind === "header"
                  ? copy.subflowEditingHeader
                  : copy.subflowEditingFooter,
                { sec: props.subflowInfo.sectionIndex + 1 },
              )}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {props.subflowInfo.sectionIndex > 0 && (
              <button
                type="button"
                data-testid={TEST_IDS.btnInheritPrev}
                {...tipAttrs(copy.inheritTip, copy.inheritAria)}
                onMouseDown={preventBlur}
                onClick={props.onToggleInheritPrevious}
                className="cursor-pointer rounded border border-indigo-300 bg-white px-2 py-0.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
              >
                {props.subflowInfo.inherited ? copy.inheritLabelOn : copy.inheritLabelOff}
              </button>
            )}
            <button
              type="button"
              data-testid={TEST_IDS.btnExitSubflow}
              {...tipAttrs(copy.exitSubflowTip, copy.exitSubflowLabel)}
              onMouseDown={preventBlur}
              onClick={props.onExitSubflow}
              className="cursor-pointer rounded bg-indigo-600 px-2.5 py-0.5 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              {copy.exitSubflowLabel}
            </button>
          </div>
        </div>
      )}

      {/* Inline Annotation Input Bar (only visible when adding comment/bookmark) */}
      {props.inlineAnnotationKind !== null && (
        <div
          data-testid={TEST_IDS.inlineAnnotationBar}
          className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs"
        >
          <span className="font-semibold whitespace-nowrap text-amber-900">
            {props.inlineAnnotationKind === "comment"
              ? copy.addCommentTitle
              : copy.addBookmarkTitle}
          </span>
          <input
            ref={annotationInputRef}
            data-testid={TEST_IDS.inlineAnnotationInput}
            aria-label={copy.annotationInputAria}
            type="text"
            value={props.inlineAnnotationText}
            onChange={(e) => props.onChangeInlineAnnotationText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                props.onConfirmInlineAnnotation();
              } else if (e.key === "Escape") {
                e.preventDefault();
                props.onCancelInlineAnnotation();
              }
            }}
            placeholder={
              props.inlineAnnotationKind === "comment"
                ? copy.commentPlaceholder
                : copy.bookmarkPlaceholder
            }
            className="flex-1 rounded border border-amber-300 bg-white px-2 py-1 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
          />
          <button
            type="button"
            data-testid={TEST_IDS.inlineAnnotationConfirm}
            {...tipAttrs(copy.saveTip, copy.saveLabel)}
            onMouseDown={preventBlur}
            onClick={props.onConfirmInlineAnnotation}
            className="cursor-pointer rounded bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700"
          >
            {copy.saveLabel}
          </button>
          <button
            type="button"
            data-testid={TEST_IDS.inlineAnnotationCancel}
            {...tipAttrs(copy.cancelTip, copy.cancelLabel)}
            onMouseDown={preventBlur}
            onClick={props.onCancelInlineAnnotation}
            className="cursor-pointer rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {copy.cancelLabel}
          </button>
        </div>
      )}

      {/* Viewport Status Bar */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200/90 bg-slate-100/90 px-3 py-1 text-[11px] text-slate-600">
        <div className="flex items-center gap-2">
          <span
            data-testid={TEST_IDS.zoneIndicator}
            {...tipAttrs(zoneTip)}
            className={`rounded-full px-2 py-0.5 font-semibold ${
              props.activeZone === "body"
                ? "bg-slate-200 text-slate-700"
                : "bg-indigo-100 text-indigo-700"
            }`}
          >
            {zoneLabel}
          </span>

          {props.selectedFloatInfo !== null && (
            <span
              data-testid={TEST_IDS.floatSelectionHud}
              data-float-id={props.selectedFloatInfo.id}
              {...tipAttrs(copy.floatHudTip)}
              className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-800"
            >
              {formatCopy(copy.floatHudLabel, {
                w: props.selectedFloatInfo.width,
                h: props.selectedFloatInfo.height,
              })}
            </span>
          )}
        </div>

        {props.showOnboardingHint && (
          <div
            data-testid={TEST_IDS.onboardingHint}
            className="flex min-w-0 items-center gap-1.5 text-[11px] text-amber-800"
          >
            <Icon name="help" className="h-3 w-3 shrink-0" />
            <span className="truncate">{onboarding.hint}</span>
            <button
              type="button"
              data-testid={TEST_IDS.onboardingDismiss}
              {...tipAttrs(onboarding.dismissTip, onboarding.dismissLabel)}
              onMouseDown={preventBlur}
              onClick={props.onDismissOnboardingHint}
              className="shrink-0 cursor-pointer rounded border border-amber-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-amber-900 hover:bg-amber-100"
            >
              {onboarding.dismissLabel}
            </button>
          </div>
        )}

        <span
          data-testid={TEST_IDS.caretStatus}
          data-caret-pos={props.caretPos}
          {...tipAttrs(props.caretStatusTip, copy.caretStatusAria)}
          className="text-[11px] text-slate-600"
        >
          {props.caretStatusText}
        </span>
      </div>

      {/* Scrollable Paged Canvas Stage (scroll container owned by mountEditor) */}
      <div ref={props.mountContainerRef} className="relative min-h-0 flex-1 overflow-hidden" />
    </section>
  );
}
