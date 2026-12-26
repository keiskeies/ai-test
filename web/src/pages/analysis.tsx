// 分析域（D343 / 审计 A2，对位 MS TestAnalysisController + TestCaseCountController）。
//
// 三条只读图 + 一份存档：
// - 用例趋势（created/changed 两条序列，「变更」按最后改动时间计、非改动次数）
// - 用例数交叉表（module / priority / case_status 三维，不是趋势）
// - 计划通过率跨计划序列（**我方扩展**，MS 没有这条）
// - 报表存档（存查询+展示配置，不存数据；删存档不碰领域数据）
//
// 诚实条款：读端点走 silent 请求（client.ts），后端缺内容权限位时返回「空 + 说明」
// 不 403（一块卡降级不拖垮整页）——取不到数就画说明条，不拿 0 冒充实测零值；
// 通过率 null（无有效分母）画「—」不画 0%（「没数据」≠「全挂」）。
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Card, Col, Input, InputNumber, List, Modal, Popconfirm, Row, Segmented, Select, Space, Spin, Table, Tag, Tooltip, Typography, message } from "antd";
import { PlusOutlined, ReloadOutlined } from "../ui/icons";
import PermEmpty from "../components/PermEmpty";
import EmptyState from "../ui/EmptyState";
import ModalShell from "../ui/ModalShell";
import RowActions from "../ui/RowActions";
import { SkeletonTable } from "../ui/Skeleton";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { downloadBlob } from "../api/ImportWizard";
import { ApiErr, get } from "../api/client";
import {
  analysisApi, pickDays, type CaseCountDim, type CaseTrendOut, type PlanTrendOut,
  type AnalysisReportItem, type PlanTrendPoint,
  type ReportChartType, type ReportDefinitionItem, type ReportDataOut,
  type ReportEmailPreviewOut, type ReportEmailTestSendOut,
} from "../api/analysis";
import { fmtTime } from "../shared/timefmt";
import { channelTypeLabel } from "../shared/reportEmailVocab";
import ReactMarkdown from "react-markdown";
import HistoryTab from "./analysis/HistoryTab";
// D610 打印件渲染：纯函数模块，无 React/无查询依赖，版式纪律在模块头注释里。
import { renderReportPrintHtml, reportPrintFilename } from "./reportPrintHtml";

// ECharts 走 lazy（同 workbenchTrend 的理由）：静态引着 echarts 会让每个页面首屏
// main chunk 背着它；按需注册（Line+Bar）真正省的是「进了分析页才付的那份」。
const AnalysisTrendChart = lazy(() => import("./analysisTrendChart"));
// G09：构建器抽屉与渲染分发都吃 echarts（抽屉里还嵌一层 lazy），同样不进首屏 main chunk。
const ReportDrawer = lazy(() => import("./analysis/ReportDrawer"));
const ReportChartTable = lazy(() => import("./analysis/ReportChartTable"));
// 0129/0131：项目统计（用例统计/用例分析 + 历史报表）与企业报表（定义/预览/发送/调度）。
const ProjectStatistics = lazy(() => import("./analysis/ProjectStatistics"));
const EnterpriseReports = lazy(() => import("./analysis/EnterpriseReports"));

const DIM_LABELS: Record<CaseCountDim, string> = {
  module: "按模块", priority: "按优先级", case_status: "按用例状态",
};

// 图型中文名与 AxisConfig 的四档一一对应（schema chart_type pattern 只有这四个值）。
const CHART_LABELS: Record<ReportChartType, string> = {
  line: "折线", bar: "柱状", pie: "饼", table: "表格",
};

function AnalysisWorkbench() {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canSave = can(perms, "analysis:update");
  // G30：预览是只读动作，按读位（analysis:read）给把手；外发（测试发送）按写位。
  const canRead = can(perms, "analysis:read");

  const [days, setDays] = useState(30);
  const [limit, setLimit] = useState(20);
  const [dim, setDim] = useState<CaseCountDim>("module");

  const [trend, setTrend] = useState<CaseTrendOut | null>(null);
  const [trendFailed, setTrendFailed] = useState(false);
  const [plan, setPlan] = useState<PlanTrendOut | null>(null);
  const [planFailed, setPlanFailed] = useState(false);
  const [buckets, setBuckets] = useState<{ key: string; label: string; count: number }[]>([]);
  const [countTotal, setCountTotal] = useState(0);
  const [countFailed, setCountFailed] = useState(false);

  const [reports, setReports] = useState<AnalysisReportItem[]>([]);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saving, setSaving] = useState(false);

  // G09 报表定义（report_definition_services 那套，与上面"存档"是两回事：
  // 定义存数据集查询包，可预览/导 CSV/存快照；存档只存本工作台视图配置）。
  const [defTab, setDefTab] = useState<"mine" | "all">("mine");
  const [defs, setDefs] = useState<ReportDefinitionItem[]>([]);
  const [defsFailed, setDefsFailed] = useState(false);
  const [defsLoading, setDefsLoading] = useState(true);
  const [caliber, setCaliber] = useState(""); // 目录口径版本；没取到 = 空串，旧口径标注就不画（不装知道）
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerInitial, setDrawerInitial] = useState<ReportDefinitionItem | null>(null);
  const [dataView, setDataView] = useState<{ def: ReportDefinitionItem; data: ReportDataOut } | null>(null);
  const [dataLoadingId, setDataLoadingId] = useState<string | null>(null);

  // G30 企业邮件报告：预览弹窗 / 测试发送弹窗各自的开关与回执。
  // preview=「看将来会发的那份正文」（只读，缺内容位后端降级 200+note 不 403）；
  // testSend=「按点名渠道真发一次」（stub 恒 sent=False，绝不谎称发了）。两者都按定义现算。
  const [previewState, setPreviewState] = useState<{
    def: ReportDefinitionItem; status: "loading" | "ok" | "error" | "locked";
    data: ReportEmailPreviewOut | null; err: ApiErr | null;
  } | null>(null);
  const [testSend, setTestSend] = useState<{
    def: ReportDefinitionItem; channelIds: string[]; busy: boolean;
    out: ReportEmailTestSendOut | null; err: ApiErr | null; errKind: "forbidden" | "other";
  } | null>(null);
  // 渠道候选（平台级配置，不带 project_id，notifyChannels.tsx 同款口径）：抽屉打开才拉。
  const [channels, setChannels] = useState<{ options: { value: string; label: string }[]; error: string | null } | null>(null);
  // D693（缺口 A7）：按报告配置收件人/抄送弹窗。未配置 = 空列表，发送回落渠道 config 的 to_addr。
  const [recipients, setRecipients] = useState<{
    def: ReportDefinitionItem; recipients: string[]; cc: string[];
    busy: boolean; err: ApiErr | null;
  } | null>(null);

  // 抽屉入口：initial=null 新建；给定义 = 编辑（后端再按 owner 把关，is_mine 只是少画按钮）。
  const openCreate = () => { setDrawerInitial(null); setDrawerOpen(true); };
  const openEdit = (d: ReportDefinitionItem) => { setDrawerInitial(d); setDrawerOpen(true); };

  const loadDefs = useCallback(async () => {
    setDefsFailed(false); setDefsLoading(true);
    try {
      const out = await analysisApi.reportDefinitions(pid, defTab);
      setDefs(out.items ?? []);
    } catch {
      setDefs([]); setDefsFailed(true); // reportDefinitions 非 silent：client.ts 已 toast，这里再画一条「没取到 ≠ 没有」
    } finally {
      setDefsLoading(false);
    }
  }, [pid, defTab]);

  // 目录静默取一次（口径版本喂历史快照的「旧口径」标注）；失败就空串，不重试不炸卡。
  useEffect(() => {
    let dead = false;
    analysisApi.reportCatalog(pid).then((o) => { if (!dead) setCaliber(o.caliber_version ?? ""); }).catch(() => undefined);
    return () => { dead = true; };
  }, [pid]);

  useEffect(() => { void loadDefs(); }, [loadDefs]);

  const load = useCallback(async () => {
    setTrendFailed(false); setPlanFailed(false); setCountFailed(false);
    const [t, p, c, rep] = await Promise.allSettled([
      analysisApi.caseTrend(pid, days),
      analysisApi.planTrend(pid, limit),
      analysisApi.caseCount(pid, dim),
      analysisApi.savedReports(pid),
    ]);
    if (t.status === "fulfilled") setTrend(t.value); else setTrend(null);
    setTrendFailed(t.status === "rejected");
    if (p.status === "fulfilled") setPlan(p.value); else setPlan(null);
    setPlanFailed(p.status === "rejected");
    if (c.status === "fulfilled") { setBuckets(c.value.buckets); setCountTotal(c.value.total); }
    else { setBuckets([]); setCountTotal(0); }
    setCountFailed(c.status === "rejected");
    if (rep.status === "fulfilled") setReports(rep.value.items); else setReports([]);
  }, [pid, days, limit, dim]);

  useEffect(() => { void load(); }, [load]);

  async function saveReport() {
    if (!saveName.trim() || saving) return;
    setSaving(true);
    try {
      // 存的是当前视图配置（查询 + 展示），不是数据：重开按这份配置实时重查。
      await analysisApi.saveReport({
        project_id: pid,
        name: saveName.trim(),
        select_option: { chart: "case-trend", days, dim },
        display_option: { planTrendLimit: limit, showPlanTrend: true },
      });
      message.success("报表配置已存档");
      setSaveOpen(false); setSaveName("");
      void load();
    } finally {
      setSaving(false);
    }
  }

  async function delReport(id: string) {
    await analysisApi.deleteReport(pid, id);
    setReports((rs) => rs.filter((r) => r.id !== id));
    message.success("存档已删除");
  }

  // ── G09 报表定义的行动作 ──
  // 「查看数据」= /data 实时查（不是回放）；导出 = /export 拿 CSV 文本再 downloadBlob
  // （同 defects 的 CSV 先例）；存快照 = /report-history POST（把此刻算好的值记账）。
  async function viewData(d: ReportDefinitionItem) {
    if (dataLoadingId != null) return;
    setDataLoadingId(d.id);
    try {
      const data = await analysisApi.reportData(pid, d.id);
      setDataView({ def: d, data });
    } catch {
      // client.ts 已 toast（缺内容位是 403 也走这条路）；弹窗不假装打开。
    } finally {
      setDataLoadingId(null);
    }
  }

  async function exportDef(d: ReportDefinitionItem) {
    try {
      const out = await analysisApi.reportExport({ project_id: pid, definition_id: d.id });
      downloadBlob(new Blob([out.content], { type: "text/csv;charset=utf-8" }), out.filename);
      message.success("已导出 " + out.exported + " 行（未超上限则全量，见文件内 notes 段）");
      if (out.notes.length > 0) message.warning(out.notes.join("；"));
    } catch { /* client.ts 已 toast（缺内容位 403 也走这条路），这里不假装导出成功 */ }
  }

  // D610「导出 PDF / 图片」：取数 → 渲染自包含 HTML → downloadBlob 落地。不谎称 PDF：
  // 平台不内置 PDF 生成，落地文件是 .html，用户用浏览器打印（Ctrl+P）另存为 PDF。
  // 复用「查看数据」已打开的 dataView；没打开就实时查一次（打印件必须带当次取数结果）。
  async function printDef(d: ReportDefinitionItem) {
    if (dataLoadingId != null) return;
    // 点击那一刻就取 generatedAt（业主裁定）：不是取数回来后——那会把网络耗时算进"生成于"。
    const generatedAt = new Date().toISOString();
    setDataLoadingId(d.id);
    try {
      const view = dataView?.def.id === d.id ? dataView : null;
      const data = view ? view.data : await analysisApi.reportData(pid, d.id);
      const html = renderReportPrintHtml({
        def: d, data,
        generatedAt,
        // 出件人取登录账号名；没取到就传 undefined（版式画「—」），不拿空串冒充。
        operator: user?.account,
      });
      downloadBlob(new Blob([html], { type: "text/html;charset=utf-8" }),
        reportPrintFilename(d.name, generatedAt));
      message.info("已生成 HTML，用浏览器打印（Ctrl+P）另存为 PDF；要图片请截屏");
      if (data.note) message.warning(data.note); // 缺内容位等降级说明如实转达，不吞。
    } catch { /* client.ts 已 toast；这里不假装导出成功 */ }
    finally { setDataLoadingId(null); }
  }

  async function snapshotDef(d: ReportDefinitionItem) {
    try {
      const snap = await analysisApi.snapshotCreate(pid, d.id);
      message.success("快照「" + snap.name + "」已入账（口径 " + snap.caliber_version + "，回放不再查库）");
    } catch { /* 403/404 由 client.ts toast，不假装入账 */ }
  }

  function confirmDelDef(d: ReportDefinitionItem) {
    Modal.confirm({
      centered: true,
      title: "删报表「" + d.name + "」？",
      content: "只删这份定义，不动它查的用例/缺陷数据；已生成的历史快照保留（列表会标「定义已删」）。",
      okText: "确认删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        await analysisApi.reportDefinitionDelete(pid, d.id);
        setDefs((xs) => xs.filter((x) => x.id !== d.id));
        message.success("报表定义已删除（历史快照不受影响）");
      },
    });
  }

  // 复制定义（缺口 P2「报表复制」）：非破坏性，直接复制 + toast，不弹确认。
  // 副本名由后端定（缺省「原名称 副本」、撞名加序号），这里不预填名字——
  // 用户要改名在复制后的「编辑」里改，比在复制弹窗里填一个用不上的名字诚实。
  async function duplicateDef(d: ReportDefinitionItem) {
    try {
      const copy = await analysisApi.reportDefinitionDuplicate(pid, d.id);
      setDefs((xs) => [copy, ...xs.filter((x) => x.id !== copy.id)]);
      message.success("已复制为「" + copy.name + "」");
    } catch { /* 403/404 由 client.ts toast，不假装入账 */ }
  }

  // ── G30 企业邮件报告的行动作 ──
  // 预览 = GET（只读，缺内容位后端降级 200+note，这里把 note 画成说明条、不 403）；
  // 测试发送 = POST（真发，stub 恒 sent=False）；两者都缺内容位时后端对发送腿 403，
  // 前端用 PermEmpty 落「需要哪个权限位」的原话，不前端猜位名。定时发送不在这里——
  // 它 http=None，只在 schedules.tsx 挂 report_email 主体到点派发（词表 lead 已同步）。
  async function openPreview(d: ReportDefinitionItem) {
    setPreviewState({ def: d, status: "loading", data: null, err: null });
    try {
      const out = await analysisApi.reportEmailPreview(pid, d.id);
      setPreviewState({ def: d, status: "ok", data: out, err: null });
    } catch (e) {
      // 预览是只读降级口径（200+note），真 403 只会是成员门/服务坏——画 PermEmpty 或重试。
      setPreviewState({ def: d, status: e instanceof ApiErr && e.status === 403 ? "locked" : "error",
        data: null, err: e instanceof ApiErr ? e : null });
    }
  }

  async function openTestSend(d: ReportDefinitionItem) {
    setTestSend({ def: d, channelIds: [], busy: false, out: null, err: null, errKind: "other" });
    if (channels !== null) return; // 已拉过就不再拉（渠道是平台级配置，项目间同一份）
    try {
      const r = await get<{ items: { id: string; name: string }[] }>("/notify-channels?size=200", { silent: true });
      setChannels({ options: r.items.map((c) => ({ value: c.id, label: c.name })), error: null });
    } catch (e) {
      setChannels({ options: [], error: e instanceof ApiErr ? e.message : "渠道列表加载失败" });
    }
  }

  async function doTestSend() {
    if (!testSend || testSend.busy) return;
    setTestSend({ ...testSend, busy: true, err: null, out: null });
    try {
      const out = await analysisApi.reportEmailTestSend(pid, testSend.def.id, testSend.channelIds);
      setTestSend((s) => (s ? { ...s, busy: false, out, err: null } : s));
    } catch (e) {
      // 缺内容位是 403（外发腿不降级）：PermEmpty 落原话；其余失败画重试。
      setTestSend((s) => (s ? { ...s, busy: false, err: e instanceof ApiErr ? e : null,
        errKind: e instanceof ApiErr && e.status === 403 ? "forbidden" : "other" } : s));
    }
  }

  // D693（缺口 A7）：打开收件人配置弹窗——先拉已存配置（没配过 = 空列表）。
  async function openRecipients(d: ReportDefinitionItem) {
    setRecipients({ def: d, recipients: [], cc: [], busy: true, err: null });
    try {
      const out = await analysisApi.reportEmailRecipients(pid, d.id);
      setRecipients({ def: d, recipients: out.recipients, cc: out.cc, busy: false, err: null });
    } catch (e) {
      setRecipients((s) => (s ? { ...s, busy: false, err: e instanceof ApiErr ? e : null } : s));
    }
  }

  async function doSaveRecipients() {
    if (!recipients || recipients.busy) return;
    setRecipients({ ...recipients, busy: true, err: null });
    try {
      await analysisApi.reportEmailRecipientsSet(pid, recipients.def.id,
        recipients.recipients, recipients.cc);
      setRecipients(null);
    } catch (e) {
      setRecipients((s) => (s ? { ...s, busy: false, err: e instanceof ApiErr ? e : null } : s));
    }
  }

  return (
    <div data-testid="page-analysis-body">
      {/* D1171：本行全是 span=24 的通栏卡，横向 gutter 的 -8px 负边距会把整列撑宽 8px
          （1440 折叠 tp-pane 1354>1362）；横向留 0，竖向行距照旧 16。下面桶卡行有多列，别一起改。 */}
      <Row gutter={[0, 16]}>
        <Col span={24}>
          <Card size="small" title="用例趋势" data-testid="an-trend"
            extra={(
              <Space>
                <InputNumber min={1} max={365} value={days}
                  onChange={(v) => setDays(Math.min(365, Math.max(1, v ?? 30)))}
                  data-testid="an-trend-days" />
                <Typography.Text type="secondary" className="tp-text-sm">天</Typography.Text>
                <Button icon={<ReloadOutlined />} onClick={() => void load()}
                  data-testid="an-trend-reload" />
              </Space>
            )}>
            <Typography.Text type="secondary" className="tp-text-sm">
              新建 / 变更（「变更」按最后改动时间计，非改动次数）
            </Typography.Text>
            {trendFailed ? (
              <div className="tp-cardfoot-strip" data-testid="an-trend-failed">
                <Typography.Text type="secondary" className="tp-text-sm">
                  用例趋势未加载（本次请求失败）——以上「-」表示没取到，不是 0
                </Typography.Text>
              </div>
            ) : trend && trend.total_created === 0 && trend.total_changed === 0 ? (
              // D417 判定：正当无把手。「窗口」不是筛选器而是卡头常驻的天数控件
              // （an-trend-days，本卡 extra 里无条件渲染，:111 附近）——换窗口就地可换且
              // 那枚控件已在同一屏，空态里再放「放宽窗口」钮要么自造一个魔法天数（假口径），
              // 要么把同一个控件画两遍。窗口内实测 0 条是测量结果，不是等人来清的缺省态。
              <EmptyState testId="an-trend-empty" variant="filtered" title="窗口内没有新建或变更的用例" />
            ) : trend ? (
              <Suspense fallback={<Spin style={{ display: "block", margin: "40px auto" }} />}>
                <AnalysisTrendChart points={trend.points} />
              </Suspense>
            ) : null}
          </Card>
        </Col>

        <Col span={24}>
          <Card size="small" title="用例数交叉分析" data-testid="an-count"
            extra={(
              <Select value={dim} onChange={(v) => setDim(v)} style={{ width: 140 }}
                data-testid="an-count-dim"
                options={([["module", "按模块"], ["priority", "按优先级"], ["case_status", "按用例状态"]] as
                  Array<[CaseCountDim, string]>).map(([v, l]) => ({ value: v, label: l }))} />
            )}>
            {countFailed ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="an-count-failed">
                用例数未加载（本次请求失败）——下表为空不是 0
              </Typography.Text>
            ) : buckets.length === 0 ? (
              <EmptyState testId="an-count-empty" title={"当前项目没有用例（" + DIM_LABELS[dim] + "）"} />
            ) : (
              <Row gutter={[16, 16]}>
                {buckets.map((b) => (
                  <Col key={b.key} xs={12} sm={8} lg={6}>
                    <Card size="small" data-testid={"an-count-" + b.key}>
                      <Typography.Text strong>{b.label}</Typography.Text>
                      <Typography.Title level={4} style={{ margin: "4px 0 0" }}>{b.count}</Typography.Title>
                    </Card>
                  </Col>
                ))}
              </Row>
            )}
            {buckets.length > 0 && (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="an-count-total">
                共 {countTotal} 条 · {DIM_LABELS[dim]}
              </Typography.Text>
            )}
          </Card>
        </Col>

        <Col span={24}>
          <Card size="small" title="计划通过率（跨计划序列）" data-testid="an-plan"
            extra={(
              <Space>
                <Tag data-testid="an-plan-extension">我方扩展</Tag>
                <InputNumber min={1} max={200} value={limit}
                  onChange={(v) => setLimit(Math.min(200, Math.max(1, v ?? 20)))}
                  data-testid="an-plan-limit" />
                <Typography.Text type="secondary" className="tp-text-sm">份</Typography.Text>
              </Space>
            )}>
            {planFailed ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="an-plan-failed">
                计划通过率未加载（本次请求失败）——下表为空不是 0
              </Typography.Text>
            ) : !plan || plan.points.length === 0 ? (
              <EmptyState testId="an-plan-empty" title="还没有计划报告快照" />
            ) : (
              <Table<PlanTrendPoint> size="small" rowKey={(r) => r.report_id}
                data-testid="an-plan-table"
                pagination={false} dataSource={plan.points}
                columns={[
                  { title: "计划报告", dataIndex: "name", key: "name" },
                  { title: "通过率", key: "rate", width: 110,
                    render: (_, r) =>
                      <Tag data-testid={"an-plan-rate-" + r.report_id}>
                        {r.pass_rate == null ? "—" : (r.pass_rate * 100).toFixed(1) + "%"}
                      </Tag> },
                  { title: "通过 / 总数", key: "pt", width: 110,
                    render: (_, r) => `${r.passed} / ${r.total}` },
                  { title: "未执行", dataIndex: "not_executed", key: "ne", width: 80 },
                  { title: "生成时间", dataIndex: "generated_at", key: "ga", width: 180,
                    render: (_, r) => fmtTime(r.generated_at, { seconds: false }) ?? "—" },
                ]} />
            )}
          </Card>
        </Col>

        <Col span={24}>
          <Card size="small" title="报表定义" data-testid="an-defs"
            extra={(
              <Space>
                <Segmented
                  value={defTab} onChange={(v) => setDefTab(v as "mine" | "all")}
                  options={[{ value: "mine", label: "我的" }, { value: "all", label: "全部" }]}
                  data-testid="an-defs-tab" />
                <Button type="primary" icon={<PlusOutlined />} disabled={!canSave}
                  onClick={openCreate} data-testid="an-defs-add">新建报表</Button>
              </Space>
            )}>
            <Typography.Text type="secondary" className="tp-text-sm">
              定义存的是「数据集 + 维度 + 指标 + 筛选」查询包，每次都实时查；要留底走行操作里的存为快照。
            </Typography.Text>
            {defsFailed ? (
              <div className="tp-cardfoot-strip" data-testid="an-defs-failed">
                <Typography.Text type="secondary" className="tp-text-sm">
                  报表定义未加载（本次请求失败）——下表为空不是没有定义
                </Typography.Text>
              </div>
            ) : defsLoading ? (
              <SkeletonTable testId="an-defs-skeleton" rows={3} />
            ) : defs.length === 0 ? (
              // D417：空态自带把手——有编辑位给「新建」，没有也给「刷新」（都是就地动作，不指路别处）。
              <EmptyState testId="an-defs-empty" variant="first"
                title={defTab === "mine" ? "你还没有报表定义" : "这个项目还没有报表定义"}
                primary={canSave ? (
                  <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}
                    data-testid="an-defs-empty-add">新建报表</Button>
                ) : (
                  <Button icon={<ReloadOutlined />} onClick={() => void loadDefs()}
                    data-testid="an-defs-empty-reload">刷新</Button>
                )} />
            ) : (
              <Table<ReportDefinitionItem> size="small" rowKey="id" data-testid="an-defs-table"
                pagination={false} dataSource={defs}
                columns={[
                  { title: "名称", key: "name", render: (_, r) => (
                    <Space direction="vertical" size={0}>
                      <Typography.Text strong>{r.name}</Typography.Text>
                      {r.description ? (
                        <Typography.Text type="secondary" className="tp-text-sm">{r.description}</Typography.Text>
                      ) : null}
                    </Space>) },
                  { title: "数据集", dataIndex: "dataset", key: "ds", width: 110 },
                  { title: "图型", key: "ct", width: 80, render: (_, r) => CHART_LABELS[r.chart_type] },
                  { title: "时间窗", key: "days", width: 90, render: (_, r) => "近 " + pickDays(r.filters ?? []) + " 天" },
                  { title: "更新时间", key: "ua", width: 160,
                    render: (_, r) => fmtTime(r.updated_at, { seconds: false }) ?? "—" },
                  { key: "ops", title: "操作", width: 120, render: (_, r) => (
                    <RowActions testId={"an-defs-ops-" + r.id}
                      primary={{ label: "查看数据", testId: "an-defs-view-" + r.id,
                        disabled: dataLoadingId != null, onClick: () => void viewData(r) }}
                      items={[
                        ...(r.is_mine && canSave ? [{ key: "edit", label: "编辑", testId: "an-defs-edit-" + r.id,
                          onClick: () => openEdit(r) }] : []),
                        ...(canSave ? [{ key: "snap", label: "存为快照", testId: "an-defs-snap-" + r.id,
                          onClick: () => void snapshotDef(r) }] : []),
                        // 缺口 P2「报表复制」：拷一份配置为新定义（不拷历史快照）。
                        ...(canSave ? [{ key: "dup", label: "复制", testId: "an-defs-dup-" + r.id,
                          onClick: () => void duplicateDef(r) }] : []),
                        { key: "exp", label: "导出 CSV", testId: "an-defs-exp-" + r.id,
                          onClick: () => void exportDef(r) },
                        // D610：打印件入口。文案不谎称 PDF——落地是 .html，浏览器打印另存；
                        // Tooltip 把这句话再钉一遍（菜单项文字空间小，说不全）。
                        { key: "print", label: (
                          <Tooltip title="生成自包含 HTML 打印件，用浏览器打印（Ctrl+P）另存为 PDF；要图片请截屏">
                            <span>导出 PDF / 图片</span>
                          </Tooltip>
                        ), testId: "an-defs-print-" + r.id,
                          disabled: dataLoadingId != null, onClick: () => void printDef(r) },
                        // G30 企业邮件报告：预览（只读）+ 测试发送（写）。定时发送不在行操作里——
                        // 它挂到 schedules.tsx 的 report_email 主体到点派发，行内再摆一枚是第二扇门。
                        ...(canRead ? [{ key: "email-preview", label: "邮件预览", testId: "report-email-preview-" + r.id,
                          onClick: () => void openPreview(r) }] : []),
                        ...(canSave ? [{ key: "email-test", label: "测试发送", testId: "report-email-test-" + r.id,
                          onClick: () => void openTestSend(r) }] : []),
                        // D693（缺口 A7）：按报告配置收件人/抄送（写位 analysis:update，与测试发送同口径）。
                        ...(canSave ? [{ key: "email-recipients", label: "收件人配置", testId: "report-email-recipients-" + r.id,
                          onClick: () => void openRecipients(r) }] : []),
                        ...(r.is_mine && canSave ? [{ key: "del", label: "删除", danger: true,
                          separatorBefore: true, testId: "an-defs-del-" + r.id,
                          onClick: () => confirmDelDef(r) }] : []),
                      ]} />) },
                ]} />
            )}
          </Card>
        </Col>

        <Col span={24}>
          <Card size="small" title="历史快照" data-testid="an-history">
            <HistoryTab projectId={pid} currentCaliber={caliber} testId="an-history" />
          </Card>
        </Col>

        <Col span={24}>
          <Card size="small" title="报表存档" data-testid="an-saved"
            extra={(
              <Button type="primary" icon={<PlusOutlined />} disabled={!canSave}
                onClick={() => setSaveOpen(true)} data-testid="an-saved-add">存当前视图</Button>
            )}>
            {reports.length === 0 ? (
              <EmptyState testId="an-saved-empty" title="还没有存档（存的是查询+展示配置，不是数据）" />
            ) : (
              <List size="small" dataSource={reports} rowKey={(r) => r.id}
                data-testid="an-saved-list"
                renderItem={(r) => (
                  <List.Item data-testid={"an-saved-" + r.id}
                    actions={[
                      <Popconfirm key="del" title="删这份存档？（不删它引用的用例/报告）"
                        onConfirm={() => void delReport(r.id)}
                        okText="确认删除" cancelText="取消">
                        <Button size="small" danger disabled={!canSave}
                          data-testid={"an-saved-del-" + r.id}>删</Button>
                      </Popconfirm>,
                    ]}>
                    <Space direction="vertical" size={2}>
                      <Typography.Text strong>{r.name}</Typography.Text>
                      <Typography.Text type="secondary" className="tp-text-sm">
                        存于 {fmtTime(r.created_at, { seconds: false }) ?? "—"}
                      </Typography.Text>
                    </Space>
                  </List.Item>
                )} />
            )}
          </Card>
        </Col>
      </Row>

      <Modal title="存当前视图" open={saveOpen} onOk={() => void saveReport()} okText="存档"
        cancelText="取消" okButtonProps={{ loading: saving, disabled: !saveName.trim() }}
        onCancel={() => setSaveOpen(false)}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          存的是当前查询与展示配置（用例趋势 {days} 天 / 交叉表按 {DIM_LABELS[dim]} / 计划趋势 {limit} 份），
          重开时按这份配置实时重查，不存快照数据。
        </Typography.Paragraph>
        <Input placeholder="存档名（必填）" value={saveName} onChange={(e) => setSaveName(e.target.value)}
          data-testid="an-saved-name" maxLength={200} />
      </Modal>

      {/* G09 构建器抽屉：保存后只重拉定义列表（口径目录按项目稳定，不重复请）。 */}
      {drawerOpen ? (
        <Suspense fallback={<Spin style={{ display: "block", margin: "40px auto" }} />}>
          <ReportDrawer projectId={pid} canUpdate={canSave} open={drawerOpen}
            initial={drawerInitial}
            onClose={() => setDrawerOpen(false)}
            onSaved={() => { void loadDefs(); }} />
        </Suspense>
      ) : null}

      {/* 查看数据 = /data 实时查的渲染（弹窗只是外壳，数据在打开那一刻已取到）。 */}
      <ModalShell size="lg" open={dataView != null}
        title={dataView ? "报表数据 · " + dataView.def.name : ""}
        desc="实时查询结果；要留底请在行操作里存为快照。"
        onCancel={() => setDataView(null)}
        footer={(
          <Space>
            {/* D610：弹窗里就地出打印件——数据已在这份 state 里，printDef 复用不重查。 */}
            {dataView ? (
              <Tooltip title="生成自包含 HTML 打印件，用浏览器打印（Ctrl+P）另存为 PDF；要图片请截屏">
                <Button data-testid="an-defs-print-modal" disabled={dataLoadingId != null}
                  onClick={() => void printDef(dataView.def)}>导出 PDF / 图片</Button>
              </Tooltip>
            ) : null}
            <Button onClick={() => setDataView(null)}>关闭</Button>
          </Space>
        )}>
        {dataView ? (
          <Suspense fallback={<Spin style={{ display: "block", margin: "40px auto" }} />}>
            <ReportChartTable data={dataView.data} chartType={dataView.def.chart_type}
              testId="an-defs-dataview"
              emptyPrimary={<Button onClick={() => setDataView(null)}>关闭</Button>} />
          </Suspense>
        ) : null}
      </ModalShell>

      {/* G30 邮件预览：只读，缺内容位后端降级 200+note（画说明条），真 403 才画 PermEmpty。 */}
      <ModalShell size="lg" open={previewState != null}
        title={previewState ? "邮件预览 · " + previewState.def.name : ""}
        desc="按报表定义现算现渲染的正文，这里只看不发；真发走「测试发送」或定时任务。"
        onCancel={() => setPreviewState(null)}
        footer={<Button onClick={() => setPreviewState(null)}>关闭</Button>}>
        {previewState?.status === "loading" ? (
          <Spin style={{ display: "block", margin: "40px auto" }} data-testid="report-email-preview-loading" />
        ) : previewState?.status === "locked" ? (
          <PermEmpty error={previewState.err} projectName={project?.name ?? ""}
            context="预览报表邮件正文" />
        ) : previewState?.status === "error" ? (
          <EmptyState variant="error" testId="report-email-preview-error"
            title="邮件预览没取到（本次请求失败）"
            primary={<Button icon={<ReloadOutlined />} onClick={() => void openPreview(previewState.def)}>重试</Button>} />
        ) : previewState?.data ? (
          <div>
            {/* 降级口径上屏：缺内容位/未出数时 markdown 为空，note 说明「不是 0」。 */}
            {previewState.data.note ? (
              <Alert type="warning" showIcon data-testid="report-email-preview-note"
                message={previewState.data.note} style={{ marginBottom: 12 }} />
            ) : null}
            <Space size={12} wrap style={{ marginBottom: 8 }}>
              <Typography.Text type="secondary" className="tp-text-sm">
                统计窗口：近 {previewState.data.days ?? "—"} 天
              </Typography.Text>
              <Typography.Text type="secondary" className="tp-text-sm">
                共 {previewState.data.scanned} 行
              </Typography.Text>
              {previewState.data.caliber_version ? (
                <Typography.Text type="secondary" className="tp-text-sm">
                  口径 {previewState.data.caliber_version}
                </Typography.Text>
              ) : null}
            </Space>
            {/* 正文是服务端按定义算好的 Markdown（report_email_services.render_email_digest）：
                用 ReactMarkdown 渲染成人话（EventCard/SkillTab 同款），不是把 ###/- 原样糊给用户。 */}
            {previewState.data.markdown ? (
              <div data-testid="report-email-preview-md" className="tp-text-sm"
                style={{ background: "var(--tp-bg-subtle, rgba(0,0,0,0.04))", padding: 12,
                  borderRadius: "var(--tp-radius-lg)", maxHeight: 420, overflowY: "auto" }}>
                <ReactMarkdown>{previewState.data.markdown}</ReactMarkdown>
              </div>
            ) : (
              <Typography.Text type="secondary" data-testid="report-email-preview-md">
                （正文为空：该报表未出数，见上方说明——不画 0。）
              </Typography.Text>
            )}
          </div>
        ) : null}
      </ModalShell>

      {/* G30 测试发送：按点名渠道真发一次；stub 恒 sent=False，回执逐条如实，绝不谎称发了。 */}
      <ModalShell size="md" open={testSend != null}
        title={testSend ? "测试发送 · " + testSend.def.name : ""}
        desc="只发显式点名的渠道；stub 模式（缺省）不真发，回执会如实标注。"
        onCancel={() => setTestSend(null)}
        footer={(<Space>
          <Button onClick={() => setTestSend(null)}>取消</Button>
          {/* 不置灰「未选渠道」：后端对空 channel_ids 回一条「未点名任何渠道，未发送」的诚实
              回执（不是静默 no-op）。让它可点 = 让那条诚实回执有入口，前端不替后端编造行为。 */}
          <Button type="primary" loading={testSend?.busy}
            data-testid="report-email-test-send-go" onClick={() => void doTestSend()}>发送</Button>
        </Space>)}>
        {testSend ? (
          <Space direction="vertical" size={12} style={{ width: "100%" }}>
            {/* 定时发送入口：不在这里直发（后端 report_email_send 是 http=None，只给
                schedule 派发）。指到定时任务页选「企业邮件报告」主体，到点自动发。 */}
            <Alert type="info" showIcon data-testid="report-email-schedule-hint"
              message={(<Space size={6} wrap>
                <span>要按周期自动发？去定时任务建一条「企业邮件报告」，到点自动把这份报表发到所选渠道。</span>
                <Button type="link" size="small" data-testid="report-email-goto-schedules"
                  onClick={() => nav("/schedules")}>去定时任务</Button>
              </Space>)} style={{ marginBottom: 8 }} />
            <div>
              <Typography.Text strong>选择渠道</Typography.Text>
              {channels?.error ? (
                <Alert type="warning" showIcon data-testid="report-email-channels-error"
                  message={"渠道列表加载失败：" + channels.error} style={{ marginTop: 6 }} />
              ) : (
                <Select mode="multiple" style={{ width: "100%", marginTop: 6 }}
                  placeholder={channels === null ? "渠道加载中…" : "选择要发送的渠道（可多选）"}
                  loading={channels === null} value={testSend.channelIds}
                  options={channels?.options ?? []} data-testid="report-email-channels"
                  onChange={(v) => setTestSend((s) => (s ? { ...s, channelIds: v } : s))} />
              )}
            </div>
            {/* 回执区：有 403 画 PermEmpty（外发腿不降级）；其余失败画重试；成功逐渠道如实。 */}
            {testSend.err ? (
              testSend.errKind === "forbidden" ? (
                <PermEmpty error={testSend.err} projectName={project?.name ?? ""}
                  context="测试发送报表邮件" />
              ) : (
                <EmptyState variant="error" testId="report-email-test-error"
                  title="测试发送失败（本次请求失败）"
                  primary={<Button icon={<ReloadOutlined />} onClick={() => void doTestSend()}>重试</Button>} />
              )
            ) : testSend.out ? (
              <div>
                {testSend.out.stub ? (
                  <Alert type="info" showIcon data-testid="report-email-stub-banner"
                    message="stub 模式：以下渠道未真实发送，回执 sent 均为「否」。" style={{ marginBottom: 8 }} />
                ) : null}
                // rowKey：点名渠道时 channel_id 唯一；未点名渠道后端只回一条 channel_id 空串，
                // 落固定键 "none"（同一种回执最多一条，不会撞键）。
                <List size="small" data-testid="report-email-test-results"
                  dataSource={testSend.out.results} rowKey={(c) => c.channel_id || "none"}
                  renderItem={(c) => (
                    <List.Item>
                      <Space direction="vertical" size={0}>
                        <Space size={6}>
                          <Typography.Text strong>{c.name || c.channel_id || "（未点名渠道）"}</Typography.Text>
                          {c.type ? (
                            <Tag>{channelTypeLabel(c.type)}</Tag>
                          ) : null}
                          <Tag color={c.sent && c.ok ? "green" : c.sent ? "orange" : "default"}
                            data-testid={"report-email-result-sent-" + (c.channel_id || "none")}>
                            {c.sent ? (c.ok ? "已发送" : "发送但失败") : "未发送"}
                          </Tag>
                        </Space>
                        {c.error ? (
                          <Typography.Text type="secondary" className="tp-text-sm"
                            data-testid={"report-email-result-error-" + (c.channel_id || "none")}>
                            {c.error}
                          </Typography.Text>
                        ) : null}
                      </Space>
                    </List.Item>
                  )} />
              </div>
            ) : null}
          </Space>
        ) : null}
      </ModalShell>
      {/* D693（缺口 A7）：按报告配置收件人/抄送。未配置 = 空列表，发送回落渠道 config 的 to_addr。
          邮箱用 Select mode=tags 自由输入（后端 _clean_emails 校验形状，坏值 422 画出来）。 */}
      <ModalShell size="md" open={recipients != null}
        title={recipients ? "收件人配置 · " + recipients.def.name : ""}
        desc="为这份报表单独配置收件人/抄送；留空则回落到所选渠道默认收件人。"
        onCancel={() => setRecipients(null)}
        footer={(<Space>
          <Button onClick={() => setRecipients(null)}>取消</Button>
          <Button type="primary" loading={recipients?.busy}
            data-testid="report-email-recipients-save" onClick={() => void doSaveRecipients()}>保存</Button>
        </Space>)}>
        {recipients ? (
          recipients.err ? (
            <EmptyState variant="error" testId="report-email-recipients-error"
              title="收件人配置加载/保存失败"
              primary={<Button icon={<ReloadOutlined />} onClick={() => void openRecipients(recipients.def)}>重试</Button>} />
          ) : (
            <Space direction="vertical" size={12} style={{ width: "100%" }}>
              <div>
                <Typography.Text strong>收件人</Typography.Text>
                <Select mode="tags" style={{ width: "100%", marginTop: 6 }}
                  placeholder="输入邮箱后回车，可多个" value={recipients.recipients}
                  data-testid="report-email-recipients-input"
                  onChange={(v) => setRecipients((s) => (s ? { ...s, recipients: v } : s))} />
              </div>
              <div>
                <Typography.Text strong>抄送</Typography.Text>
                <Select mode="tags" style={{ width: "100%", marginTop: 6 }}
                  placeholder="输入邮箱后回车，可多个" value={recipients.cc}
                  data-testid="report-email-cc-input"
                  onChange={(v) => setRecipients((s) => (s ? { ...s, cc: v } : s))} />
              </div>
              <Typography.Text type="secondary" className="tp-text-sm">
                留空 = 不单独配置，发送时回落到所选渠道默认收件人。
              </Typography.Text>
            </Space>
          )
        ) : null}
      </ModalShell>
    </div>
  );
}

// 0129/0131 外壳：三块工作区（分析看板 = 原 D343 看板，保持默认与既有锚点不变；
// 项目统计 = MS 四类用例统计/分析与历史报表；企业报表 = 定义/预览/测试发送/定时调度）。
function AnalysisShell() {
  const { project } = useAuth();
  const [mode, setMode] = useState<"dashboard" | "project-stat" | "enterprise">("dashboard");
  return (
    <>
      <div style={{ marginBottom: 12 }}>
        <Segmented data-testid="an-mode" value={mode}
          onChange={(v) => setMode(v as "dashboard" | "project-stat" | "enterprise")}
          options={[
            { value: "dashboard", label: "分析看板" },
            { value: "project-stat", label: "项目统计" },
            { value: "enterprise", label: "企业报表" },
          ]} />
      </div>
      {mode === "dashboard" ? <AnalysisWorkbench /> : mode === "project-stat" ? (
        <Suspense fallback={<Spin style={{ display: "block", margin: "40px auto" }} />}>
          <ProjectStatistics projectId={project!.id} projectName={project!.name} />
        </Suspense>
      ) : (
        <Suspense fallback={<Spin style={{ display: "block", margin: "40px auto" }} />}>
          <EnterpriseReports projectId={project!.id} />
        </Suspense>
      )}
    </>
  );
}

export default function AnalysisPage() {
  return (
    <div data-testid="page-analysis" className="tp-fill-stack">
      <PageHead title="分析"
        desc="用例趋势、用例数交叉分析与计划通过率跨计划序列（我方扩展）；存的是查询配置，不存快照。" />
      <ProjectGate>
        <AnalysisShell />
      </ProjectGate>
    </div>
  );
}
