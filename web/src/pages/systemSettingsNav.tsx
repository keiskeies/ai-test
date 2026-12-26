// 系统设置分组导航（D719）：对齐 MeterSphere「系统设置」的左栏两组——
// 「系统」9 项 + 「工作空间」6 项（AUDIT-DOM 系统设置段），落成系统仪表盘页头下方的一张导航卡。
//
// 为什么不是左侧栏：侧栏在 layout/navMenu.tsx，那不在本任务的 write scope 里（见 NEEDS SHARED），
// 所以这里只做一个纯静态、无请求的页内导航。15 项全部是已有路由，点击直接 `<Link>` 过去；
// 名单里没有当前页就什么都不高亮（current 允许缺席）。
//
// 两处「同名不同页」没有独立路由，都落到 /workspaces，用 hint 说清入口在页内：
//   · 成员 ⇒ 「工作空间」每一行的成员抽屉；
//   · 配额管理（工作空间）⇒ 工作空间页的「配额」页签（QuotaTab）。
// 不硬造 /workspaces/members 这类走不通的地址（navTargets 契约门会把它们打红）。
//
// 不用 role="tab"：页内已经有 antd Tabs（systemParameters），再挂一组 tab 会让 getAllByRole("tab")
// 撞车（与 ui/WorkbenchTabs.tsx 同口径：用 <nav> + aria-current 表达「当前在哪一项」）。
import { useState } from "react";
import { Link } from "react-router-dom";
import { DownOutlined, IdCardOutlined, ListAltOutlined } from "../ui/icons";

export type SystemSettingsNavItem = {
  key: string;
  label: string;
  to: string;
  /** 悬停提示：同名但落点是页内区域的项在这里说明入口在哪。 */
  hint?: string;
};

export type SystemSettingsNavGroup = {
  key: string;
  title: string;
  items: SystemSettingsNavItem[];
};

/** 两组共 15 项，文案与顺序照抄 MS 系统设置左栏（不另造简称，免得对不上验收单）。 */
export const SYSTEM_SETTINGS_GROUPS: SystemSettingsNavGroup[] = [
  {
    key: "system",
    title: "系统",
    items: [
      { key: "users", label: "用户", to: "/system/users" },
      { key: "workspaces", label: "工作空间", to: "/workspaces" },
      { key: "user-groups", label: "用户组与权限", to: "/user-groups" },
      { key: "resource-pools", label: "测试资源池", to: "/resource-pools" },
      { key: "system-parameters", label: "系统参数设置", to: "/settings/system-parameters" },
      { key: "project-quota", label: "配额管理", to: "/project-quota" },
      { key: "license", label: "授权管理", to: "/license" },
      { key: "system-operating-logs", label: "操作日志", to: "/system/operating-logs" },
      { key: "plugins", label: "插件管理", to: "/plugins" },
    ],
  },
  {
    key: "workspace",
    title: "工作空间",
    items: [
      { key: "members", label: "成员", to: "/workspaces",
        hint: "入口在「工作空间」页：每一行的成员抽屉" },
      { key: "service-integration", label: "服务集成", to: "/integrations" },
      { key: "workspace-quota", label: "配额管理", to: "/workspaces",
        hint: "入口在「工作空间」页：页内的「配额」页签" },
      { key: "projects", label: "项目管理", to: "/projects" },
      { key: "environments", label: "环境管理", to: "/environments" },
      { key: "workspace-operating-logs", label: "操作日志", to: "/workspace/operating-logs" },
    ],
  },
];

/**
 * 两种形态（D850）：默认 `rail` 是 208px 左栏里的一列（layout/SettingsShell.tsx 恒用 rail，D931），
 * `strip` 是横铺 chip（D719 原形状，只多了 header）——D931 起外壳不再自动切到它，
 * 只在显式指定 variant="strip" 时渲染。样式在 layout/settingsShell.css：这里不写内联样式。
 */
export type SystemSettingsNavVariant = "rail" | "strip";

// D1112：MS「设置」左栏分组标题带图标 + 可点击折叠（1440 档实测：
// .el-submenu__title 内 fa-address-card 18.67px 蓝 rgb(90,120,240)、fa-list-alt 绿
// rgb(68,179,73)，右侧 el-icon-arrow-down 12px rgb(144,147,153)（展开时旋转 180°）；
// 点标题 li.el-submenu 的 is-opened 摘掉、ul 变 display:none，再点恢复）。
// 这一条只做 rail 的两组标题（图标/箭头/折叠），链接几何仍是 D1111 的值。
const GROUP_ICONS: Record<string, { Icon: typeof IdCardOutlined; tone: string }> = {
  system: { Icon: IdCardOutlined, tone: "tp-settings-nav-group-icon--system" },
  workspace: { Icon: ListAltOutlined, tone: "tp-settings-nav-group-icon--workspace" },
};

export default function SystemSettingsNav({ current, variant = "rail" }: {
  current?: string;
  variant?: SystemSettingsNavVariant;
}) {
  // 默认两组都展开（与 MS 进页时 is-opened 一致）；只在本地记住本次会话里收了哪组。
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  return (
    <nav data-testid="system-settings-nav" aria-label="系统设置导航"
      className={"tp-card tp-settings-nav tp-settings-nav--" + variant}>
      {variant === "strip" ? (
        <div className="tp-settings-nav-head">
          <span className="tp-text-sm" style={{ fontWeight: 600, color: "var(--tp-text-1)" }}>系统设置导航</span>
          <span className="tp-text-xs" style={{ color: "var(--tp-text-3)" }}>
            按「系统 / 工作空间」两组列出系统设置入口，与 MeterSphere 的设置菜单对齐。
          </span>
        </div>
      ) : null}
      <div className="tp-settings-nav-groups">
        {SYSTEM_SETTINGS_GROUPS.map((group) => {
          const g = GROUP_ICONS[group.key];
          const Icon = g?.Icon;
          const isClosed = variant === "rail" && closed[group.key] === true;
          return (
            <section key={group.key} aria-label={group.title}>
              {variant === "rail" ? (
                <button type="button" className="tp-side-tab-group tp-settings-nav-group-toggle"
                  data-testid={"settings-nav-group-toggle-" + group.key}
                  aria-expanded={!isClosed}
                  onClick={() => setClosed((c) => ({ ...c, [group.key]: !c[group.key] }))}>
                  {Icon ? <Icon aria-hidden="true" className={"tp-settings-nav-group-icon " + (g?.tone ?? "")} /> : null}
                  <span>{group.title}</span>
                  <DownOutlined aria-hidden="true" className="tp-settings-nav-group-arrow" />
                </button>
              ) : (
                <div className="tp-side-tab-group">{group.title}</div>
              )}
              {isClosed ? null : (
                <div className="tp-settings-nav-links">
                  {group.items.map((item) => {
                    const on = current === item.key;
                    return (
                      <Link key={item.key} to={item.to} data-testid={"system-settings-nav-" + item.key}
                        aria-current={on ? "page" : undefined} title={item.hint}
                        className="tp-settings-nav-link">
                        {item.label}
                      </Link>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </nav>
  );
}
