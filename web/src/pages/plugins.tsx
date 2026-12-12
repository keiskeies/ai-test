// 插件管理独立页：复用登记面本体（PlatformOpsTab 的 PluginsSection）。
import { Alert } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { PluginsSection } from "../settings/PlatformOpsTab";

function PluginsWorkbench() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  if (!can(perms, "plugin:plugin:read")) {
    return <Alert type="warning" showIcon message="没有插件读取权限（plugin:plugin:read）" />;
  }
  return (
    <div className="tp-card" style={{ padding: "var(--tp-gap-md)" }} data-testid="plugins-page">
      <PluginsSection projectId={project!.id} perms={perms} />
    </div>
  );
}

export default function PluginsPage() {
  return (
    <div data-testid="page-plugins" className="tp-fill-stack">
      <PageHead title="插件管理"
        desc="登记协议 / 断言插件及其配置；这里的开关只是登记，执行时仍走内置实现，所以「已启用」不等于「已装载」。" />
      <ProjectGate><PluginsWorkbench /></ProjectGate>
    </div>
  );
}
