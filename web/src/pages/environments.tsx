// 项目环境管理独立页：复用环境管理器的完整配置面，不另造一套简化表单。
import { useCallback, useEffect, useState } from "react";
import { Alert } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import ProjectScopePicker from "../components/ProjectScopePicker";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { get } from "../api/client";
import { EnvManager } from "../api/EnvPanel";
import type { EnvRow, Page } from "../api/api";
import { SkeletonTable } from "../ui/Skeleton";

export function EnvironmentsWorkbench() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canManage = can(perms, "env:config:update") && can(perms, "env:config:delete");
  const canCreate = can(perms, "env:config:create");
  const canRead = can(perms, "env:config:read");
  const [envs, setEnvs] = useState<EnvRow[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (): Promise<EnvRow[]> => {
    setFailed(false);
    try {
      const page = await get<Page<EnvRow>>("/envs?project_id=" + encodeURIComponent(pid) + "&size=200", { silent: true });
      const items = [...page.items].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
      setEnvs(items);
      setSelected((cur) => cur && items.some((e) => e.id === cur) ? cur : items[0]?.id ?? null);
      return items;
    } catch {
      setEnvs([]); setFailed(true); return [];
    } finally { setLoading(false); }
  }, [pid]);

  useEffect(() => { if (canRead) void load(); }, [canRead, load]);

  if (!canRead) return <Alert type="warning" showIcon message="没有环境读取权限（env:config:read）" />;
  if (loading) return <SkeletonTable rows={6} />;

  return (
    // 2026-12-04（页框定高）：这张卡是整页唯一的模块，卡必须吃满页框，
    // 内容多了在卡内滚——此前卡是内容高（897 > 页框 796），于是整页比自己高 101px，
    // 换页时高度跟着变。tp-pagecard 负责吃高，tp-fill-body 接上页签的满高链。
    <div className="tp-card tp-fill-body tp-pagecard" style={{ padding: "var(--tp-gap-md)" }} data-testid="environments-page">
      {failed && <Alert type="error" showIcon message="环境列表没取到，请刷新重试；下方空表不代表项目没有环境。" style={{ marginBottom: 12 }} />}
      <EnvManager open embedded onClose={() => undefined} projectId={pid} envs={envs} failed={failed}
        onReload={load} canManage={canManage} canCreate={canCreate} selected={selected} onSelect={setSelected} />
    </div>
  );
}

export default function EnvironmentsPage() {
  return (
    <div data-testid="page-environments" className="tp-fill-stack">
      <PageHead title="环境管理" desc="集中管理项目运行环境与全局配置；环境可复制、导入、导出，并参与真实执行。" />
      {/* 项目选择框（业主 2026-12-10）：环境是按项目存的，先在这里选清楚在看哪个项目，
          再进环境列表——不依赖先去顶栏切一次。放在内容顶上而不是页级动作槽：
          那里是右对齐的独立一行，选择框会孤零零挂在右边、离它管的数据很远。 */}
      <div className="tp-scope-bar"><ProjectScopePicker /></div>
      <ProjectGate><EnvironmentsWorkbench /></ProjectGate>
    </div>
  );
}
