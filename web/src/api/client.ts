// 统一 fetch 封装：token 注入 / 401 登出 / 错误信封 {code,message,details} toast。
import { message } from "antd";

export class ApiErr extends Error {
  code: string;
  status: number;
  details: unknown;
  constructor(code: string, msg: string, status: number, details?: unknown) {
    super(msg);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const TOKEN_KEY = "tp_token";

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(t: string | null): void {
  if (t) localStorage.setItem(TOKEN_KEY, t);
  else localStorage.removeItem(TOKEN_KEY);
}

export function onUnauthorized(): void {
  setToken(null);
  if (!location.hash.startsWith("#/login")) location.hash = "#/login";
}

export async function api<T = unknown>(path: string, opts: RequestInit & { silent?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { ...(opts.headers as Record<string, string>) };
  if (opts.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  const tok = getToken();
  if (tok) headers["Authorization"] = "Bearer " + tok;
  const res = await fetch("/api/v1" + path, { ...opts, headers });
  if (res.status === 204) return undefined as T;
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const b = (body ?? {}) as { code?: string; message?: string; details?: unknown };
    const err = new ApiErr(b.code ?? "http_" + res.status, b.message ?? "请求失败", res.status, b.details);
    if (!opts.silent) message.error(err.message);
    // 非登录接口的 401：统一登出（登录失败留在登录页，只提示）
    if (res.status === 401 && !path.startsWith("/auth/login")) onUnauthorized();
    throw err;
  }
  return body as T;
}

export const get = <T>(path: string, opts?: RequestInit & { silent?: boolean }) =>
  api<T>(path, opts ?? {});
export const post = <T>(path: string, body?: unknown, opts?: RequestInit & { silent?: boolean }) =>
  api<T>(path, { ...opts, method: "POST", body: JSON.stringify(body ?? {}) });
// PUT 用于「按 id 幂等设置」的接口（如项目成员角色）
export const put = <T>(path: string, body?: unknown) =>
  api<T>(path, { method: "PUT", body: JSON.stringify(body ?? {}) });
export const patch = <T>(path: string, body?: unknown) =>
  api<T>(path, { method: "PATCH", body: JSON.stringify(body ?? {}) });
// DELETE 也带 JSON body：后端入参模型统一从 body 读 project_id 等字段
export const del = <T>(path: string, body?: unknown) =>
  api<T>(path, { method: "DELETE", ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
