/**
 * D497 判据：调试响应 → 一键生成断言（MS 断言面板的「推荐JSONPath断言」那一档）。
 *
 * 为什么值得做：我方调试面板只**报告**结果，MS 让它**产出**配置——调通了顺手把这次响应
 * 钉成断言，是接口编辑里最高频的动作。缺这一档时用户要照着响应体手敲 type/path/expected
 * 六个键，多数人调试完就什么都不加（于是列表里一堆"未校验"的接口）。
 *
 * 钉的口径：
 * 1. **只提议真发生过的值**：状态码取本次响应，正文取本次 JSON 叶子。一个编不出来的
 *    期望值都不写（凭空 `expected: true` 是假断言）。
 * 2. **路径必须是执行层认得的方言**：`app/shared/jsonpath.py` 只支持 `$`、`.key`、
 *    `[key]`、`['带空格/中文的键']`、`[int]`。生成 `$.a..b`、`$..id`、`$.a[*].b` 这类
 *    通配是「存进去永不过」的假断言，比不生成更坏。
 * 3. **不重复堆**：已有 status_code 就不要再加一条；同 path+expected 不重复追加。
 * 4. **有界**：深度与叶子条数封顶，深层嵌套与超大数组不许撑爆断言表。
 * 5. null 与容器本身不生成（断 null 与断"这是个对象"都不是人想校验的东西）。
 */
import { describe, expect, it } from "vitest";

import { MAX_SUGGEST, suggestAssertions } from "./suggestAssertions";
import type { Assertion } from "./req";

const base: Assertion[] = [{ type: "status_code", expected: 200 }];

describe("D497 suggestAssertions 状态码那一档", () => {
  it("没有状态码断言：补一条本次真实状态码", () => {
    const out = suggestAssertions(null, 201, []);
    expect(out).toEqual([{ type: "status_code", expected: 201 }]);
  });

  it("已有状态码断言：这一档一条都不加——重复堆是让人删", () => {
    expect(suggestAssertions(null, 200, base)).toEqual(base);
  });

  it("同 path + 同期望已存在：不重复追加", () => {
    const rows: Assertion[] = [{ type: "json_path_equals", path: "$.code", expected: 0 }];
    const out = suggestAssertions('{"code":0,"msg":"ok"}', 200, rows);
    expect(out.filter((a) => a.path === "$.code")).toHaveLength(1);
    expect(out.some((a) => a.path === "$.msg")).toBe(true);
  });

  it("同 path 但期望不同：算新的一条（改了期望值要能加上）", () => {
    const out = suggestAssertions('{"code":1}', 200, [{ type: "json_path_equals", path: "$.code", expected: 0 }]);
    expect(out.filter((a) => a.path === "$.code")).toHaveLength(2);
  });

  it("请求失败（status 为 null）：什么都不提议", () => {
    expect(suggestAssertions('{"code":0}', null, [])).toEqual([]);
  });
});

describe("D497 正文叶子 → json_path_equals", () => {
  it("标量叶子逐字取本次值：字符串照字符串、数字照数字、布尔照布尔", () => {
    const out = suggestAssertions('{"code":0,"ok":true,"msg":"成功"}', 200, []);
    expect(out).toEqual([
      { type: "status_code", expected: 200 },
      { type: "json_path_equals", path: "$.code", expected: 0 },
      { type: "json_path_equals", path: "$.ok", expected: true },
      { type: "json_path_equals", path: "$.msg", expected: "成功" },
    ]);
  });

  it("嵌套对象下钻成点路径", () => {
    const out = suggestAssertions('{"data":{"total":3}}', 200, []);
    expect(out.some((a) => a.path === "$.data.total" && a.expected === 3)).toBe(true);
  });

  it("数组按下标取（方言只认整数下标，不产 [*] 通配）", () => {
    const out = suggestAssertions('{"items":[{"id":"a"},{"id":"b"}]}', 200, []);
    expect(out.some((a) => a.path === "$.items[0].id" && a.expected === "a")).toBe(true);
    expect(out.some((a) => a.path === "$.items[1].id" && a.expected === "b")).toBe(true);
    expect(out.some((a) => String(a.path).includes("*"))).toBe(false);
  });

  it("非标识符键走 ['…']：中文、空格、点号都能落进合法路径", () => {
    const out = suggestAssertions('{"订单 号":"X1","a.b":2}', 200, []);
    const paths = out.map((a) => a.path);
    expect(paths).toContain("$['订单 号']");
    expect(paths).toContain("$['a.b']");
  });

  it("根是标量：路径就是 $（整份响应相等）", () => {
    const out = suggestAssertions('"ok"', 200, []);
    expect(out.some((a) => a.path === "$" && a.expected === "ok")).toBe(true);
  });

  it("null 与容器不生成：断 null、断「这是个对象」都不是人要校验的", () => {
    const out = suggestAssertions('{"a":null,"b":{"x":1},"c":[1]}', 200, []);
    const paths = out.map((a) => a.path);
    expect(paths).not.toContain("$.a");
    expect(paths).not.toContain("$.b");
    expect(paths).not.toContain("$.c");
    expect(paths).toContain("$.b.x");
    expect(paths).toContain("$.c[0]");
  });

  it("下钻封顶 MAX_DEPTH：更深的叶子连路径都读不动，钉成断言是给下一个人埋雷", () => {
    const out = suggestAssertions('{"a":{"b":{"c":1,"d":{"e":1}}}}', 200, []);
    const paths = out.map((a) => String(a.path));
    expect(paths).toContain("$.a.b.c");
    expect(paths.some((p) => p.endsWith(".e"))).toBe(false);
  });

  it("条数封顶 MAX_SUGGEST，且已存在的同一条不重复追加", () => {
    const wide: Record<string, number> = {};
    for (let i = 0; i < MAX_SUGGEST + 30; i += 1) wide["k" + i] = i;
    const out = suggestAssertions(JSON.stringify({ wide }), 200, []);
    const jsonRows = out.filter((a) => a.type === "json_path_equals");
    expect(jsonRows.length).toBe(MAX_SUGGEST);
    // 再跑一次：已有那 20 条 + 状态码 ⇒ 一条新的都不该冒出来
    expect(suggestAssertions(JSON.stringify({ wide }), 200, out).length).toBe(out.length);
  });
});

describe("D497 输入不是 JSON 时的诚实口径", () => {
  it("正文不是 JSON：只有状态码那一档，不硬凑路径断言", () => {
    const out = suggestAssertions("<html>ok</html>", 500, []);
    expect(out).toEqual([{ type: "status_code", expected: 500 }]);
  });

  it("正文为空（无 body）：同上，只给状态码", () => {
    expect(suggestAssertions(null, 204, [])).toEqual([{ type: "status_code", expected: 204 }]);
  });

  it("不改动传进来的数组：调用方直接 setState，就地改会串页签", () => {
    const rows: Assertion[] = [{ type: "status_code", expected: 500 }];
    const frozen = JSON.stringify(rows);
    const out = suggestAssertions('{"x":1}', 500, rows);
    expect(JSON.stringify(rows)).toBe(frozen);
    expect(out).not.toBe(rows);
  });
});
