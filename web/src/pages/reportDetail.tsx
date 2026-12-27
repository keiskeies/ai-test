// 报告详情（T22，§11.4.16/§11.7.4）：概览卡 → 左步骤树 300 → 中只读结果画布 → 右步骤详情 420。
// 只读画布复用编辑器的 Canvas：store.loadReport 把 summary_graph（graph ⊕ result 快照）
// 灌进同一状态机，结果着色走 run.stepStatus 这条现成通路——编辑器的呼吸高亮和报告的
// 终态着色是同一支笔，不存在「报告画的颜色和执行时不一样」的第二套口径。
// 数据全部来自报告快照：场景 purge 后这里照样整树上色（Review Focus 10 自包含承诺）。
// 诚实条款：running 的报告轮询到终态；stats.rerun_of 存在就明说是单步重跑的报告。
// 1C T19：同一份数据**绝不**开第二套报告页——UI 运行按 kind 在右栏分流：
//   · 命令汇总节点（kind=ui_case 且 detail.commands 在场）→ 命令时间线 + 断言卡
//     （DebugPanel 原样渲染 R108 行）+ 按命令 id 归位的截图；HTTP 请求/响应区
//     对 UI 步没有真数据，照实不渲染（纪律 1：宁可缺一块，不摆假 JSON）。
//   · 命令行（parent_step_key 指向汇总节点）→ 回执 + 该命令的断言/截图，键就是命令 id。
//   · 中间画布对独立 UI 运行只有单节点（R102）——「看起来很空」是形状不是 bug，
//     代价在 UI 运行上明说（③钉它不许撒到 API/场景报告上）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Alert, Button, Card, Descriptions, Radio, Space, Spin, Table, Tabs, Tag, Tooltip, Typography, message } from "antd";
import { BugOutlined, CloseOutlined, DownloadOutlined, RedoOutlined, RobotOutlined } from "../ui/icons";
import ProjectGate from "../layout/ProjectGate";
import DetailPage from "../ui/DetailPage";
import { modeBadge } from "../adb/AdbDebugPanel";
import { useAuth } from "../auth/store";
import { usePilot } from "../agent/store";
import { can, patternsForProject } from "../auth/perms";
import { reportApi, type ReportDetail as ReportDetailData, type ReportStepSummary, type StepKnownIssue } from "../api/report";
import { subjectHref, subjectReadPerm } from "../shared/subjectRoute";
import { ApiErr } from "../api/client";
import { sceneApi } from "../api/scene";
// D422 读面（flaky 推断）+ D425 ②（run 上下文 → Pilot 草稿的唯一算术处）。
import { failureApi, type FlakyOut } from "../api/failure";
import { buildRunPilotDraft } from "../agent/runPilotContext";
import CodeEditor from "../components/CodeEditor";
import { EXTRACT_EXPR_TYPES } from "../api/req";
import DebugPanel from "../api/DebugPanel";
import { fmtTime } from "../shared/timefmt";
import { STEP_STATUSES, STATUSES, SUBJECT_TYPES, TRIGGERS, vocabMeta } from "../shared/runVocab";
import { fetchArtifactBlob } from "../shared/artifactSrc";
import { downloadBlob } from "../api/ImportWizard";
import { renderReportHtml, reportExportFilename } from "./reportExportHtml";
import { pctAttr, ratePct } from "../shared/passRate";
import { assertionRows, cmdLabel, cmdRows, cmdTableFor, orderKeysByHints, shotsByCommand, stepTreeHints, stepTreeLabel, DEBUG_ROW,
  type StepTreeHint, type UiArtifactRef } from "../ui/debugRows";
// D682 ③：失败步 → 缺陷草稿（拼装与 sessionStorage 中转都住在 shared/defectDraft.ts，
// 那里是无 React 依赖的纯模块，草稿文案的每条截断口径在文件头逐条注源）。
import { buildStepDefectDraft, writeDefectDraft, type DefectDraft } from "../shared/defectDraft";
import { PassRing } from "./reports";
import ShareButton from "../ui/ShareButton";
import { tpv } from "../theme";
import Canvas from "../scene/Canvas";
import { useSceneApi, useSceneStore } from "../scene/store";
import { labelOf } from "../scene/stepTypes";
import { decideCanvasMode, defectEntryAvailability, rerunStepAvailability } from "./reportDetailState";
// D682 ⑤：失败步的「上次成功对照」——取数、四态与版式全在这个自持组件里（判断住在 ./stepCompare）。
// 放这里而不是页头：对照是「这一步」的属性，页头那两颗钮（重跑这一条 / 重跑本次全部失败）
// 管的是整场执行，把单步的入口摆到那里会读成"重跑完再对照"的一条流水线。
import StepCompareModal from "./StepCompareModal";
// D682 ⑤：失败步「标记为已知问题」——右栏那颗钮 + 说明 + 左树徽标（判断住在 ./knownIssueState）。
// 不放卡头而放正文顶部：已标的那条说明要第一眼可见，而卡头那一格已经被两颗钮占满。
import StepKnownIssueToggle, { StepKnownIssueBadge } from "./StepKnownIssue";
import { markAt } from "./knownIssueState";
import { SkeletonDetail } from "../ui/Skeleton";
import ScrollArea from "../ui/ScrollArea";
import { useResizableSide } from "../ui/useResizableSide";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import "../ui/sideDrag.css";

interface AssertRow {
  type?: string; passed?: boolean; expected?: unknown; actual?: unknown; error?: string | null;
  // R88：公共断言的求值行合进步骤明细，scope="common" 标记「这条来自场景级门」——
  // 处置动作不同（改场景 vs 改这一步），所以必须看得见来源，但不能另起一张卡。
  scope?: string;
  // D1053：提取证据行与断言行同住在 detail.assertions（shared/extract._row / h_extract）。
  // 把它们拆到「提取」页签后，这些键就是两类行的判据与回显来源；老断言行没有这些键。
  path?: string; var?: string; expr?: unknown; value?: unknown; from?: string; expr_type?: string;
}

/** step detail 的 detail 列在 UI/ADB 步上的扩展形状（_execute_ui_run / h_ui_case / h_adb_case 落的键）。 */
interface StepDetailExtra {
  request?: Record<string, unknown>; response?: unknown;
  assertions?: AssertRow[]; logs?: string[]; error?: string | null;
  // UI：命令时间线（ui_core 行，R108）+ 制品摘要。独立运行摘要带 ref（可直接取字节）；
  // 场景内 h_ui_case 的摘要刻意不落 ref（bytes 进 JSON 列的教训），截图走下方制品区。
  commands?: Record<string, unknown>[];
  artifacts?: Array<{ kind?: string; step_key?: string | null; ref?: string;
    bytes?: number | null; reason?: string | null; command?: string | null }>;
  vars?: Record<string, string>;
  message?: string | null;
  // adb_case 汇总行：跑在哪台/什么模式——mode="dump" = 没起 uiautomator2 会话的降级（T6「降级看得见」）。
  mode?: string | null; device?: string | null;
}

/** HTTP 步 detail.response 的整包形状（handlers.py `_response_view`：六键，body 是正文字符串）。 */
interface StepResponseView {
  status?: number | null; headers?: Record<string, unknown> | null;
  elapsed_ms?: number | null; body_size?: number | null;
  truncated?: boolean | null; body?: unknown;
}

/** detail.response 缺失/老形状时回 null —— 不拿 `{}` 冒充「有一份响应」。 */
function asResponseView(v: unknown): StepResponseView | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as StepResponseView) : null;
}

/** offload_detail 的外置替身（artifacts.py `_marker`）：truncated + head，不是正文全文。 */
function isOffloadMarker(v: unknown): v is { _ref?: string; truncated: true; bytes?: number; head: string } {
  return !!v && typeof v === "object" && !Array.isArray(v)
    && (v as { truncated?: unknown }).truncated === true
    && typeof (v as { head?: unknown }).head === "string";
}

/** 响应头渲染：正常是 {小写名: 值} 字典；坏的/数组形状也逐行把原文说出来。 */
function headerLinesOf(headers: unknown): string[] {
  if (Array.isArray(headers)) {
    return headers.map((h) => Array.isArray(h) ? h.map(String).join(": ") : String(h));
  }
  if (!headers || typeof headers !== "object") return [];
  return Object.entries(headers as Record<string, unknown>)
    .map(([k, v]) => k + ": " + (typeof v === "string" ? v : JSON.stringify(v)));
}

/** 提取证据行与断言同住 detail.assertions（shared/extract._row / h_extract）：按 D356 的行
 *  形状认出来（type/scope=extract，或 D356 腿 B 的 var/expr/value 三键），给「提取」页签。 */
function isExtractRow(r: AssertRow): boolean {
  return r.type === "extract" || r.scope === "extract" || "var" in r || "expr" in r || "value" in r;
}
function extractExprText(r: AssertRow): string {
  const e = r.expr ?? r.path ?? "";
  return typeof e === "string" ? e : JSON.stringify(e);
}
function extractValueText(v: unknown): string {
  if (typeof v === "string") return v;
  return JSON.stringify(v ?? null);
}
/** 表达式类型的中文标签：吃 req.ts 的 EXTRACT_EXPR_TYPES（与编辑器同一份来源），
 *  查不到就原样出原码——不编中文（词表纪律）。from 是数据原码（last_response/header/status），不是界面词表。 */
function extractExprLabel(v: string): string {
  return EXTRACT_EXPR_TYPES.find((s) => s.value === v)?.label ?? v;
}

/** 步骤详情请求的四态：没选 / 在取 / 取到了 / 取失败。
 *  失败与「没取到所以是 null」必须可分辨——catch 里 setStep(null) 会把
 *  「取不到」演成「正在取」（永久转圈），比演成「没有」更难被发现。 */
type StepLoad =
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "ok"; data: Awaited<ReturnType<typeof reportApi.stepDetail>> }
  | { kind: "error"; failure: StepFailure };

/** 取不到的四种来路（D142）：以前只有一句「暂时取不到…点重试」，
 *  对着一个结构性缺失也喊「暂时」，人按十次重试还是那句话。 */
type StepFailure = "transient" | "gone" | "run_gone" | "denied";

/** 只认状态码与错误信封的 details，不正则匹配中文 message（D38 同口径）。
 *  两条 404 来路都得认：明细行缺 (`step_key` 在 details 里) 与报告本体没了
 *  （`{run_id}` 一条）在这一个调用点上撞进同一个 catch，而它们要说的话完全不同——
 *  列表页在缺 base 行时会用展开行归并出状态（report_services.py:250-254），
 *  明细端点却要精确匹配 (step_key,row_no)（:322-331），于是这一步**永远**读不到；
 *  而报告被回收时这一页还挂着上一次读到的内容（fetchOnce 只置 failed、不清 report）。 */
function stepFailureOf(e: unknown): StepFailure {
  if (!(e instanceof ApiErr)) return "transient"; // 断网/网关吞连接：没有状态码可依
  if (e.status === 403) return "denied";
  if (e.status === 404 || e.status === 410) {
    const d = e.details as { step_key?: unknown } | null;
    return typeof d?.step_key === "string" ? "gone" : "run_gone";
  }
  return "transient";
}

/** 每种来路的下一句话。`retry` = 递重试钮：只在「再试一次真的可能不同」时才递。
 *  缺明细行是数据本来就没有，喊重试是让人对着死路反复按（纪律 1）；
 *  权限则可能被人补回来，重新请求一次确实可能不同——那才是重试该出现的场合。 */
const STEP_FAIL_TEXT: Record<StepFailure, { message: (step: string) => string; description: string; retry: boolean }> = {
  transient: {
    message: (s) => "「" + s + "」这一步的详情暂时取不到",
    description: "报告正文没取到，可能是网络抖动或单步详情保存失败，点重试再看。",
    retry: true,
  },
  gone: {
    message: (s) => "「" + s + "」这一步的明细行本来就没有",
    description: "后端当面回了「不存在」：这一步只有展开行、没有第 0 行汇总"
      + "（后端注释明写 runner 可能这样落，report_services.py:250）。"
      + "明细这一路永远不会有了，跟网络无关——重试也不会变。步骤状态看左栏那一行。",
    retry: false,
  },
  run_gone: {
    message: () => "这份报告已经不在了",
    description: "后端当面回了「不存在」：报告本体已被回收或从未存在。"
      + "这一页上还画着上一次读到的内容，它已经不再是后端的事实。",
    retry: false,
  },
  denied: {
    message: (s) => "「" + s + "」这一步的详情读不了了",
    description: "这一页刚才读得到这份报告，现在这一路回了「没权限」——不是这一步的问题。"
      + "权限补回来之后点重试（或重新选这一步）才可能读到。",
    retry: true,
  },
};

// ── 「让 Pilot 总结失败原因」草稿的三道口径（D84 诚实切片）──
/** 失败步最多列几个：200 步的运行的草稿不能变 50KB 的prompt，超出部分明说没列。 */
const PILOT_STEP_CAP = 8;
/** 步骤级报错截到这么长：断言 actual 可能整份响应体。
 *  运行级报错不在这里——D425 起它随字段段交给 runPilotContext（RUN_ERROR_CLIP=300=
 *  run_record.error 列宽），本页这个常量只管步骤 detail 里那几句。 */
const PILOT_TEXT_CLIP = 500;
/** 整段草稿上限：与后端 MessageIn.content max_length=20000 对齐（backend/app/modules/agent/routes.py:33）。 */
const PILOT_DRAFT_MAX = 20000;

/** 截断加省略号；没超长原样返回（不给短文本尾巴上装饰）。 */
function clip(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function childKeys(steps: ReportStepSummary[]): Map<string, ReportStepSummary[]> {
  const m = new Map<string, ReportStepSummary[]>();
  for (const s of steps) {
    if (!s.parent_step_key) continue;
    const list = m.get(s.parent_step_key) ?? [];
    list.push(s);
    m.set(s.parent_step_key, list);
  }
  return m;
}

// D687：步骤树状态过滤的纯函数（对齐 MS ApiReportDetail 的 errorCode/unExecute v-if 腿）。
// 命中口径直接读步骤终态：「Error」= status==="error"（请求失败），「Pending」= status==="skip"
// （跳过）。不引入第二套状态词表——STEP_STATUSES 是唯一真相源（shared/runVocab.ts:77-85）。
// D1052：档名改回 MS ApiReportDetail.vue:28-89 的原文 All / Error / Pending / Console
// （web/.tmp/r5-aa-ms-detail-tabs.png 实测 1440 屏上就是 All Error Console）。
export type StepFilter = "all" | "error" | "skip" | "console";

/** 0133：MetricChart 的数据形状（MS MetricChart 的通过/失败/错误/跳过四段）。
 *  只从后端 stats 读，不自己造数：任一计数不是数字 / stats 缺失 → null（画「无指标数据」，
 *  不画 0）。total 用 stats.total（通过率分母口径），缺省回落四段之和。 */
export interface MetricCounts {
  pass: number;
  fail: number;
  skip: number;
  error: number;
  total: number;
}

export function metricCounts(stats: Record<string, unknown> | null | undefined): MetricCounts | null {
  if (!stats || typeof stats !== "object") return null;
  const nums: Record<"pass" | "fail" | "skip" | "error", number> = {
    pass: 0, fail: 0, skip: 0, error: 0,
  };
  for (const k of ["pass", "fail", "skip", "error"] as const) {
    const v = stats[k];
    if (v !== undefined && typeof v !== "number") return null;
    nums[k] = typeof v === "number" ? v : 0;
  }
  const sum = nums.pass + nums.fail + nums.skip + nums.error;
  const total = typeof stats.total === "number" ? stats.total : sum;
  if (total < 0) return null;
  return { ...nums, total: Math.max(total, sum) };
}

/** 0133：报告概览指标图（donut 四段：通过/失败/跳过/错误 + 图例计数）。
 *  分母为 0（或 stats 缺失）画「无指标数据」，不画 0%——与 PassRing 同一口径。 */
export function MetricChart({ stats }: { stats: Record<string, unknown> | null | undefined }) {
  const m = metricCounts(stats);
  if (!m || m.total <= 0) {
    return (
      <div data-testid="report-metric-chart" data-empty="1"
        className="tp-text-sm tp-tertiary">无指标数据</div>
    );
  }
  const R = 28;
  const C = 2 * Math.PI * R;
  const segs: Array<{ key: "pass" | "fail" | "skip" | "error"; color: string; label: string }> = [
    { key: "pass", color: "var(--tp-func-success)", label: "通过" },
    { key: "fail", color: "var(--tp-func-error)", label: "失败" },
    { key: "skip", color: "var(--tp-func-skip)", label: "跳过" },
    { key: "error", color: "var(--tp-func-error)", label: "错误" },
  ];
  // 可见四段之和 < total（total 含未归段）时，把差额留作底轨（不编颜色）。
  const denom = Math.max(m.total, m.pass + m.fail + m.skip + m.error, 1);
  let offset = 0;
  return (
    <div data-testid="report-metric-chart" style={{ display: "flex", alignItems: "center", gap: 14 }}>
      <svg width={72} height={72} viewBox="0 0 72 72" role="img" aria-label="步骤结果分布">
        <circle cx={36} cy={36} r={R} fill="none" stroke="var(--tp-split)" strokeWidth={10} />
        {segs.map((s) => {
          const v = m[s.key];
          if (v <= 0) return null;
          const len = (v / denom) * C;
          const el = (
            <circle key={s.key} data-testid={"metric-seg-" + s.key} cx={36} cy={36} r={R}
              fill="none" stroke={s.color} strokeWidth={10}
              strokeDasharray={len + " " + (C - len)}
              strokeDashoffset={-offset}
              transform="rotate(-90 36 36)" />
          );
          offset += len;
          return el;
        })}
      </svg>
      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        {segs.map((s) => (
          <span key={s.key} className="tp-text-xs" data-testid={"metric-legend-" + s.key}>
            <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: "var(--tp-radius-xs)",
              background: s.color, marginRight: 4 }} />
            {s.label} {m[s.key]}
          </span>
        ))}
      </div>
    </div>
  );
}

// D871：MS MetricChart 右侧三格（失败 / 成功断言 / 请求）里，「成功断言」「请求」两格的
// 本地数据腿。**不新增后端字段**——report.steps 的 assertions_passed/assertions_total
// （0140 导出用，后端从 row_no=0 的 detail 现算）与 request_method/request_url 已经是
// 同一份快照的逐步骤事实，汇总只是把它们加起来。
//
// 口径（照实写，不改后端定义）：
//   · assertions_total 是「该节点基准行里带 passed 键的断言条数」；数据集展开行（row_no>0）
//     的 detail 不进摘要（report_services.py:584），所以这里的合计是**节点基准行**口径，
//     不等于逐数据行断言总数——页面只写「成功断言」，不宣称「全部数据行」。
//   · requests = 带 request_method 或 request_url 的 steps 行数。**按步骤摘要的请求字段计**：
//     一条 steps 行对应一个节点，数据集展开行（row_no>0）已折叠、不计入；UI/ADB 步骤的
//     detail.request 是元数据占位（无 method/url），不算请求。不是从网络层抓的精确 HTTP 次数。
//   · 老载荷没有这些键（0140 前落库）→ 整格画「—」，**不画 0**：缺字段不是零次请求。
export interface StepMetricSummary {
  assertionsPassed: number | null;
  assertionsTotal: number | null;
  requests: number | null;
}

export function stepMetricSummary(steps: ReportStepSummary[] | null | undefined): StepMetricSummary {
  const empty: StepMetricSummary = { assertionsPassed: null, assertionsTotal: null, requests: null };
  if (!Array.isArray(steps) || steps.length === 0) return empty;
  let passed = 0, total = 0, hasAssert = false;
  for (const s of steps) {
    if (typeof s.assertions_total !== "number" || typeof s.assertions_passed !== "number") continue;
    hasAssert = true;
    total += s.assertions_total;
    passed += s.assertions_passed;
  }
  let requests: number | null = null;
  for (const s of steps) {
    // 用「键在不在」区分老载荷与新载荷：新载荷里非请求步的这两个键是 null（明确的「无请求」）。
    if (!("request_method" in s) && !("request_url" in s)) continue;
    if (requests === null) requests = 0;
    if (s.request_method || s.request_url) requests += 1;
  }
  return {
    // 「采到 0 条断言」是事实（如只有空断言列表的步骤），照样画 0 / 0；没采集才是「—」。
    assertionsPassed: hasAssert ? passed : null,
    assertionsTotal: hasAssert ? total : null,
    requests,
  };
}

/**
 * D871：MS MetricChart 的「失败」格：((error / total) * 100).toFixed(0) + '%'
 * （MetricChart.vue:317-319）。本地 stats.error 是「请求失败」步数、stats.fail 是
 * 「断言失败」步数，**两者不是一回事**；照 MS 的公式取 error/total，因此标签写
 * 「请求失败率」，不写会让人读成断言失败率的「失败率」。total ≤ 0 画「—」不画 0%。
 */
export function errorRateText(stats: Record<string, unknown> | null | undefined): string | null {
  if (!stats) return null;
  const total = Number(stats.total);
  const error = Number(stats.error);
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(error)) return null;
  return ((error / total) * 100).toFixed(0) + "%";
}

/** D871：把上面三格挂在指标图旁（成功断言 / 请求 / 请求失败率）。缺数据画「—」。 */
export function StepMetricTiles({ steps, stats }: {
  steps: ReportStepSummary[] | null | undefined;
  stats: Record<string, unknown> | null | undefined;
}) {
  const m = stepMetricSummary(steps);
  const rate = errorRateText(stats);
  const tiles: Array<{ id: string; label: string; value: string; hint?: string }> = [
    { id: "report-metric-assertions", label: "成功断言",
      value: m.assertionsTotal == null ? "—" : m.assertionsPassed + " / " + m.assertionsTotal },
    { id: "report-metric-requests", label: "请求",
      value: m.requests == null ? "—" : String(m.requests),
      hint: "按步骤摘要中带请求方法/地址的步骤数计（数据集展开行已折叠）" },
    { id: "report-metric-fail-rate", label: "请求失败率", value: rate ?? "—" },
  ];
  return (
    <div style={{ display: "flex", gap: 24, alignItems: "center", flexWrap: "wrap" }}>
      {tiles.map((t) => (
        <div key={t.id} data-testid={t.id} title={t.hint}
          style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span className="tp-text-xs tp-tertiary">{t.label}</span>
          <span className="tp-mono" style={{ fontSize: 18, lineHeight: "24px" }}>{t.value}</span>
        </div>
      ))}
    </div>
  );
}

// D687：步骤树状态过滤的纯函数（对齐 MS ApiReportDetail 的 errorCode/unExecute v-if 腿）。
export function filterStepRows(steps: ReportStepSummary[], f: StepFilter): ReportStepSummary[] {
  if (f === "all" || f === "console") return steps;
  const byKey = new Map(steps.map((s) => [s.step_key, s]));
  const keep = new Set<string>();
  for (const s of steps) {
    if (s.status !== f) continue;
    // 自身 + 一路向上的祖先都进保留集（parent_step_key 缺失即止，防环：seen 兜底）。
    let cur: ReportStepSummary | undefined = s;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.step_key)) {
      seen.add(cur.step_key);
      keep.add(cur.step_key);
      cur = cur.parent_step_key ? byKey.get(cur.parent_step_key) : undefined;
    }
  }
  return steps.filter((s) => keep.has(s.step_key));
}

function StepTree(props: {
  steps: ReportStepSummary[]; active: string | null; onPick: (k: string) => void;
  hints: Record<string, StepTreeHint>;
  /** D682 ⑤：这一场执行的所有「已知问题」标记（用来给失败的行挂「已知」徽标）。 */
  marks: StepKnownIssue[];
}) {
  const byParent = useMemo(() => childKeys(props.steps), [props.steps]);
  const rows: Array<{ s: ReportStepSummary; depth: number; parentKind: string | null }> = [];
  const rec = (parent: string | null, depth: number, parentKind: string | null) => {
    const list = parent === null
      ? props.steps.filter((s) => !s.parent_step_key)
      : byParent.get(parent) ?? [];
    // 后端按 step_key 字母序返回（report_services.py:248），执行顺序在这一步捡回来：
    // 图上读得到的按图上的序，读不到的（独立 UI 运行的命令行）保持原序排在后面。
    const ordered = orderKeysByHints(list.map((s) => s.step_key), props.hints);
    const byKey = new Map(list.map((s) => [s.step_key, s]));
    for (const key of ordered) {
      const s = byKey.get(key);
      if (!s) continue;
      rows.push({ s, depth, parentKind });
      rec(s.step_key, depth + 1, s.kind);
    }
  };
  rec(null, 0, null);
  return (
    // 这里曾经自带 overflow:auto，而外层 Card body 也在滚 —— 两层滚动条叠在一起，
    // 滚到底要再滚一次才能看到下一段。滚动所有权归外层（ScrollArea），本组件只画行。
    <div>
      {rows.map(({ s, depth, parentKind }) => {
        const m = vocabMeta(STEP_STATUSES, s.status);
        return (
          <div key={s.step_key + ":" + s.row_no} data-testid="report-step-row"
            data-key={s.step_key} data-status={s.status}
            onClick={() => props.onPick(s.step_key)}
            style={{
              display: "flex", gap: 6, alignItems: "center", cursor: "pointer",
              padding: "4px 8px 4px " + (8 + depth * 14) + "px",
              background: props.active === s.step_key ? tpv.bg.selected : undefined,
            }}>
            <Typography.Text className="tp-text-sm" style={{ flex: 1, minWidth: 0 }}
              ellipsis={{ tooltip: s.step_key }}>
              {/* UI 命令行不能顶著用例名（7 行逐字相同的树读不出哪行是哪条命令），
                  非 UI 步空 subject_name 时退图上的节点名（画布早就显示着它），
                  规则在 ui/debugRows.stepTreeLabel，纯函数有 vitest 钉着 */}
              {stepTreeLabel(s, parentKind, props.hints[s.step_key]?.name)}
            </Typography.Text>
            {/* 数据集步：行进度 3/10（§11.7.4 折叠语义：一行看完整个展开） */}
            {s.total_rows != null && s.total_rows > 0 && (
              <Typography.Text type="secondary" className="tp-text-xs tp-mono">
                {(s.pass_rows ?? 0) + "/" + s.total_rows}
              </Typography.Text>
            )}
            {/* D682 ⑤：已认过的失败在导航里就说出口（判断与整句见 StepKnownIssue/knownIssueState）。 */}
            <StepKnownIssueBadge rows={props.marks} stepKey={s.step_key} />
            <Tag color={m.color} style={{ marginInlineEnd: 0 }}>{m.label}</Tag>
          </div>
        );
      })}
    </div>
  );
}

/** 制品取字节的三态：没取到 ≠ 取到了（装成绿图正是本任务要防的失败模式）。 */
type BlobLoad = { kind: "loading" } | { kind: "ok"; url: string } | { kind: "error"; message: string };

/**
 * SCREENSHOT 制品：带鉴权 fetch → objectURL → <img> 内联（R107 + T8 魔数嗅探）。
 * 裸 href 点开是 401（Step 0 实测），objectURL 是唯一既带 token 又能内联渲染的路。
 * 取字节失败就如实报错 + 重试，**不许**留一张碎图标或装绿。
 */
function ArtifactImage({ runId, pid, name }: { runId: string; pid: string; name: string }) {
  const [st, setSt] = useState<BlobLoad>({ kind: "loading" });
  const urlRef = useRef<string | null>(null);
  const load = useCallback(() => {
    let dead = false;
    setSt({ kind: "loading" });
    fetchArtifactBlob(runId, name, { projectId: pid })
      .then((url) => {
        if (dead) { URL.revokeObjectURL(url); return; }
        urlRef.current = url;
        setSt({ kind: "ok", url });
      })
      .catch((e: unknown) => {
        if (!dead) setSt({ kind: "error", message: (e as Error)?.message ?? "截图取不到" });
      });
    return () => { dead = true; };
  }, [runId, pid, name]);
  useEffect(() => load(), [load]);
  // 卸载收尾：objectURL 的生命周期跟着这张图，不 leak 到整个报告页
  useEffect(() => () => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
  }, []);
  // 蓝图 §报告详情 :1544「截图灯箱全屏遮罩,S3」：点缩略图开页内灯箱，不再开新标签页。
  const [lightbox, setLightbox] = useState(false);
  // Esc 挂 window（CommandPalette 同款）：关窗不押「焦点恰好还在缩略图上」
  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setLightbox(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox]);
  if (st.kind === "loading") {
    return <Typography.Text className="tp-text-sm" type="secondary" data-testid="report-artifact-img-loading">截图加载中…</Typography.Text>;
  }
  if (st.kind === "error") {
    return <Alert type="warning" showIcon data-testid="report-artifact-img-error"
      message="截图取不到" description={st.message}
      action={<Button size="small" onClick={() => load()}>重试</Button>} />;
  }
  return (
    <>
      <a onClick={() => setLightbox(true)}
        title="点击放大查看" data-testid="report-artifact-img-open">
        {/* naturalWidth>0 由 e2e 钉：src 拼错的碎图标不许演绿（纪律 1） */}
        <img data-testid="report-artifact-img" src={st.url} alt={"失败截图 " + name}
          style={{ maxWidth: "100%", borderRadius: "var(--tp-radius-lg)", display: "block" }} />
      </a>
      {lightbox && (
        <div role="dialog" aria-label={"失败截图 " + name}
          data-testid="report-artifact-lightbox"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setLightbox(false); }}
          style={{
            position: "fixed", inset: 0, zIndex: 1000, background: tpv.mask,
            display: "flex", alignItems: "center", justifyContent: "center",
          }}>
          <div style={{ position: "relative", background: tpv.bg.container, borderRadius: "var(--tp-radius-xxl)",
            padding: 8, boxShadow: tpv.shadow.s3 }}>
            <img data-testid="report-artifact-lightbox-img" src={st.url}
              alt={"失败截图 " + name}
              style={{ maxWidth: "88vw", maxHeight: "84dvh", objectFit: "contain", display: "block" }} />
            <Button size="small" shape="circle" icon={<CloseOutlined />} aria-label="关闭截图"
              data-testid="report-artifact-lightbox-close"
              onClick={() => setLightbox(false)}
              style={{ position: "absolute", top: 6, right: 6 }} />
            {/* 「看原图」只活在灯箱里：缩略图那一下必须落在灯箱上，不能有跳过它的第二条路 */}
            <Typography.Text className="tp-text-sm" style={{ display: "block", marginTop: 6, textAlign: "right" }}>
              <a href={st.url} target="_blank" rel="noreferrer"
                data-testid="report-artifact-lightbox-origin">看原图</a>
            </Typography.Text>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * 非截图制品：仍是链接，但点击走同一个带鉴权 fetch（裸 href 点开就是 401）。
 * objectURL 给新标签页留出加载时间后再回收——立刻 revoke 会把刚打开的标签页
 * 变成 about:blank，那等于没修。
 */
function ArtifactLink({ runId, pid, name, label }:
  { runId: string; pid: string; name: string; label: string }) {
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    try {
      const url = await fetchArtifactBlob(runId, name, { projectId: pid });
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e: unknown) {
      // 与 client.ts 同口径：取不到要 toast 说清楚；401 已在 fetchArtifactBlob 里登出
      const m = (e as Error)?.message;
      if (m) message.error(m);
    } finally {
      setBusy(false);
    }
  };
  return (
    <a data-testid="report-artifact-link" onClick={() => void open()}
      style={busy ? { opacity: 0.5, pointerEvents: "none" } : undefined}>
      {label}
    </a>
  );
}

function Detail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { project, user } = useAuth();
  const pid = project!.id;
  // D1673：报告详情三栏的「步骤」列原为 300px 定宽不可拖（#/reports/:id 左列是步骤清单）。
  // 同一把 px 拖拽尺子：默认 300 保原版式，下限 200 仍放得下「步骤名 + 状态点」两行，
  // 上限 480 与主从页同尺（1440 展开主区 1248 = 300 步骤 + 12 间距 + 504 画布 + 12 + 420 详情，
  // 480 时画布仍余 324 不塌）；窄档（≤1200）不另定宽——此页原无窄屏分支，保持同列。
  const narrow = useNarrowLayout();
  const stepsResize = useResizableSide({
    storageKey: "report-detail.steps.width",
    defaultWidth: 300,
    minWidth: 200,
    maxWidth: 480,
    projectId: pid,
    label: "调整步骤清单宽度",
    enabled: !narrow,
  });
  // D1675：右侧「步骤详情」卡（选中步骤时展开）原 420px 定宽不可拖。右栏是反方向的同一把尺子
  // （invert：往左拖变宽）。下限 320：请求/响应只剩 4 行 JSON 宽度的最窄可读；上限 560：
  // 1440 展开态 1248 - 300(步骤) - 24(两道 12 列距) - 560 = 364 仍给结果画布留出可看的宽度，
  // 超过就该先收步骤列了。默认 420 原样。
  const detailResize = useResizableSide({
    storageKey: "report-detail.detail.width",
    defaultWidth: 420,
    minWidth: 320,
    maxWidth: 560,
    projectId: pid,
    label: "调整步骤详情栏宽度",
    invert: true,
    enabled: !narrow,
  });
  // 走 D1670 的同一口径：窄档（≤1200）两栏从不放开拖拽——1024 容器只有 832，
  // 用户在这台机器上拖过的 480+560 两只会在窄屏把结果画布挤到 0。窄档回到拖前原版式
  // 300 / 420（此页在 D1673 之前的固定宽度），也不渲染把手（和 datasets/MasterDetail 同款）。
  const stepsWidth = narrow ? 300 : stepsResize.width;
  const detailWidth = narrow ? 420 : detailResize.width;
  // 重跑是写操作（POST /runs/{id}/rerun-step，perm=scenario:run）：缺位整钮不渲染。
  // 口径抄 schedules.tsx:479 / notifyChannels.tsx:403 的 `{canCreate && <Button/>}`——
  // 写入口隐藏不是禁用（uiCaseDetail.tsx:13 同款），禁用了又不说原因才是 §13 纪律 1 的假门。
  const perms = patternsForProject(project, user?.is_system_admin);
  const canRerun = can(perms, "scenario:run");
  // 分享是写副作用（创建链接），缺位不渲染（同 canRerun 口径）。
  const canShare = can(perms, "share:link:create");
  // P1⑧ 导出报告是纯前端工具（渲染已有报告数据），门票 = 报告读位 api:run:read（与页面同票）。
  const canRead = can(perms, "api:run:read");
  const [report, setReport] = useState<ReportDetailData | null>(null);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [step, setStep] = useState<StepLoad>({ kind: "none" });
  const [rerunning, setRerunning] = useState(false);
  const [rerunBatch, setRerunBatch] = useState(false);
  const [pilotBusy, setPilotBusy] = useState(false);
  // D687：步骤树按状态过滤（对齐 MS ApiReportDetail 的「Error / Pending」v-if 腿）。
  // 诚实口径：本仓步骤没有 error_code/un_execute 这两个 MS 专有列，等价物就是步骤终态——
  // 「Error」= status==="error"（请求失败，STEP_STATUSES 词表），「Pending」= status==="skip"
  // （跳过）。过滤只作用于左树展示，不动右栏选中态与画布（见下方 filter 的 useEffect 兜底）。
  // D1052：档名照 MS ApiReportDetail.vue:28-89 原文 All / Error / Pending / Console；
  // 条件显示（报告里没有该类步就不画）与 P1-12 的 Console 条件仍是本站既有裁定。
  const [stepFilter, setStepFilter] = useState<StepFilter>("all");
  // D422 §4.8.3 消费端（D425 排位依赖的那份读模型）：flaky 推断只在详情页取——
  // 单份报告一次请求；列表侧不拉（⋯ 逐行拉它既贵又会被读成「这一行的稳定性」，D425 §4）。
  const [flaky, setFlaky] = useState<FlakyOut | null>(null);
  const sceneApiStore = useSceneApi();
  const loadReport = useSceneStore((s) => s.loadReport);
  const selectedKey = useSceneStore((s) => s.selectedKey);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchOnce = useCallback(async (): Promise<ReportDetailData | null> => {
    if (!id) return null;
    try {
      const r = await reportApi.get(pid, id);
      setFailed(false);
      return r;
    } catch {
      setFailed(true);
      return null;
    }
  }, [pid, id]);

  useEffect(() => {
    let dead = false;
    const tick = async () => {
      const r = await fetchOnce();
      if (dead || !r) return;
      setReport(r);
      // running/queued：轮询到终态（执行还活着，报告页面跟着长）
      if (r.status === "running" || r.status === "queued") {
        timerRef.current = setTimeout(() => void tick(), 1500);
      }
    };
    void tick();
    return () => { dead = true; if (timerRef.current) clearTimeout(timerRef.current); };
  }, [fetchOnce]);

  // D682 ⑤：这一步被认成已知问题了吗。真相只有服务端那一份（report.known_issues），
  // 这里那一格是它的镜像 + 本地刚写完的那一次：
  // · 载荷换了（首次装载 / running 报告的轮询）⇒ 整份跟服务端走，别人的标记也这样进来；
  // · 人刚标完 / 撤销完 ⇒ 就地改这一行，不重拉报告。
  // 不重拉的理由是副作用：重拉会换掉 summary_graph 的对象引用，下面 :392 那条
  // 「引用变了才灌画布」的守卫必然放行 ⇒ setActive(null) ⇒ 人刚标完右栏的选中步就没了。
  const [marks, setMarks] = useState<StepKnownIssue[]>([]);
  const marksSrcRef = useRef<StepKnownIssue[] | null>(null);
  useEffect(() => {
    const src = report?.known_issues ?? null;
    if (src === marksSrcRef.current) return; // 同一份载荷（同一轮询/同一次渲染）不覆盖本地那笔
    marksSrcRef.current = src;
    setMarks(src ? [...src] : []);
  }, [report]);
  const applyMark = useCallback((stepKey: string, rowNo: number, row: StepKnownIssue | null) => {
    setMarks((prev) => {
      const next = prev.filter((m) => !(m.step_key === stepKey && (m.row_no ?? 0) === rowNo));
      return row ? [...next, row] : next;
    });
  }, []);

  // 只读画布装载：summary_graph 变化才灌（每次轮询都换引用会白白重算布局）
  const sgRef = useRef<unknown>(undefined);
  useEffect(() => {
    if (!report?.summary_graph || report.summary_graph === sgRef.current) return;
    sgRef.current = report.summary_graph;
    loadReport(pid, report.summary_graph);
    setActive(null);
  }, [report, pid, loadReport]);

  // 首次装载自动选中第一个失败步（重跑按钮第一眼就有对象；没有失败步就不装选）
  useEffect(() => {
    if (!report || active) return;
    const bad = report.steps.find((s) => s.row_no === 0
      && (s.status === "fail" || s.status === "error"));
    if (bad) setActive(bad.step_key);
  }, [report, active]);

  // 画布点击 → store.selectedKey → 右栏联动（一条选中态，两边共用）
  useEffect(() => { if (selectedKey) setActive(selectedKey); }, [selectedKey]);

  // D422 §4.8.3：详情第一次加载成功后拉一次 flaky 推断（同对象时间窗的读模型，
  // 一次点击/一次报告一次请求；轮询新快照不重拉——窗口的结论不随轮询变）。
  // 客户端 silent、失败或非 2xx ⇒ flaky 保持 null ⇒ 整块徽标不渲染，页面照常。
  // 这里**不加**「什么算跑完了」的前端判定集合——那是第二套口径；值不值得展示由后端 suspect 说了算。
  const flakyTriedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!report || !id || flakyTriedRef.current === id) return;
    flakyTriedRef.current = id;
    let dead = false;
    failureApi.flaky(pid, id)
      .then((f) => { if (!dead) setFlaky(f); })
      .catch(() => { /* 拉不到就没有徽标（宁缺不编），不打扰页面、不重试 */ });
    return () => { dead = true; };
  }, [report, pid, id]);

  const loadStep = useCallback(() => {
    if (!active || !id) { setStep({ kind: "none" }); return; }
    let dead = false;
    setStep({ kind: "loading" });
    reportApi.stepDetail({ project_id: pid, run_id: id, step_key: active })
      .then((d) => { if (!dead) setStep({ kind: "ok", data: d }); })
      // 失败 ≠ 没选中：左栏选中态不动（选的确实是那一行），右栏如实说取不到 + 给重试
      .catch((e: unknown) => { if (!dead) setStep({ kind: "error", failure: stepFailureOf(e) }); });
    return () => { dead = true; };
  }, [active, id, pid]);

  useEffect(() => loadStep(), [loadStep]);

  // 左树的顺序与名字：读这一份报告自己的 summary_graph 快照（画布用的就是同一份），
  // 不 join 资产表——资产 purge 后这里照样读得出（§14 自包含）。
  // 位置在 early return 之前：hook 不能有条件跑（下面两条 return 会跳过它）。
  const treeHints = useMemo(() => stepTreeHints(report?.summary_graph), [report?.summary_graph]);

  // D687：报告载荷换了（首次装载 / running 轮询）⇒ 过滤回「全部」，不把上一份报告的
  // 过滤状态带到下一份（与 marks 的「载荷换就跟服务端走」同一条纪律）。
  const reportIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (report && reportIdRef.current !== report.id) { reportIdRef.current = report.id; setStepFilter("all"); }
  }, [report]);

  if (failed && !report) {
    return <Alert type="error" showIcon message="报告没取到"
      description="链接可能过期、报告属于别的项目，或网络不通" style={{ margin: 24 }} />;
  }
  if (!report) return <SkeletonDetail testId="report-loading" rows={6} />;

  const st = vocabMeta(STATUSES, report.status);
  // D687：过滤选项**条件显示**（对齐 MS ApiReportDetail 的 v-if）：报告里根本没有
  // error/skip 步时，对应的过滤项不画——画一个永远筛出空集的死钮是假入口。
  const hasErrorStep = report.steps.some((s) => s.status === "error");
  const hasSkipStep = report.steps.some((s) => s.status === "skip");
  const stepFilterVisible = hasErrorStep || hasSkipStep;
  // P1-12：console Tab（MS ApiReportDetail 的 console 腿）。只有后端真给了日志块才画
  // 「Console」选项；老响应 / 归档报告没有这一键时保持原样（不画永远筛出空集的死钮）。
  const consoleEntries = report.console ?? [];
  const hasConsole = consoleEntries.length > 0 || report.console_archived === true;
  const filterGroupVisible = stepFilterVisible || hasConsole;
  const visibleSteps = stepFilter === "all" || stepFilter === "console"
    ? report.steps : filterStepRows(report.steps, stepFilter);
  const trig = TRIGGERS[report.trigger] ?? { icon: "?", label: report.trigger, color: "default" as const };
  const subjType = SUBJECT_TYPES[report.subject_type]; // 未知类型渲染原文，绝不回落成「接口」（R112）
  // L-1：概览卡标题里的对象名 = 回用例/场景详情的去处。路由与前缀的唯一真相源是
  // shared/subjectRoute.ts（`api_case` / `perf_case` 没有详情路由 → 它返回 null → 画纯文本；
  // 编一个 href 让人吃了 404 再返回首页，比少一个链接坏得多）。
  // 权限按**对象类型**取读位（subjectReadPerm 与路由表同表同批登记，加一类不会漏一位）：
  // 报告详情本身的门票是 api:run:read，一个人完全可能读得动报告却读不动那条用例 ——
  // 那种情况下链接画出来就是必吃 403 的假门，而口径是无权限的入口不渲染（不是置灰）。
  const subjHref = subjectHref(report.subject_type, report.subject_id);
  const subjPerm = subjectReadPerm(report.subject_type);
  const subjLink = subjHref !== null && subjPerm !== null && can(perms, subjPerm) ? "#" + subjHref : null;
  // D1054：P1-5 裁定 A 的显示名在详情页也要跟上 —— 报告重命名后列表读 title（reports.tsx
  // `r.title ?? r.subject_name`），详情页顶部却一直只读 subject_name 快照，改完名回到这页像没改。
  // title 是纯展示叠加层，run_record 的 subject_name 快照仍逐字可追溯；title 为空（后端 strip 后
  // 落 None，这里再兜一层空串）才回落快照名。只动「报告名」这一处，步骤/对象名的 subject_name 不改。
  const reportName = report.title?.trim() || report.subject_name;
  const activeStep0 = report.steps.find((s) => s.step_key === active && s.row_no === 0);
  // R103：命令行不可单步重跑——单独重放第 3 个 click（前面没导航）必然红，那是假红。
  // 命令行 = 汇总节点（kind=ui_case/adb_case）的子女行；重跑只认汇总节点（vars_snapshot 现成）。
  const parentKind = activeStep0?.parent_step_key
    ? report.steps.find((s) => s.step_key === activeStep0.parent_step_key && s.row_no === 0)?.kind
    : undefined;
  // 展示与重跑共用这条判据（D154 补 adb 腿）：命令行既不是 summary_graph 节点，
  // run_single_step 只能回 409 snapshot_missing——钮亮着就是让人去撞那堵墙。
  const isCmdRow = !!activeStep0 && (parentKind === "ui_case" || parentKind === "adb_case");
  // D421：「什么时候可点 / 为什么不可点」抽成纯函数（reportDetailState.ts），桶的出处在
  // 那里逐条注明。这里只喂料：选中步 + 命令行判据 + 「报告里有没有步骤级失败」。
  // failedTopKeys 的口径（row_no=0、无父、fail/error）与批处理腿同一条，不另造第三套。
  const failedTopKeys = report.steps
    .filter((s) => s.row_no === 0 && !s.parent_step_key
      && (s.status === "fail" || s.status === "error"))
    .map((s) => s.step_key);
  const rerunAvail = rerunStepAvailability({
    runStatus: report.status,
    reportError: report.error,
    selected: activeStep0 ? { status: activeStep0.status } : null,
    selectedParentKind: parentKind,
    hasFailStep: failedTopKeys.length > 0,
  });
  const rerunnable = !rerunAvail.disabled;
  // D682 ③：失败步「提缺陷」。权限位与「为什么不可点」分两层，各管各的：
  // 无 defect:defect:create → 整钮**不渲染**（写入口隐藏不是禁用，同 canRerun / canShare）；
  // 有权限但当前选中的步还不可提 → disabled + Tooltip 说原因（禁而不说就是假门）。
  const canCreateDefect = can(perms, "defect:defect:create");
  // D682 ⑤：「标记为已知问题」的写位。选 `api:run:update` 与两个候选位的账算在后端
  // `compare_services.py`（:read 会让只读角色改数据；known_issue 这种非词表动词会让 MEMBER
  // 整个拿不到，而「这一步我们认过了」正是测试工程师天天要做的事）。
  // 缺位 ⇒ 两颗写钮不渲染，但**已标的那条说明照样画**：读它是排查用的事实，不是写权限的奖品。
  const canWriteKnownIssue = can(perms, "api:run:update");
  // 传给草稿的步 = 选中步的 row_no=0 汇总行。这不是「挑了一行」而是后端口径：
  // `report_get` 把数据集步**折叠成一个节点**、row_no>0 只贡献 pass_rows/total_rows
  // （backend/app/modules/execution/report_services.py:357-383），所以「这一步没过」
  // 这件事的权威行号就是 0；缺陷指针 (run_id, step_key, row_no) 因此永远指得到。
  const defectAvail = defectEntryAvailability({
    selected: activeStep0 ? { status: activeStep0.status } : null,
    detailKind: step.kind,
  });
  const stepArtifacts = (report.artifacts ?? []).filter((a) => !active || a.step_key === active);
  const rerunOf = (report.stats as { rerun_of?: string; rerun_step?: string } | null)?.rerun_of;
  // D336（审计 A7′）「只重跑失败」的批处理腿。判据与后端 `_rerun_failed_targets` 同源：
  // 顶层（parent_step_key 为空）的 row_no=0 汇总行里 fold 后 fail/error 的那些（failedTopKeys）。
  // 顶层这条不能用 isCmdRow 的 kind 判据替代——命令行只是「父节点是 ui_case/adb_case」那一类，
  // 循环/集合容器的子女同样是顶层以下、后端不会重跑的（那里是 summary_graph 的非顶层节点）。
  // 不另加「运行终态」门：可选步骤失败时运行仍是 passed，那种失败步照样值得重跑。
  // 整跑的家是任务中心（task_rerun 按 subject_type 分派三域），这里只服务场景报告：
  // ui/adb 报告的步骤没有引擎引用，后端只会回 422 rerun_unsupported —— 入口就不该出现。
  const canRerunFailed = canRerun && report.subject_type === "scenario";
  // D143：Pilot 出口门——有失败汇总行或运行级报错才成立（WHY 见渲染处注释）
  const pilotApplies = report.steps.some((s) => s.row_no === 0
    && (s.status === "fail" || s.status === "error")) || !!report.error;

  const rerun = async () => {
    if (!active || !id || !rerunnable) return;
    setRerunning(true);
    try {
      const out = await sceneApi.rerunStep(id, { project_id: pid, step_key: active });
      message.success("步骤重跑完成，已跳到新报告");
      nav("/reports/" + out.run_id);
    } catch {
      /* client 已 toast（snapshot_missing 等），留在本页，历史不动 */
    } finally { setRerunning(false); }
  };

  // D336：一步一份新报告 ⇒ 没有「跳到新报告」这一步（跳哪条都是撒谎），改成留在本页报数。
  // run_id 为空的子项是「这一步没出生」（快照不足，后端在建 run 前挡住），必须单独数出来：
  // 只报「重跑了 N 步」会把 3 步里 1 步没跑成静默说成 3 步全跑。
  const rerunAllFailed = async () => {
    if (!id || !canRerunFailed || failedTopKeys.length === 0) return;
    setRerunBatch(true);
    try {
      const out = await sceneApi.rerunFailed(id, { project_id: pid });
      const deadSteps = out.runs.filter((r) => !r.run_id).map((r) => r.step_key);
      const passed = out.runs.filter((r) => r.run_id && r.status === "passed").length;
      message.success("已重跑 " + out.runs.filter((r) => r.run_id).length + " 个失败步骤"
        + "（其中 " + passed + " 步这次通过），各出一份新报告"
        + (deadSteps.length > 0
            ? "；" + deadSteps.length + " 步缺快照没能重跑：" + deadSteps.slice(0, 3).join("、")
              + (deadSteps.length > 3 ? "…" : "")
            : "")
        + (out.not_rerun_skipped > 0
            ? "；" + out.not_rerun_skipped + " 个未执行步骤不随失败步重跑" : ""));
    } catch {
      /* client 已 toast（nothing_to_rerun / rerun_unsupported），历史不动 */
    } finally { setRerunBatch(false); }
  };

  // D84 报告详情触点（§11.5.9 六触点之一）：预填不偷发——把上下文拼成草稿，
  // seedDraft 落进 Pilot 悬浮窗的输入框，人过目后自己按发送。
  // 现状（D425 §1 拆掉旧注释里「协议变更待业主裁」那句假话）：预填草稿是纯客户端字符串，
  // 不碰 sessions 协议、不建会话、不发消息——「加 context 字段」根本不在本触点的做事清单里，
  // 没有事情在等裁。
  // D425 §2：run 行字段段（对象/状态/失败类型+建议/稳定性/ID/环境/报错）交
  // agent/runPilotContext.buildRunPilotDraft——与 runs.tsx 共用的草稿字段口径只许有一份；
  // 步骤树富上下文（顶层失败步 + 按需取单步 detail 报错原文）是报告页独有形态，
  // 拼在它的输出之后。归因段与 flaky 段是本页相对 D84 旧草稿的净新增。
  const askPilot = async () => {
    if (!id) return;
    setPilotBusy(true);
    try {
      // 失败步口径与「自动选中」同源：顶层汇总行（row_no=0）的 fail/error。
      // 数据集的按行明细（row_no>0）是同一节点的展开，不重复占额度。
      const bad = report.steps.filter((s) => s.row_no === 0
        && (s.status === "fail" || s.status === "error"));
      const shown = bad.slice(0, PILOT_STEP_CAP);
      // 报错文本不在 ReportStepSummary 上（类型里没有这字段），只有单步 detail 里
      // 才有真数据：按需取列出这几步的详情，取不到/为空就整行省略（宁缺不编）。
      const errs = await Promise.all(shown.map(async (s) => {
        try {
          const d = await reportApi.stepDetail({ project_id: pid, run_id: id, step_key: s.step_key });
          const e = (d.detail as StepDetailExtra | null)?.error;
          return typeof e === "string" && e !== "" ? e : null;
        } catch { return null; }
      }));
      // run 行字段段一份不许有第二份：详情投影（ReportGetOut）的 failure_kind 与
      // 列表同源（D422 归因列），None = 未判定（含存量行）→ 走「未分类」话术，
      // 不是「无失败」，也不编一个键。
      // voice 三处覆写是**冻结口径**（AGENTS.md「诚实口径的句子一字不动」）：
      // 报告页从 D84 起就自称「这份运行报告 / 报告对象 / 报告 ID」，锚点句与键名
      // 被 reportDetail.test.tsx 与 e2e/pilotDraft.spec.mjs 逐字钉死，改一个字就是
      // 把已交付的承诺偷偷换掉。字段面（归因/稳定性/环境/报错）共用，称呼各说各话。
      const head = buildRunPilotDraft({
        id: report.id,
        subject_name: report.subject_name,
        subject_type: report.subject_type,
        status: report.status,
        env_name: report.env_name,
        error: report.error,
        failure_kind: report.failure_kind,
      }, flaky ?? null, {
        ask: "请帮我总结这份运行报告的失败原因。",
        subjectLabel: "报告对象：",
        idLabel: "报告 ID：",
      });
      const rich: string[] = [];
      if (bad.length > 0) {
        // 截断口径说在明面上：列出前 N 个 + 总数，剩下几个没列也讲出来
        rich.push(bad.length > shown.length
          ? "失败步骤（共 " + bad.length + " 个，只列前 " + shown.length + " 个）："
          : "失败步骤（共 " + bad.length + " 个）：");
        shown.forEach((s, i) => {
          const sParentKind = s.parent_step_key
            ? report.steps.find((p) => p.step_key === s.parent_step_key && p.row_no === 0)?.kind ?? null
            : null;
          rich.push((i + 1) + ". " + stepTreeLabel(s, sParentKind, treeHints[s.step_key]?.name)
            + " · " + s.kind
            + " · " + (STEP_STATUSES[s.status]?.label ?? s.status));
          if (errs[i]) rich.push("   报错：" + clip(errs[i]!, PILOT_TEXT_CLIP));
        });
      }
      // 拼接处隔一个空行：字段段与富上下文段之间不留粘连。
      const draft = head + (rich.length > 0 ? "\n\n" + rich.join("\n") : "");
      // 后端 MessageIn.content max_length=20000（agent/routes.py `class MessageIn` = 69，
      // 注意：别引 :33 —— 那行是 `_register_full_mode_perm`，与本字段无关）：整段兜底截断，
      // 200 步 × 长断言报文也撑不出超限草稿（每段先各自 clip 过，这里只兜意外）。
      usePilot.getState().seedDraft(draft.length > PILOT_DRAFT_MAX
        ? draft.slice(0, PILOT_DRAFT_MAX) : draft);
    } finally { setPilotBusy(false); }
  };

  const stepData = step.kind === "ok" ? step.data : null;
  const detail = stepData?.detail as StepDetailExtra | null;
  const asserts = detail?.assertions ?? [];
  const logs = detail?.logs ?? [];
  // UI 分流（T19，同页按 kind 不另开页面）：
  //   ui_case 汇总节点 → 命令时间线 + 断言卡（DebugPanel 原样渲染 R108 行）+ 变量快照；
  //   UI 命令行（kind = 命令 type、parent 是 ui_case）→ 回执 + 断言 + 自己的截图，
  //   没有 HTTP 请求/响应——照实不渲染两个永远空的假 JSON 编辑器（纪律 1）。
  // 汇总节点按数据形状分流（D154）：adb_case 与 ui_case 的 detail 同形（commands/vars_snapshot 都在）。
  const isCaseSummary = stepData?.kind === "ui_case" || stepData?.kind === "adb_case";
  const hideHttp = isCaseSummary || isCmdRow;
  // ui/adb 主体结构性不产生 HTTP 请求/响应：未选中态的引导句也不许承诺这两样（D154 后果③）。
  const noHttpSubject = report.subject_type === "ui_case" || report.subject_type === "adb_case";
  // 这两句话里的一个词（「UI 运行」/「1 条 UI 用例」）：从 subject_type 现推，
  // 别再各写一支 adb 分支——两处措辞历来是同一次改动一起改的。
  const subjectWord = SUBJECT_TYPES[report.subject_type]?.label.replace(/ 用例$/, "") ?? report.subject_type;
  // 「步骤」统计行首位计数的尺子（D138）：stats 的 pass/fail/skip/error 按主体类型是两把尺——
  // 场景按顶层节点计（scenario/engine/runner.py:506-510 汇总 top 节点结果，total=len(top)），
  // UI/ADB 用例按命令计（ui_test / adb_test 的 debug_services：`for r in result.commands` 逐命令
  // 累计，total=len(commands)）。后端两把尺都不许动（stats.total 是通过率分母、趋势图也吃它，
  // 裁定出界），所以换的是标签：「N 顶层」（节点尺）和「败 3」（命令尺）并排就是拿两把尺
  // 数同一行。用例类报这里写「N 命令」（数 stats.total），节点尺不上这行——
  // 独立运行的顶层恒为 1，画布提示（report-ui-note）已经说了「1 顶层 = 1 用例」。
  const statsByCommand = report.subject_type === "ui_case" || report.subject_type === "adb_case";
  const adbMode = modeBadge(detail?.mode);
  // 命令行内联截图的数据源：汇总行 detail.artifacts 摘要（独立运行含 ref 可直接取字节；
  // 场景内 h_ui_case 摘要无 ref 会被 shotsByCommand 的 ref 判据挡掉——那些图走下方制品区，
  // 它们按画布步骤 key 归位，stepArtifacts 的现成过滤就能带出来，两种形状都不孤儿）。
  // 每次渲染现算（命令数是个位数，不值得 memo；memo 摆在这会越过上方早退成为条件 Hook）。
  const uiShots = shotsByCommand(
    (detail?.artifacts ?? []).filter((a) => typeof a.ref === "string" && a.ref !== "") as UiArtifactRef[]);
  const uiCmdList = cmdRows(detail?.commands ?? []);
  const uiAssertRows = assertionRows(detail?.commands ?? []);

  // D682 ③：失败步 → 建缺陷抽屉（S-1 的第③项）。**本页不建单**，只把现场打包成草稿：
  // 建单的字段面（模板 / 处理人 / 状态图 / 自定义字段）全部住在 pages/defects.tsx 的抽屉里，
  // 在这里再写一套就是第二个建单表单 —— 那是「两处字段不一致」这类事故的标准出生方式。
  // 传法走 sessionStorage（理由与全部截断口径在 shared/defectDraft.ts 文件头）：
  // URL 装不下响应体，而且会把报文抄进浏览器历史与人复制的链接里。
  const fileDefect = () => {
    if (!id || !activeStep0 || defectAvail.disabled) return;
    // UI/ADB 用例汇总节点的断言住在 detail.commands 各条里（`asserts` 在那种步上恒空，
    // 见上面 isCaseSummary 的分流），所以草稿要的是**屏幕上那张断言表**的同一批行：
    // assertionRows 就是右栏那张表用的同一个函数，断言取哪一批的判据必须与渲染同源，
    // 否则草稿会说屏幕没说过的话（HTTP 步则原样用 detail.assertions）。
    const draft: DefectDraft = buildStepDefectDraft(
      { id: report.id, subject_name: report.subject_name, status: report.status, env_name: report.env_name },
      {
        step_key: activeStep0.step_key, row_no: activeStep0.row_no,
        status: activeStep0.status,
        // 步骤名与**左树那一行**同源：stepTreeLabel 是它的唯一算法（subject_name 为空时
        // 回落到 summary_graph 快照里的节点名，独立 UI 运行时回落到命令中文名）。
        // 直接传 activeStep0.subject_name 会让屏幕写「下单」而草稿写「某一步」——
        // 同一页两处对同一步叫两个名字，正是上面那条「草稿不许说屏幕没说过的话」的反面。
        subject_name: stepTreeLabel(activeStep0, parentKind ?? null, treeHints[activeStep0.step_key]?.name),
      },
      isCaseSummary ? { ...detail, assertions: uiAssertRows } : detail ?? {},
    );
    if (!writeDefectDraft(id, draft)) {
      // 存不住（隐私模式 / 配额）就别跳：跳过去只会让人对着一张空白表单发愣，
      // 而他刚点的那份现场已经没了 —— 当场说清楚比让人自己猜便宜得多。
      message.error("这份草稿没能暂存下来（浏览器存储不可用），请在本页手动复制现场信息");
      return;
    }
    nav("/defects?draft=" + encodeURIComponent(id));
  };

  // D421 缺陷 2：中段画布 or 摘要条，判据与推导在 decideCanvasMode（阈值 = 1，理由写在源文件）。
  // 每渲染现算即可：fromGraphV1 是白名单过滤，节点数是个位数到几十。
  const canvasDecision = decideCanvasMode(report.summary_graph);
  // R102 的代价必须说出口：独立 UI/ADB 运行 = 单节点 summary_graph，中间画布「看起来很空」
  // 是形状不是 bug。这句话只属于这两类运行——撒到 API/场景报告上就是在说别报告的事。
  // D421 后它跟着分流走（画布卡 or 摘要条），句子本体与 testid 一字未动，只是搬了家。
  const uiNoteEl = (report.subject_type === "ui_case" || report.subject_type === "adb_case") ? (
    <div className="tp-text-sm" data-testid="report-ui-note" style={{ padding: "8px 12px", color: "var(--tp-text-2)", background: "var(--tp-bg-layout)", borderBottom: "1px solid var(--tp-split)", flexShrink: 0 }}>
      1 个顶层步骤 = 1 条 {subjectWord} 用例，命令明细在右栏（画布只有一个节点是 {subjectWord} 运行的形状，不是没跑到）。
    </div>
  ) : null;
  // 摘要条上的节点终态色：取 summary_graph 快照自带的 result.status（画布着色的同一数据源，
  // store.loadReport 灌的 run.stepStatus 就来自它）；快照没带结果就不摆 Tag（不编造颜色）。
  type GraphNodeView = (typeof canvasDecision.topNodes)[number] & { result?: { status?: string } };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Card size="small" data-testid="report-overview"
        title={
          <Space wrap size={6}>
            {/* D141：ReportGetOut.subject_name 是 str（report_services.py:81），类型上就进不了
                旧兜底那个分支——「…已删除」是不可达的死码，且语义为假，删。 */}
            {subjLink
              ? <Typography.Link strong data-testid="report-subject-link" href={subjLink}
                  title={"打开" + (subjType?.label ?? report.subject_type) + "详情"}>
                  {reportName}
                </Typography.Link>
              : <Typography.Text strong>{reportName}</Typography.Text>}
            <Tag color={subjType?.color ?? "default"} data-testid="report-subject-type">
              {subjType?.label ?? report.subject_type}
            </Tag>
            <Tag color={trig.color}>{trig.icon + " " + trig.label}</Tag>
            <Tag color={st.color} data-testid="report-overview-status">{st.label}</Tag>
            {/* D422 §4.8.3：不稳定徽标只在场于「后端推断为疑似」时——suspect=false 整块不渲染，
                尤其**不渲染「稳定」**（样本不足 ≠ 稳定，页面说不出这个否定结论）。
                文案 = 响应 label + 证据句，suspect/label 一个都不在前端重算；完整证据在 Tooltip。 */}
            {flaky?.suspect === true && (
              <Tooltip title={"后端按同对象近 " + flaky.window + " 次已完成运行推断：既过又败且样本 ≥ "
                + flaky.min_samples + "。本次窗口样本 " + flaky.samples + " 次（含误报/取消 "
                + flaky.inconclusive + " 次）。只标「疑似」，不判本次的错是假的。"}>
                <Tag color="orange" data-testid="report-flaky-badge">
                  {(flaky.label ?? "疑似不稳定") + " 近 " + flaky.samples + " 次里 通过 " + flaky.passes
                    + " / 失败 " + flaky.fails
                    + (flaky.inconclusive > 0 ? " / 误报取消 " + flaky.inconclusive : "")}
                </Tag>
              </Tooltip>
            )}
            {report.env_name && <Tag>{report.env_name}</Tag>}
            {rerunOf && <Tag color="purple">单步重跑 {String((report.stats as { rerun_step?: string } | null)?.rerun_step ?? "")}</Tag>}
          </Space>
        }
        extra={
          <Space>
            {/* D84：预填 Pilot 输入框的诚实出口（同 workbench.tsx:77 口径：无权限门，
                这只是导航+草稿，不碰任何写端点）；点了不发消息，发送键在人手里。
                D143 失败态门（隐藏不是禁用，同 api/DebugPanel.tsx:59）：草稿第一句就是断言，
                屏幕说「通过」时它自相矛盾；蓝图 :1428 把出口成立条件写成「带失败步骤上下文」，
                没有上下文就没有这支出口。 */}
            {pilotApplies && <Button icon={<RobotOutlined />} data-testid="report-ask-pilot"
              loading={pilotBusy} onClick={() => void askPilot()}>
              让 Pilot 总结失败原因
            </Button>}
            {canRerun && (
              // D421 缺陷 1：全部通过的报告以前也顶着这句泛化提示，像是「你选错了步」，
              // 其实整篇根本没有可重跑的料——现在理由由 rerunStepAvailability 给（可达性
              // 矩阵见 reportDetailState.ts）。外层 span 不是排版用：disabled 的 <button>
              // 在 antd 5.29.3 不会自动包可悬停壳（源码无 DisabledCompatible/pointer-events 兜底），
              // 裸 disabled 钮吃掉 mouseEnter，Tooltip 永远不弹——包一层 span 让「为什么不可点」
              // 真的看得见（禁而不说就是 §13 纪律 1 的假门）。
              <Tooltip title={rerunnable
                ? "只跑选中的这一步：从该步保存的快照重建上下文，生成新报告（原报告不动）"
                : rerunAvail.reason}>
                <span style={{ display: "inline-block" }}>
                  <Button type="primary" danger icon={<RedoOutlined />} data-testid="report-rerun"
                    loading={rerunning} disabled={rerunAvail.disabled} onClick={() => void rerun()}>
                    失败步骤重跑
                  </Button>
                </span>
              </Tooltip>
            )}
            {/* D336（审计 A7′）批处理腿。没有失败步时整钮不渲染（口径同上面的 pilotApplies：
                单步那颗要 disabled 是因为「选中哪一步」会变，批处理这颗的分母是固定的一份报告，
                没有可重跑的东西就没有这支出口——disabled 又没人去读 Tooltip 才是假门）。
                不跳新报告：一步一份，跳哪份都是撒谎，所以留在本页按类型报数。 */}
            {canRerunFailed && failedTopKeys.length > 0 && (
              <Tooltip title={"把这份报告里所有失败/错误的顶层步骤各重跑一次（"
                + failedTopKeys.length + " 步），一步一份新报告，原报告不动。"
                + "未执行的步骤不随失败步重跑；整跑请到任务中心"}>
                <Button icon={<RedoOutlined />} data-testid="report-rerun-failed"
                  loading={rerunBatch} onClick={() => void rerunAllFailed()}>
                  {"只重跑失败（" + failedTopKeys.length + "）"}
                </Button>
              </Tooltip>
            )}
            {report && canRead && (
              <Button icon={<DownloadOutlined />} data-testid="report-export-html"
                onClick={() => { downloadBlob(new Blob([renderReportHtml(report)], { type: "text/html;charset=utf-8" }), reportExportFilename(report)); message.success("报告已导出为 HTML 文件"); }}>
                导出报告
              </Button>
            )}
            {canShare && <ShareButton projectId={pid} targetType="report" targetId={id!}
              title={reportName} />}
            <Button onClick={() => nav("/reports")}>返回列表</Button>
          </Space>
        }>
        <Space size={24} wrap>
          {/* 外壳这份 data-percent 是 e2e 钉着的契约（web/e2e/reports.spec.mjs 在
              report-overview-pass-rate 上断言它），删不得；但它**不许自己算**——先前这里
              自己 `Math.round(pass_rate*100)` 一份、环里再算一份，两份各自都对时看不出问题，
              改坏任一份另一份还绿（6b V1 变异实测的就是这个形状）。现在两处同取 pctAttr，
              另有不变量断言钉「外壳 == 环」（reportDetail.test.tsx）。 */}
          <span data-testid="report-overview-pass-rate" data-percent={pctAttr(report.pass_rate)}>
            <PassRing rate={report.pass_rate} size={56} />
          </span>
          <Descriptions size="small" column={4} colon={false} items={[
            { key: "pr", label: "通过率", children: report.pass_rate == null
                ? "—" : ratePct(report.pass_rate) + "（跳步不计入分母）" },
            // 场景级公共断言**不在这张卡上单列**：业主裁定改为逐请求步求值后，
            // 没过的那条挂在它命中的步骤行上（那步就是 failed），通过率环与
            // 状态徽标自动一致——上一版「环 100% + 徽标断言失败」的并列说明作废。
            { key: "el", label: "耗时", children: report.elapsed_ms == null ? "—" : report.elapsed_ms + " ms" },
            { key: "who", label: "执行人", children: report.created_by_name ?? "—" },
            // P1⑨：本次运行用的资源池（③ 落 request_snapshot，report_services 从快照读）。
            // 没选池 / 后端没发 → 画「—」，不编（诚实口径：缺字段不画数字不画名字）。
            // id 不显给用户（显名即可）；testid 钉在名字上，契约门可锚。
            { key: "pool", label: "资源池", children: (
              <span data-testid="report-detail-pool">{report.resource_pool_name ?? "—"}</span>) },
            // D1050：MS 接口报告详情 1440 实测顶部两个时刻的字段名是「开始时间 / 结束时间」
            // （web/.tmp/r4-api-ms-reportdetail-1440.png），本页此前只写「开始 / 结束」。
            { key: "st", label: "开始时间", children: fmtTime(report.started_at) ?? "—" },
            { key: "fi", label: "结束时间", children: fmtTime(report.finished_at) ?? "—" },
            { key: "su", label: "步骤", children: (
              <Space size={4} wrap data-testid="report-stats-row">
                {statsByCommand
                  ? String(report.stats?.total ?? 0) + " 命令"
                  : report.steps.filter((s) => !s.parent_step_key && s.row_no === 0).length + " 顶层"}
                {/* 语义色走 Typography 的类型：主题已把 success/warning/danger
                    映射到 tp.func.*，这里不再内联颜色。 */}
                <Typography.Text type="success">过 {String(report.stats?.pass ?? 0)}</Typography.Text>
                <Typography.Text type="warning">败 {String(report.stats?.fail ?? 0)}</Typography.Text>
                <span className="tp-tertiary">跳 {String(report.stats?.skip ?? 0)}</span>
                <Typography.Text type="danger">错 {String(report.stats?.error ?? 0)}</Typography.Text>
              </Space>) },
          ]} />
        </Space>
        {/* 0133：MS MetricChart 的本地等价物——通过/失败/跳过/错误四段 donut + 计数图例。
            数据只读后端 stats；缺失或无计数画「无指标数据」。 */}
        <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--tp-split)",
          display: "flex", alignItems: "center", gap: 24, flexWrap: "wrap" }}>
          <MetricChart stats={report.stats} />
          <StepMetricTiles steps={report.steps} stats={report.stats} />
        </div>
        {report.error && (
          <Alert type="error" showIcon style={{ marginTop: 8 }}
            message={report.error === "执行进程中断" ? "执行进程中断" : "运行结论"}
            description={report.error} data-testid="report-overview-error" />
        )}
        {rerunOf && (
          <Typography.Paragraph className="tp-text-sm" type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
            这是步骤重跑生成的报告，来源：
            <a data-testid="report-rerun-origin" onClick={() => nav("/reports/" + rerunOf)}> 原报告</a>
          </Typography.Paragraph>
        )}
      </Card>

      {/* 三栏同高封顶 min(520px, 50dvh)：768 高屏上「概览(≈300) + 520」超视口 → 页滚+卡滚双条。
          用 dvh 不用 vh：移动端地址栏收起时 vh 不变而视觉高度变大，滚动区会突然短一截。 */}
      <div style={{ display: "flex", gap: 12, alignItems: "stretch", position: "relative" }}>
        <Card size="small" title="步骤" style={{ width: stepsWidth, flex: `0 0 ${stepsWidth}px` }}
          extra={filterGroupVisible ? (
            /* D687：Error / Pending 过滤（对齐 MS ApiReportDetail 的 v-if 腿）。条件显示：
               报告里没有 error/skip 步时不为它们画钮；P1-12 起有 console 日志时多一档 Console。
               D1052：四个档名照 MS ApiReportDetail.vue:28-89 原文 All / Error / Pending / Console。 */
            <Radio.Group size="small" value={stepFilter} data-testid="report-step-filter"
              onChange={(e) => setStepFilter(e.target.value as StepFilter)}>
              <Radio.Button value="all">All</Radio.Button>
              {hasErrorStep && <Radio.Button value="error">Error</Radio.Button>}
              {hasSkipStep && <Radio.Button value="skip">Pending</Radio.Button>}
              {hasConsole && <Radio.Button value="console">Console</Radio.Button>}
            </Radio.Group>
          ) : undefined}
          styles={{ body: { padding: 0 } }}>
          <ScrollArea maxHeight="min(520px, 50dvh)" label="步骤清单">
            {stepFilter === "console" ? (
              consoleEntries.length === 0 ? (
                <div data-testid="report-console-empty" style={{ padding: "12px 12px" }}>
                  <Typography.Text type="secondary" className="tp-text-sm">
                    {report.console_archived
                      ? "步骤正文已随保留期归档，console 日志不可读"
                      : "这份报告没有 console 日志"}
                  </Typography.Text>
                </div>
              ) : (
                <div data-testid="report-console" style={{ padding: 8, display: "flex", flexDirection: "column", gap: 10 }}>
                  {consoleEntries.map((c, i) => (
                    <div key={c.step_key + ":" + c.row_no + ":" + i} data-testid="report-console-block"
                      style={{ cursor: "pointer" }}
                      onClick={() => { setActive(c.step_key); sceneApiStore.getState().select(c.step_key); }}>
                      <Space size={6} wrap>
                        <Typography.Text strong className="tp-text-sm">
                          {c.subject_name ?? c.step_key}
                        </Typography.Text>
                        {c.row_no > 0 && (
                          <Typography.Text className="tp-text-xs tp-tertiary tp-mono">
                            行 {c.row_no}
                          </Typography.Text>
                        )}
                        {c.offloaded && <Tag style={{ marginInlineEnd: 0 }}>已外置</Tag>}
                      </Space>
                      <pre className="tp-text-xs tp-mono" data-testid="report-console-lines"
                        style={{ margin: "4px 0 0", background: "var(--tp-bg-layout)", padding: 8,
                          borderRadius: "var(--tp-radius-lg)", whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
                        {c.lines.join("\n")}
                      </pre>
                      {c.offloaded && (
                        <Typography.Text type="secondary" className="tp-text-xs">
                          日志正文已外置{c.bytes != null ? "（共 " + c.bytes + " 字节）" : ""}，
                          以上仅为开头部分{c.ref ? "，原始文件：" + c.ref : ""}
                        </Typography.Text>
                      )}
                    </div>
                  ))}
                </div>
              )
            ) : visibleSteps.length === 0 ? (
              <div data-testid="report-step-filter-empty" style={{ padding: "12px 12px" }}>
                <Typography.Text type="secondary" className="tp-text-sm">
                  {stepFilter === "error" ? "这份报告没有「请求失败」的步骤" : "这份报告没有「跳过」的步骤"}
                </Typography.Text>
              </div>
            ) : (
              <StepTree steps={visibleSteps} active={active} hints={treeHints} marks={marks}
                onPick={(k) => { setActive(k); sceneApiStore.getState().select(k); }} />
            )}
          </ScrollArea>
        </Card>
        {/* 把手压在步骤列与画布之间 12px 列距的中点：12 / 2 = 6（同 D1670 的 left 算式）。
            D1676：窄档（≤1200）回落地板固定宽，不渲染把手（同 MasterDetail/datasets 口径）。 */}
        {!narrow && (
          <div data-testid="report-detail-steps-drag" className="tp-side-drag"
            style={{ left: `calc(${stepsWidth}px + 6px)` }}
            {...stepsResize.handleProps} />
        )}
        {canvasDecision.mode === "compact" ? (
          /* D421 缺陷 2：≤1 步的报告不摆「结果画布」卡——单节点永远一眼看全，画布只会
             占走 ~1/3 宽画一颗节点 + 一个纯装饰的 minimap（推导见 decideCanvasMode 的注释）。
             换成一条横向摘要条：节点名/类型/终态色（快照 result.status，与画布着色同源），
             R102 的 UI/ADB 说明句原样搬进来。无 minimap、无 report-canvas——这是可达性差异，
             不是样式差异（jsdom 里也测得出 canvas-stub 缺席）。 */
          <div data-testid="report-canvas-compact"
            style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column",
              border: "1px solid var(--tp-border)", borderRadius: "var(--tp-radius-lg)",
              background: "var(--tp-bg-container)", overflow: "hidden" }}>
            {uiNoteEl}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", padding: "10px 12px" }}>
              {canvasDecision.topNodes.map((n) => {
                const g = n as GraphNodeView;
                const sm = g.result?.status ? vocabMeta(STEP_STATUSES, g.result.status) : null;
                return (
                  <Space key={n.key} size={6} wrap data-testid="report-canvas-compact-node">
                    <Typography.Text strong className="tp-mono">{n.name || n.key}</Typography.Text>
                    {n.name ? <Typography.Text className="tp-text-sm tp-tertiary tp-mono">{n.key}</Typography.Text> : null}
                    <Tag style={{ marginInlineEnd: 0 }}>{labelOf(n.kind)}</Tag>
                    {sm && <Tag color={sm.color} style={{ marginInlineEnd: 0 }}>{sm.label}</Tag>}
                  </Space>
                );
              })}
              {canvasDecision.stepCount === 0 && (
                // 空图/畸形图：画布反正也是空的，摘要条如实说「没有节点」，不摆装饰。
                <Typography.Text className="tp-text-sm" type="secondary">这份报告的快照里没有步骤节点。</Typography.Text>
              )}
              {canvasDecision.rejectedCount > 0 && (
                // D147 同口径：被白名单过滤的条目不许静默消失（画布画不出，这里至少说出数量）。
                <Typography.Text className="tp-text-sm" type="secondary">
                  另有 {canvasDecision.rejectedCount} 条快照条目不符合步骤白名单，画布与摘要条都画不出（原快照未改动）。
                </Typography.Text>
              )}
            </div>
          </div>
        ) : (
        <Card size="small" title="结果画布（只读）" style={{ flex: 1, minWidth: 0 }}
          styles={{ body: { padding: 0, height: "min(520px, 50dvh)", display: "flex", flexDirection: "column" } }}>
          {/* R102 的代价必须说出口：独立 UI/ADB 运行 = 单节点 summary_graph，中间画布「看起来很空」
              是形状不是 bug。这句话只属于这两类运行——撒到 API/场景报告上就是在说别报告的事。 */}
          {uiNoteEl}
          <div data-testid="report-canvas" style={{ flex: 1, minHeight: 0 }}>
            <Canvas />
          </div>
        </Card>
        )}
        {/* D421 缺陷 2（右半边）：没选中任何步骤时，420px 的「步骤详情」卡整列都是
            一句引导——空转的侧栏。现在折叠：未选中 = 一条通栏引导条（句子与 testid 一字未动，
            只是从卡里搬到条上）；选中那一刻才展开成侧栏。语气沿用右栏原有的 secondary 文本，
            版式对齐 EmptyState/StateView 的「空态说清为什么空」，但不 import 它们
            （那两块的居中图标在通栏里反而更空）。 */}
        {!active && (
          <div data-testid="report-step-detail"
            style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", padding: "12px 16px",
              border: "1px dashed var(--tp-border)", borderRadius: "var(--tp-radius-lg)",
              background: "var(--tp-bg-layout)" }}>
            {/* UI/ADB 运行结构性没有 HTTP 请求/响应（按 hideHttp 不渲染两个编辑器），
                这句引导对这两类报出的是本页永远给不出的两样东西。 */}
            <Typography.Text type="secondary">
              {noHttpSubject
                ? `点左边的步骤或画布节点，看回执 / 断言 / 日志（${subjectWord} 运行不产生 HTTP 请求与响应）。`
                : "点左边的步骤或画布节点，看请求 / 响应 / 断言 / 日志。"}
            </Typography.Text>
          </div>
        )}
        {active && (
        <Card size="small" style={{ width: detailWidth, flex: `0 0 ${detailWidth}px` }}
          // D682 ③/⑤：卡头 = 「步骤详情」+（永远有）上次成功对照 +（有建单权限时）提缺陷。
          // 三样都塞进 title 这一个槽，是因为 antd 的 Card 在这一列没给出第二处放动作的位置。
          // 两颗钮的**门不同层**，所以不能一起塞进同一个条件里：
          // · 对照走 api:run:read —— 能读到这一页的步骤详情就已经有它（report_step_detail 同枚位），
          //   再加一道 can() 就是画一颗本页永远点不亮的钮；
          //   它因此**无条件渲染**，也就不能被写在 canCreateDefect 的分支里 ——
          //   没有建单权限的人照样该看得见「这一步上一次通过时长什么样」，那是排查用的读功能。
          // · 提缺陷走 defect:defect:create，缺位时整钮**不渲染**（写入口隐藏不是禁用）。
          title={(
            <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between" }}>
              <span>步骤详情</span>
              <StepCompareModal projectId={pid} runId={id!} stepKey={active}
                rowNo={activeStep0?.row_no} isCmdRow={isCmdRow} />
              {canCreateDefect && (
                <Tooltip title={defectAvail.disabled
                  ? defectAvail.reason
                  : "把这一步的现场（断言差异 / 请求 / 状态码 / 报错）带进新建缺陷表单，并记下它来自这次执行"}>
                  {/* 外层 span 不是排版：antd 5.29.3 的 disabled <button> 不吃 mouseEnter，
                      裸 disabled 会让「为什么不可点」永远看不见（同页头重跑钮那条注释）。 */}
                  <span style={{ display: "inline-block" }}>
                    <Button size="small" icon={<BugOutlined />} data-testid="report-step-file-defect"
                      disabled={defectAvail.disabled} onClick={fileDefect}>
                      提缺陷
                    </Button>
                  </span>
                </Tooltip>
              )}
            </div>
          )}
          styles={{ body: { padding: 0 } }}>
          <ScrollArea maxHeight="min(520px, 50dvh)" label="步骤详情">
          <div data-testid="report-step-detail" style={{ padding: 12 }}>
            {/* D682 ⑤：「标记为已知问题」。摆在**正文最上方、取数状态之前**，两个理由：
                · 已标的那条说明必须第一眼可见 —— 它最要紧的读者是下一个打开这份报告的人，
                  不是标它的人（判断与全部取舍见 ./knownIssueState 与 ./StepKnownIssue 文件头）；
                · 明细**取不到**时这块照样要能出现（标记只写 (run_id,step_key,row_no) + 一句人话，
                  与明细在不在无关），所以它不能待在下面那个 `{stepData && …}` 分支里。
                这颗钮与隔壁「提缺陷」的差别在权限层之外还多一层：它按「这一步没过」自我隐藏
                （通过的步骤挂一颗「标记已知问题」永远点不亮，比少一颗更吵）。 */}
            <StepKnownIssueToggle projectId={pid} runId={id!} stepKey={active}
              rowNo={activeStep0?.row_no} selected={activeStep0 ? { status: activeStep0.status } : null}
              canWrite={canWriteKnownIssue} mark={markAt(marks, active, activeStep0?.row_no)}
              onApplied={applyMark} />
            <div style={{ height: 10 }} />
            {step.kind === "loading" && <Spin size="small" data-testid="report-step-loading" />}
            {step.kind === "error" && (
              // 「取不到」不许演成「正在取」：左栏选中态不动，右栏如实报错。
              // 重试钮按来路给（D142）：结构性缺明细行时递一个按了不变的重试，
              // 就是把一句能说死的话推给人反复试。
              (() => {
                const t = STEP_FAIL_TEXT[step.failure];
                return (
                  <Alert type="error" showIcon data-testid="report-step-error"
                    data-failure={step.failure}
                    message={t.message(active)} description={t.description}
                    action={t.retry
                      ? <Button size="small" data-testid="report-step-retry"
                          onClick={() => loadStep()}>重试</Button>
                      : undefined} />
                );
              })()
            )}
            {stepData && (
              <Space direction="vertical" size={10} style={{ width: "100%" }}>
                <Space wrap size={6}>
                  <Typography.Text strong className="tp-mono">{stepData.step_key}</Typography.Text>
                  <Tag color={vocabMeta(STEP_STATUSES, stepData.status).color}>
                    {vocabMeta(STEP_STATUSES, stepData.status).label}</Tag>
                  {stepData.elapsed_ms != null && (
                    <Typography.Text className="tp-text-sm" type="secondary">{stepData.elapsed_ms}ms</Typography.Text>
                  )}
                  {stepData.attempts > 1 && (
                    <Typography.Text className="tp-text-sm" type="secondary">尝试 {stepData.attempts} 次</Typography.Text>
                  )}
                </Space>
                {detail?.error && (
                  <Alert type="error" showIcon message="步骤报错" description={detail.error}
                    data-testid="report-detail-error" />
                )}
                {/* 命令行的回执（_write_step 的 detail.message）：UI 步没有 HTTP 报错时，
                    回执就是这一步说出口的话，不能只有状态色。 */}
                {hideHttp && typeof detail?.message === "string" && detail.message !== "" && (
                  <Typography.Paragraph className="tp-text-sm" style={{ marginBottom: 0 }}
                    data-testid="report-cmd-message">{detail.message}</Typography.Paragraph>
                )}
                {/* 汇总行：跑在哪台、u2 还是降级当场说出（T6「降级看得见」与调试面板同一支笔）。
                    纯按数据分流：全仓只有 adb 侧往 detail 写 mode/device，UI 步这俩恒缺 →
                    整块不出；mode/device 都为 null（设备没连上）也不摆空徽标行。 */}
                {(detail?.device || adbMode) && (
                  <Space size={6} wrap data-testid="report-adb-device">
                    {detail?.device && <Tag>设备 {detail.device}</Tag>}
                    {adbMode && <Tag color={adbMode.color}>{adbMode.text}</Tag>}
                  </Space>
                )}
                {/* UI/ADB 汇总节点：命令时间线（逐条状态/耗时/回执 + 按命令 id 归位的截图）。
                    截图字节 = 独立运行 detail.artifacts 摘要里的 ref（命令 id 形状）；
                    场景内 UI 制品按画布步骤 key，由下方制品区块带出（步骤 key 形状）。
                    adb 与 UI 的 commands[] 同形（handlers.py 的 h_adb_case 落同一套键），
                    所以这块以前少 adb 一条腿 = 逐命令回执整块不上屏（D154 后果①）。 */}
                {isCaseSummary && (
                  <div data-testid="report-ui-commands">
                    <Typography.Text className="tp-text-sm" strong>命令时间线（{uiCmdList.length}）</Typography.Text>
                    {uiCmdList.length === 0 && (
                      <Typography.Text className="tp-text-sm" type="secondary">
                        这次运行没有留下命令行{detail?.error ? "（用例没跑成，看上方报错）" : "（执行核没回命令结果——数据缺失，不编造）"}
                      </Typography.Text>
                    )}
                    {uiCmdList.map((r) => (
                      <div key={r.id} data-testid="report-cmd-row" data-id={r.id} data-status={r.status}
                        style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap",
                          padding: "3px 4px", borderBottom: "1px dashed var(--tp-split)" }}>
                        <Typography.Text className="tp-text-sm tp-mono" style={{ width: DEBUG_ROW.idW }}>{r.id}</Typography.Text>
                        {/* 命令类型出中文（C-2）：与左树 stepTreeLabel、调试面板时间线同一张
                            按域选的表（stepData.kind 就是 ui_case / adb_case，见 :599 的 isCaseSummary）。
                            原码留在 Tooltip：报障时要能抄得走。 */}
                        <Tooltip title={r.type}>
                          <Typography.Text className="tp-text-sm" style={{ width: DEBUG_ROW.typeW }}>
                            {cmdLabel(stepData?.kind, r.type)}
                          </Typography.Text>
                        </Tooltip>
                        <Tag style={{ marginInlineEnd: 0 }}
                          color={vocabMeta(STEP_STATUSES, r.status).color}>
                          {vocabMeta(STEP_STATUSES, r.status).label}</Tag>
                        <Typography.Text className="tp-text-sm" type="secondary" style={{ width: DEBUG_ROW.elapsedW }}>{r.elapsed_ms}ms</Typography.Text>
                        <Typography.Text className="tp-text-sm" type="secondary"
                          style={{ flex: 1, minWidth: 120 }}>{r.message}</Typography.Text>
                        {(uiShots[r.id]?.length ?? 0) > 0 && (
                          <Space size={6} wrap style={{ width: "100%", paddingLeft: DEBUG_ROW.indent }}>
                            {uiShots[r.id].map((s, i) => (
                              <span key={i} style={{ display: "inline-flex", flexDirection: "column", gap: 2 }}>
                                <ArtifactImage runId={id!} pid={pid} name={s.name} />
                                <Typography.Text className="tp-text-xs" type="secondary">{s.reason}</Typography.Text>
                              </span>
                            ))}
                          </Space>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {/* UI/ADB 运行的断言卡：DebugPanel 原样渲染 R108 行（和调试面板同一支笔）。
                    汇总节点从 commands 收行；命令行自己的 detail.assertions 走下面的表。
                    assertionTypeLabels：这些断言行的 type 是命令词表的值（ui_core.py:1047,1063,1074
                    发 assert_title / assert_element / assert_text），不在接口的 ASSERT_TYPES 里 ——
                    不交表就是本页直出 `assert_text` 裸码，正是计划 C-2 验收句点名的那一个。 */}
                {isCaseSummary && uiAssertRows.length > 0 && (
                  <DebugPanel result={{
                    run_id: id ?? "", ok: true,
                    passed: (detail?.commands ?? []).every((c) => c?.status !== "fail" && c?.status !== "error"),
                    status: null, headers: {}, body_text: null, truncated: false, body_size: 0,
                    elapsed_ms: stepData?.elapsed_ms ?? 0, error: detail?.error ?? null,
                    assertions: uiAssertRows, env_name: report.env_name,
                  }} assertionTypeLabels={cmdTableFor(stepData?.kind)} />
                )}
                {isCaseSummary && (
                  <div data-testid="report-ui-vars">
                    <Typography.Text className="tp-text-sm" strong>
                      变量快照（{Object.keys(stepData?.vars_snapshot ?? {}).length}）</Typography.Text>
                    {Object.keys(stepData?.vars_snapshot ?? {}).length === 0 ? (
                      <Typography.Text className="tp-text-sm" type="secondary">（没有存过变量）</Typography.Text>
                    ) : Object.entries(stepData?.vars_snapshot ?? {}).map(([k, v]) => (
                      <div className="tp-text-sm" key={k}>
                        <Typography.Text code>{"${" + k + "}"}</Typography.Text> = {String(v)}
                      </div>
                    ))}
                  </div>
                )}
                {/* D1053：HTTP 步的明细按 MS 报告页的页签顺序分块 —— 响应体 / 响应头 / 断言 / 提取 /
                    请求内容。原先断言表、请求、响应三块竖着堆在同一列，整段响应体要滚很久才看见；
                    这里只换分组方式，内容与诚实口径不动：
                    · 响应体只放正文（detail.response.body；status/耗时/字节数做副行），响应头单独一页；
                    · 断言与提取同住在 detail.assertions，提取行（type/scope=extract 或带 var/expr/value）
                      拆到「提取」页 —— 否则「断言」页拿 ✓ 给提取行打标，读起来像还有一条断言；
                    · 请求内容仍是整份 detail.request；UI/ADB 步没有 HTTP 真数据，整块照旧 hideHttp 不渲染。
                    forceRender：切页签不卸载 Monaco（重建会丢滚动位置/选区）；同样让「没打开页签就先不渲染」
                    的假缺失不会出现在本页。 */}
                {!hideHttp && (() => {
                  const response = asResponseView(detail?.response);
                  const body = response?.body;
                  const offloaded = isOffloadMarker(body);
                  // 外置替身只有 head（artifacts.py 的 2KB 开头），当全文展示就是改证据；单独说清。
                  const bodyText = offloaded ? body.head
                    : typeof body === "string" ? body
                    : body == null ? "" : JSON.stringify(body, null, 2);
                  const hasBody = offloaded || (typeof body === "string" ? body !== "" : body != null);
                  const headerLines = headerLinesOf(response?.headers);
                  const plainAsserts = asserts.filter((r) => !isExtractRow(r));
                  const extractRows = asserts.filter(isExtractRow);
                  return (
                    <Tabs size="small" data-testid="report-step-tabs" tabBarStyle={{ marginBottom: 8 }}
                      items={[
                        { key: "body", label: "响应体", forceRender: true, children: (
                          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                            {response && (response.status != null || response.elapsed_ms != null || response.body_size != null) && (
                              <Space size={6} wrap>
                                {response.status != null && <Tag style={{ marginInlineEnd: 0 }}>HTTP {response.status}</Tag>}
                                {response.elapsed_ms != null && (
                                  <Typography.Text className="tp-text-sm" type="secondary">{response.elapsed_ms}ms</Typography.Text>)}
                                {response.body_size != null && (
                                  <Typography.Text className="tp-text-sm" type="secondary">{response.body_size} 字节</Typography.Text>)}
                              </Space>
                            )}
                            {offloaded ? (
                              <>
                                <Space size={6} wrap>
                                  <Tag color="gold" style={{ marginInlineEnd: 0 }} data-testid="report-response-offload">已外置</Tag>
                                  <Typography.Text className="tp-text-sm" type="secondary">共 {body.bytes ?? "?"} 字节</Typography.Text>
                                </Space>
                                <pre className="tp-mono tp-text-sm" data-testid="report-response-offload-head"
                                  style={{ margin: 0, background: "var(--tp-bg-layout)", padding: 8,
                                    borderRadius: "var(--tp-radius-lg)", whiteSpace: "pre-wrap" }}>{body.head}</pre>
                                <Typography.Text className="tp-text-sm" type="secondary">
                                  响应正文过大，已外置为文件；以上只是开头 {body.head.length} 字符，不是全文。
                                </Typography.Text>
                                {body._ref && (
                                  <ArtifactLink runId={id!} pid={pid}
                                    name={body._ref.split("/").pop() ?? body._ref} label="下载响应原文" />
                                )}
                              </>
                            ) : (
                              <>
                                <CodeEditor readOnly height={160} language="json" value={bodyText} />
                                {!hasBody && (
                                  <Typography.Text className="tp-text-sm" type="secondary">
                                    {response ? "本次响应体为空" : "本次没有响应体"}
                                  </Typography.Text>
                                )}
                              </>
                            )}
                          </div>
                        ) },
                        { key: "headers", label: "响应头", forceRender: true, children: (
                          headerLines.length === 0 ? (
                            <Typography.Text className="tp-text-sm" type="secondary">本次没有响应头</Typography.Text>
                          ) : (
                            <pre className="tp-mono tp-text-sm" data-testid="report-response-headers"
                              style={{ margin: 0, background: "var(--tp-bg-layout)", padding: 8,
                                borderRadius: "var(--tp-radius-lg)", whiteSpace: "pre-wrap" }}>{headerLines.join("\n")}</pre>
                          )
                        ) },
                        { key: "assert", label: "断言", forceRender: true, children: (
                          plainAsserts.length === 0 ? (
                            <Typography.Text className="tp-text-sm" type="secondary">本次没有断言</Typography.Text>
                          ) : (
                            <Table<AssertRow> size="small" rowKey={(_, i) => String(i)} pagination={false}
                              dataSource={plainAsserts}
                              columns={[
                                { title: "项", dataIndex: "type", width: 110,
                                  render: (v: string | undefined, r: AssertRow) => (
                                    // D1053：420px 卡里「status_code + 场景级」原先在同一行溢出压到「预期」列；
                                    // wrap 后放不下就换行，不再遮挡相邻格（宽度 110 维持原值，测试锚点不动）。
                                    <Space size={4} wrap>
                                      <span>{v ?? "?"}</span>
                                      {r.scope === "common" && (
                                        <Tag color="purple" style={{ marginInlineEnd: 0 }}
                                          data-testid="report-assert-scope">场景级</Tag>
                                      )}
                                    </Space>) },
                                { title: "预期", dataIndex: "expected", ellipsis: true,
                                  render: (v: unknown) => <span className="tp-mono">{JSON.stringify(v ?? null)}</span> },
                                { title: "实际", dataIndex: "actual", ellipsis: true,
                                  render: (v: unknown) => <span className="tp-mono">{JSON.stringify(v ?? null)}</span> },
                                { title: "", dataIndex: "passed", width: 36, render: (v: boolean) => (
                                  <Typography.Text data-testid="report-assert-mark" type={v ? "success" : "danger"}>
                                    {v ? "✓" : "✗"}
                                  </Typography.Text>) },
                              ]}
                              rowClassName={() => "assert-row"}
                              components={{ body: { row: (p: React.HTMLAttributes<HTMLTableRowElement>) => (
                                <tr {...p} data-testid="report-assert-row" />) } }} />
                          )
                        ) },
                        { key: "extract", label: "提取", forceRender: true, children: (
                          extractRows.length === 0 ? (
                            <Typography.Text className="tp-text-sm" type="secondary">本次没有提取变量</Typography.Text>
                          ) : extractRows.map((r, i) => {
                            // 三态分开：缺 passed 键的行是「声明了提取器但请求没收到响应、没执行」，
                            // 既不是成功也不是提取失败（handlers.py _extract_step 的说明行）。
                            const state = r.passed === true ? "ok" : r.passed === false ? "fail" : "skip";
                            return (
                              <div key={i} data-testid="report-extract-row"
                                style={{ padding: "6px 0", borderBottom: "1px dashed var(--tp-split)" }}>
                                <Space size={6} wrap>
                                  <Typography.Text strong className="tp-mono">
                                    {r.var ? "${" + r.var + "}" : "（无变量名）"}</Typography.Text>
                                  {r.from && (
                                    <Typography.Text className="tp-text-xs" type="secondary">
                                      来源 <span className="tp-mono">{r.from}</span></Typography.Text>
                                  )}
                                  {r.expr_type && r.from === "last_response" && (
                                    <Typography.Text className="tp-text-xs" type="secondary">
                                      {extractExprLabel(r.expr_type)}</Typography.Text>
                                  )}
                                  <Typography.Text data-testid="report-extract-mark"
                                    type={state === "ok" ? "success" : state === "fail" ? "danger" : undefined}>
                                    {state === "ok" ? "✓" : state === "fail" ? "✗" : "未执行"}
                                  </Typography.Text>
                                </Space>
                                <div className="tp-text-sm">
                                  <Typography.Text type="secondary">表达式 </Typography.Text>
                                  <span className="tp-mono">{extractExprText(r)}</span>
                                </div>
                                {state !== "skip" && (
                                  <div className="tp-text-sm">
                                    <Typography.Text type="secondary">取值 </Typography.Text>
                                    <span className="tp-mono">{extractValueText(r.value ?? r.actual)}</span>
                                  </div>
                                )}
                                {r.error && (
                                  <Typography.Text className="tp-text-sm" type="danger"
                                    data-testid="report-extract-error">{r.error}</Typography.Text>
                                )}
                                {state === "skip" && !r.error && (
                                  <Typography.Text className="tp-text-sm" type="secondary">
                                    这一行没有判定结果，既不算成功也不算失败。
                                  </Typography.Text>
                                )}
                              </div>
                            );
                          })
                        ) },
                        { key: "request", label: "请求内容", forceRender: true, children: (
                          <CodeEditor readOnly height={152} language="json"
                            value={JSON.stringify(detail?.request ?? {}, null, 2)} />
                        ) },
                      ]} />
                  );
                })()}
                {logs.length > 0 && (
                  <div>
                    <Typography.Text className="tp-text-sm" type="secondary">日志</Typography.Text>
                    <pre className=" tp-text-sm" data-testid="report-detail-logs"
                      style={{ margin: 0, background: "var(--tp-bg-layout)", padding: 8, borderRadius: "var(--tp-radius-lg)", whiteSpace: "pre-wrap" }}>
                      {logs.join("\n")}
                    </pre>
                  </div>
                )}
                {stepArtifacts.length > 0 && (
                  <div>
                    {/* 原话「超阈值外置的原始字节」是错的：64KB 阈值只存在于 offload_detail
                        （step detail 内大字段外置，不产生这里列出的 run_artifact 行）；
                        本区条目来自 save_artifact，截图/DOM 无条件入库、与大小无关。 */}
                    <Typography.Text className="tp-text-sm" type="secondary">制品（截图/DOM 等外置的原始字节）</Typography.Text>
                    {stepArtifacts.map((a) => {
                      const name = String(a.ref).split("/").pop() ?? a.ref;
                      const label = a.kind + " · " + name + "（" + (a.bytes ?? "?") + "B）";
                      return (
                        <div className="tp-text-sm" key={a.ref} style={{ marginTop: 4 }}>
                          {a.kind === "SCREENSHOT" ? (
                            // R107：截图内联 = 带 token fetch → Blob → objectURL；
                            // 裸 href 点开是 401（T11 Step 0 端到端实测），不能留。
                            <>
                              <Typography.Text className="tp-text-sm" type="secondary">{label}</Typography.Text>
                              <ArtifactImage runId={id!} pid={pid} name={name} />
                            </>
                          ) : (
                            <ArtifactLink runId={id!} pid={pid} name={name} label={label} />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </Space>
            )}
          </div>
          </ScrollArea>
        </Card>
        )}
        {/* D1675：右栏把手压在详情卡左缘与 12px 列距的中点（right = 宽 + 6）；
            只在选中步骤（右栏卡片展开）时渲染，折叠引导条本身就是通栏、无可拖之分。 */}
        {active && !narrow && (
          <div data-testid="report-detail-detail-drag" className="tp-side-drag"
            style={{ right: `calc(${detailWidth}px + 6px)` }}
            {...detailResize.handleProps} />
        )}
      </div>
    </div>
  );
}

export default function ReportDetailPage() {
  return (
    <DetailPage testId="page-report-detail" title="报告详情" className="">
      <ProjectGate>
        <Detail />
      </ProjectGate>
    </DetailPage>
  );
}
