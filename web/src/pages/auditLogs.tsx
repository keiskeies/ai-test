// 审计 / 操作日志独立页（0130 起三级作用域）：
//   · /system/audit-logs        = 旧语义（系统管理员 + 可选当前项目过滤；GET /audit，保持不变）
//   · /system/operating-logs    = 系统级操作日志（仅系统管理员；GET /audit/system）
//   · /workspace/operating-logs = 工作空间级操作日志（空间成员/管理员可见自己的工作空间；
//                                 GET /audit/workspace，工作空间列表由后端按成员投影）。
// 项目级操作日志入口在「项目设置 → 操作日志」Tab（AuditTab scope="project"，GET /audit/project）。
// 只记 write 以上入口：列表为空不是 bug，是这段时间没人动过东西。
import { useCallback, useEffect, useState } from "react";
import { Button, Select, Space, Typography } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import AuditTab from "../settings/AuditTab";
import StateView from "../ui/StateView";
import { ApiErr } from "../api/client";
import { workspaceApi, type WorkspaceItem } from "../api/workspaces";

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

/** 系统级操作日志（/audit/system，仅系统管理员；可按工作空间/项目/对象/模块/关键字筛）。 */
export function SystemOperatingLogsPage() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  const isSysAdmin = Boolean(user?.is_system_admin);
  const canRead = isSysAdmin && can(perms, "system:audit:read");
  return (
    <div data-testid="page-system-operating-logs" className="tp-fill-stack">
      <PageHead title="系统操作日志"
        desc="系统级操作留痕（仅系统管理员）：按时间、工作空间、项目、对象类型、模块、关键字筛选所有写操作。" />
      <ProjectGate>
        {canRead ? (
          <div className="tp-card tp-fill-body tp-pagecard" style={{ padding: "var(--tp-gap-md)" }}
            data-testid="system-operating-logs-page">
            <AuditTab scope="system" projectId={project!.id}
              canSaveView={can(perms, "search:view:create")}
              canDeleteView={can(perms, "search:view:delete")} />
          </div>
        ) : (
          <div className="tp-fill" style={{ padding: "var(--tp-gap-lg)" }}>
            <StateView kind="locked" testId="system-operating-logs-locked"
              title="没有系统操作日志权限"
              desc="系统级操作日志只对系统管理员开放；需要开通请联系平台管理员。" />
          </div>
        )}
      </ProjectGate>
    </div>
  );
}

/** 工作空间级操作日志（/audit/workspace）：空间成员/管理员可见自己所在的空间。 */
export function WorkspaceOperatingLogsPage() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  const [workspaces, setWorkspaces] = useState<WorkspaceItem[] | null>(null);
  const [wsId, setWsId] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    workspaceApi.list("").then((r) => {
      if (!alive) return;
      setWorkspaces(r.items);
      setWsId((cur) => (cur && r.items.some((w) => w.id === cur) ? cur : (r.items[0]?.id ?? "")));
      setErr(null);
      setDenied(false);
    }).catch((e) => {
      if (!alive) return;
      setWorkspaces([]);
      setErr(e instanceof ApiErr ? e.message : "工作空间列表没取到");
      setDenied(e instanceof ApiErr && e.status === 403);
    });
    return () => { alive = false; };
  }, [tick]);

  return (
    <div data-testid="page-workspace-operating-logs" className="tp-fill-stack">
      <PageHead title="工作空间操作日志"
        desc="工作空间级操作留痕：只列你所在空间的写操作记录，可按项目、对象类型、模块、关键字筛选。" />
      <div className="tp-fill tp-fill-body">
        {err ? (
          <div className="tp-fill" style={{ padding: "var(--tp-gap-lg)" }}>
            {denied ? (
              <StateView kind="locked" testId="workspace-operating-logs-locked"
                title="没有工作空间操作日志权限"
                desc="你不是任何工作空间的成员，或缺少工作空间操作日志读取权限；需要开通请联系空间管理员。" />
            ) : (
              <StateView kind="error" testId="workspace-operating-logs-error"
                title="工作空间列表没取到"
                desc={err + "——取不到列表只说明这一问没成，不说明你没有权限；点重试再问一次。"}
                action={<Button type="primary" data-testid="workspace-operating-logs-retry"
                  onClick={() => setTick((t) => t + 1)}>重试</Button>} />
            )}
          </div>
        ) : workspaces === null ? (
          <Typography.Text type="secondary" style={{ padding: "var(--tp-gap-lg)" }}>读取中…</Typography.Text>
        ) : workspaces.length === 0 ? (
          <div className="tp-fill" style={{ padding: "var(--tp-gap-lg)" }}>
            <StateView kind="empty" testId="workspace-operating-logs-empty"
              title="还没有可查看的工作空间"
              desc="工作空间级日志按你所属的工作空间查看；请先在「工作空间」页加入或被分配空间。" />
          </div>
        ) : (
          <ProjectGate>
            {/* D1031：这层不要在面板外再套 16px 内边距——1201–1219 展开（左栏 208）时
                表格可用宽只剩 707–725，列宽合计 726 溢出；同结构的 system/operating-logs
                只有面板自己一层 padding（可用 739），下面 panel 本来就带 padding，
                去掉外层后可用宽 +32，1201 的 739 也装得下 726，不必改 AuditTab 共用列集。 */}
            <div className="tp-fill tp-fill-body">
              <Space style={{ marginBottom: 12 }} wrap>
                <span>工作空间</span>
                <Select style={{ width: 240 }} data-testid="workspace-operating-logs-ws"
                  value={wsId || undefined} onChange={setWsId}
                  options={workspaces.map((w) => ({ value: w.id, label: w.name }))} />
              </Space>
              {wsId && (
                <div className="tp-card tp-fill-body tp-pagecard" style={{ padding: "var(--tp-gap-md)" }}
                  data-testid="workspace-operating-logs-panel">
                  <AuditTab scope="workspace" workspaceId={wsId} projectId={project!.id}
                    canSaveView={can(perms, "search:view:create")}
                    canDeleteView={can(perms, "search:view:delete")} />
                </div>
              )}
            </div>
          </ProjectGate>
        )}
      </div>
    </div>
  );
}
