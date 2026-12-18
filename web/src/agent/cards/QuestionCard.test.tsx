// ask_user 卡：点选项 → onUserMessage 收到含选项文本的回写（R149/D32 不挂起）。
// 与 ScenarioPlansCard.test 同纪律：走 renderCard 协议分派，不直连组件。
// 文件尾另有「默认导出直挂」一组（测试债 debt-e，2026-12-19）：协议分派与组件本体各留一条边——
// audit ① 只认测试文件对生产文件的**直接 import**，此前本组件没有这条边（在 84 名单里）。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "./index";
import { renderCard } from "./registry";
import type { CardPayload } from "./types";
import QuestionCard from "./QuestionCard";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

// T2 形状：ask_user → {ui:"card", card:{kind:"generic", form:"question", ...}}
const PAYLOAD = {
  kind: "generic",
  form: "question",
  question: "要覆盖哪个环境的登录？",
  options: ["演示环境", "测试环境", "自定义"],
} as unknown as CardPayload;

beforeEach(cleanup);

describe("QuestionCard", () => {
  it("问题与选项全部渲染", () => {
    render(<div>{renderCard(PAYLOAD, { onUserMessage: () => undefined, busy: false })}</div>);
    expect(screen.getByTestId("question-card")).toBeTruthy();
    expect(screen.getByText(/要覆盖哪个环境的登录？/)).toBeTruthy();
    expect(screen.getAllByTestId("question-option")).toHaveLength(3);
  });

  it("点选项 → 回写含选项文本的用户消息", () => {
    const onUserMessage = vi.fn();
    render(<div>{renderCard(PAYLOAD, { onUserMessage, busy: false })}</div>);
    fireEvent.click(screen.getAllByTestId("question-option")[1]);
    expect(onUserMessage).toHaveBeenCalledTimes(1);
    expect(onUserMessage.mock.calls[0][0]).toContain("测试环境");
  });

  it("运行中：选项 disabled + 「等本轮结束」", () => {
    render(<div>{renderCard(PAYLOAD, { onUserMessage: () => undefined, busy: true })}</div>);
    for (const b of screen.getAllByTestId("question-option")) {
      expect((b as HTMLButtonElement).disabled).toBe(true);
    }
    expect(screen.getByText("等本轮结束")).toBeTruthy();
  });
});

describe("QuestionCard · 默认导出直挂（测试债 debt-e）", () => {
  // 上面的组走 renderCard 分派；这一组直挂组件本体，两条边各自立着：协议断在注册表，
  // 组件断在本体。只保留其中一条，另一条的缺陷就没人接。
  const direct = (payload: unknown, ctx: Parameters<typeof QuestionCard>[0]["ctx"]) =>
    render(<QuestionCard payload={payload as Parameters<typeof QuestionCard>[0]["payload"]} ctx={ctx} />);

  it("点选项：回写「回答：」+ 选项原文（逐字，不只包含）", () => {
    const onUserMessage = vi.fn();
    direct(PAYLOAD, { onUserMessage, busy: false });
    expect(screen.getByTestId("question-card")).toBeTruthy();
    fireEvent.click(screen.getAllByTestId("question-option")[1]);
    expect(onUserMessage).toHaveBeenCalledTimes(1);
    expect(onUserMessage.mock.calls[0][0]).toBe("回答：测试环境");
  });

  it("options 缺省：不画选项也不崩；busy 时整卡禁用并出「等本轮结束」", () => {
    direct({ kind: "generic", form: "question", question: "要不要继续？" }, { onUserMessage: () => undefined, busy: false });
    expect(screen.queryAllByTestId("question-option")).toHaveLength(0);
    expect(screen.getByText("要不要继续？")).toBeTruthy();

    cleanup();
    direct(PAYLOAD, { onUserMessage: () => undefined, busy: true });
    for (const b of screen.getAllByTestId("question-option")) {
      expect((b as HTMLButtonElement).disabled).toBe(true);
    }
    expect(screen.getByTestId("card-busy-note")).toBeTruthy();
    expect(screen.getByText("等本轮结束")).toBeTruthy();
  });
});
