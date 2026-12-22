// styles.css 的 `--tp-*` 与 theme.ts 的 Token 必须同值——否则「改主题」只改到一半：
// React 侧（Canvas 描边、折线色、antd token）跟着新值走，纯 CSS 侧（骨架、Tag 色相、
// 呼吸光环）留在旧值上，同一个「运行中」在画布上出现两种蓝。这类漂移看不见：两处都
// 「有颜色」，只是不同色，e2e 也不看光环的色值。
//
// 不比对「我记得的 hex」，而是把 CSS 文件读进来当场抠值——和 shared/runVocab.test.ts
// 对着后端源码抠 pattern 是同一个路子。读不到文件就抛错，不 skip：跳过的契约测试等于没有契约。
//
// 2026-11-21 设计系统改版后的映射口径（本文件是唯一实现处，别在别处再抄一份）：
//   · tp.<group>.<k>        → --tp-<group>-<k>            （hex/rgba，按值比）
//   · tp.<group>.<sub>.<k>  → --tp-<group>-<sub>-<k>      （tag 组的三段色，按值比）
//   · tp.fontSize.<k>       → --tp-fs-<k>                 （fs 是样式表里的短名，见下）
//   · tp.radius.<k>         → --tp-radius-<k>             （数字 ↔ px，按像素比）
//   · tp.shadow.<k>         → --tp-shadow-<k>             （rgba 串，按值比）
//   · metrics.<camelCase>   → --tp-metric-<kebab-case>    （数字 ↔ px，按像素比）
// fontSize→fs 这条例外**必须有**：样式表里它出现在 .tp-text-* 的每一次字体声明旁，
// 写成 --tp-fontSize-sm 会让属性名比值还长；这里显式登记别名，比在样式表里迁就长名可读。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { metrics, tp, tpDark } from "./theme";

const HERE = dirname(fileURLToPath(import.meta.url));
const CSS = join(HERE, "styles.css");

const raw = (() => {
  try {
    return readFileSync(CSS, "utf8");
  } catch {
    throw new Error("读不到 styles.css：" + CSS + "（Token 漂移测试不能跳过）");
  }
})();

// 注释里提到某个 hex 不算「用了这个色」——本文件的历史说明就写着「此前这里是 #1677FF」。
const css = raw.replace(/\/\*[\s\S]*?\*\//g, "");

/**
 * 抠 `:root { … }`（浅色）块里声明的 CSS var：变量名 → 大写值。
 * 刻意**不**并深色块：深色的值本来就和 theme.ts 的浅色值不同（那正是它的职责），
 * 并进来只会让「同值」比对在每个深色覆盖项上假红。深色块的检查在下面单列一条。
 */
function cssVars(): Record<string, string> {
  // 浅色 var 分布在两个 :root 块里（骨架/色/尺寸一块，Tag 三段色一块）：逐个收、合并。
  const blocks = [...css.matchAll(/(:root(?:\[data-theme="dark"\])?)\s*\{([^}]*)\}/g)]
    .filter((b) => b[1] === ":root");
  if (blocks.length === 0) throw new Error("styles.css 里找不到浅色 `:root` 块——本例的抠法得同步改");
  const out: Record<string, string> = {};
  for (const b of blocks) {
    for (const m of b[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      out[m[1]] = m[2].trim().toUpperCase();
    }
  }
  return out;
}

const vars = cssVars();

/**
 * 抠深色块声明的变量：变量名 → 大写值。深色块只写要覆盖的项，所以它是 tpDark 的**子集**，
 * 比对方向与浅色不同（浅色要求「CSS 里每个变量都在 theme.ts 有同名 Token」）。
 */
function darkCssVars(): Record<string, string> {
  const block = [...css.matchAll(/:root\[data-theme="dark"\]\s*\{([^}]*)\}/g)];
  if (block.length === 0) throw new Error('styles.css 里找不到深色 `:root[data-theme="dark"]` 块');
  const out: Record<string, string> = {};
  for (const b of block) {
    for (const m of b[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim().toUpperCase();
  }
  return out;
}

/** theme.ts 的 token 展开成「CSS 变量名 → 期望值」。数字一律折成 px。 */
function expectedVars(from: typeof tp = tp): Record<string, string> {
  const out: Record<string, string> = {};
  const px = (v: number) => `${v}PX`;
  const put = (name: string, v: unknown) => {
    if (typeof v === "string") out[name] = v.toUpperCase();
    else if (typeof v === "number") out[name] = px(v);
  };
  const kebab = (k: string) => k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
  for (const [group, val] of Object.entries(from)) {
    if (typeof val === "string") { put(`--tp-${kebab(group)}`, val); continue; }
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (typeof v === "string" || typeof v === "number") {
        const alias = group === "fontSize" ? `fs` : group;
        // 键名一律转 kebab：borderHover → border-hover。样式表里不写驼峰是 CSS 惯例，
        // 这里做转换而不是让样式表迁就 TypeScript 的命名。
        put(`--tp-${alias}-${kebab(k)}`, v);
      } else if (v && typeof v === "object") {
        for (const [sub, sv] of Object.entries(v as Record<string, unknown>)) put(`--tp-${group}-${k}-${sub}`, sv);
      }
    }
  }
  for (const [k, v] of Object.entries(metrics)) {
    out[`--tp-metric-${k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}`] = px(v);
  }
  return out;
}

const expected = expectedVars(tp);
const darkExpected = expectedVars(tpDark);

/** theme.ts 的 hex 转成 `rgb(r g b)` 前缀，用来核对 keyframes 里的分量写法。 */
function rgbTriple(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
}

/** 不归 theme.ts 管、但**必须有别的门管**的变量：变量名 → 那道门。
 *
 *  为什么不干脆塞进 `metrics`：`expectedVars` 把数字一律折成 `PX`，而 z-index 在 CSS 里
 *  必须是无单位整数——`--tp-z-palette: 1100` 写成 `1100PX` 浏览器直接丢弃。浮层几何
 *  （球径/窗下限）也不是页面骨架尺寸，它们是 Pilot 浮窗自己的参数，改动要跟 JS 侧的
 *  `BALL_SIZE`/`MIN_W`/`MIN_H` 同步，那份同步由 `zLayer.contract.test.ts` 负责。
 *
 *  豁免不写成正则、写成逐名清单，并且下面有一条腿**去那道门里查这个名字还在不在**：
 *  否则「加个前缀豁免」会变成一条空白支票——新写的 `--tp-z-xxx` 既没 theme.ts 也没人管，
 *  两道门都绿。 */
const OWNED_ELSEWHERE: Record<string, string> = {
  "--tp-z-pilot-ball": "zLayer.contract.test.ts",
  "--tp-z-fullscreen": "zLayer.contract.test.ts",
  "--tp-z-anchor-mask": "zLayer.contract.test.ts",
  "--tp-z-anchor-menu": "zLayer.contract.test.ts",
  "--tp-z-palette": "zLayer.contract.test.ts",
  "--tp-z-pilot-win": "zLayer.contract.test.ts",
  "--tp-z-pilot-popup": "zLayer.contract.test.ts",
  "--tp-metric-ball-size": "zLayer.contract.test.ts",
  "--tp-metric-pilot-min-w": "zLayer.contract.test.ts",
  "--tp-metric-pilot-min-h": "zLayer.contract.test.ts",
};

describe("--tp-* CSS 变量 ↔ theme.ts Token", () => {
  it("每个在 :root 声明的 --tp-* 都能在 theme.ts 找到同值 Token（或点名由别道门管）", () => {
    const unknown = Object.keys(vars).filter((v) => !(v in expected) && !(v in OWNED_ELSEWHERE));
    expect(unknown, "styles.css 新增了没进 theme.ts、也没别道门认领的 --tp-* 变量").toEqual([]);
    const mismatched = Object.entries(vars)
      .filter(([k, v]) => k in expected && expected[k] !== v)
      .map(([k, v]) => `${k}: css=${v} theme=${expected[k]}`);
    expect(mismatched, "--tp-* 与 theme.ts 不同值").toEqual([]);
  });

  it("豁免不是空白支票：每个被让给别道门的变量，那道门真在断言它", () => {
    const gateSrc = (name: string): string => {
      try {
        return readFileSync(join(HERE, name), "utf8");
      } catch {
        throw new Error(`豁免指向的门读不到：${name}（豁免不能建在读不到的文件上）`);
      }
    };
    const orphan = Object.entries(OWNED_ELSEWHERE)
      .filter(([name, gate]) => !gateSrc(gate).includes(name))
      .map(([name, gate]) => `${name} 说归 ${gate}，但那道门里查不到这个名字`);
    expect(orphan, "豁免失效：没有第二道门认领").toEqual([]);
    // 反向：清单里不许躺着盘上已经不存在的变量（删了 CSS 声明却不划清单＝假装还有人在管）。
    const dead = Object.keys(OWNED_ELSEWHERE).filter((name) => !(name in vars));
    expect(dead, `清单里的变量在 styles.css 已不存在，来划掉：${dead.join(", ")}`).toEqual([]);
  });

  it("分母站得住：浅色变量覆盖到了骨架/色/尺寸三类（防止抠法脱钩后这条变假绿）", () => {
    // 抠法一旦和 styles.css 的写法脱钩，unknown 会是空数组、mismatched 也是空的——
    // 两条都绿而实际一个变量都没比到。这三条分别盯住「尺寸」「色」「圆角字号」。
    expect(vars["--tp-metric-topbar-h"], "尺寸类没抠到").toBe("44PX");
    expect(vars["--tp-text-1"], "中性色没抠到").toBeTruthy();
    expect(vars["--tp-radius-lg"], "圆角没抠到").toBeTruthy();
    expect(vars["--tp-tag-blue-bg"], "Tag 三段色没抠到").toBeTruthy();
  });

  it("深色块把中性色真的换掉了（不是浅色的一份拷贝）", () => {
    const dark = css.match(/:root\[data-theme="dark"\]\s*\{([^}]*)\}/);
    if (!dark) throw new Error("styles.css 里找不到深色 `:root[data-theme=\"dark\"]` 块");
    const v = (name: string) => {
      const m = dark[1].match(new RegExp(`${name}\\s*:\\s*([^;]+);`));
      return m ? m[1].trim().toUpperCase() : null;
    };
    expect(v("--tp-text-1")).not.toBe(tp.text[1].toUpperCase());
    expect(v("--tp-bg-layout")).not.toBe(tp.bg.layout.toUpperCase());
    expect(v("--tp-func-processing")).not.toBe(tp.func.processing.toUpperCase());
  });

  it("深色块的每个 --tp-* 都能在 tpDark 找到同值（两处各写一遍就会漂）", () => {
    // 浅色方向是「CSS ⊆ theme.ts」；深色是反过来的子集关系（深色块只写要覆盖的项）。
    // 2026-11-22 的实例：深色块把 --tp-primary-50..700 换成了反向梯度，tpDark.primary 却
    // 靠 ...tp 留着浅色那份——同一个 token 名在 CSS 里是深墨绿、在 React 内联里是浅米绿。
    const darkVars = darkCssVars();
    expect(Object.keys(darkVars).length, "深色块一个变量都没抠到，本条会假绿").toBeGreaterThan(20);
    const unknown = Object.entries(darkVars)
      .filter(([k]) => !(k in darkExpected))
      .map(([k, v]) => `${k}=${v}`);
    expect(unknown, "深色块新增了 tpDark 里没有的 --tp-*（深色覆盖项必须先进 theme.ts）").toEqual([]);
    const mismatched = Object.entries(darkVars)
      .filter(([k, v]) => k in darkExpected && darkExpected[k] !== v)
      .map(([k, v]) => `${k}: css=${v} tpDark=${darkExpected[k]}`);
    expect(mismatched, "styles.css 深色块与 tpDark 不同值").toEqual([]);
  });

  it("呼吸光环与 reduced-motion 描边都是 func.processing（同一个「运行中」不能两个蓝）", () => {
    expect(vars["--tp-func-processing"]).toBe(tp.func.processing.toUpperCase());
    // keyframes 不能直接引 var（box-shadow 的 spread + alpha 在旧 Safari 上不吞 var），
    // 所以那里是手写的 rgb() 分量——那就必须与 token 的分量一致。
    const breathe = css.match(/@keyframes tp-breathe\s*\{([\s\S]*?)\n\}/);
    if (!breathe) throw new Error("styles.css 里找不到 @keyframes tp-breathe——本例得同步改");
    const want = rgbTriple(tp.func.processing);
    const found = [...breathe[1].matchAll(/rgb\((\d+ \d+ \d+) \/ /g)].map((m) => m[1]);
    expect(found.length, "tp-breathe 里一个 rgb() 都没抠到").toBeGreaterThan(0);
    for (const triple of found) {
      expect(triple, "tp-breathe 的 rgb() 分量与 tp.func.processing 不一致").toBe(want);
    }
    // 静态描边走 var，改主题自动跟——这条是防止有人把它改回硬编码 hex。
    expect(css).toMatch(/\.tp-node-running\s*\{\s*animation:\s*none;\s*outline:\s*2px solid var\(--tp-func-processing\)/);
  });

  it("reduced-motion 使用真正的 0s；非零时长会让 rc-trigger 量到浮层旧位置", () => {
    const block = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/);
    if (!block) throw new Error("styles.css 里找不到 reduced-motion 块");
    expect(block[1]).toMatch(/transition-duration:\s*0s\s*!important/);
    expect(block[1]).toMatch(/animation-duration:\s*0s\s*!important/);
    expect(block[1]).toMatch(/transition-delay:\s*0s\s*!important/);
    expect(block[1]).toMatch(/animation-delay:\s*0s\s*!important/);
    expect(block[1]).not.toMatch(/(?:transition|animation)-duration:\s*0?\.\d+m?s/);
  });

  it("样式表里不留 antd 默认蓝 #1677FF（蓝图 §11.6 未批准该色）", () => {
    expect(css.toUpperCase()).not.toContain("#1677FF");
  });
});

describe("顶栏浮层命中契约（D317）", () => {
  // 用压平空白的原文而不是 CSSOM：jsdom 不解析 !important 与属性选择器，
  // 这里要钉的恰恰是「样式表真的写了这几行」，浏览器行为由 e2e 覆盖。
  const flat = raw.replace(/\s+/g, " ");

  it("message 四层里只有最内层提示气泡吃点击", () => {
    // 2026-11-25 实机：notice 宽 1050px、content 宽 104px。只给容器设 none 没用，
    // wrapper/notice 继承 auto 后照样吞掉顶栏点击（下拉一次都没打开）。
    expect(flat).toContain(".ant-message, .ant-message .ant-message-notice-wrapper, .ant-message .ant-message-notice { pointer-events: none !important; }");
    expect(flat).toContain(".ant-message .ant-message-notice-content { pointer-events: auto; }");
  });

  it("antd 浮层首帧钉成终态，但保留 animation 供 rc-motion 回收节点", () => {
    expect(flat).toContain('[class*="ant-"][class*="-appear"], [class*="ant-"][class*="-enter"] { opacity: 1 !important; transform: none !important; }');
    expect(flat).toContain('[class*="ant-"][class*="-leave"] { opacity: 0 !important; pointer-events: none !important; }');
    // animation:none 会让退场节点等不到 animationend，永久留在 DOM（实测 ghost）。
    expect(flat).not.toMatch(/\[class\*="ant-"\][^{}]*\{[^}]*animation:\s*none/);
  });
});