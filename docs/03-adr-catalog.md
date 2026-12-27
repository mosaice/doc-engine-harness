# 03. 核心架构决策记录（ADR-01 ~ ADR-12：从 770 条踩坑与撤回方案提炼）

> 每一条 ADR 均遵循「**直觉诱惑（当年踩过的坑 / 开源常见误区） → 撞上的底层物理不变量 → 正向架构裁决与代码落点**」三段式，确保历史学费不再重复交第二次。

---

### ADR-01：采用「树上平铺整数 Token 流 + `storedMarks`」，废除裸路径元组 `{path, offset}` 与空文字叶占址
- **直觉诱惑**：像 Slate.js 或初代引擎那样直接用 `{ paragraphIdx, runIdx, charOffset }` 表示光标，并在空段落或行内对象旁塞空文本节点 `""` 存待输入加粗格式。
- **撞上的物理不变量**：同一视觉边界出现 `{P,0}`、`{run,0}`、`{emptyLeaf,0}` 三种等价写法（Representation Leak）。78 个文件各自按路径形态写特判，试挂唯一写法规范化钩子瞬间爆出 **5,730 例失败**。
- **正向裁决**：树保持嵌套容器结构，但寻址坐标坍缩为唯一整数标量 `TokenPos`（容器开闭各 1 token，按需 `resolvePos(doc, pos)` 瞬时算祖先视图）；铁律 G1 强制剔除空文字叶，待用格式唯一存于 `CanonicalSelection.storedMarks`（落点：`src/l0-model/tree.ts`、`src/l2-selection/selection.ts`）。

### ADR-02：静态依赖采用「无环沙漏 DAG」，物理隔离 `L6/L7` 与 `L3/L4`、隔离 `L9` 与 `L0`
- **直觉诱惑**：按 PPT 概念图把 `L1 → L2 → … → L9` 连成一条直线依赖，或者允许各层共享一个巨型 `EditorContext` 互相调用。
- **撞上的物理不变量**：① 点击命中和上下方向键需要 `L8` 几何布局，直线依赖必然在 `L2 ↔ L8` 产生循环 import；② 一旦 `L6(历史)` 或 `L7(协同)` 能调到 `L4(本地业务结算)`，远端回放和撤销就会二次跑分节/补叶修补，篡改基线坐标导致协同永久失步。
- **正向裁决**：拆清运行时事件环与编译期 DAG（由 `.dependency-cruiser.cjs` 强制执行）：`l5-step` 只依赖 `l0-model`；`l6-history` / `l7-collab` 禁止导入 `l3/l4`；`l9-view` 禁止导入 `l0/l2/l4/l5`；`l1-input` 在最外层桥接 `l8.hitTestPagePoint` 与 `l2.commitSelectionWrite`。

### ADR-03：事务收尾采用「确定性三阶段有界 `sealTransaction`」，拒绝无序 `Post-Fixer` 回调总线
- **直觉诱惑**：模仿 CKEditor 5 `registerPostFixer` 或 Slate `normalizeNode`，允许任意插件注册后置修补回调循环跑到不动点，甚至在所有事务内无条件给行内公式补两侧空叶。
- **撞上的物理不变量**：无序修补器极易乒乓死循环；在复合配方或远端事务中私插补叶节点直接破坏 `TransactionMapping` 合同，导致公式回车与混合粘贴被静默吞掉（案例 02）。
- **正向裁决**：`sealTransaction` 仅对本地草稿运行，固定为 `1. 零宽标记结算 → 2. 结构修补（最多 2 轮，如清 0 行残表） → 3. OOXML 分节归属提升`，每步均显式生成标准 `Step` 追加进 `Mapping`，不收敛或违背 Schema 立即整笔失败回滚（落点：`src/l4-arbitration/seal.ts`）。

### ADR-04：跨树书签/批注采用「版本化 `AnnotationTable` + 可逆 `AnnotationStep` + 容器清空四步序」
- **直觉诱惑**：把 `bookmarkStart` 和 `bookmarkEnd` 当普通行内节点直接塞在段落子节点列表里，或者整表删除时直接对起始段做 `block-remove`。
- **撞上的物理不变量**：跨段/跨半张表的单次 `ReplaceStep` 会切掉其中一个端点留下孤儿节点，直接引爆 `bookmark-end-missing`；不同模块对空点书签去留各判各的，导致 Delete 正常而打字替换崩溃吞键（案例 04）。
- **正向裁决**：成对区间提升至 `AnnotationTable`，常规编辑随 `StepMap(assoc = -1)` 自动推移；破坏性删除由 `settleRemovalMarkers` 依据 `spec/marker-settlement.json`（空点书签仅文首删、批注唯一看 `comment_ref` 生死）生成可逆 `AnnotationStep`；清空单元格严格执行「插新空段 → 迁存活端点 → 删旧内容」标准序（落点：`src/l4-arbitration/marker-settlement.ts`）。

### ADR-05：拆段物理身份坚守 `preserve-left`，分节符插入唯一走拆段出口
- **直觉诱惑**：为了让分节符留在原节或改写列表段落属性，尝试把底层拆段身份改成 `preserve-right`，或在 7+ 个命令里各自直接读写 `attrs.sectionProps`。
- **撞上的物理不变量**：物理树切分原生满足左容器保 `id`，强改 `preserve-right` 当场炸出 26 个异常；空分节承载段若不特殊标识还会误占列表编号（案例 08）。
- **正向裁决**：底层 `replaceDoc` 严守 `preserve-left`；分节符插入唯一走拆段（左段挂上节 `sectionProps`，右段进新节）；`isBodySectionBoundaryCarrier` 统一豁免列表编号与独立行高；文末段 `sectionProps` 由 `seal` 自动提升归根（落点：`src/l5-step/slice-replace.ts`、`src/l3-commands/commands.ts`）。

### ADR-06：动态计算域（`PAGE` / `NUMPAGES`）采用「物理包围盒几何命中 + 单原子两步删除」
- **直觉诱惑**：允许光标落进 `fldSimple` 页码文本节点，或仅按命中后的模型段落末尾点做域前吸附。
- **撞上的物理不变量**：光标进动态域内部后，用户键入的字符虽存入模型却在下一帧被排版页码覆写（「静默吞键」）；而按模型点粗暴前吸又会把点击页码右侧空白全部误吸到页码左侧（案例 09）。
- **正向裁决**：动态域在 `spec` 注册为尺寸 `1` 的不可切分原子 + `twoStepDelete: true`；`hitTestPagePoint` 查物理包围盒——落在数字盒内归 `posFrom`（域前），落在盒右侧空白归 `posTo`（域后）（落点：`src/l8-layout/index.ts`）。

### ADR-07：「隐藏页面空白」定位于 `L9 PageViewPlacement` 纯视图裁剪，零布局入侵
- **直觉诱惑**：用户双击页间缝隙隐藏空白时，去修改 `L8` 页面高度或输出第二套折叠版 `display-layout` 快照。
- **撞上的物理不变量**：改动排版高度会直接打乱分页断点、总页数与打印保真；只改高度不记累积偏移又会让点击反算坐标全部越界（领域 05 §2.4）。
- **正向裁决**：`L8` 排版输出只读不变；`L9 computePageViewPlacements` 将非末页裁剪至 `canonicalVisibleBounds`（末行底部）并用 `displayOffsetY` 无缝拼接，屏幕坐标正逆换算共享同一裁剪框（落点：`src/l9-view/index.ts`）。

### ADR-08：`L8` 采用「`BreakToken` 纯函数切页 + 浮动相交暖启动 + `PageBox ===` 早停复用」
- **直觉诱惑**：像 `canvas-editor` 用一维扁平元素数组，或像旧版排版器只要前置路径变脏就清空全部 167 个浮动碰撞记录并重排全文。
- **撞上的物理不变量**：一维数组扛不住嵌套表格与分节 OT；清空全部浮动障碍物会导致 65 页文档经历 10 轮全文震荡迭代、每键卡死 **9 秒**（案例 11）。
- **正向裁决**：纯函数 `BreakToken` 支持跨页拆段与跨页拆表（自动注入只读重复表头切片）；利用 `Mapping.touchedRangeInOldDoc()` 仅失效相交浮动对象；一旦 `incomingBreakKey` 对齐且后续块 `===` 立即早停复用旧 `PageBox` 引用；`{NUMPAGES}` 反馈循环上限 3 轮硬熔断（落点：`src/l8-layout/index.ts`）。

### ADR-09：剪贴板采用「前置准入 + 私有载体降级兜底 + 前置魔数入库账本」，砍掉自动重试状态机
- **直觉诱惑**：把私有 JSON 格式当唯一通道（校验不过整次拒粘）、先转文档节点事后再上传改图片引用、甚至建会话级待发布自动重试闭环。
- **撞上的物理不变量**：私有格式遇版本差异即阻断粘贴；后置改引用与无服务宿主临时引用漏进保存阶段直接触发全局锁死 `block()`；重试闭环爆出 8 处死锁与重复写入风险（案例 05）。
- **正向裁决**：五段式 `executeInboundPastePipeline`——先判目标可写 → 私有格式失败无感回退 HTML/纯文本 → 转 AST 前按字节魔数与 20MB 上限完成入库账本（覆盖坏图拒收保原图、新增坏图落失败占位）→ 书签 ID 双边对账改号 → 单事务提交（落点：`src/l1-input/clipboard-staging.ts`）。

### ADR-10：强 Schema 文档主干采用「权威中心序号 OT 变基 + 协同局部 Undo」，不引双树 CRDT 桥接
- **直觉诱惑**：跟风引入 `Editor AST <-> CRDT XmlTree` 双模型同步桥（如 `y-prosemirror` 模式）。
- **撞上的物理不变量**：双树桥接占双倍内存且同步极易漂移；无中心仲裁下并发「删最后一行 + 合并单元格」会直接合并出 `0` 行非法残表打崩排版引擎。
- **正向裁决**：主干采用契合强 Schema 的中心定序权威 OT（`AuthoritativeCollabServer` 每次定序强验 `validateDocumentInvariants`），内化 Peritext `assoc = ±1` 区间亲和代数，并在收到远端步骤时同步 `rebaseHistoryAcrossRemote` 实现精确局部撤销（落点：`src/l7-collab/index.ts`、`src/l6-history/index.ts`）。

### ADR-11：UI 严守「`CommandStateSnapshot` 单向投影」与「跨源交互单表状态机」
- **直觉诱惑**：工具栏组件自己读选区/节点字段写 `if` 决定按钮亮灰；格式刷在工具栏、画布、表格热区各写一套指针拦截与取消报错。
- **撞上的物理不变量**：UI 私判造成 132 条「按钮亮着点了报错 / 误置灰」重灾区；格式刷遇浏览器异步 `lostpointercapture` 失灵，正常退出还误弹 `not-connected` 报错（案例 15）。
- **正向裁决**：`L9` 仅消费 `CommandStateSnapshot`（AST 守卫机械封杀 `L9` 对编辑维度的分支判断）；格式刷生命周期收敛至唯一纯表 `stepFormatPainterStatechart`（落点：`src/l9-view/index.ts`、`src/l1-input/format-painter.ts`）。

### ADR-12：门禁遵循「编译期烙印防呆 + 成熟依赖图工具 + 变异证伪」，不手搓巨型别名分析器
- **直觉诱惑**：手写几千行正则/自定义 import 别名追踪器抓分叉，同时让写业务代码的同一个 AI 会话顺手补几个开心路径单测“变绿交差”。
- **撞上的物理不变量**：手搓静态别名还原曾膨胀至 2,740 行且性能退化 10 倍仍可绕过（领域 01 D5/D12）；同上下文自写自测极易产出“测试全绿、一碰就碎”的水测试（Blog #91）。
- **正向裁决**：① Branded Types 把越闸直写变成 `tsc` 编译错误；② 分层 DAG 交给成熟 `dependency-cruiser`，自定义 AST 守卫严控在 180 行内并配**违规注入自测**；③ 独立上下文编写零依赖 Oracle + `fast-check` Shrinking + 多端 DST，并用 `StrykerJS` 变异测试与 `dv` 语义分叉扫描检验真实杀伤力。
