import { useEffect, useRef } from "react";
import type { MountedDocumentEditor } from "../../host/index.ts";
import { TEST_IDS } from "../../host/index.ts";
import { preventBlur } from "./prevent-blur.ts";

export interface EditorViewportProps {
  readonly mountContainerRef: React.RefObject<HTMLDivElement | null>;
  readonly editor: MountedDocumentEditor | null;
  readonly activeZone: string;
  readonly caretStatusText: string;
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

  useEffect(() => {
    if (props.inlineAnnotationKind !== null) {
      annotationInputRef.current?.focus();
    }
  }, [props.inlineAnnotationKind]);

  return (
    <section className="relative flex min-w-0 flex-1 flex-col bg-slate-200/75">
      {/* Contextual Header/Footer Subflow Banner */}
      {props.subflowInfo !== null && (
        <div
          data-testid={TEST_IDS.subflowBanner}
          className="flex items-center justify-between gap-3 border-b border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs text-indigo-900"
        >
          <div className="flex items-center gap-2 font-medium">
            <span className="rounded bg-indigo-600 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">
              Subflow
            </span>
            <span>
              Editing Section {props.subflowInfo.sectionIndex + 1}{" "}
              {props.subflowInfo.kind === "header" ? "Header" : "Footer"}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {props.subflowInfo.sectionIndex > 0 && (
              <button
                type="button"
                data-testid={TEST_IDS.btnInheritPrev}
                onMouseDown={preventBlur}
                onClick={props.onToggleInheritPrevious}
                className="rounded border border-indigo-300 bg-white px-2 py-0.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
              >
                Inherit Previous: {props.subflowInfo.inherited ? "ON" : "OFF"}
              </button>
            )}
            <button
              type="button"
              data-testid={TEST_IDS.btnExitSubflow}
              onMouseDown={preventBlur}
              onClick={props.onExitSubflow}
              className="rounded bg-indigo-600 px-2.5 py-0.5 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
            >
              Exit to Body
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
          <span className="font-semibold text-amber-900">
            {props.inlineAnnotationKind === "comment" ? "Add Comment" : "Add Bookmark"}
          </span>
          <input
            ref={annotationInputRef}
            data-testid={TEST_IDS.inlineAnnotationInput}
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
                ? "Type comment note..."
                : "Type bookmark name..."
            }
            className="flex-1 rounded border border-amber-300 bg-white px-2 py-1 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
          />
          <button
            type="button"
            data-testid={TEST_IDS.inlineAnnotationConfirm}
            onMouseDown={preventBlur}
            onClick={props.onConfirmInlineAnnotation}
            className="rounded bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer"
          >
            Save
          </button>
          <button
            type="button"
            data-testid={TEST_IDS.inlineAnnotationCancel}
            onMouseDown={preventBlur}
            onClick={props.onCancelInlineAnnotation}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Viewport Status Bar */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200/90 bg-slate-100/90 px-3 py-1 text-[11px] text-slate-600">
        <div className="flex items-center gap-2">
          <span
            data-testid={TEST_IDS.zoneIndicator}
            className={`rounded-full px-2 py-0.5 font-semibold ${
              props.activeZone === "body"
                ? "bg-slate-200 text-slate-700"
                : "bg-indigo-100 text-indigo-700"
            }`}
          >
            {props.activeZone === "body"
              ? "Body"
              : props.activeZone === "header"
                ? "Header Subflow"
                : "Footer Subflow"}
          </span>

          {props.selectedFloatInfo !== null && (
            <span
              data-testid={TEST_IDS.floatSelectionHud}
              className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 font-mono text-[11px] font-medium text-sky-800"
            >
              Float #{props.selectedFloatInfo.id} · {props.selectedFloatInfo.width}×
              {props.selectedFloatInfo.height}px (offsetY: {props.selectedFloatInfo.offsetY}px)
            </span>
          )}
        </div>

        <span data-testid={TEST_IDS.caretStatus} className="font-mono text-[11px] text-slate-600">
          {props.caretStatusText}
        </span>
      </div>

      {/* Scrollable Paged Canvas Stage */}
      <div
        ref={props.mountContainerRef}
        data-testid={TEST_IDS.editorStage}
        className="doc-scroll relative flex-1 overflow-auto p-6"
      />
    </section>
  );
}
