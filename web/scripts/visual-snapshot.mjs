// 设计改版视觉快照：登录 e2e 后端起浏览器，逐页截浅/深两套，并把关键盒子量出来。
//
// 为什么要脚本而不是手工开浏览器：改版验收要靠**同口径对比**——同一个视口、同一套数据、
// 同一批页面。手工截图一换窗口尺寸就失去可比性，而「哪里变丑了」这件事只能靠并排看。
//
// 用法：
//   ① 先起后端（e2e 实例 8321 或 dev 8000）；
//   ② 起前端：构建后 `npx vite preview --port 5173`（本机 dev server 的依赖预构建会被
//      杀软锁 node_modules/.vite，见 README；preview 不走预构建）；
//   ③ `node scripts/visual-snapshot.mjs [baseUrl] [outDir]`        截图 + 落布局基线
//      `node scripts/visual-snapshot.mjs [baseUrl] [outDir] --check` 只量不截图，跑不变量
//
// 输出：<outDir>/<page>-<theme>.png + <outDir>/layout.json（每页的盒子读数）。
//
// 为什么 --check 量的是**不变量**而不是像素差：像素基线要一套 diff 工具与一份"允许抖动"的
// 规则，数据一变（多了一条用例）整页就红。而这一轮真正在修的病是"滚动所有权"——
// 页面自己滚 + 面板也滚、面板该滚却没滚。这四条不变量与数据量无关，红就是真错了：
//   ① 不横向溢出；② 声明了 .tp-fill-body 的满高页面不许整页滚；
//   ③ 壳层 .tp-content 在场；④ 没有 pageerror——布局改坏往往先在这里冒头。
import { chromium, request } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const CHECK = process.argv.includes("--check");
const FRONT = args[0] ?? "http://localhost:5173";
const OUT = args[1] ?? ".tmp/snap";
const API = process.env.TP_API ?? "http://127.0.0.1:8321/api/v1";
const ACCOUNT = process.env.TP_ACCOUNT ?? "admin";
const PASSWORD = process.env.TP_PASSWORD ?? "E2e@Pass123";

const PAGES = [
  ["/", "workbench"],
  ["/api", "api"],
  ["/scene", "scenes"],
  ["/datasets", "datasets"],
  ["/ui/elements", "ui-elements"],
  ["/ui/cases", "ui-cases"],
  ["/adb/devices", "adb-devices"],
  ["/adb/cases", "adb-cases"],
  ["/runs", "runs"],
  ["/plans", "plans"],
  ["/reports", "reports"],
  ["/schedules", "schedules"],
  ["/bench", "bench"],
  ["/settings", "settings"],
];

mkdirSync(OUT, { recursive: true });

const ctx = await request.newContext({ baseURL: API + "/" });
const lr = await ctx.post("auth/login", { data: { account: ACCOUNT, password: PASSWORD } });
if (!lr.ok()) throw new Error("登录失败：" + lr.status() + "（先起后端，或用 TP_ACCOUNT/TP_PASSWORD 覆盖）");
const token = (await lr.json()).token;
const pr = await ctx.get("projects?size=200", { headers: { Authorization: "Bearer " + token } });
const project = (await pr.json()).items[0];
if (!project) throw new Error("账号下没有项目：先在工作台建一个再截图");

const baseline = [];
const failures = [];
const browser = await chromium.launch();
for (const theme of ["light", "dark"]) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
  await page.addInitScript(([t, pj, th]) => {
    localStorage.setItem("tp_token", t);
    localStorage.setItem("tp_project", JSON.stringify(pj));
    localStorage.setItem("tp_theme", th);
  }, [token, project, theme]);
  for (const [path, name] of PAGES) {
    await page.goto(FRONT + "/#" + path, { waitUntil: "networkidle" });
    await page.waitForTimeout(900);
    if (!CHECK) await page.screenshot({ path: `${OUT}/${name}-${theme}.png` });
    const m = await page.evaluate(() => {
      // 2026-12-03：原脚本里的 .tp-main-content / .tp-sider-scroll / .tp-page-head
      // 是**改版前**的壳层类名（2026-11-26 去页头时一起没了），所以每次都量到 null，
      // 三条不变量全靠"找不到"来假红。跟着当前壳层走：.tp-content 是 ProLayout 的内容口，
      // .ant-layout-sider 是侧栏，.tp-fill-body 是页面声明「我吃满视口高度」的标记。
      const sc = document.querySelector(".tp-content");
      const sd = document.querySelector(".ant-layout-sider");
      return {
        docScroll: document.documentElement.scrollHeight,
        docScrollW: document.documentElement.scrollWidth,
        winH: innerHeight,
        winW: innerWidth,
        content: sc ? { sh: sc.scrollHeight, ch: sc.clientHeight } : null,
        sider: sd ? { sh: sd.scrollHeight, ch: sd.clientHeight } : null,
        // 只有显式声明满高的页面才受「页面不许滚」约束；工作台是仪表盘，本来就该随内容滚。
        fill: !!document.querySelector(".tp-fill-body"),
      };
    });
    const errs = errors.splice(0);
    baseline.push({ theme, page: name, ...m });
    console.log(JSON.stringify({ theme, page: name, ...m, errors: errs }));

    // ── 不变量（--check 断言；默认模式也打印，方便对照）──────────────────
    // ① 横向溢出：浮层/tooltip 越界时整页会多一条横向滚动条——列表页最容易被看出来。
    if (m.docScrollW > m.winW + 2) {
      failures.push(`${theme}/${name}: 页面横向溢出（${m.docScrollW} > ${m.winW}）——`
        + "多半是浮层或表格的保底宽度没被容器吃掉");
    }
    // ② 满高页面不许整页滚：这是这一轮 C3 一直在修的病——页面滚 + 面板也滚 = 双滚动条。
    //    仪表盘（工作台）没有 .tp-fill-body，本来就该随内容滚，不在这条规则里。
    if (m.fill && m.docScroll > m.winH + 2) {
      failures.push(`${theme}/${name}: 满高页面自身在滚（doc ${m.docScroll} > win ${m.winH}）`
        + "——内容区该吃满高度并把滚动留在自己身上");
    }
    // ③ 壳层在场：量不到说明页面挂在半路或换了布局，后面的读数都不可信。
    if (!m.content) failures.push(`${theme}/${name}: 找不到 .tp-content（壳层 class 丢了？）`);
    // ④ 页面异常
    for (const e of errs) failures.push(`${theme}/${name}: pageerror ${e}`);
  }
  await page.close();
}
await browser.close();

mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/layout.json`, JSON.stringify({
  capturedAt: new Date().toISOString(),
  viewport: { width: 1440, height: 900 },
  pages: baseline,
}, null, 2) + "\n");
console.log(`\n布局基线已写入 ${OUT}/layout.json（${baseline.length} 条）`);

if (CHECK) {
  if (failures.length) {
    console.error("\n不变量未通过：");
    for (const f of failures) console.error(" ✗ " + f);
    process.exit(1);
  }
  console.log("不变量全部通过：页面不滚、壳层在场、无页面异常");
}
await browser.close();