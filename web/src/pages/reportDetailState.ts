// D421 报告详情的两个纯判断（从 reportDetail.tsx 的 JSX 三元里抽出来）。
//
// 抽出来的理由：这两条判断决定「按钮可点吗 / 为什么不可点」和「中段是画布还是摘要条」，
// 是可达性口径，不是样式。留在 JSX 里就只能靠 DOM 猜，抽成纯函数后每个分支都能直接喂
// 数据断言（见 reportDetailState.test.ts）。
//
// **不另造状态判断体系**。本文件只复用仓库里已有的权威桶，出处逐条注明：
// - 后端工作台「失败运行」口径：FAIL_STATUSES = ("failed", "error")
//   —— backend/app/modules/workbench/services.py:60
// - 后端单步重跑「可重跑步骤」白名单：_RERUN_RERUNNABLE = ("fail", "error")
//   —— backend/app/modules/scenario/services.py:1518
// - 前端运行终态桶：RUN_TERMINAL = {"passed","failed","error","cancelled"}
//   —— web/src/scene/store.ts:252（模块级 const，未导出，这里同词表镜像并注源）。
import { countSteps, fromGraphV1 } from "../scene/graphOps";
import type { StepNode } from "../scene/stepTypes";

/** 单步重跑可点的「步骤状态」白名单。
 *  镜像后端 scenario/services.py:1518 的 _RERUN_RERUNNABLE = ("fail","error")：
 *  skip / fake_error / pass 在后端就是不可重跑，前端不许更宽松。 */
export const RERUN_STEP_STATUSES: ReadonlySet<string> = new Set(["fail", "error"]);

/** 单步重跑可点的「运行状态」桶 = 运行终态里除 passed 之外的部分。
 *  词表镜像 web/src/scene/store.ts:252 的 RUN_TERMINAL
 *  （{"passed","failed","error","cancelled"}，即 GET /reports/{run_id} 的 status 口径）
 *  再扣掉 passed；failed/error 两条与后端 workbench/services.py:60 的 FAIL_STATUSES 同词表。
 *  这条运行级门槛**沿用 D421 之前的原判据**（report.status ∈ {failed,error,cancelled}），
 *  本卡不放宽可点性。「可选步骤失败时运行仍是 passed，那种失败步照样值得重跑」那句
 *  口径属于**批处理腿**（reportDetail.tsx 的 canRerunFailed，它有意不加运行终态门）；
 *  单步这颗在 passed 运行上维持 disabled，那种报告走 d 支泛化句。 */
export const RERUN_RUN_STATUSES: ReadonlySet<string> = new Set(["failed", "error", "cancelled"]);

export interface RerunStepInput {
  /** 报告（运行）status，GET /reports/{run_id} 的口径。 */
  runStatus: string;
  /** 报告级错误（契约 str|null）；非空说明整跑崩了，那不是「全部通过」。 */
  reportError: string | null;
  /** 当前选中的步骤（row_no=0 的那条摘要）；未选中 = null。 */
  selected: { status: string } | null;
  /** 选中步的父节点 kind：ui_case / adb_case 的行是「命令行」，不可单步重放。 */
  selectedParentKind?: string | null;
  /** 本条报告里是否存在「步骤级失败」（row_no=0、无父、status ∈ fail/error）。
   *  口径同报告详情页批量重跑腿的 failedTopKeys（对应「可选步骤失败时运行仍是 passed，
   *  那种失败步照样值得重跑」的既有裁决，reportDetail.tsx L436 注释）。 */
  hasFailStep: boolean;
}

export interface RerunAvailability {
  disabled: boolean;
  /** 不可点时给人看的理由（原文进 Tooltip）。可点时 undefined，由调用方给功能说明句。 */
  reason?: string;
}

/**
 * 「失败步骤重跑」（单步重跑）按钮什么时候可点。可达性矩阵（D421）：
 *
 * a) 选中 row_no=0 步、非命令行、步 status ∈ {fail,error} 且运行 status ∈ RERUN_RUN_STATUSES
 *    → 可点（后端 /rerun-step 就是按这两层桶放行）。
 * b) 选中步是 ui_case / adb_case 下的命令行 → 不可点，理由是「中间命令单独重放必然假红」
 *    ——沿用既有句，一字不动。
 * c) 运行 status === "passed" 且整条报告没有任何可重跑的失败步（无步骤级失败、报告级无
 *    error，典型即「全部通过」的报告）
 *    → 不可点，理由明说「本条报告全部通过，没有可重跑的失败步骤」。
 *    queued/running 不走这支：跑都还没跑完，说「全部通过」是在替没发生的事打包票。
 * d) 其余（有失败步但没选中 / 选中的是 pass 步 / cancelled 运行选了非失败步 / 运行中 /
 *    运行级 error 整跑崩了等）→ 不可点，沿用既有句「选中失败/错误步骤后可重跑」。
 *
 * 注意：a 的运行级门槛沿用 D421 之前的原判据，passed 运行上单步钮维持 disabled——
 * 「可选步骤失败时运行仍是 passed」那种报告的重跑归批处理腿（「只重跑失败（N）」，
 * 它有意不加运行终态门），单步这颗不在本卡放宽。
 */
export function rerunStepAvailability(input: RerunStepInput): RerunAvailability {
  // 选中步的父节点是 ui_case / adb_case ⇒ 选中的是「命令行」，不是可重跑的顶层步。
  const isCmdRow =
    !!input.selected &&
    (input.selectedParentKind === "ui_case" || input.selectedParentKind === "adb_case");
  // b) 命令行：先于一切其它理由——它连「候选」都算不上。
  if (input.selected && isCmdRow) {
    return {
      disabled: true,
      reason:
        "命令行不能单步重跑：单独重放中间一条命令（前面没导航）必然假红——要重来请选「用例」节点重跑整案",
    };
  }
  // a) 唯一可点支：两层桶同时命中。
  if (
    input.selected &&
    RERUN_STEP_STATUSES.has(input.selected.status) &&
    RERUN_RUN_STATUSES.has(input.runStatus)
  ) {
    return { disabled: false };
  }
  // c) passed 且全篇无可重跑对象 → 专属口径句。运行级 error（整跑崩）排除在外：那不是「全部通过」。
  if (input.runStatus === "passed" && !input.hasFailStep && !input.reportError) {
    return { disabled: true, reason: "本条报告全部通过，没有可重跑的失败步骤" };
  }
  // d) 兜底：有可重跑的料、只是当前选择没对上（或整跑崩了，单步救不回来）。
  return { disabled: true, reason: "选中失败/错误步骤后可重跑" };
}

/**
 * D682 第③项：失败步「提缺陷」这颗钮的可达性。与上面 rerunStepAvailability 平级、
 * **同形不同判**（两件不同的事，不合并成一个函数）：
 * - 重跑是「再执行一次」，要运行终态门（跑都还没跑完，重跑什么）；
 * - 提缺陷是「把已经发生的事实记一张单子」，运行是不是终态**无关**——
 *   一条 running 报告里已经跑完并红了的步骤，事实已经落地，当场就值得记下来
 *   （口径同批处理重跑腿 canRerunFailed 有意不加运行终态门，reportDetail.tsx L481）。
 *
 * 三条不可点，每条都是「点了会不会拿到残缺的东西」：
 * a) 没选中步骤 → 「选中失败/错误步骤后可提缺陷」；
 * b) 选中步状态不在 fail/error → 同一句（通过 / 跳过 / 取消 / 误报的步骤没有缺陷可提；
 *    `fake_error` 已被人判定为「不是缺陷」，再提一张就是自己打自己）；
 * c) 明细正在取 → 「步骤明细加载中…」。这一支只是**等一下**：草稿的断言差异与请求行
 *    都来自单步 detail，取到之前点会让草稿缺一整块（缺了还写在正文里，那是自认残缺，
 *    但明明 200ms 后就能带全 —— 明知能更全却交残缺的那一份不是诚实，是省事）。
 *    **取失败（step.kind="error"）不在此列，照样可点**：明细取不到时草稿会明说
 *    「步骤明细已过保留期或未取到」（shared/defectDraft.ts 的 NO_DETAIL_LINE），
 *    而指针与报告链接照样带得走 —— 右栏一次网络失败不该把人挡在建单外面。
 *
 * 步骤状态桶**复用** RERUN_STEP_STATUSES（不另造第二套）：它镜像后端
 * scenario/services.py:1518 的 _RERUN_RERUNNABLE = ("fail","error")，那就是「这一步没过」
 * 这个桶在后端的唯一出处。名字里的 RERUN 是它的出身，不是它的语义 ——
 * 另抄一份 {"fail","error"} 才是下一次「一边改了另一边没改」的现场。
 */
export interface DefectEntryInput {
  /** 当前选中的步骤（row_no=0 摘要行）；未选中 = null。 */
  selected: { status: string } | null;
  /** 单步明细的加载态（reportDetail.tsx 的 StepLoad.kind）：loading 时先等一下。 */
  detailKind: "none" | "loading" | "ok" | "error";
}

export interface DefectEntryAvailability {
  disabled: boolean;
  /** 不可点时给人看的理由（原文进 Tooltip）；可点时 undefined，由调用方给功能说明句。 */
  reason?: string;
}

export function defectEntryAvailability(input: DefectEntryInput): DefectEntryAvailability {
  if (!input.selected || !RERUN_STEP_STATUSES.has(input.selected.status)) {
    return { disabled: true, reason: "选中失败/错误步骤后可提缺陷" };
  }
  if (input.detailKind === "loading") {
    return { disabled: true, reason: "步骤明细加载中，取到后即可提缺陷（草稿要带这一步的断言差异）" };
  }
  return { disabled: false };
}

export type CanvasMode = "compact" | "flow";
export interface CanvasModeDecision {
  mode: CanvasMode;
  /** 画布会真正呈现的步骤数（含容器嵌套，口径同 store.loadReport → fromGraphV1 + walk）。 */
  stepCount: number;
  /** 被白名单过滤掉的原始条目数（>0 时摘要条里如实说，不装作没看见）。 */
  rejectedCount: number;
  /** 通过白名单的顶层节点（摘要条逐个画它们；嵌套子步只计入 stepCount）。 */
  topNodes: StepNode[];
}

/**
 * 中段到底是「结果画布」还是「横向摘要条」。**阈值 = 1**，推导写死在这里：
 *
 * MiniMap（Canvas 里 180×120 的缩略图，受用户持久化开关 canvas.miniMap 控制）的价值
 * 是「图大于一屏时帮你定位」。1 个节点的图永远整颗在一屏里——缩略图退化成纯装饰，
 * 还把中段顶到 ~1/3 宽（D421 缺陷 2 的病根）。所以分轴的判据是「一屏内能否一眼看全」：
 * ≤1 个步骤 ⇒ 一眼看全 ⇒ compact（横向摘要条，无 minimap、不占 1/3 宽）；
 * ≥2 个步骤 ⇒ 沿用既有画布 + minimap（含 ui/adb「1 顶层节点 = 1 条用例」的单节点形状
 * 也走画布——那类报告用户开着 minimap 开关的既有观感不在本卡动刀范围）。
 *
 * 计数口径与渲染方严格同源：store.loadReport 用 fromGraphV1 + walk 把 summary_graph
 * 灌进画布，walk 只下钻 CONTAINER_KINDS（loop/foreach/if/group）。这里走同一模块的
 * fromGraphV1 + countSteps，保证「compact 判定看到的数」＝「画布本来会画的数」；
 * rejected 条目画布本来就画不出，只计数不凑数。null / 畸形图 ⇒ 0 步 ⇒ compact，
 * 与「画布反正也是空」一致。graphOps 是零 React 依赖的纯模块，直连 import 安全
 * （不会把 xyflow 拖进本模块的单测环境）。
 */
export function decideCanvasMode(graph: unknown): CanvasModeDecision {
  const { nodes, rejected } = fromGraphV1(graph);
  return {
    mode: countSteps(nodes) <= 1 ? "compact" : "flow",
    stepCount: countSteps(nodes),
    rejectedCount: rejected.length,
    topNodes: nodes,
  };
}
