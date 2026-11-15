// §7.1 请求对象的前端镜像 + 断言常量（与后端 schemas.py 逐字段对齐）。
export type Pair = [string, string];

export interface ReqBody { type: "none" | "json" | "text" | "form"; content?: string | null }

export interface Assertion {
  type: string;
  path?: string | null;
  expected?: unknown;
  timeout_ms?: number | null;
}

export interface RequestObject {
  method: string;
  url: string;
  params?: Pair[];
  headers?: Pair[];
  body?: ReqBody;
  timeout_ms?: number;
  assertions?: Assertion[];
}

export const METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"];

// 断言类型 = §7.1 全集；script 真实执行在 1B（沙箱 §8.5），UI 置灰说明——诚实原则
export const ASSERT_TYPES: { value: string; label: string; hint?: string }[] = [
  { value: "status_code", label: "状态码" },
  { value: "json_path_equals", label: "JSON 路径相等" },
  { value: "body_contains", label: "响应包含" },
  { value: "header_exists", label: "响应头存在" },
  { value: "response_time_lt", label: "响应时间<" },
  { value: "script", label: "脚本断言", hint: "1B 开放" },
];

export function pairsToRows(pairs?: Pair[] | null): { k: string; v: string }[] {
  return (pairs ?? []).map((p) => ({ k: p[0] ?? "", v: p[1] ?? "" }));
}

export function rowsToPairs(rows: { k: string; v: string }[]): Pair[] {
  return rows.filter((r) => r.k.trim() !== "").map((r) => [r.k, r.v]);
}

export function cleanRequest(r: Partial<RequestObject>): RequestObject {
  const body = r.body ?? { type: "none" as const };
  return {
    method: r.method ?? "GET",
    url: r.url ?? "",
    params: rowsToPairs(pairsToRows(r.params)),
    headers: rowsToPairs(pairsToRows(r.headers)),
    body: body.type === "none" ? { type: "none" } : { type: body.type, content: body.content ?? "" },
    timeout_ms: r.timeout_ms ?? 10000,
    assertions: (r.assertions ?? []).filter((a) => a.type),
  };
}

export function statusColor(status: number | null | undefined): string {
  if (status == null) return "default";
  if (status < 300) return "green";
  if (status < 400) return "blue";
  if (status < 500) return "orange";
  return "red";
}

// ${var} 占位符计数（编辑器提示用）
export function varRefs(r: Partial<RequestObject>): string[] {
  const text = JSON.stringify(r);
  const out = new Set<string>();
  for (const m of text.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) out.add(m[1]);
  return [...out].sort();
}
