// 一轮 = 一条用户消息 + Pilot 在它下面做的一切（2026-12-04 会话流改版）。
//
// 版式职责说清楚三件事：
// ① 本轮起点是那整幅的问题块——扫流时靠它定位「这一段在回答什么」；
// ② 思考与工具住进折叠块（StepGroup），跑完就收起，但**始终在 DOM 里**；
// ③ 正文、卡片、审批卡留在轮次层——答案要读完，卡片要动手，不能被折进去。
//
// 「正在处理」那一行只在 status=运行中 时出现，说的是「本轮还没收到新信封」这件事本身；
// 它不报进度百分比：后端没有步数上限的读数，编一个就是假面板。
import EventCard from "./EventCard";
import type { EffectMap } from "./EventCard";
import StepGroup from "./StepGroup";
import type { StepItem, Turn } from "./turns";
import type { CardContext } from "./cards";

export default function TurnBlock({ turn, isLast, running, effects, cardCtx, onApproval, approvalDecisions, approvalBusy, now }: {
  turn: Turn;
  isLast: boolean;
  running: boolean;
  effects: EffectMap;
  cardCtx?: CardContext;
  onApproval?: (toolCallId: string, decision: "once" | "session" | "deny") => void;
  approvalDecisions: Map<string, string>;
  approvalBusy?: boolean;
  now: number;
}) {
  const live = isLast && running;

  const baseProps = (item: StepItem) => {
    const tcId = item.ev.type === "APPROVAL_REQ"
      ? String((item.ev.payload as { tool_call_id?: string }).tool_call_id ?? "") : "";
    return {
      ev: item.ev,
      result: item.result,
      effects,
      // 心跳只在这一轮真的还在跑时传下去：传了，没结果的调用才敢报「到现在多久」；
      // 不传（轮次已结束/被中断），那一格整块不画——见 stepMeta.stepSeconds。
      now: live ? now : undefined,
      approvalDecision: tcId ? approvalDecisions.get(tcId) ?? null : undefined,
      approvalBusy,
      onApproval: tcId && onApproval ? onApproval : undefined,
    };
  };

  return (
    <section className="tpw-turn" data-testid="bench-turn" data-live={live ? "1" : "0"}>
      {turn.user && (
        <EventCard ev={turn.user.ev} effects={effects} />
      )}
      {turn.nodes.map((node) => node.kind === "steps" ? (
        <StepGroup key={"g" + node.key} items={node.items} seqKey={node.key}
          live={live} now={now} turnFirstTs={turn.firstTs}
          renderStep={(item) => <EventCard key={item.ev.seq} variant="step" {...baseProps(item)} />} />
      ) : (
        <EventCard key={node.ev.seq} variant="card" cardCtx={cardCtx} {...baseProps(node)} />
      ))}
      {live && (
        <div className="tpw-turn-tail" data-testid="bench-turn-tail">
          <span className="tpw-turn-dot" aria-hidden="true" />
          本轮仍在运行，等待下一条事件…
        </div>
      )}
    </section>
  );
}
