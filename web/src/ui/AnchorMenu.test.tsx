// AnchorMenu 的硬契约（5 处复用，D290/D291 的 fixed 定位菜单，rc-trigger 弹不出来的替代品）：
//   ① open=false 不渲染（返回 null）；open=true 经 portal 画遮罩 + 面板；
//   ② 定位取 anchor 的实时 rect：top=bottom+4，left 左缘对齐且右沿夹回视口（不越界）；
//   ③ 关闭路径只有三条：点遮罩 / 按 Esc / 窗口 resize 或滚动（fixed 不跟按钮走）；
//   ④ minWidth 透传给面板样式。
import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi, afterEach } from "vitest";
import AnchorMenu from "./AnchorMenu";

function makeAnchor(rect: Partial<DOMRect>) {
  const el = document.createElement("button");
  el.getBoundingClientRect = () => ({ bottom: 0, left: 0, right: 0, top: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}), ...rect }) as DOMRect;
  return el;
}

describe("AnchorMenu", () => {
  afterEach(() => { document.body.innerHTML = ""; vi.restoreAllMocks(); });

  it("open=false 不渲染", () => {
    render(<AnchorMenu open={false} anchor={makeAnchor({})} onClose={() => {}}><span>x</span></AnchorMenu>);
    expect(document.querySelector(".tp-anchor-menu")).toBeNull();
  });

  it("open=true 经 portal 画遮罩 + 面板，内容原样渲染", () => {
    render(<AnchorMenu open anchor={makeAnchor({ bottom: 100, left: 50 })} onClose={() => {}} testId="am"><span>菜单项</span></AnchorMenu>);
    expect(document.querySelector(".tp-anchor-menu-mask")).toBeTruthy();
    expect(screen.getByTestId("am")).toBeTruthy();
    expect(screen.getByText("菜单项")).toBeTruthy();
  });

  it("定位：top=anchor.bottom+4，left=anchor.left", () => {
    render(<AnchorMenu open anchor={makeAnchor({ bottom: 100, left: 50 })} onClose={() => {}} testId="am"><span>x</span></AnchorMenu>);
    const panel = screen.getByTestId("am") as HTMLElement;
    expect(panel.style.top).toBe("104px");
    expect(panel.style.left).toBe("50px");
  });

  it("右沿夹回视口：anchor 靠右时 left 不越界", () => {
    render(<AnchorMenu open anchor={makeAnchor({ bottom: 50, left: 750 })} onClose={() => {}} testId="am" minWidth={134}><span>x</span></AnchorMenu>);
    const panel = screen.getByTestId("am") as HTMLElement;
    expect(parseFloat(panel.style.left)).toBeLessThanOrEqual(window.innerWidth - 134 - 8);
  });

  it("点遮罩关闭", () => {
    const onClose = vi.fn();
    render(<AnchorMenu open anchor={makeAnchor({})} onClose={onClose}><span>x</span></AnchorMenu>);
    fireEvent.click(document.querySelector(".tp-anchor-menu-mask") as HTMLElement);
    expect(onClose).toHaveBeenCalled();
  });

  it("按 Esc 关闭", () => {
    const onClose = vi.fn();
    render(<AnchorMenu open anchor={makeAnchor({})} onClose={onClose}><span>x</span></AnchorMenu>);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("窗口 resize 关闭", () => {
    const onClose = vi.fn();
    render(<AnchorMenu open anchor={makeAnchor({})} onClose={onClose}><span>x</span></AnchorMenu>);
    fireEvent(window, new Event("resize"));
    expect(onClose).toHaveBeenCalled();
  });
});
