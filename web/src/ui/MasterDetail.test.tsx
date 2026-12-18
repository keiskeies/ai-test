// MasterDetail 的硬契约（6 处复用主从两栏，左树卡/右列）：
//   ① 恒画 Row（wrap=false，gap=col-gap）；
//   ② side 有才画左列（.tp-fill-side，定宽默认 288），无 side 不留空列；
//   ③ 右列恒在（.tp-fill-body，flex 基准 0 防折行）；
//   ④ MasterDetail 外壳包 .tp-fill，MasterDetailRow 只画 Row（给已有 .tp-fill 容器的页面）。
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import MasterDetail, { MasterDetailRow } from "./MasterDetail";
// antd 响应式观察器要 matchMedia，jsdom 没有（全仓同款桩，抄 ListFooter.test.tsx）。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({ matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }),
});

describe("MasterDetailRow", () => {
  it("恒画右列（.tp-fill-body）", () => {
    render(<MasterDetailRow><div>右列内容</div></MasterDetailRow>);
    expect(document.querySelector(".tp-fill-body")).toBeTruthy();
    expect(screen.getByText("右列内容")).toBeTruthy();
  });

  it("side 有才画左列，无 side 不留空列", () => {
    const { container } = render(<MasterDetailRow><div>右</div></MasterDetailRow>);
    expect(container.querySelectorAll(".tp-fill-side")).toHaveLength(1); // 只有右列挂 tp-fill-side
    render(<MasterDetailRow side={<div>左树</div>}><div>右</div></MasterDetailRow>);
    expect(screen.getByText("左树")).toBeTruthy();
    expect(document.querySelectorAll(".tp-fill-side").length).toBeGreaterThanOrEqual(2);
  });

  it("左列定宽默认 288，可透传", () => {
    const { container } = render(<MasterDetailRow side={<div>左</div>}><div>右</div></MasterDetailRow>);
    const leftCol = container.querySelector(".tp-fill-side") as HTMLElement;
    expect(leftCol.style.flex).toContain("288px");
    const { container: c2 } = render(<MasterDetailRow side={<div>左</div>} sideWidth={120}><div>右</div></MasterDetailRow>);
    expect((c2.querySelector(".tp-fill-side") as HTMLElement).style.flex).toContain("120px");
  });
});

describe("MasterDetail", () => {
  it("外壳包 .tp-fill", () => {
    const { container } = render(<MasterDetail><div>右</div></MasterDetail>);
    expect(container.querySelector(".tp-fill")).toBeTruthy();
  });
});
