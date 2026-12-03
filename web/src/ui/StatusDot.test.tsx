// 状态点只做两件事：给色调、把文字包住（testid 留在外层，测试仍押得到同一节点）。
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import StatusDot from "./StatusDot";

describe("StatusDot", () => {
  it("默认 muted，tone 落到类名上", () => {
    const { container } = render(<StatusDot>完整</StatusDot>);
    expect(container.firstElementChild?.className).toBe("tp-dot tp-dot--muted");
  });

  it("ok/warn/error 各一档，文字照原样", () => {
    for (const tone of ["ok", "warn", "error"] as const) {
      const { container, unmount } = render(<StatusDot tone={tone} testId="s">草稿</StatusDot>);
      const el = container.querySelector(".tp-dot")!;
      expect(el.className).toContain(`tp-dot--${tone}`);
      expect(el.textContent).toBe("草稿");
      expect(el.getAttribute("data-testid")).toBe("s");
      unmount();
    }
  });
});
