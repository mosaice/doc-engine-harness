import { annotationCardTestId, TEST_IDS } from "../../host/index.ts";
import type { AnnotationEntry } from "../../src/l1-input/index.ts";
import { formatCopy, type Locale, UI_COPY } from "../i18n.ts";
import { tipAttrs } from "./a11y.ts";
import { Icon } from "./icons.tsx";
import { preventBlur } from "./prevent-blur.ts";

export interface AnnotationsSidebarProps {
  readonly locale: Locale;
  readonly annotations: readonly AnnotationEntry[];
  readonly onSelectAnnotation: (entry: AnnotationEntry) => void;
  readonly onClose: () => void;
}

export function AnnotationsSidebar(props: AnnotationsSidebarProps) {
  const copy = UI_COPY[props.locale].annotations;
  return (
    <aside
      data-testid={TEST_IDS.annotationsPanel}
      aria-label={copy.panelAria}
      className="flex w-72 shrink-0 flex-col border-l border-slate-200 bg-white shadow-xs"
    >
      <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-bold tracking-wide text-slate-800">{copy.title}</h2>
          <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
            {props.annotations.length}
          </span>
        </div>
        <button
          type="button"
          {...tipAttrs(copy.closeTip, copy.closeLabel)}
          onMouseDown={preventBlur}
          onClick={props.onClose}
          className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
        >
          <Icon name="close" className="h-3 w-3 shrink-0" />
          <span>{copy.closeLabel}</span>
        </button>
      </div>

      <fieldset
        data-testid={TEST_IDS.annotationsList}
        className="doc-scroll m-0 min-w-0 flex-1 space-y-2 overflow-y-auto border-0 p-3"
      >
        <legend className="sr-only">{copy.listAria}</legend>
        {props.annotations.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
            {copy.empty}
          </p>
        ) : (
          props.annotations.map((entry) => {
            const isComment = entry.kind === "comment";
            const cardText = entry.text && entry.text.length > 0 ? entry.text : entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                data-testid={annotationCardTestId(entry.id)}
                {...tipAttrs(formatCopy(copy.cardTip, { text: cardText }))}
                onMouseDown={preventBlur}
                onClick={() => props.onSelectAnnotation(entry)}
                className={`block w-full cursor-pointer rounded-lg border p-2.5 text-left transition-colors ${
                  isComment
                    ? "border-amber-200 bg-amber-50/60 hover:bg-amber-50"
                    : "border-sky-200 bg-sky-50/60 hover:bg-sky-50"
                }`}
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                      isComment ? "bg-amber-200/80 text-amber-900" : "bg-sky-200/80 text-sky-900"
                    }`}
                  >
                    {isComment ? copy.commentKind : copy.bookmarkKind}
                  </span>
                  <span className="text-[10px] text-slate-500">
                    {formatCopy(copy.cardRange, { from: entry.start, to: entry.end })}
                  </span>
                </div>
                <p className="text-xs font-medium text-slate-800">{cardText}</p>
              </button>
            );
          })
        )}
      </fieldset>
    </aside>
  );
}
