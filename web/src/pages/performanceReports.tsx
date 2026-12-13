// 性能报告列表：独立入口、筛选、CSV 导出、删除与双报告对比。
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Input, Select, Table, Tag, Tooltip, Typography, message, Modal } from "antd";
import type { ColumnsType } from "antd/es/table";
import { DownloadOutlined, ReloadOutlined } from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";

import ProjectGate, { PageHead } from "../layout/ProjectGate";
import ListPanel from "../ui/ListPanel";
import AdminTable from "../ui/AdminTable";
import SelectScopeTitle from "../ui/SelectScopeTitle";
import { SELECT_COL_WIDTH } from "../ui/useRowSelect";
import { FilterBar } from "../ui/Toolbar";
import PermEmpty from "../components/PermEmpty";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import { perfApi } from "../api/performance";
import type { PerfRun } from "../api/performance";
import { fmtTime } from "../shared/timefmt";
import ModalShell from "../ui/ModalShell";
import { ColumnSettingsPopover, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, columnsScrollX, type ColumnChoice } from "../shared/listFilters";
import { useNarrowColumns } from "../shared/useNarrowColumns";

const STATUS: Record<string, { color: string; label: string }> = {
  passed: { color: "success", label: "通过" },
  failed: { color: "error", label: "失败" },
  error: { color: "warning", label: "错误" },
};

/**
 * D426 首屏可见列拆分（硬尺：首屏可见列含勾选列与操作列 ≤ 8）。
 *
 * 默认可见 6 列 = 用例 / 结果 / RPS / 错误率 / P95 / 执行时间，加勾选列与操作列正好 8。
 * 依据是这一页的主用途——**triage 与两份报告对比**：
 * - 用例 + 结果：先定位"哪条用例、过没过"，任何列表的入口两列；
 * - RPS / 错误率 / P95：压测 triage 三件套——吞吐够不够、错没错、尾延迟胖不胖，
 *   三个数字就能判断要不要打开详情；
 * - 执行时间：同一条用例会反复压，"哪一轮"是对比场景的第一排序维度。
 * 收起的 7 列（总请求/成功/失败/错误/平均耗时/并发/实际耗时）都是**同一信号的分解或
 * 派生**：成功+失败+错误 ≈ 总请求，错误率已浓缩失败/错误，平均耗时被 P95 覆盖，
 * 并发与实际耗时是执行参数而非结果判据——细节在详情页与 CSV（导出列一根没动）都在。
 *
 * 列设置入口走 ColumnSettingsPopover（从 ListToolbar 抽出的同一份实现），**不接整条
 * ListToolbar**：本页筛选是客户端关键词，后端 filter_registry 没登记 perf 的 view_type
 * （backend/app/shared/filter_registry.py 全量注册表核对过），接三件套会拖出一颗点开
 * 没有字段的「高级搜索」= 假门。列设置不依赖后端 meta，单独可拆——见该组件注释头。
 */
const PERF_REPORT_COL_CHOICES: ColumnChoice[] = [
  { key: "case_name", label: "用例" },
  { key: "status", label: "结果" },
  { key: "total_requests", label: "总请求", defaultHidden: true },
  { key: "success", label: "成功", defaultHidden: true },
  { key: "failed", label: "失败", defaultHidden: true },
  { key: "error", label: "错误", defaultHidden: true },
  { key: "rps", label: "RPS" },
  { key: "error_rate", label: "错误率" },
  { key: "avg_ms", label: "平均耗时", defaultHidden: true },
  { key: "p95_ms", label: "P95" },
  { key: "concurrency", label: "并发", defaultHidden: true },
  { key: "actual_seconds", label: "实际耗时", defaultHidden: true },
  { key: "created_at", label: "执行时间" },
];
const PERF_REPORT_COL_KEYS = PERF_REPORT_COL_CHOICES.map((c) => c.key);

/** 勾选列宽走全站唯一值（2026-12-11 统一）：列里含 24px 的批量 ⋮ 槽，
 *  勾选后数据列不会被往右推。scroll.x 的推导同步改用这个值。 */
const PERF_SELECT_WIDTH = SELECT_COL_WIDTH;
/** 柔性列（用例名）地板 220：沿用 api.tsx 对同类"名称/链接"单元格已实测过的
 *  API_NAME_FLOOR = 220（正文 13px 下常见用例名 + 16 内边距，两处同型内容同一把尺）。
 *  scroll.x = 定宽合计 + 勾选列 + 220：默认可见定宽列 90+90+90+90+160+96 = 616，
 *  616 + 88 + 220 = 924 ≤ 实测容器 1182（1440 视口）且 ≤ 1027（1285 视口）
 *  ⇒ 横向溢出 0；窄屏（<1440）再收错误率与执行时间两列，定宽合计 366，
 *  366 + 88 + 220 = 674，同样不溢出。用例列吃掉 1182−704=478（1285 视口 323），
 *  均高于地板，不会被挤出竖排。 */
const PERF_NAME_FLOOR = 220;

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

  // 列偏好与窄屏判定：必须挂在 !canRead 提前 return 之前（hooks 次序不能分支）。
  const [colPref, setColPref] = useColumnPrefs("perf_report", PERF_REPORT_COL_KEYS);
  const narrowCols = useNarrowColumns();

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

  // defaultHidden 必须同时写在 COL_CHOICES 与列定义上（caseReviews.tsx:37 的教训）：
  // 面板按 choices 算勾选项，applyColumnPrefs 按列上的 defaultHidden 过滤，两处漏一处
  // 就是"面板说隐藏、表格里还在"。每列显式 key 是 applyColumnPrefs 的过滤键。
  const cols: Array<ColumnsType<PerfRun>[number] & { defaultHidden?: boolean }> = [
    // 用例列不定宽：整表唯一的柔性列，吃掉容器剩余宽度（scroll.x 的地板见 PERF_NAME_FLOOR）。
    // 写死 200 会让富余宽度无处可去、尾部留白条——同 runs/AuditTab 的"一根柔性列"口径。
    { title: "用例", dataIndex: "case_name", key: "case_name",
      render: (v: string, r) => <Button type="link" style={{ padding: 0 }}
        onClick={() => nav("/performance-reports/" + r.id + "?from=performance-reports")}>{v}</Button> },
    { title: "结果", dataIndex: "status", key: "status", width: 90,
      render: (v: string) => <Tag color={STATUS[v]?.color ?? "default"}>{STATUS[v]?.label ?? v}</Tag> },
    { title: "总请求", dataIndex: "total_requests", key: "total_requests", width: 90, defaultHidden: true },
    { title: "成功", dataIndex: "success", key: "success", width: 80, defaultHidden: true },
    { title: "失败", dataIndex: "failed", key: "failed", width: 80, defaultHidden: true },
    { title: "错误", dataIndex: "error", key: "error", width: 80, defaultHidden: true },
    { title: "RPS", dataIndex: "rps", key: "rps", width: 90, render: (v: number) => v.toFixed(1) },
    // 窄屏（<1440）在默认收起之外再让位两列：错误率（对失败/错误的派生浓缩，
    // 详情必查）与执行时间（最宽的一根，160，让位收益最大）→ 首屏 6 列。
    ...(narrowCols ? [] : [{ title: "错误率", dataIndex: "error_rate", key: "error_rate", width: 90,
      render: (v: number) => (v * 100).toFixed(2) + "%" }]),
    { title: "平均耗时", dataIndex: "avg_ms", key: "avg_ms", width: 100, defaultHidden: true,
      render: (v: number) => v.toFixed(1) + " ms" },
    { title: "P95", dataIndex: "p95_ms", key: "p95_ms", width: 90, render: (v: number) => v.toFixed(1) + " ms" },
    { title: "并发", dataIndex: "concurrency", key: "concurrency", width: 70, defaultHidden: true },
    { title: "实际耗时", dataIndex: "actual_seconds", key: "actual_seconds", width: 90, defaultHidden: true,
      render: (v: number) => v.toFixed(1) + " s" },
    ...(narrowCols ? [] : [{ title: "执行时间", dataIndex: "created_at", key: "created_at", width: 160,
      render: (v: string | null) => fmtTime(v) || "—" }]),
    // 行操作（规范 §3.1）：详情 + ⋯ 两个点击目标；删除是不可逆项，收进菜单置底。
    // 没有 delete 位时这一行只剩「详情」一个动作——单动作不套 ⋯（§3.1 只在 ≥2 动作时合并）。
    { title: "", key: "ops", width: 96, fixed: "right", render: (_: unknown, r) => (
      canDelete ? (
        <RowActions testId="perf-report-row-actions"
          primary={{ label: "详情", testId: "perf-report-open",
            onClick: () => nav("/performance-reports/" + r.id + "?from=performance-reports") }}
          items={[{ key: "del", label: "删除", danger: true, separatorBefore: true,
            testId: "perf-report-del", onClick: () => void remove(r) }]} />
      ) : (
        <Button size="small" type="link" data-testid="perf-report-open"
          onClick={() => nav("/performance-reports/" + r.id + "?from=performance-reports")}>详情</Button>
      )
    ) },
  ];
  const shownCols = applyColumnPrefs(cols, colPref);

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
              {/* 列设置（D426）：与 ListToolbar 共用同一实现（ColumnSettingsPopover），
                  不 fork；放动作区最左——它改的是表形态，不是页面动作。 */}
              <ColumnSettingsPopover allColumns={PERF_REPORT_COL_CHOICES} pref={colPref}
                onChange={setColPref} />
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
          {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：对比需要恰好 2 份，
              不够两份就置灰，原因写在项名里（原来挂在 Tooltip 上，菜单里没有悬停语义）。 */}
        </>
      )}>
        <AdminTable<PerfRun> rowKey="id" loading={loading} dataSource={filtered} columns={shownCols}
          batchMenu={selected.length === 0 ? null : {
            count: selected.length,
            onClear: () => setSelected([]),
            testId: "perf-reports-batch-bar",
            actions: [{
              key: "compare", label: "对比选中的 2 份报告",
              disabled: selected.length !== 2,
              testId: "perf-compare",
              onClick: () => setCompareIds(selected),
            }],
          }}
          // 定宽列合计 + 勾选列 32 + 柔性列地板 220：推导逐字写在 PERF_NAME_FLOOR 注释里。
          scroll={{ x: columnsScrollX(shownCols, PERF_SELECT_WIDTH, PERF_NAME_FLOOR) }}
          rowSelection={{ selectedRowKeys: selected,
            onChange: (keys) => setSelected(keys.map(String)),
            columnWidth: SELECT_COL_WIDTH,
            // 表头恒用 SelectScopeTitle（全站统一）：单页列表不画范围箭头，
            // 但 ⋮ 那格恒占位，勾选后数据列不位移。
            columnTitle: (
              <SelectScopeTitle testIdPrefix="perf-report"
                allSelected={false}
                pageAll={filtered.length > 0 && filtered.every((r) => selected.includes(r.id))}
                pageSome={filtered.some((r) => selected.includes(r.id))}
                visibleCount={filtered.length} totalCount={filtered.length}
                scope={false}
                onToggle={(on) => {
                  // 对比只接受 2 份：全选在这里没有语义，勾上就取前两条并说明原因，
                  // 不假装「全选成功」。
                  if (!on) { setSelected([]); return; }
                  setSelected(filtered.slice(0, 2).map((r) => r.id));
                  if (filtered.length > 2) message.info("对比最多 2 份，已选前 2 条");
                }}
                onPickVisible={() => {}}
                onSelectAll={() => {}} />
            ),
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
