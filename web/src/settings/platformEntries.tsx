// 平台治理的 11 个分区（2026-12-10）。
//
// 顺序即左侧 tab 的顺序：模型是配置的根 → 集成/资源池/插件是能力 → MCP/Skills 是扩展
// → 通知/参数是平台基础 → 审计/仪表盘是回看。用户管理不在这张表里（它是侧栏的一级页）。
//
// **内部 tab 不是路由**（业主 2026-12-10：「内部 tab 切换为何会影响路由地址」）：
// 切 tab 是页面内的状态变化，地址栏与浏览器前进后退都不该动。各页原有的独立路由
// （/models、/integrations …）保留，那是「从外部深链进入某一页」的场景，与这里的
// tab 是两条互不影响的路径。
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import {
  Activity, Bell, Boxes, Cpu, FileClock, GitBranch, KeyRound, Plug, ScrollText, Server,
  ShieldCheck, SlidersHorizontal, Sparkles,
} from "lucide-react";
import { can } from "../auth/perms";
import ModelConfig from "../pages/modelConfig";
import IntegrationsPage from "../pages/integrations";
import ResourcePoolsPage from "../pages/resourcePools";
import PluginsPage from "../pages/plugins";
import McpTab from "./McpTab";
import SkillTab from "./SkillTab";
import NotifyChannelsPage from "../pages/notifyChannels";
import SystemParametersPage from "../pages/systemParameters";
import AuditLogsPage from "../pages/auditLogs";
import SystemDashboardPage from "../pages/systemDashboard";
import VersionViewPage from "../pages/versionView";
import AuthSourcesPage from "../pages/authSources";
import LicensePage from "../pages/license";
import ProjectQuotaPage from "../pages/projectQuota";

/** 判定「这一项在当前登录态下读得到吗」所需的输入。
 *  perms 由调用方用 `patternsForProject(project, is_system_admin)` 算好（auth/perms.ts:43）——
 *  与各独立页面自己算的那一份是同一个函数、同一份输入，所以两处的答案天然同值。 */
export type PlatformReadCtx = { perms: string[]; isSysAdmin: boolean };

export type PlatformEntry = {
  /** 页内标识：只用于 tab 选中态，不是 URL。 */
  key: string;
  title: string;
  desc: string;
  icon: LucideIcon;
  node: ReactNode;
  /**
   * 这一项的**读门**，2026-12-13 D-5 加：`/platform` 里画不画这个 tab，
   * 必须与内嵌那一页自己的门**同一个谓词**（画了点进去 403 = 假门；
   * 不画而那页其实可读 = 把能力藏没了，两个方向都是 bug）。
   * 因此下面每一条的谓词都是**照抄对应页面里那一行**（出处写在行内注释），
   * 不在这张表里另编一套更宽或更严的判定；两种形状（`isSysAdmin && can(...)`
   * 与裸 `can(...)`）都保留原样 —— 拼成 `perm` + `needsSysAdmin` 两个字段
   * 就没法诚实表达「裸 can」那种。
   */
  read: (ctx: PlatformReadCtx) => boolean;
  /** 左侧页签的分段标题（2026-12-13 I-3）。四段的依据是本文件头注 :3-4 那句既有顺序理由，
   *  不是新造的「平台级 / 空间级」两组：11 项里只有版本视图不是平台级，两组会是 10:1。 */
  group: string;
};

/** 「模型与能力」段：模型是配置的根，集成 / 资源池 / 插件是执行能力（头注 :3-4）。 */
const GROUP_CAPABILITY = "模型与能力";
/** 「扩展」段：MCP / Skills 是给 Agent 装的扩展。 */
const GROUP_EXTENSION = "扩展";
/** 「平台基础」段：通知渠道与系统参数是全站跑起来的前提。 */
const GROUP_BASE = "平台基础";
/** 「回看」段：审计日志 / 系统仪表盘 / 版本视图都不改配置，只回看已经发生的事。 */
const GROUP_REVIEW = "回看";

/** MCP / Skills 原来是「设置页的独立路由 + 平台索引里的卡片」；这里直接内嵌面板本体。
 *  它们自己的页面（/settings/mcp 等）仍保留，管的是「从外部直接打开这一块」。 */
function McpPanel() {
  return <McpTab canManage />;
}
function SkillPanel() {
  return <SkillTab canManage />;
}

export const PLATFORM_ENTRIES: PlatformEntry[] = [
  {
    key: "models", title: "模型配置", desc: "全站模型网关、默认位与能力位", icon: Cpu, node: <ModelConfig />,
    // 门 = pages/modelConfig.tsx:673 `!(isSysAdmin && can(perms, "model:cfg:read"))` → locked。
    read: ({ perms, isSysAdmin }) => isSysAdmin && can(perms, "model:cfg:read"), group: GROUP_CAPABILITY,
  },
  {
    key: "integrations", title: "服务集成", desc: "第三方服务与凭据", icon: Plug, node: <IntegrationsPage />,
    // 门 = pages/integrations.tsx:11，**裸 can**：这枚位不带 system: 前缀，MEMBER 后端真读得到
    // （后端只拒 system:* 那一族，iam/project_services.py:37）。这里跟着照抄裸 can。
    read: ({ perms }) => can(perms, "integration:integration:read"), group: GROUP_CAPABILITY,
  },
  {
    key: "resource-pools", title: "资源池", desc: "执行资源与并发配额", icon: Server, node: <ResourcePoolsPage />,
    // 门 = pages/resourcePools.tsx:11（同上一条：裸 can，普通成员可读）。
    read: ({ perms }) => can(perms, "resource:pool:read"), group: GROUP_CAPABILITY,
  },
  {
    key: "plugins", title: "插件管理", desc: "插件登记与启停", icon: Boxes, node: <PluginsPage />,
    // 门 = pages/plugins.tsx:11（裸 can）。
    read: ({ perms }) => can(perms, "plugin:plugin:read"), group: GROUP_CAPABILITY,
  },
  {
    key: "mcp", title: "MCP 服务", desc: "Model Context Protocol 服务", icon: SlidersHorizontal, node: <McpPanel />,
    // 门 = pages/settings.tsx:146（McpPanel 与设置页那个面板读同一道 isSysAdmin && can）。
    read: ({ perms, isSysAdmin }) => isSysAdmin && can(perms, "mcp:server:read"), group: GROUP_EXTENSION,
  },
  {
    key: "skills", title: "Skills", desc: "技能包的登记与治理", icon: Sparkles, node: <SkillPanel />,
    // 门 = pages/settings.tsx:147。
    read: ({ perms, isSysAdmin }) => isSysAdmin && can(perms, "skill:manage"), group: GROUP_EXTENSION,
  },
  {
    key: "notify-channels", title: "通知渠道", desc: "邮件 / Webhook 等消息通道", icon: Bell, node: <NotifyChannelsPage />,
    // 门 = pages/notifyChannels.tsx:692 `Boolean(user?.is_system_admin) && can(perms, "notify:channel:read")`。
    read: ({ perms, isSysAdmin }) => isSysAdmin && can(perms, "notify:channel:read"), group: GROUP_BASE,
  },
  {
    // G24（W2 dev-auth）：认证源（LDAP/CAS/OIDC/OAuth2 登录源 + 登录入口开关）。
    key: "auth-sources", title: "认证源", desc: "LDAP / CAS / OIDC / OAuth2 登录源", icon: KeyRound, node: <AuthSourcesPage />,
    // 门 = pages/authSources.tsx 页内同一谓词（system:auth:read，仅系统管理员）。
    read: ({ perms, isSysAdmin }) => isSysAdmin && can(perms, "system:auth:read"), group: GROUP_BASE,
  },
  {
    key: "system-parameters", title: "系统参数", desc: "站点地址、帮助链接等基础配置", icon: FileClock, node: <SystemParametersPage />,
    // 门 = pages/systemParameters.tsx:38 `can(perms, "system:info:read")` —— **同族四页里唯一
    // 少写 isSysAdmin 的一道**（审计日志 :13 / 系统仪表盘 :17 都带）。普通成员读不到它不是因为
    // 这道门严，而是因为后端下发的 perms 里带 `-system:*`（iam/project_services.py:57 恒补），
    // 拒绝位在 matchPerm 里优先（auth/perms.ts:12）。这里**照抄它自己的谓词**而不顺手补严：
    // 补了就和那页不一致（页面放行、入口拦人 = 反向不一致）。这条分歧已记进 D-5 报告，
    // 修它属于另一条车道（要同时动 systemParameters.tsx 与钉它的测试）。
    read: ({ perms }) => can(perms, "system:info:read"), group: GROUP_BASE,
  },
  {
    key: "license", title: "授权管理", desc: "授权状态、校验、保存与恢复社区版", icon: ShieldCheck,
    node: <LicensePage />,
    // 门 = pages/license.tsx 同一谓词（isSysAdmin && can(perms, "system:license:read")）。
    read: ({ perms, isSysAdmin }) => isSysAdmin && can(perms, "system:license:read"), group: GROUP_BASE,
  },
  {
    key: "project-quota", title: "项目配额", desc: "工作空间项目默认配额与各项目配额", icon: Boxes,
    node: <ProjectQuotaPage />,
    // 门 = settings/ProjectQuotaTab.tsx 同一谓词（isSysAdmin && system:workspace:quota:manage）。
    read: ({ perms, isSysAdmin }) => isSysAdmin && can(perms, "system:workspace:quota:manage"), group: GROUP_BASE,
  },
  {
    key: "audit-logs", title: "审计日志", desc: "平台级操作留痕", icon: ScrollText, node: <AuditLogsPage />,
    // 门 = pages/auditLogs.tsx:13。
    read: ({ perms, isSysAdmin }) => isSysAdmin && can(perms, "system:audit:read"), group: GROUP_REVIEW,
  },
  {
    key: "system-dashboard", title: "系统仪表盘", desc: "用户 / 项目 / 今日执行的平台级计数", icon: Activity, node: <SystemDashboardPage />,
    // 门 = pages/systemDashboard.tsx:17。
    read: ({ perms, isSysAdmin }) => isSysAdmin && can(perms, "system:info:read"), group: GROUP_REVIEW,
  },
  {
    key: "version-view", title: "版本视图", desc: "按版本横切查看资产", icon: GitBranch, node: <VersionViewPage />,
    // 门 = pages/versionView.tsx:228（裸 can）。11 项里**唯一不是平台级**的一项：
    // project:version:read 是项目作用域的位，所以普通成员也画它 —— 这正是不能按
    // is_system_admin 整页过滤的原因（那会把这枚真能读的入口也藏掉）。
    read: ({ perms }) => can(perms, "project:version:read"), group: GROUP_REVIEW,
  },
];
