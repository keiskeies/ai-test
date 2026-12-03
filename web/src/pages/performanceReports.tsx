// 性能报告列表：独立入口、筛选、CSV 导出、删除与双报告对比。
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Input, Select, Table, Tag, Tooltip, Typography, message, Modal } from "antd";
import type { ColumnsType } from "antd/es/table";
import { DownloadOutlined, ReloadOutlined } from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import BulkBar from "../ui/BulkBar";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import ListPanel from "../ui/ListPanel";
import AdminTable from "../ui/AdminTable";
import { FilterBar } from "../ui/Toolbar";
import PermEmpty from "../components/PermEmpty";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import { perfApi } from "../api/performance";
import type { PerfRun } from "../api/performance";
import { fmtTime } from "../shared/timefmt";
import ModalShell from "../ui/ModalShell";

const STATUS: Record<string, { color: string; label: string }> = {
  passed: { color: "success", label: "通过" },
  failed: { color: "error", label: "失败" },
  error: { color: "warning", label: "错误" },
};

function csvCell(v: unknown): string {
  const s = String(v ?? "");
  return /[",\n\r]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}

function CompareModal({ runIds, projectId, onClose }: {
  runIds: string[];
  projectId: string;
  onClose: () => void;
}) {
  const [reports, setReports] = useState<PerfRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setReports(null); setError(null);
    if (runIds.length !== 2) return;
    void Promise.all(runIds.map((id) => perfApi.report(id, projectId)))
      .then((rows) => { if (alive) setReports(rows); })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : "对比报告加载失败"); });
    return () => { alive = false; };
  }, [runIds, projectId]);

  const metrics: Array<[string, (r: PerfRun) => string]> = [
    ["结果", (r) => STATUS[r.status]?.label ?? r.status],
    ["总请求", (r) => String(r.total_requests)],
    ["成功", (r) => String(r.success)],
    ["失败 / 错误", (r) => `${r.failed} / ${r.error}`],
    ["RPS", (r) => r.rps.toFixed(1)],
    ["错误率", (r) => (r.error_rate * 100).toFixed(2) + "%"],
    ["平均耗时", (r) => r.avg_ms.toFixed(1) + " ms"],
    ["P95", (r) => r.p95_ms.toFixed(1) + " ms"],
    ["P99", (r) => r.p99_ms.toFixed(1) + " ms"],
    ["并发", (r) => String(r.concurrency)],
    ["实际耗时", (r) => r.actual_seconds.toFixed(1) + " s"],
  ];

  return (
    <ModalShell open title="性能报告对比" size="lg" footer={null} onCancel={onClose}>
      {error && <Alert type="error" showIcon message={error} />}
      {!reports && !error && <Typography.Text>正在加载两份报告…</Typography.Text>}
      {reports && (
        <Table size="small" rowKey="metric" pagination={false}
          dataSource={metrics.map(([label]) => ({ metric: label }))}
          columns={[
            { title: "指标", dataIndex: "metric", width: 150 },
            { title: reports[0].case_name, key: "a",
              render: (_: unknown, row) => metrics.find(([label]) => label === row.metric)?.[1](reports[0]) },
            { title: reports[1].case_name, key: "b",
              render: (_: unknown, row) => metrics.find(([label]) => label === row.metric)?.[1](reports[1]) },
          ]} />
      )}
    </ModalShell>
  );
}

function ReportsWorkbench() {
  const nav = useNavigate();
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canRead = can(perms, "performance:report:read");
  const canDelete = can(perms, "performance:report:delete");
  const [rows, setRows] = useState<PerfRun[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [status, setStatus] = useState<string | undefined>();
  const [selected, setSelected] = useState<string[]>([]);
  const [compareIds, setCompareIds] = useState<string[] | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true); setFailed(false);
    try {
      const all: PerfRun[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 10; i++) {
        const page = await perfApi.runs(pid, undefined, cursor);
        all.push(...page.items);
        if (!page.next_cursor) break;
        cursor = page.next_cursor;
      }
      all.sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
      setRows(all);
      setSelected((old) => old.filter((id) => all.some((r) => r.id === id)));
    } catch {
      setRows([]); setFailed(true);
    } finally { setLoading(false); }
  }, [pid]);
  useEffect(() => { if (canRead) void load(); }, [canRead, load]);

  const filtered = rows.filter((r) => (!status || r.status === status)
    && (!keyword.trim() || r.case_name.toLowerCase().includes(keyword.trim().toLowerCase())));

  function exportCsv(): void {
    const headers = ["报告ID", "用例", "结果", "总请求", "成功", "失败", "错误", "RPS", "错误率%", "平均ms", "P95ms", "P99ms", "并发", "实际秒", "执行时间"];
    const lines = [headers.join(",")];
    for (const r of filtered) {
      lines.push([r.id, r.case_name, STATUS[r.status]?.label ?? r.status, r.total_requests,
        r.success, r.failed, r.error, r.rps.toFixed(2), (r.error_rate * 100).toFixed(2),
        r.avg_ms.toFixed(2), r.p95_ms.toFixed(2), r.p99_ms.toFixed(2), r.concurrency,
        r.actual_seconds.toFixed(2), fmtTime(r.created_at) ?? ""].map(csvCell).join(","));
    }
    const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "性能报告.csv"; a.click(); URL.revokeObjectURL(url);
  }

  async function remove(r: PerfRun): Promise<void> {
    Modal.confirm({
      title: `删除「${r.case_name}」的这份性能报告？`,
      content: "只删除该次执行汇总和每秒采样，不删除性能用例，也不影响其它报告。此操作不可恢复。",
      okText: "删除", okButtonProps: { danger: true }, cancelText: "取消",
      onOk: async () => {
        await perfApi.deleteReport(r.id, { project_id: pid, run_id: r.id });
        message.success("报告已删除");
        await load();
      },
    });
  }

  const columns: ColumnsType<PerfRun> = [
    { title: "用例", dataIndex: "case_name", key: "case_name", width: 200,
      render: (v: string, r) => <Button type="link" style={{ padding: 0 }}
        onClick={() => nav("/performance-reports/" + r.id)}>{v}</Button> },
    { title: "结果", dataIndex: "status", width: 90,
      render: (v: string) => <Tag color={STATUS[v]?.color ?? "default"}>{STATUS[v]?.label ?? v}</Tag> },
    { title: "总请求", dataIndex: "total_requests", width: 90 },
    { title: "成功", dataIndex: "success", width: 80 },
    { title: "失败", dataIndex: "failed", width: 80 },
    { title: "错误", dataIndex: "error", width: 80 },
    { title: "RPS", dataIndex: "rps", width: 90, render: (v: number) => v.toFixed(1) },
    { title: "错误率", dataIndex: "error_rate", width: 90, render: (v: number) => (v * 100).toFixed(2) + "%" },
    { title: "平均耗时", dataIndex: "avg_ms", width: 100, render: (v: number) => v.toFixed(1) + " ms" },
    { title: "P95", dataIndex: "p95_ms", width: 90, render: (v: number) => v.toFixed(1) + " ms" },
    { title: "并发", dataIndex: "concurrency", width: 70 },
    { title: "实际耗时", dataIndex: "actual_seconds", width: 90, render: (v: number) => v.toFixed(1) + " s" },
    { title: "执行时间", dataIndex: "created_at", width: 160, render: (v: string | null) => fmtTime(v) || "—" },
    // 行操作（规范 §3.1）：详情 + ⋯ 两个点击目标；删除是不可逆项，收进菜单置底。
    // 没有 delete 位时这一行只剩「详情」一个动作——单动作不套 ⋯（§3.1 只在 ≥2 动作时合并）。
    { title: "", key: "ops", width: 96, fixed: "right", render: (_: unknown, r) => (
      canDelete ? (
        <RowActions testId="perf-report-row-actions"
          primary={{ label: "详情", testId: "perf-report-open",
            onClick: () => nav("/performance-reports/" + r.id) }}
          items={[{ key: "del", label: "删除", danger: true, separatorBefore: true,
            testId: "perf-report-del", onClick: () => void remove(r) }]} />
      ) : (
        <Button size="small" type="link" data-testid="perf-report-open"
          onClick={() => nav("/performance-reports/" + r.id)}>详情</Button>
      )
    ) },
  ];

  if (!canRead) {
    return <PermEmpty error={new ApiErr("insufficient_permission", "缺少权限：performance:report:read", 403,
      { perm: "performance:report:read" })} projectName={project?.name ?? "当前项目"} context="性能报告列表" />;
  }

  return (
    <div className="tp-fill tp-fill-body" data-testid="performance-reports-body">
      <ListPanel toolbar={(
        <>
          {failed && <Alert type="error" showIcon style={{ marginBottom: 12 }} message="性能报告列表没取到，请刷新重试" />}
          {/* 一条线口径（同接口页）：次要动作只留图标 + Tooltip + aria-label；
              勾选驱动的「对比」不住工具栏——搬进下方批量条，宽度不随勾选抖动。 */}
          <FilterBar actions={(
            <>
              <Tooltip title="按当前筛选导出 CSV">
                <Button icon={<DownloadOutlined />} aria-label="导出 CSV" disabled={!filtered.length}
                  onClick={exportCsv} />
              </Tooltip>
              <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
                onClick={() => void load()} /></Tooltip>
            </>
          )}>
            <Input.Search allowClear placeholder="用例名称" value={keyword} style={{ width: 220 }}
              onChange={(e) => setKeyword(e.target.value)} />
            <Select allowClear placeholder="结果" value={status} style={{ width: 120 }}
              onChange={(v) => setStatus(v)} options={Object.entries(STATUS).map(([value, m]) => ({ value, label: m.label }))} />
          </FilterBar>
          {selected.length > 0 && (
            <BulkBar testId="perf-reports-batch-bar" count={selected.length}
              // 计数口径逐字不动（老页面是「已选 N 项」，BulkBar 默认那句是「条」）
              pageLabel={<>已选 {selected.length} 项</>}
              onClear={() => setSelected([])}
              actions={(<>
                {/* 「选 2 份」这条门槛写在 Tooltip 里：不够两份就点不动，原因悬停可见 */}
                <Tooltip title={selected.length === 2 ? "对比选中的 2 份报告" : "对比需要恰好选中 2 份报告"}>
                  <Button size="small" type="primary" ghost
                    disabled={selected.length !== 2} data-testid="perf-compare"
                    onClick={() => setCompareIds(selected)}>对比</Button>
                </Tooltip>
                <Button size="small" data-testid="perf-reports-clear-selection"
                  onClick={() => setSelected([])}>取消选择</Button>
              </>)} />
          )}
        </>
      )}>
        <AdminTable<PerfRun> rowKey="id" loading={loading} dataSource={filtered} columns={columns}
          rowSelection={{ selectedRowKeys: selected,
            onChange: (keys) => setSelected(keys.map(String)),
            getCheckboxProps: (r) => ({ disabled: selected.length >= 2 && !selected.includes(r.id) }),
          }}
          locale={{ emptyText: <EmptyState
            // 空态按真实归因分三路（规范 §6.5）：取数失败 ≠ 筛空 ≠ 从来没跑过压测。
            variant={failed ? "error" : keyword.trim() || status ? "filtered" : "first"}
            title={failed ? "报告没取到"
              : keyword.trim() ? "没有名称包含「" + keyword.trim() + "」的报告"
                : status ? "没有结果为「" + (STATUS[status]?.label ?? status) + "」的报告"
                  : "还没有性能报告，运行性能用例后自动生成"}
            primary={(!failed && (keyword.trim() || status))
              ? <Button size="small" data-testid="perf-reports-clear-filters"
                  onClick={() => { setKeyword(""); setStatus(undefined); }}>清除筛选</Button>
              : undefined} /> }} />
      </ListPanel>
      {compareIds && <CompareModal runIds={compareIds} projectId={pid} onClose={() => setCompareIds(null)} />}
    </div>
  );
}

export default function PerformanceReportsPage() {
  return (
    <div data-testid="page-performance-reports" className="tp-fill-stack">
      <PageHead title="性能报告" desc="查看真实压测结果，支持筛选、CSV 导出、删除与两份报告指标对比。" />
      <ProjectGate><ReportsWorkbench /></ProjectGate>
    </div>
  );
}
