// API Mock 管理（D201）：Mock 服务 + 规则 + 公开地址 + 规则试匹配。
import { useCallback, useEffect, useState } from "react";
import {
  Alert, Button, Input, Modal, Select, Space, Switch, Tag, Tooltip, Typography, message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { PlusOutlined, ReloadOutlined } from "../ui/icons";
import { rowSelBatch } from "../ui/batchMenu";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import { useRowSelect } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import { mockApi, type MockRule, type MockService } from "../api/mock";
import MockExtrasFields, {
  EMPTY_MOCK_EXTRAS, assertExtrasValid, extrasFromRule, type MockExtrasDraft,
} from "../api/MockRuleExtras";
import { siteOrigin } from "../api/systemParams";
import AdminTable from "../ui/AdminTable";
import ListPanel from "../ui/ListPanel";
import { FilterBar } from "../ui/Toolbar";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import type { Option } from "../shared/listToolbar/ListToolbar";
import {
  applyColumnPrefs, emptyFilter, isFilterEmpty,
  type ColumnChoice, type FilterDoc,
} from "../shared/listFilters";
import ModalShell from "../ui/ModalShell";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "ANY"];

// D241：列设置面板（key 与 rules 表的 key 逐字一致；ops 是操作钮，不可隐藏）。
const MOCK_RULE_COL_CHOICES: ColumnChoice[] = [
  { key: "prio", label: "顺序" },
  { key: "name", label: "名称" },
  { key: "m", label: "匹配" },
  { key: "resp", label: "响应" },
  { key: "enabled", label: "启用" },
];

const MATCH_LABEL: Record<string, string> = { exact: "精确", prefix: "前缀", regex: "正则" };

// D357：入站请求匹配条件示例（放常量，避免把裸 JSON 花括号塞进 JSX 文本）。
const MATCH_REQ_EXAMPLE = '{"headers":{"X-Region":"cn"},"params":{"k":"v"}}';

// 高级搜索的候选值：方法与匹配方式复用页面同一份词表（不另抄一份）。
const MOCK_RULE_FILTER_OPTIONS: Record<string, Option[]> = {
  method: METHODS.map((m) => ({ value: m, label: m })),
  match_type: Object.entries(MATCH_LABEL).map(([value, label]) => ({ value, label })),
};

function ServiceModal({ open, projectId, editing, onClose, onSaved }: {
  open: boolean; projectId: string; editing: MockService | null;
  onClose: () => void; onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? ""); setDescription(editing?.description ?? "");
  }, [open, editing]);
  return (
    <ModalShell open={open} onCancel={onClose} centered size="sm"
      title={editing ? "编辑 Mock 服务" : "新建 Mock 服务"} okText="保存" cancelText="取消"
      okButtonProps={{ loading: busy, "data-testid": "mock-service-save" }} onOk={async () => {
        if (!name.trim()) { message.warning("名称必填"); return; }
        setBusy(true);
        try {
          if (editing) await mockApi.updateService(editing.id, { project_id: projectId, name: name.trim(), description });
          else await mockApi.createService({ project_id: projectId, name: name.trim(), description });
          message.success("已保存"); onSaved(); onClose();
        } catch (e) { message.error(e instanceof ApiErr ? e.message : "保存失败"); }
        finally { setBusy(false); }
      }}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <Input data-testid="mock-service-name" placeholder="服务名" value={name} onChange={(e) => setName(e.target.value)} />
        <Input.TextArea rows={2} placeholder="说明" value={description}
          onChange={(e) => setDescription(e.target.value)} />
      </Space>
    </ModalShell>
  );
}

function RuleModal({ open, projectId, serviceId, editing, onClose, onSaved }: {
  open: boolean; projectId: string; serviceId: string; editing: MockRule | null;
  onClose: () => void; onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [method, setMethod] = useState("GET");
  const [path, setPath] = useState("/");
  const [matchType, setMatchType] = useState<"exact" | "prefix" | "regex">("exact");
  const [status, setStatus] = useState(200);
  const [headers, setHeaders] = useState("{}");
  const [body, setBody] = useState("");
  // D357：入站请求匹配条件（JSON 对象 {"headers":{..},"params":{..}}），与上方响应头分开。
  const [matchReq, setMatchReq] = useState("");
  const [delay, setDelay] = useState(0);
  const [priority, setPriority] = useState(0);
  const [enabled, setEnabled] = useState(true);
  const [extras, setExtras] = useState<MockExtrasDraft>(EMPTY_MOCK_EXTRAS);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? ""); setMethod(editing?.method ?? "GET");
    setPath(editing?.path ?? "/"); setMatchType(editing?.match_type ?? "exact");
    setStatus(editing?.status_code ?? 200);
    setHeaders(JSON.stringify(editing?.headers ?? {}, null, 2));
    setBody(editing?.body ?? "");
    setMatchReq(editing?.match_req ? JSON.stringify(editing.match_req, null, 2) : "");
    setDelay(editing?.delay_ms ?? 0);
    setPriority(editing?.priority ?? 0); setEnabled(editing?.enabled ?? true);
    setExtras(extrasFromRule(editing));
    setErr(null);
  }, [open, editing]);

  async function submit(): Promise<void> {
    if (!name.trim() || !path.trim()) { message.warning("名称与路径必填"); return; }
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
    const payload = {
      project_id: projectId, service_id: serviceId, name: name.trim(),
      method, path: path.trim(), match_type: matchType, status_code: status,
      headers: hdr, body, match_req: mreq, delay_ms: delay, priority, enabled,
      ...extraFields,
    };
    try {
      if (editing) await mockApi.updateRule(editing.id, projectId, payload);
      else await mockApi.createRule(payload);
      message.success("已保存"); onSaved(); onClose();
    } catch (e) {
      if (e instanceof ApiErr) setErr(e.message);
    } finally { setBusy(false); }
  }

  return (
    <ModalShell open={open} onCancel={onClose} centered size="lg"
      title={editing ? "编辑 Mock 规则" : "新建 Mock 规则"} okText="保存" cancelText="取消"
      okButtonProps={{ loading: busy, "data-testid": "mock-rule-save" }} onOk={() => void submit()}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <Space size={10} wrap>
          <Input data-testid="mock-rule-name" placeholder="规则名" value={name} style={{ width: 220 }} onChange={(e) => setName(e.target.value)} />
          <Select value={method} style={{ width: 100 }} onChange={setMethod}
            options={METHODS.map((m) => ({ value: m, label: m }))} />
          <Select value={matchType} style={{ width: 110 }} onChange={(v) => setMatchType(v as typeof matchType)}
            options={[{ value: "exact", label: "精确" }, { value: "prefix", label: "前缀" },
              { value: "regex", label: "正则" }]} />
          <Switch checked={enabled} onChange={setEnabled} />
        </Space>
        <Input placeholder="路径（精确/前缀以 / 开头；正则任意）" value={path}
          onChange={(e) => setPath(e.target.value)} />
        <div>
          <Typography.Text strong>请求匹配条件（JSON 对象，可选）</Typography.Text>
          <Typography.Text type="secondary" className="tp-text-sm">
            按入站请求头/query 参数分流，形如 {MATCH_REQ_EXAMPLE}；留空则只看方法+路径。
          </Typography.Text>
          <Input.TextArea rows={2} value={matchReq} data-testid="mock-rule-match-req"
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
        <MockExtrasFields draft={extras} onChange={setExtras} projectId={projectId} />
        {err && <Alert type="error" showIcon message={err} />}
      </Space>
    </ModalShell>
  );
}

function MockWorkbench() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canEdit = can(perms, "mock:mock:create") && can(perms, "mock:mock:update");
  const canDelete = can(perms, "mock:mock:delete");

  const [services, setServices] = useState<MockService[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [rules, setRules] = useState<MockRule[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [svcModal, setSvcModal] = useState<{ editing: MockService | null } | null>(null);
  const [ruleModal, setRuleModal] = useState<{ editing: MockRule | null } | null>(null);
  const [testMethod, setTestMethod] = useState("GET");
  const [testPath, setTestPath] = useState("/");
  const [testReq, setTestReq] = useState("");
  const [testResult, setTestResult] = useState<string | null>(null);
  // D241：规则表的高级搜索条件组 + 列设置（三件套铺到 Mock 规则列表）。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs("mock_rule", MOCK_RULE_COL_CHOICES.map((c) => c.key));
  // 勾选列全站统一（2026-12-11）：本页两张表各持一份选择状态——共用一份时「删服务」的
  // 勾选会把规则表一起点亮，两处行集根本不是一回事。规则表的选择跟着服务与筛选走
  // （换服务 = 换整张规则表），切页不涉及（两张表都不分页）。
  const svcSel = useRowSelect<MockService>({
    rows: services, getId: (r) => r.id, testIdPrefix: "mock-service", resetKey: pid,
  });
  const ruleSel = useRowSelect<MockRule>({
    rows: rules, getId: (r) => r.id, testIdPrefix: "mock-rule",
    resetKey: pid + "|" + (selected ?? "") + "|" + JSON.stringify(advFilter),
  });
  const [svcBatchBusy, setSvcBatchBusy] = useState(false);
  const [ruleBatchBusy, setRuleBatchBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const r = await mockApi.services(pid);
      setServices(r.items);
      const sid = selected && r.items.some((s) => s.id === selected) ? selected : r.items[0]?.id ?? null;
      setSelected(sid);
      // 空条件不拼 filter（与其余列表页同一把尺）；条件在服务作用域内由后端 WHERE 筛。
      setRules(sid
        ? (await mockApi.rules(pid, sid,
            isFilterEmpty(advFilter) ? undefined : JSON.stringify(advFilter))).items
        : []);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "Mock 加载失败");
    } finally { setLoading(false); }
  }, [pid, selected, advFilter]);
  useEffect(() => { void load(); }, [load]);

  const current = services.find((s) => s.id === selected) ?? null;
  const mockUrl = current ? siteOrigin() + current.mock_base : "";

  /** 批量删除服务：后端只有单行 /mock-services/{id}/delete，按勾选顺序串行发并逐条记账。 */
  function batchRemoveServices(): void {
    const targets = services.filter((s) => svcSel.selected.includes(s.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: "删除选中的 " + targets.length + " 个 Mock 服务？",
      content: "服务连带它下面的规则一起删除，公开入口立即失效，此操作不可恢复。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setSvcBatchBusy(true);
        try {
          const res = await runEach(targets,
            (s) => mockApi.deleteService(pid, s.id).then(() => undefined),
            (s) => s.id, (s) => s.name);
          announceBatch(res, "已删除");
          svcSel.clear();
          await load();
        } finally { setSvcBatchBusy(false); }
      },
    });
  }

  /** 批量删除规则：同批逐条走单行 /mock-rules/{id}/delete，失败逐条记账不假装整批成功。 */
  function batchRemoveRules(): void {
    const targets = rules.filter((r) => ruleSel.selected.includes(r.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: "删除选中的 " + targets.length + " 条规则？",
      content: "删除后这些规则不再命中已有 Mock 请求，此操作不可恢复。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setRuleBatchBusy(true);
        try {
          const res = await runEach(targets,
            (r) => mockApi.deleteRule(pid, r.id).then(() => undefined),
            (r) => r.id, (r) => r.name + " " + r.method + " " + r.path);
          announceBatch(res, "已删除");
          ruleSel.clear();
          await load();
        } finally { setRuleBatchBusy(false); }
      },
    });
  }

  // 两张表的列抽成变量：「没有删除权限 → 导出所选」要复用同一份列（exportRowsCsv 读 dataIndex）。
  const svcCols: ColumnsType<MockService> = [
    { title: "名称", dataIndex: "name" },
    { title: "规则数", dataIndex: "rule_count", width: 80 },
    { title: "启停", dataIndex: "enabled", width: 80, render: (v: boolean) => v
      ? <Tag color="green">启用</Tag> : <Tag>停用</Tag> },
    { title: "公开地址", key: "url", render: (_, r) => (
      <Space size={6}>
        <Typography.Text code className="tp-text-sm">{r.mock_base}</Typography.Text>
        <Button size="small" onClick={(e) => {
          e.stopPropagation();
          void navigator.clipboard?.writeText(siteOrigin() + r.mock_base);
          message.success("已复制");
        }}>复制</Button>
      </Space>) },
    // 行操作两目标（2026-12-03 规范 §3.1）：编辑留主位，启停与删除进 ⋯。
    // 删除不可逆（服务连带它的规则一起没），置底 + 分隔线，不再与编辑并排；
    // 启停原本是行内一枚 Switch，按行状态改文案（停用 ⇄ 启用），走的是同一条 update。
    { title: "", key: "ops", width: 96, fixed: "right",
      // 整行的 onClick 是「选中这个服务」，操作列里的点击不许顺它冒泡（会误切服务）。
      onCell: () => ({ onClick: (e: React.MouseEvent) => e.stopPropagation() }),
      render: (_, r) => {
        if (!canEdit && !canDelete) return null;
        const toggle = async (): Promise<void> => {
          await mockApi.updateService(r.id, { project_id: pid, enabled: !r.enabled });
          await load();
        };
        const del = async (): Promise<void> => {
          await mockApi.deleteService(pid, r.id);
          message.success("已删除");
          await load();
        };
        return (
          <RowActions testId="mock-svc-row-actions"
            primary={canEdit
              ? { label: "编辑", testId: "mock-svc-edit", onClick: () => setSvcModal({ editing: r }) }
              : undefined}
            items={[
              ...(canEdit ? [{
                key: "toggle", label: r.enabled ? "停用" : "启用", testId: "mock-svc-toggle",
                onClick: () => void toggle(),
              }] : []),
              ...(canDelete ? [{
                key: "del", label: "删除服务", danger: true, separatorBefore: true,
                testId: "mock-svc-del", onClick: () => void del(),
              }] : []),
            ]} />
        );
      } },
  ];

  const ruleBase: ColumnsType<MockRule> = [
    { title: "顺序", key: "prio", width: 70,
      render: (_: unknown, r: MockRule) => r.priority },
    { title: "名称", dataIndex: "name" },
    { title: "匹配", key: "m", render: (_: unknown, r: MockRule) => (
      <Space size={6}><Tag>{r.method}</Tag><Tag>{MATCH_LABEL[r.match_type]}</Tag>
        <Typography.Text code>{r.path}</Typography.Text></Space>) },
    { title: "响应", key: "resp", width: 160, render: (_: unknown, r: MockRule) => (
      <Space size={6}><Tag>{r.status_code}</Tag>{r.delay_ms > 0 && <Tag>{r.delay_ms}ms</Tag>}</Space>) },
    { title: "启用", dataIndex: "enabled", width: 80, render: (v: boolean) => v
      ? <Tag color="green">启用</Tag> : <Tag>停用</Tag> },
    // 行操作两目标（§3.1）：编辑是主操作，删除进 ⋯ 并置底 + 分隔线。
    // 无编辑位时整格留空（原来也是「canEdit 才画钮」，不摆禁用按钮）。
    { title: "", key: "ops", width: 96, fixed: "right",
      render: (_: unknown, r: MockRule) => {
        if (!canEdit) return null;
        const del = async (): Promise<void> => {
          await mockApi.deleteRule(pid, r.id);
          message.success("已删除");
          await load();
        };
        return (
          <RowActions testId="mock-rule-row-actions"
            primary={{ label: "编辑", testId: "mock-rule-edit",
              onClick: () => setRuleModal({ editing: r }) }}
            items={canDelete ? [{
              key: "del", label: "删除规则", danger: true, separatorBefore: true,
              testId: "mock-rule-del", onClick: () => void del(),
            }] : []} />
        );
      } },
  ];
  const ruleCols = applyColumnPrefs(ruleBase, colPref);

  return (
    /* 版式与接口管理页同一套（2026-11-26 统一）：**两张面板卡**，各自「工具栏在卡内 / 内容 /
       卡底」。此前是三种容器并存：标题+按钮浮在页面底色上、两张表裸铺、试匹配单独一张卡。 */
    <div className="tp-fill tp-fill-body">
      {/* ① 服务：按内容高（最多 320 再内部滚）——它不是正文，是选中规则的入口。
          卡头只有一行：左边说这是什么（含服务数），右边刷新 + 新建服务。 */}
      <ListPanel className="tp-listpanel--services" toolbar={(
        <FilterBar actions={(
          <>
            <Tooltip title="刷新"><Button size="small" icon={<ReloadOutlined />} aria-label="刷新"
              data-testid="mock-svc-reload" onClick={() => void load()} /></Tooltip>
            {canEdit && <Button size="small" type="primary" icon={<PlusOutlined />} data-testid="mock-service-new"
              onClick={() => setSvcModal({ editing: null })}>新建服务</Button>}
          </>
        )}>
          <Space size={8} align="center">
            <Typography.Text strong>Mock 服务</Typography.Text>
            <Typography.Text type="secondary" className="tp-text-sm">
              {loading ? "加载中…" : services.length + " 个 · 选一个看它的规则"}
            </Typography.Text>
          </Space>
        </FilterBar>
      )}>
        {/* 批量入口已收进行首竖排 ⋮ 的菜单（2026-12-11）：见 AdminTable 的 batchMenu。 */}
        <div className="tp-panel-scroll">
        {err && <Alert type="error" showIcon message={err} style={{ margin: "0 12px 12px" }} />}
        <AdminTable<MockService> rowKey="id" size="small" pagination={false} dataSource={services}
          batchMenu={rowSelBatch(svcSel.bulk, canDelete
            ? [{ key: "delete", label: "批量删除服务", danger: true, testId: "mock-service-batch-delete", onClick: batchRemoveServices }]
            // 没有删除位的人也有勾选列：给一个真能用的动作（导出所选），
            // 而不是一枚点了就 403 的假「删除」。
            : [{
              key: "export", label: "导出所选", testId: "mock-service-batch-export",
              onClick: () => exportRowsCsv(services.filter((s) => svcSel.selected.includes(s.id)), svcCols, "Mock 服务"),
            }], "mock-service-batch-bar", svcBatchBusy)}
          rowSelection={svcSel.rowSelection}
          // 空态走 EmptyState（以前是一句裸字符串，antd 拿默认「暂无数据」的 Empty 画它——
          // 首屏没数据与「你还没建服务」在语气上是一回事，但样式要和其余列表同套）。
          // D417（规范 §8）：空态自带主行动。服务表恒是 `first`——advFilter 只作用于规则
          // 表（load 只把 filter 传给 rules），服务永远没被筛过，这里挂「清除筛选」是假门。
          locale={{ emptyText: (
            <EmptyState compact variant="first" title="还没有 Mock 服务"
              primary={canEdit ? (
                <Button size="small" type="primary" icon={<PlusOutlined />}
                  data-testid="mock-service-new-empty"
                  onClick={() => setSvcModal({ editing: null })}>新建服务</Button>
              ) : undefined} />
          ) }}
          onRow={(r) => ({ onClick: (e: React.MouseEvent<HTMLElement>) => {
            // 勾选框也在行内：点勾选只改勾选，不许顺带把「当前服务」切走（会连规则表一起换）。
            if ((e.target as HTMLElement).closest(".ant-table-selection-column")) return;
            setSelected(r.id);
          } })}
          rowClassName={(r) => r.id === selected ? "ant-table-row-selected" : ""}
          columns={svcCols} />
        </div>
      </ListPanel>

      {!current && (
        /* 没选中服务：也给一张吃满剩余高度的卡，页面不会只剩上半截 + 一片空白 */
        <ListPanel>
          <div className="tp-empty-fill">
            {/* D417：一个服务都没有时，这句「先新建一个」指的就是空态自己挂的钮——
                复用工具栏 mock-service-new 的同一个门（canEdit）与同一个入口
                （setSvcModal editing:null），不再让人抬头去找右上角。
                有服务却没选中：那不是空态也不是筛选（advFilter 只喂规则表，裁定 G
                同源），「选一个 Mock 服务」是点行指引，行就在左边，不挂钮。 */}
            <EmptyState compact variant={services.length ? "filtered" : "first"}
              title={services.length ? "选一个 Mock 服务，查看并配置它的规则" : "还没有 Mock 服务"}
              primary={!services.length && canEdit ? (
                <Button size="small" type="primary" icon={<PlusOutlined />}
                  data-testid="mock-svc-pick-new"
                  onClick={() => setSvcModal({ editing: null })}>新建服务</Button>
              ) : undefined} />
          </div>
        </ListPanel>
      )}

      {current && (
        /* ② 规则：这张才是正文，吃剩余高度。卡头一行「规则 · 服务名」说清在给谁配规则，
           下一行才是工具栏（视图/高级搜索/列设置 + 新建规则）。试匹配与公开地址进卡底。 */
        <ListPanel toolbar={(<>
          <div className="tp-panel-heading">
            <Typography.Text strong>规则</Typography.Text>
            <Typography.Text type="secondary" className="tp-text-sm">· {current.name}</Typography.Text>
          </div>
          <ListToolbar projectId={pid} viewType="mock_rule"
            filter={advFilter} onFilterChange={setAdvFilter}
            quickSearch
            allColumns={MOCK_RULE_COL_CHOICES} columnPref={colPref} onColumnPrefChange={setColPref}
            valueOptions={MOCK_RULE_FILTER_OPTIONS}
            canSaveView={can(perms, "search:view:create")}
            canDeleteView={can(perms, "search:view:delete")}
            extra={canEdit ? (
              <Button size="small" type="primary" icon={<PlusOutlined />} data-testid="mock-rule-new"
                onClick={() => setRuleModal({ editing: null })}>新建规则</Button>
            ) : undefined} />
        </>)}>
          <AdminTable<MockRule> rowKey="id" size="small" pagination={false} dataSource={rules}
            batchMenu={rowSelBatch(ruleSel.bulk, canDelete
              ? [{ key: "delete", label: "批量删除规则", danger: true, testId: "mock-rule-batch-delete", onClick: batchRemoveRules }]
              : [{
                key: "export", label: "导出所选", testId: "mock-rule-batch-export",
                onClick: () => exportRowsCsv(rules.filter((r) => ruleSel.selected.includes(r.id)), ruleCols, "Mock 规则"),
              }], "mock-rule-batch-bar", ruleBatchBusy)}
            rowSelection={ruleSel.rowSelection}
            // 空态两档（§6.5）：真的没有规则 ⇄ 被高级搜索筛空——此前是两条裸文案，画出来
            // 都是 antd 默认的同一个 Empty，读的人分不清该建规则还是该清条件。
            locale={{ emptyText: (
              // 空态两档（§6.5）：真的没有规则 ⇄ 被高级搜索筛空——此前是两条裸文案，画出来
              // 都是 antd 默认的同一个 Empty，读的人分不清该建规则还是该清条件。
              // D417：两档各自配一枚真把手（清条件 / 新建规则），新建复用工具栏同一个 handler。
              <EmptyState compact variant={isFilterEmpty(advFilter) ? "first" : "filtered"}
                title={isFilterEmpty(advFilter) ? "还没有规则" : "没有符合筛选条件的规则"}
                primary={isFilterEmpty(advFilter)
                  ? (canEdit ? (
                    <Button size="small" type="primary" icon={<PlusOutlined />}
                      data-testid="mock-rule-new-empty"
                      onClick={() => setRuleModal({ editing: null })}>新建规则</Button>
                  ) : undefined)
                  : (
                    <Button size="small" data-testid="mock-rule-empty-clear"
                      onClick={() => setAdvFilter(emptyFilter())}>清除筛选</Button>
                  )} />
            ) }}
            columns={ruleCols} />
          {/* 卡底：试匹配（左）+ 公开地址（下）——它是「验一下这条规则能不能命中」的工具，
              不是第二条工具栏，所以不进卡头。 */}
          <div className="tp-panel-foot">
            <Space wrap>
              <Typography.Text strong>试匹配</Typography.Text>
              <Select value={testMethod} style={{ width: 100 }} onChange={setTestMethod}
                options={METHODS.map((m) => ({ value: m, label: m }))} />
              <Input value={testPath} style={{ width: 260 }} onChange={(e) => setTestPath(e.target.value)} />
              <Input value={testReq} style={{ width: 220 }}
                placeholder='入站条件，如 {"headers":{"X":"1"}}'
                data-testid="mock-test-req"
                onChange={(e) => setTestReq(e.target.value)} />
              <Button onClick={async () => {
                let req: { req_headers?: Record<string, string>; req_params?: Record<string, string>;
                           req_rest?: Record<string, string>; req_body?: string } | undefined;
                if (testReq.trim()) {
                  let parsed: { headers?: Record<string, string>; params?: Record<string, string>;
                               rest?: Record<string, string>; body?: unknown };
                  try { parsed = JSON.parse(testReq) as typeof parsed; }
                  catch { setTestResult("入站条件必须是合法 JSON 对象"); return; }
                  req = {
                    req_headers: parsed.headers, req_params: parsed.params, req_rest: parsed.rest,
                    ...(parsed.body !== undefined
                      ? { req_body: typeof parsed.body === "string" ? parsed.body : JSON.stringify(parsed.body) }
                      : {}),
                  };
                }
                try {
                  const r = await mockApi.testRule(pid, current.id, testMethod, testPath, req);
                  const rendered = r.response
                    ? " → " + r.response.status_code + " " + (r.response.body ?? "").slice(0, 120)
                    : "";
                  setTestResult(r.matched
                    ? "命中规则：" + (r.rule?.name ?? "") + " → " + r.rule?.status_code + rendered
                    : "没有命中任何规则（公开入口会回 404）");
                } catch (e) { setTestResult(e instanceof ApiErr ? e.message : "测试失败"); }
              }}>测试</Button>
              {testResult && <Typography.Text type="secondary">{testResult}</Typography.Text>}
            </Space>
            <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ margin: "8px 0 0" }}>
              公开地址：<Typography.Text code>{mockUrl}</Typography.Text>（外部调用不鉴权；服务停用即 404）
            </Typography.Paragraph>
          </div>
        </ListPanel>
      )}

      <ServiceModal open={svcModal !== null} projectId={pid} editing={svcModal?.editing ?? null}
        onClose={() => setSvcModal(null)} onSaved={() => void load()} />
      <RuleModal open={ruleModal !== null} projectId={pid} serviceId={selected ?? ""}
        editing={ruleModal?.editing ?? null}
        onClose={() => setRuleModal(null)} onSaved={() => void load()} />
    </div>
  );
}

export default function MockPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-mock" className="tp-fill-stack">
      <PageHead title="API Mock" desc="Mock 服务与规则；公开入口 `/mock/{serviceId}/...` 不鉴权。" />
      <ProjectGate>{project ? <MockWorkbench /> : null}</ProjectGate>
    </div>
  );
}
