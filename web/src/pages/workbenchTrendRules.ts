// 趋势图的数据密度规则（D419，§7.2 阈值表）——纯逻辑，与画图分开放。
//
// 为什么单独成文件而不住在 workbenchTrend.tsx：那个模块静态引着 echarts/core，
// workbench.tsx 对它只能 `lazy(() => import(...))`（文件头有 bundle 纪律实测：
// 静态引会让 index 路由的首屏背上 458 kB 的图引擎）。而分支判据是**页面**要用的
// ——挂在 lazy 里就没法同步问「该渲染哪一支」。所以判据放这里（零依赖），
// workbenchTrend.tsx 再导出同一份，两个入口指同一个真相。
// 于是这里**什么都不 import**：判据只吃 `validDays`（调用方自己数出来的整数），
// 一旦引 `TrendPoint` 那种 type 就等于把「本文件零依赖」的承诺挂在了上游模块的
// 重构上——上游加一条静态 import，这条零依赖承诺会静默失效。

// 「有效天数」的**代码真实口径**（先核 workbench.tsx 的 validRateDays 再写阈值，不是照抄规格措辞）：
//   validDays = daily.filter((d) => d.pass_rate !== null).length
// 即「有有效分母的日子」，**不是**「有运行的日子」——跑过但分母为 0（全 skip）的那天同样不算。
// 于是 §7.2 与旧注释里「只有 N 天有执行」的字面与这把尺有出入（有执行 ≠ 有分母）。
// 那句文案是诚实口径句子：按纪律**原样冻结**，只许整句搬进 tooltip，不许改写、不许删；
// 阈值判断一律按 validDays（这把尺度量的是「能不能画」，与措辞历史无关）。
export const TREND_FULL_MIN_DAYS = 5; // ≥5：完整折线（0–100% 轴，断点 connectNulls=false）
export const TREND_SPARSE_MIN_DAYS = 2; // 2–4：主数字 + 迷你柱 + 一句为什么（不画坐标系）

export type TrendDensity = "chart" | "sparse" | "single";

/** §7.2 阈值表的分派（纯函数，jsdom 可钉）：
 *  · validDays ≥5 → "chart"：完整折线，y 轴 0–100%，无运行/无分母的日子断点不连线。
 *  · 2–4          → "sparse"：主数字 + 七格迷你柱 + 「近 7 天有 N 天数据」。
 *  · 0–1          → "single"：**不画坐标系**——主数字（0 或无 →「暂无数据」）+
 *                    最近一次执行摘要 + 「去运行」按钮。迷你柱也不画：一根柱
 *                    立在七格轨道上仍是一副坐标系。
 *  调用方还有一条优先于本函数的正当空态：runs_7d=0（窗口一次没跑）→ EmptyState
 *  「近 7 天还没有执行记录」——那是「没发生」；0–1 天是「发生了但不够画」。 */
export function trendDensity(validDays: number): TrendDensity {
  if (validDays >= TREND_FULL_MIN_DAYS) return "chart";
  if (validDays >= TREND_SPARSE_MIN_DAYS) return "sparse";
  return "single";
}

/** 稀疏态的一句为什么（诚实口径句子，原样冻结）：≤1 天说「只有 N 天有执行」——
 *  这一支现在只有 2/3/4 天会走到，句子取 2–4 天分支；0–1 天的「只有 1 天有执行」
 *  整句原样进 single 分支的 tooltip（§7.2：口径解释写字不写画布旁）。 */
export function trendSparseNote(validDays: number): string {
  return validDays <= 1 ? `近 7 天只有 ${validDays} 天有执行` : `近 7 天有 ${validDays} 天数据`;
}

/** 口径解释进 tooltip（§7.2「不写字在画布旁」）：此前是 SectionCard 的 desc，
 *  现**逐字**搬进标题旁的 info 浮层——一字未动，只是换了位置。 */
export const TREND_CALIBER_TIP = "每日通过率；无运行的日子断点，不连成直线";
