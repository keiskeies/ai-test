// 授权管理独立页（0130）：/license。平台级页，不依赖当前项目。
// 门 = 系统管理员 + system:license:read（后端 system_license_detail 的静态位 + 身份门）；
// 无权限给 locked 说明、不发请求（隐藏不是禁用，口径同 auditLogs / systemDashboard）。
import { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import LicenseTab from "../settings/LicenseTab";
import StateView from "../ui/StateView";

export default function LicensePage() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  const isSysAdmin = Boolean(user?.is_system_admin);
  const allowed = isSysAdmin && can(perms, "system:license:read");
  return (
    <div data-testid="page-license" className="tp-fill-stack">
      <PageHead title="授权管理"
        desc="当前授权状态与授权文本更新：校验、保存、恢复社区版；本版本不因许可拦截任何功能。" />
      <div className="tp-fill tp-fill-body">
        {allowed ? (
          // D1782：授权卡自己就是一张 640 宽的居中卡（MS 同形），不再套外层通栏 .tp-card，
          // 否则屏上是「大卡套小卡」两层白框。
          <div data-testid="license-page">
            <LicenseTab perms={perms} />
          </div>
        ) : (
          <StateView kind="locked" testId="license-locked"
            title="没有授权管理权限"
            desc="授权管理只对系统管理员开放；需要开通请联系平台管理员。" />
        )}
      </div>
    </div>
  );
}
