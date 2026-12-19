// 0135 首页剩余对齐：卡片下钻、评审列表（我评审的/我创建的）、定时任务明细与关闭、用例维护趋势。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useParams } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;
class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

import TrackPage from "./track";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const calls: { url: string; method: string; body: unknown }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

const DAYS = ["2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16",
  "2026-12-17", "2026-12-18", "2026-12-19"];

function review(over: Record<string, unknown> = {}) {
  return { id: "rv1", num: 1, name: "登录模块评审", status: "in_review", stage: "underway",
    creator_name: "张三", reviewer_names: ["李四"], case_count: 3, pass_count: 1,
    fail_count: 1, pending_count: 1, other_count: 0,
    created_at: "2026-12-10T10:00:00", end_at: null, ...over };
}

let schedulesDisabled = false;

function stubFetch(): void {
  calls.length = 0;
  schedulesDisabled = false;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.includes("/track/bug")) {
      return resp(200, { state: { ok: true }, total: 12, unclosed: 5, residual_rate: 5 / 12,
        by_status: { open: 3, closed: 9 }, statuses: ["open", "closed"], this_week: 2, note: "x" });
    }
    if (url.includes("/track/relevance")) {
      return resp(200, { state: { ok: true }, note: "x", undisplayed: [], buckets: [
        { type: "api_case", label: "接口用例", count: 0 },
        { type: "scenario", label: "场景用例", count: 0 },
        { type: "perf_case", label: "性能用例", count: 0 },
        { type: "ui_case", label: "UI 场景", count: 0 },
      ] });
    }
    if (url.includes("/track/failed-cases")) return resp(200, { state: { ok: true }, total: 0, items: [], note: "x" });
    if (url.includes("/track/priority")) {
      return resp(200, { state: { ok: true }, buckets: [{ level: "P0", count: 0 }, { level: "P1", count: 0 },
        { level: "P2", count: 0 }, { level: "P3", count: 0 }], out_of_vocab: [], total: 0, note: "x" });
    }
    if (url.includes("/track/coverage")) return resp(200, { state: { ok: true }, case_total: 0, covered: 0, rate: null, note: "x" });
    if (url.includes("/track/owner")) return resp(200, { state: { ok: true }, items: [], total: 0, other_count: 0, note: "x" });
    if (url.includes("/track/review-rate")) return resp(200, { state: { ok: true }, total: 0, reviewed: 0, pending: 0, rate: null, note: "x" });
    if (url.includes("/track/my-review")) return resp(200, { state: { ok: true }, review_count: 1, case_count: 2, note: "x" });
    if (url.includes("/track/pass-rate")) {
      return resp(200, { state: { ok: true }, plan_total: 1, plan_with_report: 1, total: 10,
        passed: 7, failed: 1, rate: 0.7, note: "x" });
    }
    if (url.includes("/track/failed-top")) return resp(200, { state: { ok: true }, items: [], exec_total: 0, subject_total: 0, note: "x" });
    if (url.includes("/track/schedules")) {
      return resp(200, { state: { ok: true }, enabled_total: schedulesDisabled ? 0 : 1,
        items: schedulesDisabled ? [] : [{ id: "t1", name: "夜跑", subject_type: "plan",
          subject_id: "plan-abcdef123456", cron: "0 2 * * *", last_fired_at: null, last_ok: null,
          consecutive_failures: 0 }], note: "x" });
    }
    if (url.includes("/track/case-maintenance")) {
      return resp(200, { state: { ok: true }, days: 7, total_created: 3, total_updated: 5,
        items: DAYS.map((d, i) => ({ date: d, created: i === 6 ? 3 : 0, updated: i === 6 ? 5 : 0 })),
        note: "未回收功能用例按上海日历日分桶" });
    }
    if (url.includes("/track/review-list")) {
      const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      const scope = q.get("scope");
      return resp(200, { state: { ok: true }, scope, total: 1,
        items: [scope === "creator"
          ? review({ id: "rv2", name: "我创建的评审", status: "completed", stage: "completed",
              pass_count: 3, fail_count: 0, pending_count: 0 })
          : review()], note: "x" });
    }
    if (url.includes("/schedule-tasks/t1") && method === "PATCH") {
      schedulesDisabled = true;
      return resp(200, { id: "t1" });
    }
    return resp(200, {});
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  stubFetch();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderPage() {
  render(
    <MemoryRouter initialEntries={["/track"]}>
      <Routes>
        <Route path="/track" element={<TrackPage />} />
        <Route path="/defects" element={<Probe name="defects" />} />
        <Route path="/reviews" element={<Probe name="reviews" />} />
        <Route path="/reviews/:id" element={<ReviewProbe />} />
        <Route path="/plan-reports" element={<Probe name="plan-reports" />} />
        <Route path="/schedules" element={<Probe name="schedules" />} />
      </Routes>
    </MemoryRouter>,
  );
}
function Probe({ name }: { name: string }) {
  const loc = useLocation();
  return <div data-testid={"probe-" + name}>{loc.pathname + loc.search}</div>;
}
function ReviewProbe() {
  const { id } = useParams();
  return <div data-testid="probe-review-id">{id}</div>;
}

async function settled(): Promise<void> {
  await waitFor(() => expect(screen.getByTestId("tk-maint-table")).toBeTruthy());
  await waitFor(() => expect(screen.getByTestId("tk-reviewlist-table")).toBeTruthy());
}

describe("首页剩余对齐（0135）", () => {
  it("用例维护趋势：近 7 天分桶、今天桶计数与合计上屏", async () => {
    renderPage();
    await settled();
    expect(screen.getByTestId("tk-maint-total-created").textContent).toContain("3");
    expect(screen.getByTestId("tk-maint-total-updated").textContent).toContain("5");
    expect(screen.getByTestId("tk-maint-created-2026-12-19").textContent).toBe("3");
    expect(screen.getByTestId("tk-maint-updated-2026-12-19").textContent).toBe("5");
    expect(screen.getByTestId("tk-maint-created-2026-12-13").textContent).toBe("0");
  });

  it("评审列表：我评审的渲染结论分布；切「我创建的」发 scope=creator 且回第 1 页", async () => {
    renderPage();
    await settled();
    expect(screen.getByTestId("tk-reviewlist-name-rv1").textContent).toBe("登录模块评审");
    expect(screen.getByTestId("tk-reviewlist-status-rv1").textContent).toBe("评审中");
    expect(screen.getByTestId("tk-reviewlist-dist-rv1").textContent).toContain("通过 1");
    expect(screen.getByTestId("tk-reviewlist-dist-rv1").textContent).toContain("不通过 1");
    expect(screen.getByTestId("tk-reviewlist-dist-rv1").textContent).toContain("待评审 1");
    const before = calls.filter((c) => c.url.includes("/track/review-list")).length;
    fireEvent.click(screen.getByTestId("tk-reviewlist-scope-creator"));
    await waitFor(() => expect(screen.getByTestId("tk-reviewlist-name-rv2")).toBeTruthy());
    const after = calls.filter((c) => c.url.includes("/track/review-list"));
    expect(after.length).toBeGreaterThan(before);
    expect(after[after.length - 1].url).toContain("scope=creator");
    expect(after[after.length - 1].url).toContain("current=1");
  });

  it("评审行名真导航到 /reviews/:id", async () => {
    renderPage();
    await settled();
    fireEvent.click(screen.getByTestId("tk-reviewlist-name-rv1"));
    await waitFor(() => expect(screen.getByTestId("probe-review-id").textContent).toBe("rv1"));
  });

  it("定时任务卡：显示对象 subject_id 片段；关闭任务 PATCH enabled=0 后重取并消失", async () => {
    renderPage();
    await settled();
    expect(screen.getByTestId("tk-schedule-subject-t1").textContent).toContain("plan");
    expect(screen.getByTestId("tk-schedule-subject-t1").textContent).toContain("plan-abc");
    fireEvent.click(screen.getByTestId("tk-schedule-close-t1"));
    await waitFor(() => expect(screen.getByTestId("tk-schedule-empty")).toBeTruthy());
    const patchCall = calls.find((c) => c.method === "PATCH" && c.url.includes("/schedule-tasks/t1"));
    expect(patchCall).toBeTruthy();
    expect(patchCall?.body).toEqual({ project_id: "p1", enabled: 0 });
  });

  it("下钻：未结 → /defects?unclosed=1；状态标签 → /defects?status=open", async () => {
    renderPage();
    await settled();
    fireEvent.click(screen.getByTestId("tk-bug-unclosed"));
    await waitFor(() => expect(screen.getByTestId("probe-defects")).toBeTruthy());
    expect(screen.getByTestId("probe-defects").textContent).toBe("/defects?unclosed=1");
  });

  it("下钻状态标签 → /defects?status=open", async () => {
    renderPage();
    await settled();
    fireEvent.click(screen.getByTestId("tk-bug-status-open"));
    await waitFor(() => expect(screen.getByTestId("probe-defects").textContent)
      .toContain("/defects?status=open"));
  });

  it("报告中心与调度入口是真导航", async () => {
    renderPage();
    await settled();
    fireEvent.click(screen.getByTestId("tk-pass-drill"));
    await waitFor(() => expect(screen.getByTestId("probe-plan-reports")).toBeTruthy());
  });

  it("调度入口是真导航", async () => {
    renderPage();
    await settled();
    fireEvent.click(screen.getByTestId("tk-schedule-drill"));
    await waitFor(() => expect(screen.getByTestId("probe-schedules")).toBeTruthy());
  });
});
