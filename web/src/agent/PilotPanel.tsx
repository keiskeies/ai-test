// Pilot 的会话面板（2026-12-04 从 pages/bench.tsx 搬出，改为读写全局 store）。
//
// 这一块现在住在悬浮窗里，所以它**不再有顶栏**：项目开关、状态、重新开始、主题都上移到
// 窗口标题栏（PilotDock）。面板只留三件东西——会话流、输入区、底部那一行说明。
//
// 搬动过程中一个字都没改的东西，改之前请先读 feedback「版式重构：诚实口径的句子与
// data-testid 一字不动」：
//  · 全部 data-testid（bench / bench-stream / bench-input / bench-send / bench-interrupt /
//    bench-mode-select / bench-thinking-select / bench-model-select / bench-side* /
//    bench-pill* / bench-status* / bench-project-hint / bench-model-unavailable …）
//  · 诚实口径句子（「这次会话 pilot 还没改动任何资源」「更新于 —」「模型列表没取到（不是没有权限）」
//    「写类操作会真实保存」「会话进行中——项目已锁定」…）
//  · 状态机与世代闸（都在 agent/store.ts，这里只是它的另一个视图）
import { useEffect, useMemo, useRef } from "react";
import { getToken } from "../api/client";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { foldPlanListCards } from "./cards/fold";
import { foldToolCalls, groupTurns } from "./turns";
import TurnBlock from "./TurnBlock";
import Composer from "./Composer";
import Rail from "./Rail";
import { useNow } from "./useNow";
import { producedRefs, turnStats } from "./sidepanel";
import { savePlanAsScenario } from "../shared/planSave";
import { isBusy, isRunning, usePilot } from "./store";
import type { Mode, Think } from "./store";
import StateView from "../ui/StateView";
import { DownOutlined, RightOutlined } from "../ui/icons";
import type { CardContext } from "./cards";

export default function PilotPanel() {
  const s = usePilot();
  const authProject = useAuth((a) => a.project);
  const authUser = useAuth((a) => a.user);
  const listRef = useRef<HTMLDivElement | null>(null);
  // 会话流里唯一一个会自己走的读数（本轮计时）。不 running 就不建心跳。
  const now = useNow(isRunning(s));

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [s.events.length]);

  const running = isRunning(s);
  const busy = isBusy(s);

  // 当前项目的生效权限：项目列表回包自带 my_perms，authProject 只作未加载完的兜底
  // （权限是项目作用域的，拿另一个项目的位给这个项目放行就是假门）。
  const activeProject = s.projects.find((p) => p.id === s.projectId) ?? authProject;
  /** 项目名（会话锁在旧项目、顶栏已切走时，那一行要点名是哪个项目）。 */
  const projectNameOf = (id: string): string =>
    s.projects.find((p) => p.id === id)?.name ?? "已不可见的项目";
  // D264：候选方案落库 = POST /scenarios，位是 scenario:create。缺位不注入实现 →
  // 卡片不画保存钮（写钮缺位，不画假门）；预览页也靠 entry 里的 projectId 自行判定。
  const canCreateScenario = can(patternsForProject(activeProject, authUser?.is_system_admin), "scenario:create");

  const cardCtx: CardContext = {
    onUserMessage: (t) => void s.sendText("[卡片操作] " + t),
    busy,
    projectId: s.projectId ?? undefined,
    onSaveScenarioPlan: canCreateScenario && s.projectId
      ? (name, graph) => savePlanAsScenario(s.projectId as string, name, graph)
      : undefined,
  };

  // 回放里的决策：同一 tool_call_id 的 APPROVAL_DECISION 一旦出现，卡片就不再可点。
  const approvalDecisions = useMemo(() => {
    const m = new Map<string, string>();
    for (const e of s.events) {
      if (e.type !== "APPROVAL_DECISION") continue;
      const a = e.payload as { tool_call_id?: string; decision?: string };
      if (a.tool_call_id && a.decision) m.set(a.tool_call_id, a.decision);
    }
    return m;
  }, [s.events]);

  const canModelSelect = s.models.length > 0;
  // 右栏两个读数都从事件流当场数出来（sidepanel.ts 纯函数），页面上不存在第二个计数器。
  const stat = turnStats(s.events);
  const produced = producedRefs(s.events);
  // D102：FULL == 写能力（唯一不拦的档），按 agent:full:use 出选项。判定按**当前选中项目**
  // 的位（activeProject 见上），authProject 只作未加载完的兜底——权限是项目作用域的，
  // 拿另一个项目的位给这个项目放行就是假门。选择器选项不是写入口，「隐藏不是禁用」的
  // 口径不强制——这里取隐藏：没勾上的人不该看见一个按了必 403 的档位（后端建会话同位 403 兜底）。
  // 初值 PLAN（R44 翻案）天然安全：隐藏 FULL 后无位用户到不了 FULL 的两条路（默认档/手选）。
  const canFull = can(patternsForProject(activeProject, authUser?.is_system_admin), "agent:full:use");
  const modeOptions = [
    { value: "PLAN", label: "只读（PLAN）" },
    { value: "ASK", label: "询问（ASK）" },
    ...(canFull ? [{ value: "FULL", label: "全自动（FULL）" }] : []),
  ];

  // 渲染侧两层合流都在面板之外做完：计划列表卡只留最新一份（§11.4.33），
  // 一次工具的两条信封只画一行，再按 USER 切成一轮一轮。applyEvent 一步都没被动过。
  const turns = groupTurns(foldToolCalls(foldPlanListCards(s.events)));

  const streamText: Record<string, string> = {
    none: "会话未创建（发第一条消息时建）",
    connecting: "正在连接事件流…",
    live: "事件流已连接",
    down: "事件流断了，正在自动重连（1.5 秒一轮）",
  };

  if (!s.armed) {
    // 未武装：整块居中说明「为什么是空的」。同屏唯一主动作（开始新会话）在窗口标题栏。
    // D427 豁免：「点『开始新会话』」是指路句，但入口已常驻同窗——PilotDock 标题栏的
    // bench-start 无条件渲染（未选项目时置灰而不是消失），这里再挂一枚就是第二扇门；
    // 且标题被 pilot.test.tsx:278 与 e2e/pilotDraft.spec.mjs:78 逐字冻结，就地加动作
    // 还会造出两个「开始新会话」文本锚点。空态保持只说事实。
    return (
      <div data-testid="bench" className="tpf tpf--boot">
        <StateView title="选择项目并点「开始新会话」" desc="还没有会话，发第一条消息开始。" />
      </div>
    );
  }

  return (
    <div data-testid="bench" className="tpf">
      <div className="tpf-main">
      <div ref={listRef} data-testid="bench-stream" className="tpf-thread">
        {s.events.length === 0 && (
          // D427 豁免：armed 后的首屏空流——入口是正下方常驻的输入区（打字回车即发消息，
          // 就是本页的「新建」），空态上再挂按钮既无处安放（它就在输入区上方几行）也无
          // 第二扇门可开。挂载类：同屏常驻入口，空态只解释流里会长出什么。
          <StateView title="发一条消息，看 Pilot 一步步干活"
            desc="Pilot 会把每一步工具调用、参数与返回，以及产出的资源都落在这条流里。"
            testId="bench-stream-empty" />
        )}
        {turns.map((t, i) => (
          <TurnBlock key={t.key} turn={t} isLast={i === turns.length - 1}
            running={running} effects={s.effects} cardCtx={cardCtx}
            approvalDecisions={approvalDecisions} approvalBusy={s.approving}
            onApproval={s.runId && !s.replaying ? s.decideApproval : undefined}
            now={now} />
        ))}
      </div>

      {/* 汇总 pill：本后端不产 diff 统计，所以这里只报事件流真说得出的两件事，
          且没改动过资源就整块不出现（不摆一个 0）。 */}
      {produced.length > 0 && (
        <div className="tpf-pill-row">
          <div data-testid="bench-summary-pill" className="tpf-pill">
            <span data-testid="bench-pill-produced">已改动 {produced.length} 个资源</span>
            <span className="tpf-pill-dot">·</span>
            <span data-testid="bench-pill-tools">工具调用 {stat.toolCalls} 次</span>
          </div>
        </div>
      )}

      <Composer
        draft={s.draft}
        onDraft={(v) => s.setDraft(v)}
        onSend={() => void s.send()}
        onInterrupt={() => void s.interrupt()}
        busy={busy}
        running={running}
        sending={s.status === "运行中"}
        mode={s.mode}
        thinking={s.thinking}
        modelId={s.modelId}
        modeOptions={modeOptions}
        models={s.models}
        canModelSelect={canModelSelect}
        locked={s.sessionId !== null}
        onMode={(v) => s.setMode(v as Mode)}
        onThinking={(v) => s.setThinking(v as Think)}
        onModel={(v) => s.setModel(v)}
        onRefreshModels={() => s.refreshModels()}
      />

      {/* 底部那一行：左边是「项目从哪来、会话锁在哪个项目上」那句原话（口径未动），
          右边是事件流自己的连接态——断线重连这件事本来只在控制台里发生，现在上屏。 */}
        <div className="tpf-foot" data-testid="bench-statusbar">
          <span data-testid="bench-project-hint">
            {!authProject
              ? "先在顶栏选择项目，再开始会话"
              : s.projectId && s.projectId !== authProject.id
                ? "本会话属于「" + projectNameOf(s.projectId) + "」；顶栏已切到「" + authProject.name
                  + "」，点「重新开始」才会换项目"
                : "会话进行中——项目已锁定，换项目请先「重新开始」"
            }
          </span>
          <span className="tpf-foot-spacer" />
          <span data-testid="bench-stream-state">{streamText[s.stream]}</span>
        </div>
      </div>

      {/* 会话信息：一块 DOM、两处落位（CSS 容器查询按**窗口自己**的宽度决定，不是视口）——
          窄窗时是贴在底部的一条展开区，窗拉宽到 860px 以上就自动挪成右侧一列。
          收起只是不画，DOM 常驻：那些读数（工具调用数 / 产出清单 / 落库警示）
          在面板关着或收起时也必须数得出来。 */}
      <div className="tpf-info">
        <button type="button" className="tpf-info-head" data-testid="bench-info-toggle"
          aria-expanded={s.infoOpen} onClick={() => s.setInfoOpen(!s.infoOpen)}>
          {s.infoOpen ? <DownOutlined /> : <RightOutlined />}
          <span>会话信息</span>
          <span className="tpf-info-brief tp-mono">{stat.toolCalls} 次调用 · {produced.length} 个产出</span>
        </button>
        <div className={s.infoOpen ? "tpf-info-body" : "tpf-info-body is-collapsed"}>
          <Rail stat={stat} produced={produced}
            projectName={activeProject?.name ?? "未选项目"}
            mode={s.mode} thinking={s.thinking}
            modelLabel={s.modelId ? s.models.find((m) => m.id === s.modelId)?.name ?? null : null}
            sessionId={s.sessionId}
            modelsFailed={s.modelsFailed && !canModelSelect}
            showWriteHint={!!getToken()} />
        </div>
      </div>
    </div>
  );
}

/** 供标题栏复用：把 store 里的状态词翻成屏上那一格的说法。 */
export function statusWord(replaying: boolean, status: string): string {
  return replaying ? "正在回放历史…" : status;
}

export const STATUS_TAG_COLOR = (status: string): string =>
  status === "空闲" ? "green" : status === "运行中" ? "processing"
    : status === "等待审批" ? "orange" : status === "出错" ? "red" : "default";
