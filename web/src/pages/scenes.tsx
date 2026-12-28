// 场景列表页（§11.4.8 / §11.5.6，T17）：左 scenario_module 树 + 右列表 + 批量条。
// 契约（nav.spec.mjs 钉死，替换本文件时必须保留）：
//   ① 根节点 data-testid="page-scene"；② PageHead 标题「场景编排」。
// D47-b 步5b（照接口页 8670d4c 同法）：页码分页、关键词、模块筛选全部下推到后端
// （current/size 页码、keyword 只打 name、module_ids 重复键），本页不再「拉一页 200 条
// 再本地过滤」。注意：模块筛选与接口页**刻意不同**：本页仍发 ownModuleIds（只有选中节点自身，
// 直属口径），接口页是 subtreeIds（子树）——场景树徽标还是直属数，换成子树就是「徽标写 3、
// 列表出 7」那个 R120 明令避免的谎；子树化要后端徽标同刀改、业主先裁（shared/moduleTree.ts
// ownModuleIds 的注释记着这笔账）。
// 诚实原则：「打开画布」走 T19 画布路由（#/scene/:id）；批量「执行」自 D70 起是真入口
// （批量条 → 环境选择弹窗 → 逐个 sceneApi.run；scenario_run 早已注册，此前只是按钮被锁着
// 并写着「后端尚未注册该 @service」——那是一句过期成谎的注释）。1E（定时任务）已交付，但「定时」列仍是「-」：后端 ScenarioOut
// 不带任何定时字段，真数据只在 GET /schedule-tasks 的项目级分页列表里（cursor 翻页、
// 单页封顶 200）——单次请求反查不完就不是每行的真相，宁画「-」不画可能漏的勾选；
// 单列真相要后端加字段，为一个展示列加契约字段不值当（场景编辑器右栏「定时绑定」
// 已按单场景反查真列表）。1F T6 起「让 Pilot 生成」
// 是真入口（2026-12-04 悬浮窗改版后是打开 Pilot 的悬浮窗，项目跟着顶栏走），不再是说明占位
// ——诚实原则不变：不做点了没动静的假按钮。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import { useSearchParams } from "react-router-dom";
import { registerCommandActions } from "../shared/commandActions";
import { Alert, Button, Card, Drawer, Input, Menu, Modal, Select, Space, Table, Tag, Tooltip, Typography, message } from "antd";
import AnchorMenu from "../ui/AnchorMenu";
import SelectScopeTitle from "../ui/SelectScopeTitle";
import { SELECT_COL_WIDTH_SCOPE } from "../ui/useRowSelect";
import { MAX_SELECT_ALL, fetchAllIds, fetchAllIdsByCursor } from "../shared/selectAll";
import { CloseOutlined, CopyOutlined, DeleteOutlined, DownOutlined, EditOutlined, ExportOutlined, ImportOutlined, PlayCircleOutlined, PlusOutlined, ReloadOutlined, RobotOutlined, StarOutlined, UndoOutlined } from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import EmptyState from "../ui/EmptyState";
import CellMain from "../ui/CellMain";
import RowActions, { type RowActionItem, type RowOperatorItem } from "../ui/RowActions";
import type { BatchMenuSpec } from "../ui/batchMenu";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import RowDetailDrawer from "../ui/RowDetailDrawer";
// F-10 接线：行菜单「查看引用」。抽屉只认 objectType/objectId/projectId 三个入参，
// 两轴请求由 api/references.ts 编排（本页传 scenario ⇒ 计划轴 + /scenario-references?sub_scenario_id=）。
import ReferencesDrawer from "../ui/ReferencesDrawer";
import { get, ApiErr } from "../api/client";
import { tpv } from "../theme";
import SceneEditorPage from "../scene/SceneEditor";
import { createSceneStore, selectDirty, type SceneStoreApi } from "../scene/store";
import { useAuth } from "../auth/store";
import { usePilot } from "../agent/store";
import { can, patternsForProject } from "../auth/perms";
import ModuleTree from "../api/ModuleTree";
import type { ModNode } from "../api/ModuleTree";
import { downloadBlob } from "../api/ImportWizard";
import { flatten, ownModuleIds } from "../shared/moduleTree";
import { sceneApi, type ScenarioImportEntry, type ScenarioListQuery, type ScenarioListRow } from "../api/scene";
import { platformOpsApi, type Pool } from "../api/platformOps";
import { perfApi, type PerfCaseConvertOut } from "../api/performance";
import { announceBatch, runEach } from "../shared/batchRun";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
// D296：版本筛选（版本视图页点卡片跳过来时带 ?version_id=）
import { useVersionOptionsFetch } from "../shared/versionOptions";
import { useCurrentVersion, useGlobalVersion } from "../shared/globalVersion";
import type { Option } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, emptyFilter, isFilterEmpty } from "../shared/listFilters";
import type { ColumnChoice, FilterDoc } from "../shared/listFilters";
import { ownerLabel, MEMBERS_FAILED, MEMBERS_LOADING, membersReady, type MemberLookup } from "../shared/ownerName";
import { STATUSES } from "../shared/runVocab";
import { fmtTime } from "../shared/timefmt";
// F-14：优先级列的配色表（D10：这张表原先在 scenes/uiCases/adbCases 逐字抄三遍）与
// 更新时间列（D8）收进 ui/assetColumns 一份（操作列原走 ASSET_OPS_*，2026-12 对位
// MeterSphere 场景列表后改为本页自写的 200px 圆形按钮列，见下方 ops 列）。
// scenes.test.tsx:2217 逐字钉着列设置面板的 15 条 label 顺序，动一条就要同步那条测试
import {
  PRIO_COLOR, assetPriorityColumn, assetUpdatedColumn,
} from "../ui/assetColumns";
import { ratePct } from "../shared/passRate";
import { useServerList } from "../shared/useServerList";
import ListFooter from "../ui/ListFooter";
import { MasterDetailRow } from "../ui/MasterDetail";
import type { components } from "../api/schema";
import type { CaseRow, EnvRow, MemberRow, Page } from "../api/api";
import ModalShell from "../ui/ModalShell";
import SceneRefImportModal from "../scene/SceneRefImportModal";
import EditorField from "../ui/EditorField";
// F-11：批量「添加到测试计划」的选计划弹窗（三张列表共用同一份，见该文件头部的理由）。
import PlanPickerModal from "../ui/PlanPickerModal";
import ScheduleTaskDrawer, { type TaskRow } from "../ui/ScheduleTaskDrawer";

type Row = ScenarioListRow;

/** 取数轴：分页 + 已提交的四个快捷筛选（关键词/标签/版本/我关注的）+ 模块/回收站 + 高级条件。 */
type ScenesQuery = {
  pid: string;
  inRecycled: boolean;
  kw: string;
  tagKw: string;
  versionFilter: string | undefined;
  filter: FilterDoc;
  followedOnly: boolean;
  /** 0133：定时状态筛选（enabled/disabled/none；空串 = 不过滤） */
  scheduleState: "" | "enabled" | "disabled" | "none";
  moduleId: string | null;
  current: number;
  pageSize: number;
};
// D261：`/projects` 里本页关心的最小形状（my_perms 缺失 = 服务端没下发，不禁用）。
type OtherProject = { id: string; name: string; my_perms?: string[] };

// PRIO_COLOR 原先在 :91 本地抄了一份，F-14 起改从 ui/assetColumns 引（D10：同一张表三处副本）。
// 下面 :455 的「优先级筛选选项」也吃它 —— Object.keys 的顺序就是 P0/P1/P2/P3，与副本同序。
// 这一列的取值域只有四态 + NULL：last_run_status 全站唯一的回写门是终态门
// （orchestration.py:268 `status in TERMINAL` 且 trigger != "debug"、engine/runner.py:697 同款），
// running/queued 到不了这一列。词表也吃 shared/runVocab.STATUSES（uiCases.tsx / schedules.tsx 同源）：
// 「断言失败/请求失败」是 runs/reports 那两页对 failed/error 的既定叫法，本页此前自写
// 「失败/异常」是同一个值两个名字，无注释交代（D178）。
const RUN_DOT: Record<string, { color: string; label: string }> = {
  passed: { color: tpv.func.success, label: STATUSES.passed.label },
  failed: { color: tpv.func.error, label: STATUSES.failed.label },
  error: { color: tpv.func.error, label: STATUSES.error.label },
  cancelled: { color: tpv.func.skip, label: STATUSES.cancelled.label },
};

// D214：列设置面板要露的列（key 与下方 columns 的 key 逐字对上，对不上就是「面板能勾、
// 表头不动」的假把手——scenes.test.tsx 的列设置用例钉这一环）。顺序 / 文案对齐 MS 场景列表：
// ID 在场景名称前；「用例等级」「状态」「责任人」「执行结果」「定时任务」是 MS 的表头叫法。
// 回收站专属的「删除人/删除时间」是视图态列、操作列带恢复/彻底删除入口——都不进面板。
// 「模块」是 MS 列清单之外的既有本仓列（树过滤要用）：保留、默认隐藏、排最后。
const SCENARIO_COL_CHOICES: ColumnChoice[] = [
  { key: "id", label: "ID", defaultHidden: true },
  { key: "name", label: "场景名称" },
  { key: "prio", label: "用例等级", defaultHidden: true },
  // D759：首屏默认多给「状态」「步骤数」两列（此前只有名称/责任人/执行结果/通过率 4 个数据列）。
  // 这两列是判断「这场景停在哪、有多大」最直接的读数；其余仍收在列设置里可勾。
  { key: "state", label: "状态" },
  { key: "tags", label: "标签", defaultHidden: true },
  { key: "version", label: "版本", defaultHidden: true },
  { key: "creator", label: "创建人", defaultHidden: true },
  { key: "owner", label: "责任人" },
  { key: "env", label: "运行环境", defaultHidden: true },
  { key: "upd", label: "更新时间", defaultHidden: true },
  { key: "steps", label: "步骤数" },
  { key: "run", label: "执行结果" },
  { key: "pass", label: "通过率" },
  { key: "created", label: "创建时间", defaultHidden: true },
  { key: "cron", label: "定时任务", defaultHidden: true },
  { key: "mod", label: "模块", defaultHidden: true },
];

// flatten / ownModuleIds 已抽到 shared/moduleTree.ts（R99：api.tsx 与 scenes.tsx 曾逐字重复两份）。

function RunDot({ status }: { status: string | null | undefined }) {
  if (!status) return <Typography.Text className="tp-text-sm" type="secondary">未运行</Typography.Text>;
  const d = RUN_DOT[status] ?? { color: tpv.func.skip, label: status };
  return (
    <Space size={6}>
      <span data-testid="scene-run-dot" style={{
        display: "inline-block", width: 8, height: 8, borderRadius: "50%", background: d.color,
      }} />
      {d.label}
    </Space>
  );
}

/** 生成物里 ScenarioModuleNode 的可选字段比 ModNode 宽（?: string|null），归一一下。 */
function toMod(n: components["schemas"]["ScenarioModuleNode"]): ModNode {
  return {
    id: n.id, parent_id: n.parent_id ?? null, name: n.name, sort: n.sort,
    status: n.status, count: n.count, children: n.children.map(toMod),
  };
}

function ScenesWorkbench() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canRead = can(perms, "scenario:read");
  const canCreate = can(perms, "scenario:create");
  const canUpdate = can(perms, "scenario:update");
  const canDelete = can(perms, "scenario:delete");
  const canRun = can(perms, "scenario:run");
  // F-11：批量「添加到测试计划」的写门。位名与后端 plan_link_create 用的是同一枚
  // （app/modules/testplan/services.py 的 plan_link_create 注册行），不是新位。
  const canLinkAdd = can(perms, "testplan:link:create");
  const canModCreate = can(perms, "scenario:module:create");
  const canModDelete = can(perms, "scenario:module:delete");
  const canPerfCreate = can(perms, "performance:case:create");
  // 0133：行级「定时」入口写门（ScheduleTaskDrawer 同尺：建/改任一即可）
  const canSchedule = can(perms, "schedule:task:create") || can(perms, "schedule:task:update");

  // ── D299：场景多标签页 ────────────────────────────────────────────────────
  // 与 MS 同形：列表是第一个页签，打开的场景各占一个页签，切走不卸载（画布实例、
  // undo 栈、滚动位置都留着）。每个页签一份独立 store——这是先把 store 改成工厂
  // 才敢做的事：单例 store 下两个实例会共用同一份 graph。
  const [tabs, setTabs] = useState<{ id: string; name: string }[]>([]);
  const [activeTab, setActiveTab] = useState<string>("list");
  const tabStores = useRef(new Map<string, SceneStoreApi>());

  const [tree, setTree] = useState<ModNode[]>([]);
  const [recycledTree, setRecycledTree] = useState<ModNode[]>([]);
  const [inRecycled, setInRecycled] = useState(false);
  const [preview, setPreview] = useState<Row | null>(null);
  // F-10「查看引用」的当前行。存**行对象**而不是 id：抽屉标题那句「对象「X」正被谁引用」
  // 要显示看的是谁，拿 id 回列表里查名字是第二次真相（列表翻过页后就查不到了）。
  const [refsRow, setRefsRow] = useState<Row | null>(null);
  const narrowCols = useNarrowColumns();
  /** 批量执行部分投递失败：只记失败 id 与当次环境，给「重试失败项」。 */
  const [runRetry, setRunRetry] = useState<{
    ids: string[]; envId: string | null; failFast: boolean | null; poolId: string | null;
  } | null>(null);
  // 命令面板动作挂在这里、回调走 ref：reload 由下面的 useServerList 产出（在其后声明），
  // effect 注册时只认 ref，避免「依赖数组引用 TDZ」。
  const reloadRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => registerCommandActions([
    ...(canCreate && !inRecycled ? [{ id: "scene-new", label: "新建空白场景", run: () => setBlank(true) }] : []),
    { id: "scene-refresh", label: "刷新场景列表", run: () => void reloadRef.current() },
  ]), [canCreate, inRecycled]);
  // D180：回收站模板（删除人/删除时间两列、回收空态、脚注后缀）读 shownRecycled——点击只
  // 翻 inRecycled（请求参数/新建闸），模板要等取数成功那一刻跟行一起翻；失败不翻。
  // 在途/失败窗口里屏上留的还是正常行，按点击位挂回收模板就是给活行说谎（同 adbDevices.tsx:449-453）。
  const [shownRecycled, setShownRecycled] = useState(false);
  const [moduleId, setModuleId] = useState<string | null>(null);
  // W4：≤1200px 左树收成抽屉（与接口页同款）
  const narrow = useNarrowLayout();
  const [treeDrawerOpen, setTreeDrawerOpen] = useState(false);
  // D47-b 步5b：输入框现值（qText）与**已提交**关键词（kw）分两个 state——打字只动 qText，
  // 进 load 依赖的是 kw。合并成一个的话「查询订单」打六个字发六条 GET；提交口只有
  // Enter/放大镜/allowClear 三处（api.tsx 步4b 同法，antd 5.29 的 Input.Search 把三条路径
  // 都汇进 onSearch——allowClear 的清空也带 source:'clear' 触发它）。
  const [qText, setQText] = useState("");
  const [kw, setKw] = useState("");
  // D284：标签筛选（精确）——与关键词同法：tagText 是输入框现值，tagKw 是已提交值
  // （回车/放大镜/清空才进 load 依赖），空/全空白 = 参数不上线。
  // D296：版本筛选的真相在全局（顶栏与页面控件同一个 store）；URL 只做进场口径。
  const [sp, setSp] = useSearchParams();
  // D617：首页「场景数」格的下钻入口（shared/homeDrilldown 写端拼 ?drill=scenario）。
  // 写法 B：URL 当唯一真相。场景列表默认视图（非回收站 + status==normal）与首页场景计数
  // 同口径（home_services.py 同源红线），所以这条参数**不新增筛选**——它只是「进场口径」
  // 的标记，让深链可分享、可回退；目标页默认就是那一屏，无需再钉条件（SCENARIO_LIST_FILTER
  // 白名单也无 status 列，钉了也是 400）。故这里不读它、也不为它立 state。
  const openPreview = (r: Row) => {
    setPreview(r);
    setSp((prev) => { const n = new URLSearchParams(prev); n.set("detail", r.id); return n; }, { replace: true });
  };
  const closePreview = () => {
    setPreview(null);
    setSp((prev) => { const n = new URLSearchParams(prev); n.delete("detail"); return n; }, { replace: true });
  };
  // 深链 ?detail=<id> 的认领要读 rows——放在取数 hook 之后（rows 在那里声明），
  // 否则依赖数组在渲染期读 TDZ 变量。
  const gvVersion = useCurrentVersion(pid);
  const setGvVersion = useGlobalVersion((s) => s.setVersion);
  // 认领：本页挂载即声明「我现在在 pid 这个项目」——项目变了要清掉上一个项目的版本，
  // 否则会拿旧项目的版本 id 去筛，界面上看就是「这个项目的用例全没了」。
  const bindGv = useGlobalVersion((s) => s.bind);
  useEffect(() => { bindGv(pid); }, [bindGv, pid]);
  const versionFilter = gvVersion ?? undefined;
  const [tagText, setTagText] = useState("");
  const [tagKw, setTagKw] = useState("");
  // D214：高级搜索条件（D47-a 三件套）+ 列偏好（列设置的落盘在 useColumnPrefs）。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs("scenario", SCENARIO_COL_CHOICES.map((c) => c.key));
  // D47-b 步5b：页码分页（current/pageSize/total）替换「拉 200 条本地过滤」。默认档位 10
  // 在 ListPager 档位表（5/10/20/50，D1790 对齐 MS 实测）里、后端 size 上限（le=200）内。current 只有 pager 回调
  // 与 patchFilters 写，load 永不写它（runs.tsx 同法，一页只许有一个「我在第几页」的真相）。
  const [current, setCurrent] = useState(1);
const [pageSize, setPageSize] = useState(10);
  // D333：视图轴「只看我关注的」。与 kw/tag 同层（都走 patchFilters ⇒ 换条件必回第 1 页），
  // 但刻意不进高级搜索 filter：它问的是「我和这一行的关系」，不是这一行的属性。
  const [followedOnly, setFollowedOnly] = useState(false);
  // 0133：定时状态快捷筛选（与 tag/version 同层，切换回第 1 页走 patchFilters 唯一入口）
  const [scheduleState, setScheduleState] = useState<"" | "enabled" | "disabled" | "none">("");
  // 三类筛选（模块/已提交关键词/回收站开关）只有 patchFilters 这一个写入口，「回第 1 页」
  // 钉在唯一入口处——停在第 7 页改筛选，落的是新条件下无关的切片甚至空页
  // （runs.tsx:84 / listPagination.tsx 注释③同款 hazard）；各 setState 漏接一个 reset 没人拦得住。
  // D214：高级搜索与列偏好也走同一个写入口（advFilter 是第四类筛选）。
  const patchFilters = useCallback((p: {
    moduleId?: string | null; kw?: string; tag?: string; inRecycled?: boolean; advFilter?: FilterDoc;
    /** D296：undefined = 清空筛选（allowClear 走这条） */
    versionFilter?: string;
    /** D333：视图轴开关 */
    followedOnly?: boolean;
    /** 0133：定时状态筛选（"" = 清空） */
    scheduleState?: "" | "enabled" | "disabled" | "none";
  }): void => {
    if ("moduleId" in p) setModuleId(p.moduleId!);
    if ("kw" in p) setKw(p.kw!);
    if ("tag" in p) setTagKw(p.tag!);
    if ("inRecycled" in p) setInRecycled(p.inRecycled!);
    if ("advFilter" in p) setAdvFilter(p.advFilter!);
    if ("followedOnly" in p) setFollowedOnly(p.followedOnly!);
    if ("scheduleState" in p) setScheduleState(p.scheduleState!);
    if ("versionFilter" in p) setGvVersion(p.versionFilter ?? null);
    setCurrent(1);
    // D291：换筛选就是换集合——旧条件下的跨页全选不能带进新结果集
    selAllRef.current = false;
    setSelAll(false);
    setSel([]);
  }, [setGvVersion]);
  // D820：顶栏 bind 后自动落的「最新版」不是用户拉的筛选，不能算进「高级搜索 · N」
  // （真浏览器实测：进入场景列表什么都没筛就挂着「高级搜索 · 1」）。store 的 autoApplied
  // 只在 applyDefault 那一条路径为 true，用户手动选版本/清空后即 false。
  const autoVersion = useGlobalVersion((s) => s.autoApplied);
  const userVersion = !!versionFilter && !autoVersion;
  // 四个快捷筛选（关键词/标签/版本/我关注的）收进「筛选」层：与接口页同一口径，
  // 工具栏恒一行，生效条数写在按钮上。重置走 patchFilters 这一个写入口（含回第 1 页）。
  const quickActive = [!!kw, !!tagKw, userVersion, !!followedOnly, !!scheduleState].filter(Boolean).length;
  const resetQuick = (): void => {
    setQText(""); setTagText("");
    patchFilters({ kw: "", tag: "", versionFilter: undefined, followedOnly: false,
      scheduleState: "" });
  };
  /** D417：空态要说「是被筛空的还是真没有」，判据只能有一套——轴与 `buildListQuery`
   *  逐条对齐，读**已提交**值（qText/tagText 是输入框现值，不参与归因）。
   *  以前 variant 只看 kw/模块/高级搜索三轴，标签、版本、「我关注的」筛空时照样走
   *  `first` 分支＝把有筛选说成没筛选，还会递给用户一枚「新建」。 */
  const isFiltered = Boolean(kw.trim()) || Boolean(tagKw.trim()) || Boolean(moduleId)
    || userVersion || followedOnly || Boolean(scheduleState) || !isFilterEmpty(advFilter);
  /** 「清除筛选」摘掉 `isFiltered` 看过的一切（含模块与高级搜索），只走 patchFilters
   *  这一个写入口——回第 1 页、退出跨页全选都由它负责。 */
  const clearAllFilters = (): void => {
    resetQuick();
    patchFilters({ moduleId: null, advFilter: emptyFilter() });
  };
  const [sel, setSel] = useState<string[]>([]);
  // F-11：批量「添加到测试计划」弹窗。open 只认这一个布尔（选中 id 直接读 sel，
  // 关窗不动它，成功路径才由 onDone 清）。
  const [planPickOpen, setPlanPickOpen] = useState(false);
  // 0140：批量引用导入（目标场景：勾选批量或单行）；null = 关闭。
  const [refImportTargets, setRefImportTargets] = useState<Array<{ id: string; name: string }> | null>(null);
  // 提交中把整组批量菜单置灰（与 restoring 同一条防连点口径）。
  const [planPickBusy, setPlanPickBusy] = useState(false);
  // D291（复刻 MS 表头全选范围）：false=普通勾选（sel ⊆ 当前页）；true=「当前筛选下的
  // 全部数据」已选，此时 sel 是跨页全量 id，切页不按页清空（load 用 ref 判）。
  const [selAll, setSelAll] = useState(false);
  const [selAllBusy, setSelAllBusy] = useState(false);
  const selAllRef = useRef(false);
  const [restoring, setRestoring] = useState(false);
  // D261：跨项目复制。项目列表**开窗时才取**（其余操作都在当前项目内，首屏不该为
  // 一个偶尔用的入口多打一发）；`my_perms` 缺失时不禁用——真正的门禁在后端。
  const [copyToOpen, setCopyToOpen] = useState(false);
  const [copyToProjects, setCopyToProjects] = useState<OtherProject[]>([]);
  const [copyToTarget, setCopyToTarget] = useState<string | null>(null);
  const [copyToLoading, setCopyToLoading] = useState(false);
  const [copyToErr, setCopyToErr] = useState(false);
  // D970：场景行内「复制」圆钮（MS operator 里编辑与删除之间那枚 document-copy）。
  // 弹窗只收名称（预填后端默认的「<原名> - 副本」）：单条 duplicate 撞名 409 时窗要留着改名重试，
  // 不能点完就静默失败。批量/跨项目复制仍走 batchCopy（自动加数字后缀），两套语义各自有主。
  const [copyRow, setCopyRow] = useState<Row | null>(null);
  const [copyName, setCopyName] = useState("");
  const [copyBusy, setCopyBusy] = useState(false);
  // D365：一键转压测。场景没有性能域槽位的（params/auth/assertions/提取器/数据集）
  // 与「多步只取首请求」都进 discarded，弹窗原样回显——用户看清代价再决定去不去跑。
  const [convertOpen, setConvertOpen] = useState(false);
  const [convertSrc, setConvertSrc] = useState<{ id: string; name: string } | null>(null);
  const [convertOut, setConvertOut] = useState<PerfCaseConvertOut | null>(null);
  const [convertBusy, setConvertBusy] = useState(false);
  // F-12：批量「创建压测用例」的提交中标志。不并入 busy：busy 同时喂着六枚弹窗的
  // confirmLoading（blank/gen/move/run/copy-to），批量跑在 Modal.confirm 的 onOk 里，
  // 混用会让那五枚窗在批量在途时凭空转圈。
  const [perfBatchBusy, setPerfBatchBusy] = useState(false);
  // P1④：场景变量导入导出。导出=行操作直接下载 JSON；导入=Modal 选文件 + 乐观锁 version。
  const [varImportOpen, setVarImportOpen] = useState(false);
  const [varImportRow, setVarImportRow] = useState<ScenarioListRow | null>(null);
  const [varImportFile, setVarImportFile] = useState<{ name: string; variables: unknown[] } | null>(null);
  const [varImportBusy, setVarImportBusy] = useState(false);
  const [varImportErr, setVarImportErr] = useState<string | null>(null);
  // 三态：加载中/拉挂了下不了结论，别把真成员判成「非项目成员」（shared/ownerName.ts）
  const [members, setMembers] = useState<MemberLookup>(MEMBERS_LOADING);
  // 取数失败与「项目里真的没有场景」是两句话：把失败画成实测零，是把故障演成空数据
  // （loadError 由 useServerList 提供，errorText 兜底「场景列表加载失败」）。

  // 模块 id 集合必须从**已到手**的树算（ownModuleIds 是纯内存游走）。取数本身也写 tree，
  // 把 tree 放进取数依赖就是 D127 记过的回路（响应→新 tree→请求换身份→effect 重跑）；
  // 树与列表在同一次点击里必然先后落地（首帧取回树才可能点到节点），用 ref 镜像即可（api.tsx 步4b 同法）。
  const treeRef = useRef<{ tree: ModNode[]; recycled: ModNode[] }>({ tree: [], recycled: [] });

  // 取数交给 shared/useServerList（Batch 1，2026-12-08）：请求形状与 D47-b 步5b 逐字一致。
  const query = useMemo<ScenesQuery>(() => ({
    pid, inRecycled, kw, tagKw, versionFilter, filter: advFilter, followedOnly, scheduleState,
    moduleId, current, pageSize,
  }), [pid, inRecycled, kw, tagKw, versionFilter, advFilter, followedOnly, scheduleState, moduleId, current, pageSize]);

  /** D291：列表查询条件的唯一组装点——列表取数与「全选所有数据」的翻页拉取共用，
   *  避免两条路径各拼一套参数、筛出两份不同的集合。axes 由调用方给（列表取数用它自己的
   *  query 快照，全选翻页用当前 state 的同构对象），两条路径不会再各读一遍闭包。 */
  const buildListQuery = useCallback((sizeArg: number, currentArg: number, axes: ScenesQuery): ScenarioListQuery => {
    // 页码模式（D47-b 步5b）：current 一上线就是「这页要第几页」的唯一口径，
    // 请求永不带 cursor——current+cursor 同传后端直接 400，一页两把尺子正是被禁的那件事。
    const q: ScenarioListQuery = { project_id: axes.pid, size: sizeArg, current: currentArg };
    if (axes.inRecycled) q.recycled = true;
    if (axes.kw.trim()) q.keyword = axes.kw.trim(); // 空/纯空白 = 不过滤，参数整个不上线
    // D284：标签精确筛选（后端 FIND_IN_SET；不是包含匹配）
    if (axes.tagKw.trim()) q.tag = axes.tagKw.trim();
    // D296：按版本筛（undefined = 全部版本，参数不上线）
    if (axes.versionFilter) q.version_id = axes.versionFilter;
    // D214：空条件不上线（与 keyword 同口径）；非空才拼 filter JSON 串。
    if (!isFilterEmpty(axes.filter)) q.filter = JSON.stringify(axes.filter);
    // D333：视图轴走独立参数（后端 paginate 的 total 吃同一份条件，不是筛后本地截断）
    if (axes.followedOnly) q.followed_by_me = true;
    // 0133：定时状态筛选下沉后端（enabled/disabled/none）
    if (axes.scheduleState) q.schedule_state = axes.scheduleState;
    if (axes.moduleId) {
      // **直属口径**（ownModuleIds = 只有选中节点自身），不是接口页那个 subtreeIds：
      // 场景树徽标还是直属数，发子树就是「徽标写 3、列表出 7」的 R120 谎；子树化要
      // 连后端徽标一起改、业主先裁（shared/moduleTree.ts ownModuleIds 注释记着这笔账）。
      // 树里查不到该节点时不发 module_ids——与本地过滤时代的「找不到当不过滤」同款语义。
      const sub = ownModuleIds(axes.inRecycled ? treeRef.current.recycled : treeRef.current.tree, axes.moduleId);
      if (sub) q.module_ids = [...sub]; // 重复 query 键由 sceneApi.list 拼（list[str] 的收法）
    }
    return q;
  }, []);

  const fetchPage = useCallback(async (q: ScenesQuery) => {
    const [t, l] = await Promise.all([
      sceneApi.moduleTree(q.pid, true),
      sceneApi.list(buildListQuery(q.pageSize, q.current, q)),
    ]);
    return {
      items: l.items,
      // total 只从响应来，永不由 items.length 客户端现攒；缺键 → null → ListPager 整块不渲染。
      total: l.total ?? null,
      // 树与列表同一批交给 onLoaded（D180：行与模板同批，失败不翻）。
      side: { tree: t.tree.map(toMod), recycled: t.recycled.map(toMod) },
    };
  }, [buildListQuery]);

  const { rows, total, loading, error: loadError, reload, setRows } = useServerList({
    query,
    load: fetchPage,
    errorText: "场景列表加载失败",
    // onLoaded 只在最新一次成功时被调：视图模板追平点击（D180），旧响应进不来（代次门在 hook 里）。
    onLoaded: (q, payload) => {
      const tm = payload.side!.tree; const rm = payload.side!.recycled;
      treeRef.current = { tree: tm, recycled: rm };
      setTree(tm);
      setRecycledTree(rm);
      setShownRecycled(q.inRecycled);
      // 普通勾选：换页/换筛选都清空（批量条只对当前页的行成立，runBlocked 的 rows.find
      // 前校验就建立在这条不变量上——sel ⊆ 当前页 rows，不许有查无此行的勾）。
      // D291：全选模式下 sel 是跨页全量 id，切页必须保留（否则「选择所有数据」一翻页就丢）。
      if (!selAllRef.current) setSel([]);
    },
  });
  reloadRef.current = reload;

  // ── 拖拽排序（2026-12-11）：把 fromId 挪到 toId 的位置，整批提交（只传本次可见的行）──
  async function moveTo(fromId: string, toId: string): Promise<void> {
    const ids = rows.map((r) => r.id);
    const from = ids.indexOf(fromId);
    const to = ids.indexOf(toId);
    if (from < 0 || to < 0 || from === to) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    try {
      await sceneApi.sort({ project_id: pid, ids });
      await reload(); // 以服务端返回的权威序重画
      message.success("顺序已保存");
    } catch { /* toast 已在 client 弹 */ }
  }
  useEffect(() => {
    const id = sp.get("detail");
    if (!id) return;
    const hit = rows.find((r) => r.id === id);
    if (hit) setPreview(hit);
  }, [rows, sp]);
  useEffect(() => {
    setMembers(MEMBERS_LOADING);
    void (async () => {
      try {
        const m = await get<Page<MemberRow>>("/projects/" + encodeURIComponent(pid) + "/members", { silent: true });
        const map: Record<string, string> = {};
        for (const x of m.items) map[x.user_id] = x.name ?? x.account ?? x.user_id;
        setMembers(membersReady(map));
      } catch { setMembers(MEMBERS_FAILED); } // 如实标失败，不静默把 uuid 当名字摊出去
    })();
  }, [pid]);
  // D296：URL 只做进场口径（版本视图页跳过来时写进全局一次；之后由顶栏/控件接管）
  useEffect(() => {
    const v = sp.get("version_id");
    if (v) setGvVersion(v);
  }, [sp, setGvVersion]);
  // D296：版本下拉候选（一份共用，见 shared/versionOptions；关掉/无权限 → 空 → 控件不出现）
  const versionOpts = useVersionOptionsFetch(pid);
  // D47-b 步5b：旧「模块 + 关键词都在本地过滤」的 visible useMemo 已整块删除——
  // keyword= 与 module_ids 都下推到后端（keyword 大小写不敏感是后端契约，浏览器不再
  // toLowerCase），表里画的就是服务端筛后的当前页。

  const moduleName = useMemo(() => {
    const map = new Map<string, string>();
    const walk = (ns: ModNode[]) => ns.forEach((n) => { map.set(n.id, n.name); walk(n.children); });
    walk(tree); walk(recycledTree);
    return map;
  }, [tree, recycledTree]);

  // D214：高级搜索的候选值——都来自页面已经拿得到的东西，不拉第二遍：
  // 优先级是编辑器同一份 P0-P3 词表，模块用已到手的模块树摊平，最近结果用本页的
  // RUN_DOT（终态四值，词表同源 runVocab）。owner_id/env_id 没有等价词表可复用 → 不给
  // 候选，按原值精确匹配（面板底部已写明）。
  const filterValueOptions = useMemo<Record<string, Option[]>>(() => ({
    priority: Object.keys(PRIO_COLOR).map((p) => ({ value: p, label: p })),
    module_id: flatten(tree),
    last_run_status: Object.keys(RUN_DOT).map((s) => ({ value: s, label: RUN_DOT[s].label })),
  }), [tree]);

  // —— 新建：空白 / 从用例生成 / Pilot（1F 说明） ——
  const [blank, setBlank] = useState(false);
  const [blankName, setBlankName] = useState("");
  const [blankPrio, setBlankPrio] = useState("P2");
  // D284：新建时就能打标签（列表/筛选才有真数据可看）
  const [blankTags, setBlankTags] = useState<string[]>([]);
  const [gen, setGen] = useState(false);
  const [genName, setGenName] = useState("");
  const [genTags, setGenTags] = useState<string[]>([]);
  const [cases, setCases] = useState<CaseRow[]>([]);
  // 取回的用例总数（含被 status 过滤掉的）：光看 cases.length 分不清「一条没取到」与
  // 「取到 N 条全被回收站滤光」——后者项目里明明有用例，说「还没有」就是把存在演成 absence。
  const [casesFetched, setCasesFetched] = useState(0);
  // /api-cases 是 silent 拉取：失败连 toast 都没有，只剩空表配一句「还没有接口用例」——
  // 故障被演成空项目（规则③），且 silent catch 混装 403 与网络挂，谁也不能替用户点名。
  const [casesError, setCasesError] = useState<string | null>(null);
  // size=200 且 next_cursor 非空 = 只取到一页，「还没有」这类全称判断撑不住（规则②）。
  const [casesHasMore, setCasesHasMore] = useState(false);
  const [caseSel, setCaseSel] = useState<string[]>([]);
  // D398：弹窗内候选表的「选择所有数据 / 选择可见数据」（表不分页，但候选只取了前 200；
  // 「所有数据」按游标补全，总数未知时如实写）。
  const [genSelAll, setGenSelAll] = useState(false);
  const [genSelAllBusy, setGenSelAllBusy] = useState(false);
  const genSelAllRef = useRef(false);
  const [busy, setBusy] = useState(false);

  async function createBlank(): Promise<void> {
    const v = blankName.trim();
    if (!v) { message.warning("场景名必填"); return; }
    setBusy(true);
    try {
      await sceneApi.create({
        project_id: pid, name: v, priority: blankPrio, module_id: moduleId,
        tags: blankTags,
        step_graph: { version: 1, nodes: [] },
        variables: {}, fail_fast: true, project_public: true,
      });
      message.success("场景已创建");
      setBlank(false); setBlankName(""); setBlankTags([]);
      await reload();
    } catch { /* toast */ } finally { setBusy(false); }
  }

  async function openGen(): Promise<void> {
    setGen(true); setGenName(""); setGenTags([]); setCaseSel([]);
    genSelAllRef.current = false; setGenSelAll(false);
    // 复位必须排在 await 之前：重开弹窗若先渲染上一轮的 verdict，就是拿上一次请求
    // 的结论给这一次定罪（同文件环境弹窗的教训，:294 注释）。
    setCasesError(null); setCasesHasMore(false); setCasesFetched(0);
    try {
      const r = await get<Page<CaseRow>>("/api-cases?project_id=" + encodeURIComponent(pid)
        + "&size=200", { silent: true });
      setCasesFetched(r.items.length);
      setCasesHasMore(r.next_cursor != null);
      setCases(r.items.filter((c) => c.status === "normal"));
    } catch (e) {
      // silent 下这里没有 toast 兜底：不说出口，空表就会替它说「项目里还没有接口用例」
      setCases([]); setCasesFetched(0);
      setCasesError(e instanceof ApiErr ? e.message : "接口用例请求失败");
    }
  }

  /** D398：只选当前已加载的候选（MS 的「选择可见数据」） */
  function pickVisibleCases(on: boolean): void {
    genSelAllRef.current = false;
    setGenSelAll(false);
    setCaseSel(on ? cases.map((c) => c.id) : []);
  }
  /** D398：按游标翻完 /api-cases 的全部候选（滤掉回收站），上限 500 */
  async function selectAllCases(): Promise<void> {
    setGenSelAllBusy(true);
    try {
      const { ids, truncated } = await fetchAllIdsByCursor(
        async (cursor) => {
          const r = await get<Page<CaseRow>>("/api-cases?project_id=" + encodeURIComponent(pid)
            + "&size=200" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""), { silent: true });
          return { items: r.items.filter((c) => c.status === "normal"), next_cursor: r.next_cursor ?? null };
        },
        (c) => c.id,
      );
      genSelAllRef.current = true;
      setGenSelAll(true);
      setCaseSel(ids);
      if (truncated) message.warning("一次最多全选 " + MAX_SELECT_ALL + " 条，请先去接口管理缩小范围");
      else message.success("已选择当前项目下的 " + ids.length + " 条接口用例");
    } catch {
      message.error("全选失败：没有取完项目下的接口用例，请重试");
    } finally {
      setGenSelAllBusy(false);
    }
  }

  // 「从用例生成」= 真建场景：勾选的 N 个用例按顺序生成 api_case 节点骨架（§7.4 协议，
  // ref=case_id）。原注释「落地画布依赖 T19，尚不存在」已过期——画布路由 #/scene/:id
  // 随 T19 落地很久了；生成后落点当前仍落回列表并核实行数（改跳画布是行为决策，另议）。
  async function createFromCases(): Promise<void> {
    const v = genName.trim();
    if (!v) { message.warning("场景名必填"); return; }
    if (!caseSel.length) { message.warning("至少勾选一个用例"); return; }
    setBusy(true);
    try {
      const nodes = caseSel.map((cid, i) => {
        const c = cases.find((x) => x.id === cid);
        return { key: "s" + (i + 1), kind: "api_case", ref: cid, name: c?.name ?? "" };
      });
      await sceneApi.create({
        project_id: pid, name: v, priority: "P2", module_id: moduleId,
        tags: genTags,
        step_graph: { version: 1, nodes },
        variables: {}, fail_fast: true, project_public: true,
      });
      message.success("已生成 " + nodes.length + " 个顺序步骤");
      setGen(false);
      await reload();
    } catch { /* toast；422 issues 由 client 弹出 */ } finally { setBusy(false); }
  }

  // —— 行/批量操作 ——
  const [purge, setPurge] = useState<{ id: string; name: string } | null>(null);
  const [purgeName, setPurgeName] = useState("");
  // D256：批量彻底删除（短语确认，服务端同样硬校验）
  const [batchPurgeOpen, setBatchPurgeOpen] = useState(false);
  const [batchPurgeWord, setBatchPurgeWord] = useState("");
  const [batchPurging, setBatchPurging] = useState(false);
  const [purging, setPurging] = useState(false);
  const [move, setMove] = useState(false);
  const [moveTarget, setMoveTarget] = useState<string | null>(null);
  // W2：批量编辑（镜像 api.tsx:1156 的三态哨兵——「不改动」与「清成空」是两件事，
  // 混在一个 undefined 上就会误改 N 行的版本/可见性）。
  const KEEP = "__keep__";
  const CLEAR = "__clear__";
  const [editOpen, setEditOpen] = useState(false);
  const [editPublic, setEditPublic] = useState<string>(KEEP);
  const [editVersion, setEditVersion] = useState<string>(KEEP);
  // 0133：批量编辑补优先级（对齐 MS 批量编辑字段；三态 KEEP 哨兵同其它字段）
  const [editPriority, setEditPriority] = useState<string>(KEEP);
  const [editTagsAdd, setEditTagsAdd] = useState("");
  const [editTagsRemove, setEditTagsRemove] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const splitTagsInput = (raw: string): string[] =>
    raw.split(/[,，\s]+/).map((t) => t.trim()).filter((t) => t.length > 0);
  async function submitEdit(): Promise<void> {
    const body: Record<string, unknown> = { project_id: pid, scenario_ids: sel };
    if (editPublic !== KEEP) body.project_public = editPublic === "public";
    if (editVersion !== KEEP) {
      body.version_set = true;
      body.version_id = editVersion === CLEAR ? null : editVersion;
    }
    if (editPriority !== KEEP) body.priority = editPriority;
    const add = splitTagsInput(editTagsAdd);
    const drop = splitTagsInput(editTagsRemove);
    if (add.length > 0) body.tags_add = add;
    if (drop.length > 0) body.tags_remove = drop;
    // 后端 empty_update 会 422，但那一屏用户看不到「哪里没填」——本地先挡一次并说清楚
    if (Object.keys(body).length <= 2) {
      message.warning("至少改一项：公开性、所属版本、优先级或标签增删");
      return;
    }
    setEditBusy(true);
    try {
      const r = await sceneApi.batchUpdate(body as Parameters<typeof sceneApi.batchUpdate>[0]);
      message.success("已更新 " + r.affected + " 个场景");
      setEditOpen(false);
      setEditTagsAdd(""); setEditTagsRemove("");
      setEditPublic(KEEP); setEditVersion(KEEP); setEditPriority(KEEP);
      clearSel();
      await reload();
    } catch { /* client 已 toast */ }
    finally { setEditBusy(false); }
  }

  // D284：单行标签编辑弹窗（行上有 version，保存带乐观锁；冲突由 client 统一弹 409 原因）
  const [tagRow, setTagRow] = useState<Row | null>(null);
  const [tagDraft, setTagDraft] = useState<string[]>([]);
  const [tagBusy, setTagBusy] = useState(false);

  async function saveTags(): Promise<void> {
    if (!tagRow) return;
    setTagBusy(true);
    try {
      await sceneApi.update(tagRow.id, {
        project_id: pid, version: tagRow.version, tags: tagDraft,
      });
      message.success("标签已保存");
      setTagRow(null);
      await reload();
    } catch { /* toast；409 conflict 由 client 弹出 */ } finally { setTagBusy(false); }
  }

  function removeOne(r: Row) {
    Modal.confirm({
      centered: true,
      title: "场景放入回收站？",
      content: "「" + r.name + "」进入回收站，可随时恢复；报告与运行记录不受影响。",
      okText: "放入回收站", okButtonProps: { danger: true, "data-testid": "scene-del-ok" }, cancelText: "取消",
      onOk: async () => {
        try {
          await sceneApi.remove(pid, r.id);
          message.success("已放入回收站");
          await reload();
        } catch { /* toast */ }
      },
    });
  }

  async function restoreOne(r: Row): Promise<void> {
    try {
      await sceneApi.restore(pid, r.id);
      message.success("已恢复");
      await reload();
    } catch { /* toast */ }
  }

  // D333：关注/取关一律以服务端回执为准（回执的 follower_count 是操作后现查的行数）。
  // 不做「先翻本地旗标、失败再翻回来」的乐观更新：两个人同时点星时数字会各说各话。
  async function toggleFollow(r: Row): Promise<void> {
    try {
      const out = r.followed ? await sceneApi.unfollow(pid, r.id) : await sceneApi.follow(pid, r.id);
      if (followedOnly && !out.following) {
        await reload(); // 「我关注的」视图里取关 = 这行不该再在桌上
      } else {
        setRows((prev) => prev.map((x) => (x.id === r.id ? { ...x, followed: out.following } : x)));
      }
    } catch { /* toast */ }
  }

  async function submitPurge(): Promise<void> {
    if (!purge) return;
    setPurging(true);
    try {
      await sceneApi.purge(pid, purge.id, purgeName);
      message.success("已彻底删除，场景名可以重新使用");
      setPurge(null); setPurgeName("");
      await reload();
    } catch { /* toast；保持弹窗，改名重试或取消 */ } finally { setPurging(false); }
  }

  async function submitBatchPurge(): Promise<void> {
    setBatchPurging(true);
    try {
      await sceneApi.batchPurge({ project_id: pid, scenario_ids: sel, confirm_word: batchPurgeWord });
      message.success("已彻底删除 " + sel.length + " 个场景");
      setBatchPurgeOpen(false);
      setBatchPurgeWord("");
      setSel([]);
      await reload();
    } catch { /* toast；弹窗留着改名重试或取消 */ } finally { setBatchPurging(false); }
  }

  async function batchMove(): Promise<void> {
    setBusy(true);
    try {
      await sceneApi.batchMove({ project_id: pid, scenario_ids: sel, module_id: moveTarget });
      message.success("已移动 " + sel.length + " 个场景");
      setMove(false);
      await reload();
    } catch { /* toast */ } finally { setBusy(false); }
  }

  async function batchDuplicate(): Promise<void> {
    setBusy(true);
    try {
      const r = await sceneApi.batchCopy({ project_id: pid, scenario_ids: sel });
      message.success("已复制 " + r.created + " 个场景（名称自动加「 - 副本」）");
      await reload();
    } catch { /* toast */ } finally { setBusy(false); }
  }

  function openCopy(r: Row): void {
    setCopyRow(r);
    setCopyName(r.name + " - 副本");
  }

  async function submitCopy(): Promise<void> {
    if (!copyRow) return;
    const nm = copyName.trim();
    if (!nm) { message.warning("场景名必填"); return; }
    setCopyBusy(true);
    try {
      const out = await sceneApi.duplicate(copyRow.id, { project_id: pid, name: nm });
      message.success("已复制场景「" + out.name + "」");
      setCopyRow(null);
      await reload();
    } catch { /* client 已 toast（撞名 409「场景名已存在」）；弹窗留着改名重试 */ }
    finally { setCopyBusy(false); }
  }

  // D365：转压测（单场景）。后端 POST /performance-cases/convert 建性能用例、
  // 搬不走的进 discarded 如实回显；这里把回执摊开给用户看，不做静默跳页。
  async function openConvert(r: ScenarioListRow): Promise<void> {
    setConvertSrc({ id: r.id, name: r.name });
    setConvertOut(null);
    setConvertOpen(true);
    setConvertBusy(true);
    try {
      const out = await perfApi.convert({
        project_id: pid, source_type: "scenario", source_id: r.id,
      });
      setConvertOut(out);
    } catch { /* 409（无可压请求）/403/404 由 client 弹；弹窗留着可重试 */ }
    finally { setConvertBusy(false); }
  }

  // D261：复制到别的项目。环境与模块是项目私有资产，副本到目标项目后不带环境、落在
  // 未分类——这句必须写在弹窗里：用户以为「环境也一起过去了」再到目标项目跑失败，
  // 病因与现场隔着一次跳项目。
  async function openCopyTo(): Promise<void> {
    setCopyToOpen(true);
    setCopyToTarget(null);
    setCopyToErr(false);
    setCopyToLoading(true);
    try {
      const r = await get<{ items: OtherProject[] }>("/projects?size=200", { silent: true });
      setCopyToProjects(r.items.filter((p) => p.id !== pid));
    } catch {
      setCopyToProjects([]);
      setCopyToErr(true);
    } finally { setCopyToLoading(false); }
  }

  function canCreateIn(p: OtherProject): boolean {
    // my_perms 缺席（旧快照/字段未下发）时不猜——放行由后端裁决，比「一律禁用」少一次骗人。
    return !p.my_perms || p.my_perms.length === 0 || can(p.my_perms, "scenario:create");
  }

  async function submitCopyTo(): Promise<void> {
    if (!copyToTarget) return;
    setBusy(true);
    try {
      const r = await sceneApi.batchCopy({
        project_id: pid, scenario_ids: sel, target_project_id: copyToTarget });
      const name = copyToProjects.find((p) => p.id === copyToTarget)?.name ?? copyToTarget;
      message.success("已复制 " + r.created + " 个场景到「" + name
        + "」（环境与模块已在副本上清空，按需在目标项目重新指定）");
      setCopyToOpen(false);
      await reload();
    } catch { /* client 已 toast；选择保留，用户可换目标或改名单 */ } finally { setBusy(false); }
  }

  // 导出备份（D74，§11.4.8 批量条 [导出]）：手法照接口域 api.tsx 的 exportDefs——
  // blob 落盘复用 downloadBlob（不复制第二份）。
  // 只挂批量条、恒带 sel 的 ids：批量条只在勾选时出现，所以不存在「以为选了其实全量」；
  // 蓝图批量条只有 [导出] 一格，不自造「全量导出」入口（后端 ids 缺省=全量 的能力留着，
  // 前端没入口就不说这句话——假门禁令反向适用）。
  const [exporting, setExporting] = useState(false);

  async function exportSelected(): Promise<void> {
    setExporting(true);
    try {
      const out = await sceneApi.export({ project_id: pid, scenario_ids: sel });
      downloadBlob(new Blob([JSON.stringify(out, null, 2)], { type: "application/json" }),
        "testpilot-scenario-export.json");
      // D133：后端只要导出过就固定追加一条「本导出是只读备份快照…」的口径说明
      // （scenario/export_services.py:123-126）——notes 非空 ≠ 出了问题，旧写法把
      // 干净的成功也染成 warning。缺失 id 走的是整批 404（:108-111），到不了这里；
      // 真正的逐条问题 note（图校验问题 / 跨域引用指针，:116-122）才配 warning，
      // 固定快照说明按内容开头排除。
      const issues = out.notes.filter((n) => !n.startsWith("本导出是场景快照"));
      if (issues.length > 0) message.warning("导出 " + out.exported + " 条，" + issues.length + " 条问题说明：\n" + issues.join("\n"));
      else message.success("已导出 " + out.exported + " 条（可在本页用「导入」回灌成新场景）");
    } catch { /* toast 在 client */ } finally { setExporting(false); }
  }

  // P1⑥ 场景 JMX 导出：与 exportSelected 同口径（批量条恒带 sel），但产出 JMeter JMX 文本，
  // 落盘成 .jmx。只导 HTTP 主干（http_direct→HTTPSampler、容器→控制器、sleep→定时器、assert→断言）；
  // 其余 kind（sql/tcp/ui/adb/资产引用/子场景/脚本等）JMX 无对应元件，后端逐条点名降级在 notes，
  // 前端如实展开（不谎称无损）。
  async function exportJmxSelected(): Promise<void> {
    setExporting(true);
    try {
      const out = await sceneApi.exportJmx({ project_id: pid, scenario_ids: sel });
      downloadBlob(new Blob([out.jmx], { type: "application/xml" }), "testpilot-scenario-export.jmx");
      if (out.notes.length > 0) message.warning("导出 " + out.exported + " 条 JMX，另有 " + out.notes.length + " 条说明：\n" + out.notes.join("\n"));
      else message.success("已导出 " + out.exported + " 条（JMeter JMX，只含 HTTP 主干步骤）");
    } catch { /* toast 在 client */ } finally { setExporting(false); }
  }

  // D686 场景打包导出 ZIP：与 exportSelected 同口径（批量条恒带 sel），但产出 base64 的 .zip
  // （场景快照 JSON + refs.json + README）。atob 解回字节落盘；被引用资产未打包，notes 如实展开。
  async function exportZipSelected(): Promise<void> {
    setExporting(true);
    try {
      const out = await sceneApi.exportZip({ project_id: pid, scenario_ids: sel });
      const bin = atob(out.content);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      downloadBlob(new Blob([bytes], { type: out.media_type }), out.filename);
      if (out.notes.length > 0) message.warning("已打包 " + out.exported + " 条，另有 " + out.notes.length + " 条说明：\n" + out.notes.join("\n"));
      else message.success("已打包 " + out.exported + " 条场景（.zip）");
    } catch { /* toast 在 client */ } finally { setExporting(false); }
  }

  // 导入（D274）：本平台导出的 JSON 快照 → /scenario-import。只认 `scenarios` 数组，
  // 不猜 MS/JMeter 格式；422 的逐条校验明细要展开到 toast（后端整批不写，用户需要知道
  // 是哪几条挡住的）。input 每次清空 value，同一份文件可以连续选两次。
  const importRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);

  async function onImportFile(e: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImporting(true);
    try {
      let parsed: unknown;
      try { parsed = JSON.parse(await file.text()); } catch {
        message.error("文件不是合法 JSON");
        return;
      }
      const list = (parsed as { scenarios?: unknown }).scenarios;
      if (!Array.isArray(list) || list.length === 0) {
        message.error("这不是本平台导出的场景文件：缺少非空 scenarios 数组");
        return;
      }
      const out = await sceneApi.import({
        project_id: pid, scenarios: list as ScenarioImportEntry[] });
      // 最后一条是固定口径（新 id 不是恢复备份），不算「问题说明」；
      // 改名/清空模块/跨域引用这类用户需要知道的改写走 warning。
      const extra = out.notes.filter((n) => !n.startsWith("导入总会生成新的场景 id"));
      if (extra.length > 0) message.warning("已导入 " + out.imported + " 个场景，" + extra.length + " 条说明：\n" + extra.join("\n"));
      else message.success("已导入 " + out.imported + " 个场景");
      await reload();
    } catch (err) {
      if (err instanceof ApiErr) {
        const items = (err.details as { items?: { name: string; issues: unknown[] }[] } | null)?.items;
        if (items?.length) {
          message.error("导入取消（未写入任何一条）：\n"
            + items.map((i) => "「" + i.name + "」" + i.issues.length + " 个校验问题").join("\n"));
        }
      }
      // 其余错误 client 已统一 toast
    } finally { setImporting(false); }
  }

  // —— P1④：场景变量导入导出（行操作「⋯」里）——
  // 导出：行操作直接下载该场景的变量 JSON（敏感值已降级 ***、CSV 不导，notes 如实报）。
  async function exportVars(row: ScenarioListRow): Promise<void> {
    try {
      const out = await sceneApi.variableExport({ project_id: pid, scenario_id: row.id });
      downloadBlob(new Blob([JSON.stringify(out.variables, null, 2)], { type: "application/json" }),
        "scenario-" + row.name + "-variables.json");
      if (out.notes.length > 0) message.warning("已导出 " + out.exported + " 个变量：\n" + out.notes.join("\n"));
      else message.success("已导出 " + out.exported + " 个变量");
    } catch { /* toast 在 client */ }
  }

  // 导入：打开 Modal（选文件 + 乐观锁 version）。文件解析在 onChange 里做，
  // 解析失败当场报错不关窗；version 用打开时的行版本，409 如实提示刷新。
  function openVarImport(row: ScenarioListRow): void {
    setVarImportRow(row);
    setVarImportFile(null);
    setVarImportErr(null);
    setVarImportOpen(true);
  }

  async function onVarImportFile(e: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setVarImportErr(null);
    let parsed: unknown;
    try { parsed = JSON.parse(await file.text()); } catch {
      setVarImportErr("文件不是合法 JSON");
      return;
    }
    // 导出文件是变量数组（不是 {scenarios:[...]} 对象）——数组即合法。
    if (!Array.isArray(parsed)) {
      setVarImportErr("这不是变量导出文件：应是一个数组 [{type,name,value,description}]");
      return;
    }
    setVarImportFile({ name: file.name, variables: parsed as unknown[] });
  }

  async function submitVarImport(): Promise<void> {
    if (!varImportRow || !varImportFile) return;
    setVarImportBusy(true);
    setVarImportErr(null);
    try {
      const out = await sceneApi.variableImport({
        project_id: pid, scenario_id: varImportRow.id,
        version: varImportRow.version,
        variables: varImportFile.variables as never[],
      });
      // 如实报：合并 N 个；notes 里的「敏感键保留旧值」要让用户看见（别谎称全部导入）。
      const sensitive = out.notes.filter((n) => n.includes("敏感"));
      if (sensitive.length > 0) message.warning("导入 " + out.merged + " 个变量：\n" + sensitive.join("\n"));
      else message.success("已导入 " + out.merged + " 个变量");
      setVarImportOpen(false);
      await reload();
    } catch (err) {
      if (err instanceof ApiErr && err.status === 409) {
        setVarImportErr("场景已被他人修改，请关闭后刷新重试（不静默覆盖）");
      } else if (err instanceof ApiErr && err.status === 422) {
        const items = (err.details as { items?: { index: number; reason: string }[] } | null)?.items;
        setVarImportErr(items?.length
          ? "导入取消（未写入任何一条）：\n" + items.map((i) => "第 " + (i.index + 1) + " 项：" + i.reason).join("\n")
          : "导入取消：有变量不合法");
      }
      // 其余错误 client 已统一 toast
    } finally { setVarImportBusy(false); }
  }

  // —— D291/D395：表头全选范围（复刻 MS「选择所有数据 / 选择可见数据」）——
  // 批量接口只收 scenario_ids，所以「所有数据」由前端按当前筛选翻页拉全量 id。
  // 上限与后端 ScenarioBatchIn 同尺（shared/selectAll: MAX_SELECT_ALL），
  // 超限时表头菜单里「所有数据」直接禁用并写明原因，不静默只选前 N 条。

  /** 只选当前页（MS 的「选择可见数据」） */
  function pickVisible(on: boolean): void {
    selAllRef.current = false;
    setSelAll(false);
    setSel(on ? rows.map((r) => r.id) : []);
  }

  /** 全选当前筛选下的所有数据：按 200/页翻页拉 id（逻辑见 shared/selectAll） */
  async function selectAllData(): Promise<void> {
    setSelAllBusy(true);
    try {
      const { ids, truncated } = await fetchAllIds(
        async (cur) => {
          const page = await sceneApi.list(buildListQuery(200, cur, query));
          return { items: page.items, total: page.total ?? null };
        },
        (r) => r.id,
      );
      selAllRef.current = true;
      setSelAll(true);
      setSel(ids);
      if (truncated) message.warning("一次最多全选 " + MAX_SELECT_ALL + " 条，请先用筛选缩小范围");
      else message.success("已选择当前筛选下的 " + ids.length + " 个场景");
    } catch {
      // client 已统一提示；保持原选择不动（半截集合比原样更糟）
    } finally {
      setSelAllBusy(false);
    }
  }

  // —— 批量执行（D70 解禁：scenario_run 早已注册，此前只是按钮被锁着撒谎）——
  // 环境口径与场景编辑器顶栏同一条（SceneEditor 的 scene-env Select + DebugDrawer.startRun
  // 的 { project_id, env_id }）：env_id=null 就是「用场景自己配置的环境」，不是第三种
  // 「没环境」——后端 scenario_run 落 env_id=payload.env_id or s.env_id，两边同语义。
  // 真拦的是「无环境可跑」：覆写未选 且 任一勾选场景自身 env_id 为空 → 执行必 400/失败，
  // 所以发起前点名挡下，不许偷偷跑。
  const [runOpen, setRunOpen] = useState(false);
  // 0133：本次执行的目标集合（行级「执行」= 单条；批量 = sel）；null = 沿用 sel
  const [runIds, setRunIds] = useState<string[] | null>(null);
  // 0133：行级定时弹窗（锁定主体 = 该场景，新建任务）
  const [scheduleRow, setScheduleRow] = useState<Row | null>(null);
  const [runEnvId, setRunEnvId] = useState<string | null>(null);
  const [envs, setEnvs] = useState<EnvRow[]>([]);
  const [envsLoaded, setEnvsLoaded] = useState(false);
  // 环境取失败：placeholder 与窗内提示都要改口，且下次开窗要重试（见下面 finally）
  const [envsFailed, setEnvsFailed] = useState(false);
  // P1③ 运行模式弹窗的诚实切片：失败停止覆写（run 级，不选=继承各场景保存的）+ 资源池
  // （本次运行想用的池，不选=不绑池）。串行是事实（worker --pool=solo），不给并行假单选钮。
  const [runFailFast, setRunFailFast] = useState<boolean | null>(null);
  const [runPoolId, setRunPoolId] = useState<string | null>(null);
  const [pools, setPools] = useState<Pool[]>([]);
  const [poolsLoaded, setPoolsLoaded] = useState(false);
  const [poolsFailed, setPoolsFailed] = useState(false);

  async function openRunModal(ids?: string[]): Promise<void> {
    setRunIds(ids ?? null);
    setRunOpen(true); setRunEnvId(null); setRunFailFast(null); setRunPoolId(null);
    if (!envsLoaded) {
      try {
        const r = await get<Page<EnvRow>>("/envs?project_id=" + encodeURIComponent(pid)
          + "&size=200", { silent: true });
        setEnvs(r.items);
        setEnvsFailed(false);
        setEnvsLoaded(true);
      } catch {
        setEnvs([]); setEnvsFailed(true);
        // 失败不置 envsLoaded：置了就是「一次失败永久定性」。原来这句注释写的是
        // 「失败不假装环境列表为空是同一句话」，而它描述的正是假装本身——
        // envs=[] + envsLoaded=true 让 placeholder 从此只可能喊「还没有环境」。
      }
    }
    // 资源池同款口径：只拉启用的（enabledOnly），失败不置 loaded、下次开窗重试。
    if (!poolsLoaded) {
      try {
        const r = await platformOpsApi.pools(pid, undefined, true);
        setPools(r.items);
        setPoolsFailed(false);
        setPoolsLoaded(true);
      } catch {
        setPools([]); setPoolsFailed(true);
      }
    }
  }

  const runBlocked = useMemo(() => {
    // D291：全选跨页时 rows 只有当前页，找不到的行不能判成「没环境」——这类行交给后端
    // scenario-batch-run 的预检（全有或全无）如实拒绝，前端不替它编结论。
    if (selAll) return null;
    const targets = runIds ?? sel;
    const missing = targets.filter((id) => {
      const r = rows.find((x) => x.id === id);
      return !runEnvId && !(r?.env_id ?? null);
    });
    return targets.length > 0 && missing.length > 0 ? missing : null;
  }, [selAll, sel, runIds, rows, runEnvId]);

  /** B7：可恢复的批量回收给 8 秒撤销（走真实 batch-restore，不做前端假回滚）。 */
  async function undoBatchDelete(ids: string[]): Promise<void> {
    try {
      await sceneApi.batchRestore({ project_id: pid, scenario_ids: ids });
      message.success("已撤销回收");
      await reload();
    } catch { /* client 已 toast */ }
  }

  async function submitBatchRun(ids: string[] = runIds ?? sel, envId: string | null = runEnvId,
    failFast: boolean | null = runFailFast, poolId: string | null = runPoolId): Promise<void> {
    setBusy(true);
    try {
      // D258：一次请求投递整批。预检（存在/状态/重复/环境可解析）全有或全无；
      // 投递本身逐条 commit，broker 中途挂掉时回包用 failed[] 如实说明——
      // 所以提示不能只说勾选数，必须说「已入队几个」并点出没投递的那几条。
      // P1③：fail_fast / resource_pool_id 同款透传（null=没覆写，后端不落键）。
      const r = await sceneApi.batchRun({
        project_id: pid, scenario_ids: ids, env_id: envId,
        fail_fast: failFast, resource_pool_id: poolId,
      });
      const n = r.run_ids.length;
      if (r.failed.length === 0) {
        setRunRetry(null);
        message.success("已入队 " + n + " 个执行，进度看报告中心");
      } else {
        setRunRetry({ ids: r.failed.map((f) => f.scenario_id), envId, failFast, poolId });
        message.warning("已入队 " + n + " 个，" + r.failed.length + " 个没投递成功："
          + r.failed.map((f) => f.message).join("；"));
      }
      if (n > 0) await reload();
    } catch {
      // 预检失败（404/422）整批一个 run 都没建，重试是安全的；client 已统一弹原因。
    } finally {
      setBusy(false);
      setRunOpen(false);
      setRunIds(null);
    }
  }
  // —— D290/D291：新建入口菜单自绘（不再用 antd Dropdown）——
  // 原实现用 Dropdown，但在 DPR 1.25 的内置浏览器里 rc-trigger 的对齐会失效：
  // 弹层停在预定位 -1000vw/-1000vh（实测 -9600px/-6320px），或按错误基准漂到
  // 文档右下角；表现为点「新建场景」只闪一下滚动条、菜单始终不出现。
  // 自绘版在点击时用按钮的实时 rect 定位 fixed 菜单（ui/AnchorMenu），坐标来自
  // 点击事件本身，不做二次测量、不依赖 rc-trigger 的挂载时序。
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const newBtnRef = useRef<HTMLButtonElement | null>(null);

  const newMenuItems = [
    { key: "blank", icon: <PlusOutlined />, label: "空白场景" },
    { key: "gen", label: "从用例生成" },
    { key: "pilot", icon: <RobotOutlined />, label: "让 Pilot 生成" },
  ];

  function onNewMenuPick(key: string): void {
    setNewMenuOpen(false);
    if (key === "blank") { setBlank(true); setBlankName(""); setBlankPrio("P2"); setBlankTags([]); }
    if (key === "gen") void openGen();
    // 1F T6 哨兵翻真：此前是 Modal.info 说明占位（「1F 开放」），1F 落地后给的是真出口。
    // 2026-12-04 悬浮窗改版：出口从「跳到 /bench 路由」换成把 Pilot 的悬浮窗打开——没有草稿
    // 要递，所以只开窗、一个字都不预填。bench 住进全局悬浮窗后项目就跟着顶栏走（store 的
    // syncAuthProject），不需要额外传参；场景页和这个新建弹窗都不被这次点击换掉。
    if (key === "pilot") usePilot.getState().openWindow();
  }

  /** 打开（或切到）一个场景页签：同一场景重复点只切页签，不新开第二个实例。 */
  function openScene(r: Row): void {
    if (!tabStores.current.has(r.id)) tabStores.current.set(r.id, createSceneStore());
    setTabs((prev) => (prev.some((t) => t.id === r.id) ? prev : [...prev, { id: r.id, name: r.name }]));
    setActiveTab(r.id);
  }

  /** 真关：先扔实例再删页签——页签一没，那一栏就没人渲染，store 随之被回收。 */
  function dropTab(id: string): void {
    tabStores.current.delete(id);
    setTabs((prev) => prev.filter((t) => t.id !== id));
    setActiveTab((cur) => (cur === id ? "list" : cur));
  }

  /** 关页签：画布有未保存改动先问一句（不静默丢草稿）。 */
  function closeTab(id: string, name: string): void {
    const st = tabStores.current.get(id);
    if (st && selectDirty(st.getState())) {
      Modal.confirm({
        centered: true, title: "关闭「" + name + "」？",
        content: "这个画布有未保存的改动，关掉就丢了（先按 Ctrl+S 保存）。",
        okText: "关闭不保存", cancelText: "留下继续编辑", okButtonProps: { danger: true },
        onOk: () => dropTab(id),
      });
      return;
    }
    dropTab(id);
  }

  // D734：＋ 菜单「关闭全部标签页」——与 api.tsx closeAllTabs 同口径：有脏现场先问一句，
  // 没有就直接全关并回列表。账本（tabStores）与 UI（tabs）要一起清，只清后者等于漏实例。
  const closeAllInFlight = useRef(false);
  function closeAllTabs(): void {
    if (tabs.length === 0) return;
    const doClose = (): void => {
      tabStores.current.clear();
      setTabs([]);
      setActiveTab("list");
    };
    const dirty = Array.from(tabStores.current.values()).some((st) => selectDirty(st.getState()));
    if (!dirty) { doClose(); return; }
    if (closeAllInFlight.current) return;
    closeAllInFlight.current = true;
    Modal.confirm({
      centered: true,
      title: "关闭全部标签页？",
      content: "其中还有未保存的修改，关闭后这些修改不会保存。",
      okText: "关闭全部",
      cancelText: "取消",
      okButtonProps: { danger: true, "data-testid": "scene-tabs-close-all-discard" } as never,
      cancelButtonProps: { "data-testid": "scene-tabs-close-all-keep" } as never,
      onOk: () => { closeAllInFlight.current = false; doClose(); },
      onCancel: () => { closeAllInFlight.current = false; },
    });
  }

  // D734：页签条末尾的 ＋ 下拉（对齐 MS ApiAutomation.vue 的 el-tab-pane name="add"）。
  // 用自绘 AnchorMenu 而不是 antd Dropdown：本页「新建场景」菜单有 D290 的同一笔账
  // （DPR 1.25 下 rc-trigger 会漂）。菜单两项＝ MS 的 ADD / CLOSE_ALL。
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const addBtnRef = useRef<HTMLButtonElement | null>(null);

  // D291：当前页的全选/半选状态（表头自绘复选框用；全选模式下恒为勾选）
  const pageAllChecked = rows.length > 0 && rows.every((r) => sel.includes(r.id));
  const pageSomeChecked = !pageAllChecked && rows.some((r) => sel.includes(r.id));
  const clearSel = () => { selAllRef.current = false; setSelAll(false); setSel([]); };

  // F-12：批量「创建压测用例」。后端 POST /performance-cases/from-scenario 只有单条入口
  // （app/modules/performance/services.py 的 perf_case_from_scenario），所以按勾选顺序
  // 串行发并逐条记账（shared/batchRun.ts：成功几条、失败几条、第一条为什么）。
  function batchPerfCase(): void {
    // 名单在点击这一刻定格（同 files.tsx 的 moveList）：确认文案里的条数与实际发出去的
    // 请求必须同源。弹窗开着时列表可以刷一次 reload，onLoaded 会把 sel 清空（跨页全选
    // 之外都清），那时再读 sel 就是「弹窗写 2 条、实际发 0 条」。
    const targets = sel.map((id) => ({ id, name: rows.find((r) => r.id === id)?.name }));
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: "用选中的 " + targets.length + " 个场景创建压测用例？",
      // 名字与撞名两件事都由后端定，这两半句照后端的真话写（performance/services.py 的
      // perf_case_from_scenario：name = payload.name or 场景名 + 「（压测）」；撞上未回收的
      // 同名用例时追加「 - 副本」。不抄行号——那条车道此刻还在动这个文件，行号是流沙）。
      // 前端不自己加后缀去重（那是第二套命名真相），也不写「重名则跳过」——库层
      // perf_case.name 无唯一约束（models.py:33），那句话挡不住任何事，写了就是说谎。
      content: "每个场景各建一条压测用例，名称取「场景名（压测）」；与未回收的同名用例撞上时，"
        + "新名字后面会带「 - 副本」。并发、时长这类压力参数全部取默认值，建完到性能用例页再改。",
      okText: "创建", cancelText: "取消",
      okButtonProps: { "data-testid": "scene-batch-perf-ok" },
      onOk: async () => {
        setPerfBatchBusy(true);
        try {
          // 带回丢弃项的成功条数（只数条数、不逐条复述：N 条明细塞 toast 没人读）。
          let withDiscarded = 0;
          const res = await runEach(
            targets,
            async (t) => {
              // 一个档位参数都不填（threads / duration_seconds / ramp_seconds /
              // think_time_seconds / timeout_ms / on_sample_error 全缺省）：让后端的
              // Field(default=…) 与 model_validator 说话（形状见 api/performance.ts 的
              // PerfFromScenarioIn）。理由同 performance/PerfCreateTabs.runScenario——
              // 那一页已经填过一遍，第二处填就必然漂移。
              const out = await perfApi.fromScenario({ project_id: pid, scenario_id: t.id });
              if (out.discarded.length > 0) withDiscarded += 1;
            },
            (t) => t.id,
            // 跨页全选时选中行不在当前页 rows 里，查不到名字就拿 id 顶位——announceBatch
            // 会把这个名字念给用户，编一个名字比报一个 id 更坏。
            (t) => t.name ?? t.id,
          );
          // 计数句由 announceBatch 原话说（它自带「成功 N 条，失败 M 条（第一条为什么）」），
          // 这里不接管、更不许美化。
          announceBatch(res, "已创建压测用例");
          // 丢弃项要单独说：from-scenario 固定回 steps / extractors 两类（压测形态读不到
          // 步骤间变量传递、非 HTTP 步骤与提取器，见 services.py 里 discarded 的构造）。
          // 只说「有东西被丢掉 + 是哪几类」，明细不在本页留存——它是建那一条时的回执，
          // 库里没存，指路到「性能用例页的某处」会让人找一个不存在的东西。
          if (withDiscarded > 0) {
            message.info("这 " + withDiscarded + " 条里有丢弃项：压测形态不读的内容"
              + "（如非 HTTP 步骤、提取器）不会进用例，逐条明细不在本页留存。");
          }
          // 失败的那几条留在选择里让用户改名单重试；先 reload 再落选择——onLoaded 里
          // 那句「非全选就清 sel」会跑在这次重取里，反过来写就是把保留的选择清掉了。
          const failed = new Set(res.failed.map((f) => f.id));
          const keep = sel.filter((id) => failed.has(id));
          clearSel();
          await reload();
          if (keep.length) setSel(keep);
        } finally { setPerfBatchBusy(false); }
      },
    });
  }

  // 批量入口（2026-12-11 业主口径）：不再往表上方插一条横条，而是收进每一行行尾的 ⋯ 菜单。
  // 勾选后菜单顶部多一段「批量处理（选中 N 项）」，批量项在前、本行项在后；
  // 回收站视图只给恢复/彻底删除，彻底删除仍要求逐字确认名称（不做批量，D252）。
  // 选择「全部」仍走表头的范围箭头（SelectScopeTitle），菜单里不再重复一个入口。
  const sceneBatchMenu: BatchMenuSpec | null = sel.length === 0 ? null : inRecycled
    ? (!canUpdate ? null : {
      count: sel.length,
      scope: selAll ? "all" : "page",
      onClear: clearSel,
      testId: "scene-batch-bar-recycled",
      busy: restoring,
      actions: [
        {
          key: "restore", label: "批量恢复", testId: "scene-batch-restore",
          onClick: () => {
            Modal.confirm({
              centered: true,
              title: "恢复选中的 " + sel.length + " 个场景？",
              content: "全有或全无：只要有一个不在回收站，整批都不会恢复。",
              okText: "恢复",
              onOk: async () => {
                setRestoring(true);
                try {
                  await sceneApi.batchRestore({ project_id: pid, scenario_ids: sel });
                  message.success("已恢复 " + sel.length + " 个场景");
                  await reload();
                } catch { /* client 已 toast；选择保留让用户改名单 */ }
                finally { setRestoring(false); }
              },
            });
          },
        },
        ...(canDelete ? [{
          key: "purge", label: "批量彻底删除", danger: true as const, testId: "scene-batch-purge",
          onClick: () => { setBatchPurgeWord(""); setBatchPurgeOpen(true); },
        }] : []),
      ],
    })
    : {
      count: sel.length,
      scope: selAll ? "all" : "page",
      onClear: clearSel,
      testId: "scene-batch-bar",
      busy: busy || exporting || planPickBusy || perfBatchBusy,
      actions: [
        ...(canRun ? [{
          key: "run", label: "执行", testId: "scene-batch-run",
          onClick: () => void openRunModal(),
        }] : []),
        ...(canUpdate ? [
          {
            key: "move", label: "移动", testId: "scene-batch-move",
            onClick: () => { setMove(true); setMoveTarget(null); },
          },
          {
            key: "edit", label: "批量编辑", testId: "scene-batch-edit",
            onClick: () => {
              setEditPublic(KEEP); setEditVersion(KEEP); setEditPriority(KEEP);
              setEditTagsAdd(""); setEditTagsRemove("");
              setEditOpen(true);
            },
          },
          {
            key: "copy", label: "复制", testId: "scene-batch-copy",
            onClick: () => void batchDuplicate(),
          },
          {
            key: "copy-to", label: "复制到项目", testId: "scene-batch-copy-to",
            onClick: () => void openCopyTo(),
          },
          {
            key: "ref-import", label: "引用导入", testId: "scene-batch-ref-import",
            onClick: () => setRefImportTargets(sel.map((id) => ({
              id, name: rows.find((r) => r.id === id)?.name ?? id,
            }))),
          },
        ] : []),
        // F-11「添加到测试计划」：主线从对象这一侧发起（勾完直接选计划挂进去），
        // 不必绕道计划详情。回收站分支**不加**这一项——回收站里的场景不能挂进计划。
        // 无 testplan:link:create 时整项不渲染（全站口径：无权限的入口点不画，不是置灰）。
        ...(canLinkAdd ? [{
          key: "plan", label: "添加到测试计划", testId: "scene-batch-plan",
          onClick: () => setPlanPickOpen(true),
        }] : []),
        // F-12「创建压测用例」：与上一条同属「把这批场景送去别处」，所以挨着放。
        // 位名 performance:case:create 与后端 perf_case_from_scenario 的注册行同源
        // （performanceCases.tsx 顶部的 canCreate 也是这一枚）。回收站分支不加——
        // 回收站里的场景不该被拿去生成压测用例（与 key:"plan" 同一理由）。
        ...(canPerfCreate ? [{
          key: "perf", label: "创建压测用例", testId: "scene-batch-perf",
          onClick: batchPerfCase,
        }] : []),
        ...(canRead ? [{
          key: "export", label: "导出", testId: "scene-batch-export",
          onClick: () => void exportSelected(),
        }] : []),
        ...(canRead ? [{
          key: "export-jmx", label: "导出 JMX", testId: "scene-batch-export-jmx",
          onClick: () => void exportJmxSelected(),
        }] : []),
        ...(canRead ? [{
          key: "export-zip", label: "导出 ZIP", testId: "scene-batch-export-zip",
          onClick: () => void exportZipSelected(),
        }] : []),
        ...(canDelete ? [{
          key: "del", label: "回收站", danger: true as const, separatorBefore: true, testId: "scene-batch-del",
          onClick: () => {
            Modal.confirm({
              centered: true,
              title: "把选中的 " + sel.length + " 个场景放入回收站？",
              content: "进入回收站后可恢复；报告与运行记录不受影响。"
                + "全有或全无：只要有一个已在回收站，整批都不会删。",
              okText: "放入回收站", okButtonProps: { danger: true, "data-testid": "scene-del-ok" }, cancelText: "取消",
              onOk: async () => {
                const ids = sel.slice();
                try {
                  await sceneApi.batchDelete({ project_id: pid, scenario_ids: ids });
                  message.open({
                    type: "success", duration: 8,
                    content: (<span>已放入回收站
                      <Button type="link" size="small" data-testid="scene-undo-delete"
                        onClick={() => void undoBatchDelete(ids)}>撤销</Button>
                    </span>),
                  });
                  await reload();
                } catch { /* toast */ }
              },
            });
          },
        }] : []),
      ],
    };

  // W4：桌面/窄屏共用同一棵树配置；窄屏时选中即关抽屉。
  const treeNode = (
    <Card size="small">
      <ModuleTree
        projectId={pid} tree={tree} recycled={recycledTree}
        inRecycled={inRecycled} onToggleRecycled={(v) => patchFilters({ inRecycled: v })}
        selected={moduleId} onSelect={(id) => { patchFilters({ moduleId: id }); if (narrow) setTreeDrawerOpen(false); }}
        onChanged={() => void reload()}
        canManage={canModDelete} canCreate={canModCreate}
        apiBase="/scenario-modules" allLabel="全部场景" noun="场景"
            totalCount={total}
        // 树与列表在同一把 Promise.all 里，失败时两边一起停：不传给树的话，
        // 回收站视图会在「没取到」时画一句「回收站是空的」。
        loadError={loadError}
      />
    </Card>
  );

  return (
    /* 满高页 + 主从（master–detail）两栏：口径同 api.tsx，两栏各一张吃满列高的面板卡，
       共用上下两条边。此前两栏是两套容器语义——左卡按内容长（1 个模块时实测一小截浮在
       视口里），右栏的筛选条/表/页码是列的裸子项，卡比列矮一截，页底再空一大片。 */
    <div className="tp-fill tp-tree-page">
      {/* D732/D733：两栏口径同 api.tsx——左树整列从顶起，右列自上而下：场景页签条 → 列表卡 / 编辑器。 */}
      <MasterDetailRow
        sideWidth={narrow ? 120 : 288}
        sideStyle={narrow ? { marginBottom: 8 } : undefined}
        resizable={!narrow} sideStorageKey="scenes.tree.width" projectId={pid}
        dragLabel="调整模块树宽度"
        side={narrow ? (
          <>
            <Button data-testid="scene-tree-drawer-open" onClick={() => setTreeDrawerOpen(true)}>模块树</Button>
            <Drawer title="模块树" placement="left" width="min(320px, 90vw)"
              open={treeDrawerOpen} onClose={() => setTreeDrawerOpen(false)} destroyOnHidden>
              {treeNode}
            </Drawer>
          </>
        ) : treeNode}
      >
      <div className="tp-tree-right">
      {/* D299/D733/D734 页签条：与 MS ApiAutomation.vue 的 el-tabs 同形——「场景列表」固定第一个且
          不可关，打开的场景各占一格，末尾是 ＋ 下拉（MS 里 name="add" 的那一格）。切走只
          display:none，画布实例/undo 栈不重建（所以切换是瞬时的、不丢滚动）。
          D734：页签条常驻——此前 tabs 为空时整条不渲染，首屏连 ＋ 都没有，只剩工具条那枚
          「新建场景」，不是 MS 的形状。页签样式沿用 .tp-api-tab 体系（与接口定义页同一把尺），
          页签条住进右列顶部，不再整宽压在两栏上方。 */}
      <div className="tp-api-tabs" data-testid="scene-tabs">
        <div className="tp-api-tabs__list" role="tablist" aria-label="场景标签页">
          <button type="button" role="tab" aria-selected={activeTab === "list"}
            data-testid="scene-tab-list"
            className={"tp-api-tab" + (activeTab === "list" ? " tp-api-tab--active" : "")}
            onClick={() => setActiveTab("list")}>场景列表</button>
          {tabs.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={activeTab === t.id}
              data-testid={"scene-tab-" + t.id} title={t.name}
              className={"tp-api-tab" + (activeTab === t.id ? " tp-api-tab--active" : "")}
              onClick={() => setActiveTab(t.id)}>
              <span className="tp-api-tab__label">{t.name}</span>
              <span data-testid={"scene-tab-close-" + t.id} role="button" aria-label={"关闭-" + t.name}
                className="tp-api-tab__close"
                onClick={(e) => { e.stopPropagation(); closeTab(t.id, t.name); }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.stopPropagation(); e.preventDefault(); closeTab(t.id, t.name);
                  }
                }}>
                <CloseOutlined />
              </span>
            </button>
          ))}
        </div>
        {/* MS 的 ＋ 那一格整格受 create 权限门（el-tab-pane name="add" v-if=…READ+CREATE）；
            回收站里也不摆（那里读的是回收站，不接新建）。回收站/只读用户因此没有 ＋。 */}
        {canCreate && !inRecycled && (
          <>
            <Button ref={addBtnRef} type="default" className="tp-api-tabs__add" icon={<PlusOutlined />}
              data-testid="scene-tab-add" aria-label="新建标签页" aria-haspopup="menu"
              aria-expanded={addMenuOpen} onClick={() => setAddMenuOpen((v) => !v)} />
            <AnchorMenu open={addMenuOpen} anchor={addBtnRef.current}
              onClose={() => setAddMenuOpen(false)} testId="scene-tab-add-menu">
              <Menu mode="vertical" selectable={false} items={[
                { key: "new", label: <span data-testid="scene-tab-menu-new">创建场景</span> },
                { key: "close-all", label: <span data-testid="scene-tab-menu-close-all">关闭所有标签</span> },
              ]} onClick={({ key }) => {
                setAddMenuOpen(false);
                if (key === "new") onNewMenuPick("blank");
                if (key === "close-all") closeAllTabs();
              }} />
            </AnchorMenu>
          </>
        )}
      </div>
      <div className="tp-fill-body tp-fill-side" data-testid="scene-list-pane"
        style={{ display: activeTab === "list" ? undefined : "none" }}>
        {/* 与左栏同构的一张面板卡：筛选条 / 表 / 页码三段都住进卡体，左右两栏因此共用
            上下两条边。卡体 padding 归零，内部分段自己留白（口径同 api.tsx）。 */}
        <Card size="small" styles={{ body: { padding: 0 } }}>
        <div style={{ padding: "12px 12px 0", flex: "0 0 auto" }}>
        {/* D214：D47-a 三件套铺到场景页（视图保存 / 高级搜索 / 列设置）。快捷搜索框留在
            extra 里——它是既有入口（keyword= 只打 name 的后端契约），与高级搜索各打各的
            参数、并存不互相替代（接口页 D47-b 步4b 已定同款口径）。 */}
        <ListToolbar
          projectId={pid} viewType="scenario"
          filter={advFilter} onFilterChange={(f) => patchFilters({ advFilter: f })}
          valueOptions={filterValueOptions}
          allColumns={SCENARIO_COL_CHOICES} columnPref={colPref} onColumnPrefChange={setColPref}
          canSaveView={can(perms, "search:view:create")}
          canDeleteView={can(perms, "search:view:delete")}
          filtersCollapsible activeFilterCount={quickActive} onResetFilters={resetQuick}
          /* 名称搜索常驻可见（不放 filters 槽）：搜索是常用动作，藏进「筛选」弹层等于没有。 */
          lead={(
            <Input.Search data-testid="scene-search" allowClear style={{ width: 200 }}
              placeholder="搜索场景名" value={qText}
              onChange={(e) => setQText(e.target.value)}
              onSearch={(v) => patchFilters({ kw: v.trim() })} />
          )}
          filters={(<>
            {/* 左段 = 影响「看到什么」：标签 / 版本 / 视图轴「我关注的」。
                此前这些全塞在 extra 里，与动作同段右对齐——窄屏上按钮会跑到筛选框前面。
                不包 <Space>：.tp-filterbar-main 自带 gap:8 + wrap。 */}
            <Input.Search data-testid="scene-tags-filter" allowClear style={{ width: 160 }}
              placeholder="标签（精确）" value={tagText}
              onChange={(e) => setTagText(e.target.value)}
              onSearch={(v) => patchFilters({ tag: v.trim() })} />
            {versionOpts.length > 0 && (
              <Select allowClear data-testid="scene-version-filter" style={{ width: 150 }}
                placeholder="版本" value={versionFilter}
                options={versionOpts.map((v) => ({
                  value: v.id, label: v.name + (v.latest ? "（最新）" : ""),
                }))}
                onChange={(v) => patchFilters({ versionFilter: v ?? undefined })} />
            )}
            {/* 回收站视图里不出现——那一页的星是「摘掉」用的，按关注筛一堆已回收的场景没有落点。 */}
            {!inRecycled && (
              <Button data-testid="scene-followed-only" type={followedOnly ? "primary" : "default"}
                onClick={() => patchFilters({ followedOnly: !followedOnly })}>
                我关注的
              </Button>
            )}
            {!inRecycled && (
              <Select data-testid="scene-schedule-filter" style={{ width: 128 }}
                allowClear placeholder="定时状态" value={scheduleState || undefined}
                options={[
                  { value: "enabled", label: "定时已启用" },
                  { value: "disabled", label: "定时已停用" },
                  { value: "none", label: "未配置定时" },
                ]}
                onChange={(v) => patchFilters({ scheduleState: (v ?? "") as
                  "" | "enabled" | "disabled" | "none" })} />
            )}
          </>)}
          extra={(<>
            {/* 右段 = 动作：刷新/导入图标化（同接口页），主按钮「新建场景」恒最右。 */}
            <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
              data-testid="scene-reload" onClick={() => void reload()} /></Tooltip>
            {canCreate && !inRecycled && (
              <>
                <input ref={importRef} type="file" accept=".json,application/json"
                  data-testid="scene-import-input" style={{ display: "none" }}
                  onChange={(e) => void onImportFile(e)} />
                <Tooltip title="导入本平台导出的场景 JSON">
                  <Button icon={<ImportOutlined />} aria-label="导入" loading={importing}
                    data-testid="scene-import" onClick={() => importRef.current?.click()} />
                </Tooltip>
              </>
            )}
            {canCreate && !inRecycled && (
              <>
                <Button ref={newBtnRef} type="primary" data-testid="scene-new"
                      aria-haspopup="menu" aria-expanded={newMenuOpen}
                      onClick={() => setNewMenuOpen((v) => !v)}>
                  {/* D1792：MS 场景列表页头主按钮实测文案是「新建场景」+ 下拉箭头；Space 会把
                      「新建场景」和 DownOutlined 拆成两段 flex 项并多出 8px 间隔，而 MS 的
                      箭头紧跟在文字后面（按钮实测宽 108）：改成 inline-flex + 4px 间距。 */}
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    新建场景<DownOutlined />
                  </span>
                </Button>
                <AnchorMenu open={newMenuOpen} anchor={newBtnRef.current}
                  onClose={() => setNewMenuOpen(false)} testId="scene-new-menu">
                  <Menu mode="vertical" items={newMenuItems} selectable={false}
                    onClick={({ key }) => onNewMenuPick(key)} />
                </AnchorMenu>
              </>
            )}
          </>)}
        />
        {/* 刻意不给 ×：与 api.tsx 同口径——关掉这条会把「场景没取到」擦成「还没有场景」
            （D417 后 first 空态自带新建钮，但那句口径照旧不许拿故障演实测零），
            还能让脚注失去「这一屏是失败态」的唯一记号。 */}
        {runRetry && (
          <Alert type="warning" showIcon closable data-testid="scene-run-retry"
            style={{ marginBottom: 12 }}
            message={`${runRetry.ids.length} 个场景没投递成功`}
            description="其余已入队。可以只重试没投递成功的这几条。"
            action={<Button size="small" data-testid="scene-run-retry-btn" loading={busy}
              onClick={() => void submitBatchRun(runRetry.ids, runRetry.envId, runRetry.failFast,
          runRetry.poolId)}>重试失败项</Button>}
            onClose={() => setRunRetry(null)} />
        )}
        {loadError && (
          <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="scene-load-error"
            message="场景列表加载失败" description={loadError} />
        )}
        </div>
        <AdminTable<Row> rowKey="id" loading={loading} dataSource={rows}
          dragSort={canUpdate && !inRecycled && rows.length > 1
            ? { rowId: (r) => r.id, onReorder: moveTo, testIdPrefix: "scene" } : undefined}
          batchMenu={sceneBatchMenu}
          className="tp-inpanel"
          rowSelection={(!inRecycled || canUpdate) ? {
            selectedRowKeys: sel,
            // 手动勾/取消 = 退出「所有数据」模式：从这一刻起 sel 又是可见集合的子集
            onChange: (ks) => { selAllRef.current = false; setSelAll(false); setSel(ks as string[]); },
            columnWidth: SELECT_COL_WIDTH_SCOPE,
            // D291/D395：表头 = 复选框 + 范围箭头（复刻 MS：选择可见数据 / 选择所有数据）
            columnTitle: (
              <SelectScopeTitle testIdPrefix="scene"
                allSelected={selAll} pageAll={pageAllChecked} pageSome={pageSomeChecked}
                visibleCount={rows.length} totalCount={total} busy={selAllBusy}
                onToggle={(on) => pickVisible(on)}
                onPickVisible={(on) => pickVisible(on)}
                onSelectAll={() => void selectAllData()} />
            ),
          } : undefined}
          locale={{ emptyText: loadError ? (
            <EmptyState variant="error" title="场景列表没取到" desc="以上方的加载失败提示为准。"
              primary={<Button size="small" onClick={() => void reload()}>重试</Button>} />
          ) : (
            // D417（规范 §8）：空态自带主行动。「新建场景」在工具栏是一枚**下拉**（空白 /
            // 从用例生成 / 让 Pilot 生成三条路），空态不复制那三选——空态要的是最短路径，
            // 直接给「新建空白场景」，与下拉的默认项同一个 handler onNewMenuPick("blank")。
            // 回收站不参与：空回收站是「真没有」，那里挂新建是假门（回收站视图没这出口）。
            <EmptyState
              variant={!shownRecycled && isFiltered ? "filtered" : "first"}
              title={kw.trim() ? "没有匹配的场景，换个关键词试试"
                : moduleId ? "这个模块下没有场景（换个模块或看「未分类」）"
                  : shownRecycled ? "回收站是空的"
                    : isFiltered ? "当前筛选下没有场景，换个条件或清掉筛选看看"
                      : canCreate ? "还没有场景" : "还没有场景（你没有新建权限）"}
              primary={shownRecycled ? undefined
                : isFiltered ? (
                  <Button size="small" data-testid="scene-empty-clear"
                    onClick={clearAllFilters}>清除筛选</Button>
                ) : canCreate ? (
                  <Button type="primary" icon={<PlusOutlined />} data-testid="scene-new-empty"
                    onClick={() => onNewMenuPick("blank")}>新建空白场景</Button>
                ) : undefined} />
          ) }}
          columns={applyColumnPrefs([
            // 列序对齐 MS：ID 是首列（机器标识，短显 + 全文 tooltip）；默认收起，勾列设置可见。
            // 下方「场景名称」仍是 fixed:left 的滚动钉住列（ID 默认隐藏时它就是首列）。
            { title: "ID", key: "id", width: 100, defaultHidden: true, render: (_, r) => (
              <Tooltip title={r.id}><Typography.Text className="tp-text-sm" type="secondary"
                data-testid={"scene-id-" + r.id}>{r.id.slice(0, 8)}</Typography.Text></Tooltip>) },
            // 列宽 260：1440 展开侧栏时表格容器实测 942，原 300 宽合计 952 溢出 10px（真浏览器量过）。
            // 收 40 后合计 912 留 30 余量；仍是本表最宽列，名称 + 关注星有 260 可用。
            { key: "name", title: "场景名称", dataIndex: "name", width: 260, fixed: "left", render: (v: string, r) => (
              <Space size={4}>
                <CellMain title={v} sub={`${r.step_count} 步`}
                  main={<span data-testid="scene-row-name">{v}</span>} />
                {/* D333：回收站里的行也画星——回收站列表照样带 followed，星必须是摘得掉的
                    （后端 scenario_follow/unfollow 因此刻意不判回收站，理由写在服务函数里）。
                    权限按 scenario:update：关注是写副作用，不借读位。 */}
                {canUpdate && (
                  <Button type="text" size="small" data-testid={"scene-follow-" + r.id}
                    data-followed={r.followed ? "1" : "0"}
                    aria-label={r.followed ? "取消关注" : "关注"}
                    onClick={() => void toggleFollow(r)}
                    icon={<StarOutlined
                      style={r.followed ? { color: "#faad14" } : { color: "#bfbfbf" }} />} />
                )}
              </Space>) },
            // 对位 MS「用例等级」：共享 assetPriorityColumn 的 title 写死「优先级」且没有 title 入参
            // （NEEDS SHARED：共享件把 title 参数化）。这里本地 spread 只覆盖文字，渲染/配色/testid
            // 仍走共享件，不改数据口径。
            { ...assetPriorityColumn<Row>({ key: "prio", defaultHidden: true, testId: (r) => "scene-prio-" + r.priority }), title: "用例等级" },
            // 对齐 MS「状态」列：本仓 Scenario.status 只有两个真值 normal=正常 / recycled=回收站；
            // MS 的 Prepare/Underway/Finished 是它的流程轴，本仓 ScenarioOut 没有该字段——不编中文字，原码兜底。
            // 宽度 96 与「标签」列同档（两字 Tag + 内边距即可放下）。默认收起。
            { title: "状态", key: "state", width: 96, render: (_, r) => {
              const label = r.status === "normal" ? "正常" : r.status === "recycled" ? "回收站" : r.status;
              return <Tag data-testid={"scene-state-" + r.id}>{label}</Tag>;
            } },
            // D284：标签列最多画两枚 + 「+N」（Tooltip 给全量）；空画「—」不画空 Tag。
            { title: "标签", key: "tags", width: 150, defaultHidden: true, render: (_, r) => {
              const ts = r.tags ?? [];
              if (!ts.length) return (
                <Typography.Text type="secondary" data-testid={"scene-tags-" + r.id}>—</Typography.Text>
              );
              return (
                <Space size={4} data-testid={"scene-tags-" + r.id} wrap={false}>
                  {ts.slice(0, 2).map((t) => <Tag key={t}>{t}</Tag>)}
                  {ts.length > 2 && (
                    <Tooltip title={ts.slice(2).join("、")}>
                      <Tag>+{ts.length - 2}</Tag>
                    </Tooltip>
                  )}
                </Space>
              );
            } },
            // 对齐 MS「版本」：显示版本名 version_name（后端列表批量回填），不是乐观锁计数
            // r.version（那是并发锁，不该当版本号给人看）。没挂版本 → —。默认收起（首屏 ≤8 列）。
            { title: "版本", key: "version", width: 64, defaultHidden: true, render: (_, r) => (
              r.version_name ? <Tag data-testid={"scene-version-" + r.id}>{r.version_name}</Tag>
                : <Typography.Text className="tp-text-sm" type="secondary" data-testid={"scene-version-" + r.id}>—</Typography.Text>) },
            { title: "创建人", key: "creator", width: 100, defaultHidden: true, render: (_, r) => (
              <span data-testid={"scene-creator-" + r.id}>{r.created_by_name ?? "—"}</span>) },
            // D1792（2026-12-28 实测 1440 本地场景列表）：「责任人」96 宽装不下「系统管理员」
            // （5 字 70px + antd 单元格左右 padding 16×2 = 102 > 96），实测 td 高 53px 两行折行、
            // 把整行撑高；MS 场景列表「责任人」列实测 120 宽、单行。改 120（不折行、行高回到 44 档）。
            ...(narrowCols ? [] : [{ title: "责任人", key: "owner", width: 120, render: (_: unknown, r: Row) => (
              <span>{ownerLabel(r.owner_id, members)}</span>) }]),
            { title: "运行环境", key: "env", width: 110, defaultHidden: true, render: (_, r) => (
              <span data-testid={"scene-env-" + r.id}>{r.env_name ?? "—"}</span>) },
            // 画法换到 ui/assetColumns（D8）；宽度 132 与 testid 都按原样传进去。
            // 对齐 MS 首屏：不再显式 defaultHidden:false，走共享件默认收起（1440 零溢出的前提；
            // NEEDS SHARED：ui/assetColumns.tsx 注释「场景页 upd 唯一可见」已过时）。
            // 上一版在这里 slice(0,16)，显示的是 UTC 钟点，比真实时间早 8 小时（R68）——
            // 换算现在只在 assetTimeCell 一处，这类事故没有第二个副本可错。
            ...(narrowCols ? [] : [assetUpdatedColumn<Row>({
              get: (r) => r.updated_at, width: 132, testId: "scene-updated",
            })]),
            // D759：窄屏（≤1439，narrowCols）时不再塞「步骤数」，避免 1280 档被顶出横向滚动；
            // 它仍是列设置里可勾的选项（SCENARIO_COL_CHOICES 无 defaultHidden）。
            ...(narrowCols ? [] : [{ title: "步骤数", dataIndex: "step_count", key: "steps", width: 76, render: (v: number) => (
              <span data-testid="scene-steps">{v}</span>) }]),
            // D1130：≤1200（narrow，侧栏展开时表格容器实测 694）再收这两列——此前 1024 档
            // 表宽 728 > 694 横向滚动 34px，且「执行结果」「通过率」表头被压成竖排（真浏览器量过）。
            // 两列同属「最近一次执行」的统计（同 MS 窄屏只留 名称/等级/操作 的取舍），一起收掉后
            // 名称+状态+勾选+操作 ≈ 623，留 71 余量；列设置里的选项（SCENARIO_COL_CHOICES）不动。
            ...(narrow ? [] : [
              { title: (
                // 这列读的是场景行上的冗余列，它只在终态回写（orchestration.py:268 的 TERMINAL 门），
                // 调试也不回写（T11 裁定①）——正在跑的那次此刻不反映在这里。表头只写「执行结果」
                // 时读的人会拿它当实时状态（D178 裁 ①：口径改准，不开 start 侧回写）。
                <Tooltip title="最近一次真执行的终态（不含调试，也不反映正在跑的那次）">执行结果</Tooltip>
              ), key: "run", width: 96, render: (_: unknown, r: Row) => <RunDot status={r.last_run_status} /> },
              { title: "通过率", key: "pass", width: 88, render: (_: unknown, r: Row) => (
                <span data-testid={"scene-pass-" + r.id}>
                  {r.pass_rate == null ? "—" : ratePct(r.pass_rate)}</span>) },
            ]),
            // D291：MS 场景列表的创建时间列；后端 ScenarioOut 已有 created_at，纯回显。
            { title: "创建时间", key: "created", width: 150, defaultHidden: true, render: (_, r) => (
              <Typography.Text className="tp-text-sm" type="secondary" data-testid="scene-created">
                {fmtTime(r.created_at, { seconds: false }) ?? "—"}
              </Typography.Text>) },
            { title: (
              <Tooltip title="该场景启用中的第一条定时任务 cron；有任务但全部停用显示「已暂停」，从未配置显示「—」">定时任务</Tooltip>
            ), key: "cron", width: 96, defaultHidden: true, render: (_, r) => {
              // 0133：列表定时真相由后端 ScenarioOut 一次补齐（schedule_cron/schedule_task_count）。
              if (r.schedule_cron) {
                return (
                  <Tooltip title={r.schedule_cron + ((r.schedule_task_count ?? 1) > 1
                    ? "（共 " + r.schedule_task_count + " 个任务，显示第一条启用中的）" : "")}>
                    <Typography.Text className="tp-text-sm" data-testid="scene-cron">
                      {r.schedule_cron}
                    </Typography.Text>
                  </Tooltip>
                );
              }
              if ((r.schedule_task_count ?? 0) > 0) {
                return <Tag data-testid="scene-cron">已暂停</Tag>;
              }
              return <Typography.Text type="secondary" data-testid="scene-cron">—</Typography.Text>;
            } },
            { title: "模块", key: "mod", width: 120, defaultHidden: true, render: (_, r) => (
              r.module_id ? <Tag>{moduleName.get(r.module_id) ?? "已回收模块"}</Tag>
                : <Typography.Text type="secondary">—</Typography.Text>) },
            // §11.4.18 回收站「删除人/删除时间」两列——模板整组读 shownRecycled（D180：跟数据走），
            // 单元格再按 r.status 逐行兜底。
            // 为什么必须守卫：同一份 updated_by/updated_at 在正常行上是「最后编辑人/时间」
            // （update 也写它），标成「删除人」就是说谎；只有回收行最后那次写才恰好是回收本身。
            ...(shownRecycled ? [
              { title: "删除人", key: "delby", width: 96, hideInSetting: true, render: (_: unknown, r: Row) => (
                // 非回收行不画（混合数据里画了就是说谎）；后端查不到人给 null，落「—」不拿 id 冒充人名
                r.status === "recycled"
                  ? <span data-testid="scene-recycled-by">{r.updated_by_name ?? "—"}</span>
                  : <span>—</span>) },
              { title: "删除时间", key: "delat", width: 150, hideInSetting: true, render: (_: unknown, r: Row) => (
                // 换算走 shared/timefmt（§3.4-6：UTC 存 / Asia/Shanghai 展示）；回收行的
                // updated_at 就是回收那次的落库时刻。非回收行不画（同删除人列）
                r.status === "recycled" ? (
                  <Typography.Text className="tp-text-sm" type="secondary" data-testid="scene-recycled-at">
                    {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
                  </Typography.Text>) : <span>—</span>) },
            ] : []),
            // 操作列对位 MeterSphere 场景列表（ApiScenarioList.vue operator-width="200"）：
            //   正常行 = opt-before 执行圆形（el-icon-video-play 蓝，PROJECT_API_SCENARIO:READ+RUN）
            //           + unTrashOperators 编辑/复制/删除圆形 + opt-behind（ScenarioExtendBtns，⋯）；
            //   回收站行 = trashOperators 恢复 + 彻底删除圆形（不挂 ⋯，与 MS v-if="!trashEnable" 同形）。
            // 本页「编辑」就是打开场景画布（保留既有锚点 scene-open-canvas）；「复制」走单条
            // sceneApi.duplicate（D970，对齐 MS 编辑后/删除前的 document-copy 圆钮），权限位沿用
            // 既有 canUpdate（=scenario:update，与后端口径一致）。
            { title: "操作", key: "ops", width: 200, fixed: "right", render: (_, r) => {
              if (r.status === "recycled") {
                const ops: RowOperatorItem[] = [
                  ...(canUpdate ? [{
                    key: "restore", label: "恢复", icon: <UndoOutlined />, tone: "primary" as const,
                    testId: "scene-restore", onClick: () => void restoreOne(r),
                  }] : []),
                  ...(canDelete ? [{
                    key: "purge", label: "彻底删除", icon: <DeleteOutlined />, tone: "danger" as const,
                    testId: "scene-purge",
                    onClick: () => { setPurge({ id: r.id, name: r.name }); setPurgeName(""); },
                  }] : []),
                ];
                return <RowActions testId="scene-row-actions" operators={ops} />;
              }
              const ops: RowOperatorItem[] = [
                ...(canRun ? [{
                  key: "run", label: "执行", icon: <PlayCircleOutlined />, tone: "info" as const,
                  testId: "scene-row-run-" + r.id, onClick: () => void openRunModal([r.id]),
                }] : []),
                {
                  key: "open", label: "打开画布", icon: <EditOutlined />, tone: "primary" as const,
                  testId: "scene-open-canvas", onClick: () => openScene(r),
                },
                ...(canUpdate ? [{
                  key: "copy", label: "复制", icon: <CopyOutlined />, tone: "primary" as const,
                  testId: "scene-row-copy", onClick: () => openCopy(r),
                }] : []),
                ...(canDelete ? [{
                  key: "del", label: "回收", icon: <DeleteOutlined />, tone: "danger" as const,
                  testId: "scene-delete", onClick: () => removeOne(r),
                }] : []),
              ];
              // 低频入口留在 ⋯（对位 ScenarioExtendBtns 的 查看引用/定时/转压测，另加本页既有的
              // 详情/加入测试计划/引用导入/编辑标签/变量导入导出）。
              const items: RowActionItem[] = [
                { key: "detail", label: "详情", testId: "scene-row-open", onClick: () => openPreview(r) },
                ...(canSchedule ? [{
                  key: "schedule", label: "定时", testId: "scene-row-schedule-" + r.id,
                  onClick: () => setScheduleRow(r),
                }] : []),
                ...(canLinkAdd ? [{
                  key: "plan", label: "加入测试计划", testId: "scene-row-plan-" + r.id,
                  onClick: () => { setSel([r.id]); setSelAll(false); setPlanPickOpen(true); },
                }] : []),
                ...(canUpdate ? [{
                  key: "ref-import", label: "引用导入", testId: "scene-row-ref-import-" + r.id,
                  onClick: () => setRefImportTargets([{ id: r.id, name: r.name }]),
                }] : []),
                // F-10「删了它，谁会被牵连」：读面动作放在「详情」之后、改写动作之前。
                // **不包 can(...)**：plan_case_refs 是 dynamic_perm=True
                // （backend/app/modules/testplan/services.py:1734-1755），任何项目成员 count 照报，
                // 缺 testplan:plan:read 只是看不到明细——抽屉自己会画那句「有 N 个对象引用它，
                // 你没有读权限」。页面侧再加一道门会把「我删得掉吗」对普通成员整项藏掉。
                { key: "refs", label: "查看引用", testId: "scene-row-refs", onClick: () => setRefsRow(r) },
                ...(canPerfCreate ? [{
                  key: "perf", label: "转压测", testId: "scene-convert-perf-" + r.id,
                  onClick: () => void openConvert(r),
                }] : []),
                ...(canUpdate ? [{
                  key: "tags", label: "编辑标签", testId: "scene-tags-edit",
                  onClick: () => { setTagRow(r); setTagDraft(r.tags ?? []); },
                }] : []),
                // P1④：变量导入导出（读/写都在 canUpdate 门内——导出是读但跟改写动作一起放，
                // 导入是写必须 canUpdate；两个都收进 ⋯，不占行内按钮位）。
                ...(canUpdate ? [{
                  key: "var-export", label: "导出变量", testId: "scenario-var-export",
                  onClick: () => void exportVars(r),
                }, {
                  key: "var-import", label: "导入变量", testId: "scenario-var-import",
                  onClick: () => openVarImport(r),
                }] : []),
              ];
              return <RowActions testId="scene-row-actions" operators={ops} items={items} />;
            } },
          ], colPref)}
        />
        <ListFooter
          current={current} pageSize={pageSize} total={total}
          onPage={setCurrent} onPageSize={setPageSize}
          note={<>
            {/* D47-b 步5b：hasMore 那句「本页取到 N 条（单页上限 200，后面还有没取的）」随游标
                世界退役——页码模式下下一页永远点得到，「还有没取的」不再是脚注能说的事；
                「上次取到 N 条」那句随「失败不清行」一起退役（api.tsx 同款），失败清行清 total
                后这句只剩「计数不作数」一条腿。
                「选中模块」四个字的口径（R120）：本页徽标与列表都是**直属**口径（见文件头），
                这句只说「你选了哪个模块」，不承诺直属/子树——两个口径下它都是真话。 */}
            {loadError ? "本次列表加载失败，本行计数不作数" : ""}
            {moduleId ? "（选中模块）" : ""}{shownRecycled ? " · 回收站视图" : ""}
          </>}
        />
        </Card>
      </div>
      {/* 新建空白场景 */}
      <RowDetailDrawer
        open={preview !== null}
        onClose={closePreview}
        testId="scene-row-detail"
        title={preview?.name ?? ""}
        meta={preview ? `版本 v${preview.version} · ${preview.step_count} 步` : undefined}
        fields={preview ? [
          { label: "通过率", value: preview.pass_rate == null ? "—" : ratePct(preview.pass_rate) },
          { label: "最近结果", value: preview.last_run_status ?? "未运行" },
          { label: "负责人", value: ownerLabel(preview.owner_id, members) },
          { label: "优先级", value: preview.priority },
          { label: "模块", value: preview.module_id ? (moduleName.get(preview.module_id) ?? "—") : "未分类" },
          { label: "标签", value: preview.tags?.length ? preview.tags.join("、") : "—" },
          { label: "创建人", value: preview.created_by_name ?? "—" },
          { label: "更新时间", value: fmtTime(preview.updated_at, { seconds: false }) ?? "—" },
        ] : []}
      />

      {/* F-10 查看引用：每页挂一次（不是每行一次）——两轴请求由抽屉按当前行发，
          挂在行渲染里就是 N 份并发请求与 N 个抽屉实例。open 只认 refsRow 是否为空，
          所以关掉抽屉只需 setRefsRow(null)，不需要额外的布尔状态（两个状态会不同步）。 */}
      <ReferencesDrawer open={refsRow !== null} onClose={() => setRefsRow(null)}
        objectType="scenario" objectId={refsRow?.id ?? ""} projectId={pid}
        objectName={refsRow?.name} />

      {/* F-11 添加到测试计划：每页挂一次。挂上之后必须**清选择 + reload**——
          不清选择的话用户下一次点批量会以为没挂上、再挂一遍，然后挨一句「已在计划中」。 */}
      <PlanPickerModal open={planPickOpen} projectId={pid} perms={perms}
        subjectType="scenario" subjectIds={sel} scope={selAll ? "all" : "page"}
        testId="scene-plan-pick"
        onSubmittingChange={setPlanPickBusy}
        onClose={() => setPlanPickOpen(false)}
        onDone={() => {
          setPlanPickOpen(false);
          clearSel();
          void reload();
        }} />

      {/* 0140：批量引用导入（勾选批量 / 单行）。成功后重拉列表保留弹窗查看逐条回执。 */}
      <SceneRefImportModal
        open={refImportTargets !== null}
        onClose={() => setRefImportTargets(null)}
        projectId={pid}
        targets={refImportTargets ?? []}
        onImported={() => { void reload(); }} />

      {/* 0133：行级定时（锁定主体 = 该场景；新建任务，保存后重拉列表刷新 cron 列）。
          ScheduleTaskDrawer 自己拉候选与环境/渠道，失败按三态在抽屉内说清。 */}
      {scheduleRow !== null && (
        <ScheduleTaskDrawer open projectId={pid} editing={null}
          lockedSubject={{ type: "scenario", subjectId: scheduleRow.id }}
          onClose={() => setScheduleRow(null)}
          onSaved={(row: TaskRow) => {
            setScheduleRow(null);
            message.success("已保存定时任务「" + row.name + "」");
            void reload();
          }} />
      )}

      <Modal centered open={blank} title="新建空白场景" okText="创建" cancelText="取消"
        confirmLoading={busy} data-testid="scene-blank-modal"
        okButtonProps={{ "data-testid": "scene-blank-ok" }}
        onOk={() => void createBlank()} onCancel={() => setBlank(false)}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Input data-testid="scene-blank-name" maxLength={200} value={blankName} autoFocus
            placeholder="场景名，如「履约回归」" onChange={(e) => setBlankName(e.target.value)}
            onPressEnter={() => void createBlank()} />
          <Select data-testid="scene-blank-prio" style={{ width: "100%" }} value={blankPrio}
            options={["P0", "P1", "P2", "P3"].map((p) => ({ value: p, label: p }))}
            onChange={setBlankPrio} />
          <Select mode="tags" data-testid="scene-blank-tags" style={{ width: "100%" }}
            value={blankTags} placeholder="标签（可选，回车或逗号分隔）"
            tokenSeparators={[",", "，"]} onChange={(v: string[]) => setBlankTags(v)} />
        </Space>
      </Modal>

      {/* D970：单条复制（对齐 MS 行内 document-copy 圆钮）。名称默认「<原名> - 副本」，可改；
          撞名 409 时窗留着改名重试，不静默失败。 */}
      <Modal centered open={copyRow !== null} title={"复制场景「" + (copyRow?.name ?? "") + "」"}
        okText="复制" cancelText="取消" confirmLoading={copyBusy} destroyOnHidden
        data-testid="scene-copy-modal" okButtonProps={{ "data-testid": "scene-copy-ok" }}
        onOk={() => void submitCopy()} onCancel={() => setCopyRow(null)}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Input data-testid="scene-copy-name" maxLength={200} value={copyName} autoFocus
            placeholder="副本名称" onChange={(e) => setCopyName(e.target.value)}
            onPressEnter={() => void submitCopy()} />
        </Space>
      </Modal>

      {/* 从用例生成：勾 N 个 api_case → 顺序步骤骨架（真调后端建场景） */}
      <ModalShell open={gen} title="从用例生成场景" size="md" centered okText="生成" cancelText="取消"
        confirmLoading={busy} data-testid="scene-gen-modal"
        okButtonProps={{ "data-testid": "scene-gen-ok", disabled: caseSel.length === 0 }}
        onOk={() => void createFromCases()} onCancel={() => setGen(false)}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Input data-testid="scene-gen-name" maxLength={200} value={genName} autoFocus
            placeholder="场景名" onChange={(e) => setGenName(e.target.value)} />
          <Select mode="tags" data-testid="scene-gen-tags" style={{ width: "100%" }}
            value={genTags} placeholder="标签（可选，回车或逗号分隔）"
            tokenSeparators={[",", "，"]} onChange={(v: string[]) => setGenTags(v)} />
          {/* 候选最多 200 条：不内滚会把弹窗顶出视口（centered 也救不了）。
              320 ≈ small 表 8 行（行高约 39px 含分隔线）：够扫一眼，又留出确定/取消按钮区。 */}
          <Table<CaseRow> size="small" rowKey="id" dataSource={cases} pagination={false}
            scroll={{ y: 320 }}
            rowSelection={{
              selectedRowKeys: caseSel,
              // D398：手动勾/取消 = 退出「所有数据」模式
              onChange: (ks) => {
                genSelAllRef.current = false; setGenSelAll(false); setCaseSel(ks as string[]);
              },
              // 选择列宽走全站常量（ui/useRowSelect.tsx）：表头有范围箭头 → 用带箭头那档
              // SELECT_COL_WIDTH_SCOPE。此前这里写死 36，装了箭头后勾选框会和隔壁表头挤在一起。
              columnWidth: SELECT_COL_WIDTH_SCOPE,
              columnTitle: (
                <SelectScopeTitle testIdPrefix="scene-gen"
                  allSelected={genSelAll}
                  pageAll={cases.length > 0 && cases.every((c) => caseSel.includes(c.id))}
                  pageSome={cases.some((c) => caseSel.includes(c.id))}
                  visibleCount={cases.length}
                  // 候选只取了前 200（hasMore）时总数未知；取全了才是真的 cases.length
                  totalCount={casesHasMore ? null : cases.length}
                  busy={genSelAllBusy}
                  onToggle={(on) => pickVisibleCases(on)}
                  onPickVisible={(on) => pickVisibleCases(on)}
                  onSelectAll={() => void selectAllCases()} />
              ),
            }}
            // 三个病态此前塌进同一句全称判断「项目里还没有接口用例」：
            // ① silent 请求失败（403 与网络挂都可能，代码证不了是哪种，所以两种都不点名，
            //    只否掉「没有」这个结论本身——规则①③）；② 取到 N 条全被 status 滤进回收站，
            //    项目明明有用例（后端 ApiCase.status 只有 normal/recycled 两值，models.py:55，
            //    滤光即「都在回收站」是实证的）；③ next_cursor 非空 = 只取到一页 200，
            //    全称否定撑不住（规则②）。真·空列表仍走原句，别把没病也喊成有病。
            locale={{ emptyText: (
              <EmptyState variant={casesError ? "error" : "filtered"}
                title={casesError ? "接口用例没取到，不是项目里没有：刷新或重试本弹窗"
                  : (cases.length === 0 && casesFetched > 0)
                    ? `取到的 ${casesFetched} 条接口用例都在回收站里，先恢复或换项目`
                    : casesHasMore ? "只取到前 200 条接口用例，列表可能不全：勾不到的先去接口管理按模块找"
                      : "项目里还没有接口用例：先去接口管理建用例"} />
            ) }}
            columns={[
              { title: "用例", dataIndex: "name" },
              { title: "优先级", dataIndex: "priority", width: 80 },
            ]}
          />
          <Typography.Text className="tp-text-sm" type="secondary">
            勾选的用例按列表顺序生成 api_case 步骤骨架，生成后可在画布上调整（画布 T19 交付）。
          </Typography.Text>
        </Space>
      </ModalShell>

      {/* 批量移动到模块 */}
      <Modal centered open={move} title={"移动 " + sel.length + " 个场景到模块"} okText="移动" cancelText="取消"
        confirmLoading={busy} data-testid="scene-move-modal"
        okButtonProps={{ "data-testid": "scene-move-ok" }}
        onOk={() => void batchMove()} onCancel={() => setMove(false)}>
        <Select allowClear data-testid="scene-move-target" style={{ width: "100%" }}
          value={moveTarget ?? undefined} placeholder="未分类（根）"
          options={flatten(tree)} onChange={(v) => setMoveTarget(v ?? null)} />
      </Modal>

      {/* W2：批量编辑（镜像 api.tsx:2033 的弹窗）。四项各自独立三态，「不改动」是显式 KEEP，
          版本额外有 CLEAR（解绑）——用 undefined 兼职「清除」会误改 N 行的版本。 */}
      <ModalShell centered open={editOpen} title={"批量编辑 " + sel.length + " 个场景"}
        okText="应用" cancelText="取消" confirmLoading={editBusy} destroyOnHidden size="sm"
        okButtonProps={{ "data-testid": "scene-edit-ok" }}
        onOk={() => void submitEdit()} onCancel={() => setEditOpen(false)}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          只改你动过的那几项，其余保持各场景原值；全有或全无，标签是增删不是覆盖。
        </Typography.Paragraph>
        <EditorField label="可见性">
          <Select data-testid="scene-edit-public" style={{ width: "100%" }} value={editPublic}
            onChange={setEditPublic}
            options={[
              { value: KEEP, label: "不改动" },
              { value: "public", label: "项目内公开" },
              { value: "private", label: "仅负责人可见" },
            ]} />
        </EditorField>
        <EditorField label="所属版本">
          <Select data-testid="scene-edit-version" style={{ width: "100%" }} value={editVersion}
            onChange={setEditVersion}
            options={[
              { value: KEEP, label: "不改动" },
              { value: CLEAR, label: "解除版本绑定" },
              ...versionOpts.map((v) => ({ value: v.id, label: v.name })),
            ]} />
        </EditorField>
        <EditorField label="优先级">
          <Select data-testid="scene-edit-priority" style={{ width: "100%" }} value={editPriority}
            onChange={setEditPriority}
            options={[
              { value: KEEP, label: "不改动" },
              ...["P0", "P1", "P2", "P3"].map((p) => ({ value: p, label: p })),
            ]} />
        </EditorField>
        <EditorField label="追加标签">
          <Input data-testid="scene-edit-tags-add" value={editTagsAdd} placeholder="逗号分隔，原有标签保留"
            onChange={(e) => setEditTagsAdd(e.target.value)} />
        </EditorField>
        <EditorField label="移除标签">
          <Input data-testid="scene-edit-tags-remove" value={editTagsRemove} placeholder="逗号分隔"
            onChange={(e) => setEditTagsRemove(e.target.value)} />
        </EditorField>
      </ModalShell>

      {/* 批量执行（D70）：选环境 → 逐个 enqueue。不选 = 各自用场景配置的环境（与编辑器
          scene-env 的 allowClear 同一语义，后端 scenario_run 的 env_id or s.env_id）；
          「无环境可跑」在前端点名拦下，不投递注定失败的 run。 */}
      <Modal centered open={runOpen} title={"执行 " + (runIds ?? sel).length + " 个场景"} okText="入队执行" cancelText="取消"
        confirmLoading={busy} data-testid="scene-run-modal"
        okButtonProps={{ "data-testid": "scene-run-ok", disabled: runBlocked !== null }}
        onOk={() => void submitBatchRun()} onCancel={() => { setRunOpen(false); setRunIds(null); }}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Select allowClear data-testid="scene-run-env" style={{ width: "100%" }}
            value={runEnvId ?? undefined}
            placeholder={envsFailed ? "环境没取到，关掉重开可重试"
              : envsLoaded && envs.length === 0 ? "还没有环境" : "覆写环境（不选=各场景自带环境）"}
            options={envs.map((e) => ({ value: e.id, label: e.name }))}
            onChange={(v) => setRunEnvId(v ?? null)} />
          {envsFailed && (
            <Typography.Text type="danger" data-testid="scene-run-env-failed">
              环境列表没取到，这句「没有环境」不作数——覆写环境现在只能靠猜；关掉本窗再点一次[执行]会重新拉。
            </Typography.Text>
          )}
          {runBlocked && (
            <Typography.Text type="danger" data-testid="scene-run-blocked">
              {sel.length - runBlocked.length === 0
                ? "选中的场景都没有配置环境，且未选覆写环境——先在场景里配环境或在这里选一个"
                : "其中 " + runBlocked.length + " 个场景没有配置环境：选一个覆写环境，或取消勾选它们"}
            </Typography.Text>
          )}
          {/* P1③ 运行模式：失败停止覆写 + 资源池。串行是事实（worker --pool=solo 单进程一次一个），
              所以这里不给并行假单选钮——R-6 裁定：并行没有执行体，界面只如实显示「串行」。 */}
          <Select allowClear data-testid="scene-run-fail-fast" style={{ width: "100%" }}
            value={runFailFast ?? undefined}
            placeholder="失败停止（不选=各场景自带的设置）"
            options={[
              { value: true, label: "失败即停止（本批后续不再投递）" },
              { value: false, label: "失败继续（本批跑完全部）" },
            ]}
            onChange={(v) => setRunFailFast(v ?? null)} />
          <Select allowClear data-testid="scene-run-pool" style={{ width: "100%" }}
            value={runPoolId ?? undefined}
            placeholder={poolsFailed ? "资源池没取到，关掉重开可重试"
              : poolsLoaded && pools.length === 0 ? "还没有启用的资源池" : "运行资源池（不选=不绑池）"}
            options={pools.map((p) => ({ value: p.id, label: p.name }))}
            onChange={(v) => setRunPoolId(v ?? null)} />
          {poolsFailed && (
            <Typography.Text type="danger" data-testid="scene-run-pool-failed">
              资源池列表没取到，这句「没有资源池」不作数——关掉本窗再点一次[执行]会重新拉。
            </Typography.Text>
          )}
          <Typography.Text className="tp-text-sm" type="secondary" data-testid="scene-run-serial-note">
            执行方式：串行（一次一个，进度与结果见报告中心）。执行跑库里已保存的场景，逐个投递入队（trigger=manual）。
          </Typography.Text>
        </Space>
      </Modal>

      {/* D365：转压测回执。搬不动的字段摊开给用户看（params/auth/assertions/提取器/
          数据集 + 多步只取首请求），不假装搬全了。 */}
      <Modal centered open={convertOpen} title="转压测结果"
        okText="关闭" cancelText="" footer={
          <Button data-testid="scene-convert-close" onClick={() => setConvertOpen(false)}>关闭</Button>
        } data-testid="scene-convert-modal" confirmLoading={convertBusy}
        onOk={() => setConvertOpen(false)} onCancel={() => setConvertOpen(false)}>
        {convertOut ? (
          <Space direction="vertical" style={{ width: "100%" }}>
            <Typography.Text data-testid="scene-convert-case" className="tp-text-sm">
              已生成性能用例「{convertOut.perf_case.name}」（源：{convertOut.source.name}）
            </Typography.Text>
            {convertOut.discarded.length > 0 ? (
              <div data-testid="scene-convert-discarded">
                <Typography.Text className="tp-text-sm" type="secondary">搬不动、未进性能用例：</Typography.Text>
                <ul style={{ margin: "6px 0", paddingLeft: 18 }}>
                  {convertOut.discarded.map((d, i) => (
                    <li key={i} data-testid={"scene-convert-discard-" + i}
                      style={{ fontSize: 12, color: tpv.text[3] }}>
                      <Tag style={{ marginRight: 6 }}>{d.field}</Tag>{d.reason}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <Typography.Text className="tp-text-sm" type="success">请求面已完整搬入，无丢弃项。</Typography.Text>
            )}
          </Space>
        ) : convertBusy ? (
          <Typography.Text className="tp-text-sm" type="secondary" data-testid="scene-convert-pending">
            正在转出……
          </Typography.Text>
        ) : (
          <Typography.Text className="tp-text-sm" type="secondary" data-testid="scene-convert-empty">
            转出未成功（见上方提示），可关闭后重试。
          </Typography.Text>
        )}
      </Modal>

      {/* D261：跨项目复制。两处私有资产不跟随（环境清空、模块落未分类），必须写在
          弹窗里——否则用户到目标项目运行失败时，病因与现场隔着一次跳项目。 */}
      <Modal centered open={copyToOpen}
        title={"复制 " + sel.length + " 个场景到其他项目"} okText="复制" cancelText="取消"
        confirmLoading={busy} data-testid="scene-copy-to-modal"
        okButtonProps={{ "data-testid": "scene-copy-to-ok", disabled: copyToTarget === null }}
        onOk={() => void submitCopyTo()} onCancel={() => setCopyToOpen(false)}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Select data-testid="scene-copy-to-project" style={{ width: "100%" }}
            loading={copyToLoading} value={copyToTarget ?? undefined}
            onChange={(v) => setCopyToTarget(v ?? null)}
            placeholder="选目标项目（需要该项目的场景新建权限）"
            options={copyToProjects.map((p) => ({
              value: p.id,
              label: p.name + (canCreateIn(p) ? "" : "（无场景新建权限）"),
              disabled: !canCreateIn(p),
            }))} />
          {copyToErr && (
            <Typography.Text type="danger" data-testid="scene-copy-to-failed">
              项目列表没取到——这不等于「没有其他项目」；关掉本窗再点一次[复制到项目]会重新拉。
            </Typography.Text>
          )}
          {!copyToErr && !copyToLoading && copyToProjects.length === 0 && (
            <Typography.Text type="secondary" data-testid="scene-copy-to-empty">
              没有其他可复制的项目（或都缺场景新建权限）
            </Typography.Text>
          )}
          <Typography.Text className="tp-text-sm" type="secondary">
            环境与模块是项目私有资产：副本不带环境、落在目标项目的「未分类」，请按需重新指定；
            名称自动加「 - 副本」并在目标项目内去重。源场景不受影响。
          </Typography.Text>
        </Space>
      </Modal>
      <ModalShell centered
        open={purge !== null} onCancel={() => { setPurge(null); setPurgeName(""); }}
        destroyOnHidden size="sm"
        title="彻底删除场景？" okText="我已确认，彻底删除" cancelText="取消"
        okButtonProps={{ danger: true, "data-testid": "scene-purge-ok",
          disabled: purgeName !== (purge?.name ?? ""), loading: purging }}
        onOk={() => void submitPurge()}
      >
        <Typography.Paragraph>
          「{purge?.name}」将被物理删除，
          <Typography.Text strong>无法恢复</Typography.Text>；运行记录与报告保留（历史不追删）。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          输入场景名 <Typography.Text code>{purge?.name}</Typography.Text> 以确认。
        </Typography.Paragraph>
        <Input data-testid="scene-purge-confirm" value={purgeName} autoFocus
          placeholder={purge?.name} onChange={(e) => setPurgeName(e.target.value)} />
      </ModalShell>

      {/* D256：批量彻底删除——短语确认；服务端也验（confirm_word），disabled 只是提示 */}
      <ModalShell centered
        open={batchPurgeOpen}
        onCancel={() => { setBatchPurgeOpen(false); setBatchPurgeWord(""); }}
        destroyOnHidden size="sm"
        title="彻底删除所选场景？" okText="我已确认，彻底删除" cancelText="取消"
        okButtonProps={{ danger: true, "data-testid": "scene-batch-purge-ok",
          disabled: batchPurgeWord !== "彻底删除", loading: batchPurging }}
        onOk={() => void submitBatchPurge()}
      >
        <Typography.Paragraph data-testid="scene-batch-purge-summary">
          「{rows.filter((r) => sel.includes(r.id)).slice(0, 3).map((r) => r.name).join("」「")}」
          {sel.length > 3 ? ` 等 ${sel.length} 个场景` : ""}将被物理删除，
          <Typography.Text strong>无法恢复</Typography.Text>；运行记录与报告保留（历史不追删）。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          输入「彻底删除」四个字确认。全有或全无：只要有一个不在回收站，整批都不会删除。
        </Typography.Paragraph>
        <Input data-testid="scene-batch-purge-confirm" value={batchPurgeWord} autoFocus
          placeholder="彻底删除" onChange={(e) => setBatchPurgeWord(e.target.value)} />
      </ModalShell>

      {/* D284：单行标签编辑（写入口；保存带行上的 version 乐观锁） */}
      <ModalShell centered open={tagRow !== null} size="sm" destroyOnHidden
        title={"编辑标签：" + (tagRow?.name ?? "")}
        okText="保存" cancelText="取消"
        okButtonProps={{ loading: tagBusy, "data-testid": "scene-tags-save" }}
        onOk={() => void saveTags()} onCancel={() => setTagRow(null)}>
        <Space direction="vertical" style={{ width: "100%" }} size={8}>
          <Select mode="tags" data-testid="scene-tags-input" style={{ width: "100%" }}
            value={tagDraft} placeholder="回车或逗号分隔；清空后保存 = 去掉全部标签"
            tokenSeparators={[",", "，"]} onChange={(v: string[]) => setTagDraft(v)} autoFocus />
          <Typography.Text className="tp-text-sm" type="secondary">
            标签按精确值筛选（「bug1」不会被「bug」命中）；列表页工具栏的「标签（精确）」即此值。
          </Typography.Text>
        </Space>
      </ModalShell>
      {/* P1④：导入变量 Modal（选文件 + 乐观锁 version；409 如实提示刷新，不静默覆盖） */}
      <ModalShell centered open={varImportOpen} size="sm" destroyOnHidden
        title={"导入变量：" + (varImportRow?.name ?? "")}
        okText="导入" cancelText="取消"
        okButtonProps={{ loading: varImportBusy, "data-testid": "scenario-var-import-modal", disabled: varImportFile === null }}
        onOk={() => void submitVarImport()}
        onCancel={() => { setVarImportOpen(false); setVarImportErr(null); }}>
        <Space direction="vertical" style={{ width: "100%" }} size={8}>
          <Typography.Text className="tp-text-sm" type="secondary">
            选择本平台「导出变量」产出的 JSON 数组文件；同 name 覆写、新 name 追加，敏感键已存在保留旧值。
          </Typography.Text>
          <input type="file" accept=".json,application/json" data-testid="scenario-var-import-file"
            style={{ width: "100%" }} onChange={(ev) => void onVarImportFile(ev)} />
          {varImportFile !== null ? (
            <Typography.Text className="tp-text-sm">
              已选：{varImportFile.name}（{Array.isArray(varImportFile.variables) ? varImportFile.variables.length : 0} 项）
            </Typography.Text>
          ) : null}
          {varImportErr !== null ? (
            <Alert type="error" showIcon message={varImportErr} data-testid="scenario-var-import-err" />
          ) : null}
        </Space>
      </ModalShell>
      {tabs.map((t) => (
        <div key={t.id} data-testid={"scene-pane-" + t.id}
          style={{ display: activeTab === t.id ? "flex" : "none", flex: "1 1 auto", minHeight: 0,
            flexDirection: "column", overflow: "auto" }}>
          <SceneEditorPage sceneId={t.id} store={tabStores.current.get(t.id)} embedded
            onClose={() => closeTab(t.id, t.name)} />
        </div>
      ))}
      </div>
      </MasterDetailRow>
    </div>
  );
}

export default function ScenesPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-scene" className="tp-fill-stack">
      <PageHead title="场景编排"
        desc="多步骤场景的画布与列表双模式；步骤可调试草稿，也可执行已保存版本。" />
      <ProjectGate>{project ? <ScenesWorkbench /> : null}</ProjectGate>
    </div>
  );
}
