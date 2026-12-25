// 性能报告对比内容 + 独立可分享页（MS compare 对齐）。
//
// 同一份对比视图被两处消费：
// 1. `pages/performanceReports.tsx` 的「对比」弹窗（ModalShell 包裹本文件的 CompareReportsBody）；
// 2. 独立路由 `/performance-reports/compare?left=<reportId>&right=<reportId>`（本文件默认导出，
//    由 app.tsx 挂到现有路由表——app.tsx 属共享文件，本轮按规则未改，见交付报告 NEEDS SHARED）。
//
// 口径与旧 CompareModal 逐字一致：两份报告属于不同用例时明说「指标差异可能来自请求内容/配置」，
// 同用例才画「差异来自执行时刻的配置/环境」；不伪造任何指标，缺参/同报告直接给错误空态。
import { Suspense, lazy, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Alert, Card, Spin, Table, Typography } from "antd";
import { perfApi } from "../../api/performance";
import type { PerfRun } from "../../api/performance";
import { useAuth } from "../../auth/store";
import ProjectGate, { PageHead } from "../../layout/ProjectGate";
import EmptyState from "../../ui/EmptyState";
import { NO_DATA } from "../../shared/numfmt";
import { fmtTime } from "../../shared/timefmt";

// 结果状态词表（与性能报告列表/详情同一份中文；本文件导出给 performanceReports 复用，
// 避免两处各写一套中文导致同一状态在弹窗和列表里叫两个名字）。
export const STATUS: Record<string, { color: string; label: string }> = {
  queued: { color: "default", label: "排队中" },
  running: { color: "processing", label: "运行中" },
  passed: { color: "success", label: "通过" },
  failed: { color: "error", label: "失败" },
  error: { color: "warning", label: "错误" },
};

// D603：对比曲线带 echarts，只在真正渲染对比视图时按需加载。
const CompareCharts = lazy(() => import("./CompareCharts"));

/** 对比指标表的行定义：标签 + 取值函数（与旧 CompareModal 逐项一致）。 */
const METRICS: Array<[string, (r: PerfRun) => string]> = [
  ["结果", (r) => STATUS[r.status]?.label ?? r.status],
  // D1011：MS 对比页 Overview 卡有 createTime 列，指标表补同一行（只多一行，不是新增假数据）。
  ["创建时间", (r) => fmtTime(r.created_at) ?? NO_DATA],
  ["总请求", (r) => String(r.total_requests)],
  ["成功", (r) => String(r.success)],
  ["失败 / 错误", (r) => `${r.failed} / ${r.error}`],
  ["RPS", (r) => r.rps.toFixed(1)],
  ["错误率", (r) => (r.error_rate * 100).toFixed(2) + "%"],
  ["成功率", (r) => (r.total_requests > 0
    ? ((r.success / r.total_requests) * 100).toFixed(2) + "%"
    : NO_DATA)],
  ["平均耗时", (r) => r.avg_ms.toFixed(1) + " ms"],
  ["P50", (r) => r.p50_ms.toFixed(1) + " ms"],
  ["P90", (r) => r.p90_ms.toFixed(1) + " ms"],
  ["P95", (r) => r.p95_ms.toFixed(1) + " ms"],
  ["P99", (r) => r.p99_ms.toFixed(1) + " ms"],
  ["并发", (r) => String(r.concurrency)],
  ["实际耗时", (r) => r.actual_seconds.toFixed(1) + " s"],
];

/** 两份报告的并排指标 + 叠加时间轴。缺参/同报告/加载失败/加载中各有明确状态。 */
export function CompareReportsBody({ leftId, rightId, projectId }: {
  leftId: string;
  rightId: string;
  projectId: string;
}) {
  const [reports, setReports] = useState<PerfRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const missing = !leftId || !rightId;
  const same = !missing && leftId === rightId;

  useEffect(() => {
    let alive = true;
    setReports(null); setError(null);
    if (missing || same) return undefined;
    void Promise.all([perfApi.report(leftId, projectId), perfApi.report(rightId, projectId)])
      .then((rows) => { if (alive) setReports(rows); })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : "对比报告加载失败"); });
    return () => { alive = false; };
  }, [leftId, rightId, projectId, missing, same]);

  if (missing) {
    return (
      <EmptyState variant="error" testId="perf-compare-missing-params"
        title="对比需要两份性能报告"
        desc="URL 需同时带 left 与 right 两个报告 ID：/performance-reports/compare?left=<报告ID>&right=<报告ID>。" />
    );
  }
  if (same) {
    return (
      <EmptyState variant="error" testId="perf-compare-same-id"
        title="两份报告不能是同一份"
        desc="left 与 right 指向同一份报告时没有可对比的差异，请换另一份报告。" />
    );
  }

  return (
    <>
      {error && <Alert type="error" showIcon data-testid="perf-compare-error" message={error} />}
      {!reports && !error && <Typography.Text>正在加载两份报告…</Typography.Text>}
      {reports && (
        <>
          {reports[0].case_id !== reports[1].case_id && (
            <Alert type="info" showIcon data-testid="perf-compare-diff-case" style={{ marginBottom: 10 }}
              message="两份报告来自不同用例：指标差异可能来自请求内容/配置本身，不是同一负载下的对比" />
          )}
          {reports[0].case_id === reports[1].case_id && (
            <Typography.Text type="secondary" className="tp-text-sm"
              data-testid="perf-compare-same-case-note" style={{ display: "block", marginBottom: 10 }}>
              同用例对比：两份报告属于同一用例「{reports[0].case_name}」，差异来自执行时刻的配置/环境
            </Typography.Text>
          )}
          {/* D1011：MS 对比页是三张卡（Overview / Load / Response Time）。这里把既有并排
              指标表收进 Overview 卡，指标口径与 testid 一字未改；两张图各自的卡见
              CompareCharts 的 cards 开关（对比页与列表「对比」弹窗共用本体内，两处同卡）。 */}
          <Card size="small" title="Overview" data-testid="perf-compare-overview-card">
            <Table size="small" rowKey="metric" pagination={false} data-testid="perf-compare-table"
              dataSource={METRICS.map(([label]) => ({ metric: label }))}
              columns={[
                { title: "指标", dataIndex: "metric", width: 150 },
                { title: reports[0].name ?? reports[0].case_name, key: "a",
                  render: (_: unknown, row) => METRICS.find(([label]) => label === row.metric)?.[1](reports[0]) },
                { title: reports[1].name ?? reports[1].case_name, key: "b",
                  render: (_: unknown, row) => METRICS.find(([label]) => label === row.metric)?.[1](reports[1]) },
              ]} />
          </Card>
          <div style={{ marginTop: 16 }}>
            <Suspense fallback={<Spin style={{ display: "block", margin: "24px auto" }} />}>
              <CompareCharts cards
                a={{ label: reports[0].name ?? reports[0].case_name, samples: reports[0].samples }}
                b={{ label: reports[1].name ?? reports[1].case_name, samples: reports[1].samples }} />
            </Suspense>
          </div>
        </>
      )}
    </>
  );
}

/** 独立对比页（供 app.tsx 路由 `performance-reports/compare` 挂载；默认导出）。 */
function ComparePageInner() {
  const { project } = useAuth();
  const [sp] = useSearchParams();
  if (!project) return null;
  const left = sp.get("left") ?? "";
  const right = sp.get("right") ?? "";
  return (
    <div className="tp-fill tp-fill-body" data-testid="performance-compare-body">
      <CompareReportsBody leftId={left} rightId={right} projectId={project.id} />
    </div>
  );
}

export default function PerformanceComparePage() {
  return (
    <div data-testid="page-performance-compare" className="tp-fill-stack">
      <PageHead title="性能报告对比" desc="并排查看两份性能报告的指标与逐秒曲线（同用例对比或跨用例差异排查）。" />
      <ProjectGate><ComparePageInner /></ProjectGate>
    </div>
  );
}
