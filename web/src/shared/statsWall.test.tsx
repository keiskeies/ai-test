// D419 缺陷 1：统计墙「容器宽 + 可见卡数 → 列数」纯函数单测。
// jsdom 没有排版引擎——这里钉的全是**逻辑**：整除性、宽度阈值边界（±1px）、单调性、
// 以及「任何卡数 × 任何宽度都不许出孤行」。真实浏览器里 grid 有没有真按这个串画、
// 横向溢出是否为 0，是 e2e/量测的事（本轮没做，见卡报告）。
// 仓库红线：「0 命中」不算结论——每条无孤行的扫描都配了**阳性对照**：
// 旧实现（auto-fill + min=260，卡数不参与决策）必须被同一判据判出孤行，
// 否则判据本身是空的。
import { describe, expect, it } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import {
  WALL_GAP, WALL_MAX_COLS, WALL_MIN_CONTENT, useWallWidth, wallColsFit, wallColumns,
} from "./statsWall";

/** 最后一行几张卡：c 列摆 cards 张，尾行 = cards mod c（整除时尾行是满的 c 张）。 */
const lastRow = (cards: number, c: number) => (cards % c === 0 ? c : cards % c);

/** 旧实现的列数：CSS auto-fill 只解「min 塞得下几列」，不知道卡数。
 *  floor((W + gap) / (min + gap))——这是它 3+1 孤行的病根，用作阳性对照。 */
const oldAutoFillCols = (w: number, min: number) => Math.floor((w + WALL_GAP) / (min + WALL_GAP));

describe("常量与推导锚点", () => {
  it("下限 240 / 间距 16 / 封顶 4 列（推导逐项写在 statsWall.ts 注释）", () => {
    expect(WALL_MIN_CONTENT).toBe(240); // 138.4 锚点 + 2 + 8 + 64 + 24 = 236.4 → 240
    expect(WALL_GAP).toBe(16); // --tp-gap-md
    expect(WALL_MAX_COLS).toBe(4);
  });
});

describe("wallColumns：1285 视口的病案与边界", () => {
  it("1285 视口容器 1029：4 张卡 4 列并排（业主裁定压过 §7.1 主副卡结构）", () => {
    // 1285 − 侧栏 208 − 页边距 2×24 = 1029（metrics.siderW/pagePad，styles.css 同步漂移测试）
    expect(wallColumns(1029, 4)).toBe(4);
    // 阳性对照（判别式）：旧内联 min=260 的 auto-fill 在同一容器给 3 列 → 3+1 孤行。
    // 这条不是装饰——它就是缺陷 1 的病灶复现：没有它，上面的 4 无法证明修复了什么。
    expect(oldAutoFillCols(1029, 260)).toBe(3);
    expect(lastRow(4, oldAutoFillCols(1029, 260))).toBe(1);
    // 新判据明确拒绝 3 列（4 mod 3 = 1 尾行孤卡），且宽度给够也不许：
    expect(wallColsFit(1029, 4, 3)).toBe(false);
    expect(wallColsFit(2000, 4, 3)).toBe(false);
  });

  it("4 列的宽度阈值精确到 1px：1008 过 / 1007 退到 2×2（4×240+3×16）", () => {
    const need4 = 4 * WALL_MIN_CONTENT + 3 * WALL_GAP; // 1008
    expect(need4).toBe(1008);
    expect(wallColumns(need4, 4)).toBe(4);
    expect(wallColumns(need4 - 1, 4)).not.toBe(4);
    expect(wallColumns(need4 - 1, 4)).toBe(2); // c=3 被 mod 闸掉 → 2×2
  });

  it("2 列的宽度阈值同样 ±1px：496 出 2×2，495 退 1 列", () => {
    const need2 = 2 * WALL_MIN_CONTENT + WALL_GAP; // 496
    expect(wallColumns(need2, 4)).toBe(2);
    expect(wallColumns(need2 - 1, 4)).toBe(1);
  });

  it("封顶 4 列：1552 宽容器下 4 卡仍是 4 列，不给 5", () => {
    expect(wallColumns(1552, 4)).toBe(4);
    expect(wallColumns(4000, 4)).toBe(4);
    expect(wallColumns(4000, 8)).toBe(4);
  });
});

describe("卡数参数化：卡片设置会变可见卡数，2/3/4/5/6 都不许出孤行", () => {
  it("全扫描：cards 2–6 × 宽 300–1700 步进 7，任何落点尾行 ≥2 张或单列", () => {
    for (let cards = 2; cards <= 6; cards++) {
      for (let w = 300; w <= 1700; w += 7) {
        const c = wallColumns(w, cards);
        expect(c, `cards=${cards} w=${w}`).toBeGreaterThanOrEqual(1);
        expect(c).toBeLessThanOrEqual(Math.min(WALL_MAX_COLS, cards));
        // 孤行判据：>1 列时尾行不许只剩 1 张
        if (c > 1) expect(lastRow(cards, c), `孤行 cards=${cards} w=${w} c=${c}`).not.toBe(1);
        // 装得下才许用：不许给出塞不下的列数
        if (c > 1) expect(c * WALL_MIN_CONTENT + (c - 1) * WALL_GAP).toBeLessThanOrEqual(w);
      }
    }
  });

  it("阳性对照：同一扫描下旧 auto-fill（min=260/240 皆试）确实会造出孤行——判据不是空的", () => {
    let oldOrphans = 0;
    for (let cards = 2; cards <= 6; cards++) {
      for (let w = 300; w <= 1700; w += 7) {
        for (const min of [260, WALL_MIN_CONTENT]) {
          const c = oldAutoFillCols(w, min);
          if (c > 1 && lastRow(cards, c) === 1) oldOrphans++;
        }
      }
    }
    // 卡数是 2–6，旧机制看不见卡数，孤行组合必然存在（实测 hundreds 级）。
    // 若这里是 0，说明扫描或 lastRow 写错，上面那条「全绿」就是假绿。
    expect(oldOrphans).toBeGreaterThan(0);
  });

  it("3 张卡宁 1 列不 2 列：2 列会把第 3 张甩成孤卡（3 mod 2 = 1）", () => {
    // 宽到能给 4 列也不给 2（整除性优先于宽度）
    expect(wallColumns(1200, 3)).toBe(3);
    expect(wallColumns(751, 3)).toBe(1); // 3 列要 752，2 列被 mod 闸掉
    expect(wallColumns(752, 3)).toBe(3);
    expect(wallColsFit(2000, 3, 2)).toBe(false);
  });

  it("5 张卡走 3 列（3+2），4 列（4+1）被拒；6 张卡 4 列是 4+2 合法", () => {
    expect(wallColumns(1029, 5)).toBe(3); // 4 列 5 mod 4 = 1 被拒
    expect(wallColsFit(1029, 5, 4)).toBe(false);
    expect(wallColumns(1029, 6)).toBe(4); // 6 mod 4 = 2 合法
  });

  it("卡数 ≤1 恒 1 列；列数对宽度单调不减", () => {
    expect(wallColumns(100, 0)).toBe(1);
    expect(wallColumns(4000, 1)).toBe(1);
    for (const cards of [2, 3, 4, 5, 6]) {
      let prev = 1;
      for (let w = 200; w <= 1700; w += 1) {
        const c = wallColumns(w, cards);
        expect(c).toBeGreaterThanOrEqual(prev); // 单调：变宽永不减列
        prev = c;
      }
    }
  });
});

describe("useWallWidth：jsdom 安全降级", () => {
  it("无 ResizeObserver、clientWidth=0 → width 恒 null，挂载/卸载不炸", () => {
    // ScrollArea/AdminTable 同款守卫的意义就在这：测试环境量不到 → null → 调用方
    // 不写行内覆盖（回退 CSS auto-fill），而不是抛异常或写个假宽度。
    cleanup();
    const { result } = renderHook(() => useWallWidth());
    expect(result.current.width).toBeNull();
    expect(result.current.ref.current).toBeNull(); // 纯 renderHook 没挂 DOM
    cleanup();
  });
});
