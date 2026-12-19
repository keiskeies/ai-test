// 配额管理（计划 6.2 / G1，决策 D9「先软后硬」；0130 对齐 MS Quota.java）。
// 一页两层：
//   概览列表 = 每个空间的硬拦截开关、成员/项目用量、偏离值与 0130 扩展字段（并发/时长/VUM/资源池）；
//   编辑抽屉（QuotaEditDrawer，WorkspaceTab 的行菜单也进同一个抽屉）= 五格限额 + 模块开关
//   （workstation/track/api/ui/performance/report）+ use_default + 并发/时长/VUM/资源池
//   + 硬拦截开关 + 超限红字；支持恢复默认与删除配额引用（危险项收进 ⋯ 菜单）。
// 诚实口径：限额留空 = 不限；平台默认出厂就是全不限（本仓没有权威数字，业主在页面设定）。
// VUM 总量上限 99999999 来自 MS QuotaManagementService 校验原文（后端 VUM_TOTAL_MAX 同值）。
import { useCallback, useEffect, useState } from "react";
import {
  Alert, Button, Input, InputNumber, Modal, Select, Space, Switch, Tag,
  Typography, message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import DrawerShell from "../ui/DrawerShell";
import AdminTable from "../ui/AdminTable";
import RowActions from "../ui/RowActions";
import { rowSelBatch } from "../ui/batchMenu";
import EmptyState from "../ui/EmptyState";
import ListPanel from "../ui/ListPanel";
import { useRowSelect } from "../ui/useRowSelect";
import { exportRowsCsv } from "../shared/batchRun";
import { FilterBar } from "../ui/Toolbar";
import {
  MODULE_LABELS, QUOTA_KEYS, QUOTA_LABELS, QUOTA_MODULES, VUM_TOTAL_MAX, quotaApi,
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

/** 扩展字段空值口径：后端 update 对 null = 不改（不会清除已存值），清回默认要走「恢复默认」。 */
const EXTRA_HINT = "扩展项留空不会清除已存值；要回到平台默认请用「恢复默认」。";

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
  const [useDefault, setUseDefault] = useState(false);
  const [maxThreads, setMaxThreads] = useState<number | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [vumTotal, setVumTotal] = useState<number | null>(null);
  const [vumUsed, setVumUsed] = useState<number | null>(null);
  const [pools, setPools] = useState<string[]>([]);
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
      setUseDefault(Boolean(d.use_default));
      setMaxThreads(d.max_threads ?? null);
      setDuration(d.duration ?? null);
      setVumTotal(d.vum_total ?? null);
      setVumUsed(d.vum_used ?? null);
      setPools(d.resource_pool ?? []);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [workspace]);

  const save = async () => {
    if (!workspace) return;
    setSaving(true);
    try {
      const body = useDefault
        ? { use_default: true, hard_enforce: hard }
        : {
          limits, enabled_modules: modules, hard_enforce: hard, use_default: false,
          max_threads: maxThreads, duration, vum_total: vumTotal, vum_used: vumUsed,
          resource_pool: pools,
        };
      const d = await quotaApi.update(workspace.id, body);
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
          <Space style={{ marginBottom: 12 }}>
            <Switch data-testid="quota-use-default" checked={useDefault}
              onChange={setUseDefault} />
            <span>使用平台默认配额（开启后本空间的偏离值与扩展项清空，保留 VUM 已用与硬拦截开关）</span>
          </Space>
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
                  disabled={useDefault}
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
                <Switch size="small" disabled={useDefault} data-testid={"quota-module-" + m}
                  checked={modules[m] !== false}
                  onChange={(v) => setModules((s) => ({ ...s, [m]: v }))} />
                <span style={{ marginLeft: 8 }}>{MODULE_LABELS[m]}</span>
              </div>
            ))}
          </div>
          <Typography.Title level={5} style={{ marginTop: 16 }}>并发 / 时长 / VUM / 资源池</Typography.Title>
          <Typography.Paragraph type="secondary" className="tp-text-sm">
            {EXTRA_HINT}
          </Typography.Paragraph>
          <div data-testid="quota-extra">
            <div className="tp-quota-row" style={{ marginBottom: 8 }}>
              <span style={{ display: "inline-block", width: 110 }}>最大线程数</span>
              <InputNumber min={0} precision={0} style={{ width: 120 }} disabled={useDefault}
                data-testid="quota-max-threads" placeholder="不限"
                value={maxThreads} onChange={(v) => setMaxThreads(v ?? null)} />
              {detail?.defaults_extra?.max_threads != null && (
                <Typography.Text type="secondary" className="tp-text-sm">
                  {" "}平台默认 {detail.defaults_extra.max_threads}
                </Typography.Text>
              )}
            </div>
            <div className="tp-quota-row" style={{ marginBottom: 8 }}>
              <span style={{ display: "inline-block", width: 110 }}>压测时长</span>
              <InputNumber min={0} precision={0} style={{ width: 120 }} disabled={useDefault}
                data-testid="quota-duration" placeholder="不限"
                value={duration} onChange={(v) => setDuration(v ?? null)} />
              {detail?.defaults_extra?.duration != null && (
                <Typography.Text type="secondary" className="tp-text-sm">
                  {" "}平台默认 {detail.defaults_extra.duration}
                </Typography.Text>
              )}
            </div>
            <div className="tp-quota-row" style={{ marginBottom: 8 }}>
              <span style={{ display: "inline-block", width: 110 }}>VUM 总量</span>
              <InputNumber min={0} max={VUM_TOTAL_MAX} style={{ width: 140 }} disabled={useDefault}
                data-testid="quota-vum-total" placeholder="不限"
                value={vumTotal} onChange={(v) => setVumTotal(v ?? null)} />
            </div>
            <div className="tp-quota-row" style={{ marginBottom: 8 }}>
              <span style={{ display: "inline-block", width: 110 }}>VUM 已用</span>
              <InputNumber min={0} max={VUM_TOTAL_MAX} style={{ width: 140 }} disabled={useDefault}
                data-testid="quota-vum-used" placeholder="—"
                value={vumUsed} onChange={(v) => setVumUsed(v ?? null)} />
            </div>
            <div className="tp-quota-row" style={{ marginBottom: 8 }}>
              <span style={{ display: "inline-block", width: 110 }}>资源池绑定</span>
              <Select mode="tags" style={{ minWidth: 240 }} disabled={useDefault}
                data-testid="quota-resource-pool" value={pools}
                placeholder="输入资源池标识后回车添加"
                onChange={(v) => setPools(v as string[])} />
            </div>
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
  const sel = useRowSelect<QuotaRow>({
    rows, getId: (r) => r.workspace_id, testIdPrefix: "quota", resetKey: q,
  });

  const editingTarget: QuotaTarget | null = editing
    ? { id: editing.workspace_id, name: editing.workspace_name } : null;

  const confirmReset = (r: QuotaRow): void => {
    Modal.confirm({
      centered: true,
      title: "恢复为平台默认配额？",
      content: "将清空本空间的自定义限额、模块偏离与扩展项（保留 VUM 已用与硬拦截开关）。",
      okText: "恢复默认", cancelText: "取消",
      onOk: async () => {
        try {
          await quotaApi.reset(r.workspace_id);
          message.success("已恢复平台默认配额");
          await load();
        } catch { /* client 已 toast */ }
      },
    });
  };

  const confirmDelete = (r: QuotaRow): void => {
    Modal.confirm({
      centered: true,
      title: "删除该空间的配额配置？",
      content: "删除后按 MS 语义回落使用平台默认并保留 VUM 已用；空间本身与项目数据不受影响。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await quotaApi.remove(r.workspace_id);
          message.success("配额配置已删除");
          await load();
        } catch { /* client 已 toast */ }
      },
    });
  };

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
        const extra = [
          r.max_threads != null ? `并发=${r.max_threads}` : "",
          r.duration != null ? `时长=${r.duration}` : "",
          r.vum_total != null ? `VUM=${r.vum_total}` : "",
          (r.resource_pool ?? []).length ? `资源池=${(r.resource_pool ?? []).join("/")}` : "",
        ].filter(Boolean);
        if (!ks.length && !extra.length) {
          return <Typography.Text type="secondary" className="tp-text-sm">
            {r.use_default ? "使用平台默认" : "全部跟随平台默认"}
          </Typography.Text>;
        }
        const text = [
          ...ks.map((k) => `${QUOTA_LABELS[k] ?? k}=${r.limits[k] ?? "不限"}`), ...extra,
        ].join("，");
        return <span className="tp-text-sm">{text}</span>;
      },
    },
    {
      title: "硬拦截", dataIndex: "hard_enforce", key: "hard", width: 100,
      render: (v: boolean) => (v
        ? <Tag color="red" data-testid="quota-hard-on">开</Tag>
        : <Tag data-testid="quota-hard-off">关（只告警）</Tag>),
    },
    {
      title: "", key: "ops", width: 110, fixed: "right",
      render: (_: unknown, r: QuotaRow) => (
        // 门按逐行 my_role（后端投影）：普通成员没有管理口，给钮 = 假门，直接不画。
        canEditRow(r) ? (
          <RowActions
            testId={"quota-row-actions-" + r.workspace_id}
            primary={{ label: "编辑配额", testId: "quota-edit-" + r.workspace_id,
              onClick: () => setEditing(r) }}
            items={[
              { key: "reset", label: "恢复默认", testId: "quota-reset-" + r.workspace_id,
                onClick: () => confirmReset(r) },
              { key: "delete", label: "删除配额", danger: true,
                testId: "quota-delete-" + r.workspace_id, separatorBefore: true,
                onClick: () => confirmDelete(r) },
            ]} />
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
      {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：整批只做导出；行内危险动作走行首 ⋯。 */}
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
  const [maxThreads, setMaxThreads] = useState<number | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [vumTotal, setVumTotal] = useState<number | null>(null);
  const [pools, setPools] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) { setDefaults(null); return; }
    void quotaApi.defaultsGet().then((d) => {
      setDefaults(d);
      setLimits(Object.fromEntries(QUOTA_KEYS.map((k) => [k, d.limits[k] ?? null])) as Record<QuotaKey, number | null>);
      setModules(Object.fromEntries(QUOTA_MODULES.map((m) => [m, d.enabled_modules[m] !== false])));
      setMaxThreads(d.max_threads ?? null);
      setDuration(d.duration ?? null);
      setVumTotal(d.vum_total ?? null);
      setPools(d.resource_pool ?? []);
    }).catch(() => undefined);
  }, [open]);

  const save = async () => {
    setSaving(true);
    try {
      const d = await quotaApi.defaultsUpdate({
        limits, enabled_modules: modules, max_threads: maxThreads, duration,
        vum_total: vumTotal, resource_pool: pools,
      });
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
        <div className="tp-quota-row" style={{ marginBottom: 8 }}>
          <span style={{ display: "inline-block", width: 110 }}>最大线程数</span>
          <InputNumber min={0} precision={0} style={{ width: 120 }} data-testid="quota-default-max-threads"
            placeholder="不限" value={maxThreads} onChange={(v) => setMaxThreads(v ?? null)} />
        </div>
        <div className="tp-quota-row" style={{ marginBottom: 8 }}>
          <span style={{ display: "inline-block", width: 110 }}>压测时长</span>
          <InputNumber min={0} precision={0} style={{ width: 120 }} data-testid="quota-default-duration"
            placeholder="不限" value={duration} onChange={(v) => setDuration(v ?? null)} />
        </div>
        <div className="tp-quota-row" style={{ marginBottom: 8 }}>
          <span style={{ display: "inline-block", width: 110 }}>VUM 总量</span>
          <InputNumber min={0} max={VUM_TOTAL_MAX} style={{ width: 140 }} data-testid="quota-default-vum-total"
            placeholder="不限" value={vumTotal} onChange={(v) => setVumTotal(v ?? null)} />
        </div>
        <div className="tp-quota-row" style={{ marginBottom: 8 }}>
          <span style={{ display: "inline-block", width: 110 }}>资源池绑定</span>
          <Select mode="tags" style={{ minWidth: 220 }} data-testid="quota-default-resource-pool"
            value={pools} placeholder="输入资源池标识后回车添加"
            onChange={(v) => setPools(v as string[])} />
        </div>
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
