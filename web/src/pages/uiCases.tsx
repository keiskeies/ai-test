// UI 用例列表页（§11.5.4，T17 交付完整版；D73 补回收站）。
// 契约（nav.spec.mjs 钉死）：根 testid `page-ui-cases` + PageHead「UI 用例」+ ProjectGate，
// 标题只登记给顶栏面包屑（正文里不再画标题块）。正常视图六列 = 名称 | 优先级 | 启用 | 最近结果 | 负责人 | 更新时间。
// 名称点击进详情编辑器（最近结果列读后端冗余列，debug 不回写——列表不会把过程演成结论）。
// 按钮按权限**隐藏不是禁用**（settings.spec 钉的手感）：无 ui:case:create 不渲染「新建用例」。
// 回收站（D73，§11.4.18）：后端 ui_case_delete / ui_case_restore / ui_case_purge
// （case_services.py:267/296/324）早已落地，界面一直没有入口——端点存在而界面藏 = 反向假门，
// 这页欠账被孪生 adbCases.tsx 文件头点过名。交互照抄兄弟页既有形状，不造第二套：
// toggle / 软删确认 / 输名彻底删除同 adbCases，「删除人/删除时间」两列的 inRecycled 守卫
// 与「正常行标删除人就是说谎」的口径同 uiElements.tsx:232-247。
// 三件套端点 uiApi 尚未收录（ui.ts 本任务只许动类型镜像），照 ModuleTree.tsx 先例直接走
// client.post——路径/请求体逐字对齐 schema.d.ts 的 ui_case_delete/restore/purge_body。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Alert, Button, Card, Input, Modal, Select, Space, Switch, Typography, message } from "antd";
import { PlusOutlined, ReloadOutlined } from "../ui/icons";
import StateView from "../ui/StateView";
import EmptyState from "../ui/EmptyState";
import ModuleTree from "../api/ModuleTree";
import type { ModNode } from "../api/ModuleTree";
import { flatten, toModNode } from "../shared/moduleTree";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, columnsScrollX, emptyFilter, isFilterEmpty } from "../shared/listFilters";
import type { ColumnChoice, FilterDoc } from "../shared/listFilters";
import { useServerList } from "../shared/useServerList";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import type { AdminTableProps } from "../ui/AdminTable";
import RowActions from "../ui/RowActions";
// F-10 接线：行菜单「查看引用」。本页传 ui_case ⇒ api/references.ts 发计划轴
// （POST /plan-case-refs）+ 场景轴（GET /ui-case-references?case_id=）两发。
import ReferencesDrawer from "../ui/ReferencesDrawer";
import SelectScopeTitle from "../ui/SelectScopeTitle";
import { SELECT_COL_WIDTH_SCOPE } from "../ui/useRowSelect";
import StatusDot, { toneOfTagColor } from "../ui/StatusDot";
import { MAX_SELECT_ALL, fetchAllIds } from "../shared/selectAll";
import ListPanel from "../ui/ListPanel";
import MasterDetail from "../ui/MasterDetail";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { get, post, ApiErr } from "../api/client";
import { uiApi, type UiCaseListRow } from "../api/ui";
import { uiSuiteApi, type UiSuiteRow } from "../api/uiSuite";
import { ScenarioRefsBlockModal, scenarioBlockOf } from "../api/CaseList";
import type { ScenarioBlockDetails } from "../api/CaseList";
import { ownerLabel, MEMBERS_FAILED, MEMBERS_LOADING, membersReady, type MemberLookup } from "../shared/ownerName";
import { fmtTime } from "../shared/timefmt";
// F-14：优先级配色（D10 的三份逐字副本之一）与「更新时间」列（D8：key 全站是 upd、
// 换算都是 fmtTime({seconds:false}) ?? "—"）收进 ui/assetColumns 一份。
import {
  ASSET_OPS_FIXED, ASSET_OPS_TITLE, ASSET_OPS_WIDTH,
  assetPriorityColumn, assetUpdatedColumn,
} from "../ui/assetColumns";
import { ListPager } from "../shared/listPagination";
import { STATUSES } from "../shared/runVocab";
import type { Page } from "../api/api";
import ModalShell from "../ui/ModalShell";
// F-11：批量「添加到测试计划」的选计划弹窗（三张列表共用同一份，见该文件头部的理由）。
import PlanPickerModal from "../ui/PlanPickerModal";

type Row = UiCaseListRow;

/** 取数轴：回站视图 / 高级条件 / 未分类 / 模块 / 套件 / 页码。memo 化后交给 useServerList。 */
type UiCasesQuery = {
  pid: string;
  inRecycled: boolean;
  filter: FilterDoc;
  unfiled: boolean;
  moduleId: string | null;
  suiteId: string | null;
  /** G04 ①-c：套件轴的「未编组」档（与 suiteId 互斥，同 Select 两态）。 */
  suiteUnfiled: boolean;
  current: number;
  pageSize: number;
};
type MemberRow = { user_id: string; account: string | null; name: string | null };


// D423：徽标读 case_count（本页资产 = 用例），字段由 shared/moduleTree.ts 的
// toModNode 归一时带过来（该函数原本裁掉分项字段，本页曾因此自写一份递归——两份归一
// 并存会让人挑错那份得到「徽标恒为 0」，已收归共用件）。计划 §D423 的「不动
// shared/moduleTree.ts」指的是 ownModuleIds/subtreeIds 的**直属过滤语义**，
// 那两函数一字未动。

// D213：列设置面板（正常视图六列）。回收站专属的「删除人/删除时间」不进面板——
// 它们只在回收站视图出现，是视图态列而不是用户可裁的常态列；操作列同理（藏了就没有入口）。
// 2026-12-03 交互规范 §7：首屏 ≤8 列（含勾选列与操作列）。「负责人/更新时间」是 P2 元信息
// （回收站视图里还要再叠删除人/删除时间两列，那时是 10 列），默认收进「更多列」，
// 列设置里勾得回来——收的是首屏密度，不是数据。
//
// F-14：首屏算式（C-3① 补 `env` 之后，逐项数）：
//   勾选(1) + 名称 + 优先级 + 启用 + 环境 + 最近结果 + 所属套件 + 操作(1) = **8**，顶格。
//   「负责人/更新时间」defaultHidden ⇒ 不计入；回收站视图另叠 2 列（那时 10 列，
//   由 C-3 的「回收站叠列也收到 8 列内」单独管，本站窄屏另有 useNarrowColumns 收列）。
// env 为什么必须在这里：`:891` 一直把它画在表上，但清单里没有它 ⇒ 用户既勾不掉也看不到
// （台账站 3.2 记为 bug）。补进来是**默认可见**——它现在就是可见的，标 defaultHidden
// 等于偷偷改变用户现在看到的东西，还会把首屏从 8 挪成 7。
const UI_CASE_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "名称" },
  { key: "priority", label: "优先级" },
  { key: "enabled", label: "启用" },
  { key: "env", label: "环境" },
  { key: "last", label: "最近结果" },
  // G04 编排：套件维度列。正常视图首屏 = 勾选(64) + 名称 + 优先级(80) + 启用(78)
  // + 最近结果(110) + 所属套件(130) + 操作(96) = 7 列，仍守 2026-12-03 §7 的 ≤8；
  // 「负责人/更新时间」维持 defaultHidden，不换进换出。
  { key: "suite", label: "所属套件" },
  { key: "owner", label: "负责人", defaultHidden: true },
  { key: "upd", label: "更新时间", defaultHidden: true },
];

// F-14 窄屏收列（口径同 api.tsx / scenes.tsx：那两个文件在 ≤1439 时各收 2 列，本站原先不收）。
// 真浏览器实测（web/.tmp/f14-geom.json，w1024 档）：本站名称列被压到 **38px**、文字竖排，
// 而 tableOverflow=0 —— 列宽被摊薄去将就容器，所以任何「测溢出」的门都抓不到它。
// 收哪两列的判据是「和 defaultHidden 同一套优先级」：负责人、更新时间本来就是本站认定可收的
// P2 元信息（上面清单里就是它两个 defaultHidden），窄屏收**同样这两列**，不出现
// 「桌面靠列设置收起、窄屏靠代码收起、两套各收各的」（简报第 3 项点名的口径分裂）。
//
// 宽度算术（`ui/AdminTable.tsx:65-70`：≥3 列写数字 width 且合计 ≥800 才自动给 CSS 保底）。
// 定宽列合计按「全部列都开着」的最坏情况算，因为列设置真能全勾回来：
//   优先级80 + 启用78 + 环境110 + 最近结果110 + 所属套件130 + 负责人110 + 更新时间150
//   + 操作96 = **864** ≥ 800 ⇒ 宽档走 AdminTable 的自动保底（864），不需要显式传数。
// 台账 D15 记的「UI 站 604」是**默认视图**（负责人/更新时间收起）那档的数，
// 那一档 604 < 800 ⇒ 没有保底 ⇒ 浏览器把名称列压到 38px，正是实测到的症状。
// 结论：**取「全开 864」当显式保底**（tableMinWidth），默认视图也吃这个数 ——
// 藏了两列却还按 864 占位会多出 260px 横向滚动。所以保底要跟着可见列走，
// 用现成的 `columnsScrollX`（api.tsx:1393 同一条尺子）按**已过 applyColumnPrefs 的可见列**
// 现算，名称列的地板取 180：w1024 档实测接口页名称列 180 是可读的（那是它收列后的值），
// 与本站容器 468 的量级相称（取 api 的 220 会把默认视图推出 300px+ 滚动）。
// ⇒ 取舍写清：本站选「出横向滚动条」而不是「继续压名称列」。压到 38px 是文字竖排，
//   属于「信息不可读」；横向滚动是可恢复的交互，且容器只有 468px（左树占 288，见报告）。
const UI_CASE_NAME_FLOOR = 180;


/** G04：套件名的降级口径（照 apiSyncSources.tsx 的 moduleLabel 先例）——
 *  未编组说「未编组」；有 id 但名字没回（后端 _name_backfill 只回填存量行的 suite_name，
 *  单测/裁剪响应可能缺键）就截断 id 加省略号，**永不现编一个名字**。 */
function suiteLabel(id: string | null | undefined, name: string | null | undefined): string {
  if (!id) return "未编组";
  return name ?? id.slice(0, 8) + "…";
}

/** G04：「未编组」在套件筛选里的保留字（同 D307 移动弹窗 module 落点的 "__unfiled__" 先例）。
 *  它**只是界面态**：buildListQuery 是唯一翻译点——下发时翻成 suite_unfiled_only=true，
 *  保留字本身绝不上线。历史教训原样保留：后端 suite_id 是等值谓词（case_services.py 只有
 *  `== payload.suite_id` 一个分支），哨兵值会被当字面 id 查不到任何行，筛选条亮着、结果
 *  却是空表 = 界面说谎。这一档如今允许存在，是因为「suite_id IS NULL」谓词按后端契约
 *  （suite_unfiled_only，对照模块轴 unfiled_only → module_id.is_(None) 的同族先例）由
 *  并行后端任务补齐——谓词没进仓前旧后端只会忽略这个未知参数（全量返回，筛子对不上数），
 *  那种「诚实」由后端交付解决，前端不许退回发哨兵的老谎。 */
const SUITE_UNFILED = "__unfiled__";

function CasesList() {
  const { project, user } = useAuth();
  const nav = useNavigate();
  // G04 ①-b：/ui/cases?suite=<id|__unfiled__> 的接手。URL 只在**首屏**读一次
  // （useRef 快照当初始值）——进页之后界面是真相，用户改筛选不与 URL 抢方向盘；
  // 反向同步（state→URL，见下方 setSp effect）保证此后任一时刻两者说的是同一句话。
  const [sp, setSp] = useSearchParams();
  const bootSuiteRef = useRef<string | null>(sp.get("suite"));
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "ui:case:create");
  // 后端权限位照 case_services.py 逐个对：delete/purge 挂 ui:case:delete，
  // restore 挂 ui:case:update（:291）——恢复不是删除，别拿 delete 位门它。
  const canUpdate = can(perms, "ui:case:update");
  const canDelete = can(perms, "ui:case:delete");
  // F-11：批量「添加到测试计划」的写门。位名与后端 plan_link_create 用的是同一枚
  // （app/modules/testplan/services.py 的 plan_link_create 注册行），不是新位。
  const canLinkAdd = can(perms, "testplan:link:create");
  // D303：模块树的管理位（与元素页同两个位：建/删。改名与移动挂 ui:module:update，
  // 在树上只有「重命名」与拖拽入口时才是必需——本页树不提供拖拽，故不单独门）。
  const canModCreate = can(perms, "ui:module:create");
  const canModDelete = can(perms, "ui:module:delete");
  // 成员表是「负责人」列的名字来源。三态而不是 {}：加载中/拉挂了都不能把人判成
  // 「非项目成员」（那是冤枉人），详见 shared/ownerName.ts。
  const [members, setMembers] = useState<MemberLookup>(MEMBERS_LOADING);
  const [inRecycled, setInRecycled] = useState(false);
  // D180：视图模板读 shownRecycled——只在取数成功那一刻跟行一起翻，失败不翻。
  // 在途/失败窗口里留着的还是正常行，模板不许先换成回收站那套（说谎窗口）。
  const [shownRecycled, setShownRecycled] = useState(false);
  // D47-b 步5a：页码分页（current/size/total）退役「拉一页 200 + 脚注猜有没有下一页」。
  // 一页只许有一个「我在第几页」的真相；默认档位 20 是 ListPager 档位表（20/50/100）里的真值。
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  // D213：高级搜索条件 + 列偏好。条件与回收站/模块等顶层开关并行（后端同一个 WHERE）。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs("ui_case", UI_CASE_COL_CHOICES.map((c) => c.key));
  // F-14：窄档（≤1439）收列开关。jsdom 的 matchMedia 桩恒 false ⇒ 既有测试看到的仍是全列集。
  const narrowCols = useNarrowColumns();
  // D303：模块树（/ui-modules 五端点早已落地，前端此前零使用——端点存在而界面没入口）。
  // 口径与元素页同一把尺子：列表后端 module_id 是**等值直属**过滤（case_services.py:189-190），
  // 树徽标也是直属数（module_services.py:100 的 count=直属元素+用例）——两边必须一起动，
  // 单边改成子树就出「徽标写 3、列表出 7」的谎（shared/moduleTree.ts 记着这笔账）。
  const [tree, setTree] = useState<ModNode[]>([]);
  const [recycledTree, setRecycledTree] = useState<ModNode[]>([]);
  const [moduleId, setModuleId] = useState<string | null>(null);
  // 「未分类」是视图入口不是模块节点（后端 unfiled_only 真布尔）。与 moduleId 互斥：
  // 两个同时在场就是两把筛子，后端 elif 只会认一个，界面上却两个都亮着。
  const [unfiled, setUnfiled] = useState(false);
  // G04：套件筛选轴（UI 两态：具名套件 suiteId / 「未编组」suiteUnfiled，互斥如
  // unfiled 与 moduleId 那对）。null/false = 不按套件筛。后端 /ui-cases 的 suite_id 是
  // **等值**过滤（case_services.py 只有 `== payload.suite_id` 一个分支），「suite_id IS
  // NULL」档由 suite_unfiled_only 谓词承担（并行后端任务补齐，同族先例 unfiled_only →
  // module_id.is_(None)）。教训原样保留：哨兵绝不上线——等值谓词会把 "__unfiled__" 当
  // 字面 id 查不到任何行，筛选条亮着、结果空表 = 界面说谎；翻译只发生在 buildListQuery
  // （见 SUITE_UNFILED 注释）。
  // 名字来源两跳：列表行自带后端回填的 suite_name（主路径），uiSuiteApi.list 兜底
  // 补选项与名字（silent——拉挂了列仍按行内字段说话，降级口径见 suiteLabel）。
  const [suiteId, setSuiteId] = useState<string | null>(
    // G04 ①-b：首屏 ?suite=<id> 直接落筛选（保留字走未编组档）；此后 URL 只跟随界面。
    () => { const b = bootSuiteRef.current; return b && b !== SUITE_UNFILED ? b : null; });
  const [suiteUnfiled, setSuiteUnfiled] = useState(() => bootSuiteRef.current === SUITE_UNFILED);
  const [suites, setSuites] = useState<UiSuiteRow[]>([]);
  // G04 ①-b：?suite=<id> 指向不存在/已回收/无权限见的套件时的诚实态——存的是那个
  // 查无此名的 boot id；套件候选到达后比对，缺位就挂降级提示而不是静默清空。
  const [bootSuiteMissing, setBootSuiteMissing] = useState<string | null>(null);
  // URL↔筛选全时镜像（strategy 见交付报告）：界面是唯一方向盘，URL 是它的实时投影，
  // replace 写回不留历史垃圾；值相同直接跳过——首屏 state 就来自 URL，第一次 effect
  // 天然是 no-op，不发空导航。
  useEffect(() => {
    const want = suiteUnfiled ? SUITE_UNFILED : suiteId;
    if ((sp.get("suite") ?? null) === want) return;
    setSp((prev) => {
      const next = new URLSearchParams(prev);
      if (want === null) next.delete("suite");
      else next.set("suite", want);
      return next;
    }, { replace: true });
  }, [suiteId, suiteUnfiled, sp, setSp]);
  // D273：批量选择（正常视图=批量回收，回收站=批量恢复）。换视图/翻页清空——批量钮只对
  // 当前可见行有意义，留着的名单按下去操作的是屏幕上看不见的行。
  const [selected, setSelected] = useState<string[]>([]);
  // F-11：批量「添加到测试计划」弹窗。open 只认这一个布尔（选中 id 直接读 selected，
  // 关窗不动它，成功路径才由 onDone 清）。
  const [planPickOpen, setPlanPickOpen] = useState(false);
  // 提交中把整组批量菜单置灰（与 batchRemoving 同一条防连点口径）。
  const [planPickBusy, setPlanPickBusy] = useState(false);
  // D396：表头「选择所有数据 / 选择可见数据」（与场景页 D291 同口径）。
  // 全选模式下翻页保留跨页全量；换筛选由下面的指纹 effect 退出并清空。
  const [selAll, setSelAll] = useState(false);
  const [selAllBusy, setSelAllBusy] = useState(false);
  const selAllRef = useRef(false);
  const selAllSigRef = useRef("");
  useEffect(() => {
    if (selAllRef.current) return; // 全选模式是显式例外：翻页不清
    setSelected([]);
  }, [inRecycled, current, pageSize, moduleId, unfiled, suiteId, suiteUnfiled]);
  /** 筛选指纹：全选只对「按下全选时的那套条件」负责；一切筛选变化都退出。
   *  G04 ①-c：suiteUnfiled 必须进指纹——漏掉它，按「未编组」按下全选后切到具名套件，
   *  跨页全选会继续按旧条件答是非题（选了屏幕上没有的行）。 */
  const filterSig = JSON.stringify([pid, inRecycled,
    isFilterEmpty(advFilter) ? null : advFilter, moduleId, unfiled, suiteId, suiteUnfiled]);
  useEffect(() => {
    if (selAllRef.current && selAllSigRef.current !== filterSig) {
      selAllRef.current = false;
      setSelAll(false);
      setSelected([]);
    }
  }, [filterSig]);
  // 筛选四轴（模块/未分类/套件/回收站）只有这一个写入口，「回第 1 页」钉在入口处——停在第 3 页
  // 换筛选，落的是新条件下无关的切片甚至空页（listPagination.tsx 注释③的 hazard；
  // 各 setState 各写各的时漏接一个 setCurrent(1) 没人拦得住，元素页同款先例）。
  const patchFilters = useCallback((p: {
    moduleId?: string | null; unfiled?: boolean; inRecycled?: boolean; suiteId?: string | null;
    suiteUnfiled?: boolean;
  }): void => {
    if ("moduleId" in p) setModuleId(p.moduleId!);
    if ("unfiled" in p) setUnfiled(p.unfiled!);
    if ("inRecycled" in p) setInRecycled(p.inRecycled!);
    if ("suiteId" in p) setSuiteId(p.suiteId!);
    if ("suiteUnfiled" in p) setSuiteUnfiled(p.suiteUnfiled!);
    setCurrent(1);
  }, []);
  // 回收站切换维持原口径（只顺手清 unfiled）：套件两轴状态留着，由 buildListQuery 的
  // 回收站守卫统一不发，回正常视图时筛选恢复——这是既有行为，本刀不改。
  const toggleRecycled = (): void => { patchFilters({ inRecycled: !inRecycled, unfiled: false }); };

  // D427：空态口径的唯一谓词（裁定 A，与 runs.tsx / api.tsx 同形）——读**已提交**的筛选值。
  // 四轴与 buildListQuery 逐条对齐：条件组（含快捷搜索的 filter.keyword）、模块、未分类、套件；
  // 回收站是视图轴不是筛选（裁定 B），不进谓词。模块/未分类/套件只对正常视图取数生效，口径同
  // buildListQuery 的注释——回收站列表根本不读这几轴，说「当前筛选下没有」就是说谎。
  const isFiltered = !isFilterEmpty(advFilter)
    || (!inRecycled && (unfiled || moduleId !== null || suiteId !== null || suiteUnfiled));
  // D427：新建入口只留一个函数身份——工具栏钮与空态 CTA 共用同一个处理器、同一权限门，
  // 免得两处各抄一遍 nav 拼串，日后左树口径变了空态那枚指错模块。
  const openNewCase = (): void => {
    nav("/ui/cases/new" + (moduleId ? "?module=" + encodeURIComponent(moduleId) : ""));
  };

  // 取数交给 shared/useServerList（Batch 1，2026-12-08）：请求形状与 D47-b 步5a 逐字一致。
  const query = useMemo<UiCasesQuery>(() => ({
    pid, inRecycled, filter: advFilter, unfiled, moduleId, suiteId, suiteUnfiled, current, pageSize,
  }), [pid, inRecycled, advFilter, unfiled, moduleId, suiteId, suiteUnfiled, current, pageSize]);

  /** D396：列表条件的唯一组装点——列表取数与「选择所有数据」的翻页拉取共用。
   *  axes 由调用方给（列表取数传自己的 query 快照，全选翻页传当前 state 的同构对象）。 */
  const buildListQuery = useCallback((sizeArg: number, currentArg: number, axes: UiCasesQuery) => ({
    project_id: axes.pid, size: sizeArg, current: currentArg,
    ...(axes.inRecycled ? { recycled: true } : {}),
    ...(isFilterEmpty(axes.filter) ? {} : { filter: JSON.stringify(axes.filter) }),
    // 模块轴只对正常视图有意义（回收站行按 r.status 逐行判，模块归属不是回收视图的筛子）；
    // 未分类与 module_id 互斥，后端 elif 只认第一个，请求里也只发一个。
    // G04 ①-c：套件轴的「未编组」档是保留字面的唯一翻译点——界面里 Select 存
    // "__unfiled__"，这里翻成 suite_unfiled_only=true，哨兵本体绝不上线。互斥只发生在
    // 套件轴内部（未编组 vs 具名，同列两态）；模块轴是另一根列，照常并行下发——
    // 左树亮着 M 而请求里偷偷不发 module_id，那才是亮着不生效的假筛子。
    ...(!axes.inRecycled && axes.unfiled ? { unfiled_only: true } : {}),
    ...(!axes.inRecycled && !axes.unfiled && axes.moduleId ? { module_id: axes.moduleId } : {}),
    // 套件轴同样只对正常视图发（与上面三轴同一个守卫形状）：回收站列表不读它，
    // 若在回收站视图还带着 suite_id，「回收站是空的」就会对着一张被筛过的脸说谎。
    // qs() 会丢 null/undefined——未选时这个键根本不出现在请求里，不是 `suite_id=`。
    ...(!axes.inRecycled && axes.suiteId && !axes.suiteUnfiled ? { suite_id: axes.suiteId } : {}),
    ...(!axes.inRecycled && axes.suiteUnfiled ? { suite_unfiled_only: true } : {}),
  }), []);

  const fetchPage = useCallback(async (q: UiCasesQuery) => {
    // 请求永不带 cursor：current+cursor 同传后端直接 400，一页两把尺子正是被禁的那件事
    // 树与列表同一把 Promise.all（元素页先例）：树失败时列表也别装作没事——
    // 两边共用同一个 error，ModuleTree 的「没取到」才有正确的话可说。
    const [t, r] = await Promise.all([
      uiApi.moduleTree(q.pid, true),
      uiApi.listCases(buildListQuery(q.pageSize, q.current, q)),
    ]);
    return {
      items: r.items,
      // total 只从响应来，永不由 rows.length 客户端现攒；缺键 → null → ListPager 整块不渲染。
      total: r.total ?? null,
      side: { tree: t.tree.map(toModNode), recycled: t.recycled.map(toModNode) },
    };
  }, [buildListQuery]);

  const { rows, total, loading, error: loadError, reload, setRows } = useServerList({
    query,
    load: fetchPage,
    errorText: "用例列表加载失败",
    // onLoaded 只在最新一次成功时被调：视图模板追平点击（D180），失败不翻。
    onLoaded: (q, payload) => {
      setTree(payload.side!.tree);
      setRecycledTree(payload.side!.recycled);
      setShownRecycled(q.inRecycled);
    },
  });

  // ── 拖拽排序（2026-12-11）：把 fromId 挪到 toId 的位置，整批提交（只传本次可见的行）──
  async function moveTo(fromId: string, toId: string): Promise<void> {
    const ids = rows.map((r) => r.id);
    const from = ids.indexOf(fromId);
    const to = ids.indexOf(toId);
    if (from < 0 || to < 0 || from === to) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    try {
      await uiApi.sortCases({ project_id: pid, ids });
      await reload(); // 以服务端返回的权威序重画
      message.success("顺序已保存");
    } catch { /* toast 已在 client 弹 */ }
  }

  // ── D396：表头全选范围（复刻 MS「选择所有数据 / 选择可见数据」）───────────────
  /** 只选当前页（MS 的「选择可见数据」） */
  function pickVisible(on: boolean): void {
    selAllRef.current = false;
    setSelAll(false);
    setSelected(on ? rows.map((r) => r.id) : []);
  }
  async function selectAllData(): Promise<void> {
    setSelAllBusy(true);
    try {
      const { ids, truncated } = await fetchAllIds(
        async (cur) => {
          const page = await uiApi.listCases(buildListQuery(200, cur, query));
          return { items: page.items, total: page.total ?? null };
        },
        (r) => r.id,
      );
      selAllRef.current = true;
      selAllSigRef.current = filterSig;
      setSelAll(true);
      setSelected(ids);
      if (truncated) message.warning("一次最多全选 " + MAX_SELECT_ALL + " 条，请先用筛选缩小范围");
      else message.success("已选择当前筛选下的 " + ids.length + " 条用例");
    } catch {
      // client 已统一提示；保持原选择不动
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
  // D308：列表直切启用/停用。乐观改那一格 + 失败整页重拉——失败时留在屏上的
  // 「已停用」是假的，宁可重拉一次（与批量回收失败后 load 同口径）。
  async function toggleEnabled(id: string, next: boolean): Promise<void> {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, enabled: next } : r)));
    try {
      await uiApi.updateCase(id, {
        project_id: pid, enabled: next, steps_set: false, module_set: false, env_set: false,
      });
      message.success(next ? "已启用" : "已停用：不再允许加入计划或正式执行");
    } catch {
      await reload();
    }
  }
  // 负责人列要名字不是 id：成员表拉一次。失败如实标 failed（ownerLabel 会说「名字未取到」），
  // 不静默把 uuid 当名字摊出去——同 scenes.tsx 一起改的口径。
  useEffect(() => {
    setMembers(MEMBERS_LOADING);
    void (async () => {
      try {
        const m = await get<Page<MemberRow>>("/projects/" + encodeURIComponent(pid) + "/members", { silent: true });
        const map: Record<string, string> = {};
        for (const x of m.items) map[x.user_id] = x.name ?? x.account ?? x.user_id;
        setMembers(membersReady(map));
      } catch { setMembers(MEMBERS_FAILED); }
    })();
  }, [pid]);

  // G04：套件候选（筛选下拉 + 批量编组落点 + 名字兜底表）。include_recycled=true 一次拿
  // 两摞（uiSuites.tsx 同口径），但本页只把 normal 那摞当合法落点与选项——回收站里的
  // 套件不是筛选目标（回收的容器默认不列，编到它名下是给用例找看不见的路）。
  // silent 拉取：uiSuiteApi.list 挂了也不许把列表页拖成错误态（列的口径由行内
  // suite_name 独立撑着），只是下拉里没得选——与成员表失败走 ownerLabel 降级同哲学。
  // 权限面：端点挂 ui:suite:read（suite_services.py:99）；ui:case:read 是本页门槛，
  // 自定义角色可以只带 case 不带 suite 位，403 也走这条静默降级，不许弹错吓读者。
  useEffect(() => {
    let dead = false;
    void (async () => {
      try {
        const r = await uiSuiteApi.list(pid, true);
        if (dead) return;
        const items = r.items ?? [];
        setSuites(items);
        // G04 ①-b：消费一次首屏 ?suite=<id> 的快照，判定它是否存在。只在**真拿到
        // 正常摞**时判缺失——候选拉挂了判「不存在」是冤枉人（与 ownerLabel 三态同理）；
        // 回收摞里找得到也不豁免：本页筛选项只认正常摞（回收的容器不是筛选目标，
        // 文件头注释原话），指向回收套件的链接同样要坦白。
        const boot = bootSuiteRef.current;
        bootSuiteRef.current = null; // 一次性：判定只发生在首屏，此后不再抢方向盘
        if (boot && boot !== SUITE_UNFILED && !items.some((s) => s.id === boot)) {
          setBootSuiteMissing(boot);
        }
      } catch { if (!dead) setSuites([]); }
    })();
    return () => { dead = true; };
  }, [pid]);
  const suiteOptions = useMemo(() => suites.map((s) => ({ value: s.id, label: s.name })), [suites]);
  // G04 ①-c：筛选下拉专用——具名套件 + 「未编组」保留字收尾。批量「移入套件」的落点
  // 用的仍是纯 suiteOptions：弹窗注释早已写明未编组不是编组落点（移出走独立按钮），
  // 两拨选项刻意不同，不许顺手合并成一个 memo。
  // G04 ①-b：?suite= 递进来一个候选里没有的 id 时补一枚合成选项——antd 对没有选项的
  // 值直接渲染原始 id（一整串 UUID 顶在筛选条上），这里改按 suiteLabel 的截断口径显示
  // （没名字可给就是没名字，截 id 加省略号，永不现编）。
  const suiteFilterOptions = useMemo(() => {
    const opts = [...suiteOptions, { value: SUITE_UNFILED, label: "未编组" }];
    if (suiteId && !suiteId.startsWith(SUITE_UNFILED) && !suiteOptions.some((o) => o.value === suiteId)) {
      opts.unshift({ value: suiteId, label: suiteLabel(suiteId, undefined) });
    }
    return opts;
  }, [suiteOptions, suiteId]);
  /** 行内没带 suite_name 时的名字兜底：只认列表给过的真名，查不到交给 suiteLabel 截 id。 */
  const suiteNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of suites) m.set(s.id, s.name);
    return m;
  }, [suites]);

  // —— 回收站三件套（端点语义见 case_services.py；uiApi 未收录，走 client.post，
  //    请求体逐字对齐 ui_case_delete/restore/purge_body = {project_id[, confirm_name][, force]}） ——
  // 回收 409「被场景引用」的拦截态（D86 同款，交互与 CaseList.tsx remove/forceRemove 一致）：
  // 非空即弹窗点名引用场景，force 只对「已看见清单」的人开放（hidden 分支后端连 force 一起拦）。
  const [blocked, setBlocked] = useState<{ row: Row; details: ScenarioBlockDetails } | null>(null);
  const [blocking, setBlocking] = useState(false);

  async function doRemove(r: Row, force: boolean): Promise<boolean> {
    try {
      await post("/ui-cases/" + encodeURIComponent(r.id) + "/delete",
        { project_id: pid, ...(force ? { force: true } : {}) });
      message.success(force ? "已放入回收站（引用它的场景步骤会当场解析失败）" : "已放入回收站");
      await reload();
      return true;
    } catch (e) {
      // 被场景引用的 409 是保护不是失败：details.scenarios 点名了是谁（case_services._blocked），
      // 摆成拦截弹窗才有的可解（与 api.tsx removeDef / CaseList remove 同一套错误词汇）。
      const blk = scenarioBlockOf(e);
      if (blk && !force) setBlocked({ row: r, details: blk });
      return false;
      // 其余错误 client 已 toast
    }
  }

  // force 第二段只从拦截弹窗进来（明细被隐瞒时弹窗根本不摆这扇钮，后端同尺）。
  async function forceRemove(): Promise<void> {
    if (!blocked) return;
    setBlocking(true);
    try {
      if (await doRemove(blocked.row, true)) setBlocked(null);
    } finally { setBlocking(false); }
  }

  function removeOne(r: Row): void {
    Modal.confirm({
      centered: true,
      // 文案照 adbCases.tsx:74-76（同族页面的软删手感：可恢复 + 彻底删除要输名，两句都在）
      title: `把「${r.name}」放入回收站？`,
      // 后半句别承诺「点名」：无 scenario:read 的调用方（D37 自定义角色可带 delete 不带
      // scenario:read）拿到的 409 只报数量不说名字（ui_test/case_services.py:263 的 hidden
      // 分支）——两个分支都兑现的只有「拒绝 + 给出引用情况」，明细那句得带上权限前提。
      content: "软删，可随时恢复；彻底删除需逐字确认名称。其若被未回收场景引用会拒绝回收，并给出引用情况（引用明细要 scenario:read 才看得到）。",
      okText: "放入回收站", okButtonProps: { danger: true, "data-testid": "ui-case-del-ok" }, cancelText: "取消",
      onOk: async () => { await doRemove(r, false); },
    });
  }

  async function restoreOne(r: Row): Promise<void> {
    try {
      await post("/ui-cases/" + encodeURIComponent(r.id) + "/restore", { project_id: pid });
      message.success("已恢复");
      await reload();
    } catch { /* 回收期间名字被占 409（:307-309）：toast 说人话，不静默改名 */ }
  }

  // —— D273 批量回收/恢复（判据在后端：全有或全无；批量不提供 force，同 api.tsx D251/D252）——
  const [batchRemoving, setBatchRemoving] = useState(false);
  async function doBatchRemove(): Promise<void> {
    setBatchRemoving(true);
    try {
      await post("/ui-cases/batch-delete", { project_id: pid, case_ids: selected });
      message.success("已放入回收站（" + selected.length + " 条用例）");
      clearSel();
      await reload();
    } catch (e) {
      const blk = (e instanceof ApiErr
        ? (e.details as { blocked?: { name: string; count: number }[] } | null)
        : null)?.blocked;
      if (blk && blk.length > 0) {
        Modal.error({
          centered: true,
          title: "整批未回收：有用例被场景引用",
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
  function batchRemove(): void {
    Modal.confirm({
      centered: true,
      title: "把选中的 " + selected.length + " 条用例放入回收站？",
      content: "全有或全无：只要有一条被未回收场景引用，整批都不会删。软删，可随时恢复。",
      okText: "放入回收站", okButtonProps: { danger: true },
      onOk: doBatchRemove,
    });
  }

  const [batchRestoring, setBatchRestoring] = useState(false);
  async function doBatchRestore(): Promise<void> {
    setBatchRestoring(true);
    try {
      await post("/ui-cases/batch-restore", { project_id: pid, case_ids: selected });
      message.success("已恢复（" + selected.length + " 条用例）");
      clearSel();
      await reload();
    } catch { /* client 已 toast（名被占 409 等）；选择保留让用户改名单 */ }
    finally { setBatchRestoring(false); }
  }
  function batchRestore(): void {
    Modal.confirm({
      centered: true,
      title: "恢复选中的 " + selected.length + " 条用例？",
      content: "全有或全无：只要有一条不在回收站或名字已被占用，整批都不会恢复。",
      okText: "恢复",
      onOk: doBatchRestore,
    });
  }

  // D307：批量移动到模块（模块维度的「移动」这一半；端点 ui_case_batch_move 是全有或全无，
  // module_id 不传 = 移到未分类）。候选只列正常树 + 「未分类」——回收站里的模块不是合法落点。
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState<string>("__unfiled__");
  const [moving, setMoving] = useState(false);
  const moveOptions = [
    { value: "__unfiled__", label: "未分类" },
    ...flatten(tree),
  ];
  async function submitMove(): Promise<void> {
    setMoving(true);
    try {
      const body: Record<string, unknown> = { project_id: pid, case_ids: selected };
      if (moveTarget !== "__unfiled__") body.module_id = moveTarget;
      await post<{ moved: number }>("/ui-cases/batch-move", body);
      message.success("已移动 " + selected.length + " 条用例");
      setMoveOpen(false);
      clearSel();
      await reload();
    } catch { /* toast（404 整批不动等由 client 弹原话） */ }
    finally { setMoving(false); }
  }

  // G04：套件维度的批量编组（POST /ui-cases/batch-suite，case_services.py:864-903）。
  // 与 batch-move 逐字同纪律：全有或全无（任一 id 不存在/已回收 → 404 整批不动），
  // 回执 {moved} 是真实移动条数——提示读 moved，不拿 selected.length 冒充结论。
  // 上限：后端 UiCaseBatchSuiteIn.case_ids 是 max_length=500（schemas.py），与
  // shared/selectAll.ts 的 MAX_SELECT_ALL 同一把尺；UI 路径其实到不了 >500
  // （fetchAllIds 自己就在 500 截断并 toast），这里仍按后端合同先行拦下——
  // 拿 422 当校验器是白跑一趟网络。
  const [suiteModal, setSuiteModal] = useState(false);
  const [suiteTarget, setSuiteTarget] = useState<string | undefined>(undefined);
  const [suiteBusy, setSuiteBusy] = useState(false);
  const overSuiteCap = (): boolean => {
    if (selected.length <= MAX_SELECT_ALL) return false;
    message.warning("一次最多操作 " + MAX_SELECT_ALL + " 条（后端批量编组上限），请先用筛选缩小范围");
    return true;
  };
  /** moved 回执口径的统一句子：移入点名套件、移出说「回到未编组」（用例本身没删，
   *  与 uiSuites.tsx 的拆除/删除回执句同一口径）。 */
  function suiteReceipt(moved: number, targetName: string | null): void {
    message.success(targetName === null
      ? "已移出套件，" + moved + " 条用例回到未编组（用例本身没删）"
      : "已移入「" + targetName + "」，共 " + moved + " 条用例");
  }
  async function submitBatchSuite(): Promise<void> {
    if (!suiteTarget || overSuiteCap()) return;
    setSuiteBusy(true);
    try {
      const res = await uiSuiteApi.batchSuite(pid, selected, suiteTarget);
      suiteReceipt(res.moved, suiteNameById.get(suiteTarget) ?? suiteLabel(suiteTarget, undefined));
      setSuiteModal(false);
      clearSel();
      await reload();
    } catch { /* 全有或全无：404（整批不动）/422（重复 id）由 client toast 原话，
                 成功提示只在 await 之后——失败路径绝不演成「移了一半」 */ }
    finally { setSuiteBusy(false); }
  }
  function batchUnassignSuite(): void {
    if (overSuiteCap()) return;
    Modal.confirm({
      centered: true,
      title: "把选中的 " + selected.length + " 条用例移出套件？",
      // suite_id=null 是端点语义里的「移出」（UiCaseBatchSuiteIn 注释：不需要声明位）。
      content: "全有或全无：只要有一条已被回收或不存在，整批都不会动。移出后用例回到未编组，本身不会被删除。",
      okText: "移出套件",
      onOk: async () => {
        // 与 doBatchRemove 同处理：错误在内部吞掉（client 已 toast），成功回执走 moved；
        // 全有或全无由后端保证，前端任何失败路径都不许报「已移出」。
        try {
          const res = await uiSuiteApi.batchSuite(pid, selected, null);
          suiteReceipt(res.moved, null);
          clearSel();
          await reload();
        } catch { /* 404 整批不动等由 client 弹原话，选择保留让用户改名单 */ }
      },
    });
  }

  // F-10「查看引用」的当前行。存**行对象**而不是 id：抽屉标题那句「对象「X」正被谁引用」
  // 要显示看的是谁，拿 id 回列表里查名字是第二次真相（翻过页后就查不到了）。
  const [refsRow, setRefsRow] = useState<Row | null>(null);
  // 彻底删除：逐字输名（confirm_name != c.name → 409 name_mismatch，:338；前端 disabled 只是少跑一次腿）
  const [purge, setPurge] = useState<Row | null>(null);
  const [purgeName, setPurgeName] = useState("");
  const [purging, setPurging] = useState(false);
  async function submitPurge(): Promise<void> {
    if (!purge) return;
    setPurging(true);
    try {
      await post("/ui-cases/" + encodeURIComponent(purge.id) + "/purge",
        { project_id: pid, confirm_name: purgeName });
      message.success("已彻底删除，用例名可以重新使用");
      setPurge(null); setPurgeName("");
      await reload();
    } catch { /* name_mismatch/not_recycled 等保持弹窗打开重试（toast 已弹） */ }
    finally { setPurging(false); }
  }

  // F-14：列数组从 JSX 里提出来。**不是为了复用**，是因为「列宽保底」必须按**已经过列设置
  // 过滤的可见列**现算 —— 写在 JSX 内联的 columns 上拿不到那个中间值（口径同 api.tsx:1247：
  // 那里也先把列算成变量，再用 columnsScrollX 现算表宽）。列对象本身一字未改。
  const uiCaseAllCols: NonNullable<AdminTableProps<Row>["columns"]> = [
    { title: "名称", key: "name", dataIndex: "name", render: (v: string, r) => (
      // 回收站行名称不是链接：ui_case_get 对已回收用例回 404（case_services.py:211-212）。
      // 按**行自己**的 status 判（D180）：在途/失败窗口里后面的行还是正常行，摘链接就是说谎。
      r.status === "recycled"
        ? <span data-testid="ui-case-row-name">{v}</span>
        : (
          <Typography.Link data-testid="ui-case-row-name" onClick={() => nav("/ui/cases/" + r.id)}>
            {v}
          </Typography.Link>)
    ) },
    // §11.4.18 回收站「删除人/删除时间」两列——模板整组读 shownRecycled（D180：跟数据走），
    // 单元格再按 r.status 逐行兜底。
    // 为什么必须守卫：同一份 updated_by/updated_at 在正常行上是「最后编辑人/时间」
    // （ui_case_update 也写它们，:256），标成「删除人」就是说谎；只有回收站里每行都是
    // 回收过的，最后那次写操作才恰好是回收本身（回收落 updated_by 见 case_services.py:285），
    // 「删除人」才名副其实。口径逐字同 uiElements.tsx:232-247。
    ...(shownRecycled ? [
      // hideInSetting：这两列跟着**视图**走、不跟着偏好走。此刻 ProTable 自带齿轮被
      // AdminTable 关着所以看不见，但 F-14 之后任何人开 options 就会冒出「面板说藏、
      // 列还在」的假把手（台账站 3.2「不一致 2」点名的形状，明写要在抽模板同一次补）。
      { title: "删除人", key: "delby", width: 96, hideInSetting: true, render: (_: unknown, r: Row) => (
        // 非回收行不画（混合/陈旧数据里画了就是说谎）；查不到人落「—」，不拿 user id 冒充人名
        r.status === "recycled"
          ? <span data-testid="ui-case-recycled-by">{r.updated_by_name ?? "—"}</span>
          : <span>—</span>) },
      { title: "删除时间", key: "delat", width: 150, hideInSetting: true, render: (_: unknown, r: Row) => (
        // 换算走 shared/timefmt（§3.4-6），同元素页；非回收行不画（同删除人列）
        r.status === "recycled" ? (
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="ui-case-recycled-at">
            {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
          </Typography.Text>) : <span>—</span>) },
    ] : []),
    // key 保持本站的 "priority"（场景/设备两站是 "prio"）：统一 key 会把已存进
    // localStorage 的列偏好（tp.listCols.ui_case）判成未知列，用户的收起设置静默失效。
    assetPriorityColumn<Row>({ key: "priority" }),
    { title: "启用", key: "enabled", dataIndex: "enabled", width: 78, render: (v: boolean, r) => (
      // D308：有 update 位就直切（MS 同列手感）；没有就只读标签——不是禁用态开关
      canUpdate ? (
        <Switch size="small" checked={v} data-testid={"ui-case-enabled-" + r.id}
          onChange={(next) => void toggleEnabled(r.id, next)} />
      ) : (
        <StatusDot tone={v ? "ok" : "muted"}>{v ? "启用" : "停用"}</StatusDot>
      )) },
    // 环境列：后端列表已按 env_id 批量回填 env_name（case_services._name_backfill），
    // 之前前端没画 = 执行/调试用的环境在列表里完全不可见。执行链确实消费它
    // （debug_services 的 c.env_id），所以这一列是事实，不是装饰。
    { title: "环境", key: "env", width: 110, render: (_, r) => (
      <span data-testid={"ui-case-env-" + r.id}>
        {r.env_name ?? <Typography.Text type="secondary">未配环境</Typography.Text>}
      </span>) },
    { title: "最近结果", key: "last", width: 110, render: (_, r) => {
      if (!r.last_run_status) return <Typography.Text type="secondary">未运行</Typography.Text>;
      const m = STATUSES[r.last_run_status] ?? null;
      return <StatusDot tone={toneOfTagColor(m?.color)}>
        {m?.label ?? r.last_run_status}</StatusDot>;
    } },
    // G04「所属套件」：名字优先读行内后端回填的 suite_name（列表 IN 查询，
    // case_services.py:323-326），行内缺键才落套件列表兜底，再查不到截断 id——
    // 三档都是真名或真 id，**永不现编名字**（apiSyncSources.tsx 的降级先例）。
    // null → 「未编组」是数据口径句，不是样式占位。回收站视图照常渲染：
    // 回收行也有套件归属，这句话对它同样成立（不像删除人列会串行说谎）。
    { title: "所属套件", key: "suite", width: 130, render: (_, r) => (
      <span data-testid={"ui-case-suite-" + r.id}>
        {r.suite_id
          ? <>{suiteLabel(r.suite_id, r.suite_name ?? suiteNameById.get(r.suite_id) ?? null)}</>
          : <Typography.Text type="secondary">未编组</Typography.Text>}
      </span>) },
    { title: "负责人", key: "owner", width: 110, defaultHidden: true, render: (_, r) => (
      <span>{ownerLabel(r.owner_id, members)}</span>) },
    // 宽度 150 是本站实测值（五站现存 120/132/150/150/160 四档，统一取一档会改到
    // 别站的排版）；defaultHidden 由模板默认给（= 本站原行为，也与清单里那条对齐）。
    assetUpdatedColumn<Row>({ get: (r) => r.updated_at, width: 150 }),
    // 行操作合并（2026-12-03 交互规范 §3）：一个主操作 + ⋯，危险项只在菜单里。
    // 回收行不给主操作：ui_case_get 对已回收用例回 404（case_services.py:211-212），
    // 主操作位宁空不摆死链（与名称列在回收行降级成纯文本同一把尺子）。
    // 权限位分工不动（:40-43）：恢复挂 update、删除/彻底删除挂 delete；
    // 按钮逐行认 r.status（D180）——在途/失败时视图标记会与行脱节。
    { title: ASSET_OPS_TITLE, key: "ops", width: ASSET_OPS_WIDTH, fixed: ASSET_OPS_FIXED, render: (_, r) => (
      <RowActions testId="ui-case-row-actions"
        primary={r.status === "recycled" ? undefined : {
          label: "打开", testId: "ui-case-row-open", onClick: () => nav("/ui/cases/" + r.id),
        }}
        items={r.status === "recycled" ? [
          ...(canUpdate ? [{ key: "restore", label: "恢复", testId: "ui-case-restore",
            onClick: () => void restoreOne(r) }] : []),
          ...(canDelete ? [{
            key: "purge", label: "彻底删除", danger: true, separatorBefore: true, testId: "ui-case-purge",
            onClick: () => { setPurge(r); setPurgeName(""); },
          }] : []),
        ] : [
          // 软删进回收站，恢复/彻底删除在回收站视图里做——同 adbCases.tsx。
          // F-10「查看引用」排在「删除」之前（RowActions 的「查看 → 修改 → 危险」序）。
          // **不包 can(...)**：plan_case_refs 是 dynamic_perm=True
          // （backend/app/modules/testplan/services.py:1734-1755），任何项目成员 count 照报，
          // 缺 testplan:plan:read 只是看不到明细 —— 抽屉自己会画那句「有 N 个对象引用它，
          // 你没有读权限」。页面侧再加一道门会把「我删得掉吗」对普通成员整项藏掉。
          { key: "refs", label: "查看引用", testId: "ui-case-row-refs", onClick: () => setRefsRow(r) },
          // 危险项前一条分隔线：菜单里现在有两组动作，不再是「单项不带分隔线」那一档。
          ...(canDelete ? [{ key: "del", label: "删除", danger: true, separatorBefore: true, testId: "ui-case-del",
            onClick: () => removeOne(r) }] : []),
        ]} />
    ) },
  ];
  // 窄档先收列、再套用户偏好（顺序反了会让窄屏收掉的列被偏好逻辑请回来）。
  // 收的是 owner/upd —— 与 UI_CASE_COL_CHOICES 里那两个 defaultHidden 逐字同一套优先级。
  const uiCaseShownCols = narrowCols
    ? uiCaseAllCols.filter((c) => c.key !== "owner" && c.key !== "upd")
    : uiCaseAllCols;
  const uiCaseColumns = applyColumnPrefs(uiCaseShownCols, colPref);
  // 表宽 = 可见定宽列 + 勾选列 88 + 名称地板 180（尺子是 shared/listFilters.columnsScrollX，
  // 与 api.tsx:1393 同一把）。勾选出拖拽把手列时表实际还宽 32px，这里**故意不记**：
  // 保底少算 32px 只会让名称列多 32px 呼吸空间，方向是安全的（多算才会凭空造滚动条）。
  const uiCaseMinWidth = columnsScrollX(uiCaseColumns, SELECT_COL_WIDTH_SCOPE, UI_CASE_NAME_FLOOR);

  return (
    <>
    {/* D303：主从两栏（口径同 api.tsx / uiElements.tsx）——左模块树、右列表，
        两栏各一张吃满列高的面板卡，共用上下两条边。此前是单栏满宽表，
        模块归属只能靠「高级搜索」里的 module_id 字段猜，MS 页面的左树在这里落地。 */}
    <MasterDetail
      side={(
          <Card size="small">
            <ModuleTree
              projectId={pid} tree={tree} recycled={recycledTree}
              inRecycled={inRecycled} onToggleRecycled={() => toggleRecycled()}
              selected={moduleId}
              onSelect={(id) => patchFilters({ moduleId: id, unfiled: false })}
              onChanged={() => void reload()}
              canManage={canModDelete} canCreate={canModCreate}
              apiBase="/ui-modules" allLabel="全部用例" noun="用例"
            // D423：徽标与「全部用例」行统一读 case_count（纯用例数）。此前根行读
            // totalCount=列表 total（纯用例）、子行读 count（元素+用例合成）——业主实测
            // 「全部用例 3、KBook 线上站 12」，同一棵树两把尺子；裁定「tooltip 解释不算修」。
            // 换键后 totalCount 覆盖被 ModuleTree 跳过（树自算 Σcase_count + 未分类），
            // 这里不再传 total：列表 total 还随模块筛选漂移，当根行数字用会重新制造不同口径。
            // 树选中的过滤语义不动：module_id 仍是直属等值过滤（ownModuleIds 同口径），
            // 与徽标「直属、不含子模块」这句话依旧严丝合缝。
            countKey="case_count"
              // 徽标读 case_count = 该模块直属的未回收 UI 用例数——与本页列表同一资产、
              // 同一口径（旧文案解释的是合成数「元素 + UI 用例合计」，换键后那句话就是谎话）。
              countTip={"这个数字是这个模块下的未回收 UI 用例数（直属，不含子模块）。"
                + "与树上每一行、「全部用例」行同一个口径。"}
              // 树与列表同一把 Promise.all：失败时两边一起停，回收站视图才不会在
              // 「没取到」时画一句「回收站是空的」（元素页同款先例）。
              loadError={loadError}
              unfiledLabel="未分类"
              unfiledSelected={unfiled}
              onSelectUnfiled={() => patchFilters({ moduleId: null, unfiled: true })}
            />
          </Card>
      )}
    >
        {/* flex 基准必须是 0（不用 auto）：否则表格 max-content 会撑破行宽、整块折行。 */}
          <ListPanel toolbar={(<>
      {/* D213：D47-a 三件套（视图保存 / 高级搜索 / 列设置）铺到 UI 用例页。
          条件与回收站是两件事：后者是视图轴，开关已归左树。 */}
      <ListToolbar
        projectId={pid} viewType="ui_case"
        filter={advFilter} onFilterChange={(f) => { setAdvFilter(f); setCurrent(1); }}
        quickSearch
        allColumns={UI_CASE_COL_CHOICES}
        columnPref={colPref} onColumnPrefChange={setColPref}
        canSaveView canDeleteView
        // G04：套件就地筛选（runs.tsx 的平铺 filters 先例，不进折叠弹层）。
        // 具名套件 + 「未编组」（G04 ①-c 补上：后端 suite_unfiled_only 谓词按契约就位，
        // 见 SUITE_UNFILED 注释——当年「只有等值谓词所以不摆假选项」的禁令随谓词作废，
        // 教训本身留着：哨兵只在界面态，下发前必须翻译）。allowClear 回「不按套件筛」。
        // 回收站视图里整条不渲染：列表根本不读套件轴，留着就是亮着不生效的假筛子。
        filters={shownRecycled ? undefined : (
          <Space wrap data-testid="ui-case-filters">
            <Select allowClear showSearch optionFilterProp="label" placeholder="所属套件"
              style={{ width: 180 }}
              value={suiteUnfiled ? SUITE_UNFILED : suiteId ?? undefined}
              data-testid="ui-case-filter-suite"
              onChange={(v) => patchFilters({
                suiteId: v === SUITE_UNFILED ? null : v ?? null,
                suiteUnfiled: v === SUITE_UNFILED,
              })}
              options={suiteFilterOptions}
              notFoundContent={suites.length === 0 ? "本项目还没有套件" : undefined} />
          </Space>
        )}
        extra={(
          <>
            {/* 有模块管理权时左树「回收站」行已是唯一视图开关（两者都走 toggleRecycled）；
                无管理权时左树不画那行，这里保留唯一入口，只读成员仍能切回收站视图。 */}
            {!canModDelete && (
              <Button data-testid="ui-case-recycled" type={inRecycled ? "primary" : "default"}
                onClick={toggleRecycled}>
                {inRecycled ? "退出回收站" : "♻ 回收站"}
              </Button>
            )}
            {canCreate && !inRecycled && (
              <Button type="primary" icon={<PlusOutlined />} data-testid="ui-case-new"
                // D305：左树选着某个模块点新建 → 新用例直接落在那（详情页读 ?module=）
                onClick={openNewCase}>
                新建用例
              </Button>
            )}
          </>
        )} />
      {/* 回收站视图的一句说明：这一屏能做什么（免得用户对着回收站列表找删除入口）。 */}
      {shownRecycled && (
        <Typography.Text type="secondary" className="tp-text-sm"
          style={{ display: "block", marginBottom: 8 }}>
          回收站里的用例可恢复；彻底删除要逐字输名
        </Typography.Text>
      )}
      {/* D273 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单，不再插一条横条）：正常视图 [批量回收]，
          回收站 [批量恢复]——彻底删除仍要求逐字确认名称，不做批量。
          D307：批量项按能力显示——「移动到模块」挂 ui:case:update（不是 delete），
          所以没有删除位的成员也配看见（旧条件 canDelete 会把他能做的事一并藏掉）。 */}
      {/* 刻意不给 ×：脚注（:251）与空态都读 loadError，关掉这条会把「用例没取到」
          擦成「还没有 UI 用例」——一条能消证的错误提示，比没有提示更会骗人。 */}
      {loadError && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="ui-case-load-error"
          message="用例列表加载失败" description={loadError} />
      )}
      {/* G04 ①-b：?suite=<id> 指向查无此名（不存在/已回收/无 ui:suite:read 可见面之外）的
          套件时的诚实态。口径同 suiteLabel——查不到真名就截 id，**永不现编一个名字**，
          也永不静默清空（清空 = 悄悄改掉别人递给 URL 的筛选，表会变脸而人不知道为什么）。
          筛选保持生效：后端 suite_id 是等值谓词，按 id 过滤本身就是这个 URL 的字面语义，
          空结果配空态「当前筛选下没有 UI 用例」各说各的真话；这一条补的是「为什么不也
          名字都没有」的解释加一把清除的手。候选拉挂时不判缺失（判了就是冤枉人，
          见取数 effect 注释），所以此条只可能出现在候选真到了之后。回收站视图不画
          （套件轴根本不生效，对着一张不读筛子的脸解释筛子）。 */}
      {!inRecycled && bootSuiteMissing !== null && suiteId === bootSuiteMissing && (
        <Alert type="warning" showIcon style={{ marginBottom: 12 }} data-testid="ui-case-suite-missing"
          message={"筛选指向的套件在当前项目不可见（" + bootSuiteMissing.slice(0, 8) + "…）"}
          description="地址里带过来的套件 id 没有对应的可见名字，列表仍按这个 id 过滤；点清除回到不按套件筛的全量。"
          action={(
            <Button size="small" data-testid="ui-case-suite-missing-clear"
              onClick={() => patchFilters({ suiteId: null, suiteUnfiled: false })}>
              清除筛选
            </Button>
          )} />
      )}
      </>)}>
      <AdminTable<Row> rowKey="id" loading={loading} dataSource={rows}
        // F-14：显式列宽保底（口径同 McpTab.tsx:416 / adbDiscover.tsx:262 的既有先例）。
        // 不传的话 AdminTable 的自动保底要定宽合计 ≥800 才生效，而本站默认视图只有 604
        // （台账 D15），于是 w1024 实测名称列被压到 38px、文字竖排。
        tableMinWidth={uiCaseMinWidth}
        dragSort={canUpdate && !inRecycled && rows.length > 1
          ? { rowId: (r) => r.id, onReorder: moveTo, testIdPrefix: "ui-case" } : undefined}
        pagination={false}
        batchMenu={selected.length === 0 ? null : {
          count: selected.length,
          totalCount: total,
          scope: selAll ? "all" : "page",
          onSelectAll: selAll ? undefined : () => void selectAllData(),
          onClear: clearSel,
          testId: "ui-case-batch-bar",
          busy: batchRemoving || batchRestoring || planPickBusy,
          actions: inRecycled
            ? (canUpdate ? [{ key: "restore", label: "批量恢复", testId: "ui-case-batch-restore", onClick: batchRestore }] : [])
            : [
              ...(canUpdate ? [
                { key: "move", label: "移动到模块", testId: "ui-case-batch-move",
                  onClick: () => { setMoveTarget("__unfiled__"); setMoveOpen(true); } },
                // G04：套件编组两个动作同挂 ui:case:update（batch_suite 的 ctx.require 就是它）。
                { key: "suite", label: "移入套件", testId: "ui-case-batch-suite",
                  onClick: () => { setSuiteTarget(undefined); setSuiteModal(true); } },
                { key: "unassign", label: "移出套件", testId: "ui-case-batch-unassign", onClick: batchUnassignSuite },
              ] : []),
              // F-11「添加到测试计划」：主线从对象这一侧发起（勾完直接选计划挂进去），
              // 不必绕道计划详情。回收站分支**不加**这一项——回收站里的对象不能挂进计划。
              // 无 testplan:link:create 时整项不渲染（全站口径：无权限的入口点不画，不是置灰）。
              ...(canLinkAdd ? [{
                key: "plan", label: "添加到测试计划", testId: "ui-case-batch-plan",
                onClick: () => setPlanPickOpen(true),
              }] : []),
              ...(canDelete ? [{
                key: "delete", label: "批量回收", danger: true, testId: "ui-case-batch-delete", onClick: batchRemove,
              }] : []),
            ],
        }}
        // F-11：勾选列不再只跟删除位走 —— 只有 testplan:link:create 的人也得能勾行，
        // 否则「添加到测试计划」这一项对他永远点不到（菜单要 selected 非空才出现）。
        rowSelection={(!inRecycled && (canDelete || canLinkAdd))
          || (inRecycled && canUpdate) ? {
          selectedRowKeys: selected,
          // D396：手动勾/取消 = 退出「所有数据」模式
          onChange: (keys) => { selAllRef.current = false; setSelAll(false); setSelected(keys.map(String)); },
          preserveSelectedRowKeys: false,
          columnWidth: SELECT_COL_WIDTH_SCOPE,
          columnTitle: (
            <SelectScopeTitle testIdPrefix="ui-case"
              allSelected={selAll}
              pageAll={rows.length > 0 && rows.every((r) => selected.includes(r.id))}
              pageSome={rows.some((r) => selected.includes(r.id))}
              visibleCount={rows.length} totalCount={total} busy={selAllBusy}
              onToggle={(on) => pickVisible(on)}
              onPickVisible={(on) => pickVisible(on)}
              onSelectAll={() => void selectAllData()} />
          ),
        } : undefined}
        locale={{ emptyText: loadError ? (
          // 失败不许画成空：kind="error" + 真重试把手，原文案逐字保留
          <StateView kind="error" title="用例列表没取到，以上方的加载失败提示为准"
            action={<Button size="small" onClick={() => void reload()}>重试</Button>} />
        ) : (
          // D427：空态自己就是入口（裁定 A/E）——首次为空时 CTA 复用工具栏同一个 openNewCase
          // 与同一权限门，指路句「点『新建用例』进命令编辑器」撤掉；无权限那句逐字保留；
          // 回收站不是筛选（裁定 B），仍是 first 变体、不塞 CTA；筛选无结果给「清除筛选」
          // （裁定 C：清的是本页就地状态，不卡新建权限）。
          <EmptyState
            variant={!shownRecycled && isFiltered ? "filtered" : "first"}
            title={shownRecycled ? "回收站是空的"
              : isFiltered ? "当前筛选下没有 UI 用例"
              : canCreate ? "还没有 UI 用例"
                : "还没有 UI 用例（你没有新建权限）"}
            primary={shownRecycled ? undefined : isFiltered ? (
              <Button size="small" data-testid="ui-case-empty-clear"
                onClick={() => { setAdvFilter(emptyFilter()); patchFilters({ moduleId: null, unfiled: false, suiteId: null, suiteUnfiled: false }); }}>
                清除筛选
              </Button>
            ) : canCreate ? (
              <Button type="primary" icon={<PlusOutlined />} data-testid="ui-case-new-empty" onClick={openNewCase}>
                新建用例
              </Button>
            ) : undefined} />
        ) }}
        columns={uiCaseColumns}
        cardFooter={(
          // 脚注与页码住进卡底（业主点名：卡有边有角，小字却散在卡外的页面底色上）。
          <div className="tp-cardfoot">
            <Typography.Text type="secondary" className="tp-cardfoot-note tp-text-sm">
            {/* D47-b 步5a：「单页上限 200，后面还有没取的」随游标世界退役——页码模式下下一页
                永远点得到，「还有没取的」不再是脚注能说的事；「共 N 条」从此只有服务端 total
                这一张嘴（ListPager 报），脚注不再拿 rows.length 现攒。失败清行清 total，
                「上次取到 N 条（本次刷新失败，这个数可能已旧）」那条腿也没有意义了——失败就清行，
                这里只剩一句真话（照 api.tsx:656）。 */}
            {loadError ? "本次列表加载失败，本行计数不作数" : ""}
            {shownRecycled ? " · 回收站视图" : ""}
            {(loadError || shownRecycled) ? " · " : ""}
            「最近结果」只记正式执行（调试是过程，不回写结论）
            </Typography.Text>
            <ListPager
              current={current}
              pageSize={pageSize}
              total={total}
              onPage={setCurrent}
              onPageSize={setPageSize}
            />
          </div>
        )}
      />
          </ListPanel>
    </MasterDetail>

      {/* D307：批量移动到模块（单选一个落点；「未分类」= module_id 不传） */}
      <Modal centered open={moveOpen} title={"移动 " + selected.length + " 条用例到哪个模块？"}
        okText="移动" cancelText="取消" confirmLoading={moving}
        okButtonProps={{ "data-testid": "ui-case-move-ok" }}
        onOk={() => void submitMove()} onCancel={() => setMoveOpen(false)}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          全有或全无：只要有一条已被回收或不存在，整批都不会移动。
        </Typography.Paragraph>
        <Select data-testid="ui-case-move-target" style={{ width: "100%" }}
          value={moveTarget} options={moveOptions} onChange={setMoveTarget} />
      </Modal>

      {/* G04：批量移入套件（单选一个落点，D307 移动弹窗同形）。弹窗不摆「未编组」落点——
          那是「移出套件」按钮的语义（suite_id=null），两条路各说各话，别在一扇弹窗里
          既当落点选择器又当拆除开关。没有套件时 here-and-now 说清楚去哪建。 */}
      <Modal centered open={suiteModal} title={"把 " + selected.length + " 条用例移入哪个套件？"}
        okText="移入" cancelText="取消" confirmLoading={suiteBusy}
        okButtonProps={{ "data-testid": "ui-case-suite-ok", disabled: !suiteTarget }}
        onOk={() => void submitBatchSuite()} onCancel={() => setSuiteModal(false)}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          全有或全无：只要有一条已被回收或不存在，整批都不会动。移入只是编组，用例仍留在原模块，
          一次最多 {MAX_SELECT_ALL} 条。
        </Typography.Paragraph>
        <Select data-testid="ui-case-suite-target" style={{ width: "100%" }} showSearch
          optionFilterProp="label" placeholder={suites.length === 0 ? "本项目还没有套件" : "选择套件"}
          value={suiteTarget} options={suiteOptions} onChange={setSuiteTarget}
          notFoundContent={suites.length === 0 ? "还没有套件——先到「套件」页建一个再回来编组" : undefined} />
      </Modal>

      {/* 彻底删除：不可逆，逐字输名才放行 ok（与元素/场景/ADB 页同手感；服务端 :338 同样硬校验） */}
      <ModalShell centered open={purge !== null} onCancel={() => { setPurge(null); setPurgeName(""); }}
        size="sm" title="彻底删除用例？" okText="我已确认，彻底删除" cancelText="取消"
        okButtonProps={{ danger: true, "data-testid": "ui-case-purge-ok",
          disabled: purgeName !== (purge?.name ?? ""), loading: purging }}
        onOk={() => void submitPurge()}>
        <Typography.Paragraph>
          「{purge?.name}」将被物理删除，<Typography.Text strong>无法恢复</Typography.Text>。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          输入用例名 <Typography.Text code>{purge?.name}</Typography.Text> 以确认。
        </Typography.Paragraph>
        <Input data-testid="ui-case-purge-confirm" value={purgeName} autoFocus
          placeholder={purge?.name} onChange={(e) => setPurgeName(e.target.value)} />
      </ModalShell>

      {/* 回收被场景引用 409（与 CaseList.tsx / api.tsx 的 D86 拦截弹窗同一份 DOM/文案，
          点名引用者与命中步骤；明细可见才给 force 第二步）。 */}
      <ScenarioRefsBlockModal
        subject={blocked?.row.name ?? ""}
        details={blocked?.details ?? null}
        testid="ui-case-scenario-block"
        busy={blocking}
        maySeeRefs={can(perms, "scenario:read")}
        blurb="回收不会删除用例，放进回收站后引用它的场景步骤会当场解析失败（restore 后原样回来）；也可先在场景里改引用。"
        onCancel={() => setBlocked(null)}
        onForce={() => void forceRemove()}
      />

      {/* F-10 查看引用：每页挂一次（不是每行一次）——两轴请求由抽屉按当前行发，
          挂在行渲染里就是 N 份并发请求与 N 个抽屉实例。open 只认 refsRow 是否为空，
          所以关掉抽屉只需 setRefsRow(null)，不需要额外的布尔状态（两个状态会不同步）。 */}
      <ReferencesDrawer open={refsRow !== null} onClose={() => setRefsRow(null)}
        objectType="ui_case" objectId={refsRow?.id ?? ""} projectId={pid}
        objectName={refsRow?.name} />

      {/* F-11 添加到测试计划：每页挂一次。挂上之后必须**清选择 + reload**——
          不清选择的话用户下一次点批量会以为没挂上、再挂一遍，然后挨一句「已在计划中」。 */}
      <PlanPickerModal open={planPickOpen} projectId={pid} perms={perms}
        subjectType="ui_case" subjectIds={selected} scope={selAll ? "all" : "page"}
        testId="ui-case-plan-pick"
        onSubmittingChange={setPlanPickBusy}
        onClose={() => setPlanPickOpen(false)}
        onDone={() => {
          setPlanPickOpen(false);
          clearSel();
          void reload();
        }} />
    </>
  );
}

export default function UiCasesPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-ui-cases" className="tp-fill-stack">
      <PageHead title="UI 用例"
        desc="命令序列组成的 UI 自动化用例；「最近结果」只记正式执行（调试属于过程，不回写结论）。" />
      <ProjectGate>{project ? <CasesList /> : null}</ProjectGate>
    </div>
  );
}
