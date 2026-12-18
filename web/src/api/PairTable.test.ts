// PairTable 纯函数的硬契约（键值表共用件，四处 import）：
//   ① copyPair 逐位规范化：两元→两元，≥4 补 [2]/[3]，≥5 补 [4]，绝不把两元升级成四元；
//   ② parseBulkPairs 按第一个 = 切（头的值里全是 =，按最后一个切会切坏值）；
//   ③ 解析不出来的行进 problems 不静默丢（「粘了 20 行只进去 12 行且没人说」是反复登记的静默丢失形状）；
//   ④ JSON 顶层：对象→键值，空键过滤；数组/标量整段拒掉。
import { describe, expect, it } from "vitest";
import { copyPair, parseBulkPairs } from "./PairTable";
import type { Pair } from "./req";

describe("copyPair", () => {
  it("两元原样保留，不升级成四元", () => {
    expect(copyPair(["a", "b"])).toEqual(["a", "b"]);
  });

  it("≥4 补 [2]/[3] 缺省，≥5 补 [4] 缺省", () => {
    expect(copyPair(["a", "b", "1", "d"] as Pair)).toEqual(["a", "b", "1", "d"]);
    expect(copyPair(["a", "b", "1", "d"] as Pair)).toEqual(["a", "b", "1", "d"]);
    expect(copyPair(["a", "b", "1", "d", "0"] as Pair)).toEqual(["a", "b", "1", "d", "0"]);
  });

  it("缺位补空串/缺省，不报错", () => {
    expect(copyPair(["a", undefined] as unknown as Pair)).toEqual(["a", ""]);
  });
});

describe("parseBulkPairs", () => {
  it("每行 名=值，按第一个 = 切", () => {
    const r = parseBulkPairs("page=1\nsize=20");
    expect(r.pairs).toEqual([["page", "1"], ["size", "20"]]);
    expect(r.problems).toEqual([]);
  });

  it("头的值里全是 =，按第一个切不切坏值", () => {
    const r = parseBulkPairs("cookie=a=b; c=d");
    expect(r.pairs).toEqual([["cookie", "a=b; c=d"]]);
  });

  it("缺 = 的行进 problems 不静默丢", () => {
    const r = parseBulkPairs("page=1\n坏行\nsize=20");
    expect(r.pairs).toEqual([["page", "1"], ["size", "20"]]);
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toContain("第 2 行缺");
  });

  it("JSON 对象→键值，空键过滤", () => {
    const r = parseBulkPairs('{"page": 1, "  ": "x", "size": "20"}');
    expect(r.pairs).toEqual([["page", "1"], ["size", "20"]]);
    expect(r.problems).toEqual([]);
  });

  it("JSON 数组/标量整段拒掉", () => {
    const r = parseBulkPairs("[1,2,3]");
    expect(r.pairs).toEqual([]);
    expect(r.problems.length).toBeGreaterThan(0);
  });

  it("JSON 解析失败进 problems", () => {
    const r = parseBulkPairs("{bad json");
    expect(r.pairs).toEqual([]);
    expect(r.problems[0]).toContain("JSON 解析失败");
  });

  it("空文本→空结果", () => {
    expect(parseBulkPairs("")).toEqual({ pairs: [], problems: [] });
    expect(parseBulkPairs("   ")).toEqual({ pairs: [], problems: [] });
  });
});
