// 项目统计图表（0129/0131）：ECharts 按需注册（Bar/Line/Pie + Grid/Tooltip/Legend + CanvasRenderer）。
// 依赖策略照 analysisTrendChart.tsx / ReportChartTable.tsx：echarts/core 按需注册，不进首屏 main chunk。
// 导出 JPG/PNG 复用 ECharts 实例的 getDataURL（不引新依赖）；导出的是「当前图表位图」，
// 表格数据导出在页面另行说明（不假装能截全页）。
import { useEffect, useRef } from "react";
import * as echarts from "echarts/core";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import { GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { tp, tpv } from "../../theme";

echarts.use([BarChart, LineChart, PieChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

export type ChartInstance = ReturnType<typeof echarts.init>;

export default function ProjectStatChart({
  option, testId, onReady, height = 300,
}: {
  option: Record<string, unknown>;
  testId: string;
  onReady?: (chart: ChartInstance | null) => void;
  height?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ChartInstance | null>(null);
  const readyRef = useRef(onReady);
  readyRef.current = onReady;

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const chart = echarts.init(el);
    chartRef.current = chart;
    readyRef.current?.(chart);
    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      chart.dispose();
      chartRef.current = null;
      readyRef.current?.(null);
    };
  }, []);

  useEffect(() => {
    chartRef.current?.setOption(option, true);
  }, [option]);

  return <div ref={ref} data-testid={testId}
    style={{ height, width: "100%", background: tpv.bg.container }} />;
}

/** 把当前图表导出为 PNG/JPG（ECharts getDataURL 的 canvas 位图；白底，避免深色主题透明底）。 */
export function downloadChartImage(
  chart: ChartInstance, type: "png" | "jpeg", filename: string,
): boolean {
  const url = chart.getDataURL?.({
    type, pixelRatio: 2, backgroundColor: tp.exportCanvasBg,
  });
  if (!url) return false;
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  return true;
}
