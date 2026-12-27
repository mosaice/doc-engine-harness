# 01. 九层正向架构说明书（运行时单向环 × 编译期无环沙漏 DAG）

> 本文档定义重型流式文档引擎脱离历史包袱后的**正向参考架构标准**：回答每一层拥有什么数据、暴露什么深模块接口（Deep Module Interface）、守护哪条物理不变量，以及通过什么编译期/静态机制让越界调用在写出的瞬间直接报错。

---

## 1. 核心架构原则：拆清「运行时流向」与「编译期依赖」

重型编辑器最常见的架构腐化，源于混淆了两个不同维度的拓扑：

1. **运行时事件循环（Runtime Unidirectional Loop）**：
   物理输入进入 `L1` → 经 `L8` 只读几何查询辅助定位 → `L2` 选区闸门 / `L3` 命令路由 → `L4` 准入与两阶段收尾 `seal` → 降解为 `L5` 封闭原子 `Step` → 扇出驱动 `L6` 历史栈、`L7` 协同变基与 `L8` 双树增量分页 → `L9` 纯视图裁剪与工具栏同源渲染。
2. **编译期模块依赖图（Compile-Time Acyclic Hourglass DAG）**：
   - 抽出零业务副作用的底座 **`spec/` + `l0-model`**；
   - **`l5-step` 只依赖 `l0-model`**（连 `Selection`、`Command`、`Layout` 都不认识），构成极窄的纯数学沙漏腰部；
   - **`l6-history` 与 `l7-collab` 物理断连 `l3-commands` 与 `l4-arbitration`**——从编译器和 `dependency-cruiser` 层面根除「Undo 或远端 OT 回放误触发本地业务准入与分节二次结算」；
   - **`l9-view` 物理断连 `l0-model`、`l2-selection`、`l4-arbitration`、`l5-step`**——UI 组件只能拿到 `LayoutSnapshot`（画页面）和 `CommandStateSnapshot`（亮灯/置灰/读原因码），从物理上消灭 UI 越权私判模型字段。

---

## 2. 逐层深模块接口契约与越界红线

### `spec/*.json`：单一声明式事实源（Single Source of Truth）
- **职责**：集中存放最易在核心、排版、导入导出、UI 之间被复制多份的业务分类表：
  - [`spec/element-behaviors.json`](../spec/element-behaviors.json)：节点容器/行内属性、Token 计价方式、最小子节点数、`layoutFeedback` 动态计算域标记、两步删除标记、单对象选区标记。
  - [`spec/marker-settlement.json`](../spec/marker-settlement.json)：书签与批注在区间删除、查找替换、容器四步清空下的去留及 `assoc = ±1` 亲和策略。
  - [`spec/commands-and-denials.json`](../spec/commands-and-denials.json)：命令唯一 owner、`operationCategory`、焦点恢复 `effect`、历史合并标志与公共 `DenialCode` 中英文映射。
- **硬门禁**：`scripts/arch-ast-guard.ts` 规则 `G-SINGLE-SPEC-SOURCE` 禁止在 `src/` 内手写枚举 ≥2 个元素类型的私有数组集合。

---

### `L0`（`src/l0-model/`）：不可变模型树、平铺整数 Token 编址与区间表
- **核心类型与接口**：
  - `DocumentNode` / `BlockNode` (`ParagraphNode` | `TableNode`) / `InlineNode` (`TextNode` | `InlineAtomNode`)
  - `AnnotationTable`（一等公民版本化书签/批注跨树区间表，彻底避免树内散落开闭裸节点引发半边悬空）
  - `nodeSize(node)`、`contentSize(container)`、`resolvePos(doc, rawPos) -> ResolvedPos`
  - `validateDocumentInvariants(doc, annotations)`、`isBodySectionBoundaryCarrier(paragraph)`
- **核心不变量**：
  - **平铺 Token 唯一坐标**：根文档内容从 `0` 开始；每个非根容器开闭标签各计 `1` token（`nodeSize = 2 + contentSize`）；文本每 UTF-16 码元计 `1`；行内原子（图片、公式、页码域、批注引用）固定计 `1`（内部无光标位）。
  - **铁律 G1（空叶不占位置）**：`normalizeInlineChildren` 自动剔除长度为 `0` 的空 `TextNode` 并合并相邻同 `MarkSet` 文本段；待用格式唯一存放在 `CanonicalSelection.storedMarks`。

---

### `L5`（`src/l5-step/`）：封闭原子变换腰部与双向坐标映射
- **核心类型与接口**：
  - 封闭代数联合类型 `Step = ReplaceStep | AttrStep | MarkStep | AnnotationStep`
  - `Slice(content, openStart, openEnd)`、`sliceDoc(doc, from, to)`、`replaceDoc(doc, from, to, slice)`
  - `StepMap` & `Mapping`：`map(pos, assoc)`、`mapResult(pos, assoc)`、`invert()`、`touchedRangeInOldDoc()`
  - `applyStep(state, step)`、`invertStep(oldState, step)`、`rebaseStep(step, overMapping, targetDoc)`
- **核心不变量**：
  - **Token 守恒律**：对任意合法 `ReplaceStep(from, to, slice)`，必有 `contentSize(after) === contentSize(before) - (to - from) + slice.size`。
  - **左身份保持律（`preserve-left`）**：拆段或跨段缝合时，左侧打开容器固定保留原 `id`，新生成的右侧容器承接切分后的右侧内容。
  - **引用恒等保持律（`===`）**：凡未被本次 `Step` 触及的兄弟块与子树，必须原样返回同一 JS 对象引用（`oldBlock === newBlock`），供 L8 排版器做 $O(1)$ 早停判定。

---

### `L2`（`src/l2-selection/`）：多态名义选区、唯一写入闸门与焦点状态机
- **核心类型与接口**：
  - 名义烙印类型 `CanonicalSelection`（涵盖 `text` / `node` / `cell` 三态）
  - **唯一写入闸门** `commitSelectionWrite(doc, candidate, source) -> CanonicalSelection`
  - `selectionComparisonKey(sel)`、`mapSelectionThroughMapping(doc, sel, mapping)`
  - `utf16OffsetFromUtf8Bytes` / `utf8BytesFromUtf16Offset`（单点 FFI 编码转换，用 `Utf8ByteOffset` / `Utf16Offset` Branded Types 防二次盲转）
  - `FocusOwnerStatechart`（`holdSurface` / `handBack` / `settleAfterCommand` 纪元焦点归属机）
- **越界红线**：全仓不存在 `state.selection = rawObj` 旁路；`scripts/arch-ast-guard.ts` 规则 `G-NO-DOUBLE-CAST` 严禁 `as any` 或 `as unknown as CanonicalSelection` 伪造烙印。

---

### `L4`（`src/l4-arbitration/`）：能力准入表与确定性三阶段 `sealTransaction`
- **核心类型与接口**：
  - `evaluateCommandAdmission(state, commandId) -> AdmissionResult`
  - `settleRemovalMarkers(ctx)` + `buildCellClearFourStepPlan(doc, annotations, cellPos)`
  - `sealTransaction(draft) -> SealOutcome`（产出名义烙印 `SealedTransaction`）
- **核心不变量**：
  - **三阶段有界拓扑序**：`Stage 1: 书签/批注标记结算` → `Stage 2: 结构后置修补（0 行空表整表移除、末尾表后补空段，硬上限 MAX_STRUCTURAL_PASSES = 2）` → `Stage 3: OOXML 分节属性归属提升结算`。
  - **Fail-Closed 铁律**：收尾强制执行 `validateDocumentInvariants`，任何不收敛或校验违例直接整笔拒绝回滚（返回 `SEAL_INVARIANT_NON_CONVERGENT`），严禁 `try/catch` 吞错提交半残状态。
  - **仅对 `local` 生效**：`L6` 与 `L7` 不导入 `L4`，历史与远端回放天然豁免二次业务结算。

---

### `L3`（`src/l3-commands/`）：命令责任链、删除统一分派与 `CommandState` 同源出口
- **核心类型与接口**：
  - 只读契约文件 [`contracts.ts`](../src/l3-commands/contracts.ts)（供 L9 安全消费的 `CommandStateSnapshot`）
  - `chainCommands(...handlers)`（回车多态责任链：文首表首格前插空段 R3 → 标准拆段）
  - `routeSelectionRemoval(state, direction)`（跨格清空 / 动态域两步选中删除 / 混合选区删行 / 常规区间与跨段合并唯一分派）
  - `evaluateCommandStates(state)` 与 `executeCommand(state, commandId, params)`
- **核心不变量**：**显示即执行真相（`evaluate ⇔ execute`）**——工具栏按钮可用性与命令执行入口共享同一个 `evaluateCommandAdmission` 裁定。

---

### `L6` & `L7`（`src/l6-history/` & `src/l7-collab/`）：逆步骤栈、权威 OT 变基与局部撤销
- **核心类型与接口**：
  - `recordLocalHistoryTransaction`、`performUndo`、`performRedo`、`rebaseHistoryAcrossRemote`
  - `AuthoritativeCollabServer`、`recordLocalCollabSteps`、`getSendableSteps`、`receiveAuthoritativeSteps`
- **核心不变量**：
  - **禁存整树快照**：历史栈只存逆步骤链与规范化前 `selectionBefore` + `selectionComparisonKey`。
  - **合并推进新身份**：连续输入合并时采用新进记录 `entryId`。
  - **协同局部撤销（Selective Undo）**：收到远端变更时，通过 `rebaseHistoryAcrossRemote` 将本地 Undo 栈逆步骤沿远端 `Mapping` 平移；A 按撤销只撤 A 的修改，绝不回滚队友 B 的并发内容。

---

### `L8`（`src/l8-layout/`）：双树 `BreakToken` 分页、四级增量早停与几何包围盒命中
- **核心类型与接口**：
  - `layoutDocument(doc, prevCompleteSnapshot, lastMapping) -> LayoutSnapshot`
  - `hitTestPagePoint(layout, pageIndex, x, y) -> HitTestResult`
  - `queryCaretGeometry(layout, pos, affinity) -> PageLocalCaretRect`
- **核心不变量**：
  - **单向只读双树**：`PageBox -> LineBox -> InlineFragmentBox` 只读消费 `DocumentNode`，绝不向模型回写几何字段或塞假 `emptyLine`。
  - **四级增量加速**：① 段落级 `(ParagraphNode ===, width, pageStr, totalStr)` $O(1)$ 行缓存；② 浮动障碍物仅失效与 `touchedRangeInOldDoc()` 相交项（暖启动）；③ `incomingBreakKey` 对齐且后续块 `===` 时直接早停复用原 `PageBox` 引用；④ `{NUMPAGES}` 反馈有界收敛（`MAX_LAYOUT_FEEDBACK_PASSES = 3`）。
  - **几何先行命中**：点击落在动态页码域包围盒内归一到 `posFrom`（域前），落在右侧行尾空白落到 `posTo`（域后），彻底消灭静默吞键。

---

### `L9` & `L1`（`src/l9-view/` & `src/l1-input/`）：纯视图摆放与阶段化输入管线
- **`L9` 纯视图层**：
  - `computePageViewPlacements`：通过 `canonicalVisibleBounds` 与累加 `displayOffsetY` 实现“隐藏页面空白”（非末页裁至末行底、末页保正文高），对 L8 分页零入侵。
  - `paintFormOfCaret`：将折叠分节空承载段光标只读投射至前一可见行尾，不改模型选区。
  - `projectToolbarViewModel`：纯映射 `CommandStateSnapshot`，零业务维度 `if/switch`（由 `G-L9-NO-DOMAIN-BRANCH` AST 守卫机械拦截）。
- **`L1` 输入与协调层**：
  - `executeInboundPastePipeline`：五段式单向剪贴板管线（先判目标可写 → 私有格式降级 HTML/纯文本兜底 → 魔数与 20MB 资源入库账本 → 书签 ID 双边改号对账 → 单事务 `seal` 提交）。
  - `stepFormatPainterStatechart`：单张「模式 × 规范化事件 → 状态转移」纯表，消除 `lostpointercapture` 竞态与退出误报错。
