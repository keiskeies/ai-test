# P0 并行开发调度台账（2026-12-08）

计划的执行层文件。计划本身见 `2026-12-08-metersphere-full-parity-plan.md`，本轮范围 =
**P0 全量（Phase 0-7）**，Phase 8 留后。这份文件只解决一件事：**多个 agent 同时改一个
工作区时，谁碰哪个文件**。计划里写的文件落点有多处已经过期（见 §二这张勘误表），
照抄会撞车或扑空。

## 一、分工与文件所有权

**规则：一个文件只有一个主人。** 主人不在场时别人不许改；需要主人配合的，写进
§六「跨agent接口需求」，由 leader 改。

| Agent | Phase | 独占文件（新增/修改） |
|---|---|---|
| — | 0.2 | 测试夹具本轮不做（业主定的口径：开发期不做测试，全量测试最后统一跑） |
| **A** | 1.1+1.2 | `web/src/pages/planDetail.tsx`、`planDetail.test.tsx`、`web/src/pages/planDetail/caseTabs.tsx`(新)、`web/src/pages/planDetail/summaryTab.tsx`(新)、`web/src/pages/planReportSections.tsx`(新)、`planReportDetail.tsx`、`planReportDetail.test.tsx`、`web/src/api/plan.ts`、`backend/app/modules/testplan/services.py`、`schemas.py` |
| **A2** | 1.3 | `web/src/pages/track.tsx`、`web/src/pages/track.test.tsx`、`web/src/api/track.ts`、`backend/app/modules/track/services.py`、`schemas.py`、`backend/tests/track/` |
| **B1** | 1.4+1.6 | `web/src/pages/functionalCaseDetail.tsx`、`caseReviews.tsx`、`caseReviewDetail.tsx`、`web/src/api/functional.ts`、`web/src/api/review.ts`、`backend/app/modules/functional/services.py`、`schemas.py`、`backend/app/modules/review/*`（含新增评审流程服务文件）、对应 `.test.` |
| **B2** | 1.5 后端 + 脑图件 | `backend/app/modules/functional/mind_services.py`(新)、`mind_schemas.py`(新)、`web/src/pages/functional/MindWorkbench.tsx`(新)、`web/src/pages/functional/mindLayout.ts`(新)、对应 `.test.`。**不碰** `functionalCases.tsx`、`xmind_routes.py`、`xmind_codec.py`、`planDetail/minderTab.tsx`、`api/CaseMindmap.tsx` |
| **C1** | 2.1-2.3 | `web/src/pages/apiHome.tsx`(新)、`web/src/api/apiHome.ts`(新)、`web/src/pages/api/ApiCaseView.tsx`(新)、`web/src/pages/api/ApiMockTab.tsx`(新)、`web/src/api/apiCase.ts`(新)、`backend/app/modules/api_test/home_services.py`(新)、`case_view_services.py`(新)、`backend/app/modules/mock/api_binding_services.py`(新)。**不碰** `api.tsx`、`mock/services.py`、`api_test/services.py`、`api_test/case_services.py` |
| **C2** | 2.4 | `backend/app/modules/api_test/importer_postman.py`(新)、`importer_har.py`(新)、`importer_jmeter.py`(新)、`importer_metersphere.py`(新)、`import_services.py`、`web/src/api/ImportWizard.tsx`、`web/src/api/ImportWizard.test.tsx`、`backend/app/modules/schedule/service.py` |
| **D1** | 3.1+3.2 | `web/src/pages/ui/`(新目录：`CommandView.tsx`、`SceneEditorPanels.tsx`、`SuiteTree.tsx`)、`web/src/pages/uiCases.tsx`、`uiCaseDetail.tsx`、`web/src/api/ui.ts`、`backend/app/modules/ui_test/suite_services.py`(新)、`case_services.py`、`schemas.py` |
| **D2** | 3.3+3.4+3.5 | `web/src/ui/commands.ts`、`web/src/ui/CommandParams.tsx`、`web/src/pages/uiReports.tsx`(新)、`uiElements.tsx`、`reports.tsx`、`web/src/api/uiReport.ts`(新)、`backend/app/modules/ui_test/commands.py`、`command_services.py`(新)、`report_services.py`(新)、`element_ref_services.py`(新)、`element_services.py`、`backend/app/modules/execution/ui_core.py` |
| **E1** | 4.1-4.3 | `backend/app/modules/performance/jmx.py`(新)、`jmx_schemas.py`(新)、`executor_map.py`(新)、`services.py`、`schemas.py`、`web/src/pages/performance/JmxImport.tsx`(新)、`web/src/pages/performance/PerfCreateTabs.tsx`(新)、`web/src/api/performance.ts` |
| **E2** | 4.4-4.5 | `web/src/pages/performanceReport.tsx`、`web/src/pages/performanceHome.tsx`(新)、`backend/app/modules/performance/report_services.py`(新)、`home_services.py`(新)、`web/src/pages/schedules.tsx` |
| **F** | 5 | `backend/app/modules/analysis/report_definition_services.py`(新)、`report_def_schemas.py`(新)、`datasets.py`(新)、`services.py`、`schemas.py`、`web/src/api/analysis.ts`、`web/src/pages/analysis/ReportDrawer.tsx`(新)、`ReportChartTable.tsx`(新)、`AxisConfig.tsx`(新)、`HistoryTab.tsx`(新)、`web/src/pages/analysis.tsx` |
| **G1** | 6.1-6.2 | `backend/app/modules/iam/workspace_services.py`(新)、`quota_services.py`(新)、`web/src/settings/WorkspaceTab.tsx`(新)、`web/src/settings/QuotaTab.tsx`(新)。**不碰** `project_services.py`（归 G2） |
| **G2** | 6.3 | `backend/app/modules/iam/project_services.py`(归档/软删改造)、`project_lifecycle_services.py`(新)、`web/src/pages/projects.tsx`(新)、`web/src/pages/projectHome.tsx`(新)、`web/src/api/projects.ts`(新)、`web/src/api/projectAssets.ts` |
| **G3** | 6.4-6.5 | `web/src/settings/SystemDashboardTab.tsx`(新)、`web/src/settings/UserGroupsTab.tsx`(新)、`web/src/settings/OrgGroupDrawer.tsx`、`web/src/settings/LicenseSection.tsx`、`web/src/pages/systemParameters.tsx`、`backend/app/modules/platform_ops/dashboard_services.py`(新)、`web/src/settings/NotifySubscriptionTab.tsx`、`backend/app/modules/notify/subscription_services.py`、`subscription_schemas.py`、`template.py` |
| **H1** | 7.1-7.3 | `web/src/pages/workbench.tsx`、`workbenchFocus.tsx`(新)、`workbenchCreation.tsx`(新)、`workbenchTodo.tsx`(新)、`me.tsx`、`notifyInbox.tsx`、`notifyChannels.tsx`、`web/src/api/workbench.ts`、`backend/app/modules/workbench/services.py`、`backend/app/modules/iam/personal_services.py`、`backend/app/modules/notify/inbox_services.py` |
| **H2** | 7.4-7.5 | `web/src/layout/ShellTabs.tsx`(新)、`web/src/layout/shellTabsStore.ts`(新)、`web/src/layout/helpDocs.ts`(新) |

### leader 独占（任何 agent 不许改，包括"顺手加一行"）

`web/src/app.tsx`、`web/src/styles.css`、`web/src/layout/navMenu.tsx`、
`web/src/layout/shell.tsx`、`web/src/pages/settings.tsx`、`web/src/settings/PlatformHub.tsx`、
`web/src/auth/perms.ts`、`backend/app/main.py`、`backend/migrations/**`、
`backend/scripts/check_migration_down.py`、`web/e2e/**`。

需要新路由 / 新菜单位 / 新 Tab 槽 / 新 CSS 类 / 新权限动词 → 写进 §六，leader 改。

## 二、计划里的文件落点勘误（照这张表，不要照计划）

| 计划写的 | 实际情况 | 按这个做 |
|---|---|---|
| `migrations/versions/0051_workspace_layer.py` | Alembic 线性链，head 已是 **0098**，工作空间层是 **0093** | 表结构**已经建好了**，本轮不写任何迁移；缺列就报 leader |
| `web/src/pages/settings/WorkspaceTab.tsx` | 不存在这个目录；设置页 Tab 实际住 `web/src/settings/`（`MembersTab.tsx` 等同级） | 新 Tab 放 `web/src/settings/` |
| `backend/app/modules/api_test/importers/`（目录） | 实际是单文件 `importers.py` | 加同级新模块 `importer_postman.py` 等，`import_services.py` 里按格式分派；**不要把 `importers.py` 翻成包**（会连带改所有 import 点） |
| `web/src/pages/functionalCases.tsx` 加脑图工作视图（1633 行） | 文件过大，并行改必丢 | 新代码进 `web/src/pages/functional/MindWorkbench.tsx`，B2 **不改** `functionalCases.tsx`；入口挂载由 leader 加 |
| `web/src/pages/api.tsx` 加 CASE 视图 / MOCK Tab（1966 行） | 同上 | 新代码进 `web/src/pages/api/ApiCaseView.tsx`、`api/ApiMockTab.tsx`，C1 **不改** `api.tsx`；入口挂载由 leader 加 |
| `web/src/pages/planDetail.tsx`（346 行） | 只有 A 一个主人，可以直接改 | 按 A 的方案：5 个 Tab 的表格本体抽 `web/src/pages/plan/PlanCaseTable.tsx`，别把 5 套列配置堆进 346 行的文件 |

## 三、共用件（已存在，必须复用，不许另造）

| 用途 | 文件 | 硬规矩 |
|---|---|---|
| 行操作 | `web/src/ui/RowActions.tsx` | 1 个主操作 + `⋯`，危险项置底；契约门会红 |
| 批量条 | `web/src/ui/BulkBar.tsx` | 批量操作只走这里 |
| 空态 | `web/src/ui/EmptyState.tsx` | **禁用 antd `<Empty>`** |
| 状态视图 | `web/src/ui/StateView.tsx` | 权限不足用 `kind="locked"`，不是 `empty` |
| 列表工具条 | `web/src/ui/Toolbar.tsx` 的 `FilterBar` / `Toolbar` | 左筛选右动作，一屏只有一个 primary |
| 页面骨架 | `web/src/layout/ProjectGate.tsx` 的 `PageHead` + `.tp-fill-stack`/`.tp-fill`/`.tp-fill-body` | 新页照 `pages/datasets.tsx`（369 行）或 `pages/files.tsx`（405 行）抄——两个都当场用到 `PageHead` + `FilterBar` + `RowActions` + `EmptyState`，是最短的合格整页样例 |
| 前端取数 | `web/src/api/client.ts` 的 `get`/`post`/`put`/`patch`/`del`/`postForm` | 统一错误口径，别裸 fetch |
| 权限判定 | `web/src/auth/perms.ts` 的 `can(perms, "a:b:c")` | 入口按权限隐藏，门禁永远在后端 |
| 后端服务面 | `@service` 装饰器（`app/core/service.py`） | 一个注解 = 路由 + OpenAPI + 工具 schema + 权限点 + 审计 |
| 项目越权门 | `ensure_project_access(ctx, project_id)` | 顶层带 `project_id` 的服务**必须**调，否则 `test_r157` 红 |

## 四、agent 纪律（违反即返工）

1. **不写 git。** 不 `git add`、不 `commit`、不 `stash`、不 `checkout`。提交由 leader 统一做。
2. **不起服务、不占端口。** 不许碰 5173 / 8000；不许 `vite`、`uvicorn`、`dev_backend.py`。
3. **不连 dev 库。** 只读都不行（dev 库 `testpilot` 是业主正在看的那份）。跑单测必须
   `TP_TEST_SCHEMA=testpilot_<agentid> python -m pytest <只你自己那几个文件>`，
   schema 名必须唯一且以 `testpilot_` 开头。**禁止跑全量 pytest、禁止跑 vitest 全量、禁止跑 e2e。**
4. **新表 = 禁止。** 本轮不写迁移。缺列/缺表就在报告里写"需要 leader 补迁移 00XX：……"。
   新增服务模块也要在报告里写"需要 leader 在 `app/main.py` 的 `_SERVICE_MODULES` 加
   `app.modules.xxx`"——漏登记的表现是 404，不是报错，最后统一测的时候极难定位。
5. **新权限动词只能从这个词表里选**：`create|update|delete|run|debug|manage|write|disable|comment|stop|execute|add|copy|grant`。
   要新动词（`archive`/`restore`/`sync`/`test`）→ 写进 §六，由 leader 同步改
   `web/src/auth/perms.ts` 的 `WRITE_TAIL`（后端 `test_r158` 会钉这条跨语言漂移）。
6. **只许改自己名下的文件**，改之前先 Read 一遍（别的 agent 可能刚改过共享件）。
   单次 Edit 的替换块 ≤ 120 行。
7. **中文文件写完自检**：`grep -c $'\ufffd' <文件>` 必须为 0。
8. **前端新样式**：允许 `style={{...}}` + `var(--tp-*)` token；`borderRadius` **禁止裸数字**
   （`styleTokens.contract.test.ts` 会红），只用 `var(--tp-radius-*)`。需要新 CSS 类 → 报 leader。
9. **不许编数字。** 没实测过的量（宽度、耗时、条数）在报告里写"未实测"。宁可少说，不可假绿。
10. **诚实口径文案与 `data-testid` 不许改**：`共 N 条`、`当前筛选下没有 X`、
    空态不许用 0 冒充"没数据"（计划 D10）。

## 五、已完成的地基（不用重做）

`bd15746` 落了 0093–0098 六个迁移 + ORM 同步，都验证过 up/down/up：

- **0093** `workspace_member`、`workspace_quota`、`project.workspace_id`（含 org→workspace 回填）→ G1
- **0094** `ui_suite`、`ui_case.browser/performance_mode/variables/suite_id` → D1
- **0095** `perf_case.source/jmx_file_id/thread_groups/csv_files/source_scenario_id` → E1
- **0096** `report_definition`、`report_snapshot` → F
- **0097** `mock_rule.api_definition_id`（显式绑定，不猜 method+path）→ C1
- **0098** `project.archived/deleted_at/deleted_by`、`plan_report.summary` → G2、A

**用户组不需要新表**：`org_user_group` + `org_user_group_member`（D270，迁移 0051）已经把
「建组 / 改名 / 描述 / 勾权限位 / 加成员」整套做完了，`web/src/settings/OrgGroupDrawer.tsx`
是现成的编辑器。MS 用户组比它多的两样——`scope`（system/workspace/project 三层）与
「应用范围」——正是计划自己标 **P1** 的 G26，不在本轮。所以 G3 的 6.4 用户组任务收敛为
「把已有的组织级用户组接进系统设置信息架构 + 组内成员/权限的只读总览」，**不建表、不加列**。
系统参数的邮件/LDAP/模块/显示/认证多页签（G24）、插件上传（G27）同为 P1，同样不做。

## 六、跨 agent 接口需求（leader 处理）

**本轮不预铺占位页。** 理由不是省事：空壳页会展示一句"该功能开发中"，而计划 D10 明令
不许有撒谎 UI；`navTargets` 契约的教训恰好相反——它要的是"有落点的路由"，不是"有路由的空页"。
所以口径改成：**agent 交付真页，leader 在收口时一次接**。为避免各 agent 猜路由名，
路由名由本文件 §一 的 owner 列 + 下表约定，不许自创。

固定路由名（agent 内部深链只用这些）：

| 路由 | 页 | owner |
|---|---|---|
| `/projects` | 项目列表 | G2 |
| `/projects/:id/home` | 项目首页（D8 原名） | G2 |
| `/workbench/focus`、`/workbench/creation`、`/workbench/todo` | 我的关注 / 我创建的 / 我的待办 | H1 |
| `/api-home` | 接口首页 | C1 |
| `/ui/reports` | UI 报告列表 | D2 |
| `/performance` | 性能首页 | E2 |

> 工作台文件名勘误：计划写的 `workbenchUpcoming.tsx` 里的 "upcoming" 不说明任何事
> （待办不是"即将发生"，是"指派给我待处理"），H1 用 `workbenchTodo.tsx` + `/workbench/todo`。
> 这是业主第 2 条「魔数/怪名必须有设计依据」的应用，不是风格偏好。

**每个 agent 结束时必须交这五张清单**（leader 照单接线，不猜）：

1. **路由**：需要 leader 在 `app.tsx` 加的 `{ path, element }` 逐字代码（含是否 lazy）。
2. **菜单**：需要 leader 在 `navMenu.tsx` / `PlatformHub.tsx` / `settings.tsx` 加的项（含 testid 与归属分组）。
3. **服务登记**：需要 leader 在 `backend/app/main.py` 的 `_SERVICE_MODULES` 加的模块名。
4. **新动词**：用到的、不在 §四第 5 条词表里的权限动词（若用了新动词，`web/src/auth/perms.ts`
   的 `WRITE_TAIL` 要同步加，否则后端 `test_r158` 红）。
5. **CSS**：新类名 + 为什么 token 不够用（leader 写进 `styles.css`）。

已知需要 leader 提前定的（agent 可直接按此实现，不必等）：

- **L4**：`plan_report.summary` 的写入口沿用 `testplan:report:update`（与改名同权限位，
  见 0098 迁移 §二），A 不必申请新位。
- **L5**：G2 的归档/软删沿用 `project:update` 与 `project:delete`，动词 `archive`/`restore`
  **不引入**——`archived` 是 `project_update` 的一个字段开关（Boolean 列，见 0098），
  软删是 `project_delete` 从硬删改语义，两条都不需要新动词位。这样 `WRITE_TAIL` 一行都不用改。
- **L6 无人认领页的入口挂载全归 leader**：`functionalCases.tsx`（1633 行）、`api.tsx`（1966 行）、
  `performanceCases.tsx`（506 行）这三个大页**没有任何 agent 拥有**，因此新组件（B2 脑图工作视图、
  C1 的 CASE 视图 / MOCK Tab、E1 的 JMX 导入 + 三页签）的**挂载点一律由 leader 在 Wave 2 写**。
  组件 owner 交"自包含组件 + 逐字挂载补丁 + testid"，不许自己去改这三个文件——
  这三个文件是本轮唯一"多人想改但只有一个主人"的地方，也是丢改动概率最高的地方。
- **L7 配额插入点：leader 已全部接完（Wave 2 已完成，agent 不要再插第二道门）**：
  G1 把 `check_quota` 与注册表服务 `workspace_quota_check` 做完时，它只在自己模块内被调
  （加成员 / 建项目），另外三格零调用点——那是计划 D10 说的"假门"。跨模块**不许
  `import app.modules.iam.quota_services`**（契约 1 的 iam↔领域模块独立性），做法是把
  REGISTRY 取 spec 的样板收进 `app/shared/quota_gate.py::quota_gate`，调用点只一行；
  归档只读门同形状，住 `app/shared/project_gate.py::ensure_project_writable`。
  已落地点（`f69401c` / `33598c4` / `c0966bb` / `22a64ea`）：

  | 文件 | 位置 | kind | 测试 |
  |---|---|---|---|
  | `api_test/services.py` | `api_definition_create` | `api` | `test_g25_quota_gate.py` |
  | `api_test/import_services.py` | `api_import_commit`（`adding` = 本批真新增条数） | `api` | `test_g25_import_gate.py` |
  | `performance/services.py` | `_gate_new_case` 被五个建入口各调一次（create/copy/convert/import-jmx/from-scenario） | `performance` | `test_g25_perf_quota_gate.py` |
  | `platform_ops/services.py` | `resource_pool_create`（`module` 传 None：资源池不是模块开关的一档） | `resource_pool` | `test_g25_pool_quota_gate.py` |

  顺序统一为 **归档门 → 配额门 → 本项目自己的校验（重名等）**，每发都做过变异验证
  （逐条拆门看哪几条测试红）。**新模块要接门就调这两个 shared 函数，别在模块里另写一份。**

### L8 G17 的「UI 设置（selenium）」不照搬——MS 那一屏是 xpack 收费件里的一栏 Selenium 地址

计划 G17 写「个人设置补齐：修改密码、UI 设置（selenium）、关注中心」。对着 MS 源码逐 Tab 核过
（`framework/sdk-parent/frontend/src/components/personal/`）：`PersonRouter.vue:4-19` 一共五个
`el-tab-pane`——个人设置 / API Keys / 修改密码 / 第三方账号 / UI 设置，**没有「关注中心」这一格**；
而 UI 设置的挂载条件是 `hasPermission('PERSONAL_INFORMATION:READ+UI_SETTING') && isXpack`
（同文件第 17 行），即**企业版收费模块**，内容只有 `UiSetting.vue` 一栏 `seleniumServer`
（示例 `http://localhost:4444`，写走 `updateSeleniumServer`）。两个结论：

1. **关注中心不属于个人设置**。MS 把它放工作台，本仓已由 G18 交付：路由 `workbench/focus`
   （`app.tsx` 的 `WorkbenchFocusPage`）+ 入口在 `workbench.tsx` 的「我的关注」链接。
   G17 这一项按「已由 G18 满足」记账，**不再造第二个入口**——同一份关注数据画两个页面，
   两处口径迟早分叉（D9 的「散落 if」在页面上的形状）。
2. **UI 设置里的 selenium 一栏不补**。本平台 UI 执行器是 Playwright（CDP），Selenium Grid 说
   W3C WebDriver，**协议不通**，这不是「还没接线」。平台级那个 `selenium_grid_url` 已在 `27be15e`
   把说明改成「当前未接入 / 填了不会改变任何一屏」；在个人设置再画一栏同名地址＝把同一个假开关
   画两遍，业主第 2 条明令禁止。将来真要远程执行，正面做法是 Playwright browser-server 地址
   + 一次改名迁移，而不是留着 Selenium 这个词。
   ⇒ **G17 判为已交付**：`me.tsx` 现有四格（个人设置 / API Keys / 修改密码 / UI 设置=主题），
   已覆盖 MS **免费版可达**的个人设置；第三方账号那一格是 MS 的平台插件集成（Tapd / Azure
   DevOps），本平台无对应第三方，造出来是空壳，同样不做。

### L9 G08 不照计划那三项做——计划把资源池放错了页签，而「失败策略」在 MS 里根本不叫这个名字

计划 §4.1 G08 与 §6.4 写：高级配置 = **资源池 / 超时 / 失败策略**。对着 MS 源码核过，
这三项里只有一项站得住：

| 计划说的 | MS 实际 | 结论 |
|---|---|---|
| 资源池绑定 | 池在**压力配置**页签（`PerformancePressureConfig.vue:7-9` → `test.testResourcePoolId`），**不在高级配置**；且 `EngineFactory.java:41-63` 在 poolId 为空时直接抛 `test_resource_pool_id_is_null`——池是**必填**，类型只有 `NODE`/`K8S`（`ResourcePoolTypeEnum`） | **不做** |
| 失败策略 | 全模块搜 `failFast/stopOnFailure/errorRate/tolerance/failurePolicy` **零命中**。真正对应的是线程组的「取样器错误后的动作」`onSampleError`（continue/startnextloop/stopthread/stoptest/stoptestnow），在压力配置页签，消费于 `JmeterDocumentParser.java:877-885` | **做**，按真名 |
| 超时 | 是高级配置里的 `timeout` + `responseTimeout` 两个数（`PerformanceAdvancedConfig.vue:8-30`），整个测试级、写进 JMX 每个 HTTPSampler | 已有 `perf_case.timeout_ms`，**等价物已在位** |

**资源池为什么不补**（与 L8 同一条理由，不是怕工作量）：MS 的"池"是"把 JMX 发到哪台
Docker/K8s 上跑 JMeter"——`DockerTestEngine.java:66` POST `/jmeter/container/start`，容器
再回来 `GET /jmeter/download` 拉 zip。本仓压测是**后端进程内 asyncio 协程**
（`report_services.py:75-81` 的 `PerfReportPoolOut` 已把这条写死成 `state: not_collected`，
注释原话「画一栏『0 台 / 空闲』才是撒谎」）。没有远程执行器这个进程，`pool_id` 存下来
**没有任何代码会读它**——那是业主第 2 条禁止的"魔数为演示而存在"，形状与我刚在
`systemParameters.tsx` 修掉的 `selenium_grid_url` 一模一样。本仓 `ResourcePool.kind` 的词表
是 `^(api|ui|adb|local)$`（`platform_ops/schemas.py:102`），**没有 `performance` 这一档**，
也不是加个枚举值就能补的：加完仍然零消费方。
⇒ 真要远程压测，前置是"压测执行器外置"这套架构本身，届时 `PerfReportPoolOut.state`
从 `not_collected` 起新枚举、`kind` 加 `performance`、池选择器落**压力配置**页签，
与本页这条一起改回来。**不在这轮用一个假字段糊过 G08。**

**`onSampleError` 补，且只补这个**：它是真字段（JMX 里就是
`ThreadGroup.on_sample_error`）、真语义（MS 认五个值）、真能执行（本仓 worker 循环
`executor_map.py:334-372` 现在对所有异常一律「不中断整场」，`stopthread`/`stoptest` 就是
一个能落地的分支）。落点：`jmx.py` 解析 + 不支持节点清单 → `jmx_schemas.JmxThreadGroup` →
`executor_map.PlanPool` → worker 循环；`request` 来源的用例同样在压力配置里给同一栏，
两种来源同口径。**五值全认**，因为砍到三值就是替用户决定"另外两种不要"，而 MS 有。
CSV 的 `csvSplit/csvHasHeader/recycle/stopThread` 同理是高级配置里的真字段，
本仓已有 `PlanDataset.recycle`，其余值另议。

### L10 P0 逐条审计（G01–G17）落定：已交付 11 条、部分 6 条，另揪出 4 处装饰字段

只读核查全仓两端（前端消费方 + 后端登记/执行路径逐条 grep），结论如下。
「已交付」= 两端都接线且有测试锚；「部分」= 有一端缺 UI 消费方或有常量无消费者。

| Gap | 裁定 | 依据（文件:行） | 缺什么 |
|---|---|---|---|
| G01 组织/配额 | 已交付 | `main.py:71-72` 登记；`quota_gate` 四处真拦（`api_test/services.py:206`、`import_services.py:220`、`performance/services.py:353`、`platform_ops/services.py:286`）；`app.tsx:273` + `navMenu.tsx:138` | 隔离口径是自定的方案 B（不做行级隔离，`WorkspaceTab.tsx:3` 自注），不是 MS 口径 |
| G02 计划五类型页签 | 已交付 | `planDetail/caseTabs.tsx:38-44` → `planDetail.tsx:64,291`；`testplan/services.py:1429` | 无 |
| G03 报告总结 | 已交付 | 前端 `api/plan.ts` + `planDetail/summaryTab.tsx` 两块共用件落提交 `40e1f58`；后端 `testplan/services.py:2843` 写 / `:2625` 读 | 无 |
| G04 UI 套件 | 部分 | 后端 CRUD 已登记（`main.py:99`，`suite_services.py:124-190`） | 前端零消费方（`uiSuite.ts` 在飞）；套件页/场景视图未挂载 |
| G05 命令分类面板 | 部分 | 阻塞命令补到底（`ui_test/commands.py:42`、`ui/commands.ts:44`）；if/loop/switch_frame/dialog_* 引擎实现（`execution/ui_core.py:8,69`） | 7 分类表（`commands.py:102`、`commands.ts:70`）**零组件消费**，插入菜单仍平铺（`shared/StepListEditor.tsx:91,124`） |
| G06 UI 报告 | 已交付 | `main.py:103`；`report_services.py:107,169` → `api/uiReport.ts:104,108` → `uiReports.tsx:23` → `app.tsx:226` | 详情是抽屉非独立页，逐项完整度未核 |
| G07 JMX 导入 | 已交付 | preview/commit `performance/services.py:852,913`；线程组/CSV 执行时真读（`executor_map.py:180,231`）；四来源页签 `performanceCases.tsx:32,470` | 线程组 `loops` 解析了（`jmx.py:227,506`）但执行丢弃（见下发现 3） |
| G08 压测高级配置 | 部分 | 资源池按 L9 裁定不做并诚实标 `not_collected`（`report_services.py:74-79`） | `on_sample_error` 只补了列、零消费（见下发现 1） |
| G09 报表构建器 | 已交付 | `main.py:191`，routes `:113-462` 含 export/history；`ReportDrawer`/`HistoryTab` 挂 `analysis.tsx:35,432`；导出有前端调用 `api/analysis.ts:349` | 无 |
| G10 项目归档/回收站 | 已交付 | `main.py:65`；`projects.tsx:140-168` 真调；项目首页 `app.tsx:278` | 无 |
| G11 系统设置四页 | 部分 | 工作空间/用户组/系统仪表盘/系统参数四路由在位（`app.tsx:273,274,269,217`） | 系统参数仍单页（拆 P1 的 G24）；插件页无上传/安装（拆 G27） |
| G12 页签壳 | 已交付 | `shell.tsx:313` 挂 ShellTabs，可关闭（`ShellTabs.tsx:112`） | 口径是导航历史可视化，非 MS 全语义 |
| G13 跟踪八块卡 | 已交付 | `track.tsx:241,261,286,322,372`；`main.py:199`，`track/services.py:353-619` | 无 |
| G14 API 首页/视图/MOCK | 已交付 | `main.py:50-51`；`apiHome.tsx:63`、`app.tsx:141,143`；MOCK 页签 `api.tsx:1831,1955` | 无 |
| G15 六源导入 + Swagger 同步 | 部分 | 六源矩阵两端齐（`ImportWizard.tsx:15,217-220` 挂 `api.tsx:45,1709`；`import_services.py:21-41` 分派）；同步后端齐（`sync_services.py:79-159`） | **前端无「新建同步源」入口**：全 `web/src` 中 `api-sync-sources` 仅 `schedules.tsx:811` 一处 GET |
| G16 用例脑图工作视图 | 部分 | `functionalCases.tsx:30` → `functional/MindWorkbench.tsx`，`main.py:149`；关联缺陷/依赖/变更历史三卡 `functionalCaseDetail.tsx:50,163,281` | 用例版本历史零实现（grep 零命中；`:646` 只是项目版本绑定列） |
| G17 个人设置 | 已交付（L8 裁定关闭） | `me.tsx:110,159,189,207` 四页签在位 | 无 |

### L11 审计揪出的四处装饰字段——D10 口径逐个处理

审计列了五项，其中一项经复核是误报（见发现 5）。处理口径按"有没有真消费方"分,
不按"看起来危不危险"分：

1. **`perf_case.on_sample_error`（我上一枚 `6c17f72` 留下的半成品）——最严重**：全仓除
   模型定义外零读零写，API 写不了它；且 `models.py:74` 注释声称「五值词表见
   `jmx_schemas.ON_SAMPLE_ERRORS`」，**该常量根本不存在**（全仓 grep 仅注释自身一处命中）
   ——列假 + 注释也假。五值词表我已回 MS 源码逐字核过：
   `PerformancePressureConfig.vue:403-411` 的下拉就是 `continue` / `startnextloop` /
   `stopthread` / `stoptest` / `stoptestnow`，解析侧 `JmeterDocumentParser.java:877-885`
   默认 `continue`。L9 说的那条链一个字节都没接。**⇒ 本轮我自己接完，不再派出去。**
2. **`ui_case.browser` / `ui_case.performance_mode`（`ui_test/models.py:121,124`）**：schema
   可写（`schemas.py:321-322`）、出参可读回（`case_services.py:171-172`），但两条执行路径
   都只吃 `settings.ui_browser_channel`、从不读 `performance_mode`
   （`debug_services.py:385`、`scenario/engine/handlers.py:1000`）；前端两词零命中，连编辑
   入口都没有。D10 同款——**填了不生效的字段比没有这个字段更坏**（`27be15e` 刚为
   `selenium_grid_url` 犯过的同一个病）。
3. **JMX 线程组 `loops`**：解析进快照（`jmx.py:227,240,506`）但 `PlanPool` 无此字段
   （`executor_map.py:119-124`），`_build_run_plan` 只取 threads/ramp/duration
   （`:231-235`）——循环次数在执行时静默丢失。用户导入一个"循环 3 次"的线程组，实际
   跑的是按时长跑，这是**错**而不只是"没接"。
4. **`COMMAND_CATEGORIES`（`ui_test/commands.py:102`、`web/src/ui/commands.ts:70`）**：
   除自身与测试外零消费者，G05 的"7 类面板"目前只是一张数据表。
5. **误报复核（避免误伤）**：审计把 `QuotaTab.enabled_modules` 列为可疑，但它真拦
   （`quota_services.py:206-217` 拦 `module_disabled`，四处调用带 `module` 参数）——**不是**
   装饰字段。`UiCase.suite_id` 后端有真 join（`case_services.py:190-200`），只是前端未接，
   归 G04 而不是归装饰字段。

处理归属：发现 1 leader 本轮自接；发现 2 归 UI 用例返工卡；发现 3 归 G07 返工卡；
发现 4 归 G05 返工卡（面板真做出来，不是把常量删掉——常量是对的，缺的是消费方）。

### L12 复核审计留下的两个「不确定」——一个是第三种撒谎，一个仍待核

审计报告末尾列了四条「不确定」。逐条复核，结论分两种：**已证实**与**仍未核实**，
不混着写。

**已证实：`ui_case.variables` 是 L11 发现 2 的第三种形态，而且注释也在撒谎。**
`ui_test/schemas.py:568-569` 的注释写着「执行器合并口径也看它（env.vars 打底、
case.variables 覆盖，见 debug_services 的接线依赖报告）」——全 `backend/app` 搜
`case.variables` / `case_vars` / `ui_case.variables`，**除这句注释自身外零命中**；
`debug_services.py:185` 取的是 `variables = env["vars"]`，`:191` 只再补一个
`base_url`，从头到尾没有用例变量的位置。也就是说：
- 「填了不生效」（与 `browser` / `performance_mode` 同病，L11 发现 2）；
- **外加**一条把不存在的接线写进注释的假话（与 `models.py:74` 那个不存在的
  `ON_SAMPLE_ERRORS` 同病，L11 发现 1）。
⇒ 记为 **L11 发现 2b**。G04 卡的负责人正在做「场景变量」编辑面板（它要的 `null` vs
`{}` 两态口径是对的），**但如果执行侧不接，那一栏就又是一张撒谎的表**。处置归属：
G04 交回来后由 leader 在 Wave 2 定夺——要么把 `case.variables` 真接进
`_resolve_parts` 的合并顺序（env 打底、case 覆盖，顺序要有测试钉住），要么撤掉这一栏。
**不接受"面板照做、执行不管"的交付。**

**仍未核实（如实留着，不当已交付也不当缺陷）**：G06 UI 报告详情页逐项完整度、
G16 脑图「就地编辑」的真实交互。这两条是"内容完整度"级别的核对，工作量在逐屏对照，
留给 Wave 3 的真浏览器阶段一起做（那时反正要开浏览器量布局）。

本轮派出的四张返工卡：perf（L11 发现 1 + 3）、G04 套件页 + 发现 2、G15 同步源管理入口、
G05 分类面板（发现 4）。发现 2b 不在其中——它依赖 G04 的产出形状，串行在它后面。

### L13 perf 卡断在半路：生产代码 223 行已落、测试与前端为零——按实测切给接手卡

`perf-wiring` 的完成通知回来了，`<result>` 只有一句「Now I'll write the two new test files」。
那不是收尾语，是它**最后一句工作叙述**：进程在写测试时挂了。按「completed 通知会早到、
通知是调度事件不是证据」的既有口径，先量盘再决定重派范围，不重做整张卡：

- **生产改动已落工作区**（未提交，6 文件 / +223 −17）：`jmx_schemas.py` 补上
  `ON_SAMPLE_ERRORS` + `OnSampleError`、`JmxThreadGroup.on_sample_error`；`jmx.py` 解析
  stringProp；`executor_map.py` 的 `PlanPool` 加 `loops`/`on_sample_error`，`execute_plan`
  用 `stop_all: asyncio.Event` + `stop_now` flag 分五个检查点实现五语义；`services.py` 的
  `run_load` 加同形参、create/update/copy/from_scenario 写列、`_case_out` 出参；
  `schemas.py` 入出参；`models.py` 注释。
- **我独立复核过的三点**：① 词表与 MS 逐字一致且**没有第六值**；② `except TimeoutError`
  在本仓 Python 3.12.9 下确实等于 `asyncio.TimeoutError`（实测
  `asyncio.TimeoutError is TimeoutError` → True，3.10/3.11 上这行会静默漏接，值得记）；
  ③ `run_load` 的 docstring **明写**「本形态每轮只一条请求，`startnextloop` 与 `continue`
  行为完全等价」——这正是 L9 要的诚实，不是偷懒，别为了"看着对称"去伪造差异。
- **没落的两半**：测试（`backend/tests/performance/` 零新增）与前端（`api/performance.ts`
  与 `performanceCases.tsx` 未改，`perf-form-on-sample-error` 这一栏不存在）。
⇒ 重派 `perf-tests-ui`：**只补测试 + 前端 + 审前一手**，明令不许重写生产实现，
除非审出明确错误。要盯的最危险一处是 `stoptestnow` 的"记录闸"——`if stop_now: return`
在 `records.append` **之前**，注释声称"触发者不会误伤，因为 stop_now 总在自己记录进表后
才置位"；这句是可证伪断言，必须有用例钉住，否则触发停的那条既成事实会被自己丢掉。

**并发 pytest 的库冲突（本轮新查清，写死在这里免得下次再撞）**：
`tests/conftest.py:89` 会话开始 `DROP DATABASE IF EXISTS`，默认 schema `testpilot_pytest`
——**两个 pytest 并发就是互删测试库**。conftest 支持 `TP_TEST_SCHEMA` 环境变量改名，
所以并行的实现卡各占一个 schema（本轮约定 `testpilot_pytest_perfpolicy` 等）。
另注意 conftest `:108` 把 `lock_wait_timeout` 设成 30 秒当保险丝：全局默认是
31536000 秒（一年），没保险丝时 DROP 会**无声等一年**而不是报错。

### L14 两个「仍待核」当场核完：G06/G16 按验收原文都是已交付；G16 那一格还把我的旧裁定记串了

L10 表里留了两格「未核」（G06 详情逐项完整度、G16 只写了版本历史零实现），L12 又把它们
挂成「仍待核」。这轮用源码逐条核掉，结论是**两条都已交付**，并且顺带抓出我自己写表时
的一处归属错误——错误长在账上，比长在代码上更难被发现，所以单独记一段。

**G06 UI 报告详情：验收四字段齐，另加两块，抽屉不是缺陷。**
验收原文（计划 :252 的影响列）只要求「名称/类型/触发/状态」。`uiReports.tsx` 的
`ReportDrawer`（:100-202）实际给了：`Descriptions` 概览块（:143）、**命令步骤表**（:167-169，
老行无步骤时写「这一轮没有」而不是演成「0 步通过」，D10 口径）、**制品/截图区**（:178-184，
`ui-report-artifact`）与截图取不到时的显式告警（:91）。列表侧筛选覆盖结果/触发/天数/
含调试（:321-332），行入口 `ui-report-row-link`（:268）。**裁定：详情不住独立路由是刻意的**
——UI 报告没有独立编辑上下文（该文件 :4 注释原话），抽屉是正确形态，不是「缺一个页面」。
G06 从「已交付（逐项未核）」升为「已交付（逐项已核）」。

**G16 脑图工作视图：按 §1.5 原文三条全中，"内联编辑"从来不是验收项。**
计划 §1.5（:459-462）写的是「列表/脑图切换；脑图**只读 + 编辑入口**；**保存回步骤**」，
大用例「节点 > 500 时降级提示」。`MindWorkbench.tsx` 逐条对上：画布只读并解释原因（:144
注释）、每节点「编步骤」入口（:103-108 `mind-edit-`）、保存走 `functionalApi.updateCase`
带 `steps`+`steps_set=true` 并回灌 `onCaseSaved`（:117-135）、降级用
`MIND_DEGRADE_THRESHOLD`（:96）。降级常量不是拍脑袋：`mindLayout.ts:3-7` 把 500 的出处
指回计划文本本身，并与后端两个近邻常量（`MINDER_NOTE_MAX=500` 语义不同、xmind
`MAX_NODES=20000`）做了区分——**这正是"魔数必须有设计依据"该有的样子**，留着别动。
所以「脑图内联编辑没做」不是缺陷：计划要的是"只读画布 + 抽屉编辑 + 存回步骤"，
拖拽改写节点树从来不在 P0 验收里。**G16 的 P0 半边同样已交付。**

**但 L10 那一格把 G31 的活记到了 G16 头上。** 计划 :262 的 G16 原文确实含「版本历史」，
可 :282 另有一行 **G31「用例版本历史（同 ref 多版本）」**、明确标 P1。本轮范围是 P0
（Phase 0-7），G31 不在内；`objectchange` 模块只有 `object_change_list` 一条只读服务
（`objectchange/services.py:24-30`，无 models、无快照表），这是**按范围正确的留白**，
不是 P0 的坑。**裁定：L10 的 G16 行读作「P0 已交付；版本历史=P1 的 G31」**，
不要照那一格去给 P0 补版本历史——那会把 P1 的表设计塞进 P0，且 `objectchange` 现在
连承载它的表都没有。要补得先有 G31 自己的方案（同 ref 多版本 = 用例表加 ref/version
列 + 快照表，量级 4 人日，不是加个 Tab）。

**这轮的账外收获**：L10/L12 留下的两个"待核"核完是反向的（都已交付），说明审计时
「grep 零命中 ⇒ 未做」这条推断在 G16 上错了源——它把 P1 行号的要求安到了 P0 行号上。
**以后按行号引用计划条目，得同时核对计划自己的 P0/P1 标注列**，否则账会越记越宽。

### L15 「性能模式」回 MS 源码查到的是**标签撒谎**，不是字段撒谎——两条死列按证据分派，不再靠猜

上一轮我把 `ui_case.browser` / `ui_case.performance_mode` 记成 L11 发现 2（装饰字段），
但没有回答"接上之后它该管什么"。这次回 `G:\meterspher` 查到了实证，两条一起定死。

**先记一条方法错误（比结论重要）**：我第一次查 `performance_mode` 用的是
`grep -rl … packages`，而 MS 根目录**根本没有 `packages` 这个目录**（它的模块是
`ui-test/`、`test-track/`、`api-test/`…）。空结果是**搜索面为空**，不是"MS 没这个概念"。
我差点把"grep 零命中"又当成一次裁定写进账里——和 L14 刚记下的「grep 零命中 ⇒ 未做」
是同一类错。**改用正确目录后 4 个文件命中**。以后对陌生仓库做"有没有 X"的否定式断言，
必须先证明搜索面非空（`find . -name '*.java' | wc -l` 这一步不能省）。

**发现 1：MS 的「性能模式」= headless 复选框，字段名是它的标签。**
`test-track/frontend/src/business/plan/view/comonents/ui/UiRunMode.vue:61-63` 与
`:123-125` 两处，`v-model="runConfig.headlessEnabled"` 旁边挂的文案就是
`{{ $t("ui.performance_mode") }}`；后端侧 `UiExecutionQueueParam.headlessEnabled`、
`HttpConfig.headlessEnabled`（`ui-test/backend/…/dto/`）是真消费方。也就是说 MS 把
"无头运行"包装成了"性能模式"这个词。**照抄这个词就是照抄一句假话。**

**发现 2：我们这列接成 headless 会是二阶撒谎，所以不照抄。**
本仓 `settings.ui_headless` 默认已是 `True`（`core/config.py:72`），执行核
`run_ui(headless=…)` 一直吃它。若把 `performance_mode` 接成"强制 headless"，默认配置下
它勾与不勾**几乎没有可观测差别**（真话只有在用户显式关掉全局 headless 时才成立）——
换一列继续撒谎。而 0094 当初给它写的注释是
「不截图、不存 trace、不等稳定，把 UI 执行压成尽量接近纯请求耗时」（`models.py:122-123`），
这三项里**只有"不截图"在执行核里真实存在**：自动取证只有
`capture("shot"/"dom")` 四处调用（`execution/ui_core.py:460-461` 命令失败自动截图/DOM、
`:536` 整案终态截图、`:652-653` 循环体内同两条），**没有 trace、也没有"等稳定"开关**——
注释本身已经是半句假话。

**裁定 A（`performance_mode`：接成"跳过自动取证"，并修注释，不改列名）**
- 语义定死：为真时**只**跳过上述四处**自动**截图/DOM 取证；用户自己写的 `screenshot`
  命令（`:865`）是测试内容而不是取证，**永远照常执行**——这条边界是这列唯一诚实的落点，
  也是本仓比 MS 更实在的地方（MS 那版根本不提供）。
- `models.py:122-123` 注释同步改成上面这句，删掉"不存 trace、不等稳定"两个不存在的承诺。
- 不改列名：`performance_mode` 与 MS 的 UI 标签同名，用户找得到；诚实性靠**面板文案**兜住，
  面板必须写"跳过自动截图/DOM 取证（你自己写的 screenshot 命令不受影响）"，
  不许写"提升执行速度"这类没量过的承诺。

**裁定 B（`browser`：直连执行器已有的入参，这是三条里最干净的一条）**
`run_ui(… browser_channel: str = "")`（`execution/ui_core.py:334`）本来就是入参，
`launch_kw["channel"] = browser_channel`（`:381`）；两个调用点
（`ui_test/debug_services.py:392`、`scenario/engine/handlers.py:1000`）此前**硬填
`settings.ui_browser_channel`、从不看用例列**。接法：`c.browser` 非空时覆盖全局，
`chromium` → `""`（内置引擎）、`chrome`/`msedge` → 原值，`null` → 跟随全局。
词表就是前端 `api/uiSuite.ts:17` 的 `BROWSER_VALUES` 三值，**永远不许长 firefox/safari**
（执行核只起 chromium，存 firefox 的用例永远跑不起来 = 撒谎的列，0094 注释已钉死）。

**裁定 C（这四列的"撒谎"半边在**读侧**，不在写侧）**
`api/uiSuite.ts` 里 `diffScenePatch`/`patchCaseScene` 全仓**零消费方**，`uiCaseDetail.tsx`
对四个词零命中——即后端 PATCH 早就能写、前端连编辑入口都没有。所以 G04 的收口不是
"再接一条后端链"，而是**把面板做出来 + 把 `suite_id` 的批量编组接进 `uiCases.tsx`**
（`batchSuite` 后端在 `suite_services`，前端零调用；`uiCases.tsx` 现在零 suite 支持）。

**据此派发（Wave 2 补刀，两张互不重叠）**：`g04-scene-be` 接裁定 A/B 的执行核与 resolve；
`g04-scene-fe` 接裁定 C 的套件批量编组 + 场景面板。leader 仍独占挂载五件与 `migrations/**`。

### L16 真浏览器量挂载当场抓到领队自己的断链：`/ui/suites` 只有 import 和菜单，route 行根本没写

L15 派完两张返工卡，我去做两件交付卡都明写「留给领队」的事：在真浏览器里量
`/ui/suites` 与 `/api-sync-sources` 的版式。量第一站就翻出**我自己**的缺陷。

**形状**：`web/src/app.tsx:231` 有 `import UiSuitesPage`、`navMenu.tsx:69` 有叶子
`to:"/ui/suites"`，但 router 的 children 里**没有** `{ path: "ui/suites" }`
⇒ 命中 `app.tsx:298` 的 `{ path: "*", element: <Navigate to="/" replace /> }`，
点菜单渲染出来的是**工作台**。而 480acb4 的提交信息白纸黑字写着
「leader 挂载：路由 /ui/suites + 菜单「UI 套件」」。**写的人信了，门也信了，谁都没看见。**

**门为什么管不住**：`navMenu.test.ts` 判的全是菜单**自身**形状（分组、app flag、
按叶子数 `toHaveLength(N)` 的计数棘轮），从不与 `app.tsx` 的路由表对账
⇒「叶子指向不存在的路由」这一整类断链永远不红。jsdom 里连 router 都不跑，
vitest 更不可能知道点了会去哪。这正是 AGENTS.md §6「布局类改动必须在真浏览器里量」
想挡的东西——这次它挡住的**不是**列宽，而是路由断链。

**补门 `web/src/navRoute.contract.test.ts`（47 行，两条判定）**
- 每条 `to:` 必须能在 `app.tsx` 找到同名 `path`。**不放宽成前缀匹配**：
  `/ui/suites` 命中 `/ui/:id` 那种兜底正是这条门要抓的病，放宽就等于放过。
- `MENU` 导出的 `to` 集合 == 源码文本扫到的 `to` 集合（防「测试读对象、门读文本」两套口径分叉）。
- 实现口径跟着 `cardSeparators` / `emptyStateActions`：按**源码文本**断言，不需要 mount。
  路径一律 `fileURLToPath(import.meta.url)` 派生绝对路径——第一版我写的相对路径
  `"src/app.tsx"` 会跟着 cwd 走，换目录跑就静默读到别的文件。

**变异自证（不植这一步就只是「门现在是绿的」，而绿也可能是门本身瞎）**：
删掉刚加的 route 行 ⇒ 门红且**点名** `/ui/suites`（`1 failed | 1 passed`）；
还原 ⇒ `2 passed`。再扫全量：49 条叶子 / 69 条路由，除这条外无其他断链。

**顺带把量测本身做扎实**（这轮建的东西后面 Wave 3 还要复用）：
- 自起一套栈：e2e 后端 `8321` + 自有 vite dev `5178`（`web/.tmp/leader-stack.mjs`，
  口令只进子进程 env，来源 `e2e/dbEnv.mjs`，不进 argv/日志）。**没碰业主的 5173/8000**：
  8000 那个后端是别人起的、不带 `--reload`，实测 `/api/v1/ui-suites` 返 **404**
  （它早于 `main.py:99` 注册套件路由），杀它既要业主点头、又量不到这份代码，不划算。
- 播种进**自建的具名项目**（`领队量测-挂载验收`）而不是 `items[0]`：e2e 库里躺着几十个
  spec 留下的临时项目，第一版「取第一条」把数据播进了一个页面永远不会显示的项目，
  量出满屏 `over=0` 的**假绿**。这条改动的价值不在脚本，在口径：**播种的项目必须
  与浏览器注入的项目是同一条，否则分母是空的**。
- **尺子自检**：往真表注入已知 300px 溢出，要求探针读出同一数（实测三档全 `before:0 after:300`）。
  没有这一步，`/api` 在 ≥1280 本来就不溢出 ⇒「对照也没红」与「尺子量不出溢出」长得一模一样。
  注入的差值 < 250 就直接抛错、不许继续报绿。

**量测结论（两页 ≥1280 全绿，无需返工）**：`/ui/suites` 5 行 6 列 `over=0`（1440/1280/1024 三档）；
`/api-sync-sources` 3 行 5 列，1440/1280 `over=0`，1024 档 `over=64`——这 64px 是
`ops` 列 `fixed:"right"` + `scroll.x` **设计出来的横向滚动**，不是挤压：实测滚动条能到底
（`scrollLeft=64 / max=64`），且固定列单元在 `scrollLeft=0` 与滚到最右两个位置下
相对视口 x **恒为 911**、操作按钮 `right=965 < 1024` 仍在视口内。
首屏可见列两页都 ≤ 8，无文字竖排。
（第一版对照页 `rows=0`、`opsX` 按 `innerText` 猜到了工具栏那枚按钮——两处都是
「分母没读就下判」，已各自改成播种 + 认 `.ant-table-cell-fix-right`。）

**留给以后的句子**：领队挂载补丁也必须过真浏览器，**尤其**是领队自己写的挂载——
这轮的缺陷不是 agent 交的东西，是我按 agent 的清单手写的第 3 步。

### L17 回收站「删除人」不是一句"agent 说画不了"就完了：它是四段死链，最后一段写在注释里

`uiSuites.tsx` 交付时文件头口径②写的是「后端传了 `updated_by_name` 但 `UiSuiteOut`
没声明 ⇒ 前端**不画这列**，修复归后端」。这句话当时是对的，但它是**终点站式的诚实**：
把一条断链当成别人的待办挂在那里，列就永远不会有。这轮顺着往下走，断点比记载的更深：

- `suite_services.py:106` 每次拉列表**真发**一条 `IN` 人名查询；
- `:110` 把查到的名字传进 `_suite_out`，`:86` 传给模型；
- `schemas.UiSuiteOut` 没声明该键 ⇒ Pydantic 静默丢弃，wire 上根本没这个键；
- **`suite_services.py:180-182` 回收入口专门盖 `s.updated_by`，注释写着「回收站『删除人』
  列读它」——指向一列在协议上永远不可能出现的东西。**

净效果：列表接口常年白付一条人名查询，回收站的删除人永远空着。这不是"漏字段"，
是**读路径按设计付了钱、写路径按设计盖了戳，只有中间的合同忘了签**。
修法（`efcd55f`）：`UiSuiteOut` 声明 `updated_by_name: str | None = None`，`UiSuiteRow`
同步补键，回收站视图渲染「删除人/删除时间」两列（整组读 `shownRecycled`、单元格再按
`r.status` 逐行兜底；查不到落「—」，绝不渲染 `updated_by` 那个 UUID）。
`create`/`update` 不回填**不是新加的不一致**——`element_services.py:271/:288` 就是这个既有先例。

**一处明知与兄弟页不一致的取舍，记在这里免得下个人当漂移"修回去"**：
`uiElements.tsx` 在回收站里把「删除时间」(:534) 与「更新时间」(:568) **并排**画——
同一列 `updated_at`、同一个 `fmtTime`，两格永远一模一样。套件页不跟：回收站撤掉
「更新时间」。并排两个同值列不会让人多知道一件事，只会让人怀疑其中一格算错了。
元素页要不要跟着收窄，等 Wave 3 一起判（那是视觉底座一刀，不在这条链上）。

**证据三条**（缺一就不配说"补好了"）：`model_dump` 实测补声明后 wire 有该键且缺省可空；
变异 ×2——守卫改成恒真 ⇒ 正常列表冒出「删除人」表头（1 failed）、
`updated_by_name` 回落成 `updated_by` ⇒ `'u2'` 与 UUID 当场现形（2 failed）；
文件头口径②与 `:274` 那行「wire 上根本没有」的注释随实现一并改写，**不留假话**。
欠账照旧进 Wave 3：本轮 `schemas.py` 改动还没跑过 `pytest`（该模块目前**根本没有**
`ui_suite` 的后端测试，`grep -rln 'ui_suite' backend/tests/` 零命中）。

### L18 两笔全仓扫描的账：一处真死文件（留着没删）、一处假缺口（别去"修"它）

- **真死文件：`web/src/ui/CaseRelations.tsx`（109 行）**。全仓 `grep -rn 'ui/CaseRelations'`
  只剩两条**注释**（`functionalCaseDetail.tsx:10` 与 `:163`，都在说"页内自建、不改共享件"），
  零 `import`。同名命中全是 `api/functional.ts:118` 的那个**类型** `CaseRelations`，不是组件。
  它是被 `functionalCaseDetail.tsx:163-248` 的 `fcd-relations` 卡取代的旧共享件。
  **没有删**：`emptyStateActions.contract.test.ts:203` 把它的名字写进了基线成员清单注释里，
  而且删文件按 §4 要业主点头。它不含 antd `<Empty>`，不会捅红线，留着只是脏。
- **假缺口：`app.modules.workbench.model_usage` / `.panels` 不在 `_SERVICE_MODULES` 里
  ——这不是漏登记，永远别去"补"**。包 `__init__.py:12-13` 用副作用 import 完成了同效登记
  （D39/D324 的原话就写在那两行上面）。实测两个端点回 **401 而不是 404**，路由确实在册。
  这条之所以值得写下来：第一遍审计脚本因为多打了一层 `app.` 前缀，把 77 条里 45 条
  报成"未登记"；改对口径后只剩这两条，而这两条也是假的。**扫描脚本的命中数永远要先证
  脚本自己没错**，否则"缺口清单"本身就是新的假话来源。

## 七、波次

- **Wave 1**（现在）：A、A2、B1、B2、C1、C2、D1、D2、E1、E2、F、G1、G2、G3、H1、H2 全部并行
  ——文件互不相交，一次发完，比"波次串行"省一截等待。
- **Wave 2**：leader 收口（按五张清单接路由/菜单/Tab 槽/服务登记/CSS），跑 `npx tsc -b`。
- **Wave 3**：全量门禁 + 真浏览器布局量测（业主口径：这之前不做全量测试）。

## 八、Wave 2 收口补记（L19–L21，leader 亲自动手的两刀）

### L19 审计表自己也会过期：G05/G15 那两格是假的，照它做就去做完的活

本轮开工前把 §L10 那张 P0 记分板逐行对着**当前源码**复核了一遍（不是照着上一轮的
结论走），结果两格站不住：

- **G05「命令分类词表零消费」是旧的**。现在有三个真消费者：
  `web/src/pages/ui/uiCaseDetail.tsx:175` 把 `COMMAND_CATEGORIES` 塞进描述符 →
  `web/src/ui/StepListEditor.tsx:321` `categories={descriptor.categories}` →
  `web/src/ui/CommandInsertMenu.tsx` 渲染插入菜单。链路是通的。
- **G15「同步源无入口」也是旧的**。`web/src/layout/navMenu.tsx:55` 有
  `{ key: "api-sync", label: "同步源", testid: "nav-api-sync", to: "/api-sync-sources" }`，
  `web/src/app.tsx:149` 挂了路由，页面 `web/src/pages/apiSyncSources.tsx` 与它的测试都在。

登记这件事本身不是终点：**审计行的有效期只到下一次改动为止**。谁照着一行三个月前
（哪怕是一周前）的"零消费/无入口"去补功能，就是在给已交付的东西再造一份第二实现,
那才是本项目最贵的浪费。复核口径：grep 消费点 + 看路由/菜单在册，两步都过才算缺口。

### L20 G08 的"做完了"不等于"能编辑"：失败样本策略可编辑性必须由 source 决定

L9 把词表定了（五值、真名、放压力配置、五种全给），但界面那一刀真正的判断不在词表，
在**什么时候不许编辑**。执行侧的读法决定了这件事（`backend/app/modules/performance/services.py`）：

- `source == "request"` → 走 `run_load`，读 `perf_case.on_sample_error` 列
  （`:323`，全仓唯一一处把这一列交给引擎的地方）；
- `source in ("jmx", "scenario")` → 走 `execute_plan`，读的是**落库快照**
  `thread_groups[].on_sample_error`，由 `build_run_plan` 翻进 `RunPlan.pools`——
  函数签名上根本接不到用例列，"非 request 不读列"是签名保证的，不是注释保证的。

而 update 白名单（`:494`）是**收**这一键的。所以如果界面无条件给一个下拉：用户对
一条 JMX 导入的用例改了策略 → 写进列 → 保存成功 → 执行照旧按快照跑。**这就是
`pool_id`/`selenium_grid_url` 那一类死字段的生成器**：存了一个没人读的值，把
"我改过了"演成"生效了"。裁定：

1. `source == request` 才渲染可编辑下拉（编辑弹窗、手动新建两处）；
2. `source != request` 改给**只读快照回显**，逐组点名（多组各写各的，不折成一句
   "按 X 执行"糊过去），PATCH 请求体**整键不发**；
3. 0099 之前入库的老快照没这一键，回显写「快照未记录（按「继续」执行）」——
   执行侧兜底 `continue`（`executor_map.py:252`），但不能替它伪装成"用户选过 continue"；
4. 场景形态只有一个合成线程组，选中的值落进那份快照（`FromScenarioIn` + 建组处
   读 `payload.on_sample_error`），而不是写那条永远不被读的用例列。

顺带补的两个洞：`_apply_overrides`（JMX"预览—落库"的合并，也是组级压力值唯一的
合法变更通道）**此前零测试**；场景建组此前硬编码 `continue`——默认值恰好等于旧
字面量，所以**断默认值永远测不出这两种实现的区别**，后端那条腿必须传非默认值。

### L21 本仓第一次真开 antd Select：下拉可以点，别再退回"只断默认值"

写 G08 的测试时按"L10 时代的老规矩"（全仓无一条测试在 jsdom 里打开 Select）打算只
断默认值。用最小探针实测：**`fireEvent.mouseDown` 打在 `.ant-select-selector` 上，
antd 5.29.3 + 本仓 jsdom 垫片（matchMedia / ResizeObserver）能把下拉渲染出来，
点 `.ant-select-item-option-content` 真能改表单值**。仓里其实早有先例，只是它开的是
分页档位而非 Select：`web/src/pages/adbDevices.test.tsx:732` 的 `pickSize`。

于是三条腿升级成真读→真选→真写体。这条值得单记，因为它直接决定断言强度：
只断默认值的腿，把实现改成"永远送 continue"照样全绿（正向对照 F 实测如此）。
照 pickSize 口径认 `option-content` 的**文本**，不拼 locale 文案（测试环境里
"50 / page" 这类是 AntD locale 拼的，拼全文会假红）。

**正向对照清单（逐个把缺陷放回源码，各自点红自己那条腿，还原后 md5 复初）**：
① PATCH 无条件带这一键 → 契约门红；② 摘掉渲染门 → jmx 对偶腿红；③ `editablePolicy`
恒真 → 契约门红；④ 场景 payload 漏键 → 场景腿红；⑤ 手动 payload 漏键 → 手动腿红；
⑥ JMX 覆盖漏策略 / 原值行不露策略 → JMX 腿红；⑦ 保存永远送 continue → request 腿红。

其中 ①③ 值得说明：`editablePolicy` 在**当前** antd 行为下与渲染门**冗余**——未挂载的
`Form.Item` 不进 `validateFields()`，所以摘掉它行为测试仍绿。这类"行为测试测不到的
防线"正是本仓契约门（源码文本断言）存在的理由，不要因为它不是行为断言就删掉。

### L22 Wave 3 第一遍全量门禁：3520 全绿，但**两次跑的 errors 不一样**——那是 flaky，记账别记错人

按业主口径（开发全部做完才开始全量测试）跑了第一遍前端全量：

- 第 1 遍：**241 files / 3520 tests passed**，末尾另挂 **2 errors**
  （`src/adb/DeviceSelect.test.tsx`、`src/ui/CellMain.test.tsx` 报 `window is not defined`，
  栈里有 `rc-select/lib/hooks/useDelayReset.js`，vitest 自己写着
  "This error was caught after test environment was torn down"）。
- 这两个文件单独跑（10 passed，零 error）。
- 排除本轮性能页那一族再跑：第 1 次 **1 failed**，第 2 次 **234 files / 3460 passed 全绿零 error**。
- 含本轮改动再跑第二遍：**241 files / 3520 passed，零 error**。

结论：errors 与那条 failed **都不是本轮改动引入的**，是**跨文件时序 flaky**（组件卸载后
仍有延时 setState 落在已拆掉的 jsdom 上）。记下来是为了下一次——**全量门禁的 flaky 必须
用"同一条命令跑两遍"来定性**，只看一遍就把红账算到刚提交的那刀头上，是本项目最贵的一种
误判（它会诱导人去"修"一个不存在的产品缺陷）。真要治本，是给 `DeviceSelect` / `CellMain`
这类挂延时器的组件补卸载清理，那是独立的一刀，不混在功能对齐里。

### L23 §L11 那五条发现的现状复核：三条已经修完，别照旧账返工

§L11 末尾写了处理归属（「发现 1 leader 本轮自接；发现 2 归 UI 用例返工卡；发现 3 归 G07
返工卡；发现 4 归 G05 返工卡」）。本轮逐条对源码复核，三条**已经修完了**，账却还挂着：

- **发现 2（`ui_case.browser` / `performance_mode` 填了不生效）— 已接**。
  `debug_services.py:198-204` 现在按 `case.browser` 三分支映射 channel
  （`chromium` → 内置引擎、`chrome`/`msedge` → 原值、`NULL` → 兜全局
  `settings.ui_browser_channel`），`performance_mode` 也在 `:204` 真读并透传（`:275`）。
- **发现 2 的 `case.variables` 那一段 — 已接**。`debug_services.py:225-226`
  `variables = {**env["vars"], **case_vars}` 就是注释承诺的那句"env 打底、用例覆盖"。
- **发现 3（JMX 线程组 `loops` 执行时静默丢失）— 已接**。`PlanPool.loops`（`executor_map.py:131`）
  + 翻译层取快照（`:248-249`）+ 执行侧终止条件（`:385`、`:392`、`:406`），口径是
  **loops 与 duration 谁先到谁生效**（JMeter 同口径），并且 `loops != -1` 而不是
  `loops > 0` 的写法有注释解释为什么（解析层不钳制负值）。
- 发现 1（`on_sample_error`）本轮 G08 收口（见 §L20）；发现 4（`COMMAND_CATEGORIES` 零消费）
  在 §L19 已证实是**过期的账**——三个真消费者在册。
- 发现 5 是误报复核，本来就不需要动作。

**这条与 §L19 是同一个病的第二次发作**：账本记的是"当时的事实"，而它一旦被下游当成
"待办清单"读，过期账就会指挥人去重做已完成的事。规矩补一句：**照着账本动手之前，
先对当前源码复核那一条本身**（grep 消费点/读实现，两步），复核结果与账本冲突时以源码为准、
并把冲突就地记进账本（就像这一节）。

### L24 agent 交回来的工作区可能**带着没还原的缺陷**：收口第一刀是 `git status`，不是跑测试

G04 那张 ui_suite 测试卡回来时，最终消息只有一句「正向对照仍在后台运行」，而
`git status` 里躺着一行 `M backend/app/modules/ui_test/suite_services.py`——
**create 路的 `_dup_check(...)` 那一行还摘着**。也就是说：agent 在 turn 用完之前把
自己的缺陷留在了生产源码里，而它那句"仍在运行"是唯一线索。

收口顺序因此必须是（本轮实测有效）：

1. **先 `git status` + `git diff` 看生产码有没有动**。测试卡应当只新增 `tests/` 下的文件；
   一旦看到 `app/` 有改动，先当缺陷注入处理，别当"它顺手修了个什么"处理。
2. **别急着重写/还原，先用这份带缺陷的源码跑一次它的新测试**。本轮这一发是白捡的
   正向对照：`1 failed, 9 passed`，红的正是 `KeyError: 'name_exists'`
   （摘掉 dup 查之后 details 里根本没这个键）——agent 没交上来的那条证据，我用它的现场补上了。
3. **用 Edit 还原那一行**，再 `git diff` 确认与 HEAD 逐字节一致（`git diff` 输出为空即证）。
   这里**不许用 `git checkout --`**：同一文件里可能混着 agent 的合法新增或别人的未提交改动，
   本仓已经为此丢过一次整份测试文件（见 §L20 前后领队自述）。

**顺带记一笔我自己犯的同类错**：我第一版正向对照脚本用文本模式读写源码做替换，
把整个文件的 CRLF 洗成了 LF——内容是对的，md5 却怎么都对不上，`git diff` 满屏红。
还原靠按字节把 LF 成对换回 CRLF 补回来，随后 md5 精确复初
（`af5abdf82619be3f6b1527c433c5c5be`）。规矩补一句：**凡脚本改生产源码，
按字节替换（`open(...,"rb")` + bytes 锚点），别按文本**，而"md5 没变"是这套流程唯一的还原凭证。

行尾**不许按"本仓统一是什么"来假设**，要逐文件量（本轮实测，`b.count(b"\r\n")` 数出来的）：

| 文件 | 工作树 | HEAD blob |
|---|---|---|
| `ui_test/suite_services.py` | CRLF 244 行 | LF |
| `functional/services.py` | CRLF 1995 行 | LF |
| `web/src/pages/api.tsx` | CRLF 1977 行 | LF |
| `tests/test_g04_ui_suite.py`（agent 新写） | LF | 未跟踪 |
| 本账本 | LF | LF |

机制是 `core.autocrlf=true`：**git 检出**的文件在 Windows 工作树里被翻成 CRLF，而
**被文本模式写出来**的新文件是 LF——同一个仓里两种行尾并存是常态，不是异常。
所以任何要保行尾的脚本，动手前先对**那一个文件**数一次 `\r\n`、孤 CR 与 `\r\r`，
按量出来的写（数正量不够，还要看孤 CR 残差，否则 `\r\r\n` 那种腐烂两种状态都非零）。

### L25 ui_suite 七端点首批后端测试落地：10 条腿 + 领队亲做的 5 发正向对照 + 一处就地勘的假话

`backend/tests/test_g04_ui_suite.py`（新增，agent 写、领队逐条核过）把这一族端点从
**全仓零测试**（`grep -rln "ui_suite" tests/` 只命中它自己）拉到了 10 条腿、`10 passed`。
它钉住的口径里有几条是真值钱，值得单独点名：

- **`exclude=s.id` 的唯一活体证据不是"改回原名不报错"**，而是「Smoke A」→「SMOKE A」：
  Python 里两串不等（守卫放行、真去查库），库里 `utf8mb4_0900_ai_ci` 判等——唯一能查到的是自己。
  摘掉 exclude，这条 PATCH 就变成「我就改个大小写，它说名字被占」的假冲突。
- **`case_count` 徽标与 `GET /ui-cases?suite_id=` 同源**是靠**两副透镜各数一遍**钉的：
  项目创建者（PROJECT_ADMIN，`visible_clause` 全见）与补进来的 MEMBER 各测一次，
  中间用 `project_public=False` 的私有用例造出可见性差异。徽标 3、列表 2 这种撒谎只有在
  受限透镜下才会现形，只测管理员等于没测。
- **「套件删除没有用例保护轴」是钉现状，不是夸现状**（腿 ⑧）：delete 200、用例一条不动、
  旧 `suite_id` 照常筛得到、restore 后编组原样。哪天有人加保护或改成级联，这条先红。

**领队亲做的 5 发正向对照**（agent 没交，我自己注缺陷跑，逐发"红 → 还原 → md5 复初"）：
摘 create 路 dup 查 / update 路不排自己 / 徽标少 `visible_clause` / restore 回写
`updated_by`（抹掉"谁删的"）/ 摘 purge 的 `not_recycled` 门——**5 发全红**，
收尾 md5 `af5abdf82619be3f6b1527c433c5c5be` 与基线逐字节一致。
第 5 发要打个折说明：第一次我把整段 `raise` 换成 `if False:`，红是红了，但那是**收集期
IndentationError**，证据等级低于断言红；改成语法正确但永不命中的
`s.status == "no-such-status"` 重跑，才拿到 `AssertionError` 的行为红。
**"红"要分红在哪**——编译/收集期的红只证明文件被碰过，不证明那条断言有力气。

**就地勘一处假话**：`suite_services.py` 文件头写着「本模块尚未进 `main.py::_SERVICE_MODULES`」
（`9548702` 写下），而它早在 `011c18d` 就已登记（`main.py:99`，带 G08 注释行）。
这是 §L19/§L23 那个老病换了个载体：**撒谎的位置从账本挪到了被审计对象自己的注释里**。
注释改了（两行，`git diff` 可查），因为漏登记的表现是七个端点全 404 而不是启动报错，
一句"尚未登记"的旧注释会把下一次排障直接带进沟里。

**确认 agent 的一条发现，并据此不写断言**：restore 里「回收期间名字被占 → 409」在当前 schema
**结构上不可达**——`uq_ui_suite_project_name` 是 `(project_id, name)` 且不含 `status`
（`models.py:83`），墓碑占名时 create 会被 `_dup_check` 的墓碑分支先 409 拦死，
永远造不出"同名正常行"。所以这段是走不到的防御代码，测试**不写它的断言**
（写了就是一条永远绿、没有正向对照可讲的腿）。这个判断我独立核过约束定义与两个分支，成立。

### L26 Wave 3 真浏览器量：G08 表单在真数据上确认，同时抓到 8000 后端陈旧到没有 `/ui-suites`

按 §六 口径（布局类改动必须在真浏览器里量），5173 复用**同一个** `vite dev`
（PID 52516，起头先验过 `/@vite/client` 在、确认是 dev 不是 preview），登录 KBook 项目后逐项量：

- **编辑 legacy 用例**（两条现存用例 `source: null`、`on_sample_error: null`）：
  `perf-form-ose` **照常渲染**、显示「继续（continue）」、副标题
  「记下这次失败，该线程下一轮照发（默认）」——`(c.source || "request")` 的兜底在真数据上成立。
  这一条是 G08 源码门最容易翻车的地方：兜底写成 `=== "request"` 而不是
  `(x || "request") === "request"`，老数据就会掉进 jmx 分支、下拉整个消失。
- 下拉**真开真点**：五项齐全且顺序为
  继续 / 开始下一轮循环 / 停止当前线程 / 停止测试 / 立即停止测试；选「立即停止测试」后
  副标题切成「整场立刻收场：已在途的请求跑完但不进报表」。jsdom 里的行为腿在真浏览器上对得上。
- 新建对话框（`PerfCreateTabs`）四个页签齐全，手动新建页 `perf-form-ose` 在位；
  场景页如实说「场景列表为空」。**没有编出假的下拉**。
- 横向溢出：`.ant-modal-body` 与两张表全部 `scrollWidth - clientWidth = 0`；
  元素库回收站视图列头为 名称 / 删除人 / 删除时间 / 定位方式 / 表达式 / 关联用例数——
  **同值两列并排的老毛病确实没了**（§L17 那笔账在真浏览器上销账）。

**抓到一件必须记账的事：8000 上跑的后端是 0095 之前的旧进程。** 证据两条，都硬：

1. `GET /api/v1/ui-suites` → `404 {"code":"not_found"}`——路由整个不存在；
   前端 UI 套件页因此老实显示「套件列表加载失败 / Not Found」（**诚实失败，没有画假列表**）。
2. `GET /api/v1/performance-cases` 返的 `source` / `on_sample_error` 是 `null`，
   而当前 `PerfCaseOut` 把两者都声明成非空默认值——**null 只可能来自旧序列化器**。

所以本轮**没能**在真浏览器上验的两件事，是环境限制而不是代码缺口：jmx 分支的只读回显
（`perf-ose-source-note`）与 UI 套件页的正常渲染。要补这两块得用
`backend/scripts/dev_backend.py` 重启 8000——按 §四 这是"杀不是自己起的进程"，
**留给业主点头**，不在我自便的范围里。前端对旧后端的容忍（`?? 默认值`、
`|| "request"`）本轮已实测有效，所以演示不会因为后端陈旧而撒谎，只会诚实说"取不到"。

### L27 记分板整表重判（G01-G17 逐行对源码）：五行的缺口列已死，P0 只剩 G04 一行还有真缺口

派了一只只读 agent 把 §表（231-247 行）**每一行**按当前源码重判，领队再亲自抽查它最吃紧的
几条结论（抽查项与结果写在下面）。结论一句话：**这张表不能再当待办清单用了**——§L19/§L23
之后它第三次骗人，而且这次是成片的。

**四处"缺口"已被后续提交做掉，缺口列该整格删**：

- **G05**（「7 分类表零组件消费」）——消费者三处：`uiCaseDetail.tsx:175` →
  `shared/StepListEditor.tsx:17,316` → `ui/CommandInsertMenu.tsx:39`，另有
  `commandsParity.contract.test.ts:59-109` 钉两端对表 + 禁第二张映射。
- **G15**（「前端无新建同步源入口」）——`apiSyncSources.tsx:177` `syncApi.create`、
  `:387,414` 两处「新建同步源」按钮，路由 `app.tsx:149`、菜单 `navMenu.tsx:55`。
- **G08**（「`on_sample_error` 只补了列、零消费」）——`0ef100a`/`956e0d3` 收口链在盘；
  执行分支我逐行读过：`executor_map.py:134`（池字段）、`:243,252`（快照取值 + 词表门）、
  `:361`（stoptestnow 全局停）、`:386`（策略取池）、`:452-455`（stoptest / stopthread 分流）。
- **G07**（「`loops` 解析了但执行丢弃」）——§L23 已记修完，这行是修完之后**又**被旧账引用了一次。

**G16 的「用例版本历史零实现」是真的，但它不是 P0 缺口**：全仓 grep 只命中两处"D26 不做"
注释；而 §L13 早就裁定该项归计划 G31/P1。所以 G16 在 P0 口径下是**已交付**，
谁再照那格去补版本历史，就是第三次掉进同一个坑。

**G04 是重判后唯一还有真缺口的 P0 行**（旧缺口"前端零消费方"同样是假的——
路由 `app.tsx:231`、菜单 `navMenu.tsx:69`、`uiSuites.tsx` 真调全套 CRUD，
`uiCases.tsx:493,514` 消费批量编组）。真缺口三条，我逐条自己复验过：

1. **套件页没有组内用例管理视图**——`grep -n "navigate|useNavigate" uiSuites.tsx` 零命中，
   页上只有 CRUD + `case_count` 列；想知道"这组里到底是哪几条"只能切去 UI 用例页筛套件。
2. **套件轴没有"未编组"谓词**——`case_services.py:296-302` 的 `unfiled_only` 只管
   `module_id.is_(None)`，套件轴只有 `suite_id == payload.suite_id` 等值一条路；
   "没编组的用例"在套件轴上筛不出来（模块轴有、套件轴没有，是正交两轴少了一格）。
3. **套件没有执行入口**——`grep -rn "suite" ui_test/debug_services.py execution/` 零命中；
   MS 里套件是执行编组单位（「跑这组」），我们只做到「把用例归到组里」。

**领队抽查记录**（agent 的结论我不整表采信，抽了最吃紧的四条）：`executor_map.py` 四处分支
逐行读过 ✅；`case_services.py:296-302` 只有模块轴 unfiled ✅；`uiSuites.tsx` 无
navigate/组内视图 ✅；`plugins.tsx` 共 29 行、`grep -ci "upload|install"` = 0（G11 两格
缺口属实）✅。**两处 agent 自报"未核实"，我也没核，照原样保留不背书**：
G06 详情抽屉的逐项完整度、G13 八块卡与 MS 的逐张对应。

**下一刀因此定了：G04 三缺口**（组内视图 / 套件轴未编组谓词 / 套件执行入口），
执行入口复用 `ui_case_run`（`debug_services.py:660`）与 `scenario_batch_run`
（`scenario/services.py:850`，「预检全有或全无、投递逐条回报」的现成口径），
**不自造第二套执行引擎**。

### L28 L27 留的两处"未核实"当场核完，都是已交付 —— 记分板 §表 现在只剩 G04 一格还能派活

L27 写了"照原样保留不背书"的两格，核完的结论是**两格都已交付**，缺口列同样是死的：

- **G06「无独立 UI 报告面」是假的**。`web/src/pages/uiReports.tsx` 共 385 行，列表 +
  详情齐全：详情不住独立路由而是行点开 Drawer（`ui-report-drawer`，`:232` 注释原话
  「详情是本页 Drawer 而非子路由，所以没有 ui/reports/:id」），步明细 R102 一命令一行、
  按快照回放。后端两个真端点：`report_services.py:105 ui_report_list`
  与 `:167 ui_report_get`（perm `ui:report:read`）。路由 `app.tsx:234`、菜单
  `navMenu.tsx:72`。筛选四件（关键词/结果/触发/天数）+ `ui-reports-include-debug`
  开关——"调试不算正式结论"那条口径在筛子里，不在嘴上。
- **G13「3 块卡」是假的**。`track.tsx` 共 418 行，`:214` 之后是 G13 扩展的八块卡
  （等级/覆盖率/责任人/评审率/待我评审/计划通过率/失败 TOP/启用中的定时），
  与 MS 首页列的口径逐项对得上。11 块卡各自一份 `trackApi.*` 真请求 + 独立失败位
  （`:82-85` 一行 11 个调用）——独立降级的前提是独立状态，这是它没拿 0 冒充实测的结构性保证。

**所以 §表 里 G01-G17 十七行，现在只剩 G04 一行还有活**（G11 的两格按 §L 早裁归 G24/G27，
G16 归 P1 G31）。其余十行不必这轮再判——**§L10 那张逐条审计表早就把它们判成"已交付"
并附了文件:行依据**（G01/G02/G03/G09/G10/G12/G14 等），我这轮没有重判它们，
也没有推翻那十行；**"没重判"不等于"我验过了"，也不等于"它可疑"**，
要用哪一行请回 §L10 读依据，别把这句话当成对那十行的新背书或新质疑。

下一刀（G04 三缺口）已按此派发：后端 `suite_unfiled_only` + `ui_suite_run`，
前端套件页 → 用例页带筛选深链。执行入口的裁定记在这儿，免得日后有人想造聚合 run：
`run_record` 没有 batch/group 列，**"跑这组"的产品模型是"投 N 条独立 run"**，
名单按下那一刻现查（与 `case_count` 同谓词同一条 stmt），预检全有或全无只针对
「套件本身能不能跑」，停用用例走 `subject_disabled` 进逐条 `failed` 而不炸整批。

### L29 在飞占用（读到这段时请先 `git status` 核对，别照抄）：G04 两刀正在改这六个文件

§一 那张所有权表是开工前的分工，**不反映此刻谁在改什么**。这一条是给"此刻刚进仓的
另一个工具"看的：下面这些文件此刻正被两个 agent 改，你要动请先 `git status` +
`git diff` 看清现场，**改前重读文件**（§3 提交纪律），别拿一周前读到的内容覆盖。

| 文件 | 此刻在飞的动作 |
|---|---|
| `backend/app/modules/ui_test/schemas.py` | 加 `UiCaseListIn.suite_unfiled_only` + `ui_suite_run` 的入参/回执模型 |
| `backend/app/modules/ui_test/case_services.py` | 套件轴「未编组」谓词（`:296-302` 那一段旁边） |
| `backend/app/modules/ui_test/suite_services.py` | 新增 `ui_suite_run`；`ui_case_run` 的函数体抽成共用协程 |
| `backend/app/modules/ui_test/debug_services.py` | 同上——抽取点在这，单跑行为/错误码/句子逐字不变 |
| `web/src/pages/uiSuites.tsx` | 加"看这组用例"跳转（`case_count=0` 置灰 + Tooltip） |
| `web/src/pages/uiCases.tsx` | 收 `?suite=` 深链 + 补「未编组」筛选一档（`isFiltered`/`buildListQuery`/`filterSig`/`patchFilters` 四处同步） |

新增文件（不冲突）：`backend/tests/test_g04_suite_run.py`。
**`web/src/pages/uiSuites.test.tsx` / `uiCases.test.tsx` 只许新增断言**，现有断言与
`data-testid` 是冻结项（§6 口径）。`backend/tests/test_g04_ui_suite.py` 只读不改。

### L30 我亲手中止了自己的全量 pytest；顺带把 8000 的病名从"双服务"改成"只是旧"

**全量测试在 agent 改源码期间不能跑**，跑出来的结果不可解释。这不是谨慎，是机制：
本仓有一批**契约门是读源码文本断言的**（`tests/test_d368_sent_request.py:140,199,221,228`
是最小例子：`pathlib.Path(core.__file__).read_text(encoding="utf-8")` 之后拿字符串找形状），
而 G04 这两刀正在改 `ui_test/` 的四个文件。跑到第 60% 时某个门读到的可能是
agent 改到一半的源码——**红了不是缺陷，绿了也不是通过**。上一轮全量（§L22，3520 绿）
是在干净工作区跑的，才有意义。所以这一轮我把后台那发 `-p no:randomly` 的全量停了，
**等两刀落定、工作区干净再跑**，并且把这条写进收口顺序：
**"改源码的 agent 在场" 与 "全量门禁" 二者互斥。**

**8000 的病名要改**（§L26 我写的是"陈旧"，方向对，但当时没排掉"双服务"这个更凶的可能）：

- 端口上**只有一个监听 socket**，`netstat` 里 8000 的 LISTENING 只有 PID 28504；
- 看着像两个的原因是 uvicorn `--reload` 的两层进程树，`ParentProcessId` 实测
  46548 → 28504（父是 `.venv` 的 python，子是 reload 出来的 worker，镜像名解析到
  系统 Python312）；8331 那对（6140 → 14724）同理。**这是健康形状，不是孤儿叠加，
  别照"两个后端同时服务、请求随机分发"去杀。**
- 真正的病是**代码旧**：`GET /api/v1/openapi.json` 实测 **455 条路径、`suite` 关键字零命中**，
  `/ui-cases`、`/ui-elements`、`/performance-cases` 都在。所以这个进程起在套件服务
  登记（`011c18d`）之前，缺的是 G04/G06 那一层的routes，不是整站没起来。
- **重启 8000 仍然等业主点头**（§4 破坏性动作：杀不是自己起的进程）。

**我这轮自己犯的探针错**：第一次判"后端有没有这些端点"，我拿**猜的路径**去 curl
（`/ui-suites` `/ui-cases` `/ui-reports` `/perf-cases`），三个 404 就下结论。
其中 `/ui-cases` 其实是 401（路由在，只是要鉴权）、`/perf-cases` 根本是
`/performance-cases` 的名字写错。**猜路径的 404 什么也证明不了**——它分不清
"这条路由不存在"和"我打错了"。诚实的做法是先读注册表：`openapi.json` 的 `paths`
列出来再判（我就是这么拿到"455 条、零 suite"这个硬数的）。
顺带确认：探针都在鉴权门（`unauthorized` 401）与路由门（404）处被挡，
**dev 库 `testpilot` 一条没写**——这点必须查过才敢说，不能假设。

### L31 裁定：套件执行的界面出口开在套件页行内，语义就是"投 N 条独立 run"，不造聚合

`POST /api/v1/ui-suites/{suite_id}/run` 已注册（openapi 里 suite 路由共 7 条，实测），
但 `web/src` 里 grep 消费者**零命中**——这正是 G04 要治的那个病本身：**端点存在而界面没入口**。
它不是"顺手接根线"就能了结的，因为 UI 用例今天**全仓没有单跑按钮**：
`src/api/ui.ts` 没有 run 函数、`uiCases.tsx` 行主操作冻结为「打开」进详情、
`ui_case_run` 的两个消费者是计划执行（`testplan/services.py:3342`）与定时任务
（`taskcenter/services.py:304`）；唯一直执是详情页「调试」（trigger=debug，不落报告中心）。
所以"套件怎么跑"是产品模型问题，按下述裁定办（业主授权自决，记这儿供追溯）：

1. **入口在套件页** `RowActions` 的 ⋯：「执行这组」，权限 `ui:case:run`，
   `case_count=0` 置灰 + Tooltip（与同页「查看用例」同形状——跑一个空组没有意义）。
2. **点击 = `Modal.confirm`，不做环境覆盖弹窗**。文案口径：按该套件当下可见用例
   启 N 条独立执行、每条一份执行记录；okText「入队执行」（与 `scenes.tsx:1463`
   批量执行的 okText 同字）。`env_id` 后端支持统一覆盖，缺省=每条用例各用自己保存的
   环境——这正是套件场景的直觉语义（组是编组单位不是配置单位），scenes 需要环境弹窗
   是因为场景自带跨环境执行需求，套件不照抄。日后若要覆盖，按 scenes 的 env 弹窗补，
   不是往 confirm 里塞下拉。
3. **回执逐字沿用 `scenes.tsx:858-868` 先例**：`failed=[]` → success「已入队 N 条」；
   `failed` 非空 → warning 逐条列 message，一条不藏。
4. **入队后不自动跳转**。N 条 run 各有各的 run_id，跳任何一条都在谎称"这就是你刚跑的"；
   聚合 run 也不造（`run_record` 无 batch 列，§L28 已裁）。文案指向报告页自查。
5. **用例页（按套件筛出后）不加「执行这组」**。两个入口=两处真相；执行语义归属套件页。

这一刀没写进 g04-frontend 的派发包（派发包只覆盖缺口 ①），由我在两刀落定后补做，
不另开 agent——改动面是 `api/ui.ts` 一个 run 函数 + `uiSuites.tsx` 一个确认框。

### L32 G04 ③ 落地 + 正向对照抓到的四个尺子缺陷（比功能本身更值得记）

§L31 那一刀已实现并按其口径收口：`api/uiSuite.ts` 加 `run` 与两个回执镜像（字段与
后端 `schemas.py` 逐字对齐），`uiSuites.tsx` 加 `canRun` 轴 + `runSuite`/`confirmRun` +
⋯ 里的「执行这组」，`uiSuites.test.tsx` 加 7 条腿。确认框文案落定为
「按这一刻组内可见的用例启 N 条独立执行」——数字归给「当下」而不是承诺终值，
因为后端是按下那一刻现查名单，页面拿的是渲染时的 `case_count`；两数不一致是并发常态，
界面不许替它担保。

后端四文件 + `tests/test_g04_suite_run.py`（16 腿，我在独立 schema `testpilot_g04v2`
上重跑 16/16）：`suite_unfiled_only` 谓词、`ui_suite_run`、以及从 `ui_case_run` 抽出的
共用体 `_enqueue_case_run`——四条判定（可见性/回收站/D308 停用/broker 探针）与 R42
「投不出去删行、绝不留 queued 孤儿」从此只住一处。

**正向对照的收获全在尺子上**，四条，每条都能再咬人一次：

1. **`openRowMenu` 的 `waitFor` 重试把整个 vitest 冻死 420s，一行汇总都没吐**。
   F1（把「执行这组」整项删掉）是唯一让 7 条新腿同时等待的注入：`waitFor` 每重试一次就
   再点一次 ⋯，每点一次挂一个 antd Dropdown 门户，DOM 永远在变 → React 的 act 队列排不空
   → 测试 promise 既不 resolve 也不 reject → **连 `testTimeout: 20000` 都送不走它**。
   入口被删必须红，不能挂——挂掉的门禁在 CI 上和"跑得慢"长得一模一样。已改成有界轮询
   （10×200ms）并把缺失的 testid 写进失败信息。**规矩：点击有副作用（挂门户/开抽屉）的
   展开类 helper 不许用 `waitFor` 重试点击**；`uiCases`/`adbCases`/`apiSyncSources` 里
   还躺着同款写法，本轮没动它们（不在本轮改动面内），改的时候照这一处抄。
2. **`expect(said).not.toMatch("已入队 0 条")` 是空断言**——`toMatch` 收字符串是**子串**匹配，
   字面量里的中文永远不会命中，这条腿从写下那一刻就没证明过任何事。同一个 session 里
   我第二次踩同一颗雷（第一次是 `not.toMatch("一次跑完|聚合")`）。**规矩：`not.toMatch`
   一律写正则字面量**，需要"永不命中"的字符串参数在类型上就是可疑的。
3. **对照脚本自己也会成为假绿的来源**：第一版用 `subprocess.run(capture_output=True)`，
   vitest 的 worker 孙进程继承并占住管道写端，`ReadFile` 永远等不到 EOF——父进程挂 900s
   后 `TimeoutExpired`，而且**死在还原之前**，把 `uiSuites.tsx` 留在带 F1 注入的状态里
   （我下一轮编辑差点把它当正常文件继续改）。改成每轮写自己的日志文件 + `taskkill /T` 连坐，
   并把 pristine 字节先落一份磁盘备份（内存那份在异常退出时救不回来）。还原靠 transcript
   逐字找回、md5 `56023bee` 对齐后才继续。
4. **判定函数把"绿"一律写成「尺子失效」**，包括基线自证那一轮——基线**就该**全绿，
   于是最后一行日志写着"需要处理：基线不自证"，读日志的人以为扫掠失败了。
   一个只在异常时才该出现的词，不该占用正常态的字符串。

最终证据：前端 6 个注入全红（F1 红 7 条、F2–F6 各红 1 条，基线 29/29 绿），
还原 md5 每轮对齐 `ca533f07`；后端 M1–M5 红 + M6 需双注入才红（两道门，已在腿⑭写明）。

还欠的（要业主点头才能做）：8000 上跑的仍是 455 路径、零 suite 路由的旧 worker，
所以「行内执行后的 run 状态」「幽灵套件 Alert」「真 `suite_unfiled_only` 切片」三处
目前只有桩级/HTTP 级证据，没有真浏览器证据。

### L33 全量 e2e 落地：唯一的红是条死了 76 个提交的标尺；顺手抓到「取消」让回填静默失效

全量 Playwright 第一次在这一轮跑完：**1 failed / 2 skipped / 137 passed（4.9m）**，
`e2e_rc=1`。唯一的红是 `e2e/uiCase.spec.mjs:102` 的 ⑤ 腿——它期望下拉里「上传」是
`ant-select-item-option-disabled`，实发 `ant-select-item-option-active`。

**先判"红的是页面还是我的谓词"，结论是后者，而且死因有案可查**：
`git log -S"1C+ 批次才开放" -- web/src` 指到 `05e5fc2`（G05，76 个提交之前）——那一刀把
`upload/download/switch_frame/switch_window/dialog_accept` 全部开放、执行核给了真实现，
两端 `BLOCKED_1C` 都成**空表**，而"空"本身是被测试钉住的事实
（`web/src/ui/commands.test.ts:88 blocked_1c_is_empty` +
`backend/tests/test_ui_commands.py:102`）。同一轮 `web/e2e/` 只被碰过一次且与此无关。
所以 ⑤ 断言的是一个已经不存在的世界：它绿过、它过期了，但产品没退化。

重写后的 ⑤ 量的是开放之后的两句真话：选项**不** disabled（反向钉——哪天有人把
`upload` 塞回 `BLOCKED_1C`，这条立刻红）、类型真进载荷；以及防线换了 code 但没撤——
缺定位器仍被服务端 422 `missing_element_ref` 拒，并显式断言响应里**不再**出现
`command_not_available`。

`uiSuites.spec.mjs` 补三条跨页腿（①–⑤ 见 §L32，5 条 + 两条阳性对照已提交 `146de2a`）：

- **⑥ 徽标就是取景器**：点套件页的用数徽标 → URL 变 `#/ui/cases?suite=<id>` → 用例页
  真按这个套件切片（组内的在、组外的不在）→ 清掉筛选后地址跟着瘦。两侧各自有 jsdom 腿，
  但**没有任何一条腿真跳过**这一跳——跨页深链是典型的"两边都对、接缝没测"。
- **⑦ 未编组的口径不泄漏**：UI 内部的哨兵 `__unfiled__` 一个字都不许上线，上线的是
  `suite_unfiled_only=true`（`buildListQuery` 是唯一翻译点），且服务端真切片。
- **⑧ 鬼魂套件坦白**：深链指向查无此套件时，警报带 id 前 8 位上屏而不是静默清空；
  点掉之后**新发出的请求**不再携带该 id。

两条自己造的尺子错，都在写这两组腿的当场抓到：⑥/⑦/⑧ 里"清掉后请求瘦了"的第一版写成
`gets.filter(u => u.includes(ghost)).length >= 2 ? "stale" : "clean"` 恒判 clean——
boot 阶段的请求早就落定，谓词读的是过去。改成要求**清除动作之后**必须出现新请求、
且这批新请求不含鬼魂 id（`gets.length > before && !gets.slice(before).some(...)`）。
最终两文件 **18/18 绿（40.4s）**，提交 `a19d14d`。

**真正的缺陷不在这两条腿里，在上一轮全量跑的日志里躺着**（`web/.tmp/p0_full_pytest`/
`p0_full_e2e.log:3259,3269`）：取消一条盖了计划的 run，回填会炸——

```
自动更新功能用例状态失败：run=8eafcfb2-… status=cancelled
String should match pattern '^(passed|failed|error|fake_error)$'
    [type=string_pattern_mismatch, input_value='cancelled', input_type=str]
```

链路：`scenario/engine/runner.py:881` 的终态门收 `cancelled`，:895 把它交给
`core/automation_sync.py:41` 的 `AutomationStatusSyncIn.model_validate`，而
`functional/schemas.py:546-553` 的 pattern 里没有 `cancelled` ⇒ pydantic
`ValidationError` 落进 :63 那个 `except Exception`，只剩一行 warning。**结果是 run 绿、
计划开关开着、功能用例一动不动，且没人看得见**。

这与 D371（身份三件套丢件 ⇒ 非成员管理员触发的 run 在 `ensure_project_access` 被当外人
403、整段回填静默）是**同一族病**：桥把两类完全不同的失败塞进同一个 `except`——
「契约不匹配」（永久失效，每个 cancelled 必炸，是我的代码错）和「下游临时故障」
（该吞、该重试、该只记 warning）。吞掉前者 = 把结构性 bug 伪装成一次性噪声。

**裁定 D458（自主决断）**：终态分三类事实，`passed` 证明跑通、`failed/error/fake_error`
证明跑挂、`cancelled` **什么都没证明**——它既不指向 `completed` 也不指向 `underway`。
所以**不扩** handler 的映射（把 cancelled 映射成任何一个状态都是替用户编造结论），
而是在 `automation_sync` 桥内前置 skip：非"有结论"的终态根本不去敲下游的门。
schema 的 pattern 继续当**事实契约守卫**（它这次真的抓到了东西，不该被放宽来迁就调用方），
同时把「契约不匹配」与「临时故障」分开记日志级别。D458 号全仓零占用（含退役的
`d455`–`d457` 那批），配一条真跑 `cancelled` 的回归腿。

延迟动手的理由是硬的，不是拖延：`tests/test_d322_object_axis.py:256`、
`test_d364_subject_vocab_parity.py:147,191`、`test_d361_adb_error_actor.py:47,80`、
`test_d371_bridge_actor_flags.py:57` 都是**执行时**从盘上读
`core/automation_sync.py` 与 `functional/services.py` 的字节，全量 pytest 正在 27% 爬——
改这两个文件会污染在飞的门禁。

**§L32 末段那句债要就地勘掉**：它把「8000 上还跑着 455 路径旧 worker」写成三件事没有真
浏览器证据，其中两件这轮已由 ⑥/⑦/⑧ 补齐（e2e 车道 8321 + inline 真 chromium 给的），
第三件我一开始顺口写成了「run 行状态已补齐」——**这是错的**：去查 `uiCase.spec.mjs` /
`uiSuites.spec.mjs`，`last_run_*` 与「未运行」全仓零命中。真正没证据的是
`uiCases.tsx:861-866` 的**「最近结果」列**：它读 `ui_case.last_run_status`，写点在
`debug_services.py:483-487` 的终态回写，而这条"执行域写列 → 用例域读出来"的接缝
**一条浏览器腿都没有**（jsdom 侧 fetch 是桩）。补腿 `18b6191`，形状是先钉起跑前
「未运行」再钉跑完「通过」——只断后态，"这列永远显示通过"的 bug 也能绿。
变异自证：删掉 `c2.last_run_status = status` 一行 ⇒ 只有 ⑨ 红、①–⑧ 全绿。
所以这轮之后，§L32 那笔债剩下的**不是行为证据，是可见性**：业主自己的 5173/8000
那份服务没有 suite 路由，重启与否要业主点头（杀的不是我起的进程）。

后端全量 pytest 进度 31%（已见 4 个 F）。判定只认 exit 文件 + short summary，不认进度条。
计划 §9.3 布局门禁（1680/1440/1280 三档、首屏可见列 ≤8、可见列宽合计 ≤
`.ant-table-content` clientWidth、无文字竖排）对这一轮新增页面尚无证据，本轮起补。
尺子纪律照前文：播种**具名项目**并断言每页 `rows>0`（否则分母是空的），以及先注入已知
`+300px` 并要求探针读出 ≥250 的位移，才允许输出任何 `over=0` 结论。
盘点还量出一个前提性事实：**全仓 `tableLayout="fixed"` 只有两处**——基线页
`api.tsx:1345` 与 `adbDiscover.tsx:253`（`api.columns.contract.test.ts:100` 把基线那一处
钉成契约），**这一轮新建的表一张都没写**，`uiSuites` / `defects` / `apiCases` /
`caseReviews` / `plans` 全是 auto。按 D416 的教训（auto 布局的列宽只在空态被尊重，
喂进一行「备注」就能把 1280 视口撑出 1668），量它们**必须连数据一起量**，
否则三档全绿只是"表还没喂过"。溢出这条尺子也得说准：全仓 e2e **有**文档级溢出断言
（`overlays.spec.mjs:34` 的 `documentElement.scrollWidth ≤ clientWidth`，量的是顶栏与
浮层不撑出整页滚动条），但**没有一条读表格自己的滚动容器**
（`.ant-table-content` 的 `scrollWidth - clientWidth`）——而 D416 量过：插 2000px 进 `<td>`
时跳变的是那个容器（0→1446），`td` 自己永远 0。所以 §9.3 是净新增的门禁，
不是将 `layoutOptimization` / `overlays` 的既有读数当证据。

### L34 §9.3 布局门禁落地：三条尺各自注入已知量才敢报零；顺带抓到两笔后端真缺陷（D458/D459）

计划 §9.3 那一格补上了：`web/e2e/layoutParity.spec.mjs`，三档视口（1680/1440/1280）×
五页 + 跨项目页 `/#/projects`，**1 passed（12.7s）**，提交 `5511bc5`。实测读数全绿：
`over` 十六个「页×档」组合恒 0；`cols/first` 上限 8（`/#/api` 8/8、`/#/api-cases` 7、
`/#/api-sync-sources` 5、`/#/ui/suites` 6、`/#/ui/reports` 8）；`/#/projects` 喂到
**rows=1000** 仍 over=0、7 列。所以 AGENTS.md §6 那句「首屏可见列 ≤8」对业主已验收的基线页
是**实测成立**，不需要开特例。1280 档 `/#/api` 掉到 6/6 不是列丢了量不到——
是 `shared/useNarrowColumns.ts`（`(max-width: 1439px)`）收起两个最低优先级列，
同一档 `rows` 仍是 3。（我第一版把这句写成「响应式列隐藏生效」，`grep responsive api.tsx`
零命中才去找到底是哪个文件——机制假话别写进注释。）

**两条尺子中过两次同一类假绿，值得单记**：竖排尺前两版分别按 `Range.getClientRects().length`
与按 `top±2px` 去重，把基线 `/#/api` 在 1680 下报成 15 格、6 格竖排（实际全是单行）。
根因是 `getClientRects()` **每个行内盒给一块矩形**——同格的相邻 `<span>`/`<Tag>`/图标
即使同处一行也给多块，而图标垂直居中时 `top` 能差 3–4px。最终按**垂直中线 ±8px 聚类**
（同盒中线相距 <8px，真换行至少差一个行高 ≈20px，这条线分得开）。判据用比值不用绝对高度：
`每行平均不足 2 个字`才算竖排，不受字号与 padding 影响。
但真正的纪律不是"改对了"，是**改完仍然自证**：`stackCtl` 把某格 ≥6 字的真文本塞进
`width:10px;word-break:break-all` 的离屏盒子——那是"必竖排"的已知量，抓不到就硬停。
否则 `stacked=0` 与"尺子失明"在日志里同形。溢出尺同款（撑 +300px 要求读出 ≥250），
列数尺加 `cols>0`（否则 `firstScreen=0` 让"≤8"白过）。读数表挪进 `finally`、
失败行在硬断言**之前**入表——第一版就是栽在这：api-cases 空表抛错，同档另外四页的读数一个字没留。

**这条门禁的头条战果不是 CSS，是后端 500**：`/#/api-cases` 分母 `rows=0` 熬到 15s 超时，
顺着挖到 `GET /api-case-view` 一直在 500——`case_view_services.py` 反射 `run_record` 时漏了
`project_id`，而 :131 按它过滤，SQLAlchemy 在**构造查询时**就 `AttributeError`。
它从 `4ed789e` 活到今天有三层掩护：前端 `apiCase.ts:42` 带 `silent: true` 把 500 咽成空表、
全仓 `tests/` 里 `case_view` **零命中**（这端点一条测试都没有）、jsdom 侧 fetch 是桩。
补 `tests/test_d459_api_case_view_run_projection.py`（2 腿，跑通），反射形状照
`home_services.py:47` 的先例（`RunRecord` 是 `ProjectScopedMixin`，`execution/models.py:16`）。
写这条腿时踩到自己编 API：回收是命令式 `POST /{id}/delete`，我用了 `DELETE` 吃 405，
照 `test_api_def_recycle.py:42` 的既有形状改回并写明出处。

**D458 落地**（裁定在 §L33，动手在这一轮）：`core/automation_sync.py` 前置 skip 分成三档日志——
非结论终态（`queued/running/cancelled`）记 INFO 直接返回、词表漂移记 WARNING、
下游临时故障仍走那个吞异常的 `except`。**skip 必须落在 `model_validate` 之前**：
先前它在 try 里，pydantic 的 pattern 拒绝被同一个 except 吞成带 trace 的 warning，
于是「用户取消一次执行」与「回填链路坏了」在日志里长得一模一样（实测那条 cancelled 就是这么
把真故障淹掉的）。词表在 core 自己写一份不是复制粘贴——import-linter 契约
「core 不得依赖 modules」（`pyproject.toml:179-183`）永远不许 core import execution 的
`RUN_STATUS_PATTERN`，所以两份词表的一致性改由测试逐词对账。
`tests/test_d458_cancelled_no_backfill.py` 4 腿：静态 AST 对账 + 真跑一条 adb run 到
`running` 再经 cancel bus 取消（断 run 终态 `cancelled`、**零条**「回填失败」warning、
恰好 1 条跳过 INFO、行为上 `case_status` 与 `updated_by` 哨兵纹丝不动）+ passed 对照腿 +
未知状态腿。schema 的 pattern 继续当事实契约守卫，**不放宽来迁就调用方**。
四发变异自证：删 skip 门 ⇒ 只有取消腿红；从 `_NON_CONCLUSIVE` 摘掉 `queued` ⇒ 只有对账腿红；
让桥静默 `return` ⇒ ②③④ 三条一起红（证明 ③ 钉的是行为不是日志）。

**全量 e2e 基线转绿**：**143 passed / 0 failed / 2 skipped，`rc=0`（5.0m）**。
剩下的两条 skip 是 `mixedScene.spec.mjs:173,244` 的 `test.skip(!backendHasAdb(), …)`，
本机后端确实没接 ADB，属诚实条件跳过，不是被 `annotate` 掉的债。

**后端全量 pytest 换了跑法，并且当场又抓到一次假绿**。上一轮单发 `pytest tests`
在 60 分钟任务上限处被杀于 47%，日志里 0 条 `FAILED`——进度条看过 5 个 F，却一个字都分诊不了。
新驱动 `.tmp/p0_batch_pytest.sh` 按**每文件用例数**（不是字节数：字节/用例的散布是
p50 1679 到 max 23031，12 倍差距，而固定夹具开销才是主要成本）贪心装箱成 8 批、
每批约 423 条，各自一份 log + exit，可续跑；不写 `-x`（一红就停等于后面几百个文件
一个字不剩），`--maxfail=50` 只是止损上限。
**第一发八个批次全部 `rc=4` 秒退**，清单是 python 写的、忘了 `newline="\n"`，
每行带一个 `\r`，pytest 报「file or directory not found: tests/xxx.py」且第一个文件就退。
而当时的续跑判定只认"exit 文件里有没有 `pytest_rc=` 这一行"——八个"根本没跑"的批次
会被当成已判决跳过。**"跳过"与"通过"同形，是一轮假全绿的完整配方**（与 memory
`tooling-false-green` 同族）。现在只认 `rc=0/1` 为判决，读清单时 `tr -d '\r'` 当场削。
串行不并行是硬约束：conftest 会话开头 `DROP DATABASE`，同 schema 并行等于互相删库；
Redis 侧无冲突（测试用 fakeredis，全仓零 `flushdb/flushall`）。

### L35 八批判决分诊完：七处是门禁要我显式承认的账，一处是产品真缺陷（DATETIME(0) 四舍五入）

八个批次全部落地：`rc` 依次 1/1/1/1/1/1/0/0，`driver_rc=0`，去掉重复的只剩 6 个失败点。
分诊下来七处是"门禁故意要我停下来签字"，一处是产品里真错了——**而唯一那处真缺陷，
我前面给了它两个错的定性**。

**① 真缺陷：`created_at` 是 DATETIME(0)，MySQL 写入把微秒四舍五入，报表把刚建的资产判成未来的。**

`test_f_report_definition` 三档红，症状都是 `rows` 为空。我先猜"G16 module 维取数有缺陷"，
单跑一条 ⇒ 绿；于是改口"测试隔离问题"，还写进给业主的表里标成"这条最可疑"。
**两个定性都错**，错的根因是同一个：我把"单跑绿"当成了证据，而这道的触发条件是
seed 落在哪半个秒里——`…:05.700` 落库成 `:06`，比创建时刻大一秒。所以单跑绿不是一次判决，
是一枚硬币。**"某条测试单跑通过"只能证伪"必红"，永远不能证明"没有缺陷"**；
凡是"整文件连跑红、单跑绿"的症状，先怀疑时刻相关，别急着挂"隔离"这块免查牌。

量到底用的是 information_schema 的 `datetime_precision = 0` 加一发探针
（`INSERT … '10:00:00.600'` 读回 `10:00:01`）。先例其实早记过：
`test_d183_plan_links.py:390` 的 `_backdate` 注释写的就是同一条舍入，只是那次红在断言上、
修的是测试基准（`refresh` 之后再读），这次红的是**取数谓词**——同一个物理事实的两副面孔。

修法不是把窗口放宽：口径是"截至此刻"，此刻之后的本来就不该算。缺的是**上界归一**，
`daywindow.window_until_naive()` = `floor(秒) + 1s`。+1s 是推出来的不是凑的：已提交的行
落库值 ≤ 此刻 + 0.5s，能盖住它的最小秒刻度就是 `floor+1s`；多出的不足一秒只会吞掉并发落库的
同一瞬，而那本该算进"截至此刻"。回归钉把两个时刻都摆成显式常量，绕开时钟：
旧上界必丢行（缺陷腿）、新上界必收行（修复腿）、倒拨到 +1s 之后的行照旧被挡（反向对照）。

**② 链头 pin 的账实际是六处，不是三处也不是四处。** 每补一处就发现还有：预编译清单三处、
grep `"0098"` 加一处、最后 grep `heads == {` 又加两处（`test_schedule_models.py:204`、
`test_role_services.py:381`）。而我此前断言前者"动态推链尾、不用改"是**假话**——
`:204` 是硬钉 `{"0092"}`，那个文件里真在动态推的是另一条 `test_down_check_script_knows_the_head`。
教训是**"这个文件我看过"不等于"我知道它钉在哪"**：报"某文件不需要改"之前，
要么给行号，要么重新打开。字面量本身是刻意的（§14：动态派生在有人删迁移时仍绿）。

**③ `.tmp/` 的路径自己咬了一口。** 我去仓库根 `ls .tmp/` 找不到 `p0_b*`，
就当真判定了"驱动和日志一起没了"，并据此起了一段排查。驱动 cwd 是 `backend/`，
所有东西一直在 `backend/.tmp/`。找回路径的办法是拿 `Get-CimInstance Win32_Process`
把父 bash 的命令行打出来。**目录不存在 ≠ 东西丢了**，尤其在 cwd 会变的脚本上。

**④ `.exit` 在批次**开始**时就写，只有 `pytest_rc=` 那行才是判决。**
中途把"有 exit 文件"读成"这批跑完了"，会重演 §L34 那轮八批 `rc=4` 假全绿的配方。
驱动的续跑判定已经只认 `rc=0/1`；我这轮又顺手把它跑实了一遍：归档旧判决到
`.tmp/prev1/` 再全量重跑，`all-batches-end` 才算完。

**⑤ 词法普查的第 8、9 份抄本（d367 门是对的）。** 后端 `importer_jmeter.py` 为判 `#{var}`
能不能转 `${var}` 手抄了一遍 IDENT 字符类，且该文件里出现 4 次（含 2 处 docstring 字符串），
**根本注册不进 S2**（它要"每文件恰好一份"）⇒ 只能派生：`shared/vars.py` 新增 `IDENT_CORE`
（同一条 `_group_body(_PAT.pattern)` 腿，§206.4 第 2 项禁止重抄），docstring 里的裸字符类
也得改掉——docstring 是字符串常量，S5 扫的是整份文件。前端 `api/uiSuite.ts` 那份没有可导入的
权威（权威是 py 模块）⇒ 走"进 `FRONTEND_SITES` + S3 逐字节对齐"，与已在册三处同构：
**权威改了它照样红，只是红在比对而不是红在导入。**

**⑥ d110 权限哨兵新增 10 条 `POST + :read`，全部登记前先自己读函数体。** 用 AST 扫每条服务
的全部 `Call`：零 `session.add/commit/flush/delete`、零外呼（`workspace_quota_check` 委托的
`check_quota` 一起扫）。名单里写的是**行号**不是形容词，因为门的 docstring 自己说
"判真伪仍然要读函数体，这一步脚本代不了"。反向腐烂腿要求每条**至今仍可疑**，
所以将来摘条必须连着改权限位，不是清名单。

**⑦ 1c 的断言用名字后缀当尺子，把两条真只读的 `*_batch` 判成了写工具。**
`_list/_get/_tree/_references` 白名单不知道"读动作也可以叫 batch"。名字不是权威属性、
`effect` 才是（`registry.py` 的 Effect 三态 + dispatcher 的 PLAN 门都吃它），改按 `effect` 判。
**变异实测**：把 `ui_case_run_summary_batch` 的 `effect` 改成 `write`，本断言立刻红并点名，
其余 8 条全绿——证明新尺子既抓得住泄漏也不会连坐。改完把源码恢复原样，并用
`git diff` 确认只剩行尾噪声（`sed` 会把 CRLF 改 LF）。

**⑧ d372 身份快照分母 70 → 75，五个新站点逐个签字。** g04 的 `'u'` 是 `ui_case_resolve`
（`http=None` 的内部件）直调时造的合成假人，库里没人，与 `'d351-sys'` 同档；
g25 的 `'u-gate'` 与 g10 生命周期档的 `user.id` 走 `WILDCARD_FOR_REAL_ID_ALLOWED`，
依据是**被测的那两道门全链零处读 `ctx.perms`**（`quota_gate` → `workspace_quota_check` →
`check_quota` 逐层核对；`ensure_project_writable` 只 select `archived`/`deleted_at` 两列）——
这条理由将来能被推翻，正是白名单该有的形状。分母用门自己的扫描器量，不手数：
`_census()` 直接给出逐格增量，每一格 +1 都能追到一个具体站点。

**留下的债**：全量 Playwright 还没在这轮之后重跑（143/0/2 是 `9bb3e2c` 之前的基线，
不能当现在的凭据）；`.tmp/prev1/` 与 `.tmp/` 本身要业主点头才能删；8000 要不要
用 `dev_backend.py` 重启也还等业主；§9.3 布局扫描还差六页没有表级 testid（清单在 §L34 末）。

### L36 全量 pytest 八批全绿（3929 passed / 0 failed / 12 skipped）；顺带勘掉我自己两条错话

**判决**：`.tmp/p0_batch_pytest.sh` 第二轮，17:07:24 起跑、19:15:15 `all-batches-end`，
八批 `pytest_rc=` 逐条为 `0`，`grep -c FAILED p0_b{0..7}.log` 八个 0。
合计 **3929 passed / 0 failed / 12 skipped**（上一轮 3913 / 15 / 12）。

**分母对齐才算判决，`rc=0` 本身不算。** 两遍 collected 分别是 3940 与 3941，
差 1 —— 就是 §L35 新加的那条 DATETIME(0) 钉；`3913 + 15 = 3929`，
15 条红逐条回到通过位、一条新钉进来、skip 数一位没动。三个数各自对上，
"绿了"才不是"少跑了"的另一种写法。逐批复验同一条尺：b3 上一轮 `1 failed + 437 passed`、
本轮 `439 passed`，与"该文件 +1 条测试"（`git diff 9eef910~1..HEAD` 只加了一个
`async def test_`）严丝合缝；b4 479→479、b5 423→423 的 collected 一字不变，
说明 d372/d367 那些**在册表**的改动没顺手造出或吃掉一条用例。

**① 提交时间 ≠ 落盘时间，我上一条理由用错了却撞对了。** 我曾写"本轮起跑晚于全部修复"，
凭的是提交时间——而 `9eef910`…`adeb812` 五发的提交时间是 17:10:11~17:10:34，
**晚于** 17:07:24 的起跑。pytest 读的是磁盘不是 git，所以那条理由的证据根本不成立。
真正成立的是 mtime：`git diff --name-only 9bb3e2c..f8abcc7` 里每个后端/前端文件
最后写入都 ≤17:04:49（`daywindow.py` 17:02:12、`report_definition_services.py` 17:02:39、
`test_f_report_definition.py` 17:04:49，其余在 16:4x~16:5x），起跑后唯一被写过的文件是
本台账（17:11:15），而没有任何门禁按文本读它（§L35 已核）。
⇒ 口径：**判断"某一轮测试跑的是哪份代码"，看 mtime 或内容哈希，别拿提交时间当证据**；
提交时间只说明我什么时候想起来要按保存。

**② §L35 末那句"清单在 §L34 末"是断头指针，而"缺表级 testid"是假前提。** `sed -n '1056,1122p'`
里 §L34 一个字都没列过那六页，全 `docs/*.md` grep `uiSuites.tsx:281` 也是阴性——
那份清单只存在于我当时的对话上下文里，写台账时当成了"已经记过"。
更要紧的是前提错了：§9.3 的 `measure()` 取的是**文档级** `.ant-table-content`
（`e2e/layoutParity.spec.mjs:61`），整套尺子（溢出 / 首屏列数 / 竖排 / 工具栏）
没有一个 testid 作用域 ⇒ **补表级 testid 一页也扫不出来**。
表级 testid 在别的门里确实有用，但那是另一件事：`pageLayout.contract.test.ts:128-136`
要 `plans-table` / `schedules-table` 的包装层带 `tp-fill-body`，钉的是满高链不在包装层断掉。
⇒ 已量到的实情：`/#/api-home`（`apiHome.tsx:157` ← `home_services.py:198-205` 的
`recent.items`，谓词是**时间窗内的 `ApiDefinition`**）、`/#/workspaces`
（`WorkspaceTab.tsx:227`）这两页补进扫描清单即可，播种两条 HTTP 就够
（`POST /system/orgs` → `POST /system/workspaces`；`OrgIn.code` 是
`^[a-z0-9][a-z0-9_-]*$` 且 `org.code` 有真唯一约束（`test_org_workspace_tables.py:49`），
所以**必须小写且每轮唯一**，否则第二跑撞 409，会被读成扫描器的 bug）。
`/#/system/dashboard` 不进这张尺：它既没有 `<Table>` 也没有工具条容器
（`systemDashboard.tsx:26-31` 只挂一张卡），四条尺全无出处——sweep 硬断言
`rows>0`/`cols>0`/≥6 字格子/工具条（`layoutParity.spec.mjs:229-246`），
硬塞进去只会红在"这页不是列表页"上。它的诚实口径另有钉：
`SystemDashboardTab.test.tsx:82-88` 已断 `null → 「未加载」` 而同屏他格仍是数字。
workbench 待办两表（`workbenchTodo.tsx:103,126`）谓词是计划挂接的用例与待评审
（`workbench/services.py:399-410`），`insertRunDirect` 喂不出行，要单独一步建计划+挂用例。

### L37 全量 Playwright 在新代码上重跑：143 passed / 0 failed / 2 skipped（基线不再是"旧基线"）

**判决**：`dist/` 用 `vite build --mode e2e` 重建（`dist/probe.html` 在场）后
`npx playwright test`（`workers: 1`、5.0m）落在 **143 passed / 0 failed / 2 skipped**，
`--list` 的 `Total: 145 tests in 40 files` 与之严丝合缝（143+2）。
车道全程自起自收：前端 5321（`vite preview --strictPort`、`reuseExistingServer: false`）、
后端 8321、靶子 9999，一个都没碰 5173/8000。

**先拦下来的一次假跑**：第一次 launch 直接被 `globalSetup` 的 dist 新鲜度门打死、
**0 条没跑**，报错点名 `uiReports.tsx`（改于 04:24:08Z）比 `dist/index.html`（02:03:14Z）新。
这道门是对的——5321 上服务的是 `dist/` 快照，不重建就是在拿上一份构建冒充现在。
⇒ 口径：**e2e 前置是"先 build 再 test"，不是 `playwright test` 一步**（`pnpm e2e` 那个
script 把两步写在一起不是没原因）；绕开它 = 测旧代码还全绿。

**145 这个数一字没动，是"没动"而不是"刚好"。** `git log 9bb3e2c..HEAD -- web/e2e` 为空 ⇒
这 7 发提交里**一个 e2e 文件都没碰**，spec 与基线逐字相同，测试总数当然不可能变。
基线自 `c512c4e`（第四条尺）以来就没再长过。真正变的是被测代码：
`git diff 9bb3e2c..HEAD -- web/src backend/app` 只有 5 个文件（`daywindow.py`、
`report_definition_services.py`、`importer_jmeter.py`、`shared/vars.py`、`uiReports.tsx`）。
⇒ 所以这一轮证明的是"那 5 处改动没把 145 条里任何一条碰坏"，
**不是**"P0 那批新功能都有 e2e 覆盖"——新功能没有配新的 e2e 用例，这是下一批要还的债。

**2 条 skip 是有条件的、不是恒跳**：`mixedScene.spec.mjs:173,244` 的
`test.skip(!backendHasAdb())`，探针是 `TP_ADB_PATH` 指的文件在不在
（`mixedScene.spec.mjs:51-54`）。本机没配 → 合理跳过；配了 adb 的机器会真跑。

**§9.3 扫描这轮真量到东西**（不是"没数据所以绿"）：三档视口 × 5 页 = 15 组，
每组 `over=0 / stacked=0 / wrapped=0`、首屏列数 ≤8（1680 下 `/#/api`、`/#/ui/reports`
顶到 8 列，正好卡在阈上）；四条尺每条都在同一次运行里自证——宽度尺"塞 N 字→N 行抓到"、
工具条尺 69→109px。`rows>0` 硬断言让"空表混过去"这条路也封着。

**顺手补的一颗真钉子**：`adeb812` 给 `uiReports` 详情加了「（跳步不计入分母）」，
注释声称与 `reportDetail.tsx:729` 逐字同一份，但全仓 grep 只有两处渲染、**零断言**
（`reportDetail.test.tsx:237-252` 只钉数字同源，没钉这句话）。已把两份句子加进
`pageLayout` 的诚实口径门，并用变异验证它能红（把 `uiReports` 改成「（跳步不计）」当场报
「丢了这句真话」，改回后全量 vitest 3538 passed / 241 files）。
局限说清：两边同时改成同一串，这枚字面同源门锁不住。

### L38 §9.3 补到最后一类页（workbench 待办）+ 全量 Playwright 145/0/2；顺带勘掉我自己写的两个会烂的数

**全量 Playwright 判决（新代码 + 本轮所有 spec 改动之后）**：`145 passed / 0 failed / 2 skipped`，
`PLAYWRIGHT_EXIT=0`，5.0m。 collected 147。比 §L37 记的 `144/2` 正好 +1，那一条就是本轮新加的
workbench 待办腿（`layoutParity.spec.mjs:464`）。两条 skip 仍是 `mixedScene` 的
`test.skip(!backendHasAdb())`，本机无 adb → 合理跳过（口径同 §L37，没变）。

**§9.3 这轮补的四页腿**（都不动 5173/8000，走 5321/8321 自己的 e2e 车道，不需业主点头）：
- `/#/api-home` 三档 `cols=4 first=4 over=0 rows=3 bar=24`，条尺自证 24→72px 抓到；
- `/#/workspaces` 一档 `cols=6 first=6 over=0 rows=5 bar=69`（跨项目页，与 projects 同处理）；
- `/#/system/dashboard` 无表无工具条，只用文档级 `scrollWidth<=clientWidth` 那条非表尺；
- `/#/workbench/todo` 三档 `cols=2 first=2 over=0 rows=1`，**工具条尺显式跳过并留痕**
  （读数表画 `bar=- 条尺[跳过：非列表页]`，与"尺子瞎了"不同形）。分母走真谓词
  （`exec_todo_src` = 计划挂功能用例 + `executor_id=我` + 该 link 无 `PlanFunctionalExec`），
  `insertRunDirect` 不是它的输入，所以播种是 functional-case→plan→case-links→assign 四步 HTTP，
  第三条腿由"新建关联不可能已有执行记录"天然满足。四步一次过。

**三个本轮修掉的真东西**：
1. `parkBallAway` 在第二档视口硬失败「悬浮球没挪开」——不是球赖着，是 `setViewportSize` 后
   球的落点由 React 在 resize 事件里重算，helper 读早一次拿到**上一档视口**的坐标
   （1680→1440 后 boundingBox 仍报 x=1612，右缘已出屏），`mouse.down` 落在窗口外 → 拖动压根没开始。
   改成先等 boundingBox 回到视口内再按，始终不出视口就抛硬错。探针 spec 用完即删。
2. `dumpReadings` 把 `/#/api-home` 印了 6 遍——模块级 `READINGS` 从不清空 + 两个 print 点。
   改成 `splice(0, len)` 取一次清一次。
3. 播的组织/空间会漏进常驻 e2e schema（`rows` 会一跑一涨）——补了显式
   `system/workspaces/delete` + `system/orgs/delete` 收尾，复跑确认 `rows=5` 稳住不再涨。

**勘掉我自己写的两个"加一页就烂"的数**（`eb28e89`，纯注释，无逻辑改动）：
`layoutParity` 里 "ListPanel 的 26 个列表页" 实测是 **28**（传 `toolbar=` 的 ListPanel 页 28 个，
`grep -l "import.*ListPanel" | grep -v test` 与逐个 `grep toolbar=` 两法互验）；"当前 16 个读数恒 69"
本轮实测是 **69→109px 34 条 + 24→72px 6 条**。两处都删数、不换数——上面那句判据本身闭合
（两条选择器各管一种宿主、涨档直接体现在读数表），不需要一个会过期的个数背书。这正是 §L36
"证书文件名不是证书的身份"同族病：把会变的观测写进本该恒真的说明里。

**§9.3 还剩多少（诚实分母，别再说明年再做）**：以 `ListPanel`/`ListToolbar` 为"列表页形状"的口径，
`src/pages/**`（含 `api/` 子目录）非测试文件共 **29** 个；表尺已量到 **6** 个
（`api` `apiSyncSources` `uiSuites` `uiReports` `projects` `api/ApiCaseView`）。
**未量的 23 个**：`adbCases adbDevices api/ApiMockTab caseReviews datasets defects files
functionalCases mock notifyChannels performanceCases performanceReports plans projectVersions
publicCases reports runs scenes schedules taskCenter uiCases uiElements versionView`。
每一条都要单独播种才出得来 `rows>0`（`sweep` 的 `rows>0` 是硬停，空表混不过去）——这是下一批 e2e 的活。

**还欠的债（复述，不是新账）**：P0 那批新功能**没有配新的 e2e 用例**——147 条里的绝大多数早于
P0 功能。本轮只给"版式/布局"这一类补了腿，功能语义的 e2e 仍是空白。全仓 67 条路由里 e2e 目前
文本触达 34 条。下一批要还的是这两笔：①23 个列表页的表尺腿；②P0 新功能的语义 e2e。


### L39 G01 语义 e2e 闭环 + 顺手挖出「删组织把空间删成孤儿」；并勘掉 §L38 那个我自己算错的分母

**这条 spec 证明的是 pytest 证不到的那一段**（`web/e2e/workspaceQuota.spec.mjs`，`86eae7f`）。
`tests/test_g25_quota_gate.py` 钉的是 HTTP 口上的软放行/硬 409，
`test_g1_workspace.py::test_workspace_roles_scope_and_isolation` 钉的是逐空间授权矩阵——全是 API 级。
而本仓最大的假门形状恰恰是「配额页能设、能显示、但不拦任何东西」（`shared/quota_gate.py` 头注原话），
所以要在真浏览器里走**真表单 → 真保存 → 真换页 → 真点新建**，证「页面输入框里存的数字就是创建门读的那个数字」：
页面填限额 1 → 软模式照样建到第 2 条且页面用量显示「已用 2」、告警写明「未开硬拦截，只告警不阻断」→
同一抽屉翻成硬拦截 → UI 点「新建接口」撞出的红字含「配额超限」「上限 1」，且 409 之后列表里没有半条脏行
→ API 直连撞同一扇门（409 `quota_exceeded`，同一句文案）。第二腿证空间管理员**自己**在页面把限额改成 7
真能落库（`quota/get` 回读 `limits.api === 7`），别人的空间读 403、改也 403。连跑两次 `2 passed`、零残留。

**清残时挖出的真缺陷**（`ccfa765`）：`org_delete` 只拦「默认组织」和「名下还有项目」，
**不拦「名下还有空间」**。而 `workspace_list` 对非系统管理员是 inner join `Org`
（`workspace_services.py:145-158`）、`_require_read` 也要经 Org——于是删掉组织把它名下的空间
变成**列不出来也就删不掉**的孤儿行（`Workspace.org_id` 无 FK、无级联，`models.py:74`）。
这不是理论风险。可证的读数是清场那一刻的 dry-run：**能列出来的空间 3 条、组织 4 条，另有 2 条
列不出来的空间**（`1b691e71…` `d40972f3…`）——它们就是我这两跑中途失败漏下的。先把组织删了再回头删空间，
这 2 条就从此列不出来、只能拿库里的 id 直递 delete 口才收得掉。**一个用户点「删除组织」也会撞出同样的两行**。
补 409 `org_has_workspace`（先删空间再删组织）+ 一条 pytest
（断 409 且 409 什么都没改、删完空间组织才删得掉）。

**三条写 spec 的教训**（每条都对应一次真实失败，不是假想）：
1. **抽屉异步回填会把提前填的数字冲掉**。QuotaTab 挂载后异步拉 `quota/get`，回填是 `setLimits(服务端那份)`；
   抢在它落地之前填 `quota-limit-api`，打的「1」会被那份 `null` 洗成「不限」——首跑 `quota-exceeded`
   压根不出现就是这个。人眼看见的是「数字闪一下就没了」。修法是先等 `quota-label-*` 出现「已用」再动手，
   这句等待的语义是「眼前这份已经是库里的了」。
2. **`getByText("配额")` 在 Tabs 容器里必然撞严格模式**：空间名本身含「配额」，行名、组织名一起被捞进来
   （叠上第 3 条的残留，实测一次匹到 17 个元素）。按 `getByRole("tab", { name: "配额" })` 点签。
3. **平台级对象漏删会被下一跑继承**。`testpilot_e2e` 跨跑常驻，中途失败不清就是给下一跑埋行
   （配额页一多行，上面那条严格模式撞得更狠）。加了 `created[]` 登记 + `afterEach` best-effort 回收，
   收尾函数仍用断言式删除——漏删是要报红的债，不能只靠兜底静默。

**勘误 §L38 的分母，并且先勘我自己**：§L38 line 1326 写「全仓 67 条路由里 e2e 目前文本触达 34 条」，
`67` 是错的。路由是 `app.tsx` 末尾那个对象数组，逐条数：**69 个 `path:` 字面量 + 1 个 `{ index: true }` = 70 条路由条目**，
与同文件 `element:` 计数 70 **互验相等**；去掉壳 `/`（RequireAuth+Shell）与 catch-all `*` →
**68 条页面路由，e2e 文本触达 34、未触达 34**。
更要紧的是过程：我第一版审计脚本把 `plans` 与 `plans/:id` 归一化折成同一条，算出「触达 33 / 未触达 36」——
**为了省事做的归一化直接把分母压掉了**（参数路由是不同的可达 URL，不该折叠）。两个数都不对，
而错的根因是同一个：分母没有自证口径。这次留下的自证是 `path 字面量数 + index 数 == element: 数`，
不成立就说明数漏了或数重了（本轮第一次跑就是靠这个差 1 抓出「注释里那句 `{path:"*"}` 也被正则捞进来了」）。

**模块开关不记这笔债**：`module_disabled` 在 `test_g1_quota.py:159/184/197`、
`test_g25_import_gate.py:77`、`test_g25_perf_quota_gate.py:252`、`test_g25_quota_gate.py:107`
都有 409 断言，API 口已钉死；缺的只是浏览器腿，风险等级低于下面这两笔，不单列。

**还欠的债（口径换成分母可自证的版本）**：①§L38 记的 23 个未量表尺的列表页，每条要单独播种才出 `rows>0`；
②34 条未触达页面路由的语义 e2e（清单：`workbench/focus` `workbench/creation` `plans` `plans/:id`
`defects` `defects/:id` `functional/cases` `functional/cases/:id` `reviews` `reviews/:id` `files`
`task-center` `me` `messages` `mock` `plan-reports/:id` `analysis` `track` `settings/system-parameters`
`orgs` `adb/platform` `performance` `performance-reports` `performance-reports/:runId` `public-cases`
`project-versions` `environments` `integrations` `resource-pools` `plugins` `user-groups`
`projects/:id/home` `version-view` `/share/:token`）。

**全量判决**：

- **Playwright**：`147 passed / 0 failed / 2 skipped`，collected **149**，`PLAYWRIGHT_EXIT=0`，5.2m。
  collected 从 §L38 的 147 涨到 149，正是本轮 +2（G01 两腿）。两条 skip 仍是 `mixedScene` 的
  `test.skip(!backendHasAdb())`，本机无 adb → 口径没变。零残留是**从日志里数出来的**，不是"跑绿了所以干净"：
  `system/workspaces/delete` 与 `system/orgs/delete` 各 4 次、**全 200、无一非 200**
  （G01 两腿 3 空间 + 3 组织，layoutParity 那腿 1 空间 + 1 组织，正好对上）。
- **pytest**：这里给的是**分解式判决，不是单发全量的汇总行**，两者不许混着引用——
  八批 17:07→19:15 逐批 `pytest_rc=0`，合计 `3929 passed / 0 failed / 12 skipped`，但**它跑的是
  改动之前的代码**（`find -newermt "2026-12-09 17:07"` 只捞到 `tests/test_g1_workspace.py` 20:45
  与 `app/modules/iam/org_services.py` 20:46 两个文件，都晚于起跑）。补的两块：
  ①影响面——`org_delete` 全仓只被 4 个测试文件调用（`grep` 同时确认 `app/` 与 conftest **无间接调用点**），
  这四只横跨 b0/b1/b6/b7，一起跑 `22 passed`；②阳性对照——collected **3941 → 3942**，
  `+1` 那条就是新钉且它 passed。`3929 + 1 = 3930`，与 collected 3942 − 12 skip 严丝合缝。
  所以"b6 那 35 分钟不必重跑"不是偷懒，是**影响面被证明只有 22 条**；单凭"改动很小"跳过重跑才是偷懒。
- **单发全量又死了一次，死法与 §L36 记的同一种**：这轮先用 `pytest -q` 单发，撞 3000s 后台上限被杀在
  **34%**，而日志经 `| tail -15` 缓冲 → 被杀时**盘上 0 字节**，连"跑到哪"都得靠另开进程查 CPU 增量才知道。
  ⇒ 两条硬规矩再确认一次：全量后端一律走 `.tmp/p0_batch_pytest.sh`（被杀只丢在飞那一批）；
  **任何长跑命令的 stdout 直接重定向落盘，不许接管道**（本轮 Playwright 就直写 `.tmp/pw_full.log`，
  546544 字节全程可见）。

**顺手勘掉 `ccfa765` 提交说明里的一个数**（提交已落盘改不了，这里就地更正）：它写"实测到 4 条这种行"，
实情是**孤儿 2 条**（`1b691e71…`、`d40972f3…`）。4 是我自己那两跑失败漏进库的**平台对象总数**
（3 个可见空间 + 4 个组织，另有 2 条已成孤儿）。把"漏了几行"写成"孤儿几行"正是 §L38
"把会变的观测写进本该恒真的说明里"的同族病——按 4 引用会误导下一个清点 e2e 库的人。


### L40 §L39 债务②首笔还款：计划主链 e2e 走穿；并把 §L39 那个「触达分母」的尺子重铸落盘

**新增 `web/e2e/planChain.spec.mjs`（`1c04fdf`），全部 151 collected / 149 passed / 2 skipped**
（5.1m，`.tmp/e2e-full-planchain.log`；+2 条恰好全来自这份 spec，Scoped 先跑 2 passed / 11.5s）。
计划域五条路由（functional/cases、plans、plans/:id、报告快照、状态机）此前 e2e **零触达**，
评审页也只被导航路过。两个用例都立了两条自纪律：**UI 与 API 各写一半**（页面负责导航与操作，
每个期望值只认 `asUser` 回执或字面量，绝不从页面上读回来再断言页面）；**取数只认后端原值**。
主链走穿到快照语义：生成报告后把用例乙翻成通过，断言**报告仍是 failed=1/pass_rate=0.5**
（快照不活）而**计划活动状态 pass_rate=1**——两条都断，缺后者时前一条是假绿（本来就没变过）。

**这条 spec 里最值钱的三个发现（都是等待点/键的坑，下一个人不必再踩）**：
- **`data-testid` 落在 `<Modal>` 上≠可断言可见**。`plan-func-exec-modal` 挂在 antd 的
  `ant-modal-root` 包裹层：失败快照的 a11y 树里 `dialog` 与「保存结论」按钮明明都在，
  `toBeVisible()` 仍连读 14 次 `hidden`——包裹层没有可判定的盒子。正确等待点是**弹窗内真按钮**
  （`plan-func-exec-ok`）；关闭断言落在同一按钮的 `toBeHidden` 上（execModal 带
  `destroyOnHidden`，关闭=整棵移出 DOM，判真成立）。与 memory `wait-point-shell-rule` 同族。
- **计划详情的行 testid 按 link_id 键**（`plan-link-row-<id>`、`plan-func-exec-<id>` 的 `<id>`
  是 `PlanCaseLink.id`，`linksTab.tsx:312/406/422`），不是用例 id——脚本必须先从
  `GET plans/{id}/case-links` 建 `subject_id→link_id` 映射再点行。
- **`forceRender: true` ≠ 可见**：报告 tab 的 pane 一直在 DOM 里但是 hidden，不先点
  `plan-tab-reports` 就点 `plan-report-generate` 会撞「intercepts pointer events」。

**重铸 §L39 的触达分母，并把尺子本身落盘**。§L39 报「34/68 未触达」时脚本没存，这次尺子进仓：
`web/scripts/audit-route-touch.mjs`（`AUDIT_EVIDENCE=1` 逐路由打印命中形状）。当前口径下
**67 条页面路由，45 触达 / 22 未触达**（未触达名单见脚本输出）。校准本身返工三轮，每一轮都是一种病：
①裸 `"/<prefix>"` 子串把 `asUser` 的 `"/api/v1"` 数成 api 域触达（**虚高，危险方向**，§L39 原病）；
②只认 `"/#/"` 导航串，把 `toHaveURL(/#\/defects/)`、`toContain("/plan-reports/"+id)` 这些真形状说成没到过（虚低）；
③子串版让 `/#/api` 靠 `/#/api-home` 蹭分、`"/messages"` 靠 API 端点拼接串蹭分、
`page-projects` 让 `projects/:id/home` 靠列表页蹭分（本轮实测抓到三处，全部靠**定界符 +
形状归属规则**修掉：hash 导航后一位不许是词字符/连字符；导航实参锚在左括号；页面根 testid
只对静态路由有效——父前缀不能替子路由作证）。分母侧自证 `69 path + 1 index == 70 element`
（§L39 的差 1 就是 app.tsx:99 注释里的 `{path:"*"}`，去注释后消失）。
已知盲区如实写死：只在运行时拼出来、源码里从不完整出现的 URL 文本会漏判——方向是**保守**
（把到过的说成没到过），不虚增。

**还没还的债**：22 条未触达路由（workbench/focus、analysis、track、environments、integrations、
resource-pools、plugins、user-groups、orgs、me、messages、performance(/-reports)、project-versions、
version-view、projects/:id/home、public-cases、adb/platform、settings/system-parameters、share/:token、
workbench/creation）+ §L39 记的 23 张列表页表格尺（每张要先喂出让 rows>0 的种子）。


### L41 §L40 债②第二、三笔：性能域 + 工作台四页走穿；e2e 抓到一处**只在真库里才露馅的死代码空态**

**两笔落盘**：`web/e2e/perfChain.spec.mjs`（`cd52e06`，在全量 152 collected / 150 passed / 2 skipped 里，
`.tmp/e2e-full-perfchain.log`）与 `web/e2e/workbenchChain.spec.mjs`（`690b207`，scoped `1 passed / 9.0s`，
`.tmp/e2e-wbchain3.log:97`；落地后全量 **153 collected / 151 passed / 2 skipped / 0 failed**，5.3m，
`.tmp/e2e-full-wbchain.log:4749-4750`）。前端单测同批 `241 files / 3539 tests / 0 failed`
（`.tmp/vitest-trackfix.log`）。+2 条 skip 仍是 `mixedScene` 的 `test.skip(!backendHasAdb())`，口径未动。

**性能域那条 spec 里唯一值得单独说的是零采样那段的分工**：执行侧根本产不出 `total=0` 的性能 run，
所以"零样本不许画成 0% 也不许画成空图"这条诚实**在 e2e 里是不可证的**——不由 UI 演，
由后端 pytest `test_e2_perf_report_detail.py` 直插零样本行钉住。spec 头写了这个"测不到"，
免得下一个人以为 e2e 覆盖了它。**测不到的分支要写明测不到**，这比补一条假 e2e 有用。

**工作台四页的共同形状值得一次钉**：四页（workbench/focus、workbench/creation、track、analysis）
**页面自己一个数都不算**——数字全吃后端回执，"计数与列表一致"由 `follow_queries` 那份共享 Select
在结构上保证。所以 spec 的期望值一律取自 `asUser` 回执或字面量，页面上读回来的串永不作为另一页的期望值。
四条腿各测一件事、不许互相顶：①关注页 UI 点星（写路径真点得动）+ **回收行还在表里**
（"计数 5、列表 4"是这条口径唯一会漏的形状）；②我创建的全部数与近 7 天数**两把尺并排**；
③跟踪面板逐项对数并把三条空态钉在"真没有分母"那一侧；④分析页换维度=发一次新查询且画新维度的桶（两向都断）。

**最值钱的一条：e2e 抓到 `track.tsx` 的关联空态是死代码（`dac01b7`）**。
`/track/relevance` 后端**恒出 4 张显示卡**（`TRACK_DISPLAY_TYPES`，count 可为 0），
页面却按 `rel.buckets.length === 0` 判"没有关联"——真库里 `buckets` 永远非空，
「本项目的计划里还没有关联任何用例」这个空态**在浏览器里一次也没画出来过**。
而它的 jsdom 单测一直是绿的，因为**桩数据本身就把 rel 写成 `buckets: []`**：
桩和页面照的是同一个对 schemas 的想当然，于是单测替页面圆了谎。
⇒ 这是一类可复用的病：**桩写错契约时，jsdom 绿与页面正确是两件事**；判空类条件必须回去读
`*_schemas.py` 里"这个数组是恒出还是可空"，不能照直觉写。修法是把判定改成契约事实
（把卡上的数加起来 + `undisplayed` 也是数），并把空态桩换成真后端形状（4 张全 0），
再补一条反向腿（卡全 0 但隐藏类有数 ⇒ 不许画空态）——只改正向等于只测了一半。

**另外三条等待点/键的坑（都已写进 spec 文件头）**：
- **antd `<Tabs>` 只挂当前页签那张表**（`{tab === "case" && <Table>}` 三张表三处条件渲染）：
  跨页签的行先点页签再断。本轮第一跑就红在这里（`workbenchChain.spec.mjs:106`），
  而 `/workbench-focus` 当时已经 200——**接口绿不等于 DOM 里有**，这是本轮唯一一次红，也是我自己的假设错。
- **`StatBlock` 的 `data-testid` 落在整块上**（含标签与口径行），`toHaveText("1")` 比的是「关注计划1」。
  一律 `locator(".tp-stat-value")` 取那一格。
- **同类控件的锚点不齐**：`plan-detail-follow`/`fc-detail-follow` 有 `data-followed`，
  `defect-detail-follow` 只有文案变（等 `toContainText("已关注（1）")`）。等的是回执驱动的现查值，不是动画。

**同一个数字在两页是两把尺，必须分开钉**（不然一条断言替另一条作证就是假绿）：
关注页 `case_total=2` 数的是**关注表行数**（含已回收那条），我创建页 `case_total=2` 数的是
**status=normal**（回收那条不算）；`track/bug.this_week` 是项目全域、**不叠 created_by**。
三个 2/1 各自对各自的分母，spec 里三处独立断言。

**触达分母再收敛：45/22 → 53 触达 / 14 未触达**（`node web/scripts/audit-route-touch.mjs`，
分母自证仍是 `69 path + 1 index == 70 element`、`routeCount 67`）。
剩余 14 条：`adb/platform` `environments` `integrations` `me` `messages` `orgs` `plugins`
`project-versions` `public-cases` `resource-pools` `settings/system-parameters` `share/:token`
`user-groups` `version-view`。其中 5 条（环境 + 三张登记面 + 平台管理入口）本轮已在写第四笔。

**还没还的债**（不变的部分）：14 − 本轮第四笔的未触达路由 + §L39 记的 23 张列表页表格尺
（每张要先喂出让 rows>0 的种子）。

---

## §L42 · 第五笔：分享面 + 系统参数主链（`share/:token`、`settings/system-parameters`）

**这笔记三件事**：一条新链怎么把"配置"与"消费"钉在同一页里；antd 两字按钮的空格坑第二次咬人；
以及**平台级配置留在库里会毒化下一个用例**——这条是本仓 e2e 的第一次显式处理。

### 一、这族的形状：全站唯一不登录渲染的页 + 它唯一的真配置源

`web/e2e/shareSurfaceChain.spec.mjs` 覆盖 `settings/system-parameters` 与 `share/:token`。
这两页放一条链不是凑数：`app.tsx:291` 明写分享页「必须在 RequireAuth 之外」，而系统参数四个键里
唯一有真消费点的正是 `site_url`——它经 `siteOrigin()`（`api/systemParams.ts:74`）决定分享链接拼成什么。
**拆开测就只剩"两页各自能存能读"**，那正是本仓最不该满足的绿。

钉住的四条口径：
1. `share.enable` 关 ⇒ `ShareButton` 整颗不画（`ui/ShareButton.tsx:52` `if (!enabled) return null`），
   断的是 `toHaveCount(0)` 而不是 disabled；后端 `share_link_create` 同时拒 409
   `application_disabled`（`share/services.py:113-126`）——藏起来与拒掉是两道独立防线。
2. **已建好的链不受开关影响**（`project_settings/models.py:35` 的 description 与
   `share/services.py:117` 注释是同一条**有意**口径）。正向（新建被拒）与反向（旧链照常看）
   各钉一次——只钉一侧等于没钉：真正的风险是有人"顺手改安全"，于是昨天发出去的链今天集体打不开。
3. `prometheus_url` / `selenium_grid_url` **没有消费点**，页面明写「填了不会改变任何一屏」
   （`systemParameters.tsx` HINT 段 + `:22-27` 那段全仓 grep 证据）。这是为「不为演示造字段」立的哨。
4. `site_url` 留空 ⇒ 回落 `window.location.origin`。回落分支和被它替代的那条一样真，两条都演。

### 二、`site_url` 有没有真变成别人手里那条链：只有一个可观测点

创建成功的 toast 是全站唯一一处**渲染出来**的 `shareUrl()` 结果
（`ShareButton.tsx:44` `message.success("分享链接已创建并复制：" + url)`）。
另一个调用点 `:75` 把同一个串塞进 copyable 的 `text`——那是只喂剪贴板、从不落进 DOM 的一份。
弹窗表格里看得见的「链接」列是后端相对路径 `share_path`——**读它等于没读 site_url**。
第一版我写去断 copyable 的 `href`，读代码才发现 `Typography.Text copyable` 的复制件是 `<button>`
不是 `<a>`，压根没有 href 可断。所以这腿断的是 toast 前缀 `https://tp.example.com/#/share/`
（token 是动态后缀，只断前缀）。这是本仓第一条**明知期望值不来自 asUser 回执**的断言，
例外写在文件头：那条链本来就没有别的真相源，前端就是它的生成者。

### 三、平台级配置会毒化下一个用例：用例自己声明起点

系统参数**不挂项目**（`systemParameters.tsx:158-160` 明写不套 ProjectGate），所以 `seedProject`
造的新项目继承的是上一轮留下的 `site_url`。实测：第一跑超时死在中途，把
`site_url=https://tp.example.com/` 留在库里，第二跑第一句「未填写站点 URL」就红——
**一条与本次改动毫无关系的红**。

处置是 `clearSiteParams(token)`：开跑前先 GET 再 PUT 清空两个键、**原样保留另外两个键**
（PUT 是整批接口，少一个键 422 `validation_error`）。收尾再清一次——那既是还库，
也真演了回落分支。**用例自己声明起点，才谈得上可重放**；这条以后每个碰平台级配置的 spec 都要照做。

### 四、antd 两字按钮：同一个坑第二次

`getByRole("button", { name: "吊销" })` 匹配不到——antd 把两个汉字的按钮渲成「吊 销」（夹空格做字距）。
同一个坑 `api.spec.mjs:92` 的 `"创 建"` 已经记过一次，这次换了页又踩。改成 `/吊\s*销/`。

同一段还差点埋一条**永远绿的假断言**：`ShareButton` 在抽屉的 `extra`（标题栏），
不在 `api-detail-drawer` 里面——第一版把范围缩进 body 去数 `share-open`，那会永远数到 0。
缩错范围不红，只是悄悄换成另一件事。

### 五、验证与分母

- `platformOpsChain.spec.mjs` 的本地 `waitForWrite` 收进 `helpers.mjs`（连 `pathEnds`/`pathHas`
  两个 pathname 匹配件一起），两条链共用；跑法与口径未变。
- scoped：`2 passed (18.3s)`（`.tmp/e2e-sharechain4.log`）。
- `npx tsc -b` exit 0；`grep -c $'\ufffd'` 两个改动文件均 0。
- **触达分母 57/10 → 59 触达 / 8 未触达**（`node web/scripts/audit-route-touch.mjs`，
  分母自证仍是 `69 path + 1 index == 70 element`、`routeCount 67`）。
  剩余 8 条：`adb/platform` `me` `messages` `orgs` `project-versions` `public-cases`
  `user-groups` `version-view`。其中 `adb/platform` 与 mixedScene 同条件（要真机），
  `public-cases` 的坑是**页面根节点没有 testid**（组件返回 fragment），
  `messages` 要有真事件且**操作者被排除在自己的收件箱外**——这三条不是"还没写"，是各有前置。

**还没还的债**：59 分母剩下的 8 条里可写的 5 条 + §L39 记的 23 张列表页表格尺
（每张要先喂出让 rows>0 的种子）。

## §L43 · 第六笔：版本链（`project-versions` + `version-view`）—— e2e 打出一个后端真 bug

**这笔记四件事**：一个"能存能读却是摆设"的开关怎么补成全站在意；一条 e2e 怎么把
`_ensure_default` 的冷启动竞态打成 409 并被顶栏演成"下拉就是不出现"；三条 e2e 里
**看起来会红其实永远绿**的形状；以及并发下 vitest 那 4→1 条漂移红的归因。

### 一、启用版本管理：一个把承诺写在 tooltip 上却没人兑现的开关

版本管理页那句 tooltip 明写「关闭后，资产表单不再显示版本下拉」，但这个标志原先**只有管理页
自己读**（`projectVersions.tsx` 的 `version-enable` Switch）。关掉它：GET/POST 都 200、`enabled`
读回来是 `false`，全站下拉一个都不消失——开关成了摆设，tooltip 是句谎话。

修法没有在七个消费点各读一次标志，而是让**候选接口自己回空**：
`version_options`（`versioning/services.py:289`）在 `_ensure_default` **之前**先查
`ProjectVersionSetting`，`enabled=false` 就直接 `return []`。这一处改动的杠杆来自消费侧既有约定
——**候选为空 = 不画这个控件**（`shell.tsx` 的 `opts.length===0` 与 `VersionSwitcher` 的
`return null`，各页的 `versionOpts.length>0`）。只影响候选、不动数据：已有行的 `version_id`
与出参 `version_name` 一律保留，视图页 `detail-version` 照旧显示版本名。

前端那半边把散在各页的版本候选收进 `web/src/shared/versionOptions.ts` 一份（store +
`refreshVersionOptions(projectId, force)`，带去重 inflight 与 latestSeq），管理页改完状态/
切换开关后**主动推**一次（`projectVersions.tsx:287`、`afterMutate :217`）。
**「哪个版本可用」这件事不能由七个组件各持一份缓存**——那是"我这页刷新了、你那页还旧"的成因。

对应测试：`test_d296_version_guard.py` 里那条既断 GET/POST 往返，**也断
`assert await _options(client, h, pid) == []`**（`test_d295_project_versions.py:230`）。
只测往返还漏着那句真话——当年就是漏在这一句上，标志存得下来读得回来、却什么也不管。

### 二、e2e ④ 打出冷启动竞态：`_ensure_default` 被两条读路径同时打

`web/e2e/versionChain.spec.mjs` ④ 进新项目就等顶栏 `global-version`，60s 超时红。日志里那发
`409 Conflict` 才是真相（`.tmp/e2e-versionchain2.log:244` 是
`GET /project-version-options`，run1 `:283` 是 `GET /project-versions`）：进入一个**新项目**时
顶栏的 options 与页面的 list 各打一次 `_ensure_default`，两条都先 SELECT 到空、各自 INSERT
v1.0.0，第二条撞 `uq_project_version_name` → IntegrityError → 最外层 handler 翻成 409 →
顶栏把这一发 catch 成"没候选" → `VersionSwitcher` return null。用户看到的就是"版本下拉就是不出现"，
**而且只在新项目第一次进的时候出现**——单测永远碰不到这个窗口。

修法（`services.py:48` `_ensure_default`）：捕获 `IntegrityError` → `rollback()` 掉自己那次
INSERT → **新事务里**读到赢家那一条；`raced is None` 才 `raise`（不掩盖别的唯一键冲突）。
赢家是谁不重要，两条走的是同一条读路径，答案必须是同一份。

竞态没法用 HTTP 层证明：pytest conftest 每条测试共用**一个** session（`AsyncSession(bind=conn)`），
`asyncio.gather` 两个请求在测试里是串行的。所以 `test_ensure_default_recovers_from_race`
直接 monkey-patch `session.execute`，把**第一次** SELECT 硬替成返回 None，逼出真·
IntegrityError 分支，第二次 SELECT 走真的读到赢家。变异证明：把 `try/except` 退化成裸
`await db.commit()` → 该条红（1 failed），恢复 → `11 passed in 31.50s`
（`.tmp/pytest-versioning-gate2.log`）。**这条红过才算测到了东西。**

### 三、三条"永远绿"的形状（本仓 e2e 的假绿清单又长三截）

1. **折叠筛选里的 testid 断 `toHaveCount(0)` 是永久绿的**。`api-version-filter`（`api.tsx:1178`）
   与 `fc-filter-version`（`functionalCases.tsx:1131`）都在 ListToolbar 的 `filters` 槽里，
   而 `lt-panel` 那个 Popover 带 `destroyOnHidden`（`ListToolbar.tsx:629`）——不点「高级搜索」
   （`lt-search`），整个槽位根本不在 DOM 里。断"开关关掉后筛选消失"必须先 `openAdvanced()`
   再断。**不红，只是悄悄换成另一件永远成立的事。**
2. **`antd` Modal.confirm 的标题渲染两次**：`.ant-modal-title`（确认框模式下是空的隐藏 div）
   与 `.ant-modal-confirm-title`（可见 span）。`getByText("删除版本「X」？")` 两中 → strict mode
   违规；改 `.first()` 更糟——它恰好选中**隐藏**那个，报 "Received: hidden"。只能
   `page.locator(".ant-modal-confirm-title")` + `toContainText`。
3. **hash 路由下 `page.goto` 同一个 hash 是 no-op**。① 里把回收站的用例恢复后 `goto` 回原 URL，
   组件不重挂、overview 不重取，视图页还停在「另在回收站 1 条」。得点 `vv-reload`。

顺带记两条小的：Dropdown 的禁用项类名是 `ant-dropdown-menu-item-disabled`（不是 Menu 那套
`ant-menu-item-disabled`），断 `aria-disabled="true"` 更稳；api 创建抽屉**没有取消钮**
（footer 只有调试与 `api-save`），关它点 `.ant-drawer-open .ant-drawer-close`。

### 四、并发下的 vitest：4 条红 → 1 条红 → 0 条红，都不是代码

本轮 .tmp 里三次全量：00:47 `4 failed | 3421 passed (3425)`（`.tmp/vitest-full.log`，红在
`emptyStateActions.contract` 棘轮 / `analysis` 回放零取数 / `planDetail` 503 错误条 /
`SystemDashboardTab` 刷新钮）、01:07 `1 failed | 3424 passed (3425)`（`.tmp/vitest-full2.log`，
只剩 `systemParameters` 保存那条，正是 §L42 第三节那族平台级配置串味）、
01:11 `241 passed (241)` / `3539 passed (3539)`（`.tmp/vitest-versionopts2.log`，241 > 234 是
本轮新增的 spec 进了同一批）。三次里红的那几条**文件都各不相同**、且最后一次一条不剩
——这个"红集合一直换"的形状就是资源竞争的指纹，不是回归。归因写在日志比对里，
**不靠"再跑一遍绿了"就当没事**：换红的集合 + 全部落在 timeout/时序敏感的断言上，才是证据。

### 五、验证与分母

- 版本族 pytest：`11 passed in 31.50s`（`.tmp/pytest-versioning-gate2.log`，d295 + d296 两份）。
- `versionChain.spec.mjs`：`5 passed (14.2s)`（`.tmp/e2e-versionchain5.log`，无 flaky 行）。
  口径是日志里的 verdict，不是退出码；文件 mtime 早于该日志，绿的正是仓库里这一份。
- `npx tsc -b` exit 0；本轮改动文件 `grep -c $'\ufffd'` 均 0。
- **触达分母 59/8 → 61 触达 / 6 未触达**（`node web/scripts/audit-route-touch.mjs`，
  自证仍 `69 path + 1 index == 70 element`、`routeCount 67`）。剩余 6 条：
  `adb/platform`（要真机）、`me` `orgs` `user-groups`（三页都是 settings 的薄封装，
  根 testid 已就位 `page-me`/`page-orgs`/`page-user-groups`）、`messages`（页面是
  `notifyInbox.tsx`，要有真事件且操作者被排除在自己收件箱外）、`public-cases`（页面根无 testid）。

**还没还的债**：61 分母剩下的 6 条里可写的 4 条（`me` `orgs` `user-groups` `messages`）
+ §L39 记的 23 张列表页表格尺（每张要先喂出让 rows>0 的种子）+ 全套 e2e 跑一次并出 verdict
（跑之前必须确认 8321 上没有孤儿后端：webServer 的 `reuseExistingServer: true` 会把旧代码端上来）。

## §L44 · 第七笔：组织面 + 消息中心/个人中心主链，外加一次「空态文案自己说假话」的三处勘

本节覆盖三发提交：`1a7dd72`（组织面 4 条腿）、`fc975db`（消息中心口径三处诚实化）、
`6905eaf`（消息中心+个人中心 5 条腿）。前一笔是纯还债，后两笔是**写债的过程中抓到产品
文案说假话**——所以它们必须记在一起：那条断言的存在理由就是那个假话。

### 一、组织面（`/orgs` + `/user-groups`）：一条链测的是「同一份数据被两个界面读」

两页共用的是 `org_list` 每行自带的 `my_perms`（`org_services.py:214-220`，全仓只在这一处
下发）。前端所有钮的藏/显、以及用户组页**发不发** `system/orgs/groups/query` 那记请求，
全部读它。拆成两个 spec 就只剩「两页各自渲染得出来」，而真正的产品保证是「读的是同一位」。
D270 当年的病正是接口按组织角色放行了、界面却是死路——所以这条链的方向是**逐位藏钮**。

② 那条有变异证明：删掉 `UserGroupsTab.tsx:58-61` 的 skip 分支重新构建后，
`system/orgs/groups/query` 发出 1 记（断言读 `toHaveLength(0)` → **`Received length: 1`**），
页面文案同时从「你在该组织没有「管用户组」位，组列表不可读」变成「**无此组织权限**」——
把"没权限"演成"系统坏了"就是这一行之差。这条腿把**请求计数放在文案断言之前**：
文案可以照抄，请求发没发是事实。

自己踩到的坑（同 §L42 ShareButton 一族，**第二次**）：抽屉标题在 `DrawerShell` header 的
`.tp-shell-title`，`org-group-drawer` 那枚 testid 挂的是正文 div；把标题断在正文范围里
读到的是「新建用户组名称管理位组员…」。**同一族坑第二次咬人，说明它该进通则而不只是
记在一节里**：*挂在容器上的 testid，量不出容器外那层的东西（标题、页脚）。* 本轮 ⑤ 的
弹窗尺（见第四节第 3 条）是同一句话的第三种形状。

收尾用 `afterEach` **断言式**删组织（漏删报红）：组织是平台级对象、e2e 库跨跑常驻，
静默兜底（`try { } catch {}`）不算还债。用户没有删除口（只有 `/status`），账号名每跑唯一。

### 二、消息中心三处假话：写断言之前先被自己的产品文案骗一次

`notifyInbox.tsx` 原先有三句话在说谎。它们的共同点：**每句都单看成立，且都写在
「诚实口径」的名义下**——这正是危险的地方。

1. **顶栏悬停说明**（`PageHead desc`）「项目消息设置里订了什么事件，这里就有什么」——
   把盒子说成只有订阅一个入口。后端有两条投递面（`inbox_hooks.py` 头注）：订阅顺带落一份
   盒子，`REPLY` 一行订阅都不读、直接进盒子。没订任何事件的人收到回复提醒时，
   会以为系统在乱发。补上「回复你的评论不看订阅，也会到这里」。
2. **空态的 first 变体 desc** 同病，补同样的后半句。
3. **空态的分叉只看 `event`，不看关键词**：只打关键词筛空时，空态直接念「这里还没有消息」，
   而同一个屏的搜索框里还写着四个字。这一条最刺：文件的注释**声称**在防 notifyChannels
   D417 那种病（「被条件筛空时不许说还没有」），代码却没防——**注释里的决心不是实现**。
   现在 `filterActive = Boolean(event) || Boolean(kw.trim())` 作唯一源，
   variant/title/desc/把手四项同源于它。
4. 顺手抓到第四处：**清除把手只清 `event`**，关键词留在框里——点完仍是空列表，是假把手。
   现在一次清两个条件（testid 按锚点冻结规矩仍叫 `inbox-empty-clear-event`）。

> 一句通则可复用：**"筛空"与"为空"是两个命题，任何用同一句文案同时回答两者的界面都在
> 说假话**。判据是界面上在场的所有条件（不是其中某一个），把手必须清掉它指认的全部条件。

### 三、四条腿的空态形状，与「mut2 通过」这个发现

`inboxMeChain.spec.mjs` ③ 现在有四场：仅事件 / 双条件 / **仅关键词** / 零消息人。
"仅关键词"那场是后加的，加它的理由是一条**通过**的记录，值得原样写下来：

| 变异 | 改动 | 结果 | 抓到它的断言 |
|---|---|---|---|
| mut1 | `filterActive` 退回 `Boolean(event)` + 空态 desc 删后半句 | 红 | 场景四的 desc 断言 |
| **mut2** | **只留 `filterActive` 退回**（desc 已恢复） | **绿** | **无** |
| mut3 | 同 mut2 的变异，但 spec 加了"仅关键词"那场 | 红 | 「当前筛选条件下没有消息」↔ 实收「这里还没有消息」 |
| mut4 | 只把空态 desc 删后半句 | 红 | 场景四的 desc 断言 |
| mut5 | 只把顶栏 `PageHead` desc 删后半句 | 红 | `.ant-tooltip-inner` 悬停断言 |

**mut2 是绿的**——意思是我最初写的 ③（场景一/二）根本测不到本轮修的那个 bug：场景二
两个条件一起在场，`Boolean(event)` 已经够它绿。**一条断言"测了修复"的资格，是它在修复
被撤销时会红**，与它写了多少行、断了几句文案无关。加"仅关键词"那场之后，mut3 立刻红。

另外 mut1 与 mut4 都死在同一行（空态 desc），不是巧合而是**覆盖缺口**：那句被删的文案
是本轮改动里最常被读到的一句（顶栏 ⓘ），却没有任何门禁钉它——`PageHead` 的 desc 只活在
Tooltip 里，全仓 e2e 当时没有一处悬停 `crumb-desc`（`grep` 为空）。所以 mut5 补了悬停断言，
让顶栏那句与空态那句**各有各的 catcher**，而不是共用一个。

### 四、消息中心 + 个人中心主链的其余四条腿与它们的尺

① **REPLY 落盒子（零订阅路径）**：新项目零订阅是结构事实（订阅行只在显式创建时写，
`subscription_services` 无默认订阅），且 `subscription_hooks.py:260` 在无订阅时先 `return []`、
`emit_inbox` 在其后——所以盒子确实只有 REPLY 这一条路进来。分母用 A 的**自回复**立：
按 `inbox_hooks` 口径②（操作人自己不进盒子）自回复必零行，再让 B 回复 → A 恰好 1 条、
B 自己未读 0。前端词表接得住：消息文案含「回复了你的评论」且**不含裸 `REPLY ·`**。

② **三个写动作**：`/read`、`/read-all`、`DELETE /{id}` 回的都是 `{count}` = **还剩几条未读**，
不是"标了几条"；铃铛当场掉数。删除走 `⋯` 菜单、硬删无回收站（口径④）。全部已读那记
用 `waitForWrite` 等页面自己的响应落地后再 `asUser` 现查——直接 GET 会把"还没写"读成"写坏了"
（helpers.mjs 明写的坑，本轮又踩到一次才改对）。

④ **API Key 生命周期**：明文只在签发回执出现一次（关窗后**整页可见文本扫不到**它——
这条才是真尺，见下面第 3 条为什么不能用节点数）→ 前缀格画 `{prefix}…`，期望值从签发回执的
明文派生、不从页面读回 → 吊销幂等（二次 200 `{ok:true}`）→ 已吊销的 `tp_` 拿去 Bearer 必 401
**且有效 Key 同头必 200**（前腿不配这条后腿，"401"就没证：任何 `tp_` 都被拦也是 401）→
`last_used_at` 落账（`resolve_api_key` 的 touch）。

⑤ **改密与主题**：旧密错 → 403 原话「旧密码不正确」上 toast、**窗不关**（就地重填）；
主题落 `tp_theme`，删键 + reload 后回落「跟随系统」——证明 store 跟着存储走，
而不是反过来（`setPref("system")` 走 `removeItem`，所以断的是键为 `null`）。

### 五、本轮新踩的三条通用尺（都会造成**永久假红**，不是抖动）

1. **`loginInto` 换人必须硬 `reload`**。`page.goto` 到同一个 hash 路由**不算文档加载**，
   `addInitScript` 一个字都不执行。首跑实测：注了 C 的 token，页面顶栏还写着「链人A」、
   未读还是 A 的那 1 条，断 `inbox-empty` 报 element(s) not found。修法是函数内部自查
   （`if (page.url().startsWith(APP)) await page.reload()`）——把规矩放在 helper 里，
   而不是要求每个调用点记得。**与 §L43 第 3 条是同一条物理**（hash 路由下 goto 是 no-op），
   那次表现为"数据不刷新"，这次表现为"身份不换"。
2. **antd 原生 `Modal` 的 testid 落在 `.ant-modal-root` 上**，那是一个零盒子的包装层：
   `expect(getByTestId("pwd-change-modal")).toBeVisible()` 永远是"hidden"——而快照里对话框
   好好开着（`dialog "修改密码"` 与三个 textbox 都在）。尺子得量 `[data-testid=…] .ant-modal`。
   同类：`ModalShell` 不传 `destroyOnHidden`，关闭后节点仍在 DOM 里，所以"关掉了"只能断
   `not.toBeVisible()`；而 ④ 里"明文不再回"靠的是整页文本扫描，不是节点缺席。
3. 把这三条并起来看：**testid 挂在哪一层，就决定了它能回答什么问题**。挂容器的 testid
   回答不了标题（组织抽屉）、回答不了可见性（modal-root）；要断可见性就往上有盒子的那层走。

### 六、验证与分母

- `inboxMeChain.spec.mjs`：`5 passed (16.4s)`（`.tmp/e2e-inboxme5.log`，无 flaky 行）。
  变异运行各自单跑 -g "③"：mut1 `1 failed`（`.tmp/e2e-mut1.log`）、mut2 `1 passed`
  （`.tmp/e2e-mut2.log`）、mut3/4/5 各 `1 failed`（`.tmp/e2e-mut3/4/5.log`）。
  verdict 全部从日志里 grep，不用退出码；每轮绿之前都重跑 `pnpm build:e2e`
  （e2e 吃 `dist/` 快照，不重建的绿不证明磁盘上这一份）。
- `orgSurfaceChain.spec.mjs`：`4 passed (11.0s)`（`.tmp/e2e-orgchain3.log`，记于 `1a7dd72`）。
- `npx vitest run`：`241 passed (241)` / `3539 passed (3539)`（`.tmp/vitest-inbox1.log`）——
  本轮改的文案没和契约门抢话（先 `grep` 确认没有测试钉着那三句假话，才动它们）。
- `npx tsc -b` exit 0；改动文件 `grep -c $'\ufffd'` 均 0。
- **触达分母 61/6 → 65 触达 / 2 未触达**（`node web/scripts/audit-route-touch.mjs`，
  自证仍 `69 path + 1 index == 70 element`、`routeCount 67`）。剩余 2 条：
  `adb/platform`（与 mixedScene 同条件：要真机，§L42 的分母清单记过）与 `public-cases`（页面根无 testid，
  要么先补锚点要么承认它只有薄封装可测）。

**还没还的债**：§L39 记的 23 张列表页表格尺（每张要先喂出让 `rows > 0` 的种子）
+ 全套 e2e 跑一次并出 verdict。**跑全套之前必须先确认 8321 上没有孤儿后端**：
`playwright.config.ts` 的 backend webServer 是 `reuseExistingServer: true`，
旧代码会被原样端上来——那一跑无论多绿都不作数。

## §L45 · 第八笔：§L39 两笔债一起结清 —— 新量 20 张列表页 + 3 项非表/弹层形状，外加一把尺子挨的三发补丁

### 一、先给结论：债单清零

§L44 尾部记的「还没还的债」两半——**① §L39 的 23 张列表页表格尺、② 没碰过的路由的语义 e2e、
外加「全套 e2e 跑一次并出 verdict」**——这一笔全部落地：

- 路由触达：`node web/scripts/audit-route-touch.mjs` = **67 触达 / 0 未触达**（routeCount 67）。
- 表格尺：新量 23 项 = 20 张列表页 + 卡片墙（/#/adb/devices）+ 版本视图（无表）+ MOCK 抽屉里的
  表（逐项见 §二）。全仓 `<AdminTable>` 真页 27 个，除 `adbDiscover.tsx`（设备相关，偏差①写死在
  spec 头注）外全部在册；加上基线 10 项，在册共 33 项（基线 9 条路由 + 系统仪表盘非表形状）。
- 全套 verdict：`174 passed (6.9m) / 2 skipped`（`.tmp/e2e-full-final2.log` = 抽屉腿落地、
  `pnpm build:e2e` 重建 dist 后的终跑；8321 起跑前确认无孤儿、日志头部有 alembic 迁移行 =
  新代码自起，非复用；抽屉腿 ok 在日志第 54 条）。2 条 skip 是 mixedScene 的假设备腿
  （`② 混合一景真跑（假设备）`、`③ 独立 ADB 运行`，ADB 环境变量未设时的既定分叉）。
  分母自证：跑前 `--list` = **176 = 基线 169 + 本轮 7 条新测试**，与 verdict 174+2 对得上账。
- `npx vitest run`：`241 passed (241)` / `3539 passed (3539)`（抽屉修页后复跑
  `.tmp/vitest-mockfull.log`，与修页前 `.tmp/vitest-full-fix2.log` 同值）。

### 二、23 项新量是这么分卷的

`layoutParity.spec.mjs` 留基线 10 项（9 条路由 + 系统仪表盘的文档级非表形状，一字未动，
搬家前后读数逐字对账过）。新增四卷 + 一腿：

| 卷 | 项 | verdict 日志 |
|---|---|---|
| `layoutSweepTrack.spec.mjs`（1 test，6 页 + 版本视图非表补量） | 缺陷/计划/评审/功能用例/公共用例库/项目版本 + /#/version-view（无表，文档级溢出口径） | 首两跑红（`.tmp/e2e-sweep-track1.log` 播种缺 project_id 是脚本病、`track2.log` 评审竖排是页病）→ 修后 `.tmp/e2e-sweep-track3.log` 1 passed |
| `layoutSweepUiPerf.spec.mjs`（1 test，4 页） | 元素库/UI 用例/性能用例/性能报告 | 首跑红 `.tmp/e2e-sweep-uiperm1.log`（元素库溢出 + 尺子失明）→ 修后并入 `.tmp/e2e-refix1.log` ok |
| `layoutSweepExec.spec.mjs`（2 test，4 页 + 卡片墙） | 运行记录/报告/场景/ADB 用例 + /#/adb/devices 卡片墙 | 首跑即绿 `.tmp/e2e-sweep-exec1.log` 2 passed (14.2s) |
| `layoutSweepData.spec.mjs`（1 test，6 页 + 抽屉腿） | 数据集/文件/任务中心/定时/Mock/通知渠道 + MOCK 签抽屉 | 首跑红 `.tmp/e2e-sweep-data1.log`（尺子串味假红）→ 抽屉腿 `.tmp/e2e-mockdrawer2.log` 1 passed |
| `adbPlatformChain.spec.mjs`（2 test） | /#/adb/platform 语义腿 + 缺位腿 | 首跑红 `.tmp/e2e-adbchain1.log`（腿⑥探针失明）→ `.tmp/e2e-adbchain2.log` 2 passed |

诚实偏差，逐条写死在 spec 头注里，不混进"合规"：
1. `adbDiscover.tsx` 那张发现表挂在 /#/adb/platform 的发现区里，**设备相关**，版式轨不扫它
   （adbPlatformChain 语义腿对它做了逐台对账，但那是语义、不是三档版式尺）。
2. /#/adb/devices 是卡片墙不是列表页：barCtl 无处挂，读数如实标 `条尺[跳过：非列表页]`
   （`barSkipped: true`），不是绿，是"这条尺没处量"。

### 三、量出来的东西：四个真页病 + 四个脚本/尺子病（五个红腿的账单）

**真页病**（改页面）：

| 病灶 | 实测证据 | 修法 |
|---|---|---|
| `/#/files` @1280 溢出 102px | 可见声明 836 vs 表体可视 **734**（= 836−102 反推；左侧树 288 之外还有全局导航那层） | narrowCols 收「类型」「上传人」→ 632px |
| `/#/ui/elements` @1440 溢出 70px | D423 原设计漏算全局导航：「1285px 下约 973px」忘了减壳层，真可视 **894**（= 964−70） | 表达式列 360→280、总声明 964→884；窄档收「关联用例数」「更新时间」/「删除人」「删除时间」；D423 单测门同值勘正（280 / `--tp-table-min: 884px`） |
| `/#/reviews` @1280 有 2 格文字竖排 | `.tmp/e2e-sweep-track2.log`：「量测评审需求评审gqfv」「量测评审回归评审gqfv」两格（`stacked=2`） | narrowCols 收「标签」「评审人」（c5da4e0） |
| /#/api MOCK 抽屉：名称列 8 字竖成 8 行 + 表头「名称」竖排，三档全红 | 七列定宽 952 + 名称不定宽，xl 抽屉内容宽 960（1000−20×2）⇒ auto 布局把只剩的 8px 全给名称列 | `ApiMockTab.tsx` 八列全定宽合计 950 + 长文本 word-break:break-all（adbPlatform.tsx:161 同款先例） |

**脚本/尺子病**（改测试与尺子，不是页病——红腿里有四条是这一类，逐条对着日志分账）：

| 病灶 | 实测证据 | 修法 |
|---|---|---|
| track 卷播种腿：公共库清单 422 | `.tmp/e2e-sweep-track1.log`：`GET /public-cases` 缺 `project_id`（`{"loc":["query","project_id"],"msg":"Field required"}`）——脚本病不是页病 | 播种调用补参 |
| positiveControl 定长注入几何失明 | `.tmp/e2e-sweep-uiperm1.log` @1440：「注入 +300 没被读出，over=0 不可信」——over=70 本来溢出的页上 delta 只剩 230<250 | §四① 相对注入（同日志里 70px 溢出本身才是元素库页病） |
| `/#/mock` firstScreen=11 > 8 假红 | `.tmp/e2e-sweep-data1.log` @1680/@1440：服务表 5 头 + 规则表 6 头同时挂着，**量的是两张表** | §四② th/td 查询收进首表子树——尺子病，非页病 |
| adb 链腿⑥文档级溢出探针失明 | `.tmp/e2e-adbchain1.log` / `.tmp/e2e-refix1.log` 唯一红腿：「注入 300px 没让文档横向滚动条动起来」——300px 定长盒塞 left:0 整块落在 1280 视口内 | 改相对注入（与 §四① 同一种病，见 §四尾注）；`.tmp/e2e-adbchain2.log` 2 passed |

MOCK 抽屉这条腿的归属是我裁的（不是业主的事）：uiPerf 卷头注当时判"量了必是假绿"而跳过，
理由成立但前提变了——layoutRulers 归我修，修完"假绿"变成"scoped 真量"。跳过理由与改判
记录都在两份 spec 头注里。

### 四、`layoutRulers.mjs` 这一笔挨的三发补丁（都有实测依据，头注不再声称"逐字未改"）

1. **positiveControl 改相对注入**：定长注入在"本来就溢出"的页上数学上不可满足
   （over=70 的页注入 300 后 delta=230 < 250，真页病被自证挡住看不见）。改 `clientWidth +
   max(0,before) + 300` 后 delta 恒 ≈300；尺子失明依旧 delta=0 判红，一条没放松。
2. **measure 的 th/td 查询收进首表子树**：几何从第一分钟就是 wrap 口径，th/td 却是
   document 级——多表页串味（实证 /#/mock 11>8 假红）。wrap 是 `.ant-table-content`，
   thead/tbody 都在它里面，子树化即正确口径。
3. **可选 scope 前置限定**（`measure/positiveControl/sweep`，默认路径表达式逐字不变）：
   抽屉/弹窗 portal 到 body 末尾，first-match 永远落在页底表上——量出来的读数描述错了
   对象。scope 把首表查找与两条工具栏尺一起限定进弹层容器。默认调用零行为变化，
   基线三 test + track 卷重跑全绿（`.tmp/e2e-parity-recheck1.log` 4 passed），
   uiperm/data 两卷改后 ok 见 `.tmp/e2e-refix1.log`。

**同一段注释里栽过两次的同一类错，记下来**：定长注入的探针会几何失明——positiveControl
（容器本来溢出）与 adbPlatformChain 腿⑥的文档级溢出探针（300px 定长盒塞 left:0，整块落在
1280 视口内，scrollWidth 一步不动 ⇒ delta=0，炸的是尺子不是页面）是同一种病。**注入量永远
相对当前值取 `current + delta`**，这条已写进两处 docstring。

### 五、验证与分母

- 四卷 + 抽屉腿的逐卷账单（verdict 全部 grep 日志，不用退出码）：**exec 首跑即绿**
  （`.tmp/e2e-sweep-exec1.log` 2 passed (14.2s)）；track 首两跑红（播种病 + 评审竖排页病）→
  `.tmp/e2e-sweep-track3.log` 1 passed；uiperm/data 首跑红（尺子病，见 §三右表）→ 修尺后
  `.tmp/e2e-refix1.log` 里 data 六页与 uiperm 四页 ok，该日志唯一红腿是 adb 链腿⑥探针失明，
  修后 `.tmp/e2e-adbchain2.log` 2 passed (9.5s)；抽屉腿 `.tmp/e2e-mockdrawer1.log` 首跑
  1 failed（抓到名称列竖排真页病），修页后复跑 `.tmp/e2e-mockdrawer2.log` 1 passed
  （三档读数 cols=8 first=8 over=0 stacked=0 wrapped=0）。每轮绿之前都重跑
  `pnpm build:e2e`（e2e 吃 `dist/` 快照）。
- `npx playwright test --list` = 176（=169+7），跑前 8321/5321 各只一个 LISTENING、跑完归零。
- `npx tsc -b` exit 0；改动文件 `grep -c $'\ufffd'` 均 0。

**还没还的债**：§L39 那张债单本身清空了。往后新页按头注口径进卷即可，不再记"欠账"；
剩下的都是机会型工作（G11/G16 的 P1 差口、DeviceSelect/CellRender 卸载 flake），
不属于"欠了没还"。

## §L46 · 模块页签条重做：固定段装的是"当前模块的二级菜单"，不是第二套菜单

### 一、业主裁定与它真正要求的东西

业主看着 dark UI 上那条「接口管理 ⌄ ⓘ」问：**「每个页面的小tab是干嘛的? 如果做tab, 就将二级菜单都放进来」**。
后半句是命令，前半句是它成立的前提——原来的页签条只画"打开过的详情页"，在绝大多数时刻
（人刚进模块、还没点过详情）那条栏**只有一个模块名加两个按钮**：一条占了高度的栏什么都不说。

"把二级菜单都放进来"如果理解成"我再抄一份菜单数组进组件"，这个项目就多了第二套导航真相：
菜单改名、加项、被项目开关关掉，条上不会跟着变。**所以固定段不是配置，是导航本身的投影**：

- `navMenu.tsx` 新增 `moduleLeavesFor(pathname, isSysAdmin, appEnabled)` / `moduleLabelFor(pathname)`
  / `fallbackLeafPath(pathname)`，三者都走同一个 `visibleLeaves()`（hidden / 平台页 / 项目应用开关
  三道筛子）；`menuRoutes` 现在也从 `visibleLeaves` 出发——**侧栏和条子读的是同一份筛后名单**。
- 「取不到 = 全开」这条规则只在 `useAppEnabledFn` 里写着一处，页签条是它的第二个消费者，不是第二份实现。
- `shellTabsStore` 的语义收窄：**只存可关的历史段**，固定段每次渲染现算、永不持久化
  （sessionStorage 里存菜单项是撒谎——菜单不是"这个窗口打开的东西"）。

### 二、这一笔里唯一的产品缺陷是我自己写出来的

第一版高亮写成 `active = t.path === ownerPath`（详情页上让所属菜单项一起亮）。真去写单测时就撞出两件事：

1. 详情页里同时有**两个** `aria-selected="true"`——`tablist` 只有一个选中项，这不是审美问题是语义错；
2. 那个跟着亮的固定项变成**死点击**：`onClick` 里 `if (!active) nav(...)` 因为它 active 而跳过，
   看着能点、点了不动。

改成两段同一口径：**`active = t.path === loc.pathname`（地址精确等于这一项）**。
于是 `/scene/7` 上亮的是历史段那条 `/scene/7`，固定段「场景编排」不跟着亮——它指的是列表页不是这一页。
"我在哪个菜单项下"这句话由侧栏高亮 + 左端模块名 chip 说，这条栏不重复说第二遍。

### 三、定了的口径（写进代码注释，不再重新讨论）

| 口径 | 为什么 |
|---|---|
| 菜单落点**不进**历史段 | `PATH_TO_KEY[pathname] !== undefined` 就返回。否则同一页出现两条：一条不可关一条带关闭叉，用户无法理解"这个页面能关又不能关" |
| 固定段没有关闭按钮 | 菜单项不是"打开的东西"，关掉一个菜单项是不可理解的动作 |
| 两段之间一道 1px 竖线 | 点下去的意义不同（切页面 vs 回到一次带筛选的打开）。不画界线就只能靠有没有叉猜 |
| 关最后一个详情回落**所属列表页** | `/scene/7` 关掉落到 `/scene`，不是 `/`。`fallbackLeafPath` 就是为这个存在的 |
| 溢出 = 横向滚动 + 尾端「更多」下拉 | 不写死"最多几个页签"这种没依据的数字（本轮零魔法数字自查通过） |
| 历史段**不**按当前模块过滤 | 唯一代价是切模块后还能看见别模块的页签；这正是"回不去时唯一的回去办法"。说明文案本来就写「本窗口打开过的页面」，改文案换一点整洁不值 |
| 动作叶子（Pilot 试验台）画成不开路由的项 | 菜单里它走侧栏 disabled，条上没有 disabled 位；没有落点又不是动作的叶子直接滤掉——**假项比缺项糟** |

### 四、验证

- `npx tsc -b` exit 0；`npx vitest run` = **241 files / 3548 passed**（`.tmp/full-unit.log`）；
  重写后的 `shellTabs.test.tsx`（27 条）+ `shell.test.tsx` 复跑 = `.tmp/tabs-unit.log` 56 passed。
- `pnpm build:e2e` 成功（`.tmp/build-e2e.log` built in 1m9s）；新 e2e `web/e2e/shellTabsBar.spec.mjs`
  = **4 passed (10.8s)**（`.tmp/e2e-tabs.log`）。改动文件 `grep -c $'\ufffd'` 均 0。
- **真浏览器量测（AGENTS.md §6 的硬要求）走的是"拿侧栏当 oracle"**：`layoutParity` 那套写死名单的
  老办法在这里是错的——写死名单就是第三套真相。所以新 spec 断言的是
  `barTitles === sidebarLeaves("测试跟踪")`（读 `.ant-menu-submenu-open li.ant-menu-item` 文本），
  外加 `documentElement.scrollWidth <= clientWidth`（横向溢出必须 0）、恰有一个 `aria-selected`、
  固定段零关闭按钮、把 `testplan.enable` 关掉后条子与侧栏同步缺「测试计划」「报告中心」。
- 清掉两处死码：`shellTabsStore.owningListPath`（全仓零引用）与 `ShellTabs.tsx` 尾部
  `void ROUTES;` 残留（留着就是 `tsc` 报错的引信）。

### 五、过程里值得记的三次踩空

1. **`textContent()` 放进非 async 的 map** 里拿到的是 Promise，`.trim` 直接炸；批量取文本用
   `evaluateAll((ns) => ns.map((n) => n.textContent.trim()))`。
2. **`page.goto("/defects")` 少一个 `#`**：hash 路由下这等于回 home，页签条于是画出工作台的名单——
   测试红得莫名其妙，其实是**去错了页**。这类"看着在测 A 其实在测 B"只能靠
   `toHaveURL(/#\/functional\/cases$/)` 钉住。
3. **拍截图也要等锚定条件**（`.tmp/e2e-shot.log` 三轮）：第一版整页 1440 宽截图里那条栏只有几像素高，
   什么都判不出来；第二版改成对 `getByTestId("shell-tabs")` 做元素截图；第三版必须
   `await expect(getByTestId("shell-tabs-module")).toHaveText("测试跟踪")` 才拍到真东西——
   前两版里有一版拍到的是 hash 导航**尚未落定**时的上一模块名单「项目与工作台」。
   **页签条这种"随路由换脸"的组件，截图或断言前不等到自己的锚定条件，拍到的就是上一帧的世界。**

### 六、账

追加前全文 md5 `10cd877e8dfee85590c6df2acaedcd38`（167783 字节），本节纯追加，此前缀逐字节未动。

**还没还的债**：没有新增。B3 抽屉拆分与 §L45 尾部那串机会型工作（G11/G16 的 P1 差口、
DeviceSelect/CellRender 卸载 flake）照旧留后。

---

## §L47 导航形状定案：侧栏只画一级模块，页签条承载二级页面（2026-12-10）

### 一、方向修正（这节是勘误，不是新增决策）

§L46 之后业主说「那左侧的菜单可以干掉了，tab 就是二级菜单」，我把它读成**整根侧栏下线**，
并已经动手里到一半（`menuRender={false}`、把一级导航塞进页签条左端的模块下拉 chip）。
业主随后补了一张 MeterSphere 截图并写明：**「左侧是一级菜单，右侧的 tab 是各个二级页面」**——
要干掉的是侧栏里的**二级树**，一级模块必须留在侧栏。那半截改动当轮全部撤回重做。

**教训**：一句话里有歧义时（"左侧的菜单"＝整根侧栏，还是侧栏里的二级项），
先去找参考物（截图/真站），别先动结构——结构改到一半再回头，代价是整轮返工。

### 二、定案形状

| 位置 | 画什么 | 数据源 |
|---|---|---|
| 侧栏 | 8 个一级模块**平铺**（无 children、无手风琴、无悬停飞层），点模块去它自己的第一个可见落点页 | `navMenu.moduleRoutes` |
| 页签条固定段 | **当前模块**的可见二级页面（不可关） | `navMenu.moduleLeavesFor` |
| 页签条历史段 | 本窗口打开过的详情（可关） | 既有，未动 |

- 侧栏高亮口径：`location.pathname` 传**当前地址所属模块的落点**（`moduleLandingFor`），
  所以在 `/scene/7` 上亮的是「API 测试」而不是什么都不选；菜单外地址（`/me`）一项都不亮，
  不回落工作台（同 `currentKey` 不回落 home 的口径）。
- 没有落点的模块整项不画（点了没地方去的入口是假导航，口径同原 `menuRoutes` 的空组）。
- **`nav-*` 锚点没消失**：它们原先长在侧栏叶子上，随叶子搬到页签条固定段的标签里
  （`data-testid` 一字未动，只是换了呈现层）。
- 删掉的死码：`menuRoutes`（二级树，侧栏不再画）、手风琴 `openKeys`/`tp_menu_open`
  （没有子菜单就没有可展开的东西）、`Leaf.note` 与它的 Tooltip（数据里已无任何叶子用它）。
  侧栏**折叠**（logo 钮 + Ctrl+B + `tp_sider_collapsed`）与 208/56 宽度、CSS 全部照旧未动。

### 三、验证

- `npx tsc --noEmit` exit 0；`npx vitest run` = **241 files / 3550 passed**。
- 改写的三份测试：`navMenu.test.ts`（筛子契约改由 `modulesFor` 承担，新增「模块落点」两条）、
  `shell.test.tsx`（`openGroup` 手风琴 helper 删除，二级项断言改到页签条上，
  侧栏形态改成「零 submenu + 项数 == 可见模块数」）、`shellTabs.test.tsx` 未改。
- e2e：`nav.spec.mjs` 2 条 + `shellTabsBar.spec.mjs` 4 条 = **6 passed**。
  `navLeaf` 改成「先点模块、再点页签条上的二级项」；`shellTabsBar` 的 oracle
  **不再是「读侧栏 DOM」**——侧栏已无叶子，那条 oracle（§L46 三节）随之作废，
  改成显式名册（菜单加项时它会红，逼一次确认）。
- 真浏览器目视（1440×900）：侧栏 8 项平铺、当前模块高亮；点模块后页签条同帧换成该模块的
  二级页；整页横向溢出 **0**。

### 四、账

追加前全文 md5 `13465bfa120a3c5882948ce54c52224d`（174103 字节），本节纯追加，此前缀逐字节未动。

**还没还的债**：没有新增。B3 抽屉拆分与 §L45 尾部那串机会型工作（G11/G16 的 P1 差口、
DeviceSelect/CellRender 卸载 flake）照旧留后。
