// 「盈余给谁」+「默认给哪几列」的源码契约。jsdom 不排表，所以这条只能抠源码——同
// theme.drift.test.ts / fillHeight.contract.test.ts 的路子：读不到文件就抛错，不 skip。
//
// 盯住的是一个反直觉的 CSS 事实：给了 scroll.x 之后 rc-table 写 `table{width:Xpx;
// min-width:100%}`，容器比 X 宽时 auto 布局把多出的部分**按比例摊给每一列**——实测
// 1680 视口下 8 列各 +12.7%（方法 80→90、最近结果 104→117、操作 158→178）。于是
// 「盈余给内容最紧的接口列」这句意图静默失效，空隙长在短列中间。改成 table-layout: fixed
// 后固定列拿声明值、没有 width 的那一列吃剩下。
//
// 两半必须成对：只删「接口」列的 width 而不钉 fixed，auto 布局照样摊给所有人；
// 只加 fixed 而「接口」列还写死 220，盈余无处可去、右侧空出一块。
//
// 2026-12-02 补第二笔账：X 不再写死 1800，改成 columnsScrollX(可见列) 现算——列设置真能
// 藏列，写死的 X 在藏列后不缩，多出的那截全灌进「接口」列（实测撑到 916），横滚还在。
// 于是这里同时钉住「默认视图装得下、全开装不下」这条分界：默认列集总宽必须 ≤ 1124
// （1680 窗口下表格容器实测值），全开 18 列必须 > 1124——否则「默认少给几列」这件事就白做了。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "api.tsx");
const raw = (() => {
  try {
    return readFileSync(SRC, "utf8");
  } catch {
    throw new Error("读不到 api.tsx：" + SRC + "（列宽契约测试不能跳过）");
  }
})();

/** 表格 props 区：从 <AdminTable 到 columns={apiColumns}。注释留在里面，靠逐行解析绕开。
 *  ⚠ 2026-12-02 起列集在组件体里先算好（const apiColumns = …）、JSX 只引它，所以这段
 *  不再是「列数组之前」，而是列数组**之后**到 columns 引用之间——抠法跟错了就只会拿到
 *  空串，然后每条 props 断言都以「没写」的名义假红。 */
const colsRefAt = raw.indexOf("columns={apiColumns}");
if (colsRefAt < 0) throw new Error("api.tsx 里找不到 columns={apiColumns}——本例的抠法得同步改");
const propsRegion = raw.slice(raw.lastIndexOf("<AdminTable", colsRefAt), colsRefAt);
if (propsRegion === "") throw new Error("props 区抠成了空串：抠法脱钩，所有 props 断言都会假红");
// 列数组从泛型参数后的 `[` 开始，到 `], effColPref);` 结束（2026-12-02 起列集在组件体里先
// 算好，JSX 只引 apiColumns）。
const colsDeclAt = raw.indexOf("const apiColumns = applyColumnPrefs<");
if (colsDeclAt < 0) throw new Error("api.tsx 里找不到列数组声明——本例的抠法得同步改");
const openAt = raw.indexOf("[", raw.indexOf("applyColumnPrefs<", colsDeclAt));
const closeAt = raw.indexOf("], effColPref)", openAt);
if (closeAt < 0) throw new Error("api.tsx 里找不到列数组结束符 `], effColPref)`——本例的抠法得同步改");
const colsRegion = raw.slice(openAt, closeAt);

/** 源码里 `"xxx"` 字面量 → 键名数组（默认隐藏集、列设置选项共用这一手）。 */
function quotedKeys(s: string): string[] {
  return (s.match(/"[A-Za-z][\w-]*"/g) ?? []).map((x) => x.slice(1, -1));
}

/**
 * 逐列取「列声明行」上 render: 之前的 width。
 * 口径：一列的 key/title/width 都写在同一物理行的 render: 之前（现状如此）；
 * 整行注释以 // 开头、不以 { 开头，天然不会被当成列声明行。列数不足会抛错，不假绿。
 */
function colWidths(): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const line of colsRegion.split("\n")) {
    let start = line.replace(/^\s+/, "");
    // 2026-12-03：窄屏收列把两列包进 `...(narrowCols ? [] : [{ ... }])`，先剥壳再按列声明行解析。
    start = start.replace(/^\.\.\.\(narrowCols \? \[\] : \[/, "");
    if (!start.startsWith("{")) continue;
    const key = start.match(/key:\s*"([\w-]+)"/);
    if (!key) continue;
    const head = start.split("render:")[0];
    const w = head.match(/\bwidth:\s*(\d+)/);
    out[key[1]] = w ? Number(w[1]) : null;
  }
  return out;
}

const widths = colWidths();

// 选择列由 rowSelection 生成，不在 columns 里：本页 columnWidth={SELECT_COL_WIDTH_SCOPE}（88，
// 表头「全选范围」箭头比旧 72 的实测值多 16px），是表宽的组成部分。D707 实测 1440 档
// 原账按 32 记少 56px，正好等于 88 − 32。
const SELECTION_COL = 88;
// 「接口」列不吃声明宽，只在下限之上吃盈余；下限值就是它从表宽里预留的那一份。
const NAME_FLOOR = 220;
// 1680 窗口下表格容器实测宽（2026-12-02，接口页默认九列：1150 无竖滚、1124 有竖滚）。
// 取小的那个当闸——宽松的那一侧过了，紧的那一侧未必过。
const CONTAINER_1680 = 1124;   // 取实测偏窄的那一档

const hiddenSrc = raw.match(/const API_DEFAULT_HIDDEN = \[([^\]]*)\]/)?.[1];
if (hiddenSrc == null) throw new Error("找不到 API_DEFAULT_HIDDEN——默认列集是这套账的一半");
const defaultHidden = quotedKeys(hiddenSrc);
const choiceKeys = quotedKeys(
  raw.slice(raw.indexOf("const API_COL_CHOICES"), raw.indexOf("const API_DEFAULT_HIDDEN"))
    .replace(/\/\/.*$/gm, ""), // 注释里的英文引号不算选项
);

describe("api 表列宽：盈余必须落在「接口」列，表宽必须按可见列现算", () => {
  it("分母站得住：18 列都抠到了（抠法脱钩时不许变假绿）", () => {
    expect(Object.keys(widths).sort(), "列声明行的抠法失效了").toEqual(
      ["badge", "cases", "cancelled", "created", "desc", "id", "method", "mod", "name", "ops", "version",
        "owner", "passrate", "result", "status", "tags", "upd", "path"].sort());
  });

  it("tableLayout 必须是 fixed，且 scroll.x 由 columnsScrollX 现算（不许再写死数字）", () => {
    expect(propsRegion, "tableLayout 没写：auto 布局会把盈余按比例摊给每一列").toMatch(/tableLayout="fixed"/);
    expect(propsRegion, "scroll.x 没接现算的表宽").toMatch(/scroll=\{\{\s*x:\s*apiScrollX\s*\}\}/);
    expect(propsRegion, "写死数字后藏列不会缩表宽：多出的那截全灌进「接口」列")
      .not.toMatch(/scroll=\{\{\s*x:\s*\d/);
    expect(raw, "现算的调用点变了（参数顺序/口径改了就同步本例）")
      .toContain("const apiScrollX = columnsScrollX(apiColumns, API_SELECT_WIDTH, API_NAME_FLOOR)");
  });

  it("「接口」列刻意不吃声明宽——它是唯一可伸缩的一列", () => {
    expect(widths.name, "接口列写死 width 后盈余无处可去，右侧会空出一块").toBeNull();
  });

  it("固定列宽 = 回收站/最长内容实测下限，逐个钉住", () => {
    // 每一格的出处都写在该列上方的注释里（折行会把「运行记录没取到」说成半句话）。
    expect(widths).toMatchObject({
      // MS 列表首列 ID（UUID 前 8 位 + Tooltip 完整值）
      id: 96, version: 88,   // MS 列表「版本」列（项目版本名，默认 v1.0.0）
      method: 80, mod: 100, status: 88, owner: 96, upd: 120, badge: 104, ops: 200,
      // MS 接口定义列表把「路径」单列排在责任人之后（不再塞进接口名称的副行）
      path: 120,
      // D276 批量用例规模四列
      cases: 76, result: 96, passrate: 104, created: 120,
      // D370 取消计数列
      cancelled: 56,
      // D282 标签 / 描述
      tags: 150, desc: 200,
    });
  });

  it("两个表宽常量与账本口径一致（88 = 选择列 SCOPE 宽、220 = 接口列下限）", () => {
    const sel = raw.match(/const API_SELECT_WIDTH = (\d+)/)?.[1];
    const floor = raw.match(/const API_NAME_FLOOR = (\d+)/)?.[1];
    expect(sel, "API_SELECT_WIDTH 没了或不是数字").toBe(String(SELECTION_COL));
    expect(floor, "API_NAME_FLOOR 没了或不是数字").toBe(String(NAME_FLOOR));
  });

  it("默认视图装得进 1680 的容器，18 列全开装不进（否则「默认少给几列」是白做的）", () => {
    const sum = (skipHidden: boolean) => Object.entries(widths)
      .filter(([k]) => k !== "name")
      .filter(([k]) => !skipHidden || !defaultHidden.includes(k))
      .reduce((a, [, w]) => a + (w ?? 0), 0);
    const shown = sum(true) + SELECTION_COL + NAME_FLOOR;
    const allOn = sum(false) + SELECTION_COL + NAME_FLOOR;
    expect(shown, "默认列集比容器还宽：1680 窗口下照样要横滚，「操作」又在屏外")
      .toBeLessThanOrEqual(CONTAINER_1680);
    expect(allOn, "全开列集居然装得下：那默认藏列就是多余的，把 API_DEFAULT_HIDDEN 撤回")
      .toBeGreaterThan(CONTAINER_1680);
  });

  it("默认藏起来的列必须能勾回来：全在列设置里，且不许藏接口列/操作列", () => {
    expect(defaultHidden.length, "默认隐藏集空了——这条契约就白测了").toBeGreaterThan(0);
    for (const k of defaultHidden) {
      expect(Object.keys(widths), `藏了不存在的列 ${k}`).toContain(k);
      expect(choiceKeys, `藏了 ${k} 却没进列设置：勾不回来就是「藏死」`).toContain(k);
    }
    expect(defaultHidden).not.toContain("name");
    expect(defaultHidden, "操作列带着恢复/彻底删除的入口，被藏掉等于把回收站的出口藏起来")
      .not.toContain("ops");
  });
});
