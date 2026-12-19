// 项目设置 · 应用开关 / 应用级配置 / 误报库（D199 + 0132 对齐 MS）。
import { useCallback, useEffect, useState } from "react";
import {
  Alert, Button, Input, InputNumber, Modal, Select, Space, Switch, Table, Tag, Tooltip, Typography, message,
} from "antd";
import { PlusOutlined, ReloadOutlined } from "../ui/icons";
import {
  projectSettingsApi, type AppConfigItem, type ApplicationItem, type FakeErrorRule,
} from "../api/projectSettings";
import { ApiErr } from "../api/client";
// D325：误报规则的两轴词表与后端 pattern 同源（fakeErrorVocab.test.ts 从源码对表），
// 这里只查表渲染，不再手写第三份 `{{ contains: "包含" }[r.match_type]}`。
import {
  FAKE_ERROR_MATCH_TYPES, FAKE_ERROR_SUBJECTS, fakeErrorLabel,
  type FakeErrorMatchTypeKey, type FakeErrorSubjectKey,
} from "../shared/fakeErrorVocab";
// D318：开关是有消费方的（侧栏/分享/脑图），保存后必须把新值写回那份共享 store，
// 否则管理员切完开关要刷新页面才看见菜单变——那会让人以为开关没生效。
import { primeProjectApp, type AppFlagKey } from "../shared/projectApps";
import { can } from "../auth/perms";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import { useRowSelect } from "../ui/useRowSelect";
import { BatchMenuProvider, rowSelBatch } from "../ui/batchMenu";
import EnvGroupsPanel from "./EnvGroupsPanel";
import ScriptsPanel from "./ScriptsPanel";
import RowActions from "../ui/RowActions";
import ModalShell from "../ui/ModalShell";

function FakeErrorModal({ open, projectId, editing, onClose, onSaved }: {
  open: boolean;
  projectId: string;
  editing: FakeErrorRule | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [pattern, setPattern] = useState("");
  const [errorCode, setErrorCode] = useState("");
  const [subject, setSubject] = useState<FakeErrorSubjectKey>("any");
  const [matchType, setMatchType] = useState<FakeErrorMatchTypeKey>("contains");
  const [description, setDescription] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? ""); setPattern(editing?.pattern ?? "");
    setErrorCode(editing?.error_code ?? "");
    // 库里存着词表外的值时（后端加了值但本页还没跟上）回落默认值提交，
    // 但表格那侧仍渲染原文——表单这里必须有合法值才谈得上保存。
    setSubject(editing && editing.subject in FAKE_ERROR_SUBJECTS
      ? editing.subject as FakeErrorSubjectKey : "any");
    setMatchType(editing && editing.match_type in FAKE_ERROR_MATCH_TYPES
      ? editing.match_type as FakeErrorMatchTypeKey : "contains");
    setDescription(editing?.description ?? ""); setEnabled(editing?.enabled ?? true);
    setErr(null);
  }, [open, editing]);

  async function submit(): Promise<void> {
    if (!name.trim() || !pattern.trim()) { message.warning("名称与匹配串必填"); return; }
    setBusy(true); setErr(null);
    try {
      const code = errorCode.trim() || null;
      if (editing) {
        await projectSettingsApi.updateFakeError(projectId, editing.id, {
          name: name.trim(), pattern: pattern.trim(), error_code: code,
          subject, match_type: matchType, description, enabled,
        });
      } else {
        await projectSettingsApi.createFakeError({
          project_id: projectId, name: name.trim(), pattern: pattern.trim(),
          error_code: code, subject, match_type: matchType, description, enabled,
        });
      }
      message.success(editing ? "已保存" : "规则已创建");
      onSaved(); onClose();
    } catch (e) {
      if (e instanceof ApiErr) setErr(e.message);
    } finally { setBusy(false); }
  }

  return (
    <ModalShell open={open} onCancel={onClose} centered size="md"
      title={editing ? "编辑误报规则" : "新建误报规则"} okText="保存" cancelText="取消"
      okButtonProps={{ loading: busy, "data-testid": "fe-save" }} onOk={() => void submit()}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <div>
          <Typography.Text strong>名称</Typography.Text>
          <Input data-testid="fe-name" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>错误码（errorCode，可空）</Typography.Text>
          <Input data-testid="fe-error-code" maxLength={64} value={errorCode}
            placeholder="如 API_UNREACHABLE" onChange={(e) => setErrorCode(e.target.value)} />
        </div>
        <Space size={12} wrap>
          <div>
            <Typography.Text strong>匹配主体</Typography.Text>
            <Select data-testid="fe-subject" value={subject} style={{ width: 140 }}
              onChange={(v) => setSubject(v as FakeErrorSubjectKey)}
              options={Object.entries(FAKE_ERROR_SUBJECTS).map(([value, label]) => ({ value, label }))} />
          </div>
          <div>
            <Typography.Text strong>匹配方式</Typography.Text>
            <Select data-testid="fe-match-type" value={matchType} style={{ width: 140 }}
              onChange={(v) => setMatchType(v as FakeErrorMatchTypeKey)}
              options={Object.entries(FAKE_ERROR_MATCH_TYPES).map(([value, label]) => ({ value, label }))} />
          </div>
          <div>
            <Typography.Text strong>启用</Typography.Text>
            <Switch checked={enabled} onChange={setEnabled} />
          </div>
        </Space>
        <Typography.Text type="secondary" className="tp-text-sm">
          匹配主体决定拿响应的哪一段去比对（「任意」＝响应码 + 响应头 + 响应体拼起来）；
          本次响应拿不到那一段（比如请求没发出去）时一律算不命中，「不包含」也不例外。
          命中之外还要环境的「误报判定」开关允许，这次结果才会记成误报。
        </Typography.Text>
        <div>
          <Typography.Text strong>匹配串</Typography.Text>
          <Input.TextArea data-testid="fe-pattern" rows={2} value={pattern}
            onChange={(e) => setPattern(e.target.value)} />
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

const CONFIG_GROUP_ORDER = ["测试跟踪", "接口测试", "UI 测试", "性能测试", "我的工作台"];

function AppConfigSection({ projectId, canUpdate, items, error, onChanged }: {
  projectId: string;
  canUpdate: boolean;
  items: AppConfigItem[];
  error: string | null;
  onChanged: (key: string, value: AppConfigItem) => void;
}) {
  if (error) {
    return (
      <Alert type="error" showIcon data-testid="appcfg-error" style={{ marginBottom: 16 }}
        message="项目应用配置没取到" description={error} />
    );
  }
  if (items.length === 0) return null;
  const groups = Array.from(new Set(items.map((x) => x.group))).sort(
    (a, b) => (CONFIG_GROUP_ORDER.indexOf(a) + 1 || 99) - (CONFIG_GROUP_ORDER.indexOf(b) + 1 || 99));

  async function save(item: AppConfigItem, value: unknown): Promise<void> {
    try {
      const out = await projectSettingsApi.updateAppConfig(projectId, item.key, value);
      onChanged(item.key, out);
      message.success("已更新");
    } catch { /* toast 由 client 弹 */ }
  }

  return (
    <div data-testid="appcfg-section" style={{ marginBottom: 16 }}>
      <Space style={{ marginBottom: 8 }}>
        <Typography.Title level={5} style={{ margin: 0 }}>应用配置</Typography.Title>
        <Typography.Text type="secondary" className="tp-text-sm">
          清理表达式 / 分享有效期 / 评审人 / 快捷菜单 / TCP Mock 端口 / 资源池 / 工作台规则
        </Typography.Text>
      </Space>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        {groups.map((g) => (
          <div key={g} className="tp-card" style={{ padding: 12 }}>
            <Typography.Text strong>{g}</Typography.Text>
            <Space direction="vertical" size={8} style={{ width: "100%", marginTop: 8 }}>
              {items.filter((x) => x.group === g).map((item) => (
                <Space key={item.key} size={10} wrap data-testid={"appcfg-row-" + item.key}>
                  <Typography.Text style={{ minWidth: 160 }}>{item.label}</Typography.Text>
                  {item.kind === "bool" && (
                    <Switch data-testid={"appcfg-" + item.key} checked={Boolean(item.value)}
                      disabled={!canUpdate}
                      onChange={(v) => void save(item, v)} />
                  )}
                  {item.kind === "int" && (
                    <InputNumber data-testid={"appcfg-" + item.key}
                      min={item.min ?? undefined} max={item.max ?? undefined}
                      disabled={!canUpdate} value={typeof item.value === "number" ? item.value : 0}
                      onChange={(v) => { if (typeof v === "number") void save(item, v); }} />
                  )}
                  {item.kind === "text" && (
                    <Input data-testid={"appcfg-" + item.key} style={{ width: 260 }}
                      disabled={!canUpdate} defaultValue={String(item.value ?? "")}
                      key={item.key + ":" + String(item.value ?? "")}
                      onBlur={(e) => {
                        const v = e.target.value;
                        if (v !== (item.value ?? "")) void save(item, v);
                      }} />
                  )}
                  {item.kind === "enum" && (
                    <Select data-testid={"appcfg-" + item.key} style={{ width: 160 }}
                      disabled={!canUpdate} value={String(item.value ?? "")}
                      onChange={(v) => void save(item, v)} options={item.options} />
                  )}
                  {item.kind === "members" && (
                    <Select mode="tags" data-testid={"appcfg-" + item.key} style={{ minWidth: 260 }}
                      disabled={!canUpdate}
                      value={Array.isArray(item.value) ? (item.value as string[]) : []}
                      onChange={(v) => void save(item, v)}
                      placeholder="项目成员 user id（回车添加）" open={false} suffixIcon={null} />
                  )}
                  {item.value !== item.default && <Tag color="blue">已覆盖</Tag>}
                  <Typography.Text type="secondary" className="tp-text-sm">{item.description}</Typography.Text>
                </Space>
              ))}
            </Space>
          </div>
        ))}
      </Space>
    </div>
  );
}

export default function ProjectSettingsTab({ projectId, perms, canSaveView, canDeleteView }: {
  projectId: string;
  /**
   * 本项目的权限**模式表**（`patternsForProject` 的产物），由页面层传一次。
   *
   * 为什么传模式而不是传一串 can* 布尔：这一页有四组各自独立的写位
   * （application / fake_error / env_group / script），合成布尔传下来的历史结果是
   * 它们全被同一枚 `canUpdate` 罩住 —— 而内置 MEMBER 是 `["*", "-*:delete", …]`，
   * 于是「删除」钮照画、点了必 403（假门），反过来「只给某资产 update 位」的自定义角色
   * 又看不见编辑钮（假闭）。传模式 = 位只在这一处按后端的真实位逐枚判，
   * 新增一组资产时不会再犯第二次。手法与 api/CaseList.tsx 收 perms 一致。
   * 真正的门禁永远在后端，这里只决定按钮画不画（见 auth/perms.ts 表头）。
   */
  perms: string[];
  /** D249：列表视图的写入位（search:view:create/delete）。 */
  canSaveView: boolean;
  canDeleteView: boolean;
}) {
  // ── 位与按钮一一对应，逐个对齐后端 @service 上写的 perm，不许借别组的位凑 ──
  // 应用开关：只有 project_application_update 一位（project_settings/services.py 的
  // project_application_update）。以前它和误报库的 create 位 && 在一起，
  // 结果是「有 application:update、没有 fake_error:create」的角色连开关都拨不动（假闭）。
  const canUpdateApps = can(perms, "project:application:update");
  // 误报库：create / update / delete 三位各自守自己的按钮（fake_error_create/update/delete）。
  const canCreateFakeErrors = can(perms, "project:fake_error:create");
  const canUpdateFakeErrors = can(perms, "project:fake_error:update");
  const canDeleteFakeErrors = can(perms, "project:fake_error:delete");
  // 环境组与公共脚本：两组互不相干的资产，位也各是各的（env:group:* / project:script:*）。
  const canCreateGroups = can(perms, "env:group:create");
  const canUpdateGroups = can(perms, "env:group:update");
  const canDeleteGroups = can(perms, "env:group:delete");
  const canCreateScripts = can(perms, "project:script:create");
  const canUpdateScripts = can(perms, "project:script:update");
  const canDeleteScripts = can(perms, "project:script:delete");
  const [apps, setApps] = useState<ApplicationItem[]>([]);
  const [configs, setConfigs] = useState<AppConfigItem[]>([]);
  const [configError, setConfigError] = useState<string | null>(null);
  const [rules, setRules] = useState<FakeErrorRule[]>([]);
  const [rulesTotal, setRulesTotal] = useState<number | null>(null);
  const [rulePage, setRulePage] = useState({ current: 1, size: 10 });
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [kw, setKw] = useState("");
  const [modal, setModal] = useState<{ editing: FakeErrorRule | null } | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const [a, r] = await Promise.all([
        projectSettingsApi.applications(projectId),
        projectSettingsApi.fakeErrors(projectId, kw || undefined, false, rulePage),
      ]);
      setApps(a.items); setRules(r.items);
      setRulesTotal(typeof r.total === "number" ? r.total : null);
      // 本页读到的就是最新的一份，顺手刷进壳的缓存：侧栏不必再拉一次，
      // 也不会出现「设置页刚拉到 false、壳还拿着上一轮的 true」。
      for (const item of a.items) primeProjectApp(item.key as AppFlagKey, item.enabled);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "项目设置加载失败");
    } finally { setLoading(false); }
  }, [projectId, kw, rulePage]);
  useEffect(() => { void load(); }, [load]);

  // 应用配置是独立一路：读不到只把这一块打成如实的错误提示，不拖垮开关与误报库。
  const loadConfigs = useCallback(async () => {
    setConfigError(null);
    try {
      setConfigs((await projectSettingsApi.appConfigs(projectId)).items);
    } catch (e) {
      setConfigs([]);
      setConfigError(e instanceof ApiErr ? e.message : "项目应用配置加载失败");
    }
  }, [projectId]);
  useEffect(() => { void loadConfigs(); }, [loadConfigs]);

  // 删除没有二次确认——误报库原有口径（规则是可回填的配置行），本次只把它从行内挪进 ⋯。
  async function remove(r: FakeErrorRule): Promise<void> {
    await projectSettingsApi.deleteFakeError(projectId, r.id);
    message.success("已删除");
    await load();
  }

  async function toggleRule(r: FakeErrorRule, enabled: boolean): Promise<void> {
    try {
      const out = await projectSettingsApi.updateFakeError(projectId, r.id, { enabled });
      setRules((prev) => prev.map((x) => (x.id === r.id ? out : x)));
    } catch { /* toast */ }
  }

  const groups = Array.from(new Set(apps.map((a) => a.group)));

  const sel = useRowSelect<FakeErrorRule>({
    rows: rules, getId: (r) => r.id, total: rulesTotal, testIdPrefix: "fe",
    resetKey: projectId + "|" + kw + "|" + rulePage.current + "|" + rulePage.size,
  });
  const [batchBusy, setBatchBusy] = useState(false);

  function batchRemove(): void {
    const targets = rules.filter((r) => sel.selected.includes(r.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: "删除选中的 " + targets.length + " 条误报规则？",
      content: "平台下发（SENDED）的规则会被后端拒绝，整批不会部分生效。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const out = await projectSettingsApi.batchDeleteFakeErrors(
            projectId, targets.map((r) => r.id));
          message.success("已删除 " + out.affected + " 条");
          sel.clear();
          await load();
        } catch { /* toast */ } finally { setBatchBusy(false); }
      },
    });
  }

  const batchMenu = rowSelBatch(sel.bulk,
    canDeleteFakeErrors
      ? [{ key: "delete", label: "批量删除", danger: true, testId: "fe-batch-delete",
        onClick: batchRemove }]
      : [], "fe-batch-bar", batchBusy);

  return (
    <div data-testid="project-settings-tab">
      {err && <Alert type="error" showIcon message={err} style={{ marginBottom: 12 }} />}
      <Space style={{ marginBottom: 8 }}>
        <Typography.Title level={5} style={{ margin: 0 }}>应用开关</Typography.Title>
        <Tooltip title="刷新">
          <Button size="small" icon={<ReloadOutlined />} aria-label="刷新"
            onClick={() => { void load(); void loadConfigs(); }} />
        </Tooltip>
      </Space>
      <Space direction="vertical" size={10} style={{ width: "100%", marginBottom: 16 }}>
        {groups.map((g) => (
          <div key={g} className="tp-card" style={{ padding: 12 }}>
            <Typography.Text strong>{g}</Typography.Text>
            <Space direction="vertical" size={8} style={{ width: "100%", marginTop: 8 }}>
              {apps.filter((a) => a.group === g).map((a) => (
                <Space key={a.key} size={10} wrap>
                  <Switch data-testid={"app-" + a.key} checked={a.enabled} disabled={!canUpdateApps}
                    onChange={async (checked) => {
                      try {
                        await projectSettingsApi.updateApplication(projectId, a.key, checked);
                        setApps((prev) => prev.map((x) => x.key === a.key ? { ...x, enabled: checked } : x));
                        primeProjectApp(a.key as AppFlagKey, checked);
                        message.success("已更新");
                      } catch { /* toast */ }
                    }} />
                  <Typography.Text>{a.label}</Typography.Text>
                  {a.enabled === a.default
                    ? <Tag>默认</Tag>
                    : <Tag color="blue">已覆盖</Tag>}
                  <Typography.Text type="secondary" className="tp-text-sm">{a.description}</Typography.Text>
                </Space>
              ))}
            </Space>
          </div>
        ))}
      </Space>

      <AppConfigSection projectId={projectId} canUpdate={canUpdateApps}
        items={configs} error={configError}
        onChanged={(key, out) => setConfigs((prev) => prev.map((x) => (x.key === key ? out : x)))} />

      <Space style={{ marginBottom: 8 }} wrap>
        <Typography.Title level={5} style={{ margin: 0 }}>误报库</Typography.Title>
        {canCreateFakeErrors && (
          <Button size="small" icon={<PlusOutlined />} data-testid="fe-new"
            onClick={() => setModal({ editing: null })}>新建规则</Button>
        )}
        <Input.Search allowClear placeholder="名称/匹配串/错误码" style={{ width: 220 }} value={kw}
          onChange={(e) => setKw(e.target.value)}
          onSearch={() => { setRulePage((p) => ({ ...p, current: 1 })); void load(); }} />
        {rulesTotal !== null && (
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="fe-total">
            共 {rulesTotal} 条
          </Typography.Text>
        )}
      </Space>
      <BatchMenuProvider value={batchMenu}>
      <Table rowKey="id" size="small" loading={loading} pagination={false} dataSource={rules}
        rowSelection={sel.rowSelection} data-testid="fe-table"
        locale={{ emptyText: "还没有误报规则" }}
        columns={[
          { title: "名称", dataIndex: "name" },
          { title: "错误码", dataIndex: "error_code", width: 140,
            render: (v: string | null | undefined) => v || "—" },
          { title: "匹配", key: "m", render: (_, r) => (
            <Space size={6}>
              <Tag>{fakeErrorLabel(FAKE_ERROR_SUBJECTS, r.subject)}</Tag>
              <Tag>{fakeErrorLabel(FAKE_ERROR_MATCH_TYPES, r.match_type)}</Tag>
              <Typography.Text code>{r.pattern}</Typography.Text>
            </Space>) },
          { title: "说明", dataIndex: "description", ellipsis: true },
          { title: "状态", dataIndex: "status", width: 90,
            render: (v: string | undefined) => (v ?? "EDIT") === "SENDED"
              ? <Tag color="purple">SENDED</Tag> : <Tag>EDIT</Tag> },
          { title: "启用", dataIndex: "enabled", width: 80, render: (v: boolean, r) => (
            <Switch size="small" data-testid={"fe-enabled-" + r.id} checked={v}
              disabled={!canUpdateFakeErrors || (r.status ?? "EDIT") === "SENDED"}
              onChange={(checked) => void toggleRule(r, checked)} />) },
          { title: "创建人", dataIndex: "created_by_name", width: 110,
            render: (v: string | null | undefined) => v || "—" },
          { title: "创建时间", dataIndex: "created_at", width: 150,
            render: (v: string | null | undefined) => fmtTime(v, { seconds: false }) ?? "—" },
          // 2026-12-03 §3：行内两枚钮收成「编辑 + ⋯」，删除进菜单置底（红字 + 上面一条分隔线）。
          // 整列门禁是「update ∨ delete」两位之一（原先借来的 canUpdate 里根本不含这两位）：
          // 两位都没有的人这里什么都不画，只有 delete 位的人仍该够得着删除。
          { title: "", key: "ops", width: 96, fixed: "right", render: (_, r) => {
            const sended = (r.status ?? "EDIT") === "SENDED";
            return (canUpdateFakeErrors || canDeleteFakeErrors) && (
            <RowActions testId="fe-row-actions"
              primary={canUpdateFakeErrors
                ? { label: "编辑", testId: "fe-edit", disabled: sended,
                  onClick: () => setModal({ editing: r }) }
                : undefined}
              items={canDeleteFakeErrors ? [{
                key: "del", label: sended ? "删除（SENDED 不可删）" : "删除", testId: "fe-del",
                disabled: sended, danger: true,
                // 分隔线画在「修改 → 危险」之间；没有上面的主操作时它是一道孤线，所以跟着走。
                separatorBefore: canUpdateFakeErrors,
                onClick: () => void remove(r),
              }] : []} />);
          } },
        ]} />
      </BatchMenuProvider>
      <div className="tp-panel-foot">
        <ListPager current={rulePage.current} pageSize={rulePage.size} total={rulesTotal}
          onPage={(c) => setRulePage((p) => ({ ...p, current: c }))}
          onPageSize={(n) => setRulePage({ current: 1, size: n })} />
      </div>

      <FakeErrorModal open={modal !== null} projectId={projectId} editing={modal?.editing ?? null}
        onClose={() => setModal(null)} onSaved={() => void load()} />

      <div style={{ height: 12 }} />
      <EnvGroupsPanel projectId={projectId}
        canCreate={canCreateGroups} canUpdate={canUpdateGroups} canDelete={canDeleteGroups}
        canSaveView={canSaveView} canDeleteView={canDeleteView} />
      <div style={{ height: 12 }} />
      <ScriptsPanel projectId={projectId}
        canCreate={canCreateScripts} canUpdate={canUpdateScripts} canDelete={canDeleteScripts}
        canSaveView={canSaveView} canDeleteView={canDeleteView} />
    </div>
  );
}
