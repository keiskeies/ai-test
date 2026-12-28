// 用户组接进信息架构（G3 / 计划 6.4）：平台设置页里直接进「组织 → 用户组」。
//
// 此前用户组只藏在「组织」列表某一行的 ⋯ 菜单里（OrgTab），没有自己的入口——
// 找它的人要先知道"用户组住在组织下面"。这一页把这条路径摆平：选组织 → 看组列表
// （名称 / 说明 / 组员数 / 管理位），管理动作整套复用 OrgGroupDrawer，不再造一份
// 编辑界面（两份编辑 = 两份会漂移的校验）。
//
// 词表纪律：管理位的称呼只从 ORG_CAP_OPTIONS 推导（与 OrgGroupDrawer 的 CAP_LABEL
// 同源同法），这一页不另抄一份中文映射；词表外的 token 原样显示，不编名字。
// 范围列（用户组作用于哪些项目）是 G26 / P1，本页不开。
//
// 授权口径（后端 org_group_list 逐请求复核）：组列表要求对该组织持有
// 「管用户组」位（系统管理员 / ORG_ADMIN / 持位组员）。没有这枚位的组织照旧出现在
// 选择器里，但读组列表必然 403——所以选中它时如实说读不到，而不是演成「还没有用户组」。
//
// 0130：新增「系统/工作空间/项目用户组」面板（对齐 backend iam/group_services.py 的统一口
// /system/user-groups*）。系统管理员默认进统一面板（D1781，对齐 MS「用户组与权限」），
// 普通用户默认仍停在组织用户组视图；切到统一面板才拉统一接口；统一面板按组类型 + 作用域
// 检索、按组类型从 permission-catalog 勾权限位、
// 成员可搜索/按账号加入/移出，全局受保护组（is_global）不渲染删除把手（后端 409 复核）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Alert, Button, Checkbox, Input, Modal, Segmented, Select, Space, Switch, Table, Tag,
  Typography, message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { ReloadOutlined } from "../ui/icons";
import AdminTable from "../ui/AdminTable";
import { rowSelBatch } from "../ui/batchMenu";
import DrawerShell from "../ui/DrawerShell";
import EmptyState from "../ui/EmptyState";
import ListPanel from "../ui/ListPanel";
import RowActions from "../ui/RowActions";
import { useRowSelect } from "../ui/useRowSelect";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import { FilterBar } from "../ui/Toolbar";
import { ColumnSettingsPopover, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, type ColumnChoice } from "../shared/listFilters";
import { fmtTime } from "../shared/timefmt";
import { ApiErr, get } from "../api/client";
import { ORG_CAP, ORG_CAP_OPTIONS, hasCap, orgApi, type OrgGroupRow, type OrgItem } from "../api/org";
import {
  groupsApi, groupTypeLabel,
  type GroupMemberRow, type GroupPermItem, type GroupRow, type GroupType,
} from "../api/groups";
import { workspaceApi } from "../api/workspaces";
import type { ProjectRow } from "../api/projects";
import { useAuth } from "../auth/store";
import { can } from "../auth/perms";
import OrgGroupDrawer from "./OrgGroupDrawer";

const CAP_LABEL: Record<string, string> = Object.fromEntries(
  ORG_CAP_OPTIONS.map((o) => [o.value, o.label]),
);

// MS「用户组与权限」列表的 9 列表头（docs/ms-3.2.9-live-evidence/AUDIT-DOM.md:113）：名称 / 所属类型 / 成员 /
// 应用范围 / 创建时间 / 更新时间 / 操作人 / 描述 / 操作。权限位是 TP 的治理列，MS 没有；
// 与创建时间/更新时间/操作人一起默认收起进列设置，首屏 = 名称/所属类型/成员/应用范围/
// 描述 + 操作 = 6 格 ≤ 8。所有 9 个候选都在列设置里可勾出。
const UG_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "名称" },
  { key: "type", label: "所属类型" },
  { key: "mc", label: "成员" },
  { key: "scope", label: "应用范围" },
  { key: "created", label: "创建时间", defaultHidden: true },
  { key: "updated", label: "更新时间", defaultHidden: true },
  // D1892：MS 1440 实测首屏含「操作人」（r11sys-ms-1440-_setting_usergroup.png：名称/所属类型/
  // 成员/应用范围/创建时间/更新时间/操作人/描述/操作 9 列）；本地受「首屏 ≤8 列」门禁，
  // 只放开操作人（6→7 列），创建时间/更新时间仍默认收起，窄档整列收起（见下 narrowCols）。
  { key: "creator", label: "操作人" },
  { key: "desc", label: "描述" },
  { key: "perms", label: "权限位", defaultHidden: true },
];

// ── 0130：统一用户组面板（SYSTEM / WORKSPACE / PROJECT）────────────────────────
// 作用域下拉的数据源：工作空间 / 项目清单各自只取一次（失败可点重试，不静默假空）。
interface ScopeOpt { id: string; name: string; my_role?: string | null; my_perms?: string[] }

function UnifiedGroupsPanel({ isSystemAdmin }: { isSystemAdmin: boolean }) {
  const [groupType, setGroupType] = useState<"" | GroupType>(isSystemAdmin ? "" : "WORKSPACE");
  const [scopeId, setScopeId] = useState("");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<GroupRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [ugColPref, setUgColPref] = useColumnPrefs("user_group_unified", UG_COL_CHOICES.map((c) => c.key));
  const narrowLayout = useNarrowLayout();

  const [workspaces, setWorkspaces] = useState<ScopeOpt[]>([]);
  const [projects, setProjects] = useState<ScopeOpt[]>([]);
  const [scopeErr, setScopeErr] = useState<string | null>(null);
  const wsTried = useRef(false);
  const projTried = useRef(false);

  const loadWorkspaces = useCallback(async (force = false): Promise<void> => {
    if (wsTried.current && !force) return;
    wsTried.current = true;
    try {
      const r = await workspaceApi.list();
      setWorkspaces(r.items.map((w) => ({ id: w.id, name: w.name, my_role: w.my_role })));
      setScopeErr(null);
    } catch (e) {
      setScopeErr(e instanceof Error ? e.message : "工作空间清单没取到");
    }
  }, []);

  const loadProjects = useCallback(async (force = false): Promise<void> => {
    if (projTried.current && !force) return;
    projTried.current = true;
    try {
      const r = await fetchProjectScopes();
      setProjects(r);
      setScopeErr(null);
    } catch (e) {
      setScopeErr(e instanceof Error ? e.message : "项目清单没取到");
    }
  }, []);

  // 作用域清单只在需要时取（选到 WORKSPACE/PROJECT 或打开对应类型的表单）。
  useEffect(() => {
    if (groupType === "WORKSPACE") void loadWorkspaces();
    if (groupType === "PROJECT") void loadProjects();
  }, [groupType, loadWorkspaces, loadProjects]);

  const scopeRequired = groupType === "WORKSPACE" || groupType === "PROJECT";
  const blockedByScope = !isSystemAdmin && (!groupType || groupType === "SYSTEM" || !scopeId);

  const loadGroups = useCallback(async (): Promise<void> => {
    if (blockedByScope) {
      // 非系统管理员不指定有权作用域必 403（后端 user_group_list 口径）：不发必被拒的请求，
      // 交给页面说「请选择作用域」而不是把 403 演成系统错误。
      setRows([]); setErr(null); setDenied(false); return;
    }
    setLoading(true);
    try {
      const r = await groupsApi.list({
        groupType: groupType || null,
        scopeId: groupType === "WORKSPACE" || groupType === "PROJECT" ? scopeId : null,
        q,
      });
      setRows(r.items);
      setErr(null);
      setDenied(false);
    } catch (e) {
      setRows([]);
      if (e instanceof ApiErr && e.status === 403) { setDenied(true); setErr(null); }
      else setErr(e instanceof Error ? e.message : "用户组清单没取到");
    } finally {
      setLoading(false);
    }
  }, [blockedByScope, groupType, scopeId, q]);

  useEffect(() => { void loadGroups(); }, [loadGroups]);

  const scopeOptions = groupType === "WORKSPACE"
    ? workspaces.map((w) => ({ value: w.id, label: w.name }))
    : groupType === "PROJECT"
      ? projects.map((p) => ({ value: p.id, label: p.name }))
      : [];

  const scopeName = useCallback((id: string | null): string => {
    if (!id) return "—";
    return workspaces.find((w) => w.id === id)?.name
      ?? projects.find((p) => p.id === id)?.name
      ?? id;
  }, [workspaces, projects]);

  /** 某组（或某作用域）当前账号是否能管理：系统管理员全放行；SYSTEM 仅系统管理员；
   *  WORKSPACE 看空间清单里的 my_role === WORKSPACE_ADMIN；PROJECT 看项目 my_perms
   *  是否命中 project:user_group:manage（与后端 _require_scope_write 同一枚位）。 */
  const canManageScope = useCallback((type: string, sid: string | null): boolean => {
    if (isSystemAdmin) return true;
    if (type === "WORKSPACE") {
      return Boolean(sid && workspaces.find((w) => w.id === sid)?.my_role === "WORKSPACE_ADMIN");
    }
    if (type === "PROJECT") {
      const p = projects.find((x) => x.id === sid);
      return Boolean(p && can(p.my_perms ?? [], "project:user_group:manage"));
    }
    return false;
  }, [isSystemAdmin, workspaces, projects]);

  // ── 新建/编辑弹窗 ──────────────────────────────────────────────────────────
  const [editOpen, setEditOpen] = useState(false);
  const [editing, setEditing] = useState<GroupRow | null>(null);
  const [fName, setFName] = useState("");
  const [fDesc, setFDesc] = useState("");
  const [fType, setFType] = useState<GroupType>("SYSTEM");
  const [fScope, setFScope] = useState("");
  const [fGlobal, setFGlobal] = useState(false);
  const [fPerms, setFPerms] = useState<string[]>([]);
  const [catalog, setCatalog] = useState<GroupPermItem[]>([]);
  const [catErr, setCatErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // 新建/编辑弹窗的作用域候选按**表单里的类型**取（与页面筛选 type 无关：筛选选「全部」
  // 时新建 WORKSPACE 组照样要能选到工作空间）。
  const modalScopeOptions = fType === "WORKSPACE"
    ? workspaces.map((w) => ({ value: w.id, label: w.name }))
    : fType === "PROJECT"
      ? projects.map((p) => ({ value: p.id, label: p.name }))
      : [];

  useEffect(() => {
    if (!editOpen) return;
    if (fType === "WORKSPACE") void loadWorkspaces();
    if (fType === "PROJECT") void loadProjects();
  }, [editOpen, fType, loadWorkspaces, loadProjects]);

  useEffect(() => {
    if (!editOpen) return;
    let alive = true;
    setCatalog([]);
    setCatErr(null);
    groupsApi.permCatalog(fType)
      .then((r) => { if (alive) setCatalog(r.perms); })
      .catch((e) => {
        if (!alive) return;
        setCatalog([]);
        setCatErr(e instanceof Error ? e.message : "权限位目录没取到");
      });
    return () => { alive = false; };
  }, [editOpen, fType]);

  const permFamilies = useMemo(() => {
    const map = new Map<string, GroupPermItem[]>();
    for (const p of catalog) {
      const fam = p.key.split(":")[0] || p.key;
      const arr = map.get(fam) ?? [];
      arr.push(p);
      map.set(fam, arr);
    }
    return Array.from(map.entries());
  }, [catalog]);

  const openCreate = (): void => {
    setEditing(null);
    setFName(""); setFDesc(""); setFPerms([]); setFGlobal(false);
    const t: GroupType = groupType === "SYSTEM" || groupType === "WORKSPACE" || groupType === "PROJECT"
      ? groupType
      : (isSystemAdmin ? "SYSTEM" : "WORKSPACE");
    setFType(t);
    setFScope(t === "WORKSPACE" || t === "PROJECT" ? scopeId : "");
    setEditOpen(true);
  };

  const openEdit = (g: GroupRow): void => {
    setEditing(g);
    setFName(g.name);
    setFDesc(g.description ?? "");
    setFType(g.type as GroupType);
    setFScope(g.scope_id ?? "");
    setFGlobal(g.is_global);
    setFPerms([...g.perms]);
    setEditOpen(true);
  };

  const save = async (): Promise<void> => {
    if (saving) return;
    if (!fName.trim()) { message.warning("用户组名称不能为空"); return; }
    if (fType !== "SYSTEM" && !fScope) { message.warning("该类型用户组必须选择作用域"); return; }
    setSaving(true);
    try {
      if (editing) {
        await groupsApi.update({
          group_id: editing.id, name: fName.trim(), description: fDesc.trim() || null,
          perms: fPerms, is_global: fGlobal,
        });
        message.success("用户组已更新");
      } else {
        await groupsApi.create({
          name: fName.trim(), type: fType,
          scope_id: fType === "SYSTEM" ? null : fScope,
          description: fDesc.trim() || null, perms: fPerms, is_global: fGlobal,
        });
        message.success("用户组已创建");
      }
      setEditOpen(false);
      await loadGroups();
    } catch { /* 409 同名 / 422 权限位不合法：client 已 toast */ }
    finally { setSaving(false); }
  };

  const confirmRemove = (g: GroupRow): void => {
    // 全局受保护组不渲染删除项；这里再挡一次，防止别处误调。
    if (g.is_global) return;
    Modal.confirm({
      centered: true,
      title: "删除用户组「" + g.name + "」？",
      content: "删除后组成员关系随组清理；不影响成员的工作空间/项目成员身份。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await groupsApi.remove(g.id);
          message.success("用户组已删除");
          await loadGroups();
        } catch { /* 409 全局保护 / 403：client 已 toast */ }
      },
    });
  };

  // ── 成员抽屉 ──────────────────────────────────────────────────────────────
  const [memberGroup, setMemberGroup] = useState<GroupRow | null>(null);
  const [members, setMembers] = useState<GroupMemberRow[]>([]);
  const [memberQ, setMemberQ] = useState("");
  const [memberErr, setMemberErr] = useState<string | null>(null);
  const [memberLoading, setMemberLoading] = useState(false);
  const [memberAccount, setMemberAccount] = useState("");
  const [memberAdding, setMemberAdding] = useState(false);

  const loadMembers = useCallback(async (gid: string, kw: string): Promise<void> => {
    setMemberLoading(true);
    try {
      const r = await groupsApi.members(gid, kw);
      setMembers(r.items);
      setMemberErr(null);
    } catch (e) {
      setMembers([]);
      setMemberErr(e instanceof Error ? e.message : "用户组成员没取到");
    } finally {
      setMemberLoading(false);
    }
  }, []);

  const openMembers = (g: GroupRow): void => {
    setMemberGroup(g);
    setMembers([]);
    setMemberQ("");
    setMemberAccount("");
    setMemberErr(null);
    void loadMembers(g.id, "");
  };

  const addMember = async (): Promise<void> => {
    if (!memberGroup) return;
    const acc = memberAccount.trim();
    if (!acc) { message.warning("先填账号"); return; }
    setMemberAdding(true);
    try {
      await groupsApi.addMember({ group_id: memberGroup.id, account: acc });
      message.success("已加入用户组");
      setMemberAccount("");
      await loadMembers(memberGroup.id, memberQ);
      await loadGroups();
    } catch { /* 409 非作用域成员 / 404 账号不存在：client 已 toast */ }
    finally { setMemberAdding(false); }
  };

  const removeMember = (m: GroupMemberRow): void => {
    if (!memberGroup) return;
    Modal.confirm({
      centered: true,
      title: "把「" + (m.account ?? m.user_id) + "」移出该用户组？",
      content: "只解除组归属，保留其工作空间/项目成员身份。",
      okText: "移出", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        if (!memberGroup) return;
        try {
          await groupsApi.removeMember(memberGroup.id, m.user_id);
          message.success("已移出用户组");
          await loadMembers(memberGroup.id, memberQ);
          await loadGroups();
        } catch { /* 404：client 已 toast */ }
      },
    });
  };

  const memberHint = memberGroup?.type === "WORKSPACE"
    ? "成员须先是该工作空间的成员，否则后端会拒绝（409）。"
    : memberGroup?.type === "PROJECT"
      ? "成员须先是该项目的成员，否则后端会拒绝（409）。"
      : "系统用户组任意平台用户可加入。";

  const typeOptions = isSystemAdmin
    ? [
      { value: "", label: "全部类型" },
      { value: "SYSTEM", label: groupTypeLabel("SYSTEM") },
      { value: "WORKSPACE", label: groupTypeLabel("WORKSPACE") },
      { value: "PROJECT", label: groupTypeLabel("PROJECT") },
    ]
    : [
      { value: "WORKSPACE", label: groupTypeLabel("WORKSPACE") },
      { value: "PROJECT", label: groupTypeLabel("PROJECT") },
    ];

  const canCreateNow = isSystemAdmin || Boolean(groupType && scopeId && canManageScope(groupType, scopeId));

  const cols: Array<ColumnsType<GroupRow>[number] & { defaultHidden?: boolean }> = [
    {
      title: "名称", dataIndex: "name", key: "name",
      render: (v: string, g: GroupRow) => (
        <Space size={6} wrap>
          <Typography.Text strong>{v}</Typography.Text>
          {g.is_global && <Tag color="orange" data-testid={"ug-global-" + g.id}>全局受保护</Tag>}
        </Space>
      ),
    },
    {
      title: "所属类型", dataIndex: "type", key: "type", width: 100,
      render: (v: string) => <Tag>{groupTypeLabel(v)}</Tag>,
    },
    // MS 列序：名称 / 所属类型 / 成员 / 应用范围 /（创建时间 / 更新时间 / 操作人 默认收起）/ 描述 / 操作。
    { title: "成员", dataIndex: "member_count", key: "mc", width: 70 },
    {
      title: "应用范围", dataIndex: "scope_id", key: "scope", width: 160,
      render: (v: string | null, g: GroupRow) => (
        <span className="tp-text-sm" data-testid={"ug-scope-" + g.id}>
          {g.type === "SYSTEM" ? "全局" : scopeName(v)}
        </span>
      ),
    },
    // MS 的创建时间 / 更新时间 / 操作人（GroupRow 带这三个字段）。
    { title: "创建时间", dataIndex: "created_at", key: "created", width: 150, defaultHidden: true,
      render: (v: string | null) => <span className="tp-text-sm">{fmtTime(v) ?? "—"}</span> },
    { title: "更新时间", dataIndex: "updated_at", key: "updated", width: 150, defaultHidden: true,
      render: (v: string | null) => <span className="tp-text-sm">{fmtTime(v) ?? "—"}</span> },
    { title: "操作人", dataIndex: "created_by", key: "creator", width: 110,
      render: (v: string | null) => <span className="tp-text-sm">{v || "—"}</span> },
    {
      title: "描述", dataIndex: "description", key: "desc",
      render: (v: string | null) => <span className="tp-text-sm">{v || "—"}</span>,
    },
    {
      title: "权限位", dataIndex: "perms", key: "perms", defaultHidden: true,
      render: (v: string[]) => (v.length
        ? <Space size={4} wrap>{v.map((p) => <Tag key={p} className="tp-mono">{p}</Tag>)}</Space>
        : <span className="tp-text-sm">未授予权限位</span>),
    },
    {
      title: "", key: "ops", width: 120, fixed: "right",
      render: (_: unknown, g: GroupRow) => {
        const canManage = canManageScope(g.type, g.scope_id);
        return (
          <RowActions testId={"ug-row-actions-" + g.id}
            primary={{
              label: "成员", testId: "ug-members-" + g.id, onClick: () => openMembers(g),
            }}
            items={[
              ...(canManage ? [{
                key: "edit", label: "编辑", testId: "ug-edit-" + g.id, onClick: () => openEdit(g),
              }] : []),
              ...(canManage && !g.is_global ? [{
                key: "del", label: "删除", testId: "ug-delete-" + g.id,
                danger: true, separatorBefore: true, onClick: () => confirmRemove(g),
              }] : []),
            ]} />
        );
      },
    },
  ];
  // D1781：≤1200（1024 档实测表身 504px）收「所属类型 / 应用范围 / 描述」，只留
  // 名称/成员/操作三列 = 235+70+120=425 ≤ 504，名称不再被挤成竖排单字；列设置里的勾选不丢。
  // D1892：操作人随宽档放开，窄档与其他说明列一起收起，三列预算不变。
  const narrowCols = narrowLayout
    ? cols.filter((c) => c.key !== "type" && c.key !== "scope" && c.key !== "desc" && c.key !== "creator")
    : cols;
  const shownCols = applyColumnPrefs(narrowCols, ugColPref);

  return (
    <div data-testid="user-groups-unified">
      <ListPanel toolbar={(<>
        <FilterBar actions={(
          <Space size={8} wrap>
            <ColumnSettingsPopover allColumns={UG_COL_CHOICES} pref={ugColPref} onChange={setUgColPref} />
            <Button icon={<ReloadOutlined />} aria-label="刷新" data-testid="ug-refresh"
              loading={loading} onClick={() => void loadGroups()}>刷新</Button>
            {canCreateNow && (
              <Button type="primary" data-testid="ug-create" onClick={openCreate}>创建用户组</Button>
            )}
          </Space>
        )}>
          <Select style={{ minWidth: 150 }} value={groupType} data-testid="ug-type"
            onChange={(v) => { setGroupType(v as "" | GroupType); setScopeId(""); }}
            options={typeOptions} />
          {(groupType === "WORKSPACE" || groupType === "PROJECT") && (
            <Select style={{ minWidth: 220 }} allowClear placeholder="选择作用域"
              data-testid="ug-scope" value={scopeId || undefined}
              onChange={(v) => setScopeId(v ?? "")} options={scopeOptions} />
          )}
          {/* D1892：MS 1440/1024 实测占位逐字「根据名称搜索」（r11sys-ms-1024.log /setting/usergroup）。 */}
          <Input.Search allowClear placeholder="根据名称搜索" style={{ width: 220 }}
            data-testid="ug-search" onSearch={(v) => setQ(v)} />
        </FilterBar>
        {scopeErr && (
          <Space size={8} style={{ marginTop: 4 }} wrap>
            <Typography.Text type="danger" data-testid="ug-scope-error">{scopeErr}</Typography.Text>
            <Button size="small" data-testid="ug-scope-retry" onClick={() => {
              void loadWorkspaces(true); void loadProjects(true);
            }}>重试</Button>
          </Space>
        )}
      </>)}>
        <AdminTable<GroupRow> rowKey="id" loading={loading} dataSource={rows} columns={shownCols}
          onRow={(g) => ({ "data-testid": "ug-row-" + g.id } as React.HTMLAttributes<HTMLTableRowElement>)}
          locale={{ emptyText: denied
            ? <EmptyState compact variant="locked" testId="ug-locked"
                title="没有该范围的用户组读取权限"
                desc="当前账号不是所选作用域的成员，或无权读取该范围的用户组；换一个有权的作用域再试。" />
            : err
              ? <EmptyState compact variant="error" title="用户组没取到，以上方的加载失败提示为准"
                  primary={<Button size="small" data-testid="ug-retry"
                    onClick={() => void loadGroups()}>重试</Button>} />
              : blockedByScope
                ? <EmptyState compact variant="first" testId="ug-need-scope"
                    title="请选择工作空间或项目作用域"
                    desc="非系统管理员查看用户组必须指定自己有权的工作空间或项目。" />
                : q
                  ? <EmptyState compact variant="filtered" title="当前搜索条件下没有匹配的用户组"
                      primary={<Button size="small" data-testid="ug-clear-search"
                        onClick={() => setQ("")}>清除搜索</Button>} />
                  : <EmptyState compact variant="first" title="该范围还没有用户组"
                      desc={canCreateNow ? "新建用户组并勾选权限位，再把作用域成员加入该组。" : undefined} /> }}
        />
      </ListPanel>
      {err && !denied && !blockedByScope && (
        <Typography.Text type="danger" data-testid="ug-error" style={{ display: "block", marginTop: 8 }}>
          {err}
        </Typography.Text>
      )}

      <Modal centered open={editOpen} data-testid="ug-modal"
        title={editing ? "编辑用户组" : "新建用户组"}
        okText="保存" cancelText="取消"
        okButtonProps={{ loading: saving, "data-testid": "ug-save" } as never}
        onOk={() => void save()}
        onCancel={() => setEditOpen(false)} destroyOnHidden>
        <div data-testid="ug-form">
          <div style={{ marginBottom: 12 }}>
            <Typography.Text type="secondary">名称</Typography.Text>
            <Input data-testid="ug-name" value={fName} maxLength={128}
              onChange={(e) => setFName(e.target.value)} placeholder="例如：平台运维组" />
          </div>
          <div style={{ marginBottom: 12 }}>
            <Typography.Text type="secondary">类型</Typography.Text>
            <Select style={{ width: "100%" }} data-testid="ug-type-select" value={fType}
              disabled={Boolean(editing)}
              onChange={(v) => { setFType(v as GroupType); setFScope(""); setFPerms([]); }}
              options={[
                { value: "SYSTEM", label: groupTypeLabel("SYSTEM") + "（全平台，scope 为空）" },
                { value: "WORKSPACE", label: groupTypeLabel("WORKSPACE") },
                { value: "PROJECT", label: groupTypeLabel("PROJECT") },
              ]} />
            {editing && (
              <Typography.Text type="secondary" className="tp-text-sm">
                类型与作用域创建后不可修改。
              </Typography.Text>
            )}
          </div>
          {fType !== "SYSTEM" && (
            <div style={{ marginBottom: 12 }}>
              <Typography.Text type="secondary">
                {fType === "WORKSPACE" ? "工作空间作用域" : "项目作用域"}
              </Typography.Text>
              <Select style={{ width: "100%" }} data-testid="ug-scope-select" value={fScope || undefined}
                disabled={Boolean(editing)} showSearch optionFilterProp="label"
                onChange={(v) => setFScope(v)}
                options={modalScopeOptions} placeholder={"选择" + groupTypeLabel(fType)} />
            </div>
          )}
          <div style={{ marginBottom: 12 }}>
            <Typography.Text type="secondary">说明</Typography.Text>
            <Input.TextArea data-testid="ug-desc" value={fDesc} maxLength={2000} rows={2}
              onChange={(e) => setFDesc(e.target.value)} />
          </div>
          <div style={{ marginBottom: 12 }}>
            <Space size={8}>
              <Switch data-testid="ug-global" checked={fGlobal} onChange={setFGlobal} />
              <Typography.Text>全局受保护（勾选后不可删除）</Typography.Text>
            </Space>
          </div>
          <Typography.Text type="secondary">权限位（按前缀分族，支持整族全选）</Typography.Text>
          {catErr && (
            <Alert type="warning" showIcon style={{ marginTop: 8 }} data-testid="ug-perm-error"
              message={catErr} />
          )}
          <div data-testid="ug-perms" style={{ marginTop: 8, maxHeight: 260, overflow: "auto" }}>
            {permFamilies.map(([family, items]) => {
              const keys = items.map((i) => i.key);
              const checkedCount = keys.filter((k) => fPerms.includes(k)).length;
              return (
                <div key={family} style={{ marginBottom: 8 }} data-testid={"ug-perm-family-" + family}>
                  <Checkbox data-testid={"ug-family-" + family}
                    checked={checkedCount === keys.length && keys.length > 0}
                    indeterminate={checkedCount > 0 && checkedCount < keys.length}
                    onChange={(e) => setFPerms((prev) => (
                      e.target.checked
                        ? Array.from(new Set([...prev, ...keys]))
                        : prev.filter((p) => !keys.includes(p))
                    ))}>
                    <span className="tp-text-sm" style={{ fontWeight: 600 }}>{family}（全选）</span>
                  </Checkbox>
                  <div style={{ paddingLeft: 24 }}>
                    {items.map((i) => (
                      <Checkbox key={i.key} data-testid={"ug-perm-" + i.key}
                        checked={fPerms.includes(i.key)}
                        onChange={(e) => setFPerms((prev) => (
                          e.target.checked ? [...prev, i.key] : prev.filter((p) => p !== i.key)
                        ))}>
                        <span className="tp-text-sm">
                          {i.label === i.key ? i.key : i.label + "（" + i.key + "）"}
                        </span>
                      </Checkbox>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </Modal>

      <DrawerShell title={memberGroup ? `用户组成员 · ${memberGroup.name}` : "用户组成员"}
        open={Boolean(memberGroup)} onClose={() => setMemberGroup(null)} destroyOnHidden>
        <div data-testid="ug-members-drawer">
          <Typography.Paragraph type="secondary" className="tp-text-sm" data-testid="ug-member-hint">
            {memberHint}
          </Typography.Paragraph>
          <Space style={{ marginBottom: 12 }} wrap>
            <Input.Search allowClear placeholder="按账号或姓名搜索" style={{ width: 200 }}
              data-testid="ug-member-search"
              onSearch={(v) => { setMemberQ(v); if (memberGroup) void loadMembers(memberGroup.id, v); }} />
            <Input placeholder="要加入的账号" style={{ width: 180 }} value={memberAccount}
              data-testid="ug-member-account" onChange={(e) => setMemberAccount(e.target.value)} />
            <Button type="primary" loading={memberAdding} data-testid="ug-member-add"
              onClick={() => void addMember()}>加入用户组</Button>
          </Space>
          {memberErr && (
            <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="ug-member-error"
              message={memberErr}
              action={memberGroup ? <Button size="small" onClick={() => void loadMembers(memberGroup.id, memberQ)}>重试</Button> : undefined} />
          )}
          <Table<GroupMemberRow> size="small" rowKey="id" dataSource={members}
            loading={memberLoading} pagination={false}
            locale={{ emptyText: <EmptyState compact variant="first" title="该用户组还没有成员" /> }}
            columns={[
              { title: "账号", dataIndex: "account", key: "account", render: (v: string | null) => v ?? "—" },
              { title: "姓名", dataIndex: "name", key: "name", render: (v: string | null) => v ?? "—" },
              { title: "邮箱", dataIndex: "email", key: "email", render: (v: string | null) => v ?? "—" },
              { title: "手机号", dataIndex: "phone", key: "phone", render: (v: string | null) => v ?? "—" },
              { title: "来源", dataIndex: "source_id", key: "source", width: 100,
                render: (v: string | null) => v ?? "—" },
              {
                title: "操作", key: "ops", width: 90,
                render: (_: unknown, m: GroupMemberRow) => (
                  <Button size="small" danger data-testid={"ug-member-remove-" + m.user_id}
                    onClick={() => removeMember(m)}>移出</Button>
                ),
              },
            ]} />
        </div>
      </DrawerShell>
    </div>
  );
}

/** 项目清单取数（只读元数据；结构与 OrgTab 同源的 GET /projects?size=200）。 */
async function fetchProjectScopes(): Promise<ScopeOpt[]> {
  const r = await get<{ items: ProjectRow[] }>("/projects?size=200", { silent: true });
  return r.items.map((p) => ({
    id: p.id, name: p.name, my_role: p.my_role, my_perms: p.my_perms ?? [],
  }));
}

// ── 组织用户组视图（既有 D270 入口，锚点与文案逐字保留）────────────────────────
function OrgGroupsPanel() {
  const [orgs, setOrgs] = useState<OrgItem[]>([]);
  const [orgErr, setOrgErr] = useState<string | null>(null);
  const [orgId, setOrgId] = useState<string | null>(null);
  const [groups, setGroups] = useState<OrgGroupRow[]>([]);
  const [groupErr, setGroupErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const loadOrgs = useCallback(async (): Promise<void> => {
    try {
      const r = await orgApi.list();
      setOrgs(r.items);
      setOrgErr(null);
      // 默认停在第一个读得到组列表的组织；一个都没有时保持未选中（选择器自己会说没有）。
      setOrgId((cur) => cur && r.items.some((o) => o.id === cur) ? cur
        : (r.items.find((o) => hasCap(o, ORG_CAP.group))?.id ?? r.items[0]?.id ?? null));
    } catch (e) {
      setOrgErr((e as Error).message);
    }
  }, []);

  useEffect(() => { void loadOrgs(); }, [loadOrgs]);

  const loadGroups = useCallback(async (): Promise<void> => {
    if (!orgId) { setGroups([]); setGroupErr(null); return; }
    // 没有「管用户组」位就不发这次请求：后端 org_group_list 逐请求复核同一枚位，
    // 打过去必然 403。留一个恒 403 的请求会把「没权限」演成「系统报错」（LicenseSection 同族）。
    if (!orgs.some((o) => o.id === orgId && hasCap(o, ORG_CAP.group))) {
      setGroups([]);
      setGroupErr("你在该组织没有「" + CAP_LABEL[ORG_CAP.group] + "」位，组列表不可读");
      return;
    }
    setLoading(true);
    try {
      setGroups((await orgApi.groups(orgId)).items);
      setGroupErr(null);
    } catch (e) {
      setGroups([]);
      setGroupErr((e as Error).message);
    } finally { setLoading(false); }
  }, [orgId, orgs]);

  useEffect(() => { void loadGroups(); }, [loadGroups]);

  const org = useMemo(() => orgs.find((o) => o.id === orgId) ?? null, [orgs, orgId]);
  // 抽屉要的是完整 OrgItem（orgApi.groups 按 org.id 拉数）；没有组管理位时不打开——
  // 抽屉里每个请求都会 403，开一扇必 403 的门比不给按钮坏。
  const canManage = org !== null && hasCap(org, ORG_CAP.group);

  // 勾选列全站统一（2026-12-11）：换组织就清空勾选——组列表整体换了一批行。
  const sel = useRowSelect<OrgGroupRow>({
    rows: groups, getId: (g) => g.id, testIdPrefix: "usergroup", resetKey: orgId ?? "",
  });
  const [batchBusy, setBatchBusy] = useState(false);

  /** 批量删除：后端只有单行 /system/orgs/groups/delete，逐条串行发并逐条记账。 */
  const batchRemove = (): void => {
    const targets = groups.filter((g) => sel.selected.includes(g.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: "删除选中的 " + targets.length + " 个用户组？组员关系一并清掉。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets,
            (g) => orgApi.removeGroup(g.id).then(() => undefined),
            (g) => g.id, (g) => g.name);
          announceBatch(res, "已删除");
          sel.clear();
          await loadGroups();
        } finally { setBatchBusy(false); }
      },
    });
  };

  const cols: ColumnsType<OrgGroupRow> = [
    { title: "名称", dataIndex: "name", key: "name", render: (v: string) => <Typography.Text strong>{v}</Typography.Text> },
    {
      title: "说明", dataIndex: "description", key: "desc",
      render: (v: string | null) => <span className="tp-text-sm">{v || "—"}</span>,
    },
    { title: "组员", dataIndex: "member_count", key: "mc", width: 80 },
    {
      title: "管理位", dataIndex: "perms", key: "perms",
      render: (v: string[]) => (v.length
        ? <Space size={4} wrap>{v.map((p) => <Tag key={p}>{CAP_LABEL[p] ?? p}</Tag>)}</Space>
        : <span className="tp-text-sm">只读</span>),
    },
    {
      // 唯一动作是「管理」——整套编辑/组员都住在复用的 OrgGroupDrawer 里，
      // 行内不再摊第二套动作（单个动作按规范 §3 不包菜单）。钮开的是本组织的
      // 组管理抽屉（抽屉管整组集合），testId 按行给只是让测试锚点唯一。
      title: "", key: "ops", width: 96, render: (_: unknown, r: OrgGroupRow) => (
        canManage
          ? <Button size="small" data-testid={"user-groups-manage-" + r.id}
              onClick={() => setDrawerOpen(true)}>管理</Button>
          : <span className="tp-text-sm">—</span>
      ),
    },
  ];

  return (
    <>
      <ListPanel toolbar={(<>
        <FilterBar actions={(
          <Button icon={<ReloadOutlined />} aria-label="刷新" data-testid="user-groups-refresh"
            loading={loading} onClick={() => { void loadOrgs(); void loadGroups(); }}>刷新</Button>
        )}>
          <Select style={{ minWidth: 240 }} placeholder="选择组织" data-testid="user-groups-org"
            value={orgId ?? undefined} onChange={(v: string) => setOrgId(v)}
            options={orgs.map((o) => ({
              value: o.id,
              label: o.name + (hasCap(o, ORG_CAP.group) ? "" : "（无「" + CAP_LABEL[ORG_CAP.group] + "」位）"),
            }))} />
        </FilterBar>
        {orgErr && <Typography.Text type="danger" data-testid="user-groups-org-error">{orgErr}</Typography.Text>}
        {groupErr && (
          <Typography.Text type="danger" data-testid="user-groups-error">{groupErr}</Typography.Text>
        )}
      </>)}>
      {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：没管理位时勾选照样出现，
          但动作退化为真能用的「导出所选」，不摆一枚点了必然 403 的「批量删除」。 */}
      <AdminTable<OrgGroupRow> rowKey="id" dataSource={groups}
        batchMenu={rowSelBatch(sel.bulk, canManage
          ? [{ key: "remove", label: "批量删除", danger: true, testId: "usergroup-batch-remove", onClick: batchRemove }]
          : [{
            key: "export", label: "导出所选", testId: "usergroup-batch-export",
            onClick: () => exportRowsCsv(groups.filter((g) => sel.selected.includes(g.id)), cols, "用户组"),
          }], "usergroup-batch-bar", batchBusy)}
        onRow={(r) => ({ "data-testid": "user-groups-row-" + r.id } as React.HTMLAttributes<HTMLTableRowElement>)}
        rowSelection={sel.rowSelection}
        columns={cols}
        locale={{ emptyText: groupErr
          ? <EmptyState compact variant="error" title="用户组没取到，以上方的加载失败提示为准" />
          // orgErr 必须先判：组织没取到时 orgId 同样是 null，直接落进下面那一支就会把
          // 「取不到组织」演成「平台还没有组织」——同一屏上错误条与空态各说一套。
          : orgErr
            ? <EmptyState compact variant="error" title="组织没取到，以上方的加载失败提示为准" />
            : !orgId
              // 走到这里只剩一个成因：一个组织都没有（loadOrgs 一有返回就必置 orgId）。
              // 原先写「先选择一个组织」是撒谎的空态——选择器里根本没有可选的组织，
              // 把手也就无处可点。组织在 /orgs 建，所以把手指向那页（navTargets 契约钉得住它）。
              ? <EmptyState compact variant="first" title="还没有组织，用户组挂在组织下"
                  primary={<Link to="/orgs" data-testid="user-groups-empty-go-orgs">去组织页新建</Link>} />
              // 把手复用抽屉顶部那枚「新建用户组」（同一个 openCreate 语义，不另造表单）：
              // 开抽屉不等于替用户建组，建不建仍在抽屉里由人确认——所以它不是假门。
              // 没管理位就不给（后端 org_group_list 逐请求复核同一枚位）。
              : <EmptyState compact variant="first" title="这个组织还没有用户组"
                  primary={canManage && (
                    <Button type="primary" data-testid="user-groups-empty-create"
                      onClick={() => setDrawerOpen(true)}>新建用户组</Button>
                  )} /> }} />
      </ListPanel>

      {/* 编辑整套复用 OrgGroupDrawer（org-group-* 测试锚点随抽屉原样生效）。 */}
      <OrgGroupDrawer org={canManage && drawerOpen ? org : null}
        onClose={() => setDrawerOpen(false)} onChanged={() => void loadGroups()} />
    </>
  );
}

export default function UserGroupsTab() {
  const { user } = useAuth();
  const isSystemAdmin = Boolean(user?.is_system_admin);
  // 系统管理员默认进「系统/工作空间/项目用户组」统一面板（MS「用户组与权限」的形态）；
  // 普通用户仍停在组织用户组（统一面板里他们还要先选作用域）。仍可手动切回。
  const [mode, setMode] = useState<"org" | "unified">(isSystemAdmin ? "unified" : "org");
  return (
    <div data-testid="user-groups-tab" className="tp-fill-body">
      <div style={{ marginBottom: 8 }}>
        <Segmented data-testid="user-groups-mode" value={mode}
          onChange={(v) => setMode(v as "org" | "unified")}
          options={[
            { label: "组织用户组", value: "org" },
            { label: "系统/工作空间/项目用户组", value: "unified" },
          ]} />
      </div>
      {mode === "org" ? <OrgGroupsPanel /> : <UnifiedGroupsPanel isSystemAdmin={isSystemAdmin} />}
    </div>
  );
}
