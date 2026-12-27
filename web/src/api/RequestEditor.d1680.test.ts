// D1680：请求参数页签 1024 两行折行（不是叠成「…」）。
// jsdom 没有排版引擎，这里按 pages/api.outerTabs.test.tsx:370 的路子抠 styles.css 文本：
// 1024 实测 nav 456 / wrap 410 / list 668，页签被 antd 折进「…」；1240 时 nav 672 刚好排得下，
// 1210 已折。断点取 1240。真浏览器量测：1024 两行、nav 高 68、8 个页签全在视口内，docSW=docCW=1024。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const cssPath = join(dirname(fileURLToPath(import.meta.url)), "..", "styles.css");
const css = readFileSync(cssPath, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const PREFIX = ".tp-request-editor > .ant-tabs > .ant-tabs-nav";

function bodies(selector: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const s of m[1].split(",")) if (s.replace(/\s+/g, " ").trim() === selector) out.push(m[2]);
  }
  return out;
}

describe("D1680 请求参数页签窄屏折行", () => {
  it("≤1240：页签列表换行，「…」与 ink-bar 关掉，活动页签改挂 inset 下划线", () => {
    expect(bodies(PREFIX + " .ant-tabs-nav-list").join()).toContain("flex-wrap: wrap");
    expect(bodies(PREFIX + " .ant-tabs-nav-wrap").join()).toContain("overflow: visible");
    expect(bodies(PREFIX + " .ant-tabs-nav-operations").join()).toContain("display: none");
    expect(bodies(PREFIX + " .ant-tabs-ink-bar").join()).toContain("display: none");
    expect(bodies(PREFIX + " .ant-tabs-tab.ant-tabs-tab-active").join()).toContain("box-shadow");
  });
  it("这些规则只在 @media (max-width: 1240px) 之后：1440/1280 的单行版式不动", () => {
    const media = css.indexOf("@media (max-width: 1240px)");
    expect(media).toBeGreaterThan(-1);
    expect(css.indexOf(PREFIX)).toBeGreaterThan(media);
    expect(css.slice(0, media)).not.toContain(PREFIX);
  });
});