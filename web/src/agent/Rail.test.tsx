// Rail.tsx（会话页右栏信息卡）直挂单测（2026-12-19 测试债 debt-e）。
// 此前 Rail 只在宿主 PilotPanel.test.tsx 里被间接画到，本文件 props 直传、逐分支钉口径：
//   · 执行统计三个数全部来自 TurnStat，没有第二个计数器；失败行只在 toolFails>0 出现；
//   · 「更新于」没有带 ts 的信封画「—」——拿当前时间冒充是编一个没拿到的读数；
//   · 环境信息：模式/思考走 MODE_TEXT/THINK_TEXT 映射，查不到原样露（不编中文）；
//     模型没选 → 「平台默认模型」（不猜一个名字）；会话没建 → 「未创建（首条消息时建）」；
//   · 产出空态句逐字「这次会话 pilot 还没改动任何资源」；已知 kind 给站内 hash 链接、
//     未知 kind 画纯文本行（宁可不给链接，不给点了跳错地方的链接）；
//   · modelsFailed 与 showWriteHint 两个开关各自独立，缺省整块不渲染。
import { beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import Rail from "./Rail";
import { fmtTime } from "../shared/timefmt";
import { producedHref, producedLabel } from "./sidepanel";
import type { ProducedRef, TurnStat } from "./sidepanel";

// antd 响应式观察器要 matchMedia，jsdom 没有（每个测试文件自己补，与全仓同款）。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

type RailProps = Parameters<typeof Rail>[0];

function stat(over: Partial<TurnStat> = {}): TurnStat {
  return { toolCalls: 0, toolFails: 0, inputTokens: 0, outputTokens: 0, lastTs: null, ...over };
}

function props(over: Partial<RailProps> = {}): RailProps {
  return {
    stat: stat(), produced: [], projectName: "履约", mode: "PLAN", thinking: "medium",
    modelLabel: null, sessionId: null, modelsFailed: false, showWriteHint: false,
    ...over,
  };
}

function view(over: Partial<RailProps> = {}): void {
  render(<Rail {...props(over)} />);
}

beforeEach(cleanup);

describe("Rail · 执行统计", () => {
  it("工具调用数/tokens 照抄 TurnStat；失败行只在 toolFails>0 出现；没有 ts 画「更新于 —」", () => {
    view({ stat: stat({ toolCalls: 3, inputTokens: 120, outputTokens: 45, toolFails: 0, lastTs: null }) });
    const prog = screen.getByTestId("bench-side-progress");
    expect(prog.textContent).toContain("工具调用 3 次");
    expect(prog.textContent).toContain("tokens 入 120 / 出 45");
    expect(prog.textContent).toContain("更新于 —");
    expect(prog.textContent).not.toContain("失败");
  });

  it("toolFails>0 才画「失败 N」（执行中的调用不算失败）", () => {
    view({ stat: stat({ toolCalls: 5, toolFails: 2 }) });
    expect(screen.getByTestId("bench-side-progress").textContent).toContain("失败 2");
  });

  it("更新于有 ts 时与 fmtTime 同口径（seconds:false），不是手拼字符串", () => {
    const lastTs = "2026-12-19T02:00:00+00:00";
    view({ stat: stat({ lastTs }) });
    const want = fmtTime(lastTs, { seconds: false });
    expect(want).toBeTruthy();
    expect(screen.getByTestId("bench-side-progress").textContent).toContain("更新于 " + want);
  });
});

describe("Rail · 环境信息", () => {
  it("已知映射与空值兜底：模式/思考/模型/会话四行", () => {
    view({ projectName: "履约", mode: "PLAN", thinking: "medium", modelLabel: null, sessionId: null });
    expect(screen.getByText("履约")).toBeTruthy();
    expect(screen.getByText("只读（PLAN）")).toBeTruthy();
    expect(screen.getByText("中")).toBeTruthy();
    expect(screen.getByText("平台默认模型")).toBeTruthy();
    expect(screen.getByText("未创建（首条消息时建）")).toBeTruthy();
  });

  it("查不到的模式/思考档原样露（不编中文）；会话只取前 8 位", () => {
    view({ mode: "WEIRD_MODE", thinking: "ultra", sessionId: "abcdef1234567890" });
    expect(screen.getByText("WEIRD_MODE")).toBeTruthy();
    expect(screen.getByText("ultra")).toBeTruthy();
    expect(screen.getByText("abcdef12")).toBeTruthy();
    expect(screen.queryByText("abcdef1234567890")).toBeNull();
  });
});

describe("Rail · 产出", () => {
  it("空态句逐字：这次会话 pilot 还没改动任何资源", () => {
    view({ produced: [] });
    expect(screen.getByTestId("bench-side-produced-empty").textContent)
      .toContain("这次会话 pilot 还没改动任何资源");
  });

  it("已知 kind 给站内 hash 链接；未知 kind 画纯文本行（不画假链接）", () => {
    const produced: ProducedRef[] = [
      { kind: "api_definition", id: "d1", name: "查订单" },
      { kind: "scenario", id: "s1", name: "登录场景" },
      { kind: "user", id: "u1", name: "张三" },
      { kind: "weird_kind", id: "w1", name: "X资源" },
    ];
    view({ produced });
    const box = screen.getByTestId("bench-side-produced");
    expect(screen.queryByTestId("bench-side-produced-empty")).toBeNull();

    const aDef = within(box).getByText(producedLabel("api_definition") + " · 查订单");
    expect(aDef.tagName).toBe("A");
    expect(aDef.getAttribute("href")).toBe(producedHref("api_definition", "d1")!);

    const aScn = within(box).getByText(producedLabel("scenario") + " · 登录场景");
    expect(aScn.getAttribute("href")).toBe(producedHref("scenario", "s1")!);

    const u = within(box).getByText(producedLabel("user") + " · 张三");
    expect(u.closest("a")).toBeNull();

    const w = within(box).getByText(producedLabel("weird_kind") + " · X资源");
    expect(w.closest("a")).toBeNull();
  });
});

describe("Rail · 两个独立开关", () => {
  it("modelsFailed：取数失败句逐字出现；false 时整块不渲染", () => {
    view({ modelsFailed: true });
    expect(screen.getByTestId("bench-model-unavailable").textContent)
      .toContain("模型列表没取到（不是没有权限）");
    cleanup();
    view({ modelsFailed: false });
    expect(screen.queryByTestId("bench-model-unavailable")).toBeNull();
  });

  it("showWriteHint：写类警示句只在 true 时出现", () => {
    view({ showWriteHint: true });
    expect(screen.getByTestId("bench-rail-note").textContent)
      .toContain("写类操作会真实保存，试验请用演示项目");
    cleanup();
    view({ showWriteHint: false });
    expect(screen.queryByTestId("bench-rail-note")).toBeNull();
  });

  it("根节点 bench-side 恒在", () => {
    view();
    expect(screen.getByTestId("bench-side")).toBeTruthy();
  });
});
