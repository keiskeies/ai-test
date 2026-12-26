import { describe, expect, it } from "vitest";
import { insertStepAfter, isFirstAndOnlyStep, removeStepAt } from "./caseStepOps";

// D1065：步骤行插入/复制/删除的共用内核（详情页与新建编辑抽屉都调它）。
describe("caseStepOps 步骤行内核", () => {
  const rows = [
    { key: 1, desc: "打开登录页", expected: "看到账号密码框" },
    { key: 2, desc: "填入凭据并提交", expected: "跳转到首页" },
  ];

  it("insertStepAfter 插在当前行之后，不改原数组", () => {
    const next = { key: 3, desc: "", expected: "" };
    const out = insertStepAfter(rows, 0, next);
    expect(out.map((r) => r.key)).toEqual([1, 3, 2]);
    expect(rows.map((r) => r.key)).toEqual([1, 2]);
    // 末尾行之后也能插
    expect(insertStepAfter(rows, 1, next).map((r) => r.key)).toEqual([1, 2, 3]);
  });

  it("insertStepAfter 越界返回等值新数组，不抛", () => {
    expect(insertStepAfter(rows, -1, { key: 3, desc: "", expected: "" })).toEqual(rows);
    expect(insertStepAfter(rows, 2, { key: 3, desc: "", expected: "" })).toEqual(rows);
  });

  it("removeStepAt 删中间行；首行且唯一行时拒绝删", () => {
    expect(removeStepAt(rows, 1).map((r) => r.key)).toEqual([1]);
    const one = [{ key: 1, desc: "x", expected: "" }];
    expect(removeStepAt(one, 0)).toEqual(one);
    expect(removeStepAt(rows, 0).map((r) => r.key)).toEqual([2]);
  });

  it("isFirstAndOnlyStep 只在 index 0 且长度 ≤1 时为真", () => {
    expect(isFirstAndOnlyStep(0, 1)).toBe(true);
    expect(isFirstAndOnlyStep(0, 2)).toBe(false);
    expect(isFirstAndOnlyStep(1, 1)).toBe(false);
    expect(isFirstAndOnlyStep(0, 0)).toBe(true);
  });
});
