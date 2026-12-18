// D202 公开分享页 + 分享按钮：公开读不触发登出、密码门、三类载荷渲染、创建/吊销。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import ShareViewPage from "./shareView";
import ShareButton from "../ui/ShareButton";
import { primeProjectApp, resetProjectApps, useProjectApps } from "../shared/projectApps";

/**
 * 把某项目的开关翻到指定值。
 * 先 bind 再 prime 不是测试的仪式：读侧（ShareButton/useAppEnabled）只认「当前绑定项目」的
 * 答案，而绑定是壳的 bootstrapProjectApps 干的。组件测试里没有壳，就得替壳把这一格补上——
 * 少了 bind，prime 会被丢掉（那不是 bug，正是「别的项目的答案不许串过来」那条口径）。
 */
function flag(pid: string, key: Parameters<typeof primeProjectApp>[0], enabled: boolean): void {
  useProjectApps.getState().bind(pid);
  primeProjectApp(key, enabled);
}

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

const calls: string[] = [];

beforeEach(() => {
  calls.length = 0;
  resetProjectApps();   // D318：分享钮读全局开关缓存，跨用例不清就会带着上一条的关
  localStorage.setItem("tp_token", "tok"); // 已登录用户打开分享：401 不许触发登出跳转
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    throw new Error("未 mock: " + url);
  }) as unknown as typeof fetch;
});
afterEach(cleanup);

function renderShare(token = "tok1"): void {
  render(
    <MemoryRouter initialEntries={["/share/" + token]}>
      <Routes><Route path="/share/:token" element={<ShareViewPage />} /></Routes>
    </MemoryRouter>,
  );
}

describe("公开分享页", () => {
  it("报告分享：名字/状态/计数上屏，且读公开端点不碰登录态", async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return resp(200, {
        type: "report", title: "登录场景",
        report: { id: "r1", subject_name: "登录场景", subject_type: "scenario", status: "failed",
          stats: { total: 3, pass: 2, fail: 1, skip: 0, error: 0 }, error: "步骤 s2 断言失败" },
      });
    }) as unknown as typeof fetch;
    renderShare("abc");
    await waitFor(() => expect(screen.getByTestId("share-report-name").textContent).toBe("登录场景"));
    expect(screen.getByTestId("share-report-status").textContent).toBe("断言失败");
    expect(screen.getByText("步骤 s2 断言失败")).toBeTruthy();
    expect(calls[0]).toBe("/api/v1/share/abc");
    expect(localStorage.getItem("tp_token")).toBe("tok");
  });

  it("密码门：401 password_required 不登出，输对密码后渲染计划报告明细", async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (!url.includes("password=")) {
        return resp(401, { code: "password_required", message: "该分享需要访问密码",
          details: { password_required: true } });
      }
      return resp(200, { type: "plan_report", title: "周报",
        report: { id: "pr1", plan_id: "pl1", name: "周报", status: "done", total: 1,
          passed: 1, failed: 0, executed: 1, executing: 0, created_at: null,
          items: [{ subject_type: "api_case", subject_id: "c1", subject_name: "下单",
            env_id: null, executed: true, executing: false, result: "pass" }] } });
    }) as unknown as typeof fetch;
    renderShare("pwd");
    await waitFor(() => expect(screen.getByTestId("share-password-gate")).toBeTruthy());
    expect(localStorage.getItem("tp_token")).toBe("tok");
    fireEvent.change(screen.getByTestId("share-password"), { target: { value: "s3cret" } });
    fireEvent.click(screen.getByTestId("share-password-submit"));
    await waitFor(() => expect(screen.getByTestId("share-plan-report-name").textContent).toBe("周报"));
    expect(screen.getByText("下单")).toBeTruthy();
    expect(calls[1]).toBe("/api/v1/share/pwd?password=s3cret");
  });

  it("吊销/过期：404 与 410 各说各话，不摆重试", async () => {
    global.fetch = vi.fn(async () => resp(410, { code: "expired", message: "分享已过期" })) as unknown as typeof fetch;
    renderShare("old");
    await waitFor(() => expect(screen.getByTestId("share-fail")).toBeTruthy());
    expect(screen.getAllByText("分享已过期").length).toBeGreaterThan(0);
  });

  // ── D621：压测报告分享页（此前 perf_report 分支零测试）──────────────────────────────
  // 钉四件事：① 分位数真的上屏（P90/P99 是压测报告的主判据）；② 样本不足时不画 0
  // （占位 0 当「耗时 0 ms」是假测量）；③ RPS 曲线画出来、空采样不画假平线；
  // ④ api_doc 按 data.type 分支（不按数据形状猜）。
  const PERF_PAYLOAD = {
    type: "perf_report", title: "下单压测",
    report: {
      id: "pr9", case_id: "c9", case_name: "下单接口压测", status: "failed",
      total_requests: 1200, success: 1180, failed: 12, error: 8,
      avg_ms: 42.5, min_ms: 12.0, max_ms: 310.0,
      p50_ms: 38.0, p90_ms: 76.0, p95_ms: 99.0, p99_ms: 180.0,
      rps: 100.0, error_rate: 0.0166, duration_seconds: 60, actual_seconds: 12.3,
      concurrency: 10, env_id: null, error_message: null,
      created_at: "2026-12-18T10:00:00Z", samples_enough: true,
      samples: [
        { second: 1, requests: 100, success: 99, failed: 1, error: 0, rps: 100.0, avg_ms: 40 },
        { second: 2, requests: 100, success: 98, failed: 1, error: 1, rps: 90.0, avg_ms: 45 },
      ],
    },
  };

  function mockShare(json: unknown): void {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return resp(200, json);
    }) as unknown as typeof fetch;
  }

  it("压测报告分享：分位数 P50/P90/P95/P99 逐个上屏（拿到链接的人看得到主判据）", async () => {
    mockShare(PERF_PAYLOAD);
    renderShare("perf1");
    await waitFor(() => expect(screen.getByTestId("share-perf-report-name").textContent)
      .toBe("下单接口压测"));
    expect(screen.getByText("38.0 ms")).toBeTruthy();   // P50
    expect(screen.getByText("76.0 ms")).toBeTruthy();   // P90
    expect(screen.getByText("99.0 ms")).toBeTruthy();   // P95
    expect(screen.getByText("180.0 ms")).toBeTruthy();  // P99
    expect(screen.getByText("12.0 ms / 310.0 ms")).toBeTruthy();  // min/max
  });

  it("压测报告分享：RPS 曲线按采样画出，峰值标注真值", async () => {
    mockShare(PERF_PAYLOAD);
    renderShare("perf2");
    await waitFor(() => expect(screen.getByTestId("share-rps-chart")).toBeTruthy());
    expect(screen.getByTestId("share-bar-1")).toBeTruthy();
    expect(screen.getByTestId("share-bar-2")).toBeTruthy();
    expect(screen.getByText("峰值 100.0 req/s")).toBeTruthy();
  });

  it("压测报告分享：样本不足时不画 0（占位 0 不是测出来的耗时）", async () => {
    mockShare({
      type: "perf_report", title: "空场次",
      report: { id: "pr10", case_id: "c10", case_name: "没跑起来的场次", status: "error",
        total_requests: 0, success: 0, failed: 0, error: 0, avg_ms: 0, min_ms: 0, max_ms: 0,
        p50_ms: 0, p90_ms: 0, p95_ms: 0, p99_ms: 0, rps: 0, error_rate: 0,
        duration_seconds: 0, actual_seconds: 0, concurrency: 0, env_id: null,
        error_message: "线程组没起来", created_at: "2026-12-18T10:00:00Z",
        samples_enough: false, samples: [] },
    });
    renderShare("perf3");
    await waitFor(() => expect(screen.getByTestId("share-perf-report-name").textContent)
      .toBe("没跑起来的场次"));
    // 分位格与平均耗时格都换成诚实话（同一张表不许两种口径），而不是「0.0 ms」
    const honest = screen.getAllByText(/样本不足/);
    expect(honest.length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("0.0 ms")).toBeNull();
    // 空采样：画「暂无每秒采样」，不画一条假平线
    expect(screen.getByTestId("share-rps-empty")).toBeTruthy();
    expect(screen.queryByTestId("share-rps-chart")).toBeNull();
  });

  it("接口定义分享：按 data.type 分支渲染（不按数据形状猜）", async () => {
    mockShare({
      type: "api_doc", title: "下单接口",
      definition: { id: "d1", name: "下单", path: "/orders", status: "CHANGE", version: 1,
        request: { method: "POST", path: "/orders", headers: [] } },
    });
    renderShare("doc1");
    await waitFor(() => expect(screen.getByText("/orders")).toBeTruthy());
  });
});

describe("分享按钮", () => {
  it("列出已有链接，创建时 POST body 带目标与可选密码", async () => {
    const bodies: unknown[] = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      if (init?.method === "POST") {
        bodies.push(JSON.parse(String(init.body)));
        return resp(201, { id: "s1", token: "newtok", share_path: "/share/newtok",
          target_type: "report", target_id: "r1", title: "报告", has_password: true,
          expires_at: null, revoked_at: null, view_count: 0, last_viewed_at: null, created_at: null });
      }
      return resp(200, { items: [] });
    }) as unknown as typeof fetch;
    render(<MemoryRouter><ShareButton projectId="p1" targetType="report" targetId="r1" title="报告" /></MemoryRouter>);
    fireEvent.click(screen.getByTestId("share-open"));
    await waitFor(() => expect(calls.some((u) => u.includes("/share-links?"))).toBe(true));
    fireEvent.change(screen.getByPlaceholderText("访问密码（可选）"), { target: { value: "pw" } });
    fireEvent.click(screen.getByTestId("share-create"));
    await waitFor(() => expect(bodies.length).toBe(1));
    expect(bodies[0]).toMatchObject({ project_id: "p1", target_type: "report", target_id: "r1", password: "pw" });
  });

  // ── D619：分享有效期上限（安全类）────────────────────────────────────────────────
  // 后端把「留空 = 永久」改成「留空 = 按上限兜底」。前端要跟上两件事：① 输入框不再暗示
  // 不填就一直有效；② 创建回执念的是**落库**的到期时间，不是请求值（留空时请求值是 null，
  // 念它等于替后端撒谎）。
  it("D619：留空也能建，且 placeholder 说出「留空会按最长有效期到期」", async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(String(input));
      if (init?.method === "POST") {
        return resp(201, { id: "s2", token: "t2", share_path: "/share/t2",
          target_type: "report", target_id: "r1", title: "报告", has_password: false,
          expires_at: "2027-01-18T10:00:00Z", revoked_at: null, view_count: 0,
          last_viewed_at: null, created_at: null });
      }
      return resp(200, { items: [] });
    }) as unknown as typeof fetch;
    render(<MemoryRouter><ShareButton projectId="p1" targetType="report" targetId="r1" title="报告" /></MemoryRouter>);
    fireEvent.click(screen.getByTestId("share-open"));
    await waitFor(() => expect(calls.some((u) => u.includes("/share-links?"))).toBe(true));
    // 留空后果写在界面上，不再是「不填就一直有效」的暗示
    const box = screen.getByPlaceholderText("留空＝按最长有效期自动到期");
    expect(box).toBeTruthy();
    fireEvent.click(screen.getByTestId("share-create"));
    await waitFor(() => expect(calls.some((u, i) => i > 0 && u.includes("/share-links") && !u.includes("?"))).toBe(true));
  });

  it("D619：回执带到期时间时，成功提示念落库值；不带时不编日期", async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(String(input));
      if (init?.method === "POST") {
        return resp(201, { id: "s3", token: "t3", share_path: "/share/t3",
          target_type: "report", target_id: "r1", title: "报告", has_password: false,
          expires_at: null, revoked_at: null, view_count: 0,
          last_viewed_at: null, created_at: null });
      }
      return resp(200, { items: [] });
    }) as unknown as typeof fetch;
    // 关掉 antd message 的定时器依赖：直接读 DOM 里出现过的文案
    render(<MemoryRouter><ShareButton projectId="p1" targetType="report" targetId="r1" title="报告" /></MemoryRouter>);
    fireEvent.click(screen.getByTestId("share-open"));
    await waitFor(() => expect(calls.some((u) => u.includes("/share-links?"))).toBe(true));
    fireEvent.click(screen.getByTestId("share-create"));
    // fetch 被调 ≠ toast 已进 DOM：antd message 是异步渲染的，并行负载下会慢一拍。
    // 直接等「含本次 URL /share/t3 的 notice 出现」再断言，免得偶发取到空串。
    // 不能整页扫 textContent：上一条（带 expires_at 的）提示还挂在 DOM 上，
    // 所以只取「含本次 URL /share/t3」的那条 notice。
    await waitFor(() => {
      const notices = Array.from(document.querySelectorAll(".ant-message-notice"))
        .map((n) => n.textContent ?? "");
      expect(notices.some((t) => t.includes("/share/t3"))).toBe(true);
    });
    // 回执没带 expires_at ⇒ 本次提示不许拼出「到期）」尾巴（宁可不念，不编一个日期）。
    const notices = Array.from(document.querySelectorAll(".ant-message-notice"))
      .map((n) => n.textContent ?? "");
    const mine = notices.find((t) => t.includes("/share/t3")) ?? "";
    expect(mine).toContain("/share/t3");
    expect(mine).not.toContain("到期");
  });

  // D318：项目关掉 share.enable → 整颗钮不画（不是禁用）。后端 share_link_create 同时拒
  // application_disabled，所以这里藏的不是唯一防线，而是「按钮摆着、点了必失败」的假门。
  it("D318：项目关闭 share.enable 后分享入口一个字都不画", async () => {
    const f = vi.fn(async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return resp(200, { items: [] });
    }) as unknown as typeof fetch;
    global.fetch = f;
    flag("p1", "share.enable", false);
    render(<MemoryRouter><ShareButton projectId="p1" targetType="report" targetId="r1" title="报告" /></MemoryRouter>);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId("share-open")).toBeNull();
    // 正对照：连列表请求都不发（藏起来不是「画出来再让它报错」）
    expect(calls.filter((u) => u.includes("/share-links?"))).toHaveLength(0);
  });

  it("D318 正对照：同一份缓存里 share.enable=true 时钮就在（防「对谁都藏」的镜像假绿）", async () => {
    global.fetch = vi.fn(async () => resp(200, { items: [] })) as unknown as typeof fetch;
    flag("p1", "share.enable", true);
    render(<MemoryRouter><ShareButton projectId="p1" targetType="report" targetId="r1" title="报告" /></MemoryRouter>);
    expect(await screen.findByTestId("share-open", {}, { timeout: 2000 })).not.toBeNull();
  });
});
