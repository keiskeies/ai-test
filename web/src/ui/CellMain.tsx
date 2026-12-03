// 双行单元格（C0）：列表里「名称 + 路径/编号」的固定节奏。
//
// 现状：22 个列表页各自拼 <div><span>名</span><span className="tp-text-sm">路径</span></div>，
// 行内间距 0/2/4px 三种，副行有的 11px 有的 12px，窄列下主副行互相挤成三行。
//
// 规矩（《组件化与局部滚动规范》§3.6）：
//   · 主行 13/20 text-1，副行 12/18 text-3，行内 gap 2；
//   · 两行都单行省略，完整值进 title——列表里不允许"折行换高度"，
//     一折行就整表行高不齐（这是"看起来乱"最常见的来源）；
//   · 副行可 mono（接口路径 / 用例编号），mono 时开 tabular-nums。
import type { ReactNode } from "react";

export interface CellMainProps {
  main: ReactNode;
  sub?: ReactNode;
  /** 副行用等宽字体：路径、ID、编号。 */
  mono?: boolean;
  /** 主行完整文案（默认取 main 的字符串形式）。 */
  title?: string;
  testId?: string;
}

export default function CellMain({ main, sub, mono, title, testId }: CellMainProps) {
  const mainText = title ?? (typeof main === "string" ? main : undefined);
  return (
    <div className="tp-cell" data-testid={testId}>
      <span className="tp-cell-main" title={mainText}>{main}</span>
      {sub !== undefined && sub !== null && sub !== "" ? (
        <span className={"tp-cell-sub" + (mono ? " tp-cell-sub--mono" : "")}
          title={typeof sub === "string" ? sub : undefined}>{sub}</span>
      ) : null}
    </div>
  );
}
