// 分析域（D343 / 审计 A2）：消费链 DOM 腿。钉的是「后端能力被前端派发」的那一段——
// 四条只读端点 + 存档 CRUD 的前端落点。断言的是 URL 带上 project_id 与参数、空/降级态的
// 文案，不是 echarts 的 canvas 像素（图在调用方判空后才渲染，这里钉到「空态/降级条」即可）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// G09：ReportChartTable / AnalysisTrendChart 都在模块顶层 echarts.use——jsdom 没 canvas，
// 把 echarts 四个入口 mock 在模块边界（workbenchTrend.test 同法），钉 setOption 不钉像素。
const h = vi.hoisted(() => {
  const setOption = vi.fn(); const resize = vi.fn(); const dispose = vi.fn();
  const chart = { setOption, resize, dispose };
  return { setOption, resize, dispose, chart, init: vi.fn(() => chart), use: vi.fn() };
});
vi.mock("echarts/core", () => ({ use: h.use, init: h.init }));
vi.mock("echarts/charts", () => ({
  LineChart: { __stub: "LineChart" }, BarChart: { __stub: "BarChart" }, PieChart: { __stub: "PieChart" },
}));
vi.mock("echarts/components", () => ({
  GridComponent: { __stub: "Grid" }, TooltipComponent: { __stub: "Tooltip" }, LegendComponent: { __stub: "Legend" },
}));
vi.mock("echarts/renderers", () => ({ CanvasRenderer: { __stub: "CanvasRenderer" } }));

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

// ── G09 报表构建器夹具（形状 = api/analysis.ts 的类型；口径元数据走目录/数据下发）──
// downloadBlob 走这两个 jsdom 没实现的 API（defects.test 同法补）。
URL.createObjectURL = vi.fn(() => "blob:fake") as unknown as typeof URL.createObjectURL;
URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL;

const M_COUNT = { key: "case_total", label: "用例数", kind: "count",
  numerator_label: "命中行", denominator_label: "", null_semantics: "计数没有空值", cancelled_note: "" };
const M_RATE = { key: "exec_pass_rate", label: "执行通过率", kind: "rate",
  numerator_label: "通过", denominator_label: "有结果执行", null_semantics: "分母 0 = 未采集",
  cancelled_note: "cancelled 自成一桶，不进分母" };

const CATALOG = { caliber_version: "f1", datasets: [
  { key: "cases", label: "用例集", time_note: "按创建时间", content_perm: "case:read",
    dimensions: [{ key: "time", label: "时间", null_label: "—", granularities: ["day", "month"] },
      { key: "priority", label: "优先级", null_label: "未设" }],
    filters: [{ key: "priority", label: "优先级", ops: ["eq", "in"] }],
    measures: [M_COUNT, M_RATE] },
  { key: "defects", label: "缺陷集", time_note: "按创建时间", content_perm: "defect:read",
    dimensions: [{ key: "severity", label: "严重级", null_label: "未设" }],
    filters: [{ key: "status", label: "状态", ops: ["eq"] }],
    measures: [M_COUNT] },
] };

const DEFS1 = [{ id: "d1", project_id: "p1", name: "通过率周报", description: null, dataset: "cases",
  dimensions: [{ field: "time", granularity: "day" }], measures: ["exec_pass_rate"], chart_type: "table",
  filters: [{ field: "time", op: "days", value: 30 }],
  owner_id: "u1", created_by: "u1",
  created_at: "2026-12-01T00:00:00+08:00", updated_at: "2026-12-02T00:00:00+08:00", is_mine: true }];

// rows 里率值 null：消费端必须画「—」不画 0%（本文件最硬的一条断言素材）。
const DATA1 = { project_id: "p1", definition_id: "d1", dataset: "cases", x_field: "time", x_granularity: "day",
  measures: [M_RATE], rows: [{ key: "2026-12-01", label: "2026-12-01", values: { exec_pass_rate: null } }],
  scanned: 12, days: 30, caliber_version: "f1", note: "" };

const EXPORT_OUT = { filename: "report.csv", content: "\uFEFFa,b\n", exported: 2,
  notes: ["执行通过率：分母 0 = 未采集"] };

const SNAP_A = { id: "s1", project_id: "p1", definition_id: "d1", name: "快照甲", created_by: "u1",
  created_at: "2026-12-01T10:00:00+08:00", caliber_version: "f1", definition_alive: true };
const SNAP_B = { id: "s2", project_id: "p1", definition_id: "d1", name: "快照乙", created_by: "u1",
  created_at: "2026-12-02T10:00:00+08:00", caliber_version: "f0", definition_alive: false };

function snapOut(id: string, name: string, caliber: string, alive: boolean) {
  return { id, project_id: "p1", definition_id: "d1", name, caliber_version: caliber, definition_alive: alive,
    created_by: "u1", created_at: "2026-12-01T10:00:00+08:00",
    payload: { generated_at: "2026-12-01T10:00:00+08:00", caliber_version: caliber,
      definition: { id: "d1", name: "通过率周报", dataset: "cases", chart_type: "table",
        dimensions: [{ field: "time", granularity: "day" }], measures: ["exec_pass_rate"],
        filters: [{ field: "time", op: "days", value: 30 }], days: 30 },
      data: { x_field: "time", x_granularity: "day", measures: [M_RATE], rows: DATA1.rows, scanned: 12 } } };
}
const SNAP_A_OUT = snapOut("s1", "快照甲", "f1", true);
const SNAP_B_OUT = snapOut("s2", "快照乙", "f0", false);

const COMPARE_OUT = { left: SNAP_A_OUT, right: SNAP_B_OUT,
  diff: { "2026-12-01": { exec_pass_rate: null }, "2026-12-02": { exec_pass_rate: 0.15 } },
  notes: ["两份快照口径版本不同（f1 vs f0），差值仅示趋势"] };

// ── G30 企业邮件报告夹具（形状 = api/analysis.ts 的类型）──────────────────────────
// 渠道候选：平台级配置，与 schedules.tsx:492 同款（无 project_id，size=200）。
const CHANNELS = [
  { id: "ch1", name: "履约群机器人", type: "DINGTALK" },
  { id: "ch2", name: "质量邮件组", type: "EMAIL" },
];
// 预览正常态：markdown 是服务端 render_email_digest 的产物（含「算不出」——分母 0 不画 0%）。
const EMAIL_PREVIEW_OK = { project_id: "p1", definition_id: "d1",
  markdown: "### TestPilot 报表 · 通过率周报\n- 统计窗口：近 30 天\n- 共 12 行\n- 执行通过率：算不出（分母口径：有结果执行）",
  days: 30, scanned: 12, caliber_version: "f1", note: "" };
// 降级态：缺内容位 → 200 + note，markdown 留空（诚实口径：不出数 ≠ 0）。
const EMAIL_PREVIEW_DEGRADED = { project_id: "p1", definition_id: "d1", markdown: "",
  days: 30, scanned: 0, caliber_version: "", note: "缺 case:read，该报表未出数（非 0）" };
// 测试发送 stub 回执：sent 恒 false + error=「stub 模式未真实发送」，绝不谎称发了。
const EMAIL_TEST_STUB = { project_id: "p1", definition_id: "d1", stub: true, results: [
  { channel_id: "ch1", name: "履约群机器人", type: "DINGTALK", sent: false, ok: false, latency_ms: 0,
    error: "stub 模式未真实发送", raw: null },
  { channel_id: "ch2", name: "质量邮件组", type: "EMAIL", sent: false, ok: false, latency_ms: 0,
    error: "stub 模式未真实发送", raw: null },
] };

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
    // ── G09 默认桩：定义/目录/历史全走通，具体测试再覆写 ──
    // 注意顺序：/report-definitions 前缀包含 preview/export/data/delete 子路径，先分支子路径。
    if (url.includes("/analysis/report-catalog")) return resp(200, CATALOG);
    if (url.includes("/analysis/report-definitions/preview")) return resp(200, DATA1);
    // G30 邮件报告：email-preview（GET）/ email-test-send（POST）。顺序要紧——
    // email-preview 子路径必须排在 /report-definitions 前缀分支之前（下面同理）。
    if (/\/analysis\/report-definitions\/[^/]+\/email-preview(\?|$)/.test(url)) return resp(200, EMAIL_PREVIEW_OK);
    if (url.includes("/analysis/report-definitions") && url.includes("/email-test-send")) return resp(200, EMAIL_TEST_STUB);
    // 渠道候选（平台级，无 project_id）：notifyChannels 同款 size=200 一页。
    if (url.includes("/notify-channels")) return resp(200, { items: CHANNELS, next_cursor: null, total: CHANNELS.length });
    if (url.includes("/analysis/report-definitions/export")) return resp(200, EXPORT_OUT);
    if (/\/analysis\/report-definitions\/[^/]+\/data(\?|$)/.test(url)) return resp(200, DATA1);
    if (/\/analysis\/report-definitions\/[^/]+\/delete(\?|$)/.test(url)) return resp(200, { items: [] });
    // 缺口 P2「报表复制」：duplicate 返回一份新 id 的副本（名字带「 副本」后缀）。
    if (/\/analysis\/report-definitions\/[^/]+\/duplicate(\?|$)/.test(url)) {
      return resp(200, { ...DEFS1[0], id: "d-dup", name: DEFS1[0].name + " 副本", is_mine: true });
    }
    if (method === "PATCH" && /\/analysis\/report-definitions\/[^/?]+(\?|$)/.test(url)) return resp(200, DEFS1[0]);
    if (url.endsWith("/analysis/report-definitions") || url.includes("/analysis/report-definitions?")) {
      if (method === "POST") return resp(201, DEFS1[0]);
      if (method === "PATCH") return resp(200, DEFS1[0]);
      return resp(200, { items: [] });
    }
    if (url.includes("/analysis/report-history/compare")) return resp(200, COMPARE_OUT);
    if (/\/analysis\/report-history\/[^/]+\/delete(\?|$)/.test(url)) return resp(200, { items: [] });
    if (/\/analysis\/report-history\/[^/?]+(\?|$)/.test(url)) {
      return resp(200, url.includes("s2") ? SNAP_B_OUT : SNAP_A_OUT);
    }
    if (url.includes("/analysis/report-history")) {
      if (method === "POST") return resp(201, SNAP_A_OUT);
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

// ── G09 报表构建器 / 历史快照（消费链 DOM 腿）──────────────────────────────
// 钉的是"形状对不对"：预览发拆开的 filters+days、落库发带时间伪条目的整包、
// PATCH 打到 /report-definitions/<id>；率值 null 渲染「—」；失败条不装 0。
async function pickOption(testId: string, label: string): Promise<void> {
  const el = screen.getByTestId(testId);
  // 多选选中后下拉不关：先点外面确保收起，再 mouseDown 必开（否则对同一 Select 连选会toggle到关）。
  fireEvent.mouseDown(document.body);
  fireEvent.mouseDown(el.querySelector(".ant-select-selector") as HTMLElement);
  const opt = await screen.findByText(label, {
    selector: ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content",
  });
  fireEvent.click(opt);
}

async function openCreateDrawer(): Promise<void> {
  renderPage();
  await waitFor(() => expect(screen.getByTestId("an-defs-empty")).toBeTruthy());
  fireEvent.click(screen.getByTestId("an-defs-empty-add"));
  await screen.findByTestId("rb-form"); // lazy 抽屉 + 目录加载完成才出表单
}

function pickChartType(label: string): void {
  const group = screen.getByTestId("rb-axis-chart-type-group");
  const btn = Array.from(group.querySelectorAll("label.ant-radio-button-wrapper"))
    .find((l) => l.textContent === label) as HTMLElement;
  fireEvent.click(btn.querySelector("input") as HTMLElement);
}

describe("G09 报表构建器", () => {
  it("新建：预览请求拆 filters/days；存档 POST 带时间伪条目且 body 无 days 字段", async () => {
    await openCreateDrawer();
    // 未选数据集/指标：预览禁用且就近说明原因
    expect((screen.getByTestId("rb-preview") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("rb-need-hint").textContent).toContain("先选数据集");
    // 还没预览 → 诚实空态（不是"没数据"），自带同一个预览把手
    expect(screen.getByTestId("rb-no-preview")).toBeTruthy();

    fireEvent.change(screen.getByTestId("rb-name"), { target: { value: "通过率周报" } });
    await pickOption("rb-dataset-select", "用例集");
    await pickOption("rb-axis-measures-select", "执行通过率");
    pickChartType("表格");

    fireEvent.click(screen.getByTestId("rb-preview"));
    await waitFor(() => expect(screen.getByTestId("rb-preview-view")).toBeTruthy());
    const pv = calls.find((c) => c.method === "POST" && c.url.includes("/report-definitions/preview"));
    expect(pv).toBeTruthy();
    const pb = pv!.body as Record<string, unknown>;
    // 后端 preview 不拆时间伪条目（filters 直接喂白名单）——前端必须发拆开的形状。
    expect(pb.days).toBe(30);
    expect((pb.filters as unknown[]).length).toBe(0);
    expect(pb.measures).toEqual(["exec_pass_rate"]);
    // null 率值 → 「—」（口径地板：没测过 ≠ 测出 0%）
    expect(screen.getByTestId("rb-preview-view-cell-2026-12-01-exec_pass_rate").textContent).toBe("—");
    // 分子/分母/空值口径上屏（不进 tooltip）
    expect(screen.getByTestId("rb-caliber-exec_pass_rate").textContent).toContain("分母 0 = 未采集");

    fireEvent.click(screen.getByTestId("rb-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/analysis/report-definitions"));
      expect(c).toBeTruthy();
      const b = c!.body as Record<string, unknown>;
      expect(b.name).toBe("通过率周报");
      expect(b.project_id).toBe("p1");
      expect(b.chart_type).toBe("table");
      // 落库整包：时间窗以 {"field":"time","op":"days"} 伪条目进 filters（无 days 列）
      expect(b.filters).toEqual([{ field: "time", op: "days", value: 30 }]);
      expect("days" in b).toBe(false);
    });
    await waitFor(() => expect(screen.queryByTestId("rb-form")).toBeNull());
  });

  it("导出：POST export 用整包 filters，notes 上屏", async () => {
    await openCreateDrawer();
    fireEvent.change(screen.getByTestId("rb-name"), { target: { value: "导出用" } });
    await pickOption("rb-dataset-select", "用例集");
    await pickOption("rb-axis-measures-select", "用例数");
    fireEvent.click(screen.getByTestId("rb-export"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.includes("/report-definitions/export"));
      expect(c).toBeTruthy();
      const b = c!.body as Record<string, unknown>;
      // 导出端点先 _split_days：发的是带伪条目的整包（和预览不同形，两条校验路径各自对齐）
      expect(b.filters).toEqual([{ field: "time", op: "days", value: 30 }]);
      expect(b.days).toBe(30);
    });
  });

  it("编辑：列表行操作开抽屉回填，保存 PATCH /report-definitions/d1（body 不带 definition_id）", async () => {
    // 只覆写定义列表 GET 一条路，其余全部委托 beforeEach 的默认桩（先留住再包一层）。
    const def = global.fetch as unknown as ReturnType<typeof vi.fn>;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/analysis/report-definitions?")) return resp(200, { items: DEFS1 });
      return def(input, init);
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("an-defs-table")).toBeTruthy());
    // 时间窗列从伪条目还原（"近 30 天"），不是凭空数字
    expect(screen.getByTestId("an-defs-table").textContent).toContain("近 30 天");
    fireEvent.click(screen.getByTestId("an-defs-ops-d1-more"));
    fireEvent.click(await screen.findByTestId("an-defs-edit-d1"));
    await screen.findByTestId("rb-form");
    expect((screen.getByTestId("rb-name") as HTMLInputElement).value).toBe("通过率周报");
    expect(screen.getByTestId("rb-time-note").textContent).toBe("按创建时间");
    fireEvent.change(screen.getByTestId("rb-name"), { target: { value: "通过率周报 v2" } });
    fireEvent.click(screen.getByTestId("rb-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "PATCH" && x.url.endsWith("/analysis/report-definitions/d1"));
      expect(c).toBeTruthy();
      const b = c!.body as Record<string, unknown>;
      expect(b.name).toBe("通过率周报 v2");
      expect(b.project_id).toBe("p1");
      // core/service.py 路径参数覆盖 body：body 不需要 definition_id
      expect("definition_id" in b).toBe(false);
    });
  });

  it("复制定义（缺口 P2「报表复制」）：发 duplicate POST，列表出现副本行", async () => {
    // 覆写定义列表 GET 返回 DEFS1（默认桩返回空列表，表格不渲染）。
    const def = global.fetch as unknown as ReturnType<typeof vi.fn>;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/analysis/report-definitions?")) return resp(200, { items: DEFS1 });
      return def(input, init);
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("an-defs-table")).toBeTruthy());
    fireEvent.click(screen.getByTestId("an-defs-ops-d1-more"));
    fireEvent.click(await screen.findByTestId("an-defs-dup-d1"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/analysis\/report-definitions\/d1\/duplicate/.test(x.url));
      expect(c).toBeTruthy();
      const b = c!.body as Record<string, unknown>;
      expect(b.project_id).toBe("p1");
      // 缺省不传 name：副本名由后端定（原名称 副本 / 撞名加序号）
      expect(b.name).toBeUndefined();
    });
    // 副本行进列表（mock 返回 id=d-dup、名带「 副本」）
    await waitFor(() => {
      expect(screen.getByTestId("an-defs-table").textContent).toContain("通过率周报 副本");
    });
  });

  it("定义列表失败 → 诚实条「不是没有定义」，不装空", async () => {
    const orig = global.fetch as unknown as ReturnType<typeof vi.fn>;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/analysis/report-definitions?")) return resp(500, { code: "e", message: "炸了" });
      return orig(input, init);
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("an-defs-failed")).toBeTruthy());
    expect(screen.getByTestId("an-defs-failed").textContent).toContain("不是没有定义");
    expect(screen.queryByTestId("an-defs-empty")).toBeNull();
  });
});

describe("G09 历史快照", () => {
  beforeEach(() => {
    const orig = global.fetch as unknown as ReturnType<typeof vi.fn>;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/analysis/report-history?")) return resp(200, { items: [SNAP_A, SNAP_B] });
      return orig(input, init);
    });
  });

  it("列表标注旧口径与定义已删；对比差值 null 画「—」不做减法", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("an-history-table")).toBeTruthy());
    // caliber f0 ≠ 目录 f1 → 旧口径；f1 一致 → 普通口径
    expect(screen.getByTestId("an-history-stale-s2").textContent).toContain("旧口径");
    expect(screen.getByTestId("an-history-cal-s1")).toBeTruthy();
    expect(screen.getByTestId("an-history-gone-s2").textContent).toContain("定义已删");

    await pickOption("an-history-pick", "快照甲 · 2026-12-01 10:00");
    await pickOption("an-history-pick", "快照乙 · 2026-12-02 10:00");
    fireEvent.click(screen.getByTestId("an-history-compare"));
    await waitFor(() => expect(screen.getByTestId("an-history-diff")).toBeTruthy());
    expect(screen.getByTestId("an-history-diff-note-0").textContent).toContain("口径版本不同");
    // null 差值 = 任一侧未采集 → 「—」（画 0.x 就是编数）
    expect(screen.getByTestId("an-history-diff-2026-12-01-exec_pass_rate").textContent).toBe("—");
    expect(screen.getByTestId("an-history-diff-2026-12-02-exec_pass_rate").textContent).toBe("+0.15");
  });

  it("回放零取数：账本直接渲染，且不再打 /data 或取数端点", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("an-history-table")).toBeTruthy());
    calls.length = 0;
    fireEvent.click(screen.getByTestId("an-history-replay-s1"));
    await waitFor(() => expect(screen.getByTestId("an-history-replay-s1-body")).toBeTruthy());
    expect(screen.getByTestId("an-history-replay-s1-body").textContent).toContain("回放不再查库");
    // 账本里的率值 null 原样「—」。
    // **await 而不是同步 get**：回放表在 `<Suspense>` 里走 lazy import（HistoryTab.tsx:21），
    // `-body` 出现时那一格还没挂上——同步查是拿父节点绿、拿子节点赌。
    expect((await screen.findByTestId("an-history-replay-view-cell-2026-12-01-exec_pass_rate")).textContent).toBe("—");
    // 点回放只取账本本体（snapshotGet），**不再取数**：没有 /data、没有 trend/definitions 重查。
    expect(calls.length).toBeGreaterThan(0); // 防假绿：确实发过且只发过账本请求
    expect(calls.every((c) => c.url.includes("/report-history/s1"))).toBe(true);
    expect(calls.some((c) => c.url.includes("/data") || c.url.includes("report-definitions"))).toBe(false);
  });
});

// ── G30 企业邮件报告（消费链 DOM 腿）─────────────────────────────────────────────
// 钉的是「三入口被前端如实派发 + 诚实口径上屏」：预览降级条不装 0、测试发送 stub
// 回执 sent 恒「未发送」+ stub 横幅、缺内容位 403 走 PermEmpty、无渠道回执原话上屏。
async function openDefsRowMore(): Promise<void> {
  renderPage();
  await waitFor(() => expect(screen.getByTestId("an-defs-table")).toBeTruthy());
  fireEvent.click(screen.getByTestId("an-defs-ops-d1-more"));
}

describe("G30 企业邮件报告", () => {
  // 定义列表只回 d1 一条；其余全部委托 beforeEach 默认桩（先留住再包一层）。
  function wrapDefs(list: unknown[]): void {
    const def = global.fetch as unknown as ReturnType<typeof vi.fn>;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/analysis/report-definitions?")) return resp(200, { items: list });
      return def(input, init);
    });
  }

  it("行操作里有「邮件预览」与「测试发送」两个入口（读位给预览、写位给发送）", async () => {
    wrapDefs(DEFS1);
    await openDefsRowMore();
    expect(await screen.findByTestId("report-email-preview-d1")).toBeTruthy();
    expect(screen.getByTestId("report-email-test-d1")).toBeTruthy();
  });

  it("邮件预览：GET email-preview 带 project_id；markdown 经 ReactMarkdown 渲染，率值「算不出」原样", async () => {
    wrapDefs(DEFS1);
    await openDefsRowMore();
    fireEvent.click(await screen.findByTestId("report-email-preview-d1"));
    await waitFor(() => expect(screen.getByTestId("report-email-preview-md")).toBeTruthy());
    // 请求形状：路径带定义 id、query 带 project_id。
    const pv = calls.find((c) => c.method === "GET" && c.url.includes("/email-preview"));
    expect(pv).toBeTruthy();
    expect(pv!.url).toContain("/analysis/report-definitions/d1/email-preview");
    expect(pv!.url).toContain("project_id=p1");
    // 诚实口径：markdown 里的「算不出」渲染上屏（分母 0 不画 0%），不是把 ### 原样糊出来。
    expect(screen.getByTestId("report-email-preview-md").textContent).toContain("算不出");
    expect(screen.getByTestId("report-email-preview-md").querySelector("h3")).toBeTruthy();
    // 正常态无降级说明条。
    expect(screen.queryByTestId("report-email-preview-note")).toBeNull();
  });

  it("邮件预览降级：缺内容位 200+note → 画说明条，正文留空不画 0", async () => {
    const def = global.fetch as unknown as ReturnType<typeof vi.fn>;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (/\/analysis\/report-definitions\/[^/]+\/email-preview(\?|$)/.test(url)) return resp(200, EMAIL_PREVIEW_DEGRADED);
      if (url.includes("/analysis/report-definitions?")) return resp(200, { items: DEFS1 });
      return def(input, init);
    });
    await openDefsRowMore();
    fireEvent.click(await screen.findByTestId("report-email-preview-d1"));
    await waitFor(() => expect(screen.getByTestId("report-email-preview-note")).toBeTruthy());
    // 降级原话上屏：「未出数（非 0）」，不装成功也不画 0。
    expect(screen.getByTestId("report-email-preview-note").textContent).toContain("未出数");
    expect(screen.getByTestId("report-email-preview-note").textContent).toContain("非 0");
    // 正文为空 → 占位说明（不是把空串当 0 渲染）。
    expect(screen.getByTestId("report-email-preview-md").textContent).toContain("正文为空");
  });

  it("测试发送：stub 回执逐条 sent=未发送 + stub 横幅，绝不谎称已发送", async () => {
    wrapDefs(DEFS1);
    await openDefsRowMore();
    fireEvent.click(await screen.findByTestId("report-email-test-d1"));
    // 渠道候选拉取（平台级）+ 多选可选。
    await waitFor(() => expect(screen.getByTestId("report-email-channels")).toBeTruthy());
    await pickOption("report-email-channels", "履约群机器人");
    fireEvent.click(screen.getByTestId("report-email-test-send-go"));
    await waitFor(() => expect(screen.getByTestId("report-email-test-results")).toBeTruthy());
    // 请求形状：POST email-test-send，body 带 channel_ids。
    const se = calls.find((c) => c.method === "POST" && c.url.includes("/email-test-send"));
    expect(se).toBeTruthy();
    expect((se!.body as Record<string, unknown>).channel_ids).toEqual(["ch1"]);
    // stub 横幅上屏（stub=True → 明示未真实发送）。
    expect(screen.getByTestId("report-email-stub-banner").textContent).toContain("未真实发送");
    // 每条回执 sent=未发送（stub 恒 false，绝不显示「已发送」）。
    expect(screen.getByTestId("report-email-result-sent-ch1").textContent).toBe("未发送");
    expect(screen.getByTestId("report-email-result-error-ch1").textContent).toBe("stub 模式未真实发送");
    // 渠道类型翻成人话（词表纪律）。
    expect(screen.getByTestId("report-email-test-results").textContent).toContain("钉钉");
  });

  it("测试发送缺内容位 403 → PermEmpty 落权限位原话，不前端猜位名", async () => {
    const def = global.fetch as unknown as ReturnType<typeof vi.fn>;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/analysis/report-definitions") && url.includes("/email-test-send")) {
        return resp(403, { code: "insufficient_permission", message: "缺少权限：case:read",
          details: { perm: "case:read" } });
      }
      if (url.includes("/analysis/report-definitions?")) return resp(200, { items: DEFS1 });
      return def(input, init);
    });
    await openDefsRowMore();
    fireEvent.click(await screen.findByTestId("report-email-test-d1"));
    await waitFor(() => expect(screen.getByTestId("report-email-channels")).toBeTruthy());
    await pickOption("report-email-channels", "履约群机器人");
    fireEvent.click(screen.getByTestId("report-email-test-send-go"));
    // PermEmpty 的锁形插画 + 权限位原名（只认后端原话）。
    await waitFor(() => expect(screen.getByTestId("perm-empty-lock")).toBeTruthy());
    expect(document.body.textContent).toContain("case:read");
    // 不画「已发送」也不画重试假门。
    expect(screen.queryByTestId("report-email-test-results")).toBeNull();
    expect(screen.queryByTestId("report-email-test-error")).toBeNull();
  });

  it("未点名任何渠道：后端回一条空 channel_id 回执，前端如实显示「未点名渠道」", async () => {
    const def = global.fetch as unknown as ReturnType<typeof vi.fn>;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/analysis/report-definitions") && url.includes("/email-test-send")) {
        return resp(200, { project_id: "p1", definition_id: "d1", stub: true, results: [
          { channel_id: "", name: "", type: "", sent: false, ok: false, latency_ms: 0,
            error: "未点名任何渠道，未发送", raw: null },
        ] });
      }
      if (url.includes("/analysis/report-definitions?")) return resp(200, { items: DEFS1 });
      return def(input, init);
    });
    await openDefsRowMore();
    fireEvent.click(await screen.findByTestId("report-email-test-d1"));
    await waitFor(() => expect(screen.getByTestId("report-email-channels")).toBeTruthy());
    // 不选渠道直接点发送（channel_ids 为空 → 后端回未点名回执）。
    fireEvent.click(screen.getByTestId("report-email-test-send-go"));
    await waitFor(() => expect(screen.getByTestId("report-email-result-error-none")).toBeTruthy());
    expect(screen.getByTestId("report-email-result-error-none").textContent).toContain("未点名任何渠道");
    expect(screen.getByTestId("report-email-result-sent-none").textContent).toBe("未发送");
  });
});
