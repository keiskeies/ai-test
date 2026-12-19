// 浮层层级与浮窗尺寸的同源契约（D418，2026-12-07）。
//
// 钉两件本仓真出过事的事：
//  1) **层级**：`.tpf-ball` 曾写 `z-index: 1190`，高于 antd Dropdown 的 1050，右下角的球
//     压在行 `⋯` 菜单项上把点击吃掉（`e2e/notifyChannel.spec.mjs` 的 `parkBallAway()` 就是
//     为绕它写的）。散着写裸数没人能看出撞车，所以层级集中成 `--tp-z-*` 一张表，并且
//     **表里的数必须由 antd 自己的常量推导**——本文件直接从 node_modules 抠 antd 源码，
//     不把我记住的 1050 当真理（同 `shared/subjectVocab.contract.test.ts` 的抠法）。
//  2) **尺寸**：CSS 的 `.tpf-ball` 宽高 / `.tpf-win` 的 min-* 与 TS 侧夹取数学用的
//     `BALL_SIZE` / `MIN_W` / `MIN_H` 必须同值。JS 按 46 算吸附、CSS 画 52 的球，就会出现
//     「JS 以为在屏内、实际出屏」；注释说「同源」不算证，这里逐字比。
//
// jsdom 不排表也不套 CSS，所以全部从源码断言（读不到就抛，不 skip）。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { MIN_H, MIN_W } from "./agent/store";
import { BALL_SIZE } from "./agent/float/useDragBall";
import { BAR_H } from "./agent/float/useDragWindow";

const SRC = dirname(fileURLToPath(import.meta.url));
const read = (p: string): string => {
  const abs = join(SRC, p);
  try {
    return readFileSync(abs, "utf8");
  } catch {
    // 读不到就是门该红：静默返回空串会让下面所有断言退化成「0 == 0」的假绿。
    throw new Error(`契约读不到文件：${abs}`);
  }
};

// ── 尺子：CSS 自定义属性 / 单条规则的声明块 ─────────────────────────────
/** 去掉块注释与行注释。**必须先剥**：注释里写的「position: fixed」会让规则扫描器误报。
 *  注释里出现的数字也不会再被 token 解析器当成值读到。 */
const stripComments = (css: string): string =>
  css.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");

const CSS = read("styles.css");

/** 取一个 CSS 自定义属性的**数值**（px 会被剥掉）。取不到就抛——见上面的假绿理由。
 *  单位写成 `(?:px)?` 而不是 `px?`：后者那个 `?` 只管 `x`，等于**强制要 p**，
 *  于是 `z-index: 900` 这种无单位令牌一律解析失败（第一版就踩了，靠"抛错"才没变成假绿）。 */
function cssNum(name: string): number {
  const m = new RegExp(`--${name.replace(/^--/, "")}\\s*:\\s*(-?[\\d.]+)(?:px)?\\s*[;}]`).exec(CSS);
  if (!m) throw new Error(`styles.css 里没有数值令牌 --${name.replace(/^--/, "")}`);
  return Number(m[1]);
}

/** 取某个选择器那条规则的声明块文本（只取第一条命中，本仓选择器不重复定义）。 */
function ruleBody(selector: string): string {
  const at = CSS.indexOf(selector + " {");
  if (at < 0) throw new Error(`styles.css 里找不到规则 ${selector}`);
  const end = CSS.indexOf("}", at);
  return CSS.slice(at, end);
}

// ── 尺子：antd 的真常量（不靠记忆）────────────────────────────────────
/** 抠 `名字: 数字` 形式的常量；抠不到抛错。 */
function numConst(src: string, name: string, label: string): number {
  const m = new RegExp(`${name}\\s*[:=]\\s*(\\d+)`).exec(src);
  if (!m) throw new Error(`${label} 里抠不到常量 ${name}`);
  return Number(m[1]);
}
const ANTD_SEED = read("../node_modules/antd/es/theme/themes/seed.js");
const ANTD_USE_Z = read("../node_modules/antd/es/_util/hooks/useZIndex.js");
const ANTD_DROPDOWN = read("../node_modules/antd/es/dropdown/style/index.js");
const POPUP_BASE = numConst(ANTD_SEED, "zIndexPopupBase", "antd seed.js");
const CONTAINER_OFFSET = numConst(ANTD_USE_Z, "CONTAINER_OFFSET", "antd useZIndex.js");
const CONTAINER_MAX_COUNT = numConst(ANTD_USE_Z, "CONTAINER_OFFSET_MAX_COUNT", "antd useZIndex.js");
const DROPDOWN_OFFSET = (() => {
  const m = /zIndexPopup:\s*token\.zIndexPopupBase\s+\+\s+(\d+)/.exec(ANTD_DROPDOWN);
  if (!m) throw new Error("antd dropdown/style/index.js 里抠不到 zIndexPopup 偏移");
  return Number(m[1]);
})();
/** antd 给自定义 z-index 画的开发告警上限：超过它就报「你可能压住了 antd 弹层」。 */
const ANTD_CEILING = POPUP_BASE + CONTAINER_OFFSET * (CONTAINER_MAX_COUNT + 1);

const Z = {
  ball: cssNum("--tp-z-pilot-ball"),
  fullscreen: cssNum("--tp-z-fullscreen"),
  anchorMask: cssNum("--tp-z-anchor-mask"),
  anchorMenu: cssNum("--tp-z-anchor-menu"),
  palette: cssNum("--tp-z-palette"),
  pilotWin: cssNum("--tp-z-pilot-win"),
  pilotPopup: cssNum("--tp-z-pilot-popup"),
};

describe("浮层层级表：数值由 antd 自身常量推导，不是拍出来的裸数", () => {
  it("尺子自证：抠不到就抛，退化成空集合等于恒绿", () => {
    expect(() => cssNum("--tp-z-__nope__")).toThrow();
    expect(() => ruleBody(".tpf-__nope__")).toThrow();
    expect(() => numConst(ANTD_SEED, "zIndexPopupBase__nope__", "seed")).toThrow();
    // 阳性对照：同一把尺子读四条已知常量，分母与本轮实读一致（antd 5.29.3）。
    expect(POPUP_BASE).toBe(1000);
    expect(CONTAINER_OFFSET).toBe(100);
    expect(DROPDOWN_OFFSET).toBe(50);
    expect(ANTD_CEILING).toBe(POPUP_BASE + CONTAINER_OFFSET * (CONTAINER_MAX_COUNT + 1));
    // 阳性对照：两种令牌形状各读一次真盘——带 px 的与无单位的。
    // 少读任一种，解析器就可能只对一半的表有效（`px?` 那个坑就是这么漏的）。
    expect(cssNum("--tp-metric-ball-size")).toBe(46);
    expect(cssNum("--tp-z-pilot-ball")).toBe(900);
  });

  it("悬浮球 = 基准带下沿整降一档：高于内容、低于 antd 一切弹层", () => {
    // 这一条是「球压住行 ⋯ 菜单」那个真实缺陷的根修口径。**整档**递减而不是随手 -1：
    // antd 的弹层按 CONTAINER_OFFSET 成档排（base + n·100），按档取数才不会被将来
    // 新增的某一层恰好 +1 撞上。
    expect(Z.ball).toBe(POPUP_BASE - CONTAINER_OFFSET);
    expect(Z.ball).toBeLessThan(POPUP_BASE);
  });

  it("页内全屏盖住内容与悬浮球，但不压 antd 弹层（全屏里的 Select 下拉仍可点）", () => {
    expect(Z.fullscreen).toBeGreaterThan(Z.ball);
    expect(Z.fullscreen).toBeLessThan(POPUP_BASE);
    expect(read("scene/SceneEditor.tsx")).toContain("var(--tp-z-fullscreen)");
  });

  it("自绘锚点菜单与 antd Dropdown 同档，遮罩紧贴其下", () => {
    expect(Z.anchorMenu).toBe(POPUP_BASE + DROPDOWN_OFFSET);
    expect(Z.anchorMask).toBe(Z.anchorMenu - 1);
  });

  it("自有浮层落在弹层带之上、antd 告警上限之下，且窗内下拉压得住窗", () => {
    expect(Z.palette).toBeGreaterThan(Z.anchorMenu);
    expect(Z.pilotWin).toBeGreaterThan(Z.palette);
    expect(Z.pilotPopup).toBeGreaterThan(Z.pilotWin);
    expect(Z.pilotPopup).toBeLessThan(ANTD_CEILING);
    // 相邻两档不许重叠也没必要留大缝：靠 50/100 的档位间距即可。
    expect(Z.pilotPopup - Z.pilotWin).toBeLessThan(CONTAINER_OFFSET);
  });

  it("消费点确实从表里取数：球/窗/弹层/命令面板都不留裸数", () => {
    const users: Array<[string, string, number]> = [
      [".tpf-ball", "--tp-z-pilot-ball", Z.ball],
      [".tp-anchor-menu-mask", "--tp-z-anchor-mask", Z.anchorMask],
      [".tp-anchor-menu", "--tp-z-anchor-menu", Z.anchorMenu],
      [".tpf-win", "--tp-z-pilot-win", Z.pilotWin],
      [".tpf-popup", "--tp-z-pilot-popup", Z.pilotPopup],
    ];
    for (const [sel, token] of users) {
      const body = ruleBody(sel);
      expect(body.includes(`z-index: var(${token})`), `${sel} 的 z-index 没走 ${token}`).toBe(true);
      // 同行再留一个裸数就是「两个真源」，CSS 后写的赢，令牌变成假话。
      expect(/z-index:\s*\d/.test(body), `${sel} 的 z-index 仍有裸数值`).toBe(false);
    }
    // 命令面板是内联 style，只能断言它引用令牌名。
    expect(read("components/CommandPalette.tsx")).toContain("var(--tp-z-palette)");
  });
});

describe("浮窗尺寸：CSS 影子与 TS 夹取常量同值", () => {
  it("球径 = BALL_SIZE；窗下限 = MIN_W/MIN_H；标题栏高 = BAR_H", () => {
    expect(cssNum("--tp-metric-ball-size")).toBe(BALL_SIZE);
    expect(cssNum("--tp-metric-pilot-min-w")).toBe(MIN_W);
    expect(cssNum("--tp-metric-pilot-min-h")).toBe(MIN_H);
    // BAR_H 是纵轴降级态「还能不能抓回窗」的判据，必须与 .tpf-bar 实际高度一致。
    expect(ruleBody(".tpf-bar")).toContain(`height: ${BAR_H}px`);
  });

  it("消费点用 var()：改一处常量不会只改一半", () => {
    const ball = ruleBody(".tpf-ball");
    expect(ball).toContain("width: var(--tp-metric-ball-size)");
    expect(ball).toContain("height: var(--tp-metric-ball-size)");
    const win = ruleBody(".tpf-win");
    expect(win).toContain("min-width: var(--tp-metric-pilot-min-w)");
    expect(win).toContain("min-height: var(--tp-metric-pilot-min-h)");
  });
});

// ── 裸数扫描：position: fixed 的浮层不许再自带数字 z-index ──────────────
// 口径（分母＝**去注释后的整份 CSS** 的每一条规则 + src 下**每个 .tsx/.ts** 的内联 style，
// 不是「我挑的几个页面」）：
//  · CSS：一条规则同时含 `position: fixed` 与数字 `z-index:` ⇒ 违规；
//  · TSX：`position: "fixed"` 之后、该 style 对象结束（第一个 `}}`）之前出现数字 `zIndex:` ⇒ 违规。
// TSX 侧只覆盖「内联同一对象里」的 z-index：把 z-index 拆到别处赋值的写法扫不出来，
// 这条局限写在这而不是假装全覆盖。
const fixedNumericInCss = (css: string): number =>
  stripComments(css)
    .split("}")
    .filter((blk) => /position:\s*fixed/.test(blk) && /z-index:\s*-?\d+\s*[;}]/.test(blk)).length;

const fixedNumericInTs = (src: string): number => {
  let hits = 0;
  const re = /position:\s*["']fixed["']/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const tail = src.slice(m.index);
    const objEnd = tail.indexOf("}}");
    const window_ = objEnd < 0 ? tail : tail.slice(0, objEnd);
    if (/zIndex:\s*-?\d+/.test(window_)) hits += 1;
  }
  return hits;
};

const listSources = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) {
      if (name === "node_modules" || name === "dist") continue;
      listSources(abs, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.(ts|tsx)$/.test(name)) {
      out.push(abs);
    }
  }
  return out;
};

// 已知的存量债：报告详情的截图灯箱还写着 `zIndex: 1000`（与 antd Drawer 同档，会互相压）。
// **棘轮而不是豁免**：数量钉死为 1，且这里点的文件必须还含有裸数——谁修好了它，本条就红，
// 逼着删掉这一行；想新增一处同样红。
const RAW_FIXED_OVERLAYS: Array<[string, number]> = [["pages/reportDetail.tsx", 1]];

describe("全站 fixed 浮层的 z-index 只许从层级表取（棘轮，存量债点名）", () => {
  it("尺子自证：植入的违规样本必须被抓到（0 发现才有意义）", () => {
    const cssSample = ".a { position: fixed; inset: 0; z-index: 1000; }\n";
    const okSample = ".b { position: fixed; inset: 0; z-index: var(--tp-z-palette); }\n";
    expect(fixedNumericInCss(cssSample)).toBe(1);
    expect(fixedNumericInCss(okSample)).toBe(0);
    // 注释里提一句「position: fixed」不算违规——证明剥注释这一步真的在跑。
    expect(fixedNumericInCss("/* position: fixed */ .c { z-index: 5; }\n")).toBe(0);
    expect(fixedNumericInTs('style={{ position: "fixed", inset: 0, zIndex: 1000 }}')).toBe(1);
    expect(fixedNumericInTs('style={{ position: "fixed", zIndex: "var(--tp-z-palette)" }}')).toBe(0);
    // 阳性对照的对照：absolute 定位的小层不参与（表头 sticky、画布角标那些）。
    expect(fixedNumericInTs('style={{ position: "absolute", zIndex: 4 }}')).toBe(0);
  });

  it("CSS 侧零违规：整份 styles.css 里 fixed 规则一律走令牌", () => {
    expect(fixedNumericInCss(CSS)).toBe(0);
  });

  it("TS/TSX 侧命中数与点名表逐条一致（新增或修好都会红）", () => {
    const hits = new Map<string, number>();
    for (const abs of listSources(SRC)) {
      const n = fixedNumericInTs(readFileSync(abs, "utf8"));
      if (n > 0) hits.set(abs.slice(SRC.length + 1).replace(/\\/g, "/"), n);
    }
    expect([...hits.entries()].sort()).toEqual(
      [...RAW_FIXED_OVERLAYS].sort().map(([f, n]) => [f, n]),
    );
    // 点名表非空 = 本条此刻仍在还债；还清后请把这一行与上面那张表一起删掉。
    expect(RAW_FIXED_OVERLAYS.reduce((s, [, n]) => s + n, 0)).toBe(1);
  });
});
