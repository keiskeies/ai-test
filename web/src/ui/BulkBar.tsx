// 批量条（2026-12-03 交互规范 §4/§5）：选择状态的唯一展示处。
//
// 三条硬规则：
//   · 选择范围永远可见：本页 N 条中的 M / 已选全部 N 条（当前筛选）；
//   · 不在本组件里猜业务：动作由页面传入（导出/移动/回收…），组件只管排序位与布局；
//   · Esc 与右侧关闭都清空选择（keydown 由页面/网格层统一处理，这里提供 onClear）。
import type { ReactNode } from "react";
import { Button } from "antd";
import { X } from "lucide-react";

export interface BulkBarProps {
  /** 已选条数。 */
  count: number;
  /** 当前页可见条数（page 范围时用于「本页 20 条中的 12」）。 */
  pageCount?: number;
  /** 当前筛选下的总数（用于「选择全部 231 条」）。 */
  totalCount?: number | null;
  /** 当前选择范围：本页 / 全部（跨页）。 */
  scope?: "page" | "all";
  /** 从本页切到全部；不传则不显示入口。 */
  onSelectAll?: () => void;
  /** 从全部退回本页/清空；全部范围时显示「取消全选」。 */
  onCancelAll?: () => void;
  onClear: () => void;
  /** 动作组：页面按 安全 → 中性 → 可恢复 → 不可逆 的顺序传入。 */
  actions?: ReactNode;
  busy?: boolean;
  testId?: string;
  /** 自定义计数文案（老页面的「已选 N 项」「已全选当前筛选下 N 项」口径）。 */
  pageLabel?: ReactNode;
  allLabel?: ReactNode;
}

export default function BulkBar({
  count, pageCount, totalCount, scope = "page",
  onSelectAll, onCancelAll, onClear, actions, busy, testId = "bulk-bar",
  pageLabel, allLabel,
}: BulkBarProps) {
  const all = scope === "all";
  return (
    <div className="tp-bulkbar" data-testid={testId} role="status" aria-live="polite">
      <span className="tp-bulkbar-count">
        {all ? (allLabel ?? (
          <>已选全部 <strong>{count}</strong> 条（当前筛选）</>)) : (pageLabel ?? (
          <>
            已选 <strong>{count}</strong> 条
            {pageCount ? <span className="tp-bulkbar-sub">（本页 {pageCount} 条中的 {count}）</span> : null}
          </>))}
      </span>
      {!all && onSelectAll && totalCount != null && totalCount > count ? (
        <Button type="link" size="small" data-testid="bulk-select-all" onClick={onSelectAll}>
          选择全部 {totalCount} 条
        </Button>
      ) : null}
      {all && onCancelAll ? (
        <Button type="link" size="small" data-testid="bulk-cancel-all" onClick={onCancelAll}>
          取消全选
        </Button>
      ) : null}
      <span className="tp-bulkbar-spacer" />
      <span className="tp-bulkbar-actions">
        {actions}
        <Button type="text" size="small" icon={<X size={14} />} aria-label="清空选择"
          data-testid="bulk-clear" disabled={busy} onClick={onClear} />
      </span>
    </div>
  );
}
