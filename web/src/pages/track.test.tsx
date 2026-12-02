// 测试管理首页统计（D388 / MS TrackController 只读投影面）：消费链 DOM 腿。
// 钉的是「后端三条只读 slice 被前端派发」那一段——断言 URL 带 project_id 与三个端点、
// 缺权限位时画说明条（不拿 0 冒充实测值）、空态文案。不钉 antd 像素。
// 形状照 analysis.test.tsx（fetch 桩 + useAuth.setState + testid 断言）。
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
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import TrackPage from "./track";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const calls: { url: string; method: string }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function okBug() {
  return { state: { ok: true }, total: 12, unclosed: 5,
    by_status: { open: 3, "in-progress": 2 },
    statuses: ["open", "in-progress"], this_week: 2, note: "项目全域" };
}
function okRel() {
  return { state: { ok: true },
    buckets: [{ type: "api_case", label: "接口用例", count: 40 },
              { type: "scenario", label: "场景用例", count: 8 },
              { type: "perf_case", label: "性能用例", count: 3 },
              { type: "ui_case", label: "UI 场景", count: 1 }],
    undisplayed: [], note: "内部 6 类 · 显 4 类" };
}
function okFail() {
  return { state: { ok: true }, total: 1,
    items: [{ id: "lc1", subject_type: "api_case", subject_name: "下单失败", plan_name: "回归一期" }],
    note: "失败判定走 FAILING_STATUSES 尺" };
}

function stubFetch(extra: Record<string, unknown> = {}) {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });
    if (url.includes("/track/bug")) return resp(200, extra.bug ?? okBug());
    if (url.includes("/track/relevance")) return resp(200, extra.rel ?? okRel());
    if (url.includes("/track/failed-cases")) return resp(200, extra.fail ?? okFail());
    return resp(200, {});
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderPage(): void {
  render(<MemoryRouter><TrackPage /></MemoryRouter>);
}

describe("测试管理首页统计消费链", () => {
  it("三条 slice 都按当前项目取数（URL 带 project_id=p1 + 三端点）", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-bug-total")).toBeTruthy());
    await waitFor(() => {
      const urls = calls.map((c) => c.url);
      expect(urls.some((u) => u.includes("/track/bug") && u.includes("project_id=p1"))).toBe(true);
      expect(urls.some((u) => u.includes("/track/relevance") && u.includes("project_id=p1"))).toBe(true);
      expect(urls.some((u) => u.includes("/track/failed-cases") && u.includes("project_id=p1"))).toBe(true);
    });
  });

  it("三条 slice 正常渲染：缺陷概览 / 四类关联 / 失败态清单", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-bug-total")).toBeTruthy());
    expect(screen.getByTestId("tk-bug-total").textContent).toContain("12");
    await waitFor(() => expect(screen.getByTestId("tk-relevance-api_case")).toBeTruthy());
    expect(screen.getByTestId("tk-relevance-api_case").textContent).toContain("40");
    await waitFor(() => expect(screen.getByTestId("tk-failed-table")).toBeTruthy());
    expect(screen.getByTestId("tk-failed-type-api_case").textContent).toContain("api_case");
  });

  it("缺内容权限位：后端 state.ok=false 回点名文案，不画 0", async () => {
    stubFetch({
      bug: { state: { ok: false, reason: "no_perm", detail: "缺 defect:defect:read" } },
      rel: okRel(), fail: okFail(),
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-bug-degrade")).toBeTruthy());
    expect(screen.getByTestId("tk-bug-degrade").textContent).toContain("defect:defect:read");
    // 另一段正常仍画
    await waitFor(() => expect(screen.getByTestId("tk-relevance-api_case")).toBeTruthy());
  });

  it("没有 track:read 进门位：不请求三条，画一句无权限说明", async () => {
    useAuth.setState({
      user: { id: "u2", account: "b", name: "李四", email: null, is_system_admin: false, status: "active" },
      project: { ...PROJECT, my_role: "PROJECT_MEMBER", my_perms: ["defect:defect:read"] }, ready: true,
    });
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("track-no-gate")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("track-no-gate-body")).toBeTruthy());
    expect(calls.filter((c) => c.url.includes("/track/")).length).toBe(0);
  });

  it("四类关联：内部 6 类里显 4 类，undisplayed 如实回显不假装", async () => {
    stubFetch({
      rel: { state: { ok: true },
        buckets: [{ type: "api_case", label: "接口用例", count: 5 },
                  { type: "scenario", label: "场景用例", count: 2 },
                  { type: "perf_case", label: "性能用例", count: 1 },
                  { type: "ui_case", label: "UI 场景", count: 0 }],
        undisplayed: ["functional_case", "adb_case"], note: "x" },
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-relevance-api_case")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("tk-relevance-undisp")).toBeTruthy());
    expect(screen.getByTestId("tk-relevance-undisp").textContent)
      .toContain("functional_case / adb_case");
  });

  it("空态：无关联用例 / 无失败用例都画诚实空态（不画 0）", async () => {
    stubFetch({
      rel: { state: { ok: true }, buckets: [], undisplayed: [], note: "x" },
      fail: { state: { ok: true }, total: 0, items: [], note: "x" },
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-relevance-empty")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("tk-failed-empty")).toBeTruthy());
  });
});
