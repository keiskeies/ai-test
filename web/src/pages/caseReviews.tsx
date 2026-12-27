// 用例评审列表（D194）：评审模块树 + 评审列表 + 创建用例评审（选用例/评审人）。
// 评审状态与通过率由后端读时聚合，前端不重算。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Alert, Button, Card, Checkbox, Drawer, Input, Modal, Progress, Select, Space, Tag, Tooltip, Typography, message,
} from "antd";
import { DeleteOutlined, EditOutlined, PlusOutlined, ReloadOutlined, StarOutlined } from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import type { AdminTableProps } from "../ui/AdminTable";
import SelectScopeTitle from "../ui/SelectScopeTitle";
import { SELECT_COL_WIDTH_SCOPE } from "../ui/useRowSelect";
import { MAX_SELECT_ALL, fetchAllIds } from "../shared/selectAll";
import ListPanel from "../ui/ListPanel";
import EmptyState from "../ui/EmptyState";
import type { BatchMenuSpec } from "../ui/batchMenu";
import RowActions, { type RowOperatorItem } from "../ui/RowActions";
import ModuleTree, { type ModNode } from "../api/ModuleTree";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get } from "../api/client";
import { functionalApi, type CaseRow } from "../api/functional";
import {
  reviewApi, REVIEW_STATUS_META, REVIEW_STAGE_META, REVIEW_STAGE_OPTIONS,
  type ReviewModuleNode, type ReviewRow,
} from "../api/review";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, emptyFilter, isFilterEmpty } from "../shared/listFilters";
import type { ColumnChoice, FilterDoc } from "../shared/listFilters";
import { useServerList } from "../shared/useServerList";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import ModalShell from "../ui/ModalShell";
import MasterDetailRow from "../ui/MasterDetail";
import { useNarrowLayout } from "../ui/useNarrowLayout";

type MemberRow = { user_id: string; account: string | null; name: string | null };

// D221：列设置面板（操作列不在内）。「状态/通过率」是后端读时聚合的展示列，
// 可以藏但**不可筛**（筛选白名单见后端 CASE_REVIEW_LIST_FILTER）。
// D724：按 MS 用例评审列表补齐列集（评审名称 / 评审人 / 所属项目 / 所属模块 / 创建人 /
// 状态 / 创建时间 / 截止时间 / 标签 / 用例数 / 通过率 / 操作）。
// R2 D826：列序与默认列对齐 MS 用例评审列表（1440 实测表头）：
//   评审名称 / 评审人 / 所属项目 / 所属模块 / 创建人 / 状态 / 创建时间 / 截止时间 /
//   标签 / 用例数 / 通过率 / 操作（MS 的「阶段/规则/更新时间/ID」是 TP 扩展列，排最后）。
// 默认可见 = MS 顺序的前 6 个数据列（评审名称→评审人→所属项目→所属模块→创建人→状态）
// + 操作列 + 勾选列，恰 8 格（首屏 ≤8 上限，见 product.contract.test.ts）。其余 9 列
// defaultHidden=true：列设置面板里可勾开，但默认收起。MS 首屏还可见创建时间/截止时间/
// 标签/用例数/通过率，本地受「首屏 ≤8」硬上限约束只能收到列设置（取舍见最终报告）。
// defaultHidden 必须同时落在这一份 choices 与下方 columns 定义上——只写一边，
// 列设置面板与表格就会各说各话（已知坑）。
const REVIEW_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "评审名称" },
  { key: "reviewer_count", label: "评审人" },
  { key: "project", label: "所属项目" },
  { key: "module", label: "所属模块" },
  { key: "creator", label: "创建人" },
  { key: "status", label: "状态" },
  { key: "created", label: "创建时间", defaultHidden: true },
  { key: "due", label: "截止时间", defaultHidden: true },
  { key: "tags", label: "标签", defaultHidden: true },
  { key: "cases", label: "用例数", defaultHidden: true },
  { key: "rate", label: "通过率", defaultHidden: true },
  { key: "stage", label: "阶段", defaultHidden: true },
  { key: "pass_rule", label: "规则", defaultHidden: true },
  { key: "upd", label: "更新时间", defaultHidden: true },
  { key: "num", label: "ID", defaultHidden: true },
];

function toModNodes(nodes: ReviewModuleNode[]): ModNode[] {
  return nodes.map((n) => ({
    id: n.id, parent_id: n.parent_id, name: n.name, sort: n.sort, status: n.status,
    count: n.review_count, children: toModNodes(n.children),
  }));
}

function flattenModules(nodes: ReviewModuleNode[], depth = 0): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  for (const n of nodes) {
    out.push({ value: n.id, label: "　".repeat(depth) + n.name });
    out.push(...flattenModules(n.children, depth + 1));
  }
  return out;
}

/** ISO 串 → datetime-local 输入值（本地时区）；空/非法回空串。 */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate())
    + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
}

export function CreateReviewModal({ open, projectId, modules, members, editing, onClose, onSaved }: {
  open: boolean;
  projectId: string;
  modules: ReviewModuleNode[];
  members: MemberRow[];
  /** 0125：给定则为编辑态；为空是新建态。 */
  editing?: ReviewRow | null;
  onClose: () => void;
  /** D296：回传新建评审 id —— MS 创建完直接进详情页做「规划&执行」。 */
  onSaved: (id?: string) => void;
}) {
  const [name, setName] = useState("");
  const [moduleId, setModuleId] = useState<string | null>(null);
  const [description, setDescription] = useState("");
  const [passRule, setPassRule] = useState<"single" | "multiple">("single");
  // D291：标签（回车/逗号分隔，去重保序由后端 shared/tags.py 统一做）。
  const [tags, setTags] = useState<string[]>([]);
  const [startAt, setStartAt] = useState("");
  const [endAt, setEndAt] = useState("");
  const [caseIds, setCaseIds] = useState<string[]>([]);
  const [reviewerIds, setReviewerIds] = useState<string[]>([]);
  const [reviewersTouched, setReviewersTouched] = useState(false);
  const [stage, setStage] = useState("prepare");
  const [stageTouched, setStageTouched] = useState(false);
  const [cases, setCases] = useState<CaseRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const isEdit = Boolean(editing);

  useEffect(() => {
    if (!open) return;
    setTags([]); setStartAt(""); setEndAt(""); setCaseIds([]); setReviewerIds([]);
    setReviewersTouched(false); setStageTouched(false); setErr(null);
    if (editing) {
      setName(editing.name);
      setModuleId(editing.module_id);
      setDescription(editing.description ?? "");
      setPassRule(editing.pass_rule);
      setTags(editing.tags ?? []);
      setStartAt(toLocalInput(editing.start_at));
      setEndAt(toLocalInput(editing.end_at));
      setStage(editing.stage || (editing.status === "completed" ? "completed"
        : editing.status === "in_review" ? "underway" : "prepare"));
      // 评审人回填：distribution 给按人聚合的行（user_id），只用于回填与「未改动就不提交」。
      void (async () => {
        try {
          const d = await reviewApi.distribution(projectId, editing.id);
          setReviewerIds(d.reviewer_results.map((x) => x.user_id));
        } catch { setReviewerIds([]); }
      })();
      return;
    }
    setName(""); setModuleId(null); setDescription(""); setPassRule("single");
    setStage("prepare");
    void (async () => {
      try {
        const r = await functionalApi.listCases({ project_id: projectId, current: 1, size: 200 });
        setCases(r.items.filter((c) => !c.recycled));
      } catch { setCases([]); }
    })();
  }, [open, projectId, editing]);

  async function submit(): Promise<void> {
    if (!name.trim()) { message.warning("评审名称必填"); return; }
    // D296：不强制凑齐用例与人 —— MS 的评审是「创建（只填名称/范围/规则）→ 规划&执行
    // （在详情页挑用例、分配评审人、提交结果）」两步入场。这里若继续硬拦，等于把
    // 第二步的门槛搬到第一步，用户没法先建一个空评审再慢慢攒用例。
    if (startAt && endAt && new Date(endAt) < new Date(startAt)) {
      setErr("结束时间不能早于开始时间"); return;
    }
    setBusy(true); setErr(null);
    try {
      if (editing) {
        const updated = await reviewApi.update(editing.id, {
          project_id: projectId, review_id: editing.id, name: name.trim(),
          description: description.trim() || null,
          module_id: moduleId, module_set: true,
          start_at: startAt ? new Date(startAt).toISOString() : null, start_at_set: true,
          end_at: endAt ? new Date(endAt).toISOString() : null, end_at_set: true,
          tags,
          ...(reviewersTouched ? { reviewer_ids: reviewerIds } : {}),
          ...(stageTouched ? { stage } : {}),
        });
        message.success("评审已更新");
        onSaved(updated.id);
        onClose();
        return;
      }
      const row = await reviewApi.create({
        project_id: projectId, module_id: moduleId, name: name.trim(), description,
        pass_rule: passRule, tags,
        start_at: startAt ? new Date(startAt).toISOString() : null,
        end_at: endAt ? new Date(endAt).toISOString() : null,
        case_ids: caseIds, reviewer_ids: reviewerIds,
      });
      message.success(caseIds.length === 0 ? "评审已创建，去详情页规划用例" : "评审已创建");
      onSaved(row.id); onClose();
    } catch (e) {
      if (e instanceof ApiErr) setErr(e.message);
    } finally { setBusy(false); }
  }

  const archived = Boolean(editing && (editing.stage === "archived"));
  return (
    <ModalShell open={open} onCancel={onClose} centered size="lg" destroyOnHidden
      title={isEdit ? "编辑评审" : "新建用例评审"}
      okText={isEdit ? "保存" : "创建"} cancelText="取消"
      okButtonProps={{ loading: busy, "data-testid": "review-save" }} onOk={() => void submit()}>
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        <div>
          <Typography.Text strong>名称</Typography.Text>
          <Input data-testid="review-field-name" maxLength={255} value={name}
            onChange={(e) => setName(e.target.value)} />
        </div>
        <Space size={16} wrap>
          <div>
            <Typography.Text strong>模块</Typography.Text>
            <Select allowClear style={{ width: 200 }} value={moduleId ?? undefined}
              placeholder="未分类" onChange={(v) => setModuleId(v ?? null)}
              options={flattenModules(modules)} />
          </div>
          <div>
            <Typography.Text strong>通过规则</Typography.Text>
            <Select style={{ width: 150 }} value={passRule} disabled={isEdit}
              onChange={(v) => setPassRule(v as "single" | "multiple")}
              options={[{ value: "single", label: "单人通过" }, { value: "multiple", label: "多人通过" }]} />
            {isEdit && (
              <Typography.Text type="secondary" className="tp-text-sm" style={{ marginLeft: 6 }}>
                创建后不可改
              </Typography.Text>
            )}
          </div>
        </Space>
        {isEdit && (
          <div>
            <Typography.Text strong>阶段</Typography.Text>
            <Select data-testid="review-field-stage" style={{ width: 200, marginLeft: 8 }}
              value={stage} disabled={archived}
              onChange={(v) => { setStage(v); setStageTouched(true); }}
              options={REVIEW_STAGE_OPTIONS} />
            {archived && (
              <Typography.Text type="secondary" className="tp-text-sm" style={{ marginLeft: 8 }}>
                已归档为终态，不可再流转
              </Typography.Text>
            )}
          </div>
        )}
        <div>
          <Typography.Text strong>标签</Typography.Text>
          <Select mode="tags" data-testid="review-field-tags" style={{ width: "100%" }}
            value={tags} onChange={setTags} placeholder="回车或逗号分隔；可留空" />
        </div>
        <Space size={16} wrap>
          <div>
            <Typography.Text strong>开始时间</Typography.Text>
            <Input type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} />
          </div>
          <div>
            <Typography.Text strong>结束时间</Typography.Text>
            <Input type="datetime-local" value={endAt} onChange={(e) => setEndAt(e.target.value)} />
          </div>
        </Space>
        <div>
          <Typography.Text strong>描述</Typography.Text>
          <Input.TextArea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        {!isEdit && (
          <div>
            <Typography.Text strong>用例（最多列出前 200 条）</Typography.Text>
            <Typography.Text type="secondary" style={{ marginLeft: 8 }}>
              可留空，稍后在详情页「规划」里再挑
            </Typography.Text>
            <Select data-testid="review-field-cases" mode="multiple" style={{ width: "100%" }}
              value={caseIds} onChange={setCaseIds} optionFilterProp="label"
              placeholder="选择要评审的用例（可留空）"
              options={cases.map((c) => ({ value: c.id, label: c.num + " " + c.name }))} />
          </div>
        )}
        <div>
          <Typography.Text strong>评审人</Typography.Text>
          <Typography.Text type="secondary" style={{ marginLeft: 8 }}>
            {isEdit ? "修改后将整体替换评审内全部用例的评审人" : "可留空，稍后在详情页批量分派"}
          </Typography.Text>
          <Select data-testid="review-field-reviewers" mode="multiple" style={{ width: "100%" }}
            value={reviewerIds}
            onChange={(v) => { setReviewerIds(v); setReviewersTouched(true); }}
            optionFilterProp="label"
            placeholder="选择评审人（可留空）"
            options={members.map((m) => ({ value: m.user_id, label: m.name ?? m.account ?? m.user_id }))} />
        </div>
        {err && <Alert type="error" showIcon data-testid="review-save-error" message={err} />}
      </Space>
    </ModalShell>
  );
}

/** 取数轴：模块 / 关键词 / 标签 / 状态 / 三个「我」的开关 / 关注的 / 高级条件 / 页码。 */
type ReviewsQuery = {
  pid: string;
  selected: string | null;
  unfiled: boolean;
  keyword: string;
  tagKw: string;
  status: string | undefined;
  createdByMe: boolean;
  reviewingMe: boolean;
  myTodo: boolean;
  followedOnly: boolean;
  filter: FilterDoc;
  current: number;
  pageSize: number;
};

function ReviewsList() {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "review:review:create");
  const canDelete = can(perms, "review:review:delete");
  // D334：关注与批量移动都是写副作用，与后端 review_follow / review_batch_move 同源
  // （刻意不借 review:review:read——只读角色不该改关注行）。
  const canUpdate = can(perms, "review:review:update");
  const canModuleCreate = can(perms, "review:module:create");
  const canModuleDelete = can(perms, "review:module:delete");
  // D733：≤1200px 左树收成抽屉入口（口径同 api / scenes / functionalCases / files）。
  const narrow = useNarrowLayout();
  const [treeDrawerOpen, setTreeDrawerOpen] = useState(false);

  const [tree, setTree] = useState<ReviewModuleNode[]>([]);
  const [recycled, setRecycled] = useState<ReviewModuleNode[]>([]);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [inRecycled, setInRecycled] = useState(false);
  // D1531：左树「未分类」是视图入口不是模块节点——与 selected 互斥，后端 unfiled_only=true
  // （module_id IS NULL）。哨兵 "__unfiled__" 只活在树组件里，绝不上线（同 uiCases/adbCases 先例）。
  const [unfiled, setUnfiled] = useState(false);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [kwDraft, setKwDraft] = useState("");
  const [keyword, setKeyword] = useState("");
  // D291：标签精确筛选——草稿框与已提交值分开，回车/清空才进 load（与计划页同款）。
  const [tagDraft, setTagDraft] = useState("");
  const [tagKw, setTagKw] = useState("");
  const [status, setStatus] = useState<string | undefined>();
  const [createdByMe, setCreatedByMe] = useState(false);
  const [reviewingMe, setReviewingMe] = useState(false);
  const [myTodo, setMyTodo] = useState(false);
  // D221：高级搜索条件 + 列偏好（键 case_review，与后端 view_type 同字）。条件与左树模块、
  // 关键词、状态、我相关三开关并行（后端同一个 WHERE），不是替代关系。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs("case_review",
    REVIEW_COL_CHOICES.map((c) => c.key));
  const [createOpen, setCreateOpen] = useState(false);
  // 0125：编辑评审（复用同一表单弹窗，编辑态不重复拉用例列表）。
  const [editing, setEditing] = useState<ReviewRow | null>(null);
  // D826：窄档收列的两个断点（都只用来算 shownCols 的列集）。narrowCols = ≤1439
  // （useNarrowColumns，桌面默认列之外再收 project/creator）；narrow = ≤1200
  // （useNarrowLayout，再收评审人 reviewer_count）。jsdom 的 matchMedia 桩恒 false，
  // 组件测试看到的仍是桌面列集。计算见下方 shownCols。
  const narrowCols = useNarrowColumns();
  const [del, setDel] = useState<ReviewRow | null>(null);
  const [delName, setDelName] = useState("");
  const [deleting, setDeleting] = useState(false);
  // D334：视图轴「我关注的」+ 关注/取关 + 批量移模块。
  const [followedOnly, setFollowedOnly] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  // D395：表头「选择所有数据 / 选择可见数据」（与场景页 D291 同口径）。
  // 筛选指纹判定是否换了筛选——变了就退出全选模式，不拿旧条件的 id 批量移动新结果集。
  const [selAll, setSelAll] = useState(false);
  const [selAllBusy, setSelAllBusy] = useState(false);
  const selAllRef = useRef(false);
  const selAllSigRef = useRef("");
  const [moveOpen, setMoveOpen] = useState(false);
  // "__unfiled__" = 移到未分类（后端 module_id=null）；回收站里的模块不是合法落点，
  // 所以候选只列正常树 —— 后端 review_batch_move 也会 404 拒掉回收模块。
  const [moveTarget, setMoveTarget] = useState<string>("__unfiled__");
  const [moving, setMoving] = useState(false);
  // 八个筛选件（2 个输入 + 状态下拉 + 4 个「我」的开关）平铺约 760px，
  // 与三件套同一行必然折两行；收进「筛选」层，按钮上显示生效条数。
  const quickActive = [!!keyword, !!tagKw, !!status, createdByMe, reviewingMe, myTodo, followedOnly]
    .filter(Boolean).length;
  const resetQuick = (): void => {
    setKwDraft(""); setKeyword(""); setTagDraft(""); setTagKw("");
    setStatus(undefined);
    setCreatedByMe(false); setReviewingMe(false); setMyTodo(false); setFollowedOnly(false);
    setCurrent(1);
  };

  const loadTree = useCallback(async () => {
    setTreeError(null);
    try {
      const t = await reviewApi.tree(pid, inRecycled);
      setTree(t.tree); setRecycled(t.recycled);
    } catch (e) {
      setTree([]); setRecycled([]);
      setTreeError(e instanceof ApiErr ? e.message : "评审模块加载失败");
    }
  }, [pid, inRecycled]);
  useEffect(() => { void loadTree(); }, [loadTree]);

  // D724：MS「所属模块」列画模块全路径（同 plans.tsx 的 modulePathMap 拼法）。
  // ReviewModuleNode 没有 path 字段，前端按 "/" + name 递归拼；树没取到或模块已删 → 查不到，画「—」。
  const modulePathMap = useMemo(() => {
    const map = new Map<string, string>();
    const walk = (nodes: ReviewModuleNode[], prefix: string): void => {
      for (const n of nodes) {
        const path = prefix + "/" + n.name;
        map.set(n.id, path);
        walk(n.children ?? [], path);
      }
    };
    walk(tree, "");
    return map;
  }, [tree]);

  useEffect(() => {
    void (async () => {
      try {
        const r = await get<{ items: MemberRow[] }>("/projects/" + encodeURIComponent(pid) + "/members",
          { silent: true });
        setMembers(r.items);
      } catch { setMembers([]); }
    })();
  }, [pid]);

  // 取数交给 shared/useServerList（Batch 1，2026-12-08）：请求形状与既有口径逐字一致。
  const query = useMemo<ReviewsQuery>(() => ({
    pid, selected, keyword, tagKw, status, createdByMe, reviewingMe, myTodo,
    unfiled, followedOnly, filter: advFilter, current, pageSize,
  }), [pid, selected, unfiled, keyword, tagKw, status, createdByMe, reviewingMe, myTodo,
    followedOnly, advFilter, current, pageSize]);

  /** D395：列表条件的唯一组装点——列表取数与「选择所有数据」的翻页拉取共用。
   *  axes 由调用方给（列表取数传自己的 query 快照，全选翻页传当前 state 的同构对象）。 */
  const buildListQuery = useCallback((sizeArg: number, currentArg: number, axes: ReviewsQuery) => ({
    project_id: axes.pid,
    // D1531：未分类与模块互斥，只发一个；哨兵不出现在请求里。
    ...(axes.unfiled ? { unfiled_only: true } : { module_id: axes.selected ?? undefined }),
    keyword: axes.keyword || undefined,
    status: axes.status, created_by_me: axes.createdByMe || undefined,
    reviewing_me: axes.reviewingMe || undefined, my_todo: axes.myTodo || undefined,
    followed_by_me: axes.followedOnly || undefined,
    tag: axes.tagKw.trim() || undefined, current: currentArg, size: sizeArg,
    // D221：空条件整个参数不上线（后端把空串读成「没筛选」只是兜底）
    filter: isFilterEmpty(axes.filter) ? undefined : JSON.stringify(axes.filter),
  }), []);
  /** 筛选指纹：全选模式只对「按下全选时的那套条件」负责；任何筛选变化都退出。 */
  const filterSig = JSON.stringify([pid, selected, keyword, tagKw, status, createdByMe, reviewingMe,
    unfiled, myTodo, followedOnly, isFilterEmpty(advFilter) ? null : advFilter]);
  /** D417：空态要说「是被筛空的还是真没有」，判据只能有一套——轴与 `buildListQuery`
   *  逐条对齐，读**已提交**值（kwDraft/tagDraft 是草稿，不参与归因）。
   *  以前 variant 只看 followedOnly/keyword/advFilter 三轴，选中模块或状态筛空时嘴上说
   *  「还没有评审」＝把有筛选说成没筛选。 */
  const isFiltered = Boolean(selected) || Boolean(keyword) || Boolean(tagKw.trim())
    || unfiled || Boolean(status) || createdByMe || reviewingMe || myTodo || followedOnly
    || !isFilterEmpty(advFilter);
  /** 「清除筛选」摘掉 `isFiltered` 看过的一切，含高级搜索与左树选中——只清快捷那半会让
   *  按钮按下去表格还是空。 */
  const clearAllFilters = (): void => {
    resetQuick();
    setSelected(null);
    setUnfiled(false);
    setAdvFilter(emptyFilter());
  };

  // D395：换筛选 = 换集合，退出全选模式并清空；同筛选下翻页保留跨页全量。
  // 从旧 load 里搬出来单独成 effect：它只依赖筛选指纹，不该跟取数成败绑定。
  useEffect(() => {
    if (selAllRef.current && selAllSigRef.current !== filterSig) {
      selAllRef.current = false;
      setSelAll(false);
      setChecked([]);
    }
  }, [filterSig]);

  const { rows, total, loading, error: loadError, reload, setRows } = useServerList({
    query,
    load: async (q) => {
      const r = await reviewApi.list(buildListQuery(q.pageSize, q.current, q));
      return { items: r.items, total: r.total ?? null };
    },
    errorText: "评审列表加载失败",
  });

  // D334：关注/取关以服务端回执为准（回执的 follower_count 是操作后现查的行数）。
  // 不做「先翻本地旗标、失败再翻回来」的乐观更新：两个人同时点星时数字会各说各话。
  async function toggleFollow(r: ReviewRow): Promise<void> {
    try {
      const out = r.followed ? await reviewApi.unfollow(pid, r.id) : await reviewApi.follow(pid, r.id);
      if (followedOnly && !out.following) {
        await reload(); // 「我关注的」视图里取关 = 这行不该再在桌上
      } else {
        setRows((prev) => prev.map((x) => (x.id === r.id ? { ...x, followed: out.following } : x)));
      }
    } catch { /* client 已 toast */ }
  }

  // ── D395：表头全选范围（复刻 MS「选择所有数据 / 选择可见数据」）───────────────
  /** 只选当前页（MS 的「选择可见数据」） */
  function pickVisible(on: boolean): void {
    selAllRef.current = false;
    setSelAll(false);
    setChecked(on ? rows.map((r) => r.id) : []);
  }
  async function selectAllData(): Promise<void> {
    setSelAllBusy(true);
    try {
      const { ids, truncated } = await fetchAllIds(
        async (cur) => {
          const page = await reviewApi.list(buildListQuery(200, cur, query));
          return { items: page.items, total: page.total ?? null };
        },
        (r) => r.id,
      );
      selAllRef.current = true;
      selAllSigRef.current = filterSig;
      setSelAll(true);
      setChecked(ids);
      if (truncated) message.warning("一次最多全选 " + MAX_SELECT_ALL + " 条，请先用筛选缩小范围");
      else message.success("已选择当前筛选下的 " + ids.length + " 个评审");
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
    setChecked([]);
  }

  async function submitMove(): Promise<void> {
    setMoving(true);
    try {
      const r = await reviewApi.batchMove(pid, checked,
        moveTarget === "__unfiled__" ? null : moveTarget);
      message.success("已移动 " + r.moved + " 个评审");
      setMoveOpen(false); clearSel();
      await Promise.all([reload(), loadTree()]);
    } catch { /* client 已 toast（404 整批不动等原话） */ }
    finally { setMoving(false); }
  }

  async function submitDelete(): Promise<void> {
    if (!del) return;
    setDeleting(true);
    try {
      await reviewApi.remove(pid, del.id, delName);
      message.success("评审已删除");
      setDel(null); setDelName("");
      await reload();
    } catch { /* toast */ } finally { setDeleting(false); }
  }

  // 批量入口（2026-12-11 业主口径）：不再插一条横条，收进行首竖排 ⋮ 的小弹窗。
  // 评审没有回收站，所以只有「批量移动」一个动作（不照抄接口页那几条）。
  const reviewBatchMenu: BatchMenuSpec | null = !canUpdate || checked.length === 0 ? null : {
    count: checked.length,
    scope: selAll ? "all" : "page",
    busy: moving,
    onClear: clearSel,
    testId: "review-batch-bar",
    actions: [
      { key: "move", label: "批量移动", testId: "review-batch-move",
        onClick: () => { setMoveTarget("__unfiled__"); setMoveOpen(true); } },
    ],
  };

  // D826：列定义按 MS 用例评审列表的表头顺序排列（1440 实测：评审名称 / 评审人 / 所属项目 /
  // 所属模块 / 创建人 / 状态 / 创建时间 / 截止时间 / 标签 / 用例数 / 通过率 / 操作）。
  // 桌面默认显示前 6 个数据列 + 操作列（+ 勾选列 = 8 格，不超首屏 ≤8 上限）；其余 9 列 defaultHidden，
  // 可在列设置里勾回。
  const allCols: NonNullable<AdminTableProps<ReviewRow>["columns"]> = [
            // D760：名称列无 width，盈余全给它是靠 table-layout:fixed；但 antd 默认不裁文本，
            // 长中文名会在 flex 格子里折成 5 行（1440 实测 103px 行高）。用 td 级 ellipsis 会把
            // 同行关注星一起裁掉（实测星消失），所以改成「链接 flex:1 单行省略 + 星 flexShrink:0」。
            { title: "评审名称", key: "name", dataIndex: "name", ellipsis: true, render: (v: string, r) => (
              <div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
                <Typography.Link data-testid="review-row-open" onClick={() => nav("/reviews/" + r.id)}
                  title={v}
                  style={{ minWidth: 0, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  <span data-testid="review-row-name">{v}</span>
                </Typography.Link>
                {/* D334：星是「我自己」的开关，幂等，颜色只反映服务端回执。
                    权限按 review:review:update（与 review_follow 同源，不借读位）。 */}
                {canUpdate && (
                  <Button type="text" size="small" data-testid={"review-follow-" + r.id}
                    data-followed={r.followed ? "1" : "0"}
                    aria-label={r.followed ? "取消关注" : "关注"}
                    onClick={() => void toggleFollow(r)}
                    style={{ flexShrink: 0 }}
                    icon={<StarOutlined
                      style={r.followed ? { color: "#faad14" } : { color: "#bfbfbf" }} />} />
                )}
              </div>) },
            // D724：MS 的「评审人」列画姓名（reviewer_names 去重列表）；没给姓名的旧数据画「—」。
            // D828：80 宽实测「系统管理员」被折成 2 行、「演示项目管理员、系统管理员」折成 4 行
            // （整行 99px）。加宽到 96 让单个姓名放得下，并加 ellipsis 单行省略；
            // onCell title 让被省略的多人姓名悬停可读。
            { title: "评审人", key: "reviewer_count", width: 96, ellipsis: true,
              onCell: (r: ReviewRow) => ({ title: r.reviewer_names?.length ? r.reviewer_names.join("、") : "—" }),
              render: (_: unknown, r: ReviewRow) =>
                r.reviewer_names?.length ? r.reviewer_names.join("、") : "—" },
            // D724：按 MS 用例评审列表补齐的归属列。D826 起「所属项目/所属模块」默认显示。
            { title: "所属项目", key: "project", width: 120, ellipsis: true,
              render: (_: unknown, r) => (project?.name
                ? <span data-testid={"reviews-project-" + r.id}>{project.name}</span>
                : <Typography.Text type="secondary" data-testid={"reviews-project-" + r.id}>—</Typography.Text>) },
            { title: "所属模块", key: "module", width: 160, ellipsis: true,
              render: (_: unknown, r: ReviewRow) => {
                const path = r.module_id ? modulePathMap.get(r.module_id) : undefined;
                return path
                  ? <span data-testid={"reviews-module-" + r.id}>{path}</span>
                  : <Typography.Text type="secondary" data-testid={"reviews-module-" + r.id}>—</Typography.Text>;
              } },
            { title: "创建人", key: "creator", width: 110,
              render: (_, r) => r.created_by_name ?? "—" },
            { title: "状态", key: "status", dataIndex: "status", width: 100, render: (v: string) => {
              const m = REVIEW_STATUS_META[v] ?? { label: v, color: "default" };
              return <Tag color={m.color}>{m.label}</Tag>;
            } },
            { title: "创建时间", key: "created", width: 150, defaultHidden: true,
              render: (_: unknown, r) => fmtTime(r.created_at, { seconds: false }) ?? "—" },
            { title: "截止时间", key: "due", width: 150, defaultHidden: true,
              render: (_: unknown, r) => fmtTime(r.end_at, { seconds: false }) ?? "—" },
            // D291：标签（最多两枚 + 溢出计数，空画「—」；与功能用例同口径）
            { title: "标签", key: "tags", width: 140, defaultHidden: true, render: (_: unknown, r: ReviewRow) => {
                if (!r.tags?.length) return <Typography.Text type="secondary"
                  data-testid={"review-tags-" + r.id}>—</Typography.Text>;
                return <Tooltip title={r.tags.join("、")}>
                  <Space size={4} data-testid={"review-tags-" + r.id}>
                    {r.tags.slice(0, 2).map((t) => <Tag key={t}>{t}</Tag>)}
                    {r.tags.length > 2 ? <Tag>+{r.tags.length - 2}</Tag> : null}
                  </Space>
                </Tooltip>;
              } },
            { title: "用例数", key: "cases", width: 80, defaultHidden: true, render: (_: unknown, r) => r.case_count },
            // D724：分母为 0 画「—」不画 0%（口径纪律：0/0 没有可信的百分比）。
            { title: "通过率", key: "rate", width: 160, defaultHidden: true, render: (_, r) => (
              r.case_count > 0 ? (
                <Space size={6}>
                  <Progress percent={r.pass_rate} size="small" style={{ width: 90 }}
                    status={r.status === "completed" && r.pass_count < r.case_count ? "exception" : "normal"} />
                  <Typography.Text className="tp-text-sm">{r.pass_count}/{r.case_count}</Typography.Text>
                </Space>
              ) : (
                <Typography.Text type="secondary" data-testid={"review-rate-" + r.id}>—</Typography.Text>
              )) },
            { title: "阶段", key: "stage", dataIndex: "stage", width: 100, defaultHidden: true,
              render: (v: string | undefined, r) => {
                const code = v || (r.status === "completed" ? "completed"
                  : r.status === "in_review" ? "underway" : "prepare");
                const m = REVIEW_STAGE_META[code] ?? { label: code, color: "default" };
                return <Tag color={m.color}>{m.label}</Tag>;
              } },
            { title: "规则", key: "pass_rule", dataIndex: "pass_rule", width: 100, defaultHidden: true,
              render: (v: string) => (
              <Tag>{v === "multiple" ? "多人" : "单人"}</Tag>) },
            { title: "更新时间", key: "upd", width: 140, defaultHidden: true, render: (_, r) => (
              <Typography.Text type="secondary" className="tp-text-sm">
                {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
              </Typography.Text>) },
            { title: "ID", key: "num", dataIndex: "num", width: 90, defaultHidden: true },
            // D760：MS 原版 operator-width 220 是给三个常驻圆形图标留的；这里只有编辑/删除两枚，
            // 220 会在 1440 下把无宽度的「评审名称」挤到 60px（换行成「评审\n名称」），1024 更会竖排。
            // 收到 140（仍 ≤ 契约白名单 MS_OPS_WIDTH 220）：两枚 28px 圆形加间距足够，名称列吃回 80px。
            { title: "操作", key: "ops", width: 140, fixed: "right", render: (_, r) => {
              const ops: RowOperatorItem[] = [
                ...(canUpdate ? [{
                  key: "edit", label: "编辑", icon: <EditOutlined />, tone: "primary" as const,
                  testId: "review-edit", onClick: () => setEditing(r),
                }] : []),
                ...(canDelete ? [{
                  key: "del", label: "删除", icon: <DeleteOutlined />, tone: "danger" as const,
                  testId: "review-del", onClick: () => { setDel(r); setDelName(""); },
                }] : []),
              ];
              return <RowActions testId="caseReviews-row-actions" operators={ops} />;
            } },
  ];
  // D826 窄档收列（口径同 uiCases/performanceCases 的 NARROW_SUPERSET）。
  // R2 D828 实测（3 条评审：长名/两人评审/空评审人）：评审人列 80 会让「系统管理员」折 2 行、
  // 「演示项目管理员、系统管理员」折 4 行（整行 99px）→ 评审人 96 + ellipsis 单行（title 悬停看全名），
  // 所属模块 180→160 腾出这 16px。
  // 桌面默认固定宽 = 评审人96+所属项目120+所属模块160+创建人110+状态100+操作140 = 726，
  // 再加勾选列 88 = 814；1440 展开态实测容器 942 ⇒ 评审名称 128 可用。
  // ≤1439 时容器实测 1280 展开 782 / 1152 展开 822 / 1024 展开 694 / 1024 折叠 800，
  // 814 装不下 ⇒ 先收桌面已默认收起的 9 列（本来就不占宽，只是补齐口径），再额外收
  // 「所属项目」120 + 「创建人」110 ⇒ 固定 586；1024 展开 694 − 586 = 108 仍不够 ⇒
  // ≤1200 再收「评审人」96 ⇒ 固定 490，1024 展开 694 时评审名称仍有 204（实测 206）。
  // 真浏览器四档两态实测见 web/.tmp/track/measure-rv.mjs 与 rv-measure.jsonl。
  const shownCols = narrowCols
    ? allCols.filter((c) => c.key !== "num" && c.key !== "stage" && c.key !== "rate"
      && c.key !== "pass_rule" && c.key !== "tags" && c.key !== "cases" && c.key !== "created"
      && c.key !== "due" && c.key !== "upd" && c.key !== "project" && c.key !== "creator"
      && (!narrow || c.key !== "reviewer_count"))
    : allCols;

  // D733：左树抽成变量——桌面放 288 列，窄屏放 Drawer，同一份配置。
  const treeNode = (
          <Card size="small">
          <ModuleTree projectId={pid} tree={toModNodes(tree)} recycled={toModNodes(recycled)}
            inRecycled={inRecycled}
            onToggleRecycled={(v) => { setInRecycled(v); setSelected(null); setUnfiled(false); }}
            selected={selected} onSelect={(id) => { setSelected(id); setUnfiled(false); setCurrent(1); }}
            unfiledLabel="未分类" unfiledSelected={unfiled}
            onSelectUnfiled={() => { setSelected(null); setUnfiled(true); setCurrent(1); }}
            onChanged={() => { void loadTree(); void reload(); }}
            canManage={canModuleDelete} canCreate={canModuleCreate}
            apiBase="/case-review-modules" allLabel="全部评审" noun="评审"
              totalCount={total}
            loadError={treeError}
            countTip="徽标是该模块直属的评审数（不含子模块）"
            deleteHint="模块下还有子模块或评审时会被拒绝（409）；请先移走或回收它们。" />
          </Card>
  );

  return (
    <div className="tp-fill tp-tree-page">
      {/* D733：两栏口径同 api.tsx——左树整列 + 右列列表面板，白底外壳与带页签页一致。 */}
      <MasterDetailRow
        sideWidth={narrow ? 120 : 288}
        sideStyle={narrow ? { marginBottom: 8 } : undefined}
        resizable={!narrow} sideStorageKey="case-reviews.tree.width" projectId={pid}
        dragLabel="调整模块树宽度"
        side={narrow ? (
          <>
            <Button data-testid="case-reviews-tree-drawer-open" onClick={() => setTreeDrawerOpen(true)}>模块树</Button>
            <Drawer title="模块树" placement="left" width="min(320px, 90vw)"
              open={treeDrawerOpen} onClose={() => setTreeDrawerOpen(false)} destroyOnHidden>
              {treeNode}
            </Drawer>
          </>
        ) : treeNode}
      >
        <ListPanel toolbar={(<>
          {/* D221：D47-a 三件套（视图保存 / 高级搜索 / 列设置）铺到评审页，与本页
              快捷筛选同一条线（2026-11-26 统一）：筛选在左、动作在右。 */}
          <ListToolbar
            projectId={pid} viewType="case_review"
            filter={advFilter} onFilterChange={(f) => { setAdvFilter(f); setCurrent(1); }}
            allColumns={REVIEW_COL_CHOICES}
            columnPref={colPref} onColumnPrefChange={setColPref}
            canSaveView canDeleteView
            filtersCollapsible activeFilterCount={quickActive} onResetFilters={resetQuick}
            /* 名称搜索常驻可见（不放 filters 槽）：藏进「筛选」弹层等于没有。 */
            lead={(
              <Input.Search data-testid="review-filter-keyword" allowClear placeholder="评审名称/描述"
                style={{ width: 200 }} value={kwDraft} onChange={(e) => setKwDraft(e.target.value)}
                onSearch={() => { setKeyword(kwDraft.trim()); setCurrent(1); }} />
            )}
            valueOptions={{
              pass_rule: [{ value: "single", label: "单人通过" },
                          { value: "multiple", label: "多人通过" }],
              created_by: members.map((m) => ({ value: m.user_id,
                                                label: m.name ?? m.account ?? m.user_id })),
            }}
            filters={(<>
              <Input.Search data-testid="review-filter-tag" allowClear placeholder="标签（精确）"
                style={{ width: 160 }} value={tagDraft} onChange={(e) => setTagDraft(e.target.value)}
                onSearch={() => { setTagKw(tagDraft.trim()); setCurrent(1); }} />
              <Select allowClear placeholder="状态" style={{ width: 120 }} value={status}
                options={Object.entries(REVIEW_STATUS_META).map(([value, m]) => ({ value, label: m.label }))}
                onChange={(v) => { setStatus(v); setCurrent(1); }} />
              <Checkbox checked={createdByMe} onChange={(e) => { setCreatedByMe(e.target.checked); setCurrent(1); }}>
                我创建的
              </Checkbox>
              <Checkbox checked={reviewingMe} onChange={(e) => { setReviewingMe(e.target.checked); setCurrent(1); }}>
                我评审的
              </Checkbox>
              <Checkbox checked={myTodo} onChange={(e) => { setMyTodo(e.target.checked); setCurrent(1); }}>
                我的待办
              </Checkbox>
              {/* D334：第四个「我」的视图开关。与上面三个同族（问的是「我和这一行的关系」），
                  所以它进顶层参数而不是高级搜索条件组——理由见 reviewApi.list 的注释。 */}
              <Checkbox data-testid="review-followed-only" checked={followedOnly}
                onChange={(e) => { setFollowedOnly(e.target.checked); setCurrent(1); }}>
                我关注的
              </Checkbox>
            </>)}
            extra={(<>
              {/* 动作在右（接口页口径）：刷新是次要动作只留图标，主按钮「创建用例评审」恒在最右。 */}
              <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
                data-testid="review-reload" onClick={() => { void reload(); void loadTree(); }} /></Tooltip>
              {canCreate && (
                <Button type="primary" icon={<PlusOutlined />} data-testid="review-new"
                  onClick={() => setCreateOpen(true)}>
                  创建用例评审
                </Button>
              )}
            </>)} />
          {/* D334 批量条：只在有 update 权限且选中了行时出现。评审没有回收站，所以这条
              子只有「批量移动」一个动作，不照抄接口页那四条。
              2026-12-03 §4.2：裸 Space 换成 BulkBar——计数文案原样留在 pageLabel/allLabel，
              关闭钮与「取消选择」同义，选择状态至少有一处标准落点。 */}
          {loadError && <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="review-load-error"
            message="评审列表加载失败" description={loadError} />}
        </>)}>
        <AdminTable<ReviewRow> rowKey="id" loading={loading} dataSource={rows} pagination={false}
          batchMenu={reviewBatchMenu}
          rowSelection={canUpdate ? {
            selectedRowKeys: checked,
            // D395：手动勾/取消 = 退出「所有数据」模式
            onChange: (keys) => { selAllRef.current = false; setSelAll(false); setChecked(keys.map(String)); },
            preserveSelectedRowKeys: false,
            columnWidth: SELECT_COL_WIDTH_SCOPE,
            columnTitle: (
              <SelectScopeTitle testIdPrefix="review"
                allSelected={selAll}
                pageAll={rows.length > 0 && rows.every((r) => checked.includes(r.id))}
                pageSome={rows.some((r) => checked.includes(r.id))}
                visibleCount={rows.length} totalCount={total} busy={selAllBusy}
                onToggle={(on) => pickVisible(on)}
                onPickVisible={(on) => pickVisible(on)}
                onSelectAll={() => void selectAllData()} />
            ),
          } : undefined}
          locale={{ emptyText: loadError ? (
            <EmptyState variant="error" title="评审列表没取到" desc="以上方的失败提示为准。"
              primary={<Button size="small" onClick={() => void reload()}>重试</Button>} />
          ) : (
            // D417（规范 §8）：空态自带主行动。「你还没关注任何评审」那句原样保留——
            // 它指的星标在 DOM 里（读权限就有），不是假门，而且是既有测试锚定的口径。
            // 「清除筛选」不看新建权限：把自己筛空的人未必有建权，摘条件是读动作。
            <EmptyState
              variant={isFiltered ? "filtered" : "first"}
              title={followedOnly ? "你还没关注任何评审（点行名左侧的星标关注）"
                : isFiltered ? "当前筛选下没有评审，换个条件或清掉筛选看看"
                  : "还没有评审"}
              primary={isFiltered ? (
                <Button size="small" data-testid="review-empty-clear"
                  onClick={clearAllFilters}>清除筛选</Button>
              ) : canCreate ? (
                <Button type="primary" icon={<PlusOutlined />} data-testid="review-new-empty"
                  onClick={() => setCreateOpen(true)}>创建用例评审</Button>
              ) : undefined} />
          ) }}
          columns={applyColumnPrefs(shownCols, colPref)}
          cardFooter={(
            <div className="tp-cardfoot">
              <Typography.Text type="secondary" className="tp-cardfoot-note tp-text-sm">
                {loadError ? "本次列表加载失败，本行计数不作数" : ""}
                通过率与状态由评审内用例结论实时聚合
              </Typography.Text>
              <ListPager current={current} pageSize={pageSize} total={total}
                onPage={setCurrent} onPageSize={(s) => { setPageSize(s); setCurrent(1); }} />
            </div>
          )}
        />
        </ListPanel>

        <CreateReviewModal open={createOpen || editing !== null} projectId={pid}
          modules={tree} members={members} editing={editing}
          onClose={() => { setCreateOpen(false); setEditing(null); }}
          onSaved={(id) => {
            void reload(); void loadTree();
            // D296：新建完直接进详情页 —— 那里才是「规划&执行」发生的地方。
            // 编辑态保存后留在列表页刷新，不跳详情。
            if (id && !editing) nav("/reviews/" + id);
          }} />

        <ModalShell centered open={del !== null} onCancel={() => { setDel(null); setDelName(""); }}
          size="sm" title="删除评审？" okText="我已确认，删除" cancelText="取消"
          okButtonProps={{ danger: true, disabled: delName !== (del?.name ?? ""), loading: deleting }}
          onOk={() => void submitDelete()}>
          <Typography.Paragraph>
            「{del?.name}」及其全部关联、评审人与结论历史将被物理删除，<Typography.Text strong>无法恢复</Typography.Text>。
          </Typography.Paragraph>
          <Input data-testid="review-del-confirm" value={delName} autoFocus
            placeholder={del?.name} onChange={(e) => setDelName(e.target.value)} />
        </ModalShell>

        {/* D334 批量移动：落点候选只有「正常树 + 未分类」，回收站模块不在候选里
            （后端 review_batch_move 也会 404 拒掉）。文案说清全有或全无。 */}
        <Modal centered open={moveOpen} title={"移动 " + checked.length + " 个评审到哪个模块？"}
          okText="移动" cancelText="取消" confirmLoading={moving} destroyOnHidden
          okButtonProps={{ "data-testid": "review-move-ok" }}
          onOk={() => void submitMove()} onCancel={() => setMoveOpen(false)}>
          <Typography.Paragraph type="secondary" className="tp-text-sm">
            全有或全无：只要有一个评审不存在或不属于本项目，整批都不会移动。
          </Typography.Paragraph>
          <Select data-testid="review-move-target" style={{ width: "100%" }} value={moveTarget}
            onChange={setMoveTarget}
            options={[{ value: "__unfiled__", label: "未分类" }, ...flattenModules(tree)]} />
        </Modal>
      </MasterDetailRow>
    </div>
  );
}

export default function CaseReviewsPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-case-reviews" className="tp-fill-stack">
      <PageHead title="用例评审"
        desc="把功能用例放进评审、分派评审人、提交结论；状态与通过率由结论实时聚合。" />
      <ProjectGate>{project ? <ReviewsList /> : null}</ProjectGate>
    </div>
  );
}

export { flattenModules };
