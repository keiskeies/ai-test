// fold.ts 计划卡合流单测（收敛测试债①：§11.4.33 事件流去重，零直接测试）。
// 口径：所有 generic/plan_list 卡片的 TOOL_RESULT 里最新一条覆盖此前所有；
// 其余事件原样透传，顺序不变。
import { describe, expect, it } from "vitest";
import { isPlanListResult, foldPlanListCards } from "./fold";
import type { AgentEvent } from "../sse";

/** 构造一条 generic/plan_list 卡的 TOOL_RESULT 事件。 */
const planResult = (seq: number, tool: string): AgentEvent => ({
  seq, ts: null, type: "TOOL_RESULT",
  payload: {
    ui: "card", ok: true, tool_name: tool,
    content: { card: { kind: "generic", form: "plan_list", data: { items: [] } } },
  },
});

/** 构造一条非计划卡事件（其它 type 或别的卡）。 */
const other = (seq: number, type = "MESSAGE", payload: Record<string, unknown> = {}): AgentEvent => ({
  seq, ts: null, type, payload,
});

describe("isPlanListResult", () => {
  it("generic/plan_list 卡的 TOOL_RESULT → true", () => {
    expect(isPlanListResult(planResult(1, "propose_plan"))).toBe(true);
  });
  it("非 TOOL_RESULT → false", () => {
    expect(isPlanListResult(other(1, "MESSAGE"))).toBe(false);
  });
  it("ok=false 的卡 → false", () => {
    expect(isPlanListResult({ seq: 1, ts: null, type: "TOOL_RESULT", payload: { ui: "card", ok: false, content: { card: { kind: "generic", form: "plan_list" } } } })).toBe(false);
  });
  it("别的卡（非 plan_list）→ false", () => {
    expect(isPlanListResult({ seq: 1, ts: null, type: "TOOL_RESULT", payload: { ui: "card", ok: true, content: { card: { kind: "generic", form: "question" } } } })).toBe(false);
  });
});

describe("foldPlanListCards：最新一条覆盖此前所有", () => {
  it("同名工具连续推进 → 只留最新", () => {
    const evs = [planResult(1, "update_plan_item"), planResult(2, "update_plan_item"), planResult(3, "update_plan_item")];
    const out = foldPlanListCards(evs);
    expect(out).toHaveLength(1);
    expect(out[0].seq).toBe(3);
  });
  it("换名（propose→update）也覆盖", () => {
    const evs = [planResult(1, "propose_plan"), planResult(2, "update_plan_item")];
    const out = foldPlanListCards(evs);
    expect(out).toHaveLength(1);
    expect(out[0].seq).toBe(2);
  });
  it("其余事件原样透传，顺序不变", () => {
    const evs = [other(1), planResult(2, "propose_plan"), other(3), planResult(4, "update_plan_item"), other(5)];
    const out = foldPlanListCards(evs);
    expect(out.map((e) => e.seq)).toEqual([1, 3, 4, 5]);
  });
  it("无计划卡 → 原样返回", () => {
    const evs = [other(1), other(2)];
    expect(foldPlanListCards(evs).map((e) => e.seq)).toEqual([1, 2]);
  });
  it("只有一条计划卡 → 保留", () => {
    const evs = [other(1), planResult(2, "propose_plan")];
    expect(foldPlanListCards(evs).map((e) => e.seq)).toEqual([1, 2]);
  });
});