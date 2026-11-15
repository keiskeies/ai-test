// §5.3/§14: 纯函数单测走 Vitest。scene/ 下的纯模块（stepTypes/graphOps）不含 React/DOM，
// 默认 node 环境即可跑，不需要 jsdom。include 只收 scene 单测，不扫 build/互不影响。
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/scene/**/*.test.ts"],
    environment: "node",
  },
});
