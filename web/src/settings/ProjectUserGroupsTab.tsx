// 项目用户组与权限（0130，对齐 MS UserGroup / EditUserGroup / GroupMember）。
// 端点：GET/POST /project-user-groups*（project:user_group:read / manage）。
// 能力：
//   ① 列表（名称/描述/成员数/权限位/操作，按名称搜索）；
//   ② 新建/编辑抽屉（名称/说明/权限位勾选；权限位候选来自 /role-perm-tree 并过滤掉
//      system:/auth: 前缀与非法形状——与后端 PROJECT_GROUP_DENY_PREFIXES/_PERM_RE 同口径，
//      不在前端硬编码权限位清单）；
//   ③ 删除（全局受保护组不画删除把手；后端仍会 409 复核）；
//   ④ 成员抽屉（查看/加入/移出；加入对象来自项目成员列表，非项目成员后端 409）。
// 诚实口径：无读权限画 locked；取失败画 error（含重试）；空列表画 first。
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert, Button, Checkbox, Input, Modal, Select, Space, Tag, Typography, message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import AdminTable from "../ui/AdminTable";
import DrawerShell from "../ui/DrawerShell";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import StateView from "../ui/StateView";
import { get, ApiErr } from "../api/client";
import {
  projectGroupsApi, type ProjectGroup, type ProjectGroupMember,
} from "../api/projectGroups";
import type { MemberRow } from "../api/api";
import type { PermTreeNode } from "./RolesTab";

// 与后端 group_services.PROJECT_GROUP_DENY_PREFIXES / _PERM_RE 同口径（项目组不承载平台位）。
const DENY_PREFIXES = ["system:", "auth:"];
const PERM_RE = /^[a-z][a-z0-9_]*(:[a-z][a-z0-9_]*){1,3}$/;

/** 从权限树里取可授予项目的权限位（叶子完整位），按族分组展示。 */
export function projectPermOptions(nodes: PermTreeNode[]): Array<{ key: string; family: string }> {
  const out: Array<{ key: string; family: string }> = [];
  for (const fam of nodes) {
    for (const c of fam.children ?? []) {
      if (!PERM_RE.test(c.key)) continue;
      if (DENY_PREFIXES.some((p) => c.key.startsWith(p))) continue;
      out.push({ key: c.key, family: fam.title || fam.key });
    }
  }
  return out;
}

function GroupDrawer({ projectId, open, editing, canManage, onClose, onSaved }: {
  projectId: string;
  open: boolean;
  editing: ProjectGroup | null;
  canManage: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [perms, setPerms] = useState<string[]>([]);
  const [options, setOptions] = useState<Array<{ key: string; family: string }>>([]);
  const [permErr, setPermErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? "");
    setDesc(editing?.description ?? "");
    setPerms(editing?.perms ?? []);
    setPermErr(null);
    let alive = true;
    void get<{ nodes?: PermTreeNode[] }>(
      "/role-perm-tree?project_id=" + encodeURIComponent(projectId), { silent: true })
      .then((t) => { if (alive) setOptions(projectPermOptions(t.nodes ?? [])); })
      .catch((e) => {
        if (!alive) return;
        setOptions([]);
        setPermErr(e instanceof ApiErr ? e.message : "权限位目录没取到");
      });
    return () => { alive = false; };
  }, [open, editing, projectId]);

  const grouped = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const o of options) {
      const arr = map.get(o.family) ?? [];
      arr.push(o.key);
      map.set(o.family, arr);
    }
    return Array.from(map.entries());
  }, [options]);

  const save = async (): Promise<void> => {
    if (!name.trim()) { message.warning("用户组名称不能为空"); return; }
    setSaving(true);
    try {
      if (editing) {
        await projectGroupsApi.update(projectId, editing.id, {
          name: name.trim(), description: desc.trim() || null, perms,
        });
        message.success("项目用户组已更新");
      } else {
        await projectGroupsApi.create(projectId, {
          name: name.trim(), description: desc.trim() || null, perms,
        });
        message.success("项目用户组已创建");
      }
      onSaved();
      onClose();
    } catch { /* client 已 toast */ }
    finally { setSaving(false); }
  };

  return (
    <DrawerShell title={editing ? "编辑项目用户组" : "新建项目用户组"}
      open={open} onClose={onClose} destroyOnHidden>
      <div data-testid="project-group-drawer">
        <div style={{ marginBottom: 12 }}>
          <Typography.Text type="secondary">名称</Typography.Text>
          <Input data-testid="project-group-name" value={name} disabled={!canManage}
            onChange={(e) => setName(e.target.value)} placeholder="如：测试工程师组" />
        </div>
        <div style={{ marginBottom: 12 }}>
          <Typography.Text type="secondary">说明</Typography.Text>
          <Input.TextArea data-testid="project-group-desc" value={desc} disabled={!canManage}
            onChange={(e) => setDesc(e.target.value)} autoSize={{ minRows: 2, maxRows: 4 }} />
        </div>
        <Typography.Text type="secondary">权限位（勾选的位会与成员角色位取并集）</Typography.Text>
        {permErr && (
          <Alert type="warning" showIcon style={{ marginTop: 8 }} data-testid="project-group-perm-error"
            message={permErr} />
        )}
        <div data-testid="project-group-perms" style={{ marginTop: 8 }}>
          {grouped.length === 0 && !permErr && (
            <Typography.Text type="secondary" className="tp-text-sm">没有可选的项目权限位</Typography.Text>
          )}
          {grouped.map(([family, keys]) => (
            <div key={family} style={{ marginBottom: 8 }}>
              <Typography.Text className="tp-text-sm" strong>{family}</Typography.Text>
              <Checkbox.Group value={perms} disabled={!canManage}
                onChange={(vals) => setPerms(vals as string[])}
                style={{ display: "block", marginTop: 4 }}>
                {keys.map((k) => (
                  <Checkbox key={k} value={k} data-testid={"project-group-perm-" + k}
                    style={{ width: 280 }}>{k}</Checkbox>
                ))}
              </Checkbox.Group>
            </div>
          ))}
        </div>
        {canManage && (
          <Space style={{ marginTop: 12 }}>
            <Button type="primary" loading={saving} data-testid="project-group-save"
              onClick={() => void save()}>保存</Button>
            <Button onClick={onClose}>取消</Button>
          </Space>
        )}
      </div>
    </DrawerShell>
  );
}

function GroupMembersDrawer({ projectId, group, canManage, onClose, onChanged }: {
  projectId: string;
  group: ProjectGroup | null;
  canManage: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [items, setItems] = useState<ProjectGroupMember[]>([]);
  const [q, setQ] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [memberOpts, setMemberOpts] = useState<Array<{ value: string; label: string }>>([]);
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async (gid: string, kw: string) => {
    setLoading(true);
    try {
      const r = await projectGroupsApi.members(projectId, gid, kw);
      setItems(r.items);
      setErr(null);
    } catch (e) {
      setItems([]);
      setErr(e instanceof ApiErr ? e.message : "用户组成员没取到");
    } finally { setLoading(false); }
  }, [projectId]);

  const loadCandidates = useCallback(async () => {
    if (!canManage) return;
    try {
      const r = await get<{ items: MemberRow[] }>(
        "/projects/" + encodeURIComponent(projectId) + "/members", { silent: true });
      setMemberOpts(r.items.map((m) => ({
        value: m.user_id,
        label: (m.account ?? m.user_id.slice(0, 8)) + " · " + (m.name ?? "—"),
      })));
    } catch { setMemberOpts([]); }
  }, [projectId, canManage]);

  useEffect(() => {
    if (!group) { setItems([]); setErr(null); setPicked(undefined); return; }
    setQ("");
    void load(group.id, "");
    void loadCandidates();
  }, [group, load, loadCandidates]);

  const add = async (): Promise<void> => {
    if (!group) return;
    if (!picked) { message.warning("先选一个项目成员"); return; }
    setAdding(true);
    try {
      await projectGroupsApi.addMember(projectId, group.id, picked);
      message.success("已加入用户组");
      setPicked(undefined);
      await load(group.id, q);
      onChanged();
    } catch { /* client 已 toast */ }
    finally { setAdding(false); }
  };

  const remove = async (userId: string): Promise<void> => {
    if (!group) return;
    try {
      await projectGroupsApi.removeMember(projectId, group.id, userId);
      message.success("已移出用户组");
      await load(group.id, q);
      onChanged();
    } catch { /* client 已 toast */ }
  };

  return (
    <DrawerShell title={group ? `组成员 · ${group.name}` : "组成员"}
      open={Boolean(group)} onClose={onClose} destroyOnHidden>
      {group && (
        <div data-testid="project-group-members-drawer">
          <Space style={{ marginBottom: 12 }} wrap>
            <Input.Search allowClear placeholder="按账号或姓名搜索" style={{ width: 200 }}
              data-testid="project-group-member-search"
              onSearch={(v) => { setQ(v); void load(group.id, v); }} />
            {canManage && (
              <>
                <Select showSearch style={{ width: 220 }} placeholder="选择项目成员"
                  data-testid="project-group-member-select" value={picked}
                  onChange={setPicked} options={memberOpts} optionFilterProp="label" />
                <Button type="primary" loading={adding} data-testid="project-group-member-add"
                  onClick={() => void add()}>加入用户组</Button>
              </>
            )}
          </Space>
          {err && (
            <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="project-group-members-error"
              message={err} action={<Button size="small" loading={loading}
                onClick={() => void load(group.id, q)}>重试</Button>} />
          )}
          {!err && items.length === 0 && !loading && (
            <EmptyState compact variant="first" title="该用户组还没有成员"
              desc="从上方选择项目成员加入；非项目成员需先在「项目成员」里加入项目。" />
          )}
          <div data-testid="project-group-member-list">
            {items.map((m) => (
              <div key={m.id} className="tp-quota-row" style={{ display: "flex", gap: 8,
                alignItems: "center", padding: "6px 0", borderBottom: "1px solid var(--tp-border)" }}
                data-testid={"project-group-member-" + m.user_id}>
                <span style={{ flex: 1 }}>
                  {m.account ?? m.user_id.slice(0, 8)} · {m.name ?? "—"}
                  <Typography.Text type="secondary" className="tp-text-sm">
                    {m.email ? "　" + m.email : ""}{m.phone ? "　" + m.phone : ""}
                  </Typography.Text>
                </span>
                {canManage && (
                  <Button size="small" danger type="link" data-testid={"project-group-member-remove-" + m.user_id}
                    onClick={() => void remove(m.user_id)}>移出</Button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </DrawerShell>
  );
}

export default function ProjectUserGroupsTab({ projectId, canManage }: {
  projectId: string;
  canManage: boolean;
}) {
  const [groups, setGroups] = useState<ProjectGroup[]>([]);
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<ProjectGroup | null>(null);
  const [membersFor, setMembersFor] = useState<ProjectGroup | null>(null);

  const load = useCallback(async (kw: string): Promise<void> => {
    setLoading(true);
    setDenied(false);
    try {
      const r = await projectGroupsApi.list(projectId, kw);
      setGroups(r.items);
      setErr(null);
    } catch (e) {
      setGroups([]);
      setErr(e instanceof ApiErr ? e.message : "项目用户组没取到");
      setDenied(e instanceof ApiErr && e.status === 403);
    } finally { setLoading(false); }
  }, [projectId]);

  useEffect(() => { void load(""); }, [load]);

  const confirmDelete = (g: ProjectGroup): void => {
    Modal.confirm({
      centered: true,
      title: `删除项目用户组「${g.name}」？`,
      content: "删除后组成员关系随组清理；不影响成员的项目成员身份与角色。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await projectGroupsApi.remove(projectId, g.id);
          message.success("项目用户组已删除");
          await load(q);
        } catch { /* client 已 toast */ }
      },
    });
  };

  const cols: ColumnsType<ProjectGroup> = [
    { title: "名称", key: "name", dataIndex: "name", render: (v: string) => (
      <Typography.Text strong>{v}</Typography.Text>) },
    { title: "说明", key: "desc", dataIndex: "description", width: 220,
      render: (v: string | null) => <span className="tp-text-sm">{v || "—"}</span> },
    { title: "成员数", key: "members", dataIndex: "member_count", width: 90 },
    { title: "权限位", key: "perms", width: 260, render: (_: unknown, g) => (
      (g.perms ?? []).length === 0
        ? <Typography.Text type="secondary" className="tp-text-sm">未授予权限位</Typography.Text>
        : <Space size={4} wrap>{g.perms.map((p) => <Tag key={p} className="tp-mono">{p}</Tag>)}</Space>
    ) },
    { title: "", key: "ops", width: 120, fixed: "right", render: (_: unknown, g) => (
      <RowActions testId={"project-group-row-actions-" + g.id}
        primary={canManage ? {
          label: "编辑", testId: "project-group-edit-" + g.id,
          onClick: () => { setEditing(g); setDrawerOpen(true); },
        } : {
          label: "成员", testId: "project-group-members-" + g.id,
          onClick: () => setMembersFor(g),
        }}
        items={[
          ...(canManage ? [{
            key: "members", label: "组成员", testId: "project-group-members-" + g.id,
            onClick: () => setMembersFor(g),
          }] : []),
          ...(canManage && !g.is_global ? [{
            key: "delete", label: "删除", danger: true, testId: "project-group-delete-" + g.id,
            separatorBefore: true, onClick: () => confirmDelete(g),
          }] : []),
        ]} />
    ) },
  ];

  if (denied) {
    return (
      <div className="tp-fill" data-testid="project-groups-locked">
        <StateView kind="locked" title="没有项目用户组读取权限"
          desc="查看与维护项目用户组需要 project:user_group:read；需要开通请联系项目管理员。" />
      </div>
    );
  }

  return (
    <div data-testid="tab-project-user-groups" className="tp-fill-tab">
      <Space style={{ marginBottom: 12 }} wrap>
        <Input.Search allowClear placeholder="按用户组名称搜索" style={{ width: 240 }}
          data-testid="project-group-search" onSearch={(v) => { setQ(v); void load(v); }} />
        <Button loading={loading} data-testid="project-group-refresh" onClick={() => void load(q)}>刷新</Button>
        {canManage && (
          <Button type="primary" data-testid="project-group-create"
            onClick={() => { setEditing(null); setDrawerOpen(true); }}>新建用户组</Button>
        )}
      </Space>
      {err && (
        <Alert type="warning" showIcon style={{ marginBottom: 12 }} data-testid="project-group-error"
          message={"项目用户组没取到：" + err}
          action={<Button size="small" loading={loading} onClick={() => void load(q)}>重试</Button>} />
      )}
      <AdminTable<ProjectGroup> rowKey="id" loading={loading} dataSource={groups} columns={cols}
        onRow={(g) => ({ "data-testid": "project-group-row-" + g.id } as React.HTMLAttributes<HTMLTableRowElement>)}
        locale={{ emptyText: err
          ? <EmptyState compact variant="error" title="项目用户组没取到，以上方的加载失败提示为准" />
          : q
            ? <EmptyState compact variant="filtered" title="当前搜索条件下没有匹配的用户组"
                primary={<Button size="small" onClick={() => { setQ(""); void load(""); }}>清除搜索</Button>} />
            : <EmptyState compact variant="first" title="还没有项目用户组"
                desc={canManage ? "新建一个用户组并勾选权限位，再把项目成员加入该组。" : undefined} /> }} />
      <GroupDrawer projectId={projectId} open={drawerOpen} editing={editing} canManage={canManage}
        onClose={() => { setDrawerOpen(false); setEditing(null); }}
        onSaved={() => void load(q)} />
      <GroupMembersDrawer projectId={projectId} group={membersFor} canManage={canManage}
        onClose={() => setMembersFor(null)} onChanged={() => void load(q)} />
    </div>
  );
}
