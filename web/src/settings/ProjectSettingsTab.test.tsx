// D318：设置页那个开关把手与壳的菜单缓存之间的接线（ProjectSettingsTab → projectApps）。
//
// 为什么单独钉这个组件：菜单侧的显隐在 layout/shell.test.tsx 钉，缓存规则在
// shared/projectApps.test.tsx 钉，而**「管理员翻把手 → 缓存跟着翻」这一环两头都不管**。
// 少了这一环，翻完开关菜单不动，得人刷新页面才见效——那正是本仓钉了几十轮的
// 「控件与后果脱节」：开关是真的、PATCH 也真发了，界面却拿旧答案继续画。
//
// 两条各钉一头：
// ① 首屏拉到开关清单 → 顺手刷进缓存（壳不必再拉一次，也不会「设置页说关、菜单还留」）；
// ② PATCH 成功 → primeProjectApp(key, checked) 当场生效（不是乐观翻转 UI 而缓存不动）。
// 失败面也钉：PATCH 失败时缓存**不许**跟着翻（后端没落库，缓存说关就是假状态）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ProjectSettingsTab from "./ProjectSettingsTab";
import { resetProjectApps, useProjectApps } from "../shared/projectApps";
import type { AppFlagKey } from "../shared/projectApps";
import { antdThemeFor } from "../ui/antdTheme";
import type { FakeErrorRule } from "../api/projectSettings";

const KEYS = ["functional.re_review", "api.test", "ui.test", "testplan.enable",
  "mock.enable", "share.enable", "minder.enable"];

function resp(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

function appsBody(over: Record<string, boolean> = {}) {
  return { items: KEYS.map((k) => ({
    key: k, group: "接口测试", label: k, description: "说明" + k,
    default: false, enabled: over[k] ?? false,
  })) };
}

const calls: { url: string; method: string; body: unknown }[] = [];

// 误报库的一行——行操作迁移要钉的是「删除收在 ⋯ 里」，所以字段给到表格渲染用的即可。
const RULE: FakeErrorRule = {
  id: "r1", project_id: "p1", name: "超时即误报", pattern: "timeout",
  subject: "any", match_type: "contains", description: null, enabled: true,
  created_by: null, created_at: null, updated_at: null,
};

/**
 * 组件收的是**权限模式表**（perms），不再收一串 can* 布尔——四类资产的写位各不相同，
 * 合成一枚传下去就是假门的成因（详见 ProjectSettingsTab.tsx 里 perms 那段注释）。
 * 这里仍留一个布尔简写：`true` = 「这一页四位全给」（老用例只关心全开/全关），
 * `false` = 只读；要证「有 create/update、没有 delete」这类真实角色形状时
 * 直接传模式数组，别用布尔硬凑——那种组合正是本文件存在的理由。
 */
const WRITE_ALL = ["project:application:update", "project:fake_error:create",
  "project:fake_error:update", "project:fake_error:delete",
  "env:group:create", "env:group:update", "env:group:delete",
  "project:script:create", "project:script:update", "project:script:delete"];
const READ_ONLY = ["*:read"];

function renderTab(perms: string[] | boolean = true): void {
  // 壳的活替它做一遍：bootstrapProjectApps 进项目时 bind(当前项目)。
  // 本页传的 projectId 与壳 bind 的是同一个 useAuth().project.id（settings.tsx 同一处取的），
  // 缓存只存「当前项目」的开关，没绑定就写不进去——那正是「别的项目的答案不许串台」。
  useProjectApps.getState().bind("p1");
  const list = typeof perms === "boolean" ? (perms ? WRITE_ALL : READ_ONLY) : perms;
  render(
    <ConfigProvider theme={antdThemeFor("light")}>
      <ProjectSettingsTab projectId="p1" perms={list} canSaveView={false} canDeleteView={false} />
    </ConfigProvider>,
  );
}

beforeEach(() => {
  cleanup();
  calls.length = 0;
  resetProjectApps();
  localStorage.clear();
});
afterEach(cleanup);

function mock(okPatch = true, rules: FakeErrorRule[] = []): void {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url.includes("/project-applications?")) return resp(200, appsBody());
    if (url.includes("/project-applications/") && method === "PATCH") {
      if (!okPatch) return resp(403, { code: "forbidden", message: "没权限", details: {} });
      const key = decodeURIComponent(url.split("/project-applications/")[1].split("?")[0]);
      return resp(200, { ...appsBody().items.find((x) => x.key === key), enabled: true });
    }
    // 删除走 POST .../delete，必须排在列表之前（两条 URL 都含 /fake-errors，先匹到的算）。
    if (url.includes("/fake-errors/") && method === "POST") return resp(200, { ok: true });
    if (url.includes("/fake-errors")) return resp(200, { items: rules });
    throw new Error("未 mock: " + method + " " + url);
  }) as unknown as typeof fetch;
}

describe("D318 开关把手 → 壳的缓存", () => {
  it("首屏拉到清单就刷进缓存（壳不必重拉，也不会两处各说各话）", async () => {
    mock();
    renderTab();
    await waitFor(() => expect(screen.getByTestId("app-share.enable")).toBeTruthy());
    expect(useProjectApps.getState().projectId).toBe("p1");
    expect(useProjectApps.getState().loaded).toBe(true);
    // 清单里全是 false（appsBody 的默认），缓存必须一字不差地收下
    for (const k of KEYS) expect(useProjectApps.getState().flags[k as AppFlagKey], k).toBe(false);
  });

  it("翻把手 → PATCH 成功后缓存跟着翻（菜单不必刷新页面就变）", async () => {
    mock();
    renderTab();
    const sw = await screen.findByTestId("app-mock.enable");
    fireEvent.click(sw);
    await waitFor(() => expect(
      calls.some((c) => c.method === "PATCH" && c.url.includes("/project-applications/mock.enable")),
    ).toBe(true));
    await waitFor(() => expect(useProjectApps.getState().flags["mock.enable"]).toBe(true));
  });

  it("PATCH 失败：缓存不许跟着翻（后端没落库，缓存说关就是假状态）", async () => {
    mock(false);
    renderTab();
    const sw = await screen.findByTestId("app-mock.enable");
    fireEvent.click(sw);
    await waitFor(() => expect(
      calls.some((c) => c.method === "PATCH")).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(useProjectApps.getState().flags["mock.enable"]).toBe(false);
  });

  it("正对照：没翻的键留在清单给的答案上（不是顺手全刷成开）", async () => {
    mock();
    renderTab();
    await screen.findByTestId("app-mock.enable");
    expect(useProjectApps.getState().flags["api.test"]).toBe(false);
    expect(useProjectApps.getState().flags["share.enable"]).toBe(false);
  });
});

// 误报库那一表的行操作（2026-12-03 §3）：D318 钉的是开关把手，这一组钉的是 ops 列。
describe("误报库行操作", () => {
  /** 删除收进 ⋯ 之后，菜单不展开就不在 DOM 里——点之前必须先展开。 */
  async function openRowMenu(): Promise<void> {
    fireEvent.click(screen.getByTestId("fe-row-actions-more"));
    await waitFor(() => expect(screen.getByTestId("fe-del")).toBeTruthy());
  }

  it("编辑是主操作：一步开弹窗并回显这一行", async () => {
    mock(true, [RULE]);
    renderTab();
    await screen.findByText("超时即误报");
    fireEvent.click(screen.getByTestId("fe-edit"));
    expect(await screen.findByText("编辑误报规则")).toBeTruthy();
    expect((screen.getByTestId("fe-name") as HTMLInputElement).value).toBe("超时即误报");
  });

  it("删除在 ⋯ 里：展开后点它才发 POST /delete；没展开时行内不留危险项", async () => {
    mock(true, [RULE]);
    renderTab();
    await screen.findByText("超时即误报");
    expect(screen.queryByTestId("fe-del")).toBeNull();
    await openRowMenu();
    fireEvent.click(screen.getByTestId("fe-del"));
    await waitFor(() => expect(
      calls.some((c) => c.method === "POST" && c.url.includes("/fake-errors/r1/delete"))).toBe(true));
  });

  it("只读角色：整列不渲染，连 ⋯ 都不给（点开是空菜单＝骗人这里有个动作）", async () => {
    mock(true, [RULE]);
    renderTab(false);
    await screen.findByText("超时即误报");
    expect(screen.queryByTestId("fe-row-actions")).toBeNull();
    expect(screen.queryByTestId("fe-row-actions-more")).toBeNull();
    expect(screen.queryByText("编辑")).toBeNull();
  });

  // 这一条是本次改动真正的判据：内置 MEMBER 的模式是 ["*", "-*:delete", …]，
  // 也就是**有 create/update、没有 delete**。改动之前这里传的是合成布尔
  // （project:application:update ∧ project:fake_error:create），对 MEMBER 恰好为真，
  // 于是「删除」钮画出来、点下去必 403 —— 用户看到的是「明明有按钮却不让我删」。
  it("MEMBER 形状（有新建/编辑、无删除）→ 有编辑钮、菜单里没有删除", async () => {
    mock(true, [RULE]);
    renderTab(["project:application:update", "project:fake_error:create",
      "project:fake_error:update"]);
    await screen.findByText("超时即误报");
    expect(screen.getByTestId("fe-new")).toBeTruthy();
    expect(screen.getByTestId("fe-edit")).toBeTruthy();
    // 菜单里唯一一项就是删除，无位 → items 为空 → RowActions 不画 ⋯。
    expect(screen.queryByTestId("fe-row-actions-more")).toBeNull();
    expect(screen.queryByTestId("fe-del")).toBeNull();
  });
});
