// turns.ts 的配对口径。这里钉的是「什么并进一行、什么绝不并」——
// 合错了会把一次调用的成败贴到另一次调用上，比多画一行严重得多。
import { describe, expect, it } from "vitest";
import { foldToolCalls, groupTurns } from "./turns";
import type { AgentEvent } from "./sse";

const ev = (seq: number, type: string, payload: Record<string, unknown> = {}): AgentEvent =>
  ({ seq, ts: "2026-11-21T10:00:00+08:00", type, payload });

const call = (seq: number, name: string, id?: string) =>
  ev(seq, "TOOL_CALL", { tool_name: name, args: { q: seq }, ...(id ? { tool_call_id: id } : {}) });
const result = (seq: number, name: string, id?: string, ok = true) =>
  ev(seq, "TOOL_RESULT", { tool_name: name, ok, ...(id ? { tool_call_id: id } : {}), content: { items: [] } });

describe("foldToolCalls", () => {
  it("带 tool_call_id 的调用与结果合成一条，结果信封不再单独出现", () => {
    const out = foldToolCalls([call(1, "api_list", "c1"), result(2, "api_list", "c1")]);
    expect(out).toHaveLength(1);
    expect(out[0].ev.seq).toBe(1);
    expect(out[0].result?.seq).toBe(2);
  });

  it("结果还没回来 → 只有调用，result 为 undefined（chip 停在执行中）", () => {
    const out = foldToolCalls([call(1, "api_list", "c1")]);
    expect(out).toHaveLength(1);
    expect(out[0].result).toBeUndefined();
  });

  it("无 id 时按同名 FIFO 配对；两次同名调用各吃各的结果，不串", () => {
    const out = foldToolCalls([call(1, "api_list"), call(2, "api_list"), result(3, "api_list"), result(4, "api_list")]);
    const tools = out.filter((x) => x.ev.type === "TOOL_CALL");
    expect(tools).toHaveLength(2);
    expect(tools[0].result?.seq).toBe(3);
    expect(tools[1].result?.seq).toBe(4);
    expect(out).toHaveLength(2); // 两条结果都被吃掉
  });

  it("无 id 且调用数多于结果数：多出来的那次调用留在执行中，不拿别人的结果凑", () => {
    const out = foldToolCalls([call(1, "api_list"), call(2, "api_list"), result(3, "api_list")]);
    const tools = out.filter((x) => x.ev.type === "TOOL_CALL");
    expect(tools[0].result?.seq).toBe(3);
    expect(tools[1].result).toBeUndefined();
  });

  it("配不上对的结果原样保留（历史截断/单测直挂时仍要能看返回）", () => {
    const out = foldToolCalls([result(9, "api_list")]);
    expect(out).toHaveLength(1);
    expect(out[0].ev.type).toBe("TOOL_RESULT");
    expect(out[0].result).toBeUndefined();
  });

  it("卡片结果（ui=card）绝不并进 chip：它有自己的整幅渲染", () => {
    const card = ev(2, "TOOL_RESULT", {
      tool_name: "ask_user", tool_call_id: "c1", ok: true, ui: "card",
      content: { card: { kind: "generic", form: "question", question: "部到哪？" } },
    });
    const out = foldToolCalls([call(1, "ask_user", "c1"), card]);
    expect(out).toHaveLength(2);
    expect(out[0].result).toBeUndefined();
    expect(out[1].ev.seq).toBe(2);
  });

  it("其余事件原样透传且顺序不变（USER/TEXT 不被工具合流牵连）", () => {
    const out = foldToolCalls([
      ev(1, "USER", { text: "帮我看看" }),
      call(2, "api_list", "c1"),
      result(3, "api_list", "c1"),
      ev(4, "TEXT", { text: "查到了" }),
    ]);
    expect(out.map((x) => x.ev.seq)).toEqual([1, 2, 4]);
  });

  it("同 id 在两轮里重复（假网关每轮都回 tc_1）：按顺序配对自己那一轮的结果，不 last-wins", () => {
    // 2026-12-04 实测缺陷：byId 曾是单值 Map，后一条结果覆盖前一条，
    // 于是第 1 轮的调用配上第 2 轮的结果，第 1 轮的结果沦为孤条 → 一次工具画成两行。
    const out = foldToolCalls([
      call(1, "env_list", "tc_1"), result(2, "env_list", "tc_1"),
      call(3, "env_list", "tc_1"), result(4, "env_list", "tc_1"),
    ]);
    expect(out).toHaveLength(2);
    expect(out[0].ev.seq).toBe(1);
    expect(out[0].result?.seq).toBe(2);
    expect(out[1].ev.seq).toBe(3);
    expect(out[1].result?.seq).toBe(4);
  });

  it("结果排在调用之前（截断历史里只剩结果）→ 不硬凑成一对，各自成行", () => {
    const out = foldToolCalls([result(1, "env_list", "tc_1"), call(2, "env_list", "tc_1")]);
    expect(out.map((x) => x.ev.seq)).toEqual([1, 2]);
    expect(out[1].result).toBeUndefined();
  });

  it("RUN_END 透传（它是状态信号，渲染侧自己 return null）", () => {
    const out = foldToolCalls([ev(1, "RUN_END", { status: "DONE" })]);
    expect(out).toHaveLength(1);
  });
});

// groupTurns 的口径（2026-12-04 会话流改版）：一条 USER 起一轮，相邻步骤并进同一个折叠块，
// 而正文/卡片/审批留在轮次层。这里钉的是「什么被折进去、什么绝不」——
// 把审批卡或 ask_user 卡折起来，等于把用户唯一的出口收进一个默认收起的块里。
describe("groupTurns", () => {
  const pair = (seq: number, name: string, id: string) => [
    { ev: call(seq, name, id), result: result(seq + 1, name, id) },
  ];

  it("USER 切轮；一条 USER 之前的历史归进头轮，一个事件都不丢", () => {
    const turns = groupTurns([
      { ev: ev(1, "TEXT", { text: "被截断的历史" }) },
      { ev: ev(2, "USER", { text: "新一轮" }) },
    ]);
    expect(turns.map((t) => t.key)).toEqual([-1, 2]);
    expect(turns[0].user).toBeUndefined();
    expect(turns[1].user?.ev.payload.text).toBe("新一轮");
  });

  it("相邻步骤合成一个块；中间夹一段正文就切成两块（正文是答案，不能被折进上一块）", () => {
    const turns = groupTurns([
      { ev: ev(1, "USER", { text: "建个接口" }) },
      { ev: ev(2, "THINKING", { text: "先看有什么" }) },
      ...pair(3, "api_list", "c1"),
      { ev: ev(5, "TEXT", { text: "先查到了" }) },
      ...pair(6, "api_create", "c2"),
    ]);
    const t = turns[0];
    expect(t.nodes.map((n) => n.kind)).toEqual(["steps", "node", "steps"]);
    if (t.nodes[0].kind === "steps") expect(t.nodes[0].items).toHaveLength(2);
    if (t.nodes[2].kind === "steps") expect(t.nodes[2].items).toHaveLength(1);
    expect(t.toolCount).toBe(2);
    expect(t.thinkCount).toBe(1);
  });

  it("卡片结果与审批卡留在轮次层，绝不进折叠块", () => {
    const turns = groupTurns([
      { ev: ev(1, "USER", { text: "问一句" }) },
      { ev: ev(2, "TOOL_CALL", { tool_name: "api_list" }, ) },
      { ev: ev(3, "TOOL_RESULT", { ui: "card", ok: true, content: { card: { kind: "generic", form: "question", question: "部哪", options: [] } } }) },
      { ev: ev(4, "APPROVAL_REQ", { tool_name: "api_delete", tool_call_id: "c9" }) },
    ]);
    expect(turns[0].nodes.map((n) => n.kind)).toEqual(["steps", "node", "node"]);
  });

  it("pending 只认「调用在场、结果没回」；结果回来后就地翻面", () => {
    const open = groupTurns([{ ev: ev(1, "USER", {}) }, { ev: ev(2, "TOOL_CALL", { tool_name: "api_list", tool_call_id: "c1" }) }]);
    expect(open[0].pending).toBe(true);
    const done = groupTurns([{ ev: ev(1, "USER", {}) }, ...pair(2, "api_list", "c1")]);
    expect(done[0].pending).toBe(false);
  });

  it("时长读数：首末带 ts 的信封才记；ts 全空 = null 而不是 0", () => {
    // 本文件的 ev() 钉死了同一个 ts（配对测试不关心时刻），这里要逐条给时刻就自己造信封
    const at = (seq: number, type: string, ts: string | null): AgentEvent =>
      ({ seq, ts, type, payload: {} });
    const t = groupTurns([
      { ev: at(1, "USER", "2026-12-04T10:00:00+08:00") },
      { ev: at(2, "TEXT", "2026-12-04T10:00:20+08:00") },
    ])[0];
    expect(t.firstTs).toBe("2026-12-04T10:00:00+08:00");
    expect(t.lastTs).toBe("2026-12-04T10:00:20+08:00");
    const noTs = groupTurns([{ ev: at(1, "USER", null) }])[0];
    expect(noTs.firstTs).toBeNull();
    expect(noTs.lastTs).toBeNull();
  });
});
