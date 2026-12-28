# doc-engine-harness

**重型流式文档引擎（Word 兼容级）的正向架构母体与 Harness 工程基座。**

本项目不是一个堆砌表层 UI 的富文本玩具，而是将 **770 条真实工业级故障复盘**（选区 5,730 例多写法雪崩、跨表删书签崩溃、分节 `preserve-right` 冲突、页码域吞键、65 页 167 浮动图 9 秒卡顿、剪贴板 17 入口分裂、132 条 UI 越权私判）与开源标杆（**ProseMirror / CKEditor 5 / LibreOffice Writer / Chromium LayoutNG / Peritext**）交叉提炼后，从零构建的**可执行参考架构（Executable Reference Architecture）**。

在此仓库中，**架构规则归属、编译期名义类型防呆（Pokayoke）、无环依赖护栏（DAG Fitness）、独立参考模型对拍（Oracle PBT + Shrinking）、确定性多端协同仿真（DST）与代码变异杀伤门禁（Mutation Gate）是一等公民**；最小九层内核与双栏透视工作台是承载并验证这套基建的活体标尺。

---

## 一、核心架构拓扑：运行时九层单向环 × 编译期无环沙漏 DAG

传统分层图最大的陷阱是把「运行时事件顺序 L1→L9」直接写成「静态代码 `import` 顺序」，导致 `L2(选区) ↔ L5(模型)` 与 `L2(选区) ↔ L8(几何命中)` 循环依赖，或让 `L6(撤销)/L7(协同)` 误调 `L4(本地业务结算)`。

本项目在编译期通过 [`.dependency-cruiser.cjs`](.dependency-cruiser.cjs) 硬锁死如下**有向无环沙漏拓扑（DAG）**：

```mermaid
flowchart BT
    SPEC["spec/*.json<br/>单一事实源: 元素行为表 · 标记结算表 · 命令与拒绝码"] --> L0["src/l0-model<br/>Schema · 不可变树 · 平铺整数 Token 流 · 版本化区间表"]
    L0 --> L5["src/l5-step<br/>极窄沙漏腰部: Replace / Attr / Mark / AnnotationStep + StepMap"]
    L0 --> L2["src/l2-selection<br/>ResolvedPos · Branded Selection · commitSelectionWrite 唯一闸门"]
    L5 --> L2

    L2 --> L6["src/l6-history<br/>逆步骤栈 · 合并身份推进 · 协同局部 Undo"]
    L5 --> L6
    L2 --> L7["src/l7-collab<br/>权威版本 OT 变基 · 结构冲突安全门禁"]
    L5 --> L7

    L2 --> L4["src/l4-arbitration<br/>统一能力准入 · 三阶段有限 seal (标记结算/空表修补/分节归属)"]
    L5 --> L4
    L4 --> L3["src/l3-commands<br/>命令责任链 · routeSelectionRemoval · CommandStateSnapshot"]

    L0 --> L8["src/l8-layout<br/>BreakToken 双树跨页 · 浮动相交暖启动 · PageBox === 早停 · 几何 hitTest"]
    L5 --> L8

    L8 --> L9["src/l9-view<br/>PageViewPlacement 隐藏空白纯视图裁剪 · paintFormOf · 只读工具栏 VM"]
    L3 -.->|"仅允许导入只读 contracts.ts"| L9

    L8 --> L1["src/l1-input<br/>指针+hitTest转译 · IME 预编辑隔离 · 五段式剪贴板账本 · 格式刷状态表"]
    L3 --> L1
    L6 --> L1
    L7 --> L1
    L9 --> L1
```

---

## 二、架构设计蓝图与规则归属文档

- [`AGENTS.md`](AGENTS.md)：控制在 80 行以内的渐进式披露导航地图与单点修改路由表。
- [`docs/01-nine-layer-architecture.md`](docs/01-nine-layer-architecture.md)：L0–L9 每层的深模块接口契约、核心不变量与越界红线。
- [`docs/02-capability-ownership-matrix.md`](docs/02-capability-ownership-matrix.md)：10 大核心业务域的设计规则拆解、分层落点矩阵与跨层端到端追踪卡。
- [`docs/03-adr-catalog.md`](docs/03-adr-catalog.md)：源自 770 条实战工单与开源对抗审查的 12 篇架构决策记录（ADR：直觉诱惑 → 物理不变量 → 标准分层解法）。
- [`docs/04-adversarial-open-source-review.md`](docs/04-adversarial-open-source-review.md)：对比八大知名开源编辑器的优缺点取舍矩阵与九层无环沙漏 DAG 可行性终审。

---

## 三、Harness 质量门禁与快速上手

内核 `src/` **零第三方运行时依赖**（且 `L0–L8` 物理禁用一切 DOM / Node 专属 API，天然可移植至 Web Worker、QuickJS / Native Shell 或服务端无头环境）。

```sh
pnpm install

# L0 秒级静态红线（pre-commit 自动挂载）：Biome + tsc + dependency-cruiser + 领域 AST 守卫
pnpm gate:fast

# L1 日常与 PR 门禁（~5-10s）：L0 + 单元契约 + Top15 深坑对弈 + fast-check Oracle 对拍 & 多端 DST + 改能力必补测试检查
pnpm gate

# L2 发版与高危架构门禁：L1 高轮次仿真 + 护栏违规注入自测 + Stryker 代码变异测试 + 本机 dv 语义规则分叉扫描
pnpm gate:deep

# 启动双栏交互式架构透视工作台（双端协同沙盒 + Step 时间旅行 + BiDi/页眉页脚子流 + 65 页 167 浮图性能门禁）
pnpm dev
```

---

## 四、深度工业能力覆盖

- **OOXML / VML 反腐败与 6 类跨文档依赖对账**：`spec/ooxml-vml-anticorruption.json`、`spec/dependency-reconciliation.json`（样式/编号/脚注/尾注/批注/书签双边重映射）。
- **UAX #9 双向排版与跨页合并单元格**：`src/l8-layout/bidi.ts`（视觉光标步进与分裂光标亲和）、`src/l8-layout/table-grid.ts`（2D `rowSpan`/`colSpan` 跨页切分与重复表头）。
- **页眉页脚独立子流与 `linkToPrevious`**：`src/l8-layout/header-footer.ts` + `src/l1-input/subflow-session.ts`。
- **65 页 167 浮动对象增量性能门禁**：`spec/performance-budgets.json` + `src/l8-layout/perf-harness.ts`（`PageBox ===` 99%+ 零重排复用、冷/增排版全量等价校验、`<1ms` 首页键入）。
- **纯 L7 多端飞行队列沙盒 & 纯 L6 Step 时间旅行**：`src/l7-collab/network-sandbox.ts`（乱序投递、离线缓冲、OT 变基与选择性撤销）、`src/l6-history/time-travel.ts`（零整树克隆回放/回滚）。
- **可插拔适配器与浏览器宿主 SDK（Operation 4）**：
  - `src/adapters/codecs/`：`DocumentCodec` 契约、`CanonicalJsonCodec`（`.docjson`）、`MarkdownCodec`（`.md`）与 `HtmlClipboardCodec`。
  - `src/adapters/transports/`：`BroadcastSequencerCore` 零后端多标签页 OT 定序与租约选举。
  - `src/adapters/ooxml-dialect/`：从核心层剥离的 OOXML 兼容方言适配层。
  - `host/`：`mountEditor`、`CanvasTextMeasurer`、`ImeClipboardBridge`、`PointerSelectionController` 及浏览器 `BroadcastChannel`/Web Locks 适配器。
