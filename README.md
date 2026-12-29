# doc-engine-harness

**A Word-grade paged presentation document engine, pluggable codec/transport SDK, interactive visual Architecture Lab, and self-verifying Harness.**

> **[Live Interactive Guide & Demo → https://mosaice.github.io/doc-engine-harness/](https://mosaice.github.io/doc-engine-harness/)**
>
> The live static site *is* the interactive bilingual project documentation and 9-layer architecture showcase — read, edit, drag floating wrap boxes, toggle `中文 / EN`, test multi-tab live sync, and open **Architecture Lab** directly in your browser. Zero backend required.
>
> **在线交互文档与演示 → [https://mosaice.github.io/doc-engine-harness/](https://mosaice.github.io/doc-engine-harness/)**：打开即是可编辑的中英双语项目文档与九层架构演示——可直接打字、拖动环绕图框、切换 `中文 / EN`、多标签页实时协同、打开「架构透视」。纯静态部署，无需后端。

Built on a **9-layer runtime pipeline × compile-time acyclic hourglass DAG** with zero third-party runtime dependencies in the core (`src/l0-model` through `src/l9-view`), `doc-engine-harness` separates immutable algebraic document state, deterministic layout pagination, pure view projection, and browser host bindings behind strict compiler-enforced boundaries.

---

## 1. What It Is / 项目简介

**English**: A multi-page paged document engine (`v0.1`) with a React workbench, virtualized HiDPI `<canvas>` pool, pluggable codecs/transports, and a compiler-enforced 9-layer kernel. Write long documents in the browser like Word or Google Docs, inspect live layout reuse and transactions in **Architecture Lab**, and verify every layer with real-browser E2E and mutation testing. The UI defaults to Chinese and switches instantly between `中文 / EN` from the top-right bar (persisted in `localStorage`; document content switches language in sync).

**中文**：多页分页文档引擎（`v0.1`），包含 React 工作台、虚拟化 HiDPI `<canvas>` 画布池、可插拔编解码器与传输层，以及编译器强约束的九层内核。在浏览器中像 Word / Google Docs 一样编写长文档，在「架构透视」中实时观察分页复用热力图与事务窄腰，并通过真实 Chromium 端到端测试与变异测试完成自证验收。界面默认中文，右上角一键切换 `中文 / EN`（记住选择，界面与文档内容同步切换）。

---

## 2. Live Interactive Specimens / 内置交互示例（6 个模板）

Switch templates anytime from the top-left **Template / 模板** dropdown (both locally and on the [live site](https://mosaice.github.io/doc-engine-harness/)):

| Template ID | English Label | 中文名称 | What It Showcases |
| --- | --- | --- | --- |
| `report` | Overview & 9-Layer Architecture | 项目总览与九层架构 | Default living guide: project overview, 9-layer architecture, and interactive capability notes directly inside the editable document |
| `editorial_float` | Layout Design & Float Wrap | 排版设计与浮图环绕 | Draggable floating wrap obstacles with live text reflow and single-step undo |
| `bilingual` | Bilingual CJK & Typography | 中英混排与国际标准 | Mixed CJK/Latin typography, proportional line metrics, and international layout rules |
| `stress_167_floats` | 88-Page 167-Float Benchmark | 88 页 167 浮图性能压测 | Long-document stress corpus: **88 pages** in real-browser proportional `CanvasTextMeasurer` (**109 pages** under the deterministic Node benchmark) inside `<= 10` virtualized canvases |
| `all_elements` | All-Elements Interactive Showcase | 全量元素交互示例 | Cross-page tables, dynamic `{PAGE}` / `{NUMPAGES}` atoms, floating wrap box, bookmarks, and annotations on one specimen |
| `blank` | Blank Document | 空白文档 | Clean empty canvas for writing from scratch |

---

## 3. Quick Local Run / 本地快速启动

```sh
pnpm install
pnpm run dev    # Opens local Vite server (default http://localhost:5179)
```

### Three Steps to Start / 三步上手

| Step | English | 中文 |
| --- | --- | --- |
| 1 | Click the white page and type; supports CJK IME, mouse drag selection, Shift extend, `Ctrl/⌘+A`, `Ctrl/⌘+Z`. | 在白纸区域直接打字：支持中文输入法、鼠标拖选、Shift 扩选、`Ctrl/⌘+A` 全选、`Ctrl/⌘+Z` 撤销。 |
| 2 | Try **Bold / Heading 1 / Insert Table / Float Wrap Box**; double-click the top or bottom page margin to edit headers and footers. Hover any button for its tooltip and shortcut. | 试试加粗 / 标题 1 / 插入表格 / 环绕图框；双击页面顶部或底部空白边缘编辑页眉页脚。每个按钮悬停都有解释与快捷键。 |
| 3 | Switch **Template** to **88-Page 167-Float Benchmark** and scroll; open a second tab for live sync; click **Architecture Lab** to watch the 9-layer engine run live. | 将模板切到「88 页 167 浮图性能压测」滚动长文档；再开一个标签页体验实时协同；点「架构透视」查看内核实时状态。 |

### Key Capabilities / 核心能力

- **Virtualized Multi-Page HiDPI Canvas Pool**: Bounded pool (`<= 10` mounted `<canvas>` elements at `dpr=2`, clamped to `3..10`) keeps long documents responsive within hardware texture limits.
- **2D Cross-Page Tables (`rowSpan`/`colSpan`) & Repeated Headers**: Pure-function `BreakToken` pagination splits tables across pages and projects read-only repeating header slices.
- **Multi-Section Portrait / Landscape Layouts**: Section breaks carry independent dimensions, orientation, and margins.
- **Isolated Header / Footer Subflows**: Double-click top/bottom page margins for isolated header/footer editing with `linkToPrevious` inheritance and live `{PAGE}` / `{NUMPAGES}` updates.
- **Draggable Floating Wrap Obstacles**: Live text-wrap reflow around dragged boxes with single-step `Mod+Z` undo.
- **Dynamic `{PAGE}` / `{NUMPAGES}` Pills**: Immutable 1-token atoms with a two-step Backspace delete guard (select on first press, delete on second).
- **Cross-Block / Cross-Cell Annotations & Bookmarks**: Versioned `AnnotationTable` intervals paired with reversible `AnnotationStep` operations.
- **CJK IME Composition & Rich Clipboard**: Hidden `<textarea>` proxy isolates pre-edit composition until `compositionend`; clipboard staging supports `.docjson`, sanitized HTML (`parse5`), and GFM Markdown (`remark-parse` / `remark-stringify`).
- **Zero-Backend Multi-Tab Live OT Sync & Selective Undo**: Open two tabs on the same URL to collaborate via `BroadcastChannel` + Web Locks leader election, late-join `SNAPSHOT` catch-up, automatic failover, and local selective undo.
- **Interactive Architecture Lab (`Live X-Ray` & `Dual-Canvas OT Lab`)**: Inspect L4/L5 narrow-waist transactions, `PageBox ===` early-exit reuse heatmaps, 5 geometric canvas overlays, read-only L6 step time-travel scrubbing, and deterministic out-of-order OT packet queues.

Top-right **Help / 帮助** opens a concise shortcuts & verification reference modal (closed by default on cold start).

---

## 4. Architecture Overview / 九层架构总览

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

Key invariants enforced at compile time:
- **`L5` is a pure algebraic waist**: Depends only on `L0`; knows nothing about selections, commands, layout, or DOM.
- **`L6` (History) and `L7` (Collab) cannot import `L3` or `L4`**: Undo and remote OT replay cannot re-run local business admission or section sealing.
- **`L9` (View) cannot import `L0`, `L2`, `L4`, or `L5`**: UI components read only `LayoutSnapshot` and `CommandStateSnapshot`.

---

## 5. Pluggable Extension Architecture

### Embed the Editor (`mountEditor`)

```ts
import { mountEditor } from "./host/index.ts";
import { createDocument, createParagraph, createText } from "./src/l0-model/index.ts";

const editor = mountEditor(document.getElementById("editor-root")!, {
  initialDoc: createDocument([createParagraph([createText("Hello, paged world.")])]),
  clientId: "client-local-1",
  onChange: () => {
    const states = editor.getCommandStates();
    console.log("Bold enabled:", states.toggle_bold.enabled);
  },
});
```

Built-in codecs include `CanonicalJsonCodec` (`.docjson`), `MarkdownCodec` (`remark-parse` + `remark-gfm` + `remark-stringify`), and `HtmlClipboardCodec` (`parse5`). The multi-tab OT sequencer (`BroadcastSequencerCore` in `src/adapters/transports/broadcast-sequencer.ts`) accepts any `RawBrowserBroadcastBus` + `AsyncLockLeaseProvider` (WebSockets, WebRTC DataChannel, SharedWorker).

See [`docs/05-extension-and-harness-guide.md`](docs/05-extension-and-harness-guide.md) for complete codec, transport, and host lifecycle recipes.

---

## 6. Verifiable Quality Gates / 验收与质量门禁

Every check below runs deterministically against real code and browsers — `scripts/gate.ts` refuses to report `GATE PASSED` if any step is skipped or unverified:

```sh
# Lore & E2E flake-sleep guard (static ban on waitForTimeout in e2e/)
node scripts/check-no-lore.ts

# Architectural guardrail mutation self-tests
pnpm run test:arch

# Fast L0 gate (~2s): Biome + tsc --noEmit + dependency-cruiser DAG + AST guard
pnpm gate:fast

# Standard L1 gate (~8s): L0 + unit/adversarial + fast-check PBT + multi-peer DST + capability-test check
pnpm gate

# Real-browser Playwright E2E (headless Chromium, dpr=2, zero retries, zero waitForTimeout)
pnpm exec playwright test --retries=0

# Full deep gate (L1 + guardrail self-tests + Playwright + Stryker mutation + dv fork scan)
REQUIRE_DV=1 node scripts/gate.ts --force deep

# Production static build (relative base "./" — works at root and /doc-engine-harness/)
pnpm exec vite build
```

### What the Gates Verify

- **Composited Pixel & Coordinate 3-Way Invariants (`e2e/`)**: Bounded `<canvas>` count (`<= 10`), hardware-safe canvas height (`<= 16384` at `dpr=2`), exact real-browser page count for `stress_167_floats` (`88`), DOM occlusion checks (`document.elementsFromPoint`), and real dark text-ink pixel verification (`e2e/png-probe.ts`).
- **Bounded Failure Diagnostics**: On Playwright failure, `e2e/fixtures.ts` and `e2e/harness-diagnostic-reporter.ts` write `test-results/agent-diagnostics/<test-slug>/failure-tab-0.png` and `report.json` (`<= 30 KB` on disk).
- **Stryker Mutation Scope (`stryker.config.json`)**: Mutates the 6 core kernel files (`src/l5-step/step-map.ts`, `src/l4-arbitration/admission.ts`, `src/l4-arbitration/seal.ts`, `src/l4-arbitration/marker-settlement.ts`, `src/l2-selection/encoding.ts`, `src/l1-input/format-painter.ts`) with thresholds `high 85 / low 80 / break 80`.
- **Fail-Closed Honesty**: `SKIP_E2E=1`, `SKIP_STRYKER=1`, or a missing `dv` binary causes `scripts/gate.ts` to print the unverified list and exit non-zero.

---

## 7. Architecture Documentation / 文档索引

- [`AGENTS.md`](AGENTS.md): Progressive-disclosure navigation map and single-owner routing table.
- [`docs/01-nine-layer-architecture.md`](docs/01-nine-layer-architecture.md): Deep-module interfaces, physical invariants, and compile-time redlines for `spec/` and `L0–L9`.
- [`docs/02-capability-ownership-matrix.md`](docs/02-capability-ownership-matrix.md): 10-domain capability ownership matrix and cross-layer trace cards.
- [`docs/03-adr-catalog.md`](docs/03-adr-catalog.md): 12 Architecture Decision Records grounded in computer-science and layout-geometry invariants.
- [`docs/04-adversarial-open-source-review.md`](docs/04-adversarial-open-source-review.md): 8-engine open-source architecture trade-off matrix and acyclic hourglass DAG review.
- [`docs/05-extension-and-harness-guide.md`](docs/05-extension-and-harness-guide.md): Embedding guide, custom codecs/transports, and Playwright diagnostic bundle specification.
