# TestPilot 实施计划（2026-12-12 修订版）

> 三轮审计：页面级（真浏览器 1024×639 巡检 + 5 个模块代码并行读）、结构级（29 个模块 models 逐条反查跨域关系）、对标（MeterSphere 实机左侧菜单全展开 + 源码 `D:\item\metersphere` 的实体与服务）。
> 本文件只写四件事：**现状证据（file:line）／改什么（到函数、列、组件）／验收（命令或可观察结果）／涉及文件**。没有背景叙述，没有价值主张。
> 修订：删掉三档差距表、产品价值层、版本路线等叙述；重复任务已合并（原 P-1/P-3/P-6 → R-1/R-2/R-3；S-1 吸收失败处置台）；R-1 按 MeterSphere 的"报告即执行容器"重写，不再自造批次号。
> **覆盖度声明**：导航（8 组 / 20 个二级项）+ 领域实体 15 个 + 已逐页看过的页面（工作台 1、测试跟踪 6、接口测试 3、UI 测试 3、性能测试 2、项目设置 9 个子页、系统设置 11 页、项目报表 1）。弹窗字段、工具栏与列表列已记录；空态、校验、权限可见性只覆盖部分页面；未看 2 项见 §9。

---

## 0. 结论与索引

四条结论：

1. **页面级**：数量口径会骗人、编辑面不防丢、报告回不到用例、文案是工程话（P0-* / D-* / C-* / L-*）。
2. **数据边**：缺陷无 run 指针、计划报告无 run 指针、需求只有自由文本、版本不进执行、无 CI 入口（S-*）。
3. **流程**：一次投递不是一个对象，投递后失明、无法重跑失败集（R-*）。
4. **信息架构**：测试主线（用例→评审→计划→执行→报告）被拆到两个一级模块，报告入口 7 个却没有"这次执行的报告"（I-*）。

| ID | 一句话 | 层 | 依赖 |
|---|---|---|---|
| P0-1 | 登录后自动选项目；零项目给创建入口 | 页面 | — |
| P0-2 | 工作台项目列表失败不画"还没有项目" | 页面 | — |
| P0-3 | 性能用例补总数与分页 | 页面 | — |
| P0-4 | 单接口"用例"页签补总数与加载更多 | 页面 | — |
| P0-5 | UI 用例补执行入口 | 页面 | — |
| P0-6 | 三个编辑面补未保存离开拦截 | 页面 | — |
| P0-7 | 公共用例库单条删除补确认 | 页面 | — |
| D-1 | 接口列表"最近结果"补 pending 态并改并发 | 口径 | — |
| D-2 | 功能用例统计失败不画"共 0 条" | 口径 | — |
| D-3 | 个人中心资产失败画 `—` | 口径 | — |
| D-4 | 403 与加载失败分流；数据集只读 | 口径 | — |
| D-5 | 平台治理按权限收敛 | 口径 | — |
| D-6 | 7 个可直达路由补整页权限门 | 口径 | D-5 |
| C-1 | 9 处页头说明去工程话 | 文案 | — |
| C-2 | 英文枚举补中文词表 | 文案 | — |
| C-3 | 性能用例列数 ≤8；列设置补环境 | 列宽 | — |
| C-4 | 环境表单三条校验 | 表单 | — |
| C-5 | 工作台空数据瘦身 + TOP1 改名 | 版式 | — |
| L-1 | 报告/删除清单用例名可点 | 闭环 | — |
| L-2 | 统计卡可下钻 | 闭环 | L-1 |
| L-3 | 调试面板"查看运行记录" | 闭环 | — |
| L-4 | 跨页落地不丢上下文 | 闭环 | — |
| S-1 | 缺陷带执行现场 + 失败处置 | 数据 | 迁移 |
| S-2 | 计划报告能落到具体 run | 数据 | 迁移 |
| S-3 | CI/CD 接入 | 数据 | 迁移 |
| S-4 | 需求追溯：先引用后实体（待裁） | 数据 | 迁移 |
| S-5 | 版本进执行（待裁） | 数据 | 迁移 |
| S-6 | 报告中心收敛为六页签 | 页面 | — |
| S-7 | 通知覆盖非定时触发 | 数据 | 迁移 |
| S-8 | 评审扩到四类用例 | 数据 | 迁移 |
| S-9 | 影响分析开 HTTP + 用例详情反查卡 | 数据 | — |
| S-10 | 报告环境口径（需裁） | 口径 | — |
| R-1 | 执行报告对象 + 执行详情页 | 流程 | 迁移 |
| R-2 | 重跑失败集 | 流程 | R-1 |
| R-3 | 运行记录自刷新 + 报告走 SSE | 流程 | — |
| R-4 | 项目模板 + 导入生成冒烟用例 | 流程 | — |
| R-5 | 工作台四页签（仪表盘/待办/关注/我创建的） | 流程 | — |
| R-6 | 执行配置层（模式/资源池/队列） | 流程 | R-1 |
| I-1 | 测试计划与报告回归"测试跟踪" | 信息架构 | — |
| I-2 | 域首页"最近一次执行 → 报告" | 信息架构 | R-1 |
| I-3 | 系统设置二级页签分组平铺 | 信息架构 | D-5 |
| F-1…F-29 | 逐页对照补充（评审台、查看引用、批量流转、列模板等） | 对齐 | 见 §4.6.1 / §4.6.3 |
| T1…T8 | R-1 的开发任务拆分（迁移/后端/前端/收尾） | 实施 | 见 §10 |
| Stage A…E | 统一执行路线、提交边界与回滚 | 路线 | 见 §11 |

---

## 0.5 对标基线（MeterSphere 实机 + 源码）

实测环境：`http://192.168.1.5:18000`，admin 登录，左侧 8 组 20 个二级项；源码 `D:\item\metersphere`。

**它的执行模型（源码）**

| 事实 | 位置 |
|---|---|
| 计划持有"当前报告"与执行次数 | `TestPlan.reportId` / `executionTimes` |
| 每条计划用例行直接存执行态与缺陷数 | `TestPlanTestCase.status` / `executor` / `reportId` / `issuesCount` |
| 一次执行有队列对象（报告 + 模式 + 资源 + 取号） | `TestPlanExecutionQueue(reportId, runMode, resourceId, num, executeUser)` |
| 报告在投递前创建，执行中翻转标记 | `TestPlanReport.isApiCaseExecuting/isScenarioExecuting/isPerformanceExecuting/isUiScenarioExecuting` + `runInfo`；`TestPlanReportService` 写入 |
| 执行有配置层，投递前校验资源池 | `RunModeConfigDTO` + `TestPlanService.verifyPool` / `updateRunModeConfig` |
| 用例有版本链与评审态 | `TestCase.refId` / `latest` / `order` / `reviewStatus` / `demandId` / `demandName` |
| 评审覆盖 4 类对象 | `TestCaseReviewTestCase/ApiCase/Load/Scenario` |
| 缺陷有第三方同步字段 | `Issues.platform` / `platformStatus` / `platformId` |
| 计划有成员表 | `TestPlanPrincipal(testPlanId, principalId)` |

**它的 IA（实测）**：测试跟踪 = 首页 / 功能用例 / 用例评审 / 测试计划 / 缺陷管理 / 报告；接口测试 = 首页 / 接口定义 / 接口自动化 / 测试报告；UI 测试 = 元素库 / UI 自动化 / 测试报告；报表统计 = 项目报表；项目设置 = 项目信息 / 项目成员 / 项目环境 / 文件管理 / 更多（模版管理、消息设置、操作日志、版本管理、应用管理、自定义代码片段）；系统设置分"系统"与"工作空间"两组平铺。

## 0.6 本仓与它的四个结构差

1. **聚合根不同**：它以报告为中心（`plan.reportId` → `reportId` 传到每条计划行与队列），我们是 run；报告在它那里投递前创建、执行中更新，我们是事后快照（`reportsTab.tsx:185`）。→ R-1 按报告重写。
2. **计划行没有状态**：`plan_case_link` 只有 `env_id/executor_id/seq`，执行态现算、缺陷数没有。→ S-2 扩为三列（`last_report_id/last_status/issues_count`）。
3. **执行没有配置层**：它串行/并行 + 资源池 + 取号排队；我们是一个 HTTP 里的 for 循环 + Celery 投递（`testplan/services.py:3373+`）。→ R-6。
4. **IA 把主线拆了**：它的"测试跟踪"含计划与报告；我们把 `plans` 与 `reports` 放进"任务中心"（`navMenu.tsx:120-133`）。→ I-1。

**不抄的两条**：需求实体（它也只有 `demandId + demandName`，追溯靠外部系统）；缺陷第三方同步（它服务 Jira 等平台，我们没有对接对象）。

---

## 1. 页面级（P0）

### P0-1 登录后自动选项目；零项目账号给创建入口

**现状**
- 未选项目时工作台只剩一张提示卡（`workbench.tsx:796-804`），整屏约 70% 空白；此时 9 个一级模块都是同一句"先在工作台选项目"（`layout/ProjectGate.tsx:24-35`）。
- 当前项目只存在 `localStorage.tp_project`（`auth/store.ts:36`），换浏览器/清缓存/新账号一律停在"选择项目"。

**改法**
1. `auth/store.ts` 的 `bootstrap()`：token 就绪后若 `project` 为空，拉一次 `/projects?size=1`，有项目就 `setProject(items[0])` 并落 `tp_project`。
2. `ProjectGate` 空态分叉：无项目时标题"你还没有项目"、主按钮"新建项目"（跳 `/projects?create=1`）；有项目保留现有文案。
3. 工作台未选项目时 `desc` 改动作句："在下方选一个项目开始；没有项目就新建一个。"

**验收**：清 `localStorage.tp_project` 后刷新，有项目则首屏直接出统计卡；零项目账号任意项目页给"新建项目"，不出现"去工作台选项目"。

**涉及文件**：`web/src/auth/store.ts`、`layout/ProjectGate.tsx`、`pages/workbench.tsx`、`pages/projects.tsx`

---

### P0-2 工作台项目列表失败时不得画"还没有项目"

**现状**：`workbench.tsx:744-752` 的 `load()` 只有 `try/finally`，`/projects` 失败后 `items` 保持 `[]`，`:808-813` 画"还没有项目"+"新建项目"。

**改法**：加 `failed` 状态与 `catch`；失败分支用 `EmptyState variant="error"`，主按钮"重试"，不渲染项目墙、不出现"新建项目"。

**验收**：DevTools 把 `/api/v1/projects` 置 500，出现"项目列表没取到 + 重试"，无"新建项目"；恢复后点重试回到正常项目墙。

**涉及文件**：`web/src/pages/workbench.tsx`

---

### P0-3 性能用例列表补总数与分页

**现状**：`performanceCases.tsx:161-171` 不传 `size`；`api/performance.ts:311-315` 原样透传；后端 `PerfCaseListIn.size` 默认 50（`performance/schemas.py:188-193`）。第 51 条起界面上不存在。

**改法**：与 `defects.tsx`/`functionalCases.tsx` 同构，`useServerList` + `ListPager`，请求带 `current/size`，页脚"共 N 条"。

**验收**：造 60 条，页脚"共 60 条"，能翻到第 2 页看到第 51 条；只在第 2 页的名字能搜到。

**涉及文件**：`web/src/pages/performanceCases.tsx`、`web/src/api/performance.ts`

---

### P0-4 单接口"用例"页签补总数与"加载更多"

**现状**：`api/CaseList.tsx:344-350` 固定 `listPath(50, null)`，`next_cursor` 只在全选路径被消费；`api.tsx:1948-1951` 用 `rows.length` 当总数。

**改法**：列表底部"加载更多（还有 N 条）"或改页码分页，消费 `next_cursor`；页签数字改用 total，拿不到 total 时按 `api.tsx:426` 既有口径只写"用例"。

**验收**：60 条用例的接口页签显示"用例(60)"并能加载到 60 条；后端无 total 时不出现数字。

**涉及文件**：`web/src/api/CaseList.tsx`、`web/src/pages/api.tsx`

---

### P0-5 UI 用例补"执行"入口

**现状**：`pages/uiCaseDetail.tsx` 操作条只有"保存/调试"；`pages/uiCases.tsx:898-916` 行操作只有"打开/删除"；后端 `POST /api/v1/ui-cases/{case_id}/run` 已在契约（`api/schema.d.ts:1922`），前端从未调用。

**改法**
1. `api/ui.ts` 增 `runCase(caseId, { project_id })`。
2. 详情页操作条加"执行"（`ui:case:run`，无权限不渲染），dirty 时先"保存再跑"。
3. 列表行操作把"执行"提到主位。
4. 成功后跳 `/runs?run=<id>` 并 toast"已入队，结果在运行记录"。

**验收**：有权限两处都能点，入队后跳转并高亮；无权限两处都不渲染。

**涉及文件**：`web/src/api/ui.ts`、`pages/uiCaseDetail.tsx`、`pages/uiCases.tsx`

---

### P0-6 三个编辑面补"未保存离开"拦截

**现状**：接口抽屉 `api.tsx:1458-1461` 直接关；用例弹窗 `api/CaseList.tsx:1112-1116` 同款；导入向导 `api/ImportWizard.tsx:195` 直接 `reset()`。全仓只有 `scene/SceneEditor.tsx:146-157` 做了 `useBlocker` + `beforeunload`。

**改法**：`DrawerShell`/`ModalShell` 增可选 `dirty`，脏时关闭前 `Modal.confirm`；三处各自算 dirty（表单快照比对 / `touched|unset|extractors` / `step>=1`）；同时挂 `beforeunload`。

**验收**：改一处后点遮罩/取消/后退都弹确认，选"继续编辑"内容不丢；未修改不弹。

**涉及文件**：`web/src/ui/DrawerShell.tsx`、`ui/ModalShell.tsx`、`pages/api.tsx`、`api/CaseList.tsx`、`api/ImportWizard.tsx`

---

### P0-7 公共用例库单条删除补确认

**现状**：`pages/publicCases.tsx:392-400` 直调 `deleteLibrary`，而批量删除（`:352-371`）有确认。

**改法**：单条补 `Modal.confirm`，文案与批量一致，确认按钮红色。

**验收**：单条删除必须确认；取消不发请求（请求计数断言）。

**涉及文件**：`web/src/pages/publicCases.tsx`

---

## 2. 口径与权限（D）

### D-1 接口列表"最近结果"补 pending 态并改并发取数

**现状**：`pages/api.tsx:129-131` 把 `!b || b.status==="none"` 都画"未运行"；徽标逐行串行 `await`（`:603-630`），返回前整列先写"未运行"。文件里已有 `unknown` 态（`:138-146`），漏的只是"还没取"。

**改法**：`badges[id]===undefined` 且请求在途时画 `—` + Tooltip"正在取最近结果"（`data-testid="run-badge-pending"`）；串行 `for` 改分片 `Promise.all`（每片 10 条）；收尾仍无值才落 `unknown`。

**验收**：弱网刷新首帧出现"正在取最近结果"；20 行取数用 Network 面板确认并发。

**涉及文件**：`web/src/pages/api.tsx`

---

### D-2 功能用例统计失败不得画"共 0 条"

**现状**：`pages/functionalCases.tsx:1037-1039` 失败置 `stats=null`，`:1604-1606` 仍画"共 0 条 · 回收站 0 条"。

**改法**：区分 `stats===null` 与真零：`null` 时该行画"—"，统计区给 `EmptyState variant="error"` + "重试"。

**验收**：统计端点 500 时不出现"共 0 条"；统计真为 0 时仍显示"共 0 条"。

**涉及文件**：`web/src/pages/functionalCases.tsx`

---

### D-3 个人中心"我的资产"失败画 `—`

**现状**：`pages/me.tsx:131-136` `value={assets[k] ?? 0}`，失败时六张卡全 0。

**改法**：加 `loadFailed`，失败时传 `—` 或整块换"资产没取到，重试"。

**验收**：my-assets 置 500，六张卡显示 `—`。

**涉及文件**：`web/src/pages/me.tsx`

---

### D-4 403 与"加载失败"分流；数据集只读角色不许改单元格

**现状**
- `pages/api.tsx:184` 只用 `canRead` 控按钮，无读权限也渲染列表，GET 403 被画成"接口列表加载失败"（`:1368-1371`）；兄弟页 `apiHome.tsx:72-79`、`api/ApiCaseView.tsx:183-190` 已经会说"缺 api:xxx 权限"。
- `pages/datasets.tsx:43-45` 的 `canUpdate` 只挡了删行按钮（`:226`），单元格输入框（`:217-223`）与保存（`:340`）对只读角色全开。

**改法**：接口管理加 `!canRead` 早返回 `EmptyState variant="locked"`，403 分支说"你已不是成员或缺读权限，刷新不会改变结论"（复用 `CaseList.tsx:1050` 句式）；数据集无 `canUpdate` 时单元格/列头/加行加列只读，保存按位隐藏。

**验收**：只读账号数据集能看不能改、无"保存"；接口管理说"缺权限"而非"加载失败"。

**涉及文件**：`web/src/pages/api.tsx`、`pages/datasets.tsx`

---

### D-5 平台治理按权限收敛

**现状**：`layout/navMenu.tsx:171` 的 `platform` 不在 `PLATFORM_ONLY`（名单在 `:292`）；`pages/platformGovernance.tsx:17-23` 无权限门，非管理员看到 11 格、10 格写"仅系统管理员可管理"。

**改法**：`platform` 加进 `PLATFORM_ONLY`；或按 `is_system_admin` 过滤 `PLATFORM_ENTRIES`，全不可读时整页一句"平台治理仅对系统管理员开放"。

**验收**：MEMBER 侧栏看不到"平台治理"，直访 `/platform` 给人话；系统管理员行为不变。

**涉及文件**：`web/src/layout/navMenu.tsx`、`pages/platformGovernance.tsx`

---

### D-6 7 个可直达路由补整页权限门

**现状**：`web/src/pages` 下 93 个页面文件中，63 个引用了 `auth/perms` / `PermGate` / `is_system_admin`，30 个没有。其中**可直达的路由**有：`apiCases`（`/api-cases`）、`apiReports`（`/api/reports`）、`adbReports`（`/adb/reports`）、`userGroups`（`/user-groups`）、`versionView`（`/version-view`）、`platformGovernance`（`/platform`）、`notifyInbox`。安全性靠后端 403，但界面会把"没权限"演成"加载失败 / 空列表"（与 D-4 同一病因）。

**改法**：这 7 页统一加整页门：缺读位时早返回 `EmptyState variant="locked"`，句式复用 `apiHome.tsx:72-79`；403 分支单独说"缺 xxx 权限，刷新不会改变结论"。

**验收**：用无权限账号直访这 7 条路由，页面说"缺权限"，不出现"加载失败"或空列表；有权限账号行为不变。

**涉及文件**：`web/src/pages/{apiCases,apiReports,adbReports,userGroups,versionView,platformGovernance,notifyInbox}.tsx`

---

## 3. 文案与列（C）

### C-1 页头说明去工程话（9 处）

**现状**：`taskCenter.tsx:618-619`（run_record/Celery）、`projects.tsx:330`（keyset）、`workbenchCreation.tsx:81`（"只有这两张表有创建者列"）、`projectHome.tsx:189`（权限位代码）、`functionalCases.tsx:1676`（"评审与标签已接线"）、`apiHome.tsx:238`、`performanceHome.tsx:191`、`apiCases.tsx:14`、`api.tsx:2220`。

**改法**：统一成"用户视角一句话 + 能做什么"，工程口径移到 Tooltip 或删除。例：任务中心→"看谁在排队、谁在跑，可以停止和重跑。"

**验收**：`PageHead desc` 里不再出现 `run_record|Celery|keyset|_id|权限位:|:read|:update`；加一条 vitest 文本扫描门。

---

### C-2 英文枚举补中文词表

**现状**：`api/DebugPanel.tsx:181` 直出 `a.type`；`ui/CaseDebugPanel.tsx:183-191` 直出命令 type 与 `pass/fail/error/skip`；`pages/adbDiscover.tsx:297-306` 直出授权态；`pages/adbDevices.tsx:856-869` 直出能力位；`pages/uiReports.tsx:118-119,173`。

**改法**：查表渲染，查不到原样出。补 `AUTH_TYPES`、`failure_kind` 中文映射，命令 type 复用 `ui/commands.LABELS`、`adb/commands.LABELS`。

**验收**：浏览器打开失败详情，页面不出现 `json_path_equals`、`assert_text`、`unauthorized`、`assert_failed` 裸码（原词留 Tooltip）。

---

### C-3 性能用例列数 ≤8；列设置补"环境"

**现状**：`performanceCases.tsx:324-394` 首屏 9 列（含勾选与操作）；`uiCases.tsx:75-91` 的 `UI_CASE_COL_CHOICES` 没有 `env`，但表格渲染了"环境"（`:866-869`），列设置里既看不到也关不掉。

**改法**：性能用例"创建人""持续时间"进 `defaultHidden`；UI 用例补 `{ key:"env", label:"环境" }`；回收站叠列（UI 10 列 / ADB 9 列）同样收到 8 列内。

**验收**：真浏览器 1024/1280 两档 `scrollWidth <= clientWidth` 且首屏 ≤8 列；列设置项数 = 可隐藏列数。

**涉及文件**：`web/src/pages/performanceCases.tsx`、`pages/uiCases.tsx`、`pages/adbCases.tsx`

---

### C-4 环境表单三条校验

**现状**：`api/EnvPanel.tsx:31` 的 `toPairs` 只过滤空键；`base_url`/变量/请求头（`:864-871`）无校验。空键有值的行被静默丢弃、同名键后者覆盖、`base_url` 漏协议也能存。

**改法**：保存前三条行内校验：变量名为空、变量名重复、`base_url` 需 `http(s)://` 开头。

**验收**：三种错误各自就地标红且不发请求。

---

### C-5 工作台空数据瘦身与口径统一

**现状**：趋势区在"0–1 天有数据"时占首屏最大一块画"暂无数据"；`workbench.tsx:359-364` 叫"失败 TOP1 场景"，`projectHome.tsx:208` 同一份数据叫"失败 TOP1"。

**改法**：有效天数为 0 时折叠成一行"这 7 天没有可判定的执行，跑一次就能出趋势"+链接；卡片改名"失败 TOP1"，副行带对象类型。

**验收**：空数据时 1024×639 首屏能看到"我的待办"；两页标题一致。

---

## 4. 报告闭环（L）

### L-1 报告与删除清单里的用例名可点回用例

**现状**：`uiReports.tsx:283-285` 抽屉只有 `subject_name`；`reports.tsx:378,412` 行只跳报告；`adbDevices.tsx:1651-1653` 删除拦截的点名是纯 `<li>`；`uiSuites.tsx:253-278` 执行完只弹"到 UI 报告页看"。

**改法**：按 `subject_type` 映射前缀跳 `/ui/cases/<id>`、`/adb/cases/<id>`、`/scene/<id>`（无读权限保持纯文本）；设备删除清单同样链接；套件回执给"去看这批结果"（带 `since`）。

**验收**：报告点用例名直达详情；套件回执能落到只含这批结果的列表。

---

### L-2 统计卡可下钻

**现状**：`track.tsx:151-155,206-214,362-370`、`performanceHome.tsx:91-111`、`apiHome.tsx:112-170`、`workbench.tsx:331-365` 的数字是纯文本（`ui/StatBlock.tsx` 无链接能力）。

**改法**：`StatBlock` 加可选 `to`；先接四处：track"未结"→`/defects?status=unresolved`、跟踪失败用例名→详情、接口首页三格→对应列表、工作台资产数→对应列表。

**验收**：点数字落到**已按该口径筛好**的列表，并有可见筛选说明。

---

### L-3 调试结果给"查看这次运行"

**现状**：`api/DebugPanel.tsx:64-90` 拿到 `run_id` 不用；`ui/CaseDebugPanel.tsx:148` 已有"查看报告"。

**改法**：面板标题区加"查看运行记录"→`#/runs?run=<id>`，`run_id` 为空不画。

**验收**：调试一次后点链接，运行记录页定位并高亮。

---

### L-4 跨页落地不丢上下文

**现状**：`api/ApiCaseView.tsx:174-179` 只带 `def`+`tab` 丢掉用例 id；`performanceReport.tsx:178-179` 返回写死。

**改法**：用例视图跳 `/api?def=<id>&tab=case&case=<id>`，`api.tsx` 深链 effect（`:514-534`）透传定位；性能报告返回按来源，无来源回性能用例列表并在页头说明该报告不在报告中心。

**验收**：点"打开"落地即定位；返回回到原列表且筛选保留。

---

## 4.5 信息架构（I）

### I-1 测试计划与报告回归"测试跟踪"

**现状**：`navMenu.tsx:120-133` 把 `plans`（测试计划）与 `reports`（报告中心）放在"任务中心"组；MeterSphere 的"测试跟踪"是 首页/功能用例/用例评审/测试计划/缺陷管理/报告，主线在同一模块内。

**改法**：`plans` 移入 `g-tracking`（用例评审之后、缺陷管理之前）；`reports` 改名"全部报告"，留在"执行中心"；`g-task` 组改名"执行中心"，只放运行记录、定时任务、分析。

**验收**：从功能用例→评审→计划→报告不跨一级模块；旧深链与页签标题不变（MENU 是唯一真相，面包屑自动跟随）；vitest 加一条"plans 属于 g-tracking"断言。

**涉及文件**：`web/src/layout/navMenu.tsx`

---

### I-2 域首页给"最近一次执行 → 报告"

**现状**：`apiHome`、`performanceHome`、`track`、UI 首页都没有"最近一次执行"的落点，只能进列表再找。

**改法**：域首页顶部一条横幅，数据 = 该域最近一条终态 run + 其 report；无执行时不画卡片、写一句"还没有执行"。链接直达报告详情。

**验收**：跑一次后首屏出现横幅并可点进报告；零执行时不出现空壳卡。

**涉及文件**：`web/src/pages/{apiHome,performanceHome,track,uiCases...}.tsx`、`api/api.ts`

---

### I-3 系统设置二级页签分组平铺

**现状**：11 项 `hidden` 叶子（`navMenu.tsx:174-190`：资源池、服务集成、模型、插件、MCP、Skills、通知、系统参数、审计、版本视图、系统仪表盘）全收进 `/platform`；普通成员整页不可用（D-5）。

**改法**：系统设置点开后的二级页签分"平台级 / 空间级"两组平铺（对齐 MeterSphere 的系统/工作空间两组），`/platform` 保留为索引页；不可读项按权限过滤而不是显示 locked。

**验收**：系统管理员一次点达任一配置页；MEMBER 只看到可读项；直访 `/platform` 给人话。

**涉及文件**：`web/src/layout/navMenu.tsx`、`pages/platformGovernance.tsx`

---

## 4.6 对标补充（F）

来源：逐页看了 MeterSphere 的功能用例（列表/新建/详情）、用例评审（列表/详情/评审弹窗）、测试计划（列表/详情）、报告（列表/抽屉详情）、缺陷（列表/详情）、接口定义（列表/详情）、接口自动化（列表/编辑器）、UI 元素库、UI 自动化、性能测试（列表/编辑器）、用户组与权限（列表/权限树）。只收录**能在前端或单端点完成**的差异；需要新表的单独标注。**本表是索引**：前 8 条在 §4.6.1 有完整规格（本仓位置 / 对标实测 / 页面与流程 / 文案 / 验收），其余未细化，不进开发队列。

| ID | MeterSphere 做法 | 本仓现状 | 改法 | 成本 | 优先级 |
|---|---|---|---|---|---|
| F-1 | 新建用例底部「保存 / 保存并继续添加 / 保存并添加到公共用例库」 | 弹窗只有保存与取消（`functionalCases.tsx`） | 弹窗加第二主按钮"保存并继续添加"，保存后清空名称与步骤、保留模块/责任人/等级 | 低 | P1 |
| F-2 | 新建页与详情「更多」都有"添加到公共用例库" | 只能在公共库页反向添加 | 两处加入口，复用现有授权接口 | 低 | P1 |
| F-3 | 用例详情 6 页签含「评论」 | 无评论（`functionalCaseDetail.tsx` 无 comment 引用） | 新表 `case_comment`，复用缺陷评论组件 | 中 | P2 |
| F-4 | 用例详情「关联测试用例」页签 | 后端 `FunctionalCaseAutomationLink` 有，详情无入口 | 详情加只读页签（接口/场景/UI/ADB 四类） | 低 | P1 |
| F-5 | 计划详情子页签「我的用例」 | 无 | 前端按 `executor_id/owner_id = me` 筛选 | 低 | P2 |
| F-6 | 评审「开始评审」弹窗：用例上下文 + 附件/依赖/关联缺陷 + 通过/不通过/评论/上一条/下一条 | 结论在列表行上直接提交（`caseReviewDetail.tsx:51`） | 新增评审弹窗，结论提交复用现有接口；上下条只改当前索引 | 中 | **P0** |
| F-7 | 报告列表统一列：报告类型 / 触发方式 / 状态 / 结束时间 / 运行耗时 / 通过率（计划报告与接口/UI 报告页同列） | 计划报告列表缺触发方式/状态/耗时/通过率；域内报告页缺报告类型/结束时间 | 四域共用一份报告列表列模板，耗时与结束时间从 run 聚合 | 低 | P1 |
| F-8 | 报告抽屉内「缺陷列表」页签 | 无 | S-1 落地后接 | 中 | P2 |
| F-9 | 缺陷行操作含复制，列表有「用例数」列 | `defects.tsx` 无复制、无用例数列 | 复制走 create；用例数读 `defect_case_link` 计数 | 低 | P1 |
| F-10 | 接口/场景/UI 三处行操作都有「查看引用」 | 后端 `plan_case_refs` 能算但 `http=None`（`testplan/services.py:1703-1710`） | 开 `POST /plan-case-refs` + 五类资产 RowActions 加项（即 S-9） | 低 | **P0** |
| F-11 | 场景/UI 批量菜单「添加到测试计划」 | 只能从计划侧关联 | 复用计划批量关联接口 | 低 | P1 |
| F-12 | 场景批量菜单「批量创建性能测试」 | 性能用例单独新建再选场景 | 用场景生成 `perf_case` 草稿 | 低 | P2 |
| F-13 | 接口列表「用例数 / 用例执行结果 / 用例通过率」 | 只有"最近结果"（D-1 在修 pending 态） | 补用例数与通过率两列，随 D-1 一次做 | 低 | P1 |
| F-14 | 四个资产域共用一套列表列模板 | 每页自定列与 defaultHidden | 抽列模板（名称/状态/版本/责任人/环境/最近结果/通过率/更新时间/操作），各域只加专属列 | 中 | P1 |
| F-15 | UI 自动化有「场景 / 指令」两个视图（指令=可复用原子操作） | 只有用例 + 套件 + 元素库 | 评估是否引入"指令"层 | 高 | P3 |
| F-16 | 性能编辑器顶部「保存并执行」，列表有「报告数」列；可"引用接口自动化场景" | 需核对性能页按钮与列 | 列表加报告数；编辑器加保存并执行；场景引用复用现有场景执行器 | 低 | P2 |
| F-17 | 用户组按「系统/空间/项目」分类，权限按菜单树勾选 | 需核对用户组页的权限授予形态 | 若只有代码位，补可视化权限树勾选 | 中 | P3 |
| F-18 | 项目环境支持导入/导出 | 环境面板有 6 类协议表单，导入导出待核 | 复用环境 JSON 结构做导入导出 | 低 | P2 |
| F-19 | 项目级「自定义代码片段」库（名称/描述/标签/脚本语言） | 场景里有自定义脚本步骤，无项目级片段库 | 新表 `code_snippet` + 场景步骤"引用片段" | 中 | P2 |
| F-20 | 应用管理：报告保留期（清理）、分享链接有效期、自定义用例 ID、重新提审 | 本仓有项目应用开关（`shared/projectApps`），这四项待核 | 报告保留期需定时清理任务；分享有效期看 `share_link` 是否已带 | 中 | P2 |
| F-21 | 消息设置按域分 5 组（测试跟踪/接口/UI/性能/Jenkins），每组带通知数 | 通知渠道有，按域分组与计数待核 | 通知设置页按域分组，计数复用 run 统计 | 低 | P2 |
| F-22 | 报表卡片化（原设想：每张图独立筛选 + 图表类型切换 + 保存 + 导出） | **对标无效（两次实测）**：`#/report/project-statistics` 只有 2 张卡，`/report/display/info` **两次都返回 404**（刷新并等 10 秒仍只有占位图）；"报表类型"下拉**只有 1 项**"测试跟踪"、无法切换；页面**没有**新增/编辑/配置/保存/导出/分享任何按钮 | 撤回"卡片化"设想；本仓只做"固定报表加导出" | 高 | 不抄 |
| F-23 | 文件管理：我的文件/所有文件树 + 批量下载/移动 | `/files` 形态待核 | 若缺批量下载则补 | 低 | P2 |
| F-24 | 用户管理支持批量加入项目 / 用户组 / 工作空间 | 用户管理页批量动作待核 | 缺则补三项批量入口 | 低 | P2 |
| F-25 | 授权管理页（序列号/客户/授权时间/版本/授权数量/状态 + 授权验证） | 无 | 仅商业化发行时需要，先不建 | 中 | P3/待裁 |
| F-26 | 系统参数分 6 组（基本/邮件/LDAP/模块/显示/认证） | 系统参数页有，分组粒度待核 | 按组补 tab，不合并成一张大表 | 低 | P2 |
| F-27 | 配额含 vum / 并发 / 压测时长 / 可用资源池 | 工作空间配额有，这四项待核 | 缺则补列与校验 | 低 | P3 |
| F-28 | 服务集成：工作空间级选择 Tapd / AzureDevops，填 Basic Auth，测试连接后关联项目 | 有服务集成页，形态待核 | 与 S-3 一并裁：先做 CI token，第三方缺陷同步后置 | 中 | P3/待裁 |
| F-29 | 接口定义页第三个视图"文档"（按定义生成可读接口文档） | 无文档输出，只有导入与调试 | 复用接口 schema 渲染只读文档页；先只读、不做导出 | 中 | P2 |

**不要抄的三处（本仓更强）**

- 场景编辑器：本仓 24 种步骤，MeterSphere 10 种。
- 缺陷详情：本仓是独立页（附件、自定义字段、变更时间线），MeterSphere 是弹窗四字段 + 两个页签。
- 用例变更历史：本仓字段级 from/to（`functional/services.py:696-754`），MeterSphere 只给"查看详情"弹窗。

**落地顺序**：F-10（查看引用，一个端点五处入口）→ F-6（评审台）→ F-1/F-2/F-4/F-9/F-11/F-13（低成本的录入与流转）→ F-7/F-14（报告与列表口径统一）→ F-3/F-8/F-12/F-16/F-18/F-19/F-21/F-24/F-26（项目级配置与复用）→ F-20/F-23/F-27 → F-15/F-17/F-22/F-25 评估。

### 4.6.1 详细规格（前 8 条，可直接开发）

以下每条都写清五件事：**本仓位置 / 对标实测行为 / 页面与流程 / 文案 / 验收**。没写进本节的 F 项只有索引，不进开发队列。

#### F-10 查看引用（P0）

- **本仓位置**：`plan_case_refs` 只有服务层（`testplan/services.py:1703-1719`，`http=None`）；五类资产的行菜单都没有这一项（`ui/RowActions.tsx`）。
- **对标实测**：接口定义行 ⋯ →"查看引用"，弹出无标题对话框，单页签"接口场景"，列 = ID / 场景名称 / 所属工作空间 / 所属项目 / 版本 / 操作，底部分页，空态"暂无数据"。
- **端点**：`GET /references?object_type=&object_id=` → `{groups:[{kind,total,readable,items:[{id,name,status,project_name,last_run}]}]}`；不可读的组只回 `total`。
- **页面**：新建 `ui/ReferencesDrawer.tsx`（宽 720，标题"查看引用"）；`RowActions` 在每个资产菜单的"打开"之后加"查看引用"。
- **展示**：页签 = 计划 / 场景 / 自动化用例 / 评审 / 缺陷（为空的页签不显示）；列 = 名称 / 状态 / 所属项目 / 最近执行 / 操作（"打开"新页签）。
- **流程**：行 ⋯ → 查看引用 → 抽屉停在第一个有内容的页签 → 点"打开"跳详情 → 关闭回列表，筛选与页码不变。
- **文案**：空态"没有被任何对象引用"；无读权限的组"有 2 个对象引用它，你没有读权限"；删除确认弹窗顶部加一行"它被 2 个计划引用"。
- **验收**：五类资产各造一条被引用数据，均在对应页签可见；无引用显示空态句；无权限组不显示名称只显示数量；vitest 覆盖抽屉三态。

#### F-6 评审工作台（P0）

- **本仓位置**：结论在列表行上提交（`caseReviewDetail.tsx:51` 不通过必填意见），评审人看不到步骤与附件；无"上一条/下一条"。
- **对标实测**：评审详情 →"开始评审"弹窗：基本信息（模块/项目/评审人/等级/状态/已配置环境）+ 步骤表（编号 / 用例步骤 / 预期结果）+ 页签（关联缺陷 / 依赖关系 / 附件 / 评论）+ 备注 + 底部 通过 / 不通过 / 评论 / 上一条 / 下一条。
- **页面**：新建 `pages/caseReview/ReviewWorkbench.tsx`；入口 = 评审详情行"开始评审"（主操作）与页头"逐条评审"。
- **布局**：左 60% 用例上下文（步骤表只读、附件可下载、关联缺陷、依赖关系）；右 40% 结论面板（通过/不通过 radio + 意见 textarea + "提交并下一条"）；顶栏"第 3 / 12 条"与上一条/下一条；`Esc` 关闭、`Ctrl+Enter` 提交。
- **端点**：结论提交复用现有接口；新增 `GET /case-reviews/{id}/cases/{case_id}/context` 返回 steps / attachments / defects / deps。
- **流程**：进评审 → 开始评审 → 停在第 1 条待评审 → 选结论（不通过必须填意见）→ 提交自动跳下一条 → 最后一条提交后 toast"12 条已全部评审"并回列表。
- **验收**：12 条连续评审不离开弹窗；不通过未填意见不发请求；无权限账号看不到"开始评审"；提交后列表结论与通过率即时更新。

#### F-1 保存并继续添加（P1）

- **本仓位置**：`functionalCases.tsx` 新建弹窗只有保存/取消。
- **改法**：底部加第二主按钮"保存并继续添加"；成功后保留 所属模块 / 责任人 / 等级 / 状态 / 标签，清空 名称 / 前置条件 / 步骤 / 备注 / 附件；焦点回名称；toast"已保存，继续录第 N 条"。
- **流程**：填第一条 → 保存并继续 → 表单复位但模块不变 → 接着录。
- **验收**：连续录 3 条，3 条落库且模块一致；取消不发请求。

#### F-2 添加到公共用例库（P1）

- **本仓位置**：只能在公共库页反向添加。
- **改法**：新建页第三按钮"保存并添加到公共用例库"；详情"更多"加同名项；点击弹窗选目标库与授权范围（复用公共库授权接口）；已在库时按钮变"已在公共库"并禁用。
- **流程**：保存 → 选库 → 确认 → 公共库出现该用例快照，原用例保留。
- **验收**：公共库能搜到；重复加入提示"已在该库"；无 `publiccase:create` 权限不渲染按钮。

#### F-4 关联测试用例页签（P1）

- **本仓位置**：后端 `FunctionalCaseAutomationLink` 有，详情页无入口。
- **改法**：详情加页签"关联测试用例"：表格 类型 / 名称 / 状态 / 最近执行 / 操作（打开）；顶部"关联"按钮（接口用例 / 场景 / UI / ADB 多选）；端点 `GET/POST /functional-cases/{id}/automation-links`。
- **流程**：详情 → 关联测试用例 → 关联 → 选 2 条 → 表格出现 2 行 → 点"打开"跳对应资产。
- **验收**：手工用例详情能看到关联资产的最近执行结果；解除关联有确认；空态"还没有关联自动化用例"。

#### F-9 缺陷复制 + 用例数列（P1）

- **本仓位置**：`defects.tsx` 行操作无复制、列表无"用例数"列。
- **对标实测**：列表 13 列 = 缺陷 ID / 缺陷标题 / 缺陷平台 / 创建人 / 缺陷来源 / 缺陷描述 / **用例数** / 创建时间 / 更新时间 / 严重程度 / 处理人 / 状态 / 操作；复制弹窗 = 缺陷标题（原标题 + `_copy`）/ 严重程度（沿用）/ 处理人（默认空）/ 状态（重置为"新建"）/ 缺陷描述（保留 HTML 与复现步骤）/ 页签"评论" / 关联用例表，底部取消 / 确定。
- **改法**：行 ⋯ 加"复制"→ 打开新建弹窗预填 标题+"（副本）"、描述、严重程度、标签、关联用例；状态重置为初始态；**不复制**评论、附件、流转记录。列表加"用例数"列（宽 80，读 `defect_case_link` 计数，0 显示 0）。"缺陷平台"列不抄（那是第三方平台标识）。
- **验收**：复制后原缺陷不变、新缺陷无评论；用例数列与关联页签条数一致。

#### F-11 批量添加到测试计划（P1）

- **本仓位置**：场景/UI/ADB/接口用例只能在计划侧关联。
- **对标实测**：场景列表勾选 → 批量处理 →"添加到测试计划"→ 弹窗：顶部"运行环境"；计划表 名称 / 责任人 / 状态 / 所属项目 / 计划开始 / 计划结束 / 实际开始 / 实际结束；分页；取消 / 确定。
- **改法**：四处列表的批量菜单加该项；弹窗 `ui/PlanPickerModal.tsx`（环境下拉 + 计划表 + 多选）；`POST /plans/{id}/cases/batch_add {items,env_id}` 返回 `{added,skipped:[{case_id,reason}]}`；归档计划置灰并写原因。
- **验收**：勾 5 条加入 1 个计划，计划详情出现 5 条且环境正确；重复添加提示"2 条已在计划中"；归档计划不可选。

#### F-13 接口列表用例数与通过率（P1）

- **本仓位置**：只有"最近结果"列（D-1 在修 pending 态）。
- **对标实测**：接口定义列表 15 列，其中 **用例数 / 用例执行结果 / 用例通过率** 三列相邻，位于"更新时间"与"接口状态"之间。
- **改法**：加 用例数（count）与 通过率 两列；通过率 = 该接口下每条用例各自最近一次终态 run 的 pass / total；total=0 显示 `—`（不画 0%）。
- **验收**：3 条用例 2 通过 1 失败显示 67%；无用例显示 `—`；窄档默认收起，保持首屏 ≤8 列。

**其余 18 条**（F-3/5/8/12/15/16/17/18/19/20/21/22/23/24/25/26/27/28）只有索引（F-7 与 F-14 见 §4.6.3）。开工前必须补齐本节同样的五项（本仓 file:line / 对标实测 / 页面位置 / 流程 / 验收），缺一项不许写代码。

### 4.6.2 对标原件（实测布局，照形态不照数据）

**创建用例页（整页，不是弹窗）**

- 11 个字段，**5 个必填**：用例名称（≤255）/ 所属模块（树选择，默认"未规划用例"）/ 责任人 / 用例等级（P0-P3）/ 用例状态（未开始/进行中/已完成）；非必填：前置条件 / 步骤描述 / 备注 / 附件（≤50MB）/ 关联需求 / 标签（回车添加）。
- 步骤描述是表格：**序号 | 用例步骤 | 预期结果 | 操作（插入 / 复制 / 删除）**，单元格内是 textarea，不弹二级窗口。
- 底部三个按钮：保存 / 保存并继续添加 / 保存并添加到公共用例库；**必填不全时三个一起禁用**。
- 本仓取用边界：F-1 只在现有弹窗里加按钮，不把弹窗改成整页（形态变更单独立项）。

**关联测试用例页签（用例详情）**

- 工具条："关联测试"按钮 + 搜索（按 ID 或名称）。
- 列：复选框 / ID / 用例名称 / 项目 / 类型 / 操作；空态"暂无数据"。
- 关联后靠"类型"区分接口用例 / 场景 / UI / ADB，与本仓 `FunctionalCaseAutomationLink.case_type` 同构，不需要新表。

**开始评审弹窗**

- 顶部只读信息：所属模块 / 所属项目 / 评审人 / 用例等级 / 用例状态 / 环境信息（已配置环境名 + 域名）。
- 中部：步骤描述表（编号 / 用例步骤 / 预期结果 / 操作）。
- 下方 4 个页签：关联缺陷 / 依赖关系（带数字角标）/ 附件 / 评论。
- 备注面板；底部按钮顺序：**通过 / 不通过 / 评论 / 下一条 / 上一条**，右上角关闭。
- 本仓照抄点：只读信息块、步骤表、四个页签、依赖关系角标、按钮顺序；注意"评论"是底部按钮，不是页签里的输入框。

**缺陷列表与复制弹窗**

- 列表 13 列，其中"用例数"在缺陷描述之后；"缺陷平台"是第三方平台标识（我们不抄）。
- 复制弹窗字段：缺陷标题（原标题 + `_copy`）/ 严重程度（沿用）/ 处理人（默认空）/ 状态（重置为"新建"）/ 缺陷描述（保留 HTML 与复现步骤）/ 页签"评论" / 关联用例表；底部取消 / 确定。
- 本仓差异：后缀用"（副本）"；评论是否随副本复制，MS 这一次没验出（原缺陷无评论），本仓按**不复制**处理并在验收里钉住。

**接口定义页：三个视图 + 15 列**

- 顶部三个视图切换按钮：**API / CASE / 文档**（同一批接口，分别看定义、用例、生成的文档）。
- 列表 15 列：ID / 接口名称 / 请求类型 / 责任人 / 路径 / 标签 / 版本 / 更新时间 / **用例数 / 用例执行结果 / 用例通过率** / 接口状态 / 创建时间 / 描述 / 操作。
- 页面顶部还有"接口列表 / 快捷调试"两个工作页签；创建接口对话框底部除"取消 / 确定"外还有"编辑详情"（创建后直接进详情，不必回列表再点）。
- **编辑器形态（改由前端源码还原，UI 未能打开）**：列表页签内用 `ms-tab-button` 切 **API / CASE / DOC** 三个面板（`api-test/frontend/src/business/definition/ApiDefinition.vue:102-127`）；"新增/编辑"页签渲染 `ms-edit-complete-container`（`:181-198`）；编辑器按协议分成 HTTP / TCP / DUBBO / SQL 四套（`components/ApiConfig.vue:2-55`）；`Ctrl+S` 保存（`ApiConfig.vue:169-185`）；"快捷调试"走 `ms-debug-*` 分支，并可 `saveAs → editApi` 把调试结果存成接口（`:200-227`）。
- 未验证部分：断言/前置后置脚本/Mock 面板的具体字段没读到，F-3/F-5 依赖这些的规格暂不细化。
- 本仓取用边界：**"文档"视图是真缺口**（见 F-29）；"快捷调试"本仓已有；"编辑详情"按钮值得抄（省一次回列表）。

**UI 自动化编辑器**

- 顶部可多开标签：`自动化列表` / 场景名 / `创建场景` / `创建指令` / `关闭所有标签`（本仓 shell tabs 已有同等能力）。
- 左栏：批量步骤操作组（批量处理 / 启用 / 禁用 / 展开 / 折叠 / 删除 / 编辑步骤 / 创建自定义指令）+ 步骤列表（1 打开首页-未登录、2 断言1-…）。
- 中间：`步骤总数 5 / 场景变量 0` 统计条；按钮 **性能模式 / 运行环境（chrome）/ 后端调试 / 保存**；下方是选中步骤的详情（名称 / 步骤类型 / URL / 追加页面 / 高级设置：前置操作、后置操作、错误处理、其他设置）。
- 右栏：`基础信息` 与 `场景步骤` 两个标签；基础信息字段 = 名称 / 模块 / 状态 / 责任人 / 用例等级 / 标签 / 描述。
- 差异记录：本仓 UI 用例是"用例 + 套件"两层，没有"指令"库，也没有"性能模式"；但本仓步骤类型比它多（24 vs 10），不抄它的步骤体系。

**测试计划详情（核心闭环的形态，实测）**

- 计划详情只有 **5 个子页签**：功能测试用例 / 接口测试用例 / UI 测试用例 / 性能测试用例 / **报告统计**。报告不是独立页面，是计划的第 5 个页签。
- 功能页签工具条：视图 **列表 / 脑图**；筛选 **我的用例 / 关联测试用例**；搜索（ID / 名称 / 标签）+ 高级搜索；批量 **编辑 / 取消关联**。
- 用例列 16 个，其中 **缺陷**（数量）、执行人、责任人、执行结果、评审结果、用例状态五列是"这条用例现在怎么样了"的全部答案。
- 报告统计页签：右上 **分享 / 保存 / 导出 / 配置**；概览 = 测试时间 / 资源池 / 运行环境 / 测试总数 / 执行完成率 / 通过率（后两项带图表按钮）；**报告总结可直接编辑**；下面按功能/接口/UI/性能四类各一组统计，组内页签 = 测试结果 / 缺陷列表 / 失败 / 阻塞 / 跳过 / 误报 / 未执行 / 所有用例；右侧有 **目录** 按钮。
- **对 R-1 的影响**：报告不应是事后另开的页面，而是计划详情内的一个页签；"报告总结"要可编辑并随报告保存；分享/导出/配置与该页签同层。R-1 的迁移与端点设计按这个形态调整。

**计划执行弹窗（"运行时配置"，源码还原）**

- 容器宽 550，标题"运行时配置"（`test-track/frontend/src/business/plan/common/PlanRunModeWithEnv.vue:2-8`）。
- **执行方式**：串行 / 并行（`runConfig.mode`，:47-58）。
- **运行于资源池** checkbox + 资源池下拉（`runWithinResourcePool` / `resourcePoolId`，:63-117）；并行时只列 API 类型资源池。
- **失败重试**：`retryEnable` + `retryNum`；且**仅串行**多一个"失败即终止"`onSampleError`（:119-152）。
- **环境映射 `envMap`**：不是单个环境字段，而是按项目逐个选环境。
- 提交参数含 `mode / reportType / onSampleError / runWithinResourcePool / resourcePoolId / envMap`（`TestPlanList.vue:1159-1228`），接口是 `/test/plan/run`（另有 run/save、run/batch）；**"保存运行配置"单独走** `/test/plan/edit/run/config`，下次打开弹窗带出上次配置。
- 本仓取用：R-1 的执行入口按这个表单做；我们的"环境"是单值，先做单环境 + 失败重试 + 串行/并行，`envMap` 后置。

**报告配置与总结（源码还原）**

- 报告配置是**模块开关树**：`getDefaultConfig()` 给出 overview / summary / functional / api / load / ui 六段及各段子组件开关，数据库已存配置则 merge 覆盖（`TestPlanReportContent.vue:273-393`）——配置的是"显示哪些区块"，不是换排版模板。
- **报告总结**存 `test_plan_report_content.summary`，是否显示由 `config.summary.enable` 决定；可编辑、随报告保存（后端 `TestPlanReportService.java:775-838`）。
- 报告列表的查询条件里也带 `components`（`TestPlanReportList.vue:170-219`）。
- 对 R-1 的意义：`plan_report` 至少要有 `components`(JSON) 与 `summary`(Text) 两列；`run_info` 存运行配置快照。

### 4.6.3 第二批详细规格（不动库）

#### F-7 报告列表统一列（P1）

- **本仓位置**：计划报告列表 `pages/planDetail/reportsTab.tsx`；四个域内报告页 `uiReports / apiReports / adbReports / performanceReports`。
- **对标实测**：列 = 名称 / **报告类型** / 创建人 / 创建时间 / **结束时间** / **触发方式** / 状态 / 操作；接口报告页多一个"场景 / 用例"类型页签，UI 报告没有；支持批量删除；页脚"共 N 条"。
- **改法**：新建 `web/src/ui/reportColumns.tsx` 导出 `reportColumns(kind)`，五处复用；"耗时" = `end_time - start_time`，缺一端画 `—`；"触发方式"由 `trigger` 枚举中文化（手动/定时/批量/CI）；"报告类型" = 主类型 + 条数（如"场景 3"）。
- **验收**：五处列表列序一致；缺开始/结束时间显示 `—` 不画 `0s`；首屏 ≤8 列；`data-testid` 沿用现有锚点。

#### F-14 资产列表列模板（P1）

- **本仓位置**：`pages/api.tsx`、`pages/sceneList.tsx`、`pages/uiCases.tsx`、`pages/adbCases.tsx`、`pages/performanceCases.tsx` 各自定列。
- **对标实测**：四个域的列高度相似：ID / 名称 / 等级 / 状态 / 标签 / 版本 / 责任人 / 运行环境 / 步骤数 / 执行结果 / 通过率 / 更新时间 / 定时任务 / 操作。
- **改法**：新建 `web/src/ui/assetColumns.tsx`，基础列 = 名称 / 状态 / 版本 / 责任人 / 环境 / 最近结果 / 通过率 / 更新时间 / 操作；各域只加 1-2 个专属列（请求类型、步骤数、设备）；默认隐藏策略统一：通过率与更新时间默认隐藏，保证首屏 ≤8 列。
- **验收**：五个域首屏列数 ≤8、`scrollWidth <= clientWidth`（真浏览器量）；同一含义的列在不同域用同一列名；列设置记忆沿用现有实现。

---

## 5. 数据边（S）

> 共同前提：全部只加可空列或新表，不改存量列。每条都要有迁移，迁移编号顺延（当前最新 0101，本批从 0102 起）。

### S-1 缺陷带执行现场 + 失败处置

**现状**
- `defect` 全模块 grep `run_id|report_id` 零命中；`defect_case_link` 只有 `(case_type, case_id)`（`defect/models.py:183`）。
- 报告页无建缺陷入口（`pages/reportDetail.tsx` 无 `defect` 引用），只有 `shared/failureVocab.ts:60` 一句"提缺陷"文案。
- 单步重跑存在（`rerun_of`），没有"重跑本次全部失败"；失败详情没有"上次成功 vs 这次"对照。

**改法**
1. 迁移：`defect` 加 `source_run_id`(36,NULL)、`source_step_key`(64,NULL)、`source_row_no`(int,NULL)。
2. `POST /defects` 扩参三态（不改/设/清），写入时校验 run 在同项目且可读，越权指针 404。
3. 报告页失败步/断言行加"提缺陷"（`defect:defect:create` 无权限不渲染），预填标题与断言期望/实际。
4. 缺陷详情加"执行现场"卡：按 `source_run_id` 拉 run + 该步 detail/截图；过保留期写"现场已过保留期"，不画假空。
5. 失败详情三栏对照（上次成功/这次/差异：请求体、响应体、断言、耗时），底部三个动作：重跑这一条 / 重跑本次全部失败 / 提缺陷；"标记为已知问题"写 `fake_error` 并留操作人。

**验收**：从失败步提缺陷后详情能看到该步断言差异与截图；保留期后显示"现场已过保留期"；无权限不出现按钮；三个动作不离开当前页。

**涉及文件**：`backend/app/modules/defect/{models,schemas,services,routes}.py`；`web/src/pages/{reportDetail,defectDetail}.tsx`、`api/defect.ts`；迁移。

---

### S-2 计划与计划报告能落到具体那次执行

**现状**：`plan_report_item` 明确"不存任何 run 指针"（`testplan/models.py:358-366`）；计划详情投递回执的 `run_id` 只渲染成不可点 Tag（`planDetail.tsx:357-360`）；计划报告明细点不进执行（`planReportDetail.tsx:366-390`）。

**改法**
1. 迁移：`plan_report_item` 加 `run_id`(36,NULL) + `run_picked_by`(16,NULL)，取值 `explicit|auto|none`。
2. 生成报告接受可选 `run_ids:{link_id:run_id}`（"刚执行完就生成"带过来=`explicit`）；无回执时按 `(plan_id,subject_type,subject_id)` 取最近一条终态 run（`auto`）；取不到或同秒并列留 NULL（`none`）。
3. 计划报告明细：有 `run_id` 的行给"看报告"链接；`none` 显示"生成时没有可指认的执行"。
4. 计划关联行的"最近结果"旁给"看最近一次"，仅在能唯一确定时出现。

**验收**：刚执行完生成的报告明细能点进对应 run；存量报告不报错、不显示假链接。

**涉及文件**：`backend/app/modules/testplan/{models,services,schemas}.py`；`web/src/pages/{planDetail,planReportDetail}.tsx`；迁移。

---

### S-3 CI/CD 接入

**现状**：只有个人 API Key（`iam/personal_services.py:37`）；`trigger` 里的 `webhook` 是前端 `reserved` 占位（`shared/runVocab.ts:35`），后端零写入；无门禁端点。

**改法**
1. 新表 `ci_token`（project_id/name/token_hash/perms/expires_at/last_used_at/created_by），明文只回一次；权限位 `ci:token:manage`；不继承创建者权限。
2. `POST /ci/plans/{plan_id}/run`：Bearer ci_token，body `{env_id?,version_id?}`，返回 `{run_ids,run_group_id}`，run 的 `trigger=webhook`。
3. `GET /ci/runs/{run_id}?gate=0.95`：未达阈值 412。
4. 平台治理页加"CI 接入"分区（生成/吊销/最近调用/curl 示例）。

**验收**：curl 拿到 run_ids 且报告中心能筛到 `webhook`；80%+gate 0.95 返回 412；吊销后 401。

**涉及文件**：新 `backend/app/modules/ci/`、`execution/routes.py`；`web/src/pages/platformGovernance.tsx`；迁移。

---

### S-4 需求追溯：先引用，后实体（待裁）

**现状**：本仓唯一"需求"是 `functional_case.demand_id` 自由文本（`functional/models.py:86-91`），无展示名、无链接、无追溯报表。**MeterSphere 这套企业版也没有需求实体**，只有 `TestCase.demandId + demandName`，追溯靠 `References` 与外部系统（Jira/需求平台）。

**改法（默认 A）**
- **A 引用式（低成本）**：`demand_id` 旁加 `demand_name`、`demand_url`；四类用例与 `run_record` 加 `references`（文本，外部单号/链接）；`GET /traceability` 以"需求单号"分组，输出 用例数→评审结论→计划覆盖→最近执行→未结缺陷；报表页加"追溯"页签。
- **B 自建实体（待裁）**：新表 `requirement`(project_id/num/title/status/owner_id) + `requirement_case_link`，只在"需求本身要有状态与负责人"时才做。

**验收（A）**：同一需求单号挂 3 条用例，追溯页显示 3 与最近执行结论；单号为空的行不入矩阵（不画空行）。

**涉及文件**：`functional/models.py`、`execution/models.py`、`web/src/pages/{functionalCases,traceability}.tsx`；迁移。

---

### S-5 版本进执行（口径待裁）

**现状**：`version_id` 只在 `api_test/models.py:40,103`、`functional/models.py:83`、`performance/models.py:52`、`scenario/models.py:60`；`plan_record`/`run_record` 没有；UI/ADB 明确不建（`ui_test/models.py:119-120`）。

**改法（裁完再做）**：`run_record.version_id`（出生时按 subject 抄，计划入口按计划版本盖）+ `plan_record.version_id`（空=不锁）+ 报告/分析加版本筛选 + 版本对比页（同一计划两份 `plan_report` 的计数与失败项 diff）。

**验收**：同计划两版本各跑一次，能按版本筛出并同屏 diff；不选版本行为与今天一致。

**涉及文件**：`backend/app/modules/{versioning,execution,testplan,analysis}`；`web/src/pages/{reports,plans}.tsx`；迁移。

---

### S-6 报告中心收敛为六页签

**现状**：六个入口——`/reports`(`app.tsx:214`)、`/api/reports`(`:162`)、`/ui/reports`(`:245`)、`/adb/reports`(`:257`)、`/performance-reports`(`:273`)、`/plan-reports/:id`(`:203`)。

**改法**：`/reports` 按 `subject_type` 分六个页签，共用筛选（时间/结果/trigger/计划/版本）；四个旧路由保留重定向并带原参数；计划报告收成"计划"页签的二级视图。

**验收**：一次能筛出某计划某版本的全四类执行；旧书签落到新页签且筛选生效。

**涉及文件**：`web/src/app.tsx`、`pages/{reports,uiReports,adbReports,performanceReports,apiReports}.tsx`

---

### S-7 通知覆盖非定时触发

**现状**：`notify/hooks.py:60-67` `trigger!="schedule"` 直接返回，手工与计划手动执行失败零通知。

**改法**：钩子改判"有没有订阅者"（`plan_follower` + run 触发人）；计划设置加"执行完通知"开关（默认关）。

**验收**：开关开启后手动执行失败，订阅人收到站内消息；关闭时零通知；定时行为不变。

**涉及文件**：`backend/app/modules/notify/hooks.py`、`testplan/`；`web/src/pages/settings`（计划表单）

---

### S-8 评审扩到四类用例

**现状**：`review/services.py` 只反射 `functional_case`（`:36-40`）；`case_review_case` 只有 `case_id`。

**改法**：加 `case_type`(24, 默认 `functional_case`)，唯一键改 `(review_id,case_type,case_id)`；名字解析走 REGISTRY；"添加用例"改成先选类型。

**验收**：评审挂 2 条 UI 用例，通过率正确聚合；存量评审行为不变。

**涉及文件**：`backend/app/modules/review/`；`web/src/pages/reviews`

---

### S-9 影响分析开 HTTP + 用例详情反查卡

**现状**：`plan_case_refs` 能答"被哪些未归档计划挂着"，但 `http=None`（`testplan/services.py:1703-1710`），前端零调用；用户只有删除被 409 拦住才知道。
**对标**：MeterSphere 在接口定义、接口自动化、UI 自动化的行操作里都有"查看引用"——不是高级功能，是日常动作。**优先级：P0。**

**改法**：开 `POST /plan-case-refs`（perm `testplan:plan:read`，缺位数量照报明细隐瞒）；四类用例详情加"被引用于"卡（计划/场景/自动化关联/评审/缺陷）；删除确认弹窗先列清单。

**验收**：用例详情显示"被 2 个计划挂着"并能点进计划；删除前弹窗列清单，取消不发请求。

**涉及文件**：`backend/app/modules/testplan/services.py`；`web/src/pages/{api,uiCaseDetail,adbCaseDetail,functionalCaseDetail}.tsx`

---

### S-10 报告环境口径（需裁）

**现状**：`run_record.env_id` 是"出生时请求的环境"快照，场景执行实际读场景行当前绑定（`execution/models.py:23-33`，D326 未裁）。

**二选一**：甲——执行路径写"实际环境"进 run，请求环境另存 `requested_env_id`；乙——保留现状，报告卡标签改"请求环境"，不一致时补一句说明。

**验收**：造"请求 A、场景绑 B"的执行，报告说法与实际一致且能看出差异。

**涉及文件**：`execution/models.py`、`scenario/orchestration.py`、`web/src/pages/reportDetail.tsx`

---

## 6. 流程（R）

### R-1 执行报告对象 + 执行详情页

**现状（后端流转）**
- 计划执行在 HTTP 请求里循环调四域服务（`testplan/services.py:3373+`），接口用例同步跑完才返回（`api_test/case_services.py:476-521`），其余投递 Celery；返回 N 个 `run_id`，前端只显示"已投递"。
- 报告是事后手动生成（`reportsTab.tsx:185`），明细刻意不存 run 指针（`testplan/models.py:358-366`）。
- 实时进度只有场景调试抽屉接了 SSE（`scene/DebugDrawer.tsx:59`，`openRunStream` 全仓仅此一处）。
- 对照 MeterSphere：`TestPlan.reportId` + `TestPlanTestCase.reportId` + `TestPlanExecutionQueue.reportId` + `TestPlanReport.is*Executing`——报告在投递前创建、执行中更新。

**改法**（对齐"报告即执行容器"，不自造批次号）

> 前端形态按实测对齐：报告是计划详情的**第 5 个子页签**（功能/接口/UI/性能/报告统计），"报告总结"可编辑，分享/导出/配置与报告同层；用例列表加"缺陷"数量列（即本迁移的 `issues_count`）。
>
> 迁移需再补三处（源码还原的形态要求）：`plan_report.components`(JSON，模块开关树) 与 `plan_report.summary`(Text，可编辑总结)；`run_info` 存运行配置快照 `{mode, resource_pool_id, retry_enable, retry_num, on_sample_error, env_map, report_type}`。计划级"上次运行配置"与报告快照分开存：前者是下次弹窗的默认值，后者是历史事实。

1. 迁移 `backend/migrations/versions/0102_execution_report.py`：

```python
def upgrade() -> None:
    op.add_column("plan_record", sa.Column("current_report_id", sa.String(36), nullable=True))
    op.add_column("plan_record", sa.Column("execution_times", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("plan_report", sa.Column("run_info", sa.JSON(), nullable=True))
    op.add_column("plan_report", sa.Column("components", sa.JSON(), nullable=True))
    op.add_column("plan_report", sa.Column("summary", sa.Text(), nullable=True))
    for col in ("is_api_executing", "is_scene_executing", "is_ui_executing", "is_adb_executing"):
        op.add_column("plan_report", sa.Column(col, sa.Boolean(), nullable=False, server_default="0"))
    op.add_column("plan_case_link", sa.Column("last_report_id", sa.String(36), nullable=True))
    op.add_column("plan_case_link", sa.Column("last_status", sa.String(24), nullable=True))
    op.add_column("plan_case_link", sa.Column("issues_count", sa.Integer(), nullable=False, server_default="0"))
    op.create_table(
        "plan_execution_queue",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("plan_id", sa.String(36), nullable=False),
        sa.Column("report_id", sa.String(36), nullable=False),
        sa.Column("resource_id", sa.String(36), nullable=True),
        sa.Column("run_mode", sa.String(16), nullable=False, server_default="serial"),
        sa.Column("num", sa.Integer(), nullable=False),
        sa.Column("execute_user", sa.String(36), nullable=True),
    )
```

2. 投递前建报告：`plan_execute` 先 `report = create_plan_report(plan, trigger)`，写 `plan.current_report_id`、`execution_times += 1`，再逐条投递；每条 `run_record.report_id` 落这份报告。

3. 执行中翻转标记：投递时把对应 `is_*_executing` 置 True；每条 run 进终态时回写 `plan_case_link.last_status`，并检查同报告是否还有 queued/running，没有则置 False。

4. `issues_count` 先读时聚合（`defect_case_link` 按 `(case_type, case_id)` 计数），不写时维护，避免缺陷增删的写放大。

5. `GET /plan-reports/{id}/progress`：返回 `{total,done,by_status,items[{link_id,subject_type,subject_name,last_status,last_report_id,issues_count}]}`；排队/执行中 2 秒轮询，全终态停止。

6. 前端：`planDetail` 投递成功跳 `/plan-reports/<report_id>?live=1`；报告页顶部进度条 + 三按钮（重跑失败 / 提缺陷 / 导出）；`runs` 加"报告"筛选；计划详情显示"当前报告 / 已执行 N 次"。

页面结构（`live=1` 时进度条随轮询跳动）：

```
通过 8 / 12   失败 3   未执行 1     [重跑失败 3] [提缺陷] [导出]
──────────── 12/12 已执行 ────────────
对象          类型     状态    缺陷   耗时    操作
登录成功      接口用例  通过    0      120ms   看报告
下单主流程    场景      失败    2      3.2s    看报告
```

**验收**：计划 12 条用例投递后自动进报告页，2 秒内看到逐行状态与 0/12→12/12；每行可点进对应 run；计划详情显示执行次数；存量计划/报告字段为 NULL/0，页面逐字不变。

**测试**：`backend/tests/test_execution_report.py`（投递即建报告、run 落 report_id、终态回写 last_status、`is_*_executing` 翻转、存量兼容）；`web/src/pages/planReportProgress.test.tsx`（3/12 渲染、失败行入口、终态停轮询）。

---

### R-2 重跑失败集

**改法**：`POST /run-groups/{group_id}/rerun-failed`：查 `status in (failed,error)` 的 run，按 `(subject_type,subject_id)` 去重，复用 `plan_execute` 的 `_PLAN_RUN_SERVICES` 逐个投递，返回新 group id。

**验收**：12 条里失败 3 条，点"重跑失败"只重投 3 条；原批次保留；新批次页可看进度。

**涉及文件**：`backend/app/modules/execution/services.py`、`testplan/services.py`（复用映射）；`web/src/pages/runGroup.tsx`

---

### R-3 运行记录自刷新 + 报告走 SSE

**现状**：`runs.tsx:191,444` 只有手动刷新；`reportDetail.tsx:373-375` 靠 1.5s 轮询。

**改法**：`runs` 列表存在 `queued/running` 行时 3s 自刷新，页头显示"2 条在跑"；报告页把轮询换成 `openRunStream`（`shared/sse.ts:128`，seq 去重与断线续传已有）。

**验收**：开着运行记录页，另一人执行，3 秒内出现新行并走到终态；报告页进度实时跳动。

**涉及文件**：`web/src/pages/runs.tsx`、`pages/reportDetail.tsx`

---

### R-4 项目模板 + 导入生成冒烟用例

**现状**：新建项目为空；导入向导三步只建 `api_definition`（`api/ImportWizard.tsx:1`，`ApiCase(` 全仓只手建于 `api_test/case_services.py:317`）；场景编辑器一次给 24 种步骤（`scene/stepTypes.ts:14-19`）。

**改法**
1. 新建项目给三个模板（接口冒烟/UI 回归/混合场景），灌 1 环境 + 2 接口 + 2 用例 + 1 场景 + 1 计划，全部标注"示例，可删"。
2. 导入结果页加"为 N 个接口生成冒烟用例"（每接口一条：状态码 + JSON 结构断言），回执写"生成 N 条 / 跳过 M 条（同名已存在）"。
3. 项目首页给"下一步"清单（建环境→导入→生成用例→跑计划→生成报告），完成打勾。

**验收**：新建项目选模板→"跑一遍示例"→3 分钟内看到第一份报告；导入 Swagger 后一键得到 N 条可执行用例。

**涉及文件**：`backend/app/modules/{iam,api_test}`、`web/src/pages/{projects,api/ImportWizard}.tsx`

---

### R-5 工作台四页签：仪表盘 / 待办 / 关注 / 我创建的

**现状**：待办只有两类且限当前项目——待我执行（仅 `functional_case` 指派，`workbench/todo_queries.py:12-14`）、待我评审；指派我的缺陷、我关注的失败、我负责计划的执行结果都不在；"我创建的"只覆盖有创建者列的两类资产。
**对标**：MeterSphere 工作台是四个页签——**我的仪表盘 / 我的待办 / 我的关注 / 我创建的**；待办与关注按 8 类资产给数字（功能用例、测试计划、用例评审、缺陷、接口定义、接口用例、接口自动化、性能测试），点数字进对应列表；"我创建的"是项目树 + 8 类资产 tab 的列表。

**改法**：工作台改为四页签；待办/关注按 8 类资产聚合（先做已有数据源的 5 类：功能用例、评审、缺陷、计划、接口用例），每段沿用 `todo_queries` 的"计数与列表同源"纪律；"我创建的"补项目树 + 8 类 tab，缺创建者列的资产先不列（不造假 0）。

**验收**：换项目不用重找待办；缺陷指派给我后出现在第一屏；点任一数字落到**已按该口径筛好**的列表。

**涉及文件**：`backend/app/modules/workbench/{todo_queries,services}.py`、`web/src/pages/workbench*.tsx`

---

### R-6 执行配置层（模式 / 资源池 / 队列）

**现状**：`plan_execute` 是同步 for 循环 + 逐条投递（`testplan/services.py:3373+`），无串行/并行选择、无资源池约束、无排队序；`resource-pools` 是隐藏配置页（`navMenu.tsx:182`），执行路径不读它。

**对照**：MeterSphere 用 `RunModeConfigDTO` + `TestPlanService.verifyPool(projectId, runConfig)` 在投递前校验资源池，`TestPlanExecutionQueue(run_mode, resource_id, num)` 做排队与取号。

**改法**：计划执行面板加两项（执行模式：串行/并行；资源池：可空）；投递前 `verify_pool`（不存在或无权限 → 400 并说明原因）；按 `resource_id` 取号写入 `plan_execution_queue`；worker 按 `num` 顺序消费，串行时同资源互斥。

**验收**：并行时 12 条同时入队且并发受池上限约束；串行时同资源严格按 num 顺序；资源池不存在时报错而不是静默忽略。

**涉及文件**：`backend/app/modules/testplan/{schemas,services}.py`、`execution/`；`web/src/pages/planDetail/*`；复用 R-1 的迁移。

---

## 7. 待裁与不做

### 7.1 需要业主先裁

- **S-5 版本进执行**：`run_record.version_id` 的取值口径（按用例版本 / 按计划版本 / 两者都有）。
- **S-10 报告环境**：甲（写实际环境）或乙（改标签说明）。
- **发布准入页**：范围（版本+计划）、阈值、阻断条件（severity ≥ major 未关）先定，再谈页面。

### 7.2 明确不做

- 更多指标卡：track 已有八段只读计数，缺的是结论不是数字。
- 全量自定义报表：`report_definition` 已够用，先让它有数据可查。
- 第三套相似列表：新增入口必须先回答"比现有页面少点几次"。

### 7.3 已知 P2（留档）

- 无全局 `ErrorBoundary`（`main.tsx`），渲染抛错即白屏。
- `*` 路由静默弹回工作台（`app.tsx:326`）。
- 帮助菜单只有 Swagger/OpenAPI，没有"怎么用"。
- 项目墙与切换器吃 200 条上限且无提示（`workbench.tsx:747`、`ProjectSwitcher.tsx:21`），切换器不可搜索。
- 侧栏一级"任务中心"与二级同名。
- 性能报告列表客户端最多 2000 条后静默截断（`performanceReports.tsx:156-173`）。
- ADB 设备页无勾选与批量（`adbDevices.tsx:1399-1427`）。
- 空态图标语义不明（工作台与性能用例同一图标）。
- 性能用例页有两个版本筛选器。
- 定时白名单只有 scenario/plan/plan_report/perf_case（`schedule/models.py:19-20`），api/ui/adb 单用例不能单独定时。
- 压测不进计划批量（`plan_execute` 对 `perf_case` 跳过，D340）。
- 报表域算不出的三件事（`analysis/datasets.py` 文件头）：评审通过率、缺陷趋势、耗时分布。

---

## 8. 验收门与回退

### 8.1 每条任务都要过

1. `cd web && npx tsc -b && npx vitest run`；后端改动加 `pytest`。
2. 布局改动：真浏览器 1024/1280 两档量 `.ant-table-content`，横向溢出 0，首屏 ≤8 列，附截图。
3. 冻结项不破：诚实口径句子、`data-testid`、`product.contract.test.ts`（RowActions / bulkMenu / EmptyState）。
4. 中文文件写完查 U+FFFD 必须为 0。
5. 每条 P0 都要有"断网 / 500 / 只读账号"负向验证。
6. 小步提交，一次任务一个 commit，提交前 `git status`。
7. 迁移任务：先写迁移再改 ORM，跑 ORM-vs-迁移形状门；编号顺延，不改历史迁移；新列在 docstring 点名写入方与读取方。
8. 只加可空列/新表：迁移后验存量行，NULL 不崩、不画假值。

### 8.2 风险

| 风险 | 处理 |
|---|---|
| 自动选项目改变登录落点 | 只在 `project` 为空时兜底一次，用户选过的不覆盖 |
| 离开拦截误伤 | dirty 判定做准，未修改不弹 |
| 报告加 run 指针后存量无值 | 显示"生成时没有可指认的执行"，不回填猜测值 |
| 缺陷现场撞保留期 | 如实写"现场已过保留期" |
| CI token 泄露 | 只存 hash、可吊销、可过期、最小权限位 |
| 统一报告中心改入口 | 旧路由保留重定向并带原参数 |
| 版本进执行改语义 | 空值不参与筛选，默认行为不变 |

### 8.3 回退

每批独立提交，按批 `git revert`。页面级（P0/D/C/L）不涉及数据库；数据边与流程（S/R）的迁移各自独立、只加可空列或新表，回退时先停写入再按各自 downgrade 回滚。

---

## 9. 未完成的对标审计（MeterSphere 逐页）

方法：每页记录 入口 / 主操作 / 表格列 / 行操作 / 弹窗字段 / 空态 / 批量 / 导出 / 权限可见性，一页一行，截图存档；结论按"本仓缺 / 本仓弱 / 可对齐"三栏回填到上文任务卡（已有 ID 补证据，没有的新建 ID）。

**已看（有证据）**：左侧导航 8 组 20 项；`TestPlan`、`TestPlanTestCase`、`TestPlanApiCase`、`TestPlanExecutionQueue`、`TestPlanReport`、`TestPlanReportData`、`TestPlanPrincipal`、`Issues`、`TestCase`、`ProjectVersion`、`TestCaseReview*`；`TestPlanService`（runMode/verifyPool）、`TestPlanReportService`（executing/runInfo）。

**已看（2026-12-12 逐页，均有截图）**

- [x] 测试跟踪：功能用例（列表 / 新建 / 详情）、用例评审（列表 / 详情 / 评审弹窗）、测试计划（列表 / 详情）、报告（列表 / 抽屉详情）、缺陷（列表 / 详情）
- [x] 接口测试：接口定义（列表 / 详情）、接口自动化（列表 / 编辑器）
- [x] UI 测试：元素库、UI 自动化（列表 / 标签栏）
- [x] 性能测试：列表、编辑器（场景配置页签）
- [x] 系统设置：用户组与权限（列表 + 权限树）
- [x] 项目设置：项目信息、项目成员、项目环境、文件管理、模板管理、消息设置、版本管理、应用管理、自定义代码片段
- [x] 报表统计：项目报表（测试用例统计 + 测试用例趋势两张卡）
- [x] 系统设置其余：用户、工作空间、测试资源池、系统参数、配额、授权、操作日志、插件
- [x] 接口测试报告、UI 测试报告两个独立页
- [x] 工作台（我的仪表盘 / 待办 / 关注 / 我创建的）与服务集成（Tapd / AzureDevops）
- [x] 权限门代码抽查：93 个页面文件中 63 个引用 `auth/perms`/`PermGate`/`is_system_admin`，30 个没有；7 条可直达路由无整页门（→ D-6）
- [x] 测试计划详情（5 个子页签、16 列、报告统计页签）
- [x] 接口详情编辑器（UI 打不开，改由前端源码 `business/definition/ApiDefinition.vue` 还原三面板与 Ctrl+S）
- [x] 计划执行弹窗与报告配置（源码还原：`PlanRunModeWithEnv.vue`、`TestPlanReportContent.vue`）
- [x] 缺陷导入/导出（代码级）：`GET /defects/import-template`、`POST /defects/import`、`GET /defects/export-xlsx`；模板列 = 固定列 + 自定义字段，导入"全有或全无"，失败返回带 Excel 行号的 `details.errors`，前端逐行展示。**不是缺口**，无需新建任务

**未看**

- [ ] 只读账号实测：真实账号在两个系统里的页面可见性与按钮态（需要账号或授权建号）

**完成标准**：每个一级模块至少一页截图 + 一份三栏结论；未看的页面不许在上文任务卡里写"行业就是这样"。

---

## 10. R-1 开发任务拆分（执行报告对象）

目标只有一个：**一次投递从点下去到出结论，全程有对象可查**——投递前建报告、执行中看进度、结束后看明细、失败能重跑。以下 8 个任务按顺序做，**一次提交只做一个**。

### 10.1 开工前要你拍板的三件事

1. **多环境映射（`envMap`）做不做**：建议不做，第一版只用一个环境（计划当前环境），`run_info.env_map` 预留字段。
2. **资源池做不做**：建议不做，`run_info.resource_pool_id` 预留，值恒为 `null`。
3. **报告配置 UI 做不做**：建议不做，`components` 先写死默认六段（overview/summary/functional/api/ui/perf），只留 JSON 列，等有人真的要调再开配置面板。

三条都选"不做"的话，R-1 的工期与风险都压在三张表和两个页面上。

### 10.2 任务清单

| ID | 任务 | 依赖 | 提交边界 |
|---|---|---|---|
| T1 | 迁移与模型：4 处表结构 | — | 只含迁移 + models |
| T2 | `ctx` 与投递点：把 `report_id` 传进每个 run | T1 | 只含 service/ctx |
| T3 | 报告生命周期：投递前建、执行中翻转、终态收尾 | T2 | 只含 testplan/services |
| T4 | 读端点：进度与明细 | T3 | 只含 routes/schemas |
| T5 | 前端：计划详情第 5 个页签 | T4 | 只含前端 |
| T6 | 前端：执行弹窗（运行时配置） | T5 | 只含前端 |
| T7 | 前端：缺陷列 + 报告总结编辑 | T5 | 只含前端 |
| T8 | 收尾任务：卡在"执行中"的报告自动收敛 | T3 | 只含定时任务 |

---

### T1 迁移与模型

**改动**
- 新迁移 `backend/migrations/versions/0102_execution_report.py`：按 §R-1 的代码块建 4 组列 + 1 张 `plan_execution_queue` 表（列定义见 R-1，含 `report_id/test_plan_id/resource_id/run_mode/num/execute_user/status/created_at`）。
- `backend/app/modules/execution/models.py`：`run_record` 加 `report_id`（可空 + 索引）。
- `backend/app/modules/testplan/models.py`：`plan_record` 加 `current_report_id/execution_times`；`plan_report` 加 `run_info/components/summary/is_*_executing`；`plan_case_link` 加 `last_report_id/last_status/issues_count`。

**验收**
- `alembic upgrade head` 与 `alembic downgrade -1` 都能跑通（执行前会先向你确认，不自行 DROP）。
- 存量行全部为 NULL/0，`GET /runs`、`GET /plans` 响应与改动前逐字段一致（用一次接口快照对比）。
- 提交信息：`feat(db): 执行报告对象表结构`。

**风险**：`plan_report` 已有数据时加 `components` 必须 nullable，前端读不到时回落默认六段，不许 500。

---

### T2 `ctx` 与投递点

**改动**
- `backend/app/core/service.py:51` 附近：`ctx` 增 `report_id: str | None`。
- 6 个建 run 的调用点传 `report_id=ctx.report_id`：`api_test/case_services.py:494`、`scenario/orchestration.py:153`、`ui_test/debug_services.py`（两处）、`adb_test/debug_services.py:700/:982`、`schedule/service.py:853`。
- `testplan/services.py:3373` 的循环前先 `ctx.report_id = <新报告 id>`。

**验收**
- 新测试 `backend/tests/test_run_report_link.py`：三种类型各投一条，`run_record.report_id` 全部等于同一值；直接执行（非计划）时为空。
- 提交信息：`feat(exec): 把报告 id 透传到运行时`。

---

### T3 报告生命周期

**改动**（`backend/app/modules/testplan/services.py`）
1. 投递前：建 `plan_report`（`status=running`、`run_info` 写运行配置快照、`components` 写默认六段）→ 写 `plan_record.current_report_id`、`execution_times += 1` → 为每个待执行行写一条 `plan_execution_queue`。
2. 执行中：按类型翻转 `is_api_executing / is_scene_executing / is_ui_executing / is_adb_executing`；queue 行在对应 run 进入终态时置 `status=done`。
3. 收尾：全部 queue 行结束 → 聚合写 `plan_report_data`、`plan_case_link.last_report_id/last_status`、报告 `status=completed`，四个 `is_*_executing` 归零。

**验收**
- 新测试 `backend/tests/test_plan_report_lifecycle.py`：投递 3 条不同状态用例，断言 ①报告在投递返回前已存在 ②执行中 `is_*_executing` 为真 ③结束后归零且 `plan_case_link.last_status` 与 run 一致。
- worker 异常路径：手工把某个 run 标 `failed`，收尾逻辑仍能完成（用测试直接调收尾函数）。
- 提交信息：`feat(exec): 报告即执行容器`。

---

### T4 读端点

**改动**
- `GET /plans/{plan_id}/reports/{report_id}` 扩展：`progress {done,total}`、`by_status`、`items[]`（含 `subject_type/subject_name/status/duration_ms/report_id`）。
- 新增轻量端点 `GET /run-reports/{report_id}/progress`：只回 `{status, done, total, is_*_executing}`，供前端 2 秒轮询。
- schemas 同步；权限位沿用 `plan:read`。

**验收**
- 新测试 `backend/tests/test_report_progress_api.py`：构造 12 条 queue 行，完成 8 条时 `progress=8/12`；跨项目读 404；无读权限 403。
- 提交信息：`feat(api): 执行报告进度与明细`。

---

### T5 前端：计划详情第 5 个页签

**改动**
- `web/src/pages/planDetail.tsx`：页签数组加"报告统计"（第 5 位），内嵌新组件 `web/src/pages/planDetail/reportTab.tsx`。
- 组件内容（对齐实测形态）：概览（测试时间/环境/总数/完成率/通过率，率为空画 `—`）、报告总结（只读，T7 再开放编辑）、四类统计分区、右上"导出/分享"（复用现有实现）。
- 执行中展示进度条 + "12/12 已执行"，2 秒轮询 `progress`，终态停止轮询；页面卸载清定时器。
- 旧路由 `/plan-reports/:id` 保留但做 `Navigate` 到计划详情对应页签（带 `?report=`）。

**验收**
- `cd web && npx tsc -b && npx vitest run` 通过。
- 真浏览器：投递一次 → 页签内进度从 0/12 走到 12/12 → 刷新页面仍停在同一报告；离开页签后轮询停止（Network 面板无请求）。
- 提交信息：`feat(web): 计划报告统计页签`。

---

### T6 前端：执行弹窗

**改动**
- 新建 `web/src/ui/RunConfigModal.tsx`：环境（本项目环境下拉，默认计划环境）、执行方式（串行/并行）、失败重试（开关 + 次数，1-3）、仅串行显示"失败即终止"。
- `planDetail` 的"执行"改为打开弹窗；确认后调执行接口（请求体带 `mode/retry_enable/retry_num/on_sample_error/env_id`），成功后切到报告统计页签并开始轮询。
- 勾选了 0 条用例时"执行"禁用并提示"先选用例"。

**验收**
- 选 5 条 + 失败重试 2 次执行 → 弹窗关闭、页签自动切到报告统计、进度可见。
- 串行/并行切换时"失败即终止"按规则显隐；取消不发请求（请求计数断言）。
- 提交信息：`feat(web): 计划执行运行时配置`。

---

### T7 前端：缺陷列与报告总结编辑

**改动**
- 计划详情用例表加"缺陷"列（`issues_count`，点数字跳缺陷列表并带 `case_id` 筛选）。
- 报告页签的"报告总结"改为可编辑（`plan:report:update` 才可编辑），保存调 `PATCH /plans/{id}/reports/{report_id}` 写 `summary`；未保存离开走 P0-6 的拦截。

**验收**
- 一条用例挂 2 条缺陷 → 列显示 2，点击后缺陷列表只剩这 2 条；无权限账号看到纯文本。
- 真浏览器量列宽：加入"缺陷"列后首屏仍 ≤8 列、无横向溢出（`scrollWidth <= clientWidth`）。
- 提交信息：`feat(web): 用例缺陷数与报告总结`。

---

### T8 收尾任务

**改动**：定时任务每 5 分钟扫描 `plan_report.status=running` 且 `updated_at` 超过 30 分钟的报告：把四个 `is_*_executing` 归零、queue 残留行标 `abandoned`、报告标 `failed` 并写 `run_info.error="执行超时未收尾"`。

**验收**
- 新测试构造一份卡住的报告，跑任务后状态变 `failed` 且前端显示"执行中断，未收尾"（不画成"执行中"）。
- 提交信息：`fix(exec): 收敛卡住的执行报告`。

### 10.3 顺序与检查

- 提交顺序固定 T1→T8，**T1 未合并前不动 T2**（避免模型与迁移不一致）。
- 每步提交前：`cd web && npx tsc -b && npx vitest run`；后端改动加 `pytest`；T1 额外做一次迁移升降级。
- 第一版明确不做：`envMap` 多环境、资源池、报告配置面板、脑图、失败集重跑（另立 T9，T8 之后再谈）。

---

## 11. 统一执行路线（所有批次的先后与出口）

前面按主题分组，这里按**依赖**排一次，避免同时动同一批文件。

### Stage A 立即可做（纯前端，不动库）

内容：P0-1~P0-7、D-1~D-6、C-1~C-5、L-1~L-4、F-1/F-2/F-4/F-9/F-11/F-13/F-14，以及 F-7 里"计划报告列表"那一部分。

- **出口**：新账号不用人带能走完"建用例 → 评审 → 计划 → 执行 → 看报告"；列表不再把"没取到"画成 0。
- **注意**：D-6 与 F-14 动的是同一批列表页，安排相邻提交；每提交只改一个域。
- 不动数据库，回滚就是 `git revert`。

### Stage B 数据边（单端点或单表）

顺序：**S-9（引用 HTTP）→ S-7（通知）→ S-1（缺陷现场）→ S-2（报告 run 指针）**。

- S-9 必须先做，F-10"查看引用"才有端点；S-1 先做，F-8"报告缺陷页签"才有数据。
- **出口**：任意资产能回答"谁在用我"；失败能一键成缺陷并带现场。

### Stage C 执行报告对象（R-1，T1~T8）

- **出口**：投递后进度可见、失败可追、报告与执行是同一个对象，"这次 vs 上次"有数据基础。
- 动库，T1 单独提交，回滚用降级脚本。

### Stage D 结构级（需先决策）

S-3（CI token + 门禁）、S-4（需求引用）、S-5（版本进执行）、S-6（统一报告中心）。

- **出口**：能接流水线；能回答"这个版本测到哪"。
- 这四项都要新表或改语义，必须逐项拍板后单独开工。

### Stage E 评估（不排期）

S-8（评审扩四类）、S-10（环境口径）、F-5（脑图）、F-15（指令库）、F-17（权限树）、F-22（报表卡片化）、F-25（授权页）。

### 11.1 提交边界与回滚

| 批次 | 动库 | 提交数上限 | 回滚方式 |
|---|---|---|---|
| P0 / D / C / L | 否 | 每任务 1 | `git revert` |
| F（全部） | 否 | 每任务 1 | `git revert` |
| S-1 / S-2 / S-9 | S-1、S-2 加列 | 3 | 降级脚本 |
| R-1 T1 | 是 | 1 | 降级脚本 |
| S-3 / S-4 / S-5 | 是（新表） | 各 1 | 降级脚本 |

每阶段收口跑一次全量：`cd web && npx tsc -b && npx vitest run`；有后端改动加 `pytest -q`。

### 11.2 一句话优先级

先修"骗人的口径"（Stage A）→ 再补"谁在用我"和"失败去哪"（Stage B）→ 然后把一次执行做成对象（Stage C）→ 最后才谈 CI 与版本（Stage D）。反过来说：**在 Stage A 没做完之前，不要开始 Stage C**，否则新页面会沿用旧的撒谎口径，等于把问题复制一份。

---

## 12. 使用说明、命令速查与维护规则

### 12.1 按角色读

- **PM / 业主**：§0（结论与索引）→ §11（路线与出口）→ §4.6 里"不要抄的三处"。
- **后端**：§5（S-*）、§6（R-*）、§10（T1-T8）；先看"现状证据"，再看改法。
- **前端**：§1~§4（页面 / 口径 / 文案 / 报告闭环）、§4.6.1 与 §4.6.3（规格）；动手前先读 §0.4 的冻结项。
- **测试**：§7（验收门）+ 每张卡末尾的"验收"；新增测试文件名在 §10 已给出。

### 12.2 命令速查

```bash
# 前端：类型 + 单测（每次提交前）
cd web && npx tsc -b && npx vitest run
# 后端
cd backend && pytest -q
# 迁移（只在获得同意后执行）
cd backend && alembic upgrade head
cd backend && alembic downgrade -1
# 中文文件损坏检查（必须为 0）
grep -c $'\ufffd' docs/2026-12-12-ux-polish-plan.md
```

真浏览器量宽（jsdom 不算数）：

```js
const el = document.querySelector('.ant-table-content');
({
  overflow: el.scrollWidth - el.clientWidth,
  visibleCols: document.querySelectorAll('.ant-table-thead th:not(.ant-table-cell-scrollbar)').length,
})
```

要求：`overflow <= 0` 且 `visibleCols <= 8`。

### 12.3 术语对照（本仓 ↔ MeterSphere）

| 本仓 | MeterSphere | 说明 |
|---|---|---|
| `run_record` | 执行记录 / Report | 一次执行一条 |
| `plan_report`（快照） | `TestPlanReport`（执行容器） | R-1 后语义变为"容器 + 快照" |
| `plan_case_link` | `TestPlanTestCase` | 本仓缺 status 与 issues_count |
| 场景 | 接口自动化 | 同物异名 |
| 接口用例 | 定义页的 CASE 视图 | 本仓是独立页 |
| 数据集 | 参数 / CSV | — |
| 资源池 | 测试资源池 | 本仓未实现（R-1 预留字段） |

### 12.4 维护规则

1. **file:line 会漂移**：改到本文件引用过的文件时同步更新行号；实在定不住就改成"文件名 + 函数名"。
2. 新增任务卡必须带"现状证据 / 改法 / 验收 / 涉及文件"四段，缺一段不收。
3. 每完成一个 Stage，在 §11 对应段落末尾加一行"已完成（日期）"，不回改历史结论。
4. 文档与代码冲突时以代码为准：**先改文档，再改代码**，避免两份"事实"。
5. 截图与实测细节只写在 §4.6.2，任务卡里只写结论、不贴图。

---

## 附录 A 环境与数据面（动手前先确认）

| 资源 | 规矩 |
|---|---|
| `5173` | 全局只许一个 `vite dev`；活着就复用，不许再起第二个 |
| `8000` | 只能用 `backend/scripts/dev_backend.py` 起（父死子必死、启动后数监听者） |
| `8321` / `8331` | Playwright e2e 自起自收；不要手工占用 |
| `9999` | e2e 靶子应用 `scripts/target_app.py` |
| DB | 本项目只拥有 `testpilot`（dev）、`testpilot_e2e`、`testpilot_pytest`；`192.168.1.5` 上其它库一律不碰 |
| esbuild | 起 dev 必须带 `ESBUILD_BINARY_PATH=web/.tmp/toolchain/esb.exe`，否则被杀软拦成 242 条 Access denied |
| 演示数据 | 演示项目「演示商城」`5099851f-4646-4f1f-8aba-349b794e0e54`；账号 `demo_pm / Demo@12345` |
| 对标机 | MeterSphere `http://192.168.1.5:18000`（admin），源码 `D:\item\metersphere` |

## 附录 B 不可破坏的约定（这些是会自动红的门）

来自 `web/src/product.contract.test.ts`，改版式前必须知道：

1. **核心列表必须有默认收起**：每个文件要么有 `defaultHidden: true`，要么有 `DEFAULT_HIDDEN = [`，否则首屏会回到全字段（`product.contract.test.ts:22-33`）。
2. **六个列表必须用 `RowActions` 并保留 testid**：`functionalCases → fc-row-actions`、`defects → defect-row-actions`、`api → api-row-actions`、`scenes → scene-row-actions`、`plans → plans-row-actions`、`runs → runs-row-actions`（:35-51）。
3. **列表页禁止 `BulkBar`**：2026-12-11 业主裁定批量动作收进"行首竖排 ⋮"的小弹窗（:128-134）。**注意 `AGENTS.md` §6 仍写着"批量条统一 `ui/BulkBar.tsx`"，那条已过期**，以契约测试为准。
4. 全站禁用 antd 默认 `<Empty>`，统一 `EmptyState`（:119）。
5. `PageHead` 必须写"页面名 · TestPilot"；`AdminTable` 默认 `middle`；主题必须有 `--tp-bg-layout / --tp-bg-container / --tp-bg-elevated / --tp-shadow-inset`（:53-78）。
6. 中文文件写入后 `grep -c $'\ufffd'` 必须为 0。

## 附录 C Stage A 的并行分工（按文件分区，避免撞车）

| 通道 | 负责文件 | 内容 |
|---|---|---|
| 公共层（先合并） | `ui/RowActions.tsx`、`ui/assetColumns.tsx`、`ui/reportColumns.tsx`、`ui/EmptyState.tsx` | F-14 / F-7 的列模板与行菜单 |
| 列表 A | `pages/api.tsx`、`pages/scenes.tsx`、`pages/plans.tsx` | D-1、D-6、F-7 |
| 列表 B | `pages/functionalCases.tsx`、`pages/defects.tsx`、`pages/runs.tsx` | F-1/F-2/F-9、D-2、D-6 |
| 设置与其它 | `pages/platformGovernance.tsx`、`pages/datasets.tsx`、`pages/me.tsx`、`pages/performanceCases.tsx` | D-3/D-4/D-5、P0-3、P0-7 |

规则：公共层先合并且不改签名；各通道只改自己文件，出现共用改动先提公共层。这样 4 条通道能并行，不会互相覆盖。

---

## 13. 逐页改造详规（线框 + 控件 + 数据 + 流转）

前面是"改什么"，这一节是"画成什么样、点哪里、数据怎么走"。每页固定六段：**现状布局 → 改后线框 → 控件表 → 数据与端点 → 流转 → 代码落点 → 验收**。

### 13.00 证据等级（先看这个，再决定信多少）

先说清楚：`13.55` 之后有不少节是**我按工程经验定的规范，没有对标截图、也没有读 MS 源码**。下面按四级标注，**D 级不进开发队列**。

| 等级 | 含义 |
|---|---|
| **A** | 在 `192.168.1.5:18000` 真机点开看到（有截图） |
| **B** | 读 `D:\item\metersphere` 源码确认（带 file:line） |
| **C** | 读本仓代码确认（带 file:line） |
| **D** | 自定规范，**无对标证据**，落地前必须先升到 B 或 C |

| 小节 | 等级 | 说明 |
|---|---|---|
| 13.1~13.12 | A | 测试跟踪 / 接口 / UI / 性能 / 系统设置各页实机看过 |
| 13.13~13.20 | A | 项目设置 9 子页、报表、场景编辑器、元素库、套件等 |
| 13.21~13.32 | A（部分 C） | 页面形态是 A；端点与现有字段的对应是 C |
| 13.33~13.45 | A | 域首页、同步源、Pilot、ADB 发现、Mock、共享页、登录、审计、模型、插件 |
| 13.46~13.54 | A（部分 C） | 导入/缺陷导入/场景列表/详情/报告是 A；13.53 错误边界是 C |
| 13.55 | **A（部分）** | 跨页选择与关闭动作已真机实测；URL 即状态、撤销、键盘三块仍是 D |
| 13.61 实现索引 | C | 文件与接口都对着本仓核过 |
| 13.62 缺陷状态机 | **C** | 本轮已按 `defect/models.py:41-62` 改正（上一版是错的） |
| 13.63 计划/用例状态 | C | 口径对着 `plan_case_link` 与现算逻辑 |
| 13.64 run 状态机 | C | 对着 `execution/models.py` 的状态词表 |
| 13.65 权限清单 | **C（部分待核）** | 已核三段真名，两段名是上一版的错误，本轮已改 |
| 13.66 校验表 | **D（部分 C）** | 长度与枚举部分对得上代码，其余是我定的阈值 |
| 13.67 通知事件 | **A+B（已重写）** | 实测 5 组/6 渠道；并读 `NoticeConstants.java` 拿到真实四维枚举（19 TaskType / 17 Event / 5 RelatedUser / 6 Type / 2 Mode）。上一版 9 个 `run.failed` 式事件名已作废 |
| 13.68 埋点 | **D** | MS 无对应能力可对标 |
| 13.69 指标口径 | **A（确认无可对标）** | 实测 MS 报表页无任何口径说明，且页面 404；本表仍按 D 处理 |
| 13.70~13.74 | **D** | 指标卡、Webhook schema、模板文案、钻取、URL 参数 |
| 13.75~13.78 | 见下三行（已从 D 升 C） | 上一版是纯提案，本轮已对契约文件核过 |
| 13.75 新增端点 | **C** | 已对 `schema.d.ts` 145 条逐条核；两条"新增"其实是已存在（`/plan-reports/*`），`/search` 真名是 `/search-assets` |
| 13.76 变更字段 | **C（部分）** | 端点都在契约里；字段仍是我提的，未与后端核 |
| 13.78 契约检查 | **C** | 已发现契约文件缺整个缺陷域，本条先修生成链路 |
| 13.79 e2e 清单 | **C（家底已核）** | `web/e2e` 只有 `perms.spec.ts` 4 条逻辑测试；E1~E10 为新增 |
| 13.80 迁移细则 | **C（已重写）** | 写法对着 0099/0101 两个真实迁移；DDL 本身仍是提案 |
| 13.81~13.82 | **D** | 灰度开关与回归清单是我定的 |

**D 级升格方式**（每个 Stage 开工前做，不一次补完）：

1. 通知/指标/埋点 → 去 MS 看「消息设置」「项目报表」的实际字段，或直接读源码 `report-stat` / `test-track` 的通知模板；
2. 端点清单 → 让后端把 REGISTRY 与路由表导出，逐条对；
3. 交互规范 → 在 MS 上把同一动作走一遍（例如批量选择跨页行为），按它的实际表现写，不按我的偏好写；
4. 迁移细则 → 对着本仓 `migrations/versions` 最近三个迁移的写法核，不套通用模板。

**验收**：任何一条进入开发前，表里它的等级不能是 D；文档里 D 级条目末尾统一带 `（待对标）` 标记。

---

### 13.0 通用规范（所有页面共用，不再逐页重复）

- **按钮层级**：每个区域只允许 1 个 primary；次动作用默认按钮；危险动作（删除/清空/回收）一律红色且必须二次确认。
- **权限**：无权限的按钮**不渲染**（不是置灰）；整页无读权限走 `EmptyState variant="locked"`，句式"缺 xxx 权限，刷新不会改变结论"。
- **空态三态**：没取到 = `variant="error"` + 重试；取到但为空 = 说明怎么创建；无权限 = `variant="locked"`。三者不许混用。
- **数字口径**：分母为 0 画 `—`；拿不到总数不画数字；"共 N 条"只在 N 来自服务端 total 时出现。
- **行操作**：主操作 + `⋯` 菜单，菜单项顺序 = 打开 / 查看引用 / 复制 / 移动到 / 定时 / 删除（删除置底红色）。
- **列宽**：名称列 `ellipsis` 且 `minWidth: 180`；状态列固定 96；操作列固定 96；首屏可见列 ≤8。
- **文案**：按钮用动宾短语（"保存并继续添加"），不出现表名/端点/权限位代码；错误句必须包含"下一步能做什么"。

### 13.1 工作台

**现状**：统计卡 + 趋势图 + 项目墙；未选项目整屏空（`workbench.tsx:796-804`）；`/projects` 失败时画"还没有项目"（`:744-752` 只有 `try/finally`）；待办只有两类且锁当前项目。

**改后线框**

```
┌ 工作台 · 演示商城 ─────────────────────────── [切换项目 ▾] [新建项目] ┐
│ ┌─ 待我处理 3 ─┐ ┌─ 执行中 2 ─┐ ┌─ 近 7 天 ────────────────┐ │
│ │ 待我执行 3   │ │ 进行中 2   │ │ 执行 19 次 · 通过 15 次   │ │
│ │ 待我评审 1   │ │ 排队 0     │ │ 通过率 79%  [看运行记录→] │ │
│ └──────────────┘ └────────────┘ └──────────────────────────┘ │
├──────────────────────────────────────────────────────────────┤
│ 待我处理（跨项目）                                    [全部 →] │
│  ▸ 下单主流程        场景    运行中 3/8  ████░░░░  [看进度]     │
│  ▸ 登录-短信验证码    功能用例 待我执行  P1        [去执行]     │
│  ▸ 支付回调用例       用例评审 待我评审            [去评审]     │
├──────────────────────────────────────────────────────────────┤
│ 最近执行（本项目）                                  [运行记录 →] │
│  14:02  下单主流程   场景   失败   3.2s    [报告]              │
│  13:58  登录用例     接口   通过   120ms   [报告]              │
└──────────────────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 页头右 | `切换项目 ▾` | 复用现有切换器，切换后整页重取 |
| 三张统计卡 | 卡内数字 | 点击跳**带筛选**的列表（待我执行→功能用例 `?executor=me`） |
| 待我处理 | 行内主按钮 | 运行中→"看进度"（R-1 执行详情）；待执行→"去执行"；待评审→"去评审" |
| 最近执行 | 行尾"报告" | 跳该 run 报告页；无报告时按钮不渲染 |
| 未选项目 | 空态卡 | 文案"在下方选一个项目开始；没有项目就新建一个。"+ 主按钮"新建项目" |
| `/projects` 失败 | 错误空态 | "项目列表没取到"+ "重试"，**不出现**"新建项目" |

**数据与端点**
- `GET /workbench/summary?project_id=` → `{todo:{execute,review,defect}, running:{count}, week:{runs,passed,pass_rate}}`；一次返回，避免三张卡各发一次。
- `GET /workbench/todos?scope=cross` → 四段条目（含 `kind/progress/next_action`），与 summary 的计数**同源**。
- `todo_queries.py` 从 2 类扩到 4 类：功能用例待执行、评审待评审、缺陷指派我、执行中。

**流转**：页面加载 → summary + todos 并发 → 待我处理按 kind 渲染按钮 → 点按钮跳对应列表（带 query）→ 返回时保留滚动位置。

**代码落点**：`pages/workbench.tsx` 三段重排；`backend/app/modules/workbench/{todo_queries,services}.py` 扩四类；`api/workbench.ts` 加两个方法。

**验收**：清 `tp_project` 刷新自动选项目；造 3 类待办各 1 条，卡片数字与列表条数一致；`/projects` 置 500 出现"没取到 + 重试"。

---

### 13.2 接口管理列表

**现状**：逐行串行拉 `badges`（`api.tsx:603-630`），未返回前整列画"未运行"（`:129-131`）；无读权限时照样渲染列表、403 画成"加载失败"（`:1368-1371`）。

**改后线框**

```
┌ 左上角页签：接口管理 | 接口用例 | 同步源 ─────────────────────┐
│ [搜索名称/路径] [版本▾] [负责人▾] [最近结果▾]  [新建接口] [导入] │
├──────────┬──────────────────────────────────────────────────┤
│ 模块树    │ ☐ 名称          方法  路径        用例数 最近结果 通过率 │
│ 全部 231  │ ☐ 登录           POST  /login      12    通过    92%   │
│ 认证 8    │ ☐ 下单           POST  /order       3    失败    33%   │
│ 图书 13   │ ☐ 未跑过的接口    GET   /health      0     —       —     │
└──────────┴──────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 工具栏 | `最近结果▾` | 全部 / 通过 / 失败 / 未执行（**未执行**只含 status=none，不含"还没取到"） |
| 列 | `用例数` | 读 `case_total`，0 显示 0 |
| 列 | `最近结果` | 三态：`—`（取数中，`data-testid="run-badge-pending"`）/ 未运行 / 通过·失败 |
| 列 | `通过率` | `pass/total`，total=0 画 `—` |
| 行 `⋯` | 打开 / 查看引用 / 删除 | 查看引用走 F-10 抽屉；删除二次确认并显示"被 2 个计划引用" |
| 无 `api:read` | 整页 | `EmptyState variant="locked"`，不渲染表格 |

**数据与端点**
- `GET /apis?project_id=&version_id=&keyword=&current=&size=` 的每行增加 `case_total / last_run:{status,at} / pass_rate`——**服务端聚合**，禁止前端 N+1。
- 列表分页用 `current/size/total`，页脚"共 N 条"。

**流转**：请求列表（含聚合）→ 行渲染三态 → 点"查看引用"开抽屉（不离开列表）→ 删除前查引用并提示。

**代码落点**：`pages/api.tsx` 的 `load()` 与列定义；`api/api.ts` 类型；后端 `api_test/routes.py` 列表响应加聚合格。

**验收**：弱网刷新首帧出现 `—` 与"正在取最近结果"；60 条用例的接口显示 60；只读账号看到 locked 页而不是"加载失败"。

---

### 13.3 功能用例：列表 + 新建（本仓弹窗 / MS 整页）

**对标实测（2026-12-12，A 级）**：MS 的「创建用例」**不是弹窗**，而是导航到独立页 `#/track/case/create?projectId=…`。在该页上：按 Esc **不返回**、没有遮罩可点、填了名称后按 Esc 也不出现任何"未保存"确认——**静默留在页面上**。所以"关闭动作"这一项 MS **没有可抄的实现**，本仓继续走自己的"弹窗 + 离开拦截"（P0-6），并在本节写明差异。

**现状**：本仓是弹窗，只有"保存 / 取消"；公共用例库只能反向添加；关闭不拦截（P0-6 要补）。

**改后线框（本仓仍用弹窗，底部固定条）**

```
┌ 新建用例 ───────────────────────────────┐
│ 名称* [                         ]        │
│ 前置  [                         ]        │
│ 步骤  序号 | 用例步骤 | 预期结果 | 操作    │
│ 模块* [未规划用例 ▾]  责任人* [我 ▾]      │
│ 等级* [P1 ▾]  状态* [未开始 ▾]  标签 [ + ] │
├─────────────────────────────────────────┤
│ [取消]          [保存] [保存并继续添加]    │
│         [保存并添加到公共用例库]（次按钮）  │
└─────────────────────────────────────────┘
```

**控件表**

| 控件 | 启用条件 | 行为 |
|---|---|---|
| 保存 | 名称 + 模块 + 责任人 + 等级 + 状态 均填 | 保存并关闭，列表插到首位 |
| 保存并继续添加 | 同上，且**当前已填字段通过校验** | 保存 → 保留模块/责任人/等级/状态/标签 → 清空名称/前置/步骤/备注/附件 → 焦点回名称 → toast"已保存，继续录第 2 条" |
| 保存并添加到公共用例库 | 同上 | 先建用例，再调 `POST /public-cases/from-case`；两次都成功才 toast，第二步失败时提示"用例已建立，加入公共库失败：原因" |
| 三按钮 | 必填不全时**一起禁用**（不逐个禁） | 悬停 tooltip 说明缺哪个字段 |

**数据与端点**
- `POST /functional-cases`（现有）；`POST /public-cases/from-case {case_id, library_id?}`（新增，复用授权逻辑）。
- 步骤表结构不变（`seq/action/expected`）。

**流转**：点"保存并继续添加" → 校验 → 建用例 → 复位表单（不发第二条请求）→ 连续录入；点"保存并添加到公共用例库" → 建用例 → 加入库 → 关闭。

**代码落点**：`pages/functionalCases.tsx` 弹窗 footer 与提交函数；`api/functional.ts` 加 `addToPublicLibrary`；后端 `publiccase/routes.py`。

**验收**：连录 3 条模块一致；取消不发请求；重复加入提示"已在该库"；无 `publiccase:create` 时第三个按钮不渲染。

---

### 13.4 功能用例详情

**现状**：有 关联缺陷 / 依赖 / 附件 / 关注 / 变更历史；缺 关联测试用例、评论、添加到公共用例库。

**改后线框**

```
┌ ← 返回   登录-短信验证码    P1  未开始   [关注] [编辑] [⋯] ┐
│ 页签：用例详情 | 关联测试用例 | 关联缺陷 | 依赖关系 | 评论 | 变更记录 │
├──────────────────────────────────────────────────────────┤
│ 前置条件：已打开登录页                                     │
│ 步骤表：1 / 2 / 3 …                                       │
│ 附件：regression.xlsx  [下载]                              │
└──────────────────────────────────────────────────────────┘
⋯ 菜单：添加到公共用例库 / 复制 / 删除（红）
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 页签 | 关联测试用例 | 表格 类型/名称/状态/最近执行/操作；顶部"关联"（四类多选）+ 搜索 |
| 页签 | 评论 | 输入框 + 提交；列表按时间倒序，顶层可回复（两层，与缺陷同尺） |
| `⋯` | 添加到公共用例库 | 已在库则此项变"已在公共库"并禁用 |
| `⋯` | 复制 | 复制出"（副本）"，不带附件与评论 |

**数据与端点**
- `GET/POST /functional-cases/{id}/automation-links`（复用 `FunctionalCaseAutomationLink`）。
- 新表 `case_comment(id, case_id, parent_id, content, created_by, created_at, deleted_at)`；`GET/POST/DELETE /functional-cases/{id}/comments`。
- `POST /public-cases/from-case`。

**流转**：进详情 → 默认"用例详情"页签 → 点"关联测试用例"懒加载 → 关联后表格即时插入 → 评论提交后局部刷新（不整页重载）。

**代码落点**：`pages/functionalCaseDetail.tsx` 页签数组与组件；新 `ui/CommentList.tsx`（缺陷详情已有实现，抽出复用）；后端 `functional/routes.py`。

**验收**：四类资产各关联 1 条都能显示最近执行；评论两层、第三层回复被拒；副本无附件无评论。

---

### 13.5 用例评审详情 + 评审台

**现状**：结论在列表行上直接提交（`caseReviewDetail.tsx:51` 不通过必填意见），评审人看不到步骤与附件，没有"上一条/下一条"。

**改后线框（列表页）**

```
┌ ← 返回  KBook-登录与图书模块用例评审   通过率 67%(8/12)  [逐条评审] [导出] ┐
│ 筛选：评审人▾  等级▾  结论▾  搜索[    ]                                  │
├───────────────────────────────────────────────────────────────────┤
│ ☐ 用例名称            等级 评审人   结论   意见          操作          │
│ ☐ 登录-短信验证码      P1   张三     通过   —            [开始评审]    │
│ ☐ 支付回调             P1   张三     —      未评审        [开始评审]    │
└───────────────────────────────────────────────────────────────────┘
```

**改后线框（评审台弹窗，左 60 / 右 40）**

```
┌ 评审：登录-短信验证码                     第 3 / 12 条        [×] ┐
│ 模块 /05-登录  项目 KBook  评审人 张三  等级 P1  状态 未开始         │
│ 环境信息：KBook-生产环境 https://…                                  │
├──────────────────────────────┬──────────────────────────────────┤
│ 步骤表                        │ 评审结论                          │
│ 1 打开 /register …            │ ( ) 通过   ( ) 不通过             │
│ 2 点击"获取验证码" …           │ 意见* [                        ]  │
│                              │        （不通过时必填）            │
│ 页签：关联缺陷|依赖(1)|附件|评论│                                  │
├──────────────────────────────┴──────────────────────────────────┤
│ [上一条] [下一条]                    [评论] [通过] [不通过]        │
└─────────────────────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 列表行 | 开始评审（primary） | 打开评审台并停在该条 |
| 页头 | 逐条评审 | 打开评审台并停在**第一条未评审** |
| 评审台 | 上一条 / 下一条 | 纯本地索引移动，未提交的结论保留在本地草稿 |
| 评审台 | 通过 / 不通过 | 提交后自动跳下一条；**不通过且意见为空时按钮禁用**并提示 |
| 评审台 | 评论 | 只写意见不提交结论（相当于暂存说明） |
| 评审台 | `Esc` / `Ctrl+Enter` | 关闭 / 提交当前结论 |

**数据与端点**
- 提交：现有结论接口 `POST /case-reviews/{id}/conclusions {case_id, result, comment}`。
- 上下文：`GET /case-reviews/{id}/cases/{case_id}/context` → `{steps[], attachments[], defects[], deps[]}`（一次取齐，切条不重复请求）。
- 通过率：由结论聚合，读时算，不落冗余列。

**流转**：进详情 → 逐条评审 → 取全部待评审 id 列表 → 第 1 条拉 context → 提交 → 本地索引 +1 并复用自己的草稿 → 最后一条提交后 toast"12 条已全部评审"并回列表刷新通过率。

**代码落点**：新 `pages/caseReview/ReviewWorkbench.tsx`；`caseReviewDetail.tsx` 加入口；后端 `review/routes.py` 加 context 端点。

**验收**：12 条连续评审不关弹窗；不通过未填意见时提交按钮禁用；无 `review:review` 权限看不到入口；提交后列表通过率即时变化。

---

### 13.6 测试计划详情（5 页签 + 报告统计 + 执行弹窗）

**现状**：只有用例页签与执行按钮；执行后只显示"已投递"（`planDetail.tsx:357-360`）；报告要另点生成（`reportsTab.tsx:185`）。

**改后线框（页签与用例表）**

```
┌ ← 返回  生产环境回归   [执行] [定时] [⋯]                     ┐
│ 页签：功能用例 | 接口用例 | UI 用例 | 性能用例 | 报告统计      │
├─────────────────────────────────────────────────────────────┤
│ 视图：列表 / 脑图    筛选：我的用例 / 关联测试用例  搜索[   ]  │
│ ☐ 用例名称        等级 责任人 执行人 缺陷 执行结果 评审结果 操作│
│ ☐ 登录-短信验证码  P1   我     我     2    失败     通过      ⋯ │
└─────────────────────────────────────────────────────────────┘
```

**改后线框（报告统计页签）**

```
┌ 概览 ───────────────────────────────────────────────────────┐
│ 测试时间 12-11 03:00 ~ 12-12 13:43   环境 生产   总数 33      │
│ 执行完成率 100%   通过率 62%   运行配置：串行 · 失败重试 2 次  │
├─────────────────────────────────────────────────────────────┤
│ 进度条 ██████████ 12/12 已执行            [分享] [导出] [更多] │
├─────────────────────────────────────────────────────────────┤
│ 报告总结（可编辑）[                                           ]│
│ 功能 12 | 接口 13 | UI 5 | 性能 3 （各带 通过/失败/未执行 页签）│
└─────────────────────────────────────────────────────────────┘
```

**改后线框（执行弹窗，宽 520）**

```
┌ 执行计划 ───────────────────────────────┐
│ 环境      [生产环境 ▾]                    │
│ 执行方式  (•) 串行   ( ) 并行             │
│ 失败重试  [✓] 次数 [2 ▾]                 │
│ 失败即终止 [ ] （仅串行显示）              │
│ 将执行 12 条用例（接口 3 / UI 2 / 功能 7） │
├─────────────────────────────────────────┤
│                        [取消] [开始执行]  │
└─────────────────────────────────────────┘
```

**后端数据流转（R-1，表级时序）**

```
t0 用户点"开始执行"
   → INSERT plan_report(status=running, run_info={mode,retry,...}, components=默认六段)
   → UPDATE plan_record SET current_report_id=?, execution_times=execution_times+1
   → INSERT plan_execution_queue × N (每行一个待执行用例, status=queued)
t1 逐条投递
   → INSERT run_record(report_id=?) → UPDATE queue SET status=running
   → UPDATE plan_report SET is_api_executing=1 (按类型翻转)
t2 单条 run 终态（worker 回调）
   → UPDATE run_record SET status=passed/failed
   → UPDATE queue SET status=done
   → UPDATE plan_case_link SET last_report_id=?, last_status=?
t3 全部 queue 结束
   → INSERT plan_report_data（四类聚合）
   → UPDATE plan_report SET status=completed, is_*_executing=0
t4 前端 2 秒轮询 GET /run-reports/{id}/progress → done/total 变化 → 终态停轮询
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 页头 | 执行 | 打开执行弹窗；勾选 0 条时禁用并提示"先选用例" |
| 执行弹窗 | 开始执行 | 调执行接口 → 关弹窗 → 自动切到"报告统计"页签并开始轮询 |
| 报告统计 | 分享 / 导出 | 复用现有实现；无 `plan:report:share` 不渲染分享 |
| 用例表 | 缺陷列 | 数字可点，跳缺陷列表 `?case_id=` |
| 报告统计 | 报告总结 | `plan:report:update` 才可编辑；未保存离开走 P0-6 拦截 |

**数据与端点**
- T1 迁移：`plan_record.current_report_id/execution_times`；`plan_report.run_info/components/summary/is_*_executing`；`plan_case_link.last_report_id/last_status/issues_count`；新表 `plan_execution_queue`。
- `GET /run-reports/{report_id}/progress` → `{status,done,total,is_*}`；`GET /plans/{id}/reports/{rid}` → 明细。
- `PATCH /plans/{id}/reports/{rid}` 写 `summary`。

**代码落点**：§10 的 T1~T8；前端 `pages/planDetail.tsx` + 新 `reportTab.tsx` + `ui/RunConfigModal.tsx`。

**验收**：投递后页签内从 0/12 走到 12/12；刷新浏览器仍停同一报告；离开页面后 Network 无轮询请求；卡死的报告 30 分钟后自动标失败（T8）。

---

### 13.7 报告列表与报告详情

**现状**：六处报告入口 + 一个报告中心，列表缺触发方式/结束时间/耗时/通过率；报告里没有"缺陷"页签。

**改后线框（列表）**

```
┌ 报告 ──────────────────────────────────────────────┐
│ [类型▾ 计划/场景/接口/UI] [状态▾] [触发方式▾] 搜索[ ] │
│ ☐ 名称              类型   触发  状态    结束时间  耗时   通过率 │
│ ☐ 生产回归-12/12    计划   手动  已完成  13:43    10m02s  62%   │
└────────────────────────────────────────────────────┘
```

**改后线框（详情抽屉）**

```
┌ 生产回归-12/12                                    [分享][导出][×] ┐
│ 概览：时间 / 环境 / 总数 33 / 完成率 100% / 通过率 62%            │
│ 页签：测试结果 | 失败用例 | 缺陷列表(2) | 未执行 | 所有用例        │
│ 缺陷列表：ID | 标题 | 严重程度 | 状态 | 处理人 | 操作(打开)        │
└────────────────────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 列 | 耗时 | `end - start`，任一端缺失画 `—` |
| 列 | 触发方式 | 手动 / 定时 / 批量 / CI（枚举中文化，未知值原样显示） |
| 详情 | 缺陷列表页签 | 读 `defect.source_run_id = 本报告内 run` 的缺陷；0 条时不显示页签 |
| 详情 | 失败用例 | 点行跳该用例的 run 报告，不跳用例管理 |

**数据与端点**：`GET /reports?kind=&status=&trigger=` 统一分页（F-7）；`GET /reports/{id}/defects`（S-1 之后）。

**代码落点**：`ui/reportColumns.tsx`；`pages/reports.tsx`、`pages/planReportDetail.tsx`、四域报告页。

**验收**：五处列表列序一致；缺时间显示 `—`；有 2 条缺陷时页签显示"缺陷列表(2)"；0 条时页签不出现。

---

### 13.8 缺陷：列表 + 详情（含执行现场）

**现状**：缺陷无 run 指针（`defect/models.py:84-100`），失败现场靠人截图；列表无"用例数"列、行操作无"复制"。

**改后线框（列表）**

```
┌ 缺陷 ────────────────────────────────────────────────────────┐
│ 筛选：状态▾ 严重程度▾ 处理人▾ 来源▾ 搜索[        ] [导入][导出] │
│ ☐ ID   标题            用例数 严重 状态 处理人 创建时间  操作    │
│ ☐ 1024 下单接口 500     2     P0   新建 我     12-12    ⋯      │
└──────────────────────────────────────────────────────────────┘
⋯ 菜单：打开 / 复制 / 删除（红）
```

**改后线框（详情，新增"执行现场"卡）**

```
┌ ← 返回  下单接口 500   P0  新建   [验证修复] [编辑] [⋯]        ┐
│ 页签：详情 | 评论 | 关联用例(2) | 执行现场 | 变更记录            │
├──────────────────────────────────────────────────────────────┤
│ 执行现场（只读）                                                │
│ 来自：报告「生产回归-12/12」 · 步骤「下单接口」 · 第 2 次执行     │
│ 请求 POST /order  {"sku":"A1","qty":1}                          │
│ 响应 500  {"code":500,"msg":"internal"}                         │
│ 失败断言：#2 status_code_equals 期望 200 实际 500               │
│ 截图：下单失败.png [查看]                                        │
└──────────────────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 报告失败行 | 提缺陷（S-1 新增） | 预填 标题"下单接口 · 断言#2 失败"、描述带请求/响应/断言、`source_run_id/source_step_key`；建完跳缺陷详情 |
| 缺陷详情 | 验证修复 | 用同一用例+同一环境重跑一次；结果回来后在页面顶部显示"上次失败 → 本次通过/仍失败" |
| 缺陷详情 | 关联用例 | 显示"最近一次执行结论"，不只显示名字 |
| 列表 | 用例数 | 点击跳该缺陷的关联用例页签 |

**数据与后端流转**

```
报告页点"提缺陷"
  → POST /defects {title, desc, severity, source_run_id, source_step_key, case_id}
  → INSERT defect(source_run_id, source_step_key)
  → INSERT defect_case_link(case_type, case_id)
缺陷详情"执行"验证
  → 复用该 case_id 的执行接口 → 新 run_record
  → UPDATE defect.last_verify_run_id / last_verify_status
  → 页面显示"上次失败 → 本次通过"
```

**代码落点**：`defect/models.py` 加 `source_run_id/source_step_key/last_verify_run_id/last_verify_status`；`reportDetail.tsx` 失败行加按钮；`defectDetail.tsx` 加页签与卡片；`defects.tsx` 加列与复制。

**验收**：从报告提缺陷后，缺陷详情能看到与运行记录**逐字一致**的请求/响应/断言；"验证修复"跑出来的结论与运行记录一致；跨项目引用显示项目名。

---

### 13.9 计划报告页签深挖（四类统计 + 目录 + 配置）

**现状**：报告页只画概览与几张统计图，不能定位到具体用例，也没有"这次 vs 上次"。

**改后线框（整页，右侧 160px 目录常驻）**

```
┌ 概览 ────────────────────────────────────────────────┬ 目录 ──┐
│ 测试时间 12-11 03:00~12-12 13:43  环境 生产            │ 概览   │
│ ┌总 33┐┌完成 100%┐┌通过 62%┐┌失败 12┐┌阻塞 1┐┌耗时 10m┐ │ 总结   │
│ └─────┘└────────┘└───────┘└──────┘└─────┘└──────┘ │ 功能 12│
├──────────────────────────────────────────────────────┤ 接口 13│
│ 报告总结  [可编辑 markdown]                 [保存]     │ UI 5   │
├──────────────────────────────────────────────────────┤ 性能 3 │
│ 功能用例 12   通过 8 · 失败 3 · 阻塞 1 · 跳过 0        │ 缺陷 2 │
│ [通过/失败/阻塞/跳过] 页签 + 明细表                    │        │
│  名称 | 结论 | 耗时 | 执行人 | 缺陷数 | [看报告]        │        │
│ 趋势：近 5 次同计划通过率（折线）                       │        │
├──────────────────────────────────────────────────────┤        │
│ 接口用例 13（同上结构，多"误报/未执行"两页签）           │        │
│ UI 用例 5     性能用例 3（性能段显示 P95/错误率/吞吐）   │        │
└──────────────────────────────────────────────────────┴────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 概览 6 卡 | 完成率 / 通过率 / 失败 / 阻塞 / 耗时 | 点击把下方对应分区的页签切过去并滚到锚点 |
| 每段页签 | 通过 / 失败 / 阻塞 / 跳过 / 误报 / 未执行 | 切换只筛明细表，不重新请求（一次取全量） |
| 明细行 | 看报告 | 跳该用例的 run 报告；缺失时按钮不渲染 |
| 右侧目录 | 六个锚点 | 滚动高亮；点击平滑滚动 |
| 段尾 | 趋势折线 | 取同计划近 5 次报告通过率；不足 2 次显示"暂无对比"（不画单点折线） |
| 右上 | 配置 | 打开"报告配置"弹窗（下） |

**报告配置弹窗（components 开关树）**

```
┌ 报告配置 ─────────────────────────────┐
│ [✓] 概览     [✓] 报告总结              │
│ [✓] 功能  ├ [✓] 明细 [✓] 趋势         │
│ [✓] 接口  ├ [✓] 明细 [✓] 趋势         │
│ [✓] UI    ├ [✓] 明细                  │
│ [✓] 性能  ├ [✓] 指标 [✓] 明细          │
│ [✓] 缺陷列表                          │
├───────────────────────────────────────┤
│            [取消] [保存为默认] [应用]  │
└───────────────────────────────────────┘
```

**数据与端点**
- `plan_report.components` 存开关树；读不到用默认六段（§4.6.2 已定）。
- `GET /plans/{id}/reports/{rid}` 一次返回四类明细 + `by_status` 计数，前端本地筛页签。
- 趋势：`GET /plans/{id}/reports?size=5` 取最近 5 份同计划报告的通过率。

**流转**：进页签 → 拉报告 → 按 components 隐藏未启用区块 → 点概览卡切页签 → 点"看报告"离开 → 返回保持滚动与页签。

**验收**：关掉"UI"段并保存后，报告不再出现 UI 区块（刷新后仍不出现）；四类明细的条数之和等于概览总数；只有 1 份报告时趋势区写"暂无对比"。

---

### 13.10 环境管理

**改后线框**

```
┌ 环境管理                                        [导入][导出][新建环境] ┐
│ 搜索[        ]                                                      │
│ ☐ 名称        域名                 协议   被引用  负责人  更新   操作  │
│ ☐ 生产环境    https://api.xxx.com   HTTP   3 个   我      12-12  ⋯    │
└────────────────────────────────────────────────────────────────────┘
⋯ 菜单：打开 / 复制 / 连通性测试 / 查看引用 / 删除（红）
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 行 ⋯ | 连通性测试 | 对每个 base_url 发一次探测，逐项显示 200/超时/DNS 失败，失败带原因 |
| 行 ⋯ | 查看引用 | 列出引用了该环境的计划/场景（S-9），删除前必看 |
| 工具栏 | 导入 / 导出 | 导出为 JSON（含变量，敏感值打码）；导入前预览差异（新增/覆盖） |
| 详情 | 协议页签 | HTTP / TCP / Dubbo / SQL / WebSocket / MQ，空协议默认收起 |
| 详情 | 变量区 | 键值表格，敏感值可标记"加密"，展示为 `••••` |

**数据**：`environment` 表 + `env_var`（`is_secret`）；`GET /environments/{id}/probe` 返回逐 URL 结果；引用查询复用 S-9。

**验收**：删除被引用的环境时先弹"被 3 个计划使用"而不是直接 409；导出的 JSON 不含明文密钥；连通性测试对超时地址给出"连接超时（5s）"。

---

### 13.11 数据集

**现状**：`datasets.tsx` 的 `canUpdate` 只挡了删行按钮，单元格输入与"保存"对只读角色仍可点，点了才 403。

**改后线框**

```
┌ 数据集：登录参数                                        [保存 *] ┐
│ 只读：缺 api:dataset:update，以下内容不可修改                      │
├────┬──────────┬──────────┬──────────┬──────────────────────────┤
│ #  │ username │ password │ expected │ 操作                      │
│ 1  │ alice    │ ••••     │ 200      │ [插入行][复制行][删除行]   │
│ 2  │ bob      │ ••••     │ 401      │                          │
└────┴──────────┴──────────┴──────────┴──────────────────────────┘
```

**控件表**

| 状态 | 表现 |
|---|---|
| 无 `canUpdate` | 单元格渲染为文本（不是禁用输入框）；工具栏只剩"导出"；不出现"保存" |
| 有权限 | 单元格可编辑；修改后页头出现"未保存"标记，"保存"变 primary；离开走 P0-6 拦截 |
| 列名重复 / 空列名 | 保存前就地标红并给"第 3 列表头重复" |
| 行数 > 500 | 顶部提示"仅前 500 行参与数据驱动"，不静默截断 |

**数据**：`data_set` + `data_set_row`（JSON 行）；保存为整表替换（后端事务）。

**验收**：只读账号页面零可编辑控件；有权限改一格后离开弹确认；重复列名保存被拦。

---

### 13.12 ADB 用例

**改后线框**

```
┌ ADB 用例                              [批量执行][新建用例] ┐
│ 设备：[Pixel 6 (在线) ▾]  搜索[        ]                   │
│ ☐ 名称        设备        步骤数 最近结果 耗时   操作       │
│ ☐ 登录流程    Pixel 6     8     通过     12s    ⋯         │
└──────────────────────────────────────────────────────────┘
⋯ 菜单：打开 / 执行 / 复制 / 查看引用 / 删除
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 页头 | 设备选择器 | 只列在线设备；全部离线时执行按钮禁用并写"没有在线设备，执行前先在设备页连接" |
| 批量执行 | 批量执行 | 逐条入队，跳到执行详情（R-1）看进度 |
| 行 ⋯ | 执行 | 入队后 toast"已入队，结果在运行记录" |

**验收**：无在线设备时执行不可点且给出原因；批量执行 3 条后执行详情显示 3 行。

---

### 13.13 性能用例

**现状**：列表只取后端默认 50 条、无分页（P0-3）。

**改后线框**

```
┌ 性能用例                                      [新建压测] ┐
│ 搜索[        ]  状态▾                                   │
│ ☐ 名称        场景      并发  持续   报告数 状态  操作     │
│ ☐ 下单压测    下单主流程 50   5m     3      就绪  ⋯       │
│ 共 60 条    < 1 2 3 >  10 条/页                          │
└─────────────────────────────────────────────────────────┘
⋯ 菜单：打开 / 启动 / 复制 / 查看引用 / 删除
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 列表 | 分页 | `current/size`，页脚"共 N 条"来自服务端 total |
| 列 | 报告数 | 点数字跳性能报告列表并带 `perf_case_id` 筛选 |
| 编辑器 | 保存并执行 | 保存后立刻启动，跳执行详情 |
| 编辑器 | 引用场景 | 从场景生成压测草稿（F-12） |

**验收**：造 60 条能翻到第 2 页；搜索只在服务端 keyword 上生效；报告数点击后筛选正确。

---

### 13.14 系统设置与权限

**改后线框（系统设置二级导航）**

```
┌ 系统设置 ───────────────────────────────────────────────┐
│ 平台级：用户 | 工作空间 | 用户组与权限 | 资源池 | 系统参数  │
│        配额 | 授权 | 操作日志 | 插件                     │
│ 空间级：成员 | 服务集成 | 项目管理 | 环境 | 操作日志      │
└─────────────────────────────────────────────────────────┘
```

**用户组权限（F-17）线框**

```
┌ 用户组：测试组   成员 5   应用范围：项目                    ┐
│ 权限（按菜单分组勾选）                                      │
│ ▾ 测试跟踪   [✓]功能用例 [✓]评审 [✓]计划 [ ]报告           │
│ ▾ 接口测试   [✓]定义 [✓]用例 [ ]导入                       │
│ ▾ 系统设置   [ ]用户 [ ]资源池                             │
│ 全选/反选  ·  只读（= 全部 read）                            │
├────────────────────────────────────────────────────────────┤
│                                     [取消] [保存]          │
└────────────────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 导航 | 两个分组平铺 | 系统管理员一次点达；MEMBER 看不到平台级分组 |
| `/platform` | 索引页 | 保留，列出平台级入口并标注权限状态（有/缺） |
| 权限树 | 分组勾选 | 勾父级选中该组全部 read；写位单独列，不与 read 混 |
| 超管 | 编辑/删除 | 禁用并给原因"内置超级管理员不可修改" |

**验收**：MEMBER 侧栏无平台级分组；只读组命中"全 read 无写"；勾选保存后重新登录权限立即生效（无缓存残留）。

---

### 13.15 场景编辑器（24 种步骤的分组）

**现状**：画布/列表双视图、属性面板、离开拦截、403 与 404 分流都已是全仓标杆（`scene/SceneEditor.tsx`），问题只在**添加步骤的入口**——24 种 kind 平铺，新人不知道从哪加。

步骤全集（`scene/stepTypes.ts:14-19`）：`api_case / ui_case / adb_case / scenario / http_direct / sleep / loop / if / foreach / break / continue / script / extract / assert / set_var / group / sql_request / tcp_request / ws_request / ssh_request / mqtt_request / amqp_request / dubbo_request`。

**改后线框（只改左栏与添加菜单）**

```
┌ 场景：下单主流程        [保存] [运行] [预检 0] [自动布局] [快捷键 ?] ┐
│ ┌ 添加步骤 ▾ ──────┐ ┌──────── 画布 ────────┐ ┌ 属性（api_case）┐ │
│ │ 用例引用          │ │ ① 登录 ▸             │ │ 名称 [登录]      │ │
│ │  接口用例/UI/ADB  │ │ ② 下单 ▸             │ │ 引用 [选择用例]  │ │
│ │  子场景           │ │ ③ 断言 ▸             │ │ 失败继续 [✓]     │ │
│ │ 协议直连          │ │                      │ │ 超时 [30s]       │ │
│ │  HTTP/SQL/TCP/WS  │ │  （缺 ref 的节点带 ⚠）│ │ 变量映射 [ + ]   │ │
│ │  SSH/MQTT/AMQP/   │ │                      │ │                  │ │
│ │  Dubbo            │ │                      │ └──────────────────┘ │
│ │ 控制流            │ │                      │                      │
│ │  if/loop/foreach  │ │                      │                      │
│ │  break/continue/  │ │                      │                      │
│ │  group            │ │                      │                      │
│ │ 数据与断言        │ │                      │                      │
│ │  extract/assert/  │ │                      │                      │
│ │  set_var/sleep    │ │                      │                      │
│ │ 脚本              │ │                      │                      │
│ │  script           │ │                      │                      │
│ └───────────────────┘ └──────────────────────┘                      │
├─────────────────────────────────────────────────────────────────────┤
│ 调试抽屉：运行中 3/8 · 步骤 3 失败 · [看完整运行记录]                │
└─────────────────────────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 左栏 | 添加步骤（分组菜单） | 五组固定顺序；点组展开 kind；鼠标悬停给一句用途；最近用过的 3 个置顶 |
| 画布节点 | ⚠ 角标 | 缺 `ref` / 被禁用 / 未开放三类，角标颜色不同，悬停给原因 |
| 顶部 | 预检 N | 保存前跑本地校验（缺 ref、key 重复、深度 > 10、容器空），点开列出问题并可定位节点 |
| 顶部 | 快捷键 ? | 打开快捷键面板（添加/删除/复制/保存/运行/撤销） |
| 右栏 | 属性面板 | 按 kind 渲染：用例引用类给"选择用例"选择器；协议类给环境选择；容器类给条件；脚本类给编辑器 |
| 底栏 | 调试抽屉 | 只显示当前运行进度与失败步，点"看完整运行记录"跳执行详情（R-1） |

**数据**：`step_graph` 的 `nodes/layout`；`missing_ref` 由 `REF_REQUIRED_KINDS` 判定；预检结果只在前端算（与后端 `graph.py` 同口径）。

**流转**：点添加 → 选 kind → 节点落在画布中心并自动选中 → 右栏填必填 → 预检变 N → 保存（脏则提醒）→ 运行 → 底栏抽屉显示进度。

**验收**：24 种 kind 全部能从分组菜单添加；缺 ref 的 api_case 保存时被预检拦住并定位；新建场景 30 秒内能跑通"接口用例 + 断言"两个节点。

---

### 13.16 元素库

**改后线框**

```
┌ 元素库                                        [新建元素] [批量导入] ┐
│ 左树：默认模块 / 登录 / 下单        搜索[        ]                  │
│ ☐ 名称        定位类型  定位值            被引用  更新人  更新  操作 │
│ ☐ 登录按钮    css      #login-submit        3    我      12-12  ⋯   │
│ ☐ 验证码输入框 xpath    //input[@id='code']  0    我      12-11  ⋯   │
└────────────────────────────────────────────────────────────────────┘
⋯ 菜单：编辑 / 试用定位 / 查看引用 / 删除（红）
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 新建/编辑 | 定位类型 | css / xpath / text / id / 坐标；切换类型时给对应示例 |
| 行 ⋯ | 试用定位 | 在当前会话页面高亮命中元素；找不到直接说"未命中，检查页面是否已打开" |
| 行 ⋯ | 查看引用 | 列出引用该元素的 UI 用例（S-9） |
| 工具栏 | 批量导入 | 粘贴表格或上传 CSV，预览后导入，重复名给"跳过/覆盖"选择 |

**验收**：非法 XPath 保存时立即报错并指出位置；"试用定位"未命中给原因；删除被引用元素先提示引用数。

---

### 13.17 UI 套件

**改后线框**

```
┌ 套件：登录回归            失败策略 [继续 ▾]  [运行套件] ┐
│ 顺序  用例            等级  最近结果  耗时   操作        │
│ ⠿ 1   登录-短信验证码  P1    通过      12s    [移除]      │
│ ⠿ 2   登录-密码错误    P1    失败      8s     [移除]      │
│ [+ 添加用例]                                             │
└──────────────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 行首 ⠿ | 拖拽排序 | 顺序即时保存，失败回滚并提示 |
| 页头 | 失败策略 | 继续 / 终止后续；保存到套件 |
| 页头 | 运行套件 | 入队并跳执行详情（R-1），显示 N 条进度 |

**验收**：拖拽后刷新顺序不变；"终止"策略下第 1 条失败后其余显示"已跳过"而非"未执行"。

---

### 13.18 分析页

**改后线框**

```
┌ 分析  时间范围 [近 7 天 ▾]  计划 [全部 ▾]        [导出 CSV] ┐
│ ┌执行次数 19┐┌通过率 79%┐┌平均耗时 3.2s┐┌失败 TOP1 下单┐ │
│ 用例趋势（折线）        失败分布（按模块/按责任人）        │
└────────────────────────────────────────────────────────────┘
```

**控件表**：时间范围与计划筛选联动三张图；导出 CSV 只导当前筛选；空数据显示"这个范围内没有执行"而不是 0。

**验收**：切换时间范围三张图同步刷新；无数据时数字区画 `—`。

---

### 13.19 文件管理

**改后线框**

```
┌ 文件管理                              [上传文件] [新建文件夹] ┐
│ 左树：我的文件 / 所有文件 / 默认模块                          │
│ ☐ 名称            类型  大小   路径        被引用 更新人 操作  │
│ ☐ 回归数据.csv    csv   12KB   /默认模块   2     我     ⋯     │
└──────────────────────────────────────────────────────────────┘
批量：删除 / 下载 / 移动
```

**控件表**：上传 ≤50MB 并显示进度；被引用数点击列出引用对象；批量下载打 zip；删除被引用文件先提示。

**验收**：上传超限给出上限说明；批量下载得到 zip 且文件名保持原名。

---

### 13.20 运行记录（可见性收口）

**改后线框**

```
┌ 运行记录   [自动刷新 ✓ 5s]  类型▾ 状态▾ 触发▾  搜索[   ]  [刷新] ┐
│ ☐ 对象          类型  状态    开始    耗时   触发  批次       操作 │
│ ☐ 下单主流程    场景  运行中  14:02   —      手动  #b12 3/8  ⋯    │
│ ☐ 登录用例      接口  通过    13:58   120ms  计划  #b11      ⋯    │
└──────────────────────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 页头 | 自动刷新 | 默认开，5s；有 `running/queued` 才请求，全终态自动暂停（省请求） |
| 列 | 批次 | 点进该批执行详情（R-1）；单条执行显示 `—` |
| 行 ⋯ | 看报告 / 重跑 / 停止 | 停止只对 `running/queued` 出现 |

**验收**：启动一条场景后不点刷新也能在 5 秒内看到状态变化；全终态后 Network 无轮询；点批次能看到同批其余 run。

---

### 13.21 接口用例页（单接口内的用例）

**现状**：页签数字用行数冒充总数（`api.tsx:1948-1951`），列表固定取 50 条且没有加载更多（`CaseList.tsx:344-350`），`next_cursor` 只在"全选"路径被消费。

**改后线框**

```
┌ 接口：登录  POST /login  版本 v1.0 ─────────────────────────────┐
│ 页签：接口定义 | 用例(60) | 变更记录                              │
├─────────────────────────────────────────────────────────────────┤
│ [搜索用例名/标签]  [等级▾] [最近结果▾]        [新建用例] [批量执行] │
│ ☐ 名称            等级 数据集   最近结果 耗时   操作              │
│ ☐ 登录成功         P0   登录参数 通过     120ms  ⋯                │
│ ☐ 密码错误         P1   —        失败     90ms   ⋯                │
│ 共 60 条   < 1 2 3 >  20 条/页                                   │
└─────────────────────────────────────────────────────────────────┘
⋯ 菜单：打开 / 执行 / 复制 / 查看引用 / 删除
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 页签数字 | `用例(60)` | 读服务端 `total`；拿不到 total 时只写"用例"不带数字 |
| 列表 | 分页 | `current/size`；切换页签保留筛选（存 URL query） |
| 行 ⋯ | 执行 | 同步执行（现有语义），执行中按钮转圈并禁用本行其他操作 |
| 行 ⋯ | 查看引用 | 该用例被哪些计划/场景引用（S-9） |
| 用例抽屉 | 断言表 | 类型用中文 label（对齐 `AssertionEditor` 词表，见 C-2） |

**数据**：`GET /apis/{api_id}/cases?current=&size=&keyword=` 返回 `items/total`；删掉 cursor 路径避免两套分页并存。

**验收**：60 条用例显示"用例(60)"并能翻到第 2 页；搜第 51 条的名字能命中；后端未给 total 时不出现数字。

---

### 13.22 ADB 设备页

**改后线框**

```
┌ ADB 设备                          [发现设备] [批量自检] ┐
│ ☐ 序列号      型号     系统    连接方式  状态   最近自检  操作 │
│ ☐ 3f2a…       Pixel 6  Android  USB     在线   12-12  ⋯    │
│ ☐ 9b1c…       Mate 40  Harmony  WiFi    离线   —      ⋯    │
└──────────────────────────────────────────────────────────┘
⋯ 菜单：连接 / 断开 / 自检 / 查看引用 / 移除
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 页头 | 发现设备 | 打开发现页并扫描，结果可一键加入 |
| 行 ⋯ | 自检 | 跑 uiautomator2 握手 + 截一张图，失败给具体阶段（授权/端口/驱动） |
| 行 ⋯ | 移除 | 二次确认；被用例引用时先提示引用数 |
| 离线设备 | 行内操作 | "连接"为主操作，其余禁用并给原因 |

**验收**：离线设备不会出现在用例的设备选择器里；自检失败能指出卡在"设备未授权"还是"端口未转发"。

---

### 13.23 版本视图

**现状**：`versionView.tsx` 是"按版本过滤的资产清单"，没有"两个版本比什么"。

**改后线框**

```
┌ 版本对比   基线 [v1.0.0 ▾]  →  对比 [v1.1.0 ▾]     [只看差异 ✓] ┐
│ 资产      新增   删除   修改   合计                              │
│ 接口定义   12     3      5      20                               │
│ 接口用例    4     0      2       6                               │
│ 功能用例    8     1      3      12                               │
├──────────────────────────────────────────────────────────────────┤
│ 差异明细：类型 | 名称 | 变更 | 变更人 | 时间 | [打开]             │
└──────────────────────────────────────────────────────────────────┘
```

**控件表**：基线/对比两个下拉；"只看差异"开关；明细行可打开对应资产；导出差异 CSV。

**数据**：先按 `version_id` 过滤资产清单做集合差（**不改表**）；"字段级变更"依赖变更历史（objectchange 扩面，S-4 邻域），未扩面前"修改"列显示"—"而不是 0。

**验收**：两个版本新增/删除数与实际清单一致；能力不足的列画 `—` 并在表头 tooltip 说明。

---

### 13.24 通知中心与渠道

**现状**：`notify/hooks.py:60-67` 只处理 `trigger=schedule` 的终态，手工执行与计划执行不通知。

**改后线框（渠道设置：事件 × 渠道矩阵）**

```
┌ 通知设置                                           [保存] ┐
│ 事件                     站内  邮件  Webhook  企业微信   │
│ 执行失败（计划/手工）     ✓     ✓     ✓        ✓        │
│ 执行完成                  ✓     —     —        —        │
│ 缺陷指派给我              ✓     ✓     —        —        │
│ 评审邀请                  ✓     —     —        —        │
│ 报告分享                  ✓     —     —        —        │
└─────────────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 矩阵 | 单元格勾选 | 保存写 `notify_subscription(event, channel)`；未配置时用项目默认 |
| 渠道页 | Webhook | 提供"发送测试消息"；失败显示 HTTP 状态与响应前 200 字 |
| 收件箱 | 未读/全部 | 支持批量已读；点击跳对应对象 |

**数据**：`notify_event` 枚举（run_failed / run_completed / defect_assigned / review_invited / report_shared）；hook 从"只认 schedule"改为"认 run 终态 + 事件类型"，见 S-7。

**验收**：手工执行一条失败用例能收到站内信；关掉"执行完成"后不再收到该事件；Webhook 测试失败能看到状态码。

---

### 13.25 调试面板（请求 / 响应 / 断言）

**现状**：断言类型直接渲染 `a.type`（`api/DebugPanel.tsx:181`），UI 侧同样（`ui/CaseDebugPanel.tsx:183-191`），用户看到 `status_code`、`json_path_equals`。

**改后线框**

```
┌ 调试结果  通过 3 / 失败 1   耗时 320ms   大小 1.2KB   [复制 cURL] [重发] ┐
│ ┌ 请求 ───────────────┐ ┌ 响应 ────────────────────────────────┐ │
│ │ POST /login         │ │ 200 OK  120ms                        │ │
│ │ Headers / Body 页签  │ │ Body（JSON 折叠）                     │ │
│ └─────────────────────┘ └──────────────────────────────────────┘ │
│ 断言                                                                │
│ ✓ 状态码等于 200          期望 200  实际 200                        │
│ ✗ JSON 路径 $.token 等于… 期望 有值 实际 null                       │
│ 提取器：token = $.token（未提取到）                                  │
└─────────────────────────────────────────────────────────────────────┘
```

**控件表**：复制 cURL（带环境变量替换后的真实地址，敏感头打码）；重发（保留当前编辑值）；断言行点击展开实际值全文；"保存为用例"把调试内容落成新用例。

**验收**：断言类型全部显示中文；复制出的 cURL 能直接在终端执行；失败断言能一眼看出期望/实际。

---

### 13.26 新手引导

**改后线框（右下角浮层，可收起）**

```
┌ 新手旅程 3/5 ─────────────────┐
│ ✓ 建一个项目                   │
│ ✓ 配一个环境（填域名即可）      │
│ ✓ 导入接口（Swagger/粘贴）      │
│ ○ 建第一条用例  [去创建]        │
│ ○ 跑一次看报告  [去执行]        │
└───────────────────────────────┘
```

**控件表**：五步按**资产计数自动打勾**（不靠点击记状态）；每步一个直达按钮；全部完成自动消失；可从帮助菜单重新打开。

**数据**：读项目内 `projects/environments/apis/cases/runs` 计数，不新增表；状态只存 `localStorage`（按项目 id 分键）。

**验收**：导入接口后第 3 步自动变 ✓；换项目进度独立；完成后不再出现，帮助菜单能重新打开。

---

### 13.27 项目列表与项目设置

**现状**：项目列表用 keyset 没有全库计数（`projects.tsx:330` 页头直接写"keyset 取数"）；`projects.tsx:288-299` 已区分"没取到 ≠ 没有项目"，这条要保持。

**改后线框（项目列表）**

```
┌ 项目                                    [新建项目] ┐
│ [搜索项目名]                                        │
│ ☐ 名称      成员  接口  用例  最近执行   更新时间  操作 │
│ ☐ 演示商城  3     3     3     12-12     12-12    ⋯   │
│ 已加载 20 个，还有更多  [加载更多]                   │
└────────────────────────────────────────────────────┘
⋯ 菜单：打开 / 项目设置 / 删除（红，需输入项目名确认）
```

**改后线框（项目设置，二级页签）**

```
┌ 项目：演示商城 ─────────────────────────────────────────┐
│ 页签：基本信息 | 成员 | 环境 | 版本 | 文件 | 模板 | 通知 | 应用 │
├─────────────────────────────────────────────────────────┤
│ 基本信息：名称* 描述 管理员 创建时间（只读）  [保存]      │
│ 成员：ID | 姓名 | 邮箱 | 角色 | 操作        [添加成员]    │
│ 应用：开关列表（报告保留期 / 分享有效期 / 公共库 / 自定义ID）│
└─────────────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 列表页脚 | 加载更多 | keyset 续页；**不显示"共 N 条"**（没有全库计数），改"已加载 N 个" |
| 行 ⋯ | 删除 | 必须输入项目名才可提交；提示"将删除 X 条用例、Y 个计划" |
| 设置-成员 | 角色 | 项目管理员 / 成员 / 只读；改角色即时生效 |
| 设置-应用 | 报告保留期 | 天数选择；说明"到期自动清理，不可恢复" |
| 设置-基本信息 | 名称 | 重名时行内报错，不弹 toast |

**数据**：`GET /projects?cursor=`（keyset 保持）；`GET /projects/{id}/stats` 供行内资产数；设置页复用现有 9 个子资源接口。

**验收**：30 个项目能一直加载到底；`/projects` 失败出现"没取到 + 重试"；删除项目不输名字无法提交。

---

### 13.28 平台治理

**现状**：`platformGovernance.tsx:17-23` 无权限门，非管理员看到 11 格、10 格写"仅系统管理员可管理"（D-5）。

**改后线框**

```
┌ 平台治理  仅系统管理员可见 ────────────────────────────┐
│ 平台级                                                  │
│ ┌用户┐┌工作空间┐┌用户组与权限┐┌资源池┐┌系统参数┐        │
│ └────┘└────────┘└───────────┘└──────┘└────────┘        │
│ ┌配额┐┌授权┐┌操作日志┐┌插件┐                            │
│ 空间级                                                  │
│ ┌成员┐┌服务集成┐┌项目管理┐┌环境┐                        │
└─────────────────────────────────────────────────────────┘
```

**控件表**：卡片显示"可进入 / 缺权限"两态；缺权限的卡片说明缺哪个权限位而不是"仅管理员"；非管理员整页 `locked`。

**数据**：`PLATFORM_ENTRIES` 按 `is_system_admin` + 读权限过滤；`/platform` 保留为索引。

**验收**：MEMBER 直访 `/platform` 得到一句人话；管理员所有卡片可点；缺权限卡片说明具体权限。

---

### 13.29 系统仪表盘

**改后线框**

```
┌ 系统仪表盘   时间范围 [近 24h ▾]            [导出] ┐
│ ┌执行中 2┐┌排队 0┐┌24h 失败 3┐┌平均耗时 2.8s┐    │
│ 队列健康：worker 3 在线 · 积压 0 · 最长等待 12s   │
│ 定时任务：12 个 · 近 24h 失败 1  [看失败]         │
│ 慢步骤 TOP5：接口名 | P95 | 次数 | [看运行]        │
└──────────────────────────────────────────────────┘
```

**控件表**：失败数可点进筛选后的运行记录；慢步骤点进该 run；空数据画 `—`；无 `platform:read` 整页 locked。

**数据**：`GET /system/dashboard?range=24h` 一次返回四块；worker 数与积压从队列后端读。

**验收**：停掉一个 worker 后"在线数"变化；慢步骤 TOP5 与运行记录一致。

---

### 13.30 任务中心

**现状**：页头写"数据来自 run_record 与 Celery 实际队列"（`taskCenter.tsx:618-619`），工程话；四个分段没有统一计数。

**改后线框**

```
┌ 任务中心                                   [全部停止] ┐
│ 进行中 2 │ 排队 0 │ 近 24h 失败 3 │ 定时 12  （页签带计数）│
├──────────────────────────────────────────────────────┤
│ 对象        类型  状态   开始   耗时 触发 批次    操作   │
│ 下单主流程  场景  运行中 14:02  —    手动 #b12  ⋯        │
└──────────────────────────────────────────────────────┘
⋯ 菜单：看批次 / 看报告 / 停止（仅运行中）/ 重跑
```

**控件表**：页签计数与列表同源；"全部停止"需确认并说明影响条数；重跑单条走同配置。

**数据**：`GET /tasks/summary` 与 `GET /tasks?status=` 共用筛选函数。

**验收**：页签数字与列表条数一致；停止后状态变 `stopped` 不是直接消失。

---

### 13.31 公共用例库

**现状**：单条删除直接调 `deleteLibrary`（`publicCases.tsx:392-400`），批量删除反而有确认（`:352-371`）。

**改后线框**

```
┌ 公共用例库                          [新建库] ┐
│ 库：登录规范（12 条 · 授权 3 人）  [授权]     │
│ ☐ 用例名称        来源用例     同步时间  操作  │
│ ☐ 短信验证码必填  演示商城/…   12-10    ⋯     │
└──────────────────────────────────────────────┘
⋯ 菜单：查看 / 跳来源用例 / 移除（红，需确认）
```

**控件表**：单条删除补 `Modal.confirm`（文案与批量一致："库内快照与授权将一并删除，不可恢复"）；"跳来源用例"在原用例被删时显示"来源已删除"；授权支持按人/按用户组。

**验收**：单条删除必过一次确认；取消后请求数为 0；来源用例删除后仍能看到快照并标注。

---

### 13.32 全局搜索

**现状**：只覆盖 8 类资产（`search/services.py:62`），缺陷、功能用例、计划、评审、报告都搜不到；Ctrl+K 搜不到缺陷编号。

**改后线框**

```
┌ 搜索   [缺陷 1024                ]  Esc 关闭 ┐
│ 缺陷（2）                                    │
│  1024  下单接口 500            P0 新建        │
│  1023  登录超时                P1 处理中      │
│ 用例（1）                                    │
│  登录-短信验证码               P1             │
│ 最近访问：报告 生产回归-12/12 · 计划 回归      │
└──────────────────────────────────────────────┘
```

**控件表**：`↑↓` 选择、`Enter` 打开、分组空态不显示空组；范围筛选（全部/当前项目）；"最近访问"存本地。

**数据**：`GET /search?q=` 扩到 12 类：接口、接口用例、场景、UI 用例、ADB 用例、性能用例、功能用例、缺陷、计划、评审、报告、公共库；每类最多 5 条 + 总数。

**验收**：搜缺陷编号能命中；跨项目结果标注项目名；无结果时显示"没找到，试试编号或更短的关键词"。

---

### 13.33 接口首页

**现状**：页头写"缺少 workbench:read 权限位"这类工程话（`apiHome.tsx:238`），缺权限判断本身是对的（`:72-79`）。

**改后线框**

```
┌ 接口测试 ─────────────────────────────────────────────┐
│ ┌接口 231┐┌用例 60┐┌近 7 天通过率 79%┐┌同步源 1 个正常┐ │
│ └────────┘└───────┘└─────────────────┘└───────────────┘ │
│ 最近执行（本项目）                        [全部运行记录 →] │
│  14:02 登录用例 接口 通过 120ms [报告]                   │
│ 快捷入口：[导入接口] [新建用例] [配同步源]                │
└─────────────────────────────────────────────────────────┘
```

**控件表**：卡片可点（接口→接口列表、用例→用例列表、通过率→失败筛选、同步源→同步源页）；同步源卡片在失败时红点并给"重试同步"；快捷入口按权限渲染。

**数据**：`GET /api/home?project_id=` 一次返回四段；通过率分母为 0 画 `—`。

**验收**：四张卡的数字与对应列表首屏条数一致；分母 0 不画 `0%`。

---

### 13.34 性能首页

**改后线框**

```
┌ 性能测试 ───────────────────────────────────────────┐
│ ┌用例 12┐┌近 7 天压测 5 次┐┌最近报告 P95 320ms┐        │
│ └───────┘└─────────────────┘└──────────────────┘        │
│ 引擎：就绪（worker 3）   [去启动最近用例]                 │
│ 最近报告：名称 | 时间 | 并发 | P95 | 错误率 | [打开]      │
└─────────────────────────────────────────────────────────┘
```

**控件表**：引擎未就绪时"去启动"禁用并写原因；报告行点开进性能报告详情；无报告整块画"还没有压测报告"并给"新建压测"。

**验收**：无报告时 P95 卡画 `—`；引擎离线时启动按钮禁用且给出"worker 未连接"。

---

### 13.35 项目首页

**现状**：`projectHome.tsx:189` 用一行小字写"缺少 workbench:read 权限位"。

**改后线框**

```
┌ 演示商城  [切换项目 ▾]                                  ┐
│ ┌成员 3┐┌接口 3┐┌用例 3┐┌最近执行 12-12 14:02┐          │
│ 待我处理：执行中 1 · 待我执行 2 · 待我评审 0             │
│ 快速开始：[建用例] [建计划] [跑一次] [邀成员]             │
└─────────────────────────────────────────────────────────┘
```

**控件表**：缺 `workbench:read` 时把"待我处理"整块换成 `locked` 空态，而不是页头一行小字；快速入口只渲染有权限的。

**验收**：无权限账号看到整块 locked 且说明缺哪个权限；有权限时四卡与列表同源。

---

### 13.36 同步源

**改后线框（列表 + 预览）**

```
┌ 同步源                                   [新建同步源] ┐
│ 名称        类型     地址              上次同步   状态 操作 │
│ KBook 接口  Swagger  http://…/v3/api  12-12 成功  ⋯     │
└────────────────────────────────────────────────────────┘
┌ 同步预览：KBook 接口 ──────────────────────────────────┐
│ 新增 12 · 更新 3 · 删除 1（删除项默认不勾选）            │
│ ☐ 新增 POST /order    ☐ 更新 GET /book/{id}            │
│ ☑ 删除 GET /legacy                                    │
├───────────────────────────────────────────────────────┤
│                              [取消] [确认同步 15 项]    │
└───────────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 行 ⋯ | 立即同步 | 同步中按钮转圈并禁用重复点击；结束后 toast 给三数与耗时 |
| 行 ⋯ | 删除 | 提示"已同步的 231 个接口不会被删除"（避免误解） |
| 预览 | 删除项 | 默认不勾选；勾选需二次确认"会删除接口与其用例" |
| 预览 | 确认同步 | 提交后才写库；失败按批回滚并列出失败条目 |

**数据**：`sync_source`、`sync_run`；`GET /sync-sources/{id}/preview` 返回三类差异；`POST /sync-sources/{id}/apply {add[],update[],delete[]}`。

**验收**：预览三数与实际变化一致；不勾删除时库里接口数不减；同步失败能指出哪一条导致失败。

---

### 13.37 Pilot 试验台

**现状**：报告页已有"让 Pilot 总结失败原因"的草稿生成（`agent/runPilotContext.ts`），但草稿来源、截断规则在界面上不可见；消息上限 20000 字（`backend/app/modules/agent/routes.py:33`）。

**改后线框**

```
┌ Pilot 试验台 ─────────────────────────────────────────────┐
│ 会话：今天 14:10 生产回归失败排查 ▾                        │
│ ┌ 上下文（只读）────────┐ ┌ 对话 ──────────────────────┐ │
│ │ 项目 演示商城          │ │ 你：报告「生产回归-12/12」3 个 │ │
│ │ 报告 生产回归-12/12    │ │ 失败步如下…（草稿可编辑）      │ │
│ │ 失败步 3（已列 3/8）   │ │ Pilot：先看 #2 断言…          │ │
│ │ 附件 2（截图）         │ │                              │ │
│ └───────────────────────┘ └──────────────────────────────┘ │
│ [从报告生成草稿] [清空上下文]   输入框…            [发送]   │
└────────────────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 左栏 | 上下文面板 | 列出草稿引用的对象（报告/步骤/附件），可点开原对象 |
| 输入框 | 从报告生成草稿 | 复用 `buildRunPilotDraft`；超过 8 个失败步时写"已列 3/8，其余未附" |
| 发送 | 超长处理 | 超过 20000 字先提示"将截断到 2 万字"，不静默截断 |
| 会话 | 清空上下文 | 只清上下文，保留对话历史 |

**验收**：草稿里能看出"来自哪份报告、哪几步"；超长时给出截断提示；上下文里的报告可点开。

---

### 13.38 域首页的统一规则（收口）

接口首页、UI 首页、ADB 首页、性能首页、项目首页按同一模板：**四张数字卡 + 最近执行列表 + 按权限渲染的快捷入口**。数字卡的口径统一为：

| 卡 | 口径 |
|---|---|
| 资产数 | 服务端 total；未取到画 `—` |
| 近 7 天通过率 | 分母为 0 画 `—` |
| 最近执行 | 取终态最新一条；运行中显示"运行中"不显示结果 |
| 状态类 | 有失败时给可点红点，点了落到筛选后的列表 |

**验收**：五个首页的卡片位置、字号、间距一致；任一卡片点击都落到带筛选的列表首屏。

---

### 13.39 ADB 发现页与设备平台

**改后线框（发现页）**

```
┌ ADB 设备发现                       [刷新 USB] [扫描网段] ┐
│ 网段 [192.168.1.0/24]   扫描中 3/254 ███░░  [停止]        │
│ ☐ 序列号    来源   型号    状态      操作                 │
│ ☐ 3f2a…     USB    Pixel 6 可加入    [加入]               │
│ ☐ 9b1c…     网络   Mate 40 已加入    —                    │
└──────────────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 页头 | 扫描网段 | 10 秒超时；边扫边出行；可停止 |
| 行 | 加入 | 加入后该行变"已加入"并禁用；批量"全部加入" |
| 空结果 | 提示 | 列出三种常见原因（未开 USB 调试 / 网段不通 / 端口未转发），不是一句"未发现设备" |

**设备平台页**（已有权限门 `adbPlatform.tsx:229-234`）：缺 `adb:device:read` 时整块 locked，读不到就写"缺 adb:device:read 权限，刷新不会改变结论"。

**验收**：扫描不到设备时给出三种原因；已加入设备不会重复入列；离线设备在用例页不可选。

---

### 13.40 API Mock

**改后线框**

```
┌ API Mock                                    [新建规则] ┐
│ 路径            方法  状态码  延时   命中次数  启用  操作 │
│ /order           POST  200     0ms    128      ✓     ⋯    │
│ /login           POST  500     200ms  3        ○     ⋯    │
└─────────────────────────────────────────────────────────┘
⋯ 菜单：编辑 / 试打一次 / 复制 cURL / 删除
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 列表 | 启用开关 | 即时生效；关闭后请求回真实环境（toast 说明） |
| 行 ⋯ | 试打一次 | 发一次请求并显示"命中规则 #12 / 未命中" |
| 编辑 | 匹配条件 | 路径 + 方法 + 可选 header/body 条件；不填即全匹配 |
| 编辑 | 响应 | 状态码、头、body（JSON 校验）、延时 |

**数据**：`mock_rule`（path/method/match/status/headers/body/delay/enabled/hit_count）。

**验收**：关掉规则后同一请求打到真实后端；命中次数每次 +1；JSON 非法时保存被拦。

---

### 13.41 共享链接页（只读）

**改后线框**

```
┌ 生产回归-12/12       只读分享 · 有效期至 2026-12-19  ┐
│ 概览：总数 33 / 完成率 100% / 通过率 62%             │
│ 失败用例 12（只读，不显示内部链接与成员信息）          │
└──────────────────────────────────────────────────────┘
```

**控件表**：无任何编辑与跳转（点用例名不跳内部页）；过期/撤销显示"链接已失效，请联系分享人"；设了密码先出输入框，错误三次提示联系分享人。

**数据**：`share_link(token, scope, expires_at, password_hash, revoked_at)`；服务端校验有效期与密码，前端只展示。

**验收**：过期后打开给明确文案；分享页不出现参与者姓名与内部 URL；撤销后立即失效。

---

### 13.42 登录与找回

**改后线框**

```
┌ TestPilot ─────────────────┐   ┌ 找回密码 ─────────────┐
│ 账号 [            ]        │   │ 1 输入账号 → 2 验证 → 3 改密 │
│ 密码 [            ]        │   │ [发送验证码] [下一步]        │
│ [ ] 记住我    忘记密码？    │   └────────────────────────┘
│ [登录]                     │
│ 或使用 SSO（按配置显示）     │
└────────────────────────────┘
```

**控件表**：连续 5 次失败锁定 5 分钟并显示剩余时间；账号不存在与密码错误**同一句**"账号或密码不正确"；找回流程三步，改密成功后跳登录并提示"用新密码登录"。

**验收**：锁定期间正确密码也进不去并显示倒计时；错误提示不泄露账号是否存在。

---

### 13.43 审计日志

**改后线框**

```
┌ 操作日志   时间[起-止] 操作人[ ] 类型▾ 对象[ ]  [查询][重置] ┐
│ 时间        操作人  动作      对象            项目   详情      │
│ 12-12 14:02 我      更新用例  登录-短信验证码  演示   查看      │
└──────────────────────────────────────────────────────────────┘
详情抽屉：字段级 diff
  name:  登录-短信验证码 → 登录-短信验证码（必填）
  等级:  P1 → P0
```

**控件表**：只读，无编辑/删除；"查看"打开 diff 抽屉；导出 CSV 只导当前筛选；无权限整页 locked。

**数据**：`audit_log`（who/what/when/subject/before/after）；用例/计划/需求的 diff 依赖 `objectchange` 扩面（S-4 邻域），未扩面前"查看"显示"该对象未开启字段级记录"。

**验收**：改一个用例名称后能查到字段级 before/after；导出 CSV 行数与列表一致。

---

### 13.44 模型配置

**改后线框**

```
┌ 模型配置                                    [新增供应商] ┐
│ 供应商     模型            状态    本月调用  操作          │
│ OpenAI     gpt-x            已连接  1,204     ⋯           │
│ 兼容接口   qwen-max         未连接  —        ⋯           │
└──────────────────────────────────────────────────────────┘
⋯ 菜单：编辑 / 测试连接 / 设为默认 / 删除
```

**控件表**：密钥**只写不读**（保存后显示 `sk-****`，不回显）；"测试连接"给状态码与耗时，失败带原因；超时与最大并发可配；被 Pilot 使用时在行内标"默认"。

**验收**：保存密钥后刷新不再回显明文；测试连接失败能区分 401 / 超时 / DNS；删除默认供应商前提示"先设另一个为默认"。

---

### 13.45 插件与 MCP

**改后线框**

```
┌ 插件                                        [上传插件] ┐
│ 名称        版本   状态    更新人  操作                  │
│ ui-helper   1.2.0  已启用  我      ⋯                    │
├─────────────────────────────────────────────────────────┤
│ MCP 服务器                                  [新增服务器] │
│ 名称    传输     工具数  状态      操作                  │
│ files   stdio     6      已连接    ⋯                    │
└─────────────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 插件 | 启用/禁用 | 即时生效；禁用后依赖它的技能变灰并说明 |
| 插件 | 上传 | 校验版本与依赖，失败列出缺哪个依赖 |
| MCP | 新增 | 传输方式 stdio / SSE；填启动命令或 URL |
| MCP | 测试 | 握手失败显示日志前 20 行与错误类型 |
| MCP | 工具列表 | 展开显示工具名与描述，便于判断该不该启用 |

**验收**：禁用插件后相关技能不可调用；MCP 握手失败给出可读日志；工具数变化后列表自动刷新。

---

### 13.46 接口导入向导

**现状**：三步向导，`onCancel` 直接 `reset()`（`api/ImportWizard.tsx:195`），已粘贴的文档与逐条跳过决定一起清空（P0-6）。

**改后线框**

```
┌ 导入接口 ───────────────────────────────────── ①上传 ②预览 ③确认 ┐
│ 来源：[Swagger URL] [文件] [Postman] [粘贴文本]                  │
│ 地址 [https://…/v3/api-docs        ]  [读取]                     │
├──────────────────────────────────────────────────────────────────┤
│ 预览：新增 231 · 更新 12 · 跳过 3    冲突策略 [覆盖 ▾]  [全选]     │
│ ☐ 方法  路径            状态   备注                              │
│ ☐ POST  /order          新增   —                                 │
│ ☐ GET   /book/{id}      更新   字段 +2                           │
│ ☐ DELETE /legacy        跳过   已手动删除过                       │
├──────────────────────────────────────────────────────────────────┤
│ [上一步] [保存草稿]                                 [下一步]      │
└──────────────────────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 步骤 1 | 读取 | 失败分四类：地址不可达 / 非 OpenAPI / 鉴权失败 / 解析错误，各自给下一步建议 |
| 步骤 2 | 冲突策略 | 覆盖 / 跳过 / 手动逐条；默认跳过 |
| 步骤 2 | 逐条勾选 | 取消勾选即跳过该条；"全选/反选"只影响当前筛选 |
| 底部 | 保存草稿 | 存 `localStorage`（按项目分键），下次进来可恢复 |
| 关闭 | `Esc` / 点遮罩 | 脏则二次确认"已读取的 231 条会丢失，可先保存草稿" |

**数据**：`POST /apis/import/preview`（返回三类差异 + 字段级 diff 数）；`POST /apis/import/apply {add[],update[],skip[]}`。

**验收**：导入 231 条后 toast"新增 231，跳过 3"；中途关闭出现确认；草稿恢复后勾选状态不丢。

---

### 13.47 缺陷导入向导

**现状**：后端导入是"全有或全无"，失败返回带 Excel 行号的 `details.errors`（`defect/routes.py:167-246`），前端逐行展示（`defects.tsx:639-674`）。

**改后线框**

```
┌ 导入缺陷 ───────────────────────────────────── [下载模板] ┐
│ [选择文件] regression.xlsx   ≤5MB, 支持自定义字段           │
├────────────────────────────────────────────────────────────┤
│ 校验未通过（3 处），本次不会导入任何数据                     │
│ 行  列        原因                                          │
│ 5   严重程度  "高" 不是有效值（P0/P1/P2/P3）                 │
│ 7   处理人    "张三" 不是项目成员                             │
│ 9   标题      不能为空                                       │
├────────────────────────────────────────────────────────────┤
│                                  [取消] [修正后重新上传]     │
└────────────────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 页头 | 下载模板 | 模板含固定列 + 当前项目自定义字段；带一页填写说明 |
| 校验失败 | 错误表 | 行号 + 列名 + 中文原因；点行号高亮对应行（能定位） |
| 校验通过 | 确认 | 显示"将导入 42 条"，确认后一次性入库 |
| 文件 | 大小/类型 | 超 5MB 或非 xlsx 立即拦下并说明 |

**验收**：任一错误存在时**一条都不入库**；错误信息能指到行与列；修完重传后成功导入 42 条。

---

### 13.48 场景列表

**改后线框**

```
┌ 场景                                      [新建场景] ┐
│ [搜索名称] [版本▾] [最近结果▾]  批量：添加到计划 / 创建压测 / 删除 │
│ ☐ 名称        版本  步骤数 最近结果 通过率 更新   操作    │
│ ☐ 下单主流程  v1.0  8      失败     67%    12-12  ⋯      │
│ 共 24 条   < 1 2 3 >                                    │
└─────────────────────────────────────────────────────────┘
⋯ 菜单：打开 / 执行 / 复制 / 查看引用 / 删除
```

**控件表**：批量"添加到计划"走 F-11 的 `PlanPickerModal`（选环境 + 计划表）；"创建压测"用选中场景生成压测草稿（F-12）；"步骤数"取自 `step_graph.nodes` 长度；通过率分母 0 画 `—`。

**验收**：勾 5 个场景加入计划，计划详情出现 5 条；压测草稿打开时已带场景且可保存；分页总数准确。

---

### 13.49 ADB 用例详情

**改后线框**

```
┌ ← 返回  登录流程   [保存] [执行] [⋯]                     ┐
│ ┌ 步骤 ────────────┐ ┌ 属性 ─────────────────────────┐ │
│ │ 1 启动应用        │ │ 设备 [Pixel 6 (在线) ▾]        │ │
│ │ 2 点击"登录"      │ │ 每步超时 [10s]                 │ │
│ │ 3 断言"我的"可见   │ │ 失败截图 [✓]                   │ │
│ └──────────────────┘ └───────────────────────────────┘ │
│ 最近一次：失败 · 3.2s · 步骤 3 · [看报告]                 │
└─────────────────────────────────────────────────────────┘
```

**控件表**：有未保存修改时点"执行"先提示"先保存再执行"；设备下拉只列在线设备；执行后跳执行详情（R-1）并高亮本条；"最近一次"取该用例最新终态 run。

**验收**：未保存执行出现保存提示；无在线设备时执行禁用并给原因；执行后能在运行记录里看到同一条。

---

### 13.50 性能报告详情

**改后线框**

```
┌ 下单压测 · 12-12 14:02   [对比上次 ▾] [导出 CSV] [导出 PNG] ┐
│ 并发 50 · 时长 5m · 总请求 18,000 · 错误率 0.8%             │
│ P95 320ms · P99 890ms · 吞吐 60 req/s                       │
│ ┌ TPS 曲线 ┐┌ 响应时间曲线 ┐┌ 错误率曲线 ┐                  │
│ 与上次对比：P95 -40ms（好） · 错误率 +0.6%（差）             │
└─────────────────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 页头 | 对比上次 | 选同用例的任一份历史报告；无历史时写"没有可对比的报告" |
| 曲线 | 悬停 | 显示时间点与数值（TPS/RT/错误率三线共用时间轴） |
| 指标 | 缺失值 | 采样不足画 `—`，不画 0 |
| 导出 | PNG / CSV | PNG 导当前视口；CSV 导明细（时间点 + 三指标） |

**验收**：无历史报告时对比区写"没有可对比的报告"；对比差值带"好/差"标签且颜色一致；导出 CSV 行数与采样点数一致。

---

### 13.51 帮助与快捷键面板

**改后线框（右下角 `?`，任意页面可开）**

```
┌ 帮助 ───────────────────────────────────────────┐
│ 搜索 [                ]        版本 v0.9.3        │
│ 当前页面可用快捷键                                │
│  Ctrl+S   保存          Ctrl+Enter  运行/提交     │
│  ?        打开帮助      Esc         关闭          │
│ 更多：新建用例 → /functional-cases?create=1       │
│       看执行进度 → /runs                          │
│ 新手旅程 3/5  [继续]                              │
└───────────────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 右下 `?` | 打开面板 | 记住上次位置；`?` 再按一次关闭 |
| 面板 | 快捷键表 | **按当前页面过滤**：场景编辑器显示节点快捷键，列表页只显示搜索/新建 |
| 面板 | 搜索 | 搜命令名与快捷键（"保存"或 "ctrl+s" 都能命中） |
| 面板 | 版本号 | 读构建信息（`index.html` 不再挂 build 号，版本从 `/health` 或前端常量取） |

**验收**：在场景编辑器按 `?` 只出现编辑器相关快捷键；搜索 "ctrl+s" 能命中"保存"；面板不遮挡提交按钮（小屏时改为居中弹窗）。

---

### 13.52 403 / 404 错误页

**改后线框**

```
┌──────────────────────────────────────────────┐
│                  （图标）                     │
│ 你没有这个页面的权限                          │
│ 缺 api:read。项目管理员：张三、李四            │
│ [回工作台]  [复制当前链接]                     │
└──────────────────────────────────────────────┘
```

**控件表**

| 场景 | 标题 | 说明 | 主按钮 |
|---|---|---|---|
| 403 | 你没有这个页面的权限 | 写明缺哪个权限位 + 项目管理员名单（可点发起申请） | 回工作台 |
| 404（路由不存在） | 页面不存在 | "链接可能输错了" | 回工作台 |
| 404（对象已删） | 这个对象已被删除 | "它可能被移动到回收站" + 若在回收站给"去回收站" | 返回列表 |
| 410（分享过期） | 链接已失效 | "请联系分享人重新分享" | 无 |

**数据**：路由兜底 `*` → 404；`ApiErr.status` 统一映射到上面四态；403 的管理员名单取项目成员里角色为管理员的两人。

**验收**：直访 `/not-exist` 给 404 而不是白屏；403 文案含具体权限名；对象已删时能一键去回收站。

---

### 13.53 骨架屏与错误边界

**改后线框（详情页骨架）**

```
┌ ████████████████  ← 标题条（宽 40%）      ┐
│ ┌████┐┌████┐┌████┐  ← 三张卡             │
│ ████████████████████████                  │
│ ██████████  ██████  ████████  ← 表格行 ×5 │
└───────────────────────────────────────────┘
```

**改后线框（区域级错误边界）**

```
┌ 报告统计 ─────────────────────────────────┐
│ 这块内容渲染出错了                         │
│ 错误编号 ERR-7f3a21（点此复制，便于排查）   │
│ [重新加载这一块]                           │
└───────────────────────────────────────────┘
```

**控件表**

| 位置 | 控件 | 行为 |
|---|---|---|
| 详情页 | 骨架 | 首屏 300ms 内不闪骨架（避免一闪而过）；超过 300ms 才出 |
| 区域 | ErrorBoundary | **按区块包**（页签内容、图表、表格各自一个），单块炸不拖全页 |
| 错误卡 | 重新加载 | 只重挂该区域（`key` 自增），不刷新整页 |
| 错误卡 | 错误编号 | 控制台堆栈带同一编号，便于对日志 |

**验收**：人为让某个图表组件抛错，其余区域仍可用；错误编号与控制台日志一致；骨架不出现"加载完还留着"的残影。

---

### 13.54 全站加载 / 空态 / 错误 / 无权限收口表

| 页面 | 加载 | 取到为空 | 取不到 | 无权限 |
|---|---|---|---|---|
| 列表类（接口/用例/场景/缺陷/计划/报告/运行） | 表格骨架 5 行 | `EmptyState` + 创建入口 | `variant="error"` + 重试 | `variant="locked"` |
| 详情类（用例/接口/场景/报告/缺陷） | `SkeletonDetail` | 不适用 | 区域错误卡 + 重试 | 整页 locked |
| 统计卡 | 数字位 `—` + 微光 | `—`（不是 0） | `—` + 卡片角标"未取到" | 整块 locked |
| 图表 | 灰底占位 | "这个范围内没有数据" | "图表没取到" + 重试 | 整块 locked |
| 上传/导入 | 进度条 | 不适用 | 行级错误表 | 按钮不渲染 |

**验收**：任选 5 个页面注入 500，全部落进"取不到"列而不是"为空"列；无权限账号在 5 个页面都看到 locked 而不是空列表。

---

### 13.55 交互与状态规范（选择、URL、撤销、键盘）

**选择模型（已按真机实测改写，A 级）**

实测（2026-12-12，功能用例列表 12 条 / 每页 10 条）：表头全选后底部显示"已选择 10 条"→ 点第 2 页 → 第 2 页**全部未勾选**、**没有**"已选择全部 N 条"提示条、**原有 10 条全部丢失**（跨页保留 0 条）。

结论：MS 就是**翻页即清空**，没有"选择全部/跨页保留"这套。我上一版写的两段语义（本页/全部）是过度设计，**撤掉**，改成：

| 场景 | 规则（按 MS 实测对齐） |
|---|---|
| 单行勾选 | 勾选列只在有批量动作的列表出现 |
| 跨页选择 | 换页**清空选择**；翻页前若有已选，先提示"翻页会清空已选的 2 条，继续？"——**这一句是本仓加的**（MS 是静默清空，属于它的问题，不抄） |
| 全选 | 只有"全选当页"一个语义，文案写"已选择 N 条"（不出现"选择全部 60 条"） |
| 批量动作 | 按钮文案带本页数量："删除（2）" |
| 取消 | 操作完成后自动清空选择；失败保留选择以便重试 |

**URL 即状态**：筛选、页码、页大小、选中的页签全部写进 query（`?tab=cases&page=2&status=failed`）。刷新、分享链接、浏览器后退都能还原；从详情返回列表时回到原页码。

**撤销与确认**

| 动作 | 处理 |
|---|---|
| 删除 1 条 | 二次确认 |
| 批量删除 | 二次确认 + 输入数量（超过 20 条时） |
| 可恢复动作（移入回收站） | 确认后 toast 带"撤销"（10 秒） |
| 不可恢复（清空回收站） | 输入对象名确认 |
| 保存类 | 不弹确认，但失败必须保留草稿 |

**关闭动作（实测结论，A 级）**

| 场景 | MS 实测 | 本仓规则 |
|---|---|---|
| Esc 关弹窗 | 创建页是独立页，Esc 无反应 | 本仓弹窗/抽屉：`Esc` 关闭；有脏数据时先确认 |
| 点遮罩关弹窗 | 独立页无遮罩 | 本仓：点遮罩等同 `Esc`，同样走脏数据确认 |
| 脏数据离开 | **无任何提示，静默停留** | 本仓：`beforeunload` + 路由拦截（P0-6），提示"放弃 / 继续编辑" |
| 关标签页 | 未验 | 本仓：关页签前确认（`shellTabsStore` 支持时） |

**这条的意义**：MS 在"防丢"上是空白，本仓的 P0-6 不是抄它，而是补它没做的；所以不要为了"对齐"把它改成整页无拦截。

**键盘**

| 快捷键 | 作用范围 |
|---|---|
| `Ctrl/Cmd+S` | 所有编辑面保存 |
| `Ctrl/Cmd+Enter` | 运行 / 提交（评审台、执行弹窗） |
| `Esc` | 关闭当前层（先关最上层弹窗，不整页跳走） |
| `?` | 帮助面板 |
| `/` | 聚焦搜索框 |
| `J / K` | 列表上下移动（可选，仅列表页） |

**验收**：翻页前出现"翻页会清空已选的 N 条"（MS 没有这句，本仓必须有）；筛选后刷新 URL 还原同样结果；`Esc` 逐层关闭且脏数据先确认；`Ctrl+S` 在任何编辑面都触发保存。

---

### 13.56 响应式与窄屏（1024 起）

**断点**：≥1440 宽松（表格全列）、1280~1439 标准（默认隐藏 2 列）、1024~1279 紧凑（默认隐藏 4 列、侧栏图标化）、<1024 不承诺（提示"请用 1024 以上窗口"）。

**窄屏线框（1024）**

```
┌ ☰  TestPilot            [搜索 /]      [项目 ▾]  [我 ▾] ┐
│ 图标栏 │ 列表（可见 6 列，其余进"列设置"）              │
│        │ [筛选] [新建]                                  │
└─────────────────────────────────────────────────────────┘
```

**规则**：抽屉在 <1280 时改为全屏；弹窗宽度 `min(720, 100vw - 48)`；表格列设置记忆按断点分开存（同一用户在小屏隐藏的列不影响大屏）。

**验收**：1024 下无横向滚动条（`scrollWidth <= clientWidth`）；抽屉全屏时关闭按钮仍可见；列设置换断点后互不影响。

---

### 13.57 可访问性与焦点管理

| 要求 | 做法 |
|---|---|
| 焦点不丢 | 弹窗/抽屉关闭后焦点回到触发按钮 |
| 焦点圈闭 | 弹窗内 `Tab` 循环，不跑到背景页 |
| 可读标签 | 图标按钮必须有 `aria-label`（如"关闭""更多操作"） |
| 键盘可达 | 行操作菜单能用键盘打开与选择，不依赖鼠标悬停 |
| 状态可读 | 加载/错误/空态用 `role="status"` 或 `aria-live="polite"` |
| 对比度 | 次要文字不低于 4.5:1；禁用态不低于 3:1 |

**验收**：只用键盘能完成"打开列表 → 打开行菜单 → 执行 → 关闭弹窗"；关闭后焦点回到原按钮；屏幕阅读器能读出错误提示。

---

### 13.58 错误文案词表（统一说法）

| 状态 | 用户看到的句子 | 下一步 |
|---|---|---|
| 断网/超时 | 网络没连上，这一次没取到 | 重试 |
| 500 | 服务出错了，已经记录 | 重试 / 稍后再试 |
| 403 | 缺 xxx 权限，刷新不会改变结论 | 找项目管理员 |
| 404（对象） | 这个对象已被删除 | 去回收站 / 返回列表 |
| 409（冲突） | 有人刚改过这条，请刷新后再改 | 刷新 |
| 412（版本过期） | 你的版本已过期，刷新后可继续 | 刷新 |
| 422（校验） | 就地标红字段 + 一句原因 | 改字段 |
| 429 | 操作太频繁，请 X 秒后再试 | 等待 |
| 413（文件过大） | 文件超过 5MB 上限 | 压缩后重传 |
| 部分失败 | 成功 3 条，失败 2 条（可展开看原因） | 只重试失败项 |

**验收**：全站不出现英文堆栈、`undefined`、`[object Object]`；每条错误都带"下一步"。

---

### 13.59 规模与性能预算

| 场景 | 预算 | 做法 |
|---|---|---|
| 列表首屏 | ≤1s 出骨架，≤2s 出数据 | 分页 + 服务端聚合，禁止前端 N+1 |
| 1000 行表格 | 滚动不掉帧 | 虚拟滚动（超过 200 行启用） |
| 报告轮询 | 2s 一次，终态停 | 页面不可见（`visibilitychange`）暂停 |
| 搜索 | 输入 300ms 防抖 | 请求去重（同 query 不发第二次） |
| 图表 | 5000 点以内 | 超过则降采样到 2000 点再画 |
| 大文件上传 | 分片 + 断点续传 | 进度条显示百分比与速率 |

**验收**：1000 条用例列表滚动 60fps；切到别的标签页后 Network 无轮询；同一关键词连打不发重复请求。

---

### 13.60 并发编辑与冲突

**问题**：两人同时改同一个用例/场景，后保存的会静默覆盖。

**改法**：保存请求带 `updated_at`（或 `version`），服务端不一致时返回 409 + 当前版本；前端弹"这条已被张三在 14:02 改过"，给三选一：

| 选项 | 行为 |
|---|---|
| 看差异 | 并排显示我这版与服务器版（字段级） |
| 覆盖 | 强制保存（写 `force=true`，记审计） |
| 放弃我的 | 载入服务器版本 |

**验收**：两个浏览器同时改同一条，后保存者收到 409 与差异视图；选择"覆盖"后审计日志有记录。

---

### 13.61 实现索引（页面 → 代码 → 接口）

| 页面 | 前端文件 | 主要接口 |
|---|---|---|
| 工作台 | `pages/workbench.tsx` | `/workbench/summary`、`/workbench/todos` |
| 接口管理 | `pages/api.tsx` + `api/CaseList.tsx` | `/apis`、`/apis/{id}/cases` |
| 用例详情 | `pages/functionalCaseDetail.tsx` | `/functional-cases/{id}` 及子资源 |
| 评审台 | `pages/caseReview/ReviewWorkbench.tsx`（新） | `/case-reviews/{id}/conclusions`、`/context` |
| 计划详情 | `pages/planDetail.tsx` + `reportTab.tsx`（新） | `/plans`、`/run-reports/{id}/progress` |
| 执行详情 | `pages/runGroup.tsx`（新，R-1） | `/run-reports/{id}` |
| 报告列表/详情 | `pages/reports.tsx`、`planReportDetail.tsx` | `/reports`、`/reports/{id}` |
| 缺陷 | `pages/defects.tsx`、`defectDetail.tsx` | `/defects`、`/defects/{id}` |
| 场景编辑器 | `scene/SceneEditor.tsx` | `/scenarios/{id}` |
| 导入向导 | `api/ImportWizard.tsx` | `/apis/import/*` |
| 平台治理 | `pages/platformGovernance.tsx` | `/platform/entries` |

**验收**：表中每个"新"文件在 T1~T8 或 F 任务里有对应条目；表里的接口都能在 `web/src/api/*` 找到封装。

---

### 13.62 缺陷状态机（UI 只画允许的去向）

**已核事实（读代码后第二次修正）**：`models.py:41-62` 那五个键（`new / in_process / resolved / rejected / closed`）**只是默认图**，不是唯一状态集。真实配置是动态的，前端拿到什么就渲染什么：

- 端点名我上一版也写错了：**不是 `/defects/flow`，而是 `/defect-statuses?project_id=…`**（`web/src/api/defect.ts:140`），另有组织模板 `/system/orgs/defect-flow/get`（`:148`）。
- 返回体带 `customized` 与 `source ∈ project | org | default`（`api/defect.ts:126-135`），**`statuses` 的键和中文名都由配置决定**，不保证是那五个。
- 项目空表 = 用组织模板；组织也空 = 内置默认图（`:122-127` 注释原话）。

默认图（仅在 `source=default` 时成立）的边：

| 当前状态（键 → 中文） | 允许去向（代码里的边） |
|---|---|
| `new` 新建 | `in_process` 处理中 / `rejected` 已拒绝 |
| `in_process` 处理中 | `rejected` / `resolved` 已解决 / `closed` 已关闭 |
| `resolved` 已解决 | `in_process`（复测不过）/ `closed` 已关闭 |
| `rejected` 已拒绝 | `in_process`（`models.py:60` 标注待业主确认） |
| `closed` 已关闭 | `in_process` |

**因此 UI 规则**：状态下拉的唯一数据源是 `defectFlowApi.get(projectId)`，**不许在前端写死五态**；按钮文案走 `flowLabel(flow, key)`；`flow` 为空时用 `allowedStatuses` 兜底（`api/defect.ts:174-176`）并在页头标注"状态流用默认图（项目配置没取到）"；`source=org` 时标注"使用组织模板"。

**同态不查表**：`from == to` 直接放行（`models.py:52-55`），只改标题不改状态时不会要求自环边。

**验收**：① 三种 `source`（project / org / default）下，下拉项与接口返回逐项一致；② 自定义一个不在默认五态里的状态（例如"待复现"），界面能正确显示中文名并允许其配置的去向；③ 非法转移 409 文案"这一步不允许，当前状态是「处理中」"；④ `flow` 取不到时标注回退且不出现空白下拉。

---

### 13.63 计划与用例状态机

**计划**（`PlanRecord.status`，以 `testplan/services.py` 的现算逻辑为准）

| 状态 | 进入条件 | 允许动作 |
|---|---|---|
| 未开始 | 无任何执行 | 执行 / 编辑 / 删除 |
| 进行中 | 有用例已执行但未全部完成 | 继续执行 / 停止 / 编辑 |
| 已完成 | 本报告内全部终态 | 查看报告 / 再执行一次 / 归档 |
| 已归档 | 手动归档 | 只读、可恢复 |

**用例在计划内的结果**（`plan_case_link.last_status`，R-1 新增）

| 结果 | 来源 | 显示 |
|---|---|---|
| 未执行 | 无 run | 灰点"未执行" |
| 通过 / 失败 / 阻塞 / 跳过 | 最新 run 或人工结论 | 彩色标签 |
| 已跳过 | 套件失败策略=终止后的后续用例 | 灰标签"已跳过（前序失败）" |

**口径**：计划进度 = `已执行 / 总数`；通过率 = `通过 / 已执行`，分母为 0 画 `—`；"已跳过"计入已执行但**不算通过**。

**验收**：计划详情进度条与页脚数字同源；"已跳过"不拉低也不拉高通过率（分母含它、分子不含）。

---

### 13.64 执行（run）状态机

| 状态 | 谁写 | 后续 |
|---|---|---|
| `queued` | 投递方 | worker 领取 → `running`；用户取消 → `cancelled` |
| `running` | worker | 写完步骤 → `passed/failed/error`；用户停止 → `stopped` |
| `passed` | worker | 终态，可重跑 |
| `failed` | worker（断言失败） | 终态，可提缺陷 |
| `error` | worker（异常/超时） | 终态，可重跑；错误信息进 `run_record.error` |
| `cancelled` | 用户（未开始） | 终态 |
| `stopped` | 用户（执行中） | 终态，已跑的步骤保留结果 |

**收尾规则**：`running` 超过用例超时 + 5 分钟未更新，由 T8 的收敛任务改为 `error` 并写"执行超时未回报"，**不无限转圈**。

**验收**：7 个状态在运行记录里各有可辨识样式与文案；取消队列中的 run 不会出现"跑了一半"；卡住的 run 在超时后被收敛且报告不再显示"执行中"。

---

### 13.65 权限位清单（页面 → 位）

**先说清一件事**：本仓权限**不是一份固定位清单**，而是 `domain:resource:action` 三段字符串 + 通配模式（`perms.ts:4-16` 的 `matchOne/matchPerm`，服务端 `my_perms` 优先、内置表只兜底）。所以上一版我写的 `api:read`、`plan:run`、`ui:case:run` 这类**两段名是错的**——下面改成实测到的真名，没核到的标"待核"。

**已核真名**（来自 `defect/routes.py:154,176,263`、`defect/services.py:333-707`、`perms.ts:61` 注释）：

| 页面 / 动作 | 权限点（实测） |
|---|---|
| 缺陷列表 / 详情 / 读 flow | `defect:defect:read` |
| 缺陷新建、导入、复制 | `defect:defect:create` |
| 缺陷编辑、排序、状态流转 | `defect:defect:update` |
| 缺陷删除、回收 | `defect:defect:delete` |
| 缺陷评论 | `defect:defect:comment`（`perms.ts:57` 标注为写动词） |
| 计划内用例人工结论 | `testplan:functional:execute`（`perms.ts:60`） |
| 任务中心停止 | `task:center:stop`（`perms.ts:59`） |
| 接口导入预览 | `api:def:create`（`perms.ts:55-56` 明说它挂在只读服务上，是已知宽判） |
| Pilot 全量模式 | `agent:full:use`（`perms.ts:26-28`） |
| 系统用户禁用 | `system:user:disable`（`perms.ts:54`） |

**待核**（下一步从后端 REGISTRY 导出，不靠猜）：接口用例执行、场景保存、UI/ADB 执行、数据集编辑、评审结论、性能启动、报告导出/分享、平台治理、用户组管理的准确三段名。

**生成方式（新增任务）**：写一个小脚本 `backend/scripts/dump_perms.py` 遍历运行时 REGISTRY，输出 `docs/perms.csv`（`perm,effect,name,module`）；前端 `perms.ts` 与本文档都以该 CSV 为准，人工只维护"页面 → perm"的映射。

**缺位表现仍按 13.54 的收口表**：该隐藏的按钮不渲染、该整页 locked 的整页 locked、403 文案写明缺哪个权限点（用真名，如"缺 defect:defect:update"）。

**验收**：① `dump_perms.py` 输出与 `test_r158_readonly_verb_drift.py` 的词表一致；② 只读账号逐页核对，无一处"点了才 403"；③ 文档里的权限点名 100% 出现在 CSV 中（加一条文本扫描测试）。

---

### 13.66 字段校验规则表

| 实体 | 字段 | 规则 | 提示位置 |
|---|---|---|---|
| 通用 | 名称 | 必填、1~128 字、同项目内不要求唯一（允许同名，靠 ID 区分） | 输入框下方 |
| 接口 | 路径 | 必填、以 `/` 开头、不允许空格 | 输入框下方 |
| 接口 | 方法 | 枚举 GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS | 下拉 |
| 用例 | 步骤 | 至少 1 步；每步"操作"必填，"预期"可空 | 行内标红 |
| 用例 | 等级 | 枚举 P0~P3，默认 P2 | 下拉 |
| 场景 | 步骤 | 至少 2 个节点；引用类步骤必须选到对象 | 画布节点 ⚠ |
| 环境 | 域名 | 必须 `http(s)://` 开头；同一环境内变量名唯一 | 行内 |
| 数据集 | 列名 | 非空、同一数据集内唯一、不含空格 | 列头标红 |
| 计划 | 时间 | 开始 ≤ 结束；结束不得早于今天（新建时） | 日期选择器 |
| 缺陷 | 标题 | 必填、≤200 字 | 下方 |
| 缺陷 | 解决说明 | ≥10 字（标记解决时） | 弹窗内 |
| 执行弹窗 | 重试次数 | 0~5 的整数 | 数字框 |
| 导入 | 文件 | ≤5MB、xlsx | 选择文件时即拦 |
| 上传 | 附件 | ≤50MB；同名可覆盖需确认 | 进度条前 |

**验收**：上表每条都能在真界面上触发并看到对应提示；后端同样校验，前端提示与后端 message 一致（不出现前端放过、后端报错的情况）。

---

### 13.67 通知事件表

**实测（2026-12-12，A 级，`#/project/messagesettings`；含「创建新通知」交互）**：它是**规则列表**，不是"事件 × 渠道矩阵"。

- 5 个子页签按域分：测试跟踪任务通知（**33**）、接口测试任务通知（20）、UI 测试任务通知（8）、性能测试任务通知（9）、Jenkins 任务通知（4）——**页签名带通知条数**。
- 每行的列是：**事件 | 接收人 | 接收方式 | Webhook | 操作**。
- **「创建新通知」不是弹窗**，而是在该分组表格顶部**插一行可编辑行**，行末 5 个图标按钮（保存 / 确认 / 重置 / 编辑 / 删除）。
- **事件不是全局下拉，而是按分组的子集**（实测）：`首页` 分组只有「关闭定时任务」1 项；`功能用例` 分组 4 项（新建/更新/删除/评论）；`用例评审` 分组 5 项（新建/更新/删除/评论/评审完成）。这与源码里 `TaskType × Event` 的**允许组合**一致——所以本仓也不该给一个 17 项的大下拉。
- **接收人是多选**（标签式），值是角色或具体账号（创建人 / 关注人 / Administrator）；**接收方式是单选**，共 **6 种**：站内通知 / 邮件 / 钉钉机器人 / 企业微信机器人 / 飞书机器人 / 自定义 Webhook。
- 页面顶部提示"企业微信、钉钉及飞书需先建自定义机器人，再复制 webhook 地址到这里"；**没有"测试发送"按钮**（我上一版写的那个是自加项）；默认只读，需进编辑态才可改。

**因此本仓的数据模型照它的形状做**（比我上一版的矩阵更灵活）：一条规则 = `(task_type, event, recipients[], notify_type, webhook_url?, mode, enabled)`；**`recipients` 是多选**，`event` 必须校验属于该 `task_type` 的允许子集（与源码 `TaskType × Event` 组合一致）。

**真实枚举（读源码确认，B 级，`NoticeConstants.java:3-73`）**——上一版那 9 个 `run.failed` 式事件名是我编的，作废：

| 维度 | 取值（原样） |
|---|---|
| `TaskType`（19） | `JENKINS_TASK` `TEST_PLAN_TASK` `REVIEW_TASK` `DEFECT_TASK` `SWAGGER_TASK` `API_AUTOMATION_TASK` `API_DEFINITION_TASK` `API_HOME_TASK` `API_REPORT_TASK` `PERFORMANCE_REPORT_TASK` `PERFORMANCE_TEST_TASK` `TRACK_TEST_CASE_TASK` `TRACK_HOME_TASK` `TRACK_REPORT_TASK` `UI_AUTOMATION_TASK` `UI_DEFINITION_TASK` `UI_HOME_TASK` `UI_REPORT_TASK` `ENV_TASK` |
| `Event`（17） | `EXECUTE_SUCCESSFUL` `EXECUTE_FAILED` `EXECUTE_COMPLETED` `CREATE` `UPDATE` `DELETE` `COMPLETE` `REVIEW` `CASE_CREATE` `CASE_UPDATE` `CASE_DELETE` `MOCK_CREATE` `MOCK_UPDATE` `MOCK_DELETE` `COMMENT` `IMPORT` `CLOSE_SCHEDULE` |
| `RelatedUser`（5） | `CREATOR` 创建人 / `EXECUTOR` 负责人(评审人) / `MAINTAINER` 维护人 / `FOLLOW_PEOPLE` 关注人 / `PROCESSOR` 处理人 |
| `Type`（6） | `IN_SITE` 站内 / `EMAIL` 邮件 / `NAIL_ROBOT` 钉钉 / `WECHAT_ROBOT` 企微 / `LARK` 飞书 / `WEBHOOK` 自定义 |
| `Mode`（2） | `API`（接口/手工调用触发）/ `SCHEDULE`（定时触发） |

**本仓要落地的组合**（不是全量 19×17，只列真要用的；其余不建规则）：

| task_type | event | related_user | 触发点（本仓） |
|---|---|---|---|
| `TEST_PLAN_TASK` | `EXECUTE_FAILED` / `EXECUTE_COMPLETED` | `CREATOR` + `FOLLOW_PEOPLE` | 报告收尾（T3） |
| `API_AUTOMATION_TASK` | `EXECUTE_FAILED` | `CREATOR` + `MAINTAINER` | 场景 run 终态 |
| `UI_AUTOMATION_TASK` | `EXECUTE_FAILED` | `CREATOR` | UI 用例 run 终态 |
| `PERFORMANCE_TEST_TASK` | `EXECUTE_FAILED` / `EXECUTE_COMPLETED` | `CREATOR` | 压测收尾 |
| `REVIEW_TASK` | `REVIEW` / `CREATE` | `EXECUTOR` | 评审指派、提交结论 |
| `DEFECT_TASK` | `CREATE` / `UPDATE` | `PROCESSOR` | 缺陷指派、状态流转 |
| `TRACK_TEST_CASE_TASK` | `CREATE` / `UPDATE` / `DELETE` | `MAINTAINER` + `FOLLOW_PEOPLE` | 功能用例变更 |
| `API_DEFINITION_TASK` | `CREATE` / `UPDATE` / `DELETE` | `MAINTAINER` | 接口变更 |
| `ENV_TASK` | `UPDATE` | `MAINTAINER` | 环境改动 |
| 任一执行类 | `CLOSE_SCHEDULE` | `CREATOR` | 定时任务被关闭 |

**`mode` 这一维是本仓的缺口**：`notify/hooks.py:60-67` 只处理 `trigger=schedule`，等于只有 `SCHEDULE`；手工/计划触发的 `API` 一路没发过。要补的就是这一路。

**渠道能力差异**：站内必须带可点链接；邮件必须带纯文本摘要（不依赖 HTML）；Webhook 发 JSON。**"测试发送"是本仓新增**（MS 没有），保留——否则配错 webhook 只能等真实失败才发现。

**去重与降噪**：同一 `(task_type, event, 对象, 收件人)` 5 分钟内只发一次；计划批量失败时发**一条汇总**而不是 N 条。

**验收**：① 页签带条数且与规则数一致（5 组：测试跟踪 33 / 接口 20 / UI 8 / 性能 9 / Jenkins 4 的量级）；② 6 种渠道都能选；③ `mode=API` 与 `mode=SCHEDULE` 都真的发得出（现在只有后者）；④ 同一失败 5 分钟内不重复；⑤ Webhook 测试能区分 200/401/超时。

---

### 13.68 埋点（产品自省的最小集）

**目的**：回答"哪个页面没人用、哪一步卡住人"，不做用户画像、不采内容。**只采事件名与枚举值，不采名称、请求体、响应体、账号**。

| 事件名 | 触发时机 | 参数（全部是枚举/数字） |
|---|---|---|
| `page_view` | 路由进入 | `route`（模板化，如 `/plans/:id`）、`duration_ms` |
| `action_click` | 关键按钮点击 | `route`、`action`（如 `plan.execute`）、`result`（ok/denied/failed） |
| `flow_step` | 向导/评审台/导入的步骤切换 | `flow`（import/review/execute）、`step`、`total` |
| `empty_state_view` | 空态出现 | `route`、`kind`（empty/error/locked） |
| `api_error` | 非 2xx | `route`、`status`、`endpoint`（模板化） |
| `perf_sample` | 首屏可交互 | `route`、`tti_ms`、`api_ms` |

**实现约束**：批量上报（10 条或 5 秒）；失败静默丢弃，不影响业务；可在"系统参数"里整体关闭；开发环境不上报。

**验收**：Network 里看不到任何业务内容字段；关掉开关后 0 上报；`flow_step` 能还原"导入向导第 2 步流失"。

---

### 13.69 报表指标口径（一张表定死）

| 指标 | 定义 | 公式 | 边界 |
|---|---|---|---|
| 执行完成率 | 计划内已执行占比 | 已执行 / 总数 | 全未执行画 `—` |
| 通过率 | 通过的占比 | 通过 / 已执行 | 分母 0 画 `—`；"已跳过"进分母不进分子 |
| 阻塞率 | 阻塞占比 | 阻塞 / 已执行 | 同上 |
| 用例自动化率 | 有关联自动化对象的用例占比 | 有 link 的功能用例 / 功能用例总数 | 分母 0 画 `—` |
| 缺陷密度 | 每条用例平均缺陷数 | 关联缺陷数 / 已执行数 | 支持按等级拆 |
| 缺陷逃逸率 | 上线后发现的占比 | 上线后缺陷 / 全部缺陷 | 需要"发现阶段"字段，没有则整列不显示 |
| 平均修复时长 | 从新建到已验证 | Σ(验证时间 − 创建时间) / 已验证数 | 未验证的不计 |
| Flaky 率 | 同一用例近 N 次结果不一致占比 | 结果翻转次数 / 执行次数 | N 默认 10，可配 |
| 需求覆盖率 | 有需求引用的用例占比 | 有 `demand_id` 或用例引用的需求数 / 需求总数 | 需求未建实体前**不显示这列** |
| 平均执行时长 | run 耗时均值 | Σ耗时 / 终态数 | 不含 queued 等待 |

**通用规则**：所有率一律"分子/分母 + 分母为 0 画 `—`"；所有数字带"截至时间"；跨项目视图必须标项目名；同一指标在列表、卡片、报告里**同一公式**，不允许各页各算。

**对标实测（2026-12-12，A 级）**：MS 项目报表页**没有任何口径说明文字**——没有"通过率""执行率"的字样，也没有公式或分母提示；且该页因 `/report/display/info` 404 只渲染占位图，看不到真实数值。**所以这张表无法对标，仍按 D 级处理**；但"分母 0 画 `—`""同一指标同一公式"两条不是自造，而是本仓既有的诚实口径（`product.contract.test.ts` 有门），继续守住。

**验收**：同一指标在计划报告、分析页、列表页三处数值一致（同筛选）；分母 0 处全部是 `—`；没有"发现阶段""需求实体"时不出现对应列，而不是画 0。

---

### 13.70 指标卡与趋势卡（组件规范）

| 元素 | 规范 |
|---|---|
| 指标卡 | 标题 12px 次要色、数值 24px 主色、副文案 12px（同比/环比或"较上次 +3"） |
| 无数据 | 数值位 `—` + 副文案"还没取到"或"这个范围内没有数据"（两者分开） |
| 趋势卡 | X 轴按天、最多 30 点；不足 2 点写"数据不足，暂不画趋势" |
| 点击 | 整卡可点（除导出按钮），落到带筛选的列表 |
| 刷新 | 跟随全局刷新按钮；不自动轮询 |

**验收**：所有指标卡高度一致；不足 2 点时不出单点折线；点卡片都能落到有筛选的列表。

---

### 13.71 Webhook 载荷 schema

**统一信封**（所有事件同一形状，接的人只写一次解析）：

```json
{
  "event": "run.failed",
  "event_id": "01HQ8Z3K9V2N7R4T6Y8U0I2O4P",
  "occurred_at": "2026-12-12T14:02:31+08:00",
  "project": { "id": "…", "name": "演示商城" },
  "actor": { "id": "…", "name": "张三" },
  "subject": { "type": "run", "id": "…", "name": "登录-短信验证码" },
  "summary": "登录-短信验证码执行失败：断言 #2 期望 200，实际 500",
  "links": { "web": "https://tp.example.com/runs/…", "api": "/api/v1/runs/…" },
  "payload": { "…事件专属字段…" }
}
```

**事件专属字段**

| 事件 | `payload` |
|---|---|
| `run.failed` | `status`、`duration_ms`、`failed_step`、`failed_assertion`、`report_id` |
| `plan.completed` | `total`、`passed`、`failed`、`blocked`、`skipped`、`pass_rate`、`report_id` |
| `review.invited` | `review_id`、`case_count`、`deadline` |
| `defect.assigned` | `severity`、`assignee`、`from_status` |
| `device.offline` | `device_id`、`serial`、`last_seen_at` |

**投递规则**

| 项 | 规则 |
|---|---|
| 签名 | `X-TP-Signature: sha256=<HMAC(secret, body)>`，secret 在项目设置里可重置 |
| 成功判定 | 2xx 且 5 秒内返回 |
| 重试 | 失败重试 3 次，间隔 10s / 60s / 300s；仍失败记"投递失败"并在页面上可见 |
| 幂等 | 接收方按 `event_id` 去重 |
| 顺序 | 不保证顺序，接的人按 `occurred_at` 排 |
| 大小 | 单条 ≤64KB，超出截断 `payload` 并在 `summary` 标注"已截断" |

**验收**：用同一 secret 能校验通过；重试三次后状态为失败且页面可见；同一事件重复投递时 `event_id` 不变。

---

### 13.72 通知模板文案

**四条硬规则**：① 标题 ≤30 字、说结论不说动作；② 正文第一行给结论，第二行给定位，第三行给链接；③ 不出现裸 UUID、不出现表名与端点；④ 数字带单位与口径（"通过率 62%（12/19）"）。

| 事件 | 站内标题 | 正文首行 | 邮件主题 |
|---|---|---|---|
| `run.failed` | 登录-短信验证码 执行失败 | 断言 #2 没通过：期望 200，实际 500 | 【失败】登录-短信验证码 · 演示商城 |
| `plan.completed` | 生产回归 12/12 已完成 | 通过 21 / 失败 9 / 阻塞 3，通过率 62%（21/34） | 【完成】生产回归 12/12 · 通过率 62% |
| `review.invited` | 你被邀请评审 12 条用例 | 截止 12-14 18:00，尚未开始 | 【评审】12 条用例待你评审 |
| `review.concluded` | 张三 完成了 3 条评审 | 通过 2，不通过 1（"步骤缺前置条件"） | 【评审结果】3 条已出结论 |
| `defect.assigned` | 缺陷「支付回调丢失」指派给你 | P1 · 原状态 新建 | 【指派】支付回调丢失（P1） |
| `defect.reopened` | 缺陷「支付回调丢失」被重新打开 | 原因：复测仍失败 | 【重开】支付回调丢失 |
| `report.shared` | 生产回归 12/12 已分享给你 | 有效期至 12-19 | 【分享】生产回归 12/12 |
| `device.offline` | Pixel 6 离线 | 最后在线 14:02，用例执行会失败 | 【设备离线】Pixel 6 |

**按钮文案**：站内一律"查看详情"（不写"去看看""点这里"）；邮件正文末尾给纯文本链接（防 HTML 被拦）。

**验收**：任一通知都能只读标题知道发生了什么；正文不出现 UUID；同一事件的站内与邮件结论句一致。

---

### 13.73 报表钻取路径

**原则**：任何数字都能点到"构成它的那条记录"，且**返回时保留原筛选**。所有钻取用 URL query 表达，不靠前端状态。

| 起点 | 点击 | 目标 | 携带参数 |
|---|---|---|---|
| 报告概览"失败 9" | 失败数 | 计划详情·该类型页签 | `?tab=functional&status=failed&report=…` |
| 报告"通过率 62%" | 通过率 | 同上（失败筛选） | 同上 |
| 分析页"用例趋势"某天 | 柱/点 | 该天创建的用例列表 | `?created_from=…&created_to=…` |
| 分析页"缺陷密度" | 数字 | 缺陷列表按项目+时间 | `?project=…&created_from=…` |
| 工作台"待我执行 2" | 数字 | 计划内我的用例 | `?assignee=me&status=unexecuted` |
| 接口列表"通过率 25%" | 通过率 | 该接口的用例列表 | `?api=…&status=failed` |
| 性能报告"错误率 0.8%" | 数字 | 错误样本明细 | `?report=…&only_errors=1` |
| 落库失败"投递失败" | 状态 | 投递日志抽屉 | `?delivery=…` |
| 某计划"已执行 30/34" | 进度 | 计划用例列表 | `?status=executed` |

**实现约定**

1. 目标页首屏必须**读懂 query 并渲染对应筛选**（不是只跳过去）。
2. 详情页"返回"用 `navigate(-1)`；列表页"返回"回上一级并保留自己的 query。
3. 钻取不新开页签（除非用户按住 Ctrl）。
4. 目标为空时显示"这个筛选下没有记录"，并提供"清除筛选"。

**验收**：从报告点"失败 9"落到列表**正好 9 条**；浏览器后退回到报告且筛选还在；任一钻取落地页的筛选条与 URL 一致。

---

### 13.74 钻取与筛选的 URL 约定（统一）

| 参数 | 含义 | 示例 |
|---|---|---|
| `tab` | 页签 | `tab=functional` |
| `status` | 结果/状态筛选，可多值逗号 | `status=failed,blocked` |
| `page` / `size` | 分页 | `page=2&size=20` |
| `q` | 关键词 | `q=登录` |
| `api` / `plan` / `report` / `review` / `defect` | 归属对象 id | `plan=…` |
| `assignee` | 责任人，`me` 表示当前用户 | `assignee=me` |
| `created_from` / `created_to` | 时间范围（含端点） | `created_from=2026-12-01` |
| `only_errors` | 布尔快捷筛选 | `only_errors=1` |

**规则**：参数名不在本表内的一律不认（避免各页自造）；同义参数（`start` / `from`）只保留一个；空值不写进 URL。

**验收**：全站筛选参数只出现上表 9 个；手改 URL 能复现同样结果；不合法参数被忽略而不是报错。

---

### 13.75 新增端点清单

**已对 `web/src/api/schema.d.ts` 逐条核过（145 条路径）**，结果如下——上一版有两条把"已存在的端点"当成了新建：

| 方法 | 路径 | 状态（核对结果） | 请求要点 | 响应要点 |
|---|---|---|---|---|
| `GET` | `/plan-reports/{report_id}` | **已存在**（`schema.d.ts`），T4 **只加字段**，不新建 | — | 加 `total / by_status{} / started_at / finished_at / is_running` |
| `GET` | `/plan-reports/{report_id}/items` | **已存在**，只加分页与筛选参数 | `page / size / status` | 行加 `run_id`、`duration_ms`、`failed_step` |
| `POST` | `/plan-reports/{report_id}/rerun-failed` | 新建 | `env_map?` | `{ report_id, queued: n }` |
| `POST` | `/defects/from-run` | 新建（缺陷域在契约里一条都没有，见 13.78） | `run_id / step_key / title / severity` | 缺陷详情（含 `source_run_id`） |
| `GET` | `/assets/{type}/{id}/references` | 新建 | type ∈ api/scenario/ui_case/adb_case/perf_case | `{ plans: [], scenarios: [], ui_cases: [] }` |
| `POST` | `/functional-cases/{id}/comments` | 新建 | `content / parent_id?` | 评论行 |
| `GET` | `/api/home`、`/ui/home`、`/adb/home`、`/performance/home` | 新建 | `project_id` | 四卡数字 + 最近执行 + 状态 |
| `GET` | `/sync-sources/{id}/preview` | 新建 | — | `{ add: [], update: [], remove: [] }` |
| `POST` | `/sync-sources/{id}/apply` | 新建 | `{ add[], update[], remove[] }` | `{ applied: n, failed: [] }` |
| `GET` | `/ci/plans/{id}/run` | 新建 | Header `X-CI-Token` | `{ report_id, gate: pass/fail }` |
| `GET` | **`/search-assets`**（不是我上一版写的 `/search`） | **已存在**，只扩 `scope` 到 12 类 | `q / scope` | 分组结果 |

**另外两条实测**：`/defect-statuses?project_id=`（13.62 用）**在契约文件里不存在**，但前端确实在调（`api/defect.ts:140`）；`/defects/*` 全族在契约里也是 0 条。→ 契约文件本身滞后，见 13.78。

**验收**：每个"新建"端点都能在 `/docs` 打开并调通；"已存在"的两条只加字段、不新增路径；`grep -c "\"/api/v1/run-reports" web/src/api/schema.d.ts` 必须为 0（不允许出现我上一版编的那个路径）。

---

### 13.76 变更端点与字段（只增不删）

| 端点 | 变更 | 兼容处理 |
|---|---|---|
| `POST /plans/{id}/run` | 请求加 `mode`、`retry_enable`、`retry_num`、`on_sample_error`、`env_map`；响应加 `report_id` | 新字段全可选，缺省 = 现有行为（串行、不重试、单环境） |
| `GET /plans/{id}` | 加 `current_report_id`、`execution_times` | 存量数据为 `null` / `0` |
| `GET /plans/{id}/cases` | 行加 `last_status`、`last_report_id`、`issues_count` | 存量 `null`；前端 `null` 画"未执行"而非 0 |
| `GET /run-reports/{id}` | 加 `components`、`summary`、`run_info`、`is_*_executing` | 缺 `components` 时前端用默认六段 |
| `GET /runs` | 行加 `report_id`；筛选加 `report_id` | 存量 `null` 不影响现有筛选 |
| `GET /apis` | 行加 `case_count`、`case_pass_rate`、`last_run_status` | 取不到时字段缺省，前端画 `—` |
| `GET /defects` | 行加 `case_count` | 用子查询计数，避免 N+1 |
| `POST /defects/{id}/duplicate` | 新端点（13.8 的复制） | 新能力，无兼容问题 |

**验收**：老前端（未升级）调这些端点行为不变；新字段全为可选；`null` 与 `0` 在前端显示不同。

---

### 13.77 契约生成与兼容策略

**生成链路**：后端 FastAPI 的 OpenAPI → `pnpm gen:api` → `web/src/api/schema.d.ts`（本仓已有）。**不许手改生成文件**。

| 规则 | 说明 |
|---|---|
| 字段只增不删 | 删字段必须走废弃流程 |
| 废弃流程 | 先标 `deprecated=true` 并在响应里保留 ≥2 个迭代，再删 |
| 破坏性变更 | 路径升版本（`/api/v2/...`），旧版保留一个迭代 |
| 必填收紧 | 不允许把可选改必填（老客户端会挂）；需要时新增字段 |
| 枚举扩展 | 后端先支持新值，前端未知值一律显示"未知（{原值}）"而不是空白 |
| 时间格式 | 统一 ISO8601 带时区；前端一律走 `fmtTime`，不自己 `new Date` |

**验收**：CI 里 `pnpm gen:api && git diff --exit-code web/src/api/schema.d.ts` 通过（生成物与后端一致）；前端没有手写类型与 schema 重复定义。

---

### 13.78 前后端契约一致性检查

**实测前提（必须先修，否则这条"门"一上线就全红）**：`web/src/api/schema.d.ts` 当前只有 **145 条路径**，而它可以被 grep 到的事实是——**缺陷域 0 条**（`/defects`、`/defect-statuses` 都没有），但 `api/defect.ts:140,253-282` 确实在调这些路径。也就是说生成物**滞后或漏 tag**。所以第 1 条检查要先做"生成链路体检"：重跑 `pnpm gen:api`，若缺陷域仍缺失，是生成脚本按 tag 过滤的问题，先修脚本，再把"调用 ⊆ paths"当门。

| 检查 | 做法 | 失败后果 |
|---|---|---|
| 路径集合 | 扫 `web/src/api/*.ts` 里的 `get/post(...)` 字面量，断言都在 OpenAPI `paths` 内 | 前端调了不存在的端点 |
| 字段拼写 | `tsc -b` 对着生成类型查 | 字段名写错 |
| 枚举值 | 前端词表与后端枚举做一次运行时比对（开发环境 warn） | 显示英文枚举 |
| 空值语义 | 契约测试断言"未取到"字段为 `null` 而非 `0`/`""` | 把没取到画成 0 |
| 分页参数 | 所有列表端点统一 `current/size` + 响应 `total`（cursor 端点单独标注） | 截断不说 |

**验收**：① `pnpm gen:api` 后缺陷域路径数 > 0；② 加一条 vitest（`web/src/api.contract.test.ts`）扫调用字面量与 `schema.d.ts` 的 paths 比对；③ 故意删一个后端端点时该测试变红。

---

### 13.79 e2e 场景清单

**环境**：Playwright，`playwright.config.ts` 自起自收 8321（`testpilot_e2e`）+ 靶子应用 9999；夹具页 `probe.html` 只在 e2e 模式进构建（需先 `pnpm build:e2e`，且让开 5173）。

**现有家底（已核）**：`web/e2e/` 下**只有 `perms.spec.ts` 一个文件**，4 条测试——"拒绝优先：MEMBER 有 * 但无删除/管理"、"只读只见读；项目管理员可管不可碰系统"、"matchPerm 边界"、"生效权限以服务端 my_permissions 为准"。**它是权限判定的逻辑测试，不是页面级 e2e**（没有开浏览器点页面）。

因此：下表 E1~E10 **全部是新增**；E7 与现有 4 条不重复——那 4 条测函数，E7 测"页面上真的不渲染按钮"。

| ID | 场景 | 前置 | 步骤 | 断言 |
|---|---|---|---|---|
| E1 | 登录并自动选项目 | 清 `localStorage.tp_project` | 登录 → 停下观察 | 首屏直接出统计卡，无"选择项目"占位 |
| E2 | 建接口 → 建用例 → 执行 → 看报告 | 演示项目 | 导入 1 个接口 → 建 1 条用例 → 执行 → 点报告 | 报告有这一条，状态为通过；URL 可分享 |
| E3 | 计划执行 → 进度 → 报告 | 计划内 3 条用例 | 点执行 → 等 2 秒 | 进度显示"1/3、2/3"变化；结束时按钮变"看报告"（T5） |
| E4 | 失败 → 提缺陷 → 现场 | 一条会失败的用例 | 报告点失败 → 提缺陷 → 打开缺陷 | 反馈卡的请求/响应/断言与报告逐字一致（S-1） |
| E5 | 导入向导中断恢复 | 导入 12 条后关闭 | 点遮罩 → 取消 → 重进 | 二次确认出现；保存草稿后重进勾选不丢 |
| E6 | 评审台逐条 | 评审 3 条 | 进评审台 → 不填意见点不通过 | 按钮禁用；填后提交；自动到下一条 |
| E7 | 只读账号权限矩阵 | 只读账号 | 逐页打开 13.65 表中页面 | 全部 locked/隐藏，无一"点了才 403" |
| E8 | 钻取与返回 | 有失败的报告 | 点"失败 9" → 返回 | 列表 9 条；后退后报告筛选仍在 |
| E9 | 刷新还原筛选 | 任意列表 | 选筛选+页码 → F5 | 与刷新前完全一致 |
| E10 | 断网重试 | 任意列表 | 断网 → 刷新 → 恢复 | 出"取不到+重试"，点重试恢复；不出现"为空" |

**稳定性要求**：E3 用轮询等待而不是 `waitForTimeout` 硬等；E10 用 `context.setOffline`；每个用例结束清理自己造的数据（按名称前缀）。

**验收**：10 条在 CI 连跑 3 次无 flake；任一失败截图与 trace 自动留档。

---

### 13.80 迁移细则（T1）

**已按本仓真实迁移改写**（读 `0101_api_definition_relation.py`、`0099_perf_on_sample_error.py`、`0098` 三个文件的写法）：本仓**不用** raw SQL、**不用** inspector 做幂等、**不写** `ALGORITHM=INPLACE`；一律 `op.*` API，幂等由 alembic 的 `alembic_version` 表保证。我上一版写了一堆 MySQL 手工 DDL，那是套模板，不是本仓做法。

**命名与骨架**（与 0101 完全同构）：文件 `0102_execution_report.py`，`revision = "0102"`，`down_revision = "0101"`；模块 docstring 必须写四段——**为什么这么建 / 类型选型 / 零回填 / 谁读它**，并在末尾写降级的真实代价（0101 原文：“降级后依赖关系全部丢失——这是降价的真实代价，不往别处偷存”）。

```python
def upgrade() -> None:
    op.create_table(
        "plan_execution_queue",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("report_id", sa.String(36), nullable=False, index=True),
        sa.Column("test_plan_id", sa.String(36), nullable=False, index=True),
        sa.Column("run_mode", sa.String(16), nullable=False, server_default="serial"),
        sa.Column("resource_id", sa.String(36), nullable=True),
        sa.Column("num", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("execute_user", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=True),
        sa.Column("updated_at", sa.DateTime(), nullable=True),
    )
    op.add_column("plan_report", sa.Column("components", sa.JSON(), nullable=True))
    op.add_column("plan_report", sa.Column("summary", sa.Text(), nullable=True))
    op.add_column("plan_report", sa.Column("run_info", sa.JSON(), nullable=True))
    for col in ("api", "scenario", "ui", "performance"):
        op.add_column("plan_report", sa.Column("is_" + col + "_executing",
                                                sa.Boolean(), nullable=False, server_default="0"))
    op.add_column("plan_record", sa.Column("current_report_id", sa.String(36), nullable=True))
    op.add_column("plan_record", sa.Column("execution_times", sa.Integer(),
                                           nullable=False, server_default="0"))
    op.add_column("plan_case_link", sa.Column("last_report_id", sa.String(36), nullable=True))
    op.add_column("plan_case_link", sa.Column("last_status", sa.String(16), nullable=True))
    op.add_column("plan_case_link", sa.Column("issues_count", sa.Integer(),
                                              nullable=False, server_default="0"))
    op.add_column("run_record", sa.Column("report_id", sa.String(36), nullable=True))
    op.create_index("ix_run_record_report", "run_record", ["report_id"])


def downgrade() -> None:
    op.drop_index("ix_run_record_report", table_name="run_record")
    op.drop_column("run_record", "report_id")
    for c in ("last_report_id", "last_status", "issues_count"):
        op.drop_column("plan_case_link", c)
    for c in ("current_report_id", "execution_times"):
        op.drop_column("plan_record", c)
    for c in ("components", "summary", "run_info",
              "is_api_executing", "is_scenario_executing",
              "is_ui_executing", "is_performance_executing"):
        op.drop_column("plan_report", c)
    op.drop_table("plan_execution_queue")
```

**三个类型判断（照 0099 的论证方式）**

1. `is_*_executing` 用 **Boolean + `server_default="0"`**，不用 `TINYINT(1)` 手写——SQLAlchemy 在 MySQL 上就是 `BOOL`，手写类型会与 ORM 声明不一致。
2. `components` / `run_info` 用 `sa.JSON()`（与 `thread_groups` 那批列同款），**不**拆表：它们是整份快照，不参与查询条件。
3. `report_id` 用 `String(36)` 且**不建外键**——与 0101 "边的两端不建 FK、删侧主动清"同一判断；报告回收时计划侧置 `NULL`。

**零回填**：`server_default` 对存量行生效，不做 DML。历史 `report_id` 保持 `NULL`（语义 = 未纳入执行容器），**不做**猜测式回填。

**验收**

1. `alembic upgrade head` → `downgrade -1` → `upgrade head` 各一次不报错（本仓 `testpilot_pytest` 每次会话 DROP+CREATE，天然覆盖）。
2. 迁移前后 `GET /runs`、`GET /plans/{id}`、`GET /plans/{id}/cases` 的响应逐字段 diff 为空（新字段除外）。
3. `grep -n "op.execute\|ALGORITHM=" migrations/versions/0102_execution_report.py` 必须 0 命中。

---

### 13.81 双写与灰度

**为什么**：T2/T3 上线后，新旧路径可能同时在跑；不能出现"一半 run 有 report_id、一半没有"却没人知道。

| 阶段 | 写 | 读 | 观察 |
|---|---|---|---|
| 阶段 1（T1 后） | 只写新列（可空） | 全部走旧路径 | 无功能变化 |
| 阶段 2（T2） | 计划执行时写 `report_id` | 旧路径读 | 抽样核对：新 run 的 `report_id` 指向的报告存在 |
| 阶段 3（T3） | 报告先建后跑 | 计划详情走新页签，其余人仍走旧报告页 | 两处数字一致 |
| 阶段 4（T5） | 同阶段 3 | 全面切到新页签 | 旧报告入口保留一个迭代后删除 |

**开关**：`TP_EXEC_REPORT_V2`（布尔，读 `backend/.env`，默认关），关闭时行为与今天一致；每个阶段结束才可推进。**注意**：这个开关本身也不存在（本仓没有它），T1 只是把它加进 `config` 与 `.env.example`，不加就不算完成。

**验收**：关掉开关后系统行为与改动前一致；打开后 T5 页签显示进度；两处报告数字一致（同一 report_id）。

---

### 13.82 每任务回归清单（提交前自查）

| 任务 | 必须自己跑 | 必看的红灯 |
|---|---|---|
| T1 | `pytest tests/test_migrations.py`（升降级） | 迁移前后响应 diff 非空 |
| T2 | `pytest tests/test_execution_report.py -k ctx` | 6 个投递点漏写 |
| T3 | `pytest -k report_lifecycle` | 报告建了但 `is_*_executing` 没翻 |
| T4 | `pytest -k progress` + 手调端点 | 进度与 `by_status` 不一致 |
| T5 | `npx tsc -b && npx vitest run src/pages/planDetail*` | 轮询不停、离开页面定时器未清 |
| T6 | vitest + 真浏览器点执行弹窗 | 失败重试在并行下仍出现"失败即终止" |
| T7 | vitest + 量列宽 | 加"缺陷"列后首屏 >8 列或横向溢出 |
| T8 | `pytest -k stuck` | 卡住的 run 没被收敛 |

**统一门**：`cd web && npx tsc -b && npx vitest run`；后端改动的任务加 `pytest -q`；中文文件 `grep -c $'\ufffd'` 必须为 0。

---

### 13.83 自造内容清单（哪些是我编的，怎么核）

这是对"文档里有多少是凭空写的"的直接回答。判定标准只有一条：**能不能指到 MS 的某个页面/源码行，或本仓的某个文件行**。指不到的就是自造。

| 内容 | 状态 | 已查出的具体错误 | 处理 |
|---|---|---|---|
| 13.55 跨页选择"本页/全部两语义" | **自造，已删** | 实测 MS 翻页即清空，无"选择全部" | 已按实测重写 |
| 13.3 新建用例"弹窗三按钮" | **半自造，已改** | MS 是独立页 `#/track/case/create`，Esc 无效、无遮罩、无防丢 | 已改为"本仓弹窗 / MS 整页" |
| 13.62 缺陷状态"五态固定 + `/defects/flow`" | **两处错，已改** | 五态只是默认图；真端点是 `/defect-statuses?project_id=`，状态集动态 | 已重写并给三种 `source` |
| 13.65 权限位 `api:read` / `plan:run` 等两段名 | **全错，已改** | 本仓是 `domain:resource:action` 三段；已换实测名 | 已重写 + 加 `dump_perms.py` |
| 13.67 通知"事件×渠道矩阵" | **模型错，已改** | MS 是规则列表（事件/接收人/方式/Webhook）+ 6 渠道；其真实枚举是 19 TaskType × 17 Event × 5 RelatedUser × 6 Type × 2 Mode（`NoticeConstants.java:3-73`），我编的 9 个事件名已作废 | 已按源码四维重写 |
| 13.80 迁移"raw DDL + inspector 幂等 + INPLACE" | **做法错，已改** | 本仓全用 `op.*`，无 raw SQL、无 inspector | 已按 0099/0101 重写 |
| F-22 报表卡片化"每卡自带筛选/图型/保存/导出" | **全错，已撤回** | MS 报表页只有 2 卡 + 1 个下拉，且接口 404 | 改为"不抄" |
| 13.70~13.74（指标卡、Webhook schema、模板文案、钻取、URL 参数） | **自造，未核** | MS 报表页无任何口径；MS 无 webhook JSON 契约可抄 | 保留但标 D；开工前必须先核，否则不进队列 |
| 13.75~13.78（新增/变更端点、契约策略） | **已核，见 13.75/13.78** | 我上一版把 `/plan-reports/*` 当新建（其实已存在）、把 `/search` 写错（真名 `/search-assets`）；并发现契约文件缺整个缺陷域 | 已改并写进 13.78 的前置 |
| 13.79（e2e 十场景） | **自造** | 未对本仓 `web/e2e` 现有用例 | 标 D |
| 13.81~13.82（灰度开关、回归清单） | **自造** | 无对标、无本仓依据 | 标 D，可按需删 |
| 13.68 埋点 | **自造** | MS 无对应能力 | 标 D；要做就是本仓自己的事 |

**还剩多少**：按小节数算，A/B/C 级（有出处）约 **61 节**，D 级（自造）**11 节** + 上表"已改"的 7 处。**D 级占文档篇幅约 12%**，集中在 13.70 之后。

**下一步的核法（不靠猜）**

1. 端点：跑一遍 `python -c "import app.main"` 后导出 `/openapi.json`，把 13.75/13.76 每一条逐个对；对不上的删掉或标"待建"。
2. 通知：读 `D:\item\metersphere` 的 `test-track`/`report-stat` 里消息设置的事件枚举，把我列的 9 个事件改成它的事件名，或明确写"本仓自定义事件"。
3. e2e：列出现有 `web/e2e/*.spec.ts` 的标题，13.79 只保留缺口，不重复已有。
4. 灰度与回归：删掉没有对应实现的开关，避免文档里出现"不存在的配置项"。
