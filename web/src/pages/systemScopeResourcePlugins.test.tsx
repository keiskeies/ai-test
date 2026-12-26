// 0138：资源池 / 插件页的系统层视图接线门。
// 钉：① 非系统管理员保持既有项目级行为（没项目 = 诚实引导且零 fetch；只读仍无写钮）；
// ② 系统管理员有项目时默认系统级（D1110：对齐 MS 设置里的「测试资源池 / 插件管理」），可切到项目级（走 /resource-pools、/plugins）；系统级 payload 不含 project_id；
// ③ 系统管理员没项目时直接进系统级视图（系统治理不依赖当前项目）。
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

import ResourcePoolsPage from "./resourcePools";
import PluginsPage from "./plugins";
import { useAuth } from "../auth/store";
import type { UserOut } from "../auth/store";

const ADMIN: UserOut = { id: "u1", account: "admin", name: "管理员", email: null,
  is_system_admin: true, status: "active" };
const MEMBER: UserOut = { id: "u2", account: "a", name: "张三", email: null,
  is_system_admin: false, status: "active" };
const PROJECT_READ = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "MEMBER", my_perms: ["resource:pool:read", "plugin:plugin:read"] };
const PROJECT_READONLY = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "READONLY", my_perms: [] as string[] };

const POOL = {
  id: "p1pool", project_id: "p1", name: "项目池", kind: "local", description: null,
  capacity: 2, enabled: true, created_by: "u1", created_at: null, updated_at: null,
};
const SYS_POOL = {
  id: "sp1", project_id: null, name: "系统池", kind: "api", description: null,
  capacity: 8, enabled: true, created_by: "u1", created_at: null, updated_at: null,
};
const SYS_PLUG = {
  id: "spl1", project_id: null, name: "sys-kafka", kind: "protocol", version: "1.0.0",
  description: null, config: '{"a":1}', enabled: true, loadable: false,
  created_by: "u1", created_at: null, updated_at: null,
};
const PLUG = {
  id: "pl1", project_id: "p1", name: "kafka", kind: "protocol", version: "1.0.0",
  description: null, config: "{}", enabled: true, loadable: false,
  created_by: "u1", created_at: null, updated_at: null,
};

const calls: { url: string; method: string; body: unknown }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function signIn(user: UserOut, project: typeof PROJECT_READ | null): void {
  useAuth.setState({ user, project, ready: true, projectProbe: project ? "some" : "idle" });
}

beforeEach(() => {
  cleanup();
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.includes("/system/resource-pools")) return resp(200, { items: [SYS_POOL] });
    if (url.includes("/system/plugins/meta")) {
      return resp(200, { kinds: ["protocol", "assertion"], note: "插件清单只做登记：没有动态装载点。" });
    }
    if (url.includes("/system/plugins") && method === "GET") return resp(200, { items: [SYS_PLUG] });
    if (url.includes("/resource-pools?")) return resp(200, { items: [POOL] });
    if (url.includes("/plugins/meta")) {
      return resp(200, { kinds: ["protocol", "assertion"], note: "插件清单只做登记：没有动态装载点。" });
    }
    if (url.includes("/plugins?")) return resp(200, { items: [PLUG] });
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("资源池 / 插件页：系统层视图（0138）", () => {
  it("非系统管理员没选项目：诚实引导，系统级与项目级端点一次都不打", () => {
    signIn(MEMBER, null);
    render(<MemoryRouter><ResourcePoolsPage /></MemoryRouter>);
    expect(screen.getByTestId("no-project")).toBeTruthy();
    expect(screen.queryByTestId("pool-scope-switch")).toBeNull();
    expect(calls).toHaveLength(0);
    cleanup();
    render(<MemoryRouter><PluginsPage /></MemoryRouter>);
    expect(screen.getByTestId("no-project")).toBeTruthy();
    expect(screen.queryByTestId("plugin-scope-switch")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("非系统管理员（只读）：不渲染系统层切换；只读仍不渲染任何写钮", async () => {
    signIn(MEMBER, PROJECT_READONLY);
    render(<MemoryRouter><ResourcePoolsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText("项目池")).toBeTruthy());
    expect(screen.queryByTestId("pool-scope-switch")).toBeNull();
    expect(screen.queryByTestId("pool-new")).toBeNull();
    cleanup();
    render(<MemoryRouter><PluginsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText("kafka")).toBeTruthy());
    expect(screen.queryByTestId("plugin-scope-switch")).toBeNull();
    expect(screen.queryByTestId("plugin-new")).toBeNull();
  });

  it("系统管理员有项目：默认系统级（MS 测试资源池），可切到项目级", async () => {
    signIn(ADMIN, PROJECT_READ);
    render(<MemoryRouter><ResourcePoolsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("system-platform-pools")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("系统池")).toBeTruthy());
    expect(screen.getByTestId("pool-scope-switch")).toBeTruthy();
    expect(calls.some((c) => c.method === "GET" && c.url.includes("/system/resource-pools"))).toBe(true);
    // 系统级接口请求不带 project_id
    const sysCall = calls.find((c) => c.method === "GET" && c.url.includes("/system/resource-pools"))!;
    expect(sysCall.url).not.toContain("project_id");
    // 项目级入口保留：切过去才打 /resource-pools
    expect(calls.some((c) => c.url.includes("/resource-pools?"))).toBe(false);
    fireEvent.click(screen.getByText("项目资源池"));
    await waitFor(() => expect(screen.getByTestId("platform-pools")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("项目池")).toBeTruthy());
    expect(calls.some((c) => c.method === "GET" && c.url.includes("/resource-pools?"))).toBe(true);
  });

  it("系统管理员没项目：直接进入系统级资源池/插件视图，不再要求先选项目", async () => {
    signIn(ADMIN, null);
    render(<MemoryRouter><ResourcePoolsPage /></MemoryRouter>);
    expect(screen.queryByTestId("no-project")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("system-platform-pools")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("系统池")).toBeTruthy());
    cleanup();
    render(<MemoryRouter><PluginsPage /></MemoryRouter>);
    expect(screen.queryByTestId("no-project")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("system-platform-plugins")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("sys-kafka")).toBeTruthy());
    expect(screen.getByTestId("sys-plugin-unloaded").textContent).toBe("未装载");
  });

  it("系统管理员插件页：默认系统级（MS 插件管理），可切回项目级走 /plugins", async () => {
    signIn(ADMIN, PROJECT_READ);
    render(<MemoryRouter><PluginsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("system-platform-plugins")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("sys-kafka")).toBeTruthy());
    expect(calls.some((c) => c.url.endsWith("/system/plugins/meta"))).toBe(true);
    expect(calls.some((c) => c.url.includes("/plugins?"))).toBe(false);
    fireEvent.click(screen.getByText("项目插件"));
    await waitFor(() => expect(screen.getByTestId("platform-plugins")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("kafka")).toBeTruthy());
    expect(calls.some((c) => c.url.includes("/plugins?"))).toBe(true);
  });
});
