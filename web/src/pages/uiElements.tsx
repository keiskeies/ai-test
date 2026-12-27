// 元素库页（T14，§11.4.11 / §11.5.4）：左 ui_module 树 + 右列表 + 新建弹窗 + 回收站三件套。
// 契约（nav.spec.mjs 钉死）：根节点 data-testid="page-ui-elements" + PageHead 标题「元素库」
// 标题只登记给顶栏面包屑，正文里不再画标题块。
// D47-b 步5d（照场景页 25862f3 / 用例页 992c3a5 同法，后端半边 = 222f843）：页码分页、
// 关键词、模块筛选全部下推到后端（current/size 页码、keyword 只打 name、module_ids 重复键），
// 本页不再「拉一页 200 条再本地过滤」。注意：模块口径与场景页同一条**直属**（ownModuleIds，
// 只发选中节点那一枚 id）：UI 树徽标至今是直属计数（ui_test/module_services.py 的 _counts
// docstring「count=直属未回收元素+用例」），单边把列表改成子树就是「徽标写 3、列表出 7」
// 那句 R120 明令避免的谎；子树化要后端徽标同刀改、业主先裁。
// 两条本模块特有的判断：
// ① 删除/改定位器不是失败是保护——后端对「被未回收 UI 用例引用」回硬 409
//   （R106；改定位器同拦见 D120），details.cases 就是用例清单，必须原样列出来
//   （含 details_hidden 的诚实分支）；
// ② 按钮按权限**隐藏不是禁用**（settings.spec 钉的手感：写入口一个都不渲染）。
// 树徽标读 count（元素+用例合计，ModuleTree 的徽标语义）；本页面自己不碰 count。
// 页码模式下行数不再是全量：落点横幅（Ctrl+K 的 ?q=<id>）的存在性改读详情接口作证，
// 不再拿「在不在当前页的行里」当「存不存在」（详见 hitId 一节注释）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Alert, Button, Card, Drawer, Dropdown, Input, Modal, Select, Space, Switch, Table, Tag, Tooltip,
  Typography, message,
} from "antd";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import {
  CopyOutlined, DeleteOutlined, EditOutlined, MoreOutlined, PlusOutlined, ReloadOutlined,
  UndoOutlined,
} from "../ui/icons";
import { rowSelBatch } from "../ui/batchMenu";
import EmptyState from "../ui/EmptyState";
import RowActions, { type RowActionItem, type RowOperatorItem } from "../ui/RowActions";
import { SELECT_COL_WIDTH, useRowSelect } from "../ui/useRowSelect";
import { announceBatch, runEach } from "../shared/batchRun";
// P0-1 导入导出：落盘与选文件复用 api/ImportWizard 的两件**通用**手法（不复制第二份，
// 与 uiCases.tsx 同一来源；那组件的 step 0 六协议源在 UI 域没有对应物，不复用整只向导）。
import { downloadBlob, FileTextPicker } from "../api/ImportWizard";

import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import type { AdminTableProps } from "../ui/AdminTable";
import ListPanel from "../ui/ListPanel";
import ListFooter from "../ui/ListFooter";
import MasterDetail from "../ui/MasterDetail";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import ModuleTree from "../api/ModuleTree";
import type { ModNode } from "../api/ModuleTree";
// D303：节点归一（生成物里 parent_id 是可选的）提到 shared——元素页/UI 用例页/ADB 用例页
// 三处共用一份，别再各自复制第三份。
import { toModNode as toMod } from "../shared/moduleTree";
import { flatten, ownModuleIds } from "../shared/moduleTree";
import { uiApi, type ElementRefDetails, type ElementListInput, type UiElementListRow } from "../api/ui";
import type {
  UiElementExcelPreviewItem, UiElementExcelPreviewOut, UiElementImportBody,
  UiElementImportEntry, UiElementImportPreviewItem, UiElementImportPreviewOut,
  UiElementLogItem,
} from "../api/ui";
import { ELEMENT_TYPES } from "../ui/commands";
import { fmtTime } from "../shared/timefmt";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { useServerList } from "../shared/useServerList";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, columnsScrollX, emptyFilter, isFilterEmpty } from "../shared/listFilters";
import type { ColumnChoice, FilterDoc } from "../shared/listFilters";
import type { components } from "../api/schema";
import ModalShell from "../ui/ModalShell";
import EditorField from "../ui/EditorField";

// D715：补 D715 的创建人展示名（后端 UiElementOut 尚无这个字段，手写行类型先留可选键，
// 与 updated_by_name 同口径；后端不给时渲染「—」）。
type Row = UiElementListRow & { created_by_name?: string | null };

// 定位方式词表 = 后端 ELEMENT_TYPES 全集（0134 补齐 12 种：MS 11 种 + 本地 text）。
// 颜色只给词表里的类型（按 ELEMENT_TYPES 过滤），**不留词表外的键**——多一个
// `test_id` 之类的键就是给界面挂一个后端给不出的类型。下拉候选直接从 ELEMENT_TYPES
// 长出来，不再是手抄的第二份（旧代码从 LOCATOR_COLOR 的键反推，追加 7 种时漏在这里
// 会让下拉只剩 5 种——本轮一并收口）。
const LOCATOR_COLOR: Record<string, string> = {
  id: "green", css: "blue", xpath: "purple", text: "cyan", name: "orange",
  class_name: "geekblue", tag_name: "magenta", link_text: "volcano",
  partial_link_text: "gold", label: "lime", value: "red", index: "default",
};
const LOCATOR_OPTIONS = ELEMENT_TYPES.map((t) => ({ value: t, label: t }));

// P0-1 导入向导的两个保留字与上限（与 uiCases.tsx 的 IMPORT_KEEP / UI_CASE_IMPORT_MAX 同款）：
// IMPORT_KEEP = 「按文件里写的落」（整键不发）；上限 200 = 后端 UiElementImportIn.elements 的
// max_length，本地先拦是省一趟必然 422 的往返，不是拿它当校验器。
const IMPORT_KEEP = "__keep__";
const UI_ELEMENT_IMPORT_MAX = 200;

/** 0134：File → base64（去掉 data: 前缀）。Excel 导入走 JSON+base64 载体（D686 同法：
 *  multipart 走不了 @service 注册表投影）。 */
async function fileToBase64(f: File): Promise<string> {
  const buf = new Uint8Array(await f.arrayBuffer());
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) {
    bin += String.fromCharCode(...buf.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/** base64 → Blob 并落盘（下载 Excel 用；文件名以后端回执为准）。 */
function downloadBase64File(filename: string, mediaType: string, content: string): void {
  const bin = atob(content);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  downloadBlob(new Blob([bytes], { type: mediaType }), filename);
}

/** 元素日志 action 的中文标签（词表唯一出处；查不到原样输出原码，不编中文）。 */
const ELEMENT_LOG_ACTION: Record<string, string> = {
  create: "新建", update: "编辑", copy: "复制", delete: "放入回收站", restore: "恢复",
  purge: "彻底删除", import: "JSON 导入", batch_edit: "批量编辑", batch_copy: "批量复制",
  excel_import: "Excel 导入", restore_version: "版本回滚",
};

// D715：列设置面板 = MeterSphere 元素库的 11 个数据列（MS 12 列 = 这 11 列 + 勾选列；
// 「操作」列不入面板，藏了就没有入口）。「12 列对齐」对的是列清单，不是首屏全摊开——
// 全摊 1570px，1440 视口表体只有 884px；首屏只留主干列，其余收进「更多列」。
// defaultHidden 必须与 colsBase 同键那列上的 defaultHidden 同时写
// （checkedKeys 看 CHOICES、applyColumnPrefs 看列对象，单边写就是勾了还不显示的假把手）。
// 回收站专属的「删除人/删除时间」不进面板——它们只在回收站视图出现，是视图态列而不是
// 用户可裁的常态列；操作列同理（藏了就没有入口）。
// D1083：首屏默认列对 MeterSphere 元素库实测表头（ID | 元素名称 | 定位类型 | 元素定位 |
// 描述 | 所属模块 | 创建人 | 创建时间 | 更新人 | 更新时间 | 操作）——MS 首屏可见的是
// ID/名称/定位类型/定位/描述/所属模块/创建人，没有「更新时间」。我们此前把 ID 收着、
// 把更新时间摊在首屏，正好反过来：本轮 ID 进首屏、更新时间改 defaultHidden 收进「更多列」
// （仍可勾回；用户偏好里已勾可见的照旧生效）。窄档细账见 colsBase 末尾的窄档收列。
const UI_ELEMENT_COL_CHOICES: ColumnChoice[] = [
  { key: "id", label: "ID" },
  { key: "name", label: "元素名称" },
  { key: "locator_type", label: "定位类型" },
  { key: "locator", label: "元素定位" },
  { key: "comment", label: "描述" },
  { key: "module", label: "所属模块" },
  { key: "creator", label: "创建人", defaultHidden: true },
  { key: "created", label: "创建时间", defaultHidden: true },
  { key: "updby", label: "更新人", defaultHidden: true },
  { key: "upd", label: "更新时间", defaultHidden: true },
  { key: "used_by", label: "关联用例数", defaultHidden: true },
];

/** 取数轴：分页 + 已提交关键词 + 模块 + 回收站 + 高级条件。memo 化后交给 useServerList。 */
type ElementsQuery = {
  pid: string;
  inRecycled: boolean;
  kw: string;
  moduleId: string | null;
  current: number;
  pageSize: number;
  filter: FilterDoc;
};

function ElementsWorkbench() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "ui:element:create");
  // P0-1 导出走 ui:element:read（后端 ui_element_export 的 ctx.require）：只读成员只看得见
  // 「全量导出」这一枚——这正是他唯一做得动的事（与 uiCases.tsx 的 canRead 同一条分权）。
  const canRead = can(perms, "ui:element:read");
  const canUpdate = can(perms, "ui:element:update");
  const canDelete = can(perms, "ui:element:delete");
  const canModCreate = can(perms, "ui:module:create");
  const canModDelete = can(perms, "ui:module:delete");

  const [tree, setTree] = useState<ModNode[]>([]);
  const [recycledTree, setRecycledTree] = useState<ModNode[]>([]);
  const [inRecycled, setInRecycled] = useState(false);
  // D180：视图模板读 shownRecycled——只在取数成功那一刻跟行一起翻，失败不翻。
  // 模板不许在没拿到回收行时先换成回收站那套（说谎窗口）；行身份另有 r.status 逐行兜底。
  const [shownRecycled, setShownRecycled] = useState(false);
  const [moduleId, setModuleId] = useState<string | null>(null);
  // D47-b 步5d：输入框现值（qText）与**已提交**关键词（kw）分两个 state——打字只动 qText，
  // 进 load 依赖的是 kw。合并成一个的话打字逐字发 GET；提交口只有 Enter/放大镜/allowClear
  // 三处（scenes.tsx 步5b 同法，antd 5.29 的 Input.Search 把三条路径都汇进 onSearch）。
  const [qText, setQText] = useState("");
  const [kw, setKw] = useState("");
  // D47-b 步5d：页码分页（current/pageSize/total）替换「拉 200 条本地过滤」。默认档位 10
  // 在 ListPager 档位表（5/10/20/50，D1790 对齐 MS 实测）里、后端 size 上限（le=200）内。current 只有 pager 回调
  // 与 patchFilters 写，load 永不写它（一页只许有一个「我在第几页」的真相）。
  const [current, setCurrent] = useState(1);
const [pageSize, setPageSize] = useState(10);
  // D220：高级搜索条件 + 列偏好（键 ui_element，与后端 view_type 同字）。条件与模块/关键词/
  // 回收站这些顶层轴并行（后端同一个 WHERE），不是替代关系。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs("ui_element",
    UI_ELEMENT_COL_CHOICES.map((c) => c.key));
  // 窄档（<1440）收列（同 defects/plans 两处门）：1280 档表体可视宽 734px
  // （版式量测轨在/files 同布局实测：声明 836 − over 102），宽档六列声明 808px
  // （2026-12-11 勾选列进表后从 884 让到 808，见 colsBase 名称列的注释）。
  // 正常视图收「关联用例数」（计数，详情页可读）与「更新时间」（审计信息）；
  // 回收站视图收同为审计信息的「删除人」「删除时间」。
  const narrowCols = useNarrowColumns();
  // D733：≤1200px 左树收成抽屉入口（口径同 api / scenes / functionalCases）。
  const narrow = useNarrowLayout();
  const [treeDrawerOpen, setTreeDrawerOpen] = useState(false);
  // D1160：描述/所属模块回到首屏后，列宽合计 1082 大于多数实测容器（最宽 1440 折叠 1048），
  // 只按视口断点收列罩不住同视口下侧栏展开/收起相差 106 的两张表卡。改按表卡容器实测宽
  // 从低优先级列逐列收（先例 D1061 caseReviewDetail.tsx:193-208）。jsdom 量不到
  // （clientWidth=0、无 ResizeObserver）→ null，回退上面的视口列集，既有宽档断言不变。
  const [tableBoxEl, setTableBoxEl] = useState<HTMLDivElement | null>(null);
  const [tableBoxW, setTableBoxW] = useState<number | null>(null);
  useEffect(() => {
    if (!tableBoxEl) { setTableBoxW(null); return undefined; }
    const measure = () => setTableBoxW(tableBoxEl.clientWidth > 0 ? tableBoxEl.clientWidth : null);
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(tableBoxEl);
    return () => ro.disconnect();
  }, [tableBoxEl]);
  // 三类筛选（模块/已提交关键词/回收站开关）只有 patchFilters 这一个写入口，「回第 1 页」
  // 钉在唯一入口处——停在第 7 页改筛选，落的是新条件下无关的切片甚至空页
  // （listPagination.tsx 注释③同款 hazard）；各 setState 漏接一个回页没人拦得住。
  const patchFilters = useCallback((p: {
    moduleId?: string | null; kw?: string; inRecycled?: boolean;
  }): void => {
    if ("moduleId" in p) setModuleId(p.moduleId!);
    if ("kw" in p) setKw(p.kw!);
    if ("inRecycled" in p) setInRecycled(p.inRecycled!);
    setCurrent(1);
  }, []);
  // D417（规范 §8）：空态说「被筛空」还是「真没有」，与它递哪枚把手，共用这一条判据。
  // 只读**已提交**值（kw 不是 qText）——与 load 的依赖逐字同一批，两处各写一遍早晚分叉。
  const isFiltered = Boolean(kw.trim()) || Boolean(moduleId) || !isFilterEmpty(advFilter);

  /** 清掉 isFiltered 读过的一切。按钮说「清除筛选」就得真清干净，留一条就是骗人。
   *  qText 不是筛选轴（不进 load），但它是对着用户的那张脸：条件清了他框里还留着
   *  上个关键词，下一次回车会被这句「没筛」的话误导。 */
  function clearAllFilters(): void {
    patchFilters({ moduleId: null, kw: "" }); // patchFilters 自己回第 1 页
    setQText("");
    setAdvFilter(emptyFilter());
  }

  // Ctrl+K 直达落点（T12 的 ?q=<元素id>，R121）。
  // D47-b 步5d 的语义改变：页码模式后 rows 只是**当前页**，深链那条元素被筛选挡住或在
  // 别的页时，rows 对它「存在与否」不再能作证——照旧 rows.find 会把「被你的筛选挡住了」
  // 说成「这个元素不存在」。存在性/名字/所属模块改由详情接口（getElement）作证；
  // 「在不在这一页」才读 rows。两条腿各答各的问题，横幅按证据说话（见下方 Alert 分支）。
  // 记「上一个认过的 id」而不是一次性 latch：hash 直访是同文档导航，组件不重建，
  // 一次性 latch 会让第二次 Ctrl+K 落点继续高亮上一条元素（反被自己的钉测出来）。
  // 同一串 q 只认一次，所以用户关掉横幅之后不会被查询串「复活」（api.tsx 的 ?def= 同顾虑）。
  const [sp] = useSearchParams();
  const [hitId, setHitId] = useState<string | null>(null);
  // 详情探针的结果与 load 完全解耦：探针只认 (pid, q)，不进 load 依赖，load 的响应
  // 也不喂它——D127 的回路（响应→依赖变脏→effect 重跑）在两条腿上都不许出现。
  const [hitProbe, setHitProbe] = useState<
    | { status: "pending" }
    | { status: "found"; name: string }
    | { status: "missing" }
    | { status: "error" }
  >({ status: "pending" });
  const seenQ = useRef<string | null>(null);
  useEffect(() => {
    const target = sp.get("q");
    if (!target || seenQ.current === target) return;
    seenQ.current = target;
    setHitId(target);
    setHitProbe({ status: "pending" });
    // 不挂 alive 旗/不取消：StrictMode 的假卸载会让「已作废 + seenQ 已记」合起来
    // 把探针永久卡死在 pending（第二次运行被 seenQ 挡回、第一次又被作废）。兄弟先例
    // api.tsx 的 deepDef 探针同法：once-per-q 的闩 + 不取消，晚到的响应只会把同一
    // 目标的名字再写一遍（同 q 同响应体，可重复且无害）。
    // silent：这是横幅的存在性探针，不是用户的操作——404/故障不许弹全局 toast，
    // 摊开说的义务由横幅自己按分支文案兑现。
    uiApi.getElement(pid, target, { silent: true })
      .then((el) => setHitProbe({ status: "found", name: el.name }))
      .catch((e) => {
        // getElement 对「已回收」与「不存在」都回 404（ui.ts 注释），两案在横幅里并说，
        // 不替后端二选一；其余失败（网络/500）= 存在性不可知，同样不许演成「不存在」。
        setHitProbe(e instanceof ApiErr && e.status === 404 ? { status: "missing" } : { status: "error" });
      });
  }, [sp, pid]);

  // 模块 id 集合必须从**已到手**的树算（ownModuleIds 是纯内存游走）。取数本身也写 tree，
  // 把 tree 放进取数依赖就是 D127 记过的回路（响应→新 tree→请求换身份→effect 重跑）；
  // 树与列表在同一次点击里必然先后落地（首帧取回树才可能点到节点），用 ref 镜像即可
  // （scenes.tsx 步5b 同法）。
  const treeRef = useRef<{ tree: ModNode[]; recycled: ModNode[] }>({ tree: [], recycled: [] });

  // 取数交给 shared/useServerList（Batch 0，2026-12-08）：分页/关键词/筛选/模块/回收站
  // 拼成一个 memo 化的 query，请求代次与「失败清行清 total」由 hook 统一兜住。
  // 请求形状与 D47-b 步5d 逐字一致：页码模式永不带 cursor；空条件整个参数不上线；
  // 模块走**直属**口径（ownModuleIds，只发选中节点那一枚 id）——UI 树徽标还是直属数
  // （_counts docstring），发子树就是「徽标写 3、列表出 7」的 R120 谎。
  const query = useMemo<ElementsQuery>(() => ({
    pid, inRecycled, kw, moduleId, current, pageSize, filter: advFilter,
  }), [pid, inRecycled, kw, moduleId, current, pageSize, advFilter]);

  const fetchPage = useCallback(async (q: ElementsQuery) => {
    const input: ElementListInput = { project_id: q.pid, size: q.pageSize, current: q.current };
    if (q.inRecycled) input.recycled = true;
    if (q.kw.trim()) input.keyword = q.kw.trim(); // 空/纯空白 = 不过滤，参数整个不上线
    // D220：空条件整个参数不上线（不是 filter=）——后端把空串读成「没筛选」只是兜底，
    // 请求里少一个参数才是「空条件」这一意图的唯一写法。
    if (!isFilterEmpty(q.filter)) input.filter = JSON.stringify(q.filter);
    if (q.moduleId) {
      // 树里查不到该节点时不发 module_ids——与本地过滤时代的「找不到当不过滤」同款语义。
      const sub = ownModuleIds(q.inRecycled ? treeRef.current.recycled : treeRef.current.tree, q.moduleId);
      if (sub) input.module_ids = [...sub]; // 重复 query 键由 uiApi.listElements 拼（list[str] 的收法）
    }
    const [t, l] = await Promise.all([
      uiApi.moduleTree(q.pid, true),
      uiApi.listElements(input),
    ]);
    return {
      items: l.items,
      // total 只从响应来，永不由 rows.length 客户端现攒；缺键 → null → ListPager 整块不渲染。
      total: l.total ?? null,
      // 树与列表同一批交给 onLoaded（D180：行与模板同批，失败不翻）。
      side: { tree: t.tree.map(toMod), recycled: t.recycled.map(toMod) },
    };
  }, []);

  const { rows, total, loading, error: loadError, reload } = useServerList({
    query,
    load: fetchPage,
    errorText: "元素列表加载失败",
    // onLoaded 只在**最新一次成功**时被调：视图模板在这条成功路径上追平点击（D180），
    // 失败不碰；旧响应晚到也进不来（代次门在 hook 里）。
    onLoaded: (q, payload) => {
      const tm = payload.side!.tree; const rm = payload.side!.recycled;
      treeRef.current = { tree: tm, recycled: rm };
      setTree(tm);
      setRecycledTree(rm);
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
      await uiApi.sortElements({ project_id: pid, ids });
      await reload(); // 以服务端返回的权威序重画
      message.success("顺序已保存");
    } catch { /* toast 已在 client 弹 */ }
  }

  // 勾选列全站统一（2026-12-11）：rows 是服务端当前页——勾选本身跨页保留（resetKey 不含
  // 页码），但筛选/搜索/模块/回收站开关一变就清空：跨筛选的残留勾选会让批量条上的条数
  // 与眼前这张表对不上。
  const sel = useRowSelect<Row>({
    rows, getId: (r) => r.id, testIdPrefix: "ui-element",
    resetKey: pid + "|" + kw.trim() + "|" + (moduleId ?? "") + "|" + String(inRecycled)
      + "|" + JSON.stringify(advFilter),
  });
  const [batchBusy, setBatchBusy] = useState(false);
  // 本页被勾中的行：服务端分页，别的页的行不在手上——批量动作只可能作用到这批。
  // 勾选本身跨页保留（切页不清），但批量条的计数与动作都按本页这批算，
  // 免得出现「条上说已选 5、实际只删了 2」。
  const pickedRows = useMemo(
    () => rows.filter((r) => sel.selected.includes(r.id)), [rows, sel.selected]);

  // D47-b 步5d：旧「模块 + 关键词都在本地过滤」的 visible useMemo 已整块删除——
  // keyword= 与 module_ids 都下推到后端（keyword 大小写不敏感是后端契约，浏览器不再
  // toLowerCase），表里画的就是服务端筛后的当前页。

  // 落点横幅的两份证据（D47-b 步5d，语义与旧版不同，别照旧直觉读）：
  // - hitRow：落点在**不在当前页的行里**（决定行高亮与「已标出」措辞）；
  // - hitProbe：详情接口对「这条元素存不存在」的作证（rows 只剩当前页后不再能答这个问题）。
  // 横幅名优先取探针（found）：不在本页时 rows 里根本没有那条行，名字只有探针给得出；
  // 探针未落地/故障时退到 id 本体（不许编名字）。一个筛选都不在场时真凶只剩
  // 「在别的页/回收站里」，横幅必须把这句话也说得出来（不许赖给不在场的凶手）。
  const hitRow = useMemo(() => rows.find((r) => r.id === hitId) ?? null, [rows, hitId]);

  // —— 新建（快速弹窗：名称 / 类型 / 表达式 / 备注） ——
  const [creating, setCreating] = useState(false);
  const [cName, setCName] = useState("");
  const [cType, setCType] = useState("css");
  const [cLocator, CLocator] = useState("");
  const [cComment, setCComment] = useState("");
  // D1570：新建弹窗补「所属模块」选择器（对齐 MS 创建元素弹窗的 5 字段）。
  // 初值跟随左树选中模块（未选 = 未分类）；哨兵 __unfiled__ 提交时映射回 null（后端未分类）。
  const [cModule, setCModule] = useState<string>("__unfiled__");
  const openCreate = (): void => {
    setCreating(true); setCName(""); CLocator(""); setCComment(""); setCType("css");
    setCModule(moduleId ?? "__unfiled__");
  };
  const [busy, setBusy] = useState(false);

  async function submitCreate(): Promise<void> {
    const v = cName.trim();
    if (!v) { message.warning("元素名必填"); return; }
    if (!cLocator.trim()) { message.warning("定位表达式必填"); return; }
    setBusy(true);
    try {
      await uiApi.createElement({
        project_id: pid, name: v, locator_type: cType, locator: cLocator.trim(),
        module_id: cModule === "__unfiled__" ? null : cModule,
        comment: cComment.trim() || null,
        project_public: true, // 元素库是项目资产（后端默认同值；UI 暂不开放私有元素开关）
      });
      message.success("元素已创建");
      setCreating(false); setCName(""); CLocator(""); setCComment(""); setCType("css");
      setCModule(moduleId ?? "__unfiled__");
      await reload();
    } catch { /* toast；重名 409 等留在弹窗里改 */ } finally { setBusy(false); }
  }

  // —— D677 元素复制（形状照 api.tsx 的 D670 接口定义复制，别自创一套）——
  //
  // 权限位走 canCreate（ui:element:create）而不是 canUpdate：后端 element_services
  // .ui_element_copy 的 ctx.require 守的就是创建位。挂错位的形状是「有更新位的人看得见
  // 按钮、点了 403」+「有创建位的人看不见按钮」，两种错位同时发生。
  // 回收站里的行不给复制（后端对回收态源直接 404：从回收站复制等于绕开恢复那条路的
  // 重名检查，把墓碑再立一遍），见下面 ops 列的 r.status 分支。
  //
  // 落点默认「跟随源所在模块」而不是「未分类」：复制的常见意图是「照着这个再来一个」，
  // 人在同一个模块里改；默认值设成未分类等于每次都要多挑一次，而漏选的下场是副本
  // 掉出当前模块视图，看着像没复制出来。
  const COPY_FOLLOW = "__follow__";
  const [copySrc, setCopySrc] = useState<Row | null>(null);
  const [copyName, setCopyName] = useState("");
  const [copyModule, setCopyModule] = useState<string>(COPY_FOLLOW);
  const [copying, setCopying] = useState(false);
  // 复制弹窗的模块候选：正常树摊平 + 「未分类」。回收站里的模块**不是合法落点**
  // （后端 _ui_module 对回收模块查不到 → 404），所以只读 tree 不读 recycledTree。
  const copyModuleOptions = [
    { value: "__unfiled__", label: "未分类" },
    ...flatten(tree),
  ];
  async function submitCopy(): Promise<void> {
    if (!copySrc) return;
    setCopying(true);
    try {
      const body: Record<string, unknown> = { project_id: pid, element_id: copySrc.id };
      const nm = copyName.trim();
      // 留空 = **整个不带 name 键**（不是发 ""、不是发 null）：后端 name 是 min_length=1，
      // 空串当场 422；而「源名 - 副本」这个名字的裁量权在后端一处（前端再拼一份就是
      // 两个名字，改天一侧变了谁也不知道哪个是真的）。
      if (nm) body.name = nm;
      // 落点三态，而 JSON 里 null 只有一枚，所以必须带 module_set 声明位：
      //   跟随源 → 两个键都不发；未分类 → module_set=true + module_id=null；指定模块 → 两者都发真值。
      // 少了 module_set，「未分类」这条腿物理上发不出去——发 null 会被后端读成「跟随源」
      // （module_id 的 None 默认值就是「跟随源」那一档），副本留在原模块，而界面上明明
      // 选的是未分类。左树本来就挂着「未分类」节点（unfiled_only），选到它必须发得出去。
      if (copyModule !== COPY_FOLLOW) {
        body.module_set = true;
        // 哨兵绝不上线：把 "__unfiled__" 当模块 id 发过去，后端按 id 查不到 → 404。
        body.module_id = copyModule === "__unfiled__" ? null : copyModule;
      }
      const out = await uiApi.copyElement(copySrc.id, body);
      message.success("已复制为「" + out.name + "」");
      setCopySrc(null); setCopyName(""); setCopyModule(COPY_FOLLOW);
      await reload();
    } catch { /* 红字已由 client 弹（重名 409 / 目标模块 404 原话）；弹窗留在原地改名重试 */ }
    finally { setCopying(false); }
  }

  // ── 0134：编辑时的模块（移动元素）/ 批量编辑 / 批量复制 / Excel / 历史 ──
  const [eModule, setEModule] = useState<string>("__unfiled__");
  const [batchEditOpen, setBatchEditOpen] = useState(false);
  const [beType, setBeType] = useState<string>("");
  const [beLocator, setBeLocator] = useState("");
  const [beComment, setBeComment] = useState("");
  const [beModule, setBeModule] = useState<string>("");
  const [bePublic, setBePublic] = useState<string>("");
  const [batchCopyOpen, setBatchCopyOpen] = useState(false);
  const [bcModule, setBcModule] = useState<string>(COPY_FOLLOW);
  const [excelOpen, setExcelOpen] = useState(false);
  const [excelB64, setExcelB64] = useState("");
  const [excelFileName, setExcelFileName] = useState("");
  const [excelPreview, setExcelPreview] = useState<UiElementExcelPreviewOut | null>(null);
  const [excelBusy, setExcelBusy] = useState(false);
  const [logsFor, setLogsFor] = useState<Row | null>(null);
  const [logs, setLogs] = useState<UiElementLogItem[] | null>(null);
  const [logsError, setLogsError] = useState<string | null>(null);
  const moduleOptions = [
    { value: "__unfiled__", label: "未分类" },
    ...flatten(tree),
  ];

  function openEditModule(r: Row): void { setEModule(r.module_id ?? "__unfiled__"); }

  async function submitExcelPreview(content: string, filename: string): Promise<void> {
    setExcelBusy(true);
    setExcelFileName(filename);
    setExcelB64(content);
    setExcelPreview(null);
    try {
      setExcelPreview(await uiApi.previewElementsExcel(pid, content, filename));
    } catch { /* toast 已由 client 弹（格式坏 422 原话） */ } finally { setExcelBusy(false); }
  }
  async function submitExcelCommit(): Promise<void> {
    if (!excelPreview || !excelB64) return;
    setExcelBusy(true);
    try {
      const out = await uiApi.commitElementsExcel(pid, excelB64, excelFileName);
      setExcelOpen(false); setExcelPreview(null); setExcelB64(""); setExcelFileName("");
      message.success("Excel 已导入：更新 " + out.updated + " 条，新增 " + out.created + " 条");
      await reload();
    } catch { /* 422 整批拒绝原话已由 client 弹；弹窗留在原地换文件 */ }
    finally { setExcelBusy(false); }
  }
  async function downloadExcelTemplate(): Promise<void> {
    try {
      const out = await uiApi.elementExcelTemplate(pid);
      downloadBase64File(out.filename, out.media_type, out.content);
      message.success("模板已下载");
    } catch { /* toast */ }
  }
  async function exportExcel(ids: string[] | null): Promise<void> {
    setExporting(true);
    try {
      const out = await uiApi.exportElementsExcel(pid, ids ?? undefined);
      downloadBase64File(out.filename, out.media_type, out.content);
      message.success(out.notes[0] ?? "Excel 已导出");
    } catch { /* toast */ } finally { setExporting(false); }
  }
  async function submitBatchEdit(): Promise<void> {
    const body: Record<string, unknown> = {
      project_id: pid, element_ids: pickedRows.map((r) => r.id),
    };
    if (beType) body.locator_type = beType;
    if (beLocator.trim()) body.locator = beLocator.trim();
    if (beComment.trim()) { body.comment = beComment.trim(); body.comment_set = true; }
    if (beModule) {
      body.module_set = true;
      body.module_id = beModule === "__unfiled__" ? null : beModule;
    }
    if (bePublic) body.project_public = bePublic === "public";
    if (Object.keys(body).length === 2) { message.warning("至少要改一个字段"); return; }
    setBatchBusy(true);
    try {
      const out = await uiApi.batchUpdateElements(body);
      message.success("已更新 " + out.updated + " 条元素");
      setBatchEditOpen(false); setBeType(""); setBeLocator(""); setBeComment("");
      setBeModule(""); setBePublic("");
      sel.clear();
      await reload();
    } catch { /* 409/404 原话已由 client 弹 */ } finally { setBatchBusy(false); }
  }
  async function submitBatchCopy(): Promise<void> {
    const body: Record<string, unknown> = {
      project_id: pid, element_ids: pickedRows.map((r) => r.id),
    };
    if (bcModule !== COPY_FOLLOW) {
      body.module_set = true;
      body.module_id = bcModule === "__unfiled__" ? null : bcModule;
    }
    setBatchBusy(true);
    try {
      const out = await uiApi.batchCopyElements(body);
      message.success("已复制 " + out.copied + " 条元素");
      setBatchCopyOpen(false); setBcModule(COPY_FOLLOW);
      sel.clear();
      await reload();
    } catch { /* toast */ } finally { setBatchBusy(false); }
  }
  async function openLogs(r: Row): Promise<void> {
    setLogsFor(r); setLogs(null); setLogsError(null);
    try {
      const out = await uiApi.elementLogs(pid, r.id);
      setLogs(out.items);
    } catch (e) {
      setLogsError(e instanceof Error ? e.message : "历史加载失败");
    }
  }
  async function rollbackElement(r: Row, versionNo: number): Promise<void> {
    try {
      await uiApi.restoreElementVersion(pid, r.id, versionNo);
      message.success("已回滚到 v" + versionNo);
      await reload();
      const out = await uiApi.elementLogs(pid, r.id);
      setLogs(out.items);
    } catch { /* 409 原话已由 client 弹 */ }
  }

  // —— P0-1 导出（镜像 uiCases.tsx 的 exportCasesByIds）：ids 传了 → 只导这几条（批量菜单
  // 「导出所选 JSON」）；不传 → 后端全量口径（顶栏「全量导出」）。两个入口各自如实命名，
  // 绝不让「勾了 3 条点导出」悄悄变全量。条数只认回执 out.exported（服务端数出来的），
  // 不许拿 pickedRows.length 冒充结论——可见性围栏在后端，勾了 10 条而其中 2 条对调用者
  // 不可见时，真话是 8。
  const [exporting, setExporting] = useState(false);
  async function exportElementsByIds(ids: string[] | null): Promise<void> {
    setExporting(true);
    try {
      const out = await uiApi.exportElements(pid, ids ?? undefined);
      downloadBlob(new Blob([JSON.stringify(out, null, 2)], { type: "application/json" }),
        "testpilot-ui-element-export.json");
      if (out.notes.length > 0) {
        message.warning("导出 " + out.exported + " 条，另有 " + out.notes.length + " 条说明：\n"
          + out.notes.join("\n"));
      } else {
        message.success("已导出 " + out.exported + " 条（可在本页「导入」回灌成新元素）");
      }
    } catch { /* 红字已由 client 弹（勾到回收/不可见整批 404 原话） */ } finally { setExporting(false); }
  }

  // —— P0-1 导入（两段式：预览只读摊开 → 提交才落库）——
  // 为什么自己搭这一小段而不复用 api/ImportWizard.tsx：那组件的 step 0 是「六个协议源
  // 单选 + URL 后端代拉 + 导入到版本」，三件事在 UI 域后端都没有对应物，而它的预览/提交
  // 两步焊死在 /api-import-preview 上。这里只做「选文件 → 预览表 → 提交」这条最短真路。
  const [importOpen, setImportOpen] = useState(false);
  const [importEls, setImportEls] = useState<UiElementImportEntry[] | null>(null);
  const [importFileName, setImportFileName] = useState("");
  const [importPreview, setImportPreview] = useState<UiElementImportPreviewOut | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  // 整批落点（后端 UiElementImportIn.module_id 可选覆盖）：默认「按文件里写的落」，两键都不发。
  // 三态与复制落点同一套：IMPORT_KEEP=不发；「未分类」=声明位+null；指定模块=两者都发真值。
  const [importModule, setImportModule] = useState<string>(IMPORT_KEEP);
  const importModuleOptions = [
    { value: IMPORT_KEEP, label: "按文件里写的落" },
    { value: "__unfiled__", label: "未分类" },
    ...flatten(tree),
  ];
  // 关掉向导必须把结论一起丢掉：留着上一份文件的名字清单再开一次，下一次「导入」落的
  // 就是上一份的案子（弹窗留着旧结论是这类界面最贵的错）。
  function closeImport(): void {
    setImportOpen(false); setImportEls(null); setImportFileName(""); setImportPreview(null);
    setImportModule(IMPORT_KEEP);
  }
  /** 向导第 1 步：读文件 + 本地形状判定 + 打预览。元素导入没有「文件自身不合法」的逐条
   *  判定（定位器词表在入口就挡了），所以本地只拦「根本不是这个平台的文件」与超量两种。 */
  async function onImportFile(text: string, filename: string): Promise<void> {
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch {
      message.error("文件不是合法 JSON");
      return;
    }
    const list = (parsed as { elements?: unknown }).elements;
    if (!Array.isArray(list) || list.length === 0) {
      message.error("这不是本平台导出的 UI 元素文件：缺少非空 elements 数组");
      return;
    }
    // 上限 200 = 后端 UiElementImportIn.elements 的 max_length。先本地拦是省一趟必然 422
    // 的往返，不是拿它当校验器。
    if (list.length > UI_ELEMENT_IMPORT_MAX) {
      message.error("一次最多导入 " + UI_ELEMENT_IMPORT_MAX + " 条（后端上限），当前文件有 "
        + list.length + " 条，请先用导出时的勾选缩小范围");
      return;
    }
    setImportFileName(filename);
    setImportPreview(null);
    setImportEls(list as UiElementImportEntry[]);
    await runPreview(list as UiElementImportEntry[], importModule);
  }
  /** 打一次预览。落点是**入参**而不是读活 state：换落点后要用「刚选的那个值」重算，
   *  而 setState 是异步的，读活 state 会拿旧值再算一遍（预览说的就不是将要落的那个落点了）。 */
  async function runPreview(list: UiElementImportEntry[], mod: string): Promise<void> {
    setImportBusy(true);
    try {
      setImportPreview(await uiApi.importElementsPreview(buildImportBody(list, mod)));
    } catch { /* 红字已由 client 弹；留在原地换文件或改落点重试 */ }
    finally { setImportBusy(false); }
  }
  /** 预览与提交**共用同一份入参**（后端 UiElementImportIn 的裁定：同一个请求发两次，
   *  这样预览读到的清单与提交真正落库的内容不可能分叉）。 */
  function buildImportBody(list: UiElementImportEntry[], mod: string): UiElementImportBody {
    const body: UiElementImportBody = { project_id: pid, elements: list };
    if (mod !== IMPORT_KEEP) {
      body.module_set = true;
      body.module_id = mod === "__unfiled__" ? null : mod;
    }
    return body;
  }
  /** 向导第 2 步：唯一写点。改名 / 清空归属是**被改写的输入**，不是错误，但用户必须知道
   *  自己导入的东西变了样子（判据取回执的结构化字段，不拿 notes.length 当信号）。 */
  async function submitImport(): Promise<void> {
    if (!importEls || importEls.length === 0) return;
    setImportBusy(true);
    try {
      const out = await uiApi.importElementsCommit(buildImportBody(importEls, importModule));
      const rewrote = out.renamed.length + out.cleared_modules.length;
      closeImport();
      if (rewrote > 0) {
        message.warning("已导入 " + out.imported + " 条，其中 " + rewrote
          + " 条被改写（重名改名 " + out.renamed.length + " · 清模块 "
          + out.cleared_modules.length + "）");
      } else {
        message.success("已导入 " + out.imported + " 条 UI 元素");
      }
      await reload();
    } catch { /* 红字已由 client 弹（配额/归档 403 原话）；向导留着改文件重试 */ }
    finally { setImportBusy(false); }
  }

  // —— 编辑（D120）：改名/定位器/备注/可见性；PATCH 语义 None=不改，body 只装改动项 ——
  // module_id 不在弹窗里：本页没有跨模块移动入口，模块树只做列表筛选，跨模块搬迁超出本修法。
  // project_public 开关是 D120 点名的「可见性」项——新建流把它写死成 true（:136 注释），
  // 开关不开放；编辑流开放它，文案逐字沿用 api.tsx def-public 那句（后端语义相同：
  // 关掉后仅 owner 与项目管理员可见，shared/visibility.py:4）。
  const [editing, setEditing] = useState<Row | null>(null);
  const [eName, setEName] = useState("");
  const [eType, setEType] = useState("css");
  const [eLocator, setELocator] = useState("");
  const [eComment, setEComment] = useState("");
  const [ePublic, setEPublic] = useState(true);

  function openEdit(r: Row): void {
    setEditing(r); setEName(r.name); setEType(r.locator_type); setELocator(r.locator);
    setEComment(r.comment ?? ""); setEPublic(r.project_public);
    openEditModule(r);
  }

  async function submitEdit(): Promise<void> {
    if (!editing) return;
    const v = eName.trim();
    if (!v) { message.warning("元素名必填"); return; }
    if (!eLocator.trim()) { message.warning("定位表达式必填"); return; }
    const body: Record<string, unknown> = { project_id: pid };
    // PATCH 语义 None=不改：没动的字段一个都不发（后端 None 分支不写库，多发一份等于
    // 把「没改」伪造成「按当前值改一次」+ 一次多余的引用门）。module_set 不置真：
    // 弹窗没有模块选择项，绝不把行挪出模块。
    if (v !== editing.name) body.name = v;
    if (eType !== editing.locator_type) body.locator_type = eType;
    if (eLocator.trim() !== editing.locator) body.locator = eLocator.trim();
    const cm = eComment.trim();
    if (cm !== (editing.comment ?? "")) body.comment = cm;
    if (ePublic !== editing.project_public) body.project_public = ePublic;
    // 0134：模块移动（module_set 声明位：null=未分类 / 真 id / 不变则不发）
    const curMod = eModule === "__unfiled__" ? null : eModule;
    if (curMod !== (editing.module_id ?? null)) { body.module_set = true; body.module_id = curMod; }
    if (Object.keys(body).length === 1) { message.info("没有改动可保存"); return; }
    setBusy(true);
    try {
      await uiApi.updateElement(editing.id, body as components["schemas"]["ui_element_update_body"]);
      message.success("元素已更新");
      setEditing(null);
      await reload();
    } catch (e) {
      if (e instanceof ApiErr && e.code === "referenced_by_case") {
        // PATCH 路的引用门只挂在「定位器真的被改掉」上（后端 element_services.py:255
        // 同口径），所以走到这里用户就在改定位器的现场——清单复用删除那条路的同一只弹窗，
        // 编辑窗留在原地：用户要的从来不是「保存失败」四个字，是**哪几条用例**挡着。
        setRefs({ name: editing.name, details: e.details as ElementRefDetails,
          reason: "locator" });
      } // 其余错误 client 已 toast；编辑窗留在原地改
    } finally { setBusy(false); }
  }

  // —— 回收：被引用时后端 409，引用清单必须说清楚（R106） ——
  // reason：同一只清单弹窗被三个入口共用（回收 / 彻底删除 / 改定位器 D120）：默认（undefined）
  // 是删除口，"locator" 是编辑口——标题与第一句按入口措辞，被引用时编辑弹窗不关
  // （用户就在改定位器的现场），清单本体三个入口共用一套 testid 与列表渲染。
  const [refs, setRefs] = useState<{
    name: string; details: ElementRefDetails;
    reason?: "locator";
  } | null>(null);

  function removeOne(r: Row) {
    Modal.confirm({
      centered: true,
      title: "元素放入回收站？",
      content: "「" + r.name + "」进入回收站，可随时恢复；被未回收用例引用时会拒绝并列出是哪几条。",
      okText: "放入回收站", okButtonProps: { danger: true, "data-testid": "ui-element-del-ok" },
      cancelText: "取消",
      onOk: async () => {
        try {
          await uiApi.removeElement(pid, r.id);
          message.success("已放入回收站");
          await reload();
        } catch (e) {
          // 硬拦不是失败是保护：409 的 details 直接开清单弹窗，别让它只化成一句 toast
          if (e instanceof ApiErr && e.code === "referenced_by_case") {
            setRefs({ name: r.name, details: e.details as ElementRefDetails });
          } // 其余错误 client 已 toast
        }
      },
    });
  }

  async function restoreOne(r: Row): Promise<void> {
    try {
      await uiApi.restoreElement(pid, r.id);
      message.success("已恢复");
      await reload();
    } catch { /* toast；同名被占 409 要说人话，不静默改名 */ }
  }

  // —— 彻底删除（回收站出口）：逐字输名，服务端同样硬校验 + 引用硬拦（R53/R106） ——
  const [purge, setPurge] = useState<{ id: string; name: string } | null>(null);
  const [purgeName, setPurgeName] = useState("");
  const [purging, setPurging] = useState(false);

  async function submitPurge(): Promise<void> {
    if (!purge) return;
    setPurging(true);
    try {
      await uiApi.purgeElement(pid, purge.id, purgeName);
      message.success("已彻底删除，元素名可以重新使用");
      setPurge(null); setPurgeName("");
      await reload();
    } catch (e) {
      if (e instanceof ApiErr && e.code === "referenced_by_case") {
        setRefs({ name: purge.name, details: e.details as ElementRefDetails });
        setPurge(null); setPurgeName("");
      } // 其余错误（name_mismatch 等）保持弹窗打开，改名重试或取消
    } finally { setPurging(false); }
  }

  /** 批量放入回收站：后端只有单行 removeElement，逐条串行；被未回收用例引用的会以
   *  409 记成单条失败（原因原话进播报），不假装整批成功。 */
  function batchRemove(): void {
    if (!pickedRows.length) return;
    Modal.confirm({
      centered: true,
      title: "把选中的 " + pickedRows.length + " 条元素放入回收站？",
      content: "放入回收站后可以随时恢复；被未回收用例引用的元素会被拒绝，失败的会单独报出来。",
      okText: "放入回收站", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(pickedRows,
            (r) => uiApi.removeElement(pid, r.id).then(() => undefined),
            (r) => r.id, (r) => r.name);
          announceBatch(res, "已放入回收站");
          sel.clear();
          await reload();
        } finally { setBatchBusy(false); }
      },
    });
  }

  /** 批量彻底删除（回收站出口）：purgeElement 要逐行 confirm_name，批量时用一次总确认
   *  写明不可恢复，逐条把元素名送进同一接口——禁止静默硬删。 */
  function batchPurge(): void {
    if (!pickedRows.length) return;
    Modal.confirm({
      centered: true,
      title: "彻底删除选中的 " + pickedRows.length + " 条元素？",
      content: "物理删除后无法恢复；被未回收用例引用的元素会被拒绝，失败的会单独报出来。",
      okText: "彻底删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(pickedRows,
            (r) => uiApi.purgeElement(pid, r.id, r.name).then(() => undefined),
            (r) => r.id, (r) => r.name);
          announceBatch(res, "已彻底删除");
          sel.clear();
          await reload();
        } finally { setBatchBusy(false); }
      },
    });
  }

  // 正常行的把手装配（对位 MeterSphere 列表操作列）：核心动作（编辑 / 复制 / 回收）画成
  // 常驻圆形图标，低频的「历史」进 ⋯ 菜单。权限位逐个照旧：编辑=update、复制=create、
  // 回收=delete、历史=read；无位不渲染（隐藏不是禁用）。
  // 只有低频项没有核心动作时（如只读成员仅可见历史）沿用旧形态：裸按钮，不套空 ⋯。
  function normalRowOps(r: Row) {
    const ops: RowOperatorItem[] = [
      ...(canUpdate ? [{ key: "edit", label: "编辑", icon: <EditOutlined />,
        tone: "primary" as const, testId: "ui-element-edit",
        onClick: () => openEdit(r) }] : []),
      // 复制走 canCreate（后端 ui_element_copy 的 ctx.require 就是这枚位）。挂 update 上
      // 会同时造出两种错位：有更新位的人看得见按钮、点了 403；有创建位的人看不见按钮。
      ...(canCreate ? [{ key: "copy", label: "复制", icon: <CopyOutlined />,
        tone: "primary" as const, testId: "ui-element-copy",
        onClick: () => { setCopyName(""); setCopyModule(COPY_FOLLOW); setCopySrc(r); } }] : []),
      ...(canDelete ? [{ key: "del", label: "回收", icon: <DeleteOutlined />,
        tone: "danger" as const, testId: "ui-element-delete",
        onClick: () => removeOne(r) }] : []),
    ];
    const items: RowActionItem[] = [
      ...(canRead ? [{ key: "logs", label: "历史", testId: "ui-element-logs",
        onClick: () => void openLogs(r) }] : []),
    ];
    if (ops.length === 0 && items.length === 0) return null;
    if (ops.length === 0 && items.length === 1) {
      const it = items[0];
      return (
        <Button size="small" data-testid={it.testId}
          aria-label={it.label + "-" + r.name} onClick={it.onClick}>
          {it.label}
        </Button>
      );
    }
    return (
      <RowActions testId="ui-element-row-actions" operators={ops} items={items} />
    );
  }

  // D715：「所属模块」列把 module_id 翻成模块名。两棵树都进表——正常视图的行也可能
  // 挂着回收态模块；树里查不到（陈旧 id）落「—」，不拿 id 冒充名字。
  const moduleName = useMemo(() => {
    const m = new Map<string, string>();
    const walk = (nodes: ModNode[]) => {
      for (const n of nodes) { m.set(n.id, n.name); if (n.children?.length) walk(n.children); }
    };
    walk(tree); walk(recycledTree);
    return m;
  }, [tree, recycledTree]);

  // 列定义抽成变量：「没有删除位 → 导出所选」要复用同一份列（exportRowsCsv 读 dataIndex），
  // 回收站视图/窄档的收列结果也跟表格同源，不另算一份。
  // D715：列清单对齐 MeterSphere 元素库的 12 列（11 数据列 + 勾选列）。首屏不全摊——
  // 7 列 defaultHidden 收进「更多列」（UI_ELEMENT_COL_CHOICES 同键），首屏只留主干列。
  const colsBase: NonNullable<AdminTableProps<Row>["columns"]> = [
    // D715：ID 列对齐 MS——完整 id 在 hover title 里，格内只画前 8 位。
    // 宽度依据：8 个等宽字符（13px×0.6≈7.8）≈62 + 内边距 16 ≈ 78 → 取 96。
    // D1083：ID 是 MS 元素库首屏的标识列（实测 MS 表头第二列即 ID），改为默认可见；
    // 窄档（≤1439）另收——见下方 cols 前的 narrowCols 过滤与宽账。
    { title: "ID", key: "id", dataIndex: "id", width: 96, render: (v: string) => (
      <Tooltip title={v}>
        <Typography.Text className="tp-text-sm" style={{ fontFamily: "monospace" }}
          data-testid={"ui-element-id-" + v}>{v.slice(0, 8)}</Typography.Text>
      </Tooltip>) },
    { title: "元素名称", key: "name", dataIndex: "name", width: 180, render: (v: string) => (
      // 2026-12-11：勾选列（SELECT_COL_WIDTH）进表后，左树占 288 的这一页容器只有 884px，
      // 原 200 让整表 972 溢出 88。名称 200→180、表达式 280→224，合计回到 808，
      // 加勾选列 72 = 880 ≤ 884（真浏览器量过，见 .tmp/overflow-audit.mjs）。
      <span data-testid="ui-element-row-name">{v}</span>) },
    // §11.4.18 回收站「删除人/删除时间」两列——模板整组读 shownRecycled（D180：跟数据走），
    // 单元格再按 r.status 逐行兜底。
    // 为什么必须守卫：同一份 updated_by/updated_at 在正常行上是「最后编辑人/时间」
    // （update 也写它们），标成「删除人」就是说谎；只有回收站里每行都是回收过的，
    // 最后那次写操作才恰好是回收本身（回收落 updated_by 见 element_services.ui_element_delete），
    // 「删除人」才名副其实。
    ...(shownRecycled && !narrowCols ? [
      { title: "删除人", key: "delby", width: 96, render: (_: unknown, r: Row) => (
        // 非回收行不画（混合/陈旧数据里画了就是说谎）；查不到人落「—」，不拿 user id 冒充人名
        r.status === "recycled"
          ? <span data-testid="ui-element-recycled-by">{r.updated_by_name ?? "—"}</span>
          : <span>—</span>) },
      { title: "删除时间", key: "delat", width: 132, render: (_: unknown, r: Row) => (
        // 换算走 shared/timefmt（§3.4-6，R68 教训），非回收行不画（同删除人列）。
        // D423 宽度推导（同「更新时间」列，见下）：值「2026-11-15 11:24」16 字符
        // tabular-nums（body --tp-fs-md 13px）≈ 16×7 ≈ 112 + middle 内边距 16 ≈ 128 → 取 132；
        // 表头「删除时间」4 字 × 12（thead --tp-fs-sm）= 48 + 16 = 64 ≤ 132，整词不折。
        r.status === "recycled" ? (
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="ui-element-recycled-at">
            {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
          </Typography.Text>) : <span>—</span>) },
    ] : []),
    { title: "定位类型", key: "locator_type", dataIndex: "locator_type", width: 80, render: (v: string) => (
      // D423 宽度推导：这是枚举列，实际要装的只有 5 个词表标签
      // （LOCATOR_COLOR：id/css/xpath/text/name，最长「xpath」5 拉丁字符）。
      // Tag 用 --tp-fs-sm 12px，拉丁字符 ≈7px → 内容 ≈35 + antd Tag padding-inline
      // 7×2 = 49；表头「定位方式」4 中文字 ×12 = 48；两者取大约 49 + middle
      // 内边距 16 ≈ 65 → 取 80，枚举 Tag 与表头都完整不折。原 110 是拍脑袋宽，
      // 挤掉了 P0 内容列（表达式）——枚举列不该比标识内容还贵。
      <Tag data-testid={"ui-element-tag-" + v} color={LOCATOR_COLOR[v] ?? "default"}>{v}</Tag>) },
    { title: "元素定位", key: "locator", dataIndex: "locator", width: narrow ? 208 : 224, ellipsis: true, render: (v: string) => (
      // D423：定位表达式是元素库的 P0 标识内容，原列没写 width（自适应），被
      // antd auto layout 连同定宽列一起压成「i...」——给它显式宽度是对的，
      // 但 D423 那份推导算错了可内容宽：它只减了左树 288，漏掉全局导航那一层。
      // 2026-12-10 表尺实测（layoutSweepUiPerf）：1440 档 .ant-table-content 的
      // clientWidth = 894（over=70 与列宽合计 964 相减得到，不是估的），
      // 所以"1285px 下约 973px"这个前提不成立。
      // 2026-12-11 再算一次：勾选列 72 进表后可用宽只剩 894−72=822，
      // 取值 224 = 822 − 其余五列 598（180+80+96+132+96）− 4 余量，
      // 仍是全表最宽的内容列（缺陷就是被枚举列压死，这条判断不随总数变）。
      // D836：1024 展开态（侧栏展开）实测表体 cw=694、列宽和 706（勾选 72 + 180 + 80 + 224 + 150）
      // → 溢 12。≤1200 档（narrow）把定位列 224→208 留 4px 余量，仍是最宽内容列
      // （208>180）；1280/1152 展开与折叠态实测零溢（cw 782/822/888/928）。
      // 值不进「只在 tooltip」：整条值直接渲染（超长才就地省略 + hover 复制）——
      // 复制入口与 ellipsis tooltip 原样保留（e2e uiElements.spec ① 依赖 copy 图标与 tooltip）。
      <Typography.Text style={{ maxWidth: "100%" }} copyable={{ text: v }}
        ellipsis={{ tooltip: v }}>{v}</Typography.Text>) },
    // D715：以下 6 列是 MS 元素库有、本页原先没有的——全部 defaultHidden（首屏只留主干）。
    { title: "描述", key: "comment", dataIndex: "comment", width: 160, render: (v?: string) => (
      v?.trim() ? <span data-testid="ui-element-comment">{v}</span> : "—") },
    { title: "所属模块", key: "module", width: 120, render: (_: unknown, r: Row) => {
      if (!r.module_id) return "未分类";
      return moduleName.get(r.module_id) ?? "—";
    } },
    { title: "创建人", key: "creator", width: 100, defaultHidden: true, render: (_: unknown, r: Row) => (
      r.created_by_name ?? "—") },
    { title: "创建时间", key: "created", width: 150, defaultHidden: true, render: (_: unknown, r: Row) => (
      <Typography.Text type="secondary" className="tp-text-sm">
        {fmtTime(r.created_at, { seconds: false }) ?? "—"}
      </Typography.Text>) },
    { title: "更新人", key: "updby", width: 100, defaultHidden: true, render: (_: unknown, r: Row) => (
      r.updated_by_name ?? "—") },
    ...(narrowCols ? [] : [{ title: "关联用例数", key: "used_by", dataIndex: "used_by", width: 96, defaultHidden: true, render: (v: number) => (
      // D423：表头「关联用例数」5 中文字 ×12 = 60 + 内边距 16 = 76；值是短整数，
      // 96 够表头整词不折（原 110 略宽，让 14px 给标识内容无意义，取 96）。
      <span data-testid="ui-element-used-by">{v}</span>) }]),
    // 回收站里撤掉「更新时间」：它与上面那格「删除时间」是**同一条 updated_at、
    // 同一个 fmtTime**，并排两格永远一模一样——不会让人多知道一件事，只会让人
    // 怀疑其中一格算错了。套件页 uiSuites.tsx:268 早已同口径（L17 记的那处
    // "明知与兄弟页不一致"就是这一处，本轮收口）。
    // D1083：MS 首屏没有「更新时间」列（实测表头止于「操作」，审计列在列设置里）。
    // 改为 defaultHidden（同 CHOICES），勾回即显示；回收站视图与窄档照旧整列不渲染。
    ...(shownRecycled || narrowCols ? [] : [
    { title: "更新时间", key: "upd", width: 132, defaultHidden: true, render: (_: unknown, r: Row) => (
      // D423 宽度推导：值「2026-11-15 11:24」（fmtTime seconds:false，16 字符），
      // tabular-nums 数字等宽 ≈7px/字符 → ≈112 + middle 内边距 16 ≈ 128 → 取 132
      // （场景页 upd 列同值先例 scenes.tsx:1262）；表头「更新时间」4×12=48+16=64 ≤ 132。
      // 原 150 是宽裕估计，收窄 18px 让表达式列多出实际可读宽度。
      <Typography.Text type="secondary" className="tp-text-sm">
        {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
      </Typography.Text>) },
    ]),
    // 行操作（对位 MeterSphere 列表操作列）：操作列宽 150、固定右；正常行核心动作画成
    // 圆形图标（编辑/复制/回收），历史进 ⋯；回收行只给恢复 + 彻底删除两枚圆形图标。
    // 行身份按 r.status 判（D180）：在途/失败时视图标记会与行脱节，恢复/彻底删除
    // 绝不落到正常行上；回收行也不给正常视图的回收入口。权限位不动。
    { title: "操作", key: "rowactions", width: 150, fixed: "right", render: (_, r) => {
      if (r.status === "recycled") {
        if (!(canUpdate || canDelete)) return null;
        const ops: RowOperatorItem[] = [
          ...(canUpdate ? [{ key: "restore", label: "恢复", icon: <UndoOutlined />,
            tone: "primary" as const, testId: "ui-element-restore",
            onClick: () => void restoreOne(r) }] : []),
          ...(canDelete ? [{ key: "purge", label: "彻底删除", icon: <DeleteOutlined />,
            tone: "danger" as const, testId: "ui-element-purge",
            onClick: () => { setPurge({ id: r.id, name: r.name }); setPurgeName(""); } }] : []),
        ];
        return <RowActions testId="ui-element-row-actions" operators={ops} />;
      }
      // D677：正常行核心动作（编辑 / 复制 / 回收）走 normalRowOps（见该函数）。
      // 回收行不进这一支（上面那支按 r.status 判）：后端对回收态源直接 404——回收站是
      // 「已经决定不要」的暂存区，从那里复制等于绕开恢复那条路的重名检查，摆个必失败的按钮是骗人。
      return normalRowOps(r);
    } },
  ];
  // D1083：窄档（≤1439）在套用户偏好之前先收「ID」（先例 uiCases.tsx:1203 同序）——
  // 窄档原本 5 格（勾选 72 + 名称 180 + 类型 80 + 定位 208/224 + 操作 150）已经贴着
  // 量测到的表体可视宽：1280 展开 782、1024 展开 694。ID 96 进首屏只给 ≥1440：
  // 宽档 1440 勾选 72 + ID 96 + 名称 180 + 类型 80 + 定位 224 + 操作 150 = 802，
  // 表体实测 1048（折叠）/942（展开）均装得下；窄档仍是 5 格，宽账不变。
  // D1160：先按视口收（窄档不收 ID），再按表卡实测宽从低优先级收「所属模块」「描述」：
  //   全列 1082 → 收所属模块 120 = 962（1440 折叠 1048、1280 折叠 888 装得下）
  //   → 再收描述 160 = 802（1440 展开 942）；窄档（无 ID、定位 208）986 → 866 → 706；
  //   1024 展开（narrow 定位 208）706 仍 > 694 → 继续收定位 208 ——
  //   实际最后一档由下面的循环按当前显示列实宽判定，不写死档位。
  //   「关联用例数」自 D1083 默认收起、本就不在首屏，不参与这条收列链。
  let colsForWidth = narrowCols ? colsBase.filter((c) => c.key !== "id") : colsBase;
  if (tableBoxW != null) {
    for (const k of ["module", "comment", "locator"] as const) {
      const shownNow = applyColumnPrefs(colsForWidth, colPref);
      if (columnsScrollX(shownNow, SELECT_COL_WIDTH, 0) <= tableBoxW) break;
      colsForWidth = colsForWidth.filter((c) => c.key !== k);
    }
  }
  const shownCols = colsForWidth;
  const cols = applyColumnPrefs(shownCols, colPref);
  // 表宽现算（同 D1061 的 scrollX 口径）：可见列声明宽 + 勾选列 72。不再靠 --tp-table-min
  // 的静态保底把表撑出容器——那正是 D1160 恢复两列后 8 档全部横溢 36–414 的成因。
  const uiElementScrollX = columnsScrollX(cols, SELECT_COL_WIDTH, 0);

  // D733：左树抽成变量——桌面放 288 列，窄屏放 Drawer，同一份配置。
  const treeNode = (
    <Card size="small">
  <ModuleTree
    projectId={pid} tree={tree} recycled={recycledTree}
    inRecycled={inRecycled} onToggleRecycled={(v) => patchFilters({ inRecycled: v })}
    selected={moduleId} onSelect={(id) => patchFilters({ moduleId: id })}
    onChanged={() => void reload()}
    canManage={canModDelete} canCreate={canModCreate}
    apiBase="/ui-modules" allLabel="全部元素" noun="元素"
    allowMove allowSort
    // 树与列表在同一把 Promise.all 里（fetchPage），失败时两边一起停：
    // 不传给树的话，回收站视图会在「没取到」时画一句「回收站是空的」。
    loadError={loadError}
    // D423（补刀）：本页列表只有元素，徽标就必须只数元素。旧做法是读合成数
    // count（元素+用例）再拿 tooltip 解释「徽标比行数大是正常的」——同一个
    // 业主裁定在 UI 用例页已判过：解释不等于修好，数字自相矛盾的徽标看着就是坏了。
    countKey="element_count"
    countTip={"这个数字是这个模块下的未回收元素数（直属，不含子模块）——与下面的列表同一口径。"}
  />
    </Card>
  );

  return (
    <>
<div className="tp-fill tp-tree-page">
      <MasterDetail
        sideWidth={narrow ? 120 : 288}
        sideStyle={narrow ? { marginBottom: 8 } : undefined}
        resizable={!narrow} sideStorageKey="ui-elements.tree.width" projectId={pid}
        dragLabel="调整模块树宽度"
        side={narrow ? (
          <>
            <Button data-testid="ui-elements-tree-drawer-open" onClick={() => setTreeDrawerOpen(true)}>模块树</Button>
            <Drawer title="模块树" placement="left" width="min(320px, 90vw)"
              open={treeDrawerOpen} onClose={() => setTreeDrawerOpen(false)} destroyOnHidden>
              {treeNode}
            </Drawer>
          </>
        ) : treeNode}
      >
          {/* 与左栏同构的一张面板卡：工具条 / 表 / 页码三段都住进卡体，两栏共用上下两条边。 */}
          <ListPanel toolbar={(<>
          {/* D220：D47-a 三件套 + 关键词**同一条线**（2026-11-26 统一）：筛选在左、动作在右。 */}
          <ListToolbar
            projectId={pid} viewType="ui_element"
            filter={advFilter} onFilterChange={(f) => { setAdvFilter(f); setCurrent(1); }}
            allColumns={UI_ELEMENT_COL_CHOICES}
            columnPref={colPref} onColumnPrefChange={setColPref}
            canSaveView canDeleteView
            valueOptions={{ locator_type: LOCATOR_OPTIONS }}
            /* 关键词放 lead（工具栏最前、不参与折叠）：它是这一页最常用的动作，
               排在「高级搜索/列设置」之后等于让人先掠过工具再找搜索。 */
            lead={(
            /* 关键词是服务端契约（D47-b 步5d）：打字只动 qText（受控现值），提交才进 load
               依赖（kw）。提交口恰好三个：Enter、放大镜钮、allowClear 清空——antd 5.29 的
               Input.Search 把三条路径都汇进 onSearch。onChange 里**绝不**发请求；
               空/纯空白提交 = 不带 keyword 参数（scenes.tsx 步5b 同法）。 */
            <Input.Search data-testid="ui-element-search" allowClear style={{ width: 240 }}
              placeholder="搜索元素名" value={qText}
              onChange={(e) => setQText(e.target.value)}
              onSearch={(v) => patchFilters({ kw: v.trim() })} />
            )}
            extra={(
            <>
              <Tooltip title="刷新"><Button icon={<ReloadOutlined />} data-testid="ui-element-reload"
                aria-label="刷新" onClick={() => void reload()} /></Tooltip>
              {/* P0-1 导入 / 全量导出（手法照 uiCases.tsx 的同一枚 Dropdown）：两个都是「不在
                  某一行上」的动作，所以不放批量菜单（那里勾了行才有意义），也不各占一枚顶栏
                  按钮（顶栏已经很挤，且新建是这里唯一的主按钮）。权限分开门：导入是写（后端
                  预览/提交两位都是 ui:element:create），导出是读（ui:element:read）——只读成员
                  只看得见「全量导出」。回收站视图整组不渲染：导出口只认非回收行（UiElementExportIn
                  的围栏），导入更是只往正常视图落，对着回收站列表摆这两个把手是两扇假门。 */}
              {(canCreate || canRead) && !inRecycled && (
                <Dropdown trigger={["click"]} menu={{
                  items: [
                    ...(canCreate
                      ? [{ key: "import", label: <span data-testid="ui-element-import">导入 JSON</span> }] : []),
                    ...(canRead
                      ? [{ key: "export",
                          label: <span data-testid="ui-element-export">全量导出 JSON（不受筛选影响）</span> }] : []),
                    ...(canRead
                      ? [{ key: "excel-template", label: <span data-testid="ui-element-excel-template">下载 Excel 模板</span> },
                          { key: "excel-export", label: <span data-testid="ui-element-excel-export">全量导出 Excel（不受筛选影响）</span> }] : []),
                    ...(canCreate
                      ? [{ key: "excel-import", label: <span data-testid="ui-element-excel-import">从 Excel 导入（ID 存在则更新）</span> }] : []),
                  ],
                  onClick: ({ key }) => {
                    if (key === "import") setImportOpen(true);
                    // 后端 UiElementExportIn 只认 project_id + element_ids，**不读**本页的模块/
                    // 关键词/高级筛选，所以这一枚的名字必须说「不受筛选影响」而不是「当前结果」——
                    // 用户筛到 3 条再点它，拿回来的仍是全项目，那句话别说成 3。
                    if (key === "export") void exportElementsByIds(null);
                    if (key === "excel-template") void downloadExcelTemplate();
                    if (key === "excel-export") void exportExcel(null);
                    if (key === "excel-import") { setExcelOpen(true); setExcelPreview(null); setExcelB64(""); }
                  },
                }}>
                  <Tooltip title="更多"><Button icon={<MoreOutlined />} aria-label="更多"
                    data-testid="ui-element-more" loading={exporting} /></Tooltip>
                </Dropdown>
              )}
              {canCreate && !inRecycled && (
                <Button type="primary" icon={<PlusOutlined />} data-testid="ui-element-new"
                  onClick={openCreate}>
                  新建元素
                </Button>
              )}
            </>
            )} />
          {/* 刻意不给 ×：脚注（:311）与空态都读 loadError，关掉这条等于把「元素没取到」
              擦成「还没有元素，点右上角新建元素」——消掉证据的那一下正好把故障演成实测空。 */}
          {loadError && (
            <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="ui-element-load-error"
              message="元素列表加载失败" description={loadError} />
          )}
          {/* 落点横幅（D47-b 步5d 语义改造）。旧版拿 rows.find 一条腿说「存在/不存在」，
              页码模式后 rows 只是当前页——被筛选/翻页挡住≠不存在，照旧写就是说谎。
              现在每条分支只说自己那腿证据撑得住的话：
              ① 行在当前页（hitRow）→「已标出」（行确实画着并高亮）；
              ② 详情探针 found 而不在本页 → 元素还在，按在场的已提交筛选点名嫌疑人
                （都不在场就直说「在后面的页里」——指给下方页码，不许赖给不在场的凶手）；
              ③ 探针 404 → 详情只认未回收元素：正常视图说「不存在或已被放入回收站」，
                回收站视图说「详情不认已回收的行」，两边都不把「没取到」演成「不存在」；
              ④ 探针故障 → 存在性不可知，如实说确认不了（刷新是真把手）；
              ⑤ 探针在途 → 只说「正在确认」，不许抢跑下结论。
              每条分支的出口（清搜索/切模块/翻页/刷新）都是真在场的把手——§13 纪律 1。 */}
          {hitId && (
            <Alert type="info" showIcon closable data-testid="ui-element-hit" style={{ marginBottom: 12 }}
              message={hitRow
                ? "快捷搜索定位到「" + hitRow.name + "」——已在下表标出这一行。"
                : "快捷搜索定位到「" + (hitProbe.status === "found" ? hitProbe.name : hitId) + "」"
                  + (hitProbe.status === "pending" ? "——正在向元素详情确认这条元素…"
                    : hitProbe.status === "found"
                      ? (inRecycled
                        // found = 详情取到了 = 这条还没进回收站（getElement 对回收行 404），
                        // 所以它在回收站视图里永远等不到——说「翻页找」是指错路。
                        ? "——这条元素还在，而且它不在回收站里：退出回收站视图就能在正常列表里找到它。"
                        : kw.trim() && moduleId
                        ? "——这条元素还在，但不在当前这一页（可能被已提交的搜索关键词或左上的模块筛选挡住——清空搜索框或点「全部元素」就能看到它）。"
                        : kw.trim()
                          ? "——这条元素还在，但不在当前这一页（被已提交的搜索关键词挡住了），换个关键词或清空搜索框就能看到它。"
                          : moduleId
                            ? "——这条元素还在，但不在当前这一页（可能被左上的模块筛选挡住——点「全部元素」或换个模块看看）。"
                            : "——这条元素还在，但不在当前这一页：它在列表后面的页里，用下方页码翻过去就能看到。")
                      : hitProbe.status === "missing"
                        ? (inRecycled
                          ? "——但这一条不在当前页里：元素详情接口只认未回收的元素，它不认已回收的行；若这条在回收站里，请翻回收站的页码找它。"
                          : "——这一条不在当前页里，元素详情也说查不到它：要么不存在，要么已被放入回收站（可切到回收站视图翻找）。")
                        : "——但它现在确认不了：元素详情没取到，这不代表这条元素不存在，刷新或修好列表后再看。")
              }
              description="这条是 Ctrl+K 直达带过来的：URL 里带着元素 id，页面把它认出来；行在当前页时会高亮那一行。"
              onClose={() => setHitId(null)} />
          )}
          </>)}>
          {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：正常视图 [批量放入回收站 + 导出所选 JSON]，
              回收站 [批量彻底删除 + 导出所选 JSON]。删除/彻底删除只摆给有删除位的人（没位就
              不摆点了就 403 的假钮）；「导出所选」走 P0-1 的 JSON 快照（可回灌成新元素），与顶栏
              「全量导出」同一条后端腿，只是带上勾选的 id——条数只认回执 exported，不拿
              pickedRows.length 冒充。彻底删除是唯一的不可逆动作：一次总确认写明「无法恢复」，
              逐条把元素名交给同一个 purge 接口（后端仍按 confirm_name 硬校验），不静默硬删。 */}
          {/* D1160：表卡容器实测宽（ResizeObserver）——给 .tp-tablecard 的 flex 链补一环，
              与 caseReviewDetail.tsx:910 的包裹同形；inline 是为了让这层本身参与满高链。 */}
          <div ref={setTableBoxEl}
            style={{ flex: "1 1 auto", minHeight: 0, minWidth: 0, display: "flex", flexDirection: "column" }}>
          <AdminTable<Row> rowKey="id" loading={loading} dataSource={rows}
            dragSort={canUpdate && !shownRecycled && rows.length > 1
              ? { rowId: (r) => r.id, onReorder: moveTo, testIdPrefix: "ui-element" } : undefined}
            batchMenu={rowSelBatch({ ...sel.bulk, count: pickedRows.length }, [
              ...(!shownRecycled && canUpdate
                ? [{ key: "batch-edit", label: "批量编辑", testId: "ui-element-batch-edit",
                    onClick: () => setBatchEditOpen(true) }]
                : []),
              ...(!shownRecycled && canCreate
                ? [{ key: "batch-copy", label: "批量复制", testId: "ui-element-batch-copy",
                    onClick: () => { setBcModule(COPY_FOLLOW); setBatchCopyOpen(true); } }]
                : []),
              ...(canDelete ? (shownRecycled
                ? [{ key: "purge", label: "批量彻底删除", danger: true, testId: "ui-element-batch-purge", onClick: batchPurge }]
                : [{ key: "delete", label: "批量放入回收站", danger: true, testId: "ui-element-batch-delete", onClick: batchRemove }])
                : []),
              // 导出所选：读位（ui:element:read）就摆 JSON 快照这一条——它是可回灌的正式格式。
              // 读位都没有的人（只读都算不得）不摆导出，勾选列照常出现但菜单里只剩删除/取消。
              ...(canRead
                ? [{ key: "export-json", label: "导出所选（JSON）", testId: "ui-element-batch-export-json",
                    onClick: () => void exportElementsByIds(pickedRows.map((r) => r.id)) },
                   { key: "export-excel", label: "导出所选（Excel）", testId: "ui-element-batch-export-excel",
                    onClick: () => void exportExcel(pickedRows.map((r) => r.id)) }]
                : []),
            ], "ui-element-batch-bar", batchBusy)}
            rowSelection={sel.rowSelection}
            rowClassName={(r) => (r.id === hitId ? "tp-row-hit" : "")}
            locale={{ emptyText: loadError ? (
              // 失败不许画成空（§11.7.5）：error 变体 + 真重试把手，文案逐字保留。
              <EmptyState variant="error" title="元素列表没取到，以上方的加载失败提示为准"
                primary={<Button size="small" onClick={() => void reload()}>重试</Button>} />
            ) : (
              <EmptyState
                // 归因读真实筛选态（规范 §6.5，口径同 api.tsx:1302）：关键词/模块/高级条件
                // 任一条在场就是「筛空」，不是「还没有」。
                // D47-b 步5d：表渲染的就是服务端筛后的当前页，空表只说明「当前条件下后端
                // 没给行」。归因读的全是**已提交**的筛选（kw 不是 qText）——输入框里没敲
                // 回车的那半截关键词不许替用户背锅；旧「rows.length 还有行→怪筛选」那条腿
                // 随本地过滤一起退役（rows 本身就是筛后的）。（scenes.tsx 步5b 同口径）
                // D417：同一个 isFiltered 同时决定变体与把手——两把尺子早晚分叉。
                variant={shownRecycled ? "first"
                  : isFiltered ? "filtered" : "first"}
                title={shownRecycled ? "回收站是空的"
                  : kw.trim() ? "没有匹配的元素，换个关键词试试"
                    : moduleId ? "该模块下还没有元素"
                      // D417 改口径（口径见 D417 台账留痕）：原先这句指路右上角，而那枚钮
                      // 挂在 FilterBar 的 canCreate 之后——无新建权限时空态承诺自己藏掉的把手。
                      // 现在把手画在空态里、且只在 canCreate 分支画，指路句随之退役。
                      : canCreate ? "还没有元素" : "还没有元素（你没有新建权限）"}
                primary={shownRecycled ? undefined
                  : isFiltered ? (
                    <Button size="small" data-testid="ui-element-empty-clear"
                      onClick={clearAllFilters}>清除筛选</Button>
                  ) : canCreate ? (
                    <Button type="primary" icon={<PlusOutlined />}
                      data-testid="ui-element-new-empty"
                      onClick={openCreate}>
                      新建元素
                    </Button>
                  ) : undefined} />
            ) }}
            columns={cols}
            // D715：defaultHidden 把首屏压到 4 业务列后，宽合计 <800，AdminTable 的
            // --tp-table-min 不再写；auto layout 会把 224 的元素定位列按比例摊薄（D423 老病）。
            // fixed 让 colgroup 的显式 width 真生效（同 adbDiscover.tsx / api.tsx）。
            tableLayout="fixed"
            // D1160：表宽改现算（可见列 + 勾选列 72，按容器实测宽逐列收过之后）。
            // 不再让 AdminTable 按列宽合计写 --tp-table-min：那个静态保底正是恢复两列后
            // 8 档横溢 36–414 的来源（D715 时合计 802<800 才没触发）。
            scroll={{ x: uiElementScrollX }}
            tableMinWidth={0}
          />
          </div>
          {/* D47-b 步5d：共享页码分页器。total 缺键（响应没带 total）时 ListPager 整块不渲染；
              「共 N 条」从此只有服务端这一张嘴——旧脚注拿本地 visible.length / rows.length
              现攒「共」的日子随本地过滤一起退役了。
              版式：脚注与页码同排三列 grid（左注 / 中页码 / 右空位），页码仍精确居中，
              表下方少一整行（口径同 api.tsx 的页码行）。 */}
          <ListFooter
            current={current} pageSize={pageSize} total={total}
            onPage={setCurrent} onPageSize={setPageSize}
            note={<>
              {/* D47-b 步5d：hasMore 那句「本页取到 N 条（单页上限 200，后面还有没取的）」随游标
                  世界退役——页码模式下下一页永远点得到，「还有没取的」不再是脚注能说的事；
                  「共」归 ListPager 报服务端 total，脚注不再现攒。失败清行清 total，
                  「上次取到 N 条」那条腿也没有意义了——失败就清行，这里只剩一句真话（照 uiCases.tsx）。
                  「选中模块」不写「含子模块」：按模块筛选只看这个模块自己的行，与树徽标
                  同口径（后端 module_services.py:100）。文案不许比代码多说（R120）。
                  D423 注：三棵 UI/ADB 树里，UI 用例页读 case_count、本页读 element_count
                  （ModuleTree countKey），ADB 页只有一种资产、仍读合成 count。
                  「直属」三页同义；「徽标数什么」各按本页资产说。 */}
              {loadError ? "本次列表加载失败，本行计数不作数" : ""}
              {moduleId ? "（选中模块）" : ""}{shownRecycled ? " · 回收站视图" : ""}
            </>}
          />
          </ListPanel>
      </MasterDetail>
</div>

      {/* 新建元素：快速弹窗（§11.4.11） */}
      {/* D1721：弹窗标题/确认钮对齐 MS 实测「创建元素」弹窗（MS 创建元素 dialog 标题=创建元素，
          按钮=取消/确定）。页面上的 [新建元素] 入口钮与空态文案属于冻结口径，不在此改。 */}
      <Modal centered open={creating} title="创建元素" okText="确定" cancelText="取消"
        confirmLoading={busy} data-testid="ui-element-new-modal"
        okButtonProps={{ "data-testid": "ui-element-new-ok" }}
        onOk={() => void submitCreate()} onCancel={() => setCreating(false)}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <EditorField label="元素名称" required>
            <Input data-testid="ui-element-name" maxLength={200} value={cName} autoFocus
              placeholder="元素名，如「登录按钮」（项目内唯一）" onChange={(e) => setCName(e.target.value)} />
          </EditorField>
          <EditorField label="所属模块" required>
            <Select data-testid="ui-element-new-module" style={{ width: "100%" }} value={cModule}
              placeholder="请选择" options={moduleOptions} onChange={setCModule} />
          </EditorField>
          <EditorField label="定位类型" required>
            <Select data-testid="ui-element-type" style={{ width: "100%" }} value={cType}
              placeholder="定位类型"
              listHeight={420} options={LOCATOR_OPTIONS} onChange={setCType} />
          </EditorField>
          <EditorField label="元素定位" required>
            <Input data-testid="ui-element-new-locator" maxLength={500} value={cLocator}
              placeholder="定位表达式，如 #submit-btn 或 //button[@type='submit']"
              onChange={(e) => CLocator(e.target.value)}
              onPressEnter={() => void submitCreate()} />
          </EditorField>
          <EditorField label="描述">
            <Input.TextArea data-testid="ui-element-new-comment" maxLength={500} rows={2} value={cComment}
              placeholder="备注（可选）" onChange={(e) => setCComment(e.target.value)} />
          </EditorField>
        </Space>
      </Modal>

      {/* 编辑元素（D120）：字段与新建弹窗同一套把手（名称 / 类型同词表 / 表达式 / 备注），
          外加可见性开关；初值从行 prefilled。不含模块选择项——跨模块搬迁另有门径与否都
          不在这扇窗里（module_set 恒不置真，行不会被挪走）。 */}
      <Modal centered open={editing !== null} title="编辑元素" okText="保存" cancelText="取消"
        confirmLoading={busy} data-testid="ui-element-edit-modal"
        okButtonProps={{ "data-testid": "ui-element-edit-ok" }}
        onOk={() => void submitEdit()} onCancel={() => setEditing(null)}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Input data-testid="ui-element-edit-name" maxLength={200} value={eName} autoFocus
            placeholder="元素名，如「登录按钮」（项目内唯一）" onChange={(e) => setEName(e.target.value)} />
          <Select data-testid="ui-element-edit-type" style={{ width: "100%" }} value={eType}
            listHeight={420} options={LOCATOR_OPTIONS} onChange={setEType} />
          <Input data-testid="ui-element-edit-locator" maxLength={500} value={eLocator}
            placeholder="定位表达式，如 #submit-btn 或 //button[@type='submit']"
            onChange={(e) => setELocator(e.target.value)} />
          <Input.TextArea data-testid="ui-element-edit-comment" maxLength={500} rows={2} value={eComment}
            placeholder="备注（可选）" onChange={(e) => setEComment(e.target.value)} />
          <EditorField label="所属模块">
            <Select data-testid="ui-element-edit-module" style={{ width: "100%" }}
              value={eModule} onChange={setEModule} options={moduleOptions} />
          </EditorField>
          <Space>
            <Switch data-testid="ui-element-edit-public" checked={ePublic} onChange={setEPublic}
              size="small" />
            <Typography.Text type="secondary" className="tp-text-sm">
              项目内公开（关掉后仅自己与项目管理员可见）
            </Typography.Text>
          </Space>
          {(editing?.used_by ?? 0) > 0 && (
            <Typography.Text type="secondary" className="tp-text-sm">
              这一条正被 {editing?.used_by} 条未回收的 UI 用例引用：改名/备注/可见性随便改，
              定位方式与表达式一改就会被拒绝，并列出是哪几条用例挡着。
            </Typography.Text>
          )}
        </Space>
      </Modal>

      {/* D677 复制元素（弹窗形状照 api.tsx 的 D670 复制接口）：只有两件事可问 ——
          新名字、落到哪。定位方式 / 表达式 / 备注 / 可见性**随源照抄**，不给控件：
          元素的全部价值就那几列，能改它们就不是「复制」而是「新建」了（后端同样只收
          name / module，见 schemas.UiElementCopyIn）。可见性也不放开：私有元素复制出
          一份公开的等于把藏着的定位器摊给全项目，那是复制没被授权过的可见性变更。
          名字留空由后端定「源名 - 副本」——前端不自己拼「- 副本」，两处各拼一份，
          改天一侧变了就是两个名字，而重名判定只在后端一处。 */}
      <Modal centered open={copySrc !== null}
        title={"复制元素「" + (copySrc?.name ?? "") + "」"}
        okText="复制" cancelText="取消" confirmLoading={copying} destroyOnHidden
        data-testid="ui-element-copy-modal"
        okButtonProps={{ "data-testid": "ui-element-copy-ok" }}
        onOk={() => void submitCopy()}
        onCancel={() => { setCopySrc(null); setCopyName(""); setCopyModule(COPY_FOLLOW); }}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <EditorField label="新名称">
            <Input data-testid="ui-element-copy-name" allowClear maxLength={200}
              placeholder={"留空则为「" + (copySrc?.name ?? "") + " - 副本」"}
              value={copyName} onChange={(e) => setCopyName(e.target.value)}
              onPressEnter={() => void submitCopy()} />
          </EditorField>
          <EditorField label="落到哪个模块"
            hint="定位方式、表达式、备注与可见性按源照抄，副本的引用数为 0（引用说的是源那一行）。">
            <Select data-testid="ui-element-copy-module" style={{ width: "100%" }}
              value={copyModule} onChange={setCopyModule}
              options={[{ value: COPY_FOLLOW, label: "跟随源所在模块" }, ...copyModuleOptions]} />
          </EditorField>
        </Space>
      </Modal>

      {/* 引用硬拦（R106；D120 起编辑改定位器同路复用）：details.cases 原样列出来，一个都不藏——
          除非调用方没有 ui:case:read（details_hidden），那也得说清「数量照报、名字不说」。
          标题/首句按入口措辞：清单本体（ui-element-refs / ui-element-ref-case）三个入口共用。 */}
      <ModalShell centered open={refs !== null}
        title={refs?.reason === "locator" ? "改定位器被拦截：还有 UI 用例在用这个元素"
          : "删除被拦截：还有 UI 用例在用这个元素"}
        okText="知道了" cancelButtonProps={{ style: { display: "none" } }} size="md"
        okButtonProps={{ "data-testid": "ui-element-refs-ok" }}
        onOk={() => setRefs(null)} onCancel={() => setRefs(null)}>
        <div data-testid="ui-element-refs">
          <Typography.Paragraph>
            「{refs?.name}」被 <Typography.Text strong>{refs?.details.referenced_by}</Typography.Text>
            {" "}条未回收的 UI 用例引用，先解引用再来
            {refs?.reason === "locator" ? "（回收或彻底删除同样会被拒绝）。"
              : "（回收、彻底删除或改定位器都一样会被拒绝）。"}
          </Typography.Paragraph>
          {refs?.details.details_hidden ? (
            <Typography.Paragraph type="secondary">
              你没有 UI 用例的读取权限，看不到具体是哪几条——数量照报、明细隐瞒是刻意的，
              请让有用例权限的同事解引用。
            </Typography.Paragraph>
          ) : (
            <ul style={{ margin: 0, paddingLeft: 20 }}>
              {(refs?.details.cases ?? []).map((c) => (
                <li key={c.id} data-testid="ui-element-ref-case">
                  {c.name}
                  <Typography.Text type="secondary" className="tp-text-sm">
                    {" "}（第 {c.step_indexes.map((i) => i + 1).join("、")} 步）
                  </Typography.Text>
                </li>
              ))}
            </ul>
          )}
        </div>
      </ModalShell>

      {/* 彻底删除：不可逆，输名确认（与 1A/1B 回收站手感一致；服务端同样硬校验） */}
      <ModalShell centered
        open={purge !== null} onCancel={() => { setPurge(null); setPurgeName(""); }}
        destroyOnHidden size="sm"
        title="彻底删除元素？" okText="我已确认，彻底删除" cancelText="取消"
        okButtonProps={{ danger: true, "data-testid": "ui-element-purge-ok",
          disabled: purgeName !== (purge?.name ?? ""), loading: purging }}
        onOk={() => void submitPurge()}
      >
        <Typography.Paragraph>
          「{purge?.name}」将被物理删除，
          <Typography.Text strong>无法恢复</Typography.Text>。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          被未回收用例引用的元素即使在回收站里也删不掉（彻底删除同样硬拦）——
          物理删除会让引用它的用例永久指不到定位目标。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          输入元素名 <Typography.Text code>{purge?.name}</Typography.Text> 以确认。
        </Typography.Paragraph>
        <Input data-testid="ui-element-purge-confirm" value={purgeName} autoFocus
          placeholder={purge?.name} onChange={(e) => setPurgeName(e.target.value)} />
      </ModalShell>

      {/* P0-1 导入向导（两段式：预览只读摊开 → 提交才落库）。元素没有「文件自身不合法」的
          逐条判定（定位器词表在入口就挡了，那是 422 不是逐条），所以这里没有 invalid 分支、
          ok 也不会因为非法而禁用——唯一会禁用 ok 的是「还没预览出清单」。 */}
      <ModalShell centered open={importOpen} size="lg"
        title="导入 UI 元素"
        desc="只吃本页「导出」产出的 JSON；导入生成新元素（新 id），不改现有元素，撞名自动加后缀。"
        cancelText="关闭"
        onCancel={closeImport}
        footer={importPreview === null ? (
          <Button data-testid="ui-element-import-close" onClick={closeImport}>关闭</Button>
        ) : (
          <>
            {/* 上一步只清预览、不清已读入的清单：回到选文件这一步是为了换一份文件或改落点，
                把清单也清了等于让人重新选一次文件。 */}
            <Button data-testid="ui-element-import-back"
              onClick={() => setImportPreview(null)}>上一步</Button>
            <Button type="primary" data-testid="ui-element-import-ok" loading={importBusy}
              onClick={() => void submitImport()}>
              导入 {importPreview.new_count + importPreview.conflict_count} 条
            </Button>
          </>
        )}>
        {!importPreview ? (
          <Space direction="vertical" style={{ width: "100%" }} size={12}>
            <FileTextPicker testId="ui-element-import-file" accept=".json"
              onText={(t, n) => void onImportFile(t, n)} />
            {importFileName && (
              <Typography.Text type="secondary" className="tp-text-sm"
                data-testid="ui-element-import-file-name">
                已读入「{importFileName}」{importBusy ? "，正在摊开预览…" : ""}
              </Typography.Text>
            )}
            <Typography.Text type="secondary" className="tp-text-sm">
              一次最多 {UI_ELEMENT_IMPORT_MAX} 条（与后端一致）。导出的文件里若带着别的项目的
              模块，那些归属在导入时会被清空并逐条点名 —— 元素本身照样进来。
            </Typography.Text>
          </Space>
        ) : (
          <>
            <Typography.Text data-testid="ui-element-import-counts" className="tp-text-sm">
              共 {importPreview.items.length} 条：新增 {importPreview.new_count} ·
              同名将自动改名 {importPreview.conflict_count}
            </Typography.Text>
            {/* 整批落点只在预览这一步还改得动（提交与预览共用同一份入参，见 buildImportBody），
                所以它必须画在第二步而不是第一步。换落点要**重打一次预览**：目标模块改了，
                「会不会被清空」的判定跟着变，留着旧预览就是拿旧结论给人看。 */}
            <Space size={12} wrap style={{ display: "flex", margin: "12px 0" }}>
              <EditorField label="整批落到模块">
                <Select data-testid="ui-element-import-module" style={{ width: 220 }}
                  showSearch optionFilterProp="label"
                  value={importModule} options={importModuleOptions}
                  onChange={(v: string) => {
                    setImportModule(v);
                    if (importEls && importPreview) void runPreview(importEls, v);
                  }} />
              </EditorField>
            </Space>
            {importPreview.notes.length > 0 && (
              <Alert type="warning" showIcon style={{ marginBottom: 8 }}
                data-testid="ui-element-import-notes"
                message={importPreview.notes.length + " 条说明"}
                description={<ul style={{ margin: 0, paddingLeft: 18 }}>
                  {importPreview.notes.map((n, i) => <li key={i}>{n}</li>)}
                </ul>} />
            )}
            <Table size="small" rowKey={(r) => String(r.index)}
              dataSource={importPreview.items} pagination={false} scroll={{ y: 280 }}
              columns={[
                { title: "文件里的名字", dataIndex: "name", ellipsis: true },
                // 最终名单独一列：自动改名是**结果**，混在第一列里人读不出「进去之后叫什么」
                { title: "导入后叫什么", dataIndex: "target_name", ellipsis: true, width: 200,
                  render: (v: string, r: UiElementImportPreviewItem) => (v === r.name
                    ? <Typography.Text type="secondary">同名不变</Typography.Text>
                    : <Typography.Text data-testid={"ui-element-import-renamed-" + r.index}>{v}</Typography.Text>) },
                { title: "判定", key: "verdict", width: 210, render: (_v: unknown, r: UiElementImportPreviewItem) => (
                  <span data-testid={"ui-element-import-verdict-" + r.index}>
                    {r.exists
                      ? <Typography.Text type="warning">
                        {r.exists_recycled ? "与回收站里的同名 → 自动改名" : "与现有元素同名 → 自动改名"}
                      </Typography.Text>
                      : <Typography.Text type="secondary">新增</Typography.Text>}
                    {r.module_cleared && (
                      <Typography.Text type="warning" className="tp-text-sm">
                        {"　归属会被清空（模块）"}
                      </Typography.Text>
                    )}
                  </span>
                ) },
              ]} />
          </>
        )}
      </ModalShell>

      {/* 0134：Excel 导入（JSON+base64 载体；预览逐行判定 更新/新增/问题 → 提交才落库）。
          与 JSON 导入是两条路：JSON 导入恒新增，Excel 导入按「ID 存在→更新」执行。 */}
      <ModalShell centered open={excelOpen} size="lg" title="从 Excel 导入 UI 元素"
        desc="ID 命中本项目现有元素→更新；ID 为空或查不到→新增；有问题行整批拒绝，一条不写。"
        cancelText="关闭" onCancel={() => { setExcelOpen(false); setExcelPreview(null); }}
        footer={excelPreview === null ? (
          <Button data-testid="ui-element-excel-close"
            onClick={() => { setExcelOpen(false); setExcelPreview(null); }}>关闭</Button>
        ) : (
          <>
            <Button data-testid="ui-element-excel-back" onClick={() => setExcelPreview(null)}>上一步</Button>
            <Button type="primary" data-testid="ui-element-excel-commit" loading={excelBusy}
              disabled={excelPreview.invalid_count > 0}
              onClick={() => void submitExcelCommit()}>
              提交导入（更新 {excelPreview.update_count} · 新增 {excelPreview.create_count}）
            </Button>
          </>
        )}>
        {!excelPreview ? (
          <Space direction="vertical" style={{ width: "100%" }} size={12}>
            <Input type="file" accept=".xlsx" data-testid="ui-element-excel-file"
              disabled={excelBusy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                void fileToBase64(f).then((b64) => submitExcelPreview(b64, f.name))
                  .catch(() => message.error("读取文件失败"));
              }} />
            {excelBusy && <Typography.Text type="secondary">正在解析表格…</Typography.Text>}
            <Typography.Text type="secondary" className="tp-text-sm">
              只吃 .xlsx；表头固定为 ID / 名称 / 定位类型 / 定位表达式 / 备注 / 所属模块路径 / 项目内公开。
              没有模板可先在「更多」里下载 Excel 模板。
            </Typography.Text>
          </Space>
        ) : (
          <>
            <Typography.Text data-testid="ui-element-excel-counts" className="tp-text-sm">
              共 {excelPreview.total} 行：更新 {excelPreview.update_count} · 新增 {excelPreview.create_count}
              {excelPreview.invalid_count > 0 ? " · 有问题 " + excelPreview.invalid_count + " 行" : ""}
            </Typography.Text>
            {excelPreview.notes.length > 0 && (
              <Alert type="info" showIcon style={{ margin: "8px 0" }} data-testid="ui-element-excel-notes"
                message={excelPreview.notes.join("；")} />
            )}
            <Table size="small" rowKey={(r) => String(r.index)} pagination={false}
              dataSource={excelPreview.items} scroll={{ y: 280 }}
              columns={[
                { title: "行", dataIndex: "index", width: 50,
                  render: (v: number) => v + 1 },
                { title: "动作", dataIndex: "action", width: 70,
                  render: (v: string) => (v === "update" ? <Tag color="blue">更新</Tag> : <Tag>新增</Tag>) },
                { title: "名称", dataIndex: "name", ellipsis: true },
                { title: "导入后叫什么", dataIndex: "target_name", ellipsis: true,
                  render: (v: string, r: UiElementExcelPreviewItem) => (v === r.name
                    ? <Typography.Text type="secondary">不变</Typography.Text> : v) },
                { title: "判定", key: "verdict", render: (_: unknown, r: UiElementExcelPreviewItem) => (
                  <span data-testid={"ui-element-excel-verdict-" + r.index}>
                    {r.changes.map((c, i) => <Typography.Text key={i} className="tp-text-sm"
                      style={{ display: "block" }}>{c}</Typography.Text>)}
                    {r.issues.map((c, i) => <Typography.Text key={i} type="danger" className="tp-text-sm"
                      style={{ display: "block" }}>{c}</Typography.Text>)}
                  </span>
                ) },
              ]} />
          </>
        )}
      </ModalShell>

      {/* 0134：批量编辑（至少改一个字段；改定位器被引用 409 整批不动，错误原话由 client 弹） */}
      <Modal centered open={batchEditOpen} title={"批量编辑 " + pickedRows.length + " 条元素"}
        okText="保存" cancelText="取消" confirmLoading={batchBusy} destroyOnHidden
        data-testid="ui-element-batch-edit-modal"
        okButtonProps={{ "data-testid": "ui-element-batch-edit-ok" }}
        onOk={() => void submitBatchEdit()} onCancel={() => setBatchEditOpen(false)}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <EditorField label="定位类型（留空不改）">
            <Select data-testid="ui-element-batch-edit-type" allowClear style={{ width: "100%" }}
              value={beType || undefined} onChange={(v) => setBeType(v ?? "")}
              options={LOCATOR_OPTIONS} placeholder="不改" />
          </EditorField>
          <EditorField label="定位表达式（留空不改）">
            <Input data-testid="ui-element-batch-edit-locator" maxLength={500} value={beLocator}
              placeholder="留空 = 不改" onChange={(e) => setBeLocator(e.target.value)} />
          </EditorField>
          <EditorField label="备注（留空不改）">
            <Input data-testid="ui-element-batch-edit-comment" maxLength={500} value={beComment}
              placeholder="留空 = 不改" onChange={(e) => setBeComment(e.target.value)} />
          </EditorField>
          <EditorField label="所属模块（不选不改）">
            <Select data-testid="ui-element-batch-edit-module" allowClear style={{ width: "100%" }}
              value={beModule || undefined} onChange={(v) => setBeModule(v ?? "")}
              options={moduleOptions} placeholder="不改" />
          </EditorField>
          <EditorField label="项目内公开（不选不改）">
            <Select data-testid="ui-element-batch-edit-public" allowClear style={{ width: "100%" }}
              value={bePublic || undefined} onChange={(v) => setBePublic(v ?? "")}
              options={[{ value: "public", label: "公开" }, { value: "private", label: "仅自己与管理员可见" }]}
              placeholder="不改" />
          </EditorField>
        </Space>
      </Modal>

      {/* 0134：批量复制（副本名自动避让重名；落点三态同单条复制） */}
      <Modal centered open={batchCopyOpen} title={"批量复制 " + pickedRows.length + " 条元素"}
        okText="复制" cancelText="取消" confirmLoading={batchBusy} destroyOnHidden
        data-testid="ui-element-batch-copy-modal"
        okButtonProps={{ "data-testid": "ui-element-batch-copy-ok" }}
        onOk={() => void submitBatchCopy()} onCancel={() => setBatchCopyOpen(false)}>
        <EditorField label="副本落到哪个模块">
          <Select data-testid="ui-element-batch-copy-module" style={{ width: "100%" }}
            value={bcModule} onChange={setBcModule}
            options={[{ value: COPY_FOLLOW, label: "跟随源所在模块" }, ...moduleOptions]} />
        </EditorField>
      </Modal>

      {/* 0134：元素历史（操作日志 + 版本快照；可回滚到任意一版） */}
      <ModalShell centered open={logsFor !== null} size="lg"
        title={"元素历史 · " + (logsFor?.name ?? "")} cancelText="关闭"
        onCancel={() => setLogsFor(null)}
        footer={<Button data-testid="ui-element-logs-close" onClick={() => setLogsFor(null)}>关闭</Button>}>
        <div data-testid="ui-element-logs">
          {logsError && <Alert type="error" showIcon message={logsError} style={{ marginBottom: 8 }} />}
          {logs === null && !logsError ? <Typography.Text>正在加载历史…</Typography.Text> : null}
          {logs !== null && logs.length === 0 ? (
            <Typography.Text type="secondary" data-testid="ui-element-logs-empty">
              还没有操作日志
            </Typography.Text>
          ) : null}
          {logs !== null && logs.length > 0 && (
            <Table<UiElementLogItem> size="small" rowKey="id" pagination={false}
              dataSource={logs} data-testid="ui-element-logs-table"
              columns={[
                { title: "版本", dataIndex: "version_no", width: 70,
                  render: (v: number) => <Tag color="blue">v{v}</Tag> },
                { title: "动作", dataIndex: "action", width: 120,
                  render: (v: string) => ELEMENT_LOG_ACTION[v] ?? v },
                { title: "操作人", dataIndex: "actor_name", width: 120,
                  render: (v: string | null) => v || "—" },
                { title: "时间", dataIndex: "created_at", width: 170,
                  render: (v: string | null) => fmtTime(v) || "—" },
                { title: "定位器", key: "loc", render: (_: unknown, r: UiElementLogItem) => {
                  const snap = r.snapshot ?? {};
                  return (
                    <Typography.Text type="secondary" className="tp-text-sm">
                      {String(snap.name ?? "")} · {String(snap.locator_type ?? "")}:{String(snap.locator ?? "")}
                    </Typography.Text>
                  );
                } },
                { title: "操作", key: "ops", width: 90, render: (_: unknown, r: UiElementLogItem) => (
                  canUpdate && logsFor && logs && r.version_no !== logs[0].version_no ? (
                    <Button size="small" type="link" danger
                      data-testid={"ui-element-rollback-" + r.version_no}
                      onClick={() => void rollbackElement(logsFor, r.version_no)}>
                      回滚
                    </Button>
                  ) : null
                ) },
              ]} />
          )}
        </div>
      </ModalShell>
    </>
  );
}

export default function UiElementsPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-ui-elements" className="tp-fill-stack">
      <PageHead title="元素库"
        desc="项目共享的 UI 定位器资产，按模块归类；被未回收用例引用时删除/改定位器会被硬拦并点名引用者。" />
      <ProjectGate>{project ? <ElementsWorkbench /> : null}</ProjectGate>
    </div>
  );
}
