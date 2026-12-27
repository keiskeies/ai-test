// 项目统计 · 用例统计（0129/0131，对位 MS TestCaseCountContainer / Filter / Chart / Table）。
//
// 口径（与后端 statistics_services._compute_case_count 对齐）：
// · 横轴 5 选 1（创建人/维护人/用例类型/用例状态/用例等级），纵轴四类用例可多选；
// · 时间窗 fixedTime（毫秒时间戳，datetime-local 录入）/ dynamicTime（近 N 天/月/年）；
// · 高级筛选最多 5 条（MS TestCaseCountFilter.vue:279），And/Or 连接；排序 default/desc/asc；
// · 计数 null（缺内容位/口径排除/未取数）画「—」不画 0；excluded/unavailable/note 原样上屏；
// · 「共扫描 N 条」的 N 只认后端 scanned；导出 PNG/JPG 走 ECharts getDataURL（不引新依赖）。
// · 筛选项词表来自 /analysis/project-statistics/init；状态中文名复用 functional.ts 的
//   CASE_STATUS_LABELS（词表外的值原文渲染），不在前端编枚举。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Button, Card, Checkbox, Input, InputNumber, Modal, Segmented, Select,
  Space, Spin, Table, Tag, Tooltip, Typography, message,
} from "antd";
import { DeleteOutlined, DownOutlined, PlusOutlined, ReloadOutlined, RightOutlined } from "../../ui/icons";
import EmptyState from "../../ui/EmptyState";
import { caseStatusLabel } from "../../api/functional";
import {
  analysisApi, CASE_TYPE_KEYS, CASE_TYPE_LABELS,
  type CaseCountFilter, type CaseCountGroup, type CaseCountOut, type CaseCountQuery,
  type CaseCountXAxis, type OptionItem, type ProjectStatInitOut, type StatisticsHistoryOut,
  type StatisticsReportType,
} from "../../api/analysis";
import { tokensFor } from "../../theme";
import { useTheme } from "../../ui/themeMode";
import ProjectStatChart, { downloadChartImage, type ChartInstance } from "./ProjectStatChart";

export const XAXIS_LABELS: Record<CaseCountXAxis, string> = {
  creator: "创建人", maintainer: "维护人", casetype: "用例类型",
  casestatus: "用例状态", caselevel: "用例等级",
};
const XAXIS_OPTIONS = (Object.keys(XAXIS_LABELS) as CaseCountXAxis[])
  .map((v) => ({ value: v, label: XAXIS_LABELS[v] }));
const FILTER_TYPE_OPTIONS = (Object.keys(XAXIS_LABELS) as string[])
  .map((v) => ({ value: v, label: XAXIS_LABELS[v as CaseCountXAxis] }));
// 与后端 statistics_schemas.MAX_MORE_FILTERS=5 同值（MS 筛选器上限，不是自造常数）。
const MAX_MORE_FILTERS = 5;

export interface HistorySaveRequest {
  mode: "create" | "update";
  report_type: StatisticsReportType;
  name?: string;
  select_option: Record<string, unknown>;
  data_option: Record<string, unknown>;
}

/** 历史报表打开时「select_option 形状可能来自旧行/脏数据」——逐项校验后才落进表单。 */
function parseSelectOption(raw: Record<string, unknown>) {
  const xaxis = typeof raw.xaxis === "string" && raw.xaxis in XAXIS_LABELS
    ? (raw.xaxis as CaseCountXAxis) : "creator";
  const yaxis = Array.isArray(raw.yaxis)
    ? raw.yaxis.map(String).filter((t) => (CASE_TYPE_KEYS as readonly string[]).includes(t))
    : [...CASE_TYPE_KEYS];
  const timeType: "fixedTime" | "dynamicTime" =
    raw.time_type === "fixedTime" ? "fixedTime" : "dynamicTime";
  const times = Array.isArray(raw.times) && raw.times.length === 2
    ? raw.times.map(Number) : null;
  const tf = (raw.time_filter && typeof raw.time_filter === "object"
    ? raw.time_filter : {}) as Record<string, unknown>;
  const unit: "day" | "month" | "year" =
    tf.time_range_unit === "month" ? "month" : tf.time_range_unit === "year" ? "year" : "day";
  const range = Number.isFinite(Number(tf.time_range)) ? Number(tf.time_range) : 7;
  const order: "default" | "desc" | "asc" =
    raw.order === "desc" ? "desc" : raw.order === "asc" ? "asc" : "default";
  const filterType: "And" | "Or" = raw.filter_type === "Or" ? "Or" : "And";
  const filters = Array.isArray(raw.filters)
    ? raw.filters.map((f) => {
      const o = (f && typeof f === "object" ? f : {}) as Record<string, unknown>;
      return {
        type: typeof o.type === "string" ? o.type : "",
        values: Array.isArray(o.values) ? o.values.map(String) : [],
      };
    }).slice(0, MAX_MORE_FILTERS)
    : [];
  return { xaxis, yaxis, timeType, times, unit, range, order, filterType, filters };
}

function msToLocalInput(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    + `T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function localInputToMs(s: string): number | null {
  if (!s) return null;
  const t = new Date(s).getTime();
  return Number.isFinite(t) ? t : null;
}

function optionsForFilter(type: string, init: ProjectStatInitOut | null): OptionItem[] {
  if (!init) return [];
  if (type === "casetype") return init.casetype;
  if (type === "caselevel") return init.caselevel;
  if (type === "casestatus") {
    return init.casestatus.map((o) => ({ id: o.id, label: caseStatusLabel(o.id) }));
  }
  if (type === "creator") return init.creator;
  if (type === "maintainer") return init.maintainer;
  return [];
}

// D1402：MS 测试用例统计报表的图例四色（ms-report-case-stat.png 图例色块实测）：
// 功能用例橙 #F38F1F / 接口用例绿 #6FD999 / 场景用例蓝 #2884F3 / 性能用例红 #F45E53。
// 只用于本报表「按用例类型分系列」的柱图；饼图（MS 无此切换）仍走主题 palette。
// 词表外的 type 回落到主题 chart 色，不硬编码第 5 种颜色。
const CASE_TYPE_SERIES_COLORS: Record<string, string> = {
  testCase: "#F38F1F", apiCase: "#6FD999", scenarioCase: "#2884F3", loadCase: "#F45E53",
};

function buildCaseCountOption(result: CaseCountOut, chartKind: "bar" | "pie",
  tp: ReturnType<typeof tokensFor>): Record<string, unknown> {
  const axisText = { color: tp.text[3] };
  if (chartKind === "pie") {
    return {
      color: tp.chart,
      textStyle: { fontFamily: tp.font },
      tooltip: { trigger: "item" },
      legend: { type: "scroll", bottom: 0, textStyle: axisText },
      series: [{
        name: "合计", type: "pie", radius: ["35%", "65%"],
        data: result.groups.map((g) => ({ name: g.label, value: g.total })),
      }],
    };
  }
  return {
    color: result.series.map((s, i) => CASE_TYPE_SERIES_COLORS[s.type] ?? tp.chart[i % tp.chart.length]),
    textStyle: { fontFamily: tp.font },
    tooltip: { trigger: "axis" },
    legend: { textStyle: axisText },
    grid: { left: 48, right: 16, top: 40, bottom: 24 },
    xAxis: {
      type: "category", data: result.categories,
      axisLine: { lineStyle: { color: tp.split } },
      axisTick: { show: false }, axisLabel: axisText,
    },
    yAxis: {
      type: "value", minInterval: 1, axisLabel: axisText,
      splitLine: { lineStyle: { color: tp.split } },
    },
    series: result.series.map((s) => ({
      name: s.label, type: "bar", connectNulls: false,
      // D1590：MS 的柱图是「同组堆叠 + 柱内写数值」——TestCaseCountService.java 里四条
      // series 都是 setStack("total") + label {show:true, position:"inside"}（并把 testCase
      // 的 barWidth 定为 50）。本站原来四类各画一根并列柱、柱上无字，看数字得低头看表格。
      // 不改值、不改 null 语义：null 仍是 ECharts 的「不画这一段」，堆叠时按 0 一段处理。
      stack: "total", barWidth: 50,
      // 数值 0 不写 label：MS 的柱数据是「>0 才给值，否则 null」，0 段没有字；本站 0 是
      // 真实零（null 另有「未取数」语义），所以只在 formatter 里把 0 隐去，值本身不改。
      label: { show: true, position: "inside",
        formatter: (p: { value?: number | null }) => (p.value ? String(p.value) : "") },
      data: s.values, // null 保持 null（ECharts 不画柱，不塌成 0）
    })),
  };
}

export default function CaseCountWorkspace({
  projectId, init, canSave, loaded, canUpdateLoaded, onSaveHistory,
}: {
  projectId: string;
  init: ProjectStatInitOut | null;
  canSave: boolean;
  loaded: StatisticsHistoryOut | null;
  canUpdateLoaded: boolean;
  onSaveHistory: (req: HistorySaveRequest) => Promise<void>;
}) {
  const mode = useTheme((s) => s.mode);
  const tp = tokensFor(mode);
  const [xaxis, setXaxis] = useState<CaseCountXAxis>("creator");
  const [yaxis, setYaxis] = useState<string[]>([...CASE_TYPE_KEYS]);
  const [timeType, setTimeType] = useState<"fixedTime" | "dynamicTime">("dynamicTime");
  const [rangeNum, setRangeNum] = useState(7);
  const [rangeUnit, setRangeUnit] = useState<"day" | "month" | "year">("day");
  const [fixedStart, setFixedStart] = useState("");
  const [fixedEnd, setFixedEnd] = useState("");
  const [order, setOrder] = useState<"default" | "desc" | "asc">("default");
  const [filterType, setFilterType] = useState<"And" | "Or">("And");
  const [filters, setFilters] = useState<CaseCountFilter[]>([]);
  const [chartKind, setChartKind] = useState<"bar" | "pie">("bar");
  const [result, setResult] = useState<CaseCountOut | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "ok" | "error">("idle");
  const [errText, setErrText] = useState("");
  const [busySave, setBusySave] = useState(false);
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [saveAsName, setSaveAsName] = useState("");
  const [loadedNote, setLoadedNote] = useState("");
  const chartRef = useRef<ChartInstance | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  // 「选项」从右栏改成上下叠放的断点（D850）：看容器自身宽度，不看 window。
  // 实测 1440 的 reportProject 工作台（含 230 历史栏）本容器 1006 → 放进 340 的选项栏
  // 后中栏约 654，图表与 4×110+90 的表格仍放得下；1280 时只剩 846，并排会把表格
  // 挤成横向滚动，所以改上下叠放（选项在上、结果在下）。
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [rowLayout, setRowLayout] = useState(true);
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const apply = () => setRowLayout(el.clientWidth >= 1000);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const buildQuery = useCallback((): CaseCountQuery | null => {
    if (yaxis.length === 0) {
      message.warning("至少选择一类用例（纵轴）");
      return null;
    }
    let times: number[] | null = null;
    if (timeType === "fixedTime") {
      const s = localInputToMs(fixedStart);
      const e = localInputToMs(fixedEnd);
      if (s == null || e == null) {
        message.warning("固定时间需要选择开始与结束时间");
        return null;
      }
      if (s > e) {
        message.warning("开始时间不能晚于结束时间");
        return null;
      }
      times = [s, e];
    }
    return {
      project_id: projectId, xaxis, yaxis, time_type: timeType, times,
      time_filter: { time_range: rangeNum, time_range_unit: rangeUnit },
      order, filter_type: filterType,
      filters: filters.filter((f) => f.type && f.values.length > 0),
    };
  }, [projectId, xaxis, yaxis, timeType, fixedStart, fixedEnd, rangeNum, rangeUnit,
    order, filterType, filters]);

  const query = useCallback(async () => {
    const body = buildQuery();
    if (!body) return;
    setStatus("loading"); setErrText("");
    try {
      const out = await analysisApi.caseCountReport(body);
      setResult(out); setStatus("ok");
    } catch (e) {
      setResult(null); setStatus("error");
      setErrText(e instanceof Error ? e.message : "查询失败");
    }
  }, [buildQuery]);

  useEffect(() => { void query(); /* 首次进入按默认条件（近 7 天）取一次 */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // 打开历史报表：回填查询条件与保存时的展示数据（动态时间由后端 get 时已重算）。
  useEffect(() => {
    if (!loaded) return;
    const data = loaded.data_option ?? {};
    const kind = data.kind;
    if (loaded.report_type !== "TEST_CASE_COUNT" && kind !== "case-count") return;
    const p = parseSelectOption(loaded.select_option ?? {});
    setXaxis(p.xaxis);
    setYaxis(p.yaxis.length ? p.yaxis : [...CASE_TYPE_KEYS]);
    setTimeType(p.timeType);
    setRangeNum(p.range);
    setRangeUnit(p.unit);
    setOrder(p.order);
    setFilterType(p.filterType);
    setFilters(p.filters);
    if (p.times) {
      setFixedStart(msToLocalInput(p.times[0]));
      setFixedEnd(msToLocalInput(p.times[1]));
    }
    const res = data.result as CaseCountOut | undefined;
    if (res && Array.isArray(res.groups)) {
      setResult(res); setStatus("ok"); setErrText("");
    }
    setLoadedNote(loaded.note || (loaded.recomputed ? "动态时间报表已按当前时间重算" : ""));
  }, [loaded]);

  const updateFilter = (idx: number, patch: Partial<CaseCountFilter>) => {
    setFilters((xs) => xs.map((f, i) => (i === idx ? { ...f, ...patch } : f)));
  };

  const chartOption = useMemo(
    () => (result && result.groups.length > 0
      ? buildCaseCountOption(result, chartKind, tp) : null),
    [result, chartKind, tp]);

  const tableColumns = useMemo(() => {
    const ys = result?.yaxis ?? [];
    // D1401：MS 测试用例统计报表的「表格」列序是 创建人 / 总计 / 功能用例 / 接口用例 /
    // 场景用例 / 性能用例 —— 首列名跟当前水平轴同名（不是固定「分组」），总计紧跟首列
    // （原来本站把「合计」放最后）。值不变，an-pc-total-*/an-pc-cell-* 锚点不动。
    // 只有选「创建人」轴时才是 MS 这张图的「创建人」，其余轴用同一份 XAXIS_LABELS。
    return [
      { title: XAXIS_LABELS[xaxis] ?? "分组", dataIndex: "label", key: "label" },
      {
        title: "总计", key: "total", width: 90,
        render: (_: unknown, g: CaseCountGroup) => (
          <span data-testid={"an-pc-total-" + g.key}>{g.total == null ? "—" : g.total}</span>),
      },
      ...ys.map((t) => ({
        title: CASE_TYPE_LABELS[t] ?? t, key: "c-" + t, width: 110,
        render: (_: unknown, g: CaseCountGroup) => {
          const v = g.counts?.[t];
          return <span data-testid={"an-pc-cell-" + g.key + "-" + t}>{v == null ? "—" : v}</span>;
        },
      })),
    ];
  }, [result, xaxis]);

  function doExport(kind: "png" | "jpeg") {
    const chart = chartRef.current;
    if (!chart || !result) {
      message.warning("先查询出数据再导出图片");
      return;
    }
    const ext = kind === "png" ? "png" : "jpg";
    const ok = downloadChartImage(chart, kind, "用例统计-" + xaxis + "." + ext);
    if (ok) message.success("已导出 " + (kind === "png" ? "PNG" : "JPG") + " 图表图片");
    else message.warning("图表尚未渲染，无法导出");
  }

  async function save(mode2: "create" | "update", name?: string) {
    if (!result) { message.warning("先查询出结果再保存报表"); return; }
    if (busySave) return;
    setBusySave(true);
    try {
      const body = buildQuery();
      if (!body) return;
      const { project_id: _pid, ...select } = body;
      await onSaveHistory({
        mode: mode2, report_type: "TEST_CASE_COUNT", name,
        select_option: select as Record<string, unknown>,
        data_option: { kind: "case-count", result },
      });
    } finally {
      setBusySave(false);
    }
  }

  const maxRange = rangeUnit === "day" ? 31 : rangeUnit === "month" ? 12 : 1;

  return (
    <div data-testid="an-pc" ref={rootRef}>
      <div style={{
        display: "flex", flexDirection: rowLayout ? "row" : "column", gap: 12,
        alignItems: rowLayout ? "flex-start" : "stretch",
      }}>
        {/* D850：右栏「选项」对位 MS 的 Filter 面板（水平轴系列 / 纵向轴系列 / 创建时间 /
            更多选项 / 确定）。容器宽度不够时整条叠到结果上方，不把图表和表格挤成横向滚动。 */}
        <Card size="small" title="选项" data-testid="an-pc-options"
          style={{ flex: rowLayout ? "0 0 340px" : "1 1 auto", width: rowLayout ? 340 : "100%",
            minWidth: 0, order: rowLayout ? 1 : 0 }}>
          <Space direction="vertical" size={12} style={{ width: "100%" }}>
            <div>
              <Typography.Text strong style={{ display: "block", marginBottom: 6 }}>水平轴系列</Typography.Text>
              {/* 340 宽时 5 项横排会把「用例类型/状态/等级」截成「用例…」；窄时竖排单列可读、不丢字，
                  上下叠放（整行宽）时仍横排省高度。 */}
              <Segmented vertical={rowLayout} block size="small" data-testid="an-pc-xaxis" value={xaxis}
                onChange={(v) => setXaxis(v as CaseCountXAxis)} options={XAXIS_OPTIONS} />
            </div>
            <div>
              <Typography.Text strong style={{ display: "block", marginBottom: 6 }}>纵向轴系列</Typography.Text>
              <Checkbox.Group data-testid="an-pc-yaxis" value={yaxis}
                onChange={(vs) => setYaxis(vs.map(String))}
                options={CASE_TYPE_KEYS.map((k) => ({ value: k, label: CASE_TYPE_LABELS[k] }))} />
            </div>
            <div>
              <Typography.Text strong style={{ display: "block", marginBottom: 6 }}>创建时间</Typography.Text>
              <Segmented block size="small" data-testid="an-pc-timetype" value={timeType}
                onChange={(v) => setTimeType(v as "fixedTime" | "dynamicTime")}
                options={[{ value: "dynamicTime", label: "动态时间" }, { value: "fixedTime", label: "固定时间" }]} />
              {timeType === "dynamicTime" ? (
                <Space wrap size={8} style={{ marginTop: 8 }}>
                  <span>最近</span>
                  <InputNumber data-testid="an-pc-range" min={1} max={maxRange} value={rangeNum}
                    style={{ width: 76 }}
                    onChange={(v) => setRangeNum(Math.min(maxRange, Math.max(1, v ?? 7)))} />
                  <Select data-testid="an-pc-range-unit" value={rangeUnit} style={{ width: 90 }}
                    onChange={(v) => setRangeUnit(v)} options={[
                      { value: "day", label: "天" }, { value: "month", label: "月" },
                      { value: "year", label: "年" },
                    ]} />
                </Space>
              ) : (
                <Space direction="vertical" size={6} style={{ width: "100%", marginTop: 8 }}>
                  <input type="datetime-local" aria-label="开始时间" data-testid="an-pc-start"
                    style={{ width: "100%" }} value={fixedStart}
                    onChange={(e) => setFixedStart(e.target.value)} />
                  <span>至</span>
                  <input type="datetime-local" aria-label="结束时间" data-testid="an-pc-end"
                    style={{ width: "100%" }} value={fixedEnd}
                    onChange={(e) => setFixedEnd(e.target.value)} />
                </Space>
              )}
            </div>
            <div>
              <Button type="text" block data-testid="an-pc-more-options"
                aria-expanded={moreOpen || filters.length > 0}
                onClick={() => setMoreOpen((v) => !v)}
                style={{ justifyContent: "space-between", paddingLeft: 0, paddingRight: 0 }}>
                更多选项 {moreOpen ? <DownOutlined /> : <RightOutlined />}
              </Button>
              {(moreOpen || filters.length > 0) ? (
                <Space direction="vertical" size={10} style={{ width: "100%", marginTop: 8 }}>
                  <Space wrap size={8}>
                    <span>排序</span>
                    <Select data-testid="an-pc-order" value={order} style={{ width: 110 }}
                      onChange={(v) => setOrder(v)} options={[
                        { value: "default", label: "默认" }, { value: "desc", label: "降序" },
                        { value: "asc", label: "升序" },
                      ]} />
                  </Space>
                  <Space wrap size={8}>
                    <span>更多筛选</span>
                    <Select data-testid="an-pc-filtertype" value={filterType} style={{ width: 100 }}
                      onChange={(v) => setFilterType(v)} options={[
                        { value: "And", label: "满足全部" }, { value: "Or", label: "满足任一" },
                      ]} />
                    <Button icon={<PlusOutlined />} data-testid="an-pc-add-filter"
                      disabled={filters.length >= MAX_MORE_FILTERS}
                      onClick={() => setFilters((xs) => [...xs, { type: "casetype", values: [] }])}>
                      添加筛选
                    </Button>
                    <Typography.Text type="secondary" className="tp-text-sm">
                      最多 {MAX_MORE_FILTERS} 条
                    </Typography.Text>
                  </Space>
                  {filters.map((f, idx) => (
                    <div key={idx} data-testid={"an-pc-filter-" + idx}
                      style={{ display: "flex", flexDirection: "column", gap: 6,
                        paddingTop: 6, borderTop: "1px dashed var(--tp-split)" }}>
                      <Space wrap size={6}>
                        <Select style={{ width: 130 }} value={f.type || undefined}
                          data-testid={"an-pc-filter-type-" + idx}
                          onChange={(v) => updateFilter(idx, { type: v, values: [] })}
                          options={FILTER_TYPE_OPTIONS} />
                        <Button danger icon={<DeleteOutlined />} data-testid={"an-pc-filter-remove-" + idx}
                          onClick={() => setFilters((xs) => xs.filter((_, i) => i !== idx))} />
                      </Space>
                      <Select mode="multiple" style={{ width: "100%" }} value={f.values}
                        data-testid={"an-pc-filter-values-" + idx}
                        placeholder="选择筛选值"
                        onChange={(vs) => updateFilter(idx, { values: vs.map(String) })}
                        options={optionsForFilter(f.type, init).map((o) => ({ value: o.id, label: o.label }))} />
                    </div>
                  ))}
                </Space>
              ) : null}
            </div>
            <Button type="primary" block data-testid="an-pc-options-apply"
              loading={status === "loading"} onClick={() => void query()}>确定</Button>
          </Space>
        </Card>

        <div style={{ flex: "1 1 0", minWidth: 0, width: "100%" }}>
          <Card size="small" title="报表操作" style={{ marginBottom: 12 }}>
            <Space wrap>
              <Button type="primary" data-testid="an-pc-query" loading={status === "loading"}
                onClick={() => void query()}>查询</Button>
              <Button icon={<ReloadOutlined />} data-testid="an-pc-reset" onClick={() => {
                setXaxis("creator"); setYaxis([...CASE_TYPE_KEYS]); setTimeType("dynamicTime");
                setRangeNum(7); setRangeUnit("day"); setOrder("default"); setFilterType("And");
                setFilters([]); setLoadedNote("");
              }}>重置</Button>
              <Button data-testid="an-pc-save" disabled={!canSave || !result} loading={busySave}
                onClick={() => void save("create")}>保存</Button>
              <Button data-testid="an-pc-saveas" disabled={!canSave || !result}
                onClick={() => { setSaveAsName(""); setSaveAsOpen(true); }}>另存为</Button>
              <Button data-testid="an-pc-update" disabled={!canSave || !result || !canUpdateLoaded}
                loading={busySave} onClick={() => void save("update")}>更新</Button>
              <Button data-testid="an-pc-export-png" disabled={!result}
                onClick={() => doExport("png")}>导出 PNG</Button>
              <Button data-testid="an-pc-export-jpg" disabled={!result}
                onClick={() => doExport("jpeg")}>导出 JPG</Button>
              <Tooltip title="导出为当前图表位图（白底）；表格数据请用表格工具/截图，不谎称整页截图">
                <Typography.Text type="secondary" className="tp-text-sm">图片 = 当前图表</Typography.Text>
              </Tooltip>
            </Space>
          </Card>

        {loadedNote ? (
          <Alert type="info" showIcon style={{ marginBottom: 12 }} data-testid="an-pc-loaded-note"
            message={loadedNote} />
        ) : null}

        <Card size="small" title="统计结果" data-testid="an-pc-result">
          {status === "loading" ? (
            <Spin style={{ display: "block", margin: "32px auto" }} data-testid="an-pc-loading" />
          ) : status === "error" ? (
            <EmptyState variant="error" testId="an-pc-error" title="用例统计未加载（本次请求失败）"
              primary={<Button icon={<ReloadOutlined />} onClick={() => void query()}>重试</Button>} />
          ) : result ? (
            <div>
              {result.note ? (
                <Alert type="warning" showIcon data-testid="an-pc-note"
                  message={result.note} style={{ marginBottom: 8 }} />
              ) : null}
              {result.excluded.length > 0 ? (
                <Alert type="warning" showIcon data-testid="an-pc-excluded" style={{ marginBottom: 8 }}
                  message={"本次口径未包含：" + result.excluded.map((e) => e.label + "（" + e.reason + "）").join("；")} />
              ) : null}
              {result.unavailable.length > 0 ? (
                <Alert type="error" showIcon data-testid="an-pc-unavailable" style={{ marginBottom: 8 }}
                  message={"未取数类型（计数画「—」，不是 0）："
                    + result.unavailable.map((e) => e.label + "（" + e.reason + "）").join("；")} />
              ) : null}
              <Space size={12} wrap style={{ marginBottom: 8 }}>
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="an-pc-scanned">
                  共扫描 {result.scanned} 条
                </Typography.Text>
                <Typography.Text type="secondary" className="tp-text-sm">
                  已取数类型：{result.computed_types.map((t) => CASE_TYPE_LABELS[t] ?? t).join("、") || "无"}
                </Typography.Text>
                {result.total_partial ? <Tag color="orange" data-testid="an-pc-partial">合计不完整</Tag> : null}
              </Space>
              {result.groups.length === 0 ? (
                <EmptyState testId="an-pc-empty" variant="filtered" title="当前筛选下没有可统计的用例" />
              ) : (
                <>
                  <Space style={{ marginBottom: 8 }}>
                    <Segmented size="small" value={chartKind} data-testid="an-pc-chartkind"
                      onChange={(v) => setChartKind(v as "bar" | "pie")}
                      options={[{ value: "bar", label: "柱状图" }, { value: "pie", label: "饼图" }]} />
                  </Space>
                  <ProjectStatChart testId="an-pc-chart" option={chartOption ?? {}}
                    onReady={(c) => { chartRef.current = c; }} />
                  <Table<CaseCountGroup> size="small" rowKey="key" pagination={false}
                    style={{ marginTop: 12 }} data-testid="an-pc-table"
                    dataSource={result.groups} columns={tableColumns} />
                  <div data-testid="an-pc-caliber" style={{ marginTop: 8 }}>
                    {result.caliber.map((c, i) => (
                      <div key={i}><Typography.Text type="secondary" className="tp-text-sm">{c}</Typography.Text></div>
                    ))}
                  </div>
                </>
              )}
            </div>
          ) : (
            <EmptyState testId="an-pc-idle" title="按当前筛选条件取数"
              desc="尚未加载统计结果。"
              primary={<Button type="primary" icon={<ReloadOutlined />} onClick={() => void query()}>查询</Button>} />
          )}
        </Card>
        </div>
      </div>
      <Modal open={saveAsOpen} title="另存为历史报表" okText="保存" cancelText="取消"
        okButtonProps={{ disabled: !saveAsName.trim(), loading: busySave }}
        onCancel={() => setSaveAsOpen(false)}
        onOk={async () => {
          const name = saveAsName.trim();
          if (!name) return;
          await save("create", name);
          setSaveAsOpen(false);
        }}>
        <Input data-testid="an-pc-saveas-name" maxLength={200} value={saveAsName}
          placeholder="报表名称（必填，最多 200 字）" onChange={(e) => setSaveAsName(e.target.value)} />
      </Modal>
    </div>
  );
}
