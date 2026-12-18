// step_graph 协议的前端镜像（设计 §7.4）：node/type 定义、KINDS、kindMeta。
// 纯数据模块：不 import React/DOM，供 graphOps 与画布/列表/属性面板共用。
// theme.ts 同为纯数据（零 import），引它不破坏这条约束。
// 后端 app/modules/scenario/graph.py 是最终真相；这里的常量只服务前端渲染与预检。
import { tpv } from "../theme";

/** §7.4 kind 全集（一期白名单 = 全集；ui_case 随 1C 开放（R111）、adb_case 随 1D 开放、
 *  scenario 随 D338 开放 = 子场景步骤，ref 是**另一个场景**的 id、
 *  sql_request/tcp_request 随 D397 开放 = 环境「数据库/TCP 配置」的执行入口、
 *  ws_request 随 D400 开放 = 环境「WebSocket 配置」的执行入口、
 *  ssh_request 随 D402 开放 = 环境「SSH 连接」的执行入口、
 *  mqtt_request/amqp_request 随 D404/D405 开放 = 环境「MQTT / AMQP 连接」的执行入口、
 *  dubbo_request 随 D406 开放 = 环境「Dubbo 连接」/ 直连地址的执行入口）。 */
export const KINDS = [
  "api_case", "ui_case", "adb_case", "scenario", "http_direct", "sleep", "loop", "if", "foreach",
  "break", "continue", "script", "extract", "assert", "set_var", "group",
  "sql_request", "tcp_request", "ws_request", "ssh_request", "mqtt_request", "amqp_request",
  "dubbo_request",
  // W1（MeterSphere 全功能复刻）：事务控制器 / 自定义请求 / JDBC 前后置 / JSR223 前后置。
  "transaction", "customize",
  "jdbc_pre", "jdbc_post", "jsr223_pre", "jsr223_post",
] as const;
export type Kind = (typeof KINDS)[number];

// W1：transaction（事务）与 customize（自定义请求）都是子步骤走 children 的串行容器，
// 与 group 同款；区别在语义与报告聚合（transaction 聚合时长/成功率）。
export const CONTAINER_KINDS = ["loop", "foreach", "if", "group", "transaction", "customize"] as const;
export const REF_KINDS = ["api_case", "ui_case", "adb_case"] as const;
/** 「缺 ref 就没得跑」的 kind：反查轴只认 REF_KINDS（用例/元素资产），scenario 走的是
 *  场景↔场景那条独立轴（后端 graph.py REF_REQUIRED_KINDS 同口径）；missing_ref 口径两处共用。 */
export const REF_REQUIRED_KINDS = [...REF_KINDS, "scenario"] as const;
export const LOOP_KINDS = ["loop", "foreach"] as const;

/** 尚未开放的 kind（R48）：保存即报 issue，不能让场景跑到那一步才发现没人执行。
 * R111（1C）：ui_case 已摘——引擎 h_ui_case 注册且混合场景实跑过（后端 graph.py /
 * handlers.py 同口径）；R111 续（1D）：adb_case 摘——引擎 h_adb_case 注册，后端
 * graph.py BLOCKED 同口径清空。一期白名单开满，表留空但**不删**：这张表被
 * graphOps.validateLocal 与 Canvas 角标共用，二/三期新 kind 仍从这里拦。 */
export const BLOCKED_1B: Record<string, string> = {};

export const MAX_DEPTH = 10;
export const MAX_KEY_LENGTH = 64;
export const MAX_KEY_SEGMENTS = 10;
export const MAX_KEY_SEGMENT_LENGTH = 40;
export const MAX_EXPANSION = 500;

/** 画布坐标（layout 只影响画布可视位置，与执行语义无关，§7.4）。 */
export interface Pos {
  x: number;
  y: number;
}

/** 步骤节点（§7.4）：key/kind/name 必有，config/ref/children/disable 可选。 */
export interface StepNode {
  key: string;
  kind: Kind;
  name?: string;
  ref?: string;
  disable?: boolean | null;
  config?: Record<string, unknown> | null;
  /** 容器 children：数组顺序即执行顺序（§7.4）。if 的子节点在 config.branches[].children。 */
  children?: StepNode[] | null;
}

/** 画布坐标表：key → {x,y}；round-trip 时与 nodes 一同序列化。 */
export type LayoutMap = Record<string, Pos>;

/** if 分支的条件占位：「否则(else)」由后端 eval 语义兜底，是分支条件常量的真值。 */
export const ELSE_COND = "else";

/** 循环模式词表（§7.4 loop.config：mode count|while + cond + max_iter）。 */
export const LOOP_MODES = ["count", "while"] as const;

// §11.6.3 域色与循环/判断点缀色：全部引 theme.ts（§11.6 主题唯一真相），本文件不再手抄 hex。
// Domain 必须先声明再被 DOMAIN_COLORS 类型标注引用。
// pilot 给「子场景」步骤：它不属于 api/ui/adb 任何一条资产轴，用主题里现成的第 5 色
// （tpv.domain.pilot 是节点/侧导航的既有 token，不为 D338 新造 hex）。
export type Domain = "api" | "ui" | "adb" | "logic" | "pilot";

const DOMAIN_COLORS: Record<Domain, string> = {
  api: tpv.domain.api,
  ui: tpv.domain.ui,
  adb: tpv.domain.adb,
  logic: tpv.domain.logic,
  pilot: tpv.domain.pilot,
};
/** 循环/判断用各自点缀色（画布节点左边条仍用域色）。 */
const KIND_COLORS: Record<string, string> = {
  loop: tpv.func.processing,
  foreach: tpv.func.processing,
  if: tpv.func.warning,
};

const LABELS: Record<string, string> = {
  api_case: "API 用例",
  ui_case: "UI 用例",
  adb_case: "ADB 用例",
  scenario: "子场景",
  http_direct: "HTTP 直连",
  sql_request: "SQL 请求",
  tcp_request: "TCP 请求",
  ws_request: "WebSocket 请求",
  ssh_request: "SSH 请求",
  mqtt_request: "MQTT 请求",
  amqp_request: "AMQP 请求",
  dubbo_request: "Dubbo 请求",
  sleep: "等待",
  loop: "循环",
  if: "判断",
  foreach: "遍历",
  break: "跳出循环",
  continue: "继续下一轮",
  script: "脚本",
  extract: "提取变量",
  assert: "断言",
  set_var: "设置变量",
  group: "分组",
  // W1：6 个新 kind 的中文标签（与后端 graph.py KINDS 对齐）。
  transaction: "事务",
  customize: "自定义请求",
  jdbc_pre: "JDBC 前置",
  jdbc_post: "JDBC 后置",
  jsr223_pre: "JSR223 前置",
  jsr223_post: "JSR223 后置",
};

const ICONS: Record<string, string> = {
  api_case: "api",
  ui_case: "ui",
  adb_case: "adb",
  scenario: "scenario",
  http_direct: "link",
  sql_request: "database",
  tcp_request: "hdd",
  ws_request: "link",
  ssh_request: "terminal",
  mqtt_request: "message",
  amqp_request: "inbox",
  dubbo_request: "share",
  sleep: "clock",
  loop: "loop",
  if: "branch",
  foreach: "repeat",
  break: "stop",
  continue: "forward",
  script: "script",
  extract: "export",
  assert: "check",
  set_var: "variable",
  group: "container",
  // W1：新 kind 的图标名（只复用既有的 G6 图标命名，不造新的）。
  transaction: "container",
  customize: "link",
  jdbc_pre: "database",
  jdbc_post: "database",
  jsr223_pre: "script",
  jsr223_post: "script",
};

/** kind 的展示面板：标签/域色/图标名/默认 config（§11.6.3 域色与 G6 图标命名）。 */
export interface KindMeta {
  kind: string;
  label: string;
  domain: Domain;
  color: string;
  icon: string;
  /** 容器 children 语义（§7.4）：普通容器走 children，if 走 config.branches[].children。 */
  containerKind?: "children" | "branches";
  defaultConfig: () => Record<string, unknown>;
}


/** kind → 元数据。未知 kind 也返回可读结果（保留 kind 原文），由 validateLocal 报 unknown_kind。 */
export function kindMeta(kind: string): KindMeta {
  const k = (KINDS as readonly string[]).includes(kind) ? (kind as Kind) : kind;
  const domain: Domain = k === "api_case" ? "api"
    : k === "ui_case" ? "ui"
    : k === "adb_case" ? "adb"
    : k === "scenario" ? "pilot"
    : "logic";
  const defCfg = () => defaultConfigFor(kind);
  const meta: KindMeta = {
    kind,
    label: LABELS[k] ?? k,
    domain,
    color: KIND_COLORS[kind] ?? DOMAIN_COLORS[domain],
    icon: ICONS[k] ?? "step",
    defaultConfig: defCfg,
  };
  if (CONTAINER_KINDS.includes(k as never)) {
    meta.containerKind = k === "if" ? "branches" : "children";
  }
  return meta;
}

function defaultConfigFor(kind: string): Record<string, unknown> {
  // 给新建步骤一份可保存的底稿（缺的字段留给用户补，剩余校验由 validateLocal/后端兜底）
  switch (kind) {
    case "api_case": case "ui_case": case "adb_case":
      return { ref: "" };
    case "http_direct":
      return { method: "GET", url: "" };
    case "sql_request":
      return { data_source: "", sql: "", params: {}, max_rows: 1000, timeout_ms: 10000, commit: true };
    case "tcp_request":
      return { host: "", port: null, payload: "", encoding: "utf-8", read_mode: "one",
        max_bytes: 65536, connect_timeout_ms: 5000, read_timeout_ms: 5000 };
    case "ws_request":
      return { url: "", headers: [], subprotocols: [], send: "",
        receive: { mode: "first", count: null, timeout_ms: 5000 }, close_after: true };
    case "ssh_request":
      return { connection: "", command: "", pty: { enabled: false, term: "xterm", cols: 80, rows: 24 },
        timeout_ms: 30000, read_until: null };
    case "mqtt_request":
      return { connection: "", operation: "publish", topic: "", qos: 0, retain: false,
        payload: "", payload_encoding: "utf-8", wait: { timeout_ms: 5000 } };
    case "amqp_request":
      return { connection: "", operation: "publish", exchange: "", routing_key: "", queue: "",
        declare: { enabled: false, exchange_type: "direct", exchange_durable: true,
          queue_durable: true, bind: true },
        payload: "", properties: { content_type: "text/plain", headers: {} },
        wait: { timeout_ms: 5000 } };
    case "dubbo_request":
      return { registry: "", interface: "", method: "", parameter_types: [], args: [],
        service_version: "", group: "", attachments: {}, timeout_ms: 5000,
        serialization: "hessian2" };
    case "sleep":
      return { ms: 1000 };
    case "loop":
      return { mode: "count", cond: "", max_iter: 5 };
    case "if":
      return { branches: [{ cond: ELSE_COND, children: [] }] };
    case "foreach":
      return { list_var: "", item_var: "" };
    case "script":
      return { code: "" };
    // W1：事务控制器——与 group 同款串行容器，聚合口径在报告里另算。
    case "transaction":
      return { generate_parent_sample: false, include_timers: false };
    // W1：自定义请求——config.request 是一段请求描述（method/url/headers/body…）。
    case "customize":
      return { request: { method: "GET", url: "" } };
    // W1：JDBC 前后置——与 sql_request 同一套 config 形状（数据源 + SQL + 行数/超时）。
    case "jdbc_pre": case "jdbc_post":
      return { data_source: "", sql: "", params: {}, max_rows: 1000, timeout_ms: 10000 };
    // W1：JSR223 前后置——与 script 同款正文（内联 code 或公共脚本 script_id）。
    case "jsr223_pre": case "jsr223_post":
      return { code: "" };
    case "extract":
      return { rules: [{ var: "", from: "last_response", expr: "" }] };
    case "assert":
      return { assertions: [{ type: "status_code", expected: 200 }] };
    case "set_var":
      return { vars: {} };
    default:
      return {};
  }
}

/** 按 kind 生成一个带默认 config 的步骤对象（key 由调用方指定以保证唯一）。 */
export function makeStep(kind: Kind): StepNode {
  const cfg = defaultConfigFor(kind);
  const node: StepNode = { key: "", kind, name: LABELS[kind] ?? kind };
  if (Object.keys(cfg).length > 0) node.config = cfg;
  return node;
}

/** kind → 中文标签（画布/列表/属性面板共用）。 */
export function labelOf(kind: Kind): string {
  return LABELS[kind] ?? kind;
}

export function domainOf(kind: string): Domain {
  return kindMeta(kind).domain;
}
