// 列表勾选状态的唯一实现（2026-12-11 全站统一）。
//
// 为什么抽出来：此前 8 个页面各手抄一份 selected/selAll/pickVisible/selectAllData，
// 其余 20 张表干脆没有勾选列——同一套后台列表里一半能勾、一半不能，业主一眼就能看出来。
// 本 hook 只做四件事：
//   ① 勾选列宽固定 SELECT_COL_WIDTH：与 styles.css 的 .tp-sel-head 一起保证
//      「表头全选框」与「行勾选框」同轴；列里还留了 24px 的批量 ⋮ 槽（恒占位，
//      勾选后出现三个点时不把行数据往右推——业主 2026-12-11 照 MS 的口径）；
//   ② 表头一律用 SelectScopeTitle：有跨页全选入口（fetchAllIds）时多一枚范围箭头，
//      单页列表不画箭头（给单页列表弹「选择所有数据」是没有意义的两选项）；
//   ③ 上限 MAX_SELECT_ALL：超出就禁用「所有数据」，拉满被截断时明说只选了前 N 条；
//   ④ 筛选条件一变（resetKey）退出「所有数据」并清空勾选：跨筛选的残留选择会让
//      批量条上的条数对不上眼前这张表。
import { useCallback, useEffect, useMemo, useState } from "react";
import { message } from "antd";
import type { TableRowSelection } from "antd/es/table/interface";
import SelectScopeTitle from "./SelectScopeTitle";
import { MAX_SELECT_ALL } from "../shared/selectAll";

/** 选择列宽：全站唯一值。改这里等于改所有列表的勾选列。
 *  72 = 左内边距 12 + 勾选框 16 + 2px 间隙 + 24px 的批量 ⋮ 槽（恒定占位，勾选不推数据列）
 *  + 18 右内边距。再宽就会从本来刚好装满容器的表里挤出横向滚动
 *  （ui-elements 左树占 288、容器只有 884，88px 那版实测溢出 88px）。 */
export const SELECT_COL_WIDTH = 72;
/** 带「选择范围」箭头的表头要多 16px（箭头本身 + 间隙）：88 是实测出来的，
 *  箭头场景下 72 会让 ⋮ 越出勾选列 8px、压到下一列的表头上（api 页实测）。
 *  用哪一宽由 useRowSelect 按有没有 fetchAllIds 自动选；裸表按表头有没有箭头选。 */
export const SELECT_COL_WIDTH_SCOPE = 88;

export interface RowSelectOptions<T extends object> {
  /** 当前页行。 */
  rows: T[];
  /** 行主键（与 AdminTable 的 rowKey 同一口径）。 */
  getId: (row: T) => string;
  /** 当前筛选下的服务端总数；不传按当前页条数计。 */
  total?: number | null;
  /** 跨页全选：拉当前筛选下的全部 id。不传 = 只支持本页勾选。 */
  fetchAllIds?: () => Promise<{ ids: string[]; truncated: boolean }>;
  /** 是否出现勾选列（权限/视图门控）。 */
  enabled?: boolean;
  /** 筛选条件指纹：变了就清空勾选并退出「所有数据」。 */
  resetKey?: string;
  /** 表头 testid 前缀（透传给 SelectScopeTitle）。 */
  testIdPrefix: string;
}

export interface RowSelectState<T extends object> {
  selected: string[];
  selAll: boolean;
  selAllBusy: boolean;
  clear: () => void;
  pickVisible: (on: boolean) => void;
  selectAll: () => Promise<void>;
  /** 直接传给 AdminTable 的 rowSelection；不可选时为 undefined。 */
  rowSelection: TableRowSelection<T> | undefined;
  /** 直接喂给 batchMenu 的 rowSelBatch（计数/范围/清空）；页面不必逐字抄。 */
  bulk: {
    count: number;
    /** 仅当「勾选全部在当前页」时给出，否则用 pageLabel 说清跨页分布。 */
    pageCount?: number;
    totalCount: number | null;
    scope: "page" | "all";
    onSelectAll?: () => void;
    onCancelAll?: () => void;
    onClear: () => void;
    pageLabel?: React.ReactNode;
  };
}

export function useRowSelect<T extends object>(
  { rows, getId, total, fetchAllIds, enabled = true, resetKey = "", testIdPrefix }: RowSelectOptions<T>,
): RowSelectState<T> {
  const [selected, setSelected] = useState<string[]>([]);
  const [selAll, setSelAll] = useState(false);
  const [selAllBusy, setSelAllBusy] = useState(false);

  const clear = useCallback(() => { setSelected([]); setSelAll(false); }, []);

  // resetKey 只在「筛选真的变了」时变；首次挂载不清（初始就是空）。
  useEffect(() => { clear(); }, [resetKey, clear]);

  const pageKeys = useMemo(() => rows.map(getId), [rows, getId]);
  const pageAll = pageKeys.length > 0 && pageKeys.every((k) => selected.includes(k));
  const pageSome = pageKeys.some((k) => selected.includes(k));

  const pickVisible = useCallback((on: boolean) => {
    setSelAll(false);
    if (!on) {
      setSelected((prev) => prev.filter((k) => !pageKeys.includes(k)));
      return;
    }
    const next = [...selected];
    for (const k of pageKeys) if (!next.includes(k)) next.push(k);
    if (next.length > MAX_SELECT_ALL) {
      message.warning("单批最多选择 " + MAX_SELECT_ALL + " 条，超出的已忽略");
      setSelected(next.slice(0, MAX_SELECT_ALL));
      return;
    }
    setSelected(next);
  }, [pageKeys, selected]);

  const selectAll = useCallback(async () => {
    if (!fetchAllIds) return;
    setSelAllBusy(true);
    try {
      const r = await fetchAllIds();
      setSelected(r.ids);
      // 被上限截断时不许叫「已全选」——那不是全量，是前 500 条。
      setSelAll(!r.truncated);
      if (r.truncated) message.warning("当前筛选超过单批上限 " + MAX_SELECT_ALL + " 条，只选了前 " + r.ids.length + " 条");
    } catch {
      // client 已 toast；这里保留原选择，不假装成功
    } finally { setSelAllBusy(false); }
  }, [fetchAllIds]);

  const rowSelection: TableRowSelection<T> | undefined = useMemo(() => {
    if (!enabled) return undefined;
    return {
      selectedRowKeys: selected,
      preserveSelectedRowKeys: false,
      columnWidth: fetchAllIds ? SELECT_COL_WIDTH_SCOPE : SELECT_COL_WIDTH,
      onChange: (keys) => { setSelAll(false); setSelected(keys.map(String)); },
      columnTitle: (
        <SelectScopeTitle testIdPrefix={testIdPrefix}
          allSelected={selAll}
          pageAll={pageAll}
          pageSome={pageSome}
          visibleCount={rows.length}
          totalCount={total ?? rows.length}
          busy={selAllBusy}
          scope={!!fetchAllIds}
          onToggle={(on) => pickVisible(on)}
          onPickVisible={(on) => pickVisible(on)}
          onSelectAll={() => void selectAll()} />
      ),
    };
  }, [enabled, selected, fetchAllIds, testIdPrefix, selAll, pageAll, pageSome, rows.length, total, selAllBusy, pickVisible, selectAll]);

  return {
    selected, selAll, selAllBusy, clear, pickVisible, selectAll, rowSelection,
    bulk: (() => {
      // 跨页勾选时不能写「本页 20 条中的 25 条」——把本页命中数单列出来。
      const onPage = pageKeys.filter((k) => selected.includes(k)).length;
      const crossPage = onPage !== selected.length;
      return {
        count: selected.length,
        pageCount: crossPage ? undefined : rows.length,
        totalCount: total ?? null,
        scope: selAll ? "all" : "page",
        onSelectAll: fetchAllIds && !selAll ? () => void selectAll() : undefined,
        onCancelAll: selAll ? clear : undefined,
        onClear: clear,
        ...(crossPage ? {
          pageLabel: (
            <>
              已选 <strong>{selected.length}</strong> 条
              <span className="tp-bulkbar-sub">（本页 {rows.length} 条中的 {onPage}）</span>
            </>
          ),
        } : {}),
      };
    })(),
  };
}
