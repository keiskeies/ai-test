// 卡内「表格 / 分组」分隔线的源码契约。
//
// 业主连着两轮都在说同一件事：环境管理页里「没有边框、看着歪歪扭扭」。
// 病灶不在页面代码，而在三处默认值都太淡：
//   ① antd Table 无外框，size=small 不给 tbody 行线；
//   ② 表头底 tableHead(#FAFBFB) 压在白卡上 1.04，等于没有带；
//   ③ 页签底线与分组顶线走 split(#EDF1F3)，1.05，肉眼看不见。
// 这三条属于「渲染出来才发现」的那类：jsdom 只看得到类名，看不到线。
// 所以跟 fillHeight / pageLayout 一样，对着 styles.css 的文本抠选择器。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const CSS = join(dirname(fileURLToPath(import.meta.url)), "styles.css");
const raw = (() => {
  try {
    return readFileSync(CSS, "utf8");
  } catch {
    throw new Error("读不到 styles.css：" + CSS + "（分隔线契约不能跳过）");
  }
})();
const css = raw.replace(/\/\*[\s\S]*?\*\//g, "");

/** 某个选择器的所有规则体（逗号选择器组拆开，避免 `.a,\n.b` 里第一个永远匹配不到）。 */
function bodies(selector: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const sel of m[1].split(",")) {
      if (sel.replace(/\s+/g, " ").trim() === selector) out.push(m[2]);
    }
  }
  return out;
}
function assertRule(selector: string, pattern: RegExp, why: string): void {
  const hit = bodies(selector).some((b) => pattern.test(b));
  expect(hit, why + "：styles.css 里 " + selector + " 缺 " + pattern).toBe(true);
}

/** 从某个主题的变量块取一个色值，与给定底色算对比度（「这条带看得见吗」这类硬门）。 */
function contrastIn(theme: "light" | "dark", varName: string, against: string): number {
  const root = theme === "light"
    ? css.slice(0, css.indexOf(':root[data-theme="dark"]'))
    : css.slice(css.indexOf(':root[data-theme="dark"]'));
  const m = root.match(new RegExp(varName + ":\\s*(#[0-9A-Fa-f]{6})"));
  if (!m) throw new Error("找不到" + (theme === "light" ? "浅色" : "深色") + "变量 " + varName);
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const [hi, lo] = [lum(m[1]), lum(against)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}
const lightContrast = (v: string, against: string) => contrastIn("light", v, against);
const darkContrast = (v: string, against: string) => contrastIn("dark", v, against);

describe("卡内表格与分组：线必须看得见", () => {
  it("键值表四边收口：外框 + 表头带 + 行线 + 表脚线", () => {
    // 没有这几条时，环境变量/公共请求头/Hosts 三组只剩一堆带框的输入框浮在白卡上，
    // 列与列的归属只能靠猜（业主截图原话：「这里面没个边框，看起来歪歪扭扭」）。
    assertRule(".tp-pair-table", /border:\s*1px solid var\(--tp-border\)/, "键值表没有外框");
    assertRule(".tp-pair-table", /border-radius:\s*var\(--tp-radius-lg\)/, "外框没有圆角，与卡内其它块不是一套");
    assertRule(".tp-pair-table .ant-table-thead > tr > th",
      /background:\s*var\(--tp-bg-table-head\)/, "表头带没走 tableHead，与列表表头两套读法");
    // 「有背景」不够，还得看得见：浅色 tableHead 曾是 #FAFBFB（对白 1.04），
    // 28 个列表页的表头全靠一条 1.10 的线撑着。这里直接量对比度，改回去会红。
    expect(lightContrast("--tp-bg-table-head", "#FFFFFF"), "tableHead 对白卡不足 1.08：表头带看不见")
      .toBeGreaterThanOrEqual(1.08);
    assertRule(".tp-pair-table .ant-table-tbody > tr > td",
      /border-bottom:\s*1px solid var\(--tp-split\)/, "数据行之间没有线，两行输入框会连成一片");
    assertRule(".tp-pair-table .ant-table-tbody > tr:last-child > td",
      /border-bottom:\s*0/, "最后一行还留着线，会和表脚的分隔线叠成双线");
    assertRule(".tp-pair-table .ant-table-footer",
      /border-top:\s*1px solid var\(--tp-split\)/, "「添加一行」直接挂在表体下面，没有分隔");
  });

  it("分组与页签的线走控件级，不走 split", () => {
    assertRule(".tp-formgroup", /border-top:\s*1px solid var\(--tp-border\)/,
      "分组顶线用 split(1.05) 等于没画，四组会读成一片连续的输入框");
    assertRule(".ant-tabs-top > .ant-tabs-nav::before",
      /border-bottom-color:\s*var\(--tp-border\)/, "页签底线太淡，页签名与下面的组标题之间没有边");
  });

  it("深色的「带」与「卡内分区」与浅色同档，不许比浅色更淡", () => {
    // 2026-12-05 全站扫描：深色 tableHead 曾是 #182026（对卡 1.05）、inset 是 #10161B（对卡 1.048），
    // 而浅色同一角色是 1.09。表现是「浅色看得出是一条带，深色看不出」——
    // 夜间那两张带（表头 / 卡头）和导航轨在截图里全是平的。这里按数值钉死两套同档。
    expect(darkContrast("--tp-bg-table-head", "#141B21"), "深色表头带对卡不足 1.08：夜间看不出是一条带")
      .toBeGreaterThanOrEqual(1.08);
    expect(darkContrast("--tp-bg-inset", "#141B21"), "深色卡内分区对卡不足 1.08：导航轨/分区在夜间消失")
      .toBeGreaterThanOrEqual(1.08);
    // 两栏页卡的边是模块级（borderStrong），一度被一条遗留规则压回控件级：
    // 结果 /api /files 等页偏淡，/plans /reviews /functional-cases 同一屏左右一淡一浓。
    assertRule(".tp-fill-side > .ant-card", /border-color:\s*var\(--tp-border-strong\)/,
      "两栏页的卡边退回控件级，与单卡页不是同一个浓度");
  });
});
