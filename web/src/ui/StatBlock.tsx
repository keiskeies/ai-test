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
import { useState } from "react";
import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { useNavigate } from "react-router-dom";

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
  /**
   * 下钻目标路由（L-2）。给整个块加"可点"的语义：整块点击 / 聚焦后 Enter·Space
   * 都跳这条路由（走 useNavigate，仓库是 createHashRouter）。不传 = 纯展示，
   * 与加这个 prop 之前逐字节相同，也不会多出 role=button 之类误导性的可点标记。
   */
  to?: string;
}

/** 壳：算迷你柱 + 决定走哪条渲染路。自己不碰 router hook（理由见 ClickableStat）。 */
function StatBlockCore(props: StatBlockProps) {
  const { value, unit, hint, hintTone = "default", size = "md", spark, testId, to } = props;
  const max = spark && spark.length ? Math.max(...spark, 1) : 1;
  const body = (
    <>
      <div className="tp-stat-label" title={typeof props.label === "string" ? props.label : undefined}>{props.label}</div>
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
    </>
  );
  return to
    ? <ClickableStat size={size} testId={testId} to={to}>{body}</ClickableStat>
    : <PlainStat size={size} testId={testId}>{body}</PlainStat>;
}

/** 不可点路：与加 to 之前逐字节相同的根节点，零 router 依赖。 */
function PlainStat({ size, testId, children }: {
  size: NonNullable<StatBlockProps["size"]>; testId?: string; children: ReactNode;
}) {
  return <div className={`tp-stat tp-stat--${size}`} data-testid={testId}>{children}</div>;
}

/**
 * 可点路（L-2）。为什么单独一个组件而不是在旧组件里加 if：
 *  · useNavigate 在 <Router> 之外**会直接抛**（react-router 的 invariant），而本组件
 *    存在 Router 外的渲染场景（StatBlock.test.tsx 历史四例全是裸 render，调用方从没
 *    被要求包过 Router）。hook 又不能条件调用，所以把"要 router"的代码整个搬进
 *    只在 to 存在时才挂载的子组件——to 的有无是调用方那里的稳定 UI 决定，不存在
 *    同一实例上 to 反复开关把 hook 序列打乱的实际场景。
 *  · 三件套 affordance：cursor + hover（主题 token，light/dark 两档都有定义）+
 *    键盘（role=button / tabIndex=0 / Enter·Space）。「可点」不能只给鼠标党。
 */
function ClickableStat({ size, testId, to, children }: {
  size: NonNullable<StatBlockProps["size"]>; testId?: string; to: string; children: ReactNode;
}) {
  const navigate = useNavigate();
  const [hover, setHover] = useState(false);
  const style: CSSProperties = hover
    ? { cursor: "pointer", background: "var(--tp-bg-hover)", borderColor: "var(--tp-border-hover)" }
    : { cursor: "pointer" };
  return (
    <div
      className={`tp-stat tp-stat--${size}`}
      data-testid={testId}
      role="button"
      tabIndex={0}
      data-drilldown="true"
      style={style}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onClick={() => navigate(to)}
      onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
        // Enter 与空格是 <button> 的原生触发键，这里手工补齐；空格默认滚页，接管成"激活"。
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          navigate(to);
        }
      }}
    >
      {children}
    </div>
  );
}

export default function StatBlock(props: StatBlockProps) {
  return <StatBlockCore {...props} />;
}
