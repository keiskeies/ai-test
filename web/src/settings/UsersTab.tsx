// 平台用户（§11.4.27 Tab2，仅系统管理员可见）。
// 重置密码是「管理员设新密码」而不是「看回旧密码」：后端只存哈希，所以这里必须写清楚
// 明文不会留在平台上，靠线下转交——不写这句话，管理员会以为系统里有地方能查。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Form, Input, Modal, Popconfirm, Space, Switch, Table, Tag, Typography, message } from "antd";
import { PlusOutlined, ReloadOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { get, patch, post } from "../api/client";
import type { Page, UserRow } from "../api/api";

const PAGE = 50;

export default function UsersTab({ canCreate, canUpdate, canDisable }: {
  canCreate: boolean; canUpdate: boolean; canDisable: boolean;
}) {
  const [items, setItems] = useState<UserRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [pwFor, setPwFor] = useState<UserRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();
  const [pwForm] = Form.useForm();

  const load = useCallback(async (reset: boolean): Promise<void> => {
    setLoading(true);
    setFailed(false);
    try {
      const next = reset ? null : cursor;
      const q = new URLSearchParams({ size: String(PAGE) });
      if (next) q.set("cursor", next);
      const r = await get<Page<UserRow>>("/system/users?" + q.toString(), { silent: true });
      setItems((prev) => (next === null ? r.items : [...prev, ...r.items]));
      setCursor(r.next_cursor);
    } catch { setFailed(true); if (reset) { setItems([]); setCursor(null); } }
    finally { setLoading(false); }
  }, [cursor]);

  useEffect(() => { void load(true); }, []);
  const refresh = () => void load(true);

  async function create(): Promise<void> {
    const v = await form.validateFields();
    setSaving(true);
    try {
      await post("/system/users", v);
      message.success("用户已创建，请把密码转告本人");
      setOpen(false); form.resetFields();
      await load(true);
    } catch { /* client 已 toast */ }
    finally { setSaving(false); }
  }

  async function resetPassword(): Promise<void> {
    if (!pwFor) return;
    const v = await pwForm.validateFields();
    setSaving(true);
    try {
      await patch("/system/users/" + pwFor.id, { password: v.password });
      message.success("密码已重置，请转告本人尽快修改");
      setPwFor(null); pwForm.resetFields();
    } catch { /* client 已 toast */ }
    finally { setSaving(false); }
  }

  async function setStatus(u: UserRow, status: string): Promise<void> {
    try {
      await post("/system/users/" + u.id + "/status", { user_id: u.id, status });
      message.success(status === "active" ? "已启用" : "已停用");
      await load(true);
    } catch { await load(true); }
  }

  const cols: ColumnsType<UserRow> = [
    { title: "账号", dataIndex: "account", render: (v: string) => (
      <Typography.Text data-testid="user-account">{v}</Typography.Text>) },
    { title: "姓名", dataIndex: "name" },
    { title: "邮箱", dataIndex: "email", render: (v: string | null) => v ?? "—" },
    { title: "类型", dataIndex: "is_system_admin", width: 110, render: (v: boolean) => (
      v ? <Tag color="gold" data-testid="user-admin">平台管理员</Tag> : <Tag>普通用户</Tag>) },
    { title: "状态", dataIndex: "status", width: 88, render: (v: string) => (
      <Tag data-testid="user-status" color={v === "active" ? "green" : "red"}
        >{v === "active" ? "启用" : "停用"}</Tag>) },
    { title: "", key: "ops", width: 150, render: (_: unknown, r: UserRow) => (
      (canUpdate || canDisable) && (
        <Space size={2}>
          {canUpdate && (
            <Button size="small" type="link" data-testid="user-pw"
              onClick={() => { setPwFor(r); pwForm.resetFields(); }}>重置密码</Button>
          )}
          {canDisable && (
            <Popconfirm title={r.status === "active" ? "停用后该账号无法登录" : "恢复该账号登录"}
              okText="确定" cancelText="取消" okButtonProps={{ danger: r.status === "active" } as never}
              onConfirm={() => void setStatus(r, r.status === "active" ? "disabled" : "active")}>
              <Button size="small" type="link" danger={r.status === "active"} data-testid="user-toggle">
                {r.status === "active" ? "停用" : "启用"}
              </Button>
            </Popconfirm>
          )}
        </Space>
      )) },
  ];

  return (
    <div data-testid="tab-users">
      <Space style={{ marginBottom: 12 }}>
        {canCreate && (
          <Button type="primary" icon={<PlusOutlined />} data-testid="user-create"
            onClick={() => { setOpen(true); form.resetFields(); }}>新建用户</Button>
        )}
        <Button icon={<ReloadOutlined />} onClick={refresh} loading={loading}>刷新</Button>
      </Space>
      {failed && (
        <Alert type="warning" showIcon style={{ marginBottom: 12 }}
          message="用户列表没取到" description="可能是网络不通，点「刷新」重试" />
      )}
      <Table<UserRow> rowKey="id" size="small" loading={loading} columns={cols} dataSource={items}
        pagination={false} locale={{ emptyText: "还没有用户" }} />
      {cursor && (
        <div style={{ textAlign: "center", marginTop: 12 }}>
          <Button data-testid="users-more" onClick={() => void load(false)} loading={loading}>加载更多</Button>
        </div>
      )}
      <Modal open={open} title="新建用户" data-testid="user-modal" okText="创建" cancelText="取消"
        okButtonProps={{ loading: saving, "data-testid": "user-create-ok" } as never}
        onOk={() => void create()} onCancel={() => setOpen(false)} destroyOnClose>
        <Form form={form} layout="vertical" data-testid="user-form">
          <Form.Item name="account" label="账号" rules={[{ required: true, min: 2, max: 64 },
            { pattern: /^[a-zA-Z0-9_.-]+$/, message: "只能有字母数字 _ . -" }]}>
            <Input data-testid="user-field-account" placeholder="zhangsan" />
          </Form.Item>
          <Form.Item name="name" label="姓名" rules={[{ required: true, message: "请输入姓名" }]}>
            <Input data-testid="user-field-name" />
          </Form.Item>
          <Form.Item name="email" label="邮箱" rules={[{ type: "email", message: "邮箱格式不对" }]}>
            <Input data-testid="user-field-email" />
          </Form.Item>
          <Form.Item name="password" label="初始密码" rules={[{ required: true, min: 8, message: "至少 8 位" }]}>
            <Input.Password data-testid="user-field-password" />
          </Form.Item>
          <Form.Item name="is_system_admin" label="平台管理员" valuePropName="checked">
            <Switch data-testid="user-field-admin" />
          </Form.Item>
        </Form>
        <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 0 }}>
          新密码将告知用户，平台不保存明文（只存哈希；忘记密码同样只能重置）。
        </Typography.Paragraph>
      </Modal>
      <Modal open={pwFor !== null} title={"重置密码 · " + (pwFor?.name ?? "")} data-testid="pw-modal"
        okText="重置" cancelText="取消"
        okButtonProps={{ danger: true, loading: saving, "data-testid": "pw-ok" } as never}
        onOk={() => void resetPassword()} onCancel={() => setPwFor(null)} destroyOnClose>
        <Form form={pwForm} layout="vertical">
          <Form.Item name="password" label="新密码" rules={[{ required: true, min: 8, message: "至少 8 位" }]}>
            <Input.Password data-testid="pw-field" />
          </Form.Item>
        </Form>
        <Alert type="info" showIcon message="新密码将告知用户，平台不保存明文"
          description="重置后请通过线下渠道转给本人，并提醒尽快自助修改。" />
      </Modal>
    </div>
  );
}
