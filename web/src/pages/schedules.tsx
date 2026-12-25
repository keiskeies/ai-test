// 定时任务管理（§11.4.17，1E 前端补记；后端 schedule/service.py + schemas.py 为准）。
//
// 本页四条命门口径（写错就是假门，逐条对后端）：
// ① cron 合法性的唯一裁判是后端（5 段式否则 422、crontab 原话进 message）——前端**零校验**、
//    不写正则、不引 cron-parser，只在 422 时把 message 原样回显成红字（§13 纪律 1）。
// ② [预览未来 5 次] 打 POST /schedule-tasks/next-5，发的是抽屉里**未落库的草稿** cron；
//    返回 times 已带 +08:00（Shanghai 日历，§3.4-6），一律 fmtTime 展示。
// ③ subject_type 三值（后端口径）：scenario 可绑任务级环境；plan 到点整批投递；
//    plan_report（D229）到点生成计划报告快照并推绑定渠道（= 报告订阅）。
//    候选各查各的名单（plan/plan_report 共用 /plans，subject_id 都是 plan_id）。
// ④ notify_channel_ids 候选来自 GET /notify-channels（平台级、不带 project_id）；
//    该接口加载失败（含 403）时多选框降级成只读提示（只有 403 才许喊「权限」），
//    **绝不把列表里的 id 编成渠道名**。
// ⑤ last_run 是 JSON 回执：fire 段 {ok/run_id/fired_at}；run 落终态后 notify 钩子把
//    run_final 段合并进同一字段（notify/hooks._merged_receipt）。成功/失败配色**只认
//    run_final.ok**——fire 顶层 ok 只是「投递成败」。没 run_final 分两句：有 run_id
//    （还在跑）画「执行结果未回」；没 run_id（未投递/投递失败——service.py 那两种回执
//    压根没建 run，投递失败的孤儿 run 当场删掉）画「未产生执行，不会回结果」，
//    绝不拿投递成败冒充执行结果，也不对没 run 的回执许诺「结果未回」。
//    D229：plan_report 回执有 report_id（没有 run_id）——画「已生成报告」+ 报告链接 +
//    计数 + 未推送原因，既不演「未产生执行」，也不演「结果未回」。
//    consecutive_failures 整数直出，缺 run_id 显示「—」。
// ⑥ 「计划」三选（每天/每周/自定义 cron，D76 尾账）：反解 parsePlan 只把**选择器能逐字
//    重拼出来的规范 cron**（humanizeCron 的逆运算、还更严一档）落到每天/每周，其余一律
//    落自定义原样可见；将写入的串永远同屏（见下方「计划三选」段的口径注释）。
// 权限位 schedule:task:{read,create,update,delete}；next-5 是 POST 但后端 perm 以 :read 结尾
// （读类动作，同 notifyChannels「测试发送」口径），所以 [预览] 按钮跟读权限走。
//
// 类型说明：gen:api 已重跑（2026-11-17），schema.d.ts 里 TaskOut/TaskCreateIn/Next5Out 真实
// 在场（grep -c "schedule-tasks" = 4）。本页仍用下面这份本地声明：字段与生成物逐字段一致，
// 且 schedules.test.tsx 从这里 import TaskRow——换引生成物是一次纯类型替换的重构，
// 归到「前端统一改用 components["schemas"]」那笔账，不在本批顺手混做。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Alert, Button, Modal, Select, Switch, Tag, Tooltip, Typography, message } from "antd";
import { DeleteOutlined, EditOutlined, FileTextOutlined, PlusOutlined, ReloadOutlined } from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import ListPanel from "../ui/ListPanel";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import type { RowOperatorItem } from "../ui/RowActions";
import { rowSelBatch } from "../ui/batchMenu";
import { SELECT_COL_WIDTH, useRowSelect } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import { useAuth } from "../auth/store";
import { analysisApi } from "../api/analysis";
import { can, patternsForProject } from "../auth/perms";
import { get, patch, post, ApiErr } from "../api/client";
import { syncApi } from "../api/apiSync";
import type { Page } from "../api/api";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import { useServerList } from "../shared/useServerList";
import { STATUSES } from "../shared/runVocab";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import {
  applyColumnPrefs, columnsScrollX, emptyFilter, isFilterEmpty,
  type ColumnChoice, type FilterDoc,
} from "../shared/listFilters";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { useNarrowLayout } from "../ui/useNarrowLayout";
// D598：新建/编辑抽屉抽到 ui/ScheduleTaskDrawer.tsx，与压测用例页（performanceCases）共用。
// 词表/cron 正反手/候选名单从组件 re-export——本页与 schedules.test.tsx 的引用一字不动，
// 搬移对本页是零行为变更。
import ScheduleTaskDrawer, {
  Cands, EchoBlock, SCHEDULE_FILTER_OPTIONS, cronFromDaily, cronFromWeekly,
  humanizeCron, isPlanSubject, parsePlan, shortId,
} from "../ui/ScheduleTaskDrawer";
// re-export：搬进组件的符号继续从本页出——schedules.test.tsx 从这里 import
// cronFromDaily/cronFromWeekly/humanizeCron/parsePlan/TaskRow，引用一字不改。
export {
  EchoBlock, SCHEDULE_FILTER_OPTIONS, ScheduleTaskDrawer, cronFromDaily,
  cronFromWeekly, humanizeCron, isPlanSubject, parsePlan, shortId,
};
export type { Cands };

// D240：列设置面板要露的列（key 与 columns 的 key 逐字一致；ops 是操作钮，不可隐藏）。
const SCHEDULE_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "名称" },
  { key: "subject", label: "主体" },
  { key: "cron", label: "调度" },
  { key: "enabled", label: "启用" },
  { key: "last_run", label: "最近结果" },
  { key: "consecutive_failures", label: "连续失败" },
];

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

/**
 * Ctrl+K ?q=<id> 直达的纯判断半边（与 uiElements.tsx 的高亮同一形状）：
 * id 在**已加载行**里才认（返回该 id 用于高亮），不在就返回 null——行真的不在
 * 加载集里（D47-b 页码制后：可能翻在其它页，也可能被服务端筛选挡在请求外）就
 * 老实什么都不标，绝不编一行出来。
 * target 为空同样返回 null。抽成纯函数：这段「哪条是用户搜的那条」的判断是
 * 落点体验的命门，纯测试能钉住它，不必赌组件渲染。
 */
export function pickDeepLinkHit<T extends { id: string }>(rows: T[], target: string | null): string | null {
  if (!target || rows.length === 0) return null;
  return rows.some((r) => r.id === target) ? target : null;
}

const enc = encodeURIComponent;
// MeterSphere 列表操作列形态（对应列表 operator-width 150px）与全站一致。
const SCHEDULE_OPS_WIDTH = 150;
/** D857：名称列是唯一的柔性列（不写 width，吃剩余宽）。定宽列合计 920 时它被挤到 36px
 *  （1024/1152 展开实测），所以给名称一个地板，并把它算进 scroll.x。
 *  全站名称类列表的地板是 180（FC/PERF/UI_CASE），本页名字短，且窄档还要再让两列；
 *  取 170 是 1024 展开 830 的紧口径：定宽和 580 + 勾选 72 + 170 = 822（留 8）。 */
const SCHEDULE_NAME_FLOOR = 170;

// ── 小件 ─────────────────────────────────────────────────────────────────────


/**
 * 最近结果列：last_run 是 JSON 回执，两段两种来历——
 * ① fire 段 {ok, run_id, fired_at}：ok 只说明**投递成败**，不是执行结果；
 * ② run_final 段：run 落终态后 notify 钩子合并进来的 {ok, status, finished_at, ...}
 *    （notify/hooks._merged_receipt）。
 * 配色只认 run_final.ok：fire 失败（未投递）与 run 还在跑都**没有** run_final，
 * 这句时按 run_id 分两种说：有 run_id 才配「执行结果未回」，没 run_id（未投递/
 * 投递失败压根没建 run）说「未产生执行，不会回结果」——回执里没有的语义一概不编，
 * 更不拿投递成败冒充执行结果。
 */
function LastRunCell({ lastRun, testid, subjectType }: {
  lastRun: TaskRow["last_run"]; testid: string; subjectType?: string;
}) {
  if (!lastRun) return <Typography.Text type="secondary">从未触发</Typography.Text>;
  const fired = typeof lastRun.fired_at === "string" ? fmtTime(lastRun.fired_at) : null;
  const runId = typeof lastRun.run_id === "string" && lastRun.run_id ? lastRun.run_id : null;
  // D229：plan_report 回执没有 run（不产生执行），但**产生了一份报告**——把它当
  // 「未产生执行，不会回结果」画就是在撒谎，所以单独一条真话：报告 id/名字/计数。
  const reportId = typeof lastRun.report_id === "string" && lastRun.report_id ? lastRun.report_id : null;
  const reportName = typeof lastRun.report_name === "string" && lastRun.report_name
    ? lastRun.report_name : null;
  const reportTotal = typeof lastRun.total === "number" ? lastRun.total : null;
  const reportPassed = typeof lastRun.passed === "number" ? lastRun.passed : null;
  const reportNotified = typeof lastRun.notified === "boolean" ? lastRun.notified : null;
  // D390：retention_cleanup 成功回执没有 run/run_final，只写 archived_runs/steps/artifacts
  // 三格（§1.3 前三格）；不读 archived_artifact_files（回执不带它，读了就是孤儿字段）。
  // archOk 读顶层 ok（成功清理的 ok 轴），archRuns/steps/arts 各带 typeof 守卫。
  const archOk = typeof lastRun.ok === "boolean" ? lastRun.ok : null;
  const archRuns = typeof lastRun.archived_runs === "number" ? lastRun.archived_runs : null;
  const archSteps = typeof lastRun.archived_steps === "number" ? lastRun.archived_steps : null;
  const archArts = typeof lastRun.archived_artifacts === "number" ? lastRun.archived_artifacts : null;
  const rf = lastRun.run_final;
  const final = rf !== null && typeof rf === "object" && !Array.isArray(rf)
    ? rf as Record<string, unknown> : null;
  const ok = typeof final?.ok === "boolean" ? final.ok : null;
  const status = typeof final?.status === "string" ? final.status : null;
  const finishedAt = typeof final?.finished_at === "string" ? fmtTime(final.finished_at) : null;
  const reason = typeof lastRun.reason === "string" ? lastRun.reason : null;
  // D163：run_final.reason / channels[].error 是后端真写进回执的（notify/hooks._handle：
  // 「未绑定通知渠道」/渠道不存在/发送失败原文）——终态分支以前零渲染等于把证据藏了。
  // 未知形状一律 typeof 守卫（同上），失败渠道只认 ok===false 的项。
  const finalReason = typeof final?.reason === "string" && final.reason ? final.reason : null;
  const failedChans = (final && Array.isArray(final.channels) ? final.channels : [])
    .filter((c): c is Record<string, unknown> =>
      c !== null && typeof c === "object" && !Array.isArray(c) && (c as Record<string, unknown>).ok === false);
  return (
    <div className="tp-text-sm" data-testid={testid}>
      {ok !== null ? (
        <div>
          <Tag color={ok ? "green" : "red"} data-testid="schedule-result-tag">
            {/* 措辞取 run 词表（runVocab STATUSES），颜色只由 ok 布尔决定；词表外状态画「通过/未通过」 */}
            {status && STATUSES[status] ? STATUSES[status].label : ok ? "通过" : "未通过"}
          </Tag>
          <div data-testid="schedule-last-run-time">{finishedAt ? "完成 " + finishedAt : "完成时间未知"}</div>
          {finalReason && (
            <div data-testid="schedule-final-reason"><Typography.Text type="secondary">{finalReason}</Typography.Text></div>
          )}
          {/* 失败渠道逐条上屏（形状镜像 notifyChannels LastSendCell 的 ✗/Tooltip）：
              成功项不渲染；name 缺失（渠道已删）画截断 id，绝不编名。 */}
          {failedChans.map((c, i) => {
            const label = typeof c.name === "string" && c.name ? c.name
              : typeof c.channel_id === "string" && c.channel_id ? shortId(c.channel_id) : "渠道";
            const err = typeof c.error === "string" && c.error ? c.error : "发送失败（无错误详情）";
            return (
              <div key={i} data-testid="schedule-channel-error">
                <Tooltip title={err}><Typography.Text type="danger">✗ {label}：{err}</Typography.Text></Tooltip>
              </div>
            );
          })}
        </div>
      ) : (
        <div>
          <div data-testid="schedule-last-run-time">{fired ?? "触发时间未知"}</div>
          {/* WHY: run 只在 run_id 存在时才存在（service.py 的未投递/投递失败回执没建 run，
              孤儿 run 还被当场删掉）——没 run 就不许许诺「结果未回」这种还在路上的话。
              D229：plan_report 回执有 report_id 而没有 run_id——那是「报告生成了」，
              既不许演成「未产生执行」，也不许演成「结果未回」。 */}
          <Typography.Text type="secondary">
            {runId ? "执行结果未回" : reportId ? "已生成报告"
              : subjectType === "retention_cleanup" && archOk === true && archRuns !== null
                ? "已归档 " + archRuns + " 条运行明细"
                  + (archSteps !== null ? "（步骤 " + archSteps + "）" : "")
                  + (archArts !== null ? " · 制品 " + archArts : "")
                : subjectType === "plan_report" ? "本次未生成报告" : "未产生执行，不会回结果"}
          </Typography.Text>
          {reportId && (
            <div data-testid="schedule-last-report">
              <Link to={"/plan-reports/" + reportId}>{reportName ?? shortId(reportId)}</Link>
              {reportTotal !== null && (
                <Typography.Text type="secondary">
                  {" · 总数 " + reportTotal + " · 通过 " + (reportPassed ?? 0)}
                </Typography.Text>
              )}
              {reportNotified === false && (
                <Typography.Text type="secondary">
                  {" · 未推送" + (reason ? "：" + reason : "")}
                </Typography.Text>
              )}
            </div>
          )}
          {reason && <div><Typography.Text type="secondary">{reason}</Typography.Text></div>}
        </div>
      )}
      <Typography.Text type="secondary">{runId ? "run " + runId : "—"}</Typography.Text>
    </div>
  );
}

// ── 页体 ─────────────────────────────────────────────────────────────────────

function TasksPanel() {
  const { project, user } = useAuth();
  const projectId = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const mayRead = can(perms, "schedule:task:read");
  const canCreate = can(perms, "schedule:task:create");
  const canUpdate = can(perms, "schedule:task:update");
  const canDelete = can(perms, "schedule:task:delete");

  // D47-b：页码分页（current/size/total）替换「加载更多」游标追加。一页只许有一个
  // 「我在第几页」的真相——按钮和页码并存就是两把尺子，后端拿 400 禁的正是这个。
  // 原固定 size=50 恰好是档位表里的 50，保持 50 起步（不是「悄悄变少」——数值没动）。
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [enabledFilter, setEnabledFilter] = useState<string | undefined>();
  // D240：高级搜索条件组 + 列设置偏好（D47-a 三件套铺到定时任务页）。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs("schedule", SCHEDULE_COL_CHOICES.map((c) => c.key));
  // D857：窄档两级收列（同 D830/D854/D855 口径）：≤1439 先收「调度 + 连续失败」，≤1200 再收「启用」。
  const narrowCols = useNarrowColumns();
  const narrowLayout = useNarrowLayout();
  const [drawer, setDrawer] = useState<{ editing: TaskRow | null } | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // G30（W2 dev-report）：企业邮件报告候选 = 报表定义（subject_id 即报表定义 id）。
  // 与 scenarios/plans 同款：页体拉一次，主体列名字 + 抽屉下拉共用。无 project_id 不拉。
  const [reportDefs, setReportDefs] = useState<Cands | null>(null);
  useEffect(() => {
    if (!projectId) { setReportDefs(null); return; }
    let dead = false;
    void (async () => {
      try {
        const r = await analysisApi.reportDefinitions(projectId, "all");
        if (!dead) setReportDefs({ options: r.items.map((s) => ({ value: s.id, label: s.name })), error: null });
      } catch (e) {
        if (!dead) setReportDefs({ options: [], error: e instanceof ApiErr ? e.message : "报表定义列表加载失败" });
      }
    })();
    return () => { dead = true; };
  }, [projectId]);

  // 场景候选拉在页体（size=200 一页，与 reports.tsx 筛选项同口径）：主体列的「场景名」
  // 和抽屉的选场景下拉共用这一份——列里每行再发一次请求是 N+1，抽屉自己再拉一份是两套真相。
  // 静默拉：失败只留错误原话给抽屉控件；主体列自然降级成截断 id。
  const [scenarios, setScenarios] = useState<Cands | null>(null);
  useEffect(() => {
    let dead = false;
    void (async () => {
      try {
        const r = await get<Page<{ id: string; name: string }>>(
          "/scenarios?" + new URLSearchParams({ project_id: projectId, size: "200" }), { silent: true });
        if (!dead) setScenarios({ options: r.items.map((s) => ({ value: s.id, label: s.name })), error: null });
      } catch (e) {
        if (!dead) setScenarios({ options: [], error: e instanceof ApiErr ? e.message : "场景列表加载失败" });
      }
    })();
    return () => { dead = true; };
  }, [projectId]);
  const subjectName = useMemo(() => {
    const m = new Map<string, string>();
    for (const o of scenarios?.options ?? []) if (typeof o.value === "string") m.set(o.value, o.label);
    return m;
  }, [scenarios]);

  // D226：计划候选同款拉在页体（plan 主体列的名字 + 抽屉下拉共用）。
  const [plans, setPlans] = useState<Cands | null>(null);
  useEffect(() => {
    let dead = false;
    void (async () => {
      try {
        const r = await get<Page<{ id: string; name: string }>>(
          "/plans?" + new URLSearchParams({ project_id: projectId, size: "200" }), { silent: true });
        if (!dead) setPlans({ options: r.items.map((s) => ({ value: s.id, label: s.name })), error: null });
      } catch (e) {
        if (!dead) setPlans({ options: [], error: e instanceof ApiErr ? e.message : "计划列表加载失败" });
      }
    })();
    return () => { dead = true; };
  }, [projectId]);
  const planName = useMemo(() => {
    const m = new Map<string, string>();
    for (const o of plans?.options ?? []) if (typeof o.value === "string") m.set(o.value, o.label);
    return m;
  }, [plans]);

  // D366：性能用例候选同款拉在页体（perf_case 主体列的名字 + 抽屉下拉共用第三份名单）。
  const [perfCases, setPerfCases] = useState<Cands | null>(null);
  useEffect(() => {
    let dead = false;
    void (async () => {
      try {
        const r = await get<Page<{ id: string; name: string }>>(
          "/performance-cases?" + new URLSearchParams({ project_id: projectId, size: "200" }), { silent: true });
        if (!dead) setPerfCases({ options: r.items.map((s) => ({ value: s.id, label: s.name })), error: null });
      } catch (e) {
        if (!dead) setPerfCases({ options: [], error: e instanceof ApiErr ? e.message : "性能用例列表加载失败" });
      }
    })();
    return () => { dead = true; };
  }, [projectId]);
  const perfCaseName = useMemo(() => {
    const m = new Map<string, string>();
    for (const o of perfCases?.options ?? []) if (typeof o.value === "string") m.set(o.value, o.label);
    return m;
  }, [perfCases]);

  // MeterSphere 复刻 W1：UI 用例候选同款拉在页体（ui_case 主体列的名字 + 抽屉下拉共用）。
  const [uiCases, setUiCases] = useState<Cands | null>(null);
  useEffect(() => {
    let dead = false;
    void (async () => {
      try {
        const r = await get<Page<{ id: string; name: string }>>(
          "/ui-cases?" + new URLSearchParams({ project_id: projectId, size: "200" }), { silent: true });
        if (!dead) setUiCases({ options: r.items.map((s) => ({ value: s.id, label: s.name })), error: null });
      } catch (e) {
        if (!dead) setUiCases({ options: [], error: e instanceof ApiErr ? e.message : "UI 用例列表加载失败" });
      }
    })();
    return () => { dead = true; };
  }, [projectId]);
  const uiCaseName = useMemo(() => {
    const m = new Map<string, string>();
    for (const o of uiCases?.options ?? []) if (typeof o.value === "string") m.set(o.value, o.label);
    return m;
  }, [uiCases]);

  // D345：OpenAPI 在线同步源候选（openapi_sync 主体列 + 抽屉下拉共用）。url 展示为标签。
  // G15 起改走 api/apiSync.ts 共享客户端（apiSyncSources.tsx 管理页同一份，形状不再两处手写）。
  // 取数前按 api:def:create 自闸：这条 GET 的派发层验的就是它（core/service.py 对 GET 也
  // ctx.require(spec.perm)），*:read 角色发了必 403——不发、把原因放进 Cands.error 给抽屉
  // 原话回显（schedules.tsx:583 的 cands?.error 分支），比让用户看一次失败请求诚实。
  const mayListSyncSources = can(perms, "api:def:create");
  const [syncSources, setSyncSources] = useState<Cands | null>(null);
  useEffect(() => {
    if (!mayListSyncSources) {
      setSyncSources({ options: [], error: "缺少权限：api:def:create（同步源列表后端只对这一位开放，未发起请求）" });
      return;
    }
    let dead = false;
    void (async () => {
      try {
        const r = await syncApi.list(projectId, { silent: true });
        if (!dead) setSyncSources({ options: r.items.map((s) => ({ value: s.id, label: s.url })), error: null });
      } catch (e) {
        if (!dead) setSyncSources({ options: [], error: e instanceof ApiErr ? e.message : "同步源列表加载失败" });
      }
    })();
    return () => { dead = true; };
  }, [projectId, mayListSyncSources]);
  const syncSourceName = useMemo(() => {
    const m = new Map<string, string>();
    for (const o of syncSources?.options ?? []) if (typeof o.value === "string") m.set(o.value, o.label);
    return m;
  }, [syncSources]);
  // G30：企业邮件报告主体列名字（报表定义名）。reportDefs 在抽屉候选区声明（cands 之前），
  // 这里只建 id→名映射，与 subjectName/planName 等同区。
  const reportEmailName = useMemo(() => {
    const m = new Map<string, string>();
    for (const o of reportDefs?.options ?? []) if (typeof o.value === "string") m.set(o.value, o.label);
    return m;
  }, [reportDefs]);

  // Ctrl+K 直达落点（?q=<任务id>）：那一条标出来。形状逐字抄 uiElements.tsx:70-78，
  // 三条来由在那边的注释里都挨过打，这里一条都不能丢：
  // ① seenQ 同一串 q 只认一次——用户关掉横幅之后不会被查询串「复活」（api.tsx ?def= 同顾虑）；
  // ② 记「上一个认过的 id」而不是一次性 latch：hash 直访是同文档导航，组件不重建，
  //    一次性 latch 会让第二次 Ctrl+K 落点继续高亮上一条（uiElements 自己就被钉测出来过）；
  // ③ 等 rows 加载完再认（rows.length 挡在 effect 里而不是交给 helper 返回 null，
  //    否则空列表会把这串 q 认成「找不到」并 latch 死，加载完也不会再认一次）。
  // 本页没有本地文本筛选（启停筛选是服务端参数）：行在 rows 里就一定在表里，
  // 所以横幅只有一种话；行不在 rows（D47-b 页码制：可能翻在其它页上，或被启停
  // 筛选挡在服务端外）时 helper 返回 null——老实什么都不标，不编一行。
  // 「在别的页」这个信息前端手上没有（只有当前页的行），横幅宁可不说也不能编。
  const [sp] = useSearchParams();
  const [hitId, setHitId] = useState<string | null>(null);
  const seenQ = useRef<string | null>(null);

  // 启停筛选是页体唯一的列表筛选，也是它唯一的写入口：改筛选必回第 1 页——停在第 7 页
  // 换筛选，落的是新条件下无关的切片甚至空页（listPagination.tsx 注释③同一 hazard）。
  // 回页钉在这唯一入口处，测试从第 3 页改筛选钉它。
  const applyEnabledFilter = (v: string | undefined): void => { setEnabledFilter(v); setCurrent(1); };
  /** D417：空态要说「是被筛空的还是真没有」，判据只能有一套——轴与 `load` 拼的参数
   *  逐条对齐（启停 + 高级搜索）。variant、标题、主行动三处都读它，不各写一遍三元。 */
  const isFiltered = Boolean(enabledFilter) || !isFilterEmpty(advFilter);

  // D127 的教训换了形态仍然成立：load 读 current/pageSize 并把它们放进依赖，但 load
  // 自己绝不写 current/pageSize（只有 pager 回调和 applyEnabledFilter 写），所以取数
  // 落地不会重建 load、不会重跑下面的 effect——点一次页码恰好一条请求。
  type SchedQuery = {
    projectId: string; enabledFilter: string | undefined; filter: FilterDoc;
    current: number; pageSize: number;
  };
  const query = useMemo<SchedQuery>(() => ({
    projectId, enabledFilter, filter: advFilter, current, pageSize,
  }), [projectId, enabledFilter, advFilter, current, pageSize]);

  const fetchPage = useCallback(async (q: SchedQuery) => {
    const u = new URLSearchParams({ project_id: q.projectId, size: String(q.pageSize), current: String(q.current),
      ...(q.enabledFilter ? { enabled: q.enabledFilter } : {}),
      // 空条件不拼参数（与列表页同一把尺：URL 里不出现骗人的 filter=）。
      // D240：条件是服务端 WHERE，与 enabled 快捷轴并行 AND。
      ...(isFilterEmpty(q.filter) ? {} : { filter: JSON.stringify(q.filter) }) });
    const page = await get<Page<TaskRow>>("/schedule-tasks?" + u.toString(), { silent: true });
    return { items: page.items, total: page.total ?? null };
  }, []);

  const { rows, total, loading, error: loadError, reload, setRows } = useServerList({
    query,
    load: fetchPage,
    enabled: mayRead,
    errorText: (e) => (e instanceof ApiErr ? e.message : "定时任务列表加载失败"),
  });

  // 落点（?q=<任务id>）：见上方注释三条来由。
  useEffect(() => {
    const target = sp.get("q");
    if (!target || seenQ.current === target || rows.length === 0) return;
    seenQ.current = target;
    setHitId(pickDeepLinkHit(rows, target));
  }, [sp, rows]);

  const upsert = (row: TaskRow) => setRows((prev) => {
    const i = prev.findIndex((r) => r.id === row.id);
    if (i < 0) return [...prev, row];
    const next = [...prev];
    next[i] = row;
    return next;
  });

  // 落点那条的名字（横幅用）；行不在已加载集里时 hitId 就是 null，这里自然空。
  const hitRow = useMemo(() => rows.find((r) => r.id === hitId) ?? null, [rows, hitId]);

  // 勾选列全站统一（2026-12-11）：resetKey 只收筛选（启停 + 高级条件），不收页码——
  // 翻页不该把勾选清掉。
  const sel = useRowSelect<TaskRow>({
    rows, getId: (r) => r.id, testIdPrefix: "schedule",
    resetKey: projectId + "|" + (enabledFilter ?? "") + "|" + JSON.stringify(advFilter),
  });
  const [batchBusy, setBatchBusy] = useState(false);

  /** 启停 = PATCH enabled（1/0 整数，TaskUpdateIn.ge=0/le=1 的口径）。 */
  async function toggle(row: TaskRow, next: boolean): Promise<void> {
    setTogglingId(row.id);
    try {
      upsert(await patch<TaskRow>("/schedule-tasks/" + enc(row.id),
        { project_id: projectId, enabled: next ? 1 : 0 }));
    } catch { /* toast 已在 client 弹 */ } finally { setTogglingId(null); }
  }

  function removeOne(row: TaskRow): void {
    Modal.confirm({
      centered: true,
      title: `删除定时任务「${row.name}」？`,
      content: "调度真相在读表侧：删行即停排，错过的触发不补（D22）。不可恢复。",
      okText: "删除", okButtonProps: { danger: true, "data-testid": "schedule-delete-ok" }, cancelText: "取消",
      onOk: async () => {
        try {
          await post("/schedule-tasks/" + enc(row.id) + "/delete", { project_id: projectId });
          message.success("已删除");
          setRows((prev) => prev.filter((r) => r.id !== row.id));
        } catch { /* toast 已在 client 弹 */ }
      },
    });
  }

  /** 批量删除：后端只有单行 POST /schedule-tasks/{id}/delete，逐条串行发并逐条记账。 */
  function batchRemove(): void {
    const targets = rows.filter((r) => sel.selected.includes(r.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: "删除选中的 " + targets.length + " 个定时任务？",
      content: "调度真相在读表侧：删行即停排，错过的触发不补（D22）。不可恢复——失败条数与原因会如实播报。",
      okText: "删除", cancelText: "取消",
      okButtonProps: { danger: true, "data-testid": "schedule-batch-delete-ok" },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets,
            (r) => post("/schedule-tasks/" + enc(r.id) + "/delete", { project_id: projectId })
              .then(() => undefined),
            (r) => r.id, (r) => r.name);
          announceBatch(res, "已删除");
          sel.clear();
          await reload();
        } finally { setBatchBusy(false); }
      },
    });
  }

  const cols = [
    { title: "名称", dataIndex: "name", key: "name",
      render: (v: string) => <Typography.Text strong>{v}</Typography.Text> },
    { title: "主体", key: "subject", width: 220,
      render: (_: unknown, r: TaskRow) => {
        // 名单里有才配叫名字；不在（对象已删/超出 size=200）画截断 id——留白和错名都算撒谎。
        // 两张表各查各的（plan 与 scenario 的 id 空间不同，不能混成一张 map；
        // plan_report 的 subject_id 也是 plan_id，与 plan 共用 /plans 那份名单）。
        // D390：retention_cleanup 的 subject_id 是项目哨兵，不在任何对象名单里——直接画
        // 截断哨兵（不查名单），其余类型照旧各查各的名单（plan/scenario id 空间不同）。
        // G30：企业邮件报告主体列查 reportEmailName（报表定义名），不落到场景名单。
        const name = r.subject_type === "retention_cleanup" ? null
          : (isPlanSubject(r.subject_type) ? planName
            : r.subject_type === "perf_case" ? perfCaseName
            : r.subject_type === "ui_case" ? uiCaseName
            : r.subject_type === "openapi_sync" ? syncSourceName
            : r.subject_type === "report_email" ? reportEmailName
            : subjectName).get(r.subject_id) ?? null;
        return (
          <span data-testid={"schedule-subject-" + r.id}>
            <Tag>{r.subject_type}</Tag>
            {name ? (
              <Typography.Text className="tp-text-sm" title={r.subject_id}>{name}</Typography.Text>
            ) : (
              <Typography.Text className="tp-text-sm" type="secondary" title={r.subject_id}>
                {shortId(r.subject_id)}
              </Typography.Text>
            )}
          </span>
        );
      } },
    { title: "调度", dataIndex: "cron", key: "cron", width: 170,
      render: (v: string) => {
        const h = humanizeCron(v);
        // 人话化只是糖：raw 串永远在同屏（下一行小字），说不了人话就只剩 raw
        return (
          <Tooltip title={h ? "cron 原文：" + v : undefined}>
            <span data-testid="schedule-cron">
              {h ? <div>{h}</div> : null}
              <Typography.Text className="tp-text-sm" code>{v}</Typography.Text>
            </span>
          </Tooltip>
        );
      } },
    { title: "启用", dataIndex: "enabled", key: "enabled", width: 80,
      render: (v: number, row: TaskRow) => (
        <Switch size="small" checked={v === 1} disabled={!canUpdate || togglingId === row.id}
          data-testid={"schedule-enabled-" + row.id}
          onChange={(c) => void toggle(row, c)} />
      ) },
    { title: "最近结果", dataIndex: "last_run", key: "last_run", width: 210,
      render: (lr: TaskRow["last_run"], row: TaskRow) => (
        <LastRunCell lastRun={lr} testid={"schedule-result-" + row.id}
          subjectType={row.subject_type} />
      ) },
    { title: "连续失败", dataIndex: "consecutive_failures", key: "consecutive_failures", width: 90,
      render: (n: number) => <span data-testid="schedule-failures">{n}</span> },
    // 对位 MeterSphere 列表操作列形态：查看/编辑（同一入口，按 canUpdate 换图标）与删除
    // 为常驻圆形图标。打开抽屉的门槛仍是列表读权限，保存按钮在抽屉里跟 update 权限走；
    // testid 前缀被 schedules.test.tsx 用来数行，逐字保留。
    { title: "操作", key: "ops", width: SCHEDULE_OPS_WIDTH, fixed: "right" as const,
      render: (_: unknown, row: TaskRow) => {
        const ops: RowOperatorItem[] = [
          {
            key: "view", label: canUpdate ? "编辑" : "查看",
            icon: canUpdate ? <EditOutlined /> : <FileTextOutlined />,
            tone: "primary" as const, testId: "schedule-view-" + row.id,
            onClick: () => setDrawer({ editing: row }),
          },
          ...(canDelete ? [{
            key: "remove", label: "删除", icon: <DeleteOutlined />, tone: "danger" as const,
            testId: "schedule-remove-" + row.id, onClick: () => removeOne(row),
          }] : []),
        ];
        return <RowActions testId="schedule-row-actions" operators={ops} />;
      } },
  ];
  const columns = applyColumnPrefs(cols, colPref);
  // D857：窄档两级收列（同 D830/D854/D855）。真浏览器实测（web/.tmp/r2-schedules-measure.mjs，
  // 四档×侧栏两态）：改前宽档 8 列，定宽和 920（主体 220 + 调度 170 + 启用 80 + 最近结果 210
  // + 连续失败 90 + 操作 150）+ 勾选 72 + 名称 36（唯一柔性列，被挤到 36px）。
  //   1440 两态 cw 1352；1280 折叠 1192 / 展开 1086；1152 折叠 1064 / 展开 958；
  //   1024 折叠 936 / 展开 830。宽档 920+72+170=1162，1280 两态也装得下。
  //   ≤1439 先收「调度」170 与「连续失败」90 ⇒ 定宽 660 + 72 + 170 = 902（1152 两态过）；
  //   ≤1200 再收「启用」80 ⇒ 580 + 72 + 170 = 822（1024 展开 830，留 8）。
  //   两列都是辅助轴（调度原文、连续失败计数在编辑抽屉里可看）；结论轴「最近结果」与
  //   主体/名称/操作不动。收列在 applyColumnPrefs **之前**：只让当前屏缺省，列设置勾选/偏好
  //   一件不动，宽屏回来列还在原处。
  const hiddenByWidth = new Set<string>();
  if (narrowCols) { hiddenByWidth.add("cron"); hiddenByWidth.add("consecutive_failures"); }
  if (narrowLayout) hiddenByWidth.add("enabled");
  const baseCols = hiddenByWidth.size ? cols.filter((c) => !hiddenByWidth.has(String(c.key))) : cols;
  const shownCols = applyColumnPrefs(baseCols, colPref);

  // 无读权限：表格压根不渲染（也不发列表请求）——只给一句人话，不演假空表。
  if (!mayRead) {
    return (
      <Alert type="warning" showIcon data-testid="schedule-no-read"
        message="当前项目没有 schedule:task:read 权限"
        description="定时任务列表需要读权限。列表与预览都是读类动作，权限位在后端把守。" />
    );
  }

  return (
    <div className="tp-fill tp-fill-body">
      <ListPanel toolbar={(<>
      <ListToolbar projectId={projectId} viewType="schedule"
        filter={advFilter} onFilterChange={(f) => { setAdvFilter(f); setCurrent(1); }}
        quickSearch
        allColumns={SCHEDULE_COL_CHOICES} columnPref={colPref} onColumnPrefChange={setColPref}
        valueOptions={SCHEDULE_FILTER_OPTIONS}
        canSaveView={can(perms, "search:view:create")}
        canDeleteView={can(perms, "search:view:delete")}
        filters={(
          <Select allowClear placeholder="按启停筛选" style={{ width: 150 }} value={enabledFilter}
            data-testid="schedule-filter-enabled" onChange={(v) => applyEnabledFilter(v)}
            options={[{ value: "1", label: "只看启用" }, { value: "0", label: "只看停用" }]} />
        )}
        extra={(
          <>
            {/* 刷新 = 重发当前页（load() 读 current），不回第 1 页：把用户从第 3 页弹回
                第 1 页不是「刷新」这个词的意思。 */}
            <Tooltip title="刷新"><Button icon={<ReloadOutlined />} data-testid="schedule-reload"
              aria-label="刷新" onClick={() => void reload()} /></Tooltip>
            {canCreate && (
              <Button type="primary" icon={<PlusOutlined />} data-testid="schedule-create"
                onClick={() => setDrawer({ editing: null })}>新建任务</Button>
            )}
          </>
        )} />
      {loadError && (
        // 不 closable：这张表失败后是空的（catch 里 setRows([])），这条 Alert 是「这一屏没取到」
        // 的唯一证据。给个 × 等于发一个消证按钮——关掉之后屏幕只剩一张空表，
        // 读起来和「这个项目没有定时任务」一模一样。它消失只该有一条路：刷新成功。
        <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="schedule-load-error"
          message="定时任务列表加载失败" description={<EchoBlock text={loadError} />} />
      )}
      {/* 批量入口已收进行首竖排 ⋮ 的菜单（2026-12-11）：见 batchMenu。 */}
      {hitRow && (
        <Alert type="info" showIcon closable data-testid="schedule-hit" style={{ marginBottom: 12 }}
          message={"快捷搜索定位到「" + hitRow.name + "」——已在下表标出这一行。"}
          description="这条是 Ctrl+K 直达带过来的：URL 里带着任务 id，页面把它认出来并高亮那一行。"
          onClose={() => setHitId(null)} />
      )}
      </>)}>
      <div data-testid="schedules-table" className="tp-fill-body">
        <AdminTable rowKey="id" loading={loading} dataSource={rows} columns={shownCols}
          // D857：tableMinWidth 自动口径（定宽和 ≥800）会把 1024 的 min-width 钉在 920、
          // 与 scroll.x 的 822 打架；这里让 scroll.x 单独决定表宽（D854/D855 同走 scroll.x）。
          tableMinWidth={0}
          scroll={{ x: columnsScrollX(shownCols, SELECT_COL_WIDTH, SCHEDULE_NAME_FLOOR) }}
          batchMenu={rowSelBatch(sel.bulk, canDelete
            ? [{ key: "delete", label: "批量删除", danger: true, testId: "schedule-batch-delete", onClick: batchRemove }]
            // 无 schedule:task:delete 的人也有勾选列：给一个真能用的动作（导出所选），
            // 而不是点了就 403 的假删除。
            : [{
              key: "export", label: "导出所选", testId: "schedule-batch-export",
              onClick: () => exportRowsCsv(rows.filter((r) => sel.selected.includes(r.id)), columns, "定时任务"),
            }], "schedule-batch-bar", batchBusy)}
          rowSelection={sel.rowSelection}
          rowClassName={(r: TaskRow) => (r.id === hitId ? "tp-row-hit" : "")}
          // 空态分三档（2026-12-03 规范 §6.5）：失败 ≠ 筛空 ≠ 真的没有。以前这里没写
          // locale，antd 一律画「暂无数据」——失败时上方已有错误条、表里却说「没有」，两句话打架。
          locale={{ emptyText: loadError ? (
            <EmptyState variant="error" title="定时任务列表没取到" desc="以上方的加载失败提示为准。"
              primary={<Button size="small" onClick={() => void reload()}>重试</Button>} />
          ) : (
            // D417（规范 §8）：空态自带主行动。归因句照真实筛选态走，主行动按同一判据给：
            // 被筛空 → 清除筛选（不看新建权限，摘条件是读动作）；真没有 → 新建任务
            // （把手在 canCreate 之后，无权限的人那里指路＝假门）。
            <EmptyState variant={isFiltered ? "filtered" : "first"}
              title={isFiltered
                ? "当前筛选下没有定时任务（清掉启停筛选或高级条件即可看全量）"
                : canCreate ? "还没有定时任务" : "还没有定时任务（你没有新建权限）"}
              primary={isFiltered ? (
                <Button size="small" data-testid="schedule-empty-clear"
                  onClick={() => { applyEnabledFilter(undefined); setAdvFilter(emptyFilter()); }}>
                  清除筛选
                </Button>
              ) : canCreate ? (
                <Button type="primary" icon={<PlusOutlined />} data-testid="schedule-create-empty"
                  onClick={() => setDrawer({ editing: null })}>新建任务</Button>
              ) : undefined} />
          ) }}
          cardFooter={(
            // 脚注与页码住进卡底（业主点名：卡有边有角，小字却散在卡外的页面底色上）。
            <div className="tp-cardfoot">
              <Typography.Text className="tp-cardfoot-note tp-text-sm" type="secondary">
              「最近结果」是后端回执原样：配色只认 run_final（run 终态后才合并进 last_run），
              没 run_final 有 run_id 只画触发时间与「执行结果未回」，没 run_id（未投递/投递失败）画
              「未产生执行，不会回结果」；连续失败计数到达阈值后的告警由后端投递，本页只如实展示计数。
              </Typography.Text>
              <ListPager
                current={current}
                pageSize={pageSize}
                total={total}
                onPage={setCurrent}
                onPageSize={setPageSize}
              />
            </div>
          )} />
      </div>
      </ListPanel>

      <ScheduleTaskDrawer open={drawer !== null} editing={drawer?.editing ?? null} projectId={projectId}
        scenarios={scenarios} plans={plans} perfCases={perfCases}
        uiCases={uiCases} syncSources={syncSources} reportDefs={reportDefs}
        onClose={() => setDrawer(null)} onSaved={upsert} />
    </div>
  );
}

export default function SchedulesPage() {
  return (
    <div data-testid="page-schedules" className="tp-fill-stack">
      <PageHead title="定时任务"
        desc="按 cron 周期触发场景或测试计划执行；停用不影响历史运行与报告。" />
      <ProjectGate><TasksPanel /></ProjectGate>
    </div>
  );
}
