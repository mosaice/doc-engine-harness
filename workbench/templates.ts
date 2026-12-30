import {
  type AnnotationTable,
  type BlockNode,
  createAtom,
  createDocument,
  createParagraph,
  createSectionBreak,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  DEFAULT_SECTION_PROPS,
  type DocumentNode,
  type InlineNode,
  nodeSize,
} from "../src/l0-model/index.ts";
import type { HeaderFooterCatalog } from "../src/l8-layout/index.ts";
import { build65Page167FloatCorpus } from "../tests/perf/perf-harness.ts";
import type { Locale } from "./i18n.ts";

export type TemplateId =
  "blank" | "report" | "bilingual" | "editorial_float" | "stress_167_floats" | "all_elements";

export interface EditorTemplatePreset {
  readonly id: TemplateId;
  readonly label: string;
  readonly labelZh: string;
  readonly doc: DocumentNode;
  readonly annotations: AnnotationTable;
  readonly subflows: HeaderFooterCatalog;
}

export interface TemplatePresetSummary {
  readonly id: TemplateId;
  readonly label: string;
  readonly labelZh: string;
}

export const TEMPLATE_PRESETS: ReadonlyArray<TemplatePresetSummary> = [
  {
    id: "report",
    label: "Overview & 9-Layer Architecture",
    labelZh: "项目总览与九层架构",
  },
  {
    id: "editorial_float",
    label: "Layout Design & Float Wrap",
    labelZh: "排版设计与浮图环绕",
  },
  {
    id: "bilingual",
    label: "Bilingual CJK & Typography",
    labelZh: "中英混排与国际标准",
  },
  {
    id: "stress_167_floats",
    label: "88-Page 167-Float Benchmark",
    labelZh: "88 页 167 浮图性能压测",
  },
  {
    id: "all_elements",
    label: "All-Elements Interactive Showcase",
    labelZh: "全量元素交互示例",
  },
  {
    id: "blank",
    label: "Blank Document",
    labelZh: "空白文档",
  },
];

/**
 * Finds the exact flat token range [start, end] of a text span inside a top-level paragraph block.
 * Avoids hand-counted offsets that drift when localized copy changes length.
 */
function findParagraphRange(
  doc: DocumentNode,
  paragraphIndex: number,
  substring: string,
): { start: number; end: number } {
  let offset = 0;
  for (let i = 0; i < doc.children.length; i += 1) {
    const block = doc.children[i]!;
    if (i === paragraphIndex && block.kind === "paragraph") {
      let innerOffset = offset + 1;
      for (const inline of block.children) {
        if (inline.kind === "text") {
          const hit = inline.text.indexOf(substring);
          if (hit >= 0) {
            return { start: innerOffset + hit, end: innerOffset + hit + substring.length };
          }
        }
        innerOffset += nodeSize(inline);
      }
      // Fallback to first text span inside the paragraph if substring was not matched
      const fallbackStart = offset + 1;
      const fallbackEnd = offset + nodeSize(block) - 1;
      return { start: fallbackStart, end: Math.max(fallbackStart + 1, fallbackEnd) };
    }
    offset += nodeSize(block);
  }
  return { start: 1, end: 2 };
}

function makePagedHeader(prefix: string, zh: boolean): DocumentNode {
  return createDocument([
    createParagraph([
      createText(prefix),
      createAtom("page_number"),
      createText(zh ? " / " : " of "),
      createAtom("num_pages"),
      createText(zh ? " 页" : ""),
    ]),
  ]);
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

function makeOverviewReportTemplate(locale: Locale): EditorTemplatePreset {
  const zh = locale === "zh";

  const headerSec0 = makePagedHeader(
    zh ? "DocEngine 项目总览  |  第 " : "DocEngine Project Overview  |  Page ",
    zh,
  );
  const footerSec0 = createDocument([
    createParagraph([
      createText(
        zh
          ? "DocEngine 实时示例 — 页脚由第 1 节沿用（linkToPrevious）"
          : "DocEngine Live Specimen — Footer inherited from Section 1 (linkToPrevious)",
      ),
    ]),
  ]);
  const headerSec1 = makePagedHeader(
    zh ? "横向附录 · 工程质量与验证门禁  |  第 " : "Landscape Appendix · Quality Gates  |  Page ",
    zh,
  );

  const layerHeaderRow = createTableRow(
    [
      createTableCell([createParagraph([createText(zh ? "架构层" : "Layer", ["bold"])])], {
        colSpan: 1,
        widthPct: 22,
      }),
      createTableCell([createParagraph([createText(zh ? "模块路径" : "Module Path", ["bold"])])], {
        colSpan: 1,
        widthPct: 28,
      }),
      createTableCell(
        [createParagraph([createText(zh ? "核心职责与不变量" : "Core Responsibility", ["bold"])])],
        { colSpan: 1, widthPct: 50 },
      ),
    ],
    { isHeader: true },
  );

  const layerRowsZh: ReadonlyArray<readonly [string, string, string]> = [
    ["L0 文档模型", "src/l0-model/", "不可变树、原生 section_break 与参数化 Mark"],
    ["L1 输入管道", "src/l1-input/", "IME 隔离、剪贴板与格式刷"],
    ["L2 选区门禁", "src/l2-selection/", "CanonicalSelection 与唯一写入口"],
    ["L3 命令链", "src/l3-commands/", "命令路由与只读状态快照"],
    ["L4 仲裁收尾", "src/l4-arbitration/", "准入校验与两阶段封存事务"],
    ["L5 代数步骤", "src/l5-step/", "Replace/Attr/Mark/Annotation 原语"],
    ["L6 历史回溯", "src/l6-history/", "逆步骤撤销与只读时间旅行"],
    ["L7 实时协同", "src/l7-collab/", "OT 重排、选择性撤销与沙箱"],
    ["L8 物理排版", "src/l8-layout/", "BreakToken 分页与 === 早退复用"],
    ["L9 纯视图层", "src/l9-view/", "空白裁剪与只读工具栏视图"],
    ["规范真源", "spec/*.json", "元素、批注与拒绝码唯一数据表"],
    ["编解码与传输", "src/adapters/", "JSON/MD/HTML 与多标签主从同步"],
    ["宿主与工作台", "host/ + workbench/", "薄宿主 HiDPI 虚拟画布（禁止影子内核）与双模式界面"],
    ["架构守卫", "depcruise + AST", "DAG 无环、L0-L8 纯净与防越权"],
  ];

  const layerRowsEn: ReadonlyArray<readonly [string, string, string]> = [
    ["L0 Model", "src/l0-model/", "Immutable tree, section_break & parameterized marks"],
    ["L1 Input", "src/l1-input/", "IME bridge, clipboard & format painter"],
    ["L2 Selection", "src/l2-selection/", "CanonicalSelection sole write gate"],
    ["L3 Commands", "src/l3-commands/", "Command chains & state snapshot"],
    ["L4 Arbitration", "src/l4-arbitration/", "Admission & 2-stage sealTransaction"],
    ["L5 Step", "src/l5-step/", "Replace/Attr/Mark/Annotation steps"],
    ["L6 History", "src/l6-history/", "Inverse-step undo & time-travel log"],
    ["L7 Collab", "src/l7-collab/", "OT rebase, selective undo, sandbox"],
    ["L8 Layout", "src/l8-layout/", "BreakToken paging & === early exit"],
    ["L9 View", "src/l9-view/", "Whitespace crop & read-only toolbar VM"],
    ["Spec Source", "spec/*.json", "Single source of truth for rules"],
    ["Adapters", "src/adapters/", "JSON/MD/HTML codecs & multi-tab sync"],
    ["Host & UI", "host/ + workbench/", "Thin host HiDPI canvas (no shadow kernel) & dual-mode UI"],
    ["Arch Guards", "depcruise + AST", "DAG acyclic, L0-L8 pure, no bypasses"],
  ];

  const layerRows = zh ? layerRowsZh : layerRowsEn;
  const dataRows = layerRows.map(([layer, modPath, desc], idx) => {
    if (idx === 0) {
      return createTableRow([
        createTableCell(
          [createParagraph([createText(zh ? "核心代数层" : "Core Model", ["bold"])])],
          {
            rowSpan: 2,
            widthPct: 22,
          },
        ),
        createTableCell([createParagraph([createText(modPath)])], { widthPct: 28 }),
        createTableCell([createParagraph([createText(`${layer}${zh ? "：" : ": "}${desc}`)])], {
          widthPct: 50,
        }),
      ]);
    }
    if (idx === 1) {
      return createTableRow([
        createTableCell([createParagraph([createText(modPath)])], { widthPct: 28 }),
        createTableCell([createParagraph([createText(`${layer}${zh ? "：" : ": "}${desc}`)])], {
          widthPct: 50,
        }),
      ]);
    }
    return createTableRow([
      createTableCell([createParagraph([createText(layer, ["bold"])])], { widthPct: 22 }),
      createTableCell([createParagraph([createText(modPath)])], { widthPct: 28 }),
      createTableCell([createParagraph([createText(desc)])], { widthPct: 50 }),
    ]);
  });

  // Wide landscape verification appendix table (Section 2, Page 3)
  const verifyHeaderRow = createTableRow(
    [
      createTableCell([createParagraph([createText(zh ? "验证命令" : "Command", ["bold"])])], {
        widthPct: 38,
      }),
      createTableCell([createParagraph([createText(zh ? "覆盖范围" : "Scope", ["bold"])])], {
        widthPct: 44,
      }),
      createTableCell([createParagraph([createText(zh ? "通过门槛" : "Threshold", ["bold"])])], {
        widthPct: 18,
      }),
    ],
    { isHeader: true },
  );

  const verifyRowsData: ReadonlyArray<readonly [string, string, string]> = zh
    ? [
        ["node scripts/check-no-lore.ts", "文档去黑话与 E2E 禁用固定等待扫描", "0 违规"],
        ["pnpm run test:arch", "dependency-cruiser DAG 与 AST 架构红线守卫", "0 违规"],
        ["pnpm exec vitest run", "单元测试、对抗用例、属性测试与协同仿真", "全部通过"],
        [
          "pnpm exec playwright test --retries=0",
          "真实 Chromium 像素墨迹、坐标点击、协同与双语验收",
          "0 重试 / 0 报错",
        ],
        [
          "REQUIRE_DV=1 node scripts/gate.ts --force deep",
          "完整深层门禁：含 Stryker 变异测试与 dv 重复代码扫描",
          "Stryker >= 80%",
        ],
        ["pnpm exec vite build", "工作台生产构建产物校验", "exit 0"],
      ]
    : [
        [
          "node scripts/check-no-lore.ts",
          "Docs jargon check and banned E2E waitForTimeout scan",
          "0 violations",
        ],
        [
          "pnpm run test:arch",
          "dependency-cruiser DAG & AST architectural redline checks",
          "0 violations",
        ],
        [
          "pnpm exec vitest run",
          "Unit, adversarial, fast-check PBT, and multi-peer DST suites",
          "All pass",
        ],
        [
          "pnpm exec playwright test --retries=0",
          "Real Chromium ink pixels, click probe, collab & i18n E2E",
          "0 retries / 0 errs",
        ],
        [
          "REQUIRE_DV=1 node scripts/gate.ts --force deep",
          "Full deep gate incl. Stryker mutation & dv clone scan",
          "Stryker >= 80%",
        ],
        ["pnpm exec vite build", "Production bundle build check", "exit 0"],
      ];

  const verifyDataRows = verifyRowsData.map(([cmd, scope, threshold]) =>
    createTableRow([
      createTableCell([createParagraph([createText(cmd)])], { widthPct: 38 }),
      createTableCell([createParagraph([createText(scope)])], { widthPct: 44 }),
      createTableCell([createParagraph([createText(threshold, ["bold"])])], { widthPct: 18 }),
    ]),
  );

  const doc = createDocument(
    [
      createParagraph(
        [createText(zh ? "项目总览与九层架构" : "Overview & 9-Layer Architecture", ["bold"])],
        { outlineLevel: 1 },
      ),
      createParagraph([
        createText(
          zh
            ? "DocEngine 是一套运行在浏览器中的多页分页文档引擎。与直接依赖 contenteditable 的编辑器不同，它把不可变文档树、原生 section_break 分节、参数化 Mark、选区门禁、两阶段封存与物理分页拆成"
            : "DocEngine is a browser-based multi-page paged document engine. Instead of contenteditable, it separates immutable state, native section_break blocks, parameterized marks, selection gating, 2-stage sealing, and pagination into a ",
        ),
        createText(zh ? "九层单向流水线" : "nine-layer pipeline", [
          "bold",
          { type: "text_color", attrs: { color: "#1d4ed8" } },
        ]),
        createText(
          zh
            ? "，由薄宿主 host/ 承载画布并受编译期 DAG 守卫。你现在看到的这份文档本身就是可编辑的实时示例，可以直接打字、排版或切换顶部模板。"
            : " rendered by a thin host/ shell and guarded at compile time. This document is live and editable—type directly, format text, or switch templates in the top bar.",
        ),
      ]),
      createParagraph([
        createText(
          zh
            ? "你可以立刻尝试：点击任意文字输入并按 Ctrl/⌘+Z 撤销；用工具栏设置"
            : "Try right here: click any text to edit and press Ctrl/⌘+Z to undo; apply ",
        ),
        createText(zh ? "文字颜色" : "Text Color", [
          { type: "text_color", attrs: { color: "#1d4ed8" } },
        ]),
        createText(
          zh
            ? "或双击页眉页脚进入子流编辑；在右上角切换「中文 / EN」同步切换语言；或点击顶部「架构透视」查看分页复用热力图与双画布协同。"
            : " from the toolbar or double-click headers/footers to edit subflows; toggle 中文 / EN in the top bar; or open Architecture Lab for the reuse heatmap and OT Lab.",
        ),
      ]),
      createParagraph(
        [
          createText(zh ? "九层内核架构与核心能力" : "9-Layer Architecture & Core Capabilities", [
            "bold",
          ]),
        ],
        { outlineLevel: 2 },
      ),
      createTable([layerHeaderRow, ...dataRows]),
      createParagraph([
        createText(
          zh
            ? "第 1 节结束 — 以下分节符切换至横向附录页面"
            : "End of Section 1 — Landscape Appendix Follows",
        ),
      ]),
      createSectionBreak({
        ...DEFAULT_SECTION_PROPS,
        orientation: "landscape",
        pageWidth: 842,
        pageHeight: 595,
      }),
      createParagraph(
        [
          createText(zh ? "工程质量与验证附录" : "Engineering Quality & Verification Appendix", [
            "bold",
          ]),
        ],
        { outlineLevel: 1 },
      ),
      createParagraph([
        createText(
          zh
            ? "本节采用横向纸张（842×595pt）与独立页眉子流，汇总仓库真实可复现的验证命令与门槛。跳过 Playwright、Stryker 或 dv 克隆扫描时，gate.ts 会返回非零 UNVERIFIED 而不会伪造通过。"
            : "Landscape section (842×595pt) with its own header subflow listing exact verification commands. Skipping Playwright, Stryker, or dv exits non-zero as UNVERIFIED.",
        ),
      ]),
      createTable([verifyHeaderRow, ...verifyDataRows]),
      createParagraph([
        createText(
          zh
            ? "交互导览：切换到「架构透视 → 实时透视」可查看每次击键的 L4 准入与 L5 原子步骤；切换到「双画布协同演练」可乱序投递同步包并演练「仅撤销 Peer A」的选择性撤销；在编辑器中点击右上角「帮助」可随时查阅快捷键与诊断包路径。"
            : "Open Architecture Lab → Live X-Ray for L4/L5 steps, Dual-Canvas OT Lab for out-of-order sync and selective undo, or Help for shortcuts.",
        ),
      ]),
    ],
    {
      sectionProps: { ...DEFAULT_SECTION_PROPS },
    },
  );

  return {
    id: "report",
    label: "Overview & 9-Layer Architecture",
    labelZh: "项目总览与九层架构",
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

function makeEditorialFloatTemplate(locale: Locale): EditorTemplatePreset {
  const zh = locale === "zh";
  const header = makePagedHeader(
    zh ? "DocEngine 排版设计与浮图环绕  ·  第 " : "DocEngine Layout & Float Wrap  ·  Page ",
    zh,
  );

  const commentTarget = zh
    ? "正文会自动绕开右侧浮动排斥区域并重新计算断行。"
    : "body text carves horizontal exclusion bands around the floating obstacle and reflows deterministically.";

  const doc = createDocument([
    createParagraph(
      [createText(zh ? "排版设计与浮图环绕" : "Layout Design & Float Wrap", ["bold"])],
      { outlineLevel: 1 },
    ),
    createParagraph(
      [
        createText(
          zh
            ? "现代分页引擎把不可变文档树与物理页面树彻底分离。右侧是一个真实可拖动的浮动图框，"
            : "Modern paged engines decouple the immutable document tree from the dual-tree physical page layout. The box on the right is a live draggable float—",
        ),
        createAtom("comment_ref", { commentId: "c_editorial_1" }),
        createText(commentTarget),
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
        zh
          ? "因为每一页都携带独立的 BreakToken 与结构化引用标识，在第 1 页修改文字或拖动浮图时，第 2 页及后续未受影响的页面会直接复用上一帧对象引用（=== 早退收敛），无需重新测量整篇长文档。"
          : "Because every page carries a self-contained BreakToken and structural reference identity, edits or float drags on Page 1 trigger early-exit convergence (=== reuse) on Page 2 and beyond without re-measuring downstream paragraphs.",
      ),
    ]),
    createParagraph(
      [createText(zh ? "浮图交互与排版要点" : "Float Interaction & Layout Highlights", ["bold"])],
      { outlineLevel: 2 },
    ),
    createParagraph(
      [
        createText(
          zh
            ? "点击浮图选中并显示尺寸 HUD；直接拖动调整垂直偏移，按 Esc 取消选中。"
            : "Click the float to select it and show the dimension HUD; drag to move, press Esc to deselect.",
        ),
      ],
      { listNumId: 1 },
    ),
    createParagraph(
      [
        createText(
          zh
            ? "每次拖动都封存为 L5 原子步骤，按 Ctrl/⌘+Z 可一步精确撤销回原位置。"
            : "Every drag commits as an L5 atomic step, so Ctrl/⌘+Z restores the previous position in one undo step.",
        ),
      ],
      { listNumId: 1 },
    ),
    createParagraph(
      [
        createText(
          zh
            ? "在「架构透视 → 实时透视」开启「浮图排斥区域」叠加层，可直接观察排斥矩形边界。"
            : "Enable Float Obstacles in Architecture Lab → Live X-Ray to inspect the exact exclusion bounds.",
        ),
      ],
      { listNumId: 1 },
    ),
  ]);

  const range = findParagraphRange(doc, 1, commentTarget);
  const annotations: AnnotationTable = [
    {
      id: "c_editorial_1",
      kind: "comment",
      start: range.start,
      end: range.end,
      startAssoc: 1,
      endAssoc: -1,
      text: zh
        ? "拖动右侧浮图，观察正文围绕排斥边界实时重排并检查撤销。"
        : "Drag the floating box and verify text wraps around its exclusion band with single-step undo.",
    },
  ];

  return {
    id: "editorial_float",
    label: "Layout Design & Float Wrap",
    labelZh: "排版设计与浮图环绕",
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

function makeBilingualTemplate(locale: Locale): EditorTemplatePreset {
  const zh = locale === "zh";
  const rtlPhrase = "مرحبا بالعالم שלום עולם";
  const doc = createDocument([
    createParagraph(
      [createText(zh ? "中英混排与国际标准" : "Bilingual CJK & Typography", ["bold"])],
      { outlineLevel: 1 },
    ),
    createParagraph([
      createText(
        zh
          ? "中文排版与 English mixed script，以及从右到左脚本："
          : "CJK 中文混排 with English mixed script and RTL runs: ",
      ),
      createText(rtlPhrase),
      createAtom("comment_ref", { commentId: "c_bidi_1" }),
      createText(
        zh
          ? " — 使用左右方向键可按视觉顺序跨越不同书写方向。"
          : " — press Left/Right arrows to step visually across script boundaries.",
      ),
    ]),
    createParagraph(
      [
        createText(zh ? "核心排版与互操作能力" : "Core Typography & Interop Capabilities", [
          "bold",
        ]),
      ],
      { outlineLevel: 2 },
    ),
    createParagraph(
      [
        createText(
          zh
            ? "行盒度量与 CJK 断行：真实浏览器使用 CanvasTextMeasurer 按比例测量中英文字符宽度。"
            : "Line-box metrics & CJK wrap: real browsers measure proportional glyph widths via CanvasTextMeasurer.",
        ),
      ],
      { listNumId: 1 },
    ),
    createParagraph(
      [
        createText(
          zh
            ? "IME 组合输入隔离：隐藏 textarea 代理在 compositionend 前隔离候选词，不污染撤销栈与协同流。"
            : "IME composition bridge: a hidden textarea proxy isolates pre-edit candidates until compositionend.",
        ),
      ],
      { listNumId: 1 },
    ),
    createParagraph(
      [
        createText(
          zh
            ? "双向 AST 编解码：内置 .docjson（CanonicalJsonCodec）、GFM Markdown 与经过 XSS 净化的 HTML 剪贴板编解码器。"
            : "Bidirectional AST codecs: built-in .docjson, GFM Markdown, and XSS-sanitized HTML clipboard codecs.",
        ),
      ],
      { listNumId: 1 },
    ),
    createParagraph(
      [
        createText(
          zh
            ? "无障碍语义与双语界面：全部按钮具备清晰标签、aria 状态与实时中英切换（本地存储持久化）。"
            : "Accessibility & bilingual UI: clear labels, ARIA states, and instant zh/EN switching persisted locally.",
        ),
      ],
      { listNumId: 1 },
    ),
    createParagraph(
      [
        createText(
          zh
            ? "在下方锚定段落旁放置了一个环绕图框，用于验证混排断行在浮图排斥下的稳定性。"
            : "A floating wrap box is anchored below to verify mixed-script line breaking around exclusion zones.",
        ),
      ],
      {
        floatingObstacles: [
          {
            id: "float_card_1",
            width: 150,
            height: 92,
            offsetY: 16,
          },
        ],
      },
    ),
  ]);

  const rtlRange = findParagraphRange(doc, 1, rtlPhrase);
  const annotations: AnnotationTable = [
    {
      id: "c_bidi_1",
      kind: "comment",
      start: rtlRange.start,
      end: rtlRange.end,
      startAssoc: 1,
      endAssoc: -1,
      text: zh
        ? "核验 CJK + Latin + RTL 混排区段内的视觉光标顺序与选区边界。"
        : "Verify visual caret order and selection boundaries across CJK + Latin + RTL runs.",
    },
    {
      id: "b_sec_1",
      kind: "bookmark",
      start: rtlRange.start,
      end: rtlRange.end,
      startAssoc: 1,
      endAssoc: -1,
      text: zh ? "混排锚点_bidi" : "mixed_script_anchor",
    },
  ];

  return {
    id: "bilingual",
    label: "Bilingual CJK & Typography",
    labelZh: "中英混排与国际标准",
    doc,
    annotations,
    subflows: { sections: [{}] },
  };
}

/**
 * Transforms the canonical 167-float stress skeleton (`build65Page167FloatCorpus`) so every block
 * keeps the exact same IDs, 167 floating obstacles, tables, section breaks, and ~88-page Chromium
 * pagination footprint while replacing corporate filler copy with real DocEngine benchmark notes.
 */
function makeStressTemplate(locale: Locale): EditorTemplatePreset {
  const zh = locale === "zh";
  const base = build65Page167FloatCorpus();

  const noteEn =
    "Incremental pagination preserves object identity across untouched pages using a bounded 7-canvas virtual pool and === early-exit reuse. ";
  const noteZhLong =
    "增量分页依托有界虚拟画布池与 === 早退复用机制，保持未变更页面的对象引用不变，在单帧预算内完成局部重排。";
  const noteZhShort =
    "增量分页依托有界虚拟画布池与 === 早退复用机制，保持未变更页面的对象引用不变，在帧预算内完成局部重排。";

  const pickRepeatedNote = (idx: number): string => {
    if (!zh) return noteEn.repeat(4);
    return idx % 2 === 0 ? `${noteZhLong} `.repeat(4) : `${noteZhShort} `.repeat(4);
  };

  const mappedBlocks: BlockNode[] = base.children.map((block, idx) => {
    if (block.kind === "paragraph") {
      if (idx === 0) {
        return createParagraph(
          [
            createText(
              zh
                ? "88 页 167 浮图性能压测 — 增量早退收敛基准"
                : "88-Page 167-Float Benchmark — Incremental Reuse",
              ["bold"],
              "corpus_p0_t",
            ),
          ],
          block.attrs,
          block.id,
        );
      }
      if (block.children.length === 0) {
        return block;
      }
      const inlines: InlineNode[] = block.children.map((inline) => {
        if (inline.kind !== "text") return inline;
        if (inline.text.startsWith("Section Entry ")) {
          return createText(
            inline.text.replace("Section Entry ", zh ? "基准段落 " : "Benchmark Entry "),
            inline.marks,
            inline.id,
          );
        }
        if (inline.text.startsWith("BiDi Sample ")) {
          const prefix = inline.text.split("—")[0] ?? `BiDi ${idx}`;
          return createText(`${prefix}— ${pickRepeatedNote(idx)}`, inline.marks, inline.id);
        }
        if (inline.text.startsWith("Paragraph ")) {
          const head = inline.text.split(":")[0] ?? `Paragraph ${idx}`;
          const label = zh
            ? head.replace("Paragraph ", "压测段落 ")
            : head.replace("Paragraph ", "Bench Block ");
          return createText(`${label}: ${pickRepeatedNote(idx)}`, inline.marks, inline.id);
        }
        if (inline.text.includes("Deterministic pagination preserves")) {
          return createText(pickRepeatedNote(idx), inline.marks, inline.id);
        }
        if (inline.text.startsWith("Appendix Anchor Block ")) {
          return createText(
            inline.text
              .replace("Appendix Anchor Block ", zh ? "附录浮图锚点 " : "Appendix Float Anchor ")
              .replace(
                "Deterministic pagination preserves exact object identity across untouched blocks so incremental reflow finishes within interactive frame budgets. ",
                zh ? noteZhLong : noteEn,
              ),
            inline.marks,
            inline.id,
          );
        }
        return inline;
      });
      return createParagraph(inlines, block.attrs, block.id);
    }

    if (block.kind === "table") {
      const nextRows = block.children.map((row, rIdx) => {
        const nextCells = row.children.map((cell, cIdx) => {
          const nextParas = cell.children.map((p) => {
            if (p.kind !== "paragraph") return p;
            const nextInlines = p.children.map((inline) => {
              if (inline.kind !== "text") return inline;
              if (rIdx === 0 && cIdx === 0) {
                return createText(zh ? "基准维度" : "Dimension", inline.marks, inline.id);
              }
              if (rIdx === 0 && cIdx === 1) {
                return createText(
                  zh ? "跨页与早退指标" : "Pagination & Reuse",
                  inline.marks,
                  inline.id,
                );
              }
              if (rIdx === 1 && cIdx === 0) {
                return createText(
                  zh ? "虚拟画布池" : "Canvas Pool (rowSpan=2)",
                  inline.marks,
                  inline.id,
                );
              }
              return inline;
            });
            return createParagraph(nextInlines, p.attrs, p.id);
          });
          return createTableCell(nextParas, cell.attrs, cell.id);
        });
        return createTableRow(nextCells, row.attrs, row.id);
      });
      return createTable(nextRows, block.attrs, block.id);
    }

    return block;
  });

  const stressDoc = createDocument(mappedBlocks, base.attrs, base.id);

  return {
    id: "stress_167_floats",
    label: "88-Page 167-Float Benchmark",
    labelZh: "88 页 167 浮图性能压测",
    doc: stressDoc,
    annotations: [],
    subflows: { sections: [{}] },
  };
}

function makeAllElementsTemplate(locale: Locale): EditorTemplatePreset {
  const zh = locale === "zh";

  const header = makePagedHeader(
    zh ? "DocEngine 全量元素示例  |  第 " : "DocEngine All-Elements Showcase  |  Page ",
    zh,
  );
  const footer = createDocument([
    createParagraph([
      createText(
        zh
          ? "页脚子流：双击此处可独立编辑页眉或页脚"
          : "Footer subflow: double-click here to edit headers or footers",
      ),
    ]),
  ]);

  const tableHeader = createTableRow(
    [
      createTableCell([createParagraph([createText(zh ? "元素类型" : "Element", ["bold"])])], {
        widthPct: 30,
      }),
      createTableCell([createParagraph([createText(zh ? "渲染状态" : "Rendering", ["bold"])])], {
        widthPct: 40,
      }),
      createTableCell(
        [createParagraph([createText(zh ? "可交互方式" : "Interaction", ["bold"])])],
        {
          widthPct: 30,
        },
      ),
    ],
    { isHeader: true },
  );

  const tableRows = (
    zh
      ? [
          ["标题与段落", "H1 / H2 / 正文行高与对齐", "点击输入与切换对齐"],
          ["行内样式", "加粗、斜体、下划线、文字颜色（参数化 Mark）", "Ctrl/⌘+B/I/U 与色板"],
          ["结构化表格", "重复表头与 rowSpan 合并", "单元格增删行"],
          ["浮图与动态域", "排斥环绕框与页码自动域", "拖拽浮图与二次退格"],
        ]
      : [
          ["Headings & Text", "H1 / H2 / body metrics & alignment", "Type & change alignment"],
          [
            "Inline Marks",
            "Bold, italic, underline, text color (parameterized mark)",
            "Ctrl/⌘+B/I/U, Color",
          ],
          ["Structured Table", "Repeating header & rowSpan merge", "Insert/delete rows"],
          ["Float & Fields", "Wrap box & auto page fields", "Drag float & 2-step delete"],
        ]
  ).map(([col0, col1, col2], idx) =>
    createTableRow([
      createTableCell([createParagraph([createText(col0!, idx === 0 ? ["bold"] : [])])], {
        widthPct: 30,
      }),
      createTableCell([createParagraph([createText(col1!)])], { widthPct: 40 }),
      createTableCell([createParagraph([createText(col2!)])], { widthPct: 30 }),
    ]),
  );

  const commentTarget = zh ? "预置批注与书签高亮区段" : "pre-populated comment and bookmark range";

  const doc = createDocument([
    createParagraph(
      [createText(zh ? "全量元素交互示例" : "All-Elements Interactive Showcase", ["bold"])],
      { outlineLevel: 1 },
    ),
    createParagraph([
      createText(zh ? "本示例在一页内集中展示：" : "Core elements: "),
      createText(zh ? "加粗" : "Bold", ["bold"]),
      createText(" / "),
      createText(zh ? "斜体" : "Italic", ["italic"]),
      createText(" / "),
      createText(zh ? "下划线" : "Underline", ["underline"]),
      createText(" / "),
      createText(zh ? "文字颜色" : "Text Color", [
        { type: "text_color", attrs: { color: "#dc2626" } },
      ]),
      createText(zh ? "，以及 " : ", plus a "),
      createAtom("comment_ref", { commentId: "c_all_1" }),
      createText(commentTarget),
      createText(zh ? "。当前页码：" : ". Current page: "),
      createAtom("page_number"),
      createText(" / "),
      createAtom("num_pages"),
      createText(zh ? "。" : "."),
    ]),
    createParagraph([createText(zh ? "对齐与列表" : "Alignment & Lists", ["bold"])], {
      outlineLevel: 2,
    }),
    createParagraph([createText(zh ? "左对齐段落（默认）" : "Left-aligned paragraph (default)")], {
      align: "left",
    }),
    createParagraph([createText(zh ? "居中对齐段落" : "Center-aligned paragraph")], {
      align: "center",
    }),
    createParagraph([createText(zh ? "右对齐段落" : "Right-aligned paragraph")], {
      align: "right",
    }),
    createParagraph(
      [
        createText(
          zh ? "无序列表项一：支持 Enter 连续新建" : "Bullet item 1: press Enter to continue",
        ),
      ],
      {
        listNumId: 1,
      },
    ),
    createParagraph(
      [createText(zh ? "无序列表项二：支持格式刷复制样式" : "Bullet item 2: try Format Painter")],
      {
        listNumId: 1,
      },
    ),
    createParagraph([createText(zh ? "浮图环绕示例" : "Floating Wrap Box", ["bold"])], {
      outlineLevel: 2,
    }),
    createParagraph(
      [
        createText(
          zh
            ? "右侧的浮动图框可直接选中并拖动；正文会根据排斥矩形自动缩短每行宽度并绕开图框区域。这里保留足够的多行说明文字，确保图框底部完整落在本段排斥范围内，不会与下方的「结构化表格」标题或表头发生重叠。按 Ctrl/⌘+Z 可一步撤销拖动。"
            : "Select and drag the floating box on the right; body lines shrink around its exclusion band and reflow deterministically. These extra wrap lines keep the float completely inside this paragraph so it clears cleanly above the Structured Table heading and header cells below. Press Ctrl/⌘+Z to undo any drag.",
        ),
      ],
      {
        floatingObstacles: [
          {
            id: "all_elements_float_1",
            width: 156,
            height: 64,
            offsetY: 0,
          },
        ],
      },
    ),
    createParagraph([createText(zh ? "结构化表格" : "Structured Table", ["bold"])], {
      outlineLevel: 2,
    }),
    createTable([tableHeader, ...tableRows]),
  ]);

  const annRange = findParagraphRange(doc, 1, commentTarget);
  const annotations: AnnotationTable = [
    {
      id: "c_all_1",
      kind: "comment",
      start: annRange.start,
      end: annRange.end,
      startAssoc: 1,
      endAssoc: -1,
      text: zh
        ? "示例批注：在右上角「批注」面板点击本卡片即可跳回此位置。"
        : "Sample comment: open the Comments panel and click this card to jump back.",
    },
    {
      id: "b_all_1",
      kind: "bookmark",
      start: annRange.start,
      end: annRange.end,
      startAssoc: 1,
      endAssoc: -1,
      text: zh ? "示例书签_all_elements" : "bookmark_all_elements",
    },
  ];

  return {
    id: "all_elements",
    label: "All-Elements Interactive Showcase",
    labelZh: "全量元素交互示例",
    doc,
    annotations,
    subflows: {
      sections: [
        {
          slots: {
            "header:default": header,
            "footer:default": footer,
          },
        },
      ],
    },
  };
}

export function buildTemplatePreset(id: TemplateId, locale: Locale = "zh"): EditorTemplatePreset {
  switch (id) {
    case "blank":
      return makeBlankTemplate();
    case "report":
      return makeOverviewReportTemplate(locale);
    case "bilingual":
      return makeBilingualTemplate(locale);
    case "editorial_float":
      return makeEditorialFloatTemplate(locale);
    case "stress_167_floats":
      return makeStressTemplate(locale);
    case "all_elements":
      return makeAllElementsTemplate(locale);
  }
}

export function buildOtLabPresetDocument(
  presetId: "concurrent_format_and_insert" | "concurrent_edit_selective_undo",
): DocumentNode {
  if (presetId === "concurrent_format_and_insert") {
    return createDocument([
      createParagraph([createText("Concurrent OT Convergence Lab", ["bold"])], { outlineLevel: 1 }),
      createParagraph([
        createText(
          "Collaborative OT converges concurrent formatting and text edits cleanly across peers.",
        ),
      ]),
    ]);
  }
  return createDocument([
    createParagraph([createText("Selective Collaborative Undo Lab", ["bold"])], {
      outlineLevel: 1,
    }),
    createParagraph([createText("Shared Document — Peer A and Peer B edit concurrently.")]),
  ]);
}
