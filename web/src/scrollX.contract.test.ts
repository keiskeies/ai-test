// 表宽不许写死数字（交互规范 §7 的门）。
//
// 【这条门钉的病】`scroll={{ x: 980 }}` 这类写死的表宽在列设置藏列之后**不会缩**：
// antd 的 table-layout: fixed 把多出来的那一截全部灌进唯一没有 width 的那一列，
// 于是横向滚动条还在、可伸缩列被撑爆，藏列等于白藏（接口页实测「接口」列被撑到 916）。
// 修法只有一个形状：`columnsScrollX(cols, selectWidth, flexibleFloor)` 现算
// （cols 必须是过 applyColumnPrefs 的那套列）。
//
// 【为什么用静态读源码而不是渲染断言】jsdom 不排版（AGENTS.md §6），断言不到实际表宽；
// 而这条规则的本质是「这个数字是谁算的」——源码级就能判，不需要排版引擎。
// 手法照 emptyStateActions.contract.test.ts / product.contract.test.ts：读不到就抛，不 skip。
//
// 【口径】分母 = src 下全部 .tsx（排除 .test.tsx：测试里的夹具不是产品口径）。
// 违规 = 剥掉块注释与 JSX 注释后仍匹配 `scroll={{ x: <数字>`。剥这两类注释是必需的：
// 修好之后原地写的 `{/* 此前这里写死 860 */}` 会把「记录自己修过什么」判成违规，
// 那会逼人不再写注释。普通 `//` 刻意不剥（口径同 emptyStateActions.contract.test.ts:44-47，
// 理由与后果见下面那条判别力腿）。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));

function tsxFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) tsxFiles(p, out);
    else if (/\.tsx$/.test(p) && !/\.test\.tsx$/.test(p)) out.push(p);
  }
  return out;
}

/** 剥块注释与 JSX 的 `{// …}` 行注释，保留换行（行号还要算）。同 emptyStateActions 那份。 */
const stripComments = (s: string): string =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\{\s*\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, " "));

/** 一处的 x 值原文（数字 / 表达式）。 */
function scrollXSites(src: string): Array<{ line: number; value: string }> {
  const out: Array<{ line: number; value: string }> = [];
  const re = /scroll=\{\{\s*x:\s*([^}]+?)\s*\}\}/g;
  for (const m of src.matchAll(re)) {
    out.push({ line: src.slice(0, m.index).split("\n").length, value: m[1].trim() });
  }
  return out;
}

const isLiteralNumber = (v: string): boolean => /^\d+$/.test(v);

const files = tsxFiles(SRC);
const all = files.flatMap((f) => {
  const src = stripComments(readFileSync(f, "utf8"));
  return scrollXSites(src).map((s) => ({ ...s, file: f.slice(SRC.length + 1).replace(/\\/g, "/") }));
});

describe("表宽现算门：scroll.x 不许是写死的数字", () => {
  // 分母哨兵：一条都没有＝扫描器瞎了（路径断掉 / 正则失效），而不是「全仓已经没有表格」。
  // 4 = 现存的四处调用点（api / reports / runs / AuditTab），少一处必然是扫描面出问题。
  it("扫得到调用点（分母非零，否则这条门是空转）", () => {
    expect(all.length, `只扫到 ${all.length} 处 scroll={{ x: }}：扫描面失效`).toBeGreaterThanOrEqual(4);
  });

  /** 欠债表已清空（2026-12-08）：立门时唯一在飞的 `pages/runs.tsx` `x: 980` 由 D424①
   *  改成现算（现值 `columnsScrollX(shownCols, 0, 0)`），于是上界腿直接判「一处都不许有」，
   *  不再需要棘轮表。口径沿革留在这里，别把它当成「本来就这么严」：
   *  emptyStateActions.contract.test.ts 那类还没还清的债仍用两腿棘轮。 */
  const deadSites = (): string[] =>
    all.filter((s) => isLiteralNumber(s.value)).map((s) => `${s.file}=${s.value}`);

  it("没有任何写死的表宽（还清后升级成判全部，见上方注释）", () => {
    expect(deadSites(),
      "写死表宽藏列后不会缩（见文件头注）。修法：columnsScrollX(过 applyColumnPrefs 的列, 勾选列宽, 弹性列下限)。违规："
      + deadSites().join("；"))
      .toEqual([]);
  });

  // 阳性对照：同一个谓词必须能抓出植入的违规形状。没有它，「0 违规」只是对尺子的信仰。
  it("谓词判别力：写死的数字判红、现算表达式放行", () => {
    const bad = 'scroll={{ x: 980 }}';
    const goodCases = [
      "scroll={{ x: columnsScrollX(cols, 0, 220) }}",
      "scroll={{ x: apiScrollX }}",
    ];
    const pick = (s: string) => scrollXSites(s).filter((x) => isLiteralNumber(x.value));
    expect(pick(bad)).toHaveLength(1);
    for (const g of goodCases) {
      expect(scrollXSites(g), `现算形状必须被认出来（认出但误判数字＝假红）：${g}`).toHaveLength(1);
      expect(pick(g), "现算形状不该判成写死：" + g).toHaveLength(0);
    }
    // 注释的边界要说实话：只剥块注释与 JSX 的 `{// …}`，**普通 `//` 不剥**
    // （口径同 emptyStateActions.contract.test.ts:44-47）。不剥的理由是硬的：`//` 也出现在
    // `"https://…"` 这类字面量里，从 `//` 削到行尾会把同一行后面的真违规一起削掉＝假阴性。
    // 推论照实钉住：`// scroll={{ x: 860 }}` 这种注释掉的旧写法会被判红——那是好事，
    // 写死的表宽该行删掉而不是留着当墓碑。
    expect(pick(stripComments("{/* 此前这里写死 scroll={{ x: 860 }} */}"))).toHaveLength(0);
    expect(pick(stripComments("// scroll={{ x: 860 }}\n")), "普通 // 不剥：注释掉的写死表宽照样判红")
      .toHaveLength(1);
  });
});
