// 平台用户独立页（原「项目与成员」里的平台用户 Tab）。
// 平台级入口：仅系统管理员可读；非管理员给诚实空态，不画一颗点了就 403 的按钮。
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import UsersTab from "../settings/UsersTab";
import StateView from "../ui/StateView";

function UsersWorkbench() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  const isSysAdmin = Boolean(user?.is_system_admin);
  const canRead = isSysAdmin && can(perms, "system:user:read");
  if (!canRead) {
    return (
      <div className="tp-fill" style={{ padding: "var(--tp-gap-lg)" }}>
        {/* D427：同 auditLogs——权限门该画 locked（锁），不是默认 empty（信封）。文案逐字未动。 */}
        <StateView kind="locked" title="没有用户管理权限" desc="平台用户管理只对系统管理员开放；需要开通请联系平台管理员。" />
      </div>
    );
  }
  return (
    <div className="tp-card" style={{ padding: "var(--tp-gap-md)" }} data-testid="platform-users-page">
      <UsersTab projectId={project!.id}
        canCreate={can(perms, "system:user:create")}
        canUpdate={can(perms, "system:user:update")}
        canDisable={can(perms, "system:user:disable")}
        canDelete={can(perms, "system:user:delete")}
        selfId={user?.id ?? ""} />
    </div>
  );
}

export default function PlatformUsersPage() {
  return (
    <div data-testid="page-platform-users" className="tp-fill-stack">
      <PageHead title="用户管理"
        desc="平台账号的创建、编辑、启停、删除与批量导入；重置密码由管理员设新值，明文不留在平台上。" />
      <ProjectGate><UsersWorkbench /></ProjectGate>
    </div>
  );
}
