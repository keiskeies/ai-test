// 项目成员 0130 扩展（settings/MembersTab.tsx）：钉住成员列新字段与用户组多选写入。
//   ① 行内展示邮箱/项目用户组（分组名标签）；电话默认收起（首屏可见列 ≤8，但列设置里可选）。
//   ② 添加成员时选项目用户组 → PUT body {role_code, group_ids}；不选组 → body 只有 {role_code}。
//   ③ 无 project:user_group:read（组列表 403）不拦成员页，下拉为空仍能加人。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider } from "antd";
import { message } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import MembersTab from "./MembersTab";

interface Call { url: string; method: string; body?: string }

const ROWS = [
  {
    id: "m1", project_id: "p1", user_id: "u1", role_code: "PROJECT_ADMIN",
    account: "admin", name: "管理员", email: "admin@example.com", phone: "13800000001",
    group_ids: ["g1"], groups: [{ id: "g1", name: "测试组", type: "PROJECT", scope_id: "p1", is_global: false }],
  },
  {
    id: "m2", project_id: "p1", user_id: "u2", role_code: "MEMBER",
    account: "lisi", name: "李四", email: null, phone: null, group_ids: [], groups: [],
  },
];

const GROUPS = [
  { id: "g1", name: "测试组", description: null, type: "PROJECT", scope_id: "p1", is_global: false, perms: [], member_count: 1, created_by: null, created_at: null, updated_at: null },
  { id: "g2", name: "运维组", description: null, type: "PROJECT", scope_id: "p1", is_global: false, perms: [], member_count: 0, created_by: null, created_at: null, updated_at: null },
];

const BUILTIN = [
  { code: "PROJECT_ADMIN", name: "项目管理员", perms: [] },
  { code: "MEMBER", name: "成员", perms: [] },
  { code: "READONLY", name: "只读", perms: [] },
];

const FILTER_META = {
  view_type: "member", view_label: "项目成员", supported_view_types: ["member"],
  fields: [{ field: "account", label: "账号", kind: "text", ops: ["CONTAINS"] }], unavailable: {},
};

function res(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

function mockBackend(opts: { groupStatus?: number } = {}): Call[] {
  const calls: Call[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method, body: init?.body ? String(init.body) : undefined });
    if (url.includes("/filter-meta?")) return res(200, FILTER_META);
    if (url.includes("/saved-views?")) return res(200, []);
    if (method === "GET" && url.startsWith("/api/v1/projects/p1/members")) return res(200, { items: ROWS });
    if (method === "GET" && url === "/api/v1/roles") return res(200, { items: BUILTIN });
    if (method === "GET" && url.startsWith("/api/v1/custom-roles?")) return res(200, { items: [], next_cursor: null });
    if (method === "GET" && url.startsWith("/api/v1/project-member-candidates?")) {
      return res(200, { items: [{ id: "u9", account: "zhangsan", name: "张三", is_member: false }], next_cursor: null });
    }
    if (method === "GET" && url.startsWith("/api/v1/project-user-groups?")) {
      if (opts.groupStatus && opts.groupStatus >= 400) {
        return res(opts.groupStatus, { code: "forbidden", message: "没有 project:user_group:read" });
      }
      return res(200, { items: GROUPS });
    }
    if (method === "PUT" && /^\/api\/v1\/projects\/p1\/members\/[^/]+$/.test(url)) return res(200, ROWS[0]);
    return res(200, { ok: true });
  }) as unknown as typeof fetch;
  return calls;
}

function renderTab() {
  return render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <MembersTab projectId="p1" canManage canSaveView canDeleteView selfId="u1" />
    </ConfigProvider>,
  );
}

function openDropdown(node: HTMLElement): void {
  fireEvent.mouseDown(node.querySelector(".ant-select-selector")!);
}

const visibleOptions = () => Array.from(document.querySelectorAll(
  ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")) as HTMLElement[];

async function clickOption(label: string): Promise<void> {
  await waitFor(() => {
    expect(visibleOptions().some((o) => (o.textContent ?? "").includes(label))).toBe(true);
  });
  fireEvent.click(visibleOptions().find((o) => (o.textContent ?? "").includes(label))!);
}

beforeEach(() => {
  cleanup();
  message.destroy();
});
afterEach(() => cleanup());

describe("MembersTab 0130 字段与用户组多选", () => {
  it("① 成员行展示邮箱 + 用户组标签；电话默认收起（首屏 ≤8 列）", async () => {
    mockBackend();
    renderTab();
    await waitFor(() => expect(screen.getAllByTestId("member-email").length).toBe(2));
    expect(screen.getAllByTestId("member-email")[0].textContent).toBe("admin@example.com");
    expect(screen.getAllByTestId("member-email")[1].textContent).toBe("—");
    const groups = screen.getAllByTestId("member-groups");
    expect(groups[0].textContent).toContain("测试组");
    expect(groups[1].textContent).toBe("—");
    // 电话列默认收起：表头里不出现「电话」，但列设置里仍可选
    expect(document.querySelector("thead")?.textContent ?? "").not.toContain("电话");
  });

  it("② 选人 + 选用户组 → PUT body {role_code, group_ids}；不选组只带 role_code", async () => {
    const calls = mockBackend();
    renderTab();
    await screen.findAllByTestId("member-account");

    fireEvent.click(screen.getByTestId("member-add"));
    await waitFor(() => expect(screen.getByTestId("member-new-groups")).toBeTruthy());
    openDropdown(screen.getByTestId("member-candidate"));
    await clickOption("zhangsan · 张三");
    openDropdown(screen.getByTestId("member-new-groups"));
    await clickOption("测试组");
    fireEvent.click(screen.getByTestId("member-add-ok"));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.url).toBe("/api/v1/projects/p1/members/u9");
    expect(JSON.parse(put.body!)).toEqual({ role_code: "MEMBER", group_ids: ["g1"] });
  });

  it("③ 组列表 403 不拦成员页：不选组照常加人，body 只有 {role_code}", async () => {
    const calls = mockBackend({ groupStatus: 403 });
    renderTab();
    await screen.findAllByTestId("member-account");
    fireEvent.click(screen.getByTestId("member-add"));
    await screen.findByTestId("member-modal");
    openDropdown(screen.getByTestId("member-candidate"));
    await clickOption("zhangsan · 张三");
    fireEvent.click(screen.getByTestId("member-add-ok"));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    expect(JSON.parse(calls.find((c) => c.method === "PUT")!.body!)).toEqual({ role_code: "MEMBER" });
  });
});
