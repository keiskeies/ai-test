// T16 探针挂载点：独立入口（无 auth、无导航、不在产品路由内）。
// 用途：e2e 验证 CodeEditor 离线可用 + Playwright 可定位（e2e/editor.spec.mjs）。
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import ProbePage from "./probe/ProbePage";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ProbePage />
  </StrictMode>,
);
