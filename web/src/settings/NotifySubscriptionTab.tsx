// D320 消息设置（项目级通知订阅）：对象 × 事件 × 渠道 × 接收人，一条订阅一行。
// D322 打开对象轴：这一页从「缺陷订阅页」变成「消息订阅页」，草稿先选对象再选事件。
//
// 与后端同源的三条口径（动手前先读，别在界面上先松口）：
// ① 事件**按对象给**（D323 起：缺陷与用例各五条，测试计划三条），且「状态变化」只在状态真的
//    变了时发、评论只在顶层评论时发、「换承办人」只在真的换了人时发。一次 PATCH 能同时动
//    标题/优先级/标签/自定义字段，照抄上游的「任何更新都发」会让人改一次标题挨一条外呼，
//    用不着几天所有人就把订阅关掉——通知被关掉比没有通知更糟。
// ② 接收人只有两种形状：占位符（后端按事件上下文解成真用户）或本项目成员的用户 id。
//    界面没有填邮箱的地方：邮箱只从 IAM 与 EMAIL 渠道自己的 to_addr 来。请求体能塞地址
//    就等于把平台变成开放中继（D319 那条凭据外送是同一类错误，这里不重开）。
// ③ 展示词按对象分叉（D322）：事件与占位符的称呼都从 eventsFor/placeholdersFor 取，
//    本页不写死任何一类的词。切换对象时清掉草稿的事件——「新建缺陷」的草稿带着
//    object_type=FUNCTIONAL_CASE 发出去，建出来就是一条词表外的订阅行。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Input, Modal, Select, Space, Switch, Table, Tag, Tooltip, Typography, message } from "antd";
import { ReloadOutlined } from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import ModalShell from "../ui/ModalShell";
import RowActions from "../ui/RowActions";
import { ApiErr, get } from "../api/client";
import type { MemberRow } from "../api/api";
import {
  OBJECT_TYPES, eventLabel, eventsFor, notifySubscriptionApi, objectLabel,
  placeholderLabel, placeholdersFor,
  type ChannelSendResult, type NotifyEvent, type NotifyObjectType, type NotifySubscription,
  type SubscriptionTemplate, type TemplateVariable,
} from "../api/notifySubscription";

type ChannelRow = { id: string; name: string; type: string };

export default function NotifySubscriptionTab({ projectId, canCreate, canUpdate, canDelete }: {
  projectId: string;
  canCreate: boolean;
  canUpdate: boolean;
  canDelete: boolean;
}) {
  const [items, setItems] = useState<NotifySubscription[]>([]);
  const [channels, setChannels] = useState<ChannelRow[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // 新增草稿：对象 / 事件 / 渠道 / 接收人四项都必填，缺一项按钮按不住（省一次必 422 的往返）。
  // 对象默认取第一类：它是表里的第一行，且切对象会清事件，所以给个默认值不会造出歧义请求。
  const [draftObject, setDraftObject] = useState<NotifyObjectType>(OBJECT_TYPES[0].value);
  const [draftEvent, setDraftEvent] = useState<NotifyEvent | null>(null);
  const [draftChannels, setDraftChannels] = useState<string[]>([]);
  const [draftReceivers, setDraftReceivers] = useState<string[]>([]);
  // 0132：项目自定义消息模板（按对象+事件 upsert）。列表读不到就降级为空，不拖垮订阅页。
  const [templates, setTemplates] = useState<SubscriptionTemplate[]>([]);
  const [tplVars, setTplVars] = useState<TemplateVariable[]>([]);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const [subs, chan, mem, tpl] = await Promise.all([
        notifySubscriptionApi.list(projectId),
        // 渠道与成员是另外两张脸的读位：读不到就降级成空数据源 + 顶部如实提示，不造假选项。
        get<{ items: ChannelRow[] }>("/notify-channels?size=200", { silent: true })
          .then((r) => r.items).catch(() => [] as ChannelRow[]),
        get<{ items: MemberRow[] }>("/projects/" + projectId + "/members", { silent: true })
          .then((r) => r.items).catch(() => [] as MemberRow[]),
        notifySubscriptionApi.templates(projectId)
          .then((r) => ({ items: r.items ?? [], vars: r.variables ?? [] }))
          .catch(() => ({ items: [] as SubscriptionTemplate[], vars: [] as TemplateVariable[] })),
      ]);
      setItems(subs.items);
      setChannels(chan);
      setMembers(mem);
      setTemplates(tpl.items);
      setTplVars(tpl.vars);
      setErr(null);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "订阅读取失败");
    } finally { setLoading(false); }
  }, [projectId]);

  useEffect(() => { void load(); }, [load]);

  async function create(): Promise<void> {
    if (!draftEvent || draftChannels.length === 0 || draftReceivers.length === 0) return;
    setBusy(true);
    try {
      const out = await notifySubscriptionApi.create({
        project_id: projectId, object_type: draftObject, event: draftEvent,
        channel_ids: draftChannels, receivers: draftReceivers,
      });
      setItems((prev) => [...prev, out]);
      setDraftEvent(null); setDraftChannels([]); setDraftReceivers([]);
      message.success("订阅已新增");
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "新增失败");
    } finally { setBusy(false); }
  }

  async function toggle(row: NotifySubscription, enabled: boolean): Promise<void> {
    setBusy(true);
    try {
      const out = await notifySubscriptionApi.update(projectId, row.id, { enabled });
      setItems((prev) => prev.map((s) => (s.id === out.id ? out : s)));
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "开关保存失败");
    } finally { setBusy(false); }
  }

  async function remove(row: NotifySubscription): Promise<void> {
    setBusy(true);
    try {
      await notifySubscriptionApi.remove(projectId, row.id);
      setItems((prev) => prev.filter((s) => s.id !== row.id));
      message.success("订阅已删除");
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "删除失败");
    } finally { setBusy(false); }
  }

  // 删除确认原先挂在行内 Popconfirm 上；⋯ 弹层里点不到第二层气泡，改走 Modal.confirm。
  // 文案「删除这条订阅？」逐字保留（契约钉住的诚实文案）。
  function confirmRemove(row: NotifySubscription): void {
    Modal.confirm({
      centered: true, title: "删除这条订阅？",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: () => void remove(row),
    });
  }

  // ── 模板预览（读动作）：正文由服务端渲染真模板 + 示例载荷，界面上必须明说「示例」──
  const [preview, setPreview] = useState<{ row: NotifySubscription; md: string; custom: boolean } | null>(null);
  const [previewErr, setPreviewErr] = useState<string | null>(null);
  async function openPreview(row: NotifySubscription): Promise<void> {
    setPreview(null); setPreviewErr(null);
    try {
      const out = await notifySubscriptionApi.preview(projectId, row.object_type, row.event);
      setPreview({ row, md: out.markdown, custom: Boolean(out.custom) });
    } catch (e) {
      setPreviewErr(e instanceof ApiErr ? e.message : "预览没取到，以上方提示为准");
    }
  }

  // ── 测试发送（写动作，:update）：后端**真发一次**，界面只转述逐渠道回执 ──
  // 这里没有任何本地判ok的路径：ok/失败/未发送全部来自后端回执，界面上不出现无凭据的
  // 「发送成功」（D319 同族：假成功比失败坏——它让人以为渠道通了）。
  const [testResult, setTestResult] = useState<{ row: NotifySubscription; results: ChannelSendResult[];
    receivers: string[]; skipped_not_member: string[]; skipped_no_email: string[] } | null>(null);
  const [testErr, setTestErr] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  async function runTestSend(row: NotifySubscription): Promise<void> {
    setSending(row.id); setTestResult(null); setTestErr(null);
    try {
      const out = await notifySubscriptionApi.testSend(projectId, row.id);
      setTestResult({ row, results: out.results, receivers: out.receivers,
        skipped_not_member: out.skipped_not_member, skipped_no_email: out.skipped_no_email });
    } catch (e) {
      setTestErr(e instanceof ApiErr ? e.message : "测试发送失败");
    } finally { setSending(null); }
  }

  // ── 逐行编辑（渠道/接收人/启用）：与新增同一套词表与成员数据源，不带邮箱字段 ──
  const [editing, setEditing] = useState<{
    row: NotifySubscription; channels: string[]; receivers: string[]; enabled: boolean;
  } | null>(null);
  const [editBusy, setEditBusy] = useState(false);
  const [editErr, setEditErr] = useState<string | null>(null);
  function openEdit(row: NotifySubscription): void {
    setEditErr(null);
    setEditing({ row, channels: row.channel_ids ?? [], receivers: row.receivers ?? [],
      enabled: row.enabled });
  }
  async function saveEdit(): Promise<void> {
    if (!editing || editing.channels.length === 0 || editing.receivers.length === 0) return;
    setEditBusy(true); setEditErr(null);
    try {
      const out = await notifySubscriptionApi.update(projectId, editing.row.id, {
        channel_ids: editing.channels, receivers: editing.receivers, enabled: editing.enabled,
      });
      setItems((prev) => prev.map((s) => (s.id === out.id ? out : s)));
      setEditing(null);
      message.success("订阅已保存");
    } catch (e) {
      setEditErr(e instanceof ApiErr ? e.message : "保存失败");
    } finally { setEditBusy(false); }
  }

  // ── 自定义模板（项目级，按对象+事件唯一）：正文变量用 {{key}}，保存后预览/真发都走它 ──
  const [tplOpen, setTplOpen] = useState(false);
  const [tplObject, setTplObject] = useState<NotifyObjectType>(OBJECT_TYPES[0].value);
  const [tplEvent, setTplEvent] = useState<NotifyEvent | null>(null);
  const [tplTitle, setTplTitle] = useState("");
  const [tplContent, setTplContent] = useState("");
  const [tplEditId, setTplEditId] = useState<string | null>(null);
  const [tplBusy, setTplBusy] = useState(false);
  const [tplErr, setTplErr] = useState<string | null>(null);
  function resetTplForm(): void {
    setTplEditId(null); setTplTitle(""); setTplContent(""); setTplErr(null);
  }
  async function saveTpl(): Promise<void> {
    if (!tplEvent || !tplContent.trim()) { message.warning("请选择事件并填写模板正文"); return; }
    setTplBusy(true); setTplErr(null);
    try {
      const out = await notifySubscriptionApi.upsertTemplate({
        project_id: projectId, object_type: tplObject, event: tplEvent,
        title: tplTitle.trim() || null, content: tplContent,
      });
      setTemplates((prev) => [...prev.filter((t) => t.id !== out.id), out]);
      resetTplForm();
      message.success("自定义模板已保存");
    } catch (e) {
      setTplErr(e instanceof ApiErr ? e.message : "模板保存失败");
    } finally { setTplBusy(false); }
  }
  async function removeTpl(t: SubscriptionTemplate): Promise<void> {
    try {
      await notifySubscriptionApi.deleteTemplate(projectId, t.id);
      setTemplates((prev) => prev.filter((x) => x.id !== t.id));
      if (tplEditId === t.id) resetTplForm();
      message.success("已回退内置文案");
    } catch (e) {
      setTplErr(e instanceof ApiErr ? e.message : "模板删除失败");
    }
  }

  const chanName = (id: string) => channels.find((c) => c.id === id)?.name ?? id;
  // 接收人称呼按**那一行自己的对象**翻：同一条页面上 PROCESSOR 在缺陷行叫处理人、
  // 在功能用例行叫责任人，用当前草稿的对象去翻全部行会让后者喊错人。
  const receiverLabel = (row: NotifySubscription, tok: string) => {
    if (placeholdersFor(row.object_type).some((p) => p.value === tok)) {
      return placeholderLabel(row.object_type, tok);
    }
    const m = members.find((x) => x.user_id === tok);
    return m ? (m.name || m.account || tok) : tok;
  };
  // 「已订阅」只在同一类对象内判：订了缺陷新建不等于订了用例新建。
  const usedEvents = new Set(items.filter((s) => s.object_type === draftObject).map((s) => s.event));

  return (
    <div data-testid="notify-subscription-tab">
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        <Space wrap>
          <Typography.Text strong>消息订阅</Typography.Text>
          <Typography.Text type="secondary" className="tp-text-sm">
            一条订阅 = 一类对象的某一类事件发到若干渠道。事件按对象给（缺陷与功能用例各五条，测试计划三条）；改标题、改优先级不发通知。
          </Typography.Text>
          <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
            onClick={() => void load()} /></Tooltip>
          {canUpdate && (
            <Button size="small" data-testid="notify-sub-tpl-open"
              onClick={() => { resetTplForm(); setTplOpen(true); }}>自定义模板</Button>
          )}
        </Space>
        {err && <Alert type="error" showIcon data-testid="notify-sub-error" message={err} />}
        {channels.length === 0 && !loading && (
          <Alert type="warning" showIcon data-testid="notify-sub-no-channel"
            message="没有可读到的通知渠道"
            description="渠道是平台级资产：先在「通知渠道」页建好（或让平台管理员给你读渠道的权限），再回这里订阅。" />
        )}
        {canCreate && (
          <Space wrap data-testid="notify-sub-draft">
            <Select<NotifyObjectType> style={{ minWidth: 120 }} placeholder="对象" value={draftObject}
              data-testid="notify-sub-object"
              onChange={(v) => { setDraftObject(v); setDraftEvent(null); }}
              options={OBJECT_TYPES.map((o) => ({ value: o.value, label: o.label }))} />
            <Select<NotifyEvent> style={{ minWidth: 160 }} placeholder="事件" value={draftEvent}
              data-testid="notify-sub-event" onChange={setDraftEvent}
              options={eventsFor(draftObject).map((e) => ({
                value: e.value, label: e.label + (usedEvents.has(e.value) ? "（已订阅）" : ""),
              }))} />
            <Select mode="multiple" style={{ minWidth: 220 }} placeholder="渠道" value={draftChannels}
              data-testid="notify-sub-channels" onChange={setDraftChannels}
              optionFilterProp="label"
              options={channels.map((c) => ({ value: c.id, label: c.name + "（" + c.type + "）" }))} />
            <Select mode="multiple" style={{ minWidth: 260 }} placeholder="接收人" value={draftReceivers}
              data-testid="notify-sub-receivers" onChange={setDraftReceivers}
              optionFilterProp="label"
              options={[
                {
                  label: "按角色", options: placeholdersFor(draftObject).map((p) => ({
                    value: p.value, label: p.label,
                  })),
                },
                {
                  label: "项目成员", options: members.map((m) => ({
                    value: m.user_id, label: m.name ? m.name + "（" + m.user_id + "）" : m.user_id,
                  })),
                },
              ]} />
            <Button type="primary" loading={busy} data-testid="notify-sub-add"
              disabled={!draftEvent || draftChannels.length === 0 || draftReceivers.length === 0}
              onClick={() => void create()}>新增订阅</Button>
          </Space>
        )}
        <Table<NotifySubscription> size="small" rowKey="id" loading={loading} pagination={false}
          dataSource={items}
          // 取失败与真没订阅是两件事：list 的 catch 里 items 不动，首拉失败时这一格
          // 和「谁都没订过」同形，句子上必须分开（口径同 MembersTab/UsersTab）。
          // D417 判定（裁定 M 同族）：**不挂 primary，这不是漏改**。新建入口不是要人
          // 去找的远端把手——canCreate 时「新增订阅」草稿行（notify-sub-add）就压在这张
          // 表头顶，同一屏、无条件渲染，空态再挂一个钮只是把同一个动作画两遍；而
          // !canCreate 时压根没有新建权限，空态挂钮就是点不动的假门。两个分支各挂一边
          // 都错，合起来的正确解是不挂——不要为了消灭台账里的一项而造一扇假门。
          locale={{ emptyText: err
            ? <EmptyState compact variant="error" title="订阅列表没取到，以上方的加载失败提示为准" />
            : <EmptyState compact variant="first" title="还没有订阅（不订阅就是不打扰）" /> }}
          columns={[
            {
              title: "对象", dataIndex: "object_type", width: 96,
              // 词表外的对象原样显示（后端存进来的行不认识的类别不编中文名，也不空着）
              render: (v: NotifyObjectType) => <Tag data-testid="notify-sub-obj">{objectLabel(v)}</Tag>,
            },
            {
              title: "事件", dataIndex: "event", width: 130,
              render: (v: NotifyEvent, row: NotifySubscription) => eventLabel(row.object_type, v),
            },
            {
              title: "渠道", dataIndex: "channel_ids", render: (ids: string[]) => (
                <Space wrap size={4}>
                  {(ids ?? []).map((id) => <Tag key={id} data-testid="notify-sub-chan">{chanName(id)}</Tag>)}
                </Space>
              ),
            },
            {
              title: "接收人", dataIndex: "receivers", render: (rs: string[], row: NotifySubscription) => (
                <Space wrap size={4}>
                  {(rs ?? []).map((t) => (
                    <Tag key={t} data-testid="notify-sub-recv">{receiverLabel(row, t)}</Tag>
                  ))}
                </Space>
              ),
            },
            {
              title: "启用", dataIndex: "enabled", width: 76, render: (_: unknown, row: NotifySubscription) => (
                <Switch size="small" data-testid={"notify-sub-enabled-" + row.id} checked={row.enabled}
                  disabled={!canUpdate || busy} onChange={(v) => void toggle(row, v)} />
              ),
            },
            {
              // 2026-12-08（G3 / §3）：动作收成「预览 + ⋯」。预览是纯读动作，每个看得见
              // 本页的人都能点（后端 notify:subscription:read）；测试发送按 canUpdate、
              // 删除按 canDelete 进菜单，删除置底 + 分隔线。删钮 testid 逐字保留。
              title: "", key: "ops", width: 96, render: (_: unknown, row: NotifySubscription) => (
                <RowActions testId={"notify-sub-row-actions-" + row.id}
                  primary={{ label: "预览", testId: "notify-sub-preview-" + row.id,
                    onClick: () => void openPreview(row) }}
                  items={[
                    ...(canUpdate ? [{ key: "edit", label: "编辑",
                      testId: "notify-sub-edit-" + row.id, onClick: () => openEdit(row) }] : []),
                    ...(canUpdate ? [{ key: "test", label: sending === row.id ? "发送中…" : "测试发送",
                      testId: "notify-sub-test-" + row.id, disabled: sending !== null,
                      onClick: () => void runTestSend(row) }] : []),
                    ...(canDelete ? [{ key: "del", label: "删除", testId: "notify-sub-del-" + row.id,
                      danger: true, separatorBefore: true,
                      onClick: () => confirmRemove(row) }] : []),
                  ]} />
              ),
            },
          ]} />
      </Space>

      {/* 模板预览：正文来自服务端真模板渲染，载荷是代码里的示例常量——界面上必须明说
          「示例载荷」，不然人会拿这屏内容当真事件内容的保证。 */}
      <ModalShell open={preview !== null || previewErr !== null} centered size="md"
        onCancel={() => { setPreview(null); setPreviewErr(null); }} footer={null}
        title={preview ? "模板预览 · " + objectLabel(preview.row.object_type)
          + " · " + eventLabel(preview.row.object_type, preview.row.event) : ""}
        data-testid="notify-sub-preview-modal">
        {previewErr && (
          <Alert type="error" showIcon data-testid="notify-sub-preview-error" message={previewErr} />
        )}
        {preview && (
          <>
            <Alert type="info" showIcon style={{ marginBottom: 8 }}
              data-testid="notify-sub-preview-sample"
              message="以下是示例载荷渲染出来的样式，不是某条真实对象的内容。" />
            {preview.custom && (
              <Alert type="success" showIcon style={{ marginBottom: 8 }}
                data-testid="notify-sub-preview-custom"
                message="这一条用的项目自定义模板（不是内置模板）。" />
            )}
            <pre data-testid="notify-sub-preview-md"
              style={{ whiteSpace: "pre-wrap", background: "var(--tp-bg-layout)",
                padding: 12, borderRadius: "var(--tp-radius-md)", margin: 0 }}>
              {preview.md}
            </pre>
          </>
        )}
      </ModalShell>

      {/* 测试发送回执：逐渠道如实列 sent/ok/error，界面不自造「发送成功」。 */}
      <ModalShell open={testResult !== null || testErr !== null} centered size="md"
        onCancel={() => { setTestResult(null); setTestErr(null); }} footer={null}
        title="测试发送回执" data-testid="notify-sub-test-result">
        {testErr && <Alert type="error" showIcon data-testid="notify-sub-test-error" message={testErr} />}
        {testResult && (
          <div data-testid="notify-sub-test-receipts">
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="notify-sub-test-receivers">
              收件人解析：{testResult.receivers.length > 0
                ? testResult.receivers.join("、")
                : "没有解析到收件人"}
              {testResult.skipped_not_member.length > 0 &&
                `；跳过（不是本项目成员）：${testResult.skipped_not_member.join("、")}`}
              {testResult.skipped_no_email.length > 0 &&
                `；跳过（无邮箱）：${testResult.skipped_no_email.join("、")}`}
            </Typography.Text>
            <Table<ChannelSendResult> size="small" rowKey="channel_id" pagination={false}
              style={{ marginTop: 8 }}
              dataSource={testResult.results}
              columns={[
                { title: "渠道", dataIndex: "name", width: 150,
                  render: (v: string | null, r: ChannelSendResult) => (v ?? r.channel_id)
                    + (r.type ? "（" + r.type + "）" : "") },
                { title: "结果", key: "verdict", render: (_: unknown, r: ChannelSendResult) => (
                  !r.sent
                    ? <Tag color="default" data-testid={"notify-sub-test-unsent-" + r.channel_id}>未发送</Tag>
                    : r.ok
                      ? <Tag color="success" data-testid={"notify-sub-test-ok-" + r.channel_id}>已送达</Tag>
                      : <Tag color="error" data-testid={"notify-sub-test-fail-" + r.channel_id}>失败</Tag>
                ) },
                { title: "说明", key: "why", render: (_: unknown, r: ChannelSendResult) => (
                  <Typography.Text className="tp-text-sm">
                    {!r.sent ? (r.error ?? "未走外呼") : (r.ok
                      ? `耗时 ${r.latency_ms} ms`
                      : (r.error ?? "渠道返回失败"))}
                  </Typography.Text>
                ) },
              ]} />
          </div>
        )}
      </ModalShell>

      {/* 逐行编辑：只改渠道/接收人/启用；对象与事件是这行的身份，不在这里改（删了重订）。 */}
      <ModalShell open={editing !== null} centered size="md"
        onCancel={() => setEditing(null)} title={editing
          ? "编辑订阅 · " + objectLabel(editing.row.object_type) + " · "
            + eventLabel(editing.row.object_type, editing.row.event) : ""}
        okText="保存" cancelText="取消" confirmLoading={editBusy}
        okButtonProps={{ "data-testid": "notify-sub-edit-save" }}
        onOk={() => void saveEdit()} data-testid="notify-sub-edit-modal">
        {editing && (
          <Space direction="vertical" size={10} style={{ width: "100%" }}>
            {editErr && <Alert type="error" showIcon message={editErr} />}
            <div>
              <Typography.Text strong>渠道</Typography.Text>
              <Select mode="multiple" style={{ width: "100%" }} data-testid="notify-sub-edit-channels"
                optionFilterProp="label" value={editing.channels}
                onChange={(v) => setEditing({ ...editing, channels: v })}
                options={channels.map((c) => ({ value: c.id, label: c.name + "（" + c.type + "）" }))} />
            </div>
            <div>
              <Typography.Text strong>接收人</Typography.Text>
              <Select mode="multiple" style={{ width: "100%" }} data-testid="notify-sub-edit-receivers"
                optionFilterProp="label" value={editing.receivers}
                onChange={(v) => setEditing({ ...editing, receivers: v })}
                options={[
                  { label: "按角色", options: placeholdersFor(editing.row.object_type).map((p) => ({
                    value: p.value, label: p.label })) },
                  { label: "项目成员", options: members.map((m) => ({
                    value: m.user_id, label: m.name ? m.name + "（" + m.user_id + "）" : m.user_id })) },
                ]} />
            </div>
            <Space>
              <Typography.Text strong>启用</Typography.Text>
              <Switch data-testid="notify-sub-edit-enabled" checked={editing.enabled}
                onChange={(v) => setEditing({ ...editing, enabled: v })} />
            </Space>
            <Typography.Text type="secondary" className="tp-text-sm">
              渠道与接收人至少各选一项；接收人只有按角色占位符或本项目成员，没有邮箱字段。
            </Typography.Text>
          </Space>
        )}
      </ModalShell>

      {/* 自定义模板：按对象+事件唯一，正文用 {{key}} 变量；保存即覆盖该事件的内置文案。 */}
      <ModalShell open={tplOpen} centered size="lg"
        onCancel={() => setTplOpen(false)} footer={null} title="自定义消息模板"
        data-testid="notify-sub-tpl-modal">
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          {tplErr && <Alert type="error" showIcon message={tplErr} />}
          <Space wrap>
            <Select<NotifyObjectType> style={{ width: 130 }} data-testid="notify-sub-tpl-object"
              value={tplObject} onChange={(v) => { setTplObject(v); setTplEvent(null); resetTplForm(); }}
              options={OBJECT_TYPES.map((o) => ({ value: o.value, label: o.label }))} />
            <Select<NotifyEvent> style={{ width: 170 }} data-testid="notify-sub-tpl-event"
              placeholder="事件" value={tplEvent}
              onChange={(v) => { setTplEvent(v); resetTplForm(); }}
              options={eventsFor(tplObject).map((e) => ({ value: e.value, label: e.label }))} />
            <Input style={{ width: 260 }} data-testid="notify-sub-tpl-title"
              placeholder="标题（可空）" maxLength={200} value={tplTitle}
              onChange={(e) => setTplTitle(e.target.value)} />
          </Space>
          <Input.TextArea rows={6} data-testid="notify-sub-tpl-content"
            placeholder="模板正文，可用下方变量" value={tplContent}
            onChange={(e) => setTplContent(e.target.value)} />
          <Space wrap size={6}>
            {tplVars.map((v) => (
              <Button key={v.key} size="small" data-testid={"notify-sub-tpl-var-" + v.key}
                onClick={() => setTplContent((c) => c + "{{" + v.key + "}}")}>
                {v.label}（{"{{" + v.key + "}}"}）
              </Button>
            ))}
          </Space>
          <Space>
            <Button type="primary" loading={tplBusy} data-testid="notify-sub-tpl-save"
              disabled={!tplEvent || !tplContent.trim()} onClick={() => void saveTpl()}>
              {tplEditId ? "保存修改" : "保存模板"}
            </Button>
            {tplEditId && <Button onClick={resetTplForm}>取消编辑</Button>}
          </Space>
          <Table<SubscriptionTemplate> size="small" rowKey="id" pagination={false}
            dataSource={templates} locale={{ emptyText: "还没有自定义模板（全部走内置文案）" }}
            data-testid="notify-sub-tpl-table"
            columns={[
              { title: "对象", dataIndex: "object_type", width: 100,
                render: (v: NotifyObjectType) => objectLabel(v) },
              { title: "事件", key: "e", width: 140,
                render: (_: unknown, t: SubscriptionTemplate) => eventLabel(t.object_type, t.event) },
              { title: "标题", dataIndex: "title", render: (v: string | null) => v || "—" },
              { title: "正文", dataIndex: "content", ellipsis: true },
              { title: "", key: "ops", width: 96, render: (_: unknown, t: SubscriptionTemplate) => (
                <RowActions testId={"notify-sub-tpl-row-actions-" + t.id}
                  primary={{ label: "编辑", testId: "notify-sub-tpl-edit-" + t.id,
                    onClick: () => {
                      setTplObject(t.object_type); setTplEvent(t.event);
                      setTplTitle(t.title ?? ""); setTplContent(t.content);
                      setTplEditId(t.id); setTplErr(null);
                    } }}
                  items={[{ key: "del", label: "删除", danger: true, testId: "notify-sub-tpl-del-" + t.id,
                    separatorBefore: true, onClick: () => void removeTpl(t) }]} />
              ) },
            ]} />
        </Space>
      </ModalShell>
    </div>
  );
}
