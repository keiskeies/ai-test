// 工具调用的「一行一条」合流（2026-11-21 会话流改版）。
// 事件流里一次工具是两条信封（TOOL_CALL + TOOL_RESULT），界面上只该是一行 chip：
// 结果没回来时那行显示「执行中」，回来了就地补上成败——与 cards/fold.ts 的
// 「原地更新」同一口径（事件流是真相，折叠只发生在渲染侧，applyEvent 不动）。
//
// 配对键 = payload.tool_call_id（runner 两侧都写，见 backend/app/modules/agent/runner.py:105/:129）。
// 但 id **不保证全会话唯一**（网关给的名字，假网关每轮都回 tc_1），所以配对看的是
// 「同键队列里第一条排在本次调用之后、还没被认领的结果」——顺序说了算，不是 id 相等就算一对。
// 没有 tool_call_id 的旧信封/测试信封：按「工具名 → 队列」走同一条规则。
// 配不上就各自成行：宁可退回两条独立渲染，也不把结果安到错误的调用上
// （那会把成功/失败贴到别一次调用的 chip 上）。
import type { AgentEvent } from "./sse";
import { isPlanListResult } from "./cards/fold";
import { isCardResult, isStepEvent } from "./stepMeta";

/** 卡片结果不进 chip：它有自己的整幅渲染（ui==="card" 分支），合进一行就把卡片吞了。 */

/** 该 TOOL_RESULT 能否与某次 TOOL_CALL 配对。卡片结果与计划列表合流结果都不配。 */
function isPlainResult(ev: AgentEvent): boolean {
  return ev.type === "TOOL_RESULT" && !isCardResult(ev) && !isPlanListResult(ev);
}

export interface ToolPair {
  call: AgentEvent;
  result?: AgentEvent;
}

/**
 * 返回「渲染序列」：TOOL_CALL 携带配对到的 result（就地一行），被吃掉的那条
 * TOOL_RESULT 不出现在结果里；配不上对的 TOOL_RESULT 原样保留（自己画返回块）。
 * 顺序 = 调用出现的顺序，其余事件原样透传。
 */
export function foldToolCalls(events: AgentEvent[]): Array<{ ev: AgentEvent; result?: AgentEvent }> {
  // 第一遍：按 tool_call_id 收结果**队列**；无 id 的结果按「工具名 → 队列」备用。
  // 队列而不是单值：tool_call_id 不保证全局唯一——它由模型网关给，假模型网关每一轮都回
  // 同一组 tc_1/tc_2（2026-12-04 实测：一个会话里跑两轮，第 1 轮的调用配上了第 2 轮的结果，
  // 第 1 轮的结果沦为孤条，一次工具在屏上画成两行）。last-wins 就是这个形状。
  const byId = new Map<string, AgentEvent[]>();
  const byName = new Map<string, AgentEvent[]>();
  const push = (m: Map<string, AgentEvent[]>, key: string, ev: AgentEvent): void => {
    const q = m.get(key) ?? [];
    q.push(ev);
    m.set(key, q);
  };
  for (const ev of events) {
    if (!isPlainResult(ev)) continue;
    const id = ev.payload?.tool_call_id;
    if (typeof id === "string" && id) push(byId, id, ev);
    else push(byName, String(ev.payload?.tool_name ?? ""), ev);
  }
  const consumed = new Set<number>(); // 被并入 chip 的 result 的 seq
  // 认领规则：同键队列里**第一条排在本次调用之后、且还没被认领的**结果。
  // 「排在之后」这一条不能省：它是把「结果属于哪一次执行」交给事件顺序而不是交给 id 相等，
  // 于是重复 id 只会配错一次的可能都没有——配不上就各自成行，不硬凑。
  const take = (q: AgentEvent[] | undefined, afterSeq: number): AgentEvent | undefined =>
    q?.find((x) => x.seq > afterSeq && !consumed.has(x.seq));
  const out: Array<{ ev: AgentEvent; result?: AgentEvent }> = [];
  for (const ev of events) {
    if (ev.type === "TOOL_CALL") {
      const id = ev.payload?.tool_call_id;
      const q = typeof id === "string" && id ? byId.get(id) : byName.get(String(ev.payload?.tool_name ?? ""));
      const result = take(q, ev.seq);
      if (result) {
        consumed.add(result.seq);
        out.push({ ev, result });
      } else {
        out.push({ ev });
      }
      continue;
    }
    if (consumed.has(ev.seq)) continue;
    out.push({ ev });
  }
  return out;
}

// ── 轮次分组（2026-12-04 会话流改版）────────────────────────────────────────
// 参考读法：一条用户消息 = 一轮；这一轮里的「思考 / 调工具」收成一段可折叠的步骤时间线，
// 而助手的正文、卡片、审批卡**留在轮次层**——它们要么是要读完的答案，要么是要动手的入口，
// 藏进折叠块就等于把出口收起来。
//
// 切轮锚点用 USER 而不是 RUN_END：服务端信封（backend/app/modules/agent/store.py）不带
// run_id，一轮里也没东西能唯一指认「这是第几轮」。USER 是 append-only 流里唯一每轮恰好
// 一条的事件。首条 USER 之前若还有历史（截断回放），归进一个没有 user 的头轮，不丢事件。
//
// 输入是 foldToolCalls 的输出而不是原始 events：一次工具的两条信封已经并成一条了，
// 这里只管「哪些相邻的步骤该住在同一个折叠块里」。

/** 一个步骤（foldToolCalls 的一条），或一段整幅渲染的事件。 */
export type StepItem = { ev: AgentEvent; result?: AgentEvent };

export type TurnNode =
  | { kind: "steps"; key: number; items: StepItem[] }
  | { kind: "node"; ev: AgentEvent; result?: AgentEvent };

export interface Turn {
  /** 稳定 key：本轮锚点事件的 seq（无锚点的头轮用 -1，全局至多一个）。 */
  key: number;
  /** 触发这一轮的用户消息；头轮没有。 */
  user?: StepItem;
  nodes: TurnNode[];
  /** 折叠头要报的两个数：工具步数（含配不上对的孤条结果）与思考段数。 */
  toolCount: number;
  thinkCount: number;
  /** 本轮首个/末个带时刻的信封；一个都没有 = null（时长整块不画）。 */
  firstTs: string | null;
  lastTs: string | null;
  /** 本轮仍有没回来的工具调用——用来判定「这是不是还在跑的那一轮」。 */
  pending: boolean;
}

function tsOf(item: StepItem): string | null {
  const a = item.ev.ts ? item.ev.ts : null;
  const b = item.result?.ts ?? null;
  return a ?? b;
}

export function groupTurns(items: StepItem[]): Turn[] {
  const turns: Turn[] = [];
  let cur: Turn | null = null;

  const open = (user: StepItem | undefined): Turn => {
    const t: Turn = {
      key: user ? user.ev.seq : -1,
      user,
      nodes: [],
      toolCount: 0,
      thinkCount: 0,
      firstTs: null,
      lastTs: null,
      pending: false,
    };
    turns.push(t);
    return t;
  };

  const stamp = (t: Turn, item: StepItem): void => {
    const ts = tsOf(item);
    if (!ts) return;
    if (t.firstTs === null) t.firstTs = ts;
    t.lastTs = ts;
  };

  for (const item of items) {
    if (item.ev.type === "USER") {
      cur = open(item);
      stamp(cur, item); // 锚点信封自己也是本轮的时刻：漏了它，本轮时长会从第二条事件起算
      continue;
    }
    if (!cur) cur = open(undefined);

    if (isStepEvent(item.ev)) {
      cur.toolCount += item.ev.type === "THINKING" ? 0 : 1;
      cur.thinkCount += item.ev.type === "THINKING" ? 1 : 0;
      if (item.ev.type === "TOOL_CALL" && item.result === undefined) cur.pending = true;
      const last = cur.nodes[cur.nodes.length - 1];
      if (last && last.kind === "steps") last.items.push(item);
      else cur.nodes.push({ kind: "steps", key: item.ev.seq, items: [item] });
    } else {
      cur.nodes.push({ kind: "node", ev: item.ev, result: item.result });
    }

    stamp(cur, item);
  }
  return turns;
}
