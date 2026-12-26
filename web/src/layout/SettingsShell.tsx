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
import SystemSettingsNav from "../pages/systemSettingsNav";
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
  return (
    <div className="tp-settings-shell">
      <SystemSettingsNav current={CURRENT_BY_PATHNAME[pathname]} variant="rail" />
      <div className="tp-settings-shell-main">{children}</div>
    </div>
  );
}
