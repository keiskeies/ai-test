// 行操作（2026-12-03 交互规范 §3）：每行最多两个点击目标——主操作 + ⋯ 菜单。
//
// 为什么合并：密集行里一排 3–6 个图标会同时带来误点（删除紧挨详情）、扫读噪音
// （每行重复同一组图形）与危险暴露（删除常驻）。合并后每行只有一个稳定决策点。
//
// 规则：
//   · 主操作用文字（详情/打开），不用图标；
//   · ⋯ 菜单纯文字、无图标；按「查看 → 修改 → 危险」排序，危险项置底并红色；
//   · 菜单项支持 separatorBefore 分组；不可用项直接不传，不在行内摆禁用按钮。
//
// 2026-12-11 追加：这里**只管这一行自己的动作**。整批的批量动作不在这枚横向 ⋯ 里——
// 它住在行首勾选列右侧的竖排 ⋮（见 batchMenu.tsx 的 BatchMenuTrigger）：
// 「前面的竖排三点开批量菜单，后面的横向三点是本行操作」（业主口径）。
import type { ReactNode } from "react";
import { Button, Dropdown, Tooltip } from "antd";
import type { MenuProps } from "antd";
import { MoreHorizontal } from "lucide-react";

export interface RowActionItem {
  key: string;
  label: ReactNode;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** 这一项之前画一条分隔线（用于「修改 → 危险」之间）。 */
  separatorBefore?: boolean;
  /** 测试锚点：菜单项本身不带可查询的稳定 id。 */
  testId?: string;
}

/** 行内圆形图标按钮（MeterSphere 列表操作列形态：执行/编辑/删除/复制）。 */
export interface RowOperatorItem {
  key: string;
  label: string;
  icon: ReactNode;
  onClick: () => void;
  /** info=执行蓝，primary=主色紫，success=成功绿，danger=红。 */
  tone?: "info" | "primary" | "success" | "warning" | "danger";
  /** circle=28px 圆形图标（默认），text=文字链接（MS 功能用例列表形态）。 */
  variant?: "circle" | "text";
  disabled?: boolean;
  loading?: boolean;
  testId?: string;
}

export interface RowActionsProps {
  /** 主操作：文字链接。省略时只显示 ⋯（如运行记录）。 */
  primary?: { label: ReactNode; onClick: () => void; disabled?: boolean; testId?: string };
  /** 行内常驻圆形图标按钮（位于 ⋯ 之前）。 */
  operators?: RowOperatorItem[];
  /** 尾随插槽：位于 operators 之后、⋯ 之前。计划列表的「星标」就是 MS 的 opt-behind
   *  形态——它是写动作（:update 门），不是文字主操作，也不该挤进名称列。 */
  trail?: ReactNode;
  items?: RowActionItem[];
  testId?: string;
  /** 紧凑模式：28 高（默认），用于 40/48 行高的表格。 */
  compact?: boolean;
}

export default function RowActions({ primary, operators = [], trail, items = [], testId, compact = true }: RowActionsProps) {
  const menuItems: MenuProps["items"] = [];
  items.forEach((it) => {
    if (it.separatorBefore) menuItems.push({ type: "divider", key: `div-${it.key}` });
    menuItems.push({
      key: it.key,
      label: it.testId ? <span data-testid={it.testId}>{it.label}</span> : it.label,
      danger: it.danger,
      disabled: it.disabled,
    });
  });
  const onClick: MenuProps["onClick"] = ({ key }) => {
    items.find((i) => i.key === key)?.onClick();
  };
  return (
    <span className={"tp-rowactions" + (compact ? " tp-rowactions--compact" : "")} data-testid={testId}>
      {primary ? (
        <Button type="link" size="small" disabled={primary.disabled}
          data-testid={primary.testId} onClick={primary.onClick} className="tp-rowactions-main">
          {primary.label}
        </Button>
      ) : null}
      {operators.length > 0 ? (
        <span className="tp-rowactions-ops">
          {operators.map((op) => op.variant === "text" ? (
            <Button key={op.key} type="link" size="small"
              className={"tp-rowactions-textop" + (op.tone === "danger" ? " tp-rowactions-textop--danger" : "")}
              disabled={op.disabled} loading={op.loading}
              data-testid={op.testId} onClick={op.onClick}>{op.label}</Button>
          ) : (
            <Tooltip key={op.key} title={op.label}>
              <Button shape="circle" size="small"
                className={"tp-rowactions-op tp-rowactions-op--" + (op.tone ?? "primary")}
                icon={op.icon} aria-label={op.label} disabled={op.disabled} loading={op.loading}
                data-testid={op.testId} onClick={op.onClick} />
            </Tooltip>
          ))}
        </span>
      ) : null}
      {trail ? <span className="tp-rowactions-trail">{trail}</span> : null}
      {items.length > 0 ? (
        <Dropdown menu={{ items: menuItems, onClick }} trigger={["click"]} placement="bottomRight">
          <Button type="text" size="small" icon={<MoreHorizontal size={18} strokeWidth={1.75} />}
            aria-label="更多操作" data-testid={testId ? `${testId}-more` : undefined}
            className="tp-rowactions-more" />
        </Dropdown>
      ) : null}
    </span>
  );
}
