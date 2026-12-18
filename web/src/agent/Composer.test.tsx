// Composer.tsx（Pilot 输入区）直挂单测。此前整文件零测试：PilotPanel.test.tsx 经宿主
// PilotPanel 只钉了「发送钮 disabled / 中断钮出现」两条渲染侧分支，Composer 本体的
// props 矩阵（三个 Select 的禁用口径、模型清单选项文案、思考档 labelRender、快捷键、
// 展开下拉前重拉）没有任何一处直接 render 过。这里 props 直传，不借二手转译。
// 口径全部来自源码文件头与分支注释：
//   · busy = running || 回放中，是锁发送的唯一口径（历史没喂完就发送 = 插进半截时间线）；
//   · 中断钮只在真挂着 run 时出现（等待审批也算挂着）；
//   · canModelSelect=false 整个模型 Select 不渲染（隐藏不是禁用）；
//   · supports_tools=false 的模型照样可选，但选项文案必须带「（不支持工具）」；
//   · 会话建成后三个参数锁死（建会话入参，事后改不动）→ disabled = running || locked；
//   · 思考档胶囊里只留「中/高/关闭」，下拉选项仍是完整文案（labelRender 剥「思考：」与「（默认）」）；
//   · Ctrl+Enter（含 Mac 的 Cmd+Enter）发送，裸 Enter 只换行。
// Composer 没有路由/取数依赖，纯 props 直挂即可，不需要 MemoryRouter 或 fetch 桩。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// antd 响应式观察器要 matchMedia，jsdom 没有（每个测试文件自己补，与全仓同款）。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import Composer, { type ComposerProps } from "./Composer";

// 下拉选项的可见集合（antd 把浮层挂到 body，不在 render 容器里）。
const visibleOptions = (): HTMLElement[] => Array.from(document.querySelectorAll(
  ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option",
)) as HTMLElement[];
function openSelect(testid: string): void {
  fireEvent.mouseDown(screen.getByTestId(testid).querySelector(".ant-select-selector")!);
}
async function clickOption(label: string): Promise<void> {
  await waitFor(() => {
    expect(visibleOptions().some((o) => (o.textContent ?? "").includes(label))).toBe(true);
  });
  fireEvent.click(visibleOptions().find((o) => (o.textContent ?? "").includes(label))!);
}
// 一个 Select 是否处于禁用态：禁用时根节点带 ant-select-disabled。
function selectDisabled(testid: string): boolean {
  return (screen.getByTestId(testid).className ?? "").includes("ant-select-disabled");
}

const MODE_OPTIONS = [
  { value: "READONLY", label: "只读" },
  { value: "WRITE", label: "可写" },
];
const MODELS = [
  { id: "m1", name: "fundgpt-coder", is_default: true, supports_tools: true },
  { id: "m2", name: "gpt-x", is_default: false, supports_tools: false },
];

function composerProps(over: Partial<ComposerProps> = {}): ComposerProps {
  return {
    draft: "", onDraft: vi.fn(), onSend: vi.fn(), onInterrupt: vi.fn(),
    busy: false, running: false, sending: false,
    mode: "READONLY", thinking: "medium", modelId: null,
    modeOptions: MODE_OPTIONS, models: MODELS, canModelSelect: true, locked: false,
    onMode: vi.fn(), onThinking: vi.fn(), onModel: vi.fn(), onRefreshModels: vi.fn(),
    ...over,
  };
}
// 直挂并返回 props 句柄（vi.fn 都在里面，供断言回调）。
function renderComposer(over: Partial<ComposerProps> = {}): ComposerProps {
  const p = composerProps(over);
  render(<Composer {...p} />);
  return p;
}

beforeEach(() => {
  cleanup();
  document.querySelectorAll(".ant-dropdown, .ant-modal-confirm, .ant-modal-root")
    .forEach((n) => n.remove());
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  document.querySelectorAll(".ant-dropdown, .ant-modal-confirm, .ant-modal-root")
    .forEach((n) => n.remove());
});

describe("Composer：输入区与快捷键", () => {
  it("根节点 bench-composer、textarea 的 placeholder 与 rows 照源码", () => {
    renderComposer();
    expect(screen.getByTestId("bench-composer")).toBeTruthy();
    const ta = screen.getByTestId("bench-input") as HTMLTextAreaElement;
    expect(ta.getAttribute("placeholder")).toBe("例如：帮我建一个查询订单接口（Ctrl+Enter 发送）");
    expect(ta.getAttribute("rows")).toBe("2");
  });

  it("打字 → onDraft；Ctrl+Enter 与 Cmd+Enter 都发送，裸 Enter 只换行", () => {
    const p = renderComposer();
    fireEvent.change(screen.getByTestId("bench-input"), { target: { value: "建一个接口" } });
    expect(p.onDraft).toHaveBeenCalledWith("建一个接口");
    fireEvent.keyDown(screen.getByTestId("bench-input"), { key: "Enter", ctrlKey: true });
    expect(p.onSend).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByTestId("bench-input"), { key: "Enter", metaKey: true });
    expect(p.onSend).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(screen.getByTestId("bench-input"), { key: "Enter" });
    expect(p.onSend).toHaveBeenCalledTimes(2);
  });
});

describe("Composer：发送与中断钮", () => {
  it("发送钮 disabled 的唯一口径 = 草稿为空 或 busy", () => {
    renderComposer({ draft: "" });
    expect((screen.getByTestId("bench-send") as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    renderComposer({ draft: "x" });
    expect((screen.getByTestId("bench-send") as HTMLButtonElement).disabled).toBe(false);
    cleanup();
    renderComposer({ draft: "x", busy: true });
    expect((screen.getByTestId("bench-send") as HTMLButtonElement).disabled).toBe(true);
  });

  it("发送钮 aria-label=发送、title 带快捷键提示", () => {
    renderComposer({ draft: "x" });
    const btn = screen.getByTestId("bench-send");
    expect(btn.getAttribute("aria-label")).toBe("发送");
    expect(btn.getAttribute("title")).toBe("发送（Ctrl+Enter）");
  });

  it("中断钮只在真挂着 run（running）时出现；点它回调 onInterrupt", () => {
    const idle = renderComposer({ running: false });
    expect(screen.queryByTestId("bench-interrupt")).toBeNull();
    expect(idle.onInterrupt).not.toHaveBeenCalled();
    cleanup();
    const live = renderComposer({ running: true });
    const btn = screen.getByTestId("bench-interrupt");
    expect(btn.getAttribute("aria-label")).toBe("中断");
    fireEvent.click(btn);
    expect(live.onInterrupt).toHaveBeenCalledTimes(1);
  });
});

describe("Composer：三个参数选择器", () => {
  it("模型 Select 只在 canModelSelect 时渲染（隐藏不是禁用）", () => {
    renderComposer({ canModelSelect: false });
    expect(screen.queryByTestId("bench-model-select")).toBeNull();
    // 模式与思考档不受 canModelSelect 影响，仍在。
    expect(screen.getByTestId("bench-mode-select")).toBeTruthy();
    expect(screen.getByTestId("bench-thinking-select")).toBeTruthy();
  });

  it("模型选项文案：默认带「（默认）」、不支持工具带「（不支持工具）」", async () => {
    renderComposer();
    openSelect("bench-model-select");
    await waitFor(() => expect(visibleOptions()).toHaveLength(2));
    const opts = visibleOptions().map((o) => o.textContent ?? "");
    expect(opts.some((t) => t.includes("fundgpt-coder（默认）"))).toBe(true);
    expect(opts.some((t) => t.includes("gpt-x（不支持工具）"))).toBe(true);
    expect(opts.some((t) => t.includes("gpt-x（默认）"))).toBe(false);
  });

  it("展开模型下拉前重拉一次清单（onOpenChange(true) → onRefreshModels）", () => {
    const p = renderComposer();
    openSelect("bench-model-select");
    expect(p.onRefreshModels).toHaveBeenCalledTimes(1);
  });

  it("三个 Select 的禁用口径都是 running || locked（会话建成后参数锁死）", () => {
    renderComposer({ running: true });
    expect(selectDisabled("bench-mode-select")).toBe(true);
    expect(selectDisabled("bench-thinking-select")).toBe(true);
    expect(selectDisabled("bench-model-select")).toBe(true);
    cleanup();
    renderComposer({ locked: true });
    expect(selectDisabled("bench-mode-select")).toBe(true);
    expect(selectDisabled("bench-thinking-select")).toBe(true);
    expect(selectDisabled("bench-model-select")).toBe(true);
    cleanup();
    renderComposer();
    expect(selectDisabled("bench-mode-select")).toBe(false);
  });

  it("改模式/思考档/模型各自回调对应 handler", async () => {
    const p = renderComposer();
    openSelect("bench-mode-select");
    await clickOption("可写");
    expect(p.onMode).toHaveBeenCalledWith("WRITE");
    openSelect("bench-thinking-select");
    await clickOption("思考：高");
    expect(p.onThinking).toHaveBeenCalledWith("high");
    openSelect("bench-model-select");
    await clickOption("gpt-x");
    expect(p.onModel).toHaveBeenCalledWith("m2");
  });

  it("思考档胶囊里剥掉「思考：」与「（默认）」，下拉选项仍是完整四档", async () => {
    renderComposer({ thinking: "medium" });
    // 选中态（胶囊上显示的 label）经 labelRender 剥前缀与「（默认）」→「中」。
    const capsule = screen.getByTestId("bench-thinking-select").textContent ?? "";
    expect(capsule).toContain("中");
    expect(capsule).not.toContain("思考：");
    expect(capsule).not.toContain("（默认）");
    // 下拉里四档完整文案仍在（off/low/medium/high 各一条）。
    openSelect("bench-thinking-select");
    await waitFor(() => expect(visibleOptions()).toHaveLength(4));
    const opts = visibleOptions().map((o) => o.textContent ?? "");
    expect(opts.some((t) => t.includes("思考：关闭"))).toBe(true);
    expect(opts.some((t) => t.includes("思考：低"))).toBe(true);
    expect(opts.some((t) => t.includes("思考：中（默认）"))).toBe(true);
    expect(opts.some((t) => t.includes("思考：高"))).toBe(true);
  });
});
