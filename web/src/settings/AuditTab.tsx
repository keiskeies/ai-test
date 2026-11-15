// 审计日志（§11.4.27 Tab4 子集）：入口 + 动作 + 成败筛选，游标「加载更多」。
// 读的是 GET /audit；只有 write 以上入口才落审计（GET 不审计是设计决定），所以这里看到
// 的永远是「动过东西」的记录——空列表不是 bug，得在空态里说清楚。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Card, Empty, Input, Select, Space, Table, Tag, Typography } from "antd";
import { ReloadOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { get } from "../api/client";
import { fmtTime } from "../shared/timefmt";
import type { AuditRow, Page } from "../api/api";

const PAGE = 20;
const ENTRIES: Record<string, string> = { http: "HTTP", agent: "Pilot", schedule: "定时" };

export default function AuditTab({ projectId }: { projectId: string }) {
  const [items, setItems] = useState<AuditRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [entry, setEntry] = useState<string | undefined>(undefined);
  const [action, setAction] = useState("");
  const [ok, setOk] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [openRow, setOpenRow] = useState<AuditRow | null>(null);

  const load = useCallback(async (reset: boolean): Promise<void> => {
    setLoading(true);
    setFailed(false);
    try {
      const next = reset ? null : cursor;
      const q = new URLSearchParams({ project_id: projectId, size: String(PAGE) });
      if (entry) q.set("entry", entry);
      if (action.trim()) q.set("action", action.trim());
      if (ok) q.set("ok", ok);
      if (next) q.set("cursor", next);
      const r = await get<Page<AuditRow>>("/audit?" + q.toString(), { silent: true });
      setItems((prev) => (next === null ? r.items : [...prev, ...r.items]));
      setCursor(r.next_cursor);
    } catch { setFailed(true); if (reset) { setItems([]); setCursor(null); } }
    finally { setLoading(false); }
  }, [projectId, entry, action, ok, cursor]);

  useEffect(() => { void load(true); }, [projectId, entry, ok]);

  const cols: ColumnsType<AuditRow> = [
    { title: "时间", dataIndex: "ts", width: 168, render: (v: string | null) => (
      // 换算走 shared/timefmt（§3.4-6：UTC 存储 / Asia/Shanghai 展示）。
      // 原先是 slice(0,19)：形状对、钟点比真实时间早 8 小时，而形状正则的测试抓不到。
      <Typography.Text data-testid="audit-time" style={{ fontSize: 12 }}
        >{fmtTime(v) ?? "—"}</Typography.Text>) },
    { title: "操作人", dataIndex: "user_name", width: 110, render: (v: string | null) => v ?? "未知" },
    { title: "入口", dataIndex: "entry", width: 78, render: (v: string) => (
      <Tag data-testid="audit-entry" color={v === "agent" ? "purple" : v === "schedule" ? "geekblue" : "default"}
        >{ENTRIES[v] ?? v}</Tag>) },
    { title: "动作", dataIndex: "action", render: (v: string) => (
      <Typography.Text className="tp-mono" data-testid="audit-action">{v}</Typography.Text>) },
    { title: "结果", dataIndex: "ok", width: 78, render: (v: boolean) => (
      <Tag data-testid="audit-ok" color={v ? "green" : "red"}>{v ? "成功" : "失败"}</Tag>) },
    { title: "", key: "ops", width: 60, render: (_: unknown, r: AuditRow) => (
      <Button size="small" type="link" data-testid="audit-detail" onClick={() => setOpenRow(r)}>细节</Button>) },
  ];

  return (
    <div data-testid="tab-audit">
      <Space style={{ marginBottom: 12 }} wrap data-testid="audit-filters">
        <Select allowClear placeholder="入口" style={{ width: 120 }} value={entry} data-testid="audit-filter-entry"
          onChange={setEntry} options={Object.entries(ENTRIES).map(([v, l]) => ({ value: v, label: l }))} />
        <Select allowClear placeholder="结果" style={{ width: 110 }} value={ok} data-testid="audit-filter-ok"
          onChange={setOk} options={[{ value: "true", label: "成功" }, { value: "false", label: "失败" }]} />
        <Input.Search allowClear placeholder="动作，如 env_create" style={{ width: 220 }} data-testid="audit-filter-action"
          onSearch={(v) => setAction(v)} />
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load(true)}>刷新</Button>
      </Space>
      {failed && (
        <Alert type="warning" showIcon style={{ marginBottom: 12 }} message="审计日志没取到"
          description="审计只有系统管理员能读；若你刚被改动角色，请重新登录" />
      )}
      <Table<AuditRow> rowKey="id" size="small" loading={loading} columns={cols} dataSource={items}
        pagination={false} scroll={{ x: 860 }}
        onRow={(r) => ({ "data-testid": "audit-row", "data-audit-id": r.id } as React.HTMLAttributes<HTMLTableRowElement>)}
        expandable={{ expandedRowRender: (r) => (
          <pre className="tp-mono" style={{ margin: 0, maxHeight: 220, overflow: "auto" }}
            >{JSON.stringify(r.diff ?? {}, null, 2)}</pre>
        ), showExpandColumn: false }}
        locale={{ emptyText: (
          <Empty description="这段时间没有写操作被记录（只读查询不进审计，这是设计如此）" />
        ) }} />
      {cursor && (
        <div style={{ textAlign: "center", marginTop: 12 }}>
          <Button data-testid="audit-more" loading={loading} onClick={() => void load(false)}>加载更多</Button>
        </div>
      )}
      {openRow && (
        <Card size="small" style={{ marginTop: 12 }} title={"细节 · " + openRow.action}
          data-testid="audit-detail-card" extra={<Button type="link" size="small" data-testid="audit-detail-close"
            onClick={() => setOpenRow(null)}>收起</Button>}>
          <Typography.Paragraph style={{ fontSize: 12, marginBottom: 6 }}>
            目标：{openRow.target || "—"} · 用户 id：{openRow.user_id ?? "—"}
          </Typography.Paragraph>
          <pre className="tp-mono" data-testid="audit-detail-body" style={{ margin: 0, maxHeight: 260, overflow: "auto" }}
            >{JSON.stringify(openRow.diff ?? {}, null, 2)}</pre>
        </Card>
      )}
    </div>
  );
}
