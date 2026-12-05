// EventCard 的卡片协议分支：ui="card" 走 renderCard；未注册 kind 落折叠 JSON + 人话（不白屏）。
import { beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import EventCard from "./EventCard";
import "./cards"; // 内置渲染器注册副作用
import type { AgentEvent } from "./sse";
import type { CardContext } from "./cards";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

const ctx: CardContext = { onUserMessage: () => undefined, busy: false };

function ev(payload: Record<string, unknown>, seq = 1): AgentEvent {
  return { seq, ts: null, type: "TOOL_RESULT", payload };
}

beforeEach(cleanup);

describe("EventCard 的 TOOL_RESULT(ui=card) 分支", () => {
  it("已注册 kind → 走卡片渲染而不是默认 JSON 折叠", () => {
    render(
      <EventCard
        effects={{}}
        cardCtx={ctx}
        ev={ev({
          tool_name: "propose_scenario_plans", ok: true, ui: "card",
          content: { card: { kind: "scenario_plans", plans: [{ name: "甲方案", intent: "i", est_steps: ["s1"] }] } },
        })}
      />,
    );
    expect(screen.getByTestId("scenario-plans-card")).toBeTruthy();
    expect(screen.queryByTestId("tool-json")).toBeNull();
  });

  it("未注册 kind（report_summary）→ 「暂不支持的卡片类型」人话 + 折叠原始 JSON，不白屏", () => {
    render(
      <EventCard
        effects={{}}
        cardCtx={ctx}
        ev={ev({ tool_name: "x", ok: true, ui: "card", content: { card: { kind: "report_summary", foo: 1 } } })}
      />,
    );
    expect(screen.getByText(/暂不支持的卡片类型/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("tool-expand"));
    expect(screen.getByTestId("tool-json").textContent).toContain("report_summary");
  });

  it("没有 ui=card 的普通 TOOL_RESULT 不受影响（默认 JSON 折叠）", () => {
    render(<EventCard effects={{}} ev={ev({ tool_name: "search_tools", ok: true, content: { items: [] } })} />);
    expect(screen.getByTestId("tool-expand")).toBeTruthy();
    expect(screen.queryByTestId("scenario-plans-card")).toBeNull();
  });
});

// 效果徽标的三态：只认 /agent/tools 给的真读数。这张表是 start() 里异步拉的，失败时// 整张清空（bench.tsx:109）——若把「查不到」当「read」，一次拉取失败就把写工具全涂成
// 蓝色「只读」，而同一轮会话的 APPROVAL_REQ 卡还写着「等待审批：写工具」。
describe("EventCard 的工具效果徽标", () => {
  const tool = (name: string, effects: Record<string, "read" | "write" | "destructive">) =>
    render(<EventCard effects={effects} ev={ev({ tool_name: name, ok: true, content: {} })} />);

  it("表里有才报对应态：read/write/destructive 三种文案各自落地", () => {
    tool("search_tools", { search_tools: "read" });
    expect(screen.getByText("只读")).toBeTruthy();
    cleanup();
    tool("case_create", { case_create: "write" });
    expect(screen.getByText("写入")).toBeTruthy();
    cleanup();
    tool("case_delete", { case_delete: "destructive" });
    expect(screen.getByText("破坏性")).toBeTruthy();
  });

  it("效果表缺失 → 「效果未知」，绝不降级成「只读」", () => {
    tool("case_create", {}); // 空表 = /agent/tools 那一路失败
    expect(screen.getByText("效果未知")).toBeTruthy();
    expect(screen.queryByText("只读")).toBeNull();
  });

  it("表里有别人但没这个工具 → 同样算未知，不拿默认值补一个「只读」", () => {
    tool("case_create", { search_tools: "read" });
    expect(screen.getByText("效果未知")).toBeTruthy();
    expect(screen.queryByText("只读")).toBeNull();
  });
});

// 审批卡（D263）：ASK 的写工具在此挂起。卡片只陈述事实并给出回传按钮；
// 「中断/重新开始」是页顶的钮，不在这张卡里许诺（卡片许诺同屏禁用/不存在的钮=假门）。
describe("APPROVAL_REQ 审批卡", () => {
  const approval = (extra: Partial<Parameters<typeof EventCard>[0]> = {}) =>
    render(
      <EventCard
        effects={{}}
        cardCtx={ctx}
        ev={{ seq: 1, ts: null, type: "APPROVAL_REQ",
          payload: { run_id: "r1", tool_call_id: "tc1", tool_name: "case_delete", args: { id: 1 } } }}
        {...extra}
      />,
    );

  it("挂起提示 + 工具名 + 参数在卡上；没接回传时只说「需要页面确认」", () => {
    approval();
    const card = screen.getByTestId("approval-card");
    expect(card.textContent).toContain("需要你在页面上确认");
    expect(card.textContent).toContain("case_delete");
    expect(card.textContent).toContain("id");
  });
});

// ── 会话流静默化改版（2026-11-21）────────────────────────────────────────────
// 事件名徽标（TOOL_CALL/TOOL_RESULT）整块下线：口径改由 chip 文案 + 成败标签承担。
// 这里钉的是「徽标没了之后，哪些话必须还在」，以及三种到场形状各画什么。
describe("工具 chip（徽标下线的替代口径）", () => {
  const ev2 = (payload: Record<string, unknown>, type = "TOOL_CALL", seq = 1): AgentEvent =>
    ({ seq, ts: "2026-11-21T10:00:00+08:00", type, payload });

  it("不再出现大写事件名徽标", () => {
    render(<EventCard effects={{}} ev={ev2({ tool_name: "search_tools", ok: true, content: {} }, "TOOL_RESULT")} />);
    expect(screen.queryByTestId("event-kind")).toBeNull();
    expect(screen.getByTestId("event-card").textContent).not.toContain("TOOL_RESULT");
  });

  it("只有 TOOL_CALL → 「执行中…」，且不凭空编一个返回块", () => {
    render(<EventCard effects={{ create_api_case: "write" }} ev={ev2({ tool_name: "create_api_case", args: { a: 1 } })} />);
    expect(screen.getByTestId("tool-pending").textContent).toContain("执行中");
    const labels = screen.getAllByTestId("tool-expand").map((n) => n.textContent);
    expect(labels).toEqual(["参数"]); // 没有结果就没有「返回结果」那一栏
    expect(screen.getByTestId("event-card").textContent).not.toContain("成功");
  });

  it("调用 + 配对结果 → 一屏之内同时有工具名、效果、成败，且不再说「执行中」", () => {
    render(
      <EventCard
        effects={{ create_api_case: "write" }}
        ev={ev2({ tool_name: "create_api_case", args: { a: 1 } })}
        result={ev2({ tool_name: "create_api_case", ok: true, content: { id: "x" } }, "TOOL_RESULT", 2)}
      />,
    );
    const t = screen.getByTestId("event-card").textContent!;
    expect(t).toContain("create_api_case");
    expect(t).toContain("写入");
    expect(t).toContain("成功");
    expect(screen.queryByTestId("tool-pending")).toBeNull();
    expect(screen.getAllByTestId("tool-expand").map((n) => n.textContent)).toEqual(["参数", "返回结果"]);
  });

  it("只有 TOOL_RESULT（历史被截断/单测直挂）→ 只画返回块，不补一个假参数块", () => {
    render(<EventCard effects={{}} ev={ev2({ tool_name: "search_tools", ok: false, error: "炸了" }, "TOOL_RESULT")} />);
    expect(screen.getAllByTestId("tool-expand").map((n) => n.textContent)).toEqual(["返回结果"]);
    expect(screen.getByTestId("event-card").textContent).toContain("失败");
  });

  it("结果带 produced → chip 上报「产出 N 个资源」（与右栏同一份数据）", () => {
    render(
      <EventCard
        effects={{ api_definition_create: "write" }}
        ev={ev2({ tool_name: "api_definition_create", args: {} })}
        result={ev2({ tool_name: "api_definition_create", ok: true, content: {}, produced: [{ kind: "api_definition", id: "d1", name: "查询订单" }] }, "TOOL_RESULT", 2)}
      />,
    );
    expect(screen.getByTestId("tool-produced").textContent).toContain("产出 1 个资源");
  });

  it("空 produced 数组不说「产出 0 个资源」（那等于宣布一件没发生的事）", () => {
    render(
      <EventCard
        effects={{}}
        ev={ev2({ tool_name: "search_tools", args: {} })}
        result={ev2({ tool_name: "search_tools", ok: true, content: {}, produced: [] }, "TOOL_RESULT", 2)}
      />,
    );
    expect(screen.queryByTestId("tool-produced")).toBeNull();
  });

  it("THINKING 不再刷大写标签，折叠头是人话", () => {
    render(<EventCard effects={{}} ev={ev2({ text: "先看看有哪些环境" }, "THINKING")} />);
    expect(screen.queryByTestId("event-kind")).toBeNull();
    expect(screen.getByTestId("event-card").textContent).toContain("思考中");
  });
});

// ── D263 审批门：三档回传 / 已决只读 / 没接宿主不画假门 ─────────────────────
describe("EventCard 的审批门（D263）", () => {
  const req = (payload: Record<string, unknown> = {}): AgentEvent => ({
    seq: 1, ts: null, type: "APPROVAL_REQ",
    payload: {
      run_id: "r1", tool_call_id: "tc1", tool_name: "api_definition_create",
      args: { name: "订单查询" }, ...payload,
    },
  });

  it("待批 + 宿主接了回传 → 三档按钮，tool_call_id 与决策逐字回传", () => {
    const got: [string, string][] = [];
    render(<EventCard effects={{}} ev={req()}
      onApproval={(id, d) => got.push([id, d])} />);
    fireEvent.click(screen.getByTestId("approval-once"));
    fireEvent.click(screen.getByTestId("approval-session"));
    fireEvent.click(screen.getByTestId("approval-deny"));
    expect(got).toEqual([["tc1", "once"], ["tc1", "session"], ["tc1", "deny"]]);
  });

  it("已决（回放里有 APPROVAL_DECISION）→ 只读徽标，不再画按钮", () => {
    render(<EventCard effects={{}} ev={req()} onApproval={() => undefined}
      approvalDecision="deny" />);
    expect(screen.getByTestId("approval-decided").textContent).toContain("已拒绝");
    expect(screen.queryByTestId("approval-once")).toBeNull();
    expect(screen.queryByTestId("approval-deny")).toBeNull();
  });

  it("宿主没接审批（旧宿主/只读预览）→ 不画假按钮，只陈述需要页面确认", () => {
    render(<EventCard effects={{}} ev={req()} />);
    expect(screen.queryByTestId("approval-once")).toBeNull();
    expect(screen.getByTestId("approval-card").textContent).toContain("需要你在页面上确认");
  });

  it("回传在途（approvalBusy）→ 三档按钮全禁用，防连点", () => {
    render(<EventCard effects={{}} ev={req()} onApproval={() => undefined} approvalBusy />);
    for (const id of ["approval-once", "approval-session", "approval-deny"]) {
      expect((screen.getByTestId(id) as HTMLButtonElement).disabled).toBe(true);
    }
  });
});

// ── variant="step"（2026-12-04 时间线读法）─────────────────────────────────
// 这里钉的是「换一种读法不许换一套判定」：行上的状态、时长、摘要全部来自 stepMeta，
// 与 card 变体共用效果词与成败词；未知就说未知，没带 ts 就不报时长。
describe('EventCard 的 variant="step" 分支', () => {
  const T0 = "2026-12-04T10:00:00+08:00";
  const T1 = "2026-12-04T10:00:07+08:00";
  const call = (seq: number, payload: Record<string, unknown>, ts: string | null = T0): AgentEvent =>
    ({ seq, ts, type: "TOOL_CALL", payload });
  const res = (seq: number, payload: Record<string, unknown>, ts: string | null = T1): AgentEvent =>
    ({ seq, ts, type: "TOOL_RESULT", payload });

  it("调用 + 结果 → 一行之内有工具名、效果词、成败、参数摘要与实测时长", () => {
    render(<EventCard effects={{ api_list: "read" }} variant="step"
      ev={call(1, { tool_name: "api_list", args: { keyword: "订单" } })}
      result={res(2, { ok: true, content: { items: [] } })} />);
    const t = screen.getByTestId("event-card").textContent!;
    expect(t).toContain("api_list");
    expect(t).toContain("只读");
    expect(t).toContain("成功");
    expect(t).toContain("keyword=订单");
    expect(t).toContain("7 秒");
    expect(screen.queryByTestId("tool-pending")).toBeNull();
  });

  it("结果没回 → 「执行中…」挂在 tool-pending 上，展开钮只说「参数」", () => {
    render(<EventCard effects={{ api_list: "read" }} variant="step" now={Date.parse(T0) + 3000}
      ev={call(1, { tool_name: "api_list", args: {} })} />);
    expect(screen.getByTestId("tool-pending").textContent).toContain("执行中");
    expect(screen.getByTestId("event-card").textContent).not.toContain("成功");
    expect(screen.getByTestId("tool-expand").textContent).toBe("参数");
    // 参数是空对象：行上不编一个摘要出来
    expect(screen.getByTestId("event-card").textContent).not.toContain("=");
  });

  it("展开钮就地换出深色代码块，收起时代码块不在 DOM（默认一行，密度优先）", () => {
    render(<EventCard effects={{ api_list: "read" }} variant="step"
      ev={call(1, { tool_name: "api_list", args: { keyword: "订单" } })}
      result={res(2, { ok: true, content: { items: [] } })} />);
    expect(screen.queryByTestId("tool-json")).toBeNull();
    fireEvent.click(screen.getByTestId("tool-expand"));
    expect(screen.getByTestId("tool-expand").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByTestId("tool-json")).toHaveLength(2);
    fireEvent.click(screen.getByTestId("tool-expand"));
    expect(screen.queryByTestId("tool-json")).toBeNull();
  });

  it("结果到场但没带 ok → 如实说「结果未带成败」，不借绿色的「成功」", () => {
    render(<EventCard effects={{}} variant="step"
      ev={call(1, { tool_name: "api_list", args: {} })}
      result={res(2, { content: {} })} />);
    expect(screen.getByTestId("event-card").textContent).toContain("结果未带成败");
    expect(screen.getByTestId("event-card").textContent).not.toContain("成功");
  });

  it("ts 读不出来 → 整块不报时长（而不是报一个看着像实测的 0 秒）", () => {
    render(<EventCard effects={{}} variant="step"
      ev={call(1, { tool_name: "api_list", args: {} }, null)}
      result={res(2, { ok: true, content: {} }, null)} />);
    expect(screen.getByTestId("event-card").textContent).not.toContain("秒");
  });

  it("效果表没登记这个工具 → 「效果未知」，且不降级成「只读」", () => {
    render(<EventCard effects={{ other_tool: "read" }} variant="step"
      ev={call(1, { tool_name: "api_list", args: {} })}
      result={res(2, { ok: true, content: {} })} />);
    const t = screen.getByTestId("event-card").textContent!;
    expect(t).toContain("效果未知");
    expect(t).not.toContain("只读");
  });

  it("THINKING 一行只说「思考」，不替它编成败", () => {
    render(<EventCard effects={{}} variant="step"
      ev={{ seq: 1, ts: T0, type: "THINKING", payload: { text: "先看有哪些环境" } }} />);
    const t = screen.getByTestId("event-card").textContent!;
    expect(t).toContain("思考");
    expect(t).not.toContain("成功");
    expect(t).not.toContain("执行中");
  });

  it("卡片结果即使宿主按 step 变体渲染，也仍走整幅卡片分支（不能被折成一行）", () => {
    render(<EventCard effects={{}} cardCtx={ctx} variant="step"
      ev={res(1, {
        tool_name: "ask_user", ui: "card", ok: true,
        content: { card: { kind: "generic", form: "question", question: "部到哪个环境？", options: ["预发"] } },
      })} />);
    expect(screen.getByTestId("question-card")).toBeTruthy();
    expect(screen.queryByTestId("tool-expand")).toBeNull();
  });

  it("USER 块保留原文（改版只换版式，一个字不改口径）", () => {
    render(<EventCard effects={{}} variant="step"
      ev={{ seq: 1, ts: null, type: "USER", payload: { text: "帮我建一个查询订单接口" } }} />);
    expect(screen.getByTestId("event-card").textContent).toContain("帮我建一个查询订单接口");
  });
});
