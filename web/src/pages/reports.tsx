// 报告中心（T22，§11.4.15）：时间（默认近 7 天）/场景/触发/执行人/环境/结果筛选 +
// 通过率环形进度 + 「含调试」开关（默认关——Review Focus 11：报告是结论，调试去运行记录页）。
// 诚实条款（P1-5 裁定 D）：「移除」= 从报告列表隐藏的投影（run_record 置 hidden，执行记录
// 本体永不物理删，§14 审计事实）；「重命名」= 只加 title 列（run 记录不可变，快照名仍在）。
// 存储位 run_record.title/hidden（迁移 0113，lead 落）+ 写面 PATCH /reports/{run_id}
// （execution/report_services.py::report_update，perm=api:run:update）。无 api:run:update 时
// 行内「移除」圆钮与 ⋯ 里的重命名都不渲染（无权限的按钮不渲染，不是置灰）。
// 勾选后的批量动作：「导出所选」（exportRowsCsv）与「从列表移除」（隐藏投影，0133）。
// P1-12 起表头支持跨页全选（useRowSelect 的 fetchAllIds，拉当前筛选下全部 id，上限 500）；
// 导出所选在勾选跨页时会补齐当前页没见过的行，不拿「本页那几条」冒充满选导出。
// 契约（nav.spec 钉）：根节点 data-testid="page-reports" + PageHead 标题「报告中心」。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Card, Input, Modal, Progress, Select, Space, Switch, Tooltip, Typography, message } from "antd";
import { ChartOutlined, DeleteOutlined, InfoCircleOutlined, ReloadOutlined } from "../ui/icons";
import type { ColumnsType } from "antd/es/table";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import ListPanel from "../ui/ListPanel";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import type { RowActionItem, RowOperatorItem } from "../ui/RowActions";
import { rowSelBatch } from "../ui/batchMenu";
import { SELECT_COL_WIDTH, useRowSelect } from "../ui/useRowSelect";
import { exportRowsCsv } from "../shared/batchRun";
import { fetchAllIds } from "../shared/selectAll";
import StatBlock from "../ui/StatBlock";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { reportApi, type ReportRow } from "../api/report";
import { sceneApi } from "../api/scene";
import { get } from "../api/client";
import { failureApi, type FailureDistributionOut, type FailureDistributionQuery } from "../api/failure";
import { useWallWidth, wallColumns, WALL_MIN_CONTENT } from "../shared/statsWall";
import { fmtCount, fmtPercent, NO_DATA } from "../shared/numfmt";
import { FAILURE_UNKNOWN_KEY } from "../shared/failureVocab";
import { ListPager } from "../shared/listPagination";
import { useServerList } from "../shared/useServerList";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import type { Option } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, columnsScrollX, emptyFilter, isFilterEmpty } from "../shared/listFilters";
import type { ColumnChoice, FilterDoc } from "../shared/listFilters";
import { bindReportColumns } from "../ui/reportColumns";
import type { ReportColumnKey, ReportColumnRow } from "../ui/reportColumns";
import { fmtTime } from "../shared/timefmt";
import { useNarrowLayout } from "../ui/useNarrowLayout";

import { SELECTABLE_TRIGGERS, STATUSES, SUBJECT_TYPES } from "../shared/runVocab";
import { pctAttr, ratePctNum } from "../shared/passRate";
import { tokensFor } from "../theme";
import { useTheme } from "../ui/themeMode";
import { useNavigate, useSearchParams } from "react-router-dom";
import type { EnvRow, Page } from "../api/api";

/** 通过率环：null（分母≤0，全跳步/空集）画「-」，不画 0%——0% 是结论，「-」是没结论。 */
export function PassRing({ rate, size = 34 }: { rate: number | null; size?: number }) {
  // 色按 mode 现取。理由换了：实测（2026-11-22 headless）rc-progress 把 stroke 写进
  // **inline style**（rc-progress/lib/Circle/util.js:29 getCircleStyle 返回 {stroke}），
  // var() 在那条通路上是解析的——旧注释「Circle.js:69 是呈现属性、不认变量」经实测为假。
  // 仍取具体值走的是统一约定：SVG 的 stroke **属性**通路不认变量（antd 在 trail 上
  // attr 与 style 两路都写），与 echarts/monaco/xyflow 同一套按 mode 取色的写法。
  const mode = useTheme((s) => s.mode);
  const t = tokensFor(mode);
  if (rate == null) {
    return (
      <span data-testid="report-pass-rate" data-percent={pctAttr(rate)}
        className="tp-tertiary"
        style={{ display: "inline-flex", width: size, alignItems: "center", justifyContent: "center" }}>
        -
      </span>
    );
  }
  const pct = ratePctNum(rate);
  const color = pct >= 100 ? t.func.success : pct >= 60 ? t.func.warning : t.func.error;
  return (
    // data 属性落在外层 span：antd Progress 不保证转发未知 prop，测试事实不能押在它身上。
    // 值走 pctAttr（和 reportDetail 概览卡外壳同一个函数）——两处若有两份算式，
    // 断言钉住一份就等于没钉（6b V1 变异实测），同源之后分歧在源码层不存在。
    <span data-testid="report-pass-rate" data-percent={pctAttr(rate)} style={{ display: "inline-flex" }}>
      <Progress type="circle" size={size} percent={pct} strokeColor={color} trailColor={t.split}
        format={() => <span style={{ fontSize: 10 }}>{pct}%</span>} />
    </span>
  );
}

/** D422 §8.2「失败类型分布」墙（报告中心消费面）。
 *
 *  口径全部复用页面已应用的筛选（计划原文「先定口径再画数——和报告列表同一次
 *  筛选算出来的数」）：days → daysAgoIso（0=不限则不传 since，不另造时间轴）、
 *  subject/subjectType → subject_id/subject_type（有值才传）、includeDebug →
 *  include_debug（只 true 才传，与 load() 同形：qs() 会把 false 也编码上线，
 *  传了就是第二套默认）。不读 current/pageSize——墙是项目级聚合，分页不是筛选，
 *  「刷新」按钮重取列表时墙不动，下一次筛选变化才随同重取（计划口径：随页面
 *  既有筛选节奏重取）。
 *  桶序 / label / suggestion 一律用响应原样（后端 docstring：枚举序即展示序，
 *  前端不排序、不重算）；占比 fmtPercent(ratePctNum(count/total))——先过 passRate
 *  的单根分数轴，不在此处第二次四舍五入；total≤0 → NO_DATA「-」守卫不拆（PassRing
 *  同源：0% 是结论，「-」是没结论；畸形回执 total=0 而桶带计数时画 Infinity% 是撒谎）。
 *
 *  裁 0 计数桶是设计裁定（计划 D422 §8.2 明许，非默认动作）：11 桶直排太碎、且一排
 *  「0」对「哪里在坏」零信息量；被裁桶不静默——有正值桶时上方一句话写明「另有 N 类
 *  计数为 0」并指路运行记录页的失败类型筛选（runs.tsx 的 failure_kind 候选 + 「为空/
 *  不为空」操作符覆盖全量十键与未分类），信息量有交代。全量桶序仍是后端的事实，前端不重排。
 *  全 0（健康项目的常态）单独一句「没有失败、出错或被取消的终态运行」——口径词照
 *  WRITTEN_STATUSES 的三终态说，不写「没有运行」（跑过且全通过 ≠ 没跑）。
 *  未分类桶（kind=unknown）随 items 原位垫底，副行同样是占比（见下方 hint 裁定：它
 *  也在墙上，就吃同一把尺），它的处置建议走标签旁 info 浮层；本组件族不指定色。 */
function FailureWall({ pid, perms, f }: { pid: string; perms: string[]; f: Filters }) {
  // 门禁在后端（failure_services.py perm="api:run:read"）；前端缺位时整块不渲染——
  // 空墙会把「无权看」演成「没有失败」，那是撒谎。
  const canRunRead = can(perms, "api:run:read");
  const [dist, setDist] = useState<FailureDistributionOut | null>(null);
  // 静默失败显形（同 workbench 统计墙 wb-stats-failed）：loading 期不许闪「没取到」，
  // 落定失败才说；改筛选先撤回旧「没取到」——本轮还没结论。
  const [failed, setFailed] = useState(false);
  // 列数跟容器实测宽走（D419 同族机制）；jsdom 量不到 → width=null → 不写行内覆盖，
  // 落 CSS .tp-wall 的 auto-fill 兜底。
  const wall = useWallWidth();
  useEffect(() => {
    if (!canRunRead) return undefined;
    let dead = false;
    const q: FailureDistributionQuery = { project_id: pid };
    if (f.days > 0) q.since = daysAgoIso(f.days);
    if (f.subject) q.subject_id = f.subject;
    if (f.subjectType) q.subject_type = f.subjectType;
    if (f.includeDebug) q.include_debug = true;
    setFailed(false);
    // silent 请求失败不弹 toast，页面自己说明白（墙是辅助信息，不抢红 Alert）。
    failureApi.distribution(q)
      .then((r) => { if (!dead) setDist(r); })
      .catch(() => { if (!dead) { setDist(null); setFailed(true); } });
    return () => { dead = true; };
  }, [canRunRead, pid, f.days, f.subject, f.subjectType, f.includeDebug]);
  if (!canRunRead) return null;
  const total = dist?.total ?? 0;
  // 只留 count>0 的桶上墙（裁桶裁定见组件头注）；filter 保序，不排序。
  const shown = (dist?.items ?? []).filter((i) => i.count > 0);
  const zeroCount = (dist?.items ?? []).filter((i) => i.count === 0).length;
  return (
    <div style={{ flex: "0 0 auto", marginBottom: "var(--tp-gap-sm)" }}>
      {dist && shown.length === 0 && (
        // 全 0 是这张墙最常出现的形态（健康项目），所以它得有一句好话可说，
        // 而不是「另有 11 类计数为 0」这种把结论推给读者的注脚。口径词照
        // WRITTEN_STATUSES 的三个终态说（failed/error/cancelled），不写「没有运行」
        // ——窗口里可能跑了几十次全通过，那是通过，不是没跑。
        <div className="tp-card tp-cardfoot-strip" style={{ marginBottom: "var(--tp-gap-xs)" }}>
          <Typography.Text type="secondary" data-testid="rfail-wall-clean" className="tp-text-sm">
            当前口径下没有失败、出错或被取消的终态运行。
          </Typography.Text>
        </div>
      )}
      {zeroCount > 0 && shown.length > 0 && (
        <div className="tp-card tp-cardfoot-strip" style={{ marginBottom: "var(--tp-gap-xs)" }}>
          <Typography.Text type="secondary" data-testid="rfail-wall-zero-note" className="tp-text-sm">
            另有 {zeroCount} 类在当前口径下计数为 0——全量桶序与 0 计数桶在「运行记录」页的失败类型筛选里逐个可查。
          </Typography.Text>
        </div>
      )}
      <div ref={wall.ref} className="tp-wall" data-testid="rfail-wall"
        style={{
          "--tp-wall-min": `${WALL_MIN_CONTENT}px`,
          ...(wall.width !== null
            ? { gridTemplateColumns: `repeat(${wallColumns(wall.width, shown.length)}, minmax(${WALL_MIN_CONTENT}px, 1fr))` }
            : {}),
        } as React.CSSProperties}>
        {shown.map((it) => (
          <Card size="small" key={it.kind}>
            {/* 副行一律「占比 X」——这张墙的全部价值是横向比较，九行占比 + 一行长句
                就读不出「谁占大头」。计划 §8.2 只规定未分类桶**如实标注 label**，没
                规定副行内容，所以这里由设计裁定统一形状（口径同 numfmt：一处定，页
                面不再各写各的）。未分类桶的处置建议没丢：挪进标签旁的 info 浮层
                （§7.2「口径解释写字不写画布旁」同族）。StatBlock 的 hint 是
                nowrap + ellipsis，78 字的建议在那一行会被静默裁成半句——这才是必须
                换位置的真实理由（不是审美）。
                total 守卫不许拆：后端事实是 total=Σcounts，但畸形回执下 2/0 会画
                「占比 Infinity%」——「没结论」一律 NO_DATA「-」，绝不画假百分比
                （与 PassRing 同源）。 */}
            <StatBlock size="sm" testId={`rfail-bucket-${it.kind}`}
              label={it.kind === FAILURE_UNKNOWN_KEY ? (
                <span style={{ display: "inline-flex", alignItems: "center", gap: "var(--tp-gap-xs)" }}>
                  {it.label}
                  <Tooltip title={it.suggestion}>
                    {/* testid 刻意不落 `rfail-bucket-` 前缀：桶序断言用
                        [data-testid^='rfail-bucket-'] 数墙上的桶，挂在这个前缀下会多出一个幽灵桶。 */}
                    <Button size="small" type="text" data-testid="rfail-unknown-tip"
                      aria-label="未分类口径说明" icon={<InfoCircleOutlined />} />
                  </Tooltip>
                </span>
              ) : it.label}
              value={fmtCount(it.count)}
              unit="次"
              hint={`占比 ${dist && total > 0 ? fmtPercent(ratePctNum(it.count / total)) : NO_DATA}`}
            />
          </Card>
        ))}
      </div>
      {failed && (
        // 「取不到」与「没有」两态不共用容器（§7.3）：空墙是「没有失败」，这句是「没取到」。
        <div className="tp-card tp-cardfoot-strip">
          <Typography.Text type="secondary" data-testid="rfail-wall-failed" className="tp-text-sm">
            失败类型分布没取到，改筛选或刷新后可重试
          </Typography.Text>
        </div>
      )}
    </div>
  );
}

/** 近 N 天的 since（UTC ISO，后端 _parse_iso 认 naive=UTC 口径，R62）。 */
function daysAgoIso(days: number): string {
  const d = new Date(Date.now() - days * 86400_000);
  return d.toISOString().replace("Z", "").replace(/:\d{2}\.\d{3}$/, "");
}

// D215：列设置面板要露的列（key 与下方 columns 的 key 逐字对上，对不上就是「面板能勾、
// 表头不动」的假把手——reports.test.tsx 的列设置用例钉这一环）。
//
// D822：列序对齐 MeterSphere 接口报告列表（web/.tmp/r2-api-ms-report-1440-fresh.png，
// 2026-12-25 线上 1440 实测）：勾选 / 名称 / 报告类型 / 创建人 / 创建时间 / 结束时间 /
// 触发方式 / 状态 / 操作。MS 没有的本站列（通过率 / 步骤 / 耗时 / 环境 / 开始时间）接在
// 状态之后、操作之前，模板列之间的相对次序（name→reportType→trigger→status→pass→
// elapsed→time→ops）原样保留。MS 自己是 9 格（含勾选与操作共 8 个具名列 + 勾选），
// 本站硬门更紧（§7：首屏含勾选 + 操作 ≤8）⇒ 12 个数据列里只留 6 个默认可见：
// **名称 / 报告类型 / 创建人 / 触发方式 / 状态 / 通过率**，其余六列默认收起（勾选 + 6 + 操作 = 8）。
// D1051：MS 报告列表首屏第二根具名列就是「报告类型」（同上截图），本站 D822 曾把这一格让给
// 「环境」；本轮把默认可见的第 6 格换回 MS 有的「报告类型」（96 宽），「环境」改为默认收起
// （列设置仍能勾回）——MS 列表本来就没有环境列。其余收起列不变：
//   创建时间 / 结束时间（MS 有；MS 首屏同样有，本站为守 ≤8 收掉）
//   步骤 / 耗时（钻细节的第二眼）
//   开始时间（本站 started_at 槽；MS 用 创建时间 / 结束时间 两个列头，已由上面两列接住）
// 两处都要写 defaultHidden，只写列不写这里 = 列设置勾不到，只写这里不写列 = 面板与表头各说一套。
// 列设置的 label 与表头逐字一致（D822 起 status 读「状态」、creator 读「创建人」，同 MS）。
const REPORT_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "名称" },
  { key: "reportType", label: "报告类型" },
  { key: "creator", label: "创建人" },
  // D813：MS 接口报告列表有「创建时间 / 结束时间」两个列头；后端 report_list 已把
  // run_record 的 created_at / finished_at 透传出来。两列默认收起（首屏 ≤8 列的门不变），
  // 列设置里能勾回 —— 与下面列对象的 defaultHidden 必须同一批。
  { key: "created", label: "创建时间", defaultHidden: true },
  { key: "finish", label: "结束时间", defaultHidden: true },
  { key: "trigger", label: "触发方式" },
  { key: "status", label: "状态" },
  { key: "pass", label: "通过率" },
  { key: "steps", label: "步骤", defaultHidden: true },
  { key: "elapsed", label: "耗时", defaultHidden: true },
  { key: "env", label: "环境", defaultHidden: true },
  { key: "time", label: "开始时间", defaultHidden: true },
];

/** 模板返回的那几列里本页默认收起的（与上面 REPORT_COL_CHOICES 的 defaultHidden 同一批）。
 *  写成一份名单而不是逐列 if：模板**返回全列**（`ui/reportColumns.tsx:15-17`：它自己藏列会和
 *  列设置面板打架），所以收谁是本页的事，一处写清比散在三个三元里好核对。 */
const TEMPLATE_HIDDEN: ReportColumnKey[] = ["elapsed", "time"];

/** D822：整表列序（含本站自备列与 ops）——对齐 MS 线上表头顺序，见 REPORT_COL_CHOICES 上注释。
 *  bindReportColumns 产出的模板列相对次序仍是模板那份 ORDER，只是在本页被插进了本站列；
 *  `sort` 只按这张名单重排，不改任何列的 render / title / width。 */
const REPORT_COL_ORDER: string[] = [
  "name", "reportType", "creator", "created", "finish", "trigger", "status", "pass",
  "steps", "elapsed", "env", "time", "ops",
];

/** 模板列 → 本页旧锚点。这四个名字被既有测试逐字钉死（用例见下面 `rowTestId` 的注释），
 *  不在表里的列（reportType / elapsed / ops）落模板缺省的 `report-col-<key>`。 */
const REPORT_ROW_TEST_ID: Partial<Record<ReportColumnKey, string>> = {
  name: "reports-row-link",
  trigger: "report-trigger",
  status: "report-status",
  time: "report-time",
};

/** 后端行 → 模板的八个槽。只搬字段、不做算术（`ui/reportColumns.tsx:19-20`）。
 *  模板的时间格装的是 started_at，列头因此是「开始时间」（模板的 `TIME_TITLE.center`）。
 *  D813 起列表另外收到 created_at / finished_at，由本页自己补的两列走（见下方
 *  「创建时间 / 结束时间」列），模板的 time 槽仍喂 started_at —— 两格不许互相顶替。 */
function reportSlot(r: ReportRow): ReportColumnRow {
  return {
    id: r.id,
    // P1-5 裁定 A：重命名过的报告读 title，从未重命名的回落 subject_name 快照（§14 自包含：
    // 用例删了历史名还在）。title 缺省（0113 未落/该行未改名）时 === null，?? 自然回落，不编造。
    name: r.title ?? r.subject_name,
    status: r.status,
    trigger: r.trigger,
    elapsedMs: r.elapsed_ms,
    createdAt: r.started_at,
    passRate: r.pass_rate,
    reportType: r.report_type,
    caseCount: typeof r.stats?.total === "number" ? r.stats.total : null,
  };
}

/** 模板列 → 后端字段名，**只为「导出所选」而存在**：`shared/batchRun.ts:60-72` 的 exportRowsCsv
 *  不看列的 render，它自己按 `dataIndex` 从行上取值（模板列没有 dataIndex，于是那六列会从
 *  CSV 里整列消失——表头和值都没了，这是接线会静默引入的回归，界面上看不出来）。
 *  画面上模板读的是 `reportSlot` 那份槽，导出读的是这张表，两份的对应关系就写在这一处旁边。 */
const REPORT_EXPORT_DATA_INDEX: Partial<Record<ReportColumnKey, string>> = {
  name: "subject_name",
  trigger: "trigger",
  status: "status",
  pass: "pass_rate",
  elapsed: "elapsed_ms",
  time: "started_at",
};

interface Filters {
  days: number; // 7 / 30 / 0=不限
  subject: string; // 场景下拉（列表数据里出现的场景名；后端按 subject_id 筛）
  // R112：对象类型（后端 subject_type 筛选；场景下拉只装场景，UI 运行以前筛不出来）
  subjectType?: string;
  trigger?: string;
  status?: string;
  envId?: string;
  createdBy?: string;
  includeDebug: boolean;
}

/** D1380：模块内报告入口的「首次为空」口径。报告中心的默认空态写的是「跑一次场景」——
 *  那一页混排所有对象类型，这句话成立；但 ADB 报告页锁死 subject_type=adb_case，
 *  递一个「去场景执行一次」既指错控件（场景跑不出 adb_case 报告），权限位 scenario:run
 *  也管不着 adb 执行（写端点是 adb:case:run，见 adbCaseDetail.tsx 的 canRun）。
 *  所以把标题/说明/主行动的四处字面量一起交给薄壳页给；不传时逐字保持报告中心原样。 */
export interface ReportsEmptyPreset {
  title: string;
  desc: string;
  /** 主行动的权限位（与真实写端点同一枚，缺位不画点不动的假门）。 */
  actionPerm: string;
  actionLabel: string;
  actionTestId: string;
  /** 主行动落点（必须是路由表里的真实入口）。 */
  actionTo: string;
}

/** prop: 模块内报告入口（API 报告 / ADB 报告 / UI 报告薄壳页）锁定了 subject_type，
 *  不用 URL query 再筛一次。不传 prop 时回落到 /reports?subject_type=xxx 深链（作为备用）。
 *  prop 优先：同一个 /reports pane 里 query 变了不会覆盖 prop 锁定的类型。 */
export function ReportsWorkbench({ presetSubject: propPreset, defaultDays = 7, toolbarLead, hideFailureWall, emptyPreset }: {
  presetSubject?: string;
  /** D1380：模块内报告入口的首次为空口径；不传 = 报告中心原样（还没有报告 / 去场景执行一次）。 */
  emptyPreset?: ReportsEmptyPreset;
  /** D821：模块内报告入口（接口报告）不画失败类型分布墙——MS 线上没有这块，
   *  报告中心的 /reports 仍保留。默认 false，不影响中心、adbReports 等调用方。 */
  hideFailureWall?: boolean;
  /** D756：模块内报告入口默认「不限时间」——MeterSphere 的报告列表不按时间预筛。
   *  报告中心本体不传，保持近 7 天默认（reports.filters.test.tsx 钉着）。 */
  defaultDays?: number;
  /** D758：调用方自带的「场景 / 用例」分段，插在 ListToolbar 最前（MeterSphere 的表格
   *  左上角控件位）。只在传了的薄壳页出现，报告中心 /reports 不传 —— 那一页没有这组切换。 */
  toolbarLead?: React.ReactNode;
} = {}) {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  // 0133：批量「从列表移除」的写门与行内移除同一枚 api:run:update（无权限不渲染，不是置灰）
  const canUpdate = can(perms, "api:run:update");
  const nav = useNavigate();
  const [searchParams] = useSearchParams();
  // prop 传了就信它（薄壳页硬锁 subject_type）；没传才从 URL 读深链参数。
  const presetSubject = propPreset && SUBJECT_TYPES[propPreset] ? propPreset
    : (() => {
      const q = searchParams.get("subject_type") ?? "";
      return SUBJECT_TYPES[q] ? q : "";
    })();
  // D47-b：页码分页（current/size/total）替换「加载更多」游标追加。一页只许有一个
  // 「我在第几页」的真相——按钮和页码并存就是两把尺子，后端拿 400 禁的正是这个。
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [envs, setEnvs] = useState<EnvRow[]>([]);
  const [sceneOpts, setSceneOpts] = useState<Array<{ value: string; label: string }>>([]);
  const [members, setMembers] = useState<Array<{ user_id: string; name: string | null; account: string | null }>>([]);
  const [f, setF] = useState<Filters>(() => ({
    days: defaultDays, subject: "", includeDebug: false,
    ...(presetSubject ? { subjectType: presetSubject } : {}),
  }));
  // D215：高级搜索条件（D47-a 三件套）+ 列偏好（列设置的落盘在 useColumnPrefs）。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs("report", REPORT_COL_CHOICES.map((c) => c.key));
  // D822：窄屏收列只留 ≤1200 一档（收「环境」）。jsdom 的 matchMedia 桩恒 false ⇒ 测试里
  // 始终走宽屏列集；真浏览器 ≤1200 才少这一列（见下面 shownCols 的账）。
  const narrowLayout = useNarrowLayout();
  // 任一筛选变化必回第 1 页：停在第 7 页改筛选，落的是新条件下无关的切片甚至空页，
  // 和换档位是同一个 hazard（listPagination.tsx 注释③）。七个筛选只有 patch 这一个写入口，
  // 回页就钉在这唯一入口处，测试从第 3 页改筛选钉它。
  const patch = (p: Partial<Filters>): void => { setF((old) => ({ ...old, ...p })); setCurrent(1); };
  // D215：高级搜索是第八类筛选，同样从唯一入口回第 1 页（不另开一条不回页的旁路）。
  const patchAdv = (next: FilterDoc): void => { setAdvFilter(next); setCurrent(1); };
  // 快捷筛选收进弹层后的三件事：① 生效条数（按钮上直接显示，不用点开才知道筛了什么）；
  // ② 重置；③ 默认值只有 days=7，其余空 —— 与「是否生效」同一份判断，不再抄第二套条件。
  // D756：模块入口 prop 锁定的对象类型是页面口径，不是用户拉的筛选——不计入生效条数，
  // 否则一进接口报告「高级搜索 · 1」白挂一个角标，空表还会被当成「被筛过」。
  const lockedSubject = propPreset && SUBJECT_TYPES[propPreset] ? propPreset : "";
  const quickActive = [
    f.days !== defaultDays, !!f.subject, !!f.subjectType && f.subjectType !== lockedSubject, !!f.trigger,
    !!f.status, !!f.envId, !!f.createdBy, f.includeDebug,
  ].filter(Boolean).length;
  // D756：模块内入口的 subjectType 是「锁死」的（prop 传入），清筛选不能把它一起清掉
  // ——原先 resetQuick 漏了它，清一次筛就把 UI/ADB 报告也混进接口报告页。
  // 深链 /reports?subject_type= 不是锁死，仍按普通筛选被清掉。
  const resetQuick = (): void => {
    setF({ days: defaultDays, subject: "", includeDebug: false,
      ...(lockedSubject ? { subjectType: lockedSubject } : {}) });
    setCurrent(1);
  };
  // 同一挂载实例上再点另一个模块的报告入口时查询串会变（/reports 的 pane 复用），
  // 预置类型要跟上并回第 1 页；深链只在带值时生效，用户手动清掉筛选不会被它拉回去。
  useEffect(() => {
    if (!presetSubject) return;
    setF((old) => (old.subjectType === presetSubject ? old : { ...old, subjectType: presetSubject }));
    setCurrent(1);
  }, [presetSubject]);
  // D417 裁定 A：空态要说的「被筛了」与「清除筛选」必须读同一批轴——就是上面 load()
  // 真拿去编 WHERE 的那几把尺子（七个快捷 + 高级搜索）。此前 variant 只看 quickActive，
  // 高级搜索筛出的空表会被标成 first 并解释「调试运行默认不显示」：那一次查询根本没带
  // include_debug，等于对着一枚没拉过的拉杆解释后果。
  const isFiltered = quickActive > 0 || !isFilterEmpty(advFilter);
  // D417 裁定 D：按钮说「清除筛选」就得真清干净——isFiltered 读过的一把都不留。
  // quickActive=0 时 resetQuick 本身不发请求，所以两条都无条件调（多发一次无害，漏一条是骗人）。
  function clearAllFilters(): void {
    resetQuick();
    patchAdv(emptyFilter());
  }

  useEffect(() => {
    get<Page<EnvRow>>("/envs?project_id=" + encodeURIComponent(pid) + "&size=200", { silent: true })
      .then((r) => setEnvs(r.items)).catch(() => undefined);
  }, [pid]);

  // 场景筛选项来自场景列表（列表行里没有 subject_id，选项不能从结果里现攒——
  // 「没进过结果页的场景就筛不到」是假筛选）
  useEffect(() => {
    sceneApi.list({ project_id: pid, size: 200 })
      .then((r) => setSceneOpts(r.items.map((s) => ({ value: s.id, label: s.name }))))
      .catch(() => undefined);
    get<{ items: Array<{ user_id: string; name: string | null; account: string | null }> }>(
      "/projects/" + encodeURIComponent(pid) + "/members", { silent: true })
      .then((r) => setMembers(r.items)).catch(() => undefined);
  }, [pid]);

  type ReportQuery = {
    pid: string; filters: typeof f; filter: FilterDoc; current: number; pageSize: number;
  };
  const query = useMemo<ReportQuery>(() => ({
    pid, filters: f, filter: advFilter, current, pageSize,
  }), [pid, f, advFilter, current, pageSize]);

  const buildListParams = useCallback((fl: Filters, filter: FilterDoc, cur: number, size: number) => {
    const p: Record<string, unknown> = { project_id: pid, size, current: cur };
    if (fl.days > 0) p.since = daysAgoIso(fl.days);
    if (fl.subject) p.subject_id = fl.subject;
    if (fl.subjectType) p.subject_type = fl.subjectType;
    if (fl.trigger) p.trigger = fl.trigger;
    if (fl.status) p.status = fl.status;
    if (fl.envId) p.env_id = fl.envId;
    if (fl.createdBy) p.created_by = fl.createdBy;
    if (fl.includeDebug) p.include_debug = true;
    // D215：空条件不上线（与 keyword/since 同口径）；非空才拼 filter JSON 串。
    if (!isFilterEmpty(filter)) p.filter = JSON.stringify(filter);
    return p as Parameters<typeof reportApi.list>[0];
  }, [pid]);

  const fetchPage = useCallback(async (q: ReportQuery) => {
    const r = await reportApi.list(buildListParams(q.filters, q.filter, q.current, q.pageSize));
    return { items: r.items, total: r.total ?? null };
  }, [buildListParams]);

  const { rows: items, total, loading, error: loadError, reload } = useServerList({
    query,
    load: fetchPage,
    errorText: "测试报告加载失败",
  });
  const failed = loadError !== null;
  // 勾选列全站统一（2026-12-11）：筛选（快捷 + 高级搜索）一变就清空勾选；页码不是筛选轴，
  // 所以 resetKey 只认这两份条件——切页不清勾选。P1-12：补 fetchAllIds → 表头出
  // 「选择所有数据」范围入口（MS ApiReportList 的 select all data / show data）。
  const fetchAllIdsForCurrent = useCallback(() => fetchAllIds(
    async (cur: number) => {
      const r = await reportApi.list(buildListParams(f, advFilter, cur, 200));
      return { items: r.items, total: r.total ?? null };
    },
    (r) => r.id,
  ), [buildListParams, f, advFilter]);
  const sel = useRowSelect<ReportRow>({
    rows: items, getId: (r) => r.id, testIdPrefix: "report", total,
    fetchAllIds: fetchAllIdsForCurrent,
    resetKey: JSON.stringify(f) + JSON.stringify(advFilter),
  });
  // 勾选跨页保留（resetKey 不含页码），但 items 只有当前页；把见过的行按 id 记下来，
  // 「导出所选」按 id 找回才不会漏掉前几页勾上的行——导出条数的口径必须与批量条一致。
  const seenRows = useRef(new Map<string, ReportRow>());
  useEffect(() => { for (const r of items) seenRows.current.set(r.id, r); }, [items]);
  const selectedRows = sel.selected
    .map((id) => seenRows.current.get(id))
    .filter((r): r is ReportRow => r != null);

  /** 导出所选：跨页全选/跨页勾选时补齐当前页没见过的行（按 id 从同筛选分页拉取），
   *  拉不齐就明说缺了几条，不把半份当全份导出。 */
  async function exportSelected(): Promise<void> {
    const ids = sel.selected.slice();
    if (ids.length === 0) return;
    let rows = selectedRows;
    if (rows.length < ids.length) {
      try {
        const seen = new Map(seenRows.current);
        await fetchAllIds(async (cur: number) => {
          const r = await reportApi.list(buildListParams(f, advFilter, cur, 200));
          for (const it of r.items) seen.set(it.id, it);
          return { items: r.items, total: r.total ?? null };
        }, (r) => r.id);
        rows = ids.map((rid) => seen.get(rid)).filter((r): r is ReportRow => r != null);
      } catch {
        message.error("导出失败：没有取完所选报告，请重试");
        return;
      }
      if (rows.length < ids.length) {
        message.warning("有 " + (ids.length - rows.length) + " 条所选报告未能取回，只导出取到的 " + rows.length + " 条");
      }
    }
    if (rows.length === 0) return;
    // D1055：名称列画的是 reportSlot.name = title ?? subject_name，而 exportRowsCsv 按
    // dataIndex=subject_name 从行上原样取——重命名过的报告在表里是新名，导出的 CSV 却
    // 还是旧快照名。给导出一份浅拷贝把 subject_name 覆成与屏上同一把尺（title 空则回落），
    // 不改 items / seenRows，原快照照旧在数据里可追溯；表头与列定义不动。
    exportRowsCsv(rows.map((r) => ({ ...r, subject_name: r.title ?? r.subject_name })), cols, "测试报告");
  }

  // P1-5 裁定 D 两个动作（后端 report_update，perm=api:run:update）。语义诚实：
  //  「重命名」只加 title（run_record 本体不可变，快照名仍在，历史可追溯）；
  //  「删除」是 hidden=1 的隐藏投影，**执行记录永不物理删**（§14 审计事实）——所以确认框
  //  的话说「从报告列表移除」，不说「彻底删除」。两处都 await reload() 再关弹窗
  //  （useServerList 的 reload 可等待），避免「弹窗关了数据没来」。
  function renameReport(row: ReportRow): void {
    let next = row.title ?? row.subject_name;
    Modal.confirm({
      centered: true,
      title: `重命名报告「${row.title ?? row.subject_name}」`,
      // maxLength=200 与后端 ReportUpdateIn.title 的 max_length 同尺（超长后端 422，
      // 本地先拦一道，不把人送到一次必然失败的请求上）。
      content: (
        <Input defaultValue={row.title ?? row.subject_name} maxLength={200}
          data-testid="report-rename-input"
          onChange={(ev) => { next = ev.target.value; }} />
      ),
      okText: "保存", cancelText: "取消",
      okButtonProps: { "data-testid": "report-rename-ok" } as never,
      onOk: async () => {
        try {
          await reportApi.update({ project_id: pid, run_id: row.id, title: next.trim() });
          message.success("报告已重命名");
          await reload();
        } catch {
          // 原话已由 client toast；这里 reject 保住弹窗让用户改了再交。
          return Promise.reject(new Error("rename failed"));
        }
      },
    });
  }

  function hideReport(row: ReportRow): void {
    const shown = row.title ?? row.subject_name;
    Modal.confirm({
      centered: true,
      title: `从报告列表移除「${shown}」？`,
      // 这句话是裁定 D 的诚实口径：隐藏是投影，不是删除。说成「彻底删除」就是把
      // 「记录还在库里、审计可查」这件事对使用者撒谎。
      content: "报告将从列表移除，执行记录本身仍保留（审计事实，不物理删除）。",
      okText: "移除", cancelText: "取消",
      okButtonProps: { danger: true, "data-testid": "report-hide-ok" } as never,
      onOk: async () => {
        try {
          await reportApi.update({ project_id: pid, run_id: row.id, hidden: 1 });
          message.success("报告已从列表移除");
          await reload();
        } catch {
          return Promise.reject(new Error("hide failed"));
        }
      },
    });
  }

  /** 0133：批量从列表移除（hidden=1 的隐藏投影，后端 report_batch_hide，全有或全无）。
   *  口径与单行移除逐字相同：说「从报告列表移除」，绝不说「彻底删除」。 */
  function hideSelected(): void {
    const ids = sel.selected.slice();
    if (ids.length === 0) return;
    Modal.confirm({
      centered: true,
      title: `从报告列表移除选中的 ${ids.length} 份报告？`,
      content: "报告将从列表移除，执行记录本身仍保留（审计事实，不物理删除）。"
        + "全有或全无：只要有一份已不存在，整批都不会被移除。",
      okText: "移除", cancelText: "取消",
      okButtonProps: { danger: true, "data-testid": "report-batch-hide-ok" } as never,
      onOk: async () => {
        try {
          const r = await reportApi.batchHide({ project_id: pid, run_ids: ids });
          message.success("已从列表移除 " + r.updated + " 份报告");
          sel.clear();
          await reload();
        } catch {
          return Promise.reject(new Error("batch hide failed"));
        }
      },
    });
  }

  // 场景/执行人筛选项走各自的权威列表：从已加载结果里现攒是假筛选
  // （没进过当前结果页的场景/人永远筛不到）。执行人选项=项目成员（value=user_id，
  // 与 run 表的 created_by 同口径）。
  const subjectOpts = sceneOpts;
  const creatorOpts = useMemo(
    () => members.map((m) => ({ value: m.user_id, label: m.name || m.account || m.user_id })),
    [members]);

  // D215：高级搜索的候选值——都来自页面已经拿得到的东西，不拉第二遍：
  // enum 型（触发/结果/对象类型）直接复用本页筛选下拉的同一份前端词表；
  // env_id / created_by 用已经在手的 /envs 与项目成员名单。status_code 等数值列没有
  // 等价词表 → 不给候选，按原值精确匹配（面板底部已写明）。
  const filterValueOptions = useMemo<Record<string, Option[]>>(() => ({
    trigger: Object.entries(SELECTABLE_TRIGGERS).map(([k, v]) => ({ value: k, label: v.icon + " " + v.label })),
    status: Object.entries(STATUSES).map(([k, v]) => ({ value: k, label: v.label })),
    subject_type: Object.entries(SUBJECT_TYPES).map(([k, v]) => ({ value: k, label: v.label })),
    env_id: envs.map((e) => ({ value: e.id, label: e.name })),
    created_by: creatorOpts,
  }), [envs, creatorOpts]);

  // D813：先拼全集（模板列 + 本站三列），再按窄屏档收列，最后过列设置偏好（见下面 shownCols）。
  const colsUnordered: Array<ColumnsType<ReportRow>[number] & { defaultHidden?: boolean }> = [
    // F-7：模板出七列（名称 / 报告类型 / 触发方式 / 结果 / 通过率 / 耗时 / 开始时间），
    // 本页只留三样本机事实：「步骤」（`stats.total`，报告中心独有的规模读数）、
    // 「环境」与「执行人」（后端这两列只有这一站发得出，`execution/report_services.py:109-110`）。
    // 模板那七列的相对次序原样保留，本站列插在通过率与耗时之间 / 耗时之后
    //（裁定 4：列序判据只管模板那几列的相对次序，本站专属列插中间是允许的）。
    ...bindReportColumns<ReportRow>("center", {
      // 词表：模板不许自己认识任何一站的 status 词表（`ui/reportColumns.tsx:97-101`），
      // 中心站这一份就是本页筛选下拉用的同一张 STATUSES（同源，不抄第二份）。
      statusMeta: STATUSES,
      // 通过率那一格留环：它报的是「这次跑得怎么样」的程度，换成模板的纯文本读数是视觉回退，
      // 而且环的 data-percent 被 reports.test.tsx:236 逐字钉成后端原值的整数百分。
      // renderPass 在场时模板不再给这一格套锚点壳 —— 锚点由 PassRing 自带的 report-pass-rate 占住。
      renderPass: (r) => <PassRing rate={r.pass_rate} />,
      // 名称格第二入口：整行可点（见下方 onRow），旧实现这枚 <a> 也自带 onClick，保住。
      onNameClick: (r) => nav("/reports/" + r.id),
      // 锚点保旧身份证：reports-row-link（reports.filters.test.tsx:436,563）、
      // report-trigger（reports.test.tsx:143）、report-status（reports.test.tsx:310,371）、
      // report-time（reports.filters.test.tsx:578）—— 这四个名字被既有测试逐字钉着，
      // 接线波不改锚点。报告类型 / 耗时两格旧实现压根没有锚点，落模板缺省的 report-col-*；
      // ops 同理（行操作自己的 testId 在 RowActions 身上，不靠列壳）。
      rowTestId: (key) => REPORT_ROW_TEST_ID[key] ?? "report-col-" + key,
      // 2026-12-20：对位 MeterSphere ApiReportList 操作列（width 150，两枚圆形：详情 primary /
      // 删除 danger）。详情常驻圆形（保留旧锚点 reports-row-open）；移除（hidden 投影）在有
      // api:run:update 时才是常驻 danger 圆形（保留 reports-row-hide-<id>），无权限不渲染；
      // 重命名（保留 reports-row-rename-<id>）仍收在 ⋯ 菜单，无权限时 ⋯/移除都不出。
      actionsWidth: 150,
      actionsTitle: "操作",
      renderActions: (r) => {
        const canUpdateRow = can(perms, "api:run:update");
        const ops: RowOperatorItem[] = [
          {
            key: "open", label: "详情", icon: <ChartOutlined />, tone: "primary" as const,
            testId: "reports-row-open", onClick: () => nav("/reports/" + r.id),
          },
          ...(canUpdateRow ? [{
            key: "hide", label: "移除", icon: <DeleteOutlined />, tone: "danger" as const,
            testId: "reports-row-hide-" + r.id, onClick: () => hideReport(r),
          }] : []),
        ];
        const items: RowActionItem[] = canUpdateRow ? [{
          key: "rename", label: "重命名", testId: "reports-row-rename-" + r.id,
          onClick: () => renameReport(r),
        }] : [];
        return <RowActions testId="reports-row-actions" operators={ops} items={items} />;
      },
    }, reportSlot).map((c) => ({
      ...c,
      // 导出列的取值口子（见 REPORT_EXPORT_DATA_INDEX 旁注释）：不补这一手，
      // 「导出所选」会静默少掉模板那六列。
      ...(REPORT_EXPORT_DATA_INDEX[String(c.key) as ReportColumnKey]
        ? { dataIndex: REPORT_EXPORT_DATA_INDEX[String(c.key) as ReportColumnKey] } : {}),
      // 默认收起：耗时（2026-12-03 §7 的既有裁定，改造前就写在本页列定义上）+ 新接进来的
      // 报告类型（模板返回**全列**、不替页面藏列，`ui/reportColumns.tsx:15-17`）。藏哪几根必须
      // 与 REPORT_COL_CHOICES 的 defaultHidden 一一对上，两处漏一处就是假把手。
      ...(TEMPLATE_HIDDEN.includes(String(c.key) as ReportColumnKey) ? { defaultHidden: true } : {}),
      // D822：表头与列设置同一套词（MS 线上叫「状态」不叫「结果」）；只改本页标题，模板不动。
      ...(String(c.key) === "status" ? { title: "状态" } : {}),
    })),
    // D813：MS 接口报告列表的「创建时间 / 结束时间」。两格读本轮后端补出的
    // run_record.created_at / finished_at（iso_dt 原样透传 None：未结束的运行画「—」，
    // 不拿 started_at + elapsed_ms 现算一个「后端没给的数」）。两个默认收起，列设置可勾回。
    { title: "创建时间", key: "created", dataIndex: "created_at", width: 168, defaultHidden: true,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm" data-testid="report-created">
          {fmtTime(v) ?? NO_DATA}
        </Typography.Text>) },
    { title: "结束时间", key: "finish", dataIndex: "finished_at", width: 168, defaultHidden: true,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm" data-testid="report-finish">
          {fmtTime(v) ?? NO_DATA}
        </Typography.Text>) },
    { title: "步骤", key: "steps", width: 72, align: "right", defaultHidden: true, render: (_, r) => (
      // stats.total = 顶层步骤数（§11.4.15 的「步骤」列口径：看规模，不是叶子计数）
      <Typography.Text data-testid="report-steps" className="tp-mono">
        {typeof r.stats?.total === "number" ? r.stats.total : NO_DATA}
      </Typography.Text>) },
    // D1051：MS 接口报告列表没有「环境」列；默认收起（列设置仍可勾回），第 6 个默认可见
    // 数据列换回 MS 首屏第二列「报告类型」。
    { title: "环境", dataIndex: "env_name", key: "env", width: 104, defaultHidden: true,
      render: (v: string | null) => v ?? NO_DATA },
    // D822：列名对齐 MS 线上「创建人」。
    { title: "创建人", dataIndex: "created_by_name", key: "creator", width: 104, render: (v: string | null) => v ?? NO_DATA },
  ];
  // D822：按 MS 表头序重排（上面 REPORT_COL_ORDER 的名单）。先落到带类型的局部数组再 sort：
  // 直接对字面量 .sort 会让 align:"right" 这类属性失去字面量收窄，TS 报 string 不能赋给 AlignType。
  const allCols = colsUnordered.sort(
    (a, b) => REPORT_COL_ORDER.indexOf(String(a.key)) - REPORT_COL_ORDER.indexOf(String(b.key)));

  // D1051：默认可见的 6 根数据列改为 名称 / 报告类型 / 创建人 / 触发方式 / 状态 / 通过率
  // + 勾选 + 操作 = 8 格。定宽账：报告类型 96 + 创建人 104 + 触发 96 + 状态 104 + 通过率 92
  // = 492；+ 操作 150 = 642；+ 勾选（SELECT_COL_WIDTH 72，实测 th 88）+ 名称地板 200 ⇒ 930。
  // 实测容器 cw：1440 折叠 1352 / 展开 1246、1280 折叠 1192 / 展开 1086、1152 折叠 1064 /
  // 展开 958 都 ≥930；1024 折叠 936 刚好过；1024 展开 830 差 96。
  //   ≤1200（narrowLayout）收「报告类型」96 ⇒ 834（实测名称收 196）＝830 正好放满；
  //   松手到 1024 展开这一档仍是最后一档（与 D822 的窄屏判决同形，只是收的列换了）。
  // 其余六根 defaultHidden 列（创建时间 / 结束时间 / 步骤 / 耗时 / 环境 / 开始时间）在没有偏好时
  // 仍由 applyColumnPrefs 按列上的 defaultHidden 收掉。
  // 与 performanceCases 的 ⊇ 先例同形：窄屏在 applyColumnPrefs **之前**过滤列集，因此窄屏下
  // 即使用户勾回过「环境」也不画（窄屏是布局判决，不是用户偏好）。本页没进
  // product.contract 的 NARROW_PAIRS，故不需要静态对账清单。
  // 旧 D813 的 ≤1439 收「开始时间」这条已随 D822 撤掉：开始时间本身改为默认收起，
  // 不再需要一档仅它生效的窄屏判决（1280 的 cw 在同一列集下已经够用）。
  const shownCols = narrowLayout ? allCols.filter((c) => c.key !== "reportType") : allCols;
  const cols: Array<ColumnsType<ReportRow>[number] & { defaultHidden?: boolean }> =
    applyColumnPrefs(shownCols, colPref);

  return (
    <div className="tp-fill tp-fill-body" data-testid="reports-body">
      {/* D422 §8.2：失败类型分布墙（口径读上方 Filters 的已应用值；无 api:run:read 整块不渲染）。
          D821：模块内接口报告入口不画这块（MS 线上无墙），用 hideFailureWall 关掉，连请求也不发。 */}
      {!hideFailureWall && <FailureWall pid={pid} perms={perms} f={f} />}
      <ListPanel toolbar={(<>
      {/* D215：D47-a 三件套 + 七个快捷筛选**同一条线**（2026-11-26 统一）：
          筛选在左、动作（刷新）在右。高级搜索是「任意组合」，快捷筛选是「常用一刀」。 */}
      <ListToolbar
        projectId={pid} viewType="report"
        filter={advFilter} onFilterChange={patchAdv}
        quickSearch
        lead={toolbarLead}
        valueOptions={filterValueOptions}
        allColumns={REPORT_COL_CHOICES} columnPref={colPref} onColumnPrefChange={setColPref}
        canSaveView={can(perms, "search:view:create")}
        canDeleteView={can(perms, "search:view:delete")}
        extra={(
          <Tooltip title="刷新"><Button icon={<ReloadOutlined />} data-testid="reports-refresh"
            aria-label="刷新" loading={loading} onClick={() => void reload()} /></Tooltip>
        )}
        filtersCollapsible activeFilterCount={quickActive} onResetFilters={resetQuick}
        filters={(
      <Space wrap data-testid="reports-filters">
        <Select data-testid="reports-filter-days" style={{ width: 128 }} value={f.days}
          onChange={(v) => patch({ days: v })}
          options={[{ value: 7, label: "近 7 天" }, { value: 30, label: "近 30 天" }, { value: 0, label: "不限时间" }]} />
        <Select data-testid="reports-filter-scene" style={{ width: 180 }} allowClear showSearch
          optionFilterProp="label" placeholder="场景" value={f.subject || undefined}
          onChange={(v) => patch({ subject: v ?? "" })} options={subjectOpts} />
        <Select data-testid="reports-filter-subject-type" style={{ width: 132 }} allowClear placeholder="对象类型"
          value={f.subjectType} onChange={(v) => patch({ subjectType: v })}
          options={Object.entries(SUBJECT_TYPES).map(([k, v]) => ({ value: k, label: v.label }))} />
        <Select data-testid="reports-filter-trigger" style={{ width: 128 }} allowClear placeholder="触发"
          value={f.trigger} onChange={(v) => patch({ trigger: v })}
          // reserved（如 webhook，写入方是 §12.4 一期 run-hook，待业主裁 D82）不进筛选：
          // 点了必是空表 = 假门（§13 纪律 1）。裁的是承诺面不是数据契约，见 runVocab.ts。
          options={Object.entries(SELECTABLE_TRIGGERS).map(([k, v]) => ({ value: k, label: v.icon + " " + v.label }))} />
        <Select data-testid="reports-filter-status" style={{ width: 128 }} allowClear placeholder="状态"
          value={f.status} onChange={(v) => patch({ status: v })}
          options={Object.entries(STATUSES).map(([k, v]) => ({ value: k, label: v.label }))} />
        <Select data-testid="reports-filter-env" style={{ width: 132 }} allowClear placeholder="环境"
          value={f.envId} onChange={(v) => patch({ envId: v })}
          options={envs.map((e) => ({ value: e.id, label: e.name }))} />
        <Tooltip title="按项目成员筛（名单是项目全员，不限于当前已加载的结果）；全员名单在系统设置里看">
          <Select data-testid="reports-filter-creator" style={{ width: 132 }} allowClear showSearch
            placeholder="创建人" value={f.createdBy} onChange={(v) => patch({ createdBy: v })}
            options={creatorOpts} />
        </Tooltip>
        <Space size={6}>
          <Switch data-testid="reports-include-debug" size="small" checked={f.includeDebug}
            onChange={(v) => patch({ includeDebug: v })} />
          <Typography.Text className="tp-text-sm">含调试</Typography.Text>
        </Space>
      </Space>
        )} />
      {failed && (
        <Alert type="warning" showIcon style={{ marginBottom: 12 }} data-testid="reports-failed"
          message="报告没取到" description="可能是角色刚被改动或网络不通，点「刷新」重试" />
      )}
      {/* 批量入口已收进行首竖排 ⋮ 的菜单（2026-12-11）：见 batchMenu。
          后端没有报告删除端点（见文件头诚实条款），所以这里只给真能用的「导出所选」
          ——导出列取表格自己的 cols，表头文案与被导出的内容同源。 */}
      </>)}>
      <AdminTable<ReportRow>
          rowKey="id" loading={loading} columns={cols} dataSource={items}
          batchMenu={rowSelBatch(sel.bulk, [
            {
              key: "export", label: "导出所选", testId: "report-batch-export",
              onClick: () => void exportSelected(),
            },
            ...(canUpdate ? [{
              key: "hide", label: "从列表移除", danger: true, testId: "report-batch-hide",
              onClick: hideSelected,
            }] : []),
          ], "report-batch-bar")}
          rowSelection={sel.rowSelection}
          // 表宽现算（交互规范 §7）：默认收了列之后写死的数会把多出的那一截灌进
          // 唯一没有宽的「名称」列，藏列等于白藏；200 是名称列的下限，选择列宽走全站唯一的
          // SELECT_COL_WIDTH——勾选列也是真占位的列，不算进去就等于给它 0 宽。
          // D1051 的账（默认可见的定宽列，MS 列序）：报告类型 96 + 创建人 104 + 触发方式 96
          // + 状态 104 + 通过率 92 + 操作 150 = 642，+ 勾选 72 + 地板 200 = 914。
          // 收起的六根（创建时间 168 / 结束时间 168 / 步骤 72 / 耗时 92 / 环境 104 / 开始时间 168）
          // 不计入，勾回时由这个函数自己加回去；D1051 起窄屏只在 ≤1200 收报告类型 96，
          // 故空表时 scroll.x 在上述两档间切换（实测见 shownCols 的账）。
          pagination={false} scroll={{ x: columnsScrollX(cols, SELECT_COL_WIDTH, 200) }}
          onRow={(r) => ({
            "data-testid": "reports-row", "data-trigger": r.trigger,
            style: { cursor: "pointer" },
            onClick: () => nav("/reports/" + r.id),
          } as React.HTMLAttributes<HTMLTableRowElement> & { "data-trigger": string })}
          locale={{ emptyText: failed ? (
            /* 三态各有各的语气（§6.5）：取不到 ≠ 没有——这句必须只说「取不到」，
               与上方 reports-failed 警告同义，不许混进下面两条「确实没有」的文案。 */
            <EmptyState variant="error" title="暂时取不到报告" />
          ) : isFiltered ? (
            // 口径句统一成「当前筛选下没有 X」一族（同 plans/api/defects…）。此前这里另写
            // 一句按 includeDebug 分叉的话，于是**只开高级搜索**筛出的空表会读成
            // 「调试运行默认不显示」——那一次请求根本没带 include_debug，替一根没拉的
            // 拉杆解释后果。裁定 A：variant / 口径句 / 主行动三样读同一个 isFiltered。
            <EmptyState variant="filtered" title="当前筛选下没有匹配的报告"
              primary={<Button size="small" data-testid="reports-empty-clear"
                onClick={clearAllFilters}>清除筛选</Button>} />
          ) : (
            // D417：指路句「右上角「含调试」可看」换成把手本身。报告不能凭空新建，
            // 唯一的产生入口是跑一次场景 → 主行动跳场景页；权限位与场景「执行」写端点
            // 同一条 scenario:run，没这位的用户不画点不动的假门。
            // 「调试运行默认不显示」留在这里——这是首次为空的真实口径（默认视图确实不含调试）。
            <EmptyState variant="first"
              title={emptyPreset ? emptyPreset.title : "还没有报告"}
              desc={emptyPreset ? emptyPreset.desc : "跑一次场景就有了（默认视图不含调试运行，可在筛选里打开「含调试」）。"}
              primary={can(perms, emptyPreset ? emptyPreset.actionPerm : "scenario:run") ? (
                <Button size="small" type="primary"
                  data-testid={emptyPreset ? emptyPreset.actionTestId : "reports-run-scene"}
                  onClick={() => nav(emptyPreset ? emptyPreset.actionTo : "/scene")}>
                  {emptyPreset ? emptyPreset.actionLabel : "去场景执行一次"}</Button>
              ) : undefined} />
          ) }}
          cardFooter={(total === null ? undefined : (
            // 页码住进卡底（业主点名：卡有边有角，小字却散在卡外的页面底色上）。
            // total 缺键时 ListPager 自己不渲染，这里的壳也要跟着撤——否则卡底只剩一条分隔线。
            <div className="tp-cardfoot--center">
              <ListPager
                current={current}
                pageSize={pageSize}
                total={total}
                onPage={setCurrent}
                onPageSize={setPageSize}
              />
            </div>
          ))}
        />
      </ListPanel>
    </div>
  );
}

export default function ReportsPage() {
  return (
    <div data-testid="page-reports" className="tp-fill-stack">
      <PageHead title="报告中心"
        // 2026-12-05 起「含调试」住进高级搜索浮层，不再在右上角——旧句子的指路已失效。
        // 这条是页面说明（不是空态），保留口径本体「调试运行默认不入榜」，只把指路改准。
        desc="接口、场景、UI、ADB 执行的报告归档；调试运行默认不入榜，在「高级搜索」里可打开「含调试」。" />
      <ProjectGate>
        <ReportsWorkbench />
      </ProjectGate>
    </div>
  );
}
