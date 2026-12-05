// 计划详情·结论历史抽屉（从 planDetail.tsx 拆出）。
// 独立抽屉而不是塞进「记录结论」弹窗：弹窗装表单，历史装分页，混一屏就是把
// 「改判」和「翻旧账」混成同一件事。
import { useEffect, useState } from "react";
import { Alert, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { planApi, type PlanFunctionalHistoryRow, type PlanFunctionalResult, type PlanLinkRow } from "../../api/plan";
import { fmtTime } from "../../shared/timefmt";
import { ListPager } from "../../shared/listPagination";
import { FUNC_RESULTS } from "./cells";
import DrawerShell from "../../ui/DrawerShell";

// ── D218：功能用例的结论历史（append-only 流水，页码分页） ─────────────────────
//
// D204 只把每次改判落库，没有入口把旧账摆出来——「历史」这个词在界面上不成立。
// 独立 Drawer 而非塞进记录结论弹窗：弹窗装表单，历史装分页，挤进一个容器必然把
// 「改判」和「翻旧账」混成同一屏。行类型是手写镜像（端点标注 ServiceResult，
// PlanFunctionalHistoryOut 不进 OpenAPI），字段与后端逐字一致。

export function FunctionalHistoryDrawer({ target, planId, projectId, executorName, onClose }: {
  target: PlanLinkRow | null;
  planId: string;
  projectId: string;
  executorName: (uid: string) => string;
  onClose: () => void;
}) {
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [rows, setRows] = useState<PlanFunctionalHistoryRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  // 换一条用例就回第 1 页（D47-b 的同一纪律：条件变了还停在旧页 = 落在无关切片）
  useEffect(() => { setCurrent(1); }, [target?.id]);

  useEffect(() => {
    if (!target) return;
    let cancelled = false; // 关掉/换行后旧响应不许回填（竞态下会拿 A 的历史画在 B 上）
    setLoading(true);
    setFailed(false);
    planApi.functionalHistory(planId, target.id, {
      project_id: projectId, current, size: pageSize,
    })
      .then((p) => {
        if (cancelled) return;
        setRows(p.items);
        setTotal(p.total ?? null);
      })
      .catch(() => {
        if (cancelled) return;
        // 失败不留谎：列表与总数一起清空，不在空表上挂一条陈旧的「共 N 条」
        setRows([]);
        setTotal(null);
        setFailed(true);
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [target, planId, projectId, current, pageSize]);

  const cols: ColumnsType<PlanFunctionalHistoryRow> = [
    { title: "#", dataIndex: "seq", key: "seq", width: 56 },
    { title: "结论", dataIndex: "result", key: "result", width: 92, render: (v: string) => {
        // 词表外值照原样画（R112）：历史是事实复读，不认识不等于可以改写
        const m = FUNC_RESULTS[v as PlanFunctionalResult];
        return m ? <Tag color={m.color}>{m.label}</Tag> : <Tag>{v}</Tag>;
      } },
    { title: "备注", dataIndex: "comment", key: "comment", render: (v: string | null) => v ?? "—" },
    { title: "执行人", dataIndex: "executed_by", key: "by", width: 110,
      render: (v: string | null) => (v ? executorName(v) : "—") },
    { title: "时间", dataIndex: "created_at", key: "at", width: 168,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm">{fmtTime(v) ?? "—"}</Typography.Text>) },
  ];

  return (
    <DrawerShell open={target !== null} onClose={onClose} size="md" destroyOnHidden
      title={"结论历史" + (target?.subject_name ? "——" + target.subject_name : "")}
      data-testid="plan-func-history">
      {failed && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }}
          message="结论历史没取到"
          description="请求失败，表格已清空；这不代表这条用例没有改判记录。" />
      )}
      <Table rowKey="id" size="small" loading={loading} columns={cols} dataSource={rows}
        pagination={false} data-testid="plan-func-history-table" />
      <ListPager current={current} pageSize={pageSize} total={total}
        onPage={(c) => setCurrent(c)}
        onPageSize={(s) => { setPageSize(s); setCurrent(1); }} />
    </DrawerShell>
  );
}
