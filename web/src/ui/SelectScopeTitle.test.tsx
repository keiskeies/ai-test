// SelectScopeTitle 的硬契约（useRowSelect 的表头配套，18 处列表用）：
//   ① 全选框三态：allSelected||pageAll 勾选、半勾=仅 pageSome、都不勾=空；
//   ② scope=false（单页列表）不画范围箭头与菜单，只留全选框；
//   ③ 总数缺失（null）菜单文案「总数未知」；超上限文案带上限；正常带总数；
//   ④ 总数 0 或超上限 → 「所有数据」禁用，避免半截选择；
//   ⑤ 批量入口恒占位（.tp-sel-head-batch），勾选不推数据列。
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { describe, expect, it, vi, afterEach } from "vitest";
import SelectScopeTitle from "./SelectScopeTitle";
import { MAX_SELECT_ALL } from "../shared/selectAll";

const baseProps = {
  allSelected: false, pageAll: false, pageSome: false,
  visibleCount: 20, totalCount: 100,
  onToggle: vi.fn(), onPickVisible: vi.fn(), onSelectAll: vi.fn(),
};

describe("SelectScopeTitle", () => {
  afterEach(cleanup);
  it("全选框三态：pageAll 勾、仅 pageSome 半勾、都不勾空", () => {
    const { rerender } = render(<SelectScopeTitle {...baseProps} pageAll />);
    let cb = screen.getByTestId("sel-sel-page-all") as HTMLInputElement;
    expect(cb.checked).toBe(true);
    rerender(<SelectScopeTitle {...baseProps} pageSome />);
    cb = screen.getByTestId("sel-sel-page-all") as HTMLInputElement;
    expect(cb.indeterminate).toBe(true);
    rerender(<SelectScopeTitle {...baseProps} />);
    cb = screen.getByTestId("sel-sel-page-all") as HTMLInputElement;
    expect(cb.checked).toBe(false);
    expect(cb.indeterminate).toBe(false);
  });

  it("scope=false 不画范围箭头与菜单", () => {
    render(<SelectScopeTitle {...baseProps} scope={false} />);
    expect(screen.queryByTestId("sel-sel-scope")).toBeNull();
    expect(screen.getByTestId("sel-sel-page-all")).toBeTruthy();
  });

  it("scope=true 画范围箭头，点开出菜单", () => {
    render(<SelectScopeTitle {...baseProps} />);
    fireEvent.click(screen.getByTestId("sel-sel-scope"));
    // AnchorMenu 渲染两项：选择可见 / 选择所有
    expect(screen.getByText(/选择可见数据/)).toBeTruthy();
    expect(screen.getByText(/选择所有数据/)).toBeTruthy();
  });

  it("总数缺失菜单文案「总数未知」，正常带总数", () => {
    const { unmount } = render(<SelectScopeTitle {...baseProps} totalCount={null} />);
    fireEvent.click(screen.getByTestId("sel-sel-scope"));
    expect(screen.getByText(/总数未知/)).toBeTruthy();
    unmount();
    render(<SelectScopeTitle {...baseProps} totalCount={100} />);
    fireEvent.click(screen.getByTestId("sel-sel-scope"));
    expect(screen.getByText(/共 100 条/)).toBeTruthy();
  });

  it("超上限文案带上限，且「所有数据」禁用", () => {
    render(<SelectScopeTitle {...baseProps} totalCount={MAX_SELECT_ALL + 1} />);
    fireEvent.click(screen.getByTestId("sel-sel-scope"));
    const allItem = screen.getByText(/超过单批上限/);
    expect(allItem).toBeTruthy();
    expect(allItem.closest(".ant-menu-item")?.className).toContain("ant-menu-item-disabled");
  });

  it("批量入口恒占位（.tp-sel-head-batch 总存在）", () => {
    render(<SelectScopeTitle {...baseProps} />);
    expect(document.querySelector(".tp-sel-head-batch")).toBeTruthy();
  });
});
