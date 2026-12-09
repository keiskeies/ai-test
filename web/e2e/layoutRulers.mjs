// 表格版式尺（从 layoutParity.spec.mjs 抽出，断言形状、自证纪律、读数表格式都留在那边的
// 头注里，这里是唯一实现）。
//
// 抽出后打过三次补丁（都有实测依据，见各自 docstring）：① positiveControl 改相对注入
// （定长注入在"本来就溢出"的页上数学上不可满足）；② measure 的 th/td 查询收进首表子树
// （document 级在多表页串味）；③ measure/positiveControl/sweep 增加可选 scope 前置限定
// （抽屉/弹窗 portal 在 body 末尾，页底表会抢走 first-match；默认行为逐字不变）。
// 所以这里不再声称"逐字未改"——搬家本身零行为变化那条验收已达成，之后的是修正，不是搬家。
//
// 为什么抽出来：§L39 还欠 23 张列表页的表尺，每张要先喂出让 rows>0 的种子。尺子内嵌在
// layoutParity.spec.mjs 里时，任何新页要量都得改那个文件——多个 agent 并行还债必撞。
// 抽成模块后：尺子一份，播种各写各的 spec。搬家本身必须零行为变化，
// 验收口径 = layoutParity.spec.mjs 搬家前后读数与 verdict 一字不差。
import { expect } from "@playwright/test";
import { APP } from "./frontLane.mjs";
import { parkBallAway } from "./helpers.mjs";

export const TIERS = [1680, 1440, 1280];

/**
 * 已知量注入：在当前滚动宽之上再撑 +300（目标宽 = clientWidth + before + 300），返回探针
 * 读到的位移。为什么不是定长 clientWidth+300（2026-12-10 实测修正）：表格**本来就在溢出**
 * 的页（如 /#/ui/elements @1440 实测 over=70），注入后 after=300、delta=300−before=230，
 * ≥250 的自证在数学上不可满足——真页病（over=70）会被这条误炸的自证挡住看不见。
 * 改成相对注入后 delta 恒 ≈300：尺子失明（scrollWidth 不跟）依旧 delta=0 判红，一条没放松。
 *
 * scope（可选，CSS 选择器）：把"第一个 .ant-table-content"的查找限定在该容器内。
 * 抽屉/弹窗 portal 到 document.body、排在 #root 之后（antd 默认 getContainer），
 * 不限定作用域时 first-match 永远落在页底那张表上——量出来的读数描述错了对象。
 * 不传 scope 时 querySelector 的表达式与原来逐字相同，行为零变化。
 */
export async function positiveControl(page, scope) {
  const P = scope ? scope + " " : "";
  return page.evaluate(([p]) => {
    const wrap = document.querySelector(p + ".ant-table-content");
    const table = wrap && wrap.querySelector("table");
    if (!wrap || !table) return null;
    const before = wrap.scrollWidth - wrap.clientWidth;
    const prev = table.style.width;
    const prevMin = table.style.minWidth;
    table.style.width = wrap.clientWidth + Math.max(0, before) + 300 + "px";
    table.style.minWidth = table.style.width;
    const after = wrap.scrollWidth - wrap.clientWidth;
    table.style.width = prev;
    table.style.minWidth = prevMin;
    return { before, after, delta: after - before };
  }, [P]);
}

/**
 * 一页的量测读数。cols 只数**首屏**可见的表头格（含勾选列与操作列）：
 * 判据是"左缘落在滚动容器可视区内"，滚动后才露出来的列不计入首屏。
 * scope（可选）同 positiveControl：抽屉/弹窗里的表要限定在弹层容器内找，
 * 否则 wrap 与工具栏两条尺的 first-match 都落在弹层底下的页面表上。
 */
export async function measure(page, scope) {
  const P = scope ? scope + " " : "";
  return page.evaluate(([p, sc]) => {
    const wrap = document.querySelector(p + ".ant-table-content");
    if (!wrap) return null;
    // 工具栏两条尺同样吃 scope（2026-12-10）：原来 bars 取 document 级——抽屉开着时
    // 页底列表的工具栏也在里面，barMax 读到的是"这一页最高的那条"，不是"要量的这张
    // 表所在弹层里的那条"；barCtl 的 first-match 同理会挂错容器。
    const root = sc ? document.querySelector(sc) : document;
    if (!root) return null;
    // 所有 th/td 查询收进 wrap 子树（2026-12-10 实测修正）：几何（over/firstScreen）从第一
    // 分钟起就是 wrap 口径，但 th/td 原来是 document 级——多表页串味。实证 /#/mock：
    // 服务表(5 头)+规则表(6 头)同时挂着，firstScreen 读成 11>8 判红，量的其实是两张表。
    // wrap 是 .ant-table-content，antd 的 thead/tbody 都在它里面，子树化即正确口径。
    const box = wrap.getBoundingClientRect();
    const heads = Array.from(wrap.querySelectorAll(".ant-table-thead th"))
      .map((th) => th.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
    const firstScreen = heads.filter((r) => r.left < box.right - 1).length;
    const rows = wrap.querySelectorAll(".ant-table-tbody tr.ant-table-row").length;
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
    for (const td of wrap.querySelectorAll(".ant-table-tbody td")) {
      const text = (td.textContent || "").replace(/\s+/g, "");
      if (text.length < 2) continue;
      if (lineCount(td) > text.length / 2) {
        stacked += 1;
        if (stackedSamples.length < 3) stackedSamples.push(text.slice(0, 12));
      }
    }
    let wrapped = 0;
    let wrappedLoose = 0;   // 只记录不判红：表头占两行（每行 ≥2 字）先留证据再裁
    for (const th of wrap.querySelectorAll(".ant-table-thead th")) {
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
    const host = Array.from(wrap.querySelectorAll(".ant-table-tbody td"))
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
    const bars = Array.from(root.querySelectorAll(BAR_SEL)).map((el) => {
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
    const barEl = root.querySelector(BAR_SEL);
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
  }, [P, scope]);
}

/** 读数表：绿的时候也要留证据（否则"全绿"与"没量"在日志里长得一样）。 */
export const READINGS = [];

export function dumpReadings(label) {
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

/** 每档跑完整套：先自证尺子（已知量注入），再逐页量。 */
export async function sweep(page, pages, label) {
  // finally 里出表：中途硬断言（分母空/尺子死）一抛，前面几页的量就白做了。
  // 第一版就是栽在这——api-cases 空表抛错，1680 档另外四页的读数一个字没留下。
  try {
    for (const width of TIERS) {
      await page.setViewportSize({ width, height: 900 });
      for (const item of pages) {
        await page.goto(APP + item.route);
        await parkBallAway(page);
        await expect(page.getByTestId(item.testId)).toBeVisible();
        // 页型不是" goto 就到位"的（Tab 里那张表、要带 query 的视图页）在这里挂一步。
        // 有了这个口子，Tab 形页面也走同一条 sweep，不用各写各的循环。
        if (item.prepare) await item.prepare(page);
        // 纪律 1：分母
        let m = await measure(page, item.scope);
        try {
          await expect
            .poll(async () => (await measure(page, item.scope))?.rows ?? 0, { timeout: 15_000 })
            .toBeGreaterThan(0);
          m = await measure(page, item.scope);
        } catch (e) {
          READINGS.push({ w: width, route: item.route, ...(m ?? {}), aborted: "rows=0" });
          throw e;
        }
        // 纪律 2：尺子自证（硬断言——尺子死了后面全不可信，必须停）
        // 先留读数再判红：失败信息里要能看见"量到了什么"，而不是只有一行断言差值。
        READINGS.push({ w: width, route: item.route, ...m });
        const ctl = await positiveControl(page, item.scope);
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
