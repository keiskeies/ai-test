// 空态四变体（2026-12-03 产品化改版）：首次为空 / 筛选无结果 / 加载失败 / 无权限。
//
// 为什么不让页面直接用 StateView：四种空态的**语气与行动**不同，但版式相同。
// 这里把"是什么"（variant）与"怎么说"（title/desc/动作）分开，页面只提供文案与动作；
// 视觉一致性与图标选择收在一处。StateView 仍保留，老调用点可继续用。
import type { ReactNode } from "react";
import StateView from "./StateView";
import type { StateKind } from "./StateView";

export type EmptyVariant = "first" | "filtered" | "error" | "locked";

const KIND: Record<EmptyVariant, StateKind> = {
  first: "empty",
  filtered: "filtered",
  error: "error",
  locked: "locked",
};

export interface EmptyStateProps {
  variant?: EmptyVariant;
  title: ReactNode;
  desc?: ReactNode;
  /** 主行动：新建、重试、清除筛选。 */
  primary?: ReactNode;
  /** 次行动：帮助、返回。 */
  secondary?: ReactNode;
  compact?: boolean;
  testId?: string;
  /** 兼容旧 Empty 的 children（附加动作/说明）。 */
  children?: ReactNode;
}

export default function EmptyState({
  variant = "first", title, desc, primary, secondary, compact, testId, children,
}: EmptyStateProps) {
  const extra = children ? <div style={{ marginTop: 8 }}>{children}</div> : null;
  const action = primary || secondary || extra ? (
    <div className="tp-empty-actions">
      {primary}
      {secondary}
      {extra}
    </div>
  ) : undefined;
  return (
    <StateView
      kind={KIND[variant]}
      title={title}
      desc={desc}
      action={action}
      compact={compact}
      testId={testId}
    />
  );
}
