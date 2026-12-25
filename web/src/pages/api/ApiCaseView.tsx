// 跨定义平铺 CASE 视图（Phase 2.2 / 差距 G14：MS「接口测试→用例」列表页的诚实投影）。
//
// 后端 app/modules/api_test/case_view_services.py 为准：GET /api-case-view（perm api:case:read），
// 行集 = 非回收用例 ∩ 存活接口 ∩ 可见性——与接口管理页同一把尺，页面脚注把口径说在明处。
//
// 本文件**不碰 api.tsx**（L6：三个 1600+ 行大页无人认领，入口挂载一律归 leader）。
// 交付形态 = 自包含组件（自己读 useAuth/自己取数），落点补丁逐字写在收官报告清单 6。
//
// 工具栏口径：/api-case-view 没有 filter_meta 视图协议，ListToolbar 的筛选引擎接不上——
// 按 D426 performanceReports.tsx 的先例：列设置走同一份 ColumnSettingsPopover 实现（不 fork），
// 关键词/优先级是自己驱动的服务端筛选（keyword = 用例名 OR 接口名；priority 只收 P0–P3，
// 后端 pydantic 对越界值回 422，所以选择器只摆这四个档）。
//
// 批量执行走既有 POST /api-cases/batch-run（case_view_services.py 文件头点名复用，本视图不开执行面）：
// 预检全有或全无、执行逐条进行，所以回包可能是「跑了 7 条、3 条各自失败」——逐条摆出来，
// 一句 toast 会把没跑的说过（CaseList.tsx D332 的同一条教训）。env_id 不给 = 每条走
// 各自模块链解析的默认环境（后端 schema 原文），弹窗文案这么写。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Input, Modal, Select, Space, Tag, Tooltip, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useNavigate } from "react-router-dom";
import { EditOutlined, ReloadOutlined } from "../../ui/icons";
import AdminTable from "../../ui/AdminTable";
import { SELECT_COL_WIDTH } from "../../ui/useRowSelect";
import SelectScopeTitle from "../../ui/SelectScopeTitle";
import type { BatchMenuSpec } from "../../ui/batchMenu";
import EmptyState from "../../ui/EmptyState";
import ListFooter from "../../ui/ListFooter";
import ListPanel from "../../ui/ListPanel";
import ModalShell from "../../ui/ModalShell";
import EditorField from "../../ui/EditorField";
import RowActions from "../../ui/RowActions";
import { FilterBar } from "../../ui/Toolbar";
import { ColumnSettingsPopover, useColumnPrefs } from "../../shared/listToolbar/ListToolbar";
import { useVersionOptionsFetch } from "../../shared/versionOptions";
import { applyColumnPrefs, columnsScrollX, type ColumnChoice } from "../../shared/listFilters";
import { useNarrowColumns } from "../../shared/useNarrowColumns";
import { useNarrowLayout } from "../../ui/useNarrowLayout";
import { STATUSES, vocabMeta } from "../../shared/runVocab";
import { fmtTime } from "../../shared/timefmt";
import { useAuth } from "../../auth/store";
import { can, patternsForProject } from "../../auth/perms";
import { post } from "../../api/client";
import { apiCaseViewApi, type CaseViewRow } from "../../api/apiCase";

// 勾选列 32 / 柔性列地板 220：沿用 api.tsx 的 API_SELECT_WIDTH / API_NAME_FLOOR 实测口径
// （同型内容同一把尺）。其余定宽是「回收站/最长内容下限」式估宽，**布局未实测，待 Wave 3**。
const SELECT_WIDTH = 32;
const NAME_FLOOR = 220;

// 默认藏 env/upd：默认视图（勾选+名称+接口+优先级+最近结果+最近运行时间+负责人+操作）= 8 列，
// 首屏 ≤8 是设计决定；定宽合计 728 + 32 + 220 = 980 ≤ 容器实测 1124（api.tsx 同一把尺），
// 15 列全开 958 + 32 + 220 = 1210 > 1124 —— 默认藏列因此不是白做的。
const CASE_VIEW_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "用例名" },
  { key: "def", label: "所属接口" },
  { key: "prio", label: "优先级" },
  { key: "owner", label: "负责人" },
  { key: "result", label: "最近结果" },
  { key: "lastat", label: "最近运行时间" },
  { key: "env", label: "环境", defaultHidden: true },
  { key: "upd", label: "更新时间", defaultHidden: true },
];
const CASE_VIEW_COL_KEYS = CASE_VIEW_COL_CHOICES.map((c) => c.key);

// priority 词表 = 后端 CaseViewIn 的四档（越界 422），选择器只摆这四档。
const PRIORITY_OPTIONS = ["P0", "P1", "P2", "P3"].map((p) => ({ value: p, label: p }));

// 批量执行回包形状 = 后端 ApiCaseBatchRunOut（runs+failed 之和 = 请求条数，测试钉死的不变式）。
type BatchRunRow = { case_id: string; run_id: string; ok: boolean; passed: boolean;
  status: number | null; run_status: string | null };
type BatchRunFail = { case_id: string; code: string; message: string };

export default function ApiCaseView() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canRead = can(perms, "api:case:read");
  const canRun = can(perms, "api:case:run");
  const canUpdate = can(perms, "api:case:update");
  const nav = useNavigate();
  // D617：首页「接口用例数」格的下钻入口（shared/homeDrilldown 写端拼 ?drill=api_case）。
  // 写法 B：URL 当唯一真相。接口用例列表默认视图（status==normal + 可见，case_view_services.py
  // 文件头）与首页 cases 计数同口径，所以这条参数**不新增筛选**——它只是「进场口径」的标记，
  // 让深链可分享、可回退；目标页默认就是那一屏。故这里不读它、也不为它立 state（宁可不读，
  // 也不立一个没人用的 state——那是下一份「只写不读的死路」，台账 §2.2 事实三的反面教材）。

  const [current, setCurrent] = useState(1);
  const [size, setSize] = useState(20);
  const [keywordDraft, setKeywordDraft] = useState("");
  const [keyword, setKeyword] = useState("");           // 已提交的搜索词（回车/点按钮才算）
  const [priority, setPriority] = useState<string | undefined>();
  const [rows, setRows] = useState<CaseViewRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [colPref, setColPref] = useColumnPrefs("api_case_view", CASE_VIEW_COL_KEYS);
  // D855：窄档两级收列（同 D830/D854 口径）：≤1439 先收「最近运行时间」，≤1200 再收「最近结果」。
  const narrowCols = useNarrowColumns();
  const narrowLayout = useNarrowLayout();
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchResult, setBatchResult] = useState<{ runs: BatchRunRow[]; failed: BatchRunFail[] } | null>(null);
  // W2：批量编辑。镜像 api.tsx:1156 的三态哨兵——「不改动」与「清成空」是两件事，
  // 混在一个 undefined 上就会误改 N 行的版本。ApiCase 无 tags 列，故只有优先级/可见性/版本。
  const KEEP = "__keep__";
  const CLEAR = "__clear__";
  const [editOpen, setEditOpen] = useState(false);
  const [editPrio, setEditPrio] = useState<string>(KEEP);
  const [editPublic, setEditPublic] = useState<string>(KEEP);
  const [editVersion, setEditVersion] = useState<string>(KEEP);
  const [editBusy, setEditBusy] = useState(false);
  const versionOpts = useVersionOptionsFetch(pid);

  async function submitEdit(): Promise<void> {
    const body: Record<string, unknown> = { project_id: pid, case_ids: selected };
    if (editPrio !== KEEP) body.priority = editPrio;
    if (editPublic !== KEEP) body.project_public = editPublic === "public";
    if (editVersion !== KEEP) {
      body.version_set = true;
      body.version_id = editVersion === CLEAR ? null : editVersion;
    }
    // 后端 empty_update 会 422，但那一屏用户看不到「哪里没填」——本地先挡一次并说清楚
    if (Object.keys(body).length <= 2) {
      message.warning("至少改一项：优先级、公开性或所属版本");
      return;
    }
    setEditBusy(true);
    try {
      const r = await post<{ ok: boolean; affected: number }>("/api-cases/batch-update", body);
      message.success("已更新 " + r.affected + " 条用例");
      setEditOpen(false);
      setSelected([]);
      await load();
    } catch { /* client 已 toast */ }
    finally { setEditBusy(false); }
  }

  const load = useCallback(async () => {
    if (!canRead) return;   // 没有进门位就不打请求（请求也会被后端 403，前端先说不更诚实）
    setLoading(true); setFailed(false);
    try {
      const r = await apiCaseViewApi.list({
        project_id: pid, current, size,
        keyword: keyword.trim() || undefined, priority,
      });
      setRows(r.items);
      setTotal(r.total ?? null);
      setSelected([]);
    } catch {
      // 取列表失败 ≠ 查到 0 条：清空行集、立错误态，绝不拿空表冒充实测为空。
      setRows([]); setTotal(null); setFailed(true);
    } finally { setLoading(false); }
  }, [pid, current, size, keyword, priority, canRead]);

  useEffect(() => { void load(); }, [load]);

  const hasFilters = keyword.trim() !== "" || priority !== undefined;
  const nameOf = (id: string): string => rows.find((r) => r.id === id)?.name ?? id;

  async function doBatchRun(): Promise<void> {
    setBatchBusy(true);
    try {
      // env_id 不给：每条走各自模块链解析的默认环境（后端 ApiCaseBatchRunIn 原文口径）。
      const r = await post<{ runs: BatchRunRow[]; failed: BatchRunFail[] }>(
        "/api-cases/batch-run", { project_id: pid, case_ids: selected });
      setBatchResult(r);
      await load();
    } catch { /* 预检段整批拒（404/422）：client 已 toast 原话，没有部分结果可摆 */ }
    finally { setBatchBusy(false); }
  }
  function batchRun(): void {
    // 后端 case_ids 上限 100（执行不是软删，几百条一次排队会挤住执行队列）——
    // 超了先拦住说清楚，不让用户点到 422（CaseList 同口径同文案）。
    if (selected.length > 100) {
      message.warning("单次最多批量执行 100 条，请先用筛选缩小范围或分批执行");
      return;
    }
    Modal.confirm({
      centered: true,
      title: "执行选中的 " + selected.length + " 条用例？",
      content: "未选环境：每条走各自模块链解析出的默认环境。每条各自真实发送一次请求并各留一条"
        + "运行记录。预检不过（有用例已回收、不可见或定义在回收站）整批一条都不发；"
        + "预检过了之后单条失败只影响那一条。",
      okText: "开始执行",
      onOk: doBatchRun,
    });
  }

  // defaultHidden 必须同时写在 COL_CHOICES 与列定义上（performanceReports.tsx 钉过的教训）：
  // 面板按 choices 算勾选项，applyColumnPrefs 按列上的 defaultHidden 过滤，两处漏一处
  // 就是「面板说隐藏、表格里还在」。每列显式 key 是 applyColumnPrefs 的过滤键。
  const cols: Array<ColumnsType<CaseViewRow>[number] & { defaultHidden?: boolean }> = [
    { title: "用例名", key: "name", dataIndex: "name",
      render: (v: string) => <Typography.Text>{v}</Typography.Text> },
    { title: "所属接口", key: "def", width: 240,
      render: (_: unknown, r: CaseViewRow) => (
        <div>
          <Tag>{r.definition_method}</Tag>
          <Typography.Text>{r.definition_name}</Typography.Text>
          <div><Typography.Text type="secondary" className="tp-text-sm tp-mono">
            {r.definition_path}
          </Typography.Text></div>
        </div>
      ) },
    { title: "优先级", key: "prio", dataIndex: "priority", width: 72,
      render: (v: string) => <Tag>{v}</Tag> },
    { title: "负责人", key: "owner", dataIndex: "owner_name", width: 96, defaultHidden: true,
      render: (v: string | null) => v ?? "—" },
    { title: "最近结果", key: "result", dataIndex: "last_run_status", width: 104,
      render: (v: string | null) => v === null
        // 「从没跑过」是真事实，和「取不到」两回事；画「—」会让用户以为是口径缺口。
        ? <Typography.Text type="secondary" className="tp-text-sm">从没跑过</Typography.Text>
        : <Tag color={vocabMeta(STATUSES, v).color}>{vocabMeta(STATUSES, v).label}</Tag> },
    { title: "最近运行时间", key: "lastat", dataIndex: "last_run_at", width: 120,
      render: (v: string | null) => fmtTime(v) ?? "—" },
    { title: "环境", key: "env", dataIndex: "env_name", width: 110, defaultHidden: true,
      render: (v: string | null) => v ?? "—" },
    { title: "更新时间", key: "upd", dataIndex: "updated_at", width: 120, defaultHidden: true,
      render: (v: string | null) => fmtTime(v) ?? "—" },
    // 操作列对位 MeterSphere 用例列表 ApiCaseSimpleList.vue（operator-width 覆盖为 "190px"）。
    // 本视图是跨接口平铺的只读投影，行内实有动作只有「打开用例」——对位 MS simpleOperators 的
    // 编辑圆形按钮（点进用例编辑），不新造本视图没有的执行/复制/删除 handler。锚点沿用 apicase-row-open。
    { title: "操作", key: "ops", width: 190, fixed: "right", render: (_: unknown, r: CaseViewRow) => (
      <RowActions testId={"apicase-row-" + r.id}
        operators={[{
          key: "open", label: "打开用例", icon: <EditOutlined />, tone: "primary" as const,
          testId: "apicase-row-open",
          // 深链既有：#/api?def=<id>&tab=case（api.tsx L347 的 Ctrl+K 直达同款入口）。
          // L-4 补 `&case=`：这一页是跨接口平铺，人点的就是**这一条**用例，只带 def+tab
          // 等于把「哪一条」这段已知信息在路上扔掉，落地还得自己找。落点由
          // api/CaseList.tsx 的 useRowDeepLink 认行、标行、滚过去。
          onClick: () => nav("/api?def=" + encodeURIComponent(r.definition_id)
            + "&tab=case&case=" + encodeURIComponent(r.id)),
        }]} />
    ) },
  ];
  // D855：窄档收列。真浏览器实测（web/.tmp/r2-api-d855-measure.mjs，四档×侧栏两态）改前：
  //   默认视图 scroll.x 978（勾选实测 72 + 用例名地板 220 + 接口 240 + 优先级 72 + 结果 104
  //   + 最近运行时间 120 + 操作 190）；1440/1280 两态装得下，1152 展开 958 差 20、
  //   1024 展开 830 差 148、1024 折叠 936 差 42。
  //   ≤1439（narrowCols）先收「最近运行时间」120 ⇒ 858：1152 两态、1024 折叠都过。
  //   ≤1200（narrowLayout）再收「最近结果」104 ⇒ 754：1024 展开 830 也过。
  //   两列都是辅助信息（结论轴是用例名/所属接口/优先级），优先级同 api.tsx 窄屏收 badge。
  //   收列在 applyColumnPrefs **之前**：只是当前屏不让位，用户的列设置勾选/偏好一件不动，
  //   宽屏回来列还在原处（D854 projectVersions 同法）。
  const hiddenByWidth = new Set<string>();
  if (narrowCols) hiddenByWidth.add("lastat");
  if (narrowLayout) hiddenByWidth.add("result");
  const baseCols = hiddenByWidth.size ? cols.filter((c) => !hiddenByWidth.has(String(c.key))) : cols;
  const shownCols = applyColumnPrefs(baseCols, colPref);

  if (!canRead) {
    return (
      <div data-testid="apicaseview-body">
        <EmptyState variant="locked" testId="apicaseview-no-gate"
          title="缺少 api:case:read 权限，跨接口用例视图不可见"
          desc="这一视图把全部非回收用例平铺列出，读的是用例列表本身的权限面，没有旁路。" />
      </div>
    );
  }

  // 批量入口（2026-12-11 业主口径）：不再插一条横条，收进行首竖排 ⋮ 的小弹窗。
  const apicaseBatchMenu: BatchMenuSpec | null = !canRun || selected.length === 0 ? null : {
    count: selected.length,
    scope: "page",
    onClear: () => setSelected([]),
    busy: batchBusy,
    testId: "apicase-batch-bar",
    actions: [
      { key: "run", label: "批量执行", testId: "apicase-batch-run", onClick: batchRun },
      ...(canUpdate ? [{
        key: "edit", label: "批量编辑", testId: "apicase-batch-edit",
        onClick: () => {
          setEditPrio(KEEP); setEditPublic(KEEP); setEditVersion(KEEP);
          setEditOpen(true);
        },
      }] : []),
    ],
  };

  return (
    <div className="tp-fill tp-fill-body" data-testid="apicaseview-body">
      <ListPanel toolbar={(
        <>
          <FilterBar actions={(
            <>
              {/* 列设置（D426 口径）：与 ListToolbar 共用同一实现，放动作区最左——
                  它改的是表形态，不是页面动作。 */}
              <ColumnSettingsPopover allColumns={CASE_VIEW_COL_CHOICES} pref={colPref}
                onChange={setColPref} />
              <Tooltip title="刷新">
                <Button icon={<ReloadOutlined />} aria-label="刷新" data-testid="apicase-reload"
                  onClick={() => void load()} />
              </Tooltip>
            </>
          )}>
            <Input.Search allowClear placeholder="用例名或接口名" style={{ width: 220 }}
              data-testid="apicase-search" value={keywordDraft}
              onChange={(e) => setKeywordDraft(e.target.value)}
              onSearch={(v) => { setKeyword(v.trim()); setCurrent(1); }} />
            <Select allowClear placeholder="优先级" style={{ width: 110 }} data-testid="apicase-priority"
              value={priority} options={PRIORITY_OPTIONS}
              onChange={(v) => { setPriority(v); setCurrent(1); }} />
          </FilterBar>
        </>
      )}>
        <AdminTable<CaseViewRow> testId="apicase-table" rowKey="id" loading={loading}
          batchMenu={apicaseBatchMenu}
          dataSource={rows} columns={shownCols}
          scroll={{ x: columnsScrollX(shownCols, SELECT_WIDTH, NAME_FLOOR) }}
          rowSelection={{ selectedRowKeys: selected,
            columnWidth: SELECT_COL_WIDTH,
            // 表头：全选框 + 批量 ⋮（单页列表没有跨页范围箭头，scope=false）。
            columnTitle: (
              <SelectScopeTitle testIdPrefix="apicase" scope={false}
                allSelected={false}
                pageAll={rows.length > 0 && rows.every((r) => selected.includes(r.id))}
                pageSome={rows.some((r) => selected.includes(r.id))}
                visibleCount={rows.length} totalCount={total}
                onToggle={(on) => setSelected(on ? rows.map((r) => r.id) : [])}
                onPickVisible={() => { /* 单页列表，无范围选择 */ }}
                onSelectAll={() => { /* 同上 */ }} />
            ),
            onChange: (keys) => setSelected(keys.map(String)) } }
          cardFooter={(
            <ListFooter
              note="行集＝非回收用例 ∩ 存活接口（与接口管理页同尺）；「最近结果」含调试运行，「从没跑过」与「—」分开画。"
              current={current} pageSize={size} total={total}
              onPage={setCurrent}
              onPageSize={(s) => { setSize(s); setCurrent(1); }} />
          )}
          locale={{ emptyText: (
            <EmptyState
              // 空态按真实归因分三路（规范 §6.5）：取数失败 ≠ 筛空 ≠ 还没有用例。
              variant={failed ? "error" : hasFilters ? "filtered" : "first"}
              testId="apicase-empty"
              title={failed ? "用例视图没取到"
                : hasFilters ? "当前筛选下没有用例"
                  : "还没有接口用例"}
              desc={failed ? "这一屏是空的代表请求失败了，不代表项目里没有用例。"
                : hasFilters ? "关键词匹配用例名或接口名；换个词或清掉条件再看。"
                  : "在接口管理的用例页签里新建用例后，这里就会跨接口把它们平铺出来。"}
              primary={(
                failed
                  ? <Button size="small" data-testid="apicase-empty-retry"
                      onClick={() => void load()}>重试</Button>
                  : hasFilters
                    ? <Button size="small" data-testid="apicase-empty-clear"
                        onClick={() => { setKeywordDraft(""); setKeyword(""); setPriority(undefined); setCurrent(1); }}>清除筛选</Button>
                    : <Button size="small" type="primary" data-testid="apicase-empty-go"
                        onClick={() => nav("/api")}>去接口管理</Button>
              )} />
          ) } } />
      </ListPanel>

      {/* 批量执行结果：通过/未通过/未执行逐条各说各话（CaseList D332 同口径）。
          failed 为空时也给结论，别让弹窗看起来像漏了内容。 */}
      <ModalShell open={batchResult !== null} onCancel={() => setBatchResult(null)} destroyOnHidden
        size="md" centered title="批量执行结果" footer={(
          <Button data-testid="apicase-batch-close" onClick={() => setBatchResult(null)}>关闭</Button>
        )}>
        {batchResult && (
          <Space direction="vertical" size={8} style={{ width: "100%" }}>
            <Typography.Text data-testid="apicase-batch-summary">
              共 {batchResult.runs.length + batchResult.failed.length} 条：
              执行 {batchResult.runs.length} 条（通过{" "}
              {batchResult.runs.filter((r) => r.passed).length} 条）
              {batchResult.failed.length > 0 ? "，未执行 " + batchResult.failed.length + " 条" : ""}
            </Typography.Text>
            {batchResult.runs.map((r) => (
              <div key={r.run_id} data-testid="apicase-batch-row">
                <Tag color={r.passed ? "green" : "orange"}>{r.passed ? "通过" : "未通过"}</Tag>
                <Typography.Text>{nameOf(r.case_id)}</Typography.Text>
                <Typography.Text type="secondary">
                  {" "}{r.status === null ? "无响应" : "HTTP " + r.status}
                </Typography.Text>
              </div>
            ))}
            {batchResult.failed.map((f) => (
              <Alert key={f.case_id} type="warning" showIcon data-testid="apicase-batch-failed"
                message={nameOf(f.case_id) + "：未执行"} description={f.message} />
            ))}
          </Space>
        )}
      </ModalShell>

      {/* W2：批量编辑（镜像 api.tsx:2033 的弹窗）。三项各自独立三态，「不改动」是显式 KEEP，
          版本额外有 CLEAR（解绑）——用 undefined 兼职「清除」会误改 N 行的版本。
          ApiCase 无 tags 列，故没有标签两项。 */}
      <ModalShell centered open={editOpen} title={"批量编辑 " + selected.length + " 条用例"}
        okText="应用" cancelText="取消" confirmLoading={editBusy} destroyOnHidden size="sm"
        okButtonProps={{ "data-testid": "apicase-edit-ok" }}
        onOk={() => void submitEdit()} onCancel={() => setEditOpen(false)}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          只改你动过的那几项，其余保持各用例原值；全有或全无，预检不过整批都不改。
        </Typography.Paragraph>
        <EditorField label="优先级">
          <Select data-testid="apicase-edit-priority" style={{ width: "100%" }} value={editPrio}
            onChange={setEditPrio}
            options={[
              { value: KEEP, label: "不改动" },
              ...PRIORITY_OPTIONS,
            ]} />
        </EditorField>
        <EditorField label="可见性">
          <Select data-testid="apicase-edit-public" style={{ width: "100%" }} value={editPublic}
            onChange={setEditPublic}
            options={[
              { value: KEEP, label: "不改动" },
              { value: "public", label: "项目内公开" },
              { value: "private", label: "仅负责人可见" },
            ]} />
        </EditorField>
        <EditorField label="所属版本">
          <Select data-testid="apicase-edit-version" style={{ width: "100%" }} value={editVersion}
            onChange={setEditVersion}
            options={[
              { value: KEEP, label: "不改动" },
              { value: CLEAR, label: "解除版本绑定" },
              ...versionOpts.map((v) => ({ value: v.id, label: v.name })),
            ]} />
        </EditorField>
      </ModalShell>
    </div>
  );
}
