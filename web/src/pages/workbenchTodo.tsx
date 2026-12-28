// 我的待办整页（7.1 / G18 工作台四页之一）：路由 /workbench/todo，
// 取数走 GET /workbench-todos（路由带 workbench/ 前缀、端点带 - 后缀，两者不同形，写清楚免得找错）。
//
// 与工作台卡的关系：卡上「待我执行 N · 待我评审 M」来自 /workbench-stats，本页各 total
// 来自 /workbench-todos——两端在后端吃**同一份 Select**（todo_queries 的 exec/review/todo_*_src，
// count 与当页只差 offset/limit）。所以这一页不许再拼任何过滤条件：前端每复刻一次 WHERE，
// 就多一把会漂移的尺子（任务卡 7.1 验收「计数与对应列表一致」的落点）。
//
// D614：待办补六桶（用例/计划/缺陷/接口定义/接口用例/场景），与原有两桶（待我执行/待我评审）
// 共八桶。每桶一条 Select 住 todo_queries，本页只翻当页。性能桶判 P2 不做（台账 E 265）。
// 0137：性能桶补上（第九桶 perf_case），并接入忽略、状态变更、版本筛选、项目侧栏与报告链接。
// D710（对齐 MS 待办页）：顶层 8 桶＝功能用例 / 测试计划 / 用例评审 / 缺陷管理 / 接口定义 /
// 接口用例 / 接口自动化 / 性能测试；旧「待我执行」并入功能用例的子视图。另加 列表 / 仪表盘
// 切换与「全部项目」下拉。跨项目聚合后端没有端点，选它只给诚实说明，不编数。
//
// 诚实口径：请求失败时各读数画「-」而不是 0（「没取到」≠「没有待办」，workbench.tsx
// 的钉死口径同族）；空态分清「真没有」与「没取到」。
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Key } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Alert, Button, Card, Drawer, Segmented, Select, Space, Table, Tabs, Tag, Typography, message } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import WorkbenchTabs from "../ui/WorkbenchTabs";
// D848：左列项目树（对齐 MS workstation .ms-aside-node-tree）；主从两栏走全站唯一 MasterDetail。
import MasterDetail from "../ui/MasterDetail";
import WorkbenchProjectTree from "../ui/WorkbenchProjectTree";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import EmptyState from "../ui/EmptyState";
import StatBlock from "../ui/StatBlock";
import { ListPager } from "../shared/listPagination";
import { useVersionOptionsFetch } from "../shared/versionOptions";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import {
  workbenchListApi, workbenchMetaApi,
  type WorkbenchProjectItem, type WorkbenchTodoPage,
} from "../api/workbench";
import { todoDrillHref } from "../shared/homeDrilldown";
import { CASE_STATUS_OPTIONS, functionalApi } from "../api/functional";
import { allowedStatuses, defectApi, statusMeta } from "../api/defect";

type Tab = "exec" | "review" | "case" | "plan" | "defect" | "api_def" | "api_case" | "scenario" | "perf_case";
// D710：MS 待办页的 8 个顶层页签（key 沿用 URL 的旧桶名）。「待我执行」不再独占顶层，
// 收进「功能用例」的子视图，与「待我处理」共用同一张页签与同一份 todo 查询结果。
type TopTab = "case" | "plan" | "review" | "defect" | "api_def" | "api_case" | "scenario" | "perf_case";
type CaseSub = "case" | "exec";
type TodoView = "list" | "dashboard";
const TOP_TABS: TopTab[] = ["case", "plan", "review", "defect", "api_def", "api_case", "scenario", "perf_case"];
// 「全部项目」在下拉里是一个真实可选项：后端没有跨项目聚合端点，选中后只画诚实空态。
const ALL_PROJECTS = "__all_projects__";

// D617：待办 8 桶的下钻入口（工作台待办卡 → /workbench/todo?bucket=<桶>）。
// 写端统一走 shared/homeDrilldown 的 todoDrillHref（不许手拼 '?bucket='）。
// 枚举与下面 Tab 联合同源：改 Tab 必须同步改 todoDrillHref 的入参类型。
// 0137：perf_case 还没登记进 shared 的 TodoBucket（不归本线改），它的落点单独拼一次。
const BUCKETS: Tab[] = ["exec", "review", "case", "plan", "defect", "api_def", "api_case", "scenario", "perf_case"];
const PERF_BUCKET_HREF = "/workbench/todo?bucket=perf_case";

function isBucket(s: string | null): s is Tab {
  return s !== null && (BUCKETS as string[]).includes(s);
}

/** D710：?bucket= 的读端。旧链接 ?bucket=exec 落「功能用例 → 待我执行」；缺省/非法也落
 *  待我执行（既有 e2e 的默认视图）；?bucket=review 等仍按旧桶名直达各自页签。 */
function parseLoc(bucket: string | null): { top: TopTab; sub: CaseSub } {
  if (bucket === "exec") return { top: "case", sub: "exec" };
  if (bucket === "case") return { top: "case", sub: "case" };
  if (bucket && (TOP_TABS as string[]).includes(bucket)) return { top: bucket as TopTab, sub: "case" };
  return { top: "case", sub: "exec" };
}

// 0137：可「忽略」的桶（与后端 workbench/services.py IGNORABLE_BUCKETS 逐字一致）。
// 待我执行 / 待我评审是别人指派来的工作，不提供忽略——只隐藏自己的，不假装别人没派。
const IGNORABLE: Tab[] = ["case", "plan", "defect", "api_def", "api_case", "scenario", "perf_case"];
const ROW_ID_FIELD: Partial<Record<Tab, string>> = {
  case: "case_id", plan: "plan_id", defect: "defect_id", api_def: "definition_id",
  api_case: "case_id", scenario: "scenario_id", perf_case: "case_id",
};

/** 从行里取出用于忽略/勾选的业务 id（后端主语 id 列，各桶命名不同）。 */
function rowSubjectId(t: Tab, row: unknown): string | null {
  const field = ROW_ID_FIELD[t];
  if (!field || row == null) return null;
  const v = (row as Record<string, unknown>)[field];
  return typeof v === "string" && v ? v : null;
}

/** 「没取到」的画法：null →「-」，绝不画 0（与 workbench.tsx 的 NO_DATA 同尺）。 */
const NO_DATA = "-";

export default function WorkbenchTodoPage() {
  const { project, setProject, user } = useAuth();
  const nav = useNavigate();
  // D617 写法 B：URL 当唯一真相（D710 沿用）。?bucket= 编码 8 个顶层页签与「功能用例」的
  // 两个子视图：?bucket=exec → 功能用例·待我执行（缺省/非法也落这里，保住既有链接），
  // ?bucket=case → 功能用例·待我处理，其余桶名仍直达各自页签。点页签/子视图写回 URL。
  const [sp, setSp] = useSearchParams();
  const urlTab = sp.get("bucket");
  const loc = parseLoc(urlTab);
  const [tab, setTab] = useState<TopTab>(loc.top);
  const [sub, setSub] = useState<CaseSub>(loc.sub);
  // D710：列表 / 仪表盘切换（两者吃同一份 /workbench-todos 结果，不另起请求）。
  const [view, setView] = useState<TodoView>("list");
  // D710：「全部项目」是下拉里的一格；后端没有跨项目聚合端点，选它只画说明（不发请求）。
  const [allMode, setAllMode] = useState(false);
  // URL 上的 bucket 变了（别的页签推了不同桶）→ 本页跟着换，不重挂载也生效。
  useEffect(() => {
    if (loc.top !== tab || (loc.top === "case" && loc.sub !== sub)) {
      setTab(loc.top);
      if (loc.top === "case") setSub(loc.sub);
    }
  }, [urlTab, tab, sub]); // loc 由 urlTab 派生
  const writeBucket = useCallback((b: Tab) => {
    setSp((prev) => { const n = new URLSearchParams(prev); n.set("bucket", b); return n; }, { replace: true });
  }, [setSp]);
  const pickTab = useCallback((t: TopTab) => {
    setTab(t);
    if (t === "case") { setSub("case"); writeBucket("case"); } else writeBucket(t);
  }, [writeBucket]);
  const pickSub = useCallback((s: CaseSub) => {
    setSub(s); writeBucket(s === "exec" ? "exec" : "case");
  }, [writeBucket]);
  // 当前真正露脸的桶（功能用例页签下是 sub）。计数、忽略、分页都跟着它走。
  const shownTab: Tab = tab === "case" ? sub : tab;
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const [versionId, setVersionId] = useState<string | undefined>(undefined);
  const [data, setData] = useState<WorkbenchTodoPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // 0137：忽略所选 / 项目侧栏。
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [ignoring, setIgnoring] = useState(false);
  const [projects, setProjects] = useState<WorkbenchProjectItem[]>([]);
  // D848：左列项目树。桌面直接放 288 列；≤1200px 收成抽屉入口（与 uiCases / adbCases 同款）。
  const narrow = useNarrowLayout();
  const [treeDrawerOpen, setTreeDrawerOpen] = useState(false);

  const perms = patternsForProject(project, user?.is_system_admin);
  const canIgnore = can(perms, "workbench:update");
  const canEditCase = can(perms, "functional:case:update");
  const canEditDefect = can(perms, "defect:defect:update");
  // 版本候选走全站唯一一份（shared/versionOptions）：启用版本管理关闭后自动回空 = 不画下拉。
  const versionOpts = useVersionOptionsFetch(project?.id);

  // 项目侧栏：当前用户可见项目（当前项目置前/标 current）。失败一律当没有侧栏，不挡主列表。
  useEffect(() => {
    if (!project?.id) { setProjects([]); return; }
    let alive = true;
    workbenchMetaApi.projects(project.id)
      .then((r) => { if (alive) setProjects(Array.isArray(r?.items) ? r.items : []); })
      .catch(() => { if (alive) setProjects([]); });
    return () => { alive = false; };
  }, [project?.id]);

  // D848：左树点项目与「项目」下拉同一套语义——回到具体项目态并切 ProjectOut；
  // 「全部项目」态下树不高亮（currentId 传 undefined），点任一项目即回到单项目视图。
  const pickFromTree = useCallback((p: WorkbenchProjectItem) => {
    setAllMode(false);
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
    // D710：「全部项目」没有跨项目聚合端点——不发请求、不拿某个项目的数字冒充全量。
    if (!project || allMode) return;
    setLoading(true);
    try {
      const r = await workbenchListApi.todos(query);
      setData(r); setErr(null);
    } catch (e) {
      // 失败要说出来并清数：留着旧数据翻页，读到的就是「第 3 页的新世界」配「第 1 页的总数」。
      setErr(e instanceof ApiErr ? e.message : "待办读取失败");
      setData(null);
    } finally { setLoading(false); }
  }, [project, query, allMode]);

  useEffect(() => { void load(); }, [load]);
  // 换页签回第 1 页：停在第 3 页换桶，落的是另一桶无关的切片（listPagination 注释③同 hazard）。
  useEffect(() => { setPage(1); }, [tab, sub]);
  // 换桶 / 刷新列表后清空勾选：上一桶的 id 不该被当成这一桶的忽略对象。
  useEffect(() => { setSelectedKeys([]); }, [shownTab, data]);
  // 换项目回第 1 页，并清掉上一项目的版本筛选（版本 id 不属于新项目）。
  useEffect(() => { setPage(1); setVersionId(undefined); }, [project?.id]);

  const bucketTotal = (t: Tab): number | null => {
    if (!data) return null;
    if (t === "exec") return data.my_execution_total;
    if (t === "review") return data.my_review_total;
    if (t === "case") return data.todo_case_total;
    if (t === "plan") return data.todo_plan_total;
    if (t === "defect") return data.todo_defect_total;
    if (t === "api_def") return data.todo_api_def_total;
    if (t === "api_case") return data.todo_api_case_total;
    if (t === "perf_case") return data.todo_perf_case_total ?? null;
    return data.todo_scenario_total;
  };
  const total = bucketTotal(shownTab);

  const ignoreIds = useCallback(async (ids: string[]) => {
    if (!project || ids.length === 0 || !IGNORABLE.includes(shownTab)) return;
    setIgnoring(true);
    try {
      const r = await workbenchMetaApi.ignore(project.id, shownTab, ids);
      message.success(`已忽略 ${r.ignored} 条`
        + (r.already_ignored > 0 ? `（另有 ${r.already_ignored} 条此前已忽略）` : ""));
      setSelectedKeys([]);
      await load();
    } catch (e) {
      message.error(e instanceof ApiErr ? e.message : "忽略失败");
    } finally { setIgnoring(false); }
  }, [project, shownTab, load]);

  const updateCaseStatus = useCallback(async (id: string, next: string) => {
    if (!project) return;
    try {
      await functionalApi.updateCase(id, { project_id: project.id, case_status: next });
      message.success("用例状态已更新");
      await load();
    } catch (e) {
      message.error(e instanceof ApiErr ? e.message : "用例状态更新失败");
    }
  }, [project, load]);

  const updateDefectStatus = useCallback(async (id: string, next: string) => {
    if (!project) return;
    try {
      await defectApi.update(id, { project_id: project.id, status: next });
      message.success("缺陷状态已更新");
      await load();
    } catch (e) {
      message.error(e instanceof ApiErr ? e.message : "缺陷状态更新失败");
    }
  }, [project, load]);

  // 每桶表格的行勾选：只有可忽略桶 + 有 workbench:update 才出现。
  const rowSel = canIgnore && IGNORABLE.includes(shownTab) ? {
    selectedRowKeys: selectedKeys,
    onChange: (keys: Key[]) => setSelectedKeys(keys.map(String)),
  } : undefined;
  // 行操作列：忽略（只对自己的待办生效）。
  const opCol = (t: Tab) => (IGNORABLE.includes(t) && canIgnore ? [{
    title: "操作", key: "__op", width: 84,
    render: (_: unknown, r: unknown) => {
      const id = rowSubjectId(t, r);
      return id ? (
        <Typography.Link data-testid={"todos-ignore-" + id} disabled={ignoring}
          onClick={() => void ignoreIds([id])}>忽略</Typography.Link>
      ) : null;
    },
  }] : []);

  // 这个空态有意不挂把手（D417 棘轮账上的一条，理由写在这）：待办由**别人**指派，
  // 「没有待你的活」不是本页能解决的问题——造一个「去计划里指派自己」的钮是把管理动作
  // 塞进个人待办页。desc 只解释口径、不写「打开 X 点 Y」那种指路话，所以 A′ 不咬。
  // D805：统计卡与空态标题的桶名统一到 MS 八桶词表（与 D710 的页签同一套叫法）。
  // 只改展示名，桶的 key、计数与深链不变；exec/review 是页内子视图，不在八桶里。
  const bucketLabel: Record<Tab, string> = {
    exec: "待你执行的用例", review: "待你评审的评审单",
    case: "待你处理的功能用例", plan: "待你处理的测试计划",
    defect: "待你处理的缺陷管理", api_def: "待你处理的接口定义",
    api_case: "待你处理的接口用例", scenario: "待你处理的接口自动化",
    perf_case: "待你处理的性能测试",
  };
  const bucketDesc: Record<Tab, string> = {
    exec: "计划里把功能用例指派给你、且还没人记录结论时，会出现在这里。",
    review: "别人发起评审并把你列为评审人、且有用例没出结论时，会出现在这里。",
    case: "你创建、且状态还没走到完结的功能用例。",
    plan: "你是负责人、且还没归档的计划。",
    defect: "你提的、且还没关闭或拒绝的缺陷。",
    api_def: "你负责、且还是草稿态的接口定义。",
    api_case: "你负责、且没被回收的接口用例。",
    scenario: "你负责、且没被回收的场景。",
    perf_case: "你创建、且状态正常的压测用例（忽略过的只对你自己隐藏）。",
  };
  const emptyFor = (what: Tab) => (
    <EmptyState testId="todos-empty" variant={err ? "error" : "first"}
      title={err ? "待办没取到，以上方提示为准" : "没有" + bucketLabel[what]}
      desc={err ? undefined : bucketDesc[what]} />
  );

  // D617：计数格可点 → 切到对应桶。StatBlock 只有 to（点击即 navigate，ui/StatBlock.tsx:33），
  // 没有 onClick——所以这里给 to=todoDrillHref(t)，导航到 ?bucket=<桶>；本页的 ?bucket= 读端
  // （上面那个 useEffect）跟着 URL 换 tab，闭环成立。不传 onClick（StatBlock 不认，传了会被静默丢弃）。
  const statProps = (t: Tab, label: string, testId: string, hint: string) => ({
    label, size: "md" as const, testId, value: bucketTotal(t) ?? NO_DATA, hint,
    to: t === "perf_case" ? PERF_BUCKET_HREF : todoDrillHref(t),
  });

  // D848：左列项目树——桌面放 288 列（MasterDetail 的默认宽），≤1200px 收成抽屉；
  // 同一份树节点两处共用。当前项目高亮；「全部项目」态下不高亮任何项目。
  const treeNode = (
    <Card size="small">
      <WorkbenchProjectTree projects={projects} currentId={allMode ? undefined : project?.id}
        onPick={pickFromTree} />
    </Card>
  );

  return (
    <div className="tp-fill-stack" data-testid="page-wb-todos">
      <WorkbenchTabs active="todo" />
      <PageHead title="我的待办"
        desc="待我执行＝计划里指派给我、还没有人工结论的功能用例；待我评审＝我是评审人且名下有未出结论的用例；其余七桶按「我负责 / 我创建且未完结」如实带出。数字与工作台待办卡同源。" />
      <ProjectGate>
        {err && (
          <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="todos-error"
            message={err}
            action={<a data-testid="todos-retry" onClick={() => void load()}>重试</a>} />
        )}
        <div className="tp-fill tp-tree-page">
          <MasterDetail
            sideWidth={narrow ? 120 : 288}
            sideStyle={narrow ? { marginBottom: 8 } : undefined}
            resizable={!narrow} sideStorageKey="workbench-todo.tree.width" projectId={project?.id ?? null}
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
            {/* D710：列表 / 仪表盘是同一份 /workbench-todos 的两种画法，不另起请求。 */}
            {/* D1182：对齐 MS 待办页——视图切换（列表/仪表盘）在内容区左上、屏前左侧起线，
                此前贴右；只改对齐，Segmented 与三个 testid 原样保留。 */}
            <div data-testid="todos-view-bar" style={{ padding: "12px 16px 0", display: "flex", justifyContent: "flex-start" }}>
              {/* D1871：MS 待办页「列表 / 仪表盘」是 el-button-group，1440/1024 实测按钮高 32px；
                  本地是 antd Segmented，此前 size=small 只有 24px。改默认档（32px）对齐高度。 */}
              <Segmented data-testid="todos-view-switch" value={view}
                onChange={(v) => setView(v as TodoView)}
                options={[
                  { label: <span data-testid="todos-view-list">列表</span>, value: "list" },
                  { label: <span data-testid="todos-view-dashboard">仪表盘</span>, value: "dashboard" },
                ]} />
            </div>
            {(projects.length > 0 || versionOpts.length > 0) && (
              <div data-testid="todos-filters"
                style={{ padding: "12px 16px 0", display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                {projects.length > 0 && (
                  <Space size={6}>
                    <Typography.Text type="secondary" className="tp-text-sm">项目</Typography.Text>
                    <Select size="small" data-testid="todos-project-select"
                      value={allMode ? ALL_PROJECTS : project?.id}
                      style={{ minWidth: 160 }}
                      options={[
                        { value: ALL_PROJECTS, label: "全部项目" },
                        ...projects.map((p) => ({
                          value: p.id,
                          label: p.archived ? p.name + "（已归档）" : p.name,
                        })),
                      ]}
                      onChange={(pid: string) => {
                        if (pid === ALL_PROJECTS) {
                          // 没有跨项目聚合端点：不发请求、不留旧项目数字冒充全量。
                          setAllMode(true); setData(null); setErr(null);
                          return;
                        }
                        setAllMode(false);
                        if (pid === project?.id) return;
                        const p = projects.find((x) => x.id === pid);
                        if (!p) return;
                        // 只带最小项目信息切换；权限位由后端按新项目重算（不把旧项目 my_perms 带过去）。
                        setProject({
                          id: p.id, name: p.name, description: null,
                          status: p.archived ? "archived" : "normal",
                          my_role: project?.my_role ?? "MEMBER",
                        });
                      }} />
                  </Space>
                )}
                {versionOpts.length > 0 && (
                  <Space size={6}>
                    <Typography.Text type="secondary" className="tp-text-sm">版本</Typography.Text>
                    <Select size="small" data-testid="todos-version-select" allowClear
                      placeholder="全部版本" value={versionId} style={{ minWidth: 140 }}
                      options={versionOpts.map((v) => ({
                        value: v.id, label: v.name + (v.latest ? "（最新）" : ""),
                      }))}
                      onChange={(v?: string) => { setVersionId(v ?? undefined); setPage(1); }} />
                  </Space>
                )}
              </div>
            )}
            {allMode ? (
              <div style={{ padding: "12px 16px 0" }}>
                <EmptyState variant="locked" testId="todos-all-projects-empty"
                  title="全部项目暂不支持汇总"
                  desc="待办按项目分别统计。请在上方「项目」下拉里选择具体项目查看。" />
              </div>
            ) : view === "list" ? (
            <>
            <div className="tp-statstrip tp-statstrip--wrap" style={{ padding: "12px 16px 0" }}>
              <StatBlock {...statProps("exec", "待我执行", "todos-total-exec", "计划内指派给我、尚无结论的功能用例")} />
              <StatBlock {...statProps("review", "待我评审", "todos-total-review", "我是评审人、名下有未出结论的用例")} />
              <StatBlock {...statProps("case", "待处理功能用例", "todos-total-case", "我创建且未完结的功能用例")} />
              <StatBlock {...statProps("plan", "待处理测试计划", "todos-total-plan", "我是负责人且未归档")} />
              <StatBlock {...statProps("defect", "待处理缺陷管理", "todos-total-defect", "我提的且未关闭")} />
              <StatBlock {...statProps("api_def", "待处理接口定义", "todos-total-api-def", "我负责且草稿态")} />
              <StatBlock {...statProps("api_case", "待处理接口用例", "todos-total-api-case", "我负责且未回收")} />
              <StatBlock {...statProps("scenario", "待处理接口自动化", "todos-total-scenario", "我负责且未回收")} />
              <StatBlock {...statProps("perf_case", "待处理性能测试", "todos-total-perf-case", "我创建且状态正常的压测用例")} />
            </div>
            <Tabs data-testid="todos-tabs" className="tp-wbtabs" activeKey={tab} onChange={(k) => pickTab(k as TopTab)}
              style={{ padding: "0 16px" }}
              items={[
                { key: "case", label: `功能用例${data ? " " + data.todo_case_total : ""}` },
                { key: "plan", label: `测试计划${data ? " " + data.todo_plan_total : ""}` },
                { key: "review", label: `用例评审${data ? " " + data.my_review_total : ""}` },
                { key: "defect", label: `缺陷管理${data ? " " + data.todo_defect_total : ""}` },
                { key: "api_def", label: `接口定义${data ? " " + data.todo_api_def_total : ""}` },
                { key: "api_case", label: `接口用例${data ? " " + data.todo_api_case_total : ""}` },
                { key: "scenario", label: `接口自动化${data ? " " + data.todo_scenario_total : ""}` },
                { key: "perf_case", label: `性能测试${data && data.todo_perf_case_total != null ? " " + data.todo_perf_case_total : ""}` },
              ]} />
            {tab === "case" && (
              <div style={{ padding: "0 16px 8px" }}>
                <Segmented size="small" data-testid="todos-sub-switch" value={sub}
                  onChange={(v) => pickSub(v as CaseSub)}
                  options={[
                    { label: <span data-testid="todos-sub-exec">待我执行{data ? " " + data.my_execution_total : ""}</span>, value: "exec" },
                    { label: <span data-testid="todos-sub-case">待我处理{data ? " " + data.todo_case_total : ""}</span>, value: "case" },
                  ]} />
              </div>
            )}
            {canIgnore && IGNORABLE.includes(shownTab) && (
              <div data-testid="todos-batch-bar" style={{ padding: "0 16px 8px" }}>
                <Space size={8} wrap>
                  <Button size="small" data-testid="todos-batch-ignore" loading={ignoring}
                    disabled={selectedKeys.length === 0}
                    onClick={() => void ignoreIds(selectedKeys)}>
                    忽略所选{selectedKeys.length > 0 ? ` (${selectedKeys.length})` : ""}
                  </Button>
                  <Typography.Text type="secondary" className="tp-text-sm">
                    忽略后这一条不再出现在你的待办计数与列表里（只对你生效，不改数据本身）。
                  </Typography.Text>
                </Space>
              </div>
            )}
            {shownTab === "exec" && (
              <Table className="tp-tablecard" data-testid="todos-table" rowKey="link_id" loading={loading}
                dataSource={data?.my_executions ?? []} pagination={false}
                locale={{ emptyText: emptyFor("exec") }}
                columns={[
                  { title: "用例", dataIndex: "case_name",
                    render: (v: string, r) => (
                      <Space size={8} wrap>
                        <Typography.Link data-testid={"todos-open-exec-" + r.link_id}
                          onClick={() => nav("/functional/cases/" + r.case_id)} strong>{v}</Typography.Link>
                        {r.num != null && <Tag>#{r.num}</Tag>}
                        {r.priority && <Tag>{r.priority}</Tag>}
                      </Space>
                    ) },
                  { title: "所属计划", dataIndex: "plan_name", width: 240,
                    render: (v: string, r) => (
                      <Typography.Link data-testid={"todos-open-plan-" + r.plan_id}
                        onClick={() => nav("/plans/" + r.plan_id)}>{v}</Typography.Link>
                    ) },
                ]} />
            )}
            {shownTab === "review" && (
              <Table className="tp-tablecard" data-testid="todos-table" rowKey="review_id" loading={loading}
                dataSource={data?.my_reviews ?? []} pagination={false}
                locale={{ emptyText: emptyFor("review") }}
                columns={[
                  { title: "评审单", dataIndex: "review_name",
                    render: (v: string, r) => (
                      <Space size={8}>
                        <Typography.Link data-testid={"todos-open-review-" + r.review_id}
                          onClick={() => nav("/reviews/" + r.review_id)} strong>{v}</Typography.Link>
                        <Tag>#{r.num}</Tag>
                      </Space>
                    ) },
                ]} />
            )}
            {shownTab === "case" && (
              <Table className="tp-tablecard" data-testid="todos-table" rowKey="case_id" loading={loading}
                dataSource={data?.todo_cases ?? []} pagination={false}
                rowSelection={rowSel}
                locale={{ emptyText: emptyFor("case") }}
                columns={[
                  { title: "用例", dataIndex: "case_name",
                    render: (v: string, r) => (
                      <Space size={8} wrap>
                        <Typography.Link data-testid={"todos-open-case-" + r.case_id}
                          onClick={() => nav("/functional/cases/" + r.case_id)} strong>{v}</Typography.Link>
                        {r.num != null && <Tag>#{r.num}</Tag>}
                      </Space>
                    ) },
                  { title: "状态", dataIndex: "case_status", width: 180,
                    render: (v: string | null, r) => (
                      <Space size={6} wrap>
                        {v == null ? <Tag>—</Tag> :
                          <Tag color={v === "completed" ? "green" : "blue"}>{v === "prepare" ? "准备中" : v === "underway" ? "进行中" : v === "completed" ? "已完成" : v}</Tag>}
                        {canEditCase && v != null && (
                          <Select size="small" data-testid={"todos-status-case-" + r.case_id}
                            value={v} style={{ width: 92 }} options={CASE_STATUS_OPTIONS}
                            onChange={(nv: string) => void updateCaseStatus(r.case_id, nv)} />
                        )}
                      </Space>
                    ) },
                  ...opCol("case"),
                ]} />
            )}
            {shownTab === "plan" && (
              <Table className="tp-tablecard" data-testid="todos-table" rowKey="plan_id" loading={loading}
                dataSource={data?.todo_plans ?? []} pagination={false}
                rowSelection={rowSel}
                locale={{ emptyText: emptyFor("plan") }}
                columns={[
                  { title: "计划", dataIndex: "plan_name",
                    render: (v: string, r) => (
                      <Typography.Link data-testid={"todos-open-plan-" + r.plan_id}
                        onClick={() => nav("/plans/" + r.plan_id)} strong>{v}</Typography.Link>
                    ) },
                  ...opCol("plan"),
                ]} />
            )}
            {shownTab === "defect" && (
              <Table className="tp-tablecard" data-testid="todos-table" rowKey="defect_id" loading={loading}
                dataSource={data?.todo_defects ?? []} pagination={false}
                rowSelection={rowSel}
                locale={{ emptyText: emptyFor("defect") }}
                columns={[
                  { title: "缺陷", dataIndex: "title",
                    render: (v: string, r) => (
                      <Space size={8} wrap>
                        <Typography.Link data-testid={"todos-open-defect-" + r.defect_id}
                          onClick={() => nav("/defects/" + r.defect_id)} strong>{v}</Typography.Link>
                        {r.num != null && <Tag>#{r.num}</Tag>}
                      </Space>
                    ) },
                  { title: "状态", dataIndex: "status", width: 180,
                    render: (v: string | null, r) => (
                      <Space size={6} wrap>
                        {v == null ? <Tag>—</Tag> :
                          <Tag color={v === "closed" || v === "rejected" ? "default" : v === "resolved" ? "green" : "blue"}>{v}</Tag>}
                        {canEditDefect && v != null && (
                          <Select size="small" data-testid={"todos-status-defect-" + r.defect_id}
                            value={v} style={{ width: 92 }}
                            options={allowedStatuses(v).map((s) => ({ value: s, label: statusMeta(s).label }))}
                            onChange={(nv: string) => void updateDefectStatus(r.defect_id, nv)} />
                        )}
                      </Space>
                    ) },
                  ...opCol("defect"),
                ]} />
            )}
            {shownTab === "api_def" && (
              <Table className="tp-tablecard" data-testid="todos-table" rowKey="definition_id" loading={loading}
                dataSource={data?.todo_api_defs ?? []} pagination={false}
                rowSelection={rowSel}
                locale={{ emptyText: emptyFor("api_def") }}
                columns={[
                  { title: "接口", dataIndex: "definition_name",
                    render: (v: string, r) => (
                      <Typography.Link data-testid={"todos-open-api-def-" + r.definition_id}
                        onClick={() => nav("/api?def=" + encodeURIComponent(r.definition_id))} strong>{v}</Typography.Link>
                    ) },
                  { title: "状态", dataIndex: "status", width: 110,
                    render: (v: string | null) => (v == null ? <Tag>—</Tag> :
                      <Tag color={v === "complete" ? "green" : "blue"}>{v === "draft" ? "草稿" : v === "complete" ? "已完成" : v}</Tag>) },
                  ...opCol("api_def"),
                ]} />
            )}
            {shownTab === "api_case" && (
              <Table className="tp-tablecard" data-testid="todos-table" rowKey="case_id" loading={loading}
                dataSource={data?.todo_api_cases ?? []} pagination={false}
                rowSelection={rowSel}
                locale={{ emptyText: emptyFor("api_case") }}
                columns={[
                  { title: "接口用例", dataIndex: "case_name",
                    render: (v: string, r) => (
                      <Typography.Link data-testid={"todos-open-api-case-" + r.case_id}
                        onClick={() => nav("/api-cases")} strong>{v}</Typography.Link>
                    ) },
                  { title: "状态", dataIndex: "status", width: 110,
                    render: (v: string | null) => (v == null ? <Tag>—</Tag> :
                      <Tag color={v === "normal" ? "green" : "orange"}>{v === "normal" ? "正常" : v === "recycled" ? "回收站" : v}</Tag>) },
                  ...opCol("api_case"),
                ]} />
            )}
            {shownTab === "scenario" && (
              <Table className="tp-tablecard" data-testid="todos-table" rowKey="scenario_id" loading={loading}
                dataSource={data?.todo_scenarios ?? []} pagination={false}
                rowSelection={rowSel}
                locale={{ emptyText: emptyFor("scenario") }}
                columns={[
                  { title: "场景", dataIndex: "scenario_name",
                    render: (v: string, r) => (
                      <Typography.Link data-testid={"todos-open-scenario-" + r.scenario_id}
                        onClick={() => nav("/scene/" + r.scenario_id)} strong>{v}</Typography.Link>
                    ) },
                  { title: "状态", dataIndex: "status", width: 110,
                    render: (v: string | null) => (v == null ? <Tag>—</Tag> :
                      <Tag color={v === "normal" ? "green" : "orange"}>{v === "normal" ? "正常" : v === "recycled" ? "回收站" : v}</Tag>) },
                  ...opCol("scenario"),
                ]} />
            )}
            {shownTab === "perf_case" && (
              <Table className="tp-tablecard" data-testid="todos-table" rowKey="case_id" loading={loading}
                dataSource={data?.todo_perf_cases ?? []} pagination={false}
                rowSelection={rowSel}
                locale={{ emptyText: emptyFor("perf_case") }}
                columns={[
                  { title: "压测用例", dataIndex: "case_name",
                    render: (v: string, r) => (
                      <Typography.Link data-testid={"todos-open-perf-case-" + r.case_id}
                        onClick={() => nav("/performance-cases")} strong>{v}</Typography.Link>
                    ) },
                  { title: "状态", dataIndex: "status", width: 110,
                    render: (v: string | null) => (v == null ? <Tag>—</Tag> :
                      <Tag color={v === "normal" ? "green" : "orange"}>{v === "normal" ? "正常" : v === "recycled" ? "回收站" : v}</Tag>) },
                  { title: "报告", width: 150,
                    render: (_: unknown, r) => (
                      r.latest_report_id ? (
                        <Typography.Link data-testid={"todos-perf-report-" + r.case_id}
                          onClick={() => nav("/performance-reports/" + r.latest_report_id + "?from=workbench/todo")}>
                          最新报告{r.report_count ? `（共 ${r.report_count} 份）` : ""}
                        </Typography.Link>
                      ) : <Typography.Text type="secondary" className="tp-text-sm">暂无报告</Typography.Text>
                    ) },
                  ...opCol("perf_case"),
                ]} />
            )}
            <div className="tp-cardfoot">
              <Typography.Text className="tp-cardfoot-note tp-text-sm" type="secondary">
                总数与工作台待办卡同一个查询算出；本页只翻当页。
              </Typography.Text>
              <ListPager current={page} pageSize={size} total={total}
                onPage={setPage} onPageSize={setSize} />
            </div>
            </>
            ) : (
              /* D710：仪表盘视图＝同一份 /workbench-todos 的八桶读数，不画表格/分页/勾选。 */
              <div className="tp-statstrip tp-statstrip--wrap" data-testid="todos-dashboard" style={{ padding: "12px 16px 0" }}>
                {TOP_TABS.map((t) => (
                  <StatBlock key={t} {...statProps(t,
                    t === "case" ? "功能用例" : t === "plan" ? "测试计划" : t === "review" ? "用例评审" :
                    t === "defect" ? "缺陷管理" : t === "api_def" ? "接口定义" : t === "api_case" ? "接口用例" :
                    t === "scenario" ? "接口自动化" : "性能测试",
                    "todos-dash-" + t,
                    t === "case" ? "我创建且未完结的功能用例" : t === "plan" ? "我是负责人且未归档" :
                    t === "review" ? "我是评审人、名下有未出结论的用例" : t === "defect" ? "我提的且未关闭" :
                    t === "api_def" ? "我负责且草稿态" : t === "api_case" ? "我负责且未回收" :
                    t === "scenario" ? "我负责且未回收" : "我创建且状态正常的压测用例")} />
                ))}
              </div>
            )}
          </Card>
          </MasterDetail>
        </div>
      </ProjectGate>
    </div>
  );
}
