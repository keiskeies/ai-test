// 我的关注整页（7.1 / G18 工作台四页之一）：路由 /workbench/focus，取数走 GET /workbench-focus
// （路由带 workbench/ 前缀、端点带 - 后缀，两者不同形，写清楚免得找错）。
//
// 与工作台「我的关注 · 我创建的」卡的关系：卡上 followed_plan / followed_functional_case /
// followed_defect 来自 /workbench-stats，本页各桶 total 来自 /workbench-focus——两端在后端
// 吃同一份 Select（follow_queries.followed_*_src）。「计数与对应列表一致」由这份共享谓词
// 在结构上保证：本页**不拼任何过滤条件**，也不在前端数行数冒充总数。
//
// 回收态口径（后端 follow_queries 模块注的同一条）：计数吃关注表行数、列表对回收对象
// **不过滤**——回收站里的关注行还挂在计数里，列表若滤掉就成了「计数 5、列表 4」。
// 所以回收/归档只如实画 Tag，不藏行。
//
// D613：补四桶（场景 / 评审 / 接口定义 / 接口用例）+ 行内取消关注。取消关注走各域已
// 有的 unfollow 端点（POST /<域>/{id}/unfollow，幂等），权限位按各域 update 位判——
// 缺位不渲染按钮（无权限的按钮不渲染，不是置灰）。
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Alert, Button, Card, Drawer, Select, Space, Table, Tabs, Tag, Typography, message } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import WorkbenchTabs from "../ui/WorkbenchTabs";
// D920：左列项目树（对齐 MS workstation .ms-aside-node-tree）——与我的待办/我创建的同一份组件，
// 主从两栏走全站唯一 MasterDetail；此前关注页没有树，是三页里唯一不对齐的。
import MasterDetail from "../ui/MasterDetail";
import WorkbenchProjectTree from "../ui/WorkbenchProjectTree";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import EmptyState from "../ui/EmptyState";
import StatBlock from "../ui/StatBlock";
import { ListPager } from "../shared/listPagination";
import { useVersionOptionsFetch } from "../shared/versionOptions";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, post } from "../api/client";
import { workbenchListApi, workbenchMetaApi, type WorkbenchFocusPage, type WorkbenchProjectItem } from "../api/workbench";

type Tab = "plan" | "case" | "defect" | "scenario" | "review" | "api_def" | "api_case" | "perf_case";

// D611/D613：八桶的下钻落点 /workbench/focus?bucket=<桶>。枚举与下面 Tab 联合、
// 后端 follow_queries 的八条 Select 同源——改一处要改三处（与 workbenchTodo 的
// BUCKETS 同一条纪律：那份注释已把「三处同源」写死，这里是第三处）。
// 写端 helper 住 shared/homeDrilldown（台账 §2.2.2：禁止各页手拼 '?bucket='），
// 与待办 8 桶的 todoDrillHref 同形。
const BUCKETS: Tab[] = ["plan", "case", "defect", "scenario", "review", "api_def", "api_case", "perf_case"];

function isBucket(s: string | null): s is Tab {
  return s !== null && (BUCKETS as string[]).includes(s);
}

const NO_DATA = "-";

// 0137：只有带 version_id 列的资产桶吃版本筛选；计划/缺陷/评审没有版本列，后端对它们忽略该入参。
const VERSIONED_BUCKETS: Tab[] = ["case", "scenario", "api_def", "api_case", "perf_case"];

export default function WorkbenchFocusPage() {
  const { project, user, setProject } = useAuth();
  const nav = useNavigate();
  const perms = useMemo(() => patternsForProject(project, user?.is_system_admin), [project, user]);
  // D611：/workbench/focus?bucket=<桶> 的读端。**两件事都要做，缺一件都是坏的**：
  //   (1) 首帧就读 URL——只在 useEffect 里同步会让首帧闪一下默认桶再跳，
  //       而「点工作台某格进来看到的就是那一桶」正是这个落点存在的唯一理由。
  //   (2) useEffect 跟随 URL 变化——页签在同一 pane 内（TabPanes 按 pathname 认页，
  //       查询串变了不换 pane），所以从工作台再次点同一页的别的格会改 URL 而不重挂载。
  // D801：默认桶改为 case（MS 关注页首屏就是功能用例）；非法桶同样回落 case——
  // URL 是用户能手改的输入，不能因为一个拼错的桶就白屏。
  const [sp, setSp] = useSearchParams();
  const urlBucket = sp.get("bucket");
  const [tab, setTab] = useState<Tab>(isBucket(urlBucket) ? urlBucket : "case");
  useEffect(() => {
    if (isBucket(urlBucket) && urlBucket !== tab) setTab(urlBucket);
  }, [urlBucket, tab]);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [versionId, setVersionId] = useState<string | undefined>(undefined);
  const [data, setData] = useState<WorkbenchFocusPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // 0137：版本候选走全站唯一一份（关闭版本管理后回空 = 不画下拉）。
  const versionOpts = useVersionOptionsFetch(project?.id);
  // D920：左列项目树。桌面 288 列（MasterDetail 默认宽），≤1200px 收成抽屉入口——
  // 与 workbenchTodo/workbenchCreation 同款（同一份树数据 /workbench-projects、同一个断点）。
  const narrow = useNarrowLayout();
  const [treeDrawerOpen, setTreeDrawerOpen] = useState(false);
  const [projects, setProjects] = useState<WorkbenchProjectItem[]>([]);
  useEffect(() => {
    if (!project?.id) { setProjects([]); return; }
    let alive = true;
    workbenchMetaApi.projects(project.id)
      .then((r) => { if (alive) setProjects(Array.isArray(r?.items) ? r.items : []); })
      .catch(() => { if (alive) setProjects([]); });
    return () => { alive = false; };
  }, [project?.id]);
  // 点树切项目与待办/创建的语义一致：只带最小 ProjectOut，权限位由后端按新项目重算。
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
  const treeNode = (
    <Card size="small">
      <WorkbenchProjectTree projects={projects} currentId={project?.id} onPick={pickFromTree} />
    </Card>
  );

  const query = useMemo(
    () => ({ project_id: project?.id ?? "", page, size, version_id: versionId }),
    [project?.id, page, size, versionId],
  );

  const load = useCallback(async () => {
    if (!project) return;
    setLoading(true);
    try {
      const r = await workbenchListApi.focus(query);
      setData(r); setErr(null);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "关注列表读取失败");
      setData(null);
    } finally { setLoading(false); }
  }, [project, query]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setPage(1); }, [tab]);
  // 换项目清掉版本筛选并回第 1 页（版本 id 不属于新项目）。
  useEffect(() => { setPage(1); setVersionId(undefined); }, [project?.id]);

  // 手点页签也把选择回写 URL（replace: true 不塞历史记录：页签来回点不是「导航」，
  // 返回键该回到进本页之前，而不是在七个桶之间倒退）。与 workbenchTodo 的 pickTab 同形。
  const pickTab = (t: Tab): void => {
    setTab(t);
    setSp((prev) => {
      const n = new URLSearchParams(prev);
      n.set("bucket", t);
      return n;
    }, { replace: true });
  };

  const bucketTotal = (t: Tab): number | null => {
    if (!data) return null;
    if (t === "plan") return data.plan_total;
    if (t === "case") return data.case_total;
    if (t === "defect") return data.defect_total;
    if (t === "scenario") return data.scenario_total;
    if (t === "review") return data.review_total;
    if (t === "api_def") return data.api_def_total;
    if (t === "api_case") return data.api_case_total;
    // D601：压测桶是**可选**字段（见 api/workbench.ts 注释），缺省按 0 画——
    // 桶不存在与桶为空是两回事，但这里没有第三种真相可说，0 是如实的缺省。
    return data.perf_case_total ?? 0;
  };
  const total = bucketTotal(tab);

  // 取消关注：各域已有 unfollow 端点（POST /<域>/{id}/unfollow，幂等）。回执说话，
  // 成功后重取本页（关注行从计数与列表同时消失，不做乐观翻转）。
  const unfollow = async (t: Tab, id: string) => {
    if (!project) return;
    const pid = project.id;
    try {
      if (t === "plan") await post("/plans/" + encodeURIComponent(id) + "/unfollow", { project_id: pid, plan_id: id });
      else if (t === "case") await post("/functional-cases/" + encodeURIComponent(id) + "/unfollow", { project_id: pid, case_id: id });
      else if (t === "defect") await post("/defects/" + encodeURIComponent(id) + "/unfollow", { project_id: pid, defect_id: id });
      else if (t === "scenario") await post("/scenarios/" + encodeURIComponent(id) + "/unfollow", { project_id: pid, scenario_id: id });
      else if (t === "review") await post("/case-reviews/" + encodeURIComponent(id) + "/unfollow", { project_id: pid, review_id: id });
      else if (t === "api_def") await post("/api-definitions/" + encodeURIComponent(id) + "/unfollow", { project_id: pid, definition_id: id });
      else if (t === "api_case") await post("/api-cases/" + encodeURIComponent(id) + "/unfollow", { project_id: pid, case_id: id });
      // D601：压测用例取关（后端 perf_case_unfollow，POST /performance-cases/{id}/unfollow）。
      else await post("/performance-cases/" + encodeURIComponent(id) + "/unfollow", { project_id: pid, case_id: id });
      message.success("已取消关注");
      await load();
    } catch { /* client 已 toast */ }
  };

  // 各桶的行内取消关注权限位（各域 update 位；缺位不渲染按钮）。
  const unfollowPerm: Record<Tab, string> = {
    plan: "testplan:plan:update",
    case: "functional:case:update",
    defect: "defect:defect:update",
    scenario: "scenario:update",
    review: "review:review:update",
    api_def: "api:def:update",
    api_case: "api:case:update",
    perf_case: "performance:case:update",
  };
  const canUnfollow = (t: Tab): boolean => can(perms, unfollowPerm[t]);

  const unfollowBtn = (t: Tab, id: string) => (
    canUnfollow(t) ? (
      <Button size="small" type="link" data-testid={"focus-unfollow-" + t + "-" + id}
        onClick={() => void unfollow(t, id)}>取消关注</Button>
    ) : null
  );

  // D417 A′：空态挂直达对应列表页的钮（关注动作住在详情页，本页给的是去那一页的入口）。
  const focusTarget: Record<Tab, { to: string; label: string }> = {
    plan: { to: "/plans", label: "去看测试计划" },
    case: { to: "/functional/cases", label: "去看功能用例" },
    defect: { to: "/defects", label: "去看缺陷" },
    scenario: { to: "/scene", label: "去看场景" },
    review: { to: "/reviews", label: "去看用例评审" },
    api_def: { to: "/api", label: "去看接口定义" },
    api_case: { to: "/api-cases", label: "去看接口用例" },
    perf_case: { to: "/performance-cases", label: "去看性能用例" },
  };
  // D804：统计卡与空态标题也统一到 MS 八桶词表（与 D801 的页签同一套叫法）。
  // 只改展示名，桶的 key、计数与深链不变。
  const bucketName: Record<Tab, string> = {
    plan: "测试计划", case: "功能用例", defect: "缺陷管理", scenario: "接口自动化",
    review: "用例评审", api_def: "接口定义", api_case: "接口用例", perf_case: "性能测试",
  };

  const emptyFor = (what: Tab) => (
    <EmptyState testId="focus-empty" variant={err ? "error" : "first"}
      title={err ? "关注列表没取到，以上方提示为准" : "还没有关注的" + bucketName[what]}
      desc={err ? undefined : "打开一条记录，在详情页点「关注」，它就会出现在这里。"}
      primary={err ? undefined : (
        <Button type="primary" data-testid={"focus-empty-go-" + what}
          onClick={() => nav(focusTarget[what].to)}>{focusTarget[what].label}</Button>
      )} />
  );

  const statProps = (t: Tab, label: string, testId: string) => ({
    label, size: "md" as const, testId, value: bucketTotal(t) ?? NO_DATA,
  });

  return (
    <div className="tp-fill-stack" data-testid="page-wb-focus">
      <WorkbenchTabs active="focus" />
      <PageHead title="我的关注"
  desc="当前项目里我关注的测试计划、功能用例、缺陷管理、接口自动化、用例评审、接口定义、接口用例与性能测试。计数与工作台「我的关注 · 我创建的」卡同源；回收对象不藏行，只标状态。" />
      <ProjectGate>
        {err && (
          <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="focus-error"
            message={err}
            action={<a data-testid="focus-retry" onClick={() => void load()}>重试</a>} />
        )}
        <div className="tp-fill tp-tree-page">
          <MasterDetail
            sideWidth={narrow ? 120 : 288}
            sideStyle={narrow ? { marginBottom: 8 } : undefined}
            resizable={!narrow} sideStorageKey="workbench-focus.tree.width" projectId={project?.id ?? null}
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
            {versionOpts.length > 0 && VERSIONED_BUCKETS.includes(tab) && (
              <div data-testid="focus-version-filter"
                style={{ padding: "12px 16px 0", display: "flex", gap: 8, alignItems: "center" }}>
                <Typography.Text type="secondary" className="tp-text-sm">版本</Typography.Text>
                <Select size="small" data-testid="focus-version-select" allowClear
                  placeholder="全部版本" value={versionId} style={{ minWidth: 140 }}
                  options={versionOpts.map((v) => ({
                    value: v.id, label: v.name + (v.latest ? "（最新）" : ""),
                  }))}
                  onChange={(v?: string) => { setVersionId(v ?? undefined); setPage(1); }} />
              </div>
            )}
            <div className="tp-statstrip tp-statstrip--wrap" style={{ padding: "12px 16px 0" }}>
              <StatBlock {...statProps("plan", "关注测试计划", "focus-total-plan")} />
              <StatBlock {...statProps("case", "关注功能用例", "focus-total-case")} />
              <StatBlock {...statProps("defect", "关注缺陷管理", "focus-total-defect")} />
              <StatBlock {...statProps("scenario", "关注接口自动化", "focus-total-scenario")} />
              <StatBlock {...statProps("review", "关注用例评审", "focus-total-review")} />
              <StatBlock {...statProps("api_def", "关注接口定义", "focus-total-api-def")} />
              <StatBlock {...statProps("api_case", "关注接口用例", "focus-total-api-case")} />
              {/* D601：第八桶（压测用例）。与后端 WorkbenchFocusOut 的 perf_case_total 同源。 */}
              <StatBlock {...statProps("perf_case", "关注性能测试", "focus-total-perf-case")} />
              <StatBlock label="共关注" size="md" testId="focus-total-all"
                value={data ? data.followed_total : NO_DATA}
                hint="八桶之和，与分桶同一条查询" />
            </div>
            <Tabs data-testid="focus-tabs" className="tp-wbtabs" activeKey={tab} onChange={(k) => pickTab(k as Tab)}
              style={{ padding: "0 16px" }}
              // D801：页签顺序与文案对齐 MS「我的关注」——功能用例最前，其后按待办页的
              // 同一套八桶名（测试计划/用例评审/缺陷管理/接口自动化/性能测试）。key 不变，
              // 旧深链 ?bucket=plan|defect|scenario|perf_case 与下钻落点照旧可用。
              items={[
                { key: "case", label: `功能用例${data ? " " + data.case_total : ""}` },
                { key: "plan", label: `测试计划${data ? " " + data.plan_total : ""}` },
                { key: "review", label: `用例评审${data ? " " + data.review_total : ""}` },
                { key: "defect", label: `缺陷管理${data ? " " + data.defect_total : ""}` },
                { key: "api_def", label: `接口定义${data ? " " + data.api_def_total : ""}` },
                { key: "api_case", label: `接口用例${data ? " " + data.api_case_total : ""}` },
                { key: "scenario", label: `接口自动化${data ? " " + data.scenario_total : ""}` },
                { key: "perf_case", label: `性能测试${data ? " " + (data.perf_case_total ?? 0) : ""}` },
              ]} />
            {tab === "plan" && (
              <Table data-testid="focus-table" rowKey="plan_id" loading={loading}
                dataSource={data?.plans ?? []} pagination={false}
                locale={{ emptyText: emptyFor("plan") }}
                columns={[
                  { title: "计划", dataIndex: "plan_name",
                    render: (v: string, r) => (
                      <Typography.Link data-testid={"focus-open-plan-" + r.plan_id}
                        onClick={() => nav("/plans/" + r.plan_id)} strong>{v}</Typography.Link>
                    ) },
                  { title: "状态", key: "archived", width: 110,
                    render: (_, r) => (r.archived == null
                      ? <Tag>已不存在</Tag>
                      : r.archived ? <Tag>已归档</Tag> : <Tag color="green">进行中</Tag>) },
                  { title: "操作", key: "ops", width: 100,
                    render: (_, r) => unfollowBtn("plan", r.plan_id) },
                ]} />
            )}
            {tab === "case" && (
              <Table data-testid="focus-table" rowKey="case_id" loading={loading}
                dataSource={data?.cases ?? []} pagination={false}
                locale={{ emptyText: emptyFor("case") }}
                columns={[
                  { title: "用例", dataIndex: "case_name",
                    render: (v: string, r) => (
                      <Space size={8} wrap>
                        <Typography.Link data-testid={"focus-open-case-" + r.case_id}
                          onClick={() => nav("/functional/cases/" + r.case_id)} strong>{v}</Typography.Link>
                        {r.num != null && <Tag>#{r.num}</Tag>}
                      </Space>
                    ) },
                  // 回收态如实带出（不过滤的口径见文件头）；词表外的值渲染原文（R112）。
                  { title: "状态", dataIndex: "case_status", width: 110,
                    render: (v: string | null) => (v == null
                      ? <Tag>已不存在</Tag>
                      : v === "recycled" ? <Tag color="orange">回收站</Tag>
                        : <Tag color="green">{v === "normal" ? "正常" : v}</Tag>) },
                  { title: "操作", key: "ops", width: 100,
                    render: (_, r) => unfollowBtn("case", r.case_id) },
                ]} />
            )}
            {tab === "defect" && (
              <Table data-testid="focus-table" rowKey="defect_id" loading={loading}
                dataSource={data?.defects ?? []} pagination={false}
                locale={{ emptyText: emptyFor("defect") }}
                columns={[
                  { title: "缺陷", dataIndex: "title",
                    render: (v: string, r) => (
                      <Space size={8} wrap>
                        <Typography.Link data-testid={"focus-open-defect-" + r.defect_id}
                          onClick={() => nav("/defects/" + r.defect_id)} strong>{v}</Typography.Link>
                        {r.num != null && <Tag>#{r.num}</Tag>}
                      </Space>
                    ) },
                  { title: "状态", key: "recycled", width: 110,
                    render: (_, r) => (r.recycled == null
                      ? <Tag>已不存在</Tag>
                      : r.recycled ? <Tag color="orange">回收站</Tag> : <Tag color="green">正常</Tag>) },
                  { title: "操作", key: "ops", width: 100,
                    render: (_, r) => unfollowBtn("defect", r.defect_id) },
                ]} />
            )}
            {tab === "scenario" && (
              <Table data-testid="focus-table" rowKey="scenario_id" loading={loading}
                dataSource={data?.scenarios ?? []} pagination={false}
                locale={{ emptyText: emptyFor("scenario") }}
                columns={[
                  { title: "场景", dataIndex: "scenario_name",
                    render: (v: string, r) => (
                      <Typography.Link data-testid={"focus-open-scenario-" + r.scenario_id}
                        onClick={() => nav("/scene/" + r.scenario_id)} strong>{v}</Typography.Link>
                    ) },
                  { title: "状态", dataIndex: "scenario_status", width: 110,
                    render: (v: string | null) => (v == null
                      ? <Tag>已不存在</Tag>
                      : v === "recycled" ? <Tag color="orange">回收站</Tag>
                        : <Tag color="green">{v === "normal" ? "正常" : v}</Tag>) },
                  { title: "操作", key: "ops", width: 100,
                    render: (_, r) => unfollowBtn("scenario", r.scenario_id) },
                ]} />
            )}
            {tab === "review" && (
              <Table data-testid="focus-table" rowKey="review_id" loading={loading}
                dataSource={data?.reviews ?? []} pagination={false}
                locale={{ emptyText: emptyFor("review") }}
                columns={[
                  { title: "评审", dataIndex: "review_name",
                    render: (v: string, r) => (
                      <Space size={8} wrap>
                        <Typography.Link data-testid={"focus-open-review-" + r.review_id}
                          onClick={() => nav("/reviews/" + r.review_id)} strong>{v}</Typography.Link>
                        {r.num != null && <Tag>#{r.num}</Tag>}
                      </Space>
                    ) },
                  { title: "操作", key: "ops", width: 100,
                    render: (_, r) => unfollowBtn("review", r.review_id) },
                ]} />
            )}
            {tab === "api_def" && (
              <Table data-testid="focus-table" rowKey="definition_id" loading={loading}
                dataSource={data?.api_defs ?? []} pagination={false}
                locale={{ emptyText: emptyFor("api_def") }}
                columns={[
                  { title: "接口定义", dataIndex: "definition_name",
                    render: (v: string, r) => (
                      <Typography.Link data-testid={"focus-open-api-def-" + r.definition_id}
                        onClick={() => nav("/api?def=" + encodeURIComponent(r.definition_id))} strong>{v}</Typography.Link>
                    ) },
                  { title: "状态", dataIndex: "definition_status", width: 110,
                    render: (v: string | null) => (v == null
                      ? <Tag>已不存在</Tag>
                      : v === "recycled" ? <Tag color="orange">回收站</Tag>
                        : <Tag color="green">{v === "complete" ? "已完成" : v === "draft" ? "草稿" : v}</Tag>) },
                  { title: "操作", key: "ops", width: 100,
                    render: (_, r) => unfollowBtn("api_def", r.definition_id) },
                ]} />
            )}
            {tab === "api_case" && (
              <Table data-testid="focus-table" rowKey="case_id" loading={loading}
                dataSource={data?.api_cases ?? []} pagination={false}
                locale={{ emptyText: emptyFor("api_case") }}
                columns={[
                  { title: "接口用例", dataIndex: "case_name",
                    render: (v: string, r) => (
                      <Typography.Link data-testid={"focus-open-api-case-" + r.case_id}
                        onClick={() => nav("/api-cases")} strong>{v}</Typography.Link>
                    ) },
                  { title: "状态", dataIndex: "case_status", width: 110,
                    render: (v: string | null) => (v == null
                      ? <Tag>已不存在</Tag>
                      : v === "recycled" ? <Tag color="orange">回收站</Tag>
                        : <Tag color="green">{v === "normal" ? "正常" : v}</Tag>) },
                  { title: "操作", key: "ops", width: 100,
                    render: (_, r) => unfollowBtn("api_case", r.case_id) },
                ]} />
            )}
            {/* D601：压测用例桶。行形状与接口用例桶同构（case_id/case_name/case_status）。
                perf_cases 是可选字段：缺省 [] 时表格走空态（emptyFor("perf_case")），
                不拿 undefined 当 dataSource 喂 antd。 */}
            {tab === "perf_case" && (
              <Table data-testid="focus-table" rowKey="case_id" loading={loading}
                dataSource={data?.perf_cases ?? []} pagination={false}
                locale={{ emptyText: emptyFor("perf_case") }}
                columns={[
                  { title: "压测用例", dataIndex: "case_name",
                    render: (v: string, r) => (
                      <Typography.Link data-testid={"focus-open-perf-case-" + r.case_id}
                        onClick={() => nav("/performance-cases")} strong>{v}</Typography.Link>
                    ) },
                  { title: "状态", dataIndex: "case_status", width: 110,
                    render: (v: string | null) => (v == null
                      ? <Tag>已不存在</Tag>
                      : v === "recycled" ? <Tag color="orange">回收站</Tag>
                        : <Tag color="green">{v === "normal" ? "正常" : v}</Tag>) },
                  // 0137：压测报告链接（后端 _attach_perf_reports 带的最近一份报告）。
                  { title: "报告", width: 130,
                    render: (_: unknown, r) => (
                      r.latest_report_id ? (
                        <Typography.Link data-testid={"focus-perf-report-" + r.case_id}
                          onClick={() => nav("/performance-reports/" + r.latest_report_id + "?from=workbench/focus")}>
                          最新报告{r.report_count ? `（共 ${r.report_count} 份）` : ""}
                        </Typography.Link>
                      ) : <Typography.Text type="secondary" className="tp-text-sm">暂无报告</Typography.Text>
                    ) },
                  { title: "操作", key: "ops", width: 100,
                    render: (_, r) => unfollowBtn("perf_case", r.case_id) },
                ]} />
            )}
            <div className="tp-cardfoot">
              <Typography.Text className="tp-cardfoot-note tp-text-sm" type="secondary">
 总数与工作台「我的关注 · 我创建的」卡同一个查询算出；关注对象进了回收站也照列，只标状态。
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
