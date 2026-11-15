import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { ConfigProvider, App as AntApp, Spin } from "antd";
import zhCN from "antd/locale/zh_CN";
import { Navigate, Route, RouterProvider, Routes, createHashRouter } from "react-router-dom";
import "antd/dist/reset.css";
import "./styles.css";
import { antdTheme } from "./theme";
import { getToken } from "./api/client";
import { useAuth } from "./auth/store";
import LoginPage from "./pages/login";
import Workbench from "./pages/workbench";
import Bench from "./pages/bench";
import ApiPage from "./pages/api";
import DatasetsPage from "./pages/datasets";
import RunsPage from "./pages/runs";
import ScenesPage from "./pages/scenes";
import ReportsPage from "./pages/reports";
import SettingsPage from "./pages/settings";
import UiElementsPage from "./pages/uiElements";
import UiCasesPage from "./pages/uiCases";
import Shell from "./layout/shell";

// 画布页路由级懒加载：它静态引着 monaco/xyflow/elk（monaco chunk 4.5MB），
// 直挂进 Routes 会让每个页面的首屏都背着它（vite.config 的 manualChunks 注释
// 写明 monaco「不随首屏 index 出货」）。报告详情同族（只读画布 + CodeEditor）。
// UI 用例详情同族：T17 起它静态引 Monaco（命令编辑器），骨架期也必须 lazy，
// 免得 T17 接线那天才发现首屏悄悄胖了 4.5MB。
const SceneEditorPage = lazy(() => import("./scene/SceneEditor"));
const ReportDetailPage = lazy(() => import("./pages/reportDetail"));
const UiCaseDetailPage = lazy(() => import("./pages/uiCaseDetail"));

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, ready, bootstrap } = useAuth();
  useEffect(() => { void bootstrap(); }, [bootstrap]);
  if (!ready) return <Spin style={{ display: "block", margin: "20vh auto" }} />;
  if (!user && getToken()) return <Spin style={{ display: "block", margin: "20vh auto" }} />;
  if (!user) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

// 路由表：createHashRouter（data router）——useBlocker 只在 data router 可用，
// 场景编辑器的「未保存离开拦截」依赖它；URL 形态（#/xxx）与 HashRouter 完全一致。
const router = createHashRouter([
  { path: "/login", element: <LoginPage /> },
  {
    path: "/",
    element: <RequireAuth><Shell /></RequireAuth>,
    children: [
      { index: true, element: <Workbench /> },
      { path: "bench", element: <Bench /> },
      { path: "api", element: <ApiPage /> },
      { path: "datasets", element: <DatasetsPage /> },
      { path: "runs", element: <RunsPage /> },
      { path: "scene", element: <ScenesPage /> },
      { path: "scene/:id", element: (
        <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}>
          <SceneEditorPage />
        </Suspense>
      ) },
      { path: "reports", element: <ReportsPage /> },
      { path: "reports/:id", element: (
        <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}>
          <ReportDetailPage />
        </Suspense>
      ) },
      { path: "settings", element: <SettingsPage /> },
      { path: "ui/elements", element: <UiElementsPage /> },
      { path: "ui/cases", element: <UiCasesPage /> },
      { path: "ui/cases/:id", element: (
        <Suspense fallback={<Spin style={{ display: "block", margin: "20vh auto" }} />}>
          <UiCaseDetailPage />
        </Suspense>
      ) },
    ],
  },
  { path: "*", element: <Navigate to="/" replace /> },
]);

export default function App() {
  return (
    <ConfigProvider theme={antdTheme} locale={zhCN}>
      <AntApp>
        <RouterProvider router={router} />
      </AntApp>
    </ConfigProvider>
  );
}
