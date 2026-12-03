// 局部滚动的状态机是「渐隐/阴影只在正确方向出现」的唯一依据，这里钉四件事：
//   ① 溢出判定按 scrollHeight/clientHeight；
//   ② 顶部渐隐只在滚过之后出现（at-top=false 同理不该出现顶部渐隐）；
//   ③ 到底后 at-bottom=true —— 底部渐隐/阴影必须消失，否则最后一行永远半透明；
//   ④ 滚动区可聚焦且有可访问名（纯 div 滚动区对键盘用户不可达）。
//
// jsdom 没有布局：scrollHeight/clientHeight 恒 0，所以每个用例手动定义这三个只读属性。
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import ScrollArea from "./ScrollArea";

// 本文件多个用例重复渲染同名 testId，不清理会撞「找到多个元素」（项目里没开 RTL 自动 cleanup）
afterEach(cleanup);

function setup(props: { scrollTop?: number; scrollHeight?: number; clientHeight?: number } = {}) {
  const { scrollTop = 0, scrollHeight = 400, clientHeight = 100 } = props;
  const { container, getByTestId } = render(
    <ScrollArea label="计划列表" testId="sa"><div style={{ height: 800 }}>内容</div></ScrollArea>,
  );
  const view = container.querySelector<HTMLElement>(".tp-scroll-view")!;
  Object.defineProperty(view, "scrollHeight", { value: scrollHeight, configurable: true });
  Object.defineProperty(view, "clientHeight", { value: clientHeight, configurable: true });
  // jsdom 的 scrollTop 是只读的 0：定义成可写值再触发 scroll
  Object.defineProperty(view, "scrollTop", { value: scrollTop, configurable: true, writable: true });
  fireEvent.scroll(view);
  return getByTestId("sa");
}

describe("ScrollArea", () => {
  it("滚动区可聚焦、有 role=region 与 aria-label", () => {
    const { container } = render(<ScrollArea label="计划列表"><div /></ScrollArea>);
    const view = container.querySelector(".tp-scroll-view")!;
    expect(view.getAttribute("tabindex")).toBe("0");
    expect(view.getAttribute("role")).toBe("region");
    expect(view.getAttribute("aria-label")).toBe("计划列表");
  });

  it("未溢出时 data-overflow=false", () => {
    expect(setup({ scrollHeight: 100, clientHeight: 100 }).dataset.overflow).toBe("false");
  });

  it("顶部：未滚动时 at-top=true 且 scrolled=false", () => {
    const root = setup({ scrollTop: 0 });
    expect(root.dataset.overflow).toBe("true");
    expect(root.dataset.atTop).toBe("true");
    expect(root.dataset.scrolled).toBe("false");
  });

  it("中段：滚过之后 at-top/scrolled 翻转，且未到底", () => {
    const root = setup({ scrollTop: 120 });
    expect(root.dataset.atTop).toBe("false");
    expect(root.dataset.scrolled).toBe("true");
    expect(root.dataset.atBottom).toBe("false");
  });

  it("到底：at-bottom=true（底部渐隐与阴影据此消失）", () => {
    const root = setup({ scrollTop: 300 });
    expect(root.dataset.atBottom).toBe("true");
  });

  it("fade / edgeShadow 默认开，可单独关掉", () => {
    const on = render(<ScrollArea label="a"><div /></ScrollArea>);
    expect(on.container.querySelector(".tp-scroll")?.className).toContain("tp-scroll--fade");
    expect(on.container.querySelector(".tp-scroll")?.className).toContain("tp-scroll--edge");

    const off = render(<ScrollArea label="b" fade={false} edgeShadow={false}><div /></ScrollArea>);
    const cls = off.container.querySelector(".tp-scroll")?.className ?? "";
    expect(cls).not.toContain("tp-scroll--fade");
    expect(cls).not.toContain("tp-scroll--edge");
  });

  it("height 数字按 px 落到内层滚动区，不落在外壳", () => {
    const { container } = render(<ScrollArea label="c" height={240}><div /></ScrollArea>);
    const view = container.querySelector<HTMLElement>(".tp-scroll-view")!;
    expect(view.style.height).toBe("240px");
  });
});
