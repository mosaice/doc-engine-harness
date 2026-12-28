/**
 * Bilingual (中文 / English) UI copy + denial-code plain-language mapping.
 * Zero dependencies so workbench components and unit tests can share it.
 */

export type Locale = "zh" | "en";

export const LOCALE_STORAGE_KEY = "docengine.locale";
export const DEFAULT_LOCALE: Locale = "zh";

const ZH = {
  app: {
    brand: "DocEngine",
    tagline: "分页文档引擎 v0.1",
  },
  topbar: {
    modeGroupAria: "工作区模式",
    modeEditorLabel: "编辑文档",
    modeEditorTip: "编辑文档模式：像 Word / Google Docs 一样直接在白纸上输入、排版、加批注",
    modeLabLabel: "架构透视",
    modeLabTip:
      "查看九层架构实时运行（透视热力图、事务窄腰、历史回溯、双画布协同演练），也用于验收演示",
    templateLabel: "模板",
    templateAria: "选择文档模板",
    templateTip: "切换示例模板（会替换当前文档内容）",
    newLabel: "新建",
    newTip: "新建一篇空白文档（会替换当前内容）",
    openLabel: "打开",
    openTip: "打开本地 .docjson 文件（会把当前内容替换为该文件）",
    saveLabel: "保存",
    saveTip: "把当前文档保存为 .docjson 文件下载到本地",
    importLabel: "导入 MD",
    importTip: "导入 Markdown（.md）文件并转换为分页文档",
    exportLabel: "导出 MD",
    exportTip: "把当前文档导出为 Markdown（.md）文件",
    clearDraftLabel: "清除草稿",
    clearDraftTip: "清除浏览器本地自动保存的草稿；刷新后会回到默认模板",
    fileGroupAria: "文件操作",
    annotationsLabel: "批注",
    annotationsTip: "打开或收起「批注与书签」面板（当前 {n} 条）",
    annotationsAria: "批注与书签面板",
    syncLiveLabel: "协同中 · {role}",
    syncStandaloneLabel: "独立模式",
    syncRoleLeader: "主标签",
    syncRoleFollower: "跟随标签",
    syncLiveTip:
      "多标签页实时协同：已开启。主标签（Leader）负责统一排序并广播修改，跟随标签（Follower）自动同步；点击可切换为独立模式。当前版本 v{v}。",
    syncStandaloneTip:
      "多标签页实时协同：当前为独立模式，本页编辑不会同步到其他标签页。点击开启协同，然后在同一浏览器新开标签页打开本地址即可看到实时协同。",
    langGroupAria: "界面语言",
    langZhLabel: "中文",
    langEnLabel: "EN",
    langTip: "切换界面语言（中文 / English）；当前：{current}",
    helpLabel: "帮助",
    helpTip: "打开「帮助 / 快速上手」：三步上手、特殊能力入口说明与验证命令",
    helpAria: "帮助与快速上手",
  },
  toolbar: {
    aria: "格式工具栏",
    acceptanceGroupLabel: "验收 / 开发",
    titleEnabled: "{label}：{tip}{shortcut}",
    shortcutSuffix: "（快捷键 {shortcut}）",
    titleUnavailable: "{label}：暂不可用 —— {reason}",
    titleTimeTravel:
      "{label}：当前处于「历史快照回溯」只读预览，暂时无法编辑；请点右上角「回到实时」后再操作",
    annotationInSubflowReason: "页眉或页脚中暂不支持添加批注或书签，请先退出回到正文后再操作",
    openLabLabel: "架构透视",
    openLabTip:
      "跳到架构透视：查看九层内核实时运行、分页复用热力图、历史回溯与双画布协同演练（验收演示入口）",
  },
  viewport: {
    subflowBadge: "页眉页脚编辑",
    subflowEditingHeader: "正在编辑第 {sec} 节页眉",
    subflowEditingFooter: "正在编辑第 {sec} 节页脚",
    inheritLabelOn: "沿用上一节：开",
    inheritLabelOff: "沿用上一节：关",
    inheritTip: "开启后本节的页眉/页脚跟随上一节一起变化；关闭后本节可以单独设置自己的页眉/页脚",
    inheritAria: "是否沿用上一节页眉页脚",
    exitSubflowLabel: "退出回到正文",
    exitSubflowTip: "结束页眉/页脚编辑，回到正文继续写作",
    addCommentTitle: "添加批注",
    addBookmarkTitle: "添加书签",
    commentPlaceholder: "输入批注内容，按 Enter 保存…",
    bookmarkPlaceholder: "输入书签名称，按 Enter 保存…",
    annotationInputAria: "批注或书签内容输入框",
    saveLabel: "保存",
    saveTip: "保存批注/书签（Enter）",
    cancelLabel: "取消",
    cancelTip: "放弃本次添加（Esc）",
    zoneBody: "正文",
    zoneHeader: "页眉编辑中",
    zoneFooter: "页脚编辑中",
    zoneTipBody: "当前编辑区域：正文。双击页面顶部或底部空白边缘可进入页眉/页脚编辑",
    zoneTipHeader: "当前编辑区域：页眉。点右侧「退出回到正文」返回正文编辑",
    zoneTipFooter: "当前编辑区域：页脚。点右侧「退出回到正文」返回正文编辑",
    floatHudTip: "当前选中的环绕图框：可直接拖动调整位置，按 Ctrl/⌘+Z 撤销",
    caretStatus: "第 {page}/{total} 页",
    caretStatusTip: "光标位于第 {page}/{total} 页（字符位置 {pos}）",
    caretStatusAria: "光标位置",
    floatHudLabel: "环绕图框 · {w}×{h}px",
  },
  annotations: {
    title: "批注与书签",
    closeLabel: "关闭",
    closeTip: "收起批注与书签面板",
    empty: "还没有批注或书签。先选中文字，再点击工具栏的「添加批注」或「添加书签」。",
    commentKind: "批注",
    bookmarkKind: "书签",
    cardTip: "点击跳转到这段文字所在的位置：{text}",
    cardRange: "第 {from}–{to} 字",
    panelAria: "批注与书签面板",
    listAria: "批注与书签列表",
  },
  lab: {
    subviewBarLabel: "架构透视视图：",
    viewXrayLabel: "实时透视",
    viewXrayTip: "在文档旁边实时叠加：分页复用热力图、事务窄腰检查器、历史快照回溯（只看不改）",
    viewDualOtLabel: "双画布协同演练",
    viewDualOtTip:
      "左右两块画布分别扮演两个协作者，可拦截、乱序投递同步包并演练「只撤销自己」的选择性撤销",
    xraySummary:
      "你在看：每一次输入或排版后，文档经过九层内核的完整过程。右侧可以叠加各种可视化标记，点页码格可直接跳到对应页。",
    dualOtSummary:
      "左边白纸是协作者 A，右边白纸是协作者 B，中间是在途同步包。你可以乱序投递、全部放行，或只撤销某一方的编辑，观察两边最终是否变成完全一致。",
  },
  xray: {
    panelAria: "实时透视检查器面板",
    panelTitle: "实时透视检查器",
    panelSubtitle: "只读观察：每次输入或排版后九层内核的处理过程，不会改动文档内容",
    overlaysTitle: "画布叠加层",
    overlaysSubtitle: "在左侧页面上叠加显示排版调试标记，只影响显示不影响文档",
    liveBadge: "实时透视",
    overlayReuseLabel: "页码复用角标",
    overlayReuseTip:
      "每页右上角显示「第 1 页 · 复用」（绿色）或「第 1 页 · 重排」（橙色）角标，一眼看出哪些页被复用了",
    overlayLineBoxesLabel: "行盒边界",
    overlayLineBoxesTip: "用细框标出每一行文字的排版盒子与换行位置",
    overlayFloatObstaclesLabel: "浮图排斥区域",
    overlayFloatObstaclesTip: "用半透明框标出环绕图框占用的区域，正文会自动避开它排版",
    overlayDynamicAtomsLabel: "动态域热区",
    overlayDynamicAtomsTip: "高亮 {PAGE}/{NUMPAGES} 等自动字段的位置（字段内部不可直接输入）",
    overlaySubflowRegionsLabel: "页眉/页脚区域",
    overlaySubflowRegionsTip: "标出每页页眉与页脚子流占据的范围",
    heatmapTitle: "分页复用热力图（===）",
    heatmapSubtitle:
      "绿色 = 精确复用上一帧排版结果（===），橙色 = 本次击键后重新排版；点击任意页码格跳转到该页",
    heatmapSummary: "复用 {reused} / {total} 页（{pct}%）· 本次排版耗时 {ms}",
    legendPrefix: "图例：",
    statusUntouchedPrefix: "前段未变",
    statusReflowed: "已重排",
    statusEarlyExit: "收敛边界（上一帧 === 本帧）",
    statusReusedSuffix: "后缀复用（===）",
    cellTip: "第 {page} 页：{status} · {lines} 行 · {floats} 个浮图；点击跳转到该页",
    waistTitle: "事务窄腰检查器（L4 → L5）",
    waistSubtitle: "每次修改先在 L4 仲裁校验，再拆成 L5 的原子步骤；下面是三阶段校验与步骤明细",
    txBadge: "事务 #{seq} · 来源：{origin} · 区域：{zone}",
    originLocal: "本地输入",
    originRemote: "协同远端",
    originUndo: "撤销",
    originRedo: "重做",
    originLoad: "加载文档",
    originTimeTravel: "历史回溯",
    zoneBody: "正文",
    zoneHeader: "页眉",
    zoneFooter: "页脚",
    stageAdmission: "准入校验",
    stageMarkerSettlement: "标记与批注结算",
    stageStructuralSeal: "结构收尾",
    stagePassed: "通过",
    stageFailed: "拦截",
    stageRepairs: "自动修复 {n} 处",
    stepsTitle: "L5 原子步骤（{n} 步）",
    stepsEmpty: "在上方输入一个字或套用格式，这里会显示拆解出的 L5 步骤。",
    travelTitle: "历史快照回溯（只读）",
    travelSubtitle:
      "拖动滑块或点 ◀ ▶ 回到过去查看每一步的状态；回溯期间编辑会被暂时屏蔽，点「回到实时」恢复正常编辑",
    returnLiveLabel: "回到实时",
    returnLiveTip: "退出历史回溯预览，回到最新状态并恢复编辑",
    prevLabel: "上一步",
    prevTip: "上一步：查看更早的历史快照",
    nextLabel: "下一步",
    nextTip: "下一步：向最新状态前进",
    sliderTip: "拖动滑块浏览历史快照（只读预览，不会修改文档）",
    sliderAria: "历史快照滑块",
    readOnlyBanner:
      "正在查看历史快照 {cur} / {max}（只读预览；期间收到 {n} 个远端同步包，回到实时后应用）",
    readoutLive: "第 {cur} / {max} 帧（实时）",
    readoutReadonly: "第 {cur} / {max} 帧（只读预览）",
  },
  otLab: {
    presetsLabel: "冲突预设：",
    preset1Label: "预设 1：同时改格式 + 输入文字",
    preset1Tip:
      "两位协作者同时编辑：A 把一段文字加粗，B 同时插入文字；用于演示乱序投递后如何重排（OT）并最终一致",
    preset2Label: "预设 2：同时输入 + 仅撤销 Peer A",
    preset2Tip:
      "两人同时输入文字：先同步两边，再只撤销 Peer A 的编辑；用于演示 Peer B 的修改不会被打回",
    peerALabel: "Peer A（协作者 A）",
    peerATip: "左侧画布：可直接点击并输入文字，模拟第一位协作者",
    peerBLabel: "Peer B（协作者 B）",
    peerBTip: "右侧画布：可直接点击并输入文字，模拟第二位协作者",
    versionTip: "该画布当前的文档版本号",
    convergedLabel: "已收敛 · CONVERGED：两边文档完全一致（v{n}）",
    divergedLabel: "暂未一致 · DIVERGED / IN-FLIGHT（{n} 个同步包在途）",
    convergenceTip:
      "两边文档逐字一致时显示绿色 CONVERGED；如果还有同步包没投递或两边有差异，会显示橙色 DIVERGED",
    queueTitle: "在途同步包队列",
    deliverOutOfOrderLabel: "乱序投递",
    deliverOutOfOrderTip:
      "把队列里的同步包故意按倒序投递给另一端，检验重排（OT）后两边仍能一致（队列为空时不可用）",
    flushAllLabel: "全部放行",
    flushAllTip: "立即按顺序投递全部在途同步包（队列为空时不可用）",
    undoPeerALabel: "仅撤销 Peer A",
    undoPeerATip: "只撤销 Peer A 自己的最近一次编辑，Peer B 的修改保持不变（并向 B 广播撤销包）",
    undoPeerBLabel: "仅撤销 Peer B",
    undoPeerBTip: "只撤销 Peer B 自己的最近一次编辑，Peer A 的修改保持不变",
    inFlightTitle: "在途同步包",
    queueEmpty: "队列为空 —— 在左右任意一块画布上输入，或点上面的预设。",
    deliverLabel: "投递",
    deliverTip: "只投递这一个同步包到另一端（可多次点击制造乱序）；内容：{summary}",
    packetOrigin: "{from} → 服务端（基于 v{v}）",
    rebaseLogTitle: "重排记录（OT）",
    rebaseEmpty: "还没有投递过同步包。",
    rebaseEntryTip: "投递记录 #{seq}：{summary}",
    rebaseRebasedHint: "橙色条目表示该同步包在对方先提交后做了重排（OT）",
  },
  help: {
    title: "帮助 / 快速上手",
    subtitle: "多页分页文档引擎 v0.1（React 工作台 + 虚拟化多画布 + 九层内核）",
    closeLabel: "关闭",
    closeTip: "关闭帮助（Esc）",
    introTitle: "这是什么",
    introBody:
      "一个多页分页文档引擎 v0.1：在浏览器里像用 Word / Google Docs 一样写长文档（自动分页、页眉页脚、表格跨页、批注、实时协同），底层是九层可验证内核，并附带架构透视与验收工具。",
    stepsTitle: "三步上手",
    step1Title: "1. 直接在白纸上打字",
    step1Body:
      "点击中间白纸区域即可输入；支持中文输入法、鼠标拖选、按住 Shift 扩展选区、Ctrl/⌘+A 全选、Ctrl/⌘+Z 撤销。",
    step2Title: "2. 试试顶部工具栏",
    step2Body:
      "加粗 / 标题 1 / 插入表格 / 插入环绕图框；双击页面顶部或底部空白边缘可直接编辑页眉页脚。每个按钮悬停都有中文解释。",
    step3Title: "3. 体验进阶能力",
    step3Body:
      "拖动环绕图框、添加批注；把「模板」切到「167 浮图压力文档」看 88 页长文档的流畅滚动；再开一个新标签页体验多标签实时协同。",
    capsTitle: "特殊能力入口对照表",
    capsHint:
      "下面这些是本引擎特有的能力，入口都在顶部栏 / 工具栏，鼠标悬停按钮也会看到同样的解释：",
    capsColumns: ["入口（工具栏按钮）", "点了会发生什么", "试一下"],
    caps: [
      {
        entry: "环绕图框",
        what: "在正文旁插入一个可拖动的浮动图框，正文会自动在它周围换行；拖动即可改位置，Ctrl/⌘+Z 一步撤销。",
        tryIt: "把光标放在一段文字里 → 点「环绕图框」→ 在白纸上拖动它看文字重新环绕。",
      },
      {
        entry: "插入分节符 / 切换横竖版",
        what: "把文档分成多个「节」，每一节可以有自己的纸张方向（纵向 / 横向）和页眉页脚。",
        tryIt: "点「插入分节符」另起一节，再点「切换横/竖版」看这一节变成横向。",
      },
      {
        entry: "当前页码 {PAGE} / 总页数 {NUMPAGES}",
        what: "插入会自动更新的页码 / 总页数字段；它们是整体字段，退格需按两次才会删除，防止误删。",
        tryIt: "点「编辑页眉」进入页眉后插入，再看每一页页眉自动更新。",
      },
      {
        entry: "隐藏空白页边",
        what: "压缩非末页多余的空白页边距（页眉、页脚也会暂时收起），让长文档浏览更紧凑；只影响显示，不改正文内容。",
        tryIt: "切到「167 浮图压力文档」后开关它，对比页面之间的空白。",
      },
      {
        entry: "只读模式",
        what: "开启后整篇文档禁止编辑，适合演示或评审时防误操作；再点一次恢复可编辑。",
        tryIt: "开启后在正文打字，会看到「只读模式」的提示。",
      },
      {
        entry: "结构保护（修订守卫）",
        what: "开启后拦截分节、表格行增删等结构性改动，定稿阶段防误改；正文文字仍可修改。",
        tryIt: "开启后再点「插入表格」或「删除当前行」，会被拒绝并说明原因。",
      },
      {
        entry: "添加批注 / 添加书签",
        what: "给选中的文字加上批注或书签；右上角「批注」按钮会显示数量，右侧面板可点击跳回原文。",
        tryIt: "选中一段文字 → 点「添加批注」→ 输入内容回车 → 在右侧面板点卡片跳回。",
      },
      {
        entry: "多标签页实时协同",
        what: "在同一浏览器再开一个标签页打开本页面，两边会实时同步；主标签（Leader）统一排序，跟随标签自动对齐，主标签关闭后自动切换。",
        tryIt: "点右上角「协同中」按钮确认开启 → 新标签页打开同一地址 → 任意一边打字看另一边同步。",
      },
      {
        entry: "格式刷（单击 / 双击）",
        what: "把一处文字的格式复制到别处：把光标放在带格式的文字上（或选中它），点「格式刷」，再拖选要刷的目标文字。单击只用一次，双击可连续刷多段（再点一次或按 Esc 取消）。",
        tryIt: "把一段文字加粗 → 点「格式刷」→ 拖选另一段文字。",
      },
    ],
    shortcutsTitle: "常用快捷键",
    shortcuts: [
      { keys: "Ctrl/⌘ + Z", action: "撤销" },
      { keys: "Ctrl/⌘ + Shift + Z 或 Ctrl/⌘ + Y", action: "重做" },
      { keys: "Ctrl/⌘ + B", action: "加粗" },
      { keys: "Ctrl/⌘ + I", action: "斜体" },
      { keys: "Ctrl/⌘ + U", action: "下划线" },
      { keys: "Ctrl/⌘ + A", action: "全选" },
    ],
    verifyTitle: "验证入口（开发者 / 验收）",
    verifyHint: "在仓库根目录执行以下命令即可复验：",
    verifyRows: [
      {
        cmd: "pnpm exec playwright test",
        what: "真实 Chromium 端到端验收（合成像素墨迹、点击坐标、协同、文件往返、界面与双语），0 重试 0 报错",
      },
      {
        cmd: "REQUIRE_DV=1 node scripts/gate.ts --force deep",
        what: "全量门禁：Biome / 类型检查 / 依赖与架构守卫 / 单测 / 性质测试 / Playwright / Stryker 变异 / 重复代码扫描",
      },
      {
        cmd: "node scripts/check-no-lore.ts",
        what: "文档去黑话与 E2E 禁用固定等待校验",
      },
      {
        cmd: "pnpm exec vite build",
        what: "生产构建",
      },
    ],
    verifyWhereTitle: "结果看哪里",
    verifyWhere:
      "命令结果直接看终端输出；Playwright 失败时会在 test-results/agent-diagnostics/<用例名>/ 生成 report.json 与 failure-tab-0.png 诊断包；更完整的说明见仓库根目录 README.md 的「快速开始」「界面入口导览」「验证入口」。",
    readmeHint: "README.md 的「快速开始」与「验证入口」小节有对应的中英文说明。",
    archNote:
      "想了解引擎内部？点顶部【架构透视】查看九层运行流水、分页复用热力图与双画布 OT 演练。",
  },
  onboarding: {
    hint: "第一次使用？点右上角「帮助」查看快速上手与能力说明",
    dismissLabel: "知道了",
    dismissTip: "关闭这条新手提示",
  },
  steps: {
    kindReplace: "替换文字",
    kindMark: "改格式",
    kindAttr: "改段落属性",
    kindAnnotation: "批注 / 书签",
    opAdd: "应用",
    opRemove: "移除",
    withDetail: "{label}：{detail}",
    withMore: "{label}（{more}）",
    markBold: "加粗",
    markItalic: "斜体",
    markUnderline: "下划线",
    replaceSummary: "替换第 {from}–{to} 字，写入 {n} 字",
    attrSummary: "修改位置 {pos} 的块属性",
    attrSummaryRoot: "修改整篇文档的属性",
    markSummary: "{op}{mark} · 第 {from}–{to} 字",
    annotationSummary: "{action}（{kind}）· 第 {from}–{to} 字",
    moreSteps: "另有 {n} 步",
    noChange: "无变化",
    deliveryRebased: "重排 {from}→{to}：{summary}（v{fromV}→v{toV}）",
    deliveryDelivered: "已投递 {from}→{to}：{summary}（v{v}）",
    rawStepLabel: "原始步骤",
    names: {
      insert_text: "插入文字",
      enter_key: "换行分段",
      delete_backward: "退格删除",
      delete_forward: "向前删除",
      toggle_bold: "加粗",
      toggle_italic: "斜体",
      toggle_underline: "下划线",
      insert_hard_break: "插入换行",
      set_paragraph_align: "段落对齐",
      set_heading_level: "标题级别",
      toggle_list: "切换列表",
      insert_table: "插入表格",
      insert_table_row: "下方加行",
      delete_table_row: "删除当前行",
      clear_table_cells: "清空单元格",
      insert_num_pages: "插入总页数",
      insert_floating_box: "插入环绕图框",
      add_annotation: "添加批注 / 书签",
      remove_annotation: "移除批注 / 书签",
      insert_section_break: "插入分节符",
      set_section_orientation: "切换横 / 竖版",
      insert_page_number: "插入页码",
      paste: "粘贴",
      undo: "撤销",
      redo: "重做",
      selective_undo: "选择性撤销",
      selective_redo: "选择性重做",
      ot_rebase: "远端重排",
      upsert: "保存",
      remove: "删除",
      annotation: "批注",
      bookmark: "书签",
    },
  },
  toasts: {
    templateLoaded: "已加载模板：{name}",
    openedFile: "已打开 {name}",
    openFailed: "打开 .docjson 失败：{message}",
    saved: "已保存 document.docjson",
    imported: "已导入 {name}",
    importFailed: "导入 Markdown 失败：{message}",
    exported: "已导出 document.md",
    draftCleared: "已清除本地保存的草稿",
    syncEnabled: "已开启多标签页实时协同",
    syncDisabled: "已切换为独立模式",
    snapshotSynced: "已同步实时文档快照（v{v}）",
    timeTravelBlocked: "正在查看历史快照（只读预览），请先点「回到实时」再编辑",
  },
};

export type UiCopy = typeof ZH;

const EN: UiCopy = {
  app: {
    brand: "DocEngine",
    tagline: "Paged engine v0.1",
  },
  topbar: {
    modeGroupAria: "Workspace mode",
    modeEditorLabel: "Edit Document",
    modeEditorTip:
      "Editing mode: type, format and annotate directly on the page like Word / Google Docs",
    modeLabLabel: "Architecture Lab",
    modeLabTip:
      "See the 9-layer engine running live (reuse heatmap, narrow waist, time travel, dual-canvas OT lab); also used for acceptance demos",
    templateLabel: "Template",
    templateAria: "Choose a document template",
    templateTip: "Switch sample templates (replaces the current document)",
    newLabel: "New",
    newTip: "Start a blank document (replaces current content)",
    openLabel: "Open",
    openTip: "Open a local .docjson file (replaces current content)",
    saveLabel: "Save",
    saveTip: "Download the current document as a .docjson file",
    importLabel: "Import MD",
    importTip: "Import a Markdown (.md) file and convert it into a paged document",
    exportLabel: "Export MD",
    exportTip: "Export the current document as a Markdown (.md) file",
    clearDraftLabel: "Clear Draft",
    clearDraftTip: "Clear the locally saved draft; reload returns to the default template",
    fileGroupAria: "File actions",
    annotationsLabel: "Comments",
    annotationsTip: "Open or close the Comments & Bookmarks panel ({n} items)",
    annotationsAria: "Comments and bookmarks panel",
    syncLiveLabel: "Live · {role}",
    syncStandaloneLabel: "Standalone",
    syncRoleLeader: "Leader",
    syncRoleFollower: "Follower",
    syncLiveTip:
      "Multi-tab live sync: ON. The leader tab orders and broadcasts edits; follower tabs follow automatically. Click to switch to standalone mode. Current version v{v}.",
    syncStandaloneTip:
      "Multi-tab live sync: standalone mode. Edits here are not shared with other tabs. Click to enable sync, then open this URL in a second tab of the same browser.",
    langGroupAria: "Interface language",
    langZhLabel: "中文",
    langEnLabel: "EN",
    langTip: "Switch interface language (中文 / English); current: {current}",
    helpLabel: "Help",
    helpTip:
      "Open Help / Quick Start: 3-step onboarding, special capability guide and verification commands",
    helpAria: "Help and quick start",
  },
  toolbar: {
    aria: "Formatting toolbar",
    acceptanceGroupLabel: "Acceptance / Developer",
    titleEnabled: "{label}: {tip}{shortcut}",
    shortcutSuffix: " ({shortcut})",
    titleUnavailable: "{label} — Unavailable: {reason}",
    titleTimeTravel:
      "{label} — Unavailable during Time-Travel Read-Only Preview. Click “Return to Live” to edit again",
    annotationInSubflowReason:
      "Comments and bookmarks are unavailable inside headers or footers; return to the body text first",
    openLabLabel: "Architecture Lab",
    openLabTip:
      "Jump to Architecture Lab: watch the 9-layer engine live, page reuse heatmap, time travel and dual-canvas OT rehearsal (acceptance demo entry)",
  },
  viewport: {
    subflowBadge: "Header / Footer",
    subflowEditingHeader: "Editing header of section {sec}",
    subflowEditingFooter: "Editing footer of section {sec}",
    inheritLabelOn: "Link to previous: ON",
    inheritLabelOff: "Link to previous: OFF",
    inheritTip:
      "When ON, this section's header/footer follows the previous section; when OFF, this section keeps its own header/footer",
    inheritAria: "Link header/footer to previous section",
    exitSubflowLabel: "Back to Body",
    exitSubflowTip: "Leave header/footer editing and return to the body text",
    addCommentTitle: "Add Comment",
    addBookmarkTitle: "Add Bookmark",
    commentPlaceholder: "Type a comment, press Enter to save…",
    bookmarkPlaceholder: "Type a bookmark name, press Enter to save…",
    annotationInputAria: "Comment or bookmark text input",
    saveLabel: "Save",
    saveTip: "Save the comment/bookmark (Enter)",
    cancelLabel: "Cancel",
    cancelTip: "Discard this annotation (Esc)",
    zoneBody: "Body",
    zoneHeader: "Editing Header",
    zoneFooter: "Editing Footer",
    zoneTipBody:
      "Current editing area: body. Double-click the top or bottom page margin to edit headers/footers",
    zoneTipHeader: "Current editing area: header. Click “Back to Body” to resume body editing",
    zoneTipFooter: "Current editing area: footer. Click “Back to Body” to resume body editing",
    floatHudTip: "Selected floating box: drag it to move, press Ctrl/⌘+Z to undo",
    caretStatus: "Page {page}/{total}",
    caretStatusTip: "Caret is on page {page}/{total} (character position {pos})",
    caretStatusAria: "Caret position",
    floatHudLabel: "Floating box · {w}×{h}px",
  },
  annotations: {
    title: "Comments & Bookmarks",
    closeLabel: "Close",
    closeTip: "Collapse the comments and bookmarks panel",
    empty:
      "No comments or bookmarks yet. Select some text, then click “Add Comment” or “Add Bookmark” in the toolbar.",
    commentKind: "comment",
    bookmarkKind: "bookmark",
    cardTip: "Click to jump to this range: {text}",
    cardRange: "chars {from}–{to}",
    panelAria: "Comments and bookmarks panel",
    listAria: "Comments and bookmarks list",
  },
  lab: {
    subviewBarLabel: "Architecture Lab view:",
    viewXrayLabel: "Live X-Ray",
    viewXrayTip:
      "Overlay live views next to the document: page reuse heatmap, transaction narrow-waist inspector and read-only history time travel",
    viewDualOtLabel: "Dual-Canvas OT Lab",
    viewDualOtTip:
      "Two canvases act as two collaborators; intercept, deliver packets out of order and rehearse selective undo of one peer",
    xraySummary:
      "You are watching: what the 9-layer engine does on every keystroke or format. Toggle visual overlays on the right; click any page cell to jump to that page.",
    dualOtSummary:
      "The left page is collaborator A, the right page is collaborator B, and the middle column holds in-flight sync packets. Reorder, flush, or undo one peer only and watch whether both sides end up identical.",
  },
  xray: {
    panelAria: "Live X-Ray inspector panel",
    panelTitle: "Live X-Ray Inspector",
    panelSubtitle:
      "Read-only view: what the 9-layer kernel does on every edit, without touching the document",
    overlaysTitle: "Canvas Overlays",
    overlaysSubtitle:
      "Overlay layout debug markers on the pages; display only, never modifies the document",
    liveBadge: "Live X-Ray",
    overlayReuseLabel: "Page Reuse Badges",
    overlayReuseTip:
      "Show a “P1 · Reused” (green) or “P1 · Reflowed” (orange) badge on each page corner",
    overlayLineBoxesLabel: "Line Boxes",
    overlayLineBoxesTip: "Outline every laid-out text line box and its wrap boundary",
    overlayFloatObstaclesLabel: "Float Obstacles",
    overlayFloatObstaclesTip:
      "Shade the area occupied by floating wrap boxes that body text flows around",
    overlayDynamicAtomsLabel: "Dynamic Fields",
    overlayDynamicAtomsTip:
      "Highlight {PAGE}/{NUMPAGES} auto fields (typing inside them is not allowed)",
    overlaySubflowRegionsLabel: "Header / Footer Bands",
    overlaySubflowRegionsTip: "Mark the header and footer subflow regions on each page",
    heatmapTitle: "Page Reuse Heatmap (===)",
    heatmapSubtitle:
      "Green = exact reuse of the previous frame (===), orange = reflowed after this edit; click any page cell to jump there",
    heatmapSummary: "Reused {reused} / {total} pages ({pct}%) · layout {ms}",
    legendPrefix: "Legend:",
    statusUntouchedPrefix: "Untouched prefix",
    statusReflowed: "Reflowed",
    statusEarlyExit: "Convergence boundary (prev === next)",
    statusReusedSuffix: "Reused suffix (===)",
    cellTip: "Page {page}: {status} · {lines} lines · {floats} floats; click to jump there",
    waistTitle: "Transaction Narrow Waist (L4 → L5)",
    waistSubtitle:
      "Each edit is admitted at L4, then becomes L5 atomic steps; below are the 3 seal stages and the steps",
    txBadge: "tx #{seq} · from {origin} · zone {zone}",
    originLocal: "local",
    originRemote: "remote",
    originUndo: "undo",
    originRedo: "redo",
    originLoad: "load",
    originTimeTravel: "time travel",
    zoneBody: "body",
    zoneHeader: "header",
    zoneFooter: "footer",
    stageAdmission: "Admission",
    stageMarkerSettlement: "Marker Settlement",
    stageStructuralSeal: "Structural Seal",
    stagePassed: "PASS",
    stageFailed: "FAIL",
    stageRepairs: "{n} repairs",
    stepsTitle: "L5 Atomic Steps ({n})",
    stepsEmpty: "Type a character or apply a format above to inspect the L5 steps.",
    travelTitle: "History Time Travel (Read-Only)",
    travelSubtitle:
      "Drag the slider or press ◀ ▶ to inspect past states; editing is blocked while scrubbing, and resumes when you return to live",
    returnLiveLabel: "Return to Live",
    returnLiveTip: "Exit the history preview, return to latest state and resume editing",
    prevLabel: "Previous",
    prevTip: "Previous: inspect an earlier snapshot",
    nextLabel: "Next",
    nextTip: "Next: move toward the latest state",
    sliderTip: "Drag to browse history snapshots (read-only preview, never modifies the document)",
    sliderAria: "History snapshot slider",
    readOnlyBanner:
      "Viewing history frame {cur} / {max} (read-only preview; {n} remote packets buffered and applied on return to live)",
    readoutLive: "Frame {cur} / {max} (live)",
    readoutReadonly: "Frame {cur} / {max} (read-only preview)",
  },
  otLab: {
    presetsLabel: "Conflict presets:",
    preset1Label: "Preset 1: Concurrent format + text insert",
    preset1Tip:
      "Two collaborators edit at once: A bolds a range while B inserts text; shows how out-of-order delivery is rebased (OT) to converge",
    preset2Label: "Preset 2: Concurrent edits + undo Peer A only",
    preset2Tip:
      "Both peers type text: sync first, then undo only Peer A's edit; shows that Peer B's edit is preserved",
    peerALabel: "Peer A (Collaborator A)",
    peerATip: "Left canvas: click and type to act as the first collaborator",
    peerBLabel: "Peer B (Collaborator B)",
    peerBTip: "Right canvas: click and type to act as the second collaborator",
    versionTip: "Current document version of this canvas",
    convergedLabel: "CONVERGED: DocA === DocB (v{n})",
    divergedLabel: "DIVERGED / IN-FLIGHT ({n} packets queued)",
    convergenceTip:
      "Green CONVERGED means both documents are identical word for word; orange DIVERGED means packets are still in flight or the sides differ",
    queueTitle: "In-Flight Packet Queue",
    deliverOutOfOrderLabel: "Deliver Out-of-Order",
    deliverOutOfOrderTip:
      "Deliver queued packets to the other side in reverse order to verify OT rebase still converges (disabled when the queue is empty)",
    flushAllLabel: "Flush All",
    flushAllTip: "Deliver every in-flight packet in order (disabled when the queue is empty)",
    undoPeerALabel: "Undo Peer A Only",
    undoPeerATip:
      "Undo only Peer A's latest edit; Peer B's edit stays intact (an undo packet is broadcast to B)",
    undoPeerBLabel: "Undo Peer B Only",
    undoPeerBTip: "Undo only Peer B's latest edit; Peer A's edit stays intact",
    inFlightTitle: "In-Flight Packets",
    queueEmpty: "Queue empty — type in Peer A or Peer B, or load a preset above.",
    deliverLabel: "Deliver",
    deliverTip:
      "Deliver just this packet to the other side (click several to force out-of-order); payload: {summary}",
    packetOrigin: "{from} → Server (base v{v})",
    rebaseLogTitle: "Rebase Transformation Log",
    rebaseEmpty: "No packets delivered yet.",
    rebaseEntryTip: "Delivery #{seq}: {summary}",
    rebaseRebasedHint: "Orange entries were rebased (OT) because the other side committed first",
  },
  help: {
    title: "Help / Quick Start",
    subtitle:
      "Multi-page document engine v0.1 (React workbench + virtualized canvases + 9-layer kernel)",
    closeLabel: "Close",
    closeTip: "Close help (Esc)",
    introTitle: "What is this?",
    introBody:
      "A multi-page paged document engine v0.1: write long documents in the browser like Word / Google Docs (auto pagination, headers & footers, cross-page tables, comments, live collaboration) on top of a verifiable 9-layer kernel, with an Architecture Lab for demos and acceptance.",
    stepsTitle: "Three steps to start",
    step1Title: "1. Type on the page",
    step1Body:
      "Click the white page and type; supports CJK IME, mouse drag selection, Shift+click extend, Ctrl/⌘+A select all, Ctrl/⌘+Z undo.",
    step2Title: "2. Try the toolbar",
    step2Body:
      "Bold / Heading 1 / insert table / insert floating wrap box; double-click the top or bottom page margin to edit headers and footers. Hover any button for a plain-language tooltip.",
    step3Title: "3. Try advanced capabilities",
    step3Body:
      "Drag a floating box, add a comment; switch Template to “167-Float Stress Corpus” to scroll an 88-page document; open a second tab to see multi-tab live sync.",
    capsTitle: "Special capability entry guide",
    capsHint:
      "These capabilities are specific to this engine; all entries live in the top bar / toolbar and show the same explanations on hover:",
    capsColumns: ["Entry (toolbar button)", "What happens", "Try it"],
    caps: [
      {
        entry: "Floating Wrap Box",
        what: "Inserts a draggable floating box beside the body text; text reflows around it. Drag to move, Ctrl/⌘+Z undoes in one step.",
        tryIt:
          "Put the caret in a paragraph → click “Floating Wrap Box” → drag it on the page and watch text wrap.",
      },
      {
        entry: "Section Break / Toggle Orientation",
        what: "Splits the document into sections; each section can have its own paper orientation (portrait/landscape) and headers/footers.",
        tryIt: "Click “Section Break” to start a section, then “Portrait / Landscape” to flip it.",
      },
      {
        entry: "Page {PAGE} / Total {NUMPAGES}",
        what: "Inserts auto-updating page number / total pages fields; they are atomic, so Backspace needs two presses to avoid accidental deletion.",
        tryIt: "Click “Edit Header”, insert them in the header and watch every page header update.",
      },
      {
        entry: "Hide Whitespace",
        what: "Compresses extra blank page margins on non-final pages (headers and footers are hidden temporarily too) so long documents scroll tighter; display only, never edits content.",
        tryIt: "Switch to “167-Float Stress Corpus” and toggle it to compare page gaps.",
      },
      {
        entry: "Read-Only Mode",
        what: "Locks the whole document against editing, handy for demos and reviews; click again to restore editing.",
        tryIt: "Turn it on and try typing in the body to see the read-only notice.",
      },
      {
        entry: "Structural Guard (Revision Guard)",
        what: "Blocks structural edits such as section breaks and table row insertion/deletion while finalizing; body text stays editable.",
        tryIt:
          "Turn it on and click “Insert Table” or “Delete Row” to see the plain-language rejection.",
      },
      {
        entry: "Add Comment / Add Bookmark",
        what: "Attaches a comment or bookmark to the selected text; the Comments button shows the count and the side panel jumps back to the range.",
        tryIt:
          "Select text → click “Add Comment” → type and press Enter → click the card in the panel to jump back.",
      },
      {
        entry: "Multi-tab Live Sync",
        what: "Open this page in a second tab of the same browser and both tabs sync live; the leader tab orders edits, followers align automatically, and leadership fails over when the leader closes.",
        tryIt:
          "Click the “Live” pill to confirm sync is on → open the same URL in a new tab → type on either side.",
      },
      {
        entry: "Format Painter (single / double click)",
        what: "Copies formatting from the text at the caret (or the selected text): click once to paint one range, double-click to lock and paint many (click again or press Esc to cancel).",
        tryIt: "Bold a phrase → click “Format Painter” → drag over another phrase.",
      },
    ],
    shortcutsTitle: "Keyboard shortcuts",
    shortcuts: [
      { keys: "Ctrl/⌘ + Z", action: "Undo" },
      { keys: "Ctrl/⌘ + Shift + Z or Ctrl/⌘ + Y", action: "Redo" },
      { keys: "Ctrl/⌘ + B", action: "Bold" },
      { keys: "Ctrl/⌘ + I", action: "Italic" },
      { keys: "Ctrl/⌘ + U", action: "Underline" },
      { keys: "Ctrl/⌘ + A", action: "Select all" },
    ],
    verifyTitle: "Verification entry (developer / acceptance)",
    verifyHint: "Run these commands in the repository root to re-verify:",
    verifyRows: [
      {
        cmd: "pnpm exec playwright test",
        what: "Real Chromium E2E acceptance (composited ink pixels, click coordinates, collaboration, file round-trip, UI & bilingual) with 0 retries and 0 errors",
      },
      {
        cmd: "REQUIRE_DV=1 node scripts/gate.ts --force deep",
        what: "Full gate: Biome / typecheck / dependency & architecture guards / unit tests / property tests / Playwright / Stryker mutation / duplication scan",
      },
      {
        cmd: "node scripts/check-no-lore.ts",
        what: "Documentation jargon purge and banned E2E fixed-sleep check",
      },
      {
        cmd: "pnpm exec vite build",
        what: "Production build",
      },
    ],
    verifyWhereTitle: "Where to read results",
    verifyWhere:
      "Command results print to the terminal; when Playwright fails it writes report.json and failure-tab-0.png to test-results/agent-diagnostics/<test-slug>/; see README.md sections “Quick Start”, “UI Entry Guide” and “Verification Entry” for the full guide.",
    readmeHint:
      "README.md has matching Chinese and English sections for Quick Start and Verification Entry.",
    archNote:
      "Curious about the internals? Click “Architecture Lab” in the top bar for the 9-layer pipeline, reuse heatmap and dual-canvas OT rehearsal.",
  },
  onboarding: {
    hint: "First time here? Click “Help” in the top-right for quick start and capability guide",
    dismissLabel: "Got it",
    dismissTip: "Dismiss this onboarding hint",
  },
  steps: {
    kindReplace: "Replace text",
    kindMark: "Formatting",
    kindAttr: "Paragraph attributes",
    kindAnnotation: "Comment / bookmark",
    opAdd: "Apply",
    opRemove: "Remove",
    withDetail: "{label}: {detail}",
    withMore: "{label} ({more})",
    markBold: "bold",
    markItalic: "italic",
    markUnderline: "underline",
    replaceSummary: "Replace chars {from}–{to} with {n} chars",
    attrSummary: "Change block attributes at {pos}",
    attrSummaryRoot: "Change document-level attributes",
    markSummary: "{op} {mark} · chars {from}–{to}",
    annotationSummary: "{action} ({kind}) · chars {from}–{to}",
    moreSteps: "{n} more steps",
    noChange: "No change",
    deliveryRebased: "Rebased {from}→{to}: {summary} (v{fromV}→v{toV})",
    deliveryDelivered: "Delivered {from}→{to}: {summary} (v{v})",
    rawStepLabel: "Raw step",
    names: {
      insert_text: "Insert text",
      enter_key: "Split paragraph",
      delete_backward: "Backspace",
      delete_forward: "Delete",
      toggle_bold: "Bold",
      toggle_italic: "Italic",
      toggle_underline: "Underline",
      insert_hard_break: "Line break",
      set_paragraph_align: "Paragraph alignment",
      set_heading_level: "Heading level",
      toggle_list: "Toggle list",
      insert_table: "Insert table",
      insert_table_row: "Insert table row",
      delete_table_row: "Delete table row",
      clear_table_cells: "Clear cells",
      insert_num_pages: "Insert total pages",
      insert_floating_box: "Insert floating wrap box",
      add_annotation: "Add comment / bookmark",
      remove_annotation: "Remove comment / bookmark",
      insert_section_break: "Insert section break",
      set_section_orientation: "Toggle orientation",
      insert_page_number: "Insert page number",
      paste: "Paste",
      undo: "Undo",
      redo: "Redo",
      selective_undo: "Selective undo",
      selective_redo: "Selective redo",
      ot_rebase: "Remote rebase",
      upsert: "Save",
      remove: "Delete",
      annotation: "comment",
      bookmark: "bookmark",
    },
  },
  toasts: {
    templateLoaded: "Loaded template: {name}",
    openedFile: "Opened {name}",
    openFailed: "Failed to open .docjson: {message}",
    saved: "Saved document.docjson",
    imported: "Imported {name}",
    importFailed: "Failed to import Markdown: {message}",
    exported: "Exported document.md",
    draftCleared: "Cleared the saved local draft",
    syncEnabled: "Multi-tab live sync enabled",
    syncDisabled: "Switched to standalone mode",
    snapshotSynced: "Synced live document snapshot (v{v})",
    timeTravelBlocked:
      "Viewing a history snapshot (read-only). Click “Return to Live” before editing.",
  },
};

export const UI_COPY: Readonly<Record<Locale, UiCopy>> = { zh: ZH, en: EN };

export function isLocale(value: unknown): value is Locale {
  return value === "zh" || value === "en";
}

type ReadableStorage = Pick<Storage, "getItem">;
type WritableStorage = Pick<Storage, "setItem">;

/**
 * Single guarded entry point for optional browser storage: resolves the store (or an injected
 * fake in tests) and swallows every failure (private mode, disabled cookies, quota), returning
 * `fallback` so callers never crash and preferences still apply for the current session.
 */
function withStorage<T>(
  storage: ReadableStorage | WritableStorage | null | undefined,
  fallback: T,
  run: (store: Storage | ReadableStorage | WritableStorage) => T,
): T {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    return store ? run(store) : fallback;
  } catch {
    return fallback;
  }
}

export function readStoredLocale(storage?: ReadableStorage | null): Locale {
  return withStorage<Locale>(storage, DEFAULT_LOCALE, (store) => {
    const raw = (store as ReadableStorage).getItem(LOCALE_STORAGE_KEY);
    return isLocale(raw) ? raw : DEFAULT_LOCALE;
  });
}

export function storeLocale(locale: Locale, storage?: WritableStorage | null): void {
  withStorage<void>(storage, undefined, (store) => {
    (store as WritableStorage).setItem(LOCALE_STORAGE_KEY, locale);
  });
}

export const ONBOARDING_DISMISSED_KEY = "docengine.onboarding.dismissed";

/** Whether the first-run onboarding hint was dismissed in an earlier session. */
export function readOnboardingDismissed(storage?: ReadableStorage | null): boolean {
  return withStorage<boolean>(storage, false, (store) => {
    return (store as ReadableStorage).getItem(ONBOARDING_DISMISSED_KEY) === "1";
  });
}

/** Remembers that the onboarding hint was dismissed so it stays hidden after reloads. */
export function storeOnboardingDismissed(storage?: WritableStorage | null): void {
  withStorage<void>(storage, undefined, (store) => {
    (store as WritableStorage).setItem(ONBOARDING_DISMISSED_KEY, "1");
  });
}

/** Replaces `{name}` placeholders with values from `vars`. Unknown placeholders stay verbatim. */
export function formatCopy(
  template: string,
  vars: Readonly<Record<string, string | number>>,
): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) =>
    key in vars ? String(vars[key]) : whole,
  );
}

interface DenialCopy {
  readonly zh: string;
  readonly en: string;
}

/**
 * Plain-language explanations for engine denial codes.
 * Chinese strings tell a first-time user what happened and what to do next.
 */
export const DENIAL_COPY: Readonly<Record<string, DenialCopy>> = {
  READ_ONLY_DOCUMENT: {
    zh: "当前文档处于「只读模式」，请先点击工具栏的「只读模式」按钮解除",
    en: "Document is in read-only mode (turn off Read-Only in the toolbar)",
  },
  REVISION_STRUCTURAL_UNSUPPORTED: {
    zh: "已开启「结构保护」，定稿保护期间不允许分节、表格行增删等结构性改动",
    en: "Structural edits are blocked while Structural Guard is on",
  },
  SECTION_BREAK_INSIDE_TABLE_FORBIDDEN: {
    zh: "光标位于表格单元格内，表格里不能插入分节符",
    en: "Section breaks cannot be inserted inside a table cell",
  },
  SECTION_BREAK_IN_SUBFLOW_FORBIDDEN: {
    zh: "正在编辑页眉/页脚，这里不能插入分节符",
    en: "Section breaks are not allowed inside a header/footer",
  },
  SECTION_ORIENTATION_IN_SUBFLOW_FORBIDDEN: {
    zh: "正在编辑页眉/页脚，请先「退出回到正文」再切换横竖版",
    en: "Return to the body before toggling page orientation",
  },
  DYNAMIC_FIELD_INTERIOR_PROTECTED: {
    zh: "不能直接往自动页码等动态字段内部输入文字",
    en: "Cannot type directly inside an auto-updating field",
  },
  MIXED_FORWARD_TABLE_ROW_REJECTED: {
    zh: "选区从正文跨进了表格半行，请调整选区后再输入",
    en: "Adjust the selection: it spans a paragraph and part of a table row",
  },
  NO_TABLE_IN_CONTEXT: {
    zh: "仅当光标在表格内时可用",
    en: "Only available when the cursor is inside a table",
  },
  NESTED_TABLE_UNSUPPORTED: {
    zh: "光标已在表格单元格内，不支持再嵌套插入表格",
    en: "Cannot nest a table inside a table cell",
  },
  ANNOTATION_RANGE_INVALID: {
    zh: "请先选中一段文字，再添加批注或书签",
    en: "Select some text first, then add a comment or bookmark",
  },
  NO_ACTIVE_SUBFLOW_SESSION: {
    zh: "当前不在页眉/页脚编辑状态，请先点「编辑页眉」或「编辑页脚」",
    en: "Not editing a header or footer; click Edit Header / Edit Footer first",
  },
  SEAL_INVARIANT_NON_CONVERGENT: {
    zh: "这次修改未通过结构校验，已整笔撤销以保护文档一致",
    en: "The edit failed structural validation and was rolled back",
  },
  CLIPBOARD_PAYLOAD_CORRUPT: {
    zh: "剪贴板内容损坏，无法粘贴",
    en: "Clipboard payload is corrupt and cannot be pasted",
  },
  RESOURCE_TOO_LARGE_20MB: {
    zh: "插入的资源超过 20MB 上限",
    en: "The inserted resource exceeds the 20MB limit",
  },
  RESOURCE_MAGIC_MIME_UNSUPPORTED: {
    zh: "无法识别的文件格式，暂不支持插入",
    en: "Unrecognized file type; this media format is not supported",
  },
};

export function describeDenial(locale: Locale, code: string | undefined): string {
  if (!code) return locale === "zh" ? "当前状态下暂不可用" : "Not available in this state";
  const entry = DENIAL_COPY[code];
  if (entry) return entry[locale];
  return locale === "zh"
    ? `当前状态下暂不可用（${code}）`
    : `Not available in this state (${code})`;
}
