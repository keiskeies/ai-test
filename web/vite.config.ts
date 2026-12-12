import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// e2e/开发统一走 5173；/api 代理到本机后端（TP_BACKEND 8001，本地 dev 8000）
const backend = process.env.TP_BACKEND ?? "http://127.0.0.1:8000";

export default defineConfig({
  plugins: [react()],
  // 依赖预构建缓存不放进 node_modules：本机杀软会锁 .vite/deps_temp* 的写入
  // （README 记过这个环境问题），放到项目内 .tmp 下由 .gitignore 忽略。
  cacheDir: ".tmp/vite-cache",
  build: {
    // §11.7 支持浏览器=Chromium 最新两大版本：产物不再降级转译（也绕开本机 AV 锁 esbuild 临时文件的问题）
    target: "esnext",
    minify: "terser",
    rollupOptions: {
      input: {
        main: "index.html",
      },
      output: {
        // monaco 单独成 chunk：T20/T22 调试抽屉按需加载，不随首屏 index 出货
        manualChunks: (id) => (id.includes("node_modules/monaco-editor") ? "monaco" : undefined),
      },
    },
  },
  server: {
    port: 5173,
    proxy: { "/api": { target: backend, changeOrigin: true }, "/mock": { target: backend, changeOrigin: true } },
  },
  preview: {
    port: 5173,
    proxy: { "/api": { target: backend, changeOrigin: true }, "/mock": { target: backend, changeOrigin: true } },
  },
});
