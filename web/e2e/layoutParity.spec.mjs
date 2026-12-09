// 计划 §9.3「布局门禁（真浏览器）」的第一条腿。为什么必须是真浏览器：vitest 跑 jsdom，
// 没有排版引擎——列被挤爆、横向溢出、中文竖排在 jsdom 里全是绿的（AGENTS.md §6）。
//
// 尺子的纪律（每条都对应一次真的假绿，写在 ledger §L33/§L34 里的原话）：
// 1. **分母必须非空**：播种的是**具名项目**（探针按 name 取回同一条），且每页断言
//    `rows > 0`。空表下 auto 布局的列宽"看着全对"（D416：喂进一行备注就撑出 1668px），
//    所以 rows=0 时抛错，不许输出 over=0。
// 2. **每条尺都要注入已知量自证**，绿与"尺子失明"必须能分开：
//    · 溢出尺：把 table 撑到 clientWidth+300，要求读出 ≥250 的位移；
//    · 竖排尺：把某格真文本塞进 10px 宽 break-all 的盒子（必竖排），要求判据抓到；
//    · 列数尺：有行必有表头，`cols > 0`——否则 firstScreen=0 让"首屏 ≤8 列"白过。
//    · 工具栏尺：往工具栏容器追加 40px 子块，要求高度跳 ≥35——否则 bar=0
//      （那页没量到工具栏）与"工具栏只有一行"同形。这条只自证 + 记数，判红口径见文件末。
// 3. **溢出读的是滚动容器**：`.ant-table-content` 的 scrollWidth-clientWidth（插 2000px 进
//    <td> 时跳变的是它，td 自己恒 0）。文档级 scrollWidth 已有 overlays.spec.mjs:34 盯着，
//    这一条是净新增。
// 4. **判红按视口分档**：1024 档横向溢出有仓库既有先例（/settings/mcp 同档 over=198），
//    只有 ≥1280 记红；1024 只记数不判红（本文件不测 1024，见 TIERS）。
// 5. **行盒数按垂直中线聚类**：Range.getClientRects() 是「每个行内盒一块」，同格的
//    span/Tag/图标同处一行也给多块；前两版分别按 .length 与 top±2px 数，把基线 /#/api
//    在 1680 下报成 15 格、6 格竖排（实际全是单行）。见 measure() 里的 lineCount。
// 6. **读数表在 finally 里出**：中途硬断言一抛，前面几页的量就白做了——第一版
//    api-cases 空表抛错时，同档另外四页的读数一个字没留下。
import { expect, test } from "@playwright/test";
import { APP } from "./frontLane.mjs";
import { asUser, parkBallAway, seedProject } from "./helpers.mjs";

const TARGET = "http://127.0.0.1:9999";
const TIERS = [1680, 1440, 1280];

// 逐字抄 e2e/closeout.spec.mjs:20-23 的既有夹具：这条形状是被后端验过的。
// （自己按记忆编的 `{params, headers, asserts}` 直接 422——播种失败的分母等于没量。）
const REQ = {
  method: "GET", url: TARGET + "/order/1", body: { type: "none" },
  assertions: [{ type: "status_code", expected: 200 }],
};

/** 已知量注入：把 table 撑到滚动容器 clientWidth+300，返回探针读到的位移。 */
async function positiveControl(page) {
  return page.evaluate(() => {
    const wrap = document.querySelector(".ant-table-content");
    const table = wrap && wrap.querySelector("table");
    if (!wrap || !table) return null;
    const before = wrap.scrollWidth - wrap.clientWidth;
    const prev = table.style.width;
    table.style.width = wrap.clientWidth + 300 + "px";
    table.style.minWidth = table.style.width;
    const after = wrap.scrollWidth - wrap.clientWidth;
    table.style.width = prev;
    table.style.minWidth = "";
    return { before, after, delta: after - before };
  });
}

/**
 * 一页的量测读数。cols 只数**首屏**可见的表头格（含勾选列与操作列）：
 * 判据是"左缘落在滚动容器可视区内"，滚动后才露出来的列不计入首屏。
 */
async function measure(page) {
  return page.evaluate(() => {
    const wrap = document.querySelector(".ant-table-content");
    if (!wrap) return null;
    const box = wrap.getBoundingClientRect();
    const heads = Array.from(document.querySelectorAll(".ant-table-thead th"))
      .map((th) => th.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
    const firstScreen = heads.filter((r) => r.left < box.right - 1).length;
    const rows = document.querySelectorAll(".ant-table-tbody tr.ant-table-row").length;
    // 行盒数按**垂直中线**聚类，不是数 getClientRects() 的条数，也不能只按 top 去重：
    // Range 的矩形是「每个行内盒一块」，一个格子里两个相邻的 <span>/<Tag>/图标即使同处
    // 一行也会给出两块；图标与文字垂直居中，top 差可达 3–4px。同一行的中线相距 <8px，
    // 真换行时中线至少差一个行高（≈20px），8px 这条线分得开两种情况。
    // （历史：第一版直接 .length → 基线 /#/api 报 15 格竖排；第二版按 top±2 去重 → 仍报 6 格。）
    const lineCount = (node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const mids = [];
      for (const r of range.getClientRects()) {
        if (r.width === 0 || r.height === 0) continue;
        const mid = r.top + r.height / 2;
        if (!mids.some((m) => Math.abs(m - mid) < 8)) mids.push(mid);
      }
      return mids.length;
    };
    // 竖排判据（体与头同一条尺）：**每行平均不足 2 个字**。比值而不是绝对高度——
    // 行高受字号与 padding 影响，比值不受；阈值 2 的依据是"一格只塞得下一两个字"
    // 就是人眼里的竖排，与字号无关。样本随读数回传：只报"有 N 格"没法修。
    let stacked = 0;
    const stackedSamples = [];
    for (const td of document.querySelectorAll(".ant-table-tbody td")) {
      const text = (td.textContent || "").replace(/\s+/g, "");
      if (text.length < 2) continue;
      if (lineCount(td) > text.length / 2) {
        stacked += 1;
        if (stackedSamples.length < 3) stackedSamples.push(text.slice(0, 12));
      }
    }
    let wrapped = 0;
    let wrappedLoose = 0;   // 只记录不判红：表头占两行（每行 ≥2 字）先留证据再裁
    for (const th of document.querySelectorAll(".ant-table-thead th")) {
      const text = (th.textContent || "").replace(/\s+/g, "");
      if (text.length < 2) continue;
      const lines = lineCount(th);
      if (lines > text.length / 2) wrapped += 1;
      if (lines > 1) wrappedLoose += 1;
    }
    // 竖排尺自证（与 over 的 +300px 注入同一条纪律）：把某格的真文本挂进一个 10px 宽、
    // break-all 的盒子里——那就是"必竖排"的已知量。抓不到 = 尺子失明，stacked=0
    // 与"根本没这毛病"同形，不可信。
    let stackCtl = null;
    const host = Array.from(document.querySelectorAll(".ant-table-tbody td"))
      .find((t) => (t.textContent || "").replace(/\s+/g, "").length >= 6);
    if (host) {
      const text = (host.textContent || "").replace(/\s+/g, "");
      const box = document.createElement("div");
      box.setAttribute("style", "width:10px;word-break:break-all;white-space:normal;"
        + "position:absolute;left:-9999px;top:0;");
      box.textContent = text;
      host.appendChild(box);
      const lines = lineCount(box);
      box.remove();
      stackCtl = { chars: text.length, lines, detected: lines > text.length / 2 };
    }
    // §9.3 第四条「页签/工具栏不换行堆叠」。选择器取**两条**：传了 `toolbar` 的 ListPanel
    // 挂 `.tp-panel-toolbar`（ListPanel.tsx:33），走 ListToolbar 的页挂 `.tp-filterbar`
    // （shared/listToolbar/ListToolbar.tsx:554，data-testid=list-toolbar）。只认一条会让
    // 另一种页面 barMax=0，而 0 与"这页没工具栏"同形——那种页要单独列出来，不能混进"合规"里。
    // （这里刻意不写"共 N 页"：写死个数每加一页就烂一次，而上面那句判据本身是闭合的。）
    //
    // **为什么这里只记数不判红**（本仓自己的裁定压过计划里那句话的字面口径）：
    // `.tp-filterbar` 是 `flex-wrap: wrap`（styles.css:961），而且那一条注释写明了为什么
    // 必须允许换行——2026-11-26 实机：动作段 `0 0 auto` 配 nowrap 时按自然宽抢满一行，
    // 左段被压到 150px，关键词/优先级/版本/标签各占一行。**换行是那个 bug 的修法**，
    // 不是 bug。所以"工具栏永不换行"当红线会去禁止一个正确的设计。
    // 真正被硬判的是既有那条腿（layoutOptimization.spec.mjs:54）：基线页 1440 档工具栏
    // 高度 <56（一行）**且**打开高级搜索面板后工具栏与表格高度都不动——那才是
    // "堆叠把表格挤没"这个真回归的哨兵。这里补的是它没覆盖的部分：逐页、三档的**读数**，
    // 让"某页工具栏忽然涨到两行"在日志里看得见（一行的页在同一次运行里读数恒定，
    // 涨档就直接体现在读数表上——具体数值随在册页数变，所以不写进注释）。
    const BAR_SEL = ".tp-panel-toolbar, .tp-filterbar";
    const bars = Array.from(document.querySelectorAll(BAR_SEL)).map((el) => {
      const r = el.getBoundingClientRect();
      return { h: Math.round(r.height), w: Math.round(r.width) };
    });
    let barMax = 0;
    for (const b of bars) barMax = Math.max(barMax, b.h);
    // 尺子自证（与前两条尺同纪律）：注入一个 `width:100%` + `height:40px` 的子项。
    // 两种工具栏容器都会因此长高，但机制不同，都得说准：`.tp-filterbar` 是
    // `flex-wrap: wrap`（styles.css:961），100% 宽的项目**必然另起一行**；
    // `.tp-panel-toolbar` 是普通块（styles.css:1124，没开 flex），块级子项天然排在后面。
    // 两种都算"堆出第二行"，所以这一发验的是"真堆叠时这把尺看得见"，
    // 而不只是"尺子会读高度"。没有这一段，bar=69（一行）与 bar=0（那页根本没量到工具栏）
    // 在日志里同形，而"只记数"的门禁一旦尺子瞎了就永久静默。
    let barCtl = null;
    const barEl = document.querySelector(BAR_SEL);
    if (barEl) {
      const before = barEl.getBoundingClientRect().height;
      const filler = document.createElement("div");
      filler.setAttribute("style", "width:100%;height:40px;");
      barEl.appendChild(filler);
      const after = barEl.getBoundingClientRect().height;
      filler.remove();
      barCtl = {
        before: Math.round(before), after: Math.round(after),
        detected: after - before >= 35,
      };
    }
    return {
      over: wrap.scrollWidth - wrap.clientWidth,
      clientWidth: wrap.clientWidth,
      cols: heads.length,
      firstScreen,
      rows,
      stacked,
      stackedSamples,
      wrapped,
      wrappedLoose,
      stackCtl,
      bars,
      barMax,
      barCtl,
    };
  });
}

/** 每档跑完整套：先自证尺子（已知量注入），再逐页量。 */
const READINGS = [];

/** 读数表：绿的时候也要留证据（否则"全绿"与"没量"在日志里长得一样）。 */
function dumpReadings(label) {
  if (!READINGS.length) return;
  // 出完即清：READINGS 是**模块级**的，同一文件里第二条 test 接着往同一个数组里塞，
  // 不清会让每条 test 把前一条的读数原样重打一遍（第二条 test 落地时实测到 api-home
  // 出现 6 行 = 自己 3 行 × 两个 dump 点）。清完每次 dump 只打"这一段新量的"，
  // 而"中途硬断言抛了也不丢前面几页"仍然成立——dump 就挂在 finally 里。
  const rows = READINGS.splice(0, READINGS.length);
  const n = (v) => (v === undefined || v === null ? "-" : String(v));
  console.log("[layout-parity] " + label + "\n"
    + rows.map((r) => `  ${String(r.w).padEnd(5)} ${r.route.padEnd(22)}`
      + ` cols=${n(r.cols).padEnd(3)} first=${n(r.firstScreen).padEnd(3)}`
      + ` over=${n(r.over).padEnd(5)} rows=${n(r.rows).padEnd(3)}`
      + ` stacked=${n(r.stacked).padEnd(2)} wrapped=${n(r.wrapped).padEnd(2)}`
      + ` wrapLoose=${n(r.wrappedLoose)}`
      + ` bar=${r.barSkipped ? "-" : n(r.barMax)}`
      + (r.stackedSamples?.length ? ` 如[${r.stackedSamples.join("|")}]` : "")
      + (r.stackCtl ? ` 尺[塞${r.stackCtl.chars}字→${r.stackCtl.lines}行${r.stackCtl.detected ? "抓到" : "**瞎**"}]` : "")
      + (r.barCtl ? ` 条尺[${r.barCtl.before}→${r.barCtl.after}px${r.barCtl.detected ? "" : " **瞎**"}]`
        : r.barSkipped ? " 条尺[跳过：非列表页]" : "")
      + (r.aborted ? ` <-${r.aborted}` : "")).join("\n"));
}

async function sweep(page, pages, label) {
  // finally 里出表：中途硬断言（分母空/尺子死）一抛，前面几页的量就白做了。
  // 第一版就是栽在这——api-cases 空表抛错，1680 档另外四页的读数一个字没留下。
  try {
    for (const width of TIERS) {
      await page.setViewportSize({ width, height: 900 });
      for (const item of pages) {
        await page.goto(APP + item.route);
        await parkBallAway(page);
        await expect(page.getByTestId(item.testId)).toBeVisible();
        // 纪律 1：分母
        let m = await measure(page);
        try {
          await expect
            .poll(async () => (await measure(page))?.rows ?? 0, { timeout: 15_000 })
            .toBeGreaterThan(0);
          m = await measure(page);
        } catch (e) {
          READINGS.push({ w: width, route: item.route, ...(m ?? {}), aborted: "rows=0" });
          throw e;
        }
        // 纪律 2：尺子自证（硬断言——尺子死了后面全不可信，必须停）
        // 先留读数再判红：失败信息里要能看见"量到了什么"，而不是只有一行断言差值。
        READINGS.push({ w: width, route: item.route, ...m });
        const ctl = await positiveControl(page);
        expect(ctl, `${item.route} @${width} 没找到滚动容器，尺子失明`).not.toBeNull();
        expect(ctl.delta, `${item.route} @${width} 注入 +300 没被读出，over=0 不可信`)
          .toBeGreaterThanOrEqual(250);
        expect(m.stackCtl, `${item.route} @${width} 找不到 ≥6 字的格子，竖排尺没处自证`)
          .not.toBeNull();
        expect(m.stackCtl.detected,
          `${item.route} @${width} 把 ${m.stackCtl.chars} 个字塞进 10px 宽只量出 `
          + `${m.stackCtl.lines} 行——竖排尺失明，stacked=0 不可信`).toBe(true);
        // 列数尺自证：有行必有表头。cols=0 → firstScreen=0 → ≤8 白过，与"列数合规"同形。
        expect(m.cols, `${item.route} @${width} 一个表头都没量到，首屏列数尺失明`)
          .toBeGreaterThan(0);
        // 工具栏尺自证：追加 40px 子块必须让容器高度跳起来。量不到工具栏 = 这条尺没处挂，
        // 与"这页没有工具栏"要分开——所以 barMax=0 时这里直接停，而不是让它当"零行"绿过去。
        expect(m.barCtl, `${item.route} @${width} 页面里没有工具栏容器，第四条尺没处自证`)
          .not.toBeNull();
        expect(m.barCtl.detected,
          `${item.route} @${width} 塞 40px 只量出 ${m.barCtl.before}→${m.barCtl.after}px`
          + `——工具栏尺失明，bar=${m.barMax} 不可信`).toBe(true);
        const tag = `${item.route} @${width} ${item.name}`;
        // 软断言：一次跑完把所有违规一起列出来（硬断言会停在第一页，后面几页读数拿不到）
        await expect.soft(m.over, `${tag} 横向溢出 ${m.over}px（client=${m.clientWidth}）`).toBe(0);
        await expect.soft(m.firstScreen, `${tag} 首屏可见列 ${m.firstScreen} > 8`).toBeLessThanOrEqual(8);
        await expect.soft(m.stacked,
          `${tag} 有 ${m.stacked} 格文字竖排（如 ${m.stackedSamples.join(" | ")}）`).toBe(0);
        await expect.soft(m.wrapped,
          `${tag} 有 ${m.wrapped} 个表头竖排（每行不足 2 字；另有 ${m.wrappedLoose} 个占两行，只记不判）`).toBe(0);
      }
    }
  } finally {
    dumpReadings(label);
  }
}

const openStep = () => [{ id: "u1", type: "open", input: TARGET + "/healthz" }];

test("§9.3 本轮新建的列表页：三档视口零溢出、首屏 ≤8 列、无文字竖排", async ({ page }) => {
  test.setTimeout(300_000);
  const { token, projectId } = await seedProject(page, "g93-量测");
  const pid = (p) => "project_id=" + p;

  // 同步源：URL 过 SSRF 闸（import_services.py:51「先解析后连接」），
  // 公文字面量 IP 的既有先例是 backend/tests/test_d345_openapi_sync.py:78 用的 8.8.8.8。
  // 这里只播种不点「立即同步」——真拉取要公网，CI 里那是网络抖动不是版式信号。
  for (const path of ["a", "b", "c"]) {
    const r = await asUser(token, "post", "api-sync-sources", {
      data: { project_id: projectId, url: "https://8.8.8.8/" + path + "/openapi.json", source: "openapi3" },
    });
    expect(r.status).toBe(201);
  }
  // UI 套件 + 组内用例（徽标要有数，否则切片列全空）
  const suite = await asUser(token, "post", "ui-suites", {
    data: { project_id: projectId, name: "版式组" },
  });
  expect(suite.status).toBe(201);
  for (const n of ["甲", "乙", "丙"]) {
    expect((await asUser(token, "post", "ui-cases", {
      data: { project_id: projectId, name: "用例" + n, priority: "P2", steps: openStep(),
        suite_id: suite.body.id },
    })).status).toBe(201);
  }
  // 接口定义 + 用例（接口用例页跨接口平铺，靠 definition_id 挂）
  for (const n of ["下单", "退款", "查单"]) {
    const def = await asUser(token, "post", "api-definitions", {
      data: { project_id: projectId, name: "接口" + n, method: "GET", path: "/x/" + n, request: REQ },
    });
    expect(def.status).toBe(201);
    expect((await asUser(token, "post", "api-cases", {
      data: { project_id: projectId, definition_id: def.body.id, name: "用例" + n, priority: "P2" },
    })).status).toBe(201);
  }
  // 一份真跑到终态的 UI run = UI 报告页的一行（G06 读面是 run_record 投影）
  const cases = await asUser(token, "get", "ui-cases?" + pid(projectId) + "&size=10");
  expect((await asUser(token, "post", "ui-cases/" + cases.body.items[0].id + "/run", {
    data: { project_id: projectId },
  })).status).toBe(200);
  await expect
    .poll(async () => {
      const r = await asUser(token, "get", "ui-reports?" + pid(projectId) + "&size=50");
      return r.body.items.length;
    }, { timeout: 90_000 })
    .toBeGreaterThan(0);

  await sweep(page, [
    // 基线对照页（版式口径的来源 api.tsx）：本轮没改它，它红了说明谓词错而不是页面错
    { route: "/#/api", testId: "page-api", name: "基线 api" },
    { route: "/#/api-cases", testId: "page-api-cases", name: "接口用例" },
    { route: "/#/api-sync-sources", testId: "page-api-sync-sources", name: "同步源" },
    { route: "/#/ui/suites", testId: "page-ui-suites", name: "UI 套件" },
    { route: "/#/ui/reports", testId: "page-ui-reports", name: "UI 报告" },
  ], "本轮新表");

  // projects 是跨项目页：本轮播的那条 + seedProject 建的都算它的行。
  // 这一页单独量：它不在项目上下文里（AdminTable 的 project_id 谓词与上面几页不同源），
  // 也不进 sweep 的三档循环——跨项目列表的列数不随项目内数据变，一档够定住横向溢出。
  await page.setViewportSize({ width: 1680, height: 900 });
  await page.goto(APP + "/#/projects");
  await expect(page.getByTestId("page-projects")).toBeVisible();
  await expect.poll(async () => (await measure(page))?.rows ?? 0, { timeout: 15_000 })
    .toBeGreaterThan(0);
  const pm = await measure(page);
  expect(pm.rows, "项目页一行都没有，分母是空的").toBeGreaterThan(0);
  expect((await positiveControl(page)).delta, "项目页注入 +300 没被读出").toBeGreaterThanOrEqual(250);
  expect(pm.stackCtl?.detected, "项目页的竖排尺失明").toBe(true);
  expect(pm.over, `项目页横向溢出 ${pm.over}px`).toBe(0);
  expect(pm.firstScreen, `项目页首屏可见列 ${pm.firstScreen} > 8`).toBeLessThanOrEqual(8);
  expect(pm.stacked, `项目页有 ${pm.stacked} 格文字竖排（如 ${pm.stackedSamples.join(" | ")}）`).toBe(0);
  READINGS.push({ w: 1680, route: "/#/projects", ...pm });
  dumpReadings("跨项目页");
});

// 已知量注入是 sweep 内部每档每页都做的前置（失败信息单独一句「注入 +300 没被读出」），
// 所以这里不再单开一条对照腿：单独开一条只能证明"某一页的尺活着"，证明不了逐页活。
//
// 本轮实测读数（三档 × 五页 + 跨项目页，全绿）：over 恒 0；cols/firstScreen 上限 8。
// 1280 档基线 /#/api 的表头从 8 降到 6，是 shared/useNarrowColumns.ts 的窄屏收列
// （视觉规范 §5.9：≤1439 收起 2 个最低优先级列），不是列丢了量不到——同一档 rows 仍是 3。
// 跨项目页 /#/projects 有 1000 行数据仍 over=0、7 列。AGENTS.md §6 那条
// 「首屏可见列 ≤8」在这里是**实测成立**，不需要为基线页开特例。
//
// 第四条尺（工具栏堆叠）：**读数 bar 在 16 个「页×档」组合上恒 69px（一行）**，尺子自证
// 每次都从 69 跳到 109。它**不判红**，理由记在这儿免得日后有人来"补严"：
// `.tp-filterbar` 是刻意 `flex-wrap: wrap`（styles.css:961，2026-11-26 的实机结论——
// nowrap 时动作段按自然宽抢满一行、左段被压到 150px，筛选件反而各占一行），
// `Toolbar.tsx:16` 的两段分区同理是修法。把"永不换行"写成红线会去禁止正确的设计。
// 真哨兵是 layoutOptimization.spec.mjs:54（基线页 1440：一行 <56px + 展开面板后
// 工具栏与表格高度都不动）；这条腿补的是**逐页三档的可见读数**，让"某页忽然涨到两行"
// 在日志里看得见，而不是再多一条会误伤的硬阈值。
/**
 * §L36 点名的三页补齐：`/#/api-home`、`/#/workspaces` 进表尺，`/#/system/dashboard`
 * 走**非表**形状。为什么不能三页一起塞进 sweep()：
 *
 * - `api-home` 的「最近更新」是**窗口内更新过的接口定义**（home_services.py:198-205
 *   谓词 `ApiDefinition.updated_at >= since`，不是运行记录），所以播 api-definitions
 *   就有线；它自己就是项目内页，三档循环照跑。控制条原是裸 `<Space>`（不挂
 *   `.tp-filterbar`）⇒ 工具栏尺 barCtl=null 会被 sweep 的硬断言当场停，已改成
 *   FilterBar（左=统计窗口这个"看什么"、右=刷新这个动作，Toolbar.tsx:5-8 分区口径）。
 * - `workspaces` 是跨项目页（页头注：不套 ProjectGate），与 /#/projects 同一档裁定：
 *   列数不随项目内数据变，一档定住横向溢出即可。表在 Tabs 里，默认签「空间管理」
 *   就是那张 AdminTable（WorkspaceTab.tsx:216-227，ListPanel 挂 .tp-panel-toolbar）；
 *   destroyOnHidden 让每次 goto 回到默认签，所以"切签"这条依赖根本不存在。
 *   播种必须 POST /system/orgs → /system/workspaces，且 **org.code 有小写正则
 *   （OrgIn `_ORG_CODE`）+ 真唯一约束**（test_org_workspace_tables.py:49）⇒ 每轮唯一，
 *   否则第二跑撞 409，会被读成扫描器的 bug。
 * - `system/dashboard` 没有 `<Table>` 也没有工具条（systemDashboard.tsx:26-31 只挂一张卡）
 *   ⇒ 四条尺全无出处。它用**文档级横向溢出 + 关键读数在场**这条非表形状量，
 *   诚实口径（null→「未加载」）的逐格断言在 SystemDashboardTab.test.tsx:82-88，
 *   这里只补 jsdom 给不了的那一半：真视口下它到底有没有撑出滚动条。
 */
test("§9.3 补齐：接口首页三档 + 工作空间跨项目档 + 系统仪表盘非表形状", async ({ page }) => {
  test.setTimeout(240_000);
  const { token, projectId } = await seedProject(page, "g93-补齐");

  // 接口首页「最近更新」的分母：三条窗口内更新的接口定义（每轮新建，updated_at 恒为当下）
  for (const n of ["甲", "乙", "丙"]) {
    expect((await asUser(token, "post", "api-definitions", {
      data: { project_id: projectId, name: "首页接口" + n, method: "GET", path: "/h/" + n, request: REQ },
    })).status).toBe(201);
  }
  // 空间的分母：组织 → 空间（code 每轮唯一，见头注）
  const stamp = Date.now().toString(36).slice(-6);
  const org = await asUser(token, "post", "system/orgs", {
    data: { name: "版式组织" + stamp, code: "lay" + stamp },
  });
  expect(org.status, "建组织失败：code 规则见 OrgIn").toBe(201);
  const ws = await asUser(token, "post", "system/workspaces", {
    data: { org_id: org.body.id, name: "版式空间" + stamp },
  });
  expect(ws.status).toBe(201);

  await sweep(page, [
    { route: "/#/api-home", testId: "page-api-home", name: "接口首页" },
  ], "接口首页");

  // 跨项目页一档（与 /#/projects 同裁定）
  await page.setViewportSize({ width: 1680, height: 900 });
  await page.goto(APP + "/#/workspaces");
  await parkBallAway(page);
  await expect(page.getByTestId("page-system-workspaces")).toBeVisible();
  await expect.poll(async () => (await measure(page))?.rows ?? 0, { timeout: 15_000 })
    .toBeGreaterThan(0);
  const wm = await measure(page);
  expect(wm.rows, "空间页一行都没有，分母是空的").toBeGreaterThan(0);
  expect((await positiveControl(page)).delta, "空间页注入 +300 没被读出").toBeGreaterThanOrEqual(250);
  expect(wm.stackCtl?.detected, "空间页的竖排尺失明").toBe(true);
  expect(wm.cols, "空间页一个表头都没量到，列数尺失明").toBeGreaterThan(0);
  expect(wm.barCtl?.detected, "空间页的工具栏尺失明").toBe(true);
  expect(wm.over, `空间页横向溢出 ${wm.over}px`).toBe(0);
  expect(wm.firstScreen, `空间页首屏可见列 ${wm.firstScreen} > 8`).toBeLessThanOrEqual(8);
  expect(wm.stacked, `空间页有 ${wm.stacked} 格文字竖排`).toBe(0);
  READINGS.push({ w: 1680, route: "/#/workspaces", ...wm });

  // 系统仪表盘：非表形状。量文档级横向溢出（表尺的滚动容器在这里没有对应物）
  await page.goto(APP + "/#/system/dashboard");
  await parkBallAway(page);
  await expect(page.getByTestId("page-system-dashboard")).toBeVisible();
  await expect(page.getByTestId("system-dashboard-page")).toBeVisible();
  const dash = await page.evaluate(() => ({
    client: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
  }));
  expect(dash.scroll, `系统仪表盘撑出文档横向滚动：${dash.scroll} > ${dash.client}`)
    .toBeLessThanOrEqual(dash.client);
  dumpReadings("补齐页");

  // 收自己的数据：e2e 库常驻（本文件只 alembic upgrade head、不 wipe），组织/空间是
  // 平台级表——不清就是每跑一次长一行，`/#/workspaces` 与组织页的"空间列表"无界变长，
  // 和 D387 卡墙那次一模一样（见 globalSetup.mjs:11-13）。删除前置都是空的（新建空间
  // 不挂项目 ⇒ workspace_delete 的 pc>0 闸不会响；org_delete 同形）。
  expect((await asUser(token, "post", "system/workspaces/delete", {
    data: { workspace_id: ws.body.id },
  })).ok, "空间没删掉，下跑会多一行").toBe(true);
  expect((await asUser(token, "post", "system/orgs/delete", {
    data: { org_id: org.body.id },
  })).ok, "组织没删掉，下跑会多一行").toBe(true);
});

/**
 * workbench 待办页（`/#/workbench/todo`）：表尺三条照跑，**工具栏尺显式跳过**。
 * 为什么这里允许跳过而 sweep() 里要硬停：sweep 的 `barCtl` 硬断言钉的是
 * 「列表页该有工具栏」（传 toolbar 的 ListPanel 与走 ListToolbar 的页两条线都挂得上），
 * 而这一页的操作面是 Tabs（workbenchTodo.tsx:94，两桶切换不是筛选件）。对非列表页硬判 bar
 * 就是拿列表页的尺量别的东西。跳过必须留痕（读数表 `bar=-` + `条尺[跳过：非列表页]`），
 * 否则"跳过了"与"尺子瞎了"在日志里同形。
 *
 * 分母靠真谓词喂，不走 `insertRunDirect`：`exec_todo_src`（todo_queries.py:27-47）要的是
 * 「计划挂功能用例 + executor_id = 我 + 该 link 还没有任何执行记录」，运行记录压根不是它的
 * 输入。所以播种是 functional-case → plan → case-links → case-links/assign 四步 HTTP，
 * 第三条腿由新建关联天然满足（新 link 不可能已有 PlanFunctionalExec）。
 */
test("§9.3 workbench 待办：三档表尺（工具栏尺按页型显式跳过并留痕）", async ({ page }) => {
  test.setTimeout(180_000);
  const { token, projectId } = await seedProject(page, "g93-待办");
  const me = await asUser(token, "get", "auth/me");
  expect(me.ok, "拿不到自己的 user_id 就没法指派执行人").toBe(true);

  // 名字都要 ≥6 字：竖排尺的自证要在真格子里塞字（stackCtl=null 时它没处挂）
  const tag = Date.now().toString(36).slice(-6);
  const fc = await asUser(token, "post", "functional-cases", {
    data: { project_id: projectId, name: "待办用例甲乙丙" + tag, priority: "P2" },
  });
  expect(fc.status).toBe(201);
  const plan = await asUser(token, "post", "plans", {
    data: { project_id: projectId, name: "待办计划丁戊己" + tag },
  });
  expect(plan.status, "同项目重名会 409，所以名字带时间戳").toBe(201);
  const link = await asUser(token, "post", `plans/${plan.body.id}/case-links`, {
    data: { project_id: projectId, plan_id: plan.body.id,
      subject_type: "functional_case", subject_id: fc.body.id },
  });
  expect(link.status).toBe(201);
  const assign = await asUser(token, "post", `plans/${plan.body.id}/case-links/assign`, {
    data: { project_id: projectId, plan_id: plan.body.id,
      link_ids: [link.body.id], executor_id: me.body.id },
  });
  expect(assign.ok, "指派失败：执行人必须是本项目成员（_check_executor）").toBe(true);

  for (const width of TIERS) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(APP + "/#/workbench/todo");
    await parkBallAway(page);
    await expect(page.getByTestId("page-wb-todos")).toBeVisible();
    await expect.poll(async () => (await measure(page))?.rows ?? 0, { timeout: 15_000 })
      .toBeGreaterThan(0);
    const m = await measure(page);
    READINGS.push({ w: width, route: "/#/workbench/todo", ...m, barSkipped: true });
    const tag2 = `/#/workbench/todo @${width}`;
    const ctl = await positiveControl(page);
    expect(ctl, `${tag2} 没找到滚动容器，尺子失明`).not.toBeNull();
    expect(ctl.delta, `${tag2} 注入 +300 没被读出，over=0 不可信`).toBeGreaterThanOrEqual(250);
    expect(m.stackCtl?.detected, `${tag2} 竖排尺失明`).toBe(true);
    expect(m.cols, `${tag2} 一个表头都没量到，列数尺失明`).toBeGreaterThan(0);
    expect(m.over, `${tag2} 横向溢出 ${m.over}px`).toBe(0);
    expect(m.firstScreen, `${tag2} 首屏可见列 ${m.firstScreen} > 8`).toBeLessThanOrEqual(8);
    expect(m.stacked, `${tag2} 有 ${m.stacked} 格文字竖排（如 ${m.stackedSamples.join(" | ")}）`).toBe(0);
  }
  dumpReadings("待办页（bar 按页型跳过）");
});
