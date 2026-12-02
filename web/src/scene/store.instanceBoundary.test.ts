// D299 契约：**组件里不许用 `useSceneStore.getState/setState` 取「当前画布」。**
//
// store 改成工厂之后留了一个静态兼容口（恒指默认实例），单测与 /scene/:id 单画布靠它，
// 但它**看不见 Provider**。标签页里如果哪一处事件处理器还写 `useSceneStore.getState()`，
// 表现是「在 B 标签点保存，存的是 A/默认那份图」——静默、无报错、测不出来（单测没有
// Provider 时两者恰好是同一个实例，绿的）。所以用源码扫描把这条路封死：
//   · 允许：scene/store.ts（它自己定义兼容口）
//   · 允许：任何 *.test.ts(x)（单测就该操作默认实例）
//   · 其余组件/页面一律用 useSceneApi()
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const SRC = join(process.cwd(), "src");
const BANNED = /useSceneStore\.(getState|setState|subscribe)\b/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe("D299 契约：当前画布实例一律走 useSceneApi()", () => {
  it("组件与页面零处 useSceneStore.getState/setState（只有 store.ts 与单测例外）", () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      const rel = file.slice(SRC.length + 1).replace(/\\/g, "/");
      if (rel === "scene/store.ts") continue;      // 兼容口在这
      if (/\.test\.(ts|tsx)$/.test(rel)) continue; // 单测操作的就是默认实例
      const text = readFileSync(file, "utf8");
      // 注释里提到这个写法不算违规（本轮很多文件在说明「别这么写」）
      const code = text
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      if (BANNED.test(code)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });
});
