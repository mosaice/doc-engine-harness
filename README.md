# doc-engine-harness

**A Word-grade paged presentation document engine, pluggable codec/transport SDK, interactive visual Architecture Lab, and self-verifying Harness.**

Built on a **9-layer runtime pipeline × compile-time acyclic hourglass DAG** with zero third-party runtime dependencies in the core (`src/l0-model` through `src/l9-view`), `doc-engine-harness` separates immutable algebraic document state, deterministic layout pagination, pure view projection, and browser host bindings behind strict compiler-enforced boundaries.

---

## 0. 快速开始 / 界面入口导览 / 验证入口（中英双语）

### 这是什么 / What is this

**中文**：多页分页文档引擎 v0.1（React 工作台 + 虚拟化多画布 + 九层内核）。在浏览器里像 Word / Google Docs 一样写长文档，并附带「架构透视」可视化实验室与全套验收命令。界面默认中文，可在顶部栏右上角一键切换 `中文 / EN`（选择记在 `localStorage`，刷新后保留）。

**English**: A multi-page paged document engine v0.1 (React workbench + virtualized canvases + 9-layer kernel). Write long documents in the browser like Word / Google Docs, with a visual Architecture Lab and a full verification suite. The UI defaults to Chinese and switches instantly between `中文 / EN` from the top-right of the top bar (choice persisted in `localStorage`).

```sh
pnpm install
pnpm dev        # 打开终端显示的本地地址（默认 http://localhost:5179）即可使用；第一次打开先点右上角「帮助」按钮（英文界面为「Help」）
```

### 三步上手 / Three steps to start

| 步骤 Step | 中文 | English |
| --- | --- | --- |
| 1 | 在中间白纸区域直接打字：支持中文输入法、鼠标拖选、Shift 扩选、`Ctrl/⌘+A` 全选、`Ctrl/⌘+Z` 撤销。 | Click the white page and type; supports CJK IME, mouse drag selection, Shift extend, `Ctrl/⌘+A`, `Ctrl/⌘+Z`. |
| 2 | 试试顶部工具栏：加粗 / 标题 1 / 插入表格 / 环绕图框；双击页面顶部或底部空白边缘编辑页眉页脚。每个按钮悬停都有中文解释。 | Try the toolbar: Bold / Heading 1 / Insert Table / Floating Wrap Box; double-click the top or bottom page margin for headers and footers. Hover every button for an explanation. |
| 3 | 把「模板」切到「88 页 167 浮图性能压测」滚动长文档；再打开一个标签页体验多标签实时协同；点「架构透视」看九层内核实时运行。 | Switch Template to “88-Page 167-Float Benchmark” and scroll; open a second tab for live sync; click “Architecture Lab” to watch the 9-layer engine live. |

### 界面入口导览 / UI entry guide

| 区域 / Area | 中文入口 | English entry | 说明 / Notes |
| --- | --- | --- | --- |
| 顶部栏左 / Top left | 品牌 + `模板` 下拉（项目总览与九层架构 / 排版设计与浮图环绕 / 中英混排与国际标准 / 88 页 167 浮图性能压测 / 全量元素交互示例 / 空白文档） | Brand + `Template` select (Overview & 9-Layer Architecture / Layout Design & Float Wrap / Bilingual CJK & Typography / 88-Page 167-Float Benchmark / All-Elements Interactive Showcase / Blank Document) | 切换模板会替换当前文档内容；切换 `中文 / EN` 会同步切换界面与文档语言 |
| 顶部栏中 / Top center | `编辑文档` \| `架构透视` 分段开关 | `Edit Document` \| `Architecture Lab` | 编辑模式用于写作；「架构透视」用于实时观察内核与验收演示 |
| 顶部栏右 / Top right | `新建`、`打开`（.docjson）、`保存`（.docjson）、`导入 MD`、`导出 MD`、清除草稿、`批注 (N)`、协同状态胶囊（`协同中 · 主标签/跟随标签` 或 `独立模式`）、`中文 / EN`、`帮助` | `New`, `Open` (.docjson), `Save` (.docjson), `Import MD`, `Export MD`, Clear Draft, `Comments (N)`, sync pill (`Live · Leader/Follower` or `Standalone`), `中文 / EN`, `Help` | 协同胶囊悬停解释 Leader/Follower 与独立模式；`帮助` 打开「帮助 / 快速上手」弹层 |
| 工具栏分组 / Toolbar groups | 历史 / 剪贴板 · 文字样式 · 段落 · 插入 · 表格 · 插入 · 图框 / 分节 · 动态域 · 页码 · 页眉 / 页脚 · 审阅与视图 · 验收 / 开发 | History / Clipboard · Text Style · Paragraph · Insert · Table · Insert · Float / Section · Dynamic Fields · Header / Footer · Review & View · Acceptance / Developer | 每组有组名与分隔线；按钮均带图标 + 中文短标签 + 悬停解释（含快捷键与禁用原因） |
| 状态栏 / Status bar | `正文` / `页眉编辑中` / `页脚编辑中`、新手提示（可点 `知道了` 关闭，关闭后刷新不再出现）、`第 X/Y 页`（悬停显示光标字符位置） | Body / Editing Header / Editing Footer, onboarding hint (dismiss with button, stays hidden after reload), `Page X/Y` (hover shows the caret character position) | 新手提示放在状态栏里，不遮挡画布、不改变页面几何 |
| 架构透视 / Architecture Lab | `实时透视` 与 `双画布协同演练` 两个子视图 | `Live X-Ray` and `Dual-Canvas OT Lab` | 右侧/中间面板标题与控件均已改为中文直白名称，均带悬停解释 |

### 特殊能力入口对照（悬停 / 帮助弹层同步显示）

| 工具栏入口 | 点了会发生什么 | 试一下 |
| --- | --- | --- |
| `环绕图框` | 在页面正文旁插入可拖拽的浮动图形框，正文自动环绕排版；可拖动并一键撤销 | 选中段落 → 点「环绕图框」→ 在白纸上拖动它 |
| `插入分节符` / `切换横/竖版` | 把文档分成多个「节」，每节可拥有独立的纸张方向与页眉页脚 | 点「插入分节符」另起一节，再点「切换横/竖版」 |
| `当前页码 {PAGE}` / `总页数 {NUMPAGES}` | 插入自动更新的页码/总页数字段；整体字段，退格需按两次以防误删 | 进入「编辑页眉」后插入，看每页页眉同步更新 |
| `隐藏空白页边` | 压缩非末页多余的空白页边距（页眉、页脚也会暂时收起），只影响显示不改正文 | 打开「88 页 167 浮图性能压测」后开关对比 |
| `只读模式` | 整篇文档禁止编辑，适合演示或评审；再点一次恢复 | 开启后在正文打字，会看到只读提示 |
| `结构保护`（修订守卫） | 拦截分节、表格行增删等结构性改动，正文仍可改 | 开启后点「插入表格」或「删除当前行」看中文拒绝原因 |
| `添加批注` / `添加书签` | 给选中文字加批注或书签；右上角「批注」显示计数，面板可点击跳回原文 | 选中文字 → 添加批注 → 在右侧面板点卡片跳回 |
| 协同状态胶囊 | 同一浏览器第二个标签页打开同一地址即可实时协同；主标签排序广播，跟随标签自动同步 | 点胶囊确认开启 → 新标签页打开同一地址 → 任意一边打字 |
| `格式刷` | 把光标放在带格式文字上（或选中它）再点格式刷，然后拖选目标文字：单击一次、双击锁定连续刷（再点或 Esc 取消） | 把一段文字加粗 → 把光标放进这段 → 点格式刷 → 拖选另一段 |

### 验证入口 / Verification entry

| 命令 / Command | 作用 / What it proves | 结果看哪里 / Where to read |
| --- | --- | --- |
| `pnpm exec playwright test` | 真实 Chromium 端到端验收（合成像素墨迹、点击坐标、协同、文件往返、界面分组/悬停提示/帮助弹层/双语切换），0 重试 0 报错 | 终端输出；失败时生成 `test-results/agent-diagnostics/<用例名>/report.json` 与 `failure-tab-0.png` |
| `REQUIRE_DV=1 node scripts/gate.ts --force deep` | 全量门禁：Biome / 类型检查 / 依赖与架构守卫 / 单测 / 性质测试 / Playwright / Stryker 变异 / 重复代码扫描 | 终端逐步输出，最后一行 `GATE PASSED`；跳过任何步骤会返回非零 UNVERIFIED |
| `node scripts/check-no-lore.ts` | 文档去黑话与 E2E 禁用固定等待校验 | 终端 `OK [check-no-lore]` |
| `pnpm exec vite build` | 生产构建 | `dist/` 目录 |

界面内入口：顶部栏右上角 **`帮助`** 打开精简的「快捷键与验证参考」弹层（常用快捷键、验证命令与诊断路径；项目简介、九层架构与各能力交互说明已直接写在默认加载的文档中）。弹层默认关闭，冷启动界面保持干净；切换 `中文 / EN` 后界面、弹层与当前文档内容同步切换语言。

### 操作指引（逐步点击路径）/ Walkthrough

1. 中文：冷启动 → 状态栏可见新手提示（可点 `知道了` 关闭）→ 悬停任意工具栏按钮可看到浮层提示 → 点右上角 `帮助` 查看快捷键与验证命令 → 按 `Esc` 或 `关闭` 收起。
2. 英文：点击右上角 `EN` → 顶部栏、工具栏分组/按钮、悬停提示、`帮助` 弹层、`架构透视` 面板全部切换为英文（`document.documentElement.lang = "en"`，并写入 `localStorage`）→ 点击 `中文` 切回中文。
3. 架构透视：点顶部 `架构透视` → 右侧展示「实时透视检查器 / 分页复用热力图（===）/ 事务窄腰检查器（L4 → L5）/ 历史快照回溯（只读）」，顶部子视图切到「双画布协同演练」查看「在途同步包队列 / 重排记录（OT）」。

---

## 1. What This Repository Delivers

### A. Paged Presentation Editor v0.1 (`Editor Mode`)

Run `pnpm dev` to launch the full paged document editor directly in your browser:

- **Virtualized Multi-Page HiDPI Canvas Pool**: Renders long multi-page documents (the `stress_167_floats` corpus paginates to **88 pages** under the real-browser proportional `CanvasTextMeasurer`, and **109 pages** under the deterministic Node benchmark measurer) using a bounded pool of HiDPI (`dpr=2`) `<canvas>` elements (`<= 10` mounted canvases in DOM, clamped to `3..10`, each within hardware texture limits) instead of allocating one canvas per page or a single giant backing buffer.
- **2D Cross-Page Tables with `rowSpan`/`colSpan` & Repeated Headers**: Pure-function `BreakToken` pagination splits multi-page tables across page boundaries while projecting read-only repeating header slices onto continuation pages.
- **Multi-Section Portrait / Landscape Layouts**: Section boundaries (`preserve-left` paragraph split) carry independent page dimensions, orientation, and margins; empty section-boundary carriers collapse out of line height and list numbering.
- **Isolated Header / Footer Subflows**: Double-click any page's top or bottom margin band to enter an isolated header/footer editing session with `linkToPrevious` inheritance and live `{PAGE}` / `{NUMPAGES}` convergence.
- **Draggable Floating Wrap Obstacles**: Insert and drag floating boxes with live text-wrap reflow and single-step `Mod+Z` undo.
- **Dynamic `{PAGE}` / `{NUMPAGES}` Pills with Two-Step Delete Guard**: Modeled as `1`-token immutable atoms so caret placement cannot enter computed text; Backspace selects the pill on the first press and deletes it cleanly on the second.
- **Cross-Block / Cross-Cell Annotations & Bookmarks**: Versioned `AnnotationTable` intervals paired with reversible `AnnotationStep` operations and four-step cell-clear settlement so cross-cell deletion never leaves dangling endpoints.
- **CJK IME Composition & Rich HTML / Markdown Clipboard**: Hidden `<textarea>` proxy isolates IME pre-edit composition from history/collab until `compositionend`; five-stage clipboard staging supports `.docjson`, sanitized HTML (`parse5`), and GFM Markdown (`remark-parse` / `remark-stringify`) with magic-byte resource checks and 20 MB caps.
- **Zero-Backend Multi-Tab Real-Time OT Sync & Selective Undo**: Open two or more tabs on the same URL to collaborate live via `BroadcastChannel` + Web Locks leader election, late-join `SNAPSHOT` catch-up, automatic leader failover, and local selective undo that never reverts remote collaborators' edits.

### B. Interactive Visual `Architecture Lab`

Switch the top-bar toggle to **Architecture Lab** to inspect the engine internals live while editing:

1. **Docked X-Ray Inspector (`arch-view-xray`)**:
   - **L4 / L5 Narrow-Waist Inspector**: Inspect every sealed transaction's `L4` admission & 3-stage `sealTransaction` summary alongside its algebraic `L5` steps (`ReplaceStep`, `AttrStep`, `MarkStep`, `AnnotationStep`).
   - **`PageBox ===` Early-Exit Convergence Heatmap**: Load the `stress_167_floats` corpus (88 pages real-browser proportional measurement / 109 pages under the Node deterministic benchmark) and type on Page 1 to watch Page 1 reflow while suffix pages short-circuit with `===` reference reuse; click any heatmap cell to jump straight to that page.
   - **Canvas Layout Overlays**: Toggle 5 live geometric overlays (`showPageReuseBadges`, `showLineBoxes`, `showFloatObstacles`, `showDynamicAtoms`, `showSubflowRegions`) directly on the paged canvas.
   - **Read-Only L6 Step Time-Travel**: Scrub backward and forward through the inverse-step delta log with zero full-tree cloning; edits are blocked while scrubbing and resume seamlessly when returning to live.
2. **Side-by-Side Dual-Canvas OT Flight-Queue Lab (`arch-view-dual-ot`)**:
   - Trigger deterministic conflict presets (`concurrent_format_and_insert`, `concurrent_edit_selective_undo`), inspect queued in-flight packets, deliver packets out of order or flush all, inspect the OT rebase diff log, and verify selective undo convergence across Peer A and Peer B.

---

## 2. Architecture Topology: 9-Layer Runtime Loop × Acyclic Hourglass DAG

Runtime data flows in a unidirectional loop (`L1 → L2/L3 → L4 → L5 → L6/L7/L8 → L9`), while compile-time module imports are locked into an **acyclic hourglass DAG** enforced by [`.dependency-cruiser.cjs`](.dependency-cruiser.cjs):

```mermaid
flowchart BT
    SPEC["spec/*.json<br/>Single Source of Truth: Elements · Markers · Commands & Denials"] --> L0["src/l0-model<br/>Immutable Tree · Flat Token Addressing · Versioned AnnotationTable"]
    L0 --> L5["src/l5-step<br/>Narrow Algebraic Waist: Replace / Attr / Mark / AnnotationStep + StepMap"]
    L0 --> L2["src/l2-selection<br/>ResolvedPos · Branded CanonicalSelection · commitSelectionWrite Gate"]
    L5 --> L2

    L2 --> L6["src/l6-history<br/>Inverse-Step Stack · Coalescing Identity · Collaborative Selective Undo"]
    L5 --> L6
    L2 --> L7["src/l7-collab<br/>Authoritative OT Rebase · Structural Invariant Gate"]
    L5 --> L7

    L2 --> L4["src/l4-arbitration<br/>Command Admission · 3-Stage Bounded sealTransaction"]
    L5 --> L4
    L4 --> L3["src/l3-commands<br/>Command Chains · routeSelectionRemoval · CommandStateSnapshot"]

    L0 --> L8["src/l8-layout<br/>BreakToken Dual-Tree Pagination · Float Warm-Start · PageBox === Early Exit"]
    L5 --> L8

    L8 --> L9["src/l9-view<br/>PageViewPlacement Whitespace Crop · paintFormOf · Read-Only Toolbar VM"]
    L3 -.->|"Read-only contracts.ts only"| L9

    L8 --> L1["src/l1-input<br/>Pointer+hitTest · IME Isolation · 5-Stage Clipboard · Format Painter"]
    L3 --> L1
    L6 --> L1
    L7 --> L1
    L9 --> L1
```

Key architectural invariants:
- **`L5` is a pure algebraic waist**: Depends only on `L0`; knows nothing about selections, commands, layout, or DOM.
- **`L6` (History) and `L7` (Collab) cannot import `L3` or `L4`**: Undo and remote OT replay are structurally prevented from re-running local business admission or section sealing.
- **`L9` (View) cannot import `L0`, `L2`, `L4`, or `L5`**: UI components consume only `LayoutSnapshot` and `CommandStateSnapshot`.

---

## 3. Pluggable Extension Architecture

### Embed the Editor (`mountEditor`)

```ts
import { mountEditor } from "./host/index.ts";
import { createDocument, createParagraph, createText } from "./src/l0-model/index.ts";

const editor = mountEditor(document.getElementById("editor-root")!, {
  initialDoc: createDocument([createParagraph([createText("Hello, paged world.")])]),
  clientId: "client-local-1",
  onChange: () => {
    const states = editor.getCommandStates();
    // Drive any framework toolbar strictly from CommandStateSnapshot
    console.log("Bold enabled:", states.toggle_bold.enabled);
  },
});
```

### Implement a Custom `DocumentCodec<TRaw>`

Built-in codecs include `CanonicalJsonCodec` (`.docjson`), `MarkdownCodec` (`remark-parse` + `remark-gfm` + `remark-stringify`), and `HtmlClipboardCodec` (`parse5`). Implement `DocumentCodec<TRaw>` to add any custom format:

```ts
import type { CanonicalDocBundle, DocumentCodec } from "./src/adapters/codecs/index.ts";
import { createDocument, createParagraph, createText } from "./src/l0-model/index.ts";

export const PlainTextCodec: DocumentCodec<string> = {
  formatId: "plain-text",
  label: "Plain Text (.txt)",
  fileExtension: ".txt",
  mimeType: "text/plain",
  serialize(bundle: CanonicalDocBundle): string {
    return bundle.doc.children
      .map((block) =>
        block.kind === "paragraph"
          ? block.children.map((c) => (c.kind === "text" ? c.text : "")).join("")
          : "",
      )
      .join("\n");
  },
  deserialize(raw: string): CanonicalDocBundle {
    const paragraphs = raw.split(/\r?\n/).map((line) => createParagraph([createText(line)]));
    return {
      doc: createDocument(paragraphs.length > 0 ? paragraphs : [createParagraph([createText("")])]),
      annotations: [],
      subflows: { sections: [{}] },
    };
  },
};
```

### Plug In a Custom Sync Transport

The multi-tab OT sequencer (`BroadcastSequencerCore` in `src/adapters/transports/broadcast-sequencer.ts`) is transport-agnostic and accepts any `RawBrowserBroadcastBus` + `AsyncLockLeaseProvider` (e.g., WebSockets, WebRTC DataChannel, or SharedWorker):

```ts
import type { AsyncLockLeaseProvider, RawBrowserBroadcastBus } from "./host/types.ts";

export function createWebSocketBus(socket: WebSocket): RawBrowserBroadcastBus {
  const listeners = new Set<(msg: unknown) => void>();
  socket.addEventListener("message", (event) => {
    const parsed: unknown = JSON.parse(String(event.data));
    for (const listener of listeners) listener(parsed);
  });
  return {
    postMessage: (msg) => socket.send(JSON.stringify(msg)),
    subscribe: (handler) => {
      listeners.add(handler);
      return () => listeners.delete(handler);
    },
    close: () => socket.close(),
  };
}

export const ServerAuthorityLease: AsyncLockLeaseProvider = {
  tryAcquire: () => () => {},
};
```

See [`docs/05-extension-and-harness-guide.md`](docs/05-extension-and-harness-guide.md) for complete codec, transport, and host lifecycle recipes.

---

## 4. Self-Verifying & Self-Repairing Harness Standard

### Tiered Quality Gates

```sh
pnpm install

# L0 (~2s): Biome + tsc --noEmit + dependency-cruiser DAG + AST guard
pnpm gate:fast

# L1 (~8s): L0 + unit/adversarial + fast-check Oracle PBT + multi-peer DST + capability-test check
pnpm gate

# L2 (deep): L1 high-iteration DST + guardrail self-tests + Stryker mutation + dv fork scan
pnpm gate:deep

# Real-browser Playwright verification (headless Chromium, dpr=2, zero waitForTimeout)
pnpm exec playwright test --grep @smoke
pnpm exec playwright test

# Lore & E2E flake-sleep gate (< 200ms)
node scripts/check-no-lore.ts

# Launch interactive Paged Editor & Architecture Lab
pnpm dev
```

### Anti-Fake-Green Playwright 3-Way Invariants

End-to-end tests in `e2e/` never mock the canvas or rely on arbitrary sleeps (`waitForTimeout` is statically banned by `scripts/check-no-lore.ts`). Instead, they enforce:
1. **Virtualization & Composited Pixel Sanity**: Bounded mounted `<canvas>` count (`<= 10`), hardware-safe canvas height (`<= 16384` at `dpr=2`), exact real-browser page count for `stress_167_floats` (`88`), DOM stacking/occlusion checks (`document.elementsFromPoint` over page centers must hit the visible `<canvas>`, never an opaque `page-frame-*` backdrop), and **composited screenshot** verification: Playwright captures a real `page.screenshot({ clip })` PNG of the page region, decodes it in Node (`node:zlib`, `e2e/png-probe.ts`) and asserts real dark text-ink pixels exist in the composited output (a blank white page fails).
2. **3-Way Triangle Invariant**: Query layout caret screen coordinates (`getCaretScreenRect`) → dispatch physical `page.mouse.click` → verify hidden `<textarea>` retains focus, `CanonicalSelection` lands at the exact token position, and physical `page.keyboard.type` mutates the document at that exact position.
3. **Closed-Loop Agent Self-Repair Diagnostics**: On any Playwright test failure, `e2e/fixtures.ts` and `e2e/harness-diagnostic-reporter.ts` automatically capture:
   - `test-results/agent-diagnostics/<test-slug>/failure-tab-0.png` (and `failure-tab-N.png` for multi-tab tests), and
   - `test-results/agent-diagnostics/<test-slug>/report.json` — strictly bounded to **`<= 30 KB`** (`30,720` bytes) with `viewportAndMode`, `mountedCanvases`, `coordinateProbe`, `visibleLayoutSlice` (max 5 visible pages), `recentTransactions` (last 8), `collabStatus`, and `consoleAndPageErrors`.

An AI agent reads `report.json` + `failure-tab-0.png` directly to diagnose coordinate mismatches, focus drops, blank-canvas regressions, or OT divergence without drowning its context window in megabyte DOM dumps. The `<= 30 KB` bound is measured on the **actual on-disk pretty-printed file**, not a compact preview.

### Mutation Testing Scope (Stryker)

`stryker.config.json` intentionally mutates a bounded set of 6 kernel files (`src/l5-step/step-map.ts`, `src/l4-arbitration/admission.ts`, `src/l4-arbitration/seal.ts`, `src/l4-arbitration/marker-settlement.ts`, `src/l2-selection/encoding.ts`, `src/l1-input/format-painter.ts`) — the narrow algebraic waist and admission/seal core — with thresholds `high 85 / low 80 / break 80`. Host/workbench/adapters are excluded from mutation to keep `gate:deep` wall-clock bounded; they are covered by unit, property/DST and real-browser Playwright suites instead. Extend the `mutate` array only if the deep gate timing budget is re-validated.

### Gate Honesty

`scripts/gate.ts` never reports `GATE PASSED` while anything is unverified: skipped Playwright (`SKIP_E2E=1`), skipped Stryker (`SKIP_STRYKER=1`), or a missing optional `dv`/`scip-typescript` binary make the gate print the unverified list and exit non-zero.

---

## 5. Architecture Documentation

- [`AGENTS.md`](AGENTS.md): Progressive-disclosure navigation map and single-owner routing table (`<= 85` lines).
- [`docs/01-nine-layer-architecture.md`](docs/01-nine-layer-architecture.md): Deep-module interfaces, physical invariants, and compile-time redlines for `spec/` and `L0–L9`.
- [`docs/02-capability-ownership-matrix.md`](docs/02-capability-ownership-matrix.md): 10-domain capability ownership matrix and 6 end-to-end cross-layer trace cards.
- [`docs/03-adr-catalog.md`](docs/03-adr-catalog.md): 12 Architecture Decision Records grounded in computer-science and layout-geometry invariants.
- [`docs/04-adversarial-open-source-review.md`](docs/04-adversarial-open-source-review.md): 8-engine open-source architecture trade-off matrix and acyclic hourglass DAG feasibility review.
- [`docs/05-extension-and-harness-guide.md`](docs/05-extension-and-harness-guide.md): Embedding guide, custom codecs/transports, and Playwright self-repair diagnostic bundle specification.
