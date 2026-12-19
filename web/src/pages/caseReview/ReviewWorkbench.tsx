// 评审工作台（F-6，P0）：评审人第一次能「看着用例」下结论。
//
// 病灶：旧入口打开的是 size="sm" 的小弹窗（`caseReviewDetail.tsx:40` 的 SubmitModal，
// :51 写死 size="sm"，里面只有一个结论 Select + 一个意见 TextArea）——对着一个标题都
// 看不全的框点「通过」是盖章，不是评审。本组件左看用例、右下结论、可连续评审不离开。
//
// 读面：四条全都已存在，**前端编排，不新建聚合端点**（与本仓 F-10 同一路线，裁定原文
// 写在 `api/references.ts:1-10`）：
//   · 基本信息 + 前置 + 步骤 + 备注 → functionalApi.getCase（`api/functional.ts:316`）
//   · 关联缺陷 → functionalApi.defectLinks（`api/functional.ts:385`）
//   · 前后置依赖 → functionalApi.relations（`api/functional.ts:371`）
//   · 附件 → fileApi.attachments（`api/filelib.ts:115`）
// perm 逐字核在后端源码：defect-links 挂 functional:case:read
// （`backend/app/modules/functional/services.py:1921`）、relations 同
// （同文件 `:1326`）、附件挂 file:attachment:read
// （`backend/app/modules/filelib/services.py:613`）。
// 结论提交走 reviewApi.submit（`api/review.ts:231-234`），回执是服务端现查的 ReviewCaseRow。
//
// 队列裁定（计划 §2）：**打开工作台时页面上这一页的用例行、按当前顺序**，不重新拉、不跨页。
// 评审人是从他正看着的这张表点进来的，队列与他眼见的顺序一致才是他理解的「下一条」；
// 跨页拉全量会让「第 3 条」和他刚看到的那 20 行对不上——两套顺序 = 两个真相。
// 所以所有计数句子的分母都写明是「本页」（本仓口径：「共 N 条」只用于服务端 total）。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { Alert, Button, Input, Popover, Radio, Space, Table, Tag, Typography, message } from "antd";
import ModalShell from "../../ui/ModalShell";
import EmptyState from "../../ui/EmptyState";
import { ApiErr } from "../../api/client";
import { fileApi, fmtSize, type Attachment } from "../../api/filelib";
import {
  caseStatusLabel, functionalApi,
  type CaseDefectLink, type CaseDetail, type CaseRelationItem, type CaseStep,
  type FunctionalModuleNode,
} from "../../api/functional";
import {
  reviewApi, ACTION_LABEL, RESULT_META, type ReviewCaseRow, type ReviewResultRow,
} from "../../api/review";
import { statusMeta } from "../../api/defect";
import { moduleNameMap } from "../functionalCases";
import ReviewCaseComments from "../../ui/ReviewCaseComments";
import { fmtTime } from "../../shared/timefmt";
import { NO_DATA } from "../../shared/numfmt";

type Action = "suggestion" | "pass" | "fail";

/** 结论词表：复用旧弹窗那三个词（`caseReviewDetail.tsx:61-63`），不另造一套。
 *  顺序按「最常用的排最前」——Radio 要一眼看全，这正是换掉 Select 的全部理由。 */
const ACTION_OPTIONS: Array<{ value: Action; label: string }> = [
  { value: "pass", label: "通过" },
  { value: "fail", label: "不通过" },
  { value: "suggestion", label: "建议（不结论）" },
];

/** 优先级色与用例详情/列表同款手抄（`pages/functionalCaseDetail.tsx:45` 同一张表）。 */
const PRIO_COLOR: Record<string, string> = { P0: "red", P1: "volcano", P2: "blue", P3: "default" };

/** 一条从属读面的四态。`ok` 与 `err` 是两句不同的话：
 *  · `ok` + items=[] = 取到了、真的没有 ⇒ 说「这个用例没有附件」。
 *  · `err` = 没取到 ⇒ 说「不代表没有」。**画成空态就是对数据下结论**。
 *  · `locked` = 403 无权限 ⇒ 说缺哪一位。它和 `err` 必须分开：「加载失败」与「没权限」
 *    是两件事，混成一句会让人去刷一台好好的服务，或去问一个根本没开的权限。
 *  `pending` 覆盖「还没问」与「问了没答」两种：画面上一句「加载中」对两者都诚实，
 *  而拆成两态只会多一个没有任何文案能区分的分支。 */
type Axis<T> = { phase: "pending" | "ok" | "err" | "locked"; items: T[]; err: string | null };

const AXIS_ERR = {
  defects: "关联缺陷没取到——不代表没有关联，刷新或重试本卡片",
  relations: "依赖关系没取到——不代表没有前后置，刷新或重试本卡片",
  attachments: "附件没取到——不代表没有附件，刷新或重试本卡片",
} as const;

/** 403 的说法单独一张表，不复用 AXIS_ERR：**「加载失败」与「没权限」是两句话**
 *  （三态口径）。这里也不写「不代表没有关联」——无权限时确实说不出有没有，
 *  而「重试」对无权限毫无意义，所以下面 locked 腿连重试钮都不渲染（不渲染而不是置灰）。 */
const AXIS_LOCKED = {
  defects: "关联缺陷这一项你看不了。",
  relations: "依赖关系这一项你看不了。",
  attachments: "附件这一项你看不了。",
} as const;

const idleAxis = <T,>(): Axis<T> => ({ phase: "pending", items: [], err: null });

/** 把一条回执合进一份队列。**行身份只许有一套合并规则**：父层 `caseReviewDetail.tsx:596`
 *  认的是 `x.case_id === r.case_id`，这里按下标合并就是两套顺序两个真相（父层的序与本地的序
 *  只要有一次不一致——中间插了行、回流的是另一份投影——结论就落到别人头上）。 */
function mergeRow(q: ReviewCaseRow[], merged: ReviewCaseRow): ReviewCaseRow[] {
  return q.map((x) => (x.case_id === merged.case_id ? merged : x));
}

/** 从 from **之后**找下一条待评审的下标；没有则 -1。只往后扫是刻意的：光标该单调往前走。
 *  已不存在的行**不算待评审**（它评不了，停在上面会让人以为还能做什么），但它照样画得出来
 *  （见 rw-case-gone）——所以不是静默跳过。
 *
 *  注意它回答的**只是**「光标之后还有没有待评审的」，别拿它当「本页评完了」：从队列中间
 *  进场（行入口把 startIndex 定在这一行）时后面扫完了前面可能还剩一堆。submit 里数的是
 *  整条队列的剩余条数，两件事别再合回去。 */
function nextPendingIn(q: ReviewCaseRow[], from: number): number {
  for (let i = from + 1; i < q.length; i += 1) {
    if (q[i].result === "pending") return i;
  }
  return -1;
}

/** 主读面（整条用例）的四态。`pending` 覆盖「还没问」与「问了没答」：画面上「加载中」
 *  对两者都诚实，拆成两态只会多一个没有任何文案能区分的分支。 */
type Main =
  | { kind: "none" }                                   // 这一条没有内容可展示（用例已删 / 队列空）
  | { kind: "pending" }
  | { kind: "error"; message: string }
  | { kind: "locked"; message: string }                // 403：没权限，不是没取到
  | { kind: "ready"; detail: CaseDetail };

/** 「当前这条用例的全部内容」= 主读面 + 三条从属轴 + 这份数据属于哪条用例（owner）。
 *
 *  为什么合成一个 state 而不是四份：上一条/下一条切走时旧数据还留在 state 里，分四份存
 *  就会在换行那一帧把 A 的缺陷、B 的步骤画在一起——**评审工具把别人的用例内容画在当前
 *  用例上是最坏的一种错**（评审人会照着它下结论）。合成一份后 owner 与内容一起翻。
 *  迟到回包同样靠 owner 挡（`patchOwner`）：只允许写回自己那一条，理由同
 *  `ui/ReferencesDrawer.tsx:146-156` 用 seq 丢弃迟到回包。 */
type Content = {
  owner: string;
  main: Main;
  defects: Axis<CaseDefectLink>;
  relations: Axis<CaseRelationItem>;
  attachments: Axis<Attachment>;
};

const emptyContent = (owner: string): Content =>
  ({ owner, main: owner ? { kind: "pending" } : { kind: "none" },
    defects: idleAxis(), relations: idleAxis(), attachments: idleAxis() });

/** 失败腿分两种话：403 = 没权限（说缺哪一位），其余 = 没取到（说「不代表没有」）。
 *  返回的 `locked` 决定画 error 还是 locked 变体。`details.perm` 是契约字段
 *  （`api/client.ts:4-14` 把后端信封的 details 原样带在 ApiErr.details 上），
 *  后端没答就不替它编一枚位名——编出来的位名会让人去申请一个根本不存在的权限。 */
function axisFailure(kind: keyof typeof AXIS_ERR, e: unknown): { locked: boolean; msg: string } {
  if (e instanceof ApiErr && e.status === 403) {
    const perm = (e.details as { perm?: string } | undefined)?.perm;
    return { locked: true,
      msg: AXIS_LOCKED[kind] + (perm ? `这一项需要「${perm}」权限，你当前没有。` : "这一项你没有查看权限。") };
  }
  return { locked: false, msg: AXIS_ERR[kind] };
}

/** 主读面的失败腿同样分两句：读不到用例本体 = 工作台整块用不了，
 *  但「服务端拒了你」和「服务端没答」要报的不是同一件事（后者重试有用，前者没有）。 */
function mainFailure(e: unknown): { locked: boolean; msg: string } {
  if (e instanceof ApiErr && e.status === 403) {
    const perm = (e.details as { perm?: string } | undefined)?.perm;
    return { locked: true,
      msg: "这条用例的内容你看不了。"
        + (perm ? `这一项需要「${perm}」权限，你当前没有。` : "这一项你没有查看权限。") };
  }
  return { locked: false, msg: e instanceof ApiErr ? e.message : "用例内容没取到" };
}

export interface ReviewWorkbenchProps {
  open: boolean;
  projectId: string;
  reviewId: string;
  /** 队列 = 打开时列表里这一页的行，顺序原样沿用（文件头队列裁定）。 */
  queue: ReviewCaseRow[];
  /** 打开时停在哪一条：行入口传这一行，页头「逐条评审」传第一条 pending。
   *  父层必须在**打开那一刻**算定并冻结，不能弹窗开着时随 rows 重算——否则提交后
   *  「第一条 pending」可能变成 0，把游标从第 7 条拽回第 1 条。 */
  startIndex: number;
  /** 0125：跨分页上一条/下一条。可选：不传时保持既有「队列=本页」语义逐字不变；
   *  传了才在到达本页边界时按当前筛选/排序拉上一页或下一页并拼接本地队列。 */
  pageInfo?: {
    current: number;
    pageSize: number;
    total: number | null;
    fetchPage: (page: number) => Promise<{ items: ReviewCaseRow[]; total: number | null }>;
  };
  /** 0125：评论页签（仅在 canComment 为 true 时渲染；缺省不改变既有页签条）。 */
  meId?: string;
  canComment?: boolean;
  /** 结论提交成功后回传服务端回执：父层用它就地更新那一行的 result，不整页重拉
   *  （重拉会把队列换成服务端序，而这里正拿这份顺序数「第 i / n 条」）。 */
  onResult: (row: ReviewCaseRow) => void;
  /** 三个从属页签的空态把手与「没写步骤」的把手都指向用例详情：写面（关联缺陷 /
   *  依赖 / 附件 / 步骤）只住在那一页，评审台只读，把手就该把人送到能改的地方。 */
  onOpenCase: (caseId: string) => void;
  /** 关窗。只负责「把弹窗收掉」。 */
  onClose: () => void;
  /** 退出工作台（**任何**一条关闭路径都算：×、遮罩、Esc、评完自动关）。
   *  通过率与「已出结论」是服务端读时聚合，父层只能重拉才知道，所以每一路都通知它——
   *  只在「评完」那一路通知会漏掉「批了 3 条就 Esc」，而那才是最常用的走法。 */
  onClosed: () => void;
}

export default function ReviewWorkbench({
  open, projectId, reviewId, queue, startIndex, pageInfo, meId, canComment,
  onResult, onOpenCase, onClose, onClosed,
}: ReviewWorkbenchProps) {
  const [index, setIndex] = useState(startIndex);
  const [action, setAction] = useState<Action>("pass");
  const [comment, setComment] = useState("");
  const [submitErr, setSubmitErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 本地队列：提交成功后按回执覆盖那一行（不重拉整页，§3.2「以回执为准」）。 */
  const [localQueue, setLocalQueue] = useState<ReviewCaseRow[]>(queue);
  /** 「最新一份已提交的队列」。submit 在 await **之后**必须读它，而不是本次渲染闭包里那份
   *  `localQueue` 快照：回执在飞的那段时间里父层完全可能把 queue 换进来（回流 effect 会
   *  setLocalQueue），拿旧快照去合并再整份写回，就会把那一次回流连行一起吞掉。
   *
   *  为什么是 useLayoutEffect 而不是渲染期赋值：渲染可以被更高优先级的更新打断后丢弃，
   *  那次渲染写进 ref 的队列**从没落地过**，submit 就会把结论合到一份不存在的队列上。
   *  layout effect 在 commit 里同步跑，「ref == 屏幕上那份」这条不变式没有窗口。
   *  初值就是 useState 的初始队列，所以第一次提交前它也已经是准的。 */
  const queueRef = useRef(localQueue);
  useLayoutEffect(() => { queueRef.current = localQueue; }, [localQueue]);
  const [content, setContent] = useState<Content>(() => emptyContent(""));
  const [modules, setModules] = useState<FunctionalModuleNode[]>([]);
  const [tab, setTab] = useState<"defects" | "relations" | "attachments" | "comments">("defects");
  // 0125：跨分页状态 + 评审历史（ReviewerStatus 浮层与评论历史）
  const [pageState, setPageState] = useState<{ current: number; total: number | null }>({
    current: pageInfo?.current ?? 1, total: pageInfo?.total ?? null,
  });
  const [pageBusy, setPageBusy] = useState(false);
  const [crossPage, setCrossPage] = useState(false);
  const extraIdsRef = useRef<Set<string>>(new Set());
  const pageInfoRef = useRef(pageInfo);
  pageInfoRef.current = pageInfo;
  const [hist, setHist] = useState<{ phase: "pending" | "ok" | "err"; rows: ReviewResultRow[] }>(
    { phase: "pending", rows: [] });

  const row = localQueue[index] ?? null;
  const caseId = row?.case_id ?? "";
  const n = localQueue.length;
  const hasPrevPage = Boolean(pageInfo && pageState.current > 1);
  const hasNextPage = Boolean(pageInfo && pageInfo.pageSize > 0
    && pageState.total !== null && pageState.current * pageInfo.pageSize < pageState.total);
  // 脏 = 「选了非默认结论 或 意见非空」（计划 §3.4 口径）。默认结论是 pass，所以只挪了
  // 单选没打字也算脏：那是一个还没落盘的判断，不是「没动过」。
  const dirty = action !== "pass" || comment.trim() !== "";

  // 父层这一页的行回流时**按 case_id 合并**，顺序与增删照父层走，但已下过结论的那条留住本地
  // 回执。三点理由：
  //   · **同一个行身份只许有一套合并规则**：父层 `caseReviewDetail.tsx:596` 认的就是
  //     `x.case_id === r.case_id`，这里若按下标合并就是两套顺序两个真相。
  //   · **不整份覆盖**：原实现是 `setLocalQueue(queue)`，`queue` 身份一变（回执也会经 onResult
  //     落回父层并重拉）就把之前每一笔合并的结果一起冲掉，等于让「刚合并的那一条」成为唯一
  //     幸存的真相。
  //   · 留住本地那条不是压过服务端：它本身就是服务端刚发回来的回执（见 submit「以回执为准」）。
  useEffect(() => {
    setLocalQueue((prev) => {
      const byId = new Map(prev.map((x) => [x.case_id, x] as const));
      const resolved = queue.map((r) => {
        const local = byId.get(r.case_id);
        return local && local.result !== "pending" ? local : r;
      });
      if (!pageInfoRef.current) return resolved;
      // 跨分页：保留跨页拉进来的额外行（extraIdsRef），并沿用 prev 顺序；父层新增的行补在末尾。
      const wanted = new Map(resolved.map((r) => [r.case_id, r] as const));
      const out: ReviewCaseRow[] = [];
      for (const p of prev) {
        if (wanted.has(p.case_id)) { out.push(wanted.get(p.case_id)!); wanted.delete(p.case_id); }
        else if (extraIdsRef.current.has(p.case_id)) out.push(p);
      }
      for (const r of resolved) if (wanted.has(r.case_id)) out.push(r);
      return out;
    });
  }, [queue]);

  // 只在 false→true 那一次定起点并清场。刻意不跟 startIndex 的后续变化：见 props 注释。
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      setIndex(startIndex);
      // 队列在这里重新取一次父层当下的那一页：上一次抽屉期间本地合并过的行不该带进下一次
      // 进场（关掉时父层已 load() 过一次，那份才是新的）。「打开时页面上这一页的行」这句
      // 队列裁定要的就是「打开那一刻」，不是「组件挂载那一刻」。
      // 这一句必须写在上面那个合并 effect **之后**：两者同帧时后写的赢，进场那帧要的正是
      // 「照抄父层」而不是「留住上一次的本地结论」。调换这两个 effect 的位置会带回旧结论。
      setLocalQueue(queue);
      extraIdsRef.current = new Set();
      setCrossPage(false);
      setPageBusy(false);
      setPageState({ current: pageInfoRef.current?.current ?? 1,
        total: pageInfoRef.current?.total ?? null });
      setAction("pass"); setComment(""); setSubmitErr(null); setTab("defects");
      setContent(emptyContent(""));
    }
    wasOpen.current = open;
  }, [open, startIndex, queue]);

  // 0125：评审历史（当前用例）——ReviewerStatus 浮层与评论历史共用这一份读面。
  useEffect(() => {
    if (!open || !caseId) { setHist({ phase: "pending", rows: [] }); return; }
    let dead = false;
    setHist({ phase: "pending", rows: [] });
    reviewApi.history(projectId, reviewId, caseId)
      .then((r) => { if (!dead) setHist({ phase: "ok", rows: r.items }); })
      .catch(() => { if (!dead) setHist({ phase: "err", rows: [] }); });
    return () => { dead = true; };
  }, [open, projectId, reviewId, caseId]);

  // 模块树只为把 module_id 说成模块名。它挂了不报错、不挡评审：那是一格装饰，
  // 而「模块 -」（NO_DATA）比「整块读不到」诚实（模块名读不到 ≠ 用例读不到）。
  useEffect(() => {
    if (!open) return;
    let dead = false;
    functionalApi.tree(projectId)
      .then((t) => { if (!dead) setModules(t.tree); })
      .catch(() => { if (!dead) setModules([]); });
    return () => { dead = true; };
  }, [open, projectId]);

  /** 唯一的写入口：只有「回包所属的那条用例仍是当前这条」时才落地。
   *  这就是 owner 闸——切走之后迟到的回包会被丢掉，而不是画在新用例上。 */
  const patchOwner = useCallback((owner: string, patch: (c: Content) => Content) => {
    setContent((c) => (c.owner === owner ? patch(c) : c));
  }, []);

  /** 失败腿落地：403 与其余分开存相位，画面才有两句话可说。 */
  const loadCase = useCallback(async (target: string) => {
    if (!target) return;
    patchOwner(target, (c) => ({ ...c, main: { kind: "pending" } }));
    try {
      const d = await functionalApi.getCase(projectId, target);
      patchOwner(target, (c) => ({ ...c, main: { kind: "ready", detail: d } }));
    } catch (e) {
      const f = mainFailure(e);
      patchOwner(target, (c) => ({ ...c,
        main: { kind: f.locked ? "locked" : "error", message: f.msg } }));
    }
  }, [projectId, patchOwner]);

  const loadDefects = useCallback(async (target: string) => {
    if (!target) return;
    patchOwner(target, (c) => ({ ...c, defects: idleAxis() }));
    try {
      const r = await functionalApi.defectLinks(projectId, target);
      patchOwner(target, (c) => ({ ...c, defects: { phase: "ok", items: r.items, err: null } }));
    } catch (e) {
      const f = axisFailure("defects", e);
      patchOwner(target, (c) => ({ ...c,
        defects: { phase: f.locked ? "locked" : "err", items: [], err: f.msg } }));
    }
  }, [projectId, patchOwner]);

  const loadRelations = useCallback(async (target: string) => {
    if (!target) return;
    patchOwner(target, (c) => ({ ...c, relations: idleAxis() }));
    try {
      const r = await functionalApi.relations(projectId, target);
      // 前后置合成一条轴：页签只要一句「没有依赖」，拆两段会让「前置空、后置有」这种
      // 常见形状看起来像半块坏了。方向仍逐行标（前置/后置），信息一个不丢。
      patchOwner(target, (c) => ({ ...c,
        relations: { phase: "ok", items: [...r.predecessors, ...r.successors], err: null } }));
    } catch (e) {
      const f = axisFailure("relations", e);
      patchOwner(target, (c) => ({ ...c,
        relations: { phase: f.locked ? "locked" : "err", items: [], err: f.msg } }));
    }
  }, [projectId, patchOwner]);

  const loadAttachments = useCallback(async (target: string) => {
    if (!target) return;
    patchOwner(target, (c) => ({ ...c, attachments: idleAxis() }));
    try {
      const r = await fileApi.attachments(projectId, "functional_case", target);
      patchOwner(target, (c) => ({ ...c, attachments: { phase: "ok", items: r.items, err: null } }));
    } catch (e) {
      const f = axisFailure("attachments", e);
      patchOwner(target, (c) => ({ ...c,
        attachments: { phase: f.locked ? "locked" : "err", items: [], err: f.msg } }));
    }
  }, [projectId, patchOwner]);

  // 换到一条用例：先**立刻清场**（画面上绝不残留上一条的内容），再四路并发各取各的。
  // 刻意不用 Promise.all：一个失败会把整块拖成错误态，而另一轴明明答出了数据
  // （逐轴独立编排的同仓先例：`api/references.ts:1-10` 的裁定 + `ui/ReferencesDrawer.tsx`
  // 的失败腿「失败绝不能被画成一句关于数据的结论」）。
  useEffect(() => {
    const target = open && row?.case_exists !== false ? caseId : "";
    setContent((c) => (c.owner === target ? c : emptyContent(target)));
    if (!target) return;
    void loadCase(target);
    void loadDefects(target);
    void loadRelations(target);
    void loadAttachments(target);
  }, [open, caseId, row?.case_exists, loadCase, loadDefects, loadRelations, loadAttachments]);

  const moduleNames = useMemo(() => moduleNameMap(modules), [modules]);

  /** 退出工作台。所有关闭路径共用这一个出口（`onCancel={exit}` 与「评完自动关」），
   *  于是「关掉」与「父层该刷新」永远是同一件事，不会有一路漏掉通知。 */
  function exit(): void {
    onClosed();
    onClose();
  }

  /** 0125：跨分页上一条。本页内直接退一格；已在首条则按当前筛选拉上一页并接在队首。 */
  async function goPrev(): Promise<void> {
    if (pageBusy) return;
    if (index > 0) { setIndex(index - 1); return; }
    if (!pageInfo || pageState.current <= 1) return;
    setPageBusy(true);
    try {
      const r = await pageInfo.fetchPage(pageState.current - 1);
      const have = new Set(queueRef.current.map((x) => x.case_id));
      const add = r.items.filter((x) => !have.has(x.case_id));
      setPageState({ current: pageState.current - 1, total: r.total });
      if (add.length > 0) {
        for (const x of add) extraIdsRef.current.add(x.case_id);
        setLocalQueue((prev) => [...add, ...prev]);
        setCrossPage(true);
        setIndex(add.length - 1);
      }
    } catch {
      message.error("上一页用例没取到，请重试");
    } finally { setPageBusy(false); }
  }

  /** 0125：跨分页下一条。本页内直接进一格；已在末条则按当前筛选拉下一页并接在队尾。 */
  async function goNext(): Promise<void> {
    if (pageBusy) return;
    if (index < n - 1) { setIndex(index + 1); return; }
    if (!pageInfo || !hasNextPage) return;
    setPageBusy(true);
    try {
      const r = await pageInfo.fetchPage(pageState.current + 1);
      const base = queueRef.current;
      const have = new Set(base.map((x) => x.case_id));
      const add = r.items.filter((x) => !have.has(x.case_id));
      setPageState({ current: pageState.current + 1, total: r.total });
      if (add.length > 0) {
        for (const x of add) extraIdsRef.current.add(x.case_id);
        const oldN = base.length;
        setLocalQueue((prev) => [...prev, ...add]);
        setCrossPage(true);
        setIndex(oldN);
      }
    } catch {
      message.error("下一页用例没取到，请重试");
    } finally { setPageBusy(false); }
  }

  /** 提交。失败时**停在当前条**并把错误留在结论面板里——自动跳下一条会把没评的当成评过的。 */
  async function submit(): Promise<void> {
    // 这一行是**重入门**：结论区的 loading 只挡得住鼠标点击（antd 在 loading 时吞掉点击），
    // 容器 onKeyDown 是直接调 submit() 的，光标停在意见框里连按两次 Ctrl+Enter 就会在第一笔
    // 还没落地时发出第二笔 POST——后端会写第二条并作废第一条（界面看着对，但评审历史里多出
    // 一次并不存在的判断），而且两笔回执会赛跑着 setIndex。
    if (busy) return;
    // 结论区已禁用，这里再兜一层：Ctrl+Enter 不经过那枚按钮。
    if (!row || row.case_exists === false) return;
    // 后端同有一条门（`backend/app/modules/review/services.py:1076-1077` 抛 422
    // comment_required），两边都留：前端的门是为了不让人白跑一趟。
    if (action === "fail" && !comment.trim()) { setSubmitErr("不通过必须填写意见"); return; }
    setBusy(true); setSubmitErr(null);
    // 这一条的行身份要在 await 之前抓住：合并按 case_id 认人，而「本地队列里现在这一行」
    // 才是被评的那一条（await 期间父层可能已把 queue 换进来）。
    const target = row;
    try {
      const receipt = await reviewApi.submit(projectId, reviewId, target.case_id,
        action, comment.trim() || undefined);
      // 以回执为准（这条口径在同页已有一句原文：`caseReviewDetail.tsx:241`
      // 「幂等写面，回执就是详情（服务端现查），不本地乐观翻转」；计划 §3.2 引的
      // `functionalCaseDetail.tsx:218` 那行实际是依赖关系的渲染辅助，那句注释不在那儿）：
      // pass_rule=multiple 时服务端可以仍报 pending，本地翻转就是说谎。
      const merged: ReviewCaseRow = { ...target, result: receipt.result,
        re_review: receipt.re_review, updated_at: receipt.updated_at };
      // 合并**必须读 queueRef**：回执在飞的那段时间里父层可能已经把 queue 换进来过，
      // 拿本次渲染的 localQueue 快照整份写回会把那次回流连行吞掉。
      const nextQueue = mergeRow(queueRef.current, merged);
      setLocalQueue(nextQueue);
      onResult(merged);
      setAction("pass"); setComment("");
      // 剩余条数按**整条队列**数：光标后面没有待评审的了 ≠ 本页评完了（从队列中间进场时
      // 前面那一截根本没看过）。数的是刚合完的 nextQueue，含这一条的新结论。
      const left = nextQueue.filter((x) => x.result === "pending").length;
      if (left === 0) {
        // n 取队列长度 = 本页行数，措辞必须说清分母是本页（队列裁定；跨页总数另说）。
        message.success((crossPage ? "已加载 " : "本页 ") + nextQueue.length + " 条已全部评审");
        exit();
        return;
      }
      const nxt = nextPendingIn(nextQueue, index);
      if (nxt < 0) {
        // 后面评完了、前面还剩几条：光标没有可去的地方，就**原地不动**并说还剩几条。
        // 这里绝不关窗——人还在队列中间，关窗等于把人踢出去（他也无从知道前面那几条怎么回去）。
        message.info(crossPage
          ? "已加载 " + nextQueue.length + " 条，还剩 " + left + " 条待评审"
          : "本页还剩 " + left + " 条待评审");
        return;
      }
      setIndex(nxt);
    } catch (e) {
      setSubmitErr(e instanceof ApiErr ? e.message : "结论提交失败，这条还停在原地");
    } finally { setBusy(false); }
  }

  /** Ctrl+Enter 提交挂在**容器 onKeyDown** 而不是 window：window 级监听会在弹窗开着时
   *  抢走全局按键（页面别处也有输入），容器级只对焦点在工作台内的人生效（计划 §2 键盘条）。
   *  Esc 不在这里管——交给 ModalShell 的关闭路径，它已带 dirty 确认门（`ui/ModalShell.tsx:66-87`）。 */
  function onKey(e: KeyboardEvent<HTMLDivElement>): void {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void submit(); }
  }

  // 最后一条待评审：按钮说「提交」而不是「提交并下一条」——没有下一条还写「并下一条」是假承诺。
  // 判据同样是「光标之后」而不是「还剩几条」：这里要决定的是**下一跳去不去**，不是本页评没评完。
  const isLastPending = nextPendingIn(localQueue, index) < 0;
  const latestByReviewer = useMemo(() => {
    const m = new Map<string, ReviewResultRow>();
    for (const r of hist.rows) {
      if (!r.active) continue;
      const cur = m.get(r.user_id);
      if (!cur || (r.created_at ?? "") >= (cur.created_at ?? "")) m.set(r.user_id, r);
    }
    return Array.from(m.values());
  }, [hist.rows]);
  const main = content.main;
  const detail = main.kind === "ready" ? main.detail : null;
  // 结论区可不可用 = 「这条到底能不能评」：用例已删、或内容还没读到手（读不到 / 还在读）
  // 都不能评——看不见的东西没法下结论，这是本任务存在的全部理由。
  const blocked = row === null || row.case_exists === false || detail === null;
  const stepRows: Array<CaseStep & { key: number }> =
    (detail?.steps ?? []).map((s, i) => ({ ...s, key: i }));

  return (
    <ModalShell open={open} onCancel={exit} dirty={dirty} size="xl" centered
      destroyOnHidden data-testid="review-workbench"
      title={"评审：" + (row?.case_name ?? row?.case_id ?? "")}
      desc="左侧看用例内容，右侧下结论；本页可连续评审，不必来回进出。"
      footer={(
        <Space data-testid="rw-footer">
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="rw-progress">
            {n === 0 ? "本页没有用例"
              : "第 " + (index + 1) + " / " + n + " 条" + (crossPage ? "（已加载）" : "（本页）")}
          </Typography.Text>
          <Button data-testid="rw-prev" disabled={pageBusy || (index <= 0 && !hasPrevPage)}
            onClick={() => void goPrev()}>上一条</Button>
          <Button data-testid="rw-next" loading={pageBusy}
            disabled={pageBusy || (index >= n - 1 && !hasNextPage)}
            onClick={() => void goNext()}>下一条</Button>
          <Button type="primary" data-testid="rw-submit" loading={busy} disabled={blocked}
            onClick={() => void submit()}>
            {isLastPending ? "提交" : "提交并下一条"}
          </Button>
        </Space>
      )}
    >
      <div data-testid="rw-body" onKeyDown={onKey}>
        {row && row.case_exists === false && (
          // 已删的用例要看得出来**并且不挡住下一条**。这句是结论性的事实陈述，不是
          // 「一个还没装数据的空视图」，所以用 Alert 而不是 EmptyState：后者规范要求把手，
          // 而这里不存在「把用例变回来」这个把手（硬套就是往 emptyStateActions 棘轮上添
          // 一笔真债）。同 `ui/ReferencesDrawer.tsx:203-208` 对「查不了」那一格（cannotAsk）的裁定。
          <Alert type="warning" showIcon data-testid="rw-case-gone" style={{ marginBottom: 12 }}
            message="该用例已不存在，无法评审"
            description="它在评审里，但用例本体已删除。这条评不了，用「下一条」继续其余用例。" />
        )}
        <div style={{ display: "flex", gap: 16, alignItems: "flex-start" }}>
          {/* 60/40 分栏写成 3:2 比例而不是像素：弹窗宽度由 `ui/ModalShell.tsx:20` 的 WIDTH
              表给（xl 档 960，注释写明 xl 只给左右分栏的宽弹窗），这里再抄一遍数字就成了
              第二个真相；以后换档也不用回来改两个数。minWidth:0 是必需的——flex 子项默认
              min-width:auto，里面有表格就会顶破弹窗。 */}
          <div data-testid="rw-left" style={{ flex: "3 1 0", minWidth: 0 }}>
            {main.kind === "pending" ? (
              <Typography.Text type="secondary" data-testid="rw-case-pending">
                用例内容加载中…
              </Typography.Text>
            ) : main.kind === "error" ? (
              // 整条用例读不到 = 工作台没法用：这是整体错误态，不是某一块的空态（计划 §3.1）。
              <EmptyState variant="error" testId="rw-case-error" title="用例内容没取到"
                desc="评审要看的步骤、前置与备注都来自这条用例；取到才能下结论。"
                primary={<Button type="primary" data-testid="rw-case-retry"
                  onClick={() => void loadCase(caseId)}>重试</Button>} />
            ) : main.kind === "locked" ? (
              // 403 与 500 是两句话：无权限时**不给重试**（不渲染而不是置灰），因为重试
              // 对没权限毫无用处，按下去只会再撞一次同一道门——本仓口径见 CLAUDE.md
              // 「无权限的按钮不渲染，不是置灰」。
              <EmptyState variant="locked" testId="rw-case-locked" title="这条用例的内容看不了"
                desc={main.message} />
            ) : main.kind === "none" ? (
              // 「这一条根本没有内容可展示」：用例已删时走这里（左栏只留上方那句
              // rw-case-gone）。**刻意不给把手**——不存在「把已删用例变回来」这个动作，
              // 编一枚按钮就是假门；也因此这里用 StateView 之外的普通文字而不是 EmptyState
              // （EmptyState 的规范要求把手，见 emptyStateActions 门表头）。
              <Typography.Text type="secondary" data-testid="rw-case-empty">
                这条没有可评审的用例内容。
              </Typography.Text>
            ) : (
              <>
                <Space size={8} wrap style={{ marginBottom: 8 }}>
                  <Tag color={PRIO_COLOR[main.detail.priority] ?? "default"}>{main.detail.priority}</Tag>
                  <Tag data-testid="rw-status-tag">{caseStatusLabel(main.detail.case_status)}</Tag>
                  <Typography.Text type="secondary" className="tp-text-sm">
                    编号 {main.detail.num} · 模块 {moduleNames[main.detail.module_id ?? ""] ?? NO_DATA}
                    {" · "}负责人 {main.detail.owner_name ?? NO_DATA}
                  </Typography.Text>
                </Space>
                <Typography.Title level={5} style={{ margin: "0 0 8px" }} data-testid="rw-case-name">
                  {main.detail.name}
                </Typography.Title>
                <Field label="前置条件" value={main.detail.precondition}
                  empty="这个用例没有写前置条件" testId="rw-precondition" />

                <div style={{ marginTop: 10 }} data-testid="rw-steps">
                  <Typography.Text strong>步骤</Typography.Text>
                  {/* 步骤只读：评审台改内容就是把评审变成编辑，语义错了（计划 §3.1）。
                      列名「编号 / 用例步骤 / 预期结果」按计划 F-6 的对标实测口径。 */}
                  <Table<CaseStep & { key: number }> size="small" pagination={false}
                    rowKey={(s) => s.key} style={{ marginTop: 6 }} dataSource={stepRows}
                    locale={{ emptyText: <EmptyState variant="first" compact testId="rw-steps-empty"
                      title="这个用例没有写步骤"
                      desc="没有步骤就看不出执行过程该是什么——这正是评审要指出来的一件事。"
                      primary={<Button size="small" data-testid="rw-steps-goto"
                        onClick={() => onOpenCase(main.detail.id)}>到用例详情补步骤</Button>} /> }}
                    columns={[
                      { title: "编号", width: 56, render: (_, __, i) => (
                        <Typography.Text type="secondary">{i + 1}</Typography.Text>) },
                      { title: "用例步骤", key: "desc", render: (_, s) => (
                        s.desc
                          ? <Typography.Text data-testid="rw-step-desc">{s.desc}</Typography.Text>
                          : <Typography.Text type="secondary">—</Typography.Text>) },
                      { title: "预期结果", key: "expected", render: (_, s) => (
                        s.expected
                          ? <Typography.Text data-testid="rw-step-expected">{s.expected}</Typography.Text>
                          : <Typography.Text type="secondary">—</Typography.Text>) },
                    ]} />
                </div>

                <div style={{ marginTop: 10 }}>
                  <Field label="备注" value={main.detail.remark} empty="这个用例没有备注" testId="rw-remark" />
                </div>

                <div style={{ marginTop: 14 }} data-testid="rw-tabs">
                  {/* 页签条手工画而不是 antd Tabs：同 `ui/ReferencesDrawer.tsx:222` 那条理由
                      ——ink-bar 动画与滚动条在 jsdom 量不到，对这几行死数据也毫无增益。 */}
                  <div role="tablist" data-testid="rw-tablist"
                    style={{ display: "flex", gap: 4, borderBottom: "1px solid var(--tp-split)", marginBottom: 10 }}>
                    {([["defects", "关联缺陷"], ["relations", "依赖关系"], ["attachments", "附件"],
                      ...(canComment ? [["comments", "评论"]] : [])] as const)
                      .map(([k, label]) => (
                        <button key={k} type="button" role="tab" aria-selected={tab === k}
                          data-testid={"rw-tab-" + k} onClick={() => setTab(k as typeof tab)}
                          style={{ border: 0, background: "none", cursor: "pointer", padding: "6px 12px",
                            fontWeight: tab === k ? 600 : 400,
                            borderBottom: tab === k ? "2px solid var(--tp-primary-600)" : "2px solid transparent" }}>
                          {label}
                        </button>
                      ))}
                  </div>
                  {tab === "defects" && (
                    <DefectPane axis={content.defects} retry={() => void loadDefects(caseId)}
                      onOpenCase={() => onOpenCase(caseId)} />
                  )}
                  {tab === "relations" && (
                    <RelationPane axis={content.relations} retry={() => void loadRelations(caseId)}
                      onOpenCase={() => onOpenCase(caseId)} />
                  )}
                  {tab === "attachments" && (
                    <AttachmentPane axis={content.attachments} retry={() => void loadAttachments(caseId)}
                      onOpenCase={() => onOpenCase(caseId)} projectId={projectId} />
                  )}
                  {tab === "comments" && canComment && (
                    <ReviewCaseComments projectId={projectId} reviewId={reviewId} caseId={caseId}
                      meId={meId ?? ""} canWrite />
                  )}
                </div>
              </>
            )}
          </div>

          {/* ── 右栏：结论面板 ── */}
          <div data-testid="rw-right" style={{ flex: "2 1 0", minWidth: 0 }}>
            <Typography.Text strong data-testid="rw-verdict-title">结论</Typography.Text>
            <div style={{ marginTop: 8 }}>
              {/* 用 Radio 而不是 Select（计划 §3.1）：三个选项要一眼看全。收起在下拉里
                  就得先点开才看得见，而这正是本任务要解决的问题。 */}
              <Radio.Group data-testid="rw-action" value={action} disabled={blocked}
                onChange={(e) => setAction(e.target.value as Action)}>
                <Space direction="vertical" size={6}>
                  {ACTION_OPTIONS.map((o) => <Radio key={o.value} value={o.value}>{o.label}</Radio>)}
                </Space>
              </Radio.Group>
            </div>
            <Input.TextArea data-testid="rw-comment" rows={6} style={{ marginTop: 10 }} value={comment}
              disabled={blocked}
              placeholder={action === "fail" ? "不通过必须填写意见" : "评审意见（可选）"}
              onChange={(e) => setComment(e.target.value)} />
            {submitErr && (
              // 提交失败就地显示在结论面板里（计划 §3.2）：client.ts 的全局 toast 一闪就没，
              // 而「这条还没评出去」必须留在眼前——同 `scene/ConflictModal.tsx:6-8` 的理由。
              <Alert type="error" showIcon data-testid="rw-submit-error" style={{ marginTop: 10 }}
                message={submitErr} />
            )}
            {row && row.result !== "pending" && (
              <Typography.Paragraph type="secondary" className="tp-text-sm"
                data-testid="rw-current-result" style={{ marginTop: 10, marginBottom: 0 }}>
                这条已有结论：{(RESULT_META[row.result] ?? { label: row.result }).label}
                ——再提交会覆盖为新的结论。
              </Typography.Paragraph>
            )}
            {row && (
              <Space size={8} wrap style={{ marginTop: 12 }}>
                <Button size="small" data-testid="rw-open-case"
                  onClick={() => onOpenCase(caseId)}>查看用例</Button>
                <Popover trigger="click" placement="leftTop" title="评审人状态与历史"
                  content={<ReviewerHistoryPopover hist={hist} latest={latestByReviewer} />}>
                  <Button size="small" data-testid="rw-reviewer-status">评审人状态</Button>
                </Popover>
              </Space>
            )}
          </div>
        </div>
      </div>
    </ModalShell>
  );
}

/** 0125：评审人状态浮层 + 评论历史。数据全部来自 reviewApi.history 一个读面：
 *  最新有效结论按人取（同人多次提交，时间较新者为准），评论历史保留全部记录。 */
function ReviewerHistoryPopover({ hist, latest }: {
  hist: { phase: "pending" | "ok" | "err"; rows: ReviewResultRow[] };
  latest: ReviewResultRow[];
}) {
  return (
    <div data-testid="rw-reviewer-popover" style={{ width: 360, maxHeight: 340, overflowY: "auto" }}>
      <Typography.Text strong>评审人状态</Typography.Text>
      {hist.phase === "pending" ? (
        <div data-testid="rw-history-loading">
          <Typography.Text type="secondary" className="tp-text-sm">评审历史加载中…</Typography.Text>
        </div>
      ) : hist.phase === "err" ? (
        <div data-testid="rw-history-error">
          <Typography.Text type="secondary" className="tp-text-sm">
            评审历史没取到——不代表没有评审记录，关闭后重试打开。
          </Typography.Text>
        </div>
      ) : (
        <>
          <div style={{ marginTop: 6 }}>
            {latest.length === 0 ? (
              <Typography.Text type="secondary" className="tp-text-sm">还没有有效评审记录</Typography.Text>
            ) : latest.map((r) => (
              <div key={r.user_id} data-testid="rw-reviewer-row" style={{ marginBottom: 4 }}>
                <Space size={6} wrap>
                  <Typography.Text className="tp-text-sm">{r.user_name ?? r.user_id}</Typography.Text>
                  <Tag color={r.action === "fail" ? "error" : r.action === "pass" ? "success" : "default"}>
                    {ACTION_LABEL[r.action] ?? r.action}
                  </Tag>
                </Space>
                {r.comment && (
                  <Typography.Paragraph type="secondary" className="tp-text-sm"
                    style={{ margin: "2px 0 0" }}>{r.comment}</Typography.Paragraph>
                )}
              </div>
            ))}
          </div>
          <div style={{ borderTop: "1px solid var(--tp-split)", margin: "10px 0 6px" }} />
          <Typography.Text strong>评论历史</Typography.Text>
          <div style={{ marginTop: 6 }}>
            {hist.rows.length === 0 ? (
              <Typography.Text type="secondary" className="tp-text-sm">还没有评审记录</Typography.Text>
            ) : hist.rows.map((r) => (
              <div key={r.id} data-testid="rw-history-row" style={{ marginBottom: 6 }}>
                <Space size={6} wrap>
                  <Typography.Text className="tp-text-sm">{r.user_name ?? r.user_id}</Typography.Text>
                  <Tag>{ACTION_LABEL[r.action] ?? r.action}</Tag>
                  {!r.active && <Tag>作废</Tag>}
                  <Typography.Text type="secondary" className="tp-text-sm">
                    {fmtTime(r.created_at) ?? NO_DATA}
                  </Typography.Text>
                </Space>
                {r.comment && (
                  <Typography.Paragraph className="tp-text-sm"
                    style={{ margin: "2px 0 0", whiteSpace: "pre-wrap" }}>{r.comment}</Typography.Paragraph>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** 一段可空的文本字段：取到了但没写 = 明说「没有写」，不画一个空白块假装正常。
 *  这里是**带标签的字段位**而不是空视图，所以用一行说明文字而不是 EmptyState——
 *  规范要求把手，而「没写前置条件」这一格给不出把手（先例：`ui/ReferencesDrawer.tsx:203-208`
 *  对「能力边界声明」那一格用 Alert 而不用 EmptyState）。 */
function Field({ label, value, empty, testId }: {
  label: string; value: string | null; empty: string; testId: string;
}) {
  return (
    <div data-testid={testId}>
      <Typography.Text strong>{label}</Typography.Text>
      {value && value.trim() !== "" ? (
        <Typography.Paragraph style={{ marginTop: 4, marginBottom: 0, whiteSpace: "pre-wrap" }}>
          {value}
        </Typography.Paragraph>
      ) : (
        <div>
          <Typography.Text type="secondary" className="tp-text-sm">{empty}</Typography.Text>
        </div>
      )}
    </div>
  );
}

/** 一条轴的失败腿。抽成一个组件而不是三处各写两遍：error 与 locked 只差变体、testid 后缀
 *  和「有没有重试钮」，三处复制这三行，早晚会有一处忘了区分这两句话（而那正是本任务
 *  反复要防的错）。testid 后缀跟着相位走，测试才能钉住「403 走的是 locked 而不是 error」。 */
function AxisFail({ kind, axis, retry }: {
  kind: keyof typeof AXIS_ERR; axis: Axis<unknown>; retry: () => void;
}) {
  const locked = axis.phase === "locked";
  const fallback = locked ? AXIS_LOCKED[kind] : AXIS_ERR[kind];
  return (
    <EmptyState variant={locked ? "locked" : "error"} compact
      testId={"rw-" + kind + (locked ? "-locked" : "-error")}
      title={axis.err ?? fallback}
      primary={locked ? undefined : (
        <Button size="small" data-testid={"rw-" + kind + "-retry"} onClick={retry}>重试本卡片</Button>
      )} />
  );
}

/** 单轴的「没取到 / 没权限 / 取到但为空 / 取到了」四句互斥的话，任何两句都不许合并成一句含糊的
 *  「暂无」（分支形状同 `ui/ReferencesDrawer.tsx` 的 renderGroup）。 */
function DefectPane({ axis, retry, onOpenCase }: {
  axis: Axis<CaseDefectLink>; retry: () => void; onOpenCase: () => void;
}) {
  if (axis.phase === "pending") {
    return <Typography.Text type="secondary" data-testid="rw-defects-pending">关联缺陷加载中…</Typography.Text>;
  }
  if (axis.phase === "err" || axis.phase === "locked") {
    return <AxisFail kind="defects" axis={axis} retry={retry} />;
  }
  if (axis.items.length === 0) {
    return <EmptyState variant="first" compact testId="rw-defects-empty" title="这个用例没有关联缺陷"
      desc="关联动作在缺陷单那边做，这里只读它关联了谁。"
      primary={<Button size="small" data-testid="rw-defects-goto" onClick={onOpenCase}>到用例详情看全貌</Button>} />;
  }
  return (
    <Space direction="vertical" size={6} style={{ width: "100%" }}>
      {axis.items.map((d) => {
        // 状态词表复用 `api/defect.ts:96 statusMeta`：姊妹页 `functionalCaseDetail.tsx:124`
        // 渲染的是**同一份** CaseDefectLink，它画「新建」而这里画 `new` 会让用户以为是两种状态。
        // 词表外的值 statusMeta 自己原样输出（生码是合法兜底），所以这里不另起一张表。
        const sm = statusMeta(d.status);
        return (
          <Space key={d.link_id} size={8} wrap data-testid="rw-defect-row">
            <Typography.Text>{d.num} {d.title}</Typography.Text>
            <Tag color={sm.color}>{sm.label}</Tag>
            {d.recycled && <Tag color="red">回收站</Tag>}
          </Space>
        );
      })}
    </Space>
  );
}

function RelationPane({ axis, retry, onOpenCase }: {
  axis: Axis<CaseRelationItem>; retry: () => void; onOpenCase: () => void;
}) {
  if (axis.phase === "pending") {
    return <Typography.Text type="secondary" data-testid="rw-relations-pending">依赖关系加载中…</Typography.Text>;
  }
  if (axis.phase === "err" || axis.phase === "locked") {
    return <AxisFail kind="relations" axis={axis} retry={retry} />;
  }
  if (axis.items.length === 0) {
    return <EmptyState variant="first" compact testId="rw-relations-empty" title="这个用例没有前后置依赖"
      desc="依赖写在用例详情里，这里只读。"
      primary={<Button size="small" data-testid="rw-relations-goto" onClick={onOpenCase}>到用例详情看全貌</Button>} />;
  }
  return (
    <Space direction="vertical" size={6} style={{ width: "100%" }}>
      {axis.items.map((r) => (
        <Space key={r.relation_id} size={8} data-testid="rw-relation-row">
          <Tag>{r.relation_type === "predecessor" ? "前置" : "后置"}</Tag>
          <Typography.Text>{r.case.num} {r.case.name}</Typography.Text>
        </Space>
      ))}
    </Space>
  );
}

function AttachmentPane({ axis, retry, onOpenCase, projectId }: {
  axis: Axis<Attachment>; retry: () => void; onOpenCase: () => void; projectId: string;
}) {
  if (axis.phase === "pending") {
    return <Typography.Text type="secondary" data-testid="rw-attachments-pending">附件加载中…</Typography.Text>;
  }
  if (axis.phase === "err" || axis.phase === "locked") {
    return <AxisFail kind="attachments" axis={axis} retry={retry} />;
  }
  if (axis.items.length === 0) {
    return <EmptyState variant="first" compact testId="rw-attachments-empty" title="这个用例没有附件"
      desc="上传在用例详情页做，这里只读并下载。"
      primary={<Button size="small" data-testid="rw-attachments-goto" onClick={onOpenCase}>到用例详情看全貌</Button>} />;
  }
  return (
    <Space direction="vertical" size={6} style={{ width: "100%" }}>
      {axis.items.map((a) => (
        <Space key={a.id} size={8} wrap data-testid="rw-attachment-row">
          <Tag>{a.blob.mime.split("/").pop() || "file"}</Tag>
          <Typography.Text>{a.display_name ?? a.blob.original_name}</Typography.Text>
          <Typography.Text type="secondary" className="tp-text-sm">{fmtSize(a.blob.size)}</Typography.Text>
          <Typography.Text type="secondary" className="tp-text-sm">
            {a.created_by_name ?? NO_DATA} · {fmtTime(a.created_at, { seconds: false }) ?? NO_DATA}
          </Typography.Text>
          {/* 下载走鉴权字节流：<a href> 带不了 Authorization（`ui/Attachments.tsx:2-3`
              同一理由），所以只能 fetch，不能给一个 href。 */}
          <Button size="small" data-testid="rw-attachment-download"
            onClick={() => void (async () => {
              try { await fileApi.download(projectId, a.blob); }
              catch (e) { message.error(e instanceof Error ? e.message : "下载失败"); }
            })()}>
            下载
          </Button>
        </Space>
      ))}
    </Space>
  );
}
