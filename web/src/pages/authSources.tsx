// 认证源（缺口 G24，设计 §4.3；对齐 MeterSphere「系统设置 / 认证 / LDAP 设置」页）。
//
// 平台级配置（不是项目级）：每个认证提供者（LDAP / CAS / OIDC / OAuth2）一行配置。
// 一期是 stub：配置能存、能回显（敏感键打码），但登录页的 SSO 入口点了不真连——
// 后端适配器 authenticate() 一期返回 None（见 backend/app/modules/iam/providers/）。
// 所以这里**不许**写成「填了就能登录」：那是 D10「不许撒谎 UI」要禁的假门。
// 诚实口径：配置保存成功 = 「配置已存」；SSO 入口是否真能登录 = 另一回事（一期不能）。
//
// 权限：system:auth:read / system:auth:create / system:auth:update / system:auth:delete
// （仅系统管理员，同 system:user:* / system:org:* 口径）。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Card, Form, Input, InputNumber, Modal, Select, Space, Switch, Table, Tag, Typography, message } from "antd";
import { PageHead } from "../layout/ProjectGate";
import PermEmpty from "../components/PermEmpty";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, del, get, patch, post } from "../api/client";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";

/** 认证提供者类型 → 中文名（一期四个；后端注册表 AUTH_PROVIDER_REGISTRY 的键）。 */
const PROVIDER_LABEL: Record<string, string> = {
  ldap: "LDAP", cas: "CAS", oidc: "OIDC", oauth2: "OAuth2",
};

type AuthProviderRow = {
  id: string;
  provider_type: string;
  name: string;
  enabled: boolean;
  login_entry_enabled: boolean;
  config: Record<string, unknown>;
  sort_order: number;
};

type ListOut = { items: AuthProviderRow[]; registered_types: string[] };

/** 各提供者的配置键（键名对齐后端适配器 docstring；一期只存不消费）。secret=敏感键，后端加密+打码回显。 */
const CONFIG_FIELDS: Record<string, { key: string; label: string; secret?: boolean }[]> = {
  ldap: [
    { key: "url", label: "LDAP 地址" },
    { key: "manager_dn", label: "管理员 DN" },
    { key: "manager_password", label: "管理员密码", secret: true },
    { key: "user_base", label: "用户 Base DN" },
    { key: "user_filter", label: "用户过滤模板" },
  ],
  cas: [
    { key: "server_url", label: "CAS 服务地址" },
    { key: "service_url", label: "回调地址" },
  ],
  oidc: [
    { key: "issuer", label: "Issuer" },
    { key: "client_id", label: "Client ID" },
    { key: "client_secret", label: "Client Secret", secret: true },
    { key: "redirect_uri", label: "回调地址" },
  ],
  oauth2: [
    { key: "authorize_url", label: "授权地址" },
    { key: "token_url", label: "Token 地址" },
    { key: "client_id", label: "Client ID" },
    { key: "client_secret", label: "Client Secret", secret: true },
    { key: "redirect_uri", label: "回调地址" },
  ],
};

function Workbench() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  const canRead = can(perms, "system:auth:read");
  const canCreate = can(perms, "system:auth:create");
  const canUpdate = can(perms, "system:auth:update");
  const canDelete = can(perms, "system:auth:delete");

  const [rows, setRows] = useState<AuthProviderRow[]>([]);
  const [registeredTypes, setRegisteredTypes] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<AuthProviderRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [form] = Form.useForm();
  // Form.useWatch 必须在任何提前 return 之前调用（react-hooks/rules-of-hooks）。
  // 它只在编辑表单渲染时被消费（editorFields），但 hook 本身要无条件调用。
  const editorType = String(Form.useWatch("provider_type", form) ?? "");
  const editorFields = CONFIG_FIELDS[editorType] ?? [];

  const load = useCallback(async () => {
    setLoading(true); setFailed(false);
    try {
      const out = await get<ListOut>("/system/auth-providers");
      setRows(out.items ?? []);
      setRegisteredTypes(out.registered_types ?? []);
    } catch { setFailed(true); } finally { setLoading(false); }
  }, []);
  useEffect(() => { if (canRead) void load(); }, [canRead, load]);

  function openCreate(): void {
    setCreating(true); setEditing(null);
    form.resetFields();
    form.setFieldsValue({
      provider_type: registeredTypes[0] ?? "ldap", name: "",
      enabled: false, login_entry_enabled: false, sort_order: 0,
    });
  }
  function openEdit(row: AuthProviderRow): void {
    setCreating(false); setEditing(row);
    form.resetFields();
    form.setFieldsValue({
      provider_type: row.provider_type, name: row.name,
      enabled: row.enabled, login_entry_enabled: row.login_entry_enabled, sort_order: row.sort_order,
      ...(row.config as Record<string, string>),
    });
  }
  function closeEditor(): void { setEditing(null); setCreating(false); form.resetFields(); }

  async function save(): Promise<void> {
    const v = form.getFieldsValue() as Record<string, unknown>;
    const ptype = String(v.provider_type ?? "");
    const fields = CONFIG_FIELDS[ptype] ?? [];
    const config: Record<string, string> = {};
    for (const f of fields) config[f.key] = String(v[f.key] ?? "");
    try {
      if (creating) {
        await post("/system/auth-providers", {
          provider_type: ptype, name: String(v.name ?? ""),
          enabled: Boolean(v.enabled), login_entry_enabled: Boolean(v.login_entry_enabled),
          config, sort_order: Number(v.sort_order ?? 0),
        });
        message.success("认证源已创建");
      } else if (editing) {
        await patch("/system/auth-providers/" + encodeURIComponent(editing.provider_type), {
          name: String(v.name ?? ""),
          enabled: Boolean(v.enabled), login_entry_enabled: Boolean(v.login_entry_enabled),
          config, sort_order: Number(v.sort_order ?? 0),
        });
        message.success("认证源已保存");
      }
      closeEditor();
      void load();
    } catch { /* client 已 toast */ }
  }

  async function remove(row: AuthProviderRow): Promise<void> {
    // 删除挂 ⋯ 菜单（RowActions 危险项置底）。菜单项点击没有 DOM 确认位，
    // 用 Modal.confirm 保住「删除前确认」语义（同 adbCases.tsx:307 的先例）。
    Modal.confirm({
      centered: true,
      title: `删除认证源「${row.name}」？`,
      content: "删除后该认证源的配置一并清除，登录页的对应 SSO 入口也会消失。",
      okText: "删除", okButtonProps: { danger: true, "data-testid": "authsources-del-ok" },
      cancelText: "取消",
      onOk: async () => {
        try {
          await del("/system/auth-providers/" + encodeURIComponent(row.provider_type),
            { provider_type: row.provider_type });
          message.success("认证源已删除");
          void load();
        } catch { /* client 已 toast */ }
      },
    });
  }

  if (!canRead) {
    const err = new ApiErr("insufficient_permission", "缺少权限：system:auth:read", 403, { perm: "system:auth:read" });
    return <PermEmpty error={err} projectName={project?.name ?? "当前项目"} context="认证源" />;
  }
  return (
    <div className="tp-fill tp-fill-body" data-testid="authsources-workbench">
      <PageHead title="认证源" desc="配置 LDAP / CAS / OIDC / OAuth2 登录源（一期 stub：配置可存，SSO 登录暂未接通）" />
      {failed && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }}
          message="认证源列表没取到（网络不通或权限变了）"
          action={<Button size="small" onClick={() => void load()}>重试</Button>} />
      )}
      <Card loading={loading} title="认证提供者" extra={(
        <Space size={8}>
          {canCreate && (
            <Button type="primary" size="small" data-testid="authsources-create" onClick={openCreate}>
              新建认证源
            </Button>
          )}
        </Space>
      )}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          一期说明：这里的配置能保存、能回显（敏感值打码），但登录页的 SSO 入口点了不会真连——
          后端认证适配器一期是 stub。要真接通 SSO 登录，需二期接真实 LDAP/SSO 服务器。
        </Typography.Paragraph>
        <Table<AuthProviderRow>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={rows}
          locale={{ emptyText: (
            <EmptyState
              title="还没有认证源"
              desc="新建一个 LDAP / CAS / OIDC / OAuth2 认证源，配置登录参数。"
              primary={canCreate ? (
                <Button size="small" data-testid="authsources-empty-create" onClick={openCreate}>新建认证源</Button>
              ) : undefined}
            />
          ) }}
          columns={[
            { title: "类型", dataIndex: "provider_type", key: "provider_type",
              render: (t: string) => (
                <Tag data-testid={"authsources-type-" + t}>{PROVIDER_LABEL[t] ?? t}</Tag>
              ) },
            { title: "名称", dataIndex: "name", key: "name" },
            { title: "启用", dataIndex: "enabled", key: "enabled", width: 80,
              render: (b: boolean) => (b ? <Tag color="green">启用</Tag> : <Tag>停用</Tag>) },
            { title: "登录入口", dataIndex: "login_entry_enabled", key: "login_entry_enabled", width: 90,
              render: (b: boolean) => (b ? <Tag color="blue">显示</Tag> : <Tag>隐藏</Tag>) },
            { title: "排序", dataIndex: "sort_order", key: "sort_order", width: 70 },
            { title: "操作", key: "ops", width: 120, render: (_: unknown, row: AuthProviderRow) => (
              <RowActions testId={"authsources-row-actions-" + row.provider_type}
                primary={canUpdate ? {
                  label: "编辑", testId: "authsources-edit-" + row.provider_type,
                  onClick: () => openEdit(row),
                } : undefined}
                items={canDelete ? [{
                  key: "del", label: "删除", danger: true, separatorBefore: true,
                  testId: "authsources-delete-" + row.provider_type,
                  onClick: () => remove(row),
                }] : []}
              />
            ) },
          ]}
        />
      </Card>

      {(editing || creating) && (
        <Card title={creating ? "新建认证源" : "编辑认证源"} style={{ marginTop: 16 }}
          extra={<Button size="small" onClick={closeEditor}>收起</Button>}>
          <Form form={form} layout="vertical" style={{ maxWidth: 560 }}>
            <Form.Item label="类型" name="provider_type" rules={[{ required: true }]}>
              <Select
                data-testid="authsources-provider-type"
                disabled={!creating}
                options={registeredTypes.map((t) => ({ value: t, label: PROVIDER_LABEL[t] ?? t }))}
              />
            </Form.Item>
            <Form.Item label="名称" name="name" rules={[{ required: true, message: "请输入名称" }]}>
              <Input data-testid="authsources-name" placeholder="如：企业 LDAP" maxLength={128} />
            </Form.Item>
            {editorFields.map((f) => (
              <Form.Item key={f.key} label={f.label} name={f.key}
                extra={f.secret ? "敏感值：保存后只打码回显，不再原样返回" : undefined}>
                <Input data-testid={"authsources-field-" + f.key} placeholder={f.key} maxLength={500} />
              </Form.Item>
            ))}
            <Form.Item label="启用" name="enabled" valuePropName="checked">
              <Switch data-testid="authsources-enabled" />
            </Form.Item>
            <Form.Item label="登录页显示入口" name="login_entry_enabled" valuePropName="checked"
              extra="开启后登录页会显示该提供者的 SSO 入口（一期点了不真连）">
              <Switch data-testid="authsources-login-entry" />
            </Form.Item>
            <Form.Item label="排序" name="sort_order">
              <InputNumber data-testid="authsources-sort" min={0} style={{ width: 120 }} />
            </Form.Item>
            <Space>
              <Button type="primary" data-testid="authsources-save" onClick={() => void save()}>保存</Button>
              <Button onClick={closeEditor}>取消</Button>
            </Space>
          </Form>
        </Card>
      )}
    </div>
  );
}

export default function AuthSourcesPage() {
  return <Workbench />;
}
