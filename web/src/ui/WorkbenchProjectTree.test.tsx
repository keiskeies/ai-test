// D848 工作台项目树组件测试：过滤、根行不可选（只折叠/展开）、选中回调。
import { describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach } from "vitest";
import WorkbenchProjectTree from "./WorkbenchProjectTree";

const PROJECTS = [
  { id: "p1", name: "KBook", archived: false, current: true },
  { id: "p2", name: "默认项目", archived: false, current: false },
  { id: "p3", name: "归档的老项目", archived: true, current: false },
];

afterEach(() => cleanup());

describe("D848 工作台项目树", () => {
  it("默认展开：根行 + 三个项目（归档项带「已归档」）", () => {
    render(<WorkbenchProjectTree projects={PROJECTS} currentId="p1" onPick={() => {}} />);
    expect(screen.getByTestId("wb-project-tree-root").textContent).toContain("全部项目");
    expect(screen.getByTestId("wb-project-tree-item-p1").textContent).toContain("KBook");
    expect(screen.getByTestId("wb-project-tree-item-p2").textContent).toContain("默认项目");
    expect(screen.getByTestId("wb-project-tree-item-p3").textContent).toContain("已归档");
    // 树上不画计数：MS 的工作台项目树没有数字。
    expect(screen.getByTestId("wb-project-tree").textContent).not.toMatch(/\d+\s*$/);
  });

  it("当前项目整行高亮；点另一个项目回调 onPick", () => {
    const onPick = vi.fn();
    render(<WorkbenchProjectTree projects={PROJECTS} currentId="p1" onPick={onPick} />);
    expect(screen.getByTestId("wb-project-tree-item-p1").getAttribute("aria-current")).toBe("true");
    expect(screen.getByTestId("wb-project-tree-item-p2").getAttribute("aria-current")).toBeNull();
    fireEvent.click(screen.getByTestId("wb-project-tree-item-p2"));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0][0].id).toBe("p2");
  });

  it("点根行只折叠/展开，不回调 onPick；根行 aria-disabled", () => {
    const onPick = vi.fn();
    render(<WorkbenchProjectTree projects={PROJECTS} currentId="p1" onPick={onPick} />);
    const root = screen.getByTestId("wb-project-tree-root");
    // 与 MS 的 el-tree 同构：aria-disabled 挂在外层 treeitem 上；行本身接点击。
    expect(root.getAttribute("aria-disabled")).toBe("true");
    expect(root.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByTestId("wb-project-tree-root-content"));
    expect(screen.queryByTestId("wb-project-tree-item-p1")).toBeNull();
    expect(root.getAttribute("aria-expanded")).toBe("false");
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("wb-project-tree-root-content"));
    expect(screen.getByTestId("wb-project-tree-item-p1")).toBeTruthy();
  });

  it("关键字过滤：只留名称包含关键字的项目，清空恢复全部", () => {
    render(<WorkbenchProjectTree projects={PROJECTS} currentId="p1" onPick={() => {}} />);
    const input = screen.getByTestId("wb-project-search") as HTMLInputElement;
    expect(input.getAttribute("placeholder")).toBe("请输入关键字进行过滤");
    fireEvent.change(input, { target: { value: "kbook" } });
    expect(screen.getByTestId("wb-project-tree-item-p1")).toBeTruthy();
    expect(screen.queryByTestId("wb-project-tree-item-p2")).toBeNull();
    // 根行仍在（MS 的过滤结果里根行保留）
    expect(screen.getByTestId("wb-project-tree-root")).toBeTruthy();
    fireEvent.change(input, { target: { value: "找不到" } });
    expect(screen.getByTestId("wb-project-tree-empty")).toBeTruthy();
    expect(screen.queryByTestId("wb-project-tree-item-p1")).toBeNull();
    fireEvent.change(input, { target: { value: "" } });
    expect(screen.getByTestId("wb-project-tree-item-p1")).toBeTruthy();
    expect(screen.getByTestId("wb-project-tree-item-p2")).toBeTruthy();
  });
});
