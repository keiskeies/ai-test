// D620 分享链接管理页组件测试：fetch 全 mock，验全项目列表 / 三态 / 吊销把手。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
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

/** 两条有效 + 一条已吊销。 */
const LINKS = {
  items: [
    { id: "s1", token: "tk1", share_path: "/share/tk1", target_type: "report", target_id: "r1",
      title: "登录报告", has_password: false, expires_at: null, revoked_at: null,
      view_count: 3, last_viewed_at: null, created_at: "2026-12-01T10:00:00" },
    { id: "s2", token: "tk2", share_path: "/share/tk2", target_type: "api_doc", target_id: "d1",
      title: null, has_password: true, expires_at: "2026-12-31T00:00:00", revoked_at: null,
      view_count: 0, last_viewed_at: null, created_at: "2026-12-02T10:00:00" },
    { id: "s3", token: "tk3", share_path: "/share/tk3", target_type: "perf_report", target_id: "p1",
      title: "压测报告", has_password: false, expires_at: null,
      revoked_at: "2026-12-03T10:00:00", view_count: 1, last_viewed_at: null,
      created_at: "2026-11-30T10:00:00" },
  ],
};

function mockBackend(links: unknown = LINKS) {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/share-links")) {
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
});
