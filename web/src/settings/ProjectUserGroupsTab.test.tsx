// 项目用户组（settings/ProjectUserGroupsTab.tsx，0130）：钉住权限过滤 + 列表/新建/删除闭环。
//   ① GET 403 → locked 态（project-groups-locked），不画表格/新建钮；
//   ② 权限位选项过滤：只留匹配 ^[a-z][a-z0-9_]*(:[a-z][a-z0-9_]*){1,3}$ 且非 system:/auth: 前缀；
//   ③ 新建：POST /project-user-groups body {project_id,name,description,perms}；
//   ④ is_global 组不摆「删除」菜单项；普通组删除走 Modal.confirm 后 POST /delete；
//   ⑤ 只读（canManage=false）不画新建钮与编辑/删除，主操作为「组成员」。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ProjectUserGroupsTab, { projectPermOptions } from "./ProjectUserGroupsTab";

const calls: { url: string; method: string; body: unknown }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

const G1 = {
  id: "g1", name: "测试工程师组", description: "负责接口用例", type: "PROJECT", scope_id: "p1",
  is_global: false, perms: ["project:api:read"], member_count: 2, created_by: "u1",
  created_at: null, updated_at: null,
};
const G_GLOBAL = {
  ...G1, id: "g2", name: "项目全体成员", description: null, is_global: true, perms: [], member_count: 5,
};

let listStatus = 200;
let listItems: unknown[] = [G1, G_GLOBAL];

beforeEach(() => {
  cleanup();
  document.querySelectorAll(".ant-modal-root, .ant-modal-confirm, .ant-drawer-root").forEach((n) => n.remove());
  calls.length = 0;
  listStatus = 200;
  listItems = [G1, G_GLOBAL];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = null;
    if (typeof init?.body === "string") {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    }
    calls.push({ url, method, body });
    if (url.includes("/project-user-groups?")) {
      if (listStatus >= 400) return resp(listStatus, { code: "forbidden", message: "没有 project:user_group:read" });
      return resp(200, { items: listItems });
    }
    if (url.includes("/project-user-groups/members")) {
      return resp(200, { items: [{ id: "m1", group_id: "g1", user_id: "u1", account: "alice", name: "Alice" }] });
    }
    if (url.includes("/role-perm-tree")) {
      return resp(200, { nodes: [
        { key: "project", title: "项目", children: [
          { key: "project:api:read", title: "读接口" },
          { key: "project:def:create", title: "建接口" },
        ] },
        { key: "system", title: "平台", children: [
          { key: "system:user:read", title: "读用户" },
          { key: "auth:password:self", title: "改密码" },
          { key: "project:bad*", title: "非法格式" },
        ] },
      ] });
    }
    if (url.includes("/project-user-groups/delete")) return resp(200, { ok: true });
    if (url.includes("/project-user-groups/update")) return resp(200, G1);
    if (url.includes("/project-user-groups") && method === "POST") return resp(200, { ...G1, id: "g3" });
    if (url.includes("/projects/p1/members")) return resp(200, { items: [] });
    return resp(200, {});
  }) as unknown as typeof fetch;
});

describe("ProjectUserGroupsTab（0130 项目用户组）", () => {
  it("① GET 403 → locked 态；不渲染表格/新建钮", async () => {
    listStatus = 403;
    render(<ProjectUserGroupsTab projectId="p1" canManage />);
    await waitFor(() => expect(screen.getByTestId("project-groups-locked")).toBeTruthy());
    expect(screen.getByTestId("project-groups-locked").textContent).toContain("没有项目用户组读取权限");
    expect(screen.queryByTestId("project-group-create")).toBeNull();
    expect(screen.queryByTestId("tab-project-user-groups")).toBeNull();
  });

  it("② 权限位过滤：保留项目位，剔除 system:/auth: 与非法格式", () => {
    const opts = projectPermOptions([{
      key: "root", title: "根", children: [
        { key: "project:api:read", title: "a" },
        { key: "system:user:read", title: "b" },
        { key: "auth:password:self", title: "c" },
        { key: "bad-format", title: "d" },
        { key: "project:too:many:levels:x", title: "e" },
      ],
    }]);
    expect(opts.map((o) => o.key)).toEqual(["project:api:read"]);
  });

  it("③ 新建：权限位只列可选项目位；保存 POST body 逐字", async () => {
    render(<ProjectUserGroupsTab projectId="p1" canManage />);
    await waitFor(() => expect(screen.getByTestId("project-group-row-g1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("project-group-create"));
    await waitFor(() => expect(screen.getByTestId("project-group-drawer")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("project-group-perm-project:api:read")).toBeTruthy());
    expect(screen.queryByTestId("project-group-perm-system:user:read")).toBeNull();
    expect(screen.queryByTestId("project-group-perm-auth:password:self")).toBeNull();
    expect(screen.queryByTestId("project-group-perm-project:bad*")).toBeNull();

    fireEvent.change(screen.getByTestId("project-group-name"), { target: { value: "接口组" } });
    fireEvent.change(screen.getByTestId("project-group-desc"), { target: { value: "说明文字" } });
    fireEvent.click(screen.getByTestId("project-group-perm-project:def:create"));
    fireEvent.click(screen.getByTestId("project-group-save"));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/project-user-groups") && c.method === "POST")).toBe(true));
    const post = calls.find((c) => c.url.endsWith("/project-user-groups") && c.method === "POST")!;
    expect(post.body).toEqual({
      project_id: "p1", name: "接口组", description: "说明文字", perms: ["project:def:create"],
    });
  });

  it("④ is_global 组没有删除项；普通组删除需确认后 POST /delete", async () => {
    render(<ProjectUserGroupsTab projectId="p1" canManage />);
    await waitFor(() => expect(screen.getByTestId("project-group-row-g1")).toBeTruthy());

    // 普通组：⋯ 菜单里有删除项
    fireEvent.click(screen.getByTestId("project-group-row-actions-g1-more"));
    await waitFor(() => expect(document.querySelector('[data-testid="project-group-delete-g1"]')).toBeTruthy());
    const delEl = document.querySelector('[data-testid="project-group-delete-g1"]') as HTMLElement;
    const menu1 = delEl.closest(".ant-dropdown") as HTMLElement;
    expect(menu1).toBeTruthy();
    // 取消零请求
    fireEvent.click(delEl);
    await waitFor(() => expect(document.querySelector(".ant-modal-confirm")).toBeTruthy());
    const box = document.querySelector(".ant-modal-confirm") as HTMLElement;
    expect(box.textContent).toContain("删除项目用户组「测试工程师组」？");
    fireEvent.click(within(box).getByRole("button", { name: /取\s*消/ }));
    await new Promise((r) => setTimeout(r, 30));
    expect(calls.some((c) => c.url.includes("/project-user-groups/delete"))).toBe(false);

    // 全量成员组（is_global）：同一位置开菜单，无删除项、有组成员项
    fireEvent.click(screen.getByTestId("project-group-row-actions-g2-more"));
    await waitFor(() => expect(document.querySelector('[data-testid="project-group-members-g2"]')).toBeTruthy());
    const memEl = document.querySelector('[data-testid="project-group-members-g2"]') as HTMLElement;
    const menu2 = memEl.closest(".ant-dropdown") as HTMLElement;
    expect(within(menu2).queryByTestId("project-group-delete-g2")).toBeNull();
    expect(within(menu2).queryByTestId("project-group-members-g2")).toBeTruthy();

    // 回到普通组删除：确认后 POST 逐字
    fireEvent.click(screen.getByTestId("project-group-row-actions-g1-more"));
    await waitFor(() => expect(document.querySelector('[data-testid="project-group-delete-g1"]')).toBeTruthy());
    fireEvent.click(document.querySelector('[data-testid="project-group-delete-g1"]') as HTMLElement);
    await waitFor(() => expect(screen.getByText("删除项目用户组「测试工程师组」？", { selector: ".ant-modal-confirm-title" })).toBeTruthy());
    const boxes = Array.from(document.querySelectorAll(".ant-modal-confirm")) as HTMLElement[];
    const box2 = boxes[boxes.length - 1];
    fireEvent.click(within(box2).getByRole("button", { name: /删\s*除/ }));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/project-user-groups/delete"))).toBe(true));
    expect(calls.find((c) => c.url.includes("/project-user-groups/delete"))!.body)
      .toEqual({ project_id: "p1", group_id: "g1" });
  });

  it("⑤ 只读：不画新建钮，主操作是「成员」而不是「编辑/删除」", async () => {
    render(<ProjectUserGroupsTab projectId="p1" canManage={false} />);
    await waitFor(() => expect(screen.getByTestId("project-group-row-g1")).toBeTruthy());
    expect(screen.queryByTestId("project-group-create")).toBeNull();
    expect(screen.getByTestId("project-group-members-g1")).toBeTruthy();
    expect(screen.queryByTestId("project-group-edit-g1")).toBeNull();
    // 成员抽屉加载组成员
    fireEvent.click(screen.getByTestId("project-group-members-g1"));
    await waitFor(() => expect(screen.getByTestId("project-group-members-drawer")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("project-group-member-u1")).toBeTruthy());
    expect(screen.queryByTestId("project-group-member-add")).toBeNull();
  });
});
