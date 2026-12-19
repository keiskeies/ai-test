// 接口测试首页只读聚合（Phase 2.1 / 差距 G14）。
// 后端 app/modules/api_test/home_services.py 为准：口径词表（_COUNT_NOTES、失败率分母）
// 的真源在后端出参里（*_note / fail_rate.note），前端不重抄、只把收到的原文摆上页面。
//
// 进门位 api:def:read（缺位整页 403，由页面在页内 can() 挡住不打请求）；
// 内容位缺位时后端回「空 + 点名」不 403（state.ok=false + detail），所以这里 silent。
// days 的范围来自后端 HomeIn（ge=1, le=90，默认 7）：页面档位 1/7/30/90 与这条约束对齐。
import { get } from "./client";

export interface HomeSectionState {
  ok: boolean;
  reason?: string | null;   // 稳定码：no_perm
  detail?: string | null;   // 人话说明（点名缺哪一位）
}

export interface HomeRecentItem {
  kind: string;             // "api_definition"（词表 = run_record.subject_type 既有值）
  id: string;
  name: string;
  method: string;
  path: string;
  updated_at: string | null;
}

export interface HomeRecentBlock {
  state: HomeSectionState;
  items: HomeRecentItem[];
  // total 按窗口内全量报、items 裁到后端 _RECENT_LIMIT=50 —— 页脚必须说明裁切，不拿 50 冒充实数。
  total: number;
  days: number;
}

export interface HomeFailRateBlock {
  state: HomeSectionState;
  window_days: number;
  // 三格全 None = 「本窗没有可计的运行」——None 不是 0：页面画「—」，不画 0%。
  failed: number | null;
  total: number | null;
  rate: number | null;
  note: string;
}

export interface HomeScheduleItem {
  id: string;
  name: string;
  subject_type: string;
  cron: string;
  enabled: boolean;
  /** 最近一次触发回执；null = 库里就没记（与「跑了但没回执」在库里是同一件事，不编文案）。 */
  last_run: Record<string, unknown> | null;
}

export interface HomeScheduleBlock {
  state: HomeSectionState;
  /** 四类主体全部（含停用）。 */
  total: number;
  /** 其中 enabled=1 —— 首页这一段要的「已启用」，不叫「运行中」：Beat 每轮现算
   *  crontab，行本身没有 running 态。 */
  enabled: number;
  items: HomeScheduleItem[];
  note: string;
}

export interface HomeDeepEntityStats {
  state: HomeSectionState;
  total: number | null;
  executed: number | null;
  executed_rate: number | null;
  passed: number | null;
  pass_rate: number | null;
  runs_week: number | null;
  week_days: number;
  note: string;
}

export interface HomeDeepScheduleStats {
  state: HomeSectionState;
  total: number | null;
  enabled: number | null;
  disabled: number | null;
  runs_week: number | null;
  terminal: number | null;
  passed: number | null;
  pass_rate: number | null;
  week_days: number;
  note: string;
}

export interface HomeDeepStatusStat {
  status: string;
  count: number;
}

export interface HomeDeepProtocolStat {
  protocol: string;
  definitions: number;
  completed: number;
  covered: number | null;
  coverage_rate: number | null;
}

export interface HomeDeepOut {
  case_stats: HomeDeepEntityStats;
  scenario_stats: HomeDeepEntityStats;
  scenario_schedule: HomeDeepScheduleStats;
  definition_statuses: HomeDeepStatusStat[];
  definition_protocols: HomeDeepProtocolStat[];
  status_note: string;
  protocol_note: string;
}

export interface ApiHomeOut {
  state: HomeSectionState;      // counts 段（缺 api:case:read 时点名）
  definitions: number;
  cases: number | null;
  scenarios: number | null;
  // 同源登记（后端 _COUNT_NOTES 的出参副本）：必须原样上屏，不许前端另写一句。
  cases_note: string;
  definitions_note: string;
  scenarios_note: string;
  /** P1-10 仪表盘：接口定义完成度（complete ÷ 总数，分母 0 ⇒ null 画「—」）。 */
  completed?: number;
  completion_rate?: number | null;
  completion_note?: string;
  /** P1-10 仪表盘：用例覆盖率（有≥1 可见正常用例的定义 ÷ 定义总数）。
   *  缺 api:case:read 时 covered_definitions / coverage_rate 为 null（不画 0）。 */
  covered_definitions?: number | null;
  coverage_rate?: number | null;
  coverage_note?: string;
  recent: HomeRecentBlock;
  /**
   * D616：定时任务段。
   *
   * 【可选是刻意的】这一段是 D616 后加的，而 ApiHomeOut 是**手写**形状（api/schema.d.ts 是
   * gen:api 产物、禁跑），所以它可能与真实响应不同步。实测代价：apiHome.test.tsx 的旧夹具
   * 没有这个键，13 条用例全在 ApiHomeBody 里抛 "Cannot read properties of undefined
   * (reading 'enabled')" —— **一张新卡片能把整页打崩，这比少一张卡糟得多**。
   *
   * 标可选 + 页面兜底（apiHome.tsx 的「这段没有取到」分支）之后：缺这段只是少一张卡，
   * 其余五段照画。不要为了「让 tsc 闭嘴」把兜底删掉。
   */
  schedules?: HomeScheduleBlock;   // 可选是刻意的，理由见下方注释
  /** 0140：深度仪表盘（用例/场景执行统计、场景定时统计、状态/协议分布）。
   *  同样标可选是刻意的：老响应/老夹具没有这一键 → 页面画「这一段没有取到」，不崩整页
   *  （与 schedules 同一条兼容纪律）。 */
  deep?: HomeDeepOut;
  fail_rate: HomeFailRateBlock;
}

function qs(q: Record<string, unknown>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === "") continue;
    sp.append(k, String(v));
  }
  const s = sp.toString();
  return s ? "?" + s : "";
}

export const apiHomeApi = {
  home: (projectId: string, days: number, versionId?: string | null) =>
    get<ApiHomeOut>("/api-home" + qs({ project_id: projectId, days, version_id: versionId }), { silent: true }),
};
