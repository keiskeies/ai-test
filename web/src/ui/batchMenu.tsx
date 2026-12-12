// 批量动作的**挂载点**（2026-12-11 业主口径：不再插一条横条，收进行首竖排 ⋮ 的小弹窗）。
//
// 为什么不是 BulkBar 那样一条横杠：
//   · 横条是「插进 DOM 的第三层」——标题栏下面多一行，表格整体被顶下去，勾选越多页面越跳；
//   · 同一件事在后台出现两处入口（ProTable 自带的灰条 + 我们的绿条）时，业主看到的是
//     「已选 20 项」写两遍，还各带一个「取消选择」；
//   · 参考产品的做法是：勾了之后在「批量处理（选中 N 项）」这一个小菜单里一次列全。
//
// 所以这里只提供**声明**：页面把「已选几条 + 这批动作 + 取消选择」交给 AdminTable，
// AdminTable 用 Provider 往下传，并**在勾选列右侧**摆一枚竖排 ⋮（BatchMenuTrigger）。
// 竖排 ⋮ 是批量入口；行尾的横向 ⋯（RowActions）只管这一行自己——两个入口、两件事，
// 不再像 2026-12-11 上午那版把批量项塞进行尾菜单（业主：前后两种点各管各的）。
// 页面里不再出现任何批量条 DOM。
import { createContext, useContext } from "react";
import { Button, Dropdown } from "antd";
import type { MenuProps } from "antd";
import { MoreVertical } from "lucide-react";
import type { RowActionItem } from "./RowActions";

export interface BatchMenuSpec {
  /** 已选条数；0 时不往菜单里塞任何批量项（避免空标题）。 */
  count: number;
  /** 当前筛选下的总数；有值且大于已选时给一条「选择全部 N 条」。 */
  totalCount?: number | null;
  /** 当前选择范围：本页 / 全部（跨页）。「全部」时不再给「选择全部」。 */
  scope?: "page" | "all";
  onSelectAll?: () => void;
  /** 取消选择（菜单底部，与 BulkBar 原来的右侧 × 同一个动作）。 */
  onClear?: () => void;
  /** 批量动作，按 安全 → 中性 → 可恢复 → 不可逆 排列（危险项由页面自己置底）。 */
  actions: RowActionItem[];
  /** 菜单分组标题的测试锚点（沿用各页原来的 *-batch-bar 名字，测试与 e2e 不用改名）。 */
  testId?: string;
  /** 批量请求进行中：整组置灰，防止连点二次提交。 */
  busy?: boolean;
}

const BatchMenuContext = createContext<BatchMenuSpec | null>(null);

export const BatchMenuProvider = BatchMenuContext.Provider;

export function useBatchMenu(): BatchMenuSpec | null {
  return useContext(BatchMenuContext);
}

/**
 * useRowSelect 的 bulk 三段（计数/范围/清空）→ 菜单 spec 的样板换算。
 * 页面只要写「动作 + testid」，不再逐字抄 count/totalCount/scope/onClear。
 * 未勾选时返回 null：AdminTable 那边就不挂 Provider，菜单里也不会多一段空标题。
 */
export function rowSelBatch(
  bulk: {
    count: number;
    totalCount: number | null;
    scope: "page" | "all";
    onSelectAll?: () => void;
    onClear: () => void;
  },
  actions: RowActionItem[],
  testId: string,
  busy?: boolean,
): BatchMenuSpec | null {
  if (bulk.count === 0 || actions.length === 0) return null;
  return {
    count: bulk.count,
    totalCount: bulk.totalCount,
    scope: bulk.scope,
    onSelectAll: bulk.onSelectAll,
    onClear: bulk.onClear,
    actions,
    testId,
    busy,
  };
}

/** 批量项在菜单里的 key 前缀。页面给批量与行内动作起同一个名字（都叫 del/run）是常态，
 *  不加前缀就会点到别的那一条——「批量回收」按着单行去删。前缀只作用于菜单 key。 */
const BATCH_PREFIX = "tp-batch:";

function toBatchItem(it: RowActionItem, forceDisabled?: boolean): NonNullable<MenuProps["items"]>[number] {
  return {
    key: BATCH_PREFIX + it.key,
    label: it.testId ? <span data-testid={it.testId}>{it.label}</span> : it.label,
    danger: it.danger,
    disabled: forceDisabled ? true : it.disabled,
  };
}

/** 一段菜单：标题 + 批量动作 + 「选择全部 N 条」+「取消选择」。 */
function batchEntries(b: BatchMenuSpec): NonNullable<MenuProps["items"]> {
  return [{
    type: "group",
    key: "tp-batch",
    label: (
      <span className="tp-batch-title" data-testid={b.testId}>
        批量处理（选中 {b.count} 项）
      </span>
    ),
    children: [
      ...b.actions.map((it) => toBatchItem(it, b.busy)),
      ...(b.onSelectAll && b.scope !== "all" && (b.totalCount ?? 0) > b.count && !b.busy
        ? [toBatchItem({
          key: "select-all",
          label: `选择全部 ${b.totalCount} 条`,
          onClick: b.onSelectAll,
          testId: "bulk-select-all",
        })]
        : []),
      ...(b.onClear
        ? [toBatchItem({ key: "clear", label: "取消选择", onClick: b.onClear, testId: "bulk-clear", disabled: b.busy })]
        : []),
    ],
  }];
}

/** 菜单点击分发；返回 true 表示这一下已被批量菜单吃掉。 */
function dispatchBatch(b: BatchMenuSpec, key: string): boolean {
  if (!key.startsWith(BATCH_PREFIX)) return false;
  const k = key.slice(BATCH_PREFIX.length);
  if (k === "select-all") { b.onSelectAll?.(); return true; }
  if (k === "clear") { b.onClear?.(); return true; }
  b.actions.find((i) => i.key === k)?.onClick();
  return true;
}

/**
 * 行首的竖排 ⋮（批量入口）——**只在表头出现一枚**（业主 2026-12-11 照 MS 的裁定）：
 * 它住在勾选列里（SelectScopeTitle 的 .tp-sel-head-batch 槽），行里不再每行塞一枚；
 * 那一格恒定占 24px，勾上第一行时数据列不会被往右推。
 * 没勾选 / 这批没有批量动作时不画——空菜单比没有入口更容易让人以为坏了。
 */
export function BatchMenuTrigger() {
  const batch = useBatchMenu();
  if (!batch || batch.count === 0 || batch.actions.length === 0) return null;
  return (
    <span className="tp-batch-trigger">
      <Dropdown
        trigger={["click"]}
        placement="bottomLeft"
        menu={{ items: batchEntries(batch), onClick: ({ key }) => { dispatchBatch(batch, key); } }}
      >
        <Button type="text" size="small" aria-label="批量操作" data-testid="batch-menu-trigger">
          <MoreVertical size={16} strokeWidth={2} />
        </Button>
      </Dropdown>
    </span>
  );
}
