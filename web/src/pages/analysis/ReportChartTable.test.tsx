// G09 报表渲染分发（analysis/ReportChartTable.tsx）单测：此前零测试（债单 ①）。
//
// 手法照 CompareCharts.test.tsx：echarts 四入口 mock 在模块边界，钉 setOption 实参。
// 钉的是这一页最硬的几条诚实口径：
//  · fmtMeasure：率值 null → 「—」不画 0%（null 塌成 0 就是把「没测过」谎报成「测出 0%」）；
//    计数 0 是真零，画「0」不画「—」——两种零是两句话；
//  · 图表数值：率换算成百分数刻度，null 保持 null 断点（connectNulls=false）；
//  · 饼图：null 桶不进饼，多指标只画第一个且明说不装；
//  · 空数据行 = 查询结果不是取数失败（variant=filtered 的措辞逐字）；
//  · note 原样上屏，不改写不吞掉；口径元数据（分子/分母/空值/cancelled）逐条上屏。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

// antd 的 Table/Tooltip 在 jsdom 里要 matchMedia：先补桩再 import 页面。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

const h = vi.hoisted(() => {
  const setOption = vi.fn(); const resize = vi.fn(); const dispose = vi.fn();
  const chart = { setOption, resize, dispose };
  const init = vi.fn(() => chart);
  const use = vi.fn();
  return { setOption, resize, dispose, chart, init, use };
});

vi.mock("echarts/core", () => ({ use: h.use, init: h.init }));
vi.mock("echarts/charts", () => ({ LineChart: { __stub: "LineChart" },
  BarChart: { __stub: "BarChart" }, PieChart: { __stub: "PieChart" } }));
vi.mock("echarts/components", () => ({ GridComponent: { __stub: "Grid" },
  TooltipComponent: { __stub: "Tooltip" }, LegendComponent: { __stub: "Legend" } }));
vi.mock("echarts/renderers", () => ({ CanvasRenderer: { __stub: "CanvasRenderer" } }));

import ReportChartTable, { fmtMeasure } from "./ReportChartTable";
import type { CatalogMeasure, ReportDataOut } from "../../api/analysis";
import { tp } from "../../theme";

const RATE: CatalogMeasure = {
  key: "pass_rate", label: "通过率", kind: "rate",
  numerator_label: "通过用例数", denominator_label: "执行用例数",
  null_semantics: "无分母 = 未采集", cancelled_note: "cancelled 自成一桶",
};
const COUNT: CatalogMeasure = {
  key: "total", label: "总数", kind: "count",
  numerator_label: "—", denominator_label: "—",
  null_semantics: "无值 = 未采集", cancelled_note: "",
};

function data(over: Partial<ReportDataOut> = {}): ReportDataOut {
  return {
    project_id: "p1", definition_id: "d1", dataset: "case", x_field: "time", x_granularity: "day",
    measures: [RATE], rows: [], scanned: 0, days: 7, caliber_version: "v1", note: "",
    ...over,
  };
}

// 三行：第一行率值有数、第二行率值 null（未采集）+ 计数 0（真零）、第三行率值 0.8。
const ROWS = [
  { key: "r1", label: "12-01", values: { pass_rate: 0.923, total: 42 } },
  { key: "r2", label: "12-02", values: { pass_rate: null, total: 0 } },
  { key: "r3", label: "12-03", values: { pass_rate: 0.8, total: 7 } },
];

beforeEach(() => {
  cleanup();
  for (const f of [h.setOption, h.init, h.resize, h.dispose]) f.mockClear();
});

describe("fmtMeasure · 口径换算", () => {
  it("率值 null → 「—」；率值有数 → 一位小数百分数；计数原样（0 是真零）", () => {
    expect(fmtMeasure(RATE, null)).toBe("—");
    expect(fmtMeasure(RATE, 0.923)).toBe("92.3%");
    expect(fmtMeasure(RATE, 0.8)).toBe("80.0%");
    // 计数的 0 不是「没测过」，是测出来就是 0：画「0」不画「—」。
    expect(fmtMeasure(COUNT, 0)).toBe("0");
    expect(fmtMeasure(COUNT, 42)).toBe("42");
    expect(fmtMeasure(COUNT, null)).toBe("—");
  });
});

describe("ReportChartTable · 图表分发", () => {
  it("折线：每指标一条 series，率值换算百分数刻度，null 保持断点不连线", () => {
    render(<ReportChartTable data={data({ rows: ROWS })} chartType="line" testId="rpt" />);
    expect(screen.getByTestId("rpt")).toBeTruthy();
    expect(screen.getByTestId("rb-chart")).toBeTruthy();
    expect(h.setOption).toHaveBeenCalledTimes(1);
    const opt = h.setOption.mock.calls[0][0];
    expect(opt.xAxis.data).toEqual(["12-01", "12-02", "12-03"]);
    const s = opt.series[0];
    expect(s.name).toBe("通过率");
    expect(s.type).toBe("line");
    expect(s.connectNulls).toBe(false);
    // 0.923→92.3、null→null（不断点连线）、0.8→80：换算只此一处。
    expect(s.data).toEqual([92.3, null, 80]);
    expect(opt.color).toBe(tp.chart);
  });

  it("柱状：同一套数值，series 类型换成 bar", () => {
    render(<ReportChartTable data={data({ rows: ROWS })} chartType="bar" testId="rpt" />);
    expect(screen.getByTestId("rb-chart")).toBeTruthy();
    const s = h.setOption.mock.calls[0][0].series[0];
    expect(s.type).toBe("bar");
    expect(s.data).toEqual([92.3, null, 80]);
  });

  it("饼图：只画第一个指标，null 桶不进饼（「未采集」画成扇区就是假数据）", () => {
    render(<ReportChartTable data={data({ rows: ROWS })} chartType="pie" testId="rpt" />);
    expect(screen.getByTestId("rb-pie")).toBeTruthy();
    const s = h.setOption.mock.calls[0][0].series[0];
    expect(s.type).toBe("pie");
    // 第二行 pass_rate=null 被滤掉：饼里只有两行有数的。
    expect(s.data).toEqual([
      { name: "12-01", value: 92.3 },
      { name: "12-03", value: 80 },
    ]);
    expect(h.setOption.mock.calls[0][0].tooltip.trigger).toBe("item");
  });

  it("多指标 + 饼：明说只画第一个，不装能画多列", () => {
    render(<ReportChartTable data={data({ rows: ROWS, measures: [RATE, COUNT] })}
      chartType="pie" testId="rpt" />);
    expect(screen.getByTestId("rpt-pie-first-only").textContent)
      .toBe("饼图只画第一个指标「通过率」；其余指标见表格/换图型");
  });

  it("表格：单元格 testid 逐行逐指标，率值/计数/空值各按 fmtMeasure 上屏", () => {
    render(<ReportChartTable data={data({ rows: ROWS, measures: [RATE, COUNT] })}
      chartType="table" testId="rpt" />);
    expect(screen.getByTestId("rpt-table")).toBeTruthy();
    // x_field=time → 首列表头是「时间」，不是「分组」。
    expect(screen.getByText("时间")).toBeTruthy();
    expect(screen.getByTestId("rpt-cell-r1-pass_rate").textContent).toBe("92.3%");
    expect(screen.getByTestId("rpt-cell-r2-pass_rate").textContent).toBe("—");
    expect(screen.getByTestId("rpt-cell-r3-pass_rate").textContent).toBe("80.0%");
    expect(screen.getByTestId("rpt-cell-r1-total").textContent).toBe("42");
    expect(screen.getByTestId("rpt-cell-r2-total").textContent).toBe("0");
    expect(screen.getByTestId("rpt-cell-r3-total").textContent).toBe("7");
  });

  it("空数据行：措辞是「查询结果不是取数失败」，不画任何图表", () => {
    render(<ReportChartTable data={data({ rows: [] })} chartType="line" testId="rpt" />);
    expect(screen.getByTestId("rpt-empty").textContent)
      .toContain("窗口内没有数据行（这是查询结果，不是取数失败）");
    expect(screen.queryByTestId("rb-chart")).toBeNull();
    expect(screen.queryByTestId("rb-pie")).toBeNull();
    expect(screen.queryByTestId("rpt-table")).toBeNull();
    expect(h.setOption).not.toHaveBeenCalled();
  });

  it("note 原样上屏；无 note 不画说明条", () => {
    const note = "部分指标因缺内容权限未出数";
    const { unmount } = render(<ReportChartTable data={data({ rows: ROWS, note })}
      chartType="line" testId="rpt" />);
    expect(screen.getByTestId("rpt-note").textContent).toBe(note);
    unmount();
    render(<ReportChartTable data={data({ rows: ROWS })} chartType="line" testId="rpt" />);
    expect(screen.queryByTestId("rpt-note")).toBeNull();
  });

  it("口径元数据逐条上屏：分子/分母/空值/cancelled 不进 tooltip 藏起来", () => {
    render(<ReportChartTable data={data({ rows: ROWS, measures: [RATE, COUNT] })}
      chartType="table" testId="rpt" />);
    expect(screen.getByTestId("rb-caliber")).toBeTruthy();
    expect(screen.getByTestId("rb-caliber-pass_rate").textContent).toContain("分子：通过用例数");
    expect(screen.getByTestId("rb-caliber-pass_rate").textContent).toContain("分母：执行用例数");
    expect(screen.getByTestId("rb-caliber-pass_rate").textContent).toContain("空值：无分母 = 未采集");
    expect(screen.getByTestId("rb-caliber-pass_rate").textContent).toContain("cancelled：cancelled 自成一桶");
    // 计数指标没有分母句，Tag 也分「率值/计数」。
    expect(screen.getByTestId("rb-caliber-total").textContent).toContain("分子：—");
    expect(screen.getByTestId("rb-caliber-total").textContent).not.toContain("分母：");
    expect(screen.getByText("率值")).toBeTruthy();
    expect(screen.getByText("计数")).toBeTruthy();
  });
});
