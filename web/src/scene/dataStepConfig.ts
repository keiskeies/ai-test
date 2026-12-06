// SQL / TCP 步骤的共享词表与形状检查（D397）：graphOps 的保存前预检与 PropsPanel 的
// 下拉必须吃同一份常量——两边各抄一遍时，后端加一种编码，总有一端会显示上一版。
// 后端最终真相：app/modules/scenario/graph.py `_sql_problems` / `_tcp_problems`。
export const SQL_MAX_ROWS_DEFAULT = 1000;
export const SQL_TIMEOUT_MS_DEFAULT = 10_000;
export const TCP_MAX_BYTES_DEFAULT = 65_536;
export const TCP_TIMEOUT_MS_DEFAULT = 5_000;

export const TCP_ENCODINGS = [
  { value: "utf-8", label: "UTF-8 文本" },
  { value: "hex", label: "Hex" },
  { value: "base64", label: "Base64" },
] as const;

export const TCP_READ_MODES = [
  { value: "one", label: "读取一次（read）" },
  { value: "until_close", label: "读到对端关闭" },
  { value: "bytes", label: "读取指定字节数" },
] as const;

const int = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

/** sql_request 的形状问题（必填由 stepTypes/graphOps 的 requiredConfig 报）。 */
export function sqlConfigProblems(cfg: Record<string, unknown>): string[] {
  const out: string[] = [];
  const params = cfg.params;
  if (params !== undefined && params !== null
    && (typeof params !== "object" || Array.isArray(params))) {
    out.push("config.params 必须是对象（命名参数 :name）");
  }
  for (const name of ["max_rows", "timeout_ms"]) {
    if (name in cfg && !(int(cfg[name]) && (cfg[name] as number) > 0)) {
      out.push("config." + name + " 必须是正整数");
    }
  }
  if ("commit" in cfg && typeof cfg.commit !== "boolean") {
    out.push("config.commit 必须是布尔值");
  }
  if ("assertions" in cfg && !Array.isArray(cfg.assertions)) {
    out.push("config.assertions 必须是数组");
  }
  return out;
}

/** tcp_request 的形状问题；port 的有效性由 requiredConfig 一并报（与后端同口径）。 */
export function tcpConfigProblems(cfg: Record<string, unknown>): string[] {
  const out: string[] = [];
  if ("encoding" in cfg && !TCP_ENCODINGS.some((e) => e.value === cfg.encoding)) {
    out.push("config.encoding 不支持：" + String(cfg.encoding));
  }
  if ("read_mode" in cfg && !TCP_READ_MODES.some((m) => m.value === cfg.read_mode)) {
    out.push("config.read_mode 不支持：" + String(cfg.read_mode));
  }
  if (cfg.read_mode === "bytes" && !(int(cfg.read_bytes) && (cfg.read_bytes as number) > 0)) {
    out.push("config.read_bytes（read_mode=bytes 时必须是正整数）");
  }
  for (const name of ["max_bytes", "connect_timeout_ms", "read_timeout_ms"]) {
    if (name in cfg && !(int(cfg[name]) && (cfg[name] as number) > 0)) {
      out.push("config." + name + " 必须是正整数");
    }
  }
  if ("assertions" in cfg && !Array.isArray(cfg.assertions)) {
    out.push("config.assertions 必须是数组");
  }
  return out;
}

/** D400：WebSocket 收帧词表（与后端 shared/ws_exec.RECEIVE_MODES 同源）。 */
export const WS_RECEIVE_MODES = [
  { value: "first", label: "收一帧" },
  { value: "count", label: "收够 N 帧" },
  { value: "until_close", label: "收到对端关闭" },
] as const;

/** ws_request 的形状问题；url 的必填由 requiredConfig 报，scheme 在这里判。 */
export function wsConfigProblems(cfg: Record<string, unknown>): string[] {
  const out: string[] = [];
  const url = cfg.url;
  if (typeof url === "string" && url.trim() !== ""
    && !url.trim().startsWith("ws://") && !url.trim().startsWith("wss://")) {
    out.push("config.url 必须以 ws:// 或 wss:// 开头");
  }
  for (const name of ["headers", "subprotocols"] as const) {
    if (name in cfg && !Array.isArray(cfg[name])) {
      out.push("config." + name + " 必须是数组");
    }
  }
  const receive = cfg.receive;
  if (receive !== undefined && receive !== null) {
    if (typeof receive !== "object" || Array.isArray(receive)) {
      out.push("config.receive 必须是对象（mode / count / timeout_ms）");
    } else {
      const r = receive as Record<string, unknown>;
      if ("mode" in r && !WS_RECEIVE_MODES.some((m) => m.value === r.mode)) {
        out.push("config.receive.mode 不支持：" + String(r.mode));
      }
      if (r.mode === "count" && !(int(r.count) && (r.count as number) > 0)) {
        out.push("config.receive.count（mode=count 时必须是正整数）");
      }
      if ("timeout_ms" in r && !(int(r.timeout_ms) && (r.timeout_ms as number) > 0)) {
        out.push("config.receive.timeout_ms 必须是正整数");
      }
    }
  }
  if ("send" in cfg && typeof cfg.send !== "string") {
    out.push("config.send 必须是字符串");
  }
  if ("close_after" in cfg && typeof cfg.close_after !== "boolean") {
    out.push("config.close_after 必须是布尔值");
  }
  if ("assertions" in cfg && !Array.isArray(cfg.assertions)) {
    out.push("config.assertions 必须是数组");
  }
  return out;
}

/** D402：ssh_request 的形状问题；必填（connection/command）由 requiredConfig 报。 */
export function sshConfigProblems(cfg: Record<string, unknown>): string[] {
  const out: string[] = [];
  const pty = cfg.pty;
  if (pty !== undefined && pty !== null) {
    if (typeof pty !== "object" || Array.isArray(pty)) {
      out.push("config.pty 必须是对象（enabled / term / cols / rows）");
    } else {
      const p = pty as Record<string, unknown>;
      if ("enabled" in p && typeof p.enabled !== "boolean") {
        out.push("config.pty.enabled 必须是布尔值");
      }
      if ("term" in p && (typeof p.term !== "string" || p.term.trim() === "")) {
        out.push("config.pty.term 不能为空");
      }
      for (const name of ["cols", "rows"] as const) {
        if (name in p && !(int(p[name]) && (p[name] as number) > 0)) {
          out.push("config.pty." + name + " 必须是正整数");
        }
      }
    }
  }
  if ("timeout_ms" in cfg && !(int(cfg.timeout_ms) && (cfg.timeout_ms as number) > 0)) {
    out.push("config.timeout_ms 必须是正整数");
  }
  if ("read_until" in cfg && cfg.read_until !== null && cfg.read_until !== undefined
    && typeof cfg.read_until !== "string") {
    out.push("config.read_until 必须是字符串");
  }
  if ("assertions" in cfg && !Array.isArray(cfg.assertions)) {
    out.push("config.assertions 必须是数组");
  }
  return out;
}

// ── D404 / D405：MQTT / AMQP ────────────────────────────────────────────────
// 词表与后端 shared/mqtt_exec.MQTT_OPERATIONS、shared/amqp_exec.AMQP_* 同源；
// 后端最终真相是 app/modules/scenario/graph.py 的 `_mqtt_problems` / `_amqp_problems`。

export const MQTT_OPERATIONS = [
  { value: "publish", label: "发布（publish）" },
  { value: "subscribe_once", label: "订阅收一条（subscribe_once）" },
] as const;

export const AMQP_OPERATIONS = [
  { value: "publish", label: "发布（publish）" },
  { value: "get", label: "取一条（get）" },
] as const;

export const AMQP_EXCHANGE_TYPES = ["direct", "fanout", "topic", "headers"] as const;

const waitProblems = (wait: unknown): string[] => {
  if (wait === undefined || wait === null) return [];
  if (typeof wait !== "object" || Array.isArray(wait)) {
    return ["config.wait 必须是对象（timeout_ms）"];
  }
  const ms = (wait as Record<string, unknown>).timeout_ms;
  return ms !== undefined && !(int(ms) && ms > 0)
    ? ["config.wait.timeout_ms 必须是正整数"] : [];
};

/** mqtt_request 的形状问题（必填 connection/topic 由 requiredConfig 报）。 */
export function mqttConfigProblems(cfg: Record<string, unknown>): string[] {
  const out: string[] = [];
  const op = cfg.operation;
  if (op !== undefined && !MQTT_OPERATIONS.some((o) => o.value === op)) {
    out.push("config.operation 不支持：" + String(op));
  }
  const topic = cfg.topic;
  if (op === "publish" && typeof topic === "string"
    && (topic.includes("+") || topic.includes("#"))) {
    out.push("config.topic：publish 不能含通配符 + / #（只有订阅允许）");
  }
  if ("qos" in cfg && !(int(cfg.qos) && (cfg.qos as number) >= 0 && (cfg.qos as number) <= 2)) {
    out.push("config.qos 只能是 0 / 1 / 2");
  }
  if ("retain" in cfg && typeof cfg.retain !== "boolean") {
    out.push("config.retain 必须是布尔值");
  }
  if ("payload" in cfg && typeof cfg.payload !== "string") {
    out.push("config.payload 必须是字符串");
  }
  const enc = cfg.payload_encoding;
  if (enc !== undefined && !TCP_ENCODINGS.some((e) => e.value === enc)) {
    out.push("config.payload_encoding 不支持：" + String(enc));
  }
  out.push(...waitProblems(cfg.wait));
  if ("assertions" in cfg && !Array.isArray(cfg.assertions)) {
    out.push("config.assertions 必须是数组");
  }
  return out;
}

/** amqp_request 的形状问题（必填 connection + operation 相关字段由 requiredConfig 报）。 */
export function amqpConfigProblems(cfg: Record<string, unknown>): string[] {
  const out: string[] = [];
  const op = cfg.operation;
  if (op !== undefined && !AMQP_OPERATIONS.some((o) => o.value === op)) {
    out.push("config.operation 不支持：" + String(op));
  }
  for (const key of ["exchange", "routing_key", "queue", "payload"]) {
    if (key in cfg && typeof cfg[key] !== "string") {
      out.push("config." + key + " 必须是字符串");
    }
  }
  const declare = cfg.declare;
  if (declare !== undefined && declare !== null) {
    if (typeof declare !== "object" || Array.isArray(declare)) {
      out.push("config.declare 必须是对象（enabled / exchange_type / …）");
    } else {
      const d = declare as Record<string, unknown>;
      if ("enabled" in d && typeof d.enabled !== "boolean") {
        out.push("config.declare.enabled 必须是布尔值");
      }
      if (d.exchange_type !== undefined
        && !AMQP_EXCHANGE_TYPES.includes(d.exchange_type as never)) {
        out.push("config.declare.exchange_type 不支持：" + String(d.exchange_type));
      }
      for (const key of ["exchange_durable", "queue_durable", "bind"]) {
        if (key in d && typeof d[key] !== "boolean") {
          out.push("config.declare." + key + " 必须是布尔值");
        }
      }
    }
  }
  const props = cfg.properties;
  if (props !== undefined && props !== null) {
    if (typeof props !== "object" || Array.isArray(props)) {
      out.push("config.properties 必须是对象（content_type / headers / …）");
    } else {
      const headers = (props as Record<string, unknown>).headers;
      if (headers !== undefined && headers !== null
        && (typeof headers !== "object" || Array.isArray(headers))) {
        out.push("config.properties.headers 必须是对象（名→值）");
      }
    }
  }
  out.push(...waitProblems(cfg.wait));
  if ("assertions" in cfg && !Array.isArray(cfg.assertions)) {
    out.push("config.assertions 必须是数组");
  }
  return out;
}
