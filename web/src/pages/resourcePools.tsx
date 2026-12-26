// 资源池独立页：复用登记面本体（PlatformOpsTab 的 PoolsSection / SystemPoolsSection）。
// 0138：系统管理员可在页内切换「项目资源池 / 系统资源池」（复用既有隐藏路由，不新增路由）；
// 普通角色的项目级行为逐字不变（无权限不渲染，不是置灰）。
import { useState } from "react";
import { Alert, Segmented } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { PoolsSection, SystemPoolsSection } from "../settings/PlatformOpsTab";

function ProjectPoolsContent({ wrapped = false }: { wrapped?: boolean }) {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  if (!can(perms, "resource:pool:read")) {
    return <Alert type="warning" showIcon message="没有资源池读取权限（resource:pool:read）" />;
  }
  const body = project ? <PoolsSection projectId={project.id} perms={perms} /> : null;
  if (!wrapped) return body;
  return (
    <div className="tp-card" style={{ padding: "var(--tp-gap-md)" }} data-testid="resource-pools-page">
      {body}
    </div>
  );
}

function PoolsWorkbench() {
  const { project, user } = useAuth();
  const isSysAdmin = Boolean(user?.is_system_admin);
  const sysPerms = patternsForProject(null, user?.is_system_admin);
  const canSystem = isSysAdmin && can(sysPerms, "system:resource_pool:read");
  // D1110：对齐 MS「测试资源池」（#/setting/testresourcepool）——设置左栏进入的是平台级
  // 资源池列表（系统默认 LOCAL 池就在这一层），本地默认停在「项目资源池」空表上会让人
  // 以为没有资源池。系统管理员默认进系统级；有项目级的入口仍留 Segmented 第二段。
  // 非系统管理员走上面的 ProjectGate 分支，不渲染这个切换。
  const [scope, setScope] = useState<"project" | "system">(canSystem ? "system" : "project");

  if (!canSystem) {
    return <ProjectGate><ProjectPoolsContent wrapped /></ProjectGate>;
  }

  return (
    <div className="tp-card" style={{ padding: "var(--tp-gap-md)" }} data-testid="resource-pools-page">
      <Segmented
        data-testid="pool-scope-switch" value={scope}
        style={{ marginBottom: 12 }}
        onChange={(v) => setScope(v as "project" | "system")}
        options={[
          { label: "项目资源池", value: "project" },
          { label: "系统资源池", value: "system" },
        ]}
      />
      {scope === "project"
        ? <ProjectGate><ProjectPoolsContent /></ProjectGate>
        : <SystemPoolsSection perms={sysPerms} />}
    </div>
  );
}

export default function ResourcePoolsPage() {
  return (
    <div data-testid="page-resource-pools" className="tp-fill-stack">
      <PageHead title="资源池"
        desc="登记接口 / UI / ADB 执行资源池与容量；容量目前只是登记值，执行时不按它排队，所以填大它不会让任务跑得更快。系统管理员可在页内切到系统级资源池。" />
      <PoolsWorkbench />
    </div>
  );
}
