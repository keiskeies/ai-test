// 用例趋势图（pages/analysisTrendChart.tsx）的单测。jsdom + echarts 四入口 mock。
//
// 图在 jsdom 里没有 canvas，像素断不了——按 analysis.test.tsx / workbenchTrend.test.tsx 同法
// 把 echarts 四个入口 mock 在模块边界，钉 setOption 的入参形状。钉五件容易悄悄退化的事：
//   ① xAxis.data = points.map(p => p.date.slice(5))——轴上放 MM-DD，不放完整 YYYY-MM-DD
//      （「轴上放不进完整日期」是源码注释明写的约束，slice(5) 砍掉前 5 位年份）；
//   ② legend.data = [新建, 变更]（两条序列的名字，改一个字就红）；
//   ③ 两条 series 都 connectNulls:false——「缺一天」不能画成「连过去的直线」（断点语义）；
//   ④ 「变更」序列是虚线（lineStyle.type === dashed），与「新建」的实线区分；
//   ⑤ 卸载时 dispose（图实例不泄漏）+ 移除 resize 监听。
// 【不证明什么】echarts 真渲染的像素、暗色 token 的具体色值（theme.tokens.test.ts 的地盘）；
// 这里只钉本组件喂给 echarts 的 option 形状与生命周期。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

const h = vi.hoisted(() => {
  const setOption = vi.fn(); const resize = vi.fn(); const dispose = vi.fn();
  const chart = { setOption, resize, dispose };
  return { setOption, resize, dispose, chart, init: vi.fn(() => chart), use: vi.fn() };
});
vi.mock("echarts/core", () => ({ use: h.use, init: h.init }));
vi.mock("echarts/charts", () => ({ LineChart: { __stub: "LineChart" } }));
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

import AnalysisTrendChart from "./analysisTrendChart";
import type { CaseTrendPoint } from "../api/analysis";

const POINTS: CaseTrendPoint[] = [
  { date: "2026-12-01", created: 3, changed: 1 },
  { date: "2026-12-02", created: 0, changed: 2 },
  { date: "2026-12-03", created: 5, changed: 0 },
];

beforeEach(() => {
  h.setOption.mockReset();
  h.init.mockReset(); h.init.mockReturnValue(h.chart);
  h.dispose.mockReset(); h.resize.mockReset();
});
afterEach(() => cleanup());

function option(): Record<string, unknown> {
  return h.setOption.mock.calls[0][0] as Record<string, unknown>;
}

describe("analysisTrendChart：echarts option 形状", () => {
  it("挂载即 echarts.init + setOption 一次", () => {
    render(<AnalysisTrendChart points={POINTS} />);
    expect(h.init).toHaveBeenCalledTimes(1);
    expect(h.setOption).toHaveBeenCalledTimes(1);
  });

  it("xAxis.data = date.slice(5)（MM-DD，砍掉年份前缀）", () => {
    render(<AnalysisTrendChart points={POINTS} />);
    const opt = option();
    const xAxis = opt.xAxis as { data: string[] };
    expect(xAxis.data).toEqual(["12-01", "12-02", "12-03"]);
    expect(xAxis.data).not.toContain("2026-12-01");
  });

  it("legend.data = [新建, 变更]（两条序列名）", () => {
    render(<AnalysisTrendChart points={POINTS} />);
    const legend = option().legend as { data: string[] };
    expect(legend.data).toEqual(["新建", "变更"]);
  });

  it("两条 series 都 connectNulls:false（断点不连线）", () => {
    render(<AnalysisTrendChart points={POINTS} />);
    const series = option().series as { name: string; connectNulls: boolean }[];
    expect(series.length).toBe(2);
    for (const s of series) expect(s.connectNulls).toBe(false);
  });

  it("变更序列是虚线（dashed），新建是实线", () => {
    render(<AnalysisTrendChart points={POINTS} />);
    const series = option().series as { name: string; lineStyle: { type?: string } }[];
    const changed = series.find((s) => s.name === "变更");
    const created = series.find((s) => s.name === "新建");
    expect(changed?.lineStyle.type).toBe("dashed");
    expect(created?.lineStyle.type).not.toBe("dashed");
  });

  it("series.data 来自 points 的 created / changed", () => {
    render(<AnalysisTrendChart points={POINTS} />);
    const series = option().series as { name: string; data: number[] }[];
    expect(series.find((s) => s.name === "新建")?.data).toEqual([3, 0, 5]);
    expect(series.find((s) => s.name === "变更")?.data).toEqual([1, 2, 0]);
  });
});

describe("analysisTrendChart：生命周期", () => {
  it("卸载时 dispose 图实例（不泄漏）", () => {
    const { unmount: u } = render(<AnalysisTrendChart points={POINTS} />);
    expect(h.dispose).not.toHaveBeenCalled();
    u();
    expect(h.dispose).toHaveBeenCalledTimes(1);
  });

  it("挂载注册 resize 监听，卸载移除", () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");
    const { unmount: u } = render(<AnalysisTrendChart points={POINTS} />);
    expect(addSpy).toHaveBeenCalledWith("resize", expect.any(Function));
    u();
    expect(removeSpy).toHaveBeenCalledWith("resize", expect.any(Function));
    addSpy.mockRestore(); removeSpy.mockRestore();
  });
});

describe("analysisTrendChart：testid 锚点", () => {
  it("渲染 an-trend-chart 锚点", () => {
    const { container } = render(<AnalysisTrendChart points={POINTS} />);
    expect(container.querySelector('[data-testid="an-trend-chart"]')).not.toBeNull();
  });
});