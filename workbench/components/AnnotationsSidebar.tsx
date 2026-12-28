import { annotationCardTestId, TEST_IDS } from "../../host/index.ts";
import type { AnnotationEntry } from "../../src/l0-model/index.ts";
import { preventBlur } from "./prevent-blur.ts";

export interface AnnotationsSidebarProps {
  readonly annotations: readonly AnnotationEntry[];
  readonly onSelectAnnotation: (entry: AnnotationEntry) => void;
  readonly onClose: () => void;
}

export function AnnotationsSidebar(props: AnnotationsSidebarProps) {
  return (
    <aside
      data-testid={TEST_IDS.annotationsPanel}
      className="flex w-72 shrink-0 flex-col border-l border-slate-200 bg-white shadow-xs"
    >
      <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-bold tracking-wide text-slate-800 uppercase">Annotations</h2>
          <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
            {props.annotations.length}
          </span>
        </div>
        <button
          type="button"
          onMouseDown={preventBlur}
          onClick={props.onClose}
          className="rounded border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
        >
          Close
        </button>
      </div>

      <div
        data-testid={TEST_IDS.annotationsList}
        className="doc-scroll flex-1 space-y-2 overflow-y-auto p-3"
      >
        {props.annotations.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
            No comments or bookmarks yet. Select text and click <strong>+ Comment</strong> or{" "}
            <strong>+ Bookmark</strong>.
          </p>
        ) : (
          props.annotations.map((entry) => {
            const isComment = entry.kind === "comment";
            return (
              <button
                key={entry.id}
                type="button"
                data-testid={annotationCardTestId(entry.id)}
                onMouseDown={preventBlur}
                onClick={() => props.onSelectAnnotation(entry)}
                className={`block w-full rounded-lg border p-2.5 text-left transition-colors cursor-pointer ${
                  isComment
                    ? "border-amber-200 bg-amber-50/60 hover:bg-amber-50"
                    : "border-sky-200 bg-sky-50/60 hover:bg-sky-50"
                }`}
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                      isComment ? "bg-amber-200/80 text-amber-900" : "bg-sky-200/80 text-sky-900"
                    }`}
                  >
                    {entry.kind}
                  </span>
                  <span className="font-mono text-[10px] text-slate-500">
                    [{entry.start}..{entry.end}]
                  </span>
                </div>
                <p className="text-xs font-medium text-slate-800">
                  {entry.text && entry.text.length > 0 ? entry.text : entry.id}
                </p>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
