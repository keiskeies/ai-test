import { useEffect, type ReactNode } from "react";
import { ConfigProvider, App as AntApp, Spin } from "antd";
import zhCN from "antd/locale/zh_CN";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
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
import Shell from "./layout/shell";

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, ready, bootstrap } = useAuth();
  useEffect(() => { void bootstrap(); }, [bootstrap]);
  if (!ready) return <Spin style={{ display: "block", margin: "20vh auto" }} />;
  if (!user && getToken()) return <Spin style={{ display: "block", margin: "20vh auto" }} />;
  if (!user) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <ConfigProvider theme={antdTheme} locale={zhCN}>
      <AntApp>
        <HashRouter>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/" element={<RequireAuth><Shell /></RequireAuth>}>
              <Route index element={<Workbench />} />
              <Route path="bench" element={<Bench />} />
              <Route path="api" element={<ApiPage />} />
              <Route path="datasets" element={<DatasetsPage />} />
              <Route path="runs" element={<RunsPage />} />
              <Route path="scene" element={<ScenesPage />} />
              <Route path="reports" element={<ReportsPage />} />
              <Route path="settings" element={<SettingsPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </HashRouter>
      </AntApp>
    </ConfigProvider>
  );
}
