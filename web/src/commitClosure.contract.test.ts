// 提交闭包契约：HEAD 里每个被跟踪文件的相对 import，其目标文件也必须在 HEAD 里。
//
// 逼出这一门的是 2026-12-08 两件真事（都是本仓自己踩的）：
//  - HEAD 的 app.tsx:72-74 就 lazy-import `./pages/workbenchTodo|Focus|Creation`，
//    而那三个页面文件当时**还没提交**——HEAD 根本构建不出来，盘上却一切正常。
//  - HEAD 的 test_g2_project_lifecycle.py:183 import `app.shared.project_gate`，
//    那个文件同样没提交——别人 clone 下来 pytest 直接 collection error。
//
// 为什么磁盘上的门抓不到它：本仓所有契约门读的都是**盘上文件**，而这类洞里
// 「引用方已提交、被引用方在工作区」——两边在盘上都存在，tsc/vitest/磁盘扫描全绿。
// 坏只坏在别人 checkout 这个 commit 的那一刻。所以这一门反过来读 git 的对象库：
// `git grep <rev>`（只查该提交里的文件）+ `git ls-tree <rev>`（文件清单），
// 盘上的未提交文件一个字都不参与，**永远绿当且仅当 HEAD 自足**。
//
// 已知下界（有意为之，不是省事）：
//  - 只查 src 内相对 import（`./` / `../`）。裸包名是 node_modules 的事，归包管理器管。
//  - 拼接出来的动态 import（`import("./pages/" + name)`）看不见——字符串字面量
//    完整的整路径（lazy 页就是这个形状）才是本门要抓的那类。
//  - 查 HEAD 而非工作区，语义是「上一发提交自足」：改完忘了 add，下一次跑测试
//    就红着提醒你去补提交——正是要的提醒时机。
import { execFileSync } from "node:child_process";
import { dirname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const SRC = "web/src";
// 后端这一半扫描/解析都以 backend/ 为根：import 的绝对名自带包名 `app.`，
// 所以 `app.core.db` ⇔ backend/app/core/db.py（spec 里已含 app，根不能再带 app）。
const PY = "backend";

// 本轮实测：`git grep <rev>` 与 `git ls-tree <rev>` 从任意子目录都能跑，且 pathspec
// 自动按仓库根解释（不需要 --full-name）。Windows 下 execFileSync 不走 shell，
// git 必须在 PATH 上——本仓任何其他门也一样依赖这一点，不做静默降级。
const git = (args: string[]): string => {
  try {
    return execFileSync("git", args, { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    if (args[0] === "grep") return ""; // git grep 无命中退出码 1，不是故障
    // 【2026-12-18 修：eslint preserve-caught-error 的唯一一条 error】
    // 文案与原来逐字相同（`：${e}` 里已经带了 e 的字符串化），额外把 e 挂成 cause ——
    // 插值只能拿到 `Error: ...` 一行，堆栈与原始 errname/errno 会丢。挂 cause 之后
    // `err.cause` 拿得到完整对象，人读的还是同一句话。这条门自己就是「不许静默降级」，
    // 却在抛出时丢了因果链，是它自己该修的。
    throw new Error(`git ${args.join(" ")} 执行失败（提交闭包契约不能跳过）：${e}`, { cause: e });
  }
};

/** rev 里某个目录树的全部文件（仓库根相对、正斜杠）。 */
function trackedFiles(rev: string, src: string, floor: number): Set<string> {
  const files = new Set(git(["ls-tree", "-r", "--name-only", rev, "--", src])
    .split("\n").filter((l) => l !== ""));
  // 下界是「不像解析成功」的哨兵，不是业务阈值：列空了/列歪了必须抛——静默空查等于没有门。
  // 取值是当前文件数的六七成（web/src 512、backend 820，2026-12-08 实测），
  // 允许正常增删，但路径写错、rev 不存在这类"整棵目录列不出来"一定拦得住。
  if (files.size < floor) throw new Error(`${rev} 的 ${src} 只列出 ${files.size} 个文件，不像解析成功`);
  return files;
}

// 三种写法分开记（kind = 下标）：正对照要能点名「动态 import 那一形收到没有」。
// 这不是洁癖——实测把动态那条换成永不匹配的正则后**门仍然全绿**：app.tsx 里 40 条静态
// `./pages/` import 把 14 条 lazy 的动态 import 完全盖住了。所以「./pages/ 收到很多」
// 证明不了 lazy 那一形没漏，必须按 kind 点名。
const IMPORT_PATS = [
  /\bfrom\s*"(\.[^"]*)"/g, // 0 静态
  /\bimport\s*\(\s*"(\.[^"]*)"\s*\)/g, // 1 动态（lazy 路由页就是这一形）
  /\bimport\s+"(\.[^"]*)"/g, // 2 副作用
];

/**
 * 把 `git grep -n` 的一行切成 {仓库根相对的 path, 正文}。
 * 格式是 `rev:path:lineno:content`——rev 是 40 位十六进制、不含冒号，所以定长切第一刀，
 * 再切两刀（path、行号）才是正文。少切行号那一刀，正文会带着 `32:` 前缀，
 * 行首锚定的正则（后端那条）就会**静默全漏**——写这函数时就是这么翻的车。
 */
function splitGrepLine(line: string, rev: string): { from: string; content: string } | null {
  let rest = line.startsWith(rev + ":") ? line.slice(rev.length + 1) : line;
  const cutPath = rest.indexOf(":");
  if (cutPath < 0) return null;
  const from = rest.slice(0, cutPath);
  rest = rest.slice(cutPath + 1);
  const cutLine = rest.indexOf(":");
  if (cutLine < 0) return null; // 行号段
  return { from, content: rest.slice(cutLine + 1) };
}

/** rev 里每个 ts/tsx 文件的相对 import（含所在文件与命中的写法下标）。 */
function relImports(rev: string): Array<{ from: string; spec: string; kind: number }> {
  // 抓取用一条宽网：任何「引号里以 ./ 或 ../ 开头」的行都带回来，再由 IMPORT_PATS
  // 逐行精确取 specifier。宽网比 `from "\.` 这类窄正则耐改格式（`import ( "./x" )`
  // 多一个空格也不会漏）。-I 跳二进制。
  const named = git(["grep", "-I", "-n", "-E", "-e", "[\"']\\.\\.?/", rev, "--", SRC]);
  const out: Array<{ from: string; spec: string; kind: number }> = [];
  for (const line of named.split("\n")) {
    if (line === "") continue;
    const parts = splitGrepLine(line, rev);
    if (!parts || !/\.tsx?$/.test(parts.from)) continue;
    // 注释行里的示例 import 不算——git grep 分不清注释与代码，本文件上面那条注释就写着
    // `import ( "./x" )` 当形状说明，不挡掉的话这条门会把自己钉红（实测踩过）。
    // 真 import 语句永远不在注释行上，口径与 pyModuleImports 里挡 `# from app…` 那一条对称。
    const code = parts.content.trimStart();
    if (code.startsWith("//") || code.startsWith("/*") || code.startsWith("*")) continue;
    for (let k = 0; k < IMPORT_PATS.length; k++) {
      const p = IMPORT_PATS[k];
      p.lastIndex = 0;
      for (const m of parts.content.matchAll(p)) out.push({ from: parts.from, spec: m[1], kind: k });
    }
  }
  if (out.length === 0) throw new Error("git grep 一条相对 import 都没查到，解析口径必坏");
  return out;
}

/** 相对 specifier 按 ts 解析规则落到仓库根路径；解析不出任何在库文件＝洞。 */
function resolveSpec(from: string, spec: string, files: Set<string>): string | null {
  const base = normalize(join(dirname(from), spec)).replace(/\\/g, "/");
  const exts = [".ts", ".tsx", ".d.ts", ".css", ".json", ".svg", ".png"];
  for (const e of exts) if (files.has(base + e)) return base + e;
  if (files.has(base)) return base;
  for (const e of exts) if (files.has(`${base}/index${e}`)) return `${base}/index${e}`;
  return null;
}

/**
 * 后端的绝对 import（`from app.x.y import z` / `import app.x.y`）：`backend` 在 sys.path 上，
 * 所以 `app.x.y` ⇔ `backend/app/x/y.py`；包导入落到 `.../y/__init__.py`。
 * 只解析 import 语句里的**模块段**，`import z` 里那些名字是符号不是文件，够不着也不需要。
 */
function pyModuleImports(rev: string): Array<{ from: string; spec: string; content: string }> {
  const named = git(["grep", "-I", "-n", "-E", "-e", "^[[:space:]]*(from|import)[[:space:]]+app\\.", rev, "--", PY]);
  const out: Array<{ from: string; spec: string; content: string }> = [];
  for (const line of named.split("\n")) {
    if (line === "") continue;
    const parts = splitGrepLine(line, rev);
    if (!parts || !parts.from.endsWith(".py")) continue;
    // 注释行里写的示例 import 不算：grep 分不清注释与代码，这里挡掉 `# from app…`。
    if (parts.content.trimStart().startsWith("#")) continue;
    const m = /^\s*(?:from|import)\s+(app(?:\.[A-Za-z_][\w]*)*)/.exec(parts.content);
    if (m) out.push({ from: parts.from, spec: m[1], content: parts.content });
  }
  if (out.length < 500) throw new Error(`只查到 ${out.length} 条 app.* import，解析口径必坏`);
  return out;
}

function resolvePy(spec: string, files: Set<string>): string | null {
  // spec 自带包名 `app.`，所以根是 backend/（不是 backend/app/，那会拼出 backend/app/app/…）。
  const base = PY + "/" + spec.replace(/\./g, "/");
  if (files.has(base + ".py")) return base + ".py";
  if (files.has(base + "/__init__.py")) return base + "/__init__.py";
  return null;
}

describe("提交闭包：HEAD 的相对 import 必须全部落在 HEAD 的文件里", () => {
  const rev = git(["rev-parse", "HEAD"]).trim();
  const files = trackedFiles(rev, SRC, 350);
  const imports = relImports(rev);
  const appImports = imports.filter((i) => i.from === `${SRC}/app.tsx`);

  it("解析器自己的正对照（解析退化比没有门更糟）", () => {
    expect(imports.length).toBeGreaterThan(200);
    expect(imports.some((i) => i.spec.startsWith("../"))).toBe(true);
    // lazy 路由页那一形必须点名收到：只数 `./pages/` 会被 40 条静态 import 盖过去（见上注）。
    const lazy = appImports.filter((i) => i.kind === 1 && i.spec.startsWith("./pages/"));
    expect(lazy.length, "app.tsx 的动态 import(\"./pages/…\") 一条都没收到").toBeGreaterThan(5);
  });

  it("每一个相对 import 的目标都在 HEAD 里", () => {
    const bad = new Set<string>();
    for (const imp of imports) {
      if (!resolveSpec(imp.from, imp.spec, files)) bad.add(`${imp.from} -> ${imp.spec}`);
    }
    expect([...bad].sort(), `HEAD(${rev.slice(0, 7)}) 里这些相对 import 的目标不在 HEAD——` +
      "盘上能跑是因为文件还没提交，别人 checkout 这个提交就是构建失败/收集失败").toEqual([]);
  });

  it("app.tsx 路由指向的页面都已提交", () => {
    // 与上一条同形但点名到具体页：「整页忘了 add」是高发区（本轮三个 workbench 页）。
    const names = appImports
      .filter((i) => resolveSpec(i.from, i.spec, files) === null)
      .map((i) => i.spec);
    expect(names, "app.tsx 的 import 目标不在 HEAD").toEqual([]);
  });
});

describe("提交闭包（后端）：HEAD 里 app.* 的绝对 import 必须落在 HEAD 的 .py 里", () => {
  // 同一扇门的后端半边，钉的是本轮第二件真事：HEAD 的 test_g2_project_lifecycle.py:183
  // `from app.shared.project_gate import …`，而 project_gate.py 没提交。
  // 扫描范围 backend/**（含 tests）：翻车恰恰翻在测试 import 应用代码，只扫 app 会漏。
  const rev = git(["rev-parse", "HEAD"]).trim();
  const pyFiles = trackedFiles(rev, PY, 550);
  const pyImports = pyModuleImports(rev);

  it("解析器正对照 + 形状可信", () => {
    expect(pyImports.some((i) => i.spec === "app.core.service")).toBe(true);
    // 函数体内的**缩进** import 必须收得到——project_gate 那件翻车就是缩进在测试函数里的。
    // 正对照不钉某个具体模块（那会随 HEAD 演化而腐烂），直接钉「存在正文以空白开头的命中」：
    // 这一条成立就证明正则耐缩进，且它只依赖解析器本身，不依赖业务代码。
    const indented = pyImports.filter((i) => /^\s+(from|import)\s+app\./.test(i.content));
    expect(indented.length, "缩进的 app.* import 一条都没收到 ⇒ 正则被行首锚定卡死").toBeGreaterThan(0);
    expect(pyImports.every((i) => i.from.startsWith(PY + "/"))).toBe(true);
  });

  it("每一个 app.* import 的模块都在 HEAD 里", () => {
    const bad = new Set<string>();
    for (const imp of pyImports) {
      if (resolvePy(imp.spec, pyFiles)) continue;
      bad.add(`${imp.from} -> ${imp.spec}`);
    }
    expect([...bad].sort(), `HEAD(${rev.slice(0, 7)}) 里这些 app.* import 的模块文件不在 HEAD——` +
      "盘上能跑是因为文件还没提交，别人 checkout 后 pytest 直接收集失败").toEqual([]);
  });
});
