// 四个报告列表共用的列模板（F-7）。
//
// 为什么要它：同一含义的列目前在四处各抄一份 —— 「耗时」在 `pages/reports.tsx:400-402` 是手拼
// `v + " ms"`、在 `pages/uiReports.tsx:296-298` 是 `fmtDuration(v)`；空值哨兵在 `reports.tsx:398`
// 是全角破折号 U+2014、在 `uiReports.tsx:300` 是 numfmt 那个半角连字符；触发徽标抄两份，
// 状态徽标一份 StatusDot 一份 Tag。
// 同一个「这条报告跑了多久」在四页长四种样子，用户每进一页要重新学一遍。
//
// 本模块**只做列定义**：
//   · 不做取数 / 筛选 / 分页 / 空态 / 表宽 —— 那些是页面与 `ui/ListPanel.tsx`、`ui/AdminTable.tsx`、
//     `shared/listPagination.tsx` 的事。尤其空态：`emptyStateActions.contract.test.ts:268` 的
//     「无把手空态」棘轮是**双向**的（`≤55` 且 `≥55`），模板里渲染一个空态就是往那条红账上再加一条；
//   · 不猜字段名 —— 四站的字段本就不同名（`elapsed_ms` / `actual_seconds` / `created_at`），
//     模板「从原始行里猜」等于把四种数据形状的差异藏进一个函数。槽由调用方填（见 `ReportColumnRow`）；
//   · 不决定默认收起哪一列 —— 返回**全列**，`applyColumnPrefs`（`shared/listFilters.ts:293-322`）
//     负责按各站口径收。模板自己藏列会和列设置面板打架（`shared/listFilters.ts:290-292`
//     「只过滤、不改列对象」的警示注释说的正是这件事）。
//
// 与后端的唯一关系：本模板只接受调用方喂进来的**后端原值**，不做 `end − start` 的算术、
// 不拿计数现攒一个率（`shared/numfmt.ts:31-33` 的口径：「看到的数」必须就是「后端算出的那一个」）。
// 唯一的例外是通过率那一格的「0..1 分数 → 整数百分」：那是**展示换算**不是重算，
// 走全仓唯一那份 `shared/passRate.ts`，理由见下面 `passRate` 字段的注释。
import { Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { ReactNode } from "react";
import StatusDot, { toneOfTagColor } from "./StatusDot";
import { fmtDuration, NO_DATA } from "../shared/numfmt";
import { ratePct } from "../shared/passRate";
import { TRIGGERS } from "../shared/runVocab";
import { reportTypeShort } from "../shared/reportVocab";
import { fmtTime } from "../shared/timefmt";

/**
 * 四站的数据形状。`kind` 只决定两件事：**哪些轴整列不存在**（`AXES`）与**时间列的标题**
 * （`TIME_TITLE`）。耗时读哪个字段**不由 kind 决定**，由调用方喂 `elapsedMs` ——
 * 模板不认识 `elapsed_ms` / `actual_seconds` 这些名字。
 */
export type ReportColumnKind = "center" | "ui" | "performance" | "plan";

/**
 * 行必须满足的最小形状：模板只认这八个槽，页面各自的其余字段自带列。
 *
 * ⚠ 比任务简报的六槽多出 `reportType` / `caseCount`：简报「后端只有一处需要动」一节与
 * 测试判据 6 都要求模板画「场景 3」那一格，缺这两槽那条判据无处可钉。以判据为准，
 * 两槽都是**可选**，不改变必填形状（记在 task-F-7-report.md 的「brief 写错的地方」）。
 *
 * 全部槽都是「调用方取到后原样喂」：`elapsedMs` 是毫秒标量（性能站把 `actual_seconds` ×1000 传进来），
 * `passRate` 是后端**原值**（0..1 的裸分数，见该字段的口径注释）。
 */
export interface ReportColumnRow {
  id: string;
  name: string;
  status: string;
  /** 只有 center / ui 两站后端返回这一轴，performance / plan 压根没有 → 整列不出现（见 `AXES`）。 */
  trigger?: string | null;
  elapsedMs: number | null;
  /** center / ui 喂的是列表响应里的 `started_at`（那两站的列表**没有** created_at），
   *  performance / plan 喂 `created_at`。列头随之不同（见 `TIME_TITLE`）——
   *  标题必须说的是这一格真装着的数。 */
  createdAt: string | null;
  /** **后端原值**：0..1 的裸分数，不是百分点位。这一根轴由后端事实定的，不由设计偏好定：
   *  · 报告中心 / UI 报告：`_pass_rate` 返回 `pass / (total − skip)`，分母 ≤0 给 None
   *    （`execution/report_services.py:198-209`，字段 `:112`；UI 同口径同形状，
   *    `ui_test/report_schemas.py:53`）；
   *  · 计划报告：`_rates` 返回 `passed / total`，同为 0..1 的分数，但**空计划给 0.0 而不是 null**
   *    （`testplan/services.py:2430-2437`，字段 `testplan/schemas.py:959`）。
   *  ⇒ 所以模板自己过 `shared/passRate.ts` 的 `ratePct`（全仓唯一那份「分数→整数百分」的算式，
   *    业主裁定的口径：四舍五入、null 不进），换算不在四个调用方各写一遍。反过来说，
   *    **调用方直接把后端字段塞进来就是对的**，不必先 `ratePctNum` —— 原 F-7 简报把这一槽
   *    定成 0..100 轴并要求调用方先换算，是简报写错了轴：那样做会把 100% 显示成「1%」，
   *    而且模板对此完全无声（0.625 会安静地画成「0.625%」）。轴错了就该在类型上改，
   *    不该在注释里提醒。
   *  · 精度：整数百分（`63%`），与同页既有的 `PassRing`（`pages/reports.tsx:45`）同一把尺 ——
   *    那里也是 `ratePctNum(rate)`，两处同源才不会「外壳算一份、环里算一份」（6b V1 变异实测，
   *    见 `shared/passRate.ts:3-8`）。这里**不保留一位小数**：同一个数在同一次筛选下
   *    既是 62.5% 又是 63% 才是问题，统一取环那把尺。
   *  · 口径分歧**不解释**：四站的分母不同（扣不扣 skip）、空集不同（None vs 0.0），
   *    列头只写「通过率」三个字，口径句归页面 —— 只有页面知道自己的分母是什么。
   *  · 已知遗留（接线车道要处置，模板不代它决定）：计划站后端对空计划给 0.0，
   *    于是这一格画「0%」而诚实口径要求「-」。那是后端把「没结论」发成了结论
   *    （`shared/passRate.ts:13-15` 明说 null 才是没结论），既有 `reportsTab.tsx:137` 的环同样画 0%。
   *    改它要么后端把空计划的 0.0 改成 None，要么页面显式判空 —— 都不是列模板的事。 */
  passRate: number | null;
  /** 后端 `report_type()` 发的**全名**（如「场景测试报告」，`report_services.py:66-68`）。 */
  reportType?: string | null;
  /** 条数。null 时那一格只画短词，不画「场景 —」（见下面的裁定注释）。 */
  caseCount?: number | null;
}

/** 各站的 status 词表条目。`color` 的宽度和调用方那几张词表一致：`runVocab.vocabMeta` 的返回
 *  类型是 `TagProps["color"]`，而那是个可选属性 ⇒ 类型上含 `undefined`
 *  （`shared/runVocab.ts:148-171`、`api/performance.ts` 的 STATUS 同形状）。
 *  模板这边不写死：`toneOfTagColor(color?: string)` 本来就把 undefined 翻成 muted。 */
export interface ReportColumnStatusMeta {
  label: string;
  color: string | undefined;
}

export interface ReportColumnOptions<K> {
  /** 必传：四站不是一套词表 —— 报告中心七态（`shared/runVocab.ts:59-67` 的 `STATUSES`）、
   *  性能三值私有词表（`api/performance.ts:80` 附近）、计划报告四态快照（`PLAN_DISPLAY`）。
   *  模板内**不许**硬编码任何 status→中文，也不许 import 某一站的私有词表
   *  （那会让四种形状里的一种变成模板的隐式前提）。 */
  statusMeta: Record<string, ReportColumnStatusMeta>;
  /** 行操作：页面自己给 render。模板不 import `ui/RowActions.tsx` —— 各站的行操作集合本就不同
   *  （报告中心只有「打开」，性能站带删除，计划报告有重命名），模板替它们决定就是假按钮。 */
  renderActions?: (row: K) => ReactNode;
  /** 操作列宽（默认 96，兼容旧站点）。2026-12-20 全站操作列对位 MeterSphere 后，
   *  中心/UI 报告页按 MS ApiReportList 给 150，计划报告页签按 MS TestPlanReportList 给 110。
   *  模板只认这个数，不替各站决定宽度。 */
  actionsWidth?: number;
  /** 操作列标题（默认空串，兼容旧站点）。对位 MeterSphere 的站点传「操作」（MS 列头 i18n operating）。 */
  actionsTitle?: string;
  /** 通过率那一格交回页面渲染。**为什么留这个口子而不是让四站都用模板的纯文本**：这一格在三站
   *  长得本就不同 —— 中心站与 UI 站是 `PassRing`（`pages/reports.tsx:45` 那个环，`data-percent`
   *  被 `reports.test.tsx:236` 逐字钉成后端原值的整数百分），计划站是环 + 文本两件套
   *  （`planDetail/reportsTab.tsx` 的 `data-rate`/`data-execute-rate` 外壳被 `planDetail.test.tsx:946`
   *  钉着）。默认分支只是模板自带的纯文本读数，接线方一律用环覆盖；删默认分支等于删掉
   *  `reportColumns.test.ts` 那组「吃 0..1 原值、只走 `ratePct`」的回归对象。 */
  renderPass?: (row: K) => ReactNode;
  /** 行内锚点**前缀**。不许在模板里写死任何一站的具体前缀（写了就是四种形状共用一张身份证；
   *  计划报告页的既有锚点还是逐行 id 拼接的 `plan-report-row-{id}`，见清单 §5）。
   *  与 `rowTestId` 二选一：给了 `rowTestId` 时本前缀不参与产出。 */
  testId?: string;
  /** **逐行锚点**（`rowTestId` 优先于 `testId`）。为什么不能只做「前缀可变」：计划站三个既有
   *  锚点里，名称是 `plan-report-row-{id}`、状态是 `plan-report-status-{id}`、通过是
   *  `plan-report-pass-{id}`（`planDetail.test.tsx:522`/`:942` 用前者定位、`:945`/`:951` 用后两者）
   *  —— 前缀与后缀都随列而变，光换前缀产不出 `plan-report-row-r1` 这个形状，那一站就接不进来。
   *  判据反过来也成立：这个函数要对每一列都产出锚点，漏一列就是那一列的格子再也定位不到。 */
  rowTestId?: (key: ReportColumnKey, row: K) => string;
  /** 名称格点击。模板只管**形状**（一个 `<a>` 加锚点），不管去哪儿 —— 四站的去处本就不同：
   *  中心站与 UI 站整行可点（`reports.tsx` / `uiReports.tsx` 的 `onRow`），名称那枚 `<a>` 的
   *  onClick 是第二个入口；计划站与性能站的表**没有** `onRow`，名称格是唯一的文字入口
   *  （`planDetail.test.tsx:952` 就是点这个格子断言跳 `/plan-reports/r1`）。
   *  所以这一槽不是可选项的糖：不给它，那两站的名称格会变成一段点不动的灰字。 */
  onNameClick?: (row: K) => void;
}

/** 列 key（同时是 testid 后缀与列设置面板的 key）。 */
export type ReportColumnKey = "name" | "reportType" | "trigger" | "status" | "pass" | "elapsed" | "time" | "ops";

/**
 * 哪些站有哪个轴。**唯一判据是「后端这一站的列表响应给不给得出这一项」**，
 * 实测账目见 `inventory-report-columns.md` §3.5 的七字段总账（逐字核过出参模型）：
 *
 *  · trigger —— `performance/schemas.py` 的 `PerfRunOut`、`testplan/schemas.py` 的
 *    `PlanReportListRowOut` 都没有 trigger 字段；只有 `report_services.py:107`（报告中心）
 *    与 `ui_test/report_schemas.py:48`（UI 报告）有。
 *  · reportType —— 只有 `report_services.py:106` 的 `report_type`；UI 报告页隐含全是 ui_case、
 *    性能与计划后端不发。
 *  · pass —— 报告中心 `report_services.py:112`、UI `report_schemas.py:53`、计划
 *    `testplan/schemas.py:959` 都有；**性能报告没有这个概念**（只有 `error_rate` 与四个计数，
 *    `performance/schemas.py:292-305`），那一页的「错误率」列是它自己的口径，不叫通过率。
 *  · elapsed —— 报告中心 `elapsed_ms`（`report_services.py:113`）、UI `elapsed_ms`
 *    （`report_schemas.py:54`）、性能 `actual_seconds`（`performance/schemas.py:307`）都有；
 *    **计划报告后端压根没有这一项**（清单 §3.5，现状 `reportsTab.tsx:120-148` 也确实没有耗时列）。
 *
 * 裁的是**列**、不是把一列全画成 `-`：「这一站没这个概念」与「这一站每一条都没取到」
 * 是两句不同的话，全哨兵列是把前者演成后者。
 */
const AXES: Record<ReportColumnKind, { trigger: boolean; reportType: boolean; pass: boolean; elapsed: boolean }> = {
  center: { trigger: true, reportType: true, pass: true, elapsed: true },
  ui: { trigger: true, reportType: false, pass: true, elapsed: true },
  performance: { trigger: false, reportType: false, pass: false, elapsed: true },
  plan: { trigger: false, reportType: false, pass: true, elapsed: false },
};

/**
 * 时间列的标题随站而变。为什么不能四站同一个标题：这一格装的东西本就不同 ——
 * 报告中心与 UI 报告的列表响应里**只有** `started_at`（`report_services.py:114`、
 * `ui_test/report_schemas.py:55`，两站的列表都不发 created_at），列头写「创建时间」
 * 就是给开始时间贴错标签；性能与计划喂的是 `created_at`（`TimestampMixin`），
 * 计划那一列的语义还是**报告生成时刻**（清单 §3.4）。
 * 标题与数据不匹配属于「主动说错」，不是「没说」——所以这里按站分开，不是风格选择。
 */
const TIME_TITLE: Record<ReportColumnKind, string> = {
  center: "开始时间",
  ui: "开始时间",
  performance: "创建时间",
  plan: "创建时间",
};

/** 列序：名称 / 报告类型 / 触发方式 / 结果 / 通过率 / 耗时 / 创建时间 / 操作。
 *  全轴恰好 8 列 = 首屏可见列的上限（交互规范 §7，`pages/reports.tsx:206-208`、
 *  `pages/uiReports.tsx:44-45` 各站就是按这条自写 defaultHidden 的；`product.contract.test.ts:13-33`
 *  那条默认收起门只扫六个核心列表、不含报告页，所以这条口径在模板这边只能靠列序本身守住）。
 *  「四站相对次序一致」不等于「长一样」——不存在的轴整列不出现（见 `AXES`）。 */
const ORDER: ReportColumnKey[] = ["name", "reportType", "trigger", "status", "pass", "elapsed", "time", "ops"];

/**
 * `opts.testId` 缺省时的锚点前缀（产出 `report-col-name` 这种形状）。
 * 做成缺省而不是必传，是为了让「调用方忘了写 testId」不会产出一堆没有锚点的单元格
 * ——验收与 e2e 都靠它们定位。任何一站要自己的前缀（`report-` / `ui-report-` / `plan-report-`）
 * 就在调用点传，模板不替任何一站写死它自己的那一张身份证。
 */
const DEFAULT_TEST_ID_PREFIX = "report-col";

/** 触发徽标文案：`icon + " " + label`（图标与文字之间一个半角空格）。
 *  拼法照 `pages/reports.tsx:386`、`pages/uiReports.tsx:292` 的既有形状——那两处被
 *  `pages/reports.test.tsx:135` 与 `pages/runs.test.tsx:195` 逐字钉成
 *  `["✎ 调试","▶ 手动","◷ 定时","✦ Pilot"]`，改拼法就是改已钉文案。 */
function triggerBadgeText(v: string): string {
  // 查 TRIGGERS **全表**：徽标报的是「这条已经发生了什么」，库里存了 webhook 就得照实画。
  // 查 SELECTABLE_TRIGGERS（剔掉 reserved 的「可承诺」子集）会把库里真存着的值静默吞掉——
  // 那套裁剪只属于筛选项，`shared/runVocab.ts:15-21`（TriggerMeta.reserved）与 `:38-46`
  // 的注释明令把徽标和筛选项分开。降级带 `icon: "?"` 沿用 `reports.tsx:385`：陌生触发要看得出陌生。
  const m = TRIGGERS[v] ?? { icon: "?", label: v };
  return m.icon + " " + m.label;
}

/** 触发徽标的 Tag 色；词表外的值用 "default"（同 `reports.tsx:385` 的 `color: "default"` 兜底）。 */
function triggerBadgeColor(v: string): string {
  return TRIGGERS[v]?.color ?? "default";
}

/**
 * 造一站的报告列。
 *
 * 返回**全列**（不含勾选列）：调用方拿去喂 `applyColumnPrefs` 做默认收起，
 * 再把过完偏好的那套交给 `columnsScrollX` 算表宽（`shared/listFilters.ts:332-338`）。
 * 本模块**不导出**任何 `scroll.x` 值，也不导出宽度合计——表宽必须由过完筛选的列现算，
 * 写死的表宽在藏列后不会缩（`scrollX.contract.test.ts:1-17` 那条门的原话）。
 */
export function reportColumns<K>(
  kind: ReportColumnKind,
  opts: ReportColumnOptions<K>,
): ColumnsType<ReportColumnRow & K> {
  const axes = AXES[kind];
  const prefix = opts.testId ?? DEFAULT_TEST_ID_PREFIX;
  /** 单元格锚点。给了 `rowTestId` 就整格交给它（计划站的锚点是逐行 id 拼的，前缀换不出来），
   *  否则 = 前缀 + 列 key。**必须带 row 参数**：锚点在 `render` 里才拿得到行，
   *  在列定义层算锚点等于宣布「这一列每行同一个 id」——那是重复的 DOM id，不是锚点。 */
  const cellId = (key: ReportColumnKey, row: K): string =>
    opts.rowTestId ? opts.rowTestId(key, row) : `${prefix}-${key}`;

  const out: ColumnsType<ReportColumnRow & K> = [];
  for (const key of ORDER) {
    switch (key) {
      case "name":
        // 名称列不写 width：它是整表唯一的柔性列，宽度下限由调用方在 columnsScrollX 里给
        //（`reports.tsx:375`、`uiReports.tsx:282-283` 两处既有形状都不写）。
        out.push({
          title: "名称",
          key: "name",
          render: (_v: unknown, row) => (
            <a data-testid={cellId("name", row)} onClick={() => opts.onNameClick?.(row)}>{row.name}</a>
          ),
        });
        break;

      case "reportType":
        if (!axes.reportType) break;
        // 96 = 与触发方式列同宽（`reports.tsx:381`、`uiReports.tsx:290` 都是 96）：同为
        // 单枚徽标量、同为「短词（+一个数）」的密度，同一类内容用同一把尺，不另定一个数。
        out.push({
          title: "报告类型",
          key: "reportType",
          width: 96,
          align: "right",
          render: (_v: unknown, row) => {
            // 锚点恒定在这一格外层（与 trigger/pass/elapsed/time 同一形状）：
            // 每格都带锚点，逐列数格子才是可做的判据。
            // 用 `!` 而不是 `== null`：后端 `report_type: str = ""`（report_services.py:106）
            // 的默认值就是空串，空串同样画不出来 —— 一格空白既不是读数也不是哨兵，
            // 而哨兵说的才是实情（「这一格没有值」）。
            if (!row.reportType) {
              return <span data-testid={cellId("reportType", row)}>{NO_DATA}</span>;
            }
            const short = reportTypeShort(row.reportType);
            // 条数缺失时**整格只画短词**：拼出「场景 —」是把两个字段拼成一个假读数——
            // 「—」紧贴短词会被读成「场景 0 条」，而实情是条数没取到
            //（`report_services.py:111` 的 `stats` 是 `dict | None`，`stats.total` 可缺）。
            return (
              <span data-testid={cellId("reportType", row)}>
                {short}
                {row.caseCount == null ? "" : <span className="tp-num"> {row.caseCount}</span>}
              </span>
            );
          },
        });
        break;

      case "trigger":
        if (!axes.trigger) break;
        // 96：`reports.tsx:381` 与 `uiReports.tsx:290` 两处既有宽度一致，沿用不另定。
        out.push({
          title: "触发方式",
          key: "trigger",
          width: 96,
          render: (_v: unknown, row) =>
            // 判空用 `!`：空串走到下面会渲染出一枚「? 」（问号 + 空格 + 空标签）的徽标 ——
            // 那不是「没取到」，那是一枚读不出来的假徽标。哨兵才是实情。
            !row.trigger ? (
              <span data-testid={cellId("trigger", row)}>{NO_DATA}</span>
            ) : (
              <Tag data-testid={cellId("trigger", row)} color={triggerBadgeColor(row.trigger)}>
                {triggerBadgeText(row.trigger)}
              </Tag>
            ),
        });
        break;

      case "status":
        // 104：`reports.tsx:388` / `uiReports.tsx:286` 两处既有宽度一致。
        // 形状取 StatusDot（`ui/StatusDot.tsx:1-5` 的理由：状态是「程度」不是「分类」，
        // 一列描边小方块要先认颜色再看字，比 6px 圆点慢）。色由调用方给的 Tag 色名翻译
        //（`toneOfTagColor` 是那张翻译表的唯一一份，`ui/StatusDot.tsx:12`）。
        out.push({
          title: "结果",
          key: "status",
          width: 104,
          render: (_v: unknown, row) => {
            const known = opts.statusMeta[row.status];
            // 查不到就渲染原码：宁可生码，不可撒谎（口径同 `shared/runVocab.ts:148-171`）。
            return (
              <StatusDot
                testId={cellId("status", row)}
                tone={toneOfTagColor(known ? known.color : "default")}
              >
                {known?.label ?? row.status}
              </StatusDot>
            );
          },
        });
        break;

      case "pass":
        if (!axes.pass) break;
        // 92 + 右对齐：`reports.tsx:393` / `uiReports.tsx:294` 既有形状。数字列右对齐是为了
        // 小数点不逐行漂移（`reports.tsx:392` 的注释说的正是这件事）。
        // 只换算不重算、不解释分母（裁定 5）：ratePct 是全仓唯一那份「分数→整数百分」，
        // 与同页 PassRing 同源。列头的口径句留给接线车道的页面自己写。
        //
        // `renderPass` 在场时**模板不再套锚点壳**：这一格的读数交给页面渲染，锚点也归它带
        // （中心/UI 站的 PassRing 自带 `report-pass-rate`、计划站那件套自带 `plan-report-pass-{id}`）。
        // 模板在这里再包一层 `data-testid` 就是同一格两个锚点，RTL 的 getByTestId 遇到
        // 重复 id 直接抛错 —— 那不是判据变严，那是把测试写坏。title/width/align 仍由模板给：
        // 那三样才是「四站统一」的部分，环与文本是各站的读数外壳。
        out.push({
          title: "通过率",
          key: "pass",
          width: 92,
          align: "right",
          render: (_v: unknown, row) => (opts.renderPass ? opts.renderPass(row) : (
            <Typography.Text className="tp-text-sm tp-num" data-testid={cellId("pass", row)}>
              {row.passRate === null ? NO_DATA : ratePct(row.passRate)}
            </Typography.Text>
          )),
        });
        break;

      case "elapsed":
        if (!axes.elapsed) break;
        // 92 + 右对齐：`reports.tsx:400` / `uiReports.tsx:296` 既有形状。
        // null → `-`，真 0 → "0 ms"：三态不混（`shared/numfmt.ts:42-46`）是这份模板存在的理由之一。
        out.push({
          title: "耗时",
          key: "elapsed",
          width: 92,
          align: "right",
          render: (_v: unknown, row) => (
            <Typography.Text className="tp-text-sm tp-num" data-testid={cellId("elapsed", row)}>
              {fmtDuration(row.elapsedMs)}
            </Typography.Text>
          ),
        });
        break;

      case "time":
        // 168：`reports.tsx:405` / `uiReports.tsx:303` 两处既有宽度一致——这一列装的是
        // `fmtTime` 默认形状的 `2026-11-15 11:24:05`（`shared/timefmt.ts:44-47`）。
        // 收不收秒（`{seconds:false}` 出 16 字串）由调用方决定，模板不动：那是各站列宽预算的事。
        out.push({
          title: TIME_TITLE[kind],
          key: "time",
          width: 168,
          render: (_v: unknown, row) => (
            <Typography.Text className="tp-text-sm" data-testid={cellId("time", row)}>
              {fmtTime(row.createdAt) ?? NO_DATA}
            </Typography.Text>
          ),
        });
        break;

      case "ops":
        // 没有行操作就不出这一列：空操作列是一条 96px 的白柱，占首屏一个列位而零信息。
        if (!opts.renderActions) break;
        // 宽度默认 96；呼叫方可用 `actionsWidth` 覆盖为 MeterSphere 对应列宽
        //（中心/UI 报告 150、计划报告页签 110），不传时保持旧站点行为不变。
        // 动作内容整个交回调用方：那条门的反模式是「动作列的 <Space> 里 ≥2 个 <Button>」
        //（`product.contract.test.ts:178-198`），模板自己往里塞就是第一处违规。
        out.push({
          title: opts.actionsTitle ?? "",
          key: "ops",
          width: opts.actionsWidth ?? 96,
          fixed: "right",
          render: (_v: unknown, row) => <span data-testid={cellId("ops", row)}>{opts.renderActions?.(row)}</span>,
        });
        break;
    }
  }
  return out;
}

/**
 * 这一站的列 key 全集（不含 `ops`）——给调用方建 `ColumnChoice[]` 用，免得每站手抄一份
 * key 清单再和这里的列定义对不上（对不上就是「列设置面板能勾、表头不动」的假把手，
 * `pages/reports.tsx:204-205` 的注释记录的正是那次事故）。
 */
export function reportColumnKeys(kind: ReportColumnKind): ReportColumnKey[] {
  return reportColumns<ReportColumnRow>(kind, { statusMeta: {} }).map(
    (c) => String(c.key) as ReportColumnKey,
  );
}

/**
 * 把模板列接到**本站的后端行**上（接线波用的那根管子）。
 *
 * 为什么不直接 `reportColumns<PageRow>`：模板只认 `ReportColumnRow` 那八个槽，而四站行上
 * 这些字段各有名字（`subject_name` / `case_name` / `name`，`elapsed_ms` / `actual_seconds` /
 * 压根没有）。让模板去认这些名字就是把四种数据形状的差异藏进一个函数（文件头 `:13-17`），
 * 而让页面把整表 `map` 成一份新行数组又要为每行多造一个对象（渲染期分配，且 `rowKey` 与
 * 引用相等都会漂）。所以这里只包一层 `render`：**行还是页面那一份对象**，槽在渲染时现算。
 *
 * `slot` 必须是纯的取值映射（读字段、不做算术）：`elapsedMs` 单位归一（秒→毫秒）可以，
 * `end − start` 那种减法不可以（`:19-20` 的口径：看到的数就是后端算出的那一个）。
 *
 * 返回的列 `render` 收到的第一参仍是 antd/ProTable 传的 `dataIndex` 值 —— 模板不读它，
 * 所以这里不特殊处理。
 */
export function bindReportColumns<Page extends { id: string }>(
  kind: ReportColumnKind,
  opts: ReportColumnOptions<ReportColumnRow & Page>,
  slot: (row: Page) => ReportColumnRow,
): ColumnsType<Page> {
  const cols = reportColumns<ReportColumnRow & Page>(kind, opts);
  return cols.map((c) => {
    const render = c.render as unknown as
      ((v: unknown, row: ReportColumnRow & Page, i: number) => ReactNode) | undefined;
    if (typeof render !== "function") return c as unknown as ColumnsType<Page>[number];
    return {
      ...c,
      render: (v: unknown, row: Page, i: number): ReactNode =>
        render(v, { ...row, ...slot(row) } as ReportColumnRow & Page, i),
    } as unknown as ColumnsType<Page>[number];
  });
}
