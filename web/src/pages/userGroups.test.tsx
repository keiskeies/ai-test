// 用户组页（/user-groups）的 D-6 三腿。这一页没有项目级权限位可门——授权按组织动态
// （后端 org_group_list 体内 _require_cap，org_services.py:546），所以门径是
// 「先拉一次组织清单，再按 my_perms 判」：
// ① 有组织但处处无「管用户组」位 → 整页 locked，groups/query 零请求（orgs/query 是
//    门径本身的决策输入，允许发且只发一次）；
// ② 任一组织持位（ORG_ADMIN/持位组员）→ 照常渲染 UserGroupsTab，groups/query 发出；
// ③ 组织清单 500 → error + 重试，不许画 locked（§13.0：没取到 ≠ 没权限）。
// 另有系统管理员直过的腿：is_system_admin 布尔直过（不比对 my_role 字符串）。
// platformSurfaces.test.tsx 钉的是「有位的 ORG_ADMIN 进得来」，本文件钉其余三腿。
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
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import UserGroupsPage from "./userGroups";
import { useAuth } from "../auth/store";
import { ORG_CAP } from "../api/org";

const USER = { id: "u1", account: "a", name: "张三", email: null,
  is_system_admin: false, status: "active" };

function org(myPerms: string[]): Record<string, unknown> {
  return { id: "o1", name: "履约中心", code: "ly", description: null, status: "normal",
    member_count: 5, project_count: 2, my_role: "MEMBER", my_perms: myPerms,
    created_at: null };
}
const GROUP = { id: "g1", org_id: "o1", name: "测试组", description: null,
  perms: [ORG_CAP.group], member_count: 2, created_at: null };

let calls: { url: string; method: string }[] = [];
let orgsStatus = 200;
let withCap = true;

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function stubFetch(): void {
  calls = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });
    // groups/query 的 URL 含 "orgs"，必须先于 orgs/query 判。
    if (url.includes("/system/orgs/groups/query")) return resp(200, { items: [GROUP] });
    if (url.includes("/system/orgs/query")) {
      if (orgsStatus !== 200) return resp(orgsStatus, { code: "boom", message: "组织服务未就绪" });
      return resp(200, { items: [org(withCap ? [ORG_CAP.group] : [])] });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

const orgsCalls = () => calls.filter((c) => c.url.includes("/system/orgs/query")).length;
const groupsCalls = () => calls.filter((c) => c.url.includes("/system/orgs/groups/query")).length;

function seed(over: { is_system_admin?: boolean } = {}): void {
  useAuth.setState({ user: { ...USER, ...over }, project: null, ready: true });
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  orgsStatus = 200;
  withCap = true;
  stubFetch();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderPage(): void {
  render(<MemoryRouter><UserGroupsPage /></MemoryRouter>);
}

describe("用户组页 · D-6 组织位门三腿", () => {
  it("名下组织都无「管用户组」位：整页 locked，groups/query 零请求", async () => {
    withCap = false;
    seed();
    renderPage();
    const gate = await screen.findByTestId("user-groups-no-gate");
    expect(gate.textContent).toContain("缺少「管用户组」权限");
    expect(screen.getByTestId("user-groups-no-gate-body").textContent).toContain("刷新不会改变结论");
    // 不演「加载失败」，也不摆那具读必然 403 的表格。
    expect(gate.textContent).not.toContain("加载失败");
    expect(screen.queryByTestId("user-groups-tab")).toBeNull();
    expect(groupsCalls()).toBe(0);
    // orgs/query 是门径的决策输入：发且只发一次（Tab 没挂载，不会重复拉）。
    expect(orgsCalls()).toBe(1);
  });

  it("组织持位：Tab 照常渲染，组列表请求真的发出", async () => {
    seed();
    renderPage();
    expect(await screen.findByTestId("user-groups-tab")).not.toBeNull();
    await waitFor(() => expect(screen.getByTestId("user-groups-row-g1")).not.toBeNull());
    expect(groupsCalls()).toBeGreaterThan(0);
    expect(screen.queryByTestId("user-groups-no-gate")).toBeNull();
  });

  it("系统管理员直过：组织一位不带也进 Tab（不比对 my_role 字符串）", async () => {
    withCap = false;
    seed({ is_system_admin: true });
    renderPage();
    expect(await screen.findByTestId("user-groups-tab")).not.toBeNull();
    expect(screen.queryByTestId("user-groups-no-gate")).toBeNull();
  });

  it("组织清单 500：error + 重试，不许画 locked", async () => {
    orgsStatus = 500;
    seed();
    renderPage();
    const errBox = await screen.findByTestId("user-groups-gate-error");
    expect(errBox.textContent).toContain("组织服务未就绪");
    expect(screen.queryByTestId("user-groups-no-gate")).toBeNull();
    // 重试不是装饰：点下去真再拉一次组织清单。
    const before = orgsCalls();
    fireEvent.click(screen.getByTestId("user-groups-gate-retry"));
    await waitFor(() => expect(orgsCalls()).toBeGreaterThan(before));
  });
});
