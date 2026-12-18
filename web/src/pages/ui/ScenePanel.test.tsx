// G04 执行场景面板（ScenePanel）直接挂载单测：把「四字段状态机 + 最小 PATCH +
// null vs {} 两态」钉在组件本体上。uiCaseDetail.test 只钉了经详情页的消费链，
// 这里补 ScenePanel 自身这条零测试 import 的生产文件（债单 ① top1，17 个静态 testid）。
// 口径权威是 api/uiSuite.ts（BROWSER_VALUES / diffScenePatch / VAR_NAME_RE），
// 本文件只断言组件把这套口径派发出去的形状，不重测 api 层。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { message } from "antd";

// jsdom 没有 matchMedia，antd 响应式断点会炸——固定桩（与 uiCaseDetail.test 同法）。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ScenePanel from "./ScenePanel";
import type { UiCaseSceneFields } from "../../api/ui";

const calls: { url: string; method: string; body: unknown }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

type SuiteSeed = { id: string; name: string; recycled?: boolean };

// 面板自拉两件：GET /ui-suites（套件候选，silent）与 PATCH /ui-cases/<id>（保存场景字段）。
// patched 记账 body 与次数——「没改动不发请求」是硬约束，次数也要断言。
function mockBackend(opts: { suites?: SuiteSeed[]; suitesFail?: boolean } = {}) {
  const suites = opts.suites ?? [
    { id: "s1", name: "冒烟集" }, { id: "s2", name: "回归集" },
  ];
  const state = { patched: [] as Record<string, unknown>[] };
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    calls.push({ url, method, body });
    if (url.startsWith("/api/v1/ui-suites?") && method === "GET") {
      if (opts.suitesFail) return resp(500, { code: "boom", message: "套件列表拉挂" });
      const all = suites.map((s) => ({ id: s.id, project_id: "p1", name: s.name,
        description: null, sort: 0, status: s.recycled ? "recycled" : "normal", case_count: 0,
        updated_by: null, updated_by_name: null, created_at: null, updated_at: null }));
      return resp(200, { items: all.filter((s) => s.status === "normal"),
        recycled: all.filter((s) => s.status === "recycled") });
    }
    if (url === "/api/v1/ui-cases/c1" && method === "PATCH") {
      state.patched.push(body as Record<string, unknown>);
      return resp(200, {});
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
  return state;
}

function renderPanel(initial: UiCaseSceneFields = {}, canUpdate = true) {
  return render(<ScenePanel projectId="p1" caseId="c1" initial={initial} canUpdate={canUpdate} />);
}

// antd Select：先 mouseDown(body) 收起上一个，再 mouseDown(selector) 必开；
// 读选项取最后一个未隐藏 dropdown（同 uiCaseDetail / analysis 的手法）。
async function openDropdown(testId: string): Promise<HTMLElement> {
  const sel = screen.getByTestId(testId);
  fireEvent.mouseDown(document.body);
  fireEvent.mouseDown(sel.querySelector(".ant-select-selector") ?? sel);
  return waitFor(() => {
    const dds = document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden)");
    const last = dds[dds.length - 1] as HTMLElement | undefined;
    if (!last) throw new Error(testId + " 的下拉没开");
    return last;
  });
}

function optionTexts(dd: HTMLElement): string[] {
  return Array.from(dd.querySelectorAll(".ant-select-item-option-content"))
    .map((n) => n.textContent ?? "");
}

async function pickOption(testId: string, label: string): Promise<void> {
  const dd = await openDropdown(testId);
  const opt = Array.from(dd.querySelectorAll(".ant-select-item-option-content"))
    .find((n) => n.textContent === label) as HTMLElement | undefined;
  if (!opt) throw new Error(testId + " 的下拉里还没有「" + label + "」");
  fireEvent.click(opt);
}

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  message.destroy();
});

afterEach(() => {
  cleanup();
  message.destroy();
  vi.restoreAllMocks();
});
describe("G04 ScenePanel 骨架与浏览器词表", () => {
  it("面板骨架：四个字段区都在；干净面板保存钮禁用且零 PATCH", async () => {
    const st = mockBackend();
    renderPanel();
    expect(screen.getByTestId("ui-case-scene")).toBeTruthy();
    expect(screen.getByTestId("scene-field-browser")).toBeTruthy();
    expect(screen.getByTestId("scene-field-perf")).toBeTruthy();
    expect(screen.getByTestId("scene-field-variables")).toBeTruthy();
    expect(screen.getByTestId("scene-field-suite")).toBeTruthy();
    const save = screen.getByTestId("scene-save") as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(st.patched).toHaveLength(0);
  });

  it("浏览器词表恰好四项：跟随默认 + Chromium 内核三家；firefox/safari 永不出现", async () => {
    mockBackend();
    renderPanel();
    const dd = await openDropdown("scene-browser");
    expect(optionTexts(dd)).toEqual(["跟随系统默认", "Chromium（内置）", "Chrome", "Microsoft Edge"]);
    const all = Array.from(document.querySelectorAll(".ant-select-dropdown"))
      .map((n) => n.textContent?.toLowerCase() ?? "").join("|");
    expect(all).not.toContain("firefox");
    expect(all).not.toContain("safari");
  });

  it("改浏览器再改回跟随默认：保存钮禁用→启用→禁用，全程零 PATCH", async () => {
    const st = mockBackend();
    renderPanel();
    await pickOption("scene-browser", "Chrome");
    await waitFor(() => expect((screen.getByTestId("scene-save") as HTMLButtonElement).disabled).toBe(false));
    await pickOption("scene-browser", "跟随系统默认");
    await waitFor(() => expect((screen.getByTestId("scene-save") as HTMLButtonElement).disabled).toBe(true));
    fireEvent.click(screen.getByTestId("scene-save"));
    expect(st.patched).toHaveLength(0);
  });

  it("只改浏览器：PATCH body 恰好 project_id/case_id/browser/browser_set 四键", async () => {
    const st = mockBackend();
    renderPanel();
    await pickOption("scene-browser", "Chrome");
    fireEvent.click(screen.getByTestId("scene-save"));
    await waitFor(() => expect(st.patched).toHaveLength(1));
    expect(Object.keys(st.patched[0]).sort()).toEqual(["browser", "browser_set", "case_id", "project_id"]);
    expect(st.patched[0]).toEqual({ project_id: "p1", case_id: "c1", browser: "chrome", browser_set: true });
  });

  it("性能模式句子逐字；切开关 ⇒ PATCH 只带 performance_mode（无声明位）", async () => {
    const st = mockBackend();
    renderPanel();
    expect(screen.getByTestId("scene-performance-note").textContent)
      .toBe("跳过自动截图/DOM 取证（你自己写的 screenshot 命令不受影响）");
    fireEvent.click(screen.getByTestId("scene-performance"));
    fireEvent.click(screen.getByTestId("scene-save"));
    await waitFor(() => expect(st.patched).toHaveLength(1));
    expect(st.patched[0]).toEqual({ project_id: "p1", case_id: "c1", performance_mode: true });
  });

});

describe("G04 ScenePanel 场景变量 null vs {} 两态", () => {
  it("未配置态显示「尚未配置」与配置钮；{} 态显示「已配置无变量」与清回钮，两态互斥", async () => {
    mockBackend();
    renderPanel({ variables: null });
    expect(screen.getByTestId("scene-vars-never").textContent).toContain("尚未配置变量");
    expect(screen.getByTestId("scene-vars-configure")).toBeTruthy();
    expect(screen.queryByTestId("scene-vars-empty")).toBeNull();
    cleanup();
    renderPanel({ variables: {} });
    expect(screen.getByTestId("scene-vars-empty").textContent).toContain("已配置，当前没有变量");
    expect(screen.getByTestId("scene-vars-clear-all")).toBeTruthy();
    expect(screen.queryByTestId("scene-vars-never")).toBeNull();
  });

  it("配置一行合法变量 ⇒ PATCH variables 带值 + variables_set（加一行钮在配置态出现）", async () => {
    const st = mockBackend();
    renderPanel({ variables: null });
    fireEvent.click(screen.getByTestId("scene-vars-configure"));
    expect(screen.getByTestId("scene-var-add")).toBeTruthy();
    fireEvent.change(screen.getByTestId("scene-var-key-0"), { target: { value: "token" } });
    fireEvent.change(screen.getByTestId("scene-var-value-0"), { target: { value: "abc" } });
    fireEvent.click(screen.getByTestId("scene-save"));
    await waitFor(() => expect(st.patched).toHaveLength(1));
    expect(st.patched[0]).toEqual({ project_id: "p1", case_id: "c1",
      variables: { token: "abc" }, variables_set: true });
  });

  it("配置过又删空 ⇒ PATCH variables={} + variables_set（与 null 两态可分辨）", async () => {
    const st = mockBackend();
    renderPanel({ variables: { a: "1" } });
    fireEvent.click(screen.getByTestId("scene-var-remove-0"));
    fireEvent.click(screen.getByTestId("scene-save"));
    await waitFor(() => expect(st.patched).toHaveLength(1));
    expect(st.patched[0]).toEqual({ project_id: "p1", case_id: "c1",
      variables: {}, variables_set: true });
  });

  it("清回「从未配置」⇒ PATCH variables=null + variables_set，且界面回到「尚未配置」", async () => {
    const st = mockBackend();
    renderPanel({ variables: { a: "1" } });
    fireEvent.click(screen.getByTestId("scene-vars-clear-all"));
    expect(screen.getByTestId("scene-vars-never")).toBeTruthy();
    fireEvent.click(screen.getByTestId("scene-save"));
    await waitFor(() => expect(st.patched).toHaveLength(1));
    expect(st.patched[0]).toEqual({ project_id: "p1", case_id: "c1",
      variables: null, variables_set: true });
  });

  it("非法变量名：当场点名行号，点保存只 warning 零 PATCH", async () => {
    const st = mockBackend();
    const warn = vi.spyOn(message, "warning").mockImplementation(() => ({}) as never);
    renderPanel({ variables: null });
    fireEvent.click(screen.getByTestId("scene-vars-configure"));
    fireEvent.change(screen.getByTestId("scene-var-key-0"), { target: { value: "1bad" } });
    expect(screen.getByTestId("scene-vars-error").textContent)
      .toContain("第 1 行的变量名「1bad」不合法");
    fireEvent.click(screen.getByTestId("scene-save"));
    expect(warn).toHaveBeenCalled();
    expect(st.patched).toHaveLength(0);
  });

  it("重复变量名：点名两行行号，零 PATCH", async () => {
    const st = mockBackend();
    renderPanel({ variables: null });
    fireEvent.click(screen.getByTestId("scene-vars-configure"));
    fireEvent.change(screen.getByTestId("scene-var-key-0"), { target: { value: "dup" } });
    fireEvent.click(screen.getByTestId("scene-var-add"));
    fireEvent.change(screen.getByTestId("scene-var-key-1"), { target: { value: "dup" } });
    expect(screen.getByTestId("scene-vars-error").textContent)
      .toContain("第 2 行与第 1 行的变量名「dup」重复");
    fireEvent.click(screen.getByTestId("scene-save"));
    expect(st.patched).toHaveLength(0);
  });

});

describe("G04 ScenePanel 套件编组与降级标签", () => {
  it("候选含两枚正常套件与「未编组」；选回归集 ⇒ PATCH suite_id=s2 + suite_set", async () => {
    const st = mockBackend();
    renderPanel();
    const dd = await openDropdown("scene-suite");
    const texts = optionTexts(dd);
    expect(texts).toContain("冒烟集");
    expect(texts).toContain("回归集");
    expect(texts[texts.length - 1]).toBe("未编组");
    await pickOption("scene-suite", "回归集");
    fireEvent.click(screen.getByTestId("scene-save"));
    await waitFor(() => expect(st.patched).toHaveLength(1));
    expect(st.patched[0]).toEqual({ project_id: "p1", case_id: "c1", suite_id: "s2", suite_set: true });
  });

  it("当前在 s1，选「未编组」⇒ PATCH suite_id=null + suite_set", async () => {
    const st = mockBackend();
    renderPanel({ suite_id: "s1" });
    await pickOption("scene-suite", "未编组");
    fireEvent.click(screen.getByTestId("scene-save"));
    await waitFor(() => expect(st.patched).toHaveLength(1));
    expect(st.patched[0]).toEqual({ project_id: "p1", case_id: "c1", suite_id: null, suite_set: true });
  });

  it("当前套件被回收：如实补一条「名字（回收站里）」", async () => {
    mockBackend({ suites: [{ id: "s1", name: "冒烟集" }, { id: "sR", name: "旧套件", recycled: true }] });
    renderPanel({ suite_id: "sR" });
    const dd = await openDropdown("scene-suite");
    expect(optionTexts(dd)).toContain("旧套件（回收站里）");
  });

  it("当前套件两摞查无但有 suite_name：补「名字（名字未取到）」", async () => {
    mockBackend({ suites: [] });
    renderPanel({ suite_id: "sX", suite_name: "幽灵套件" });
    const dd = await openDropdown("scene-suite");
    expect(optionTexts(dd)).toContain("幽灵套件（名字未取到）");
  });

  it("当前套件查无且无 suite_name：截断 id 补选项，永不现编名字", async () => {
    mockBackend({ suites: [] });
    renderPanel({ suite_id: "s1234567890" });
    const dd = await openDropdown("scene-suite");
    expect(optionTexts(dd)).toContain("s1234567…");
  });

});

describe("G04 ScenePanel 只读与放弃改动", () => {
  it("canUpdate=false：保存/重置/配置钮整个不在 DOM（隐藏不是禁用），选择器 disabled", async () => {
    mockBackend();
    renderPanel({}, false);
    expect(screen.queryByTestId("scene-save")).toBeNull();
    expect(screen.queryByTestId("scene-reset")).toBeNull();
    expect(screen.queryByTestId("scene-vars-configure")).toBeNull();
    expect(screen.queryByTestId("scene-vars-clear-all")).toBeNull();
    expect(screen.getByTestId("scene-browser").className).toContain("ant-select-disabled");
    expect(screen.getByTestId("scene-suite").className).toContain("ant-select-disabled");
  });

  it("改浏览器后点「放弃改动」⇒ 草稿回基线，保存钮重新禁用，零 PATCH", async () => {
    const st = mockBackend();
    renderPanel();
    await pickOption("scene-browser", "Chrome");
    await waitFor(() => expect((screen.getByTestId("scene-save") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("scene-reset"));
    await waitFor(() => expect((screen.getByTestId("scene-save") as HTMLButtonElement).disabled).toBe(true));
    expect(st.patched).toHaveLength(0);
  });

});

