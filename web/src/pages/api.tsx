// 接口管理（§11.4）：左模块树 + 右列表 + 全屏编辑器 + 详情抽屉 + 实时调试。
// 行「最近结果」来自 GET /runs?subject_id=&size=1（后端保证最新在前）；搜索与子树过滤在前端，1A 不做服务端检索。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Button, Card, Col, Drawer, Empty, Input, Modal, Row, Select, Space, Switch, Table, Tag,
  Tooltip, Typography, message,
} from "antd";
import { DeleteOutlined, EditOutlined, PlusOutlined, ReloadOutlined, UndoOutlined } from "@ant-design/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { get, patch, post } from "../api/client";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import ModuleTree from "../api/ModuleTree";
import type { ModNode } from "../api/ModuleTree";
import RequestEditor, { fromDraft, toDraft } from "../api/RequestEditor";
import type { Draft } from "../api/RequestEditor";
import DebugPanel from "../api/DebugPanel";
import type { DebugResult } from "../api/DebugPanel";
import CaseList from "../api/CaseList";
import EnvSelect from "../api/EnvPanel";
import { cleanRequest, varRefs } from "../api/req";
import type { ApiDef, Page, RunRow } from "../api/api";

const METHOD_COLOR: Record<string, string> = {
  GET: "green", POST: "blue", PUT: "orange", DELETE: "red", PATCH: "purple",
};
const STATUS_TAG: Record<string, { color: string; label: string }> = {
  draft: { color: "orange", label: "草稿" },
  complete: { color: "green", label: "完整" },
  recycled: { color: "default", label: "回收站" },
};
const TRIGGER_LABEL: Record<string, string> = {
  debug: "✎调试", agent: "✦Agent", case: "▶用例", manual: "▶手动", schedule: "▶定时",
};

interface Badge { status: string; code: number | null; elapsed: number | null; trigger: string }

/** 模块树摊平成下拉选项（缩进表层级）。 */
function flatten(nodes: ModNode[], depth = 0): { value: string; label: string }[] {
  return nodes.flatMap((n) => [
    { value: n.id, label: "\u3000".repeat(depth) + n.name },
    ...flatten(n.children, depth + 1),
  ]);
}

/** 选中模块的子树 id 集合（含自身）；找不到返回 null（视为不过滤）。 */
function subtreeIds(nodes: ModNode[], id: string): Set<string> | null {
  const walk = (n: ModNode): Set<string> | null => {
    if (n.id === id) {
      const s = new Set<string>([n.id]);
      for (const c of n.children) for (const x of walk(c) ?? []) s.add(x);
      return s;
    }
    for (const c of n.children) { const r = walk(c); if (r) return r; }
    return null;
  };
  for (const n of nodes) { const r = walk(n); if (r) return r; }
  return null;
}

function BadgeCell({ b }: { b: Badge | undefined }) {
  if (!b || b.status === "none") {
    return <Typography.Text type="secondary" style={{ fontSize: 12 }}>未运行</Typography.Text>;
  }
  const color = b.status === "passed" ? "green" : b.status === "failed" ? "orange" : "default";
  return (
    <Tooltip title={(TRIGGER_LABEL[b.trigger] ?? b.trigger)
      + (b.elapsed != null ? " · " + b.elapsed + "ms" : "")}
    >
      <Tag data-testid="run-badge" color={color}>
        {b.status === "error" ? "请求失败" : b.code ?? b.status}
      </Tag>
    </Tooltip>
  );
}

function ApiWorkbench() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "api:def:create");
  const canUpdate = can(perms, "api:def:update");
  const canDelete = can(perms, "api:def:delete");
  const canDebug = can(perms, "api:debug:run");

  const [defs, setDefs] = useState<ApiDef[]>([]);
  const [tree, setTree] = useState<ModNode[]>([]);
  const [recycledTree, setRecycledTree] = useState<ModNode[]>([]);
  const [inRecycled, setInRecycled] = useState(false);
  const [moduleId, setModuleId] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(false);
  const [envId, setEnvId] = useState<string | null>(null);
  const [badges, setBadges] = useState<Record<string, Badge>>({});
  const [seq, setSeq] = useState(0); // 每次 load 自增：徽标 effect 靠它重跑（ids 不变时也要刷新）

  const [editing, setEditing] = useState<ApiDef | "new" | null>(null);
  const [draft, setDraft] = useState<Draft>(() => toDraft(null));
  const [form, setForm] = useState({ name: "", path: "", module_id: null as string | null, project_public: true });
  const [saving, setSaving] = useState(false);
  const [debugging, setDebugging] = useState(false);
  const [result, setResult] = useState<DebugResult | null>(null);
  const [detail, setDetail] = useState<ApiDef | null>(null);
  // 彻底删除（§11.4.18）：不可逆，必须手输接口名才放行
  const [purge, setPurge] = useState<{ id: string; name: string } | null>(null);
  const [purgeName, setPurgeName] = useState("");
  const [purging, setPurging] = useState(false);

  // Ctrl+K 直达（T22）：#/api?def=<id>[&tab=case] 打开对应详情抽屉；
  // 只认一次（首帧 defs 到位后消费），之后用户手动关抽屉不会被查询串「复活」。
  const [sp] = useSearchParams();
  const deepRef = useRef({ consumed: false });
  useEffect(() => {
    if (deepRef.current.consumed) return;
    const target = sp.get("def");
    if (!target || defs.length === 0) return;
    deepRef.current.consumed = true;
    const hit = defs.find((d) => d.id === target);
    if (hit) {
      setDetail(hit);
      if (sp.get("tab") === "case") setDeepCase(true);
    }
  }, [sp, defs]);
  const [deepCase, setDeepCase] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [t, d] = await Promise.all([
        get<{ tree: ModNode[]; recycled: ModNode[] }>(
          "/api-modules?project_id=" + encodeURIComponent(pid) + "&include_recycled=true", { silent: true }),
        get<Page<ApiDef>>("/api-definitions?project_id=" + encodeURIComponent(pid)
          + (inRecycled ? "&recycled=true" : "") + "&size=200", { silent: true }),
      ]);
      setTree(t.tree); setRecycledTree(t.recycled); setDefs(d.items);
      setSeq((s) => s + 1);
    } catch { /* toast 已在 client 里弹 */ } finally { setLoading(false); }
  }, [pid, inRecycled]);

  useEffect(() => { void load(); }, [load]);

  // 子树 + 关键词过滤都在本地：1A 单项目接口量在数百级，服务端检索留给 1B
  const visible = useMemo(() => {
    const sub = moduleId ? subtreeIds(inRecycled ? recycledTree : tree, moduleId) : null;
    const kw = q.trim().toLowerCase();
    return defs.filter((d) => (!sub || sub.has(d.module_id ?? "__none")))
      .filter((d) => !kw || d.name.toLowerCase().includes(kw) || d.path.toLowerCase().includes(kw));
  }, [defs, tree, recycledTree, moduleId, q, inRecycled]);

  // 行徽标：逐行懒加载最近一次运行（≤200 行可接受，1B 换批量接口）
  const visibleIds = useMemo(() => visible.map((d) => d.id).join(","), [visible]);
  useEffect(() => {
    const ids = visibleIds ? visibleIds.split(",") : [];
    if (!ids.length) return;
    let cancelled = false;
    void (async () => {
      for (const id of ids) {
        if (cancelled) return;
        try {
          const r = await get<Page<RunRow>>("/runs?project_id=" + encodeURIComponent(pid)
            + "&subject_id=" + encodeURIComponent(id) + "&size=1", { silent: true });
          if (cancelled) return;
          const last = r.items[0];
          setBadges((prev) => ({ ...prev, [id]: last
            ? { status: last.status, code: last.status_code, elapsed: last.elapsed_ms, trigger: last.trigger }
            : { status: "none", code: null, elapsed: null, trigger: "" } }));
        } catch { /* 无权限或无记录：徽标留白 */ }
      }
    })();
    return () => { cancelled = true; };
  }, [visibleIds, pid, seq]);

  const moduleName = useMemo(() => {
    const map = new Map<string, string>();
    const walk = (ns: ModNode[]) => ns.forEach((n) => { map.set(n.id, n.name); walk(n.children); });
    walk(tree); walk(recycledTree);
    return map;
  }, [tree, recycledTree]);

  function openEditor(target: ApiDef | "new") {
    setEditing(target); setResult(null);
    if (target === "new") {
      setDraft(toDraft(null));
      setForm({ name: "", path: "", module_id: moduleId, project_public: true });
    } else {
      setDraft(toDraft(target.request));
      setForm({
        name: target.name, path: target.path, module_id: target.module_id,
        project_public: target.project_public,
      });
    }
  }

  async function save(): Promise<void> {
    const name = form.name.trim();
    const pathv = form.path.trim();
    if (!name || !pathv) { message.warning("接口名与路径必填"); return; }
    setSaving(true);
    try {
      const req = fromDraft(draft);
      if (editing === "new") {
        await post<ApiDef>("/api-definitions", {
          project_id: pid, name, method: req.method, path: pathv, request: req,
          module_id: form.module_id, project_public: form.project_public,
        });
        message.success("接口已创建");
      } else if (editing) {
        const out = await patch<ApiDef>("/api-definitions/" + editing.id, {
          project_id: pid, name, path: pathv, request: req,
          module_id: form.module_id, version: editing.version,
        });
        message.success("已保存 v" + out.version);
      } else {
        return;
      }
      setEditing(null);
      await load();
    } catch { /* toast */ } finally { setSaving(false); }
  }

  async function debugDraft(): Promise<void> {
    setDebugging(true);
    try {
      const editingId = editing && editing !== "new" ? editing.id : null;
      const r = await post<DebugResult>("/api-debug", {
        project_id: pid, request: cleanRequest(fromDraft(draft)), env_id: envId,
        // 编辑既有接口时跑的是未保存草稿：记录仍挂在接口名下，列表徽标才会亮
        ...(editingId ? { subject_definition_id: editingId } : {}),
      });
      setResult(r);
      await load();
    } catch { /* toast */ } finally { setDebugging(false); }
  }

  function removeDef(d: ApiDef) {
    Modal.confirm({
      title: "接口放入回收站？",
      content: "「" + d.name + "」的用例不会删，跟着接口一起进回收站；恢复后原样回归。",
      okText: "放入回收站", okButtonProps: { danger: true }, cancelText: "取消",
      onOk: async () => {
        try {
          await post("/api-definitions/" + d.id + "/delete", { project_id: pid });
          message.success("已放入回收站");
          if (detail?.id === d.id) setDetail(null);
          await load();
        } catch { /* toast */ }
      },
    });
  }

  async function restoreDef(d: ApiDef): Promise<void> {
    try {
      await post("/api-definitions/" + d.id + "/restore", { project_id: pid });
      message.success("已恢复");
      await load();
    } catch { /* toast */ }
  }

  async function purgeDef(): Promise<void> {
    if (!purge) return;
    setPurging(true);
    try {
      await post("/api-definitions/" + purge.id + "/purge", { project_id: pid, confirm_name: purge.name });
      message.success("已彻底删除，接口名可以重新使用");
      setPurge(null); setPurgeName("");
      await load();
    } catch { /* toast 已在 client 里弹；保持弹窗打开，让用户改名字重试或放弃 */ } finally {
      setPurging(false);
    }
  }

  const refs = varRefs(fromDraft(draft));

  return (
    <Row gutter={16}>
      <Col flex="208px">
        <Card size="small">
          <ModuleTree
            projectId={pid} tree={tree} recycled={recycledTree}
            inRecycled={inRecycled} onToggleRecycled={setInRecycled}
            selected={moduleId} onSelect={setModuleId}
            onChanged={() => void load()}
            canManage={canDelete} canCreate={canCreate}
          />
        </Card>
      </Col>
      <Col flex="auto" style={{ minWidth: 0 }}>
        <Space style={{ marginBottom: 12 }} wrap>
          <Input.Search data-testid="api-search" allowClear style={{ width: 240 }}
            placeholder="搜索接口名或路径" value={q} onChange={(e) => setQ(e.target.value)} />
          <EnvSelect projectId={pid} value={envId} onChange={setEnvId}
            canManage={can(perms, "env:config:update")} canCreate={can(perms, "env:config:create")} />
          <Button icon={<ReloadOutlined />} data-testid="api-reload" onClick={() => void load()}>刷新</Button>
          {canCreate && !inRecycled && (
            <Button type="primary" icon={<PlusOutlined />} data-testid="api-new"
              onClick={() => openEditor("new")}>新建接口</Button>
          )}
        </Space>
        <Table<ApiDef>
          size="middle" rowKey="id" loading={loading} dataSource={visible}
          locale={{ emptyText: (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={inRecycled ? "回收站是空的"
                : defs.length ? "没有匹配的接口，换个关键词试试"
                  : moduleId ? "该模块下还没有接口" : "还没有接口，点右上角新建"} />
          ) }}
          columns={[
            { title: "接口", dataIndex: "name", render: (v: string, r) => (
              <Space direction="vertical" size={0}>
                <a data-testid="api-row" onClick={() => setDetail(r)}>{v}</a>
                <Typography.Text type="secondary" className="tp-mono" style={{ fontSize: 12 }}>
                  {r.path}
                </Typography.Text>
              </Space>
            ) },
            { title: "方法", dataIndex: "method", width: 96, render: (v: string) => (
              <Tag data-testid="api-method" color={METHOD_COLOR[v] ?? "default"}>{v}</Tag>) },
            { title: "模块", key: "mod", width: 128, render: (_, r) => (
              r.module_id ? <Tag>{moduleName.get(r.module_id) ?? "已回收模块"}</Tag>
                : <Typography.Text type="secondary">—</Typography.Text>) },
            { title: "状态", dataIndex: "status", width: 88, render: (v: string) => {
                const t = STATUS_TAG[v] ?? { color: "default", label: v };
                return <Tag data-testid="api-status" color={t.color}>{t.label}</Tag>;
              } },
            { title: "最近结果", key: "badge", width: 108, render: (_, r) => <BadgeCell b={badges[r.id]} /> },
            { title: "", key: "ops", width: 208, render: (_, r) => (
              inRecycled
                ? (
                  <Space size={4}>
                    {canUpdate && (
                      <Button size="small" icon={<UndoOutlined />} data-testid="api-restore"
                        onClick={() => void restoreDef(r)}>恢复</Button>
                    )}
                    {canDelete && (
                      <Button size="small" danger data-testid="api-purge" onClick={() => setPurge({ id: r.id, name: r.name })}>
                        彻底删除
                      </Button>
                    )}
                  </Space>
                )
                : (
                  <Space size={4}>
                    <Button size="small" data-testid="api-detail" onClick={() => setDetail(r)}>详情</Button>
                    {canDelete && (
                      <Tooltip title="放入回收站">
                        <Button size="small" danger type="text" icon={<DeleteOutlined />}
                          data-testid="api-delete" aria-label={"删除-" + r.name} onClick={() => removeDef(r)} />
                      </Tooltip>
                    )}
                  </Space>
                )
            ) },
          ]}
        />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          共 {visible.length} 条{moduleId ? "（含子模块）" : ""}{inRecycled ? " · 回收站视图" : ""}
        </Typography.Text>
      </Col>

      {/* 全屏编辑器：左基本信息 360 + 右请求编辑器 + 下方调试面板（§11.4.2） */}
      <Drawer
        open={editing !== null} onClose={() => setEditing(null)} width="100%" destroyOnHidden
        title={editing === "new" ? "新建接口" : editing ? "编辑接口 · v" + editing.version : "编辑接口"}
        extra={(
          <Space>
            {canDebug && (
              <Button data-testid="api-debug" loading={debugging} onClick={() => void debugDraft()}>调试</Button>
            )}
            <Button type="primary" data-testid="api-save" loading={saving}
              disabled={!canCreate && !canUpdate} onClick={() => void save()}>保存</Button>
          </Space>
        )}
      >
        <Row gutter={16}>
          <Col flex="360px">
            <Space direction="vertical" style={{ width: "100%" }} size={12}>
              <div>
                <Typography.Text type="secondary">接口名</Typography.Text>
                <Input data-testid="def-name" maxLength={200} value={form.name} placeholder="如：查询订单"
                  onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </div>
              <div>
                <Typography.Text type="secondary">路径（展示用，实际执行用右侧 URL）</Typography.Text>
                <Input data-testid="def-path" maxLength={500} className="tp-mono" value={form.path}
                  placeholder="/order/{id}" onChange={(e) => setForm({ ...form, path: e.target.value })} />
              </div>
              <div>
                <Typography.Text type="secondary">所属模块</Typography.Text>
                <Select allowClear data-testid="def-module" style={{ width: "100%" }}
                  value={form.module_id ?? undefined} placeholder="未分类"
                  options={flatten(tree)} onChange={(v) => setForm({ ...form, module_id: v ?? null })} />
              </div>
              {editing === "new" && (
                <Space>
                  <Switch data-testid="def-public" checked={form.project_public}
                    onChange={(v) => setForm({ ...form, project_public: v })} />
                  <Typography.Text type="secondary">项目内公开（关掉后仅自己与项目管理员可见）</Typography.Text>
                </Space>
              )}
              {refs.length > 0 && (
                <Card size="small" title="用到的变量">
                  <Space size={4} wrap>
                    {refs.map((v) => (
                      <Tooltip key={v} title="取值来自所选环境；同名时请求内写死优先">
                        <Tag data-testid="def-varref">{"$" + "{" + v + "}"}</Tag>
                      </Tooltip>
                    ))}
                  </Space>
                </Card>
              )}
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                断言为空时调试只发请求不判定，建议至少加一条状态码断言。
              </Typography.Text>
            </Space>
          </Col>
          <Col flex="auto" style={{ minWidth: 0 }}>
            <RequestEditor value={draft} onChange={setDraft} />
            <DebugPanel result={result} />
          </Col>
        </Row>
      </Drawer>

      {/* 详情抽屉：定义（只读 + 就地调试）/ 用例(N) */}
      <Drawer open={detail !== null} onClose={() => { setDetail(null); setDeepCase(false); }}
        width="min(70vw, 1000px)" destroyOnHidden
        title={detail ? detail.name : ""}
        extra={detail && (
          <Space>
            <Button type="primary" ghost data-testid="detail-edit" icon={<EditOutlined />}
              onClick={() => openEditor(detail)}>编辑</Button>
            {canDelete && !inRecycled && (
              <Button danger data-testid="detail-delete" icon={<DeleteOutlined />}
                onClick={() => removeDef(detail)}>回收站</Button>
            )}
          </Space>
        )}
      >
        {detail && (
          <DetailBody def={detail} envId={envId} canDebug={canDebug} perms={perms}
            initialTab={deepCase ? "case" : "def"} onChanged={() => void load()} />
        )}
      </Drawer>

      {/* 彻底删除：不可逆，§11.4.18 要求「输名称确认」；服务端同样硬校验，不靠前端拦 */}
      <Modal
        open={purge !== null} onCancel={() => { setPurge(null); setPurgeName(""); }}
        destroyOnHidden width={520}
        title="彻底删除接口？" okText="我已确认，彻底删除" cancelText="取消"
        okButtonProps={{ danger: true, "data-testid": "purge-ok", disabled: purgeName !== (purge?.name ?? ""), loading: purging }}
        onOk={() => void purgeDef()}
      >
        <Typography.Paragraph>
          「{purge?.name}」及其
          <Typography.Text strong>全部用例</Typography.Text>
          将被物理删除，
          <Typography.Text strong>无法恢复</Typography.Text>；运行记录会保留（历史不追删）。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          输入接口名 <Typography.Text code>{purge?.name}</Typography.Text> 以确认。
        </Typography.Paragraph>
        <Input data-testid="purge-confirm" value={purgeName} autoFocus
          placeholder={purge?.name} onChange={(e) => setPurgeName(e.target.value)} />
      </Modal>
    </Row>
  );
}

/** 详情抽屉内容：定义只读渲染 + 就地调试；用例 Tab 复用 CaseList 并把数量回填到 Tab 文案。 */
function DetailBody({ def, envId, canDebug, perms, initialTab = "def", onChanged }: {
  def: ApiDef; envId: string | null; canDebug: boolean; perms: string[];
  initialTab?: "def" | "case"; onChanged: () => void;
}) {
  const [tab, setTab] = useState(initialTab);
  const [rows, setRows] = useState<number | null>(null);
  const [dbg, setDbg] = useState<DebugResult | null>(null);
  const [running, setRunning] = useState(false);

  async function runDebug(): Promise<void> {
    setRunning(true);
    try {
      const r = await post<DebugResult>("/api-debug", {
        project_id: def.project_id, definition_id: def.id, env_id: envId,
      });
      setDbg(r);
      onChanged();
    } catch { /* toast */ } finally { setRunning(false); }
  }

  return (
    <div data-testid="api-detail-drawer">
      <Space style={{ marginBottom: 12 }} wrap>
        <Tag color={METHOD_COLOR[def.method] ?? "default"}>{def.method}</Tag>
        <Typography.Text className="tp-mono">{def.path}</Typography.Text>
        <Tag color={(STATUS_TAG[def.status] ?? { color: "default", label: def.status }).color}>
          {(STATUS_TAG[def.status] ?? { color: "default", label: def.status }).label}
        </Tag>
        <Typography.Text type="secondary">v{def.version}</Typography.Text>
        <Typography.Text type="secondary">{def.project_public ? "项目公开" : "仅自己可见"}</Typography.Text>
      </Space>
      <Space style={{ marginBottom: 12 }}>
        <Button size="small" type={tab === "def" ? "primary" : "default"}
          data-testid="detail-tab-def" onClick={() => setTab("def")}>定义</Button>
        <Button size="small" type={tab === "case" ? "primary" : "default"}
          data-testid="detail-tab-case" onClick={() => setTab("case")}>
          用例{rows != null ? "(" + rows + ")" : ""}
        </Button>
      </Space>
      {tab === "def" ? (
        <div data-testid="detail-def">
          <Space style={{ marginBottom: 12 }}>
            {canDebug && (
              <Button type="primary" data-testid="detail-run" loading={running}
                onClick={() => void runDebug()}>用当前环境调试</Button>
            )}
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              调试会发真实请求并记入运行记录，不会改动定义。
            </Typography.Text>
          </Space>
          <RequestEditor value={toDraft(def.request)} readOnly />
          <DebugPanel result={dbg} />
        </div>
      ) : (
        <div data-testid="detail-cases">
          <CaseList def={def} envId={envId} perms={perms} onCount={setRows} onChanged={onChanged} />
        </div>
      )}
    </div>
  );
}


export default function ApiPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-api">
      <PageHead title="接口管理" extra={project ? (
        <Tooltip title={"当前项目：" + project.name}>
          <Tag data-testid="api-project">{project.name}</Tag>
        </Tooltip>
      ) : null} />
      <ProjectGate>{project ? <ApiWorkbench /> : null}</ProjectGate>
    </div>
  );
}
