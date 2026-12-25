// 项目环境管理独立页（pages/environments.tsx）单测：此前零测试（债单 ①）。
//
// 这一页把三态钉死（agent-rules §4「三态不混用」在环境页的具体形态）：
//  · 无 env:config:read → 权限提示逐字上屏，一个 /envs 请求都不发；
//  · 取数失败 → 错误提示逐字上屏，且明说「下方空表不代表项目没有环境」；
//  · 取到（哪怕空）→ environments-page 卡 + 环境管理器在场，不画错误。
// 另钉一条排序口径：/envs 回什么顺序不影响上屏——按 position 升序、同 position 按名称。
//
// fetch 全 mock：/envs（列表）、/api-modules（管理器的域名模块树）、/projects（页内选择框）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

import EnvironmentsPage from "./environments";
import { useAuth } from "../auth/store";
import type { UserOut } from "../auth/store";
import type { EnvRow } from "../api/api";

const USER: UserOut = { id: "u1", account: "a", name: "张三", email: null,
  is_system_admin: false, status: "active" };
const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const PROJECT_NOREAD = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "MEMBER", my_perms: ["api:def:read"] };

/** 故意乱序下发：上屏必须按 position 升序（同 position 再按名称），不是后端顺序。 */
const ENVS: EnvRow[] = [
  { id: "e2", project_id: "p1", name: "预发", position: 2, config: null },
  { id: "e1", project_id: "p1", name: "测试", position: 1, config: null },
  { id: "e3", project_id: "p1", name: "生产", position: 3, config: null },
];

const calls: { url: string; method: string }[] = [];
let envsFail = false;
/** D923：环境域名列的数据源（默认沿用 ENVS；单条用例可换带 config 的列表）。 */
let envsPayload: EnvRow[] = ENVS;

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function signIn(project: typeof PROJECT | null): void {
  useAuth.setState({ user: USER, project, ready: true, projectProbe: project ? "some" : "idle" });
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  calls.length = 0;
  envsFail = false;
  envsPayload = ENVS;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });
    if (url.startsWith("/api/v1/projects?") && method === "GET") {
      return resp(200, { items: [PROJECT] });
    }
    if (url.startsWith("/api/v1/envs?") && method === "GET") {
      if (envsFail) return resp(503, { code: "x", message: "环境服务不可用", details: {} });
      return resp(200, { items: envsPayload, next_cursor: null });
    }
    // 环境管理器挂载即取模块树（域名设置用）；空树是合法结果，不是失败。
    if (url.startsWith("/api/v1/api-modules?") && method === "GET") return resp(200, { tree: [] });
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const envGets = () => calls.filter((c) => c.method === "GET" && c.url.includes("/envs?"));

describe("环境管理独立页", () => {
  it("无读取位：提示逐字上屏，且不发 /envs（无权限不取数）", () => {
    signIn(PROJECT_NOREAD);
    render(<MemoryRouter><EnvironmentsPage /></MemoryRouter>);
    expect(screen.getByTestId("page-environments")).toBeTruthy();
    expect(screen.getByText("没有环境读取权限（env:config:read）")).toBeTruthy();
    expect(screen.queryByTestId("environments-page")).toBeNull();
    expect(envGets()).toHaveLength(0);
  });

  it("取到列表：按 position 升序上屏，错误提示不在场", async () => {
    signIn(PROJECT);
    render(<MemoryRouter><EnvironmentsPage /></MemoryRouter>);
    expect(screen.getByTestId("page-environments")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("environments-page")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("测试")).toBeTruthy());
    // 三行都在，且顺序是 position 升序（下发时是 e2/e1/e3 的乱序）。
    // 环境列表是 antd List（不是表格）：行锚点 env-item，逐行读文本比对先后。
    const items = screen.getAllByTestId("env-item");
    expect(items).toHaveLength(3);
    const text = items.map((li) => li.textContent ?? "");
    expect(text[0]).toContain("测试");
    expect(text[1]).toContain("预发");
    expect(text[2]).toContain("生产");
    // 选中态跟着排序后的第一行走（「当前」标签只在 selected 那行）。
    expect(text[0]).toContain("当前");
    expect(envGets().length).toBeGreaterThan(0);
    // 取到了就不许喊失败——三态不混用的另一半。
    expect(screen.queryByText(/环境列表没取到/)).toBeNull();
  });

  it("取数失败：错误提示逐字上屏，且明说空表不代表没有环境", async () => {
    envsFail = true;
    signIn(PROJECT);
    render(<MemoryRouter><EnvironmentsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("environments-page")).toBeTruthy());
    // 页面级错误提示（environments.tsx:48）逐字上屏。
    expect(screen.getByText("环境列表没取到，请刷新重试；下方空表不代表项目没有环境。")).toBeTruthy();
    // 管理器内部也有一条同义的诚实提示（EnvPanel:862-864）：两句都是「没取到 ≠ 没有」，
    // 但措辞不同、位置不同，都在场才说明失败态真的下传到了管理器。
    expect(screen.getByTestId("env-manager-failed").textContent)
      .toBe("环境列表没取到，这里不能当「没有环境」——新建或保存环境会重新拉。");
    // 失败态下列表是空的：没有 env-item，也没有「还没有环境」那句假空话。
    expect(screen.queryAllByTestId("env-item")).toHaveLength(0);
    expect(screen.queryByText("还没有环境")).toBeNull();
  });

  it("D923：左列环境域名取 config.domains 默认项（模块留空），没有默认就取首条非空 URL，全空画 —", async () => {
    envsPayload = [
      { id: "d1", project_id: "p1", name: "默认域名", position: 1,
        config: { domains: [["m1", "http://mod.test"], ["", "http://api.test"], ["", "  "] ] } },
      { id: "d2", project_id: "p1", name: "只有模块域名", position: 2,
        config: { domains: [["m1", "http://only.test"]] } },
      { id: "d3", project_id: "p1", name: "空配置", position: 3, config: null },
    ];
    signIn(PROJECT);
    render(<MemoryRouter><EnvironmentsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText("默认域名")).toBeTruthy());
    const domains = screen.getAllByTestId("env-item-domain").map((n) => n.textContent);
    expect(domains).toEqual(["http://api.test", "http://only.test", "—"]);
  });

  it("D925：嵌入形态顶部工具栏成组（创建环境/导入/导出）+ 右侧搜索；env-new 只在工具栏出现一次，点它开新草稿", async () => {
    signIn(PROJECT);
    render(<MemoryRouter><EnvironmentsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("env-item")).toHaveLength(3));
    const toolbar = screen.getByTestId("env-toolbar");
    expect(toolbar.textContent).toContain("创建环境");
    expect(toolbar.textContent).toContain("导入");
    expect(toolbar.textContent).toContain("导出");
    // 对齐 MS 工具栏：创建在左、搜索在右；旧左列底部那枚重复的新建钮在嵌入形态不再出现。
    expect(screen.getAllByTestId("env-new")).toHaveLength(1);
    expect(toolbar.contains(screen.getByTestId("env-new"))).toBe(true);
    expect(toolbar.contains(screen.getByPlaceholderText("根据名称搜索"))).toBe(true);
    fireEvent.click(screen.getByTestId("env-new"));
    await waitFor(() => expect(screen.getByTestId("env-name")).toBeTruthy());
    expect((screen.getByTestId("env-name") as HTMLInputElement).value).toBe("");
  });

  it("D923：按名称搜索只过滤左列显示，清空回完整列表", async () => {
    signIn(PROJECT);
    render(<MemoryRouter><EnvironmentsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("env-item")).toHaveLength(3));
    const box = screen.getByPlaceholderText("根据名称搜索") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "预" } });
    expect(screen.getAllByTestId("env-item")).toHaveLength(1);
    expect(screen.getAllByTestId("env-item")[0].textContent).toContain("预发");
    fireEvent.change(box, { target: { value: "不存在" } });
    expect(screen.queryAllByTestId("env-item")).toHaveLength(0);
    expect(screen.getByText("当前筛选下没有环境")).toBeTruthy();
    fireEvent.change(box, { target: { value: "" } });
    expect(screen.getAllByTestId("env-item")).toHaveLength(3);
    // D950：筛选空态不能只有一句话——给它一个「清除搜索」把手（emptyStateActions 棘轮）。
    fireEvent.change(box, { target: { value: "不存在" } });
    fireEvent.click(screen.getByTestId("env-search-clear"));
    expect((box as HTMLInputElement).value).toBe("");
    expect(screen.getAllByTestId("env-item")).toHaveLength(3);
  });
});
