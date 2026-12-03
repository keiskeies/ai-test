// 指标块（C0）：工作台 / 概览页里「一个标签 + 一个数 + 一句口径」的标准画法。
//
// 为什么不用 antd Statistic：它的 title 固定 12px、value 行高随字号线性放大（28px 数字
// 会被撑成 40px 高，卡内对不齐），且单位只能拼在 value 字符串里，没法单独降一级颜色。
// 自己画 6 行 CSS 换来三件事：三档字号、单位/数字分离、数字等宽。
//
// 视觉规矩（《组件化与局部滚动规范》§3.5）：
//   · 数字一律 tabular-nums：切换项目时 231 → 47 不能让整行左右跳；
//   · 单位 14px text-3，与数字基线对齐但不抢重量；
//   · hint 单行省略，完整文案进 title（口径不能删，只能收）。
import type { ReactNode } from "react";

export interface StatBlockProps {
  label: ReactNode;
  value: ReactNode;
  /** 单位：%、次、个…… 单独一级，不拼进 value 字符串。 */
  unit?: string;
  /** 一句口径（如「有效分母 6/7 天」）。 */
  hint?: ReactNode;
  /** 口径的语气：danger 用于「失败 N 次」这类需要一眼看见的负向事实。 */
  hintTone?: "default" | "danger";
  size?: "xl" | "lg" | "md" | "sm";
  /** 迷你柱：给 7 个点就画 7 格，最后一格用品牌色标记"当前"。 */
  spark?: number[];
  testId?: string;
}

export default function StatBlock({
  label, value, unit, hint, hintTone = "default", size = "md", spark, testId,
}: StatBlockProps) {
  const max = spark && spark.length ? Math.max(...spark, 1) : 1;
  return (
    <div className={`tp-stat tp-stat--${size}`} data-testid={testId}>
      <div className="tp-stat-label">{label}</div>
      <div className="tp-stat-valuerow">
        <span className="tp-stat-value">{value}</span>
        {unit ? <span className="tp-stat-unit">{unit}</span> : null}
        {spark && spark.length > 0 ? (
          <span className="tp-stat-spark" aria-hidden>
            {spark.map((v, i) => (
              <i
                key={i}
                className={"tp-stat-bar" + (i === spark.length - 1 ? " tp-stat-bar--last" : "")}
                style={{ height: `${Math.max(2, Math.round((Math.max(0, v) / max) * 100))}%` }}
              />
            ))}
          </span>
        ) : null}
      </div>
      {hint ? (
        <div className={`tp-stat-hint${hintTone === "danger" ? " tp-stat-hint--danger" : ""}`}
          title={typeof hint === "string" ? hint : undefined}>{hint}</div>
      ) : null}
    </div>
  );
}
