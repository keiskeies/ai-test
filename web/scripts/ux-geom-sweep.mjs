// 批尾「真浏览器量测」（计划 §4.3 + 交互规范 §13 A1/A2/A5/A7），每批收口前重跑一遍。
//
// 用法：`pnpm build:e2e` 后把 dist 起在一个**自己的**端口（默认 5175），再
// `SWEEP_FRONT=http://127.0.0.1:5175 node scripts/ux-geom-sweep.mjs`。
// 读数落 `.tmp/ux-geom-sweep/measures.json`（每页每档的原始几何，判据可以被复核）。
//
// 分工：静态契约门（scrollX / emptyStateActions / product）管「代码里有没有」，
// 这里只管 jsdom 表达不出来的东西——**真实排版的几何**。jsdom 没有排版引擎，
// 列被挤爆、横向溢出、文字竖排在 vitest 里全是绿的（AGENTS.md §6）。
//
// 本脚本只量四件静态门量不到的事：
//   ① 可见列宽合计 ≤ 容器 clientWidth ⇒ 横向溢出为 0（AGENTS.md §6）；
//   ② 首屏可见列（含勾选列与操作列）≤ 8（视觉规范 §5.5）；
//   ③ 空态主把手**真的画出来了且没被 CSS 藏掉**（静态门只看 JSX 里有没有 primary=，
//      看不到它是否真的 paint）——判据是「**画出来的**空态只要有可见按钮就必须有 primary」，
//      逐页自动跑，不靠人往名单里加站（见 CTA_SITES 的注释）；
//   ④ D418 的入屏钳制 与 D424 的「藏列即缩表」在真视口下成立。
//
// 每条判定都配阳性对照（CONTROL 段）。不植入正对照就宣称「0 发现」，那只是对尺子的信仰。
// ③ 的覆盖分母**自动**取「本轮真的画出的空态」（`primaryRule`），不需要每批手工登记；
// `CTA_SITES` 只保留「该画没画」那一半（手工名单当分母会随批次静默落后，见该常量注释）。
//
// 前置：FRONT 必须吃**本批的 dist**（先 `pnpm build:e2e`，本脚本会核对时间戳）。
// 默认 5175 而不是 5173：5173 归 main 的 vite dev（AGENTS.md §2），且 Playwright 的
// webServer 用 `reuseExistingServer` —— 谁在那儿它就复用谁，量到旧界面就是假绿。
import { chromium, request } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const FRONT = process.env.SWEEP_FRONT ?? "http://127.0.0.1:5175";
const API = FRONT + "/api/v1/";
const OUT = ".tmp/ux-geom-sweep";
const VIEWPORTS = [{ w: 1440, h: 900, tag: "1440" }, { w: 1285, h: 900, tag: "1285" }];
const THEMES = ["light", "dark"];
// 入屏钳制的三个尺度**从权威声明里读**，不在这里抄第二份：MIN_W 在 `src/agent/store.ts`、
// BAR_H 在 `src/agent/float/useDragWindow.ts`、BALL_SIZE 在 `src/agent/float/useDragBall.ts`，
// 它们与 CSS 变量的同值另由 `src/zLayer.contract.test.ts` 的「浮窗尺寸」段钉住。
// 为什么不 import 那三个模块：脚本跑在 Node，静态 import `.ts` 会连带整张 React/antd 模块图，
// 测量工具不该被被测物自身拖崩；而手抄一份数字则是另一种拖崩——改了源常量忘了改这里，
// 下面所有几何断言的口径就悄悄变成假的（而且量测全绿，最难查）。读源码文本两头都不占：
// 唯一的耦合是「`export const X = <整数>;` 写成一行」，形状不符就当场抛，不留静默默认值。
// `\r\n` 归一是必须的：本仓没有 `.gitattributes`（待办 D375），工作区里换行符按文件随机
// ——`store.ts` 是 CRLF、`useDragWindow.ts` 是 LF。
// 逐行配字面量正则而不是 `new RegExp("…\\\\d+…")`：模板串里写 `\d` 会掉成字面量 `d`，
// 那样这把尺子对任何文件都读不到值（本卡写探针时真踩了一次，靠"读不到就抛"才没变成假绿）。
const EXPORT_NUM_LINE = /^export const (\w+) = (\d+);$/;
function readSource(rel) {
  return readFileSync(path.resolve(import.meta.dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
}
function readConst(rel, name) {
  const lines = readSource(rel).split("\n");
  for (const line of lines) {
    const m = EXPORT_NUM_LINE.exec(line);
    if (m && m[1] === name) return Number(m[2]);
  }
  throw new Error(`${rel} 里找不到 \`export const ${name} = <整数>;\`（单行整数字面量）`
    + "——测量脚本的尺子读不到权威值，宁可死跑也不拿默认值假绿。");
}
const MIN_W = readConst("src/agent/store.ts", "MIN_W"); // 窗口钳制下限
const BAR_H = readConst("src/agent/float/useDragWindow.ts", "BAR_H"); // 标题栏高
const BALL_SIZE = readConst("src/agent/float/useDragBall.ts", "BALL_SIZE"); // 悬浮球直径
// 屏外对照要注入的窗口尺寸也读权威值（`store.ts` 的 `DEFAULT_GEO`）而不是挑个数：
// 用产品默认尺寸，钳宽分支就必然不参与（默认值本就在下限之上，且随默认值一起演进）。
const DEFAULT_GEO_LINE = /export const DEFAULT_GEO: WindowGeo = \{[^}]*\bw: (\d+), h: (\d+),?/;
const DEFAULT_WIN = (() => {
  const m = DEFAULT_GEO_LINE.exec(readSource("src/agent/store.ts"));
  if (!m) throw new Error("store.ts 里读不到 `DEFAULT_GEO` 的 w/h（单行对象字面量）");
  return { w: Number(m[1]), h: Number(m[2]) };
})();
if (DEFAULT_WIN.w < MIN_W) {
  // 上游把默认宽改到下限之下 ⇒ 屏外对照会同时撞两条钳制分支，两种失效糊成一格分不出。
  throw new Error(`DEFAULT_GEO.w=${DEFAULT_WIN.w} 低于 MIN_W=${MIN_W}，`
    + "ux-geom-sweep 的 D418 屏外对照需要重新设计（不能再复用默认宽）。");
}
// 路由逐个取自 App.tsx 的 children。写错的路由会被 `path: "*"` 兜到工作台，
// 那样「每页都绿」其实是同一页绿了 N 遍。
const PAGES = ["/", "/api", "/functional/cases", "/scene", "/datasets", "/ui/elements",
  "/ui/cases", "/runs", "/plans", "/defects", "/reports", "/schedules", "/task-center",
  "/performance-cases", "/performance-reports", "/environments", "/mock", "/files",
  "/reviews", "/notify/channels", "/system/audit-logs", "/messages", "/orgs",
  "/project-versions", "/integrations", "/resource-pools", "/plugins", "/system/users",
  "/analysis", "/track", "/settings", "/models", "/me", "/adb/devices"];

// ③ 的名单，按 testid 精确匹配（不是「页面上随便一个可见按钮」——那种读法
// 会被页内第二个空态或卡片脚注钮顶着，判定与它声称的那一站无关）。
// 两条腿各管一件事，缺一不可：
//   · mustNotPaint：这一页此刻**必须画得出**它（空库 ⇒ first 变体必然命中）。
//     画不出＝把手按下去没长出来，正是静态门看不见的那一类。
//   · mustPaint + primary：画出来了就得是 primary（裁定 A：空态自带主行动）。
// 不写「没把手的都是缺陷」——那是 emptyStateActions 棘轮的职责（基线 46 逐站有理由），
// 在浏览器里重判一遍只会造出两套会分叉的口径。
//
// **这份名单不再承担「覆盖分母」**（2026-12-08 改版，原注释要求「每批把自己的 testid 加进来」）：
// 手工名单的分母只会随批次落后，而「加没加」这件事本身没人判——新一批不还账，③ 就静默恒真空。
// 现在分母由 `primaryRule` 自动取：**凡这一轮真的画出、且带可见按钮的空态**一律要求 primary，
// 逐页跑，不需要有人记得登记。实测分母见结尾打印（本轮 68 个）。
// 名单本身保留，因为它管的是另一件事：**库必须是空的、first 变体必须真的渲染出来**——
// 空态压根没画时 blanket 判据会静默跳过（无对象可判），只有这里能发现「该画没画」。
// 新站点若要钉「first 变体真的出现」，加一条并把该站列表计数探针加进下面的前置自证循环。
const CTA_SITES = [
  { path: "/ui/cases", testid: "ui-case-new-empty",
    mustNotPaint: true, primary: true,
    note: "D427：CTA 复用工具栏同一个 openNewCase（空库 first 变体）" },
  { path: "/adb/devices", testid: "adb-device-add-empty",
    mustNotPaint: true, primary: true,
    note: "D427：同一个 setAdding 处理器长在空态上（空库 first 变体）" },
];

/** ③ 的 blanket 判据：画出来且带可见按钮的空态必须有 primary。纯函数，正对照直接喂它探针产物。
 *  「有可见按钮」是前置而非缺陷：无按钮的空态归 emptyStateActions 棘轮（正当无把手 46 站）。
 *
 *  **本判据比静态门严，而且必须更严**，别在"统一两套口径"的名义下把它放宽：静态门只看
 *  JSX 里有没有 `primary=` 这个 prop，两类写法它照样放行而本判据判红——
 *    · `primary={<Button>新建</Button>}` 漏写 `type="primary"`（静态验"把手存在"，本判据验"它长得像主行动"）；
 *    · 只给 `secondary=`（`hasAction` 认 secondary，规范 §8 裁定 A 要的是**主**行动）。
 *  漏写 type 这种缺陷在 jsdom 的类名断言里也常绿（组件测的多是自己搭的那棵树），只有真渲染看得出来。
 *  所以「静态绿 + 这里红」不是门打架，是两把尺子量的两件事；反过来（这里有 primary、静态门算欠账）
 *  才会打架，那种情况归棘轮的基线维护，不改这里。 */
function primaryRule(tag, empties) {
  return empties
    .filter((e) => (e.visibleButtons ?? 0) > 0 && !e.primary)
    .map((e) => `${tag} 空态「${e.title}」画了 ${e.visibleButtons} 个按钮却无 primary（${JSON.stringify(e.buttonTestids)}）`);
}
let primaryJudged = 0; // blanket 判据的真实分母（0 ⇒ 本轮什么都没判，必须打印成提示）

const mkdir = () => mkdirSync(OUT, { recursive: true });

const api = await request.newContext({ baseURL: API });
const login = await request.newContext({ baseURL: API });
const res = await login.post("auth/login", { data: { account: "admin", password: "E2e@Pass123" } });
if (!res.ok()) throw new Error("登录失败 " + res.status() + "（e2e 库种子还在吗）");
const token = (await res.json()).token;
const prjRes = await api.get("projects?size=200", { headers: { Authorization: "Bearer " + token } });
if (!prjRes.ok()) throw new Error("projects 读取失败 " + prjRes.status());
const project = (await prjRes.json()).items?.[0];
if (!project) throw new Error("e2e 库没有项目：登录后会被赶去建项目页，量不到列表版式");

// 前置自证：这两站的列表必须是空的，否则 first 变体不出现，mustNotPaint 那条腿
// 会变成「因为有数据所以没空态」的假红（分母没读就下判，是最贵的一类错）。
for (const [name, path] of [["UI 用例", "ui-cases"], ["ADB 设备", "adb-devices"]]) {
  const r = await api.get(path + "?project_id=" + project.id + "&size=1",
    { headers: { Authorization: "Bearer " + token } });
  if (!r.ok()) throw new Error(name + " 计数探针失败 " + r.status() + "（③ 的前置无从自证）");
  const n = (await r.json()).items?.length ?? 0;
  if (n > 0) throw new Error(name + " 不是空库：③ 的 first 变体前置不成立，请换空库或改判据");
}

const findings = [];
const measures = [];
const bad = (id, msg) => findings.push(`${id}: ${msg}`);
// 恒真提示：前置不成立时判定无从谈起，但不算页面缺陷。必须打印出来，
// 否则「0 发现」会被读成「每条腿都跑到了」——分母缺失和全绿是两回事。
const notes = [];
const note = (msg) => notes.push(msg);

const PROBE = () => {
  const win = { w: innerWidth, docW: document.documentElement.scrollWidth };
  const tables = [...document.querySelectorAll(".ant-table-content")].map((content) => {
    const ths = [...content.querySelectorAll("thead th")].filter((th) => th.offsetWidth > 0);
    const tb = content.querySelector("table");
    return {
      th: ths.length,
      labels: ths.map((th) => (th.innerText || "").trim()),
      sumW: ths.reduce((s, th) => s + th.offsetWidth, 0),
      clientW: content.clientWidth,
      overflow: content.scrollWidth - content.clientWidth,
      // 表的**固有宽**（inline style.width），不是 offsetWidth。antd 给 table 挂
      // `min-width:100%`：容器比列集更宽时 offsetWidth 恒等于容器宽，用它判「藏列即缩表」
      // 永远读到同一个数——D424 的第一版判定就是这么瞎的。
      intrinsicW: parseFloat(tb.style.width) || tb.offsetWidth,
      vertical: [...content.querySelectorAll("tbody td")].filter((td) => {
        const r = td.getBoundingClientRect();
        return (td.innerText || "").trim().length > 1 && r.height > 46 && r.width < 60;
      }).length,
    };
  });
  // 只数**页面作用域**的空态：Pilot 浮窗内的空态归浮窗（裁定 M 的同形：动作就在同一个 dock 头部）。
  const empties = [...document.querySelectorAll(".tp-empty")]
    .filter((el) => !el.closest(".tpf-win"))
    .map((el) => {
      const acts = [...el.querySelectorAll(".tp-empty-actions button")].filter((b) => b.offsetWidth > 0);
      return {
        // 把手的 testid 长在 **button** 上（只有 EmptyState 容器的 data-testid 是 testId 给的）。
        // 两处都收：只数容器会造出一批「把手没画出来」的假红——按钮就在原地且是 primary。
        testid: el.getAttribute("data-testid") ?? "",
        buttonTestids: acts.map((b) => b.getAttribute("data-testid") ?? ""),
        title: (el.querySelector(".tp-empty-title")?.textContent ?? "").trim().slice(0, 30),
        visibleButtons: acts.length,
        primary: acts.some((b) => /(^|\s)ant-btn-primary(\s|$)/.test(b.className)),
      };
    });
  // 卡片墙（D419）只数量到的两处——它们是真用 wallColumns 编排的墙（grep 全仓只有两个调用方）：
  //   · 工作台 `wb-stats`：恒定 4 张 `.ant-card`。此前两版按 `[data-testid^='wb-card-']`
  //     和 `wb-onboard-card-*` 收都是**我编的选择器**：前者把卡片头那枚 32px 齿轮 Button
  //     当成卡（拉歪平均卡宽），后者根本不存在（三步开始是 `<ol><li>`，不是卡）。
  //   · 失败类型墙 `rfail-wall`：卡数 = 有失败的桶数（会变），是 2–6 张那一档的实盘样本。
  //     Card 自己不带 testid，故从里面的 StatBlock testid 反查父级 .ant-card。
  const rectOf = (el, id) => { const r = el.getBoundingClientRect(); return { id, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width) }; };
  const statsWall = [...document.querySelectorAll("[data-testid='wb-stats'] > .ant-card")]
    .map((el) => rectOf(el, el.getAttribute("data-testid") ?? ""))
    .filter((c) => c.w > 0);
  const rfailWall = [...document.querySelectorAll("[data-testid='rfail-wall'] [data-testid^='rfail-bucket-']")]
    .map((el) => {
      const card = el.closest(".ant-card") ?? el;
      return rectOf(card, el.getAttribute("data-testid") ?? "");
    })
    .filter((c) => c.w > 0);
  return {
    win, tables, empties, statsWall, rfailWall,
    hasContent: !!document.querySelector(".tp-content"),
    antEmpty: document.querySelectorAll(".ant-empty").length,
    floats: [...document.querySelectorAll(".tpf-win,[data-testid='pilot-ball']")].map((el) => {
      const r = el.getBoundingClientRect();
      return {
        testid: el.getAttribute("data-testid") ?? "",
        hidden: el.getAttribute("data-open") === "0",
        // 球用 style.left/top 落位，而 rect 从 transform 算 x——两者不同源。
        // 拿 rect 比 innerWidth 会把「贴右吸附」判成越界（球心在屏内、rect.x = left−直径）。
        left: parseFloat(el.style.left), top: parseFloat(el.style.top),
        x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
        isBall: el.getAttribute("data-testid") === "pilot-ball",
      };
    }),
  };
};

// 孤行（D419）：按 y 聚行后末行只有 1 张，且它没拉满整行剩余宽度。
// **先排除单列**：一列时每一行都只有 1 张，那不是孤行——不加这道闸，窄容器（wallColumns
// 回落 1 列）会被判成缺陷，而 1 列恰恰是 wallColumns 规则 4 的正确答案。
// 阈值 1.6×平均卡宽 的来历：末行 1 张时它应吃掉整行；若仍停在平均宽度附近，
// 说明它缩在自己的轨道里、右边空着——正是「2–6 张卡不得出现孤行带大片空白」那个形状。
function orphanRow(cards) {
  if (cards.length < 3) return null;
  const ys = [...new Set(cards.map((c) => c.y))].sort((a, b) => a - b);
  if (ys.length < 2) return null; // 所有卡同 y = 单行（含单卡一行）⇒ 无孤行可言
  const xs = [...new Set(cards.map((c) => c.x))];
  if (xs.length < 2) return null; // 单列：每行 1 张是设计，不是缺陷
  const lastRow = cards.filter((c) => Math.abs(c.y - ys[ys.length - 1]) <= 8);
  if (lastRow.length !== 1) return null;
  const avg = Math.round(cards.reduce((s, c) => s + c.w, 0) / cards.length);
  return lastRow[0].w < avg * 1.6 ? { cards: cards.length, lastId: lastRow[0].id, lastW: lastRow[0].w, avgW: avg } : null;
}

// ── ③ blanket 判据的尺子自证（纯函数，植入即测，不等浏览器）────────────────
// 「68 个画出的空态全都有 primary」在植入正对照打红之前，只是对 primaryRule 的信仰：
// 它若写成 `e.primary !== undefined`（antd 类名一漏就永真）或对 visibleButtons 读错键，
// 盘上照样一句不报。三条对照各钉一种失明形状，任一没红就当场死跑——
// 尺子坏了还打印「判定全通过」，比不跑更贵。
for (const [shape, fixture] of [
  // 有可见按钮、className 里没有 primary ⇒ 必须报。这是判据要抓的唯一形状。
  ["该报：两个按钮都没 primary", [{ title: "t", visibleButtons: 2, primary: false, buttonTestids: ["a", "b"] }]],
  // 有 primary ⇒ 不许报（否则 blanket 会把最好的写法判成缺陷，和 emptyStateActions 打架）。
  ["不该报：带 primary", [{ title: "t", visibleButtons: 1, primary: true, buttonTestids: ["a"] }]],
  // 一个可见按钮都没有 ⇒ 不归本判据（无把手空态由静态棘轮管，基线 46 逐站有理由）。
  ["不该报：零可见按钮", [{ title: "t", visibleButtons: 0, primary: false, buttonTestids: [] }]],
]) {
  const hit = primaryRule("CONTROL", fixture).length > 0;
  const want = shape.startsWith("该报");
  if (hit !== want) throw new Error(`primaryRule 阳性对照没立起来（${shape}）：实得 ${hit}，期望 ${want}`);
}

const browser = await chromium.launch();
for (const theme of THEMES) {
  for (const vp of VIEWPORTS) {
    const id = `${theme}/${vp.tag}`;
    // errs 声明在 open 之前：pageerror 回调若在 `const errs` 那行之前触发就是 TDZ ReferenceError。
    let errs = [];
    const open = async () => {
      const page = await browser.newPage({ viewport: { width: vp.w, height: vp.h } });
      errs = [];
      page.on("pageerror", (e) => errs.push(String(e.message).slice(0, 160)));
      await page.addInitScript(([t, pj, th]) => {
        localStorage.setItem("tp_token", t);
        localStorage.setItem("tp_project", JSON.stringify(pj));
        localStorage.setItem("tp_theme", th);
      }, [token, project, theme]);
      return page;
    };

    let page = await open();
    for (const path of PAGES) {
      await page.goto(FRONT + "/#" + path, { waitUntil: "networkidle" }).catch(() => {});
      await page.waitForTimeout(700);
      const m = await page.evaluate(PROBE);
      const tag = `${id}${path}`;
      measures.push({ tag, empties: m.empties, tables: m.tables, statsWall: m.statsWall, rfailWall: m.rfailWall, win: m.win });
      if (!m.hasContent) { bad(tag, "找不到 .tp-content（壳层丢了，后面读数全不可信）"); continue; }
      if (m.win.docW > m.win.w + 2) bad(tag, `页面横向溢出 ${m.win.docW} > 视口 ${m.win.w}`);
      for (const e of errs.splice(0)) bad(tag, "pageerror " + e);
      if (m.antEmpty > 0) bad(tag, `antd 默认空态 ${m.antEmpty} 处（A7 要求 0，须走 ui/EmptyState）`);
      for (const t of m.tables) {
        if (t.th === 0) continue;
        if (t.overflow > 0 && t.sumW <= t.clientW) {
          bad(tag, `表横滚 ${t.overflow}px 但可见列合计 ${t.sumW} ≤ 容器 ${t.clientW} ⇒ 不是列挤的（D424 形状）`);
        }
        if (t.th > 8) bad(tag, `首屏可见列 ${t.th} > 8（${t.labels.join("/")}）`);
        if (t.vertical > 0) bad(tag, `${t.vertical} 个单元格疑似竖排（宽 <60 且高 >46）`);
      }
      for (const msg of primaryRule(tag, m.empties)) bad(tag, msg);
      primaryJudged += m.empties.filter((e) => (e.visibleButtons ?? 0) > 0).length;
      for (const site of CTA_SITES) {
        if (site.path !== path) continue;
        // testid 优先按**把手按钮**匹配（代码把它们挂在 button 上），退一步再看容器。
        const hit = m.empties.find((e) => (e.buttonTestids ?? []).includes(site.testid))
          ?? m.empties.find((e) => e.testid === site.testid);
        if (site.mustNotPaint && !hit) {
          bad(tag, `${site.note}：找不到 testid=${site.testid}（把手没画出来；本页空态 ${JSON.stringify(m.empties)}）`);
        } else if (hit) {
          if (hit.visibleButtons === 0) bad(tag, `${site.note}：空态「${hit.title}」一个可见按钮都没有（primary 被 CSS 藏了？）`);
          else if (site.primary && !hit.primary) bad(tag, `${site.note}：空态「${hit.title}」有 ${hit.visibleButtons} 个按钮但无 primary`);
        }
      }
      for (const f of m.floats) {
        if (f.hidden || f.w === 0) continue;
        if (f.isBall) {
          if (Number.isNaN(f.left) || f.left < 0 || f.left > m.win.w - BALL_SIZE) {
            bad(tag, `悬浮球 left 越界 ${f.left}（视口 ${m.win.w}，球径 ${BALL_SIZE}）`);
          }
        } else if (f.x < 0 || f.y < 0 || f.x + f.w > m.win.w) {
          bad(tag, `浮层越界 ${JSON.stringify(f)} 视口宽 ${m.win.w}（D418）`);
        }
      }
      // 两处墙各在自己那一页判（wallColumns 只有这两个调用方，见 probe 里的注释）。
      if (path === "/") {
        const o = orphanRow(m.statsWall);
        if (o) bad(tag, `工作台卡片墙孤行 ${JSON.stringify(o)}`);
        if (m.statsWall.length !== 4) bad(tag, `工作台卡片墙应有 4 张卡，实收 ${m.statsWall.length}（选择器或卡数变了）`);
      }
      if (path === "/reports") {
        const o = orphanRow(m.rfailWall);
        if (o) bad(tag, `失败类型墙孤行 ${JSON.stringify(o)}`);
        // 空墙不是缺陷，但也不能算验过：无失败数据 ⇒ shown=0 ⇒ 这腿恒真。
        // 诚实口径落成提示（不算 finding），免得「全绿」被读成「两堵墙都量过了」。
        if (m.rfailWall.length === 0) note(`${tag} 失败类型墙 0 张卡（该项目窗口内无失败）⇒ 本腿 vacuous`);
      }
    }
    await page.close();

    // ── D424：藏掉「操作人」后表的固有宽必须跟着缩 ──────────────────────
    // AuditTab 没有 useNarrowColumns，两套视口同口径（不会因窄屏自己丢列）。
    page = await open();
    await page.goto(FRONT + "/#/system/audit-logs", { waitUntil: "networkidle" }).catch(() => {});
    await page.waitForTimeout(800);
    const read = () => page.evaluate(() => {
      const c = document.querySelector(".ant-table-content");
      if (!c) return null;
      const tb = c.querySelector("table");
      const th = [...c.querySelectorAll("thead th")].map((x) => (x.innerText || "").trim());
      return { intrinsicW: parseFloat(tb.style.width) || tb.offsetWidth,
        overflow: c.scrollWidth - c.clientWidth, cols: th.length, has: th.includes("操作人") };
    });
    const before = await read();
    if (!before) bad(`${id}/audit`, "审计页没有 .ant-table-content（前置不成立）");
    else if (!before.has) bad(`${id}/audit`, `默认列里没有「操作人」（现有 ${before.cols} 列 ⇒ AUDIT_COL_CHOICES 变了）`);
    else {
      await page.getByTestId("lt-cols").click();
      await page.getByTestId("lt-colrow-user").locator("input[type=checkbox]").uncheck();
      await page.keyboard.press("Escape");
      await page.waitForTimeout(700);
      const after = await read();
      measures.push({ tag: `${id}/audit-hide`, before, after });
      if (after.has) bad(`${id}/audit`, "取消勾选后「操作人」还在列里（列设置是假开关）");
      else if (after.intrinsicW >= before.intrinsicW) {
        bad(`${id}/audit`, `藏列后表固有宽没缩：${before.intrinsicW} → ${after.intrinsicW}（写死表宽＝藏列白藏）`);
      } else if (after.overflow > 0) bad(`${id}/audit`, `藏列后反而横滚 ${after.overflow}px`);
      await page.evaluate(() => {
        for (const k of Object.keys(localStorage)) if (k.endsWith(".audit") || k.includes("column")) localStorage.removeItem(k);
      });
      await page.reload({ waitUntil: "networkidle" }).catch(() => {});
      await page.waitForTimeout(600);
      const restored = await read();
      if (restored && !restored.has) bad(`${id}/audit`, "清偏好后「操作人」没回来（默认列口径被写脏了）");
    }
    await page.close();

    // ── CONTROL：阳性对照，三条尺子各打断一次 ──────────────────────────

    // a) 全开 runs 的隐藏列 ⇒ 首屏必须 >8，否则「≤8」那条判定恒真。
    page = await open();
    await page.goto(FRONT + "/#/runs", { waitUntil: "networkidle" }).catch(() => {});
    await page.waitForTimeout(800);
    await page.getByTestId("lt-cols").click();
    for (const key of ["failure_kind", "code", "env"]) {
      const box = page.getByTestId("lt-colrow-" + key).locator("input[type=checkbox]");
      if (await box.count()) await box.check().catch(() => {});
    }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(700);
    const wide = await page.evaluate(() => {
      const c = document.querySelector(".ant-table-content");
      const ths = [...c.querySelectorAll("thead th")].filter((x) => x.offsetWidth > 0);
      return { n: ths.length, sumW: ths.reduce((s, x) => s + x.offsetWidth, 0), clientW: c.clientWidth };
    });
    measures.push({ tag: `${id}/control-runs-allcols`, ...wide });
    if (wide.n <= 8) bad(`${id}/CONTROL`, `阳性对照没红：全开列仍 ${wide.n} 列 ⇒「首屏 ≤8」恒真，尺子瞎了`);
    await page.close();

    // b) 把 Pilot 窗的持久化几何写成屏外 → reload → 必须被钳回屏内（D418 的真回归）。
    // 不能用「运行时改 inline style + 派发 resize」：React 的 style diff 只在值变化时写，
    // geo 没变 ⇒ 它永远不改回，那条对照**按构造就不可能红**。
    // open 不持久化（store 里 open:false 是初值）⇒ 必须每次 reload 后重新点开球。
    page = await open();
    await page.goto(FRONT + "/#/api", { waitUntil: "networkidle" }).catch(() => {});
    await page.evaluate((seed) => {
      // 尺寸用产品默认值（见 DEFAULT_WIN）：这条对照只管 x/y 的入屏，宽/高落在钳制下限之上
      // ⇒ 钳宽分支不参与，两种失效不会混在同一格里（w 若低于下限，宽被改与位被改不可分辨）。
      localStorage.setItem("tp.ui._global.pilot.window",
        JSON.stringify({ v: 1, value: { x: -9999, y: -9999, w: seed.w, h: seed.h } }));
    }, DEFAULT_WIN);
    await page.reload({ waitUntil: "networkidle" }).catch(() => {});
    await page.waitForTimeout(600);
    await page.getByTestId("pilot-ball").click();
    await page.waitForTimeout(500);
    const clamped = await page.evaluate(() => {
      const w = document.querySelector(".tpf-win");
      if (!w) return null;
      const r = w.getBoundingClientRect();
      return { open: w.getAttribute("data-open"), x: Math.round(r.x), y: Math.round(r.y),
        w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth, vh: innerHeight };
    });
    measures.push({ tag: `${id}/control-pilot-offscreen`, clamped });
    if (!clamped) bad(`${id}/CONTROL`, "找不到 .tpf-win，D418 的钳制无从断言");
    else if (clamped.open === "0") bad(`${id}/CONTROL`, "点开球后浮窗仍是关的 ⇒ 越界钳制这条腿没跑到（恒真）");
    else if (clamped.x < 0 || clamped.y < 0) {
      bad(`${id}/CONTROL`, `持久化的屏外几何没被钳回 ${JSON.stringify(clamped)}（D418 失效）`);
    } else if (clamped.x + clamped.w > clamped.vw) {
      bad(`${id}/CONTROL`, `整窗右缘出屏：x=${clamped.x} w=${clamped.w} 视口 ${clamped.vw}（D418「装得下就整窗入屏」失效）`);
    } else if (clamped.y + BAR_H > clamped.vh) {
      bad(`${id}/CONTROL`, `标题栏掉出屏外：y=${clamped.y} 视口高 ${clamped.vh}（抓手没了）`);
    }
    await page.evaluate(() => localStorage.removeItem("tp.ui._global.pilot.window"));
    await page.close();

    // c) 卡片墙正对照（D419）：工作台 wb-stats 恒定 4 张卡，把它的 grid 强行按成
    //    「每行 3 列」⇒ 必然 3+1 孤行 ⇒ orphanRow 必须报。**不做这一步，孤行判据只是信仰**：
    //    wallColumns 本来就挑不出孤行的列数（cards mod c ≠ 1），判据在它身上永远是绿的。
    //    为何是 3 列不是 2 列：4 张卡按 2 列是 2+2，本来就没有孤行，植入等于没植入。
    page = await open();
    await page.goto(FRONT + "/#/", { waitUntil: "networkidle" }).catch(() => {});
    await page.waitForTimeout(900);
    const forced = await page.evaluate(() => {
      const wall = document.querySelector(".tp-content [data-testid='wb-stats']");
      if (!wall) return "no-wall";
      wall.style.gridTemplateColumns = "repeat(3, minmax(240px, 1fr))";
      return [...wall.querySelectorAll(":scope > .ant-card")].length;
    });
    const wallProbe = await page.evaluate(PROBE);
    measures.push({ tag: `${id}/control-wall-forced`, forced, statsWall: wallProbe.statsWall });
    if (forced === "no-wall") bad(`${id}/CONTROL`, "找不到 [data-testid='wb-stats'] ⇒ 卡片墙正对照没植入（孤行判据未验证）");
    else if (forced < 3) bad(`${id}/CONTROL`, `wb-stats 只有 ${forced} 张卡，正对照前置不成立（4 张卡是 wallColumns(cards=4) 的前提）`);
    else if (!orphanRow(wallProbe.statsWall)) bad(`${id}/CONTROL`, "强行 3 列后仍判不出孤行 ⇒ orphanRow 尺子瞎了");
    await page.close();
  }
}
await browser.close();

mkdir();
writeFileSync(OUT + "/measures.json", JSON.stringify({
  capturedAt: new Date().toISOString(), viewports: VIEWPORTS, themes: THEMES,
  front: FRONT, project: project.name, pages: PAGES.length, notes, measures,
  primaryJudged,
}, null, 2) + "\n");

console.log(`读数落 ${OUT}/measures.json（${measures.length} 条：${PAGES.length} 页 + 藏列 + 3 条对照，×${VIEWPORTS.length * THEMES.length} 组）`);
console.log(`③ blanket 判据分母＝本轮画出的「带可见按钮空态」${primaryJudged} 个`);
if (primaryJudged === 0) {
  note("③ blanket 判据本轮 0 个对象（没有任何「画出且带可见按钮」的空态）⇒ 该条恒真空");
}
if (notes.length) {
  console.log("恒真提示 " + notes.length + " 条（不是缺陷，但那几条判定本轮没跑到）：");
  for (const n of notes) console.log(" · " + n);
}
if (findings.length) {
  console.error("\n发现 " + findings.length + " 处：");
  for (const f of findings) console.error(" ✗ " + f);
  process.exit(1);
}
console.log("判定全通过（三条对照均已红过：全开列确实 >8、屏外几何确实被钳回、强行 3 列确实判出孤行）");
