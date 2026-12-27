// 评审详情（D194）：通过率/状态 + 用例表 + 单条/批量结论 + 评审人 + 历史 + 重审。
// 状态/通过率只从后端读（读时聚合），页面不重算。
// 1.6 流程化：开始评审 / 关注 / 评审人结果分布——分布与合计都出自 review_distribution
// 一个端点（与列表同一份 _summary），页面自己不加总任何一个数。
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Alert, Button, Card, Drawer, Input, Progress, Segmented, Select, Space, Table, Tag, Typography, message, Modal, Tooltip } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ArrowLeftOutlined, ReloadOutlined, StarOutlined } from "../ui/icons";
import ProjectGate from "../layout/ProjectGate";
import DetailPage from "../ui/DetailPage";
import { MasterDetailRow } from "../ui/MasterDetail";
import ModuleTree, { type ModNode } from "../api/ModuleTree";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get } from "../api/client";
import { functionalApi, type CaseRow, type FunctionalModuleNode, type MinderCase } from "../api/functional";
import {
  ACTION_LABEL, RESULT_META, REVIEW_STATUS_META, REVIEW_STAGE_META, REVIEW_STAGE_OPTIONS, reviewApi,
  type ReviewCaseRow, type ReviewDistribution, type ReviewMinderCase, type ReviewMinderNode, type ReviewMinderTree,
  type ReviewModuleNode, type ReviewReport, type ReviewResultRow, type ReviewRow,
} from "../api/review";
import { useAppEnabled } from "../shared/projectApps";
import CaseMindmap from "../api/CaseMindmap";
import { fmtTime } from "../shared/timefmt";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { applyColumnPrefs, columnsScrollX, type ColumnChoice } from "../shared/listFilters";
import { ColumnSettingsPopover, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { ListPager } from "../shared/listPagination";
import SelectScopeTitle from "../ui/SelectScopeTitle";
import { SELECT_COL_WIDTH_SCOPE } from "../ui/useRowSelect";
import RowActions from "../ui/RowActions";
import { BatchMenuProvider, type BatchMenuSpec } from "../ui/batchMenu";
import EmptyState from "../ui/EmptyState";
import { MAX_SELECT_ALL, fetchAllIds } from "../shared/selectAll";
import ModalShell from "../ui/ModalShell";
import { SkeletonDetail } from "../ui/Skeleton";
// F-6：单条结论改走评审工作台（左看用例、右下结论、可连续评）。小弹窗留给出
// 批量结论（批量没有「这一条的用例内容」可看，队列也不成立），所以两个都在。
import ReviewWorkbench from "./caseReview/ReviewWorkbench";
import ReviewCaseComments from "../ui/ReviewCaseComments";
import { CreateReviewModal } from "./caseReviews";

type MemberRow = { user_id: string; account: string | null; name: string | null };
type Action = "suggestion" | "pass" | "fail";
type SortBy = "sort" | "num" | "name" | "updated_at" | "result";
// D880：本页主表直接渲染 antd Table（不走 AdminTable），列对象自己带 defaultHidden；
// applyColumnPrefs 读的就是列对象上的这个标记，所以 choices 与列数组两处都要标。
type ReviewCaseCol = ColumnsType<ReviewCaseRow>[number] & { defaultHidden?: boolean };

// D880：评审详情主表按 MS 线上（#/track/review/view/<id>）补齐只读列。
// MS 1440 实测 th 宽：ID 80 / 用例名称 120 / 用例等级 120 / 标签 180 / 所属模块 120 /
// 所属项目 120 / 评审人 120 / 评审结果 140 / 更新时间 120 / 责任人 120 / 创建时间 120 /
// 操作 150（本仓 ops 列固定 96，受 product.contract 的 ≤120 门约束）。
// 首屏 ≤8 列是 AGENTS §6 硬尺：勾选 + 操作已占 2 格，默认只放 6 个数据列（原页的
// 用例/评审人/结论/更新时间 + ID/用例等级），其余 5 列默认收起、可在「列设置」里勾回。
const REVIEW_CASE_COL_CHOICES: ColumnChoice[] = [
  { key: "num", label: "ID" },
  { key: "name", label: "用例名称" },
  { key: "priority", label: "用例等级" },
  { key: "tags", label: "标签", defaultHidden: true },
  { key: "module", label: "所属模块", defaultHidden: true },
  { key: "project", label: "所属项目", defaultHidden: true },
  { key: "reviewers", label: "评审人" },
  { key: "result", label: "评审结果" },
  { key: "upd", label: "更新时间" },
  { key: "owner", label: "责任人", defaultHidden: true },
  { key: "created", label: "创建时间", defaultHidden: true },
];
// 用例名称列没有 width（吃掉盈余），这个下限只用于 columnsScrollX 现算表宽——
// 同 functionalCases 的 FC_NAME_FLOOR(180)：本仓 13px 字号下长中文名不至于被压到折行。
const REVIEW_CASE_NAME_FLOOR = 180;

function flattenFunctionalModules(nodes: FunctionalModuleNode[], depth = 0): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  for (const n of nodes) {
    out.push({ value: n.id, label: "　".repeat(depth) + n.name });
    out.push(...flattenFunctionalModules(n.children ?? [], depth + 1));
  }
  return out;
}

// D1060：评审详情的左树用「本评审作用域树」而不是项目全量功能模块树——
// review_minder_tree 只回本评审挂进来的模块子树 + unfiled_cases（游离用例），
// 节点 case_count 是该模块**直属**的评审用例数；未分类计数取 unfiled_cases.length。
// 全量功能模块树在演示项目里为空（模块树未建），用它左树只剩一个根，看不出评审范围。
function toReviewModNodes(nodes: ReviewMinderNode[]): ModNode[] {
  return nodes.map((n) => ({
    id: n.id, parent_id: n.parent_id ?? null, name: n.name, sort: n.sort ?? 0,
    status: "active", count: n.case_count, case_count: n.case_count,
    children: toReviewModNodes(n.children ?? []),
  }));
}

function SubmitModal({ open, title, busy, onClose, onSubmit }: {
  open: boolean;
  title: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: (action: Action, comment: string) => Promise<void>;
}) {
  const [action, setAction] = useState<Action>("pass");
  const [comment, setComment] = useState("");
  useEffect(() => { if (open) { setAction("pass"); setComment(""); } }, [open]);
  return (
    <ModalShell open={open} onCancel={onClose} centered size="sm" title={title}
      okText="提交" cancelText="取消" okButtonProps={{ loading: busy, "data-testid": "review-submit-ok" }}
      onOk={() => {
        if (action === "fail" && !comment.trim()) { message.warning("不通过必须填写意见"); return; }
        void onSubmit(action, comment.trim());
      }}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <Select data-testid="review-submit-action" value={action} style={{ width: 160 }}
          onChange={(v) => setAction(v as Action)}
          options={[
            { value: "pass", label: "通过" },
            { value: "fail", label: "不通过" },
            { value: "suggestion", label: "建议（不结论）" },
          ]} />
        <Input.TextArea data-testid="review-submit-comment" rows={4} value={comment}
          placeholder={action === "fail" ? "不通过必须填写意见" : "评审意见（可选）"}
          onChange={(e) => setComment(e.target.value)} />
      </Space>
    </ModalShell>
  );
}

function Detail({ id }: { id: string }) {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canUpdate = can(perms, "review:review:update");
  const canSubmit = can(perms, "review:result:create");
  // D675：评论写位（review:review:comment）。评论入口按这一位渲染——缺位就不渲染，
  // 不在行内摆点不动的假门（§11 权限口径）。读面由页面已隐含：能进这页即有读位。
  const canComment = can(perms, "review:review:comment");

  // D342：评审脑图（作用域树）——受项目开关 minder.enable 管；只画本评审挂进的功能用例
  // 与用到的模块子树，树上只批评审结论（走 submit / reReview，不新开结构写端点）。
  const minderOn = useAppEnabled(pid, "minder.enable");
  const [minder, setMinder] = useState<ReviewMinderTree | null>(null);
  const [minderError, setMinderError] = useState<string | null>(null);
  const [view, setView] = useState<"list" | "mind">("list");
  const showMind = minderOn && view === "mind";
  // D1060：真浏览器实测：≤1200 左树常驻 288 会把表体挤到 526 以下（同 functionalCases D711），
  // 故窄档收成 Drawer 入口；≥1280 常驻左树。阈值与 useNarrowColumns 同源。
  const narrow = useNarrowLayout();
  const [treeDrawerOpen, setTreeDrawerOpen] = useState(false);

  // 1.6：详情改走 review_distribution 一枪取回——合计（status/pass_rate/…）+ 关注态 +
  // 评审人分布同源同帧。列表页每行的合计来自同一个 _summary，这里永远不再自己算。
  const [review, setReview] = useState<ReviewDistribution | null>(null);
  const [rows, setRows] = useState<ReviewCaseRow[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  // D1140：顶栏评审切换下拉的候选清单与它自己的加载/失败态。清单是异步来的；
  // 当前评审另由 options 兜底合入，不靠这份清单画当前值。
  const [reviewList, setReviewList] = useState<ReviewRow[]>([]);
  const [reviewListLoading, setReviewListLoading] = useState(false);
  const [reviewListFailed, setReviewListFailed] = useState(false);
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState<number | null>(null);
  const [resultFilter, setResultFilter] = useState<string | undefined>();
  const [todoOnly, setTodoOnly] = useState(false);
  // 0125：评审用例列表的关键词 / 模块树 / 排序（后端 review_case_list 已支持）
  const [kwDraft, setKwDraft] = useState("");
  const [keyword, setKeyword] = useState("");
  const [moduleFilter, setModuleFilter] = useState<string | undefined>();
  const [moduleTree, setModuleTree] = useState<FunctionalModuleNode[]>([]);
  const [sortBy, setSortBy] = useState<SortBy>("sort");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("asc");
  // 0125：编辑评审 / 阶段流转 / 评审报告 / 批量取消关联
  const [editOpen, setEditOpen] = useState(false);
  const [editModules, setEditModules] = useState<ReviewModuleNode[]>([]);
  const [stageBusy, setStageBusy] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [report, setReport] = useState<ReviewReport | null>(null);
  const [reportErr, setReportErr] = useState<string | null>(null);
  const [reportBusy, setReportBusy] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  // D880：列设置偏好（localStorage 键 tp.listCols.case_review_detail）。
  const [colPref, setColPref] = useColumnPrefs("case_review_detail",
    REVIEW_CASE_COL_CHOICES.map((c) => c.key));
  // D880：真浏览器实测 1024 展开态表体 cw=798，桌面默认列集（含名称地板 180）944 ⇒ 溢 40；
  // 收「更新时间」150 后 824，仍差 26 ⇒ ≤1200 再收「用例等级」120 ⇒ 704。同性能/UI 用例页的窄档先例。
  // D1061：这段只按视口断点，1280 展开（表卡内宽 750）仍装不下 704+120；改按容器实宽再收，见下。
  const narrowCaseCols = useNarrowColumns("(max-width: 1200px)");
  // D1061：视口断点量不到「右列这张表卡有多宽」：同为 1440 视口，侧栏展开 910、收起 1016，
  // 相差 106（真浏览器 sweep，web/.tmp/r5-review-detail-sweep.mjs）。1280 展开只有 750，
  // 沿用 1200 断点会按 8 列 974 画而溢 224。故给表卡内宽挂 ResizeObserver，按实测宽收列。
  // jsdom 量不到（clientWidth=0、无 ResizeObserver）→ null，回退上面的 matchMedia 列集，
  // 既有宽档 8 列断言不变。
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
  // D398：表头「选择所有数据 / 选择可见数据」（与场景页 D291 同口径）。
  const [selAll, setSelAll] = useState(false);
  const [selAllBusy, setSelAllBusy] = useState(false);
  const selAllRef = useRef(false);
  const selAllSigRef = useRef("");
  const [busy, setBusy] = useState(false);

  const [submitTarget, setSubmitTarget] = useState<ReviewCaseRow | null>(null);
  // F-6 评审工作台。start 必须在**打开那一刻**算定并冻结（存在 state 里而不是每次渲染
  // 现算）：弹窗开着时 rows 会因回执更新，届时「第一条 pending」可能变成 0，
  // 现算就把评审人从第 7 条拽回第 1 条。
  const [workbench, setWorkbench] = useState<{ start: number } | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  // 1.6 批量不通过：专用意见弹窗（fail 无意见后端 422，弹窗先立门）
  const [batchFailOpen, setBatchFailOpen] = useState(false);
  const [batchFailComment, setBatchFailComment] = useState("");
  const [assocOpen, setAssocOpen] = useState(false);
  const [reviewerOpen, setReviewerOpen] = useState(false);
  const [history, setHistory] = useState<{ caseId: string; name: string; rows: ReviewResultRow[] } | null>(null);
  // D675：评审用例评论弹窗。存整行是为了拿 case_id（喂组件）与 case_name（弹窗标题）。
  const [commentsRow, setCommentsRow] = useState<ReviewCaseRow | null>(null);
  const [candidates, setCandidates] = useState<CaseRow[]>([]);
  const [assocIds, setAssocIds] = useState<string[]>([]);
  const [reviewerIds, setReviewerIds] = useState<string[]>([]);
  const [reviewerMode, setReviewerMode] = useState<"replace" | "append">("replace");

  /** D398：列表条件的唯一组装点——load 与「选择所有数据」的翻页拉取共用。 */
  const buildListQuery = useCallback((sizeArg: number, currentArg: number) => ({
    project_id: pid, review_id: id, result: resultFilter,
    todo_only: todoOnly || undefined,
    keyword: keyword || undefined,
    module_id: moduleFilter && moduleFilter !== "__unfiled__" ? moduleFilter : undefined,
    unfiled_only: moduleFilter === "__unfiled__" ? true : undefined,
    sort_by: sortBy, sort_order: sortOrder,
    current: currentArg, size: sizeArg,
  }), [pid, id, resultFilter, todoOnly, keyword, moduleFilter, sortBy, sortOrder]);
  /** 筛选指纹：全选只对「按下全选时的那套条件」负责；筛选变化即退出。 */
  const filterSig = JSON.stringify([pid, id, resultFilter, todoOnly, keyword, moduleFilter, sortBy, sortOrder]);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    // D398：换筛选 = 换集合，退出全选模式并清空；同筛选下翻页保留跨页全量。
    if (selAllRef.current && selAllSigRef.current !== filterSig) {
      selAllRef.current = false;
      setSelAll(false);
      setSelected([]);
    }
    try {
      const [d, cs] = await Promise.all([reviewApi.distribution(pid, id), reviewApi.cases(buildListQuery(pageSize, current))]);
      setReview(d); setRows(cs.items); setTotal(cs.total);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "评审详情加载失败");
    } finally { setLoading(false); }
  }, [buildListQuery, filterSig, pid, id, current, pageSize]);
  useEffect(() => { void load(); }, [load]);

  // D1140：对齐 MS 评审详情顶栏的 [评审] + SelectMenu（filterable）。同一项目下取第一页
  // 200 条（本仓「下拉取全量」的既有口径就是 size: 200，见 D1076 planDetail）。清单失败
  // 不 toast（silent），由下拉尾部自报。当前评审永远合入 options，不拿 id 冒充名字。
  useEffect(() => {
    let dead = false;
    setReviewListLoading(true); setReviewListFailed(false);
    reviewApi.list({ project_id: pid, current: 1, size: 200 }, { silent: true })
      .then((r) => { if (!dead) setReviewList(r.items); })
      .catch(() => { if (!dead) { setReviewList([]); setReviewListFailed(true); } })
      .finally(() => { if (!dead) setReviewListLoading(false); });
    return () => { dead = true; };
  }, [pid]);

  // ── D398：表头全选范围（复刻 MS「选择所有数据 / 选择可见数据」）───────────────
  /** 只选当前页（MS 的「选择可见数据」） */
  function pickVisible(on: boolean): void {
    selAllRef.current = false;
    setSelAll(false);
    setSelected(on ? rows.map((r) => r.case_id) : []);
  }
  async function selectAllData(): Promise<void> {
    setSelAllBusy(true);
    try {
      const { ids, truncated } = await fetchAllIds(
        async (cur) => {
          const page = await reviewApi.cases(buildListQuery(200, cur));
          return { items: page.items, total: page.total ?? null };
        },
        (r) => r.case_id,
      );
      selAllRef.current = true;
      selAllSigRef.current = filterSig;
      setSelAll(true);
      setSelected(ids);
      if (truncated) message.warning("一次最多全选 " + MAX_SELECT_ALL + " 条，请先用筛选缩小范围");
      else message.success("已选择当前筛选下的 " + ids.length + " 条用例");
    } catch {
      message.error("全选失败：没有取完当前筛选下的用例，请重试");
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

  useEffect(() => {
    void (async () => {
      try {
        const r = await get<{ items: MemberRow[] }>("/projects/" + encodeURIComponent(pid) + "/members",
          { silent: true });
        setMembers(r.items);
      } catch { setMembers([]); }
    })();
  }, [pid]);

  /** F-6：这一行的「评审」点不点得动 = 有没有结论写位 **且** 分派给我/我是管理员/还没分派。
   *  行入口与页头「逐条评审」共用这一个谓词（两份判断 = 两个真相，页头会摆出行里点不动的钮）。
   *  逐字沿用原列内联写法，只是把它从 render 里提出来。 */
  function canReviewRow(r: ReviewCaseRow): boolean {
    return canSubmit && (r.reviewers.length === 0 || user?.is_system_admin
      || r.reviewers.some((x) => x.user_id === user?.id));
  }

  /** F-6 打开工作台：start 在这里算定。传 row = 停在这一条（行入口）；不传 = 第一条 pending
   *  且没有 pending 时停在第一条（页头「逐条评审」——全评完再点也要看得见结论，不是没反应）。 */
  function openWorkbench(row?: ReviewCaseRow): void {
    const at = row ? rows.findIndex((x) => x.case_id === row.case_id) : -1;
    const firstPending = rows.findIndex((x) => x.result === "pending");
    setWorkbench({ start: at >= 0 ? at : Math.max(0, firstPending) });
  }

  async function submitOne(target: ReviewCaseRow, action: Action, comment: string): Promise<void> {
    setBusy(true);
    try {
      await reviewApi.submit(pid, id, target.case_id, action, comment || undefined);
      message.success("结论已提交");
      setSubmitTarget(null);
      await load();
    } catch { /* toast */ } finally { setBusy(false); }
  }

  async function submitBatch(action: Action, comment: string): Promise<void> {
    setBusy(true);
    try {
      const out = await reviewApi.batchSubmit(pid, id, selected, action, comment || undefined);
      message.success("已提交 " + out.affected + " 条" + (out.skipped.length ? "，跳过 " + out.skipped.length + " 条" : ""));
      setBatchOpen(false); setBatchFailOpen(false); clearSel();
      await load();
    } catch { /* toast */ } finally { setBusy(false); }
  }

  async function reReview(row: ReviewCaseRow): Promise<void> {
    try {
      await reviewApi.reReview(pid, id, row.case_id);
      message.success("已重新提审");
      await load();
    } catch { /* toast */ }
  }

  /** 1.6 开始评审：幂等写面，回执就是详情（服务端现查），不本地乐观翻转 started。
   *  回执形状是详情（ReviewOut + 关注态），没有分布字段——开始这个动作不改任何结论，
   *  分布原样保留，合计/关注态/状态徽章用回执刷新。 */
  async function startReview(): Promise<void> {
    setBusy(true);
    try {
      const d = await reviewApi.start(pid, id);
      setReview((prev) => (prev ? { ...prev, ...d } : prev));
      message.success("评审已开始");
    } catch { /* toast */ } finally { setBusy(false); }
  }

  /** 1.6 关注：与列表页星标同口径（服务端回执为准，不乐观翻转）。 */
  async function toggleFollow(): Promise<void> {
    if (!review) return;
    setBusy(true);
    try {
      const out = review.followed ? await reviewApi.unfollow(pid, id) : await reviewApi.follow(pid, id);
      setReview({ ...review, followed: out.following, follower_count: out.follower_count });
    } catch { /* toast */ } finally { setBusy(false); }
  }

  async function removeRow(row: ReviewCaseRow): Promise<void> {
    Modal.confirm({
      centered: true, title: "从评审移除「" + (row.case_name ?? row.case_id) + "」？",
      content: "该用例在此评审里的结论历史会一起删除。",
      okText: "移除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        await reviewApi.disassociate(pid, id, row.case_id);
        message.success("已移除");
        await load();
      },
    });
  }

  async function openHistory(row: ReviewCaseRow): Promise<void> {
    try {
      const r = await reviewApi.history(pid, id, row.case_id);
      setHistory({ caseId: row.case_id, name: row.case_name ?? row.case_id, rows: r.items });
    } catch { /* toast */ }
  }

  async function openAssoc(): Promise<void> {
    setAssocIds([]);
    setAssocOpen(true);
    try {
      const r = await functionalApi.listCases({ project_id: pid, current: 1, size: 200 });
      setCandidates(r.items.filter((c) => !c.recycled));
    } catch { setCandidates([]); }
  }

  async function submitAssoc(): Promise<void> {
    if (assocIds.length === 0) return;
    setBusy(true);
    try {
      const out = await reviewApi.associate(pid, id, assocIds);
      message.success("已关联 " + out.created + " 条" + (out.skipped ? "，跳过 " + out.skipped + " 条" : ""));
      setAssocOpen(false); await load();
    } catch { /* toast */ } finally { setBusy(false); }
  }

  async function submitReviewers(): Promise<void> {
    if (selected.length === 0 || reviewerIds.length === 0) return;
    setBusy(true);
    try {
      await reviewApi.setReviewers(pid, id, selected, reviewerIds, reviewerMode);
      message.success("评审人已更新");
      setReviewerOpen(false); await load();
    } catch { /* toast */ } finally { setBusy(false); }
  }

  /** 0125：打开编辑评审前才拉评审模块树（不在挂载时多发请求）。 */
  async function openEdit(): Promise<void> {
    setEditOpen(true);
    try {
      const t = await reviewApi.tree(pid);
      setEditModules(t.tree);
    } catch { setEditModules([]); }
  }

  async function changeStage(next: string): Promise<void> {
    setStageBusy(true);
    try {
      const out = await reviewApi.setStage(pid, id, next);
      setReview((prev) => (prev ? { ...prev, ...out } : prev));
      message.success("评审阶段已更新");
      await load();
    } catch { /* toast */ } finally { setStageBusy(false); }
  }

  async function openReport(): Promise<void> {
    setReportOpen(true);
    setReportBusy(true); setReportErr(null);
    try { setReport(await reviewApi.report(pid, id)); }
    catch (e) { setReport(null); setReportErr(e instanceof ApiErr ? e.message : "评审报告没取到，请重试"); }
    finally { setReportBusy(false); }
  }

  async function loadModuleTree(): Promise<void> {
    try {
      const t = await functionalApi.tree(pid);
      setModuleTree(t.tree);
    } catch { setModuleTree([]); }
  }

  function batchUnlink(): void {
    if (selected.length === 0) return;
    Modal.confirm({
      centered: true,
      title: "从评审移除选中的 " + selected.length + " 条用例？",
      content: "这些用例在此评审里的评审人、结论历史与评论会一起删除。",
      okText: "取消关联", cancelText: "取消",
      okButtonProps: { danger: true, "data-testid": "review-batch-unlink-ok" },
      onOk: async () => {
        await reviewApi.batchDisassociate(pid, id, selected);
        message.success("已取消关联 " + selected.length + " 条用例");
        clearSel();
        await load();
      },
    });
  }

  // D1060：左树（作用域树）与脑图共用同一份 reviewMinder 投影。此前只有 minderOn 才拉，
  // 演示项目 minder.enable=false → 左树没数据。现在无条件拉：树恒用这份；脑图视图仍只由
  // minderOn 管（showMind）。失败时 error 只喂给脑图 Alert，左树不传 loadError（不借脑图错报树死）。
  useEffect(() => {
    let dead = false;
    reviewApi.reviewMinder(pid, id).then(
      (t) => { if (!dead) { setMinder(t); setMinderError(null); } },
      (e: unknown) => { if (!dead) { setMinder(null); setMinderError(e instanceof ApiErr ? e.message : "评审脑图没取到"); } },
    );
    return () => { dead = true; };
  }, [pid, id, minderOn, loading]);

  /** 树上批一条评审结论（case_id 定位）：复用既有的单条评审弹窗（submit 端点，不新开结构写）。 */
  function markReviewCase(raw: MinderCase): void {
    const c = raw as ReviewMinderCase;
    setSubmitTarget({ id: c.id, case_id: c.id, review_id: id, case_name: c.name, case_exists: c.name !== "",
      result: c.result, re_review: c.re_review, reviewers: [], updated_at: null } as ReviewCaseRow);
  }
  function reviewCaseBadge(raw: MinderCase): ReactNode {
    const c = raw as ReviewMinderCase;
    const m = RESULT_META[c.result] ?? { label: c.result, color: "default" };
    return (
      <Space size={4} data-testid={"review-minder-badge-" + c.id}>
        <Tag color={m.color}>{m.label}</Tag>
        {c.re_review && <Tag color="warning">重审</Tag>}
      </Space>
    );
  }

  if (loading && !review) return <SkeletonDetail rows={4} />;
  if (err || !review) {
    return <Alert type="error" showIcon data-testid="review-detail-load-error"
      message="评审详情没取到" description={err ?? "评审不存在"} />;
  }
  const sm = REVIEW_STATUS_META[review.status] ?? { label: review.status, color: "default" };
  const stageCode = review.stage || (review.status === "completed" ? "completed"
    : review.status === "in_review" ? "underway" : "prepare");
  const stageMeta = REVIEW_STAGE_META[stageCode] ?? { label: stageCode, color: "default" };
  const listFiltered = resultFilter !== undefined || todoOnly || Boolean(keyword)
    || Boolean(moduleFilter);

  // 批量入口（2026-12-11 业主口径）：不再插一条横条，收进行首竖排 ⋮ 的小弹窗。
  // 脑图视图没有行菜单，所以只在列表视图挂（与原来「批量条只在 !showMind 出现」同口径）。
  const reviewDetailBatchMenu: BatchMenuSpec | null =
    showMind || selected.length === 0 || !(canSubmit || canUpdate) ? null : {
      count: selected.length,
      scope: selAll ? "all" : "page",
      busy,
      onClear: clearSel,
      testId: "review-detail-batch-bar",
      actions: [
        ...(canSubmit ? [
          {
            key: "submit", label: `批量评审（${selected.length}）`, testId: "review-batch-submit",
            onClick: () => setBatchOpen(true),
          },
          // 1.6 快捷批量结论：通过不欠意见所以一键直提；不通过永远欠一条意见，
          // 所以只弹意见框（后端对 fail 无意见 422，前端先把门立起来）。
          { key: "pass", label: "批量通过", testId: "review-batch-pass",
            onClick: () => void submitBatch("pass", "") },
          { key: "fail", label: "批量不通过", danger: true as const, testId: "review-batch-fail",
            onClick: () => { setBatchFailComment(""); setBatchFailOpen(true); } },
        ] : []),
        ...(canUpdate ? [
          {
            key: "reviewers", label: "批量改评审人", testId: "review-batch-reviewers",
            onClick: () => { setReviewerIds([]); setReviewerMode("replace"); setReviewerOpen(true); },
          },
          {
            key: "rereview", label: "批量重审", testId: "review-batch-rereview",
            onClick: async () => {
              try {
                await reviewApi.batchReReview(pid, id, selected);
                message.success("已重新提审");
                clearSel(); await load();
              } catch { /* toast */ }
            },
          },
          {
            key: "unlink", label: "批量取消关联", danger: true as const,
            separatorBefore: true, testId: "review-batch-unlink",
            onClick: () => batchUnlink(),
          },
        ] : []),
      ],
    };

  // D880：主表列（MS 线上顺序：ID → 用例名称 → 用例等级 → 标签 → 所属模块 → 所属项目 →
  // 评审人 → 评审结果 → 更新时间 → 责任人 → 创建时间 → 操作）。
  // 只读列的值都来自 review_case_list 的只读回执（_case_extras），缺字段一律画「—」。
  const reviewCaseCols: ReviewCaseCol[] = [
    { title: "ID", key: "num", width: 80,
      render: (_, r) => r.num != null ? r.num : "—" },
    { title: "用例名称", key: "name", render: (_, r) => (
      r.case_exists ? (
        <Typography.Link onClick={() => nav("/functional/cases/" + r.case_id)}>
          {r.case_name ?? r.case_id}
        </Typography.Link>
      ) : <Typography.Text type="secondary">对象已不存在（{r.case_id.slice(0, 8)}）</Typography.Text>
    ) },
    { title: "用例等级", key: "priority", width: 120, ellipsis: true,
      render: (_, r) => r.priority
        ? <span className={"tp-prio tp-prio--" + String(r.priority).toLowerCase()}>{r.priority}</span>
        : <Typography.Text type="secondary">—</Typography.Text> },
    { title: "标签", key: "tags", width: 180, defaultHidden: true,
      render: (_, r) => (r.tags?.length ? (
        <Tooltip title={r.tags.join("、")}>
          <Space size={4}>
            {r.tags.slice(0, 2).map((t) => <Tag key={t}>{t}</Tag>)}
            {r.tags.length > 2 ? <Tag>+{r.tags.length - 2}</Tag> : null}
          </Space>
        </Tooltip>
      ) : <Typography.Text type="secondary">—</Typography.Text>) },
    { title: "所属模块", key: "module", width: 120, ellipsis: true, defaultHidden: true,
      render: (_, r) => r.module_path
        ? "/" + (r.project_name ?? project?.name ?? "") + "/" + r.module_path
        : <Typography.Text type="secondary">—</Typography.Text> },
    { title: "所属项目", key: "project", width: 120, ellipsis: true, defaultHidden: true,
      render: (_, r) => r.project_name ?? project?.name ?? "—" },
    { title: "评审人", key: "reviewers", width: 120, ellipsis: true,
      render: (_, r) => (r.reviewers.length
        ? r.reviewers.map((x) => x.name ?? x.user_id).join("、")
        : <Typography.Text type="secondary">未分派</Typography.Text>) },
    { title: "评审结果", dataIndex: "result", width: 140, render: (v: string, r) => {
      const m = RESULT_META[v] ?? { label: v, color: "default" };
      return (
        <Space size={4}>
          <Tag color={m.color}>{m.label}</Tag>
          {r.re_review && <Tag color="warning">重审</Tag>}
        </Space>
      );
    } },
    // 150：带秒的「2026-12-25 14:01:09」在 12px 下实测 scrollWidth 141 + 内边距，120 会被省略号截断。
    { title: "更新时间", key: "upd", width: 150, ellipsis: true,
      render: (_, r) => (
        <Typography.Text type="secondary" className="tp-text-sm">
          {fmtTime(r.updated_at) ?? "—"}
        </Typography.Text>) },
    { title: "责任人", key: "owner", width: 120, ellipsis: true, defaultHidden: true,
      render: (_, r) => r.owner_name ?? "—" },
    { title: "创建时间", key: "created", width: 150, ellipsis: true, defaultHidden: true,
      render: (_, r) => (
        <Typography.Text type="secondary" className="tp-text-sm">
          {fmtTime(r.created_at) ?? "—"}
        </Typography.Text>) },
    { title: "操作", key: "ops", width: 96, fixed: "right", render: (_, r) => {
      // 行操作合并（规范 §3.1）：评审是这一行的主动作，但只有「分派给我 / 我是管理员 /
      // 还没分派」才点得动——点不动的入口不摆假门（§11 权限），退回把「历史」这条
      // 人人都能看的查看动作提为主操作，其余进 ⋯。菜单序：查看 → 修改 → 危险。
      const canReview = canReviewRow(r);
      return (
        <RowActions testId="review-row-actions"
          primary={canReview
            // F-6：主操作改开评审工作台（停在这一条）。只换 onClick——testId、
            // label、列宽 96 与 ⋯ 里那几项一个字没动（product 门认这套形状）。
            ? { label: "评审", testId: "review-case-submit", onClick: () => openWorkbench(r) }
            : { label: "历史", testId: "review-case-history", onClick: () => void openHistory(r) }}
          items={[
            ...(canReview ? [{ key: "history", label: "历史",
              testId: "review-case-history", onClick: () => void openHistory(r) }] : []),
            ...(canComment ? [{ key: "comment", label: "评论",
              testId: "review-case-comment", onClick: () => setCommentsRow(r) }] : []),
            ...(canUpdate ? [{ key: "rereview", label: "重审",
              onClick: () => void reReview(r) }] : []),
            ...(canUpdate ? [{ key: "remove", label: "移除", danger: true, separatorBefore: true,
              onClick: () => void removeRow(r) }] : []),
          ]} />
      );
    } },
  ];
  // D1061：默认 8 列（勾选 88 + ID 80 + 名称地板 180 + 等级 120 + 评审人 120 + 结果 140 +
  // 更新时间 150 + 操作 96）合计 974。真浏览器 sweep 的表卡内宽：1440 收起 1016 / 展开 910，
  // 1280 收起 856 / 展开 750，1152 790，1024 收起 768 / 展开 662。⇒ 按实测宽从低优先级收：
  // 收「更新时间」150 → 824；再收「用例等级」120 → 704；再收「ID」80 → 624。
  // 1152/1024 收起本来靠 narrowCaseCols 的 704 装得下；1024 展开只有 662，再收 ID 才零溢。
  let reviewCaseColsForWidth = narrowCaseCols
    ? reviewCaseCols.filter((c) => c.key !== "upd" && c.key !== "priority")
    : reviewCaseCols;
  if (tableBoxW != null) {
    for (const k of ["upd", "priority", "num"] as const) {
      // 量的是用户当前勾选后的真实列集（列设置偏好可隐藏/回显列），不是默认列集。
      const shown = applyColumnPrefs(reviewCaseColsForWidth, colPref);
      if (columnsScrollX(shown, SELECT_COL_WIDTH_SCOPE, REVIEW_CASE_NAME_FLOOR) <= tableBoxW) break;
      reviewCaseColsForWidth = reviewCaseColsForWidth.filter((c) => c.key !== k);
    }
  }
  const shownReviewCaseCols = applyColumnPrefs(reviewCaseColsForWidth, colPref);
  // 表宽现算（scrollX.contract）：可见列声明宽 + 勾选列 88 + 名称列下限 180。
  const reviewCaseScrollX = columnsScrollX(shownReviewCaseCols, SELECT_COL_WIDTH_SCOPE, REVIEW_CASE_NAME_FLOOR);

  // D1060：左树（模块树）。数据 = review_minder_tree（只回本评审用到的模块子树 + unfiled_cases），
  // 不计写：canManage/canCreate 全 false（结构写回功能用例页做，同脑图口径）。
  // 未分类计数只在拿到了投影才画（拿不到传 null，不写假 0）；树根计数 = Σ直属 + 未分类。
  const treeNode = (
    <Card size="small" data-testid="review-detail-tree-aside">
      <ModuleTree projectId={pid} tree={toReviewModNodes(minder?.nodes ?? [])} recycled={[]}
        inRecycled={false} onToggleRecycled={() => {}}
        selected={moduleFilter && moduleFilter !== "__unfiled__" ? moduleFilter : null}
        onSelect={(mid) => { setModuleFilter(mid ?? undefined); setCurrent(1); if (narrow) setTreeDrawerOpen(false); }}
        onSelectUnfiled={() => { setModuleFilter("__unfiled__"); setCurrent(1); if (narrow) setTreeDrawerOpen(false); }}
        unfiledLabel="未分类" unfiledSelected={moduleFilter === "__unfiled__"}
        unfiledCount={minder ? minder.unfiled_cases.length : null}
        onChanged={() => {}} canManage={false} canCreate={false} apiBase="/functional-modules"
        allLabel="全部用例" noun="用例" countKey="case_count"
        countTip="徽标是该模块直属的评审用例数（不含子模块）" />
    </Card>
  );

  // D1140：切换评审 = 换路由（同 MS $router.push），不是就地重拉。 /reviews/:id 在
  // 路由表里没有 key，Detail 实例会被复用 → 先把上一个评审的读数/筛选/勾选清空，
  // 免得新 id 的 GET 回来之前还挂着旧评审的合计、用例行与选中集。
  const switchReview = (next: string): void => {
    if (!review || next === review.id) return;
    setLoading(true); setReview(null); setRows([]); setTotal(null); setErr(null);
    setSelected([]); setSelAll(false); selAllRef.current = false;
    setResultFilter(undefined); setTodoOnly(false); setKeyword(""); setKwDraft("");
    setModuleFilter(undefined); setSortBy("sort"); setSortOrder("asc"); setCurrent(1);
    nav("/reviews/" + next);
  };
  // D1140：候选 = 清单按后端顺序 + 当前评审（清单没回/失败/不含当前时合入）。
  // 同 id 只留一条；label 是评审名（当前值才画得出名字）。
  const reviewInList = reviewList.some((r) => r.id === review.id);
  const reviewSwitchOptions = (reviewInList ? reviewList : [review, ...reviewList])
    .map((r) => ({ value: r.id, label: r.name }));
  // 当前评审已合入 → 下拉至少一个选项；真正要说的「没取到/只有一份」由尾部这一句说。
  const reviewSwitchHint = reviewListLoading ? null
    : reviewListFailed ? "评审清单没取到，只能看到当前评审"
      : reviewList.length === 0 ? "没有别的评审" : null;

  return (
    <DetailPage testId="page-case-review-detail" title="评审详情" actions={<>
      {/* D1140：MS 评审详情顶栏左侧的 [评审] + SelectMenu（filterable，默认宽 214px）。
          右侧关注/开始评审/编辑/阶段/报告/工作台/返回/刷新原样不动。 */}
      <Space>
        <Typography.Text type="secondary" className="tp-text-sm"
          data-testid="review-detail-switch-label">[评审]</Typography.Text>
        <Select data-testid="review-detail-switch" aria-label="切换评审"
          style={{ width: 214 }} showSearch optionFilterProp="label"
          value={review.id} options={reviewSwitchOptions} loading={reviewListLoading}
          notFoundContent="没有匹配的评审"
          dropdownRender={(menu) => (
            <>
              {menu}
              {reviewSwitchHint && (
                <Typography.Text type="secondary" className="tp-text-sm"
                  style={{ display: "block", padding: "4px 12px 8px" }}
                  data-testid="review-detail-switch-hint">{reviewSwitchHint}</Typography.Text>
              )}
            </>
          )}
          onChange={switchReview} />
      </Space>
      {/* 1.6 关注：写位 review:review:update（与 review_follow 后端同源，不借读位）；
      {/* 1.6 关注：写位 review:review:update（与 review_follow 后端同源，不借读位）；
          回执是服务端现查的人数，不乐观翻转（D334 口径）。 */}
      {canUpdate && (
        <Button type="text" data-testid="review-detail-follow"
          data-followed={review.followed ? "1" : "0"}
          aria-label={review.followed ? "取消关注" : "关注"}
          loading={busy}
          onClick={() => void toggleFollow()}
          icon={<StarOutlined
            style={review.followed ? { color: "#faad14" } : { color: "#bfbfbf" }} />} />
      )}
      {/* 1.6 开始评审：只在「未开始」且有写位时出现。刻意没有「结束评审」——库里没有
          完成位，completed 是「所有用例都出了结论」的读时派生，硬造按钮就是假门。 */}
      {canUpdate && review.status === "not_started" && (
        <Button type="primary" data-testid="review-detail-start" loading={busy}
          onClick={() => void startReview()}>开始评审</Button>
      )}
      {/* 0125：评审编辑与生命周期流转（MS Prepare/Underway/Completed/Finished/Archived）。 */}
      {canUpdate && (
        <Button data-testid="review-detail-edit" onClick={() => void openEdit()}>编辑</Button>
      )}
      {canUpdate && (
        <Select data-testid="review-detail-stage" style={{ width: 120 }}
          loading={stageBusy} disabled={stageBusy || stageCode === "archived"}
          value={stageCode} onChange={(v) => void changeStage(v)}
          options={REVIEW_STAGE_OPTIONS} />
      )}
      {/* 0125：评审报告（读时聚合，含评审人分布与逐条结论）。 */}
      <Button data-testid="review-detail-report" loading={reportBusy}
        onClick={() => void openReport()}>评审报告</Button>
      {/* F-6 逐条评审：从第一条待评审进工作台。三个前提缺一不可——
          · 有结论写位（缺位不渲染，本仓口径不是置灰）；
          · 这一页取到了行（rows 为空 = 队列不成立，按钮点了没反应就是假门）。
          刻意不看 review.status：not_started 也能先批几条，「开始评审」只是状态位。 */}
      {canSubmit && rows.length > 0 && (
        <Button data-testid="review-detail-workbench" onClick={() => openWorkbench()}>逐条评审</Button>
      )}
      <Button icon={<ArrowLeftOutlined />} onClick={() => nav("/reviews")}>返回列表</Button>
      <Button icon={<ReloadOutlined />} onClick={() => void load()}>刷新</Button>
    </>}>

      {/* D1060：左树 + 右列（主从两栏）——同 functionalCases D711 / caseReviews D733 的 .tp-tree-page 外壳。
          ≤1200 左树收成 Drawer 入口（常驻 288 会把表体挤到 526 以下，实测同 D711）；≥1280 常驻 288。
          右列仍是原来的三张卡，只是从整宽变成「整宽 − 288 − 16」。 */}
      <div className="tp-fill tp-tree-page">
        <MasterDetailRow
          sideWidth={narrow ? 120 : 288}
          sideStyle={narrow ? { marginBottom: 8 } : undefined}
          resizable={!narrow} sideStorageKey="case-review-detail.tree.width" projectId={pid}
          dragLabel="调整模块树宽度"
          side={narrow ? (
            <>
              <Button data-testid="review-detail-tree-drawer-open"
                onClick={() => setTreeDrawerOpen(true)}>模块树</Button>
              <Drawer title="模块树" placement="left" width="min(320px, 90vw)"
                open={treeDrawerOpen} onClose={() => setTreeDrawerOpen(false)} destroyOnHidden>
                {treeNode}
              </Drawer>
            </>
          ) : treeNode}
        >
        <div className="tp-tree-right">
      <div className="tp-card tp-card--pad tp-card--gap">
        <Space align="center" size={12} wrap>
          <Typography.Title level={4} style={{ margin: 0 }} data-testid="review-detail-title">{review.name}</Typography.Title>
          {/* D761：初始态 status=「未开始」与 stage=「未开始」同词，两枚并排看着像画重了
              （实测截图头部连出两个「未开始」）。阶段签是 testid 锚点必须留；同词时把
              从属的 status 签收掉只画一枚，两词不同（评审中/进行中、已归档）时两枚都画。 */}
          {sm.label !== stageMeta.label && <Tag color={sm.color}>{sm.label}</Tag>}
          <Tag color={stageMeta.color} data-testid="review-detail-stage-tag">{stageMeta.label}</Tag>
          <Tag>{review.pass_rule === "multiple" ? "多人通过" : "单人通过"}</Tag>
          {review.tags?.map((t) => <Tag key={t} data-testid="review-detail-tag">{t}</Tag>)}
          <Typography.Text type="secondary" className="tp-text-sm">
            编号 {review.num} · 创建人 {review.created_by_name ?? "—"} · 更新于 {fmtTime(review.updated_at) ?? "—"}
          </Typography.Text>
        </Space>
        <Space size={24} style={{ marginTop: 12 }} wrap>
          <Progress type="line" percent={review.pass_rate} style={{ width: 260 }}
            status={review.status === "completed" && review.pass_count < review.case_count ? "exception" : "normal"} />
          <Typography.Text>通过 {review.pass_count} / 共 {review.case_count} 条</Typography.Text>
          <Typography.Text type="secondary">已出结论 {review.resolved_count} 条</Typography.Text>
          <Typography.Text type="secondary">评审人 {review.reviewer_count} 人</Typography.Text>
          <Typography.Text type="secondary" data-testid="review-detail-follower-count">
            {review.follower_count ?? 0} 人关注
          </Typography.Text>
        </Space>
        {review.description && (
          <Typography.Paragraph style={{ marginTop: 8, marginBottom: 0 }}>{review.description}</Typography.Paragraph>
        )}
      </div>

      {/* 1.6 评审人结果分布：整张表来自 review_distribution 一个端点（后端现算），
          页面不加总任何一个数。各行 assigned 在 multiple 规则下会重复计同一用例，
          所以这里不放「合计行」——用例级合计永远看上方那张卡（同源的那份）。
          D417 账上正当无把手：这是详情页里的只读分布子表，分派评审人住在评审单的编辑
          把手里，在这张表上再挂一枚是把同一个动作画两遍。 */}
      <div className="tp-card tp-card--pad tp-card--gap">
        <Typography.Title level={5} style={{ margin: 0, marginBottom: 10 }}>
          评审人结果分布（{(review.reviewer_results ?? []).length} 人）
        </Typography.Title>
        <Table key="reviewer-dist" rowKey="user_id" size="small" pagination={false}
          dataSource={review.reviewer_results ?? []}
          locale={{ emptyText: <EmptyState variant="first" title="当前没有分派评审人" compact /> }}
          columns={[
            { title: "评审人", key: "u", render: (_, x) => x.name ?? x.user_id },
            { title: "分派", dataIndex: "assigned", width: 90 },
            { title: "通过", dataIndex: "pass_count", width: 90,
              render: (v: number) => <Tag color="success">{v}</Tag> },
            { title: "不通过", dataIndex: "fail_count", width: 90,
              render: (v: number) => <Tag color="error">{v}</Tag> },
            { title: "待评审", dataIndex: "pending_count", width: 90,
              render: (v: number) => <Tag>{v}</Tag> },
          ]} />
      </div>

      <div className="tp-card tp-card--pad">
        <Space style={{ marginBottom: 10 }} wrap>
          <Typography.Title level={5} style={{ margin: 0 }}>评审用例（{review.case_count}）</Typography.Title>
          {minderOn && (
            <Segmented size="small" data-testid="review-view" value={showMind ? "mind" : "list"}
              onChange={(v) => setView(v === "mind" ? "mind" : "list")}
              options={[
                { value: "list", label: "列表" },
                { value: "mind", label: "脑图" },
              ]} />
          )}
          {!showMind && (<>
          {canUpdate && (
            <Button size="small" data-testid="review-assoc" onClick={() => void openAssoc()}>关联用例</Button>
          )}
          </>)}
          <Select allowClear placeholder="结论筛选" style={{ width: 120 }} value={resultFilter}
            options={Object.entries(RESULT_META).map(([value, m]) => ({ value, label: m.label }))}
            onChange={(v) => { setResultFilter(v); setCurrent(1); }} />
          <Select allowClear placeholder="只看我的待办" style={{ width: 140 }}
            value={todoOnly ? "todo" : undefined}
            options={[{ value: "todo", label: "我的待办" }]}
            onChange={(v) => { setTodoOnly(v === "todo"); setCurrent(1); }} />
          {!showMind && (<>
            <Input.Search data-testid="review-case-filter-keyword" allowClear
              placeholder="用例名称/编号" style={{ width: 180 }} value={kwDraft}
              onChange={(e) => setKwDraft(e.target.value)}
              onSearch={() => { setKeyword(kwDraft.trim()); setCurrent(1); }} />
            <Select data-testid="review-case-filter-module" allowClear showSearch
              optionFilterProp="label" placeholder="模块筛选" style={{ width: 160 }}
              value={moduleFilter}
              onOpenChange={(o) => { if (o && moduleTree.length === 0) void loadModuleTree(); }}
              onChange={(v) => { setModuleFilter(v); setCurrent(1); }}
              options={[
                { value: "__unfiled__", label: "未分类" },
                ...flattenFunctionalModules(moduleTree),
              ]} />
            <Select data-testid="review-case-sort-by" style={{ width: 120 }}
              value={sortBy} onChange={(v) => { setSortBy(v as SortBy); setCurrent(1); }}
              options={[
                { value: "sort", label: "默认排序" },
                { value: "num", label: "按编号" },
                { value: "name", label: "按名称" },
                { value: "updated_at", label: "按更新时间" },
                { value: "result", label: "按结论" },
              ]} />
            <Select data-testid="review-case-sort-order" style={{ width: 90 }}
              value={sortOrder} onChange={(v) => { setSortOrder(v as "asc" | "desc"); setCurrent(1); }}
              options={[{ value: "asc", label: "升序" }, { value: "desc", label: "降序" }]} />
            <ColumnSettingsPopover allColumns={REVIEW_CASE_COL_CHOICES}
              pref={colPref} onChange={setColPref} />
          </>)}
        </Space>
        {!showMind && <BatchMenuProvider value={reviewDetailBatchMenu}>
        <div ref={setTableBoxEl}>
        <Table<ReviewCaseRow> rowKey="case_id" loading={loading} dataSource={rows} pagination={false}
          tableLayout="fixed" scroll={{ x: reviewCaseScrollX }}
          rowSelection={{
            selectedRowKeys: selected,
            // D398：手动勾/取消 = 退出「所有数据」模式
            onChange: (keys) => { selAllRef.current = false; setSelAll(false); setSelected(keys.map(String)); },
            columnWidth: SELECT_COL_WIDTH_SCOPE,
            columnTitle: (
              <SelectScopeTitle testIdPrefix="review-detail"
                allSelected={selAll}
                pageAll={rows.length > 0 && rows.every((r) => selected.includes(r.case_id))}
                pageSome={rows.some((r) => selected.includes(r.case_id))}
                visibleCount={rows.length} totalCount={total} busy={selAllBusy}
                onToggle={(on) => pickVisible(on)}
                onPickVisible={(on) => pickVisible(on)}
                onSelectAll={() => void selectAllData()} />
            ),
          }}
          locale={{ emptyText: <EmptyState
            variant={listFiltered ? "filtered" : "first"}
            title={listFiltered
              ? "当前筛选（结论 / 我的待办）下没有用例" : "评审里还没有用例"} /> }}
          columns={shownReviewCaseCols}
          footer={() => (
            <div className="tp-cardfoot">
              <Typography.Text type="secondary" className="tp-cardfoot-note tp-text-sm">
                结论由分派评审人或系统管理员提交；不通过必须填意见
              </Typography.Text>
              <ListPager current={current} pageSize={pageSize} total={total}
                onPage={setCurrent} onPageSize={(s) => { setPageSize(s); setCurrent(1); }} />
            </div>
          )}
        />
        </div>
        </BatchMenuProvider>}
        {showMind && (
          <div data-testid="review-minder">
            {minderError && (
              <Alert type="error" showIcon style={{ marginBottom: 8 }} data-testid="review-minder-error"
                message="评审脑图加载失败" description={minderError} />
            )}
            <CaseMindmap projectId={pid} canEdit={false}
              data={minder ?? undefined}
              caseBadge={reviewCaseBadge}
              onMarkResult={canSubmit ? markReviewCase : undefined}
              onOpenCase={(cid) => nav("/functional/cases/" + cid)} />
          </div>
        )}
      </div>
        </div>
        </MasterDetailRow>
      </div>

      <SubmitModal open={submitTarget !== null}
        title={"评审：" + (submitTarget?.case_name ?? "")}
        busy={busy} onClose={() => setSubmitTarget(null)}
        onSubmit={(action, comment) => submitOne(submitTarget!, action, comment)} />

      {/* F-6 评审工作台：队列就是这一页的 rows（顺序原样交给它，见该文件表头裁定）。
          onResult 只就地改 result —— 不整页重拉：重拉会把 rows 换成服务端序，
          而工作台正拿着这份顺序数「第 i / n 条」，中途换队列就是两套真相。
          通过率与「已出结论」是服务端读时聚合（本文件表头口径），页面自己算不出来，
          所以 onClosed（任何关闭路径都会响）补一次 load()。 */}
      <ReviewWorkbench open={workbench !== null} projectId={pid} reviewId={id}
        queue={rows} startIndex={workbench?.start ?? 0}
        pageInfo={{
          current, pageSize, total,
          fetchPage: async (p: number) => {
            const r = await reviewApi.cases(buildListQuery(pageSize, p));
            return { items: r.items, total: r.total ?? null };
          },
        }}
        meId={user?.id ?? ""} canComment={canComment}
        onResult={(r) => setRows((xs) => xs.map((x) => (x.case_id === r.case_id ? r : x)))}
        onOpenCase={(cid) => nav("/functional/cases/" + cid)}
        onClose={() => setWorkbench(null)}
        onClosed={() => void load()} />
      <SubmitModal open={batchOpen} title={"批量评审 " + selected.length + " 条用例"}
        busy={busy} onClose={() => setBatchOpen(false)}
        onSubmit={(action, comment) => submitBatch(action, comment)} />

      <ModalShell open={batchFailOpen} centered size="sm"
        title={"批量不通过 " + selected.length + " 条用例"}
        okText="提交" cancelText="取消"
        okButtonProps={{ loading: busy, disabled: !batchFailComment.trim(), "data-testid": "review-batch-fail-ok" }}
        onCancel={() => setBatchFailOpen(false)}
        onOk={() => void submitBatch("fail", batchFailComment.trim())}>
        <Input.TextArea data-testid="review-batch-fail-comment" rows={4} value={batchFailComment}
          placeholder="不通过必须填写意见"
          onChange={(e) => setBatchFailComment(e.target.value)} />
        <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginTop: 8 }}>
          未分派给你的用例会跳过并回报。
        </Typography.Paragraph>
      </ModalShell>

      <ModalShell open={assocOpen} onCancel={() => setAssocOpen(false)} centered size="md"
        title="关联用例" okText={"关联" + (assocIds.length ? "（" + assocIds.length + "）" : "")}
        cancelText="取消" okButtonProps={{ loading: busy, disabled: assocIds.length === 0 }}
        onOk={() => void submitAssoc()}>
        <Select mode="multiple" style={{ width: "100%" }} value={assocIds} onChange={setAssocIds}
          optionFilterProp="label" placeholder="选择要加入评审的用例"
          options={candidates.map((c) => ({ value: c.id, label: c.num + " " + c.name }))} />
        <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginTop: 8 }}>
          未指定评审人时沿用本评审已有评审人；重复关联会跳过。
        </Typography.Paragraph>
      </ModalShell>

      <ModalShell open={reviewerOpen} onCancel={() => setReviewerOpen(false)} centered size="md"
        title={"改评审人（已选 " + selected.length + " 条用例）"}
        okText="应用" cancelText="取消" okButtonProps={{ loading: busy, disabled: reviewerIds.length === 0 }}
        onOk={() => void submitReviewers()}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <Select value={reviewerMode} style={{ width: 160 }} onChange={(v) => setReviewerMode(v as "replace" | "append")}
            options={[{ value: "replace", label: "整体替换" }, { value: "append", label: "追加" }]} />
          <Select mode="multiple" style={{ width: "100%" }} value={reviewerIds} onChange={setReviewerIds}
            optionFilterProp="label" placeholder="选择评审人"
            options={members.map((m) => ({ value: m.user_id, label: m.name ?? m.account ?? m.user_id }))} />
        </Space>
      </ModalShell>

      <ModalShell open={history !== null} onCancel={() => setHistory(null)} centered size="md"
        title={"结论历史：" + (history?.name ?? "")} footer={null}>
        <Table rowKey="id" size="small" pagination={false} dataSource={history?.rows ?? []}
          columns={[
            { title: "评审人", key: "u", render: (_, x) => x.user_name ?? x.user_id },
            { title: "动作", dataIndex: "action", width: 100, render: (v: string) => ACTION_LABEL[v] ?? v },
            { title: "意见", dataIndex: "comment", render: (v: string | null) => v ?? "—" },
            { title: "有效", dataIndex: "active", width: 70, render: (v: boolean) => v ? <Tag color="green">有效</Tag> : <Tag>作废</Tag> },
            { title: "时间", key: "t", width: 150, render: (_, x) => fmtTime(x.created_at) ?? "—" },
          ]} />
      </ModalShell>
      {/* D675：评审用例评论弹窗。无 review:review:comment 位时行内入口根本不渲染，
          这个弹窗也就永远不会被打开；canWrite 传同一位，组件底部写区同门控。 */}
      <ModalShell open={commentsRow !== null} onCancel={() => setCommentsRow(null)} centered size="md"
        title={"评论：" + (commentsRow?.case_name ?? "")} footer={null}>
        {commentsRow && (
          <ReviewCaseComments projectId={pid} reviewId={id} caseId={commentsRow.case_id}
            meId={user?.id ?? ""} canWrite={canComment} />
        )}
      </ModalShell>

      {/* 0125：编辑评审（复用列表页的评审表单弹窗；编辑态不拉用例候选，评审人回填自分布）。 */}
      <CreateReviewModal open={editOpen} projectId={pid} modules={editModules} members={members}
        editing={editOpen ? review : null}
        onClose={() => setEditOpen(false)}
        onSaved={() => { void load(); }} />

      {/* 0125：评审报告（read 时聚合）。分母为 0 时通过率画「—」而不是 0%。 */}
      <ModalShell open={reportOpen} onCancel={() => setReportOpen(false)} centered size="lg"
        title="评审报告" data-testid="review-report-modal"
        footer={[
          <Button key="close" data-testid="review-report-close" onClick={() => setReportOpen(false)}>关闭</Button>,
        ]}>
        {reportBusy ? (
          <Typography.Text type="secondary" data-testid="review-report-loading">报告生成中…</Typography.Text>
        ) : reportErr ? (
          <EmptyState variant="error" compact testId="review-report-error" title={reportErr}
            primary={<Button size="small" data-testid="review-report-retry"
              onClick={() => void openReport()}>重试</Button>} />
        ) : report ? (
          <div data-testid="review-report">
            <Space size={8} wrap style={{ marginBottom: 10 }}>
              <Typography.Text strong data-testid="review-report-name">{report.review_name}</Typography.Text>
              <Tag>编号 {report.num}</Tag>
              <Tag color={(REVIEW_STAGE_META[report.stage] ?? { color: "default" }).color}>
                {(REVIEW_STAGE_META[report.stage] ?? { label: report.stage }).label}
              </Tag>
              <Tag>{report.pass_rule === "multiple" ? "多人通过" : "单人通过"}</Tag>
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="review-report-rate">
                {report.case_count === 0 ? "通过率 —（暂无关联用例）" : "通过率 " + report.pass_rate + "%"}
              </Typography.Text>
            </Space>
            <Space size={16} wrap style={{ marginBottom: 12 }} data-testid="review-report-summary">
              <Typography.Text>用例 {report.case_count} 条</Typography.Text>
              <Typography.Text>通过 {report.pass_count} 条</Typography.Text>
              <Typography.Text>不通过 {report.fail_count} 条</Typography.Text>
              <Typography.Text>待评审 {report.pending_count} 条</Typography.Text>
              <Typography.Text type="secondary">已出结论 {report.resolved_count} 条</Typography.Text>
              <Typography.Text type="secondary">生成于 {fmtTime(report.generated_at) ?? "—"}</Typography.Text>
            </Space>
            <Typography.Title level={5}>评审人结果</Typography.Title>
            <Table rowKey="user_id" size="small" pagination={false} dataSource={report.reviewer_results}
              locale={{ emptyText: <EmptyState variant="first" compact title="当前没有分派评审人" /> }}
              columns={[
                { title: "评审人", key: "u", render: (_, x) => x.name ?? x.user_id },
                { title: "分派", dataIndex: "assigned", width: 80 },
                { title: "通过", dataIndex: "pass_count", width: 80 },
                { title: "不通过", dataIndex: "fail_count", width: 80 },
                { title: "待评审", dataIndex: "pending_count", width: 80 },
              ]} />
            <Typography.Title level={5} style={{ marginTop: 14 }}>逐条结论</Typography.Title>
            <Table rowKey="case_id" size="small" pagination={false} dataSource={report.cases}
              locale={{ emptyText: <EmptyState variant="first" compact title="评审里还没有用例" /> }}
              columns={[
                { title: "用例", key: "name", render: (_, x) => x.num + " " + x.name },
                { title: "结论", dataIndex: "result", width: 100, render: (v: string) => {
                  const m = RESULT_META[v] ?? { label: v, color: "default" };
                  return <Tag color={m.color}>{m.label}</Tag>;
                } },
                { title: "评审人", key: "reviewers", width: 160, render: (_, x) => (
                  x.reviewers.length
                    ? x.reviewers.map((u) => <Tag key={u.user_id}>{u.name ?? u.user_id}</Tag>)
                    : <Typography.Text type="secondary">未分派</Typography.Text>
                ) },
                { title: "意见历史", key: "results", render: (_, x) => (
                  x.results.length === 0
                    ? <Typography.Text type="secondary">—</Typography.Text>
                    : <Space direction="vertical" size={2}>
                        {x.results.map((r, i) => (
                          <Typography.Text key={i} className="tp-text-sm">
                            {r.user_name ?? r.user_id} · {ACTION_LABEL[r.action] ?? r.action}
                            {r.comment ? "：" + r.comment : ""}
                          </Typography.Text>
                        ))}
                      </Space>
                ) },
              ]} />
          </div>
        ) : null}
      </ModalShell>
    </DetailPage>
  );
}

export default function CaseReviewDetailPage() {
  const { id } = useParams();
  const { project } = useAuth();
  return <ProjectGate>{project && id ? <Detail id={id} /> : null}</ProjectGate>;
}
