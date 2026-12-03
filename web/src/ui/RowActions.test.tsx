// 行操作：两个目标模型——主操作文字链 + ⋯；危险项只存在于菜单里。
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import RowActions from "./RowActions";

afterEach(cleanup);

describe("RowActions", () => {
  it("主操作是文字链接，次要操作收进 ⋯", () => {
    render(
      <RowActions
        primary={{ label: "详情", onClick: () => {}, testId: "row-open" }}
        items={[
          { key: "edit", label: "编辑", onClick: () => {} },
          { key: "del", label: "回收", onClick: () => {}, danger: true, separatorBefore: true },
        ]}
        testId="row-actions"
      />,
    );
    expect(screen.getByTestId("row-open").textContent).toBe("详情");
    expect(screen.getByTestId("row-actions-more")).toBeTruthy();
    // 行内不出现危险动作
    expect(screen.queryByText("回收")).toBeNull();
  });

  it("点开 ⋯ 后菜单按顺序出现危险项", async () => {
    const onDel = vi.fn();
    render(
      <RowActions
        items={[
          { key: "edit", label: "编辑", onClick: () => {} },
          { key: "del", label: "回收", onClick: onDel, danger: true, separatorBefore: true },
        ]}
        testId="ra"
      />,
    );
    fireEvent.click(screen.getByTestId("ra-more"));
    const del = await screen.findByText("回收");
    fireEvent.click(del);
    await waitFor(() => expect(onDel).toHaveBeenCalledTimes(1));
  });
});
