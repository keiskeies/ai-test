// summaryTab.tsx（报告统计预览页签）直挂单测。宿主 planDetail.test.tsx 经整页只钉了
// 几条摘要级断言；这里把 SummaryTab / ReportSummaryBlock 拆开直挂，补整页没碰到的分支，
// 并把关键口径在组件层再钉一遍：三态不折叠、缺读位零请求、缺写位无编辑钮、
// 保存画回包不重取、失败旧值留屏、报告 null 与有报告分家、空 env_ids=ENV_INHERIT、
// data-rate 挂后端原值。SummaryTab 用 useNavigate，直挂必须包 MemoryRouter。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import { MemoryRouter, Route, Routes } from "react-router-dom";
import SummaryTab from "./summaryTab";

const calls: { url: string; method: string; body: unknown }[] = [];

function reportRow(over: Record<string, unknown> = {}) {
  return {
    id: "r1", project_id: "p1", plan_id: "p1", name: "结算回归 报告",
    status: "completed", total: 3, passed: 2, failed: 1, fake_error: 0, cancelled: 4,
    executed: 3, executing: 1, not_executed: 0, pass_rate: 0.6, execute_rate: 0.8,
    created_by: null, created_at: "2026-11-20T12:00:00+08:00", updated_at: null,
    ...over,
  };
}

function typeStat(subject_type: string, over: Record<string, unknown> = {}) {
  return {
    subject_type, total: 0, passed: 0, failed: 0, fake_error: 0,
    executed: 0, executing: 0, not_executed: 0, pass_rate: 0, execute_rate: 0,
    ...over,
  };
}

function preview(over: Record<string, unknown> = {}) {
  return {
    plan_id: "p1", project_id: "p1", report: reportRow(),
    types: [typeStat("api_case", { total: 4, passed: 1, failed: 1, executed: 2,
      not_executed: 2, pass_rate: 0.75, execute_rate: 0.5 })],
    bug_count: 5, blocked: 2, skipped: 1,
    env_ids: [] as string[], pool_state: "not_collected", pool_note: "未采集：占位说明",
    ...over,
  };
}

const ENVS = [{ id: "e1", project_id: "p1", name: "测试环境", position: 0, config: null }];

function mockBackend(over: {
  preview?: ReturnType<typeof preview> | null;
  previewFail?: boolean;
  summaryFailStatus?: number;
} = {}): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  calls.length = 0;
  let previewFailed = false;
  const handler = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    const resp = (status: number, json: unknown) => ({
      ok: status < 400, status,
      json: async () => JSON.parse(JSON.stringify(json)) as unknown,
    }) as unknown as Response;
    if (url.startsWith("/api/v1/plans/p1/report-preview") && method === "GET") {
      if (over.previewFail && !previewFailed) {
        previewFailed = true;
        return resp(503, { code: "preview_unavailable", message: "报告预览没取到（桩腿）", details: {} });
      }
      const pv = over.preview === undefined ? preview() : over.preview;
      if (pv === null) return resp(503, { code: "preview_unavailable", message: "报告预览没取到", details: {} });
      return resp(200, pv);
    }
    if (url.startsWith("/api/v1/envs?") && method === "GET") {
      return resp(200, { items: ENVS, next_cursor: null });
    }
    if (url.startsWith("/api/v1/plan-reports/r1/summary") && method === "PATCH") {
      if (!body || (body as { summary_set?: unknown }).summary_set !== true) {
        return resp(422, { code: "summary_sentinel_missing",
          message: "PATCH 缺 summary_set 哨兵：这一列不会被改", details: {} });
      }
      if (over.summaryFailStatus) {
        return resp(over.summaryFailStatus, { code: "summary_update_failed",
          message: "总结保存失败：DB 连接超时（直挂腿，码 0xg03f2）", details: {} });
      }
      const b = body as { summary: string | null };
      return resp(200, { report_id: "r1", plan_id: "p1",
        summary: b.summary === null ? null : b.summary + "。", updated_at: "2026-12-09T09:30:00+08:00" });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  };
  global.fetch = vi.fn(handler) as unknown as typeof fetch;
  return handler;
}

const gets = (frag: string) => calls.filter((c) => c.method === "GET" && c.url.includes(frag));

function renderTab(perms: string[] = ["*"]) {
  return render(
    <MemoryRouter initialEntries={["/plans/p1"]}>
      <Routes>
        <Route path="/plans/:id" element={
          <SummaryTab planId="p1" projectId="p1" refreshToken={0}
            perms={perms} />
        } />
        <Route path="/plan-reports/:id" element={<div data-testid="report-probe">报告探针</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  cleanup();
  document.querySelectorAll(".ant-dropdown, .ant-modal-confirm, .ant-modal-root")
    .forEach((n) => n.remove());
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  document.querySelectorAll(".ant-dropdown, .ant-modal-confirm, .ant-modal-root")
    .forEach((n) => n.remove());
});

describe("summaryTab：读门与预览加载", () => {
  it("有读位 → 预览正常；缺 report:read → 整块 Alert 且零请求", async () => {
    mockBackend();
    renderTab(["*"]);
    await waitFor(() => expect(screen.getByTestId("plan-detail-summary")).not.toBeNull());
    expect(screen.getByTestId("plan-summary-report")).not.toBeNull();
    cleanup();
    mockBackend();
    renderTab(["-system:*"]);
    await waitFor(() => expect(screen.getByTestId("plan-detail-summary-noread")).not.toBeNull());
    expect(screen.getByTestId("plan-detail-summary-noread").textContent).toContain("testplan:report:read");
    expect(gets("/report-preview")).toHaveLength(0);
  });

  it("preview 失败 → 错误条 + 不残留半截快照（失败不留谎）", async () => {
    mockBackend({ previewFail: true });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-detail-summary-error")).not.toBeNull());
    expect(screen.getByTestId("plan-detail-summary-error").textContent).toContain("报告预览没取到（桩腿）");
    expect(screen.queryByTestId("plan-summary-report")).toBeNull();
    expect(screen.queryByTestId("plan-summary-report-none")).toBeNull();
  });
});

describe("summaryTab：报告快照头与 null 腿", () => {
  it("report 在场 → 名字/状态/快照说明；两率 data-rate 挂后端原值", async () => {
    mockBackend();
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-summary-report")).not.toBeNull());
    expect(screen.getByTestId("plan-summary-report-name").textContent).toBe("结算回归 报告");
    const tag = screen.getByTestId("plan-summary-report").querySelector(".ant-tag");
    expect(tag?.textContent).toBe("已完成");
    expect(screen.getByTestId("plan-summary-report").textContent).toContain("生成于");
    expect(screen.getByTestId("plan-summary-report").textContent).toContain("数字是生成时刻的定格快照");
    const pr = screen.getByTestId("plan-summary-report-pass");
    expect(pr.getAttribute("data-rate")).toBe("0.6");
    expect(pr.textContent).toBe("60%");
    const er = screen.getByTestId("plan-summary-report-execute");
    expect(er.getAttribute("data-rate")).toBe("0.8");
    expect(er.textContent).toBe("80%");
  });

  it("report:null → 「还没生成过报告」句，不画报告头", async () => {
    mockBackend({ preview: preview({ report: null }) });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-summary-report-none")).not.toBeNull());
    const txt = screen.getByTestId("plan-summary-report-none").textContent ?? "";
    expect(txt).toContain("还没生成过报告");
    expect(txt).toContain("实时");
    expect(screen.queryByTestId("plan-summary-report")).toBeNull();
  });

  it("点报告名 → 导航到 /plan-reports/:id", async () => {
    mockBackend();
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-summary-report-name")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-summary-report-name"));
    await waitFor(() => expect(screen.getByTestId("report-probe")).not.toBeNull());
  });
});

describe("summaryTab：实时事实腿与分类型统计", () => {
  it("bug_count/blocked/skipped 逐字上屏", async () => {
    mockBackend();
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-summary-facts")).not.toBeNull());
    expect(screen.getByTestId("plan-summary-bugs").textContent).toBe("5");
    expect(screen.getByTestId("plan-summary-blocked").textContent).toBe("2");
    expect(screen.getByTestId("plan-summary-skipped").textContent).toBe("1");
  });

  it("分类型行 data-rate 挂后端原值、类型 label 走词表", async () => {
    mockBackend();
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-summary-type-api_case")).not.toBeNull());
    expect(screen.getByTestId("plan-summary-type-api_case").textContent).toBe("用例");
    const pass = screen.getByTestId("plan-summary-pass-api_case");
    expect(pass.getAttribute("data-rate")).toBe("0.75");
    expect(pass.textContent).toBe("75%");
    const exec = screen.getByTestId("plan-summary-execute-api_case");
    expect(exec.getAttribute("data-rate")).toBe("0.5");
    expect(exec.textContent).toBe("50%");
  });

  it("空 env_ids → 在用环境画 ENV_INHERIT；非空 + env 读位 → 画环境名", async () => {
    mockBackend({ preview: preview({ env_ids: [] }) });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-summary-envs")).not.toBeNull());
    expect(screen.getByTestId("plan-summary-envs").textContent).toContain("沿用对象默认");
    cleanup();
    mockBackend({ preview: preview({ env_ids: ["e1"] }) });
    renderTab(["*", "env:config:read"]);
    await waitFor(() => expect(screen.getByTestId("plan-summary-envs").textContent).toContain("测试环境"));
  });

  it("pool_note 是后端原话逐字上屏", async () => {
    mockBackend();
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-summary-pool-note")).not.toBeNull());
    expect(screen.getByTestId("plan-summary-pool-note").textContent).toBe("未采集：占位说明");
  });
});

describe("summaryTab：报告总结块（三态 / 写门 / PATCH / 回包写回）", () => {
  it("三态不折叠：null=unset、空串=cleared、非空=written；缺键与 null 同画 unset", async () => {
    mockBackend({ preview: preview({ report: reportRow({ summary: null }) }) });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-preview-summary-text")).not.toBeNull());
    const nullLeg = screen.getByTestId("plan-preview-summary-text");
    expect(nullLeg.getAttribute("data-state")).toBe("unset");
    const nullCopy = nullLeg.textContent ?? "";
    expect(nullCopy).toContain("还没人写");
    cleanup();
    mockBackend({ preview: preview({ report: reportRow({ summary: "" }) }) });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-preview-summary-text")).not.toBeNull());
    const emptyLeg = screen.getByTestId("plan-preview-summary-text");
    expect(emptyLeg.getAttribute("data-state")).toBe("cleared");
    const emptyCopy = emptyLeg.textContent ?? "";
    expect(emptyCopy).toContain("清空");
    expect(emptyCopy).not.toBe(nullCopy);
    cleanup();
    mockBackend({ preview: preview({ report: reportRow({ summary: "有总结" }) }) });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-preview-summary-text")).not.toBeNull());
    const writtenLeg = screen.getByTestId("plan-preview-summary-text");
    expect(writtenLeg.getAttribute("data-state")).toBe("written");
    expect(writtenLeg.textContent).toBe("有总结");
    cleanup();
    // 缺 summary 键（契约破裂形状）→ 与 null 同画 unset，不崩不演 cleared。
    const noKey = reportRow() as Record<string, unknown>;
    delete noKey.summary;
    mockBackend({ preview: preview({ report: noKey }) });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-preview-summary-text")).not.toBeNull());
    expect(screen.getByTestId("plan-preview-summary-text").getAttribute("data-state")).toBe("unset");
  });

  it("缺 report:update → 编辑钮不渲染；有 :update → 钮在场", async () => {
    mockBackend({ preview: preview({ report: reportRow({ summary: "有总结" }) }) });
    renderTab(["testplan:report:read"]);
    await waitFor(() => expect(screen.getByTestId("plan-preview-summary-text")).not.toBeNull());
    expect(screen.getByTestId("plan-preview-summary-text").textContent).toContain("有总结");
    expect(screen.queryByTestId("plan-preview-summary-edit")).toBeNull();
    cleanup();
    mockBackend({ preview: preview({ report: reportRow({ summary: "有总结" }) }) });
    renderTab(["*"]);
    await waitFor(() => expect(screen.getByTestId("plan-preview-summary-edit")).not.toBeNull());
  });

  it("保存：PATCH body 恰好三键；画回包不画草稿；不重取 preview", async () => {
    mockBackend({ preview: preview({ report: reportRow({ summary: "旧总结" }) }) });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-preview-summary-edit")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-preview-summary-edit"));
    const input = screen.getByTestId("plan-preview-summary-input") as HTMLTextAreaElement;
    expect(input.value).toBe("旧总结");
    fireEvent.change(input, { target: { value: "新总结草稿" } });
    fireEvent.click(screen.getByTestId("plan-preview-summary-save"));
    await waitFor(() => expect(calls.filter((c) => c.method === "PATCH"
      && c.url === "/api/v1/plan-reports/r1/summary")).toHaveLength(1));
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.body).toEqual({ project_id: "p1", summary: "新总结草稿", summary_set: true });
    await waitFor(() => expect(screen.getByTestId("plan-preview-summary-text").textContent)
      .toBe("新总结草稿。"));
    expect(gets("/report-preview")).toHaveLength(1);
  });

  it("保存失败：原话错误条上屏，旧值留屏，不重取 preview", async () => {
    mockBackend({
      preview: preview({ report: reportRow({ summary: "不该被冲掉的旧总结" }) }),
      summaryFailStatus: 503,
    });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-preview-summary-edit")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-preview-summary-edit"));
    fireEvent.change(screen.getByTestId("plan-preview-summary-input"),
      { target: { value: "写坏的新值" } });
    fireEvent.click(screen.getByTestId("plan-preview-summary-save"));
    await waitFor(() => expect(screen.getByTestId("plan-preview-summary-error")).not.toBeNull());
    expect(screen.getByTestId("plan-preview-summary-error").textContent)
      .toContain("总结保存失败：DB 连接超时（直挂腿，码 0xg03f2）");
    expect(screen.getByTestId("plan-preview-summary-text").textContent).toBe("不该被冲掉的旧总结");
    expect(gets("/report-preview")).toHaveLength(1);
  });

  it("清空走 summary:null 一支（带哨兵）；成功回 unset 态", async () => {
    mockBackend({ preview: preview({ report: reportRow({ summary: "写过的总结" }) }) });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-preview-summary-edit")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-preview-summary-edit"));
    fireEvent.click(screen.getByTestId("plan-preview-summary-clear"));
    await waitFor(() => expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1));
    expect(calls.find((c) => c.method === "PATCH")!.body)
      .toEqual({ project_id: "p1", summary: null, summary_set: true });
    await waitFor(() => expect(screen.getByTestId("plan-preview-summary-text")
      .getAttribute("data-state")).toBe("unset"));
  });
});
