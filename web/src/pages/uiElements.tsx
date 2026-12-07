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
  Alert, Button, Card, Col, Input, Modal, Row, Select, Space, Switch, Tag, Tooltip,
  Typography, message,
} from "antd";
import { DeleteOutlined, PlusOutlined, ReloadOutlined, UndoOutlined } from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";

import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import ListPanel from "../ui/ListPanel";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import ModuleTree from "../api/ModuleTree";
import type { ModNode } from "../api/ModuleTree";
// D303：节点归一（生成物里 parent_id 是可选的）提到 shared——元素页/UI 用例页/ADB 用例页
// 三处共用一份，别再各自复制第三份。
import { toModNode as toMod } from "../shared/moduleTree";
import { ownModuleIds } from "../shared/moduleTree";
import { uiApi, type ElementRefDetails, type ElementListInput, type UiElementListRow } from "../api/ui";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, emptyFilter, isFilterEmpty } from "../shared/listFilters";
import type { ColumnChoice, FilterDoc } from "../shared/listFilters";
import type { components } from "../api/schema";
import ModalShell from "../ui/ModalShell";

type Row = UiElementListRow;

// 定位方式词表 = 后端 ELEMENT_TYPES 全集（id/css/xpath/text/name，R100：§4.4 表 5 个，
// 第 6 种待业主点名 D2）。这里逐一对色，**不留词表外的键**——多一个 `test_id` 之类
// 的键就是给界面挂一个后端给不出的类型，读代码的人会以为它存在。
const LOCATOR_COLOR: Record<string, string> = {
  id: "green", css: "blue", xpath: "purple", text: "cyan", name: "orange",
};
const LOCATOR_OPTIONS = Object.keys(LOCATOR_COLOR).map((t) => ({ value: t, label: t }));

// D220：列设置面板（正常视图五列）。回收站专属的「删除人/删除时间」不进面板——它们只在
// 回收站视图出现，是视图态列而不是用户可裁的常态列；操作列同理（藏了就没有入口）。
const UI_ELEMENT_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "名称" },
  { key: "locator_type", label: "定位方式" },
  { key: "locator", label: "表达式" },
  { key: "used_by", label: "关联用例数" },
  { key: "upd", label: "更新时间" },
];

function ElementsWorkbench() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "ui:element:create");
  const canUpdate = can(perms, "ui:element:update");
  const canDelete = can(perms, "ui:element:delete");
  const canModCreate = can(perms, "ui:module:create");
  const canModDelete = can(perms, "ui:module:delete");

  const [rows, setRows] = useState<Row[]>([]);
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
  // D47-b 步5d：页码分页（current/pageSize/total）替换「拉 200 条本地过滤」。默认档位 20
  // 在 ListPager 档位表（20/50/100）里、后端 size 上限（le=200）内。current 只有 pager 回调
  // 与 patchFilters 写，load 永不写它（一页只许有一个「我在第几页」的真相）。
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState<number | null>(null);
  // D220：高级搜索条件 + 列偏好（键 ui_element，与后端 view_type 同字）。条件与模块/关键词/
  // 回收站这些顶层轴并行（后端同一个 WHERE），不是替代关系。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs("ui_element",
    UI_ELEMENT_COL_CHOICES.map((c) => c.key));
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

  const [loading, setLoading] = useState(false);
  // 取数失败与「项目里真的没有元素」必须分两句话说：把失败画成实测零，是把故障演成空数据
  // （同一句病灶在 adbCases.tsx 的 loadError 上已修；runs.tsx 写明 403 与网络故障都要摊开说）。
  const [loadError, setLoadError] = useState<string | null>(null);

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

  // 模块 id 集合必须从**已到手**的树算（ownModuleIds 是纯内存游走）。load 自己也写 tree，
  // 把 tree 放进 load 依赖就是 D127 记过的回路（响应→新 tree→load 换身份→effect 重跑）；
  // 树与列表在同一次点击里必然先后落地（首帧取回树才可能点到节点），用 ref 镜像即可
  // （scenes.tsx 步5b 同法）。
  const treeRef = useRef<{ tree: ModNode[]; recycled: ModNode[] }>({ tree: [], recycled: [] });

  // load 依赖 [pid, inRecycled, kw, moduleId, current, pageSize]，**绝不把 rows 或 tree 放进去**：
  // load 自己 setRows/setTree(新对象)——写者进自己的依赖就是「响应→新 rows→load 换身份→
  // effect 重跑→再请求」的无限回路（scenes/uiCases 同法，绊线在测试第一条用例上兜它）。
  // 实测口径（别只看注释就信这条依赖）：把 rows 塞回来，整份 uiElements.test.tsx
  // **跑不完**——600s 无汇总行。原因不是慢，是这条回路的每一跳都排在微任务里
  // （响应→setRows→load 换身份→effect 重跑→再请求），act() 冲不干净、vitest 的
  // 5s 用例超时本身是个宏任务、同样被饿死 → 连第一条用例的绊线都执行不到。
  // 也就是说：这条依赖一旦回来，症状是「挂住」而不是「报红」，测试等于没守。
  // 测试侧因此加了请求风暴刹车（uiElements.test.tsx 的 LIST_STORM_CAP），让它红得出来。
  // tree 同理走 treeRef 镜像（上面那段），两个写者都不许进依赖。
  // 请求代次：restore/purge/切回收站各自触发一次 load，两次在途时**只有最新那次**能落库——
  // 旧的一次（还停在回收站视图的 load）回来晚了会把新视图的行与模板盖掉，正是「模块树画正常、
  // 列表却停在回收站」的树/列表两把尺脱节（破 D180「行与模板同批」）。stale 结果一行不碰。
  const loadGen = useRef(0);
  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const gen = ++loadGen.current;
    try {
      // 页码模式（D47-b 步5d）：current 一上线就是「这页要第几页」的唯一口径，
      // 请求永不带 cursor——current+cursor 同传后端直接 400，一页两把尺子正是被禁的那件事。
      const q: ElementListInput = { project_id: pid, size: pageSize, current };
      if (inRecycled) q.recycled = true;
      if (kw.trim()) q.keyword = kw.trim(); // 空/纯空白 = 不过滤，参数整个不上线
      // D220：空条件整个参数不上线（不是 filter=）——后端把空串读成「没筛选」只是兜底，
      // 请求里少一个参数才是「空条件」这一意图的唯一写法。
      if (!isFilterEmpty(advFilter)) q.filter = JSON.stringify(advFilter);
      if (moduleId) {
        // **直属口径**（ownModuleIds = 只有选中节点自身），不是接口页那个 subtreeIds：
        // UI 树徽标还是直属数（_counts docstring），发子树就是「徽标写 3、列表出 7」的
        // R120 谎；子树化要连后端徽标一起改、业主先裁（shared/moduleTree.ts 注释记着这笔账）。
        // 树里查不到该节点时不发 module_ids——与本地过滤时代的「找不到当不过滤」同款语义。
        const sub = ownModuleIds(inRecycled ? treeRef.current.recycled : treeRef.current.tree, moduleId);
        if (sub) q.module_ids = [...sub]; // 重复 query 键由 uiApi.listElements 拼（list[str] 的收法）
      }
      const [t, l] = await Promise.all([
        uiApi.moduleTree(pid, true),
        uiApi.listElements(q),
      ]);
      // 代次门：两次 load 在途（restore/purge 触发的旧视图请求 + 切视图触发的新请求）时，
      // 只有最新那次能落库；更旧的那次回来晚了就整批丢弃——否则它把「模块树已翻正常、
      // 列表还停在回收站」的两把尺脱节盖到屏上（破 D180 行与模板同批）。
      if (gen !== loadGen.current) return;
      const tm = t.tree.map(toMod); const rm = t.recycled.map(toMod);
      setTree(tm); setRecycledTree(rm);
      treeRef.current = { tree: tm, recycled: rm };
      // 页码模式是替换语义：第 3 页的行就只画第 3 页的，别页的行必须下桌。
      setRows(l.items);
      // total 只从响应来，永不由 rows.length 客户端现攒（页内行数不是总数）。
      // 缺键（后端尚未上页码模式的游标式响应）→ null → ListPager 整块不渲染。
      setTotal(l.total ?? null);
      // D180：视图模板只在这一行（成功路径）追平点击——行与模板同一批提交；失败不碰。
      setShownRecycled(inRecycled);
    } catch (e) {
      // 更旧的一次请求失败回来，不许盖掉在途新请求的清行/报错（两把尺子同病）。
      if (gen !== loadGen.current) return;
      // D47-b 步5d：页码模式下失败**清行清 total**（旧「失败不清行」的口径随游标世界一起
      // 退役，这是有意分歧不是回归，scenes/uiCases 同款）：陈旧行 + 新 current 同屏就是
      // 「我在第几页」的两把尺子，与后端禁 cursor+current 同罪。故障仍摊开说（loadError
      // Alert + 空态改口）。D180 不变量一条不丢：shownRecycled 失败不翻。
      setRows([]);
      setTotal(null);
      setLoadError(e instanceof ApiErr ? e.message : "元素列表加载失败");
    } finally {
      // 只有最新那次 load 才许收起 spinner：旧的回来晚了一撤，就把新请求转着的圈灭了。
      if (gen === loadGen.current) setLoading(false);
    }
  }, [pid, inRecycled, kw, moduleId, current, pageSize, advFilter]);
  useEffect(() => { void load(); }, [load]);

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
  const [busy, setBusy] = useState(false);

  async function submitCreate(): Promise<void> {
    const v = cName.trim();
    if (!v) { message.warning("元素名必填"); return; }
    if (!cLocator.trim()) { message.warning("定位表达式必填"); return; }
    setBusy(true);
    try {
      await uiApi.createElement({
        project_id: pid, name: v, locator_type: cType, locator: cLocator.trim(),
        module_id: moduleId, comment: cComment.trim() || null,
        project_public: true, // 元素库是项目资产（后端默认同值；UI 暂不开放私有元素开关）
      });
      message.success("元素已创建");
      setCreating(false); setCName(""); CLocator(""); setCComment(""); setCType("css");
      await load();
    } catch { /* toast；重名 409 等留在弹窗里改 */ } finally { setBusy(false); }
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
    if (Object.keys(body).length === 1) { message.info("没有改动可保存"); return; }
    setBusy(true);
    try {
      await uiApi.updateElement(editing.id, body as components["schemas"]["ui_element_update_body"]);
      message.success("元素已更新");
      setEditing(null);
      await load();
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
          await load();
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
      await load();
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
      await load();
    } catch (e) {
      if (e instanceof ApiErr && e.code === "referenced_by_case") {
        setRefs({ name: purge.name, details: e.details as ElementRefDetails });
        setPurge(null); setPurgeName("");
      } // 其余错误（name_mismatch 等）保持弹窗打开，改名重试或取消
    } finally { setPurging(false); }
  }

  return (
    /* 满高页 + 主从（master–detail）两栏：口径同 api.tsx，两栏各一张吃满列高的面板卡，
       共用上下两条边。此前左卡按内容长、右栏三段是列的裸子项——同一页两套容器语义。 */
    <div className="tp-fill">
      {/* wrap={false}：多行弹性容器的行高按内容算，交叉轴没有确定高度可解（api.tsx 同判）。 */}
      <Row gutter={0} wrap={false}
        style={{ flex: "1 1 auto", minHeight: 0, gap: "var(--tp-metric-col-gap)" }}>
      <Col flex="288px" className="tp-fill-side">
        <Card size="small">
          <ModuleTree
            projectId={pid} tree={tree} recycled={recycledTree}
            inRecycled={inRecycled} onToggleRecycled={(v) => patchFilters({ inRecycled: v })}
            selected={moduleId} onSelect={(id) => patchFilters({ moduleId: id })}
            onChanged={() => void load()}
            canManage={canModDelete} canCreate={canModCreate}
            apiBase="/ui-modules" allLabel="全部元素" noun="元素"
            // 树与列表在同一把 Promise.all 里（load :88），失败时两边一起停：
            // 不传给树的话，回收站视图会在「没取到」时画一句「回收站是空的」。
            loadError={loadError}
            // D423（补刀）：本页列表只有元素，徽标就必须只数元素。旧做法是读合成数
            // count（元素+用例）再拿 tooltip 解释「徽标比行数大是正常的」——同一个
            // 业主裁定在 UI 用例页已判过：解释不等于修好，数字自相矛盾的徽标看着就是坏了。
            countKey="element_count"
            countTip={"这个数字是这个模块下的未回收元素数（直属，不含子模块）——与下面的列表同一口径。"}
          />
        </Card>
      </Col>
      {/* flex 基准必须是 0：`auto` 会拿表格内容的 max-content 当基准，288+宽表 > 行宽，
          antd Row 的 flex-wrap 就把右列整块折到下一行、横跨全宽（2026-11-22 截图实测）。 */}
      <Col flex="1 1 0" className="tp-fill-body tp-fill-side" style={{ minWidth: 0 }}>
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
              aria-label="刷新" onClick={() => void load()} /></Tooltip>
            {canCreate && !inRecycled && (
              <Button type="primary" icon={<PlusOutlined />} data-testid="ui-element-new"
                onClick={() => { setCreating(true); setCName(""); CLocator(""); setCComment(""); setCType("css"); }}>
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
        <AdminTable<Row> rowKey="id" loading={loading} dataSource={rows}
          rowClassName={(r) => (r.id === hitId ? "tp-row-hit" : "")}
          locale={{ emptyText: loadError ? (
            // 失败不许画成空（§11.7.5）：error 变体 + 真重试把手，文案逐字保留。
            <EmptyState variant="error" title="元素列表没取到，以上方的加载失败提示为准"
              primary={<Button size="small" onClick={() => void load()}>重试</Button>} />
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
                    onClick={() => { setCreating(true); setCName(""); CLocator(""); setCComment(""); setCType("css"); }}>
                    新建元素
                  </Button>
                ) : undefined} />
          ) }}
          columns={applyColumnPrefs([
            { title: "名称", key: "name", dataIndex: "name", width: 200, render: (v: string) => (
              <span data-testid="ui-element-row-name">{v}</span>) },
            // §11.4.18 回收站「删除人/删除时间」两列——模板整组读 shownRecycled（D180：跟数据走），
            // 单元格再按 r.status 逐行兜底。
            // 为什么必须守卫：同一份 updated_by/updated_at 在正常行上是「最后编辑人/时间」
            // （update 也写它们），标成「删除人」就是说谎；只有回收站里每行都是回收过的，
            // 最后那次写操作才恰好是回收本身（回收落 updated_by 见 element_services.ui_element_delete），
            // 「删除人」才名副其实。
            ...(shownRecycled ? [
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
            { title: "定位方式", key: "locator_type", dataIndex: "locator_type", width: 80, render: (v: string) => (
              // D423 宽度推导：这是枚举列，实际要装的只有 5 个词表标签
              // （LOCATOR_COLOR：id/css/xpath/text/name，最长「xpath」5 拉丁字符）。
              // Tag 用 --tp-fs-sm 12px，拉丁字符 ≈7px → 内容 ≈35 + antd Tag padding-inline
              // 7×2 = 49；表头「定位方式」4 中文字 ×12 = 48；两者取大约 49 + middle
              // 内边距 16 ≈ 65 → 取 80，枚举 Tag 与表头都完整不折。原 110 是拍脑袋宽，
              // 挤掉了 P0 内容列（表达式）——枚举列不该比标识内容还贵。
              <Tag data-testid={"ui-element-tag-" + v} color={LOCATOR_COLOR[v] ?? "default"}>{v}</Tag>) },
            { title: "表达式", key: "locator", dataIndex: "locator", width: 360, ellipsis: true, render: (v: string) => (
              // D423：定位表达式是元素库的 P0 标识内容，原列没写 width（自适应），被
              // antd auto layout 连同定宽列一起压成「i...」。**给它显式最大宽 360**
              // （列里最宽），配合其余列的合计触发 AdminTable 的 --tp-table-min 保底，
              // 让 colgroup 宽度真正生效、窄视口改横向滚而不是压死内容。
              // 360 的推导：主内容区 ≈ 视口 - 左树 288 - 卡/列间距，1285px 下约 973px；
              // 全列合计 964（见各列注释），表达式吃掉剩余最大份额 ≈ 360，够常见
              // 「login-form-submit」这类表达式整条读出来（304px 文本区 ≥ 常见长度假设）。
              // 值不进「只在 tooltip」：整条值直接渲染（超长才就地省略 + hover 复制）——
              // 复制入口与 ellipsis tooltip 原样保留（e2e uiElements.spec ① 依赖 copy 图标与 tooltip）。
              <Typography.Text style={{ maxWidth: "100%" }} copyable={{ text: v }}
                ellipsis={{ tooltip: v }}>{v}</Typography.Text>) },
            { title: "关联用例数", key: "used_by", dataIndex: "used_by", width: 96, render: (v: number) => (
              // D423：表头「关联用例数」5 中文字 ×12 = 60 + 内边距 16 = 76；值是短整数，
              // 96 够表头整词不折（原 110 略宽，让 14px 给标识内容无意义，取 96）。
              <span data-testid="ui-element-used-by">{v}</span>) },
            { title: "更新时间", key: "upd", width: 132, render: (_, r) => (
              // D423 宽度推导：值「2026-11-15 11:24」（fmtTime seconds:false，16 字符），
              // tabular-nums 数字等宽 ≈7px/字符 → ≈112 + middle 内边距 16 ≈ 128 → 取 132
              // （场景页 upd 列同值先例 scenes.tsx:1262）；表头「更新时间」4×12=48+16=64 ≤ 132。
              // 原 150 是宽裕估计，收窄 18px 让表达式列多出实际可读宽度。
              <Typography.Text type="secondary" className="tp-text-sm">
                {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
              </Typography.Text>) },
            // 行操作（规范 §3.1）：两个动作以上的行合并成「主操作 + ⋯」，危险项进菜单置底；
            // 只有一个动作的行不套 ⋯（§3.1：单动作列保持原样），所以这里逐行按权限数动作。
            // 行身份按 r.status 判（D180）：在途/失败时视图标记会与行脱节，恢复/彻底删除
            // 绝不落到正常行上；回收行也不给正常视图的回收入口。权限位不动。
            { title: "", key: "ops", width: 96, fixed: "right", render: (_, r) => (
              r.status === "recycled"
                ? (canUpdate && canDelete ? (
                  <RowActions testId="ui-element-row-actions"
                    primary={{ label: "恢复", testId: "ui-element-restore",
                      onClick: () => void restoreOne(r) }}
                    items={[{ key: "purge", label: "彻底删除", danger: true, separatorBefore: true,
                      testId: "ui-element-purge",
                      onClick: () => { setPurge({ id: r.id, name: r.name }); setPurgeName(""); } }]} />
                ) : (
                  <Space size={4}>
                    {canUpdate && (
                      <Button size="small" icon={<UndoOutlined />} data-testid="ui-element-restore"
                        onClick={() => void restoreOne(r)}>恢复</Button>
                    )}
                    {canDelete && (
                      <Button size="small" danger data-testid="ui-element-purge"
                        onClick={() => { setPurge({ id: r.id, name: r.name }); setPurgeName(""); }}>
                        彻底删除
                      </Button>
                    )}
                  </Space>
                ))
                : (canUpdate && canDelete ? (
                  <RowActions testId="ui-element-row-actions"
                    primary={{ label: "编辑", testId: "ui-element-edit", onClick: () => openEdit(r) }}
                    items={[{ key: "del", label: "回收", danger: true, separatorBefore: true,
                      testId: "ui-element-delete", onClick: () => removeOne(r) }]} />
                ) : (
                  <Space size={4}>
                    {/* D120：编辑入口按 canUpdate 隐藏不是禁用；回收行不给（后端对回收行
                        PATCH 直接 404）。回收钮仍只在 canDelete 时出现——两个把手各自跟位。 */}
                    {canUpdate && (
                      <Button size="small" data-testid="ui-element-edit" aria-label={"编辑-" + r.name}
                        onClick={() => openEdit(r)}>编辑</Button>
                    )}
                    {canDelete && (
                      <Tooltip title="放入回收站">
                        <Button size="small" danger type="text" icon={<DeleteOutlined />}
                          data-testid="ui-element-delete" aria-label={"回收-" + r.name}
                          onClick={() => removeOne(r)} />
                      </Tooltip>
                    )}
                  </Space>
                ))
            ) },
          ], colPref)}
        />
        {/* D47-b 步5d：共享页码分页器。total 缺键（响应没带 total）时 ListPager 整块不渲染；
            「共 N 条」从此只有服务端这一张嘴——旧脚注拿本地 visible.length / rows.length
            现攒「共」的日子随本地过滤一起退役了。
            版式：脚注与页码同排三列 grid（左注 / 中页码 / 右空位），页码仍精确居中，
            表下方少一整行（口径同 api.tsx 的页码行）。 */}
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto minmax(0, 1fr)", alignItems: "center", gap: 8, padding: "12px 12px", flex: "0 0 auto" }}>
          <Typography.Text type="secondary" className="tp-text-sm"
            style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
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
          </Typography.Text>
          <ListPager
            current={current}
            pageSize={pageSize}
            total={total}
            onPage={setCurrent}
            onPageSize={setPageSize}
          />
        </div>
        </ListPanel>
      </Col>

      {/* 新建元素：快速弹窗（§11.4.11） */}
      <Modal centered open={creating} title="新建元素" okText="创建" cancelText="取消"
        confirmLoading={busy} data-testid="ui-element-new-modal"
        okButtonProps={{ "data-testid": "ui-element-new-ok" }}
        onOk={() => void submitCreate()} onCancel={() => setCreating(false)}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Input data-testid="ui-element-name" maxLength={200} value={cName} autoFocus
            placeholder="元素名，如「登录按钮」（项目内唯一）" onChange={(e) => setCName(e.target.value)} />
          <Select data-testid="ui-element-type" style={{ width: "100%" }} value={cType}
            options={LOCATOR_OPTIONS} onChange={setCType} />
          <Input data-testid="ui-element-new-locator" maxLength={500} value={cLocator}
            placeholder="定位表达式，如 #submit-btn 或 //button[@type='submit']"
            onChange={(e) => CLocator(e.target.value)}
            onPressEnter={() => void submitCreate()} />
          <Input.TextArea data-testid="ui-element-new-comment" maxLength={500} rows={2} value={cComment}
            placeholder="备注（可选）" onChange={(e) => setCComment(e.target.value)} />
          {moduleId && (
            <Typography.Text type="secondary" className="tp-text-sm">
              将创建在当前选中的模块下。
            </Typography.Text>
          )}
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
            options={LOCATOR_OPTIONS} onChange={setEType} />
          <Input data-testid="ui-element-edit-locator" maxLength={500} value={eLocator}
            placeholder="定位表达式，如 #submit-btn 或 //button[@type='submit']"
            onChange={(e) => setELocator(e.target.value)} />
          <Input.TextArea data-testid="ui-element-edit-comment" maxLength={500} rows={2} value={eComment}
            placeholder="备注（可选）" onChange={(e) => setEComment(e.target.value)} />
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
    </Row>
    </div>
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
