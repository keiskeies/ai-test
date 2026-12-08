// 菜单叶子 ↔ router 对账门（补 navMenu.test.ts 的空档）。
//
// 为什么要有这一条：navMenu.test.ts 管的是菜单**自身**形状（分组、app flag、计数棘轮），
// 从来不和 app.tsx 的路由表对账。2026-12-09 实测到这条空档的真实形状：G04 挂载时
// import 加了、菜单叶子加了、`{ path: "ui/suites" }` 那行漏了 ⇒ 点「UI 套件」掉进
// `path: "*"` 兜底、渲染出工作台，而 vitest 全绿（jsdom 里连 router 都不跑）。
// 提交信息还写着「路由 /ui/suites + 菜单」——写的人和门都信了，谁都没看见。
//
// 为什么用源码文本而不是渲染 router：本仓契约门的既有口径（cardSeparators /
// emptyStateActions / pageLayout 都是按源码文本断言）。文本断言不需要 mount、
// 不受 jsdom 无排版引擎影响，且报错能直接指出是哪一条叶子。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { MENU } from "./layout/navMenu";

// 绝对路径取自本文件位置（同 cardSeparators.contract.test.ts）：相对路径读源码
// 会跟着 cwd 走，换目录跑就静默读到别的文件或干脆 ENOENT。
const SRC = join(dirname(fileURLToPath(import.meta.url)));
const NAV = readFileSync(join(SRC, "layout", "navMenu.tsx"), "utf8");
const APP = readFileSync(join(SRC, "app.tsx"), "utf8");

/** app.tsx 里声明过的路由 path（去掉前导斜杠；`defects/:id` 这类带参的照常收）。 */
function declaredPaths(): Set<string> {
  return new Set([...APP.matchAll(/path:\s*"([^"]+)"/g)].map((m) => m[1].replace(/^\/+/, "")));
}

/** 菜单叶子的 `to`，直接从源码文本取——MENU 里带的是同一批值，取文本是为了连注释一起看见出处。 */
function leafTos(): string[] {
  return [...NAV.matchAll(/to:\s*"([^"]+)"/g)].map((m) => m[1]);
}

describe("菜单叶子必须指向真实路由", () => {
  it("每一条 to: 都能在 app.tsx 找到同名 path", () => {
    const declared = declaredPaths();
    const orphans = leafTos().filter((to) => !declared.has(to.replace(/^\//, "")));
    // 不放宽成「前缀匹配」：`/ui/suites` 命中 `/ui/:id` 那种兜底路由，正是这条门要抓的病。
    expect(orphans, `这些菜单叶子没有对应路由，点了会掉进 path:"*" 兜底：${orphans.join(", ")}`)
      .toEqual([]);
  });

  it("MENU 里的每条 to 与文本扫描到的 to 是同一批（防止两处口径分叉）", () => {
    const fromMenu = MENU.flatMap((g) => g.children.map((c) => c.to).filter(Boolean) as string[]);
    expect(new Set(fromMenu)).toEqual(new Set(leafTos()));
  });
});
