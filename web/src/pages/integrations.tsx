// 服务集成独立页：复用登记面本体（PlatformOpsTab 的 IntegrationsSection），不另造表单。
import { Alert } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { IntegrationsSection } from "../settings/PlatformOpsTab";

function IntegrationsWorkbench() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  if (!can(perms, "integration:integration:read")) {
    return <Alert type="warning" showIcon message="没有服务集成读取权限（integration:integration:read）" />;
  }
  return (
    <div className="tp-card" style={{ padding: "var(--tp-gap-md)" }} data-testid="integrations-page">
      <IntegrationsSection projectId={project!.id} perms={perms} />
    </div>
  );
}

export default function IntegrationsPage() {
  return (
    <div data-testid="page-integrations" className="tp-fill-stack">
      <PageHead title="服务集成"
        desc="登记 GitHub / GitLab / Gitee 等外部平台凭据；令牌加密存储；连通性探测仅在点击「测试连接」时手动发起，不主动探测。" />
      <ProjectGate><IntegrationsWorkbench /></ProjectGate>
    </div>
  );
}
