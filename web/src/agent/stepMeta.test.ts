// 步骤行读数的口径（2026-12-04 会话流改版）。这里钉的是「行上那几个字从哪来」：
// 状态只认结果信封的 ok，时长只认两个 ts 之差，摘要只认参数里真有的键——
// 信封没说的，宁可空着，也不许编一个看着像实测的数。
import { describe, expect, it } from "vitest";
import { argsSummary, fmtDuration, isStepEvent, spanSeconds, stepSeconds, stepState } from "./stepMeta";
import type { AgentEvent } from "./sse";

const ev = (seq: number, type: string, payload: Record<string, unknown> = {}, ts: string | null = "2026-12-04T10:00:00+08:00"): AgentEvent =>
  ({ seq, ts, type, payload });

describe("isStepEvent", () => {
  it("THINKING 与工具调用/普通结果是步骤；卡片结果与计划列表合流结果不是", () => {
    expect(isStepEvent(ev(1, "THINKING", { text: "先看有哪些环境" }))).toBe(true);
    expect(isStepEvent(ev(2, "TOOL_CALL", { tool_name: "api_list" }))).toBe(true);
    expect(isStepEvent(ev(3, "TOOL_RESULT", { tool_name: "api_list", ok: true }))).toBe(true);
    expect(isStepEvent(ev(4, "TOOL_RESULT", { ui: "card", ok: true, content: { card: { kind: "generic", form: "question" } } }))).toBe(false);
    expect(isStepEvent(ev(5, "TEXT", { text: "答案" }))).toBe(false);
    expect(isStepEvent(ev(6, "USER", { text: "问" }))).toBe(false);
  });
});

describe("stepState", () => {
  it("调用在场、结果没回 = run；结果 ok=true/false = ok/fail", () => {
    const call = ev(1, "TOOL_CALL", { tool_name: "api_list" });
    expect(stepState(call)).toBe("run");
    expect(stepState(call, ev(2, "TOOL_RESULT", { ok: true }))).toBe("ok");
    expect(stepState(call, ev(2, "TOOL_RESULT", { ok: false }))).toBe("fail");
  });

  it("结果到场但信封没带 ok = none，不替它猜一个成功", () => {
    const call = ev(1, "TOOL_CALL", { tool_name: "api_list" });
    expect(stepState(call, ev(2, "TOOL_RESULT", { content: {} }))).toBe("none");
  });

  it("只有结果（历史截断/单测直挂）→ 状态从它自己的 ok 读；THINKING 落定即视为已过去", () => {
    expect(stepState(ev(3, "TOOL_RESULT", { ok: false, error: "炸了" }))).toBe("fail");
    expect(stepState(ev(4, "THINKING", { text: "想了一下" }))).toBe("ok");
  });
});

describe("argsSummary", () => {
  it("优先点名信息键，其余按原顺序补满 3 个，超出的如实报「等 N 项」", () => {
    expect(argsSummary({ page: 1, keyword: "订单", size: 20, extra: 1, more: 2 }))
      .toBe("keyword=订单 · page=1 · size=20 等 2 项");
  });

  it("长字符串压掉换行并截到 48 字；数组/对象报规模而不是把内容摊开", () => {
    const s = argsSummary({ command: "cd /x &&\n  pytest  -q" });
    expect(s).toBe("command=cd /x && pytest -q");
    expect(argsSummary({ ids: [1, 2, 3] })).toBe("ids=[3 项]");
    expect(argsSummary({ body: { a: 1, b: 2 } })).toBe("body={2 字段}");
  });

  it("没有参数形状就回空串：行上不编内容", () => {
    expect(argsSummary(undefined)).toBe("");
    expect(argsSummary(null)).toBe("");
    expect(argsSummary("不是对象")).toBe("");
    expect(argsSummary({})).toBe("");
    expect(argsSummary([])).toBe("");
  });

  it("null 值说「空」而不是省略掉这个键（省略=说它没被传）", () => {
    expect(argsSummary({ name: null })).toBe("name=空");
  });
});

describe("spanSeconds / stepSeconds / fmtDuration", () => {
  it("两端都读得出才报数；任一端读不出、或结果早于调用，一律 null", () => {
    expect(spanSeconds("2026-12-04T10:00:00+08:00", "2026-12-04T10:00:03+08:00")).toBe(3);
    expect(spanSeconds(null, "2026-12-04T10:00:03+08:00")).toBeNull();
    expect(spanSeconds("2026-12-04T10:00:00+08:00", "")).toBeNull();
    expect(spanSeconds("2026-12-04T10:00:05+08:00", "2026-12-04T10:00:00+08:00")).toBeNull();
  });

  it("在跑的那一步按「现在」算，结果回来改用两端实测差", () => {
    const call = ev(1, "TOOL_CALL", { tool_name: "api_list" }, "2026-12-04T10:00:00+08:00");
    const at = Date.parse("2026-12-04T10:00:12+08:00");
    expect(stepSeconds(call, undefined, at)).toBe(12);
    expect(stepSeconds(call, ev(2, "TOOL_RESULT", { ok: true }, "2026-12-04T10:00:09+08:00"))).toBe(9);
    // ts 全空的信封（历史里读不出时刻）：没有时长这个读数，不是 0 秒
    expect(stepSeconds(ev(1, "TOOL_CALL", {}, null), undefined, at)).toBeNull();
  });

  it("宿主没表态「这一轮还在跑」（不传 now）→ 没结果的调用不报时长", () => {
    // 否则一个早已结束/被中断的挂起步，会拿页面挂载时刻量出一个一直在涨的假时长
    const call = ev(1, "TOOL_CALL", { tool_name: "api_list" }, "2026-12-04T10:00:00+08:00");
    expect(stepSeconds(call)).toBeNull();
  });

  it("THINKING 不报时长：它没有结果信封，也就没有可测的终点", () => {
    const think = ev(1, "THINKING", { text: "先看有哪些环境" }, "2026-12-04T10:00:00+08:00");
    expect(stepSeconds(think, undefined, Date.parse("2026-12-04T10:01:45+08:00"))).toBeNull();
  });

  it("分钟档带余秒；整分不带「0 秒」", () => {
    expect(fmtDuration(0)).toBe("0 秒");
    expect(fmtDuration(59)).toBe("59 秒");
    expect(fmtDuration(120)).toBe("2 分");
    expect(fmtDuration(125)).toBe("2 分 5 秒");
  });
});
