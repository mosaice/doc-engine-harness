# 04. 开源知名编辑器对抗审查与分层可行性终审

> 本文档固化开工前红队对抗审查结论：横向剖析业界八大代表性文档/富文本编辑器引擎的架构优缺点，并审视本项目九层模型在真实编译期与深水区接缝上的潜在风险及消解机制。

---

## 1. 八大知名开源引擎架构优缺点与取舍矩阵

| 开源标杆 | 核心可吸收优势 | 业界公认架构死穴（本项目规避项） | 本项目吸收与改进策略 |
| :--- | :--- | :--- | :--- |
| **ProseMirror** | 平铺整数 Token 寻址、`ResolvedPos`、封闭 `Step + StepMap(assoc)` 代数腰部与极简 `collab` 中心化 OT。 | ① 依赖浏览器 `contenteditable` DOM 排版，无原生跨页/分栏/浮动环绕；<br>② 扁平 `Mark[]` 难以表达跨段落/跨表格成对零宽标记（OOXML 书签/批注），强塞树内节点极易被 `ReplaceStep` 切出孤儿端点。 | 吸收 Token 寻址与 `Step/StepMap` 沙漏腰部；彻底剥离 DOM View 改接 `L8` 双树分页；引入一等公民版本化 `AnnotationTable + AnnotationStep`。 |
| **CKEditor 5** | 模型树与视图树显式隔离、`Command.isEnabled` 同源驱动 UI、`registerPostFixer` 集中收尾修补。 | ① 操作代数矩阵过厚；<br>② 无序 `Post-Fixer` 回调总线极易陷入乒乓死循环，且在远端协同/Undo 回放下易破坏映射合同（复盘库案例 02）。 | 吸收 `CommandState` 同源投影；将自由回调收紧为**固定三阶段拓扑序 `sealTransaction`（上限 2 轮硬熔断）**，并在编译期将 `L6/L7` 与 `L4` 物理断连。 |
| **Slate.js** | 嵌套 JSON 直观，原型搭建快。 | `Path (number[])` 裸路径导致同一边界多写法泄漏；多轮可变 `normalizeNode` 性能差且频发协同死循环；选区强耦合原生 DOM。 | 禁用裸 `Path[]` 作为业务坐标（根治 5,730 例多写法雪崩）；禁用可变树归一化。 |
| **Lexical** *(Meta)* | 节点引用与脏追踪轻量，对局部缓存友好。 | 基于状态树 Diff 而非显式可逆代数 `StepMap`；协同强依赖外部 `Yjs` 双树同步桥，强结构 Schema 约束薄弱。 | 吸收未变节点引用保持思想（`L5` 未触及子树严格保持 `===`），坚持显式 `Step` 代数驱动历史、协同与增量重排。 |
| **LibreOffice Writer** | 工业级 Word 兼容标杆：`SwNodes`（内容树）× `SwFrame`（版式树）双树解耦、跨页拆帧与浮动对象锚定。 | C++ 可变双向指针链在原位反复 `InvalidatePos()/Calc()`，浮动碰撞与跨页容器极易陷入页码 `4 ↔ 5` 无限震荡。 | 吸收双树职责边界与 OOXML 节属性承载语义；弃用可变双向指针，改用不可变纯函数分页签名与有界收敛器。 |
| **Chromium LayoutNG** | `ConstraintSpace → PhysicalFragment + BreakToken` 纯函数流水线，断点语义封闭，天然支持缓存。 | 在 JS/TS 运行时中若不做跨帧结构共享，长文档逐键全量分配盒对象会引发明显 GC 停顿。 | 结合 `BreakToken` 纯函数切页与**两级共享（段落 `===` 行缓存 + 页级 `incomingBreakKey` 早停 `PageBox ===` 复用）**。 |
| **canvas-editor** | 验证了 Canvas 2D + 隐藏代理输入法做中文组字跟随与分页预览的轻量路线。 | 底层采用一维扁平元素数组 `IElement[]`，面对嵌套表格、多节页眉页脚与结构化 OT 时表达力坍塌（同初代平铺失配期）。 | 严禁采用一维元素数组模型；仅在 `L1/L9` 交互薄壳借鉴光标像素同步思路。 |
| **Yjs / Loro / Peritext** | P2P 最终一致性强；Peritext 精确建立了富文本格式区间的左右间隙亲和度（Before/After Anchor）。 | `Editor Tree <-> CRDT Tree` 双模型桥接占双倍内存且同步易漂移；无中心定序校验下并发删行与合并且易合并出 `0` 行非法残表打崩排版器。 | 主干采用契合强 Schema 的**权威中心序号 OT 变基**（服务端每次定序强验 `validateDocumentInvariants`），同时将 Peritext `assoc = ±1` 亲和代数内化进 `StepMap`。 |

---

## 2. 分层思路可行性终审与六大架构解耦机制

1. **打破「直线 L1→L9 静态导入」假象 → 编译期无环沙漏 DAG**
   - 若机械规定 `L1 → L2 → … → L9` 线性导入，`L2(选区)` 与 `L5(模型)`、`L2` 与 `L8(几何命中)` 必出循环依赖。
   - **终审解法**：抽出零副作用底座 `spec/ + l0-model`；`l5-step` 仅依赖 `l0-model`；`l8-layout` 仅依赖 `l0-model + l5-step` 并暴露只读 `hitTestPagePoint`；由最外层 `l1-input` 组合 `l8` 只读命中与 `l2.commitSelectionWrite`。全仓 37+ 模块由 `dependency-cruiser` 验证 **0 循环依赖**。
2. **物理阻断远端协同与 Undo 二次触发业务规则**
   - `l6-history` 与 `l7-collab` 在 `.dependency-cruiser.cjs` 中被禁止导入 `l3-commands` 与 `l4-arbitration`，从编译期杜绝回放阶段误跑分节 `seal` 或准入拦截。
3. **跨容器零宽成对标记无孤儿化**
   - 书签与批注区间存于 `AnnotationTable`，配合 `spec/marker-settlement.json` 与四步容器清空序列，彻底消灭 `bookmark-end-missing`。
4. **节属性签名纳入 `BreakToken` 早停键**
   - `incomingBreakKey` 显式编码 `sectionSignature`（纸张方向、宽高、边距、页眉页脚文本），确保根级或节级属性切换（如纵向切横向）精确失效受影响页，而普通段落局部打字稳定命中后续页 `PageBox ===` 复用。
5. **协同未确认步骤与历史合并的精确对账**
   - 仅当 `recordLocalHistoryTransaction` 实际发生合并（`undoBranch.length` 未增长）时才同步未确认协同队列的 `historyEntryId`，保障跨光标移动后的多次输入在并发 OT 变基后依然可逐次独立撤销。
6. **深模块（Deep Modules）反过度设计**
   - 拒绝空壳透传类与脆弱的千行自制别名扫描器：每层保持 1–3 个高内聚纯函数/不可变数据模块，内核零第三方运行时依赖，用 Branded Types、`fast-check` Shrinking、3 端乱序 DST 与 `StrykerJS` 变异门禁保证真实防伪质量。
