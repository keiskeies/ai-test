// 批量条：范围必须显式（本页 / 全部），计数与入口文案随范围变化。
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import BulkBar from "./BulkBar";

afterEach(cleanup);

describe("BulkBar", () => {
  it("本页范围：显示本页计数与「选择全部」入口", () => {
    const onAll = vi.fn();
    render(<BulkBar count={12} pageCount={20} totalCount={231} onSelectAll={onAll} onClear={() => {}} />);
    expect(screen.getByTestId("bulk-bar").textContent).toContain("本页 20 条中的 12");
    fireEvent.click(screen.getByTestId("bulk-select-all"));
    expect(onAll).toHaveBeenCalled();
  });

  it("全部范围：显示当前筛选与取消全选", () => {
    const onCancel = vi.fn();
    render(<BulkBar count={231} scope="all" totalCount={231} onCancelAll={onCancel} onClear={() => {}} />);
    expect(screen.getByTestId("bulk-bar").textContent).toContain("当前筛选");
    fireEvent.click(screen.getByTestId("bulk-cancel-all"));
    expect(onCancel).toHaveBeenCalled();
  });

  it("关闭按钮清空选择", () => {
    const onClear = vi.fn();
    render(<BulkBar count={1} onClear={onClear} />);
    fireEvent.click(screen.getByTestId("bulk-clear"));
    expect(onClear).toHaveBeenCalled();
  });
});
