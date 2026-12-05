// 步骤行的派生读数（2026-12-04 会话流改版）。纯函数，不碰 React、不发请求。
//
// 为什么要单独一层：会话流改版后一次工具调用不再是「一张卡 + 两个折叠块」，而是时间线上的
// 一行——行上要放状态、工具名、参数摘要、耗时。这四样都必须**只从信封里读**：
// 信封没说的就画空或画「—」，不拿工具名的字面去编一个「它做了什么」的中文结论。
import type { AgentEvent } from "./sse";
import { isPlanListResult } from "./cards/fold";
import { parseUtc } from "../shared/timefmt";

/** 卡片结果有自己的整幅渲染（ui==="card"），不进时间线。 */
export function isCardResult(ev: AgentEvent): boolean {
  return ev.type === "TOOL_RESULT" && (ev.payload ?? {}).ui === "card";
}

/** 该事件是否属于「步骤」——THINKING 与工具（调用或已配对的结果）。
 *  合流后的 TOOL_RESULT 只剩两种：卡片（上面已排除）与配不上对的孤条；后者仍是一步。 */
export function isStepEvent(ev: AgentEvent): boolean {
  if (ev.type === "THINKING" || ev.type === "TOOL_CALL") return true;
  return ev.type === "TOOL_RESULT" && !isCardResult(ev) && !isPlanListResult(ev);
}

/** 一行的状态：只有「结果到没到、结果怎么说」两个来源，没有第三种推断。
 *  · run  = 调用已到场、结果还没回来
 *  · ok   = 结果 ok=true
 *  · fail = 结果 ok=false
 *  · none = 结果到场但信封没带 ok（旧信封/测试信封）——不许替它猜一个成功 */
export type StepState = "run" | "ok" | "fail" | "none";

export function stepState(ev: AgentEvent, result?: AgentEvent): StepState {
  const res = result ?? (ev.type === "TOOL_RESULT" ? ev : undefined);
  if (res === undefined) return ev.type === "THINKING" ? "ok" : "run";
  const ok = (res.payload ?? {}).ok;
  if (ok === true) return "ok";
  if (ok === false) return "fail";
  return "none";
}

/** 一行里最该被看见的信息键（参考图那行就是命令本身）。命中顺序即优先级。 */
const KEY_PRIORITY = [
  "command", "sql", "script", "url", "path", "keyword", "query", "search",
  "name", "title", "text", "content", "id", "case_id", "def_id",
];

function short(v: unknown): string {
  if (typeof v === "string") {
    const s = v.replace(/\s+/g, " ").trim();
    return s.length > 48 ? s.slice(0, 48) + "…" : s;
  }
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (v === null) return "空";
  if (Array.isArray(v)) return `[${v.length} 项]`;
  if (typeof v === "object") return `{${Object.keys(v as object).length} 字段}`;
  return "";
}

/** 参数摘要：最多 3 个 `键=值`，用「·」串开；拿不到对象形状就回空串（行上不编内容）。
 *  挑键的顺序按 KEY_PRIORITY，其余按原顺序补满 3 个——不隐藏「还有别的参数」这件事：
 *  超出 3 个时在末尾如实报「等 N 项」。 */
export function argsSummary(args: unknown): string {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "";
  const entries = Object.entries(args as Record<string, unknown>);
  if (entries.length === 0) return "";
  const picked: Array<[string, unknown]> = [];
  for (const key of KEY_PRIORITY) {
    const hit = entries.find(([k]) => k === key);
    if (hit && !picked.some(([p]) => p === hit[0])) picked.push(hit);
    if (picked.length === 3) break;
  }
  for (const e of entries) {
    if (picked.length === 3) break;
    if (!picked.some(([p]) => p === e[0])) picked.push(e);
  }
  const text = picked.map(([k, v]) => `${k}=${short(v)}`).join(" · ");
  const rest = entries.length - picked.length;
  return rest > 0 ? `${text} 等 ${rest} 项` : text;
}

/** 两个 ISO 时刻之间的秒数；任一端读不出、或落在过去之前（时钟倒挂）都回 null。
 *  null 的含义是「没有这个读数」，调用方据此整块不画，而不是画一个 0 秒。 */
export function spanSeconds(fromIso: string | null | undefined, toIso?: string | null | undefined): number | null {
  const a = fromIso ? parseUtc(fromIso) : null;
  if (!a) return null;
  const b = toIso === undefined ? new Date() : (toIso ? parseUtc(toIso) : null);
  if (!b) return null;
  const sec = Math.floor((b.getTime() - a.getTime()) / 1000);
  return sec >= 0 ? sec : null;
}

/** 从某个 ISO 时刻到「给定的一刻」过了多久；起点读不出就回 null（同 spanSeconds 的纪律）。
 *  给「正在执行中 · 2 分 0 秒」这种要跟着心跳走的读数用。 */
export function elapsedSeconds(fromIso: string | null | undefined, at: number): number | null {
  const a = fromIso ? parseUtc(fromIso) : null;
  if (!a) return null;
  const sec = Math.floor((at - a.getTime()) / 1000);
  return sec >= 0 ? sec : null;
}

/** 秒数 → 中文时长。分钟档带上余下的秒，与参考图「2分0秒」同一读法。 */
export function fmtDuration(sec: number): string {
  if (sec < 60) return `${sec} 秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s === 0 ? `${m} 分` : `${m} 分 ${s} 秒`;
}

/** 一次步骤的耗时：调用信封 → 结果信封，两端都实测。
 *  · 结果没回来时**只有调用方给了 `now` 才算**——`now` 是宿主对「这一轮还在跑」的表态，
 *    不给就回 null。否则一个早已结束的挂起步会拿页面挂载时刻量出一个一直在涨的假时长。
 *  · THINKING 永远没有结果信封，也就没有可测终点：不报时长（下一步的 ts 是它的开始，
 *    不是这段思考的结束，借来用就是编）。
 *  · 任一端 ts 读不出同样回 null——行上整块不画时长，而不是画一个看着像实测的 0 秒。 */
export function stepSeconds(ev: AgentEvent, result?: AgentEvent, now?: number): number | null {
  if (ev.type !== "TOOL_CALL") return null;
  if (result) return spanSeconds(ev.ts, result.ts);
  if (now === undefined) return null;
  return elapsedSeconds(ev.ts, now);
}
