// 单接口 MOCK Tab（Phase 2.3 / 差距 G14：MS「接口定义 → Mock 关联」的诚实投影）。
//
// 后端 app/modules/mock/api_binding_services.py 为准：归属轴 = mock_rule.api_definition_id
// （绑身份，不按 method+path 猜关联）。消费绑定面全部 6 个端点：
//   GET  /mock-rules-by-definition            列绑定规则（接口不可见 → 空集 + note，不 403）
//   POST /mock-rules-for-definition           新建（api_definition_id 必填自动带上；service_id 显式选，后端不猜）
//   GET  /mock-rules-for-definition/{id}      编辑回显源
//   PATCH /mock-rules-for-definition/{id}     编辑（不改所属服务——RuleUpdateIn 没有 service_id）
//   PATCH /mock-rules-enabled/{id}            启停（perm mock:mock:disable）
//   POST /mock-rules-for-definition/{id}/delete 删除（危险项置底 + 二次确认）
//
// 本文件**不碰 api.tsx**（L6）：交付形态 = 自包含组件，props { def, perms } 对齐
// DetailBody 已有的 perms: string[]，DetailBody 自己从 useAuth 拿 project。
// 服务列表取 GET /mock-services（既有 mockApi.services）——service_id 必须人选：
// 一个项目可以有多个 Mock 服务，地址跟着服务走，替用户猜等于把 Mock 地址猜错。
//
// mock_url 是相对 URL：完整地址 = siteOrigin() + mock_url（后端不知道外部域名）。
// regex/prefix 规则下它是「示例入口」，页面把它说成示例而不是唯一地址。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Input, Modal, Select, Space, Switch, Tag, Tooltip, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useNavigate } from "react-router-dom";
import { DeleteOutlined, EditOutlined, PauseCircleOutlined, PlayCircleOutlined, PlusOutlined, ReloadOutlined } from "../../ui/icons";
import AdminTable from "../../ui/AdminTable";
import { rowSelBatch } from "../../ui/batchMenu";
import EmptyState from "../../ui/EmptyState";
import ListPanel from "../../ui/ListPanel";
import ModalShell from "../../ui/ModalShell";
import RowActions, { type RowOperatorItem } from "../../ui/RowActions";
import { useRowSelect } from "../../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../../shared/batchRun";
import { FilterBar } from "../../ui/Toolbar";
import { useAuth } from "../../auth/store";
import { can } from "../../auth/perms";
import { ApiErr } from "../../api/client";
import { mockApi, mockBindingApi, type BoundRule, type MockService } from "../../api/mock";
import MockExtrasFields, {
  EMPTY_MOCK_EXTRAS, assertExtrasValid, extrasFromRule, type MockExtrasDraft,
} from "../../api/MockRuleExtras";
import MockTestModal from "../../api/MockTestModal";
import { siteOrigin } from "../../api/systemParams";
import type { ApiDef } from "../../api/api";

// 词表与 mock.tsx 同一份语义（不 import 页面文件，抄常量 + 注释注明出处，防页面重构牵连本 Tab）。
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "ANY"];
const MATCH_LABEL: Record<string, string> = { exact: "精确", prefix: "前缀", regex: "正则" };
// D357 同款示例（裸 JSON 花括号不进 JSX 文本）。
const MATCH_REQ_EXAMPLE = '{"headers":{"X-Region":"cn"},"params":{"k":"v"}}';

/** 新建/编辑弹窗：字段与边界逐条对齐后端 schemas.RuleCreateIn/RuleUpdateIn——
 *  name ≤200、path ≤500 且非 regex 必须 / 开头、status_code 100–599、delay_ms 0–5000，
 *  headers/match_req 必须合法 JSON（后端 422 的原话在前端先说一遍，请求仍以后端为准）。 */
function BoundRuleModal({ open, projectId, defId, services, editing, def, onClose, onSaved }: {
  open: boolean; projectId: string; defId: string; services: MockService[];
  editing: BoundRule | null; def: ApiDef; onClose: () => void; onSaved: () => void;
}) {
  const [serviceId, setServiceId] = useState<string | undefined>();
  const [name, setName] = useState("");
  const [method, setMethod] = useState("GET");
  const [path, setPath] = useState("/");
  const [matchType, setMatchType] = useState<"exact" | "prefix" | "regex">("exact");
  const [status, setStatus] = useState(200);
  const [headers, setHeaders] = useState("{}");
  const [body, setBody] = useState("");
  const [matchReq, setMatchReq] = useState("");
  const [delay, setDelay] = useState(0);
  const [priority, setPriority] = useState(0);
  const [enabled, setEnabled] = useState(true);
  const [extras, setExtras] = useState<MockExtrasDraft>(EMPTY_MOCK_EXTRAS);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setServiceId(editing.service_id);
      setName(editing.name); setMethod(editing.method); setPath(editing.path);
      setMatchType(editing.match_type); setStatus(editing.status_code);
      setHeaders(JSON.stringify(editing.headers ?? {}, null, 2));
      setBody(editing.body ?? "");
      setMatchReq(editing.match_req ? JSON.stringify(editing.match_req, null, 2) : "");
      setDelay(editing.delay_ms); setPriority(editing.priority); setEnabled(editing.enabled);
      setExtras(extrasFromRule(editing));
    } else {
      setServiceId(undefined);   // 服务绝不预选——多服务项目里猜一个就是把 Mock 地址猜错
      setName(def.name + " Mock");
      setMethod(METHODS.includes(def.method) ? def.method : "GET");
      const p = def.path ?? "";
      setPath(p.startsWith("/") ? p : "/" + p);
      setMatchType("exact"); setStatus(200); setHeaders("{}"); setBody(""); setMatchReq("");
      setDelay(0); setPriority(0); setEnabled(true);
      setExtras({ ...EMPTY_MOCK_EXTRAS, matchRules: [], variables: [] });
    }
    setErr(null);
  }, [open, editing, def, defId]);

  async function submit(): Promise<void> {
    if (!name.trim() || !path.trim()) { message.warning("名称与路径必填"); return; }
    if (!editing && !serviceId) { message.warning("请选择 Mock 服务——地址跟着服务走，后端不替你猜"); return; }
    if (name.trim().length > 200) { message.warning("名称最长 200 字"); return; }
    if (path.trim().length > 500) { message.warning("路径最长 500 字"); return; }
    if (matchType !== "regex" && !path.trim().startsWith("/")) { message.warning("路径必须以 / 开头"); return; }
    if (status < 100 || status > 599) { message.warning("状态码须在 100–599"); return; }
    if (delay < 0 || delay > 5000) { message.warning("延迟须在 0–5000ms"); return; }
    let hdr: Record<string, string>;
    try { hdr = headers.trim() ? JSON.parse(headers) as Record<string, string> : {}; }
    catch { message.warning("响应头必须是合法 JSON 对象"); return; }
    let mreq: { headers?: Record<string, string>; params?: Record<string, string> } | null;
    if (matchReq.trim()) {
      try { mreq = JSON.parse(matchReq) as typeof mreq; }
      catch { message.warning("匹配条件必须是合法 JSON 对象（形如 {\"headers\":{..},\"params\":{..}}）"); return; }
    } else { mreq = null; }
    const extraFields = assertExtrasValid(extras);
    if (extraFields === null) return;
    setBusy(true); setErr(null);
    try {
      const fields = { name: name.trim(), method, path: path.trim(), match_type: matchType,
        status_code: status, headers: hdr, body, match_req: mreq, delay_ms: delay, priority,
        enabled, ...extraFields };
      if (editing) await mockBindingApi.updateForDefinition(projectId, editing.id, fields);
      else await mockBindingApi.createForDefinition({ ...fields, project_id: projectId,
        service_id: serviceId!, api_definition_id: defId });
      message.success("已保存"); onSaved(); onClose();
    } catch (e) {
      if (e instanceof ApiErr) setErr(e.message);
    } finally { setBusy(false); }
  }

  return (
    <ModalShell open={open} onCancel={onClose} centered size="lg" destroyOnHidden
      title={editing ? "编辑 Mock 规则" : "新建 Mock 规则（绑定本接口）"} okText="保存" cancelText="取消"
      okButtonProps={{ loading: busy, "data-testid": "apimock-rule-save" }} onOk={() => void submit()}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        {editing ? (
          // RuleUpdateIn 没有 service_id：编辑不改所属服务（换服务 = 换 Mock 地址，让删除重建说清楚）。
          <Typography.Text type="secondary" className="tp-text-sm">
            所属服务：<Typography.Text code>{editing.service_name}</Typography.Text>
            （编辑不更换服务；要挪到别的地址请删除后重建）
          </Typography.Text>
        ) : (
          <Space size={10} wrap align="center">
            <Typography.Text strong>Mock 服务</Typography.Text>
            <Select data-testid="apimock-svc-select" style={{ width: 240 }} value={serviceId}
              placeholder={services.length ? "选择服务（必填，不替你猜）" : "先建服务再回来绑定"}
              onChange={(v) => setServiceId(v)}
              options={services.map((s) => ({ value: s.id,
                label: s.name + (s.enabled ? "" : "（已停用：公开入口会 404）") }))} />
            {services.length === 0 && (
              <Typography.Text type="secondary" className="tp-text-sm">
                还没有 Mock 服务，先到 API Mock 管理页新建一个再回来绑定。
              </Typography.Text>
            )}
          </Space>
        )}
        <Space size={10} wrap>
          <Input data-testid="apimock-rule-name" placeholder="规则名" value={name}
            style={{ width: 220 }} onChange={(e) => setName(e.target.value)} />
          <Select value={method} style={{ width: 100 }} onChange={setMethod}
            options={METHODS.map((m) => ({ value: m, label: m }))} />
          <Select value={matchType} style={{ width: 110 }} onChange={(v) => setMatchType(v as typeof matchType)}
            options={[{ value: "exact", label: "精确" }, { value: "prefix", label: "前缀" },
              { value: "regex", label: "正则" }]} />
          <span><Typography.Text type="secondary" className="tp-text-sm">启用</Typography.Text>
            <Switch checked={enabled} onChange={setEnabled} /></span>
        </Space>
        <Input placeholder="路径（精确/前缀以 / 开头；正则任意）" value={path}
          data-testid="apimock-rule-path" onChange={(e) => setPath(e.target.value)} />
        <div>
          <Typography.Text strong>请求匹配条件（JSON 对象，可选）</Typography.Text>
          <Typography.Text type="secondary" className="tp-text-sm">
            按入站请求头/query 参数分流，形如 {MATCH_REQ_EXAMPLE}；留空则只看方法+路径。
          </Typography.Text>
          <Input.TextArea rows={2} value={matchReq} data-testid="apimock-rule-match-req"
            style={{ fontFamily: "monospace", marginTop: 4 }}
            onChange={(e) => setMatchReq(e.target.value)} />
        </div>
        <Space size={10} wrap>
          <div><Typography.Text strong>状态码</Typography.Text>
            <Input type="number" value={status} style={{ width: 100 }}
              onChange={(e) => setStatus(Number(e.target.value))} /></div>
          <div><Typography.Text strong>延迟 ms</Typography.Text>
            <Input type="number" value={delay} style={{ width: 100 }}
              onChange={(e) => setDelay(Number(e.target.value))} /></div>
          <div><Typography.Text strong>优先级</Typography.Text>
            <Input type="number" value={priority} style={{ width: 100 }}
              onChange={(e) => setPriority(Number(e.target.value))} /></div>
        </Space>
        <div>
          <Typography.Text strong>响应头（JSON 对象）</Typography.Text>
          <Input.TextArea rows={3} value={headers} style={{ fontFamily: "monospace" }}
            onChange={(e) => setHeaders(e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>响应体</Typography.Text>
          <Input.TextArea rows={6} value={body} style={{ fontFamily: "monospace" }}
            onChange={(e) => setBody(e.target.value)} />
        </div>
        <MockExtrasFields draft={extras} onChange={setExtras} projectId={projectId}
          testIdPrefix="apimock-rule" />
        {err && <Alert type="error" showIcon message={err} />}
      </Space>
    </ModalShell>
  );
}

export default function ApiMockTab({ def, perms }: { def: ApiDef; perms: string[] }) {
  const { project } = useAuth();
  const pid = project!.id;
  const canCreate = can(perms, "mock:mock:create");
  const canUpdate = can(perms, "mock:mock:update");
  const canDisable = can(perms, "mock:mock:disable");
  const canDelete = can(perms, "mock:mock:delete");
  const canRead = can(perms, "mock:mock:read");
  const nav = useNavigate();

  const [rows, setRows] = useState<BoundRule[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [services, setServices] = useState<MockService[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [modal, setModal] = useState<{ editing: BoundRule | null } | null>(null);
  const [testTarget, setTestTarget] = useState<BoundRule | null>(null);
  // 勾选列全站统一（2026-12-11）：本 Tab 一屏只有一个接口的规则，没有筛选/分页，
  // 换接口（def.id 变）就是换整张表，勾选随之作废。
  const sel = useRowSelect<BoundRule>({
    rows, getId: (r) => r.id, testIdPrefix: "apimock", resetKey: pid + "|" + def.id,
  });
  const [batchBusy, setBatchBusy] = useState(false);

  const load = useCallback(async () => {
    if (!canRead) return;   // 没有进门位就不打请求（track/apiHome 同形：请求也会被后端 403，前端先说不更诚实）
    setLoading(true); setFailed(false);
    try {
      // 服务列表只为新建弹窗的显式选择器服务；取失败不毁规则列表（弹窗里会再看到空列表）。
      const svc = mockApi.services(pid).then((r) => setServices(r.items)).catch(() => setServices([]));
      const r = await mockBindingApi.listByDefinition(pid, def.id);
      setRows(r.items); setNote(r.note);
      await svc;
    } catch {
      // 取列表失败 ≠ 查到 0 条：清空行集、立错误条，绝不拿空表冒充实测为空。
      setRows([]); setNote(null); setFailed(true);
    } finally { setLoading(false); }
  }, [pid, def.id, canRead]);

  useEffect(() => { void load(); }, [load]);

  async function openEdit(r: BoundRule): Promise<void> {
    try {
      // 编辑回显走 GET /mock-rules-for-definition/{id}（后端点名的回显源，不用列表的陈旧副本）。
      setModal({ editing: await mockBindingApi.getForDefinition(pid, r.id) });
    } catch { /* client 已 toast 原话 */ }
  }

  async function toggle(r: BoundRule): Promise<void> {
    try {
      await mockBindingApi.setEnabled(pid, r.id, !r.enabled);
      message.success(r.enabled ? "已停用" : "已启用");
      await load();
    } catch { /* client 已 toast */ }
  }

  function remove(r: BoundRule): void {
    Modal.confirm({
      centered: true,
      title: "删除规则「" + r.name + "」？",
      content: "删除后该规则不再命中已有 Mock 请求，此操作不可恢复。",
      okText: "删除", okButtonProps: { danger: true }, cancelText: "取消",
      onOk: async () => {
        try {
          await mockBindingApi.deleteForDefinition(pid, r.id);
          message.success("规则已删除");
          await load();
        } catch { /* client 已 toast */ }
      },
    });
  }

  /** 批量删除：后端只给单行 /mock-rules-for-definition/{id}/delete（与行级删除同一接口），
   *  逐条串行、逐条记账——一条 409 不许被裹成「已删除 N 条」。 */
  function batchRemove(): void {
    const targets = rows.filter((r) => sel.selected.includes(r.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: "删除选中的 " + targets.length + " 条 Mock 规则？",
      content: "删除后这些规则不再命中已有 Mock 请求，此操作不可恢复。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets,
            (r) => mockBindingApi.deleteForDefinition(pid, r.id).then(() => undefined),
            (r) => r.id, (r) => r.name);
          announceBatch(res, "已删除");
          sel.clear();
          await load();
        } finally { setBatchBusy(false); }
      },
    });
  }

  // 列抽成变量：「没有删除权限 → 导出所选」要复用同一份列（exportRowsCsv 读 dataIndex）。
  // 列宽按抽屉容器反推（2026-12-10 版式尺实测）：抽屉 70% 页宽（2026-12-11 起 DrawerShell 不再
  // 分档，1440 视口 = 1008）− body padding 20×2 = 内容宽 968。八列定宽合计 882 +
  // 勾选列 72（ui/useRowSelect 的 SELECT_COL_WIDTH）= 954，留 14px 余量防舍入；更窄的视口
  // 由 AdminTable 的保底宽度 + 容器横滚兜住（列不会被压成竖排）。
  // 原来七列定宽 952 + 「名称」不定宽，antd auto 布局把只剩的 8px 全给名称列：格宽 8px，
  // 8 字名竖成 8 行、表头「名称」竖排——sweep 抓到 stacked=1/wrapped=1。加勾选列的宽度
  // 从各列均摊扣下来（名称/匹配/响应/服务/Mock 地址各让一点），长文本仍 word-break:break-all
  // （路径/Mock 地址，adbPlatform.tsx:161 同款先例）：定宽格里的长 URL 只有可断行才不撑破。
  const cols: ColumnsType<BoundRule> = [
    { title: "名称", dataIndex: "name", key: "name", width: 130, render: (v: string) => (
      <Typography.Text className="tp-text-sm" style={{ wordBreak: "break-all" }}>{v}</Typography.Text>
    ) },
    { title: "匹配", key: "m", width: 150, render: (_: unknown, r) => (
      <span>
        <Tag>{r.method}</Tag>
        <Tag>{MATCH_LABEL[r.match_type] ?? r.match_type}</Tag>
        <Typography.Text className="tp-text-sm tp-mono" style={{ wordBreak: "break-all" }}>{r.path}</Typography.Text>
      </span>
    ) },
    { title: "响应", key: "resp", width: 86, render: (_: unknown, r) => (
      <Typography.Text className="tp-text-sm">
        {r.status_code}{r.delay_ms > 0 ? " · 延迟 " + r.delay_ms + "ms" : ""}
      </Typography.Text>
    ) },
    { title: "顺序", dataIndex: "priority", key: "prio", width: 60 },
    { title: "启用", dataIndex: "enabled", key: "enabled", width: 64,
      render: (v: boolean) => v ? <Tag color="green">启用</Tag> : <Tag>停用</Tag> },
    { title: "服务", key: "svc", width: 110, render: (_: unknown, r) => (
      <div>
        <Typography.Text className="tp-text-sm" style={{ wordBreak: "break-all" }}>{r.service_name}</Typography.Text>
        {!r.service_enabled && (
          <div><Typography.Text type="danger" className="tp-text-sm">
            {r.service_name === "（服务已删除）" ? "服务已删除，规则不会命中" : "服务已停用，规则不会命中"}
          </Typography.Text></div>
        )}
      </div>
    ) },
    { title: "Mock 地址", key: "url", width: 186, render: (_: unknown, r) => (
      <Space size={6} wrap>
        <Typography.Text code className="tp-text-sm" style={{ wordBreak: "break-all" }}>{siteOrigin() + r.mock_url}</Typography.Text>
        <Button size="small" data-testid={"apimock-copy-" + r.id} onClick={() => {
          void navigator.clipboard?.writeText(siteOrigin() + r.mock_url);
          message.success("已复制");
        }}>复制</Button>
        {r.match_type !== "exact" && (
          <Typography.Text type="secondary" className="tp-text-sm">示例入口</Typography.Text>
        )}
      </Space>
    ) },
    // MeterSphere 原版 operator-width="170px"：行内圆形图标（执行/编辑/复制/删除）。
    // 映射到我方规则绑定的真实能力：编辑（编辑弹窗）/ 测试（单规则测试）/ 启用·停用 / 删除。
    { title: "操作", key: "ops", width: 170, fixed: "right", render: (_: unknown, r) => {
      const ops: RowOperatorItem[] = [
        ...(canUpdate ? [{
          key: "edit", label: "编辑", icon: <EditOutlined />, tone: "primary" as const,
          testId: "apimock-row-edit", onClick: () => void openEdit(r),
        }] : []),
        // 0127 P0-1：单规则测试（复用 mock-rules/test 端点，看命中与渲染响应）
        {
          key: "test", label: "测试", icon: <PlayCircleOutlined />, tone: "info" as const,
          testId: "apimock-row-test", onClick: () => setTestTarget(r),
        },
        ...(canDisable ? [{
          key: "toggle", label: r.enabled ? "停用" : "启用",
          icon: r.enabled ? <PauseCircleOutlined /> : <PlayCircleOutlined />,
          tone: r.enabled ? "warning" as const : "success" as const,
          testId: "apimock-row-toggle", onClick: () => void toggle(r),
        }] : []),
        ...(canDelete ? [{
          key: "del", label: "删除", icon: <DeleteOutlined />, tone: "danger" as const,
          testId: "apimock-row-del", onClick: () => remove(r),
        }] : []),
      ];
      if (ops.length === 0) {
        return <Typography.Text type="secondary" className="tp-text-sm">—</Typography.Text>;
      }
      return <RowActions testId={"apimock-row-" + r.id} operators={ops} />;
    } },
  ];

  if (!canRead) {
    return (
      <div data-testid="apimock-tab">
        <EmptyState variant="locked" testId="apimock-no-gate"
          title="缺少 mock:mock:read 权限，本接口的 Mock 绑定不可见" />
      </div>
    );
  }

  return (
    <div data-testid="apimock-tab">
      <ListPanel toolbar={(
        <>
          {failed && (
            <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="apimock-degrade"
              message="Mock 规则没取到（本次请求失败）——下面的空列表不代表这个接口没有规则。"
              action={<Button size="small" data-testid="apimock-retry" onClick={() => void load()}>重试</Button>} />
          )}
          <FilterBar actions={(
            <>
              <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
                data-testid="apimock-reload" loading={loading} onClick={() => void load()} /></Tooltip>
              <Typography.Text type="secondary" className="tp-text-sm">
                <a data-testid="apimock-goto-page" onClick={() => nav("/mock")}>去 API Mock 管理</a>
              </Typography.Text>
              {canCreate && (
                <Button size="small" type="primary" icon={<PlusOutlined />} data-testid="apimock-create"
                  onClick={() => setModal({ editing: null })}>新建 Mock 规则</Button>
              )}
            </>
          )}>
            <Space size={8} align="center">
              <Typography.Text strong>绑定本接口的 Mock 规则</Typography.Text>
              <Typography.Text type="secondary" className="tp-text-sm">
                {loading ? "加载中…" : rows.length + " 条 · 命中顺序按优先级降序"}
              </Typography.Text>
            </Space>
          </FilterBar>
        </>
      )}>
        {note ? (
          // 后端在接口不可见时回「空集 + note」（不 403）——note 原样上屏，不翻译成猜测。
          <Alert type="warning" showIcon data-testid="apimock-note" message={note} />
        ) : (
          <>
          {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：见 AdminTable 的 batchMenu。 */}
          {/* 列宽账目见上方 cols 的注释（八列 882 + 勾选 72 = 954，容器 960）。 */}
          <AdminTable<BoundRule> testId="apimock-table" rowKey="id" size="small" loading={loading}
            dataSource={rows}
            batchMenu={rowSelBatch(sel.bulk, canDelete
              ? [{ key: "delete", label: "批量删除", danger: true, testId: "apimock-batch-delete", onClick: batchRemove }]
              // 只读位也有勾选列：给真能用的「导出所选」，不摆点了就 403 的假删除。
              : [{
                key: "export", label: "导出所选", testId: "apimock-batch-export",
                onClick: () => exportRowsCsv(rows.filter((r) => sel.selected.includes(r.id)), cols, "Mock 规则"),
              }], "apimock-batch-bar", batchBusy)}
            rowSelection={sel.rowSelection}
            columns={cols}
            locale={{ emptyText: (
              failed ? (
                // 取失败不画「还没有规则」——那是把请求失败说成查无数据。
                <EmptyState variant="error" testId="apimock-empty-failed" title="Mock 规则没取到"
                  desc="这一屏是空的代表请求失败了，不代表这个接口没有规则。"
                  primary={<Button size="small" data-testid="apimock-empty-retry"
                    onClick={() => void load()}>重试</Button>} />
              ) : canCreate ? (
                <EmptyState variant="first" testId="apimock-empty" title="这个接口还没有绑定 Mock 规则"
                  desc="规则按接口身份绑定（不按方法+路径猜关联），公开地址跟着所属服务走。"
                  primary={<Button size="small" type="primary" data-testid="apimock-empty-create"
                    onClick={() => setModal({ editing: null })}>新建 Mock 规则</Button>} />
              ) : (
                <EmptyState variant="locked" testId="apimock-empty-noperm"
                  title="这个接口还没有绑定 Mock 规则"
                  desc="新建绑定到本接口的规则需要 mock:mock:create 权限。" />
              )
            ) } } />
          </>
        )}
      </ListPanel>

      <BoundRuleModal open={modal !== null} projectId={pid} defId={def.id} services={services}
        editing={modal?.editing ?? null} def={def}
        onClose={() => setModal(null)} onSaved={() => void load()} />
      {testTarget && (
        <MockTestModal open projectId={pid} serviceId={testTarget.service_id}
          title={"测试 Mock 规则「" + testTarget.name + "」"}
          initialMethod={testTarget.method === "ANY" ? "GET" : testTarget.method}
          initialPath={testTarget.path.startsWith("/") ? testTarget.path : "/" + testTarget.path}
          ruleId={testTarget.id} onClose={() => setTestTarget(null)} />
      )}
    </div>
  );
}
