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
import { authProviderApi } from "../api/authSources";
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
    // 0130：用户字段映射（对齐 MS LdapSetting 的 mapping）。后端 config 是自由 dict
    // （auth_provider_services.encrypt_config 不白名单键），用 user_* 前缀与既有
    // user_base / user_filter 同族；一期适配器不读它，页面已明示占位实现。
    { key: "user_mapping", label: "用户字段映射（mapping）" },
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
  // 0130：测试连接 / 测试登录（可不落库地携带当前表单 config；结果只上屏不写回）。
  const [testing, setTesting] = useState<"connect" | "login" | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string; detail: string } | null>(null);
  const [testAccount, setTestAccount] = useState("");
  const [testPassword, setTestPassword] = useState("");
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

  function resetTest(): void {
    setTesting(null); setTestResult(null); setTestAccount(""); setTestPassword("");
  }

  function openCreate(): void {
    setCreating(true); setEditing(null);
    resetTest();
    form.resetFields();
    form.setFieldsValue({
      provider_type: registeredTypes[0] ?? "ldap", name: "",
      enabled: false, login_entry_enabled: false, sort_order: 0,
    });
  }
  function openEdit(row: AuthProviderRow): void {
    setCreating(false); setEditing(row);
    resetTest();
    form.resetFields();
    form.setFieldsValue({
      provider_type: row.provider_type, name: row.name,
      enabled: row.enabled, login_entry_enabled: row.login_entry_enabled, sort_order: row.sort_order,
      ...(row.config as Record<string, string>),
    });
  }
  function closeEditor(): void { setEditing(null); setCreating(false); resetTest(); form.resetFields(); }

  /** 当前表单 → 提交给后端的 config（保存与测试连接/登录共用同一份，避免两处字段漂移）。 */
  function collectConfig(ptype: string, v: Record<string, unknown>): Record<string, string> {
    const config: Record<string, string> = {};
    for (const f of CONFIG_FIELDS[ptype] ?? []) config[f.key] = String(v[f.key] ?? "");
    return config;
  }

  async function save(): Promise<void> {
    const v = form.getFieldsValue() as Record<string, unknown>;
    const ptype = String(v.provider_type ?? "");
    const config = collectConfig(ptype, v);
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

  /** 0130 测试连接：携带当前未保存表单的 config；结果不落库，只上屏。 */
  async function testConnect(): Promise<void> {
    const v = form.getFieldsValue() as Record<string, unknown>;
    const ptype = String(v.provider_type ?? "");
    setTesting("connect"); setTestResult(null);
    try {
      const out = await authProviderApi.testConnect(ptype, collectConfig(ptype, v));
      setTestResult({
        ok: out.ok, message: out.message,
        detail: out.target ? "探测目标：" + out.target : "",
      });
    } catch (e) {
      setTestResult({
        ok: false, message: e instanceof ApiErr ? e.message : "测试连接请求失败", detail: "",
      });
    } finally { setTesting(null); }
  }

  /** 0130 测试登录：走适配器 authenticate（一期占位适配器如实返回未通过）。 */
  async function testLogin(): Promise<void> {
    const acc = testAccount.trim();
    if (!acc || !testPassword) { message.warning("先填测试账号和密码"); return; }
    const v = form.getFieldsValue() as Record<string, unknown>;
    const ptype = String(v.provider_type ?? "");
    setTesting("login"); setTestResult(null);
    try {
      const out = await authProviderApi.testLogin(
        ptype, acc, testPassword, collectConfig(ptype, v));
      setTestResult({
        ok: out.ok, message: out.message,
        detail: out.user
          ? "认证用户：" + out.user.name + (out.user.email ? "（" + out.user.email + "）" : "")
          : "",
      });
    } catch (e) {
      setTestResult({
        ok: false, message: e instanceof ApiErr ? e.message : "测试登录请求失败", detail: "",
      });
    } finally { setTesting(null); }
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
                extra={f.key === "user_mapping"
                  ? "如 {\"username\":\"uid\",\"name\":\"sn\",\"email\":\"mail\"}；随配置保存，当前一期适配器为占位实现，暂不参与登录"
                  : f.secret ? "敏感值：保存后只打码回显，不再原样返回" : undefined}>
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
            {canUpdate && (
              <div style={{ marginBottom: 12 }}>
                <Space wrap style={{ marginBottom: 8 }}>
                  <Button data-testid="authsources-test-connect" loading={testing === "connect"}
                    onClick={() => void testConnect()}>测试连接</Button>
                  <Input style={{ width: 160 }} placeholder="测试账号" value={testAccount}
                    data-testid="authsources-test-account"
                    onChange={(e) => setTestAccount(e.target.value)} />
                  <Input.Password style={{ width: 160 }} placeholder="测试密码" value={testPassword}
                    data-testid="authsources-test-password"
                    onChange={(e) => setTestPassword(e.target.value)} />
                  <Button data-testid="authsources-test-login" loading={testing === "login"}
                    onClick={() => void testLogin()}>测试登录</Button>
                </Space>
                <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginBottom: 8 }}>
                  测试只携带当前表单里的未保存配置（不落库）：测试连接只探测目标可达性；
                  测试登录走认证适配器，一期占位适配器会如实返回未通过。
                </Typography.Paragraph>
                {testResult && (
                  <Alert showIcon style={{ marginBottom: 8 }} data-testid="authsources-test-result"
                    type={testResult.ok ? "success" : "error"}
                    message={testResult.message}
                    description={testResult.detail || undefined} />
                )}
              </div>
            )}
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
