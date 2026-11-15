// 系统设置（§11.4.27 子集）：成员 / 用户 / 审计。
// Tab 本身也按权限渲染：非系统管理员看不到「用户」「审计」——不是藏起来当惊喜，
// 而是那两个口对他们是永久 403，留个 Tab 只会让人反复撞墙。门禁永远在后端。
import { useCallback, useState } from "react";
import { Tabs, Typography } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import MembersTab from "../settings/MembersTab";
import UsersTab from "../settings/UsersTab";
import AuditTab from "../settings/AuditTab";

function SettingsWorkbench() {
  const { project, user, refreshProject } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const isSysAdmin = Boolean(user?.is_system_admin);
  const canManageMembers = can(perms, "project:member:manage");
  const canReadUsers = isSysAdmin && can(perms, "system:user:read");
  const canCreateUsers = isSysAdmin && can(perms, "system:user:create");
  const canUpdateUsers = isSysAdmin && can(perms, "system:user:update");
  const canDisableUsers = isSysAdmin && can(perms, "system:user:disable");
  const canReadAudit = isSysAdmin && can(perms, "system:audit:read");
  const [reload, setReload] = useState(0);

  // 改角色后必须重新拉项目：否则本页仍按旧 my_perms 渲染按钮，点了才被后端 403。
  const bump = useCallback(() => {
    setReload((n) => n + 1);
    void refreshProject();
  }, [refreshProject]);

  const items = [
    { key: "members", label: "项目成员", children: (
      <MembersTab key={"m" + reload} projectId={pid} canManage={canManageMembers}
        selfId={user?.id ?? ""} onChanged={bump} />
    ) },
    ...(canReadUsers ? [{ key: "users", label: "平台用户", children: (
      <UsersTab canCreate={canCreateUsers} canUpdate={canUpdateUsers}
        canDisable={canDisableUsers} />
    ) }] : []),
    ...(canReadAudit ? [{ key: "audit", label: "审计日志", children: <AuditTab projectId={pid} /> }] : []),
  ];

  return (
    <div data-testid="settings-body">
      <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
        当前项目「{project!.name}」·我的角色 {project!.my_role}
        {isSysAdmin ? "（平台管理员）" : ""}
      </Typography.Paragraph>
      <Tabs defaultActiveKey="members" items={items} data-testid="settings-tabs" destroyInactiveTabPane />
    </div>
  );
}

export default function SettingsPage() {
  return (
    <div data-testid="page-settings">
      <PageHead title="系统设置" />
      <ProjectGate>
        <SettingsWorkbench />
      </ProjectGate>
    </div>
  );
}
