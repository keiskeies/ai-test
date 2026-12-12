// UI 测试报告列表/详情（G06 / 计划 §6.3）：ui_case 执行结果的读面。
// 骨架对齐 reports.tsx（报告中心）：页码分页（D47-b）、默认不含调试运行（Review Focus 11）、
// 空态三归因（§6.5）、单主操作行钮（§3.1）。与报告中心的分工：那一页混排所有对象类型，
// 这一页只讲 UI——详情不住独立路由（UI 报告没有独立的编辑上下文），行点开 Drawer。
// 诚实条款：没有删除——后端没有 UI 报告删除端点（执行记录是审计事实，§14），
// 不做假按钮；勾选列照常存在，批量动作只有「导出所选」（2026-12-11 全站列表统一勾选）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Descriptions, Input, Select, Space, Switch, Table, Tag, Tooltip, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ReloadOutlined } from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import { rowSelBatch } from "../ui/batchMenu";
import { SELECT_COL_WIDTH, useRowSelect } from "../ui/useRowSelect";
import { exportRowsCsv } from "../shared/batchRun";
import ListPanel from "../ui/ListPanel";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import DrawerShell from "../ui/DrawerShell";
import { FilterBar } from "../ui/Toolbar";
import PermEmpty from "../components/PermEmpty";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import { useNavigate } from "react-router-dom";
import { uiReportApi, type UiReportDetail, type UiReportItem } from "../api/uiReport";
import { fmtTime } from "../shared/timefmt";
import { fmtDuration } from "../shared/numfmt";
import { fetchArtifactBlob } from "../shared/artifactSrc";
import { ListPager } from "../shared/listPagination";
import { useServerList } from "../shared/useServerList";
import { ColumnSettingsPopover, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, columnsScrollX, type ColumnChoice } from "../shared/listFilters";
import { SELECTABLE_TRIGGERS, STATUSES, STEP_STATUSES, TRIGGERS, vocabMeta } from "../shared/runVocab";
import { PassRing } from "./reports";

/** 近 N 天的 since（UTC ISO，后端 _parse_iso 认 naive=UTC 口径，R62）——与 reports.tsx:195
 *  同一把尺的逐字同款；抽出共享件是另一刀的事，本页先不私改别人。 */
function daysAgoIso(days: number): string {
  const d = new Date(Date.now() - days * 86400_000);
  return d.toISOString().replace("Z", "").replace(/:\d{2}\.\d{3}$/, "");
}

// 首屏可见列含操作列 ≤ 8（交互规范 §7）：默认 7 根数据列 + 操作列。
// 「耗时」默认收起（§7 同源裁定：通过率环已把「这次跑得怎么样」说完，毫秒数是第二眼）。
const COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "用例" },
  { key: "status", label: "结果" },
  { key: "trigger", label: "触发" },
  { key: "pass", label: "通过率" },
  { key: "elapsed", label: "耗时", defaultHidden: true },
  { key: "env", label: "环境" },
  { key: "creator", label: "执行人" },
  { key: "time", label: "开始时间" },
];
const COL_KEYS = COL_CHOICES.map((c) => c.key);

/** 名称列柔性地板 220：沿用 perfReports 对同类「名称/链接」单元格的实测口径（PERF_NAME_FLOOR
 *  同源同型内容同一把尺）。定宽列合计 90+96+92+92+104+104+168+96 = 842，842 + 220 = 1062，
 *  未在本视口实测——布局门由业主在真浏览器验收（jsdom 无排版引擎，见 AGENTS.md §6）。 */
const NAME_FLOOR = 220;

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
 *  数据只在打开时取一次（destroyOnHidden 每次都是新状态），失败可重试。 */
function ReportDrawer({ pid, runId, onClose }: { pid: string; runId: string; onClose: () => void }) {
  const [detail, setDetail] = useState<UiReportDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let dead = false;
    setDetail(null); setFailed(false);
    uiReportApi.get(pid, runId)
      .then((d) => { if (!dead) setDetail(d); })
      .catch(() => { if (!dead) setFailed(true); });
    return () => { dead = true; };
  }, [pid, runId, nonce]);

  const stepCols: ColumnsType<UiReportDetail["steps"][number]> = [
    { title: "#", key: "idx", width: 44, render: (_, __, i) => i + 1 },
    { title: "命令", dataIndex: "kind", key: "kind", width: 120, render: (v: string) => (
      <Typography.Text className="tp-mono tp-text-sm">{v}</Typography.Text>) },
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
    <DrawerShell open destroyOnHidden title={detail?.subject_name ?? "报告详情"}
      onClose={onClose} data-testid="ui-report-drawer">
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
            // D422：failure_kind null = 未判定（含存量行）——如实说「未分类」，不猜原因。
            { key: "failure", label: "失败类型", children: detail.failure_kind ?? "未分类" },
          ]} />
        {detail.error && (
          <Alert type="error" showIcon style={{ marginBottom: "var(--tp-gap-sm)" }}
            message="执行错误" description={detail.error} />
        )}
        <Typography.Text strong>命令步骤</Typography.Text>
        {/* 老行没写步骤就是空列表——空表说明文字不许演成「0 步通过」（D10）。 */}
        <Table size="small" rowKey={(s) => s.step_key + "|" + s.kind} pagination={false}
          style={{ margin: "var(--tp-gap-xs) 0 var(--tp-gap-md)" }}
          columns={stepCols} dataSource={detail.steps}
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
                <Space size={6}>
                  <Tag>{a.kind}</Tag>
                  <Typography.Text className="tp-mono tp-text-xs">{a.ref}</Typography.Text>
                  <Typography.Text type="secondary" className="tp-text-xs">
                    {a.bytes == null ? "-" : a.bytes + " B"}
                  </Typography.Text>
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
    </DrawerShell>
  );
}

interface Filters {
  keyword: string; // 已提交的关键词（回车/点搜索才生效——逐键打后端是请求风暴）
  status?: string;
  trigger?: string;
  includeDebug: boolean;
  days: number; // 7 / 30 / 0=不限（与报告中心同档位）
}
const DEFAULT_FILTERS: Filters = { keyword: "", includeDebug: false, days: 7 };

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
  // 任一筛选变化必回第 1 页（listPagination 注释③的同一 hazard），写入口只有 patch 一个。
  const patch = (p: Partial<Filters>): void => { setF((old) => ({ ...old, ...p })); setCurrent(1); };
  // 空态归因读的 must 是 load() 真拿去编 WHERE 的那几把尺（reports.tsx D417 裁定 A 同尺：
  // days=7 是默认口径、不算「被筛了」）。
  const isFiltered = !!f.keyword.trim() || !!f.status || !!f.trigger || f.includeDebug || f.days !== 7;
  function clearAllFilters(): void {
    setF(DEFAULT_FILTERS); setKwInput(""); setCurrent(1);
  }

  type Query = { pid: string; f: Filters; current: number; pageSize: number };
  const query = useMemo<Query>(() => ({ pid, f, current, pageSize }), [pid, f, current, pageSize]);

  const fetchPage = useCallback(async (q: Query) => {
    const r = await uiReportApi.list({
      project_id: q.pid,
      size: q.pageSize,
      current: q.current,
      ...(q.f.days > 0 ? { since: daysAgoIso(q.f.days) } : {}),
      ...(q.f.keyword.trim() ? { keyword: q.f.keyword.trim() } : {}),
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
  // 勾选列全站统一（ui/useRowSelect.tsx）：报告没有删除端点，批量动作只有导出所选。
  const sel = useRowSelect<UiReportItem>({
    rows, total, getId: (r) => r.id, testIdPrefix: "ui-report",
    resetKey: JSON.stringify(f),
  });

  const cols: Array<ColumnsType<UiReportItem>[number] & { defaultHidden?: boolean }> = applyColumnPrefs([
    // 名称列不定宽：整表唯一的柔性列（scroll.x 地板见 NAME_FLOOR）。
    { title: "用例", dataIndex: "subject_name", key: "name", render: (v: string, r) => (
      // subject_name 是执行时快照（§14）：用例删了这个名字照样读得出，不标「已删除」。
      <a data-testid="ui-report-row-link" onClick={() => setDetailId(r.id)}>{v}</a>) },
    { title: "结果", dataIndex: "status", key: "status", width: 104, render: (v: string) => {
        const m = vocabMeta(STATUSES, v);
        return <Tag color={m.color}>{m.label}</Tag>;
      } },
    { title: "触发", dataIndex: "trigger", key: "trigger", width: 96, render: (v: string) => {
        const m = TRIGGERS[v] ?? { icon: "?", label: v, color: "default" as const };
        return <Tag color={m.color}>{m.icon + " " + m.label}</Tag>;
      } },
    { title: "通过率", dataIndex: "pass_rate", key: "pass", width: 92, align: "right",
      render: (v: number | null) => <PassRing rate={v} /> },
    { title: "耗时", dataIndex: "elapsed_ms", key: "elapsed", width: 92, align: "right", defaultHidden: true,
      render: (v: number | null) => (
        <Typography.Text className="tp-text-sm tp-num">{fmtDuration(v)}</Typography.Text>) },
    { title: "环境", dataIndex: "env_name", key: "env", width: 104,
      render: (v: string | null) => v ?? "-" },
    { title: "执行人", dataIndex: "created_by_name", key: "creator", width: 104,
      render: (v: string | null) => v ?? "-" },
    { title: "开始时间", dataIndex: "started_at", key: "time", width: 168, render: (v: string | null) => (
      <Typography.Text className="tp-text-sm">{fmtTime(v) ?? "-"}</Typography.Text>) },
    // 行操作（§3.1）：本页唯一行动作是「详情」——单动作不套 ⋯。报告无删除端点（§14），
    // 不做假按钮。
    { title: "", key: "ops", width: 96, fixed: "right", render: (_: unknown, r) => (
      <RowActions testId="ui-reports-row-actions"
        primary={{ label: "详情", testId: "ui-report-open", onClick: () => setDetailId(r.id) }} />
    ) },
  ], colPref);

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
            <Select data-testid="ui-reports-filter-status" style={{ width: 128 }} allowClear placeholder="结果"
              value={f.status} onChange={(v) => patch({ status: v })}
              options={Object.entries(STATUSES).map(([k, v]) => ({ value: k, label: v.label }))} />
            <Select data-testid="ui-reports-filter-trigger" style={{ width: 128 }} allowClear placeholder="触发"
              value={f.trigger} onChange={(v) => patch({ trigger: v })}
              // reserved（webhook）不进筛选：点了必是空表 = 假门（runVocab 裁定，reports.tsx 同尺）
              options={Object.entries(SELECTABLE_TRIGGERS).map(([k, v]) => ({ value: k, label: v.icon + " " + v.label }))} />
            <Select data-testid="ui-reports-filter-days" style={{ width: 128 }} value={f.days}
              onChange={(v) => patch({ days: v })}
              options={[{ value: 7, label: "近 7 天" }, { value: 30, label: "近 30 天" }, { value: 0, label: "不限时间" }]} />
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
          batchMenu={rowSelBatch(sel.bulk, [{
            key: "export", label: "导出所选", testId: "ui-report-batch-export",
            onClick: () => exportRowsCsv(rows.filter((r) => sel.selected.includes(r.id)), cols, "UI 报告"),
          }], "ui-report-batch-bar")}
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
      {detailId && <ReportDrawer pid={pid} runId={detailId} onClose={() => setDetailId(null)} />}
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
