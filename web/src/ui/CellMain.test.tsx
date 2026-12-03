// 双行单元格：副行可选、mono 只影响副行、主副行都单行省略。
// 第三条最容易回退——一旦有人把 ellipsis 删掉，窄列会把主行折成两行，
// 整表行高立刻不齐（这是「列表看起来乱」的高频原因）。
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import CellMain from "./CellMain";

describe("CellMain", () => {
  it("主副行都渲染，主行带完整标题", () => {
    render(<CellMain main="获取用户详情" sub="/api/v1/users/{id}" />);
    const main = screen.getByText("获取用户详情");
    expect(main.getAttribute("title")).toBe("获取用户详情");
    expect(screen.getByText("/api/v1/users/{id}").className).toContain("tp-cell-sub");
  });

  it("mono 只加在副行上", () => {
    const { container } = render(<CellMain main="a" sub="/x" mono />);
    expect(container.querySelector(".tp-cell-main")?.className).not.toContain("mono");
    expect(container.querySelector(".tp-cell-sub")?.className).toContain("tp-cell-sub--mono");
  });

  it("没有副行时不留空节点（否则每行多 18px 空隙）", () => {
    const { container } = render(<CellMain main="a" />);
    expect(container.querySelector(".tp-cell-sub")).toBeNull();
  });
});
