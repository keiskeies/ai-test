// 样式 token 契约（Batch 0，2026-12-08）：页面里只许用 token 圆角。
//
// 为什么要有：改版前页面里躺着 10 处裸圆角（7×6、3×8），而 8 根本不在阶梯
// （xs2/sm4/md5/lg6/xl10/xxl12/pill999）里——同一屏的代码块、图片框、页签条
// 各长一个圆角，肉眼说不上哪里不对，但就是「不像一套东西」。裸数字就是第二套阶梯。
//
// 判据读源码而不是 CSSOM（jsdom 没有布局引擎，圆角也不影响任何测试读数）。
// 豁免只有 token：`var(--tp-radius-*)`；另有 `50%` 一种（画正圆点，不是圆角档位，见 RAW_RADIUS 注释）。
// 要加新档就改 theme.ts 的 radius，不在这里开口子。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));
const PAGES = join(SRC, "pages");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (name.endsWith(".tsx") && !name.includes(".test.")) out.push(p);
  }
  return out;
}

/** 裸数字圆角：`borderRadius: 6`、`borderRadius: 8`，以及像素字符串 `borderRadius: "6px 0 0 6px"`。
 *  token 形式（var(--tp-radius-*)）不算；`50%` 是画正圆点（见 scenes.tsx 的 scene-run-dot），
 *  它表达的是「永远是个圆」，不是某一档圆角，故单独放行。 */
const RAW_RADIUS = /borderRadius:\s*(?:-?\d|["']\s*-?\d)/;
const CIRCLE_RADIUS = /borderRadius:\s*["']50%["']/;

export function scanRawRadius(files: Array<{ name: string; src: string }>): string[] {
  const hits: string[] = [];
  for (const f of files) {
    f.src.split("\n").forEach((line, i) => {
      if (RAW_RADIUS.test(line) && !CIRCLE_RADIUS.test(line)) hits.push(`${f.name}:${i + 1}: ${line.trim()}`);
    });
  }
  return hits;
}

describe("页面样式只许用 token", () => {
  const files = walk(PAGES).map((p) => ({ name: relative(SRC, p), src: readFileSync(p, "utf8") }));

  it("分母站得住：真的扫到了页面源码（空 glob 不许假绿）", () => {
    expect(files.length).toBeGreaterThan(20);
    expect(files.some((f) => f.src.includes("className="))).toBe(true);
  });

  it("pages/** 不许出现裸数字或像素字符串 borderRadius", () => {
    const hits = scanRawRadius(files);
    expect(hits, "这些行请改用 var(--tp-radius-*)" ).toEqual([]);
  });

  it("阳性对照：裸数字必须被抓到，token 形式必须放行", () => {
    const bad = scanRawRadius([
      { name: "fake.tsx", src: "<div style={{ borderRadius: 8 }} />" },
      { name: "fake2.tsx", src: "style={{borderRadius:6}}" },
      { name: "fake3.tsx", src: 'style={{ borderRadius: "6px 0 0 6px" }}' },
    ]);
    expect(bad).toHaveLength(3);
    const ok = scanRawRadius([
      { name: "ok.tsx", src: "style={{ borderRadius: \"var(--tp-radius-lg)\" }}" },
      { name: "ok2.tsx", src: "/* borderRadius: 6 写在注释里 */" },
      { name: "ok3.tsx", src: 'style={{ borderRadius: "50%" }}' },
    ]);
    // 注释里的示例也会被抓到——这正是有意的：要举例就用 token 写，别把裸数字留成可抄的样板。
    expect(ok).toHaveLength(1);
  });
});
