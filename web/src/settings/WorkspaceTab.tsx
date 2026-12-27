// 工作空间（计划 6.1 / G1，方案 B）：管理与分组层——管空间、空间成员、项目归属与配额。
// 边界（口径与后端 workspace_services 一字不差）：「可见 / 可切换 / 可配额」，
// 不做行级隔离：本 Tab 不授予任何项目数据权限，项目可见性仍按成员制。
//
// 按钮门按后端逐行投影的 my_role 显隐（空间授权是 dynamic_perm，前端不看项目权限位）：
//   新建/删除空间 → 仅系统管理员（后端静态位独占）；
//   改名/管成员/管项目归属/管配额 → 该空间 WORKSPACE_ADMIN（系统管理员天然全量）。
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert, Button, Form, Input, Modal, Popconfirm, Select, Space, Table, Tag, Typography, message,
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
import { ColumnSettingsPopover, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, type ColumnChoice } from "../shared/listFilters";
import { get } from "../api/client";
import { orgApi, type OrgItem } from "../api/org";
import {
  WORKSPACE_ROLE_OPTIONS, WS_ROLE_LABEL, workspaceApi,
  type WorkspaceGroupItem, type WorkspaceItem, type WorkspaceMemberRow, type WorkspaceProjectRow,
  type WorkspaceRole, type WorkspaceProjectMemberAddResult,
} from "../api/workspaces";
import { ROLE_LABELS } from "../api/personal";
import { QuotaEditDrawer } from "./QuotaTab";

interface ProjectLite {
  id: string;
  name: string;
}

/**
 * 成员抽屉前端分页每页条数。依据：antd Table 的默认 pageSize 是 10，且 70% 抽屉里
 * 10 行是"一屏可读完、翻页不丢上下文"的档位（成员列已增加到 7 列，行高按 middle 40px 计）。
 * 后端 /system/workspaces/members/query 一次返回全空间成员（无 total/分页参数），
 * 所以这里的分页与搜索都是**前端对全量结果**做——不是服务端分页，文案不许说"共 N 条"。
 */
const MEMBER_PAGE_SIZE = 10;

/** 行内用户组标签：有 groups 用组名；只有 group_ids（老响应/列表未带组详情）原样出 id；都没有画 —。 */
function renderMemberGroups(m: WorkspaceMemberRow) {
  const groups = m.groups ?? [];
  if (groups.length) {
    return (
      <Space size={4} wrap>
        {groups.map((g) => (
          <Tag key={g.id} data-testid={"ws-member-group-" + m.user_id + "-" + g.id}>{g.name}</Tag>
        ))}
      </Space>
    );
  }
  const ids = m.group_ids ?? [];
  if (ids.length) {
    return <Typography.Text type="secondary" className="tp-text-sm">{ids.join("、")}</Typography.Text>;
  }
  return <span className="tp-text-sm">—</span>;
}

/** 该行是否有空间管理权（改成员/归属/配额/改名）。列表逐行投影的 my_role 是唯一依据。 */
function canManage(r: WorkspaceItem): boolean {
  return r.my_role === "SYSTEM_ADMIN" || r.my_role === "WORKSPACE_ADMIN";
}

// MS「工作空间」列表表头 4 列（docs/ms-3.2.9-live-evidence/AUDIT-DOM.md:112）：
// 名称 / 描述 / 成员 / 操作。所属组织、项目、我的角色是 TP 的治理辅助列（MS 放在
// 详情/成员页），默认收起进列设置；首屏 = 4 数据列 + 勾选 + 操作 = 6 格 ≤ 8。
const WS_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "名称" },
  { key: "description", label: "描述" },
  { key: "mc", label: "成员" },
  { key: "org", label: "所属组织", defaultHidden: true },
  { key: "pc", label: "项目", defaultHidden: true },
  { key: "my_role", label: "我的角色", defaultHidden: true },
];

export default function WorkspaceTab({ isSysAdmin }: { isSysAdmin: boolean }) {
  const [rows, setRows] = useState<WorkspaceItem[]>([]);
  const [colPref, setColPref] = useColumnPrefs("workspace", WS_COL_CHOICES.map((c) => c.key));
  const [q, setQ] = useState("");
  const [loadErr, setLoadErr] = useState("");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<WorkspaceItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [orgs, setOrgs] = useState<OrgItem[]>([]);
  const [form] = Form.useForm<{ org_id: string; name: string; description?: string }>();

  const [memberWs, setMemberWs] = useState<WorkspaceItem | null>(null);
  const [members, setMembers] = useState<WorkspaceMemberRow[]>([]);
  const [account, setAccount] = useState("");
  const [role, setRole] = useState<WorkspaceRole>("WORKSPACE_MEMBER");
  /** 本空间 WORKSPACE 用户组候选（0130）：成员面板里多选归属，读取失败按空候选降级。 */
  const [memberGroups, setMemberGroups] = useState<WorkspaceGroupItem[]>([]);
  /** 新增/调整时选中的组：undefined = 未触碰（不带 group_ids，后端不改组归属）；[] = 显式清空。 */
  const [memberGroupIds, setMemberGroupIds] = useState<string[] | undefined>(undefined);
  const [memberQ, setMemberQ] = useState("");
  const [memberPage, setMemberPage] = useState(1);
  // 0138：成员批量加入项目（候选只含当前调用者在该项目持 project:member:manage 的空间内项目）。
  const [memberProjects, setMemberProjects] = useState<WorkspaceProjectRow[]>([]);
  const [addProjectId, setAddProjectId] = useState<string | undefined>(undefined);
  const [addProjectRole, setAddProjectRole] = useState("MEMBER");
  const [addProjectResult, setAddProjectResult] = useState<WorkspaceProjectMemberAddResult | null>(null);
  // 勾选键是 Table rowKey=id（成员行 id）；批量移出接口要的是 user_id，提交前按 members 映射。
  const [selectedMemberRowIds, setSelectedMemberRowIds] = useState<string[]>([]);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchAccounts, setBatchAccounts] = useState("");
  const [batchRole, setBatchRole] = useState<WorkspaceRole>("WORKSPACE_MEMBER");
  const [batchGroupIds, setBatchGroupIds] = useState<string[] | undefined>(undefined);
  const [memberBusy, setMemberBusy] = useState(false);
  // 批量成员操作的回执提示（未知账号逐条失败要如实列出，不静默吞）。
  const [memberNotice, setMemberNotice] = useState<{
    failures: { account?: string | null; user_id?: string | null; reason: string }[];
    notMember: string[];
    quotaWarning: string | null;
  } | null>(null);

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
    form.setFieldsValue({ org_id: ws.org_id, name: ws.name, description: ws.description ?? "" });
    setOpen(true);
  };

  const submit = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      if (editing) {
        await workspaceApi.update(editing.id, values.name, values.description ?? "");
        message.success("工作空间已更新");
      } else {
        await workspaceApi.create({
          org_id: values.org_id, name: values.name, description: values.description ?? "",
        });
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
    setMemberGroups([]);
    setMemberProjects([]);
    setAddProjectId(undefined);
    setAddProjectRole("MEMBER");
    setAddProjectResult(null);
    setAccount("");
    setRole("WORKSPACE_MEMBER");
    setMemberGroupIds(undefined);
    setMemberQ("");
    setMemberPage(1);
    setSelectedMemberRowIds([]);
    setMemberNotice(null);
    // 用户组是成员归属的可选项：非管理员/无权限时后端 403，按"没有可选组"降级，不挡成员面板。
    void workspaceApi.workspaceGroups(ws.id)
      .then((r) => setMemberGroups(r.items ?? []))
      .catch(() => setMemberGroups([]));
    if (canManage(ws)) {
      // 0138：可加入的项目候选只在可管理时取；can_manage_members 由后端逐项目投影。
      void workspaceApi.projects(ws.id)
        .then((r) => setMemberProjects(r.items ?? []))
        .catch(() => setMemberProjects([]));
    }
    try {
      setMembers((await workspaceApi.members(ws.id)).items);
    } catch {
      // 403/404 已由 client 提示
    }
  };

  /** 0138：把勾选的成员批量加入所选项目（逐条回执，失败不静默吞）。 */
  const addSelectedMembersToProject = async () => {
    if (!memberWs || !addProjectId) {
      message.warning("先选一个目标项目");
      return;
    }
    const userIds = members
      .filter((m) => selectedMemberRowIds.includes(m.id))
      .map((m) => m.user_id);
    if (userIds.length === 0) return;
    setMemberBusy(true);
    try {
      const r = await workspaceApi.addMembersToProject(
        memberWs.id, addProjectId, userIds, addProjectRole,
      );
      setAddProjectResult(r);
      if (r.failed > 0) {
        message.warning("已加入 " + r.added + " 名，" + r.failed + " 名失败（见抽屉内提示）");
      } else if (r.skipped > 0) {
        message.warning("已加入 " + r.added + " 名，" + r.skipped + " 名已是项目成员");
      } else {
        message.success("已加入项目：" + r.added + " 名");
      }
    } catch {
      // 403（缺 project:member:manage）/ 409（项目不在本空间）/ 404 由 client 统一提示
    } finally { setMemberBusy(false); }
  };

  const reloadMembers = async (wsId: string) => {
    try {
      setMembers((await workspaceApi.members(wsId)).items);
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
      const r = await workspaceApi.setMember(memberWs.id, acc, role, memberGroupIds);
      // 6.2 软告警：超限不阻断，但要把后端那句可读提示原样递到用户眼前。
      if (r.quota_warning) message.warning(r.quota_warning);
      else message.success("成员已保存");
      setAccount("");
      setMemberGroupIds(undefined);
      await reloadMembers(memberWs.id);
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
      setSelectedMemberRowIds((prev) => prev.filter((id) => id !== m.id));
      await reloadMembers(memberWs.id);
      await load();
    } catch {
      // 409 最后一名管理员
    }
  };

  const openBatchAdd = () => {
    setBatchAccounts("");
    setBatchRole("WORKSPACE_MEMBER");
    setBatchGroupIds(undefined);
    setBatchOpen(true);
  };

  const submitBatchAdd = async () => {
    if (!memberWs) return;
    const accounts = Array.from(new Set(
      batchAccounts.split(/[\s,，;；]+/).map((s) => s.trim()).filter(Boolean),
    ));
    if (!accounts.length) {
      message.warning("先填账号（多个账号用换行、逗号或空格分隔）");
      return;
    }
    setMemberBusy(true);
    try {
      const r = await workspaceApi.batchSetMembers(memberWs.id, accounts, batchRole, batchGroupIds);
      setMemberNotice({
        failures: r.failures ?? [], notMember: [], quotaWarning: r.quota_warning ?? null,
      });
      if (r.quota_warning) message.warning(r.quota_warning);
      else if ((r.failures ?? []).length) {
        message.warning("已处理 " + (r.created + r.updated) + " 条，" + r.failures.length + " 条失败（见抽屉内提示）");
      } else message.success("成员已保存");
      setBatchOpen(false);
      await reloadMembers(memberWs.id);
      await load();
    } catch {
      // 409 最后一名管理员 / 配额硬拦截 / 参数错误：client 统一提示
    } finally { setMemberBusy(false); }
  };

  const removeSelectedMembers = () => {
    if (!memberWs || selectedMemberRowIds.length === 0) return;
    const wsId = memberWs.id;
    const ids = members
      .filter((m) => selectedMemberRowIds.includes(m.id))
      .map((m) => m.user_id);
    if (ids.length === 0) return;
    Modal.confirm({
      centered: true,
      title: "移出选中的 " + ids.length + " 名成员？",
      content: "移出后这些账号不再是本空间成员，其在本空间用户组里的归属会一并清除。",
      okText: "移出", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setMemberBusy(true);
        try {
          const r = await workspaceApi.batchRemoveMembers(wsId, ids);
          const notMember = r.not_member ?? [];
          setMemberNotice({ failures: [], notMember, quotaWarning: null });
          if (notMember.length) {
            message.warning("已移出 " + (r.removed ?? []).length + " 名，另有 "
              + notMember.length + " 名已不在本空间");
          } else message.success("已移出 " + (r.removed ?? []).length + " 名成员");
          setSelectedMemberRowIds([]);
          await reloadMembers(wsId);
          await load();
        } catch {
          // 409 最后一名管理员：client 统一提示
        } finally { setMemberBusy(false); }
      },
    });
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

  // 成员搜索：后端 members/query 没有 q 参数（一次返回全空间成员），这里在**已取回的全量**里筛。
  // 匹配账号/姓名/邮箱/手机号四列，空关键词 = 全量；切搜索回第 1 页（避免停在不存在的页上）。
  const filteredMembers = useMemo(() => {
    const ql = memberQ.trim().toLowerCase();
    if (!ql) return members;
    return members.filter((m) => [m.account, m.name, m.email, m.phone]
      .some((v) => (v ?? "").toLowerCase().includes(ql)));
  }, [members, memberQ]);

  const memberGroupOptions = useMemo(
    () => memberGroups.map((g) => ({ value: g.id, label: g.name })),
    [memberGroups],
  );

  // 0138：可加入的项目候选——只列当前调用者能管成员的空间内项目（后端逐项目投影）。
  const addProjectOptions = useMemo(
    () => memberProjects.filter((p) => p.can_manage_members === true)
      .map((p) => ({ value: p.id, label: p.name })),
    [memberProjects],
  );
  const addProjectRoleOptions = useMemo(
    () => ["MEMBER", "READONLY", "PROJECT_ADMIN"].map((v) => ({
      value: v, label: ROLE_LABELS[v] ?? v,
    })),
    [],
  );

  const memberPageCount = Math.max(1, Math.ceil(filteredMembers.length / MEMBER_PAGE_SIZE));
  const safeMemberPage = Math.min(memberPage, memberPageCount);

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

  const cols: Array<ColumnsType<WorkspaceItem>[number] & { defaultHidden?: boolean }> = [
    {
      title: "名称", dataIndex: "name", key: "name",
      render: (v: string) => <Typography.Text strong>{v}</Typography.Text>,
    },
    {
      title: "描述", dataIndex: "description", key: "description", width: 200, ellipsis: true,
      render: (v: string | null | undefined) => (
        <span className="tp-text-sm" title={v ?? undefined}>{v || "—"}</span>
      ),
    },
    {
      title: "所属组织", dataIndex: "org_name", key: "org", width: 160, defaultHidden: true,
      render: (v: string | null) => <span className="tp-text-sm">{v || "—"}</span>,
    },
    { title: "成员", dataIndex: "member_count", key: "mc", width: 80 },
    { title: "项目", dataIndex: "project_count", key: "pc", width: 80, defaultHidden: true },
    {
      title: "我的角色", dataIndex: "my_role", key: "my_role", width: 120, defaultHidden: true,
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
  // 列设置（D426 同款 ColumnSettingsPopover）：defaultHidden 只在 pref 为空时生效；
  // pref 有值时 applyColumnPrefs 已按用户勾选过滤并按 order 重排。
  const shownCols = applyColumnPrefs(cols, colPref);

  return (
    <div data-testid="tab-workspaces" className="tp-fill-body">
      {/* 与 OrgTab 同一套容器与左右分区：一张面板卡，左 = 搜索，右 = 新建空间。 */}
      <ListPanel toolbar={(<>
        <FilterBar actions={<>
          <ColumnSettingsPopover allColumns={WS_COL_CHOICES} pref={colPref} onChange={setColPref} />
          {isSysAdmin ? (
            <Button type="primary" data-testid="ws-create" onClick={openCreate}>创建工作空间</Button>
          ) : null}
        </>}>
          <Input.Search allowClear placeholder="根据名称搜索" style={{ width: 240 }}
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
            onClick: () => exportRowsCsv(rows.filter((r) => sel.selected.includes(r.id)), shownCols, "工作空间"),
          }], "workspace-batch-bar", batchBusy)}
        onRow={(r) => ({ "data-testid": "workspace-row-" + r.id } as React.HTMLAttributes<HTMLTableRowElement>)}
        rowSelection={sel.rowSelection}
        columns={shownCols}
        // 搜索是服务端条件（load 依赖 q）：被它筛空要说「筛选」而不是「还没有」。
        locale={{ emptyText: loadErr
          ? <EmptyState compact variant="error" title="工作空间没取到，以上方的加载失败提示为准" />
          : q
            ? <EmptyState compact variant="filtered" title="当前搜索条件下没有匹配的工作空间"
                primary={<Button size="small" data-testid="ws-empty-clear"
                  onClick={() => setQ("")}>清除搜索</Button>} />
            : <EmptyState compact variant="first" title="还没有工作空间"
                primary={isSysAdmin && (
                  // D1641：空态把手与工具栏「创建工作空间」同文案同门；一屏只留工具栏那枚 primary。
                  <Button size="small" data-testid="ws-create-empty"
                    onClick={openCreate}>创建工作空间</Button>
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
          <Form.Item name="description" label="描述">
            <Input.TextArea data-testid="ws-description" rows={3} maxLength={1000}
              placeholder="可选；说明这个空间的用途" />
          </Form.Item>
        </Form>
      </Modal>

      <DrawerShell title={memberWs ? `空间成员 · ${memberWs.name}` : "空间成员"}
        open={Boolean(memberWs)}
        onClose={() => { setMemberWs(null); setSelectedMemberRowIds([]); setMemberNotice(null); }}
        destroyOnHidden>
        <div data-testid="ws-member-drawer">
          {memberWs && canManage(memberWs) && (
            <Space style={{ marginBottom: 12 }} wrap>
              <Input placeholder="账号" style={{ width: 160 }} value={account}
                data-testid="ws-member-account" onChange={(e) => setAccount(e.target.value)} />
              <Select style={{ width: 140 }} value={role} data-testid="ws-member-role"
                onChange={(v) => setRole(v)} options={WORKSPACE_ROLE_OPTIONS} />
              {memberGroupOptions.length > 0 && (
                <Select mode="multiple" allowClear style={{ minWidth: 180, maxWidth: 320 }}
                  placeholder="用户组（可选，多选）" value={memberGroupIds ?? []}
                  data-testid="ws-member-groups" optionFilterProp="label"
                  options={memberGroupOptions} onChange={(v) => setMemberGroupIds(v)} />
              )}
              <Button type="primary" data-testid="ws-member-add"
                onClick={() => void addMember()}>添加/调整</Button>
              <Button data-testid="ws-member-batch-add-open" onClick={openBatchAdd}>批量添加</Button>
              {selectedMemberRowIds.length > 0 && (
                <Button danger data-testid="ws-member-batch-remove"
                  onClick={removeSelectedMembers}>移出所选（{selectedMemberRowIds.length}）</Button>
              )}
              {selectedMemberRowIds.length > 0 && addProjectOptions.length > 0 && (
                <Space size={6} wrap data-testid="ws-member-add-project-bar">
                  <Select style={{ width: 180 }} showSearch optionFilterProp="label"
                    placeholder="加入项目（空间内）" data-testid="ws-member-add-project-select"
                    value={addProjectId} onChange={setAddProjectId} options={addProjectOptions} />
                  <Select style={{ width: 120 }} data-testid="ws-member-add-project-role"
                    value={addProjectRole} onChange={setAddProjectRole}
                    options={addProjectRoleOptions} />
                  <Button data-testid="ws-member-add-project" loading={memberBusy}
                    onClick={() => void addSelectedMembersToProject()}>加入项目</Button>
                </Space>
              )}
            </Space>
          )}
          <div style={{ marginBottom: 8 }}>
            <Space wrap>
              <Input.Search allowClear placeholder="按账号/姓名/邮箱/手机号筛选" style={{ width: 280 }}
                data-testid="ws-member-search" value={memberQ}
                onChange={(e) => { setMemberQ(e.target.value); setMemberPage(1); }} />
              {memberWs && (
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="ws-member-count">
                  已取回 {members.length} 名成员（后端一次返回全量；搜索与分页在本页完成）
                </Typography.Text>
              )}
            </Space>
          </div>
          {addProjectResult && (
            <Alert
              type={addProjectResult.failed > 0 ? "warning" : "info"} showIcon closable
              style={{ marginBottom: 8 }} data-testid="ws-member-add-project-result"
              onClose={() => setAddProjectResult(null)}
              message={"加入项目结果：成功 " + addProjectResult.added + " 条，已存在 "
                + addProjectResult.skipped + " 条，失败 " + addProjectResult.failed + " 条"}
              description={(
                <div>
                  {addProjectResult.items.map((it) => (
                    <div key={it.user_id} data-testid={"ws-member-add-project-item-" + it.user_id}>
                      {(it.account ?? it.user_id) + "：" + (it.status === "added"
                        ? "已加入项目"
                        : it.status === "already_member"
                          ? (it.reason ?? "已是项目成员")
                          : (it.reason ?? "失败"))}
                    </div>
                  ))}
                </div>
              )} />
          )}
          {memberNotice && (
            <Alert type={memberNotice.failures.length || memberNotice.notMember.length ? "warning" : "info"}
              showIcon closable style={{ marginBottom: 8 }} data-testid="ws-member-notice"
              onClose={() => setMemberNotice(null)}
              message={memberNotice.quotaWarning
                ?? (memberNotice.failures.length
                  ? "部分账号未处理成功（未知账号已跳过）"
                  : memberNotice.notMember.length
                    ? "部分成员已不在本空间（按未找到处理）"
                    : "成员列表已更新")}
              description={(
                <div>
                  {memberNotice.failures.map((f, i) => (
                    <div key={i} data-testid="ws-member-failure">
                      {(f.account ?? f.user_id ?? "未知账号") + "：" + f.reason}
                    </div>
                  ))}
                  {memberNotice.notMember.map((id) => (
                    <div key={id} data-testid="ws-member-not-member">未找到成员：{id}</div>
                  ))}
                </div>
              )} />
          )}
          <Table<WorkspaceMemberRow> size="small" rowKey="id"
            dataSource={filteredMembers}
            rowSelection={memberWs && canManage(memberWs) ? {
              selectedRowKeys: selectedMemberRowIds,
              onChange: (keys) => setSelectedMemberRowIds(keys.map(String)),
            } : undefined}
            pagination={{
              current: safeMemberPage,
              pageSize: MEMBER_PAGE_SIZE,
              total: filteredMembers.length,
              showSizeChanger: false,
              onChange: (p) => setMemberPage(p),
              // 前端筛选后的匹配数（不是服务端 total）：措辞用「匹配」而不是「共 N 条」。
              showTotal: (t) => "匹配 " + t + " 名成员",
            }}
            columns={[
              { title: "账号", dataIndex: "account", key: "account",
                render: (v: string | null) => v || "—" },
              { title: "姓名", dataIndex: "name", key: "name",
                render: (v: string | null) => v || "—" },
              { title: "邮箱", dataIndex: "email", key: "email",
                render: (v: string | null) => v || "—" },
              { title: "手机号", dataIndex: "phone", key: "phone", width: 130,
                render: (v: string | null) => v || "—" },
              {
                title: "角色", dataIndex: "role_code", key: "role", width: 120,
                render: (v: string) => <Tag>{WS_ROLE_LABEL[v] ?? v}</Tag>,
              },
              { title: "用户组", key: "groups", render: (_: unknown, m: WorkspaceMemberRow) => renderMemberGroups(m) },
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
            // 这边的「添加/调整」（ws-member-add）由 canManage 门控，不像 OrgTab 那样无条件渲染。
            // 两种角色都指向同一个结论——可管理时动作住在同抽屉的账号输入行里（先填账号才谈得上
            // 添加），空态再递一枚是把同一动作画两遍；不可管理时压根没有添加权，递一枚按下去
            // 只会 403 的钮是假把手。被搜索筛空是另一态（filtered + 清除筛选把手，不混用）。
            locale={{ emptyText: members.length === 0
              ? <EmptyState compact variant="first" title="还没有成员" />
              : <EmptyState compact variant="filtered" title="当前筛选下没有匹配的成员"
                  primary={<Button size="small" data-testid="ws-member-search-clear"
                    onClick={() => { setMemberQ(""); setMemberPage(1); }}>清除筛选</Button>} /> }} />
        </div>
      </DrawerShell>

      <Modal open={batchOpen} title="批量添加/调整成员" okText="保存" cancelText="取消"
        confirmLoading={memberBusy} onOk={() => void submitBatchAdd()}
        onCancel={() => setBatchOpen(false)} destroyOnHidden width={560}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <Typography.Text type="secondary" className="tp-text-sm">
            每行一个账号（也可用逗号或空格分隔）；已存在的成员按所选角色/用户组调整。
          </Typography.Text>
          <Input.TextArea rows={4} data-testid="ws-member-batch-accounts"
            placeholder={"账号列表，例如：\nzhangsan\nlisi"}
            value={batchAccounts} onChange={(e) => setBatchAccounts(e.target.value)} />
          <Space wrap>
            <Select style={{ width: 150 }} value={batchRole} data-testid="ws-member-batch-role"
              onChange={(v) => setBatchRole(v)} options={WORKSPACE_ROLE_OPTIONS} />
            {memberGroupOptions.length > 0 && (
              <Select mode="multiple" allowClear style={{ minWidth: 200, maxWidth: 320 }}
                placeholder="用户组（可选，多选）" value={batchGroupIds ?? []}
                data-testid="ws-member-batch-groups" optionFilterProp="label"
                options={memberGroupOptions} onChange={(v) => setBatchGroupIds(v)} />
            )}
          </Space>
        </Space>
      </Modal>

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
