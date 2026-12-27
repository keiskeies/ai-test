// 计划报告详情页（D183 步 6c，从计划详情「计划报告」区块下钻；后端 app/modules/testplan/ 为准）。
//
// 本页五条命门口径（写错就是假门/谎数，逐条对后端）：
// ① 数字只进不出：两个率 / 六个计数**全部从 GET /plan-reports/{id} 的头直读直画**，
//    明细行从 GET /plan-reports/{id}/items 直读——页面一条除法都不做（判据 2 到前端的形状）。
//    PassRing 内部算一次百分数是唯一的展示换算；外层外壳只挂 data-rate 后端原值
//    （6b 状态卡的 V1 变异教训：外壳再 round 一遍，测试就钉在副本上，变异照绿）。
// ② 报告 = 生成时刻的定格快照：status 是生成时 _plan_display 的**快照列**（此后归档/新 run
//    都不动它），两率与 not_executed 是后端读时从存量计数派生的纯函数（_report_out，口径逐字
//    = PlanStatusOut：分母恒为 total，空报告 0.0 不是 1.0）。本页**绝不**去问「现在怎么样」
//    （那是 GET /plans/{id}/status 的职责，跨页 join = 把快照页演成实时页，步 4/5 变异点名要杀）。
// ③ 「执行中」不在 LINK_RESULTS 词表里，明细的 result 对没跑过的行恒是 none（生成路径抄的就是
//    当时现算的结论）——渲染顺序 executing 优先：{executed:false, executing:true} 画「执行中」，
//    **不画「未执行」**；executed 与 executing 同真两个 Tag 并排（口径逐字 = planDetail.tsx ③）。
// ④ env_id 为空 = 生成时刻关联行没覆盖环境，执行时沿用对象默认（副本抄的是当时的值，
//    此后改绑不动这里）——把空说成「无环境」是说错（ENV_INHERIT 口径同 6b）。
// ⑤ 权限位：读门 testplan:report:read——无 :read **不发一条请求**（门在 effect 上）；撞 403
//    走 PermEmpty（位名只认后端原话）；404/410（不存在/别项目，_report 同码同文案）把后端
//    原话逐字上屏、不 closable、**不摆重试**（不存在不是暂时）；transient 非 closable + 重试。
//    删除走 **:delete**（testplan:report:delete），缺位不渲染（不是禁用）。
// ⑥ 明细分页 = 页码制（current/size，size 后端夹 1..200，默认 50 = PlanReportItemListIn 的默认）；
//    请求永远不带 cursor（plan_report_item_list 的裁决，schemas.PlanReportItemListIn）。
//    loadItems 读 current/pageSize 并把它们放进依赖、自己绝不写（D127 回路守卫）。
// ⑦ 删除是物理删、不可恢复：确认文案只说后端答过的事实（plan_report_delete 现核——报告头与
//    该报告的明细行同事务删、级联只按 report_id、别的报告的明细不动），不编别的细节；
//    删成功直接导航回所属计划详情页，**不留在原地画一行「已删除」**（那是假状态）。
// ⑧ D230 导出：GET /plan-reports/{id}/export 返回 {filename, media_type, content}，
//    content 是后端渲染好的**快照 HTML**（读的还是报告行与明细副本，零现算零 join）。
//    页面只做 Blob 落地（downloadBlob），不拼内容、不补数、不换算率——导出文件里的
//    每个数与页面上的每个数同源（同一份 PlanReportOut）。按钮由本页读门兜着，不另设位。
// ⑨ G03 报告总结：summary 是报告行里唯一不在快照冻结族的列（NULL「没写过」/ ""
//    「写过又清空」/ 非空串原文，三态不许折叠）。写门 testplan:report:update（裁定 L4），
//    缺位编辑器不渲染。编辑件与预览页共用 summaryTab 导出的 ReportSummaryBlock——
//    三态文案与 PATCH 形状只有一份真相。保存成功后用 PATCH 回包写回本地 report
//    （summary + updated_at），不重走 GET（裁定 5：回包就是新事实，再取一次是第二真相）。
// ⑩ S-2 / D683「哪一次执行」：明细行的 dispatch_run_id 是后端从**投递当天的队列行**抄下来的
//    观察事实（这条关联由哪条 run 跑出来的），不是「最近一次 run」那种要先定选择规则才有的
//    指针——所以这一格有资格被画出来、也有资格被点走。null 有两种真话（这份报告没为这条关联
//    派发执行 / 这条关联根本没被派发），后端在详情头上没给区分位，页面就**不猜是哪一种**，
//    统一画「—」并说清这列记的是什么。跳的是报告中心那条 run（#/reports/:id，与 defects.tsx
//    的现场报告入口同一个 reportHashUrl），新页签：人正看着这份报告，别把人带走。
// 契约（nav.spec 将来钉）：根节点 data-testid="page-plan-report-detail" + PageHead 标题「计划报告详情」。
import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Alert, Button, Card, Checkbox, Descriptions, Space, Table, Tag, Tooltip, Typography, message, Modal } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ReloadOutlined } from "../ui/icons";
import ProjectGate from "../layout/ProjectGate";
import DetailPage from "../ui/DetailPage";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import PermEmpty from "../components/PermEmpty";
import {
  planApi, type PlanReportBreakdownRow, type PlanReportItemOut, type PlanReportOut,
} from "../api/plan";
import { downloadBlob } from "../api/ImportWizard";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import { reportHashUrl } from "../shared/defectDraft";
import { LINK_RESULTS, SUBJECT_TYPES, vocabMeta } from "../shared/runVocab";
import { ratePct } from "../shared/passRate"; // 同源理由见 planDetail.tsx 同处注释
import { planDisplayMeta } from "./plans";
import { PassRing } from "./reports";
import { ReportSummaryBlock } from "./planDetail/summaryTab";
import ShareButton from "../ui/ShareButton";
import { tpv } from "../theme";
import { SkeletonDetail } from "../ui/Skeleton";

// PlanReportOut 与 PlanReportItemOut 都用 api/plan 的加宽版（前者含 D325 的 fake_error 真字段，
// 后者含 S-2 / D683 的 dispatch_run_id）——本页口径 ① 要求「每个数与页面上的每个数同源」，
// 类型也同源一份，不在这里手写第二份契约（api/plan.ts:92 就是这条规矩的出处）。

/** 名单外的 id 截断显示（宁可生码，不留白、不编名——schedules.tsx / planDetail.tsx 同款）。 */
function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) + "…" : id;
}

/** 后端/网络原话直出块（planDetail.tsx EchoBlock 同款：原话是证据，不许翻译）。 */
function EchoBlock({ text, testid }: { text: string; testid?: string }) {
  return (
    <pre data-testid={testid} style={{ whiteSpace: "pre-wrap", wordBreak: "break-all",
      background: tpv.bg.layout, padding: 12, borderRadius: "var(--tp-radius-lg)", margin: 0 }}>{text}</pre>
  );
}

/** 「沿用对象默认」的人话：env_id 为空 ≠「无环境」（口径 ④）。 */
const ENV_INHERIT = "沿用对象默认";

/** 「本次执行」为「—」时的那句话（口径 ⑩）。刻意只说这列记的是什么 + 明确挡掉那个
 *  最容易犯的误读（「—」≠ 这个对象没跑过），**不挑**是「这份报告没派发」还是
 *  「这一行记下得比这列更早」——后端在明细上没给区分位，页面猜哪一种都是编。 */
const NO_DISPATCH_RUN = "这一格记的是这份报告为这条关联派发的那次执行。"
  + "画「—」只说明这一行没记下派发来的执行，不代表这个对象从没跑过。";

/** R-6「资源池」空态的那句话（设计 §5 第 8 条）。仿 NO_DISPATCH_RUN 的结构：刻意只说
 *  这格记的是什么 + 明确挡掉那个最容易犯的误读（「—」≠「当时不存在资源池」）。
 *  **不许挑原因**：`resource_pool_name` 为 null 有两种真话（这份报告没绑池 / 它是
 *  「事后快照」那一类 —— run_info 整列 NULL），后端 PlanReportOut 在详情头上**没有报告
 *  种类判别位**，页面猜哪一种都是编（与 NO_DISPATCH_RUN 的「没给区分位就不猜」同源口径）。 */
const NO_POOL = "这一格记的是这份报告生成时快照里的资源池名。"
  + "画「—」只说明这份报告没记下资源池，不代表当时没有资源池。";

// ── 明细结论单元（口径 ③ 的渲染落点） ────────────────────────────────────────

function ItemResultCell({ it }: { it: PlanReportItemOut }) {
  const res = vocabMeta(LINK_RESULTS, it.result);
  return (
    // 外层用原生 span：data-* 要落在测试能押的节点上，antd 组件不保证转发未知 prop
    // （PassRing / planDetail.tsx 的同款教训）。
    <span data-testid={"plan-report-item-result-" + it.id}
      data-result={it.result} data-executing={String(it.executing)}
      style={{ display: "inline-flex", gap: 4 }}>
      {it.executing && <Tag color="processing" data-testid="plan-report-item-executing">执行中</Tag>}
      {/* executing 时结论 Tag 不独自代表「跑没跑过」；executed=false 且正在跑时 none 那条
          谎（「未执行」）根本不画——口径 ③。 */}
      {(!it.executing || it.executed) && <Tag color={res.color}>{res.label}</Tag>}
    </span>
  );
}

// ── 0135：报告内容分区（六段开关 + 左侧目录 + 分组分析）────────────────────────
// 键序与后端 testplan/services.PLAN_REPORT_COMPONENTS 逐字同源（overview/summary/
// functional/api/ui/perf）。存量报告 components 为 NULL 时后端回落全开 ⇒ 前端默认全开。
type ReportSectionKey = "overview" | "summary" | "functional" | "api" | "ui" | "perf";
const REPORT_SECTIONS: Array<{ key: ReportSectionKey; label: string; subjects: string[] }> = [
  { key: "overview", label: "概览", subjects: [] },
  { key: "summary", label: "报告总结", subjects: [] },
  // D1360：四个统计分析分区的标题对齐 MS 报告详情的分区词表（「功能用例统计分析」…）。
  // 接口分区覆盖接口用例 + 场景用例；UI 分区覆盖 UI 用例 + ADB 用例（本仓 subject_type 词表）。
  { key: "functional", label: "功能用例统计分析", subjects: ["functional_case"] },
  { key: "api", label: "接口用例统计分析", subjects: ["api_case", "scenario"] },
  { key: "ui", label: "UI 用例统计分析", subjects: ["ui_case", "adb_case"] },
  { key: "perf", label: "性能用例统计分析", subjects: ["perf_case"] },
];
const DEFAULT_COMPONENTS: Record<ReportSectionKey, boolean> = {
  overview: true, summary: true, functional: true, api: true, ui: true, perf: true,
};

/**
 * D1072：目录跳到本页分区。原先是裸 <a href="#pr-sec-...">，可本站是 hash 路由
 * （app.tsx 的 createHashRouter）：点一下 location.hash 变成 #pr-sec-api，路由表里没有
 * 这条 → 被 catch-all 弹回首页（1440 真浏览器实测，点「接口/场景」后 url 落到 #/）。
 * 所以点击必须 preventDefault，改由这里按 id 找节点 scrollIntoView——地址留在报告详情。
 * jsdom 没实现 scrollIntoView（原型上没有，deepLink.ts:100 的教训），必须 ?. 调用；
 * 单测钉的是「找对了那个分区节点」，真实滚动距离只能在真浏览器量。
 */
function jumpToSection(anchorId: string): void {
  document.getElementById(anchorId)?.scrollIntoView?.({ block: "start" });
}

/** 快照分组计数（来自 /sections 的 breakdown；没有它时如实回落当前页明细并标注 scope）。 */
function breakdownOfRows(rows: PlanReportBreakdownRow[], subjects: string[]) {
  const byKey: Record<string, { result: string; executing: boolean; count: number }[]> = {};
  for (const st of subjects) byKey[st] = [];
  for (const r of rows) {
    if (!subjects.includes(r.subject_type)) continue;
    byKey[r.subject_type].push({ result: r.result, executing: r.executing, count: r.count });
  }
  return byKey;
}

function SectionBreakdown({ sectionKey, title, subjects, breakdown, pageItems, full }: {
  sectionKey: ReportSectionKey;
  title: string;
  subjects: string[];
  breakdown: PlanReportBreakdownRow[] | null;
  pageItems: PlanReportItemOut[];
  full: boolean;
}) {
  // 有快照 breakdown 用它（全量快照明细）；拿不到时只用当前页明细并明说「当前页」。
  const groups = breakdown
    ? breakdownOfRows(breakdown, subjects)
    : subjects.reduce<Record<string, { result: string; executing: boolean; count: number }[]>>(
        (acc, st) => {
          const m: Record<string, { executing: boolean; count: number }> = {};
          for (const it of pageItems) {
            if (it.subject_type !== st) continue;
            const k = it.executing ? "__exec__" : it.result;
            m[k] = { executing: it.executing, count: (m[k]?.count ?? 0) + 1 };
          }
          acc[st] = Object.entries(m).map(([result, v]) => ({
            result: result === "__exec__" ? "none" : result,
            executing: v.executing, count: v.count,
          }));
          return acc;
        }, {});
  const total = Object.values(groups).reduce((s, arr) => s + arr.reduce((x, r) => x + r.count, 0), 0);
  return (
    <Card size="small" id={"pr-sec-" + sectionKey} data-testid={"plan-report-section-" + sectionKey}
      title={title}
      extra={<Typography.Text type="secondary" className="tp-text-sm">
        {full ? "快照全量分组" : "按当前页明细分组（全量分组未取到）"}
      </Typography.Text>}>
      {total === 0 ? (
        <Typography.Text type="secondary" className="tp-text-sm"
          data-testid={"plan-report-section-" + sectionKey + "-empty"}>
          该分区在快照明细里没有用例
        </Typography.Text>
      ) : (
        <Space direction="vertical" size={8} style={{ width: "100%" }}>
          {subjects.map((st) => {
            const arr = groups[st] ?? [];
            if (arr.length === 0) return null;
            const meta = SUBJECT_TYPES[st];
            return (
              <Space key={st} size={8} wrap data-testid={"plan-report-section-" + sectionKey + "-" + st}>
                <Tag style={{ marginInlineEnd: 0 }} color={meta?.color ?? "default"}>
                  {meta?.label ?? st}
                </Tag>
                {arr.map((r) => {
                  const rm = vocabMeta(LINK_RESULTS, r.result);
                  return (
                    <Tag key={r.result + (r.executing ? "-exec" : "")} color={r.executing ? "processing" : rm.color}
                      data-testid={"plan-report-section-" + sectionKey + "-" + st + "-" + r.result}>
                      {r.executing ? "执行中" : rm.label} {r.count}
                    </Tag>
                  );
                })}
              </Space>
            );
          })}
        </Space>
      )}
    </Card>
  );
}

// ── 页体 ─────────────────────────────────────────────────────────────────────

function Detail() {
  const { id } = useParams();
  const nav = useNavigate();
  // D1071：从「跨计划报告中心」点进来带 ?from=plan-reports（planReports.tsx:119），返回就回列表；
  // 其余入口（计划详情报告区、直链）没这个参 → 仍回所属计划详情。不猜来源，只认这个显式标记。
  const [sp] = useSearchParams();
  const fromReportList = sp.get("from") === "plan-reports";
  const { project, user } = useAuth();
  const projectId = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const mayRead = can(perms, "testplan:report:read");
  const canDelete = can(perms, "testplan:report:delete");
  const canShare = can(perms, "share:link:create");
  const canCreate = can(perms, "testplan:report:create");
  // 口径 ⑨：总结写位与改名同位（裁定 L4），缺位编辑器整个不渲染（不是禁用）。
  const canUpdateSummary = can(perms, "testplan:report:update");

  // 主读（GET /plan-reports/{id}）的四态：在读 / 读到了 / 403（PermEmpty）/ 404·410（原话）/ 其它失败。
  const [report, setReport] = useState<PlanReportOut | null>(null);
  const [reportDenied, setReportDenied] = useState<ApiErr | null>(null);
  const [notFoundMsg, setNotFoundMsg] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [items, setItems] = useState<PlanReportItemOut[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(50); // = 后端 PlanReportItemListIn size 默认
  const [itemsError, setItemsError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  // 0135：分区开关与快照分组；拉不到（旧后端/未桩）保持默认全开 + 当前页分组（不冒充全量）。
  const [components, setComponents] = useState<Record<ReportSectionKey, boolean>>({ ...DEFAULT_COMPONENTS });
  const [breakdown, setBreakdown] = useState<PlanReportBreakdownRow[] | null>(null);
  const [configOpen, setConfigOpen] = useState(false);
  const [cfgDraft, setCfgDraft] = useState<Record<ReportSectionKey, boolean>>({ ...DEFAULT_COMPONENTS });
  const [cfgSaving, setCfgSaving] = useState(false);
  const [savingSnapshot, setSavingSnapshot] = useState(false);

  // load* 一律读 current/pageSize 放进依赖、自己绝不写它们（D127 守卫，planDetail.tsx 同款）。

  const loadReport = useCallback(async (): Promise<void> => {
    if (!id) return;
    try {
      const r = await planApi.report(id, projectId);
      setReport(r); setReportDenied(null); setNotFoundMsg(null); setLoadError(null);
    } catch (e: unknown) {
      if (e instanceof ApiErr && e.status === 403) setReportDenied(e);
      else if (e instanceof ApiErr && (e.status === 404 || e.status === 410)) {
        // 跨项目与不存在同码同文案（services._report），前端不分句、更不翻译。
        setNotFoundMsg(e.message);
      } else setLoadError(e instanceof ApiErr ? e.message : "报告详情加载失败");
    }
  }, [projectId, id]);
  useEffect(() => { if (mayRead) void loadReport(); }, [mayRead, loadReport]);

  const loadItems = useCallback(async (): Promise<void> => {
    if (!id) return;
    try {
      const page = await planApi.reportItems(id, { project_id: projectId, current, size: pageSize });
      setItems(page.items);
      setTotal(page.total ?? null); // total 只从响应来；缺键 → null → ListPager 整块不渲染
      setItemsError(null);
    } catch (e: unknown) {
      setItems([]); setTotal(null);
      setItemsError(e instanceof ApiErr ? e.message : "明细列表加载失败");
    }
  }, [projectId, id, current, pageSize]);
  useEffect(() => { if (mayRead) void loadItems(); }, [mayRead, loadItems]);

  const reportId = report?.id ?? null;
  useEffect(() => {
    if (!mayRead || !reportId) return;
    let alive = true;
    planApi.reportSections(reportId, projectId)
      .then((s) => {
        if (!alive) return;
        const merged = { ...DEFAULT_COMPONENTS };
        for (const sec of REPORT_SECTIONS) {
          const v = s?.components?.[sec.key];
          if (typeof v === "boolean") merged[sec.key] = v;
        }
        setComponents(merged);
        setCfgDraft(merged);
        setBreakdown(Array.isArray(s?.breakdown) ? s.breakdown : null);
      })
      .catch(() => { /* 分区接口不可用：保持全开 + 当前页分组，不阻断报告正文 */ });
    return () => { alive = false; };
  }, [mayRead, reportId, projectId]);

  async function openConfig(): Promise<void> {
    setCfgDraft({ ...components });
    setConfigOpen(true);
    if (!reportId) return;
    try {
      const c = await planApi.reportComponents(reportId, projectId);
      const merged = { ...DEFAULT_COMPONENTS };
      for (const sec of REPORT_SECTIONS) {
        const v = c?.components?.[sec.key];
        if (typeof v === "boolean") merged[sec.key] = v;
      }
      setCfgDraft(merged);
    } catch { /* 读失败沿用当前状态 */ }
  }

  async function saveConfig(): Promise<void> {
    if (!reportId) return;
    setCfgSaving(true);
    try {
      const out = await planApi.updateReportComponents(reportId, projectId, cfgDraft);
      const merged = { ...DEFAULT_COMPONENTS };
      for (const sec of REPORT_SECTIONS) {
        const v = out?.components?.[sec.key];
        if (typeof v === "boolean") merged[sec.key] = v;
      }
      setComponents(merged);
      setConfigOpen(false);
      message.success("报告配置已保存");
    } catch { /* client 已 toast */ } finally { setCfgSaving(false); }
  }

  async function saveSnapshot(): Promise<void> {
    if (!report) return;
    setSavingSnapshot(true);
    try {
      const out = await planApi.createReport(report.plan_id, { project_id: projectId });
      message.success("已按当前结论生成新快照报告");
      nav("/plan-reports/" + out.id);
    } catch { /* client 已 toast */ } finally { setSavingSnapshot(false); }
  }

  function removeReport(): void {
    if (!report) return;
    Modal.confirm({
      title: `删除报告「${report.name}」？`,
      // 只说 plan_report_delete 答过的事实（services.py 现核：报告头 + 该报告明细同事务物理删、
      // 级联只按 report_id）；不编后端没承诺过的细节。
      content: "物理删除，不可恢复：后端在同一事务里删掉这份报告头和它的全部明细行"
        + "（级联只按 report_id，别的报告的明细一根毫毛不动）。",
      okText: "删除", okButtonProps: { danger: true, "data-testid": "plan-report-detail-delete-ok" },
      cancelText: "取消", centered: true,
      onOk: async () => {
        try {
          await planApi.deleteReport(report.id, { project_id: projectId });
          message.success("已删除");
          // 原地留一份「已删除」的页面 = 谎；直接回所属计划详情（那里重新拉报告列表）。
          nav("/plans/" + report.plan_id);
        } catch { /* toast 已在 client 弹 */ }
      },
    });
  }

  /** D230：导出 = 把后端返回的**快照 HTML 文本**落地成文件（页面不拼内容、不补数）。 */
  async function exportReport(): Promise<void> {
    if (!report) return;
    setExporting(true);
    try {
      const out = await planApi.exportReport(report.id, projectId);
      downloadBlob(new Blob([out.content], { type: out.media_type }), out.filename);
      message.success("已导出 " + out.item_count + " 条明细（" + out.filename + "）");
    } catch { /* client 已 toast */ } finally {
      setExporting(false);
    }
  }

  const itemColumns: ColumnsType<PlanReportItemOut> = [
    { title: "对象", key: "subject",
      render: (_: unknown, r) => (
        <Space size={4} data-testid={"plan-report-item-row-" + r.id}>
          <Tag style={{ marginInlineEnd: 0 }}
            color={SUBJECT_TYPES[r.subject_type]?.color ?? "default"}>
            {SUBJECT_TYPES[r.subject_type]?.label ?? r.subject_type}
          </Tag>
          {/* subject_name = 生成时刻的快照名（此后改用例不动这里）——生码直读，不 join 资产表。 */}
          <Typography.Text className="tp-text-sm">{r.subject_name}</Typography.Text>
        </Space>
      ) },
    { title: "对象 id", dataIndex: "subject_id", key: "subject_id", width: 120,
      render: (v: string) => (
        <Typography.Text type="secondary" className="tp-mono tp-text-xs" title={v}>{shortId(v)}</Typography.Text>) },
    { title: "生成时结论", key: "result", width: 150,
      render: (_: unknown, r) => <ItemResultCell it={r} /> },
    { title: "环境", key: "env", width: 240,
      render: (_: unknown, r) => {
        // env_id = 生成时刻关联行环境值的副本；有 id 画短 id（生码——本页不拉 /envs，
        // 为一个快照副本开一条实时清单请求不值当，也不许拿别的时刻的环境名冒充当时的）。
        const label = r.env_id
          ? <Typography.Text className="tp-text-sm">{shortId(r.env_id)}</Typography.Text>
          : <Tooltip title="生成时关联行没覆盖环境：执行时沿用该对象自己的默认环境（抄的是当时的值）">
              <Typography.Text className="tp-text-sm" type="secondary">{ENV_INHERIT}</Typography.Text>
            </Tooltip>;
        return <span data-testid={"plan-report-item-env-" + r.id}>{label}</span>;
      } },
    { title: "本次执行", key: "dispatch_run", width: 120,
      // 120 不是拍的：与上面「对象 id」同宽 —— 这一格画的是同一类东西（uuid4 截到 8 位 + 省略号），
      // 同一张表里两个短 id 列给两把尺子，人就得多对一次眼；类名也跟它一致（tp-mono tp-text-xs）。
      // 真浏览器量过（1792 / 1280 / 1024 三档，夹具让三种形状同时在屏上）：短 id 文字实测 54px，
      // 列宽 120 下不折行、不被裁；表头「本次执行」四字也不截断。可见列 6 列（≤ 8 的上限），
      // 三档横向溢出都是 0。新增这 120px 在 1280 及以上全部由唯一没有 width 的「对象」列吸收
      // （摘掉本列量的基线：1792 档 856→736、1280 档 344→224）；再窄下去 antd 会连定宽列一起缩，
      // 而**摘掉本列的基线同样缩**（1024 档基线的「生成时结论」144、「快照时间」141，都低于声明的
      // 150）—— 那是这张表本来的行为，不是本列带来的。本列在该档实测 96px，文字仍不折行不截断。
      render: (_: unknown, r) => (
        // 口径 ⑩：有值就给出入口（新页签，别把人从这份报告带走），没值只画「—」+ 说明，
        // 不画短 id —— 没有 id 可画，编一个占位串就是把「不知道」演成「有个执行」。
        <span data-testid={"plan-report-item-dispatch-" + r.id}>
          {r.dispatch_run_id ? (
            <Typography.Link className="tp-mono tp-text-xs" target="_blank" rel="noopener noreferrer"
              data-testid={"plan-report-item-dispatch-link-" + r.id}
              href={"#" + reportHashUrl(r.dispatch_run_id)}>
              {shortId(r.dispatch_run_id)}
            </Typography.Link>
          ) : (
            <Tooltip title={NO_DISPATCH_RUN}>
              <Typography.Text className="tp-text-sm" type="secondary">—</Typography.Text>
            </Tooltip>
          )}
        </span>
      ) },
    { title: "快照时间", dataIndex: "created_at", key: "created_at", width: 150,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm" data-testid="plan-report-item-created">
          {fmtTime(v) ?? "—"}
        </Typography.Text>) },
  ];

  // 无读权限：什么都渲染不了，也**一条请求都不发**（门在 effect 的 mayRead 上）。
  if (!mayRead) {
    return (
      <Alert type="warning" showIcon style={{ marginTop: 8 }} data-testid="plan-report-detail-no-read"
        message="当前项目没有 testplan:report:read 权限"
        description="计划报告详情（含明细）需要读权限，权限位在后端把守。" />
    );
  }
  // D38：撞 403 走权限空页——位名只认后端原话。
  if (reportDenied) {
    return <PermEmpty error={reportDenied} projectName={project?.name ?? ""} context="查看该计划报告" />;
  }
  if (notFoundMsg) {
    // 6b 同款：原话进 description，不 closable，**不摆重试**——不存在不是暂时。
    return (
      <Alert type="error" showIcon style={{ margin: 24 }} data-testid="plan-report-detail-not-found"
        message="报告没取到——不存在，或它属于别的项目"
        description={<EchoBlock text={notFoundMsg} testid="plan-report-detail-not-found-text" />} />
    );
  }
  if (!report) {
    if (loadError) {
      // 非 closable；重试只在「再试一次真的可能不同」的来路递（D142 口径）——transient 在这里。
      return (
        <div style={{ margin: 24 }}>
          <Alert type="error" showIcon data-testid="plan-report-detail-load-error"
            message="报告详情加载失败" description={<EchoBlock text={loadError} />} />
          <Button style={{ marginTop: 12 }} data-testid="plan-report-detail-retry"
            onClick={() => { setLoadError(null); void loadReport(); void loadItems(); }}>重试</Button>
        </div>
      );
    }
    return <SkeletonDetail testId="plan-report-detail-loading" rows={6} />;
  }

  // 生成时状态是快照**列**：词表外值渲染原文不回落友好标签（planDisplayMeta，R112 口径）。
  const dm = planDisplayMeta(report.status);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Space style={{ width: "100%", justifyContent: "space-between" }} wrap>
        <Button data-testid="plan-report-detail-back"
          onClick={() => nav(fromReportList ? "/plan-reports" : "/plans/" + report.plan_id)}>
          {fromReportList ? "返回报告列表" : "返回所属计划"}
        </Button>
        <Space>
          <Button icon={<ReloadOutlined />} data-testid="plan-report-detail-reload"
            onClick={() => { void loadReport(); void loadItems(); }}>刷新</Button>
          {/* D230：导出按钮由页面的读门兜着（本页能渲染 = 有 testplan:report:read，
              后端导出端点同一个位）——内容与格式全由后端给，前端只负责落地。 */}
          <Button data-testid="plan-report-detail-export" loading={exporting}
            onClick={() => void exportReport()}>导出 HTML</Button>
          {canShare && <ShareButton projectId={projectId} targetType="plan_report"
            targetId={report.id} title={report.name} />}
          {canUpdateSummary && (
            <Button data-testid="plan-report-config-open" onClick={() => void openConfig()}>
              报告配置
            </Button>
          )}
          {canCreate && (
            <Button data-testid="plan-report-detail-save-snapshot" loading={savingSnapshot}
              onClick={() => void saveSnapshot()}>生成新快照</Button>
          )}
          {/* 删除钮缺 :delete **不渲染**（不是禁用）；确认与善后见 removeReport（口径 ⑦）。 */}
          {canDelete && (
            <Button danger data-testid="plan-report-detail-delete" onClick={removeReport}>删除报告</Button>
          )}
        </Space>
      </Space>

      {/* 0135：左侧目录导航（页面内锚点；只列已开启分区 + 始终保留的明细表）。 */}
      <Card size="small" data-testid="plan-report-nav">
        <Space size={16} wrap>
          <Typography.Text type="secondary" className="tp-text-sm">目录</Typography.Text>
          {REPORT_SECTIONS.filter((s) => components[s.key]).map((s) => (
            <a key={s.key} href={"#pr-sec-" + s.key} data-testid={"plan-report-nav-" + s.key}
              onClick={(e) => { e.preventDefault(); jumpToSection("pr-sec-" + s.key); }}>
              {s.label}
            </a>
          ))}
          <a href="#pr-sec-items" data-testid="plan-report-nav-items"
            onClick={(e) => { e.preventDefault(); jumpToSection("pr-sec-items"); }}>全部明细</a>
        </Space>
      </Card>

      {components.overview && (
      <Card size="small" id="pr-sec-overview" data-testid="plan-report-detail-overview"
        title={
          <Space wrap size={6}>
            <Typography.Text strong>{report.name}</Typography.Text>
            <Tag color={dm.color} data-testid="plan-report-detail-status">{dm.label}</Tag>
            <Typography.Text className="tp-text-sm" type="secondary">生成时状态快照</Typography.Text>
          </Space>
        }>
        <Space size={24} wrap>
          {/* 外壳只挂后端原值（data-rate），百分数**只由 PassRing 从同一个 rate 算一次**
              （6b 状态卡 V1 变异的教训，外壳绝不再 round 一遍）。 */}
          <span data-testid="plan-report-detail-pass-ring" data-rate={String(report.pass_rate)}>
            <PassRing rate={report.pass_rate} size={56} />
          </span>
          <Descriptions size="small" column={{ xs: 2, md: 4 }} colon={false} items={[
            // 两个率与六个计数全部直读详情头（口径 ①：页面零除法——data-rate 上钉的是后端
            // 给的原值，测试逐字断言，naive passed/total 复算必红）。
            { key: "pr", label: "通过率", children: (
              <span data-testid="plan-report-detail-pass-rate" data-rate={String(report.pass_rate)}>
                {ratePct(report.pass_rate)}
              </span>) },
            // D1360：概览指标名对齐 MS（「执行完成率」「测试总数」），data-testid 与 data-rate 不动。
            { key: "er", label: "执行完成率", children: (
              <span data-testid="plan-report-detail-execute-rate" data-rate={String(report.execute_rate)}>
                {ratePct(report.execute_rate)}
              </span>) },
            { key: "to", label: "测试总数", children: (
              <span data-testid="plan-report-detail-total">{report.total}</span>) },
            { key: "ex", label: "已执行", children: (
              <span data-testid="plan-report-detail-executed">{report.executed}</span>) },
            { key: "ig", label: "执行中", children: (
              <span data-testid="plan-report-detail-executing">{report.executing}</span>) },
            { key: "ne", label: "未执行", children: (
              <span data-testid="plan-report-detail-not-executed">{report.not_executed}</span>) },
            { key: "pa", label: "通过", children: (
              <span data-testid="plan-report-detail-passed">{report.passed}</span>) },
            { key: "fa", label: "未通过", children: (
              <span data-testid="plan-report-detail-failed">{report.failed}</span>) },
            // D325：误报是后端真列（不是 passed/failed 之外的差额推算），单独一格。
            // 口径：executed = 通过 + 未通过 + 误报——画进「通过」是谎报这条过了，
            // 画进「未通过」是让免罪的规则白配。
            { key: "fe", label: "误报", children: (
              <span data-testid="plan-report-detail-fake-error">{report.fake_error}</span>) },
            // D363：取消是后端真列（不是差额推算），单独一格；不进已执行也不进未通过。
            // 标签写「次数」：这一格数 run 条数，其余格数关联条数（同一条关联取消两次记 2）。
            { key: "ca", label: "已取消次数", children: (
              <span data-testid="plan-report-detail-cancelled">{report.cancelled}</span>) },
          ]} />
        </Space>
        <Typography.Text className="tp-text-sm" type="secondary" style={{ display: "block", marginTop: 8 }}>
          报告是生成时刻的定格快照：数字是当时抄下的副本（两个率的算法与计划详情同一套，
          分母恒为测试总数，空报告是 0% 不是 100%），此后的执行不动这份报告。
        </Typography.Text>
        <Descriptions size="small" column={3} colon={false} style={{ marginTop: 8 }}
          items={[
            { key: "plan", label: "所属计划", children: (
              // plan_id 是详情头的真实字段；报告页不回查计划本体（不 join——口径 ②），
              // 名单外/没读位都画得出的最短事实就是短 id。
              <a data-testid="plan-report-detail-plan-link" onClick={() => nav("/plans/" + report.plan_id)}>
                {shortId(report.plan_id)}
              </a>) },
            { key: "by", label: "生成人", children: report.created_by ?? "—" },
            { key: "ct", label: "生成时间", children: (
              <span data-testid="plan-report-detail-created">{fmtTime(report.created_at) ?? "—"}</span>) },
            { key: "ut", label: "更新时间", children: (
              <span data-testid="plan-report-detail-updated">{fmtTime(report.updated_at) ?? "—"}</span>) },
            { key: "pool", label: "资源池", children: (
              // R-6：池名是投递那一刻盖进 run_info 的**快照**（报告详情头直读，不 join
              // 实时池表——口径 ②：快照页不去问「现在哪个池」）。写侧不保证恒有
              // （resource_pool_name 可空可选），空态只画「—」+ 那句话，不挑两种真话的哪一种。
              <span data-testid="plan-report-detail-pool-cell">
                {report.resource_pool_name ? (
                  <Typography.Text className="tp-text-sm"
                    data-testid="plan-report-detail-pool">{report.resource_pool_name}</Typography.Text>
                ) : (
                  <Tooltip title={NO_POOL}>
                    <Typography.Text className="tp-text-sm" type="secondary"
                      data-testid="plan-report-detail-pool">—</Typography.Text>
                  </Tooltip>
                )}
              </span>) },
          ]} />
        {/* 报告总结（0135 从概览卡拆出为独立分区，开关随 components.summary）。 */}
      </Card>
      )}

      {components.summary && (
        <Card size="small" id="pr-sec-summary" data-testid="plan-report-detail-summary"
          title={<Typography.Text strong>报告总结</Typography.Text>}>
          {/* 口径 ⑨：总结块（三态 + 缺位不渲染的编辑器）。保存成功用回包写回本地这一份，
              不重走 GET——updated_at 也跟着换成回包的新值，页面不许有第二真相。 */}
          <ReportSummaryBlock
            reportId={report.id}
            projectId={projectId}
            summary={report.summary}
            canUpdate={canUpdateSummary}
            idPrefix="plan-report-summary"
            onSaved={(summary, updated_at) => setReport((prev) =>
              (prev === null ? prev : { ...prev, summary, updated_at }))}
          />
        </Card>
      )}

      {/* 0135：功能 / 接口 / UI / 压测分区（快照明细按 subject_type + result 分组；有 breakdown
          用全量快照，取不到时如实标注「按当前页明细分组」）。 */}
      {REPORT_SECTIONS.filter((s) => s.key !== "overview" && s.key !== "summary" && components[s.key])
        .map((s) => (
          <SectionBreakdown key={s.key} sectionKey={s.key} title={s.label} subjects={s.subjects}
            breakdown={breakdown} pageItems={items} full={breakdown !== null} />
        ))}

      <Card size="small" id="pr-sec-items" title="明细（生成时刻的副本）"
        data-testid="plan-report-detail-items">
        {itemsError && (
          <Alert type="error" showIcon style={{ marginBottom: 8 }} data-testid="plan-report-detail-items-error"
            message="明细列表加载失败" description={<EchoBlock text={itemsError} />} />
        )}
        <Table<PlanReportItemOut> size="small" rowKey="id" dataSource={items} columns={itemColumns}
          pagination={false}
          locale={{ emptyText: itemsError
            ? "没取到明细——原因见上方错误条，点右上角「刷新」重试"
            : "这份报告生成时计划没有关联对象（快照就是空的）" }} />
        {/* 页码与脚注并成一排（卡内脚注格 .tp-cardfoot，口径同列表页）：省下卡体里整整一行。 */}
        <div className="tp-cardfoot">
          <Typography.Text className="tp-cardfoot-note tp-text-sm" type="secondary">
              明细走页码窗口（序 = link_id 升序，与详情内联 items 同源同序）；「生成时结论」来自
              快照副本，不回查实时状态——「执行中」来自 executing 布尔，不混进结论词表。
              「本次执行」是这份报告为这条关联派发的那次执行（派发当天记下的，不是「最近一次」）。
          </Typography.Text>
          <ListPager current={current} pageSize={pageSize} total={total}
            onPage={setCurrent} onPageSize={setPageSize} />
        </div>
      </Card>

      {/* 0135：报告配置弹窗（层级 checkbox 选择展示分区；保存走 PATCH /plan-reports/{id}/components）。 */}
      <Modal title="报告配置" centered open={configOpen} onCancel={() => setConfigOpen(false)}
        data-testid="plan-report-config-modal"
        footer={[
          <Button key="cancel" onClick={() => setConfigOpen(false)}>取消</Button>,
          <Button key="save" type="primary" loading={cfgSaving} data-testid="plan-report-config-save"
            onClick={() => void saveConfig()}>保存</Button>,
        ]}>
        <Space direction="vertical" size={8} data-testid="plan-report-config-list">
          <Typography.Text type="secondary" className="tp-text-sm">
            选择报告详情要展示的分区（明细表始终保留；关掉的分区只隐藏、不改报告快照）。
          </Typography.Text>
          {REPORT_SECTIONS.map((s) => (
            <Checkbox key={s.key} checked={cfgDraft[s.key]}
              data-testid={"plan-report-config-" + s.key}
              onChange={(e) => setCfgDraft((prev) => ({ ...prev, [s.key]: e.target.checked }))}>
              {s.label}
            </Checkbox>
          ))}
        </Space>
      </Modal>
    </div>
  );
}

export default function PlanReportDetailPage() {
  return (
    <DetailPage testId="page-plan-report-detail" title="计划报告详情" className="">
      <ProjectGate><Detail /></ProjectGate>
    </DetailPage>
  );
}
