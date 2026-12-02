// 「点了没反应」的源码契约：组件里写死的每个应用内跳转目标，都必须能被 app.tsx 的路由表接住。
//
// 逼出这一门的是一件具体的事：D329 的铃铛写的是 nav("/messages")，页面、store、API、四份测试
// 全在，唯独 app.tsx 里那条 `{ path: "messages" }` 从来没写过。铃铛自己的测试把组件挂在
// MemoryRouter 的自建路由上渲染，于是它断言的是「点一下会往 /messages 去」——这句话在
// 一条存在的路由上和在被 catch-all 弹回首页的树上是**同一句真话**。测试全绿，用户点开铃铛
// 回到工作台。这类洞在组件测试里结构性地测不到：组件测试的树是自己搭的，不是真的那棵。
//
// 所以分母取 app.tsx（真路由表），分子取组件源码里的字面量跳转目标，两边都在文件文本层比。
// 这不是「用源码代替渲染」的偷懒，是只有源码层才看得见的那个不变量：路由名是跨文件约定，
// 编译器与 jsdom 都不检查字符串。
//
// 已知取舍：正则只看字符串字面量，`nav("/runs?run=" + id)` 这种拼串取的是前缀（见 matchable），
// 变量拼出来的路径段看不见（`nav(\`/defects/${x}\`)` 只比到 `/defects/`）。这是有意的下界——
// 漏报的仍是拼串里那半截变量，而门要抓的是「整个路径段写错/路由没注册」，那一类字符串是完整的。
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

// 本文件在 src/ 顶层，所以 SRC 就是自己所在目录。
const SRC = dirname(fileURLToPath(import.meta.url));
const read = (rel: string): string => {
  try {
    return readFileSync(join(SRC, rel), "utf8");
  } catch {
    // 读不到就不判：但这条不能静默——静默的门比没有门更糟（同 pageLayout.contract.test.ts 口径）。
    throw new Error(`读不到 ${rel}（导航契约不能跳过）`);
  }
};

/** 路由表：app.tsx 里每条 `path:` 字面量，归一成以 / 开头的绝对形态。 */
function routerPaths(): string[] {
  const found = [...read("app.tsx").matchAll(/\{\s*path:\s*"([^"]+)"\s*,\s*element:/g)].map((m) => m[1]);
  if (found.length < 20) throw new Error(`路由表只解析出 ${found.length} 条，不像解析成功的样子`);
  return found.map((p) => (p === "/" ? "/" : "/" + p.replace(/^\//, "")));
}

/** 目标能否被某条路由接住：整段相等、参数段 `:x` 吃掉一段、或拼串前缀能对上更长的真路由。 */
function matchable(target: string, routes: string[]): boolean {
  const base = target.split("?")[0];
  const t = base.length > 1 ? base.replace(/\/$/, "") : base;
  if (routes.includes(t)) return true;
  const segs = t.split("/").filter((s) => s !== "");
  for (const r of routes) {
    const rs = r.split("/").filter((s) => s !== "");
    if (rs.length !== segs.length) continue;
    if (rs.every((seg, i) => seg.startsWith(":") || seg === segs[i])) return true;
  }
  // 拼串截断：`/plan-reports/`（`${id}` 被切掉）应能对上 `/plan-reports/:runId`。
  const prefix = base.endsWith("/") ? base : base + "/";
  return routes.some((r) => r.startsWith(prefix));
}

/**
 * 组件源码里的应用内跳转目标：`nav()` / `navigate()` / `history.push()` / `<Link to>` 的字符串
 * 字面量，**外加路由构造器里的模板串**（D329 的 `LINK_BY_OBJECT` 就是 `(id) => `/defects/${id}`）。
 *
 * 模板串必须一起收：站内信深链正是这个形状，它坏了的症状与铃铛那件事一模一样（点了被 catch-all
 * 弹回首页）。实测把 `/plans/${id}` 改成 `/plan/${id}` 时，只收 `nav("...")` 字面量的版本**不会红**
 * ——所以分子不能只有 nav()。
 *
 * 模板串带来的假阳性用一个**形状判据**挡，不用名单（名单会腐烂）：
 * 字面量之前紧邻的非空白字符是 `(` ⇒ 它是某个调用的实参 ⇒ 那是后端 REST 前缀
 * （`get<InboxList>(`/notify-inbox?...`)`），拿路由表比它必然报洞 ⇒ 跳过；
 * 是 `>`（箭头函数返回）/ `,` / `:` ⇒ 它是被返回或被赋值的串 ⇒ 当作跳转目标。
 * 判据两侧各有测试钉着（下面「模板串形状判据」那条 it）。
 */
function navTargets(): Array<{ target: string; file: string }> {
  const out: Array<{ target: string; file: string }> = [];
  const callPat = /(?:nav|navigate|history\.push)\(\s*[`"]([^`"]*)[`"]|<Link[^>]*\bto=[`"]([^`"]*)[`"]/g;
  const tplPat = /(\S)\s*([`"])(\/[^`"]*)\$\{/g;
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.(tsx|ts)$/.test(e.name) || e.name.includes(".test.")) continue;
      const rel = p.slice(SRC.length + 1).replace(/\\/g, "/");
      const text = read(rel);
      for (const m of text.matchAll(callPat)) {
        const raw = m[1] ?? m[2];
        if (raw.startsWith("/")) out.push({ target: raw.split("${")[0], file: rel });
      }
      for (const m of text.matchAll(tplPat)) {
        if (m[1] === "(") continue;
        out.push({ target: m[3], file: rel });
      }
    }
  };
  walk(SRC);
  return out;
}

describe("应用内跳转目标必须命中路由表（导航契约）", () => {
  const routes = routerPaths();
  const targets = navTargets();

  it("路由表解析出来的形状可信", () => {
    // 解析器的正对照：三条形状各异的路由必须在分母里——静态壳内、带参数、壳外绝对路径。
    // 没有这条，routerPaths() 的正则退化成只认一种形状时，下面的对账会拿一个残缺分母报全绿。
    expect(routes).toContain("/messages");
    expect(routes).toContain("/defects/:id");
    expect(routes).toContain("/login");
    expect(routes).toContain("/*");
    // 参数段与 catch-all 不能被归一化吃掉
    expect(routes.filter((r) => r.includes(":")).length).toBeGreaterThan(5);
  });

  it("至少扫到了足够多的跳转点（分子不是空的）", () => {
    // 「0 个跳转目标」会让上面那条对账永远绿。空分母与全绿在这里是同一件事。
    expect(targets.length).toBeGreaterThan(15);
    expect(targets.some((t) => t.file === "layout/InboxBell.tsx")).toBe(true);
  });

  it("模板串判据的两侧都成立（路由构造器收进来、API 前缀不混进来）", () => {
    // 这条钉的是 navTargets() 里 `m[1] === "("` 那个分支，不是任何业务路由。
    // 正对照（必须收到）：站内信深链是箭头函数返回的模板串，收不到它 ⇒ 改错深链无人知晓。
    const inbox = targets.filter((t) => t.file === "api/notifyInbox.ts").map((t) => t.target);
    expect(inbox).toContain("/defects/");
    expect(inbox).toContain("/functional/cases/");
    expect(inbox).toContain("/plans/");
    // 负对照（必须不收到）：同一份文件里的 6 个 `/notify-inbox*` 是 REST 前缀，
    // 它们住在 get()/post()/del() 的括号里。混进来 ⇒ 本门永远红在假洞上，
    // 而一个"总要加白名单"的门活不过下一次改动。
    expect(inbox.some((t) => t.startsWith("/notify-inbox"))).toBe(false);
    expect(targets.some((t) => t.target.startsWith("/saved-views"))).toBe(false);
    expect(targets.some((t) => t.target.startsWith("/filter-meta"))).toBe(false);
  });

  it("每个字面量跳转目标都有路由接住", () => {
    const bad = [...new Set(targets.filter((t) => !matchable(t.target, routes)))]
      .map((t) => `${t.file} -> ${t.target}`)
      .sort();
    expect(bad, "这些跳转目标在 app.tsx 里找不到接得住的路由（点了会被 catch-all 弹回首页）").toEqual([]);
  });

  it("铃铛的落点已注册", () => {
    // 单独点名本轮那个真洞：上面那条通式在分母为空时也绿，这条钉住具体那一处。
    expect(routes).toContain("/messages");
    const bell = read("layout/InboxBell.tsx");
    expect(bell).toContain('nav("/messages")');
  });
});
