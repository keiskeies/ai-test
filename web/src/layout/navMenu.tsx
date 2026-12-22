// 侧栏菜单树 = 全站唯一的导航真相（侧栏、面包屑、当前项高亮都读这一份）。
//
// 从这个文件拆出来的原因很具体：面包屑的层级必须等于侧栏的层级，若两处各写一份
// 字符串，菜单改名后就会出现「侧栏叫 X、面包屑叫 Y」。于是菜单数据与它的派生
// （路由表、当前项、面包屑前缀）收在一处，shell.tsx 只负责画。
import type { ReactNode } from "react";
import {
  AndroidOutlined, ApiOutlined, BellOutlined, BookmarkOutlined, BoxesOutlined, BugOutlined,
  ChartOutlined, ClockCircleOutlined, CodeOutlined, DashboardOutlined, DatabaseOutlined, DesktopOutlined,
  ExperimentOutlined, FileTextOutlined, FolderOutlined, GaugeOutlined, HddOutlined, ImportOutlined, LayersOutlined,
  NodeIndexOutlined, OrderedListOutlined, PlayCircleOutlined, ProfileOutlined, ProjectOutlined, SafetyOutlined,
  ScheduleOutlined, SendOutlined, SettingOutlined, SparklesOutlined, TableOutlined, TeamOutlined,
  TerminalOutlined, ToolOutlined, UsergroupOutlined,
} from "../ui/icons";
// D318：叶子与项目应用开关的对应关系用到开关键的类型（只取类型，状态在 store 里）。
import type { AppFlagKey } from "../shared/projectApps";

export type LeafAction = "pilot";
export type Leaf = {
  key: string; label: string; testid: string; to?: string; icon: ReactNode; hidden?: boolean;
  /** 没有落点路由、点下去只做一件事的叶子（2026-12-04：Pilot 已是全局悬浮窗，不再是一页）。
   *  与 `to` 互斥。两者都没有的叶子不画——侧栏只画模块、页签条只画有落点或动作的项，
   *  摆了却点不动就是假入口。 */
  action?: LeafAction;
};
export type Group = { key: string; label: string; icon: ReactNode; children: Leaf[] };
/** ProLayout 的 route 项（只写我们用到的字段）。 */
export type RouteItem = { path: string; name: ReactNode; icon?: ReactNode; children?: RouteItem[] };

// §11.1 模块树。图标语义按各自域挑（旧版：工作台=人、任务中心=文档、ADB=品牌标）。
// 叶子一律带图标：无图标项 ProLayout 只留一个 display:none 的占位槽，17 个叶子的
// 文字因此全贴在同一根左轨上，与分组标题只差字号（2026-11-22 审计实测）。
export const MENU: Group[] = [
  {
    key: "g-work",
    label: "工作台",
    icon: <TeamOutlined />,
    children: [
      { key: "home", label: "项目与工作台", testid: "nav-home", to: "/", icon: <ProjectOutlined /> },
      { key: "bench", label: "Pilot 试验台", testid: "nav-bench", action: "pilot", icon: <ExperimentOutlined /> },
    ],
  },
  {
    key: "g-api",
    label: "API 测试",
    icon: <ApiOutlined />,
    children: [
      { key: "api-home", label: "接口首页", testid: "nav-api-home", to: "/api-home", icon: <DashboardOutlined /> },
      { key: "api", label: "接口管理", testid: "nav-api", to: "/api", icon: <CodeOutlined /> },
      // G14：MS 把「用例」与「接口」并列为两个一级落点，本仓此前只有「点开接口再看用例」，
      // 跨接口的用例视角没有入口。与 api/scene 同挂 api.test 开关（见 LEAF_APP 的理由）。
      { key: "api-cases", label: "接口用例", testid: "nav-api-cases", to: "/api-cases", icon: <OrderedListOutlined /> },
      // D514：对位 MS「测试」视图那张随时可开的调试页——先试通再建接口。此前调试只住在接口
      // 编辑抽屉里，想验一个地址得先起一份会进列表的档案；这一页把顺序反过来（页头注释有全因）。
      { key: "api-quick-debug", label: "快捷调试", testid: "nav-api-quick-debug", to: "/api-quick-debug", icon: <PlayCircleOutlined /> },
      // G15：同步源是「外部定义 → 本仓接口」的入口，与接口用例并列值得一等菜单项。
      // 图标用 ImportOutlined（拉取导入的语义），不重复用 ApiOutlined——同一组里 API Mock 已占它。
      { key: "api-sync", label: "同步源", testid: "nav-api-sync", to: "/api-sync-sources", icon: <ImportOutlined /> },
      { key: "scene", label: "场景编排", testid: "nav-scene", to: "/scene", icon: <NodeIndexOutlined /> },
      { key: "datasets", label: "数据集", testid: "nav-datasets", to: "/datasets", icon: <DatabaseOutlined /> },
      { key: "mock", label: "API Mock", testid: "nav-mock", to: "/mock", icon: <ApiOutlined /> },
      // G16：接口测试的执行结论面——模块自己的报告入口，不在任务中心里翻来翻去。
      { key: "api-reports", label: "接口报告", testid: "nav-api-reports", to: "/api/reports", icon: <FileTextOutlined /> },
    ],
  },
  {
    key: "g-ui",
    label: "UI 测试",
    icon: <DesktopOutlined />,
    children: [
      { key: "ui-elements", label: "元素库", testid: "nav-ui-elements", to: "/ui/elements", icon: <LayersOutlined /> },
      // G04：套件是「用例的容器」，排在 UI 用例前面（先看组、再看组里的用例）。
      // 图标用 BoxesOutlined（成组装物），不与元素库的 LayersOutlined 撞语义。
      { key: "ui-suites", label: "UI 套件", testid: "nav-ui-suites", to: "/ui/suites", icon: <BoxesOutlined /> },
      { key: "ui-cases", label: "UI 用例", testid: "nav-ui-cases", to: "/ui/cases", icon: <OrderedListOutlined /> },
      // P0-6：UI 场景（多步骤合一执行的资产），排在用例之后、报告之前（写→跑→看结论）。
      // 图标用 PlayCircleOutlined（「一键跑完一份报告」的语义），不与用例的 OrderedList 撞。
      { key: "ui-scenarios", label: "UI 场景", testid: "nav-ui-scenarios", to: "/ui/scenarios", icon: <PlayCircleOutlined /> },
      // G06：UI 执行的结论面（报告中心混排所有对象类型，这一页只讲 UI）。
      { key: "ui-reports", label: "UI 报告", testid: "nav-ui-reports", to: "/ui/reports", icon: <FileTextOutlined /> },
    ],
  },
  {
    key: "g-adb",
    label: "ADB 测试",
    icon: <AndroidOutlined />,
    children: [
      { key: "adb-devices", label: "设备管理", testid: "nav-adb-devices", to: "/adb/devices", icon: <HddOutlined /> },
      // D401：执行机自检——排查「设备连不上」之前先看执行机自己的 adb 是什么状况。
      { key: "adb-platform", label: "ADB 环境自检", testid: "nav-adb-platform", to: "/adb/platform", icon: <SafetyOutlined /> },
      { key: "adb-cases", label: "ADB 用例", testid: "nav-adb-cases", to: "/adb/cases", icon: <TerminalOutlined /> },
      // ADB 测试的执行结论面——模块自己的报告入口。
      { key: "adb-reports", label: "ADB 报告", testid: "nav-adb-reports", to: "/adb/reports", icon: <FileTextOutlined /> },
    ],
  },
  {
    // D191：补 MS 的「测试跟踪」一级；D193 功能用例本体已落地（评审仍在后续批次）。
    key: "g-tracking",
    label: "测试跟踪",
    icon: <BugOutlined />,
    children: [
      { key: "cases", label: "功能用例", testid: "nav-cases", to: "/functional/cases", icon: <OrderedListOutlined /> },
      // D294：跨项目公共用例库（workspace 级用例池，只读/授权由后端 perm + 归属项目把关）。
      { key: "public-cases", label: "公共用例库", testid: "nav-public-cases", to: "/public-cases", icon: <BoxesOutlined /> },
      { key: "reviews", label: "用例评审", testid: "nav-reviews", to: "/reviews", icon: <ProfileOutlined /> },
      // I-1（2026-12-12 计划 §4.5）：测试计划从「任务中心」回归「测试跟踪」——
      // MS 的跟踪主线（用例→评审→计划→缺陷）在同一模块内闭环，计划夹在评审与缺陷之间
      // 正是它的流程位（评审完的用例进计划，计划跑出的问题进缺陷）。
      // 路由 /plans 不动、testid 不动：换的是分组，不是页面（MENU 是唯一真相，面包屑自动跟随）。
      { key: "plans", label: "测试计划", testid: "nav-plans", to: "/plans", icon: <TableOutlined /> },
      // W1 缺口③：跨计划报告中心。MS 跟踪主线「计划→报告」的聚合读面，放在测试计划之后、
      // 缺陷之前——计划跑出的报告聚合成一张可筛列表，正是跟踪主线流程位。
      { key: "plan-reports", label: "计划报告", testid: "nav-plan-reports", to: "/plan-reports", icon: <FileTextOutlined /> },
      { key: "defects", label: "缺陷管理", testid: "nav-defects", to: "/defects", icon: <BugOutlined /> },
      // D388（§210.58）：测试管理首页统计（缺陷/四类关联/失败态用例三条只读 slice，MS TrackController 投影面）。
      { key: "track", label: "测试管理首页", testid: "nav-track", to: "/track", icon: <DashboardOutlined /> },
    ],
  },
  {
    // D293：性能测试是 MS 的一级模块（性能用例 + 压测报告），单独成组而不是塞进「API 测试」：
    // 它的产物是压测报告（并发/吞吐/分位），与接口功能的通过率不是一回事。
    key: "g-perf",
    label: "性能测试",
    icon: <GaugeOutlined />,
    children: [
      // G12：性能首页（对位 MS「性能测试 → 概览」）。与 api-home 同口径：模块的概览页
      // 是一等入口，不是从列表页里翻出来的第二层。
      { key: "performance-home", label: "性能首页", testid: "nav-performance-home", to: "/performance", icon: <DashboardOutlined /> },
      { key: "performance", label: "性能用例", testid: "nav-performance", to: "/performance-cases", icon: <GaugeOutlined /> },
      { key: "performance-reports", label: "性能报告", testid: "nav-performance-reports", to: "/performance-reports", icon: <FileTextOutlined /> },
    ],
  },
  {
    // D702：MS 一级模块「报表统计」——项目报表（测试用例统计 / 测试用例趋势两张卡）。
    key: "g-report", label: "报表统计", icon: <ChartOutlined />,
    children: [{ key: "report-project", label: "项目报表", testid: "nav-report-project",
      to: "/report/project-statistics", icon: <ChartOutlined /> }],
  },
  {
    // I-1（2026-12-12 计划 §4.5）：「任务中心」改名「执行中心」——这一组本来就全是
    // 执行域的落点（运行/报告/分析/定时），旧组名和 /task-center 这一页撞名，
    // 让人以为组是那一页的下级。plans 已移入 g-tracking（跟踪主线），
    // reports 改名「全部报告」留在这里：它混排 api/scenario/ui/adb 的执行结论，
    // 属执行域而不属计划域（LEAF_APP 注释里同款口径）。
    key: "g-task",
    label: "执行中心",
    icon: <ProfileOutlined />,
    children: [
      { key: "task-center", label: "任务中心", testid: "nav-task-center", to: "/task-center", icon: <ClockCircleOutlined /> },
      { key: "runs", label: "运行记录", testid: "nav-runs", to: "/runs", icon: <ClockCircleOutlined /> },
      { key: "reports", label: "全部报告", testid: "nav-reports", to: "/reports", icon: <FileTextOutlined /> },
      // D343（审计 A2）：分析域（用例趋势 / 交叉分析 / 计划通过率 / 报表存档）。
      // 只读聚合 + 存查询配置，非 MS 复刻项（plan-trend 是我方扩展），不挂项目应用开关。
      { key: "analysis", label: "分析", testid: "nav-analysis", to: "/analysis", icon: <ExperimentOutlined /> },
      { key: "cron", label: "定时任务", testid: "nav-cron", to: "/schedules", icon: <ScheduleOutlined /> },
      // D620（§1.F）：分享链接管理页。跨对象（报告/计划报告/接口文档/压测报告）的产物分发面，
      // 属执行域；与 share.enable 同生共死（关掉分享后还留着入口 = 假入口，LEAF_APP 同口径）。
      { key: "share-manage", label: "分享管理", testid: "nav-share-manage", to: "/share-manage", icon: <SendOutlined /> },
    ],
  },
  {
    // 2026-12-10 业主：「系统设置下怎么这么多 tab，要不要再抽一个模块出来」。
    // 原来 9 项挤一条栏够呛，且两类东西混在一起：**跟当前项目走**的（项目设置/环境/
    // 版本/文件/项目列表）与**平台级治理**的（组织/工作空间/用户组/用户）。
    // 现在拆成两个一级模块：项目管理 = 前者，系统设置 = 后者。语义与 MS 也对得上。
    key: "g-project",
    label: "项目管理",
    icon: <FolderOutlined />,
    children: [
      { key: "settings", label: "项目设置", testid: "nav-settings", to: "/settings", icon: <UsergroupOutlined /> },
      { key: "environments", label: "环境管理", testid: "nav-environments", to: "/environments", icon: <ApiOutlined /> },
      // D295：项目版本管理（最新版是新建资产的默认版本；最新版/被引用版本不可删）。
      { key: "versions", label: "版本管理", testid: "nav-versions", to: "/project-versions", icon: <BookmarkOutlined /> },
      { key: "files", label: "文件管理", testid: "nav-files", to: "/files", icon: <FileTextOutlined /> },
      // G10：项目本体。与组织/工作空间同为"分组与管理层"，顺序按层级从上到下（组织 → 空间 → 项目）。
      // 不挂项目应用开关：这一页正是"换项目/建项目"的地方，任何项目级开关都不该把它藏起来
      // （藏起来等于把人锁在当前项目里，与本页存在的理由相反）。
      { key: "projects", label: "项目列表", testid: "nav-projects", to: "/projects", icon: <ProjectOutlined /> },
    ],
  },
  {
    key: "g-sys",
    label: "系统设置",
    icon: <SettingOutlined />,
    children: [
      // D270：组织是平台级分组层，不依赖当前项目——独立成页，组织管理员（非系统管理员）
      // 也有入口；此前只挂在设置页的系统管理员 Tab 下，组织管理员界面是死路。
      { key: "orgs", label: "组织", testid: "nav-orgs", to: "/orgs", icon: <TeamOutlined /> },
      // G1：工作空间（含配额）。与组织同为"分组与管理层"，读门是空间角色而非系统管理员位，
      // 所以它是可见叶子、不进 PLATFORM_ONLY——收进平台管理索引等于把空间管理员挡在门外。
      { key: "workspaces", label: "工作空间", testid: "nav-workspaces", to: "/workspaces", icon: <LayersOutlined /> },
      // G3：用户组（挂在组织下，按组织的管理位授权，组织管理员可进），同上一条口径。
      { key: "user-groups", label: "用户组", testid: "nav-user-groups", to: "/user-groups", icon: <UsergroupOutlined /> },
      // 2026-12-02：平台用户 / 审计日志从「项目与成员」Tab 拆成独立页（MS 同为系统设置独立入口）。
      { key: "platform-users", label: "用户管理", testid: "nav-platform-users", to: "/system/users", icon: <UsergroupOutlined /> },
      // 2026-12-10 业主：「入口乱七八糟」——平台级配置与治理统一从这里进（独立一页），
      // 不再挂在项目设置的 Tab 下，模型配置也不再于两处各出现一次。
      { key: "platform", label: "平台治理", testid: "nav-platform", to: "/platform", icon: <SafetyOutlined /> },
      // ── 以下为平台治理页：2026-12-03 起不再平铺在侧栏（16 项把 900px 视口撑成两屏），
      // 统一从「项目设置 → 平台管理」二级导航进入。路由保留，直访与深链不变。
      { key: "version-view", label: "版本视图", testid: "nav-version-view", to: "/version-view", icon: <DashboardOutlined />, hidden: true },
      // 2026-12-10 业主：系统设置归"平台级治理"这一组，模型配置是平台级配置，放这里。
      // 它原来收在「平台管理」索引里（2026-11-26 独立成页时），现在回到系统设置一级。
      // 模型配置：平台治理页的卡片之一。2026-12-10 曾把它从菜单里删掉换成 /platform，
      // 结果 /models 不再是"菜单页"，页签条只能拿 URL 尾段当标题（显示成 models）。
      // 保留为 hidden 叶子：不进侧栏/页签条，但让「这是一页菜单」的事实留在 PATH_TO_KEY 里。
      { key: "model", label: "模型配置", testid: "nav-model", to: "/models", icon: <ExperimentOutlined />, hidden: true },
      { key: "integrations", label: "服务集成", testid: "nav-integrations", to: "/integrations", icon: <NodeIndexOutlined />, hidden: true },
      { key: "resource-pools", label: "资源池", testid: "nav-resource-pools", to: "/resource-pools", icon: <HddOutlined />, hidden: true },
      { key: "plugins", label: "插件管理", testid: "nav-plugins", to: "/plugins", icon: <BoxesOutlined />, hidden: true },
      { key: "mcp", label: "MCP 服务", testid: "nav-mcp", to: "/settings/mcp", icon: <ToolOutlined />, hidden: true },
      { key: "skills", label: "Skills", testid: "nav-skills", to: "/settings/skills", icon: <SparklesOutlined />, hidden: true },
      { key: "notify", label: "通知渠道", testid: "nav-notify", to: "/notify/channels", icon: <BellOutlined />, hidden: true },
      // 系统参数（平台级基础配置）：与通知渠道同口径，非系统管理员不留恒 403 的入口。
      { key: "sysparams", label: "系统参数", testid: "nav-sysparams", to: "/settings/system-parameters", icon: <ToolOutlined />, hidden: true },
      { key: "audit-logs", label: "审计日志", testid: "nav-audit-logs", to: "/system/audit-logs", icon: <FileTextOutlined />, hidden: true },
      // G24（W2 dev-auth）：认证源（LDAP/CAS/OIDC/OAuth2 登录源配置）。平台级系统管理员页，
      // 与 system/users、system/audit-logs 同口径收进平台治理二级导航（不进侧栏一级）。
      { key: "auth-sources", label: "认证源", testid: "nav-auth-sources", to: "/system/auth-sources", icon: <SafetyOutlined />, hidden: true },
      // G3：系统仪表盘（读位 system:info:read，仅系统管理员）——与审计日志同类，收进索引页。
      { key: "system-dashboard", label: "系统仪表盘", testid: "nav-system-dashboard", to: "/system/dashboard", icon: <DashboardOutlined />, hidden: true },
      // 0130：授权管理 / 项目配额 / 三级作用域操作日志（系统级与工作空间级；项目级在项目设置 Tab）。
      // 全部 hidden：平台级入口统一从「平台治理」进入，路由与深链保留（口径同上方几条）。
      { key: "license", label: "授权管理", testid: "nav-license", to: "/license", icon: <SafetyOutlined />, hidden: true },
      { key: "project-quota", label: "项目配额", testid: "nav-project-quota", to: "/project-quota", icon: <LayersOutlined />, hidden: true },
      { key: "system-operating-logs", label: "系统操作日志", testid: "nav-system-operating-logs", to: "/system/operating-logs", icon: <FileTextOutlined />, hidden: true },
      { key: "workspace-operating-logs", label: "工作空间操作日志", testid: "nav-workspace-operating-logs", to: "/workspace/operating-logs", icon: <FileTextOutlined />, hidden: true },
    ],
  },
];

export const ROUTES: Record<string, string> = {};
for (const g of MENU) for (const l of g.children) if (l.to) ROUTES[l.key] = l.to;
export const PATH_TO_KEY: Record<string, string> = Object.fromEntries(
  Object.entries(ROUTES).map(([k, p]) => [p, k]),
);
// 详情页按前缀回落到所属列表项（否则侧栏在详情页上「什么都不选中」）。
export const PREFIX_TO_KEY: Array<[string, string]> = [
  ["/scene/", "scene"], ["/reports/", "reports"], ["/plans/", "plans"], ["/plan-reports/", "plans"],
  ["/ui/cases/", "ui-cases"], ["/adb/cases/", "adb-cases"], ["/defects/", "defects"],
  ["/functional/cases/", "cases"], ["/reviews/", "reviews"],
  // D293/D295：性能报告详情回落「性能用例」；版本页没有详情路由，前缀留给未来的 /project-versions/:id。
  ["/performance-reports/", "performance"], ["/performance-cases/", "performance"],
  ["/project-versions/", "versions"],
  // G10：项目首页 /projects/:id/home 回落「项目列表」——高亮与面包屑都跟着列表走，
  // 与 /plans/:id 回落 plans 同一口径。
  ["/projects/", "projects"],
];

export function currentKey(pathname: string): string {
  const exact = PATH_TO_KEY[pathname];
  if (exact) return exact;
  const hit = PREFIX_TO_KEY.find(([p]) => pathname.startsWith(p));
  // 什么都不命中就返回空串，**不回落 home**：/me、/scene-preview 这类不在菜单里的页面
  // 若回落成 home，侧栏会把「项目与工作台」点成选中态——顶栏面包屑写着「个人中心」，
  // 侧栏却指着一个没打开的页面，两处只有一处是真的（2026-11-26 截图实测）。
  return hit ? hit[1] : "";
}

/** 侧栏用的「叶子 key」→ 所在分组与叶子本身（面包屑与高亮都按它查）。 */
export function leafOf(key: string): { group: Group; leaf: Leaf } | null {
  for (const g of MENU) {
    const leaf = g.children.find((l) => l.key === key);
    if (leaf) return { group: g, leaf };
  }
  return null;
}

/**
 * 路由 → 面包屑前缀（不含当前页尾节点）。
 * 只认**真实命中**：`/me`、`/share/...` 这类不在菜单里的路由返回空数组，
 * 不能像侧栏高亮那样回落到 home——那会把「个人中心」画成「工作台 / 项目与工作台」。
 */
export function trailFor(pathname: string): Array<{ label: string; to?: string }> {
  const exact = PATH_TO_KEY[pathname];
  const hit = exact ?? PREFIX_TO_KEY.find(([p]) => pathname.startsWith(p))?.[1];
  if (!hit) return [];
  const found = leafOf(hit);
  if (!found) return [];
  // 分组没有落点（它是层级标签不是页面），叶子有落点——详情页可一键回列表。
  return [{ label: found.group.label }, { label: found.leaf.label, to: found.leaf.to }];
}

/**
 * 叶子 → 项目应用开关（D318）。开关的 description 早就写着「项目菜单显示…」，
 * 这一份映射就是那句文案的兑现点：关掉即从侧栏消失，而不是摆着让人点了没动静。
 *
 * 只列受开关管的叶子，其余恒显示。三个刻意的边界：
 * - 数据集 / 运行记录 / 报告中心 / 任务中心 / 定时任务不挂开关：「接口测试」的文案只承诺
 *   接口定义·用例·场景三个落点。关掉它之后，场景列表里已选的数据集仍要能看懂、
 *   在途与历史的运行记录仍要能查得到——拿一个模块的开关顺手拿走另一个模块的历史，
 *   是假开关的反面（真开关也会做错）。报告中心同理：它混排 api/scenario/ui/adb 的
 *   执行结论，属于执行域而不是计划域；挂在 testplan.enable 上等于关掉计划后连
 *   API/ADB 已有结论的入口都没有了（运行记录却还在），是同一类错拿。
 * - ADB 测试没有对应开关（后端 8 项里没有 adb 位），不硬造一个。
 * - 路由本身不跟着藏（口径同 D165 的 notify/sysparams）：直访仍进得去页面，
 *   页面自己给诚实空态。侧栏是导航，不是权限。
 */
export const LEAF_APP: Record<string, AppFlagKey> = {
  // G14：接口首页是 API 模块的概览（定义/用例/场景/运行的聚合数），开关关掉后它还画着
  // 一个已停用模块的存量数字 = 假入口，所以与 api/scene 同挂 api.test。
  "api-home": "api.test",
  api: "api.test",
  // G14：接口用例是 api.test 那个模块的对象面之一（关掉接口测试后还画着它的存量列表
  // = 假入口），与 api-home / api / scene 同挂同一档。
  "api-cases": "api.test",
  // D514：快捷调试跑的是接口测试这条链上的请求，关掉 api.test 后还留着这枚入口
  // = 假入口（点进去是一页没有意义的调试台），与 api-cases 同挂一档。
  "api-quick-debug": "api.test",
  // G15：同步源产出的是接口定义，关掉接口测试后它还画着就是假入口，与 api-cases 同挂一档。
  "api-sync": "api.test",
  scene: "api.test",
  mock: "mock.enable",
  // G16：接口报告与 api 模块同生共死——关掉 API 测试后还留着就是假入口。
  "api-reports": "api.test",
  "ui-elements": "ui.test",
  // G04：套件是 UI 用例的容器，与用例同生共死——关掉 UI 测试还留着套件入口就是假入口。
  "ui-suites": "ui.test",
  "ui-cases": "ui.test",
  // P0-6：UI 场景同属 ui.test 那个模块（关掉 UI 测试后还留着场景入口 = 假入口）。
  "ui-scenarios": "ui.test",
  // G06：UI 报告同属 ui.test 那个模块（关掉 UI 测试后还留着报告入口 = 假入口，
  // 点进去是一页恒为空的列表）。
  "ui-reports": "ui.test",
  plans: "testplan.enable",
  // D620：分享管理页与分享功能同生共死——关掉 share.enable 后还留着入口就是假入口。
  "share-manage": "share.enable",
};

/**
 * 仅系统管理员可见的叶子（平台级治理面）。路由本身不藏：直访仍进得去，页面给诚实空态。
 * 2026-12-02：用户管理 / 审计日志拆成独立页后并入这份名单——它们与通知渠道、系统参数
 * 同属平台级配置，非管理员留入口只会引入恒 403 的页。
 */
const PLATFORM_ONLY = new Set(["notify", "sysparams", "platform-users", "audit-logs"]);

/**
 * 一个分组在当前登录态/项目开关下**真正画得出来**的叶子。
 *
 * 侧栏与页签条共用这一份筛子（menuRoutes 与 moduleLeavesFor 各调一次），因为两处的
 * 「可见」必须是同一个答案：侧栏藏掉的项，页签条摆出来就是点了要 403 的假入口；
 * 反过来页签条藏掉的项、侧栏还让人点进去，两处就各自演化出两套导航真相。
 */
function visibleLeaves(group: Group, isSysAdmin: boolean,
                       appEnabled?: (key: AppFlagKey) => boolean): Leaf[] {
  return group.children
    // 2026-12-03：平台治理页移入「项目设置 → 平台管理」二级导航（hidden），不再平铺侧栏。
    .filter((l) => !l.hidden)
    // D165 §11.5.1「按钮级权限点隐藏(非禁用)」：通知渠道是平台级配置，非系统管理员留入口
    // 只会引入恒 403 的页。路由本身不藏：直访仍进得去，页面给诚实空态。
    .filter((l) => !PLATFORM_ONLY.has(l.key) || isSysAdmin)
    .filter((l) => !appEnabled || !LEAF_APP[l.key] || appEnabled(LEAF_APP[l.key]));
}

/**
 * 某个地址所属模块（菜单分组）的可见二级菜单项——页签条固定区的唯一数据源。
 *
 * 详情页也算：`/scene/7` 经 currentKey 的前缀回落属于 API 测试组，所以打开场景详情时
 * 条上仍是那一排 API 菜单。什么都不命中（/me、/share/x）返回空数组，页签条就只画
 * 导航历史——不给「个人中心」硬凑一个模块导航（不回落 home 的口径同 currentKey）。
 */
export function moduleLeavesFor(pathname: string, isSysAdmin: boolean,
                                appEnabled?: (key: AppFlagKey) => boolean): Leaf[] {
  const key = currentKey(pathname);
  if (!key) return [];
  const found = leafOf(key);
  return found ? visibleLeaves(found.group, isSysAdmin, appEnabled) : [];
}

/**
 * 全站一级模块与各自可见的二级项——侧栏（只画模块）与页签条固定段（只画当前模块的二级项）
 * 共用的唯一数据源。
 *
 * 2026-12-10 业主裁定（附 MeterSphere 截图）：「左侧是一级菜单，右侧的 tab 是各个二级页面」。
 * 于是侧栏不再画二级树（没有手风琴、没有悬停飞层），一级模块平铺 8 项；每个模块点下去去它
 * 自己的第一个可见落点页（模块本身不是一页，层级标签不可点——面包屑那一层同样不可点）。
 * 二级页面由页签条固定段承载（moduleLeavesFor），两处读同一个 visibleLeaves 筛子。
 */
export function modulesFor(isSysAdmin: boolean,
                           appEnabled?: (key: AppFlagKey) => boolean): Array<{
  key: string; label: string; icon: ReactNode; leaves: Leaf[]; landing: string | null;
}> {
  return MENU.map((g) => {
    const leaves = visibleLeaves(g, isSysAdmin, appEnabled);
    return {
      key: g.key, label: g.label, icon: g.icon, leaves,
      landing: leaves.find((l) => l.to)?.to ?? null,
    };
  }).filter((g) => g.leaves.length > 0);
}

/** 当前地址所属模块的落点——侧栏高亮用（ProLayout 按 location.pathname 匹配 route.path）。
 *  菜单外地址（/me、/share/x）返回 null：侧栏一项都不选中，不回落工作台（同 currentKey 口径）。 */
export function moduleLandingFor(pathname: string, isSysAdmin: boolean,
                                 appEnabled?: (key: AppFlagKey) => boolean): string | null {
  const key = currentKey(pathname);
  if (!key) return null;
  const groupKey = leafOf(key)?.group.key;
  if (!groupKey) return null;
  return modulesFor(isSysAdmin, appEnabled).find((m) => m.key === groupKey)?.landing ?? null;
}

/**
 * 侧栏的 ProLayout 路由：一级模块平铺，**不带 children**。
 *
 * 没有落点的模块整项不画（口径同 menuRoutes 的空组：点了没地方去的入口是假导航）。
 * 二级项的 `nav-*` 锚点跟着叶子搬到页签条固定段（ShellTabs），不再挂在侧栏。
 */
export function moduleRoutes(isSysAdmin: boolean,
                             appEnabled?: (key: AppFlagKey) => boolean): RouteItem[] {
  return modulesFor(isSysAdmin, appEnabled)
    .filter((m) => m.landing !== null)
    .map((m) => ({
      path: m.landing as string,
      icon: m.icon,
      name: <span data-testid={"nav-module-" + m.key}>{m.label}</span>,
    }));
}

/**
 * 地址回落到的菜单落点：`/scene/7` → `/scene`，`/api` → `/api`。
 * 菜单外（/me、/share/x）与动作叶子（Pilot 试验台没有落点）返回 null。
 * 页签条用它做两件事：关掉最后一个详情页时回所属列表页；固定项按列表页比对当前地址。
 */
export function fallbackLeafPath(pathname: string): string | null {
  const key = currentKey(pathname);
  if (!key) return null;
  return ROUTES[key] ?? null;
}
