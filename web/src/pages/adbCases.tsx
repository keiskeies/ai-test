// ADB 用例列表页（§11.5.5，1D T9）。uiCases.tsx 的近亲孪生：同一套六列、同一套
// 权限隐藏（不是禁用）、同一套「最近结果只记正式执行」的口径。
// 契约（nav.spec.mjs 钉死）：根 testid `page-adb-cases` + PageHead「ADB 用例」+ ProjectGate，
// 标题只登记给页签条（当前选中项的标题），页面正文里不再画标题块。
// 与 UI 孪生的两处有意差异（都有后端事实撑腰，不是随手改样式）：
// ① 多一列「默认设备」：adb_case.default_device 是执行策略本体（serial / 任一空闲），
//    列表不显示它就等于让用户对着「不知道会打到哪台机器」的用例做决策；
// ② 有回收站视图：adb 端点 delete/restore/purge 三件套已落地（T7），UI 侧列表没做
//    回收站入口是它的历史欠账，这里不做「跟孪生一样缺」的辩护——有端点就诚实给入口。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Card, Drawer, Input, Modal, Select, Space, Switch, Tag, Tooltip, Typography, message } from "antd";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import { PlusOutlined, ReloadOutlined } from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import type { AdminTableProps } from "../ui/AdminTable";
import RowActions from "../ui/RowActions";
// F-10 接线：行菜单「查看引用」。本页传 adb_case ⇒ api/references.ts 发计划轴
// （POST /plan-case-refs）+ 场景轴（GET /adb-case-references?case_id=）两发。
import ReferencesDrawer from "../ui/ReferencesDrawer";
import type { BatchMenuSpec } from "../ui/batchMenu";
import SelectScopeTitle from "../ui/SelectScopeTitle";
import { SELECT_COL_WIDTH_SCOPE } from "../ui/useRowSelect";
import { MAX_SELECT_ALL, fetchAllIds } from "../shared/selectAll";
import ListPanel from "../ui/ListPanel";
import MasterDetail from "../ui/MasterDetail";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get, post } from "../api/client";
import { adbCaseApi, type AdbCaseOut } from "../api/adbCase";
import ModuleTree from "../api/ModuleTree";
import type { ModNode } from "../api/ModuleTree";
import { flatten, toModNode } from "../shared/moduleTree";
import { ownerLabel, MEMBERS_FAILED, MEMBERS_LOADING, membersReady, type MemberLookup } from "../shared/ownerName";
import { fmtTime } from "../shared/timefmt";
// F-14：优先级配色（D10 的三份逐字副本之一）、「更新时间」列（D8）与操作列三个数
// （D9：五站逐字相同的 title/width/fixed）收进 ui/assetColumns 一份。
import {
  ASSET_OPS_FIXED, ASSET_OPS_TITLE, ASSET_OPS_WIDTH,
  assetPriorityColumn, assetUpdatedColumn,
} from "../ui/assetColumns";

// 名称列地板（列宽算术见 adbMinWidth 旁，F-14）。
const ADB_NAME_FLOOR = 180;
import { ListPager } from "../shared/listPagination";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import type { Option } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, columnsScrollX, emptyFilter, isFilterEmpty } from "../shared/listFilters";
import { useServerList } from "../shared/useServerList";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import type { ColumnChoice, FilterDoc } from "../shared/listFilters";
import { STATUSES } from "../shared/runVocab";
import type { Page } from "../api/api";
import ModalShell from "../ui/ModalShell";
// F-11：批量「添加到测试计划」的选计划弹窗（三张列表共用同一份，见该文件头部的理由）。
import PlanPickerModal from "../ui/PlanPickerModal";

type Row = AdbCaseOut;

/** 取数轴：回收站 / 高级条件 / 未分类 / 模块 / 页码。memo 化后交给 useServerList。 */
type AdbCasesQuery = {
  pid: string;
  inRecycled: boolean;
  filter: FilterDoc;
  unfiled: boolean;
  moduleId: string | null;
  current: number;
  pageSize: number;
};
type MemberRow = { user_id: string; account: string | null; name: string | null };


// D217：列设置面板要露的列（key 与 columns 的 key 逐字一致）。回收站独有的
// 「删除人/删除时间/操作」不进清单——它们跟着视图走，不跟着偏好走。
// 2026-12-03 交互规范 §7：首屏 ≤8 列（含勾选列与操作列）。「负责人/更新时间」是 P2 元信息，
// 默认收进「更多列」（列设置勾得回来）；「默认设备」不动——它是本页的执行策略本体（文件头①）。
// D1086：对位 MS「指令」表首列 ID（原先列表不画机器标识，只能靠名称认行）。
// ID 不是 defaultHidden——≥1440 首屏默认显示，≤1439 由下面 narrowCols 收掉（同 D1084 uiScenarios）。
// 另补「步骤数」「创建时间」两个列设置候选（defaultHidden，默认不进首屏）；
// 「创建人」不补：AdbCase 模型没有 created_by（backend/app/modules/adb_test/models.py:92-118），
// 不拿 owner_id / updated_by 冒充创建人（口径同 apiHome.tsx:533-556）。
const ADB_COL_CHOICES: ColumnChoice[] = [
  { key: "id", label: "ID" },
  { key: "name", label: "名称" },
  { key: "prio", label: "优先级" },
  { key: "dev", label: "默认设备" },
  { key: "enabled", label: "启用" },
  { key: "last", label: "最近结果" },
  { key: "owner", label: "负责人", defaultHidden: true },
  { key: "upd", label: "更新时间", defaultHidden: true },
  { key: "step", label: "步骤数", defaultHidden: true },
  { key: "created", label: "创建时间", defaultHidden: true },
];

// adb 运行的 error 全来自「没跑成」（debug_services.py _run_status:275-289 / _finish_error
// :331-371，如「用例不可执行：默认设备…不在本项目可用设备里」），一条 adb 运行里没有
// HTTP 请求，runVocab 的「请求失败」在这一列是错配。runVocab.ts 与后端 pattern 逐字
// 相等不许动，这里只在本页改这个词，颜色仍取 STATUSES.error 不漂移。
const ADB_RUN_LABEL: Record<string, string> = { error: "执行失败" };

function CasesList() {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "adb:case:create");
  const canDelete = can(perms, "adb:case:delete");
  const canUpdate = can(perms, "adb:case:update");
  // F-11：批量「添加到测试计划」的写门。位名与后端 plan_link_create 用的是同一枚
  // （app/modules/testplan/services.py 的 plan_link_create 注册行），不是新位。
  const canLinkAdd = can(perms, "testplan:link:create");
  // D304：模块树的管理位（同 UI 元素页两个位；改名/移动挂 adb:module:update，
  // 本页树不提供拖拽，故不单独门）。
  const canModCreate = can(perms, "adb:module:create");
  const canModDelete = can(perms, "adb:module:delete");
  // 成员表是「负责人」列的名字来源。三态而不是 {}：加载中/拉挂了都不能把人判成
  // 「非项目成员」（那是冤枉人），详见 shared/ownerName.ts。
  const [members, setMembers] = useState<MemberLookup>(MEMBERS_LOADING);
  const [inRecycled, setInRecycled] = useState(false);
  // D180：回收站模板跟「已到货的数据」而不是点击——inRecycled 点击瞬间翻，行要等下一次
  // list() 落定才换，那窗口按视图位挂回收列就是给活行套「删除人/彻底删除」。shownRecycled
  // 只在成功路径赋值；失败不翻（页码模式失败清行，旧行不留在屏上——「不翻」此刻的意义是
  // 空表也不许挂回收站列/字样，见 adbCases.test.tsx 的 500 用例）。
  const [shownRecycled, setShownRecycled] = useState(false);
  // D47-b 步5a：页码分页（current/size/total）退役「拉一页 200 + 脚注猜有没有下一页」。
  // 默认档位 10 是 ListPager 档位表（5/10/20/50，D1790 对齐 MS 实测）里的真值（口径同 uiCases.tsx 孪生页）。
  const [current, setCurrent] = useState(1);
const [pageSize, setPageSize] = useState(10);
  // D217：高级搜索条件 + 列偏好（列设置落盘键 adb_case，与 filter-meta 的 view_type 同源）
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs("adb_case", ADB_COL_CHOICES.map((c) => c.key));
  // F-14：窄档（≤1439）收列开关。jsdom 的 matchMedia 桩恒 false ⇒ 既有测试看到的仍是全列集。
  const narrowCols = useNarrowColumns();
  // D733：≤1200px 左树收成抽屉入口（口径同 api / scenes / functionalCases）。
  const narrow = useNarrowLayout();
  const [treeDrawerOpen, setTreeDrawerOpen] = useState(false);
  // D273：批量选择（正常视图=批量回收，回收站=批量恢复）。换视图/翻页清空——批量钮只对
  // 当前可见行有意义，留着的名单按下去操作的是屏幕上看不见的行。
  const [selected, setSelected] = useState<string[]>([]);
  // F-11：批量「添加到测试计划」弹窗。open 只认这一个布尔（不需要再存一份选中 id：
  // 弹窗直接读 selected，关窗时也不动它，成功路径才由 onPlanPicked 清）。
  const [planPickOpen, setPlanPickOpen] = useState(false);
  // 提交中把整组批量菜单置灰（BatchMenuSpec.busy）——与 batchRemoving 同一条防连点。
  const [planPickBusy, setPlanPickBusy] = useState(false);
  // D396：表头「选择所有数据 / 选择可见数据」（与场景页 D291 同口径）。
  // 全选模式下翻页保留跨页全量；换筛选由下面的指纹 effect 退出并清空。
  const [selAll, setSelAll] = useState(false);
  const [selAllBusy, setSelAllBusy] = useState(false);
  const selAllRef = useRef(false);
  const selAllSigRef = useRef("");
  // D304：模块树（/adb-modules 五端点早已落地，前端此前零使用）。直属口径：
  // 列表后端 module_id 是等值过滤（case_services.py:150-151），树徽标是直属用例数
  // （module_services.py 文件头「单一资产」），与 UI 元素页同一把尺子。
  const [tree, setTree] = useState<ModNode[]>([]);
  const [recycledTree, setRecycledTree] = useState<ModNode[]>([]);
  const [moduleId, setModuleId] = useState<string | null>(null);
  // 「未分类」是视图入口不是模块节点；与 moduleId 互斥（后端 elif 只认一个，
  // 界面上两个都亮着就是两把筛子）。
  const [unfiled, setUnfiled] = useState(false);
  useEffect(() => {
    if (selAllRef.current) return; // 全选模式是显式例外：翻页不清
    setSelected([]);
  }, [inRecycled, current, pageSize, moduleId, unfiled]);
  /** 筛选指纹：全选只对「按下全选时的那套条件」负责；一切筛选变化都退出。 */
  const filterSig = JSON.stringify([pid, inRecycled,
    isFilterEmpty(advFilter) ? null : advFilter, moduleId, unfiled]);
  useEffect(() => {
    if (selAllRef.current && selAllSigRef.current !== filterSig) {
      selAllRef.current = false;
      setSelAll(false);
      setSelected([]);
    }
  }, [filterSig]);
  // 筛选三轴（模块/未分类/回收站）只这一个写入口，「回第 1 页」钉在入口处：停在第 3 页
  // 换筛选，落的是新条件下无关的切片甚至空页（listPagination.tsx 注释③ 的 hazard；
  // uiCases/uiElements 同款先例）。
  const patchFilters = useCallback((p: {
    moduleId?: string | null; unfiled?: boolean; inRecycled?: boolean;
  }): void => {
    if ("moduleId" in p) setModuleId(p.moduleId!);
    if ("unfiled" in p) setUnfiled(p.unfiled!);
    if ("inRecycled" in p) setInRecycled(p.inRecycled!);
    setCurrent(1);
  }, []);
  const toggleRecycled = (): void => { patchFilters({ inRecycled: !inRecycled, unfiled: false }); };
  // D217：高级搜索是第二类筛选，与回收站开关同一条「改条件必回第 1 页」纪律
  const patchAdv = (next: FilterDoc): void => { setAdvFilter(next); setCurrent(1); };
  /** D417：空态要说「是被筛空的还是真没有」，判据只能有一套——轴与 `buildListQuery`
   *  逐条对齐（回收站视图在调用点先分流，这里不必再排除 inRecycled）。 */
  const isFiltered = !isFilterEmpty(advFilter) || unfiled || Boolean(moduleId);
  /** 「清除筛选」摘掉 `isFiltered` 看过的一切：三轴走同一个 patchFilters 写入口，
   *  回第 1 页由它负责。 */
  const clearAllFilters = (): void => {
    patchFilters({ moduleId: null, unfiled: false });
    setAdvFilter(emptyFilter());
  };

  // 取数交给 shared/useServerList（Batch 1，2026-12-08）：请求形状与 D47-b 步5a 逐字一致。
  const query = useMemo<AdbCasesQuery>(() => ({
    pid, inRecycled, filter: advFilter, unfiled, moduleId, current, pageSize,
  }), [pid, inRecycled, advFilter, unfiled, moduleId, current, pageSize]);

  /** D396：列表条件的唯一组装点——列表取数与「选择所有数据」的翻页拉取共用。
   *  axes 由调用方给（列表取数传自己的 query 快照，全选翻页传当前 state 的同构对象）。 */
  const buildListQuery = useCallback((sizeArg: number, currentArg: number, axes: AdbCasesQuery) => ({
    project_id: axes.pid, size: sizeArg, current: currentArg,
    ...(axes.inRecycled ? { recycled: true } : {}),
    // D217：空条件不上线（不是 filter=），非空才拼条件组 JSON
    ...(isFilterEmpty(axes.filter) ? {} : { filter: JSON.stringify(axes.filter) }),
    // D304：模块轴只对正常视图有意义；未分类与 module_id 互斥，只发一个。
    ...(!axes.inRecycled && axes.unfiled ? { unfiled_only: true } : {}),
    ...(!axes.inRecycled && !axes.unfiled && axes.moduleId ? { module_id: axes.moduleId } : {}),
  }), []);

  const fetchPage = useCallback(async (q: AdbCasesQuery) => {
    // 请求永不带 cursor：current+cursor 同传后端直接 400，一页两把尺子正是被禁的那件事
    // 树与列表同一把 Promise.all：树失败时列表也停，ModuleTree 的「没取到」才说得准。
    const [t, r] = await Promise.all([
      adbCaseApi.moduleTree(q.pid, true),
      adbCaseApi.listCases(buildListQuery(q.pageSize, q.current, q)),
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
      await adbCaseApi.sortCases({ project_id: pid, ids });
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
          const page = await adbCaseApi.listCases(buildListQuery(200, cur, query));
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
  // D308：列表直切启用/停用（乐观改 + 失败整页重拉，同 uiCases）
  async function toggleEnabled(id: string, next: boolean): Promise<void> {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, enabled: next } : r)));
    try {
      await adbCaseApi.updateCase(id, {
        project_id: pid, enabled: next, steps_set: false, module_set: false, default_device_set: false,
      });
      message.success(next ? "已启用" : "已停用：不再允许加入计划或正式执行");
    } catch {
      await reload();
    }
  }
  // 负责人列要名字不是 id：成员表拉一次。失败如实标 failed（ownerLabel 会说「名字未取到」），
  // 不静默把 uuid 当名字摊出去——同 uiCases.tsx 一起改的口径。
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

  function removeOne(r: Row): void {
    Modal.confirm({
      centered: true,
      title: `把「${r.name}」放入回收站？`,
      content: "软删，可随时恢复；彻底删除需逐字确认名称。",
      okText: "放入回收站", okButtonProps: { danger: true, "data-testid": "adb-case-del-ok" }, cancelText: "取消",
      onOk: async () => {
        try {
          await adbCaseApi.removeCase(pid, r.id);
          message.success("已放入回收站");
          await reload();
        } catch { /* toast 已在 client 里弹 */ }
      },
    });
  }

  async function restoreOne(r: Row): Promise<void> {
    try {
      await adbCaseApi.restoreCase(pid, r.id);
      message.success("已恢复");
      await reload();
    } catch { /* 回收期间重名被占 409：toast 说人话，不静默改名 */ }
  }

  // —— D273 批量回收/恢复（判据在后端：全有或全无；批量不提供 force，同 api.tsx D251/D252）——
  const [batchRemoving, setBatchRemoving] = useState(false);
  async function doBatchRemove(): Promise<void> {
    setBatchRemoving(true);
    try {
      await post("/adb-cases/batch-delete", { project_id: pid, case_ids: selected });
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
      await post("/adb-cases/batch-restore", { project_id: pid, case_ids: selected });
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

  // F-10「查看引用」的当前行。存**行对象**而不是 id：抽屉标题那句「对象「X」正被谁引用」
  // 要显示看的是谁，拿 id 回列表里查名字是第二次真相（翻过页后就查不到了）。
  const [refsRow, setRefsRow] = useState<Row | null>(null);
  // 彻底删除：逐字输名（后端 name_mismatch 同样硬校验）
  const [purge, setPurge] = useState<Row | null>(null);
  const [purgeName, setPurgeName] = useState("");
  const [purging, setPurging] = useState(false);

  // D217：高级搜索的候选值全部复用页面已在手的数据（成员表/优先级/执行结果词表），
  // 不为一个下拉再拉第二遍；成员表没就绪时不给候选，用户仍可按原值精确筛。
  const filterValueOptions: Record<string, Option[]> = {
    priority: ["P0", "P1", "P2", "P3"].map((v) => ({ value: v, label: v })),
    last_run_status: Object.entries(STATUSES).map(([k, v]) => ({ value: k, label: v.label })),
    owner_id: members.state === "ready"
      ? Object.entries(members.names).map(([k, v]) => ({ value: k, label: v })) : [],
  };
  // D307：批量移动到模块（同 uiCases；端点 adb_case_batch_move 全有或全无，不传 module_id = 未分类）
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState<string>("__unfiled__");
  const [moving, setMoving] = useState(false);
  const moveOptions = [{ value: "__unfiled__", label: "未分类" }, ...flatten(tree)];
  async function submitMove(): Promise<void> {
    setMoving(true);
    try {
      const body: Record<string, unknown> = { project_id: pid, case_ids: selected };
      if (moveTarget !== "__unfiled__") body.module_id = moveTarget;
      await post<{ moved: number }>("/adb-cases/batch-move", body);
      message.success("已移动 " + selected.length + " 条用例");
      setMoveOpen(false);
      clearSel();
      await reload();
    } catch { /* toast */ } finally { setMoving(false); }
  }

  async function submitPurge(): Promise<void> {
    if (!purge) return;
    setPurging(true);
    try {
      await adbCaseApi.purgeCase(pid, purge.id, purgeName);
      message.success("已彻底删除，用例名可以重新使用");
      setPurge(null); setPurgeName("");
      await reload();
    } catch { /* name_mismatch 等保持弹窗打开重试（toast 已弹） */ }
    finally { setPurging(false); }
  }

  // 批量入口（2026-12-11 业主口径）：不再插一条横条，收进行首竖排 ⋮ 的小弹窗。
  // D307：批量项按能力出现——「移动到模块」挂 adb:case:update，没有删除位也该看得见。
  const adbCaseBatchMenu: BatchMenuSpec | null = selected.length === 0 ? null : inRecycled
    ? (!canUpdate ? null : {
      count: selected.length,
      scope: selAll ? "all" : "page",
      onClear: clearSel,
      testId: "adb-case-batch-bar",
      busy: batchRestoring,
      actions: [
        { key: "restore", label: "批量恢复", testId: "adb-case-batch-restore", onClick: batchRestore },
      ],
    })
    : (!(canDelete || canUpdate || canLinkAdd) ? null : {
      count: selected.length,
      scope: selAll ? "all" : "page",
      onClear: clearSel,
      testId: "adb-case-batch-bar",
      // F-11：弹窗提交中也把整组置灰（口径同 batchRemoving：防连点二次提交）。
      busy: batchRemoving || planPickBusy,
      actions: [
        ...(canUpdate ? [{
          key: "move", label: "移动到模块", testId: "adb-case-batch-move",
          onClick: () => { setMoveTarget("__unfiled__"); setMoveOpen(true); },
        }] : []),
        // F-11「添加到测试计划」：主线从对象这一侧发起（勾完直接选计划挂进去），
        // 不必绕道计划详情。回收站分支**不加**这一项——回收站里的对象不能挂进计划。
        // 无 testplan:link:create 时整项不渲染（全站口径：无权限的入口点不画，不是置灰）。
        ...(canLinkAdd ? [{
          key: "plan", label: "添加到测试计划", testId: "adb-case-batch-plan",
          onClick: () => setPlanPickOpen(true),
        }] : []),
        ...(canDelete ? [{
          key: "del", label: "批量回收", danger: true as const, testId: "adb-case-batch-delete",
          onClick: batchRemove,
        }] : []),
      ],
    });

  // F-14：列数组从 JSX 里提出来（同 uiCases.tsx / api.tsx:1247 的做法），**不是为了复用**，
  // 是因为列宽保底必须按**已过列设置的可见列**现算。列对象本身一字未改。
  const adbAllCols: NonNullable<AdminTableProps<Row>["columns"]> = [
    // D1086：MS「指令」表首列「ID」。短显 8 位 + 全文 tooltip（同 D1084 uiScenarios:867 的画法/宽 100）。
    // 首列且宽 100 会多占 100——≤1439 由下方 narrowCols 收掉，宽账见 adbMinWidth 旁。
    { title: "ID", key: "id", width: 100, render: (_: unknown, r: Row) => (
      <Tooltip title={r.id}>
        <Typography.Text className="tp-text-sm" type="secondary"
          data-testid={"adb-case-id-" + r.id}>{r.id.slice(0, 8)}</Typography.Text>
      </Tooltip>) },
    { title: "名称", dataIndex: "name", key: "name", render: (v: string, r) => (
      <Typography.Link data-testid="adb-case-row-name" onClick={() => nav("/adb/cases/" + r.id)}>
        {v}
      </Typography.Link>) },
    assetPriorityColumn<Row>({ key: "prio" }),
    // D788：160→150。1280（侧栏展开）实测容器 782、定宽列+勾选 88+名称地板 180 合计 792
    // → 溢 10；收窄 10 正好 782/782 零溢。150 仍装得下常见 serial：单元格内宽 126，
    // 「192.168.1.21:5555」在 12px 字体下 99px（canvas 实测），超长 mDNS 串改行不竖排。
    { title: "默认设备", key: "dev", width: 150, render: (_, r) => (
      r.default_device
        ? <Typography.Text className="tp-text-sm" data-testid="adb-case-row-device">{r.default_device}</Typography.Text>
        : <Tag data-testid="adb-case-row-device" color="blue">任一空闲</Tag>) },
    { title: "启用", dataIndex: "enabled", key: "enabled", width: 78, render: (v: boolean, r) => (
      // D308：同 uiCases——有 update 位直切，没有就只读标签
      canUpdate ? (
        <Switch size="small" checked={v} data-testid={"adb-case-enabled-" + r.id}
          onChange={(next) => void toggleEnabled(r.id, next)} />
      ) : (
        <Tag color={v ? "green" : "default"}>{v ? "启用" : "停用"}</Tag>
      )) },
    { title: "最近结果", key: "last", width: 110, render: (_, r) => {
      if (!r.last_run_status) return <Typography.Text type="secondary">未运行</Typography.Text>;
      const m = STATUSES[r.last_run_status] ?? null;
      return <Tag color={m?.color ?? "default"}>
        {ADB_RUN_LABEL[r.last_run_status] ?? m?.label ?? r.last_run_status}
      </Tag>;
    } },
    { title: "负责人", key: "owner", width: 110, defaultHidden: true, render: (_, r) => (
      <span>{ownerLabel(r.owner_id, members)}</span>) },
    // defaultHidden 由模板默认给（= 本站原行为，与清单里那条对齐）。
    assetUpdatedColumn<Row>({ get: (r) => r.updated_at, width: 150 }),
    // D1086：列设置候选补「步骤数」「创建时间」，默认隐藏（不进首屏）。
    // 步骤数取后端冗余计数 step_count（列表已回，不 N+1）；宽 80 同 uiCases.tsx:1086。
    { title: "步骤数", key: "step", width: 80, defaultHidden: true, render: (_, r) => (
      <span data-testid={"adb-case-steps-" + r.id}>{r.step_count ?? 0}</span>) },
    // 创建时间：created_at 可为 null（旧数据）→ 落「—」不编；换算走 fmtTime（UTC 存 / 上海显示，不画秒），
    // 宽 150 沿用 uiScenarios.tsx:936「创建时间」列。
    { title: "创建时间", key: "created", width: 150, defaultHidden: true, render: (_: unknown, r: Row) => (
      <Typography.Text className="tp-text-sm" type="secondary" data-testid={"adb-case-created-" + r.id}>
        {fmtTime(r.created_at, { seconds: false }) ?? "—"}
      </Typography.Text>) },
    ...(shownRecycled
      ? [
        // §11.4.18 回收站「删除人/删除时间」。语义（为什么只许在这里出现）：同一份
        // updated_by/updated_at 在正常行上是「最后编辑人/最后编辑时间」，只有回收行上
        // 那次写操作就是回收本身（case_services.py:228-229 写状态同写人）——把它标成
        // 「删除人」。正常视图挂这两列就是说谎，所以整段按 shownRecycled 守卫（D180：
        // 跟到货数据不跟点击），行内再按 r.status 逐行把关——混进来的活行也不配这两列。
        // 人名只认后端解析的 updated_by_name（查不到 → 「—」，不许回填 id）；
        // 时间换算走 fmtTime（§3.4-6 UTC 存 / Asia/Shanghai 展示）。
        // hideInSetting：这两列跟着**视图**走、不跟着偏好走（台账站 4.2「唯一残留的
        // 形状问题」，明写在抽模板同一次补）—— 列设置面板将来开 options 时，
        // 条件列进面板就是「面板说藏、列还在」的假把手。key 保持本站的 `deleter`
        // （场景/UI 两站是 `delby`）：测试按 adb-case-row-deleter 查，统一 key 会连带
        // 改掉 testid 与已存列偏好的形状，那是 D13 记的既有分歧，不在本任务范围。
        { title: "删除人", key: "deleter", width: 100, hideInSetting: true, render: (_: unknown, r: Row) => (
          r.status === "recycled"
            ? <span data-testid="adb-case-row-deleter">{r.updated_by_name ?? "—"}</span>
            : null) },
        { title: "删除时间", key: "delat", width: 150, hideInSetting: true, render: (_: unknown, r: Row) => (
          r.status === "recycled" ? (
            <Typography.Text className="tp-text-sm" type="secondary" data-testid="adb-case-row-delat">
              {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
            </Typography.Text>
          ) : null) },
      ]
      : []),
    // 行操作合并（2026-12-03 交互规范 §3）：一个主操作 + ⋯，危险项只在菜单里；
    // 列**常驻**（旧写法按 shownRecycled/canDelete 整列增删，切视图时表头跟着抖一列宽）。
    // 行身份逐行认 r.status（D180）：恢复/彻底删除绝不长在活行上，活行也不给回收行动作。
    // 回收行不给「打开」：adb_case_get 对已回收用例回 404（adb_test/case_services.py:202-210），
    // 主操作位宁空不摆死链。权限位分工不动（:66-68）：恢复挂 update、删除挂 delete。
    { title: ASSET_OPS_TITLE, key: "ops", width: ASSET_OPS_WIDTH, fixed: ASSET_OPS_FIXED, render: (_, r) => (
      <RowActions testId="adb-case-row-actions"
        primary={r.status === "recycled" ? undefined : {
          label: "打开", testId: "adb-case-row-open", onClick: () => nav("/adb/cases/" + r.id),
        }}
        items={r.status === "recycled" ? [
          ...(canUpdate ? [{ key: "restore", label: "恢复",
            testId: "adb-case-restore-" + r.id, onClick: () => void restoreOne(r) }] : []),
          ...(canDelete ? [{
            key: "purge", label: "彻底删除", danger: true, separatorBefore: true,
            testId: "adb-case-purge-" + r.id,
            onClick: () => { setPurge(r); setPurgeName(""); },
          }] : []),
        ] : [
          // F-10「查看引用」排在「删除」之前（RowActions 的「查看 → 修改 → 危险」序）。
          // **不包 can(...)**：plan_case_refs 是 dynamic_perm=True
          // （backend/app/modules/testplan/services.py:1734-1755），任何项目成员 count 照报，
          // 缺 testplan:plan:read 只是看不到明细 —— 抽屉自己会画那句「有 N 个对象引用它，
          // 你没有读权限」。页面侧再加一道门会把「我删得掉吗」对普通成员整项藏掉。
          { key: "refs", label: "查看引用", testId: "adb-case-row-refs", onClick: () => setRefsRow(r) },
          // 危险项前一条分隔线：菜单里现在有两组动作，不再是「单项不带分隔线」那一档。
          ...(canDelete ? [{ key: "del", label: "删除", danger: true, separatorBefore: true, testId: "adb-case-del",
            onClick: () => removeOne(r) }] : []),
        ]} />
    ) },
  ];
  // 窄档收列（F-14 第 3 项）。收 owner + upd —— 与 ADB_COL_CHOICES 里那两个 defaultHidden
  // 逐字同一套优先级（简报：别出现「桌面靠列设置收起、窄屏靠代码收起、两套各收各的」）。
  // 「默认设备」明确**不收**：台账站 4.2 写明它是本页的执行策略本体（文件头①），
  // 与清单把它排在第四位（仅次于名称/优先级）是同一个判断。
  // D837：≤1200 的窄布局档（左树进 Drawer，同 D812 performanceCases 先例）再收「最近结果」110 ——
  // 真浏览器实测 1024 展开态（侧栏展开）表体 cw=694、表宽 782 → 溢 88；收这一列后 672 ≤ 694 零溢。
  // 1280/1152 展开态 782/822 与折叠 888/928 本就零溢，保持原列集。product.contract.test.ts
  // 的 NARROW_PAIRS 已按 uiCases/performanceCases 的 ⊇ 先例把 adbCases 加进 NARROW_SUPERSET。
  // D1086：窄档再加收 ID(100) + 两个新 defaultHidden 列（step/created）—— 与清单口径一致
  // （⊇：defaultHidden 的列窄屏必须也收；ID 是 ≤1439 额外收的那列，同 D1084 uiScenarios:1030）。
  // 宽账：≥1440 默认 = 勾选88 + ID100 + 名称地板180 + 优先级80 + 设备150 + 启用78 + 最近110 + 操作96
  //   = 882；1440 展开态 cc=942、折叠 1048 ⇒ 零溢。1280/1152/1024 两态 cc ≤928 < 882 ⇒ 收 ID 回 782，
  //   ≤1200 再收最近结果回 672（1280/1152 两态 782/822/888/928 与 1024 两态 694/800 全数零溢）。
  const adbShownCols = narrowCols
    ? adbAllCols.filter((c) => c.key !== "owner" && c.key !== "upd" && c.key !== "step" && c.key !== "created" && c.key !== "id"
      && (!narrow || c.key !== "last"))
    : adbAllCols;
  const adbColumns = applyColumnPrefs(adbShownCols, colPref);
  // 表宽算术（`ui/AdminTable.tsx:65-70`：≥3 列写数字 width 且合计 ≥800 才自动给保底）：
  //   定宽列全开 = ID100 + 优先级80 + 默认设备150 + 启用78 + 最近结果110 + 负责人110 + 更新时间150
  //              + 步骤数80 + 创建时间150 + 操作96 = **1104**（D1086 加了 ID 100 与两列 defaultHidden）
  //   但默认首屏只开 ID/prio/dev/enabled/last/ops = 定宽 100+80+150+78+110+96 = **614**，仍 <800
  //   ⇒ 自动保底默认不生效，本站照旧显式传 adbMinWidth（见下）。
  //   （旧账：774 − 110 − 150 = 514 那档曾让 w1024 名称列被压到 36px、文字竖排、tableOverflow=0。）
  // 所以本站显式传保底：可见定宽列 + 勾选列 88（SELECT_COL_WIDTH_SCOPE）+ 名称地板 180。
  // 180 的依据：w1024 档接口页收列后实测名称列 180 可读（web/.tmp/f14-geom.json），
  // 与本站容器（实测 468）同一量级；取接口页的 220 会在默认视图凭空推出 200px+ 滚动。
  // 取舍：选「出横向滚动条」而不是「名称压成一条缝」—— 竖排是信息不可读，滚动可恢复。
  // 拖拽把手列的 32px 故意不记（少算只会给名称列多点呼吸空间；多算才会凭空造滚动条）。
  const adbMinWidth = columnsScrollX(adbColumns, SELECT_COL_WIDTH_SCOPE, ADB_NAME_FLOOR);

  // D733：左树抽成变量——桌面放 288 列，窄屏放 Drawer，同一份配置。
  const treeNode = (
    <Card size="small">
  <ModuleTree
    projectId={pid} tree={tree} recycled={recycledTree}
    inRecycled={inRecycled} onToggleRecycled={() => toggleRecycled()}
    selected={moduleId}
    onSelect={(id) => patchFilters({ moduleId: id, unfiled: false })}
    onChanged={() => void reload()}
    canManage={canModDelete} canCreate={canModCreate}
    apiBase="/adb-modules" allLabel="全部用例" noun="用例"
  totalCount={total}
    // ADB 树的 count 是**直属**未回收用例数（单一资产，没有元素那半边）——
    // 与列表的 module_id 等值过滤同一口径，不会出现徽标与行数打架；
    // 「直属」这个词仍要说出口，否则点父模块只出 3 行会被读成计数坏了。
    countTip={"这个数字是这个模块下的未回收 ADB 用例数（直属，不含子模块）。"}
    loadError={loadError}
    unfiledLabel="未分类"
    unfiledSelected={unfiled}
    onSelectUnfiled={() => patchFilters({ moduleId: null, unfiled: true })}
  />
    </Card>
  );

  return (
    <>
    {/* D304：主从两栏（同 api.tsx / uiElements.tsx / uiCases.tsx）：左模块树、右列表。 */}
<div className="tp-fill tp-tree-page">
      <MasterDetail
        sideWidth={narrow ? 120 : 288}
        sideStyle={narrow ? { marginBottom: 8 } : undefined}
        resizable={!narrow} sideStorageKey="adb-cases.tree.width" projectId={pid}
        dragLabel="调整模块树宽度"
        side={narrow ? (
          <>
            <Button data-testid="adb-cases-tree-drawer-open" onClick={() => setTreeDrawerOpen(true)}>模块树</Button>
            <Drawer title="模块树" placement="left" width="min(320px, 90vw)"
              open={treeDrawerOpen} onClose={() => setTreeDrawerOpen(false)} destroyOnHidden>
              {treeNode}
            </Drawer>
          </>
        ) : treeNode}
      >
            <ListPanel toolbar={(<>
        {/* D217：D47-a 三件套 + 新建在右；回收站视图开关归左树（只读成员才在此兜底）。 */}
        <ListToolbar
          projectId={pid} viewType="adb_case"
          filter={advFilter} onFilterChange={patchAdv}
          quickSearch
          valueOptions={filterValueOptions}
          allColumns={ADB_COL_CHOICES} columnPref={colPref} onColumnPrefChange={setColPref}
          canSaveView={can(perms, "search:view:create")}
          canDeleteView={can(perms, "search:view:delete")}
          extra={(
        <Space wrap>
          {/* 有模块管理权时左树已有「回收站」行，工具栏不再重复一枚（2026-12-05）；
              无管理权时左树不画那一行，这里保留唯一入口，只读成员仍能看回收站。 */}
          {!canModDelete && (
            <Button data-testid="adb-case-recycled" type={inRecycled ? "primary" : "default"}
              onClick={toggleRecycled}>{inRecycled ? "退出回收站" : "♻ 回收站"}</Button>
          )}
          {canCreate && !inRecycled && (
            <Button type="primary" icon={<PlusOutlined />} data-testid="adb-case-new"
              // D305：同 uiCases——左树选着模块点新建就落在那
              onClick={() => nav("/adb/cases/new" + (moduleId ? "?module=" + encodeURIComponent(moduleId) : ""))}>
              新建用例
            </Button>
          )}
        </Space>
          )} />
        {/* 刻意不给 ×：脚注与空态都读 loadError（:140/:212），关掉这条就把「列表加载失败」
            擦成「还没有 ADB 用例」+「共 0 条」——能关掉的故障陈述，等于给了个消证据的按钮。
            要它消失只有刷新成功一条路（同 reportDetail.tsx:346「报告没取到」不 closable）。 */}
        {loadError && (
          <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="adb-case-load-error"
            message="用例列表加载失败" description={loadError} />
        )}
        </>)}>
        <AdminTable<Row>
          size="middle" rowKey="id" loading={loading} dataSource={rows}
          // F-14：显式列宽保底（先例：McpTab.tsx:416 / adbDiscover.tsx:262）。
          // 不传时本站定宽合计最多 784 < 800 ⇒ AdminTable 的自动保底从未生效，
          // 这正是 w1024 实测名称列 36px 的直接原因（算术见 adbMinWidth 旁）。
          tableMinWidth={adbMinWidth}
          dragSort={canUpdate && !inRecycled && rows.length > 1
            ? { rowId: (r) => r.id, onReorder: moveTo, testIdPrefix: "adb-case" } : undefined}
          batchMenu={adbCaseBatchMenu}
          pagination={false}
          // F-11：勾选列不再只跟删除位走 —— 只有 testplan:link:create 的人也得能勾行，
          // 否则「添加到测试计划」这一项对他永远点不到（菜单要 selected 非空才出现）。
          // 口径与上面 adbCaseBatchMenu 的 `canDelete || canUpdate || canLinkAdd` 同一把尺子。
          rowSelection={(!inRecycled && (canDelete || canLinkAdd))
            || (inRecycled && canUpdate) ? {
            selectedRowKeys: selected,
            // D396：手动勾/取消 = 退出「所有数据」模式
            onChange: (keys) => { selAllRef.current = false; setSelAll(false); setSelected(keys.map(String)); },
            preserveSelectedRowKeys: false,
            columnWidth: SELECT_COL_WIDTH_SCOPE,
            columnTitle: (
              <SelectScopeTitle testIdPrefix="adb-case"
                allSelected={selAll}
                pageAll={rows.length > 0 && rows.every((r) => selected.includes(r.id))}
                pageSome={rows.some((r) => selected.includes(r.id))}
                visibleCount={rows.length} totalCount={total} busy={selAllBusy}
                onToggle={(on) => pickVisible(on)}
                onPickVisible={(on) => pickVisible(on)}
                onSelectAll={() => void selectAllData()} />
            ),
          } : undefined}
          locale={{ emptyText: loadError ? <EmptyState variant="error" title="用例列表未取到"
            desc="以上方的加载失败提示为准。" />
            : (
            // D417（规范 §8）：空态自带主行动，「被筛空」与「真没有」分两句话。主行动复用
            // 工具栏那枚的同一个跳转（含左树选中模块带进 ?module=），不另造第二条创建路径。
            <EmptyState
              variant={!shownRecycled && isFiltered ? "filtered" : "first"}
              title={shownRecycled ? "回收站是空的"
                : isFiltered ? "当前筛选下没有 ADB 用例，换个条件或清掉筛选看看"
                  : canCreate ? "还没有 ADB 用例" : "还没有 ADB 用例（你没有新建权限）"}
              primary={shownRecycled ? undefined
                : isFiltered ? (
                  <Button size="small" data-testid="adb-case-empty-clear"
                    onClick={clearAllFilters}>清除筛选</Button>
                ) : canCreate ? (
                  <Button type="primary" icon={<PlusOutlined />} data-testid="adb-case-new-empty"
                    onClick={() => nav("/adb/cases/new" + (moduleId ? "?module=" + encodeURIComponent(moduleId) : ""))}>
                    新建用例
                  </Button>
                ) : undefined} />
          ) }}
          columns={adbColumns}
          cardFooter={(
            // 脚注与页码住进卡底（业主点名：卡有边有角，小字却散在卡外的页面底色上）。
            <div className="tp-cardfoot">
              <Typography.Text type="secondary" className="tp-cardfoot-note tp-text-sm">
              {/* D47-b 步5a：「单页上限 200，后面还有没取的」随游标世界退役——页码模式下下一页
                  永远点得到，「还有没取的」不再是脚注能说的事；「共 N 条」从此只有服务端 total
                  这一张嘴（ListPager 报），脚注不再拿 rows.length 现攒。失败清行清 total，
                  这里只剩一句真话（照 api.tsx:656）。 */}
              {loadError ? "本次列表加载失败，本行计数不作数" : ""}
              {shownRecycled ? " · 回收站视图" : ""}
              {(loadError || shownRecycled) ? " · " : ""}
              「最近结果」只记正式执行（调试是过程，不回写结论）；「任一空闲」= 执行时锁第一台未被占用（未回收且启用）的设备，心跳离线不剔除它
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
</div>

      {/* D307：批量移动到模块 */}
      <Modal centered open={moveOpen} title={"移动 " + selected.length + " 条用例到哪个模块？"}
        okText="移动" cancelText="取消" confirmLoading={moving}
        okButtonProps={{ "data-testid": "adb-case-move-ok" }}
        onOk={() => void submitMove()} onCancel={() => setMoveOpen(false)}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          全有或全无：只要有一条已被回收或不存在，整批都不会移动。
        </Typography.Paragraph>
        <Select data-testid="adb-case-move-target" style={{ width: "100%" }}
          value={moveTarget} options={moveOptions} onChange={setMoveTarget} />
      </Modal>

      <ModalShell centered open={purge !== null} onCancel={() => { setPurge(null); setPurgeName(""); }}
        size="sm" title="彻底删除用例？" okText="我已确认，彻底删除" cancelText="取消"
        okButtonProps={{ danger: true, "data-testid": "adb-case-purge-ok",
          disabled: purgeName !== (purge?.name ?? ""), loading: purging }}
        onOk={() => void submitPurge()}>
        <Typography.Paragraph>
          「{purge?.name}」将被物理删除，<Typography.Text strong>无法恢复</Typography.Text>。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          输入用例名 <Typography.Text code>{purge?.name}</Typography.Text> 以确认。
        </Typography.Paragraph>
        <Input data-testid="adb-case-purge-confirm" value={purgeName} autoFocus
          placeholder={purge?.name} onChange={(e) => setPurgeName(e.target.value)} />
      </ModalShell>

      {/* F-10 查看引用：每页挂一次（不是每行一次）——两轴请求由抽屉按当前行发，
          挂在行渲染里就是 N 份并发请求与 N 个抽屉实例。open 只认 refsRow 是否为空，
          所以关掉抽屉只需 setRefsRow(null)，不需要额外的布尔状态（两个状态会不同步）。 */}
      <ReferencesDrawer open={refsRow !== null} onClose={() => setRefsRow(null)}
        objectType="adb_case" objectId={refsRow?.id ?? ""} projectId={pid}
        objectName={refsRow?.name} />

      {/* F-11 添加到测试计划：每页挂一次。挂上之后必须**清选择 + reload**：
          不清选择的话用户下一次点批量会以为没挂上、再挂一遍，然后挨一句「已在计划中」。
          reload 是必要的（列表本身不显示计划归属，但选择清空后批量入口会消失，
          页面得回到「没有勾选」的样子）。 */}
      <PlanPickerModal open={planPickOpen} projectId={pid} perms={perms}
        subjectType="adb_case" subjectIds={selected} scope={selAll ? "all" : "page"}
        testId="adb-case-plan-pick"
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

export default function AdbCasesPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-adb-cases" className="tp-fill-stack">
      <PageHead title="ADB 用例"
        desc="面向 Android 设备的 UI 自动化步骤；执行前需有可用设备。" />
      <ProjectGate>{project ? <CasesList /> : null}</ProjectGate>
    </div>
  );
}
