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
  Activity, Bell, Boxes, Cpu, FileClock, GitBranch, Plug, ScrollText, Server,
  SlidersHorizontal, Sparkles,
} from "lucide-react";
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

export type PlatformEntry = {
  /** 页内标识：只用于 tab 选中态，不是 URL。 */
  key: string;
  title: string;
  desc: string;
  icon: LucideIcon;
  node: ReactNode;
};

/** MCP / Skills 原来是「设置页的独立路由 + 平台索引里的卡片」；这里直接内嵌面板本体。
 *  它们自己的页面（/settings/mcp 等）仍保留，管的是「从外部直接打开这一块」。 */
function McpPanel() {
  return <McpTab canManage />;
}
function SkillPanel() {
  return <SkillTab canManage />;
}

export const PLATFORM_ENTRIES: PlatformEntry[] = [
  { key: "models", title: "模型配置", desc: "全站模型网关、默认位与能力位", icon: Cpu, node: <ModelConfig /> },
  { key: "integrations", title: "服务集成", desc: "第三方服务与凭据", icon: Plug, node: <IntegrationsPage /> },
  { key: "resource-pools", title: "资源池", desc: "执行资源与并发配额", icon: Server, node: <ResourcePoolsPage /> },
  { key: "plugins", title: "插件管理", desc: "插件登记与启停", icon: Boxes, node: <PluginsPage /> },
  { key: "mcp", title: "MCP 服务", desc: "Model Context Protocol 服务", icon: SlidersHorizontal, node: <McpPanel /> },
  { key: "skills", title: "Skills", desc: "技能包的登记与治理", icon: Sparkles, node: <SkillPanel /> },
  { key: "notify-channels", title: "通知渠道", desc: "邮件 / Webhook 等消息通道", icon: Bell, node: <NotifyChannelsPage /> },
  { key: "system-parameters", title: "系统参数", desc: "站点地址、帮助链接等基础配置", icon: FileClock, node: <SystemParametersPage /> },
  { key: "audit-logs", title: "审计日志", desc: "平台级操作留痕", icon: ScrollText, node: <AuditLogsPage /> },
  { key: "system-dashboard", title: "系统仪表盘", desc: "用户 / 项目 / 今日执行的平台级计数", icon: Activity, node: <SystemDashboardPage /> },
  { key: "version-view", title: "版本视图", desc: "按版本横切查看资产", icon: GitBranch, node: <VersionViewPage /> },
];