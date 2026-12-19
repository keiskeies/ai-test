// 用例版本历史 / 变更历史 / 快照差异（P1）。
// 版本快照由后端 perf_case_version 表在创建/编辑/同步场景时落一份（0129），
// 本组件只读展示：版本列表 + 与当前配置的字段级差异 + 删除历史快照 + 变更流水。
import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Button, Modal, Space, Spin, Table, Tabs, Tag, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import ModalShell from "../../ui/ModalShell";
import RowActions from "../../ui/RowActions";
import { perfApi } from "../../api/performance";
import type { PerfCase, PerfCaseChange, PerfCaseVersion } from "../../api/performance";
import { fmtTime } from "../../shared/timefmt";

/** 当前用例的可比字段（与后端 _case_snapshot 同口径：只含可编辑配置，不含统计/运行位）。 */
export function caseSnapshotForDiff(c: PerfCase): Record<string, unknown> {
  return {
    name: c.name,
    method: c.method,
    url: c.url,
    headers: c.headers ?? [],
    body: c.body ?? null,
    assertions: c.assertions ?? [],
    concurrency: c.concurrency,
    duration_seconds: c.duration_seconds,
    ramp_up_seconds: c.ramp_up_seconds,
    think_time_seconds: c.think_time_seconds,
    timeout_ms: c.timeout_ms,
    on_sample_error: c.on_sample_error,
    source: c.source ?? "request",
    thread_groups: c.thread_groups ?? [],
    env_id: c.env_id ?? null,
    tags: c.tags ?? [],
    description: c.description ?? null,
    project_public: c.project_public,
    version_id: c.version_id ?? null,
    load_config: c.load_config ?? null,
    advanced_config: c.advanced_config ?? null,
  };
}

export type SnapshotDiffRow = { field: string; from: string; to: string };

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      out[k] = canonical((v as Record<string, unknown>)[k]);
    }
    return out;
  }
  return v;
}

function stable(v: unknown): string {
  if (v === null || v === undefined) return "";
  return typeof v === "object" ? JSON.stringify(canonical(v)) : String(v);
}

/** 两个快照的字段级差异：只列值不同的字段，from=旧（版本），to=新（当前）。 */
export function diffSnapshots(from: Record<string, unknown>, to: Record<string, unknown>): SnapshotDiffRow[] {
  const keys = Array.from(new Set([...Object.keys(from), ...Object.keys(to)])).sort();
  const out: SnapshotDiffRow[] = [];
  for (const k of keys) {
    const a = stable(from[k]);
    const b = stable(to[k]);
    if (a !== b) out.push({ field: k, from: a, to: b });
  }
  return out;
}

export default function PerfHistoryModal(props: {
  open: boolean;
  projectId: string;
  current: PerfCase | null;
  canDelete: boolean;
  onClose: () => void;
}) {
  const { open, projectId, current, canDelete, onClose } = props;
  const caseId = current?.id ?? "";
  const [versions, setVersions] = useState<PerfCaseVersion[]>([]);
  const [changes, setChanges] = useState<PerfCaseChange[]>([]);
  const [changeTotal, setChangeTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [diffing, setDiffing] = useState<PerfCaseVersion | null>(null);

  const load = useCallback(async (): Promise<void> => {
    if (!caseId) return;
    setLoading(true); setError(null);
    try {
      const [vl, cl] = await Promise.all([
        perfApi.listVersions(caseId, projectId, { current: 1, size: 50 }),
        perfApi.changeList(caseId, projectId, { current: 1, size: 50 }),
      ]);
      setVersions(vl.items);
      setChanges(cl.items);
      setChangeTotal(cl.total);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "历史加载失败");
    } finally { setLoading(false); }
  }, [caseId, projectId]);

  useEffect(() => {
    if (open && caseId) void load();
  }, [open, caseId, load]);

  const currentSnapshot = useMemo(
    () => (current ? caseSnapshotForDiff(current) : {}), [current]);

  async function removeVersion(v: PerfCaseVersion): Promise<void> {
    if (!caseId) return;
    Modal.confirm({
      title: `删除版本 v${v.version_no} 的快照？`,
      content: "只删除这条历史快照，不影响用例当前配置，也不影响其它版本。",
      okText: "删除", okButtonProps: { danger: true }, cancelText: "取消",
      onOk: async () => {
        try {
          await perfApi.deleteVersion(caseId, v.version_no, projectId);
          message.success("版本快照已删除");
          await load();
        } catch { /* client 已 toast */ }
      },
    });
  }

  const versionCols: ColumnsType<PerfCaseVersion> = [
    { title: "版本", dataIndex: "version_no", key: "version_no", width: 80,
      render: (v: number) => <Tag color="blue">v{v}</Tag> },
    { title: "保存时间", dataIndex: "created_at", key: "created_at", width: 170,
      render: (v: string | null | undefined) => fmtTime(v) || "—" },
    { title: "操作人", dataIndex: "created_by_name", key: "actor", width: 130,
      render: (v: string | null | undefined) => v || "—" },
    { title: "配置摘要", key: "digest", render: (_: unknown, v: PerfCaseVersion) => {
      const s = v.snapshot ?? {};
      const groups = Array.isArray(s.thread_groups) ? s.thread_groups.length : 0;
      return (
        <Typography.Text type="secondary" className="tp-text-sm">
          {String(s.name ?? "")} · {String(s.method ?? "")} {String(s.url ?? "")}
          {groups > 0 ? ` · ${groups} 个线程组` : ""}
        </Typography.Text>
      );
    } },
    { title: "操作", key: "ops", width: 110, render: (_: unknown, v: PerfCaseVersion) => (
      <RowActions
        primary={{
          label: "与当前对比", testId: "perf-version-diff-" + v.version_no,
          onClick: () => setDiffing(v),
        }}
        items={canDelete ? [{
          key: "delete", label: "删除", danger: true,
          testId: "perf-version-del-" + v.version_no,
          onClick: () => void removeVersion(v),
        }] : []} />
    ) },
  ];

  const changeCols: ColumnsType<PerfCaseChange> = [
    { title: "序号", dataIndex: "seq", key: "seq", width: 70 },
    { title: "时间", dataIndex: "ts", key: "ts", width: 160,
      render: (v: string | null | undefined) => fmtTime(v) || "—" },
    { title: "动作", dataIndex: "action", key: "action", width: 170,
      render: (v: string) => <Tag>{v}</Tag> },
    { title: "操作人", dataIndex: "actor_name", key: "actor", width: 120,
      render: (v: string | null | undefined) => v || "—" },
    { title: "变更字段", key: "changes", render: (_: unknown, r: PerfCaseChange) => {
      const list = r.changes ?? [];
      if (!list.length) return <Typography.Text type="secondary">{r.entry || "—"}</Typography.Text>;
      return (
        <Space size={4} wrap>
          {list.map((ch, i) => (
            <Tag key={i} color="gold" data-testid="perf-change-field">{ch.field}</Tag>
          ))}
        </Space>
      );
    } },
  ];

  const diffRows = useMemo(() => {
    if (!diffing) return [];
    return diffSnapshots(diffing.snapshot ?? {}, currentSnapshot);
  }, [diffing, currentSnapshot]);

  return (
    <ModalShell open={open} title={`版本与变更历史${current?.name ? " · " + current.name : ""}`}
      size="lg" footer={<Button data-testid="perf-history-close" onClick={onClose}>关闭</Button>}
      onCancel={onClose}>
      <div data-testid="perf-history">
        {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 10 }} />}
        {loading ? <Spin data-testid="perf-history-loading" /> : (
          <Tabs data-testid="perf-history-tabs" items={[
            { key: "versions", label: `版本快照（${versions.length}）`, children: (
              versions.length === 0 ? (
                <Alert type="info" showIcon data-testid="perf-history-versions-empty"
                  message="还没有版本快照：创建、保存编辑或同步场景后会自动落一份" />
              ) : (
                <Table<PerfCaseVersion> rowKey="id" size="small" pagination={false}
                  dataSource={versions} columns={versionCols} data-testid="perf-version-table" />
              )
            ) },
            { key: "changes", label: `变更历史（${changeTotal}）`, children: (
              changes.length === 0 ? (
                <Alert type="info" showIcon data-testid="perf-history-changes-empty"
                  message="还没有变更流水" />
              ) : (
                <Table<PerfCaseChange> rowKey="id" size="small" pagination={false}
                  dataSource={changes} columns={changeCols} data-testid="perf-change-table" />
              )
            ) },
          ]} />
        )}
      </div>
      <Modal open={diffing !== null} title={diffing ? `版本 v${diffing.version_no} 与当前配置差异` : ""}
        footer={<Button data-testid="perf-diff-close" onClick={() => setDiffing(null)}>关闭</Button>}
        onCancel={() => setDiffing(null)} width={720} destroyOnHidden>
        <div data-testid="perf-version-diff">
          {diffRows.length === 0 ? (
            <Typography.Text type="secondary" data-testid="perf-diff-same">
              这一版与当前配置一致（没有字段差异）
            </Typography.Text>
          ) : (
            <Table<SnapshotDiffRow> rowKey="field" size="small" pagination={false}
              dataSource={diffRows} data-testid="perf-diff-table"
              columns={[
                { title: "字段", dataIndex: "field", key: "field", width: 160 },
                { title: "该版本", dataIndex: "from", key: "from", ellipsis: true,
                  render: (v: string) => v || "（空）" },
                { title: "当前", dataIndex: "to", key: "to", ellipsis: true,
                  render: (v: string) => v || "（空）" },
              ]} />
          )}
        </div>
      </Modal>
    </ModalShell>
  );
}
