// Toolbar.tsx（工具栏两条：FilterBar 左筛选右动作 + Toolbar 纯动作组 + IconButton）直挂单测。
// 组件层把「该放哪就放哪」的两段分区与图标按钮的可访问性钉死：
//   · FilterBar 的 actions 是**条件渲染**——不传就整块不画右段（.tp-filterbar-actions 缺席），
//     传了才出现；children 恒落 .tp-filterbar-main。
//   · Toolbar 的 compact 只改 Space 的 gap（4 vs 8），primary 恒渲染在 children 之后。
//   · IconButton 的 title / aria-label / data-testid 三件套逐一对上，danger 只在 true 时展开。
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

afterEach(cleanup);

import { FilterBar, Toolbar, IconButton } from "./Toolbar";

describe("FilterBar：左右两段分区", () => {
  it("children 恒落 filterbar-main；不传 actions 时右段整块不画", () => {
    render(<FilterBar>筛选区内容</FilterBar>);
    const bar = screen.getByTestId("filter-bar");
    expect(bar.querySelector(".tp-filterbar-main")).not.toBeNull();
    expect(bar.querySelector(".tp-filterbar-main")!.textContent).toContain("筛选区内容");
    // 条件渲染：没有 actions 就没有右段容器
    expect(bar.querySelector(".tp-filterbar-actions")).toBeNull();
  });

  it("传了 actions 才出现右段，且内容原样落位、children 不进右段", () => {
    render(<FilterBar actions={<span>动作A</span>}><span>筛选一</span></FilterBar>);
    const bar = screen.getByTestId("filter-bar");
    const actions = bar.querySelector(".tp-filterbar-actions");
    expect(actions).not.toBeNull();
    expect(actions!.textContent).toContain("动作A");
    // children 只落左段
    expect(bar.querySelector(".tp-filterbar-main")!.textContent).toContain("筛选一");
    expect(bar.querySelector(".tp-filterbar-main")!.textContent).not.toContain("动作A");
  });
});

describe("Toolbar：主按钮恒在、compact 只改间距", () => {
  it("children 与 primary 都渲染，primary 在 children 之后", () => {
    const { container } = render(<Toolbar><button>次要动作</button><span>primary 动作</span></Toolbar>);
    const btns = Array.from(container.querySelectorAll("button, span"));
    expect(btns.some((b) => b.textContent === "次要动作")).toBe(true);
    expect(btns.some((b) => b.textContent === "primary 动作")).toBe(true);
    const iChild = btns.findIndex((b) => b.textContent === "次要动作");
    const iPrimary = btns.findIndex((b) => b.textContent === "primary 动作");
    expect(iPrimary).toBeGreaterThan(iChild);
  });

  it("默认 gap=8；compact=true 时 gap=4", () => {
    const { container, unmount } = render(<Toolbar><span>动作</span></Toolbar>);
    const space = container.querySelector(".ant-space") as HTMLElement;
    expect(space).not.toBeNull();
    expect(space.style.gap).toBe("8px");
    unmount();
    render(<Toolbar compact><span>动作</span></Toolbar>);
    const space2 = document.querySelector(".ant-space") as HTMLElement;
    expect(space2.style.gap).toBe("4px");
  });
});

describe("IconButton：图标按钮的可访问三件套", () => {
  it("label 同时进 title 与 aria-label，testId 落在按钮上，点击透传 onClick", () => {
    const onClick = vi.fn();
    render(<IconButton icon={<span>★</span>} label="刷新" testId="tb-refresh" onClick={onClick} />);
    const btn = screen.getByTestId("tb-refresh") as HTMLButtonElement;
    expect(btn).not.toBeNull();
    expect(btn.getAttribute("title")).toBe("刷新");
    expect(btn.getAttribute("aria-label")).toBe("刷新");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("danger=true 时按钮带 danger 类，默认不带", () => {
    const { container, unmount } = render(
      <IconButton icon={<span>★</span>} label="删除" testId="tb-danger" onClick={() => {}} danger />,
    );
    expect(container.querySelector("button")!.className).toContain("ant-btn-dangerous");
    unmount();
    render(<IconButton icon={<span>★</span>} label="普通" testId="tb-plain" onClick={() => {}} />);
    expect(document.querySelector("button")!.className).not.toContain("ant-btn-dangerous");
  });
});
