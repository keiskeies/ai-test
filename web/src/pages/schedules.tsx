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
import { Alert, Button, Checkbox, Input, Radio, Select, Space, Switch, Tag, Tooltip, Typography, message, Modal } from "antd";
import { PlusOutlined, ReloadOutlined } from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import DrawerShell from "../ui/DrawerShell";
import AdminTable from "../ui/AdminTable";
import ListPanel from "../ui/ListPanel";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import { rowSelBatch } from "../ui/batchMenu";
import { useRowSelect } from "../ui/useRowSelect";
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
import type { Option } from "../shared/listToolbar/ListToolbar";
import {
  applyColumnPrefs, emptyFilter, isFilterEmpty,
  type ColumnChoice, type FilterDoc,
} from "../shared/listFilters";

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
  { value: "openapi_sync", label: "OpenAPI同步（openapi_sync）" },
  { value: "retention_cleanup", label: "保留期清理（retention_cleanup）" },
  // G30（W2 dev-report）：企业邮件报告（到点把某报表定义发成邮件；subject_id 即报表定义 id）。
  { value: "report_email", label: "企业邮件报告（report_email）" },
];
const SUBJECT_LABEL: Record<string, string> = {
  scenario: "场景", plan: "测试计划", plan_report: "计划报告", perf_case: "性能",
  ui_case: "UI 用例", openapi_sync: "OpenAPI同步", retention_cleanup: "保留期清理",
  report_email: "企业邮件报告",
};
// 可绑任务级环境的主体（与后端 schedule/service.py 的 _check_env_binding 同尺）：
// 后端只拦 plan/plan_report/openapi_sync/retention_cleanup 四类（422），其余主体都可绑。
// 之前前端写死「只有 scenario」，与后端不同尺——ui_case/perf_case 定时执行其实读 env_id。
// MeterSphere 复刻 W1：改成显式排除集，前后端同尺。
const SUBJECT_NO_ENV = new Set(["plan", "plan_report", "openapi_sync", "retention_cleanup"]);
const SUBJECT_CAN_BIND_ENV = new Set(["scenario", "perf_case", "ui_case"]);

/** 高级搜索的候选值：主体类型复用页面同一份 SUBJECT_OPTIONS（不另抄一份词表）。 */
const SCHEDULE_FILTER_OPTIONS: Record<string, Option[]> = {
  subject_type: SUBJECT_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
};
/** 计划类主体（候选都来自 /plans）：plan 与 plan_report 的 subject_id 都是 plan_id。 */
const isPlanSubject = (v: string): boolean => v === "plan" || v === "plan_report";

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

// ── 小件 ─────────────────────────────────────────────────────────────────────

/** 后端/网络原话直出块（422 的 message、预览的错误都走这里，不翻译不精简）。 */
function EchoBlock({ text, testid }: { text: string; testid?: string }) {
  return (
    <pre data-testid={testid} style={{ whiteSpace: "pre-wrap", wordBreak: "break-all",
      background: "var(--tp-bg-layout)", padding: 12, borderRadius: "var(--tp-radius-lg)", margin: 0 }}>{text}</pre>
  );
}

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
function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) + "…" : id;
}

// ── 新建/编辑抽屉（计划三选：每天/每周/自定义 cron + 预览 + 挂渠道多选）────────

// Option 用 ListToolbar 导出的那一份（形状相同的本地声明会与 import 冲突，TS2440）。

interface Cands { options: Option[]; error: string | null; is403?: boolean }

function TaskDrawer({ open, editing, projectId, canWrite, scenarios, plans, perfCases, uiCases, syncSources, reportDefs, onClose, onSaved }: {
  open: boolean;
  editing: TaskRow | null;
  projectId: string;
  canWrite: boolean;
  /** 场景候选：页体拉一次、和主体列共用同一份——抽屉再拉一份就是两套真相。 */
  scenarios: Cands | null;
  /** 计划候选（D226）：同上，主体类型 = plan 时用。 */
  plans: Cands | null;
  /** 性能用例候选（D366）：同上，主体类型 = perf_case 时用。 */
  perfCases: Cands | null;
  /** UI 用例候选（MeterSphere 复刻 W1）：同上，主体类型 = ui_case 时用。 */
  uiCases: Cands | null;
  /** OpenAPI 同步源候选（D345）：同上，主体类型 = openapi_sync 时用。 */
  syncSources: Cands | null;
  /** 企业邮件报告候选（G30 W2 dev-report）：报表定义 id 即 subject_id，页体拉一次共用。 */
  reportDefs: Cands | null;
  onClose: () => void;
  onSaved: (row: TaskRow) => void;
}) {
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
  const [preview, setPreview] = useState<{ kind: "idle" | "times" | "error" | "hint"; text: string; times: string[] }>(
    { kind: "idle", text: "", times: [] });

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
    setSubjectType(editing?.subject_type ?? "scenario");
    setSubjectId(editing?.subject_id ?? null);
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
    setEnvs(null); setChannels(null);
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
  }, [open, editing, projectId]);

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
  const cands = isPlanSubject(subjectType) ? plans
    : subjectType === "perf_case" ? perfCases
    : subjectType === "ui_case" ? uiCases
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
          <Select style={{ width: "100%" }} value={subjectType} options={SUBJECT_OPTIONS}
            data-testid="schedule-field-subject_type"
            onChange={(v) => {
              // 换主体 = 换一份候选：旧的 subject_id 属于另一张表，必须清掉（留着就是
              // 一条指向不存在对象的关联）；计划类主体不绑环境，切过去连带把 env 清空。
              setSubjectType(v);
              setSubjectId(null);
              if (!SUBJECT_CAN_BIND_ENV.has(v)) setEnvId(null);
            }} />
        </div>
        <div>
          <Typography.Text strong>{SUBJECT_LABEL[subjectType]}</Typography.Text>
          {isRet ? (
            <Typography.Text data-testid="schedule-subject-retention-note" type="secondary">
              保留期清理作用于整个项目，无任务级对象/环境（subject_id 哨兵存 project_id）
            </Typography.Text>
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

  const columns = applyColumnPrefs([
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
    // 行操作两目标（2026-12-03 交互规范 §3.1）：主操作仍是「查看/编辑」同一入口
    // （打开抽屉的门槛就是列表读权限，保存按钮在抽屉里跟 update 权限走；testid 前缀
    // 被 schedules.test.tsx 用来数列，逐字保留），删除收进 ⋯、置底 + 分隔线。
    { title: "", key: "ops", width: 96, fixed: "right" as const,
      render: (_: unknown, row: TaskRow) => (
        <RowActions testId="schedule-row-actions"
          primary={{ label: canUpdate ? "编辑" : "查看", testId: "schedule-view-" + row.id,
            onClick: () => setDrawer({ editing: row }) }}
          items={canDelete ? [{
            key: "remove", label: "删除", danger: true, separatorBefore: true,
            testId: "schedule-remove-" + row.id, onClick: () => removeOne(row),
          }] : []} />
      ) },
  ], colPref);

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
        <AdminTable rowKey="id" loading={loading} dataSource={rows} columns={columns}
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

      <TaskDrawer open={drawer !== null} editing={drawer?.editing ?? null} projectId={projectId}
        canWrite={canUpdate} scenarios={scenarios} plans={plans} perfCases={perfCases}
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
