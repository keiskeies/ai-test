// 顶栏铃铛（D329）：三件事必须钉住——数字来自 store、0 未读时入口不消失、点击落在 /messages。
//
// 为什么值得单独一个文件测：铃铛是全站唯一入口，它坏了用户不是「少看一条消息」，
// 而是根本不知道有消息中心这个功能。
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import InboxBell from "./InboxBell";
import { useInbox } from "../shared/inboxStore";

function renderBell() {
  return render(
    <MemoryRouter initialEntries={["/defects"]}>
      <Routes>
        <Route path="/defects" element={<InboxBell />} />
        <Route path="/messages" element={<div data-testid="route-messages" />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  // store 是模块级单例：不清就跨用例串味（上一条的未读数会带进这一条的断言）。
  useInbox.setState({ unread: 0 });
});
afterEach(cleanup);

describe("顶栏铃铛", () => {
  it("有未读时角标画 store 里的数字", () => {
    useInbox.setState({ unread: 3 });
    renderBell();
    const bell = screen.getByTestId("inbox-bell");
    expect(bell.textContent).toContain("3");
    expect(bell.getAttribute("aria-label")).toContain("3 条未读消息");
  });

  it("未读数变了角标跟着变（不是挂载时快照）", () => {
    useInbox.setState({ unread: 1 });
    renderBell();
    expect(screen.getByTestId("inbox-bell").textContent).toContain("1");
    // 必须包 act：zustand 的 set 发生在 React 之外，不包一层这次更新不会重渲染，
    // 断言读到的是挂载时的「1」——实测去掉 act 这条直接红，所以 act 不是仪式。
    act(() => useInbox.setState({ unread: 7 }));
    expect(screen.getByTestId("inbox-bell").textContent).toContain("7");
  });

  it("0 未读：入口还在，只是不带角标", () => {
    useInbox.setState({ unread: 0 });
    const { container } = renderBell();
    expect(screen.getByTestId("inbox-bell")).toBeTruthy();
    expect(container.querySelector(".ant-badge-count")).toBeNull();
  });

  it("超过 99 用 99+，不画四位数", () => {
    useInbox.setState({ unread: 150 });
    renderBell();
    const bell = screen.getByTestId("inbox-bell");
    expect(bell.textContent).toContain("99+");
    expect(bell.textContent).not.toContain("150");
  });

  it("点击铃铛跳到消息中心（站内跳转，不是 window.open）", () => {
    const opened: string[] = [];
    const realOpen = window.open;
    window.open = ((u?: string) => { opened.push(String(u)); return null; }) as typeof window.open;
    try {
      useInbox.setState({ unread: 2 });
      renderBell();
      fireEvent.click(screen.getByTestId("inbox-bell"));
      expect(screen.getByTestId("route-messages")).toBeTruthy();
      expect(opened.length).toBe(0);
    } finally {
      window.open = realOpen;
    }
  });
});
