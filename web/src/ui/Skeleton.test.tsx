// Skeleton 的硬契约（W5 骨架屏，详情页/列表页两种版式）：
//   ① 两个导出都是 role=status + aria-label=「加载中」+ aria-live=polite；
//   ② SkeletonDetail = 动作条 + 状态卡（4 指标块）+ 表卡（表头 + rows 行）；
//   ③ SkeletonTable = 表头 + rows 行，无动作条/状态卡；
//   ④ rows 透传行数（默认 5 / 8）。
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SkeletonDetail, SkeletonTable } from "./Skeleton";

describe("SkeletonDetail", () => {
  it("role=status + aria-label=加载中 + aria-live=polite", () => {
    const { container } = render(<SkeletonDetail testId="sk" />);
    const root = container.querySelector("[role='status']") as HTMLElement;
    expect(root).toBeTruthy();
    expect(root.getAttribute("aria-label")).toBe("加载中");
    expect(root.getAttribute("aria-live")).toBe("polite");
  });

  it("版式 = 动作条 + 状态卡（4 指标块）+ 表卡", () => {
    const { container } = render(<SkeletonDetail />);
    expect(container.querySelector(".tp-skel-actions")).toBeTruthy();
    expect(container.querySelector(".tp-skel-card")).toBeTruthy();
    expect(container.querySelectorAll(".tp-skel-stat")).toHaveLength(4);
  });

  it("rows 透传表卡行数（默认 5）", () => {
    const { container } = render(<SkeletonDetail />);
    expect(container.querySelectorAll(".tp-skel-tr")).toHaveLength(6); // 1 表头 + 5 行
    const { container: c2 } = render(<SkeletonDetail rows={3} />);
    expect(c2.querySelectorAll(".tp-skel-tr")).toHaveLength(4); // 1 表头 + 3 行
  });
});

describe("SkeletonTable", () => {
  it("role=status 骨架，无动作条/状态卡", () => {
    const { container } = render(<SkeletonTable testId="skt" />);
    expect(container.querySelector("[role='status']")).toBeTruthy();
    expect(container.querySelector(".tp-skel-actions")).toBeNull();
    expect(container.querySelector(".tp-skel-card")).toBeNull();
  });

  it("rows 透传行数（默认 8）", () => {
    const { container } = render(<SkeletonTable />);
    expect(container.querySelectorAll(".tp-skel-tr")).toHaveLength(9); // 1 表头 + 8 行
    const { container: c2 } = render(<SkeletonTable rows={2} />);
    expect(c2.querySelectorAll(".tp-skel-tr")).toHaveLength(3); // 1 表头 + 2 行
  });
});
