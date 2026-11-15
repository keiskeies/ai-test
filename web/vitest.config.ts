// §5.3/§14: 纯函数单测走 Vitest。scene/ 下的纯模块（stepTypes/graphOps）与 shared/ 下的
// 换算件（timefmt/runVocab、T14 的 moduleTree）都不含 React/DOM，默认 node 环境即可跑，
// 不需要 jsdom。include 只收这些纯模块单测，不扫 build/、不碰组件（组件测试要 jsdom，
// 那是另一个决定）。
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/scene/**/*.test.ts", "src/shared/**/*.test.ts", "src/ui/**/*.test.ts"],
    environment: "node",
  },
});
