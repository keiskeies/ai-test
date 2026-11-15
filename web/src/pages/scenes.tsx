// 场景列表页（§11.4.8 / §11.5.6，T17）：左 scenario_module 树 + 右列表 + 批量条。
// 契约（nav.spec.mjs 钉死，替换本文件时必须保留）：
//   ① 根节点 data-testid="page-scene"；② PageHead 标题「场景编排」。
// 诚实原则：「打开画布」入口随 T19 画布路由（#/scene/:id）落地；「执行」按钮同理 disabled
// 注明随 T11 后端端点开放，「定时」列恒「-」（1E 开放），「让 Pilot 生成」点开只说明
// （1F 开放），都不做假动作。
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Button, Card, Col, Dropdown, Empty, Input, Modal, Row, Select, Space, Table, Tag,
  Tooltip, Typography, message,
} from "antd";
import { DeleteOutlined, DownOutlined, PlusOutlined, ReloadOutlined, UndoOutlined } from "@ant-design/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { get } from "../api/client";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import ModuleTree from "../api/ModuleTree";
import type { ModNode } from "../api/ModuleTree";
import { sceneApi } from "../api/scene";
import type { components } from "../api/schema";
import type { CaseRow, MemberRow, Page } from "../api/api";

type Row = components["schemas"]["ScenarioOut"];

const PRIO_COLOR: Record<string, string> = { P0: "red", P1: "volcano", P2: "blue", P3: "default" };
const RUN_DOT: Record<string, { color: string; label: string }> = {
  passed: { color: "#1D7257", label: "通过" },
  failed: { color: "#D3564F", label: "失败" },
  error: { color: "#D3564F", label: "异常" },
  running: { color: "#4C86E8", label: "运行中" },
  queued: { color: "#4C86E8", label: "排队" },
  cancelled: { color: "#8B8E94", label: "已取消" },
};

/** 模块树摊平成下拉选项（缩进表层级），与接口页同款。 */
function flatten(nodes: ModNode[], depth = 0): { value: string; label: string }[] {
  return nodes.flatMap((n) => [
    { value: n.id, label: "　".repeat(depth) + n.name },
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

function RunDot({ status }: { status: string | null | undefined }) {
  if (!status) return <Typography.Text type="secondary" style={{ fontSize: 12 }}>未运行</Typography.Text>;
  const d = RUN_DOT[status] ?? { color: "#8B8E94", label: status };
  return (
    <Space size={6}>
      <span data-testid="scene-run-dot" style={{
        display: "inline-block", width: 8, height: 8, borderRadius: "50%", background: d.color,
      }} />
      {d.label}
    </Space>
  );
}

/** 生成物里 ScenarioModuleNode 的可选字段比 ModNode 宽（?: string|null），归一一下。 */
function toMod(n: components["schemas"]["ScenarioModuleNode"]): ModNode {
  return {
    id: n.id, parent_id: n.parent_id ?? null, name: n.name, sort: n.sort,
    status: n.status, count: n.count, children: n.children.map(toMod),
  };
}

function ScenesWorkbench() {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "scenario:create");
  const canUpdate = can(perms, "scenario:update");
  const canDelete = can(perms, "scenario:delete");
  const canModCreate = can(perms, "scenario:module:create");
  const canModDelete = can(perms, "scenario:module:delete");

  const [rows, setRows] = useState<Row[]>([]);
  const [tree, setTree] = useState<ModNode[]>([]);
  const [recycledTree, setRecycledTree] = useState<ModNode[]>([]);
  const [inRecycled, setInRecycled] = useState(false);
  const [moduleId, setModuleId] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(false);
  const [sel, setSel] = useState<string[]>([]);
  const [members, setMembers] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [t, l] = await Promise.all([
        sceneApi.moduleTree(pid, true),
        sceneApi.list({ project_id: pid, size: 200, ...(inRecycled ? { recycled: true } : {}) }),
      ]);
      setTree(t.tree.map(toMod)); setRecycledTree(t.recycled.map(toMod)); setRows(l.items);
      setSel([]);
    } catch { /* toast 已在 client 里弹 */ } finally { setLoading(false); }
  }, [pid, inRecycled]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    void (async () => {
      try {
        const m = await get<Page<MemberRow>>("/projects/" + encodeURIComponent(pid) + "/members", { silent: true });
        const map: Record<string, string> = {};
        for (const x of m.items) map[x.user_id] = x.name ?? x.account ?? x.user_id;
        setMembers(map);
      } catch { /* 成员名只是展示糖，拿不到就回落 id */ }
    })();
  }, [pid]);

  const visible = useMemo(() => {
    const sub = moduleId ? subtreeIds(inRecycled ? recycledTree : tree, moduleId) : null;
    const kw = q.trim().toLowerCase();
    return rows.filter((r) => (!sub || sub.has(r.module_id ?? "__none")))
      .filter((r) => !kw || r.name.toLowerCase().includes(kw));
  }, [rows, tree, recycledTree, moduleId, q, inRecycled]);

  const moduleName = useMemo(() => {
    const map = new Map<string, string>();
    const walk = (ns: ModNode[]) => ns.forEach((n) => { map.set(n.id, n.name); walk(n.children); });
    walk(tree); walk(recycledTree);
    return map;
  }, [tree, recycledTree]);

  // —— 新建：空白 / 从用例生成 / Pilot（1F 说明） ——
  const [blank, setBlank] = useState(false);
  const [blankName, setBlankName] = useState("");
  const [blankPrio, setBlankPrio] = useState("P2");
  const [gen, setGen] = useState(false);
  const [genName, setGenName] = useState("");
  const [cases, setCases] = useState<CaseRow[]>([]);
  const [caseSel, setCaseSel] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  async function createBlank(): Promise<void> {
    const v = blankName.trim();
    if (!v) { message.warning("场景名必填"); return; }
    setBusy(true);
    try {
      await sceneApi.create({
        project_id: pid, name: v, priority: blankPrio, module_id: moduleId,
        step_graph: { version: 1, nodes: [] },
        variables: {}, fail_fast: true, project_public: true,
      });
      message.success("场景已创建");
      setBlank(false); setBlankName("");
      await load();
    } catch { /* toast */ } finally { setBusy(false); }
  }

  async function openGen(): Promise<void> {
    setGen(true); setGenName(""); setCaseSel([]);
    try {
      const r = await get<Page<CaseRow>>("/api-cases?project_id=" + encodeURIComponent(pid)
        + "&size=200", { silent: true });
      setCases(r.items.filter((c) => c.status === "normal"));
    } catch { setCases([]); }
  }

  // 「从用例生成」= 真建场景：勾选的 N 个用例按顺序生成 api_case 节点骨架（§7.4 协议，
  // ref=case_id）。计划写的「落地画布」依赖 T19，尚不存在——这里落回列表并核实行数，
  // 不做假画布；T19 交付后把落点改成跳 #/scene/{id}。
  async function createFromCases(): Promise<void> {
    const v = genName.trim();
    if (!v) { message.warning("场景名必填"); return; }
    if (!caseSel.length) { message.warning("至少勾选一个用例"); return; }
    setBusy(true);
    try {
      const nodes = caseSel.map((cid, i) => {
        const c = cases.find((x) => x.id === cid);
        return { key: "s" + (i + 1), kind: "api_case", ref: cid, name: c?.name ?? "" };
      });
      await sceneApi.create({
        project_id: pid, name: v, priority: "P2", module_id: moduleId,
        step_graph: { version: 1, nodes },
        variables: {}, fail_fast: true, project_public: true,
      });
      message.success("已生成 " + nodes.length + " 个顺序步骤");
      setGen(false);
      await load();
    } catch { /* toast；422 issues 由 client 弹出 */ } finally { setBusy(false); }
  }

  // —— 行/批量操作 ——
  const [purge, setPurge] = useState<{ id: string; name: string } | null>(null);
  const [purgeName, setPurgeName] = useState("");
  const [purging, setPurging] = useState(false);
  const [move, setMove] = useState(false);
  const [moveTarget, setMoveTarget] = useState<string | null>(null);

  function removeOne(r: Row) {
    Modal.confirm({
      title: "场景放入回收站？",
      content: "「" + r.name + "」进入回收站，可随时恢复；报告与运行记录不受影响。",
      okText: "放入回收站", okButtonProps: { danger: true, "data-testid": "scene-del-ok" }, cancelText: "取消",
      onOk: async () => {
        try {
          await sceneApi.remove(pid, r.id);
          message.success("已放入回收站");
          await load();
        } catch { /* toast */ }
      },
    });
  }

  async function restoreOne(r: Row): Promise<void> {
    try {
      await sceneApi.restore(pid, r.id);
      message.success("已恢复");
      await load();
    } catch { /* toast */ }
  }

  async function submitPurge(): Promise<void> {
    if (!purge) return;
    setPurging(true);
    try {
      await sceneApi.purge(pid, purge.id, purgeName);
      message.success("已彻底删除，场景名可以重新使用");
      setPurge(null); setPurgeName("");
      await load();
    } catch { /* toast；保持弹窗，改名重试或取消 */ } finally { setPurging(false); }
  }

  async function batchMove(): Promise<void> {
    setBusy(true);
    try {
      await sceneApi.batchMove({ project_id: pid, scenario_ids: sel, module_id: moveTarget });
      message.success("已移动 " + sel.length + " 个场景");
      setMove(false);
      await load();
    } catch { /* toast */ } finally { setBusy(false); }
  }

  async function batchDuplicate(): Promise<void> {
    setBusy(true);
    try {
      for (const id of sel) await sceneApi.duplicate(id, { project_id: pid });
      message.success("已复制 " + sel.length + " 个场景");
      await load();
    } catch { /* toast */ } finally { setBusy(false); }
  }
  const newMenu = {
    items: [
      { key: "blank", icon: <PlusOutlined />, label: "空白场景" },
      { key: "gen", label: "从用例生成" },
      { key: "pilot", label: "让 Pilot 生成（1F 开放）" },
    ],
    onClick: ({ key }: { key: string }) => {
      if (key === "blank") { setBlank(true); setBlankName(""); setBlankPrio("P2"); }
      if (key === "gen") void openGen();
      if (key === "pilot") {
        Modal.info({ title: "让 Pilot 生成场景", content: "自然语言生成场景骨架由 1F 开放；现在可先用「从用例生成」。" });
      }
    },
  };

  return (
    <Row gutter={16}>
      <Col flex="208px">
        <Card size="small">
          <ModuleTree
            projectId={pid} tree={tree} recycled={recycledTree}
            inRecycled={inRecycled} onToggleRecycled={setInRecycled}
            selected={moduleId} onSelect={setModuleId}
            onChanged={() => void load()}
            canManage={canModDelete} canCreate={canModCreate}
            apiBase="/scenario-modules" allLabel="全部场景" noun="场景"
          />
        </Card>
      </Col>
      <Col flex="auto" style={{ minWidth: 0 }}>
        <Space style={{ marginBottom: 12 }} wrap>
          <Input.Search data-testid="scene-search" allowClear style={{ width: 240 }}
            placeholder="搜索场景名" value={q} onChange={(e) => setQ(e.target.value)} />
          <Button icon={<ReloadOutlined />} data-testid="scene-reload" onClick={() => void load()}>刷新</Button>
          {canCreate && !inRecycled && (
            <Dropdown menu={newMenu} data-testid="scene-new-menu">
              <Button type="primary" data-testid="scene-new">
                <Space>新建场景<DownOutlined /></Space>
              </Button>
            </Dropdown>
          )}
        </Space>
        {sel.length > 0 && !inRecycled && (
          <div data-testid="scene-batch-bar" style={{ marginBottom: 8 }}>
            <Space wrap>
              <Typography.Text>已选 {sel.length} 项</Typography.Text>
              {/* 执行(选环境)：scenario_run 端点由 T11 交付（后端尚未注册该 @service），
                  没有入口可接——诚实置灰而不是点了没反应；T11 落地后解禁。 */}
              <Tooltip title="场景执行由 1B T11（执行/调试端点）开放">
                <Button size="small" disabled>执行</Button>
              </Tooltip>
              {canUpdate && <Button size="small" data-testid="scene-batch-move" onClick={() => { setMove(true); setMoveTarget(null); }}>移动</Button>}
              {canUpdate && <Button size="small" data-testid="scene-batch-copy" loading={busy} onClick={() => void batchDuplicate()}>复制</Button>}
              {canDelete && (
                <Button size="small" danger data-testid="scene-batch-del" onClick={() => {
                  Modal.confirm({
                    title: "把选中的 " + sel.length + " 个场景放入回收站？",
                    content: "进入回收站后可恢复；报告与运行记录不受影响。",
                    okText: "放入回收站", okButtonProps: { danger: true, "data-testid": "scene-del-ok" }, cancelText: "取消",
                    onOk: async () => {
                      try {
                        for (const id of sel) await sceneApi.remove(pid, id);
                        message.success("已放入回收站");
                        await load();
                      } catch { /* toast */ }
                    },
                  });
                }}>回收站</Button>
              )}
            </Space>
          </div>
        )}
        <Table<Row>
          size="middle" rowKey="id" loading={loading} dataSource={visible}
          rowSelection={inRecycled ? undefined : {
            selectedRowKeys: sel, onChange: (ks) => setSel(ks as string[]),
            columnWidth: 36,
          }}
          locale={{ emptyText: (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={inRecycled ? "回收站是空的"
                : rows.length ? "没有匹配的场景，换个关键词试试"
                  : moduleId ? "该模块下还没有场景" : "还没有场景，点右上角新建"} />
          ) }}
          columns={[
            { title: "名称", dataIndex: "name", render: (v: string) => (
              <span data-testid="scene-row-name">{v}</span>) },
            { title: "模块", key: "mod", width: 120, render: (_, r) => (
              r.module_id ? <Tag>{moduleName.get(r.module_id) ?? "已回收模块"}</Tag>
                : <Typography.Text type="secondary">—</Typography.Text>) },
            { title: "优先级", dataIndex: "priority", width: 80, render: (v: string) => (
              <Tag data-testid={"scene-prio-" + v} color={PRIO_COLOR[v] ?? "default"}>{v}</Tag>) },
            { title: "最近结果", key: "run", width: 100, render: (_, r) => <RunDot status={r.last_run_status} /> },
            { title: "步骤数", dataIndex: "step_count", width: 76, render: (v: number) => (
              <span data-testid="scene-steps">{v}</span>) },
            { title: (
              <Tooltip title="定时绑定由 1E（定时任务）开放">定时</Tooltip>
            ), key: "cron", width: 64, render: () => (
              <Typography.Text type="secondary" data-testid="scene-cron">-</Typography.Text>) },
            { title: "负责人", key: "owner", width: 96, render: (_, r) => (
              <span>{r.owner_id ? (members[r.owner_id] ?? r.owner_id) : "—"}</span>) },
            { title: "更新时间", key: "upd", width: 150, render: (_, r) => (
              // updated_at 由 ScenarioOut 给出（后端 _iso 补了 UTC 偏移）；到这里只截长度。
              // 只截到分钟（16）：列宽 150 塞不下秒，而「最近更新」的语义就是分钟级。
              // 与运行记录页同款口径（runs.tsx 的「时间」列），别再各写一套。
              <Typography.Text type="secondary" data-testid="scene-updated" style={{ fontSize: 12 }}>
                {(r.updated_at ?? "").replace("T", " ").slice(0, 16) || "—"}
              </Typography.Text>) },
            { title: "", key: "ops", width: 180, render: (_, r) => (
              inRecycled
                ? (
                  <Space size={4}>
                    {canUpdate && (
                      <Button size="small" icon={<UndoOutlined />} data-testid="scene-restore"
                        onClick={() => void restoreOne(r)}>恢复</Button>
                    )}
                    {canDelete && (
                      <Button size="small" danger data-testid="scene-purge"
                        onClick={() => { setPurge({ id: r.id, name: r.name }); setPurgeName(""); }}>
                        彻底删除
                      </Button>
                    )}
                  </Space>
                )
                : (
                  <Space size={4}>
                    {/* 画布路由 #/scene/:id 随 T19 落地：入口从此处直达编辑器 */}
                    <Button size="small" type="link" data-testid="scene-open-canvas"
                      onClick={() => nav("/scene/" + r.id)}>打开画布</Button>
                    {canDelete && (
                      <Tooltip title="放入回收站">
                        <Button size="small" danger type="text" icon={<DeleteOutlined />}
                          data-testid="scene-delete" aria-label={"删除-" + r.name} onClick={() => removeOne(r)} />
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
      {/* 新建空白场景 */}
      <Modal open={blank} title="新建空白场景" okText="创建" cancelText="取消"
        confirmLoading={busy} data-testid="scene-blank-modal"
        okButtonProps={{ "data-testid": "scene-blank-ok" }}
        onOk={() => void createBlank()} onCancel={() => setBlank(false)}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Input data-testid="scene-blank-name" maxLength={200} value={blankName} autoFocus
            placeholder="场景名，如「履约回归」" onChange={(e) => setBlankName(e.target.value)}
            onPressEnter={() => void createBlank()} />
          <Select data-testid="scene-blank-prio" style={{ width: "100%" }} value={blankPrio}
            options={["P0", "P1", "P2", "P3"].map((p) => ({ value: p, label: p }))}
            onChange={setBlankPrio} />
        </Space>
      </Modal>

      {/* 从用例生成：勾 N 个 api_case → 顺序步骤骨架（真调后端建场景） */}
      <Modal open={gen} title="从用例生成场景" width={640} okText="生成" cancelText="取消"
        confirmLoading={busy} data-testid="scene-gen-modal"
        okButtonProps={{ "data-testid": "scene-gen-ok", disabled: caseSel.length === 0 }}
        onOk={() => void createFromCases()} onCancel={() => setGen(false)}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Input data-testid="scene-gen-name" maxLength={200} value={genName} autoFocus
            placeholder="场景名" onChange={(e) => setGenName(e.target.value)} />
          <Table<CaseRow> size="small" rowKey="id" dataSource={cases} pagination={false}
            rowSelection={{
              selectedRowKeys: caseSel,
              onChange: (ks) => setCaseSel(ks as string[]),
              columnWidth: 36,
            }}
            locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="项目里还没有接口用例：先去接口管理建用例" /> }}
            columns={[
              { title: "用例", dataIndex: "name" },
              { title: "优先级", dataIndex: "priority", width: 80 },
            ]}
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            勾选的用例按列表顺序生成 api_case 步骤骨架，生成后可在画布上调整（画布 T19 交付）。
          </Typography.Text>
        </Space>
      </Modal>

      {/* 批量移动到模块 */}
      <Modal open={move} title={"移动 " + sel.length + " 个场景到模块"} okText="移动" cancelText="取消"
        confirmLoading={busy} data-testid="scene-move-modal"
        okButtonProps={{ "data-testid": "scene-move-ok" }}
        onOk={() => void batchMove()} onCancel={() => setMove(false)}>
        <Select allowClear data-testid="scene-move-target" style={{ width: "100%" }}
          value={moveTarget ?? undefined} placeholder="未分类（根）"
          options={flatten(tree)} onChange={(v) => setMoveTarget(v ?? null)} />
      </Modal>

      {/* 彻底删除：不可逆，输名确认（与 1A 回收站手感一致；服务端同样硬校验） */}
      <Modal
        open={purge !== null} onCancel={() => { setPurge(null); setPurgeName(""); }}
        destroyOnHidden width={520}
        title="彻底删除场景？" okText="我已确认，彻底删除" cancelText="取消"
        okButtonProps={{ danger: true, "data-testid": "scene-purge-ok",
          disabled: purgeName !== (purge?.name ?? ""), loading: purging }}
        onOk={() => void submitPurge()}
      >
        <Typography.Paragraph>
          「{purge?.name}」将被物理删除，
          <Typography.Text strong>无法恢复</Typography.Text>；运行记录与报告保留（历史不追删）。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          输入场景名 <Typography.Text code>{purge?.name}</Typography.Text> 以确认。
        </Typography.Paragraph>
        <Input data-testid="scene-purge-confirm" value={purgeName} autoFocus
          placeholder={purge?.name} onChange={(e) => setPurgeName(e.target.value)} />
      </Modal>
    </Row>
  );
}

export default function ScenesPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-scene">
      <PageHead title="场景编排" />
      <ProjectGate>{project ? <ScenesWorkbench /> : null}</ProjectGate>
    </div>
  );
}
