// D600：性能用例页三个新筛选轴（创建人 / 更新时间区间 / 环境）下推到查询串。
//
// 钉的是「前端把轴发对了」：qs 跳过 undefined/null/""（api/performance.ts 的 qs），
// 所以不传的轴**不会**变成空串查询条件；传了的轴原样进 query。空串归一成 undefined
// 由页面的 query memo 负责（performanceCases.tsx 的 creator/since/until/envFilter）。
// 后端谓词的正确性由 backend/tests/test_d600_perf_case_filters.py 钉，这里不重复。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ConfigProvider } from "antd";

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

import PerformanceCasesPage from "./performanceCases";
import { useAuth } from "../auth/store";
import type { PerfCase } from "../api/performance";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const CASE: PerfCase = {
  id: "c1", project_id: "p1", name: "压测首页", method: "GET", url: "http://perf.test/ping",
  headers: [], body: { type: "none", content: null }, assertions: [],
  concurrency: 8, duration_seconds: 3, ramp_up_seconds: 1, think_time_seconds: 0.1,
  timeout_ms: 5000, on_sample_error: "continue", source: "request", thread_groups: [],
  env_id: "env-1", env_name: "本地", tags: [], description: null,
  status: "normal", project_public: true, created_by: "u1", created_by_name: "张三",
  updated_at: "2026-11-24T10:00:00+00:00", last_run_id: "r0", last_run_status: "passed",
};

type Call = { url: string; method: string };
let calls: Call[] = [];

/** 从最近一次 /performance-cases 的 GET 里取出 query 参数（已解码）。 */
function lastCaseQuery(): URLSearchParams {
  const last = [...calls].reverse().find((c) => c.method === "GET" && c.url.includes("/performance-cases?"));
  if (!last) throw new Error("没有发出 /performance-cases 请求");
  return new URL(last.url, "http://t").searchParams;
}

function mockBackend() {
  calls = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });
    const resp = (json: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    if (url.includes("/performance-cases?") && method === "GET") {
      return resp({ items: [CASE], next_cursor: null, total: 1 });
    }
    // 成员表（创建人候选）与环境表（环境候选）：给一行，让两个下拉有候选可选。
    if (url.includes("/projects/p1/members") && method === "GET") {
      return resp({ items: [{ user_id: "u1", account: "zhangsan", name: "张三" }], next_cursor: null });
    }
    if (url.includes("/envs?") && method === "GET") {
      return resp({ items: [{ id: "env-1", project_id: "p1", name: "本地", position: 0, config: null }],
        next_cursor: null });
    }
    return resp({ items: [], next_cursor: null });
  }) as unknown as typeof fetch;
}

function renderPage() {
  return render(
    <ConfigProvider><MemoryRouter><PerformanceCasesPage /></MemoryRouter></ConfigProvider>,
  );
}

/** 真开真点 antd Select（口径同 performanceCases.test.tsx 的 pickOption）。 */
async function pickOption(testid: string, label: string): Promise<void> {
  const el = screen.getByTestId(testid);
  fireEvent.mouseDown(el.querySelector(".ant-select-selector") ?? el);
  await waitFor(() => expect(document.querySelectorAll(
    ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content").length)
    .toBeGreaterThan(0));
  const opt = Array.from(document.querySelectorAll(
    ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content"))
    .find((n) => (n.textContent ?? "") === label);
  if (!opt) throw new Error("下拉里没有这一项：" + label);
  fireEvent.click(opt);
  await waitFor(() => expect(el.textContent).toContain(label));
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  mockBackend();
  useAuth.setState({ user: { id: "u1", account: "u1", name: "U",
    email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true });
});

describe("D600 性能用例筛选轴下推", () => {
  it("不传筛选时 query 里不出现新轴的键（qs 跳过 undefined，不发空串条件）", async () => {
    renderPage();
    await waitFor(() => expect(lastCaseQuery().get("project_id")).toBe("p1"));
    const q = lastCaseQuery();
    // 三个新轴一个都不该出现：空串/undefined 被 qs 跳过，不会变成 created_by= 这种假条件。
    expect(q.has("created_by")).toBe(false);
    expect(q.has("since")).toBe(false);
    expect(q.has("until")).toBe(false);
    expect(q.has("env_id")).toBe(false);
  });

  it("选创建人 ⇒ created_by 进 query（用户 id，不是人名）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-creator-filter")).not.toBeNull());
    await pickOption("perf-creator-filter", "张三");
    await waitFor(() => expect(lastCaseQuery().get("created_by")).toBe("u1"));
  });

  it("选环境 ⇒ env_id 进 query", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-env-filter")).not.toBeNull());
    await pickOption("perf-env-filter", "本地");
    await waitFor(() => expect(lastCaseQuery().get("env_id")).toBe("env-1"));
  });

  it("选起止日期 ⇒ since/until 进 query，且 since=当天零点、until=次日零点（半开）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-since-filter")).not.toBeNull());
    fireEvent.change(screen.getByTestId("perf-since-filter"), { target: { value: "2026-12-01" } });
    fireEvent.change(screen.getByTestId("perf-until-filter"), { target: { value: "2026-12-02" } });
    await waitFor(() => {
      const q = lastCaseQuery();
      const since = q.get("since");
      const until = q.get("until");
      expect(since).not.toBeNull();
      expect(until).not.toBeNull();
      // windowUtc（performanceCases.tsx，报告页同款）把日历格换算成本地时区零点的 ISO：
      //   since(12-01) = 12-01 本地零点 的 ISO；
      //   until(12-02) = 12-02 **次日**（12-03）本地零点 的 ISO（半开区间上界，
      //   「到这日之前」= 含 12-02 全天）。
      // 断言必须时区无关：vitest 跑在 UTC，本机是 Asia/Shanghai，getDate() 读数随环境变。
      // 所以这里复刻 windowUtc 的同一套本地零点构造再逐字段比对——钉的是「until 是次日
      // 零点」这条语义，不是某个时区下的字面 ISO 串。
      const localMidnight = (day: string): Date => new Date(day + "T00:00:00");
      expect(since).toBe(localMidnight("2026-12-01").toISOString());
      // until 的日历格是 12-02，上界是它的**次日**零点：先构造 12-02 本地零点，再 +1 天。
      const untilNext = localMidnight("2026-12-02");
      untilNext.setDate(untilNext.getDate() + 1);
      expect(until).toBe(untilNext.toISOString());
      // 半开的直接证据：until 的本地零点 = since 的本地零点 + 2 天（12-01 → 12-03），
      // 因为 until 日历格是 12-02、上界取次日 12-03。setDate 按本地日历进位（跨 DST 也对），
      // 不是加 86400000 毫秒。
      const sinceNext2 = localMidnight("2026-12-01");
      sinceNext2.setDate(sinceNext2.getDate() + 2);
      expect(until).toBe(sinceNext2.toISOString());
    });
  });

  it("三轴叠加 ⇒ 同时进 query", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-creator-filter")).not.toBeNull());
    await pickOption("perf-creator-filter", "张三");
    await pickOption("perf-env-filter", "本地");
    fireEvent.change(screen.getByTestId("perf-since-filter"), { target: { value: "2026-12-01" } });
    await waitFor(() => {
      const q = lastCaseQuery();
      expect(q.get("created_by")).toBe("u1");
      expect(q.get("env_id")).toBe("env-1");
      expect(q.get("since")).not.toBeNull();
    });
  });

  it("筛空 ⇒ 空态给「清除筛选」，点击后所有轴清空、重发无筛选请求", async () => {
    // 让列表回空（筛空形状）。
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ url, method });
      const resp = (json: unknown) =>
        ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
      if (url.includes("/performance-cases?") && method === "GET") {
        return resp({ items: [], next_cursor: null, total: 0 });
      }
      if (url.includes("/projects/p1/members")) {
        return resp({ items: [{ user_id: "u1", account: "zhangsan", name: "张三" }], next_cursor: null });
      }
      if (url.includes("/envs?")) {
        return resp({ items: [{ id: "env-1", project_id: "p1", name: "本地", position: 0, config: null }],
          next_cursor: null });
      }
      return resp({ items: [], next_cursor: null });
    }) as unknown as typeof fetch;
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-creator-filter")).not.toBeNull());
    await pickOption("perf-creator-filter", "张三");
    // 筛空 ⇒ filtered 变体 + 「清除筛选」按钮（冻结 testid）。
    await waitFor(() => expect(screen.getByTestId("perf-empty")).not.toBeNull());
    expect(screen.getByText("当前筛选下没有性能用例")).not.toBeNull();
    const clear = screen.getByTestId("perf-empty-clear");
    fireEvent.click(clear);
    // 清除后：轴清空 ⇒ 重发的请求不带 created_by（qs 跳过 undefined）。
    await waitFor(() => expect(lastCaseQuery().has("created_by")).toBe(false));
    // 控件回到未选状态。
    await waitFor(() => expect(screen.getByTestId("perf-creator-filter").textContent).not.toContain("张三"));
  });
});

