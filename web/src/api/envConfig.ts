// 环境 config 的共享解析（D397）：EnvPanel 编辑草稿、场景 PropsPanel 选数据源，
// 两处必须吃同一份「哪个字段叫什么、缺省是什么」——各写一遍时，后端加一个引擎
// 或改一个默认值，总有一端会悄悄显示上一版。
//
// 这里只读**公开形态**：password/password_enc 一概不碰（后端 GET 已脱敏，只会给
// `password_set`）。执行用的明文只经 env_resolve 在进程内流动，前端永远看不到。
export type DbType = "mysql" | "postgresql" | "sqlserver" | "oracle";

export const DB_TYPES: { value: DbType; label: string }[] = [
  { value: "mysql", label: "MySQL" },
  { value: "postgresql", label: "PostgreSQL" },
  { value: "sqlserver", label: "SQL Server" },
  { value: "oracle", label: "Oracle" },
];

/** 与 backend modules/env/advanced_config.DB_DEFAULT_PORTS 同源。 */
export const DB_DEFAULT_PORTS: Record<DbType, number> = {
  mysql: 3306, postgresql: 5432, sqlserver: 1433, oracle: 1521,
};

export interface EnvDatabase {
  id: string;
  name: string;
  type: DbType;
  host: string;
  port: number | null;
  database: string;
  username: string;
  password_set: boolean;
  connect_timeout_ms: number | null;
  options: Record<string, unknown>;
}

export interface EnvTcpOptions {
  classname: string;
  re_use_connection: boolean;
  nodelay: boolean;
  close_connection: boolean;
}

export const TCP_DEFAULTS: EnvTcpOptions = {
  classname: "TCPClientImpl", re_use_connection: true,
  nodelay: false, close_connection: false,
};

/** D400：WebSocket 环境段。只放信任策略与建连超时——认证走请求头，不在这里存凭据。 */
export interface EnvWsOptions {
  verify_tls: boolean;
  open_timeout_ms: number;
}

export const WS_DEFAULTS: EnvWsOptions = { verify_tls: true, open_timeout_ms: 5000 };

/** D402：SSH 连接（凭据只在这里；请求里只写 id）。 */
export type EnvSshKnownHosts = "strict" | "ignore";
export interface EnvSshConnection {
  id: string;
  name: string;
  host: string;
  port: number | null;
  username: string;
  /** 三件套都是「已设置」布尔 + 明文草稿，与 databases.password 同一套三态。 */
  password_set: boolean;
  private_key_set: boolean;
  passphrase_set: boolean;
  known_hosts: EnvSshKnownHosts;
  known_hosts_path: string;
}
export const SSH_PORT_DEFAULT = 22;
export const SSH_KNOWN_HOSTS: { value: EnvSshKnownHosts; label: string }[] = [
  { value: "strict", label: "校验主机键（strict）" },
  { value: "ignore", label: "不校验（ignore，报告会标 false）" },
];

const asObj = (v: unknown): Record<string, unknown> =>
  (v && typeof v === "object" ? v as Record<string, unknown> : {});
const asBool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
const asStr = (v: unknown) => (typeof v === "string" ? v : "");
const asNumOrNull = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** 环境 → 可选数据源（切换环境 = 换一整套下拉，不跨环境拼）。 */
export function parseEnvDatabases(config: unknown): EnvDatabase[] {
  const raw = asObj(config).databases;
  if (!Array.isArray(raw)) return [];
  return raw.filter((r) => r && typeof r === "object").map((r) => {
    const db = r as Record<string, unknown>;
    const type = DB_TYPES.some((t) => t.value === db.type) ? db.type as DbType : "mysql";
    return {
      id: asStr(db.id),
      name: asStr(db.name),
      type,
      host: asStr(db.host),
      port: asNumOrNull(db.port),
      database: asStr(db.database),
      username: asStr(db.username),
      password_set: db.password_set === true,
      connect_timeout_ms: asNumOrNull(db.connect_timeout_ms),
      options: asObj(db.options),
    };
  });
}

export function parseEnvTcp(config: unknown): EnvTcpOptions {
  const tcp = asObj(asObj(config).tcp);
  return {
    classname: asStr(tcp.classname) || TCP_DEFAULTS.classname,
    re_use_connection: asBool(tcp.re_use_connection, TCP_DEFAULTS.re_use_connection),
    nodelay: asBool(tcp.nodelay, TCP_DEFAULTS.nodelay),
    close_connection: asBool(tcp.close_connection, TCP_DEFAULTS.close_connection),
  };
}

/** D404：环境 `mqtt.connections[]` 读侧。 */
export interface EnvMqttConnection {
  id: string;
  name: string;
  host: string;
  port: number | null;
  username: string;
  password_set: boolean;
  tls: boolean;
  tls_verify: boolean;
  client_id: string;
  keepalive_s: number | null;
}
export const MQTT_PORT_DEFAULT = 1883;
export const MQTT_KEEPALIVE_DEFAULT = 60;

/** D405：环境 `amqp.connections[]` 读侧。 */
export interface EnvAmqpConnection {
  id: string;
  name: string;
  host: string;
  port: number | null;
  vhost: string;
  username: string;
  password_set: boolean;
  tls: boolean;
  tls_verify: boolean;
}
export const AMQP_PORT_DEFAULT = 5672;

/** D406：环境 `dubbo.connections[]` 读侧。只做直连（不做注册中心），凭据只有 token。 */
export interface EnvDubboConnection {
  id: string;
  name: string;
  host: string;
  port: number | null;
  group: string;
  version: string;
  token_set: boolean;
}
export const DUBBO_PORT_DEFAULT = 20880;

export function parseEnvDubbo(config: unknown): EnvDubboConnection[] {
  const raw = asObj(asObj(config).dubbo).connections;
  if (!Array.isArray(raw)) return [];
  return raw.filter((r) => r && typeof r === "object").map((r) => {
    const c = r as Record<string, unknown>;
    const port = asNumOrNull(c.port);
    return {
      id: asStr(c.id), name: asStr(c.name), host: asStr(c.host),
      port: port === null ? DUBBO_PORT_DEFAULT : port,
      group: asStr(c.group),
      version: asStr(c.version),
      token_set: c.token_set === true,
    };
  });
}

export function parseEnvMqtt(config: unknown): EnvMqttConnection[] {
  const raw = asObj(asObj(config).mqtt).connections;
  if (!Array.isArray(raw)) return [];
  return raw.filter((r) => r && typeof r === "object").map((r) => {
    const c = r as Record<string, unknown>;
    const port = asNumOrNull(c.port);
    const keepalive = asNumOrNull(c.keepalive_s);
    return {
      id: asStr(c.id), name: asStr(c.name), host: asStr(c.host),
      port: port === null ? MQTT_PORT_DEFAULT : port,
      username: asStr(c.username),
      password_set: c.password_set === true,
      tls: asBool(c.tls, false),
      tls_verify: asBool(c.tls_verify, true),
      client_id: asStr(c.client_id),
      keepalive_s: keepalive === null ? MQTT_KEEPALIVE_DEFAULT : keepalive,
    };
  });
}

export function parseEnvAmqp(config: unknown): EnvAmqpConnection[] {
  const raw = asObj(asObj(config).amqp).connections;
  if (!Array.isArray(raw)) return [];
  return raw.filter((r) => r && typeof r === "object").map((r) => {
    const c = r as Record<string, unknown>;
    const port = asNumOrNull(c.port);
    return {
      id: asStr(c.id), name: asStr(c.name), host: asStr(c.host),
      port: port === null ? AMQP_PORT_DEFAULT : port,
      vhost: asStr(c.vhost) || "/",
      username: asStr(c.username),
      password_set: c.password_set === true,
      tls: asBool(c.tls, false),
      tls_verify: asBool(c.tls_verify, true),
    };
  });
}

/** D402：环境 `ssh.connections[]` 读侧（密文不回，只回 *_set）。 */
export function parseEnvSsh(config: unknown): EnvSshConnection[] {
  const raw = asObj(asObj(config).ssh).connections;
  if (!Array.isArray(raw)) return [];
  return raw.filter((r) => r && typeof r === "object").map((r) => {
    const c = r as Record<string, unknown>;
    const kh = c.known_hosts === "ignore" ? "ignore" : "strict";
    const port = asNumOrNull(c.port);
    return {
      id: asStr(c.id), name: asStr(c.name), host: asStr(c.host),
      port: port === null ? SSH_PORT_DEFAULT : port,
      username: asStr(c.username),
      password_set: c.password_set === true,
      private_key_set: c.private_key_set === true,
      passphrase_set: c.passphrase_set === true,
      known_hosts: kh as EnvSshKnownHosts,
      known_hosts_path: asStr(c.known_hosts_path),
    };
  });
}

/** D400：环境 `ws` 段读侧（脏值回默认，与后端 advanced_config.ws_config 同口径）。 */
export function parseEnvWs(config: unknown): EnvWsOptions {
  const ws = asObj(asObj(config).ws);
  const ms = ws.open_timeout_ms;
  return {
    verify_tls: asBool(ws.verify_tls, WS_DEFAULTS.verify_tls),
    open_timeout_ms: typeof ms === "number" && Number.isFinite(ms) && ms > 0
      ? ms : WS_DEFAULTS.open_timeout_ms,
  };
}
