// 系统参数（平台级）前端镜像。后端 app/modules/platform_ops/services.py 的
// system_parameters_get / system_parameters_update 为准：GET /system-parameters、PUT /system-parameters。
//
// 只有四个键，且**不存任何密钥**（邮件/LDAP 等带凭据的配置不在此页——这里不造后端没有的表单）。
// site_url 是真被消费的：分享链接与 Mock 公开地址在「配置了站点地址」时用它拼，
// 没配置（或无权读取）时回落 window.location.origin。非装饰性配置。
import { create } from "zustand";
import { get, post, put } from "./client";

// D692（缺口 A3 品牌定制）：site_name 是文本键（系统显示名），其余四键是 URL 键。
export const SYSTEM_PARAMETER_KEYS = ["site_name", "site_url", "prometheus_url", "selenium_grid_url", "help_url"] as const;
/** URL 键集合：只有这些键做 http(s) URL 校验（与后端 SYSTEM_PARAMETER_URL_KEYS 逐字一致）。 */
const URL_KEYS = new Set<string>(["site_url", "prometheus_url", "selenium_grid_url", "help_url"]);
export type SystemParameterKey = (typeof SYSTEM_PARAMETER_KEYS)[number];
export type SystemParameterValues = Record<SystemParameterKey, string>;

export type SystemParametersOut = {
  values: SystemParameterValues;
  updated_at: string | null;
};

export const systemParamsApi = {
  get: () => get<SystemParametersOut>("/system-parameters", { silent: true }),
  update: (values: SystemParameterValues) => put<SystemParametersOut>("/system-parameters", { values }),
};

// ── 0130：平台级模块开关 / 显示品牌 / 全局邮件（platform_ops/services.py）────────
// 三块都挂在同一张 system_parameter kv 表上，权限同为 system:info:{read,update}。
// 词表逐字对齐后端常量（services.py: SYSTEM_MODULES / DISPLAY_THEME_STYLES /
// DISPLAY_DEFAULTS）；后端加档时两侧同改，查不到的值按原码回显。

/** 模块开关六档（对齐 platform_ops/services.py SYSTEM_MODULES 的顺序与键名）。 */
export const SYSTEM_MODULES = [
  "workstation", "track", "api", "ui", "performance", "report",
] as const;
export type SystemModuleKey = (typeof SYSTEM_MODULES)[number];
/** 模块中文名（对齐后端 SYSTEM_MODULE_LABELS，逐项同值）。 */
export const SYSTEM_MODULE_LABEL: Record<string, string> = {
  workstation: "工作台", track: "测试跟踪", api: "接口测试",
  ui: "UI 测试", performance: "性能测试", report: "报表统计",
};

export interface SystemModulesOut {
  modules: Record<string, boolean>;
  updated_at: string | null;
}

export const systemModulesApi = {
  get: () => get<SystemModulesOut>("/system/modules", { silent: true }),
  update: (modules: Record<string, boolean>) =>
    put<SystemModulesOut>("/system/modules", { modules }),
};

/** 显示主题三档（逐字等于后端 DISPLAY_THEME_STYLES）。 */
export const DISPLAY_THEME_STYLES = ["theme-default", "theme-light", "theme-customize"] as const;
/** 主题中文名：后端只对键名负责，展示名是前端文案（新增档位时按原码降级）。 */
export const DISPLAY_THEME_LABEL: Record<string, string> = {
  "theme-default": "默认主题", "theme-light": "浅色主题", "theme-customize": "自定义主题",
};
/** 后端正则 `^(#[0-9a-fA-F]{6})?$`：空串或 6 位十六进制颜色。 */
export const DISPLAY_COLOR_RE = /^(#[0-9a-fA-F]{6})?$/;

export interface SystemDisplay {
  logo: string;
  sys_title: string;
  login_image: string;
  login_logo: string;
  login_title: string;
  page_title: string;
  theme_style: string;
  theme_color: string;
  css: string;
  updated_at?: string | null;
}

export interface SystemDisplayUpdate {
  logo?: string;
  sys_title?: string;
  login_image?: string;
  login_logo?: string;
  login_title?: string;
  page_title?: string;
  theme_style?: string;
  theme_color?: string;
  css?: string;
}

export const systemDisplayApi = {
  get: () => get<SystemDisplay>("/system/display", { silent: true }),
  update: (body: SystemDisplayUpdate) => put<SystemDisplay>("/system/display", body),
};

export interface SmtpConfig {
  host: string;
  port: number | null;
  account: string;
  has_password: boolean;
  password_hint: string | null;
  from_addr: string;
  recipient: string;
  ssl: boolean;
  tls: boolean;
  updated_at: string | null;
}

/** 保存体：None/缺省 = 保留原值；字符串空串 = 清除；password 空串 = 清除口令。 */
export interface SmtpConfigUpdate {
  host?: string;
  port?: number;
  account?: string;
  password?: string;
  from_addr?: string;
  recipient?: string;
  ssl?: boolean;
  tls?: boolean;
}

export interface SmtpTestIn extends SmtpConfigUpdate {
  /** true = 连上并登录后再发一封测试邮件；false = 只验证连接与登录。 */
  send_test: boolean;
}

export interface SmtpTestOut {
  ok: boolean;
  message: string;
  sent_to: string | null;
}

export const smtpConfigApi = {
  get: () => get<SmtpConfig>("/system/smtp-config", { silent: true }),
  update: (body: SmtpConfigUpdate) => put<SmtpConfig>("/system/smtp-config", body),
  test: (body: SmtpTestIn) => post<SmtpTestOut>("/system/smtp-test", body, { silent: true }),
};

/** 前端预校验，口径与后端逐条一致（后端仍是最终裁决，整批拒绝）。返回首个错误文案，合法返回 null。 */
export function validateSystemParameters(values: SystemParameterValues): string | null {
  for (const key of SYSTEM_PARAMETER_KEYS) {
    const v = (values[key] ?? "").trim();
    if (!v) continue;
    // D692：site_name 是文本键，不做 URL 校验。
    if (!URL_KEYS.has(key)) continue;
    let u: URL;
    try { u = new URL(v); } catch { return "「" + KEY_LABEL[key] + "」必须是完整的 http(s) URL"; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return "「" + KEY_LABEL[key] + "」只支持 http / https";
    if (key === "site_url" && ((u.pathname !== "/" && u.pathname !== "") || u.search || u.hash)) {
      return "「当前站点 URL」只填协议与主机（可带端口），不要带路径、参数或锚点";
    }
  }
  return null;
}

export const KEY_LABEL: Record<SystemParameterKey, string> = {
  site_name: "系统名称",
  site_url: "当前站点 URL",
  prometheus_url: "Prometheus 地址",
  selenium_grid_url: "Selenium Grid 地址",
  help_url: "帮助文档地址",
};

// D692（缺口 A3）：siteName = 系统显示名（顶栏/侧栏品牌区消费），空回落 "TestPilot"。
type SiteUrlState = { siteUrl: string; helpUrl: string; siteName: string; loaded: boolean };

export const useSiteUrl = create<SiteUrlState>(() => ({ siteUrl: "", helpUrl: "", siteName: "", loaded: false }));

/** 系统显示名（顶栏/侧栏品牌区）。空回落 "TestPilot"（品牌锚点，不造「配了也变」的假承诺）。 */
export function siteName(): string {
  return useSiteUrl.getState().siteName || "TestPilot";
}

let bootstrapPromise: Promise<void> | null = null;

/** 登录壳挂载时拉一次；403/网络失败都静默回落（非管理员本来就读不到）。 */
export function bootstrapSiteUrl(): Promise<void> {
  if (bootstrapPromise) return bootstrapPromise;
  bootstrapPromise = systemParamsApi.get()
    .then((out) => { useSiteUrl.setState({
      siteUrl: (out.values.site_url ?? "").trim(), helpUrl: (out.values.help_url ?? "").trim(),
      siteName: (out.values.site_name ?? "").trim(), loaded: true,
    }); })
    .catch(() => { useSiteUrl.setState({ siteUrl: "", helpUrl: "", siteName: "", loaded: true }); });
  return bootstrapPromise;
}

/** 保存成功后同步缓存，别让用户刷新页面才看到分享链接变过来。 */
export function primeSystemParams(values: SystemParameterValues): void {
  useSiteUrl.setState({
    siteUrl: (values.site_url ?? "").trim(), helpUrl: (values.help_url ?? "").trim(),
    siteName: (values.site_name ?? "").trim(), loaded: true,
  });
}

/**
 * 对外可访问的站点 origin（不带末尾斜杠）。
 * 管理员配了 site_url 就用它（反向代理/容器内 origin 与外部不一致的场景），否则用当前页面 origin。
 */
export function siteOrigin(): string {
  const configured = useSiteUrl.getState().siteUrl;
  return configured ? configured.replace(/\/+$/, "") : window.location.origin;
}
