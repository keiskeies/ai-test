// 性能执行报告详情（D293；4.4/G29 增强）：汇总卡 + 错误分布 + 每秒采样表 + 纯 SVG 柱状图
// + 执行环境/资源池（零新依赖、零新图表库）。
// 数据腿切到 GET /performance-reports/{id}/detail（report_services.py）：汇总字段与
// /performance-runs 列表行是同一行 perf_run 的同一次 SELECT——「与列表汇总一致」不靠
// 两边算得一样，靠根本不重算。空样本场次分位是 0.0 占位（引擎 _percentile 空→0.0），
// 页面按 samples_enough 画「样本不足」，不画 0（计划 D10）；错误分布空列表同理不画假柱。
import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Alert, Button, Card, Space, Spin, Statistic, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ArrowLeftOutlined, ReloadOutlined } from "../ui/icons";
import ShareButton from "../ui/ShareButton";
import ProjectGate from "../layout/ProjectGate";
import DetailPage from "../ui/DetailPage";
import PermEmpty from "../components/PermEmpty";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import { perfReportApi } from "../api/perfReport";
import type { PerfReportDetail, PerfReportPoint } from "../api/perfReport";
import { fmtTime } from "../shared/timefmt";

const STATUS_META: Record<string, { color: string; label: string }> = {
  passed: { color: "success", label: "通过" },
  failed: { color: "error", label: "失败" },
  error: { color: "warning", label: "错误" },
};

function ms(v: number): string {
  return Number(v || 0).toFixed(1) + " ms";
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

function Detail() {
  const { runId } = useParams();
  const nav = useNavigate();
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canRead = can(perms, "performance:report:read");
  const canShare = can(perms, "share:link:create");

  const [report, setReport] = useState<PerfReportDetail | null>(null);
  const [denied, setDenied] = useState<ApiErr | null>(null);
  const [notFound, setNotFound] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    if (!runId) return;
    setLoading(true);
    try {
      const r = await perfReportApi.detail(runId, pid);
      setReport(r); setDenied(null); setNotFound(null); setLoadError(null);
    } catch (e: unknown) {
      setReport(null);
      if (e instanceof ApiErr && e.status === 403) setDenied(e);
      else if (e instanceof ApiErr && e.status === 404) setNotFound(e.message);
      else setLoadError(e instanceof ApiErr ? e.message : "报告加载失败");
    } finally { setLoading(false); }
  }, [runId, pid]);
  useEffect(() => { if (canRead) void load(); }, [canRead, load]);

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
      <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 0" }}>
        <Space>
          <Button icon={<ArrowLeftOutlined />} data-testid="perf-report-back"
            onClick={() => nav("/performance-cases")}>返回用例列表</Button>
          <Typography.Text strong>{report ? report.case_name + " · 执行报告" : "性能执行报告"}</Typography.Text>
          {report && (() => {
            const m = STATUS_META[report.status] ?? { color: "default", label: report.status };
            return <Tag color={m.color} data-testid="perf-report-status">{m.label}</Tag>;
          })()}
          {canShare && report && (
            <ShareButton projectId={pid} targetType="perf_report" targetId={report.id}
              title={(report.case_name ?? "压测报告") + " · 执行报告"} />
          )}
        </Space>
        <Button icon={<ReloadOutlined />} data-testid="perf-report-reload" onClick={() => void load()}>刷新</Button>
      </div>
      {loadError && <Alert type="error" showIcon message={loadError} />}
      {loading && !report ? <Spin data-testid="perf-report-loading" /> : report ? (
        <>
          <Card size="small" title="汇总指标" data-testid="perf-report-summary">
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
              <Statistic title="总请求" value={report.total_requests} data-testid="perf-stat-total" />
              <Statistic title="成功" value={report.success} valueStyle={{ color: "#52c41a" }} />
              <Statistic title="失败" value={report.failed} valueStyle={{ color: "#ff4d4f" }} />
              <Statistic title="错误" value={report.error} valueStyle={{ color: "#fa8c16" }} />
              <Statistic title="RPS" value={Number(report.rps.toFixed(1))} />
              <Statistic title="错误率" value={Number((report.error_rate * 100).toFixed(2))} suffix="%" />
              <Statistic title="平均耗时" value={Number(report.avg_ms.toFixed(1))} suffix="ms" />
              <Statistic title="并发 / 持续" value={`${report.concurrency} / ${report.duration_seconds}s`} />
              {/* D309：实际耗时（PerfRun.actual_seconds 一直在库里、页面此前不提）。
                  「持续 60s 却只跑了 12s」是压测最该被看见的一件事——引擎提前失败退出时
                  它与计划时长差得最远，只给计划时长等于把这条信息藏掉。 */}
              <Statistic title="实际耗时" data-testid="perf-stat-actual"
                value={Number(report.actual_seconds.toFixed(1))} suffix="s" />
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

          <Card size="small" title="每秒采样明细" data-testid="perf-report-samples">
            <Table<PerfReportPoint> rowKey={(r) => String(r.second)} size="small"
              pagination={false} dataSource={report.time_series} columns={cols} />
          </Card>
        </>
      ) : (
        <Alert type="info" showIcon message="没有可展示的报告数据" />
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
