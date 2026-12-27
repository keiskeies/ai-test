// D1591：性能报告对比的两个弹层（对比内容 + 同用例报告选择器）从列表页抽到本模块，
// 供报告列表（行内「对比」）与报告详情（MS PerformanceReportView 的「对比」钮）共用一份。
// 行为与文案逐字未改：弹层 testid / 状态词 / 触发方式词表仍只有一份。
import { useEffect, useState } from "react";
import { Alert, Button, Table, Typography } from "antd";
import ModalShell from "../../ui/ModalShell";
import EmptyState from "../../ui/EmptyState";
import { perfApi } from "../../api/performance";
import type { PerfRun } from "../../api/performance";
import { fmtTime } from "../../shared/timefmt";
import { NO_DATA } from "../../shared/numfmt";
import { STATUS, CompareReportsBody } from "./CompareReports";

/** 同用例选择器只需要报告行的这四个字段（报告详情出参 PerfReportDetail 没有 name）。 */
export type CompareBase = { id: string; case_id: string; case_name: string; name?: string | null };

/** 触发方式三档中文，与 performanceReports.tsx 列表同一份（D593 前置）。 */
export const TRIGGER_LABELS: Record<string, string> = { manual: "手动执行", schedule: "定时执行" };


export function CompareModal({ runIds, projectId, onClose }: {
  runIds: string[];
  projectId: string;
  onClose: () => void;
}) {
  return (
    // D1090：Overview 对齐 MS 八列后，840 的 lg 弹窗里 .ant-table-content 只有 726（实测），
    // 八列最小账 804 仍横溢。本弹窗的重头是并排对比 + 叠加时间轴，属于 ModalShell 注释里
    // 「左右分栏的宽弹窗」同类：升到 xl 960（实测内容宽 846 ≥ 804，横溢 0）。
    <ModalShell open title="性能报告对比" size="xl" footer={null} onCancel={onClose}>
      <CompareReportsBody leftId={runIds[0] ?? ""} rightId={runIds[1] ?? ""} projectId={projectId} />
    </ModalShell>
  );
}

/** 0138：同用例报告选择弹窗（对位 MS SameTestReports）——从行菜单进来，
 *  列出同一用例下其它已完成报告，点「对比」直接进两份报告并排对比。
 *  失败如实说没取到，不把空表伪装成「没有同用例报告」。 */
export function SameCaseComparePicker({ base, projectId, onPick, onClose }: {
  base: CompareBase;
  projectId: string;
  onPick: (otherId: string) => void;
  onClose: () => void;
}) {
  const [rows, setRows] = useState<PerfRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setRows(null); setError(null);
    void perfApi.runs(projectId, base.case_id)
      .then((page) => {
        if (!alive) return;
        const terminal = new Set(["passed", "failed", "error"]);
        setRows(page.items.filter((r) => r.id !== base.id && terminal.has(r.status)));
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : "同用例报告加载失败");
      });
    return () => { alive = false; };
  }, [base.id, base.case_id, projectId]);
  return (
    <ModalShell open title={"同用例报告对比 · " + (base.name ?? base.case_name)} size="lg"
      footer={<Button data-testid="perf-same-report-close" onClick={onClose}>关闭</Button>}
      onCancel={onClose}>
      <div data-testid="perf-same-report-picker">
        {error && <Alert type="error" showIcon message={error} />}
        {!rows && !error && <Typography.Text>正在加载同用例报告…</Typography.Text>}
        {rows && rows.length === 0 && (
          <EmptyState variant="first" testId="perf-same-report-empty"
            title="该用例还没有其它已完成报告"
            desc="同一用例至少要有两份已完成报告才能并排对比。" />
        )}
        {rows && rows.length > 0 && (
          <Table<PerfRun> rowKey="id" size="small" pagination={false} dataSource={rows}
            data-testid="perf-same-report-table"
            columns={[
              { title: "名称", key: "name",
                render: (_: unknown, r: PerfRun) => r.name ?? r.case_name },
              { title: "结果", key: "status", width: 100,
                render: (_: unknown, r: PerfRun) => STATUS[r.status]?.label ?? r.status },
              { title: "触发方式", key: "trigger", width: 100,
                render: (_: unknown, r: PerfRun) => (r.trigger_source
                  ? TRIGGER_LABELS[r.trigger_source] ?? r.trigger_source : NO_DATA) },
              { title: "创建时间", key: "created_at", width: 170,
                render: (_: unknown, r: PerfRun) => fmtTime(r.created_at) ?? NO_DATA },
              { title: "操作", key: "ops", width: 90,
                render: (_: unknown, r: PerfRun) => (
                  <Button size="small" type="link" data-testid={"perf-same-report-pick-" + r.id}
                    onClick={() => onPick(r.id)}>对比</Button>
                ) },
            ]} />
        )}
      </div>
    </ModalShell>
  );
}

