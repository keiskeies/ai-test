// 卡底脚注（「左注 + 居中页码」）的唯一写法。
//
// 2026-11-26 统一时这段 grid 是逐页抄的；到 2026-12-08 已有 20 个页面各一份，
// 左注的间距/对齐开始分叉。这里只做一件事：把三段 grid（注 / 页码 / 空位）与那组
// 12px 内边距收进一处，页码仍走受控的 ListPager（状态归页面，组件不记）。
//
// 为什么左注允许传空串：它是口径说明（失败「本行计数不作数」/「选中模块」/「回收站视图」），
// 没有说明时也必须占住左格——否则页码会随注文有无左右横跳。
import { Typography } from "antd";
import type { ReactNode } from "react";
import { ListPager } from "../shared/listPagination";

export interface ListFooterProps {
  /** 左注：口径说明。空则左格留白（保持页码居中不跳）。 */
  note?: ReactNode;
  current: number;
  pageSize: number;
  total: number | null | undefined;
  onPage: (current: number) => void;
  onPageSize: (size: number) => void;
}

export default function ListFooter(props: ListFooterProps) {
  const { note, current, pageSize, total, onPage, onPageSize } = props;
  return (
    <div className="tp-list-footer" data-testid="list-footer">
      <Typography.Text type="secondary" className="tp-text-sm tp-list-footer-note">
        {note}
      </Typography.Text>
      <ListPager
        current={current}
        pageSize={pageSize}
        total={total}
        onPage={onPage}
        onPageSize={onPageSize}
      />
    </div>
  );
}
