// agent/StepGroup.tsx（步骤折叠组）直挂单测（2026-12-19 测试债 debt-h）。
// 此前 TurnBlock.test.tsx 经整轮间接画到它，文件本身零直接 import。
// 钉它自己的五件事：
//  · 折叠头 parts 文案：toolCount>0 →「执行工具 N 次」，thinkCount>0 →「思考 N 段」，
//    两者都有用「 · 」串开；只有 THINKING 时只画「思考 N 段」，只有工具时只画「执行工具 N 次」；
//  · data-live 只在 live && pending（有 TOOL_CALL 结果没回来）时画 "1"，否则 "0"；
//  · live && pending 时画「正在执行中」，sec!==null 时带时长「 · N 秒/N 分」；
//  · 折叠 toggle：aria-expanded 随 open 翻，body 的 class 在 tpw-group-body 与
//    tpw-group-body is-collapsed 之间切换；
//  · renderStep 真的被每一项调到（不是只画头不画身）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import StepGroup from "./StepGroup";
import type { StepItem } from "./turns";
import type { AgentEvent } from "./sse";

const T0 = "2026-12-19T02:00:00+00:00";
const NOW = Date.parse(T0) + 60_000; // T0 后 60 秒 → fmtDuration(60) = "1 分"

function ev(type: string, payload: Record<string, unknown> = {}, seq = 1, ts: string | null = T0): AgentEvent {
  return { seq, ts, type, payload };
}

/** 一条工具调用（结果已回）。 */
function toolCall(seq: number): StepItem {
  return { ev: ev("TOOL_CALL", { tool_name: "case_run", tool_call_id: "tc" + seq }, seq),
    result: ev("TOOL_RESULT", { ok: true }, seq + 1) };
}

/** 一条挂起的工具调用（结果没回）。 */
function pendingToolCall(seq: number): StepItem {
  return { ev: ev("TOOL_CALL", { tool_name: "case_run", tool_call_id: "tc" + seq }, seq) };
}

/** 一条思考。 */
function thinking(seq: number): StepItem {
  return { ev: ev("THINKING", { text: "想一想" }, seq) };
}

beforeEach(cleanup);
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("StepGroup · parts 文案", () => {
  it("只有工具：画「执行工具 N 次」", () => {
    render(<StepGroup items={[toolCall(1), toolCall(2)]} seqKey={0} live={false} now={NOW}
      turnFirstTs={T0} renderStep={(item) => <div data-testid={"step-" + item.ev.seq}>{item.ev.type}</div>} />);
    expect(screen.getByText("执行工具 2 次")).toBeTruthy();
    expect(screen.queryByText(/思考/)).toBeNull();
  });

  it("只有思考：画「思考 N 段」", () => {
    render(<StepGroup items={[thinking(1), thinking(2), thinking(3)]} seqKey={0} live={false} now={NOW}
      turnFirstTs={T0} renderStep={(item) => <div data-testid={"step-" + item.ev.seq}>{item.ev.type}</div>} />);
    expect(screen.getByText("思考 3 段")).toBeTruthy();
    expect(screen.queryByText(/执行工具/)).toBeNull();
  });

  it("混合：用「 · 」串开", () => {
    render(<StepGroup items={[toolCall(1), thinking(2)]} seqKey={0} live={false} now={NOW}
      turnFirstTs={T0} renderStep={(item) => <div data-testid={"step-" + item.ev.seq}>{item.ev.type}</div>} />);
    expect(screen.getByText("执行工具 1 次 · 思考 1 段")).toBeTruthy();
  });
});

describe("StepGroup · data-live 与「正在执行中」", () => {
  it("live && pending（有 TOOL_CALL 结果没回）→ data-live=1 + 「正在执行中」+ 时长", () => {
    render(<StepGroup items={[pendingToolCall(1)]} seqKey={0} live now={NOW}
      turnFirstTs={T0} renderStep={(item) => <div data-testid={"step-" + item.ev.seq}>{item.ev.type}</div>} />);
    const group = screen.getByTestId("bench-step-group");
    expect(group.getAttribute("data-live")).toBe("1");
    expect(screen.getByText(/正在执行中/)).toBeTruthy();
    expect(screen.getByText(/1 分/)).toBeTruthy();
  });

  it("live 但无 pending（结果都回了）→ data-live=0，不画「正在执行中」", () => {
    render(<StepGroup items={[toolCall(1)]} seqKey={0} live now={NOW}
      turnFirstTs={T0} renderStep={(item) => <div data-testid={"step-" + item.ev.seq}>{item.ev.type}</div>} />);
    const group = screen.getByTestId("bench-step-group");
    expect(group.getAttribute("data-live")).toBe("0");
    expect(screen.queryByText(/正在执行中/)).toBeNull();
  });

  it("非 live → data-live=0，不画「正在执行中」", () => {
    render(<StepGroup items={[pendingToolCall(1)]} seqKey={0} live={false} now={NOW}
      turnFirstTs={T0} renderStep={(item) => <div data-testid={"step-" + item.ev.seq}>{item.ev.type}</div>} />);
    const group = screen.getByTestId("bench-step-group");
    expect(group.getAttribute("data-live")).toBe("0");
    expect(screen.queryByText(/正在执行中/)).toBeNull();
  });
});

describe("StepGroup · 折叠 toggle", () => {
  it("初始 open（live=true）：aria-expanded=true，body 无 is-collapsed", () => {
    render(<StepGroup items={[toolCall(1)]} seqKey={0} live now={NOW}
      turnFirstTs={T0} renderStep={(item) => <div data-testid={"step-" + item.ev.seq}>{item.ev.type}</div>} />);
    const head = screen.getByRole("button");
    expect(head.getAttribute("aria-expanded")).toBe("true");
    const body = screen.getByTestId("bench-step-group").querySelector(".tpw-group-body")!;
    expect(body.className).toBe("tpw-group-body");
  });

  it("点击折叠：aria-expanded 翻 false，body 加 is-collapsed；再点翻回来", () => {
    render(<StepGroup items={[toolCall(1)]} seqKey={0} live now={NOW}
      turnFirstTs={T0} renderStep={(item) => <div data-testid={"step-" + item.ev.seq}>{item.ev.type}</div>} />);
    const head = screen.getByRole("button");
    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("false");
    let body = screen.getByTestId("bench-step-group").querySelector(".tpw-group-body")!;
    expect(body.className).toBe("tpw-group-body is-collapsed");
    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("true");
    body = screen.getByTestId("bench-step-group").querySelector(".tpw-group-body")!;
    expect(body.className).toBe("tpw-group-body");
  });
});

describe("StepGroup · renderStep 接线", () => {
  it("每一项都被 renderStep 调到（不是只画头不画身）", () => {
    const items = [toolCall(1), thinking(2), toolCall(3)];
    render(<StepGroup items={items} seqKey={0} live={false} now={NOW}
      turnFirstTs={T0} renderStep={(item) => <div data-testid={"step-" + item.ev.seq}>{item.ev.type}</div>} />);
    expect(screen.getByTestId("step-1")).toBeTruthy();
    expect(screen.getByTestId("step-2")).toBeTruthy();
    expect(screen.getByTestId("step-3")).toBeTruthy();
  });
});