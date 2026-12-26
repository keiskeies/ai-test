// 报告详情 P1-12：console Tab（按步骤聚合日志 + 外置日志如实标注 + 归档说明）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

vi.mock("../scene/Canvas", () => ({
  __esModule: true,
  default: () => <div data-testid="canvas-stub" />,
}));
vi.mock("../components/CodeEditor", () => ({
  __esModule: true,
  default: ({ value }: { value: string }) => <textarea data-testid="mock-monaco" value={value} readOnly />,
}));

import ReportDetailPage from "./reportDetail";
import type { ReportDetail } from "../api/report";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const STEP = (key: string, status: string) => ({
  step_key: key, kind: "http_direct", status, parent_step_key: null,
  subject_name: null, elapsed_ms: 100, attempts: 1, row_no: 0, pass_rows: null, total_rows: null,
});

function report(over: Partial<ReportDetail> = {}): ReportDetail {
  return {
    id: "r1", subject_name: "下单链路", subject_type: "scenario", trigger: "manual",
    env_id: null, env_name: null, created_by_name: "张三", status: "failed", error: null,
    started_at: null, finished_at: null, elapsed_ms: 1200,
    stats: { total: 2, pass: 1, fail: 1, skip: 0, error: 0 }, pass_rate: 0.5,
    summary_graph: { version: 1, nodes: [
      { key: "login", kind: "http_direct", name: "登录", config: {}, children: [], result: { status: "pass" } },
      { key: "post", kind: "http_direct", name: "下单", config: {}, children: [], result: { status: "fail" } },
    ] },
    steps: [STEP("login", "pass"), STEP("post", "fail")],
    artifacts: [],
    ...over,
  } as unknown as ReportDetail;
}

const STEP_DETAIL = {
  step_key: "post", kind: "http_direct", status: "fail", row_no: 0, parent_step_key: null,
  subject_name: null, elapsed_ms: 900, attempts: 1, vars_snapshot: {},
  detail: { request: {}, response: null, assertions: [], logs: [] },
};

function stub(reportBody: ReportDetail) {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const resp = (json: unknown) =>
      ({ ok: true, status: 200, json: async () => json }) as unknown as Response;
    if (url.includes("/reports/r1/steps?")) return resp(STEP_DETAIL);
    if (url.startsWith("/api/v1/reports/r1?")) return resp(reportBody);
    if (url.startsWith("/api/v1/runs/r1/flaky?")) {
      return resp({ run_id: "r1", subject_type: "scenario", subject_id: "s1",
        suspect: false, label: null, samples: 5, passes: 5, fails: 0,
        inconclusive: 0, window: 10, min_samples: 4 });
    }
    throw new Error("未 mock 的请求: GET " + url);
  }) as unknown as typeof fetch;
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/reports/r1"]}>
      <Routes>
        <Route path="/reports/:id" element={<ReportDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("报告详情 P1-12 Console Tab", () => {
  it("有 console 日志：过滤组多出 Console 档；点开按步骤分组展示日志，不再只显示步骤树", async () => {
    stub(report({
      console: [
        { step_key: "login", row_no: 0, subject_name: "登录接口",
          lines: ["request -> POST /login", "response 200"], offloaded: false },
        { step_key: "post", row_no: 0, subject_name: "下单接口",
          lines: ["assert status_code expect 200 got 500"], offloaded: false },
      ],
    }));
    renderPage();
    await screen.findByTestId("report-step-filter");
    const group = screen.getByTestId("report-step-filter");
    expect(within(group).getByText("Console")).toBeTruthy();
    // 只有 console 日志、没有 error/skip 步：Error / Pending 两档仍不画（不造死钮）
    expect(within(group).queryByText("Error")).toBeNull();
    expect(within(group).queryByText("Pending")).toBeNull();

    fireEvent.click(within(group).getByText("Console"));
    const box = await screen.findByTestId("report-console");
    const blocks = within(box).getAllByTestId("report-console-block");
    expect(blocks.length).toBe(2);
    expect(blocks[0].textContent).toContain("登录接口");
    expect(blocks[0].textContent).toContain("request -> POST /login");
    expect(blocks[1].textContent).toContain("下单接口");
    expect(blocks[1].textContent).toContain("assert status_code expect 200 got 500");
    // 切到 Console 时左栏不再画步骤行
    expect(screen.queryAllByTestId("report-step-row").length).toBe(0);
    // 切回全部 → 步骤树回来
    fireEvent.click(within(group).getByText("All"));
    expect(screen.getAllByTestId("report-step-row").length).toBeGreaterThan(0);
  });

  it("外置日志只展示 head 并明说截断（不把开头冒充完整日志）", async () => {
    stub(report({
      console: [{
        step_key: "post", row_no: 2, subject_name: "下单接口",
        lines: ["first line of head"], offloaded: true, ref: "r1/post-logs.txt", bytes: 65550,
      }],
    }));
    renderPage();
    await screen.findByTestId("report-step-filter");
    fireEvent.click(within(screen.getByTestId("report-step-filter")).getByText("Console"));
    const block = await screen.findByTestId("report-console-block");
    expect(block.textContent).toContain("行 2");
    expect(block.textContent).toContain("已外置");
    expect(block.textContent).toContain("65550");
    expect(block.textContent).toContain("r1/post-logs.txt");
    expect(within(block).getByTestId("report-console-lines").textContent).toBe("first line of head");
  });

  it("归档报告（console_archived）：Console 档仍在，但如实说日志随保留期不可读，不谎称没有", async () => {
    stub(report({ console: [], console_archived: true }));
    renderPage();
    await screen.findByTestId("report-step-filter");
    fireEvent.click(within(screen.getByTestId("report-step-filter")).getByText("Console"));
    const empty = await screen.findByTestId("report-console-empty");
    expect(empty.textContent).toContain("归档");
    expect(screen.queryByTestId("report-console")).toBeNull();
  });

  it("无 console 且未归档：不画 Console 档（老响应保持原行为）", async () => {
    stub(report());
    renderPage();
    await waitFor(() => expect(screen.getByTestId("report-overview")).toBeTruthy());
    expect(screen.queryByTestId("report-step-filter")).toBeNull();
  });
});
