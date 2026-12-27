# 02. 核心设计规则与十大领域分层能力归属矩阵

> 本文档解决重型文档编辑器演进中最致命的问题：**「新增或修改一条产品编辑规则时，它唯一合法的物理落点在哪里？」**
> 对照 770 条历史工程记录沉淀的 10 大业务域，明确区分「声明式事实表（`spec/`）」「纯代数/几何机制（`L0/L5/L8`）」「意图路由（`L3`）」「准入与事务收尾（`L4`）」与「纯视图投影（`L9`）」。

---

## 1. 十大领域能力归属全景矩阵

| 业务领域（源自 770 条复盘域） | `spec/` 单一声明源 | `L0` 模型 & `L5` 代数腰部 | `L2` 选区 & `L3` 命令分派 | `L4` 准入与 `seal` 收尾 | `L8` 双树排版 & `L9` 视图投影 | `L1` 输入规整与会话状态机 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **01. 架构治理与防分叉** | 命令目录、元素表、拒绝码唯一 JSON | Branded Types 封死非法构造 | `CommandStateSnapshot` 唯一读通道 | 失败即整笔事务回滚，禁吞错 | L9 物理断连 L0/L2/L4/L5 | 门禁 `depcruise` + AST 守卫 + `dv` 扫描 |
| **02. 选区、光标与焦点** | `caretStop`、`soleRangeFormsNodeSelection` | 整数 Token 编址 + G1 禁空文字叶 | `commitSelectionWrite` 唯一闸门；`FocusOwnerStatechart` | 选区映射在 `seal` 末尾统一收敛 | `queryCaretGeometry` 软折行 `affinity` 消歧 | 指针坐标经 L9→L8 `hitTest` 转译 |
| **03. 删除、替换与标记结算** | `marker-settlement.json`（书签/批注策略） | `ReplaceStep` + `AnnotationStep` + `StepMap(assoc)` | `routeSelectionRemoval` 统一分派删除/退格/剪切 | `settleRemovalMarkers` + 容器清空四步标准序 | 未变块 `===` 引用直通排版缓存 | UTF-8 ↔ UTF-16 仅在边界单点转换 |
| **04. 剪贴板全链路** | 拒绝码与能力准入矩阵 | `Slice` 开闭深度树缝合 | 粘贴走统一替换落点 | `G-two-phase` 先判目标可写；书签/依赖双边对账 | 单次密封提交，一次重排 | `executeInboundPastePipeline`（私有格式退为优化，HTML/纯文本独立兜底） |
| **05. 分节、分页与隐藏空白** | `SECTION_BREAK_INSIDE_TABLE_FORBIDDEN` | `ParagraphAttrs.sectionProps` + 根 `sectionProps`；`isBodySectionBoundaryCarrier` | 分节符唯一走拆段 `paragraph-split` (`preserve-left`) | Stage 3 分节归属提升结算；仅对 `local` 生效 | 承载段不占列表号与行高；`PageViewPlacement` 纯视图裁剪空白 | 双击页间缝隙仅切 `ViewPreferences` |
| **06. 页眉页脚与页码域** | `page_number` / `num_pages` (`layoutFeedback: true`, `twoStepDelete: true`) | 行内原子占 `1` token，内部无光标槽位 | 紧邻域按退格/删除走「先选整域、再删」两步路由 | 保护计算域内部不被非法写入 | `hitTestPagePoint` 包围盒内落域前、右侧空白落域后；有界反馈收敛 | `effect: "document_mutation"` 自动恢复焦点 |
| **07. 水印与外部 VML 契约** | 支持形态与默认锚点常量表 | 文档/节级装饰元数据，不污染正文流 | 整节页眉装饰原子替换命令 | 合法值变体容错校验（禁坏几何矩形瞎兜底） | 作为页面背景装饰层只读绘制 | IO 防腐层在入站唯一处归一化双形态 |
| **08. 图片与媒体资源** | 唯一魔数格式表与 `20MB` 阈值 | `inline_image` 原子 + `floatingObstacles` 锚点 | 单图范围自动升格 `NodeSelection`（Case S8） | `G-failure-by-commit`（覆盖坏图拒收保原图，新增坏图落失败占位） | 浮动障碍物按脏区间相交局部失效暖启动 | 入库账本前置于 AST 转换；SVG 主图+PNG 后备双回执 |
| **09. 文字方向、格式刷、表格与 UI** | 方向语义枚举、命令目录 | `Table` / `Row` / `Cell` 嵌套容器与 `SectionProps` 宽高互换 | 同表跨格自动升格 `CellSelection`；跨格删除路由至清空单元格 | Stage 2 自动清除 `0` 行残表、末尾表后补空段 | `BreakToken` 跨页拆表并自动挂载只读重复表头切片 | `stepFormatPainterStatechart` 三层确定性转移表 |
| **10. 重排性能与协同工具链** | 分级门禁风险路径配置 | 未触及子树严格保持 `===` 对象引用 | 高频属性 $O(1)$ 读取，重派生查询移出击键热路径 | 结构修补上限 `2` 轮防死循环 | 行缓存 + 浮动暖启动 + `PageBox ===` 早停复用 | IME `composition` 流内预编辑不入历史与协同队列 |

---

## 2. 六张核心跨层端到端追踪卡（End-to-End Trace Cards）

### 追踪卡 A：跨单元格选区清空 & 跨界书签零悬空（对应案例 04）
1. **`L2`**：拖选从第 1 行第 1 格跨越至第 2 行第 2 格 → `commitSelectionWrite` 识别同表异格，自动升格为多态 `CellSelection(cellPositions)`。
2. **`L3`**：按下 `Delete` → `routeSelectionRemoval` 命中 `table_cells_clear` 分支（绝不直接删 `TableCell` 结构节点）。
3. **`L4`**：逆文档序对每个单元格调用 `buildCellClearFourStepPlan`（① 旧子节点末尾插新空段 `<p></p>` → ② 跨入格内的存活书签端点迁入新空段槽位、格内全覆盖非空书签移除 → ③ 删旧子节点），并经 `sealTransaction` 校验零悬空区间。
4. **`L5` → `L6/L7`**：多步 `ReplaceStep` + `AnnotationStep` 封装为单一 `SealedTransaction`，一次 `Ctrl+Z` 完整复原全部单元格文字与原书签区间。

### 追踪卡 B：动态页码域（`{PAGE}` / `{NUMPAGES}`）点击与两步删除（对应案例 09）
1. **`L9` → `L8`**：用户点击画布 `(screenX, screenY)` → `screenPointToPageLocal` 逆变换裁剪偏移 → `hitTestPagePoint` 逐级查物理包围盒：
   - 点在页码数字包围盒内 → 强制吸附至 `frag.posFrom`（域前）；
   - 点在页码右侧行尾空白 → 自然落于 `frag.posTo`（域后）。
2. **`L2` & `L0`**：页码节点在 `spec/element-behaviors.json` 中为 `single_atom_token`（尺寸 `1`），物理上不存在“域内部偏移”，彻底断绝文字写进计算结果被排版覆写吞没的可能。
3. **`L3`**：光标在域后按 `Backspace` → `routeSelectionRemoval` 查 `isTwoStepDeleteKind` 返回 `two_step_field_select`（第 1 下选中 `[pos-1, pos]` 整域高亮，第 2 下走 `range_remove` 干净删除）。

### 追踪卡 C：OOXML 分节符拆段插入 + 折叠空承载段光标 + 隐藏页面空白（对应案例 08）
1. **`L3`**：调用 `insert_section_break` → 唯一走拆段（`paragraph-split`）：在光标处切开段落，左段保持原 `id`（`preserve-left`）并挂载上节 `sectionProps`，右段作为新节首段承接光标（在表格内调用则被 `L4` 直接以 `SECTION_BREAK_INSIDE_TABLE_FORBIDDEN` 拦截）。
2. **`L8`**：若左段为空分节承载段，`isBodySectionBoundaryCarrier` 为真 → 不递增列表编号、不生成虚假空白行，仅在 `PageBox.collapsedCarriers` 记录前一可见行尾几何锚点，并触发分页开启新节页。
3. **`L9`**：开启 `hidePageWhitespace` 时，`computePageViewPlacements` 仅收缩非末页 `canonicalVisibleBounds` 并累加 `displayOffsetY`，**完全不重跑 `L8` 排版**，分页断行与总页数 100% 恒定。

### 追踪卡 D：长文档第 1 页打字 → `L8` 早停与后续 `PageBox ===` 引用复用（对应案例 11 & 12）
1. **`L5`**：用户在第 1 页第 1 段键入 1 个字符 → `replaceDoc` 仅重建第 1 段对象，第 2 段至第 N 段全部保持原对象引用 `===`，同时产出 `Mapping([from, 0, 1])`。
2. **`L8`**：
   - `touchedRangeInOldDoc()` 算出脏区间仅在第 1 段 → 后方页面锚定的浮动障碍物 100% 保留暖启动（零全量清空）；
   - 第 1 页未变段落命中 `_paragraphLineCache`（$O(1)$ 免断行）；
   - 排完第 1 页进入第 2 页时，`incomingBreakKey` 与上一版第 2 页完全一致且后续块引用 `===`，排版循环**当场短路退出**，第 2..K 页直接复用旧 `PageBox` 实例（`newLayout.pages[1] === oldLayout.pages[1]`）。

### 追踪卡 E：五段式剪贴板降级与资源魔数账本（对应案例 05 & 领域 08）
1. **`L1 → L4` 前置准入**：只读文档粘贴在阶段 1 即返回 `READ_ONLY_DOCUMENT`，零解析、零上传。
2. **`L1` 载体回退**：`privateJson` 版本不兼容或语法损坏时，记入 `degradations` 并自动无感降级到 `text/html` → `text/plain`。
3. **`L1` 魔数入库账本**：在转文档节点前按字节魔数识别 `PNG/JPEG/GIF/SVG` 与 `20MB` 上限；覆盖已有图遇坏字节直接拒收保原图，新增插图遇坏字节落带原因码的失败占位图，杜绝未决引用漏入保存阶段引发全局锁死。

### 追踪卡 F：双端并发冲突 OT 变基 & 协同局部撤销（Selective Undo）
1. 客户端 A 在段首打字 `"A"`（未确认队列 `unconfirmed = [Replace(1..1, "A")]`，本地 Undo 栈压入逆步骤 `Replace(1..2, "")`）。
2. 服务端先确认广播了客户端 B 在段尾插入 `"B"` 的步骤 → A 收到后：
   - `L7 receiveAuthoritativeSteps` 先回退 `"A"` 至共同基线，应用 B 的 `"B"`，再将 `"A"` 沿远端映射变基重放；
   - `L6 rebaseHistoryAcrossRemote` 将 A 本地 Undo 栈里的逆步骤同步沿远端映射平移；
3. 此时 A 按下 `Ctrl+Z`：只精确撤回 A 自己的 `"A"`，队友 B 刚插入的 `"B"` 毫发无损，全端最终状态 100% 收敛一致。
