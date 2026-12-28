import type { ReactNode } from "react";

export type IconName =
  | "undo"
  | "redo"
  | "brush"
  | "heading"
  | "alignLeft"
  | "alignCenter"
  | "alignRight"
  | "bulletList"
  | "orderedList"
  | "table"
  | "rowPlus"
  | "rowMinus"
  | "eraser"
  | "floatBox"
  | "sectionBreak"
  | "orientation"
  | "pageNumber"
  | "totalPages"
  | "header"
  | "footer"
  | "comment"
  | "bookmark"
  | "hideMargin"
  | "lock"
  | "shield"
  | "lab"
  | "help"
  | "plus"
  | "folderOpen"
  | "save"
  | "importFile"
  | "exportFile"
  | "trash"
  | "globe"
  | "grid"
  | "close";

const PATHS: Record<IconName, ReactNode> = {
  undo: (
    <>
      <path d="M6 3.2 2.8 6.4 6 9.6" />
      <path d="M2.8 6.4h6.4a3.4 3.4 0 0 1 0 6.8H5.4" />
    </>
  ),
  redo: (
    <>
      <path d="M10 3.2l3.2 3.2L10 9.6" />
      <path d="M13.2 6.4H6.8a3.4 3.4 0 0 0 0 6.8h3.8" />
    </>
  ),
  brush: (
    <>
      <path d="M10.6 2.8l2.6 2.6-5.6 5.6-3.4.8.8-3.4z" />
      <path d="M3.2 13.4c1.2-.2 2-.7 2.6-1.4" />
    </>
  ),
  heading: (
    <>
      <path d="M3.2 3.4v9.2M8.8 3.4v9.2M3.2 8h5.6" />
      <path d="M11.2 6.2h2.6v6.4h-2.6" />
    </>
  ),
  alignLeft: (
    <>
      <path d="M2.6 3.4h10.8M2.6 8h6.8M2.6 12.6h10.8" />
    </>
  ),
  alignCenter: (
    <>
      <path d="M2.6 3.4h10.8M4.6 8h6.8M2.6 12.6h10.8" />
    </>
  ),
  alignRight: (
    <>
      <path d="M2.6 3.4h10.8M6.6 8h6.8M2.6 12.6h10.8" />
    </>
  ),
  bulletList: (
    <>
      <circle cx="3.2" cy="4.2" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="3.2" cy="8" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="3.2" cy="11.8" r="0.9" fill="currentColor" stroke="none" />
      <path d="M6 4.2h7.4M6 8h7.4M6 11.8h7.4" />
    </>
  ),
  orderedList: (
    <>
      <path d="M6 4.2h7.4M6 8h7.4M6 11.8h7.4" />
      <path d="M2.6 3.2h1.2v2.2M2.4 7.2c.2-.4.6-.6 1-.6.6 0 1 .4 1 .9 0 .8-1.2 1.2-2 2.1h2.1M2.4 11h1.4a.9.9 0 0 1 0 1.8H2.6" />
    </>
  ),
  table: (
    <>
      <rect x="2.4" y="3" width="11.2" height="10" rx="1" />
      <path d="M2.4 6.4h11.2M2.4 9.8h11.2M6.4 3v10M10 3v10" />
    </>
  ),
  rowPlus: (
    <>
      <rect x="2.4" y="2.8" width="8.4" height="10.4" rx="1" />
      <path d="M2.4 6.2h8.4M2.4 9.6h8.4M13 8.4v4.4M10.8 10.6h4.4" />
    </>
  ),
  rowMinus: (
    <>
      <rect x="2.4" y="2.8" width="8.4" height="10.4" rx="1" />
      <path d="M2.4 6.2h8.4M2.4 9.6h8.4M10.8 12.4h4.4" />
    </>
  ),
  eraser: (
    <>
      <path d="M6.4 12.8H13M3 9.4l4.6-4.6a1.4 1.4 0 0 1 2 0l2.2 2.2a1.4 1.4 0 0 1 0 2L8.4 12.8H5.8z" />
      <path d="M6 6.4l4 4" />
    </>
  ),
  floatBox: (
    <>
      <rect x="7.6" y="2.8" width="5.8" height="4.6" rx="0.8" />
      <path d="M2.6 3.4h3.4M2.6 6h3.4M2.6 10.4h11M2.6 12.8h11M7.6 8.8v0" />
    </>
  ),
  sectionBreak: (
    <>
      <rect x="2.6" y="2.6" width="6" height="5" rx="0.8" />
      <rect x="7" y="8.4" width="6.4" height="5" rx="0.8" />
      <path d="M2.6 10.6h2" />
    </>
  ),
  orientation: (
    <>
      <rect x="3" y="2.6" width="5.4" height="7.4" rx="0.8" />
      <rect x="7.6" y="6.8" width="5.8" height="6.4" rx="0.8" />
    </>
  ),
  pageNumber: (
    <>
      <rect x="3.4" y="2.4" width="9.2" height="11.2" rx="1" />
      <path d="M5.8 6.2h4.4M8 6.2v4.2M5.6 10.4h4.8" />
    </>
  ),
  totalPages: (
    <>
      <rect x="2.4" y="4.6" width="8" height="9" rx="1" />
      <path d="M5.4 2.8h7.2a1 1 0 0 1 1 1v7.4" />
      <path d="M4.8 8.2h3.2M6.4 8.2v3.4M4.8 11.6h3.2" />
    </>
  ),
  header: (
    <>
      <rect x="2.6" y="2.6" width="10.8" height="10.8" rx="1" />
      <path d="M2.6 6h10.8" />
      <path d="M4.8 4.3h3.2" />
    </>
  ),
  footer: (
    <>
      <rect x="2.6" y="2.6" width="10.8" height="10.8" rx="1" />
      <path d="M2.6 10h10.8" />
      <path d="M4.8 11.7h3.2" />
    </>
  ),
  comment: (
    <>
      <path d="M2.6 3.6a1 1 0 0 1 1-1h8.8a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H6.8L4 13.2v-2.4H3.6a1 1 0 0 1-1-1z" />
      <path d="M5.2 6h5.6M5.2 8.2h3.6" />
    </>
  ),
  bookmark: (
    <>
      <path d="M4 2.8h8v10.8l-4-2.8-4 2.8z" />
    </>
  ),
  hideMargin: (
    <>
      <rect x="2.6" y="2.6" width="10.8" height="10.8" rx="1" />
      <path d="M4.6 6.2l1.6 1.8-1.6 1.8M11.4 6.2L9.8 8l1.6 1.8" />
      <path d="M8 5.4v5.2" />
    </>
  ),
  lock: (
    <>
      <rect x="3.4" y="7.2" width="9.2" height="6.4" rx="1.2" />
      <path d="M5.4 7.2V5.4a2.6 2.6 0 0 1 5.2 0v1.8" />
      <path d="M8 9.8v1.6" />
    </>
  ),
  shield: (
    <>
      <path d="M8 2.4l5 2v3.8c0 2.6-1.8 4.6-5 5.4-3.2-.8-5-2.8-5-5.4V4.4z" />
      <path d="M5.8 8l1.6 1.6L10.4 6.6" />
    </>
  ),
  lab: (
    <>
      <circle cx="8" cy="8" r="1.6" />
      <ellipse cx="8" cy="8" rx="5.8" ry="2.6" transform="rotate(-28 8 8)" />
      <circle cx="12.8" cy="4.2" r="0.8" fill="currentColor" stroke="none" />
    </>
  ),
  help: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M6.2 6.2a1.9 1.9 0 1 1 2.9 1.6c-.6.4-1.1.8-1.1 1.6" />
      <circle cx="8" cy="11.6" r="0.7" fill="currentColor" stroke="none" />
    </>
  ),
  plus: <path d="M8 3.2v9.6M3.2 8h9.6" />,
  folderOpen: (
    <>
      <path d="M2.4 4.4a1 1 0 0 1 1-1h3.2l1.4 1.6h4.6a1 1 0 0 1 1 1v5.6a1 1 0 0 1-1 1h-9.2a1 1 0 0 1-1-1z" />
      <path d="M2.4 6.6h11.2" />
    </>
  ),
  save: (
    <>
      <path d="M3.2 2.8h8l2 2v8.4H3.2z" />
      <path d="M5.4 2.8v3.4h4V2.8M5.4 13.2V9.4h5.2v3.8" />
    </>
  ),
  importFile: (
    <>
      <path d="M8 2.6v7.2M5.4 7.2L8 9.8l2.6-2.6" />
      <path d="M2.8 11v2.2h10.4V11" />
    </>
  ),
  exportFile: (
    <>
      <path d="M8 9.8V2.6M5.4 5.2L8 2.6l2.6 2.6" />
      <path d="M2.8 11v2.2h10.4V11" />
    </>
  ),
  trash: (
    <>
      <path d="M3.4 4.6h9.2M6 4.6V3.2h4v1.4M4.6 4.6l.6 8.6h5.6l.6-8.6" />
    </>
  ),
  globe: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M2.6 8h10.8M8 2.4c2 1.8 2 9.4 0 11.2M8 2.4c-2 1.8-2 9.4 0 11.2" />
    </>
  ),
  grid: (
    <>
      <rect x="2.6" y="2.6" width="4.6" height="4.6" rx="0.8" />
      <rect x="8.8" y="2.6" width="4.6" height="4.6" rx="0.8" />
      <rect x="2.6" y="8.8" width="4.6" height="4.6" rx="0.8" />
      <rect x="8.8" y="8.8" width="4.6" height="4.6" rx="0.8" />
    </>
  ),
  close: <path d="M3.6 3.6l8.8 8.8M12.4 3.6l-8.8 8.8" />,
};

export function Icon({
  name,
  className,
}: {
  readonly name: IconName;
  readonly className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ?? "shrink-0"}
    >
      {PATHS[name]}
    </svg>
  );
}
