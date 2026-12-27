// 性能执行报告详情（D293；4.4/G29 增强）：汇总卡 + 错误分布 + 每秒采样表 + 纯 SVG 柱状图
// + 执行环境/资源池（零新依赖、零新图表库）。
// 数据腿切到 GET /performance-reports/{id}/detail（report_services.py）：汇总字段与
// /performance-runs 列表行是同一行 perf_run 的同一次 SELECT——「与列表汇总一致」不靠
// 两边算得一样，靠根本不重算。空样本场次分位是 0.0 占位（引擎 _percentile 空→0.0），
// 页面按 samples_enough 画「样本不足」，不画 0（计划 D10）；错误分布空列表同理不画假柱。
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Alert, Button, Card, Input, Modal, Select, Space, Spin, Table, Tabs, Tag, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ArrowLeftOutlined, DownloadOutlined, HistoryOutlined, PlayCircleOutlined, ReloadOutlined } from "../ui/icons";
import ShareButton from "../ui/ShareButton";
import ProjectGate from "../layout/ProjectGate";
import DetailPage from "../ui/DetailPage";
import PermEmpty from "../components/PermEmpty";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import { perfApi } from "../api/performance";
import type { PerfStopMode } from "../api/performance";
import { perfReportApi } from "../api/perfReport";
import type {
  PerfReportDetail, PerfReportErrorSample, PerfReportLogResource, PerfReportMonitor, PerfReportPoint,
  PerfReportSampleLog,
} from "../api/perfReport";
import TestDetailsCharts from "./performance/TestDetailsCharts";
import { CompareModal, SameCaseComparePicker } from "./performance/CompareDialogs";
import { fmtTime } from "../shared/timefmt";
import { backTarget } from "../shared/deepLink";
import { columnsScrollX } from "../shared/listFilters";
import { downloadBlob } from "../api/ImportWizard";
import { tpv } from "../theme";

// D590：逐秒曲线（请求数 / 错误率 / 平均响应 + P90 整场参考线）单独 lazy 进——
// echarts 只在曲线图里按需注册，本页其余部分（汇总卡 / 表格 / 页签）不背这坨依赖，
// 口径同列表页的 CompareCharts。
const RunCharts = lazy(() => import("./performance/RunCharts"));

/**
 * 本页承认真正存在的来源（L-4）。名单放在**honour 它的那个页面**，不放 shared：
 * `shared/deepLink` 对业务域一无所知，收下域名单就会长成第二个路由表（真源是 app.tsx）。
 * 两条逐条对表在册路由（`app.tsx:268` performance-cases / `app.tsx:273` performance-reports）。
 *
 * 名单与入口那头的字面量（`?from=performance-reports`）是一对，会漂。所以
 * `performanceReport.test.tsx` 里有一条扫源码的腿：任何跳向
 * `/performance-reports/<id>` 的 nav 都必须带一个在本名单里的 `?from=`——
 * 新加入口忘了声明，红的是那条测试，而不是用户点错地方。
 */
// D618 增 "/performance-home"：性能首页的「最近报告」一行直达详情页（那是真定位，
// 所以必须进来登记，否则本页的「返回」会退回一个用户没来过的地方）。
// 首页只回显「刚才动过什么」，用户点进报告后按返回应当回到首页而不是用例列表。
export const PERF_REPORT_ORIGINS =
  ["/performance-reports", "/performance-cases", "/performance-home",
    "/workbench/creation", "/workbench/focus", "/workbench/todo"] as const;

// 报告状态五态：异步化后 run 行预建即 queued/running，worker 收口才落终态。 queued/running
// 期间本页轮询 detail 到终态（见 POLL_INTERVAL_MS / TERMINAL），并给「停止」入口。
// 词与 runVocab.STATUSES 同义；此处沿用本页既有配色（passed=success 等），不另起一套。
const STATUS_META: Record<string, { color: string; label: string }> = {
  queued: { color: "default", label: "排队中" },
  running: { color: "processing", label: "运行中" },
  passed: { color: "success", label: "通过" },
  failed: { color: "error", label: "失败" },
  error: { color: "warning", label: "错误" },
};

const TERMINAL_STATUSES = new Set(["passed", "failed", "error"]);
// 轮询间隔：与后端停止旗标的轮询点（≤0.5s 收口）错开一个量级，避免和 worker 抢读。
const POLL_INTERVAL_MS = 1500;

function ms(v: number): string {
  return Number(v || 0).toFixed(1) + " ms";
}

/**
 * D1170：汇总九卡从 antd Statistic 换成「左色条指标卡」。对齐 MS 性能报告 TestOverview.vue：
 * 卡片左边 3px 语义色条、数字在上（21px）、标题在下；数字与色条同色。
 * 色条色用 token 变量传入（深浅主题各一套值），不写 hex。
 * 对比度（对白底）：text-1 16.04:1、success 5.84、error 6.00、warning 5.00、
 * primary-600 7.74、tag-blue-fg 5.28、tag-cyan-fg 5.01、text-2 7.97；
 * 21px/600 属大字号，阈值 3:1，全部过线（深色取各自定义里的提亮值）。
 */
function PerfStatCard({ label, value, unit, accent, testId }: {
  label: string; value: ReactNode; unit?: string; accent: string; testId?: string;
}) {
  return (
    <div className="tp-perfstat__card" data-testid={testId}
      style={{ "--tp-perfstat-accent": accent } as CSSProperties}>
      <div className="tp-perfstat__valuerow">
        <span className="tp-perfstat__value">{value}</span>
        {unit ? <span className="tp-perfstat__unit">{unit}</span> : null}
      </div>
      <div className="tp-perfstat__label">{label}</div>
    </div>
  );
}

/** D1170：antd Statistic 默认 groupSeparator=","（Statistic.js:35）——换掉 Statistic 不能顺手丢掉
 *  千分位。所有数值卡统一走这里；`并发 / 持续` 是字符串，不走。 */
function perfStatNum(v: number): string {
  return v.toLocaleString("en-US");
}

function csvCell(v: unknown): string {
  const t = String(v ?? "");
  return /[",\n\r]/.test(t) ? '"' + t.replaceAll('"', '""') + '"' : t;
}

function downloadText(filename: string, content: string, mime: string): void {
  const blob = new Blob(["\ufeff" + content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url);
}

function decodeB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** 纯 SVG 每秒 RPS 柱状图：宽度固定、按最大桶归一；空样本画「暂无采样」不画一条假平线。
 *  数据腿是 detail 的 time_series（perf_run_sample 原行，含空桶——0 请求也要画在轴上）。 */
function RpsChart({ samples }: { samples: PerfReportPoint[] }) {
  if (!samples.length) return <EmptyChart text="暂无每秒采样" />;
  const W = 680, H = 180, PAD = 24;
  const max = Math.max(1, ...samples.map((s) => s.rps));
  const slot = (W - PAD * 2) / samples.length;
  const barW = Math.max(2, slot * 0.6);
  const h = H - PAD * 2;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} role="img" aria-label="每秒 RPS 图"
      data-testid="perf-rps-chart">
      <line x1={PAD} y1={H - PAD} x2={W - PAD} y2={H - PAD} stroke="#bbb" strokeWidth={1} />
      {samples.map((s, i) => {
        const bh = Math.max(1, (s.rps / max) * h);
        const x = PAD + i * slot + (slot - barW) / 2;
        const y = H - PAD - bh;
        return <rect key={i} x={x} y={y} width={barW} height={bh} fill="#1677ff"
          data-testid={"perf-bar-" + s.second}><title>{`第 ${s.second}s：${s.rps.toFixed(1)} req/s`}</title></rect>;
      })}
      <text x={PAD} y={H - 6} fontSize={11} fill="#888">第 {samples[0].second}s</text>
      <text x={W - PAD} y={H - 6} fontSize={11} fill="#888" textAnchor="end">第 {samples[samples.length - 1].second}s</text>
      <text x={PAD} y={PAD - 8} fontSize={11} fill="#888">峰值 {max.toFixed(1)} req/s</text>
    </svg>
  );
}

function EmptyChart({ text }: { text: string }) {
  // 语气色交给 Typography 的语义类型（主题已把 secondary 映到 tp.text[2]），
  // 这里只留布局属性；不再内联一个野生 #999。
  return (
    <div data-testid="perf-chart-empty" style={{ padding: 24, textAlign: "center" }}>
      <Typography.Text type="secondary">{text}</Typography.Text>
    </div>
  );
}

function ErrorDistribution({ report }: { report: PerfReportDetail }) {
  // 空分布有两种真话：① 没有分母（total=0，D10 不许画 0% 假柱）；② 有分母且真测出
  // 零错误（这是测量值，可以如实说「没有错误」）。两种文案分开，不共用一句含糊话。
  if (!report.error_distribution.length) {
    return report.total_requests > 0 ? (
      <Typography.Text type="secondary" data-testid="perf-errdist-clean">
        本次 {report.total_requests} 条请求里没有断言失败，也没有请求异常（这是测量结果，不是缺数据）
      </Typography.Text>
    ) : (
      <Typography.Text type="secondary" data-testid="perf-errdist-empty">
        总请求为 0——没有分母的「0%」是假测量，这里不画分布
      </Typography.Text>
    );
  }
  return (
    <div data-testid="perf-errdist">
      {report.error_distribution.map((b) => (
        <div key={b.kind} data-testid={"perf-errdist-" + b.kind} style={{ marginBottom: 8 }}>
          <Space>
            <Typography.Text>{b.label}</Typography.Text>
            <Typography.Text strong>{b.count} 条</Typography.Text>
            <Typography.Text type="secondary">
              {(b.share * 100).toFixed(2)}%（占 {report.total_requests} 条总请求）
            </Typography.Text>
          </Space>
          <div style={{ height: 8, background: "rgba(0,0,0,0.06)", borderRadius: "var(--tp-radius-sm)" }}>
            <div data-testid={"perf-errdist-bar-" + b.kind}
              style={{ height: 8, width: `${Math.min(100, b.share * 100)}%`,
                background: b.kind === "failed" ? "#ff4d4f" : "#fa8c16" }} />
          </div>
        </div>
      ))}
    </div>
  );
}

function EnvironmentSection({ report }: { report: PerfReportDetail }) {
  const env = report.environment;
  return (
    <div data-testid="perf-env-section">
      <div data-testid={"perf-env-" + env.state}>
        <Typography.Text>
          {env.state === "bound" ? `执行环境：${env.name}` : env.detail}
        </Typography.Text>
      </div>
      {/* 资源池：本仓压测在进程内以协程执行，没有池/执行器数据源——如实一句话，
          画一栏「0 台 / 空闲」才是撒谎。 */}
      <div style={{ marginTop: 8 }} data-testid="perf-pool-note">
        <Typography.Text type="secondary">{report.resource_pool.note}</Typography.Text>
      </div>
    </div>
  );
}

/** ① 请求统计：按 label 聚合的统计数组（多采样器看得出哪个接口慢）。存量 run 为 NULL
 *  → 空列表——「这次没产出该维度明细」与「占比 0%」分开说（D10），不画假 0% 柱。
 *  P0-3：补齐 MS RequestStatistics 全列（错误率/最小/最大/P50/P90/P95/P99/请求字节/响应字节）
 *  + 按接口/地址关键词筛选 + 导出 CSV（Excel 可直接打开，BOM 避免中文乱码）。 */
function RequestStatsTab({ rows }: { rows: Array<Record<string, unknown>> }) {
  const [kw, setKw] = useState("");
  if (!rows.length) {
    return (
      <Typography.Text type="secondary" data-testid="perf-tab-reqstats-empty">
        本次执行没有产出请求级明细（存量报告或单请求形态未聚合）
      </Typography.Text>
    );
  }
  const q = kw.trim().toLowerCase();
  const shown = q
    ? rows.filter((r) => [r.label, r.url, r.method].some((x) => String(x ?? "").toLowerCase().includes(q)))
    : rows;
  const numF = (v: unknown): string => (v == null ? "—" : Number(v).toFixed(1));
  const cols: ColumnsType<Record<string, unknown>> = [
    { title: "接口", dataIndex: "label", key: "label", fixed: "left", width: 140,
      render: (v: unknown) => String(v ?? "") },
    { title: "方法", dataIndex: "method", key: "method", width: 70, render: (v: unknown) => String(v ?? "") },
    { title: "地址", dataIndex: "url", key: "url", width: 220, ellipsis: true, render: (v: unknown) => String(v ?? "") },
    { title: "总数", dataIndex: "total", key: "total", width: 80, render: (v: unknown) => Number(v ?? 0) },
    { title: "成功", dataIndex: "success", key: "success", width: 80, render: (v: unknown) => Number(v ?? 0) },
    { title: "失败", dataIndex: "failed", key: "failed", width: 80, render: (v: unknown) => Number(v ?? 0) },
    { title: "异常", dataIndex: "error", key: "error", width: 80, render: (v: unknown) => Number(v ?? 0) },
    { title: "错误率%", dataIndex: "error_rate", key: "error_rate", width: 90,
      render: (v: unknown) => (Number(v ?? 0) * 100).toFixed(2) },
    { title: "均值", dataIndex: "avg_ms", key: "avg_ms", width: 100, render: (v: unknown) => ms(Number(v ?? 0)) },
    { title: "最小", dataIndex: "min_ms", key: "min_ms", width: 100, render: (v: unknown) => ms(Number(v ?? 0)) },
    { title: "最大", dataIndex: "max_ms", key: "max_ms", width: 100, render: (v: unknown) => ms(Number(v ?? 0)) },
    { title: "P50", dataIndex: "p50_ms", key: "p50_ms", width: 90, render: (v: unknown) => numF(v) },
    { title: "P90", dataIndex: "p90_ms", key: "p90_ms", width: 90, render: (v: unknown) => numF(v) },
    { title: "P95", dataIndex: "p95_ms", key: "p95_ms", width: 90, render: (v: unknown) => numF(v) },
    { title: "P99", dataIndex: "p99_ms", key: "p99_ms", width: 90, render: (v: unknown) => numF(v) },
    { title: "吞吐/s", dataIndex: "throughput", key: "throughput", width: 100,
      render: (v: unknown) => Number(v ?? 0).toFixed(1) },
    { title: "请求字节", dataIndex: "req_bytes", key: "req_bytes", width: 110,
      render: (v: unknown) => Number(v ?? 0) },
    { title: "响应字节", dataIndex: "resp_bytes", key: "resp_bytes", width: 110,
      render: (v: unknown) => Number(v ?? 0) },
  ];
  function exportCsv(): void {
    const headers = ["接口", "方法", "地址", "总数", "成功", "失败", "异常", "错误率%",
      "均值ms", "最小ms", "最大ms", "P50ms", "P90ms", "P95ms", "P99ms", "吞吐/s", "请求字节", "响应字节"];
    const lines = [headers.join(",")];
    for (const r of rows) {
      lines.push([r.label, r.method, r.url, r.total, r.success, r.failed, r.error,
        (Number(r.error_rate ?? 0) * 100).toFixed(2), Number(r.avg_ms ?? 0).toFixed(2),
        Number(r.min_ms ?? 0).toFixed(2), Number(r.max_ms ?? 0).toFixed(2),
        Number(r.p50_ms ?? 0).toFixed(2), Number(r.p90_ms ?? 0).toFixed(2),
        Number(r.p95_ms ?? 0).toFixed(2), Number(r.p99_ms ?? 0).toFixed(2),
        Number(r.throughput ?? 0).toFixed(2), r.req_bytes ?? 0, r.resp_bytes ?? 0].map(csvCell).join(","));
    }
    downloadText("请求统计.csv", lines.join("\r\n"), "text/csv;charset=utf-8");
    message.success("请求统计已导出（CSV/Excel 可打开）");
  }
  return (
    <div>
      <Space size={8} style={{ marginBottom: 8 }} wrap>
        <Input.Search allowClear data-testid="perf-reqstats-search" style={{ width: 240 }}
          placeholder="按接口名 / 地址筛选" value={kw} onChange={(e) => setKw(e.target.value)} />
        <Button size="small" data-testid="perf-reqstats-export" onClick={exportCsv}>导出 Excel（CSV）</Button>
      </Space>
      {shown.length === 0 ? (
        <Typography.Text type="secondary" data-testid="perf-reqstats-nofilter">
          没有匹配「{kw.trim()}」的接口统计
        </Typography.Text>
      ) : (
        <Table<Record<string, unknown>> rowKey={(r) => String(r.label ?? "")} size="small"
          pagination={false} dataSource={shown} columns={cols} scroll={{ x: columnsScrollX(cols, 0, 0) }}
          data-testid="perf-tab-reqstats" />
      )}
    </div>
  );
}

/** ② 错误日志：失败原因聚合 {groups, top, details, samples}。无失败 → 全空（空结构，不编造的 0%）。
 *  P0-3：Top 5 失败原因 + 错误样本（请求/响应摘要；存量 run 的 response 段为 null 如实说明）。 */
function ErrorLogTab({ log, samples }: {
  log: Record<string, unknown>; samples: PerfReportErrorSample[];
}) {
  const groups = Array.isArray(log.groups) ? (log.groups as Array<Record<string, unknown>>) : [];
  const details = Array.isArray(log.details) ? (log.details as Array<Record<string, unknown>>) : [];
  const topRaw = Array.isArray(log.top) ? (log.top as Array<Record<string, unknown>>) : [];
  const top = topRaw.length ? topRaw : groups.slice(0, 5);
  const sampleRows: PerfReportErrorSample[] = samples.length
    ? samples
    : details.map((d) => ({
      no: Number(d.no ?? 0), kind: String(d.kind ?? ""), reason: String(d.reason ?? ""),
      status: d.status == null ? null : Number(d.status), label: String(d.label ?? ""),
      request: { method: String(d.method ?? ""), url: String(d.url ?? "") },
      response: null,
    }));
  if (!groups.length) {
    return (
      <Typography.Text type="secondary" data-testid="perf-tab-errlog-empty">
        本次执行没有断言失败，也没有请求异常（这是测量结果，不是缺数据）
      </Typography.Text>
    );
  }
  const statusText = (v: unknown): string =>
    v && typeof v === "object"
      ? `${(v as Record<string, unknown>).status ?? "—"} · ${String((v as Record<string, unknown>).excerpt ?? "")}`
      : "—（存量报告未记录响应摘要）";
  const statusOnly = (v: unknown): string =>
    v && typeof v === "object" && (v as Record<string, unknown>).status != null
      ? String((v as Record<string, unknown>).status) : "—";
  return (
    <div data-testid="perf-tab-errlog">
      <Typography.Text strong>失败原因 Top 5</Typography.Text>
      <div style={{ marginTop: 8 }} data-testid="perf-errlog-top">
        {top.map((g, i) => (
          <div key={i} data-testid="perf-errlog-top-row" style={{ marginBottom: 4 }}>
            <Space>
              <Tag color={g.kind === "请求异常" ? "red" : "orange"}>{String(g.kind ?? "")}</Tag>
              <Typography.Text>{String(g.group ?? "")}</Typography.Text>
              <Typography.Text strong>{Number(g.count ?? 0)} 条</Typography.Text>
            </Space>
          </div>
        ))}
      </div>
      <Typography.Text strong style={{ display: "block", marginTop: 12 }}>失败原因分组</Typography.Text>
      <div style={{ marginTop: 8 }}>
        {groups.map((g, i) => (
          <div key={i} data-testid="perf-errlog-group" style={{ marginBottom: 6 }}>
            <Space>
              <Tag color={g.kind === "请求异常" ? "red" : "orange"}>{String(g.kind ?? "")}</Tag>
              <Typography.Text>{String(g.group ?? "")}</Typography.Text>
              <Typography.Text strong>{Number(g.count ?? 0)} 条</Typography.Text>
            </Space>
          </div>
        ))}
      </div>
      {details.length > 0 && (
        <>
          <Typography.Text strong style={{ display: "block", marginTop: 12 }}>头部明细</Typography.Text>
          <Table<Record<string, unknown>> rowKey={(r) => String(r.no ?? "")} size="small" style={{ marginTop: 8 }}
            pagination={false} dataSource={details} data-testid="perf-errlog-details"
            columns={[
              { title: "#", dataIndex: "no", key: "no", width: 50 },
              { title: "类型", dataIndex: "kind", key: "kind", width: 90,
                render: (v: unknown) => (v === "error" ? "请求异常" : "断言失败") },
              { title: "原因", dataIndex: "reason", key: "reason", ellipsis: true,
                render: (v: unknown) => String(v ?? "") },
              { title: "状态码", dataIndex: "status", key: "status", width: 90,
                render: (v: unknown) => (v == null ? "—" : String(v)) },
            ]} />
        </>
      )}
      <Typography.Text strong style={{ display: "block", marginTop: 12 }}>错误样本</Typography.Text>
      {sampleRows.length === 0 ? (
        <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-errlog-samples-empty"
          style={{ display: "block", marginTop: 6 }}>
          本次报告没有记录错误样本
        </Typography.Text>
      ) : (
        <Table<PerfReportErrorSample> rowKey={(r) => String(r.no ?? 0)} size="small"
          style={{ marginTop: 8 }} pagination={false} dataSource={sampleRows}
          data-testid="perf-errlog-samples"
          columns={[
            { title: "#", dataIndex: "no", key: "no", width: 50 },
            { title: "原因", dataIndex: "reason", key: "reason", ellipsis: true,
              render: (v: unknown) => String(v ?? "未知错误") },
            { title: "请求", key: "req", width: 280, ellipsis: true,
              render: (_: unknown, r: PerfReportErrorSample) => {
                const q = r.request;
                return q ? `${q.method ?? ""} ${q.url ?? ""}`.trim() : "—";
              } },
            { title: "响应状态", key: "status", width: 90,
              render: (_: unknown, r: PerfReportErrorSample) =>
                (r.response ? statusOnly(r.response) : (r.status == null ? "—" : String(r.status))) },
            { title: "响应摘要", key: "excerpt", ellipsis: true,
              render: (_: unknown, r: PerfReportErrorSample) => (r.response ? statusText(r.response).split(" · ").slice(1).join(" · ") || "—" : "—（存量报告未记录响应摘要）") },
          ]} />
      )}
    </div>
  );
}

/** ③ 日志详情：perf_run_sample 逐条（逐秒桶）明细 + 资源实例（本仓仅本地执行实例）
 *  + 日志下载（GET log/download 文本载体，落地 .log）。 */
function LogDetailsTab({ rows, resources, runId, projectId }: {
  rows: PerfReportSampleLog[];
  resources: PerfReportLogResource[];
  runId: string;
  projectId: string;
}) {
  const [resId, setResId] = useState(resources[0]?.id ?? "");
  const [downloading, setDownloading] = useState(false);
  async function downloadLog(): Promise<void> {
    if (downloading) return;
    setDownloading(true);
    try {
      const out = await perfReportApi.logDownload(runId, projectId);
      downloadBlob(new Blob([out.content], { type: out.media_type }), out.filename);
      message.success("日志已下载（" + out.filename + "）");
    } catch { /* client 已 toast */ } finally { setDownloading(false); }
  }
  const cols: ColumnsType<PerfReportSampleLog> = [
    { title: "秒", dataIndex: "second", key: "second", width: 70, render: (v: number) => `第 ${v}s` },
    { title: "请求数", dataIndex: "requests", key: "requests" },
    { title: "成功", dataIndex: "success", key: "success" },
    { title: "失败", dataIndex: "failed", key: "failed" },
    { title: "异常", dataIndex: "error", key: "error" },
    { title: "RPS", dataIndex: "rps", key: "rps", render: (v: number) => v.toFixed(1) },
    { title: "平均耗时", dataIndex: "avg_ms", key: "avg_ms", render: (v: number) => ms(v) },
    { title: "P90", dataIndex: "p90_ms", key: "p90_ms", width: 90,
      render: (v: number | null | undefined) => (v == null ? "—" : ms(v)) },
    { title: "响应字节", dataIndex: "response_bytes", key: "response_bytes", width: 100,
      render: (v: number | null | undefined) => (v == null ? "—" : String(v)) },
    { title: "活跃线程", dataIndex: "active_threads", key: "active_threads", width: 90,
      render: (v: number | null | undefined) => (v == null ? "—" : String(v)) },
  ];
  return (
    <div>
      <Space size={8} style={{ marginBottom: 8 }} wrap>
        {resources.length > 0 && (
          <Select data-testid="perf-log-resource" style={{ width: 240 }}
            value={resId || resources[0].id}
            onChange={setResId}
            options={resources.map((r) => ({ value: r.id, label: r.name }))} />
        )}
        <Button size="small" data-testid="perf-log-download" loading={downloading}
          onClick={() => void downloadLog()}>下载日志</Button>
        {resources.length > 0 && (
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-log-resource-note">
            {resources.find((r) => r.id === (resId || resources[0].id))?.note ?? ""}
          </Typography.Text>
        )}
      </Space>
      {!rows.length ? (
        <Typography.Text type="secondary" data-testid="perf-tab-logdetails-empty">
          本次执行没有逐秒采样日志
        </Typography.Text>
      ) : (
        <Table<PerfReportSampleLog> rowKey={(r) => String(r.second)} size="small"
          pagination={false} dataSource={rows} columns={cols} data-testid="perf-tab-logdetails" />
      )}
    </div>
  );
}

/** ④ 配置：本次执行生成时刻的配置快照（并发/时长/线程组…）。存量 run NULL → 空 dict。 */
function ConfigTab({ snapshot }: { snapshot: Record<string, unknown> }) {
  if (!Object.keys(snapshot).length) {
    return (
      <Typography.Text type="secondary" data-testid="perf-tab-config-empty">
        本次执行没有配置快照（存量报告）
      </Typography.Text>
    );
  }
  // 快照是「执行那一刻怎么配的」的副本：标量逐行画，thread_groups/pools 这类数组折叠成
  // 一段可读文本（JSON.stringify 兜底，不为每种形态各写一个渲染器）。
  const scalarKeys = Object.keys(snapshot).filter(
    (k) => typeof snapshot[k] !== "object" || snapshot[k] === null);
  const adv = snapshot.advanced_config && typeof snapshot.advanced_config === "object"
    ? snapshot.advanced_config as Record<string, unknown> : null;
  return (
    <div data-testid="perf-tab-config">
      <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-config-readonly-note"
        style={{ display: "block", marginBottom: 8 }}>
        只读：以下为本次执行生成时刻的配置快照；cache_script / properties / system_properties
        只保存与导出，本引擎不执行；monitors 仅回显配置（无采集源）。
      </Typography.Text>
      {adv && (
        <div data-testid="perf-config-advanced" style={{ marginBottom: 8 }}>
          <Typography.Text strong>高级配置（只读）</Typography.Text>
          {["connect_timeout_ms", "response_timeout_ms", "granularity", "custom_http_codes"].map((k) => (
            <div key={k} data-testid={"perf-config-adv-" + k}>
              <Typography.Text type="secondary">{k}：</Typography.Text>
              <Typography.Text>{k === "granularity"
                ? `${Number(adv[k] ?? 1)} 秒`
                : adv[k] == null || (Array.isArray(adv[k]) && !(adv[k] as unknown[]).length)
                  ? "—" : JSON.stringify(adv[k])}</Typography.Text>
            </div>
          ))}
        </div>
      )}
      {scalarKeys.map((k) => (
        <div key={k} data-testid="perf-config-row" style={{ marginBottom: 4 }}>
          <Typography.Text type="secondary">{k}：</Typography.Text>
          <Typography.Text>{String(snapshot[k] ?? "")}</Typography.Text>
        </div>
      ))}
      {Object.keys(snapshot).filter((k) => !scalarKeys.includes(k)).map((k) => (
        <div key={k} data-testid="perf-config-row" style={{ marginBottom: 4 }}>
          <Typography.Text type="secondary">{k}：</Typography.Text>
          <Typography.Text>{JSON.stringify(snapshot[k])}</Typography.Text>
        </div>
      ))}
    </div>
  );
}

/** ⑤ 监控详情（对齐 MS report.test_monitor_details）：监控器配置来自执行时快照（0129）。
 *  本仓压测进程未接入 Prometheus 等监控数据源 → state 恒 not_collected：只回显配置，
 *  不画 CPU / Memory / Disk / Network 曲线，也不编聚合表（MS MonitorCard 的图与
 *  Label/Avg/Min/Max 表要有采集数据才画得出来）。 */
function MonitorsTab({ monitors }: { monitors: PerfReportMonitor[] }) {
  if (!monitors.length) {
    return (
      <Card size="small" title="监控详情" data-testid="perf-report-monitors-card">
        <Typography.Text type="secondary" data-testid="perf-report-monitors-empty">
          本次执行没有配置监控器（配置了也只回显配置：本仓未接入 Prometheus 等监控数据源）
        </Typography.Text>
      </Card>
    );
  }
  return (
    <Card size="small" title="监控详情" data-testid="perf-report-monitors-card">
      <Alert type="info" showIcon style={{ marginBottom: 8 }} data-testid="perf-monitor-note"
        message="本仓未接入 Prometheus 等监控数据源：以下只回显执行时的监控器配置，未采集 CPU / Memory / Disk / Network 曲线与聚合表。" />
      <div data-testid="perf-report-monitors">
        {monitors.map((m, i) => (
          <div key={i} data-testid={"perf-report-monitor-" + i} style={{ marginBottom: 8 }}>
            <Space wrap>
              <Typography.Text strong>{m.name}</Typography.Text>
              <Typography.Text type="secondary">{m.ip}:{m.port}</Typography.Text>
              <Tag color="default" data-testid={"perf-monitor-state-" + i}>未采集</Tag>
              {m.description && <Typography.Text type="secondary">{m.description}</Typography.Text>}
            </Space>
            {m.metrics.length > 0 && (
              <Table<Record<string, unknown>> size="small" pagination={false} rowKey={(_, j) => String(j)}
                style={{ marginTop: 4 }}
                dataSource={m.metrics}
                columns={[
                  { title: "指标名", key: "label", width: 220,
                    render: (_: unknown, mt: Record<string, unknown>) => (
                      <Tag data-testid={"perf-monitor-metric-" + i + "-" + m.metrics.indexOf(mt)}>
                        {String(mt.label ?? "")}
                      </Tag>
                    ) },
                  { title: "PromQL", key: "promql",
                    render: (_: unknown, mt: Record<string, unknown>) => (
                      <Typography.Text type="secondary" className="tp-text-sm">
                        {String(mt.promql ?? "—")}</Typography.Text>
                    ) },
                ]} />
            )}
            <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block" }}>
              {m.note}
            </Typography.Text>
          </div>
        ))}
      </div>
    </Card>
  );
}

function Detail() {
  const { runId } = useParams();
  const nav = useNavigate();
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canRead = can(perms, "performance:report:read");
  const canShare = can(perms, "share:link:create");
  // L-4 返回按来源。本页有 5 个入口（`performanceCases.tsx:306/:424` 与
  // `performanceReports.tsx:215/:241/:246`），而返回此前写死 `/performance-cases`：
  // 从**性能报告列表**进来的人（3/5 的入口）被送去另一张表。
  // 来源由入口用 `?from=` 明说，不靠 history 猜（见 shared/deepLink 的 backTarget）。
  // 「回去之后筛选还在」不由这里负责：那两页的筛选在 useState 里，而多页签壳按 pathname
  // 常驻 pane（`layout/TabPanes.tsx`），切走再回来状态本来就没丢 —— 这个按钮只管去对页。
  // sp 只在挂载时代表「这次是怎么进来的」，读一次即可。
  const [sp] = useSearchParams();
  const back = backTarget(sp.get("from"), PERF_REPORT_ORIGINS, "/performance-cases");

  const [report, setReport] = useState<PerfReportDetail | null>(null);
  const [denied, setDenied] = useState<ApiErr | null>(null);
  const [notFound, setNotFound] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [stopping, setStopping] = useState(false);
  // D594「再次执行」：复用 perfApi.run（与列表页 runOne 同一受理口径），进行中禁用防连点。
  const [rerunning, setRerunning] = useState(false);
  // D591「导出」：把后端返回的自包含 HTML 快照落地成文件（页面不拼内容、不补数）。
  const [exporting, setExporting] = useState(false);
  const [exportingZip, setExportingZip] = useState(false);
  // 页签态（W1 四页签）：概览在前，四个新维度依次排；不持久化（切页签是浏览动作，不是状态）。
  const [activeTab, setActiveTab] = useState("overview");
  // D1591：报告详情也可「对比」（MS PerformanceReportView 的「对比」钮，对位列表行内的同用例对比）。
  // 先开同用例报告选择器（只列其它已完成报告），选一份后再开并排对比弹窗。
  // 门沿用页面读位：本仓未设 report:compare 权限位，对比走纯读客户端接口（同列表页注释）。
  const [compareBase, setCompareBase] = useState<{ id: string; case_id: string; case_name: string } | null>(null);
  const [compareIds, setCompareIds] = useState<string[] | null>(null);
  // 轮询定时器句柄：异步化后 queued/running 期间反复拉 detail，必须能在收口/卸载时清干净，
  // 否则一个已终态的页还在后台空转（也挡住 vitest 退出）。
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 停表：清掉还没落地的轮询定时器（收口/卸载/报错都走这里，杜绝后台空转）。
  const clearPoll = useCallback((): void => {
    if (pollTimer.current !== null) { clearTimeout(pollTimer.current); pollTimer.current = null; }
  }, []);

  // 手动「刷新」= 立刻重拉一次并接上轮询判断（load 自己会在非终态时续排下一拍）。
  const load = useCallback(async (): Promise<void> => {
    if (!runId) return;
    clearPoll();
    setLoading(true);
    try {
      const r = await perfReportApi.detail(runId, pid);
      setReport(r); setDenied(null); setNotFound(null); setLoadError(null);
      // 异步化（W1）：queued/running 是「还在跑」，排下一拍轮询到终态为止；三终态收口。
      // 用 setTimeout 链而非 setInterval：上一拍没回来不会叠两拍并发请求。
      if (!TERMINAL_STATUSES.has(r.status)) {
        pollTimer.current = setTimeout(() => { void load(); }, POLL_INTERVAL_MS);
      }
    } catch (e: unknown) {
      setReport(null);
      if (e instanceof ApiErr && e.status === 403) setDenied(e);
      else if (e instanceof ApiErr && e.status === 404) setNotFound(e.message);
      else setLoadError(e instanceof ApiErr ? e.message : "报告加载失败");
    } finally { setLoading(false); }
  }, [runId, pid, clearPoll]);
  useEffect(() => { if (canRead) void load(); return clearPoll; }, [canRead, load, clearPoll]);

  // 停止（W1）：只在 queued/running 给入口；mode 走优雅停（在途请求计入报表，与 MS 缺省一致）。
  // 受理回执 ok 只表示「旗标已写」，最终状态仍以轮询回来的 run 详情为准——这里不预支结论。
  const canStop = can(perms, "performance:case:run");
  const isRunning = report !== null && !TERMINAL_STATUSES.has(report.status);
  async function stopRun(mode: PerfStopMode): Promise<void> {
    if (!runId || stopping) return;
    setStopping(true);
    try {
      await perfApi.stop(runId, { project_id: pid, run_id: runId, mode });
      message.success(mode === "stoptestnow" ? "已请求立即停止" : "已请求停止，等待收口…");
      void load();
    } catch { /* client 已 toast */ } finally { setStopping(false); }
  }
  function confirmStop(): void {
    Modal.confirm({
      title: "停止正在执行的压测？",
      content: "停止后不再发新请求，已在途的请求会跑完并计入本次报告。",
      okText: "停止",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: () => void stopRun("stoptest"),
    });
  }
  /** P0-3 强制停止（stoptestnow）：在途请求跑完但不进报表。与优雅停止分两枚入口。 */
  function confirmForceStop(): void {
    Modal.confirm({
      title: "立即停止正在执行的压测？",
      content: "立即收场：不再发新请求，已在途的请求跑完但不计入本次报告（与优雅停止不同）。",
      okText: "立即停止",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: () => void stopRun("stoptestnow"),
    });
  }

  // D594「再次执行」：用**这份报告所属的用例**再受理一次（后端 perf_case_run 同一端点，
  // 与用例列表的 runOne 同口径：只受理、立即跳新报告详情，那页轮询到终态）。
  // 不复制脚本快照：跑的就是用例当前配置（与「运行」一致）；旧报告原样留在报告列表。
  async function rerun(): Promise<void> {
    if (!report || rerunning) return;
    setRerunning(true);
    try {
      const out = await perfApi.run(report.case_id, { project_id: pid, case_id: report.case_id });
      message.success("压测已受理，正在执行…");
      nav("/performance-reports/" + out.run_id + "?from=performance-reports");
    } catch { /* client 已 toast */ } finally { setRerunning(false); }
  }

  // D591「导出」：把后端返回的**快照 HTML 文本**落地成文件（页面不拼内容、不补数）。
  // 载体与 planReportDetail.exportReport / defect_export 同一手法：downloadBlob 落地为 .html。
  async function exportReport(): Promise<void> {
    if (!report || exporting) return;
    setExporting(true);
    try {
      const out = await perfApi.exportReport(report.id, pid);
      downloadBlob(new Blob([out.content], { type: out.media_type }), out.filename);
      message.success("已导出（" + out.filename + "，含 " + out.sample_count + " 个逐秒采样桶）");
    } catch { /* client 已 toast */ } finally { setExporting(false); }
  }

  /** P0-3 zip 导出：JSON 载体里的 content_b64 解成二进制落 .zip。 */
  async function exportZip(): Promise<void> {
    if (!report || exportingZip) return;
    setExportingZip(true);
    try {
      const out = await perfReportApi.exportZip(report.id, pid);
      if (out.content_b64) {
        downloadBlob(new Blob([decodeB64(out.content_b64) as BlobPart], { type: out.media_type }),
          out.filename);
      } else {
        downloadBlob(new Blob([out.content], { type: out.media_type }), out.filename);
      }
      message.success("已导出报告包（" + out.filename + "）");
    } catch { /* client 已 toast */ } finally { setExportingZip(false); }
  }

  if (!canRead || denied) {
    const err = denied ?? new ApiErr("insufficient_permission", "缺少权限：performance:report:read", 403,
      { perm: "performance:report:read" });
    return <PermEmpty error={err} projectName={project?.name ?? "当前项目"} context="性能执行报告" />;
  }
  if (notFound) {
    return <Alert type="error" showIcon message={notFound} data-testid="perf-report-notfound" />;
  }

  const cols: ColumnsType<PerfReportPoint> = [
    { title: "秒", dataIndex: "second", key: "second", width: 70,
      render: (v: number) => `第 ${v}s` },
    { title: "请求数", dataIndex: "requests", key: "requests" },
    { title: "成功", dataIndex: "success", key: "success" },
    { title: "失败", dataIndex: "failed", key: "failed" },
    { title: "错误", dataIndex: "error", key: "error" },
    { title: "RPS", dataIndex: "rps", key: "rps", render: (v: number) => v.toFixed(1) },
    { title: "平均耗时", dataIndex: "avg_ms", key: "avg_ms", render: (v: number) => ms(v) },
  ];

  return (
    <div className="tp-fill-stack" data-testid="perf-report-detail">
      {/* D1094：窄档（1024 展开侧栏剩 832px）里这一行塞不下「左组 592 + 右组 513」，
          原来不折行的 flex 把标题压成 7 行（62px 宽）。D1094 让两组各自成行、标题不折字：
          flexWrap + 8px gap + alignItems:center，标题 whiteSpace:nowrap。量过 8 档（1440/1280/
          1152/1024 × 侧栏 0/1）：1024 展开头部 142→88、标题 7 行→1 行，其余档均无横向溢出。 */}
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", columnGap: 8, rowGap: 8, padding: "8px 0" }}>
        <Space>
          {/* L-4：按钮文案跟着去处走。写「返回列表」而去处其实是「性能用例」，
              等于让人以为它会带回自己来时那一页 —— 它不会（详见 backTarget）。
              两个词各抄自那一项的菜单叶子（navMenu.tsx:120「性能用例」/:121「性能报告」），
              别在这里另起一套叫法。 */}
          <Button icon={<ArrowLeftOutlined />} data-testid="perf-report-back"
            onClick={() => nav(back)}>
            {back === "/performance-reports"
              ? "返回性能报告"
              : back === "/workbench/creation" ? "返回我创建的"
                : back === "/workbench/focus" ? "返回我关注的"
                  : back === "/workbench/todo" ? "返回我的待办" : "返回性能用例"}
          </Button>
          <Typography.Text strong data-testid="perf-report-title" style={{ whiteSpace: "nowrap" }}>{report ? report.case_name + " · 执行报告" : "性能执行报告"}</Typography.Text>
          {report && (() => {
            const m = STATUS_META[report.status] ?? { color: "default", label: report.status };
            return <Tag color={m.color} data-testid="perf-report-status">{m.label}</Tag>;
          })()}
          {canShare && report && (
            <ShareButton projectId={pid} targetType="perf_report" targetId={report.id}
              title={(report.case_name ?? "压测报告") + " · 执行报告"} />
          )}
        </Space>
        <Space>
          {/* 停止（W1 异步化）：只在 queued/running 且有权（performance:case:run）时给入口——
              无权限的按钮不渲染、不是置灰（口径纪律）。终态后这一格自然消失。 */}
          {canStop && isRunning && (
            <>
              <Button danger data-testid="perf-report-stop" loading={stopping}
                onClick={confirmStop}>停止</Button>
              <Button danger type="primary" data-testid="perf-report-force-stop" loading={stopping}
                onClick={confirmForceStop}>立即停止</Button>
            </>
          )}
          {/* D594「再次执行」：终态报告可一键重跑同一用例（跳新报告详情）；运行中不给——
              同一用例再受理一次没有意义，且本页正在轮询。无 run 位不渲染（口径纪律）。 */}
          {canStop && !isRunning && (
            <Button type="primary" icon={<PlayCircleOutlined />} data-testid="perf-report-rerun"
              loading={rerunning} onClick={() => void rerun()}>再次执行</Button>
          )}
          {/* D591「导出」：单份报告的可交付成品文件（自包含 HTML，可离线打开/打印为 PDF）。
               权限同详情页（performance:report:read，canRead 为真才到这）；无报告不渲染。 */}
          {/* D1591：终态报告给「对比」——MS PerformanceReportView 的「对比」钮（READ+COMPARE）。
              本仓对比是纯读客户端接口，门沿用页面读位；运行中的报告没有可比的终态数据，不渲染。 */}
          {report && !isRunning && (
            <Button icon={<HistoryOutlined />} data-testid="perf-report-compare"
              onClick={() => setCompareBase({ id: report.id, case_id: report.case_id, case_name: report.case_name })}>对比</Button>
          )}
          {report && (
            <Button icon={<DownloadOutlined />} data-testid="perf-report-export"
              loading={exporting} onClick={() => void exportReport()}>导出</Button>
          )}
          {report && (
            <Button icon={<DownloadOutlined />} data-testid="perf-report-export-zip"
              loading={exportingZip} onClick={() => void exportZip()}>导出 ZIP</Button>
          )}
          {report && (
            <Button data-testid="perf-report-print" onClick={() => window.print()}>打印 / PDF</Button>
          )}
          <Button icon={<ReloadOutlined />} data-testid="perf-report-reload" onClick={() => void load()}>刷新</Button>
        </Space>
      </div>
      {/* 运行中提示：queued/running 时本页在轮询，这条让「它在动」可见（不是死页面）。 */}
      {isRunning && (
        <Alert type="info" showIcon data-testid="perf-report-running"
          message={report?.status === "queued"
            ? "压测已入队，正在等待执行；本页会自动刷新到出结果。"
            : "压测执行中，本页会自动刷新；可随时停止。"} />
      )}
      {/* L-4 第二条腿的后半句：「该报告不在报告中心」。计划点名要写这句，是因为
          从性能用例的「最近结果」徽标进来的人，下一站自然会去「全部报告」找它 ——
          那里永远找不到（报告中心读执行记录表，压测结果落在性能自己的结果表里，
          两边没有一行重叠）。这句话只在**这一页**说才有意义：人正处在「我要去找下一份
          同类报告」的时刻。口径与后端对得上：`execution/report_services.py:62` 的报告
          类型表虽留着「性能测试报告」一项，但压测从不往执行记录里写行（性能模块对
          `run_record` 零引用），那条值从来没被发出去过。措辞避开表名
          （pageCopyVocab 的口径：实现名只泄漏、不交流）。
          「去性能报告列表」这一跳只在来源不是那一页时给：刚从列表点进来的人还站在那儿，
          再递一张回程票是噪音（也是同一屏里第二个指向同处的控件）。 */}
      <div style={{ padding: "0 0 8px" }} data-testid="perf-report-where">
        <Typography.Text type="secondary">
          这条结果只在性能报告里，报告中心不收压测（那边是接口 / 场景 / UI / ADB 的执行结论）。
          {back !== "/performance-reports" && (
            <Button type="link" size="small" style={{ padding: "0 0 0 4px" }}
              data-testid="perf-report-goto-list"
              onClick={() => nav("/performance-reports")}>看全部性能报告</Button>
          )}
        </Typography.Text>
      </div>
      {loadError && <Alert type="error" showIcon message={loadError} />}
      {loading && !report ? <Spin data-testid="perf-report-loading" /> : report ? (
        // 七页签对齐 MS PerformanceReportView.vue：测试概览（原有卡，testid/口径句一字未动）/
        // 测试详情 / 请求统计 / 错误记录 / 日志详情 / 监控详情 / 测试配置。
        // 监控详情：配置回显 + 如实说未采集（不画假曲线）；页签内容全部来自同一次 detail 出参，不另发请求。
        <Tabs activeKey={activeTab} onChange={setActiveTab} data-testid="perf-report-tabs"
          items={[
            { key: "overview", label: "测试概览", children: (
              <>
          <Card size="small" title="汇总指标" data-testid="perf-report-summary">
            {/* D1170：栅格按容器实宽切（不是视口）：容器查询在 .tp-perfstat 外层上，
                9 张卡在 1440 折叠 / 1280 折叠等宽档是一行九格，窄档 3×3，
                不再出现原 auto-fit 的 7+2 孤行。档位与实测数字见 styles.css 的 D1170 注释。 */}
            <div className="tp-perfstat">
              <div className="tp-perfstat__grid">
                {/* 总请求沿用 antd Statistic 默认的千分位（1,200）：拿掉 Statistic 不等于丢分隔。 */}
                <PerfStatCard label="总请求" value={perfStatNum(report.total_requests)}
                  accent={tpv.text[1]} testId="perf-stat-total" />
                <PerfStatCard label="成功" value={perfStatNum(report.success)} accent={tpv.func.success} />
                <PerfStatCard label="失败" value={perfStatNum(report.failed)} accent={tpv.func.error} />
                <PerfStatCard label="错误" value={perfStatNum(report.error)} accent={tpv.func.warning} />
                <PerfStatCard label="RPS" value={perfStatNum(Number(report.rps.toFixed(1)))} accent={tpv.primary[600]} />
                <PerfStatCard label="错误率" value={perfStatNum(Number((report.error_rate * 100).toFixed(2)))} unit="%"
                  accent={tpv.func.warning} />
                <PerfStatCard label="平均耗时" value={perfStatNum(Number(report.avg_ms.toFixed(1)))} unit="ms"
                  accent={tpv.tag.blue.fg} />
                <PerfStatCard label="并发 / 持续" value={`${report.concurrency} / ${report.duration_seconds}s`}
                  accent={tpv.tag.cyan.fg} />
                {/* D309：实际耗时（PerfRun.actual_seconds 一直在库里、页面此前不提）。
                    「持续 60s 却只跑了 12s」是压测最该被看见的一件事——引擎提前失败退出时
                    它与计划时长差得最远，只给计划时长等于把这条信息藏掉。 */}
                <PerfStatCard label="实际耗时" value={perfStatNum(Number(report.actual_seconds.toFixed(1)))} unit="s"
                  accent={tpv.text[2]} testId="perf-stat-actual" />
              </div>
            </div>
            <div style={{ marginTop: 12 }}>
              {/* p95/p99 的确定性答案：samples_enough=false 时分位的 0.0 是引擎占位
                  （_percentile 空列表 → 0.0），这里画「样本不足」——二选一选了「样本不足」，
                  因为「—」分不清是没测还是测了 0。 */}
              <Typography.Text type="secondary" data-testid="perf-report-percentiles">
                {report.samples_enough ? (
                  <>耗时分位：P50 {ms(report.p50_ms)} · P90 {ms(report.p90_ms)} · P95 {ms(report.p95_ms)} · P99 {ms(report.p99_ms)}
                    （最小 {ms(report.min_ms)} / 最大 {ms(report.max_ms)}）</>
                ) : "耗时分位：样本不足（总请求为 0，分位列的 0 是占位，不是测出来的耗时）"}
              </Typography.Text>
            </div>
            {report.error_message && <Alert type="warning" showIcon message={report.error_message} style={{ marginTop: 8 }} />}
            <div style={{ marginTop: 8 }}>
              <Typography.Text type="secondary">执行时间：{fmtTime(report.created_at) || "—"}</Typography.Text>
            </div>
            <div style={{ marginTop: 4 }}>
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-report-summary-note">
                {report.summary_note}
              </Typography.Text>
            </div>
          </Card>

          <Card size="small" title="错误分布" data-testid="perf-report-errdist-card">
            <ErrorDistribution report={report} />
          </Card>

          <Card size="small" title="执行环境与资源池" data-testid="perf-report-env-card">
            <EnvironmentSection report={report} />
          </Card>

          <Card size="small" title="每秒 RPS" data-testid="perf-report-chart-card">
            <RpsChart samples={report.time_series} />
          </Card>

          {/* D590：RPS 柱图之上补三条逐秒曲线。RpsChart 保留不动——它画的是「这一秒
              发了多少」的量级，柱比线好读；曲线补的是它的三个盲区（请求数 / 错误率 /
              响应耗时走势）。两张图数据同源（time_series），不会互相矛盾。 */}
          <Card size="small" title="逐秒曲线" data-testid="perf-report-line-card">
            <Suspense fallback={<Spin size="small" />}>
              <RunCharts points={report.time_series} p90Ms={report.p90_ms} avgMs={report.avg_ms} />
            </Suspense>
          </Card>

          <Card size="small" title="每秒采样明细" data-testid="perf-report-samples">
            <Table<PerfReportPoint> rowKey={(r) => String(r.second)} size="small"
              pagination={false} dataSource={report.time_series} columns={cols} />
          </Card>
              </>
            ) },
            { key: "testdetails", label: "测试详情",
              children: (
                <TestDetailsCharts points={report.time_series ?? []}
                  requestStats={report.request_stats ?? []} />
              ) },
            { key: "reqstats", label: "请求统计",
              children: <RequestStatsTab rows={report.request_stats ?? []} /> },
            { key: "errlog", label: "错误记录",
              children: <ErrorLogTab log={report.error_log ?? {}}
                samples={report.error_samples ?? []} /> },
            { key: "logdetails", label: "日志详情",
              children: <LogDetailsTab rows={report.sample_logs ?? []}
                resources={report.log_resources ?? []} runId={report.id} projectId={pid} /> },
            { key: "monitor", label: "监控详情",
              children: <MonitorsTab monitors={report.monitors ?? []} /> },
            { key: "config", label: "测试配置",
              children: <ConfigTab snapshot={report.config_snapshot ?? {}} /> },
          ]} />
      ) : (
        <Alert type="info" showIcon message="没有可展示的报告数据" />
      )}
      {/* D1591：对比弹层 —— 先选同用例的其它已完成报告，再开并排对比（与报告列表同一份组件/口径）。 */}
      {compareBase && (
        <SameCaseComparePicker base={compareBase} projectId={pid}
          onClose={() => setCompareBase(null)}
          onPick={(otherId) => {
            const baseId = compareBase.id;
            setCompareBase(null);
            setCompareIds([baseId, otherId]);
          }} />
      )}
      {compareIds && (
        <CompareModal runIds={compareIds} projectId={pid} onClose={() => setCompareIds(null)} />
      )}
    </div>
  );
}

export default function PerformanceReportPage() {
  return (
    <DetailPage testId="page-performance-report" title="性能报告详情"
      desc="汇总指标与每秒采样，数据来自真实 HTTP 压测。">
      <ProjectGate><Detail /></ProjectGate>
    </DetailPage>
  );
}
