// workbenchTrendRules 的硬契约（D419 §7.2 阈值表，纯逻辑零依赖）：
//   ① trendDensity：validDays ≥5 → chart；2–4 → sparse；0–1 → single；
//   ② trendSparseNote：≤1 天说「只有 N 天有执行」，2–4 天说「有 N 天数据」（诚实口径句子，原样冻结）；
//   ③ TREND_CALIBER_TIP 逐字冻结。
import { describe, expect, it } from "vitest";
import { trendDensity, trendSparseNote, TREND_CALIBER_TIP, TREND_FULL_MIN_DAYS, TREND_SPARSE_MIN_DAYS } from "./workbenchTrendRules";

describe("trendDensity", () => {
  it("≥5 → chart（完整折线）", () => {
    expect(trendDensity(5)).toBe("chart");
    expect(trendDensity(7)).toBe("chart");
  });

  it("2–4 → sparse（主数字 + 迷你柱）", () => {
    expect(trendDensity(2)).toBe("sparse");
    expect(trendDensity(3)).toBe("sparse");
    expect(trendDensity(4)).toBe("sparse");
  });

  it("0–1 → single（不画坐标系）", () => {
    expect(trendDensity(0)).toBe("single");
    expect(trendDensity(1)).toBe("single");
  });

  it("阈值常量与分派一致", () => {
    expect(TREND_FULL_MIN_DAYS).toBe(5);
    expect(TREND_SPARSE_MIN_DAYS).toBe(2);
    expect(trendDensity(TREND_FULL_MIN_DAYS)).toBe("chart");
    expect(trendDensity(TREND_FULL_MIN_DAYS - 1)).toBe("sparse");
    expect(trendDensity(TREND_SPARSE_MIN_DAYS)).toBe("sparse");
    expect(trendDensity(TREND_SPARSE_MIN_DAYS - 1)).toBe("single");
  });
});

describe("trendSparseNote", () => {
  it("≤1 天说「只有 N 天有执行」", () => {
    expect(trendSparseNote(0)).toBe("近 7 天只有 0 天有执行");
    expect(trendSparseNote(1)).toBe("近 7 天只有 1 天有执行");
  });

  it("2–4 天说「有 N 天数据」", () => {
    expect(trendSparseNote(2)).toBe("近 7 天有 2 天数据");
    expect(trendSparseNote(4)).toBe("近 7 天有 4 天数据");
  });
});

describe("TREND_CALIBER_TIP", () => {
  it("口径解释逐字冻结", () => {
    expect(TREND_CALIBER_TIP).toBe("每日通过率；无运行的日子断点，不连成直线");
  });
});
