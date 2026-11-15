import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// e2e/开发统一走 5173；/api 代理到本机后端（TP_E2E 后端 8001，本地 dev 8000）
const backend = process.env.TP_BACKEND ?? "http://127.0.0.1:8000";

export default defineConfig({
  plugins: [react()],
  build: {
    // §11.7 支持浏览器=Chromium 最新两大版本：产物不再降级转译（也绕开本机 AV 锁 esbuild 临时文件的问题）
    target: "esnext",
    minify: "terser",
    rollupOptions: {
      input: {
        main: "index.html",
        // T16 探针保留为编辑器回归夹具页（e2e/editor.spec.mjs 的靶），不进产品导航
        probe: "probe.html",
      },
      output: {
        // monaco 单独成 chunk：T20/T22 调试抽屉按需加载，不随首屏 index 出货
        manualChunks: (id) => (id.includes("node_modules/monaco-editor") ? "monaco" : undefined),
      },
    },
  },
  server: {
    port: 5173,
    proxy: { "/api": { target: backend, changeOrigin: true } },
  },
  preview: {
    port: 5173,
    proxy: { "/api": { target: backend, changeOrigin: true } },
  },
});
