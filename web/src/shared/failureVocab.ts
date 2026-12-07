// D422 失败类型词表的前端只读投影（D425「解释这次失败」带上下文开窗的前置件）。
//
// 【真源在哪端】后端 `backend/app/shared/failure_kind.py`。它的模块 docstring 自称
// 「唯一真源（失败类型 key + 中文标签 + 下一步建议）」，且 docstring 明写
// `FAILURE_KIND_PATTERN` 就是留给前端对表的锚（同 `fake_error.SUBJECT_PATTERN` 的用法）。
// 本文件是**投影**：键集、枚举序、标签/建议文案必须与后端逐字相等——
// `failureVocab.contract.test.ts` 从后端源码当场抠表对一遍：后端改了文案没同步这里会红，
// 这里改了文案没同步后端同样红。真源端是后端：两处不一致时改这边，不是反过来。
//
// 【为什么是「测试读盘」而不是「运行时读盘」——D425 关键设计裁定，留痕】
// 浏览器运行时读不到 backend/ 下的 .py：vite 只服务 web/，生产构建更不含后端源码。
// 候选机制只有三条路：
//   a) 运行时读盘——物理上不可能，不议；
//   b) 构建期 codegen（脚本从 .py 生成 .ts）——给 web 侧加一步构建依赖，
//      `tsc -b` 的绿从此取决于「有没有先跑生成」；忘跑 = 编译绿 + 跨端口径漂移，
//      恰好复刻本仓反复在清的「静默旧抄本」病灶（为了 10 个季度级变更频率的键，
//      不值当引入这条流水线）；
//   c) 编译期常量 + 契约测试读盘对表（本文件采用的）——漂移在 commit 前的定向单测
//      即红，零构建耦合。本仓已三次选它：runVocab / fakeErrorVocab / subjectVocab，
//      本文件是同一范式的第四例，不另造机制。
//
// 【本文件不排序、不造色值】色值归调用方按 theme token 走（词表进色值就得引
// antd TagProps，node 环境跑单测的前提也随之变脆）；顺序固定 = 后端 FAILURE_KINDS
// 枚举序（后端 docstring：「键的枚举序 = 分布桶展示的固定序，前端不排序」），
// 调用方按 FAILURE_KIND_ORDER 给定的顺序渲染。

/** 词表键的显式联合：`keyof` 收得拢（`Record<string, string>` 会让 keyof 退化成
 *  string，「后端加值前端没跟」就没人管了）——声明形状口径同 fakeErrorVocab.ts:17。 */
export type FailureKindKey =
  | "timeout" | "network_error" | "http_status" | "assertion_failed"
  | "selector_not_found" | "script_error" | "env_unavailable" | "config_missing"
  | "interrupted" | "cancelled";

/** 固定展示序 = 后端 FAILURE_KINDS 的元组序（契约测试连**顺序**一起钉，
 *  不只是集合相等：后端加一类时必须显式在这里排位次，不许随机插在某个位置）。 */
export const FAILURE_KIND_ORDER: readonly FailureKindKey[] = [
  "timeout", "network_error", "http_status", "assertion_failed",
  "selector_not_found", "script_error", "env_unavailable", "config_missing",
  "interrupted", "cancelled",
];

/** 中文标签，逐字镜像后端 FAILURE_KIND_LABELS。 */
export const FAILURE_KIND_LABELS: Readonly<Record<FailureKindKey, string>> = {
  timeout: "超时",
  network_error: "网络/连接失败",
  http_status: "HTTP 状态码不符",
  assertion_failed: "断言未通过",
  selector_not_found: "页面元素定位失败",
  script_error: "脚本执行失败",
  env_unavailable: "执行环境不可用",
  config_missing: "配置或依赖缺失",
  interrupted: "执行中断/引擎异常",
  cancelled: "已取消",
};

/** 每键的「下一步该做什么」，逐字镜像后端 FAILURE_KIND_SUGGESTIONS。 */
export const FAILURE_KIND_SUGGESTIONS: Readonly<Record<FailureKindKey, string>> = {
  timeout: "确认被测服务响应是否变慢或网络拥塞；确属慢接口可上调步骤/运行的超时上限。",
  network_error: "确认目标地址、端口与防火墙；服务未起或地址写错时先修可达性，再重跑。",
  http_status: "对比期望与实际状态码：是被测行为变了（更新断言）还是接口真坏了（提缺陷）。",
  assertion_failed: "逐条看未通过的断言（期望 vs 实际），判定是断言过期还是功能回归。",
  selector_not_found: "页面结构可能改版：用元素库/录制重新核对定位器，再重跑该步。",
  script_error: "看脚本原文与报错行；沙箱内异常或环境脚本语法错都在这里。",
  env_unavailable: "检查执行机自身：浏览器/chromium、协议驱动、Python 依赖、环境绑定是否就绪。",
  config_missing: "按错误原文补齐缺失项：环境连接、变量、脚本正文、用例本体。",
  interrupted: "执行进程被杀或引擎抛穿：查看是否超时被回收/服务重启，必要时重跑。",
  cancelled: "有人取消了这次运行；如需结论请重新执行。",
};

/** NULL（未判定）桶的展示名与键，镜像后端 UNCLASSIFIED_KEY / UNCLASSIFIED_LABEL。
 *  这不是词表键（不进 pattern）：NULL = 「未判定」（含词表落地前的全部存量行，
 *  迁移 0092 零回填），**不等于「无失败」**——把它算进任何具名类型就是说谎，
 *  把它当 passed 的证据同样是谎（两个方向都由后端 docstring 钉死）。 */
export const FAILURE_UNKNOWN_KEY = "unknown";
export const FAILURE_UNKNOWN_LABEL = "未分类（存量未判定或信号不足）";
/** 未分类桶的建议镜像后端 failure_services.py 的 `_UNCLASSIFIED_SUGGESTION`
 *  （那张按键的建议表收不下非词表键，所以这条话术住在读面端）。 */
export const FAILURE_UNKNOWN_SUGGESTION =
  "这批行没有归因依据（词表落地前的存量，或定论句里信号不足）：逐条看错误信息；确认口径后可回填，不自动猜。";

/** 「哪些状态会被写归因值」，镜像后端 WRITTEN_STATUSES = failed/error/cancelled。
 *  这是「该行值不值得解释归因」的闸（fake_error 不在其中：D325 口径它既不计
 *  通过也不计失败，不是失败子类）。前端自己另造一套「算失败」的集合必然漂，
 *  所以直接镜像后端那条并被契约测试钉住；注意它与 workbench FAIL_STATUSES
 *  （failed/error）不同轴——那条管「什么算失败」，这条管「哪些行带归因值」。 */
export const WRITTEN_STATUSES: readonly string[] = ["failed", "error", "cancelled"];

/**
 * 归因键 → 中文标签。给「会被写归因值的行」（WRITTEN_STATUSES）用：
 * - null/undefined（列值 NULL）→ 未分类展示名——诚实口径：NULL 是「没判定出来」，
 *   不是「没有失败」，展示层必须有话可说且不说错；
 * - 词表外的字符串（后端加了新键、前端投影还没跟上的窗口）→ **渲染原文**，
 *   绝不回落成友好标签（「宁可生码，不可撒谎」，口径同 runVocab.vocabMeta）；
 * - 空串照实返回空串（fakeErrorVocab.test.ts 同款正对照：兜底不是吞空值）。
 */
export function failureKindLabel(kind: string | null | undefined): string {
  if (kind == null) return FAILURE_UNKNOWN_LABEL;
  return FAILURE_KIND_LABELS[kind as FailureKindKey] ?? kind;
}

/** 归因键 → 下一步建议。null（NULL 桶）→ 未分类建议；词表外键 → null，
 *  调用方整行省略——给没见过的类型编一句处置建议就是编造依据。 */
export function failureKindSuggestion(kind: string | null | undefined): string | null {
  if (kind == null) return FAILURE_UNKNOWN_SUGGESTION;
  return FAILURE_KIND_SUGGESTIONS[kind as FailureKindKey] ?? null;
}
