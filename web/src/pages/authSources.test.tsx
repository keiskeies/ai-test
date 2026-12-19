// 认证源页（W2 / G24）四钉：
// ① 进页 GET /system/auth-providers 并画列表（含类型/名称/启用/登录入口/排序）；
// ② 一期诚实口径：页面明说 SSO 入口「点了不会真连」（不许撒谎 UI）；
// ③ 新建：POST /system/auth-providers 带 provider_type/name/enabled/login_entry_enabled/config；
//    敏感键（manager_password）进 config，但**回显不原样**（后端打码，前端不复核明文）；
// ④ 三态：读取失败→重试；空→EmptyState 引导新建；无 system:auth:read→PermEmpty 且零请求。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ConfigProvider, Modal } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

import AuthSourcesPage from "./authSources";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "MEMBER", my_perms: ["*"] };

type Call = { url: string; method: string; body?: Record<string, unknown> };
let calls: Call[] = [];

type Row = {
  id: string; provider_type: string; name: string; enabled: boolean;
  login_entry_enabled: boolean; config: Record<string, unknown>; sort_order: number;
};

function mockBackend(initial: Row[] = []) {
  calls = [];
  let stored: Row[] = initial.map((r) => ({ ...r }));
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ url, method, body });
    const resp = (json: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    if (url.endsWith("/system/auth-providers") && method === "GET") {
      return resp({ items: stored, registered_types: ["ldap", "cas", "oidc", "oauth2"] });
    }
    if (url.endsWith("/system/auth-providers") && method === "POST") {
      const b = body as { provider_type: string; name: string; enabled: boolean;
        login_entry_enabled: boolean; config: Record<string, string>; sort_order: number };
      // 后端打码：敏感键回显成 ********（前端不该拿到明文）。
      const masked: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(b.config)) {
        masked[k] = /password|secret|token/i.test(k) ? "********" : v;
      }
      const row: Row = {
        id: "row-" + (stored.length + 1), provider_type: b.provider_type, name: b.name,
        enabled: b.enabled, login_entry_enabled: b.login_entry_enabled,
        config: masked, sort_order: b.sort_order,
      };
      stored.push(row);
      return resp(row, 201);
    }
    const m = /^\/api\/v1\/system\/auth-providers\/(.+)$/.exec(url);
    if (m && method === "PATCH") {
      const pt = decodeURIComponent(m[1]);
      stored = stored.map((r) => (r.provider_type === pt ? { ...r, ...(body as object) } : r));
      return resp(stored.find((r) => r.provider_type === pt));
    }
    if (m && method === "DELETE") {
      const pt = decodeURIComponent(m[1]);
      stored = stored.filter((r) => r.provider_type !== pt);
      return resp({ deleted: true });
    }
    // 0130：测试连接 / 测试登录（不落库；只回结果）
    const tc = /^\/api\/v1\/system\/auth-providers\/([^/]+)\/test-connect$/.exec(url);
    if (tc && method === "POST") {
      return resp({ ok: true, provider_type: decodeURIComponent(tc[1]),
        target: "ldap.example.com:389",
        message: "TCP 连接成功（仅验证主机端口可达，未执行 LDAP 绑定校验）" });
    }
    const tl = /^\/api\/v1\/system\/auth-providers\/([^/]+)\/test-login$/.exec(url);
    if (tl && method === "POST") {
      return resp({ ok: false, provider_type: decodeURIComponent(tl[1]), user: null,
        message: "认证未通过（当前认证源适配器为占位实现或凭据不正确，未接真实认证服务器）" });
    }
    return resp({ code: "not_found", message: "x" }, 404);
  }) as unknown as typeof fetch;
}

const LDAP_ROW: Row = {
  id: "r1", provider_type: "ldap", name: "企业 LDAP", enabled: true,
  login_entry_enabled: true, config: { url: "ldap://x", manager_password: "********" }, sort_order: 0,
};

function renderPage(): void {
  render(<ConfigProvider><MemoryRouter><AuthSourcesPage /></MemoryRouter></ConfigProvider>);
}

beforeEach(() => {
  cleanup();
  // Modal.confirm 静态弹窗挂 body 独立 root，cleanup 管不到；RowActions 的 ⋯ 菜单同理
  // （antd 默认不销毁展开过的浮层）——不清会串进下一用例（同 adbCases.test.tsx:121-126）。
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root, .ant-dropdown").forEach((n) => n.remove());
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "admin", name: "管理员", email: null, is_system_admin: true, status: "active" },
    project: PROJECT, ready: true,
  });
});

describe("认证源页", () => {
  it("进页 GET /system/auth-providers 并画列表（类型/名称/启用/登录入口）", async () => {
    mockBackend([LDAP_ROW]);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("authsources-type-ldap")).not.toBeNull());
    expect(screen.getByText("企业 LDAP")).not.toBeNull();
    // 「启用」既是列头（TH）也是行标签（SPAN）→ 两处；「显示」只是 login_entry_enabled 的行标签
    // （该列列头是「登录入口」）→ 一处。按真实渲染钉，不按臆想的对称钉。
    expect(screen.getAllByText("启用").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("显示")).toHaveLength(1);
    expect(calls.some((c) => c.url.endsWith("/system/auth-providers") && c.method === "GET")).toBe(true);
  });

  it("一期诚实口径：明说 SSO 入口点了不会真连（不许撒谎 UI）", async () => {
    mockBackend([]);
    renderPage();
    await screen.findByTestId("authsources-workbench");
    const body = document.body.textContent ?? "";
    expect(body).toContain("不会真连");
    expect(body).toContain("stub");
  });

  it("空态引导新建（EmptyState 不用 antd 默认 Empty）", async () => {
    mockBackend([]);
    renderPage();
    await screen.findByTestId("authsources-empty-create");
    expect(document.querySelector(".ant-empty")).toBeNull();
  });

  it("新建：POST 带 provider_type/name/enabled/login_entry_enabled/config/sort_order", async () => {
    mockBackend([]);
    renderPage();
    await screen.findByTestId("authsources-create");
    fireEvent.click(screen.getByTestId("authsources-create"));
    await screen.findByTestId("authsources-name");
    fireEvent.change(screen.getByTestId("authsources-name"), { target: { value: "公司 CAS" } });
    // 默认 provider_type 是 ldap（registered_types[0]），所以字段是 url（LDAP 地址）。
    fireEvent.change(screen.getByTestId("authsources-field-url"), { target: { value: "ldap://y" } });
    fireEvent.click(screen.getByTestId("authsources-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    const post = calls.find((c) => c.method === "POST");
    expect(post?.body).toMatchObject({
      provider_type: "ldap", name: "公司 CAS", enabled: false, login_entry_enabled: false, sort_order: 0,
    });
    expect((post?.body as { config: Record<string, string> }).config).toHaveProperty("url");
  });

  it("行操作走 RowActions：编辑是主操作，删除进 ⋯ 菜单且先弹 Modal.confirm 确认", async () => {
    mockBackend([LDAP_ROW]);
    renderPage();
    await screen.findByTestId("authsources-edit-ldap");
    // 编辑 = primary（文字链接，直接可点）；删除不在 DOM 平铺，只在 ⋯ 菜单里。
    expect(screen.getByTestId("authsources-row-actions-ldap-more")).not.toBeNull();
    expect(document.querySelectorAll(".ant-dropdown .ant-btn")).toHaveLength(0);
    // 点开 ⋯ → 删除项（danger + separatorBefore 置底）可查。
    fireEvent.click(screen.getByTestId("authsources-row-actions-ldap-more"));
    await screen.findByTestId("authsources-delete-ldap");
    fireEvent.click(screen.getByTestId("authsources-delete-ldap"));
    // 删除前确认：Modal.confirm 弹出，确认钮带 authsources-del-ok。
    await screen.findByTestId("authsources-del-ok");
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    fireEvent.click(screen.getByTestId("authsources-del-ok"));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE")).toBe(true));
    const d = calls.find((c) => c.method === "DELETE");
    expect(d?.url).toContain("/system/auth-providers/ldap");
  });

  it("读取失败说出口并给重试，不画成空列表", async () => {
    global.fetch = vi.fn(async () =>
      ({ ok: false, status: 500, json: async () => ({ code: "internal", message: "挂了" }) }) as unknown as Response
    ) as unknown as typeof fetch;
    renderPage();
    await waitFor(() => expect(screen.getByText(/认证源列表没取到/)).not.toBeNull());
    expect(screen.getByRole("button", { name: /重\s*试/ })).not.toBeNull();
  });

  it("无 system:auth:read 权限 → 诚实空态（PermEmpty），不发请求", async () => {
    useAuth.setState({
      user: { id: "u2", account: "m", name: "成员", email: null, is_system_admin: false, status: "active" },
      project: { ...PROJECT, my_perms: ["*:read", "-system:*"] }, ready: true,
    });
    calls = [];
    mockBackend([LDAP_ROW]);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perm-empty")).not.toBeNull());
    expect(screen.queryByTestId("authsources-workbench")).toBeNull();
    expect(calls.some((c) => c.url.includes("auth-providers"))).toBe(false);
  });
});

describe("认证源页：0130 测试连接 / 测试登录 / 字段映射", () => {
  it("字段映射字段在场；测试连接携带未保存 config（含映射）发 test-connect，不落库，结果上屏", async () => {
    mockBackend([]);
    renderPage();
    await screen.findByTestId("authsources-create");
    fireEvent.click(screen.getByTestId("authsources-create"));
    await screen.findByTestId("authsources-name");
    // LDAP 字段映射（user_mapping）随 LDAP 表单出现
    const mapping = screen.getByTestId("authsources-field-user_mapping");
    expect(mapping).not.toBeNull();
    fireEvent.change(screen.getByTestId("authsources-field-url"), { target: { value: "ldap://ldap.example.com" } });
    fireEvent.change(mapping, { target: { value: "{\"username\":\"uid\"}" } });
    fireEvent.click(screen.getByTestId("authsources-test-connect"));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/test-connect"))).toBe(true));
    const c = calls.find((x) => x.url.endsWith("/test-connect"))!;
    expect(c.url).toContain("/system/auth-providers/ldap/test-connect");
    expect(c.body).toMatchObject({ provider_type: "ldap" });
    expect((c.body?.config as Record<string, string>).url).toBe("ldap://ldap.example.com");
    expect((c.body?.config as Record<string, string>).user_mapping).toBe("{\"username\":\"uid\"}");
    // 测试连接不保存：没有 POST /system/auth-providers（仅创建源的那个端点）
    expect(calls.some((x) => x.method === "POST" && /\/system\/auth-providers$/.test(x.url))).toBe(false);
    const box = await screen.findByTestId("authsources-test-result");
    expect(box.textContent).toContain("TCP 连接成功");
    expect(box.textContent).toContain("ldap.example.com:389");
  });

  it("测试登录：缺账号密码前端先拦（不发请求）；填写后 POST test-login 带 account/password/config，占位适配器未通过如实上屏", async () => {
    mockBackend([LDAP_ROW]);
    renderPage();
    fireEvent.click(await screen.findByTestId("authsources-edit-ldap"));
    await screen.findByTestId("authsources-name");
    fireEvent.click(screen.getByTestId("authsources-test-login"));
    // 账号/密码为空：只警告，不发请求
    expect(calls.some((x) => x.url.endsWith("/test-login"))).toBe(false);

    fireEvent.change(screen.getByTestId("authsources-test-account"), { target: { value: "alice" } });
    fireEvent.change(screen.getByTestId("authsources-test-password"), { target: { value: "pw-123456" } });
    fireEvent.click(screen.getByTestId("authsources-test-login"));
    await waitFor(() => expect(calls.some((x) => x.url.endsWith("/test-login"))).toBe(true));
    const c = calls.find((x) => x.url.endsWith("/test-login"))!;
    expect(c.url).toContain("/system/auth-providers/ldap/test-login");
    expect(c.body).toMatchObject({ provider_type: "ldap", account: "alice", password: "pw-123456" });
    // 配置随请求携带：已存行的打码密码原样送回（等于未改），url 为已存值
    expect((c.body?.config as Record<string, string>).url).toBe("ldap://x");
    expect((c.body?.config as Record<string, string>).manager_password).toBe("********");
    const box = await screen.findByTestId("authsources-test-result");
    expect(box.textContent).toContain("认证未通过");
  });
});
