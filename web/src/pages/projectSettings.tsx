// D718 项目设置顶部四视图：项目信息 / 项目成员 / 项目环境 / 文件管理 +「更多选项」折叠。
// 参考 MeterSphere 项目设置顶部的四枚页签。这里是**页内状态切换**，不是四条新路由：
// 内容全部复用既有实现（成员 = settings.tsx 的八分区左侧页签；环境 = EnvironmentsWorkbench；
// 文件 = FilesList），所以不碰 app.tsx / navMenu.tsx，旧路由与旧入口照旧可用。
//
// 为什么不用 role="tab"：settings.test.tsx 用 getAllByRole("tab") 精确钉着左侧页签的
// 8 枚标签（项目成员/角色/执行配置/模板与字段/缺陷状态/消息设置/用户组与权限/操作日志）。
// 顶部视图条再挂 role=tab 会当场把那条已有断言打红，也会让读屏把「换视图」听成「换分区」。
// 视图条就是导航：<nav> + button + aria-current="page"（同 ui/WorkbenchTabs.tsx 的口径）。
import { useState, type ReactNode } from "react";
import { DownOutlined, UpOutlined } from "@ant-design/icons";
import { useAuth } from "../auth/store";
import { NO_DATA } from "../shared/numfmt";
import { EnvironmentsWorkbench } from "./environments";
import { FilesList } from "./files";

export type ProjectSettingsTab = "info" | "members" | "envs" | "files";

const TABS: ReadonlyArray<{ key: ProjectSettingsTab; label: string }> = [
  { key: "info", label: "项目信息" },
  { key: "members", label: "项目成员" },
  { key: "envs", label: "项目环境" },
  { key: "files", label: "文件管理" },
];

// MeterSphere 项目设置顶部的「更多选项」六项（docs/ms-3.2.9-live-evidence/AUDIT-DOM.md:41）。
// 逐项标明本仓的落地情况：能落到已有页面的给一句真话；没有对应页面的直接写「暂无」，不画死链。
const MORE_ITEMS: ReadonlyArray<{ name: string; state: string }> = [
  { name: "模版管理", state: "尚未并入本页；模板与字段在「项目成员」视图的左侧分区「模板与字段」里。" },
  { name: "消息设置", state: "在「项目成员」视图的左侧分区「消息设置」里。" },
  { name: "操作日志", state: "在「项目成员」视图的左侧分区「操作日志」里。" },
  { name: "版本管理", state: "本仓已有独立页，继续从原入口进入。" },
  { name: "应用管理", state: "本仓暂无对应页面。" },
  { name: "自定义代码片段", state: "本仓暂无对应页面。" },
];

// 与 projects.tsx / projectHome.tsx 同一张展示兜底表（权限判定仍走 my_perms，不从这张表推）。
const ROLE_NAMES: Record<string, string> = {
  SYSTEM_ADMIN: "系统管理员", PROJECT_ADMIN: "项目管理员", MEMBER: "测试工程师", READONLY: "只读",
};
const STATUS_NAMES: Record<string, string> = { normal: "正常", archived: "已归档" };

const DT_STYLE = { color: "var(--tp-text-3)", whiteSpace: "nowrap" as const };
const DD_STYLE = { margin: 0, wordBreak: "break-word" as const };

/** 项目信息视图：只读展示登录态里的项目快照（不额外发请求，项目已由 ProjectGate 保证存在）。 */
function ProjectInfoPanel() {
  const { project } = useAuth();
  if (!project) return null;
  const role = project.my_role ? (ROLE_NAMES[project.my_role] ?? project.my_role) : NO_DATA;
  const status = STATUS_NAMES[project.status] ?? project.status;
  return (
    <div data-testid="project-settings-info" className="tp-card tp-fill-body tp-pagecard"
      style={{ padding: "var(--tp-gap-md)", overflow: "auto" }}>
      <div style={{ fontWeight: 600, fontSize: 16, marginBottom: "var(--tp-gap-sm)" }}>项目信息</div>
      <dl style={{ display: "grid", gridTemplateColumns: "100px 1fr", rowGap: 10, columnGap: 16, margin: 0 }}>
        <dt style={DT_STYLE}>项目名称</dt><dd style={DD_STYLE}>{project.name}</dd>
        <dt style={DT_STYLE}>项目描述</dt><dd style={DD_STYLE}>{project.description || NO_DATA}</dd>
        <dt style={DT_STYLE}>项目状态</dt><dd style={DD_STYLE}>{status}</dd>
        <dt style={DT_STYLE}>角色</dt><dd style={DD_STYLE}>{role}</dd>
      </dl>
      <div className="tp-text-sm" style={{ color: "var(--tp-text-3)", marginTop: "var(--tp-gap-md)" }}>
        这里只读展示登录态里的项目快照；修改项目资料请到项目列表。
      </div>
    </div>
  );
}

/**
 * 项目设置顶部四视图容器。
 *
 * members 由 settings.tsx 传入（它自己的 SettingsWorkbench），避免两边互相 import 成环。
 * 默认初始视图是「项目成员」——对齐 MeterSphere 的默认页签，也让既有 /settings 入口落点不变。
 * 返回值是 Fragment：不额外包一层 div，成员视图自己的 `settings-body.tp-fill` 才能继续作为
 * `.tp-fill-stack` 的直接子项吃到 flex:1（pageLayout.contract.test.ts 钉着这条）。
 */
export function ProjectSettingsShell({ initialTab = "members", members }: {
  initialTab?: ProjectSettingsTab;
  members?: ReactNode;
}) {
  const [active, setActive] = useState<ProjectSettingsTab>(initialTab);
  const [moreOpen, setMoreOpen] = useState(false);
  return (
    <>
      <nav aria-label="项目设置视图" data-testid="project-settings-tabs"
        style={{ display: "flex", alignItems: "center", gap: 24,
          borderBottom: "1px solid var(--tp-split)", marginBottom: "var(--tp-gap-sm)" }}>
        {TABS.map((t) => {
          const on = t.key === active;
          return (
            <button key={t.key} type="button" onClick={() => setActive(t.key)}
              data-testid={"project-settings-tab-" + t.key}
              aria-current={on ? "page" : undefined}
              className="tp-text-base"
              style={{ display: "inline-block", padding: "6px 2px", background: "none",
                border: "none", cursor: "pointer",
                color: on ? "var(--tp-primary-600)" : "var(--tp-text-2)",
                fontWeight: on ? 600 : 400,
                borderBottom: on ? "2px solid var(--tp-primary-600)" : "2px solid transparent",
                marginBottom: -1 }}>
              {t.label}
            </button>
          );
        })}
        <button type="button" data-testid="project-settings-more" aria-expanded={moreOpen}
          aria-controls="project-settings-more-panel" onClick={() => setMoreOpen((v) => !v)}
          style={{ marginLeft: "auto", background: "none", border: "none", cursor: "pointer",
            color: "var(--tp-text-2)", padding: "6px 2px" }}>
          更多选项 {moreOpen ? <UpOutlined /> : <DownOutlined />}
        </button>
      </nav>
      {moreOpen && (
        <div id="project-settings-more-panel" data-testid="project-settings-more-panel"
          style={{ border: "1px solid var(--tp-split)", padding: "var(--tp-gap-sm) var(--tp-gap-md)",
            marginBottom: "var(--tp-gap-sm)" }}>
          <div className="tp-text-sm" style={{ color: "var(--tp-text-3)", marginBottom: 6 }}>
            对齐 MeterSphere「更多选项」的六项；本仓还没有对应页面的，逐条如实写明，不画链接。
          </div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {MORE_ITEMS.map((m) => (
              <li key={m.name} className="tp-text-sm" style={{ marginBottom: 4 }}>
                <span style={{ fontWeight: 600 }}>{m.name}</span>
                <span style={{ color: "var(--tp-text-3)" }}>：{m.state}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {active === "info" && <ProjectInfoPanel />}
      {active === "members" && members}
      {active === "envs" && (
        <div className="tp-fill" style={{ minHeight: 0 }}>
          <EnvironmentsWorkbench />
        </div>
      )}
      {active === "files" && <FilesList />}
    </>
  );
}
