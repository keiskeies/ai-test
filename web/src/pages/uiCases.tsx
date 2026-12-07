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
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Card, Col, Input, Modal, Row, Select, Switch, Tag, Typography, message } from "antd";
import { PlusOutlined, ReloadOutlined } from "../ui/icons";
import StateView from "../ui/StateView";
import EmptyState from "../ui/EmptyState";
import ModuleTree from "../api/ModuleTree";
import type { ModNode } from "../api/ModuleTree";
import { flatten } from "../shared/moduleTree";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, emptyFilter, isFilterEmpty } from "../shared/listFilters";
import type { ColumnChoice, FilterDoc } from "../shared/listFilters";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import RowActions from "../ui/RowActions";
import BulkBar from "../ui/BulkBar";
import SelectScopeTitle from "../ui/SelectScopeTitle";
import StatusDot, { toneOfTagColor } from "../ui/StatusDot";
import { MAX_SELECT_ALL, fetchAllIds } from "../shared/selectAll";
import ListPanel from "../ui/ListPanel";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { get, post, ApiErr } from "../api/client";
import { uiApi, type UiCaseListRow } from "../api/ui";
import type { components } from "../api/schema";
import { ScenarioRefsBlockModal, scenarioBlockOf } from "../api/CaseList";
import type { ScenarioBlockDetails } from "../api/CaseList";
import { ownerLabel, MEMBERS_FAILED, MEMBERS_LOADING, membersReady, type MemberLookup } from "../shared/ownerName";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import { STATUSES } from "../shared/runVocab";
import type { Page } from "../api/api";
import ModalShell from "../ui/ModalShell";

type Row = UiCaseListRow;
type MemberRow = { user_id: string; account: string | null; name: string | null };

const PRIO_COLOR: Record<string, string> = { P0: "red", P1: "volcano", P2: "blue", P3: "default" };

// D423：toModNode（shared/moduleTree.ts，禁改文件）归一时只保留固定六字段，把
// 后端 UiModuleNode 的 element_count / case_count 静默丢掉（schema.d.ts 里有这两个
// 键、ui.ts 的 moduleTree 原样返回——字段到得了前端，断点在归一这一刀）。本页要在
// 树上显示「纯用例数」徽标，所以在**页面侧**包一层把两个分项字段带过去，不动共用件
// （共用件被 adbCases/files 等禁改页共用，动它就是扩大改动面）。
// 必须整条递归自己走：toModNode 的返回值里子节点早已被它裁掉分项字段，浅拷外壳救不回子孙。
type WireModuleNode = components["schemas"]["UiModuleNode"];
function toModNodeKeep(n: WireModuleNode): ModNode {
  return {
    id: n.id, parent_id: n.parent_id ?? null, name: n.name, sort: n.sort,
    status: n.status, count: n.count,
    element_count: n.element_count, case_count: n.case_count,
    children: n.children.map(toModNodeKeep),
  };
}

// D213：列设置面板（正常视图六列）。回收站专属的「删除人/删除时间」不进面板——
// 它们只在回收站视图出现，是视图态列而不是用户可裁的常态列；操作列同理（藏了就没有入口）。
// 2026-12-03 交互规范 §7：首屏 ≤8 列（含勾选列与操作列）。「负责人/更新时间」是 P2 元信息
// （回收站视图里还要再叠删除人/删除时间两列，那时是 10 列），默认收进「更多列」，
// 列设置里勾得回来——收的是首屏密度，不是数据。
const UI_CASE_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "名称" },
  { key: "priority", label: "优先级" },
  { key: "enabled", label: "启用" },
  { key: "last", label: "最近结果" },
  { key: "owner", label: "负责人", defaultHidden: true },
  { key: "upd", label: "更新时间", defaultHidden: true },
];

function CasesList() {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "ui:case:create");
  // 后端权限位照 case_services.py 逐个对：delete/purge 挂 ui:case:delete，
  // restore 挂 ui:case:update（:291）——恢复不是删除，别拿 delete 位门它。
  const canUpdate = can(perms, "ui:case:update");
  const canDelete = can(perms, "ui:case:delete");
  // D303：模块树的管理位（与元素页同两个位：建/删。改名与移动挂 ui:module:update，
  // 在树上只有「重命名」与拖拽入口时才是必需——本页树不提供拖拽，故不单独门）。
  const canModCreate = can(perms, "ui:module:create");
  const canModDelete = can(perms, "ui:module:delete");
  const [rows, setRows] = useState<Row[]>([]);
  // 成员表是「负责人」列的名字来源。三态而不是 {}：加载中/拉挂了都不能把人判成
  // 「非项目成员」（那是冤枉人），详见 shared/ownerName.ts。
  const [members, setMembers] = useState<MemberLookup>(MEMBERS_LOADING);
  const [loading, setLoading] = useState(false);
  const [inRecycled, setInRecycled] = useState(false);
  // D180：视图模板读 shownRecycled——只在取数成功那一刻跟行一起翻，失败不翻。
  // 在途/失败窗口里留着的还是正常行，模板不许先换成回收站那套（说谎窗口）。
  const [shownRecycled, setShownRecycled] = useState(false);
  // 取数失败与「项目里真的没有用例」是两句话：把失败画成实测零，是把故障演成空数据
  // （adbCases / uiElements 已按同口径修过，本页是同一病灶的第三个站点）。
  const [loadError, setLoadError] = useState<string | null>(null);
  // D47-b 步5a：页码分页（current/size/total）退役「拉一页 200 + 脚注猜有没有下一页」。
  // 一页只许有一个「我在第几页」的真相；默认档位 20 是 ListPager 档位表（20/50/100）里的真值。
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState<number | null>(null);
  // D213：高级搜索条件 + 列偏好。条件与回收站/模块等顶层开关并行（后端同一个 WHERE）。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs("ui_case", UI_CASE_COL_CHOICES.map((c) => c.key));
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
  // D273：批量选择（正常视图=批量回收，回收站=批量恢复）。换视图/翻页清空——批量钮只对
  // 当前可见行有意义，留着的名单按下去操作的是屏幕上看不见的行。
  const [selected, setSelected] = useState<string[]>([]);
  // D396：表头「选择所有数据 / 选择可见数据」（与场景页 D291 同口径）。
  // 全选模式下翻页保留跨页全量；换筛选由下面的指纹 effect 退出并清空。
  const [selAll, setSelAll] = useState(false);
  const [selAllBusy, setSelAllBusy] = useState(false);
  const selAllRef = useRef(false);
  const selAllSigRef = useRef("");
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
  // 筛选三轴（模块/未分类/回收站）只有这一个写入口，「回第 1 页」钉在入口处——停在第 3 页
  // 换筛选，落的是新条件下无关的切片甚至空页（listPagination.tsx 注释③的 hazard；
  // 各 setState 各写各的时漏接一个 setCurrent(1) 没人拦得住，元素页同款先例）。
  const patchFilters = useCallback((p: {
    moduleId?: string | null; unfiled?: boolean; inRecycled?: boolean;
  }): void => {
    if ("moduleId" in p) setModuleId(p.moduleId!);
    if ("unfiled" in p) setUnfiled(p.unfiled!);
    if ("inRecycled" in p) setInRecycled(p.inRecycled!);
    setCurrent(1);
  }, []);
  const toggleRecycled = (): void => { patchFilters({ inRecycled: !inRecycled, unfiled: false }); };

  // D427：空态口径的唯一谓词（裁定 A，与 runs.tsx / api.tsx 同形）——读**已提交**的筛选值。
  // 三轴与 buildListQuery 逐条对齐：条件组（含快捷搜索的 filter.keyword）、模块、未分类；
  // 回收站是视图轴不是筛选（裁定 B），不进谓词。模块/未分类只对正常视图取数生效，口径同
  // buildListQuery:170-173 的注释——回收站列表根本不读这两轴，说「当前筛选下没有」就是说谎。
  const isFiltered = !isFilterEmpty(advFilter) || (!inRecycled && (unfiled || moduleId !== null));
  // D427：新建入口只留一个函数身份——工具栏钮与空态 CTA 共用同一个处理器、同一权限门，
  // 免得两处各抄一遍 nav 拼串，日后左树口径变了空态那枚指错模块。
  const openNewCase = (): void => {
    nav("/ui/cases/new" + (moduleId ? "?module=" + encodeURIComponent(moduleId) : ""));
  };

  // load 依赖 [pid, inRecycled, current, pageSize]，**绝不把 rows 放进去**：load 自己
  // setRows(新数组)——写者进自己的依赖就是「响应→新 rows→load 换身份→effect 重跑→再请求」
  // 的无限回路（reports.tsx 步3b 刚为这个付过学费，fetch 桩深拷 + 挂载恰好一条请求的绊线
  // 在 uiCases.test.tsx 头一条用例上兜它）。load 也从不写 current/pageSize/inRecycled。
  /** D396：列表条件的唯一组装点——load 与「选择所有数据」的翻页拉取共用。 */
  const buildListQuery = useCallback((sizeArg: number, currentArg: number) => ({
    project_id: pid, size: sizeArg, current: currentArg,
    ...(inRecycled ? { recycled: true } : {}),
    ...(isFilterEmpty(advFilter) ? {} : { filter: JSON.stringify(advFilter) }),
    // 模块轴只对正常视图有意义（回收站行按 r.status 逐行判，模块归属不是回收视图的筛子）；
    // 未分类与 module_id 互斥，后端 elif 只认第一个，请求里也只发一个。
    ...(!inRecycled && unfiled ? { unfiled_only: true } : {}),
    ...(!inRecycled && !unfiled && moduleId ? { module_id: moduleId } : {}),
  }), [pid, inRecycled, advFilter, unfiled, moduleId]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      // 请求永不带 cursor：current+cursor 同传后端直接 400，一页两把尺子正是被禁的那件事
      const q = buildListQuery(pageSize, current);
      // 树与列表同一把 Promise.all（元素页先例）：树失败时列表也别装作没事——
      // 两边共用同一个 loadError，ModuleTree 的「没取到」才有正确的话可说。
      const [t, r] = await Promise.all([uiApi.moduleTree(pid, true), uiApi.listCases(q)]);
      setTree(t.tree.map(toModNodeKeep));
      setRecycledTree(t.recycled.map(toModNodeKeep));
      // 页码模式是替换语义：第 3 页的行就只画第 3 页的，别页的行必须下桌。
      setRows(r.items);
      // total 只从响应来，永不由 rows.length 客户端现攒（页内行数不是总数）。
      // 缺键（后端尚未上页码模式的游标式响应）→ null → ListPager 整块不渲染。
      setTotal(r.total ?? null);
      // D180：视图模板只在这一行（成功路径）追平点击——行与模板同一批提交；失败不碰。
      setShownRecycled(inRecycled);
    } catch (e) {
      // D47-b 步5a：页码模式下失败**清行清 total**——旧「失败不清行」的口径随游标世界一起
      // 退役（这是有意分歧，不是回归）：陈旧行 + 新 current 同屏就是「我在第几页」的两把
      // 尺子，与后端禁 cursor+current 同罪（接口页步4b 已为此改过一次，理由在 api.tsx catch）。
      // 故障仍摊开说（loadError Alert + 空态改口），只是不再拿上一批行冒充当前页。
      // D180 不变量一条不丢：shownRecycled 失败不翻——清行后屏上无行、无回收列、无「回收站视图」字样。
      setRows([]);
      setTotal(null);
      setLoadError(e instanceof ApiErr ? e.message : "用例列表加载失败");
    } finally { setLoading(false); }
  }, [buildListQuery, pid, inRecycled, current, pageSize]);
  useEffect(() => { void load(); }, [load]);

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
          const page = await uiApi.listCases(buildListQuery(200, cur));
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
      await load();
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
      await load();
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
      await load();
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
      await load();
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
      await load();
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
      await load();
    } catch { /* toast（404 整批不动等由 client 弹原话） */ }
    finally { setMoving(false); }
  }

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
      await load();
    } catch { /* name_mismatch/not_recycled 等保持弹窗打开重试（toast 已弹） */ }
    finally { setPurging(false); }
  }

  return (
    /* D303：主从两栏（口径同 api.tsx / uiElements.tsx）——左模块树、右列表，
       两栏各一张吃满列高的面板卡，共用上下两条边。此前是单栏满宽表，
       模块归属只能靠「高级搜索」里的 module_id 字段猜，MS 页面的左树在这里落地。 */
    <div className="tp-fill">
      <Row gutter={0} wrap={false}
        style={{ flex: "1 1 auto", minHeight: 0, gap: "var(--tp-metric-col-gap)" }}>
        <Col flex="288px" className="tp-fill-side">
          <Card size="small">
            <ModuleTree
              projectId={pid} tree={tree} recycled={recycledTree}
              inRecycled={inRecycled} onToggleRecycled={() => toggleRecycled()}
              selected={moduleId}
              onSelect={(id) => patchFilters({ moduleId: id, unfiled: false })}
              onChanged={() => void load()}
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
        </Col>
        {/* flex 基准必须是 0（不用 auto）：否则表格 max-content 会撑破行宽、整块折行。 */}
        <Col flex="1 1 0" className="tp-fill-body tp-fill-side" style={{ minWidth: 0 }}>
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
      {/* D273 批量条（api.tsx 的 D251/D252 同口径）：选中才出现；正常视图 [批量回收]，
          回收站 [批量恢复]——彻底删除仍要求逐字确认名称，不做批量。
          2026-12-03 换成共享 BulkBar：计数/清空/排序位由组件给，页面只管动作与文案口径
          （「已选 N 项」「已全选当前筛选下 N 项」逐字保留，D396 的全选语义在这两句里）。 */}
      {/* D307：批量条按能力显示——「移动到模块」挂 ui:case:update（不是 delete），
          所以没有删除位的成员也配看见这条（旧条件 canDelete 会把他能做的事一并藏掉）。 */}
      {(canDelete || canUpdate) && !inRecycled && selected.length > 0 && (
        <BulkBar testId="ui-case-batch-bar" count={selected.length} scope={selAll ? "all" : "page"}
          pageLabel={<>已选 {selected.length} 项</>}
          allLabel={<>已全选当前筛选下 {selected.length} 项</>}
          onClear={clearSel}
          actions={(<>
            {canUpdate && (
              <Button size="small" data-testid="ui-case-batch-move"
                onClick={() => { setMoveTarget("__unfiled__"); setMoveOpen(true); }}>移动到模块</Button>
            )}
            {canDelete && (
              <Button size="small" danger data-testid="ui-case-batch-delete"
                loading={batchRemoving} onClick={batchRemove}>批量回收</Button>
            )}
            <Button size="small" data-testid="ui-case-clear-selection" onClick={clearSel}>取消选择</Button>
          </>)} />
      )}
      {canUpdate && inRecycled && selected.length > 0 && (
        <BulkBar testId="ui-case-batch-bar" count={selected.length} scope={selAll ? "all" : "page"}
          pageLabel={<>已选 {selected.length} 项</>}
          allLabel={<>已全选当前筛选下 {selected.length} 项</>}
          onClear={clearSel}
          actions={(<>
            <Button size="small" type="primary" icon={<ReloadOutlined />} data-testid="ui-case-batch-restore"
              loading={batchRestoring} onClick={batchRestore}>批量恢复</Button>
            <Button size="small" data-testid="ui-case-clear-selection" onClick={clearSel}>取消选择</Button>
          </>)} />
      )}
      {/* 刻意不给 ×：脚注（:251）与空态都读 loadError，关掉这条会把「用例没取到」
          擦成「还没有 UI 用例」——一条能消证的错误提示，比没有提示更会骗人。 */}
      {loadError && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="ui-case-load-error"
          message="用例列表加载失败" description={loadError} />
      )}
      </>)}>
      <AdminTable<Row> rowKey="id" loading={loading} dataSource={rows}
        pagination={false}
        rowSelection={(!inRecycled && canDelete) || (inRecycled && canUpdate) ? {
          selectedRowKeys: selected,
          // D396：手动勾/取消 = 退出「所有数据」模式
          onChange: (keys) => { selAllRef.current = false; setSelAll(false); setSelected(keys.map(String)); },
          preserveSelectedRowKeys: false,
          columnWidth: 64,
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
            action={<Button size="small" onClick={() => void load()}>重试</Button>} />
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
                onClick={() => { setAdvFilter(emptyFilter()); patchFilters({ moduleId: null, unfiled: false }); }}>
                清除筛选
              </Button>
            ) : canCreate ? (
              <Button type="primary" icon={<PlusOutlined />} data-testid="ui-case-new-empty" onClick={openNewCase}>
                新建用例
              </Button>
            ) : undefined} />
        ) }}
        columns={applyColumnPrefs([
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
            { title: "删除人", key: "delby", width: 96, render: (_: unknown, r: Row) => (
              // 非回收行不画（混合/陈旧数据里画了就是说谎）；查不到人落「—」，不拿 user id 冒充人名
              r.status === "recycled"
                ? <span data-testid="ui-case-recycled-by">{r.updated_by_name ?? "—"}</span>
                : <span>—</span>) },
            { title: "删除时间", key: "delat", width: 150, render: (_: unknown, r: Row) => (
              // 换算走 shared/timefmt（§3.4-6），同元素页；非回收行不画（同删除人列）
              r.status === "recycled" ? (
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="ui-case-recycled-at">
                  {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
                </Typography.Text>) : <span>—</span>) },
          ] : []),
          { title: "优先级", key: "priority", dataIndex: "priority", width: 80, render: (v: string) => (
            <Tag color={PRIO_COLOR[v] ?? "default"}>{v}</Tag>) },
          { title: "启用", key: "enabled", dataIndex: "enabled", width: 78, render: (v: boolean, r) => (
            // D308：有 update 位就直切（MS 同列手感）；没有就只读标签——不是禁用态开关
            canUpdate ? (
              <Switch size="small" checked={v} data-testid={"ui-case-enabled-" + r.id}
                onChange={(next) => void toggleEnabled(r.id, next)} />
            ) : (
              <StatusDot tone={v ? "ok" : "muted"}>{v ? "启用" : "停用"}</StatusDot>
            )) },
          { title: "最近结果", key: "last", width: 110, render: (_, r) => {
            if (!r.last_run_status) return <Typography.Text type="secondary">未运行</Typography.Text>;
            const m = STATUSES[r.last_run_status] ?? null;
            return <StatusDot tone={toneOfTagColor(m?.color)}>
              {m?.label ?? r.last_run_status}</StatusDot>;
          } },
          { title: "负责人", key: "owner", width: 110, defaultHidden: true, render: (_, r) => (
            <span>{ownerLabel(r.owner_id, members)}</span>) },
          { title: "更新时间", key: "upd", width: 150, defaultHidden: true, render: (_, r) => (
            <Typography.Text type="secondary" className="tp-text-sm">
              {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
            </Typography.Text>) },
          // 行操作合并（2026-12-03 交互规范 §3）：一个主操作 + ⋯，危险项只在菜单里。
          // 回收行不给主操作：ui_case_get 对已回收用例回 404（case_services.py:211-212），
          // 主操作位宁空不摆死链（与名称列在回收行降级成纯文本同一把尺子）。
          // 权限位分工不动（:40-43）：恢复挂 update、删除/彻底删除挂 delete；
          // 按钮逐行认 r.status（D180）——在途/失败时视图标记会与行脱节。
          { title: "", key: "ops", width: 96, fixed: "right", render: (_, r) => (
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
                // 单项目录不带分隔线（菜单顶部一条空线，api.tsx 同款处理）。
                ...(canDelete ? [{ key: "del", label: "删除", danger: true, testId: "ui-case-del",
                  onClick: () => removeOne(r) }] : []),
              ]} />
          ) },
        ], colPref)}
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
        </Col>
      </Row>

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
    </div>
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
