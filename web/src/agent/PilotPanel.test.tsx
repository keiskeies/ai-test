// Pilot 会话面板（agent/PilotPanel.tsx）面板本体测试。此前整板零测试：
// PilotPanel.tsx / Composer.tsx / Rail.tsx 三个文件没有任何 *.test.tsx 直接 import 它们。
// 行为层（惰性会话/SSE/世代闸/恢复腿）由 pilot.test.tsx 经宿主 PilotDock 钉住；
// 本文件补的是**面板本体**的渲染分支与口径句，不重复宿主层那套。
// 钉的全是文件头注释与代码分支写明的口径：
//   ① 未武装 = 居中说明「选择项目并点『开始新会话』」，输入区不渲染；
//   ② armed 空流 = 「发一条消息，看 Pilot 一步步干活」（bench-stream-empty）；
//   ③ 底部状态栏两句诚实口径：项目锁定句（「会话进行中——项目已锁定…」）与
//      事件流连接态四档文案（none/connecting/live/down 逐字）；
//   ④ 汇总 pill：没改动过资源就整块不出现（不摆一个 0）；有产出才画
//      「已改动 N 个资源 · 工具调用 M 次」；
//   ⑤ 右栏 Rail：执行统计（工具调用数/失败数/tokens/更新于 —）、环境信息
//      （项目/模式/思考/模型/会话）、产出（空态句「这次会话 pilot 还没改动任何资源」）、
//      模型取数失败句（「没取到（不是没有权限）」——取数失败不许演成权限规则）、
//      落库警示（getToken() 有值才画）；
//   ⑥ 会话信息收起只是不画，DOM 常驻（读数在面板关着或收起时也必须数得出来）；
//   ⑦ 模式选择器：没 agent:full:use 位 → FULL 档不渲染（隐藏不是禁用：
//      没勾上的人不该看见一个按了必 403 的档位）；
//   ⑧ Composer：发送钮 disabled 口径（草稿空或 busy）、中断钮只在真挂着 run 时出现。
// SSE 用 vi.mock 换桩（shared/sse.ts 是 reader 不结束的 while(true) 循环，
// 它有自己的 sse.test.ts 全套），store 的模块级宿主每条用例开头 resetPilot() 复位。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
// jsdom 的 Element 没有 scrollTo：事件流自动滚底那个 effect 每推一条事件就跑一次。
Element.prototype.scrollTo = () => undefined;

// 悬浮宿主在 store 里是模块级的（SSE 句柄、世代闸），先桩掉 ./sse 再 import store。
const sse = vi.hoisted(() => ({
  openAgentStream: vi.fn((..._args: unknown[]): { close: () => void } => ({ close: vi.fn() })),
}));
vi.mock("./sse", () => ({ openAgentStream: sse.openAgentStream }));

import PilotPanel from "./PilotPanel";
import { resetPilot, usePilot } from "./store";
import { setToken } from "../api/client";
import { useAuth } from "../auth/store";
import type { ProjectOut } from "../auth/store";

interface ModelOut { id: string; name: string; model_type: string; enabled: boolean; is_default: boolean; supports_tools: boolean; }
function model(over: Partial<ModelOut> = {}): ModelOut {
  return { id: "m1", name: "n", model_type: "CHAT", enabled: true, is_default: false, supports_tools: true, ...over };
}
// 两条可选 CHAT（一默认）+ 一条不支持工具的（选项文案必须带「（不支持工具）」）
const MODELS: ModelOut[] = [
  model({ id: "m1", name: "fundgpt-coder", is_default: true }),
  model({ id: "m2", name: "gpt-x", supports_tools: false }),
];
const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] } as ProjectOut;

function resp(json: unknown): Response {
  return { ok: true, status: 200, json: async () => json } as unknown as Response;
}

beforeEach(() => {
  cleanup();
  resetPilot();
  localStorage.clear();
  sse.openAgentStream.mockClear();
  setToken("tok-test");
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: true, status: "active" },
    project: PROJECT, ready: true,
  });
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/v1/projects?size=200") return resp({ items: [PROJECT] });
    if (url === "/api/v1/model-cfgs?size=200") return resp({ items: MODELS });
    if (url.startsWith("/api/v1/agent/tools?")) return resp({ items: [] });
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
});

/** 渲染面板本体（不挂宿主窗口）：testid 与口径句全部直接可查。 */
function renderPanel(): void {
  render(<MemoryRouter><PilotPanel /></MemoryRouter>);
}

/** 把 store 拨到 armed 后的空闲态（跳过 start() 的 tools GET 腿，本文件只钉渲染分支）。 */
function arm(over: Record<string, unknown> = {}): void {
  usePilot.setState({
    armed: true, projectId: "p1", projects: [PROJECT], models: MODELS, mode: "PLAN",
    thinking: "medium", modelId: "m1", status: "空闲", ...over,
  });
}

const visibleOptions = () => Array.from(document.querySelectorAll(
  ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")) as HTMLElement[];
async function openSelect(testid: string): Promise<void> {
  fireEvent.mouseDown(screen.getByTestId(testid).querySelector(".ant-select-selector")!);
}
async function clickOption(label: string): Promise<void> {
  await waitFor(() => {
    expect(visibleOptions().some((o) => (o.textContent ?? "").includes(label))).toBe(true);
  });
  fireEvent.click(visibleOptions().find((o) => (o.textContent ?? "").includes(label))!);
}

describe("PilotPanel：未武装与 armed 空流", () => {
  it("未武装：居中说明「选择项目并点『开始新会话』」，输入区不渲染", () => {
    renderPanel();
    expect(screen.getByTestId("bench").textContent).toContain("选择项目并点「开始新会话」");
    expect(screen.queryByTestId("bench-input")).toBeNull();
  });

  it("armed 空流：画 bench-stream-empty（入口是正下方常驻输入区，不挂第二扇门）", () => {
    arm();
    renderPanel();
    expect(screen.getByTestId("bench-stream-empty").textContent)
      .toContain("发一条消息，看 Pilot 一步步干活");
    expect(screen.getByTestId("bench-input")).toBeTruthy();
  });
});

describe("PilotPanel：底部状态栏（诚实口径句逐字）", () => {
  it("会话进行中——项目已锁定，换项目请先「重新开始」", () => {
    arm();
    renderPanel();
    expect(screen.getByTestId("bench-statusbar")).toBeTruthy(); // 底部状态栏本体
    expect(screen.getByTestId("bench-project-hint").textContent)
      .toContain("会话进行中——项目已锁定，换项目请先「重新开始」");
  });

  it("会话锁在旧项目、顶栏已切走时点名是哪个项目", () => {
    arm();
    useAuth.setState({ project: { id: "p2", name: "其它项目" } as ProjectOut });
    renderPanel();
    expect(screen.getByTestId("bench-project-hint").textContent)
      .toContain("本会话属于「履约」");
    expect(screen.getByTestId("bench-project-hint").textContent)
      .toContain("顶栏已切到「其它项目」");
  });

  it("事件流连接态四档文案逐字（none/connecting/live/down）", () => {
    arm({ stream: "none" });
    renderPanel();
    expect(screen.getByTestId("bench-stream-state").textContent)
      .toContain("会话未创建（发第一条消息时建）");
    act(() => usePilot.setState({ stream: "connecting" }));
    expect(screen.getByTestId("bench-stream-state").textContent)
      .toContain("正在连接事件流…");
    act(() => usePilot.setState({ stream: "live" }));
    expect(screen.getByTestId("bench-stream-state").textContent)
      .toContain("事件流已连接");
    act(() => usePilot.setState({ stream: "down" }));
    expect(screen.getByTestId("bench-stream-state").textContent)
      .toContain("事件流断了，正在自动重连");
  });
});

describe("PilotPanel：汇总 pill（不摆一个 0）", () => {
  it("没改动过资源：整块不出现", () => {
    arm();
    renderPanel();
    expect(screen.queryByTestId("bench-summary-pill")).toBeNull();
  });

  it("有产出：画「已改动 N 个资源 · 工具调用 M 次」", () => {
    arm({ events: [
      { seq: 1, ts: "2026-12-01T10:00:00+08:00", type: "TOOL_CALL", payload: {} },
      { seq: 2, ts: "2026-12-01T10:00:01+08:00", type: "TOOL_RESULT",
        payload: { ok: true, produced: [{ kind: "api_definition", id: "d1", name: "查询订单" }] } },
    ] as never });
    renderPanel();
    expect(screen.getByTestId("bench-pill-produced").textContent).toBe("已改动 1 个资源");
    expect(screen.getByTestId("bench-pill-tools").textContent).toBe("工具调用 1 次");
  });
});

describe("PilotPanel：右栏 Rail 与落库警示", () => {
  it("执行统计：没有带 ts 的信封画「更新于 —」（不拿当前时间冒充）；产出空态句逐字", () => {
    arm();
    renderPanel();
    expect(screen.getByTestId("bench-side-progress").textContent)
      .toContain("更新于 —");
    expect(screen.getByTestId("bench-side-produced-empty").textContent)
      .toContain("这次会话 pilot 还没改动任何资源");
  });

  it("环境信息：项目/模式/思考/模型/会话五个读数", () => {
    arm({ sessionId: null });
    renderPanel();
    // 面板本体直接渲染的读数（不依赖发送链——那是 pilot.test.tsx 宿主层的事）
    expect(document.body.textContent).toContain("履约"); // 项目名
    expect(document.body.textContent).toContain("只读（PLAN）"); // 模式
    expect(document.body.textContent).toContain("中"); // 思考档
    expect(document.body.textContent).toContain("未创建（首条消息时建）"); // sessionId 没挂
  });

  it("模型列表取数失败：说「没取到（不是没有权限）」——两种空的原因不同，话也不同", () => {
    arm({ models: [], modelsFailed: true });
    renderPanel();
    expect(screen.getByTestId("bench-model-unavailable").textContent)
      .toContain("模型列表没取到（不是没有权限）");
  });

  it("落库警示：getToken() 有值才画「写类操作会真实保存」", async () => {
    arm();
    renderPanel();
    expect(screen.getByTestId("bench-rail-note").textContent)
      .toContain("写类操作会真实保存");
    setToken(null);
    // 打字走 setDraft 触发一次重渲染，让 Rail 重读 getToken()
    fireEvent.change(screen.getByTestId("bench-input"), { target: { value: "y" } });
    await waitFor(() => expect(screen.queryByTestId("bench-rail-note")).toBeNull());
  });
});

describe("PilotPanel：会话信息收起只是不画，DOM 常驻", () => {
  it("收起后读数照样数得出来（面板关着或收起时也必须数得出来）", () => {
    arm();
    renderPanel();
    expect(screen.getByTestId("bench-info-toggle")).toBeTruthy();
    fireEvent.click(screen.getByTestId("bench-info-toggle"));
    expect(screen.getByTestId("bench-side")).toBeTruthy();
    expect(screen.getByTestId("bench-side-progress").textContent).toContain("工具调用 0 次");
  });
});

describe("PilotPanel：模式选择器（隐藏不是禁用）", () => {
  it("持 agent:full:use 位：FULL 档在选项里", async () => {
    arm();
    renderPanel();
    await openSelect("bench-mode-select");
    await clickOption("全自动（FULL）");
    expect(usePilot.getState().mode).toBe("FULL");
  });

  it("没 agent:full:use 位：FULL 档不渲染（没勾上的人不该看见按了必 403 的档位）", async () => {
    useAuth.setState({ user: { id: "u2", account: "b", name: "李四", email: null, is_system_admin: false, status: "active" } });
    arm({ projects: [{ id: "p1", name: "履约", my_role: "MEMBER", my_perms: ["*:read"] }] });
    renderPanel();
    await openSelect("bench-mode-select");
    expect(visibleOptions().some((o) => (o.textContent ?? "").includes("FULL"))).toBe(false);
    expect(visibleOptions().some((o) => (o.textContent ?? "").includes("只读（PLAN）"))).toBe(true);
  });
});

describe("PilotPanel：Composer 发送与中断", () => {
  it("草稿空：发送钮 disabled（有草稿才可点）", () => {
    arm();
    renderPanel();
    expect((screen.getByTestId("bench-send") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("bench-input"), { target: { value: "帮我建一个接口" } });
    expect((screen.getByTestId("bench-send") as HTMLButtonElement).disabled).toBe(false);
  });

  it("中断钮只在真挂着 run 时出现（等待审批也算挂着）", () => {
    arm({ status: "空闲", runId: null });
    renderPanel();
    expect(screen.queryByTestId("bench-interrupt")).toBeNull();
    act(() => usePilot.setState({ status: "运行中", runId: "r1" }));
    expect(screen.getByTestId("bench-interrupt")).toBeTruthy();
    act(() => usePilot.setState({ status: "等待审批", runId: "r1" }));
    expect(screen.getByTestId("bench-interrupt")).toBeTruthy();
  });

  it("运行中/回放中同口径忙：发送钮 disabled（send() 内部 busy 闸的渲染侧）", () => {
    arm({ status: "运行中", runId: "r1", draft: "再发一条" });
    renderPanel();
    expect((screen.getByTestId("bench-send") as HTMLButtonElement).disabled).toBe(true);
  });
});
