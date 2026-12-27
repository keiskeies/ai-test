// 我创建的整页（7.1 / G18 工作台四页之一）：/workbench/creation 的列表视图
// （app.tsx:159。别和后端端点名 /workbench-created 混 —— 见 homeDrilldown.ts 注释）。
//
// D612 起四桶：功能用例 / 缺陷 / 场景 / 压测用例。原来只有前两桶（D238 口径：接口/场景/
// UI/ADB 资产表没有 created_by 列，不拿资产总数冒充）——D612 之后场景与压测用例真的
// 记了创建人（scenario.created_by / perf_case.created_by），所以进得来。**仍然不在**这四桶
// 里的是接口定义/接口用例/UI 用例/ADB 用例：那四张表至今没有创建人列，加进来就是编。
//
// ?tab=<桶> 是 D611 的下钻落点（读端写法 B：URL 为唯一真相）。串由
// shared/homeDrilldown.ts 的 createdDrillHref 拼，本页只读不拼。
//
// 两把尺必须说白（任务卡 7.1 的诚实点）：贡献卡上的近 7 天缺陷数来自
// created_defect_src(since=…)（窗口起点与 /workbench-stats 同一算法），本页同时给出
// defect_total（全部非回收）与 defect_total_7d（近 7 天）——两个数同源于同一个
// Select，7 天版只是多叠一个 created_at >= since。页面把它们并排写清楚，
// 用户拿贡献卡的 3 对这里的 47 不会对不上。
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Alert, Button, Card, Drawer, Select, Space, Table, Tabs, Tag, Typography } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import WorkbenchTabs from "../ui/WorkbenchTabs";
// D848：左列项目树（与「我的待办」同一份组件）；主从两栏走全站唯一 MasterDetail。
import MasterDetail from "../ui/MasterDetail";
import WorkbenchProjectTree from "../ui/WorkbenchProjectTree";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import EmptyState from "../ui/EmptyState";
import StatBlock from "../ui/StatBlock";
import { ListPager } from "../shared/listPagination";
import { useVersionOptionsFetch } from "../shared/versionOptions";
import { useAuth } from "../auth/store";
import { ApiErr } from "../api/client";
import { statusMeta } from "../api/defect";
import { fmtTime } from "../shared/timefmt";
import { WORKBENCH_CREATION_LABEL, workbenchListApi, workbenchMetaApi, type WorkbenchCreatedPage, type WorkbenchProjectItem } from "../api/workbench";
import type { CreatedBucket } from "../shared/homeDrilldown";

// Tab 联合 = shared/homeDrilldown.ts 的 CreatedBucket。两处必须一致（改一处改两处），
// 一致性由 subjectVocab.contract.test.ts 一类的源码对账门钉 —— 不靠人记。
type Tab = CreatedBucket;

const NO_DATA = "-";

/**
 * 四桶的展示序与总数取值。**顺序是有意的**：功能用例与缺陷在前（D238 起就在这一页），
 * 场景与压测用例在后（D612 新进来的）。不把新桶插到前面——老用户的位置感会被打乱，
 * 而这两组在「谁真的记创建人」上并不同源，前后排本身就是一句说明。
 */
const CREATED_TABS: readonly Tab[] = ["case", "defect", "scenario", "perf_case"] as const;

/** 桶 → 页签文案。词表而非三元链：四桶再加第五个时，漏一个键 tsc 会红而不是悄悄显示 undefined。 */
// D802：页签文案对齐 MS「我创建的」与工作台待办/关注页的同一套八桶名；
// 本页只有真记创建人的四类，所以是这套词表的一个子集。key 与 ?tab= 深链不变。
const CREATED_TAB_LABEL: Record<Tab, string> = {
  case: "功能用例", defect: "缺陷管理", scenario: "接口自动化", perf_case: "性能测试",
};

/** 桶 → 该桶总数。四桶字段名各不同，集中一处免得页面里四处三元。 */
const BUCKET_TOTAL: Record<Tab, (d: WorkbenchCreatedPage) => number> = {
  case: (d) => d.case_total,
  defect: (d) => d.defect_total,
  scenario: (d) => d.scenario_total,
  perf_case: (d) => d.perf_case_total,
};


export default function WorkbenchCreationPage() {
  const { project, setProject } = useAuth();
  const nav = useNavigate();
  // D848：左列项目树（数据与「我的待办」同源，走 /workbench-projects）。
  const narrow = useNarrowLayout();
  const [treeDrawerOpen, setTreeDrawerOpen] = useState(false);
  const [projects, setProjects] = useState<WorkbenchProjectItem[]>([]);
  // ?tab=<桶> 读端（D611/D612，写法 B：URL 为唯一真相）。三个口径必须同时成立：
  //   ① 认 URL 里的那一个（否则 from=workbench 的下钻点了白点）；
  //   ② 值不在四桶里 → 回落第一桶，**不报错也不留空页**（别人给的链接可能过时）；
  //   ③ 用户自己点页签时回写 URL，这样刷新与分享都还在同一桶。
  const [sp, setSp] = useSearchParams();
  const rawTab = sp.get("tab");
  const tab: Tab = rawTab && CREATED_TABS.includes(rawTab as Tab) ? (rawTab as Tab) : "case";
  const setTab = useCallback((next: Tab): void => {
    setSp(next === "case" ? {} : { tab: next }, { replace: true });
  }, [setSp]);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [versionId, setVersionId] = useState<string | undefined>(undefined);
  const [data, setData] = useState<WorkbenchCreatedPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // 0137：版本候选（全站唯一一份）；关闭版本管理时回空 = 不画下拉。
  const versionOpts = useVersionOptionsFetch(project?.id);

  // D848：项目树数据——当前用户可见项目；失败当没有侧栏，不挡主列表。
  useEffect(() => {
    if (!project?.id) { setProjects([]); return; }
    let alive = true;
    workbenchMetaApi.projects(project.id)
      .then((r) => { if (alive) setProjects(Array.isArray(r?.items) ? r.items : []); })
      .catch(() => { if (alive) setProjects([]); });
    return () => { alive = false; };
  }, [project?.id]);

  // D848：点左树切项目——与待办页同一套最小 ProjectOut 切换；权限位由后端按新项目重算。
  const pickFromTree = useCallback((p: WorkbenchProjectItem) => {
    setTreeDrawerOpen(false);
    if (p.id !== project?.id) {
      setProject({
        id: p.id, name: p.name, description: null,
        status: p.archived ? "archived" : "normal",
        my_role: project?.my_role ?? "MEMBER",
      });
    }
  }, [project?.id, project?.my_role, setProject]);

  const query = useMemo(
    () => ({ project_id: project?.id ?? "", page, size, version_id: versionId }),
    [project?.id, page, size, versionId],
  );

  const load = useCallback(async () => {
    if (!project) return;
    setLoading(true);
    try {
      const r = await workbenchListApi.created(query);
      setData(r); setErr(null);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "创建列表读取失败");
      setData(null);
    } finally { setLoading(false); }
  }, [project, query]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setPage(1); }, [tab]);
  // 换项目清版本筛选并回第 1 页。
  useEffect(() => { setPage(1); setVersionId(undefined); }, [project?.id]);

  const total = data ? BUCKET_TOTAL[tab](data) : null;

  // D417 A′：空态不写「去 X 页新建一条」这种指路话——读完还得自己找那扇门。
  // 本页不能凭空造一个「新建」钮（创建表单在那两张表里，不是这里），能给的真把手是
  // **直达那一页的导航**，与 workbench.tsx:412「查看运行记录」同一形状；错误态不挂
  // （重试住在上方 Alert 里，裁定 L）。
  const createTarget: Record<Tab, { to: string; label: string }> = {
    case: { to: "/functional/cases", label: "去功能用例页" },
    defect: { to: "/defects", label: "去缺陷页" },
    // D612 两桶的「去建一条」目标：场景在场景页，压测用例在性能用例页。两处都是
    // 已注册路由（app.tsx:268/273 同族），不是编出来的。
    scenario: { to: "/scene", label: "去场景页" },
    perf_case: { to: "/performance-cases", label: "去压测用例页" },
  };
  const emptyFor = (what: Tab, title: string, tip: string) => (
    <EmptyState testId="creation-empty" variant={err ? "error" : "first"}
      title={err ? "列表没取到，以上方提示为准" : title}
      desc={err ? undefined : tip}
      primary={err ? undefined : (
        <Button type="primary" data-testid={"creation-empty-go-" + what}
          onClick={() => nav(createTarget[what].to)}>{createTarget[what].label}</Button>
      )} />
  );

  // D848：左列项目树——桌面 288 列，≤1200px 收成抽屉（同一份树节点两处共用）。
  const treeNode = (
    <Card size="small">
      <WorkbenchProjectTree projects={projects} currentId={project?.id} onPick={pickFromTree} />
    </Card>
  );

  return (
    <div className="tp-fill-stack" data-testid="page-wb-creation">
      <WorkbenchTabs active="creation" />
      <PageHead title="我创建的"
  desc="当前项目里我创建的功能用例、缺陷、场景与压测用例（这四类真的记创建人：接口定义、接口用例、UI 用例与 ADB 用例那几张表至今没有创建人列，算不出来就不拿资产总数冒充）。数字与工作台「我的关注 · 我创建的」卡同源。" />
      <ProjectGate>
        {err && (
          <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="creation-error"
            message={err}
            action={<a data-testid="creation-retry" onClick={() => void load()}>重试</a>} />
        )}
        <div className="tp-fill tp-tree-page">
          <MasterDetail
            sideWidth={narrow ? 120 : 288}
            sideStyle={narrow ? { marginBottom: 8 } : undefined}
            resizable={!narrow} sideStorageKey="workbench-creation.tree.width" projectId={project?.id ?? null}
            dragLabel="调整项目列表宽度"
            side={narrow ? (
              <>
                <Button data-testid="wb-project-tree-drawer-open" onClick={() => setTreeDrawerOpen(true)}>项目列表</Button>
                <Drawer title="项目列表" placement="left" width="min(320px, 90vw)"
                  open={treeDrawerOpen} onClose={() => setTreeDrawerOpen(false)} destroyOnHidden>
                  {treeNode}
                </Drawer>
              </>
            ) : treeNode}
          >
          <Card size="small" className="tp-listpanel">
            {versionOpts.length > 0 && (
              <div data-testid="creation-version-filter"
                style={{ padding: "12px 16px 0", display: "flex", gap: 8, alignItems: "center" }}>
                <Typography.Text type="secondary" className="tp-text-sm">版本</Typography.Text>
                <Select size="small" data-testid="creation-version-select" allowClear
                  placeholder="全部版本" value={versionId} style={{ minWidth: 140 }}
                  options={versionOpts.map((v) => ({
                    value: v.id, label: v.name + (v.latest ? "（最新）" : ""),
                  }))}
                  onChange={(v?: string) => { setVersionId(v ?? undefined); setPage(1); }} />
                <Typography.Text type="secondary" className="tp-text-sm">
                  只作用于有版本列的功能用例、场景与压测用例。
                </Typography.Text>
              </div>
            )}
            <div className="tp-statstrip" style={{ padding: "12px 16px 0" }}>
              <StatBlock label="功能用例" size="md" testId="creation-total-case"
                value={data ? data.case_total : NO_DATA}
                hint="只算正常状态（回收站不算）" />
              <StatBlock label="缺陷（全部）" size="md" testId="creation-total-defect"
                value={data ? data.defect_total : NO_DATA}
                hint="不限时间，回收站不算" />
              <StatBlock label="缺陷（近 7 天）" size="md" testId="creation-total-defect-7d"
                value={data ? data.defect_total_7d : NO_DATA}
                hint="工作台贡献卡上的就是这个数" />
            </div>
            {/* 0137：七类创建人覆盖汇总（含 0137 才补 created_by 列的接口定义/接口用例/UI 用例）。
                后端老版本不返回 creator_summary 时整块不渲染，不拿假 0 占位。 */}
            {data?.creator_summary?.length ? (
              <div data-testid="creation-creator-summary" className="tp-statstrip tp-statstrip--wrap tp-statstrip--wide"
                style={{ padding: "8px 16px 0" }}>
                {data.creator_summary.map((t) => (
                  <StatBlock key={t.key} label={WORKBENCH_CREATION_LABEL[t.key] ?? t.label} size="sm"
                    testId={"creation-summary-" + t.key} value={t.mine}
                    hint={`我创建 · 项目共 ${t.total} · 本周 +${t.mine_week}`
                      + (t.unrecorded > 0 ? ` · 未记创建人 ${t.unrecorded}` : "")} />
                ))}
              </div>
            ) : null}
            <Tabs data-testid="creation-tabs" activeKey={tab} onChange={(k) => setTab(k as Tab)}
              style={{ padding: "0 16px" }}
              items={CREATED_TABS.map((k) => ({ key: k, label: CREATED_TAB_LABEL[k] }))} />
            {tab === "case" && (
              <Table data-testid="creation-table" rowKey="case_id" loading={loading}
                dataSource={data?.cases ?? []} pagination={false}
                locale={{ emptyText: emptyFor("case", "还没有你创建的功能用例",
                  "功能用例在那张表里建；建完回到这里就能看到。") }}
                columns={[
                  { title: "用例", dataIndex: "case_name",
                    render: (v: string, r) => (
                      <Space size={8} wrap>
                        <Typography.Link data-testid={"creation-open-case-" + r.case_id}
                          onClick={() => nav("/functional/cases/" + r.case_id)} strong>{v}</Typography.Link>
                        {r.num != null && <Tag>#{r.num}</Tag>}
                        {r.priority && <Tag>{r.priority}</Tag>}
                      </Space>
                    ) },
                  { title: "创建时间", dataIndex: "created_at", width: 170,
                    render: (v: string | null) => (
                      <Typography.Text type="secondary" className="tp-text-sm">
                        {fmtTime(v, { seconds: false }) ?? "—"}
                      </Typography.Text>
                    ) },
                ]} />
            )}
            {tab === "defect" && (
              <Table data-testid="creation-table" rowKey="defect_id" loading={loading}
                dataSource={data?.defects ?? []} pagination={false}
                locale={{ emptyText: emptyFor("defect", "还没有你创建的缺陷",
                  "缺陷在缺陷页提；提完回到这里就能看到。") }}
                columns={[
                  { title: "缺陷", dataIndex: "title",
                    render: (v: string, r) => (
                      <Space size={8} wrap>
                        <Typography.Link data-testid={"creation-open-defect-" + r.defect_id}
                          onClick={() => nav("/defects/" + r.defect_id)} strong>{v}</Typography.Link>
                        {r.num != null && <Tag>#{r.num}</Tag>}
                      </Space>
                    ) },
                  // 状态词表与缺陷列表页同源（statusMeta，词表外渲染原文）；null 只在
                  // 用例行理论缺失时出现，如实画「—」。
                  { title: "状态", dataIndex: "status", width: 110,
                    render: (v: string | null) => (v == null ? "—" : <Tag color={statusMeta(v).color}>{statusMeta(v).label}</Tag>) },
                  { title: "创建时间", dataIndex: "created_at", width: 170,
                    render: (v: string | null) => (
                      <Typography.Text type="secondary" className="tp-text-sm">
                        {fmtTime(v, { seconds: false }) ?? "—"}
                      </Typography.Text>
                    ) },
                ]} />
            )}
            {/* D612 两桶。列比前两桶少（没有编号、没有优先级）——场景与压测用例那张表
                就没有这两列，照实画而不是编一个。场景状态画的是**行存活态**
                （normal/recycled，后端 services.py:332 那句注释）而不是运行态：
                列表只取 normal，所以 recycled 出现即意味着这行在两次查询之间被回收了，
                如实标出来比悄悄隐藏好。 */}
            {tab === "scenario" && (
              <Table data-testid="creation-table" rowKey="scenario_id" loading={loading}
                dataSource={data?.scenarios ?? []} pagination={false}
                locale={{ emptyText: emptyFor("scenario", "还没有你创建的场景",
                  "场景在场景页建；建完回到这里就能看到。") }}
                columns={[
                  { title: "场景", dataIndex: "scenario_name",
                    render: (v: string, r: { scenario_id: string; scenario_status: string | null }) => (
                      <Space size={8} wrap>
                        <Typography.Link data-testid={"creation-open-scenario-" + r.scenario_id}
                          onClick={() => nav("/scene/" + r.scenario_id)} strong>{v}</Typography.Link>
                        {r.scenario_status === "recycled" && <Tag color="default">已回收</Tag>}
                      </Space>
                    ) },
                  { title: "创建时间", dataIndex: "created_at", width: 170,
                    render: (v: string | null) => (
                      <Typography.Text type="secondary" className="tp-text-sm">
                        {fmtTime(v, { seconds: false }) ?? "—"}
                      </Typography.Text>
                    ) },
                ]} />
            )}
            {tab === "perf_case" && (
              <Table data-testid="creation-table" rowKey="case_id" loading={loading}
                dataSource={data?.perf_cases ?? []} pagination={false}
                locale={{ emptyText: emptyFor("perf_case", "还没有你创建的压测用例",
                  "压测用例在性能用例页建；建完回到这里就能看到。") }}
                columns={[
                  { title: "压测用例", dataIndex: "case_name",
                    render: (v: string, r: { case_id: string }) => (
                      // 压测用例**没有**按 id 打开的详情路由（app.tsx 只注册了
                      // performance-cases 列表页），所以这里不给链接——给了就是点了白点。
                      // 与 D618 首页「最近用例」同一裁定，两处不各说一套。
                      <Typography.Text strong data-testid={"creation-perf-case-" + r.case_id}>
                        {v}
                      </Typography.Text>
                    ) },
                  { title: "创建时间", dataIndex: "created_at", width: 170,
                    render: (v: string | null) => (
                      <Typography.Text type="secondary" className="tp-text-sm">
                        {fmtTime(v, { seconds: false }) ?? "—"}
                      </Typography.Text>
                    ) },
                  // 0137：报告链接（若有运行过）。压测用例本身仍不链详情（没有 /performance-cases/:id）。
                  { title: "报告", width: 140,
                    render: (_: unknown, r: { case_id: string; report_count?: number; latest_report_id?: string | null }) => (
                      r.latest_report_id ? (
                        <Typography.Link data-testid={"creation-perf-report-" + r.case_id}
                          onClick={() => nav("/performance-reports/" + r.latest_report_id + "?from=workbench/creation")}>
                          最新报告{r.report_count ? `（共 ${r.report_count} 份）` : ""}
                        </Typography.Link>
                      ) : <Typography.Text type="secondary" className="tp-text-sm">暂无报告</Typography.Text>
                    ) },
                ]} />
            )}
            <div className="tp-cardfoot">
              <Typography.Text className="tp-cardfoot-note tp-text-sm" type="secondary">
                功能用例只算正常状态；缺陷全部数与近 7 天数同出一个查询——贡献卡上是近 7 天那个。
              </Typography.Text>
              <ListPager current={page} pageSize={size} total={total}
                onPage={setPage} onPageSize={setSize} />
            </div>
          </Card>
          </MasterDetail>
        </div>
      </ProjectGate>
    </div>
  );
}
