// 波纹残留的源码契约。
//
// 病灶不在按钮/复选框本身，而在主题：token.motion = false 把动画时长归零，antd 的 wave
// 是**自己往控件里 append 一个 div，再等 CSS animationend 把它清掉**——时长归零后事件
// 永不触发，清理回调也就永不执行。于是每点一次就永久留一个 30×30 的实心方块：
// 暗色下取 currentColor（正文色 #E9EEF2），复选框上像多了块白底板；绿主按钮上则是比底
// 更浅的 #6FD3AC 内环。两处都被误读成「选中态变大了 / 边框出了问题」。
//
// 修法是整体关掉 wave（ConfigProvider wave={{ disabled: true }}），不是再补一条 CSS 去隐藏
// 残留节点——CSS 只能藏住看得见的那次，节点还在长、内存与点击热区都还在。
//
// 这条测试因此盯两件事：
//   ① token.motion 仍是 false（关 wave 的前提，也是全站浮层不做帧动画的依据）；
//   ② 每一个 <ConfigProvider> 都显式关掉 wave —— 将来新增第三个入口（分享页、探针页、
//      独立弹窗宿主）时忘了关，就是同一个 bug 换一扇门进来。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)));
const ROOT = join(SRC, "..");

const read = (p: string) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    throw new Error("读不到 " + p + "（波纹契约不能跳过）");
  }
};

/** src 下所有非测试 tsx。 */
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".tsx") && !name.includes(".test.")) out.push(p);
  }
  return out;
}

/**
 * 取出 `<ConfigProvider ...>` 的完整开始标签。
 * 不用 `/<ConfigProvider[^>]*>/`：属性里写了 `() => x` 或 `a > b` 时会被提前截断，
 * 截断点之后恰好是 wave 的话，断言就会误判成「没关」。这里按大括号深度扫到真正的 `>`。
 */
function startTags(raw: string, name: string): string[] {
  const tags: string[] = [];
  const open = "<" + name;
  let i = raw.indexOf(open);
  while (i !== -1) {
    let depth = 0;
    let j = i + open.length;
    for (; j < raw.length; j++) {
      const ch = raw[j];
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      else if (ch === ">" && depth === 0) break;
      else if (ch === "<") break; // 格式坏了，别把后面的文件吞进来
    }
    if (raw[j] === ">") tags.push(raw.slice(i, j + 1));
    i = raw.indexOf(open, j);
  }
  return tags;
}

describe("波纹残留契约", () => {
  const themeSrc = read(join(SRC, "ui", "antdTheme.ts"));

  it("主题仍然关着 motion（关 wave 的前提，也是浮层不做帧动画的依据）", () => {
    expect(themeSrc).toMatch(/motion:\s*false/);
  });

  it("每个 ConfigProvider 都显式关掉 wave", () => {
    const files = walk(SRC);
    const found: Array<{ file: string; tag: string }> = [];
    for (const f of files) {
      for (const tag of startTags(read(f), "ConfigProvider")) found.push({ file: f, tag });
    }
    // 扫不到就说明解析坏了或组件被改名，不能让这条静默变绿
    expect(found.length, "一个 ConfigProvider 都没扫到，检查 startTags 解析").toBeGreaterThan(0);
    for (const { file, tag } of found) {
      expect(tag, relative(ROOT, file) + " 的 ConfigProvider 没关 wave：motion:false 下它会在控件上留永久色块").toMatch(/wave=\{\{\s*disabled:\s*true\s*\}\}/);
    }
  });

  it("不靠 CSS 藏残留（隐藏节点 ≠ 不生成节点）", () => {
    const css = read(join(SRC, "styles.css"));
    // 允许注释里提 ant-wave（讲道理要给后来的人看），只禁真正的规则行
    const rules = css
      .split("\n")
      .filter((line) => line.includes(".ant-wave") && !line.trim().startsWith("/*") && !line.trim().startsWith("*"))
      .filter((line) => /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0/.test(line));
    expect(rules, "wave 要在 ConfigProvider 层关掉；在 CSS 里藏只会留下占位的空节点").toEqual([]);
  });

  // 波纹之外还有一套**长得像**的东西：浮层关闭时 rc-trigger 把焦点送回触发按钮，
  // 按钮因此命中 :focus-visible，出现 3px 描边（浅色 #ABD9C7、暗色 #2C5443，offset 1）。
  // 2026-12-03 全站复查实测三条路径：鼠标点普通按钮不出环、点 X 关抽屉不出环、
  // Esc 关抽屉与点 Popconfirm「取消」会出环。
  //
  // 业主当天裁定**保留**：它是键盘用户关掉弹层后唯一的「我在哪」线索，点任意空白即消失，
  // 比当初那个 30×30 的波纹方块轻得多。所以这里反过来钉一条——不许有人为了一眼清爽
  // 用 `outline: none` 把它全局砍掉。真要豁免某一处，在下面的白名单里写明理由。
  it("焦点环不许用 CSS 砍掉（键盘用户的唯一定位线索）", () => {
    const css = read(join(SRC, "styles.css"));
    // 先剥注释再扫：样式表里正解释「为什么不能关」，注释里那句 `outline: none` 不是声明
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
    // 按规则块扫：`outline: none` 常常单独成行，逐行匹配会看不到选择器里的 focus
    const blocks = stripped.match(/[^{}]+\{[^}]*\}/g) ?? [];
    const offenders = blocks
      .filter((b) => /focus/i.test(b.slice(0, b.indexOf("{"))))
      .filter((b) => /outline\s*:\s*(none|0)\b/.test(b))
      .map((b) => b.slice(0, b.indexOf("{")).trim());
    expect(offenders, "焦点环是有意保留的（见本文件注释）；要关某处请在此白名单里写明理由").toEqual([]);
  });
});
