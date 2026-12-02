# MeterSphere 对照差距清单（2026-11-24 实测）

本清单以运行中的 MeterSphere 实例 `http://192.168.1.5:18000`（admin）为基准，
逐页只读采集后与本仓逐页核对。此前 `2026-11-20-metersphere-parity-audit.md` 的结论
主要来自源码/文档梳理，未做到实机逐页对照；本文件用来纠正这一个偏差。

> **2026-11-28 基线更正（读这份清单前先看这条）**：该实例与业主给的源码 `G:\meterspher` 经取证是
> **MeterSphere v2.10 LTS**（`G:\meterspher\pom.xml` 的 `<revision>` 为 `2.10`），而本清单的源码引用
> 走的是 `D:\item\metersphere`（v3.6.10-lts）。两处已按 v2.10 重判并作废：
> ① 本文 line 116 附近「需求关联，MS 走插件 C7」**错**——v2.10 是社区
> `TestCaseController.java:363 /batch/relate/demand` + `test_case.demand_id`；
> ② 本文 §P1 第 6 条「看板视图未做」**判错轴**——v2.10 全仓与实例 bundle 均无看板（看板是 v3 形态）。
> 完整差集与逐条证据见 `docs/2026-11-28-metersphere-v210-parity-audit.md`。本文其余条目仍有效。

## 0. 采集方法与边界

- MS 侧：登录后依次进入并读取 DOM，记录 **工具栏按钮/下拉项、表格列名、左侧树节点**。
  已采集页：接口定义、接口自动化（场景）、测试计划、功能用例、缺陷管理、测试报告。
- 本仓侧：按 `web/src/app.tsx` 路由 + 各页面源码逐列核对，行号见文中标注。
- 边界：只覆盖**列表页可见入口**，没有逐个弹窗/详情页穷举；MS 的「性能测试」「项目设置」
  「系统设置」未采集，因此本清单对这三块不下结论。

## 1. 可点击性（用户直接反馈的那类问题）

根因是 antd `Dropdown` 默认 `trigger=["hover"]`：点击不绑定打开动作 → 「点击无反应」；
悬浮时弹层随父组件重渲染反复挂载 → 「闪屏」。已统一改成 `trigger={["click"]}`：

| 位置 | 文件 | 状态 |
|---|---|---|
| 场景页「新建场景」 | `web/src/pages/scenes.tsx:597` | 已修，真机验证 |
| 模块树「更多」 | `web/src/api/ModuleTree.tsx:139` | 已修 |
| 脑图节点菜单 | `web/src/api/CaseMindmap.tsx:244` | 已修 |
| 列表模式「添加步骤」/ 行菜单 | `web/src/scene/ListMode.tsx:87`、`:248` | 已修 |
| 头像用户菜单 | `web/src/layout/shell.tsx:248` | 已修 |

真机验证（Chromium 1440×900、dpr=1）：点「新建场景」后菜单出现在按钮正下方
（按钮 bottom=171、菜单 top=175），完整在视口内；再点「空白场景」弹出「新建空白场景」。
此前自动化报的「菜单在 10403,6534 / 视口外」是自动化环境自身假象（960×632、dpr=1.25，
量到的是 antd 用于测宽的隐藏副本），不是产品缺陷。

**已补（D278）**：全站按钮/链接扫描完成——除上述 5 处外，其余候选均为
Dropdown/Popconfirm/Popover 的触发器（自动化把「触发器」误报成「按钮」），
未发现新的「点了没动静」入口。

## 2. 模块级差距（不是列宽问题，是整个能力缺）

| 项 | MS | 本仓 | 影响 |
|---|---|---|---|
| 性能测试 | 有独立模块（计划/报告/压测） | 无 | 整块缺失 |
| 标签体系 | 场景/接口/用例/计划都有「标签」列，可筛选 | 仅缺陷有 tags（`backend/.../defect/`） | 组织与检索维度缺一档 |
| 版本 | 列表有「版本」列 | `version` 只是乐观锁字段（`scenario/models.py:40`） | 不是同一个东西 |
| 场景多标签页 | 「场景列表」是可新建的标签页 | 单页 | 并行编辑多个场景受限 |
| 公共用例库 | 功能用例左树有「公共用例库」 | 无 | 跨项目复用缺 |
| 列表/看板切换 | 功能用例支持 | 只有列表 | 视图能力缺一档 |

## 3. 逐页对照

### 3.1 接口定义

- MS 列（15）：ID、接口名称、请求类型、责任人、**路径**、**标签**、**版本**、更新时间、
  **用例数**、**用例执行结果**、**用例通过率**、接口状态、**创建时间**、**描述**、操作
- 本仓列（8）：接口、方法、模块、状态、负责人、更新时间、最近结果、操作
  （`web/src/pages/api.tsx:715-795`）
- 缺：ID、路径、标签、版本、用例数、用例执行结果、用例通过率、创建时间、描述
- 工具栏：MS 有「协议下拉 / 运行环境 / API·CASE·文档 三视图 / 快捷调试」；本仓有
  导入、导出、新建、详情抽屉（定义/用例/引用三 tab），入口数量相当但分组不同

### 3.2 场景列表

- MS 列（16）：ID、场景名称、用例等级、状态、标签、版本、创建人、责任人、运行环境、
  更新时间、步骤数、执行结果、通过率、创建时间、定时任务、操作
- 本仓列（9）：名称、模块、优先级、最近结果、步骤数、定时、负责人、更新时间、操作
  （`web/src/pages/scenes.tsx:717-796`）
- 缺：**导入**（MS 工具栏有「导入」，且导出支持 MeterSphere / JMeter 两种格式；
  本仓只有批量条里的 JSON 导出，后端也没有场景导入端点）、ID、标签、版本、创建人、
  运行环境、通过率、创建时间
- 多标签页：缺（见 §2）

### 3.3 测试计划

- MS 列（21）：名称、状态、测试阶段、测试进度、所属项目、所属模块、计划开始、计划结束、
  实际开始、实际结束、标签、定时任务、通过率、创建人、功能用例数、接口用例数、
  场景用例数、UI 场景用例数、性能用例数、责任人、操作
- 本仓列（6）：名称、描述、归档、创建时间、更新时间、操作
  （`web/src/pages/plans.tsx:415-470`）
- 差距最大的一页：计划列表目前看不出「阶段/进度/起止时间/通过率/规模」，这些只在
  详情页（`web/src/pages/planDetail.tsx`）里有部分

### 3.4 功能用例

- MS 列（14）：ID、用例名称、**评审结果**、**标签**、所属模块、更新时间、创建人、
  创建时间、**用例描述**、**执行结果**、**责任人**、用例等级、**用例状态**、操作
- 本仓列（8）：ID、名称、优先级、模块、自定义字段、更新人、更新时间、操作
  （`web/src/pages/functionalCases.tsx:696-750`）
- 本仓反而更全的：脑图、统计、批量编辑、复制、导入/导出、自定义字段、回收站
- 缺：评审结果、标签、用例描述、执行结果、责任人、用例状态 六列 + 看板视图

### 3.5 缺陷管理

- MS 列（13）：缺陷ID、缺陷标题、**缺陷平台**、创建人、**缺陷来源**、缺陷描述、
  用例数、创建时间、更新时间、**严重程度**、处理人、状态、操作
- 本仓列（13）：ID、标题、状态、优先级、标签、自定义字段、处理人、关联用例、评论、
  关注、更新人、更新时间、操作（`web/src/pages/defects.tsx:522-620`）
- 缺：缺陷平台（与外部平台同步）、缺陷来源、严重程度（本仓用「优先级」近似）
- 本仓反而更全的：标签、自定义字段、评论、关注、回收站批量

### 3.6 测试报告

- MS 列（8）：名称、报告类型、创建人、创建时间、结束时间、触发方式、状态、操作；
  顶部「场景 / 用例」两个分栏
- 本仓列（8）：对象、触发、结果、通过率、步骤、耗时、环境、执行人、开始时间、操作
  （`web/src/pages/reports.tsx:189-219`）
- 缺：场景/用例分栏、报告类型；本仓多出 耗时/环境/步骤

## 4. 建议优先级

**P0（主流程/可用性）**
1. 场景「导入」入口 + 后端导入端点（MS 有，本仓整条链路没有）
2. 测试计划列表补：状态、测试阶段、测试进度、计划/实际起止、通过率、各类型用例数、责任人
3. 全站假按钮扫描（已修 5 处，其余未知）

**P1（高频组织/检索能力）**
4. 标签体系（场景/接口/功能用例三类实体）
5. 接口定义补列：路径、用例数、用例执行结果、用例通过率、描述、创建时间
6. 功能用例补列：评审结果、执行结果、责任人、用例状态、用例描述 + 看板视图
7. 缺陷补：缺陷来源、缺陷平台、严重程度
8. 场景列表多标签页

**P2（能力扩展）**
9. 版本（发布版本）概念
10. 性能测试模块
11. 报告「场景/用例」分栏与报告类型
12. 公共用例库

## 5. 下一步

等确认优先级后逐项实施，每项交付包含：改动 + 组件/接口测试 + 真机截图 +
台账（`docs/2026-11-22-d188-full-replication-ledger.md`）追加一节。

---

## 6. 落地状态（2026-11-24，D274–D286）

> §3 的列名快照保留采集时原样；本节只回填「这一轮做了什么、什么没做、为什么」。

| 优先级 | 项 | 状态 | 落点 / 不做的理由 |
|---|---|---|---|
| P0-1 | 场景导入 | ✅ D274 | 后端 `POST /scenario-import` + 前端「导入」；导出文件可回灌（id 重生成、graph 现算、整批 422）；往返/跨项目模块环境清理 4 例 + 前端 2 例 |
| P0-2 | 计划列表补列 | ✅ D275+D279 | 状态/进度/通过率/各类型用例数由 `POST /plan-status-batch` 一次算齐（取不到画「—」）。D279 补上剩余六列：测试阶段、计划开始/结束、实际开始/结束、责任人；六列都是 `plan_record` 真实列且有写入口（计划表单）与筛选（高级搜索白名单）。责任人出参带 `owner_name`（列表一次批量解析，不画裸 UUID）。创建人仍是 `created_by` UUID 不展示 |
| P0-3 | 假按钮扫描 | ✅ D278 | 全站扫描；除已修 5 处 Dropdown 外，候选均为 Popconfirm/Popover/Dropdown 触发器，无新增假门 |
| P1-4 | 标签体系 | ✅ D282+D283+D284+D285+D286 | 不做中央标签字典，各实体 `tags` 逗号串列 + 顶层 `tag` 精确筛选（`FIND_IN_SET`，**不用 LIKE**——bug1 不命中 bug10）。**接口定义**（0056 + D286 精确筛选）、**功能用例**（0057）、**场景**（0058）、**测试计划**（0059）已全部交付创建/编辑/列表/详情/筛选；场景另随导出导入往返、计划随复制；缺陷 tags 此前已有。标签读写收在 `app/shared/tags.py`（去空白/去重保序/空=None/超长 422） |
| P1-5 | 接口补列 | ◐ D276+D282 | 用例数/用例执行结果/用例通过率/创建时间已交付（`POST /api-def-case-summary-batch`）；路径已在「接口」列第二行显示；**描述/标签**已交付（迁移 0056：创建/编辑/列表/详情/关键字搜索，标签逗号串去重保序，空画「—」），描述进高级搜索白名单。**版本/ID 不做**：`version` 是乐观锁整数不是发布版本（发布版本是 P2-9 独立能力）；裸 UUID 列没有可读性 |
| P1-6 | 功能用例补列 | ◐ D277+D281 | 评审结果/执行结果/用例描述已交付（`POST /functional-case-summary-batch`，null=从未发生）；**责任人**已交付（迁移 0055：创建/编辑/详情/列表/高级搜索/统计 owner 轴，空=未指派，必须是项目成员）。**用例状态**：D289 **撤销**旧口径——2026-11-24 实机 MS v2 的功能用例表单把「用例状态」做成内置必填下拉（不是模板字段），后端已补真列 `functional_case.case_status`（迁移 0060）并开放新建/编辑写入口（prepare/underway/completed）；**列表列仍未画**（本轮只做表单页），所以 P1-6 整体仍是 ◐。**看板视图未做**：独立视图，非列补齐 |
| P1-7 | 缺陷补列 | ◐ D280 | 缺陷来源 / 严重程度已交付（迁移 0054）：创建/编辑/详情/列表/高级搜索整条链；`*_set` 三态清空；严重程度空 = 未评估（不默认「一般」），与优先级是两个轴。**缺陷平台未做**：没有第三方同步就没有写入方，按 `defect/models.py` 裁定不做死列 |
| P1-8 | 场景多标签页 | ❌ 不做（有据） | 这是**页面容器**能力（同页并行打开多个场景编辑页签、页签状态随路由切换保留），不是列表列或字段。本仓场景编辑器是独立路由 `/scene/:id`，做多页签要改全局路由壳 + 画布实例缓存 + 脏数据提示，属架构级改造；且 MS 该能力依赖其工作台多页签体系，本仓工作台没有等价容器。单场景编辑已完整，不做半套页签（摆页签但切走即卸载 = 假多开） |
| P2-9~12 | 版本/性能测试/报告分栏/公共用例库 | ❌ 不做（有据） | 每一项都是新域：版本要 `project_version` + 各资产版本绑定 + 版本视图；性能测试要压测执行器/采样/报告；报告分栏要拆报告模型与渲染；公共用例库要跨项目共享资产 + 授权。均不在「补列/补入口」量级，且无真机数据可对标（MS 需企业版/插件）。本轮以 P0/P1 全部落地为完成线，这四项在台账写明不冒充已做 |
| 排版 | 列表页排版 | ✅ D278 | 计划页列向错位（`.tp-fill` 的 column 覆盖 inline row）、名称/标题列被 `table-layout:fixed` 压成 0、表格把卡片撑出视口（flex 子项 `min-width:auto`）三处真机缺陷已修；功能用例左树与右栏等高。1440×900 截图复验 |

## 7. 第二轮弹窗级对照（D291，2026-11-24）

§6 之后又用真机逐个打开了创建弹窗（采集脚本见 `.tmp/ms_forms.py`），补三处可落地差异：

| 项 | 状态 | 落点 |
|---|---|---|
| 功能用例列表「用例状态」列 + 统计第 5 轴 | ✅ D291 | 后端真列早已落地（D289），本轮只接读方；三档固定列出，词表外值另起一组 |
| 用例评审标签 | ✅ D291 | 迁移 0061 + 创建/编辑/列表/详情/精确筛选；`FIND_IN_SET` 不用 LIKE |
| 场景列表「创建时间」 | ✅ D291 | ScenarioOut 已有 `created_at`，纯回显，不新增列 |
| 计划表单「自动更新状态」「允许关联重复用例」 | ❌ 有据不做 | 本仓计划状态由关联结果现算；`uq_plan_case_link` 钉死不许重复关联。做开关 = 假门 |
| 评审「规划&执行」按钮 | ❌ 有据不做 | 本仓创建成功即进详情页，不做第二个入口 |
| 场景 ID/版本/创建人/运行环境/通过率 | ❌ 顺延 | 见台账 §92：各自需要新列/额外取数/批量投影端点，不是补列量级 |
| 性能用例、场景/报告分栏、公共用例库 | ❌ 维持 P2 裁定 | 新域，无真实数据可对标 |

真机采集还碰到一个环境问题：该实例 `/project/version/*` 返回 404，导致功能用例
「创建用例」弹窗被错误提示挡住——这是实例本身的服务缺失，不是本仓功能差异。

## 8. 第三轮：P2 新域转正（D292–D295，2026-11-24）

业主裁定「都要做，我想复刻完整功能」后，§6/§7 里所有「有据不做 / 顺延 / P2」全部翻案并落地。
明细见台账 §93，这里只留结论表：

| 项 | 原裁定 | 现状态 | 一句话 |
|---|---|---|---|
| 计划「自动更新状态」 | ❌ 有据不做 | ✅ D292 | 真开关：`plan_run_link` + 开关双条件才回填功能用例状态 |
| 计划「允许关联重复用例」 | ❌ 有据不做 | ✅ D292 | 真开关：`plan_case_link.seq` + 唯一键 `(plan, subject, seq)` |
| 场景列表 ID | ❌ 顺延 | ❌ 明确不画 | 画出来只是让人复制 UUID，列设置里也没有 |
| 场景列表 版本/创建人/运行环境/通过率 | ❌ 顺延 | ✅ D292/D295 | 版本列随 D295 落地；创建人新列；环境名批量解析；通过率一次 GROUP BY |
| 报告「场景/用例」分栏 + 报告类型 | ❌ P2 | ✅ D295 | `report_group` + `report_type`（按 subject_type 派生七种） |
| 性能测试 | ❌ P2 | ✅ D293 | 新域：perf_case/perf_run/perf_run_sample + 真并发 HTTP 压测 + 报告页 |
| 公共用例库 | ❌ P2 | ✅ D294 | 新域：库/快照条目/授权 + 复制回项目 |
| 项目版本 | ❌ P2 | ✅ D295 | 新域：project_version(+setting) + 五类资产 version_id + 版本管理页 |
| 用例评审「规划&执行」 | ❌ 有据不做 | ✅ D296 | 拆掉创建弹窗的必选拦截：可建空评审，建完直接进详情页规划 |
| 场景多标签页 | ❌ 有据不做 | ✅ D299 | 先把 `scene/store.ts` 改成工厂 + Provider，再在场景页加页签（见 §10） |

## 9. 第四轮：逐项裁决「仍未做」（D296）

业主追问「为何不做」。四条里三条是我判错或漏活，只有一条真有量级：

| 项 | 真实成因 | 处置 |
|---|---|---|
| 评审「规划&执行」 | **判错**：详情页三条链路早就在，拦住的是创建弹窗的「至少一条用例」 | ✅ 放开必选 + 建完跳详情 |
| 场景编辑器版本下拉 | **漏活**：后端 D295 已支持，编辑器没接 | ✅ store + 顶栏下拉 + 脏判定 + 两个保存点 |
| `version_id` 存在性校验 | **设计选择选错了**：「下拉只给真版本」挡不住直接调接口 | ✅ `resolve_version_id` / `assert_version` 接五类资产 |
| 按版本切整个项目 | 真有量级（容器级改造） | ✅ 拆两半：独立版本视图页 + 顶栏全局切换器 |

结论：MS 的基础功能面（用例/计划/评审/缺陷/接口/场景/UI/ADB/性能/报告/版本/公共库/
版本视图）**已全部有对应实现**；剩下的差异只有一处容器性能力——**场景多标签页**
（全局路由壳 + 画布实例缓存，改的是页面容器而不是某个功能），以及本仓有意的架构选择
（不接 JMeter、不做 UUID 列）。不再有「功能缺失」性质的空白。

## 10. 第五轮：页面容器层对照（D297，2026-11-25）

业主定调：「左侧菜单按自有布局，其余页面功能与布局都复刻」。§3 到 §9 一直是**列/字段/入口**
级对齐，这一轮开始看**页面容器**（视图切换、页签、抽屉 vs 整页）。

| 项 | MS | 本仓原状 | 处置 |
|---|---|---|---|
| 用例页「列表 / 脑图」 | 同一主区域双视图，脑图占满右栏，左树常驻（`TestCase.vue` + `ms-tab-button`） | 760 宽抽屉，盖住列表，关掉丢滚动位置 | ✅ D297：右栏顶端页签 + 脑图占满右栏 + 全屏只收左树 + 开过就保活 |
| 场景多标签页 | 工作台页签内并行开多个场景 | 单路由 `/scene/:id` | ✅ D299：先把 `scene/store.ts` 改成 `createSceneStore()` 工厂 + Provider（单例下两个实例共用一份 graph，是假多开），再在场景页加页签：列表固定第一格、切走不卸载、关脏页签先确认。`/scene/:id` 深链保留 |
| 计划详情分栏 | 顶部信息 + 页签（功能/接口/场景/UI/性能/报告/缺陷） | 单页纵向卡片 | ✅ D298 + D300：外层三页签（关联用例/计划缺陷/计划报告），`forceRender` 保住未激活页的内容（也保住「没权限」那类说明条）；关联用例卡内再按类型看（全部/功能/接口/场景/UI/性能），**后端 `subject_type` 过滤**、分母同缩。MS 把五类型做顶层菜单是因为它每类型一个独立页面，本仓共用一张统一关联表，形态差异见 §11 |
| 新建/编辑用例 | 独立整页 `case/create`、`case/edit/:caseId` | 100% 宽抽屉 | 保留（视觉与整页几乎一致，抽屉不丢列表上下文；强行整页会多一次路由往返，无实际收益） |

结论：页面容器层已无「功能缺失」，剩下两项都是**容器改造**，且都有明确前置条件，
不再以「有据不做」定案——按上面顺序做，先 store 工厂，再页签化计划详情。

## 11. 第六轮：计划详情的「按类型看」（D300，2026-11-25）

上一轮在计划详情这一行留下的尾巴是：MS 的类型页签（功能/接口/场景/UI/性能）要有
`plan_link_list` 的 `subject_type` 过滤才能做，所以「未做」。这一轮把它补上。

| 层 | 改动 | 为什么必须在这一层做 |
|---|---|---|
| 后端 | `PlanLinkListIn.subject_type`（词表外的值 422）+ 过滤进 `stmt`（分母同缩） | 关联表是**服务端分页**的混排表。前端拿一页 50 条本地分组，分页分母立刻不对：页码会跳、`total` 会骗人、「共 N 条」不再等于筛选结果 |
| 前端 | 关联用例卡内 `Segmented`：全部 / 功能 / 接口 / 场景 / UI / 性能，角标读 `/status.links` 现算 | 只有一个统一关联表（不是五个独立页面），一张表 + 一个分页器换成「按类型过滤」最诚实；五份表 = 五套分页器、五套 testid、五个分母 |
| 交互 | 换类型退第 1 页；按类型看时排序把手不摆；加关联后若类型不同则切到刚加的那类 | 三条都是「不做就会给出错误答案」：停在第 3 页会撞空屏；子集内的相对序回到「全部」没有答案；加完看不见会被读成没加上 |

**与 MS 的形态差异（不冒充）**：MS 把这五个类型做成**顶栏菜单**，因为它的每个类型是
独立页面（各自模块树、各自批量操作、各自缺陷/报告子页签）；本仓的计划详情只有一张
统一关联表 + 缺陷/报告两个聚合页签，五个类型共用同一套列与同一套写把手。做成卡内
分段 = 同样的可见能力、不复制五份表。若将来真要把「功能/接口/场景/UI/性能」提升为顶层
页签，前置是把关联表按类型实例化（五个分页器 + 五族 testid），那是独立一刀。

## 12. 第七轮：用例详情的「内容缺档」（D301，2026-11-25）

这一轮不是被 MS 的截图比出来的，是**查表比出来的**：`functional_case` 有
`precondition` / `steps` / `remark` / `case_status` 四列，抽屉里能编辑，详情页一个字不显示。

| 项 | MS | 本仓原状 | 处置 |
|---|---|---|---|
| 用例内容（前置条件 / 步骤 / 备注 / 状态） | 详情页主区域的核心内容 | **只有抽屉里能改，详情页完全没有** | ✅ D301：主栏首卡补齐四项，步骤表行内可编辑、可加可删；保存走同一条 `PATCH`，四个三态哨兵 |
| 详情页容器 | 左表单（含步骤）+ 右评论两栏 | 七张卡纵向堆叠，评论要滚过六张卡 | ✅ 两栏：主栏内容→自定义字段→附件→关联→自动化→评论；侧栏属性（含状态）→所在评审→档案，sticky |
| 模板 / 版本 | 头部有版本历史控件（xpack） | 详情页不显示 | 侧栏**只读**如实报（换模板会让自定义字段静默失效；版本改绑走列表抽屉），不摆假入口 |
| 页面测试 | — | **零覆盖**（全仓 `fc-detail` 零命中），而这一页有 3 条写路径 | ✅ 新增 6 条：内容渲染 / 步骤增删改保存 / 状态保存 / 只读 / 关注回执 / 加载失败 |

结论：本仓「详情只看得到外壳、看不到用例怎么执行」这类**内容缺档**，优先级高于继续抠视觉。
后续同类排查方法：拿域表的列清单去对详情页渲染字段，差集就是缺档，不必靠截图猜。

## 13. 第八轮：三个详情页逐列对账（D302，2026-11-25）

方法同 §12：**拿域表列清单去对详情页渲染字段**。这轮扫缺陷 / UI 用例 / ADB 用例三页。

| 项 | 库里有 | 页面原状 | 处置 |
|---|---|---|---|
| 缺陷编号 `num` | 列表 ID 列、导出、项目内唯一 | 详情页从未出现 | ✅ 头部工具条 `缺陷 100007` |
| 缺陷回收站轴（`recycled`/删除人/删除时间） | 两个轴分列，列表有回收站视图 | 详情与正常缺陷长得一模一样 | ✅ 警示横幅说清删除人/时间 + 「工作流状态不受影响」 |
| 缺陷档案（创建人 / 最后更新人） | `created_by_name`/`updated_by_name` | 只有两个时间戳 | ✅ 档案卡 |
| UI/ADB 用例可见性 `project_public` | `shared/visibility.py` 真按它拦行；更新入参收它 | 新建写死 true，之后无入口 | ✅ 两页各一个下拉，进 PATCH 与脏判定 |
| UI/ADB 上次执行 | `last_run_at`/`last_run_status`，列表「最近结果」在用 | 详情不提 | ✅ 只读档案行；没跑过明说「尚未正式执行（调试不计入结论）」 |

**查明但明说不做的两条**：

| 项 | 为什么不做 |
|---|---|
| 用例级 `enabled` 开关 | 全后端 `grep` 下来 `UiCase.enabled` / `AdbCase.enabled` **零处读取**——debug/run/计划/场景都不看它。列表那列「启用」今天恒为启用，做成 Switch 就是假控件。要先定语义（停用=拒绝入列 还是 执行时跳过），属独立一刀 |
| UI/ADB 用例的模块维度 | `ui-modules` 五端点 + `module_services.py` 齐全，**前端零使用**：列表无树无筛选、详情无选择器（`module_set: false` 即证）。这是一整块（树＋筛选＋移动＋选择器），不是补一行 |

结论：详情页的「内容缺档」已经清到**只剩一条设计判断题**（enabled 语义）与**一整块新能力**
（用例模块树）。前者要业主定调，后者按 §3 的模块树先例做即可。

## 14. 第九轮：用例模块树 + 停用拒绝入列（D303–D306，2026-11-25）

§13 末尾挂着的那「一条设计判断题 + 一整块新能力」，被业主一句话同时解掉：
**「先做用例模块树，停用就按拒绝入列」**。

| 项 | 原状 | 处置 |
|---|---|---|
| UI 用例页模块树 | `/ui-modules` 五端点齐全，前端只有元素库页在用 | ✅ 主从两栏 + 直属口径 `module_id` 过滤 + 「未分类」入口（`unfiled_only`） |
| ADB 用例页模块树 | `/adb-modules` 五端点齐全，前端**零使用** | ✅ 同构两栏；`adbCase.ts` 补手写镜像 `moduleTree` |
| 模块树「未分类」 | 后端 `unfiled_only` 无界面入口 | ✅ 树里与「全部」同级的视图入口（可选 prop，老调用方不改） |
| 树数据异步到达后子模块看不见 | `defaultExpandAll` 只在首次挂载生效 | ✅ 展开态改受控（数据到货即全展开，用户手动后交给他） |
| 详情页所属模块 | `module_set: false` 硬编码，新建写死 `module_id: null` | ✅ 两页各一个下拉；`module_set: true` 才清得掉模块 |
| 用例级 `enabled` | 全后端零读取（列表那列恒为「启用」） | ✅ 计划入列判据：停用 → **409 `subject_disabled`**（带名字）；选择器里行上标「已停用」+ 选中说明 |
| 批量移动到模块 | 无端点、无入口（一条条开详情改） | ✅ `batch-move` 两端点（update 位、全有或全无）+ 两页批量条与单选弹窗 |
| 新建落点 | 点着模块新建仍落到「未分类」 | ✅ 列表 `?module=<id>` → 详情页预设 |

**明确留下的一笔**：已挂在计划里的用例事后被停用，**执行时照跑**。业主这刀只裁「入列」，
执行语义（跳过 / 照跑 / 拒绝整批）未定调——擅自扩权就是拿一句裁定当两句用。

结论：UI/ADB 用例这条线，**「库里有、界面没有」的字段已经清空**；剩下的都是要新定语义
（执行侧停用行为）或跨模块（用例 ↔ 模块批量移动）的活。

## 15. 第十轮：停用语义落地 / 场景设置 / 零使用端点清零（D308–D311，2026-11-25）

§14 末尾三条待办一次做完（业主：「全都往下做，不用再停下来」）。

| 项 | 原状 | 处置 |
|---|---|---|
| 停用用例「已入列后还跑不跑」 | 未定调，照跑 | ✅ **拒绝正式执行**（`ui_case_run`/`adb_case_run`/`adb_case_engine_run` → 409 `subject_disabled`，拦截在 `new_run` 之前）；调试不拦 |
| 停用的操作面 | `enabled` 只有新建时的 true，PATCH 从不带它 | ✅ 两详情页 Switch + 两列表直切 Switch（无 update 位仍是只读 Tag） |
| 场景「失败即停 / 执行超时」 | store 有草稿位与 setter，`setFailFast`/`setMaxRuntimeMs` **零调用** | ✅ 场景设置弹窗（顶栏「设置」），同一份草稿、保存才落库 |
| 场景「可见性」 | `Scenario.project_public` 在库里，store 无此位 | ✅ 同上弹窗；`saveBody` 发 `project_public`，`selectDirty` 认它 |
| 性能报告「实际耗时」 | 只给计划时长，`actual_seconds` 未上屏 | ✅ 汇总卡加一格（「计划 60s、实际 12s」提前退出的场景靠它） |
| 性能报告测试 | 零覆盖 | ✅ 新建 5 条（汇总/分位/采样图/空样本/404/403） |
| `/template-enable-config` | 后端有、前端零调用 | ✅ 模板标题旁「项目级」作用域标签（只读说明，取不到不拖垮两表） |
| `/system/license` | 后端有、前端零调用 | ✅ 平台运维页「系统与许可」块（逐项转述，不推断） |

**扫尾结论**：脚本比对 364 个端点，前端零调用的只剩 `automation-status-sync`、`cap-check`、
`my-orgs` —— 前两个是**内部口**（worker / 跨模块权限核验），第三个能力被 `org_list` 覆盖
（组织页「我的角色」列用同一份数据）。

**不是缺口、另记一笔**：性能用例**没有模块维度**——MS `performance-test` 目录无 module 实体，
本仓 `PerfCase` 也没有。「性能用例也上模块树」不成立。

## 环境配置补齐（2026-11-26）

MS 的「项目设置 → 环境管理 → 环境配置」有四项本仓此前没有：域名设置、HTTP 配置、
环境级前后置脚本、环境复制。本轮按 MS 语义补齐，全部落在 `environment.config` JSON 里
（不新增列；缺省值等于补齐前的行为，旧环境一字不改）。

| 项 | 实现 | 关键口径 |
|---|---|---|
| 域名设置 | `config.domains = [[模块 id 或空串, 域名]]`；`shared/env_domains.py` 纯函数 | 相对路径按接口**所属模块链就近**取域名，最后回落「模块留空」的默认项；绝对地址与 `${var}` 模板一律不动；没有可用域名 → 422 且不发请求（不再让 `UnsupportedProtocol` 裸奔） |
| HTTP 配置 | `config.http = {follow_redirects, verify_ssl, http2, cookie_share}`；`execution/core.run_api` 消费 | 默认 `false/true/false/false` = 补齐前行为；Cookie 共享给场景内所有请求共用一只 jar（`AsyncClient(cookies=...)` 会拷贝，请求后必须回写） |
| 环境前后置脚本 | `config.scripts = {setup, teardown}`；`shared/env_scripts.py`，复用 §8.5 沙箱 | 前置在渲染前跑、改的变量参与本次请求，失败不发请求（422）；后置可读 `ctx.last_response`，失败给该步追加 `scope=env` 失败行并判 error，响应证据保留；每段 5s、仅 Python、出网仍关闭 |
| 环境复制 | `POST /envs/{env_id}/copy`（perm `env:config:create`，201） | 名称 `源名_副本` / `_副本2`… 去重、position 取末位、config 深拷贝；规则只在后端一处，前端不再算一遍 |

执行侧接线：单接口调试 / 用例运行共用 `_run_env_request`；场景 `api_case` 步骤用
`api_case_resolve` 带回的模块链取域名，`http_direct` 只用默认域名；UI 用例没有模块概念，
只把**默认域名**兜底成 `base_url`（显式变量优先）。

**刻意不做**：脚本出网（沙箱白名单里没有 urllib.request）；HTTP/2 在未装 `h2` 的部署上
会以执行错误现形（`requirements.txt` 已加 `h2>=4`）；环境配置不做「全局域名」——
域名是「这个环境怎么连」，放全局会让两个环境互相干扰。

## 独立页面与入口补齐（2026-11-26，第二轮）

对照 `http://192.168.1.5:18000/`（MS v2.10.18-lts）的项目环境页、系统参数页、性能测试页，
本轮把三处「能力折在别处 / 没有独立页面」的地方拆出来。全部是真实写操作，沿用既有权限与审计体系。

| MS 侧 | 本轮落地 | 关键口径 |
|---|---|---|
| 项目设置 → 环境管理（独立页：创建 / 导入 / 导出） | `web/src/pages/environments.tsx`（`/environments`，侧栏「系统设置 / 环境管理」）；`EnvManager` 新增 `embedded` 模式复用完整配置面 | 导出文件 `{format:"testpilot-environments",version,environments:[{name,position,config}]}`，**不携带 project_id**，导入时重新绑定当前项目 |
| 环境导入 | `POST /environment-import`（perm `env:config:create`，201）；`schemas.EnvImportIn/Out` | **整批预校验、一次提交**：文件内重名 409、config 非法 422，均零写入；与库内重名按 `on_duplicate` = `reject`（默认，409 且零写入）/ `skip`（跳过，回执给 created/skipped） |
| 性能测试 → 性能用例：复制 / 回收站恢复 | `POST /performance-cases/{id}/copy`（`performance:case:create`，201）、`POST .../restore`（`performance:case:update`） | 复制深拷贝请求头/体/断言/负载参数/环境/标签/描述/版本/公开性，**不复制历史报告**；只与同项目正常用例判重名；恢复只对 `status=recycled` 生效，本体与历史报告均保留 |
| 性能用例表单：所属版本 / 是否公开 / 环境选择 | 表单新增「所属版本」「项目内公开」；环境由 UUID 输入框换成 `EnvSelect` 真下拉 | `EnvSelect` 的 `value/onChange` 改为可选，既可直接受控也可放进 `Form.Item`（API/场景页用法不变） |
| 性能测试 → 性能报告（独立列表） | `web/src/pages/performanceReports.tsx`（`/performance-reports`）；`POST /performance-reports/{run_id}/delete`（`performance:report:delete`） | 按用例名/结果筛选、删除报告（真删 `perf_run` + `perf_run_sample`，不动用例）、导出 CSV（带 BOM）、最多选两份做指标对比 |
| 系统设置 → 系统参数设置 → 基本配置 | 迁移 `0068` 表 `system_parameter`；`GET/PUT /system-parameters`（`system:info:read` / `system:info:update`）；`web/src/pages/systemParameters.tsx`（`/settings/system-parameters`，侧栏「系统参数」） | 四个键恰好齐全：`site_url` / `prometheus_url` / `selenium_grid_url` / `help_url`；空串 = 清除；URL 必须 http(s)，`site_url` 只许协议+主机(+端口)；非法整批 422 零写入；**不存任何密钥** |

`site_url` / `help_url` 不是装饰配置：分享链接（`shareUrl`）与 Mock 公开地址改走 `siteOrigin()`，
管理员配了站点地址就按它拼（反代/容器部署时浏览器 origin 不对），否则回落 `window.location.origin`；
`help_url` 配置后顶栏出现「帮助」入口。系统参数页**不套 `ProjectGate`**（平台级，同组织页）。

验收中修掉的三处真问题：① 迁移 `0068` 的 TEXT 列带 `server_default` 被 MySQL 拒绝（错误 1101）；
② `EnvPanel.exportEnvironments` 括号错位导致编译失败；③ 系统参数页「效果预览」第二次输入起不刷新
（`onValuesChange` 只翻 `dirty`，不再触发重渲染，改用 `Form.useWatch`）。

验证：`tsc -b` / eslint / ruff / `pnpm build` 通过；前端新增 18 例（系统参数页 14 + 性能用例页 4）、
后端新增 `tests/test_ms_parity_env_perf_sysparam.py` 19 例，相关既有套件无回归；浏览器走查 24 项全过
（`.tmp/accept-parity.mjs`，截图在 `.tmp/accept-shots/`）。开发库已应用 `0068`。
迁移链头断言同步：`test_adb_models` / `test_d187_defect_models` / `test_role_services` /
`test_schedule_models` / `test_ui_models` 五处改为 `0068`；`scripts/check_migration_down.py` 的
EXPECT 补 `"0068": ["system_parameter"]`，up/down/up 实跑通过（表真消失、真回来）。

**仍未补（诚实口径）**：邮件 / LDAP / 认证 / 模块管理 / 显示设置等带凭据或本平台没有对应后端的
系统参数页签未做；项目首页、消息设置、工作空间 / 用户组 / 资源池 / 服务集成 / 插件、个人设置等
在 MS 里是独立入口的能力，本平台多数仍以「项目与成员」等页的内嵌 Tab 或既有页面提供，未逐一拆成
独立路由；性能用例「复制」弹窗只有组件级与接口级验证（验收所用项目没有性能用例数据，未在浏览器里点过）。这四项（项目首页 / 消息设置 / 个人设置 / 系统参数页签）与复制弹窗的浏览器验证已在文末「四项待裁结案」逐条结案，按 2026-11-19 授权由我裁定并写明理由。

## 项目应用开关落地（2026-11-26，D318）

对照 MS 的「项目设置 → 应用管理」：MS 的开关联动菜单与模块数据，本仓此前**只在设置页画了
把手**。本轮把这些承诺逐个兑现（明细见台账 §108）：

| MS 侧 | 本轮落地 | 关键口径 |
|---|---|---|
| 应用管理开关真决定模块可见性 | `web/src/shared/projectApps.ts`（单一 store）+ `navMenu.tsx` 叶子筛子：`api.test` / `ui.test` / `testplan.enable` / `mock.enable` 各管自己的菜单叶子 | 关掉的叶子整条不画；整组被关空则组标题也不画（留一根空组标题就是假导航）。**路由不封**：开关管入口，权限位才是访问闸门（口径同 D165） |
| 读取失败时的回落 | 取不到 = **全开**（`flags[k] !== false`） | 后端代码默认是 api.test 开、mock/share/minder 关；按默认回落等于「网络抖一下就把模块从别人手里拿走」。「没读到」与「管理员关了」是两件事 |
| 分享 | 前端 `ShareButton` 整颗钮不画 + 后端 `share_link_create` 拒 409 `application_disabled` | 权限位管「这个人能不能建」，开关管「这个项目让不让建」，两个轴缺一不可。**只拦新建**：已建好的链接照常解析与吊销 |
| 用例脑图 | 功能用例页「脑图」视图档 + 右栏面板同时受 `minder.enable` 管 | 开关中途关掉时已挂载的面板也要让位（变异验时暴露的真洞：页签在、画布没 = 右栏整片空白） |
| 改动即时生效 | 设置页拉到清单与 PATCH 成功后都刷进同一份 store | 否则管理员翻完开关要刷新页面才看见菜单变——那会让人以为开关没生效 |
| MS 无对应项的本仓开关 | `bug.sync` 删除（8 → 7 项） | 本平台没有 Jira/禅道同步器，也没有缺陷平台绑定入口；留一个打开也没人读的开关，等于替不存在的功能作承诺 |

两端枚举同源由 `web/src/layout/applicationFlags.contract.test.ts` 钉住（直接读后端
`APPLICATIONS` 对表，读不到就抛）。`mock.enable` 默认关，因此 `e2e/nav.spec.mjs` 的
`nav-mock` 断言同批翻成「关着不画 → 设置页翻开 → 侧栏当场长出 → 点了真跳」。

## 权限位诚实性与凭据外送（2026-11-26，D319）

这一条不是对照 MS 页面比出来的，是**自家门禁照出来的**：D318 收口跑全量后端时
`test_d110_read_perm_write_sentinel`（钉「写语义不许声明成 `:read` 权限位」）报了一条名单外的新增红。
按纪律没有加白名单了事，读函数体之后读出一条凭据外送路径。

| 项 | 现状（修前） | 处置 | 关键口径 |
|---|---|---|---|
| `POST /model-providers/fetch-models` | perm `model:cfg:read`；`provider_id` 与 `api_base` 分别取值 ⇒ **A 的密钥寄到 B** | perm → `model:cfg:update`、effect → `write`，**密钥只跟着它自己的地址走**（两侧 `rstrip("/")` 比过才补） | 这条口此前全仓零覆盖（`grep` 只命中前端一个封装）。实测见 `tests/test_d319_fetch_models_key.py`：摘掉同主机判定 ⇒ 「把 A 的密钥寄到了 B」点名红；把判定写死成「谁都不给」⇒ 正对照红 |
| `POST /notify-channels/{id}/test` | perm `notify:channel:read`，真发一条出站消息 + `last_send` 落库 | perm → `notify:channel:update`、effect → `write`、补 `tool=False`（D29 写类不进工具面） | D109 那条「待裁」按 2026-11-19 授权结案：裁决权在我，口径是改写类位而不是进白名单 |
| `POST /model-cfgs/{id}/probe` | perm 已是 update，effect 仍谎报 `read` | effect → `write` | effect 撒谎会同时离开审计通路与 dispatcher 的 PLAN 模式门 |
| 前端「发送测试」按钮 | 门挂在 `notify:channel:read` | 改成 `canUpdate` | **如实说明**：这一页只挂给系统管理员，而 `patternsForProject` 对系统管理员恒返回 `["*"]` ⇒ 页内 `can(...)` 恒真，按项目位画门在这一页测不出差别。我先写的那条用例因此是恒绿的，已删；断言挪到挂载门那一层 |
| `GET /templates`（`project_template_list`） | perm `:read` + `effect=read`，函数体懒建默认模板并 `commit` | **维持现状 + 新增第四道闸登记** | 这是闸门的结构性盲区：GET 不在写动词表、`effect=read` 不被审计可达性查、而 GET 路由投影恰恰不落 `audit_log`。挡住它等于让只读角色连模板列表都打不开（懒建的是引导数据，不是用户动作），所以登记不修；但实测过它真写库（READONLY 一次 GET ⇒ `project_template` 多一行），并把「GET 读口写库」变成签过字的名单 |

**严重性如实登记**：这三张表都没有 `project_id`，HTTP 侧非系统管理员恒 `{"auth:*"}`，
所以项目角色**今天**调不到这三条口。本轮兑现的是声明诚实（审计 / PLAN 门 / 工具面口径一致）
与「管理员填错地址也不会寄出密钥」，不是「挡住了一次只读角色越权」。
这条口径由 `test_..._reach` 钉住：将来谁给这些 payload 加了项目载体，那条测试就红，逼人重判。

验证：`ruff` 0、`tsc -b` 0、`eslint` 0 error；
`test_d110_read_perm_write_sentinel` 8 passed、新建 `test_d319_fetch_models_key.py` 6 passed、
`test_notify` 16 / `test_model_cfg_probe` 10 / `test_model_cfg` + `test_d260_model_cfg_search` 合跑通过、
`notifyChannels.test.tsx` 34 passed。四次变异逐台施加、`md5sum` 对表回滚（详见台账 §109.4）。

## 四项待裁结案：独立入口拆不拆（2026-11-26，D320 前置裁定）

这四条挂在「仍未补」段里一直没结案。按 2026-11-19 的授权，口径归我定，逐条裁定并把理由写死。
取证方式是两头对照：MS 侧读结构（GPLv3，只读语义不抄文件），我们侧读现在真渲染了什么。

| 待裁项 | MS 侧真实形状 | 我们侧现状 | 裁定 |
|---|---|---|---|
| 项目首页 | 不是独立页。MS 的落地页就是「工作台 → 首页」（`router/routes/modules/workbench.ts:8,23-30`，视图 `views/workbench/homePage/`），项目设置模块（项目管理）里根本没有首页。且它所有面板都是**聚合**：`DashboardService.java` 自己零领域表，每个面板是别模块表的按项目计数，逐面板 checkModule 吃**那个模块自己的** READ 位 | `web/src/pages/workbench.tsx` 就是根路由（`app.tsx:94` `{ index: true, element: <Workbench /> }`），资产数 / 近 7 天执行 / 通过率 / 失败 TOP1 / 我的待办 / 我关注的 / 卡片设置都在（卡片布局存 localStorage，MS 存服务端） | **不拆独立页**——拆出来就是把已有的落地页复制一份。真实缺口是面板清单，不是入口：人员概览、接口覆盖率、缺陷处理人统计、计划概览、接口变更五块面板没有，登记在册（见下） |
| 个人设置拆分 | 也不是路由。头像下拉开的是抽屉 `ms-personal-drawer`，段内 = 基本信息 / 密码 / API KEY / 本地执行 / 三方平台账号 / 模型配置；**语言与主题在导航栏**、主题只进 localStorage 无端点；「通知订阅」在项目级消息管理、「我的关注」在 `/workstation/followed`，都不在个人设置里 | `web/src/pages/me.tsx`（资料 / 偏好 / 我的资产 / 最近项目 / API Key）+ `web/src/layout/ChangePasswordModal.tsx`（壳里挂，`shell.tsx:304`）走 `POST /auth/password`（`iam/user_services.py:128` `password_change_self`，perm `auth:password:self`、`resident=False`） | **不拆**——MS 的抽屉里凡是「本平台有对应能力」的段，我们都有对应入口；没有的三段（本地执行 URL / 三方平台账号 Jira-禅道-Azure-TAPD / 个人模型源）本平台没有承载：没有本地执行器、没有第三方缺陷平台同步器（口径同 D318 删 `bug.sync`）、模型源是平台级 `model_provider`。给不存在的能力画一个段就是假门 |
| 系统参数：LDAP / 邮件 / 认证 / 显示设置页签 | MS 系统参数页签，带凭据或对接本平台不存在的能力 | `system_parameter` 表在（迁移 0068），`platform_ops` 只读站点 / 监控 / 浏览器网格 / 帮助文档四类且明确不存密钥 | **不做**——没有 LDAP 目录服务、没有 SMTP 发送器（邮件通知走 `notify_channel` 的 EMAIL 渠道，那是渠道不是平台参数）、没有显示设置的后端承载。这一条在「仍未补」段已经写过理由，本轮把它从「没做」升格为「裁过：没有承载它的子系统，画页签等于假门」 |
| 性能用例「复制」弹窗的浏览器级验证 | — | 组件级 + 接口级都有（`performanceCases.tsx:295/:423` 弹窗与文案、`tests` 里 POST `/performance-cases/{id}/copy` 断言、`perf_case_copy` 服务）；此前从未在真浏览器里点过，原因是验收项目没有性能用例数据 | **补做**——这不是口径问题，是「只有单元与接口证据」的取证缺口。随 D318 那条 e2e 一起跑：e2e 项目里造一条性能用例，走 `perf-copy-*` 入口点进弹窗、改名、确认、断言副本行出现且报告不带入 |

**「面板清单」这条要说清它凭什么不是待裁**：人员概览 / 覆盖率 / 缺陷处理人统计 / 计划概览 / 接口变更是**能做的**（数据都在别的模块表里，MS 也是这么聚合的），它们没做是因为没有裁过要做，不是因为做不了。留在这里是为了下一个人不必重新判断「是不是缺入口」——入口不缺，缺的是面板。

## D320 设计裁定：消息管理照抄形状、不抄值（2026-11-26）

MS 侧「消息管理」是项目菜单下的独立路由（`projectManagement.ts:297-323`），页内两签
「消息设置 / 机器人列表」（`views/project-management/messageManagement/index.vue:2-4`）。
机器人列表我们已有对应物（通知渠道页），所以 D320 要补的只有「消息设置」那一签。
落库前先把设计口径定死，理由留在这儿，免得下一个人以为这些是随手选的。

| 决策点 | MS 的真实形状 | 我们的裁定 | 凭什么是这样 |
|---|---|---|---|
| 事件的建模 | 两个正交维度，不是一个拼接枚举：`message_task.task_type`（11 类业务对象）× `message_task.event`（`CREATE`/`UPDATE`/`DELETE`/`EXECUTE_*`/`ASSIGN` 等），模板 key 才现场拼 `task_type + "_" + event`（`NoticeConstants.java:7-43,102-195`、`MessageDetailService.java:142`） | 订阅表存 `object_type` + `event` 两列，不存 `defect_created` 这种合成串 | 合成串把两个维度焊死：加一类对象就得加一串事件名，而 MS 加对象时事件词表一行都不动 |
| 接收人怎么来 | `receivers` 是一列 JSON，里面混着用户 id 与占位符 `CREATE_USER`/`OPERATOR`/`HANDLE_USER`/`FOLLOW_PEOPLE`；发送时 `AbstractNoticeSender.getRealUserIds():140-205` 把占位符按事件上下文解成真用户，认不出的 token 当字面用户 id；保存时 `NoticeMessageTaskService.checkUserExistProject():239-284` 校验非占位符必须在该项目的成员里 | 同形状，且**占位符字面照抄 MS**：`receivers` 存 `CREATE_USER`/`OPERATOR`/`HANDLE_USER`/`FOLLOW_PEOPLE` 四个占位符 + 项目内用户 id（取证 `NoticeConstants.java:197-206` `RelatedUser`），邮箱一律从 IAM 解析 | 绝不让请求体带邮箱。渠道自己带收件清单（EMAIL 渠道的 `config["to_addr"]`），payload 若能塞地址就把平台变成开放中继——与 D319 那条「凭据跟着只读口子寄出去」是同一类错误。占位符不自造词的凭据：四个词指的是同四个人，自造 `CREATOR`/`FOLLOW_USERS` 只会让两边的订阅行对不上（落地当天就把界面里那两份自造词改了，见 `web/src/api/notifySubscription.ts` 文件头对表） |
| 一次做几类对象 | 11 类 taskType 全接了发射点 | 先只做缺陷：新建 / 状态真变 / 进回收站三个事件 | 每类对象都是若干处发射点各写各的，11 类一起铺就是 11 份会各自腐烂的发射代码。表结构按 11 类的形状建，加类只是加发射点，不用改表 |
| 要不要 `UPDATE` 全量 | MS 的 `UPDATE` 是一个事件，改任何字段都发 | 只在 status 真的变了时发，其余字段改动不发 | 缺陷一次 PATCH 能同时动标题/优先级/标签/自定义字段。照抄 `UPDATE` 会让用户改一次标题收到一条外呼，第一次撞上官网上线，之后所有人把订阅关掉——通知被关掉比没有通知更糟 |
| 站内信 | 有 `notification` 表（收件箱：`receiver`/`status` READ-UNREAD/`resource_*`）+ `CleanNotificationJob` 定期清理 | 本轮不做 | 收件箱不是一个字段，是一整套子系统：未读计数、已读回执、清理策略，外加一个能显示它的壳页面。混进 D320 会让「订阅」这条腿迟迟上不了线 |
| 发送的并发形状 | `NoticeSendService` 三条发送口全 `@Async("threadPoolTaskExecutor")`，请求线程 fire-and-forget，逐 sender 吞异常（`system/service/NoticeSendService.java:68,116,151,177`） | await 有界内联，不 fire-and-forget | MS 是 Java，需要线程池把出站 I/O 挪出请求线程；我们本来就在 asyncio 里，`senders.send` 每次外呼都有 `TIMEOUT_S` 上界（且有源码扫描例强制每个 `AsyncClient` 带 timeout）。更关键的是我们的 `last_send` 要落账：fire-and-forget 之后回执落不到发送的那一次上，页面就永远看不见「为什么没送到」 |
| run 终态算不算事件 | MS 有 `EXECUTE_*` 事件，taskType 含 `API_REPORT_TASK` | 不作 D320 载体 | run 终态已有一条唯一的绑定路径：`schedule_task.notify_channel_ids`（1E T3 的终态钩子）。再让订阅表对同一事件建第二条绑定，就有两份真相说同一件事；而 D162 就是这条绑定路径的并发缺陷，已结（修法见 `tests/test_d162_schedule_overlap.py`）；同一事件的第二份绑定会把同类竞态再引入一次 |
| 一条订阅绑几个渠道 | 一个标量列 `message_task.project_robot_id`（默认 `'NONE'`），所以「一个事件 × 一个渠道」就是一行；`NotificationSendService` 按行取渠道 | `channel_ids` 一列 JSON 列表，一行可绑多渠道 | 界面就是「事件 + 若干渠道 + 若干接收人」一行（§11.4.26 那张列表页），拆成一渠道一行会让「停用某个事件的钉钉但留邮件」这种操作变成删行重加。代价要说清：`last_send` 落在渠道行上、回执按渠道各自成立，与既有 1E T3 的 `channels[]` 回执形状一致，不需要第二份真相 |
| MS 的 `ASSIGN` / `COMMENT` / `AT` / `REPLY` | `BUG_TASK_ASSIGN`（分配处理人）、`BUG_TASK_COMMENT` / `AT` / `REPLY`（`NoticeConstants.java:234-248`） | **本轮不做：三条记 backlog、一条裁「做不了」** | 逐条取证，不是一句「没有评论面」带过（我第一版就是这么写错的，实测推翻后重写）：缺陷评论**有**（`defect_comment` 表 + `defect_comment_add/update/delete` 三个服务，`services.py:963/1010/1033`，权限位 `defect:defect:comment`）。所以 `COMMENT` 与 `REPLY` **能做**——发射点现成，被回复人也已在行上（`reply_user_id`，models.py:259）；`ASSIGN` 也能做（发射点 = `defect_update` 的 `handle_user_id` 分支 `services.py:422-425`）。只有 `AT` **做不了**：`notifier`（@ 提及结果）这列是**有意不建**的，富文本 @ 能力没落地（models.py:247 原话「建了就是有列没写入方」），做一条永不触发的订阅比缺一条更骗人。三条能做的没塞进本轮，凭的是边界不是能力：每个事件都是一处发射点 + 一套上下文取值，四个事件一起铺就没有一条腿能被单独证死；按 `:1792` 另取一号做 |

**订阅表为什么不能省成「渠道上挂个项目 id」**：渠道（`notify_channel`）是平台级、无 `project_id`
（`notify/models.py` 开头原话），订阅是项目级资产。同一渠道被 A 项目订阅「缺陷新建」、
被 B 项目订阅「状态变化」，这是两个事实，不是一个渠道的两个属性。

### 落码前取证逼出的四条（2026-11-26，D320 步 2）

上面那张表是**读 MS 之前**定的。开始写后端前把两边的落点都读了一遍，四条口径被取证改掉或补上，
按「改了要留痕」的纪律记在这儿。

| 逼出来的问题 | 取证 | 裁定 |
|---|---|---|
| 「接收人从 IAM 解析」这句话在**我们的代码里根本没有承载点** | `senders._smtp_send:205`（行号为 D320 落码前的取证快照；现在 senders.py:197） 收件人只取渠道自己的 `config["to_addr"]`，`send(channel, markdown)` 没有收件人参数；全平台今天发 EMAIL 都是「发到渠道写死的那串地址」 | **不改 `send()` 的签名**。EMAIL 分支的收件人改成「调用方传进来的已解析地址列表优先，没传才回落 `to_addr`」。理由：`to_addr` 是渠道管理员自己配的，payload 永远不许带地址这条红线不因为加了订阅就松开；而订阅解析出来的人若不传进去，那订阅对邮件渠道就是**空发**（照发到固定清单），页面画了「接收人」却与送达无关——这是假门，比不发更糟。渠道没配 `to_addr` 且订阅也没解出任何人 → 照现有形状 `ok=False` 如实失败 |
| `DELETED` 该在哪些发射点发 | 进回收站 2 处（`defect_delete` `services.py:624`、`defect_batch_delete` `:648`）；彻底删除 4 处（`defect_purge`/`defect_batch_purge`/`_purge_one`）；恢复 1 处 | **只在进回收站的两处发**。界面那一项就叫「移入回收站」（`notifySubscription.ts` EVENTS 的 label），彻底删除是不可逆动作、恢复是撤销——三个语义塞进一个事件，用户收到「已删除」却发现缺陷还在，等于通知在撒谎。purge 要不要单独一个事件＝backlog，与 `ASSIGN` 同批 |
| `enabled` 默认值 | MS `message_task.enable BIT NOT NULL DEFAULT 0` | **默认 1（开）**。MS 那 0 是因为它的行由平台按事件全量播种，默认关才不会一上线就轰炸；我们的行是用户自己点「添加」建的，建完还得再拨一次开关才是「按了不等于要」的第三次点击。界面有开关，关是显式动作 |
| 「谁能收到」与「谁能订阅」是两件事，但都走同一张成员表 | `project_member`(project_id,user_id,role_code) + `app_user.email` 可空 | 占位符解出的与字面写的**都要**是该项目成员（照 MS `NoticeMessageTaskService.checkUserExistProject():239-284`），非成员 422；跨模块取数走表名 SQL（R28，`notify` import `defect`/`iam` 会被 lint-imports 判红，先例 `hooks.py:149`）。email 为 NULL 的人**如实跳过并在回执里点名**，不静默少发一个人 |
| 同一个人会被多个占位符解出来 | 常规新建流程里 `CREATE_USER` 与 `OPERATOR` 就是同一个人（`defect_create` 的 `created_by=ctx.user_id`，`services.py:381`）；改状态时 `OPERATOR`/`HANDLE_USER`/`FOLLOW_PEOPLE` 三者重合也常见 | **按人去重后再发**：一个人一个渠道一条，不按「占位符命中次数」发。否则新建缺陷时创建人一次收两条一样的——第一条还行，第三次他就把订阅关了（与「要不要 UPDATE 全量」那行同一把尺：通知被关掉比没有通知更糟） |

## D320 落地：三个事件真跑通了（2026-11-26）

> **本节的对照表与「残余缺口」清单已被下一节（D321）部分取代**：`COMMENT` 已落地、`ASSIGN`
> 已落地、`REPLY` 改判「裁不做」（原记「能做，backlog」）。本节按当日状态保留，
> **现在的事实看 D321 那一节**，别看这张表。

上面两节是设计口径。这一节只记**落了什么、与 MS 还差什么**，理由不重复。

### 对照表：MS 的消息管理 vs 现在的我们

| 维度 | MS | 我们（本轮之后） | 差在哪 |
|---|---|---|---|
| 事件订阅的载体 | `message_task`（`task_type` × `event`，平台按事件全量播种） | `notify_subscription`（`object_type` × `event`，用户自建） | 形状一致；播种策略相反（MS 默认关、我们默认开），理由见「enabled 默认值」那行 |
| 能订阅的业务对象 | 11 类 taskType，每类各自接发射点 | **只有 DEFECT** | 剩 10 类。表结构不必改，每类是若干处发射点各写各的 |
| 缺陷侧事件 | `CREATE` / `UPDATE` / `DELETE`（`NoticeConstants.java:234-238`） | `CREATE` / `STATUS_CHANGED` / `DELETED`（进回收站） | 我们的中间项**故意窄于** MS 且**故意不叫** `UPDATE`；`DELETED` 语义也比 MS 窄（只覆盖进回收站，purge/恢复无事件） |
| 接收人解析 | `getRealUserIds()` 解占位符，非占位符按字面用户 id | 同形状，四个占位符逐字沿用 MS 词表 | 一致；另加「解出来的人必须仍是本项目成员」的发送时复核 |
| 邮件收件人 | 渠道机器人自带 webhook / 邮件配置 | **只**从 `app_user.email` 解析；渠道 `config["to_addr"]` 不作为订阅兜底 | 我们比 MS 更紧：payload 任何字段都递不进地址（钉在 `test_email_carries_iam_addresses_not_the_channel_default`） |
| 一条订阅绑几个渠道 | 标量 `project_robot_id`（默认 `'NONE'`） | `channel_ids` JSON 列表 | 我们更宽，代价是回执按渠道各自成立（与 1E T3 的 `channels[]` 形状一致） |
| 发送并发 | `@Async("threadPoolTaskExecutor")` fire-and-forget | 有界内联 await，逐渠道落 `last_send` | 见「发送的并发形状」那行 |
| 站内信收件箱 | 有（`notification` 表 + 清理 job） | **无** | 仍是缺口，见下 |
| `ASSIGN` / `COMMENT` / `REPLY` | 有（`BUG_TASK_ASSIGN`、`BUG_TASK_COMMENT`/`AT`/`REPLY`） | **无订阅**，但发射点的前置条件我们已具备：评论面存在（`defect_comment_add` 等三个服务）、被回复人在行上（`reply_user_id`） | 三条能做没做，是分批不是能力；`AT` 裁不做（`notifier` 列有意不建） |

### 页面

MS 是项目菜单下的独立路由、页内两签（消息设置 / 机器人列表）。我们**没照抄这个位置**：
订阅挂在设置页 `NotifySubscriptionTab` 一签（`web/src/settings/NotifySubscriptionTab.tsx`，
由 `web/src/pages/settings.tsx:111` 挂载），渠道页保持原样。理由是入口已经存在——再开一个
「消息管理」独立页会让渠道有两个入口，而两入口的权限位与刷新语义迟早分叉。
**这一条是对 MS 的有意偏离**，不是漏做。

### 残余缺口（按能不能立刻做排）

1. **10 类对象的发射点**：表结构已按可扩展形状建，加一类只加发射点。
2. **`ASSIGN` / `COMMENT` / `REPLY`**：前置条件已核实存在，逐条各自取证发射点与上下文取值。
   → **2026-11-26 D321 已结**：`COMMENT` 落地、`ASSIGN` 落地、`REPLY` 改判裁不做，见下一节。
3. **站内信收件箱**：整套子系统（未读、回执、清理、壳页面），不是加字段。
4. **`AT`**：裁不做，除非富文本 @ 能力先落地——一条永不触发的订阅比缺一条更骗人。

## D321 落地：补上 COMMENT、有意比 MS 宽一档加了 ASSIGN、REPLY 改判（2026-11-26）

D320 那句话「三条能做的没塞进本轮，凭的是边界不是能力」现在兑现了。这一节只写**改了哪几条
裁定**与**为什么**，实现细节见台账 §112。

| 事件 | 上一节的裁定 | 现在 | 凭据与理由 |
|---|---|---|---|
| `COMMENT` | 能做，backlog | **已落地** | 发射点 = `defect_comment_add`，且**只有顶层评论发**（`if not payload.parent_id`），回复不发不是偷懒：`NoticeSendService.send()` 按 event **精确匹配**订阅行，回复一条评论发的是 `REPLY` 而非 `COMMENT`——**MS 里回复一条评论，COMMENT 的订阅者同样收不到**。我们照 MS 停在这一步。（机制归因见台账 §112.1 收盘复核：先前这里写的「relatedUsers 支路只喂被回复者」是送达人那一层，不决定事件归属） |
| `ASSIGN` | 能做，backlog | **已落地，且比 MS 宽一档** | MS 的 `BUG_TASK_ASSIGN` **不在订阅面**：`BugSyncNoticeService.sendHandleUserNotice():68-88` 直接 `sendAnnouncement(receivers = 处理人一人)`，绕开 `message_task`。我们把它做成可订阅事件是**有意偏离**：本仓没有站内信收件箱，MS 那条「只发给处理人本人」的路在这里没有落点——不做成订阅事件就是彻底没有「活儿派给谁了」这件事。判据与 MS 同形：处理人**真的换了人**才发（`BugService.java:1076-1078`），清空处理人算一次 |
| `REPLY` | 能做，backlog | **裁不做** | 上一节说「能做」凭的是「发射点现成」，但那只对了发射点。REPLY 的**送达面**在 MS 里从落库那一刻就只通往站内：`CreateRobotResourceService.setAtMessageTask():147-181` 确实给 `BUG_TASK` 建了 `AT`/`REPLY` 的 `message_task` 行，但那些行 `receivers` 是空列表且 `projectRobotId = robot_in_site`；界面清单又来自 `message_task.json` 的**槽位**（`NoticeMessageTaskService.getMessageList():310` 拿 DB 行往槽位回填），而 `BUG_TASK` 只有 `CREATE/UPDATE/DELETE/COMMENT` 四个槽——**REPLY 没有槽，改不了也绑不到 webhook**。本仓同样没有收件箱 ⇒ 一条 REPLY 订阅除了往 webhook 群里再打一条与 COMMENT 几乎重复的消息，**没有任何独立效果**。做一条不改变任何送达结果的订阅，比缺一条更骗人（与 `AT` 同判据）。前置：站内信收件箱 |
| `AT` | 做不了 | **仍做不了**（不变） | `notifier` 列有意不建（`defect/models.py:247`「建了就是有列没写入方」） |

### 这一轮自查推翻的东西

1. **「`ASSIGN`/`COMMENT`/`REPLY` 三条能做没做」这句本身是半对的**。前两条对，第三条把
   「发射点存在」当成了「能力存在」——事件的可用性由**发射点 + 送达面**两头决定，只看一头
   就会立一条建出来才发现没意义的订阅。支撑「做」的证据和支撑「不做」的证据一样要核。
2. **`defect/services.py`、`core/service.py`、前端 `notifySubscription.ts` 三处口径注释全在
   说「只有三个事件」「本仓没有评论面」**。评论面自 D190 就存在——那句假话当时正被用来支撑
   一个「不做」的裁定（D320 已记一次同类），同一句话在扩词表这轮又必须全部改掉，否则代码
   对了注释错了，下一个人照注释办事就把新事件当 bug 删了。
3. **`test_permission_matrix.py` 里「三个事件会被占满」的分母说明**随词表一起改了写法：
   靶子共用的口径本来就不该跟着词表长，改成说明「够不够是随词表长的，所以共用一条」。

### 现在的缺口（取代上一节的清单）

1. **10 类对象的发射点**（不变，仍是最大的一块）。→ **2026-11-26 D322 开了对象轴**，见下一节。
2. **`RESTORED` / `PURGED`**：回收站恢复与彻底删除今天仍不发——不是不能做，是这两个词一进来
   「回收站」这件事就有三种事件要说，得先定「移入回收站」要不要与它们并列成一组。
3. **站内信收件箱**：它现在同时卡着 `REPLY` 与 MS 那套「只发给本人」的送达形状。
4. **订阅级阈值**（「只发严重及以上」）：与事件词表正交，加列即可，但界面要能表达。
5. **`AT`**：等富文本 @ 能力。

## D322 设计裁定：打开对象轴，第一类是功能用例（2026-11-26）

「10 类对象的发射点」这句话在清单上挂了两轮，卡点不是发射点，是**这套东西从头到尾是按缺陷
一种写的**：钩子查询里 `object_type == "DEFECT"` 写死（`subscription_hooks.py:44`）、正文标题
写死「TestPilot 缺陷通知」、载荷键叫 `defects`、跳转链接拼 `/defects/<id>`、模板词表叫
`DEFECT_EVENT_LABEL`。加第二类的真实工作量在这五处，发射点只是尾巴。所以这一节先裁**轴怎么
通用化**，再裁**功能用例拿哪几个事件**——顺序反过来就会写出一套第二类要再改一遍的模板。

### 轴怎么开（五条，每条都是"漏改就永不对第二类生效"的那种）

| 处 | 现在 | 改成 | 为什么这样 |
|---|---|---|---|
| 钩子查询 | `object_type == OBJECT_TYPE`（常量 DEFECT） | 按载荷带的 `object_type` 过滤 | 常量那句注释本来就写了「漏改就是另一类事件永不通知」——现在就是那次"跟着分叉" |
| core 入口 | `defect_event(db, project_id, event, defects, operator_id)` | `object_event(db, project_id, object_type, event, objects, operator_id)`；`defect_event` 降成薄包装 | 六个缺陷发射点的判据（状态真变/换人/顶层评论）一个字都不该因为改名重写；包装层还在，`set_defect_event_hook` 的注入位与契约 1 的 lint 面不变 |
| 载荷键 | `{"event", "defects", ...}` | `{"event", "objects", ...}` + `object_type` | 键名叫 defects 时模板只能服务一类；改键的同时把模板里所有读它的地方一起改，漏一处就是第二类正文空 |
| 标题与事件标签 | `DEFECT_EVENT_LABEL`、`"缺陷通知"`、兜底 `"缺陷变更"` | `OBJECT_LABEL`（对象 → 中文）× `EVENT_LABEL`（事件 → 中文），标题 = `TestPilot 通知 · 缺陷 · 状态变化` | 「新建缺陷」这个词描述不了用例；两个轴分开之后，事件文案在两类之间是**同一个词**（都是「状态变化」），对象文案才是差异——这正是订阅页的形状 |
| 跳转链接 | 拼 `/defects/<id>` | 按对象类型查一张路由表 | 用例详情是 `/functional/cases/<id>`（`web/src/App.tsx:110` 注册的是 `path: "functional/cases/:id"`）。表里没有的类型**不拼**：链错路由比没有链接更坏。**本行原文写的是 `/functional-cases/<id>` 并标了「实际注册的路由」——那是没打开过 App.tsx 就写下的错事实，落码时被 `test_detail_paths_are_real_routes` 打红后改正，见台账 §113.1** |

**事件词表不变**（还是 CREATE / STATUS_CHANGED / DELETED / COMMENT / ASSIGN 五个），用例只
subscribe 其中四个。理由：D320 立"哪几个动作值得通知"这把尺与"是什么对象"无关，如果每类
自己发明一套事件名，订阅页就要按对象换下拉、模板要按对象写分支，那是十套尺子而不是十类对象。

### 功能用例拿哪四个：与 MS 的 `FUNCTIONAL_CASE_TASK` 逐槽对表

取证 `backend/services/project-management/src/main/resources/message_task.json`（用例段逐字八个
槽）+ `FunctionalCaseController.java:82`/`:105`、`CaseReviewFunctionalCaseService.java:477-583`、
`FunctionalCaseCommentService.java:172-191`、`FunctionalCaseMinderService.java:639`：

| MS 槽位 | 默认接收人 | 我们 | 理由 |
|---|---|---|---|
| `CREATE` | — | **做** | 发射点 `functional_case_create`（含脑图批量建，见裁定 1） |
| `UPDATE` | CREATE_USER, FOLLOW_PEOPLE | **改名成 `STATUS_CHANGED`**，只发 `case_status` 真变 | 与缺陷轴同判据同名字。MS 的 UPDATE 涵盖任何字段改动，照抄的后果 D320 已经写过一次：改一次标题挨一条外呼，几天后所有人把订阅关掉 |
| `DELETE` | CREATE_USER | **做 `DELETED`** | 单删 + 批量删折叠成一条摘要（同缺陷口径） |
| `COMMENT` | CREATE_USER | **做** | 发射点 `functional_case_comment_add`，只有顶层评论发；回复不发——`functional_case_comment_add:1060-1061` 已经算了 `reply_user`，那是回复链，不是订阅面（与 D321 的 REPLY 同裁） |
| `REVIEW_PASSED` / `REVIEW_FAIL` | CREATE_USER | **不做** | 我们这里这两个真相**不在用例上**：评审结论是用例×评审的**当前关联行**，读时聚合、库里没有第二份 status（`review/services.py:4-5`）。缺陷轴的 `STATUS_CHANGED` 有明确的 from → to 两个值可写进正文，评审结论没有那个形状，硬做就是"发一条正文里说不出从哪到哪的事件"。前置：站内信收件箱 |
| `EXECUTE_PASSED` / `EXECUTE_FAIL` | CREATE_USER | **不做** | 执行结论是**计划执行记录**的事，本仓已有 run 终态钩子与报告通知那条路；再挂一条"用例被通知"就是同一件事发两遍 |
| `REVIEW_AT`（代码里发，界面没槽） | 手挑 | **不做** | `CaseReviewFunctionalCaseService.java:477` 发 REVIEW_AT 而 json 里没有这个槽——**MS 自己也有一条发了没人能订阅的事件**，与 `AT` 同判据（`AT` 那一条见 D321 的 REPLY 结案） |
| `ASSIGN`（MS 用例面没有） | — | **做** | 与缺陷 `ASSIGN` 同形同词；MS 的 ASSIGN 本来就不在订阅面（`BugSyncNoticeService.sendHandleUserNotice:68-88` 走站内信），我们没收件箱 → 只能挂订阅，这条偏离 D321 已记，用例沿用 |

### 四条实现裁定（写码前先定，都是会被"顺手写成另一种"的那种）

1. **脑图保存不发 CREATE。** `functional_case_batch_copy` 与脑图那类批量建若都发 CREATE，一次
   导图保存就是几十条外呼。MS 脑图**发**（`FunctionalCaseMinderService.java:639` 调
   `commonNoticeSendService.sendNotice(..., Event.CREATE, ...)`）。**我们选择不发**，与 D321 已裁的
   `functional_case_batch_copy` 不发 CREATE 保持同一口径：批量建出来的东西是要接着编辑的草稿，
   通知的正确时机是人真的把它当用例用了（改名/进评审/执行）。
2. **`automation_status_sync` 发 STATUS_CHANGED。** 它是 `case_status` 的第二个写入方
   （`functional/services.py:1690-1695`，一条 `UPDATE ... WHERE id IN`，run 终态经
   `core/automation_sync.py` 调进来）。判据**必须仍是"值真的变了"**：现在是盲覆盖，要改成先读
   当前值再写（与缺陷轴同尺）。理由：这条腿存在的意义就是"跑挂了，用例回到进行中，责任人得
   知道"——不发就把这个开关唯一的通知价值留给了界面。发送者是 run 的触发人，不是计划创建人，
   所以 OPERATOR 占位符解的是 `ctx.user_id`（`automation_sync.py:47-51` 传的就是 actor）。
3. **`HANDLE_USER` 占位符在用例轴解成 `owner_id`。** 取证 `NoticeConstants.java:197-207`：MS 的
   接收人词表**只有四个**（CREATE_USER / FOLLOW_PEOPLE / OPERATOR / HANDLE_USER），没有"责任人"
   这个 token，所以 MS 用例槽的默认接收人才只有 CREATE_USER + FOLLOW_PEOPLE。我们让同一个 token
   按对象解成"这件事的承办人"（缺陷 = `handle_user_id`，用例 = `owner_id`，`models.py:49` 注释
   原话是"责任人"），既不新增第五个 token（那是自造词，两边迁移对不上），也让用户点的
   「处理人」在一个没有处理人列的对象上仍有唯一解。
4. **`STATUS_CHANGED` 的正文要带 from → to，所以状态显示名从写入方带来。** 用例三态
   prepare/underway/completed 的中文当前手抄在前端 `api/functional.ts:24-26` 与后端
   `functional/services.py:960`（统计用）两处；模板不 import functional 域（契约 1），所以在
   `notify/template.py` 立第三份手抄，并由相等断言钉住——这与 D320 钉"三份事件词表"同一条尺。

### 这一节自查出的东西

1. **`functional/services.py` 里 `case_status` 有两个写入方，其中一个不比较旧值**。这条不是在
   设计时想到的，是照 D320 的判据逐写入方走的时候发现的（`grep -n case_status` 出 515 / 630 /
   1694 三处写）。如果只给 `functional_case_update` 加判据，自动同步那条腿就是"每次 run 都发一
   条状态变化"，而同步的目标值常常就是当前值——**同一个假绿在同一个对象上会再犯一次**。

## D322 落地：对象轴真的开了，第一类是功能用例（2026-11-26）

上一节的五条表全部落码，功能用例接上同一条订阅流水线。**实现细节、16 条用例与 18 发变异在台账
§113**，这一节只写裁定兑现到哪、以及落码时推翻了我自己哪句话。

### 五条表的兑现位置

| 裁定 | 现在 | 位置 |
|---|---|---|
| 钩子按载荷的 `object_type` 过滤 | 已改，且有一条变异专门摘掉这个过滤条件打红 | `notify/subscription_hooks.py:57` `_FOLLOWER_SQL`、`:65` `_ASSIGNEE_KEY` |
| core 入口改名 `object_event` | 已改；**没留 `defect_event` 薄包装**（裁定里写的是"降成薄包装"）——`grep -rn "defect_event" app/ --include=*.py` 只剩四处注释、零调用点，留一个没人调的包装就是留给下一个人的第二个名字 | `core/service.py:254`、装配 `main.py:163` |
| 载荷键 `defects` → `objects` | 已改 | `core/service.py`、模板读表 |
| 标题与事件标签按「对象 × 事件」两张表 | 已改，标题 = `TestPilot 通知 · 缺陷 · 状态变化` | `notify/template.py:128` `EVENT_LABEL`、`:136` `OBJECT_LABEL` |
| 跳转链接按对象查路由表 | 已改，表里没有的类型不拼 | `notify/template.py:141` `DETAIL_PATH` |

功能用例的发射点是 **7 处**（五个事件，其中 DELETED 单删/批量两处、STATUS_CHANGED 手改/执行回写
两处）：`functional/services.py:565`、`:726`、`:737`、`:762`、`:853`、`:1157`、`:1797`。
裁定里说「脑图与批量复制不发 CREATE」这条**照办了**，`functional_case_batch_copy` 一个事件都不发。

### 落码时推翻的我自己的话

1. **「用例详情是 `/functional-cases/<id>`（实际注册的路由）」是错的**，真值
   `web/src/App.tsx:110` = `/functional/cases/<id>`。我标了"实际注册"却没打开过那个文件。抓住它的是
   我自己写的 `test_detail_paths_are_real_routes`——**如果照裁定文本实现，那是一条永不 404 的坏链接**：
   邮件点开是前端 404，而订阅页、后端、单测全绿。已在本节上方表格里就地改正。详见台账 §113.1。
2. **执行回写那条腿在 D322 之前一条用例都没钉过**。`git grep -l "automation_status_sync" HEAD --
   backend/tests` 是空的——它是 `case_status` 的两个写入方之一，却零覆盖。"盲覆盖改成先读旧值"这个
   改动如果没配两条用例（只对真动了的行发 / 尊重计划开关），就是一次 run 全量重发状态变化。
3. **用例状态中文最终是两份手抄，不是三份**。裁定里说要在 `notify/template.py` 立第三份并由相等
   断言钉住；落码时改成**发射点把显示名带进载荷**（`services.py:729`/`:731`、`:1801`/`:1803`），
   模板不认识用例状态码。理由：模板一旦认识状态码，它就要为每类对象各认识一套状态码——那才是真的
   写不完。尺子改成钉「前端 `api/functional.ts` ↔ `functional.services.CASE_STATUS_LABEL`」这一对
   （`test_case_status_labels_match_the_frontend`），并配正对照。**这是本节一处刻意的偏离，写下来
   防下一个人"照裁定补第三份"。**

### 现在的缺口（取代上一节的清单）

1. **其余 9 类对象的发射点**：轴已通用化。**但"接入一类只有三处分叉"是 D322 那轮的口径，只对
   缺陷与用例成立**（见下面逐类判定）——尺子兜得住词表与路由，兜不住"这个域到底有没有关注表 /
   有没有 `created_by` / 有没有 `:id` 路由"。**每类要重新判的是状态显示名要不要一份手抄**，别默认沿用用例的答案。
   （数目口径：MS 的 `taskType` 共 **11** 类，D320 接了 DEFECT、D322 接了 FUNCTIONAL_CASE ⇒ 剩 **9**；
   台账 §113.10 先前写「其余 10 类」是把 D322 之前那版清单抄过来了。11 是从
   `NoticeConstants.java` 的 `interface TaskType` 当场数出来的，`grep -c "String "` = 11，不是回忆。）
   9 类逐类对着我方模块的**列**判过（不是按"有没有模块"推）。结论推翻本节第一版分档：
   接入一类真正的前置不是"改三张表"，而是那个域**已经有**关注表、有 `created_by`、有 `:id` 路由。
   D322 写的"只有三处分叉"只在三条同时成立时才对——缺陷与用例恰好全中，所以那轮照不出来。
   - **`TEST_PLAN_TASK`（`testplan`）：唯一一条四张表齐的。** `plan_follower`（`testplan/models.py:94`、
     表名 `:112`，0043 迁移）、`PlanRecord.owner_id`（`:77`）、`created_by`（`:90`）、`plans/:id`
     （`web/src/app.tsx:131`）四项齐；计划无 `num` 列，模板 `num=None` 已容错。
     **但"只改分叉表"是错的，事件轴这边五件事只做三件**（台账 §113.11⑦ 逐条取证）：无评论表 ⇒
     `COMMENT` 无发射点；`plan_delete` 是 `_purge_plan` 硬删 ⇒ 抄「移入回收站」就是假文案；
     `PlanRecord` 无状态列、`stage` 是 max_length 32 的自由文本、`plan_status` 只是聚合读数 ⇒
     `STATUS_CHANGED` 要先答"状态指什么"。⇒ 已订 **D323** = 计划接 CREATE/ASSIGN/DELETED(改文案)
     \+ 「订阅事件按对象取子集」的口径改造（`_check_enum:50-56` 现在只对全局事件表校验，
     接了子集对象就能订到一条永不响的订阅）。
     MS 侧词表对照（台账 §113.12 补）：计划真正发的是 CREATE/UPDATE/DELETE（`TestPlanController.java:128/138/148`）
     加 EXECUTE_SUCCESSFUL/EXECUTE_FAILED（`TestPlanSendNoticeService.java:208-225`），**没有计划级 ASSIGN、
     也没有 STATUS_CHANGED**；我们只接 ASSIGN 而不引入 UPDATE，是有意的方言分歧（理由与「别来对齐」的
     交代写在台账 §113.12），执行结果两个事件留 backlog。
     开工前测绘（台账 §113.12）补两条形状差异：计划**没有计划级的责任人指派端点**（唯一的
     `assign` 是 `case-links/assign`（`services.py:1427`，指派的是计划里的用例而非计划本身）
     ⇒ 责任人变更只发生在 `plan_update` 的 `owner_set` 一段（`services.py:879-882`），ASSIGN 只能在
     该函数内比对新旧值发射，不像缺陷有独立入口；`plan_create`（`:658`）建表即带 `owner_id`（`:682`），
     所以计划的 CREATE 载荷里责任人可能已有值 ⇒ CREATE 正文念不念责任人是 D323 自己的口径。
     「按对象取子集」**要改的只有后端校验一处**（取证与逐条点错见台账 §113.12）：
     `_check_enum`（`subscription_services.py:50-56`）拿全局元组 `SUBSCRIPTION_EVENTS`
     （`notify/models.py:56`）判事件，不动它就能存进一条前端画不出来的订阅＝订得到、永不响。
     前端两份事件表 D322 就已是**按对象键的**（`notifySubscription.ts` 的 `EVENTS:59` 与
     `PLACEHOLDERS_BY_OBJECT:81`，都是 `Record<NotifyObjectType, …>`；`OBJECT_TYPES:50` 是对象清单本身），
     接计划只是在对象清单加一项、另两张表各加一行三条，**不存在「改成按对象」**。
     会红的是词汇门的**分母**两条：`test_d322_object_axis.py:115`（对象数恰好 2）与 :116
     （每类恰好 5 个事件）；:170-171 也会红，原因同样是左半边手写了两个对象。**不许预先报数，
     也不许删断言**——这两条分母是我们唯一的两端对齐机制（MS 那边树由服务端给，前端不写事件表）。
     发射点清点（台账 §113.12 表）：`PlanRecord` 的写服务六个，只接三个 ——
     `plan_create`:658 发 CREATE、`plan_update`:853 仅 `owner_set` 分支发 ASSIGN、
     `plan_delete`:933 发 DELETED；**`plan_batch_delete`:954 / `plan_archive`:994 /
     `plan_copy`:1026 都不发**。前两条跟 MS：计划控制器上 `@SendNotice` 只有三个注解
     （`grep -c SendNotice` 得 4，:19 是 import；注解在 :128/:138/:148），`/batch-delete`（:182）、
     `/copy`（:211）、`/batch-archived`（:223）一个都没挂。`plan_copy` 那条不靠 MS 撑：
     本仓 `functional_case_batch_copy`（`functional/services.py:950`，区间内 `object_event`
     命中实测 0）同样不发 CREATE，**复制不通知已是既成事实**，只给计划开就是自相矛盾；
     要接就是用例+计划+缺陷一起接的跨对象一刀（含"复制 200 条算几封"），已进 backlog。
     STATUS_CHANGED 不给计划也不是省事：`archived`（`testplan/models.py:60`）是唯一的**存储**状态
     真相，`stage`（:68）是自由文本、`not_started/in_progress/completed` 由时间列现算成快照（:306）
     ⇒ 没有可挂的"状态流转动作"，挂 `plan_archive` 就是"归档发、反归档不发"的半边货。
     ⇒ 计划子集 **CREATE/ASSIGN/DELETED 三条**，词汇门 :116 按 **5/5/3** 断（不是 `>=3`）。
     同轮抓到的门缺陷（与 D323 无关，单独一刀）：`test_d322_object_axis.py:47` 读 `web/src/App.tsx`，
     磁盘与 git 都是 `web/src/app.tsx`——Windows 不敏感所以今天绿，区分大小写的 FS 上
     `test_detail_paths_are_real_routes`（:133-138）会 `FileNotFoundError`，即"整条门没跑"而非"少测一点"。
     改门的常量，不 `git mv` 改名。

   - **`API_SCENARIO_TASK`（`scenario`）：缺关注表。** `owner_id`（`scenario/models.py:38`）、
     `created_by`（`:50`）、`scene/:id`（`app.tsx:143`，前缀是 `scene/` 不是 `scenario/`）都在，
     但全仓 `grep __tablename__` 只有 3 张 `*_follower`（defect / functional_case / plan）。
     直接开的后果是**静默**的：`_followers` 查不到表返回 `[]`（`subscription_hooks.py:103-107`），
     关注人这档永远解不出人也不报错；而 `test_d322_object_axis.py:153-154` 要求
     `set(_ASSIGNEE_KEY) == set(_FOLLOWER_SQL) == 全部对象` ⇒ 要么补 `scenario_follower` 迁移，
     要么改这条不变式——口径决定，不许"先接了再说"。另：`owner_id` 只在 create/copy 写
     （`scenario/services.py:338`、`:571`、`:638`），无 payload 写入口 ⇒ ASSIGN 在这类对象上
     没有可观察形状，别接一个发不出的事件。
   - **`API_DEFINITION_TASK`（`api_test`）：三个前置全缺。** ① 无关注表；② `api_definition` /
     `api_case` 都**没有 `created_by`**（`api_test/models.py:18-35`、`:51-68`；`TimestampMixin` 只给
     两个时间戳，`core/db.py:56-60`），而 `_resolve` 无条件读 `items[0]["created_by"]`
     （`subscription_hooks.py:147`）⇒ CREATE_USER 恒解不出，命中口径③「解不出人不发」
     = **整条通知静默不发**；③ 前端无 `:id` 路由（详情是列表页抽屉 `#/api?def=<id>`，
     `app.tsx:96` + `pages/api.tsx:264-290`），而现有路由门要求 `path: "<前缀>:id"` 字面存在
     （`test_d322_object_axis.py:133-138`）⇒ 先加真路由，或按对象关掉"链接"这件事。
   - **`CASE_REVIEW_TASK`（`review`）：没有承办人这一列。** 评审人挂在 `(review_id, case_id)` 上
     （`review/models.py:87`、`:91`），`_ASSIGNEE_KEY` 是单列取值（`subscription_hooks.py:128`）
     表达不了；行上只有 `created_by`（`:63`）。要么裁"评审不办 ASSIGN"（那 `ASSIGNEE_ROLE` 这格
     填什么得先答，`:149-150` 会拿它对齐前端 HANDLE_USER 文案），要么给评审加一列责任人。
   - **接不了 / 不是同一件事**：`BUG_SYNC_TASK` 无对应物（无第三方缺陷集成，与 MS 无 ADB 模块同理）；
     `TEST_PLAN_REPORT_TASK` 在 MS 全仓只有**一个** `@SendNotice` 且 event=DELETE
     （`TestPlanReportController.java:80`）；`JENKINS_TASK` 唯一的发处在计划报告回执上、
     event=EXECUTE_SUCCESSFUL/EXECUTE_FAILED（`TestPlanSendNoticeService.java:225`）——
     这两个套不上「新建/状态/删除/评论/指派」那五个，前者是报告删除、后者与我方
     `notify/hooks.py:64-85` 的执行失败通路**语义重叠**；`SCHEDULE_TASK` 在 MS 只出现在权限与
     模板选择处（`NoticeTemplateService.java` 等），没找到 `@SendNotice` 发点，我方对应问题
     仍是并轨还是并存。
   - 通用收获（写进尺子，别只留在这段话里）：**半接的对象是绿的**。`template.py:197`
     `ASSIGNEE_ROLE.get(...) or "经办人"`、`_followers` 的 `return []`、`:180` 的 `or ""` 三处兜底
     叠起来，一类忘了补表照样发出正文只是**少一批人、叫错一个称呼**。词表门只保证"键齐全"，
     保证不了"解得出人"——后者要靠 113.11③ 那条 e2e 的接收人断言面，每接一类补一条。

2. **`RESTORED` / `PURGED`**（不变）；**站内信收件箱**（不变，仍同时卡着 `REPLY` / `REVIEW_*` / `AT`）；
   **订阅级阈值**（不变）。
3. **用例评审结论 `REVIEW_PASSED` / `REVIEW_FAIL`**：裁定即「不做」，理由不变（结论不在用例行上，
   没有 from → to 的形状）。
4. 下一号 ~~**D323**~~ ~~**D324**~~（2026-11-27 收盘：**D323 已落地**，见本节末「D323 落地」与
   台账 §113.15；D324 尚未开工也未裁定内容，故这里**不再写一个号当承诺**——上一版把
   「下一号 D324」写在 D323 还没落地的时候，等于用散文替 backlog 排了序。下一号取哪个域，
   等对着上面第 1 条那张逐类判定表重新数过再定）。



## D323 落地：对象轴第三类接上，事件轴自此有了真子集（2026-11-27）

第 1 条里对 `TEST_PLAN_TASK` 的逐类判定**已按原判执行完毕**，台账见 §113.15。落地后本节要改口的
只有两处，其余判定原样成立：

1. **「接入一类只有三处分叉」现在有了反例。** 计划确实四张表齐（关注表 / `owner_id` /
   `created_by` / `:id` 路由），但事件轴**不是全局五元组的复制**：`DELETED` 换成物理删文案
   「已删除」，`STATUS_CHANGED` 与 `COMMENT` 因为「没有落库的状态列」「没有评论表」而**不给**。
   由此引入本仓第一个口径改造：**校验按对象判**（`subscription_services._check_enum` 读
   `SUBSCRIPTION_EVENTS_BY_OBJECT`，`notify/models.py:86`，`TEST_PLAN` 那一条在 `:90`；
   校验入口 `subscription_services._check_enum:50`）。接下一类之前先答
   **「这类到底发得出哪几条」**，别默认继承五元组——不改造就能存进一条前端画得出来、
   后端永不触发的订阅，那是订阅面最坏的失效（用户以为自己订上了）。
2. **硬删的对象多一件前置：接收人要删除前快照。** 通知发在业务 commit **之后**，而
   `plan_follower` 与计划行同事务删净 ⇒ 「删除时通知关注人」这条最自然的订阅若只认现查
   **永不送达**。做法是载荷带**用户 id 快照**、钩子取「快照 ∪ 现查」（`hooks._follower_ids`），
   成员位与邮箱仍在发送侧现判，所以 D319「地址不许由载荷递进来」不受影响。
   ⇒ 接下一类时若它的删除也是硬删（`PURGED` 一类），**这一件是必做项，不是优化项**。

**新增一类的完整清单**（D322 记的「三处分叉」+ 本轮补的两件）：分叉表加一行、
后端事件常量在业务域手抄一份（契约 1，词汇门钉相等）、承办人称呼/路由/对象名三份手抄表各加一行、
**事件集合按对象判定**（不假定全集）、**若硬删则载荷带接收人快照**。

零迁移：`object_type` 是 `String(24)`，`"TEST_PLAN"` 放得下（门禁 ⑧ 实测 `0069 -> 0069`）。

## D324 落地：工作台五块面板（2026-11-27）

第 3 节逐页对照与第 4 节登记在册的「面板清单」缺口**本轮闭合**：人员概览 / 接口覆盖率 /
缺陷处理人统计 / 计划概览 / 接口变更五块面板落了地。台账见 §114；这里只记三条会改变后续判定的口径结论。

1. **面板是聚合，不是新表，而且一张迁移都没有。** 面板所有数都来自已存在的模块表按项目聚合
   （人员概览=项目成员×各表 created/owner 计数、覆盖率=ApiDefinition×ApiCase×场景引用、
   缺陷处理人=Defect×handle_user_id、计划概览=PlanCaseLink×executor_id、接口变更=ApiDefinition
   时间窗），与 MS `DashboardService.java` 自己零领域表的做法同源。**磁盘上没有一行迁移
   （门禁 ⑧ 实测 `0069 -> 0069`）**——「卡片布局存 localStorage」那半句在此前已裁定不并进本刀
   （要建表+迁移，破坏「零迁移」承诺），本节维持该裁定。
2. **逐段降级把「没权限」和「没数据」区分开了。** 整块面板只吃一个 `workbench:read` 门位，
   每个内容段再单吃它自己的 READ 位（`api:def:read` / `functional:case:read` / `defect:defect:read` /
   `scenario:read` / `testplan:plan:read`）；缺内容位时该段 `ok=false` + 点名字段（与 stats 区的
   checkModule 降级同一把尺，只是这次是五段分别降级，其余段照常出数）。前端的诚实条款连带成立：
   覆盖率为 **null（没接口）画「-」不画 0%**、接口变更**没有作者列就不画作者**、处理人未指派组
   **画「未指派」不是空串**、计划概览**没选计划给 no_plan 说明条不猜最新一条**。
3. **计划概览是单计划面板，且复用 `plan_status_batch`。** MS 的计划面板是「选一个计划看它的
   进度」；本实现由前端下拉选计划、带 `plan_id` 重发同一次请求（五张面板同一次响应），进度与率
   **不重算**——直接调 `REGISTRY` 里的 `plan_status_batch`（与 `planDetail` / `planReport` 同一份
   `_rates` 算式，不给「六份算式」再添一份）。执行人分组单独一次 `PlanCaseLink GROUP BY
   executor_id`（`未指派`=null/空，排在最后，不冒充名字）。

零迁移：五段全读在建列/在建表，无新表无新列。前端懒加载挂在 `workbench.tsx`（与趋势图同理由：
面板区含计划选择器与若干列表，从首页 index 路由静态引着会让每个页面首屏都背上它）。

## 系统设置拆页补完（2026-12-02，第三轮）

上一轮把「环境管理 / 性能报告 / 系统参数」拆成独立页后，「仍未补」段还剩三块平台级登记面
挤在「项目与成员 → 集成与资源」一个 Tab 里。本轮按同一口径拆完，MS 的对应入口逐个对上：

| MS 系统设置入口 | 本平台 | 说明 |
|---|---|---|
| 服务集成 | `/integrations` | 复用 `IntegrationsSection`；新建/编辑/启停/删除全走真实接口，令牌只回末 4 位 |
| 资源池 | `/resource-pools` | 复用 `PoolsSection`；容量为登记值（页面明写不冒充调度器） |
| 插件管理 | `/plugins` | 复用 `PluginsSection`；「已启用」≠「已装载」，装载列恒为未装载 |
| 用户管理 | `/system/users` | 复用 `UsersTab`；自己那一行没有启停把手（后端必 400） |
| 操作日志 | `/system/audit-logs` | 复用 `AuditTab`；GET 不落审计，空列表给「这段时间没有写操作」的解释 |
| 系统参数 | `/settings/system-parameters` | 上一轮已建；本轮把原 Tab 上的「系统与许可」卡片移到这里（`system:info:read` 同门禁） |

随之确定的三条口径：

1. **一个功能只留一个入口。** `settings.tsx` 的 `platformTabs` 整段删除，本页只剩项目级 6 枚
   Tab（成员/角色/执行配置/模板与字段/缺陷状态/消息设置），页面标题由「项目与成员」改为
   「项目设置」——平台级配置不再出现在这一页。
2. **菜单可见性收成一份名单。** 原过滤条件是内联的 `l.key !== "notify" && l.key !== "sysparams"`，
   本轮新增两枚平台页后改为 `PLATFORM_ONLY`（notify / sysparams / platform-users / audit-logs）。
   路由本身不藏：直访仍进得去，页面给诚实空态。
3. **不做「双入口」过渡。** 拆页时没有保留旧 Tab 做兼容——旧 Tab 与独立页同时存在，等于
   两处都能改同一批数据，而其中一处不在主路径上，长期必然漂移。

验证：`tsc -b --force` / eslint / `pnpm build` 通过；`settings` / `PlatformOpsTab` / `UsersTab` /
`AuditTab` / `layout`（navMenu、shell、HeaderCrumbs）共 194 例通过；新增
`pages/platformUsers.test.tsx`、`pages/auditLogs.test.tsx` 各 2 例，钉「系统管理员进页拉数」与
「非管理员给空态且不发请求」；浏览器走查 13 项全过（`.tmp/accept-split-pages.mjs`，截图
`.tmp/accept-shots/11..16`），含一次真实的「新建服务集成 → 列表出现 → 删除」闭环，
数据库里临时行已确认清零（`service_integration` LIKE '验收临时集成-%' = 0）。

**仍不做**：邮件 / LDAP / 认证 / 模块管理 / 显示设置页签（裁定见「四项待裁结案」一节，没有承载
它们的子系统）；工作空间 / 用户组（本平台的组织即工作空间层，用户组没有对应的授权模型）。

补记：上一轮列为「未在浏览器实点」的性能用例复制弹窗已补走查（`.tmp/accept-perf-copy.mjs`，5 项全过）：
打开带源用例名、副本名默认「源名 - 副本」、空名被拦且弹窗不关、取消后行数不变。未写业务数据。
