// numfmt 三态 × 分段边界单测（D420）。
// 全部逐字字符串断言：期望值写成字面量，不写「和实现同构的算式」——
// 实现改了口径，这里必须红，而不是跟着一起改算式继续绿。
// 分段边界都测**两侧**（阈值本身归哪一段要钉死，左闭右开是既有行为）。
import { describe, expect, it } from "vitest";
import {
  NO_DATA, RETENTION_DEFAULT_DAYS, RETENTION_MAX_DAYS, RETENTION_MIN_DAYS,
  fmtCount, fmtDuration, fmtPercent, parseRetentionDays, retentionRangeHint,
} from "./numfmt";

/** 三态公共面：null / undefined / NaN 都是「没取到」，一律 NO_DATA。 */
const MISSING: Array<[string, number | null | undefined]> = [
  ["null", null], ["undefined", undefined], ["NaN", Number.NaN],
];

describe("fmtPercent（0..100 百分点位）", () => {
  it.each(MISSING)("没取到（%s）→ NO_DATA，不演 0%", (_label, v) => {
    expect(fmtPercent(v)).toBe("-");
    expect(fmtPercent(v)).toBe(NO_DATA);
  });

  it("真 0 → 0%（§7.3：0 显示 0，不画哨兵）", () => {
    expect(fmtPercent(0)).toBe("0%");
  });

  it("显示等于回执：后端定到 2 位，这里不再四舍五入、不补零", () => {
    expect(fmtPercent(100)).toBe("100%");     // 不是 "100.00%"
    expect(fmtPercent(62.5)).toBe("62.5%");   // 不是 "62.50%"
    expect(fmtPercent(33.33)).toBe("33.33%"); // 后端 round(…,2) 的原样回执
    expect(fmtPercent(0.5)).toBe("0.5%");
  });

  it("数字与 % 之间不隔空格（收口 antd suffix 的「50.00 %」两种长相）", () => {
    expect(fmtPercent(50)).toBe("50%");
    expect(fmtPercent(50)).not.toContain(" ");
  });
});

describe("fmtDuration（毫秒入参）", () => {
  it.each(MISSING)("没取到（%s）→ NO_DATA，不演 0 ms", (_label, v) => {
    expect(fmtDuration(v)).toBe("-");
  });

  it("真 0 → 0 ms（正数与零分家）", () => {
    expect(fmtDuration(0)).toBe("0 ms");
  });

  it("ms 段：阈值 1000 两侧（左闭右开，999 仍走 ms）", () => {
    expect(fmtDuration(1)).toBe("1 ms");
    expect(fmtDuration(999)).toBe("999 ms");
    expect(fmtDuration(1_000)).toBe("1.0 s"); // 阈值本体归秒段
  });

  it("s 段：阈值 60000 两侧；1 位小数（舍入误差 ≤ 50 ms）", () => {
    expect(fmtDuration(1_500)).toBe("1.5 s");
    expect(fmtDuration(59_999)).toBe("60.0 s"); // 已知边界毛刺：不跨段进 min
    expect(fmtDuration(60_000)).toBe("1.0 min"); // 阈值本体归 min 段
  });

  it("min 段：1 位小数（舍入误差 ≤ 3 s）", () => {
    expect(fmtDuration(90_000)).toBe("1.5 min");
    expect(fmtDuration(3_600_000)).toBe("60.0 min");
  });

  it("数字与拉丁单位之间恰好一个空格（空格规则只在本模块定）", () => {
    expect(fmtDuration(1200)).toBe("1.2 s");
    expect(fmtDuration(700)).toBe("700 ms");
  });
});

describe("fmtCount", () => {
  it.each(MISSING)("没取到（%s）→ NO_DATA，不演 0 条", (_label, v) => {
    expect(fmtCount(v)).toBe("-");
  });

  it("真 0 → \"0\"；正数 → 十进制字面量，不加千分位", () => {
    expect(fmtCount(0)).toBe("0");
    expect(fmtCount(1)).toBe("1");
    expect(fmtCount(1234)).toBe("1234");
  });
});

describe("保留期常量与表单语义", () => {
  it("三个常量值（真实值钉死；与后端源码对表在 numfmt.contract.test.ts）", () => {
    expect(RETENTION_MIN_DAYS).toBe(1);
    expect(RETENTION_MAX_DAYS).toBe(36500);
    expect(RETENTION_DEFAULT_DAYS).toBe(90);
  });

  it("提示语整句由常量生成，数字不许手抄", () => {
    expect(retentionRangeHint()).toBe("保留期须为 1..36500 天");
    expect(retentionRangeHint()).toContain(String(RETENTION_MIN_DAYS));
    expect(retentionRangeHint()).toContain(String(RETENTION_MAX_DAYS));
  });

  it("parseRetentionDays：界值两侧（1/36500 合法，0/36501 与脏输入 → null）", () => {
    expect(parseRetentionDays("90")).toBe(90);
    expect(parseRetentionDays("1")).toBe(1);         // 下界本体
    expect(parseRetentionDays("0")).toBeNull();      // 下界外
    expect(parseRetentionDays("36500")).toBe(36500); // 上界本体
    expect(parseRetentionDays("36501")).toBeNull();  // 上界外
    expect(parseRetentionDays("-5")).toBeNull();
    expect(parseRetentionDays("")).toBeNull();
    expect(parseRetentionDays("abc")).toBeNull();
    expect(parseRetentionDays("30.7")).toBe(30); // 前缀式 parseInt 语义，与页面旧实现一致
  });
});
