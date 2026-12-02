// 用例趋势（D343 / A2）：created 与 changed 两条序列（ECharts，按需注册）。
// 依赖策略同 workbenchTrend.tsx——`echarts/core` 按需注册（Line + Grid + Tooltip +
// Legend），不引全量包；空窗口由调用方画 Empty，这里只保证拿到数据时断点不连线
// （connectNulls=false：「缺一天」不能画成「连过去的直线」）。
import { useEffect, useRef } from "react";
import * as echarts from "echarts/core";
import { LineChart } from "echarts/charts";
import { GridComponent, TooltipComponent, LegendComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { tokensFor } from "../theme";
import { useTheme } from "../ui/themeMode";
import type { CaseTrendPoint } from "../api/analysis";

echarts.use([LineChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

export default function AnalysisTrendChart({ points }: { points: CaseTrendPoint[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const mode = useTheme((s) => s.mode);
  const tp = tokensFor(mode);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const chart = echarts.init(el);
    chart.setOption({
      grid: { left: 44, right: 16, top: 40, bottom: 24 },
      legend: { data: ["新建", "变更"], textStyle: { color: tp.text[3] } },
      tooltip: { trigger: "axis" },
      xAxis: {
        type: "category",
        data: points.map((p) => p.date.slice(5)),  // MM-DD，轴上放不进完整日期
        axisLine: { lineStyle: { color: tp.split } },
        axisTick: { show: false },
        axisLabel: { color: tp.text[3] },
      },
      yAxis: {
        type: "value", minInterval: 1,
        axisLabel: { color: tp.text[3] },
        splitLine: { lineStyle: { color: tp.split } },
      },
      series: [
        {
          name: "新建", type: "line", smooth: true, connectNulls: false,
          data: points.map((p) => p.created),
          lineStyle: { color: tp.primary[500], width: 2 },
          itemStyle: { color: tp.primary[500] },
        },
        {
          name: "变更", type: "line", smooth: true, connectNulls: false,
          data: points.map((p) => p.changed),
          lineStyle: { color: tp.func.warning, width: 2, type: "dashed" },
          itemStyle: { color: tp.func.warning },
        },
      ],
    });
    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => { window.removeEventListener("resize", onResize); chart.dispose(); };
  }, [points, tp]);

  return <div ref={ref} data-testid="an-trend-chart" style={{ height: 260, width: "100%" }} />;
}
