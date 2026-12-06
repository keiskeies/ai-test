// Pilot 的全局状态宿主（2026-12-04 悬浮窗改版）。
//
// 为什么状态必须离开组件：Pilot 现在是一个**跨路由常驻的悬浮 agent**，不是「一个页面」。
// 人在接口页调一半，切去场景页、再切回来，会话必须还在；把面板关掉，正在跑的 run
// 必须继续往事件流里写，回来时看到的是它跑完的样子，而不是一具重新挂载的空壳。
// 只要状态还住在组件的 useState 里，这两件事就都做不到——卸载即失忆。
//
// 三条生命周期纪律（都是原来 bench.tsx 里被测试钉着的行为，搬家时一条没松）：
//  · **SSE 句柄住在模块级**，出口只有两个：「重新开始」与登出。组件卸载**不再**关流——
//    原来「卸载关流」防的是页面级流泄漏；现在宿主全局只有一个，泄漏面反而更小、更可控。
//  · 世代闸 stGen/runGen/inputGen 也搬到模块级：它们防的是「迟到的回包改写更晚的事实」，
//    和谁在渲染没有关系。
//  · 诚实口径不变：状态只由事件落定，回放不伪造「运行中」，拿不到的读数不编。
import { create } from "zustand";
import { message } from "antd";
import { ApiErr, get as apiGet, getToken, post as apiPost } from "../api/client";
import { openAgentStream } from "./sse";
import type { AgentEvent, SseHandle } from "./sse";
import type { ProjectOut } from "../auth/store";
import { readPersistedUi, writePersistedUi } from "../ui/usePersistedUiState";
import type { EffectMap } from "./EventCard";

export type Mode = "PLAN" | "ASK" | "FULL";
export type Think = "off" | "low" | "medium" | "high";
export type Status = "未开始" | "空闲" | "运行中" | "等待审批" | "出错";
/** 事件流连接态：只有「我们发起了连接」和「连接报过状态」这两种事实。 */
export type StreamState = "none" | "connecting" | "live" | "down";

export interface ModelOut {
  id: string; name: string; model_type: string; enabled: boolean; is_default: boolean;
  /** D104 D 态：后端 model_cfg 一直在发这个字段（gateway 靠它丢 tools 优雅降级）。 */
  supports_tools: boolean;
}

// D55 判据3：会话 id 按项目落本地——换项目各存各的，A 项目的会话不会在 B 项目里还魂
// （恢复路径反正要 GET 校验，已删会话的 404 兜底见 restoreProject）。
const SESSION_KEY = "tp.bench.session.";
/** 窗口几何的持久化键（与别的布局偏好同一份版本化格式）。 */
const GEO_KEY = "pilot.window";

export interface WindowGeo {
  /** null = 还没被拖过，由 useDragWindow 按视口落一次默认位。
   *  这里不能拿负数当哨兵：「拖到屏外的负坐标」正是夹取要修的那个坏形状，
   *  让同一个值既表示「没摆过」又表示「摆过头」，两件事就互相吞了（2026-12-04 被自己的
   *  夹取测试逼出来：往左上拖过头的坐标被当成没拖过，窗口直接瞬移回右下角）。 */
  x: number | null;
  y: number | null;
  w: number;
  h: number;
}

export const DEFAULT_GEO: WindowGeo = { x: null, y: null, w: 480, h: 620 };
/** 缩放下限：再小就装不下输入区与一行步骤。 */
export const MIN_W = 400;
export const MIN_H = 360;

/** 悬浮球的落点，与窗口分开存——常见用法是把球停在左边缘、窗开在别处。
 *  side 记住「贴的是哪条边」：视口变宽变窄时球仍贴在那条边上，而不是停在旧像素坐标里
 *  慢慢飘离边缘；拖动过程中 side 为空（绝对 x/y），松手吸附时写回。 */
export interface BallGeo {
  x: number | null;
  y: number | null;
  side: "left" | "right" | null;
}
export const DEFAULT_BALL: BallGeo = { x: null, y: null, side: null };
const BALL_KEY = "pilot.ball";

// ── 模块级：不属于渲染树的东西 ─────────────────────────────────────────────
let streamRef: SseHandle | null = null;
// D179 世代号：SSE 落定屏上状态与「重新开始」都不是发送方自己做的跃迁，在途的 send/sendText
// 收尾只认自己那一代。三个计数器分工不同，不能合成一个：
// · stGen 锁状态收尾——迟到的失败 catch 若把状态还回快照，就把 SSE 刚推来的「等待审批」洗成
//   「空闲」，中断钮（S0 挂起态的唯一出口）随之消失。
// · runGen 只在**终态** +1——挂起仍属本轮，迟到的 run_id 必须照常认领，否则中断钮永远拿不到 id
//   （interrupt() 首行 return），那是把一个能修的洞换成不能修的洞。
// · inputGen 让 send() 只擦自己发出去的那份草稿。
const gen = { st: 0, run: 0, input: 0 };
let bootstrapped = false;
// 同一项目只回放一次：宿主挂载会双跑（StrictMode / 热更新），没有这道旗就是两次历史 GET。
let restoringFor: string | null = null;

export interface PilotState {
  projects: ProjectOut[];
  projectId: string | null;
  models: ModelOut[];
  modelsFailed: boolean;
  modelId: string | null;
  mode: Mode;
  thinking: Think;
  armed: boolean;
  sessionId: string | null;
  runId: string | null;
  status: Status;
  stream: StreamState;
  events: AgentEvent[];
  effects: EffectMap;
  draft: string;
  approving: boolean;
  replaying: boolean;
  /** 悬浮窗是否可见。false = 隐藏（不是销毁：events / run / SSE / 草稿全都还活着）。 */
  open: boolean;
  /** 窗口内「会话信息」展开区。收起只是不画，DOM 常驻（右栏那些读数测试靠这一点）。 */
  infoOpen: boolean;
  geo: WindowGeo;
  ball: BallGeo;
  /** 面板隐藏期间到达的事件数；重新打开时清零。 */
  unread: number;

  bootstrap: () => void;
  /** 重新拉对话模型清单：供应商目录刚保存完模型时，Pilot 不整页刷新也要能选到。 */
  refreshModels: () => void;
  syncAuthProject: (pid: string | null) => void;
  restoreProject: (pid: string) => void;
  logoutReset: () => void;

  /** authProjectId 由宿主从登录快照传进来：「重新开始」以顶栏当前项目为准。 */
  start: (authProjectId?: string | null) => void;
  send: () => Promise<void>;
  sendText: (raw: string) => Promise<void>;
  interrupt: () => Promise<void>;
  decideApproval: (toolCallId: string, decision: "once" | "session" | "deny") => Promise<void>;
  applyEvent: (ev: AgentEvent) => void;

  setDraft: (v: string) => void;
  setMode: (v: Mode) => void;
  setThinking: (v: Think) => void;
  setModel: (v: string | null) => void;

  openWindow: () => void;
  closeWindow: () => void;
  toggleWindow: () => void;
  setInfoOpen: (v: boolean) => void;
  setGeo: (g: Partial<WindowGeo>) => void;
  /** save=false 用于拖动途中的逐帧落点：只进内存，松手吸附时才落盘。 */
  setBall: (g: Partial<BallGeo>, save?: boolean) => void;
  /** 「问 Pilot」入口：把草稿递进输入框并开窗，人过目后自己按发送——绝不自动发。 */
  seedDraft: (text: string) => void;
}

export const usePilot = create<PilotState>((set, get) => ({
  projects: [],
  projectId: null,
  models: [],
  modelsFailed: false,
  modelId: null,
  // 默认只读 PLAN：D263 起 ASK 已有面板审批出口，但「只读预览」仍是更安全的默认档。
  mode: "PLAN",
  thinking: "medium",
  armed: false,
  sessionId: null,
  runId: null,
  status: "未开始",
  stream: "none",
  events: [],
  effects: {},
  draft: "",
  approving: false,
  replaying: false,
  open: false,
  infoOpen: false,
  geo: readPersistedUi<WindowGeo>(GEO_KEY, null, DEFAULT_GEO),
  ball: readPersistedUi<BallGeo>(BALL_KEY, null, DEFAULT_BALL),
  unread: 0,

  // ── 生命周期 ────────────────────────────────────────────────────────────

  bootstrap: () => {
    // 全局宿主只该拉一次首屏数据；重复挂载（StrictMode、热更新）不再发第二轮请求。
    if (bootstrapped) return;
    // 2026-12-05：没登录就别预取。宿主跨路由常驻，登录页上它也会挂——
    // 此前每次打开平台都先打两个 401（/projects、/model-cfgs），再弹出「未认证」。
    if (!getToken()) return;
    bootstrapped = true;
    apiGet<{ items: ProjectOut[] }>("/projects?size=200")
      .then((r) => set({ projects: r.items }))
      .catch(() => undefined);
    get().refreshModels();
  },

  refreshModels: () => {
    // 模型列表：model:cfg:* 仅系统管理员（R19）→ 403 时隐藏选择器，用后端默认模型。
    // 只在开窗/展开下拉时重拉；已经在跑的会话不受影响（它是建会话时的入参）。
    apiGet<{ items: ModelOut[] }>("/model-cfgs?size=200", { silent: true })
      .then((r) => {
        const chat = r.items.filter((m) => m.enabled && m.model_type === "CHAT");
        set({ models: chat, modelsFailed: false });
        // 当前选中的模型若还在清单里就保留；被删掉了才回落到默认模型。
        // 供应商页保存的模型不带 is_default，没有默认项时选第一个可用的——
        // 否则留空发送会撞后端「尚未配置默认对话模型」的 422。
        const cur = get().modelId;
        if (cur && chat.some((m) => m.id === cur)) return;
        const d = chat.find((m) => m.is_default);
        set({ modelId: d ? d.id : (chat[0]?.id ?? null) });
      })
      // 403 = 权限规则（R19），按设计静默降级；500/断网 = 取数失败，不许伪装成
      // 「你没权限/没模型」——那是把没拿到的判定说成拿到了。
      .catch((e: unknown) => {
        set({ models: [], modelsFailed: !(e instanceof ApiErr && e.status === 403) });
      });
  },

  syncAuthProject: (pid) => {
    const s = get();
    // 会话一开就锁在当时的项目上：中途换顶栏不会把请求打到另一个项目、
    // 也不会把旧项目的事件流画成新项目的。
    if (s.armed || s.sessionId) return;
    if (pid === s.projectId) return;
    set({ projectId: pid });
    if (pid) get().restoreProject(pid);
  },

  // D55 判据3：换项目/挂载时不再失忆。本项目键下有存档会话 → GET /agent/sessions/{id}/messages
  // 回放历史（next_cursor 分页，封顶 3 页），每条信封喂进与直播【同一条】applyEvent——
  // 同一个 reducer、没有第二套渲染；然后挂直播流续传，还在跑的 run 从回放末尾继续出事件。
  // openAgentStream 没有起始 cursor 参数（shared/sse.ts 只在重连时带 Last-Event-ID），
  // 首连会全量重放——reducer 的 seq 去重把重放吃掉，不重不漏，故不开新参数。
  // 状态诚实（判据4）：回放不伪造「运行中」——屏上状态只由事件落定。runId 回放不恢复
  // （服务端信封不带 run_id），恢复出的挂起态下中断钮按后端既有约定为空操作
  // （interrupt 首行 return）——信封不撒谎的代价。
  restoreProject: (pid) => {
    if (restoringFor === pid) return;
    const s = get();
    if (s.armed || s.sessionId) return;
    const sid = localStorage.getItem(SESSION_KEY + pid);
    if (!sid) return; // 没有存档锚点 = 一条恢复请求都不发
    restoringFor = pid;
    const mySt = gen.st;
    // 立刻进「已武装 + 回放中」屏：输入框可见但发送被 busy 闸拦下（历史没喂完就发送 =
    // 消息插进半截时间线），状态槽显示「正在回放历史…」。失败/404 再退回未武装全新屏。
    set({ replaying: true, armed: true });
    loadToolEffects(pid);
    void (async () => {
      const pages: AgentEvent[][] = [];
      try {
        let cursor = 0;
        for (let page = 0; page < 3; page += 1) {
          const r = await apiGet<{ items: AgentEvent[]; next_cursor: string | null }>(
            "/agent/sessions/" + sid + "/messages?cursor=" + cursor + "&size=200",
            { silent: true }, // 404 是自己兜底的分支，不许 client 抢着弹「会话不存在」
          );
          pages.push(r.items);
          if (r.next_cursor === null) break;
          cursor = Number(r.next_cursor);
        }
      } catch (e) {
        restoringFor = null; // 键还在，下次还能救
        // 会话已删（404）：锚点作废 → 清键，回到「未武装全新」屏。
        // 其它失败（500/断网）：键【保留】——没拿到 ≠ 已删除，下次刷新还能救；屏同样退回全新。
        if (e instanceof ApiErr && e.status === 404) localStorage.removeItem(SESSION_KEY + pid);
        if (mySt === gen.st) set({ armed: false, replaying: false });
        return;
      }
      if (mySt !== gen.st) return; // 「重新开始」已换屏：这些历史没有上屏资格
      const stBefore = gen.st;
      for (const pg of pages) for (const ev of pg) get().applyEvent(ev);
      // 历史没落定任何状态（无终态/挂起信封）才回到 start() 同款「空闲」基线；
      // 落定过就尊重事件说的那一档，不覆盖。
      const patch: Partial<PilotState> = { sessionId: sid, replaying: false };
      if (stBefore === gen.st) patch.status = "空闲";
      set(patch);
      streamRef?.close();
      streamRef = openAgentStream(sid, {
        onEvent: (ev) => get().applyEvent(ev),
        onOpen: () => set({ stream: "live" }),
        onDown: () => set({ stream: "down" }),
      });
      set({ stream: "connecting" });
    })();
  },

  logoutReset: () => {
    streamRef?.close();
    streamRef = null;
    gen.st += 1;
    gen.run += 1;
    bootstrapped = false;
    restoringFor = null;
    set({
      armed: false, sessionId: null, runId: null, status: "未开始", stream: "none",
      events: [], effects: {}, draft: "", approving: false, replaying: false,
      unread: 0, open: false,
    });
  },

  // ── 会话动作 ────────────────────────────────────────────────────────────

  start: (authProjectId) => {
    // 「重新开始」同时是换项目的入口：以顶栏当前项目为准（会话中途切过顶栏的话，
    // 这一步才真的换过去——光切顶栏不会打断正在进行的会话）。
    const pid = authProjectId ?? get().projectId;
    if (!pid) {
      void message.warning("请先在顶栏选择项目");
      return;
    }
    if (pid !== get().projectId) set({ projectId: pid });
    streamRef?.close();
    streamRef = null;
    // 重开 = 旧会话的在途请求再没有资格改屏上状态，也没有资格认领 run_id
    gen.st += 1;
    gen.run += 1;
    restoringFor = null;
    // D55 判据3：「重新开始」= 放弃存档会话，恢复锚点必须跟着清，否则刷新又把旧会话还魂；
    // 回放若还在途，世代已 bump 拦得住它的提交，但回放中标记得立刻撤，不然发送闸永远合不上。
    localStorage.removeItem(SESSION_KEY + pid);
    set({
      replaying: false, events: [], sessionId: null, runId: null,
      status: "空闲", stream: "none", armed: true, unread: 0,
    });
    loadToolEffects(pid);
  },

  applyEvent: (ev) => {
    if (ev.type === "RUN_END") {
      // 终态事件携带最终状态（全集见 backend/app/modules/agent/models.py:43）：
      // WAIT_APPROVAL = 挂起（D263 可在审批卡回传，也可中断）；ERROR = run 抛异常
      // （tasks.py:81/:92）——崩掉的 run 不许洗回绿色「空闲」，如实上屏「出错」；
      // DONE（runner.py:53）/ CANCELLED（routes.py:131 中断后回到可操作态）及
      // 未知值 → 空闲。三个终态都清 runId：run 已终态，没东西可中断。
      gen.st += 1;
      const st = String((ev.payload as { status?: string }).status ?? "");
      if (st === "WAIT_APPROVAL") {
        set({ status: "等待审批" });
      } else {
        gen.run += 1;
        set({ status: st === "ERROR" ? "出错" : "空闲", runId: null });
      }
      // RUN_END 是状态信号：EventCard 对它 return null，所以它既不上屏也不计未读。
      return;
    }
    if (ev.type === "APPROVAL_REQ") {
      gen.st += 1;
      set({ status: "等待审批" });
      // D263：刷新/重连后只有事件回放能重建「这是哪一轮」，run_id 随审批卡落库。
      // 没有它，未决审批卡的按钮只能恒灰——「重开会话依旧可操作」就是空话。
      const rid = String((ev.payload as { run_id?: string }).run_id ?? "");
      if (rid) set({ runId: rid });
    }
    if (get().events.some((e) => e.seq === ev.seq)) return; // 重连重放不许画双份
    // 面板藏着时新事件到达才计未读；开着看就等于在读。
    set((s) => ({ events: [...s.events, ev], unread: s.open ? s.unread : s.unread + 1 }));
  },

  send: async () => {
    const text = get().draft.trim();
    const projectId = get().projectId;
    if (!text || !projectId || isBusy(get())) return;
    const prev = get().status; // 调用时刻的快照：失败原样还回，不替用户编一个新状态
    const mySt = gen.st;
    const myRun = gen.run;
    const myInput = gen.input;
    try {
      let sid = get().sessionId;
      if (!sid) {
        const s = await apiPost<{ id: string }>("/agent/sessions", {
          project_id: projectId, model_id: get().modelId ?? undefined,
          thinking: get().thinking, mode: get().mode,
        });
        // 建会话期间按了「重新开始」（只有它能在这一刻 bump 世代）：这条消息属于已经
        // 被放弃的会话，认领它 = 认下一个不在屏上的会话 + 白开一条 SSE 流（流泄漏）。
        if (mySt !== gen.st) return;
        sid = s.id;
        set({ sessionId: sid });
        // D55 判据3：会话一建成就落盘——此刻起任何刷新都能按 sid 回放历史续命
        localStorage.setItem(SESSION_KEY + projectId, sid);
        streamRef?.close();
        streamRef = openAgentStream(sid, {
          onEvent: (ev) => get().applyEvent(ev),
          onOpen: () => set({ stream: "live" }),
          onDown: () => set({ stream: "down" }),
        });
        set({ stream: "connecting" });
      }
      set({ status: "运行中" });
      const r = await apiPost<{ run_id: string }>("/agent/sessions/" + sid + "/messages", { content: text });
      // 只有本轮仍未终态才认领 run_id：在途窗口里 run 已经 DONE，迟到的 id 会让中断钮在空闲会话上复活
      if (myRun === gen.run) set({ runId: r.run_id });
      // 只擦「我发出去的那一份」：窗口里用户新打的字留在屏上，否则一次慢发送会吃掉刚敲的半句话。
      // 比的是代数而不是 draft 本身——这里是发起时的快照，屏上可能已经被别人改过。
      if (myInput === gen.input) set({ draft: "" });
    } catch (e) {
      // 失败前是什么状态就回到什么；世代已动说明屏上状态是更晚的事实（挂起态尤其），不许还回快照——
      // 那会拆掉中断钮，把「等人工」的 run 洗成看着空闲。
      if (mySt === gen.st) set({ status: prev });
      void e;
    }
  },

  // 卡片操作回写（R149/D32）：拼可读前缀 + 调既有 POST messages——cards/ 侧只见这个回调。
  // 运行中不排队不吞点击：这里的忙判定与 send() 同口径。
  sendText: async (raw) => {
    const text = raw.trim();
    const s = get();
    if (!text || !s.projectId || isBusy(s)) return;
    if (!s.sessionId) {
      void message.warning("先开始会话再操作卡片");
      return;
    }
    const prev = s.status;
    const mySt = gen.st;
    const myRun = gen.run;
    try {
      set({ status: "运行中" });
      const r = await apiPost<{ run_id: string }>("/agent/sessions/" + s.sessionId + "/messages", { content: text });
      // 同 send()：本轮已终态则这个 id 属于一个已经结束的 run，认领它会让中断钮复活并按错 id 中断
      if (myRun === gen.run) set({ runId: r.run_id });
    } catch (e) {
      if (mySt === gen.st) set({ status: prev });
      void e;
    }
  },

  interrupt: async () => {
    const { sessionId, runId } = get();
    if (!sessionId || !runId) return;
    try {
      await apiPost("/agent/sessions/" + sessionId + "/interrupt", { run_id: runId }, { silent: true });
    } catch {
      /* 已结束 */
    }
  },

  /** D263：审批回传 → 后端落决策并异步续推；这里只负责发请求与在途态。
   *  先切「运行中」是为了让输入区与审批钮同时上锁：决策一落，后端已把 run 拉回 RUNNING。 */
  decideApproval: async (toolCallId, decision) => {
    const { runId, approving } = get();
    if (!runId || !toolCallId || approving) return;
    const prev = get().status;
    set({ approving: true, status: "运行中" });
    try {
      await apiPost("/agent/runs/" + runId + "/approval", { tool_call_id: toolCallId, decision });
    } catch {
      // 409 already_decided / run_not_waiting 等：回到原状态，让卡片自己按事件流翻面
      set({ status: prev });
    } finally {
      set({ approving: false });
    }
  },

  // ── 输入与参数 ──────────────────────────────────────────────────────────

  setDraft: (v) => { gen.input += 1; set({ draft: v }); },
  setMode: (v) => set({ mode: v }),
  setThinking: (v) => set({ thinking: v }),
  setModel: (v) => set({ modelId: v }),

  // ── 窗口 ────────────────────────────────────────────────────────────────

  openWindow: () => {
    set({ open: true, unread: 0 });
    // 窗常驻 DOM，配置页改了模型不会触发重挂载：开窗时补一次清单。
    get().refreshModels();
  },
  // 关闭 = 隐藏。会话、在跑的 run、SSE、草稿一律不动——这是这次改版的核心承诺。
  closeWindow: () => set({ open: false }),
  toggleWindow: () => (get().open ? get().closeWindow() : get().openWindow()),
  setInfoOpen: (v) => set({ infoOpen: v }),
  setGeo: (g) => {
    const next = { ...get().geo, ...g };
    set({ geo: next });
    writePersistedUi(GEO_KEY, null, next);
  },
  setBall: (g, save = true) => {
    const next = { ...get().ball, ...g };
    set({ ball: next });
    if (save) writePersistedUi(BALL_KEY, null, next);
  },
  seedDraft: (text) => {
    gen.input += 1;
    set({ draft: text, open: true, unread: 0 });
  },
}));

/** 忙判定唯一口径 = 中断钮出现判定：「等待审批」时 run 仍挂着，此时 POST messages 后端必回 409。 */
export function isRunning(s: Pick<PilotState, "status">): boolean {
  return s.status === "运行中" || s.status === "等待审批";
}

/** D55 判据3：回放历史时同样锁发送——历史没喂完就发送 = 消息插进半截时间线。
 *  「回放中」不是「运行中」：没在跑任何 run，中断钮（running 门）不认它。 */
export function isBusy(s: Pick<PilotState, "status" | "replaying">): boolean {
  return isRunning(s) || s.replaying;
}

/** 面板隐藏期间该不该在悬浮球上亮「运行中」——run 不会因为关窗而停。 */
export function ballState(s: Pick<PilotState, "status" | "open" | "unread">): string {
  if (s.open) return "open";
  if (s.status === "等待审批") return "approval";
  if (isRunning(s)) return "running";
  if (s.unread > 0) return "unread";
  return "idle";
}

// 工具效果映射（徽标口径唯一来源）：start() 与 D55 恢复回放共用，回放出的 TOOL_CALL
// 徽标必须和直播同一张表，否则同一事件在两条路上画出两种效果。
function loadToolEffects(pid: string) {
  void apiGet<{ items: { name: string; effect: "read" | "write" | "destructive" }[] }>(
    "/agent/tools?project_id=" + encodeURIComponent(pid))
    .then((r) => {
      const m: EffectMap = {};
      for (const t of r.items) m[t.name] = t.effect;
      usePilot.setState({ effects: m });
    })
    .catch(() => usePilot.setState({ effects: {} }));
}

/** 测试隔离用：合上「只拉一次」的闸门并把整个宿主清回初值（含关流）。 */
export function resetPilot(): void {
  streamRef?.close();
  streamRef = null;
  bootstrapped = false;
  restoringFor = null;
  gen.st += 1;
  gen.run += 1;
  usePilot.setState({
    projects: [], projectId: null, models: [], modelsFailed: false, modelId: null,
    mode: "PLAN", thinking: "medium", armed: false, sessionId: null, runId: null,
    status: "未开始", stream: "none", events: [], effects: {}, draft: "",
    approving: false, replaying: false, open: false, infoOpen: false, unread: 0,
    ball: { ...DEFAULT_BALL },
  });
}
