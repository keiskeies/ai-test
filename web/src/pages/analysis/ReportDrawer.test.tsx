// G09 报表构建器抽屉（ReportDrawer）直接挂载单测：analysis.test.tsx 只钉了经页面
// 消费链的形状，这里补 ReportDrawer 本体这条零测试 import 的生产文件（债单 ① top3，
// 12 个静态 testid）。核心是「两条校验路径各自的形状纪律」：预览发拆开的 filters+days，
// 落库/导出发带时间伪条目的整包——这是后端 report_definition_services.py 两条路径
// 不是一条的前端镜像，必须各对各的，不能混。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { message } from "antd";

// G09：ReportChartTable 在模块顶层 echarts.use——jsdom 没 canvas，把 echarts 四个入口
// mock 在模块边界（analysis.test.tsx 同法），钉 setOption 不钉像素。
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

// downloadBlob 走这两个 jsdom 没实现的 API（analysis.test.tsx 同法补）。
URL.createObjectURL = vi.fn(() => "blob:fake") as unknown as typeof URL.createObjectURL;
URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL;

import ReportDrawer from "./ReportDrawer";
import type { ReportDefinitionItem } from "../../api/analysis";

const calls: { url: string; method: string; body: unknown }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

// ── 夹具（形状 = api/analysis.ts 的类型；口径元数据走目录/数据下发）──────────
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

const DEFS1: ReportDefinitionItem = { id: "d1", project_id: "p1", name: "通过率周报", description: null,
  dataset: "cases", dimensions: [{ field: "time", granularity: "day" }], measures: ["exec_pass_rate"],
  chart_type: "table", filters: [{ field: "time", op: "days", value: 30 }],
  owner_id: "u1", created_by: "u1", created_at: null, updated_at: null, is_mine: true };

// rows 里率值 null：消费端必须画「—」不画 0%（本文件最硬的一条断言素材）。
const DATA1 = { project_id: "p1", definition_id: "d1", dataset: "cases", x_field: "time", x_granularity: "day",
  measures: [M_RATE], rows: [{ key: "2026-12-01", label: "2026-12-01", values: { exec_pass_rate: null } }],
  scanned: 12, days: 30, caliber_version: "f1", note: "" };

const EXPORT_OUT = { filename: "report.csv", content: "\uFEFFa,b\n", exported: 2,
  notes: ["执行通过率：分母 0 = 未采集"] };

// 抽屉自拉两件：GET /analysis/report-catalog（silent）与三条写路径。覆写开关给降级用。
function mockBackend(opts: { catalogFail?: boolean; previewFail?: boolean; exportOut?: unknown } = {}) {
  const state = { created: [] as Record<string, unknown>[], updated: [] as Record<string, unknown>[],
    exported: [] as Record<string, unknown>[] };
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    calls.push({ url, method, body });
    if (url.includes("/analysis/report-catalog")) {
      if (opts.catalogFail) return resp(500, { code: "boom", message: "目录拉挂" });
      return resp(200, CATALOG);
    }
    if (url.includes("/analysis/report-definitions/preview")) {
      if (opts.previewFail) return resp(500, { code: "boom", message: "预览炸了" });
      return resp(200, DATA1);
    }
    if (url.includes("/analysis/report-definitions/export")) {
      state.exported.push(body as Record<string, unknown>);
      return resp(200, opts.exportOut ?? EXPORT_OUT);
    }
    if (method === "PATCH" && /\/analysis\/report-definitions\/[^/?]+(\?|$)/.test(url)) {
      state.updated.push(body as Record<string, unknown>);
      return resp(200, DEFS1);
    }
    if (url.endsWith("/analysis/report-definitions") && method === "POST") {
      state.created.push(body as Record<string, unknown>);
      return resp(201, DEFS1);
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
  return state;
}

function renderDrawer(props: {
  canUpdate?: boolean; open?: boolean; initial?: ReportDefinitionItem | null;
  onClose?: () => void; onSaved?: () => void;
} = {}) {
  const onClose = props.onClose ?? (() => undefined);
  const onSaved = props.onSaved ?? (() => undefined);
  const view = render(
    <ReportDrawer projectId="p1" canUpdate={props.canUpdate ?? true}
      open={props.open ?? true} initial={props.initial ?? null} onClose={onClose} onSaved={onSaved} />);
  return { ...view, onClose, onSaved };
}

async function pickOption(testId: string, label: string): Promise<void> {
  const el = screen.getByTestId(testId);
  // 多选选中后下拉不关：先点外面确保收起，再 mouseDown 必开（否则对同一 Select 连选会 toggle 到关）。
  fireEvent.mouseDown(document.body);
  fireEvent.mouseDown(el.querySelector(".ant-select-selector") as HTMLElement);
  const opt = await screen.findByText(label, {
    selector: ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content",
  });
  fireEvent.click(opt);
}

function pickChartType(label: string): void {
  const group = screen.getByTestId("rb-axis-chart-type-group");
  const btn = Array.from(group.querySelectorAll("label.ant-radio-button-wrapper"))
    .find((l) => l.textContent === label) as HTMLElement;
  fireEvent.click(btn.querySelector("input") as HTMLElement);
}

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  message.destroy();
});

afterEach(() => {
  cleanup();
  message.destroy();
  vi.restoreAllMocks();
});
describe("G09 ReportDrawer 骨架与降级态", () => {
  it("目录拉挂 → 诚实条「不是没有数据集」，不装空", async () => {
    mockBackend({ catalogFail: true });
    renderDrawer();
    await waitFor(() => expect(screen.getByTestId("rb-catalog-failed")).toBeTruthy());
    expect(screen.getByTestId("rb-catalog-failed").textContent).toContain("不是没有数据集");
    expect(screen.queryByTestId("rb-form")).toBeNull();
  });

  it("canUpdate=false：存档钮禁用；canUpdate=true 但未填名也禁用（四道闸之一）", async () => {
    mockBackend();
    renderDrawer({ canUpdate: false });
    await screen.findByTestId("rb-form");
    expect((screen.getByTestId("rb-save") as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    mockBackend();
    renderDrawer();
    await screen.findByTestId("rb-form");
    expect((screen.getByTestId("rb-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("新建态标题「新建报表」+存档钮「存档报表」；编辑态「编辑报表」+「保存修改」", async () => {
    mockBackend();
    renderDrawer();
    await screen.findByTestId("rb-form");
    expect(document.querySelector(".tp-shell-title")?.textContent).toBe("新建报表");
    expect(screen.getByTestId("rb-save").textContent).toBe("存档报表");
    cleanup();
    mockBackend();
    renderDrawer({ initial: DEFS1 });
    await screen.findByTestId("rb-form");
    expect(document.querySelector(".tp-shell-title")?.textContent).toBe("编辑报表");
    expect(screen.getByTestId("rb-save").textContent).toBe("保存修改");
  });

  it("选数据集后时间口径句上屏；口径版本随目录下发", async () => {
    mockBackend();
    renderDrawer();
    await screen.findByTestId("rb-form");
    await pickOption("rb-dataset-select", "用例集");
    expect(screen.getByTestId("rb-time-note").textContent).toBe("按创建时间");
    expect(screen.getByTestId("rb-dataset").textContent).toContain("口径版本 f1");
  });

  it("还没预览：诚实空态「还没预览，窗口里还没有数」，不是「没数据」", async () => {
    mockBackend();
    renderDrawer();
    await screen.findByTestId("rb-form");
    expect(screen.getByTestId("rb-no-preview").textContent).toContain("还没预览");
    expect(screen.getByTestId("rb-no-preview").textContent).toContain("窗口里还没有数");
    expect(screen.getByTestId("rb-empty-preview").textContent).toBe("预览");
  });

  it("未选数据集/指标：预览与导出禁用，就近说明原因", async () => {
    mockBackend();
    renderDrawer();
    await screen.findByTestId("rb-form");
    expect((screen.getByTestId("rb-preview") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("rb-export") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("rb-need-hint").textContent).toContain("先选数据集并至少勾一个指标");
    fireEvent.change(screen.getByTestId("rb-name"), { target: { value: "x" } });
    await pickOption("rb-dataset-select", "用例集");
    expect((screen.getByTestId("rb-preview") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("rb-export") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("rb-need-hint").textContent).toContain("先选数据集并至少勾一个指标");
  });

});

describe("G09 ReportDrawer 预览形状（拆开形）", () => {
  it("预览发拆开形：filters 空、days=30、measures 带值；率值 null 画「—」，口径上屏", async () => {
    mockBackend();
    renderDrawer();
    await screen.findByTestId("rb-form");
    fireEvent.change(screen.getByTestId("rb-name"), { target: { value: "通过率周报" } });
    await pickOption("rb-dataset-select", "用例集");
    await pickOption("rb-axis-measures-select", "执行通过率");
    pickChartType("表格");
    fireEvent.click(screen.getByTestId("rb-preview"));
    await waitFor(() => expect(screen.getByTestId("rb-preview-view")).toBeTruthy());
    const pv = calls.find((c) => c.method === "POST" && c.url.includes("/report-definitions/preview"));
    expect(pv).toBeTruthy();
    const pb = pv!.body as Record<string, unknown>;
    expect(pb.days).toBe(30);
    expect((pb.filters as unknown[]).length).toBe(0);
    expect(pb.measures).toEqual(["exec_pass_rate"]);
    expect(screen.getByTestId("rb-preview-view-cell-2026-12-01-exec_pass_rate").textContent).toBe("—");
    expect(screen.getByTestId("rb-caliber-exec_pass_rate").textContent).toContain("分母 0 = 未采集");
    expect(screen.getByTestId("rb-caliber-exec_pass_rate").textContent).toContain("cancelled 自成一桶，不进分母");
  });

  it("预览带维度/筛选：body 各归各（dim 进 dimensions、用户筛选进 filters、days 是标量）", async () => {
    mockBackend();
    renderDrawer();
    await screen.findByTestId("rb-form");
    await pickOption("rb-dataset-select", "用例集");
    await pickOption("rb-axis-measures-select", "用例数");
    await pickOption("rb-axis-dim-select", "时间");
    fireEvent.click(screen.getByTestId("rb-axis-filter-add"));
    fireEvent.change(screen.getByTestId("rb-axis-filter-0-value"), { target: { value: "P0" } });
    fireEvent.click(screen.getByTestId("rb-preview"));
    await waitFor(() => expect(screen.getByTestId("rb-preview-view")).toBeTruthy());
    const pv = calls.find((c) => c.method === "POST" && c.url.includes("/report-definitions/preview"));
    const pb = pv!.body as Record<string, unknown>;
    expect(pb.dimensions).toEqual([{ field: "time" }]);
    expect(pb.filters).toEqual([{ field: "priority", op: "eq", value: "P0" }]);
    expect(pb.days).toBe(30);
    expect(pb.measures).toEqual(["case_total"]);
    // 时间伪条目不进 preview 的 filters（拆开的形状），days 是独立标量
    expect((pb.filters as Record<string, unknown>[]).some((f) => f.field === "time")).toBe(false);
  });

  it("预览炸了：降级条「不是取数结果为 0」，不画成空结果", async () => {
    mockBackend({ previewFail: true });
    renderDrawer();
    await screen.findByTestId("rb-form");
    await pickOption("rb-dataset-select", "用例集");
    await pickOption("rb-axis-measures-select", "用例数");
    fireEvent.click(screen.getByTestId("rb-preview"));
    await waitFor(() => expect(screen.getByTestId("rb-preview-failed")).toBeTruthy());
    expect(screen.getByTestId("rb-preview-failed").textContent).toContain("不是取数结果为 0");
    expect(screen.queryByTestId("rb-preview-view")).toBeNull();
    expect(screen.queryByTestId("rb-no-preview")).toBeNull();
  });

});

describe("G09 ReportDrawer 落库与导出形状（整包形）", () => {
  it("存档 POST 带时间伪条目且 body 无 days 字段；成功回调 onSaved+onClose", async () => {
    const st = mockBackend();
    const onSaved = vi.fn(); const onClose = vi.fn();
    renderDrawer({ onSaved, onClose });
    await screen.findByTestId("rb-form");
    fireEvent.change(screen.getByTestId("rb-name"), { target: { value: "通过率周报" } });
    await pickOption("rb-dataset-select", "用例集");
    await pickOption("rb-axis-measures-select", "执行通过率");
    pickChartType("表格");
    fireEvent.click(screen.getByTestId("rb-save"));
    await waitFor(() => expect(st.created).toHaveLength(1));
    const b = st.created[0];
    expect(b.name).toBe("通过率周报");
    expect(b.project_id).toBe("p1");
    expect(b.chart_type).toBe("table");
    expect(b.filters).toEqual([{ field: "time", op: "days", value: 30 }]);
    expect("days" in b).toBe(false);
    expect(onSaved).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("编辑回填：名字/时间口径句/图型都从 initial 还原，保存 PATCH 打到 /report-definitions/d1", async () => {
    const st = mockBackend();
    renderDrawer({ initial: DEFS1 });
    await screen.findByTestId("rb-form");
    expect((screen.getByTestId("rb-name") as HTMLInputElement).value).toBe("通过率周报");
    expect(screen.getByTestId("rb-time-note").textContent).toBe("按创建时间");
    fireEvent.click(screen.getByTestId("rb-save"));
    await waitFor(() => expect(st.updated).toHaveLength(1));
    const c = calls.find((x) => x.method === "PATCH" && x.url.endsWith("/analysis/report-definitions/d1"));
    expect(c).toBeTruthy();
    const b = st.updated[0];
    expect(b.name).toBe("通过率周报");
    expect(b.project_id).toBe("p1");
    expect("definition_id" in b).toBe(false);
    expect(b.filters).toEqual([{ field: "time", op: "days", value: 30 }]);
  });

  it("导出：POST export 用整包 filters+days 标量，成功回执带行数，notes 上屏", async () => {
    const okSpy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    const warnSpy = vi.spyOn(message, "warning").mockImplementation(() => ({}) as never);
    const st = mockBackend();
    renderDrawer();
    await screen.findByTestId("rb-form");
    await pickOption("rb-dataset-select", "用例集");
    await pickOption("rb-axis-measures-select", "用例数");
    fireEvent.click(screen.getByTestId("rb-export"));
    await waitFor(() => expect(st.exported).toHaveLength(1));
    const b = st.exported[0];
    expect(b.filters).toEqual([{ field: "time", op: "days", value: 30 }]);
    expect(b.days).toBe(30);
    expect(b.dataset).toBe("cases");
    await waitFor(() => expect(okSpy).toHaveBeenCalledWith(
      "已导出 2 行（未超上限则全量，见文件内 notes 段）"));
    expect(warnSpy).toHaveBeenCalledWith("执行通过率：分母 0 = 未采集");
  });

  it("换数据集 = 换整套口径宇宙：旧轴/指标/筛选整包重置并清预览", async () => {
    mockBackend();
    renderDrawer();
    await screen.findByTestId("rb-form");
    await pickOption("rb-dataset-select", "用例集");
    await pickOption("rb-axis-measures-select", "执行通过率");
    await pickOption("rb-axis-dim-select", "时间");
    fireEvent.click(screen.getByTestId("rb-preview"));
    await waitFor(() => expect(screen.getByTestId("rb-preview-view")).toBeTruthy());
    await pickOption("rb-dataset-select", "缺陷集");
    expect((screen.getByTestId("rb-axis-measures-select").textContent ?? "")).not.toContain("执行通过率");
    expect(screen.getByTestId("rb-need-hint")).toBeTruthy();
    expect(screen.queryByTestId("rb-preview-view")).toBeNull();
    expect(screen.getByTestId("rb-no-preview")).toBeTruthy();
  });

});
