// 系统参数 → 基本配置（对齐 MeterSphere「系统设置 / 系统参数设置 / 基本配置」页）。
// 四个键：当前站点 URL、Prometheus 地址、Selenium Grid 地址、帮助文档地址。
// 真写后端 PUT /system-parameters（整批校验、失败零写入）；不造邮件/LDAP 等带凭据的假页签。
// 当前站点 URL 是真被消费的：保存后分享链接与 Mock 公开地址立刻按它拼（见 api/systemParams.ts）。
import { useEffect, useState } from "react";
import { Alert, Button, Card, Form, Input, Space, Tooltip, Typography, message } from "antd";
import { ReloadOutlined, SaveOutlined, ToolOutlined } from "../ui/icons";
import { PageHead } from "../layout/ProjectGate";
import PermEmpty from "../components/PermEmpty";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import { fmtTime } from "../shared/timefmt";
import LicenseSection from "../settings/LicenseSection";
import {
  KEY_LABEL, SYSTEM_PARAMETER_KEYS, primeSystemParams, siteOrigin, systemParamsApi,
  validateSystemParameters, type SystemParameterValues,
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

function Workbench() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  const canRead = can(perms, "system:info:read");
  const canUpdate = can(perms, "system:info:update");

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
  useEffect(() => { if (canRead) void load(); }, [canRead]);  // eslint-disable-line react-hooks/exhaustive-deps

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

  if (!canRead) {
    const err = new ApiErr("insufficient_permission", "缺少权限：system:info:read", 403, { perm: "system:info:read" });
    return <PermEmpty error={err} projectName={project?.name ?? "当前项目"} context="系统参数" />;
  }

  return (
    <div className="tp-fill tp-fill-body" data-testid="sysparam-workbench">
      {failed && <Alert type="error" showIcon style={{ marginBottom: 12 }}
        message="系统参数没取到（网络不通或权限变了）"
        action={<Button size="small" onClick={() => void load()}>重试</Button>} />}
      <Card loading={loading} title="基本配置" extra={(
        <Space size={8}>
          {updatedAt && <Typography.Text type="secondary" className="tp-text-sm">最近更新 {fmtTime(updatedAt)}</Typography.Text>}
          <Tooltip title="刷新"><Button size="small" icon={<ReloadOutlined />} aria-label="刷新"
            data-testid="sysparam-reload" onClick={() => void load()} /></Tooltip>
        </Space>
      )}>
        <Form form={form} layout="vertical" initialValues={EMPTY} onValuesChange={() => setDirty(true)}
          style={{ maxWidth: 720 }}>
          {SYSTEM_PARAMETER_KEYS.map((key) => (
            <Form.Item key={key} label={KEY_LABEL[key]} name={key}
              extra={<span data-testid={"sysparam-hint-" + key}>{HINT[key]}</span>}
              rules={[{ validator: (_, v: string | undefined) => {
                const err = validateSystemParameters({ ...EMPTY, [key]: v ?? "" });
                return err ? Promise.reject(new Error(err)) : Promise.resolve();
              } }]}>
              <Input data-testid={"sysparam-" + key}
                placeholder={key === "site_name" ? "TestPilot" : "https://..."}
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
            <Typography.Text type="secondary" className="tp-text-sm">当前账号只读：修改系统参数需要 system:info:update 权限。</Typography.Text>
          )}
        </Form>
      </Card>
      {/* 系统与许可原本挂在「集成与资源」Tab 上；该 Tab 拆成三个独立页后，这一块是平台级
          只读信息，与本页同门禁（system:info:read），随本页保留而不是消失。 */}
      {/* 2026-12-04 模块分隔审计：这一段夹在两张 16 间距的卡中间，自己用 20 的下边距、
          下一张卡用 12 的上边距——三张卡的缝隙是 0 / 12 / 20 三个值。统一成 16（.mt-16）。 */}
      <div className="mt-16"><LicenseSection perms={perms} /></div>
      <Card title="相关设置" className="mt-16">
        <Space direction="vertical" size={4}>
          <Typography.Text className="tp-text-sm">
            <ToolOutlined /> 邮件、LDAP、认证等带凭据的配置不在此页；本平台的通知渠道在
            「系统设置 / 通知渠道」维护，模型网关在「系统设置 / 模型配置」维护。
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
        desc="平台基础参数：站点地址、监控与远程节点地址、帮助文档入口。保存后立即生效。" />
      <Workbench />
    </div>
  );
}
