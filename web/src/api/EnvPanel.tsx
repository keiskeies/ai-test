// 环境下拉 + 环境与全局配置管理（§7.5 分层变量）。
// 变量优先级：请求内写死 > 环境 vars > 项目全局配置；这里把两层都摊开，避免用户猜哪层生效。
import { useCallback, useEffect, useRef, useState } from "react";
import AdminTable, { type AdminTableProps } from "../ui/AdminTable";
import RowActions, { type RowOperatorItem } from "../ui/RowActions";
import DrawerShell from "../ui/DrawerShell";
import { Alert, Button, Checkbox, Col, Input, InputNumber, List, Row, Select, Space, Switch, Tabs, Tag, Tooltip, Typography, message, Modal } from "antd";
import { CopyOutlined, DeleteOutlined, DownloadOutlined, EditOutlined, PlusOutlined, SettingOutlined, UploadOutlined } from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { del, get, patch, post, ApiErr } from "./client";
import PermEmpty from "../components/PermEmpty";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import EnvGroupsPanel from "../settings/EnvGroupsPanel";
import { PairTable } from "./RequestEditor";
import type { Assertion, ExtractorRow, Pair } from "./req";
import type { EnvRow, Page } from "./api";
import { downloadBlob, FileTextPicker } from "./ImportWizard";
import { projectAssetsApi, type ScriptRow } from "./projectAssets";
import AssertionEditor from "./AssertionEditor";
import ExtractorListEditor, { cleanExtractors } from "./ExtractorListEditor";
import { fileApi } from "./filelib";
import {
  AMQP_PORT_DEFAULT, DB_DEFAULT_PORTS, DB_TYPES, DUBBO_PORT_DEFAULT, MQTT_KEEPALIVE_DEFAULT,
  MQTT_PORT_DEFAULT, SSH_KNOWN_HOSTS, SSH_PORT_DEFAULT, TCP_DEFAULTS, WS_DEFAULTS,
  parseEnvAmqp, parseEnvDatabases, parseEnvDubbo, parseEnvMqtt, parseEnvSsh, parseEnvTcp,
  parseEnvWs,
  type DbType, type EnvAmqpConnection, type EnvDatabase, type EnvDubboConnection,
  type EnvMqttConnection, type EnvSshConnection, type EnvSshKnownHosts, type EnvTcpOptions,
  type EnvWsOptions,
} from "./envConfig";
import ModalShell from "../ui/ModalShell";
import EnvHistoryDrawer from "./EnvHistoryDrawer";
import {
  ENV_CSV_DEFAULT_DELIMITER, ENV_LIST_MODES, ENV_VAR_TYPES, MAX_ENV_VAR_DEFS,
  cleanVarDefs, exportVarDefsText, mergeVarDefs, parseVarDefs, parseVarDefsText,
  validateVarDefs,
  type EnvListMode, type EnvVarDef, type EnvVarType,
} from "./envVars";

type Rows = Pair[];
const toRows = (ps: unknown): Rows => (Array.isArray(ps) ? (ps as Pair[]).map((p) => [p[0] ?? "", p[1] ?? ""]) : []);
const toPairs = (rs: Rows): Pair[] => rs.filter((p) => p[0].trim() !== "").map((p) => [p[0].trim(), p[1]]);

// ── C-4：保存时的三条行级校验（空名 / 同作用域重名 / base_url 协议头）────────────────
// 设计口径（业主拍板的问题都在注释里留了理由）：
// · 校验时机 = 点保存，不是逐键：PairTable 没有逐行错误槽位，逐键标红要改共享组件
//   （RequestEditor 不归本页管），且编辑中途「半个名字」被标红纯属噪音。保存前跑一次，
//   命中就**不发请求**（错误就地画在对应表下方 + toast 兜底，Tab 切走也能看见）。
// · 校验对象 = toPairs 之前的原始行：与「实际会发出去什么」严格一致——空键空值行沿用
//   旧契约静默可丢（EnvPanel.test.tsx ③ 钉着），空键有值行才是需要指路的错误。
// · 错误文案只从 ENV_SAVE_ERR 这一处词表取：格式统一为「第 N 行 + 问题 + 下一步」，
//   base_url 那条带正确格式示例，改的人不用猜。
// · 重名判定按作用域分开：变量名**区分大小写**（${token} 与 ${Token} 是两条引用，
//   后端变量解析按字面键查），请求头名**不区分大小写**（RFC 7230 §3.2 field-line
//   case-insensitive，Content-Type 与 content-type 在 HTTP 层就是同一个头，
//   两行同时发出去行为未定义）。所以 header 用 toLowerCase 折叠后查重。
// · base_url 规则只落在「真的会被当 URL 用」的地方：变量表里名为 base_url 的键
//   （各协议页签都没有叫 base_url 的输入字段，它只以变量名存在——已核对 TCP/WS/SSH/
//   MQTT/AMQP/Dubbo 各段字段），以及全局配置的 VAR 作用域。空值同样拦：toPairs 会
//   把 ["base_url",""] 原样发出，展开后拼出的正是这次要防的半截地址。
export const ENV_SAVE_ERR = {
  emptyName: (row: number) => `第 ${row} 行名为空但填了值——请补上名称，或删掉这一行（名为空的行不会被保存）。`,
  dupVar: (row: number, key: string) => `第 ${row} 行变量名「${key}」与前面的行重复（变量名区分大小写）——请改成不同的名字，或删掉多余的一行。`,
  dupHeader: (row: number, key: string) => `第 ${row} 行请求头名「${key}」与前面的行重复（请求头名不区分大小写，Content-Type 与 content-type 是同一个头）——请改成不同的名字，或删掉多余的一行。`,
  badBaseUrl: (row: number) => `第 ${row} 行 base_url 的值要以 http:// 或 https:// 开头（如 http://127.0.0.1:9999）——请改成完整地址。`,
} as const;

export type PairIssue = { scope: "var" | "header"; row: number; msg: string };

/** 对一组原始键值行跑三条规则；返回按行序排列的问题清单（重名只标后出现的那行，
 *  指认「要动的是这一行」，前一份保持干净）。scope 决定查重折叠与 base_url 规则是否生效。 */
export function validatePairRows(rows: Rows, scope: "var" | "header"): PairIssue[] {
  const issues: PairIssue[] = [];
  const fold = (k: string) => (scope === "header" ? k.toLowerCase() : k);
  rows.forEach(([k, v], i) => {
    const key = k.trim();
    const row = i + 1; // 报错用 1 起的行号：表格里第几行就报第几行
    if (!key) {
      // 空键空值 = 旧契约的静默空行；空键有值 = 会被 toPairs 丢掉的数据，必须指路。
      if (v.trim() !== "") issues.push({ scope, row, msg: ENV_SAVE_ERR.emptyName(row) });
      return;
    }
    for (let j = 0; j < i; j++) {
      const pk = rows[j][0].trim();
      if (pk && fold(pk) === fold(key)) {
        issues.push({ scope, row, msg: scope === "header" ? ENV_SAVE_ERR.dupHeader(row, key) : ENV_SAVE_ERR.dupVar(row, key) });
        break; // 只报一次：对着同一行报「和 2、5 都重」是刷屏
      }
    }
    if (scope === "var" && key === "base_url") {
      const val = v.trim();
      if (!/^https?:\/\//i.test(val)) issues.push({ scope, row, msg: ENV_SAVE_ERR.badBaseUrl(row) });
    }
  });
  return issues;
}

/** toast 兜底文案：屏上报全（行内），toast 只端前两条 + 「另有 N 处」。 */
const issuesToast = (xs: PairIssue[]) =>
  "保存已拦下：" + xs.slice(0, 2).map((i) => i.msg).join("；") + (xs.length > 2 ? `；另有 ${xs.length - 2} 处` : "");

/** 行内错误渲染：画在对应 PairTable 正下方（同一 tp-formgroup 里，视线不用跳）。 */
function PairIssues({ testId, issues }: { testId: string; issues: PairIssue[] }) {
  if (!issues.length) return null;
  return (
    <div data-testid={testId}>
      {issues.map((i) => (
        <Typography.Text key={i.row + i.msg} type="danger" className="tp-text-sm" style={{ display: "block" }}>
          {i.msg}
        </Typography.Text>
      ))}
    </div>
  );
}
const sortEnvs = (xs: EnvRow[]) => [...xs].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));

/** D923：环境列表的「环境域名」（对齐 MS 的列表列）。口径与「域名」页签 / 保存时一致：
 * config.domains 是 [[模块, url]] 二元组，模块为空的那行是默认域名；没有默认域名就取第一条
 * 非空 url；再没有就退回环境变量 base_url（老环境的唯一地址来源）；都没有画「—」，
 * 不拿空串冒充域名。 */
function envDomainText(e: EnvRow): string {
  const cfg = e.config && typeof e.config === "object" ? (e.config as Record<string, unknown>) : {};
  const ds = Array.isArray(cfg.domains) ? (cfg.domains as unknown[]) : [];
  const rows = ds.filter((d): d is unknown[] => Array.isArray(d));
  const url = (d: unknown[]) => (typeof d[1] === "string" ? d[1].trim() : "");
  const dflt = rows.find((d) => (d[0] === "" || d[0] == null) && url(d) !== "");
  if (dflt) return url(dflt);
  const any = rows.find((d) => url(d) !== "");
  if (any) return url(any);
  const vars = Array.isArray(cfg.vars) ? (cfg.vars as unknown[]) : [];
  const base = vars.find((v): v is unknown[] => Array.isArray(v) && v[0] === "base_url" && typeof v[1] === "string" && v[1].trim() !== "");
  if (base) return String(base[1]).trim();
  return "—";
}

interface ModNodeLite { id: string; name: string; children?: ModNodeLite[] }
/** 模块树 → 扁平选项（label 是完整路径，重名模块分得清）。 */
function flattenMods(ns: ModNodeLite[], prefix = ""): { value: string; label: string }[] {
  return ns.flatMap((n) => {
    const label = prefix ? prefix + " / " + n.name : n.name;
    return [{ value: n.id, label }, ...flattenMods(n.children ?? [], label)];
  });
}

/** HTTP 条件表（0139）：按请求最终 URL 的 path/url 命中条件切换本次请求的 HTTP 配置。
 *  仅支持执行核能判定的事实（path_contains / path_equals / url_contains / all）；
 *  MS 的「按模块」条件不提供——模块 id 不在执行核输入里，摆了也永远命不中。 */
type HttpCondMatch = "all" | "path_contains" | "path_equals" | "url_contains";
const HTTP_COND_MATCHES: { value: HttpCondMatch; label: string }[] = [
  { value: "all", label: "全部请求" },
  { value: "path_contains", label: "路径包含" },
  { value: "path_equals", label: "路径等于" },
  { value: "url_contains", label: "URL 包含" },
];
const HTTP_OVERRIDE_KEYS = ["follow_redirects", "verify_ssl", "http2"] as const;
type HttpOverrideKey = (typeof HTTP_OVERRIDE_KEYS)[number];
const HTTP_OVERRIDE_LABELS: Record<HttpOverrideKey, string> = {
  follow_redirects: "跟随重定向", verify_ssl: "校验证书", http2: "启用 HTTP/2",
};
interface DraftHttpCondition {
  match: HttpCondMatch;
  value: string;
  headers: Rows;
  /** 三态：null=不覆盖（跟随环境），true/false=本次命中时覆盖 */
  overrides: Record<HttpOverrideKey, boolean | null>;
}
const blankHttpCondition = (): DraftHttpCondition => ({
  match: "path_contains", value: "", headers: [["", ""]],
  overrides: { follow_redirects: null, verify_ssl: null, http2: null },
});
function parseHttpConditions(cfg: Record<string, unknown>): DraftHttpCondition[] {
  const http = (cfg.http && typeof cfg.http === "object" ? cfg.http : {}) as Record<string, unknown>;
  const raw = http.conditions;
  if (!Array.isArray(raw)) return [];
  const matches = HTTP_COND_MATCHES.map((m) => m.value) as string[];
  return raw.filter((r) => r && typeof r === "object").map((r) => {
    const row = r as Record<string, unknown>;
    const match = (matches.includes(String(row.match)) ? row.match : "all") as HttpCondMatch;
    const ov = (row.overrides && typeof row.overrides === "object"
      ? row.overrides : {}) as Record<string, unknown>;
    const overrides = { follow_redirects: null, verify_ssl: null, http2: null } as
      Record<HttpOverrideKey, boolean | null>;
    for (const k of HTTP_OVERRIDE_KEYS) {
      if (typeof ov[k] === "boolean") overrides[k] = ov[k] as boolean;
    }
    return {
      match, value: asStr(row.value), headers: toRows(row.headers).length ? toRows(row.headers) : [["", ""]],
      overrides,
    };
  });
}
function buildHttpConditions(conds: DraftHttpCondition[]): Record<string, unknown>[] {
  return conds.map((c) => {
    const out: Record<string, unknown> = { match: c.match };
    if (c.match !== "all") out.value = c.value.trim();
    const headers = toPairs(c.headers);
    if (headers.length) out.headers = headers;
    const ov: Record<string, boolean> = {};
    for (const k of HTTP_OVERRIDE_KEYS) {
      const v = c.overrides[k];
      if (typeof v === "boolean") ov[k] = v;
    }
    if (Object.keys(ov).length) out.overrides = ov;
    return out;
  });
}
function httpConditionIssues(conds: DraftHttpCondition[]): string[] {
  const issues: string[] = [];
  if (conds.length > 50) issues.push("HTTP 条件最多 50 条");
  conds.forEach((c, i) => {
    const row = i + 1;
    if (c.match !== "all" && !c.value.trim()) {
      issues.push(`第 ${row} 条条件缺匹配值——请填写要匹配的路径/URL，或把匹配方式改成「全部请求」`);
    }
    if (!toPairs(c.headers).length && HTTP_OVERRIDE_KEYS.every((k) => c.overrides[k] === null)) {
      issues.push(`第 ${row} 条条件既没有请求头也没有覆盖开关——命中也不会改变任何配置，请补一项或删掉这条`);
    }
  });
  return issues;
}
/** HTTP 配置默认值 = 本功能上线前的执行核行为（见 backend env/services.HTTP_DEFAULTS）。 */
interface DraftHttp {
  follow_redirects: boolean;
  verify_ssl: boolean;
  http2: boolean;
  cookie_share: boolean;
  conditions: DraftHttpCondition[];
}
const HTTP_DEFAULTS: DraftHttp = {
  follow_redirects: false, verify_ssl: true, http2: false, cookie_share: false,
  conditions: [],
};
/** 误报判定开关默认值 = 本功能上线前的执行行为（backend shared/fake_error.py FAKE_ERROR_DEFAULTS）：
 *  规则库存在但不参与判定。enabled 关时另两条完全不读，所以本页要三条一起摊开、各自说明。 */
interface DraftFakeError {
  enabled: boolean;
  higher_than_error: boolean;
  higher_than_success: boolean;
}
const FAKE_ERROR_DEFAULTS: DraftFakeError = {
  enabled: false, higher_than_error: true, higher_than_success: false,
};
interface DraftScript { enabled: boolean; code: string; language: string; script_id: string | null }
const blankScript = (): DraftScript => ({ enabled: false, code: "", language: "python", script_id: null });
// D351：保存时剔除空的引用位——纯内联正文的环境存下来的 shape 与 D351 前逐字相同（不塞一个
// script_id: null 键进去），避免给后端 config 引入无意义的键；只有真选了引用才写 script_id。
const normScript = (s: DraftScript) => {
  const out: Record<string, unknown> = { enabled: s.enabled, code: s.code, language: s.language };
  if (s.script_id) out.script_id = s.script_id;
  return out;
};
const asBool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
const asStr = (v: unknown) => (typeof v === "string" ? v : "");
const asNum = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** 链路/响应超时（D397）：留空 = 不写该键，执行核回退旧的 timeout_ms。 */
interface DraftTimeouts { connect_ms: number | null; response_ms: number | null }
const TIMEOUT_DEFAULTS: DraftTimeouts = { connect_ms: null, response_ms: null };

/** 全局认证（D397）：密码/Token 只以明文进草稿、以密文落库，GET 只回来 `*_set`。
 *  `*_clear` 是「用户点了清除」的显式意图：保存时发空串 = 清掉旧密文；
 *  留空且未点清除 = 不发键 = 后端保留旧密文。 */
interface DraftAuth {
  type: "none" | "basic" | "bearer" | "digest";
  username: string;
  password: string;
  token: string;
  password_set: boolean;
  token_set: boolean;
  password_clear: boolean;
  token_clear: boolean;
}
const AUTH_DEFAULTS: DraftAuth = {
  type: "none", username: "", password: "", token: "",
  password_set: false, token_set: false, password_clear: false, token_clear: false,
};

interface DraftCertificate {
  mode: "none" | "pem" | "pkcs12";
  client_cert_blob_id: string;
  client_key_blob_id: string;
  pkcs12_blob_id: string;
  ca_blob_id: string;
  password: string;
  password_set: boolean;
  password_clear: boolean;
  existed: boolean;
}
const CERT_DEFAULTS: DraftCertificate = {
  mode: "none", client_cert_blob_id: "", client_key_blob_id: "", pkcs12_blob_id: "",
  ca_blob_id: "", password: "", password_set: false, password_clear: false, existed: false,
};

interface DraftDatabase extends EnvDatabase {
  password: string;
  password_clear: boolean;
}

/** D402：SSH 连接草稿。三件套各有「明文草稿 + 是否点过清除」，与 databases.password 同规矩。 */
interface DraftSsh extends EnvSshConnection {
  password: string;
  password_clear: boolean;
  private_key: string;
  private_key_clear: boolean;
  passphrase: string;
  passphrase_clear: boolean;
}
const blankSsh = (): DraftSsh => ({
  id: "ssh_" + Math.random().toString(36).slice(2, 8), name: "", host: "",
  port: SSH_PORT_DEFAULT, username: "", password_set: false, private_key_set: false,
  passphrase_set: false, known_hosts: "strict", known_hosts_path: "",
  password: "", password_clear: false,
  private_key: "", private_key_clear: false,
  passphrase: "", passphrase_clear: false,
});
/** D404/D405：broker 连接草稿（MQTT/AMQP 共用一套行；各自只保存自己的额外字段）。 */
interface DraftBroker {
  id: string;
  name: string;
  host: string;
  port: number | null;
  username: string;
  password: string;
  password_set: boolean;
  password_clear: boolean;
  tls: boolean;
  tls_verify: boolean;
  client_id: string;
  keepalive_s: number | null;
  vhost: string;
}
const blankBroker = (kind: "mqtt" | "amqp"): DraftBroker => ({
  id: kind + "_" + Math.random().toString(36).slice(2, 8), name: "", host: "",
  port: kind === "mqtt" ? MQTT_PORT_DEFAULT : AMQP_PORT_DEFAULT,
  username: "", password: "", password_set: false, password_clear: false,
  tls: false, tls_verify: true, client_id: "", keepalive_s: MQTT_KEEPALIVE_DEFAULT,
  vhost: "/",
});
/** D406：Dubbo 连接草稿。凭据只有 token 一件（Dubbo 的 TokenFilter 读 attachments.token）。 */
interface DraftDubbo extends EnvDubboConnection {
  token: string;
  token_clear: boolean;
}
const blankDubbo = (): DraftDubbo => ({
  id: "dubbo_" + Math.random().toString(36).slice(2, 8), name: "", host: "",
  port: DUBBO_PORT_DEFAULT, group: "", version: "", token_set: false,
  token: "", token_clear: false,
});
const blankDatabase = (): DraftDatabase => ({
  id: "db_" + Math.random().toString(36).slice(2, 8), name: "", type: "mysql",
  host: "", port: DB_DEFAULT_PORTS.mysql, database: "", username: "",
  password_set: false, connect_timeout_ms: null, options: {},
  password: "", password_clear: false,
});

/** 密文的三种意图：输入新值 → 发明文；点过清除 → 发空串（后端清旧密文）；
 *  留空且没点清除 → 不发键（后端保留旧密文）。 */
const keepSecret = (value: string, cleared: boolean): string | undefined =>
  (value !== "" ? value : (cleared ? "" : undefined));

const buildAuthConfig = (a: DraftAuth): Record<string, unknown> => {
  const cfg: Record<string, unknown> = {};
  if (a.username.trim()) cfg.username = a.username.trim();
  if (a.type === "basic" || a.type === "digest") {
    const pwd = keepSecret(a.password, a.password_clear);
    if (pwd !== undefined) cfg.password = pwd;
  }
  if (a.type === "bearer") {
    const token = keepSecret(a.token, a.token_clear);
    if (token !== undefined) cfg.token = token;
  }
  return { type: a.type, config: cfg };
};

const buildCertificateConfig = (c: DraftCertificate): Record<string, unknown> => {
  if (c.mode === "none") return { mode: "none" };
  const out: Record<string, unknown> = { mode: c.mode };
  if (c.mode === "pem") {
    if (c.client_cert_blob_id) out.client_cert_blob_id = c.client_cert_blob_id;
    if (c.client_key_blob_id) out.client_key_blob_id = c.client_key_blob_id;
  } else if (c.pkcs12_blob_id) {
    out.pkcs12_blob_id = c.pkcs12_blob_id;
  }
  if (c.ca_blob_id) out.ca_blob_id = c.ca_blob_id;
  const pwd = keepSecret(c.password, c.password_clear);
  if (pwd !== undefined) out.password = pwd;
  return out;
};

const buildDatabaseConfig = (rows: DraftDatabase[]): Record<string, unknown>[] =>
  rows.map((d) => {
    const row: Record<string, unknown> = {
      id: d.id.trim(), name: d.name.trim(), type: d.type, host: d.host.trim(),
      database: d.database.trim(), username: d.username.trim(),
    };
    if (d.port) row.port = d.port;
    if (d.connect_timeout_ms) row.connect_timeout_ms = d.connect_timeout_ms;
    if (Object.keys(d.options).length) row.options = d.options;
    const pwd = keepSecret(d.password, d.password_clear);
    if (pwd !== undefined) row.password = pwd;
    return row;
  });

/** MQTT/AMQP 保存：只写本协议认识的键（后端按段做未知键 422，不能把 vhost 写进 mqtt）。 */
const buildBrokerConfig = (rows: DraftBroker[], kind: "mqtt" | "amqp"): Record<string, unknown>[] =>
  rows.map((r) => {
    const row: Record<string, unknown> = {
      id: r.id.trim(), name: r.name.trim(), host: r.host.trim(),
      username: r.username.trim(), tls: r.tls, tls_verify: r.tls_verify,
    };
    if (r.port) row.port = r.port;
    if (kind === "mqtt") {
      if (r.client_id.trim()) row.client_id = r.client_id.trim();
      if (r.keepalive_s) row.keepalive_s = r.keepalive_s;
    } else {
      row.vhost = r.vhost.trim() || "/";
    }
    const pwd = keepSecret(r.password, r.password_clear);
    if (pwd !== undefined) row.password = pwd;
    return row;
  });

/** D406：Dubbo 保存。group/version 是「连接默认值」——请求里留空就继承它。 */
const buildDubboConfig = (rows: DraftDubbo[]): Record<string, unknown>[] =>
  rows.map((r) => {
    const row: Record<string, unknown> = {
      id: r.id.trim(), name: r.name.trim(), host: r.host.trim(),
      group: r.group.trim(), version: r.version.trim(),
    };
    if (r.port) row.port = r.port;
    const token = keepSecret(r.token, r.token_clear);
    if (token !== undefined) row.token = token;
    return row;
  });

const buildSshConfig = (rows: DraftSsh[]): Record<string, unknown>[] =>
  rows.map((r) => {
    const row: Record<string, unknown> = {
      id: r.id.trim(), name: r.name.trim(), host: r.host.trim(),
      username: r.username.trim(), known_hosts: r.known_hosts,
    };
    if (r.port) row.port = r.port;
    if (r.known_hosts_path.trim()) row.known_hosts_path = r.known_hosts_path.trim();
    const pwd = keepSecret(r.password, r.password_clear);
    if (pwd !== undefined) row.password = pwd;
    const key = keepSecret(r.private_key, r.private_key_clear);
    if (key !== undefined) row.private_key = key;
    const phrase = keepSecret(r.passphrase, r.passphrase_clear);
    if (phrase !== undefined) row.passphrase = phrase;
    return row;
  });

interface DraftEnv {
  id: string | null;
  name: string;
  position: number;
  /** 环境公共请求头与变量：vars 是常量层（存量 [[k,v]] 原样保留） */
  vars: Rows;
  headers: Rows;
  /** 0139：类型化变量定义（CSV/LIST/COUNTER/RANDOM/常量），与 vars 同名时覆盖常量 */
  var_defs: EnvVarDef[];
  timeout_ms: number | null;
  /** [模块 id 或空串, 域名]；空串 = 默认域名（模块树没取到时仍可编辑这一条） */
  domains: Pair[];
  /** Hosts 绑定（域名 → IP，对齐 MeterSphere；与域名设置不等价）。 */
  hosts: Rows;
  timeouts: DraftTimeouts;
  auth: DraftAuth;
  assertions: Assertion[];
  extractors: ExtractorRow[];
  certificate: DraftCertificate;
  databases: DraftDatabase[];
  tcp: EnvTcpOptions;
  ws: EnvWsOptions;
  ssh: DraftSsh[];
  mqtt: DraftBroker[];
  amqp: DraftBroker[];
  dubbo: DraftDubbo[];
  http: DraftHttp;
  fake_error: DraftFakeError;
  scripts: { setup: DraftScript; teardown: DraftScript };
}

/** 删环境被 409 in_use 拦下时的 details（env/services.py 的 _env_refs，逐域各带一把权限尺）。
 *  键是表名（scenario / ui_case / schedule_task）——与后端 _ENV_REF_DOMAINS 同源，
 *  后端加域时这里跟着加，缺席的域一律按「不可见」处理而不是当 0（宁可少说不少说）。
 *
 *  三个数各说一件事，渲染时不许合并（后端 EnvRef 的同一把尺）：
 *  count = own + foreign；items 只从 own 取，最多 REF_DETAIL_CAP 条。
 *  own/foreign/details_truncated 是必填的：后端与本页同一次改动落地，缺席就是契约破了，
 *  要让它编译不过，而不是靠 `??` 悄悄演成 0（演成 0 = 「其他项目没有引用」这句假话）。 */
interface EnvDomainRef {
  label: string;
  count: number;
  own: number;
  foreign: number;
  items: { id: string; name: string }[];
  details_hidden: boolean;
  details_truncated: boolean;
}
interface EnvInUseDetails {
  env_id: string;
  count: number;
  scenario?: EnvDomainRef;
  ui_case?: EnvDomainRef;
  schedule_task?: EnvDomainRef;
}
const ENV_REF_KEYS = ["scenario", "ui_case", "schedule_task"] as const;
/** 每域「看明细要哪把权限」——只用来把后端给的 details_hidden 说成人话，
 *  不用来重新决定给不给看（给不给由后端按调用者自己的权限算，那才是权威）。 */
const ENV_REF_PERM: Record<(typeof ENV_REF_KEYS)[number], string> = {
  scenario: "scenario:read", ui_case: "ui:case:read", schedule_task: "schedule:read",
};

const blankEnv = (position: number): DraftEnv => ({
  id: null, name: "", position, vars: [["", ""]], headers: [["", ""]], var_defs: [],
  timeout_ms: null,
  domains: [["", ""]], hosts: [["", ""]], timeouts: { ...TIMEOUT_DEFAULTS },
  auth: { ...AUTH_DEFAULTS }, assertions: [], extractors: [],
  certificate: { ...CERT_DEFAULTS }, databases: [], tcp: { ...TCP_DEFAULTS },
  ws: { ...WS_DEFAULTS }, ssh: [], mqtt: [], amqp: [], dubbo: [],
  http: { ...HTTP_DEFAULTS, conditions: [] }, fake_error: { ...FAKE_ERROR_DEFAULTS },
  scripts: { setup: blankScript(), teardown: blankScript() },
});
const draftFrom = (e: EnvRow): DraftEnv => {
  const cfg = e.config ?? {};
  const http = (cfg.http && typeof cfg.http === "object" ? cfg.http : {}) as Record<string, unknown>;
  const rawScripts = (cfg.scripts && typeof cfg.scripts === "object" ? cfg.scripts : {}) as Record<string, unknown>;
  const fe = (cfg.fake_error && typeof cfg.fake_error === "object" ? cfg.fake_error : {}) as Record<string, unknown>;
  const one = (k: "setup" | "teardown"): DraftScript => {
    const r = (rawScripts[k] && typeof rawScripts[k] === "object" ? rawScripts[k] : {}) as Record<string, unknown>;
    return {
      enabled: r.enabled === true,
      code: typeof r.code === "string" ? r.code : "",
      language: typeof r.language === "string" ? r.language : "python",
      script_id: typeof r.script_id === "string" && r.script_id !== "" ? r.script_id : null,
    };
  };
  const domains = toRows(cfg.domains);
  const hosts = toRows(cfg.hosts);
  const rawTimeouts = (cfg.timeouts && typeof cfg.timeouts === "object" ? cfg.timeouts : {}) as Record<string, unknown>;
  const rawAuth = (cfg.auth && typeof cfg.auth === "object" ? cfg.auth : {}) as Record<string, unknown>;
  const rawAuthCfg = (rawAuth.config && typeof rawAuth.config === "object" ? rawAuth.config : {}) as Record<string, unknown>;
  const rawCert = (cfg.certificate && typeof cfg.certificate === "object" ? cfg.certificate : {}) as Record<string, unknown>;
  const certMode = rawCert.mode === "pem" || rawCert.mode === "pkcs12" ? rawCert.mode : "none";
  const authTypes = ["none", "basic", "bearer", "digest"] as const;
  const authType = (authTypes as readonly string[]).includes(String(rawAuth.type))
    ? rawAuth.type as DraftAuth["type"] : "none";
  return {
    id: e.id,
    name: e.name,
    position: e.position,
    vars: (() => { const v = toRows(cfg.vars); return v.length ? v : [["", ""]]; })(),
    headers: (() => { const v = toRows(cfg.headers); return v.length ? v : [["", ""]]; })(),
    var_defs: parseVarDefs(cfg.var_defs),
    timeout_ms: typeof cfg.timeout_ms === "number" ? (cfg.timeout_ms as number) : null,
    domains: domains.length ? domains : [["", ""]],
    hosts: hosts.length ? hosts : [["", ""]],
    timeouts: {
      connect_ms: asNum(rawTimeouts.connect_ms),
      response_ms: asNum(rawTimeouts.response_ms),
    },
    auth: {
      type: authType,
      username: asStr(rawAuthCfg.username),
      password: "",
      token: "",
      password_set: rawAuthCfg.password_set === true,
      token_set: rawAuthCfg.token_set === true,
      password_clear: false,
      token_clear: false,
    },
    assertions: Array.isArray(cfg.assertions)
      ? (cfg.assertions as unknown[]).filter((a) => a && typeof a === "object")
        .map((a) => ({ ...(a as Assertion) })) : [],
    extractors: Array.isArray(cfg.extractors)
      ? (cfg.extractors as unknown[]).filter((x) => x && typeof x === "object")
        .map((x) => ({ var: asStr((x as Record<string, unknown>).var),
                       from: asStr((x as Record<string, unknown>).from) || "last_response",
                       expr: asStr((x as Record<string, unknown>).expr) })) : [],
    certificate: {
      mode: certMode,
      client_cert_blob_id: asStr(rawCert.client_cert_blob_id),
      client_key_blob_id: asStr(rawCert.client_key_blob_id),
      pkcs12_blob_id: asStr(rawCert.pkcs12_blob_id),
      ca_blob_id: asStr(rawCert.ca_blob_id),
      password: "",
      password_set: rawCert.password_set === true,
      password_clear: false,
      existed: certMode !== "none",
    },
    databases: parseEnvDatabases(cfg).map((d) => ({
      ...d, password: "", password_clear: false,
    })),
    tcp: parseEnvTcp(cfg),
    ws: parseEnvWs(cfg),
    ssh: parseEnvSsh(cfg).map((c) => ({
      ...c, password: "", password_clear: false,
      private_key: "", private_key_clear: false,
      passphrase: "", passphrase_clear: false,
    })),
    mqtt: parseEnvMqtt(cfg).map((c: EnvMqttConnection) => ({
      ...c, password: "", password_clear: false, vhost: "/",
    })),
    amqp: parseEnvAmqp(cfg).map((c: EnvAmqpConnection) => ({
      ...c, password: "", password_clear: false,
      client_id: "", keepalive_s: MQTT_KEEPALIVE_DEFAULT,
    })),
    dubbo: parseEnvDubbo(cfg).map((c: EnvDubboConnection) => ({
      ...c, token: "", token_clear: false,
    })),
    http: {
      follow_redirects: asBool(http.follow_redirects, HTTP_DEFAULTS.follow_redirects),
      verify_ssl: asBool(http.verify_ssl, HTTP_DEFAULTS.verify_ssl),
      http2: asBool(http.http2, HTTP_DEFAULTS.http2),
      cookie_share: asBool(http.cookie_share, HTTP_DEFAULTS.cookie_share),
      conditions: parseHttpConditions(cfg),
    },
    scripts: { setup: one("setup"), teardown: one("teardown") },
    fake_error: {
      enabled: asBool(fe.enabled, FAKE_ERROR_DEFAULTS.enabled),
      higher_than_error: asBool(fe.higher_than_error, FAKE_ERROR_DEFAULTS.higher_than_error),
      higher_than_success: asBool(fe.higher_than_success, FAKE_ERROR_DEFAULTS.higher_than_success),
    },
  };
};

// WHY 按宿主分裂这句承诺：UI 环境桥只保留 vars/env_name（ui_test/debug_services.py:139-140），
// EnvResolveOut.headers 在中转处即被丢弃（env/schemas.py:58-60），ui_core.py 全文零 header
// 概念——「公共请求头来自这里」在 UI 用例页（uiCaseDetail.tsx:207）是零效果的假话。
export default function EnvSelect({ projectId, value = null, onChange = () => {}, canManage, canCreate, headersApply = true, width = 236, testId = "env-select", manageTestId = "env-manage", withGroups = false }: {
  projectId: string;
  /** 受控值；可直接传，也可放进 antd Form.Item 由其注入（性能用例表单即后者）。 */
  value?: string | null;
  onChange?: (id: string | null) => void;
  canManage: boolean;
  canCreate: boolean;
  headersApply?: boolean;
  /** 组合控件总宽（select + 管理钮）。列表页工具栏空间紧时传小一点。 */
  width?: number;
  testId?: string;
  /** 同一屏有两枚 EnvSelect 时（列表工具栏 + 编辑器）必须分开，否则定位器撞双节点。 */
  manageTestId?: string;
  /** 0139：附带环境组选择器（选中组 = 取组内第一个环境，与计划环境组解析同序）。
   *  默认关：未接线的宿主不额外发 /env-groups 请求；需要选组的调试入口显式打开。 */
  withGroups?: boolean;
}) {
  const [envs, setEnvs] = useState<EnvRow[]>([]);
  const [grouped, setGrouped] = useState<{ id: string; name: string; envs: { id: string; name: string }[] }[]>([]);
  const [groupValue, setGroupValue] = useState<string | null>(null);
  const [groupsFailed, setGroupsFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  // 环境取失败：placeholder 与管理窗内提示都要改口——失败不是「还没有环境」，是第三种状态
  const [envsFailed, setEnvsFailed] = useState(false);
  useEffect(() => {
    if (!withGroups) return;
    let alive = true;
    void (async () => {
      try {
        const r = await projectAssetsApi.envGroups(projectId);
        if (!alive) return;
        setGrouped(r.items ?? []);
        setGroupsFailed(false);
      } catch {
        if (!alive) return;
        setGrouped([]);
        setGroupsFailed(true);
      }
    })();
    return () => { alive = false; };
  }, [withGroups, projectId]);

  const load = useCallback(async (): Promise<EnvRow[]> => {
    setLoading(true);
    try {
      const r = await get<Page<EnvRow>>("/envs?project_id=" + encodeURIComponent(projectId) + "&size=200",
        { silent: true });
      const items = sortEnvs(r.items);
      setEnvs(items);
      setEnvsFailed(false);
      return items;
    } catch {
      setEnvs([]);
      setEnvsFailed(true);
      return [];
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  // 默认选中第一个环境：项目里配好环境后开箱即用，不用每次手选
  useEffect(() => {
    void (async () => {
      const items = await load();
      if (value === null && items.length) onChange(items[0].id);
      if (value && !items.some((e) => e.id === value)) onChange(items.length ? items[0].id : null);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  return (
    <>
      <Tooltip title={headersApply
        ? "调试时使用的环境：变量、公共请求头、域名设置、HTTP 配置与环境脚本都来自这里"
        : "UI 运行只取这里的变量（没有 base_url 时用默认域名兜底）：UI 执行核没有请求头/脚本概念"}>
        <Space.Compact block style={{ width }}>
          <Select
            data-testid={testId} style={{ flex: 1 }} value={value ?? undefined} loading={loading}
            placeholder={envsFailed ? "环境没取到，重进本页可重试"
              : envs.length ? "环境" : "还没有环境"}
            options={envs.map((e) => ({ value: e.id, label: e.name }))}
            onChange={(v) => { setGroupValue(null); onChange(v); }}
          />
          <Tooltip title="管理环境与变量">
            <Button data-testid={manageTestId} icon={<SettingOutlined />} onClick={() => setOpen(true)} />
          </Tooltip>
        </Space.Compact>
      </Tooltip>
      {withGroups && (
        <Tooltip title="选环境组 = 取组内第一个环境（与计划的环境组解析同序）；单环境调试仍按环境执行">
          <Select
            data-testid="env-group-select" style={{ width, marginTop: 6 }}
            allowClear value={groupValue ?? undefined}
            placeholder={groupsFailed ? "环境组没取到"
              : grouped.length ? "环境组（取组内第一个环境）" : "还没有环境组"}
            options={grouped.map((g) => ({
              value: g.id,
              label: g.name + (g.envs.length ? "" : "（组内没有环境）"),
              disabled: g.envs.length === 0,
            }))}
            onChange={(gid) => {
              if (!gid) { setGroupValue(null); return; }
              const g = grouped.find((x) => x.id === gid);
              if (g && g.envs.length) { setGroupValue(g.id); onChange(g.envs[0].id); }
            }}
          />
        </Tooltip>
      )}
      {envsFailed && (
        <Typography.Text type="danger" data-testid={testId + "-failed"}>
          环境列表没取到，这句「没有环境」不作数——切项目重进，或在管理窗里新建/保存都会重新拉。
        </Typography.Text>
      )}
      <EnvManager
        open={open} onClose={() => setOpen(false)} projectId={projectId}
        envs={envs} failed={envsFailed} onReload={load} canManage={canManage} canCreate={canCreate}
        selected={value} onSelect={onChange}
      />
    </>
  );
}

function EnvImportModal({ open, projectId, onClose, onImported, onSelect }: {
  open: boolean;
  projectId: string;
  onClose: () => void;
  onImported: () => Promise<EnvRow[]>;
  onSelect: (id: string | null) => void;
}) {
  const [text, setText] = useState("");
  const [skipDuplicates, setSkipDuplicates] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) { setText(""); setSkipDuplicates(false); setError(null); }
  }, [open]);

  async function submit(): Promise<void> {
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { setError("文件不是合法 JSON"); return; }
    const list = Array.isArray(parsed) ? parsed : (parsed as { environments?: unknown }).environments;
    if (!Array.isArray(list) || !list.length) { setError("需要 environments 数组，且至少包含一个环境"); return; }
    const environments = list.map((raw) => {
      const it = raw as { name?: unknown; position?: unknown; config?: unknown };
      if (typeof it.name !== "string" || !it.name.trim()) throw new Error("每个环境都需要非空 name");
      return {
        name: it.name.trim(),
        position: typeof it.position === "number" ? it.position : 0,
        config: it.config && typeof it.config === "object" ? it.config : null,
      };
    });
    setBusy(true); setError(null);
    try {
      const out = await post<{ created: number; skipped: number; items: EnvRow[] }>("/environment-import", {
        project_id: projectId, environments, on_duplicate: skipDuplicates ? "skip" : "reject",
      });
      message.success(`已导入 ${out.created} 个环境${out.skipped ? `，跳过重名 ${out.skipped} 个` : ""}`);
      await onImported();
      if (out.items[0]) onSelect(out.items[0].id);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "导入失败");
    } finally { setBusy(false); }
  }

  return (
    <ModalShell open={open} title="导入环境" okText="导入" cancelText="取消" centered size="md"
      confirmLoading={busy} okButtonProps={{ "data-testid": "env-import-submit" }}
      onCancel={onClose} onOk={() => void submit()} destroyOnHidden>
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        <Typography.Text type="secondary">
          支持本页导出的 JSON；只导入名称、顺序与完整配置，不携带项目 id。重名环境默认整批拒绝，可改为跳过。
        </Typography.Text>
        <FileTextPicker testId="env-import-file" onText={(value) => setText(value)} />
        <Input.TextArea data-testid="env-import-json" rows={10} value={text} spellCheck={false}
          placeholder='{"format":"testpilot-environments","environments":[{"name":"测试环境","config":{"vars":[]}}]}'
          onChange={(e) => setText(e.target.value)} />
        <Checkbox data-testid="env-import-skip" checked={skipDuplicates}
          onChange={(e) => setSkipDuplicates(e.target.checked)}>跳过项目内已存在的同名环境</Checkbox>
        {error && <Alert type="error" showIcon message={error} data-testid="env-import-error" />}
      </Space>
    </ModalShell>
  );
}

export function EnvManager({ open, onClose, projectId, envs, failed, onReload, canManage, canCreate, selected, onSelect, embedded = false }: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  envs: EnvRow[];
  // 取数失败要下传到管理窗：同一份 envs=[] 在列表侧喊「还没有环境」就是假话
  failed: boolean;
  onReload: () => Promise<EnvRow[]>;
  canManage: boolean;
  canCreate: boolean;
  selected: string | null;
  onSelect: (id: string | null) => void;
  embedded?: boolean;
}) {
  const [tab, setTab] = useState("env");
  // D953：≤1200 时根页是 240 左列 + 余量右栏，1024 展开右栏只剩 298px。三张通用键值表
  // 的 PairTable scroll.x 保底 420 会顶出横向滚动 → 窄档传 fit 收掉 scroll.x（列随容器摊）。
  const narrow = useNarrowLayout();
  // D1100：项目列显示当前项目名（环境按项目存，顶栏切换即换项目页面）。
  const { project, user } = useAuth();
  // D1420：第二页签接回环境组面板（MS 环境管理 = 环境列表 / 环境组），按后端的真实位分枚给钮。
  const envGroupPerms = patternsForProject(project, user?.is_system_admin);
  // D1100：嵌入形态点行/编辑在右侧抽屉里改（MS 的「配置环境」）。
  // D1180：对齐 MS「先看列表、再进配置」——初值 false，进页先见环境列表；点行/「编辑环境」
  // 或「创建环境」才打开抽屉。此前初值 true 导致一进 /environments 抽屉就盖住列表。
  const [editorOpen, setEditorOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  // D923：按环境名称搜索（对齐 MS 环境页工具栏的「根据名称搜索」）。只过滤左列显示，
  // 不影响 envs 顺序、默认选中与保存口径；清空即回到完整列表。
  const [envKeyword, setEnvKeyword] = useState("");

  // D139：被引用的环境删不掉（409 in_use），这里要把「谁在引用」摊开点名。
  const [inUse, setInUse] = useState<{ name: string; details: EnvInUseDetails } | null>(null);

  const [draft, setDraft] = useState<DraftEnv | null>(null);
  const [saving, setSaving] = useState(false);
  // 0133：环境变更历史抽屉（已保存环境才有 id，草稿态不入口）。
  const [historyOpen, setHistoryOpen] = useState(false);
  // 0139：类型化变量批量导入弹窗（CSV/JSON 文本，解析后并入草稿，保存才落库）
  const [varsImportOpen, setVarsImportOpen] = useState(false);
  // C-4：上次点保存被拦下的问题清单（按作用域分组，画在对应 PairTable 下方）。
  // 只在保存时重算——不做逐键校验的理由见文件头 validatePairRows 注释。
  const [saveIssues, setSaveIssues] = useState<PairIssue[]>([]);
  // 域名设置要按模块选；模块树与接口页同一个端点。取失败不是「没有模块」：此时只保留
  // 默认域名可编辑，已有模块行照旧显示 id，绝不清空用户的配置。
  const [mods, setMods] = useState<{ value: string; label: string }[] | null>(null);
  const [modsFailed, setModsFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void (async () => {
      try {
        const r = await get<{ tree: ModNodeLite[] }>(
          "/api-modules?project_id=" + encodeURIComponent(projectId) + "&include_recycled=true",
          { silent: true });
        if (!alive) return;
        setMods(flattenMods(r.tree ?? []));
        setModsFailed(false);
      } catch {
        if (!alive) return;
        setMods([]);
        setModsFailed(true);
      }
    })();
    return () => { alive = false; };
  }, [open, projectId]);

  useEffect(() => {
    if (!open) { setDraft(null); return; }
    setSaveIssues([]); // 重开窗不带上一轮的红字（draft 都换了，旧问题清单也已失效）
    const cur = envs.find((e) => e.id === selected) ?? envs[0];
    setDraft(cur ? draftFrom(cur) : envs.length ? null : blankEnv(0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function save() {
    if (!draft) return;
    const name = draft.name.trim();
    if (!name) { message.warning("环境名必填"); return; }
    // C-4：三条保存前校验（空名/重名/base_url 协议头），vars 与 headers 是两个独立作用域。
    // 必须跑在 setSaving 之前——命中就一个请求都不发（与 ⑥ 环境名必填同一族门禁）。
    const issues = [...validatePairRows(draft.vars, "var"), ...validatePairRows(draft.headers, "header")];
    setSaveIssues(issues);
    if (issues.length) {
      message.warning(issuesToast(issues));
      return;
    }
    // 0139：类型化变量与 HTTP 条件的保存前校验（命中一个请求都不发，与上面同一族门禁）。
    const varIssues = validateVarDefs(draft.var_defs);
    if (varIssues.length) {
      message.warning("类型化变量校验未通过：" + varIssues[0].msg);
      return;
    }
    const condIssues = httpConditionIssues(draft.http.conditions);
    if (condIssues.length) {
      message.warning("HTTP 条件校验未通过：" + condIssues[0]);
      return;
    }
    setSaving(true);
    try {
      // 三段的空值也要写回：用户把「跟随重定向」从开改回关，不发这个键就会被后端默认值
      // 悄悄继承成旧值（默认恰好是关，别的开关就不是了）。
      const timeouts: Record<string, number> = {};
      if (draft.timeouts.connect_ms && draft.timeouts.connect_ms > 0) {
        timeouts.connect_ms = draft.timeouts.connect_ms;
      }
      if (draft.timeouts.response_ms && draft.timeouts.response_ms > 0) {
        timeouts.response_ms = draft.timeouts.response_ms;
      }
      const httpOut: Record<string, unknown> = {
        follow_redirects: draft.http.follow_redirects,
        verify_ssl: draft.http.verify_ssl,
        http2: draft.http.http2,
        cookie_share: draft.http.cookie_share,
      };
      const conds = buildHttpConditions(draft.http.conditions);
      if (conds.length) httpOut.conditions = conds; // 空条件表不发键：存量请求体逐字不变
      const config: Record<string, unknown> = {
        vars: toPairs(draft.vars),
        headers: toPairs(draft.headers),
        hosts: toPairs(draft.hosts),
        domains: draft.domains.filter(([, u]) => u.trim() !== "").map(([m, u]) => [m, u.trim()]),
        timeouts,
        auth: buildAuthConfig(draft.auth),
        assertions: draft.assertions.filter((a) => a && a.type),
        extractors: cleanExtractors(draft.extractors),
        certificate: buildCertificateConfig(draft.certificate),
        databases: buildDatabaseConfig(draft.databases),
        tcp: { ...draft.tcp },
        ws: { ...draft.ws },
        ssh: { connections: buildSshConfig(draft.ssh) },
        mqtt: { connections: buildBrokerConfig(draft.mqtt, "mqtt") },
        amqp: { connections: buildBrokerConfig(draft.amqp, "amqp") },
        dubbo: { connections: buildDubboConfig(draft.dubbo) },
        http: httpOut,
        fake_error: { ...draft.fake_error },
        scripts: {
          setup: normScript(draft.scripts.setup),
          teardown: normScript(draft.scripts.teardown),
        },
      };
      // 类型化变量为空不发键（存量环境 POST/PATCH 体与上线前逐字一致）
      if (draft.var_defs.length) config.var_defs = cleanVarDefs(draft.var_defs);
      if (draft.timeout_ms && draft.timeout_ms > 0) config.timeout_ms = draft.timeout_ms;
      if (draft.id) {
        await patch<EnvRow>("/envs/" + draft.id, { project_id: projectId, name, position: draft.position, config });
        message.success("环境已保存");
      } else {
        const out = await post<EnvRow>("/envs", { project_id: projectId, name, position: draft.position, config });
        onSelect(out.id);
        message.success("环境已创建并选中");
      }
      await onReload();
    } catch { /* toast */ } finally { setSaving(false); }
  }

  async function copy(e: EnvRow) {
    try {
      // 复制规则（名称去重、序号取末位、config 深拷贝）全在后端一处，前端不再算一遍
      const out = await post<EnvRow>("/envs/" + e.id + "/copy", { project_id: projectId });
      message.success("已复制为「" + out.name + "」");
      const items = await onReload();
      onSelect(out.id);
      const fresh = items.find((x) => x.id === out.id);
      setDraft(draftFrom(fresh ?? out));
      setEditorOpen(true);
    } catch { /* toast */ }
  }

  function remove(e: EnvRow) {
    Modal.confirm({
      title: "删除环境？",
      // 旧文案写「引用它的环境选择会失效……需重新选择环境才能继续运行」——那是删成功之后
      // 的形状，而 D139 起被引用的环境根本删不掉（409 in_use）。文案不许承诺一个系统
      // 已经不会发生的行为（第十道差集：文案承诺 → 兑现）。
      content: `「${e.name}」的变量、请求头、域名、HTTP 配置与前后置脚本会一并删除，不可恢复。被场景 / UI 用例 / 定时任务引用时删不掉，届时会列出是谁在引用。`,
      okText: "删除", okButtonProps: { danger: true }, cancelText: "取消", centered: true,
      onOk: async () => {
        try {
          await del("/envs/" + e.id, { project_id: projectId });
          message.success("已删除");
          const items = await onReload();
          if (selected === e.id) onSelect(items.length ? items[0].id : null);
          if (draft?.id === e.id) setDraft(null);
        } catch (err) {
          // 拦截不是失败：409 的 details 里有逐域引用清单，咽进 catch 就等于把答案丢了
          // （此前只有一条通用 toast，用户只能一条条场景里翻）。
          if (err instanceof ApiErr && err.code === "in_use") {
            setInUse({ name: e.name, details: err.details as EnvInUseDetails });
          } // 其余错误 toast 已弹
        }
      },
    });
  }

  function exportEnvironments(): void {
    // D397：证书私钥/口令即便已脱敏也不随明文 JSON 外流——整段剔除并标 secrets_omitted，
    // 导入方看到的是「这里有配置但本导出没带」，而不是一个悄悄失效的 mTLS。
    const environments = envs.map((e) => {
      const cfg = (e.config && typeof e.config === "object")
        ? { ...(e.config as Record<string, unknown>) } : null;
      let secretsOmitted = false;
      if (cfg) {
        const cert = cfg.certificate;
        if (cert && typeof cert === "object" && (cert as Record<string, unknown>).mode !== "none") {
          cfg.certificate = { mode: "none" };
          secretsOmitted = true;
        }
      }
      return {
        name: e.name, position: e.position, config: cfg,
        ...(secretsOmitted ? { secrets_omitted: true } : {}),
      };
    });
    downloadBlob(new Blob([JSON.stringify({
      format: "testpilot-environments", version: 1, environments,
    }, null, 2)], { type: "application/json" }), "environments.json");
  }

  // D923：左列只显示名称命中的环境；不改 envs 本身（默认选中/保存/导出仍按完整列表）。
  const envKeywordTrim = envKeyword.trim().toLowerCase();
  const shownEnvs = envKeywordTrim ? envs.filter((e) => e.name.toLowerCase().includes(envKeywordTrim)) : envs;
  // D1100：空态三档只有一份——Modal 左列（List）与嵌入表格（locale）共用，文案冻结。
  const envEmpty = failed ? (
    <Typography.Text type="danger" data-testid="env-manager-failed">
      环境列表没取到，这里不能当「没有环境」——新建或保存环境会重新拉。
    </Typography.Text>
  ) : envKeyword.trim() ? (
    <EmptyState compact variant="filtered" title="当前筛选下没有环境"
      primary={<Button size="small" data-testid="env-search-clear"
        onClick={() => setEnvKeyword("")}>清除搜索</Button>} />
  ) : <EmptyState compact title="还没有环境" />;

  // D1100：右侧编辑区整段抽成变量——Modal 形态放进右栏，嵌入形态放进「配置环境」抽屉，
  // 两处共享同一份表单状态与 testid，不复制代码。
  const editorPane = (
!draft ? (
                // D417 判定：主从式占位，正当无把手。这句是「等你在左侧选一个」的 detail
                // 占位，没有「造一个」的语义缺口——新建环境那枚 env-new 就常驻在左列
                // 列表底下（本文件 :816 附近，canCreate 门控），同一屏无条件渲染（对有
                // 权限者而言），右栏再放一枚是把同一个动作画两遍；无权限者则压根不该有钮
                // （假门）。清筛选也不适用：这里没有任何筛选可清。
                <EmptyState compact variant="filtered" title="选择左侧环境进行编辑" />
              ) : (
                <Space direction="vertical" style={{ width: "100%" }} size={12}>
                  <Space wrap>
                    <Input data-testid="env-name" style={{ width: 220 }} maxLength={200}
                      placeholder="环境名，如 测试环境" value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                    <Tooltip title="序号小的排在前面，默认选中最小的那个">
                      <InputNumber data-testid="env-position" min={0} max={999} style={{ width: 110 }}
                        addonBefore="#" value={draft.position}
                        onChange={(v) => setDraft({ ...draft, position: Number(v ?? 0) })} />
                    </Tooltip>
                    {/* WHY：后端仅在请求不带 timeout_ms 键时套用这里的值（api_test/services.py:426 explicit_timeout 门槛），编辑器保存的请求总带该键，故实际只作用于编辑器外创建的请求 */}
                    <Tooltip title="仅对未自带超时的请求生效；本编辑器保存的请求总自带超时，这里实际作用于编辑器外（如 Agent）创建的请求">
                      <InputNumber data-testid="env-timeout" min={0} max={120000} step={500} style={{ width: 170 }}
                        addonBefore="超时" addonAfter="ms" value={draft.timeout_ms}
                        onChange={(v) => setDraft({ ...draft, timeout_ms: v == null ? null : Number(v) })} />
                    </Tooltip>
                    {(canCreate || canManage) && (
                      <Button type="primary" data-testid="env-save" loading={saving} onClick={() => void save()}>
                        保存环境
                      </Button>
                    )}
                    {/* 0133：环境变更历史（只读面；env:config:read 即可，写门之外的审计视角） */}
                    {draft.id && (
                      <Button data-testid="env-history-open"
                        onClick={() => setHistoryOpen(true)}>变更历史</Button>
                    )}
                  </Space>
                  <Tabs size="small" items={[
                    { key: "common", label: "通用配置", children: (
                      // 三组配置此前只靠 14px 空隙区分，组标题（13px 粗）与上一组的「添加一行」
                      // 之间没有任何线，四组读下来是一片连续的输入框。每组给一条顶线 + 统一组头。
                      <div className="tp-formcol">
                        <div className="tp-formgroup">
                          <div className="tp-formgroup-head">环境变量</div>
                          <PairTable idPrefix="env-var" rows={draft.vars} onChange={(v) => setDraft({ ...draft, vars: v })}
                            ro={false} kPh="变量名，如 base_url" vPh="值，如 http://127.0.0.1:9999" fit={narrow} />
                          <PairIssues testId="env-var-issues" issues={saveIssues.filter((i) => i.scope === "var")} />
                        </div>
                        <div className="tp-formgroup">
                          <div className="tp-formgroup-head">类型化变量（CSV / LIST / COUNTER / RANDOM / 常量）</div>
                          <TypedVarsEditor value={draft.var_defs} constants={draft.vars}
                            onChange={(v) => setDraft({ ...draft, var_defs: v })}
                            onImportOpen={() => setVarsImportOpen(true)} />
                        </div>
                        <div className="tp-formgroup">
                          <div className="tp-formgroup-head">公共请求头</div>
                          <PairTable idPrefix="env-header" rows={draft.headers} onChange={(v) => setDraft({ ...draft, headers: v })}
                            ro={false} kPh="Header 名，如 Authorization" vPh="值，可写 Bearer ${token}" fit={narrow} />
                          <PairIssues testId="env-header-issues" issues={saveIssues.filter((i) => i.scope === "header")} />
                        </div>
                        <div className="tp-formgroup">
                          <div className="tp-formgroup-head">Hosts 绑定</div>
                          <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginBottom: 6 }}>
                            域名 → IP：请求地址仍写域名（TLS/SNI/证书校验按域名走），连接打到指定 IP。
                          </Typography.Paragraph>
                          <PairTable idPrefix="env-host" rows={draft.hosts} onChange={(v) => setDraft({ ...draft, hosts: v })}
                            ro={false} kPh="域名，如 api.example.com" vPh="IP，如 10.0.0.8" fit={narrow} />
                        </div>
                        <div className="tp-formgroup">
                          <div className="tp-formgroup-head">超时</div>
                          <Space wrap>
                          <InputNumber data-testid="env-timeout-connect" min={1} max={600000} step={500}
                            style={{ width: 190 }} addonBefore="连接超时" addonAfter="ms"
                            placeholder="回退上方单超时" value={draft.timeouts.connect_ms}
                            onChange={(v) => setDraft({
                              ...draft,
                              timeouts: { ...draft.timeouts, connect_ms: v == null ? null : Number(v) },
                            })} />
                          <InputNumber data-testid="env-timeout-response" min={1} max={600000} step={500}
                            style={{ width: 190 }} addonBefore="响应超时" addonAfter="ms"
                            placeholder="回退上方单超时" value={draft.timeouts.response_ms}
                            onChange={(v) => setDraft({
                              ...draft,
                              timeouts: { ...draft.timeouts, response_ms: v == null ? null : Number(v) },
                            })} />
                            <Typography.Text type="secondary" className="tp-text-sm">
                              留空则沿用上方单一超时。
                            </Typography.Text>
                          </Space>
                        </div>
                      </div>
                    ) },
                    { key: "domains", label: `域名（${draft.domains.filter(([, u]) => u.trim() !== "").length}）`, children: (
                      <DomainsTab rows={draft.domains} mods={mods} failed={modsFailed}
                        onChange={(v) => setDraft({ ...draft, domains: v })} />
                    ) },
                    { key: "auth", label: "全局认证", children: (
                      <AuthTab value={draft.auth} onChange={(v) => setDraft({ ...draft, auth: v })} />
                    ) },
                    { key: "assertions", label: `全局断言（${draft.assertions.length}）`, children: (
                      <AssertionEditor rows={draft.assertions} prefix="env-global"
                        onChange={(v) => setDraft({ ...draft, assertions: v })} />
                    ) },
                    { key: "extractors", label: `全局提取（${draft.extractors.length}）`, children: (
                      <ExtractorListEditor rows={draft.extractors} prefix="env-global-extract"
                        onChange={(v) => setDraft({ ...draft, extractors: v })} />
                    ) },
                    { key: "certificate", label: "证书配置", children: (
                      <CertificateTab projectId={projectId} value={draft.certificate}
                        onChange={(v) => setDraft({ ...draft, certificate: v })} />
                    ) },
                    { key: "databases", label: `数据库配置（${draft.databases.length}）`, children: (
                      <DatabasesTab rows={draft.databases} projectId={projectId} envId={draft.id}
                        canManage={canManage}
                        onChange={(v) => setDraft({ ...draft, databases: v })} />
                    ) },
                    { key: "tcp", label: "TCP 配置", children: (
                      <TcpTab value={draft.tcp} onChange={(v) => setDraft({ ...draft, tcp: v })} />
                    ) },
                    { key: "ws", label: "WebSocket 配置", children: (
                      <WsTab value={draft.ws} onChange={(v) => setDraft({ ...draft, ws: v })} />
                    ) },
                    { key: "ssh", label: `SSH 连接（${draft.ssh.length}）`, children: (
                      <SshTab rows={draft.ssh}
                        onChange={(v) => setDraft({ ...draft, ssh: v })} />
                    ) },
                    { key: "mqtt", label: `MQTT 连接（${draft.mqtt.length}）`, children: (
                      <BrokerTab kind="mqtt" rows={draft.mqtt}
                        onChange={(v) => setDraft({ ...draft, mqtt: v })} />
                    ) },
                    { key: "amqp", label: `AMQP 连接（${draft.amqp.length}）`, children: (
                      <BrokerTab kind="amqp" rows={draft.amqp}
                        onChange={(v) => setDraft({ ...draft, amqp: v })} />
                    ) },
                    { key: "dubbo", label: `Dubbo 连接（${draft.dubbo.length}）`, children: (
                      <DubboTab rows={draft.dubbo}
                        onChange={(v) => setDraft({ ...draft, dubbo: v })} />
                    ) },
                    { key: "http", label: "HTTP 配置", children: (
                      <HttpTab value={draft.http} onChange={(v) => setDraft({ ...draft, http: v })} />
                    ) },
                    { key: "fake_error", label: "误报判定", children: (
                      <FakeErrorTab value={draft.fake_error} onChange={(v) => setDraft({ ...draft, fake_error: v })} />
                    ) },
                    { key: "scripts", label: "前后置脚本", children: (
                      <ScriptsTab value={draft.scripts} onChange={(v) => setDraft({ ...draft, scripts: v })}
                        projectId={projectId} />
                    ) },
                  ]} />
                  <Typography.Text type="secondary" className="tp-text-sm">
                    在 URL、参数、请求头、断言里用 `${"{"}变量名{"}"}` 引用；同名时这里覆盖全局配置。
                  </Typography.Text>
                </Space>
              )
  );

  // D1100：MS 式环境列表四列（环境名称 / 项目 / 环境域名 / 操作）。不画勾选列：后端没有批量
  // 删除端点，勾了也只能逐个点，摆设列不如不画。
  // D1613：1024 展开态实测 cw=470，四列被压成 104/82/156/128（项目列 82px 只装得下 3 个字）。
  // ≤1439 收「项目」列（顶栏已显示当前项目），≤1200 再收「环境域名」——名称列拿回整行。
  // 与 projectVersions/schedules 同口径：只改屏幕上画哪些列，不动选择、不动编辑抽屉。
  const narrowCols = useNarrowColumns();
  const narrowLayout = useNarrowLayout();
  const envCols: AdminTableProps<EnvRow>["columns"] = [
    {
      title: "环境名称", key: "name", dataIndex: "name",
      render: (_: unknown, e: EnvRow) => (
        <Space size={6}>
          <Typography.Text ellipsis>{e.name}</Typography.Text>
          {e.id === selected && <Tag color="blue">当前</Tag>}
        </Space>
      ),
    },
    ...(narrowCols ? [] : [{ title: "项目", key: "project", render: () => project?.name ?? "—" }]),
    {
      title: "环境域名", key: "domain",
      render: (_: unknown, e: EnvRow) => (
        <Typography.Text type="secondary" className="tp-text-sm" ellipsis
          style={{ maxWidth: 220 }} data-testid="env-item-domain"
          title={envDomainText(e)}>{envDomainText(e)}</Typography.Text>
      ),
    },
    {
      title: "操作", key: "ops", width: 120,
      render: (_: unknown, e: EnvRow) => {
        const ops: RowOperatorItem[] = [
          { key: "edit", label: "编辑环境", icon: <EditOutlined />, tone: "primary" as const,
            testId: "env-edit", onClick: () => { setDraft(draftFrom(e)); setEditorOpen(true); } },
          ...(canCreate ? [{ key: "copy", label: "复制环境", icon: <CopyOutlined />, tone: "info" as const,
            testId: "env-copy", onClick: () => void copy(e) }] : []),
          ...(canManage ? [{ key: "delete", label: "删除环境", icon: <DeleteOutlined />, tone: "danger" as const,
            testId: "env-delete", onClick: () => remove(e) }] : []),
        ];
        return <RowActions testId="env-row-actions" operators={ops} />;
      },
    },
  ];

  // D1100：嵌入形态换成 MS 式表格（点行 / 编辑进「配置环境」抽屉）；Modal 形态的原主从 Row
  // 一字不改（设置弹窗里的左列列表与搜索框不动）。
  const shownEnvCols = narrowLayout ? envCols.filter((c) => c.key !== "domain") : envCols;
  const envTab = embedded ? (
    <AdminTable<EnvRow> rowKey="id" dataSource={shownEnvs} columns={shownEnvCols}
      pagination={false} locale={{ emptyText: envEmpty }}
      onRow={(e) => ({
        "data-testid": "env-item",
        onClick: (ev: React.MouseEvent<HTMLElement>) => {
          if ((ev.target as HTMLElement).closest("button,a")) return;
          setDraft(draftFrom(e)); setEditorOpen(true);
        },
        style: { cursor: "pointer", background: e.id === selected ? "var(--tp-bg-selected)" : undefined },
      } as React.HTMLAttributes<HTMLElement>)}
    />
  ) : (
          // wrap={false} 不是可选项：antd 只在 wrap===false 时给 Col 补 min-width:0，
          // 否则 flex-basis 会被 Tab 栏 12 个标签的 min-content 顶开——实测右列
          // 「656px」渲染成 1225、左列表被压到 623（1980 视口）。
          // 2026-12-04（业主追问「界线在哪」）：此前两栏之间没有任何可见边界——
          // 左列 240、右列 926，中间只有 16px 空隙，两栏底又都是纯白，于是「选环境」和
          // 「编辑环境」读成一整块。现在按 §4.2 的口径：左栏是导航（inset 底 + 右侧 1px 线），
          // 右栏是正文（白底 + 20px 起手留白）。gutter 归零，间距由 .tp-envsplit 自己给，
          // 免得 antd 的 8px padding 把线的位置算歪。
          <Row gutter={0} wrap={false} className="tp-envsplit">
            <Col flex="0 0 240px" style={{ minWidth: 0 }}>
              <Space direction="vertical" style={{ width: "100%" }} size={8}>
                {/* 2026-12-04 模块分隔审计：这里原来是 bordered 列表——外面一圈列表边框 +
                    每项一条分隔线 + 整块又住在 .tp-card 里，三层框套在一起。
                    左列是「选哪个环境」的导航，按分隔规矩属于卡内的一组：去掉外框，
                    只保留行间细线；选中态用底色（下方 List.Item 的 bg-selected）而不是再描边。 */}
                {/* D925：嵌入形态把搜索挪到顶部工具栏（对齐 MS 环境页：左动作组 + 右搜索）；
                    Modal 形态保持原样，左列仍有搜索框。 */}
                {!embedded && (
                  <Input.Search data-testid="env-search" allowClear size="small"
                    placeholder="根据名称搜索" value={envKeyword}
                    onChange={(ev) => setEnvKeyword(ev.target.value)} />
                )}
                <List size="small"
                  dataSource={shownEnvs}
                  locale={{ emptyText: envEmpty }}
                  renderItem={(e) => (
                    <List.Item
                      data-testid="env-item"
                      style={{
                        cursor: "pointer",
                        background: draft?.id === e.id || (!draft && e.id === selected) ? "var(--tp-bg-selected)" : undefined,
                        paddingLeft: 8,
                      }}
                      onClick={() => setDraft(draftFrom(e))}
                      actions={[
                        ...(canCreate ? [
                          <Tooltip key="c" title="复制环境（含变量/域名/HTTP 配置/脚本）">
                            <Button size="small" type="text" icon={<CopyOutlined />}
                              data-testid="env-copy" aria-label={"复制环境-" + e.name}
                              onClick={(ev) => { ev.stopPropagation(); void copy(e); }} />
                          </Tooltip>,
                        ] : []),
                        ...(canManage ? [
                          <Tooltip key="d" title="删除环境">
                            <Button size="small" type="text" danger icon={<DeleteOutlined />}
                              data-testid="env-delete" aria-label={"删除环境-" + e.name}
                              onClick={(ev) => { ev.stopPropagation(); remove(e); }} />
                          </Tooltip>,
                        ] : []),
                      ]}
                    >
                      <Space direction="vertical" size={0} style={{ minWidth: 0 }}>
                        <Space size={6}>
                          <Typography.Text ellipsis style={{ maxWidth: 110 }}>{e.name}</Typography.Text>
                          {e.id === selected && <Tag color="blue">当前</Tag>}
                        </Space>
                        <Typography.Text type="secondary" className="tp-text-sm" ellipsis
                          style={{ maxWidth: 150 }} data-testid="env-item-domain"
                          title={envDomainText(e)}>{envDomainText(e)}</Typography.Text>
                      </Space>
                    </List.Item>
                  )}
                />
                {/* D925：嵌入形态的「创建环境」在顶部工具栏（对齐 MS）；Modal 形态保留这里。 */}
                {canCreate && !embedded && (
                  <Button block icon={<PlusOutlined />} data-testid="env-new"
                    onClick={() => setDraft(blankEnv(envs.length ? Math.max(...envs.map((x) => x.position)) + 1 : 0))}>
                    新建环境
                  </Button>
                )}
              </Space>
            </Col>
            {/* 左列定宽 240（列表不需要更宽，长名字 ellipsis），右列吃余量：
                浮层 960 下内容宽 912 − 240 − 16 = 656，动作行自然宽 612 + loading 22 + 垫 16
                = 650 ≤ 656，不换行——所以 240 不是随手取的，它让窄容器下右列正好回到
                原本算好的 656。宽屏下多出来的宽度给表单，比给列表有用。 */}
            <Col flex="1 1 0" style={{ minWidth: 0 }}>
              {editorPane}
            </Col>
          </Row>
  );

  const tabs = (
    <Tabs activeKey={tab} onChange={setTab} items={[
        // D1261：MS 设置 → 环境管理的页签文案是「环境列表 / 环境组」；第一项逐字对齐「环境列表」。
        { key: "env", label: "环境列表", children: envTab },
        // D1420：MS「设置 → 环境管理」第二页签是「环境组」，挂回既有 EnvGroupsPanel
        // （D200 的面板此前只在「执行配置」页里出现，环境管理页却留着「项目全局配置」）。
        { key: "global", label: "环境组", children: (
          <EnvGroupsPanel projectId={projectId}
            canCreate={can(envGroupPerms, "env:group:create")}
            canUpdate={can(envGroupPerms, "env:group:update")}
            canDelete={can(envGroupPerms, "env:group:delete")}
            canSaveView={can(envGroupPerms, "search:view:create")}
            canDeleteView={can(envGroupPerms, "search:view:delete")} />
        ) },
      ]} />
  );

  return (
    <>
      {embedded ? (
        <>
        <Space direction="vertical" size={12} style={{ width: "100%" }}>
          {/* D925：嵌入形态的工具栏对齐 MS 环境页——左「创建环境 / 导入 / 导出」成组，
              右「根据名称搜索」。此前左侧只有一句口径说明，搜索挤在 240px 窄列里，
              导入/导出是没文字的图标钮。Modal 形态（设置弹窗）不动。 */}
          <div className="tp-env-toolbar" data-testid="env-toolbar">
            <Space wrap size={8}>
              {canCreate && (
                <Button type="primary" icon={<PlusOutlined />} data-testid="env-new"
                  onClick={() => { setDraft(blankEnv(envs.length ? Math.max(...envs.map((x) => x.position)) + 1 : 0)); setEditorOpen(true); }}>
                  创建环境
                </Button>
              )}
              {canCreate && (
                <Button icon={<UploadOutlined />} aria-label="导入环境" data-testid="env-import"
                  onClick={() => setImportOpen(true)}>导入</Button>
              )}
              {canCreate && (
                <Button icon={<DownloadOutlined />} aria-label="导出环境" data-testid="env-export"
                  onClick={exportEnvironments}>导出</Button>
              )}
            </Space>
            <Input.Search data-testid="env-search" allowClear className="tp-env-toolbar-search"
              placeholder="根据名称搜索" value={envKeyword}
              onChange={(ev) => setEnvKeyword(ev.target.value)} />
          </div>
          {tabs}
        </Space>
        {/* D1100：MS 的「配置环境」浮层——编辑区在抽屉里，关掉回到表格。 */}
        <DrawerShell open={editorOpen} forceRender onClose={() => setEditorOpen(false)} title="配置环境">
          {editorPane}
        </DrawerShell>
        </>
      ) : (
        <ModalShell open={open} onCancel={onClose} size="xl" centered destroyOnHidden title="环境与全局配置"
          footer={<Button type="primary" data-testid="env-close" onClick={onClose}>完成</Button>}>
          {tabs}
        </ModalShell>
      )}
      <EnvImportModal open={importOpen} projectId={projectId} onClose={() => setImportOpen(false)}
        onImported={onReload} onSelect={onSelect} />
      <EnvHistoryDrawer open={historyOpen && !!draft?.id} onClose={() => setHistoryOpen(false)}
        projectId={projectId} envId={draft?.id ?? ""} envName={draft?.name ?? ""} />
      <VarsImportModal open={varsImportOpen} onClose={() => setVarsImportOpen(false)}
        onApply={(incoming) => {
          if (!draft) return;
          // 常量型进 vars 常量表（同名覆盖，保序），其余类型进 var_defs（同名覆盖）。
          const constDefs = incoming.filter((d) => d.type === "constant");
          const typedDefs = incoming.filter((d) => d.type !== "constant");
          let varsRows = draft.vars;
          for (const d of constDefs) {
            const name = d.name.trim();
            const val = (d as { value: string }).value;
            const at = varsRows.findIndex((r) => r[0].trim() === name);
            varsRows = at >= 0
              ? varsRows.map((r, i) => (i === at ? [name, val] : r))
              : [...varsRows, [name, val]];
          }
          setDraft({
            ...draft, vars: varsRows,
            var_defs: mergeVarDefs(draft.var_defs, typedDefs as EnvVarDef[]),
          });
          setVarsImportOpen(false);
          message.success(`已导入 ${incoming.length} 个变量到草稿，保存环境后生效`);
        }} />
    {/* D139：删除被引用拦下时点名「是谁在引用」。三个数各说各的，一句只担一件事：
         own→列名字，foreign→只报条数（跨项目的名字在这屏够不着，点了只会让人在本项目里找它），
         details_hidden→缺哪把权限；details_truncated→被上限截了几条。 */}
    {inUse && (
      <ModalShell open title="删除被拦截：该环境正被引用" size="md" centered okText="知道了"
        cancelButtonProps={{ style: { display: "none" } }}
        okButtonProps={{ "data-testid": "env-inuse-close" }}
        onOk={() => setInUse(null)} onCancel={() => setInUse(null)}>
        <div data-testid="env-inuse">
          <Typography.Paragraph>
            「{inUse.name}」被 <Typography.Text strong>{inUse.details.count}</Typography.Text> 处引用，先解绑再删。
          </Typography.Paragraph>
          {ENV_REF_KEYS.map((k) => {
            const d = inUse.details[k];
            if (!d) return null;
            // 只认后端的 details_hidden——它是请求当时按调用者真实权限算的。
            // 这里刻意不学 notifyChannels.tsx:492 再 `|| !matchPerm(本地 perms)`：本地
            // project.my_perms 可能还没拉到（patternsForProject 回 []），那样会给一个
            // **有权限**的人看「需要 xxx 权限」——正是后端 test_..._cross_project_reference
            // 刚钉死不许出现的那句假话。权限判断的权威在后端，前端只负责把 true 说成人话。
            return (
              <div key={k} data-testid={"env-inuse-" + k} style={{ marginBottom: 12 }}>
                <Typography.Text strong>{d.label}</Typography.Text>
                <Typography.Text>：{d.count} 条</Typography.Text>
                {d.details_hidden ? (
                  // 空的原因说成「缺权限」——这一格是真的（后端按调用者权限咽掉了明细）
                  <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginBottom: 0 }}>
                    明细需要 {ENV_REF_PERM[k]} 权限，当前不可见。
                  </Typography.Paragraph>
                ) : (
                  <>
                    {d.own > 0 && (
                      <ul style={{ margin: 0, paddingLeft: 20 }}>
                        {d.items.map((it) => <li key={it.id} data-testid="env-inuse-item">{it.name}</li>)}
                      </ul>
                    )}
                    {d.details_truncated && (
                      <Typography.Paragraph type="secondary" data-testid="env-inuse-truncated"
                        className="tp-text-sm" style={{ marginBottom: 0 }}>
                        仅列前 {d.items.length} 条，另有 {d.own - d.items.length} 条本项目内的引用未列出。
                      </Typography.Paragraph>
                    )}
                    {/* foreign 与权限无关：有权限也拿不到名字，所以这句绝不能写成「无权限查看」
                        （那会让人去申请一个申请了也没用的权限）。 */}
                    {d.foreign > 0 && (
                      <Typography.Paragraph type="secondary" data-testid="env-inuse-foreign"
                        className="tp-text-sm" style={{ marginBottom: 0 }}>
                        另有 {d.foreign} 条在其它项目，不在此列出；它们同样拦住这次删除，请到对应项目解绑。
                      </Typography.Paragraph>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      </ModalShell>
    )}
    </>
  );
}

/** 0139：类型化变量编辑器（CSV / LIST / COUNTER / RANDOM / 常量）。
 *  与常量表（env-var-*）分块：存量 [[k,v]] 继续走 PairTable，新类型落 config.var_defs；
 *  同名时类型定义覆盖常量（后端 resolve_env_layers 的口径）。 */
function TypedVarsEditor({ value, onChange, constants, onImportOpen }: {
  value: EnvVarDef[];
  onChange: (v: EnvVarDef[]) => void;
  constants: Rows;
  onImportOpen: () => void;
}) {
  const update = (i: number, patch: Partial<EnvVarDef>) => {
    onChange(value.map((d, j) => (j === i ? ({ ...d, ...patch } as EnvVarDef) : d)));
  };
  const changeType = (i: number, type: EnvVarType) => {
    const name = value[i].name;
    // 编辑起点给最小合法值（不替用户编业务数值）：COUNTER 1..1 步长 1、RANDOM 0..0。
    let next: EnvVarDef;
    if (type === "constant") next = { name, type, value: "" };
    else if (type === "csv") next = { name, type, value: "", row: 1, col: 1 };
    else if (type === "list") next = { name, type, value: "", mode: "random" };
    else if (type === "counter") next = { name, type, start: 1, end: 1, increment: 1 };
    else next = { name, type, min: 0, max: 0 };
    onChange(value.map((d, j) => (j === i ? next : d)));
  };
  // 导出含常量层（常量 + 类型化，同名以类型化定义为准），让导入导出覆盖一整个变量面
  const exportDefs = (): EnvVarDef[] => {
    const typedNames = new Set(value.map((d) => d.name.trim()));
    const consts = toPairs(constants).filter(([k]) => !typedNames.has(k))
      .map(([k, v]) => ({ name: k, type: "constant" as const, value: v }));
    return [...consts, ...value];
  };
  const download = (format: "csv" | "json") => {
    const defs = exportDefs();
    if (!defs.length) { message.warning("还没有变量可导出"); return; }
    const text = exportVarDefsText(defs, format);
    downloadBlob(new Blob([text], {
      type: format === "csv" ? "text/csv;charset=utf-8" : "application/json",
    }), "env-variables." + format);
  };
  const issues = validateVarDefs(value);
  const issueAt = (i: number) => issues.find((x) => x.index === i)?.msg;
  return (
    <Space direction="vertical" size={8} style={{ width: "100%" }}>
      <Space wrap size={8}>
        <Button size="small" icon={<PlusOutlined />} data-testid="env-typedef-add"
          disabled={value.length >= MAX_ENV_VAR_DEFS}
          onClick={() => onChange([...value, { name: "", type: "constant", value: "" }])}>
          添加类型化变量（最多 {MAX_ENV_VAR_DEFS} 条）
        </Button>
        <Button size="small" data-testid="env-vars-export-csv" onClick={() => download("csv")}>导出变量 CSV</Button>
        <Button size="small" data-testid="env-vars-export-json" onClick={() => download("json")}>导出变量 JSON</Button>
        <Button size="small" data-testid="env-vars-import-open" icon={<UploadOutlined />}
          onClick={onImportOpen}>导入变量（CSV / JSON）</Button>
      </Space>
      {value.map((d, i) => (
        <div key={i} data-testid={"env-typedef-row-" + i}
          style={{ borderBottom: "1px solid var(--tp-border, #f0f0f0)", paddingBottom: 8 }}>
          <Space wrap size={6}>
            <Select size="small" style={{ width: 112 }} value={d.type}
              data-testid={"env-typedef-" + i + "-type"}
              options={ENV_VAR_TYPES}
              onChange={(t) => changeType(i, t as EnvVarType)} />
            <Input size="small" style={{ width: 150 }} placeholder="变量名（如 token）"
              data-testid={"env-typedef-" + i + "-name"} value={d.name}
              onChange={(e) => update(i, { name: e.target.value } as Partial<EnvVarDef>)} />
            {d.type === "constant" && (
              <Input size="small" style={{ width: 260 }} placeholder="常量值"
                data-testid={"env-typedef-" + i + "-value"} value={d.value}
                onChange={(e) => update(i, { value: e.target.value } as Partial<EnvVarDef>)} />
            )}
            {d.type === "csv" && (
              <>
                <Input.TextArea rows={2} style={{ width: 320, fontSize: 12 }} className="tp-mono"
                  placeholder={"CSV 文本（含表头/数据行），如：\nname,age\n张三,18"}
                  data-testid={"env-typedef-" + i + "-value"} value={d.value}
                  onChange={(e) => update(i, { value: e.target.value } as Partial<EnvVarDef>)} />
                <Input size="small" style={{ width: 72 }} placeholder="分隔符 ,"
                  data-testid={"env-typedef-" + i + "-delimiter"}
                  value={d.delimiter ?? ENV_CSV_DEFAULT_DELIMITER}
                  onChange={(e) => update(i, { delimiter: e.target.value } as Partial<EnvVarDef>)} />
                <InputNumber size="small" style={{ width: 96 }} min={1} placeholder="行 1"
                  addonBefore="行" data-testid={"env-typedef-" + i + "-row"}
                  value={Number.isFinite(d.row) ? d.row : 1}
                  onChange={(v) => update(i, { row: v == null ? 1 : Number(v) } as Partial<EnvVarDef>)} />
                <InputNumber size="small" style={{ width: 96 }} min={1} placeholder="列 1"
                  addonBefore="列" data-testid={"env-typedef-" + i + "-col"}
                  value={Number.isFinite(d.col) ? d.col : 1}
                  onChange={(v) => update(i, { col: v == null ? 1 : Number(v) } as Partial<EnvVarDef>)} />
              </>
            )}
            {d.type === "list" && (
              <>
                <Input size="small" style={{ width: 220 }} placeholder="候选项，逗号分隔：a,b,c"
                  data-testid={"env-typedef-" + i + "-value"} value={d.value}
                  onChange={(e) => update(i, { value: e.target.value } as Partial<EnvVarDef>)} />
                <Select size="small" style={{ width: 130 }} value={d.mode}
                  data-testid={"env-typedef-" + i + "-mode"} options={ENV_LIST_MODES}
                  onChange={(m) => update(i, { mode: m as EnvListMode } as Partial<EnvVarDef>)} />
              </>
            )}
            {d.type === "counter" && (
              <>
                <InputNumber size="small" style={{ width: 108 }} addonBefore="起"
                  data-testid={"env-typedef-" + i + "-start"}
                  value={Number.isFinite(d.start) ? d.start : undefined}
                  onChange={(v) => update(i, { start: v == null ? NaN : Number(v) } as Partial<EnvVarDef>)} />
                <InputNumber size="small" style={{ width: 108 }} addonBefore="止"
                  data-testid={"env-typedef-" + i + "-end"}
                  value={Number.isFinite(d.end) ? d.end : undefined}
                  onChange={(v) => update(i, { end: v == null ? NaN : Number(v) } as Partial<EnvVarDef>)} />
                <InputNumber size="small" style={{ width: 118 }} addonBefore="步长"
                  data-testid={"env-typedef-" + i + "-increment"}
                  value={Number.isFinite(d.increment) ? d.increment : undefined}
                  onChange={(v) => update(i, { increment: v == null ? NaN : Number(v) } as Partial<EnvVarDef>)} />
              </>
            )}
            {d.type === "random" && (
              <>
                <InputNumber size="small" style={{ width: 108 }} addonBefore="最小"
                  data-testid={"env-typedef-" + i + "-min"}
                  value={Number.isFinite(d.min) ? d.min : undefined}
                  onChange={(v) => update(i, { min: v == null ? NaN : Number(v) } as Partial<EnvVarDef>)} />
                <InputNumber size="small" style={{ width: 108 }} addonBefore="最大"
                  data-testid={"env-typedef-" + i + "-max"}
                  value={Number.isFinite(d.max) ? d.max : undefined}
                  onChange={(v) => update(i, { max: v == null ? NaN : Number(v) } as Partial<EnvVarDef>)} />
              </>
            )}
            <Button size="small" type="text" danger icon={<DeleteOutlined />}
              aria-label={"删除类型化变量 " + (d.name || i)}
              data-testid={"env-typedef-" + i + "-del"}
              onClick={() => onChange(value.filter((_, j) => j !== i))} />
          </Space>
          {issueAt(i) && (
            <Typography.Text type="danger" className="tp-text-sm" style={{ display: "block" }}
              data-testid={"env-typedef-" + i + "-err"}>{issueAt(i)}</Typography.Text>
          )}
        </div>
      ))}
      <Typography.Text type="secondary" className="tp-text-sm">
        执行期真实解析：CSV 按 1 起行/列取单元格；LIST 随机或轮询（轮询游标在进程内，重启/多 worker
        各自从头）；COUNTER 自增并复用场景同一套有界推进（到止位锁死）；RANDOM 在闭区间抽整数。
        同名时这里的定义覆盖上方常量；值为 `${"{"}变量名{"}"}` 渲染。
      </Typography.Text>
    </Space>
  );
}

function VarsImportModal({ open, onClose, onApply }: {
  open: boolean;
  onClose: () => void;
  onApply: (defs: EnvVarDef[]) => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) { setText(""); setError(null); } }, [open]);
  function submit() {
    try {
      const defs = parseVarDefsText(text);
      onApply(defs);
    } catch (e) {
      setError(e instanceof Error ? e.message : "导入失败");
    }
  }
  return (
    <ModalShell open={open} title="导入环境变量" okText="导入" cancelText="取消" centered size="md"
      okButtonProps={{ "data-testid": "env-vars-import-submit" }}
      onCancel={onClose} onOk={submit} destroyOnHidden>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <Typography.Text type="secondary">
          支持「导出变量 CSV / JSON」生成的两格式：CSV 表头 name,type,value,config（config 为类型选项的
          JSON 串）；JSON 为 {"{"}format:"testpilot-env-vars","variables":[...]{"}"}。同名变量覆盖草稿，
          导入后需点「保存环境」才落库。
        </Typography.Text>
        <Input.TextArea data-testid="env-vars-import-text" rows={10} value={text} spellCheck={false}
          className="tp-mono" placeholder={"name,type,value,config\ntoken,constant,abc,"}
          onChange={(e) => setText(e.target.value)} />
        {error && <Alert type="error" showIcon message={error} data-testid="env-vars-import-error" />}
      </Space>
    </ModalShell>
  );
}

/** 域名设置（MeterSphere「环境配置 → 域名设置」）：接口写相对路径时按模块就近拼主机。 */
function DomainsTab({ rows, mods, failed, onChange }: {
  rows: Pair[];
  mods: { value: string; label: string }[] | null;
  failed: boolean;
  onChange: (rows: Pair[]) => void;
}) {
  const setCell = (i: number, idx: 0 | 1, v: string) => {
    onChange(rows.map((r, j) => (j === i ? (idx === 0 ? [v, r[1]] : [r[0], v]) : r)));
  };
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={8}>
      {failed && (
        <Typography.Text type="danger" data-testid="env-domains-failed">
          模块树没取到：只能编辑「默认」域名（模块留空那条），已有模块域名仍按原样保存，不会被清掉。
        </Typography.Text>
      )}
      {rows.map(([mod, url], i) => (
        <Space.Compact key={i} block>
          <Select
            data-testid="env-domain-module" style={{ width: 200 }} showSearch allowClear
            optionFilterProp="label" value={mod || undefined}
            placeholder={failed ? "默认（模块树没取到）" : "默认（不限模块）"}
            options={mods ?? []} loading={mods === null}
            onChange={(v) => setCell(i, 0, v ?? "")}
          />
          <Input data-testid="env-domain-url" style={{ flex: 1 }} value={url}
            placeholder="http://api.example.com" onChange={(e) => setCell(i, 1, e.target.value)} />
          <Tooltip title="删除这条域名">
            <Button icon={<DeleteOutlined />} aria-label="删除域名" data-testid="env-domain-del"
              disabled={rows.length <= 1} onClick={() => onChange(rows.filter((_, j) => j !== i))} />
          </Tooltip>
        </Space.Compact>
      ))}
      <Button block icon={<PlusOutlined />} data-testid="env-domain-add"
        onClick={() => onChange([...rows, ["", ""]])}>加一条域名</Button>
      <Typography.Text type="secondary" className="tp-text-sm">
        接口路径是相对路径（如 <code>/login</code>）时，按接口所属模块取最近的域名；
        模块留空的那条是默认域名。UI 用例只把默认域名当 base_url。
      </Typography.Text>
    </Space>
  );
}

const HTTP_FIELDS: { key: Exclude<keyof DraftHttp, "conditions">; label: string; desc: string }[] = [
  { key: "follow_redirects", label: "跟随重定向", desc: "关（默认）时 3xx 原样返回，需要在断言里自己判 302/307" },
  { key: "verify_ssl", label: "校验证书", desc: "关掉可跑自签名/内网 HTTPS；关掉即不再验证对端身份" },
  { key: "http2", label: "启用 HTTP/2", desc: "需要服务端支持 h2；本机已安装 h2 依赖" },
  { key: "cookie_share", label: "Cookie 共享", desc: "同一场景内跨步骤共用 Cookie（第二步能读到第一步的 Set-Cookie）" },
];

function HttpTab({ value, onChange }: { value: DraftHttp; onChange: (v: DraftHttp) => void }) {
  // D953：HTTP 条件表里也有一张 PairTable（同为 plain，scroll.x 420），窄档同法收掉保底。
  const narrow = useNarrowLayout();
  const issues = httpConditionIssues(value.conditions);
  const writeCond = (i: number, patch: Partial<DraftHttpCondition>) =>
    onChange({ ...value, conditions: value.conditions.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const tri = (v: boolean | null) => (v === null ? "" : v ? "true" : "false");
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={10}>
      {HTTP_FIELDS.map((f) => (
        <div key={f.key} style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
          <Switch data-testid={"env-http-" + f.key} checked={value[f.key]}
            onChange={(v) => onChange({ ...value, [f.key]: v })} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <Typography.Text>{f.label}</Typography.Text>
            <div><Typography.Text type="secondary" className="tp-text-sm">{f.desc}</Typography.Text></div>
          </div>
        </div>
      ))}
      <div className="tp-formgroup">
        <div className="tp-formgroup-head">HTTP 条件表（命中条件切换本次请求的配置）</div>
        <Space direction="vertical" style={{ width: "100%" }} size={8}>
          {value.conditions.map((c, i) => (
            <div key={i} data-testid={"env-http-cond-row-" + i}
              style={{ border: "1px solid var(--tp-split)", borderRadius: 6, padding: 8 }}>
              <Space wrap size={6}>
                <Select size="small" style={{ width: 130 }} value={c.match}
                  data-testid={"env-http-cond-" + i + "-match"} options={HTTP_COND_MATCHES}
                  onChange={(m) => writeCond(i, { match: m as HttpCondMatch })} />
                <Input size="small" style={{ width: 240 }} placeholder={c.match === "all" ? "（全部请求，无需值）" : "要匹配的路径或 URL"}
                  disabled={c.match === "all"} value={c.value}
                  data-testid={"env-http-cond-" + i + "-value"}
                  onChange={(e) => writeCond(i, { value: e.target.value })} />
                <Button size="small" type="text" danger icon={<DeleteOutlined />}
                  data-testid={"env-http-cond-" + i + "-del"}
                  onClick={() => onChange({ ...value, conditions: value.conditions.filter((_, j) => j !== i) })} />
              </Space>
              <div style={{ marginTop: 6 }}>
                <Typography.Text type="secondary" className="tp-text-sm">命中时覆盖请求头（同名覆盖）</Typography.Text>
                <PairTable idPrefix={"env-http-cond-" + i + "-hdr"} rows={c.headers}
                  onChange={(rows) => writeCond(i, { headers: rows })}
                  ro={false} kPh="头名，如 X-Tenant" vPh="值，可写 ${var}" fit={narrow} />
              </div>
              <Space wrap size={12} style={{ marginTop: 6 }}>
                {HTTP_OVERRIDE_KEYS.map((k) => (
                  <Space key={k} size={4}>
                    <Typography.Text className="tp-text-sm">{HTTP_OVERRIDE_LABELS[k]}</Typography.Text>
                    <Select size="small" style={{ width: 118 }}
                      data-testid={"env-http-cond-" + i + "-ov-" + k}
                      value={tri(c.overrides[k])}
                      options={[
                        { value: "", label: "跟随环境" },
                        { value: "true", label: "本次开启" },
                        { value: "false", label: "本次关闭" },
                      ]}
                      onChange={(v) => writeCond(i, {
                        overrides: { ...c.overrides, [k]: v === "" ? null : v === "true" },
                      })} />
                  </Space>
                ))}
              </Space>
            </div>
          ))}
          <Button size="small" type="dashed" block icon={<PlusOutlined />} data-testid="env-http-cond-add"
            disabled={value.conditions.length >= 50}
            onClick={() => onChange({ ...value, conditions: [...value.conditions, blankHttpCondition()] })}>
            添加条件（最多 50 条）
          </Button>
          {issues.length > 0 && (
            <div data-testid="env-http-cond-issues">
              {issues.map((msg) => (
                <Typography.Text key={msg} type="danger" className="tp-text-sm" style={{ display: "block" }}>
                  {msg}
                </Typography.Text>
              ))}
            </div>
          )}
        </Space>
      </div>
      <Typography.Text type="secondary" className="tp-text-sm">
        条件按顺序取第一条命中，按请求最终 URL 判定（路径包含 / 路径等于 / URL 包含 / 全部）；
        未配条件时请求行为与此前一致。按模块匹配不在支持范围内（执行核看不到模块 id）。
      </Typography.Text>
    </Space>
  );
}

function FakeErrorTab({ value, onChange }: {
  value: DraftFakeError; onChange: (v: DraftFakeError) => void;
}) {
  const fields: { key: keyof DraftFakeError; label: string; desc: string }[] = [
    { key: "enabled", label: "启用误报判定", desc: "关掉时规则库完全不参与判定，执行结果与上线前一致（默认关）" },
    { key: "higher_than_error", label: "断言失败时置误报", desc: "命中规则且本次本来失败 ⇒ 结论记「误报」：不计通过也不计失败，只算已执行" },
    { key: "higher_than_success", label: "断言成功时置误报", desc: "命中规则且本次本来通过 ⇒ 同样记「误报」而不是留「通过」——用于已知问题尚未修复但断言太宽的场景" },
  ];
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={10}>
      {fields.map((f) => (
        <div key={f.key} style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
          <Switch data-testid={"env-fake-error-" + f.key} checked={value[f.key]}
            onChange={(v) => onChange({ ...value, [f.key]: v })} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <Typography.Text>{f.label}</Typography.Text>
            <div><Typography.Text type="secondary" className="tp-text-sm">{f.desc}</Typography.Text></div>
          </div>
        </div>
      ))}
      <Typography.Text type="secondary" className="tp-text-sm">
        规则库在「执行配置 → 误报库」维护；命中的规则名会记进运行详情，报告里能查凭哪条规则免的罪。
        请求本身没发出去（连接失败/超时）时没有可比对的响应，不会被免成误报。
      </Typography.Text>
      <Typography.Text type="secondary" className="tp-text-sm">
        与 MeterSphere 字段对应：本页总开关等价 useErrorCode，后两条分别等价 higherThanError /
        higherThanSuccess；旧环境配置里顶层写 useErrorCode / higherThan* 也会被兼容读取。
      </Typography.Text>
    </Space>
  );
}

/** D351：环境前后置脚本的公共脚本引用位（宿主自拉、拉不到就空列表）。
 *  存 config.scripts.{phase}.script_id；执行链经 REGISTRY 的 public_script_resolve 取正文。 */
function useScriptOptions(projectId: string) {
  const [options, setOptions] = useState<{ value: string; label: string }[]>([]);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const r = await projectAssetsApi.scripts(projectId);
        if (alive) setOptions(r.items.filter((s) => s.enabled)
          .map((s: ScriptRow) => ({ value: s.id, label: s.name + "（" + s.language + "）" })));
      } catch { /* 空下拉，client 已 toast */ }
    })();
    return () => { alive = false; };
  }, [projectId]);
  return options;
}

function EnvScriptRefSelect(props: { projectId: string; disabled: boolean; value: string | null;
                                      testId: string; onChange: (v: string | null) => void }) {
  const options = useScriptOptions(props.projectId);
  return (
    <Select data-testid={props.testId} style={{ width: "100%" }} showSearch optionFilterProp="label"
      disabled={props.disabled} allowClear value={props.value}
      placeholder={options.length ? "选一条公共脚本（优先于内联正文）" : "还没有启用的公共脚本"}
      options={options}
      onChange={(v) => props.onChange(v ?? null)} />
  );
}

function ScriptsTab({ value, onChange, projectId }: {
  value: { setup: DraftScript; teardown: DraftScript };
  onChange: (v: { setup: DraftScript; teardown: DraftScript }) => void;
  projectId: string;
}) {
  const one = (phase: "setup" | "teardown", label: string, tip: string) => {
    const s = value[phase];
    const setPhase = (patch: Partial<DraftScript>) =>
      onChange({ ...value, [phase]: { ...s, ...patch } });
    // D351：公共脚本引用位与内联正文二选一（互斥）：选引用清掉 code、敲 code 清掉引用。
    // 执行链经 REGISTRY 的 public_script_resolve 取正文，与场景 script 步骤同一把尺。
    return (
      <div data-testid={"env-script-" + phase}>
        <Space style={{ marginBottom: 6 }} wrap>
          <Switch data-testid={"env-script-enabled-" + phase} checked={s.enabled}
            onChange={(v) => setPhase({ enabled: v })} />
          <Typography.Text strong>{label}</Typography.Text>
          <Typography.Text type="secondary" className="tp-text-sm">{tip}</Typography.Text>
        </Space>
        <Space direction="vertical" style={{ width: "100%" }} size={6}>
          <EnvScriptRefSelect projectId={projectId} disabled={!s.enabled} value={s.script_id}
            testId={"env-script-ref-" + phase}
            onChange={(v) => setPhase({ script_id: v, ...(v ? { code: "" } : {}) })} />
          <Input.TextArea
            data-testid={"env-script-code-" + phase} value={s.code} rows={5} spellCheck={false}
            disabled={!s.enabled} style={{ fontFamily: "var(--tp-font-mono, monospace)", fontSize: 12 }}
            placeholder={"ctx.vars['token'] = '...'\n# 可读 ctx.last_response（仅后置脚本）"}
            onChange={(e) => setPhase({ code: e.target.value, ...(e.target.value ? { script_id: null } : {}) })}
          />
        </Space>
      </div>
    );
  };
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={12}>
      {one("setup", "前置脚本", "每个请求发出前执行；改的变量参与本次请求渲染，失败则不发请求")}
      {one("teardown", "后置脚本", "收到响应后执行；可读 ctx.last_response，写的变量供后续步骤使用")}
      <Typography.Text type="secondary" className="tp-text-sm">
        与场景脚本同一个沙箱：`ctx.vars` 读写变量，可用 json/re/math 等白名单模块，
        单段超时 5 秒；出网默认关闭。语言仅 Python。
      </Typography.Text>
    </Space>
  );
}

// —— D397 环境高级配置 Tab ————————————————————————————————


/** 密文输入：GET 只回 `*_set`，所以「留空」必须区分「保留旧值」与「清除」。 */
function SecretInput({ value, isSet, onChange, testId, placeholder }: {
  value: string;
  isSet: boolean;
  onChange: (value: string, cleared: boolean) => void;
  testId: string;
  placeholder?: string;
}) {
  return (
    <Space.Compact style={{ width: "100%", maxWidth: 560 }}>
      <Input.Password data-testid={testId} value={value}
        placeholder={isSet ? "已设置，留空保留；输入新值覆盖" : (placeholder ?? "未设置")}
        onChange={(e) => onChange(e.target.value, false)} />
      {isSet && (
        <Button data-testid={testId + "-clear"} onClick={() => onChange("", true)}>清除</Button>
      )}
    </Space.Compact>
  );
}

/** 证书/密钥文件上传：只建 blob、拿 id；1MB 上限与后端 MAX_CERT_BYTES 同尺。 */
function BlobField({ projectId, label, blobId, onChange, accept, testId }: {
  projectId: string;
  label: string;
  blobId: string;
  onChange: (id: string) => void;
  accept: string;
  testId: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [name, setName] = useState("");
  return (
    <Space wrap>
      <Typography.Text style={{ width: 96, display: "inline-block" }}>{label}</Typography.Text>
      <Button size="small" icon={<UploadOutlined />} loading={uploading} data-testid={testId}
        onClick={() => ref.current?.click()}>
        {blobId ? "重新上传" : "选择文件"}
      </Button>
      <input ref={ref} type="file" accept={accept} style={{ display: "none" }}
        data-testid={testId + "-file"}
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          if (f.size > 1024 * 1024) {
            message.warning("证书文件不能超过 1MB");
            e.target.value = "";
            return;
          }
          setUploading(true);
          try {
            const blob = await fileApi.uploadBlob(projectId, f);
            onChange(blob.id);
            setName(f.name);
          } catch (err) {
            message.error(err instanceof Error ? err.message : "上传失败");
          } finally {
            setUploading(false);
            e.target.value = "";
          }
        }} />
      <Typography.Text type="secondary" className="tp-text-sm">
        {name || (blobId ? "已上传（" + blobId.slice(0, 8) + "…）" : "未上传")}
      </Typography.Text>
      {blobId && (
        <Button size="small" type="text" danger data-testid={testId + "-remove"}
          onClick={() => { onChange(""); setName(""); }}>移除</Button>
      )}
    </Space>
  );
}

function AuthTab({ value, onChange }: { value: DraftAuth; onChange: (v: DraftAuth) => void }) {
  const secret = value.type === "bearer" ? value.token : value.password;
  const isSet = value.type === "bearer" ? value.token_set : value.password_set;
  return (
    <Space direction="vertical" size={12} style={{ width: "100%" }}>
      <Space wrap>
        <Typography.Text>认证类型</Typography.Text>
        <Select data-testid="env-auth-type" style={{ width: 190 }} value={value.type}
          options={[
            { value: "none", label: "无认证" },
            { value: "basic", label: "Basic" },
            { value: "bearer", label: "Bearer Token" },
            { value: "digest", label: "Digest" },
          ]}
          onChange={(type) => onChange({ ...value, type: type as DraftAuth["type"] })} />
      </Space>
      {value.type !== "none" && (
        <Input data-testid="env-auth-username" style={{ maxWidth: 560 }} addonBefore="用户名"
          value={value.username} onChange={(e) => onChange({ ...value, username: e.target.value })} />
      )}
      {(value.type === "basic" || value.type === "digest" || value.type === "bearer") && (
        <SecretInput testId="env-auth-secret" isSet={isSet} value={secret}
          placeholder={value.type === "bearer" ? "Token" : "密码"}
          onChange={(v, cleared) => onChange(value.type === "bearer"
            ? { ...value, token: v, token_clear: cleared }
            : { ...value, password: v, password_clear: cleared })} />
      )}
      <Typography.Text type="secondary" className="tp-text-sm">
        作用于本环境下每个 HTTP 请求；步骤/用例自己配了认证时以它为准（显式「无认证」也会覆盖环境）。
      </Typography.Text>
    </Space>
  );
}

function CertificateTab({ projectId, value, onChange }: {
  projectId: string;
  value: DraftCertificate;
  onChange: (v: DraftCertificate) => void;
}) {
  return (
    <Space direction="vertical" size={12} style={{ width: "100%" }}>
      <Space wrap>
        <Typography.Text>证书模式</Typography.Text>
        <Select data-testid="env-cert-mode" style={{ width: 230 }} value={value.mode}
          options={[
            { value: "none", label: "不使用客户端证书" },
            { value: "pem", label: "PEM 证书 + 私钥" },
            { value: "pkcs12", label: "PKCS12（.p12 / .pfx）" },
          ]}
          onChange={(mode) => onChange({ ...value, mode: mode as DraftCertificate["mode"] })} />
      </Space>
      {value.mode === "pem" && (
        <>
          <BlobField projectId={projectId} label="客户端证书" accept=".pem,.crt,.cer"
            blobId={value.client_cert_blob_id} testId="env-cert-client"
            onChange={(id) => onChange({ ...value, client_cert_blob_id: id })} />
          <BlobField projectId={projectId} label="私钥" accept=".pem,.key"
            blobId={value.client_key_blob_id} testId="env-cert-key"
            onChange={(id) => onChange({ ...value, client_key_blob_id: id })} />
        </>
      )}
      {value.mode === "pkcs12" && (
        <>
          <BlobField projectId={projectId} label="PKCS12 文件" accept=".p12,.pfx"
            blobId={value.pkcs12_blob_id} testId="env-cert-p12"
            onChange={(id) => onChange({ ...value, pkcs12_blob_id: id })} />
          <SecretInput testId="env-cert-password" isSet={value.password_set}
            value={value.password} placeholder="PKCS12 口令（可留空）"
            onChange={(v, cleared) => onChange({ ...value, password: v, password_clear: cleared })} />
        </>
      )}
      {value.mode !== "none" && (
        <BlobField projectId={projectId} label="自定义 CA" accept=".pem,.crt,.cer"
          blobId={value.ca_blob_id} testId="env-cert-ca"
          onChange={(id) => onChange({ ...value, ca_blob_id: id })} />
      )}
      <Typography.Text type="secondary" className="tp-text-sm">
        mTLS：客户端证书用于双向认证；自定义 CA 用于校验自签名服务端。单个文件不超过 1MB，
        证书与私钥必须配对（保存时就校验）。导出环境时不携带证书材料。
      </Typography.Text>
    </Space>
  );
}

function DatabasesTab({ rows, onChange, projectId, envId, canManage }: {
  rows: DraftDatabase[];
  onChange: (rows: DraftDatabase[]) => void;
  projectId: string;
  envId: string | null;
  canManage: boolean;
}) {
  const [checking, setChecking] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, {
    ok: boolean; message: string | null; elapsed_ms: number;
  }>>({});
  const write = (i: number, p: Partial<DraftDatabase>) => {
    const id = rows[i].id;
    setResults((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  };
  async function check(row: DraftDatabase): Promise<void> {
    if (!envId) return;
    setChecking(row.id);
    try {
      const out = await post<{ ok: boolean; message: string | null; elapsed_ms: number }>(
        "/envs/" + encodeURIComponent(envId) + "/database-check",
        { project_id: projectId, env_id: envId, db_id: row.id });
      setResults((prev) => ({ ...prev, [row.id]: out }));
    } catch (e) {
      setResults((prev) => ({ ...prev, [row.id]: {
        ok: false, elapsed_ms: 0, message: e instanceof Error ? e.message : "连接校验请求失败",
      } }));
    } finally {
      setChecking(null);
    }
  }
  return (
    <Space direction="vertical" size={10} style={{ width: "100%" }}>
      {rows.map((r, i) => (
        <Space key={r.id} wrap data-testid={"env-db-row-" + i}
          style={{ borderBottom: "1px solid var(--tp-border, #f0f0f0)", paddingBottom: 8 }}>
          <Tooltip title="数据源 ID：场景 SQL 步骤按它引用，创建后不建议修改">
            <Input size="small" style={{ width: 120 }} value={r.id} readOnly />
          </Tooltip>
          <Input size="small" style={{ width: 120 }} placeholder="名称" data-testid={"env-db-name-" + i}
            value={r.name} onChange={(e) => write(i, { name: e.target.value })} />
          <Select size="small" style={{ width: 130 }} value={r.type} data-testid={"env-db-type-" + i}
            options={DB_TYPES} onChange={(type: DbType) => write(i, {
              type,
              port: r.port == null || r.port === DB_DEFAULT_PORTS[r.type]
                ? DB_DEFAULT_PORTS[type] : r.port,
            })} />
          <Input size="small" style={{ width: 150 }} placeholder="主机" data-testid={"env-db-host-" + i}
            value={r.host} onChange={(e) => write(i, { host: e.target.value })} />
          <InputNumber size="small" style={{ width: 92 }} min={1} max={65535} placeholder="端口"
            data-testid={"env-db-port-" + i} value={r.port}
            onChange={(v) => write(i, { port: v == null ? null : Number(v) })} />
          <Input size="small" style={{ width: 130 }} placeholder="库名 / Service"
            data-testid={"env-db-database-" + i} value={r.database}
            onChange={(e) => write(i, { database: e.target.value })} />
          <Input size="small" style={{ width: 110 }} placeholder="用户名"
            data-testid={"env-db-username-" + i} value={r.username}
            onChange={(e) => write(i, { username: e.target.value })} />
          <Input.Password size="small" style={{ width: 160 }} placeholder={r.password_set ? "已设置，留空保留" : "密码"}
            data-testid={"env-db-password-" + i} value={r.password}
            onChange={(e) => write(i, { password: e.target.value, password_clear: false })} />
          {r.password_set && (
            <Button size="small" type="text" data-testid={"env-db-password-clear-" + i}
              onClick={() => write(i, { password: "", password_clear: true })}>清除密码</Button>
          )}
          <InputNumber size="small" style={{ width: 120 }} min={1} max={600000} placeholder="连接超时"
            addonAfter="ms" data-testid={"env-db-timeout-" + i} value={r.connect_timeout_ms}
            onChange={(v) => write(i, { connect_timeout_ms: v == null ? null : Number(v) })} />
          {canManage && (
            <Tooltip title={!envId
              ? "先保存环境再测试连接（未保存环境没有可校验的服务端配置）"
              : "用已保存的配置测试连接（未保存的修改不生效）"}>
              <Button size="small" data-testid={"env-db-check-" + i}
                loading={checking === r.id} disabled={!envId || !r.id.trim()}
                onClick={() => void check(r)}>测试连接</Button>
            </Tooltip>
          )}
          <Button size="small" type="text" danger icon={<DeleteOutlined />}
            data-testid={"env-db-del-" + i}
            onClick={() => onChange(rows.filter((_, j) => j !== i))} />
          {results[r.id] && (
            <Typography.Text className="tp-text-sm" data-testid={"env-db-check-result-" + i}
              type={results[r.id].ok ? "success" : "danger"}>
              {results[r.id].ok
                ? `连接成功（${results[r.id].elapsed_ms} ms）`
                : `连接失败：${results[r.id].message ?? "未返回原因"}`}
            </Typography.Text>
          )}
        </Space>
      ))}
      <Button size="small" type="dashed" block icon={<PlusOutlined />}
        data-testid="env-db-add" disabled={rows.length >= 50}
        onClick={() => onChange([...rows, blankDatabase()])}>
        添加数据库（最多 50 个）
      </Button>
      <Typography.Text type="secondary" className="tp-text-sm">
        SQL 场景步骤按「数据源 ID」引用；密码加密落库，GET 只回「已设置」。SQL Server 需部署机
        安装 ODBC Driver 18，Oracle 走 thin 模式（无需客户端）。
      </Typography.Text>
    </Space>
  );
}

/** D404/D405：MQTT / AMQP 连接表。两个协议的行长得几乎一样，差在「多一个字段」。 */
function BrokerTab({ kind, rows, onChange }: {
  kind: "mqtt" | "amqp";
  rows: DraftBroker[];
  onChange: (rows: DraftBroker[]) => void;
}) {
  const write = (i: number, patch: Partial<DraftBroker>) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const label = kind === "mqtt" ? "MQTT" : "AMQP";
  const defaultPort = kind === "mqtt" ? MQTT_PORT_DEFAULT : AMQP_PORT_DEFAULT;
  return (
    <Space direction="vertical" size={10} style={{ width: "100%" }}>
      {rows.map((r, i) => (
        <div key={r.id} data-testid={`env-${kind}-row-${i}`}
          style={{ borderBottom: "1px solid var(--tp-border, #f0f0f0)", paddingBottom: 8 }}>
          <Space wrap size={8}>
            <Tooltip title="连接 ID：接口/步骤按它引用，创建后不建议修改">
              <Input size="small" style={{ width: 120 }} value={r.id} readOnly />
            </Tooltip>
            <Input size="small" style={{ width: 120 }} placeholder="名称"
              data-testid={`env-${kind}-name-${i}`} value={r.name}
              onChange={(e) => write(i, { name: e.target.value })} />
            <Input size="small" style={{ width: 160 }} placeholder="主机"
              data-testid={`env-${kind}-host-${i}`} value={r.host}
              onChange={(e) => write(i, { host: e.target.value })} />
            <InputNumber size="small" style={{ width: 92 }} min={1} max={65535}
              placeholder={String(defaultPort)} data-testid={`env-${kind}-port-${i}`}
              value={r.port}
              onChange={(v) => write(i, { port: v == null ? null : Number(v) })} />
            <Input size="small" style={{ width: 110 }} placeholder="用户名"
              data-testid={`env-${kind}-username-${i}`} value={r.username}
              onChange={(e) => write(i, { username: e.target.value })} />
            {kind === "mqtt" ? (
              <Input size="small" style={{ width: 120 }} placeholder="client_id（可空）"
                data-testid={`env-mqtt-client-id-${i}`} value={r.client_id}
                onChange={(e) => write(i, { client_id: e.target.value })} />
            ) : (
              <Input size="small" style={{ width: 110 }} placeholder="vhost"
                data-testid={`env-amqp-vhost-${i}`} value={r.vhost}
                onChange={(e) => write(i, { vhost: e.target.value })} />
            )}
            <Button size="small" type="text" danger icon={<DeleteOutlined />}
              data-testid={`env-${kind}-del-${i}`}
              onClick={() => onChange(rows.filter((_, j) => j !== i))} />
          </Space>
          <Space wrap size={8} style={{ marginTop: 8 }}>
            <Input.Password size="small" style={{ width: 180 }}
              placeholder={r.password_set ? "口令已设置，留空保留" : "口令（可空 = 匿名）"}
              data-testid={`env-${kind}-password-${i}`} value={r.password}
              onChange={(e) => write(i, { password: e.target.value, password_clear: false })} />
            {r.password_set && (
              <Button size="small" type="text" data-testid={`env-${kind}-password-clear-${i}`}
                onClick={() => write(i, { password: "", password_clear: true })}>清除口令</Button>
            )}
            <Space size={4}>
              <Switch size="small" checked={r.tls} data-testid={`env-${kind}-tls-${i}`}
                onChange={(v) => write(i, { tls: v })} />
              <Typography.Text className="tp-text-sm">TLS</Typography.Text>
            </Space>
            {r.tls && (
              <Space size={4}>
                <Switch size="small" checked={r.tls_verify}
                  data-testid={`env-${kind}-tls-verify-${i}`}
                  onChange={(v) => write(i, { tls_verify: v })} />
                <Typography.Text className="tp-text-sm">校验证书</Typography.Text>
              </Space>
            )}
            {kind === "mqtt" && (
              <InputNumber size="small" style={{ width: 130 }} min={1} max={3600}
                placeholder="keepalive(s)" data-testid={`env-mqtt-keepalive-${i}`}
                value={r.keepalive_s}
                onChange={(v) => write(i, { keepalive_s: v == null ? null : Number(v) })} />
            )}
          </Space>
        </div>
      ))}
      <Button size="small" type="dashed" block icon={<PlusOutlined />}
        data-testid={`env-${kind}-add`} disabled={rows.length >= 50}
        onClick={() => onChange([...rows, blankBroker(kind)])}>
        添加 {label} 连接（最多 50 条）
      </Button>
      <Typography.Text type="secondary" className="tp-text-sm">
        接口与场景步骤只写「连接 ID」，地址与口令留在环境里。口令加密落库，GET 只回「已设置」；
        留空即保留旧值，点「清除」才是删。关掉「校验证书」等于不校验 TLS 证书，报告里会留证。
      </Typography.Text>
    </Space>
  );
}

/** D406：Dubbo 直连连接表。只做直连（无注册中心）；token 是 Dubbo TokenFilter 的凭据。 */
function DubboTab({ rows, onChange }: {
  rows: DraftDubbo[];
  onChange: (rows: DraftDubbo[]) => void;
}) {
  const write = (i: number, patch: Partial<DraftDubbo>) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <Space direction="vertical" size={10} style={{ width: "100%" }}>
      {rows.map((r, i) => (
        <div key={r.id} data-testid={`env-dubbo-row-${i}`}
          style={{ borderBottom: "1px solid var(--tp-border, #f0f0f0)", paddingBottom: 8 }}>
          <Space wrap size={8}>
            <Tooltip title="连接 ID：接口/步骤按它引用，创建后不建议修改">
              <Input size="small" style={{ width: 130 }} value={r.id} readOnly />
            </Tooltip>
            <Input size="small" style={{ width: 120 }} placeholder="名称"
              data-testid={`env-dubbo-name-${i}`} value={r.name}
              onChange={(e) => write(i, { name: e.target.value })} />
            <Input size="small" style={{ width: 160 }} placeholder="主机"
              data-testid={`env-dubbo-host-${i}`} value={r.host}
              onChange={(e) => write(i, { host: e.target.value })} />
            <InputNumber size="small" style={{ width: 92 }} min={1} max={65535}
              placeholder={String(DUBBO_PORT_DEFAULT)} data-testid={`env-dubbo-port-${i}`}
              value={r.port}
              onChange={(v) => write(i, { port: v == null ? null : Number(v) })} />
            <Input size="small" style={{ width: 120 }} placeholder="group（可空）"
              data-testid={`env-dubbo-group-${i}`} value={r.group}
              onChange={(e) => write(i, { group: e.target.value })} />
            <Input size="small" style={{ width: 120 }} placeholder="version（可空）"
              data-testid={`env-dubbo-version-${i}`} value={r.version}
              onChange={(e) => write(i, { version: e.target.value })} />
            <Button size="small" type="text" danger icon={<DeleteOutlined />}
              data-testid={`env-dubbo-del-${i}`}
              onClick={() => onChange(rows.filter((_, j) => j !== i))} />
          </Space>
          <Space wrap size={8} style={{ marginTop: 8 }}>
            <Input.Password size="small" style={{ width: 200 }}
              placeholder={r.token_set ? "token 已设置，留空保留" : "token（可空 = provider 未开鉴权）"}
              data-testid={`env-dubbo-token-${i}`} value={r.token}
              onChange={(e) => write(i, { token: e.target.value, token_clear: false })} />
            {r.token_set && (
              <Button size="small" type="text" data-testid={`env-dubbo-token-clear-${i}`}
                onClick={() => write(i, { token: "", token_clear: true })}>清除 token</Button>
            )}
          </Space>
        </div>
      ))}
      <Button size="small" type="dashed" block icon={<PlusOutlined />}
        data-testid="env-dubbo-add" disabled={rows.length >= 50}
        onClick={() => onChange([...rows, blankDubbo()])}>
        添加 Dubbo 连接（最多 50 条）
      </Button>
      <Typography.Text type="secondary" className="tp-text-sm">
        只支持直连（dubbo://host:port），本批不做 zookeeper / nacos 注册中心。group / version
        是连接的默认值，接口里留空就继承它；token 加密落库，GET 只回「已设置」。
      </Typography.Text>
    </Space>
  );
}

function SshTab({ rows, onChange }: {
  rows: DraftSsh[];
  onChange: (rows: DraftSsh[]) => void;
}) {
  const write = (i: number, p: Partial<DraftSsh>) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <Space direction="vertical" size={10} style={{ width: "100%" }}>
      {rows.map((r, i) => (
        <div key={r.id} data-testid={"env-ssh-row-" + i}
          style={{ borderBottom: "1px solid var(--tp-border, #f0f0f0)", paddingBottom: 8 }}>
          <Space wrap size={8}>
            <Tooltip title="连接 ID：接口/步骤按它引用，创建后不建议修改">
              <Input size="small" style={{ width: 120 }} value={r.id} readOnly />
            </Tooltip>
            <Input size="small" style={{ width: 120 }} placeholder="名称" data-testid={"env-ssh-name-" + i}
              value={r.name} onChange={(e) => write(i, { name: e.target.value })} />
            <Input size="small" style={{ width: 150 }} placeholder="主机" data-testid={"env-ssh-host-" + i}
              value={r.host} onChange={(e) => write(i, { host: e.target.value })} />
            <InputNumber size="small" style={{ width: 92 }} min={1} max={65535} placeholder="端口"
              data-testid={"env-ssh-port-" + i} value={r.port}
              onChange={(v) => write(i, { port: v == null ? null : Number(v) })} />
            <Input size="small" style={{ width: 110 }} placeholder="用户名"
              data-testid={"env-ssh-username-" + i} value={r.username}
              onChange={(e) => write(i, { username: e.target.value })} />
            <Select size="small" style={{ width: 190 }} value={r.known_hosts}
              data-testid={"env-ssh-known-hosts-" + i} options={SSH_KNOWN_HOSTS}
              onChange={(v: EnvSshKnownHosts) => write(i, { known_hosts: v })} />
            <Button size="small" type="text" danger icon={<DeleteOutlined />}
              data-testid={"env-ssh-del-" + i}
              onClick={() => onChange(rows.filter((_, j) => j !== i))} />
          </Space>
          <Space wrap size={8} style={{ marginTop: 8 }}>
            <Input.Password size="small" style={{ width: 180 }}
              placeholder={r.password_set ? "口令已设置，留空保留" : "口令"}
              data-testid={"env-ssh-password-" + i} value={r.password}
              onChange={(e) => write(i, { password: e.target.value, password_clear: false })} />
            {r.password_set && (
              <Button size="small" type="text" data-testid={"env-ssh-password-clear-" + i}
                onClick={() => write(i, { password: "", password_clear: true })}>清除口令</Button>
            )}
            {r.known_hosts === "strict" && (
              <Input size="small" style={{ width: 260 }} placeholder="known_hosts 路径（留空用 ~/.ssh/known_hosts）"
                data-testid={"env-ssh-known-hosts-path-" + i} value={r.known_hosts_path}
                onChange={(e) => write(i, { known_hosts_path: e.target.value })} />
            )}
          </Space>
          <div style={{ marginTop: 8 }}>
            <Input.TextArea rows={3} className="tp-mono" style={{ maxWidth: 720 }}
              placeholder={r.private_key_set ? "私钥已设置，留空保留；如需更换请整段粘贴" : "私钥（OpenSSH / PEM，可留空改用手令）"}
              data-testid={"env-ssh-private-key-" + i} value={r.private_key}
              onChange={(e) => write(i, { private_key: e.target.value, private_key_clear: false })} />
          </div>
          <Space wrap size={8} style={{ marginTop: 8 }}>
            <Input.Password size="small" style={{ width: 200 }}
              placeholder={r.passphrase_set ? "私钥口令已设置，留空保留" : "私钥口令（可空）"}
              data-testid={"env-ssh-passphrase-" + i} value={r.passphrase}
              onChange={(e) => write(i, { passphrase: e.target.value, passphrase_clear: false })} />
            {r.private_key_set && (
              <Button size="small" type="text" data-testid={"env-ssh-private-key-clear-" + i}
                onClick={() => write(i, { private_key: "", private_key_clear: true })}>清除私钥</Button>
            )}
          </Space>
        </div>
      ))}
      <Button size="small" type="dashed" block icon={<PlusOutlined />}
        data-testid="env-ssh-add" disabled={rows.length >= 50}
        onClick={() => onChange([...rows, blankSsh()])}>
        添加 SSH 连接（最多 50 条）
      </Button>
      <Typography.Text type="secondary" className="tp-text-sm">
        接口与场景步骤只写「连接 ID」，主机与凭据留在环境里。口令/私钥/私钥口令加密落库，
        GET 只回「已设置」；留空即保留旧值，点「清除」才是删。strict 需要目标主机已在
        known_hosts 里，否则执行会报「主机键不可验证」。
      </Typography.Text>
    </Space>
  );
}

function TcpTab({ value, onChange }: { value: EnvTcpOptions; onChange: (v: EnvTcpOptions) => void }) {
  return (
    <Space direction="vertical" size={12} style={{ width: "100%" }}>
      <Input data-testid="env-tcp-classname" style={{ maxWidth: 360 }} addonBefore="实现类"
        value={value.classname} onChange={(e) => onChange({ ...value, classname: e.target.value })} />
      <Space wrap size={20}>
        <Space>
          <Typography.Text>复用连接</Typography.Text>
          <Switch data-testid="env-tcp-reuse" checked={value.re_use_connection}
            onChange={(v) => onChange({ ...value, re_use_connection: v })} />
        </Space>
        <Space>
          <Typography.Text>TCP_NODELAY</Typography.Text>
          <Switch data-testid="env-tcp-nodelay" checked={value.nodelay}
            onChange={(v) => onChange({ ...value, nodelay: v })} />
        </Space>
        <Space>
          <Typography.Text>请求后关闭</Typography.Text>
          <Switch data-testid="env-tcp-close" checked={value.close_connection}
            onChange={(v) => onChange({ ...value, close_connection: v })} />
        </Space>
      </Space>
      <Typography.Text type="secondary" className="tp-text-sm">
        TCP 场景步骤共用这套连接选项；连接地址与报文在步骤里配置。复用连接在单次运行内有效，
        运行结束统一关闭。
      </Typography.Text>
    </Space>
  );
}


function WsTab({ value, onChange }: { value: EnvWsOptions; onChange: (v: EnvWsOptions) => void }) {
  return (
    <Space direction="vertical" size={12} style={{ width: "100%" }}>
      <Space wrap size={20}>
        <Space>
          <Typography.Text>校验证书</Typography.Text>
          <Switch data-testid="env-ws-verify" checked={value.verify_tls}
            onChange={(v) => onChange({ ...value, verify_tls: v })} />
        </Space>
        <Space>
          <Typography.Text>建连超时</Typography.Text>
          <InputNumber data-testid="env-ws-open-timeout" min={1} addonAfter="ms"
            style={{ width: 180 }} value={value.open_timeout_ms}
            onChange={(v) => onChange({ ...value, open_timeout_ms: Number(v ?? 5000) })} />
        </Space>
      </Space>
      <Typography.Text type="secondary" className="tp-text-sm">
        只影响 wss:// 的信任策略与建连等待时间；握手请求头与发送内容在接口/步骤里配置。
        关掉「校验证书」后，响应头 x-ws-verified=false，报告里能看见这次没校验。
      </Typography.Text>
    </Space>
  );
}


export function GlobalConfig({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  // D953：全局变量 / 全局请求头两张 PairTable 同理：窄档收掉 scroll.x 保底。
  const narrow = useNarrowLayout();
  const { project } = useAuth();
  const [scopes, setScopes] = useState<Record<string, unknown>>({ VAR: [], HEADER: [], ASSERT: [], EXTRACT: [] });
  const [vars, setVars] = useState<Rows>([["", ""]]);
  const [headers, setHeaders] = useState<Rows>([["", ""]]);
  const [saving, setSaving] = useState<"VAR" | "HEADER" | null>(null);
  // D38 权限空页（Tab 内被拒路径）：这个 Tab 的数据门是 env:config:read，403 时给落地页
  const [forbidden, setForbidden] = useState<ApiErr | null>(null);
  // 保存是**覆盖式**的（POST 整段替换该作用域，见 env/services.py:131 的描述），所以「服务器现在
  // 有什么」是保存的前提知识：GET 失败时表格画的是空行，那时点保存就等于把项目里已有的全局变量
  // 整段写成空。拿不到就不许保存——这不是措辞问题，是这条腿会真删数据。
  const [scopesState, setScopesState] = useState<"loading" | "ok" | "failed">("loading");
  // 手上有没有一份「确实读到过」的现状。保存成功后的重拉如果失败，屏上那份就是刚发出去的那份，
  // 覆盖式保存的前提仍然成立——这时喊「没取到」反而是句假话，还会把刚存完的钮收走。
  const haveSnapshot = useRef(false);
  // 取数在途期间用户有没有动过表格。保存期间 PairTable 仍可编辑（ro 只跟 canManage 走），
  // 而保存后的重拉会无条件 setVars/setHeaders——那会把人在等待里敲的半行吃掉。和「拿故障演
  // 空数据」是同一族的方向反例：那次是屏上说的比手上少，这次是屏上盖掉的比收到的多。
  const editGen = useRef(0);
  // C-4：全局配置两张表共用一份问题清单（同一时刻只保存一个作用域；切作用域会重算覆盖）。
  const [saveIssues, setSaveIssues] = useState<PairIssue[]>([]);

  const load = useCallback(async () => {
    // 只在「手上还没有现状」时才降级：保存成功后会再 load() 一次，那次不该把已经显示的
    // 条数和钮一起收回空态（那等于每次保存后都闪一次「没取到」）。
    const myEdit = editGen.current;
    setScopesState((s) => (s === "ok" ? "ok" : "loading"));
    try {
      const r = await get<{ scopes: Record<string, unknown> }>(
        "/envs/global-config?project_id=" + encodeURIComponent(projectId), { silent: true });
      setScopes(r.scopes);
      // 现状/计数照收，但两张表只在没人动过时才回灌：在途窗口里人敲的那半行不是旧数据，
      // 「保存会整段覆盖」的前提是他看得见自己要发出去的东西。
      if (myEdit === editGen.current) {
        const v = toRows(r.scopes.VAR); setVars(v.length ? v : [["", ""]]);
        const h = toRows(r.scopes.HEADER); setHeaders(h.length ? h : [["", ""]]);
      }
      setForbidden(null);
      haveSnapshot.current = true;
      setScopesState("ok");
    } catch (e) { /* toast */
      if (haveSnapshot.current) setScopesState("ok");
      else setScopesState("failed");
      if (e instanceof ApiErr && e.status === 403) setForbidden(e);
    }
  }, [projectId]);
  useEffect(() => { void load(); }, [load]);
  if (forbidden) {
    return <PermEmpty error={forbidden} projectName={project?.name ?? ""} context="查看项目全局配置" />;
  }

  async function saveScope(scope: "VAR" | "HEADER", rows: Rows) {
    // C-4：与 EnvManager.save 同三条规则；VAR 作用域走 base_url 规则（页头那条提示
    // 就叫用户把 base_url 放这里，不校验等于放行半截地址去展开）。命中不发请求。
    const issues = validatePairRows(rows, scope === "VAR" ? "var" : "header");
    setSaveIssues(issues);
    if (issues.length) {
      message.warning(issuesToast(issues));
      return;
    }
    setSaving(scope);
    try {
      await post("/envs/global-config", { project_id: projectId, scope_type: scope, items: toPairs(rows) });
      message.success(scope === "VAR" ? "全局变量已保存" : "全局请求头已保存");
      await load();
    } catch { /* toast */ } finally { setSaving(null); }
  }

  const assertCount = toRows(scopes.ASSERT).length + toRows(scopes.EXTRACT).length;
  // 没读到现状时不报条数：「全局变量（0）」在读失败的那一格同样是句假话。
  const cnt = (n: number) => (scopesState === "ok" ? `（${n}）` : "");
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={12}>
      {scopesState === "failed" && (
        // 空表 + 覆盖式保存 = 一次点击就能把已有配置写没，所以这里要占满注意力：
        // 说清「是没取到、不是没有」，并给出不用整页刷新的出路（本页切 Tab 不会重拉）。
        <Alert type="error" showIcon data-testid="global-config-failed"
          message="全局配置没取到（不是项目里没有配置）"
          description="保存会整段覆盖服务器上的同名作用域，所以没读到现状前保存钮是禁用的——这不是网络通了就自动恢复，得重拉一次。"
          action={<Button size="small" data-testid="global-config-retry" onClick={() => void load()}>重试</Button>} />
      )}
      <Alert type="info" showIcon data-testid="global-hint"
        message="全局配置对所有环境生效；环境里同名变量会覆盖这里。"
        description={`典型用法：base_url 这类跨环境不变的值放这里，环境里只写差异项。` +
          (assertCount ? ` 已保存 ${assertCount} 条项目级断言/提取配置（仍未接入执行）；`
            + `需要逐请求生效的全局断言/提取请用环境面板的「全局断言 / 全局提取」。` : "")}
      />
      <Tabs size="small" items={[
        { key: "VAR", label: `全局变量${cnt(toPairs(vars).length)}`, children: (
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <PairTable idPrefix="gvar" rows={vars} onChange={(v) => { editGen.current += 1; setVars(v); }} ro={!canManage} kPh="变量名，如 base_url" vPh="值" fit={narrow} />
            <PairIssues testId="gvar-issues" issues={saveIssues.filter((i) => i.scope === "var")} />
            {canManage && (
              <Button type="primary" data-testid="global-save-var" loading={saving === "VAR"} disabled={scopesState !== "ok"}
                onClick={() => void saveScope("VAR", vars)}>保存全局变量</Button>
            )}
          </Space>
        ) },
        { key: "HEADER", label: `全局请求头${cnt(toPairs(headers).length)}`, children: (
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <PairTable idPrefix="ghdr" rows={headers} onChange={(v) => { editGen.current += 1; setHeaders(v); }} ro={!canManage} kPh="Header 名" vPh="值" fit={narrow} />
            <PairIssues testId="ghdr-issues" issues={saveIssues.filter((i) => i.scope === "header")} />
            {canManage && (
              <Button type="primary" data-testid="global-save-header" loading={saving === "HEADER"} disabled={scopesState !== "ok"}
                onClick={() => void saveScope("HEADER", headers)}>保存全局请求头</Button>
            )}
          </Space>
        ) },
      ]} />
      <Typography.Text type="secondary" className="tp-text-sm">
        引用写法：`${"{"}base_url{"}"}` —— 缺失变量时调试会直接报错并指出变量名，不会静默发半个 URL。
      </Typography.Text>
    </Space>
  );
}
