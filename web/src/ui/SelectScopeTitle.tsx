// 表头「全选范围」控件（D291/D395）：复选框 + 范围箭头 + 批量入口（竖排 ⋮）。
// 点箭头出两项：选择可见数据（当前页）/ 选择所有数据（当前筛选下的全部）。
// 用 AnchorMenu（fixed 定位）而不是 antd Dropdown——理由见 D290 的注释。
//
// 2026-12-11 业主口径（照 MS）：批量 \(\vdots\) **只在表头出现一枚**，落在勾选列里；
// 行里不再每行塞一枚。⋮ 那一格恒定占位 24px（没勾选时是空的），
// 所以勾上第一行时数据列不会被往右推——宽度是预留的，不是临时长出来的。
import { useRef, useState } from "react";
import { Button, Checkbox, Menu } from "antd";
import { DownOutlined } from "./icons";
import AnchorMenu from "./AnchorMenu";
import { MAX_SELECT_ALL } from "../shared/selectAll";
import { BatchMenuTrigger } from "./batchMenu";

export default function SelectScopeTitle({ allSelected, pageAll, pageSome, visibleCount, totalCount,
  busy = false, scope = true, onToggle, onPickVisible, onSelectAll, testIdPrefix = "sel" }: {
  /** 已处于「所有数据」模式：表头恒勾 */
  allSelected: boolean;
  /** 当前页是否全勾 / 半勾 */
  pageAll: boolean;
  pageSome: boolean;
  /** 当前页条数与服务端总数（总数缺失时菜单里退化为可见条数，且禁用「所有数据」） */
  visibleCount: number;
  totalCount: number | null;
  busy?: boolean;
  /** 有没有「选择可见 / 选择全部」这个范围箭头。单页列表传 false：只留全选框。 */
  scope?: boolean;
  onToggle: (checked: boolean) => void;
  onPickVisible: (on: boolean) => void;
  onSelectAll: () => void;
  testIdPrefix?: string;
}) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const total = totalCount ?? visibleCount;
  // 总数缺失（游标式旧响应）或超过单批上限：不提供「所有数据」，避免半截选择
  const allDisabled = totalCount !== null && (totalCount === 0 || totalCount > MAX_SELECT_ALL);

  return (
    <span className="tp-sel-head">
      <Checkbox checked={allSelected || pageAll} indeterminate={!allSelected && pageSome}
        data-testid={`${testIdPrefix}-sel-page-all`} onChange={(e) => onToggle(e.target.checked)} />
      {scope ? (
        <Button ref={btnRef} size="small" type="text" className="tp-sel-head-caret"
          data-testid={`${testIdPrefix}-sel-scope`} aria-label="选择范围"
          icon={<DownOutlined />} loading={busy}
          onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }} />
      ) : null}
      {/* 批量入口：恒占 24px，勾选后才长出内容（不占位的话第一次勾选会把整行数据往右推）。 */}
      <span className="tp-sel-head-batch"><BatchMenuTrigger /></span>
      {scope ? (
        <AnchorMenu open={open} anchor={btnRef.current} minWidth={240}
          onClose={() => setOpen(false)} testId={`${testIdPrefix}-sel-menu`}>
          <Menu mode="vertical" selectable={false}
            items={[
              { key: "page", label: "选择可见数据（共 " + visibleCount + " 条）" },
              {
                key: "all",
                label: totalCount === null
                  ? "选择所有数据（总数未知）"
                  : totalCount > MAX_SELECT_ALL
                    ? "选择所有数据（共 " + total + " 条，超过单批上限 " + MAX_SELECT_ALL + "）"
                    : "选择所有数据（共 " + total + " 条）",
                disabled: allDisabled || busy,
              },
            ]}
            onClick={({ key }) => {
              setOpen(false);
              if (key === "page") onPickVisible(true);
              else onSelectAll();
            }} />
        </AnchorMenu>
      ) : null}
    </span>
  );
}
