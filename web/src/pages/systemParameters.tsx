// 系统参数（对齐 MeterSphere「系统参数设置」）：基本配置 / 邮件设置 / LDAP设置 / 模块管理 / 显示设置 / 认证设置。
// 六页签的形状照抄 MS SystemParameterSetting.vue（D719）；其中 LDAP设置 与 认证设置 的真实配置
// 在「认证源」页（pages/authSources.tsx），这里只给诚实空态 + 直达链接，不另造一份表单。
// 存储与读写的仍是原来的四块：基本配置 / 模块开关 / 显示与品牌 / 全局邮件。
// 全部走平台级权限 system:info:read / system:info:update（仅系统管理员家族）。
//
// 诚实口径（D10）：
// · 基本配置只有 site_url / help_url 有真消费点；prometheus_url / selenium_grid_url 存了不生效，
//   页面原话与测试逐字钉住（改口前先接消费方）。
// · 模块开关 / 显示品牌 0130 后端只落了存储（GET/PUT /system/modules、/system/display）；
//   全仓没有前端读取方，所以这两页明说「保存后暂不改变菜单/界面」，不拿开关冒充已生效。
// · 全局邮件（GET/PUT /system/smtp-config、POST /system/smtp-test）的口令三态由接口承载：
//   不回显明文、留空=保持不变、新值=覆盖、勾选清除=清空；测试连接/发信只探测、结果不落库。
//   通知渠道的「邮箱」渠道仍读渠道自己的 SMTP 配置（notify/senders.py），两者互不覆盖。
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Alert, Button, Card, Form, Input, InputNumber, Select, Space, Switch, Tabs, Tooltip,
  Typography, message,
} from "antd";
import { ReloadOutlined, SaveOutlined, ToolOutlined } from "../ui/icons";
import { PageHead } from "../layout/ProjectGate";
import StateView from "../ui/StateView";
import PermEmpty from "../components/PermEmpty";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import { fmtTime } from "../shared/timefmt";
import {
  DISPLAY_COLOR_RE, DISPLAY_THEME_LABEL, DISPLAY_THEME_STYLES,
  KEY_LABEL, SYSTEM_MODULES, SYSTEM_MODULE_LABEL, SYSTEM_PARAMETER_KEYS,
  primeSystemParams, siteOrigin, smtpConfigApi, systemDisplayApi, systemModulesApi, systemParamsApi,
  validateSystemParameters,
  type SmtpConfig, type SmtpTestIn, type SmtpTestOut, type SystemDisplay,
  type SystemParameterValues,
} from "../api/systemParams";

// D692（缺口 A3）：site_name 是文本键（系统显示名），其余四键是 URL。
const EMPTY: SystemParameterValues = { site_name: "", site_url: "", prometheus_url: "", selenium_grid_url: "", help_url: "" };

// 四个键里 site_url / help_url 有真消费点（siteOrigin 拼外链、顶栏帮助入口），另两个**没有**：
// 全仓 grep「selenium」只有 platform_ops/models.py 的那份键白名单命中，prometheus 同理——
// 执行器起浏览器读的是 `settings.ui_browser_channel`（进程配置，不是这张表），性能报告也没接监控源。
// 所以这两句**不许**写成「填了就生效」：那是一栏为演示而存在的字段（业主口径 2）。
// 改口成「当前未接入 + 存了不生效」是本仓 D10「不许撒谎 UI」的最小正确形态；真要接，
// 接上执行器/监控源之后连同这两句一起改回来。systemParameters.test.tsx 钉着这两句。
const HINT: Record<keyof SystemParameterValues, string> = {
  // D692（缺口 A3）：系统名称只接已鉴权的顶栏/侧栏品牌区；登录页保持「TestPilot」品牌锚点
  // （登录发生在鉴权前，读不到系统参数——不造「配了登录页也变」的假承诺）。
  site_name: "系统显示名称，显示在顶栏与侧栏品牌区。留空则显示默认名「TestPilot」。登录页品牌区不受此项影响。",
  site_url: "用于拼接分享链接、Mock 公开地址等对外可访问的地址。反向代理或容器部署时浏览器 origin 可能不是外部地址，此时在此填外部入口。只填协议与主机（可带端口）。",
  prometheus_url: "监控数据源地址，格式 http(s)://主机:端口。**当前性能报告尚未接入监控源**：这个值只存下来，填了不会改变任何一屏。",
  selenium_grid_url: "UI 自动化远程节点地址，格式 http(s)://主机:端口。**当前执行器未接入远程节点**：UI 用例始终跑在服务端本地浏览器（内核由部署配置 ui_browser_channel 决定，不在这里）。这个值只存下来，填了不会改变任何一屏。",
  help_url: "配置后顶栏显示「帮助」入口并跳到此地址；留空则不显示。",
};

// D1891：基本配置输入占位对齐 MS 实测（r11sys-ms-extra.log，/setting/systemparametersetting 1440）：
// 「例如：http://localhost:8081」「例如:http://ms-prometheus:9090」「例如:http://localhost:4444」
// 「https://metersphere.io/docs/index.html」；系统名称是本地多出的字段，保留 TestPilot 占位。
// 表单标签用 MS 实测原词（无空格），校验/错误文案仍用 api/systemParams.KEY_LABEL（旧测试钉着
// /Selenium Grid/，错误句里的产品名不动）。
const BASIC_LABEL: Record<keyof SystemParameterValues, string> = {
  site_name: "系统名称",
  site_url: "当前站点URL",
  prometheus_url: "Prometheus地址",
  selenium_grid_url: "selenium-grid 地址",
  help_url: "帮助文档",
};
const BASIC_PLACEHOLDER: Record<keyof SystemParameterValues, string> = {
  site_name: "TestPilot",
  site_url: "例如：http://localhost:8081",
  prometheus_url: "例如:http://ms-prometheus:9090",
  selenium_grid_url: "例如:http://localhost:4444",
  help_url: "https://metersphere.io/docs/index.html",
};

// ── 页签 1：基本配置（原页体）────────────────────────────────────────────────

function BasicSection({ canUpdate }: { canUpdate: boolean }) {
  const [form] = Form.useForm<SystemParameterValues>();
  const [stored, setStored] = useState<SystemParameterValues>(EMPTY);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [dirty, setDirty] = useState(false);
  // 顶栏/分享链接此刻真正在用的 origin（保存前预览用它对比「保存后会变成什么」）。
  // 预览用 Form.useWatch 订阅输入：onValuesChange 里 dirty 第二次起不再变化、不触发重渲染，
  // 靠 getFieldValue 读会是旧值（浏览器验收实测）。
  const activeOrigin = siteOrigin();
  const typedSite = String(Form.useWatch("site_url", form) ?? "").trim();
  const previewOrigin = typedSite ? typedSite.replace(/\/+$/, "") : activeOrigin;

  async function load(): Promise<void> {
    setLoading(true); setFailed(false);
    try {
      const out = await systemParamsApi.get();
      const values = { ...EMPTY, ...out.values };
      setStored(values); setUpdatedAt(out.updated_at); setDirty(false);
      form.setFieldsValue(values);
    } catch { setFailed(true); } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);  // eslint-disable-line react-hooks/exhaustive-deps

  async function save(): Promise<void> {
    const v = form.getFieldsValue() as SystemParameterValues;
    const err = validateSystemParameters(v);
    if (err) { message.error(err); return; }
    setSaving(true);
    try {
      const out = await systemParamsApi.update(v);
      const values = { ...EMPTY, ...out.values };
      setStored(values); setUpdatedAt(out.updated_at); setDirty(false);
      form.setFieldsValue(values);
      primeSystemParams(values);
      message.success("系统参数已保存");
    } catch { /* client 已 toast */ } finally { setSaving(false); }
  }

  function reset(): void {
    form.setFieldsValue(stored); setDirty(false);
  }

  return (
    <Card loading={loading} title="基本配置" extra={(
      <Space size={8}>
        {updatedAt && <Typography.Text type="secondary" className="tp-text-sm">最近更新 {fmtTime(updatedAt)}</Typography.Text>}
        <Tooltip title="刷新"><Button size="small" icon={<ReloadOutlined />} aria-label="刷新"
          data-testid="sysparam-reload" onClick={() => void load()} /></Tooltip>
      </Space>
    )}>
      {failed && <Alert type="error" showIcon style={{ marginBottom: 12 }}
        message="系统参数没取到（网络不通或权限变了）"
        action={<Button size="small" onClick={() => void load()}>重试</Button>} />}
      <Form form={form} layout="vertical" initialValues={EMPTY} onValuesChange={() => setDirty(true)}
        style={{ maxWidth: 720 }}>
        {SYSTEM_PARAMETER_KEYS.map((key) => (
          <Form.Item key={key} label={BASIC_LABEL[key]} name={key}
            extra={<span data-testid={"sysparam-hint-" + key}>{HINT[key]}</span>}
            rules={[{ validator: (_, v: string | undefined) => {
              const err = validateSystemParameters({ ...EMPTY, [key]: v ?? "" });
              return err ? Promise.reject(new Error(err)) : Promise.resolve();
            } }]}>
            <Input data-testid={"sysparam-" + key}
              placeholder={BASIC_PLACEHOLDER[key]}
              allowClear maxLength={key === "site_name" ? 100 : 500} />
          </Form.Item>
        ))}
        <Form.Item label="效果预览" style={{ marginBottom: 8 }}>
          <Space direction="vertical" size={4}>
            <Typography.Text className="tp-text-sm">
              分享链接：<Typography.Text code data-testid="sysparam-preview-share">{previewOrigin}/#/share/&lt;token&gt;</Typography.Text>
            </Typography.Text>
            <Typography.Text className="tp-text-sm">
              Mock 地址：<Typography.Text code data-testid="sysparam-preview-mock">{previewOrigin}/mock/&lt;服务ID&gt;</Typography.Text>
            </Typography.Text>
            {!typedSite && (
              <Typography.Text type="secondary" className="tp-text-sm">未填写站点 URL，分享与 Mock 地址按当前地址生成。</Typography.Text>
            )}
          </Space>
        </Form.Item>
        {canUpdate && (
          <Form.Item>
            <Space>
              <Button type="primary" icon={<SaveOutlined />} loading={saving} disabled={!dirty}
                data-testid="sysparam-save" onClick={() => void save()}>保存</Button>
              <Button disabled={!dirty || saving} data-testid="sysparam-reset" onClick={reset}>重置</Button>
            </Space>
          </Form.Item>
        )}
        {!canUpdate && (
          <Typography.Text type="secondary" className="tp-text-sm">当前账号只读：修改系统参数需要更新权限。</Typography.Text>
        )}
      </Form>
    </Card>
  );
}

// ── 页签 2：模块开关（0130 GET/PUT /system/modules）─────────────────────────────

function ModulesSection({ canUpdate }: { canUpdate: boolean }) {
  const [mods, setMods] = useState<Record<string, boolean>>({});
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const normalize = (out: { modules?: Record<string, boolean> }): Record<string, boolean> => {
    const next: Record<string, boolean> = {};
    for (const m of SYSTEM_MODULES) next[m] = out.modules?.[m] !== false;
    return next;
  };

  const load = useCallback(async () => {
    setLoading(true); setFailed(false);
    try {
      const out = await systemModulesApi.get();
      const next = normalize(out);
      setMods(next); setSaved(next); setUpdatedAt(out.updated_at ?? null);
    } catch { setFailed(true); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const dirty = SYSTEM_MODULES.some((m) => (mods[m] ?? true) !== (saved[m] ?? true));

  async function save(): Promise<void> {
    setSaving(true);
    try {
      const payload: Record<string, boolean> = {};
      for (const m of SYSTEM_MODULES) payload[m] = mods[m] ?? true;
      const out = await systemModulesApi.update(payload);
      const next = normalize(out);
      setMods(next); setSaved(next); setUpdatedAt(out.updated_at ?? null);
      message.success("模块开关已保存");
    } catch { /* client 已 toast */ } finally { setSaving(false); }
  }

  return (
    <Card loading={loading} title="模块开关" extra={(
      <Space size={8}>
        {updatedAt && <Typography.Text type="secondary" className="tp-text-sm">最近更新 {fmtTime(updatedAt)}</Typography.Text>}
        <Tooltip title="刷新"><Button size="small" icon={<ReloadOutlined />} aria-label="刷新"
          data-testid="sysmodule-reload" onClick={() => void load()} /></Tooltip>
      </Space>
    )}>
      {failed && <Alert type="error" showIcon style={{ marginBottom: 12 }}
        message="模块开关没取到（网络不通或权限变了）"
        action={<Button size="small" onClick={() => void load()}>重试</Button>} />}
      {/* 诚实口径：全仓没有前端读取 /system/modules 的地方（本次 grep 实测）——
          存下来是平台级开关记录，不能写成「关掉就隐藏菜单」。接上消费方后再改这句。 */}
      <Alert type="info" showIcon style={{ marginBottom: 12 }} data-testid="sysmodule-hint"
        message="当前前端尚未读取这份平台级模块开关：保存后只会记录开关状态，不会改变现有菜单与页面显示。" />
      <Space direction="vertical" size={8} style={{ width: "100%", maxWidth: 520 }}>
        {SYSTEM_MODULES.map((m) => (
          <Space key={m} size={12} style={{ width: "100%", justifyContent: "space-between" }}>
            <Typography.Text>{SYSTEM_MODULE_LABEL[m] ?? m}</Typography.Text>
            <Switch checked={mods[m] ?? true} disabled={!canUpdate}
              data-testid={"sysmodule-" + m}
              onChange={(checked) => setMods((prev) => ({ ...prev, [m]: checked }))} />
          </Space>
        ))}
        {canUpdate ? (
          <Space style={{ marginTop: 8 }}>
            <Button type="primary" icon={<SaveOutlined />} loading={saving} disabled={!dirty}
              data-testid="sysmodule-save" onClick={() => void save()}>保存</Button>
            <Button disabled={!dirty || saving} data-testid="sysmodule-reset"
              onClick={() => setMods(saved)}>重置</Button>
          </Space>
        ) : (
          <Typography.Text type="secondary" className="tp-text-sm">当前账号只读：修改模块开关需要更新权限。</Typography.Text>
        )}
      </Space>
    </Card>
  );
}

// ── 页签 3：显示与品牌（0130 GET/PUT /system/display）──────────────────────────

const EMPTY_DISPLAY: SystemDisplay = {
  logo: "", sys_title: "", login_image: "", login_logo: "", login_title: "",
  page_title: "", theme_style: "theme-default", theme_color: "", css: "",
};

function displaySnapshot(d: SystemDisplay): string {
  return JSON.stringify([
    d.logo, d.sys_title, d.login_image, d.login_logo, d.login_title,
    d.page_title, d.theme_style, d.theme_color, d.css,
  ]);
}

function DisplaySection({ canUpdate }: { canUpdate: boolean }) {
  const [data, setData] = useState<SystemDisplay>(EMPTY_DISPLAY);
  const [saved, setSaved] = useState<SystemDisplay>(EMPTY_DISPLAY);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const normalize = (out: Partial<SystemDisplay>): SystemDisplay => ({
    logo: out.logo ?? "", sys_title: out.sys_title ?? "",
    login_image: out.login_image ?? "", login_logo: out.login_logo ?? "",
    login_title: out.login_title ?? "", page_title: out.page_title ?? "",
    theme_style: out.theme_style ?? "theme-default", theme_color: out.theme_color ?? "",
    css: out.css ?? "",
  });

  const load = useCallback(async () => {
    setLoading(true); setFailed(false);
    try {
      const out = await systemDisplayApi.get();
      const next = normalize(out);
      setData(next); setSaved(next); setUpdatedAt(out.updated_at ?? null);
    } catch { setFailed(true); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const dirty = displaySnapshot(data) !== displaySnapshot(saved);

  function update<K extends keyof SystemDisplay>(key: K, value: SystemDisplay[K]): void {
    setData((prev) => ({ ...prev, [key]: value }));
  }

  async function save(): Promise<void> {
    if (!DISPLAY_COLOR_RE.test(data.theme_color.trim())) {
      message.error("主题颜色必须是 #RRGGBB（例如 #1f6feb）或留空");
      return;
    }
    setSaving(true);
    try {
      const out = await systemDisplayApi.update({
        logo: data.logo.trim(), sys_title: data.sys_title.trim(),
        login_image: data.login_image.trim(), login_logo: data.login_logo.trim(),
        login_title: data.login_title.trim(), page_title: data.page_title.trim(),
        theme_style: data.theme_style, theme_color: data.theme_color.trim(), css: data.css,
      });
      const next = normalize(out);
      setData(next); setSaved(next); setUpdatedAt(out.updated_at ?? null);
      message.success("显示配置已保存");
    } catch { /* client 已 toast */ } finally { setSaving(false); }
  }

  return (
    <Card loading={loading} title="显示与品牌" extra={(
      <Space size={8}>
        {updatedAt && <Typography.Text type="secondary" className="tp-text-sm">最近更新 {fmtTime(updatedAt)}</Typography.Text>}
        <Tooltip title="刷新"><Button size="small" icon={<ReloadOutlined />} aria-label="刷新"
          data-testid="sysdisplay-reload" onClick={() => void load()} /></Tooltip>
      </Space>
    )}>
      {failed && <Alert type="error" showIcon style={{ marginBottom: 12 }}
        message="显示配置没取到（网络不通或权限变了）"
        action={<Button size="small" onClick={() => void load()}>重试</Button>} />}
      <Alert type="info" showIcon style={{ marginBottom: 12 }} data-testid="sysdisplay-hint"
        message="当前前端尚未读取这份显示品牌配置：保存后只会存入系统参数，登录页、顶栏、主题与页面样式暂不会随之变化。" />
      <Space direction="vertical" size={10} style={{ width: "100%", maxWidth: 720 }}>
        <div>
          <Typography.Text strong>顶部 Logo 地址</Typography.Text>
          <Input data-testid="sysdisplay-logo" maxLength={2000} value={data.logo}
            placeholder="https://..." onChange={(e) => update("logo", e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>系统标题</Typography.Text>
          <Input data-testid="sysdisplay-sys_title" maxLength={100} value={data.sys_title}
            onChange={(e) => update("sys_title", e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>登录页背景图地址</Typography.Text>
          <Input data-testid="sysdisplay-login_image" maxLength={2000} value={data.login_image}
            placeholder="https://..." onChange={(e) => update("login_image", e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>登录页 Logo 地址</Typography.Text>
          <Input data-testid="sysdisplay-login_logo" maxLength={2000} value={data.login_logo}
            placeholder="https://..." onChange={(e) => update("login_logo", e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>登录页标题</Typography.Text>
          <Input data-testid="sysdisplay-login_title" maxLength={100} value={data.login_title}
            onChange={(e) => update("login_title", e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>浏览器标签标题</Typography.Text>
          <Input data-testid="sysdisplay-page_title" maxLength={100} value={data.page_title}
            onChange={(e) => update("page_title", e.target.value)} />
        </div>
        <Space size={12} wrap>
          <div>
            <Typography.Text strong>主题风格</Typography.Text>
            <Select data-testid="sysdisplay-theme_style" style={{ width: 180 }} value={data.theme_style}
              onChange={(v) => update("theme_style", v)}
              options={DISPLAY_THEME_STYLES.map((v) => ({ value: v, label: DISPLAY_THEME_LABEL[v] ?? v }))} />
          </div>
          <div>
            <Typography.Text strong>主题色（#RRGGBB）</Typography.Text>
            <Input data-testid="sysdisplay-theme_color" maxLength={7} style={{ width: 180 }}
              placeholder="#1f6feb" value={data.theme_color}
              onChange={(e) => update("theme_color", e.target.value)} />
          </div>
        </Space>
        <div>
          <Typography.Text strong>自定义 CSS</Typography.Text>
          <Input.TextArea rows={4} data-testid="sysdisplay-css" maxLength={20000} value={data.css}
            onChange={(e) => update("css", e.target.value)} />
        </div>
        {canUpdate ? (
          <Space>
            <Button type="primary" icon={<SaveOutlined />} loading={saving} disabled={!dirty}
              data-testid="sysdisplay-save" onClick={() => void save()}>保存</Button>
            <Button disabled={!dirty || saving} data-testid="sysdisplay-reset"
              onClick={() => { setData(saved); }}>重置</Button>
          </Space>
        ) : (
          <Typography.Text type="secondary" className="tp-text-sm">当前账号只读：修改显示配置需要更新权限。</Typography.Text>
        )}
      </Space>
    </Card>
  );
}

// ── 页签 4：全局邮件（0130 GET/PUT /system/smtp-config + POST /system/smtp-test）──

interface SmtpForm {
  host: string;
  port: number | null;
  account: string;
  password: string;
  clearPassword: boolean;
  from_addr: string;
  recipient: string;
  ssl: boolean;
  tls: boolean;
}

const EMPTY_SMTP: SmtpForm = {
  host: "", port: null, account: "", password: "", clearPassword: false,
  from_addr: "", recipient: "", ssl: false, tls: false,
};

function SmtpSection({ canUpdate }: { canUpdate: boolean }) {
  const [form, setForm] = useState<SmtpForm>(EMPTY_SMTP);
  const [saved, setSaved] = useState<SmtpForm>(EMPTY_SMTP);
  const [hasPassword, setHasPassword] = useState(false);
  const [passwordHint, setPasswordHint] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<"connect" | "send" | null>(null);
  const [testResult, setTestResult] = useState<SmtpTestOut | null>(null);

  const applyOut = (out: SmtpConfig): SmtpForm => ({
    host: out.host ?? "", port: typeof out.port === "number" ? out.port : null,
    account: out.account ?? "", password: "", clearPassword: false,
    from_addr: out.from_addr ?? "", recipient: out.recipient ?? "",
    ssl: Boolean(out.ssl), tls: Boolean(out.tls),
  });

  const load = useCallback(async () => {
    setLoading(true); setFailed(false);
    try {
      const out = await smtpConfigApi.get();
      const next = applyOut(out);
      setForm(next); setSaved(next);
      setHasPassword(Boolean(out.has_password));
      setPasswordHint(out.password_hint ?? null);
      setUpdatedAt(out.updated_at ?? null);
    } catch { setFailed(true); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const dirty = JSON.stringify(form) !== JSON.stringify(saved);

  function update<K extends keyof SmtpForm>(key: K, value: SmtpForm[K]): void {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function validate(): boolean {
    if (form.ssl && form.tls) {
      message.error("SSL 与 STARTTLS 不能同时开启");
      return false;
    }
    return true;
  }

  async function save(): Promise<void> {
    if (!validate()) return;
    setSaving(true);
    try {
      const body: Parameters<typeof smtpConfigApi.update>[0] = {
        host: form.host.trim(), account: form.account.trim(),
        from_addr: form.from_addr.trim(), recipient: form.recipient.trim(),
        ssl: form.ssl, tls: form.tls,
      };
      // port 缺省 = 保持原值（后端 None 不改）；只有用户填了数字才提交。
      if (typeof form.port === "number") body.port = form.port;
      // 口令三态：勾了清除 = ""（清空）；填了新值 = 覆盖；留空 = 不带该键（保持原值）。
      if (form.clearPassword) body.password = "";
      else if (form.password) body.password = form.password;
      const out = await smtpConfigApi.update(body);
      const next = applyOut(out);
      setForm(next); setSaved(next);
      setHasPassword(Boolean(out.has_password));
      setPasswordHint(out.password_hint ?? null);
      setUpdatedAt(out.updated_at ?? null);
      message.success("全局邮件配置已保存");
    } catch { /* client 已 toast */ } finally { setSaving(false); }
  }

  async function runTest(sendTest: boolean): Promise<void> {
    if (!validate()) return;
    setTesting(sendTest ? "send" : "connect");
    try {
      const body: SmtpTestIn = {
        host: form.host.trim(), account: form.account.trim(),
        from_addr: form.from_addr.trim(), recipient: form.recipient.trim(),
        ssl: form.ssl, tls: form.tls, send_test: sendTest,
      };
      if (typeof form.port === "number") body.port = form.port;
      // 留空 = 沿用已存口令（后端空串不覆盖）；只有新输入的口令才随请求覆盖本次探测。
      if (form.password) body.password = form.password;
      setTestResult(await smtpConfigApi.test(body));
    } catch (e) {
      setTestResult({
        ok: false, message: e instanceof ApiErr ? e.message : "测试请求失败", sent_to: null,
      });
    } finally { setTesting(null); }
  }

  return (
    <Card loading={loading} title="全局邮件" extra={(
      <Space size={8}>
        {updatedAt && <Typography.Text type="secondary" className="tp-text-sm">最近更新 {fmtTime(updatedAt)}</Typography.Text>}
        <Tooltip title="刷新"><Button size="small" icon={<ReloadOutlined />} aria-label="刷新"
          data-testid="smtp-reload" onClick={() => void load()} /></Tooltip>
      </Space>
    )}>
      {failed && <Alert type="error" showIcon style={{ marginBottom: 12 }}
        message="全局邮件配置没取到（网络不通或权限变了）"
        action={<Button size="small" onClick={() => void load()}>重试</Button>} />}
      <Alert type="info" showIcon style={{ marginBottom: 12 }} data-testid="smtp-semantic-hint"
        message="全局邮件配置供本页的测试连接/测试发信使用；通知渠道里的「邮箱」渠道仍使用该渠道自己的 SMTP 配置，两者互不覆盖。" />
      <Space direction="vertical" size={10} style={{ width: "100%", maxWidth: 720 }}>
        <Space size={12} wrap align="end">
          <div>
            <Typography.Text strong>SMTP 服务器</Typography.Text>
            <Input data-testid="smtp-host" style={{ width: 260 }} maxLength={255}
              placeholder="smtp.example.com" value={form.host}
              onChange={(e) => update("host", e.target.value)} />
          </div>
          <div>
            <Typography.Text strong>端口</Typography.Text>
            <InputNumber data-testid="smtp-port" style={{ width: 120 }} min={1} max={65535}
              value={form.port ?? undefined} placeholder="465"
              onChange={(v) => update("port", typeof v === "number" ? v : null)} />
          </div>
          <div>
            <Typography.Text strong>SSL</Typography.Text>
            <div><Switch data-testid="smtp-ssl" disabled={!canUpdate} checked={form.ssl}
              onChange={(v) => update("ssl", v)} /></div>
          </div>
          <div>
            <Typography.Text strong>STARTTLS</Typography.Text>
            <div><Switch data-testid="smtp-tls" disabled={!canUpdate} checked={form.tls}
              onChange={(v) => update("tls", v)} /></div>
          </div>
        </Space>
        <div>
          <Typography.Text strong>登录账号</Typography.Text>
          <Input data-testid="smtp-account" maxLength={255} value={form.account}
            placeholder="匿名 SMTP 可留空" onChange={(e) => update("account", e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>登录口令 / 授权码</Typography.Text>
          <Input.Password data-testid="smtp-password" maxLength={500} value={form.password}
            disabled={!canUpdate || form.clearPassword}
            placeholder={hasPassword
              ? `已保存（${passwordHint ?? "****"}），留空保持不变`
              : "未设置口令（匿名 SMTP 可留空）"}
            onChange={(e) => update("password", e.target.value)} />
          {hasPassword && (
            <Space size={8} style={{ marginTop: 6 }}>
              <Switch size="small" data-testid="smtp-clear-password"
                disabled={!canUpdate} checked={form.clearPassword}
                onChange={(v) => update("clearPassword", v)} />
              <Typography.Text type="secondary" className="tp-text-sm">
                保存时清除已存口令（口令不回显明文，只给打码提示）
              </Typography.Text>
            </Space>
          )}
        </div>
        <div>
          <Typography.Text strong>发件地址</Typography.Text>
          <Input data-testid="smtp-from_addr" maxLength={255} value={form.from_addr}
            placeholder="noreply@example.com（留空则用登录账号）"
            onChange={(e) => update("from_addr", e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>测试收件人</Typography.Text>
          <Input data-testid="smtp-recipient" maxLength={1000} value={form.recipient}
            placeholder="test@example.com（发送测试邮件时必填）"
            onChange={(e) => update("recipient", e.target.value)} />
        </div>
        {canUpdate ? (
          <Space wrap>
            <Button type="primary" icon={<SaveOutlined />} loading={saving} disabled={!dirty}
              data-testid="smtp-save" onClick={() => void save()}>保存</Button>
            <Button disabled={!dirty || saving} data-testid="smtp-reset"
              onClick={() => setForm(saved)}>重置</Button>
            <Button loading={testing === "connect"} disabled={testing !== null}
              data-testid="smtp-test-connect" onClick={() => void runTest(false)}>测试连接</Button>
            <Button loading={testing === "send"} disabled={testing !== null}
              data-testid="smtp-test-send" onClick={() => void runTest(true)}>发送测试邮件</Button>
          </Space>
        ) : (
          <Typography.Text type="secondary" className="tp-text-sm">当前账号只读：修改全局邮件配置需要更新权限。</Typography.Text>
        )}
        {testResult && (
          <Alert showIcon type={testResult.ok ? "success" : "error"} data-testid="smtp-test-result"
            message={testResult.ok ? "SMTP 测试成功" : "SMTP 测试未通过"}
            description={testResult.message + (testResult.sent_to ? "（收件人：" + testResult.sent_to + "）" : "")} />
        )}
      </Space>
    </Card>
  );
}

// ── 页签：LDAP设置 / 认证设置（D719，照 MS 六页签补齐）──────────────────────────
//
// MS 的这两个页签（LdapSetting.vue / MxAuth.vue）就是认证源配置。本仓已经把 LDAP / CAS / OIDC /
// OAuth2 登录源收在一页（pages/authSources.tsx，/system/auth-sources）——同一个配置不画两份表单，
// 否则两处各存一份，用户改了这边那边还是旧值。所以这里给「空态 + 去认证源页」的直达动作。
// 两个区块都不发任何请求：没点开时系统参数页仍只有原来那四个 GET（测试 mockBackend 只回这四条）。

function LdapSection() {
  return (
    <Card title="LDAP设置">
      <StateView kind="empty" title="LDAP 登录源在「认证源」页配置"
        testId="sysparam-ldap-empty"
        desc="LDAP 凭据、字段映射与测试连接都在认证源页统一维护；这里不再重复放一份表单。"
        action={(
          <Link to="/system/auth-sources" data-testid="sysparam-ldap-link" className="tp-text-sm">
            去认证源页配置
          </Link>
        )} />
    </Card>
  );
}

function AuthSection() {
  return (
    <Card title="认证设置">
      <StateView kind="empty" title="登录认证源在「认证源」页配置"
        testId="sysparam-auth-empty"
        desc="CAS / OIDC / OAuth2 等登录源及登录入口开关都在认证源页统一维护。"
        action={(
          <Link to="/system/auth-sources" data-testid="sysparam-auth-link" className="tp-text-sm">
            去认证源页配置
          </Link>
        )} />
    </Card>
  );
}

// ── 页体 ─────────────────────────────────────────────────────────────────────

function Workbench() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  const canRead = can(perms, "system:info:read");
  const canUpdate = can(perms, "system:info:update");

  if (!canRead) {
    const err = new ApiErr("insufficient_permission", "缺少权限：system:info:read", 403, { perm: "system:info:read" });
    return <PermEmpty error={err} projectName={project?.name ?? "当前项目"} context="系统参数" />;
  }

  return (
    <div className="tp-fill tp-fill-body" data-testid="sysparam-workbench">
      <Tabs data-testid="sysparam-tabs" defaultActiveKey="basic" items={[
        { key: "basic", label: "基本配置", children: <BasicSection canUpdate={canUpdate} /> },
        { key: "smtp", label: "邮件设置", children: <SmtpSection canUpdate={canUpdate} /> },
        { key: "ldap", label: "LDAP设置", children: <LdapSection /> },
        { key: "modules", label: "模块管理", children: <ModulesSection canUpdate={canUpdate} /> },
        { key: "display", label: "显示设置", children: <DisplaySection canUpdate={canUpdate} /> },
        { key: "auth", label: "认证设置", children: <AuthSection /> },
      ]} />
      {/* 0130：授权管理的只读嵌入已移除——独立入口在「平台治理 → 授权管理」(/license)，
          一个功能只留一个入口（LicenseSection 组件本体保留给旧测试与复用）。 */}
      <Card title="相关设置" className="mt-16">
        <Space direction="vertical" size={4}>
          <Typography.Text className="tp-text-sm">
            <ToolOutlined /> 认证源（LDAP / CAS / OIDC / OAuth2）在「系统设置 / 认证源」维护，
            通知渠道在「系统设置 / 通知渠道」维护，模型网关在「系统设置 / 模型配置」维护。
          </Typography.Text>
        </Space>
      </Card>
    </div>
  );
}

export default function SystemParametersPage() {
  // 不套 ProjectGate（同组织页）：系统参数是平台级配置，不挂在任何项目下——
  // 「没选项目就不让改站点地址」是道错门。权限仍照常判：系统管理员放行，其余给诚实空态。
  return (
    <div data-testid="page-system-parameters" className="tp-fill-stack">
      <PageHead title="系统参数"
        desc="六页签：基本配置、邮件设置、LDAP设置、模块管理、显示设置、认证设置；站点地址保存后立即生效，其余配置的生效范围以各页说明为准。" />
      <Workbench />
    </div>
  );
}
