// 0129/0131 报表统计域前端消费链：项目统计（用例统计/用例分析/历史报表/导出 PNG/JPG）与企业报表
// （列表/新建选历史报表/用户组收件人/草稿/保存并发送 stub 回执/预览/测试发送/定时配置）。
// 钉的是「前端派发到后端的那一段」：请求 URL/payload、诚实回执上屏（null 画「—」不画 0，
// stub 不谎称发送成功），不是 echarts 像素（echarts 在模块边界 mock，getDataURL 由替身返回）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => {
  const setOption = vi.fn();
  const resize = vi.fn();
  const dispose = vi.fn();
  const getDataURL = vi.fn(() => "data:image/png;base64,AAAA");
  const chart = { setOption, resize, dispose, getDataURL };
  return { setOption, resize, dispose, getDataURL, chart, init: vi.fn(() => chart), use: vi.fn() };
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

import AnalysisPage from "../analysis";
import { useAuth } from "../../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const calls: { url: string; method: string; body: unknown }[] = [];
const clicks: { href: string; download: string }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

const INIT = {
  casetype: [
    { id: "testCase", label: "功能用例" }, { id: "apiCase", label: "接口用例" },
    { id: "scenarioCase", label: "场景用例" }, { id: "loadCase", label: "性能用例" },
  ],
  caselevel: [{ id: "P0", label: "P0" }, { id: "P1", label: "P1" }, { id: "P2", label: "P2" }, { id: "P3", label: "P3" }],
  casestatus: [
    { id: "prepare", label: "prepare" }, { id: "underway", label: "underway" },
    { id: "completed", label: "completed" },
  ],
  creator: [{ id: "u-alice", label: "Alice" }, { id: "u-bob", label: "Bob" }],
  maintainer: [{ id: "u-alice", label: "Alice" }, { id: "u-bob", label: "Bob" }],
  notes: [],
};

const CASE_COUNT_OUT = {
  project_id: "p1", xaxis: "creator", yaxis: ["testCase", "apiCase", "scenarioCase", "loadCase"],
  categories: ["Alice", "未指派"],
  groups: [
    { key: "Alice", label: "Alice",
      counts: { testCase: 2, apiCase: 1, scenarioCase: null, loadCase: 0 }, total: 3 },
    { key: "未指派", label: "未指派",
      counts: { testCase: 0, apiCase: null, scenarioCase: null, loadCase: 0 }, total: 0 },
  ],
  series: [
    { type: "testCase", label: "功能用例", values: [2, 0] },
    { type: "apiCase", label: "接口用例", values: [1, null] },
    { type: "loadCase", label: "性能用例", values: [0, 0] },
  ],
  excluded: [{ type: "scenarioCase", label: "场景用例", reason: "按用例状态统计时场景用例不参与" }],
  unavailable: [],
  computed_types: ["testCase", "apiCase", "loadCase"],
  total_partial: false,
  scanned: 3,
  window: {},
  note: "",
  caliber: ["四类用例与 MS TestCaseCountService 同口径"],
};

const HIST_ITEM = {
  id: "h1", project_id: "p1", name: "月度用例统计", report_type: "TEST_CASE_COUNT",
  created_by: "u1", created_at: "2026-12-01T10:00:00+08:00",
  updated_at: "2026-12-02T10:00:00+08:00", is_mine: true,
};

const HIST_DETAIL = {
  ...HIST_ITEM,
  select_option: {
    xaxis: "casetype", yaxis: ["testCase", "apiCase", "scenarioCase", "loadCase"],
    time_type: "dynamicTime", time_filter: { time_range: 7, time_range_unit: "day" },
    order: "default", filter_type: "And", filters: [],
  },
  data_option: { kind: "case-count", result: { ...CASE_COUNT_OUT, xaxis: "casetype" } },
  recomputed: true,
  note: "",
};

const CASE_ANALYSIS_OUT = {
  project_id: "p1", projects: ["p1"],
  dates: ["2026-12-10", "2026-12-11"],
  rows: [
    { date: "2026-12-10", create_count: 2, update_count: 1, children: [
      { user_id: "u-alice", name: "Alice", create_count: 1, update_count: 1 },
      { user_id: "u-bob", name: "Bob", create_count: 1, update_count: 0 },
    ] },
    { date: "2026-12-11", create_count: 0, update_count: 0, children: [
      { user_id: "u-alice", name: "Alice", create_count: 0, update_count: 0 },
      { user_id: "u-bob", name: "Bob", create_count: 0, update_count: 0 },
    ] },
  ],
  series: [
    { key: "u-alice:create", name: "Alice-新增用例", kind: "create", user_id: "u-alice", values: [1, 0] },
    { key: "u-alice:update", name: "Alice-修改用例", kind: "update", user_id: "u-alice", values: [1, 0] },
    { key: "u-bob:create", name: "Bob-新增用例", kind: "create", user_id: "u-bob", values: [1, 0] },
    { key: "u-bob:update", name: "Bob-修改用例", kind: "update", user_id: "u-alice", values: [0, 0] },
  ],
  total_create: 2, total_update: 1,
  window: {}, note: "",
  caliber: ["数据源为功能用例（functional_case）；MS 用例分析同样只统计功能用例"],
};

const ER_ITEM = {
  id: "er1", project_id: "p1", name: "月度质量报表", status: "NEW",
  addressee: ["qa@example.com"], duplicated: ["cc@example.com"],
  report_content: [{ name: "说明", type: "txt", preview_context: "正文段落" }],
  last_send_time: null, created_by: "u1", created_by_name: "张三",
  created_at: "2026-12-01T10:00:00+08:00", updated_at: "2026-12-02T10:00:00+08:00",
  is_mine: true, schedule_status: "NOTSET", schedule_id: null, schedule_is_open: false,
  schedule_cron: null, schedule_execute_time: null, schedule_last_run: null,
};

function findCall(method: string, fragment: string) {
  return [...calls].reverse().find((c) => c.method === method && c.url.includes(fragment));
}

beforeEach(() => {
  calls.length = 0; clicks.length = 0;
  localStorage.clear();
  vi.clearAllMocks();
  h.init.mockReturnValue(h.chart);
  h.getDataURL.mockReturnValue("data:image/png;base64,AAAA");
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicks.push({ href: this.getAttribute("href") ?? "", download: this.getAttribute("download") ?? "" });
  });
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    calls.push({ url, method, body });
    // 基础候选
    if (url.includes("/projects?") && method === "GET") {
      return resp(200, { items: [{ id: "p1", name: "履约" }, { id: "p2", name: "另一项目" }] });
    }
    if (url.includes("/functional-modules/tree")) {
      return resp(200, { tree: [{ id: "m1", name: "模块甲", parent_id: null, sort: 0, status: "normal",
        case_count: 0, children: [] }], recycled: [] });
    }
    if (url.includes("/analysis/project-statistics/init")) return resp(200, INIT);
    if (url.includes("/analysis/project-statistics/case-count")) {
      return resp(200, CASE_COUNT_OUT);
    }
    if (url.includes("/analysis/project-statistics/case-analysis")) {
      return resp(200, CASE_ANALYSIS_OUT);
    }
    // 历史报表
    if (url.includes("/analysis/statistics-history")) {
      if (method === "GET" && /\/statistics-history\/h1(\?|$)/.test(url)) return resp(200, HIST_DETAIL);
      if (method === "POST" && /\/statistics-history\/h1\/update/.test(url)) {
        const b = body as Record<string, unknown>;
        return resp(200, { ...HIST_DETAIL, name: (b.name as string) || HIST_DETAIL.name });
      }
      if (method === "POST" && /\/statistics-history\/h1\/delete/.test(url)) {
        return resp(200, { items: [] });
      }
      if (method === "POST") {
        const b = body as Record<string, unknown>;
        return resp(201, {
          ...HIST_DETAIL, id: "h-new", name: (b.name as string) || "用例统计报表",
          report_type: b.report_type, select_option: b.select_option, data_option: b.data_option,
          recomputed: false, note: "",
        });
      }
      return resp(200, { items: url.includes("TEST_CASE_ANALYSIS") ? [] : [HIST_ITEM] });
    }
    // G30 旧看板默认桩（切模式前原页会先取数；保持最小可渲染）
    if (url.includes("/analysis/case-trend")) {
      return resp(200, { project_id: "p1", days: 30, since: null, until: null, points: [],
        total_created: 0, total_changed: 0, note: "" });
    }
    if (url.includes("/analysis/plan-trend")) {
      return resp(200, { project_id: "p1", limit: 20, points: [], is_extension: true, note: "" });
    }
    if (url.endsWith("/analysis/case-count?project_id=p1&dim=module") || url.includes("/analysis/case-count?")) {
      return resp(200, { project_id: "p1", dim: "module", total: 0, buckets: [], out_of_vocab: [] });
    }
    if (url.includes("/analysis/saved-reports")) return resp(200, { items: [] });
    if (url.includes("/analysis/report-catalog")) return resp(200, { datasets: [], caliber_version: "f2" });
    if (url.includes("/analysis/report-definitions")) return resp(200, { items: [] });
    if (url.includes("/analysis/report-history")) return resp(200, { items: [] });
    // 企业报表（子路径先于列表/新建）
    if (url.includes("/analysis/enterprise-reports/user-groups")) {
      return resp(200, { project_id: "p1", note: "本地用户组为组织级用户组",
        groups: [{ group_name: "质量组", emails: ["group@example.com"],
          members: [{ user_id: "u2", name: "组员甲", email: "group@example.com" }] }] });
    }
    if (url.includes("/analysis/enterprise-reports/preview")) {
      const b = body as Record<string, unknown>;
      return resp(200, { project_id: "p1", subject: String(b.name ?? ""),
        markdown: "## 说明\n\n正文段落", notes: [] });
    }
    if (/\/analysis\/enterprise-reports\/[^/]+\/test-send/.test(url)) {
      const b = body as Record<string, unknown>;
      return resp(200, { project_id: "p1", report_id: "er1", stub: true, subject: "月度质量报表",
        recipients: (b.to as string[]) ?? [], sent: false, ok: false, errors: ["stub 模式未真实发送"] });
    }
    if (/\/analysis\/enterprise-reports\/[^/]+\/schedule/.test(url)) {
      if (method === "GET") {
        return resp(200, { project_id: "p1", report_id: "er1", status: "NOTSET", schedule_id: null,
          cron: null, enabled: false, channel_ids: [], execute_time: null, last_run: null });
      }
      const b = body as Record<string, unknown>;
      return resp(200, { project_id: "p1", report_id: "er1",
        status: b.enabled ? "OPEN" : "SHUT", schedule_id: "st1", cron: b.cron,
        enabled: b.enabled === 1, channel_ids: b.channel_ids, execute_time: "2026-12-20T03:00:00+08:00",
        last_run: null });
    }
    if (/\/analysis\/enterprise-reports\/[^/]+\/send-records/.test(url)) {
      return resp(200, { report_id: "er1", items: [] });
    }
    if (/\/analysis\/enterprise-reports\/[^/]+\/copy/.test(url)) {
      return resp(201, { ...ER_ITEM, id: "er-copy", name: "COPY_月度质量报表" });
    }
    if (url.includes("/notify-channels")) {
      return resp(200, { items: [{ id: "ch-mail", name: "质量邮件组", type: "EMAIL" }],
        next_cursor: null, total: 1 });
    }
    if (/\/analysis\/enterprise-reports\?/.test(url) && method === "GET") {
      return resp(200, { items: [ER_ITEM], total: 1, current: 1, size: 20 });
    }
    if (/\/analysis\/enterprise-reports$/.test(url) && method === "POST") {
      const b = body as Record<string, unknown>;
      const sending = b.status === "send";
      return resp(201, {
        report: { ...ER_ITEM, id: "er-new", name: String(b.name ?? ""), status: "NEW",
          addressee: (b.addressee as string[]) ?? [], duplicated: (b.duplicated as string[]) ?? [],
          report_content: (b.report_content as unknown[]) ?? [] },
        sent: false, stub: sending, error: sending ? "stub 模式未真实发送" : null,
        errors: sending ? ["stub 模式未真实发送"] : [],
      });
    }
    return resp(200, {});
  });
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderPage(): void {
  render(<MemoryRouter><AnalysisPage /></MemoryRouter>);
}

async function pickOption(testId: string, label: string): Promise<void> {
  const el = screen.getByTestId(testId);
  fireEvent.mouseDown(document.body);
  fireEvent.mouseDown(el.querySelector(".ant-select-selector") as HTMLElement);
  const opt = await screen.findByText(label, {
    selector: ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content",
  });
  fireEvent.click(opt);
}

async function gotoProjectStat(): Promise<void> {
  renderPage();
  await waitFor(() => expect(screen.getByTestId("an-mode")).toBeTruthy());
  fireEvent.click(within(screen.getByTestId("an-mode")).getByText("项目统计"));
  await screen.findByTestId("an-pc");
  await screen.findByTestId("an-pc-table");
}

describe("0129/0131 项目统计（用例统计）", () => {
  it("首次查询带 project_id + 四类纵轴 + 动态时间；null 画「—」、排除/扫描/口径上屏；切换横轴后重查", async () => {
    await gotoProjectStat();
    const first = findCall("POST", "/analysis/project-statistics/case-count");
    expect(first).toBeTruthy();
    const b = first!.body as Record<string, unknown>;
    expect(b.project_id).toBe("p1");
    expect(b.xaxis).toBe("creator");
    expect(b.yaxis).toEqual(["testCase", "apiCase", "scenarioCase", "loadCase"]);
    expect(b.time_type).toBe("dynamicTime");
    expect(b.time_filter).toEqual({ time_range: 7, time_range_unit: "day" });
    // 初始化候选项被请求（创建人/维护人）
    expect(findCall("GET", "/analysis/project-statistics/init")).toBeTruthy();
    // null → 「—」，真实 0 → 0（不把未取数当 0）
    await waitFor(() => expect(screen.getByTestId("an-pc-cell-Alice-scenarioCase").textContent).toBe("—"));
    expect(screen.getByTestId("an-pc-cell-Alice-loadCase").textContent).toBe("0");
    expect(screen.getByTestId("an-pc-cell-Alice-testCase").textContent).toBe("2");
    expect(screen.getByTestId("an-pc-total-Alice").textContent).toBe("3");
    expect(screen.getByTestId("an-pc-scanned").textContent).toContain("共扫描 3 条");
    expect(screen.getByTestId("an-pc-excluded").textContent).toContain("场景用例");
    expect(screen.getByTestId("an-pc-caliber").textContent).toContain("四类用例与 MS TestCaseCountService 同口径");

    // 切横轴到「用例类型」再查询：payload.xaxis=casetype，图表 setOption 收到柱状配置
    const xseg = screen.getByTestId("an-pc-xaxis");
    fireEvent.click(within(xseg).getByText("用例类型"));
    fireEvent.click(screen.getByTestId("an-pc-query"));
    await waitFor(() => {
      const latest = findCall("POST", "/analysis/project-statistics/case-count");
      expect((latest!.body as Record<string, unknown>).xaxis).toBe("casetype");
    });
    expect(h.setOption).toHaveBeenCalled();
    const opt = h.setOption.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect((opt.series as Array<Record<string, unknown>>).length).toBe(3);
    expect((opt.yAxis as Record<string, unknown>).minInterval).toBe(1);
  });

  it("「选项」右栏：水平轴/纵向轴/创建时间上屏，更多选项默认折叠，确定触发查询", async () => {
    await gotoProjectStat();
    const opt = screen.getByTestId("an-pc-options");
    expect(opt.textContent).toContain("水平轴系列");
    expect(opt.textContent).toContain("纵向轴系列");
    expect(opt.textContent).toContain("创建时间");
    expect(within(opt).getByTestId("an-pc-xaxis")).toBeTruthy();
    expect(within(opt).getByTestId("an-pc-yaxis")).toBeTruthy();
    expect(within(opt).getByTestId("an-pc-timetype")).toBeTruthy();
    // 更多选项（排序 / 更多筛选 / 添加筛选）默认折叠
    expect(screen.queryByTestId("an-pc-order")).toBeNull();
    fireEvent.click(screen.getByTestId("an-pc-more-options"));
    expect(await screen.findByTestId("an-pc-order")).toBeTruthy();
    expect(screen.getByTestId("an-pc-add-filter")).toBeTruthy();
    // 加一条筛选（默认用例类型）→ 行内出现类型/值 Select 与删除按钮
    fireEvent.click(screen.getByTestId("an-pc-add-filter"));
    expect(await screen.findByTestId("an-pc-filter-0")).toBeTruthy();
    fireEvent.click(screen.getByTestId("an-pc-filter-remove-0"));
    await waitFor(() => expect(screen.queryByTestId("an-pc-filter-0")).toBeNull());
    // 折叠后「更多选项」状态保留过滤器要求；这里只验证排序控件重新隐藏
    fireEvent.click(screen.getByTestId("an-pc-more-options"));
    await waitFor(() => expect(screen.queryByTestId("an-pc-order")).toBeNull());
    // 确定 = 以当前选项重查
    const before = calls.filter((c) => c.url.includes("/analysis/project-statistics/case-count")).length;
    fireEvent.click(screen.getByTestId("an-pc-options-apply"));
    await waitFor(() => {
      const n = calls.filter((c) => c.url.includes("/analysis/project-statistics/case-count")).length;
      expect(n).toBe(before + 1);
    });
  });

  it("导出 PNG / JPG 走 ECharts getDataURL（白底、扩展名如实）", async () => {
    await gotoProjectStat();
    fireEvent.click(screen.getByTestId("an-pc-export-png"));
    await waitFor(() => expect(clicks.length).toBe(1));
    expect(h.getDataURL).toHaveBeenCalledWith(expect.objectContaining({ type: "png", backgroundColor: "#ffffff" }));
    expect(clicks[0].download).toBe("用例统计-creator.png");
    expect(clicks[0].href).toBe("data:image/png;base64,AAAA");
    fireEvent.click(screen.getByTestId("an-pc-export-jpg"));
    await waitFor(() => expect(clicks.length).toBe(2));
    expect(h.getDataURL).toHaveBeenCalledWith(expect.objectContaining({ type: "jpeg" }));
    expect(clicks[1].download).toBe("用例统计-creator.jpg");
  });
});

describe("0129/0131 历史报表（打开 / 更新 / 保存 / 重命名 / 删除）", () => {
  it("点击历史项 GET 明细并回填（重算提示上屏）；更新/保存/重命名/删除都打到正确端点", async () => {
    await gotoProjectStat();
    await waitFor(() => expect(screen.getByTestId("an-ps-history-item-h1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("an-ps-history-open-h1"));
    await waitFor(() => expect(findCall("GET", "/analysis/statistics-history/h1")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("an-ps-opened").textContent).toContain("月度用例统计"));
    expect(screen.getByTestId("an-ps-opened").textContent).toContain("重算");
    expect(screen.getByTestId("an-pc-loaded-note").textContent).toContain("重算");
    // 回填 select_option 的横轴（casetype）
    const xseg = screen.getByTestId("an-pc-xaxis");
    await waitFor(() => expect(within(xseg).getByText("用例类型").closest(".ant-segmented-item"))
      .toBeTruthy());

    // 更新：打到 /statistics-history/h1/update，带 project_id 与整包查询配置/数据
    fireEvent.click(screen.getByTestId("an-pc-update"));
    await waitFor(() => {
      const up = findCall("POST", "/analysis/statistics-history/h1/update");
      expect(up).toBeTruthy();
      const ub = up!.body as Record<string, unknown>;
      expect(ub.project_id).toBe("p1");
      expect((ub.select_option as Record<string, unknown>).xaxis).toBe("casetype");
      expect((ub.data_option as Record<string, unknown>).kind).toBe("case-count");
    });

    // 另存为：填名字 → POST 创建，name 用用户输入的
    fireEvent.click(screen.getByTestId("an-pc-saveas"));
    const input = await screen.findByTestId("an-pc-saveas-name");
    fireEvent.change(input, { target: { value: "季度汇总" } });
    const saveAsModal = input.closest(".ant-modal") as HTMLElement;
    fireEvent.click(within(saveAsModal).getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => {
      const cr = calls.filter((c) => c.method === "POST" && /\/analysis\/statistics-history(\?|$)/.test(c.url)).at(-1);
      expect(cr).toBeTruthy();
      const cb = cr!.body as Record<string, unknown>;
      expect(cb.project_id).toBe("p1");
      expect(cb.report_type).toBe("TEST_CASE_COUNT");
      expect(cb.name).toBe("季度汇总");
      expect((cb.select_option as Record<string, unknown>).xaxis).toBe("casetype");
    });

    // 重命名历史项 → POST /h1/update {name}
    fireEvent.click(screen.getByTestId("an-ps-history-rename-h1"));
    const renameInput = await screen.findByTestId("an-ps-rename-input");
    fireEvent.change(renameInput, { target: { value: "改名后的报表" } });
    const renameModal = renameInput.closest(".ant-modal") as HTMLElement;
    fireEvent.click(within(renameModal).getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => {
      const up = calls.find((c) => c.method === "POST"
        && c.url.includes("/analysis/statistics-history/h1/update")
        && (c.body as Record<string, unknown>).name === "改名后的报表");
      expect(up).toBeTruthy();
    });

    // 删除历史项 → Modal.confirm 确认 → POST /h1/delete
    fireEvent.click(screen.getByTestId("an-ps-history-del-h1"));
    const confirmBtn = await screen.findByRole("button", { name: "确认删除" });
    fireEvent.click(confirmBtn);
    await waitFor(() => {
      const del = findCall("POST", "/analysis/statistics-history/h1/delete");
      expect(del).toBeTruthy();
      expect((del!.body as Record<string, unknown>).project_id).toBe("p1");
    });
  });
});

describe("0129/0131 用例分析（趋势树表 / 合计 / 导出）", () => {
  it("切到用例分析：payload 带 projects/优先级空/默认最近 7 天；树表与合计上屏；导出 JPG", async () => {
    await gotoProjectStat();
    fireEvent.click(screen.getByTestId("an-ps-card-case-analysis"));
    await screen.findByTestId("an-pa");
    await waitFor(() => expect(findCall("POST", "/analysis/project-statistics/case-analysis")).toBeTruthy());
    const body = findCall("POST", "/analysis/project-statistics/case-analysis")!.body as Record<string, unknown>;
    expect(body.project_id).toBe("p1");
    expect(body.projects).toEqual(["p1"]);
    expect(body.create_case).toBe(true);
    expect(body.update_case).toBe(true);
    expect(body.prioritys).toEqual([]);
    expect(body.users).toEqual([]);
    // 合计行取 total_create/total_update（不是前端自己加 0）
    await screen.findByTestId("an-pa-table");
    expect(screen.getByTestId("an-pa-total-create").textContent).toBe("2");
    expect(screen.getByTestId("an-pa-total-update").textContent).toBe("1");
    expect(screen.getByTestId("an-pa-row-create-2026-12-10").textContent).toBe("2");
    // 展开树表看到维护人子行（父行 = 子行之和由后端给）
    const expand = document.querySelector(".ant-table-row-expand-icon") as HTMLElement | null;
    expect(expand).toBeTruthy();
    fireEvent.click(expand!);
    await waitFor(() => expect(screen.getByText("Alice")).toBeTruthy());
    expect(screen.getByText("Bob")).toBeTruthy();
    // 优先级筛选来自 init.caselevel（P0-P3 勾选组存在）
    expect(screen.getByTestId("an-pa-prioritys").textContent).toContain("P1");

    fireEvent.click(screen.getByTestId("an-pa-export-jpg"));
    await waitFor(() => expect(clicks.length).toBe(1));
    expect(h.getDataURL).toHaveBeenCalledWith(expect.objectContaining({ type: "jpeg" }));
    expect(clicks[0].download).toBe("用例分析趋势.jpg");
  });
});

describe("0129/0131 企业报表（列表 / 编辑选历史报表 / stub 回执 / 预览 / 测试发送 / 定时）", () => {
  async function gotoEnterprise(): Promise<void> {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("an-mode")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("an-mode")).getByText("企业报表"));
    await screen.findByTestId("an-er");
    await screen.findByTestId("an-er-table");
  }

  it("列表展示状态/调度并带 project_id；预览渲染 Markdown；测试发送 stub 如实回执", async () => {
    await gotoEnterprise();
    expect(findCall("GET", "/analysis/enterprise-reports?")).toBeTruthy();
    expect(screen.getByTestId("an-er-status-er1").textContent).toBe("草稿");
    expect(screen.getByTestId("an-er-schedule-status-er1").textContent).toBe("未设置");
    expect(screen.getByTestId("an-er-last-er1").textContent).toBe("—");

    // 预览（行主操作）
    fireEvent.click(screen.getByTestId("an-er-preview-er1"));
    await screen.findByTestId("an-er-preview-body");
    const pv = findCall("POST", "/analysis/enterprise-reports/preview");
    expect(pv).toBeTruthy();
    expect((pv!.body as Record<string, unknown>).project_id).toBe("p1");
    expect(screen.getByTestId("an-er-preview-md").textContent).toContain("正文段落");
    fireEvent.click(document.querySelector(".ant-modal-close") as HTMLElement);

    // 测试发送（⋯ 菜单 → 测试发送 → 发送测试）：stub 不谎称成功
    fireEvent.click(screen.getByTestId("an-er-ops-er1-more"));
    fireEvent.click(await screen.findByTestId("an-er-test-er1"));
    const go = await screen.findByTestId("an-er-test-go");
    fireEvent.click(go);
    await screen.findByTestId("an-er-test-stub");
    expect(screen.getByTestId("an-er-test-stub").textContent).toContain("stub 模式未真实发送");
    expect(screen.queryByText(/已真实发送测试邮件/)).toBeNull();
    const ts = findCall("POST", "/analysis/enterprise-reports/er1/test-send");
    expect(ts).toBeTruthy();
    expect((ts!.body as Record<string, unknown>).project_id).toBe("p1");
    expect((ts!.body as Record<string, unknown>).to).toEqual(["qa@example.com"]);
    fireEvent.click(document.querySelector(".ant-modal-close") as HTMLElement);
  });

  it("新建：选用户组加收件人、加统计报表段选已保存报表、存草稿；保存并发送 stub 回执", async () => {
    await gotoEnterprise();
    fireEvent.click(screen.getByTestId("an-er-add"));
    await screen.findByTestId("an-er-editor");
    // 等候选加载完（历史报表加载完 添加统计报表段 才可点）
    await waitFor(() => {
      expect((screen.getByTestId("an-er-add-report") as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.change(screen.getByTestId("an-er-name"), { target: { value: "汇总报表" } });
    await pickOption("an-er-group-pick", "质量组（1 个邮箱）");
    // 添加统计报表段并选已保存的统计报表
    fireEvent.click(screen.getByTestId("an-er-add-report"));
    await screen.findByTestId("an-er-step-report-1");
    await pickOption("an-er-step-report-1", "月度用例统计（用例统计）");
    // 存草稿
    fireEvent.click(screen.getByTestId("an-er-save-draft"));
    await waitFor(() => {
      const cr = findCall("POST", "/analysis/enterprise-reports");
      expect(cr).toBeTruthy();
      const b = cr!.body as Record<string, unknown>;
      expect(b.project_id).toBe("p1");
      expect(b.name).toBe("汇总报表");
      expect(b.status).toBe("NEW");
      expect(b.addressee).toContain("group@example.com");
      const steps = b.report_content as Array<Record<string, unknown>>;
      expect(steps[0]).toMatchObject({ type: "txt" });
      expect(steps[1]).toMatchObject({ type: "report", report_record_id: "h1" });
    });
    // 关闭若仍打开（草稿保存成功会关闭）
    await waitFor(() => expect(screen.queryByTestId("an-er-editor")).toBeNull());

    // 再开新建：保存并发送 → stub 回执留在弹窗里，不谎称成功
    fireEvent.click(screen.getByTestId("an-er-add"));
    await screen.findByTestId("an-er-editor");
    await waitFor(() => {
      expect((screen.getByTestId("an-er-add-report") as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.change(screen.getByTestId("an-er-name"), { target: { value: "马上发" } });
    await pickOption("an-er-group-pick", "质量组（1 个邮箱）");
    fireEvent.click(screen.getByTestId("an-er-save-send"));
    await screen.findByTestId("an-er-send-receipt");
    expect(screen.getByTestId("an-er-send-receipt").textContent).toContain("stub 模式未真实发送");
    const sendCall = [...calls].reverse().find((c) => c.method === "POST"
      && /\/analysis\/enterprise-reports$/.test(c.url));
    expect((sendCall!.body as Record<string, unknown>).status).toBe("send");
    expect((sendCall!.body as Record<string, unknown>).addressee).toContain("group@example.com");
  });

  it("定时设置：保存走企业报表 schedule 端点（cron/enabled/channel_ids），回执状态上屏", async () => {
    await gotoEnterprise();
    fireEvent.click(screen.getByTestId("an-er-ops-er1-more"));
    fireEvent.click(await screen.findByTestId("an-er-schedule-er1"));
    await screen.findByTestId("an-er-schedule-cron");
    await waitFor(() => expect(screen.getByTestId("an-er-schedule-current").textContent).toBe("未设置"));
    fireEvent.change(screen.getByTestId("an-er-schedule-cron"), { target: { value: "30 4 * * *" } });
    fireEvent.click(screen.getByTestId("an-er-schedule-enabled"));
    fireEvent.click(screen.getByTestId("an-er-schedule-save"));
    await waitFor(() => {
      const call = findCall("POST", "/analysis/enterprise-reports/er1/schedule");
      expect(call).toBeTruthy();
      const b = call!.body as Record<string, unknown>;
      expect(b.project_id).toBe("p1");
      expect(b.report_id).toBe("er1");
      expect(b.cron).toBe("30 4 * * *");
      expect(b.enabled).toBe(1);
      expect(b.channel_ids).toEqual([]);
    });
    await waitFor(() => expect(screen.getByTestId("an-er-schedule-current").textContent).toBe("启用"));
    // 渠道候选来自 /notify-channels（平台级）
    expect(findCall("GET", "/notify-channels")).toBeTruthy();
  });
});

// D1740：项目统计左栏（报表卡 + 历史报表）从 calc(25% - 12px) 百分比列改成 px 可拖拽。
// 默认 326 取 1440 实测 326.5 的整数；下限 220（200 时「历史报表」标题被截为「历史...」）；
// 上限 480 为原语 SIDE_MAX_WIDTH。窄档 ≤1200 沿用原百分比列且不渲染把手（同 D1676）。
describe("D1740 项目统计左栏可拖拽（px 宽，持久化）", () => {
  it("默认 326 / aria 220–480；拖 +54 → 380 并落盘；双击回 326；键盘 → 342", async () => {
    await gotoProjectStat();
    const left = screen.getByTestId("an-ps-left");
    expect(left.style.flex).toBe("0 0 326px");
    const handle = screen.getByTestId("an-ps-left-drag");
    expect(handle.getAttribute("role")).toBe("separator");
    expect(handle.getAttribute("aria-valuenow")).toBe("326");
    expect(handle.getAttribute("aria-valuemin")).toBe("220");
    expect(handle.getAttribute("aria-valuemax")).toBe("480");
    fireEvent.pointerDown(handle, { button: 0, clientX: 500, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 554 });
    fireEvent.pointerUp(handle, { clientX: 554 });
    expect(left.style.flex).toBe("0 0 380px");
    expect(localStorage.getItem("tp.ui.p1.analysis.project-stat.left.width")).toContain("380");
    fireEvent.doubleClick(handle);
    expect(left.style.flex).toBe("0 0 326px");
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(left.style.flex).toBe("0 0 342px");
    fireEvent.keyDown(handle, { key: "Home" });
    expect(left.style.flex).toBe("0 0 220px");
    fireEvent.keyDown(handle, { key: "End" });
    expect(left.style.flex).toBe("0 0 480px");
  });

  it("窄档 ≤1200 不渲染把手，左栏回原百分比列（不写 px 宽）", async () => {
    const wide = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q === "(max-width: 1200px)", media: q, onchange: null,
      addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as typeof window.matchMedia;
    try {
      localStorage.setItem("tp.ui.p1.analysis.project-stat.left.width", JSON.stringify({ v: 1, value: 480 }));
      await gotoProjectStat();
      expect(screen.queryByTestId("an-ps-left-drag")).toBeNull();
      expect(screen.getByTestId("an-ps-left").style.flex).toBe("");
    } finally {
      window.matchMedia = wide;
    }
  });
});
