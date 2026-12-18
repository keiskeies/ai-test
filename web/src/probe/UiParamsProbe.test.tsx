// T16 参数表单探针（probe/UiParamsProbe.tsx）——此前零测试（债单 ①）。
//
// 探针页挂的是**真实 CommandParams + 真实 ElementPicker + 真实 api client**，只回答
// 「这两个组件自己能不能用」。测试钉的是它的四条诚实腿：
//  · 未就绪（没 token / 没项目）→ 画「等待登录态…」，不挂 CommandParams（:61-62）；
//  · 就绪 → 挂真 CommandParams（cmdp-* 在场），行摘要与命令 JSON 随 cmd 走（:68-70）；
//  · 往返钮：POST /ui-cases → GET /ui-cases/{id} → 把回读的第一步 JSON 上屏（:40-52）；
//  · 改命令（onChange）→ 往返结果重置回「—」，不拿旧读数冒充新命令的（:64）。
//
// fetch 全 mock（同 planDetail.test.tsx 手法）：bootstrap 走 /auth/me + /projects/{id}，
// ElementPicker 挂载即拉 /ui-elements，往返走 /ui-cases。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import UiParamsProbe from "./UiParamsProbe";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const USER = { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" };

const calls: { url: string; method: string; body: unknown }[] = [];

/** 往返回读的第一步：独特到不可能被硬编码，JSON 上屏必须逐字是它。 */
const RT_STEP = { id: "s1", type: "click", element_id: "el9", input: null };

function mockBackend(over: { elementsFail?: boolean } = {}) {
  calls.length = 0;
  const handler = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    const resp = (status: number, json: unknown) => ({
      ok: status < 400, status,
      json: async () => JSON.parse(JSON.stringify(json)) as unknown,
    }) as unknown as Response;
    if (url === "/api/v1/auth/me" && method === "GET") return resp(200, USER);
    if (url.startsWith("/api/v1/projects/p1") && method === "GET") return resp(200, PROJECT);
    if (url.startsWith("/api/v1/ui-elements") && method === "GET") {
      if (over.elementsFail) return resp(503, { code: "x", message: "元素库不可用", details: {} });
      return resp(200, { items: [], next_cursor: null });
    }
    if (url === "/api/v1/ui-cases" && method === "POST") {
      return resp(201, { id: "uc1", project_id: "p1" });
    }
    if (url.startsWith("/api/v1/ui-cases/uc1") && method === "GET") {
      return resp(200, { id: "uc1", project_id: "p1", name: "probe", priority: "P2",
        enabled: true, steps: [RT_STEP] });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  };
  global.fetch = vi.fn(handler) as unknown as typeof fetch;
  return handler;
}

const gets = (frag: string) => calls.filter((c) => c.method === "GET" && c.url.includes(frag));

beforeEach(() => {
  cleanup();
  localStorage.clear();
  useAuth.setState({ user: null, project: null, ready: false, projectProbe: "idle" });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** 落一份 token + 项目快照到 localStorage，让 bootstrap 走「已登录」分支。 */
function seedAuth(): void {
  localStorage.setItem("tp_token", "tok");
  localStorage.setItem("tp_project", JSON.stringify(PROJECT));
}

describe("UiParamsProbe · 就绪门", () => {
  it("未就绪（无 token）：画「等待登录态…」，不挂 CommandParams，零 fetch", async () => {
    mockBackend();
    render(<UiParamsProbe />);
    expect(await screen.findByText(/等待登录态/)).toBeTruthy();
    expect(screen.getByTestId("page-ui-params-probe")).toBeTruthy();
    // 没挂真表单：CommandParams 的锚点不在场
    expect(screen.queryByTestId("cmdp-type")).toBeNull();
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toHaveLength(0);
  });

  it("就绪（有 token + 项目）：挂真 CommandParams，行摘要与命令 JSON 在场", async () => {
    mockBackend();
    seedAuth();
    render(<UiParamsProbe />);
    // bootstrap→refreshProject 落地后才挂表单
    expect(await screen.findByTestId("cmdp-type")).toBeTruthy();
    expect(screen.getByTestId("cmdp-id").textContent).toBe("u1");
    // click 在 LOCATOR_REQUIRED 且没给定位器 → 摘要是「点击 （未指定元素）」
    expect(screen.getByTestId("probe-summary").textContent).toBe("点击 （未指定元素）");
    // 命令 JSON 逐字是 initialCmd 的序列化
    const json = screen.getByTestId("probe-cmd-json").textContent ?? "";
    expect(json).toContain("\"type\":\"click\"");
    expect(json).toContain("\"id\":\"u1\"");
    // 往返钮在场且可用（有 pid）
    expect(screen.getByTestId("probe-roundtrip-save")).toBeTruthy();
    expect(screen.getByTestId("probe-roundtrip").textContent).toBe("—");
  });
});

describe("UiParamsProbe · 后端往返", () => {
  it("点往返钮：POST /ui-cases → GET /ui-cases/{id} → 第一步 JSON 上屏", async () => {
    mockBackend();
    seedAuth();
    render(<UiParamsProbe />);
    await screen.findByTestId("cmdp-type");
    fireEvent.click(screen.getByTestId("probe-roundtrip-save"));
    // POST 先落：body 带 project_id 与 steps
    await waitFor(() => {
      const post = calls.find((c) => c.method === "POST" && c.url === "/api/v1/ui-cases");
      expect(post).toBeTruthy();
      const b = post!.body as { project_id?: string; steps?: unknown[]; priority?: string };
      expect(b.project_id).toBe("p1");
      expect(b.priority).toBe("P2");
      expect(Array.isArray(b.steps)).toBe(true);
    });
    // 回读落地：往返格逐字是第一步的 JSON
    await waitFor(() =>
      expect(screen.getByTestId("probe-roundtrip").textContent).toBe(JSON.stringify(RT_STEP)));
    expect(gets("/api/v1/ui-cases/uc1").length).toBeGreaterThan(0);
  });

  it("往返之后改命令：往返结果重置回「—」，不拿旧读数冒充新命令", async () => {
    mockBackend();
    seedAuth();
    render(<UiParamsProbe />);
    await screen.findByTestId("cmdp-type");
    fireEvent.click(screen.getByTestId("probe-roundtrip-save"));
    await waitFor(() =>
      expect(screen.getByTestId("probe-roundtrip").textContent).toBe(JSON.stringify(RT_STEP)));
    // 改类型（click→open）会触发 onChange → setRoundtrip("—")
    fireEvent.mouseDown(screen.getByTestId("cmdp-type").querySelector(".ant-select-selector") as Element);
    const opt = await screen.findByText("打开", {
      selector: ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content",
    });
    fireEvent.click(opt);
    await waitFor(() => expect(screen.getByTestId("probe-roundtrip").textContent).toBe("—"));
  });
});
