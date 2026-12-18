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

  it("每个 lazy 页面都被 <Suspense> 接住（否则整页变成报错边界）", () => {
    // 【钉的是 2026-12-18 实撞的白屏】app.tsx 把 ShareManagePage 写成 lazy(() => import(...))，
    // 而路由表那一行是静态挂载 `<ShareManagePage />`，外面没有 <Suspense>。后果不是「慢一下」：
    // lazy 组件在**同步输入**期间 suspend，React 会把整棵树换成 ErrorBoundary 的
    // "Something went wrong."。实测直接输 #/share-manage 就白屏，控制台两条 error。
    //
    // 更糟的是它**不会被任何测试抓到**：jsdom 里路由不真跑（本文件开头那段注释说的就是
    // 同一件事），而 vitest 只渲染组件本身、不走路由表 —— shareManage.test.tsx 18 条全绿，
    // 白屏照样发生。所以这条必须按源码文本断言。
    //
    // 判据：每个 `const X = lazy(...)` 的 X，要么在路由表里被 <Suspense …> 包着，要么
    // 压根不是 lazy（静态 import）。**豁免**：包在 Suspense 里的照过；被 <Suspense> 之外
    // 使用的组件不许是 lazy。
    const lazyNames = [...APP.matchAll(/const\s+(\w+)\s*=\s*lazy\(/g)].map((m) => m[1]);
    expect(lazyNames.length, "一个 lazy 都没抠到——正则与 app.tsx 的写法脱钩了，这条门在假绿")
      .toBeGreaterThanOrEqual(10);
    // 【正则的坑，2026-12-18 现修】第一版写成 `<Suspense[^>]*>[\s\S]*?<(\w+\/)>[\s\S]*?<\/Suspense>`，
    // 它在 WorkbenchTodoPage 上**误报**：那一行实际是
    //   { path: "workbench/todo", element: <Suspense fallback={…}><WorkbenchTodoPage /></Suspense> }
    // Suspense 与组件之间没有换行也没有空格，而 `>` 与 `<` 之间要求「至少一个字符」的写法
    // 一旦回溯过头就会跨过整个文件去匹配后一个 Suspense 的闭合标签，把真正被包住的那些
    // 也算成没包住。改成「Suspense 开标签后紧跟一个组件标签，其闭合标签紧跟在 </Suspense> 前」，
    // 两段之间允许零字符。
    // 【判据换了两次才定下来，两次都记着】
    // 第一版「Suspense 开标签 + 紧跟一个组件 + 紧跟 </Suspense>」：在 WorkbenchTodoPage 上
    // 误报（它与组件之间没换行，正则回溯跨过整个文件）。
    // 第二版放宽成「开标签与组件之间允许零字符」：结果**全都**红 —— 因为路由表里大多是
    //   <Suspense fallback={…}>
    //     <SceneEditorPage />
    //   </Suspense>
    // 这种**跨行**写法，单行正则一个都对不上。
    // 定稿：先按 <Suspense…</Suspense> 切出每个块（`[\s\S]*?` 让换行进来），再看块里
    // 有没有出现这个组件名。够用且不装：本门要防的是「lazy 组件压根没被任何 Suspense
    // 包住」，不是校验 Suspense 的写法本身。
    // 【判据第三次改，这次才对】前两版都在「整个 app.tsx 里有没有 Suspense 块」这个层面
    // 找，于是**变异测试两次都存活**：把 workbench/todo 的 Suspense 拆掉、只留裸挂载，门
    // 照样绿 —— 因为文件里别处还有几十个 Suspense 块，那个页面根本没进任何块这件事
    // 它看不见。这是「门看着像对的、实际什么都没守」的典型形状，只有变异才抓得到。
    //
    // 定稿：逐条路由看。取出每一个 `element: <X …/>` 或 `element: (<X …/>)` 的组件名，
    // 若它是 lazy 页面，就要求**同一行**（路由表的 element 都写成一行）里出现 </Suspense>。
    // 一行是够的：本仓路由表的 Suspense 写法都是单行或多行 JSX，而多行那种的 element
    // 值里也含组件名与 </Suspense>，见下面按 element 表达式切片的实现。
    const elementExprs = [...APP.matchAll(/element:\s*\(?\s*(<Suspense[\s\S]*?<\/Suspense>|<[A-Z]\w*[\s\S]*?\/>)/g)]
      .map((m) => m[1]);
    const guarded = new Set(
      lazyNames.filter((n) => elementExprs.some((e) => e.includes("<" + n) && e.includes("</Suspense>"))),
    );
    const bare = lazyNames.filter((n) => !guarded.has(n));
    expect(
      bare,
      `这些 lazy 页面没被 <Suspense> 接住，进页会白屏成 "Something went wrong."：${bare.join(", ")}`,
    ).toEqual([]);
  });

  it("MENU 里的每条 to 与文本扫描到的 to 是同一批（防止两处口径分叉）", () => {
    const fromMenu = MENU.flatMap((g) => g.children.map((c) => c.to).filter(Boolean) as string[]);
    expect(new Set(fromMenu)).toEqual(new Set(leafTos()));
  });
});
