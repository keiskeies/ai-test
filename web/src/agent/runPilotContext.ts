// D425「解释这次失败」带上下文开窗 —— run 上下文 → Pilot 草稿的纯函数半件。
//
// 【链路位置】照抄 debugPilot.ts 的注入范式：本模块不 import antd、不 import
// react-router、不 import agent/store——`seedDraft` 由调用方（runs.tsx 行内
// 「请解释这次失败」、reportDetail.tsx 头部同源按钮）作为参数注入。这是本模块能在 node 环境跑单测
// （无 DOM）的前提，口径逐字同 debugPilot.ts 头注。它只做「拼草稿 + 交出去」：
// 开窗之后发送永远在人手里（预填不偷发，D84 诚实切片）。
//
// 【词表口径】失败类型中文标签与下一步建议一律取自 shared/failureVocab（其真源是
// 后端 failure_kind.py，契约门在 failureVocab.test.ts）；flaky 的推断位与样本数一律
// 取自后端 FlakyOut 响应——本模块**不重算 suspect**（前端重算一份判定 = 第二套口径，
// 必然与后端漂移），措辞优先用响应自带的 label。

import { PILOT_DRAFT_MAX, clipMarked } from "../api/debugPilot";
import { failureKindLabel, failureKindSuggestion, WRITTEN_STATUSES } from "../shared/failureVocab";
import { STATUSES, SUBJECT_TYPES } from "../shared/runVocab";

/**
 * run 行的最小投影：字段名与后端 `RunOut`（execution/services.py）的 JSON 同名，
 * 接线方把列表/详情里那一行原样递进来即可，不必再造一层驼峰转写。
 * 只列拼草稿用得上的字段——RunOut 上还有 stats/elapsed_ms/trigger 等，
 * 它们对「解释失败」没有信息量（解释依据是归因 + 报错句，不是耗时统计），
 * 多带一行就多一分把噪声喂给 Pilot 的风险，所以不带。
 */
export interface RunRowProjection {
  id: string;
  /** NOT NULL 快照列（models.py subject_name String(200)）：不存在「对象：null」。 */
  subject_name: string;
  subject_type: string;
  status: string;
  env_name?: string | null;
  error?: string | null;
  /** NULL = 未判定（≠ 无失败），渲染口径见 failureVocab.failureKindLabel。 */
  failure_kind?: string | null;
}

/**
 * flaky 推断段：逐字段镜像后端 `FlakyOut`（failure_services.py:102-114），含 window /
 * min_samples——推断话术必须带得出证据面（样本数），只回布尔正是 D422 §4 点名的禁令。
 * 拿不到（接口没调/调失败）就整段不传：整行省略，宁缺不编。
 */
export interface FlakySignal {
  suspect: boolean;
  label?: string | null;
  samples: number;
  passes: number;
  fails: number;
  inconclusive: number;
  window: number;
  min_samples: number;
}

/**
 * 报错句的逐字额度 = 300。推导：`run_record.error` 列宽就是 String(300)
 * （execution/models.py:45），库里根本存不下第 301 个字符——按库宽 clip，
 * 对库内真值零丢失；clipMarked 的截断标记只防「未来放宽列宽后悄悄吞尾」。
 * 不像 reportDetail 那样从单步 detail 逐条取错：那是报告页的形态（步骤树在它手里），
 * run 行自带的 error 就是「定论那一刻」的句子——也恰是后端 classify_failure 归因时
 * 读的那一句，草稿与归因同源，Pilot 看到的就是判定看到过的证据。
 */
export const RUN_ERROR_CLIP = 300;

/**
 * 超限提示句的额度：句式「…（草稿整体超限，末尾内容未带入：N 字符）」约 21 字 +
 * 数字位，留 64 足够——推导口径逐字同 debugPilot.ts 的 NOTE_BUDGET（那边实测这个
 * 句子塞得下六位以上数字）。先在 20000-64 处切头，提示句才装得回去：
 * 拿 20000 直接切、再把提示句接在尾巴上，总长就超了（截断器自己超限 = 说谎）。
 */
const NOTE_BUDGET = 64;

/**
 * 草稿的「谁在说话」层：字段面（对象/状态/失败类型/ID/环境/报错）由本模块统一，
 * 但**称呼随页面变**——运行列表里问的是「这次运行」，报告详情里问的是「这份报告」，
 * 而且报告页的锚点键在 D84 就落地成「报告对象：/报告 ID：」（e2e 与单测逐字钉死）。
 * 让两处各拼一遍字段面 = 归因段两份实现，必然漂移；把称呼做成参数 = 只漂移该漂移的。
 * 默认值是运行页那三处（runs.tsx 不传即沿用），报告页显式覆写。
 */
export interface PilotDraftVoice {
  /** 首句问句。默认按状态给「解释失败原因」/「解读结果」两式。 */
  ask?: string;
  /** 对象行标签，默认「运行对象：」。 */
  subjectLabel?: string;
  /** ID 行标签，默认「运行 ID：」。 */
  idLabel?: string;
}

/**
 * run 上下文 → Pilot 草稿。未失败（passed/queued/running/fake_error）的运行同样
 * 产出合理草稿（首句换成中性问法、失败类型段整段省略），任何输入都不抛。
 *
 * 进草稿字段的裁定（每行都有存在理由，与 reportDetail.tsx askPilot 的骨架同源）：
 * - 主体名（类型）：Pilot 要先知道「解释的是什么东西」；类型走 runVocab 中文标签，
 *   词表外渲染原文（宁可生码，不可撒谎）；
 * - 运行状态：结论句（「失败」还是「取消」处置路径完全不同，靠状态区分）；
 * - 失败类型 + 下一步建议：仅对「会被写归因值的行」（WRITTEN_STATUSES，镜像后端）
 *   或列值非空的行出现；NULL 走未分类话术——这就是 D425 相对 D84 旧草稿的新增半件；
 * - 稳定性推断：flaky 段在场才写，且是推断语气；
 * - 运行 ID / 环境：回跳锚点与复现条件（env_name 列宽 String(100)，不 clip）；
 * - 报错原文：clip 到库宽（RUN_ERROR_CLIP 推导见上）。
 * subject_name（String(200)）与 env_name（String(100)）的列宽就是天然上界，
 * 拼进 ≤20000 的总额度里碰不到边，不逐字段 clip。
 */
export function buildRunPilotDraft(
  run: RunRowProjection,
  flaky: FlakySignal | null | undefined,
  voice?: PilotDraftVoice,
): string {
  const written = WRITTEN_STATUSES.includes(run.status);
  const lines: string[] = [
    voice?.ask ?? (written
      ? "请帮我解释这次运行的失败原因。"
      : "请帮我解读这次运行的结果。"),
    "",
  ];
  if (run.subject_name) {
    lines.push((voice?.subjectLabel ?? "运行对象：") + run.subject_name
      + "（" + (SUBJECT_TYPES[run.subject_type]?.label ?? run.subject_type) + "）");
  }
  lines.push("运行状态：" + (STATUSES[run.status]?.label ?? run.status));
  // 失败类型段：写归因值的状态、或列上真有值的行，才有话可说。
  // passed + NULL 是「本来就没有失败」，整段省略；failed + NULL 是「判不出来」，
  // 必须开口说未分类——把判不出来演成没失败就是撒谎（failureVocab 头注同源纪律）。
  if (written || run.failure_kind != null) {
    lines.push("失败类型：" + failureKindLabel(run.failure_kind));
    const sug = failureKindSuggestion(run.failure_kind);
    if (sug) lines.push("下一步建议：" + sug);
  }
  // flaky 段：在场才写；suspect 是后端推断位，前端不重算。
  // 「近 N 次」的 N 取 **samples（实际取到的已完成样本数）**而不是 window（窗口上限）：
  // 样本没取满时把窗口吹成样本数就是夸大证据面——宁小勿夸。
  // 误报/取消占样本位但不进两桶（FlakyOut.inconclusive 注释），非零时如实带出，
  // 免得「通过 3 / 失败 2」旁边凭空少了 1 次对不上账。
  if (flaky) {
    const evidence = "近 " + flaky.samples + " 次里 通过 " + flaky.passes + " / 失败 " + flaky.fails
      + (flaky.inconclusive > 0 ? " / 误报取消 " + flaky.inconclusive : "");
    lines.push("稳定性推断：" + (flaky.suspect
      ? (flaky.label ?? "疑似不稳定") + "（" + evidence + "）"
      : "未见不稳定信号（" + evidence + "）"));
  }
  lines.push((voice?.idLabel ?? "运行 ID：") + run.id);
  if (run.env_name) lines.push("环境：" + run.env_name);
  if (run.error) lines.push("运行级报错：" + clipMarked(run.error, RUN_ERROR_CLIP));

  const draft = lines.join("\n");
  // 兜底闸：复用 PILOT_DRAFT_MAX（= 后端 MessageIn.content max_length，推导在
  // debugPilot.ts:15）。按本模块的字段面草稿其实顶不到边（各段都有列宽/话术上界，
  // 合计 < 1k）——这道闸防的是上游异常数据与未来加段，超限时如实说出少了多少字符，
  // 和 debugPilot 的兜底同一句话术，Pilot 侧看到的截断说明全站一致。
  if (draft.length <= PILOT_DRAFT_MAX) return draft;
  const head = draft.slice(0, PILOT_DRAFT_MAX - NOTE_BUDGET);
  return head + "\n…（草稿整体超限，末尾内容未带入：" + (draft.length - head.length) + " 字符）";
}

/**
 * 接线入口（与 debugPilot.askPilotAboutDebug 同形）：拼草稿、注入 seedDraft，完事。
 * 不开窗逻辑、不发消息、不建会话——seedDraft 的副作用面（开窗+填框）由 store 定义，
 * 本模块连它长什么样都不需要知道，所以单测里传 vi.fn() 就能钉。
 */
export function askPilotAboutRun(
  run: RunRowProjection,
  flaky: FlakySignal | null | undefined,
  seedDraft: (text: string) => void,
): void {
  seedDraft(buildRunPilotDraft(run, flaky));
}
