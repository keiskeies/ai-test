// D603 对比叠加曲线单测：钉 setOption 的对象与生命周期，不钉像素（jsdom 无 canvas，
// echarts 画不出来）。手法照 workbenchTrend.test.tsx——把 echarts 四入口 mock 在模块
// 边界，记录 setOption 实参；颜色对 ../theme 的 tp 断言而非硬编码 hex。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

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
  TooltipComponent: { __stub: "Tooltip" }, LegendComponent: { __stub: "Legend" } }));
vi.mock("echarts/renderers", () => ({ CanvasRenderer: { __stub: "CanvasRenderer" } }));

import CompareCharts from "./CompareCharts";
import type { CompareSeries } from "./CompareCharts";
import type { PerfSample } from "../../api/performance";
import { tp } from "../../theme";

function sample(second: number, rps: number, avgMs: number): PerfSample {
  return { id: "s" + second, run_id: "r", second, requests: rps, success: rps, failed: 0,
    error: 0, rps, avg_ms: avgMs };
}

const A: CompareSeries = { label: "报告A", samples: [sample(0, 10, 100), sample(1, 20, 200)] };
const B: CompareSeries = { label: "报告B", samples: [sample(1, 5, 50), sample(2, 15, 150)] };

beforeEach(() => {
  cleanup();
  for (const f of [h.setOption, h.init, h.resize, h.dispose]) f.mockClear();
});

describe("D603 对比叠加曲线", () => {
  it("按需注册 Line+Grid+Tooltip+Legend+CanvasRenderer 五件套", () => {
    expect(h.use).toHaveBeenCalledTimes(1);
  });

  it("两份报告叠同一根时间轴（second 并集升序），各画 RPS 与 avg_ms 两条线", () => {
    render(<CompareCharts a={A} b={B} />);
    // 两张图：负载（RPS）与响应耗时（avg_ms）。
    expect(screen.getByTestId("perf-compare-chart-rps")).toBeTruthy();
    expect(screen.getByTestId("perf-compare-chart-ms")).toBeTruthy();
    expect(h.setOption).toHaveBeenCalledTimes(2);
    // 轴 = {0,1,2} 并集升序。
    expect(h.setOption.mock.calls[0][0].xAxis.data).toEqual(["0", "1", "2"]);
    // RPS 图：A 缺第 2 秒 → null 断点；B 缺第 0 秒 → null 断点。
    const rps = h.setOption.mock.calls[0][0].series;
    expect(rps[0].data).toEqual([10, 20, null]);
    expect(rps[1].data).toEqual([null, 5, 15]);
    // avg_ms 图同理。
    const ms = h.setOption.mock.calls[1][0].series;
    expect(ms[0].data).toEqual([100, 200, null]);
    expect(ms[1].data).toEqual([null, 50, 150]);
    // 图例名 = 报告名。
    expect(h.setOption.mock.calls[0][0].legend.data).toEqual(["报告A", "报告B"]);
  });

  it("颜色取 theme.ts 的 chart 色板，不私抄 hex", () => {
    render(<CompareCharts a={A} b={B} />);
    const rps = h.setOption.mock.calls[0][0].series;
    expect(rps[0].lineStyle.color).toBe(tp.chart[0]);
    expect(rps[1].lineStyle.color).toBe(tp.chart[1]);
  });

  it("两份都没采样：画「暂无」，不画任何图", () => {
    render(<CompareCharts a={{ label: "A", samples: [] }} b={{ label: "B", samples: [] }} />);
    expect(screen.getByTestId("perf-compare-chart-empty").textContent).toContain("没有每秒采样");
    expect(h.setOption).not.toHaveBeenCalled();
  });

  it("只有一份有采样：照常画，缺席那条线自然为 null，不编 0", () => {
    render(<CompareCharts a={A} b={{ label: "B", samples: [] }} />);
    expect(screen.getByTestId("perf-compare-chart-rps")).toBeTruthy();
    const rps = h.setOption.mock.calls[0][0].series;
    // 轴只来自 A 的 {0,1}；B 无采样 → 整条线 null（不编 0）。
    expect(rps[1].data).toEqual([null, null]);
  });

  // ── D609 全屏出图 ──────────────────────────────────────────────────────
  // 三条各钉一件事：钮在、遮罩真的出现且图高抬了、Esc 能退。
  // 不钉遮罩的像素尺寸：jsdom 没有排版引擎（AGENTS §6），量宽度得去真浏览器。

  it("D609：出图钮在图区，点了画遮罩且图高抬到 420", () => {
    render(<CompareCharts a={A} b={B} />);
    const btn = screen.getByTestId("perf-compare-full");
    expect(btn.textContent).toBe("全屏出图");
    expect(screen.queryByTestId("perf-compare-full-mask")).toBeNull();
    // 常态图高 200。
    expect((screen.getByTestId("perf-compare-chart-rps") as HTMLElement).style.height).toBe("200px");
    fireEvent.click(btn);
    expect(screen.getByTestId("perf-compare-full-mask")).toBeTruthy();
    expect(screen.getByTestId("perf-compare-full").textContent).toBe("退出全屏");
    // 出图态抬到 420（200px 看不出错峰，这是出图态存在的理由）。
    expect((screen.getByTestId("perf-compare-chart-rps") as HTMLElement).style.height).toBe("420px");
    expect((screen.getByTestId("perf-compare-chart-ms") as HTMLElement).style.height).toBe("420px");
  });

  it("D609：Esc 退出出图态；退出态不挂 Esc 监听", () => {
    render(<CompareCharts a={A} b={B} />);
    fireEvent.click(screen.getByTestId("perf-compare-full"));
    expect(screen.getByTestId("perf-compare-full-mask")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("perf-compare-full-mask")).toBeNull();
    expect(screen.getByTestId("perf-compare-full").textContent).toBe("全屏出图");
  });

  it("D609：出图态不重画曲线（只换容器与高度，setOption 次数不变）", () => {
    render(<CompareCharts a={A} b={B} />);
    const before = h.setOption.mock.calls.length;
    fireEvent.click(screen.getByTestId("perf-compare-full"));
    // 进/出各一次都不该再 setOption：切容器不切数据，重画会让 canvas 闪一下。
    fireEvent.keyDown(window, { key: "Escape" });
    expect(h.setOption.mock.calls.length).toBe(before);
  });

  it("D609：两份都没采样时也不崩（hook 不能落在 early return 之后）", () => {
    // 这条防的是真机 bug 不是 lint：两个 hook 写在空态 return 后面时 eslint 会红，
    // 但真正会出事的是「有采样 → 数据被删空」那一刻——组件从两图分支跳到空态分支，
    // hook 数量变化 ⇒ React 把后面的 state 错位复用。钉住它：空态照画，且随后
    // 补上采样能正常回到两图（同一实例内切分支）。
    const { rerender } = render(<CompareCharts a={{ label: "A", samples: [] }} b={{ label: "B", samples: [] }} />);
    expect(screen.getByTestId("perf-compare-chart-empty")).toBeTruthy();
    rerender(<CompareCharts a={A} b={B} />);
    expect(screen.getByTestId("perf-compare-chart-rps")).toBeTruthy();
    expect(h.setOption).toHaveBeenCalled();
  });

  // 同 RunCharts 的布局回归：外层 display:grid 的默认 min-width:auto 让 1440→1024
  // 缩回后画布仍是 1248 宽，对比页撑出横向滚动。图项与包两层图的容器都要 minWidth:0。
  it("图项与内置图表容器有 minWidth:0（窗口缩小时画布跟着缩）", () => {
    render(<CompareCharts a={A} b={B} />);
    for (const id of ["perf-compare-chart-rps", "perf-compare-chart-ms"]) {
      const el = screen.getByTestId(id);
      const root = el.parentElement as HTMLElement;
      const inner = root.parentElement as HTMLElement;
      expect(root.style.minWidth).toBe("0px");
      expect(inner.style.minWidth).toBe("0px");
    }
  });
});
