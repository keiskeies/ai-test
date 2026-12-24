// D590 性能报告页的逐秒曲线（请求数 / 错误率 / 平均响应）+ P90 整场参考线。
//
// 为什么要新文件：echarts 只在这里按需注册（同 CompareCharts.tsx 的口径），报告页
// 本身不背这坨依赖。列表页那份是「两份报告叠同一根轴」，这里是「一份报告的三条
// 序列各自一张图」，轴与单位都不同，硬塞进一个组件会互相打架。
//
// 数据腿：perf_report detail 的 time_series（perf_run_sample 逐秒桶，**含空桶**）。
// 台账（gap-E :433）判明这份数据现成能喂四条曲线：每秒 RPS、每秒请求数、
// 每秒错误率、每秒平均响应。RPS 已由详情页的 RpsChart 柱图画着，本文件补后三条。
//
// 诚实口径（两条，都是台账点名的）：
// ① 没有采样 → 画「暂无每秒采样」，不画一条假平线；
// ② P90 那条线是**整场一个值**，不是逐秒值。逐秒百分位要库里存全部样本才画得出，
//    我们没有 ⇒ 画成水平参考线并在图注里写明「线是整场值」。台账 :421 明令：
//    这是 TP 自有增强，**不许写成「对齐 MS」**，也不许让人误读成逐秒 P90。
import { useEffect, useMemo, useRef } from "react";
import * as echarts from "echarts/core";
import { LineChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { tokensFor } from "../../theme";
import { useTheme } from "../../ui/themeMode";
import type { PerfReportPoint } from "../../api/perfReport";

echarts.use([LineChart, GridComponent, TooltipComponent, CanvasRenderer]);

/** 错误率 = (失败 + 异常) / 该秒请求数。分母 0 的桶画 null（断点）而不是 0%：
 *  「这一秒一个请求都没发」与「这一秒全部成功」是两句话，画成 0 就是撒谎。 */
function errorRate(p: PerfReportPoint): number | null {
  if (p.requests <= 0) return null;
  return ((p.failed + p.error) / p.requests) * 100;
}

/** 单位换算的口径都在调用方给死，本组件只画数不换算第二遍。 */
type Metric = "requests" | "error_rate" | "avg_ms";

function metricOf(p: PerfReportPoint, m: Metric): number | null {
  if (m === "requests") return p.requests;
  if (m === "avg_ms") return p.avg_ms;
  return errorRate(p);
}

/** 整场平均响应，给 P90 参考线做相对定位说明用（线本身由调用方传 p90_ms）。 */
function OneChart({ title, unit, points, metric, refLine, refNote, color, testId }: {
  title: string; unit: string; points: PerfReportPoint[]; metric: Metric;
  refLine?: number; refNote?: string; color: string; testId: string;
}) {
  const el = useRef<HTMLDivElement>(null);
  const mode = useTheme((s) => s.mode);
  const tp = tokensFor(mode);

  useEffect(() => {
    const node = el.current;
    if (!node) return undefined;
    const chart = echarts.init(node);
    const axis = points.map((p) => p.second);
    const data = points.map((p) => metricOf(p, metric));
    const series: object[] = [
      { name: title, type: "line", smooth: false, connectNulls: false,
        data, lineStyle: { color, width: 2 }, itemStyle: { color },
        areaStyle: { opacity: 0.08 }, symbol: "none" },
    ];
    // P90 参考线：整场一个常数，画成一条横跨全轴的水平线。
    // 用 markLine 而不是第二条 series —— 它不是一个随秒变化的量，
    // 塞进 series 会让人以为每个秒都有 P90（这正是台账 :421 要防的误读）。
    if (refLine !== undefined) {
      series[0] = {
        ...(series[0] as Record<string, unknown>),
        markLine: {
          symbol: "none", silent: true,
          // 参考线用 func.warning 不是 chart 色板：它是一条「警告性质的阈值」不是数据序列。
          lineStyle: { color: tp.func.warning, type: "dashed", width: 1.5 },
          label: { formatter: refNote ?? "", color: tp.text[3], fontSize: 11 },
          data: [{ yAxis: refLine }],
        },
      };
    }
    chart.setOption({
      textStyle: { fontFamily: tp.font },
      tooltip: { trigger: "axis" },
      grid: { left: 56, right: 16, top: 20, bottom: 24 },
      xAxis: {
        type: "category", data: axis.map((sec) => String(sec)),
        name: "秒", nameTextStyle: { color: tp.text[3], fontSize: 11 },
        axisLine: { lineStyle: { color: tp.split } }, axisTick: { show: false },
        axisLabel: { color: tp.text[3] },
      },
      yAxis: {
        type: "value", min: 0,
        axisLabel: { color: tp.text[3] },
        splitLine: { lineStyle: { color: tp.split } },
      },
      series,
    });
    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => { window.removeEventListener("resize", onResize); chart.dispose(); };
  }, [points, metric, refLine, refNote, color, tp, title, unit]);

  return (
    // minWidth:0 —— 本组件挂在 .perf-run-charts 的 display:grid 里。grid 子项默认
    // min-width:auto ⇒ 内容（echarts 画布）决定轨道最小宽：窗口放大再缩回时画布保留
    // 上次像素宽，整条网格被撑回旧宽，1024 下逐秒曲线卡横向溢出（真浏览器量到卡 832 /
    // scrollWidth 1234，而文档 scrollWidth 仍 1024）。给网格子项 minWidth:0 让轨道可缩，
    // chart.resize() 读到的 clientWidth 才是当前卡宽。
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 12, color: tp.text[3], marginBottom: 4 }}>
        {title}（{unit}）
      </div>
      <div ref={el} data-testid={testId} style={{ height: 180, width: "100%" }} />
    </div>
  );
}

/** 报告页的三条逐秒曲线。空采样由调用方挡在前面（见 RunCharts 的早退）。 */
export default function RunCharts({ points, p90Ms, avgMs }:
  { points: PerfReportPoint[]; p90Ms: number; avgMs: number }) {
  const mode = useTheme((s) => s.mode);
  const tp = tokensFor(mode);
  // 色板取 theme.ts 既有 Token（tp.chart），不另起一套；memo 化是为了 effect 依赖稳定。
  const palette = useMemo(() => tp.chart, [tp]);
  if (points.length === 0) {
    return (
      <div data-testid="perf-run-charts-empty" style={{ padding: 16, textAlign: "center" }}>
        <span style={{ color: tp.text[3] }}>暂无每秒采样</span>
      </div>
    );
  }
  return (
    <div data-testid="perf-run-charts" style={{ display: "grid", gap: 16 }}>
      <OneChart title="每秒请求数" unit="个" points={points} metric="requests"
        color={palette[0]} testId="perf-run-chart-requests" />
      <OneChart title="每秒错误率" unit="%" points={points} metric="error_rate"
        color={palette[2]} testId="perf-run-chart-error" />
      <OneChart title="每秒平均响应" unit="ms" points={points} metric="avg_ms"
        refLine={p90Ms} refNote={`P90 ${p90Ms.toFixed(1)} ms（整场值）`}
        color={palette[1]} testId="perf-run-chart-avg" />
      {/* 图注必须把「线是整场值」这件事说在图上，而不是只说在代码注释里 ——
          用户只看得见图。台账 :421 要求同时写清这是 TP 自有增强、不是 MS 的逐秒 P90。 */}
      <div data-testid="perf-run-chart-note" style={{ fontSize: 12, color: tp.text[3] }}>
        虚线是整场 P90（
        {p90Ms.toFixed(1)} ms），不是逐秒值；整场均值 {avgMs.toFixed(1)} ms。
        逐秒百分位需要逐秒存全部分位样本，本仓未落库，故以整场参考线呈现。
      </div>
    </div>
  );
}
