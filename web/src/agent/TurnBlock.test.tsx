// TurnBlock.tsx（一轮 = 一条用户消息 + Pilot 在它下面做的一切）直挂单测（2026-12-19 测试债 debt-e）。
// 此前 bench-turn / bench-turn-tail 两个 testid 在测试里零引用（audit ③ 在册），本文件补上直连边。
// Turn 不手拼：一律走生产管线 foldToolCalls → groupTurns 造（与 PilotPanel 同一条路径），
// 钉 TurnBlock 自己的四件事：
//   · data-live 与「本轮仍在运行」尾句只在「最后一轮 + running」同时成立时出现；
//   · 心跳 now 只传给 live 的那一轮——轮次结束后折叠头不报「正在执行中」与整轮时长；
//   · turn.user 画成「你的提问」块（本轮起点）；正文 TEXT 留在轮次层，不折进步骤块；
//   · APPROVAL_REQ 的审批回传只认信封里的 tool_call_id；已决的决策翻成标签、按钮撤掉。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import TurnBlock from "./TurnBlock";
import { foldToolCalls, groupTurns } from "./turns";
import type { AgentEvent } from "./sse";
import type { Turn } from "./turns";

// antd 响应式观察器要 matchMedia，jsdom 没有（每个测试文件自己补，与全仓同款）。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

const T0 = "2026-12-19T02:00:00+00:00";
/** 心跳：轮首之后 60 秒——「1 分」与步骤行「60 秒」两个期望读数都由它派生。 */
const NOW = Date.parse(T0) + 60_000;

function ev(type: string, payload: Record<string, unknown> = {}, seq = 1, ts: string | null = T0): AgentEvent {
  return { seq, ts, type, payload };
}

/** 走生产合流管线造 Turn（与 PilotPanel 同一条 foldToolCalls → groupTurns 路径）。 */
function turnOf(events: AgentEvent[]): Turn {
  const turns = groupTurns(foldToolCalls(events));
  expect(turns).toHaveLength(1);
  return turns[0];
}

type TurnBlockProps = Parameters<typeof TurnBlock>[0];

function view(turn: Turn, over: Partial<TurnBlockProps> = {}): void {
  render(
    <TurnBlock turn={turn} isLast running effects={{}}
      approvalDecisions={new Map<string, string>()} now={NOW} {...over} />,
  );
}

beforeEach(cleanup);

describe("TurnBlock · live 判定与尾句", () => {
  it("data-live=1 与「本轮仍在运行」尾句只在最后一轮 + running 时出现", () => {
    const turn = turnOf([ev("USER", { text: "建一个登录接口" }, 1)]);
    view(turn);
    expect(screen.getByTestId("bench-turn").getAttribute("data-live")).toBe("1");
    expect(screen.getByTestId("bench-turn-tail").textContent)
      .toContain("本轮仍在运行，等待下一条事件…");

    cleanup();
    view(turn, { running: false });
    expect(screen.getByTestId("bench-turn").getAttribute("data-live")).toBe("0");
    expect(screen.queryByTestId("bench-turn-tail")).toBeNull();

    cleanup();
    view(turn, { isLast: false });
    expect(screen.getByTestId("bench-turn").getAttribute("data-live")).toBe("0");
    expect(screen.queryByTestId("bench-turn-tail")).toBeNull();
  });
});

describe("TurnBlock · 轮内版式", () => {
  it("turn.user 画成「你的提问」块（本轮起点）", () => {
    const turn = turnOf([ev("USER", { text: "帮我查一下订单接口" }, 1)]);
    view(turn);
    expect(screen.getByText("你的提问")).toBeTruthy();
    expect(screen.getByText("帮我查一下订单接口")).toBeTruthy();
  });

  it("挂起的工具调用：live 轮折叠头报「正在执行中」与整轮时长；轮次结束后整块不画", () => {
    const turn = turnOf([
      ev("USER", { text: "跑一下" }, 1),
      ev("TOOL_CALL", { tool_name: "case_run", args: { id: 7 }, tool_call_id: "tc1" }, 2),
    ]);
    view(turn);
    const group = screen.getByTestId("bench-step-group");
    expect(within(group).getByText("正在执行中 · 1 分")).toBeTruthy();
    expect(screen.getByTestId("tool-pending")).toBeTruthy(); // 结果没回来的那一步标「执行中」

    cleanup();
    view(turn, { running: false });
    const cold = screen.getByTestId("bench-step-group");
    expect(cold.textContent).not.toContain("正在执行中");
    // 「执行中…」跟着**信封**走（结果没回来就一直在），轮次结束收掉的是时长那格：
    // 挂起步不拿页面挂载时刻量一个一直在涨的假时长（stepMeta.stepSeconds 的纪律）。
    expect(within(cold).getByTestId("tool-pending")).toBeTruthy();
    expect(within(cold).queryByText(/\d+ 秒/)).toBeNull();
  });

  it("正文 TEXT 留在轮次层，不折进步骤块（答案要读完）", () => {
    const turn = turnOf([
      ev("USER", { text: "为什么" }, 1),
      ev("TEXT", { text: "因为这样设计。" }, 2),
    ]);
    view(turn);
    expect(screen.queryByTestId("bench-step-group")).toBeNull();
    expect(screen.getByText("因为这样设计。")).toBeTruthy();
  });
});

describe("TurnBlock · 审批接线", () => {
  it("APPROVAL_REQ：onApproval 收到（信封里的 tool_call_id, 决策）；已决翻标签、按钮撤掉", () => {
    const turn = turnOf([
      ev("APPROVAL_REQ", { tool_call_id: "tc1", tool_name: "case_delete", args: { id: 1 } }, 1),
    ]);
    const onApproval = vi.fn();
    view(turn, { onApproval });
    fireEvent.click(screen.getByTestId("approval-once"));
    expect(onApproval).toHaveBeenCalledWith("tc1", "once");

    cleanup();
    view(turn, { approvalDecisions: new Map<string, string>([["tc1", "deny"]]) });
    expect(screen.getByTestId("approval-decided").textContent).toContain("已拒绝");
    expect(screen.queryByTestId("approval-once")).toBeNull();
  });
});
