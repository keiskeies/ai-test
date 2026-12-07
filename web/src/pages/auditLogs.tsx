// 审计日志独立页（原「项目与成员」里的审计日志 Tab）。
// 只记 write 以上入口：列表为空不是 bug，是这段时间没人动过东西。
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import AuditTab from "../settings/AuditTab";
import StateView from "../ui/StateView";

function AuditWorkbench() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  const isSysAdmin = Boolean(user?.is_system_admin);
  const canRead = isSysAdmin && can(perms, "system:audit:read");
  if (!canRead) {
    return (
      <div className="tp-fill" style={{ padding: "var(--tp-gap-lg)" }}>
        {/* D427：权限门整页空态就是 StateView 头注里的 locked 语义（锁形图标、不暗示重试），
            此前漏标 kind 落成 empty 图标——诚实分类，不是新口径。文案逐字未动。 */}
        <StateView kind="locked" title="没有审计日志权限" desc="审计日志只对系统管理员开放；需要开通请联系平台管理员。" />
      </div>
    );
  }
  return (
    // 2026-12-04（页框定高）：同环境管理——整页一张卡，卡吃满页框、表在卡内滚。
    // 此前卡是内容高（1412），整页比页框高 616px，是全站最「高」的一页。
    <div className="tp-card tp-fill-body tp-pagecard" style={{ padding: "var(--tp-gap-md)" }} data-testid="audit-logs-page">
      <AuditTab projectId={project!.id}
        canSaveView={can(perms, "search:view:create")}
        canDeleteView={can(perms, "search:view:delete")} />
    </div>
  );
}

export default function AuditLogsPage() {
  return (
    <div data-testid="page-audit-logs" className="tp-fill-stack">
      <PageHead title="审计日志"
        desc="按时间、入口、动作与成败筛选所有写操作记录；GET 不落审计，空列表说明这段时间没有写操作。" />
      <ProjectGate><AuditWorkbench /></ProjectGate>
    </div>
  );
}
