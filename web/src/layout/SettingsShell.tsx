// D850 系统设置左栏壳：16 个系统设置路由共用一列与 MeterSphere 对齐的分组导航。
// 导航本体仍是 pages/systemSettingsNav.tsx（<nav>、15 个 Link、不发请求）；这里只负责
//  ① 按当前 pane 的冻结 pathname 高亮对应项（TabPanes 已用 UNSAFE_LocationContext 钉住）；
//  ② 两栏（D1270：300px 左栏 + 16 间距，四档一致——MS .el-aside.ms-aside-container
//     在 1440/1280/1152/1024 四档实测都是 300）。D931：支持档最窄 1024 也不折回横铺 chip ——
//     壳与 MeterSphere 设置页一致恒有左栏（1200 档横铺时项目表仍在「我的角色」列换省略号，
//     折 chip 并没有保住表宽）；窄档的表格列预算另按页收，不再靠拆壳。
// why 不在 styles.css：2026-12-25 该文件有其他车道的未提交改动，新增独立 css 只由本壳引入。
import type { ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "../auth/store";
import SystemSettingsNav from "../pages/systemSettingsNav";
import "./settingsShell.css";
import { useResizableSide } from "../ui/useResizableSide";
import "../ui/sideDrag.css";

/** D1670：设置左栏可拖拽的宽度区间。默认 300 = MS #/setting/* 左栏四档实测宽（D1270）。
 *  下限 240：左栏链接 padding 0 45px 0 40px 共占 85px（D1111），240 时文字区 155px 仍能
 *  一行放下最长的「用户管理 / 权限配置」这类 4–5 字标签（14px 字宽合计 ~70px）不折行；
 *  上限 420：1440 展开档 shell 宽 1354，420 + 16 间距后主区仍剩 918px，表格不横溢。 */
const SETTINGS_NAV_MIN = 240;
const SETTINGS_NAV_MAX = 420;

/** pathname → SYSTEM_SETTINGS_GROUPS 的 key。没有独立路由的成员/工作空间配额都落 /workspaces；
 *  仪表盘不在 15 项里（D719 约定：无高亮）。 */
const CURRENT_BY_PATHNAME: Record<string, string> = {
  "/system/users": "users",
  "/workspaces": "workspaces",
  "/user-groups": "user-groups",
  "/resource-pools": "resource-pools",
  "/settings/system-parameters": "system-parameters",
  "/project-quota": "project-quota",
  "/license": "license",
  "/system/operating-logs": "system-operating-logs",
  "/plugins": "plugins",
  "/integrations": "service-integration",
  "/projects": "projects",
  "/environments": "environments",
  "/workspace/operating-logs": "workspace-operating-logs",
};

export default function SettingsShell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const projectId = useAuth((s) => s.project?.id ?? null);
  const nav = useResizableSide({
    storageKey: "settings.shell.navWidth",
    defaultWidth: 300,
    minWidth: SETTINGS_NAV_MIN,
    maxWidth: SETTINGS_NAV_MAX,
    projectId,
    label: "调整设置导航宽度",
  });
  return (
    <div className="tp-settings-shell"
      style={{ gridTemplateColumns: `${nav.width}px minmax(0, 1fr)` }}>
      <SystemSettingsNav current={CURRENT_BY_PATHNAME[pathname]} variant="rail" />
      <div data-testid="settings-nav-drag" className="tp-side-drag"
        style={{ left: `calc(${nav.width}px + var(--tp-gap-md) / 2)` }}
        {...nav.handleProps} />
      <div className="tp-settings-shell-main">{children}</div>
    </div>
  );
}
