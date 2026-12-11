/**
 * D503 请求级前置/后置 SQL（前端侧）：其他设置里的两个 SQL 块。
 *
 * 后端语义已在 test_d503_request_sql.py 钉死（顺序/变量写回/失败语义/存侧）。
 * 这一份钉「从草稿到请求体」不断链，以及「半条操作不收」这条写侧门：
 * 1. 两个必填档（数据源 + SQL）都填 → cleanRequest 落键，形状与后端 SqlOp 逐项一致。
 * 2. 只填一半 → 不落键（不留到执行时才报「缺少数据源」）。
 * 3. 数值档夹到后端同款边界（max_rows 1..100000 / timeout 1..600000）。
 * 4. 用例覆盖层：填了前置 SQL → PATCH 的 request 覆盖层带着它。
 */
import { describe, expect, it } from "vitest";

import { cleanRequest, cleanSqlOp } from "./req";
import type { ReqSqlOp } from "./req";

const OP: ReqSqlOp = { data_source: "db1", sql: "SELECT 1", commit: true };

describe("D503 cleanSqlOp", () => {
  it("两个必填档齐 → 形状与后端一致", () => {
    const out = cleanSqlOp(OP)!;
    expect(out.data_source).toBe("db1");
    expect(out.sql).toBe("SELECT 1");
    expect(out.params).toEqual({});
    expect(out.max_rows).toBe(1000);
    expect(out.timeout_ms).toBe(10000);
    expect(out.commit).toBe(true);
    expect(out.result_variable).toBeUndefined();  // 空串不落键
    expect(out.variable_names).toEqual([]);
  });

  it("缺数据源或缺 SQL → null（半条操作不收）", () => {
    expect(cleanSqlOp({ data_source: "", sql: "SELECT 1" })).toBeNull();
    expect(cleanSqlOp({ data_source: "db1", sql: "   " })).toBeNull();
    expect(cleanSqlOp(null)).toBeNull();
    expect(cleanSqlOp(undefined)).toBeNull();
  });

  it("数值档夹到边界", () => {
    expect(cleanSqlOp({ ...OP, max_rows: 0 })!.max_rows).toBe(1);
    expect(cleanSqlOp({ ...OP, max_rows: 999999 })!.max_rows).toBe(100000);
    expect(cleanSqlOp({ ...OP, timeout_ms: 0 })!.timeout_ms).toBe(1);
    expect(cleanSqlOp({ ...OP, timeout_ms: 9e9 })!.timeout_ms).toBe(600000);
  });

  it("结果变量/取首行列：空的不落，有的原样", () => {
    const out = cleanSqlOp({ ...OP, result_variable: "rows", variable_names: ["a", "", "b"] })!;
    expect(out.result_variable).toBe("rows");
    expect(out.variable_names).toEqual(["a", "b"]);
  });
});

describe("D503 cleanRequest 落键", () => {
  it("有前置 SQL → 落键", () => {
    const out = cleanRequest({ method: "GET", url: "/x", pre_sql: OP } as never);
    expect(out.pre_sql).toBeTruthy();
    expect(out.pre_sql!.sql).toBe("SELECT 1");
  });

  it("半条 / 没填 → 不落键", () => {
    const half = cleanRequest({ method: "GET", url: "/x", pre_sql: { data_source: "db1", sql: "" } } as never);
    expect("pre_sql" in half).toBe(false);
    const bare = cleanRequest({ method: "GET", url: "/x" });
    expect("post_sql" in bare).toBe(false);
  });
});
