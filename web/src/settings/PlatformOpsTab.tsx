// 平台运维（D203）：服务集成 / 资源池 / 插件登记三块（0138 补齐系统级资源池与插件作用域、
// 手动连通性测试）。三块的共同口径：不做假接通——集成连通性测试只在用户点击后真实发起
// 有限请求（无令牌如实标注匿名探测）、资源池容量只是登记值、插件没有装载点（loadable 恒 false）。
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert, Button, Input, InputNumber, Select, Space, Switch, Table, Tag, Tooltip, Typography, message,
} from "antd";
import { PlusOutlined, ReloadOutlined } from "../ui/icons";
import {
  platformOpsApi, type Integration, type IntegrationTestResult, type Plugin, type Pool,
} from "../api/platformOps";
import { ApiErr } from "../api/client";
import { can } from "../auth/perms";
import RowActions from "../ui/RowActions";
import ModalShell from "../ui/ModalShell";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { useNarrowLayout } from "../ui/useNarrowLayout";
// 资源池 kind 词表在 shared/（跨页共享的后端枚举，runConfigModal 也消费它——见该文件注释）。
import { POOL_KIND_LABEL } from "../shared/poolVocab";

const INTEGRATION_KIND_LABEL: Record<string, string> = {
  github: "GitHub", gitlab: "GitLab", gitee: "Gitee",
};
const PLUGIN_KIND_LABEL: Record<string, string> = {
  protocol: "协议", assertion: "断言",
};

// ══════════ 服务集成 ══════════
function IntegrationModal({ open, projectId, editing, onClose, onSaved }: {
  open: boolean; projectId: string; editing: Integration | null;
  onClose: () => void; onSaved: () => void;
}) {
  const [kind, setKind] = useState("github");
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [token, setToken] = useState("");
  const [description, setDescription] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setKind(editing?.kind ?? "github"); setName(editing?.name ?? "");
    setBaseUrl(editing?.base_url ?? ""); setToken("");
    setDescription(editing?.description ?? ""); setEnabled(editing?.enabled ?? true);
    setErr(null);
  }, [open, editing]);

  async function submit(): Promise<void> {
    if (!name.trim() || !baseUrl.trim()) { message.warning("名称与 base_url 必填"); return; }
    setBusy(true); setErr(null);
    try {
      if (editing) {
        await platformOpsApi.updateIntegration(projectId, editing.id, {
          name: name.trim(), base_url: baseUrl.trim(), description,
          enabled, ...(token ? { token } : {}),
        });
      } else {
        await platformOpsApi.createIntegration({
          project_id: projectId, kind, name: name.trim(), base_url: baseUrl.trim(),
          token: token || null, description, enabled,
        });
      }
      message.success(editing ? "已保存" : "服务集成已创建");
      onSaved(); onClose();
    } catch (e) {
      if (e instanceof ApiErr) setErr(e.message);
    } finally { setBusy(false); }
  }

  return (
    <ModalShell open={open} onCancel={onClose} centered size="md"
      title={editing ? "编辑服务集成" : "新建服务集成"} okText="保存" cancelText="取消"
      okButtonProps={{ loading: busy, "data-testid": "si-save" }} onOk={() => void submit()}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <Space size={12} wrap>
          <div>
            <Typography.Text strong>平台</Typography.Text>
            {/* 平台类型是创建时的身份：后端更新入口不含 kind，这里编辑态锁住避免「改了没生效」。 */}
            <Select data-testid="si-kind" value={kind} style={{ width: 140 }} disabled={editing !== null}
              onChange={setKind}
              options={Object.entries(INTEGRATION_KIND_LABEL).map(([value, label]) => ({ value, label }))} />
          </div>
          <div>
            <Typography.Text strong>启用</Typography.Text>
            <Switch checked={enabled} onChange={setEnabled} />
          </div>
        </Space>
        <div>
          <Typography.Text strong>名称</Typography.Text>
          <Input data-testid="si-name" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>base_url</Typography.Text>
          <Input data-testid="si-url" maxLength={500} value={baseUrl}
            placeholder="https://api.github.com" onChange={(e) => setBaseUrl(e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>访问令牌</Typography.Text>
          <Input.Password data-testid="si-token" maxLength={500} value={token}
            placeholder={editing?.has_token
              ? `已保存（${editing.token_hint ?? "****"}），留空保持不变`
              : "可选；保存后只回显末 4 位"}
            onChange={(e) => setToken(e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>说明</Typography.Text>
          <Input.TextArea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        {err && <Alert type="error" showIcon message={err} />}
      </Space>
    </ModalShell>
  );
}

export function IntegrationsSection({ projectId, perms }: { projectId: string; perms: string[] }) {
  const [items, setItems] = useState<Integration[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [kw, setKw] = useState("");
  // D1612：1024 展开态实测 cw=472，固定列 90+120+80+96 把「名称」「base_url」各压到 43px。
  // ≤1439 让出「平台」「令牌」，≤1200 再让出「启用」——两列弹性列各回 148→188px。
  // 令牌只显示末 4 位、平台是给 Tag 的枚举，窄档收掉不丢信息面（详情仍在编辑抽屉）。
  const narrowCols = useNarrowColumns();
  const narrowLayout = useNarrowLayout();
  const [modal, setModal] = useState<{ editing: Integration | null } | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<
    (IntegrationTestResult & { id: string; name: string }) | null
  >(null);
  const canCreate = can(perms, "integration:integration:create");
  const canUpdate = can(perms, "integration:integration:update");
  const canDelete = can(perms, "integration:integration:delete");

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      setItems((await platformOpsApi.integrations(projectId, kw || undefined)).items);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "服务集成加载失败");
    } finally { setLoading(false); }
  }, [projectId, kw]);
  useEffect(() => { void load(); }, [load]);

  // 删除没有二次确认——这是登记面原有口径（登记的是配置，不是数据），本次只把它
  // 从行内挪进 ⋯，不顺手加确认框，也不改「已删除」这句提示。
  async function remove(r: Integration): Promise<void> {
    await platformOpsApi.deleteIntegration(projectId, r.id);
    message.success("已删除");
    await load();
  }

  async function runTest(r: Integration): Promise<void> {
    setTestingId(r.id);
    try {
      const res = await platformOpsApi.testIntegration(projectId, r.id);
      setTestResult({ ...res, id: r.id, name: r.name });
    } catch (e) {
      setTestResult({
        id: r.id, name: r.name, ok: false, http_status: null, authenticated: false,
        message: e instanceof ApiErr ? e.message : "连通性测试请求失败",
      });
    } finally { setTestingId(null); }
  }

  return (
    <section data-testid="platform-integrations">
      {/* D1114：对齐 MS 设置页的表头（#/setting/plugin 实测 .table-title 高 40、字号 18px/700）——
          标题独占一行，工具条另起一行（左动作组、右搜索）；此前标题与按钮、搜索挤在同一条 Space 里，
          标题还是 antd h5 的 16px，比同站其他设置页（插件管理/资源池）的 18px 标题小一号。 */}
      <div data-testid="si-head" style={{ marginBottom: 8 }}>
        <div style={{ display: "flex", alignItems: "center", height: 40 }}>
          <Typography.Title level={5} data-testid="si-head-title"
            style={{ margin: 0, fontSize: 18, fontWeight: 700, lineHeight: "20.7px" }}>
            服务集成
          </Typography.Title>
        </div>
        <div data-testid="si-head-toolbar" style={{ display: "flex", alignItems: "center",
          justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <Space wrap size={8}>
            {canCreate && (
              <Button size="small" icon={<PlusOutlined />} data-testid="si-new"
                onClick={() => setModal({ editing: null })}>新建集成</Button>
            )}
            <Tooltip title="刷新"><Button size="small" icon={<ReloadOutlined />} aria-label="刷新"
              onClick={() => void load()} /></Tooltip>
          </Space>
          {/* 搜索框 240：与 MS 插件管理的搜索宽度一致（实测 .el-input--small width:240px）。 */}
          <Input.Search allowClear placeholder="名称/base_url" style={{ width: 240 }} value={kw}
            onChange={(e) => setKw(e.target.value)} onSearch={() => void load()} />
        </div>
      </div>
      <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginBottom: 8 }}>
        只登记配置，不主动发起任何出站请求；点击行菜单「测试连接」才按保存的 base_url 发起一次
        有限探测（SSRF 防护、5 秒超时、不跟随重定向）。令牌加密存储，列表只回末 4 位。
      </Typography.Paragraph>
      {testResult && (
        <Alert
          data-testid="si-test-result"
          type={testResult.ok ? "success" : "error"} showIcon closable
          style={{ marginBottom: 8 }} onClose={() => setTestResult(null)}
          message={"连通性测试 · " + testResult.name + (testResult.http_status
            ? "（HTTP " + testResult.http_status + "）" : "")}
          description={testResult.message}
        />
      )}
      {err && <Alert type="error" showIcon message={err} style={{ marginBottom: 8 }} />}
      <Table rowKey="id" size="small" loading={loading} pagination={false} dataSource={items}
        locale={{ emptyText: "还没有服务集成" }}
        columns={[
          { title: "名称", dataIndex: "name" },
          ...(narrowCols ? [] : [{ title: "平台", dataIndex: "kind", width: 90,
            render: (v: string) => <Tag>{INTEGRATION_KIND_LABEL[v] ?? v}</Tag> }]),
          { title: "base_url", dataIndex: "base_url", ellipsis: true },
          ...(narrowCols ? [] : [{ title: "令牌", key: "token", width: 120, render: (_: unknown, r: Integration) => r.has_token
            ? <Typography.Text code>{r.token_hint}</Typography.Text>
            : <Typography.Text type="secondary">未设置</Typography.Text> }]),
          ...(narrowLayout ? [] : [{ title: "启用", dataIndex: "enabled", width: 80, render: (v: boolean, r: Integration) => (
            <Switch size="small" checked={v} disabled={!canUpdate} data-testid={"si-toggle-" + r.id}
              onChange={async (checked) => {
                try {
                  await platformOpsApi.setIntegrationStatus(projectId, r.id, checked);
                  setItems((prev) => prev.map((x) => x.id === r.id ? { ...x, enabled: checked } : x));
                } catch { /* 统一提示在列表上方 */ }
              }} />) }]),
          // 2026-12-03 §3：行内两枚钮收成「编辑 + ⋯」，删除进菜单置底（红字 + 上面一条分隔线）。
          // 整列仍由 (canUpdate || canDelete) 门禁：只读角色这里什么都不画，不会露一个按不动的 ⋯。
          { title: "", key: "ops", width: 96, fixed: "right", render: (_, r) => (canUpdate || canDelete) && (
            <RowActions testId="si-row-actions"
              primary={canUpdate ? {
                label: "编辑", testId: "si-edit", onClick: () => setModal({ editing: r }),
              } : undefined}
              items={[
                ...(canUpdate ? [{
                  key: "test", label: testingId === r.id ? "测试中…" : "测试连接",
                  testId: "si-test", disabled: testingId === r.id,
                  onClick: () => void runTest(r),
                }] : []),
                ...(canDelete ? [{
                  key: "del", label: "删除", testId: "si-del", danger: true, separatorBefore: true,
                  onClick: () => void remove(r),
                }] : []),
              ]} />) },
        ]} />
      <IntegrationModal open={modal !== null} projectId={projectId} editing={modal?.editing ?? null}
        onClose={() => setModal(null)} onSaved={() => void load()} />
    </section>
  );
}

// ══════════ 资源池 ══════════
function PoolModal({ open, projectId, editing, onClose, onSaved, system = false, idPrefix = "pool" }: {
  open: boolean; projectId?: string; editing: Pool | null;
  onClose: () => void; onSaved: () => void;
  /** 0138：系统级资源池走 /system/resource-pools*，payload 不带 project_id。 */
  system?: boolean;
  idPrefix?: string;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState("local");
  const [capacity, setCapacity] = useState(1);
  const [description, setDescription] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? ""); setKind(editing?.kind ?? "local");
    setCapacity(editing?.capacity ?? 1); setDescription(editing?.description ?? "");
    setEnabled(editing?.enabled ?? true); setErr(null);
  }, [open, editing]);

  async function submit(): Promise<void> {
    if (!name.trim()) { message.warning("名称必填"); return; }
    setBusy(true); setErr(null);
    try {
      if (system) {
        if (editing) {
          await platformOpsApi.updateSystemPool(editing.id, {
            name: name.trim(), kind, capacity, description, enabled,
          });
        } else {
          await platformOpsApi.createSystemPool({
            name: name.trim(), kind, capacity, description, enabled,
          });
        }
      } else if (editing) {
        await platformOpsApi.updatePool(projectId!, editing.id, {
          name: name.trim(), kind, capacity, description, enabled,
        });
      } else {
        await platformOpsApi.createPool({
          project_id: projectId!, name: name.trim(), kind, capacity, description, enabled,
        });
      }
      message.success(editing ? "已保存" : "资源池已创建");
      onSaved(); onClose();
    } catch (e) {
      if (e instanceof ApiErr) setErr(e.message);
    } finally { setBusy(false); }
  }

  return (
    <ModalShell open={open} onCancel={onClose} centered size="md"
      title={editing ? "编辑资源池" : "新建资源池"} okText="保存" cancelText="取消"
      okButtonProps={{ loading: busy, "data-testid": idPrefix + "-save" }} onOk={() => void submit()}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <div>
          <Typography.Text strong>名称</Typography.Text>
          <Input data-testid={idPrefix + "-name"} maxLength={200} value={name}
            onChange={(e) => setName(e.target.value)} />
        </div>
        <Space size={12} wrap>
          <div>
            <Typography.Text strong>类型</Typography.Text>
            <Select data-testid={idPrefix + "-kind"} value={kind} style={{ width: 140 }} onChange={setKind}
              options={Object.entries(POOL_KIND_LABEL).map(([value, label]) => ({ value, label }))} />
          </div>
          <div>
            <Typography.Text strong>容量</Typography.Text>
            <InputNumber data-testid={idPrefix + "-capacity"} min={1} max={1000} value={capacity}
              onChange={(v) => setCapacity(v ?? 1)} />
          </div>
          <div>
            <Typography.Text strong>启用</Typography.Text>
            <Switch checked={enabled} onChange={setEnabled} />
          </div>
        </Space>
        <div>
          <Typography.Text strong>说明</Typography.Text>
          <Input.TextArea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        {err && <Alert type="error" showIcon message={err} />}
      </Space>
    </ModalShell>
  );
}

export function PoolsSection({ projectId, perms }: { projectId: string; perms: string[] }) {
  const [items, setItems] = useState<Pool[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [kw, setKw] = useState("");
  const [modal, setModal] = useState<{ editing: Pool | null } | null>(null);
  // D1610：≤1439 收「容量」列——1024 展开态实测名称/说明各只剩 63px（见 web/.tmp/r9wp-measure2.log）。
  // 容量是登记值、不参与调度，收掉后名称/说明各回 ~103px。jsdom 里 matchMedia 恒 false，列集不变。
  const narrowCols = useNarrowColumns();
  const canCreate = can(perms, "resource:pool:create");
  const canUpdate = can(perms, "resource:pool:update");
  const canDelete = can(perms, "resource:pool:delete");

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      setItems((await platformOpsApi.pools(projectId, kw || undefined)).items);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "资源池加载失败");
    } finally { setLoading(false); }
  }, [projectId, kw]);
  useEffect(() => { void load(); }, [load]);

  // 同服务集成：登记面不加二次确认，迁移只挪位置。
  async function remove(r: Pool): Promise<void> {
    await platformOpsApi.deletePool(projectId, r.id);
    message.success("已删除");
    await load();
  }

  return (
    <section data-testid="platform-pools">
      {/* D1271：对齐 MS 设置页表头（#/setting/testresourcepool 实测标题 18px/700、独占 40px 行；
          工具条另起一行：左动作组、右搜索 240）。与 D1114 服务集成 / D1190 插件登记同一形状；
          此前标题还是 antd h5 的 16px，且标题与按钮、搜索挤在同一条 Space 里。 */}
      <div data-testid="pool-head" style={{ marginBottom: 8 }}>
        <div style={{ display: "flex", alignItems: "center", height: 40 }}>
          <Typography.Title level={5} data-testid="pool-head-title"
            style={{ margin: 0, fontSize: 18, fontWeight: 700, lineHeight: "20.7px" }}>
            资源池
          </Typography.Title>
        </div>
        <div data-testid="pool-head-toolbar" style={{ display: "flex", alignItems: "center",
          justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <Space wrap size={8}>
            {canCreate && (
              <Button size="small" icon={<PlusOutlined />} data-testid="pool-new"
                onClick={() => setModal({ editing: null })}>新建资源池</Button>
            )}
            <Tooltip title="刷新"><Button size="small" icon={<ReloadOutlined />} aria-label="刷新"
              onClick={() => void load()} /></Tooltip>
          </Space>
          {/* 搜索框 240：与 MS 设置页的搜索同宽（D1114/D1190 同一依据：实测 .el-input--small width:240px）。 */}
          <Input.Search allowClear placeholder="资源池名称" style={{ width: 240 }} value={kw}
            onChange={(e) => setKw(e.target.value)} onSearch={() => void load()} />
        </div>
      </div>
      <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginBottom: 8 }}>
        容量是登记值：执行仍由单个后台 worker 消费，登记了资源池不等于接上了调度器。
      </Typography.Paragraph>
      {err && <Alert type="error" showIcon message={err} style={{ marginBottom: 8 }} />}
      <Table rowKey="id" size="small" loading={loading} pagination={false} dataSource={items}
        locale={{ emptyText: "还没有资源池" }}
        columns={[
          { title: "名称", dataIndex: "name" },
          { title: "类型", dataIndex: "kind", width: 90,
            render: (v: string) => <Tag>{POOL_KIND_LABEL[v] ?? v}</Tag> },
          ...(narrowCols ? [] : [{ title: "容量", dataIndex: "capacity", width: 80 }]),
          { title: "说明", dataIndex: "description", ellipsis: true },
          { title: "启用", dataIndex: "enabled", width: 80, render: (v: boolean) => v
            ? <Tag color="green">启用</Tag> : <Tag>停用</Tag> },
          // 2026-12-03 §3：同上——「编辑 + ⋯」，删除收进菜单；无写位整列不渲染。
          { title: "", key: "ops", width: 96, fixed: "right", render: (_, r) => (canUpdate || canDelete) && (
            <RowActions testId="pool-row-actions"
              primary={canUpdate ? {
                label: "编辑", testId: "pool-edit", onClick: () => setModal({ editing: r }),
              } : undefined}
              items={canDelete ? [{
                key: "del", label: "删除", testId: "pool-del", danger: true, separatorBefore: true,
                onClick: () => void remove(r),
              }] : []} />) },
        ]} />
      <PoolModal open={modal !== null} projectId={projectId} editing={modal?.editing ?? null}
        onClose={() => setModal(null)} onSaved={() => void load()} />
    </section>
  );
}

/** 0138：系统级资源池（project_id 为空的平台层登记项；仅系统管理员可见/可写）。 */
export function SystemPoolsSection({ perms }: { perms: string[] }) {
  const [items, setItems] = useState<Pool[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [kw, setKw] = useState("");
  const [modal, setModal] = useState<{ editing: Pool | null } | null>(null);
  // D1610：与项目级同一条窄屏口径（≤1439 收「容量」）。
  const narrowCols = useNarrowColumns();
  const canCreate = can(perms, "system:resource_pool:create");
  const canUpdate = can(perms, "system:resource_pool:update");
  const canDelete = can(perms, "system:resource_pool:delete");

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      setItems((await platformOpsApi.systemPools(kw || undefined)).items);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "系统级资源池加载失败");
    } finally { setLoading(false); }
  }, [kw]);
  useEffect(() => { void load(); }, [load]);

  async function remove(r: Pool): Promise<void> {
    await platformOpsApi.deleteSystemPool(r.id);
    message.success("已删除");
    await load();
  }

  return (
    <section data-testid="system-platform-pools">
      {/* D1271：系统级资源池与项目级同用 MS 表头形状（标题独占 40px 行、18px/700，工具条另起一行）。 */}
      <div data-testid="sys-pool-head" style={{ marginBottom: 8 }}>
        <div style={{ display: "flex", alignItems: "center", height: 40 }}>
          <Typography.Title level={5} data-testid="sys-pool-head-title"
            style={{ margin: 0, fontSize: 18, fontWeight: 700, lineHeight: "20.7px" }}>
            系统级资源池
          </Typography.Title>
        </div>
        <div data-testid="sys-pool-head-toolbar" style={{ display: "flex", alignItems: "center",
          justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <Space wrap size={8}>
            {canCreate && (
              <Button size="small" icon={<PlusOutlined />} data-testid="sys-pool-new"
                onClick={() => setModal({ editing: null })}>新建系统资源池</Button>
            )}
            <Tooltip title="刷新"><Button size="small" icon={<ReloadOutlined />} aria-label="刷新"
              onClick={() => void load()} /></Tooltip>
          </Space>
          <Input.Search allowClear placeholder="资源池名称" style={{ width: 240 }} value={kw}
            onChange={(e) => setKw(e.target.value)} onSearch={() => void load()} />
        </div>
      </div>
      <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginBottom: 8 }}>
        系统级资源池是平台层登记项（不属于任何项目）；容量仍是登记值，当前版本执行调度尚未读取系统池。
      </Typography.Paragraph>
      {err && <Alert type="error" showIcon message={err} style={{ marginBottom: 8 }} />}
      <Table rowKey="id" size="small" loading={loading} pagination={false} dataSource={items}
        locale={{ emptyText: "还没有系统级资源池" }}
        columns={[
          { title: "名称", dataIndex: "name" },
          { title: "类型", dataIndex: "kind", width: 90,
            render: (v: string) => <Tag>{POOL_KIND_LABEL[v] ?? v}</Tag> },
          ...(narrowCols ? [] : [{ title: "容量", dataIndex: "capacity", width: 80 }]),
          { title: "说明", dataIndex: "description", ellipsis: true },
          { title: "启用", dataIndex: "enabled", width: 80, render: (v: boolean, r) => (
            <Switch size="small" checked={v} disabled={!canUpdate}
              data-testid={"sys-pool-toggle-" + r.id}
              onChange={async (checked) => {
                try {
                  await platformOpsApi.setSystemPoolStatus(r.id, checked);
                  setItems((prev) => prev.map((x) => x.id === r.id ? { ...x, enabled: checked } : x));
                } catch (e) {
                  setErr(e instanceof ApiErr ? e.message : "启停失败");
                }
              }} />) },
          { title: "", key: "ops", width: 96, fixed: "right", render: (_, r) => (canUpdate || canDelete) && (
            <RowActions testId="sys-pool-row-actions"
              primary={canUpdate ? {
                label: "编辑", testId: "sys-pool-edit", onClick: () => setModal({ editing: r }),
              } : undefined}
              items={canDelete ? [{
                key: "del", label: "删除", testId: "sys-pool-del", danger: true, separatorBefore: true,
                onClick: () => void remove(r),
              }] : []} />) },
        ]} />
      <PoolModal open={modal !== null} editing={modal?.editing ?? null} system idPrefix="sys-pool"
        onClose={() => setModal(null)} onSaved={() => void load()} />
    </section>
  );
}

// ══════════ 插件登记 ══════════
function PluginModal({ open, projectId, editing, onClose, onSaved, system = false, idPrefix = "plugin" }: {
  open: boolean; projectId?: string; editing: Plugin | null;
  onClose: () => void; onSaved: () => void;
  /** 0138：系统级插件走 /system/plugins*，payload 不带 project_id。 */
  system?: boolean;
  idPrefix?: string;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState("protocol");
  const [version, setVersion] = useState("1.0.0");
  const [config, setConfig] = useState("{}");
  const [description, setDescription] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? ""); setKind(editing?.kind ?? "protocol");
    setVersion(editing?.version ?? "1.0.0"); setConfig(editing?.config ?? "{}");
    setDescription(editing?.description ?? ""); setEnabled(editing?.enabled ?? true);
    setErr(null);
  }, [open, editing]);

  async function submit(): Promise<void> {
    if (!name.trim()) { message.warning("名称必填"); return; }
    try { JSON.parse(config); } catch { setErr("配置必须是合法 JSON"); return; }
    setBusy(true); setErr(null);
    try {
      if (system) {
        if (editing) {
          await platformOpsApi.updateSystemPlugin(editing.id, {
            name: name.trim(), kind, version: version.trim() || "1.0.0",
            config, description, enabled,
          });
        } else {
          await platformOpsApi.createSystemPlugin({
            name: name.trim(), kind, version: version.trim() || "1.0.0",
            config, description, enabled,
          });
        }
      } else if (editing) {
        await platformOpsApi.updatePlugin(projectId!, editing.id, {
          name: name.trim(), kind, version: version.trim() || "1.0.0",
          config, description, enabled,
        });
      } else {
        await platformOpsApi.createPlugin({
          project_id: projectId!, name: name.trim(), kind, version: version.trim() || "1.0.0",
          config, description, enabled,
        });
      }
      message.success(editing ? "已保存" : "插件已登记");
      onSaved(); onClose();
    } catch (e) {
      if (e instanceof ApiErr) setErr(e.message);
    } finally { setBusy(false); }
  }

  return (
    <ModalShell open={open} onCancel={onClose} centered size="md"
      title={editing ? "编辑插件登记" : "登记插件"} okText="保存" cancelText="取消"
      okButtonProps={{ loading: busy, "data-testid": idPrefix + "-save" }} onOk={() => void submit()}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <Space size={12} wrap>
          <div>
            <Typography.Text strong>名称</Typography.Text>
            <Input data-testid={idPrefix + "-name"} maxLength={200} value={name}
              onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <Typography.Text strong>类型</Typography.Text>
            <Select data-testid={idPrefix + "-kind"} value={kind} style={{ width: 120 }} onChange={setKind}
              options={Object.entries(PLUGIN_KIND_LABEL).map(([value, label]) => ({ value, label }))} />
          </div>
          <div>
            <Typography.Text strong>版本</Typography.Text>
            <Input data-testid={idPrefix + "-version"} style={{ width: 110 }} maxLength={32} value={version}
              onChange={(e) => setVersion(e.target.value)} />
          </div>
          <div>
            <Typography.Text strong>启用</Typography.Text>
            <Switch checked={enabled} onChange={setEnabled} />
          </div>
        </Space>
        <div>
          <Typography.Text strong>配置（JSON）</Typography.Text>
          <Input.TextArea data-testid={idPrefix + "-config"} rows={5} value={config}
            onChange={(e) => setConfig(e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>说明</Typography.Text>
          <Input.TextArea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        {err && <Alert type="error" showIcon message={err} />}
      </Space>
    </ModalShell>
  );
}

export function PluginsSection({ projectId, perms }: { projectId: string; perms: string[] }) {
  const [items, setItems] = useState<Plugin[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [kw, setKw] = useState("");
  const [modal, setModal] = useState<{ editing: Plugin | null } | null>(null);
  const canCreate = can(perms, "plugin:plugin:create");
  const canUpdate = can(perms, "plugin:plugin:update");
  const canDelete = can(perms, "plugin:plugin:delete");

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const [list, meta] = await Promise.all([
        platformOpsApi.plugins(projectId, kw || undefined), platformOpsApi.pluginMeta(projectId),
      ]);
      setItems(list.items); setNote(meta.note);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "插件加载失败");
    } finally { setLoading(false); }
  }, [projectId, kw]);
  useEffect(() => { void load(); }, [load]);

  // 同服务集成：登记面不加二次确认，迁移只挪位置。
  async function remove(r: Plugin): Promise<void> {
    await platformOpsApi.deletePlugin(projectId, r.id);
    message.success("已删除");
    await load();
  }

  const noteText = useMemo(() => note || "插件只做登记：当前版本没有动态装载点。", [note]);

  return (
    <section data-testid="platform-plugins">
      {/* D1190：对齐 MS 设置页表头（#/setting/plugin 实测 .table-title 高 40、18px/700、行高 20.7px；
          动作钮在左、搜索框宽 240 靠右另起一行）——与本轮 D1114 服务集成页同一形状；
          此前标题还是 antd h5 的 16px，且标题/按钮/搜索挤在同一条 Space 里，比同站设置页小一号。 */}
      <div data-testid="plugin-head" style={{ marginBottom: 8 }}>
        <div style={{ display: "flex", alignItems: "center", height: 40 }}>
          <Typography.Title level={5} data-testid="plugin-head-title"
            style={{ margin: 0, fontSize: 18, fontWeight: 700, lineHeight: "20.7px" }}>
            插件登记
          </Typography.Title>
        </div>
        <div data-testid="plugin-head-toolbar" style={{ display: "flex", alignItems: "center",
          justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <Space wrap size={8}>
            {canCreate && (
              <Button size="small" icon={<PlusOutlined />} data-testid="plugin-new"
                onClick={() => setModal({ editing: null })}>登记插件</Button>
            )}
            <Tooltip title="刷新"><Button size="small" icon={<ReloadOutlined />} aria-label="刷新"
              onClick={() => void load()} /></Tooltip>
          </Space>
          {/* 搜索框 240：与 MS 插件管理页的搜索同宽（实测 240×32）。 */}
          <Input.Search allowClear placeholder="插件名称" style={{ width: 240 }} value={kw}
            onChange={(e) => setKw(e.target.value)} onSearch={() => void load()} />
        </div>
      </div>
      <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginBottom: 8 }}>
        {noteText}
      </Typography.Paragraph>
      {err && <Alert type="error" showIcon message={err} style={{ marginBottom: 8 }} />}
      <Table rowKey="id" size="small" loading={loading} pagination={false} dataSource={items}
        locale={{ emptyText: "还没有插件" }}
        columns={[
          { title: "名称", dataIndex: "name" },
          { title: "类型", dataIndex: "kind", width: 90,
            render: (v: string) => <Tag>{PLUGIN_KIND_LABEL[v] ?? v}</Tag> },
          { title: "版本", dataIndex: "version", width: 90 },
          { title: "配置", dataIndex: "config", ellipsis: true,
            render: (v: string) => <Typography.Text code>{v}</Typography.Text> },
          { title: "启用", dataIndex: "enabled", width: 80, render: (v: boolean, r) => (
            <Switch size="small" checked={v} disabled={!canUpdate} data-testid={"plugin-toggle-" + r.id}
              onChange={async (checked) => {
                try {
                  await platformOpsApi.setPluginStatus(projectId, r.id, checked);
                  setItems((prev) => prev.map((x) => x.id === r.id ? { ...x, enabled: checked } : x));
                } catch { /* 统一提示在列表上方 */ }
              }} />) },
          // 「已启用」≠「已装载」：这一列恒为未装载，开关不冒充能力。
          { title: "装载", dataIndex: "loadable", width: 90, render: (v: boolean) => v
            ? <Tag color="green">已装载</Tag> : <Tag data-testid="plugin-unloaded">未装载</Tag> },
          // 2026-12-03 §3：同上——「编辑 + ⋯」，删除收进菜单；无写位整列不渲染。
          { title: "", key: "ops", width: 96, fixed: "right", render: (_, r) => (canUpdate || canDelete) && (
            <RowActions testId="plugin-row-actions"
              primary={canUpdate ? {
                label: "编辑", testId: "plugin-edit", onClick: () => setModal({ editing: r }),
              } : undefined}
              items={canDelete ? [{
                key: "del", label: "删除", testId: "plugin-del", danger: true, separatorBefore: true,
                onClick: () => void remove(r),
              }] : []} />) },
        ]} />
      <PluginModal open={modal !== null} projectId={projectId} editing={modal?.editing ?? null}
        onClose={() => setModal(null)} onSaved={() => void load()} />
    </section>
  );
}

/** 0138：系统级插件登记（project_id 为空的平台层登记项；仅系统管理员可见/可写）。 */
export function SystemPluginsSection({ perms }: { perms: string[] }) {
  const [items, setItems] = useState<Plugin[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [kw, setKw] = useState("");
  const [modal, setModal] = useState<{ editing: Plugin | null } | null>(null);
  const canCreate = can(perms, "system:plugin:create");
  const canUpdate = can(perms, "system:plugin:update");
  const canDelete = can(perms, "system:plugin:delete");

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const [list, meta] = await Promise.all([
        platformOpsApi.systemPlugins(kw || undefined), platformOpsApi.systemPluginMeta(),
      ]);
      setItems(list.items); setNote(meta.note);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "系统级插件加载失败");
    } finally { setLoading(false); }
  }, [kw]);
  useEffect(() => { void load(); }, [load]);

  async function remove(r: Plugin): Promise<void> {
    await platformOpsApi.deleteSystemPlugin(r.id);
    message.success("已删除");
    await load();
  }

  const noteText = useMemo(() => note || "插件只做登记：当前版本没有动态装载点。", [note]);

  return (
    <section data-testid="system-platform-plugins">
      {/* D1190：系统级插件与项目级同用 MS 表头形状（标题独占 40px 行、18px/700，工具条另起一行）。 */}
      <div data-testid="sys-plugin-head" style={{ marginBottom: 8 }}>
        <div style={{ display: "flex", alignItems: "center", height: 40 }}>
          <Typography.Title level={5} data-testid="sys-plugin-head-title"
            style={{ margin: 0, fontSize: 18, fontWeight: 700, lineHeight: "20.7px" }}>
            系统级插件登记
          </Typography.Title>
        </div>
        <div data-testid="sys-plugin-head-toolbar" style={{ display: "flex", alignItems: "center",
          justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <Space wrap size={8}>
            {canCreate && (
              <Button size="small" icon={<PlusOutlined />} data-testid="sys-plugin-new"
                onClick={() => setModal({ editing: null })}>登记系统插件</Button>
            )}
            <Tooltip title="刷新"><Button size="small" icon={<ReloadOutlined />} aria-label="刷新"
              onClick={() => void load()} /></Tooltip>
          </Space>
          <Input.Search allowClear placeholder="插件名称" style={{ width: 240 }} value={kw}
            onChange={(e) => setKw(e.target.value)} onSearch={() => void load()} />
        </div>
      </div>
      <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginBottom: 8 }}>
        {noteText}
      </Typography.Paragraph>
      {err && <Alert type="error" showIcon message={err} style={{ marginBottom: 8 }} />}
      <Table rowKey="id" size="small" loading={loading} pagination={false} dataSource={items}
        locale={{ emptyText: "还没有系统级插件" }}
        columns={[
          { title: "名称", dataIndex: "name" },
          { title: "类型", dataIndex: "kind", width: 90,
            render: (v: string) => <Tag>{PLUGIN_KIND_LABEL[v] ?? v}</Tag> },
          { title: "版本", dataIndex: "version", width: 90 },
          { title: "配置", dataIndex: "config", ellipsis: true,
            render: (v: string) => <Typography.Text code>{v}</Typography.Text> },
          { title: "启用", dataIndex: "enabled", width: 80, render: (v: boolean, r) => (
            <Switch size="small" checked={v} disabled={!canUpdate}
              data-testid={"sys-plugin-toggle-" + r.id}
              onChange={async (checked) => {
                try {
                  await platformOpsApi.setSystemPluginStatus(r.id, checked);
                  setItems((prev) => prev.map((x) => x.id === r.id ? { ...x, enabled: checked } : x));
                } catch (e) {
                  setErr(e instanceof ApiErr ? e.message : "启停失败");
                }
              }} />) },
          { title: "装载", dataIndex: "loadable", width: 90, render: (v: boolean) => v
            ? <Tag color="green">已装载</Tag> : <Tag data-testid="sys-plugin-unloaded">未装载</Tag> },
          { title: "", key: "ops", width: 96, fixed: "right", render: (_, r) => (canUpdate || canDelete) && (
            <RowActions testId="sys-plugin-row-actions"
              primary={canUpdate ? {
                label: "编辑", testId: "sys-plugin-edit", onClick: () => setModal({ editing: r }),
              } : undefined}
              items={canDelete ? [{
                key: "del", label: "删除", testId: "sys-plugin-del", danger: true, separatorBefore: true,
                onClick: () => void remove(r),
              }] : []} />) },
        ]} />
      <PluginModal open={modal !== null} editing={modal?.editing ?? null} system idPrefix="sys-plugin"
        onClose={() => setModal(null)} onSaved={() => void load()} />
    </section>
  );
}

// 三块登记面各自独立成页（/integrations、/resource-pools、/plugins）：MeterSphere 里它们
// 也各是独立菜单项。2026-12-02 从「集成与资源」单页 Tab 拆出，一个功能只留一个入口。
