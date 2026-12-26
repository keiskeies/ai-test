// 计划详情·类型页签（G02，Phase 1.1：MS 计划详情五个类型页签）。
//
// 一份实现、五个页签：五个类型页签共用下面这一个 PlanCaseTable 形状的组件，
// 只有「结论列 + 行操作」随类型分支（功能走人工结论四值，其余走 run 折叠四值）——
// 五份列定义就是五份会各自漂移的真相，parity 计划 §6.2 点名的正是这件事。
//
// 词表（重要）：页签的 type ↔ subject_type 映射**只在后端一处**
// （schemas.PLAN_CASE_TYPE_TABS，schemas.py:312）。下面的 PLAN_TYPE_TABS 是那份映射的
// 前端镜像，键序与配对由 planDetail.test.tsx 的源码对表门钉住（subjectVocab 同法）。
// adb_case 能挂进计划、但没有 MS 页签——映射表里故意没有它，后端对词表外 type 走 422
// 而不是静默空表；ADB 关联的看处在「关联用例」页签的类型分段器，脚注里写明指路。
//
// 数据面：GET /plans/{id}/cases（plan_cases_by_type，perm testplan:link:read）。
// 与「关联用例」页签读同一张 plan_case_link、逐字同序（sort_order, seq, id），type 只是
// 查询分流。结论仍按 link_id join 页级 /status（口径 ②：join 不上画「—」，绝不现算）；
// 功能列走 /functional-cases 的精确四值（/status 只有 passed/failed 两轴，画不出「阻塞」）。
// 关键词是**服务端** LIKE（打在关联行的名称快照上）——搜索框说的是真话，与 D15 里
// 「在本页已加载的 N 条里筛」那种客户端框相对，两种诚实各标各的。
import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Button, Checkbox, Input, Modal, Space, Table, TreeSelect, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import { can } from "../../auth/perms";
import { ApiErr } from "../../api/client";
import { planApi, type PlanFunctionalCaseRow, type PlanLinkRow, type PlanStatusOut } from "../../api/plan";
import { functionalApi, type FunctionalModuleNode } from "../../api/functional";
import { fmtTime } from "../../shared/timefmt";
import { ListPager } from "../../shared/listPagination";
import SectionCard from "../../ui/SectionCard";
import RowActions from "../../ui/RowActions";
import EmptyState from "../../ui/EmptyState";
import { EchoBlock, ENV_INHERIT, FuncResultCell, LinkResultCell, shortId,
  type PlanLinkStatusOut } from "./cells";
import { FuncExecModal } from "./execModal";
import { FunctionalExecDrawer } from "./functionalExecDrawer";
import { FunctionalHistoryDrawer } from "./historyDrawer";
import MinderTab from "./minderTab";
import { useAppEnabled } from "../../shared/projectApps";

/** 后端 PLAN_CASE_TYPE_TABS（schemas.py）的前端镜像：type = MS 页签词表（URL 参数），
 *  subjectType = 本仓词表（画标签用）；label 是页签文案（UI 文案，不参与对表）。
 *  键序也钉着——页签顺序是产品承诺的排班，后端字典序变了这里要一起看见。 */
// R2 D833：页签文案对齐线上 MS 计划详情（#/track/plan/...，ms-plan-detail-1440.html 实测
// 五个页签逐字：功能测试用例 / 接口测试用例 / UI 测试用例 / 性能测试用例 / 报告统计）。
// 只改显示用的 label；type / subjectType 是后端 PLAN_CASE_TYPE_TABS 的镜像，一个字符不动。
// D1230：对齐 MS——场景用例不再单独占顶级页签，收在「接口测试用例」页签内的分段器里
// （见 API_SUBTABS）。type/subjectType 仍是后端镜像，label 改为 MS 分段词「场景用例」。
export const PLAN_TYPE_TABS = [
  { type: "functional", subjectType: "functional_case", label: "功能测试用例" },
  { type: "api", subjectType: "api_case", label: "接口测试用例" },
  { type: "api_scenario", subjectType: "scenario", label: "场景用例" },
  { type: "ui", subjectType: "ui_case", label: "UI 测试用例" },
  { type: "performance", subjectType: "perf_case", label: "性能测试用例" },
] as const;
export type PlanCaseTab = (typeof PLAN_TYPE_TABS)[number];
/** D1230：MS 计划详情「接口测试用例」页签内的分段器词表（实测 MS：接口用例 | 场景用例）。
 *  排班固定「接口用例」在前（默认档）。type 与 PLAN_TYPE_TABS 同词，不另造一份。 */
export const API_SUBTABS = [
  { type: "api", label: "接口用例" },
  { type: "api_scenario", label: "场景用例" },
] as const;

/** 缺口①：功能模块树 → antd TreeSelect 的 treeData（只读过滤轴）。
 *  与 functionalCases.tsx 的 flattenModules 同族，但 TreeSelect 吃的是树不是平铺：
 *  保留层级（value/label/children），让「点父模块含子树」这件事在视觉上就成立。
 *  不画 status/计数/管理动作——计划详情只消费这棵树做过滤，不管理模块。 */
function flattenModuleTree(nodes: FunctionalModuleNode[]): { value: string; label: string; children?: { value: string; label: string }[] }[] {
  return nodes.map((n) => {
    const kids = n.children?.length ? flattenModuleTree(n.children) : undefined;
    return kids ? { value: n.id, label: n.name, children: kids } : { value: n.id, label: n.name };
  });
}

export default function CaseTypeTab({ tab, planId, projectId, perms, status, archived,
  refreshToken, onStatusChanged }: {
  tab: PlanCaseTab;
  planId: string;
  projectId: string;
  perms: string[];
  /** 页级实时状态：结论 join 的唯一来源（与「关联用例」页签同一份，页面不另取）。 */
  status: PlanStatusOut | null;
  archived: boolean;
  refreshToken: number;
  onStatusChanged: () => void;
}) {
  const canLinkRead = can(perms, "testplan:link:read");
  const canLinkDelete = can(perms, "testplan:link:delete");
  const canFuncExec = can(perms, "testplan:functional:execute");
  const isFunc = tab.type === "functional";
  // D1150：功能测试用例页签内自带「列表 / 脑图」分段器（MS 同款）。脑图仍受项目应用开关
  // minder.enable 管（D318），关掉时这一档整条不画。脑图首开才挂（lazy）——列表视图不该
  // 为一个没打开的视图付一次 /functional-minder 请求；开过就保活（切回列表 display:none，
  // 不卸载，回来时展开状态还在，与 functionalCases.tsx 的 D297 口径同一句话）。
  const minderOn = useAppEnabled(projectId, "minder.enable");
  const [view, setView] = useState<"list" | "mind">("list");
  const [mindMounted, setMindMounted] = useState(false);
  const showMind = isFunc && minderOn && view === "mind";

  const [rows, setRows] = useState<PlanLinkRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(50); // = 后端 PlanCasesByTypeIn size 默认
  // 关键词是服务端过滤：输入框（kwInput）与**已提交**的关键词（keyword）分开——
  // 每敲一个字符发一条 LIKE 请求不是「搜索」，是刷屏。
  const [kwInput, setKwInput] = useState("");
  const [keyword, setKeyword] = useState("");
  // F-5「只看指派给我的」：一个视图开关，初值恒 false——**不从 URL / localStorage 摸**。
  // 它是这一页签的一次性视角（刷回全量是可预期行为），持久化是发明出来的需求。
  // 谓词在服务端（后端 mine_only → executor_id == ctx.user_id）：这一页是页码分页，
  // 前端在已加载的 50 条里筛会让「共 N 条」与表格各说一套，且指派给我的在第 2 页时
  // 筛完是空表 —— 用户读成「我没被指派任何东西」。所以这里只发一个 flag。
  const [mineOnly, setMineOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyLinkId, setBusyLinkId] = useState<string | null>(null);
  const [funcMap, setFuncMap] = useState<Map<string, PlanFunctionalCaseRow>>(new Map());
  const [execTarget, setExecTarget] = useState<PlanLinkRow | null>(null);
  // 0126：步骤级执行抽屉目标（与快捷「记录结论」弹窗并存）
  const [stepTarget, setStepTarget] = useState<{ link_id: string; name: string } | null>(null);
  const [histTarget, setHistTarget] = useState<PlanLinkRow | null>(null);
  // 缺口①（2026-12-17）：功能页签的**只读模块过滤**。计划详情只消费模块树做过滤轴，
  // 不碰模块管理（增删改属功能用例域职责）——所以这里是 TreeSelect 只读树，不搬 ModuleTree
  // 的管理动作（lead 裁定的产品形态 A）。null = 全部模块（不过滤）。
  const [moduleTree, setModuleTree] = useState<FunctionalModuleNode[]>([]);
  const [moduleFilter, setModuleFilter] = useState<string | null>(null);
  const [moduleTreeError, setModuleTreeError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    if (!canLinkRead) return;
    setLoading(true);
    try {
      const page = await planApi.casesByType(planId, {
        project_id: projectId, type: tab.type, current, size: pageSize,
        ...(keyword ? { keyword } : {}),
        // 关掉时整个键都不发（不是 mine_only=false）：qs() 只丢 undefined/null/""，
        // 手写 false 会照样上 wire，把默认视图的请求形状改成没人评审过的样子。
        ...(mineOnly ? { mine_only: true } : {}),
        // 缺口①：模块子树过滤**只传进功能页签**（其余类型后端忽略，前端也不渲染入口）。
        // moduleFilter=null（全部模块）时整个键不发，与 mine_only 同一条诚实口径。
        ...(isFunc && moduleFilter ? { module_id: moduleFilter } : {}),
      });
      setRows(page.items);
      setTotal(page.total ?? null);
      setError(null);
    } catch (e: unknown) {
      setRows([]); setTotal(null);
      setError(e instanceof ApiErr ? e.message : "这一类用例没取到");
    } finally { setLoading(false); }
  }, [canLinkRead, planId, projectId, tab.type, current, pageSize, keyword, mineOnly, isFunc, moduleFilter]);
  useEffect(() => { void load(); }, [load, refreshToken]);

  // 缺口①：功能页签才拉模块树做只读过滤轴（其余页签零请求——不画一个用不上的选择器）。
  // 失败 → moduleTreeError（选择器旁一条错误条 + 重试），不静默吞成「没有模块」。
  const loadModuleTree = useCallback(async (): Promise<void> => {
    if (!canLinkRead || !isFunc) return;
    setModuleTreeError(null);
    try {
      const t = await functionalApi.tree(projectId);
      setModuleTree(t.tree);
    } catch (e: unknown) {
      setModuleTree([]);
      setModuleTreeError(e instanceof ApiErr ? e.message : "模块树加载失败");
    }
  }, [canLinkRead, isFunc, projectId]);
  useEffect(() => { void loadModuleTree(); }, [loadModuleTree, refreshToken]);

  /** 功能页签才有精确结论可取（size 取后端上限 200 ≥ 本页 50；失败空 Map → 画「—」）。
   *  module_id 一并传进结论映射：主表按模块过滤了，结论列必须跟着同一把尺子，
   *  否则主表缩了、结论 Map 还画全量，「执行结论」列会对不上行。 */
  useEffect(() => {
    if (!canLinkRead || !isFunc || rows.length === 0) { setFuncMap(new Map()); return; }
    void (async () => {
      try {
        const r = await planApi.listFunctional(planId, {
          project_id: projectId, current: 1, size: 200,
          ...(moduleFilter ? { module_id: moduleFilter } : {}),
        });
        setFuncMap(new Map(r.items.map((x) => [x.link_id, x])));
      } catch { setFuncMap(new Map()); }
    })();
  }, [canLinkRead, isFunc, planId, projectId, rows, moduleFilter]);

  // join 的唯一键：status.links[i].link_id == 行 id（与 linksTab 口径 ② 逐字同）。
  const statusMap = useMemo(
    () => new Map((status?.links ?? []).map((l) => [l.link_id, l as PlanLinkStatusOut])),
    [status],
  );

  // 筛选条件（关键词 / 只看指派给我的 / 模块）任一活着，空表就是「筛空了」而不是「没有」。
  // 模块过滤只在功能页签存在，所以 moduleFilter 参与 isFiltered 对非功能页签恒 false（无影响）。
  const isFiltered = keyword !== "" || mineOnly || (isFunc && moduleFilter !== null);
  /** 空态括号里那句「怎么回到全量」：只提**当前活着**的那几个条件。
   *  写死一句「清空关键词」在开关开着、关键词为空时是假话（输入框本来就是空的）。
   *  缺口①：模块过滤活着时也要被这句话承认（指着一个已选模块说「清空关键词看全部」是撒谎）。 */
  const filterClearWords = [
    mineOnly ? "关掉「只看指派给我的」" : "",
    keyword ? "清空关键词" : "",
    isFunc && moduleFilter ? "清掉模块过滤" : "",
  ].filter(Boolean).join("并") || "清空关键词";

  function removeLink(row: PlanLinkRow): void {
    Modal.confirm({
      title: `从计划摘除「${row.subject_name}」？`,
      content: "摘挂只删关联行，用例对象本身毫发无损；已生成的报告是快照副本，也不动。",
      okText: "摘除", okButtonProps: { danger: true, "data-testid": "plan-case-remove-ok" },
      cancelText: "取消", centered: true,
      onOk: async () => {
        setBusyLinkId(row.id);
        try {
          await planApi.deleteLink(row.plan_id, row.id, { project_id: projectId });
          message.success("已摘除");
          void load();
          onStatusChanged(); // 分母变了：状态卡的计数与两个率跟着重取
        } catch { /* toast 已在 client 弹 */ } finally { setBusyLinkId(null); }
      },
    });
  }

  const cols: ColumnsType<PlanLinkRow> = [
    { title: "对象", key: "subject",
      render: (_: unknown, r) => (
        <Typography.Text className="tp-text-sm"
          data-testid={"plan-case-row-" + r.id}>{r.subject_name}</Typography.Text>
      ) },
    { title: "对象 id", dataIndex: "subject_id", key: "subject_id", width: 120,
      render: (v: string) => (
        <Typography.Text type="secondary" className="tp-mono tp-text-xs" title={v}>{shortId(v)}</Typography.Text>) },
    { title: "执行结论", key: "result", width: 150,
      render: (_: unknown, r) => isFunc
        ? <FuncResultCell row={funcMap.get(r.id)} linkId={r.id} />
        : <LinkResultCell st={statusMap.get(r.id)} rowId={r.id} /> },
    { title: "环境", key: "env", width: 130,
      render: (_: unknown, r) => (
        // 短 id 是生码；改环境去「关联用例」页签（那一节才有 env 编辑把手与名称清单）。
        <Typography.Text className="tp-text-sm" data-testid={"plan-case-env-" + r.id}>
          {r.env_id ? shortId(r.env_id) : ENV_INHERIT}
        </Typography.Text>) },
    { title: "挂入时间", dataIndex: "created_at", key: "created_at", width: 150,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm">{fmtTime(v) ?? "—"}</Typography.Text>) },
    // 行操作（规范 §3.1）：功能行 记录结论/历史/摘除 → 主操作 + ⋯；其余类型只剩摘除
    // 一个把手 → 原样画按钮不套 ⋯（单动作不合并，与 linksTab 同尺）。
    { title: "", key: "ops", width: 96, fixed: "right",
      render: (_: unknown, row: PlanLinkRow) => {
        const canExec = isFunc && canFuncExec && !archived;
        const actCount = (canExec ? 1 : 0) + (isFunc ? 1 : 0) + (canLinkDelete ? 1 : 0);
        if (actCount < 2) {
          if (canExec) {
            return <Button size="small" data-testid={"plan-func-exec-" + row.id}
              onClick={() => setExecTarget(row)}>记录结论</Button>;
          }
          if (isFunc) {
            return <Button size="small" data-testid={"plan-func-history-" + row.id}
              onClick={() => setHistTarget(row)}>历史</Button>;
          }
          if (canLinkDelete) {
            return <Button size="small" danger data-testid={"plan-case-remove-" + row.id}
              disabled={busyLinkId === row.id} onClick={() => removeLink(row)}>摘除</Button>;
          }
          return null;
        }
        return (
          <RowActions testId="plan-case-row-actions"
            primary={canExec
              ? { label: "记录结论", testId: "plan-func-exec-" + row.id, onClick: () => setExecTarget(row) }
              : { label: "历史", testId: "plan-func-history-" + row.id, onClick: () => setHistTarget(row) }}
            items={[
              ...(canExec ? [{ key: "step", label: "步骤执行", testId: "plan-func-step-" + row.id,
                onClick: () => setStepTarget({ link_id: row.id, name: row.subject_name }) }] : []),
              ...(canExec ? [{ key: "history", label: "历史", testId: "plan-func-history-" + row.id,
                onClick: () => setHistTarget(row) }] : []),
              ...(canLinkDelete ? [{
                key: "del", label: "摘除", danger: true, separatorBefore: true,
                testId: "plan-case-remove-" + row.id, disabled: busyLinkId === row.id,
                onClick: () => removeLink(row),
              }] : []),
            ]} />
        );
      } },
  ];

  if (!canLinkRead) {
    return (
      <Alert type="warning" showIcon data-testid={"plan-detail-cases-noread-" + tab.type}
        message="当前项目没有 testplan:link:read 权限"
        description="这一类用例清单需要读权限，缺位时这一节整块不演空表。" />
    );
  }

  return (
    <SectionCard title={tab.label + "（计划内）"} testId={"plan-detail-cases-" + tab.type}>
      {/* D1150：MS 的「列表 / 脑图」是功能测试用例页签内的分段器，不是顶栏页签。
          只有功能页签有脑图；minder.enable 关掉就不画这一条（D318：单档分段是假控件）。 */}
      {isFunc && minderOn && (
        <div className="tp-tree-viewbar">
          <div role="tablist" className="tp-view-seg" data-testid="plan-case-view" aria-label="用例视图">
            <button type="button" role="tab" aria-selected={!showMind}
              data-testid="plan-case-view-list"
              className={"tp-view-seg__btn" + (!showMind ? " tp-view-seg__btn--active" : "")}
              onClick={() => setView("list")}>列表</button>
            <button type="button" role="tab" aria-selected={showMind}
              data-testid="plan-tab-minder"
              className={"tp-view-seg__btn" + (showMind ? " tp-view-seg__btn--active" : "")}
              onClick={() => { setView("mind"); setMindMounted(true); }}>脑图</button>
          </div>
        </div>
      )}
      {/* 列表面板：切到脑图只是 display:none，不卸载——筛选词/页码/勾选都还在。 */}
      <div style={showMind ? { display: "none" } : undefined}>
      <Space style={{ marginBottom: 8 }} wrap>
        <Input.Search allowClear style={{ width: 260 }} placeholder="按名称过滤（服务端）"
          data-testid={"plan-case-kw-" + tab.type} loading={loading}
          value={kwInput} onChange={(e) => setKwInput(e.target.value)}
          onSearch={(v) => { setKeyword(v.trim()); setCurrent(1); }} />
        {/* F-5：只看指派给我的。选 Checkbox 而不是 Segmented——同页工具条上的另一个筛选
            （上面的名称搜索）就是一个条件、不是一个视图档位，而这一维同样是一个可与它叠加的
            条件；Segmented 表达的是「在这几档里挑一个」，这里没有第二档可挑。全站同类口径
            （defects.tsx 的「我关注的」）也是 Checkbox，两个复选筛选并排读起来是一回事。
            切换必归第 1 页：筛选变了还停在第 4 页，用户看到的是空表 + 一个对的总数。 */}
        <Checkbox data-testid={"plan-case-mine-" + tab.type} checked={mineOnly}
          onChange={(e) => { setMineOnly(e.target.checked); setCurrent(1); }}>
          只看指派给我的
        </Checkbox>
        {/* 缺口①：只读模块过滤——**只在功能页签渲染**。选中模块 ⇒ 主表按该模块子树过滤
            （后端 plan_cases_by_type 复用 _functional_subtree_ids）。TreeSelect 是只读视图轴：
            不搬 ModuleTree 的重命名/删除/排序/回收站（那些是功能用例域的管理动作，
            在计划详情里点＝越权改功能用例域数据）。treeDefaultExpandAll 让层级一眼可辨。 */}
        {isFunc && (
          <TreeSelect
            style={{ width: 220 }} allowClear treeDefaultExpandAll
            placeholder="全部模块" data-testid={"plan-case-module-" + tab.type}
            value={moduleFilter ?? undefined}
            onChange={(v) => { setModuleFilter(v ?? null); setCurrent(1); }}
            treeData={flattenModuleTree(moduleTree)}
            notFoundContent={moduleTreeError ? "模块树没取到" : "还没有模块"}
          />
        )}
      </Space>
      {isFunc && moduleTreeError && (
        <Alert type="error" showIcon style={{ marginBottom: 8 }}
          data-testid={"plan-case-module-error-" + tab.type}
          message="模块树加载失败"
          description={<Space>
            <EchoBlock text={moduleTreeError} />
            <Button size="small" data-testid={"plan-case-module-retry-" + tab.type}
              onClick={() => void loadModuleTree()}>重试</Button>
          </Space>} />
      )}
      {error && (
        <Alert type="error" showIcon style={{ marginBottom: 8 }}
          data-testid={"plan-detail-cases-error-" + tab.type}
          message="这一类用例加载失败" description={<EchoBlock text={error} />} />
      )}
      <Table<PlanLinkRow> size="small" rowKey="id" dataSource={rows} columns={cols}
        loading={loading} pagination={false}
        locale={{ emptyText: <EmptyState
          variant={error ? "error" : isFiltered ? "filtered" : "first"}
          title={error
            ? "没取到这一类用例——原因见上方错误条"
            : isFiltered
              // 空态那句必须承认**每一个**在生效的筛选：开关开着、关键词为空时还说
              // 「清空关键词看全部」是指着空输入框撒谎；只有关键词活着时那句才是真话。
              // 所以按「哪个筛选是活的」拼，两个都活就两个都提。
              // 「当前筛选下没有」这个开头是冻结措辞（CLAUDE.md 口径纪律），逐字不动。
              ? "当前筛选下没有这一类用例（" + filterClearWords + "看全部）"
              : "这一类在计划里还没有用例（去「关联用例」页签加关联）"}
          // D417：错误与筛选两支各递原地把手（同 projects.tsx 口径）——「点右上角刷新」
          // 那种指路句把同一件事推到页头，用户在空态前就能点的动作不该长在外面。
          primary={error ? (
            <Button size="small" type="primary" data-testid={"plan-case-retry-" + tab.type}
              onClick={() => void load()}>重试</Button>
          ) : isFiltered ? (
            // 一把把手清掉**全部**筛选：上面那句话列了几个条件，这里的 onClick 就得撤几个，
            // 否则「清除筛选」只清一半 = 点完还是空表。没生效的那个置回 false/"" 是空操作。
            <Button size="small" data-testid={"plan-case-clear-" + tab.type}
              onClick={() => {
                setKwInput(""); setKeyword(""); setMineOnly(false);
                setModuleFilter(null); setCurrent(1);
              }}>清除筛选</Button>
          ) : undefined} /> }} />
      <div className="tp-cardfoot">
        <Typography.Text className="tp-cardfoot-note tp-text-sm" type="secondary">
          {isFunc
            ? "「执行结论」读功能用例的精确四值（通过/失败/阻塞/跳过），不是 /status 的两轴折叠。"
            : "「执行结论」取计划实时状态，未取到时画「—」（跨页时可能不在本页数据里，不代表没跑过）。"}
          {" "}改名/排序/批量摘除在「关联用例」页签（排序要求整页覆盖全部关联，类型切片给不出这个答案）；
          ADB 用例可挂进计划但没有对应类型页签，看处在「关联用例」的类型分段器。
        </Typography.Text>
        <ListPager current={current} pageSize={pageSize} total={total}
          onPage={(p) => setCurrent(p)} onPageSize={(n) => { setPageSize(n); setCurrent(1); }} />
      </div>

      <FuncExecModal open={execTarget !== null} row={execTarget} planId={planId}
        projectId={projectId} onClose={() => setExecTarget(null)}
        onDone={() => {
          setExecTarget(null);
          void load(); // 结论列重取
          onStatusChanged(); // 两率重取：同源不同出口
        }} />
      <FunctionalExecDrawer
        target={stepTarget}
        list={rows.filter((r) => funcMap.has(r.id) || r.id === stepTarget?.link_id)
          .map((r) => ({ link_id: r.id, name: r.subject_name }))}
        planId={planId} projectId={projectId} perms={perms} archived={archived}
        onClose={() => setStepTarget(null)}
        onSaved={() => {
          void load();
          onStatusChanged();
        }} />
      {/* 本页签没拉成员名单（那是「关联用例」节的事）：历史里的执行人画短 id——生码不编名。 */}
      <FunctionalHistoryDrawer target={histTarget} planId={planId} projectId={projectId}
        executorName={(uid) => shortId(uid)} onClose={() => setHistTarget(null)} />
      </div>
      {/* 脑图面板：首开才挂载，开过保活（同 functionalCases 的 showMind/mindMounted 两态）。 */}
      {isFunc && minderOn && mindMounted && (
        <div data-testid="plan-detail-minder-pane" style={{ display: showMind ? "block" : "none" }}>
          <MinderTab planId={planId} projectId={projectId} perms={perms}
            archived={archived} onStatusChanged={onStatusChanged} />
        </div>
      )}
    </SectionCard>
  );
}
