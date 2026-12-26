// 插件管理独立页（pages/plugins.tsx）单测：此前零测试（债单 ①）。
//
// 与服务集成页同构，但多钉一条这一页独有的诚实口径：
// 「已启用」≠「已装载」——装载列恒为「未装载」，开关不冒充能力（PluginsSection:494-496）。
// 四条腿：
//  · 没选项目 → ProjectGate 引导，登记面零 fetch；
//  · 无 plugin:plugin:read → 权限提示逐字上屏，登记面锚点不渲染；
//  · 有读取位 → plugins-page 卡 + platform-plugins 在场，列表取到且恒「未装载」；
//  · 只读角色 → 写钮一个不渲染，启停开关按不动。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import PluginsPage from "./plugins";
import { useAuth } from "../auth/store";
import type { UserOut } from "../auth/store";

const USER: UserOut = { id: "u1", account: "a", name: "张三", email: null,
  is_system_admin: false, status: "active" };
const PROJECT_READ = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "MEMBER", my_perms: ["plugin:plugin:read"] };
const PROJECT_READONLY = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "READONLY", my_perms: [] as string[] };

// loadable 恒 false：当前版本没有装载点，开关开着也不冒充「已装载」。
const PLUG = {
  id: "pl1", project_id: "p1", name: "kafka", kind: "protocol", version: "1.0.0",
  description: null, config: '{"brokers":[]}', enabled: true, loadable: false,
  created_by: "u1", created_at: null, updated_at: null,
};

const calls: { url: string; method: string }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function signIn(project: typeof PROJECT_READ | null): void {
  useAuth.setState({ user: USER, project, ready: true, projectProbe: project ? "some" : "idle" });
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });
    if (url.includes("/plugins/meta")) {
      return resp(200, { kinds: ["protocol", "assertion"], note: "插件清单只做登记：没有动态装载点。" });
    }
    if (url.includes("/plugins?") && method === "GET") return resp(200, { items: [PLUG] });
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const gets = (frag: string) => calls.filter((c) => c.method === "GET" && c.url.includes(frag));

describe("插件管理独立页", () => {
  it("没选项目：诚实引导，登记面零 fetch", () => {
    signIn(null);
    render(<MemoryRouter><PluginsPage /></MemoryRouter>);
    expect(screen.getByTestId("page-plugins")).toBeTruthy();
    expect(screen.getByTestId("no-project")).toBeTruthy();
    expect(screen.getByText("先在工作台选项目")).toBeTruthy();
    expect(screen.queryByTestId("plugins-page")).toBeNull();
    expect(gets("/plugins")).toHaveLength(0);
  });

  it("无读取位：权限提示逐字上屏，不渲染登记面", () => {
    signIn({ ...PROJECT_READ, my_perms: ["api:def:read"] });
    render(<MemoryRouter><PluginsPage /></MemoryRouter>);
    expect(screen.getByText("没有插件读取权限（plugin:plugin:read）")).toBeTruthy();
    expect(screen.queryByTestId("plugins-page")).toBeNull();
    expect(screen.queryByTestId("platform-plugins")).toBeNull();
    expect(gets("/plugins")).toHaveLength(0);
  });

  it("有读取位：卡与登记面在场，且装载列恒为「未装载」", async () => {
    signIn(PROJECT_READ);
    render(<MemoryRouter><PluginsPage /></MemoryRouter>);
    expect(screen.getByTestId("page-plugins")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("plugins-page")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("kafka")).toBeTruthy());
    expect(screen.getByTestId("platform-plugins")).toBeTruthy();
    // 这一页的诚实口径：登记面说明与「未装载」标签必须同时在场。
    expect(screen.getByText(/没有动态装载点/)).toBeTruthy();
    expect(screen.getByTestId("plugin-unloaded").textContent).toBe("未装载");
    expect(gets("/plugins?").length).toBeGreaterThan(0);
  });

  it("只读角色：写钮不渲染，启停开关按不动", async () => {
    signIn(PROJECT_READONLY);
    render(<MemoryRouter><PluginsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText("kafka")).toBeTruthy());
    expect(screen.getByTestId("readonly-banner")).toBeTruthy();
    expect(screen.getByTestId("platform-plugins")).toBeTruthy();
    expect(screen.queryByTestId("plugin-new")).toBeNull();
    expect(screen.queryByTestId("plugin-edit")).toBeNull();
    expect(screen.queryByTestId("plugin-row-actions")).toBeNull();
    // 启停是数据行的一部分（恒渲染），只读时 disabled：登记可以，装载不行。
    const toggle = screen.getByTestId("plugin-toggle-pl1") as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  // D1190：插件管理页表头对齐 MS #/setting/plugin（.table-title 高 40、18px/700、搜索宽 240）。
  it("D1190 表头：标题独占一行 18px/700，工具条另起一行且搜索在右", async () => {
    signIn(PROJECT_READ);
    render(<MemoryRouter><PluginsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("platform-plugins")).toBeTruthy());
    const head = screen.getByTestId("plugin-head");
    const title = screen.getByTestId("plugin-head-title");
    const toolbar = screen.getByTestId("plugin-head-toolbar");
    expect(head.contains(title)).toBe(true);
    expect(head.contains(toolbar)).toBe(true);
    expect(title.style.fontSize).toBe("18px");
    expect(title.style.fontWeight).toBe("700");
    expect(title.style.lineHeight).toBe("20.7px");
    // 标题所在行里没有任何按钮与搜索框——它们是下一行的事。
    expect(title.parentElement!.querySelector("button")).toBeNull();
    expect(title.parentElement!.querySelector("input")).toBeNull();
    expect(toolbar.style.justifyContent).toBe("space-between");
    expect(toolbar.querySelector("input")).not.toBeNull();
  });
});
