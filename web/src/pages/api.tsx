// 接口管理（§11.4）：左模块树 + 右列表 + 全屏编辑器 + 详情抽屉 + 实时调试。
// 行「最近结果」来自 GET /runs?subject_id=&size=1（后端保证最新在前）；页码分页、关键词、
// 模块子树在 D47-b 步4b 全部下推到后端 SQL——本页不再「拉一页 200 条再本地过滤」。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import EmptyState from "../ui/EmptyState";
import { useSearchParams, useNavigate } from "react-router-dom";
import { registerCommandActions } from "../shared/commandActions";
import { Alert, Button, Card, Checkbox, Collapse, Descriptions, Drawer, Dropdown, Input, Modal, Select, Space, Switch, Table, Tag, Tooltip, Typography, message } from "antd";
import { CloseOutlined, CopyOutlined, DeleteOutlined, EditOutlined, ExportOutlined, HistoryOutlined, ImportOutlined, MoreOutlined, PlayCircleOutlined, PlusOutlined, ReloadOutlined, StarOutlined, UndoOutlined } from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import DrawerShell from "../ui/DrawerShell";
import CellMain from "../ui/CellMain";
import RowActions from "../ui/RowActions";
import type { RowActionItem, RowOperatorItem } from "../ui/RowActions";
import type { BatchMenuSpec } from "../ui/batchMenu";

import { useNarrowColumns } from "../shared/useNarrowColumns";
import StatusDot from "../ui/StatusDot";
import ScrollArea from "../ui/ScrollArea";
import AdminTable from "../ui/AdminTable";
import type { AdminTableProps } from "../ui/AdminTable";
import SelectScopeTitle from "../ui/SelectScopeTitle";
import { SELECT_COL_WIDTH_SCOPE } from "../ui/useRowSelect";
import { MAX_SELECT_ALL, fetchAllIds } from "../shared/selectAll";
import ListPanel from "../ui/ListPanel";
import EditorField from "../ui/EditorField";
import ApiDocCard from "./api/ApiDocCard";
import ShareButton from "../ui/ShareButton";
import { ApiErr, get, patch, post } from "../api/client";
import { useVersionOptionsFetch } from "../shared/versionOptions";
import { useCurrentVersion, useGlobalVersion } from "../shared/globalVersion";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { sceneApi } from "../api/scene";
import type { components } from "../api/schema";
import ModuleTree from "../api/ModuleTree";
import type { ModNode } from "../api/ModuleTree";
import { flatten, subtreeIds } from "../shared/moduleTree";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import { STATUSES, TRIGGERS } from "../shared/runVocab";
import RequestEditor, { fromDraft, toDraft } from "../api/RequestEditor";
import type { Draft } from "../api/RequestEditor";
import ResponseEditor from "../api/ResponseEditor";
import ProtocolRequestEditor from "../api/ProtocolRequestEditor";
import { protocolIdentity, useProtocols } from "../api/protocols";
import DebugPanel from "../api/DebugPanel";
import type { DebugResult } from "../api/DebugPanel";
import ImportWizard, { downloadBlob } from "../api/ImportWizard";
import VersionHistoryTab from "../api/VersionHistoryTab";
import CaseList, { ScenarioRefsBlockModal, scenarioBlockOf } from "../api/CaseList";
import type { ScenarioBlockDetails } from "../api/CaseList";
import ApiMockTab from "./api/ApiMockTab";
import ApiCaseView from "./api/ApiCaseView";
import ApiRelationsTab from "../api/ApiRelationsTab";
import EnvSelect from "../api/EnvPanel";
import { cleanRequest, varRefs, METHODS } from "../api/req";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import type { Option } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, columnsScrollX, emptyFilter, filterQuery, isFilterEmpty } from "../shared/listFilters";
import type { ColumnChoice, ColumnPref, FilterDoc } from "../shared/listFilters";
import { useServerList } from "../shared/useServerList";
import { MasterDetailRow } from "../ui/MasterDetail";
import ListFooter from "../ui/ListFooter";
import type { ApiDef, ApiDefCaseSummary, ApiDefChangeRow, MemberRow, Page, RunRow } from "../api/api";
import { METHOD_TAG } from "../theme";
import ModalShell from "../ui/ModalShell";
import type { ColumnsType } from "antd/es/table";
/** 列设置面板要露的列（key 必须与下方 columns 的 key 逐字对上，对不上就是「面板能勾、
 *  表头不动」的假把手——api.test.tsx 的「勾掉请求类型 → 表头真消失」钉这一环）。
 *  标题用 MS 接口定义列表的词（接口名称 / 请求类型 / 接口状态 / 责任人 / 用例执行结果），
 *  表头与列设置同一套字，免得同一个字段两处叫法。
 *  操作列不列：它带着恢复/彻底删除的入口，被关掉等于把回收站的出口藏起来。 */
const API_COL_CHOICES: ColumnChoice[] = [
  // D1042：声明序对齐 MS 接口定义列表「表头显示字段」弹窗的已选字段（1440×900 真机点操作列表头
  // 齿轮读回）：ID → 接口名称 → 请求类型 → 责任人 → 路径 → 标签 → 版本 → 更新时间 → 用例数 →
  // 用例执行结果 → 用例通过率 → 接口状态 → 创建时间 → 描述。本站自备的三列（模块 / 取消 /
  // 最近结果，MS 没有）排在这 14 项之后。面板按本数组的声明序画（useColumnPrefs 的 allKeys 序），
  // 表头顺序由 apiColumns 的声明序定（无 order 偏好时 applyColumnPrefs 不排序）。
  // MS 默认 14 列全显，本站不照抄：默认可见集仍是 API_DEFAULT_HIDDEN 之外那 5 列——首屏 ≤8 是
  // D426 硬尺，14 列全开 2202 在 1440 实测容器 942 里要横滚 1260；余列在列设置里可勾回。
  // MS 列表首列是接口 ID；我方 id 是 UUID，画前 8 位（完整值进 Tooltip）才能当交叉引用用。
  { key: "id", label: "ID" },
  { key: "name", label: "接口名称" },
  { key: "method", label: "请求类型" },
  { key: "owner", label: "责任人" },
  // MS 接口定义列表里「路径」是责任人之后的一等列，不再塞进名称格的副行。
  { key: "path", label: "路径" },
  { key: "tags", label: "标签" },
  // MS 列表有「版本」列（v1.0.0）。我方 version_name 由后端一页一次解析（services.py:415），
  // 默认版本名就是 v1.0.0（versioning.py:41 DEFAULT_VERSION_NAME），与 MS 同口径。
  { key: "version", label: "版本" },
  { key: "upd", label: "更新时间" },
  { key: "cases", label: "用例数" },
  { key: "result", label: "用例执行结果" },
  { key: "passrate", label: "用例通过率" },
  { key: "status", label: "接口状态" },
  { key: "created", label: "创建时间" },
  { key: "desc", label: "描述" },
  // 以下三列 MS 接口定义列表没有，是本站自备列。D370 的取消计数列此前没进这张表：它照常画在表里，
  // 却在列设置里勾不到，于是「藏了能勾回来」这句话对它不成立（藏死）。默认显隐一起落进默认列集后必须补上。
  { key: "mod", label: "模块" },
  { key: "cancelled", label: "取消" },
  { key: "badge", label: "最近结果" },
];

/** 默认视图不给的 12 列（key 必须是上面那批 + 操作列之外的全集里的真列）。
 *  D740 换轴到 MS 首屏前五列：ID 96 + 接口名称下限 220 + 请求类型 80 + 责任人 96 + 路径 120
 *  + 选择列 88（SELECT_COL_WIDTH_SCOPE：全套范围箭头占的实测宽）+ 操作 200
 *  （MS 原版 operator-width="200px"：执行/编辑/删除/复制四枚 28px 圆形图标 + ⋯）= 900，
 *  1440 窗口下容器实测 942 装得下；1680 下容器实测 1124，余量全给接口名称。
 *  ⚠「首屏可见列（含勾选列与操作列）≤ 8」是 D426 立下的硬尺（AGENTS.md §6）。
 *  1280 档容器实测 782：owner / path / badge 走 narrowCols 条件列收起（useNarrowColumns），
 *  剩下选择 88 + ID 96 + 接口名称下限 220 + 请求类型 80 + 操作 200 = 684 装得下。
 *  ⚠ 这里藏的列**必须都在 API_COL_CHOICES 里**（藏死就再也勾不回来），
 *  api.columns.contract.test.ts 钉着这一条。 */
const API_DEFAULT_HIDDEN = ["version", "tags", "desc", "cases", "result", "cancelled", "passrate", "status", "created", "upd", "mod", "badge"];
/** 选择列实测宽：rowSelection 生成，不在 columns 里，但占表宽。用 SELECT_COL_WIDTH_SCOPE
 *  （88）而不是 72：本页 columnWidth={SELECT_COL_WIDTH_SCOPE}，表头「全选范围」箭头多占 16px。 */
const API_SELECT_WIDTH = 88;
/** 「接口名称」列是表里唯一可伸缩的列：它不吃声明宽、只吃掉其余固定列之外的全部，
 *  但再窄连「接口名称 + 关注星」都要折行——220 沿用 2026-12-02 实测的底（当年含 path 副行；
 *  如今路径独立成列仍按这笔底记账），也是表宽的组成部分。 */
const API_NAME_FLOOR = 220;
/** D816：接口编辑页「基本信息」左栏可拖拽宽（MS 线上编辑页 aside 与右列之间有一条 1px 的
 *  .drag-bar，默认 300 宽）。拖出的宽度按 px 记进 localStorage，跨刷新保留；上限 480 = 1440
 *  档下给 1052 宽的右列留 570，100% 展宽的参数表仍放得下；下限 240 保标签列 80 + 控件 152。 */
const API_SIDE_W_KEY = "tp.api.sideWidth";
const API_SIDE_W_DEFAULT = 300;
const API_SIDE_W_MIN = 240;
const API_SIDE_W_MAX = 480;
function clampApiSideW(n: number): number {
  return Math.max(API_SIDE_W_MIN, Math.min(API_SIDE_W_MAX, Math.round(n)));
}
function loadApiSideW(): number {
  try {
    const raw = localStorage.getItem(API_SIDE_W_KEY);
    if (!raw) return API_SIDE_W_DEFAULT;
    const n = Number(raw);
    return Number.isFinite(n) ? clampApiSideW(n) : API_SIDE_W_DEFAULT;
  } catch { return API_SIDE_W_DEFAULT; }
}

// D276：接口下落【非回收用例】的聚合执行结果。unknown 值渲染原文（不回落成友好标签）。
// fake_error（D325）：跑到终态但没一条通过（全被误报规则吃掉），或全跑完且其余是误报。
// 颜色既不绿也不红——它不计通过也不计失败（口径同 runVocab 的 STATUSES.fake_error）。
const CASE_RESULT: Record<string, { color: string; label: string }> = {
  none: { color: "default", label: "未执行" },
  running: { color: "processing", label: "执行中" },
  partial: { color: "warning", label: "部分执行" },
  failed: { color: "error", label: "有失败" },
  passed: { color: "success", label: "全过" },
  fake_error: { color: "gold", label: "误报" },
  cancelled: { color: "default", label: "已取消" },
};

// 状态用「点 + 字」表达（Tag 留给方法/分类）：tone 只三档，颜色由 CSS 统一给
const STATUS_TAG: Record<string, { tone: "ok" | "warn" | "muted"; label: string }> = {
  draft: { tone: "warn", label: "草稿" },
  complete: { tone: "ok", label: "完整" },
  recycled: { tone: "muted", label: "回收站" },
};


interface Badge { status: string; code: number | null; elapsed: number | null; trigger: string;
  /** hover 补的两项（蓝图 :1376「hover 时间+环境」，D80）：同一行 run 的 created_at / env_name。 */
  at: string | null; env: string | null }

// D-1：徽标懒加载的分片宽度（每片同时发 RUN_BADGE_CHUNK 个 GET /runs，片间串行）。
// 依据写在使用处 effect 的注释里：页内档位 ≤100 行 ⇒ 最坏 10 波；同域并发留余量给
// 用户交互请求；仓内 200/300/500 是「单请求装很多」的批量口径，不适用于这里
// 「每请求轻、请求数多」的形态，取更小的 10。
const RUN_BADGE_CHUNK = 10;

// flatten / subtreeIds 取自 shared/moduleTree.ts（R99 抽公共；步4b 起本页筛选用
// subtreeIds 的「节点+全部子孙」集合，ownModuleIds 只有场景页与 UI 元素页还在用）。

function BadgeCell({ b, pending }: { b: Badge | undefined; pending: boolean }) {
  // 三态互斥（D-1）：pending（请求还在路上）→ unknown（取回了但没取到值/失败）→ 真值。
  // pending 只在批量取数在途且这一行还没有结果时画——问都没问完，不许抢先说「未运行」。
  if (!b && pending) {
    return (
      <Tooltip title="正在取最近结果">
        <Typography.Text className="tp-text-sm" type="secondary" data-testid="run-badge-pending">
          —
        </Typography.Text>
      </Tooltip>
    );
  }
  if (!b || b.status === "none") {
    return <Typography.Text className="tp-text-sm" type="secondary">未运行</Typography.Text>;
  }
  // 「这一行的运行记录没取到」与「这条接口真的还没跑过」是两件事（§13 纪律 1）：
  // 徽标 loader 是 silent:true，以前 catch 留空 → badges[id] 缺席 → 落进上面那句
  // 肯定的「未运行」，把挂掉的请求演成实测零条。unknown 态另起一句，且不挂
  // data-testid="run-badge"（那是 e2e api.spec.mjs 认状态码的把手，失败不许冒充真徽标）。
  // Tooltip 不说死是哪种失败：silent catch 里 5xx/网络与 403 本来就无法区分，猜就是编。
  if (b.status === "unknown") {
    return (
      <Tooltip title="这一行的运行记录没取到（可能是请求失败或无权查看），刷新后重试——不能把它当成「未运行」">
        <Typography.Text className="tp-text-sm" type="secondary" data-testid="run-badge-unknown">
          运行记录没取到
        </Typography.Text>
      </Tooltip>
    );
  }
  // 触发词与状态都吃 shared/runVocab（与后端 Field(pattern=...) 同源，runVocab.test.ts
  // 从后端源码抠 pattern 对表）：这里曾手写私有 TRIGGER_LABEL 副本，第 26 轮修主词表时
  // 漏改它，漂出三种实测病——agent 在这画「✦Agent」而 runs 页/后端通知模板都叫 Pilot
  // （同一条 run 两译）；死键 case 是当年 422 事故（services.py:34-35 R46：后端 pattern
  // 根本没有 case）；pattern 里的 webhook 副本没有，真出现只能画生码。
  // 颜色同理：副本只认 passed/failed，T9 起 enqueue/runner 真会写 queued/running/
  // cancelled（services.py:23 六态），彼时 status_code 为 null，徽标直出英文生码，
  // 而同一条 run 在运行记录页叫「排队中/运行中/已取消」。
  // 徽标查 TRIGGERS 全表、不裁 reserved（口径 runVocab.ts:20-24：徽标报已发生的事，
  // 库里存了就得照实画，裁承诺面的是筛选项）；查不到渲染原文，不编友好标签
  // （同 SUBJECT_TYPES 对 inline 的处理：宁可生码，不可撒谎）。
  const trig = TRIGGERS[b.trigger];
  // b.code 优先是 e2e 契约（api.spec.mjs:96/107 断言徽标文本 200）：error 的「请求失败」
  // 特判删掉——STATUSES.error.label 本来就是它，不再需要第二份。
  const color = STATUSES[b.status]?.color ?? "default";
  // hover 三段（D80，蓝图 :1376「hover 时间+环境」）：触发词 + 时间 + 环境。
  // 缺哪个少哪个：时间走 fmtTime（空/非法 → null → 整段不出现），环境为 null
  // （如不带环境的调试）也整段不出现——「环境：null」与编一个时刻一样是撒谎。
  const time = fmtTime(b.at, { seconds: false });
  return (
    <Tooltip title={(trig ? trig.icon + trig.label : b.trigger)
      + (b.elapsed != null ? " · " + b.elapsed + "ms" : "")
      + (time ? " · " + time : "")
      + (b.env ? " · " + b.env : "")}
    >
      <Tag data-testid="run-badge" color={color}>
        {b.code ?? (STATUSES[b.status]?.label ?? b.status)}
      </Tag>
    </Tooltip>
  );
}

/** D731：外层多标签页（对齐 MeterSphere 的接口定义页）。「接口列表」恒在且不可关；
 *  每条接口一格编辑 tab，新建 tab 保存成功后才把 defId 回填成 out.id。 */
type ApiOuterTab =
  | { key: string; kind: "list"; title: string }
  | { key: string; kind: "edit"; title: string; defId: string };

/** D731：编辑表单的字段集（与 useState 的初始形状一致，快照要整份存下来）。 */
type EditorForm = {
  name: string; path: string; module_id: string | null; project_public: boolean;
  description: string; tags: string[]; version_id: string | null;
  status: string; owner_id: string | null;
};

/** D731：切走的编辑 tab 的整份现场（草稿、调试结果、页签与 dirty 判据都留着）。 */
interface EditorSnapshot {
  editing: ApiDef | "new";
  draft: Draft;
  newProtocol: string;
  rawReq: Record<string, unknown>;
  form: EditorForm;
  editTab: "api" | "test" | "case" | "mock";
  result: DebugResult | null;
  baseline: string | null;
  dirty: boolean;
}

/** 左栏字段：标签（必填点红）+ 控件 + 一行提示。三个页签/五张表都没有的第二层信息在这里。 */
function ApiWorkbench() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canRead = can(perms, "api:def:read");
  const canCreate = can(perms, "api:def:create");
  const canUpdate = can(perms, "api:def:update");
  const canDelete = can(perms, "api:def:delete");
  // D202：接口文档公开分享（写副作用，缺位不渲染）。
  const canShare = can(perms, "share:link:create");
  const canDebug = can(perms, "api:debug:run");
  // D714：MS 接口定义页顶部的 API / CASE / 文档 三视图（本仓「文档」仍是既有抽屉）。
  // 视图只是本页的一个 state，不占 URL（切了 tab 不丢已选的模块/筛选/页码）。
  const navigate = useNavigate();
  const canCaseRead = can(perms, "api:case:read");
  const [apiView, setApiView] = useState<"api" | "case" | "doc">("api");
  // D731：外层多标签页（接口列表 / 各条编辑接口 / + 下拉）。list tab 的 key 恒为 "list"；
  // 既有接口 "edit-<id>"，新建 "new-<seq>"。关掉/切走的编辑现场进 snapshots，切回来原样恢复。
  const [apiTabs, setApiTabs] = useState<ApiOuterTab[]>([
    { key: "list", kind: "list", title: "接口列表" },
  ]);
  const [activeKey, setActiveKey] = useState("list");
  const newTabSeq = useRef(0);
  const snapshots = useRef<Map<string, EditorSnapshot>>(new Map());
  // 确认框回调（Modal.confirm 的 onOk）与 setTimeout 拿到的都是旧闭包：要读最新 tab
  // 栏与活动 key，必须走这两面 ref，不能信 onClose 那一刻捕获的数组。
  const apiTabsRef = useRef(apiTabs); apiTabsRef.current = apiTabs;
  const activeKeyRef = useRef(activeKey); activeKeyRef.current = activeKey;

  const [tree, setTree] = useState<ModNode[]>([]);
  const [recycledTree, setRecycledTree] = useState<ModNode[]>([]);
  const [inRecycled, setInRecycled] = useState(false);
  // D180：回收站模板（回收空态、脚注后缀）读 shownRecycled——点击只翻 inRecycled（请求参数、
  // 新建/导出/勾选闸），模板要等取数成功那一刻跟行一起翻；失败不翻。在途/失败窗口里屏上留着
  // 的还是正常行，按点击位挂回收模板就是说谎（同 adbDevices.tsx:449-453 口径）。
  const [shownRecycled, setShownRecycled] = useState(false);
  // D-4：取数失败是「缺权限」还是「真失败」分两句话（Alert 标题由此切换）。
  // 只在 errorText（每次失败路径都会走）里写，成功路径不需要清——下一次失败会重写。
  const [loadDenied, setLoadDenied] = useState(false);
  const [moduleId, setModuleId] = useState<string | null>(null);
  // W4：≤1200px 左树收成抽屉，避免列表被固定 288px 挤窄
  const narrow = useNarrowLayout();
  const [treeDrawerOpen, setTreeDrawerOpen] = useState(false);
  // D47-b 步4b：输入框现值（qText）与**已提交**关键词（kw）分两个 state——打字只动 qText，
  // 进 load 依赖的是 kw。合并成一个的话「查询订单」打六个字发六条 GET；提交口只有
  // Enter/放大镜/allowClear 三处（antd 5.29 的 Input.Search 恰好把这三条路径都汇进
  // onSearch——allowClear 的清空也带 source:'clear' 触发它，见 extra 的注释）。
  const [qText, setQText] = useState("");
  const [kw, setKw] = useState("");
  // D286：标签精确筛选（与关键词/模块/回收站并行 AND）——tagText 是输入框现值，
  // tagKw 是已提交值；空/纯空白提交 = 参数不上线。
  // D296：版本筛选的真相在全局（顶栏切换器与这里读写同一个 store）。
  // URL 做进场口径（?protocol= 的初值在 filterProtocol 的 lazy initializer 里读；见下）。
  const gvVersion = useCurrentVersion(pid);
  const setGvVersion = useGlobalVersion((s) => s.setVersion);
  // 认领：本页挂载即声明「我现在在 pid 这个项目」——项目变了要清掉上一个项目的版本，
  // 否则会拿旧项目的版本 id 去筛，界面上看就是「这个项目的用例全没了」。
  const bindGv = useGlobalVersion((s) => s.bind);
  useEffect(() => { bindGv(pid); }, [bindGv, pid]);
  const versionFilter = gvVersion ?? undefined;
  const [tagText, setTagText] = useState("");
  const [tagKw, setTagKw] = useState("");
  // D333：「我关注的」视图轴。与关键词/标签/模块同一路（下推 SQL、翻页回第 1 页），
  // 但**不进**高级搜索白名单：它答的是「谁在看」，不是「这条接口是什么」。
  const [followedOnly, setFollowedOnly] = useState(false);
  // D47-b：页码分页（current/size/total）替换「拉 200 条本地过滤」。默认档位 10 在
  // ListPager 档位表（5/10/20/50，D1790 对齐 MS 实测）里、后端 size 上限（le=200）内。current 只有 pager
  // 回调与 patchFilters 写，load 永不写它（runs.tsx 同法，一页只许有一个「我在第几页」的真相）。
  const [current, setCurrent] = useState(1);
const [pageSize, setPageSize] = useState(10);
  // 取数失败与「项目里真的没有接口」必须分两句话说（本文件原来的 catch 注释写着
  // 「toast 已在 client 里弹」，而这两个请求都是 silent:true —— 连 toast 都没有，
  // 故障只剩一句「还没有接口」把挂掉的请求演成实测零条）。
  const [envId, setEnvId] = useState<string | null>(null);
  const [badges, setBadges] = useState<Record<string, Badge>>({});
  // D-1：徽标取数的「已覆盖批次」——最近一轮**完整跑完**（含单行失败落 unknown）的
  // visibleIds。pending 由此在渲染期派生（见下方 badgesPending）：当前 ids 还没被任何
  // 完成的批次覆盖、且这一行还没有徽标值 → 画「正在取最近结果」。派生而不是在 effect
  // 里置旗标，是因为 useEffect 跑在绘制之后——若用 state 置位，行落地到 effect 之间
  // 会有一帧把「还没问到」画成肯定的「未运行」（翻页回来同样闪），弱网第一帧的
  // 验收口径（「正在取最近结果」）要的就是这一帧不说谎。
  const [badgeDoneIds, setBadgeDoneIds] = useState<string | null>(null);
  // D276：当前页接口下的用例规模/聚合结果（一次 /api-def-case-summary-batch）。
  // 失败时保持空对象 → 三列画「—」+ tooltip 说「没取到」，绝不画成 0/未执行。
  const [caseSummary, setCaseSummary] = useState<Record<string, ApiDefCaseSummary>>({});
  const [caseSummaryErr, setCaseSummaryErr] = useState(false);
  const [seq, setSeq] = useState(0); // 每次 load 自增：徽标 effect 靠它重跑（ids 不变时也要刷新）

  const [editing, setEditing] = useState<ApiDef | "new" | null>(null);
  // D729：接口编辑抽屉的一级页签（对齐 MS 的 API / TEST / CASE / MOCK 四格）。
  // 只是本页 state，不进 URL、也不进编辑器指纹：切页签不等于改动了接口。
  const [editTab, setEditTab] = useState<"api" | "test" | "case" | "mock">("api");
  const [draft, setDraft] = useState<Draft>(() => toDraft(null));
  // D513：协议轴要写回 URL（patchFilters 里的 setSp），所以 useSearchParams 提到协议 state 之前。
  const [sp, setSp] = useSearchParams();
  // D399：协议。editorProtocol = 编辑既有接口时以库内为准（不可改）；新建时由下拉选。
  // D732：接口列表的默认视图按 MS 只筛 HTTP（协议框默认回显 HTTP，对应后端 protocol="http"）。
  //   · 初值在 lazy initializer 里一次读齐（URL ?protocol= 优先，大小写归一；首页协议下钻传 HTTP）；
  //   · 首页「接口定义数」下钻 ?drill=api_def 的计数含全部协议 → 该入口不带协议筛选，不被 HTTP 截断；
  //   · 用 initializer 而非 mount 后 effect 设默认：首 render 的 query 就是最终值，只发一次列表请求。
  const [filterProtocol, setFilterProtocol] = useState<string | null>(() => {
    const raw = sp.get("protocol");
    if (raw) return raw.toLowerCase();
    return sp.get("drill") === "api_def" ? null : "http";
  });
  const [newProtocol, setNewProtocol] = useState("http");
  // 非 HTTP 的请求 JSON（HTTP 仍走 Draft，两边互不干扰）
  const [rawReq, setRawReq] = useState<Record<string, unknown>>({});
  const protocolOptions = useProtocols(pid);
  const editorProtocol = editing && editing !== "new" ? (editing.protocol ?? "http") : newProtocol;
  const editorIsHttp = editorProtocol === "http";
  // 已入库的那一条（新建时 "new" 没有 id，CASE / MOCK 无从挂载）；
  const editingDef = editing && editing !== "new" ? editing : null;
  const [form, setForm] = useState({ name: "", path: "", module_id: null as string | null, project_public: true,
    description: "", tags: [] as string[], version_id: null as string | null,
    // D400：状态与责任人可写（对齐 MS 基础信息）。发送条件见 save()：状态与库里不同才发、
    // 责任人与库里不同才发——没改就不发，避免「改个名字顺手把状态/负责人重写一遍」。
    status: "draft", owner_id: null as string | null });
  // D400：责任人候选只能来自项目成员表（口径同 functionalCaseDetail）。取不到就画空下拉
  // 并留 placeholder——拿用户列表填这枚下拉会选出非成员，后端一律 422。
  const [members, setMembers] = useState<MemberRow[]>([]);
  useEffect(() => {
    let dead = false;
    get<{ items: MemberRow[] }>("/projects/" + encodeURIComponent(pid) + "/members", { silent: true })
      .then((r) => { if (!dead) setMembers(r.items ?? []); })
      .catch(() => { if (!dead) setMembers([]); });
    return () => { dead = true; };
  }, [pid]);
  // D400：选择框里必须画得出**当前**责任人，哪怕他不在成员表里。这不是装饰：管理员在
  // 别人项目里建的接口，owner 默认就是那位管理员（创建人 fallback，后端不查成员资格），
  // 而 /members 要 ensure_member，拿不到他。缺了这一项，antd 会把裸 UUID 画进选择框——
  // 用户看到「责任人 = 3f2a1c90」，既不知道这格已经有值，也认不出那是谁。
  // 名字用后端 join 回来的 owner_name；它为 null 就是账号真查不到，照实说，不画空名字。
  const ownerOptions = useMemo(() => {
    const opts = members.map((m) => ({ value: m.user_id, label: m.name ?? m.account ?? m.user_id }));
    const cur = form.owner_id;
    if (cur && !opts.some((o) => o.value === cur)) {
      const named = editing && editing !== "new" ? editing.owner_name : null;
      opts.push({ value: cur, label: named ?? "已删除 " + cur.slice(0, 8) });
    }
    return opts;
  }, [members, form.owner_id, editing]);
  // D295：版本下拉候选（一份共用，见 shared/versionOptions；取不到 = 下拉不出现，不影响建接口）
  const versionOpts = useVersionOptionsFetch(pid);
  const [saving, setSaving] = useState(false);
  const [debugging, setDebugging] = useState(false);
  const [result, setResult] = useState<DebugResult | null>(null);
  const editorDebugAbortRef = useRef<AbortController | null>(null);
  const [saveSyncOpen, setSaveSyncOpen] = useState(false);
  const [saveSyncVersion, setSaveSyncVersion] = useState<string | null>(null);
  const [saveSyncCase, setSaveSyncCase] = useState(false);
  const [saveSyncMock, setSaveSyncMock] = useState(false);
  const [saveSyncRelations, setSaveSyncRelations] = useState(false);
  const [saveSyncBusy, setSaveSyncBusy] = useState(false);
  // D741：编辑页右列顶行的「变更记录」入口（MS 把流水挂在编辑页上，不只在详情里）。
  // 弹窗开着时切走 tab 就关掉：它读的是当前 editingDef，不能把 A 的流水留在 B 上。
  const [changesOpen, setChangesOpen] = useState(false);
  // D816：左栏宽度。初始值读上次拖到的位置；没拖过就是 MS 的 300 默认值。
  const [apiSideW, setApiSideW] = useState<number>(() => loadApiSideW());
  const apiSideWDragRef = useRef<{ x: number; w: number } | null>(null);
  const onApiSideDragStart = (down: ReactPointerEvent<HTMLDivElement>) => {
    if (down.button !== 0) return;
    down.preventDefault();
    apiSideWDragRef.current = { x: down.clientX, w: apiSideW };
    document.body.classList.add("tp-api-side-dragging");
    const move = (ev: PointerEvent) => {
      const start = apiSideWDragRef.current;
      if (!start) return;
      const w = clampApiSideW(start.w + ev.clientX - start.x);
      setApiSideW(w);
      try { localStorage.setItem(API_SIDE_W_KEY, String(w)); } catch { /* 配额/隐私模式：只丢偏好 */ }
    };
    const up = () => {
      apiSideWDragRef.current = null;
      document.body.classList.remove("tp-api-side-dragging");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  // 双击把左栏拖回默认 300，并删掉偏好键（「没设过」与「设成默认值」同口径）。
  const onApiSideReset = () => {
    setApiSideW(API_SIDE_W_DEFAULT);
    try { localStorage.removeItem(API_SIDE_W_KEY); } catch { /* 同上 */ }
  };
  useEffect(() => () => { document.body.classList.remove("tp-api-side-dragging"); }, []);
  const [rowRunning, setRowRunning] = useState<string | null>(null);
  const [detail, setDetail] = useState<ApiDef | null>(null);
  // 彻底删除（§11.4.18）：不可逆，必须手输接口名才放行
  const [purge, setPurge] = useState<{ id: string; name: string } | null>(null);
  const [purgeName, setPurgeName] = useState("");
  const [purging, setPurging] = useState(false);
  // 导入向导（1E T4，§11.4.6）：完成/关闭后 onImported 走一次 load()
  const [importOpen, setImportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  // 行勾选（1E T5 补完）：只有选中行才会以 definition_ids 传进 /api-export；
  // 每次 load 清空——列表变了还留着旧勾选就是骗人。
  const [selected, setSelected] = useState<string[]>([]);
  // D398：表头「选择所有数据 / 选择可见数据」（与场景页 D291 同口径）。
  // 筛选指纹判定是否换了筛选——变了就退出全选模式，不拿旧条件的 id 批量改新结果集。
  const [selAll, setSelAll] = useState(false);
  const [selAllBusy, setSelAllBusy] = useState(false);
  const selAllRef = useRef(false);
  const selAllSigRef = useRef("");

  // D341/A18（§137.2 裁定）：站内「文档」视图。一个只读抽屉：页码分页拉 /api-definitions/doc-page，
  // 每条画成可折叠卡片（复用 ApiDocBody 的形状——method+path+request JSON），不新增模型、
  // 不做服务端 HTML 导出（那是 api_doc 分享链接的活）。抽屉内 current/size 独立于列表页
  // （两套「我在第几页」的真相各住各的）；抽屉只认非回收的可见定义（后端 doc-page 已把回收行/
  // 别人私有行挡在谓词外）。模块子树由列表页已选的 moduleId 现算（subtreeIds 同法）带上线，
  // 所以「文档」和列表看到的是同一棵子树，不另造第二份模块筛选真相。
  const [docRows, setDocRows] = useState<ApiDef[]>([]);
  const [docTotal, setDocTotal] = useState<number | null>(null);
  const [docCurrent, setDocCurrent] = useState(1);
  const [docSize, setDocSize] = useState(10);
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);

  // D47-a 高级搜索（§11.5.1）：条件由后端 filter_meta 定义可筛字段，前端不列字段名。
  // 打在 SQL 谓词上（与可见性谓词同一个 .where，AND 在一起）。D47-b 步4b 起关键词与
  // 模块子树也下推后端，三条筛选与回收站开关走同一个 patchFilters 写入口。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const hasAdv = !isFilterEmpty(advFilter);
  // D417：「这一屏是被筛空的」这件事只能有一个判据。它同时决定空态的 variant 与空态里
  // 画哪枚主行动（被筛空 → 清除筛选；真没有 → 新建）。两处各写一遍三元早晚分叉——
  // 分叉的样子就是「嘴上说被筛了，手却递给你一枚新建」。回收站不参与：空回收站是「真没有」。
  // D732：默认的 HTTP 是「默认视图」不是用户筛的条件——HTTP 下筛空仍算「还没有接口」，
  // 只有切到非 HTTP 协议或「全部协议」之外的其它轴才算被筛空（否则一进页就把新人按在清除筛选上）。
  const isFiltered = hasAdv || Boolean(kw.trim()) || Boolean(moduleId)
    || (filterProtocol !== null && filterProtocol !== "http");
  // 任一筛选（模块/已提交关键词/高级搜索/回收站开关）变化必回第 1 页：停在第 7 页改筛选，
  // 落的是新条件下无关的切片甚至空页（runs.tsx:84 同款 hazard，listPagination.tsx 注释③）。
  // 四类筛选只有 patchFilters 这一个写入口，回页钉在唯一入口处——各自 setState 漏接一个 reset 没人拦得住。
  // D617：首页「接口定义数」格的下钻入口（shared/homeDrilldown 写端拼 ?drill=api_def）。
  // 只认 drill=api_def 这一个值，别的一律当没带。D732 起 drill 入口的协议轴为 null（全部协议），
  // 与首页 definitions 计数的全协议口径一致；?protocol= 仍优先（下次点协议下钻带 HTTP 时按 HTTP 筛）。
  const drillDef = sp.get("drill") === "api_def";
  const patchFilters = useCallback((p: {
    moduleId?: string | null; kw?: string; tag?: string; advFilter?: FilterDoc; inRecycled?: boolean;
    followedOnly?: boolean; protocol?: string | null;
  }): void => {
    if ("moduleId" in p) setModuleId(p.moduleId!);
    if ("kw" in p) setKw(p.kw!);
    if ("tag" in p) setTagKw(p.tag!);
    if ("advFilter" in p) setAdvFilter(p.advFilter!);
    if ("inRecycled" in p) setInRecycled(p.inRecycled!);
    if ("followedOnly" in p) setFollowedOnly(p.followedOnly!);
    if ("protocol" in p) {
      setFilterProtocol(p.protocol!);
      // D513：协议轴写回 URL（replace 不堆历史）——刷新/分享后仍停在同一协议档。
      setSp((prev) => {
        const n = new URLSearchParams(prev);
        if (p.protocol) n.set("protocol", p.protocol);
        else n.delete("protocol");
        return n;
      }, { replace: true });
    }
    setCurrent(1);
  }, [setSp]);
  // 五个快捷筛选（关键词/标签/版本/环境/我关注的）合计约 900px，与三件套同一行必然折成
  // 两行以上——接口页是 1440 视口里最明显的三行工具栏（业主 2026-12-02 截图）。
  // 收进「筛选」层后工具栏恒定一行，生效条数显示在按钮上。
  // D1342：顶栏 bind 后自动落的「最新版」不是用户拉的筛选，不能算进「高级搜索 · N」
  // （与 scenes.tsx / functionalCases.tsx 同一口径：store 的 autoApplied 只在 applyDefault 时为 true）。
  const autoVersion = useGlobalVersion((s) => s.autoApplied);
  const userVersion = !!versionFilter && !autoVersion;
  const quickActive = [!!kw, !!tagKw, userVersion, !!envId, followedOnly].filter(Boolean).length;
  const resetQuick = (): void => {
    setQText(""); setTagText("");
    setGvVersion(null); setEnvId(null);
    patchFilters({ kw: "", tag: "", followedOnly: false });
  };
  // id/enum 字段的候选来自页面已经拿得到的数据：方法词表用 src/api/req.ts 的 METHODS
  // （编辑器下拉同一个来源，不在这里另列一份），模块候选用已经拉在手里的模块树。
  const filterValueOptions = useMemo<Record<string, Option[]>>(() => ({
    method: METHODS.map((m) => ({ value: m, label: m })),
    // status 只有 draft/complete：回收与否是 recycled 开关，不是这一列的取值，
    // 把 recycled 摆进候选会让人筛出一个恒空集
    status: [{ value: "draft", label: "草稿" }, { value: "complete", label: "完整" }],
    module_id: flatten(tree),
  }), [tree]);

  // 导出备份（1E T5 补完）：ids 传了 → 只导这几条（批量条 [导出选中]）；不传 → 后端全量口径
  // （顶栏 [全量导出]）。两个入口各自如实命名，绝不让「勾了 3 条点导出」悄悄变全量（§13 纪律 1）。
  // blob 落盘复用 ImportWizard 的 downloadBlob（与「下载错误报告」同一手法，不复制第二份）。
  async function exportDefs(ids: string[] | null): Promise<void> {
    setExporting(true);
    try {
      const out = await post<{ openapi: Record<string, unknown>; exported: number; notes: string[] }>(
        "/api-export", {
          project_id: pid,
          // 选中导出才带 ids（缺省键 = 后端「全量 = 项目内全部非回收」语义，见 ApiExportIn）
          ...(ids ? { definition_ids: ids } : {}),
        });
      downloadBlob(new Blob([JSON.stringify(out.openapi, null, 2)], { type: "application/json" }),
        "testpilot-api-export.json");
      if (out.notes.length > 0) message.warning("导出 " + out.exported + " 条，另有 " + out.notes.length + " 条说明：\n" + out.notes.join("\n"));
      else message.success("已导出 " + out.exported + " 条（OpenAPI3，可被导入向导吃回）");
    } catch { /* toast 在 client */ } finally { setExporting(false); }
  }

  // 接口 JMX 导出（P1⑤）：与 exportDefs 同口径（选中带 ids / 全量不带），但产出 JMeter JMX 文本，
  // 落盘成 .jmx。notes 如实报（非 HTTP/草稿未导出、form-data/bearer/regex 降级），不谎称无损。
  async function exportJmx(ids: string[] | null): Promise<void> {
    setExporting(true);
    try {
      const out = await post<{ jmx: string; exported: number; notes: string[] }>(
        "/api-jmx-export", {
          project_id: pid,
          ...(ids ? { definition_ids: ids } : {}),
        });
      downloadBlob(new Blob([out.jmx], { type: "application/xml" }), "testpilot-api-export.jmx");
      if (out.notes.length > 0) message.warning("导出 " + out.exported + " 条 JMX，另有 " + out.notes.length + " 条说明：\n" + out.notes.join("\n"));
      else message.success("已导出 " + out.exported + " 条（JMeter JMX，可被 JMeter 导入向导吃回）");
    } catch { /* toast 在 client */ } finally { setExporting(false); }
  }

  // Ctrl+K 直达（T22）：#/api?def=<id>[&tab=case][&case=<用例>] 打开对应详情抽屉。
  // 一次深链的意图收进**一枚** deepIntent（defId + tab + case）：抽屉开哪、落哪个页签、
  // 用例列表定位哪条，三件事必须来自同一次进入，不能各自读活着的 sp（用户开着抽屉时
  // 地址栏没动，但 sp 会被后来的导航换掉，读到旧意图=把用户后来的操作算成深链的指示）。
  // D47-b 步4b：列表改成页码模式后「第一页没有 ≠ 没有这条」——旧代码只认已加载行、
  // 翻页前 miss 只能装没看见；现在 miss 走**恰好一次** GET /api-definitions/{id}
  // （按 id 取回的形状与列表行同为 ApiDefOut），取到就开抽屉；取不到不编行，
  // 老实弹后端原话（client 非 silent 自弹）后翻篇。firstLoaded 保证「首帧列表已落地」
  // 之后才消费（含失败落地：列表都没取到时按 id 再试一次同样诚实）。
  // D296：URL 只做进场口径（版本视图页的「查看」带 ?version_id= 跳过来）
  useEffect(() => {
    const v = sp.get("version_id");
    if (v) setGvVersion(v);
  }, [sp, setGvVersion]);
  // D513/D732：协议筛选进 URL（?protocol=）——刷新/分享/回退都还原协议轴。初值由
  // filterProtocol 的 initializer 读（首屏只发一次请求）；这里只做后续 sp 变化的同步：
  // 带 protocol 参数就按它回显（大小写归一，?protocol=HTTP 来自首页协议下钻）。
  // 没有 protocol 参数时**不回灌 HTTP**：用户选「全部协议」时 patchFilters 已把 state 置 null
  // 并删掉参数，回灌会把「全部协议」当场打回默认 HTTP。
  useEffect(() => {
    const p = sp.get("protocol");
    if (p) setFilterProtocol(p.toLowerCase());
  }, [sp]);
  const deepRef = useRef<{ consumed: boolean; target: string | null }>({ consumed: false, target: null });
  const [firstLoaded, setFirstLoaded] = useState(false);
  type DetailTab = "def" | "case" | "refs" | "mock" | "changes" | "versions";
  const [deepIntent, setDeepIntent] = useState<{ defId: string; tab: DetailTab | null; caseId: string | null }>(
    { defId: "", tab: null, caseId: null });

  // 模块子树集合要从**已到手**的树里算（subtreeIds 是纯内存 DFS）。load 自己也写 tree，
  // 把 tree 放进 load 依赖就是 D127 记过的回路（响应→新 tree→load 换身份→effect 重跑）；
  // 树与列表在同一次点击里必然先后落地（首帧取回树才可能点到节点），用 ref 镜像即可。
  const treeRef = useRef<{ tree: ModNode[]; recycled: ModNode[] }>({ tree: [], recycled: [] });

  /** 取数轴：回收站 / 协议 / 关键词 / 标签 / 版本 / 关注 / 模块 / 高级条件 / 页码。 */
  type ApiQuery = {
    pid: string;
    inRecycled: boolean;
    protocol: string | null;
    kw: string;
    tagKw: string;
    moduleId: string | null;
    versionFilter: string | undefined;
    followedOnly: boolean;
    filter: FilterDoc;
    current: number;
    pageSize: number;
  };

  // 取数交给 shared/useServerList（Batch 1，2026-12-08）：请求形状与 D47-b 步4b 逐字一致。
  // D617/D732：?drill=api_def 时预置一条高级条件 status = complete——首页「接口定义数」的口径是
  // 「非回收站的全部定义」（home_services.py 的同源红线）；该下钻的协议轴为 null（全协议），
  // 否则首页数字会被默认的 HTTP 筛截成一小撮。回收与否是页面开关不是属性
  // （API_LIST_FILTER 刻意不可筛），所以这里只钉 status，不动 inRecycled。
  const drillFilter = useMemo<FilterDoc>(() => drillDef
    ? { search_mode: "AND", conditions: [{ field: "status", operator: "=", value: "complete" }] }
    : emptyFilter(), [drillDef]);
  const query = useMemo<ApiQuery>(() => ({
    pid, inRecycled, protocol: filterProtocol, kw, tagKw, moduleId,
    versionFilter, followedOnly, filter: drillDef ? drillFilter : advFilter, current, pageSize,
  }), [pid, inRecycled, filterProtocol, kw, tagKw, moduleId, versionFilter,
    followedOnly, advFilter, drillDef, drillFilter, current, pageSize]);

  /** D398：列表条件的唯一组装点——列表取数与「选择所有数据」的翻页拉取共用。
   *  axes 由调用方给（列表取数传自己的 query 快照，全选翻页传当前 state 的同构对象）。
   *  页码模式（D47-b）：current 一上线就是「这页要第几页」的唯一口径，
   *  请求永不带 cursor——current+cursor 同传后端直接 400，一页两把尺子正是被禁的那件事。 */
  const buildListQuery = useCallback((sizeArg: number, currentArg: number, axes: ApiQuery): string => {
    const q = new URLSearchParams({ project_id: axes.pid, size: String(sizeArg), current: String(currentArg) });
    if (axes.inRecycled) q.set("recycled", "true");
    // D399/D732：协议筛选（null = 全部协议，参数不上线）。默认视图 filterProtocol="http"，
    // 所以列表请求默认带 protocol=http（后端 protocol 只有 truthy 才过滤，不传即全协议）。
    if (axes.protocol) q.set("protocol", axes.protocol);
    if (axes.kw.trim()) q.set("keyword", axes.kw.trim()); // 空/纯空白 = 不过滤，参数整个不上线
    // D286：标签精确筛选（后端 FIND_IN_SET；与关键字的包含搜索并存）
    if (axes.tagKw.trim()) q.set("tag", axes.tagKw.trim());
    // D296：按版本筛（undefined = 全部版本，参数不上线）
    if (axes.versionFilter) q.set("version_id", axes.versionFilter);
    // D333：只看我关注的（false = 参数不上线，与 keyword 空值同法）
    if (axes.followedOnly) q.set("followed_by_me", "true");
    if (axes.moduleId) {
      // 子树 = 选中节点 + 全部子孙，与步4a 的子树徽标配套（subtreeIds 的注释记着这笔账）；
      // 树里查不到该节点时不拼 module_ids——与本地过滤时代的「找不到当不过滤」同款语义。
      const sub = subtreeIds(axes.inRecycled ? treeRef.current.recycled : treeRef.current.tree, axes.moduleId);
      if (sub) for (const id of sub) q.append("module_ids", id); // 重复键（后端 list[str] 的收法）
    }
    // 空筛选不拼参数（filterQuery 内建）：留一条 `filter=` 在 URL 上是骗人的参数
    return "/api-definitions?" + q.toString() + filterQuery(axes.filter);
  }, []);
  /** 筛选指纹：全选只对「按下全选时的那套条件」负责；一切筛选变化都退出。 */
  const filterSig = JSON.stringify([pid, inRecycled, kw, tagKw, moduleId, versionFilter, followedOnly,
    filterProtocol, drillDef, isFilterEmpty(advFilter) ? null : advFilter]);

  // D398：换筛选 = 换集合，退出全选模式并清空；同筛选下翻页保留跨页全量。
  // 从旧 load 里搬出来单独成 effect：它只依赖筛选指纹，不该跟取数成败绑定。
  useEffect(() => {
    if (selAllRef.current && selAllSigRef.current !== filterSig) {
      selAllRef.current = false;
      setSelAll(false);
      setSelected([]);
    }
  }, [filterSig]);

  const fetchPage = useCallback(async (q: ApiQuery) => {
    const [t, d] = await Promise.all([
      get<{ tree: ModNode[]; recycled: ModNode[] }>(
        "/api-modules?project_id=" + encodeURIComponent(q.pid) + "&include_recycled=true"
          + (q.protocol ? "&protocol=" + encodeURIComponent(q.protocol) : ""),
        { silent: true }),
      get<Page<ApiDef>>(buildListQuery(q.pageSize, q.current, q), { silent: true }),
    ]);
    return {
      items: d.items,
      // total 只从响应来，永不由 items.length 客户端现攒；缺键 → null → ListPager 整块不渲染。
      total: d.total ?? null,
      side: { tree: t.tree, recycled: t.recycled },
    };
  }, [buildListQuery]);

  const { rows: defs, total, loading, error: loadError, reload, setRows: setDefs } = useServerList({
    query,
    load: fetchPage,
    // 失败也置 firstLoaded：旧 load 的 finally 两条路径都置它，深链 effect 靠这枚闩等到首帧落地。
    errorText: (e) => {
      setFirstLoaded(true);
      // D-4：403 与真失败是两句话，不许互换（CaseList.tsx:1045-1051 同型分法）。
      // 每条失败路径都重写 loadDenied：500 之后再来 403（换项目/掉成员资格）或反过来，
      // Alert 标题都必须跟着**最近一次**失败走，不能停在上一句结论上。
      const denied = e instanceof ApiErr && e.status === 403;
      setLoadDenied(denied);
      if (denied) {
        // 403 的两条来路（非成员 / 缺 api:def:read）前端分不出细节，按两者并列说
        // （CaseList.tsx:235-237 同判）。刻意不吃 e.message：后端那句「没有权限」
        // 不含「刷新不会改变结论」这半句，而它才是「别再按 F5」的信息量所在。
        return "你已不是本项目成员或没有读取接口列表的权限，刷新不会改变结论";
      }
      return e instanceof ApiErr ? e.message : "接口列表加载失败";
    },
    onLoaded: (q, payload) => {
      setTree(payload.side!.tree); setRecycledTree(payload.side!.recycled);
      treeRef.current = { tree: payload.side!.tree, recycled: payload.side!.recycled };
      // D180：模板与模块树选择在成功路径追平点击——行、树、模板同一批提交；失败路径不碰。
      setShownRecycled(q.inRecycled);
      // D232/D398：普通勾选只对眼前这批行负责；全选模式是显式例外（翻页保留）
      if (!selAllRef.current) setSelected([]);
      // 每次成功自增：徽标/用例规模两个 effect 靠它重跑（ids 不变时也要刷新）。
      setSeq((n) => n + 1);
      setFirstLoaded(true);
    },
  });

  // ── 拖拽排序（2026-12-11）：把 fromId 挪到 toId 的位置，整批提交（只传本次可见的行）──
  async function moveTo(fromId: string, toId: string): Promise<void> {
    const ids = defs.map((r) => r.id);
    const from = ids.indexOf(fromId);
    const to = ids.indexOf(toId);
    if (from < 0 || to < 0 || from === to) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    try {
      await post<{ updated: number }>("/api-definitions/sort", { project_id: pid, ids });
      await reload(); // 以服务端返回的权威序重画
      message.success("顺序已保存");
    } catch { /* toast 已在 client 弹 */ }
  }

  useEffect(() => {
    const target = sp.get("def");
    // 【锁按 target 记，不按「消费过一次」记】多页签壳按 pathname 复用 pane
    // （`layout/shellTabsStore.ts` 的 rememberPane），所以 `/api` 这一页在整轮会话里
    // 一直挂载：旧的无条件 latch 让**第二条** `?def=` 深链彻底没反应 —— 用户已经开着
    // 接口管理，再从「接口用例」点「打开用例」，抽屉根本不开。L-4 的「落地即定位」
    // 在这条最常见的路上会静默失效，所以把锁改成认 target：换目标就重新消费一次，
    // 同一个 target 仍只认一次（手动关掉抽屉不会被查询串复活，原意不变）。
    if (deepRef.current.consumed && deepRef.current.target === target) return;
    if (!target || !firstLoaded) return;
    deepRef.current = { consumed: true, target };
    // 进场意图在消费这一刻**一次**抓齐（tab 与 case 都只认带来那次的值）：
    // sp 是活的，抽屉开着时再读它就会把用户后来的操作算成深链的指示。
    const settle = (): void => {
      const tab = sp.get("tab");
      setDeepIntent({ defId: target, tab: tab as DetailTab | null,
        caseId: tab === "case" ? sp.get("case") : null });
    };
    const hit = defs.find((d) => d.id === target);
    if (hit) {
      setDetail(hit);
      settle();
      return;
    }
    void (async () => {
      try {
        const d = await get<ApiDef>("/api-definitions/" + encodeURIComponent(target)
          + "?project_id=" + encodeURIComponent(pid));
        setDetail(d);
        settle();
      } catch { /* client 已把后端原话 toast 出去；没有行就是没有行，绝不塞一条编的进抽屉 */ }
    })();
    // defs 进依赖只为让命中判断看到已落地行；锁记 target，同一条深链此后直接 return
  }, [sp, firstLoaded, defs, pid]);

  // ── D398：表头全选范围（复刻 MS「选择所有数据 / 选择可见数据」）───────────────
  /** 只选当前页（MS 的「选择可见数据」） */
  function pickVisible(on: boolean): void {
    selAllRef.current = false;
    setSelAll(false);
    setSelected(on ? defs.map((r) => r.id) : []);
  }
  async function selectAllData(): Promise<void> {
    setSelAllBusy(true);
    try {
      const { ids, truncated } = await fetchAllIds(
        async (cur) => {
          const page = await get<Page<ApiDef>>(buildListQuery(200, cur, query), { silent: true });
          return { items: page.items, total: page.total ?? null };
        },
        (r) => r.id,
      );
      selAllRef.current = true;
      selAllSigRef.current = filterSig;
      setSelAll(true);
      setSelected(ids);
      if (truncated) message.warning("一次最多全选 " + MAX_SELECT_ALL + " 条，请先用筛选缩小范围");
      else message.success("已选择当前筛选下的 " + ids.length + " 个接口");
    } catch {
      message.error("全选失败：没有取完当前筛选下的接口，请重试");
    } finally {
      setSelAllBusy(false);
    }
  }
  /** 批量动作成功后清空选择并退出全选模式 */
  function clearSel(): void {
    selAllRef.current = false;
    setSelAll(false);
    setSelected([]);
  }
  // D341/A18：站内「文档」视图的取数。页码 current/size 是抽屉内的真相（与列表页那套
  // 各住各的）；模块子树在**打开抽屉那一刻**现算（读 treeRef，与列表 load 同一把 DFS 树，
  // 不另存一份模块筛选真相），带 moduleId 上线。只在抽屉打开时拉；失败摊开说（docError），
  // 绝不让「没取到」冒充「文档是空的」。
  const loadDoc = useCallback(async () => {
    setDocLoading(true);
    setDocError(null);
    try {
      const q = new URLSearchParams({ project_id: pid, size: String(docSize), current: String(docCurrent) });
      if (moduleId) {
        const sub = subtreeIds(treeRef.current.tree, moduleId);
        if (sub) for (const id of sub) q.append("module_ids", id);
      }
      const r = await get<Page<ApiDef>>("/api-definitions/doc-page?" + q.toString(), { silent: true });
      setDocRows(r.items);
      setDocTotal(r.total ?? null);
    } catch (e) {
      setDocRows([]);
      setDocTotal(null);
      setDocError(e instanceof ApiErr ? e.message : "接口文档加载失败");
    } finally { setDocLoading(false); }
  }, [pid, docSize, docCurrent, moduleId, treeRef]);

  // D731：文档不再是抽屉，是列表 tab 里的第三枚分段（API / CASE / 文档）。
  useEffect(() => { if (apiView === "doc") void loadDoc(); }, [apiView, loadDoc]);

  // D47-b 步4b：旧「子树 + 关键词过滤都在本地」的 visible useMemo 已整块删除——
  // 子树（module_ids 重复键）与关键词（keyword=）都下推到 SQL（步4a 落地、步4b 前端接线），
  // 表里画的就是服务端筛后的当前页；1A 时代「数百级本地过滤、服务端检索留给 1B」的前提
  // 随页码分页一并作废（后端已支持，没有 1B 要留了）。

  // 行徽标：逐行懒加载最近一次运行。D-1 把「一行一等」的串行 for 改成片内并发：
  // 一页 100 行串行时，弱网下每行 200ms 也要 20 秒才见齐；片内 Promise.all 后是 10 波。
  const visibleIds = useMemo(() => defs.map((d) => d.id).join(","), [defs]);
  // pending 在渲染期派生：当前这批行还没有任何「完整跑完」的批次覆盖时，徽标格画
  // 「正在取最近结果」而不是「未运行」。派生（而不是在 effect 里 setState）是关键：
  // effect 在绘制之后才跑，state 版会让行落地的第一帧闪一遍「未运行」再改口。
  const badgesPending = badgeDoneIds !== visibleIds;
  useEffect(() => {
    const ids = visibleIds ? visibleIds.split(",") : [];
    // 空行直接回：badgeDoneIds 保持原样（多半还是 null），行回来时 pending 依旧成立。
    if (!ids.length) return;
    let cancelled = false;
    // badges 不清——旧值在新一轮落库前继续显示（陈旧好过空白），pending 只画给
    // 还没有值的行（BadgeCell 的 !b && pending）。
    void (async () => {
      // RUN_BADGE_CHUNK=10 的依据（前端此前没有取数分片惯例可抄，容量锚点如下）：
      // · 本页 size 档位 5/10/20/50（ListPager），最坏 50 行 = 5 波，弱网总时长可控；
      // · 浏览器对同域并发连接有限（HTTP/1.1 约 6，HTTP/2 复用但网关侧仍有流控），
      //   一次摊 100 个 GET 会把这些轻量请求和用户的其它交互请求挤在同一队列里；
      // · 仓内相邻锚点：批量摘要端点单次 ≤200 id、后端 SQL IN 每片 300、全选硬闸 500
      //   ——都是「单请求装很多」的口径，这里相反（每请求很轻、请求数多），取更小的 10
      //   换「波次延迟 × 行数」与「瞬时并发」的平衡点，也留足余量不被代理层限流。
      for (let i = 0; i < ids.length; i += RUN_BADGE_CHUNK) {
        if (cancelled) return;
        const chunk = ids.slice(i, i + RUN_BADGE_CHUNK);
        // 片内并发、片间串行：任一行的失败只落那一行的 unknown（Promise.all 换
        // allSettled 语义的手写等价——单个 catch 就地吃掉，不带崩同片兄弟行）。
        await Promise.all(chunk.map(async (id) => {
          try {
            const r = await get<Page<RunRow>>("/runs?project_id=" + encodeURIComponent(pid)
              + "&subject_id=" + encodeURIComponent(id) + "&size=1", { silent: true });
            if (cancelled) return;
            const last = r.items[0];
            // env_name/created_at 必须带进 Badge：hover 的「时间+环境」（蓝图 :1376，D80）
            // 就靠这两个字段，此前拉回来了却在这里被扔掉。
            setBadges((prev) => ({ ...prev, [id]: last
              ? { status: last.status, code: last.status_code, elapsed: last.elapsed_ms, trigger: last.trigger,
                  at: last.created_at ?? null, env: last.env_name ?? null }
              : { status: "none", code: null, elapsed: null, trigger: "", at: null, env: null } }));
          } catch {
            if (cancelled) return;
            // 拉取失败必须落成可渲染的 unknown 态：silent:true 下这里没有 toast，
            // 留空（badges[id] 缺席）会让 BadgeCell 把「没取到」画成肯定的「未运行」。
            // unknown 是「收尾仍无值」的终态：请求已经失败、不会再有值回来，才许从
            // pending 换成它（三态互斥：pending → unknown/真值，不许 pending 与 unknown 同帧）。
            setBadges((prev) => ({ ...prev, [id]: { status: "unknown", code: null,
              elapsed: null, trigger: "", at: null, env: null } }));
          }
        }));
      }
      // 整批收尾（单行失败已在各自 catch 里落 unknown，不算中断）：标记这串 ids 已覆盖，
      // pending 随之熄灭——「收尾仍无值才落 unknown」与 pending 互斥收口。
      if (!cancelled) setBadgeDoneIds(visibleIds);
    })();
    return () => { cancelled = true; };
  }, [visibleIds, pid, seq]);

  // D276：用例规模批量投影（依赖 visibleIds 串 + seq：翻页/刷新/筛选都会重算）。
  useEffect(() => {
    const ids = visibleIds ? visibleIds.split(",") : [];
    if (!ids.length) { setCaseSummary({}); setCaseSummaryErr(false); return; }
    let cancelled = false;
    setCaseSummaryErr(false);
    void (async () => {
      try {
        const out = await post<{ items: ApiDefCaseSummary[]; total: number }>(
          "/api-def-case-summary-batch",
          { project_id: pid, definition_ids: ids },
          { silent: true },
        );
        if (cancelled) return;
        setCaseSummary(Object.fromEntries(out.items.map((x) => [x.definition_id, x])));
      } catch {
        if (cancelled) return;
        setCaseSummary({});
        setCaseSummaryErr(true);
      }
    })();
    return () => { cancelled = true; };
  }, [visibleIds, pid, seq]);

  const moduleName = useMemo(() => {
    const map = new Map<string, string>();
    const walk = (ns: ModNode[]) => ns.forEach((n) => { map.set(n.id, n.name); walk(n.children); });
    walk(tree); walk(recycledTree);
    return map;
  }, [tree, recycledTree]);

  // P0-6「未保存离开」拦截。判据只有一条（业主在任务简报里的裁定）：
  // **按下保存会发出去的东西，与打开抽屉那一刻那份是否不同**。
  //
  // 为什么比「要发出去的东西」而不是比「form 与初始 form」：save()（:859-935）本来就把
  // 这三段现算成请求体（protocol / form 各字段 / 清洗后的请求）。dirty 复用**同一段计算**
  // （都走下面的 editorFingerprint），于是「改没改」与「要发什么」物理上是同一份真相。
  // 另起一套快照比对 = 两份判据，早晚漂一边；同一个理由写在 ui/DrawerShell.tsx:45-49
  // （那里拒绝的是 dirty 之外的第二个开关，这里拒绝的是第二个判据）。
  //
  // 口径逐段：
  //  · request —— HTTP 取 save() 那句 `cleanRequest(fromDraft(draft))`（:888-890）。基线绕
  //    同样的圈（`cleanRequest(fromDraft(toDraft(库里的 request)))`），因为这一圈正是
  //    openEditor（:815）决定「进来时画面显示什么」的那条链：基线绕开它，一个字段没动的
  //    接口一进来就算脏。非 HTTP 比 rawReq 与 editing.request —— save() 对它们原样透传。
  //  · blankDraft 那一条（:885-887）照搬进比较项：HTTP 且 URL 空时 save() 发的是
  //    `request: null`，所以此时在请求编辑器里怎么改都不算脏（发出去的还是 null）。
  //  · status / owner_id 两格**只在编辑既有接口时摘出指纹**。摘的依据不是「不重要」，而是
  //    save() 对这两格发的是条件键（:923-926：与库里不同才发），且注释写明发出去后端可能
  //    再推导（状态跟着请求配置走）或直接 422（owner 非成员）——「会不会发出不同的东西」
  //    在这里答不准，就按不误拦的那一侧解释。新建路径两格都无条件参与（基线恒是 draft /
  //    未指派 = 那两个键都不发，动它就是动 payload）。
  //
  // 故意不算脏的三样，理由都是「按下保存不会让它变成一个不同的东西」：
  //  · 「调试」与它的结果 —— debugDraft（:937）只 post /api-debug，一个字节都不写库；
  //  · 抽屉里换的环境 envId —— 不在保存 payload 里，且与列表工具栏共用同一份 state
  //    （:1651 的注释写明它连调试按钮用的都是这一份），它是「下一次调试打到哪个环境」的
  //    视图开关，为它拦人=让产品体验给误拦买单；
  //  · 详情抽屉（:1829 那个 DrawerShell）不接 dirty —— 只读面，没有可丢的东西。
  //
  // 误拦一次的成本高于漏拦一次，所以口径宁松不紧：用户被没改过的抽屉拦一道，学会的是
  // 「这个确认框不用看」，下次真丢东西时他同样点放弃。这也是下面把基线**在 openEditor 里
  // 当场抓**而不是在渲染期重算的原因 —— 重算要把 newProtocol 的默认值规则（openEditor
  // 内 :820-822，依赖 filterProtocol 与协议候选）抄第二份，抄漏一格就是每次新建都误拦。
  // 抓快照天然与画面同刻就位：抽屉是 destroyOnHidden（:1645），而 openEditor 是所有编辑
  // state 的唯一初始化入口（全文 grep setForm/setDraft/setRawReq/setNewProtocol 只出现在
  // 这里与抽屉内各字段的 onChange，见 :1682 起）。
  function editorFingerprint(
    protocol: string, f: typeof form, requestPart: unknown, exemptOwnerStatus: boolean,
  ): string {
    // 共用一份字段表：摘除时整键不出现，两侧由本函数产出 ⇒ 键序天然一致
    const profile = {
      name: f.name, path: f.path, module_id: f.module_id,
      project_public: f.project_public, description: f.description,
      tags: f.tags, version_id: f.version_id,
    };
    return JSON.stringify(exemptOwnerStatus
      ? { protocol, form: profile, request: requestPart }
      : { protocol, form: { ...profile, status: f.status, owner_id: f.owner_id },
          request: requestPart });
  }

  // 打开抽屉那一刻的指纹（P0-6）。用 ref 而不是 state：它不参与渲染决策以外的任何事，
  // 而写它的那次调用（openEditor）本来就带着 setEditing —— 再来一个 state 只是多一次渲染，
  // 还会造出「editing 已换、基线还是旧的」这一帧可观察的空窗。
  const editorBaselineRef = useRef<string | null>(null);

  // 当前指纹 vs 进场指纹。刻意不用 useMemo：ref 进不了依赖表（用它是「看起来正确、
  // 实际靠 editing 恰好同批更新」的假正确），而这条计算与本页每次渲染**已经在做**的
  // varRefs(fromDraft(draft))（:1209）同量级，且 editing === null（抽屉没开）时第一行就返回。
  const editorDirty = (() => {
    if (editing === null || editorBaselineRef.current === null) return false;
    // 下面三行与 save()（:885-890）逐字同口径 —— 改那边记得改这里，两边算出来的必须是
    // 同一个东西，否则「dirty 说不脏、点保存却发得出东西」。
    const hasReqUrl = Boolean(String(draft.url ?? "").trim());
    const blankDraft = editorIsHttp && !hasReqUrl
      && !(editing !== "new" && editing?.request);
    const request = !editorIsHttp
      ? rawReq
      : blankDraft ? null : cleanRequest(fromDraft(draft));
    return editorFingerprint(editorProtocol, form, request, editing !== "new")
      !== editorBaselineRef.current;
  })();

  // D731：外层多标签页的现场存取。切走时把当前编辑器的整份 state 按 tab key 存进
  // snapshots，切回来原样恢复；活动 tab 的现场就是这份 state 本身，不重复存一份。
  function editorSnapshot(): EditorSnapshot | null {
    if (editing === null) return null;
    return { editing, draft, newProtocol, rawReq, form, editTab, result,
      baseline: editorBaselineRef.current, dirty: editorDirty };
  }
  function rememberEditor(): void {
    const snap = editorSnapshot();
    if (snap) snapshots.current.set(activeKeyRef.current, snap);
  }
  function restoreEditor(key: string): boolean {
    const snap = snapshots.current.get(key);
    if (!snap) return false;
    snapshots.current.delete(key);
    setEditing(snap.editing);
    setDraft(snap.draft);
    setNewProtocol(snap.newProtocol);
    setRawReq(snap.rawReq);
    setForm(snap.form);
    setEditTab(snap.editTab);
    setResult(snap.result);
    editorBaselineRef.current = snap.baseline;
    return true;
  }

  // D730/D731：整页编辑态不再套 DrawerShell，未保存离开的两条路（顶部 × / 关 tab 的确认框、
  // 刷新 / 关标签页的 beforeunload）在这里自己接上；口径与 DrawerShell 逐字同款——同一对
  // shell-leave-confirm-* 锚点、同一组文案。脏不脏不重算：活动 tab 用 editorDirty，后台
  // tab 用它存下的 dirty（同一份判据，只是存了一份）。
  const editorConfirmInFlight = useRef(false);
  const anyEditorDirty = (editing !== null && editorDirty)
    || Array.from(snapshots.current.values()).some((s) => s.dirty);
  useEffect(() => {
    if (!anyEditorDirty) return;
    const block = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", block);
    return () => window.removeEventListener("beforeunload", block);
  }, [anyEditorDirty]);

  function tabDirty(key: string): boolean {
    if (key === activeKeyRef.current) return editorDirty;
    return snapshots.current.get(key)?.dirty === true;
  }

  /** 切换外层 tab：先把当前编辑现场存回 snapshots，再把目标 tab 的现场拿出来。 */
  function switchToTab(key: string): void {
    if (key === activeKeyRef.current) return;
    setChangesOpen(false);
    rememberEditor();
    setActiveKey(key);
    if (key === "list") { setEditing(null); return; }
    if (!restoreEditor(key)) setEditing(null);
  }

  /** 真正把一个编辑 tab 关掉（已过确认）。关的是活动 tab 时按关前位置就近落：后一个 → 前一个 → 列表。 */
  function closeTabNow(key: string): void {
    const tabs = apiTabsRef.current;
    const idx = tabs.findIndex((t) => t.key === key);
    if (idx < 0 || tabs[idx].kind === "list") return;
    snapshots.current.delete(key);
    setApiTabs(tabs.filter((t) => t.key !== key));
    if (activeKeyRef.current !== key) return;
    const next = tabs[idx + 1] ?? tabs[idx - 1] ?? tabs[0];
    setActiveKey(next.key);
    if (next.kind === "list" || !restoreEditor(next.key)) setEditing(null);
  }

  /** 关 tab（点 × 或编辑态工具条上的关闭钮）。脏 tab 先问一句，口径同旧 DrawerShell。 */
  function closeTab(key: string): void {
    const target = apiTabsRef.current.find((t) => t.key === key);
    if (!target || target.kind === "list") return;
    if (!tabDirty(key)) { closeTabNow(key); return; }
    if (editorConfirmInFlight.current) return;
    editorConfirmInFlight.current = true;
    Modal.confirm({
      centered: true,
      title: "放弃未保存的修改？",
      content: "关闭后这次编辑不会保存，重新打开会回到上次保存的内容。",
      okText: "放弃修改",
      cancelText: "继续编辑",
      okButtonProps: { danger: true, "data-testid": "shell-leave-confirm-discard" } as never,
      cancelButtonProps: { "data-testid": "shell-leave-confirm-keep" } as never,
      onOk: () => { editorConfirmInFlight.current = false; closeTabNow(key); },
      onCancel: () => { editorConfirmInFlight.current = false; },
    });
  }

  function requestEditorClose(): void { closeTab(activeKeyRef.current); }

  /** 关掉全部编辑 tab，回到接口列表。有脏现场先问一句。 */
  function closeAllTabs(): void {
    if (!apiTabsRef.current.some((t) => t.kind === "edit")) return;
    const doClose = () => {
      snapshots.current.clear();
      setApiTabs((prev) => prev.filter((t) => t.kind === "list"));
      setActiveKey("list");
      setEditing(null);
      setChangesOpen(false);
      setResult(null);
    };
    const dirty = (editing !== null && editorDirty)
      || Array.from(snapshots.current.values()).some((s) => s.dirty);
    if (!dirty) { doClose(); return; }
    if (editorConfirmInFlight.current) return;
    editorConfirmInFlight.current = true;
    Modal.confirm({
      centered: true,
      title: "关闭全部标签页？",
      content: "其中还有未保存的修改，关闭后这些修改不会保存。",
      okText: "关闭全部",
      cancelText: "取消",
      okButtonProps: { danger: true, "data-testid": "api-tabs-close-all-discard" } as never,
      cancelButtonProps: { "data-testid": "api-tabs-close-all-keep" } as never,
      onOk: () => { editorConfirmInFlight.current = false; doClose(); },
      onCancel: () => { editorConfirmInFlight.current = false; },
    });
  }

  /** 编辑态入场的初始化：所有编辑 state 在这里灌值，基线指纹也在这一刻当场抓。 */
  function initEditor(target: ApiDef | "new"): void {
    setEditing(target);
    setChangesOpen(false);
    setResult(null);
    // 每次重新进场都从 API（请求定义）开始。
    setEditTab("api");
    if (target === "new") {
      setDraft(toDraft(null));
      // 新建默认沿用左侧协议筛选（若选的是已上线协议），否则 HTTP
      const preferred = filterProtocol
        && protocolOptions.items.some((x) => x.value === filterProtocol && x.enabled)
        ? filterProtocol : "http";
      setNewProtocol(preferred);
      setRawReq({});
      const base = { name: "", path: "", module_id: moduleId, project_public: true,
        description: "", tags: [] as string[], version_id: null as string | null,
        status: "draft", owner_id: null as string | null };
      setForm(base);
      // 基线里的 request 段：HTTP 新建此刻 URL 空 ⇒ save() 的 blankDraft 成立 ⇒ 发的是
      // null，所以指纹里也是 null；非 HTTP 的 save() 原样透传 rawReq ⇒ 就是刚灌的 {}。
      editorBaselineRef.current = editorFingerprint(
        preferred, base, preferred === "http" ? null : {}, false);
    } else {
      setDraft(toDraft(target.request));
      setNewProtocol(target.protocol ?? "http");
      setRawReq((target.request ?? {}) as Record<string, unknown>);
      const base = {
        name: target.name, path: target.path, module_id: target.module_id,
        project_public: target.project_public,
        description: target.description ?? "", tags: target.tags ?? [],
        version_id: target.version_id ?? null,
        // recycled 不进选择框（那是回收站服务的写位），画成「草稿」档，避免一开抽屉就把
        // 「回收站」摆成一个可选项；回收与否走行菜单的回收/恢复，不走这枚下拉。
        status: target.status === "recycled" ? "draft" : target.status,
        owner_id: target.owner_id ?? null,
      };
      setForm(base);
      const proto = target.protocol ?? "http";
      // 基线的 request 段绕**与画面同一条**的 to/from/clean 圈（见上方口径注释）：
      // 直接拿 target.request 比，会把「库里那串」与「画面显示的那份」之间任何规范化
      // 差别（缺省 method/timeout、两元组升级成四元…）当场算成脏。
      editorBaselineRef.current = editorFingerprint(
        proto, base,
        proto === "http" ? cleanRequest(fromDraft(toDraft(target.request))) : (target.request ?? {}),
        true);
    }
  }

  /**
   * 编辑态入场的**唯一**入口：点行 [编辑]、详情 [编辑]、工具栏 / + 菜单「新建接口」都走这里。
   * D731：既有编辑 tab（同 defId）复用、不重复开；没有就新开一枚。切走前把当前现场存好。
   */
  function openEditor(target: ApiDef | "new"): void {
    setChangesOpen(false);
    // D730：编辑是整页态。从详情点「编辑」进来时只读详情抽屉还开着，留着它就会盖在
    // 整页编辑器上；深链意图也随详情一起作废（与详情 onClose 同一口径）。
    if (detail !== null) {
      setDetail(null);
      setDeepIntent({ defId: "", tab: null, caseId: null });
    }
    rememberEditor();
    if (target !== "new") {
      const same = apiTabsRef.current.find((t) => t.kind === "edit" && t.defId === target.id);
      if (same) {
        setActiveKey(same.key);
        // 同 defId 复用：后台已有现场就原样恢复，否则（就是当前这枚）按最新库值重灌。
        if (!(same.key !== activeKeyRef.current && restoreEditor(same.key))) initEditor(target);
        return;
      }
    }
    const key = target === "new"
      ? "new-" + (++newTabSeq.current)
      : "edit-" + target.id;
    const title = target === "new" ? "新建接口" : "编辑接口-" + target.name;
    const tab: ApiOuterTab = { key, kind: "edit", title, defId: target === "new" ? "" : target.id };
    setApiTabs((prev) => [...prev, tab]);
    setActiveKey(key);
    initEditor(target);
  }
  /** 0127 P0-3：版本历史里「查看」某版本行——切到该定义行（不在当前列表时单独拉）。 */
  function inspectVersion(id: string): void {
    const hit = defs.find((d) => d.id === id);
    if (hit) { setDetail(hit); return; }
    void (async () => {
      try {
        const d = await get<ApiDef>("/api-definitions/" + encodeURIComponent(id)
          + "?project_id=" + encodeURIComponent(pid));
        setDetail(d);
      } catch { /* client 已 toast */ }
    })();
  }

  async function persistDefinition(): Promise<ApiDef | null> {
    const name = form.name.trim();
    const pathv = form.path.trim();
    if (!name) { message.warning("接口名必填"); return null; }
    if (editorIsHttp && !pathv) { message.warning("路径必填"); return null; }
    // 非 HTTP 协议的「身份」字段（主机/端口、地址、连接…）缺了就没法运行，先拦在这里：
    // 后端只会说「配置不合法」，说不出缺的是哪一格。
    if (!editorIsHttp && !protocolIdentity(editorProtocol, rawReq)) {
      message.warning(editorProtocol === "tcp" ? "主机与端口必填"
        : editorProtocol === "websocket" ? "地址必填（ws:// 或 wss://）"
        : editorProtocol === "ssh" ? "连接必填（环境「SSH 连接」里的 id）"
        : editorProtocol === "mqtt" ? "连接与主题必填（连接是环境「MQTT 连接」里的 id）"
        : editorProtocol === "amqp" ? "连接必填（环境「AMQP 连接」里的 id）"
        : "数据源必填");
      return null;
    }
    setSaving(true);
    try {
      const description = form.description.trim() ? form.description : null;
      // D400：HTTP 的「草稿」= 连请求 URL 都还没填。此时**整个 request 不发**：后端
      // RequestObject.url 是 min_length=1，把清洗后的空 URL 递过去只会换来一句
      // 「url：String should have at least 1 character」——用户先撞后端必填，才轮得到
      // 「路径必填」。空 URL 走无请求分支，库里才真存得出 request=null 的草稿（MS 新建页
      // 就是这个形状：先占个名，回头再补请求）。
      // 已有请求配置的接口不这么放过：把 URL 清空是坏输入，照旧交给后端拒。静默省略键
      // 会让用户看到「已保存」而旧请求原样躺着——那是更难看的一种骗人。
      const hasReqUrl = Boolean(String(draft.url ?? "").trim());
      const blankDraft = editorIsHttp && !hasReqUrl
        && !(editing !== "new" && editing?.request);
      const request = !editorIsHttp
        ? rawReq
        : blankDraft ? null : cleanRequest(fromDraft(draft)) as unknown as Record<string, unknown>;
      let saved: ApiDef | null = null;
      if (editing === "new") {
        saved = await post<ApiDef>("/api-definitions", {
          project_id: pid, name, protocol: editorProtocol,
          method: editorIsHttp ? String(request?.method ?? "GET") : "",
          path: editorIsHttp ? pathv : "",
          request,
          module_id: form.module_id, project_public: form.project_public,
          description, tags: form.tags,
          // D295：不选 = 交给后端取项目最新版本（不是"显式绑定 null"）
          ...(form.version_id ? { version_id: form.version_id } : {}),
          // D400：status 只在用户真的动过这枚下拉时才发（新建的起点恒是 draft，所以
          // 「与 draft 不同」就是「动过」）。不动 = 不发，由后端按「有没有请求配置」推导——
          // 前端替它写死 complete 会造出「完整但没请求」的假状态，写死 draft 又会让填好
          // 请求的新接口一进列表就亮黄点。两头都错，所以交给后端那一判据。
          ...(form.status !== "draft" ? { status: form.status } : {}),
          ...(form.owner_id ? { owner_id: form.owner_id } : {}),
        });
        message.success("接口已创建");
      } else if (editing) {
        const out = await patch<ApiDef>("/api-definitions/" + editing.id, {
          project_id: pid, name, protocol: editorProtocol,
          ...(editorIsHttp ? { path: pathv } : {}),
          ...(request !== null ? { request } : {}),
          module_id: form.module_id, version: editing.version,
          // D282：说明三态（本抽屉保存 = 用户眼前所见即所存），标签 [] 即清空
          description, description_set: true, tags: form.tags,
          // D295：版本三态——抽屉里的值就是用户看到的值（清空 = 解绑）
          version_id: form.version_id, version_set: true,
          // D400：状态与责任人**只在真的变了才发**。这不是省字节：
          // ① status 恒发会让「改个名字」把后端刚按请求推导出的状态再覆盖一遍（两边抢同一列）；
          // ② owner 恒发（owner_set=true）在原负责人是已删账号时会 422「不是本项目成员」——
          //    用户一个字没改却保存失败。没改就不发，后端那一列原样不动，两头的假象都没有。
          ...(form.status !== (editing.status === "recycled" ? "draft" : editing.status)
            ? { status: form.status } : {}),
          ...(form.owner_id !== (editing.owner_id ?? null)
            ? { owner_id: form.owner_id, owner_set: true } : {}),
        });
        message.success("已保存 v" + out.version);
        saved = out;
      } else {
        return null;
      }
      await reload();
      return saved;
    } catch { return null; } finally { setSaving(false); }
  }

  /** D731：保存成功后继留在当前编辑 tab，标题/defId 改成库里的新值，基线重压。 */
  function applySaved(out: ApiDef): void {
    setEditing(out);
    setDraft(toDraft(out.request));
    setNewProtocol(out.protocol ?? "http");
    setRawReq((out.request ?? {}) as Record<string, unknown>);
    const base = {
      name: out.name, path: out.path, module_id: out.module_id,
      project_public: out.project_public,
      description: out.description ?? "", tags: out.tags ?? [],
      version_id: out.version_id ?? null,
      status: out.status === "recycled" ? "draft" : out.status,
      owner_id: out.owner_id ?? null,
    };
    setForm(base);
    const proto = out.protocol ?? "http";
    editorBaselineRef.current = editorFingerprint(
      proto, base,
      proto === "http" ? cleanRequest(fromDraft(toDraft(out.request))) : (out.request ?? {}),
      true);
    const key = activeKeyRef.current;
    const title = "编辑接口-" + out.name;
    setApiTabs((prev) => prev.map((t) => (t.key === key && t.kind === "edit"
      ? { ...t, title, defId: out.id } : t)));
    snapshots.current.delete(key);
  }

  async function save(): Promise<void> {
    const out = await persistDefinition();
    if (out) applySaved(out);
  }

  /** D529：调试结果下的「更新接口」——把眼前这份定义写回它自己那一行。
   *  persistDefinition 成功已 toast「已保存 v{n}」并 reload，后端 _out(produced=True) 的
   *  回执带完整 request（api_test/services.py:281），所以拿回执重走 openEditor 把基线重压到
   *  新库值上：不重压，库里已经新了而抽屉还挂着「未保存的修改」，那是比少一个按钮更坏的骗人。
   *  keepResult=true 保住这份响应（openEditor 默认会 setResult(null)）。 */
  async function updateFromDebug(): Promise<void> {
    if (!canUpdate || !editing || editing === "new") return;
    const saved = await persistDefinition();
    // D731：不新开 tab、不动页签与调试结果，只把这份 tab 的标题与基线换到新库值上。
    if (saved) applySaved(saved);
  }

  /** D529：调试结果下的「另存为接口」——把眼前这份定义存成**新**接口，不动当前编辑态与基线
   *  （创建的是兄弟接口，压基线会把未保存的改动静默洗平）。校验与请求清洗与 persistDefinition
   *  逐字同口径：改那边记得改这里，两边必须拦住同样的坏输入。
   *  同名不改也能另存：后端按（项目, 版本）判重名，撞了 409「接口名已存在」由 client 原话
   *  toast——不在前端预检（两处各判一份重名规则，改天一侧变了就是两个答案）。 */
  async function saveAsFromDebug(): Promise<void> {
    if (!canCreate) return;
    const name = form.name.trim();
    const pathv = form.path.trim();
    if (!name) { message.warning("接口名必填"); return; }
    if (editorIsHttp && !pathv) { message.warning("路径必填"); return; }
    if (!editorIsHttp && !protocolIdentity(editorProtocol, rawReq)) {
      message.warning(editorProtocol === "tcp" ? "主机与端口必填"
        : editorProtocol === "websocket" ? "地址必填（ws:// 或 wss://）"
        : editorProtocol === "ssh" ? "连接必填（环境「SSH 连接」里的 id）"
        : editorProtocol === "mqtt" ? "连接与主题必填（连接是环境「MQTT 连接」里的 id）"
        : editorProtocol === "amqp" ? "连接必填（环境「AMQP 连接」里的 id）"
        : "数据源必填");
      return;
    }
    setSaving(true);
    try {
      const description = form.description.trim() ? form.description : null;
      // 与 persistDefinition 的 blankDraft 判据同一条：HTTP 且 URL 空 = 草稿，整个 request
      // 不发（后端 url 是 min_length=1）；但库里已有请求的接口清空 URL 是坏输入，照旧发出去让后端拒。
      const hasReqUrl = Boolean(String(draft.url ?? "").trim());
      const blankDraft = editorIsHttp && !hasReqUrl
        && !(editing !== "new" && editing?.request);
      const request = !editorIsHttp
        ? rawReq
        : blankDraft ? null : cleanRequest(fromDraft(draft)) as unknown as Record<string, unknown>;
      await post<ApiDef>("/api-definitions", {
        project_id: pid, name, protocol: editorProtocol,
        method: editorIsHttp ? String(request?.method ?? "GET") : "",
        path: editorIsHttp ? pathv : "",
        request,
        module_id: form.module_id, project_public: form.project_public,
        description, tags: form.tags,
        ...(form.version_id ? { version_id: form.version_id } : {}),
        ...(form.status !== "draft" ? { status: form.status } : {}),
        ...(form.owner_id ? { owner_id: form.owner_id } : {}),
      });
      message.success("接口已创建");
      await reload();
    } catch { /* client 已 toast（重名 409 原话） */ }
    finally { setSaving(false); }
  }

  /** 0127 P0-3：保存并同步 CASE / MOCK / 依赖关系到目标版本（create-version）。 */
  async function saveAndSync(): Promise<void> {
    if (!saveSyncVersion) { message.warning("请选择目标版本"); return; }
    setSaveSyncBusy(true);
    try {
      const out = await persistDefinition();
      if (!out) return;
      await post<ApiDef>("/api-definitions/create-version", {
        project_id: pid, definition_id: out.id, version_id: saveSyncVersion,
        sync_case: saveSyncCase, sync_mock: saveSyncMock, sync_relations: saveSyncRelations,
      });
      message.success("已保存并同步到目标版本");
      setSaveSyncOpen(false);
      // D731：同步成功后关掉这枚 tab（按关前位置就近落），不是回列表把别的 tab 现场丢掉。
      closeTabNow(activeKeyRef.current);
      await reload();
    } catch { /* client 已 toast */ } finally { setSaveSyncBusy(false); }
  }

  async function runDefinition(r: ApiDef): Promise<void> {
    setRowRunning(r.id);
    try {
      const res = await post<DebugResult>("/api-debug", {
        project_id: pid, definition_id: r.id, env_id: envId,
      });
      if (res.ok) {
        message.success("执行完成" + (res.status != null ? "（HTTP " + res.status + "）" : "")
          + "，耗时 " + res.elapsed_ms + " ms");
      } else {
        message.error("执行失败：" + (res.error ?? "断言未通过"));
      }
      await reload();
    } catch { /* client 已 toast */ }
    finally { setRowRunning(null); }
  }

  async function debugDraft(): Promise<void> {
    editorDebugAbortRef.current?.abort();
    const ac = new AbortController(); editorDebugAbortRef.current = ac;
    setDebugging(true);
    try {
      const editingId = editing && editing !== "new" ? editing.id : null;
      const request = editorIsHttp
        ? cleanRequest(fromDraft(draft)) as unknown as Record<string, unknown>
        : rawReq;
      const r = await post<DebugResult>("/api-debug", {
        project_id: pid, protocol: editorProtocol, request, env_id: envId,
        // 编辑既有接口时跑的是未保存草稿：记录仍挂在接口名下，列表徽标才会亮
        ...(editingId ? { subject_definition_id: editingId } : {}),
      }, { signal: ac.signal });
      setResult(r);
      // 点「调试」就是奔着看结果去的：成功后直接翻到 TEST 页签，别让人在 API
      // 面前等一个不会出现在这里的响应。
      setEditTab("test");
      await reload();
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") {
        message.info("已停止等待：调试请求已中止，后台若仍在执行会继续留在运行记录里");
      }
    } finally {
      if (editorDebugAbortRef.current === ac) editorDebugAbortRef.current = null;
      setDebugging(false);
    }
  }

  // Ctrl/⌘+S 保存草稿（MS 的编辑器就是这个键）。刻意**不**抄 SceneEditor 的 isTypingTarget
  // 否决：那边是画布 + Monaco，劫持输入框里的按键会打架；这边是表单抽屉，用户正是在名字/URL
  // 里敲完就按 S，拦掉它等于快捷键只对「鼠标点到空白处」生效——那是没人会做的动作。
  // 监听只挂在抽屉打开期间：列表页上按 Ctrl+S 不该被这一页的表单抢走。
  const saveRef = useRef(save); saveRef.current = save;
  const canSubmit = canCreate || canUpdate;
  useEffect(() => {
    if (editing === null || !canSubmit) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.key.toLowerCase() !== "s") return;
      e.preventDefault(); // 否则浏览器弹「保存网页」对话框
      void saveRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing, canSubmit]);

  // D333：抽屉里的关注态一律用**到手的那份**（行对象带来的 followed，或深链按 id 取回那份
  // 详情自带的 followed/follower_count）。刻意不再补一发 GET：D47-b 把「深链按 id 恰好一次
  // GET」钉成契约（api.test.tsx 的 latch 三条），为了一句「几个人在看」多发一发就是把人家
  // 钉着的不变量顶掉。代价是行进来的抽屉不报人数——不画就是没说，比多发一发诚实。
  //
  // 关注/取关以服务端回执为准（回执里的 follower_count 是操作后现查的），不做
  // 「先翻本地旗标、失败再翻回来」的乐观更新——那会让两个人同时点星时数字各说各话。
  async function toggleFollow(r: ApiDef): Promise<void> {
    try {
      const out = await post<{ following: boolean; follower_count: number }>(
        "/api-definitions/" + r.id + (r.followed ? "/unfollow" : "/follow"),
        { project_id: pid, definition_id: r.id });
      if (followedOnly && !out.following) {
        await reload(); // 「我关注的」视图里取关 = 这行不该再在桌上
      } else {
        setDefs((prev) => prev.map((x) => (x.id === r.id ? { ...x, followed: out.following } : x)));
        setDetail((prev) => (prev && prev.id === r.id
          ? { ...prev, followed: out.following, follower_count: out.follower_count } : prev));
      }
    } catch { /* client 已 toast */ }
  }

  // 回收被场景引用 409（D86）：details 点名引用者，摆成拦截弹窗而不是只留一句 toast；
  // 拦截 DOM 与用例侧共用 CaseList.tsx 导出的 ScenarioRefsBlockModal（同一套错误词汇）。
  const [defBlock, setDefBlock] = useState<{ def: ApiDef; details: ScenarioBlockDetails } | null>(null);
  const [defBlocking, setDefBlocking] = useState(false);

  async function doRemoveDef(d: ApiDef, force: boolean): Promise<boolean> {
    try {
      await post("/api-definitions/" + d.id + "/delete", { project_id: pid, ...(force ? { force: true } : {}) });
      message.success(force ? "已放入回收站（引用它的场景步骤会当场解析失败）" : "已放入回收站");
      if (detail?.id === d.id) setDetail(null);
      await reload();
      return true;
    } catch (e) {
      // 被场景引用的 409 是保护不是失败：details.scenarios 里点名了是谁（services._blocked_definition）
      const blk = scenarioBlockOf(e);
      if (blk && !force) setDefBlock({ def: d, details: blk });
      return false;
      // 其余错误 client 已 toast
    }
  }

  // D251：批量回收。全有或全无的判据在后端，前端只把 409 的 blocked 清单翻译成人话，
  // 不给「批量 force」——强删必须逐个过一段确认（后端同样没有这个参数）。
  const [batchRemoving, setBatchRemoving] = useState(false);
  async function undoBatchRemove(ids: string[]): Promise<void> {
    try {
      await post("/api-definitions/batch-restore", { project_id: pid, definition_ids: ids });
      message.success("已撤销回收");
      await reload();
    } catch { /* client 已 toast */ }
  }
  async function doBatchRemove(): Promise<void> {
    setBatchRemoving(true);
    const ids = selected.slice();
    try {
      await post("/api-definitions/batch-delete",
        { project_id: pid, definition_ids: ids });
      message.open({
        type: "success", duration: 8,
        content: (<span>已放入回收站（{ids.length} 个接口）
          <Button type="link" size="small" data-testid="api-undo-delete"
            onClick={() => void undoBatchRemove(ids)}>撤销</Button>
        </span>),
      });
      clearSel();
      await reload();
    } catch (e) {
      const blk = (e instanceof ApiErr
        ? (e.details as { blocked?: { name: string; count: number }[]; reason?: string } | null)
        : null)?.blocked;
      if (blk && blk.length > 0) {
        Modal.error({
          centered: true,
          title: "整批未删除：有接口被场景引用",
          content: (
            <div>
              <p>{blk.map((b) => b.name + "（" + b.count + " 个场景）").join("、")}</p>
              <p>整批一行未动。请先在场景里解除引用；确认要连带断掉场景步骤时，请逐个回收。</p>
            </div>
          ),
        });
      }
      // 其余错误 client 已 toast
    } finally { setBatchRemoving(false); }
  }
  function batchRemove() {
    Modal.confirm({
      centered: true,
      title: "将选中的 " + selected.length + " 个接口放入回收站？",
      content: "全有或全无：只要有一个接口被未回收场景引用，整批都不会删。"
        + "用例不删，restore 后原样回来。",
      okText: "放入回收站",
      okButtonProps: { danger: true },
      onOk: doBatchRemove,
    });
  }

  // D252：批量恢复。与批量回收同一个「全有或全无」判据，只是方向相反。
  const [batchRestoring, setBatchRestoring] = useState(false);
  async function doBatchRestore(): Promise<void> {
    setBatchRestoring(true);
    try {
      await post("/api-definitions/batch-restore",
        { project_id: pid, definition_ids: selected });
      message.success("已恢复（" + selected.length + " 个接口）");
      clearSel();
      await reload();
    } catch { /* client 已 toast；弹窗关闭，选择保留让用户改名单 */ }
    finally { setBatchRestoring(false); }
  }
  function batchRestore() {
    Modal.confirm({
      centered: true,
      title: "恢复选中的 " + selected.length + " 个接口？",
      content: "全有或全无：只要有一个不在回收站，整批都不会恢复。"
        + "恢复后有请求内容的回到「完整」，没请求内容的回到「草稿」。",
      okText: "恢复",
      onOk: doBatchRestore,
    });
  }

  // D332：批量移动 + 批量编辑（审计 §A22/A23 的接口定义侧）。两个端点都是全有或全无，
  // 所以前端不做「挑能改的改」——后端 404 时原话弹出来，选择保留让用户自己改名单。
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState<string>("__unfiled__");
  const [moving, setMoving] = useState(false);
  // 候选只列正常树 + 「未分类」：回收站里的模块不是合法落点（tree 与 recycled 分家存着）
  const moveOptions = [
    { value: "__unfiled__", label: "未分类" },
    ...flatten(tree),
  ];
  async function submitMove(): Promise<void> {
    setMoving(true);
    try {
      const body: Record<string, unknown> = { project_id: pid, definition_ids: selected };
      if (moveTarget !== "__unfiled__") body.module_id = moveTarget;
      const r = await post<{ moved: number }>("/api-definitions/batch-move", body);
      message.success("已移动 " + r.moved + " 个接口");
      setMoveOpen(false);
      clearSel();
      await reload();
    } catch { /* client 已 toast（404 整批不动等原话） */ }
    finally { setMoving(false); }
  }

  // D670 接口定义复制（对齐 MS 的 COPY_API，但走我方显式端点：复制是造新资产，
  // 有自己的审计条目与 api:def:create 判定，不寄在「更新」里）。
  //
  // 落点默认「跟随源所在模块」而不是「未分类」：这与批量移动的默认值刻意不同——
  // 复制的常见意图是「照着这个再来一个」，人在同一个模块里改；把默认值设成未分类
  // 等于每次都要多选一次模块，而漏选的下场是接口掉出当前模块视图，看着像没复制出来。
  //
  // 复制**不带用例**（后端 schema 里写了判据：覆盖层是按源当时的字段值写的，
  // 平搬到会被改动的副本上就是「看着带过来了、执行时行为诡异」）。这句话必须让用户
  // 在点确定之前看见——不然他会以为副本连用例一起有了。
  const COPY_FOLLOW = "__follow__";
  const [copySrc, setCopySrc] = useState<ApiDef | null>(null);
  const [copyName, setCopyName] = useState("");
  const [copyModule, setCopyModule] = useState<string>(COPY_FOLLOW);
  const [copying, setCopying] = useState(false);
  async function submitCopy(): Promise<void> {
    if (!copySrc) return;
    setCopying(true);
    try {
      const body: Record<string, unknown> = { project_id: pid, definition_id: copySrc.id };
      const nm = copyName.trim();
      if (nm) body.name = nm;
      // 落点有三态，而 JSON 里 null 只有一枚，所以必须带声明位：
      //   跟随源 → 两个键都不发；未分类 → module_set=true + module_id=null；指定模块 → 两者都发真值。
      // 少了 module_set，「未分类」就发不出去（发 null 会被后端读成「跟随源」，副本留在原模块）。
      if (copyModule !== COPY_FOLLOW) {
        body.module_set = true;
        body.module_id = copyModule === "__unfiled__" ? null : copyModule;
      }
      const out = await post<ApiDef>("/api-definitions/" + copySrc.id + "/copy", body);
      message.success("已复制为「" + out.name + "」");
      setCopySrc(null); setCopyName(""); setCopyModule(COPY_FOLLOW);
      await reload();
    } catch { /* client 已 toast（重名 409 / 目标模块 404 原话） */ }
    finally { setCopying(false); }
  }

  // D698 批量复制接口（对位 MS ApiDefinitionController.batchCopy）。与单条复制同一诚实口径：
  // 只复制定义不带用例；撞名/配额满这类「合并完才知道」的事实进 failed 逐条报，不假装整批成功。
  // 落点是批次级的（整批副本落到同一模块），与单条复制的「跟随源」默认刻意不同——批量时
  // 用户是想把一批接口归置到一处，逐个跟随源反而散得到处都是。默认仍给「跟随源」兜底。
  const [batchCopyOpen, setBatchCopyOpen] = useState(false);
  const [batchCopyModule, setBatchCopyModule] = useState<string>(COPY_FOLLOW);
  const [batchCopying, setBatchCopying] = useState(false);
  // 0124 缺口 P2-9：复制版本数据——把某个源版本的用例按名搬到选中的目标定义上（对位 MS copyCaseByVersion）。
  // 只搬用例不搬定义；目标无同名插入、有同名覆盖。源版本必选（没有源就没有可搬的用例）。
  const [copyVerOpen, setCopyVerOpen] = useState(false);
  const [copyVerSource, setCopyVerSource] = useState<string>("__choose__");
  const [copyVerBusy, setCopyVerBusy] = useState(false);
  const [copyVerCase, setCopyVerCase] = useState(true);
  const [copyVerMock, setCopyVerMock] = useState(false);
  async function submitBatchCopy(): Promise<void> {
    setBatchCopying(true);
    try {
      const body: Record<string, unknown> = { project_id: pid, definition_ids: selected };
      if (batchCopyModule !== COPY_FOLLOW) {
        body.module_set = true;
        body.module_id = batchCopyModule === "__unfiled__" ? null : batchCopyModule;
      }
      const out = await post<{ copied: ApiDef[]; failed: { definition_id: string; code: string; message: string }[] }>("/api-definitions/batch-copy", body);
      const okN = out.copied.length;
      const badN = out.failed.length;
      if (badN === 0) {
        message.success("已复制 " + okN + " 个接口");
      } else {
        // 诚实回报：成功几条、失败几条，失败的逐条点名（不拿一句「部分成功」糊弄）
        message.warning("已复制 " + okN + " 个，" + badN + " 个失败：" + out.failed.map((f) => f.message).join("；"));
      }
      setBatchCopyOpen(false); setBatchCopyModule(COPY_FOLLOW);
      clearSel();
      await reload();
    } catch { /* client 已 toast（重复 id 422 / 回收站源 404 整批不动原话） */ }
    finally { setBatchCopying(false); }
  }

  /** 0124：把源版本的用例按名复制到选中的目标定义上。诚实回报：搬了几条目标、跳过几条（回收/不可见）。 */
  async function submitCopyByVersion(): Promise<void> {
    if (copyVerSource === "__choose__") return; // 没选源版本不放行（按钮置灰，这里再兜一道）
    setCopyVerBusy(true);
    try {
      const out = await post<{ copied: { definition_id: string; moved: number; mock_moved?: number }[]; skipped: { definition_id: string; reason: string }[] }>("/api-definitions/copy-by-version", {
        project_id: pid, version_id: copyVerSource, definition_ids: selected,
        copy_case: copyVerCase, copy_mock: copyVerMock,
      });
      const movedN = out.copied.reduce((s, c) => s + c.moved, 0);
      if (out.skipped.length === 0) {
        message.success("已把源版本用例复制到 " + out.copied.length + " 个接口，共 " + movedN + " 条用例");
      } else {
        message.warning("已复制到 " + out.copied.length + " 个接口（" + movedN + " 条用例），" + out.skipped.length + " 个跳过：" + out.skipped.map((s) => s.reason).join("；"));
      }
      setCopyVerOpen(false); setCopyVerSource("__choose__");
      clearSel();
      await reload();
    } catch { /* client 已 toast */ }
    finally { setCopyVerBusy(false); }
  }

  // 批量编辑：三态一律用显式哨兵，绝不用 undefined 兼职「清除」——
  // 「不改动」与「清成空」是两件事，混在一个 undefined 上就会误删 N 行的版本。
  const KEEP = "__keep__";
  const CLEAR = "__clear__";
  const [editOpen, setEditOpen] = useState(false);
  const [editPublic, setEditPublic] = useState<string>(KEEP);
  const [editVersion, setEditVersion] = useState<string>(KEEP);
  const [editTagsAdd, setEditTagsAdd] = useState("");
  const [editTagsRemove, setEditTagsRemove] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const splitTagsInput = (raw: string): string[] =>
    raw.split(/[,，\s]+/).map((t) => t.trim()).filter((t) => t.length > 0);
  async function submitEdit(): Promise<void> {
    const body: Record<string, unknown> = { project_id: pid, definition_ids: selected };
    if (editPublic !== KEEP) body.project_public = editPublic === "public";
    if (editVersion !== KEEP) {
      body.version_set = true;
      body.version_id = editVersion === CLEAR ? null : editVersion;
    }
    const add = splitTagsInput(editTagsAdd);
    const drop = splitTagsInput(editTagsRemove);
    if (add.length > 0) body.tags_add = add;
    if (drop.length > 0) body.tags_remove = drop;
    // 后端 empty_update 会 422，但那一屏用户看不到「哪里没填」——本地先挡一次并说清楚
    if (Object.keys(body).length <= 2) {
      message.warning("至少改一项：公开性、所属版本或标签增删");
      return;
    }
    setEditBusy(true);
    try {
      const r = await post<{ affected: number }>("/api-definitions/batch-update", body);
      message.success("已更新 " + r.affected + " 个接口");
      setEditOpen(false);
      setEditTagsAdd(""); setEditTagsRemove("");
      setEditPublic(KEEP); setEditVersion(KEEP);
      clearSel();
      await reload();
    } catch { /* client 已 toast */ }
    finally { setEditBusy(false); }
  }

  function removeDef(d: ApiDef) {
    Modal.confirm({
      centered: true,
      title: "接口放入回收站？",
      // D131：后端只把定义置为 recycled（services.py:275），用例一行都不动——不进回收站、
      // 正常列表里还在，只是所属接口回收期间执行/调试一律 404（services.py:393-394
      // 「用例所属接口在回收站」），恢复接口后原样回来。旧文案「跟着接口一起进回收站」
      // 承诺了后端没做的事。
      content: "「" + d.name + "」的用例不会删，也不会跟着进回收站：接口回收期间它们不可用，恢复接口后原样回归。"
        // 「点名是哪些场景」只对了一半：api_test/services.py:236 的 hidden 分支（无
        // scenario:read）只报数量、刻意不点名。可达路径：D37 自定义角色可只带
        // api:def:delete 而不带 scenario:read。文案按两条分支都给得出的下限说。
        + "其未回收用例若被场景引用会拒绝回收，并给出引用情况（引用明细要 scenario:read 才看得到）。",
      okText: "放入回收站", okButtonProps: { danger: true }, cancelText: "取消",
      onOk: async () => { await doRemoveDef(d, false); },
    });
  }

  // force 第二步：只从拦截弹窗进来（明细可见才给这扇钮）。后端在明细被隐瞒时
  // 连 force 一起拦（services.py:243），所以 hidden 分支的弹窗根本不摆这个按钮。
  async function forceRemoveDef(): Promise<void> {
    if (!defBlock) return;
    setDefBlocking(true);
    try {
      if (await doRemoveDef(defBlock.def, true)) setDefBlock(null);
    } finally { setDefBlocking(false); }
  }

  async function restoreDef(d: ApiDef): Promise<void> {
    try {
      await post("/api-definitions/" + d.id + "/restore", { project_id: pid });
      message.success("已恢复");
      await reload();
    } catch { /* toast */ }
  }

  async function purgeDef(): Promise<void> {
    if (!purge) return;
    setPurging(true);
    try {
      await post("/api-definitions/" + purge.id + "/purge", { project_id: pid, confirm_name: purge.name });
      message.success("已彻底删除，接口名可以重新使用");
      setPurge(null); setPurgeName("");
      await reload();
    } catch { /* toast 已在 client 里弹；保持弹窗打开，让用户改名字重试或放弃 */ } finally {
      setPurging(false);
    }
  }

  const refs = varRefs(fromDraft(draft));

  // 列设置：入口在 ListToolbar 左组（lt-cols），落盘/读盘在 useColumnPrefs，本页只做
  // 「把 hidden 集套到 columns 上」这一件事。此前它挂在 ProTable 的 options.setting 上，
  // ProTable 为此在卡片顶边自造一条 48px 空工具栏，只放一个 16px 齿轮——全站只有本页开
  // options，所以只有本页出现这条孤栏（1280 宽时齿轮正好落在「接口」列表头正上方）。
  const [colPref, setColPref] = useColumnPrefs("api", API_COL_CHOICES.map((c) => c.key));
  const narrowCols = useNarrowColumns();

  // W4：桌面/窄屏共用同一棵树实例配置；窄屏放进 Drawer，桌面仍占 288px 列。
  const treeNode = (
    <Card size="small">
      <ModuleTree
        projectId={pid} tree={tree} recycled={recycledTree}
        inRecycled={inRecycled} onToggleRecycled={(v) => patchFilters({ inRecycled: v })}
        selected={moduleId} onSelect={(id) => { patchFilters({ moduleId: id }); if (narrow) setTreeDrawerOpen(false); }}
        onChanged={() => void reload()}
        canManage={canDelete} canCreate={canCreate}
        protocol={filterProtocol}
        protocolOptions={protocolOptions.items}
        onProtocolChange={(v) => patchFilters({ protocol: v })}
        // 树与列表在同一把 Promise.all 里，失败时两边一起停：不传给树的话，
        // 回收站视图会在「没取到」时画一句「回收站是空的」。
        loadError={loadError}
        totalCount={total}
      />
    </Card>
  );

  // 收窄单列不是解法：每个宽度都顶到实测下限（120=102+16、158=回收站两钮、104=84+16），
  // 再压就折行截字；能收的只有列集。被藏的 12 列在列设置里都在，勾一下回来。
  // D740 换轴到 MS 首屏前五列：ID 96 + 接口名称 220 + 请求类型 80 + 责任人 96 + 路径 120
  // + 选择列 88 + 操作 200 = 900；1440 容器实测 942 装得下，1680 容器实测 1124，余量全给
  // 接口名称。1280 档 owner/path/badge 走 narrowCols 收掉（见 useNarrowColumns），剩 684 装进
  // 实测 782。全开 18 列（含操作列）2202px，1124 下横滚 1078。
  // colPref 为 null = 用户从没设过 → 用默认集（正是 loadColumnPrefs 注释里「读不到 →
  // 用列的默认显隐」那句话）；用户勾过的偏好原样生效，不再掺默认值。
  const effColPref: ColumnPref = colPref ?? { hidden: API_DEFAULT_HIDDEN };
  // 泛型必须显式给：applyColumnPrefs 的约束只有 {key?}，推断会把整组列压成那个形状，
  // title/dataIndex/render 全部报「不存在于 { key?: Key }」（实测 20 条 TS2353）。
  const apiColumns = applyColumnPrefs<NonNullable<AdminTableProps<ApiDef>["columns"]>[number]>([
        // MS 列表首列「ID」。我方 id 是 UUID，整条画会把这一列撑到 200+；画前 8 位 +
        // Tooltip 完整值——够当交叉引用（运行记录/日志里看到的短 id 能对上），又不吃预算。
        { key: "id", title: "ID", width: 96, render: (_: unknown, r: ApiDef) => (
          <Tooltip title={r.id}>
            <Typography.Text className="tp-text-sm" style={{ fontFamily: "monospace" }}
              data-testid={"api-id-" + r.id}>{r.id.slice(0, 8)}</Typography.Text>
            </Tooltip>) },
        // 「接口名称」是表里唯一可伸缩的列：table-layout: fixed 下不给 width 就是「吃掉其余
        // 固定列之外的全部」，它的下限 220 由 API_NAME_FLOOR 记账（表宽 = 可见固定列 + 88 + 220）。
        // 这里一旦写死 width，盈余就只会去摊别的列（见上面 tableLayout 注释）。
        { key: "name", title: "接口名称", dataIndex: "name", render: (v: string, r) => (
          // 单行单元格：路径已独立成列（MS 同款排法），CellMain 不带 sub。交互件（详情链接、
          // 关注星）留在主行里；CellMain 只负责排版，不接管点击。
          <CellMain
            title={v}
            main={<Space size={4}>
              <a data-testid="api-row" onClick={() => setDetail(r)}>
                <span data-testid="api-detail">{v}</span>
              </a>
              {/* D333：行内关注星。回收站里的行也画（与功能用例 D234 同口径）——列表行
                  本来就如实带 followed，而后端 api_definition_follow/unfollow 刻意不判回收站，
                  那枚星在回收站视图里同样点得动。权限按 api:def:update：关注是写副作用。 */}
              {canUpdate && (
                <Button type="text" size="small" data-testid={"api-follow-" + r.id}
                  data-followed={r.followed ? "1" : "0"}
                  aria-label={r.followed ? "取消关注" : "关注"}
                  onClick={() => void toggleFollow(r)}
                  icon={<StarOutlined
                    style={r.followed ? { color: "#faad14" } : { color: "#bfbfbf" }} />} />
              )}
            </Space>} />
        ) },
        { key: "method", title: "请求类型", dataIndex: "method", width: 80, render: (v: string) => (
          <Tag data-testid="api-method" className="tp-method-tag" color={METHOD_TAG[v] ?? "default"}>{v}</Tag>) },
        // 负责人 / 更新时间（蓝图 :1376，D79 可自决半条）：名字来自后端 join app_user
        // 的 owner_name（前端拉成员表换名字在权限上就是错的——/members 要 ensure_member）。
        // 宽度按实测内容下限：owner_name 最长是「演示项目管理员」7 字 = 94px（含 16 内边距），
        // 90 会在 1440 宽（实测列被压到 87）折成两行、行高 86→108。
        ...(narrowCols ? [] : [{ title: "责任人", key: "owner", width: 96, render: (_: unknown, r: ApiDef) => (
          // owner_id 为 null = 真没填负责人 →「—」；owner_id 有值但名字查不到（账号已删）
          // 说「已删除 <短id>」——查不到人 ≠ 没人负责，画「—」会把悬空负责人伪装成空缺。
          <span data-testid="api-row-owner">{!r.owner_id ? "—"
            : r.owner_name ?? ("已删除 " + r.owner_id.slice(0, 8))}</span>) }]),
        // MS 接口定义列表里「路径」是责任人之后的一等列（原来塞在名称格副行，宽度只由名称格
        // 的 220 下限兜着，省略后只能看 title）。独立成列后按 120px 记账：路径是截断的一行，
        // 完整值进 Tooltip；空路径照实画「—」（由输入校验保证一般不为空，但不装知道）。
        ...(narrowCols ? [] : [{ key: "path", title: "路径", width: 120, render: (_: unknown, r: ApiDef) => (
          <Tooltip title={r.path}>
            <Typography.Text className="tp-text-sm tp-mono" ellipsis
              data-testid={"api-path-" + r.id}>
              {r.path || "—"}
            </Typography.Text>
          </Tooltip>) }]),
        // D282：标签 / 描述（MS 蓝图 :1376 两列）。标签最多画两枚，其余进 Tooltip，
        // 不撑行高；空都画「—」（没写 ≠ 没取到，这一列是随行返回的）。
        { title: "标签", key: "tags", width: 150, render: (_, r) => {
            const tags = r.tags ?? [];
            if (!tags.length) return <Typography.Text type="secondary"
              data-testid={"api-tags-" + r.id}>—</Typography.Text>;
            return <Tooltip title={tags.join("、")}>
              <Space size={4} data-testid={"api-tags-" + r.id}>
                {tags.slice(0, 2).map((t) => <Tag key={t}>{t}</Tag>)}
                {tags.length > 2 ? <Tag>+{tags.length - 2}</Tag> : null}
              </Space>
            </Tooltip>;
          } },
          // MS 列表「版本」列。version_name 是项目版本名（默认 "v1.0.0"，versioning.py:41），
          // 后端列表已回填（services.py:415）。空 = 未绑版本，照实画「—」不装知道。
          { key: "version", title: "版本", width: 88, render: (_: unknown, r: ApiDef) => (
            <Typography.Text className="tp-text-sm" style={{ fontFamily: "monospace" }}
              data-testid={"api-version-" + r.id}>{r.version_name || "—"}</Typography.Text>) },
        { title: "更新时间", key: "upd", width: 120, render: (_, r) => (
          // 换算走 shared/timefmt（§3.4-6：UTC 存 / Asia/Shanghai 展示）；
          // 截 ISO 字符串是 ledger R68 记过的 UTC 钟点假绿，禁止。
          // 120 = 实测「2026-11-20 11:11」102px + 16 内边距（128 是凭手感给的，多出的 8px
          // 在这一列没有任何用处：内容是定长的）。
          <Typography.Text className="tp-text-sm" type="secondary" data-testid="api-row-updated">
            {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
          </Typography.Text>) },
        // D276：以下三列来自一次 /api-def-case-summary-batch（当前页批量，不逐行 N+1）。
        // 取不到时画「—」并说「没取到」——0 条用例与「摘要没取到」是两句话，不许混。
        { title: "用例数", key: "cases", width: 76, render: (_, r) => {
            const s = caseSummary[r.id];
            if (!s) return <Tooltip title={caseSummaryErr ? "用例摘要取数失败" : "用例摘要加载中"}>
              <Typography.Text type="secondary" data-testid={"api-cases-" + r.id}>—</Typography.Text></Tooltip>;
            return <span data-testid={"api-cases-" + r.id}>{s.case_count}</span>;
          } },
        { title: "用例执行结果", key: "result", width: 96, render: (_, r) => {
            const s = caseSummary[r.id];
            if (!s) return <Typography.Text type="secondary" data-testid={"api-result-" + r.id}>—</Typography.Text>;
            const t = CASE_RESULT[s.result] ?? { color: "default", label: s.result };
            return <Tag data-testid={"api-result-" + r.id} color={t.color}>{t.label}</Tag>;
          } },
        { title: "用例通过率", key: "passrate", width: 104, render: (_, r) => {
            const s = caseSummary[r.id];
            if (!s) return <Typography.Text type="secondary" data-testid={"api-passrate-" + r.id}>—</Typography.Text>;
            if (s.case_count === 0) return <Tooltip title="没有可执行用例：0/0 没有可信的通过率">
              <Typography.Text type="secondary" data-testid={"api-passrate-" + r.id}>—</Typography.Text></Tooltip>;
            return <span data-testid={"api-passrate-" + r.id}>
              {Math.round(s.case_pass_rate * 100)}%
              <Typography.Text type="secondary" className="tp-text-sm">
                （{s.passed}/{s.case_count}）
              </Typography.Text>
            </span>;
          } },
        { key: "status", title: "接口状态", dataIndex: "status", width: 88, render: (v: string) => {
            const t = STATUS_TAG[v] ?? { tone: "muted" as const, label: v };
            return <StatusDot testId="api-status" tone={t.tone}>{t.label}</StatusDot>;
          } },
        { title: "创建时间", key: "created", width: 120, render: (_, r) => (
          <Typography.Text className="tp-text-sm" type="secondary" data-testid="api-row-created">
            {fmtTime(r.created_at, { seconds: false }) ?? "—"}
          </Typography.Text>) },
        { title: "描述", key: "desc", width: 200, render: (_, r) => (
          r.description
            ? <Typography.Text ellipsis={{ tooltip: r.description }} style={{ maxWidth: "100%" }}
                data-testid={"api-desc-" + r.id}>{r.description}</Typography.Text>
            : <Typography.Text type="secondary" data-testid={"api-desc-" + r.id}>—</Typography.Text>) },
        // 以下三列（模块 / 取消 / 最近结果）MS 列表没有，按本地既有口径排在 MS 列之后、操作之前。
        { title: "模块", key: "mod", width: 100, render: (_, r) => (
          r.module_id ? <Tag>{moduleName.get(r.module_id) ?? "已回收模块"}</Tag>
            : <Typography.Text type="secondary">—</Typography.Text>) },
        { title: "取消", key: "cancelled", width: 56, render: (_, r) => {
            const s = caseSummary[r.id];
            if (!s) return <Typography.Text type="secondary" data-testid={"api-cancelled-" + r.id}>—</Typography.Text>;
            return <span data-testid={"api-cancelled-" + r.id}>{s.cancelled}</span>;
          } },
        // 104 的下限来自 run-badge-unknown 那句「运行记录没取到」（实测 84px + 16）：
        // 它是诚实口径的一部分，折行会把「没取到」说成半句话。
        ...(narrowCols ? [] : [{ title: "最近结果", key: "badge", width: 104,
          render: (_: unknown, r: ApiDef) => (<BadgeCell b={badges[r.id]} pending={badgesPending} />),
        }]),
        // 158 = 回收站视图实测下限（恢复 66 + 彻底删除 72 + 4 间距 + 16 内边距 = 158）。
        // 原计划砍到 118 把盈余给「接口」列，实测否掉了：118 会让两个按钮折成两行，
        // 回收站整行 86→108，而活行的按钮只有 76px——列宽得按最宽的那个视图给。
        { title: "操作", key: "ops", width: 200, hideInSetting: true, fixed: "right", render: (_, r) => {
          // MeterSphere 列表操作列：4 枚常驻圆形图标（执行/编辑/删除/复制）+ ⋯ 菜单（查看引用/查看用例）。
          // 权限位逐个对应 MS：执行=api:debug:run、编辑=api:def:update、删除=api:def:delete、复制=api:def:create。
          // 回收站行沿用 MS 的 trash 按钮组（恢复/彻底删除），不再挂正常行菜单。
          const recycledRow = r.status === "recycled";
          if (recycledRow) {
            const ops: RowOperatorItem[] = [
              ...(canUpdate ? [{
                key: "restore", label: "恢复", icon: <UndoOutlined />, tone: "primary" as const,
                testId: "api-restore", onClick: () => void restoreDef(r),
              }] : []),
              ...(canDelete ? [{
                key: "purge", label: "彻底删除", icon: <DeleteOutlined />, tone: "danger" as const,
                testId: "api-purge", onClick: () => setPurge({ id: r.id, name: r.name }),
              }] : []),
            ];
            return <RowActions testId="api-row-actions" operators={ops} />;
          }
          const ops: RowOperatorItem[] = [
            ...(canDebug ? [{
              key: "run", label: "执行", icon: <PlayCircleOutlined />, tone: "info" as const,
              loading: rowRunning === r.id, testId: "api-run", onClick: () => void runDefinition(r),
            }] : []),
            ...(canUpdate ? [{
              key: "edit", label: "编辑", icon: <EditOutlined />, tone: "primary" as const,
              testId: "api-edit", onClick: () => openEditor(r),
            }] : []),
            ...(canDelete ? [{
              key: "delete", label: "删除", icon: <DeleteOutlined />, tone: "danger" as const,
              testId: "api-delete", onClick: () => removeDef(r),
            }] : []),
            ...(canCreate ? [{
              key: "copy", label: "复制", icon: <CopyOutlined />, tone: "primary" as const,
              testId: "api-copy", onClick: () => { setCopyName(""); setCopyModule(COPY_FOLLOW); setCopySrc(r); },
            }] : []),
          ];
          const items: RowActionItem[] = canRead ? [
            {
              key: "cases", label: "查看用例", testId: "api-view-cases",
              onClick: () => { setDeepIntent({ defId: r.id, tab: "case", caseId: null }); setDetail(r); },
            },
            {
              key: "refs", label: "查看引用", testId: "api-view-refs",
              onClick: () => { setDeepIntent({ defId: r.id, tab: "refs", caseId: null }); setDetail(r); },
            },
          ] : [];
          return <RowActions testId="api-row-actions" operators={ops} items={items} />;
        } },
  ], effColPref);
  // 命令面板「当前页操作」：离开页面即注销（动作只属于现在这一页）。
  useEffect(() => registerCommandActions([
    ...(canCreate && !inRecycled ? [{ id: "api-new", label: "新建接口", run: () => openEditor("new") }] : []),
    { id: "api-refresh", label: "刷新接口列表", run: () => void reload() },
    ...(canRead && !inRecycled ? [{ id: "api-export", label: "全量导出当前结果", run: () => void exportDefs(null) }] : []),
  ]), [canCreate, canRead, inRecycled]);

  const apiScrollX = columnsScrollX(apiColumns, API_SELECT_WIDTH, API_NAME_FLOOR);

  // 批量入口（2026-12-11）：原来是一条插在表上方的横条，现在收进行首竖排 ⋮ 的小弹窗——
  // 勾了行之后第一行的 ⋯ 里就是「批量处理（选中 N 项）」。回收站视图只给「批量恢复」：
  // 彻底删除仍要求逐字确认名称，不做批量（D252）。
  const apiBatchMenu: BatchMenuSpec | null = selected.length === 0
    || !(inRecycled ? canUpdate : canRead) ? null : {
      count: selected.length,
      totalCount: total,
      scope: selAll ? "all" : "page",
      onSelectAll: selAll || selAllBusy ? undefined : () => void selectAllData(),
      onClear: clearSel,
      testId: "api-batch-bar",
      busy: exporting || batchRemoving || batchRestoring,
      actions: inRecycled ? [
        { key: "restore", label: "批量恢复", onClick: batchRestore, testId: "api-batch-restore" },
      ] : [
        { key: "export", label: "导出选中", testId: "api-export-selected",
          onClick: () => void exportDefs(selected) },
        { key: "export-jmx", label: "导出选中 JMX", testId: "api-export-jmx-selected",
          onClick: () => void exportJmx(selected) },
        ...(canUpdate ? [
          { key: "move", label: "批量移动", testId: "api-batch-move",
            onClick: () => { setMoveTarget("__unfiled__"); setMoveOpen(true); } },
          { key: "edit", label: "批量编辑", testId: "api-batch-edit",
            onClick: () => {
              setEditPublic(KEEP); setEditVersion(KEEP);
              setEditTagsAdd(""); setEditTagsRemove("");
              setEditOpen(true);
            } },
        ] : []),
        ...(canCreate ? [
          { key: "batch-copy", label: "批量复制", testId: "api-batch-copy",
            onClick: () => { setBatchCopyModule(COPY_FOLLOW); setBatchCopyOpen(true); } },
        ] : []),

        // 0124 缺口 P2-9：复制版本数据走 canUpdate（copy_by_version 后端守 api:def:update，
        // 对位 MS PROJECT_API_DEFINITION_READ_EDIT_API）——它改的是选中接口的用例，不是另起新资产。
        ...(canUpdate ? [{
          key: "copy-by-version", label: "复制版本数据", testId: "api-copy-by-version",
          onClick: () => { setCopyVerSource("__choose__"); setCopyVerOpen(true); },
        }] : []),

        ...(canDelete ? [{
          key: "recycle", label: "批量回收", danger: true, testId: "api-batch-delete",
          onClick: batchRemove,
        }] : []),
      ],
    };

  // D-4：既读不到也建不了 → 整页锁屏（apiHome.tsx:72-79 / api/ApiCaseView.tsx:183-190 同款），
  // 不再渲染列表把服务端 403 演成「接口列表加载失败」。后端列表位就是 api:def:read
  // （services.py:419/429 ctx.require），缺位时这里画什么都取不到。
  // 门是「读与建都缺」而不是计划字面的 !canRead：只有 create 位的人仍能进工作台新建
  // （POST 只要求 api:def:create，整页锁会没收这扇合法的门），他的列表 403 由上方
  // Alert 的权限句如实解释（api.test.tsx 602/629 两组的既有口径也钉着这一点）。
  if (!canRead && !canCreate) {
    return (
      <Card size="small" data-testid="apidef-no-gate">
        <EmptyState variant="locked" testId="apidef-no-gate-body"
          title="缺少 api:def:read 权限，接口列表不可见"
          desc="这一页读的是接口定义的列表权限面，没有旁路；找项目管理员开通后重新进入即可。" />
      </Card>
    );
  }

  /* D731/D732：外层多标签页（对齐 MeterSphere 接口定义页的页签条）。「接口列表」恒在且不可关，
      每条接口一枚编辑 tab（新建 tab 保存成功后才回填 defId）；+ 下拉给新建、快捷调试、关闭全部。
      编辑态只是外壳切走：页签条还在，下方让位给整页编辑器。D732：+ 钮改浅紫底描边，
      并紧跟最后一个标签页（.tp-api-tabs__list 改 flex:0 1 auto，不再把 + 挤到条尾）。 */
  const apiTabsBar = (
    <div className="tp-api-tabs" data-testid="api-outer-tabs">
        <div className="tp-api-tabs__list" role="tablist" aria-label="接口标签页">
        {apiTabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={activeKey === t.key}
            className={"tp-api-tab" + (activeKey === t.key ? " tp-api-tab--active" : "")}
            data-testid={t.kind === "list" ? "api-tab-list" : "api-tab-" + t.key}
            title={t.title}
            onClick={() => switchToTab(t.key)}
          >
            <span className="tp-api-tab__label" data-testid={"api-tab-label-" + t.key}>{t.title}</span>
            {t.kind === "edit" && (
              <span
                role="button"
                tabIndex={0}
                aria-label={"关闭 " + t.title}
                className="tp-api-tab__close"
                data-testid={"api-tab-close-" + t.key}
                onClick={(e) => { e.stopPropagation(); closeTab(t.key); }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.stopPropagation(); e.preventDefault(); closeTab(t.key);
                  }
                }}
              ><CloseOutlined /></span>
            )}
          </button>
        ))}
        </div>
        <Dropdown trigger={["click"]} menu={{
          items: [
            ...(canCreate ? [{ key: "new", label: <span data-testid="api-tab-menu-new">新建接口</span> }] : []),
            ...(canDebug && !inRecycled ? [{ key: "quick-debug", label: <span data-testid="api-tab-menu-quick-debug">快捷调试</span> }] : []),
            { key: "close-all", label: <span data-testid="api-tab-menu-close-all">关闭全部标签页</span> },
          ],
          onClick: ({ key }) => {
            if (key === "new") openEditor("new");
            if (key === "quick-debug") navigate("/api-quick-debug");
            if (key === "close-all") closeAllTabs();
          },
        }}>
          <Button type="default" className="tp-api-tabs__add" icon={<PlusOutlined />}
            data-testid="api-tab-add" aria-label="新建标签页" />
        </Dropdown>
        {/* D815：MS 接口编辑页的环境下拉在**外层页签行的最右**（改成 tab 后那一行右端是
            「KBook-本地开发环境 ▾」），不在编辑页里的操作条上。只在编辑态渲染：列表态工具栏
            已有一枚同一 state 的 EnvSelect，放两枚会让 data-testid="env-select" 撞双节点。
            两枚共用同一个 envId，调试请求带的仍是这里选中的环境。 */}
        {editing !== null && (
          <div className="tp-api-tabs__env" data-testid="api-tabs-env">
            <EnvSelect projectId={pid} value={envId} onChange={setEnvId} width={170}
              canManage={can(perms, "env:config:update")}
              canCreate={can(perms, "env:config:create")}
              testId="api-editor-env-select" manageTestId="api-editor-env-manage" />
          </div>
        )}
      </div>
  );

  /* 满高页：左树整列、右列三视图。 */
  return (
    <>
    <div className="tp-api-tabs-shell" data-testid="api-tabs-shell">
      {editing === null && (
      /* D732：左树整列 + 右列（右列自上而下：外层页签条 → API/CASE/文档 分段 → 视图/列表）。
         页签条与分段都收进右列，左树从顶部起与页签条同排，不再被整宽页签条压到下面。 */
      <MasterDetailRow
        sideWidth={narrow ? 120 : 288}
        sideStyle={narrow ? { marginBottom: 8 } : undefined}
        resizable={!narrow} sideStorageKey="api-definition.tree.width" projectId={pid}
        dragLabel="调整模块树宽度"
        side={narrow ? (
          <>
            <Button data-testid="api-tree-drawer-open" onClick={() => setTreeDrawerOpen(true)}>模块树</Button>
            <Drawer title="模块树" placement="left" width="min(320px, 90vw)"
              open={treeDrawerOpen} onClose={() => setTreeDrawerOpen(false)} destroyOnHidden>
              {treeNode}
            </Drawer>
          </>
        ) : treeNode}
      >
      <div className="tp-api-right">
      {apiTabsBar}
      {/* D714/D731：MS 接口定义页的 API / CASE / 文档 三视图，连体分段（同 .tp-editor-tabs 的那套尺）。
          CASE 需要 api:case:read、文档需要 api:def:read 才出现；回收站是阅读面的反面，那里全藏。 */}
      <div role="tablist" className="tp-view-seg" data-testid="api-view-tabs" aria-label="接口视图">
        <button type="button" role="tab" aria-selected={apiView === "api"} data-testid="api-view-api"
          className={"tp-view-seg__btn" + (apiView === "api" ? " tp-view-seg__btn--active" : "")}
          onClick={() => setApiView("api")}>API</button>
        {canCaseRead && !inRecycled && (
          <button type="button" role="tab" aria-selected={apiView === "case"} data-testid="api-view-case"
            className={"tp-view-seg__btn" + (apiView === "case" ? " tp-view-seg__btn--active" : "")}
            onClick={() => setApiView("case")}>CASE</button>
        )}
        {canRead && !inRecycled && (
          <button type="button" role="tab" aria-selected={apiView === "doc"} data-testid="api-view-doc"
            className={"tp-view-seg__btn" + (apiView === "doc" ? " tp-view-seg__btn--active" : "")}
            onClick={() => { setDocCurrent(1); setApiView("doc"); }}>文档</button>
        )}
      </div>
      {apiView === "doc" && canRead && !inRecycled ? (
        /* D341/A18（§137.2 裁定）：站内「文档」视图——只读 pane，页码分页拉 /api-definitions/doc-page，
           每条定义画成可折叠卡片（方法+路径+描述+请求 JSON），复用 ApiDocBody 的渲染形状。
           不做服务端 HTML 导出——那是 api_doc 分享链接的活，两个出口＝两个真相源。
           current/size 独立于列表页（两套「我在第几页」各住各的），失败摊开说（docError + 重试），
           空数据才画「没有可浏览的接口文档」。D731 起从抽屉改成视图 pane，随 API/CASE 分段切换。 */
        <div className="tp-api-doc-pane" data-testid="api-doc-drawer">
        {docError != null ? (
          <Space size={6} style={{ marginBottom: 12 }} data-testid="api-doc-error" wrap>
            <Typography.Text className="tp-text-sm" type="secondary">文档没拉到：{docError}</Typography.Text>
            <Button size="small" type="link" data-testid="api-doc-retry" onClick={() => void loadDoc()}>重试</Button>
          </Space>
        ) : null}
        {!docError && docLoading && docRows.length === 0 && (
          <Typography.Text className="tp-text-sm" type="secondary">加载中…</Typography.Text>
        )}
        {!docError && !docLoading && docRows.length === 0 && (
          <EmptyState testId="api-doc-empty" title="没有可浏览的接口文档" />
        )}
        {/* 局部滚动交给 ScrollArea：高度吃满剩余视口，边缘渐隐 + 滚动阴影，
            不再把 overflow 写在 antd Collapse 上（那样滚到底看不出到底了）。 */}
        <ScrollArea fill label="接口文档清单，可滚动">
        <Collapse
          data-testid="api-doc-list"
          items={docRows.map((d) => ({
            key: d.id,
            label: (
              <Space size={6} wrap>
                <Tag className="tp-method-tag" color={METHOD_TAG[d.method] ?? "default"}>{d.method}</Tag>
                <Typography.Text className="tp-mono">{d.path}</Typography.Text>
                <Typography.Text type="secondary" className="tp-text-sm">{d.name}</Typography.Text>
              </Space>
            ),
            children: <ApiDocCard def={d} />,
          }))}
        />
        </ScrollArea>
        <div style={{ marginTop: 12 }}>
          <ListPager
            current={docCurrent}
            pageSize={docSize}
            total={docTotal}
            onPage={setDocCurrent}
            onPageSize={(s) => { setDocSize(s); setDocCurrent(1); }}
          />
        </div>

        </div>
      ) : apiView === "case" && canCaseRead && !inRecycled ? (
        <div className="tp-fill" data-testid="api-case-view-wrap"><ApiCaseView /></div>
      ) : (
          <ListPanel toolbar={(<>
          {/* D47-a 三件套（视图 / 高级搜索 / 列设置）。关键词框保留在 extra 里：D47-b 步4b 起
              它不再是本地子串，而是把已提交关键词以 keyword= 打到后端（name OR path 的
              SQL LIKE，大小写/声调不敏感由后端负责）；与高级搜索仍是两个入口，各打各的参数，
              不互相替代——MS 也是「快捷搜索 + 高级搜索」并存。 */}
          <ListToolbar
            projectId={pid} viewType="api"
            filter={advFilter} onFilterChange={(f) => patchFilters({ advFilter: f })}
            valueOptions={filterValueOptions}
            allColumns={API_COL_CHOICES} columnPref={effColPref} onColumnPrefChange={setColPref}
            canSaveView={can(perms, "search:view:create")}
            canDeleteView={can(perms, "search:view:delete")}
            filtersCollapsible activeFilterCount={quickActive} onResetFilters={resetQuick}
            /* 关键词是服务端契约（name/path/tags/description 四列 OR），且**必须常驻可见**：
               放进 filters 槽会被「筛选」按钮收进弹层，初次进页面看不见任何搜索框。
               打字只动 qText（受控现值），提交才进 load 依赖（kw）。提交口恰好三个：
               Enter、放大镜钮、allowClear 清空——antd 5.29 的 Input.Search 把三条路径都汇进
               onSearch（clear 图标点击也以 source:'clear' 触发它）。第一个入参是 antd 给的
               当前值（clear 路径上是空串），不读闭包里的 qText——onChange 里**绝不**发请求。
               空/纯空白提交 = 不带 keyword 参数。 */
            lead={(
              // 搜的时候说的是列名：接口名称 / 路径 / 标签 / 描述。不写 ID：后端 keyword 只 OR
              // name/path/tags/description 四列（api_test/services.py:641-648），编号检索那儿没登记。
              <Input.Search data-testid="api-search" allowClear style={{ width: 240 }}
                placeholder="搜索接口名称/路径/标签/描述" value={qText}
                onChange={(e) => setQText(e.target.value)}
                onSearch={(v) => patchFilters({ kw: v.trim() })} />
            )}
            filters={(<>
            {/* D286：标签精确筛选——与关键词各打各的参数（关键字搜标签是包含，
                这里「就这一档」精确），两个口都保留 */}
            <Input.Search data-testid="api-tags-filter" allowClear style={{ width: 160 }}
              placeholder="标签（精确）" value={tagText}
              onChange={(e) => setTagText(e.target.value)}
              onSearch={(v) => patchFilters({ tag: v.trim() })} />
            {versionOpts.length > 0 && (
              <Select allowClear data-testid="api-version-filter" style={{ width: 150 }}
                placeholder="版本" value={versionFilter}
                options={versionOpts.map((v) => ({
                  value: v.id, label: v.name + (v.latest ? "（最新）" : ""),
                }))}
                onChange={(v) => { setGvVersion(v ?? null); setCurrent(1); }} />
            )}
            <EnvSelect projectId={pid} value={envId} onChange={setEnvId} width={170}
              canManage={can(perms, "env:config:update")} canCreate={can(perms, "env:config:create")} />
            {/* D333：「我关注的」与关键词/模块并列的视图轴（回收站视图里没有星，按钮也不出现）。 */}
            {!inRecycled && (
              <Button data-testid="api-followed-only" type={followedOnly ? "primary" : "default"}
                onClick={() => patchFilters({ followedOnly: !followedOnly })}>
                我关注的
              </Button>
            )}
            </>)}
            extra={(<>
            {/* 动作在右：刷新/导入/导出是次要动作，主按钮「创建接口」恒在最右。 */}
            <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
              data-testid="api-reload" onClick={() => void reload()} /></Tooltip>
            {/* D714：MS 头部命令里的「快捷调试」。本仓调试台在 /api-quick-debug（app.tsx:183），
                这里只是一个入口；那位页面自己用 api:debug:run 整页锁死，所以缺位不渲染这枚钮
                （同无权限按钮不渲染的口径）。回收站视图不出现（阅读/恢复面，不去发请求）。 */}
            {canDebug && !inRecycled && (
              <Tooltip title="快捷调试">
                <Button icon={<PlayCircleOutlined />} aria-label="快捷调试" data-testid="api-quick-debug"
                  onClick={() => navigate("/api-quick-debug")} />
              </Tooltip>
            )}
            {((canCreate || canRead) && !inRecycled) && (
              <Dropdown trigger={["click"]} menu={{
                items: [
                  ...(canCreate ? [{ key: "import", label: <span data-testid="api-import">导入</span> }] : []),
                  // D1045：导出收成子菜单，形状对齐 MS 接口定义页「更多操作」→「导出」→
                  // 「导出 MeterSphere 格式 / 导出 Swagger3.0 格式」。本仓后端只有 OpenAPI3
                  // （= MS 的 Swagger3.0 格式，POST /api-export）与 JMeter JMX（POST /api-jmx-export）
                  // 两个导出口，没有 MS 格式导出端点——只列真能工作的两种，不摆点了就 404 的假项。
                  ...(canRead ? [{
                    key: "export-group",
                    label: <span data-testid="api-export-group">导出</span>,
                    children: [
                      { key: "export", label: <span data-testid="api-export">导出 Swagger3.0 格式（全量）</span> },
                      { key: "export-jmx", label: <span data-testid="api-export-jmx">导出 JMX 格式（全量）</span> },
                    ],
                  }] : []),
                ],
                onClick: ({ key }) => {
                  if (key === "import") setImportOpen(true);
                  if (key === "export") void exportDefs(null);
                  if (key === "export-jmx") void exportJmx(null);
                },
              }}>
                <Tooltip title="更多操作"><Button icon={<MoreOutlined />} aria-label="更多操作"
                  data-testid="api-more" loading={exporting} /></Tooltip>
              </Dropdown>
            )}
            {canCreate && !inRecycled && (
              <Button type="primary" icon={<PlusOutlined />} data-testid="api-new"
                onClick={() => openEditor("new")}>创建接口</Button>
            )}
            </>)}
          />
          {/* 批量条（1E T5 补完）已收进行首竖排 ⋮ 的菜单（2026-12-11）：见 apiBatchMenu。
              选中才出现，[导出选中] 把 ids 原样带进 /api-export；全量导出走顶栏独立按钮，
              两者不共用一个按钮位，杜绝「以为选了其实全量」。 */}
          {/* 刻意不给 ×：与 scenes/uiCases 同口径——关掉这条会把「接口没取到」擦成
              「还没有接口，点右上角新建」，还能把上一批旧行说成「共 N 条」。 */}
          {/* D-4：403 与真失败分两条标题（CaseList.tsx:1048-1051 同型：标题说事实类别，
              描述给可执行的结论）。403 时标题再说「加载失败」就是把缺权限演成等一会儿
              就好——那正是本条要修的病。 */}
          {loadError && (
            <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="api-def-load-error"
              message={loadDenied ? "没有接口列表的读取权限" : "接口列表加载失败"} description={loadError} />
          )}
          </>)}>
          <AdminTable<ApiDef> rowKey="id" loading={loading} dataSource={defs}
            dragSort={canUpdate && !inRecycled && defs.length > 1
              ? { rowId: (r) => r.id, onReorder: moveTo, testIdPrefix: "api-def" } : undefined}
            batchMenu={apiBatchMenu}
            // 列设置在工具条（allColumns/columnPref 三个 props），不走 ProTable 的
            // options.setting：那会让 ProTable 在卡片顶边多造一条只放一个齿轮的空工具栏。
            options={false}
            rowSelection={(!inRecycled && canRead) || (inRecycled && canUpdate) ? {
              selectedRowKeys: selected,
              // D398：手动勾/取消 = 退出「所有数据」模式
              onChange: (keys) => { selAllRef.current = false; setSelAll(false); setSelected(keys.map(String)); },
              preserveSelectedRowKeys: false,
              columnWidth: SELECT_COL_WIDTH_SCOPE,
              columnTitle: (
                <SelectScopeTitle testIdPrefix="api"
                  allSelected={selAll}
                  pageAll={defs.length > 0 && defs.every((r) => selected.includes(r.id))}
                  pageSome={defs.some((r) => selected.includes(r.id))}
                  visibleCount={defs.length} totalCount={total} busy={selAllBusy}
                  onToggle={(on) => pickVisible(on)}
                  onPickVisible={(on) => pickVisible(on)}
                  onSelectAll={() => void selectAllData()} />
              ),
            } : undefined}
            locale={{ emptyText: loadError ? (
              <EmptyState variant="error" title="接口列表没取到" desc="以上方的加载失败提示为准。" />
            ) : (
              <EmptyState
                variant={!shownRecycled && isFiltered ? "filtered" : "first"}
                // D134（api 站点，台账「复用 D134」）：表渲染的就是服务端筛后的那一页，
                // 空表只说明「当前条件下后端没给行」。归因链照真实筛选态走：高级搜索排最前
                // （打到后端的那一层不摘掉，关键词与模块怎么调都是空）；有关键词怪关键词；
                // 只剩模块筛选怪模块（未分类行 module_id=null，摘掉模块筛选即在「全部接口」里看见）。
                // D47-b 续：归因读的全是**已提交**的筛选（kw 不是 qText、模块子树、advFilter）——
                // 输入框里没敲回车的那半截关键词不许替用户背锅。
                title={shownRecycled ? "回收站是空的"
                  : hasAdv ? "当前高级搜索条件筛掉了全部接口（点上方条件条可清空）"
                    : kw.trim() ? "没有匹配的接口，换个关键词试试"
                      : moduleId ? "这个模块下没有接口（换个模块或看「未分类」）"
                        // D417（规范 §8）：`first` 空态自带主行动，不再只写「点右上角新建」。
                        // 无 api:def:create 的人那里那枚钮压根不在 DOM，指路就是假门——所以
                        // 主钮只在 canCreate 分支画，且复用工具栏那枚的**同一个** openEditor("new")。
                        // 无权限分支整串逐字保留（诚实权限文案是既有契约）。
                        : canCreate ? "还没有接口" : "还没有接口（你没有新建权限）"}
                primary={shownRecycled ? undefined
                  // 摘条件只摘**决定 variant** 的那几维（kw / advFilter / moduleId /
                  // 非默认协议）——版本、环境、「我关注的」不在谓词里，动它们等于替用户改了他没抱怨过的筛选。
                  // patchFilters 自带 setCurrent(1)，不另拼页码。
                  // 「清除筛选」不看新建权限：被自己筛空的人未必有建权，摘条件是读动作。
                  : isFiltered ? (
                    <Button size="small" data-testid="api-empty-clear"
                      onClick={() => patchFilters({ kw: "", advFilter: emptyFilter(), moduleId: null, protocol: null })}>
                      清除筛选
                    </Button>
                  ) : canCreate ? (
                    <Button type="primary" icon={<PlusOutlined />} data-testid="api-new-empty"
                      onClick={() => openEditor("new")}>新建接口</Button>
                  ) : undefined} />
            ) }}
            // 表宽由可见列现算（columnsScrollX）：D740 换轴到 MS 首屏前五列，1440 档账 900
            // （ID 96 + 接口名称 220 + 请求类型 80 + 责任人 96 + 路径 120 + 选择 88 + 操作 200）
            // 对容器实测 942；1680 实测 1124，三档都不横滚（真浏览器量过）。
            // 以前写死的 1800 是旧列全开的下限，
            // 于是「操作」被挤到屏幕外，点「详情」要先横滚。列设置能藏列，写死的数在藏列后
            // 不缩——多出来的全灌进「接口名称」列（实测撑到 916），所以这里必须是算出来的那个值。
            // fixed：auto 布局会把超出 table 宽的部分按比例摊给每一列，实测 1680 视口下 8 列各涨
            // 12.7%（请求类型 80→90、最近结果 104→117、操作 158→178）——盈余落在短列就成了空隙。
            tableLayout="fixed"
            scroll={{ x: apiScrollX }}
            columns={apiColumns}
          />
          <ListFooter
            note={<>
              {loadError ? "本次列表加载失败，本行计数不作数" : ""}
              {moduleId ? "（选中模块）" : ""}{shownRecycled ? " · 回收站视图" : ""}
            </>}
            current={current}
            pageSize={pageSize}
            total={total}
            onPage={setCurrent}
            onPageSize={setPageSize}
          />
          </ListPanel>
      )}
      </div>
      </MasterDetailRow>
      )}

      {/* D730：编辑是整页态（对齐 MS 的接口编辑页）——不画模块树与页面级 API/CASE 页签，
          也不盖抽屉：下面是左档案 300 窄栏 + 右满宽四页签。D1502：顶部那条独立操作条已并进
          右列 mainbar（页签左、动作右），与 MS 编辑页一样只有一行顶栏。 */}
      {editing !== null && (
        <>
        {apiTabsBar}
        <div className="tp-editor-page" data-testid="api-editor-page">
            <div className="tp-record-editor tp-record-editor--page">
            <aside className="tp-record-editor__side" data-testid="api-editor-side"
              // maxWidth 的 500 = 实测 mainbar 最小内容 451 + main 左右 padding 40 + 9 余量：
              // 1024 展开侧栏(页面 830)时拖到 480 会把页签/保存挤出 mainbar（scrollWidth 951>936），
              // 所以允许拖到上限也由容器让位——拖宽不该制造页面横滚。
              style={{ flexBasis: apiSideW, width: apiSideW, maxWidth: "calc(100% - 500px)" }}>
              <div className="tp-record-editor__side-head">
                <div className="tp-record-editor__pane-title">基本信息</div>
              </div>
              <div className="tp-record-editor__side-body">
                <EditorField label="接口名" required>
                  <Input data-testid="def-name" maxLength={200} value={form.name} placeholder="如：查询订单"
                    onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </EditorField>
                <EditorField label="协议" hint={editing !== "new" && !editorIsHttp ? "协议创建后不可修改" : undefined} hintTip>
                  <Select data-testid="def-protocol" style={{ width: "100%" }}
                    disabled={editing !== "new"}
                    value={editorProtocol}
                    options={protocolOptions.items.map((x) => ({
                      value: x.value,
                      // D732：与左栏顶栏的协议框同一份显示文案——HTTP 只写 HTTP，其余保词表 label
                      label: x.enabled
                        ? (x.value === "http" ? "HTTP" : x.label)
                        : x.label + "（" + x.batch + "）",
                      disabled: !x.enabled,
                    }))}
                    onChange={(v) => { setNewProtocol(v); setRawReq({}); }} />
                </EditorField>
                {editorIsHttp ? (
                  <EditorField label="路径" required hint="展示用；实际执行以右侧请求 URL 为准" hintTip>
                    <Input data-testid="def-path" maxLength={500} className="tp-mono" value={form.path}
                      placeholder="/order/{id}" onChange={(e) => setForm({ ...form, path: e.target.value })} />
                  </EditorField>
                ) : (
                  <EditorField label="请求标识" hint="由请求配置自动生成（TCP=host:port，SQL=数据源）" hintTip>
                    <Input data-testid="def-identity" readOnly className="tp-mono"
                      value={protocolIdentity(editorProtocol, rawReq)}
                      placeholder="填写右侧请求后自动生成" />
                  </EditorField>
                )}
                <EditorField label="所属模块">
                  <Select allowClear data-testid="def-module" style={{ width: "100%" }}
                    value={form.module_id ?? undefined} placeholder="未分类"
                    options={flatten(tree)} onChange={(v) => setForm({ ...form, module_id: v ?? null })} />
                </EditorField>
                {versionOpts.length > 0 && (
                  <EditorField label="版本" hint="不选则落到项目最新版本" hintTip>
                    <Select allowClear data-testid="def-version" style={{ width: "100%" }}
                      value={form.version_id ?? undefined} placeholder="最新版本"
                      options={versionOpts.map((v) => ({
                        value: v.id, label: v.name + (v.latest ? "（最新）" : ""),
                      }))}
                      onChange={(v) => setForm({ ...form, version_id: v ?? null })} />
                  </EditorField>
                )}
                {/* D400：责任人 + 状态（MS 基础信息的两项，此前只有读侧）。放版本之后、可见性
                    开关之前：上面是「这条接口是什么」的身份段，下面是「归谁、到什么程度」。 */}
                <EditorField label="责任人" hint={ownerOptions.length === 0
                  ? "成员没取到：这枚下拉是空的，不是本项目没人"
                  : "可留空：还没定人时不伪造默认指派"}
                  hintTip={ownerOptions.length > 0}>
                  <Select allowClear showSearch optionFilterProp="label" data-testid="def-owner"
                    style={{ width: "100%" }} value={form.owner_id ?? undefined} placeholder="未指派"
                    options={ownerOptions}
                    onChange={(v) => setForm({ ...form, owner_id: v ?? null })} />
                </EditorField>
                <EditorField label="状态" hint={form.status === "draft"
                  ? "草稿 = 请求还没配好；填了请求 URL 保存后自动算完整"
                  : "「完整」要求真的有请求配置，否则保存会被拒"} hintTip>
                  <Select data-testid="def-status" style={{ width: "100%" }} value={form.status}
                    options={[{ value: "draft", label: "草稿" }, { value: "complete", label: "完整" }]}
                    onChange={(v) => setForm({ ...form, status: v })} />
                </EditorField>
                {/* 可见性紧跟在「身份」字段之后：它决定这条接口对谁出现，比描述/标签更该在首屏 */}
                {editing === "new" && (
                  <div className="tp-record-editor__switch">
                    <div>
                      <div className="tp-field-label">项目内公开</div>
                      <div className="tp-field-hint">关闭后仅自己与项目管理员可见</div>
                    </div>
                    <Switch data-testid="def-public" checked={form.project_public}
                      onChange={(v) => setForm({ ...form, project_public: v })} />
                  </div>
                )}
                <EditorField label="描述">
                  <Input.TextArea data-testid="def-description" rows={3} maxLength={2000}
                    value={form.description} placeholder="这个接口是做什么的（可留空）"
                    onChange={(e) => setForm({ ...form, description: e.target.value })} />
                </EditorField>
                <EditorField label="标签" hint="回车或逗号分隔，如：回归、核心" hintTip>
                  <Select mode="tags" data-testid="def-tags" style={{ width: "100%" }}
                    value={form.tags} placeholder="回车或逗号分隔"
                    tokenSeparators={[",", "，"]}
                    onChange={(v: string[]) => setForm({ ...form, tags: v })} />
                </EditorField>
                {refs.length > 0 && (
                  <div className="tp-field">
                    <div className="tp-field-label">
                      <span>用到的变量</span>
                      <Tooltip title="取值来自所选环境；同名时请求内写死优先">
                        <span className="tp-field-tip" tabIndex={0} role="img"
                          aria-label="提示：取值来自所选环境；同名时请求内写死优先">?</span>
                      </Tooltip>
                    </div>
                    <Space size={4} wrap>
                      {refs.map((v) => (
                        <Tooltip key={v} title="取值来自所选环境；同名时请求内写死优先">
                          <Tag data-testid="def-varref">{"$" + "{" + v + "}"}</Tag>
                        </Tooltip>
                      ))}
                    </Space>
                  </div>
                )}
                <div className="tp-record-editor__side-foot">
                  「调试」只发请求、不保存；保存后可在用例与场景里引用这个接口。
                </div>
              </div>
            </aside>
            {/* D816：MS 线上编辑页左栏右缘有一条 drag-bar；这里放一条 6px 的抓取带（键盘
                可左右箭头调、双击回默认），宽度写进 inline flex-basis 覆盖 CSS 的 300 默认。 */}
            <div
              className="tp-api-side-drag"
              role="separator"
              aria-orientation="vertical"
              aria-label="拖拽调整基本信息栏宽度"
              aria-valuemin={API_SIDE_W_MIN}
              aria-valuemax={API_SIDE_W_MAX}
              aria-valuenow={apiSideW}
              tabIndex={0}
              data-testid="api-editor-side-drag"
              onPointerDown={onApiSideDragStart}
              onDoubleClick={onApiSideReset}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                  e.preventDefault();
                  const w = clampApiSideW(apiSideW + (e.key === "ArrowLeft" ? -16 : 16));
                  setApiSideW(w);
                  try { localStorage.setItem(API_SIDE_W_KEY, String(w)); } catch { /* 同上 */ }
                }
              }}
            />

            <main className="tp-record-editor__main">
              {/* D741：对齐 MS 线上编辑页的右列顶行——四格页签在左，变更记录 + 保存贴右同一行。
                  保存仍是表单控件不是权限入口（新建只给 create 时也不能把它禁用成残缺表单）。 */}
              <div className="tp-editor-mainbar" data-testid="api-editor-mainbar">
                <div className="tp-editor-tabs" role="tablist" aria-label="接口编辑页签" data-testid="api-editor-tabs">
                  {(["api", "test", "case", "mock"] as const).map((k) => (
                    <button key={k} type="button" role="tab" id={"api-editor-tab-" + k}
                      aria-controls={"api-editor-panel-" + k}
                      aria-selected={editTab === k}
                      data-testid={"api-editor-tab-" + k}
                      className={"tp-editor-tab" + (editTab === k ? " tp-editor-tab--active" : "")}
                      onClick={() => setEditTab(k)}>{k.toUpperCase()}</button>
                  ))}
                </div>
                <Space className="tp-editor-mainbar__right" size={8}>
                  {/* D1502：原先条单独占的「调试 / 保存并同步 / ×」并进 MS 那行页签条（MS 编辑页顶部
                      只有一行：左四格页签、右动作），整页少 53px 高的空条。按钮与 testid 原样不动。
                      D815：环境下拉仍在外层页签行右端，调试用的还是同一份 envId。 */}
                  {canDebug && (
                    <Button data-testid="api-debug" loading={debugging} onClick={() => void debugDraft()}>调试</Button>
                  )}
                  {debugging && (
                    <Button danger data-testid="api-debug-stop"
                      onClick={() => editorDebugAbortRef.current?.abort()}>停止等待</Button>
                  )}
                  {(canCreate || canUpdate) && (
                    <Button data-testid="api-save-sync" disabled={!canCreate && !canUpdate}
                      onClick={() => {
                        setSaveSyncVersion(null); setSaveSyncCase(false); setSaveSyncMock(false);
                        setSaveSyncRelations(false); setSaveSyncOpen(true);
                      }}>保存并同步</Button>
                  )}
                  {/* 已入库的接口才有流水可看：新建还没 id，不给一个点开才知道是空的入口。 */}
                  {editingDef && (
                    <Button type="text" icon={<HistoryOutlined />} data-testid="api-editor-changes"
                      onClick={() => setChangesOpen(true)}>变更记录</Button>
                  )}
                  <Button type="primary" data-testid="api-save" loading={saving}
                    disabled={!canCreate && !canUpdate} onClick={() => void save()}>保存</Button>
                  {/* D730：整页态没有抽屉自带的那枚 ×，这里补一枚；脏了先弹同一对确认锚点。 */}
                  <Button type="text" aria-label="关闭编辑" title="关闭编辑" data-testid="api-editor-close"
                    icon={<CloseOutlined />} onClick={requestEditorClose} />
                </Space>
              </div>
              {editTab === "api" && (
              <section className={"tp-record-editor__pane tp-record-editor__pane--fill tp-record-editor__pane--api"
                + (editorIsHttp ? " tp-record-editor__pane--api-split" : "")}
                role="tabpanel" id="api-editor-panel-api" aria-labelledby="api-editor-tab-api">
                <header className="tp-record-editor__pane-head">
                  {/* D960：MS 编辑页右列分「请求参数 / 响应内容 / 其他信息」三节纵向排，
                      章节标题逐字对齐；「请求定义」是旧叫法。 */}
                  <div className="tp-record-editor__pane-title">请求参数</div>
                  <span className="tp-record-editor__pane-sub">
                    {editorIsHttp
                      ? "URL 与参数支持 ${var}；超时单位毫秒"
                      : editorProtocol === "tcp"
                        ? "TCP 明文往返；主机/端口/内容支持 ${var}"
                        : editorProtocol === "websocket"
                          ? "WebSocket 一次往返；地址/发送内容支持 ${var}，证书与建连超时在环境里配"
                          : editorProtocol === "ssh"
                            ? "SSH 跑一条命令；连接（主机/口令/私钥）在环境「SSH 连接」里配"
                            : editorProtocol === "mqtt"
                              ? "MQTT 发布或订阅收一条；broker 与口令在环境「MQTT 连接」里配"
                              : editorProtocol === "amqp"
                                ? "AMQP 发布或取一条；broker、vhost 与口令在环境「AMQP 连接」里配"
                                : "按环境数据源执行 SQL；参数用 :name 绑定"}
                  </span>
                </header>
                <div className="tp-fill-body tp-record-editor__fill" data-testid="api-editor-req">
                  {editorIsHttp ? (
                    <RequestEditor value={draft} onChange={setDraft} fill showScripts
                      projectId={pid} canGenerateSample={canRead}
                      assertHint="断言为空时调试只发请求、不做校验；建议至少加一条状态码断言。" />
                  ) : (
                    <ProtocolRequestEditor protocol={editorProtocol} value={rawReq}
                      onChange={setRawReq} testIdPrefix="def" />
                  )}
                </div>
                {/* D960：MS 的「响应内容」是独立章节，不是请求参数里的最后一个页签。
                    从 RequestEditor 的 Tabs 里提出来，直接挂 ResponseEditor（同一个
                    req-resp 前缀，响应头/响应体/状态码三页签原样）。仍只给已同步到
                    draft 的 HTTP 协议画；用例覆盖层不挂它（存不下 response）。 */}
                {editorIsHttp && (
                  <>
                    <header className="tp-record-editor__pane-head tp-record-editor__pane-head--response">
                      <div className="tp-record-editor__pane-title">响应内容</div>
                    </header>
                    <div className="tp-record-editor__response" data-testid="api-editor-response">
                      <ResponseEditor prefix="req-resp" value={draft.response}
                        onChange={(v) => setDraft({ ...draft, response: v })} />
                    </div>
                  </>
                )}
                {/* D863：MS 编辑页右列在「请求参数」下面还有「其他信息」章节；本地此前只有详情
                    抽屉的「依赖关系」页签（D505 的注释说先放那里）。这里把同一个 ApiRelationsTab
                    搬到编辑页里，省掉「看一眼依赖得先退出编辑」这一跳。不新增后端字段：MS 这一块
                    还有「备注」子页签，本仓接口定义没有备注列，不做存不进库的空表单。 */}
                <header className="tp-record-editor__pane-head tp-record-editor__pane-head--other">
                  <div className="tp-record-editor__pane-title">其他信息</div>
                </header>
                <div className="tp-record-editor__other" data-testid="api-editor-other">
                  {editingDef ? (
                    <ApiRelationsTab def={editingDef} canEdit={canUpdate} />
                  ) : (
                    <EmptyState testId="api-editor-other-empty"
                      title="保存接口后，就能在这里维护依赖关系"
                      desc="依赖关系挂在已保存的接口上：先保存当前接口，再回来添加前置接口。"
                      primary={<Button size="small" type="primary" onClick={() => void save()}>保存当前接口</Button>} />
                  )}
                </div>
              </section>
              )}
              {editTab === "test" && (
                <section className="tp-record-editor__pane tp-record-editor__pane--fill tp-record-editor__pane--test"
                  data-testid="api-editor-test" role="tabpanel" id="api-editor-panel-test"
                  aria-labelledby="api-editor-tab-test">
              {/* 「让 Pilot 分析」的对象名：编辑既有接口用定义名，新建只有用户此刻填的名；
                  两处都为空时 DebugPanel 拿到假值 → 钮不渲染（不给点了没内容的假门）。 */}
              <DebugPanel result={result}
                subject={form.name.trim() !== "" ? form.name.trim() : null}
                requestLine={editorIsHttp
                  ? (draft.url.trim() === "" ? null : draft.method + " " + draft.url.trim())
                  : (protocolIdentity(editorProtocol, rawReq)
                    ? editorProtocol.toUpperCase() + " " + protocolIdentity(editorProtocol, rawReq)
                    : null)}
                // D497：调试通了顺手把这次响应钉成断言（MS 的「推荐JSONPath断言」）。写回的是
                // 草稿，不是库——保存才落盘，所以点错了不心疼，改完还能逐条调。
                draftAssertions={editorIsHttp ? draft.assertions : undefined}
                onApplyAssertions={editorIsHttp
                  ? (rows) => setDraft((d) => ({ ...d, assertions: rows })) : undefined} />
              {/* D529：调试通了之后的两个落库方向（对位 MS 调试页的「更新接口 / 另存为接口」）。
                  只在真有过响应时出现——没调试过就没有「这份结果」可落，画两枚空钮是假门。
                  无权限的那一枚整项不渲染（§11.5.1）；两枚都画不出时整行不画。 */}
              {result !== null && ((canUpdate && editing && editing !== "new") || canCreate) && (
                <div data-testid="debug-act-row"
                  style={{ flex: "0 0 auto", display: "flex", gap: "var(--tp-gap-sm)", marginTop: "var(--tp-gap-sm)" }}>
                  {canUpdate && editing && editing !== "new" && (
                    <Button size="small" data-testid="debug-act-update"
                      loading={saving} disabled={saving}
                      onClick={() => void updateFromDebug()}>更新接口</Button>
                  )}
                  {canCreate && (
                    <Button size="small" data-testid="debug-act-saveas"
                      loading={saving} disabled={saving}
                      onClick={() => void saveAsFromDebug()}>另存为接口</Button>
                  )}
                </div>
              )}
                </section>
              )}
              {editTab === "case" && (editingDef ? (
                <div className="tp-record-editor__pane tp-record-editor__pane--scroll"
                  data-testid="api-editor-cases" role="tabpanel" id="api-editor-panel-case"
                  aria-labelledby="api-editor-tab-case">
                  <CaseList def={editingDef} envId={envId} perms={perms}
                    onChanged={() => { void reload(); }} />
                </div>
              ) : (
                <div className="tp-record-editor__pane tp-record-editor__pane--scroll"
                  data-testid="api-editor-cases-empty" role="tabpanel" id="api-editor-panel-case"
                  aria-labelledby="api-editor-tab-case">
                  <EmptyState testId="api-editor-cases-empty-state"
                    title="保存接口后，就能在这里维护接口用例"
                    desc="用例是接口下的覆盖层：先保存当前接口，再回来新增用例。"
                    primary={<Button size="small" type="primary" onClick={() => void save()}>保存当前接口</Button>} />
                </div>
              ))}
              {editTab === "mock" && (editingDef ? (
                <div className="tp-record-editor__pane tp-record-editor__pane--scroll"
                  data-testid="api-editor-mock" role="tabpanel" id="api-editor-panel-mock"
                  aria-labelledby="api-editor-tab-mock">
                  <ApiMockTab def={editingDef} perms={perms} />
                </div>
              ) : (
                <div className="tp-record-editor__pane tp-record-editor__pane--scroll"
                  data-testid="api-editor-mock-empty" role="tabpanel" id="api-editor-panel-mock"
                  aria-labelledby="api-editor-tab-mock">
                  <EmptyState testId="api-editor-mock-empty-state"
                    title="保存接口后，就能在这里配置 Mock 规则"
                    desc="Mock 规则绑定已保存的接口：先保存当前接口，再回来添加规则。"
                    primary={<Button size="small" type="primary" onClick={() => void save()}>保存当前接口</Button>} />
                </div>
              ))}
            </main>
          </div>
        </div>
        </>
      )}

    </div>

      <ModalShell centered open={saveSyncOpen} destroyOnHidden size="sm"
        title="保存并同步到版本" okText="保存并同步" cancelText="取消"
        confirmLoading={saveSyncBusy}
        okButtonProps={{ "data-testid": "api-save-sync-ok" }}
        onOk={() => void saveAndSync()} onCancel={() => setSaveSyncOpen(false)}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          先保存当前接口，再把这条血缘复制到目标版本；该版本已有行则覆盖。可勾选把用例、MOCK、依赖关系一起同步过去。
        </Typography.Paragraph>
        <EditorField label="目标版本">
          <Select data-testid="api-save-sync-version" style={{ width: "100%" }}
            value={saveSyncVersion ?? undefined} placeholder="选择目标版本"
            options={versionOpts.map((v) => ({ value: v.id, label: v.name + (v.latest ? "（最新）" : "") }))}
            onChange={(v) => setSaveSyncVersion(v ?? null)} />
        </EditorField>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Checkbox data-testid="api-save-sync-case" checked={saveSyncCase}
            onChange={(e) => setSaveSyncCase(e.target.checked)}>同步用例（CASE）</Checkbox>
          <Checkbox data-testid="api-save-sync-mock" checked={saveSyncMock}
            onChange={(e) => setSaveSyncMock(e.target.checked)}>同步 MOCK 规则</Checkbox>
          <Checkbox data-testid="api-save-sync-relations" checked={saveSyncRelations}
            onChange={(e) => setSaveSyncRelations(e.target.checked)}>同步依赖关系</Checkbox>
        </Space>
      </ModalShell>

      {/* D741：编辑页右列顶行的「变更记录」。复用详情抽屉同一块 ChangeLogBlock（同一把 testid、
          同一套空态/错误态文案）；按 editingDef.id 给 key，换一条接口必须重新拉它自己的流水。
          D817：MS 的「变更记录」是 900px 宽的 el-dialog + 五列 el-table（ChangeHistory.vue）；
          ModalShell 四档里没有 900，最接近的 xl=960。MS 的 request 列是「详情」链接弹
          HistoryDetail，本轮不做二级弹窗，仍走表格「变更前」格里的折叠面板。 */}
      {editingDef && (
        <ModalShell centered open={changesOpen} destroyOnHidden size="xl" title="变更记录" footer={null}
          onCancel={() => setChangesOpen(false)}>
          <ChangeLogBlock key={editingDef.id} def={editingDef} />
        </ModalShell>
      )}

      {/* 详情抽屉：定义（只读 + 就地调试）/ 用例(N) / 场景引用(N)（D69，§11.4.3） */}
      <DrawerShell open={detail !== null} onClose={() => {
        setDetail(null);
        // 进场意图随抽屉一起作废：留着它，下次**点列表行**打开同一个接口还会被
        // 深链拉回「用例」页签（旧代码的 setDeepCase(false) 就是管这件事的）。
        setDeepIntent({ defId: "", tab: null, caseId: null });
      }}
        destroyOnHidden
        title={detail ? detail.name : ""}
        extra={detail && (
          <Space>
            {/* D333：抽屉里也能关注（业主从详情进来时最常做的事就是「盯着这条」）。
                人数只在后端真的回了数字时才画——undefined 是「没取到」，画 0 是谎报。 */}
            {canUpdate && detail.status !== "recycled" && (
              <Button data-testid="api-detail-follow"
                data-followed={detail.followed ? "1" : "0"}
                icon={<StarOutlined style={detail.followed
                  ? { color: "#faad14" } : { color: "#bfbfbf" }} />}
                onClick={() => void toggleFollow(detail)}>
                {detail.followed ? "已关注" : "关注"}
                {typeof detail.follower_count === "number"
                  ? "（" + detail.follower_count + " 人）" : ""}
              </Button>
            )}
            {/* 编辑既有定义走 PATCH（api:def:update），入口按同一位隐藏而非禁用（§11.5.1） */}
            {canUpdate && (
              <Button type="primary" ghost data-testid="detail-edit" icon={<EditOutlined />}
                onClick={() => openEditor(detail)}>编辑</Button>
            )}
            {canShare && detail && (
              <ShareButton projectId={pid} targetType="api_doc" targetId={detail.id}
                title={detail.name} />
            )}
            {canDelete && !inRecycled && (
              <Button danger data-testid="detail-delete" icon={<DeleteOutlined />}
                onClick={() => removeDef(detail)}>回收站</Button>
            )}
          </Space>
        )}
      >
        {detail && (
          <DetailBody def={detail} envId={envId} canDebug={canDebug} perms={perms} moduleName={moduleName}
            initialTab={deepIntent.defId === detail.id && deepIntent.tab ? deepIntent.tab : "def"}
            onChanged={() => void reload()}
            onInspectVersion={inspectVersion}
            // L-4：同一串深链带来的用例 id。抽屉的用例 Tab 落地后由 CaseList 认这一行
            // （标出来 + 滚过去）。此前 `?tab=case` 只把人丢在用例列表开头，跨页丢了
            // 「我要看哪一条」——那条信息在 ApiCaseView 的行里本来就有。
            // 判 `deepIntent.defId === detail.id`：定位意图属于带来它的那次进入，
            // 抽屉后来开到别的接口上时，那条 id 已经不是这个接口的用例了。
            locateCaseId={deepIntent.defId === detail.id ? deepIntent.caseId : null} />
        )}
      </DrawerShell>

      {/* D332 批量移动：模块落点只有「正常树 + 未分类」，回收站模块不在候选里。
          文案说清全有或全无，别让人以为会「移能移的那几条」。 */}
      <Modal centered open={moveOpen} title={"移动 " + selected.length + " 个接口到哪个模块？"}
        okText="移动" cancelText="取消" confirmLoading={moving} destroyOnHidden
        okButtonProps={{ "data-testid": "api-move-ok" }}
        onOk={() => void submitMove()} onCancel={() => setMoveOpen(false)}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          全有或全无：只要有一个接口已被回收或不存在，整批都不会移动。
        </Typography.Paragraph>
        <Select data-testid="api-move-target" style={{ width: "100%" }}
          value={moveTarget} options={moveOptions} onChange={setMoveTarget} />
      </Modal>

      {/* D670 复制接口：名称留空由后端定「源名 - 副本」（前端不自己拼「- 副本」——
          两处各拼一份，改天一侧变了就是两个名字，而重名判定只在后端一处）。
          模块候选同批量移动：只列正常树 + 未分类，外加「跟随源」作默认。 */}
      <Modal centered open={copySrc !== null}
        title={"复制接口「" + (copySrc?.name ?? "") + "」"}
        okText="复制" cancelText="取消" confirmLoading={copying} destroyOnHidden
        okButtonProps={{ "data-testid": "api-copy-ok" }}
        onOk={() => void submitCopy()}
        onCancel={() => { setCopySrc(null); setCopyName(""); setCopyModule(COPY_FOLLOW); }}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          只复制接口定义本身，不带着它下面的用例：用例是按源接口当前的字段值写的覆盖层，
          搬到一份会被改动的副本上，执行时行为就对不上了。要铺用例，到副本的用例页签里新建或复制。
        </Typography.Paragraph>
        <EditorField label="新名称">
          <Input data-testid="api-copy-name" allowClear maxLength={200}
            placeholder={"留空则为「" + (copySrc?.name ?? "") + " - 副本」"}
            value={copyName} onChange={(e) => setCopyName(e.target.value)}
            onPressEnter={() => void submitCopy()} />
        </EditorField>
        <EditorField label="落到哪个模块">
          <Select data-testid="api-copy-module" style={{ width: "100%" }}
            value={copyModule} onChange={setCopyModule}
            options={[
              { value: COPY_FOLLOW, label: "跟随源所在模块" },
              ...moveOptions,
            ]} />
        </EditorField>
      </Modal>

      {/* D698 批量复制接口：落点批次级（整批副本归置到一处），与单条复制的「跟随源」默认刻意不同。
          文案说清两件事：只复制定义不带用例；撞名/配额满的条目进失败清单逐条点名，不假装整批成功。 */}
      <Modal centered open={batchCopyOpen} title={"批量复制 " + selected.length + " 个接口"}
        okText="复制" cancelText="取消" confirmLoading={batchCopying} destroyOnHidden
        okButtonProps={{ "data-testid": "api-batch-copy-ok" }}
        onOk={() => void submitBatchCopy()} onCancel={() => setBatchCopyOpen(false)}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          只复制接口定义本身，不带着它下面的用例；撞名或配额已满的条目会单独列为失败并点名，
          其余照常复制——不会因为你勾的某一条有问题就整批不动。
        </Typography.Paragraph>
        <EditorField label="整批落到哪个模块">
          <Select data-testid="api-batch-copy-module" style={{ width: "100%" }}
            value={batchCopyModule} onChange={setBatchCopyModule}
            options={[
              { value: COPY_FOLLOW, label: "跟随各自源所在模块" },
              ...moveOptions,
            ]} />
        </EditorField>
      </Modal>

      {/* 0124 缺口 P2-9：复制版本数据——把某个源版本的用例按名搬到选中的目标定义上（对位 MS copyCaseByVersion）。
          文案说清三件事：只搬用例不搬定义；目标无同名插入、有同名覆盖；源版本必选。 */}
      <Modal centered open={copyVerOpen} title={"复制版本数据到 " + selected.length + " 个接口"}
        okText="复制" cancelText="取消" confirmLoading={copyVerBusy} destroyOnHidden
        okButtonProps={{ "data-testid": "api-copy-by-version-ok", disabled: copyVerSource === "__choose__" || (!copyVerCase && !copyVerMock) }}
        onOk={() => void submitCopyByVersion()} onCancel={() => setCopyVerOpen(false)}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          把所选源版本里的用例，按用例名搬到这几个接口上：目标没有同名用例就新增，有同名就覆盖（保留它的排序）。
          只搬用例、不搬接口定义本身；回收站里的接口会跳过并点名。
        </Typography.Paragraph>
        <EditorField label="从哪个版本复制">
          <Select data-testid="api-copy-by-version-source" style={{ width: "100%" }}
            value={copyVerSource} onChange={setCopyVerSource}
            placeholder="选择源版本"
            options={[{ value: "__choose__", label: "请选择源版本" }, ...versionOpts.map((v) => ({ value: v.id, label: v.name + (v.latest ? "（最新）" : "") }))]} />
        </EditorField>
        <Space direction="vertical" style={{ width: "100%", marginTop: 8 }}>
          <Checkbox data-testid="api-copy-by-version-case" checked={copyVerCase}
            onChange={(e) => setCopyVerCase(e.target.checked)}>复制用例（CASE）</Checkbox>
          <Checkbox data-testid="api-copy-by-version-mock" checked={copyVerMock}
            onChange={(e) => setCopyVerMock(e.target.checked)}>复制 MOCK 规则</Checkbox>
        </Space>
      </Modal>

      {/* D332 批量编辑：四项各自独立三态，「不改动」是显式 KEEP，
          版本额外有 CLEAR（解绑）——用 undefined 兼职「清除」会误删 N 行的版本。 */}
      <ModalShell centered open={editOpen} title={"批量编辑 " + selected.length + " 个接口"}
        okText="应用" cancelText="取消" confirmLoading={editBusy} destroyOnHidden size="sm"
        okButtonProps={{ "data-testid": "api-edit-ok" }}
        onOk={() => void submitEdit()} onCancel={() => setEditOpen(false)}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          只改你动过的那几项，其余保持各接口原值；全有或全无，标签是增删不是覆盖。
        </Typography.Paragraph>
        <EditorField label="可见性">
          <Select data-testid="api-edit-public" style={{ width: "100%" }} value={editPublic}
            onChange={setEditPublic}
            options={[
              { value: KEEP, label: "不改动" },
              { value: "public", label: "项目内公开" },
              { value: "private", label: "仅负责人可见" },
            ]} />
        </EditorField>
        <EditorField label="所属版本">
          <Select data-testid="api-edit-version" style={{ width: "100%" }} value={editVersion}
            onChange={setEditVersion}
            options={[
              { value: KEEP, label: "不改动" },
              { value: CLEAR, label: "解除版本绑定" },
              ...versionOpts.map((v) => ({ value: v.id, label: v.name })),
            ]} />
        </EditorField>
        <EditorField label="追加标签">
          <Input data-testid="api-edit-tags-add" value={editTagsAdd} placeholder="逗号分隔，原有标签保留"
            onChange={(e) => setEditTagsAdd(e.target.value)} />
        </EditorField>
        <EditorField label="移除标签">
          <Input data-testid="api-edit-tags-remove" value={editTagsRemove} placeholder="逗号分隔"
            onChange={(e) => setEditTagsRemove(e.target.value)} />
        </EditorField>
      </ModalShell>

      {/* 彻底删除：不可逆，§11.4.18 要求「输名称确认」；服务端同样硬校验，不靠前端拦 */}
      <ModalShell centered
        open={purge !== null} onCancel={() => { setPurge(null); setPurgeName(""); }}
        destroyOnHidden size="sm"
        title="彻底删除接口？" okText="我已确认，彻底删除" cancelText="取消"
        okButtonProps={{ danger: true, "data-testid": "purge-ok", disabled: purgeName !== (purge?.name ?? ""), loading: purging }}
        onOk={() => void purgeDef()}
      >
        <Typography.Paragraph>
          「{purge?.name}」及其
          <Typography.Text strong>全部用例</Typography.Text>
          将被物理删除，
          <Typography.Text strong>无法恢复</Typography.Text>；运行记录会保留（历史不追删）。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          输入接口名 <Typography.Text code>{purge?.name}</Typography.Text> 以确认。
        </Typography.Paragraph>
        <Input data-testid="purge-confirm" value={purgeName} autoFocus
          placeholder={purge?.name} onChange={(e) => setPurgeName(e.target.value)} />
      </ModalShell>

      {/* 回收被场景引用 409（D86）：点名引用者与命中步骤；明细可见才给 force 第二步。
          文案照抄后端 services._blocked_definition 的语义，不改口径。 */}
      <ScenarioRefsBlockModal
        subject={defBlock?.def.name ?? ""}
        details={defBlock?.details ?? null}
        testid="api-scenario-block"
        busy={defBlocking}
        maySeeRefs={can(perms, "scenario:read")}
        blurb="回收不会删除用例，但用例随接口整体不可达，这些步骤会当场解析失败（restore 后原样回来）；也可先在场景里改引用。"
        onCancel={() => setDefBlock(null)}
        onForce={() => void forceRemoveDef()}
      />

      {/* 导入向导（1E T4，§11.4.6）：三步 Steps；完成或关闭都刷一次列表 */}
      {/* versions 传的是本页已经取好的 D295 候选（与筛选下拉同源）：导入向导默认选最新版本，
          这样「导入进来的接口挂在哪个版本」在建的时候就是确定的，而不是事后批量补。 */}
      <ImportWizard projectId={pid} open={importOpen} onClose={() => setImportOpen(false)}
        versions={versionOpts} onImported={() => void reload()} />
    </>
  );
}

/** 详情抽屉内容：定义只读渲染 + 就地调试；用例 Tab 复用 CaseList 并把数量回填到 Tab 文案。 */
function DetailBody({ def, envId, canDebug, perms, initialTab = "def", onChanged, locateCaseId = null, onInspectVersion, moduleName }: {
  def: ApiDef; envId: string | null; canDebug: boolean; perms: string[];
  /** D1043：模块 id → 名的查表（父层用同一棵树算好的 map，详情行与列表「模块」列同源）。 */
  moduleName: Map<string, string>;
  initialTab?: "def" | "case" | "refs" | "mock" | "changes" | "versions"; onChanged: () => void;
  /** L-4：`?case=` 带进来的用例 id，交给用例 Tab 定位（不透传就是跨页丢上下文）。 */
  locateCaseId?: string | null;
  onInspectVersion?: (definitionId: string) => void;
}) {
  const [tab, setTab] = useState(initialTab);
  const [rows, setRows] = useState<number | null>(null);
  const [dbg, setDbg] = useState<DebugResult | null>(null);
  const [running, setRunning] = useState(false);
  const [dbgHistory, setDbgHistory] = useState<DebugResult[]>([]);
  const detailAbortRef = useRef<AbortController | null>(null);
  // 保存为用例（D81，蓝图 :1379）：按钮只在调试真出结果后出现（没跑过就没有
  // 「刚调试出来的请求」可存），且按 api:case:create 走隐藏派（D47 口径）。
  const canCreateCase = can(perms, "api:case:create");
  // 接口自带的断言条数：用例断言是**追加**在这些之后判定的（后端 case_services.py:37-41），
  // 不是替换。弹窗要说「这条用例会判几条」，只能从这里算，不能假定「0 条 = 未校验」。
  // D132：引擎对 `enabled is False` 的行不执行、不产结果行（shared/assertions.py:150-158，
  // D78 为防假绿刻意选的语义），编辑器开关（RequestEditor.tsx 的 -assert-enabled-）关掉
  // 一行它就真不判。所以「判几条」只数启用的行；未启用的单独点名报出去，不静默吞掉——
  // 计数与引擎两头必须说同一句话。
  const defAssertions = def.request?.assertions ?? [];
  const defAssertCount = defAssertions.filter((a) => a.type && a.enabled !== false).length;
  const defAssertDisabled = defAssertions.filter((a) => a.type && a.enabled === false).length;
  const [caseModal, setCaseModal] = useState(false);
  const [caseName, setCaseName] = useState("");
  const [caseSaving, setCaseSaving] = useState(false);
  // 场景引用（D69，§11.4.3 第三个 Tab）：GET /scenario-references 按 definition_id 查。
  // 真实响应只有 items（scenario_id/scenario_name/step_keys）——该端点自己 require
  // scenario:read，无权直接 403，线上不存在「明细被隐藏但数量照报」那种形状（那是
  // 内部件 scenario_case_refs 的 details_hidden，不暴露 HTTP）。所以「拉失败」必须
  // 落成可见错误 + 重试（照 adbCaseDetail 的引用区手法），绝不退化成「无引用」——
  // 查不到是谁 ≠ 没人引用（§13 纪律 1）。
  const [refs, setRefs] = useState<components["schemas"]["ScenarioReferencesOut"] | null>(null);
  const [refsError, setRefsError] = useState<string | null>(null);

  async function loadRefs(): Promise<void> {
    setRefsError(null);
    try {
      setRefs(await sceneApi.references({ project_id: def.project_id, definition_id: def.id }));
    } catch (e) {
      setRefsError(e instanceof ApiErr ? e.message : "引用清单没拉到");
    }
  }
  // 只在切到该 Tab 时拉一次（与「用例(N)」计数同款：拿到数之前 Tab 上不显示括号）；
  // 失败后不自动重拉（refsError 已可见），重试走按钮。
  useEffect(() => {
    if (tab === "refs" && refs === null && refsError === null) void loadRefs();
    // refs/refsError 只在「首次进入且无结果」时参与判断，刻意不进依赖：拉过一次就不自动重拉
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  async function runDebug(): Promise<void> {
    detailAbortRef.current?.abort();
    const ac = new AbortController(); detailAbortRef.current = ac;
    setRunning(true);
    try {
      const r = await post<DebugResult>("/api-debug", {
        project_id: def.project_id, definition_id: def.id, env_id: envId,
      }, { signal: ac.signal });
      setDbg(r);
      setDbgHistory((h) => [r, ...h].slice(0, 10));
      onChanged();
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") {
        message.info("已停止等待：调试请求已中止，后台若仍在执行会继续留在运行记录里");
      }
    } finally {
      if (detailAbortRef.current === ac) detailAbortRef.current = null;
      setRunning(false);
    }
  }

  // 保存为用例（D81，蓝图 :1379「调试按钮 → 响应面板 + [保存为用例]」）。
  // payload 口径逐字照 CaseList.save() 的新建分支（覆盖层语义的唯一实现处）：
  // · request=null = 「完全继承接口」——不预填任何覆盖键。新建入口的弹窗本就
  //   「打开即全继承」（CaseList.tsx:167 注释），这里连编辑请求的机会都不给，
  //   更该是纯继承；把接口请求抄一份存进覆盖层，接口改了用例不跟，正是覆盖层
  //   语义最容易做错的地方（CaseList.tsx 文件头）。
  // · assertions=[] = 真话：定义调试跑的是接口自带断言，用例自己一条追加断言
  //   都没有。用例列的「追加断言 0 条」、调试面板的「未校验」不变量都不破。
  // · dataset_id=null：调试没有数据集概念，编一个绑定才是假门。
  // · priority=P2：与后端 CaseCreateIn 缺省同值；弹窗文案里说出去，创建后用例可改。
  async function saveAsCase(): Promise<void> {
    const v = caseName.trim();
    if (!v) { message.warning("用例名不能为空"); return; }
    setCaseSaving(true);
    try {
      await post("/api-cases", {
        project_id: def.project_id, definition_id: def.id, name: v, priority: "P2",
        request: null, assertions: [], dataset_id: null,
      });
      message.success("用例已创建");
      setCaseModal(false);
      // 当场可见：切到用例 Tab → CaseList 挂载自拉列表，计数经 onCount 回填 Tab 文案；
      // onChanged() 让父层列表（徽标）同步一次，与 CaseList.save() 成功后的动作对齐。
      setTab("case");
      onChanged();
    } catch { /* 4xx 原话 toast 在 client（ApiErr.message = 后端信封 message）；弹窗保持打开可改名重试 */ }
    finally { setCaseSaving(false); }
  }

  return (
    <div data-testid="api-detail-drawer">
      <Space style={{ marginBottom: 12 }} wrap>
        <Tag className="tp-method-tag" color={METHOD_TAG[def.method] ?? "default"}>{def.method}</Tag>
        <Typography.Text className="tp-mono">{def.path}</Typography.Text>
        <StatusDot tone={(STATUS_TAG[def.status] ?? { tone: "muted" as const, label: def.status }).tone}>
          {(STATUS_TAG[def.status] ?? { tone: "muted" as const, label: def.status }).label}
        </StatusDot>
        <Typography.Text type="secondary">v{def.version}</Typography.Text>
        {/* 「仅自己可见」是假话：visibility.py:13-25 的 _is_project_admin（系统管理员，
            或 perms 命中 api:*:delete / *:delete —— PROJECT_ADMIN 的 ["*","-system:*"] 正命中）
            全见私有行，本文件 :512 的开关文案说的才是同一套口径。 */}
        <Typography.Text type="secondary">
          {def.project_public ? "项目公开" : "私有（仅自己与项目管理员可见）"}
        </Typography.Text>
      </Space>
      <Space style={{ marginBottom: 12 }}>
        <Button size="small" type={tab === "def" ? "primary" : "default"}
          data-testid="detail-tab-def" onClick={() => setTab("def")}>定义</Button>
        <Button size="small" type={tab === "case" ? "primary" : "default"}
          data-testid="detail-tab-case" onClick={() => setTab("case")}>
          用例{rows != null ? "(" + rows + ")" : ""}
        </Button>
        <Button size="small" type={tab === "refs" ? "primary" : "default"}
          data-testid="detail-tab-refs" onClick={() => setTab("refs")}>
          场景引用{refs != null ? "(" + refs.items.length + ")" : ""}
        </Button>
        {/* G14：MS 的单接口详情有 MOCK 页签。这里不加权限条件——ApiMockTab 自己按
            mock:mock:read 渲染 locked 态（它内部 :255），藏起把手反而让人以为本仓没有这功能。 */}
        <Button size="small" type={tab === "mock" ? "primary" : "default"}
          data-testid="detail-tab-mock" onClick={() => setTab("mock")}>MOCK</Button>
        <Button size="small" type={tab === "changes" ? "primary" : "default"}
          data-testid="detail-tab-changes" onClick={() => setTab("changes")}>变更记录</Button>
        <Button size="small" type={tab === "versions" ? "primary" : "default"}
          data-testid="detail-tab-versions" onClick={() => setTab("versions")}>版本历史</Button>
      </Space>
      {/* D282：描述与标签（与列表两列同源）。空画「—」，不藏行——详情是这条接口的完整档案。 */}
      <Descriptions size="small" column={1} style={{ marginBottom: 12 }}
        items={[
          // D1043：MS 接口编辑页「基础信息」是 名称 / 责任人 / 模块 / 状态 / 标签 / 描述 六格。
          // 我方只读详情只画了 版本 / 标签 / 描述，责任人、模块、状态三格没有——读一条接口
          // 不知道它归谁、在哪个模块、什么状态，详情就不是「这条接口的完整档案」。这里补三格，
          // 口径逐字同列表列（同一份 owner_name、同一份 moduleName map、同一份 STATUS_TAG）：
          //  · 责任人：owner_id 为 null = 真没填 →「—」；owner_id 有值但 owner_name 为 null =
          //    账号已删 →「已删除 <短id>」，不画「—」（同列表 :1897 的账）。
          //  · 模块：module_id 为空 →「—」；查不到（模块被回收）→「已回收模块」，不画裸 uuid。
          //  · 状态：走 STATUS_TAG + StatusDot（与列表「接口状态」同词表）。
          { key: "owner", label: "责任人", children: !def.owner_id ? (
            <Typography.Text type="secondary" data-testid="detail-owner">—</Typography.Text>
          ) : (
            <span data-testid="detail-owner">{def.owner_name
              ?? ("已删除 " + def.owner_id.slice(0, 8))}</span>
          ) },
          { key: "module", label: "模块", children: def.module_id ? (
            <Tag data-testid="detail-module">{moduleName.get(def.module_id) ?? "已回收模块"}</Tag>
          ) : <Typography.Text type="secondary" data-testid="detail-module">—</Typography.Text> },
          { key: "status", label: "状态", children: (() => {
            const t = STATUS_TAG[def.status] ?? { tone: "muted" as const, label: def.status };
            return <StatusDot testId="detail-status" tone={t.tone}>{t.label}</StatusDot>;
          })() },
          // D295：版本归属要看得见，否则筛选下拉就是一枚「选了也不知道筛走了谁」的钮。
          // 口径同 functionalCaseDetail.tsx:338：没绑版本说「未绑版本」，不画「—」
          // （「—」在这份详情里被读成「这一栏还没有值」，而版本是可以真没绑的）。
          { key: "ver", label: "版本", children: def.version_name
            ? <Tag data-testid="detail-version">{def.version_name}</Tag>
            : <Typography.Text type="secondary" data-testid="detail-version">未绑版本</Typography.Text> },
          { key: "tags", label: "标签", children: (def.tags ?? []).length ? (
            <Space size={4} wrap data-testid="detail-tags">
              {(def.tags ?? []).map((t) => <Tag key={t}>{t}</Tag>)}
            </Space>
          ) : <Typography.Text type="secondary" data-testid="detail-tags">—</Typography.Text> },
          { key: "desc", label: "描述", children: def.description
            ? <span data-testid="detail-description">{def.description}</span>
            : <Typography.Text type="secondary" data-testid="detail-description">—</Typography.Text> },
          // D1044：列表有「创建时间 / 更新时间」两列，只读详情却没有这两个时刻——详情是这条接口
          // 的完整档案，什么时候建的、最后一次什么时候动过，应当能一眼读到。两个字段与列表两列
          // 完全同源（同一个 ApiDef.created_at / updated_at，后端 ApiDefOut 已出参），不另算。
          // 口径：走 fmtTime 的 Asia/Shanghai 换算（UTC 存、东八区展示；不许截 ISO 串，见
          // shared/timefmt.ts 头注释）；空/非法 → fmtTime 回 null → 画「—」，不编假时刻。
          // 详情用秒级（同本文件 :3399 变更记录的口径「MS datetimeFormat 也是到秒」；列表列因列宽
          // 只给到分钟）。
          // 注：接口定义没有「创建人」可画——ApiDefOut 无此键，库里 api_definition.created_by
          // 列全为 NULL 且创建入口从未写值（D1044 查库证实），不拿 owner_id 冒充创建人。
          { key: "created", label: "创建时间", children: (
            <Typography.Text className="tp-text-sm" type="secondary" data-testid="detail-created">
              {fmtTime(def.created_at) ?? "—"}
            </Typography.Text>) },
          { key: "updated", label: "更新时间", children: (
            <Typography.Text className="tp-text-sm" type="secondary" data-testid="detail-updated">
              {fmtTime(def.updated_at) ?? "—"}
            </Typography.Text>) },
        ]} />
      {tab === "def" && (
        <div data-testid="detail-def">
          <Space style={{ marginBottom: 12 }}>
            {canDebug && (
              <Button type="primary" data-testid="detail-run" loading={running}
                onClick={() => void runDebug()}>用当前环境调试</Button>
            )}
            {running && (
              <Button danger data-testid="detail-stop"
                onClick={() => detailAbortRef.current?.abort()}>停止等待</Button>
            )}
            {dbgHistory.length > 0 && (
              <Select size="small" style={{ width: 230 }} data-testid="detail-debug-history"
                value={dbg?.run_id ?? undefined} placeholder="调试历史（最近 10 次）"
                options={dbgHistory.map((r, i) => ({
                  value: r.run_id || "nohit-" + i,
                  label: (i === 0 ? "最近 · " : "") + (r.status != null ? "HTTP " + r.status : (r.ok ? "完成" : "失败"))
                    + " · " + r.elapsed_ms + " ms",
                }))}
                onChange={(rid) => {
                  const hit = dbgHistory.find((r, i) => (r.run_id || "nohit-" + i) === rid);
                  if (hit) setDbg(hit);
                }} />
            )}
            <Typography.Text className="tp-text-sm" type="secondary">
              调试会发真实请求并记入运行记录，不会改动定义。
            </Typography.Text>
          </Space>
          {(def.protocol ?? "http") === "http" ? (
            <RequestEditor value={toDraft(def.request)} readOnly showResponse showScripts />
          ) : (
            <ProtocolRequestEditor protocol={def.protocol ?? "http"}
              value={(def.request ?? {}) as Record<string, unknown>}
              onChange={() => { /* 只读 */ }} ro testIdPrefix="detail" />
          )}
          <DebugPanel result={dbg} subject={def.name}
            requestLine={(def.protocol ?? "http") === "http"
              ? (def.request ? def.request.method + " " + def.request.url : null)
              : (protocolIdentity(def.protocol ?? "http", (def.request ?? {}) as Record<string, unknown>)
                ? (def.protocol ?? "http").toUpperCase() + " "
                  + protocolIdentity(def.protocol ?? "http", (def.request ?? {}) as Record<string, unknown>)
                : null)} />
          {/* [保存为用例]（D81，蓝图 :1379）：挂在响应面板之后，且 dbg != null 才出现——
              没跑过调试就没有「刚调试出的请求」可存，摆个死按钮是假门；
              无 api:case:create 时整个不渲染（D47 隐藏派）。 */}
          {dbg != null && canCreateCase && (
            <div style={{ marginTop: 12 }}>
              <Button size="small" type="primary" ghost icon={<PlusOutlined />}
                data-testid="detail-save-case"
                onClick={() => { setCaseName(def.name); setCaseModal(true); }}>保存为用例</Button>
              <Typography.Text className="tp-text-sm" type="secondary" style={{ marginLeft: 8 }}>
                把本次调试的请求存为该接口下的用例（完全继承接口请求，追加断言 0 条）。
              </Typography.Text>
            </div>
          )}
          <ModalShell centered open={caseModal} onCancel={() => setCaseModal(false)} destroyOnHidden size="sm"
            title={"保存为用例 · 继承自「" + def.name + "」"}
            okText="创建" cancelText="取消"
            okButtonProps={{ "data-testid": "detail-save-case-ok", loading: caseSaving }}
            onOk={() => void saveAsCase()}>
            <div data-testid="save-case-modal">
              <Typography.Paragraph className="tp-text-sm" type="secondary">
                请求对象完全继承接口「{def.name}」（后续在用例编辑器里按键覆盖），追加 0 条断言，
                优先级默认 P2，可创建后编辑。
                <br />
                {defAssertDisabled > 0
                  // D132：接口有未启用的行时，「自带 N 条」和「没有自带断言」两句都不诚实——
                  // 前者把引擎不判的行计进「判 N 条」，后者在有 N 条停用行时仍是「未校验」的
                  // 巧合正确。逐数分开报：判几条只数启用，未启用点名说明引擎不执行不判。
                  ? `判定断言 = 接口启用 ${defAssertCount} 条 + 用例追加 0 条 = ${defAssertCount} 条；另有 ${defAssertDisabled} 条未启用，引擎不执行也不判${defAssertCount === 0 ? "——这条用例调试时会被如实标「未校验」" : ""}。`
                  : defAssertCount > 0
                    // 「未校验」那句话在接口自带断言时是假话：后端把用例断言**追加**在接口断言
                    // 之后一起判（case_services.py:37-41），所以判几条必须按接口实际条数说。
                    ? `判定断言 = 接口自带 ${defAssertCount} 条 + 用例追加 0 条 = ${defAssertCount} 条。`
                    : "该接口没有自带断言，用例也没追加——这条用例调试时会被如实标「未校验」。"}
              </Typography.Paragraph>
              <Input data-testid="save-case-name" maxLength={200} value={caseName}
                placeholder="用例名，如「已支付订单」" onChange={(e) => setCaseName(e.target.value)} />
            </div>
          </ModalShell>
        </div>
      )}
      {tab === "case" && (
        <div data-testid="detail-cases">
          {/* L-4：这一跳是定位链的最后一环。`?case=` 一路从 ApiCaseView 传到 DeepIntent
              再传到 DetailBody，若不交给 CaseList，参数就是个死串——比不带更糟，
              它让人以为自己已经落在那条用例上（同类教训见 shared/deepLink.ts 表头）。 */}
          <CaseList def={def} envId={envId} perms={perms} onCount={setRows} onChanged={onChanged}
            locateCaseId={locateCaseId} />
        </div>
      )}
      {/* 场景引用（D69，§11.4.3）：只读事实，渲染形状照 adbCaseDetail 的引用区。
          空态两种且必须可区分：items 真空 = 「还没有场景引用」；拉失败 = 错误原话 + 重试，
          绝不把「查不到」画成「没人引用」（后端 items 里没有任何「明细隐瞒」字段——该端点
          自己 require scenario:read，无权是 403 走错误分支，不是空列表）。 */}
      {tab === "refs" && (
        <div data-testid="detail-refs">
          {refsError != null ? (
            <Space size={6} data-testid="detail-refs-error">
              <Typography.Text className="tp-text-sm" type="secondary">引用清单没拉到：{refsError}</Typography.Text>
              <Button size="small" type="link" onClick={() => void loadRefs()}>重试</Button>
            </Space>
          ) : refs === null ? (
            <Typography.Text className="tp-text-sm" type="secondary">加载中…</Typography.Text>
          ) : refs.items.length === 0 ? (
            <Typography.Text className="tp-text-sm" type="secondary" data-testid="detail-refs-empty">
              还没有场景引用这个接口
            </Typography.Text>
          ) : (
            <ul className="tp-text-sm" style={{ margin: "2px 0 0", paddingLeft: 18 }}>
              {refs.items.map((it) => (
                <li key={it.scenario_id} data-testid="detail-ref">
                  <Typography.Link href={"#/scene/" + it.scenario_id}>{it.scenario_name}</Typography.Link>
                  {it.step_keys.length > 0 && (
                    <Typography.Text type="secondary">（步骤 {it.step_keys.join("、")}）</Typography.Text>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {/* G14：单接口 MOCK 规则。组件自持取数与权限（含 locked 态），这里只给页签位。 */}
      {tab === "mock" && (
        <div data-testid="detail-mock">
          <ApiMockTab def={def} perms={perms} />
        </div>
      )}
      {/* 变更记录（对齐 MS 编辑页右侧的「变更记录」）：object_change 字段级流水。 */}
      {tab === "changes" && <ChangeLogBlock def={def} />}
      {tab === "versions" && (
        <div data-testid="detail-versions">
          <VersionHistoryTab def={def} canUpdate={can(perms, "api:def:update")}
            canDelete={can(perms, "api:def:delete")} onChanged={onChanged}
            onInspect={onInspectVersion} />
        </div>
      )}
    </div>
  );
}

/** 流水里字段名的人话。表里没有的原样画——多写一个没发生的字段名，比少写一个更难查。 */
const CHANGE_FIELD_LABEL: Record<string, string> = {
  name: "接口名", status: "状态", module_id: "所属模块", project_public: "可见性",
  owner_id: "责任人", description: "描述", tags: "标签", version_id: "版本",
  request: "请求配置",
};

/** 状态与可见性在库里是原始列值，画 draft/true 是把数据库直接摊给人看。
 *  状态一律走 STATUS_TAG——和列表徽标同一份词表，两处各写一份迟早会漂。 */
function changeValue(field: string, raw: unknown): string {
  if (raw === null || raw === undefined || raw === "") return "∅";
  if (field === "status") {
    return (STATUS_TAG[String(raw)] ?? { label: String(raw) }).label;
  }
  if (field === "project_public") return raw ? "项目公开" : "私有";
  if (typeof raw === "object") return "";
  return String(raw);
}

/** D817：变更记录的五列表格，列名与列序逐字照 MS ChangeHistory.vue 的 el-table：
 *  操作时间 / 操作人 / 变更字段 / 变更前 / 变更后。一行 = 一条流水；同一条流水的多个字段
 *  在三段里逐条对齐（MS 每列各 v-for 一遍，没有 rowSpan）。
 *
 *  ① 人名**后端已经换好**（缺陷/环境流水没有 id 型字段，所以那边不需要），这里原样画；
 *     时间走 fmtTime 的 Asia/Shanghai 秒级口径（MS datetimeFormat 也是到秒）。
 *  ② MS 对 request 等 linkDatas 在「变更前/变更后」两格各画一个「详情」链接，点了弹
 *     HistoryDetail。本轮不做二级弹窗：request 仍是「变更前」格里的折叠面板（同一把
 *     detail-change-request testid），前后两份 JSON 并排看——「改了哪个头」得能逐字比。
 *     「变更后」格画「—」，不画没有点击行为的假链接。
 *  ③ 空值口径沿用本页既有冻结的「∅」（MS 是「空值」）；空态仍走 EmptyState（MS 空表
 *     也留着分页条）。
 *  ④ 列宽合计 142+68+95+180+180 = 665px，是照真浏览器实测定的：960 弹窗的内容宽 872 装得下，
 *     而 1024 视口下 70% 详情抽屉的内容宽只有 677px（再宽一点就横向滚动了，见
 *     web/.tmp/api-def2/measure-change-modal.mjs）。tableLayout="fixed" 让合计撑满表宽。 */
const CHANGE_COLUMNS: ColumnsType<ApiDefChangeRow> = [
  {
    title: "操作时间", key: "operTime", width: 142,
    render: (_: unknown, h: ApiDefChangeRow) => (
      <span data-testid="detail-change-time" className="tp-text-sm">{fmtTime(h.ts) ?? "—"}</span>
    ),
  },
  {
    title: "操作人", key: "userName", width: 68,
    render: (_: unknown, h: ApiDefChangeRow) => (
      <span data-testid="detail-change-actor" className="tp-text-sm">
        {(h.actor_name ?? h.actor_id?.slice(0, 8)) || "系统"}
      </span>
    ),
  },
  {
    title: "变更字段", key: "columnTitle", width: 95,
    render: (_: unknown, h: ApiDefChangeRow) => {
      const cs = h.changes ?? [];
      return (
        <>
          <Typography.Text type="secondary" className="tp-text-xs" data-testid="detail-change-action">
            改动 {cs.length} 项
          </Typography.Text>
          {cs.map((c, i) => (
            <div key={i} className="tp-text-sm">{CHANGE_FIELD_LABEL[c.field] ?? c.field}</div>
          ))}
        </>
      );
    },
  },
  {
    title: "变更前", key: "originalValue", width: 180,
    render: (_: unknown, h: ApiDefChangeRow) => (h.changes ?? []).map((c, i) => (
      c.field === "request" ? (
        <Collapse key={i} size="small" data-testid="detail-change-request"
          items={[{
            key: "req",
            label: <Typography.Text className="tp-text-sm">请求配置改了哪些</Typography.Text>,
            children: (
              <div className="tp-text-sm">
                <pre className="tp-mono" data-testid="detail-change-request-from">{
                  JSON.stringify(c.from ?? null, null, 2)}</pre>
                <pre className="tp-mono" data-testid="detail-change-request-to">{
                  JSON.stringify(c.to ?? null, null, 2)}</pre>
                <Typography.Text type="secondary" className="tp-text-sm">
                  口令与 token 在流水里就是占位「已设置」——存的时候已经脱敏，不是这里藏起来的。
                </Typography.Text>
              </div>
            ),
          }]} />
      ) : (
        <div key={i} className="tp-text-sm" data-testid="detail-change-item">
          {changeValue(c.field, c.from)}
        </div>
      )
    )),
  },
  {
    title: "变更后", key: "newValue", width: 180,
    render: (_: unknown, h: ApiDefChangeRow) => (h.changes ?? []).map((c, i) => (
      c.field === "request" ? (
        // MS 这一格是「详情」链接；不做二级弹窗，detail-change-request 已在变更前格唯一。
        <Typography.Text key={i} type="secondary" className="tp-text-sm">—</Typography.Text>
      ) : (
        <div key={i} className="tp-text-sm" data-testid="detail-change-item">
          {changeValue(c.field, c.to)}
        </div>
      )
    )),
  },
];

/** 接口定义的变更历史（`object_change` 流水，seq 最新在前）。
 *
 *  D817 起按 MS 的五列表格画（见 CHANGE_COLUMNS）：不再是「字段：旧 → 新」单行卡片。
 *  空态/错误态与本页其余读面同一套 EmptyState；数据口径不变（rows 失败不当空）。 */
function ChangeLogBlock({ def }: { def: ApiDef }) {
  const [rows, setRows] = useState<ApiDefChangeRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    setErr(null);
    try {
      const r = await get<{ items: ApiDefChangeRow[]; total: number }>(
        "/api-definitions/" + encodeURIComponent(def.id) + "/changes"
        + "?project_id=" + encodeURIComponent(def.project_id) + "&current=1&size=100");
      setRows(r.items);
      setTotal(r.total);
    } catch (e) {
      setRows(null);
      setErr(e instanceof ApiErr ? e.message : "变更记录没取到");
    }
  }, [def.id, def.project_id]);
  // 只在切到该 Tab 且没结果时拉一次；失败后不自动重拉（err 已可见），重试走按钮。
  // 抽屉 destroyOnHidden ⇒ 每次重新打开都重挂重拉，所以不需要外部 reloadKey。
  useEffect(() => {
    if (rows === null && err === null) void load();
    // rows/err 只参与「首次进入且无结果」的判断，刻意不进依赖：拉过一次就不自动重拉
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  return (
    <div data-testid="detail-changes">
      {err != null ? (
        // 查不到 ≠ 没改过（§13 纪律 1）：错误原话 + 重试，绝不退化成「暂无变更记录」。
        <EmptyState variant="error" compact testId="detail-changes-error"
          title={`变更记录没取到：${err}`}
          primary={<Button size="small" onClick={() => void load()}>重试</Button>} />
      ) : rows === null ? (
        <Typography.Text className="tp-text-sm" type="secondary">加载中…</Typography.Text>
      ) : rows.length === 0 ? (
        // D417 账上正当无把手：只读历史子表——变更行由字段级写入被动产生，本页没有
        // 「补一条历史」的动作；desc 只解释追溯口径，不指路去别处点具名控件。
        <EmptyState compact testId="detail-changes-empty" title="暂无变更记录"
          desc="字段级流水从变更记录功能上线后开始积累，更早的改动不会追溯出现。" />
      ) : (
        <Table<ApiDefChangeRow>
          className="tp-change-log-table"
          data-testid="detail-change-table"
          rowKey="id"
          size="small"
          tableLayout="fixed"
          columns={CHANGE_COLUMNS}
          dataSource={rows}
          // D817：MS ChangeHistory.vue 的 el-table + ms-table-pagination，pageSize=10。
          // total 是服务端的 total（本请求 size=100，上限 100 行），不是 rows.length：
          // 流水超过 100 条时榜单外还有，不能装作「共 100 条」。showTotal 的 t 是 dataSource
          // 行数，因此 total>t 时补一句「只显示前 t 条」——裁切必须说出口。
          pagination={{
            pageSize: 10,
            showSizeChanger: false,
            showTotal: (t) => (total > t
              ? `共 ${total} 条（只显示前 ${t} 条）`
              : `共 ${total} 条`),
          }}
          onRow={(h) => ({ "data-testid": "detail-change-row" } as React.HTMLAttributes<HTMLTableRowElement>)}
        />
      )}
    </div>
  );
}


export default function ApiPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-api" className="tp-fill-stack">
      {/* 项目名不再在这页复制一份：顶栏的项目切换器就是当前项目，同一个名字画两遍
          （页头右上「演示商城」Tag + 顶栏下拉）只会让人以为是两件事。 */}
      <PageHead title="接口管理"
        desc="接口定义与其用例的统一入口：左侧模块树、右侧列表，命令行「调试」即产生运行记录。" />
      <ProjectGate>{project ? <ApiWorkbench /> : null}</ProjectGate>
    </div>
  );
}
