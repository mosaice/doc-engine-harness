import {
  type AnnotationTable,
  createAtom,
  createDocument,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  DEFAULT_SECTION_PROPS,
  type DocumentNode,
} from "../src/l0-model/index.ts";
import { build65Page167FloatCorpus, type HeaderFooterCatalog } from "../src/l8-layout/index.ts";

export type TemplateId =
  "blank" | "report" | "bidi_annotations" | "editorial_float" | "stress_167_floats";

export interface EditorTemplatePreset {
  readonly id: TemplateId;
  readonly label: string;
  readonly labelZh: string;
  readonly doc: DocumentNode;
  readonly annotations: AnnotationTable;
  readonly subflows: HeaderFooterCatalog;
}

function makeBlankTemplate(): EditorTemplatePreset {
  return {
    id: "blank",
    label: "Blank Document",
    labelZh: "空白文档",
    doc: createDocument([createParagraph([createText("")])]),
    annotations: [],
    subflows: { sections: [{}] },
  };
}

function makePagedReportTemplate(): EditorTemplatePreset {
  const headerSec0 = createDocument([
    createParagraph([
      createText("DocEngine Presentation Report  |  Page "),
      createAtom("page_number"),
      createText(" of "),
      createAtom("num_pages"),
    ]),
  ]);
  const footerSec0 = createDocument([
    createParagraph([createText("Section 1 — Portrait Overview (Auto-Paginated)")]),
  ]);
  const headerSec1 = createDocument([
    createParagraph([
      createText("Landscape Appendix  |  Page "),
      createAtom("page_number"),
      createText(" / "),
      createAtom("num_pages"),
    ]),
  ]);

  const headerRow = createTableRow(
    [
      createTableCell([createParagraph([createText("Metric", ["bold"])])], { colSpan: 1 }),
      createTableCell([createParagraph([createText("Q1 Target", ["bold"])])], { colSpan: 1 }),
      createTableCell([createParagraph([createText("Status", ["bold"])])], { colSpan: 1 }),
    ],
    { isHeader: true },
  );

  const dataRows = Array.from({ length: 24 }, (_, idx) => {
    const label = `KPI Row ${idx + 1}`;
    const isMerged = idx === 0;
    if (isMerged) {
      return createTableRow([
        createTableCell([createParagraph([createText("Merged Group", ["bold"])])], { rowSpan: 2 }),
        createTableCell([createParagraph([createText(`${label} — 99.4%`)])]),
        createTableCell([createParagraph([createText("On Track")])]),
      ]);
    }
    if (idx === 1) {
      return createTableRow([
        createTableCell([createParagraph([createText(`${label} — 1.2ms p95`)])]),
        createTableCell([createParagraph([createText("Healthy")])]),
      ]);
    }
    return createTableRow([
      createTableCell([createParagraph([createText(label)])]),
      createTableCell([createParagraph([createText(`${92 + (idx % 8)}.0%`)])]),
      createTableCell([createParagraph([createText(idx % 3 === 0 ? "Review" : "Pass")])]),
    ]);
  });

  const doc = createDocument(
    [
      createParagraph([createText("Quarterly Architecture Summary", ["bold"])], {
        outlineLevel: 1,
      }),
      createParagraph([
        createText(
          "This template demonstrates two orientation sections (Portrait + Landscape), repeating table headers across page boundaries, merged 2D cells, and live {PAGE}/{NUMPAGES} header/footer subflows.",
        ),
      ]),
      createParagraph([createText("Key Performance Metrics", ["bold"])], { outlineLevel: 2 }),
      createTable([headerRow, ...dataRows]),
      createParagraph([createText("End of Section 1 — Partition Break Below")], {
        sectionProps: { ...DEFAULT_SECTION_PROPS },
      }),
      createParagraph([createText("Landscape Appendix", ["bold"])], { outlineLevel: 1 }),
      createParagraph([
        createText(
          "Section 2 uses landscape dimensions with an independent header subflow. Double-click the top or bottom margin band on any page to edit headers and footers directly.",
        ),
      ]),
    ],
    {
      sectionProps: {
        ...DEFAULT_SECTION_PROPS,
        orientation: "landscape",
        pageWidth: 842,
        pageHeight: 595,
      },
    },
  );

  return {
    id: "report",
    label: "Paged Report: Cross-Page Merged Grid & Subflows",
    labelZh: "分页报告 · 跨页表格与页眉页脚",
    doc,
    annotations: [],
    subflows: {
      sections: [
        {
          slots: {
            "header:default": headerSec0,
            "footer:default": footerSec0,
          },
        },
        {
          linkToPrevious: { "header:default": false, "footer:default": true },
          slots: {
            "header:default": headerSec1,
          },
        },
      ],
    },
  };
}

function makeBidiAnnotationsTemplate(): EditorTemplatePreset {
  const doc = createDocument([
    createParagraph([createText("Mixed Script, Floating Layout & Annotations", ["bold"])], {
      outlineLevel: 1,
    }),
    createParagraph([
      createText("中文排版与 English mixed script with RTL: "),
      createText("مرحبا بالعالم שלום עולם"),
      createAtom("comment_ref", { commentId: "c_bidi_1" }),
      createText(" — use Left/Right arrows to step visually across script boundaries."),
    ]),
    createParagraph([createText("Checklist", ["bold"])], { outlineLevel: 2 }),
    createParagraph([createText("Click any highlighted range to inspect comments or bookmarks.")], {
      listNumId: 1,
    }),
    createParagraph([createText("Double-click a word or triple-click a paragraph to select.")], {
      listNumId: 1,
    }),
    createParagraph([createText("Floating obstacle anchor paragraph")], {
      floatingObstacles: [
        {
          id: "float_card_1",
          width: 150,
          height: 92,
          offsetY: 16,
        },
      ],
    }),
    createParagraph([
      createText(
        "Text wraps deterministically around the anchored floating obstacle box while keeping incremental layout reuse intact on distant pages.",
      ),
    ]),
  ]);

  const annotations: AnnotationTable = [
    {
      id: "c_bidi_1",
      kind: "comment",
      start: 48,
      end: 109,
      startAssoc: 1,
      endAssoc: -1,
      text: "Verify visual caret order across CJK + Latin + RTL runs.",
    },
    {
      id: "b_sec_1",
      kind: "bookmark",
      start: 48,
      end: 82,
      startAssoc: 1,
      endAssoc: -1,
      text: "mixed_script_anchor",
    },
  ];

  return {
    id: "bidi_annotations",
    label: "BiDi Mixed Script, Floating Wrap & Annotations",
    labelZh: "中英混排 · 环绕图框与批注",
    doc,
    annotations,
    subflows: { sections: [{}] },
  };
}

function makeEditorialFloatTemplate(): EditorTemplatePreset {
  const header = createDocument([
    createParagraph([
      createText("Editorial Magazine Layout  ·  Page "),
      createAtom("page_number"),
      createText(" of "),
      createAtom("num_pages"),
    ]),
  ]);

  const doc = createDocument([
    createParagraph([createText("Editorial Feature: Incremental Paged Layout", ["bold"])], {
      outlineLevel: 1,
    }),
    createParagraph(
      [
        createText(
          "Modern paged document engines decouple immutable document trees from dual-tree physical page layouts. ",
        ),
        createAtom("comment_ref", { commentId: "c_editorial_1" }),
        createText(
          "Floating callout boxes anchor to paragraphs while surrounding lines carve deterministic horizontal exclusion bands.",
        ),
      ],
      {
        floatingObstacles: [
          {
            id: "editorial_callout_1",
            width: 170,
            height: 104,
            offsetY: 12,
          },
        ],
      },
    ),
    createParagraph([
      createText(
        "Because every page carries a self-contained BreakToken and structural reference identity, edits on page 1 trigger early-exit convergence on page 2 and beyond without re-measuring downstream paragraphs.",
      ),
    ]),
    createParagraph([createText("Design Highlights", ["bold"])], { outlineLevel: 2 }),
    createParagraph([createText("Deterministic line-wrap around floating obstacles.")], {
      listNumId: 1,
    }),
    createParagraph([createText("Dynamic {PAGE}/{NUMPAGES} fields inside header subflows.")], {
      listNumId: 1,
    }),
    createParagraph([createText("Comment and bookmark ranges preserved across edits.")], {
      listNumId: 1,
    }),
  ]);

  const annotations: AnnotationTable = [
    {
      id: "c_editorial_1",
      kind: "comment",
      start: 48,
      end: 132,
      startAssoc: 1,
      endAssoc: -1,
      text: "Check text wrap margin around floating callout box.",
    },
  ];

  return {
    id: "editorial_float",
    label: "Editorial Float: Callout Wrap & Dynamic Header",
    labelZh: "杂志图文混排 · 环绕图框与动态页眉",
    doc,
    annotations,
    subflows: {
      sections: [
        {
          slots: {
            "header:default": header,
          },
        },
      ],
    },
  };
}

function makeStressTemplate(): EditorTemplatePreset {
  return {
    id: "stress_167_floats",
    label: "167-Float Stress Corpus (~88–109 Pages Reflow Test)",
    labelZh: "167 浮图压力文档（约 88 页长文档）",
    doc: build65Page167FloatCorpus(),
    annotations: [],
    subflows: { sections: [{}] },
  };
}

export function buildTemplatePreset(id: TemplateId): EditorTemplatePreset {
  switch (id) {
    case "blank":
      return makeBlankTemplate();
    case "report":
      return makePagedReportTemplate();
    case "bidi_annotations":
      return makeBidiAnnotationsTemplate();
    case "editorial_float":
      return makeEditorialFloatTemplate();
    case "stress_167_floats":
      return makeStressTemplate();
  }
}

export interface TemplatePresetSummary {
  readonly id: TemplateId;
  readonly label: string;
  readonly labelZh: string;
}

export const TEMPLATE_PRESETS: ReadonlyArray<TemplatePresetSummary> = [
  { id: "blank", label: "Blank Document", labelZh: "空白文档" },
  {
    id: "report",
    label: "Paged Report: Cross-Page Merged Grid & Subflows",
    labelZh: "分页报告 · 跨页表格与页眉页脚",
  },
  {
    id: "bidi_annotations",
    label: "BiDi Mixed Script, Floating Wrap & Annotations",
    labelZh: "中英混排 · 环绕图框与批注",
  },
  {
    id: "editorial_float",
    label: "Editorial Float: Callout Wrap & Dynamic Header",
    labelZh: "杂志图文混排 · 环绕图框与动态页眉",
  },
  {
    id: "stress_167_floats",
    label: "167-Float Stress Corpus (~88–109 Pages Reflow Test)",
    labelZh: "167 浮图压力文档（约 88 页长文档）",
  },
];
