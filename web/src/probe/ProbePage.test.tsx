// T16 探针页（probe/ProbePage.tsx）单测：此前零测试（债单 ①）。
//
// 探针页只证明三件事，全部钉在这里：
//  · 自托管 Monaco 真挂上（CodeEditor 的 code-editor 锚点在场，不是拿 <textarea> 冒充）；
//  · 初始 JSON 原样上屏（probe-value 逐字 = 文件里的 initial，不 trim 不改写）；
//  · 编辑器与回显共用同一份 value（受控）：create 收到的初始 value 就是 initial。
//
// Monaco 按 CodeEditor.test.tsx 同款手法 mock 在模块边界（含三个 ?worker 假类）：
// jsdom 没有真编辑器，create 返回的假 model 记下「编辑器到底收到了什么 value」。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

// 假编辑器：model 记住最后一次 setValue 的文本；内容变化监听按「返回可 dispose 的订阅」演。
const h = vi.hoisted(() => {
  const makeModel = (initial: string) => {
    let text = initial;
    return {
      getText: () => text,
      setValue: (t: string) => { text = t; },
      dispose: () => {},
    };
  };
  let model: ReturnType<typeof makeModel> | null = null;
  const create = vi.fn((_el: unknown, opts: { value?: string }) => {
    model = makeModel(opts?.value ?? "");
    return {
      getModel: () => model,
      getValue: () => model?.getText() ?? "",
      setValue: (t: string) => model?.setValue(t),
      updateOptions: () => {},
      onDidChangeModelContent: () => ({ dispose: () => {} }),
      dispose: () => {},
    };
  });
  return {
    create,
    setModelLanguage: vi.fn(),
    setTheme: vi.fn(),
    lastValue: () => model?.getText() ?? null,
  };
});

vi.mock("monaco-editor", () => ({ editor: { create: h.create, setModelLanguage: h.setModelLanguage, setTheme: h.setTheme } }));
vi.mock("monaco-editor/editor/editor.worker.js?worker", () => ({ default: class {} }));
vi.mock("monaco-editor/language/json/json.worker.js?worker", () => ({ default: class {} }));
vi.mock("monaco-editor/language/typescript/ts.worker.js?worker", () => ({ default: class {} }));

import ProbePage from "./ProbePage";

// 与 ProbePage.tsx 的 initial 逐字一致（同为模板串：含换行与两个空格缩进）。
const INITIAL = `{
  "name": "probe",
  "count": 1
}`;

beforeEach(() => {
  cleanup();
  localStorage.clear();
  h.create.mockClear();
  h.setModelLanguage.mockClear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ProbePage · T16 探针页", () => {
  it("挂载：页面壳 + 标题 + 真 Monaco 锚点在场，初始 JSON 原样上屏", () => {
    render(<ProbePage />);
    // 页面壳与标题：探针页是证据页，壳不在场就谈不上「可被 Playwright 定位」。
    expect(screen.getByTestId("page-monaco-probe")).toBeTruthy();
    expect(screen.getByText("Monaco 探针（T16）")).toBeTruthy();
    // CodeEditor 的锚点：自托管 Monaco 真挂上（CodeEditor.tsx 的 data-testid）。
    expect(screen.getByTestId("code-editor")).toBeTruthy();
    expect(h.create).toHaveBeenCalledTimes(1);
    // 回显与 initial 逐字一致：不 trim、不改缩进、不吞换行。
    expect(screen.getByTestId("probe-value").textContent).toBe(INITIAL);
  });

  it("受控：编辑器收到的就是 initial（探针页只有一份真相）", () => {
    render(<ProbePage />);
    // create 的第二参带 value（CodeEditor 把 value 传给 monaco），探针页把 initial 传下去，
    // 编辑器里的文本必须等于 initial——「初始 JSON 上屏」不是回显区自说自话。
    const opts = h.create.mock.calls[0][1] as { value?: string };
    expect(opts.value).toBe(INITIAL);
    expect(h.lastValue()).toBe(INITIAL);
    expect(screen.getByTestId("probe-value").textContent).toBe(INITIAL);
  });
});
