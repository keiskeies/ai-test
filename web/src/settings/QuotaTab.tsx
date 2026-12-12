// 配额管理（计划 6.2 / G1，决策 D9「先软后硬」）。
// 一页两层：
//   概览列表 = 每个空间的硬拦截开关、成员/项目用量与偏离值（系统管理员全见，空间管理员只见自己）；
//   编辑抽屉（QuotaEditDrawer，WorkspaceTab 的行菜单也进同一个抽屉）= 五格限额 +
//   模块开关 + 硬拦截开关 + 超限红字。
// 诚实口径：限额留空 = 不限；平台默认出厂就是全不限（本仓没有权威数字，业主在页面设定）。
import { useCallback, useEffect, useState } from "react";
import {
  Alert, Button, Input, InputNumber, Modal, Space, Switch, Tag,
  Typography, message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import DrawerShell from "../ui/DrawerShell";
import AdminTable from "../ui/AdminTable";
import { rowSelBatch } from "../ui/batchMenu";
import EmptyState from "../ui/EmptyState";
import ListPanel from "../ui/ListPanel";
import { useRowSelect } from "../ui/useRowSelect";
import { exportRowsCsv } from "../shared/batchRun";
import { FilterBar } from "../ui/Toolbar";
import {
  MODULE_LABELS, QUOTA_KEYS, QUOTA_LABELS, QUOTA_MODULES, quotaApi,
  type QuotaDefaults, type QuotaDetail, type QuotaKey, type QuotaRow,
} from "../api/workspaces";

/** 编辑入口的最小入参：WorkspaceTab 传整行 WorkspaceItem 也满足。 */
export interface QuotaTarget {
  id: string;
  name: string;
}

const canEditRow = (r: QuotaRow) =>
  r.my_role === "SYSTEM_ADMIN" || r.my_role === "WORKSPACE_ADMIN";

const exceededText = (exceeded: string[]) =>
  exceeded.map((k) => QUOTA_LABELS[k] ?? k).join("、");

export function QuotaEditDrawer({ workspace, onClose, onSaved }: {
  workspace: QuotaTarget | null;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const [detail, setDetail] = useState<QuotaDetail | null>(null);
  const [limits, setLimits] = useState<Record<QuotaKey, number | null>>(
    () => Object.fromEntries(QUOTA_KEYS.map((k) => [k, null])) as Record<QuotaKey, number | null>);
  const [modules, setModules] = useState<Record<string, boolean>>({});
  const [hard, setHard] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!workspace) { setDetail(null); return; }
    let alive = true;
    void quotaApi.get(workspace.id).then((d) => {
      if (!alive) return;
      setDetail(d);
      setLimits(Object.fromEntries(QUOTA_KEYS.map((k) => [k, d.limits[k] ?? null])) as Record<QuotaKey, number | null>);
      setModules(Object.fromEntries(QUOTA_MODULES.map((m) => [m, d.enabled_modules[m] !== false])));
      setHard(d.hard_enforce);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [workspace]);

  const save = async () => {
    if (!workspace) return;
    setSaving(true);
    try {
      const d = await quotaApi.update(workspace.id, { limits, enabled_modules: modules, hard_enforce: hard });
      setDetail(d);
      message.success("配额已保存");
      onSaved?.();
    } finally {
      setSaving(false);
    }
  };

  return (
    <DrawerShell title={workspace ? `配额 · ${workspace.name}` : "配额"}
      open={Boolean(workspace)} onClose={onClose} destroyOnHidden>
      {workspace && (
        <div data-testid="quota-drawer">
          {detail && detail.exceeded.length > 0 && (
            <Alert type="error" showIcon style={{ marginBottom: 12 }}
              data-testid="quota-exceeded"
              message={detail.hard_enforce
                ? `已超限：${exceededText(detail.exceeded)}（硬拦截开启，超限的新增会被拒绝）`
                : `已超限：${exceededText(detail.exceeded)}（未开硬拦截，只告警不阻断）`} />
          )}
          <Typography.Title level={5}>计数限额（留空 = 不限）</Typography.Title>
          <div data-testid="quota-limits">
            {QUOTA_KEYS.map((k) => (
              <div key={k} className="tp-quota-row" style={{ marginBottom: 8 }}>
                <span data-testid={"quota-label-" + k} style={{ display: "inline-block", width: 110 }}>
                  {QUOTA_LABELS[k]}
                  {detail && (
                    <Typography.Text type="secondary" className="tp-text-sm">
                      {" "}已用 {detail.usage[k] ?? 0}
                    </Typography.Text>
                  )}
                </span>
                <InputNumber min={0} precision={0} style={{ width: 120 }}
                  data-testid={"quota-limit-" + k} placeholder="不限"
                  value={limits[k]}
                  onChange={(v) => setLimits((s) => ({ ...s, [k]: v ?? null }))} />
                {detail && detail.limits[k] != null && (
                  <Typography.Text type="secondary" className="tp-text-sm"> / 上限 {detail.limits[k]}</Typography.Text>
                )}
                {detail && detail.exceeded.includes(k) && (
                  <Tag color="red" style={{ marginLeft: 8 }}>超限</Tag>
                )}
              </div>
            ))}
          </div>
          <Typography.Title level={5} style={{ marginTop: 16 }}>模块开关</Typography.Title>
          <div data-testid="quota-modules">
            {QUOTA_MODULES.map((m) => (
              <div key={m} className="tp-quota-row" style={{ marginBottom: 8 }}>
                <Switch size="small" data-testid={"quota-module-" + m}
                  checked={modules[m] !== false}
                  onChange={(v) => setModules((s) => ({ ...s, [m]: v }))} />
                <span style={{ marginLeft: 8 }}>{MODULE_LABELS[m]}</span>
              </div>
            ))}
          </div>
          <Space style={{ marginTop: 16 }}>
            <Switch data-testid="quota-hard" checked={hard} onChange={setHard} />
            <span>硬拦截（开启后超限的新增直接拒绝；关闭时只告警不阻断）</span>
          </Space>
          <div style={{ marginTop: 24 }}>
            <Button type="primary" data-testid="quota-save" loading={saving}
              onClick={() => void save()}>保存</Button>
          </div>
        </div>
      )}
    </DrawerShell>
  );
}

export default function QuotaTab({ isSysAdmin }: { isSysAdmin: boolean }) {
  const [rows, setRows] = useState<QuotaRow[]>([]);
  const [q, setQ] = useState("");
  const [loadErr, setLoadErr] = useState("");
  const [editing, setEditing] = useState<QuotaRow | null>(null);
  const [defaultsOpen, setDefaultsOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await quotaApi.list(q);
      setRows(r.items);
      setLoadErr("");
    } catch (e) {
      setLoadErr((e as Error).message);
    }
  }, [q]);

  useEffect(() => { void load(); }, [load]);

  // 勾选列全站统一（2026-12-11）：搜索一变就清空勾选，批量条条数必须与眼前这张表对得上。
  // 配额没有删除语义：批量动作只有「导出所选」。
  const sel = useRowSelect<QuotaRow>({
    rows, getId: (r) => r.workspace_id, testIdPrefix: "quota", resetKey: q,
  });

  const editingTarget: QuotaTarget | null = editing
    ? { id: editing.workspace_id, name: editing.workspace_name } : null;

  const cols: ColumnsType<QuotaRow> = [
    {
      title: "工作空间", dataIndex: "workspace_name", key: "name",
      render: (v: string) => <Typography.Text strong>{v}</Typography.Text>,
    },
    {
      title: "所属组织", dataIndex: "org_name", key: "org", width: 150,
      render: (v: string | null) => <span className="tp-text-sm">{v || "—"}</span>,
    },
    { title: "成员", dataIndex: "member_count", key: "mc", width: 80 },
    { title: "项目", dataIndex: "project_count", key: "pc", width: 80 },
    {
      title: "自定义限额", key: "limits", width: 220,
      render: (_: unknown, r: QuotaRow) => {
        const ks = Object.keys(r.limits ?? {});
        if (!ks.length) return <Typography.Text type="secondary" className="tp-text-sm">全部跟随平台默认</Typography.Text>;
        return <span className="tp-text-sm">{ks.map((k) => `${QUOTA_LABELS[k] ?? k}=${r.limits[k] ?? "不限"}`).join("，")}</span>;
      },
    },
    {
      title: "硬拦截", dataIndex: "hard_enforce", key: "hard", width: 100,
      render: (v: boolean) => (v
        ? <Tag color="red" data-testid="quota-hard-on">开</Tag>
        : <Tag data-testid="quota-hard-off">关（只告警）</Tag>),
    },
    {
      title: "", key: "ops", width: 96, fixed: "right",
      render: (_: unknown, r: QuotaRow) => (
        // 门按逐行 my_role（后端投影）：普通成员没有管理口，给钮 = 假门，直接不画。
        canEditRow(r) ? (
          <Button size="small" data-testid={"quota-edit-" + r.workspace_id}
            onClick={() => setEditing(r)}>编辑配额</Button>
        ) : <span className="tp-text-sm">—</span>
      ),
    },
  ];

  return (
    <div data-testid="tab-quota" className="tp-fill-body">
      <ListPanel toolbar={(<>
        <FilterBar actions={isSysAdmin ? (
          <Button data-testid="quota-defaults" onClick={() => setDefaultsOpen(true)}>平台默认值</Button>
        ) : undefined}>
          <Input.Search allowClear placeholder="按空间名称搜索" style={{ width: 240 }}
            data-testid="quota-search" onSearch={(v) => setQ(v)} />
        </FilterBar>
        {loadErr ? <Typography.Text type="danger" data-testid="quota-error">{loadErr}</Typography.Text> : null}
      </>)}>
      {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：配额没有删除语义，只有「导出所选」。 */}
      <AdminTable<QuotaRow> rowKey="workspace_id" dataSource={rows}
        batchMenu={rowSelBatch(sel.bulk, [{
          key: "export", label: "导出所选", testId: "quota-batch-export",
          onClick: () => exportRowsCsv(rows.filter((r) => sel.selected.includes(r.workspace_id)), cols, "配额"),
        }], "quota-batch-bar")}
        onRow={(r) => ({ "data-testid": "quota-row-" + r.workspace_id } as React.HTMLAttributes<HTMLTableRowElement>)}
        rowSelection={sel.rowSelection}
        columns={cols}
        locale={{ emptyText: loadErr
          ? <EmptyState compact variant="error" title="配额列表没取到，以上方的加载失败提示为准" />
          : q
            ? <EmptyState compact variant="filtered" title="当前搜索条件下没有匹配的工作空间"
                primary={<Button size="small" data-testid="quota-empty-clear"
                  onClick={() => setQ("")}>清除搜索</Button>} />
            // D417 账上正当无把手：建空间的动作在**同一张卡的相邻页签**（workspaces.tsx 的
            // 「空间管理」→ ws-create），本页签套 Tabs 的 destroyOnHidden——就地挂一枚等于
            // 把同一个入口在同一页开两扇门。所以这里给的是指路话，不挂假把手。
            : <EmptyState compact variant="first" title="还没有工作空间，先去工作空间页建一个" /> }} />
      </ListPanel>

      <QuotaEditDrawer workspace={editingTarget} onClose={() => setEditing(null)}
        onSaved={() => void load()} />
      <QuotaDefaultsModal open={defaultsOpen} onClose={() => setDefaultsOpen(false)} />
    </div>
  );
}

/** 平台默认值（仅系统管理员入口；后端存 system_parameter，改完对所有「没有空间偏离值」的格子生效）。 */
function QuotaDefaultsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [defaults, setDefaults] = useState<QuotaDefaults | null>(null);
  const [limits, setLimits] = useState<Record<QuotaKey, number | null>>(
    () => Object.fromEntries(QUOTA_KEYS.map((k) => [k, null])) as Record<QuotaKey, number | null>);
  const [modules, setModules] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) { setDefaults(null); return; }
    void quotaApi.defaultsGet().then((d) => {
      setDefaults(d);
      setLimits(Object.fromEntries(QUOTA_KEYS.map((k) => [k, d.limits[k] ?? null])) as Record<QuotaKey, number | null>);
      setModules(Object.fromEntries(QUOTA_MODULES.map((m) => [m, d.enabled_modules[m] !== false])));
    }).catch(() => undefined);
  }, [open]);

  const save = async () => {
    setSaving(true);
    try {
      const d = await quotaApi.defaultsUpdate({ limits, enabled_modules: modules });
      setDefaults(d);
      message.success("平台默认配额已保存");
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="平台默认配额" okText="保存" cancelText="取消"
      confirmLoading={saving} onOk={() => void save()} onCancel={onClose} destroyOnHidden>
      <div data-testid="quota-defaults-modal">
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          平台默认值对所有「没有本空间偏离值」的格子生效；空间里改过的格子以空间为准。
          留空 = 不限（出厂口径：全部不限——本仓没有权威出厂数字，不编）。
        </Typography.Paragraph>
        {QUOTA_KEYS.map((k) => (
          <div key={k} className="tp-quota-row" style={{ marginBottom: 8 }}>
            <span style={{ display: "inline-block", width: 110 }}>{QUOTA_LABELS[k]}</span>
            <InputNumber min={0} precision={0} style={{ width: 120 }}
              data-testid={"quota-default-" + k} placeholder="不限"
              value={limits[k]}
              onChange={(v) => setLimits((s) => ({ ...s, [k]: v ?? null }))} />
          </div>
        ))}
        <Typography.Title level={5} style={{ marginTop: 12 }}>模块默认开关</Typography.Title>
        {QUOTA_MODULES.map((m) => (
          <div key={m} className="tp-quota-row" style={{ marginBottom: 8 }}>
            <Switch size="small" data-testid={"quota-default-module-" + m}
              checked={modules[m] !== false}
              onChange={(v) => setModules((s) => ({ ...s, [m]: v }))} />
            <span style={{ marginLeft: 8 }}>{MODULE_LABELS[m]}</span>
          </div>
        ))}
      </div>
    </Modal>
  );
}


