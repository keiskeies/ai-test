// 区块卡的三条硬规矩，这里逐条钉住：
//   ① 有 title 才有 header（纯容器场景不许凭空多 48px）；
//   ② 标题是 h2（详情页 h1 是页面名，区块必须是它的下级，读屏按标题跳转才有层级）；
//   ③ density / flush 只改内边距，不改结构——页面不许用 style 破壳。
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import SectionCard from "./SectionCard";

describe("SectionCard", () => {
  it("有标题时渲染 header，标题用 h2", () => {
    render(<SectionCard title="用例属性" desc="口径说明">内容</SectionCard>);
    const h = screen.getByRole("heading", { level: 2 });
    expect(h.textContent).toBe("用例属性");
    expect(h.getAttribute("title")).toBe("用例属性");
    expect(screen.getByText("口径说明")).toBeTruthy();
  });

  it("没有标题时不渲染 header（纯容器不多留白）", () => {
    const { container } = render(<SectionCard>只有内容</SectionCard>);
    expect(container.querySelector(".tp-section-head")).toBeNull();
    expect(container.querySelector(".tp-section-body")?.textContent).toBe("只有内容");
  });

  it("density=compact 与 flush 只加类，不互相吞掉", () => {
    const { container } = render(
      <SectionCard title="x" density="compact" flush className="mt-16">y</SectionCard>,
    );
    const root = container.querySelector(".tp-section")!;
    expect(root.className).toContain("tp-section--compact");
    expect(root.className).toContain("tp-section--flush");
    expect(root.className).toContain("mt-16");
  });
});
