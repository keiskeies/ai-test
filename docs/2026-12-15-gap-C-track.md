# 缺口台账 C —— 测试跟踪（逐页逐按钮）

> 总纲与裁定：[`2026-12-15-ms-parity-gap-ledger.md`](2026-12-15-ms-parity-gap-ledger.md)
> 对照物：`web/.tmp/ms-ui-track-perf.md`（MS 前端源码逐页清点）+ `web/.tmp/ms-live-walkthrough.md`（192.168.1.5 实站）
> —— 这两份是本轮调研的**工作稿**，在 gitignore 目录里，散会即失；本台账已把它的关键结论
> 连 `文件:行` 一起搬进来，**判据以本台账正文为准**，不要去找上面那两个路径。
> 现状物：`web/.tmp/tp-pages.md`（由 `web/scripts/parity/tp_pages_scan.py` 生成，可复跑）
> + 逐个 `web/src/pages/*.tsx` 源码核读（机器扫的清单只当索引，按钮存在性一律回源码确认）
> 后端缺口底座：`web/scripts/parity/gap_matrix.py` 的机械判定（本台账只为其配界面动作，
> 不重复报同一条能力缺口）
> 脑图专项的第二手证据：`D:/item/metersphere/test-track/frontend/src/business/common/minder/*` 逐行核读（file:line 见 §2）
> D 号域：D550–D589（测试跟踪全链）。第三方（Jira/禅道/Tapd/azure-devops/飞书项目）一律 `不做`、不分配 D 号。

## 1. 逐页对账表

| MS 页面/页签 | MS 上的动作（按钮级，逐个列） | TestPilot 对应页 | 现状 | 缺口 | D 号 | 优先级 | 备注 |
|---|---|---|---|---|---|---|---|
| **A. 功能用例** `#/track/case/all` · 列表页签 | `创建用例` | `/functional/cases` `fc-new` | 已有，缺 `functional:case:create` 不进 DOM | 无 | — | — | 同口径（MS `v-permission` 亦 removeChild） |
| 同上 | `导入`（下拉两项：按 Excel / 按 XMind） | 更多 → `按模板导入` / `导入脑图` | 已有 | 无 | — | — | TP 另有独立「下载 Excel 模板 / 下载脑图模板」两枚 |
| 同上 | `导出`（子菜单：导出 Excel / 导出 Xmind） | `全量导出` / `导出脑图` / `导出所选` | 已有（TP 多一枚「导出所选」） | 无 | — | — | |
| 同上 | 行内 `查看` `复制` `删除`（三件 simpleOperators） | 行首 ⋮：`编辑` `回收` `查看引用` | **`复制` 缺失** —— 只有「批量复制」，没有单条复制 | 功能用例行内「复制」 | D550 | P1 | MS `TestCaseList.vue` simpleOperators → `openCaseEdit({type:'copy'})`；TP `functionalCases.tsx:1466-1490` |
| 同上 | 批量 `批量编辑`（可选属性 = 标签 / 版本 / 自定义字段） | 行 ⋮ 内 `批量编辑`（可改 = 优先级 / 模块 / 需求单号 / 标签） | 标签已补（2026-12-18）；版本/自定义字段仍不进批量 | 无 | — | — | D551 已实现（标签：替换/追加/删除三模式，与单条 PATCH 同口径）。版本/自定义字段后端裁定不进批量（批量改=把 N 条设成同一份，语义是「覆盖」不是「编辑」，见 CaseBatchUpdateIn docstring） |
| 同上 | 批量 `批量移动`（模块树弹窗 + 按名称搜索） | 无独立动作（靠批量编辑改「模块」下拉） | 缺独立「移动到」把手；后端 BATCH_MOVE 亦缺（gap-matrix A） | 功能用例批量移动到模块树 | D552 | P1 | 移动弹窗要点：模块树 + 名称搜索 + 可移入「未规划」 |
| 同上 | 批量 `批量复制` | `批量复制`（D233） | 已有 | 无 | — | — | |
| 同上 | 批量 `关联需求`（平台级联 + `other` 自填名称） | 批量编辑内「需求单号」自由填写 | 单号可填；平台级联不做 | 无 | — | 不做 | 业主裁定：第三方需求平台不做 |
| 同上 | 批量 `生成依赖图谱` | 详情页「依赖图谱」抽屉（@xyflow/react + elkjs，前置→当前→后置三层，可导出 SVG） | 已有 | 无 | — | — | 2026-12-18 已实现（8ad611f）：数据与前后置卡同源 relations，不另起端点；空态不摆假门 |
| 同上 | 批量 `添加至公共用例库`（MS 侧标 x-pack） | 单条走详情页 / 新建脚部「保存并添加到公共用例库」 | 缺批量入口 | 批量加入公共用例库 | D554 | P2 | 公共库在 TP 是自有功能，按自有完备度算，不因 MS 是企业版而豁免 |
| 同上 | 回收站行内 `恢复` `彻底删除` + 批量两件 | 回收站视图四件齐 | 已有 | 无 | — | — | |
| 同上 | 关注 / 取消关注 + `我关注的` 视图 | 星标 + 我关注的（后端视图轴） | 已有 | 无 | — | — | |
| 同上 | 表头设置（勾选=显隐、拖动=列序、列宽持久化） | 列设置面板（默认收起列已合规） | 已有 | 无 | — | — | 列宽是否持久化未证 → §5 疑点 Q3 |
| 同上 | 行拖拽排序（无字段排序时才放行） | 列表行拖拽（AdminTable dragSort + sortCases 整批提交） | 已有 | 无 | — | — | 2026-12-11 已实现：`moveTo` 把 fromId 挪到 toId 整批提交 `POST /functional-cases/sort` 后重取；回收站/单行时不放行 |
| 同上 | `列表 ↔ 脑图` 图标切换 | `fc-view-list` / `fc-view-mind`（结构 / 工作视图两档） | 已有 | 无 | — | — | 脑图交互全集单列 §2 |
| **B. 用例详情** `#/track/case/edit/:caseId` | 右上 `编辑` `关注/已关注` `更多`（添加到公共库 / 复制 / 删除） | 页头 `返回列表` `刷新` `添加到公共用例库` `关注` | 缺「更多」组（页内复制 / 页内删除） | 详情页复制 / 删除入口 | D556 | P2 | 复制态 MS 会加 `_copy` 后缀并拉源附件元数据 |
| 同上 | 底部 `保存` `保存并新建` `保存并添加到公共用例库` `取消` | 详情页只有 `保存`（列表新建抽屉才有三件） | 缺「保存并新建」；无取消、无脏态 | 详情页保存流（保存并新建 + Ctrl+S + 未保存离开拦截） | D557 | P1 | MS `handleCtrlSEvent` + `listenGoBack` + `is-change-confirm`；TP 无键盘保存，改完直接走人会静默丢 |
| 同上 | 页签 `用例详情` | 主栏第一张卡（名称/前置/步骤/备注/描述） | 已有 | 无 | — | — | |
| 同上 | 前置条件 / 备注 / 描述 = 富文本（可贴图） | `Input.TextArea` 纯文本 | 缺富文本与贴图 | 用例文本字段富文本化（贴图） | D558 | P2 | MS 富文本自定义字段另有一整批（`richTextCustomFields`），同一条覆盖 |
| 同上 | 步骤区 `文本描述 ↔ 步骤描述` 切换（写 `stepModel`） | 只有步骤表一种 | 缺文本模式 | 用例「文本描述」形态 | D559 | P2 | 计划录入侧 TEXT 模式给「步骤描述/预期结果/实际结果」三块，与 D566 联动 |
| 同上 | 步骤行内 `插入` `复制` `删除`（首行且唯一行时删除禁用） | 只有「添加步骤」+ 删 | 缺插到第 N 行前、缺复制行 | 步骤行插入与复制 | D560 | P2 | |
| 同上 | 页签 `关联用例`（下拉四类：接口用例/接口场景/UI 场景/性能测试 + 取消关联） | `AutomationLinks` | 类型集合待核 → §5 疑点 Q1 | 视 Q1 结论 | — | — | |
| 同上 | 页签 `关联缺陷`（下拉两项：**新建缺陷** / 关联已有缺陷；搜索框；取消关联） | `DefectLinksCard`（只有「关联已有」+ 取消） | 缺「在用例详情里直接新建缺陷并自动关联」 | 用例详情内新建缺陷 | D561 | P1 | MS `case.create_defect` 受 `PROJECT_TRACK_ISSUE:READ+CREATE` 门；TP 有 `defect:defect:create` 位却没这根把手 |
| 同上 | 页签 `依赖关系`（前置用例/前置接口/后置… + 点标题开图谱 + `添加`） | `RelationsCard` 清单 + 添加 | 缺图谱（同 D553） | 见 D553 | D553 | P2 | 同一缺口不重复计号 |
| 同上 | 页签 `评论`（+ 悬浮常驻评论框） | `CaseComments` | 已有 | 无 | — | — | |
| 同上 | 页签 `变更记录`（时间/用户/变更字段/变更前/变更后） | `ChangeHistoryCard` | 已有 | 无 | — | — | |
| 同上 | 附件（`添加附件` hover 两项：本地上传 / 从文件库关联） | `Attachments` | 待核第二入口 → §5 疑点 Q2 | 视 Q2 结论 | — | — | |
| 同上 | 右侧基础信息 hover 就地编辑（模块/自定义字段/版本/关联需求/标签） | 侧栏常驻表单 + 底部一个「保存」 | 形状不同（集中保存 vs 逐项自动保存） | 无 | — | — | 两种都成立，不算缺口；「离开不保存」的风险由 D557 承担 |
| 同上 | 只读态（有 READ 无 EDIT → 进只读而非报错） | 字段 `disabled={!canUpdate}` | 已有 | 无 | — | — | TP 额外满足「无权限按钮不渲染」，严于 MS |
| 同上 | 版本历史（`MxVersionHistory`：compare/checkout/create/del/setLatest） | 无版本历史 | 不做 | 无 | — | 不做 | MS 侧 `v-xpack` + `hasLicense()`，社区版不留痕 |
| **C. 测试计划** `#/track/plan/all` 列表 | `创建测试计划` | `新建计划` | 已有 | 无 | — | — | |
| 同上 | 行内 `执行`（列表行直接跑） | 无（`执行计划` 只在详情页） | 缺列表行执行 | 计划列表行内「执行」 | D562 | P2 | 复用 `POST /plans/{id}/execute`（D225），只是把手位置 |
| 同上 | 行内 `编辑` / `复制` / `删除` / `关注` / `归档` | 全有 | 已有 | 无 | — | — | 归档走 `:manage` 且只对未归档行渲染（终态无反归档） |
| 同上 | 行内 `定时任务`（cron + 生成器 + 预览 + 开关） | 行菜单「定时任务」→ lockedSubject 抽屉（类型/对象只读，自拉候选） | **已有**（commit 949ae89） | 计划行内定时任务入口 | D563 | P1 | gap-matrix A；与 D598 共用 ui/ScheduleTaskDrawer.tsx 抽屉 | 记 `PROJECT_TRACK_PLAN SCHEDULE` 缺；后端 `subject_type=plan` 已支持，缺的是把手 |
| 同上 | 状态列**单元格即下拉**（Prepare/Underway/Finished/Completed/Archived 五态直改） | 状态由执行结果现算 + 只有「归档」一个写手 | 形状不同 | 无 | — | — | TP 口径「计划状态由执行结果现算」是自觉设计，不判缺口（记 §5 Q4） |
| 同上 | 批量 `开关定时` / `批量移动` / `批量执行` / `批量删除` | 只有批量删除 | 缺三件批量 | 计划批量开关定时 / 批量移动 / 批量执行 | D564 | P1 | BulkBar 形态不算缺口；缺的是这三项能力本身 |
| 同上 | 列：`定时任务` `关注人` `功能用例数/接口用例数/场景用例数/UI 场景用例数/性能用例数`（分五类） | 「用例数」一个总数（分类型在 tooltip） | 缺分类型计数列 | 计划列表按用例类型分列计数 | D565 | P2 | 数据来自 D275 批量摘要，前端只做展示 |
| **D. 计划工作台** `#/track/plan/view/:planId` | 页签 `功能用例`（列表 / 脑图两形态） | `case-functional` + `minder` | 已有 | 无 | — | — | 脑图见 §2 |
| 同上 | 工具栏 `我的用例 / 全部用例` 切换 | 只有「我的待办」一档（评审页同款） | 缺「全部 ↔ 我的」双向切换 | 计划内用例「我的/全部」双向切换 | D566 | P2 | |
| 同上 | `关联用例` 弹窗（左树 + 右表 + 跨空间/跨项目选择 + 已选计数 + 同步关联接口/性能用例勾选） | `linkPicker`（本页项目内 + 按 ID 直连出口） | 跨项目关联缺失 | 跨项目关联用例进计划 | D567 | P2 | MS `isAcrossSpace` workspace 下拉 + `select-menu` 项目切换；TP 单项目边界 |
| 同上 | 列 `缺陷`（数量按钮 + hover 缺陷清单） | 无该列（缺陷在单独 `bugs` 页签） | 缺行内缺陷可见性 | 计划用例行「缺陷」列（数量 + 悬浮清单） | D568 | P2 | |
| 同上 | 列 `执行结果` = **行内下拉直改**（通过/失败/阻塞/跳过） | 「执行结论」走「记录结论」弹窗 | 形状不同（少一次点击） | 无 | — | — | TP 用弹窗换「一次写带备注/执行人」，不判缺口 |
| 同上 | 批量 `编辑`（可改 = 执行结果 + 执行人） | 只有批量摘除 | 缺批量改结论、批量改执行人 | 计划内用例批量记录结论 / 批量指派执行人 | D569 | P1 | MS 惯例 10 点名「批量编辑的 typeArr 每个列表都不同，是复刻最容易漏的对照点」；计划侧 typeArr = status + executor |
| 同上 | 行拖拽排序 | 有（`plan-link-drag-*`，仅在整页覆盖全部关联时放行） | 已有 | 无 | — | — | |
| 同上 | 行内 `取消关联` | `摘除` | 已有 | 无 | — | — | |
| **E. 结果录入抽屉**（`FunctionalTestCaseEdit`，100% 无头抽屉） | `返回` + **上一条 / 下一条**（跨页连续翻） | 无抽屉形态（弹窗记录结论 + 历史抽屉） | 缺连续录入流 | 计划结果录入抽屉（上下一条 + 就地实际结果） | D570 | P1 | 抽屉价值 = 跑计划时逐条批不用反复回列表；MS 左右 17/7 分栏，右栏录入 + 评论 |
| 同上 | STEP 模式：每步 **实际结果** textarea + **步骤结果** 下拉 | 无步骤级结论（只有用例级） | 缺步骤级结论 | 步骤级实际结果与结论 | D571 | P1 | MS `TestPlanCaseStepResultsItem` |
| 同上 | 文本模式：步骤描述 / 预期结果 / **实际结果** 三块 | 无 | 同 D559 + D571 | 见 D559/D571 | — | — | |
| 同上 | 右栏 `评论`（`ReviewComment default-type="PLAN"`） | 无（结论历史有，评论没有） | 缺计划内评论 | 计划结论附带评论 | D572 | P2 | |
| 同上 | 点用例号跳真实用例（无项目权限时禁用） | `onOpenCase` → `/functional/cases/:id` | 已有 | 无 | — | — | |
| **F. 计划内四类用例页签** `api` / `ui` / `load`（+ api 侧 radio 切 CASE/场景） | 各自：`关联用例` + 行内 `执行`/`取消关联` + 批量 `取消关联`/`执行`/`编辑`/`改环境` | `caseTabs.tsx` 五档（功能/接口/接口场景/UI/性能） | 页签齐；**执行 / 批量执行 / 批量改环境** 缺 | 计划内非功能用例的执行与批量动作 | D573 | P1 | TP 侧目前只有「摘除」；ADB 用例可挂但无类型页签（脚注已明说指路，不算缺口） |
| 同上（性能页签独有） | 行内 `修改配置`（压力/高级两页签弹窗） | 无 | 不做 | 无 | — | 不做 | 性能域不归本台账；且 MS 该按钮**无权限点 + 硬编码中文 tip**，本身是 MS 缺陷 |
| 同上 | 归档计划 → 关联/编辑/执行/批量全部禁用 | 归档行不渲染写把手 | 已有（更严） | 无 | — | — | 符合「无权限/不可用按钮不渲染」 |
| **G. 计划报告** `#/track/testPlan/reportList` | **独立列表页**（`重置` `查询` + 列：名称/计划名/创建人/创建时间/触发方式/状态/耗时/通过率 + 行内 `查看报告` `删除` + 批量删除 + 名称**内联改名**） | 无独立页（报告只在计划详情 `reports` 页签；`/plan-reports/:id` 是详情不是列表） | 缺报告列表页本体 | 计划报告列表页（菜单叶子 + 路由 + 批量删除） | D574 | P1 | `navRoute.contract` 会同时要求菜单叶子与路由表同步；改名/删除在 TP 详情页签已有 |
| 同上 | 报告抽屉 `导出报告`（整段被注释掉） | `/plan-reports/:id` 有 `导出 HTML` | TP 比 MS 活的多 | 无 | — | — | 「隐藏但存在」表：MS 源码里该按钮在 `<!-- -->` 内 |
| 同上 | 报告正文 6 段开关（`报告配置` 递归勾选树） | 无报告配置 | 缺 | 计划报告内容配置（段落勾选树） | D575 | P2 | MS `TestPlanReportEdit` → `editPlanReportConfig`；勾父自动勾全部子孙 |
| 同上 | 报告正文 `功能用例分析` 内页签：结果统计 / **缺陷列表** / 全部用例 / 失败 / 阻塞 / 跳过（带计数） | 单张明细表 + 生成时结论列 | 缺分档页签与缺陷清单 | 报告内「缺陷清单」页签 + 按结论分档页签（带计数） | D576 | P2 | MS 侧缺陷页签受 `PROJECT_TRACK_ISSUE:READ` 门 |
| 同上 | 报告概览卡（测试时间/运行模式/资源池/环境/总数/完成率/通过率 + 两条口径 tip） | `planReportDetail` Descriptions 八项 | 大体已有 | 无 | — | — | 分母为 0 画 `—` 已合规 |
| 同上 | 报告摘要编辑（`showEdit` 受 `PROJECT_TRACK_REPORT:READ+EDIT`） | `ReportSummaryBlock`（summaryTab 导出，详情页与报告页共用） | 已有 | 无 | — | — | |
| 同上 | 分享（有效期 + 复制链接） | `ShareButton targetType="plan_report"` | 已有 | 无 | — | — | |
| **H. 用例评审** `#/track/review/all` 列表 | `创建用例评审` + 左侧模块树 | `新建评审` + 模块树 | 已有 | 无 | — | — | |
| 同上 | 弹窗字段：名称 / 模块 / 评审人 / 结束时间 / **评审通过规则**（单人通过 \| 多人通过 + 规则说明）/ 标签 / 描述；编辑态多一个「评审状态」 | `review-field-name` / `-tags` / `-cases` / `-reviewers` + `pass_rule` 单选（单人/多人） | 已有 | 无 | — | — | TP 词表用 `multiple`（多人通过），语义比 MS 的 ALL 更清楚，不判缺口 |
| 同上 | 行内 `编辑` `删除` `关注` + 整行点击进评审 | 行 ⋮ `打开` `删除` + 行内星标 `review-follow-{id}`（D334，写位 `review:review:update`） | 已有 | 无 | — | — | 列表另有 `review-followed-only` 视图轴 |
| 同上 | 批量 `移动`（模块树） | `review-batch-move` | 已有（后端缺位见 gap-matrix A） | 已由 A 覆盖 | — | — | 界面把手已就绪 |
| **I. 评审工作台** `#/track/review/view/:reviewId` | `开始评审`（`PROJECT_TRACK_REVIEW:READ+REVIEW`） | 「评审」行内主操作 | 已有 | 无 | — | — | |
| 同上 | `关联用例` / `取消关联` / 批量取消关联 | 批量移除 + 行内移除 | 已有（界面把手齐） | 后端缺 RELEVANCE_OR_CANCEL 已记 A | — | — | |
| 同上 | 批量 `编辑`（typeArr = 评审结果 Again/Pass/UnPass + 评审人） | `批量评审` / `批量通过` / `批量不通过` / `批量改评审人` / `批量重审` | 已有（更细） | 无 | — | — | |
| 同上 | 弹窗 `ExecutorEdit`（改执行人）/ `StatusEdit`（改执行结果） | 无 | 评审场景里改执行结论/执行人 = MS 顺手带出来的计划侧动作 | 无 | — | — | 评审只判「通过/不通过」，执行结论属计划域，不照搬 |
| 同上 | 评审抽屉（90%）：`通过` `不通过` `评论` `下一条` `上一条` + 按通过规则决定**评论是否必填** | `pages/caseReview/ReviewWorkbench.tsx`：结论 + 意见 + 上一条/下一条待评审队列（`nextPendingIn` `:87-94`，只往后单调推进）+ 「不通过必须填写意见」前端门与后端 `comment_required` 两侧都留（`:350-351`） | 已有 | 无 | — | — | TP 队列口径（从他正看着的表取序）比 MS 的跨页 prev/next 更可解释；MS 侧「流程预览」块被注释，不做 |
| 同上 | 抽屉头部 hover popover 列**每个评审人各自的**评审状态 | `distribution` 分布表（分派/通过/不通过/待评审） | 已有等价面 | 无 | — | — | |
| 同上 | 评审评论（评审人 × 用例） | 有（`ACTION_LABEL` + 意见 + 有效/作废） | 已有（后端 COMMENT 能力缺位见 A） | 已由 A 覆盖 | — | — | |
| **J. 缺陷管理** `#/track/issue/platform` | `创建缺陷` `导入` `导出` + 行内 `编辑` `复制` `删除` + 批量删除 | 全部有（`defect-new` / `-import` / `-export` CSV+xlsx / `defect-edit` / `defect-copy` / `defect-del` / `defect-batch-delete`） | 已有 | 无 | — | — | TP「复制」还会带关联用例过去，严于 MS |
| 同上 | `同步缺陷`（图标按钮 + `IssueSyncSelect` 时间条件弹窗） | 无 | 不做 | 无 | — | 不做 | 业主裁定：第三方同步一律不做 |
| 同上 | 列 `缺陷平台` / `平台状态`（本地模板时后端把这两列移除） | 无这两列 | 不做 | 无 | — | 不做 | 同上 |
| 同上 | 批量编辑（MS 只有 `批量删除缺陷`） | `批量编辑标签` + `批量删除` | TP 比 MS 多一项 | 无 | — | — | |
| 同上 | 导出字段选择器（基础/自定义/其他三组 + 组级全选 + `id`/`title` 强制勾选 + localStorage 记忆） | 导出 CSV / Excel（全量或所选，字段固定） | 缺字段自选 | 缺陷导出字段自选 | D579 | P2 | |
| 同上 | 导入类型二选一：`覆盖`(Update) / `不覆盖`(Create) + 逐行错误清单 | 只有「按模板导入」 + 逐行错误清单 | 缺更新模式 | 缺陷导入「覆盖已存在」模式 | D580 | P1 | 只有 Create 模式的后果：改过的 xlsx 回灌只会重复建 |
| 同上 | 缺陷详情：标题(≤300) + 星标关注 + 自定义字段 + **平台状态流转** + 缺陷内容(必填) + 三页签 | `/defects/:id`：状态**工作流**（只列当前状态允许的去向，后端 409 把关）+ 严重程度/优先级/处理人/来源/标签 + 关联用例 + 附件 + 评论 + 变更记录 | 已有（自有状态机比 MS 的 transitions 更强） | 无 | — | — | 平台状态流转 = 第三方，不做 |
| 同上 | 缺陷内容 = 富文本（可贴图） | `Input.TextArea` 纯文本 | 缺贴图 | 缺陷描述富文本化（贴图） | D581 | P2 | 与 D558 同类但不同文件，独立计号 |
| **K. 跟踪首页** `#/track/home` | 七张卡（用例数 / 关联覆盖 / 缺陷数 / 用例维护 / 失败用例列表 / 评审列表 / 运行任务列表），每卡有 加载失败 / 无数据 两态 | `/track` 十张卡（缺陷概览 / 用例关联 / 计划失败用例 / 按等级 / 自动化覆盖率 / 责任人分布 / 评审率 / 待我评审 / 计划通过率 / 失败 TOP / 启用中的定时任务） | 卡片面 TP 更多；每卡独立降级已合规 | 见下一行 | — | — | 后端 `PROJECT_TRACK_HOME:READ` 缺位已记 A |
| 同上 | **每张卡都能下钻**：`@redirectPage` → 带 `dataSelectRange` 枚举（`thisWeekCount`/`uncoverage`/`notReviewed`/`reviewed`/`reviewSuccess`/`reviewFail`/`single:{id}`）回灌列表筛选条件 | **整页零跳转**（`track.tsx` 内 `nav(` / `Link` / `onClick` 实测零命中） | 首页是纯展示的「死图」 | 跟踪首页全卡下钻（点数字 → 带条件跳到对应用例/缺陷/计划列表） | D582 | P1 | MS 侧这是一份**必须照抄的映射表**（`dataSelectRange` 合法取值是硬编码枚举，不是搜索字段名）；TP 需把这映射落到 `web/src/shared/listFilters.ts` 一类词表里，别在页面各写一份 |
| 同上 | 运行任务列表里可**直接关掉定时**（带二次确认） | 启用中的定时任务卡只读 | 缺把手 | 首页定时开关把手 | D583 | P2 | |
| **L. 公共用例库** `/public-cases` | 树入口 `ModulePublicButton`（显示 `(publicTotal)`，MS 侧 `hasLicense()` 才渲染）+ 公共库列表 `PublicTestCaseList`（列 = `TRACK_PUBLIC_TEST_CASE`）+ 公共库模块树 `TestCasePublicNodeTree` + 详情上一条/下一条 | `/public-cases`：库列表（库名称/可见范围/条目数/创建人/更新时间）+ 条目列表（用例名称/优先级/来源项目/加入人/加入时间/操作）+ `复制到当前项目` / `新建公共库` / `保存授权` | 形状不同（TP 按「库」组织，MS 按「模块树」组织） | 公共库用例的模块树导航 | D584 | P2 | TP 的库模型比 MS 的 x-pack 公共库更实；缺的只是「库内按模块筛」这一根轴 |
| 同上 | 公共库浏览态：`上一个公共用例` / `下一个公共用例` / `关闭` | 无（点行开详情，详情页无翻页） | 缺翻页 | 用例详情「上一条 / 下一条」（列表语境） | D585 | P2 | 同一根把手在计划录入（D570）、评审（D578）、公共库三处都要，**一条缺口三处落地**，别拆成三个号 |

## 2. 脑图交互全集专项（逐条交互 × 三张矩阵）

**先钉三件源码事实**，下面三张矩阵全部以它们为前提：

1. **TP 三张脑图共用 `web/src/api/CaseMindmap.tsx`，实现是 antd `<Tree>`，不是画布**。挂载点与写权限：
   - 用例脑图 `web/src/pages/functionalCases.tsx:1533` → `canEdit={canUpdate}`（有结构写手）；另有只读「工作视图」档 `pages/functional/MindWorkbench.tsx`（`canEdit={false}` + 就地编步骤抽屉）。
   - 计划脑图 `web/src/pages/planDetail/minderTab.tsx:88` → `canEdit={false}`。
   - 评审脑图 `web/src/pages/caseReviewDetail.tsx:577` → `canEdit={false}`。
   `canEdit=false` 的物理含义（`CaseMindmap.tsx:267`/`:334`/`:356`）：**结构 ⋮ 菜单不渲染、顶部「新建便签/新建模块」不渲染、`draggable=false`** —— 符合本仓「不可用把手不进 DOM」的口径，但也意味着计划/评审两张图**一条写结构的能力都没有**。
2. **MS 自己注册的快捷键只有 2 个**：脑图热盒 `N` = 关联缺陷、`M` = 新建缺陷（`D:/item/metersphere/test-track/frontend/src/business/common/minder/minderUtils.js:638-672`），且**用例脑图与计划脑图挂载、评审脑图不挂**（`TestReviewMinder.vue:20-35` 未 import `addIssueHotBox`）。Tab/Enter/F2/Delete/Ctrl+Z/Ctrl+C/V 全部来自 `vue-minder-editor-plus@1.1.9`，**该库不在 MS 仓库里（无 node_modules），其按钮与键位全集不可证**。
3. **MS 全模块没有任何右键菜单**：`contextmenu|context-menu|@contextmenu|右键` 在 `D:/item/metersphere/test-track/frontend` 全量 grep **零命中**（子代理逐目录复核）。所以「右键菜单」这一条**不是「对齐 MS」的缺口，是业主裁定 2「对齐交互全集」自带的要求** —— 要补，但依据要按自有完备度写，不许在评审时说「MS 有」。

### 矩阵一：用例脑图（`/functional/cases` → 脑图 → 结构）

| # | 交互 | MS 上的做法（源码位置） | TestPilot 现状（源码位置） | 判定 | D 号 | 优先级 |
|---|---|---|---|---|---|---|
| 1-1 | 新建模块（根层） | 打「模块」标签建节点（`tagEditCheck` `minderUtils.js:504-522`） | 顶部 `minder-add-module`（`CaseMindmap.tsx:340`） | 已有 | — | — |
| 1-2 | 新建子模块 | 同上，父节点必须是模块 | 节点 ⋮ → `新建子模块`（`:276-278`） | 已有 | — | — |
| 1-3 | 新建便签 / 子便签 | 空白节点 = `isExtraNode`（`GET /minder/extra/node/list`） | `minder-add-note` + ⋮ `新建子便签` | 已有 | — | — |
| 1-4 | 改名（模块 / 便签） | 库内就地编辑节点文本 | ⋮ → `重命名…` → **弹 Modal 输入**（`openPrompt` `:107-137`，`:274-275`） | 有但非就地 | D586 | P2 |
| 1-5 | **改名（用例）** | 用例节点文本可直接改（模块节点 `disable=moduleDisable`，用例节点可写） | **死代码**：`PromptKind` 含 `"case"`、`promptTitle` 会出「重命名用例」（`:38`/`:325`），但全文件**零个** `openPrompt("case", …)` 调用点 | 缺（且已埋未接线的残口） | D586 | P2 |
| 1-6 | **就地改优先级** | 优先级选择器 + `priorityDisableCheck`（父节点带「用例」标签时禁用，`minderUtils.js:525-536`） | 无：用例叶只画 `#num`/名称/优先级 Tag/徽标（`caseLeaf` `:226-249`） | 缺 | D587 | P1 |
| 1-7 | 删除用例节点 | `del-confirm` 里**删用例不弹确认**，只有含模块才二次确认（`TestCaseMinder.vue:318-342`） | 无删除用例把手（脑图不承载删用例） | 缺（TP 更保守，可接受） | D586 | P2 |
| 1-8 | 删除模块节点 | `$confirm`「删除后, 此节点下的所有资源都会被删除, 请谨慎操作!」→ `minder.forceRemoveNode()` | ⋮ → `放入回收站` → Modal 确认（用例不删，恢复后原样回归，`:139-161`） | 已有（语义比 MS 安全） | — | — |
| 1-9 | 删除便签 | 同空白节点删除 | ⋮ → `删除便签` + 确认 | 已有 | — | — |
| 1-10 | **拖拽改父节点** | 库内拖动 + `move-confirm` 拦截 | `handleDrop`（`:176-224`）：用例→模块/未分类、模块→模块/根、便签→模块/便签/根 | 已有 | — | — |
| 1-11 | **拖拽排序（同层调序）** | `moveEnable = 无字段排序`（`TestCaseMinder.vue:138-141`），落库走顺序接口 | `dropToGap` 只把节点**移进落点的父节点**（`:182`），**不产生顺序**；`updateCase` 只发 `module_id` | 缺（能改父 ≠ 能排序） | D589 | P1 |
| 1-12 | 拖动的校验与文案 | 模块不许调序「模块不支持设置顺序!」；有字段排序时「当前存在字段排序，无法设置用例顺序，请切换至用例列表，取消字段排序!」 | 自有四条：「用例不能当父节点」「用例只能挂在模块下」「模块只能挂在模块下」「不能移动到自己的子树里」+「不是模块，不能把模块拖进去」 | 已有（等价强度） | — | — |
| 1-13 | 拖入未加载模块时补拉数据 | `movetoparent` → `loadNode`（`TestCaseMinder.vue:280-283`） | 无懒加载：整树一次取完（`functionalMinderApi.tree`） | 不适用（无分页懒加载） | — | — |
| 1-14 | 按层展开 + 每模块分页加载 | `expandtolevel` → `handleExpandToLevel`，每模块每页 **100** 条 + `type:'nextPage'` 伪节点（`minderUtils.js:55-135`/`:368-387`） | 全量一次取，超 `MIND_DEGRADE_THRESHOLD` 折到前 2 层 + 「展开全部」（`MindWorkbench.tsx:96-181`） | 形状不同（有降级方案） | — | — |
| 1-15 | **键盘流：Tab 建子节点 / Enter 建兄弟 / F2 改名 / Delete 删除 / 方向键走焦点** | Tab/Enter/F2/Delete 由 `vue-minder-editor-plus` 提供，**库不在仓内，键位全集不可证** | antd Tree 只给方向键焦点；`onPressEnter` 仅用于提交改名 Modal（`:368`）；无 Tab/F2/Delete | 缺 | D588 | P1 |
| 1-16 | 右键菜单 | **未发现**（见本节头部事实 3） | 无（⋮ 下拉是 click 触发） | 缺（自有要求，非对齐 MS） | D588 | P2 |
| 1-17 | 复制 / 粘贴节点 | `paste` 命令 + `handlePasteTip`（含未加载模块时提示但不拦）+ `handlePasteAfter`（`minderUtils.js:571-589`） | 无 | 缺 | D588 | P2 |
| 1-18 | 撤销 / 重做 | 未发现（`MINDER/` 目录 `undo|redo` 零命中） | 无 | 不缺（MS 亦无） | — | — |
| 1-19 | **在脑图里新建用例** | 给节点打「用例」标签即建（`buildSaveCase` `TestCaseMinder.vue:547-692`，一次事务落库） | 无：脑图不能建用例 | 缺 | D588 | P1 |
| 1-20 | **批量打标签**（选中多个节点一次打；模块向下递归、父节点同类标签清空） | `tagBatch` + `tagChildren` + `modifyParentNodeTag`（`minderUtils.js:462-488`/`:185-213`/`:241-253`） | 无（TP 节点根本没有标签体系） | 缺 | D588 | P1 |
| 1-21 | 缺陷热盒 `N`/`M`（关联/新建缺陷，要求用例已保存） | `addIssueHotBox`（`minderUtils.js:635-673`），未保存时提示硬编码中文「请先保存用例」 | 无 | 缺 | D578（与计划脑图树上缺陷同一把） | P2 |
| 1-22 | 全屏 | `MsFullScreenButton` + `--screen-left` 44px/150px 切换（`MsModuleMinder.vue:4`/`:190-196`/`:339-342`） | 无 | 缺 | D588 | P2 |
| 1-23 | 布局模式切换并记忆 | `:default-mold="3"` + `@moldChange` → `localStorage[minderKey+'minderModel']`（`:17`/`:23`/`:197-202`） | 无（Tree 只有一种画法） | 不适用（渲染器不同） | — | — |
| 1-24 | 未保存拦截（切视图/离开路由） | `is-change-confirm` + `store.isTestCaseMinderChanged`（`:27-29`/`:295-311`） | 无「未保存」概念（一步一请求，`CaseMindmap.tsx` 头部注释明说「不开第二写面」） | 不适用（设计选择） | — | — |
| 1-25 | 一次事务保存 / 失败回滚 | `POST /test/case/minder/edit` 一个事务 + `handleSaveError` 用 `originId` 还原 id（`minderUtils.js:559-569`） | 一步一请求，失败即停（`CaseMindmap.tsx:4-6` 明写这是自觉选择） | 不适用（设计选择） | — | — |
| 1-26 | 结构校验错误全集（7 条 i18n + 3 条硬编码中文 + 名称 ≤100/≤255 + 前置条件/备注各至多 1 + 其下不许有子节点 + 用例下至多两层） | `TestCaseMinder.vue:517-642`/`:684-691` | 后端有模块/用例边界校验；**脑图侧无「一个用例至多一个前置条件/备注」「用例下子节点不超过两层」这些形状约束**（TP 根本没有前置/备注子节点模型） | 不适用（数据模型不同） | — | — |

**矩阵一完成度**：26 条交互里 MS 侧真实存在 **22** 条（1-18/1-23/1-24/1-25 之外都算 MS 面）；TestPilot **已有 8** 条、**形状不同但已覆盖 4** 条、**不适用 6** 条、**真缺 8** 条 → **对 MS 面的覆盖率 ≈ 12/22 = 55%**。缺的 8 条集中在：就地改名（含用例名）、就地优先级、同层排序、键盘流、复制粘贴、脑图建用例、批量打标签、全屏。

### 矩阵二：计划脑图（`/plans/:id` → 脑图页签）

MS 侧计划脑图的**能力面比用例脑图窄得多**，这点必须先说清，否则会拿用例脑图的要求误判计划脑图：`TestPlanMinder.vue:221-239` 的保存 payload 只有 `{id, caseId, status}`，且 `!data.changed` 直接跳过 → **计划脑图在 MS 里也只能改「执行结论」，不能改名、不能改结构**（用例节点 `disable:true`，来自 `getParam()` 的 `isDisable:true`，`TestPlanMinder.vue:180`）。

| # | 交互 | MS 上的做法（源码位置） | TestPilot 现状（源码位置） | 判定 | D 号 | 优先级 |
|---|---|---|---|---|---|---|
| 2-1 | 树上直接打执行结论（通过/失败/阻塞/跳过） | 给用例节点**打标签**（tags = 通过/失败/阻塞/跳过，`TestPlanMinder.vue:69`），保存反解优先级 **失败 > 通过 > 阻塞 > 跳过**（`:229-237`） | 用例叶 `批结论` 按钮 → Modal 内 `Select`（`minderTab.tsx:49-73`）→ `executeFunctional`（按 `link_id` 写） | 已有（形状不同：标签 vs 下拉） | — | — |
| 2-2 | 结论徽标可见 | 标签画在节点上 | `planCaseBadge`：未执行 / 四态色 Tag（`:74-80`） | 已有 | — | — |
| 2-3 | 「未开始」也是可打的标签（`distinctTags` = 四态 + 未开始） | `TestPlanMinder.vue:105-107` | 结论词表 `FUNC_RESULTS` 四值 + 未执行徽标 | 已有等价 | — | — |
| 2-4 | **批量打结论**（选中多个节点一次打，模块节点向下递归全部用例） | `tagBatch` + `tagChildren`（先按需加载模块下用例再递归打标，`minderUtils.js:462-488`/`:185-213`） | **完全没有**：树上一次只能批一条（`link_ids:[c.link_id]`） | 缺 | D577 | P0 |
| 2-5 | 打结论时向上清父节点同类标签（避免父也带结论） | `modifyParentNodeTag`（`:241-253`） | 不适用（无标签模型） | — | — |
| 2-6 | 归档计划禁止批注 | `disableMinder = planStatus==='Archived' \|\| !hasPermission('PROJECT_TRACK_PLAN:READ+RUN')`（`:98-104`） | `onMarkResult={canFuncExec && !archived ? … : undefined}` → 按钮不进 DOM（`minderTab.tsx:91`） | 已有（更严） | — | — |
| 2-7 | 树上关联缺陷（`N`）/ 新建缺陷（`M`） | `addIssueHotBox` 挂载（`TestPlanMinder.vue:171`）+ `IssueRelateList` / `TestPlanIssueEdit(:is-minder)` | 无 | 缺 | D578 | P1 |
| 2-8 | 树上删除关联缺陷（选中缺陷节点 Delete → 直接取消关联，**不算脑图有改动**） | `handleMinderIssueDelete(name, true)`（`minderUtils.js:675-708`） | 无缺陷节点 | 缺（随 D578） | D578 | P1 |
| 2-9 | 双击缺陷节点打开缺陷编辑 | `listenDblclick` → `getIssuesForMinder`（`TestPlanMinder.vue:154-163`） | 无 | 缺（随 D578） | D578 | P2 |
| 2-10 | 点用例跳真实用例 | 用例节点 disable，走列表进抽屉 | `onOpenCase` → `/functional/cases/:id`（`:92`） | 已有 | — | — |
| 2-11 | **树上就地改结构（增删改用例、改父节点、排序）** | **MS 也不允许**（用例节点 disable、保存只发 status） | `canEdit={false}` → 不渲染 | 不缺（两侧同口径） | — | — |
| 2-12 | 作用域只画本计划的用例 | `POST /test/plan/case/list/minder/{p}/{s}` | `GET /plans/{id}/functional-minder`（`api/plan.ts:711`，D342 作用域树） | 已有 | — | — |
| 2-13 | 按层展开 + 每模块 100 条分页 + `下一页` 伪节点 | `handleExpandToLevel` + `appendNextPageNode` | 无（整棵作用域树一次取） | 不适用（数据量口径不同） | — | — |
| 2-14 | 脑图 / 列表切换 + 离开时未保存拦截 | `openMinderConfirm(..., 'PROJECT_TRACK_PLAN:READ+RUN')`（`TestPlanFunctional.vue:225`） | 无未保存概念（一步一请求） | 不适用 | — | — |
| 2-15 | 全屏 | 同 `MsModuleMinder` | 无 | 缺（与 1-22 同一把把手，不重复计号） | D588 | P2 |
| 2-16 | 结论写成功后脑图与状态卡同源重取 | MS 保存后本地重画 | `void loadMinder(); onStatusChanged();`（`:63`） | 已有 | — | — |

**矩阵二完成度**：16 条，MS 面 14 条（2-11/2-14 之外的可判项），TestPilot **已有 6**、**不适用 4**、**真缺 4**（2-4 批量结论、2-7/2-8/2-9 树上缺陷）→ **覆盖率 ≈ 8/12 = 67%**。其中 **2-4「批量打结论」判 P0**：它是计划脑图存在的唯一理由（跑计划时按模块一片一片批），现在只有单条按钮，跑一个大计划要在树上点几百次，主流程实际走不通。

### 矩阵三：评审脑图（`/reviews/:id` → 脑图）

| # | 交互 | MS 上的做法（源码位置） | TestPilot 现状（源码位置） | 判定 | D 号 | 优先级 |
|---|---|---|---|---|---|---|
| 3-1 | 树上打评审结论（通过 / 不通过） | 打标签，tags = `[通过, 不通过]`（`TestReviewMinder.vue:43`），`distinctTags` 另含 未开始/重新提审/评审中（`:88-90`），反解 **不通过 > 通过**（`:182-188`） | `caseBadge` 画 `ReviewStatus` Tag + `批结论` 走 `markReviewCase`（`caseReviewDetail.tsx:323-334`、`:579`） | 已有 | — | — |
| 3-2 | 「重新提审 / 评审中 / 未开始」也能在树上打 | `statusMap` 四态写回（`:131-144`） | 列表侧有 `批量重审`（`review-batch-rereview`），**树上只有 pass/fail** | 部分缺 | D577（与批量结论同一把：树上结论词表补全） | P2 |
| 3-3 | **批量打结论**（选中多节点、模块向下递归） | `tagBatch` + `tagChildren`（`:115-119` 调用） | 无 | 缺 | **D577 同一把实现，两处落地**（计划/评审共用 `CaseMindmap`） | P0 |
| 3-4 | 保存后额外把评审状态推到「评审中」 | 保存成功后**再打一次** `POST /test/case/review/edit/status/{reviewId}`（未 await、未处理失败，`TestReviewMinder.vue:151`） | 无此隐式二次写 | 不照抄（MS 这条是野代码：不 await、不报错） | — | — |
| 3-5 | **树上缺陷热盒 N/M** | **不挂载**（`TestReviewMinder.vue:20-35` 未 import `addIssueHotBox`） | 无 | 不缺（两侧同缺，且评审不该建缺陷） | — | — |
| 3-6 | 门控 | `!hasPermission('PROJECT_TRACK_REVIEW:READ+EDIT')` → `disabled`（`:85-87`） | `onMarkResult={canSubmit ? … : undefined}` → 不进 DOM | 已有（更严） | — | — |
| 3-7 | 作用域只画本评审的用例 | `POST /test/review/case/list/minder/{p}/{s}` | `GET /case-reviews/{id}/minder`（`api/review.ts:170`） | 已有 | — | — |
| 3-8 | 双击 / 拖拽 / 改结构 / 改名 | 一律不允许（用例节点 disable、保存只发 status） | `canEdit={false}` | 不缺 | — | — |
| 3-9 | 未保存拦截 | `openMinderConfirm(..., 'PROJECT_TRACK_REVIEW:READ+EDIT')`（`TestReviewFunction.vue:160`） | 无未保存概念 | 不适用 | — | — |
| 3-10 | 按层展开 + 分页 | 同计划 | 一次取完 | 不适用 | — | — |
| 3-11 | 全屏 | 有 | 无 | 缺（与 1-22 同把手） | D588 | P2 |
| 3-12 | 树上看「谁还没评」 | 无此面（只有抽屉头部的评审人状态 popover） | 树徽标只画聚合结论 | 两侧都薄；自有可加 | 不单独计号（自有增强，非 MS 面） | P2 |

**矩阵三完成度**：12 条，MS 面 8 条，TestPilot **已有 4**、**部分缺 1**、**不适用 4**、**真缺 1**（3-3 批量结论，与 2-4 同一把实现）→ **覆盖率 ≈ 5/6 = 83%**，三张图里最健康。

## 3. 缺口清单（按优先级）

计号规则：**D550–D589 共 40 号，全部用完、无跳段、无重号**。同一条能力在三张脑图共用一把实现时只占一个号（D577 / D588 / D586 都是这种「一处实现、多处落地」）。

### P0（阻断主流程）— 1 条

**D577 · 脑图上批量打结论（计划脑图 + 评审脑图同一把实现）**
- 缺什么：在脑图里框选多个用例节点（或选一个模块节点向下递归）一次打执行结论 / 评审结论。现在树上一次只能批一条。
- 为什么算 P0：计划脑图存在的**唯一理由**就是「按模块一片一片批」；MS 侧 `TestPlanMinder.vue:165-169` → `tagBatch`（`minderUtils.js:462-488`）会先按需加载模块下用例再递归打标（`tagChildren` `:185-213`）。TP 现在 `planDetail/minderTab.tsx:49-73` 的 `markPlanCase` 每次只发 `link_ids:[c.link_id]`，跑一个几百条用例的计划要在树上点几百次；**列表侧同样没有批量结论（见 D569）**，等于「计划内批量执行」这条主流程两面都断。
- MS 源码：`test-track/frontend/src/business/common/minder/minderUtils.js:462-488`（tagBatch）/ `:185-213`（tagChildren）/ `:241-253`（modifyParentNodeTag）；调用点 `TestPlanMinder.vue:165-169`、`TestReviewMinder.vue:115-119`。
- TestPilot 改哪里：`web/src/api/CaseMindmap.tsx`（加多选：`Tree` 的 `checkable` 或框选；给 `onMarkResult` 换成收 `MinderCase[]`）→ `web/src/pages/planDetail/minderTab.tsx`（`executeFunctional` 的 `link_ids` 本来就是数组，写端点不用改）→ `web/src/pages/caseReviewDetail.tsx`（`markReviewCase` 同样已收数组口径，走 `reviewApi` 批量端点）。**必须与 D569 同批交付，不许拆开**。

### P1（功能缺失）— 17 条

**D550 · 功能用例行内「复制」** — MS `TestCaseList.vue` simpleOperators 三件（查看/复制/删除）里 TP 只缺复制；TP 只有 `fc-copy`（批量）。改 `web/src/pages/functionalCases.tsx:1466`（行 ⋮ 加一项，复用批量复制端点的单元素形态）。

**D551 · 批量编辑的可改属性不全** — MS 批量编辑 `typeArr` = 标签 +（版本）+ 全部自定义字段；TP `functionalCases.tsx:950-989` 只有优先级/模块/需求单号。后果：想一次给 200 条打同一个标签只能逐条开抽屉。改 `functionalCases.tsx` 批量编辑抽屉 + `web/src/api/functional.ts` 的 batch-update 入参（缺什么字段以后端 schemas 为准）。

**D552 · 功能用例「批量移动到模块」** — MS `BatchMove`（标题 `test_track.case.batch_move_to`，内含模块树 + `test_track.module.search_by_name`）。gap-matrix A 已记后端 `PROJECT_TRACK_CASE BATCH_MOVE` 缺；**界面侧同样没有独立把手**（现在只能在批量编辑里选一个模块下拉，模块树层级不可见）。改 `backend/app/modules/functional/services.py`（新增批量移动服务）+ `web/src/pages/functionalCases.tsx` 行 ⋮ 菜单 + `web/src/api/functional.ts`。

**D557 · 用例详情页保存流（保存并新建 + Ctrl+S + 未保存离开拦截）** — MS `TestCaseEdit.vue` 底部四件 + `handleCtrlSEvent` + `listenGoBack` + `is-change-confirm`。TP `functionalCaseDetail.tsx:723` 只有一个「保存」，**改完点「返回列表」不拦、浏览器后退不拦，静默丢改动**。这条是「主流程上会丢数据」级别，不是体验。改 `web/src/pages/functionalCaseDetail.tsx`（脏态 + `usePrompt`/路由拦截）+ `web/src/ui/DetailPage.tsx`（可能需要脏态槽位）。

**D561 · 用例详情里直接新建缺陷** — MS `CaseIssueRelate.vue` 下拉两项（新建缺陷 / 关联已有缺陷），新建受 `PROJECT_TRACK_ISSUE:READ+CREATE` 门。TP `functionalCaseDetail.tsx:601-603` 的 `DefectLinksCard` 只有「关联已有」。后果：评审/执行发现一个问题要三步（切页 → 建缺陷 → 回来关联）。改 `functionalCaseDetail.tsx` 的 `DefectLinksCard` + 复用 `web/src/pages/defects.tsx` 的建缺陷抽屉（要抽成可复用件）。

**D563 · 计划行内「定时任务」入口** — MS `ScheduleMaintain`（cron + 生成器 + `crontab-result` 预览 + 开关 + 通知页签）。后端已支持 `subject_type=plan` / `plan_report`（`web/src/pages/schedules.tsx:116-117`），**缺的只是计划侧把手**：现在要给计划配定时得先去计划页复制 id、再去任务中心新建。改 `web/src/pages/plans.tsx` 行 ⋮ 加「定时任务」跳/开 `schedules` 抽屉（带 `subject_type=plan&subject_id=` 预填）。gap-matrix A 的 `PROJECT_TRACK_PLAN SCHEDULE` 界面侧由这条闭合。**【已有，commit 949ae89】**：plans.tsx 行菜单加「定时任务」项，开 lockedSubject 抽屉（与 D598 共用 ui/ScheduleTaskDrawer.tsx，主体类型 plan 与对象定死、只读，候选自拉单份）。

**D564 · 计划批量三件（开关定时 / 移动到模块 / 批量执行）** — MS `TestPlanList.vue` `publicButtons` 四项，TP 只有批量删除。改 `web/src/pages/plans.tsx:950` 的批量菜单 + `web/src/api/plan.ts`（批量开关定时要新端点；批量执行复用 `POST /plans/{id}/execute` 的循环或新增批量端点）。

**D569 · 计划内批量记录结论 / 批量指派执行人** — MS `FunctionalTestCaseList.vue` 批量编辑 `typeArr` = 执行结果(status) + 执行人(executor)。TP `planDetail/linksTab.tsx:309` 只有批量摘除。改 `web/src/pages/planDetail/linksTab.tsx`（批量菜单加两项）+ `web/src/api/plan.ts` 的 `executeFunctional`（`link_ids` 已是数组，直接可用）。**与 D577 同批交付。**

**D570 · 计划结果录入抽屉（上一条/下一条 + 就地实际结果）** — MS `FunctionalTestCaseEdit.vue`（100% 无头抽屉，左右 17/7）+ `ms-previous-next-button` 跨页翻。评审侧 TP 已经做了同款（`pages/caseReview/ReviewWorkbench.tsx`，含「只往后单调推进」的队列口径），**计划侧却没有**：批一条要回列表点一行。改 `web/src/pages/planDetail/`（新增 `execDrawer.tsx`，交互形状照 `ReviewWorkbench.tsx` 抄，写面走既有 `executeFunctional`）。

**D571 · 步骤级「实际结果 + 步骤结论」** — MS `TestPlanCaseStepResultsItem`：每行一个可编辑 `实际结果` textarea + 一个 `步骤结果` 下拉。TP 计划执行只有用例级结论（`FUNC_RESULTS` 四值）。后果：一条 10 步的用例第 3 步挂了，只能整条判失败，回归时看不出挂在哪一步。改 `backend/app/modules/testplan/`（结论要落到步骤粒度）+ `web/src/pages/planDetail/execModal.tsx`。

**D573 · 计划内非功能用例的执行与批量动作** — MS `TestPlanApiCaseList` / `TestPlanApiScenarioList` / `TestPlanUiScenarioList` 三张表都有行内 `执行` + 批量 `取消关联`/`执行`/`编辑`/`改环境`。TP `planDetail/caseTabs.tsx:171-201` 里非功能类型**只剩「摘除」**（文件头自己写明「只有结论列 + 行操作随类型分支」）。改 `planDetail/caseTabs.tsx`（行内执行按钮）+ `linksTab.tsx`（批量执行/批量改环境）。

**D574 · 计划报告列表页** — MS 有一级页 `#/track/testPlan/reportList`（独立菜单 + 列 + 行内查看/删除 + 批量删除 + 名称内联改名）。TP 的报告只在计划详情 `reports` 页签里，**没有跨计划的报告清单**：想找「上周所有跑出来的计划报告」只能一个计划一个计划点进去。改 `web/src/app.tsx`（加 `plan-reports` 路由）+ `web/src/layout/navMenu.tsx`（g-tracking 加叶子，注意 `navRoute.contract.test.ts` 会同时对账菜单叶子与路由表）+ 新页 `web/src/pages/planReports.tsx` + `web/src/api/plan.ts` 的报告列表入参（要支持不按 planId 过滤）。

**D578 · 计划脑图树上的缺陷动作（关联 / 新建 / 取消关联 / 双击查看）** — MS `addIssueHotBox`（`minderUtils.js:635-673`，键 `N`/`M`）在计划脑图挂载（`TestPlanMinder.vue:171`），删缺陷节点走 `handleMinderIssueDelete(name, true)`（`:675-708`）。TP 计划脑图完全没有缺陷维度。改 `web/src/api/CaseMindmap.tsx`（缺陷节点类型 + 把手）+ `planDetail/minderTab.tsx` + 复用 `defect` 的建缺陷抽屉。评审脑图 MS 也不挂（`TestReviewMinder.vue:20-35` 未 import），**所以这条只补计划脑图，别顺手加到评审脑图**。

**D580 · 缺陷导入「覆盖已存在」模式** — MS `IssueImport.vue` 导入类型二选一：`Update`=`commons.cover` / `Create`=`commons.not_cover`。TP `defects.tsx:903` 只有「按模板导入」（=Create）。后果：把 xlsx 改完回灌只会重复建一遍。改 `web/src/pages/defects.tsx` 导入弹窗加模式 + `backend/app/modules/defect/` 导入服务按 num 命中更新。

**D582 · 跟踪首页全卡下钻** — MS `TrackHome.vue` 每张卡 `@redirectPage` → `redirectPage(page,type,selectType,projectId)` 拼路由参数，`TestCaseList.getData()` 再把 `dataSelectRange` 枚举回灌成筛选条件（`thisWeekCount`/`thisWeekRelevanceCount`/`uncoverage`/`coverage`/`notReviewed`/`reviewed`/`reviewSuccess`/`reviewFail`/`single:{id}`）。TP `web/src/pages/track.tsx` 十张卡**零个 `nav(`/`Link`/`onClick`**（实测 grep 零命中）——首页只能看，看到「未结 47」得自己切去缺陷页再手动筛。这条判 P1 而不是 P2：首页的产品价值全在下钻，死图的首页等于没有首页。**实现要求**：映射表要落进 `web/src/shared/listFilters.ts` 一类共享词表（本仓口径：枚举进 `shared/`，不在页面各写一份），列表页侧要有对应的接参入口（`functionalCases.tsx` / `defects.tsx` 的筛选初始化）。

**D587 · 脑图就地改优先级** — MS 节点上直接选优先级，`priorityDisableCheck`（`minderUtils.js:525-536`）只禁用「父节点带用例标签」的节点（即用例子节点选不中优先级，**不是**按 P0–P3 分级禁用）。TP `CaseMindmap.tsx:226-249` 的用例叶只画一个 `Tag`。改 `CaseMindmap.tsx`（叶上放 `Select`，写 `functionalApi.updateCase({priority})`，缺 `functional:case:update` 不渲染）。

**D588 · 用例脑图交互补全（键盘流 / 右键菜单 / 复制粘贴 / 脑图建用例 / 批量打标签 / 全屏 / 删用例节点）** — 业主裁定 2 点名「脑图必须做到：节点增/删/改、拖拽排序与改父节点、右键菜单、键盘流、字段就地编辑」，所以这一组是**自带要求**，不是对齐 MS。逐项的事实与依据分开写清楚：右键菜单在 MS **未发现**（全模块 grep 零命中），Tab/Enter/F2/Delete 的键位来自 `vue-minder-editor-plus@1.1.9` 且**该库不在 MS 仓库内**（无 node_modules），所以「MS 到底哪些键能用」不可证 —— 补的时候按本仓自己的键位约定做，别声称照抄。脑图建用例在 MS 是「给节点打『用例』标签」（`TestCaseMinder.vue:547-692`）。批量打标签 TP 根本没有标签节点模型，要么补标签模型要么明确降级为「批量改优先级/责任人」，**这条要在评审时先定方案再开工**。改 `web/src/api/CaseMindmap.tsx`（主战场）+ `web/src/pages/functionalCases.tsx`。

**D589 · 脑图同层拖拽排序** — MS 的 `move-confirm` 只管「能不能拖」，顺序落库另有接口；`moveEnable = 列表无字段排序`（`TestCaseMinder.vue:138-141`）。TP `handleDrop`（`CaseMindmap.tsx:176-224`）把 `dropToGap` 解释成「落进落点的父节点」（`:182`），**只改父、不产生顺序**：能改父节点 ✓，同层调序 ✗。这与 D555（列表行排序）是同一个「顺序」概念的两个面，建议同批做、共用后端顺序字段。改 `backend/app/modules/functional/`（用例顺序 + 模块顺序）+ `CaseMindmap.tsx` + `functionalCases.tsx`。

