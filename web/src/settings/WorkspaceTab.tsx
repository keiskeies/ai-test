// 工作空间（计划 6.1 / G1，方案 B）：管理与分组层——管空间、空间成员、项目归属与配额。
// 边界（口径与后端 workspace_services 一字不差）：「可见 / 可切换 / 可配额」，
// 不做行级隔离：本 Tab 不授予任何项目数据权限，项目可见性仍按成员制。
//
// 按钮门按后端逐行投影的 my_role 显隐（空间授权是 dynamic_perm，前端不看项目权限位）：
//   新建/删除空间 → 仅系统管理员（后端静态位独占）；
//   改名/管成员/管项目归属/管配额 → 该空间 WORKSPACE_ADMIN（系统管理员天然全量）。
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button, Form, Input, Modal, Popconfirm, Select, Space, Table, Tag, Typography, message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import DrawerShell from "../ui/DrawerShell";
import AdminTable from "../ui/AdminTable";
import { rowSelBatch } from "../ui/batchMenu";
import EmptyState from "../ui/EmptyState";
import ListPanel from "../ui/ListPanel";
import RowActions from "../ui/RowActions";
import { useRowSelect } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import { FilterBar } from "../ui/Toolbar";
import { get } from "../api/client";
import { orgApi, type OrgItem } from "../api/org";
import {
  WORKSPACE_ROLE_OPTIONS, WS_ROLE_LABEL, quotaApi, workspaceApi,
  type WorkspaceItem, type WorkspaceMemberRow, type WorkspaceProjectRow, type WorkspaceRole,
} from "../api/workspaces";
import { QuotaEditDrawer } from "./QuotaTab";

interface ProjectLite {
  id: string;
  name: string;
}

/** 该行是否有空间管理权（改成员/归属/配额/改名）。列表逐行投影的 my_role 是唯一依据。 */
function canManage(r: WorkspaceItem): boolean {
  return r.my_role === "SYSTEM_ADMIN" || r.my_role === "WORKSPACE_ADMIN";
}

export default function WorkspaceTab({ isSysAdmin }: { isSysAdmin: boolean }) {
  const [rows, setRows] = useState<WorkspaceItem[]>([]);
  const [q, setQ] = useState("");
  const [loadErr, setLoadErr] = useState("");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<WorkspaceItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [orgs, setOrgs] = useState<OrgItem[]>([]);
  const [form] = Form.useForm<{ org_id: string; name: string }>();

  const [memberWs, setMemberWs] = useState<WorkspaceItem | null>(null);
  const [members, setMembers] = useState<WorkspaceMemberRow[]>([]);
  const [account, setAccount] = useState("");
  const [role, setRole] = useState<WorkspaceRole>("WORKSPACE_MEMBER");

  const [projectWs, setProjectWs] = useState<WorkspaceItem | null>(null);
  const [wsProjects, setWsProjects] = useState<WorkspaceProjectRow[]>([]);
  const [allProjects, setAllProjects] = useState<ProjectLite[]>([]);
  const [picked, setPicked] = useState<string | undefined>(undefined);

  const [quotaWs, setQuotaWs] = useState<WorkspaceItem | null>(null);

  // 勾选列全站统一（2026-12-11）：搜索一变就清空勾选，批量条条数必须与眼前这张表对得上。
  const sel = useRowSelect<WorkspaceItem>({
    rows, getId: (r) => r.id, testIdPrefix: "workspace", resetKey: q,
  });
  const [batchBusy, setBatchBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await workspaceApi.list(q);
      setRows(r.items);
      setLoadErr("");
    } catch (e) {
      setLoadErr((e as Error).message);
    }
  }, [q]);

  useEffect(() => { void load(); }, [load]);

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    setOpen(true);
    // 新建口仅系统管理员；组织下拉取全量（orgApi.list 对系统管理员返回全部）。
    void orgApi.list().then((r) => setOrgs(r.items)).catch(() => undefined);
  };

  const openEdit = (ws: WorkspaceItem) => {
    setEditing(ws);
    form.setFieldsValue({ org_id: ws.org_id, name: ws.name });
    setOpen(true);
  };

  const submit = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      if (editing) {
        await workspaceApi.update(editing.id, values.name);
        message.success("工作空间已更新");
      } else {
        await workspaceApi.create({ org_id: values.org_id, name: values.name });
        message.success("工作空间已创建");
      }
      setOpen(false);
      await load();
    } finally {
      setSaving(false);
    }
  };

  const remove = async (ws: WorkspaceItem) => {
    try {
      await workspaceApi.remove(ws.id);
      message.success("工作空间已删除");
      await load();
    } catch {
      // 409「空间下还有项目」等文案由 client 统一提示
    }
  };

  // 与 OrgTab 同款：⋯ 浮层里点不到第二层气泡，删除确认走 Modal.confirm。
  const confirmRemove = (ws: WorkspaceItem) => {
    Modal.confirm({
      centered: true, title: "删除工作空间？空间下的项目需先移出。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: () => void remove(ws),
    });
  };

  const openMembers = async (ws: WorkspaceItem) => {
    setMemberWs(ws);
    setMembers([]);
    setAccount("");
    setRole("WORKSPACE_MEMBER");
    try {
      setMembers((await workspaceApi.members(ws.id)).items);
    } catch {
      // 403/404 已由 client 提示
    }
  };

  const addMember = async () => {
    if (!memberWs) return;
    const acc = account.trim();
    if (!acc) {
      message.warning("先填账号");
      return;
    }
    try {
      const r = await workspaceApi.setMember(memberWs.id, acc, role);
      // 6.2 软告警：超限不阻断，但要把后端那句可读提示原样递到用户眼前。
      if (r.quota_warning) message.warning(r.quota_warning);
      else message.success("成员已保存");
      setAccount("");
      setMembers((await workspaceApi.members(memberWs.id)).items);
      await load();
    } catch {
      // 404 账号不存在 / 409 最后一名管理员 / 409 硬拦截超限：client 统一提示
    }
  };

  const removeMember = async (m: WorkspaceMemberRow) => {
    if (!memberWs) return;
    try {
      await workspaceApi.removeMember(memberWs.id, m.user_id);
      message.success("已移出工作空间");
      setMembers((await workspaceApi.members(memberWs.id)).items);
      await load();
    } catch {
      // 409 最后一名管理员
    }
  };

  const openProjects = async (ws: WorkspaceItem) => {
    setProjectWs(ws);
    setWsProjects([]);
    setPicked(undefined);
    try {
      const [mine, all] = await Promise.all([
        workspaceApi.projects(ws.id),
        get<{ items: ProjectLite[] }>("/projects?size=200", { silent: true }),
      ]);
      setWsProjects(mine.items);
      setAllProjects(all.items);
    } catch {
      // 403 等由 client 提示
    }
  };

  const assign = async () => {
    if (!projectWs || !picked) {
      message.warning("先选一个项目");
      return;
    }
    try {
      const r = await workspaceApi.assignProject(projectWs.id, picked);
      if (r.quota_warning) message.warning(r.quota_warning);
      else message.success("项目已归档到本空间");
      setPicked(undefined);
      setWsProjects((await workspaceApi.projects(projectWs.id)).items);
      await load();
    } catch {
      // 404 项目不存在 / 409 已属别的空间 / 409 硬拦截超限
    }
  };

  const unassign = async (p: WorkspaceProjectRow) => {
    if (!projectWs) return;
    try {
      await workspaceApi.unassignProject(projectWs.id, p.id);
      message.success("项目已移出空间");
      setWsProjects((await workspaceApi.projects(projectWs.id)).items);
      await load();
    } catch {
      // 404 项目不在该空间
    }
  };

  const projectOptions = useMemo(
    () => allProjects.map((p) => ({ value: p.id, label: p.name })),
    [allProjects],
  );

  /** 批量删除：后端只有单行 /system/workspaces/delete，逐条串行发并逐条记账。 */
  const batchRemove = (): void => {
    const targets = rows.filter((r) => sel.selected.includes(r.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: "删除选中的 " + targets.length + " 个工作空间？空间下的项目需先移出。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets,
            (ws) => workspaceApi.remove(ws.id).then(() => undefined),
            (ws) => ws.id, (ws) => ws.name);
          announceBatch(res, "已删除");
          sel.clear();
          await load();
        } finally { setBatchBusy(false); }
      },
    });
  };

  const cols: ColumnsType<WorkspaceItem> = [
    {
      title: "工作空间", dataIndex: "name", key: "name",
      render: (v: string) => <Typography.Text strong>{v}</Typography.Text>,
    },
    {
      title: "所属组织", dataIndex: "org_name", key: "org", width: 160,
      render: (v: string | null) => <span className="tp-text-sm">{v || "—"}</span>,
    },
    { title: "成员", dataIndex: "member_count", key: "mc", width: 80 },
    { title: "项目", dataIndex: "project_count", key: "pc", width: 80 },
    {
      title: "我的角色", dataIndex: "my_role", key: "my_role", width: 120,
      render: (v: string | null) => (v
        ? <Tag>{WS_ROLE_LABEL[v] ?? v}</Tag>
        : <span className="tp-text-sm">—</span>),
    },
    {
      // 收成一个主操作 + ⋯（与 OrgTab 同口径）：成员最常开当主操作；
      // 项目/配额/编辑按查看→修改排进菜单，删除置底 + 分隔线（仅系统管理员）。
      title: "", key: "ops", width: 96, fixed: "right",
      render: (_: unknown, r: WorkspaceItem) => (
        <RowActions testId="ws-row-actions"
          primary={canManage(r) ? {
            label: "成员", testId: "ws-members-" + r.id, onClick: () => void openMembers(r),
          } : undefined}
          items={[
            { key: "projects", label: "项目", testId: "ws-projects-" + r.id,
              onClick: () => void openProjects(r) },
            ...(canManage(r) ? [{ key: "quota", label: "配额",
              testId: "ws-quota-" + r.id, onClick: () => setQuotaWs(r) }] : []),
            ...(canManage(r) ? [{ key: "edit", label: "编辑",
              testId: "ws-edit-" + r.id, onClick: () => openEdit(r) }] : []),
            ...(isSysAdmin ? [{ key: "del", label: "删除", testId: "ws-delete-" + r.id,
              danger: true, separatorBefore: true,
              onClick: () => confirmRemove(r) }] : []),
          ]} />
      ),
    },
  ];

  return (
    <div data-testid="tab-workspaces" className="tp-fill-body">
      {/* 与 OrgTab 同一套容器与左右分区：一张面板卡，左 = 搜索，右 = 新建空间。 */}
      <ListPanel toolbar={(<>
        <FilterBar actions={isSysAdmin ? (
          <Button type="primary" data-testid="ws-create" onClick={openCreate}>新建空间</Button>
        ) : undefined}>
          <Input.Search allowClear placeholder="按名称搜索" style={{ width: 240 }}
            data-testid="ws-search" onSearch={(v) => setQ(v)} />
        </FilterBar>
        {loadErr ? <Typography.Text type="danger" data-testid="ws-error">{loadErr}</Typography.Text> : null}
      </>)}>
      {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：没删除权的人勾选列照常出现，
          动作退化为真能用的「导出所选」——摆一枚点了必然 403 的删除钮是假门。 */}
      <AdminTable<WorkspaceItem> rowKey="id" dataSource={rows}
        batchMenu={rowSelBatch(sel.bulk, isSysAdmin
          ? [{ key: "remove", label: "批量删除", danger: true, testId: "workspace-batch-remove", onClick: batchRemove }]
          : [{
            key: "export", label: "导出所选", testId: "workspace-batch-export",
            onClick: () => exportRowsCsv(rows.filter((r) => sel.selected.includes(r.id)), cols, "工作空间"),
          }], "workspace-batch-bar", batchBusy)}
        onRow={(r) => ({ "data-testid": "workspace-row-" + r.id } as React.HTMLAttributes<HTMLTableRowElement>)}
        rowSelection={sel.rowSelection}
        columns={cols}
        // 搜索是服务端条件（load 依赖 q）：被它筛空要说「筛选」而不是「还没有」。
        locale={{ emptyText: loadErr
          ? <EmptyState compact variant="error" title="工作空间没取到，以上方的加载失败提示为准" />
          : q
            ? <EmptyState compact variant="filtered" title="当前搜索条件下没有匹配的工作空间"
                primary={<Button size="small" data-testid="ws-empty-clear"
                  onClick={() => setQ("")}>清除搜索</Button>} />
            : <EmptyState compact variant="first" title="还没有工作空间"
                primary={isSysAdmin && (
                  <Button size="small" type="primary" data-testid="ws-create-empty"
                    onClick={openCreate}>新建空间</Button>
                )} /> }} />
      </ListPanel>

      <Modal open={open} title={editing ? "编辑工作空间" : "新建工作空间"} okText="保存"
        cancelText="取消" confirmLoading={saving} onOk={() => void submit()}
        onCancel={() => setOpen(false)} destroyOnHidden>
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item name="org_id" label="所属组织" rules={[{ required: true, message: "请选择组织" }]}>
            {/* 表上没有「改挂组织」的列语义（update 只收 name），编辑时组织锁定。 */}
            <Select data-testid="ws-org" disabled={Boolean(editing)} showSearch
              optionFilterProp="label" placeholder="选择上级组织"
              options={orgs.map((o) => ({ value: o.id, label: o.name }))} />
          </Form.Item>
          <Form.Item name="name" label="名称" rules={[{ required: true, message: "空间名称必填" }]}>
            <Input data-testid="ws-name" maxLength={200} placeholder="例如：研发一组" />
          </Form.Item>
        </Form>
      </Modal>

      <DrawerShell title={memberWs ? `空间成员 · ${memberWs.name}` : "空间成员"}
        open={Boolean(memberWs)} onClose={() => setMemberWs(null)} destroyOnHidden>
        <div data-testid="ws-member-drawer">
          {memberWs && canManage(memberWs) && (
            <Space style={{ marginBottom: 12 }} wrap>
              <Input placeholder="账号" style={{ width: 180 }} value={account}
                data-testid="ws-member-account" onChange={(e) => setAccount(e.target.value)} />
              <Select style={{ width: 150 }} value={role} data-testid="ws-member-role"
                onChange={(v) => setRole(v)} options={WORKSPACE_ROLE_OPTIONS} />
              <Button type="primary" data-testid="ws-member-add"
                onClick={() => void addMember()}>添加/调整</Button>
            </Space>
          )}
          <Table<WorkspaceMemberRow> size="small" rowKey="id" dataSource={members} pagination={false}
            columns={[
              { title: "账号", dataIndex: "account", key: "account" },
              { title: "姓名", dataIndex: "name", key: "name" },
              {
                title: "角色", dataIndex: "role_code", key: "role", width: 140,
                render: (v: string) => <Tag>{WS_ROLE_LABEL[v] ?? v}</Tag>,
              },
              {
                title: "操作", key: "ops", width: 100,
                render: (_: unknown, m: WorkspaceMemberRow) => (
                  memberWs && canManage(memberWs) ? (
                    <Popconfirm title="移出这个成员？" okText="移出" cancelText="取消"
                      onConfirm={() => void removeMember(m)}>
                      <Button size="small" danger data-testid={"ws-member-remove-" + m.user_id}>移出</Button>
                    </Popconfirm>
                  ) : <span className="tp-text-sm">—</span>
                ),
              },
            ]}
            // D417 账上正当无把手（与 OrgTab 同形，但理由**不同**，别抄那边那句）：
            // 这边的「添加/调整」（ws-member-add，上方 :311）由 canManage 门控，不像 OrgTab
            // 那样无条件渲染。两种角色都指向同一个结论——可管理时动作住在同抽屉的账号输入
            // 行里（先填账号才谈得上添加），空态再递一枚是把同一动作画两遍；不可管理时压根
            // 没有添加权，递一枚按下去只会 403 的钮是假把手。
            locale={{ emptyText: <EmptyState compact variant="first" title="还没有成员" /> }} />
        </div>
      </DrawerShell>

      <DrawerShell title={projectWs ? `空间项目 · ${projectWs.name}` : "空间项目"}
        open={Boolean(projectWs)} onClose={() => setProjectWs(null)} destroyOnHidden>
        <div data-testid="ws-project-drawer">
          {projectWs && canManage(projectWs) && (
            <Space style={{ marginBottom: 12 }} wrap>
              <Select showSearch style={{ width: 260 }} placeholder="选择要归档的项目"
                data-testid="ws-project-select" value={picked} onChange={(v) => setPicked(v)}
                options={projectOptions} optionFilterProp="label" />
              <Button type="primary" data-testid="ws-project-assign"
                onClick={() => void assign()}>归档到本空间</Button>
            </Space>
          )}
          <Table<WorkspaceProjectRow> size="small" rowKey="id" dataSource={wsProjects} pagination={false}
            columns={[
              { title: "项目", dataIndex: "name", key: "name" },
              {
                title: "说明", dataIndex: "description", key: "desc",
                render: (v: string | null) => <span className="tp-text-sm">{v || "—"}</span>,
              },
              {
                title: "操作", key: "ops", width: 100,
                render: (_: unknown, p: WorkspaceProjectRow) => (
                  projectWs && canManage(projectWs) ? (
                    <Popconfirm title="把项目移出空间？" okText="移出" cancelText="取消"
                      onConfirm={() => void unassign(p)}>
                      <Button size="small" danger data-testid={"ws-project-remove-" + p.id}>移出</Button>
                    </Popconfirm>
                  ) : <span className="tp-text-sm">—</span>
                ),
              },
            ]}
            // D417 账上正当无把手：与上方成员抽屉同尺——「归档到本空间」（ws-project-assign）
            // 住在同一抽屉的选择器行里，且由 canManage 门控；空态再递一枚要么重复动作、要么 403。
            locale={{ emptyText: <EmptyState compact variant="first" title="本空间还没有项目" /> }} />
        </div>
      </DrawerShell>

      <QuotaEditDrawer workspace={quotaWs} onClose={() => setQuotaWs(null)} />
    </div>
  );
}
