// 空态四变体：文案与行动由页面给，版式与图标由组件定。
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import EmptyState from "./EmptyState";

afterEach(cleanup);

describe("EmptyState", () => {
  it("首次为空：标题/说明/主次行动都在", () => {
    const { container } = render(
      <EmptyState title="还没有接口" desc="先接入一个接口" primary={<button>新建接口</button>} secondary={<a href="#">帮助</a>} />,
    );
    expect(container.textContent).toContain("还没有接口");
    expect(container.textContent).toContain("新建接口");
    expect(container.querySelector(".tp-empty-actions")).toBeTruthy();
  });

  it("有权限/不同变体仍使用同一空态壳", () => {
    for (const v of ["first", "filtered", "error", "locked"] as const) {
      const { container, unmount } = render(<EmptyState variant={v} title={v} />);
      expect(container.querySelector(".tp-empty")).toBeTruthy();
      expect(container.querySelector("svg")).toBeTruthy();
      unmount();
    }
  });
});
