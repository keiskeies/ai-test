// 性能报告对比内容 + 独立可分享页（MS compare 对齐）。
//
// 同一份对比视图被两处消费：
// 1. `pages/performanceReports.tsx` 的「对比」弹窗（ModalShell 包裹本文件的 CompareReportsBody）；
// 2. 独立路由 `/performance-reports/compare?left=<reportId>&right=<reportId>`（本文件默认导出，
//    由 app.tsx 挂到现有路由表——app.tsx 属共享文件，本轮按规则未改，见交付报告 NEEDS SHARED）。
//
// 口径与旧 CompareModal 逐字一致：两份报告属于不同用例时明说「指标差异可能来自请求内容/配置」，
// 同用例才画「差异来自执行时刻的配置/环境」；不伪造任何指标，缺参/同报告直接给错误空态。
import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Alert, Card, Collapse, Spin, Table, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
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

/** D1090：MS OverviewCompareCard 的一行一份报告形状 —— 8 列逐字照抄 MS 列名：
 *  名称 / 创建时间 / Max Users / Avg.Transactions / Errors / Avg.Response Time /
 *  90% Response Time / Avg.Bandwidth。MS 的列值是字符串，这里每格都带单位或百分比：
 *  - Max Users ← 本站 concurrency（并发数，MS 同卡单位 VU）
 *  - Avg.Transactions ← 本站 rps（本站报告列表的「TPS」列就是同一个字段，同单位 TPS）
 *  - Errors ← error_rate（后端 err/total，已含 failed+error）；总请求为 0 时画 — 不画 0%
 *  - Avg.Response Time / 90% Response Time ← avg_ms / p90_ms 换算成秒（与列表「响应(s)」
 *    同一把 (v/1000).toFixed(3) 的尺，MS 这两格也是秒）
 *  - Avg.Bandwidth ← 本站没有汇总带宽字段（PerfRun 上无带宽；逐秒 samples.response_bytes
 *    存量全是 null），这里固定画 NO_DATA「—」；**不画 0**，也不拿请求数凑一个假带宽。 */
const BW_NO_DATA_NOTE = "带宽汇总尚未采集";

function secondsText(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return NO_DATA;
  return (ms / 1000).toFixed(3) + " s";
}

/** 表头是 MS 英文原词，词间在窄档会折行；只在词界（空格）折，不能把 Transactions /
 *  Response / Bandwidth 从词中间砍断（1024 实测曾出现 Avg.Transacti/ons）。
 *  `<wbr/>` 给浏览器一个**可断**点，宽档仍是一整行。 */
function head(part: string, rest?: React.ReactNode) {
  return rest ? <span>{part}<wbr />{rest}</span> : <span>{part}</span>;
}

function overviewColumns(dense: boolean): ColumnsType<PerfRun> {
  const cols: ColumnsType<PerfRun> = [
    // 柔性列：吃掉容器剩余宽度（同报告列表「用例」列，宽度不写死）。窄档给地板 140，
    // 放不下的长用例名走 ellipsis（title 仍给全名），不会把行撑成两行。
    // D1400：窄档创建时间列由 122→138（内容区 122 ≥ 116.4），名称地板 140→124 让出 16px；
    // 窄档固定列合计仍是 804，不改变 1024 展开 806 的宽度账。
    { title: "名称", key: "name", width: dense ? 124 : undefined, ellipsis: true,
      render: (_: unknown, r: PerfRun) => r.name ?? r.case_name },
    { title: "创建时间", dataIndex: "created_at", key: "created_at", width: dense ? 138 : 156,
      render: (v: string | null | undefined) => fmtTime(v, { seconds: !dense }) ?? NO_DATA },
    { title: "Max Users", dataIndex: "concurrency", key: "concurrency", width: dense ? 68 : 88,
      // 缺并发时走全站 NO_DATA「-」而不是 antd 默认的空串（同页缺值口径一致）。
      render: (v: number | null | undefined) => (v == null ? NO_DATA : v) },
    { title: head("Avg.", "Transactions"), dataIndex: "rps", key: "rps", width: dense ? 104 : 120,
      render: (v: number) => v.toFixed(1) },
    { title: "Errors", dataIndex: "error_rate", key: "error_rate", width: dense ? 70 : 72,
      render: (v: number, r: PerfRun) => (r.total_requests > 0 ? (v * 100).toFixed(2) + "%" : NO_DATA) },
    { title: head("Avg.", "Response Time"), dataIndex: "avg_ms", key: "avg_ms", width: dense ? 100 : 130,
      render: (v: number) => secondsText(v) },
    { title: head("90% ", "Response Time"), dataIndex: "p90_ms", key: "p90_ms", width: dense ? 104 : 134,
      render: (v: number) => secondsText(v) },
    { title: head("Avg.", "Bandwidth"), key: "bandwidth", width: dense ? 96 : 112,
      render: () => <span title={BW_NO_DATA_NOTE}>{NO_DATA}</span> },
  ];
  // D1251：1440/1280 宽档同样折行——「创建时间」列 156px，默认数据格左右各 12px 后
  // 内容区 132px，而带秒的「2026-12-02 17:57:31」天然宽 134.3px → 两行、行高 59px。
  // 这一列数据格在宽/窄档统一把左右内边距收到 8px（156−16=140 ≥134.3；窄档 122 ≥116.4），
  // 一行回到 38px。其余列不动。
  const sized = cols.map((c) => (
    c.key === "created_at"
      ? { ...c, onCell: () => ({ style: { paddingLeft: 8, paddingRight: 8 } }) }
      : c
  ));
  if (!dense) return sized;
  // 1024 展开实测：antd small 表默认 12px/12px 内边距把内容区压到 80px，
  // "Avg.Transactions" 的 Transactions（77px）与 "Avg.Bandwidth" 的 Bandwidth 被从词
  // 中间折行（Avg.Transacti/ons）。窄档把表头左右内边距收到 8px，多回 8px 内容宽，
  // <wbr/> 才落在词界上。数据格内边距除创建时间列（见上）外不动。
  // D1400：D1251 只收了左右内边距；窄档创建时间列 122px 时内容区只有 106px，小于
  // 无秒串「2026-12-02 17:57」实测 116.4px（14px Inter/sans）→ 依旧两行、整行 59px。
  // 现改为 138px：138−16=122 ≥ 116.4；从名称列地板让 16px（140→124），列宽合计不变。
  return sized.map((c) => ({
    ...c,
    onHeaderCell: () => ({ style: { paddingLeft: 8, paddingRight: 8 } }),
  }));
}

/** D1090：Overview 卡 = MS 的 8 列一行一报告；原来「指标为行」的补充指标表收进
 *  默认收起的「更多指标（本站补充）」折叠区（这些是 TP 自有列，MS Overview 没有），
 *  既保留原有可读信息，又不让首屏再多一张表。
 *  窄档判据看**本卡表容器自身宽度**（不看 window）：弹窗与独立页共用本体，两处容器
 *  宽度不同；useNarrowColumns 只看窗口会在 840 弹窗里误判成宽档。
 *  两支列宽账（真浏览器实测，见 D1090 提交说明）：宽档固定列合计 812 + 名称柔性；
 *  窄档固定列 664 + 名称 140 = 804 ≤ 1024 展开时 .ant-table-content 的 806。 */
function OverviewCard({ reports }: { reports: PerfRun[] }) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  // jsdom 无 ResizeObserver → 保持宽档（与 useNarrowColumns 的 matchMedia 桩口径一致），
  // 测试里看到的就是 1440 桌面列集。
  const [dense, setDense] = useState(false);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    // 1090 = 宽档固定列 812 + 名称至少 278 的阈值；实测 1280 折叠 1168 起为宽档，
    // 1062（1280 展开）以下进窄档。
    const apply = () => setDense(el.clientWidth < 1090);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <Card size="small" title="Overview" data-testid="perf-compare-overview-card">
      <div ref={wrapRef}>
        <Table size="small" rowKey="id" pagination={false} data-testid="perf-compare-table"
          dataSource={reports} columns={overviewColumns(dense)}
          onRow={(r) => ({ "data-testid": "perf-compare-overview-row", "data-run-id": r.id } as React.HTMLAttributes<HTMLTableRowElement> & { "data-run-id": string })} />
      </div>
      <Typography.Text type="secondary" className="tp-text-xs" data-testid="perf-compare-overview-note"
        style={{ display: "block", marginTop: 8 }}>
        单位与口径：Max Users = 并发（VU）· Avg.Transactions = TPS（本站 rps）· Errors = 失败+错误占比 ·
        Response Time 两列为秒（由毫秒换算）· Avg.Bandwidth：{BW_NO_DATA_NOTE}，画 {NO_DATA} 不画 0。
      </Typography.Text>
      <Collapse size="small" ghost style={{ marginTop: 8 }} data-testid="perf-compare-extra-metrics"
        items={[{
          key: "more",
          label: <span className="tp-text-sm">更多指标（本站补充）</span>,
          children: (
            <Table size="small" rowKey="metric" pagination={false} data-testid="perf-compare-extra-table"
              dataSource={METRICS.map(([label]) => ({ metric: label }))}
              columns={[
                { title: "指标", dataIndex: "metric", width: 150 },
                { title: reports[0].name ?? reports[0].case_name, key: "a",
                  render: (_: unknown, row) => METRICS.find(([label]) => label === row.metric)?.[1](reports[0]) },
                { title: reports[1].name ?? reports[1].case_name, key: "b",
                  render: (_: unknown, row) => METRICS.find(([label]) => label === row.metric)?.[1](reports[1]) },
              ]} />
          ),
        }]} />
    </Card>
  );
}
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
          {/* D1090：MS 对比页是三张卡（Overview / Load / Response Time）。Overview 卡按
              MS OverviewCompareCard 换成 8 列一行一份报告；原来的指标为行表收进同一张卡里
              默认收起的「更多指标（本站补充）」。两张图各自的卡见 CompareCharts 的 cards 开关。 */}
          <OverviewCard reports={reports} />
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
