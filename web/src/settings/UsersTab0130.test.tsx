// 0130 用户管理补齐：删除用户 / 手机号与 ID 展示编辑 / 用户组多选归属 / 批量加入用户组。
// 口径来源 backend modules/iam/user_services.py：
// - 删除：POST /system/users/{id}/delete（body {user_id}）；不能删自己（前端不渲染把手，
//   后端仍 400 复核）；最后一个可用管理员由后端拦下（管理员行确认框带预告）。
// - 手机号：UserOut.phone / UserCreateIn.phone / UserUpdateIn.phone（""=清除，缺键=不改）。
// - 用户组：GET/POST /system/users/{id}/groups（整体替换）；POST /system/users/groups/batch-add。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConfigProvider, Modal, message } from "antd";
import UsersTab from "./UsersTab";
import { useAuth } from "../auth/store";
import type { UserRow } from "../api/api";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

type Row = UserRow & { created_at?: string | null; phone?: string | null;
  groups?: Array<{ id: string; name: string; type: string; scope_id?: string | null; is_global?: boolean }> };

const ADMIN: Row = {
  id: "u1", account: "admin", name: "管理员", email: null, phone: "13900000001",
  is_system_admin: true, status: "active", created_at: null,
};
const LI: Row = {
  id: "u2", account: "lisi", name: "李四", email: "li@x.com", phone: "13800000000",
  is_system_admin: false, status: "active", created_at: "2025-12-31T16:00:00+00:00",
};

const GROUP_G1 = {
  id: "g1", name: "平台运维组", description: null, type: "SYSTEM", scope_id: null,
  is_global: false, perms: ["system:user:read"], member_count: 1,
  created_by: null, created_at: null, updated_at: null,
};
const GROUP_G2 = {
  id: "g2", name: "空间治理组", description: null, type: "WORKSPACE", scope_id: "w1",
  is_global: false, perms: ["system:workspace:read"], member_count: 0,
  created_by: null, created_at: null, updated_at: null,
};

const FILTER_META = {
  view_type: "user", view_label: "平台用户", supported_view_types: ["user"],
  fields: [{ field: "account", label: "账号", kind: "text",
    ops: ["CONTAINS", "NOT_CONTAINS", "EQUALS", "NOT_EQUALS"] }],
  unavailable: {},
};

interface Call { url: string; method: string; body?: string }
type Resp = { status: number; body: unknown };

function res(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

function mockBackend(rows: Row[], over: {
  userGroupIds?: string[];
  batchResp?: Resp;
  deleteResp?: Resp;
} = {}): Call[] {
  const calls: Call[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method, body: init?.body ? String(init.body) : undefined });
    if (url.includes("/filter-meta?")) return res(200, FILTER_META);
    if (url.includes("/saved-views?")) return res(200, []);
    if (method === "GET" && url.startsWith("/api/v1/system/users?")) {
      return res(200, { items: rows, next_cursor: null });
    }
    if (method === "GET" && /^\/api\/v1\/system\/users\/[^/]+\/groups$/.test(url)) {
      return res(200, { user_id: "u2", group_ids: over.userGroupIds ?? [], items: [] });
    }
    if (method === "POST" && /^\/api\/v1\/system\/users\/[^/]+\/groups$/.test(url)) {
      return res(200, { user_id: "u2", group_ids: [], items: [] });
    }
    if (method === "GET" && url.startsWith("/api/v1/system/user-groups")) {
      return res(200, { items: [GROUP_G1, GROUP_G2] });
    }
    if (method === "POST" && url === "/api/v1/system/users/groups/batch-add") {
      const r = over.batchResp ?? { status: 200, body: { added: 1, skipped: 0, failures: [] } };
      return res(r.status, r.body);
    }
    if (method === "PATCH" && url.startsWith("/api/v1/system/users/")) {
      return res(200, rows[0]);
    }
    if (method === "POST" && /\/system\/users\/[^/]+\/delete$/.test(url)) {
      const r = over.deleteResp ?? { status: 200, body: { ok: true } };
      return res(r.status, r.body);
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
  return calls;
}

const delPosts = (c: Call[]) => c.filter((x) => x.method === "POST" && /\/system\/users\/[^/]+\/delete$/.test(x.url));
const groupPosts = (c: Call[]) => c.filter((x) => x.method === "POST" && /\/system\/users\/[^/]+\/groups$/.test(x.url));
const batchGroupPosts = (c: Call[]) => c.filter((x) => x.method === "POST" && x.url === "/api/v1/system/users/groups/batch-add");

function renderTab(over: {
  canCreate?: boolean; canUpdate?: boolean; canDisable?: boolean; canDelete?: boolean; selfId?: string;
} = {}) {
  return render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <UsersTab projectId="p1"
        canCreate={over.canCreate ?? true}
        canUpdate={over.canUpdate ?? true}
        canDisable={over.canDisable ?? true}
        canDelete={over.canDelete ?? false}
        selfId={over.selfId ?? ""} />
    </ConfigProvider>,
  );
}

function moreOf(account: string): HTMLElement | null {
  const cell = screen.getAllByTestId("user-account").find((n) => n.textContent === account);
  if (!cell) throw new Error("行没画出来: " + account);
  return (cell.closest("tr") as HTMLElement)
    .querySelector('[data-testid="users-row-actions-more"]');
}
function openMenu(): HTMLElement | null {
  const all = Array.from(document.querySelectorAll<HTMLElement>(".ant-dropdown"))
    .filter((n) => !n.classList.contains("ant-dropdown-hidden")
      && (n.querySelector("[data-testid='user-toggle']") || n.querySelector("[data-testid='user-delete']")));
  return all.length ? all[all.length - 1] : null;
}
async function openRowMenu(account: string): Promise<HTMLElement> {
  const more = moreOf(account);
  if (!more) throw new Error("该行没有 ⋯: " + account);
  fireEvent.click(more);
  await waitFor(() => expect(openMenu()).not.toBeNull(), { timeout: 2000 });
  return openMenu() as HTMLElement;
}
function openSelect(testid: string): void {
  fireEvent.mouseDown(screen.getByTestId(testid).querySelector(".ant-select-selector")!);
}
const visibleOptions = () => Array.from(document.querySelectorAll(
  ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")) as HTMLElement[];
async function clickOption(label: string): Promise<void> {
  await waitFor(() => expect(
    visibleOptions().some((o) => (o.textContent ?? "").includes(label)),
  ).toBe(true));
  fireEvent.click(visibleOptions().find((o) => (o.textContent ?? "").includes(label))!);
}
function toastText(): string {
  return Array.from(document.querySelectorAll(".ant-message")).map((n) => n.textContent).join("|");
}

beforeEach(() => {
  cleanup();
  message.destroy();
  // D1640：列设置默认集一改，前面用例里勾掉的列会经 localStorage 漏进后面用例——每条都从「没设过」起。
  localStorage.removeItem("tp.listCols.user");
  useAuth.setState({ user: null, project: null });
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
});
afterEach(() => cleanup());

describe("0130 手机号 / ID 展示与编辑", () => {
  it("手机号/ID 列默认收起，列设置可勾出并逐行显示（null 手机号画 —）", async () => {
    mockBackend([ADMIN, { ...LI, phone: null }]);
    renderTab();
    await screen.findAllByTestId("user-account");
    expect(document.querySelector(".ant-table-thead")?.textContent).not.toContain("手机号");
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    fireEvent.click(boxes[labels.indexOf("手机号")]);
    // D1640：MS 的「ID」是登录账号列（本地叫「名称」的 account）；内部 uuid 列改名「记录 ID」。
    fireEvent.click(boxes[labels.indexOf("记录 ID")]);
    await waitFor(() => expect(document.querySelector(".ant-table-thead")?.textContent).toContain("手机号"));
    expect(screen.getAllByTestId("user-phone").map((n) => n.textContent))
      .toEqual(["13900000001", "—"]);
    expect(screen.getAllByTestId("user-id").map((n) => n.textContent)).toEqual(["u1", "u2"]);
  });

  it("D1640 用户组列：默认显示并画列表带出的组名 Tag（没有组画 —），列设置可收起", async () => {
    mockBackend([
      { ...ADMIN, groups: [{ id: "g1", name: "平台运维组", type: "SYSTEM" }, { id: "g2", name: "空间治理组", type: "WORKSPACE" }] },
      { ...LI, groups: [] },
    ]);
    renderTab();
    await screen.findAllByTestId("user-account");
    expect(document.querySelector(".ant-table-thead")?.textContent).toContain("用户组");
    const cells = screen.getAllByTestId("user-groups");
    expect(cells[0].textContent).toContain("平台运维组");
    expect(cells[0].textContent).toContain("空间治理组");
    expect(cells[1].textContent).toBe("—");
    // 列设置仍可把它收起（勾掉 = 表头与单元格一起消失）。
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    fireEvent.click(boxes[labels.indexOf("用户组")]);
    await waitFor(() => expect(document.querySelector(".ant-table-thead")?.textContent).not.toContain("用户组"));
    expect(screen.queryAllByTestId("user-groups")).toHaveLength(0);
  });

  it("新建用户带手机号：POST /system/users body 含 phone；留空时不带 phone 键", async () => {
    const calls = mockBackend([ADMIN]);
    renderTab();
    await screen.findAllByTestId("user-account");
    fireEvent.click(screen.getByTestId("user-create"));
    await screen.findByTestId("user-form");
    fireEvent.change(screen.getByTestId("user-field-account"), { target: { value: "zhangsan" } });
    fireEvent.change(screen.getByTestId("user-field-name"), { target: { value: "张三" } });
    fireEvent.change(screen.getByTestId("user-field-phone"), { target: { value: "13700000000" } });
    fireEvent.change(screen.getByTestId("user-field-password"), { target: { value: "Passw0rd!" } });
    fireEvent.click(await screen.findByTestId("user-create-ok"));
    await waitFor(() => expect(calls.some(
      (c) => c.method === "POST" && c.url === "/api/v1/system/users")).toBe(true));
    const body = JSON.parse(calls.find(
      (c) => c.method === "POST" && c.url === "/api/v1/system/users")!.body!);
    expect(body.phone).toBe("13700000000");
    expect(body.account).toBe("zhangsan");
  });

  it("编辑弹窗预填手机号并展示用户 ID；改手机号 → PATCH 带 phone；清空 → phone:''", async () => {
    const calls = mockBackend([ADMIN, LI]);
    renderTab();
    await screen.findAllByTestId("user-pw");
    fireEvent.click(screen.getAllByTestId("user-pw")[1]);
    await screen.findByTestId("pw-modal");
    expect(screen.getByTestId("pw-id").textContent).toBe("u2");
    expect((screen.getByTestId("pw-field-phone") as HTMLInputElement).value).toBe("13800000000");
    fireEvent.change(screen.getByTestId("pw-field-phone"), { target: { value: "13600000000" } });
    fireEvent.click(await screen.findByTestId("pw-ok"));
    await waitFor(() => expect(calls.some(
      (c) => c.method === "PATCH" && c.url === "/api/v1/system/users/u2")).toBe(true));
    const patches = calls.filter((c) => c.method === "PATCH" && c.url === "/api/v1/system/users/u2");
    expect(JSON.parse(patches[0].body!).phone).toBe("13600000000");

    // 清空手机号：送到后端是 ""（UserUpdateIn.phone="" 的清除语义），不是 null/缺键
    cleanup();
    document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
    const calls2 = mockBackend([ADMIN, LI]);
    renderTab();
    await screen.findAllByTestId("user-pw");
    fireEvent.click(screen.getAllByTestId("user-pw")[1]);
    await screen.findByTestId("pw-modal");
    fireEvent.change(screen.getByTestId("pw-field-phone"), { target: { value: "" } });
    fireEvent.click(await screen.findByTestId("pw-ok"));
    await waitFor(() => expect(calls2.some((c) => c.method === "PATCH")).toBe(true));
    const body2 = JSON.parse(calls2.find((c) => c.method === "PATCH")!.body!);
    expect(body2.phone).toBe("");
  });
});

describe("0130 删除用户", () => {
  it("canDelete=true：行菜单有「删除」，二次确认说清级联后果，确认后 POST delete 并重拉", async () => {
    const calls = mockBackend([ADMIN, LI]);
    renderTab({ canDelete: true });
    await screen.findAllByTestId("users-row-actions");
    fireEvent.click(within(await openRowMenu("lisi")).getByTestId("user-delete"));
    const title = await screen.findByText("删除用户「李四」？",
      { selector: ".ant-modal-confirm-title" }, { timeout: 2000 });
    expect(title).not.toBeNull();
    expect(document.body.textContent).toContain("成员身份、用户组关系与 API Key 一并清理");
    expect(document.body.textContent).toContain("历史审计保留");
    fireEvent.click(await screen.findByRole("button", { name: /删\s*除/ }, { timeout: 2000 }));
    await waitFor(() => expect(delPosts(calls).length).toBe(1));
    expect(delPosts(calls)[0].url).toBe("/api/v1/system/users/u2/delete");
    expect(JSON.parse(delPosts(calls)[0].body!)).toEqual({ user_id: "u2" });
    await waitFor(() => expect(toastText()).toContain("用户已删除"));
    await waitFor(() => expect(calls.filter((c) => c.method === "GET"
      && c.url.startsWith("/api/v1/system/users?")).length).toBe(2));
  });

  it("自己的行不给删除把手（后端必 400 不能删自己）；canDelete=false 整列删除项不渲染", async () => {
    mockBackend([ADMIN, LI]);
    renderTab({ canDelete: true, selfId: "u1" });
    await screen.findAllByTestId("users-row-actions");
    expect(within(await openRowMenu("lisi")).queryByTestId("user-delete")).not.toBeNull();
    // u1 是本人且是唯一带 canDisable 但 self 收掉 toggle → 该行 ⋯ 不渲染
    expect(moreOf("admin")).toBeNull();

    cleanup();
    document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
    mockBackend([ADMIN, LI]);
    renderTab({ canDelete: false });
    await screen.findAllByTestId("users-row-actions");
    expect(within(await openRowMenu("lisi")).queryByTestId("user-delete")).toBeNull();
  });

  it("管理员删除确认带「最后一个可用平台管理员」预告；普通用户行不带", async () => {
    mockBackend([ADMIN, LI]);
    renderTab({ canDelete: true });
    await screen.findAllByTestId("users-row-actions");
    fireEvent.click(within(await openRowMenu("admin")).getByTestId("user-delete"));
    await screen.findByText("删除用户「管理员」？",
      { selector: ".ant-modal-confirm-title" }, { timeout: 2000 });
    expect(document.body.textContent).toContain("若这是最后一个可用的平台管理员，后端会拦下这一步");
    Modal.destroyAll();
    document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
    fireEvent.click(within(await openRowMenu("lisi")).getByTestId("user-delete"));
    await screen.findByText("删除用户「李四」？",
      { selector: ".ant-modal-confirm-title" }, { timeout: 2000 });
    expect(document.body.textContent).not.toContain("最后一个可用的平台管理员");
  });

  it("删除失败（后端 400 最后管理员）：中文 message 上屏、不重拉", async () => {
    const calls = mockBackend([ADMIN, LI], { deleteResp: {
      status: 400, body: { code: "invalid_input", message: "这是最后一个可用的系统管理员，不能删除", details: {} },
    } });
    renderTab({ canDelete: true });
    await screen.findAllByTestId("users-row-actions");
    fireEvent.click(within(await openRowMenu("lisi")).getByTestId("user-delete"));
    fireEvent.click(await screen.findByRole("button", { name: /删\s*除/ }, { timeout: 2000 }));
    await waitFor(() => expect(toastText()).toContain("这是最后一个可用的系统管理员，不能删除"));
    expect(toastText()).not.toContain("invalid_input");
    expect(calls.filter((c) => c.method === "GET" && c.url.startsWith("/api/v1/system/users?")).length).toBe(1);
  });
});

describe("0130 编辑弹窗用户组多选归属", () => {
  it("打开编辑：取当前组归属与候选清单；改勾选保存 → POST /system/users/u2/groups 整体替换", async () => {
    const calls = mockBackend([ADMIN, LI], { userGroupIds: ["g1"] });
    renderTab();
    await screen.findAllByTestId("user-pw");
    fireEvent.click(screen.getAllByTestId("user-pw")[1]);
    await screen.findByTestId("pw-modal");
    await waitFor(() => expect(calls.some(
      (c) => c.method === "GET" && c.url === "/api/v1/system/users/u2/groups")).toBe(true));
    await waitFor(() => expect(calls.some(
      (c) => c.method === "GET" && c.url.startsWith("/api/v1/system/user-groups"))).toBe(true));
    openSelect("pw-groups");
    await clickOption("空间治理组");
    fireEvent.click(await screen.findByTestId("pw-ok"));
    await waitFor(() => expect(groupPosts(calls).length).toBe(1));
    expect(groupPosts(calls)[0].url).toBe("/api/v1/system/users/u2/groups");
    expect(JSON.parse(groupPosts(calls)[0].body!)).toEqual({
      user_id: "u2", group_ids: ["g1", "g2"],
    });
  });

  it("未改勾选保存：不发 groups 写请求（只 PATCH 资料）", async () => {
    const calls = mockBackend([ADMIN, LI], { userGroupIds: ["g1"] });
    renderTab();
    await screen.findAllByTestId("user-pw");
    fireEvent.click(screen.getAllByTestId("user-pw")[1]);
    await screen.findByTestId("pw-modal");
    await waitFor(() => expect(calls.some(
      (c) => c.method === "GET" && c.url === "/api/v1/system/users/u2/groups")).toBe(true));
    fireEvent.change(screen.getByTestId("pw-field-name"), { target: { value: "李四改" } });
    fireEvent.click(await screen.findByTestId("pw-ok"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    expect(groupPosts(calls)).toHaveLength(0);
  });

  it("用户组候选清单取不到：弹窗里给错误条，不拦改资料（PATCH 照发、groups 不写）", async () => {
    const calls: Call[] = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ url, method, body: init?.body ? String(init.body) : undefined });
      if (url.includes("/filter-meta?")) return res(200, FILTER_META);
      if (url.includes("/saved-views?")) return res(200, []);
      if (method === "GET" && url.startsWith("/api/v1/system/users?")) {
        return res(200, { items: [ADMIN, LI], next_cursor: null });
      }
      if (method === "GET" && url === "/api/v1/system/users/u2/groups") {
        return res(200, { user_id: "u2", group_ids: ["g1"], items: [] });
      }
      if (method === "GET" && url.startsWith("/api/v1/system/user-groups")) {
        return res(403, { code: "forbidden", message: "没有权限执行该操作", details: {} });
      }
      if (method === "PATCH" && url === "/api/v1/system/users/u2") return res(200, LI);
      throw new Error("未 mock 的请求: " + method + " " + url);
    }) as unknown as typeof fetch;
    renderTab();
    await screen.findAllByTestId("user-pw");
    fireEvent.click(screen.getAllByTestId("user-pw")[1]);
    await screen.findByTestId("pw-modal");
    expect((await screen.findByTestId("pw-groups-error", {}, { timeout: 2000 })).textContent)
      .toContain("没有权限执行该操作");
    fireEvent.change(screen.getByTestId("pw-field-name"), { target: { value: "只改名" } });
    fireEvent.click(await screen.findByTestId("pw-ok"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    expect(groupPosts(calls)).toHaveLength(0);
  });
});

describe("0130 批量加入用户组", () => {
  async function selectTwoAndOpenMenu(): Promise<void> {
    const boxes = () => Array.from(document.querySelectorAll(
      ".ant-table-tbody input[type=checkbox]")) as HTMLInputElement[];
    await waitFor(() => expect(boxes().length).toBe(2));
    fireEvent.click(boxes()[0]);
    fireEvent.click(boxes()[1]);
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    await waitFor(() => expect(screen.getByTestId("user-batch-bar")).toBeTruthy());
  }

  it("canUpdate=false 时菜单无「加入用户组」；true 时提交逐条回执（含失败原因）", async () => {
    mockBackend([LI, ADMIN]);
    renderTab({ canUpdate: false, canDisable: true });
    await screen.findAllByTestId("user-account");
    await selectTwoAndOpenMenu();
    expect(screen.queryByTestId("user-batch-group")).toBeNull();

    cleanup();
    message.destroy();
    document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
    const calls = mockBackend([LI, ADMIN], { batchResp: { status: 200, body: {
      added: 1, skipped: 0,
      failures: [{ user_id: "u1", group_id: "g2", reason: "该用户不是工作空间成员，不能加入该工作空间用户组" }],
    } } });
    renderTab();
    await screen.findAllByTestId("user-account");
    await selectTwoAndOpenMenu();
    fireEvent.click(screen.getByTestId("user-batch-group"));
    await screen.findByTestId("user-batch-group-modal");
    openSelect("user-batch-group-select");
    await clickOption("空间治理组");
    fireEvent.click(await screen.findByTestId("user-batch-group-ok"));
    await waitFor(() => expect(batchGroupPosts(calls).length).toBe(1));
    expect(JSON.parse(batchGroupPosts(calls)[0].body!)).toEqual({
      user_ids: ["u2", "u1"], group_ids: ["g2"],
    });
    const result = await screen.findByTestId("user-batch-group-result");
    expect(result.textContent).toContain("新增 1 条");
    expect(result.textContent).toContain("失败 1 条");
    expect(result.textContent).toContain("admin → 空间治理组：该用户不是工作空间成员，不能加入该工作空间用户组");
  });
});
