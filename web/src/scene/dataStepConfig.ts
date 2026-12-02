// SQL / TCP 步骤的共享词表与形状检查（D395）：graphOps 的保存前预检与 PropsPanel 的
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
