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

describe("卡内表格与分组：线必须看得见", () => {
  it("键值表四边收口：外框 + 表头带 + 行线 + 表脚线", () => {
    // 没有这几条时，环境变量/公共请求头/Hosts 三组只剩一堆带框的输入框浮在白卡上，
    // 列与列的归属只能靠猜（业主截图原话：「这里面没个边框，看起来歪歪扭扭」）。
    assertRule(".tp-pair-table", /border:\s*1px solid var\(--tp-border\)/, "键值表没有外框");
    assertRule(".tp-pair-table", /border-radius:\s*var\(--tp-radius-lg\)/, "外框没有圆角，与卡内其它块不是一套");
    assertRule(".tp-pair-table .ant-table-thead > tr > th",
      /background:\s*var\(--tp-bg-inset\)/, "表头带用了 tableHead（对白 1.04），等于没有带");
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
    assertRule(".tp-pagecard .ant-tabs-top > .ant-tabs-nav::before",
      /border-bottom-color:\s*var\(--tp-border\)/, "页签底线太淡，页签名与下面的组标题之间没有边");
  });
});
