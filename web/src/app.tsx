import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { ConfigProvider, App as AntApp, Spin } from "antd";
import zhCN from "antd/locale/zh_CN";
import { Navigate, RouterProvider, createHashRouter } from "react-router-dom";
import type { RouteObject } from "react-router-dom";
import "antd/dist/reset.css";
import "./styles.css";
import { useAntdTheme } from "./ui/antdTheme";
import { initTheme, useTheme } from "./ui/themeMode";
import { hydrateUiPrefs } from "./ui/uiPrefsSync";
import { getToken } from "./api/client";
import { useAuth } from "./auth/store";
import ErrorBoundary from "./ui/ErrorBoundary";
import LoginPage from "./pages/login";
import Workbench from "./pages/workbench";
import ApiPage from "./pages/api";
// G14（Phase 2.1）：接口测试首页（GET /api-home 聚合）。静态挂载同 track.tsx——只引 antd
// 与共用件，没有图/编辑器分片，lazy 反而多一次往返。门在页内（api:def:read）。
import ApiHomePage from "./pages/apiHome";
import DatasetsPage from "./pages/datasets";
import RunsPage from "./pages/runs";
import ScenesPage from "./pages/scenes";
import ReportsPage from "./pages/reports";
import PlansPage from "./pages/plans";
import SettingsPage from "./pages/settings";
import ModelConfigPage from "./pages/modelConfig";
import OrgsPage from "./pages/orgs";
import UiElementsPage from "./pages/uiElements";
import UiCasesPage from "./pages/uiCases";
// G04：UI 套件（场景层容器）管理页。只引 antd + ui 共用件，静态挂载同 ui-cases。
import UiSuitesPage from "./pages/uiSuites";
// P0-6：UI 场景（多步骤合一执行的资产）管理页。只引 antd + ui 共用件，静态挂载同 ui-suites。
import UiScenariosPage from "./pages/uiScenarios";
import UiReportsPage from "./pages/uiReports";
// G16：接口报告 / ADB 报告——模块自己的报告入口，复用报告中心组件骨架（只锁 subject_type）。
import ApiReportsPage from "./pages/apiReports";
import AdbReportsPage from "./pages/adbReports";
import AdbDevicesPage from "./pages/adbDevices";
// D401：执行机 ADB 环境自检（GET /adb-platform/status）。
import AdbPlatformPage from "./pages/adbPlatform";
import AdbCasesPage from "./pages/adbCases";
import NotifyChannelsPage from "./pages/notifyChannels";
import SchedulesPage from "./pages/schedules";
import DefectsPage from "./pages/defects";
import FunctionalCasesPage from "./pages/functionalCases";
import CaseReviewsPage from "./pages/caseReviews";
import FilesPage from "./pages/files";
import TaskCenterPage from "./pages/taskCenter";
import MePage from "./pages/me";
import MockPage from "./pages/mock";
// G14：接口用例独立页（跨接口平铺），组件本体在 pages/api/ApiCaseView.tsx。
import ApiCasesPage from "./pages/apiCases";
// G15：Swagger/OpenAPI 同步源管理页。静态挂载同 api-cases——无重依赖，门在页内（api:def:create）。
import ApiSyncSourcesPage from "./pages/apiSyncSources";
// D514：快捷调试台（先试通再建接口）。静态挂载同 api-cases——无重依赖，门在页内（api:debug:run）。
import ApiQuickDebugPage from "./pages/apiQuickDebug";
// D329：站内信收件箱（审计 A1）——铃铛与消息中心。不依赖项目，形状同 me。
import NotifyInboxPage from "./pages/notifyInbox";
// D293/D294/D295：性能测试、公共用例库、项目版本（后端模块同期落地）。
import PerformanceCasesPage from "./pages/performanceCases";
import PublicCasesPage from "./pages/publicCases";
import ProjectVersionsPage from "./pages/projectVersions";
import EnvironmentsPage from "./pages/environments";
import IntegrationsPage from "./pages/integrations";
import ResourcePoolsPage from "./pages/resourcePools";
import PluginsPage from "./pages/plugins";
import PlatformUsersPage from "./pages/platformUsers";
import AuditLogsPage, { SystemOperatingLogsPage, WorkspaceOperatingLogsPage } from "./pages/auditLogs";
// G24（W2 dev-auth）：认证源配置页（LDAP/CAS/OIDC/OAuth2 登录源 + 登录入口开关）。
// 平台级系统管理员页，挂 /system/ 前缀与 system/users、system/audit-logs 同段（读门 system:auth:read）。
import AuthSourcesPage from "./pages/authSources";
import PerformanceReportsPage from "./pages/performanceReports";
// G12（4.5）：性能首页（测试概览/报告概览/运行中任务/测试日历四段一条 GET 回齐）。
// 静态挂载：零图表库（日历是纯 CSS 网格），与 api-home 同口径。
import PerformanceHomePage from "./pages/performanceHome";
import SystemParametersPage from "./pages/systemParameters";
// D850：系统设置左栏壳（14 条路由共用：13 项导航 + 无高亮的系统仪表盘）。
import SettingsShell from "./layout/SettingsShell";
// G1 / G3：工作空间（含配额）、用户组、系统仪表盘三个平台面独立成页。
// 文件名不叫 systemXxx：/system/* 前缀在本仓是"仅系统管理员"的读门口径
// （见下面路由段注释），而工作空间与用户组的读门是空间角色 / 组织管理位。
import WorkspacesPage from "./pages/workspaces";
import UserGroupsPage from "./pages/userGroups";
import SystemDashboardPage from "./pages/systemDashboard";
import PlatformGovernancePage from "./pages/platformGovernance";
import LicensePage from "./pages/license";
import ProjectQuotaPage from "./pages/projectQuota";
// G10：项目本体独立成页（列表 + 按 :id 看的项目首页）。与 workspaces 同为跨项目页，
// 不挂 /system/ 前缀、也不套 ProjectGate——理由见 pages/projects.tsx 头注。
import ProjectsPage from "./pages/projects";
import ProjectHomePage from "./pages/projectHome";
// D343（审计 A2）：分析域（用例趋势/交叉分析/计划通过率/报表存档）。页面静态挂载，
// 里面的 ECharts 图走 lazy 分片（analysisTrendChart），不背进主 chunk（同 workbenchTrend 的拆法）。
import AnalysisPage from "./pages/analysis";
// D702：报表统计一级模块「项目报表」（两张卡复用 /analysis 的两个统计工作台）。
import ReportProjectPage from "./pages/reportProject";
// D388（§210.58）：测试管理首页统计（缺陷/四类关联/失败态用例三条只读 slice）。静态挂载（只引 antd，无重依赖）。
import TrackPage from "./pages/track";
// D296：版本视图（按版本横切看五类资产规模，只读）
import VersionViewPage from "./pages/versionView";
import Shell from "./layout/shell";
// Pilot 悬浮宿主：全局常驻，跨路由不断线（2026-12-04 从 /bench 路由改版而来）。
import PilotDock from "./agent/float/PilotDock";

// 画布页路由级懒加载：它静态引着 monaco/xyflow/elk（monaco chunk 4.5MB），
// 直挂进 Routes 会让每个页面的首屏都背着它（vite.config 的 manualChunks 注释
// 写明 monaco「不随首屏 index 出货」）。报告详情同族（只读画布 + CodeEditor）。
// UI 用例详情同族：T17 起它静态引 Monaco（命令编辑器），骨架期也必须 lazy，
// 免得 T17 接线那天才发现首屏悄悄胖了 4.5MB。
const SceneEditorPage = lazy(() => import("./scene/SceneEditor"));
const ReportDetailPage = lazy(() => import("./pages/reportDetail"));
// 7.1（G18）工作台四页里的三张整页（待办/关注/我创建的）：入口只有工作台卡上的三个链接，
// 不是任何页面的首屏依赖——懒载让 index chunk 不为「点开一次看全部」背三张表格的代码。
const WorkbenchTodoPage = lazy(() => import("./pages/workbenchTodo"));
const WorkbenchFocusPage = lazy(() => import("./pages/workbenchFocus"));
const WorkbenchCreationPage = lazy(() => import("./pages/workbenchCreation"));
// D183 步 6b：计划详情（/plans/:id）懒载，形状逐字对齐下方 reports/:id 的 Suspense+Spin。
// 路由是它的前提：在文件末尾那条 `{path:"*"}` catch-all 下点不存在的 /plans/:id 不会 404，
// 而是静默弹回工作台（丢筛选丢页码）——plans.tsx 名称列与 ⑬ 测试都等这条路由才翻。
const PlanDetailPage = lazy(() => import("./pages/planDetail"));
// D183 步 6c：计划报告详情（/plan-reports/:id）懒载，形状逐字对齐上方 plans/:id 的 Suspense+Spin。
// 路由落地同批把 planDetail.tsx 报告名列翻成真链接（catch-all 那把锁随路由消失——6a ⑬/6b ⑨ 同款纪律）。
const PlanReportDetailPage = lazy(() => import("./pages/planReportDetail"));
// W1 缺口③：跨计划报告中心（/plan-reports）懒载——计划跑出的报告聚合成一张可筛列表，
// 与详情路由 plan-reports/:id 同族但无参段。MS 跟踪主线「计划→报告」的聚合读面。
const PlanReportsPage = lazy(() => import("./pages/planReports"));
// 候选只读预览同族（1F T4）：静态引着 Canvas（@xyflow），必须懒载，别进主 chunk。
const ScenePreviewPage = lazy(() => import("./pages/scenePreview"));
const UiCaseDetailPage = lazy(() => import("./pages/uiCaseDetail"));
// ADB 用例详情同族：步骤编辑器引 StepListEditor/参数表单，与 UI 详情同口径走懒载。
const AdbCaseDetailPage = lazy(() => import("./pages/adbCaseDetail"));
// D191：缺陷详情（评论/关联用例/关注）。非画布页但同族走懒载，保持首屏不背详情组件。
const DefectDetailPage = lazy(() => import("./pages/defectDetail"));
// D193：功能用例详情（动态字段）。同族懒载。
const FunctionalCaseDetailPage = lazy(() => import("./pages/functionalCaseDetail"));
// D194：评审详情。
const CaseReviewDetailPage = lazy(() => import("./pages/caseReviewDetail"));
// D202：公开分享页（不登录），独立于 RequireAuth/Shell。
const ShareViewPage = lazy(() => import("./pages/shareView"));
// 【2026-12-18 修：这行原本写的是 lazy(() => import("./pages/shareManage"))，而路由表
// :230 是**静态挂载**（<ShareManagePage /> 外面没有 <Suspense>）—— lazy 组件在同步输入
// 期间 suspend 会让整棵树被 ErrorBoundary 换成 "Something went wrong."。实测复现：
// 直接输 #/share-manage 进页就白屏，控制台两条 error。改静态导入与同族的 reports /
// analysis / track 一致 —— 它们本来就是静态的，注释里也早写了「本页无 Monaco/图表分片，
// lazy 只会多一次往返」，那行代码和自己的注释是反的。若将来真要懒载，**必须同时**给
// 路由表那个 element 包 <Suspense fallback={<Spin style={{display:'block'}} />}>。
import ShareManagePage from "./pages/shareManage";
// D293：性能压测报告详情（/performance-reports/:runId）。同族懒载，保持首屏不背详情组件。
const PerformanceReportPage = lazy(() => import("./pages/performanceReport"));
const PerformanceComparePage = lazy(() => import("./pages/performance/CompareReports"));

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, ready, bootstrap } = useAuth();
  useEffect(() => { void bootstrap(); }, [bootstrap]);
  if (!ready) return <Spin style={{ display: "block", margin: "20vh auto" }} />;
  if (!user && getToken()) return <Spin style={{ display: "block", margin: "20vh auto" }} />;
  if (!user) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

/**
 * 壳内的子路由表（Shell 的 Outlet 用它）。
 *
 * 单独拎出来是为了「切页签不销毁页面」：Shell 会给每个已打开的页面各渲染一份
 * 冻结了 location 的 pane（见 layout/KeepAlivePanes.tsx），每份都要拿这张表去
 * `useRoutes(routes, frozenLocation)`。表只有一份，pane 有多份——两处各写一张表
 * 就会出现「点进去的页和渲染出来的页不是同一条路由」。
 *
 * 形态保持不变（`{ path, element }` 字面量），因为 navRoute / navTargets 两道源码
 * 契约门按这个文本比菜单叶子与跳转目标，换个写法它们就静默失明。
 */
export const shellRoutes: RouteObject[] = [
      { index: true, element: <Workbench /> },
      // 7.1（G18）：工作台三张整页。路径挂在 workbench/ 下是刻意的——工作台是它们的唯一入口，
      // 挂在根级会让侧栏出现三个与工作台重复的叶子（侧栏收敛那轮的口径）。
      { path: "workbench/todo", element: <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}><WorkbenchTodoPage /></Suspense> },
      { path: "workbench/focus", element: <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}><WorkbenchFocusPage /></Suspense> },
      { path: "workbench/creation", element: <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}><WorkbenchCreationPage /></Suspense> },
      { path: "api", element: <ApiPage /> },
      { path: "api-home", element: <ApiHomePage /> },
      // G14：跨接口平铺的用例列表（MS 的「接口测试→用例」一等页）。无重依赖，同 api 静态挂载。
      { path: "api-cases", element: <ApiCasesPage /> },
      // D514：MS「测试」视图的调试页落点。路由不跟权限藏（口径同 navMenu 注释）：直访仍进得去，
      // 缺 api:debug:run 时页面自己给 locked 空态。
      { path: "api-quick-debug", element: <ApiQuickDebugPage /> },
      // G15：同步源是跨接口的项目级资源（一个源产出多个接口），值得一等页；门在页内。
      { path: "api-sync-sources", element: <ApiSyncSourcesPage /> },
      { path: "datasets", element: <DatasetsPage /> },
      { path: "runs", element: <RunsPage /> },
      // G16：接口测试的模块内报告入口——与 UI/性能报告同口径，各模块在自己的领地内有结论面。
      { path: "api/reports", element: <ApiReportsPage /> },
      // D183 步 6a：测试计划列表（任务中心）。只引 antd，无重依赖，静态挂载（同 runs/reports）。
      { path: "plans", element: <PlansPage /> },
      // D191：缺陷管理（列表 + 详情）；详情懒载，形状同 plans/:id。
      { path: "defects", element: <DefectsPage /> },
      { path: "defects/:id", element: (
        <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}>
          <DefectDetailPage />
        </Suspense>
      ) },
      // D193：功能用例本体（列表 + 详情）；详情懒载。
      { path: "functional/cases", element: <FunctionalCasesPage /> },
      { path: "functional/cases/:id", element: (
        <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}>
          <FunctionalCaseDetailPage />
        </Suspense>
      ) },
      // D194：用例评审（列表 + 详情）。
      { path: "reviews", element: <CaseReviewsPage /> },
      // D195：项目文件库。
      { path: "files", element: <FilesPage /> },
      // D196：任务中心（运行/排队/停止/重跑）。
      { path: "task-center", element: <TaskCenterPage /> },
      // D198：个人中心（不依赖项目）。
      { path: "me", element: <MePage /> },
      // D329：消息中心（顶栏铃铛的落点）。不包 ProjectGate：收件箱归属人是登录人，不是成员位。
      { path: "messages", element: <NotifyInboxPage /> },
      // D201：API Mock（服务/规则/公开入口）。
      { path: "mock", element: <MockPage /> },
      { path: "reviews/:id", element: (
        <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}>
          <CaseReviewDetailPage />
        </Suspense>
      ) },
      // D183 步 6b：计划详情。懒载 + Suspense/Spin 逐字对齐 reports/:id。
      { path: "plans/:id", element: (
        <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}>
          <PlanDetailPage />
        </Suspense>
      ) },
      // W1 缺口③：跨计划报告中心（无参段，React Router 精确段优先于 plan-reports/:id）。
      { path: "plan-reports", element: (
        <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}>
          <PlanReportsPage />
        </Suspense>
      ) },
      // D183 步 6c：计划报告详情。懒载 + Suspense/Spin 逐字对齐 plans/:id。
      { path: "plan-reports/:id", element: (
        <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}>
          <PlanReportDetailPage />
        </Suspense>
      ) },
      { path: "scene", element: <ScenesPage /> },
      { path: "scene/:id", element: (
        <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}>
          <SceneEditorPage />
        </Suspense>
      ) },
      { path: "reports", element: <ReportsPage /> },
      // D620（§1.F）：分享链接管理页——全项目分享链接的集中读面 + 吊销把手。
      // 静态挂载同 reports（本页无 Monaco/图表分片，lazy 只会多一次往返）。
      { path: "share-manage", element: <ShareManagePage /> },
      // D343（审计 A2）：分析域（用例趋势 / 交叉分析 / 计划通过率 / 报表存档）。
      { path: "analysis", element: <AnalysisPage /> },
      // D702：报表统计 → 项目报表（对位 MS #/report/project-statistics）。
      { path: "report/project-statistics", element: <ReportProjectPage /> },
      // D388（§210.58）：测试管理首页统计（缺陷/四类关联/失败态用例三条只读 slice）。
      { path: "track", element: <TrackPage /> },
      { path: "reports/:id", element: (
        <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}>
          <ReportDetailPage />
        </Suspense>
      ) },
      // 1F T4：Pilot 候选卡只读预览（D33 独立路由；payload 走 sessionStorage，查询串只带键名）。
      { path: "scene-preview", element: (
        <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}>
          <ScenePreviewPage />
        </Suspense>
      ) },
      { path: "settings", element: <SettingsPage /> },
      { path: "settings/mcp", element: <SettingsPage /> },
      { path: "settings/skills", element: <SettingsPage /> },
      // 系统参数（平台级：站点 URL / Prometheus / Selenium Grid / 帮助文档），对齐 MS「系统参数设置 / 基本配置」。
      { path: "settings/system-parameters", element: <SettingsShell><SystemParametersPage /></SettingsShell> },
      // 模型配置独立成页（2026-11-26）：平台级配置，不再占「项目与成员」的一个 Tab。
      { path: "models", element: <ModelConfigPage /> },
      // D270：组织页（平台级，不依赖当前项目；组织管理员也有入口）。
      { path: "orgs", element: <OrgsPage /> },
      { path: "ui/elements", element: <UiElementsPage /> },
      { path: "ui/cases", element: <UiCasesPage /> },
      // G04：UI 套件（场景层容器）。静态挂载同两个兄弟页——本页只引 antd + ui 共用件。
      { path: "ui/suites", element: <UiSuitesPage /> },
      // P0-6：UI 场景。静态挂载同两个兄弟页——本页只引 antd + ui 共用件。
      { path: "ui/scenarios", element: <UiScenariosPage /> },
      // G06：UI 报告。详情是本页 Drawer 而非子路由，所以没有 ui/reports/:id。
      // 静态挂载与两个兄弟页一致（本页无 Monaco/图表分片，lazy 只会多一次往返）。
      { path: "ui/reports", element: <UiReportsPage /> },
      { path: "ui/cases/:id", element: (
        <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}>
          <UiCaseDetailPage />
        </Suspense>
      ) },
      // 1D T9：设备卡片墙 + ADB 用例（列表静态、详情懒载，同 UI 用例的拆法）。
      { path: "adb/devices", element: <AdbDevicesPage /> },
      // D401：执行机自检（不读库，报本机 adb 的路径/来源/版本/能力/mDNS/凭据存在性）。
      { path: "adb/platform", element: <AdbPlatformPage /> },
      { path: "adb/cases", element: <AdbCasesPage /> },
      // ADB 测试的模块内报告入口——与接口/UI 报告同口径。
      { path: "adb/reports", element: <AdbReportsPage /> },
      { path: "adb/cases/:id", element: (
        <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}>
          <AdbCaseDetailPage />
        </Suspense>
      ) },
      // 1E 补记：通知渠道管理（§11.4.26，后端 1efaf08 已落地）。渠道是平台级配置，不挂项目前缀。
      { path: "notify/channels", element: <NotifyChannelsPage /> },
      // 1E 补记：定时任务页（§11.4.17，后端 schedule 服务面同期落地）。
      { path: "schedules", element: <SchedulesPage /> },
      // D293：性能测试（用例列表 + 压测报告详情）。
      { path: "performance-cases", element: <PerformanceCasesPage /> },
      // G12：性能首页。路由名按派发文档 §六 的固定表取 /performance（agent 深链只认这张表，
      // 自创名字会让对方的深链被 catch-all 弹回首页）；不与 /performance-cases 抢前缀——
      // 两者是不同的整段，matchable 按段比，navTargets 门也按段比。
      { path: "performance", element: <PerformanceHomePage /> },
      { path: "performance-reports", element: <PerformanceReportsPage /> },
      // 0141：性能报告独立对比页（可分享 ?left=&right=），精确段先于 :runId。
      { path: "performance-reports/compare", element: (
        <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}>
          <PerformanceComparePage />
        </Suspense>
      ) },
      { path: "performance-reports/:runId", element: (
        <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}>
          <PerformanceReportPage />
        </Suspense>
      ) },
      // D294：跨项目公共用例库（workspace 级用例池）。
      { path: "public-cases", element: <PublicCasesPage /> },
      // D295：项目版本管理（版本容器 / 最新版 / 启用开关）。
      { path: "project-versions", element: <ProjectVersionsPage /> },
      { path: "environments", element: <SettingsShell><EnvironmentsPage /></SettingsShell> },
      { path: "integrations", element: <SettingsShell><IntegrationsPage /></SettingsShell> },
      { path: "resource-pools", element: <SettingsShell><ResourcePoolsPage /></SettingsShell> },
      { path: "plugins", element: <SettingsShell><PluginsPage /></SettingsShell> },
      { path: "system/users", element: <SettingsShell><PlatformUsersPage /></SettingsShell> },
      { path: "system/audit-logs", element: <SettingsShell><AuditLogsPage /></SettingsShell> },
      // 0130：系统级 / 工作空间级操作日志独立页（项目级入口在「项目设置 → 操作日志」Tab）。
      { path: "system/operating-logs", element: <SettingsShell><SystemOperatingLogsPage /></SettingsShell> },
      { path: "workspace/operating-logs", element: <SettingsShell><WorkspaceOperatingLogsPage /></SettingsShell> },
      // 0130：授权管理（/system/license* 系统管理员门）与项目配额（/system/projects/quota*）。
      { path: "license", element: <SettingsShell><LicensePage /></SettingsShell> },
      { path: "project-quota", element: <SettingsShell><ProjectQuotaPage /></SettingsShell> },
      // G24（W2 dev-auth）：认证源配置（平台级，仅系统管理员，读门 system:auth:read）。
      { path: "system/auth-sources", element: <SettingsShell><AuthSourcesPage /></SettingsShell> },
      // G3：系统仪表盘（仅系统管理员，读位 system:info:read）跟着另外两枚系统页走同一段。
      { path: "system/dashboard", element: <SettingsShell><SystemDashboardPage /></SettingsShell> },
      // 2026-12-10：平台治理是**页内 tab**（切 tab 不动路由），所以这里只有一条路由；
      // 各分区原有的独立页（/models、/integrations …）保留，供外部深链直接进入。
      { path: "platform", element: <PlatformGovernancePage /> },
      // G1 / G3：工作空间与用户组不挂 /system/ 前缀——它们的读门是"空间角色 / 组织管理位"，
      // 空间管理员与组织管理员都要能进。前缀在这里就是门禁语义的一部分，
      // 写成 /system/* 会让下一个人以为非系统管理员进不来（D270 组织页的旧病）。
      { path: "workspaces", element: <SettingsShell><WorkspacesPage /></SettingsShell> },
      { path: "user-groups", element: <SettingsShell><UserGroupsPage /></SettingsShell> },
      // G10：项目列表 + 项目首页。首页路由写成 projects/:id/home 而不是 projects/:id——
      // 后者会与未来的项目级子页（设置/成员）抢一段，且页内 nav 已按 /home 落。
      { path: "projects", element: <SettingsShell><ProjectsPage /></SettingsShell> },
      { path: "projects/:id/home", element: <ProjectHomePage /> },
      // D296：版本视图（选版本 → 五类资产规模 → 直奔已筛好的列表）。
      { path: "version-view", element: <VersionViewPage /> },
];

// 路由表：createHashRouter（data router）——useBlocker 只在 data router 可用，
// 场景编辑器的「未保存离开拦截」依赖它；URL 形态（#/xxx）与 HashRouter 完全一致。
// shellRoutes 作为子表挂在 "/" 下；Shell 不再用 <Outlet /> 直接渲染，而是给每个
// 已打开的页签各开一个冻结 location 的 pane（layout/KeepAlivePanes.tsx），
// pane 自己拿 shellRoutes 去 useRoutes——所以这里子表原样挂、不做改写。
const router = createHashRouter([
  { path: "/login", element: <LoginPage /> },
  {
    path: "/",
    element: <RequireAuth><Shell /></RequireAuth>,
    children: shellRoutes,
  },
  // D202：公开分享页。必须在 catch-all 之前、且在 RequireAuth 之外——
  // 链接是给没登录的人看的，任何鉴权壳都会把它弹回登录页。
  { path: "/share/:token", element: (
    <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}>
      <ShareViewPage />
    </Suspense>
  ) },
  { path: "*", element: <Navigate to="/" replace /> },
]);

export default function App() {
  // 主题：首帧由 index.html 内联脚本先落 data-theme，挂载后 store 再同步一次并监听系统切换。
  // token 按当前 mode 现算——深浅各一套映射，不走 antd 的算法推导。
  const mode = useTheme((s) => s.mode);
  const theme = useAntdTheme(mode);
  useEffect(() => initTheme(), []);
  // 布局偏好跨设备：登录态一到就拉一次远端（失败静默，本地继续用）。
  // 放在 App 而不是各页面，是因为它只该在「换了设备/重装」时发生一次。
  const userId = useAuth((s) => s.user?.id);
  useEffect(() => { if (userId) void hydrateUiPrefs(userId); }, [userId]);
  return (
    // wave 必须显式关：主题里 motion: false 把动画时长归零，波纹节点等不到 animationend，
    // 清理回调永远不跑——每点一次就在控件上永久留一个同色方块（30×30、opacity 1）。
    // 暗色下尤其刺眼：复选框的波纹取 currentColor（#E9EEF2 正文色），看着像一块白底板；
    // 绿主按钮上则留下比底更浅的 #6FD3AC 内环，两处都被误读成「选中态变大了/边框出了问题」。
    // 动画本来就关了，波纹只是残留物，所以这里直接不生成，而不是再补一条 CSS 去隐藏。
    <ConfigProvider theme={theme} locale={zhCN} wave={{ disabled: true }}>
      <AntApp>
        {/* 全局错误边界：任一路由组件渲染 throw 时画「页面出错了 + 重试」，
            不让整棵树白屏成 React 默认的 "Something went wrong."（本文件 :133
            记录过这次真实事故）。放在 AntApp 内、RouterProvider 外——它要用主题
            上下文，且必须包住整个路由树才接得住任何页面的渲染错误。 */}
        <ErrorBoundary>
          <RouterProvider router={router} />
        </ErrorBoundary>
        {/* Pilot 是全局悬浮宿主，不属于任何路由：切页面不打断它，关窗口不销毁会话。
            放在 RouterProvider 之后、同一个 AntApp 里——它要用主题与 message 上下文，
            但不能被 Shell 包着（被包着就会随路由卸载，那正是这次改版要消灭的）。 */}
        <PilotDock />
      </AntApp>
    </ConfigProvider>
  );
}
