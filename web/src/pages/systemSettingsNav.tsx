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
import { Link } from "react-router-dom";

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

/** 导航卡的格子：320px 是「两列并在 1440 宽下不换行、窄屏自动落成单列」的断点（auto-fit）。 */
const GROUP_MIN_WIDTH = 320;
/** 链接 chip 的行内边距：4px 上下对齐 26px 行高（14px 字号 + 8 行距），10px 左右给足点击面。 */
const LINK_PADDING = "4px 10px";

export default function SystemSettingsNav({ current }: { current?: string }) {
  return (
    <nav data-testid="system-settings-nav" aria-label="系统设置导航"
      className="tp-card"
      style={{ padding: "var(--tp-gap-md)", marginTop: "var(--tp-gap-sm)" }}>
      <div style={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", gap: "var(--tp-gap-sm)",
        marginBottom: "var(--tp-gap-sm)" }}>
        <span className="tp-text-sm" style={{ fontWeight: 600, color: "var(--tp-text-1)" }}>系统设置导航</span>
        <span className="tp-text-xs" style={{ color: "var(--tp-text-3)" }}>
          按「系统 / 工作空间」两组列出系统设置入口，与 MeterSphere 的设置菜单对齐。
        </span>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: `repeat(auto-fit, minmax(${GROUP_MIN_WIDTH}px, 1fr))`,
        gap: "var(--tp-gap-md)" }}>
        {SYSTEM_SETTINGS_GROUPS.map((group) => (
          <section key={group.key} aria-label={group.title}>
            <div className="tp-side-tab-group" style={{ color: "var(--tp-text-3)" }}>{group.title}</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--tp-gap-xs)" }}>
              {group.items.map((item) => {
                const on = current === item.key;
                return (
                  <Link key={item.key} to={item.to} data-testid={"system-settings-nav-" + item.key}
                    aria-current={on ? "page" : undefined} title={item.hint}
                    className="tp-text-sm"
                    style={{
                      display: "inline-flex", alignItems: "center", padding: LINK_PADDING,
                      borderRadius: "var(--tp-radius-md)", textDecoration: "none",
                      color: on ? "var(--tp-primary-600)" : "var(--tp-text-2)",
                      background: on ? "var(--tp-bg-selected)" : "var(--tp-bg-hover)",
                      fontWeight: on ? 600 : 400,
                    }}>
                    {item.label}
                  </Link>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </nav>
  );
}
