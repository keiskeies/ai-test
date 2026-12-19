// 公开分享页（D202）：/share/:token，不登录、不挂 ProjectGate。
// 后端只回最小快照载荷；这里逐字渲染，不补齐任何后端没给的数据。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Card, Descriptions, Input, Space, Table, Tag, Typography } from "antd";
import { useParams } from "react-router-dom";
import { ApiErr } from "../api/client";
import { shareApi, type SharePayload } from "../api/share";
import { LINK_RESULTS, STATUSES, STEP_STATUSES, SUBJECT_TYPES, vocabMeta } from "../shared/runVocab";
import { fmtTime } from "../shared/timefmt";
import { SkeletonDetail } from "../ui/Skeleton";
import ScrollArea from "../ui/ScrollArea";

type Fail = { kind: "gone" | "expired" | "other"; message: string };

// 压测跑次三态（对齐 performanceReport.tsx 的口径；share 页不引 runVocab 的 run 状态）。
const PERF_STATUS: Record<string, { color: string; label: string }> = {
  passed: { color: "success", label: "通过" },
  failed: { color: "error", label: "失败" },
  error: { color: "warning", label: "错误" },
};

function ReportBody({ report }: { report: Record<string, unknown> }) {
  const stats = (report.stats ?? {}) as Record<string, number | undefined>;
  const st = vocabMeta(STATUSES, String(report.status ?? ""));
  const subj = SUBJECT_TYPES[String(report.subject_type ?? "")];
  return (
    <>
      <Space wrap size={6}>
        <Typography.Text strong data-testid="share-report-name">{String(report.subject_name ?? "")}</Typography.Text>
        <Tag color={subj?.color ?? "default"}>{subj?.label ?? String(report.subject_type ?? "")}</Tag>
        <Tag color={st.color} data-testid="share-report-status">{st.label}</Tag>
      </Space>
      {typeof report.error === "string" && report.error !== "" && (
        <Alert type="error" showIcon style={{ marginTop: 8 }} message="运行结论" description={report.error} />
      )}
      <Descriptions size="small" column={{ xs: 1, md: 3 }} colon={false} style={{ marginTop: 12 }}
        items={[
          { key: "total", label: "步骤", children: String(stats.total ?? "—") },
          { key: "pass", label: "通过", children: String(stats.pass ?? "—") },
          { key: "fail", label: "失败", children: String(stats.fail ?? "—") },
          { key: "skip", label: "跳过", children: String(stats.skip ?? "—") },
          { key: "error", label: "错误", children: String(stats.error ?? "—") },
          { key: "ms", label: "耗时", children: report.elapsed_ms == null ? "—" : report.elapsed_ms + " ms" },
          { key: "st", label: "开始", children: fmtTime(report.started_at as string | null) ?? "—" },
          { key: "fi", label: "结束", children: fmtTime(report.finished_at as string | null) ?? "—" },
        ]} />
      <Typography.Paragraph className="tp-text-sm" type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
        这是分享创建者选择公开的一份运行报告快照。截图/制品等原始字节不在分享范围内。
      </Typography.Paragraph>
    </>
  );
}

// D688：UI 测试报告的公开快照。= run_record 汇总（同 ReportBody 的口径）+ 命令级明细表
// （run_step_result，一命令一行）。命令名直出原码不翻译（分享页不引命令词表，查不到不猜）。
function UiReportBody({ report }: { report: Record<string, unknown> }) {
  const stats = (report.stats ?? {}) as Record<string, number | undefined>;
  const st = vocabMeta(STATUSES, String(report.status ?? ""));
  const subj = SUBJECT_TYPES[String(report.subject_type ?? "")];
  const steps = (report.steps ?? []) as Array<Record<string, unknown>>;
  return (
    <>
      <Space wrap size={6}>
        <Typography.Text strong data-testid="share-ui-report-name">{String(report.subject_name ?? "")}</Typography.Text>
        <Tag color={subj?.color ?? "default"}>{subj?.label ?? String(report.subject_type ?? "")}</Tag>
        <Tag color={st.color} data-testid="share-ui-report-status">{st.label}</Tag>
      </Space>
      {typeof report.error === "string" && report.error !== "" && (
        <Alert type="error" showIcon style={{ marginTop: 8 }} message="运行结论" description={report.error} />
      )}
      <Descriptions size="small" column={{ xs: 1, md: 3 }} colon={false} style={{ marginTop: 12 }}
        items={[
          { key: "total", label: "命令", children: String(stats.total ?? "—") },
          { key: "pass", label: "通过", children: String(stats.pass ?? "—") },
          { key: "fail", label: "失败", children: String(stats.fail ?? "—") },
          { key: "skip", label: "跳过", children: String(stats.skip ?? "—") },
          { key: "error", label: "错误", children: String(stats.error ?? "—") },
          { key: "ms", label: "耗时", children: report.elapsed_ms == null ? "—" : report.elapsed_ms + " ms" },
          { key: "st", label: "开始", children: fmtTime(report.started_at as string | null) ?? "—" },
          { key: "fi", label: "结束", children: fmtTime(report.finished_at as string | null) ?? "—" },
        ]} />
      <Typography.Text strong>命令步骤</Typography.Text>
      {/* 老行没写命令步就是空列表——空表说明文字，不演成「0 步通过」（同 uiReports 口径）。 */}
      <Table size="small" style={{ marginTop: 8 }} pagination={false}
        rowKey={(s) => String(s.step_key ?? "")}
        dataSource={steps}
        locale={{ emptyText: "这一轮没有留下命令级明细" }}
        columns={[
          { title: "#", key: "idx", width: 44, render: (_, __, i) => i + 1 },
          { title: "命令", dataIndex: "kind", key: "kind", render: (v: unknown) => (
            <Typography.Text className="tp-text-sm tp-mono">{String(v ?? "")}</Typography.Text>) },
          { title: "状态", dataIndex: "status", key: "status", width: 96, render: (v: unknown) => {
            const m = vocabMeta(STEP_STATUSES, String(v ?? ""));
            return <Tag color={m.color}>{m.label}</Tag>; } },
          { title: "耗时", dataIndex: "elapsed_ms", key: "elapsed", width: 90, align: "right",
            render: (v: unknown) => (v == null ? "—" : String(v) + " ms") },
          { title: "信息", dataIndex: "message", key: "message", render: (v: unknown) => (
            v ? <Typography.Text className="tp-text-sm">{String(v)}</Typography.Text>
              : <Typography.Text type="secondary" className="tp-text-sm">-</Typography.Text>) },
        ]} />
      <Typography.Paragraph className="tp-text-sm" type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
        这是分享创建者选择公开的一份 UI 测试报告快照。截图/制品等原始字节不在分享范围内。
      </Typography.Paragraph>
    </>
  );
}

function PlanReportBody({ report }: { report: Record<string, unknown> }) {
  const items = (report.items ?? []) as Array<Record<string, unknown>>;
  return (
    <>
      <Typography.Text strong data-testid="share-plan-report-name">{String(report.name ?? "")}</Typography.Text>
      <Descriptions size="small" column={{ xs: 2, md: 3 }} colon={false} style={{ marginTop: 12 }}
        items={[
          { key: "total", label: "关联总数", children: String(report.total ?? "—") },
          { key: "executed", label: "已执行", children: String(report.executed ?? "—") },
          { key: "executing", label: "执行中", children: String(report.executing ?? "—") },
          { key: "passed", label: "通过", children: String(report.passed ?? "—") },
          { key: "failed", label: "未通过", children: String(report.failed ?? "—") },
          { key: "created", label: "生成时间", children: fmtTime(report.created_at as string | null) ?? "—" },
        ]} />
      <Table size="small" style={{ marginTop: 12 }} pagination={false}
        rowKey={(r) => String(r.subject_id) + ":" + String(r.subject_type)}
        dataSource={items}
        locale={{ emptyText: "这份报告生成时计划没有关联对象" }}
        columns={[
          { title: "对象", key: "s", render: (_, r) => (
            <Space size={4}>
              <Tag>{SUBJECT_TYPES[String(r.subject_type)]?.label ?? String(r.subject_type)}</Tag>
              <span className="tp-text-sm">{String(r.subject_name ?? "")}</span>
            </Space>) },
          { title: "结论", key: "r", width: 110, render: (_, r) => {
            const m = vocabMeta(LINK_RESULTS, String(r.result ?? ""));
            return r.executing ? <Tag color="processing">执行中</Tag> : <Tag color={m.color}>{m.label}</Tag>;
          } },
        ]} />
    </>
  );
}

/** 毫秒格式化：null 画「—」（没这个字段 ≠ 测出 0）。 */
function ms1(v: unknown): string {
  return v == null ? "—" : Number(v).toFixed(1) + " ms";
}

/**
 * 耗时分位四项（D621）：P50/P90/P95/P99 + min/max。
 *
 * samples_enough=false 时**不画 0**：后端 perf_run 的分位列在空样本场次是引擎占位
 * （_percentile 空列表 → 0.0），把它当「耗时 0 ms」上屏是假测量。这里换成一句确定的
 * 答案，口径抄 performanceReport.tsx 的 samples_enough 分支（D10），不另发明一套。
 * 载荷没带这个字段（存量分享链接）也按不足处理——宁可少说，不可编数。
 */
function percentileItems(report: Record<string, unknown>): Array<{ key: string; label: string; children: string }> {
  const ms = (v: unknown): string => (v == null ? "—" : Number(v).toFixed(1) + " ms");
  if (report.samples_enough !== true) {
    return [{ key: "pct", label: "耗时分位",
      children: "样本不足（总请求为 0，分位的 0 是占位，不是测出来的耗时）" }];
  }
  return [
    { key: "p50", label: "P50", children: ms(report.p50_ms) },
    { key: "p90", label: "P90", children: ms(report.p90_ms) },
    { key: "p95", label: "P95", children: ms(report.p95_ms) },
    { key: "p99", label: "P99", children: ms(report.p99_ms) },
    { key: "minmax", label: "最小 / 最大", children: ms(report.min_ms) + " / " + ms(report.max_ms) },
  ];
}

/**
 * 纯 SVG 每秒 RPS 柱状图（D621）：与 performanceReport.tsx 的 RpsChart 同一手法，
 * 但**不 import 那个组件**——分享页是站外独立薄页（不登录、不挂 ProjectGate、不引主题
 * store），拉一个页面组件进来就把登录态的依赖链带进了匿名页。零依赖重画一份，代价小。
 *
 * 空样本画「暂无采样」，不画一条假平线（有分母才有图）。
 */
function RpsChart({ samples }: { samples: Array<Record<string, unknown>> }) {
  if (!samples.length) {
    return (
      <div data-testid="share-rps-empty" style={{ padding: 24, textAlign: "center" }}>
        <Typography.Text type="secondary">暂无每秒采样</Typography.Text>
      </div>
    );
  }
  const W = 680, H = 180, PAD = 24;
  const rps = samples.map((s) => Number(s.rps ?? 0));
  // 全 0 时分母为 0：max 兜到 1，柱高落到最小 1px（画出来是「有数据但都是 0」，不是假平线）。
  const max = Math.max(1, ...rps);
  const slot = (W - PAD * 2) / samples.length;
  const barW = Math.max(2, slot * 0.6);
  const h = H - PAD * 2;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} role="img" aria-label="每秒 RPS 图"
      data-testid="share-rps-chart">
      <line x1={PAD} y1={H - PAD} x2={W - PAD} y2={H - PAD} stroke="#bbb" strokeWidth={1} />
      {samples.map((s, i) => {
        const v = rps[i];
        const bh = Math.max(1, (v / max) * h);
        const x = PAD + i * slot + (slot - barW) / 2;
        const y = H - PAD - bh;
        return (
          <rect key={i} x={x} y={y} width={barW} height={bh} fill="#1677ff"
            data-testid={"share-bar-" + String(s.second)}>
            <title>{`第 ${String(s.second)}s：${v.toFixed(1)} req/s`}</title>
          </rect>
        );
      })}
      <text x={PAD} y={H - 6} fontSize={11} fill="#888">第 {String(samples[0].second)}s</text>
      <text x={W - PAD} y={H - 6} fontSize={11} fill="#888" textAnchor="end">
        第 {String(samples[samples.length - 1].second)}s</text>
      <text x={PAD} y={PAD - 8} fontSize={11} fill="#888">峰值 {max.toFixed(1)} req/s</text>
    </svg>
  );
}

function PerfReportBody({ report }: { report: Record<string, unknown> }) {
  const samples = (report.samples ?? []) as Array<Record<string, unknown>>;
  const st = PERF_STATUS[String(report.status ?? "")] ?? { color: "default", label: String(report.status ?? "—") };
  const num = (v: unknown): string => (v == null ? "—" : String(v));
  return (
    <>
      <Space wrap size={6}>
        <Typography.Text strong data-testid="share-perf-report-name">{String(report.case_name ?? "")}</Typography.Text>
        <Tag color={st.color} data-testid="share-perf-report-status">{st.label}</Tag>
      </Space>
      <Descriptions size="small" column={{ xs: 2, md: 3 }} colon={false} style={{ marginTop: 12 }}
        items={[
          { key: "total", label: "总请求", children: num(report.total_requests) },
          { key: "success", label: "成功", children: num(report.success) },
          { key: "failed", label: "失败", children: num(report.failed) },
          { key: "error", label: "错误", children: num(report.error) },
          { key: "rps", label: "RPS", children: num(report.rps) },
          { key: "err", label: "错误率", children: report.error_rate == null ? "—" : (Number(report.error_rate) * 100).toFixed(2) + "%" },
          // D621：avg_ms 在空样本场次同样是占位 0。它和分位列出自同一次计算，
          // 分位画「样本不足」而这里画「0.0 ms」，等于同一张表里两种口径打架。
          { key: "avg", label: "平均耗时", children: report.samples_enough !== true
            ? "样本不足" : ms1(report.avg_ms) },
          // D621：分位数是压测报告的**主判据**（拿到链接的人要能看到 P90/P99）。
          // 0.0 是引擎占位（空样本 → 0.0），不是测量值——按 samples_enough 画「样本不足」，
          // 与详情页 D10 同一口径，不在分享页另发明一套。
          ...percentileItems(report),
          { key: "conc", label: "并发 / 持续", children: `${num(report.concurrency)} / ${num(report.duration_seconds)}s` },
          { key: "created", label: "执行时间", children: fmtTime(report.created_at as string | null) ?? "—" },
        ]} />
      {typeof report.error_message === "string" && report.error_message !== "" && (
        <Alert type="warning" showIcon style={{ marginTop: 12 }} message="错误信息" description={report.error_message} />
      )}
      <div style={{ marginTop: 12 }}>
        <RpsChart samples={samples} />
      </div>
      <Table size="small" style={{ marginTop: 12 }} pagination={false}
        rowKey={(r) => String(r.second)}
        dataSource={samples}
        locale={{ emptyText: "这次执行没有每秒采样" }}
        columns={[
          { title: "秒", key: "sec", render: (_, r) => `第 ${String(r.second)}s` },
          { title: "请求数", dataIndex: "requests", key: "requests" },
          { title: "成功", dataIndex: "success", key: "success" },
          { title: "失败", dataIndex: "failed", key: "failed" },
          { title: "错误", dataIndex: "error", key: "error" },
          { title: "RPS", dataIndex: "rps", key: "rps", render: (v: number) => (v ?? 0).toFixed(1) },
          { title: "平均耗时", dataIndex: "avg_ms", key: "avg_ms", render: (v: number) => (v == null ? "—" : Number(v).toFixed(1) + " ms") },
        ]} />
    </>
  );
}

function ApiDocBody({ definition }: { definition: Record<string, unknown> }) {
  const req = definition.request as { method?: string; path?: string } | undefined;
  return (
    <>
      <Space wrap size={6}>
        <Typography.Text strong data-testid="share-api-name">{String(definition.name ?? "")}</Typography.Text>
        <Tag color="blue">{String(req?.method ?? "—")}</Tag>
        <Typography.Text code>{String(req?.path ?? "—")}</Typography.Text>
        <Tag>{String(definition.status ?? "")}</Tag>
      </Space>
      <Typography.Paragraph className="tp-text-sm" type="secondary" style={{ marginTop: 12 }}>
        版本 {String(definition.version ?? "—")}
      </Typography.Paragraph>
      {/* 分享页是外部访客看到的第一屏：请求体 480 上限走 ScrollArea，
          到底有渐隐、滚动有阴影，而不是一条系统滚动条压在圆角上。 */}
      <ScrollArea maxHeight={480} label="请求定义">
        <pre className="tp-text-sm tp-mono" style={{ margin: 0, background: "var(--tp-bg-layout)",
          padding: 12, borderRadius: "var(--tp-radius-lg)", whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
          {JSON.stringify(definition.request ?? {}, null, 2)}
        </pre>
      </ScrollArea>
    </>
  );
}

export default function ShareViewPage() {
  const { token } = useParams();
  const [data, setData] = useState<SharePayload | null>(null);
  const [fail, setFail] = useState<Fail | null>(null);
  const [password, setPassword] = useState("");
  const [needPassword, setNeedPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState(false);

  const load = useCallback(async (pwd?: string) => {
    if (!token) return;
    setBusy(true);
    try {
      setData(await shareApi.publicGet(token, pwd));
      setFail(null); setNeedPassword(false); setWrong(false);
    } catch (e) {
      setData(null);
      if (e instanceof ApiErr && e.status === 401 && e.code === "password_required") {
        setNeedPassword(true);
        setWrong(!!pwd);
      } else if (e instanceof ApiErr && e.status === 410) {
        setFail({ kind: "expired", message: e.message });
      } else if (e instanceof ApiErr && e.status === 404) {
        setFail({ kind: "gone", message: e.message });
      } else {
        setFail({ kind: "other", message: e instanceof ApiErr ? e.message : "分享读取失败" });
      }
    } finally { setBusy(false); }
  }, [token]);

  useEffect(() => { void load(); }, [load]);

  const report = data?.report as Record<string, unknown> | undefined;
  const definition = data?.definition as Record<string, unknown> | undefined;

  return (
    <div data-testid="page-share" style={{ minHeight: "100dvh", background: "var(--tp-bg-layout)",
      padding: "48px 16px", display: "flex", justifyContent: "center", alignItems: "flex-start" }}>
      <Card style={{ width: "min(960px, 100%)" }} title={
        <Space>
          <Typography.Text strong>TestPilot 分享</Typography.Text>
          {data?.title && <Typography.Text type="secondary" className="tp-text-sm">{data.title}</Typography.Text>}
        </Space>}>
        {fail && (
          <Alert type="error" showIcon data-testid="share-fail"
            message={fail.kind === "expired" ? "分享已过期" : fail.kind === "gone" ? "分享不存在或已失效" : "分享读取失败"}
            description={fail.message} />
        )}
        {needPassword && !data && (
          <Space direction="vertical" size={12} style={{ width: "100%" }} data-testid="share-password-gate">
            <Typography.Text>该分享需要访问密码。</Typography.Text>
            <Space.Compact style={{ width: "100%" }}>
              <Input.Password placeholder="访问密码" value={password} status={wrong ? "error" : undefined}
                data-testid="share-password" onChange={(e) => setPassword(e.target.value)}
                onPressEnter={() => void load(password)} />
              <Button type="primary" loading={busy} data-testid="share-password-submit"
                onClick={() => void load(password)}>查看</Button>
            </Space.Compact>
            {wrong && <Typography.Text type="danger" className="tp-text-sm">密码不对，再试一次。</Typography.Text>}
          </Space>
        )}
        {!data && !fail && !needPassword && (
          <SkeletonDetail testId="share-loading" rows={4} />
        )}
        {data && report && data.type === "report" && <ReportBody report={report} />}
        {data && report && data.type === "ui_report" && <UiReportBody report={report} />}
        {data && report && data.type === "plan_report" && <PlanReportBody report={report} />}
        {data && report && data.type === "perf_report" && <PerfReportBody report={report} />}
        {/* D621：按 data.type 分支，与上面三条一致。原先写 data && definition 是**按数据
            形状**判——今天恰好只有 api_doc 载荷带 definition 所以没出事，但将来任何一条
            载荷多带一个 definition 键就会多渲染一块，改按 type 判才稳。 */}
        {data && data.type === "api_doc" && definition && <ApiDocBody definition={definition} />}
      </Card>
    </div>
  );
}
