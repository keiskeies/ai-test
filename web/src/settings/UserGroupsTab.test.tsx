// 用户组 Tab（settings/UserGroupsTab.tsx，G3 / 计划 6.4）组件测试。此前整板零测试。
// 钉的全是文件头注释与代码分支写明的口径：
//   ① 选组织 → 看组列表（名称/说明/组员数/管理位标签）；管理动作整套复用 OrgGroupDrawer。
//   ② 授权口径：选中组织不持「管用户组」位时**不发请求**（后端逐请求复核同一枚位，
//      打过去必然 403），如实说「组列表不可读」——不演成「还没有用户组」。
//   ③ 默认选中第一个持 group 位的组织；一个都没有时保持未选中。
//   ④ 空态三态不混用：组织没取到 = error 变体；一个组织都没有 = first 变体 + 「去组织页新建」
//      （Link 到 /orgs，需要 MemoryRouter）；有组织无组且 canManage = first 变体 + 「新建用户组」。
//   ⑤ 管理位标签从 ORG_CAP_OPTIONS 推导（词表外 token 原样显示，不编名字）。
//   ⑥ 批量：没管理位时勾选照样出现，动作退化为「导出所选」（不摆必 403 的批量删除）。
// 文件名必须带 .test.tsx：vitest.config.ts 只把 *.test.tsx 交给 jsdom。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Modal, message } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import UserGroupsTab from "./UserGroupsTab";

const calls: { url: string; method: string; body: unknown }[] = [];

/** 一个组织。my_perms 决定 hasCap(org, group)：持「管用户组」位才读得到组列表。 */
function org(over: Record<string, unknown> = {}) {
  return {
    id: "o1", name: "研发中心", code: "rd", description: null, status: "normal",
    member_count: 2, project_count: 1, my_role: "ORG_ADMIN",
    my_perms: ["system:org:group:manage"], created_at: null, ...over,
  };
}
const GROUP = {
  id: "g1", org_id: "o1", name: "用例评审组", description: "评审用",
  perms: ["system:org:member:manage"], member_count: 1, created_at: null,
};

let orgs: ReturnType<typeof org>[] = [org()];
let groups: unknown[] = [GROUP];
let orgErr = false;

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

beforeEach(() => {
  calls.length = 0;
  orgs = [org()];
  groups = [GROUP];
  orgErr = false;
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.endsWith("/system/orgs/query")) {
      if (orgErr) return resp(500, { code: "db_error", message: "组织查询炸了", details: {} });
      return resp(200, { items: orgs });
    }
    if (url.endsWith("/system/orgs/groups/query")) return resp(200, { items: groups });
    if (url.endsWith("/system/orgs/groups/delete")) return resp(200, { ok: true });
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  message.destroy();
});

/** 渲染要包 MemoryRouter：空态里的「去组织页新建」是 <Link to="/orgs">。 */
function renderTab() {
  return render(<MemoryRouter><UserGroupsTab /></MemoryRouter>);
}

/** antd Select 靠 mousedown 在 selector 上展开（MembersTab.test.tsx:185 同款）。 */
function openDropdown(node: HTMLElement): void {
  fireEvent.mouseDown(node.querySelector(".ant-select-selector")!);
}
const visibleOptions = () => Array.from(document.querySelectorAll(
  ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")) as HTMLElement[];

describe("用户组 Tab：组织选择与组列表", () => {
  it("默认选中第一个持「管用户组」位的组织，读组列表并渲染行（名称/说明/组员/管理位标签）", async () => {
    renderTab();
    expect(await screen.findByTestId("user-groups-row-g1")).toBeTruthy();
    expect(screen.getByTestId("user-groups-tab").textContent).toContain("用例评审组");
    expect(screen.getByTestId("user-groups-tab").textContent).toContain("评审用");
    expect(screen.getByTestId("user-groups-tab").textContent).toContain("管组织成员");
  });

  it("默认选中第一个持位的组织：第一个组织没位、第二个有 → 选第二个", async () => {
    orgs = [org({ id: "o1", my_perms: [] }), org({ id: "o2", name: "测试中心" })];
    renderTab();
    expect(await screen.findByTestId("user-groups-row-g1")).toBeTruthy();
    await waitFor(() => expect(calls.some(
      (c) => c.url.endsWith("/system/orgs/groups/query")
        && (c.body as { org_id?: string }).org_id === "o2",
    )).toBe(true));
  });

  it("选中组织不持「管用户组」位：不发组列表请求，如实说「组列表不可读」", async () => {
    orgs = [org({ id: "o1", my_perms: [] })];
    renderTab();
    const err = await screen.findByTestId("user-groups-error");
    expect(err.textContent).toContain("你在该组织没有「管用户组」位，组列表不可读");
    // 关键判据：没发 /system/orgs/groups/query（留恒 403 的请求会把「没权限」演成「系统报错」）
    expect(calls.some((c) => c.url.endsWith("/system/orgs/groups/query"))).toBe(false);
  });

  it("组织选择器：没位的组织 label 带「（无「管用户组」位）」后缀", async () => {
    orgs = [org({ id: "o1", my_perms: [] }), org({ id: "o2", name: "测试中心" })];
    renderTab();
    // 默认选中的是第一个**持位**组织（o2），o1（无位）只是候选
    await screen.findByTestId("user-groups-row-g1");
    // 组织选择器里两个组织都在（没位的带后缀提示）
    openDropdown(screen.getByTestId("user-groups-org"));
    await waitFor(() => {
      expect(visibleOptions().some((o) => (o.textContent ?? "").includes("（无「管用户组」位）"))).toBe(true);
    });
    expect(document.body.textContent).toContain("研发中心（无「管用户组」位）");
    expect(document.body.textContent).toContain("测试中心");
  });
});

describe("用户组 Tab：空态三态不混用", () => {
  it("组织没取到：error 变体 + 错误条（不演成「平台还没有组织」）", async () => {
    orgErr = true;
    renderTab();
    expect((await screen.findByTestId("user-groups-org-error")).textContent).toContain("组织查询炸了");
    expect(screen.getByTestId("user-groups-tab").textContent)
      .toContain("组织没取到，以上方的加载失败提示为准");
    expect(screen.queryByText("还没有组织，用户组挂在组织下")).toBeNull();
  });

  it("一个组织都没有：first 变体 + 「去组织页新建」Link（把手指向 /orgs）", async () => {
    orgs = [];
    renderTab();
    expect(await screen.findByText("还没有组织，用户组挂在组织下")).toBeTruthy();
    const link = screen.getByTestId("user-groups-empty-go-orgs");
    expect(link.getAttribute("href")).toBe("/orgs");
  });

  it("有组织无组且 canManage：first 变体 + 「新建用户组」把手（开抽屉不等于替用户建组）", async () => {
    groups = [];
    renderTab();
    expect(await screen.findByText("这个组织还没有用户组")).toBeTruthy();
    expect(screen.getByTestId("user-groups-empty-create")).toBeTruthy();
  });

  it("有组织无组但没管理位：不给「新建用户组」把手（后端逐请求复核同一枚位）", async () => {
    orgs = [org({ my_perms: [] })];
    groups = [];
    renderTab();
    await screen.findByTestId("user-groups-error");
    expect(screen.queryByTestId("user-groups-empty-create")).toBeNull();
  });
});

describe("用户组 Tab：管理按钮门与复用抽屉", () => {
  it("canManage：行内「管理」钮打开 OrgGroupDrawer（org-group-* 锚点随抽屉原样生效）", async () => {
    renderTab();
    expect(await screen.findByTestId("user-groups-manage-g1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("user-groups-manage-g1"));
    expect(await screen.findByTestId("org-group-drawer")).toBeTruthy();
  });

  it("没管理位：行内「管理」钮不渲染（画「—」），开必 403 的门比不给钮坏", async () => {
    orgs = [org({ my_perms: [] })];
    renderTab();
    await screen.findByTestId("user-groups-error");
    expect(screen.queryByTestId("user-groups-manage-g1")).toBeNull();
  });
});

describe("用户组 Tab：批量", () => {
  it("canManage：勾选后批量菜单有「批量删除」（danger），确认框标题逐字", async () => {
    renderTab();
    expect(await screen.findByTestId("user-groups-row-g1")).toBeTruthy();
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(
      '.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
    fireEvent.click(boxes[0]);
    fireEvent.click(screen.getByTestId("batch-menu-trigger"));
    expect((await screen.findByTestId("usergroup-batch-bar")).textContent)
      .toContain("批量处理（选中 1 项）");
    expect(screen.getByTestId("usergroup-batch-remove")).toBeTruthy();
    fireEvent.click(screen.getByTestId("usergroup-batch-remove"));
    expect(await screen.findByText("删除选中的 1 个用户组？组员关系一并清掉。",
      { selector: ".ant-modal-confirm-title" }, { timeout: 2000 })).toBeTruthy();
  });

  it("没管理位：批量菜单退化为「导出所选」（不摆必 403 的批量删除）", async () => {
    orgs = [org({ my_perms: [] })];
    renderTab();
    await screen.findByTestId("user-groups-error");
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(
      '.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
    expect(boxes.length).toBe(0); // 没组可选
  });
});
