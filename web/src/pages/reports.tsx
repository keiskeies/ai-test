// 报告中心（T22，§11.4.15）：时间（默认近 7 天）/场景/触发/执行人/环境/结果筛选 +
// 通过率环形进度 + 「含调试」开关（默认关——Review Focus 11：报告是结论，调试去运行记录页）。
// 诚实条款：没有批量删除——后端没有报告删除端点（执行记录是审计事实，§14），
// 计划里的「批量[删除]」随现实修正为不做，不做假按钮。
// 契约（nav.spec 钉）：根节点 data-testid="page-reports" + PageHead 标题「报告中心」。
import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Button, Progress, Select, Space, Switch, Tag, Tooltip, Typography } from "antd";
import { ReloadOutlined } from "../ui/icons";
import type { ColumnsType } from "antd/es/table";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import ListPanel from "../ui/ListPanel";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import StatusDot, { toneOfTagColor } from "../ui/StatusDot";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { reportApi, type ReportRow } from "../api/report";
import { sceneApi } from "../api/scene";
import { get } from "../api/client";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import type { Option } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, columnsScrollX, emptyFilter, isFilterEmpty } from "../shared/listFilters";
import type { ColumnChoice, FilterDoc } from "../shared/listFilters";
import { SELECTABLE_TRIGGERS, STATUSES, SUBJECT_TYPES, TRIGGERS, vocabMeta } from "../shared/runVocab";
import { pctAttr, ratePctNum } from "../shared/passRate";
import { tokensFor } from "../theme";
import { useTheme } from "../ui/themeMode";
import { useNavigate } from "react-router-dom";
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

/** 近 N 天的 since（UTC ISO，后端 _parse_iso 认 naive=UTC 口径，R62）。 */
function daysAgoIso(days: number): string {
  const d = new Date(Date.now() - days * 86400_000);
  return d.toISOString().replace("Z", "").replace(/:\d{2}\.\d{3}$/, "");
}

// D215：列设置面板要露的列（key 与下方 columns 的 key 逐字对上，对不上就是「面板能勾、
// 表头不动」的假把手——reports.test.tsx 的列设置用例钉这一环）。
// 2026-12-03 交互规范 §7：首屏含操作列 ≤8 → 「步骤 / 耗时」默认收起（通过率环已经
// 把「这次跑得怎么样」说完了，规模与毫秒数是钻细节时才要看的第二眼）。两处都要写
// defaultHidden，只写列不写这里 = 列设置勾不到，只写这里不写列 = 面板与表头各说一套。
const REPORT_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "对象" },
  { key: "trigger", label: "触发" },
  { key: "status", label: "结果" },
  { key: "pass", label: "通过率" },
  { key: "steps", label: "步骤", defaultHidden: true },
  { key: "elapsed", label: "耗时", defaultHidden: true },
  { key: "env", label: "环境" },
  { key: "creator", label: "执行人" },
  { key: "time", label: "开始时间" },
];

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

function ReportsWorkbench() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const nav = useNavigate();
  const [items, setItems] = useState<ReportRow[]>([]);
  // D47-b：页码分页（current/size/total）替换「加载更多」游标追加。一页只许有一个
  // 「我在第几页」的真相——按钮和页码并存就是两把尺子，后端拿 400 禁的正是这个。
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [envs, setEnvs] = useState<EnvRow[]>([]);
  const [sceneOpts, setSceneOpts] = useState<Array<{ value: string; label: string }>>([]);
  const [members, setMembers] = useState<Array<{ user_id: string; name: string | null; account: string | null }>>([]);
  const [f, setF] = useState<Filters>({ days: 7, subject: "", includeDebug: false });
  // D215：高级搜索条件（D47-a 三件套）+ 列偏好（列设置的落盘在 useColumnPrefs）。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs("report", REPORT_COL_CHOICES.map((c) => c.key));
  // 任一筛选变化必回第 1 页：停在第 7 页改筛选，落的是新条件下无关的切片甚至空页，
  // 和换档位是同一个 hazard（listPagination.tsx 注释③）。七个筛选只有 patch 这一个写入口，
  // 回页就钉在这唯一入口处，测试从第 3 页改筛选钉它。
  const patch = (p: Partial<Filters>): void => { setF((old) => ({ ...old, ...p })); setCurrent(1); };
  // D215：高级搜索是第八类筛选，同样从唯一入口回第 1 页（不另开一条不回页的旁路）。
  const patchAdv = (next: FilterDoc): void => { setAdvFilter(next); setCurrent(1); };
  // 快捷筛选收进弹层后的三件事：① 生效条数（按钮上直接显示，不用点开才知道筛了什么）；
  // ② 重置；③ 默认值只有 days=7，其余空 —— 与「是否生效」同一份判断，不再抄第二套条件。
  const quickActive = [
    f.days !== 7, !!f.subject, !!f.subjectType, !!f.trigger,
    !!f.status, !!f.envId, !!f.createdBy, f.includeDebug,
  ].filter(Boolean).length;
  const resetQuick = (): void => { setF({ days: 7, subject: "", includeDebug: false }); setCurrent(1); };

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

  // D127 的教训换了形态仍然成立：load 读 current/pageSize 并把它们放进依赖，但 load
  // 自己绝不写 current/pageSize（只有 pager 回调和 patch 写），所以取数落地不会重建
  // load、不会重跑下面的 effect——点一次页码恰好一条请求，没有多余的「回第 1 页」重置。
  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setFailed(false);
    try {
      const q: Record<string, unknown> = { project_id: pid, size: pageSize, current };
      if (f.days > 0) q.since = daysAgoIso(f.days);
      if (f.subject) q.subject_id = f.subject;
      if (f.subjectType) q.subject_type = f.subjectType;
      if (f.trigger) q.trigger = f.trigger;
      if (f.status) q.status = f.status;
      if (f.envId) q.env_id = f.envId;
      if (f.createdBy) q.created_by = f.createdBy;
      if (f.includeDebug) q.include_debug = true;
      // D215：空条件不上线（与 keyword/since 同口径）；非空才拼 filter JSON 串。
      if (!isFilterEmpty(advFilter)) q.filter = JSON.stringify(advFilter);
      const r = await reportApi.list(q as Parameters<typeof reportApi.list>[0]);
      setItems(r.items);
      // total 只从响应来，永不由 items.length 客户端现攒（页内行数不是总数）。
      // 缺键（游标式响应）→ null → ListPager 整块不渲染。
      setTotal(r.total ?? null);
    } catch {
      setFailed(true);
      // 失败不留谎脚注：total 清空，不许在空表上面挂一条陈旧的「共 N 条」。
      setItems([]);
      setTotal(null);
    } finally { setLoading(false); }
  }, [pid, f, advFilter, current, pageSize]);

  useEffect(() => { void load(); }, [load]);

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

  const cols: Array<ColumnsType<ReportRow>[number] & { defaultHidden?: boolean }> = applyColumnPrefs([
    { title: "对象", dataIndex: "subject_name", key: "name", render: (v: string, r) => (
      // D141：ReportListItemOut.subject_name 是 str（report_services.py `class ReportListItemOut` = 52），
      // 旧兜底「…已删除」类型上进不来、语义也是假的，删。
      <a data-testid="reports-row-link" onClick={() => nav("/reports/" + r.id)}>
        {v}
      </a>) },
    { title: "触发", dataIndex: "trigger", key: "trigger", width: 96, render: (v: string) => {
        // 徽标查 TRIGGERS 全表：它报的是「这条 run 当时是怎么起来的」，库里既然存了
        // webhook 就得照实画出来（查 SELECTABLE_TRIGGERS 会把它降级成 "? webhook"，
        // 那是把已发生的事演成不认识——筛选才需要裁承诺面，见下面 :168 与 runVocab.ts）。
        const m = TRIGGERS[v] ?? { icon: "?", label: v, color: "default" as const };
        return <Tag data-testid="report-trigger" color={m.color}>{m.icon + " " + m.label}</Tag>;
      } },
    { title: "结果", dataIndex: "status", key: "status", width: 104, render: (v: string) => {
        const m = vocabMeta(STATUSES, v);
        return <StatusDot testId="report-status" tone={toneOfTagColor(m.color)}>{m.label}</StatusDot>;
      } },
    // 数字列右对齐 + 等宽：92/100/7 三种位数混排时，左对齐会让小数点逐行漂移。
    { title: "通过率", dataIndex: "pass_rate", key: "pass", width: 92, align: "right",
      render: (v: number | null) => <PassRing rate={v} /> },
    { title: "步骤", key: "steps", width: 72, align: "right", defaultHidden: true, render: (_, r) => (
      // stats.total = 顶层步骤数（§11.4.15 的「步骤」列口径：看规模，不是叶子计数）
      <Typography.Text data-testid="report-steps" className="tp-mono">
        {typeof r.stats?.total === "number" ? r.stats.total : "—"}
      </Typography.Text>) },
    { title: "耗时", dataIndex: "elapsed_ms", key: "elapsed", width: 92, align: "right",
      defaultHidden: true, render: (v: number | null) => (
      <Typography.Text className="tp-text-sm tp-num">{v == null ? "—" : v + " ms"}</Typography.Text>) },
    { title: "环境", dataIndex: "env_name", key: "env", width: 104, render: (v: string | null) => v ?? "—" },
    { title: "执行人", dataIndex: "created_by_name", key: "creator", width: 104, render: (v: string | null) => v ?? "—" },
    { title: "开始时间", dataIndex: "started_at", key: "time", width: 168, render: (v: string | null) => (
      <Typography.Text className="tp-text-sm" data-testid="report-time">{fmtTime(v) ?? "—"}</Typography.Text>) },
    // 行操作（2026-12-03 交互规范 §3）：报告没有行内写操作（后端无删除端点，见文件头
    // 诚实条款），所以只有一个主操作「打开」、不画 ⋯。行本身仍可点/双击进详情，
    // 这枚钮是给「用键盘/鼠标明确点一下」的人的第二个入口。
    { title: "", key: "ops", width: 96, fixed: "right", render: (_, r) => (
      <RowActions testId="reports-row-actions"
        primary={{ label: "打开", testId: "reports-row-open", onClick: () => nav("/reports/" + r.id) }} />
    ) },
  ], colPref);

  return (
    <div className="tp-fill tp-fill-body" data-testid="reports-body">
      <ListPanel toolbar={(<>
      {/* D215：D47-a 三件套 + 七个快捷筛选**同一条线**（2026-11-26 统一）：
          筛选在左、动作（刷新）在右。高级搜索是「任意组合」，快捷筛选是「常用一刀」。 */}
      <ListToolbar
        projectId={pid} viewType="report"
        filter={advFilter} onFilterChange={patchAdv}
        quickSearch
        valueOptions={filterValueOptions}
        allColumns={REPORT_COL_CHOICES} columnPref={colPref} onColumnPrefChange={setColPref}
        canSaveView={can(perms, "search:view:create")}
        canDeleteView={can(perms, "search:view:delete")}
        extra={(
          <Tooltip title="刷新"><Button icon={<ReloadOutlined />} data-testid="reports-refresh"
            aria-label="刷新" loading={loading} onClick={() => void load()} /></Tooltip>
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
        <Select data-testid="reports-filter-status" style={{ width: 128 }} allowClear placeholder="结果"
          value={f.status} onChange={(v) => patch({ status: v })}
          options={Object.entries(STATUSES).map(([k, v]) => ({ value: k, label: v.label }))} />
        <Select data-testid="reports-filter-env" style={{ width: 132 }} allowClear placeholder="环境"
          value={f.envId} onChange={(v) => patch({ envId: v })}
          options={envs.map((e) => ({ value: e.id, label: e.name }))} />
        <Tooltip title="按项目成员筛（名单是项目全员，不限于当前已加载的结果）；全员名单在系统设置里看">
          <Select data-testid="reports-filter-creator" style={{ width: 132 }} allowClear showSearch
            placeholder="执行人" value={f.createdBy} onChange={(v) => patch({ createdBy: v })}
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
      </>)}>
      <AdminTable<ReportRow>
          rowKey="id" loading={loading} columns={cols} dataSource={items}
          // 表宽现算（交互规范 §7）：默认收了两列后写死的 1080 会把多出的那一截灌进
          // 唯一没有宽的「对象」列，藏列等于白藏；0 = 本页没有勾选列，200 是对象列的下限。
          pagination={false} scroll={{ x: columnsScrollX(cols, 0, 200) }}
          onRow={(r) => ({
            "data-testid": "reports-row", "data-trigger": r.trigger,
            style: { cursor: "pointer" },
            onClick: () => nav("/reports/" + r.id),
          } as React.HTMLAttributes<HTMLTableRowElement> & { "data-trigger": string })}
          locale={{ emptyText: failed ? (
            /* 三态各有各的语气（§6.5）：取不到 ≠ 没有——这句必须只说「取不到」，
               与上方 reports-failed 警告同义，不许混进下面两条「确实没有」的文案。 */
            <EmptyState variant="error" title="暂时取不到报告" />
          ) : (
            <EmptyState variant={quickActive > 0 ? "filtered" : "first"}
              title={f.includeDebug ? "这个条件下还没有报告——跑一次场景就有了"
                : "还没有报告（调试运行默认不显示，右上角「含调试」可看）"} />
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
        desc="场景与 UI 执行的报告归档；调试运行默认不入榜，右上角「含调试」可看。" />
      <ProjectGate>
        <ReportsWorkbench />
      </ProjectGate>
    </div>
  );
}
