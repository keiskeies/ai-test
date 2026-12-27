// 计划报告中心（缺口③，跨计划中心；后端 GET /plan-reports = testplan plan_report_cross_list）。
//
// 本页五条命门口径（写错就是假门/谎数，逐条对后端）：
// ① 数字只进不出：七个计数 + 两率**全部从行直读直画**（后端 _report_row 纯函数投影，
//    分母恒 total、空报告 0.0 不是 1.0）。页面一条除法都不做；百分数换算只走 shared/passRate
//    的 ratePct（唯一算式副本），外壳不再 round 一遍（6b 状态卡 V1 变异教训）。
// ② 行 = 报告头 + 所属计划名 + 创建人姓名（后端一次批量解析，零逐行 join）。plan_name 为
//    null = 历史遗留孤儿报告（计划已删），画「—」不编名；created_by_name 同理。
// ③ 三个筛选项 name/test_plan_name/creator 全可空（= 不过滤），后端 LIKE 模糊 + 组合 AND。
//    筛不到回**空集**不是 404（空列表是合法答案）；空态分三路：取数失败 / 筛空 / 从来没有。
// ④ 分页 = 页码制（current/size，PlanReportCrossListIn 逐字），后端 paginate_page 钳 size
//    1..200，本端点压根没有 cursor——请求永远不许带 cursor 键。换档位回第 1 页（ListPager 口径）。
// ⑤ 权限位：读门 testplan:report:read——无 :read **不发一条请求**、表格不渲染（PermEmpty）；
//    删除走 **:delete**，缺位不渲染（不是禁用）。点行进 /plan-reports/:id 详情（本页只列不析）。
// 契约（nav.spec 将来钉）：根节点 data-testid="page-plan-reports" + PageHead 标题「计划报告」。
import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Input, Space, Tag, Tooltip, message, Modal } from "antd";
import type { ColumnsType } from "antd/es/table";
import { DeleteOutlined, FileTextOutlined, ReloadOutlined } from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import ListPanel from "../ui/ListPanel";
import AdminTable from "../ui/AdminTable";
import RowActions, { type RowOperatorItem } from "../ui/RowActions";
import EmptyState from "../ui/EmptyState";
import PermEmpty from "../components/PermEmpty";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import { planApi, type PlanReportCrossRow } from "../api/plan";
import { PLAN_DISPLAY, PLAN_REPORT_TRIGGER_LABEL, TRIGGERS } from "../shared/runVocab";
import { fmtDuration } from "../shared/numfmt";
import { fmtTime } from "../shared/timefmt";
import { ratePct } from "../shared/passRate";
import { ListPager } from "../shared/listPagination";
import { useServerList } from "../shared/useServerList";
import { applyColumnPrefs, columnsScrollX, type ColumnChoice } from "../shared/listFilters";
import { ColumnSettingsPopover, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { SELECT_COL_WIDTH } from "../ui/useRowSelect";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { useNarrowLayout } from "../ui/useNarrowLayout";

// 筛选项三件套（MS QueryTestPlanReportRequest 的前三个字段：name/testPlanName/creator）。
type Filters = { name: string; testPlanName: string; creator: string };
const EMPTY_FILTERS: Filters = { name: "", testPlanName: "", creator: "" };

// D722 对齐 MeterSphere 2.10 测试跟踪→报告页的列集与列名：
//   名称 / 测试计划名称 / 创建人 / 创建时间 / 触发方式 / 状态 / 运行耗时(s) / 通过率 / 操作。
// R2 D830：线上 MS 该页默认 8 数据列 + 勾选 + 操作 = 10 格，与本站「首屏可见列
// （含勾选列与操作列）≤ 8」硬门（AGENTS.md §6）冲突。取 MS 的列集与相对列序，
// 按本站硬门把辅助性的「创建人」「创建时间」两列默认收起（列设置里可勾回）：
// 首屏 = 名称 / 测试计划名称 / 状态 / 触发方式 / 运行耗时(s) / 通过率 6 数据列
// + 勾选 + 操作 = 8 格。
// 本页原本还有用例数 / 通过 / 失败 / 执行率四列；MS 没有，默认收起但列设置里仍可勾回。
// 面板 label 必须与表头 title 逐字一致（同一个列的两种叫法是本仓踩过的坑）。
const PLAN_REPORT_COL_CHOICES: ColumnChoice[] = [
  // R2 D830：列设置顺序按线上 MS（#/track/testPlan/reportList，1440 实测）排。
  { key: "name", label: "名称" },
  { key: "plan_name", label: "测试计划名称" },
  { key: "created_by_name", label: "创建人", defaultHidden: true },
  { key: "created_at", label: "创建时间", defaultHidden: true },
  { key: "trigger_mode", label: "触发方式" },
  { key: "status", label: "状态" },
  { key: "elapsed_ms", label: "运行耗时(s)" },
  { key: "pass_rate", label: "通过率" },
  { key: "total", label: "用例数", defaultHidden: true },
  { key: "passed", label: "通过", defaultHidden: true },
  { key: "failed", label: "失败", defaultHidden: true },
  { key: "execute_rate", label: "执行率", defaultHidden: true },
  { key: "ops", label: "操作" },
];
const PLAN_REPORT_COL_KEYS = PLAN_REPORT_COL_CHOICES.map((c) => c.key);

function statusTag(status: string) {
  const m = PLAN_DISPLAY[status];
  // 词表外的状态画原码（陌生值不编友好话——与后端 notify/template.REPORT_STATUS_LABEL 同纪律）。
  return m ? <Tag color={m.color}>{m.label}</Tag> : <Tag>{status}</Tag>;
}

function PlanReportsWorkbench() {
  const nav = useNavigate();
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canRead = can(perms, "testplan:report:read");
  const canDelete = can(perms, "testplan:report:delete");
  const canUpdate = can(perms, "testplan:report:update");

  const [current, setCurrent] = useState(1);
  const [size, setSize] = useState(50);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  // 0135：行内改名 + 批量删除
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  // D722：列设置偏好（首次引入 plan_report_list 键，无历史偏好可兼容）。
  const [colPref, setColPref] = useColumnPrefs("plan_report_list", PLAN_REPORT_COL_KEYS);

  // query 必须 memo 化（useServerList 靠引用变不发请求）；筛选项空串归一成 undefined。
  const query = useMemo(() => ({
    current, size,
    name: filters.name.trim() || undefined,
    test_plan_name: filters.testPlanName.trim() || undefined,
    creator: filters.creator.trim() || undefined,
  }), [current, size, filters]);

  const { rows, total, loading, error, reload } = useServerList<PlanReportCrossRow, typeof query>({
    query,
    enabled: canRead,
    load: (q) => planApi.reportCrossList(pid, q).then((p) => ({ items: p.items, total: p.total ?? null })),
    errorText: (e) => (e instanceof ApiErr ? e.message : "报告列表没取到"),
  });

  const hasFilter = Boolean(filters.name.trim() || filters.testPlanName.trim() || filters.creator.trim());

  const openDetail = useCallback((r: PlanReportCrossRow) => {
    nav("/plan-reports/" + r.id + "?from=plan-reports");
  }, [nav]);

  const remove = useCallback((r: PlanReportCrossRow) => {
    Modal.confirm({
      title: `删除报告「${r.name}」？`,
      content: "报告头与它的明细行同事务删除，别的报告不受影响。此操作不可恢复。",
      okText: "删除", okButtonProps: { danger: true }, cancelText: "取消",
      onOk: async () => {
        await planApi.deleteReport(r.id, { project_id: pid });
        message.success("报告已删除");
        await reload();
      },
    });
  }, [pid, reload]);

  const saveRename = useCallback(async (r: PlanReportCrossRow) => {
    const name = editName.trim();
    if (!name) { message.warning("报告名不能为空"); return; }
    if (name === r.name) { setEditingId(null); return; }
    setRenaming(true);
    try {
      await planApi.renameReport(r.id, { project_id: pid, name });
      message.success("报告已改名");
      setEditingId(null);
      await reload();
    } catch { /* client 已 toast */ } finally { setRenaming(false); }
  }, [editName, pid, reload]);

  const batchDelete = useCallback(() => {
    if (!selected.length) return;
    Modal.confirm({
      title: `删除所选 ${selected.length} 份报告？`,
      content: "每份报告的头与明细同事务删除，别的报告不受影响。此操作不可恢复。",
      okText: "删除", okButtonProps: { danger: true }, cancelText: "取消",
      onOk: async () => {
        setBatchBusy(true);
        try {
          const out = await planApi.batchDeleteReports(pid, selected);
          message.success(`已删除 ${out.deleted} 份` + (out.skipped ? `（跳过 ${out.skipped} 份）` : ""));
          setSelected([]);
          await reload();
        } finally { setBatchBusy(false); }
      },
    });
  }, [pid, reload, selected]);

  const columns: Array<ColumnsType<PlanReportCrossRow>[number] & { defaultHidden?: boolean }> = useMemo(() => {
    const cols: Array<ColumnsType<PlanReportCrossRow>[number] & { defaultHidden?: boolean }> = [
      // R2 D830：列对象按线上 MS 列序（名称 → 测试计划名称 → 创建人 → 创建时间 →
      // 触发方式 → 状态 → 运行耗时(s) → 通过率 → 操作）排；defaultHidden 与
      // PLAN_REPORT_COL_CHOICES 同一批（创建人/创建时间默认收起，守本站 ≤8 硬门）。
      { title: "名称", dataIndex: "name", key: "name", width: 220,
        render: (_v, r) => (editingId === r.id ? (
          <Space size={4} data-testid={"plan-report-rename-cell-" + r.id}>
            <Input size="small" defaultValue={r.name} maxLength={200} autoFocus
              data-testid={"plan-report-rename-input-" + r.id}
              onChange={(e) => setEditName(e.target.value)}
              onPressEnter={() => void saveRename(r)} />
            <Button size="small" type="primary" loading={renaming}
              data-testid={"plan-report-rename-save-" + r.id}
              onClick={() => void saveRename(r)}>保存</Button>
            <Button size="small" data-testid={"plan-report-rename-cancel-" + r.id}
              onClick={() => setEditingId(null)}>取消</Button>
          </Space>
        ) : (
          <a data-testid={`plan-report-row-name-${r.id}`} onClick={() => openDetail(r)}>{r.name}</a>
        )) },
      { title: "测试计划名称", dataIndex: "plan_name", key: "plan_name", width: 160,
        // 孤儿报告（计划已删）plan_name 为 null：画「—」不编名（口径②）。
        render: (v: string | null) => (v ?? "—") },
      // R2 D830：线上 MS 的「创建人」「创建时间」默认可见；本站为守 ≤8 硬门默认收起
      // （列设置里可勾回），列对象与清单两边同标 defaultHidden。
      { title: "创建人", dataIndex: "created_by_name", key: "created_by_name", width: 110, defaultHidden: true,
        render: (v: string | null) => (v ?? "—") },
      { title: "创建时间", dataIndex: "created_at", key: "created_at", width: 170, defaultHidden: true,
        render: (v: string | null) => (fmtTime(v) ?? "—") },
      { title: "触发方式", dataIndex: "trigger_mode", key: "trigger_mode", width: 100,
        // 0135：触发方式（manual/schedule/agent）；空键/空值 = 当时没记过，画「—」不编「手动」。
        render: (v: string | null | undefined) => {
          if (!v) return "—";
          const m = TRIGGERS[v];
          // MS 计划报告列表该列是「手动触发」「定时任务」纯文字（无 icon），见词表注释。
          const planLabel = PLAN_REPORT_TRIGGER_LABEL[v];
          return <span data-testid={"plan-report-trigger-" + v}>{planLabel ?? (m ? m.icon + " " + m.label : v)}</span>;
        } },
      { title: "状态", dataIndex: "status", key: "status", width: 100,
        render: (v: string) => statusTag(v) },
      // D722：MS 列头逐字是「运行耗时(s)」；render 仍走 fmtDuration（实测 1.2 s，既有测试钉着）。
      { title: "运行耗时(s)", dataIndex: "elapsed_ms", key: "elapsed_ms", width: 100,
        // 0135：执行容器耗时；null/缺键 = 没有可算的 run 窗口（事后快照/仅人工），画「—」。
        render: (v: number | null | undefined) => (v == null ? "—" : fmtDuration(v)) },
      // 两率只走 ratePct（唯一算式副本），外壳不重算（口径①）。
      // R2 D830：MS 默认显示通过率（1440 实测在首屏）→ 去 defaultHidden。
      { title: "通过率", dataIndex: "pass_rate", key: "pass_rate", width: 100,
        render: (v: number) => ratePct(v) },
      { title: "用例数", dataIndex: "total", key: "total", width: 90, defaultHidden: true,
        render: (v: number) => String(v) },
      { title: "通过", dataIndex: "passed", key: "passed", width: 80, defaultHidden: true,
        render: (v: number) => String(v) },
      { title: "失败", dataIndex: "failed", key: "failed", width: 80, defaultHidden: true,
        render: (v: number) => String(v) },
      { title: "执行率", dataIndex: "execute_rate", key: "execute_rate", width: 100, defaultHidden: true,
        render: (v: number) => ratePct(v) },
    ];
    // MeterSphere 原版 operator-width="110px"：查看报告（primary 圆形）+ 删除（danger 圆形）。
    // 重命名是 MS 该页没有、我方已有的能力，保留在 ⋯ 菜单里（testplan:report:update）。
    cols.push({ title: "操作", key: "ops", width: 110, fixed: "right",
      render: (_v, r) => {
        const ops: RowOperatorItem[] = [
          {
            key: "view", label: "查看报告", icon: <FileTextOutlined />, tone: "primary" as const,
            testId: `plan-report-view-${r.id}`, onClick: () => openDetail(r),
          },
          ...(canDelete ? [{
            key: "delete", label: "删除", icon: <DeleteOutlined />, tone: "danger" as const,
            testId: `plan-report-delete-${r.id}`, onClick: () => remove(r),
          }] : []),
        ];
        const items = canUpdate ? [{
          key: "rename", label: "重命名", testId: `plan-report-rename-${r.id}`,
          onClick: () => { setEditingId(r.id); setEditName(r.name); },
        }] : [];
        return <RowActions testId={`plan-report-row-actions-${r.id}`} operators={ops} items={items} />;
      } });
    return cols;
  }, [openDetail, remove, canDelete, canUpdate, editingId, editName, renaming, saveRename]);

  // 列设置（D722）：表头、列设置面板与 scroll.x 三处必须同一套「过完偏好的列」。
  // R2 D830：窄档收列（先例：D813 接口报告 / D788 uiCases / D812 性能用例）。
  // 真浏览器实测（web/.tmp/track/r2-planreports-measure.mjs，改后默认列集）：
  //   1440 展开容器 1246 / 折叠 1352、1280 1086 / 1192 都装得下；
  //   1152 展开 958 差 4、1024 展开 830 差 132、1024 折叠 936 差 26。
  //   ≤1439 先收「触发方式」100 ⇒ 862（1152 两态、1024 折叠过）；
  //   ≤1200 再收「运行耗时(s)」100 ⇒ 762（1024 展开 830 也过）。
  // 两列都是非结论轴的辅助信息（结论轴是状态 / 通过率），与「辅助列先让位」同口径。
  const narrowCols = useNarrowColumns();
  const narrowLayout = useNarrowLayout();
  const shownCols = useMemo(() => {
    const hiddenByWidth = new Set<string>();
    if (narrowCols) hiddenByWidth.add("trigger_mode");
    if (narrowLayout) hiddenByWidth.add("elapsed_ms");
    const base = hiddenByWidth.size
      ? columns.filter((c) => !hiddenByWidth.has(String(c.key)))
      : columns;
    return applyColumnPrefs(base, colPref);
  }, [columns, colPref, narrowCols, narrowLayout]);

  if (!canRead) {
    return <PermEmpty error={new ApiErr("insufficient_permission", "缺少权限：testplan:report:read", 403,
      { perm: "testplan:report:read" })} projectName={project?.name ?? "当前项目"} context="计划报告中心" />;
  }

  return (
    <div className="tp-fill tp-fill-body" data-testid="plan-reports-body">
      <ListPanel toolbar={(
        <>
          {error && <Alert type="error" showIcon style={{ marginBottom: 12 }} message={error} />}
          <Space wrap>
            <Input.Search allowClear placeholder="报告名称" value={filters.name} style={{ width: 200 }}
              onChange={(e) => { setFilters((f) => ({ ...f, name: e.target.value })); setCurrent(1); }} />
            <Input.Search allowClear placeholder="所属计划" value={filters.testPlanName} style={{ width: 200 }}
              onChange={(e) => { setFilters((f) => ({ ...f, testPlanName: e.target.value })); setCurrent(1); }} />
            <Input.Search allowClear placeholder="创建人" value={filters.creator} style={{ width: 160 }}
              onChange={(e) => { setFilters((f) => ({ ...f, creator: e.target.value })); setCurrent(1); }} />
            <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
              onClick={() => void reload()} /></Tooltip>
            <ColumnSettingsPopover allColumns={PLAN_REPORT_COL_CHOICES} pref={colPref} onChange={setColPref} />
            {canDelete && selected.length > 0 && (
              <Button danger loading={batchBusy} data-testid="plan-reports-batch-delete"
                onClick={batchDelete}>删除所选（{selected.length}）</Button>
            )}
          </Space>
        </>
      )}>
        <AdminTable<PlanReportCrossRow> rowKey="id" loading={loading} dataSource={rows} columns={shownCols}
          rowSelection={canDelete ? {
            selectedRowKeys: selected,
            onChange: (keys) => setSelected(keys.map(String)),
          } : undefined}
          // D722：原 canDelete ? 1 : 0 是错值（勾选列实际 72，见 useRowSelect.SELECT_COL_WIDTH）。
          // 弹性下限传 0：本页「名称」列自己写了 width: 220（reports.tsx 的模板名称列不写宽，
          // 才需要 200 的 NAME_FLOOR）。再传 220 等于把名称列算两遍——实测 1280 会多出
          // 106px 横向滚动（1192 > 1086）。
          scroll={{ x: columnsScrollX(shownCols, canDelete ? SELECT_COL_WIDTH : 0, 0) }}
          locale={{ emptyText: (
            <EmptyState
              variant={error ? "error" : hasFilter ? "filtered" : "first"}
              title={error ? "报告没取到"
                : hasFilter ? "当前筛选下没有报告"
                  : "还没有计划报告，在计划详情里生成"}
              desc={error ? undefined : hasFilter ? "换个关键词，或清除筛选看全部。"
                : "报告是生成时刻的定格快照，生成后改用例、再执行都不动它。"}
              primary={error
                ? <Button size="small" data-testid="plan-reports-retry" onClick={() => void reload()}>重试</Button>
                : hasFilter
                  ? <Button size="small" data-testid="plan-reports-clear-filters"
                      onClick={() => { setFilters(EMPTY_FILTERS); setCurrent(1); }}>清除筛选</Button>
                  : undefined} />
          ) }} />
        <ListPager current={current} pageSize={size} total={total}
          onPage={setCurrent} onPageSize={(s) => { setSize(s); setCurrent(1); }} />
      </ListPanel>
    </div>
  );
}

export default function PlanReportsPage() {
  return (
    <div data-testid="page-plan-reports" className="tp-fill-stack">
      <PageHead title="计划报告" desc="跨计划汇总所有测试计划的报告快照，支持按报告名、所属计划、创建人筛选。" />
      <ProjectGate><PlanReportsWorkbench /></ProjectGate>
    </div>
  );
}
