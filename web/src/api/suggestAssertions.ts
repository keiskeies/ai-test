// D497 调试响应 → 一键生成断言（MS 断言面板的「推荐JSONPath断言」那一档）。
//
// 为什么放在前端纯函数里：期望值只有一个来源——**这次真发生的响应**。后端执行核读的是
// 同一份响应，但生成时机在"用户看完结果、决定要不要钉下来"之后，那是界面动作，
// 不是一次新的执行。做成纯函数也让口径能被逐条钉住（见同名 .test.ts）。
import type { Assertion } from "./req";

/** 一次最多补几条：再多就不是"推荐"而是"灌表"了，用户会整片删掉。 */
export const MAX_SUGGEST = 20;
/** 下钻层数上限：更深的叶子连路径都读不动，钉成断言只是给下一个人埋雷。 */
export const MAX_DEPTH = 3;

/** 后端 `app/shared/jsonpath.py` 认的裸键形如 `.key`：字母/数字/下划线，且不以数字开头。 */
const BARE_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * 带引号的键走 `['…']`，后端是「找下一个同种引号」的简易解析——键里含单引号会截断，
 * 于是生成出一条**永远解析不通**的断言。表达不了就整条不生成，不产假断言。
 */
function keyPath(parent: string, key: string): string | null {
  if (key === "") return null;
  if (BARE_KEY.test(key)) return parent + "." + key;
  if (key.includes("'")) return null;
  return parent + "[" + "'" + key + "'" + "]";
}

type Leaf = { path: string; expected: unknown };

function walk(node: unknown, path: string, depth: number, out: Leaf[]): void {
  if (node !== null && typeof node === "object") {
    if (depth >= MAX_DEPTH) return;
    if (Array.isArray(node)) {
      node.forEach((v, i) => walk(v, path + "[" + i + "]", depth + 1, out));
      return;
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const p = keyPath(path, k);
      if (p !== null) walk(v, p, depth + 1, out);
    }
    return;
  }
  // null 不生成：断 null 十有八九是"响应里刚好有个没填的字段"，不是契约。
  if (node !== null) out.push({ path, expected: node });
}

/**
 * 只提议**真发生过**的值，且绝不改动传进来的数组（调用方直接 setState）。
 * 两档：状态码（本次响应码）+ 正文叶子（本次 JSON 的标量）。
 * 正文不是 JSON 就只给状态码那一档——硬凑出来的路径断言是"存进去永不过"的假门。
 */
export function suggestAssertions(
  bodyText: string | null, status: number | null, existing: Assertion[],
): Assertion[] {
  const out = [...existing];
  // 请求没发出去（status=null）时整块不提议：这时候的正文是异常栈或网关错误页，
  // 把它钉成期望值等于把故障现场写成契约。
  if (status == null) return out;
  if (!out.some((a) => a.type === "status_code")) {
    out.push({ type: "status_code", expected: status });
  }

  let doc: unknown;
  try {
    const raw = String(bodyText ?? "").trim();
    if (raw !== "") doc = JSON.parse(raw);
  } catch {
    return out;
  }
  if (doc === undefined) return out;

  const leaves: Leaf[] = [];
  walk(doc, "$", 0, leaves);
  const seen = new Set(out.map((a) => a.type + "|" + String(a.path) + "|" + JSON.stringify(a.expected)));
  for (const leaf of leaves.slice(0, MAX_SUGGEST)) {
    const row: Assertion = { type: "json_path_equals", path: leaf.path, expected: leaf.expected };
    const id = row.type + "|" + String(row.path) + "|" + JSON.stringify(row.expected);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(row);
  }
  return out;
}
