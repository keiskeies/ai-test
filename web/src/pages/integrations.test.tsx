// 服务集成独立页（pages/integrations.tsx）单测：此前零测试（债单 ①）。
//
// 这一页只做三件可证的事，全部钉在这里：
//  · 没选项目 → ProjectGate 画「先在工作台选项目」，登记面一个 fetch 都不发；
//  · 无 integration:integration:read → 权限提示逐字上屏，登记面锚点不渲染（无权限不是空表）；
//  · 有读取位 → integrations-page 卡在场，登记面真挂上，GET 走 /service-integrations。
//
// fetch 全 mock（PlatformOpsTab.test.tsx 同款手法）：只回列表要用的两个端点，
// 其余一律抛错——「没 mock 的请求」抛出来就是断言的一部分，不许悄悄吞掉。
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

import IntegrationsPage from "./integrations";
import { useAuth } from "../auth/store";
import type { UserOut } from "../auth/store";

const USER: UserOut = { id: "u1", account: "a", name: "张三", email: null,
  is_system_admin: false, status: "active" };
/** 有读取位：精确位，不给 * ——避免通配把「无权限」那条腿也盖住。 */
const PROJECT_READ = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "MEMBER", my_perms: ["integration:integration:read"] };
/** 只读角色：READONLY 兜底表是 ["*:read"]，含 integration:integration:read 但无任何写位。 */
const PROJECT_READONLY = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "READONLY", my_perms: [] as string[] };

const INT = {
  id: "i1", project_id: "p1", kind: "github", name: "主仓库",
  base_url: "https://api.github.com", has_token: true, token_hint: "****abcd",
  description: null, enabled: true, created_by: "u1", created_at: null, updated_at: null,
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
    if (url.includes("/service-integrations/meta")) return resp(200, { kinds: ["github", "gitlab", "gitee"] });
    if (url.includes("/service-integrations?") && method === "GET") return resp(200, { items: [INT] });
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const gets = (frag: string) => calls.filter((c) => c.method === "GET" && c.url.includes(frag));

describe("服务集成独立页", () => {
  it("没选项目：诚实引导，登记面零 fetch（不拿别人的项目演数据）", () => {
    signIn(null);
    render(<MemoryRouter><IntegrationsPage /></MemoryRouter>);
    expect(screen.getByTestId("page-integrations")).toBeTruthy();
    expect(screen.getByTestId("no-project")).toBeTruthy();
    expect(screen.getByText("先在工作台选项目")).toBeTruthy();
    // 登记面锚点与它的两个取数请求都不该在场。
    expect(screen.queryByTestId("integrations-page")).toBeNull();
    expect(gets("/service-integrations")).toHaveLength(0);
  });

  it("无读取位：权限提示逐字上屏，不渲染登记面（无权限 ≠ 空表）", () => {
    signIn({ ...PROJECT_READ, my_perms: ["api:def:read"] });
    render(<MemoryRouter><IntegrationsPage /></MemoryRouter>);
    expect(screen.getByText("没有服务集成读取权限（integration:integration:read）")).toBeTruthy();
    expect(screen.queryByTestId("integrations-page")).toBeNull();
    expect(screen.queryByTestId("platform-integrations")).toBeNull();
    expect(gets("/service-integrations")).toHaveLength(0);
  });

  it("有读取位：卡与登记面在场，列表真取到（令牌只回末 4 位）", async () => {
    signIn(PROJECT_READ);
    render(<MemoryRouter><IntegrationsPage /></MemoryRouter>);
    expect(screen.getByTestId("page-integrations")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("integrations-page")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("主仓库")).toBeTruthy());
    expect(screen.getByTestId("platform-integrations")).toBeTruthy();
    // 登记口径那句话必须在屏上：只登记配置、不主动探测连通性。
    expect(screen.getByText(/只登记配置，不主动发起任何出站请求/)).toBeTruthy();
    expect(screen.getByText("****abcd")).toBeTruthy();
    expect(gets("/service-integrations?").length).toBeGreaterThan(0);
  });

  it("只读角色：读得到、写不进——启停与删除钮一个都不渲染", async () => {
    signIn(PROJECT_READONLY);
    render(<MemoryRouter><IntegrationsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText("主仓库")).toBeTruthy());
    // 只读横幅是「这一页没有任何编辑权限」的诚实陈述（ProjectGate 共用的那条）。
    expect(screen.getByTestId("readonly-banner")).toBeTruthy();
    expect(screen.getByTestId("platform-integrations")).toBeTruthy();
    // 无权限的按钮不渲染，不是置灰：新建 / 行内编辑 / 行内删除都不在 DOM 里。
    expect(screen.queryByTestId("si-new")).toBeNull();
    expect(screen.queryByTestId("si-edit")).toBeNull();
    expect(screen.queryByTestId("si-row-actions")).toBeNull();
    // 启停开关是数据行的一部分（恒渲染），只读时必须是 disabled——按不动，不是能点。
    const toggle = screen.getByTestId("si-toggle-i1") as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });
});
