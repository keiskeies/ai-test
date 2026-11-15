// 项目成员（§11.4.27 Tab1）。
// 「添加」按账号/姓名搜索而不是让人粘 UUID：UUID 的唯一来源 /system/users 是平台权限，
// 项目管理员拿不到——所以后端开了 GET /project-member-candidates 这条项目范围内的查找。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Form, Modal, Popconfirm, Select, Space, Table, Tag, Tooltip, Typography, message } from "antd";
import { PlusOutlined, ReloadOutlined, SearchOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { del, get, put } from "../api/client";
import type { CandidateRow, MemberRow, Page, RoleRow } from "../api/api";

export default function MembersTab({ projectId, canManage, selfId, onChanged }: {
  projectId: string; canManage: boolean; selfId: string;
  /** 成员或角色变了就通知外层重取项目 my_perms（改的是自己时按钮必须立刻跟着变） */
  onChanged?: () => void;
}) {
  const [rows, setRows] = useState<MemberRow[]>([]);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [cands, setCands] = useState<CandidateRow[]>([]);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [role, setRole] = useState<string>("MEMBER");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setFailed(false);
    try {
      const m = await get<{ items: MemberRow[] }>("/projects/" + projectId + "/members", { silent: true });
      setRows(m.items);
      const r = await get<{ items: RoleRow[] }>("/roles", { silent: true });
      setRoles(r.items);
    } catch { setFailed(true); }
    finally { setLoading(false); }
  }, [projectId]);

  useEffect(() => { void load(); }, [load]);

  async function search(q: string): Promise<void> {
    setSearching(true);
    try {
      const r = await get<Page<CandidateRow>>("/project-member-candidates?project_id="
        + encodeURIComponent(projectId) + "&q=" + encodeURIComponent(q) + "&size=20", { silent: true });
      setCands(r.items);
    } catch { setCands([]); }
    finally { setSearching(false); }
  }

  async function add(): Promise<void> {
    if (!picked) { message.warning("先选一个用户"); return; }
    setSaving(true);
    try {
      await put("/projects/" + projectId + "/members/" + picked, { role_code: role });
      message.success("已添加成员");
      setOpen(false); setPicked(null);
      await load();
      onChanged?.();
    } catch { /* client 已 toast */ }
    finally { setSaving(false); }
  }

  async function changeRole(userId: string, code: string): Promise<void> {
    try {
      await put("/projects/" + projectId + "/members/" + userId, { role_code: code });
      message.success("角色已更新");
      await load();
      onChanged?.();
    } catch { await load(); }
  }

  const roleName = (code: string) => roles.find((r) => r.code === code)?.name ?? code;

  const cols: ColumnsType<MemberRow> = [
    { title: "账号", dataIndex: "account", render: (v: string | null, r: MemberRow) => (
      <Space size={6}>
        <Typography.Text data-testid="member-account">{v ?? r.user_id.slice(0, 8)}</Typography.Text>
        {r.user_id === selfId && <Tag color="blue">我</Tag>}
      </Space>) },
    { title: "姓名", dataIndex: "name", render: (v: string | null) => v ?? "—" },
    { title: "角色", dataIndex: "role_code", width: 210, render: (v: string, r: MemberRow) => (
      canManage ? (
        <Select size="small" style={{ width: 180 }} value={v} data-testid="member-role"
          onChange={(c) => void changeRole(r.user_id, c)}
          options={roles.map((x) => ({ value: x.code, label: x.name }))} />
      ) : (
        <Tag data-testid="member-role-static">{roleName(v)}</Tag>
      )) },
    { title: "", key: "ops", width: 80, render: (_: unknown, r: MemberRow) => (
      canManage && (
        <Popconfirm title="把该成员移出项目？" okText="移出" cancelText="取消"
          onConfirm={() => void remove(r.user_id)}
          okButtonProps={{ danger: true, "data-testid": "member-remove-ok" } as never}>
          <Button size="small" type="text" danger data-testid="member-remove">移出</Button>
        </Popconfirm>
      )) },
  ];

  async function remove(userId: string): Promise<void> {
    try {
      await del("/projects/" + projectId + "/members/" + userId);
      message.success("已移出");
      await load();
      onChanged?.();
    } catch { await load(); }
  }

  return (
    <div data-testid="tab-members">
      <Space style={{ marginBottom: 12 }}>
        {canManage && (
          <Button type="primary" icon={<PlusOutlined />} data-testid="member-add"
            onClick={() => { setOpen(true); setPicked(null); void search(""); }}>添加成员</Button>
        )}
        <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>刷新</Button>
      </Space>
      {failed && (
        <Alert type="warning" showIcon style={{ marginBottom: 12 }} message="成员列表没取到"
          description="可能是网络不通或角色刚被改动，点「刷新」重试" />
      )}
      <Table<MemberRow> rowKey="id" size="small" loading={loading} columns={cols} dataSource={rows}
        pagination={false} locale={{ emptyText: "还没有成员" }} />
      <Modal open={open} title="添加成员" data-testid="member-modal" okText="加入项目" cancelText="取消"
        okButtonProps={{ loading: saving, "data-testid": "member-add-ok" } as never}
        onOk={() => void add()} onCancel={() => setOpen(false)} destroyOnClose>
        <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
          按账号或姓名搜索平台用户；已有权限的人可以直接选，标「已在项目」的改了角色即可。
        </Typography.Paragraph>
        <Select showSearch filterOption={false} notFoundContent={searching ? "搜索中…" : "没有匹配的用户"}
          style={{ width: "100%" }} placeholder="输入账号或姓名" data-testid="member-candidate"
          suffixIcon={<SearchOutlined />} onSearch={(q) => void search(q)} value={picked}
          onChange={(v) => setPicked(v)} loading={searching}
          options={cands.map((c) => ({ value: c.id, label: c.account + " · " + c.name
            + (c.is_member ? "（已在项目）" : "") }))} />
        <div style={{ marginTop: 12 }}>
          <Typography.Text type="secondary">角色</Typography.Text>
          <Select style={{ width: "100%", marginTop: 4 }} value={role} data-testid="member-new-role"
            onChange={setRole} options={roles.map((x) => ({ value: x.code,
              label: <Tooltip title={(x.perms ?? []).join(" ")}>{x.name}</Tooltip> }))} />
        </div>
      </Modal>
    </div>
  );
}
