// 分析域（D343 / 审计 A2）：消费链 DOM 腿。钉的是「后端能力被前端派发」的那一段——
// 四条只读端点 + 存档 CRUD 的前端落点。断言的是 URL 带上 project_id 与参数、空/降级态的
// 文案，不是 echarts 的 canvas 像素（图在调用方判空后才渲染，这里钉到「空态/降级条」即可）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

import AnalysisPage from "./analysis";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const calls: { url: string; method: string; body: unknown }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function emptyTrend() {
  return { project_id: "p1", days: 30, since: null, until: null,
    points: [], total_created: 0, total_changed: 0, note: "「变更」按最后改动时间计，非改动次数" };
}

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    calls.push({ url, method, body });
    if (url.includes("/analysis/case-trend")) return resp(200, emptyTrend());
    if (url.includes("/analysis/plan-trend")) return resp(200, {
      project_id: "p1", limit: 20, points: [], is_extension: true,
      note: "计划通过率跨计划序列（我方扩展，非 MS 复刻项）",
    });
    if (url.includes("/analysis/case-count")) return resp(200, {
      project_id: "p1", dim: "module", total: 0, buckets: [], out_of_vocab: [],
    });
    if (url.includes("/analysis/saved-reports")) {
      if (method === "POST" && url.endsWith("/analysis/saved-reports")) return resp(201, {
        id: "r1", name: "近30天用例趋势", select_option: {}, display_option: {},
        created_by: "u1", created_at: "2026-11-30T00:00:00+08:00", updated_at: "2026-11-30T00:00:00+08:00",
      });
      if (url.includes("/delete")) return resp(200, { items: [] });
      return resp(200, { items: [] });
    }
    return resp(200, {});
  });
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderPage(): void {
  render(<MemoryRouter><AnalysisPage /></MemoryRouter>);
}

describe("分析域消费链", () => {
  it("四条只读端点都按当前项目取数（URL 带 project_id=p1 + 各端点参数）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("an-trend")).toBeTruthy());
    await waitFor(() => {
      const urls = calls.map((c) => c.url);
      expect(urls.some((u) => u.includes("/analysis/case-trend") && u.includes("project_id=p1"))).toBe(true);
      expect(urls.some((u) => u.includes("/analysis/plan-trend") && u.includes("project_id=p1"))).toBe(true);
      expect(urls.some((u) => u.includes("/analysis/case-count") && u.includes("project_id=p1"))).toBe(true);
      expect(urls.some((u) => u.includes("/analysis/saved-reports") && u.includes("project_id=p1"))).toBe(true);
    });
  });

  it("空趋势 / 空交叉表 / 空计划序列都画诚实空态（不画 0% 假值）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("an-trend-empty")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("an-count-empty")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("an-plan-empty")).toBeTruthy());
  });

  it("「我方扩展」标注 + 计划通过率画「—」不画 0%（有报告且 total=0）", async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/analysis/plan-trend")) return resp(200, {
        project_id: "p1", limit: 20, is_extension: true,
        points: [{ report_id: "rp1", plan_id: "pl1", name: "空计划", generated_at: "2026-11-30T00:00:00+08:00",
          pass_rate: null, total: 0, passed: 0, failed: 0, not_executed: 0 }],
        note: "计划通过率跨计划序列（我方扩展，非 MS 复刻项）",
      });
      if (url.includes("/analysis/case-trend")) return resp(200, emptyTrend());
      if (url.includes("/analysis/case-count")) return resp(200, {
        project_id: "p1", dim: "module", total: 0, buckets: [], out_of_vocab: [],
      });
      if (url.includes("/analysis/saved-reports")) return resp(200, { items: [] });
      return resp(200, {});
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("an-plan-table")).toBeTruthy());
    expect(screen.getByTestId("an-plan-extension").textContent).toContain("我方扩展");
    expect(screen.getByTestId("an-plan-rate-rp1").textContent).toBe("—");
  });

  it("存当前视图：POST /analysis/saved-reports 带 project_id + select_option（能力被派发）", async () => {
    // 存完后组件 void load() 会再 GET 一次 saved-reports；这里让 GET 回带刚存的那条，
    // 才能钉到「存了→列表里出现」的消费闭环（默认桩回空会把它吞掉）。
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      let body: unknown = init?.body;
      if (typeof body === "string") body = JSON.parse(body);
      calls.push({ url, method, body });
      if (url.includes("/analysis/saved-reports")) {
        if (method === "POST" && url.endsWith("/analysis/saved-reports")) return resp(201, {
          id: "r1", name: "近30天用例趋势", select_option: {}, display_option: {},
          created_by: "u1", created_at: "2026-11-30T00:00:00+08:00", updated_at: "2026-11-30T00:00:00+08:00",
        });
        return resp(200, { items: [{
          id: "r1", name: "近30天用例趋势", select_option: {}, display_option: {},
          created_by: "u1", created_at: "2026-11-30T00:00:00+08:00", updated_at: "2026-11-30T00:00:00+08:00",
        }] });
      }
      if (url.includes("/analysis/case-trend")) return resp(200, emptyTrend());
      if (url.includes("/analysis/plan-trend")) return resp(200, {
        project_id: "p1", limit: 20, points: [], is_extension: true, note: "x",
      });
      if (url.includes("/analysis/case-count")) return resp(200, {
        project_id: "p1", dim: "module", total: 0, buckets: [], out_of_vocab: [],
      });
      return resp(200, {});
    });
    renderPage();
    await screen.findByTestId("an-saved-add");
    fireEvent.click(screen.getByTestId("an-saved-add"));
    fireEvent.change(screen.getByTestId("an-saved-name"), { target: { value: "近30天用例趋势" } });
    // Modal 的 OK 按钮：文案「存档」。antd 给双字 CJK 按钮自动加中缝（textContent 是「存 档」），
    // 所以可访问名匹配要容这半个空格。
    const ok = await screen.findByRole("button", { name: /存\s*档/ });
    fireEvent.click(ok);
    await waitFor(() => {
      const save = calls.find((c) => c.method === "POST" && c.url.endsWith("/analysis/saved-reports"));
      expect(save).toBeTruthy();
      const b = save!.body as Record<string, unknown>;
      expect(b.project_id).toBe("p1");
      expect(b.name).toBe("近30天用例趋势");
      expect(b.select_option).toEqual({ chart: "case-trend", days: 30, dim: "module" });
    });
    await waitFor(() => expect(screen.getByTestId("an-saved-r1")).toBeTruthy());
  });

  it("删存档：POST .../delete 带 project_id + report_id（幂等删除的消费腿）", async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      let body: unknown = init?.body;
      if (typeof body === "string") body = JSON.parse(body);
      calls.push({ url, method, body });
      if (url.includes("/analysis/saved-reports") && method === "GET") return resp(200, {
        items: [{ id: "r1", name: "近30天用例趋势", select_option: {}, display_option: {},
          created_by: "u1", created_at: "2026-11-30T00:00:00+08:00", updated_at: "2026-11-30T00:00:00+08:00" }],
      });
      if (url.includes("/analysis/saved-reports") && method === "POST" && url.includes("/delete")) {
        return resp(200, { items: [] });
      }
      if (url.includes("/analysis/case-trend")) return resp(200, emptyTrend());
      if (url.includes("/analysis/plan-trend")) return resp(200, {
        project_id: "p1", limit: 20, points: [], is_extension: true, note: "x",
      });
      if (url.includes("/analysis/case-count")) return resp(200, {
        project_id: "p1", dim: "module", total: 0, buckets: [], out_of_vocab: [],
      });
      return resp(200, {});
    });
    renderPage();
    const del = await screen.findByTestId("an-saved-del-r1");
    fireEvent.click(del);
    // Popconfirm 的确认按钮（okText「确认删除」，与列表行内「删」钮区分开）
    const confirm = await screen.findByRole("button", { name: "确认删除" });
    fireEvent.click(confirm);
    await waitFor(() => {
      const d = calls.find((c) => c.method === "POST" && c.url.includes("/analysis/saved-reports/r1/delete"));
      expect(d).toBeTruthy();
      const b = d!.body as Record<string, unknown>;
      expect(b.project_id).toBe("p1");
      expect(b.report_id).toBe("r1");
    });
    await waitFor(() => expect(screen.getByTestId("an-saved-empty")).toBeTruthy());
  });
});
