// 插件管理独立页：复用登记面本体（PlatformOpsTab 的 PluginsSection / SystemPluginsSection）。
// 0138：系统管理员可在页内切换「项目插件 / 系统插件」（复用既有隐藏路由，不新增路由）；
// 普通角色的项目级行为逐字不变（无权限不渲染，不是置灰）。
import { useState } from "react";
import { Alert, Segmented } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { PluginsSection, SystemPluginsSection } from "../settings/PlatformOpsTab";

function ProjectPluginsContent({ wrapped = false }: { wrapped?: boolean }) {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  if (!can(perms, "plugin:plugin:read")) {
    return <Alert type="warning" showIcon message="没有插件读取权限（plugin:plugin:read）" />;
  }
  const body = project ? <PluginsSection projectId={project.id} perms={perms} /> : null;
  if (!wrapped) return body;
  return (
    <div className="tp-card" style={{ padding: "var(--tp-gap-md)" }} data-testid="plugins-page">
      {body}
    </div>
  );
}

function PluginsWorkbench() {
  const { project, user } = useAuth();
  const isSysAdmin = Boolean(user?.is_system_admin);
  const sysPerms = patternsForProject(null, user?.is_system_admin);
  const canSystem = isSysAdmin && can(sysPerms, "system:plugin:read");
  // D1110：对齐 MS「插件管理」（#/setting/plugin，平台级插件登记）——系统管理员默认进
  // 系统插件视图；项目级插件仍可在 Segmented 第二段切到。非系统管理员走 ProjectGate 分支。
  const [scope, setScope] = useState<"project" | "system">(canSystem ? "system" : "project");

  if (!canSystem) {
    return <ProjectGate><ProjectPluginsContent wrapped /></ProjectGate>;
  }

  return (
    <div className="tp-card" style={{ padding: "var(--tp-gap-md)" }} data-testid="plugins-page">
      <Segmented
        data-testid="plugin-scope-switch" value={scope}
        style={{ marginBottom: 12 }}
        onChange={(v) => setScope(v as "project" | "system")}
        options={[
          { label: "项目插件", value: "project" },
          { label: "系统插件", value: "system" },
        ]}
      />
      {scope === "project"
        ? <ProjectGate><ProjectPluginsContent /></ProjectGate>
        : <SystemPluginsSection perms={sysPerms} />}
    </div>
  );
}

export default function PluginsPage() {
  return (
    <div data-testid="page-plugins" className="tp-fill-stack">
      <PageHead title="插件管理"
        desc="登记协议 / 断言插件及其配置；这里的开关只是登记，执行时仍走内置实现，所以「已启用」不等于「已装载」。系统管理员可在页内切到系统级插件。" />
      <PluginsWorkbench />
    </div>
  );
}
