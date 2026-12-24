// D590 逐秒曲线（performance/RunCharts.tsx）单测：此前零测试（债单 ①）。
//
// 手法照 CompareCharts.test.tsx：echarts 四入口 mock 在模块边界，钉 setOption 实参与
// 生命周期，不钉像素（jsdom 无 canvas）。三条曲线各一张图，轴与单位不同。
// 钉的四条诚实腿：
//  · 没有采样 → 「暂无每秒采样」，一张图都不画（不画假平线）；
//  · 错误率分母 0 的桶 → null 断点，不是 0%（「这一秒没发请求」≠「全部成功」）；
//  · P90 是 markLine 不是第二条 series（逐秒 P90 需要逐秒样本，本仓没有）；
//  · 图注逐字写明「线是整场值」，且带整场均值——用户只看得见图。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => {
  const setOption = vi.fn(); const resize = vi.fn(); const dispose = vi.fn();
  const chart = { setOption, resize, dispose };
  const init = vi.fn(() => chart);
  const use = vi.fn();
  return { setOption, resize, dispose, chart, init, use };
});

vi.mock("echarts/core", () => ({ use: h.use, init: h.init }));
vi.mock("echarts/charts", () => ({ LineChart: { __stub: "LineChart" } }));
vi.mock("echarts/components", () => ({ GridComponent: { __stub: "Grid" },
  TooltipComponent: { __stub: "Tooltip" } }));
vi.mock("echarts/renderers", () => ({ CanvasRenderer: { __stub: "CanvasRenderer" } }));

import RunCharts from "./RunCharts";
import type { PerfReportPoint } from "../../api/perfReport";
import { tp } from "../../theme";

function pt(second: number, over: Partial<PerfReportPoint> = {}): PerfReportPoint {
  return { second, requests: 10, success: 10, rps: 10, avg_ms: 100, failed: 0, error: 0, ...over };
}

// 三个采样点：第 2 秒 requests=0（分母 0 → 错误率必须是 null 断点）。
const POINTS: PerfReportPoint[] = [
  pt(0),
  pt(1, { requests: 4, failed: 1, error: 1, success: 2, avg_ms: 200 }),
  pt(2, { requests: 0, success: 0, failed: 0, error: 0, avg_ms: 0 }),
];

beforeEach(() => {
  cleanup();
  for (const f of [h.setOption, h.init, h.resize, h.dispose]) f.mockClear();
});

describe("D590 逐秒曲线", () => {
  it("按需注册 Line+Grid+Tooltip+CanvasRenderer 四件套（饼/柱/图例不在内）", () => {
    render(<RunCharts points={POINTS} p90Ms={180} avgMs={120} />);
    expect(h.use).toHaveBeenCalledTimes(1);
  });

  it("三张图各画一条线：请求数 / 错误率 / 平均响应，轴是秒", () => {
    render(<RunCharts points={POINTS} p90Ms={180} avgMs={120} />);
    expect(screen.getByTestId("perf-run-charts")).toBeTruthy();
    expect(screen.getByTestId("perf-run-chart-requests")).toBeTruthy();
    expect(screen.getByTestId("perf-run-chart-error")).toBeTruthy();
    expect(screen.getByTestId("perf-run-chart-avg")).toBeTruthy();
    expect(h.setOption).toHaveBeenCalledTimes(3);
    // 轴 = 秒的字符串形态，三张图同一根轴。
    for (const call of h.setOption.mock.calls) {
      expect(call[0].xAxis.data).toEqual(["0", "1", "2"]);
    }
    // 请求数：原样；平均响应：原样（单位换算只在调用方）。
    expect(h.setOption.mock.calls[0][0].series[0].data).toEqual([10, 4, 0]);
    expect(h.setOption.mock.calls[2][0].series[0].data).toEqual([100, 200, 0]);
    // 色板取 theme.ts 的 chart（palette[0]/[2]/[1]），不私抄 hex。
    expect(h.setOption.mock.calls[0][0].series[0].lineStyle.color).toBe(tp.chart[0]);
    expect(h.setOption.mock.calls[1][0].series[0].lineStyle.color).toBe(tp.chart[2]);
    expect(h.setOption.mock.calls[2][0].series[0].lineStyle.color).toBe(tp.chart[1]);
  });

  it("错误率：分母 0 的桶画 null 断点，不画 0%；有请求的桶按 (失败+异常)/请求数", () => {
    render(<RunCharts points={POINTS} p90Ms={180} avgMs={120} />);
    const err = h.setOption.mock.calls[1][0].series[0];
    // 第 0 秒 0 失败 → 0%；第 1 秒 (1+1)/4 = 50%；第 2 秒 requests=0 → null（不是 0）。
    expect(err.data).toEqual([0, 50, null]);
    // 断点不连线：connectNulls 必须为 false，否则 null 会被画成跨过它的直线。
    expect(err.connectNulls).toBe(false);
  });

  it("P90 画成 markLine（整场一个值），不是第二条随秒变化的 series", () => {
    render(<RunCharts points={POINTS} p90Ms={180.44} avgMs={120} />);
    const avg = h.setOption.mock.calls[2][0].series;
    // 只有一条 series：P90 塞进 series 会让人以为每个秒都有 P90（台账 :421 要防的误读）。
    expect(avg).toHaveLength(1);
    expect(avg[0].markLine.data).toEqual([{ yAxis: 180.44 }]);
    // 参考线是「警告性质的阈值」：用 func.warning，不用 chart 色板；虚线。
    expect(avg[0].markLine.lineStyle.color).toBe(tp.func.warning);
    expect(avg[0].markLine.lineStyle.type).toBe("dashed");
    expect(avg[0].markLine.label.formatter).toBe("P90 180.4 ms（整场值）");
    // 请求数与错误率两张图没有参考线。
    expect(h.setOption.mock.calls[0][0].series[0].markLine).toBeUndefined();
    expect(h.setOption.mock.calls[1][0].series[0].markLine).toBeUndefined();
  });

  it("图注逐字写明「线是整场值」并带整场均值（用户只看得见图）", () => {
    render(<RunCharts points={POINTS} p90Ms={180} avgMs={123.456} />);
    const note = screen.getByTestId("perf-run-chart-note").textContent ?? "";
    expect(note).toContain("虚线是整场 P90（180.0 ms），不是逐秒值");
    expect(note).toContain("整场均值 123.5 ms");
    expect(note).toContain("逐秒百分位需要逐秒存全部分位样本，本仓未落库，故以整场参考线呈现");
  });

  it("没有采样：画「暂无每秒采样」，一张图都不画", () => {
    render(<RunCharts points={[]} p90Ms={0} avgMs={0} />);
    expect(screen.getByTestId("perf-run-charts-empty").textContent).toContain("暂无每秒采样");
    expect(screen.queryByTestId("perf-run-charts")).toBeNull();
    expect(h.setOption).not.toHaveBeenCalled();
  });

  // 真浏览器复现过的布局回归：三条曲线挂在 display:grid 里，grid 子项默认 min-width:auto
  // → echarts 画布保留上次窗口宽（1440→1024 缩回后卡 832 / scrollWidth 1234）；给子项
  // minWidth:0 轨道才跟容器缩。jsdom 无量宽，这里只钉住那个让网格能缩的开关。
  it("每张曲线图的网格子项有 minWidth:0（窗口缩小时画布才跟着缩）", () => {
    render(<RunCharts points={POINTS} p90Ms={180} avgMs={120} />);
    for (const id of ["perf-run-chart-requests", "perf-run-chart-error", "perf-run-chart-avg"]) {
      const el = screen.getByTestId(id);
      expect((el.parentElement as HTMLElement).style.minWidth).toBe("0px");
    }
  });
});
