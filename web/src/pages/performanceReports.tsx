// 性能报告列表：独立入口、筛选、CSV 导出、删除与双报告对比。
import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Alert, Button, Input, Select, Space, Spin, Table, Tag, Tooltip, Typography, message, Modal } from "antd";
import type { ColumnsType } from "antd/es/table";
import { DownloadOutlined, ReloadOutlined } from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";

import ProjectGate, { PageHead } from "../layout/ProjectGate";
import ListPanel from "../ui/ListPanel";
import AdminTable from "../ui/AdminTable";
import SelectScopeTitle from "../ui/SelectScopeTitle";
import { SELECT_COL_WIDTH } from "../ui/useRowSelect";
import { FilterBar } from "../ui/Toolbar";
import PermEmpty from "../components/PermEmpty";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get } from "../api/client";
import type { Page } from "../api/api";
import { MEMBERS_FAILED, MEMBERS_LOADING, membersReady, type MemberLookup } from "../shared/ownerName";
import { perfApi } from "../api/performance";
import type { PerfRunSort } from "../api/performance";
import type { PerfRun } from "../api/performance";
// parseUtc 随 D602 的 inWindow 一起删了：时间窗判断已搬进 SQL，本页不再自己比时间戳。
import { fmtTime } from "../shared/timefmt";
import { NO_DATA } from "../shared/numfmt";
import ModalShell from "../ui/ModalShell";
import { ColumnSettingsPopover, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, columnsScrollX, type ColumnChoice } from "../shared/listFilters";
import { bindReportColumns } from "../ui/reportColumns";
import type { ReportColumnKey } from "../ui/reportColumns";
import { useNarrowColumns } from "../shared/useNarrowColumns";
// 0138：版本筛选候选（顶栏/用例列表同一份真源；关掉版本管理 → 空 → 控件不出现）。
import { useVersionOptionsFetch } from "../shared/versionOptions";
// D603：对比曲线带 echarts，只在打开对比弹窗时才付这份依赖（lazy，不进列表页首屏）。
const CompareCharts = lazy(() => import("./performance/CompareCharts"));

const STATUS: Record<string, { color: string; label: string }> = {
  // 异步化（W1）后 run 行预建即 queued/running，worker 收口才落终态——列表会真实出现
  // 这两种在途态，不画就会把「正在跑」显示成生码。词与报告详情/用例列表同源。
  queued: { color: "default", label: "排队中" },
  running: { color: "processing", label: "运行中" },
  passed: { color: "success", label: "通过" },
  failed: { color: "error", label: "失败" },
  error: { color: "warning", label: "错误" },
};

/**
 * D426 首屏可见列拆分（硬尺：首屏可见列含勾选列与操作列 ≤ 8）。
 *
 * 默认可见 6 列 = 用例 / 结果 / RPS / 错误率 / P95 / 创建时间，加勾选列与操作列正好 8。
 * 依据是这一页的主用途——**triage 与两份报告对比**：
 * - 用例 + 结果：先定位"哪条用例、过没过"，任何列表的入口两列；
 * - RPS / 错误率 / P95：压测 triage 三件套——吞吐够不够、错没错、尾延迟胖不胖，
 *   三个数字就能判断要不要打开详情；
 * - 创建时间：同一条用例会反复压，"哪一轮"是对比场景的第一排序维度。
 * 收起的 7 列（总请求/成功/失败/错误/平均耗时/并发/实际耗时）都是**同一信号的分解或
 * 派生**：成功+失败+错误 ≈ 总请求，错误率已浓缩失败/错误，平均耗时被 P95 覆盖，
 * 并发与实际耗时是执行参数而非结果判据——细节在详情页与 CSV（导出列一根没动）都在。
 *
 * 列设置入口走 ColumnSettingsPopover（从 ListToolbar 抽出的同一份实现），**不接整条
 * ListToolbar**：本页筛选是客户端关键词，后端 filter_registry 没登记 perf 的 view_type
 * （backend/app/shared/filter_registry.py 全量注册表核对过），接三件套会拖出一颗点开
 * 没有字段的「高级搜索」= 假门。列设置不依赖后端 meta，单独可拆——见该组件注释头。
 */
/**
 * D602 时间窗语义（原 inWindow 的说明留在这里，因为**判断已搬进 SQL**）：
 * [since 00:00, until 次日 00:00) 半开区间，按 **UTC 时间戳**比较。
 *
 * 为什么不用字符串比：created_at 是带 Z 的 UTC ISO 串，而用户填的 since/until 是本地日期
 * （yyyy-MM-dd）。直接拼串比较会把「本地日期」当成「UTC 日期」，在东八区差 8 小时——
 * 用户点「12-18」会漏掉 12-18 00:00~08:00（UTC）建的那批。转成时间戳后，边界按本地日历
 * 日算，与后端 SQL 的 [since, until) 语义对齐（后端那两个参数由前端传本地日起点的 UTC 值）。
 * until 当天**不含**：「到某日为止」指那日之前建的，含上界会把当天 00:00 整点那条圈进来。
 *
 * D602b：前端那个 inWindow() 已删——它和 SQL 的谓词是两套实现，东八区边界上必然差几条，
 * 留着就是拿两套真相互相擦。换算逻辑收在 windowUtc() 一处，判断只在 services.py 的
 * `created_at >= since AND created_at < until` 里。
 */
type MemberRow = { user_id: string; account: string | null; name: string | null };

/**
 * D602b：本地日期（yyyy-MM-dd）→ 该日边界的 UTC ISO 串，供**服务端**比较 created_at。
 * 与 inWindow 同一把尺：since 取当日 00:00（含），until 取**次日** 00:00（不含，半开）。
 * 为什么转 UTC：created_at 是带 Z 的 UTC 串，直接拼本地日期串会让东八区差 8 小时
 * （同 inWindow 顶部那段）。这里只做换算不做判断，判断留在 SQL 的 [since, until) 里。
 */
function windowUtc(day: string, kind: "since" | "until"): string {
  const base = new Date(day + "T00:00:00");
  // until 是「到某日为止」= 不含当天，所以传次日 00:00 作上界（半开区间的闭端）。
  if (kind === "until") base.setDate(base.getDate() + 1);
  return base.toISOString();
}

// F-7 接线：name / status / elapsed / time 四列改由 `ui/reportColumns.tsx`（kind="performance"）
// 产出，**列 key 不变**（沿用 case_name / status / actual_seconds / created_at）。理由不是省事：
// `useColumnPrefs("perf_report", …)`（本文件 :197）持久化的就是这套 key，换 key 等于把线上用户已存
// 的列偏好整体作废（存过的 hidden 再也命中不到任何列）；`performanceReports.d426.test.tsx:152`
// 也逐字钉着这份 key 清单。列头文字才是这次统一的东西（见下面的 label）。
const PERF_REPORT_COL_CHOICES: ColumnChoice[] = [
  // 列头文字归模板（裁定 3：「列头以模板为唯一真相」），所以这一站的名称格从「用例」变成
  // 「名称」—— 模板没有「改列头」这一槽，四站里给某一站开后门就是 F-7 要消掉的那种分裂。
  // 面板 label 必须跟着一起改：表头写「名称」、列设置里写「用例」是同一列两张身份证
  // （`performanceReports.d426.test.tsx:101` 那根 th 全等比对钉的就是表头那一侧）。
  { key: "case_name", label: "名称" },
  { key: "status", label: "结果" },
  // 0138：版本列（执行时抄的用例版本快照，缺省收起，首屏 ≤8 列不破）。
  { key: "version_name", label: "版本", defaultHidden: true },
  { key: "total_requests", label: "总请求", defaultHidden: true },
  { key: "success", label: "成功", defaultHidden: true },
  { key: "failed", label: "失败", defaultHidden: true },
  { key: "error", label: "错误", defaultHidden: true },
  { key: "rps", label: "RPS" },
  { key: "error_rate", label: "错误率" },
  { key: "avg_ms", label: "平均耗时", defaultHidden: true },
  { key: "p95_ms", label: "P95" },
  { key: "concurrency", label: "并发", defaultHidden: true },
  // label 从「实际耗时」改成模板的「耗时」：同一个 `fmtDuration` 读数在四站同一个名字。
  // **key 仍留 `actual_seconds` 不改成 `elapsed`** —— 见上面那段：改 key 会作废用户偏好。
  { key: "actual_seconds", label: "耗时", defaultHidden: true },
  // 「执行时间」→「创建时间」（裁定 3）：这一格装的一直是 `created_at`（dataIndex 就写在那列上），
  // 旧标题是给创建时间贴「执行」的标签。列头说的是假话比不说更糟。
  { key: "created_at", label: "创建时间" },
  // D604：起止时刻两列，默认收起（首屏 ≤8 列）。label 与表头 title 同名——同一列两张
  // 身份证是本仓踩过的坑（见上面 case_name 那段）。
  { key: "started_at", label: "开始时刻", defaultHidden: true },
  { key: "ended_at", label: "结束时刻", defaultHidden: true },
  // D593 前置：触发方式。默认收起——首屏 ≤8 列的门不能破，而且这列多数行同值
  // （一个项目要么手点要么定时），摊在首屏是占宽度。要看的人在列偏好里勾一下就有。
  { key: "trigger_source", label: "触发方式", defaultHidden: true },
];
const PERF_REPORT_COL_KEYS = PERF_REPORT_COL_CHOICES.map((c) => c.key);

/** 模板列 key → 本页列 key。见 PERF_REPORT_COL_CHOICES 顶部：持久化偏好按 key 存，
 *  所以接的是列的**内容**、换的是列的**身份证**，`useColumnPrefs("perf_report", …)` 的键不动。 */
const PERF_KEY_RENAME: Partial<Record<ReportColumnKey, string>> = {
  name: "case_name",
  elapsed: "actual_seconds",
  time: "created_at",
};

/** 换 key 之后要补的 dataIndex（模板列不带 dataIndex，见 cols 上方注释②）。 */
const PERF_EXPORT_INDEX: Partial<Record<string, string>> = {
  name: "case_name",
  status: "status",
  elapsed: "actual_seconds",
  time: "created_at",
};

/** 模板那四列里本页默认收起的 —— 与 PERF_REPORT_COL_CHOICES 里 `actual_seconds` 的
 *  defaultHidden 必须是同一个判断，两处各写一套就是「面板说隐藏、表格里还在」。 */
/** D604：可排序的列 key。与后端 services.PERF_RUN_SORTS 一一对应——**前端只列后端认的轴**，
 *  多一根就会画出「点了报 422」的箭头。后端白名单里有 error / p95_ms / concurrency 等轴，
 *  这里只挂本页实际画出来的列：列不在表上，排序入口就无处安放（不为了凑数加隐藏轴）。 */
const SORTABLE_KEYS = new Set<string>([
  "case_name", "status", "total_requests", "success", "failed", "error", "rps",
  "error_rate", "avg_ms", "p95_ms", "concurrency", "actual_seconds",
  "created_at", "started_at", "ended_at",
  // D593 前置：后端白名单加了 trigger_source 轴（services.PERF_RUN_SORTS），
  // 本页也画这一列，所以表头给 sorter。
  "trigger_source",
]);

/** D593 前置：触发方式的三档取值域。**与后端 services.PERF_RUN_TRIGGERS 对齐**
 *  （那边只认 manual/schedule 两值做筛选，NULL 是「未知」不是可选筛选值）。
 *  词表放这里而不散在 JSX 里：筛选下拉与列渲染要用同一份中文，两处各写就是
 *  「下拉写「定时」、列里写「计划任务」」那种对不上。 */
const TRIGGER_LABELS: Record<string, string> = {
  manual: "手动执行",
  schedule: "定时执行",
};

/** 挂表头排序。`sorter: true` 是**声明可排**（不给比较函数）——比较在服务端做，
 *  客户端再排一次会把服务端的轴盖掉。方向由 AdminTable 的 onChange 收（见下面 onTableChange）：
 *  antd 给 order=undefined 表示取消排序 → 回到 null（后端默认序 + 本页 created_at 降序）。 */
type SortableCol<T> = ColumnsType<T>[number] & { defaultHidden?: boolean };

function withSorter<T>(col: SortableCol<T>): SortableCol<T> {
  return {
    ...col,
    sorter: true,
    sortDirections: ["ascend", "descend"],
    // 不给 sortOrder：受控排序要跟着 sort 状态回写，而 sort 变化会重拉整表——
    // 让 antd 自己管当前排序指示，避免「点了箭头闪一下又被状态改回去」的抖动。
    showSorterTooltip: { title: "点击排序" },
  };
}

const PERF_DEFAULT_HIDDEN = new Set<string>(
  PERF_REPORT_COL_CHOICES.filter((c) => c.defaultHidden).map((c) => c.key),
);

/** 勾选列宽走全站唯一值（2026-12-11 统一）：列里含 24px 的批量 ⋮ 槽，
 *  勾选后数据列不会被往右推。scroll.x 的推导同步改用这个值。 */
const PERF_SELECT_WIDTH = SELECT_COL_WIDTH;
/** 柔性列（用例名）地板 220：沿用 api.tsx 对同类"名称/链接"单元格已实测过的
 *  API_NAME_FLOOR = 220（正文 13px 下常见用例名 + 16 内边距，两处同型内容同一把尺）。
 *  scroll.x = 定宽合计 + 勾选列 + 220。**F-7 接线后重算的账**（结果列 90→104、时间列
 *  160→168 是模板那两列的既有宽，见 `reportColumns.tsx` 里 status/time 两条注释的出处）：
 *  默认可见定宽列 104+90+90+90+168+96 = 638，638 + 72 + 220 = 930
 *  ≤ 实测容器 1182（1440 视口）且 ≤ 1027（1285 视口）⇒ 横向溢出 0；
 *  窄屏（<1440）再收错误率与创建时间两列，定宽合计 104+90+90+96 = 380，
 *  380 + 72 + 220 = 672，同样不溢出。用例列吃掉 1182−710=472（1285 视口 317），
 *  均高于地板，不会被挤出竖排。 */
const PERF_NAME_FLOOR = 220;

function csvCell(v: unknown): string {
  const s = String(v ?? "");
  return /[",\n\r]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}

function CompareModal({ runIds, projectId, onClose }: {
  runIds: string[];
  projectId: string;
  onClose: () => void;
}) {
  const [reports, setReports] = useState<PerfRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setReports(null); setError(null);
    if (runIds.length !== 2) return;
    void Promise.all(runIds.map((id) => perfApi.report(id, projectId)))
      .then((rows) => { if (alive) setReports(rows); })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : "对比报告加载失败"); });
    return () => { alive = false; };
  }, [runIds, projectId]);

  const metrics: Array<[string, (r: PerfRun) => string]> = [
    ["结果", (r) => STATUS[r.status]?.label ?? r.status],
    ["总请求", (r) => String(r.total_requests)],
    ["成功", (r) => String(r.success)],
    ["失败 / 错误", (r) => `${r.failed} / ${r.error}`],
    ["RPS", (r) => r.rps.toFixed(1)],
    ["错误率", (r) => (r.error_rate * 100).toFixed(2) + "%"],
    ["成功率", (r) => (r.total_requests > 0
      ? ((r.success / r.total_requests) * 100).toFixed(2) + "%"
      : NO_DATA)],
    ["平均耗时", (r) => r.avg_ms.toFixed(1) + " ms"],
    ["P50", (r) => r.p50_ms.toFixed(1) + " ms"],
    ["P90", (r) => r.p90_ms.toFixed(1) + " ms"],
    ["P95", (r) => r.p95_ms.toFixed(1) + " ms"],
    ["P99", (r) => r.p99_ms.toFixed(1) + " ms"],
    ["并发", (r) => String(r.concurrency)],
    ["实际耗时", (r) => r.actual_seconds.toFixed(1) + " s"],
  ];

  return (
    <ModalShell open title="性能报告对比" size="lg" footer={null} onCancel={onClose}>
      {error && <Alert type="error" showIcon message={error} />}
      {!reports && !error && <Typography.Text>正在加载两份报告…</Typography.Text>}
      {reports && (
        <>
        {reports[0].case_id !== reports[1].case_id && (
          <Alert type="info" showIcon data-testid="perf-compare-diff-case" style={{ marginBottom: 10 }}
            message="两份报告来自不同用例：指标差异可能来自请求内容/配置本身，不是同一负载下的对比" />
        )}
        {reports[0].case_id === reports[1].case_id && (
          <Typography.Text type="secondary" className="tp-text-sm"
            data-testid="perf-compare-same-case-note" style={{ display: "block", marginBottom: 10 }}>
            同用例对比：两份报告属于同一用例「{reports[0].case_name}」，差异来自执行时刻的配置/环境
          </Typography.Text>
        )}
        <Table size="small" rowKey="metric" pagination={false} data-testid="perf-compare-table"
          dataSource={metrics.map(([label]) => ({ metric: label }))}
          columns={[
            { title: "指标", dataIndex: "metric", width: 150 },
            { title: reports[0].case_name, key: "a",
              render: (_: unknown, row) => metrics.find(([label]) => label === row.metric)?.[1](reports[0]) },
            { title: reports[1].case_name, key: "b",
              render: (_: unknown, row) => metrics.find(([label]) => label === row.metric)?.[1](reports[1]) },
          ]} />
        // D603：数字并排之外补两条叠加时间轴（负载 RPS + 响应耗时）。samples 来自
        // perfApi.report 的逐秒桶；两份都空时 CompareCharts 自己画「暂无」，不画假平线。
        <div style={{ marginTop: 16 }}>
          <Suspense fallback={<Spin style={{ display: "block", margin: "24px auto" }} />}>
            <CompareCharts
              a={{ label: reports[0].name ?? reports[0].case_name, samples: reports[0].samples }}
              b={{ label: reports[1].name ?? reports[1].case_name, samples: reports[1].samples }} />
          </Suspense>
        </div>
        </>
      )}
    </ModalShell>
  );
}

/** 0138：同用例报告选择弹窗（对位 MS SameTestReports）——从行菜单进来，
 *  列出同一用例下其它已完成报告，点「对比」直接进两份报告并排对比。
 *  失败如实说没取到，不把空表伪装成「没有同用例报告」。 */
function SameCaseComparePicker({ base, projectId, onPick, onClose }: {
  base: PerfRun;
  projectId: string;
  onPick: (otherId: string) => void;
  onClose: () => void;
}) {
  const [rows, setRows] = useState<PerfRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setRows(null); setError(null);
    void perfApi.runs(projectId, base.case_id)
      .then((page) => {
        if (!alive) return;
        const terminal = new Set(["passed", "failed", "error"]);
        setRows(page.items.filter((r) => r.id !== base.id && terminal.has(r.status)));
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : "同用例报告加载失败");
      });
    return () => { alive = false; };
  }, [base.id, base.case_id, projectId]);
  return (
    <ModalShell open title={"同用例报告对比 · " + (base.name ?? base.case_name)} size="lg"
      footer={<Button data-testid="perf-same-report-close" onClick={onClose}>关闭</Button>}
      onCancel={onClose}>
      <div data-testid="perf-same-report-picker">
        {error && <Alert type="error" showIcon message={error} />}
        {!rows && !error && <Typography.Text>正在加载同用例报告…</Typography.Text>}
        {rows && rows.length === 0 && (
          <EmptyState variant="first" testId="perf-same-report-empty"
            title="该用例还没有其它已完成报告"
            desc="同一用例至少要有两份已完成报告才能并排对比。" />
        )}
        {rows && rows.length > 0 && (
          <Table<PerfRun> rowKey="id" size="small" pagination={false} dataSource={rows}
            data-testid="perf-same-report-table"
            columns={[
              { title: "名称", key: "name",
                render: (_: unknown, r: PerfRun) => r.name ?? r.case_name },
              { title: "结果", key: "status", width: 100,
                render: (_: unknown, r: PerfRun) => STATUS[r.status]?.label ?? r.status },
              { title: "触发方式", key: "trigger", width: 100,
                render: (_: unknown, r: PerfRun) => (r.trigger_source
                  ? TRIGGER_LABELS[r.trigger_source] ?? r.trigger_source : NO_DATA) },
              { title: "创建时间", key: "created_at", width: 170,
                render: (_: unknown, r: PerfRun) => fmtTime(r.created_at) ?? NO_DATA },
              { title: "操作", key: "ops", width: 90,
                render: (_: unknown, r: PerfRun) => (
                  <Button size="small" type="link" data-testid={"perf-same-report-pick-" + r.id}
                    onClick={() => onPick(r.id)}>对比</Button>
                ) },
            ]} />
        )}
      </div>
    </ModalShell>
  );
}

function ReportsWorkbench() {
  const nav = useNavigate();
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canRead = can(perms, "performance:report:read");
  const canDelete = can(perms, "performance:report:delete");
  // D593：改名是写动作，门与 delete 同档（performance:report:update）。无位不渲染入口。
  const canUpdate = can(perms, "performance:report:update");
  const [rows, setRows] = useState<PerfRun[]>([]);
  // D602b：服务端给的 total（当前筛选条件下的全量条数）。null = 没要到（旧后端 /
  // 翻页中途），此时页脚**不画数字**而不是拿手里这几条顶上——那是当页条数冒充总数。
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [status, setStatus] = useState<string | undefined>();
  // D602：报告列表筛选项（台账 :129）。创建人 + 时间窗。与 status/keyword 同走客户端过滤
  // （load 一次拉全量再 filter），口径一致；后端已把同名条件下推（PerfRunListIn），
  // 将来数据量大到不能全量拉时，把这三枚改成传参即可，控件不用动。
  const [creator, setCreator] = useState<string | undefined>();
  // D602：创建人选项要名字不是 id。成员表拉一次（与 adbCases/uiCases 同口径），失败如实标
  // failed——ownerLabel 会说「名字未取到」，不静默把 uuid 当名字摊出去。
  const [members, setMembers] = useState<MemberLookup>(MEMBERS_LOADING);
  // D593 前置：触发方式筛选。与 status/creator 同走客户端过滤（本页列表是一次拉全量的
  // 形状，见 load 的注释）；undefined = 不筛。
  const [trigger, setTrigger] = useState<string | undefined>();
  const [since, setSince] = useState<string>("");   // yyyy-MM-dd（含当天 00:00）
  const [until, setUntil] = useState<string>("");   // yyyy-MM-dd（不含当天，半开）
  // D604：排序轴。null = 没排过（沿用后端默认序 + 本页 created_at 降序的旧观感）。
  // 只认后端白名单里的 13 根轴（services.PERF_RUN_SORTS）；表头 sorter 挂在同一批 key 上，
  // 不在白名单的列不给 sorter —— 给了会被后端 422 挡回来，等于画个点了没反应的箭头。
  const [sort, setSort] = useState<PerfRunSort | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [compareIds, setCompareIds] = useState<string[] | null>(null);
  // 0138：同用例报告选择弹窗的目标行（null = 关）。
  const [sameCaseFor, setSameCaseFor] = useState<PerfRun | null>(null);
  // P0-3：按用例范围看报告（入口：用例列表「报告数」/ 外部链接 ?case_id=）。空串 = 不按用例筛。
  const [sp] = useSearchParams();
  const [caseScope, setCaseScope] = useState(sp.get("case_id") ?? "");
  // 0138：按版本筛（入口：URL ?version_id= 进场，或页面下拉）。空串 = 不按版本筛；
  // 存量 run 的 version_id 是 NULL，不参与版本筛选（后端 services.py 同判据）。
  const [version, setVersion] = useState(sp.get("version_id") ?? "");
  // D593 改名弹窗：{run, value} | null。value 是输入框当前值。
  const [renaming, setRenaming] = useState<{ run: PerfRun; value: string } | null>(null);

  // 列偏好与窄屏判定：必须挂在 !canRead 提前 return 之前（hooks 次序不能分支）。
  const [colPref, setColPref] = useColumnPrefs("perf_report", PERF_REPORT_COL_KEYS);
  const narrowCols = useNarrowColumns();
  // 0138：版本候选（只含 open 版本；无权限/未启用版本管理 → [] → 下拉不画假门）。
  const versionOpts = useVersionOptionsFetch(pid);

  // D602b：筛选下推后的查询条件。keyword/status/creator/trigger/since/until 六项全部
  // 交给 SQL——原来这里是「拉全量再客户端 filter」，报告一多就是先全搬回来再筛，而且
  // 页脚只能拿手里这几条数「共 N 条」（那是当页条数冒充总数）。
  // 空串归一成 undefined：qs 会跳过空串，但 created_by 的空串会变成 where created_by=''。
  const query = useMemo(() => ({
    keyword: keyword.trim() || undefined,
    status: status || undefined,
    created_by: creator || undefined,
    trigger_source: trigger || undefined,
    version_id: version.trim() || undefined,
    since: since ? windowUtc(since, "since") : undefined,
    until: until ? windowUtc(until, "until") : undefined,
  }), [keyword, status, creator, trigger, version, since, until]);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true); setFailed(false);
    try {
      const all: PerfRun[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 10; i++) {
        // D604：排序轴交给后端（服务端 ORDER BY + 复合键集游标）。原来这里是
        // 「拉全量再 sort(created_at desc)」——报告一多就是先全搬回来再排，而且
        // 排序轴写死创建时间，用户点表头换不了轴。
        // D602b：筛选同样下推；with_total **只在第一页**要（total 在当前筛选下是
        // 不变量，每页都数就是每页多一条 COUNT 换同一个数字）。
        const page = await perfApi.runs(pid, caseScope || undefined, cursor, sort ?? undefined,
          { ...query, with_total: i === 0 });
        all.push(...page.items);
        if (i === 0 && page.total != null) setTotal(page.total);
        if (!page.next_cursor) break;
        cursor = page.next_cursor;
      }
      // 不传排序轴时保留旧默认观感：最新的排最前（created_at 降序）。
      // 传了轴就**不再客户端重排**——服务端已经按轴排好，再排一次会把用户的轴盖掉。
      if (!sort) all.sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
      setRows(all);
      setSelected((old) => old.filter((id) => all.some((r) => r.id === id)));
    } catch {
      setRows([]); setFailed(true);
    } finally { setLoading(false); }
  }, [pid, sort, query, caseScope]);
  // 筛选变了要重查（原来是客户端 filter，改筛选不重拉）。query 是 useMemo 出来的
  // 稳定引用，所以不会每次渲染都重拉。
  useEffect(() => { if (canRead) void load(); }, [canRead, load]);
  // D602：成员表拉一次（创建人选项要名字）。与 load 同挂 canRead——没读位连成员都不该拉。
  useEffect(() => {
    if (!canRead) return;
    setMembers(MEMBERS_LOADING);
    void (async () => {
      try {
        const m = await get<Page<MemberRow>>("/projects/" + encodeURIComponent(pid) + "/members", { silent: true });
        const map: Record<string, string> = {};
        for (const x of m.items) map[x.user_id] = x.name ?? x.account ?? x.user_id;
        setMembers(membersReady(map));
      } catch { setMembers(MEMBERS_FAILED); }
    })();
  }, [canRead, pid]);

  // D602b：**客户端过滤已删**，六项筛选全部下推给 SQL（见上面的 query 与 load）。
  // 为什么必须删而不是「留着兜一层」：两层各判一次会出现「服务端说筛中了、前端
  // 又筛掉了」的行——keyword 在服务端是 LIKE %x%，两边口径本就不必一致；更隐蔽的是
  // 时间窗，服务端按 UTC 秒比、inWindow 按本地日历日比，边界上必然差几条。留着就是
  // 拿两套真相互相擦。
  // filtered 这个名字留着不动：下游二十来处（CSV 导出、表头全选、空态、visibleCount）
  // 都引它，改名会牵一整片，而它现在恒等于 rows。
  const filtered = rows;
  // D602：是否处于「被筛选」态（决定空态画 filtered 还是 first，以及给不给清除按钮）。
  const hasFilter = Boolean(keyword.trim() || status || creator || trigger || since || until || caseScope || version);
  // 空态文案要念创建人的名字不是 id；成员表没就绪时退回短 id（不编名字）。
  const creatorName = creator
    ? (members.state === "ready" ? members.names[creator] ?? creator.slice(0, 8) : creator.slice(0, 8))
    : "";

  function exportCsv(): void {
    // D604：补开始时刻 / 结束时刻两格。导出**不随可见列变**（列可以收起，导出口径不能漂：
    // 「我导出的是全量口径」这句话得一直成立）。null 出空串不是 NO_DATA —— CSV 是给
    // Excel 看的，"-" 会被当文本参与后续计算，空单元格才是「这一格没有」的正确编码。
    const headers = ["报告ID", "用例", "版本", "结果", "总请求", "成功", "失败", "错误", "RPS", "错误率%",
      "平均ms", "P95ms", "P99ms", "并发", "实际秒", "执行时间", "开始时刻", "结束时刻"];
    const lines = [headers.join(",")];
    for (const r of filtered) {
      lines.push([r.id, r.case_name, r.version_name ?? "", STATUS[r.status]?.label ?? r.status, r.total_requests,
        r.success, r.failed, r.error, r.rps.toFixed(2), (r.error_rate * 100).toFixed(2),
        r.avg_ms.toFixed(2), r.p95_ms.toFixed(2), r.p99_ms.toFixed(2), r.concurrency,
        r.actual_seconds.toFixed(2), fmtTime(r.created_at) ?? "",
        fmtTime(r.started_at) ?? "", fmtTime(r.ended_at) ?? ""].map(csvCell).join(","));
    }
    const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "性能报告.csv"; a.click(); URL.revokeObjectURL(url);
  }

  function openDetail(r: PerfRun): void {
    nav("/performance-reports/" + r.id + "?from=performance-reports");
  }

  // D593 改名：弹窗输入 → 调后端 → 刷新列表。空串 = 清除自有名（回落 case_name）。
  function openRename(r: PerfRun): void {
    setRenaming({ run: r, value: r.name ?? "" });
  }

  async function submitRename(): Promise<void> {
    if (!renaming) return;
    const { run, value } = renaming;
    try {
      await perfApi.renameReport(run.id, { project_id: pid, run_id: run.id, name: value.trim() });
      message.success(value.trim() ? "报告已改名" : "已恢复为用例名");
      setRenaming(null);
      await load();
    } catch (e) {
      message.error(e instanceof ApiErr ? e.message : "改名失败");
    }
  }

  async function remove(r: PerfRun): Promise<void> {
    Modal.confirm({
      title: `删除「${r.case_name}」的这份性能报告？`,
      content: "只删除该次执行汇总和每秒采样，不删除性能用例，也不影响其它报告。此操作不可恢复。",
      okText: "删除", okButtonProps: { danger: true }, cancelText: "取消",
      onOk: async () => {
        await perfApi.deleteReport(r.id, { project_id: pid, run_id: r.id });
        message.success("报告已删除");
        await load();
      },
    });
  }

  /** P0-3：批量删除（一次事务删 run + samples；不存在的 id 后端如实回 missing）。 */
  function batchRemove(): void {
    const ids = selected.slice();
    if (!ids.length) return;
    Modal.confirm({
      title: `删除选中的 ${ids.length} 份性能报告？`,
      content: "只删除所选报告的执行汇总与每秒采样，不删除性能用例，也不影响其它报告。此操作不可恢复。",
      okText: "删除", okButtonProps: { danger: true }, cancelText: "取消",
      onOk: async () => {
        try {
          const out = await perfApi.batchDeleteReports({ project_id: pid, run_ids: ids });
          message.success(out.missing.length
            ? `已删除 ${out.deleted} 份；${out.missing.length} 份已不存在（跳过）`
            : `已删除 ${out.deleted} 份报告`);
          setSelected([]);
          await load();
        } catch { /* client 已 toast */ }
      },
    });
  }

  // defaultHidden 必须同时写在 COL_CHOICES 与列定义上（caseReviews.tsx:37 的教训）：
  // 面板按 choices 算勾选项，applyColumnPrefs 按列上的 defaultHidden 过滤，两处漏一处
  // 就是"面板说隐藏、表格里还在"。每列显式 key 是 applyColumnPrefs 的过滤键。
  //
  // 模板那四列（用例 / 结果 / 耗时 / 创建时间）从 `ui/reportColumns.tsx` 来，接进来时做三件事：
  // ① `key` 换成本站旧 key（name→case_name、elapsed→actual_seconds、time→created_at），
  //    理由见 PERF_REPORT_COL_CHOICES 顶部：**持久化偏好按 key 存，换 key = 作废线上偏好**。
  // ② `dataIndex` 补回本站字段名 —— 模板列只有 `key`（它不认识后端字段）。本页渲染用不到它
  //    （模板的 render 只读整行，AdminTable 那层也是先取 dataIndex 再喂 render，取到 undefined
  //    也无妨），补上只为「这一列装哪个字段」在列定义里当场可读；本页 CSV 是手写的 exportCsv，
  //    口径一个字节没动。报告中心那站才真的需要它 —— 那站走
  //    `shared/batchRun.exportRowsCsv`，它按 dataIndex 自己攒表头和取值。
  // ③ defaultHidden 由本站词表算（见下面那行），不在模板里藏列。
  const templateCols = bindReportColumns<PerfRun>(
    "performance",
    {
      statusMeta: STATUS,
      onNameClick: openDetail,
      // 锚点整格由前缀产出（`perf-report-col-<key>`）。旧代码这四列**根本没有** data-testid，
      // 所以这一手是新增锚点而不是改名 —— 行操作的三个旧名（`perf-report-open` 被
      // `performanceReports.d426.test.tsx:73` 用作「表渲染完了」的等待条件、
      // `perf-report-row-actions` / `perf-report-del`）在 renderActions 里面，一个字节没动。
      rowTestId: (key) => "perf-report-col-" + key,
      renderActions: (r) => (
        (canDelete || canUpdate) ? (
          <RowActions testId="perf-report-row-actions"
            primary={{ label: "详情", testId: "perf-report-open", onClick: () => openDetail(r) }}
            items={[
              // 0138：同用例对比选择器（读权限即可，行菜单已有才挂在这张清单里）。
              { key: "compare-same", label: "同用例对比", testId: "perf-report-compare-same-row",
                onClick: () => setSameCaseFor(r) },
              ...(canUpdate ? [{ key: "rename", label: "改名", testId: "perf-report-rename",
                onClick: () => openRename(r) }] : []),
              ...(canDelete ? [{ key: "del", label: "删除", danger: true, separatorBefore: true,
                testId: "perf-report-del", onClick: () => void remove(r) }] : []),
            ]} />
        ) : (
          <Button size="small" type="link" data-testid="perf-report-open"
            onClick={() => openDetail(r)}>详情</Button>
        )
      ),
    },
    (r) => ({
      id: r.id,
      // D593：自有名优先，没改过名（null）回落用例名快照。
      name: r.name ?? r.case_name,
      status: r.status,
      // 秒→毫秒是**单位归一**不是重算（裁定 2）：模板明说它不认识 `actual_seconds`
      //（`reportColumns.tsx` 的 ReportColumnRow 注释头）。从此这一列走 `fmtDuration`，
      // 不再手拼 `toFixed(1) + " s"`（60s 从此是 `1.0 min`，与另外三站同一把尺）。
      elapsedMs: r.actual_seconds * 1000,
      // `?? null`：PerfRun.created_at 的形状是 `string | null | undefined`（可选字段），
      // 模板那一槽只承诺 `string | null`，模板侧的 `fmtTime(...) ?? NO_DATA` 两种缺失都画哨兵。
      createdAt: r.created_at ?? null,
      // 性能报告后端没有通过率这个概念（`AXES.performance.pass = false`），这一槽被行形状要求
      // 但不会被画出来 —— 填 null 而不是编一个数，免得哪天 AXES 改了它就拿个假数上岗。
      passRate: null,
    }),
  ).map((c) => {
    const key = String(c.key) as ReportColumnKey;
    const to = PERF_KEY_RENAME[key];
    const dataIndex = PERF_EXPORT_INDEX[key];
    return {
      ...(to ? { ...c, key: to } : c),
      ...(dataIndex ? { dataIndex } : {}),
      // 默认收起仍由本站口径决定（模板返回全列、不藏列）。模板这四列里只有「耗时」在
      // PERF_REPORT_COL_CHOICES 里是 defaultHidden —— 那一处和这里必须同一个判断，
      // 分开写就是「面板说隐藏、表格里还在」。
      ...(PERF_DEFAULT_HIDDEN.has(to ?? key) ? { defaultHidden: true } : {}),
    } as ColumnsType<PerfRun>[number] & { defaultHidden?: boolean };
  });

  const cols: Array<ColumnsType<PerfRun>[number] & { defaultHidden?: boolean }> = [
    // 用例列不定宽：整表唯一的柔性列，吃掉容器剩余宽度（scroll.x 的地板见 PERF_NAME_FLOOR）。
    // 写死 200 会让富余宽度无处可去、尾部留白条——同 runs/AuditTab 的"一根柔性列"口径。
    // ↓ 前四根来自模板（用例 / 结果 / 耗时 / 创建时间），中间的 11 根本页专属，位置一根没动。
    ...templateCols.slice(0, 2),
    { title: "总请求", dataIndex: "total_requests", key: "total_requests", width: 90, defaultHidden: true },
    { title: "成功", dataIndex: "success", key: "success", width: 80, defaultHidden: true },
    { title: "失败", dataIndex: "failed", key: "failed", width: 80, defaultHidden: true },
    { title: "错误", dataIndex: "error", key: "error", width: 80, defaultHidden: true },
    { title: "RPS", dataIndex: "rps", key: "rps", width: 90, render: (v: number) => v.toFixed(1) },
    // 窄屏（<1440）在默认收起之外再让位两列：错误率（对失败/错误的派生浓缩，
    // 详情必查）与创建时间（最宽的一根，168，让位收益最大）→ 首屏 6 列。
    ...(narrowCols ? [] : [{ title: "错误率", dataIndex: "error_rate", key: "error_rate", width: 90,
      render: (v: number) => (v * 100).toFixed(2) + "%" }]),
    { title: "平均耗时", dataIndex: "avg_ms", key: "avg_ms", width: 100, defaultHidden: true,
      render: (v: number) => v.toFixed(1) + " ms" },
    { title: "P95", dataIndex: "p95_ms", key: "p95_ms", width: 90, render: (v: number) => v.toFixed(1) + " ms" },
    { title: "并发", dataIndex: "concurrency", key: "concurrency", width: 70, defaultHidden: true },
    templateCols[2],
    // D604：开始时刻 / 结束时刻。默认收起（首屏 ≤8 列的门不能破，见 PERF_REPORT_COL_CHOICES）。
    // null 画哨兵不画 created_at：加列前跑的 run 两格都是 null，「推不出来」必须看得出来。
    { title: "开始时刻", dataIndex: "started_at", key: "started_at", width: 168, defaultHidden: true,
      render: (v: string | null | undefined) => fmtTime(v) ?? NO_DATA },
    { title: "结束时刻", dataIndex: "ended_at", key: "ended_at", width: 168, defaultHidden: true,
      render: (v: string | null | undefined) => fmtTime(v) ?? NO_DATA },
    // D593 前置：触发方式。**null 画哨兵不猜**——0122 加列前跑的存量行没记过来源，
    // 折成「手动执行」就是把「不知道」说成「有人点了执行」。查表拿不到就原样输出原码
    // （全站词表纪律：查不到不编中文），未知档走 NO_DATA。
    // 0138：版本列（执行时的用例版本名快照）。null 画哨兵，不拿当前版本顶替存量行。
    { title: "版本", dataIndex: "version_name", key: "version_name", width: 100, defaultHidden: true,
      render: (v: string | null | undefined) => v || NO_DATA },
    { title: "触发方式", dataIndex: "trigger_source", key: "trigger_source", width: 100, defaultHidden: true,
      render: (v: string | null | undefined) => (v ? TRIGGER_LABELS[v] ?? v : NO_DATA) },
    // 模板的创建时间列（原「执行时间」，裁定 3 改名）。窄档让位的是**列**不是勾选，
    // 条件保持原样（`performanceReports.d426.test.tsx` 的窄档例逐字钉这两根在窄档缺席）。
    ...(narrowCols ? [] : [templateCols[3]]),
    templateCols[4],
  ].map((c) => (c && SORTABLE_KEYS.has(String(c.key)) ? withSorter<PerfRun>(c) : c));
  const shownCols = applyColumnPrefs(cols, colPref);

  if (!canRead) {
    return <PermEmpty error={new ApiErr("insufficient_permission", "缺少权限：performance:report:read", 403,
      { perm: "performance:report:read" })} projectName={project?.name ?? "当前项目"} context="性能报告列表" />;
  }

  return (
    <div className="tp-fill tp-fill-body" data-testid="performance-reports-body">
      <ListPanel toolbar={(
        <>
          {failed && <Alert type="error" showIcon style={{ marginBottom: 12 }} message="性能报告列表没取到，请刷新重试" />}
          {/* 一条线口径（同接口页）：次要动作只留图标 + Tooltip + aria-label；
              勾选驱动的「对比」不住工具栏——搬进下方批量条，宽度不随勾选抖动。 */}
          <FilterBar actions={(
            <>
              {/* 列设置（D426）：与 ListToolbar 共用同一实现（ColumnSettingsPopover），
                  不 fork；放动作区最左——它改的是表形态，不是页面动作。 */}
              <ColumnSettingsPopover allColumns={PERF_REPORT_COL_CHOICES} pref={colPref}
                onChange={setColPref} />
              <Tooltip title="按当前筛选导出 CSV">
                <Button icon={<DownloadOutlined />} aria-label="导出 CSV" disabled={!filtered.length}
                  onClick={exportCsv} />
              </Tooltip>
              <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
                onClick={() => void load()} /></Tooltip>
            </>
          )}>
            {caseScope && (
              <Tag closable data-testid="perf-report-case-scope" onClose={() => setCaseScope("")}
                color="blue">
                仅看用例：{filtered.find((r) => r.case_id === caseScope)?.case_name
                  ?? caseScope.slice(0, 8)}
              </Tag>
            )}
            <Input.Search allowClear placeholder="用例名称" value={keyword} style={{ width: 220 }}
              onChange={(e) => setKeyword(e.target.value)} />
            <Select allowClear placeholder="结果" value={status} style={{ width: 120 }}
              onChange={(v) => setStatus(v)} options={Object.entries(STATUS).map(([value, m]) => ({ value, label: m.label }))} />
            {/* 0138：版本筛选（候选来自共享版本选项；未启用版本管理 → 空 → 控件不出现）。 */}
            {versionOpts.length > 0 && (
              <Select allowClear data-testid="perf-reports-version" style={{ width: 150 }}
                placeholder="版本" value={version || undefined}
                options={versionOpts.map((v) => ({
                  value: v.id, label: v.name + (v.latest ? "（最新）" : ""),
                }))}
                onChange={(v) => { setVersion((v as string | undefined) ?? ""); }} />
            )}
            {/* D602：创建人 + 时间窗（台账 :129）。创建人选项来自成员表（名字不是 id）；
                成员表查不到的 id 不会进选项，所以这里不摊 uuid。时间窗用
                <Input type="date">：since 含当天、until 不含当天（半开区间，见 inWindow）。 */}
            <Select allowClear placeholder="创建人" value={creator} style={{ width: 150 }}
              data-testid="perf-reports-creator" listHeight={256}
              onChange={(v) => setCreator(v)}
              options={members.state === "ready"
                ? Object.entries(members.names).map(([k, v]) => ({ value: k, label: v }))
                : []} />
            {/* D593 前置：触发方式（MS 报告列表六项筛选之一）。两个可选值来自
                TRIGGER_LABELS（与后端 PERF_RUN_TRIGGERS 对齐）；**没有「未知」选项**
                —— null 那一档是存量行没记过，不是可选值。 */}
            <Select allowClear placeholder="触发方式" value={trigger} style={{ width: 120 }}
              data-testid="perf-reports-trigger" listHeight={256}
              onChange={(v) => setTrigger(v)}
              options={Object.entries(TRIGGER_LABELS).map(([value, label]) => ({ value, label }))} />
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <Input type="date" value={since} style={{ width: 140 }} aria-label="开始日期"
                onChange={(e) => setSince(e.target.value)} />
              <Typography.Text type="secondary">至</Typography.Text>
              <Input type="date" value={until} style={{ width: 140 }} aria-label="结束日期"
                onChange={(e) => setUntil(e.target.value)} />
            </span>
          </FilterBar>
          {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：对比需要恰好 2 份，
              不够两份就置灰，原因写在项名里（原来挂在 Tooltip 上，菜单里没有悬停语义）。 */}
        </>
      )}>
        <AdminTable<PerfRun> rowKey="id" loading={loading} dataSource={filtered} columns={shownCols}
          // D604：表头排序统一在这一处收（不是每列各挂一个 onClick）。换轴即重拉：
          // 游标是按上一轴编码的，旧游标不能喂给新轴（后端会挡 400 bad_cursor）。
          onChange={(_pag, _filters, sorter) => {
            const one = Array.isArray(sorter) ? sorter[0] : sorter;
            const field = one && !Array.isArray(one.field) ? String(one.field ?? "") : "";
            const order = one ? (one.order as "ascend" | "descend" | undefined) : undefined;
            setSort(field && order ? { field, order } : null);
          }}
          batchMenu={selected.length === 0 ? null : {
            count: selected.length,
            onClear: () => setSelected([]),
            testId: "perf-reports-batch-bar",
            actions: [
              {
                key: "compare", label: "对比选中的 2 份报告",
                disabled: selected.length !== 2,
                testId: "perf-compare",
                onClick: () => setCompareIds(selected),
              },
              {
                key: "compare-same", label: "同用例对比（2 份）",
                disabled: selected.length !== 2
                  || filtered.find((r) => r.id === selected[0])?.case_id
                    !== filtered.find((r) => r.id === selected[1])?.case_id,
                testId: "perf-compare-same-case",
                onClick: () => setCompareIds(selected),
              },
              ...(canDelete ? [{
                key: "remove", label: "批量删除", danger: true,
                testId: "perf-report-batch-delete",
                onClick: () => batchRemove(),
              }] : []),
            ],
          }}
          // 定宽列合计 + 勾选列 32 + 柔性列地板 220：推导逐字写在 PERF_NAME_FLOOR 注释里。
          scroll={{ x: columnsScrollX(shownCols, PERF_SELECT_WIDTH, PERF_NAME_FLOOR) }}
          rowSelection={{ selectedRowKeys: selected,
            onChange: (keys) => setSelected(keys.map(String)),
            columnWidth: SELECT_COL_WIDTH,
            // 表头恒用 SelectScopeTitle（全站统一）：单页列表不画范围箭头，
            // 但 ⋮ 那格恒占位，勾选后数据列不位移。
            columnTitle: (
              <SelectScopeTitle testIdPrefix="perf-report"
                allSelected={false}
                pageAll={filtered.length > 0 && filtered.every((r) => selected.includes(r.id))}
                pageSome={filtered.some((r) => selected.includes(r.id))}
                // total 没到就传 null，**不拿 filtered.length 顶上**：BulkBar 的 props 本来就是
      // `totalCount?: number | null`，null 时它自己会收起那句「选择全部 N 条」。
      // 兜一个当页条数过去，等于在「共 200 条」这个位置说「共 10 条」——比不画更坏。
      visibleCount={filtered.length} totalCount={total}
                scope={false}
                onToggle={(on) => {
                  // 对比只接受 2 份：全选在这里没有语义，勾上就取前两条并说明原因，
                  // 不假装「全选成功」。
                  if (!on) { setSelected([]); return; }
                  setSelected(filtered.slice(0, 2).map((r) => r.id));
                  if (filtered.length > 2) message.info("对比最多 2 份，已选前 2 条");
                }}
                onPickVisible={() => {}}
                onSelectAll={() => {}} />
            ),
            getCheckboxProps: (r) => ({ disabled: selected.length >= 2 && !selected.includes(r.id) }),
          }}
          locale={{ emptyText: <EmptyState
            // 空态按真实归因分三路（规范 §6.5）：取数失败 ≠ 筛空 ≠ 从来没跑过压测。
            variant={failed ? "error" : hasFilter ? "filtered" : "first"}
            title={failed ? "报告没取到"
              : keyword.trim() ? "没有名称包含「" + keyword.trim() + "」的报告"
                : status ? "没有结果为「" + (STATUS[status]?.label ?? status) + "」的报告"
                  : creator ? "没有「" + creatorName + "」创建的报告"
                    : version ? "所选版本下没有报告"
                      : since || until ? "所选时间范围内没有报告"
                        : "还没有性能报告，运行性能用例后自动生成"}
            primary={(!failed && hasFilter)
              ? <Button size="small" data-testid="perf-reports-clear-filters"
                  onClick={() => { setKeyword(""); setStatus(undefined); setCreator(undefined); setTrigger(undefined);
                    setSince(""); setUntil(""); setCaseScope(""); setVersion(""); }}>清除筛选</Button>
              : undefined} /> }} />
      </ListPanel>
      {compareIds && <CompareModal runIds={compareIds} projectId={pid} onClose={() => setCompareIds(null)} />}
      {sameCaseFor && (
        <SameCaseComparePicker base={sameCaseFor} projectId={pid}
          onClose={() => setSameCaseFor(null)}
          onPick={(otherId) => {
            const baseId = sameCaseFor.id;
            setSameCaseFor(null);
            setCompareIds([baseId, otherId]);
          }} />
      )}
      {/* D593 改名弹窗：空串 = 恢复为用例名。≤255 与后端 max_length 同口径。 */}
      {renaming && (
        <ModalShell open title="报告改名"
          onCancel={() => setRenaming(null)}
          footer={<>
            <Button onClick={() => setRenaming(null)}>取消</Button>
            <Button type="primary" data-testid="perf-report-rename-ok"
              onClick={() => void submitRename()}>保存</Button>
          </>}
        >
          <Input value={renaming.value} maxLength={255} data-testid="perf-report-rename-input"
            placeholder={"留空 = 恢复为用例名「" + renaming.run.case_name + "」"}
            onChange={(e) => setRenaming({ ...renaming, value: e.target.value })}
            onPressEnter={() => void submitRename()} autoFocus />
        </ModalShell>
      )}
    </div>
  );
}

export default function PerformanceReportsPage() {
  return (
    <div data-testid="page-performance-reports" className="tp-fill-stack">
      <PageHead title="性能报告" desc="查看真实压测结果，支持筛选、CSV 导出、删除与两份报告指标对比。" />
      <ProjectGate><ReportsWorkbench /></ProjectGate>
    </div>
  );
}
