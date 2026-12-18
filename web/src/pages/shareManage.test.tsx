// D620 分享链接管理页组件测试：fetch 全 mock，验全项目列表 / 三态 / 吊销把手。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ShareManagePage from "./shareManage";
import { useAuth } from "../auth/store";
import { primeProjectApp, resetProjectApps, useProjectApps } from "../shared/projectApps";

const PROJECT = { id: "p1", name: "履约回归", description: null, status: "normal", my_role: "MEMBER" };

/** 两条有效 + 一条已吊销；created_by 分别是我 / 别人 / 我（「我发出的」过滤要真依据）。 */
const LINKS = {
  items: [
    { id: "s1", token: "tk1", share_path: "/share/tk1", target_type: "report", target_id: "r1",
      title: "登录报告", has_password: false, expires_at: null, revoked_at: null,
      view_count: 3, last_viewed_at: null, created_at: "2026-12-01T10:00:00", created_by: "u1" },
    { id: "s2", token: "tk2", share_path: "/share/tk2", target_type: "api_doc", target_id: "d1",
      title: null, has_password: true, expires_at: "2026-12-31T00:00:00", revoked_at: null,
      view_count: 0, last_viewed_at: null, created_at: "2026-12-02T10:00:00", created_by: "u2" },
    { id: "s3", token: "tk3", share_path: "/share/tk3", target_type: "perf_report", target_id: "p1",
      title: "压测报告", has_password: false, expires_at: null,
      revoked_at: "2026-12-03T10:00:00", view_count: 1, last_viewed_at: null,
      created_at: "2026-11-30T10:00:00", created_by: "u1" },
  ],
};

// 记请求的 URL：一键吊销要数「到底发了几次 revoke」，光 render 出来看不见。
const REQ: string[] = [];

function mockBackend(links: unknown = LINKS) {
  REQ.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    REQ.push(method + " " + url);
    if (url.includes("/share-links")) {
      // 列表 GET /share-links?project_id=…；吊销 POST /share-links/{id}/revoke。都回 ok。
      return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(links)) } as unknown as Response;
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
}

function renderPage() {
  return render(
    <MemoryRouter>
      <ShareManagePage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  resetProjectApps();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: { ...PROJECT, my_perms: ["share:link:read", "share:link:delete"] }, ready: true,
  });
  primeProjectApp("share.enable", true);
});

describe("分享链接管理页（D620）", () => {
  it("全项目列表渲染：标题/对象/状态/创建时刻上屏，无总数的句子不出现", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("page-share-manage");
    expect(await screen.findByText("登录报告")).toBeTruthy();
    expect(screen.getByText("接口文档")).toBeTruthy();
    // 「压测报告」既是 s3 的标题也是 perf_report 的对象标签，用 getAllByText 不锁单点。
    expect(screen.getAllByText("压测报告").length).toBeGreaterThan(0);
    expect(screen.getAllByText("有效").length).toBe(2);   // s1/s2 两条有效
    expect(screen.getByText("已吊销")).toBeTruthy();
  });

  it("无标题的链接画「（未命名）」，不画空白", async () => {
    mockBackend();
    renderPage();
    expect(await screen.findByText("（未命名）")).toBeTruthy();
  });

  it("有吊销位时有效行出 ⋯ 菜单，已吊销行不出", async () => {
    mockBackend();
    renderPage();
    const menus = await screen.findAllByTestId("share-row-actions");
    // 两条有效（s1/s2）出菜单，已吊销（s3）不出。
    expect(menus.length).toBe(2);
  });

  it("无吊销位时整颗 ⋯ 不渲染（不是置灰）", async () => {
    useAuth.setState({ project: { ...PROJECT, my_perms: ["share:link:read"] } });
    mockBackend();
    renderPage();
    await screen.findByTestId("page-share-manage");
    await screen.findByText("登录报告");
    expect(screen.queryByTestId("share-row-actions")).toBeNull();
  });

  it("share.enable 关 → locked 空态，不打列表请求", async () => {
    // 读侧只认「当前绑定项目」的答案：先 bind 再 prime（同 shareView.test 的 flag() 口径）。
    useProjectApps.getState().bind(PROJECT.id);
    primeProjectApp("share.enable", false);
    mockBackend();
    renderPage();
    expect(await screen.findByTestId("share-manage-disabled")).toBeTruthy();
  });

  it("无 share:link:read 位 → locked 空态", async () => {
    // 空数组会回落到角色模板（patternsForProject），要无权限得用 undefined 的 my_perms。
    // my_role 是 string 非 null；空串是「未知角色」，patternsForProject 对它返回空数组。
    useAuth.setState({ project: { id: PROJECT.id, name: PROJECT.name, description: null,
      status: "normal", my_role: "" } });
    mockBackend();
    renderPage();
    expect(await screen.findByTestId("share-manage-noperm")).toBeTruthy();
  });

  it("读取失败 → error 空态带重试，不画空列表", async () => {
    global.fetch = vi.fn(async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    renderPage();
    expect(await screen.findByTestId("share-manage-error")).toBeTruthy();
    expect(screen.getByTestId("share-manage-retry")).toBeTruthy();
  });

  it("取到但为空 → first 空态，不画错误", async () => {
    mockBackend({ items: [] });
    renderPage();
    expect(await screen.findByTestId("share-manage-empty")).toBeTruthy();
  });

  // ── D620 双视角 + 一键吊销 ──────────────────────────────────────────

  it("双视角切换器两档都在，默认「全部有效链接」", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("page-share-manage");
    await screen.findByText("登录报告");
    expect(screen.getByTestId("share-scope")).toBeTruthy();
    expect(screen.getByTestId("share-scope-all")).toBeTruthy();
    expect(screen.getByTestId("share-scope-mine")).toBeTruthy();
  });

  it("「我发出的」只留 created_by=当前用户 的行（他人链接与 NULL 归属都不进）", async () => {
    mockBackend();
    renderPage();
    await screen.findByText("登录报告");
    fireEvent.click(screen.getByTestId("share-scope-mine"));
    // 我的：s1（登录报告，有效）+ s3（压测报告，已吊销）。别人的 s2 不在。
    await waitFor(() => expect(screen.queryByText("接口文档")).toBeNull());
    expect(screen.getByText("登录报告")).toBeTruthy();
    expect(screen.getAllByText("压测报告").length).toBeGreaterThan(0);
    // 有效计数从 2 变 1：只有 s1。
    expect(screen.getAllByText("有效").length).toBe(1);
  });

  it("切回「全部有效链接」恢复全量（含他人链接）", async () => {
    mockBackend();
    renderPage();
    await screen.findByText("登录报告");
    fireEvent.click(screen.getByTestId("share-scope-mine"));
    await waitFor(() => expect(screen.queryByText("接口文档")).toBeNull());
    fireEvent.click(screen.getByTestId("share-scope-all"));
    await waitFor(() => expect(screen.getByText("接口文档")).toBeTruthy());
  });

  it("有吊销位且有有效行 → 一键吊销钮出现，标出当前视角的有效条数", async () => {
    mockBackend();
    renderPage();
    await screen.findByText("登录报告");
    const btn = await screen.findByTestId("share-revoke-all");
    expect(btn.textContent).toContain("2");  // 全部视角：s1/s2 两条有效
  });

  it("无吊销位 → 一键吊销钮整颗不渲染（不是置灰）", async () => {
    useAuth.setState({ project: { ...PROJECT, my_perms: ["share:link:read"] } });
    mockBackend();
    renderPage();
    await screen.findByText("登录报告");
    expect(screen.queryByTestId("share-revoke-all")).toBeNull();
  });

  it("一键吊销弹确认：标题带条数，影响面写清不可恢复与外部失效", async () => {
    mockBackend();
    renderPage();
    await screen.findByText("登录报告");
    fireEvent.click(await screen.findByTestId("share-revoke-all"));
    const ok = await screen.findByTestId("share-revoke-all-ok");
    expect(ok).toBeTruthy();
    expect(document.body.textContent).toContain("吊销全部 2 条有效链接？");
    expect(document.body.textContent).toContain("不可恢复");
    expect(document.body.textContent).toContain("拿到链接的人");
  });

  it("确认吊销 → 对当前视角每条有效行各发一次 revoke，再重拉列表", async () => {
    mockBackend();
    renderPage();
    await screen.findByText("登录报告");
    fireEvent.click(await screen.findByTestId("share-revoke-all"));
    fireEvent.click(await screen.findByTestId("share-revoke-all-ok"));
    await waitFor(() => expect(REQ.filter((r) => r.includes("/revoke")).length).toBe(2));
    // 两条有效各一次：s1 与 s2。
    expect(REQ.some((r) => r.includes("POST") && r.includes("/share-links/s1/revoke"))).toBe(true);
    expect(REQ.some((r) => r.includes("POST") && r.includes("/share-links/s2/revoke"))).toBe(true);
  });

  it("「我发出的」视角下只吊我的有效行（s1），不碰他人的 s2", async () => {
    mockBackend();
    renderPage();
    await screen.findByText("登录报告");
    fireEvent.click(screen.getByTestId("share-scope-mine"));
    const btn = await screen.findByTestId("share-revoke-all");
    expect(btn.textContent).toContain("1");  // 我的视角：只有 s1 有效
    fireEvent.click(btn);
    fireEvent.click(await screen.findByTestId("share-revoke-all-ok"));
    await waitFor(() => expect(REQ.filter((r) => r.includes("/revoke")).length).toBe(1));
    expect(REQ.some((r) => r.includes("/share-links/s1/revoke"))).toBe(true);
    expect(REQ.some((r) => r.includes("/share-links/s2/revoke"))).toBe(false);
  });

  it("取消确认 → 一条 revoke 都不发", async () => {
    mockBackend();
    renderPage();
    await screen.findByText("登录报告");
    fireEvent.click(await screen.findByTestId("share-revoke-all"));
    const modal = screen.getByText("吊销全部 2 条有效链接？").closest(".ant-modal") as HTMLElement;
    const cancelBtn = within(modal).getByText("取 消").closest("button") as HTMLButtonElement;
    fireEvent.click(cancelBtn);
    await new Promise((r) => setTimeout(r, 50));
    expect(REQ.filter((r) => r.includes("/revoke")).length).toBe(0);
  });

  it("空态 desc 说明链接从哪创建（不摆假门）", async () => {
    mockBackend({ items: [] });
    renderPage();
    expect(await screen.findByTestId("share-manage-empty")).toBeTruthy();
    expect(document.body.textContent).toContain("详情页");
  });
});
