// D850 系统设置左栏壳：13 个系统设置路由共用一列与 MeterSphere 对齐的分组导航。
// 导航本体仍是 pages/systemSettingsNav.tsx（<nav>、15 个 Link、不发请求）；这里只负责
//  ① 按当前 pane 的冻结 pathname 高亮对应项（TabPanes 已用 UNSAFE_LocationContext 钉住）；
//  ② ≥1201px 两栏（208px 左栏 + 16 间距），≤1200 收成横铺 chip，避免把既有窄屏表格挤得更窄。
// why 不在 styles.css：2026-12-25 该文件有其他车道的未提交改动，新增独立 css 只由本壳引入。
import type { ReactNode } from "react";
import { useLocation } from "react-router-dom";
import SystemSettingsNav from "../pages/systemSettingsNav";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import "./settingsShell.css";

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
  const narrow = useNarrowLayout();
  return (
    <div className={narrow ? "tp-settings-shell tp-settings-shell--strip" : "tp-settings-shell"}>
      <SystemSettingsNav current={CURRENT_BY_PATHNAME[pathname]} variant={narrow ? "strip" : "rail"} />
      <div className="tp-settings-shell-main">{children}</div>
    </div>
  );
}
