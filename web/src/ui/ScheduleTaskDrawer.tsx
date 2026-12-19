// 定时任务抽屉（D598 抽出共用）：定时任务管理页（pages/schedules.tsx）与压测用例页
// （pages/performanceCases.tsx，后续台账 C 的 D563 计划侧同形）共用这一份。
//
// 为什么抽出来：台账 E 的 D598 要求「压测用例行内定时任务入口……与台账 C 的 D563
// （计划行内定时）同一形状，共用抽屉」。原先这份抽屉连同词表/cron 正反手/候选名单全写在
// schedules.tsx 里（页体私有），压测用例页够不着；复制一份就是两套真相（改一处漏一处）。
// 抽出后：词表、正反手、表单、提交、422 原话回显只此一份。候选名单两种供法：
//   ① 页体供候选（schedules.tsx：六份名单页体拉一次、主体列与抽屉共用——「场景列表全程
//      只请求一次」钉在 schedules.test.tsx，抽屉自己绝不拉）；
//   ② 锁定主体自拉单份（D598：压测用例/计划行内入口，主体类型与对象定死）。
//
// 命门口径（从 schedules.tsx 原样搬出，一个字没改）：
// ① cron 合法性的唯一裁判是后端（5 段式否则 422、crontab 原话进 message）——前端**零校验**、
//    不写正则、不引 cron-parser，只在 422 时把 message 原样回显成红字。
// ② [预览未来 5 次] 打 POST /schedule-tasks/next-5，发的是抽屉里**未落库的草稿** cron；
//    返回 times 已带 +08:00（Shanghai 日历），一律 fmtTime 展示。
// ③ subject_type 白名单与后端 schedule/service.py 的 SUBJECT_TYPES 同尺；候选各查各的名单
//    （plan/plan_report 共用 /plans，subject_id 都是 plan_id）。
// ④ notify_channel_ids 候选来自 GET /notify-channels（平台级、不带 project_id）；该接口
//    加载失败（含 403）时多选框降级成只读提示（只有 403 才许喊「权限」），**绝不把列表里
//    的 id 编成渠道名**。
// ⑤ 「计划」三选（每天/每周/自定义 cron）：反解 parsePlan 只把选择器能逐字重拼出来的规范
//    cron 落到每天/每周，其余一律落自定义原样可见；将写入的串永远同屏。
import { useEffect, useMemo, useState } from "react";
import { Alert, Button, Checkbox, Input, Radio, Select, Space, Switch, Typography, message } from "antd";
import DrawerShell from "./DrawerShell";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { get, patch, post, ApiErr } from "../api/client";
import { syncApi } from "../api/apiSync";
import { analysisApi } from "../api/analysis";
import type { Page } from "../api/api";
import type { Option } from "../shared/listToolbar/ListToolbar";
import { fmtTime } from "../shared/timefmt";

// ── 本地类型（字段 = schemas.py TaskOut / TaskCreateIn / Next5Out，一个不许多一个不许少）──

export interface TaskRow {
  id: string;
  project_id: string;
  name: string;
  subject_type: string;
  subject_id: string;
  cron: string;
  env_id: string | null;
  enabled: number;
  notify_channel_ids: string[];
  last_run: Record<string, unknown> | null;
  consecutive_failures: number;
  created_at: string | null;
  updated_at: string | null;
}

/** POST /schedule-tasks 的 body = TaskCreateIn（PATCH 复用同形状，TaskUpdateIn 全可选）。 */
export interface TaskCreateBody {
  project_id: string;
  name: string;
  subject_type: string;
  subject_id: string;
  cron: string;
  env_id: string | null;
  enabled: number;
  notify_channel_ids: string[];
}

export interface Next5Out {
  cron: string;
  times: string[]; // 5 个严格递增 ISO 串，带 +08:00 偏移（后端 Shanghai 日历）
}

// D226：主体类型（后端 SUBJECT_TYPES 同尺）。D229 增 plan_report（定时生成计划报告 =
// 报告订阅：到点出快照并推任务绑定的通知渠道）。D366 增 perf_case（定时跑压测）。
// D345 增 openapi_sync（OpenAPI 在线同步源到点拉取，走 api_test 的 openapi_sync_run 引擎）。
// D390 增 retention_cleanup（到点按项目做保留期清理＝MS CLEAN_UP_REPORT；subject_id 哨兵存
// project_id，全项目维护、无任务级对象/环境）。
// 可绑任务级环境的主体 = scenario / perf_case / ui_case（与后端 _check_env_binding 同尺，
// 见 SUBJECT_CAN_BIND_ENV）；plan / plan_report / openapi_sync / retention_cleanup 不绑，
// 切过去时抽屉隐藏环境框并把 env_id 提交为 null（后端复核）。
const SUBJECT_OPTIONS = [
  { value: "scenario", label: "场景（scenario）" },
  { value: "plan", label: "测试计划（plan）" },
  { value: "plan_report", label: "计划报告（plan_report）" },
  { value: "perf_case", label: "性能（perf_case）" },
  // MeterSphere 复刻 W1：UI 用例定时执行（后端 schedule SUBJECT_TYPES 同步加了 ui_case）。
  { value: "ui_case", label: "UI 用例（ui_case）" },
  // 2026-12：UI 场景定时执行（后端 schedule SUBJECT_TYPES 同步加了 ui_scenario）。
  { value: "ui_scenario", label: "UI 场景（ui_scenario）" },
  { value: "openapi_sync", label: "OpenAPI同步（openapi_sync）" },
  { value: "retention_cleanup", label: "保留期清理（retention_cleanup）" },
  // G30（W2 dev-report）：企业邮件报告（到点把某报表定义发成邮件；subject_id 即报表定义 id）。
  { value: "report_email", label: "企业邮件报告（report_email）" },
];
const SUBJECT_LABEL: Record<string, string> = {
  scenario: "场景", plan: "测试计划", plan_report: "计划报告", perf_case: "性能",
  ui_case: "UI 用例", ui_scenario: "UI 场景", openapi_sync: "OpenAPI同步", retention_cleanup: "保留期清理",
  report_email: "企业邮件报告",
};
// 可绑任务级环境的主体（与后端 schedule/service.py 的 _check_env_binding 同尺）：
// 后端只拦 plan/plan_report/openapi_sync/retention_cleanup 四类（422），其余主体都可绑。
// 之前前端写死「只有 scenario」，与后端不同尺——ui_case/perf_case 定时执行其实读 env_id。
// MeterSphere 复刻 W1：改成显式排除集，前后端同尺。
const SUBJECT_CAN_BIND_ENV = new Set(["scenario", "perf_case", "ui_case", "ui_scenario"]);

/** 高级搜索的候选值：主体类型复用页面同一份 SUBJECT_OPTIONS（不另抄一份词表）。 */
export const SCHEDULE_FILTER_OPTIONS: Record<string, Option[]> = {
  subject_type: SUBJECT_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
};
/** 计划类主体（候选都来自 /plans）：plan 与 plan_report 的 subject_id 都是 plan_id。 */
export const isPlanSubject = (v: string): boolean => v === "plan" || v === "plan_report";

const enc = encodeURIComponent;

// ── 小件 ─────────────────────────────────────────────────────────────────────

/** 后端/网络原话直出块（422 的 message、预览的错误都走这里，不翻译不精简）。 */
export function EchoBlock({ text, testid }: { text: string; testid?: string }) {
  return (
    <pre data-testid={testid} style={{ whiteSpace: "pre-wrap", wordBreak: "break-all",
      background: "var(--tp-bg-layout)", padding: 12, borderRadius: "var(--tp-radius-lg)", margin: 0 }}>{text}</pre>
  );
}

/**
 * cron 人话化：只说后端 cron.py 那把尺（5 段 + celery crontab 关键字映射）能确定的话。
 * celery 口径（backend/.venv 实测，crontab(minute/hour/day_of_month/month_of_year/day_of_week)）：
 * 周字段 0=周日…6=周六（7 直接 422）；分钟段的步进写法展开为「0 起步长 N」。
 * 说不准的一律返回 null → 调用方原样显示 raw 串——友好但错的句子比生码更骗人
 * （例：日/周同时限定的 OR 语义、月限定、分字段带列表）。
 */
export function humanizeCron(cron: string): string | null {
  const seg = cron.trim().split(/\s+/);
  if (seg.length !== 5) return null;
  const [min, hour, dom, mon, dow] = seg;
  const INT = /^\d{1,2}$/;
  const minN = INT.test(min) && Number(min) < 60 ? Number(min) : null;
  const hourN = INT.test(hour) && Number(hour) < 24 ? Number(hour) : null;
  const clock = (h: number, m: number) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  const step = /^\*\/(\d{1,2})$/.exec(min);
  // 每 N 分钟（*/N * * * *）——「每 N 分钟」只在 N 整除 60 时是真话：celery 分钟步进集是
  // {0,N,2N…}∩[0,59] 且每小时归零，*/45 实算 00:00→00:45→01:00（45 分后接 15 分）、
  // */7 尾部 59→00:00 只有 1 分——repo venv 实算均匀间隔 ⇔ N | 60，其余一律 raw 兜底。
  if (step && hour === "*" && dom === "*" && mon === "*" && dow === "*") {
    const n = Number(step[1]);
    return n >= 1 && 60 % n === 0 ? `每 ${step[1]} 分钟` : null;
  }
  if (minN === null || hourN === null) return null; // 以下三类都要求「分 时」是确定时刻
  const DOW = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const day = clock(hourN, minN);
  if (dom === "*" && mon === "*" && dow === "*") return `每天 ${day}`;
  // 周限定：数字/逗号列表/a-b 区间（各自展开后 ≤0-6，与 celery 的 422 闸同尺）
  if (dom === "*" && mon === "*" && dow !== "*") {
    const days: number[] = [];
    for (const p of dow.split(",")) {
      const rg = /^(\d)-(\d)$/.exec(p);
      if (rg) {
        const a = Number(rg[1]);
        const b = Number(rg[2]);
        if (a > b || b > 6) return null;
        for (let i = a; i <= b; i += 1) days.push(i);
      } else {
        if (!/^\d$/.test(p) || Number(p) > 6) return null;
        days.push(Number(p));
      }
    }
    const uniq = [...new Set(days)].sort((a, b) => a - b);
    return "每" + uniq.map((d) => DOW[d]).join("、") + " " + day;
  }
  // 月内日限定（分/时/日/月/周 的「日」，与 celery day_of_month 同位）
  if (dow === "*" && mon === "*" && INT.test(dom) && Number(dom) >= 1 && Number(dom) <= 31) {
    return `每月 ${dom} 日 ${day}`;
  }
  return null;
}

// ── 计划三选（§11.4.17 D76 尾账）：选择器 ⇄ cron 的正反手 ──────────────────────
//
// 口径（和 humanizeCron 互为正反手，round-trip 钉在 schedules.test.tsx）：
// ① 每天/每周两态各自拼出**唯一规范串**：分 时不带前导零（`0 2 * * *`）、星期列表
//    去重升序逗号连（`0 2 * * 1,3`）；周字段沿用 celery 尺 0=周日…6=周六。
// ② 反解（parsePlan）比 humanizeCron **更严一档**：weekly 只认选择器自己能拼回的
//    规范形状（单个 0-6 数字、升序、无重复、无区间）。`0 2 * * 1-5` 虽然能被
//    humanizeCron 翻成「每周一…周五 02:00」，但选择器把它变成 1,2,3,4,5 就改了
//    落库原文——宁可落自定义让用户直面 raw 串，不做「看着能编辑、一保存就改写
//    调度原文」的假门。分/时接受前导零（`05 02 * * *` 与 `5 2 * * *` 同刻度），
//    保存时统一成无零规范串（调度语义不变，celery 两种写法同解）。
// ③ 切态不动其它态的值：三态各存各的，自定义 raw 串永远在输入框里原样可见——
//    没有用户看不见的隐藏状态（假数据的反面）。

export type PlanMode = "daily" | "weekly" | "custom";

export type ParsedPlan =
  | { mode: "daily"; hour: number; minute: number }
  | { mode: "weekly"; days: number[]; hour: number; minute: number }
  | { mode: "custom"; cron: string };

/** 每天 → `分 时 * * *`（无零规范串，与 humanizeCron 的 clock 同语义）。 */
export function cronFromDaily(hour: number, minute: number): string {
  return `${minute} ${hour} * * *`;
}

/** 每周 → `分 时 * * d1,d2,…`（去重升序）；一天没选拼不出合法 cron，返回 null 由 UI 明说。 */
export function cronFromWeekly(days: number[], hour: number, minute: number): string | null {
  const uniq = [...new Set(days)].sort((a, b) => a - b);
  if (uniq.length === 0) return null;
  return `${minute} ${hour} * * ${uniq.join(",")}`;
}

/**
 * 反解：cron → 计划三选落点。落「每天/每周」的门槛见本节头部②——比 humanizeCron
 * 严格（只认选择器能逐字节重拼出来的规范串；区间/乱序/重复/前导零都落自定义），
 * 落不进就原样带 raw 回自定义。
 */
export function parsePlan(cron: string): ParsedPlan {
  const custom = { mode: "custom", cron } as const;
  const seg = cron.trim().split(/\s+/);
  if (seg.length !== 5) return custom;
  const [min, hour, dom, mon, dow] = seg;
  // 规范形态：0-59 / 0-23 的无前导零十进制（"05" 会被选择器重拼成 "5"，改原文即出局）
  const CANON = (s: string, max: number) => /^\d{1,2}$/.test(s) && Number(s) <= max && s === String(Number(s));
  if (!CANON(min, 59) || !CANON(hour, 23)) return custom;
  if (dom !== "*" || mon !== "*") return custom; // 日/月限定、日+周 OR——三选装不下
  const h = Number(hour);
  const m = Number(min);
  if (dow === "*") return { mode: "daily", hour: h, minute: m };
  const days: number[] = [];
  for (const p of dow.split(",")) {
    if (!/^\d$/.test(p) || Number(p) > 6) return custom; // 区间 a-b、步进都出局
    const d = Number(p);
    if (days.length > 0 && d <= days[days.length - 1]) return custom; // 乱序/重复：选择器拼不出原文
    days.push(d);
  }
  if (days.length === 0) return custom;
  return { mode: "weekly", days, hour: h, minute: m };
}

// 周选项：value 用 celery 周字段原值（0=周日…6=周六），顺序也按它排。
const DOW_NAMES = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const DOW_OPTIONS = DOW_NAMES.map((label, value) => ({ value, label }));
const HOUR_OPTIONS = Array.from({ length: 24 }, (_, i) => ({ value: i, label: String(i).padStart(2, "0") }));
const MINUTE_OPTIONS = Array.from({ length: 60 }, (_, i) => ({ value: i, label: String(i).padStart(2, "0") }));

/** 名单外 id 的截断显示（宁可生码，不留白、不编名）。 */
export function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) + "…" : id;
}

// ── 新建/编辑抽屉（计划三选：每天/每周/自定义 cron + 预览 + 挂渠道多选）────────

// Option 用 ListToolbar 导出的那一份（形状相同的本地声明会与 import 冲突，TS2440）。

export interface Cands { options: Option[]; error: string | null; is403?: boolean }

export interface LockedSubject {
  /** 主体类型（后端 SUBJECT_TYPES 之一）。 */
  type: string;
  /** 主体对象 id；缺省时取候选第一条（正常不会发生，行内入口必带对象）。 */
  subjectId?: string | null;
}

export interface ScheduleTaskDrawerProps {
  open: boolean;
  /** 非空 = 编辑既有任务；null = 新建。 */
  editing: TaskRow | null;
  projectId: string;
  /** 页体供候选的六份名单（schedules.tsx 用）；锁定主体形态可不传。 */
  scenarios?: Cands | null;
  plans?: Cands | null;
  perfCases?: Cands | null;
  uiCases?: Cands | null;
  syncSources?: Cands | null;
  reportDefs?: Cands | null;
  /** 非空 = 锁定主体（D598：从压测用例/计划行打开，类型与对象定死，候选自拉单份）。 */
  lockedSubject?: LockedSubject;
  onClose: () => void;
  onSaved: (row: TaskRow) => void;
}
/**
 * 定时任务新建/编辑抽屉。两种形态：
 * ① 页体供候选（schedules.tsx：六份名单页体拉一次、主体列与抽屉共用——「全程只请求一次」
 *    钉在 schedules.test.tsx，抽屉自己绝不拉）；
 * ② 锁定主体（D598：压测用例/计划行内入口，主体类型与对象定死，候选自拉单份）。
 * 提交口径两处完全一致：body = TaskCreateIn，422 原话回显。
 */
export default function ScheduleTaskDrawer({
  open, editing, projectId, scenarios, plans, perfCases, uiCases, syncSources, reportDefs,
  lockedSubject, onClose, onSaved,
}: ScheduleTaskDrawerProps) {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  const canWrite = can(perms, "schedule:task:create") || can(perms, "schedule:task:update");
  const [name, setName] = useState("");
  const [subjectType, setSubjectType] = useState("scenario");
  const [subjectId, setSubjectId] = useState<string | null>(null);
  const [envId, setEnvId] = useState<string | null>(null);
  // 计划三选（§11.4.17 D76 尾账）：三个槽位各自存值、切态互不覆盖——将写入的 cron
  // 由当前态实时推导并同屏展示（schedule-plan-derived），用户看不见的状态一概没有。
  const [planMode, setPlanMode] = useState<PlanMode>("daily");
  const [days, setDays] = useState<number[]>([]);
  const [hour, setHour] = useState(2);
  const [minute, setMinute] = useState(0);
  const [customCron, setCustomCron] = useState("");
  const [enabled, setEnabled] = useState(1);
  const [channelIds, setChannelIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [envs, setEnvs] = useState<Cands | null>(null);
  const [channels, setChannels] = useState<Cands | null>(null);
  // 锁定主体形态（D598）的自拉候选：仅 lockedSubject 且新建时用（编辑既有任务不换候选）。
  const [selfCands, setSelfCands] = useState<Cands | null>(null);
  // ui_scenario 候选：页体供候选形态（schedules.tsx）未接这张名单，抽屉按需自拉一份，
  // 仅当主体类型切到 ui_scenario 且非锁定形态时发起（不影响既有首开请求次数）。
  const [uiScenarioCands, setUiScenarioCands] = useState<Cands | null>(null);
  const [preview, setPreview] = useState<{ kind: "idle" | "times" | "error" | "hint"; text: string; times: string[] }>
    ({ kind: "idle", text: "", times: [] });

  const planCron = useMemo<string | null>(() => {
    if (planMode === "daily") return cronFromDaily(hour, minute);
    if (planMode === "weekly") return cronFromWeekly(days, hour, minute);
    return customCron;
  }, [planMode, days, hour, minute, customCron]);

  // 每次打开从当前行重置（新建 = 全空 + 界面明说的默认「每天 02:00」）。
  // 已有 cron 一律原样留在自定义槽（切到自定义就逐字可见），同时 parsePlan 决定落点。
  // 场景候选由页体提供（共用，见 props 注释）；环境/渠道仍随抽屉静默拉：
  // 失败不上抛 toast，只把错误原话留在对应控件位置。
  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? "");
    setSubjectType(editing?.subject_type ?? lockedSubject?.type ?? "scenario");
    setSubjectId(editing?.subject_id ?? lockedSubject?.subjectId ?? null);
    setEnvId(editing?.env_id ?? null);
    const src = editing?.cron ?? "";
    setCustomCron(src);
    if (!editing) {
      // 新建：默认「每天 02:00」——这是界面当场显示出来的默认（derived 行同屏可见），
      // 不是藏在状态里的 0 0 * * *。
      setPlanMode("daily"); setDays([]); setHour(2); setMinute(0);
    } else {
      const p = parsePlan(src);
      if (p.mode === "daily") { setPlanMode("daily"); setDays([]); setHour(p.hour); setMinute(p.minute); }
      else if (p.mode === "weekly") { setPlanMode("weekly"); setDays(p.days); setHour(p.hour); setMinute(p.minute); }
      else { setPlanMode("custom"); setDays([]); setHour(2); setMinute(0); }
    }
    setEnabled(editing?.enabled ?? 1);
    setChannelIds(editing?.notify_channel_ids ?? []);
    setSaveErr(null);
    setPreview({ kind: "idle", text: "", times: [] });
    setEnvs(null); setChannels(null); setSelfCands(null);
    void (async () => {
      try {
        const r = await get<Page<{ id: string; name: string }>>(
          "/envs?" + new URLSearchParams({ project_id: projectId, size: "200" }), { silent: true });
        setEnvs({ options: r.items.map((s) => ({ value: s.id, label: s.name })), error: null });
      } catch (e) {
        setEnvs({ options: [], error: e instanceof ApiErr ? e.message : "环境列表加载失败" });
      }
    })();
    void (async () => {
      try {
        // 渠道是平台级配置：不带 project_id（notifyChannels.tsx 同款口径）
        const r = await get<Page<{ id: string; name: string }>>("/notify-channels?size=200", { silent: true });
        setChannels({ options: r.items.map((s) => ({ value: s.id, label: s.name })), error: null });
      } catch (e) {
        // 一切失败都降级只读提示，但只有 403（ApiErr.status）才配诊断成「权限」；
        // 已挂的 id 原样留形不编名
        setChannels({
          options: [],
          error: e instanceof ApiErr ? e.message : "渠道列表加载失败",
          is403: e instanceof ApiErr && e.status === 403,
        });
      }
    })();
    // 锁定主体形态（D598）：自拉单份候选。页体供候选形态不进这条分支。
    if (lockedSubject && !editing) {
      void (async () => {
        const c = await fetchLockedCands(lockedSubject.type, projectId);
        setSelfCands(c);
        // 行内入口没带 subjectId（理论上不会）：候选里第一条顶上，让用户看见名字。
        if (!lockedSubject.subjectId && c.options.length > 0) setSubjectId(String(c.options[0].value));
      })();
    }
    // lockedSubject 是父组件内联对象（每渲染新引用）：依赖用 .type/.subjectId 值比较，
    // 整对象进依赖会每次渲染都重拉候选（effect 死循环风险）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing, projectId, lockedSubject?.type, lockedSubject?.subjectId]);

  /** 预览：POST /schedule-tasks/next-5，body 是当前草稿 cron（保存前就能算）。 */
  async function previewNext5(): Promise<void> {
    const c = (planCron ?? "").trim();
    if (!c) { setPreview({ kind: "hint", text: "cron 为空，未发起预览——合法性只有后端能裁，前端不猜。", times: [] }); return; }
    try {
      const out = await post<Next5Out>("/schedule-tasks/next-5", { project_id: projectId, cron: c }, { silent: true });
      setPreview({ kind: "times", text: "", times: out.times });
    } catch (e) {
      // 422 的 crontab 原话原样回显（前端不许自己先拦一套）
      setPreview({ kind: "error", text: e instanceof ApiErr ? e.message : "预览请求失败", times: [] });
    }
  }

  useEffect(() => {
    if (!open || lockedSubject || subjectType !== "ui_scenario") return;
    setUiScenarioCands(null);
    void (async () => {
      try {
        const r = await get<Page<{ id: string; name: string }>>(
          "/ui-scenarios?" + new URLSearchParams({ project_id: projectId, include_recycled: "false" }),
          { silent: true });
        setUiScenarioCands({ options: r.items.map((s) => ({ value: s.id, label: s.name })), error: null });
      } catch (e) {
        setUiScenarioCands({ options: [], error: e instanceof ApiErr ? e.message : "UI 场景列表加载失败" });
      }
    })();
  }, [open, lockedSubject, subjectType, projectId]);

  // D390：retention_cleanup 无任务级对象/环境——subject_id 存项目哨兵（projectId），env 恒空。
  // 用 isRet 特判候选选择器与 submit 哨兵；不碰 cands 三元链（那条链 null=加载中，误用成
  // retention 分支会让对象框永久转圈）。projectId 是抽屉既有作用域值，哨兵永非空。
  const isRet = subjectType === "retention_cleanup";

  async function submit(): Promise<void> {
    const effSubjectId = isRet ? projectId : subjectId;
    if (!name.trim() || !effSubjectId) {
      message.warning(isRet ? "任务名称必填" : `任务名称与${SUBJECT_LABEL[subjectType]}必填`);
      return;
    }
    if (planCron === null) { message.warning("每周计划至少勾选一个星期"); return; }
    setBusy(true);
    setSaveErr(null);
    const body: TaskCreateBody = {
      project_id: projectId,
      name: name.trim(),
      subject_type: subjectType,
      subject_id: effSubjectId,
      cron: planCron,
      // 环境绑定与后端 _check_env_binding 同尺：只拦 plan/plan_report/openapi_sync/
      // retention_cleanup 四类（它们没有任务级环境或语义不同），其余主体（scenario/
      // perf_case/ui_case）都可绑。MeterSphere 复刻 W1：ui_case 定时执行读 env_id。
      env_id: SUBJECT_CAN_BIND_ENV.has(subjectType) ? envId : null,
      enabled,
      notify_channel_ids: channelIds,
    };
    try {
      if (editing) {
        onSaved(await patch<TaskRow>("/schedule-tasks/" + enc(editing.id), body));
        message.success("已保存");
      } else {
        onSaved(await post<TaskRow>("/schedule-tasks", body));
        message.success("定时任务已创建");
      }
      onClose();
    } catch (e) {
      // 422（cron 非 5 段 / crontab 拒 / subject_type 白名单外）——原话上屏，一个字不翻
      if (e instanceof ApiErr) setSaveErr(e.message);
    } finally { setBusy(false); }
  }

  // 候选按主体类型各走各的名单（三张表 id 空间互不相通，混一份就绑错对象）：
  // 计划类走 plans（D377 isPlanSubject 三份同尺）；性能走 perfCases（D366）；
  // OpenAPI 同步源走 syncSources（D345）；其余（scenario）走 scenarios。
  // G30（W2 dev-report）：企业邮件报告的 subject_id 是报表定义 id，候选走 reportDefs
  // （/analysis/report-definitions），与场景/计划/性能/同步源的 id 空间互不相通。
  // 锁定主体形态（D598）走自拉的单份；页体供候选形态走上面六份。
  const locked = lockedSubject != null && !editing;
  const cands = locked ? selfCands
    : isPlanSubject(subjectType) ? plans
    : subjectType === "perf_case" ? perfCases
    : subjectType === "ui_case" ? uiCases
    : subjectType === "ui_scenario" ? uiScenarioCands
    : subjectType === "openapi_sync" ? syncSources
    : subjectType === "report_email" ? reportDefs
    : scenarios;

  return (
    <DrawerShell open={open} onClose={onClose}
      title={editing ? `定时任务：${editing.name}` : "新建定时任务"}
      extra={(
        canWrite && (
          <Button type="primary" loading={busy} data-testid="schedule-save" onClick={() => void submit()}>
            保存
          </Button>
        )
      )}>
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        <div>
          <Typography.Text strong>名称</Typography.Text>
          <Input data-testid="schedule-field-name" maxLength={200} value={name} autoFocus
            placeholder="如「夜间回归」" onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>主体类型</Typography.Text>
          {locked ? (
            // 锁定主体（D598 行内入口）：类型定死，只读文本——用户在这一页不该切到别的主体。
            <div data-testid="schedule-field-subject_type-locked">
              <Typography.Text>{SUBJECT_LABEL[subjectType] ?? subjectType}</Typography.Text>
            </div>
          ) : (
            <Select style={{ width: "100%" }} value={subjectType} options={SUBJECT_OPTIONS}
              data-testid="schedule-field-subject_type"
              onChange={(v) => {
                // 换主体 = 换一份候选：旧的 subject_id 属于另一张表，必须清掉（留着就是
                // 一条指向不存在对象的关联）；计划类主体不绑环境，切过去连带把 env 清空。
                setSubjectType(v);
                setSubjectId(null);
                if (!SUBJECT_CAN_BIND_ENV.has(v)) setEnvId(null);
              }} />
          )}
        </div>
        <div>
          <Typography.Text strong>{SUBJECT_LABEL[subjectType]}</Typography.Text>
          {isRet ? (
            <Typography.Text data-testid="schedule-subject-retention-note" type="secondary">
              保留期清理作用于整个项目，无任务级对象/环境（subject_id 哨兵存 project_id）
            </Typography.Text>
          ) : locked ? (
            // 锁定对象（D598）：只读显示对象名——名单里没有就截断 id（不编名）。
            <div data-testid="schedule-field-subject_id-locked">
              <Typography.Text>
                {selfCands?.options.find((o) => String(o.value) === subjectId)?.label
                  ?? (subjectId ? shortId(subjectId) : "—")}
              </Typography.Text>
            </div>
          ) : cands?.error ? (
            <EchoBlock text={`${SUBJECT_LABEL[subjectType]}列表加载失败：` + cands.error}
              testid="schedule-subjects-error" />
          ) : (
            <Select showSearch style={{ width: "100%" }} value={subjectId}
              placeholder={"选择" + SUBJECT_LABEL[subjectType]}
              data-testid="schedule-field-subject_id" optionFilterProp="label"
              loading={cands === null} options={cands?.options ?? []}
              onChange={(v) => setSubjectId(v)} />
          )}
        </div>
        {SUBJECT_CAN_BIND_ENV.has(subjectType) && (
          <div>
            <Typography.Text strong>环境（可选）</Typography.Text>
            <Select allowClear style={{ width: "100%" }} value={envId} placeholder={envs ? "不绑定环境" : "加载中…"}
              data-testid="schedule-field-env_id" loading={envs === null} options={envs?.options ?? []}
              onChange={(v) => setEnvId(v ?? null)} />
            {editing && (
              <Typography.Text className="tp-text-sm" type="secondary">
                后端 PATCH 把 env_id=null 视为「未改动」——清空再保存不会解绑环境，换环境请直接选另一个。
              </Typography.Text>
            )}
          </div>
        )}
        <div>
          <Typography.Text strong>计划</Typography.Text>
          <Radio.Group data-testid="schedule-plan-mode" style={{ display: "block", marginTop: 4 }}
            value={planMode} onChange={(e) => setPlanMode(e.target.value as PlanMode)}>
            <Radio value="daily">每天</Radio>
            <Radio value="weekly">每周</Radio>
            <Radio value="custom">自定义 cron</Radio>
          </Radio.Group>
          {planMode === "daily" && (
            <Space size={6} style={{ marginTop: 6 }} data-testid="schedule-plan-daily">
              <span>时刻</span>
              <Select data-testid="schedule-plan-hour" style={{ width: 72 }} value={hour} virtual={false}
                options={HOUR_OPTIONS} onChange={(v) => setHour(v)} />
              <span>:</span>
              <Select data-testid="schedule-plan-minute" style={{ width: 72 }} value={minute} virtual={false}
                options={MINUTE_OPTIONS} onChange={(v) => setMinute(v)} />
            </Space>
          )}
          {planMode === "weekly" && (
            <div data-testid="schedule-plan-weekly" style={{ marginTop: 6 }}>
              <Checkbox.Group data-testid="schedule-plan-days" options={DOW_OPTIONS} value={days}
                onChange={(v) => setDays(v as number[])} style={{ rowGap: 6, display: "flex", flexWrap: "wrap" }} />
              <Space size={6} style={{ marginTop: 6, display: "flex" }}>
                <span>时刻</span>
                <Select data-testid="schedule-plan-hour" style={{ width: 72 }} value={hour} virtual={false}
                  options={HOUR_OPTIONS} onChange={(v) => setHour(v)} />
                <span>:</span>
                <Select data-testid="schedule-plan-minute" style={{ width: 72 }} value={minute} virtual={false}
                  options={MINUTE_OPTIONS} onChange={(v) => setMinute(v)} />
              </Space>
              {planCron === null && (
                <Typography.Text className="tp-text-sm" type="danger" style={{ display: "block", marginTop: 4 }}
                  data-testid="schedule-plan-empty">至少勾选一个星期，否则拼不出 cron。</Typography.Text>
              )}
            </div>
          )}
          {planMode === "custom" && (
            <div data-testid="schedule-plan-custom" style={{ marginTop: 6 }}>
              <Input data-testid="schedule-field-cron" value={customCron} placeholder="0 2 * * *"
                onChange={(e) => setCustomCron(e.target.value)} />
              <Typography.Text className="tp-text-sm" type="secondary" style={{ display: "block", marginTop: 4 }}>
                前端不校验 cron——合法与否唯一裁判是后端，非法会 422 并把原话回显在这里。
              </Typography.Text>
            </div>
          )}
          {/* 将写入的 cron 永远同屏：三态只是拼串的外壳，落库串本身不许藏在用户看不见处。
              空态分两种说清：每周态是「没勾星期拼不出」，自定义态是「框还空着」——
              合成一个空白是在用户问「我到底会存什么」时装没看见。 */}
          <Typography.Text className="tp-text-sm" data-testid="schedule-plan-derived" code style={{ display: "block", marginTop: 6 }}>
            将写入：{planCron === null ? "（未拼出：星期一天没勾）" : planCron === "" ? "（未填 cron）" : planCron}
          </Typography.Text>
        </div>
        <Space>
          <Button data-testid="schedule-preview-btn" onClick={() => void previewNext5()}>预览未来 5 次</Button>
          <Typography.Text className="tp-text-sm" type="secondary">按当前输入（未保存的草稿）计算</Typography.Text>
        </Space>
        {preview.kind !== "idle" && (
          <div data-testid="schedule-preview-out">
            {preview.kind === "hint" && (
              <Typography.Text type="secondary" data-testid="schedule-preview-hint">{preview.text}</Typography.Text>
            )}
            {preview.kind === "error" && <EchoBlock text={preview.text} testid="schedule-preview-error" />}
            {preview.kind === "times" && (
              <ol style={{ margin: 0, paddingLeft: 20 }}>
                {preview.times.map((t) => (
                  <li key={t} data-testid="schedule-preview-time">{fmtTime(t) ?? t}</li>
                ))}
              </ol>
            )}
          </div>
        )}
        <div>
          <Typography.Text strong>通知渠道（可选，执行结果发到这里）</Typography.Text>
          {channels === null ? (
            <Select mode="multiple" disabled style={{ width: "100%" }} value={channelIds} placeholder="加载中…" />
          ) : channels.error ? (
            // 加载失败降级：只读提示 + 已挂 id 原样留形——绝不把 id 编成渠道名。
            // WHY: catch 收的是 403/500/超时/断网一切失败，只有 ApiErr.status=403
            // 才配喊「权限」，否则一句诊断把五种病都赖在权限头上。
            <div data-testid="schedule-channels-fallback">
              <Alert type="warning" showIcon
                message={channels.is403 ? "无渠道读取权限，无法展示渠道名称" : "渠道列表加载失败，无法展示渠道名称"}
                description={channels.error} />
              <Typography.Text className="tp-text-sm" type="secondary">
                当前已挂渠道 ID：{channelIds.length ? channelIds.join("、") : "（无）"}（保存时原样保留，不做改动）
              </Typography.Text>
            </div>
          ) : (
            <Select mode="multiple" allowClear style={{ width: "100%" }} value={channelIds}
              data-testid="schedule-field-channels" placeholder="选择通知渠道"
              optionFilterProp="label" options={channels.options}
              onChange={(v) => setChannelIds(v as string[])} />
          )}
        </div>
        <Space>
          <Typography.Text strong>启用</Typography.Text>
          <Switch checked={enabled === 1} data-testid="schedule-field-enabled"
            onChange={(c) => setEnabled(c ? 1 : 0)} />
        </Space>
        {saveErr && (
          <Alert type="error" showIcon closable data-testid="schedule-save-error" message="后端拒绝（原话回显）"
            description={<EchoBlock text={saveErr} testid="schedule-save-error-text" />}
            onClose={() => setSaveErr(null)} />
        )}
      </Space>
    </DrawerShell>
  );
}

/** 锁定主体形态的候选自拉（D598）：各主体各查各的名单，口径与页体供候选形态逐字一致。 */
async function fetchLockedCands(type: string, projectId: string): Promise<Cands> {
  try {
    if (isPlanSubject(type)) {
      const r = await get<Page<{ id: string; name: string }>>(
        "/plans?" + new URLSearchParams({ project_id: projectId, size: "200" }), { silent: true });
      return { options: r.items.map((s) => ({ value: s.id, label: s.name })), error: null };
    }
    if (type === "perf_case") {
      const r = await get<Page<{ id: string; name: string }>>(
        "/performance-cases?" + new URLSearchParams({ project_id: projectId, size: "200" }), { silent: true });
      return { options: r.items.map((s) => ({ value: s.id, label: s.name })), error: null };
    }
    if (type === "ui_case") {
      const r = await get<Page<{ id: string; name: string }>>(
        "/ui-cases?" + new URLSearchParams({ project_id: projectId, size: "200" }), { silent: true });
      return { options: r.items.map((s) => ({ value: s.id, label: s.name })), error: null };
    }
    if (type === "ui_scenario") {
      const r = await get<Page<{ id: string; name: string }>>(
        "/ui-scenarios?" + new URLSearchParams({ project_id: projectId, include_recycled: "false" }),
        { silent: true });
      return { options: r.items.map((s) => ({ value: s.id, label: s.name })), error: null };
    }
    if (type === "openapi_sync") {
      const r = await syncApi.list(projectId, { silent: true });
      return { options: r.items.map((s) => ({ value: s.id, label: s.url })), error: null };
    }
    if (type === "report_email") {
      const r = await analysisApi.reportDefinitions(projectId, "all");
      return { options: r.items.map((s) => ({ value: s.id, label: s.name })), error: null };
    }
    const r = await get<Page<{ id: string; name: string }>>(
      "/scenarios?" + new URLSearchParams({ project_id: projectId, size: "200" }), { silent: true });
    return { options: r.items.map((s) => ({ value: s.id, label: s.name })), error: null };
  } catch (e) {
    return { options: [], error: e instanceof ApiErr ? e.message : "候选列表加载失败" };
  }
}
