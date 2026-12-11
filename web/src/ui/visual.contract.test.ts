// 观感契约（W0）：把「组件层不许再写死尺寸」变成一条会红的门。
//
// 为什么要有：2026-12-03 审计时发现 58 处内联 borderRadius（2/4/6/8/10 五种）、
// 18 处内联 fontSize、87 处浮层宽度字面量——每一处都不影响功能，但合起来就是
// "每页都差一点点"的来源。这类回退看不见：组件一次渲染正确，改的人也不会收到任何提示。
//
// 三条硬门 + 两条预算棘轮：
//   ① src/ui/** 不许出现数字 fontSize / borderRadius / vh（组件层是唯一该干净的地方）；
//   ② 页面里不许再新增 <Drawer width={数字}>（右侧抽屉宽度只走 DrawerShell 的 70%）；
//   ③ 不许出现 100vh（移动端地址栏，必须 dvh 或吃父容器）；
//   ④⑤ 页面层的内联 fontSize / borderRadius 只能变少：预算写死在常量里，
//       每迁一批就手动下调——只降不升，和 theme.tokens.test.ts 的棘轮同一套思路。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SELF = dirname(fileURLToPath(import.meta.url)); // src/ui
const WEB = join(SELF, "../..");                      // web/
const SRC = join(WEB, "src");

/** src 下所有非测试源码（tsx/ts）。读不到就抛错——跳过的契约等于没有契约。 */
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !name.includes(".test.")) out.push(p);
  }
  return out;
}

const read = (p: string) => readFileSync(p, "utf8");
const files = walk(SRC);
const uiFiles = files.filter((f) => relative(WEB, f).startsWith("src/ui/"));
const pageFiles = files.filter((f) => relative(WEB, f).startsWith("src/pages/"));

const countOf = (re: RegExp, scope: string[]) => scope
  .reduce((n, f) => n + (read(f).match(re) ?? []).length, 0);

const hit = (re: RegExp) => files
  .filter((f) => re.test(read(f)))
  .map((f) => relative(WEB, f).replace(/\\/g, "/"));

describe("观感契约：组件层不许写死尺寸", () => {
  it("src/ui 里没有数字 fontSize / borderRadius", () => {
    const bad = uiFiles.filter((f) => /fontSize:\s*\d|borderRadius:\s*\d/.test(read(f)))
      .map((f) => relative(WEB, f).replace(/\\/g, "/"));
    expect(bad, "组件层请用 var(--tp-fs-*) / var(--tp-radius-*)，页面层再逐步迁移").toEqual([]);
  });

  it("src/ui 里没有 vh（必须 dvh 或吃父容器高度）", () => {
    // 注释里的 -1000vw/-1000vh 是解释 antd 弹层 bug 的原话，按行剔除注释再判
    const bad = uiFiles.filter((f) => read(f).split("\n")
      .some((line) => !line.trim().startsWith("//") && !line.includes("-1000vh") && /\d+vh\b/.test(line)))
      .map((f) => relative(WEB, f).replace(/\\/g, "/"));
    expect(bad).toEqual([]);
  });

  it("页面里不再新增 <Drawer / <Modal width={数字}>（宽度只走 DrawerShell / ModalShell 档位）", () => {
    expect(hit(/<Drawer[^>]*\bwidth=\{\s*\d/), "Drawer 请用 size：sm/md/lg/xl/full").toEqual([]);
    expect(hit(/<Modal[^>]*\bwidth=\{\s*\d/), "Modal 请用 size：sm/md/lg/xl").toEqual([]);
  });

  it("全仓没有 100vh（地址栏一出现就溢出）", () => {
    // 只看代码行：注释里解释历史写法（bench.tsx 的 calc(100vh - 330px)）不算违规
    const bad = files.filter((f) => read(f).split("\n")
      .some((line) => !line.trim().startsWith("//") && !line.includes("* ") && /100vh/.test(line)))
      .map((f) => relative(WEB, f).replace(/\\/g, "/"));
    expect(bad).toEqual([]);
  });
});

describe("观感契约：滚动只有一层且归组件", () => {
  // 病灶：内联 overflow 每处各自决定滚动条宽度、边缘提示、链式滚动行为。
  // 2026-12-03 从 16 处降到 4 处；剩下的 4 处都是「容器高度由父级 flex 定、内容自己滚」的形状
  // （Pilot 事件流要拿 ref 做自动跟随、脑图/场景画布要自己量尺寸、下拉菜单是浮层）。
  // 2026-12-04 Pilot 工作台改版：事件流那一处搬进 styles.css 的 .tpw-thread（它的高度链
  // 本来就在 CSS 里，内联只是历史遗留），内联的只剩脑图/场景/工作台三处。
  const BUDGET_PAGE_OVERFLOW = 3;

  it(`页面层内联 overflow 不超过 ${BUDGET_PAGE_OVERFLOW} 处`, () => {
    const n = countOf(/overflow(Y)?:\s*"auto"/g, pageFiles);
    expect(n, "局部滚动请用 <ScrollArea>；确需独占滚动（画布/自动跟随）的请在这里下调预算并写清原因")
      .toBeLessThanOrEqual(BUDGET_PAGE_OVERFLOW);
  });

  it("src/ui 里只有 ScrollArea / ModalShell 可以自带滚动", () => {
    const bad = uiFiles
      .filter((f) => /overflow(Y)?:\s*"auto"/.test(read(f)))
      .filter((f) => !/ScrollArea\.tsx$|ModalShell\.tsx$/.test(f))
      .map((f) => relative(WEB, f).replace(/\\/g, "/"));
    expect(bad, "组件层自建滚动会让「谁滚」变得不可推理，请改用 <ScrollArea>").toEqual([]);
  });
});

describe("观感契约：存量内联样式只降不升", () => {
  // 2026-12-03 基线；每迁移一批就把数字往下改，改不动说明没迁。
  const BUDGET_FS = 17;
  const BUDGET_RADIUS = 54;

  const count = countOf;

  it(`页面层内联 fontSize 不超过 ${BUDGET_FS} 处`, () => {
    const n = count(/fontSize:\s*\d+/g, pageFiles);
    expect(n, "新增内联字号请改用 .tp-text-* / .tp-display，并把预算下调").toBeLessThanOrEqual(BUDGET_FS);
  });

  it(`页面层内联 borderRadius 不超过 ${BUDGET_RADIUS} 处`, () => {
    const n = count(/borderRadius:\s*\d+/g, pageFiles);
    expect(n, "圆角只允许 token：控件 6 / 卡片 8 / 浮层 10").toBeLessThanOrEqual(BUDGET_RADIUS);
  });
});
