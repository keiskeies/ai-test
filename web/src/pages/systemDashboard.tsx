// 系统仪表盘独立页（G3 / 计划 6.5）：平台级只读计数从「平台管理」索引页的第二层挪到
// 自己的路由——它和审计日志、用户管理是同一类东西（平台治理面的读数），不该藏在索引卡片后面。
//
// 门与 SystemDashboardTab 内部同一枚位（system:info:read）：组件缺位时 return null，
// 整页若照抄就是一片空白——所以页面先把「没有这枚位」画成 locked 说明（D427 口径：
// 权限门是锁，不是信封），把 null 留给"有位但这一屏没内容"那种真情况。
// 数字一律由 GET /system/dashboard 给，页面一个数都不重算（见组件头注的同源红线）。
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import SystemDashboardTab from "../settings/SystemDashboardTab";
import StateView from "../ui/StateView";
import SystemSettingsNav from "./systemSettingsNav";

function DashboardBody() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  const canRead = Boolean(user?.is_system_admin) && can(perms, "system:info:read");
  if (!canRead) {
    return (
      <div className="tp-fill" style={{ padding: "var(--tp-gap-lg)" }}>
        <StateView kind="locked" title="没有系统仪表盘权限"
          desc="平台级计数只对系统管理员开放；需要开通请联系平台管理员。" />
      </div>
    );
  }
  return (
    <div className="tp-card tp-fill-body tp-pagecard" data-testid="system-dashboard-page"
      style={{ padding: "var(--tp-gap-md)" }}>
      <SystemDashboardTab perms={perms} />
    </div>
  );
}

export default function SystemDashboardPage() {
  return (
    <div data-testid="page-system-dashboard" className="tp-fill-stack">
      <PageHead title="系统仪表盘"
        desc="系统数据：系统用户 / 组织 / 工作空间 / 项目与今日执行、通知、渠道的平台级只读计数；每个数字只有一个出处（GET /system/dashboard），这次没查到的那一格写「未加载」而不是 0。" />
      {/* D719：系统设置分组导航（纯静态、无请求），入口卡片常驻在计数卡上方。 */}
      <SystemSettingsNav current="dashboard" />
      <ProjectGate><DashboardBody /></ProjectGate>
    </div>
  );
}
