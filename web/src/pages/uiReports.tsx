// UI 测试报告列表/详情（G06 / 计划 §6.3）：ui_case 执行结果的读面。
// 骨架对齐 reports.tsx（报告中心）：页码分页（D47-b）、默认不含调试运行（Review Focus 11）、
// 空态三归因（§6.5）、单主操作行钮（§3.1）。与报告中心的分工：那一页混排所有对象类型，
// 这一页只讲 UI——详情不住独立路由（UI 报告没有独立的编辑上下文），行点开 Drawer。
// 诚实条款（P1-5 裁定 D）：「移除」= 从报告列表隐藏的投影（run_record 置 hidden，执行记录
// 本体永不物理删，§14 审计事实）；「重命名」= 只加 title 列（run 记录不可变，快照名仍在）。
// 存储位 run_record.title/hidden（迁移 0113）+ 写面 PATCH /reports/{run_id}（execution 域
// report_update，perm=api:run:update）。无 api:run:update 时行内「移除」圆钮与 ⋯ 里的
// 重命名都不渲染。
// 勾选列照常存在，批量动作只有「导出所选」（2026-12-11 全站列表统一勾选）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Descriptions, Input, Modal, Select, Space, Switch, Table, Tag, Tooltip, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ChartOutlined, DeleteOutlined, ReloadOutlined } from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import { rowSelBatch } from "../ui/batchMenu";
import { SELECT_COL_WIDTH, useRowSelect } from "../ui/useRowSelect";
import { exportRowsCsv } from "../shared/batchRun";
import ListPanel from "../ui/ListPanel";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import type { RowActionItem, RowOperatorItem } from "../ui/RowActions";
import DrawerShell from "../ui/DrawerShell";
import ShareButton from "../ui/ShareButton";
import { FilterBar } from "../ui/Toolbar";
import PermEmpty from "../components/PermEmpty";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import { useNavigate, useSearchParams } from "react-router-dom";
import { uiReportApi, type UiReportDetail, type UiReportItem, type UiReportStep } from "../api/uiReport";
import { sceneApi } from "../api/scene";
import { downloadBlob } from "../api/ImportWizard";
// P1-5 写面走报告中心的跨域端点（PATCH /reports/{run_id}，execution 域）：重命名/移除是
// **所有** run_record 的统一动作，不是 UI 专属，所以这一页借 reportApi.update 而不是另开一条。
import { reportApi } from "../api/report";
import { fmtTime, parseUtc } from "../shared/timefmt";
import { fmtDuration, NO_DATA } from "../shared/numfmt";
import { fetchArtifactBlob } from "../shared/artifactSrc";
import { FailureKindCell } from "../shared/failureKindCell";
import { cmdLabel } from "../ui/debugRows";
import { ListPager } from "../shared/listPagination";
import { useServerList } from "../shared/useServerList";
import { ColumnSettingsPopover, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, columnsScrollX, type ColumnChoice } from "../shared/listFilters";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import { bindReportColumns } from "../ui/reportColumns";
import type { ReportColumnKey, ReportColumnRow } from "../ui/reportColumns";
import { SELECTABLE_TRIGGERS, STATUSES, STEP_STATUSES, TRIGGERS, vocabMeta } from "../shared/runVocab";
import { SUBJECT_TYPES } from "../shared/runVocab";
import { subjectHref, type SubjectType } from "../shared/subjectRoute";
import { PassRing } from "./reports";

/** 本页报告的对象类型是**测出来的常量**，不是推断：UI 报告的列表与详情两端点都硬过
 *  `RunRecord.subject_type == "ui_case"`（backend/app/modules/ui_test/report_services.py:119
 *  与 :184），所以出参里没有 subject_type 可读——它永远是这一个值。写在这里而不是
 *  就地写字面量，是为了让 L-1 的两条链接（抽屉里的对象名、下面的用例列）共用一个词。 */
const UI_CASE: SubjectType = "ui_case";

/** 近 N 天的 since（UTC ISO，后端 _parse_iso 认 naive=UTC 口径，R62）——与 reports.tsx:195
 *  同一把尺的逐字同款；抽出共享件是另一刀的事，本页先不私改别人。 */
function daysAgoIso(days: number): string {
  const d = new Date(Date.now() - days * 86400_000);
  return d.toISOString().replace("Z", "").replace(/:\d{2}\.\d{3}$/, "");
}

// 首屏可见列含操作列 ≤ 8（交互规范 §7）：D707 三档真浏览器实测后默认 6 根数据列 + 勾选 + 操作。
// 「耗时」默认收起（§7 同源裁定：通过率环已把「这次跑得怎么样」说完，毫秒数是第二眼）；
// D707 起「环境」也默认收起：默认可见 9 列在 1680 就破 ≤8，1280 还横向溢 82px。
// F-7 接线：这七列的列名与顺序由 `ui/reportColumns.tsx` 给（名称/触发方式/结果/通过率/耗时/
// 开始时间）—— 触发方式与结果的相对次序因此与今天对调（模板的 ORDER 才是四站统一的列序）。
// 列设置面板的 label 跟着列头改：面板写「用例」而表头写「名称」就是同一张表两套叫法。
const COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "名称" },
  // D1081：列序对齐 MeterSphere 2.10 UI 测试→测试报告表头：名称 / 报告类型 / 创建人 /
  // 创建时间 / 结束时间 / 触发方式 / 状态 / 操作（+全选）。「报告类型」与接口报告
  // D1051 同批：MS 首屏第二根具名列就是它，本站不再默认收起；为守首屏 ≤8
  // （6 数据列 + 勾选 + 操作），把上一轮默认可见的「开始时间」168 收回列设置
  //（MS 的 UI 报告没有「开始时间」列，只有创建时间 / 结束时间）。
  { key: "reportType", label: "报告类型" },
  { key: "creator", label: "创建人" },
  // D834：MS 的「创建时间」「结束时间」两列，默认收起，列设置里可勾回。
  { key: "created", label: "创建时间", defaultHidden: true },
  { key: "finish", label: "结束时间", defaultHidden: true },
  { key: "trigger", label: "触发方式" },
  { key: "status", label: "状态" },
  { key: "pass", label: "通过率" },
  { key: "elapsed", label: "耗时", defaultHidden: true },
  { key: "env", label: "环境", defaultHidden: true },
  // D834：模板 time 槽喂 started_at、列头「开始时间」；D1081 起默认收起（MS 无此列）。
  { key: "time", label: "开始时间", defaultHidden: true },
];
const COL_KEYS = COL_CHOICES.map((c) => c.key);

/** D1081：整表列序（含本页自备列与 ops）——与 COL_CHOICES 同一份名单，对齐 MS UI 报告
 *  表头 名称→报告类型→创建人→创建时间→结束时间→触发方式→状态→…→操作。手法同 reports.tsx
 *  D822 的 REPORT_COL_ORDER：模板列先拼、再按名单 sort，模板自己的 ORDER 只管模板列之间
 *  的相对次序。未列入名单的列（理论上没有）indexOf=-1 排到最后，不丢列。 */
const REPORT_COL_ORDER = [...COL_KEYS, "ops"];

/** 后端行 → 模板的八个槽。只搬字段、不做算术（`ui/reportColumns.tsx:19-20`）。
 *  时间格喂 started_at，所以模板列头是「开始时间」；D834 起列表响应另带
 *  created_at / finished_at，由本页补的「创建时间」「结束时间」两列直接读行，
 *  不与这个槽互相顶替。
 *  `name` 取 title ?? subject_name（P1-5 裁定 A）：重命名过的报告读 title，从未重命名的
 *  回落 subject_name——它是**执行时快照**（§14），用例删了这个名字照样读得出，所以既不标
 *  「已删除」也不留空。title 缺省（存储位 0113 未落/该行未改名）时 === null，?? 自然回落，
 *  不编造；模板那格直接画 row.name，没有兜底分支，正合这个事实。 */
function reportSlot(r: UiReportItem): ReportColumnRow {
  return {
    id: r.id,
    name: r.title ?? r.subject_name,
    status: r.status,
    trigger: r.trigger,
    elapsedMs: r.elapsed_ms,
    createdAt: r.started_at,
    passRate: r.pass_rate,
  };
}

/** 模板列 → 后端字段名，只为「导出所选」而存在：`shared/batchRun.ts:60-63` 只收有 dataIndex
 *  的列（模板列没有 dataIndex，不补这一手 CSV 会静默少掉这六列，界面上一切正常）。
 *  今天这七列各写各的 dataIndex，接线后由这张表代写 —— 对应关系与上面 reportSlot 同源。 */
const EXPORT_DATA_INDEX: Partial<Record<ReportColumnKey, string>> = {
  name: "subject_name",
  // D722 新列「报告类型」取自行上的 subject_type（ui_case / ui_scenario）。
  reportType: "subject_type",
  trigger: "trigger",
  status: "status",
  pass: "pass_rate",
  elapsed: "elapsed_ms",
  time: "started_at",
};

/** 名称列柔性地板 220：沿用 perfReports 对同类「名称/链接」单元格的实测口径（PERF_NAME_FLOOR
 *  同源同型内容同一把尺）。**D707 实测后的账**：默认可见定宽列 触发 96 + 结果 104 + 通过率 92
 *  + 执行人 104 + 开始时间 168 + 操作 150 = 714，+ 勾选列 72 + 地板 220 = 1006
 *  （「耗时」92 与「环境」104 默认收起，不计入；勾回时 columnsScrollX 自己加回去）。
 *  真浏览器三档实测：1680/1440 首屏 8 列、零溢出，1280 容器 1028 ≥ 1006 零溢出。 */
const NAME_FLOOR = 220;

// D722：模板 `ui` 站 AXES.reportType=false（reportColumns.tsx:163），不产出「报告类型」列；
// 本页在页内就地补列（不动模板，模板的轴判据是四站共用的一份）。取值只能看行的 subject_type
// （列表出参没有 report_type 全名），所以用共享词表 SUBJECT_TYPES 翻译；查不到原样出码，不编。
// D1081：MS UI 报告首屏第二根具名列就是它 —— 默认可见（同接口报告 D1051 的判决）。
const REPORT_TYPE_COLUMN: ColumnsType<UiReportItem>[number] & { defaultHidden?: boolean } = {
  title: "报告类型", key: "reportType", dataIndex: "subject_type", width: 96,
  render: (v: string | undefined) => {
    const label = v ? SUBJECT_TYPES[v]?.label : undefined;
    return <span data-testid="ui-report-col-reportType">{label ?? (v ?? "—")}</span>;
  },
};
// D834：MS 的「创建时间」「结束时间」两列。UI 报告列表出参 UiReportItemOut 本轮已补
// created_at / finished_at（ui_test/report_schemas.py:74-77，report_list 原样透传）→
// 两格直接读后端字段；null 走 NO_DATA，不拿 started_at + elapsed_ms 现算。
// 两列默认收起（首屏 ≤8 列保持），列设置里可勾回。
const CREATED_COLUMN: ColumnsType<UiReportItem>[number] & { defaultHidden?: boolean } = {
  title: "创建时间", key: "created", dataIndex: "created_at", width: 168, defaultHidden: true,
  render: (v: string | null) => (
    <Typography.Text className="tp-text-sm" data-testid="ui-report-col-created">
      {fmtTime(v) ?? NO_DATA}
    </Typography.Text>) ,
};
const FINISH_COLUMN: ColumnsType<UiReportItem>[number] & { defaultHidden?: boolean } = {
  title: "结束时间", key: "finish", dataIndex: "finished_at", width: 168, defaultHidden: true,
  render: (v: string | null) => (
    <Typography.Text className="tp-text-sm" data-testid="ui-report-col-finish">
      {fmtTime(v) ?? NO_DATA}
    </Typography.Text>) ,
};

/** 制品取字节的三态（reportDetail.tsx 同纪律）：没取到 ≠ 取到了，不许装绿图/碎图标。 */
type BlobLoad = { kind: "loading" } | { kind: "ok"; url: string } | { kind: "error"; message: string };

/** SCREENSHOT 制品：带鉴权 fetch → objectURL → <img>（R107：裸 href 不带 token 会 401）。
 *  下载端点是执行域统一入口（GET /artifacts/{run_id}/{name}，perm api:run:read），
 *  与本页 ui:report:read 不同位——缺 api:run:read 的读者看到的就是取不到的如实报错。 */
function ArtifactShot({ runId, pid, name }: { runId: string; pid: string; name: string }) {
  const [st, setSt] = useState<BlobLoad>({ kind: "loading" });
  const urlRef = useRef<string | null>(null);
  useEffect(() => {
    let dead = false;
    setSt({ kind: "loading" });
    fetchArtifactBlob(runId, name, { projectId: pid, silent: true })
      .then((url) => {
        if (dead) { URL.revokeObjectURL(url); return; }
        urlRef.current = url;
        setSt({ kind: "ok", url });
      })
      .catch((e: unknown) => {
        if (!dead) setSt({ kind: "error", message: (e as Error)?.message ?? "截图取不到" });
      });
    return () => {
      dead = true;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    };
  }, [runId, pid, name]);
  if (st.kind === "loading") {
    return <Typography.Text className="tp-text-sm" type="secondary">截图加载中…</Typography.Text>;
  }
  if (st.kind === "error") {
    return <Alert type="warning" showIcon message="截图取不到" description={st.message} />;
  }
  return (
    <img src={st.url} alt={"截图 " + name} style={{ maxWidth: "100%", borderRadius: "var(--tp-radius-sm)" }} />
  );
}

/** 详情抽屉：概要 + 命令步明细（R102 一命令一行，序由后端按快照回放）+ 制品引用。
 *  数据只在打开时取一次（destroyOnHidden 每次都是新状态），失败可重试。
 *  `perms` 由调用方传进来而不是在这里现取：只有「对象名要不要画成链接」用得到它
 *  （L-1），单测要换权限位时直接递一份数组即可，不必再包一层 store。 */
/** 步骤级原始快照（命令参数 / 日志 / 断言明细）：展开行里的只读明细。
 *  R108 断言行形状 {type,passed,expected,actual,error,path}；老行 assertions 可能是
 *  任意 JSON（含 [{ok:false}]）——查不到专门字段就 JSON 原样列，不丢信息。 */
function stepHasDetail(s: UiReportStep): boolean {
  return (s.command != null) || (Array.isArray(s.logs) && s.logs.length > 0)
    || (Array.isArray(s.assertions) && s.assertions.length > 0);
}

function StepDetail({ step, testKey }: { step: UiReportStep; testKey: string }) {
  const logs = Array.isArray(step.logs) ? step.logs : null;
  const asserts = Array.isArray(step.assertions) ? step.assertions : null;
  return (
    <div data-testid={"ui-report-step-detail-" + testKey}
      style={{ padding: "4px 8px", display: "flex", flexDirection: "column", gap: 8 }}>
      <div>
        <Typography.Text strong className="tp-text-sm">命令参数快照</Typography.Text>
        {step.command != null ? (
          <pre data-testid={"ui-report-step-command-" + testKey} className="tp-text-xs"
            style={{ margin: "4px 0 0", whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
            {JSON.stringify(step.command, null, 2)}
          </pre>
        ) : (
          <div><Typography.Text type="secondary" className="tp-text-sm">
            该步骤没有留下命令参数快照（老数据或执行中断）
          </Typography.Text></div>
        )}
      </div>
      <div>
        <Typography.Text strong className="tp-text-sm">日志</Typography.Text>
        {logs && logs.length > 0 ? (
          <ul data-testid={"ui-report-step-logs-" + testKey} className="tp-text-sm"
            style={{ margin: "4px 0 0", paddingLeft: 18 }}>
            {logs.map((line, i) => <li key={i}>{String(line)}</li>)}
          </ul>
        ) : step.logs == null ? (
          <div><Typography.Text type="secondary" className="tp-text-sm">该步骤没有留下日志（老数据）</Typography.Text></div>
        ) : (
          <div><Typography.Text type="secondary" className="tp-text-sm">该步骤没有日志</Typography.Text></div>
        )}
      </div>
      <div>
        <Typography.Text strong className="tp-text-sm">断言明细</Typography.Text>
        {asserts && asserts.length > 0 ? (
          <ul data-testid={"ui-report-step-assertions-" + testKey} className="tp-text-sm"
            style={{ margin: "4px 0 0", paddingLeft: 18 }}>
            {asserts.map((a, i) => {
              if (a && typeof a === "object" && !Array.isArray(a)) {
                const o = a as Record<string, unknown>;
                const passed = o.passed ?? (typeof o.ok === "boolean" ? o.ok : null);
                const label = o.type != null ? String(o.type) : "断言";
                const bits: string[] = [];
                if (passed !== null) bits.push(passed ? "通过" : "未通过");
                if (o.path != null) bits.push("path=" + String(o.path));
                if (o.expected != null) bits.push("期望=" + JSON.stringify(o.expected));
                if (o.actual != null) bits.push("实际=" + JSON.stringify(o.actual));
                if (o.error != null) bits.push("错误=" + String(o.error));
                return <li key={i}>{label}{bits.length ? "：" + bits.join("，") : ""}</li>;
              }
              return <li key={i}>{String(a)}</li>;
            })}
          </ul>
        ) : step.assertions == null ? (
          <div><Typography.Text type="secondary" className="tp-text-sm">未记录断言明细（老数据）</Typography.Text></div>
        ) : (
          <div><Typography.Text type="secondary" className="tp-text-sm">零断言</Typography.Text></div>
        )}
      </div>
    </div>
  );
}

function ReportDrawer({ pid, runId, perms, onClose }: {
  pid: string; runId: string; perms: string[]; onClose: () => void;
}) {
  const [detail, setDetail] = useState<UiReportDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [nonce, setNonce] = useState(0);
  // D688：公开分享门票 = share:link:create（与 reportDetail.tsx:382 同一位）。无权限不渲染钮。
  const canShare = can(perms, "share:link:create");
  const canWrite = can(perms, "api:run:update");
  const canGetArtifact = can(perms, "api:run:read");
  // 报告总结（存入 ui_report_meta，迁移 0128）：独立编辑弹窗，不混在报告快照里。
  const [sumOpen, setSumOpen] = useState(false);
  const [sumDraft, setSumDraft] = useState("");
  const [sumBusy, setSumBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    let dead = false;
    setDetail(null); setFailed(false);
    uiReportApi.get(pid, runId)
      .then((d) => { if (!dead) setDetail(d); })
      .catch(() => { if (!dead) setFailed(true); });
    return () => { dead = true; };
  }, [pid, runId, nonce]);

  // D1056：同 D1054 口径——报告重命名后详情也要读 title，不然列表是 new、抽屉标题与分享
  // 弹窗仍是 subject_name 快照，改完名像没改。title 是纯展示叠加层（run_record 的
  // subject_name 快照仍逐字可追溯），空串/纯空白才回落快照名；用例链接那格是对象名，不动。
  const reportName = detail ? (detail.title?.trim() || detail.subject_name) : "报告详情";
  const subjectType = detail?.subject_type ?? UI_CASE;
  const isScenario = subjectType === "ui_scenario";
  const stopPerm = isScenario ? "ui:scenario:run" : "ui:case:run";
  const canStop = detail != null && (detail.status === "queued" || detail.status === "running")
    && can(perms, stopPerm);

  async function stopRun(): Promise<void> {
    if (!detail) return;
    setStopping(true);
    try {
      await sceneApi.cancelRun(detail.id, { project_id: pid });
      message.success("已请求停止（步骤边界生效）");
      setNonce((n) => n + 1);
    } catch { /* 已终态 409 等：client 已 toast */ }
    finally { setStopping(false); }
  }

  async function saveSummary(): Promise<void> {
    setSumBusy(true);
    try {
      const text = sumDraft.trim() ? sumDraft : null;
      const out = await uiReportApi.updateSummary(pid, runId, text);
      setDetail((d) => (d ? { ...d, summary: out.summary ?? null } : d));
      message.success(text === null ? "报告总结已清空" : "报告总结已保存");
      setSumOpen(false);
    } catch { /* 422 超限等 client 已 toast，弹窗留着 */ }
    finally { setSumBusy(false); }
  }

  /** 制品下载：走统一鉴权取字节端点（fetchArtifactBlob → objectURL），再触发浏览器下载。 */
  async function downloadArtifact(name: string): Promise<void> {
    try {
      const url = await fetchArtifactBlob(runId, name, { projectId: pid });
      const a = document.createElement("a");
      a.href = url;
      a.download = name.split("/").pop() ?? name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (e) {
      message.error("制品取不到：" + ((e as Error)?.message ?? "未知错误"));
    }
  }

  function exportReportJson(): void {
    if (!detail) return;
    const data = {
      id: detail.id, subject_id: detail.subject_id, subject_name: detail.subject_name,
      title: detail.title ?? null, subject_type: subjectType, trigger: detail.trigger,
      status: detail.status, error: detail.error, failure_kind: detail.failure_kind,
      env_name: detail.env_name, created_by_name: detail.created_by_name,
      started_at: detail.started_at, finished_at: detail.finished_at,
      elapsed_ms: detail.elapsed_ms, stats: detail.stats, pass_rate: detail.pass_rate,
      summary: detail.summary ?? null, steps: detail.steps, artifacts: detail.artifacts,
    };
    downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
      "ui-report-" + detail.id + ".json");
    message.success("已导出报告 JSON");
  }

  const stepCols: ColumnsType<UiReportDetail["steps"][number]> = [
    { title: "#", key: "idx", width: 44, render: (_, __, i) => i + 1 },
    { title: "命令", dataIndex: "kind", key: "kind", width: 120, render: (v: string) => (
      // C-2：这一列是**命令**词表（不是 ASSERT_TYPES，那八值和这两张命令表零交集），
      // 域由本页硬锁 ui_case —— 后端列表/详情两端点都过 subject_type == "ui_case"。
      // Tooltip 留原码：翻译是给人读的，排查时要能对着日志认出 `assert_text`。
      <Tooltip title={v}>
        <Typography.Text className="tp-text-sm">{cmdLabel(UI_CASE, v)}</Typography.Text>
      </Tooltip>) },
    { title: "状态", dataIndex: "status", key: "status", width: 96, render: (v: string) => {
        const m = vocabMeta(STEP_STATUSES, v);
        return <Tag color={m.color}>{m.label}</Tag>;
      } },
    { title: "耗时", dataIndex: "elapsed_ms", key: "elapsed", width: 90, align: "right",
      render: (v: number | null) => <Typography.Text className="tp-text-sm tp-num">{fmtDuration(v)}</Typography.Text> },
    // message null = detail 没记（老行/半截行）；assertions null = 没存，[] = 真·零断言。
    // 两态都如实画「-」，但「-」在口径上是「没记」，不是「没有断言失败」——零断言另有其形。
    { title: "信息", dataIndex: "message", key: "message", render: (v: string | null) => (
      v ? <Typography.Text className="tp-text-sm">{v}</Typography.Text>
        : <Typography.Text className="tp-text-sm" type="secondary">-</Typography.Text>) },
    { title: "断言", dataIndex: "assertions", key: "assertions", width: 76, align: "right", render: (v: unknown) => (
      <Typography.Text className="tp-text-sm tp-num">
        {Array.isArray(v) ? v.length + " 条" : "-"}
      </Typography.Text>) },
  ];

  return (
    <DrawerShell open destroyOnHidden title={reportName}
      onClose={onClose} data-testid="ui-report-drawer"
      footer={detail ? (
        <Space size={8}>
          {canStop && (
            <Button data-testid="ui-report-stop" danger loading={stopping}
              onClick={() => void stopRun()}>停止执行</Button>
          )}
          <Button data-testid="ui-report-export" onClick={exportReportJson}>导出报告 JSON</Button>
          {canShare && (
            /* D688：UI 报告的公开分享。targetType="ui_report"（后端 share 模块单列这一类，
               payload 带命令级明细，与本页 ReportDrawer 同口径）。无 share:link:create 不渲染。 */
            <ShareButton projectId={pid} targetType="ui_report" targetId={detail.id}
              title={reportName} />
          )}
        </Space>
      ) : undefined}>
      {failed && (
        <Alert type="error" showIcon message="报告详情没取到" description="可能是权限或网络问题"
          action={<Button size="small" onClick={() => setNonce((n) => n + 1)}>重试</Button>} />
      )}
      {!failed && !detail && <Typography.Text type="secondary">正在加载报告…</Typography.Text>}
      {detail && (<>
        <Descriptions size="small" column={2} style={{ marginBottom: "var(--tp-gap-md)" }}
          items={[
            { key: "status", label: "结果", children: (() => {
              const m = vocabMeta(STATUSES, detail.status);
              return <Tag color={m.color}>{m.label}</Tag>;
            })() },
            { key: "trigger", label: "触发", children: (() => {
              // 徽标查 TRIGGERS 全表（reports.tsx 同尺）：库里存了 webhook 就照实画，不降级成「?」
              const m = TRIGGERS[detail.trigger] ?? { icon: "?", label: detail.trigger, color: "default" as const };
              return <Tag color={m.color}>{m.icon + " " + m.label}</Tag>;
            })() },
            // §9.1「每个报告的数字有分母说明」：详情视图写明分母口径，句子与
            // reportDetail.tsx:729 逐字同一份（caliber 同源：ui_test/report_services
            // ._pass_rate = pass/(total−skip)，与 execution 同尺）。列表列（:277）保持裸环
            // ——§7.2 只在详情展开解释。null 不补这句：环画「-」已是「没分母」，
            // 再挂「跳步不计入分母」会把「没分母」演成「扣过跳步之后的某个数」。
            { key: "pass", label: "通过率", children: (<>
              <PassRing rate={detail.pass_rate} />
              {detail.pass_rate != null && (
                <Typography.Text type="secondary" className="tp-text-xs">（跳步不计入分母）</Typography.Text>)}
            </>) },
            { key: "elapsed", label: "耗时", children: fmtDuration(detail.elapsed_ms) },
            { key: "env", label: "环境", children: detail.env_name ?? "-" },
            { key: "creator", label: "执行人", children: detail.created_by_name ?? "-" },
            { key: "start", label: "开始时间", children: fmtTime(detail.started_at) ?? "-" },
            { key: "end", label: "结束时间", children: fmtTime(detail.finished_at) ?? "-" },
            // L-1：这一行是「这次跑的是哪条用例」的去处。放在详情里而不是列表行首，是因为
            // 行首那一格已经名花有主（用例列 = 打开本报告，与报告中心 reports.tsx:376 的
            // reports-row-link 同形、同口径），一格两链只会让人猜点了会去哪。
            // 无 ui:case:read 时**整条链不渲染**、退成纯文本（不是置灰：口径是无权限的入口
            // 不渲染）——用例详情页读的是 ui_case_get（perm=ui:case:read，
            // ui_test/case_services.py:522），这一位就是那条请求的门票。
            // 2026-12：报告页同时收 ui_case 与 ui_scenario；场景没有独立详情路由（场景页是
            // 列表+弹窗编辑器），如实退成纯文本，不编一个不存在的深链。
            { key: "case", label: isScenario ? "场景" : "用例", children: (() => {
              const href = isScenario ? null : subjectHref(UI_CASE, detail.subject_id);
              const readPerm = isScenario ? null : "ui:case:read";
              return href && readPerm && can(perms, readPerm)
                // "#" 前缀不是可选项：路由是 createHashRouter（app.tsx:4），少了 # 就是让浏览器
                // 去请求一个服务端根本没有的绝对路径（整页重载 + 404），站内跳转惯例
                // 全站写成 href={"#/…"}（ApiRelationsTab.tsx:80、uiCaseDetail.tsx:424 同形）。
                ? <Typography.Link data-testid="ui-report-case-link" href={"#" + href}>{detail.subject_name}</Typography.Link>
                : <Typography.Text>{detail.subject_name}</Typography.Text>;
            })() },
            // D422：failure_kind null = 未判定（含存量行）——口径收在 shared/failureVocab
            // 里（null → 「未分类」话术、词表外键 → 原码），此前这里 `?? "未分类"` 是手抄的
            // 第二份话术：后端加了新一档归因，这一格会照样画原码而别处画中文。
            // runs.tsx 早就用同一个 FailureKindCell（runs.tsx:386），本页补齐同一把尺。
            { key: "failure", label: "失败类型", children: <FailureKindCell value={detail.failure_kind} /> },
          ]} />
        {detail.error && (
          <Alert type="error" showIcon style={{ marginBottom: "var(--tp-gap-sm)" }}
            message="执行错误" description={detail.error} />
        )}
        {/* 报告总结（ui_report_meta）：可编辑（api:run:update），null = 没写过总结。 */}
        <div data-testid="ui-report-summary-block" style={{ marginBottom: "var(--tp-gap-md)" }}>
          <Space size={8} align="center" style={{ marginBottom: 4 }}>
            <Typography.Text strong>报告总结</Typography.Text>
            {canWrite && (
              <Button size="small" data-testid="ui-report-summary-edit"
                onClick={() => { setSumDraft(detail.summary ?? ""); setSumOpen(true); }}>
                {detail.summary ? "编辑总结" : "添加总结"}
              </Button>
            )}
          </Space>
          {detail.summary ? (
            <Typography.Paragraph data-testid="ui-report-summary"
              style={{ whiteSpace: "pre-wrap", marginBottom: 0 }}>{detail.summary}</Typography.Paragraph>
          ) : (
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="ui-report-summary-empty">
              这篇报告还没有总结
            </Typography.Text>
          )}
        </div>
        <Typography.Text strong>命令步骤</Typography.Text>
        {/* 老行没写步骤就是空列表——空表说明文字不许演成「0 步通过」（D10）。
            展开行给步骤级动作/日志/断言明细；无任何明细的老行不给展开把手。 */}
        <Table size="small" rowKey={(s) => s.step_key + "|" + s.kind} pagination={false}
          style={{ margin: "var(--tp-gap-xs) 0 var(--tp-gap-md)" }}
          columns={stepCols} dataSource={detail.steps}
          expandable={{
            rowExpandable: (s) => stepHasDetail(s),
            expandedRowRender: (s) => <StepDetail step={s} testKey={s.step_key} />,
          }}
          locale={{ emptyText: <Typography.Text type="secondary" className="tp-text-sm">
            这一轮没有留下命令级明细（老数据或执行中断）
          </Typography.Text> }} />
        <Typography.Text strong>制品</Typography.Text>
        <div style={{ marginTop: "var(--tp-gap-xs)" }}>
          {detail.artifacts.length === 0 && (
            <Typography.Text type="secondary" className="tp-text-sm">这一轮没有截图或其它制品</Typography.Text>
          )}
          {detail.artifacts.map((a) => {
            // name = ref 的 basename：统一下载端点按 {run_id}/{name} 寻址（reportDetail 同口径）
            const name = String(a.ref).split("/").pop() ?? a.ref;
            return (
              <div key={a.ref} style={{ marginTop: "var(--tp-gap-sm)" }} data-testid="ui-report-artifact">
                <Space size={6} wrap>
                  <Tag>{a.kind}</Tag>
                  <Typography.Text className="tp-mono tp-text-xs">{a.ref}</Typography.Text>
                  <Typography.Text type="secondary" className="tp-text-xs">
                    {a.bytes == null ? "-" : a.bytes + " B"}
                  </Typography.Text>
                  {canGetArtifact && (
                    <Button size="small" data-testid={"ui-report-artifact-download-" + name}
                      onClick={() => void downloadArtifact(name)}>
                      {a.kind === "SCREENSHOT" ? "下载截图" : "下载"}
                    </Button>
                  )}
                </Space>
                {a.kind === "SCREENSHOT" && (
                  <div style={{ marginTop: "var(--tp-gap-xs)" }}>
                    <ArtifactShot runId={detail.id} pid={pid} name={name} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </>)}
      <Modal open={sumOpen} title="编辑报告总结" centered
        okText="保存" cancelText="取消" confirmLoading={sumBusy}
        okButtonProps={{ "data-testid": "ui-report-summary-save" } as never}
        onOk={() => void saveSummary()} onCancel={() => setSumOpen(false)}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          总结存入独立报告元数据（不改执行快照）；最多 60000 字符，留空保存 = 清空总结。
        </Typography.Paragraph>
        <Input.TextArea rows={6} maxLength={60000} showCount value={sumDraft}
          data-testid="ui-report-summary-input"
          onChange={(e) => setSumDraft(e.target.value)} />
      </Modal>
    </DrawerShell>
  );
}

interface Filters {
  keyword: string; // 已提交的关键词（回车/点搜索才生效——逐键打后端是请求风暴）
  subjectType?: "ui_case" | "ui_scenario";
  status?: string;
  trigger?: string;
  includeDebug: boolean;
  days: number; // 7 / 30 / 0=不限（与报告中心同档位）
  // L-1 的水位线**不在这里**：时间窗住 URL（?since=），档位住 state，一根轴一个主人。
  // 理由与两处 pane 冻结实测见 UiReportsWorkbench 里 `batchSince` 上方的注释。
}
// D1381：默认不限时间。MeterSphere 的 UI 测试→测试报告（#/ui/report）首屏列的就是
// 全部历史报告（2026-12-27 实屏里 12-02 的老报告仍列出、没有时间预筛，也没有时间档控件）。
// D1082 已给 API 报告 / ADB 报告两个模块入口定了同一口径（defaultDays=0），uiReports 是
// 独立工作台、当时漏改：默认近 7 天会把 7 条真实存在的报告整批藏掉，首屏还显示
// 「还没有 UI 报告」—— 有数据却演成没有，正是 D417 判过的空态归因错。
const DEFAULT_FILTERS: Filters = { keyword: "", includeDebug: false, days: 0 };

/** 时间档位里代表「刚执行的那批」的保留值：它**只是界面档**，不进 state、永不上线
 *  （取数时由 URL 上的水位线取代它，见 fetchPage 的 q.batchSince 分支）。
 *  为什么要占一个档而不是让下拉照常显示 days：这一列控件唯一宣称的东西就是时间轴，
 *  它显示「近 7 天」而列表按 3 分钟前的水位线过滤，就是控件在替筛选说谎
 *  （同 uiCases.tsx:108 SUITE_UNFILED 的「保留字只做界面档、绝不当字面值上线」）。
 *  取 -1 而不是 0：0 已经是「不限时间」那一档的真实值，撞号就是两档同一个值。 */
const BATCH_DAYS = -1;

function UiReportsWorkbench() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canRead = can(perms, "ui:report:read");
  const nav = useNavigate();
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [f, setF] = useState<Filters>(DEFAULT_FILTERS);
  // 输入框的即时候选值与生效值分离：回车/按钮才进 query。
  const [kwInput, setKwInput] = useState("");
  const [detailId, setDetailId] = useState<string | null>(null);
  // hooks 不能挂在 !canRead 提前 return 之后，所以列偏好无条件挂。
  const [colPref, setColPref] = useColumnPrefs("ui_report", COL_KEYS);
  // D1720：断点改用共享报告的 useNarrowLayout（≤1200），不再用 useNarrowColumns（≤1439）。
  // 共享 reports.tsx 的窄档是 1200，本页原先 1439 就收「创建人」，1280 档白掉一列
  // （实测 1280 展开表体 1086，全列账 934 装得下）。宽档 1440 不变。
  const narrowCols = useNarrowLayout();
  // —— L-1：/ui/reports?since=<水位线> 的时间轴（套件回执「去看这批结果」递过来的）——
  // 分工是刻意的，一根轴只许有一个主人：**水位线住 URL、档位住 state**。
  // 为什么水位线不进 state：壳层每个页签渲染一份冻结在自己那份地址上的 pane
  // （layout/TabPanes.tsx:26 的 UNSAFE_LocationContext），pane 的 key 是 pathname 不含查询串
  // （shellTabsStore.ts:108 rememberPane），所以同一页换查询串**不会重挂载**、也不会新建页签。
  // 于是「首屏读一次进 state」在这里不成立：切走再切回来，界面按 state 说话、
  // 页签与地址按那份旧查询串说话，两处各说一套（这正是 G04 ①-b 在 /ui/cases 上
  // 用双向镜像 effect 治过的病，见 uiCases.tsx:174）。让 URL 当唯一出处，双向漂移就
  // 没有存身之处：改档位的那一刻就把参数摘掉，地址、控件、列表三处同一瞬间同步。
  const [sp, setSp] = useSearchParams();
  // 解析不出来的 since 当没有这个参数：URL 是谁都手得改的，拿它去撞后端的
  // 「时间筛选格式应为 ISO 8601」400 是把脏输入当合法请求；不筛也就不挂解释条
  // （没有任何筛选生效，就没有需要解释的东西）。
  const rawSince = sp.get("since");
  // 真正生效的时间尺。水位线在时它**取代**档位：档位控件因此显示「这批结果」那一档，
  // 否则下拉写着「近 7 天」而列表按 3 分钟前查 = 控件替筛选说谎。
  const batchSince = rawSince && parseUtc(rawSince) ? rawSince : null;
  /** 摘掉时间窗（换档位 / 点口径条的「清除」都走这一个出口）。 */
  function dropBatchWindow(): void {
    setSp((prev) => {
      if (!prev.has("since")) return prev; // 键不在就不导航：空 replace 会白刷一次 pane
      const next = new URLSearchParams(prev);
      next.delete("since");
      return next;
    }, { replace: true });
  }
  // 任一筛选变化必回第 1 页（listPagination 注释③的同一 hazard），写入口只有 patch 一个。
  // 换档位同时摘掉水位线：两把时间尺不许同时在手上，留着 since 就是「下拉写着你选的档位、
  // 实际按水位线查」，而那正是这条把手要治的病。
  const patch = (p: Partial<Filters>): void => {
    if (p.days !== undefined && p.days !== BATCH_DAYS) dropBatchWindow();
    setF((old) => ({ ...old, ...p })); setCurrent(1);
  };
  // 空态归因读的 must 是 load() 真拿去编 WHERE 的那几把尺（reports.tsx D417 裁定 A 同尺：
  // days=DEFAULT_FILTERS.days（D1381 起为 0=不限）= 默认口径、不算「被筛了」；水位线不是默认口径，算）。
  const isFiltered = !!f.keyword.trim() || !!f.subjectType || !!f.status || !!f.trigger || f.includeDebug
    || batchSince !== null || f.days !== DEFAULT_FILTERS.days;
  function clearAllFilters(): void {
    setF(DEFAULT_FILTERS); setKwInput(""); setCurrent(1); dropBatchWindow();
  }

  type Query = { pid: string; f: Filters; batchSince: string | null; current: number; pageSize: number };
  const query = useMemo<Query>(
    () => ({ pid, f, batchSince, current, pageSize }),
    [pid, f, batchSince, current, pageSize]);

  const fetchPage = useCallback(async (q: Query) => {
    const r = await uiReportApi.list({
      project_id: q.pid,
      size: q.pageSize,
      current: q.current,
      // 时间轴只许有一把尺：水位线优先，其次档位（两者在界面上互斥，这里仍写全序，
      // 免得哪天又能同时到手）。档位这条尺在**取数时**换算：daysAgoIso 吃 Date.now()，
      // 拿到 render 里去算会让 query 每次渲染换个新值，useServerList 就无限重取。
      ...(q.batchSince ? { since: q.batchSince } : q.f.days > 0 ? { since: daysAgoIso(q.f.days) } : {}),
      ...(q.f.keyword.trim() ? { keyword: q.f.keyword.trim() } : {}),
      ...(q.f.subjectType ? { subject_type: q.f.subjectType } : {}),
      ...(q.f.status ? { status: q.f.status } : {}),
      ...(q.f.trigger ? { trigger: q.f.trigger } : {}),
      // include_debug 只 true 才上线（reports.tsx 同形：qs 会把 false 也编码，传了就是第二套默认）
      ...(q.f.includeDebug ? { include_debug: true } : {}),
    });
    return { items: r.items, total: r.total ?? null };
  }, []);

  const { rows, total, loading, error, reload } = useServerList<UiReportItem, Query>({
    query,
    enabled: canRead,
    load: fetchPage,
    errorText: "UI 报告加载失败",
  });
  const failed = error !== null;
  // 勾选列全站统一（ui/useRowSelect.tsx）：报告「删除」是隐藏投影（裁定 A，记录永不删），
  // 批量动作只有导出所选。
  // 指纹要带上水位线：它换了就是换了一批行，留着勾选等于「导出所选」导出屏幕上
  // 根本没有的行（days 那把尺走 f，所以它已经在指纹里）。
  const sel = useRowSelect<UiReportItem>({
    rows, total, getId: (r) => r.id, testIdPrefix: "ui-report",
    resetKey: JSON.stringify([f, batchSince]),
  });

  // P1-5 裁定 D 两个动作，与报告中心（reports.tsx）同一份语义与同一个端点：重命名只加 title
  // （run_record 本体不可变），移除 = hidden=1 的隐藏投影（执行记录永不物理删，§14 审计事实）。
  // 两处都 await reload() 再关弹窗，避免「弹窗关了数据没来」。
  function renameReport(row: UiReportItem): void {
    let next = row.title ?? row.subject_name;
    Modal.confirm({
      centered: true,
      title: `重命名报告「${row.title ?? row.subject_name}」`,
      // maxLength=200 与后端 ReportUpdateIn.title 的 max_length 同尺，本地先拦一道。
      content: (
        <Input defaultValue={row.title ?? row.subject_name} maxLength={200}
          data-testid="ui-report-rename-input"
          onChange={(ev) => { next = ev.target.value; }} />
      ),
      okText: "保存", cancelText: "取消",
      okButtonProps: { "data-testid": "ui-report-rename-ok" } as never,
      onOk: async () => {
        try {
          await reportApi.update({ project_id: pid, run_id: row.id, title: next.trim() });
          message.success("报告已重命名");
          await reload();
        } catch {
          return Promise.reject(new Error("rename failed"));
        }
      },
    });
  }

  /** 停止执行中的报告（queued/running）：按 subject_type 选权限位，与后端
   *  scenario/services._RUN_CANCEL_PERM（ui_case→ui:case:run，ui_scenario→ui:scenario:run）同尺。 */
  function stopReport(row: UiReportItem): void {
    Modal.confirm({
      centered: true,
      title: `停止执行中的「${row.title ?? row.subject_name}」？`,
      content: "取消请求在步骤边界生效；已完成步骤的结果保留可读。",
      okText: "停止执行", cancelText: "取消",
      okButtonProps: { danger: true, "data-testid": "ui-report-stop-ok" } as never,
      onOk: async () => {
        try {
          await sceneApi.cancelRun(row.id, { project_id: pid });
          message.success("已请求停止（步骤边界生效）");
          await reload();
        } catch {
          return Promise.reject(new Error("stop failed"));
        }
      },
    });
  }

  /** 批量从列表移除（POST /ui-reports/batch-hide）：仍是 hidden 投影，不物理删（P1-5 裁定 D）。 */
  function batchHideReports(): void {
    const ids = rows.filter((r) => sel.selected.includes(r.id)).map((r) => r.id);
    if (!ids.length) return;
    Modal.confirm({
      centered: true,
      title: `从报告列表移除选中的 ${ids.length} 篇报告？`,
      content: "移除是列表隐藏（hidden 投影），执行记录本身仍保留（审计事实，不物理删除）。",
      okText: "移除", cancelText: "取消",
      okButtonProps: { danger: true, "data-testid": "ui-report-batch-hide-ok" } as never,
      onOk: async () => {
        try {
          const out = await uiReportApi.batchHide(pid, ids);
          message.success("已从列表移除 " + out.hidden + " 篇报告");
          sel.clear();
          await reload();
        } catch {
          return Promise.reject(new Error("batch hide failed"));
        }
      },
    });
  }

  function hideReport(row: UiReportItem): void {
    const shown = row.title ?? row.subject_name;
    Modal.confirm({
      centered: true,
      title: `从报告列表移除「${shown}」？`,
      // 裁定 D 的诚实口径：隐藏是投影，不是删除——说「彻底删除」就是对使用者撒谎。
      content: "报告将从列表移除，执行记录本身仍保留（审计事实，不物理删除）。",
      okText: "移除", cancelText: "取消",
      okButtonProps: { danger: true, "data-testid": "ui-report-hide-ok" } as never,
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

  const colsUnordered: Array<ColumnsType<UiReportItem>[number] & { defaultHidden?: boolean }> = [
    // F-7：模板出六列（名称 / 触发方式 / 结果 / 通过率 / 耗时 / 开始时间），本页留环境 + 执行人。
    // 这一站接线的两条实收益：**结果列从 <Tag> 换成模板的 StatusDot**（与中心站同控件，
    // 消掉「同一个结果两种控件」的分裂），以及**触发列从此带锚点**（旧 Tag 没有 data-testid）。
    // 列序随模板 ORDER：触发方式排在结果之前（旧页是结果在前）—— 四站相对次序一致才是这活的目的。
    ...bindReportColumns<UiReportItem>("ui", {
      statusMeta: STATUSES,
      // 环留下：同中心站，纯文本会把已上线的通过率环换掉（uiReports 的详情抽屉同样用 PassRing）。
      renderPass: (r) => <PassRing rate={r.pass_rate} />,
      // 名称格第二入口：整行可点（见下方 onRow），旧 <a> 也自带 onClick，保住。
      onNameClick: (r) => setDetailId(r.id),
      // 名称锚点保旧名 ui-report-row-link（本页与 e2e 的既有定位）；其余列落 ui-report-col-*。
      rowTestId: (key) => (key === "name" ? "ui-report-row-link" : "ui-report-col-" + key),
      // 2026-12-20：同报告中心对位 MeterSphere ApiReportList（width 150，操作列头「操作」）。
      // 详情常驻 primary 圆形（保留 ui-report-open），移除在 api:run:update 下常驻 danger 圆形
      //（保留 ui-report-hide-<id>，无权限不渲染）；重命名（ui-report-rename-<id>）与停止执行
      //（ui-report-stop-<id>，按 subject_type 判权）仍在 ⋯ 菜单。无任一项时 ⋯ 整块不出。
      actionsWidth: 150,
      actionsTitle: "操作",
      renderActions: (r) => {
        const st = r.subject_type ?? "ui_case";
        const canUpdateRow = can(perms, "api:run:update");
        const canStopRow = (r.status === "queued" || r.status === "running")
          && can(perms, st === "ui_scenario" ? "ui:scenario:run" : "ui:case:run");
        const ops: RowOperatorItem[] = [
          {
            key: "open", label: "详情", icon: <ChartOutlined />, tone: "primary" as const,
            testId: "ui-report-open", onClick: () => setDetailId(r.id),
          },
          ...(canUpdateRow ? [{
            key: "hide", label: "移除", icon: <DeleteOutlined />, tone: "danger" as const,
            testId: "ui-report-hide-" + r.id, onClick: () => hideReport(r),
          }] : []),
        ];
        const stopItems: RowActionItem[] = canStopRow ? [{
          key: "stop", label: "停止执行", testId: "ui-report-stop-" + r.id,
          onClick: () => stopReport(r),
        }] : [];
        const renameItems: RowActionItem[] = canUpdateRow ? [{
          key: "rename", label: "重命名", testId: "ui-report-rename-" + r.id,
          onClick: () => renameReport(r),
        }] : [];
        const items = [...stopItems, ...renameItems];
        return <RowActions testId="ui-reports-row-actions" operators={ops} items={items} />;
      },
    }, reportSlot).map((c) => ({
      ...c,
      // D722：列名对位 MS 的 UI 测试报告——「状态」。模板给 ui 站的默认标题是「结果」
      // （reportColumns.tsx:309），本页按 MS 列名覆盖；D834 起 time 槽保模板的「开始时间」
      // （它装的是 started_at），不再改叫「创建时间」。
      ...(c.key === "status" ? { title: "状态" } : {}),
      ...(EXPORT_DATA_INDEX[String(c.key) as ReportColumnKey]
        ? { dataIndex: EXPORT_DATA_INDEX[String(c.key) as ReportColumnKey] } : {}),
      // 耗时默认收起：模板返回全列、不替页面藏列（`ui/reportColumns.tsx:15-17`），
      // 收它在本页做；与 COL_CHOICES 的 defaultHidden 同一口径，两处必须一起改。
      // D1081：开始时间（模板 time 槽）同批改默认收起 —— applyColumnPrefs 无偏好时
      // 只认列上的 defaultHidden，所以这里与 COL_CHOICES 两处都要写。
      ...(c.key === "elapsed" || c.key === "time" ? { defaultHidden: true } : {}),
    })),
    // D722：报告类型不进模板（AXES.ui.reportType=false）；D1081 起与其它页内列一样由
    // 下面的 REPORT_COL_ORDER 排位，不再靠 flatMap 插位。
    REPORT_TYPE_COLUMN,
    // D707：环境也默认收起（默认 9 列 > 8、1280 溢 82）；列设置里仍可勾回。
    { title: "环境", dataIndex: "env_name", key: "env", width: 104, defaultHidden: true,
      render: (v: string | null) => v ?? "-" },
    { title: "创建人", dataIndex: "created_by_name", key: "creator", width: 104,
      render: (v: string | null) => v ?? "-" },
    // D834：创建时间 / 结束时间读后端 created_at / finished_at；两列默认收起。
    CREATED_COLUMN,
    FINISH_COLUMN,
  ];
  // D1081：整表列序 = REPORT_COL_ORDER（与 COL_CHOICES 同名单 + ops）。MS UI 报告表头
  // 名称→报告类型→创建人→创建时间→结束时间→触发方式→状态→…→操作；不再依赖
  // 「模板 ORDER + 追加列 + ops fixed:right 被 antd 挪到末尾」那种巧合的排列。
  const allCols = colsUnordered.slice().sort(
    (a, b) => REPORT_COL_ORDER.indexOf(String(a.key)) - REPORT_COL_ORDER.indexOf(String(b.key)));
  // D1081：默认可见集的定宽账（D1051 接口报告的同一把尺）——
  // 报告类型 96 + 创建人 104 + 触发 96 + 状态 104 + 通过率 92 + 操作 150 = 642，
  // + 勾选列 72 + 名称地板 220 = 934。1440 折叠 1352 / 展开 1246 都 ≥934（8 列）。
  // D1720：窄档从 ≤1439 改回共享报告的 ≤1200（useNarrowLayout）。1280 两态
  // （1192/1086）与 1440 一样摊全列（账 934）；≤1200 才收「创建人」104
  // （D788 先收这列，D835 的「开始时间」168 现在本来默认收起）：
  // 定宽 538 + 72 + 220 = 830 ⇒ 1024 折叠 936 过；1024 展开 830 与定宽合计**正好相等**
  // （实测若溢一像素就再收一列）。
  // 先收列、再 applyColumnPrefs：窄屏是布局判决（同 reports.tsx D813 的先例），不是偏好。
  const shownCols = narrowCols
    ? allCols.filter((c) => c.key !== "creator")
    : allCols;
  const cols: Array<ColumnsType<UiReportItem>[number] & { defaultHidden?: boolean }> = applyColumnPrefs(
    shownCols, colPref);

  if (!canRead) {
    return <PermEmpty error={new ApiErr("insufficient_permission", "缺少权限：ui:report:read", 403,
      { perm: "ui:report:read" })} projectName={project?.name ?? "当前项目"} context="UI 测试报告列表" />;
  }

  return (
    <div className="tp-fill tp-fill-body" data-testid="ui-reports-body">
      <ListPanel toolbar={(
        <>
          {failed && (
            <Alert type="warning" showIcon style={{ marginBottom: "var(--tp-gap-sm)" }}
              data-testid="ui-reports-failed" message="UI 报告没取到"
              description="可能是角色刚被改动或网络不通，点「刷新」重试" />
          )}
          {/* L-1 口径条：时间轴被换掉了，就必须在时间轴控件旁边交代是谁换的、换成什么尺，
              否则用户以为自己看的是「全部」——计划原文写「落到只含这批结果的列表」，
              **这句是过度承诺**：后端 since 绑的是 COALESCE(started_at, created_at) >= 水位线
              （ui_test/report_services.py:135），它圈住的是「这批 + 此后发生的任何执行」，
              物理上不可能是「只含这批」（run_record 没有 batch 列，G04 裁定 ledger §L31），
              所以这条按实测口径写，不照抄计划措辞。 */}
          {batchSince !== null && (
            <Alert type="info" showIcon style={{ marginBottom: "var(--tp-gap-sm)" }}
              data-testid="ui-reports-batch-window"
              message={"只列 " + (fmtTime(batchSince) ?? "—") + " 之后开始或排队的执行"}
              description="这个时间是从刚才那次套件执行接过来的（这批最早那条的入队时刻），此后别人的执行也会一起显示。点清除回到默认的「不限时间」。"
              action={(
                <Button size="small" data-testid="ui-reports-batch-window-clear"
                  onClick={() => patch({ days: DEFAULT_FILTERS.days })}>清除</Button>
              )} />
          )}
          <FilterBar actions={(
            <>
              <ColumnSettingsPopover allColumns={COL_CHOICES} pref={colPref} onChange={setColPref} />
              <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
                data-testid="ui-reports-refresh" loading={loading} onClick={() => void reload()} /></Tooltip>
            </>
          )}>
            <Input.Search allowClear placeholder="用例名称" style={{ width: 200 }}
              data-testid="ui-reports-filter-keyword" value={kwInput}
              onChange={(e) => { setKwInput(e.target.value); if (!e.target.value && f.keyword) patch({ keyword: "" }); }}
              onSearch={(v) => patch({ keyword: v })} />
            <Select data-testid="ui-reports-filter-subject-type" style={{ width: 120 }} allowClear placeholder="类型"
              value={f.subjectType} onChange={(v) => patch({ subjectType: v })}
              options={[{ value: "ui_case", label: "用例" }, { value: "ui_scenario", label: "场景" }]} />
            <Select data-testid="ui-reports-filter-status" style={{ width: 128 }} allowClear placeholder="结果"
              value={f.status} onChange={(v) => patch({ status: v })}
              options={Object.entries(STATUSES).map(([k, v]) => ({ value: k, label: v.label }))} />
            <Select data-testid="ui-reports-filter-trigger" style={{ width: 128 }} allowClear placeholder="触发"
              value={f.trigger} onChange={(v) => patch({ trigger: v })}
              // reserved（webhook）不进筛选：点了必是空表 = 假门（runVocab 裁定，reports.tsx 同尺）
              options={Object.entries(SELECTABLE_TRIGGERS).map(([k, v]) => ({ value: k, label: v.icon + " " + v.label }))} />
            <Select data-testid="ui-reports-filter-days" style={{ width: 128 }}
              // 有水位线时控件显示「这批结果」这一档：时间轴归它管，days 那三档说的话
              // 此刻不作数（显示「近 7 天」而实际按水位线查 = 控件替筛选说谎）。
              value={batchSince !== null ? BATCH_DAYS : f.days}
              onChange={(v) => patch({ days: v })}
              // 「这批结果」那一档**只在有水位线时存在**：水位线一旦被换掉就取不回来了
              // （没有别的地方还存着它），留着这一档就是让人能选出一个没有尺对应的档名。
              options={[
                ...(batchSince !== null ? [{ value: BATCH_DAYS, label: "这批结果" }] : []),
                { value: 7, label: "近 7 天" }, { value: 30, label: "近 30 天" }, { value: 0, label: "不限时间" },
              ]} />
            <Space size={6}>
              <Switch data-testid="ui-reports-include-debug" size="small" checked={f.includeDebug}
                onChange={(v) => patch({ includeDebug: v })} />
              <Typography.Text className="tp-text-sm">含调试</Typography.Text>
            </Space>
          </FilterBar>
        </>
      )}>
        {/* 批量入口已收进行首竖排 ⋮ 的菜单（2026-12-11）：见 AdminTable 的 batchMenu。 */}
        <AdminTable<UiReportItem>
          rowKey="id" loading={loading} columns={cols} dataSource={rows}
          batchMenu={rowSelBatch(sel.bulk, [
            {
              key: "export", label: "导出所选", testId: "ui-report-batch-export",
              onClick: () => exportRowsCsv(rows.filter((r) => sel.selected.includes(r.id)), cols, "UI 报告"),
            },
            ...(can(perms, "api:run:update") ? [{
              key: "hide", label: "批量移除", danger: true, testId: "ui-report-batch-hide",
              onClick: batchHideReports,
            }] : []),
          ], "ui-report-batch-bar")}
          rowSelection={sel.rowSelection}
          pagination={false} scroll={{ x: columnsScrollX(cols, SELECT_COL_WIDTH, NAME_FLOOR) }}
          onRow={(r) => ({
            "data-testid": "ui-reports-row",
            style: { cursor: "pointer" },
            onClick: () => setDetailId(r.id),
          } as React.HTMLAttributes<HTMLTableRowElement>)}
          locale={{ emptyText: failed ? (
            // 三态各有各的语气（§6.5）：取不到 ≠ 没有。
            <EmptyState variant="error" title="暂时取不到 UI 报告" />
          ) : isFiltered ? (
            <EmptyState variant="filtered" title="当前筛选下没有匹配的报告"
              primary={<Button size="small" data-testid="ui-reports-empty-clear"
                onClick={clearAllFilters}>清除筛选</Button>} />
          ) : (
            // 「调试运行默认不显示」是首次为空的真实口径（默认视图确实不含 debug，Review Focus 11）。
            <EmptyState variant="first" title="还没有 UI 报告"
              desc="跑一次 UI 用例就有了（默认视图不含调试运行，可在筛选里打开「含调试」）。"
              primary={can(perms, "ui:case:run") ? (
                <Button size="small" type="primary" data-testid="ui-reports-run-case"
                  onClick={() => nav("/ui/cases")}>去执行一次 UI 用例</Button>
              ) : undefined} />
          ) }}
          cardFooter={(total === null ? undefined : (
            // 页码住卡底（同 reports.tsx）；total 缺键时 ListPager 不渲染，壳也一起撤。
            <div className="tp-cardfoot--center">
              <ListPager current={current} pageSize={pageSize} total={total}
                onPage={setCurrent} onPageSize={setPageSize} />
            </div>
          ))}
        />
      </ListPanel>
      {detailId && <ReportDrawer pid={pid} runId={detailId} perms={perms}
        onClose={() => setDetailId(null)} />}
    </div>
  );
}

export default function UiReportsPage() {
  return (
    <div data-testid="page-ui-reports" className="tp-fill-stack">
      <PageHead title="UI 测试报告"
        desc="UI 用例执行结果的报告归档；调试运行默认不入榜，在筛选里可打开「含调试」。" />
      <ProjectGate><UiReportsWorkbench /></ProjectGate>
    </div>
  );
}
