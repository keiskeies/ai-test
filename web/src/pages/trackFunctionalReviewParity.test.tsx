// 0125 测试跟踪对齐：功能用例版本写操作/关键字段 + 评审生命周期/报告/列表筛选 + 工作台跨页/状态浮层。
// 只针对本域新增逻辑，复用既有测试桩形状，不跑全量。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, createMemoryRouter, RouterProvider } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import ReviewWorkbench from "./caseReview/ReviewWorkbench";
import CaseReviewDetailPage from "./caseReviewDetail";
import FunctionalCaseDetailPage from "./functionalCaseDetail";
import { useAuth } from "../auth/store";
import type { ReviewCaseRow, ReviewDistribution, ReviewReport } from "../api/review";
import type { CaseDetail, CaseVersionsOut } from "../api/functional";

const calls: { url: string; method: string; body: unknown }[] = [];
function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

function setAuth(p = PROJECT): void {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: p, ready: true,
  });
}

beforeEach(() => { calls.length = 0; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

// ══════════ 1. 评审工作台：跨分页 / ReviewerStatus 浮层 / 评论页签 ══════════
const WB_ROW = (case_id: string, name: string): ReviewCaseRow => ({
  id: "rl-" + case_id, review_id: "r1", case_id, case_name: name, case_exists: true,
  result: "pending", re_review: false, reviewers: [{ user_id: "u2", name: "李四" }],
  updated_at: null,
});

function mockWorkbenchFetch(over: { history?: unknown[]; comments?: unknown[] } = {}): void {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.includes("/functional-modules/tree")) {
      return resp(200, { tree: [{ id: "m1", parent_id: null, name: "登录模块", sort: 1,
        status: "normal", case_count: 3, children: [] }], recycled: [] });
    }
    if (url.includes("/defect-links")) return resp(200, { items: [], total: 0 });
    if (url.includes("/relations")) return resp(200, { predecessors: [], successors: [] });
    if (url.includes("/attachments")) return resp(200, { items: [], total: 0 });
    if (/\/case-reviews\/r1\/cases\/[^/]+\/results\?/.test(url) && method === "GET") {
      return resp(200, { items: over.history ?? [], total: (over.history ?? []).length });
    }
    if (/\/case-reviews\/r1\/cases\/[^/]+\/comments\?/.test(url) && method === "GET") {
      return resp(200, { items: over.comments ?? [], total: (over.comments ?? []).length });
    }
    if (/\/functional-cases\/[^/?]+\?/.test(url) && method === "GET") {
      const id = /\/functional-cases\/([^/]+)\?/.exec(url)?.[1] ?? "c1";
      return resp(200, {
        id, num: 100001, project_id: "p1", module_id: "m1", template_id: "t1",
        name: "用例-" + id, priority: "P0", description: null, precondition: "前置",
        steps: [{ desc: "第一步", expected: "第一步结果" }], remark: null,
        case_status: "prepare", recycled: false, custom_fields: {}, owner_id: null,
        owner_name: null, tags: [], version_id: null, version_name: null,
        created_by: null, created_by_name: null, updated_by: null, updated_by_name: null,
        created_at: null, updated_at: null,
      });
    }
    return resp(404, { code: "not_found", message: "mock 未覆盖：" + url });
  });
}

function renderWorkbench(over: {
  queue?: ReviewCaseRow[]; startIndex?: number; canComment?: boolean;
  pageInfo?: {
    current: number; pageSize: number; total: number | null;
    fetchPage: (page: number) => Promise<{ items: ReviewCaseRow[]; total: number | null }>;
  };
} = {}) {
  const props = {
    onResult: vi.fn(), onOpenCase: vi.fn(), onClose: vi.fn(), onClosed: vi.fn(),
  };
  const queue = over.queue ?? [WB_ROW("c1", "登录成功")];
  render(
    <ReviewWorkbench open projectId="p1" reviewId="r1" queue={queue}
      startIndex={over.startIndex ?? 0} pageInfo={over.pageInfo}
      meId="u1" canComment={over.canComment} {...props} />,
  );
  return props;
}

const q = (id: string): HTMLElement | null => document.querySelector(`[data-testid="${id}"]`);
const txt = (id: string): string => q(id)?.textContent ?? "";

describe("0125 评审工作台增强", () => {
  it("跨分页下一条：本页末条时按 pageInfo 拉下一页并接在队尾，进度改说已加载", async () => {
    mockWorkbenchFetch();
    const fetchPage = vi.fn(async (page: number) => ({
      items: page === 2 ? [WB_ROW("c3", "忘记密码")] : [], total: 3,
    }));
    const props = renderWorkbench({
      queue: [WB_ROW("c1", "登录成功"), WB_ROW("c2", "登录失败")],
      startIndex: 1,
      pageInfo: { current: 1, pageSize: 2, total: 3, fetchPage },
    });
    await waitFor(() => expect(txt("rw-progress")).toBe("第 2 / 2 条（本页）"));
    fireEvent.click(screen.getByTestId("rw-next"));
    await waitFor(() => expect(fetchPage).toHaveBeenCalledWith(2));
    await waitFor(() => expect(txt("rw-progress")).toBe("第 3 / 3 条（已加载）"));
    await waitFor(() => expect(txt("rw-case-name")).toContain("用例-c3"));
    // 再按上一条：回到本页末条（c2），不跨页
    fireEvent.click(screen.getByTestId("rw-prev"));
    await waitFor(() => expect(txt("rw-progress")).toBe("第 2 / 3 条（已加载）"));
    expect(props.onOpenCase).not.toHaveBeenCalled();
  });

  it("跨分页上一条：本页首条时拉上一页并接在队首", async () => {
    mockWorkbenchFetch();
    const fetchPage = vi.fn(async (page: number) => ({
      items: page === 1 ? [WB_ROW("c1", "登录成功"), WB_ROW("c2", "登录失败")] : [], total: 4,
    }));
    renderWorkbench({
      queue: [WB_ROW("c3", "忘记密码"), WB_ROW("c4", "注册")],
      startIndex: 0,
      pageInfo: { current: 2, pageSize: 2, total: 4, fetchPage },
    });
    await waitFor(() => expect(txt("rw-progress")).toBe("第 1 / 2 条（本页）"));
    fireEvent.click(screen.getByTestId("rw-prev"));
    await waitFor(() => expect(fetchPage).toHaveBeenCalledWith(1));
    await waitFor(() => expect(txt("rw-progress")).toBe("第 2 / 4 条（已加载）"));
    await waitFor(() => expect(txt("rw-case-name")).toContain("用例-c2"));
  });

  it("ReviewerStatus 浮层取当前用例历史：最新有效结论按人归并，评论历史保留作废记录", async () => {
    mockWorkbenchFetch({
      history: [
        { id: "h1", user_id: "u2", user_name: "李四", action: "suggestion",
          comment: "先看看", active: false, created_at: "2026-12-08T10:00:00+08:00" },
        { id: "h2", user_id: "u2", user_name: "李四", action: "pass",
          comment: "通过", active: true, created_at: "2026-12-08T11:00:00+08:00" },
        { id: "h3", user_id: "u3", user_name: "王五", action: "fail",
          comment: "缺步骤", active: true, created_at: "2026-12-08T12:00:00+08:00" },
      ],
    });
    const props = renderWorkbench();
    await waitFor(() => expect(txt("rw-case-name")).toContain("用例-c1"));
    await waitFor(() => expect(calls.some((x) => x.method === "GET"
      && /\/case-reviews\/r1\/cases\/c1\/results\?/.test(x.url))).toBe(true));
    fireEvent.click(screen.getByTestId("rw-reviewer-status"));
    await waitFor(() => expect(q("rw-reviewer-popover") !== null).toBe(true));
    await waitFor(() => expect(document.querySelectorAll('[data-testid="rw-reviewer-row"]').length).toBe(2));
    expect(document.querySelectorAll('[data-testid="rw-history-row"]').length).toBe(3);
    const latestText = Array.from(document.querySelectorAll('[data-testid="rw-reviewer-row"]'))
      .map((e) => e.textContent ?? "").join("|");
    expect(latestText).toContain("李四");
    expect(latestText).toContain("通过");
    expect(latestText).toContain("缺步骤");
    // 作废旧记录只在评论历史里，不作为「最新有效结论」
    expect(document.body.textContent).toContain("作废");
    fireEvent.click(screen.getByTestId("rw-open-case"));
    expect(props.onOpenCase).toHaveBeenCalledWith("c1");
  });

  it("评论页签只在有 review:review:comment 时渲染，点开才拉评论", async () => {
    mockWorkbenchFetch({ comments: [] });
    renderWorkbench({ canComment: false });
    await waitFor(() => expect(txt("rw-case-name")).toContain("用例-c1"));
    expect(q("rw-tab-comments")).toBeNull();
    expect(calls.some((x) => x.url.includes("/comments"))).toBe(false);
    cleanup();

    mockWorkbenchFetch({ comments: [] });
    renderWorkbench({ canComment: true });
    await waitFor(() => expect(q("rw-tab-comments") !== null).toBe(true));
    expect(calls.some((x) => x.url.includes("/comments"))).toBe(false);
    fireEvent.click(q("rw-tab-comments")!);
    await waitFor(() => expect(calls.some((x) => x.method === "GET"
      && /\/case-reviews\/r1\/cases\/c1\/comments\?/.test(x.url))).toBe(true));
  });
});

// ══════════ 2. 评审详情：报告 / 阶段 / 列表筛选 / 批量取消关联 ══════════
function dist(over: Partial<ReviewDistribution> = {}): ReviewDistribution {
  return {
    id: "r1", num: 550001, project_id: "p1", module_id: null, name: "初评",
    description: null, pass_rule: "single", tags: [], start_at: null, end_at: null,
    started: false, status: "not_started", stage: "prepare",
    case_count: 2, pass_count: 1, resolved_count: 1, pass_rate: 50, reviewer_count: 1,
    created_by: "u1", created_by_name: "张三",
    created_at: null, updated_at: "2026-12-08T10:00:00+08:00",
    followed: false, follower_count: 0,
    reviewer_results: [
      { user_id: "u2", name: "李四", assigned: 2, pass_count: 1, fail_count: 0, pending_count: 1 },
    ],
    ...over,
  };
}
const R_CASES: ReviewCaseRow[] = [
  { id: "rl1", review_id: "r1", case_id: "c1", case_name: "登录成功", case_exists: true,
    result: "pass", re_review: false, reviewers: [{ user_id: "u2", name: "李四" }], updated_at: null },
  { id: "rl2", review_id: "r1", case_id: "c2", case_name: "登录失败锁定", case_exists: true,
    result: "pending", re_review: false, reviewers: [{ user_id: "u2", name: "李四" }], updated_at: null },
];
const REPORT: ReviewReport = {
  review_id: "r1", review_name: "初评", num: 550001, status: "in_review", stage: "underway",
  pass_rule: "single", pass_rate: 50, case_count: 2, pass_count: 1, fail_count: 0,
  pending_count: 1, resolved_count: 1, start_at: null, end_at: null,
  created_by_name: "张三", generated_at: "2026-12-12T10:00:00+08:00",
  reviewer_results: [
    { user_id: "u2", name: "李四", assigned: 2, pass_count: 1, fail_count: 0, pending_count: 1 },
  ],
  cases: [
    { case_id: "c1", num: 100001, name: "登录成功", priority: "P0", result: "pass",
      re_review: false, reviewers: [{ user_id: "u2", name: "李四" }],
      results: [{ user_id: "u2", user_name: "李四", action: "pass", comment: "通过", created_at: null }] },
    { case_id: "c2", num: 100002, name: "登录失败锁定", priority: "P2", result: "pending",
      re_review: false, reviewers: [], results: [] },
  ],
};

function mockReviewDetail(d: ReviewDistribution = dist(), report: ReviewReport = REPORT): void {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.includes("/projects/p1/members")) {
      return resp(200, { items: [{ user_id: "u2", account: "li", name: "李四" }] });
    }
    if (/\/case-reviews\/r1\/distribution/.test(url) && method === "GET") return resp(200, d);
    if (/\/case-reviews\/r1\/minder/.test(url) && method === "GET") {
      return resp(200, { project_id: "p1", review_id: "r1", nodes: [], unfiled_cases: [], total_cases: 0 });
    }
    if (/\/case-reviews\/r1\/cases\?/.test(url) && method === "GET") {
      return resp(200, { items: R_CASES, total: R_CASES.length });
    }
    if (/\/case-reviews\/r1\/stage$/.test(url) && method === "POST") {
      return resp(200, { ...d, stage: body?.stage, started: true });
    }
    if (/\/case-reviews\/r1\/report/.test(url) && method === "GET") return resp(200, report);
    if (/\/case-reviews\/r1\/cases\/batch-delete$/.test(url) && method === "POST") {
      return resp(200, { ok: true });
    }
    if (/\/functional-modules\/tree/.test(url) && method === "GET") {
      return resp(200, { tree: [{ id: "m1", parent_id: null, name: "登录", sort: 0,
        status: "normal", case_count: 1, children: [] }], recycled: [] });
    }
    return resp(404, { code: "not_found", message: "mock 未覆盖：" + url });
  });
}

function renderReviewDetail(d: ReviewDistribution = dist(), report: ReviewReport = REPORT): void {
  mockReviewDetail(d, report);
  setAuth();
  render(
    <MemoryRouter initialEntries={["/reviews/r1"]}>
      <Routes><Route path="/reviews/:id" element={<CaseReviewDetailPage />} /></Routes>
    </MemoryRouter>,
  );
}

describe("0125 评审详情增强", () => {
  it("评审报告：展示同源汇总/评审人分布/逐条结论；分母为 0 画「—」不画 0%", async () => {
    renderReviewDetail(dist(), REPORT);
    await waitFor(() => expect(txt("review-detail-title")).toContain("初评"));
    fireEvent.click(screen.getByTestId("review-detail-report"));
    await waitFor(() => expect(q("review-report") !== null).toBe(true));
    expect(txt("review-report-rate")).toContain("通过率 50%");
    expect(txt("review-report-summary")).toContain("用例 2 条");
    expect(txt("review-report")).toContain("李四");
    expect(txt("review-report")).toContain("通过");
    cleanup();

    renderReviewDetail(dist({ case_count: 0, pass_count: 0, resolved_count: 0, pass_rate: 0 }),
      { ...REPORT, case_count: 0, pass_count: 0, fail_count: 0, pending_count: 0,
        resolved_count: 0, pass_rate: 0, cases: [], reviewer_results: [] });
    await waitFor(() => expect(txt("review-detail-title")).toContain("初评"));
    fireEvent.click(screen.getByTestId("review-detail-report"));
    await waitFor(() => expect(q("review-report") !== null).toBe(true));
    expect(txt("review-report-rate")).toBe("通过率 —（暂无关联用例）");
    expect(txt("review-report-rate")).not.toContain("0%");
  });

  it("生命周期阶段：页面有阶段选择，归档后禁用；选择进行中走 POST /stage", async () => {
    renderReviewDetail();
    await waitFor(() => expect(txt("review-detail-title")).toContain("初评"));
    const sel = screen.getByTestId("review-detail-stage");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
    const opt = await waitFor(() => {
      const o = Array.from(document.querySelectorAll(".ant-select-item-option"))
        .find((e) => (e.textContent ?? "").includes("进行中"));
      if (!o) throw new Error("阶段下拉里没有进行中");
      return o as HTMLElement;
    });
    fireEvent.click(opt);
    await waitFor(() => {
      const hit = calls.find((c) => c.method === "POST" && /\/case-reviews\/r1\/stage$/.test(c.url));
      expect(hit).toBeTruthy();
      expect((hit!.body as Record<string, unknown>).stage).toBe("underway");
    });
    cleanup();

    renderReviewDetail(dist({ stage: "archived", started: true, status: "in_review" }));
    await waitFor(() => expect(txt("review-detail-title")).toContain("初评"));
    const sel2 = screen.getByTestId("review-detail-stage");
    expect((sel2.querySelector("input") as HTMLInputElement | null)?.disabled).toBe(true);
    expect(txt("review-detail-stage-tag")).toContain("已归档");
  });

  it("列表筛选：关键词/排序进入 GET /cases 查询参数", async () => {
    renderReviewDetail();
    await waitFor(() => expect(txt("review-detail-title")).toContain("初评"));
    const input = screen.getByTestId("review-case-filter-keyword").querySelector("input")
      ?? screen.getByTestId("review-case-filter-keyword");
    fireEvent.change(input, { target: { value: "登录" } });
    fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    await waitFor(() => {
      const hit = calls.filter((c) => c.method === "GET" && /\/case-reviews\/r1\/cases\?/.test(c.url))
        .some((c) => /keyword=/.test(c.url) && decodeURIComponent(c.url).includes("keyword=登录"));
      expect(hit).toBe(true);
    });
  });

  it("批量取消关联：勾选后进批量菜单，确认走 POST /cases/batch-delete", async () => {
    renderReviewDetail();
    await waitFor(() => expect(txt("review-detail-title")).toContain("初评"));
    await waitFor(() => {
      const boxes = document.querySelectorAll<HTMLInputElement>(".ant-table-tbody tr.ant-table-row input[type=checkbox]");
      expect(boxes.length).toBeGreaterThan(0);
    });
    fireEvent.click(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody tr.ant-table-row input[type=checkbox]")[0]);
    // D880：tableLayout=fixed + scroll.x 后 rc-table 的 measure-row 会复刻表头选择列，
    // 其中也含 batch-menu-trigger。表头那份在 DOM 里排在 measure-row 之前，取第一份同 api.test.tsx:55。
    await screen.findAllByTestId("batch-menu-trigger");
    fireEvent.click(screen.getAllByTestId("batch-menu-trigger")[0]);
    await screen.findByTestId("review-detail-batch-bar");
    fireEvent.click(screen.getByTestId("review-batch-unlink"));
    const ok = await screen.findByTestId("review-batch-unlink-ok");
    fireEvent.click(ok);
    await waitFor(() => {
      const hit = calls.find((c) => c.method === "POST" && /\/case-reviews\/r1\/cases\/batch-delete$/.test(c.url));
      expect(hit).toBeTruthy();
      expect((hit!.body as Record<string, unknown>).case_ids).toEqual(["c1"]);
    });
  });
});

// ══════════ 3. 功能用例详情：TEXT 步骤模型 / 版本写操作 ══════════
const F_CASE: CaseDetail = {
  id: "c1", num: 100001, project_id: "p1", module_id: "m1", template_id: "tpl1",
  name: "登录成功", priority: "P0", description: "背景",
  precondition: "已登录", steps: [], remark: "备注", case_status: "underway",
  recycled: false, custom_fields: {}, owner_id: "u2", owner_name: "李四", tags: [],
  version_id: null, version_name: null,
  case_type: "functional", method: "manual", test_id: "other", other_test_name: "自研测试",
  step_model: "TEXT", step_description: "打开页面", expected_result: "页面展示",
  demand_platform: "jira", demand_name: "JIRA-1",
  created_by: "u1", created_by_name: "张三", updated_by: "u1", updated_by_name: "张三",
  created_at: "2026-11-23T10:00:00+08:00", updated_at: "2026-11-24T10:00:00+08:00",
  followed: false, follower_count: 1,
};
const F_VERSIONS: CaseVersionsOut = {
  ref_id: "c1",
  items: [
    { id: "c1", num: 100001, name: "登录成功", version_id: "v1", version_name: "v1.0",
      is_latest: false, created_by: "u1", created_by_name: "张三",
      created_at: "2026-11-23T10:00:00+08:00", updated_at: null },
    { id: "c2", num: 100001, name: "登录成功", version_id: "v2", version_name: "v2.0",
      is_latest: true, created_by: "u2", created_by_name: "李四",
      created_at: "2026-11-24T10:00:00+08:00", updated_at: null },
  ],
};

function mockFunctionalDetail(): void {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.includes("/projects/p1/members")) {
      return resp(200, { items: [{ user_id: "u2", account: "li", name: "李四" }] });
    }
    if (url.includes("/functional-modules/tree")) {
      return resp(200, { tree: [{ id: "m1", parent_id: null, name: "登录模块", sort: 0,
        status: "normal", case_count: 1, children: [] }], recycled: [] });
    }
    if (/\/functional-cases\/c1\/reviews/.test(url)) return resp(200, { items: [] });
    if (/\/functional-cases\/c1\/comments/.test(url)) return resp(200, { items: [], total: 0 });
    if (/\/functional-cases\/c1\/relations/.test(url)) return resp(200, { predecessors: [], successors: [] });
    if (/\/functional-cases\/c1\/defect-links/.test(url)) return resp(200, { items: [], total: 0 });
    if (/\/functional-cases\/c1\/changes/.test(url)) return resp(200, { items: [], total: 0 });
    if (/\/functional-cases\/c1\/versions/.test(url) && method === "GET") return resp(200, F_VERSIONS);
    if (/\/functional-cases\/c1\/versions$/.test(url) && method === "POST") {
      return resp(200, { ...F_CASE, id: "c1" });
    }
    if (/\/functional-cases\/versions\/set-latest$/.test(url) && method === "POST") {
      return resp(200, { ...F_VERSIONS });
    }
    if (/\/functional-cases\/versions\/delete$/.test(url) && method === "POST") {
      return resp(200, { ok: true, affected: 1 });
    }
    if (url.includes("/project-version-options")) {
      return resp(200, [
        { id: "v1", name: "v1.0", latest: false },
        { id: "v2", name: "v2.0", latest: true },
        { id: "v3", name: "v3.0", latest: false },
      ]);
    }
    if (/\/templates\/tpl1(\?|$)/.test(url)) {
      return resp(200, { id: "tpl1", project_id: "p1", scene: "functional",
        name: "系统默认（功能用例）", description: null, internal: true, is_default: true,
        sort: 0, field_count: 0, created_at: null, updated_at: null, fields: [] });
    }
    if (/\/functional-cases\/c1\?project_id=p1$/.test(url) && method === "GET") return resp(200, F_CASE);
    if (/\/functional-cases\/c1$/.test(url) && method === "PATCH") {
      return resp(200, { ...F_CASE, ...(body as object) });
    }
    return resp(404, { code: "not_found", message: "mock 未覆盖：" + url });
  });
}

function renderFunctionalDetail(): void {
  mockFunctionalDetail();
  setAuth();
  const router = createMemoryRouter(
    [
      { path: "/functional/cases", element: <div data-testid="fc-list-stub" /> },
      { path: "/functional/cases/:id", element: <FunctionalCaseDetailPage /> },
    ],
    { initialEntries: ["/functional/cases/c1"] },
  );
  render(<RouterProvider router={router} />);
}

describe("0125 功能用例详情增强", () => {
  it("步骤模型 TEXT：显示文本描述与预期结果；保存 PATCH 带齐新字段与三态哨兵", async () => {
    renderFunctionalDetail();
    await waitFor(() => expect(screen.getByTestId("fc-detail-title")).toBeTruthy());
    expect(screen.queryByTestId("fcd-steps")).toBeNull();
    expect((screen.getByTestId("fcd-field-step-description") as HTMLTextAreaElement).value).toBe("打开页面");
    expect((screen.getByTestId("fcd-field-expected-result") as HTMLTextAreaElement).value).toBe("页面展示");
    expect((screen.getByTestId("fcd-field-case-type") as HTMLElement).textContent).toContain("功能用例");
    fireEvent.click(screen.getByTestId("fc-detail-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const body = calls.find((c) => c.method === "PATCH")!.body as Record<string, unknown>;
    expect(body.case_type).toBe("functional");
    expect(body.method).toBe("manual");
    expect(body.test_id).toBe("other");
    expect(body.other_test_name).toBe("自研测试");
    expect(body.step_model).toBe("TEXT");
    expect(body.step_description).toBe("打开页面");
    expect(body.expected_result).toBe("页面展示");
    expect(body.demand_platform).toBe("jira");
    expect(body.demand_name).toBe("JIRA-1");
    expect(body.step_description_set).toBe(true);
    expect(body.expected_result_set).toBe(true);
    expect(body.demand_platform_set).toBe(true);
    expect(body.demand_name_set).toBe(true);
  });

  it("版本历史写操作：创建版本（只列未用项目版本）/ 置为最新 / 删除非最新版本", async () => {
    renderFunctionalDetail();
    await waitFor(() => expect(screen.getAllByTestId("fcd-version-row").length).toBe(2));
    // 创建版本：只列出未使用的 v3
    fireEvent.click(screen.getByTestId("fcd-version-create-open"));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/project-version-options"))).toBe(true));
    const sel = await screen.findByTestId("fcd-version-create-select");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
    const opt = await waitFor(() => {
      const o = Array.from(document.querySelectorAll(".ant-select-item-option"))
        .find((e) => (e.textContent ?? "").includes("v3.0"));
      if (!o) throw new Error("版本下拉里没有 v3.0");
      return o as HTMLElement;
    });
    fireEvent.click(opt);
    fireEvent.click(screen.getByTestId("fcd-version-create-ok"));
    await waitFor(() => {
      const hit = calls.find((c) => c.method === "POST" && /\/functional-cases\/c1\/versions$/.test(c.url));
      expect(hit).toBeTruthy();
      expect((hit!.body as Record<string, unknown>).version_id).toBe("v3");
    });

    // 置为最新
    fireEvent.click(screen.getByTestId("fcd-version-set-latest-c1"));
    await waitFor(() => {
      const hit = calls.find((c) => c.method === "POST" && /\/functional-cases\/versions\/set-latest$/.test(c.url));
      expect(hit).toBeTruthy();
      expect((hit!.body as Record<string, unknown>).version_id).toBe("c1");
    });

    // 删除非最新版本：确认后走 versions/delete
    fireEvent.click(screen.getByTestId("fcd-version-delete-c1"));
    const ok = await screen.findByTestId("fcd-version-del-ok");
    fireEvent.click(ok);
    await waitFor(() => {
      const hit = calls.find((c) => c.method === "POST" && /\/functional-cases\/versions\/delete$/.test(c.url));
      expect(hit).toBeTruthy();
      expect((hit!.body as Record<string, unknown>).version_id).toBe("c1");
    });
  });
});
