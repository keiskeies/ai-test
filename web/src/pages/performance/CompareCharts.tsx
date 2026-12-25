// D603 性能报告对比的叠加曲线（负载 RPS + 响应耗时 avg_ms）。
//
// 为什么单独一个文件、单独 lazy 进：echarts 只在这里按需注册（echarts/core +
// LineChart + Grid + Tooltip + Legend + CanvasRenderer），不引全量包；列表页本身
// 不背这坨依赖——只有勾满两份、点开对比弹窗才付这份成本（同 workbenchTrend /
// analysis/ReportChartTable 的口径）。
//
// 数据腿：perfApi.report 已经带 samples（perf_run_sample 逐秒桶，含空桶），
// 这里只做「把两份报告的 samples 叠到同一根时间轴」，不重算、不补数。
// 颜色取 theme.ts 的 chart 色板（tokensFor(mode).chart），不另起一套：echarts 把色
// 画进 canvas 不认 CSS 变量，必须给具体值，并把 mode 放进依赖，切主题时旧图重画。
//
// 诚实口径：两份报告都没采样 → 画「暂无每秒采样」，不画一条假平线；只有一份有采样
// → 照常画，没有的那条线自然缺席（不编 0）。
// D609：补「全屏出图」出图态。用 Fixed 遮罩自己盖一层，**不动满高链**（fillHeight 契约  // 读的是 styles.css 文本，这里不加选择器就不触发它）；也不调 Fullscreen API——那要用户  // 手势且被浏览器策略卡，页内出图态更可控，且 jsdom 里可测。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as echarts from "echarts/core";
import { LineChart } from "echarts/charts";
import { GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { Button, Card } from "antd";
import { tokensFor } from "../../theme";
import { useTheme } from "../../ui/themeMode";
import { observeChartResize } from "../../ui/chartResize";
import type { PerfSample } from "../../api/performance";

echarts.use([LineChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

export interface CompareSeries {
  /** 图例名：用报告名（自有名优先，调用方已回落 case_name）。 */
  label: string;
  samples: PerfSample[];
}

/** 一条线要画的值：i===0 取 RPS（负载），i===1 取 avg_ms（响应耗时）。 */
type Metric = "rps" | "avg_ms";

/** 两份报告的采样按 second 对齐成一根时间轴（并集，升序）。空桶也在轴上——
 *  0 请求也要画得出来，与详情页 RpsChart「含空桶」同一口径。 */
function unionSeconds(a: PerfSample[], b: PerfSample[]): number[] {
  const set = new Set<number>();
  for (const s of a) set.add(s.second);
  for (const s of b) set.add(s.second);
  return [...set].sort((x, y) => x - y);
}

/** 一条线：按 second 建索引，轴上没有的秒是 null（断点，不连线）。 */
function seriesFor(samples: PerfSample[], axis: number[], metric: Metric): Array<number | null> {
  const bySecond = new Map<number, number>();
  for (const s of samples) bySecond.set(s.second, s[metric]);
  return axis.map((sec) => (bySecond.has(sec) ? bySecond.get(sec)! : null));
}

function OneChart({ title, unit, a, b, metric, palette, testId, height }: {
  title: string; unit: string; a: CompareSeries; b: CompareSeries; metric: Metric;
  palette: string[]; testId: string;
  /** D609 出图态图高：常态 200、全屏 420。写死数值不写百分比——遮罩是 Fixed 定位、
   *  内部没有满高链，百分比高度会算成 0。 */
  height: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const mode = useTheme((s) => s.mode);
  const tp = tokensFor(mode);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const axis = unionSeconds(a.samples, b.samples);
    const chart = echarts.init(el);
    chart.setOption({
      textStyle: { fontFamily: tp.font },
      legend: { data: [a.label, b.label], textStyle: { color: tp.text[3] } },
      tooltip: { trigger: "axis" },
      grid: { left: 48, right: 16, top: 34, bottom: 24 },
      xAxis: {
        type: "category", data: axis.map((sec) => String(sec)),
        axisLine: { lineStyle: { color: tp.split } },
        axisTick: { show: false },
        axisLabel: { color: tp.text[3] },
      },
      yAxis: {
        type: "value", min: 0,
        axisLabel: { color: tp.text[3] },
        splitLine: { lineStyle: { color: tp.split } },
      },
      series: [
        { name: a.label, type: "line", smooth: false, connectNulls: false,
          data: seriesFor(a.samples, axis, metric),
          lineStyle: { color: palette[0], width: 2 }, itemStyle: { color: palette[0] } },
        { name: b.label, type: "line", smooth: false, connectNulls: false,
          data: seriesFor(b.samples, axis, metric),
          lineStyle: { color: palette[1], width: 2 }, itemStyle: { color: palette[1] } },
      ],
    });
    const stop = observeChartResize(el, chart);
    return () => { stop(); chart.dispose(); };
  }, [a, b, metric, palette, tp]);

  return (
    // minWidth:0 —— 同 RunCharts：外层 display:grid 的默认 min-width:auto 会让
    // echarts 画布把轨道钉在上次窗口宽，1440→1024 缩回来时 1248 宽画布把页面撑出
    // 横向滚动。给子项 minWidth:0，chart.resize() 后回到容器宽。
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 12, color: tp.text[3], marginBottom: 4 }}>{title}（{unit}）</div>
      <div ref={ref} data-testid={testId} style={{ height, width: "100%" }} />
    </div>
  );
}

/** 对比弹窗的两条叠加曲线：负载（RPS）与响应耗时（avg_ms）。两份报告叠同一根轴。
 *  D1011：对比页（MS）是三张卡 Overview / Load / Response Time，独立对比页传 cards
 *  把两张图各自收进同名卡；对比弹窗沿旧版默认不传，DOM 层级（minWidth:0 链）原样不动。 */
export default function CompareCharts({ a, b, cards = false }: {
  a: CompareSeries; b: CompareSeries; cards?: boolean;
}) {
  const mode = useTheme((s) => s.mode);
  const tp = tokensFor(mode);
  // 色板是 theme.ts 的既有 Token（tp.chart），这里只取前两格给两份报告；memo 化是为了
  // 让下面 effect 的依赖稳定（palette 数组每次渲染都新建会让图反复重建）。
  const palette = useMemo(() => [tp.chart[0], tp.chart[1]], [tp]);
  // D609：全屏出图态。图高从 200px 抬到 420——200px 在对比两份报告时看不出错峰，
  // 出图态才是「看曲线形状」的那一档。高度写死 420 而不是 100%：遮罩是 Fixed 定位、
  // 内部没有满高链，百分比高度会算成 0（jsdom 里更是直接塌）。
  // **这三个 hook 必须在下面的 early return 之前**：两份都没采样时那个分支直接 return，
  // hook 放在它后面就是「条件调用」（react-hooks/rules-of-hooks 会红，且真机上会在
  // 「有采样→都删空」那一刻错位复用到别人的 state）。
  const [full, setFull] = useState(false);
  const chartH = full ? 420 : 200;
  // Esc 退出：全屏态下用户的手在键盘上，只给一个「退出」钮不够。监听挂在 full 上，
  // 退出态不挂——常驻监听器会在别的弹窗里把用户的 Esc 也吃掉。
  const onKey = useCallback((e: KeyboardEvent) => {
    if (e.key === "Escape") setFull(false);
  }, []);
  useEffect(() => {
    if (!full) return;
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full, onKey]);

  if (a.samples.length === 0 && b.samples.length === 0) {
    return (
      <div data-testid="perf-compare-chart-empty" style={{ padding: 16, textAlign: "center" }}>
        <span style={{ color: tp.text[3] }}>两份报告都没有每秒采样，画不出时间轴</span>
      </div>
    );
  }
  return (
    <div data-testid="perf-compare-charts" style={{ display: "grid", gap: 16 }}>
      {/* 出图钮放图区右上角，不放弹窗底部：它改的是「这块区域怎么画」，
          与它作用的图同区才不会让人找了半天（同 functionalCases 的 fc-mind-full 口径）。 */}
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <Button size="small" data-testid="perf-compare-full" onClick={() => setFull((v) => !v)}>
          {full ? "退出全屏" : "全屏出图"}
        </Button>
      </div>
      {/* full 时整块换成 Fixed 遮罩（zIndex 走 ui/zLayer 的高位：它要盖住对比弹窗本体）。 */}
      <div {...(full
        // z-index 走 styles.css 的既有 Token（--tp-z-pilot-win 1200，与 Pilot 浮窗同档），
        // **不写裸数**：zLayer 契约对 `position: fixed` + 数字 z-index 是棘轮，
        // 新增一处必红（RAW_FIXED_OVERLAYS 钉死为 1 处存量债）。
        ? { style: { position: "fixed", inset: 0, zIndex: "var(--tp-z-pilot-win)",
            // 底色走 bg.container（浮层白），不是 bg.layout（页面灰）：出图态是一块板，
            // 与卡片同色才不像「页面被戳了个洞」。
            background: tp.bg.container, padding: 16, overflow: "auto" },
            "data-testid": "perf-compare-full-mask" }
        : { style: { minWidth: 0 } })}>
        {cards ? (
          <Card size="small" title="Load" data-testid="perf-compare-load-card">
            <OneChart title="负载" unit="req/s" a={a} b={b} metric="rps" palette={palette}
              testId="perf-compare-chart-rps" height={chartH} />
          </Card>
        ) : (
          <OneChart title="负载" unit="req/s" a={a} b={b} metric="rps" palette={palette}
            testId="perf-compare-chart-rps" height={chartH} />
        )}
        {cards ? (
          <Card size="small" title="Response Time" data-testid="perf-compare-response-card">
            <OneChart title="响应耗时" unit="ms" a={a} b={b} metric="avg_ms" palette={palette}
              testId="perf-compare-chart-ms" height={chartH} />
          </Card>
        ) : (
          <OneChart title="响应耗时" unit="ms" a={a} b={b} metric="avg_ms" palette={palette}
            testId="perf-compare-chart-ms" height={chartH} />
        )}
      </div>
    </div>
  );
}
