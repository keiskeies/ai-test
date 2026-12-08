// G09 报表渲染分发（计划 5.1）：ReportDataOut → 折线/柱/饼/表，按 chart_type 派发。
//
// 诚实口径（datasets.py 是唯一真相，全部上屏、不藏 tooltip）：
// · 率值 null = 分母 0 = 「未采集」，画「—」不画 0%（与 an-plan 通过率同条款）；
// · 每个指标的 分子/分母/空值语义/cancelled 注 随 /data 的 measures[] 下发，逐条渲染；
// · note（缺内容位/未出数的降级说明）原样上屏，不改写不吞掉。
//
// 依赖策略照 analysisTrendChart.tsx：echarts/core 按需注册（Line+Bar+Pie+Grid+Tooltip+
// Legend+CanvasRenderer），容器策略照抄同页先例（height 260 / width 100%，resize 跟随 +
// dispose 收尾）——260 不是新发明的数，是分析域既有趋势卡的容器高，两卡同页同高。
// 本文件由 ReportDrawer / HistoryTab 经 lazy import 进入，echarts 不进首屏 main chunk。
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { Table, Tag, Typography } from "antd";
import * as echarts from "echarts/core";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import { GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import EmptyState from "../../ui/EmptyState";
import { tokensFor } from "../../theme";
import { useTheme } from "../../ui/themeMode";
import type { CatalogMeasure, ReportChartType, ReportDataOut } from "../../api/analysis";

echarts.use([LineChart, BarChart, PieChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

/** 率值 → 百分数（一位小数，同 an-plan 的 toFixed(1)）；计数原样；null 一律「—」。
 *  null 塌成 0 就是把「没测过」谎报成「测出 0%」——这是分析域最硬的一条口径。 */
export function fmtMeasure(m: CatalogMeasure, v: number | null): string {
  if (v == null) return "—";
  if (m.kind === "rate") return (v * 100).toFixed(1) + "%";
  return String(v);
}

/** 图表数值：率换算成百分数刻度（null 保持 null，断点不连线）；计数原样。 */
function chartValue(m: CatalogMeasure, v: number | null): number | null {
  if (v == null) return null;
  if (m.kind === "rate") return Number((v * 100).toFixed(1));
  return v;
}

function ChartCanvas({ data, variant }: { data: ReportDataOut; variant: "line" | "bar" }) {
  const ref = useRef<HTMLDivElement>(null);
  const mode = useTheme((s) => s.mode);
  const t = tokensFor(mode);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const chart = echarts.init(el);
    const labels = data.rows.map((r) => r.label);
    // line / bar 共用坐标系；series 每指标一条。connectNulls=false 照 workbenchTrend
    // 口径：率值的 null（分母 0 = 未采集）是断点，不许画成跨过它的直线。
    chart.setOption({
      color: t.chart,
      textStyle: { fontFamily: t.font },
      legend: { textStyle: { color: t.text[3] } },
      tooltip: { trigger: "axis" },
      grid: { left: 48, right: 16, top: 40, bottom: 24 },
      xAxis: {
        type: "category", data: labels,
        axisLine: { lineStyle: { color: t.split } },
        axisTick: { show: false }, axisLabel: { color: t.text[3] },
      },
      yAxis: {
        type: "value",
        axisLabel: { color: t.text[3] },
        splitLine: { lineStyle: { color: t.split } },
      },
      series: data.measures.map((m) => ({
        name: m.label,
        type: variant,
        smooth: false, connectNulls: false,
        data: data.rows.map((r) => chartValue(m, r.values[m.key] ?? null)),
      })),
    });
    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => { window.removeEventListener("resize", onResize); chart.dispose(); };
  }, [data, t]);

  return <div ref={ref} data-testid="rb-chart" style={{ height: 260, width: "100%" }} />;
}

/** 饼图单独一块：echarts 饼不吃坐标系，且率/多列语义只画第一个指标（诚实注明，不装能画多列）。 */
function PieCanvas({ data, measure }: { data: ReportDataOut; measure: CatalogMeasure }) {
  const ref = useRef<HTMLDivElement>(null);
  const mode = useTheme((s) => s.mode);
  const t = tokensFor(mode);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const chart = echarts.init(el);
    chart.setOption({
      color: t.chart,
      textStyle: { fontFamily: t.font },
      tooltip: { trigger: "item" },
      legend: { bottom: 0, textStyle: { color: t.text[3] } },
      series: [{
        name: measure.label, type: "pie", radius: ["38%", "62%"],
        // null 桶不进饼（「未采集」画成一块扇区就是假数据）；口径句已在上方指标条上屏。
        data: data.rows
          .map((r) => ({ name: r.label, value: chartValue(measure, r.values[measure.key] ?? null) }))
          .filter((d) => d.value != null),
        label: { color: t.text[2] },
      }],
    });
    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => { window.removeEventListener("resize", onResize); chart.dispose(); };
  }, [data, measure, t]);
  return <div ref={ref} data-testid="rb-pie" style={{ height: 260, width: "100%" }} />;
}

/** 口径元数据上屏（datasets.py 硬要求：分子/分母/空值语义/cancelled 注不进 tooltip）。 */
export function CaliberStrip({ measures }: { measures: CatalogMeasure[] }) {
  if (measures.length === 0) return null;
  return (
    <div data-testid="rb-caliber">
      {measures.map((m) => (
        <div key={m.key} data-testid={"rb-caliber-" + m.key} style={{ marginBottom: "var(--tp-gap-xs)" }}>
          <Typography.Text strong className="tp-text-md">{m.label}</Typography.Text>
          <Tag style={{ marginInlineStart: "var(--tp-gap-xs)" }}>{m.kind === "rate" ? "率值" : "计数"}</Tag>
          <div>
            <Typography.Text type="secondary" className="tp-text-sm">
              分子：{m.numerator_label}
              {m.kind === "rate" ? " ｜ 分母：" + m.denominator_label : ""}
            </Typography.Text>
          </div>
          <div>
            <Typography.Text type="secondary" className="tp-text-sm">
              空值：{m.null_semantics}{m.cancelled_note ? " ｜ cancelled：" + m.cancelled_note : ""}
            </Typography.Text>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function ReportChartTable({
  data, chartType, testId, emptyPrimary,
}: {
  data: ReportDataOut;
  chartType: ReportChartType;
  testId: string;
  /** 空数据行的可点把手（由调用方给：预览态=「调整条件重查」，回放态=返回）。 */
  emptyPrimary?: ReactNode;
}) {
  const pieMeasure = chartType === "pie" ? data.measures[0] : undefined;
  return (
    <div data-testid={testId}>
      {data.note ? (
        <div className="tp-cardfoot-strip" data-testid={testId + "-note"}>
          <Typography.Text type="secondary" className="tp-text-sm">{data.note}</Typography.Text>
        </div>
      ) : null}
      {data.measures.length > 1 && chartType === "pie" ? (
        // 多指标 + 饼：只画第一列，明说不装（后端出多列，饼图一列是渲染事实）。
        <Typography.Text type="secondary" className="tp-text-sm" data-testid={testId + "-pie-first-only"}>
          饼图只画第一个指标「{pieMeasure?.label ?? "—"}」；其余指标见表格/换图型
        </Typography.Text>
      ) : null}
      <CaliberStrip measures={data.measures} />
      {data.rows.length === 0 ? (
        <EmptyState
          testId={testId + "-empty"}
          variant="filtered"
          title="窗口内没有数据行（这是查询结果，不是取数失败）"
          primary={emptyPrimary}
        />
      ) : chartType === "table" ? (
        <Table size="small" rowKey="key" data-testid={testId + "-table"} pagination={false}
          dataSource={data.rows}
          columns={[
            { title: data.x_field === "time" ? "时间" : "分组", dataIndex: "label", key: "__label" },
            ...data.measures.map((m) => ({
              title: m.label, key: m.key,
              render: (_: unknown, r: (typeof data.rows)[number]) => (
                <span data-testid={testId + "-cell-" + r.key + "-" + m.key}>
                  {fmtMeasure(m, r.values[m.key] ?? null)}
                </span>
              ),
            })),
          ]} />
      ) : chartType === "pie" && pieMeasure ? (
        <PieCanvas data={data} measure={pieMeasure} />
      ) : (
        <ChartCanvas data={data} variant={chartType === "bar" ? "bar" : "line"} />
      )}
    </div>
  );
}
