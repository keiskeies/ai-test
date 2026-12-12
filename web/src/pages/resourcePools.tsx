// 资源池独立页：复用登记面本体（PlatformOpsTab 的 PoolsSection）。
import { Alert } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { PoolsSection } from "../settings/PlatformOpsTab";

function PoolsWorkbench() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  if (!can(perms, "resource:pool:read")) {
    return <Alert type="warning" showIcon message="没有资源池读取权限（resource:pool:read）" />;
  }
  return (
    <div className="tp-card" style={{ padding: "var(--tp-gap-md)" }} data-testid="resource-pools-page">
      <PoolsSection projectId={project!.id} perms={perms} />
    </div>
  );
}

export default function ResourcePoolsPage() {
  return (
    <div data-testid="page-resource-pools" className="tp-fill-stack">
      <PageHead title="资源池"
        desc="登记接口 / UI / ADB 执行资源池与容量；容量目前只是登记值，执行时不按它排队，所以填大它不会让任务跑得更快。" />
      <ProjectGate><PoolsWorkbench /></ProjectGate>
    </div>
  );
}
