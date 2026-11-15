// 运行记录（§11.4.26 子集 + §13「1A：列表可看，详情后补」）。
// 详情抽屉复用 DebugPanel：调试页看到的断言卡与响应体，在记录里必须是同一套渲染，
// 否则「现场」与「档案」给出两种结论，用户不知道该信谁。
import { useEffect, useState } from "react";
import { Alert, Button, Card, Drawer, Empty, Select, Space, Table, Tag, Tooltip, Typography } from "antd";
import { ReloadOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import DebugPanel from "../api/DebugPanel";
import type { DebugResult } from "../api/DebugPanel";
import { statusColor } from "../api/req";
import { get } from "../api/client";
import { fmtTime } from "../shared/timefmt";
import { STATUSES, SUBJECT_TYPES, TRIGGERS } from "../shared/runVocab";
import type { Page, RunRow } from "../api/api";
import { useAuth } from "../auth/store";

const PAGE = 20;

// 触发来源与状态的展示词表在 shared/runVocab（与后端 Field(pattern=...) 同源，
// 由 runVocab.test.ts 钉死）：原先这两张表写死在本文件里，漂到过「筛选项里有 case、
// 后端 422 拒绝」和「T9 的 queued/running/cancelled 画成生码」两种实际故障。
function TriggerTag({ value }: { value: string }) {
  const m = TRIGGERS[value] ?? { icon: "?", label: value, color: "default" as const };
  return <Tag data-testid="run-trigger" color={m.color}>{m.icon + " " + m.label}</Tag>;
}

interface RunDetail extends RunRow {
  request_snapshot: Record<string, unknown> | null;
  response_snapshot: Record<string, unknown> | null;
  assertions: Array<Record<string, unknown>> | null;
}

// 快照 → DebugResult：与调试页共用渲染，字段缺失就照实缺失（不编造响应）。
function toResult(d: RunDetail): DebugResult {
  const snap = (d.response_snapshot ?? {}) as Record<string, unknown>;
  return {
    run_id: d.id,
    ok: d.status !== "error",
    passed: d.status === "passed",
    status: d.status_code,
    headers: (snap.headers ?? {}) as Record<string, string>,
    body_text: (snap.body_text as string | undefined) ?? null,
    truncated: Boolean(snap.truncated),
    body_size: Number(snap.body_size ?? 0),
    elapsed_ms: d.elapsed_ms ?? Number(snap.elapsed_ms ?? 0),
    error: d.error,
    assertions: d.assertions ?? [],
    env_name: d.env_name,
  };
}

function RunsWorkbench() {
  const { project } = useAuth();
  const pid = project!.id;
  const [items, setItems] = useState<RunRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [trigger, setTrigger] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState<string | undefined>(undefined);
  // R112：UI 运行会出现在列表里——没有这个筛选，它就只能混在全量里看
  const [subjectType, setSubjectType] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [detail, setDetail] = useState<RunDetail | null>(null);

  function qs(c: string | null): string {
    const q = new URLSearchParams({ project_id: pid, size: String(PAGE) });
    if (trigger) q.set("trigger", trigger);
    if (status) q.set("status", status);
    if (subjectType) q.set("subject_type", subjectType);
    if (c) q.set("cursor", c);
    return "/runs?" + q.toString();
  }

  async function load(reset: boolean): Promise<void> {
    setLoading(true);
    setFailed(false);
    try {
      const next = reset ? null : cursor;
      const r = await get<Page<RunRow>>(qs(next), { silent: true });
      setItems((prev) => (next === null ? r.items : [...prev, ...r.items]));
      setCursor(r.next_cursor);
    } catch {
      // 403（角色被改）与网络故障都要摊开说：装成「暂无记录」是把故障演成空数据
      setFailed(true);
      if (reset) { setItems([]); setCursor(null); }
    } finally { setLoading(false); }
  }

  useEffect(() => { void load(true); }, [pid, trigger, status, subjectType]);

  async function openDetail(id: string): Promise<void> {
    setDetail(null);
    try { setDetail(await get<RunDetail>("/runs/" + id + "?project_id=" + encodeURIComponent(pid))); }
    catch { /* client 已 toast，抽屉不打开 */ }
  }
  const cols: ColumnsType<RunRow> = [
    { title: "时间", dataIndex: "created_at", width: 168, render: (v: string | null) => (
      // UTC 存储 / Asia/Shanghai 展示（§3.4-6）：换算在 shared/timefmt，页面不碰字符串切片。
      // 老写法 slice(0,19) 显示的是 UTC 钟点，比真实时间早 8 小时，而形状正则测不出来（R68）。
      <Typography.Text data-testid="run-time" style={{ fontSize: 12 }}>
        {fmtTime(v) ?? "—"}
      </Typography.Text>) },
    { title: "对象", dataIndex: "subject_name", render: (v: string | null, r: RunRow) => (
      <Space size={4}>
        <Typography.Text data-testid="run-subject">{v ?? "（对象已删除）"}</Typography.Text>
        <Tooltip title={"对象类型：" + r.subject_type}>
          {/* R112：词表查不到就渲染原文——老写法 `=== "api_case" ? "用例" : "接口"`
              会把 ui_case 贴成「接口」，那是主动说错。宁可生码，不可撒谎。 */}
          <Tag data-testid="run-subject-type" style={{ marginInlineEnd: 0 }}
            color={(SUBJECT_TYPES[r.subject_type] ?? { color: "default" }).color}>
            {(SUBJECT_TYPES[r.subject_type] ?? { label: r.subject_type }).label}
          </Tag>
        </Tooltip>
      </Space>) },
    { title: "触发", dataIndex: "trigger", width: 92, render: (v: string) => <TriggerTag value={v} /> },
    { title: "状态", dataIndex: "status", width: 104, render: (v: string) => {
      const m = STATUSES[v] ?? { label: v, color: "default" };
      return <Tag data-testid="run-status" color={m.color}>{m.label}</Tag>;
    } },
    { title: "码", dataIndex: "status_code", width: 74, render: (v: number | null) => (
      <Tag data-testid="run-code" color={statusColor(v)}>{v ?? "—"}</Tag>) },
    { title: "耗时", dataIndex: "elapsed_ms", width: 88, render: (v: number | null) => (
      <Typography.Text style={{ fontSize: 12 }}>{v == null ? "—" : v + " ms"}</Typography.Text>) },
    { title: "环境", dataIndex: "env_name", width: 100, render: (v: string | null) => v ?? "—" },
    { title: "执行人", dataIndex: "created_by_name", width: 100, render: (v: string | null) => v ?? "—" },
    { title: "", key: "ops", width: 66, render: (_: unknown, r: RunRow) => (
      <Button size="small" type="link" data-testid="run-detail" onClick={() => void openDetail(r.id)}>详情</Button>) },
  ];

  return (
    <div data-testid="runs-body">
      <Space style={{ marginBottom: 12 }} wrap data-testid="runs-filters">
        <Select allowClear placeholder="对象类型" style={{ width: 140 }} value={subjectType}
          onChange={(v) => setSubjectType(v)} data-testid="runs-filter-subject-type"
          options={Object.entries(SUBJECT_TYPES).map(([k, v]) => ({ value: k, label: v.label }))} />
        <Select allowClear placeholder="触发方式" style={{ width: 140 }} value={trigger}
          onChange={(v) => setTrigger(v)} data-testid="runs-filter-trigger"
          options={Object.entries(TRIGGERS).map(([k, v]) => ({ value: k, label: v.icon + " " + v.label }))} />
        <Select allowClear placeholder="状态" style={{ width: 130 }} value={status}
          onChange={(v) => setStatus(v)} data-testid="runs-filter-status"
          options={Object.entries(STATUSES).map(([k, v]) => ({ value: k, label: v.label }))} />
        <Button icon={<ReloadOutlined />} onClick={() => void load(true)} loading={loading}>刷新</Button>
      </Space>
      {failed && (
        <Alert type="warning" showIcon style={{ marginBottom: 12 }}
          message="运行记录没取到" description="可能是角色刚被改动或网络不通，点「刷新」重试" />
      )}
      <Table<RunRow>
        rowKey="id"
        size="small"
        loading={loading}
        columns={cols}
        dataSource={items}
        pagination={false}
        scroll={{ x: 980 }}
        onRow={(r) => ({ "data-testid": "run-row", "data-run-id": r.id } as React.HTMLAttributes<HTMLTableRowElement>)}
        locale={{ emptyText: (
          <Empty data-testid="runs-empty" description={(
            <span data-testid="runs-empty-hint">
              {failed ? "暂时取不到记录" : "还没有运行记录，去接口管理点一次「调试」就会出现在这里"}
            </span>
          )} />
        ) }}
      />
      {cursor && (
        <div style={{ textAlign: "center", marginTop: 12 }}>
          <Button data-testid="runs-more" onClick={() => void load(false)} loading={loading}>加载更多</Button>
        </div>
      )}
      <Drawer open={detail !== null} width={720} onClose={() => setDetail(null)}
        title={detail ? "运行详情 · " + (detail.subject_name ?? "") : "运行详情"}
        data-testid="run-drawer">
        {detail && (
          <>
          <Space wrap size={6} style={{ marginBottom: 12 }}>
            <TriggerTag value={detail.trigger} />
            <Tag color={(STATUSES[detail.status] ?? { color: "default" }).color}>
              {(STATUSES[detail.status] ?? { label: detail.status }).label}</Tag>
            <Tag color={statusColor(detail.status_code)}>{detail.status_code ?? "无响应码"}</Tag>
            {detail.env_name && <Tag>{detail.env_name}</Tag>}
            <Typography.Text type="secondary">谁：{detail.created_by_name ?? "未知"}</Typography.Text>
          </Space>
          <Card size="small" title="请求" data-testid="run-request" style={{ marginBottom: 12 }}>
            <pre className="tp-mono" style={{ margin: 0, maxHeight: 200, overflow: "auto" }}>
              {JSON.stringify(detail.request_snapshot ?? {}, null, 2)}
            </pre>
          </Card>
          <DebugPanel result={toResult(detail)} />
          </>
        )}
      </Drawer>
    </div>
  );
}

export default function RunsPage() {
  return (
    <div data-testid="page-runs">
      <PageHead title="运行记录" />
      <ProjectGate>
        <RunsWorkbench />
      </ProjectGate>
    </div>
  );
}
