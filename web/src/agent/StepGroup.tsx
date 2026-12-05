// 一轮里的「执行工具 N 次」折叠块（2026-12-04 会话流改版）。
//
// 折叠只发生在渲染侧：块里的每一条信封仍然逐条渲染成 event-card，收起时用 class 隐藏而不是
// 不挂载。这不是偷懒——历史轮一旦不挂载，「刷新后回放出的事件数」就和屏上数出来的对不上了，
// 而这条不变量（同一个 applyEvent、同一套渲染）正是 D55 判据3 钉死的东西。
//
// 默认展开规则只有一条：**还在跑的那一轮展开**，跑完的收起。不拿「用户看过没有」当依据，
// 也不在轮次结束的瞬间把用户正盯着的那块合上（那会让他以为会话被清空了）。
import { useState, type ReactNode } from "react";
import { DownOutlined, RightOutlined } from "../ui/icons";
import { elapsedSeconds, fmtDuration } from "./stepMeta";
import type { StepItem } from "./turns";

export default function StepGroup({ items, seqKey, live, now, turnFirstTs, renderStep }: {
  items: StepItem[];
  /** 折叠头徽标 = 本块首条信封的 seq（与屏上顺序同源，不是另编的序号）。 */
  seqKey: number;
  /** 本块属于正在跑的那一轮，且块里还有没回来的工具调用。 */
  live: boolean;
  /** 心跳时刻（ms）：只在 live 时用到。 */
  now: number;
  /** 本轮首个带时刻的信封：算「这一轮已经跑了多久」。null = 不报时长。 */
  turnFirstTs: string | null;
  renderStep: (item: StepItem) => ReactNode;
}) {
  const [open, setOpen] = useState(live);
  const toolCount = items.filter((i) => i.ev.type !== "THINKING").length;
  const thinkCount = items.length - toolCount;
  const pending = items.some((i) => i.ev.type === "TOOL_CALL" && i.result === undefined);
  const parts: string[] = [];
  if (toolCount > 0) parts.push(`执行工具 ${toolCount} 次`);
  if (thinkCount > 0) parts.push(`思考 ${thinkCount} 段`);
  const sec = live ? elapsedSeconds(turnFirstTs, now) : null;

  return (
    <div className="tpw-group" data-testid="bench-step-group" data-live={live && pending ? "1" : "0"}>
      <button type="button" className="tpw-group-head" aria-expanded={open}
        onClick={() => setOpen((v) => !v)}>
        <span className="tpw-group-badge tp-mono">{seqKey}</span>
        {open ? <DownOutlined className="tpw-group-caret" /> : <RightOutlined className="tpw-group-caret" />}
        <span className="tpw-group-title">{parts.join(" · ")}</span>
        {live && pending && (
          <span className="tpw-group-live">
            正在执行中{sec !== null ? ` · ${fmtDuration(sec)}` : ""}
          </span>
        )}
      </button>
      <div className={open ? "tpw-group-body" : "tpw-group-body is-collapsed"}>{items.map(renderStep)}</div>
    </div>
  );
}
