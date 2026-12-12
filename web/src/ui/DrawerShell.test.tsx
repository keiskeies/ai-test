// DrawerShell 的 dirty 拦截（P0-6）：脏时任何 antd 关闭路径（×/遮罩/Esc/调用方 onClose）
// 都要先过 Modal.confirm；「继续编辑」保持打开且一个字不动，「放弃修改」才真正调 onClose。
// 不脏/缺省 = 关闭直通，与加 prop 之前行为相同。
//
// 为什么单独开这个文件而不动 shell.test.tsx：那边钉的是尺寸/停靠带（静态形状），
// 这里钉的是交互时序（点 → 弹 → 选 → 落定），两套断言节奏不同，混在一起互相绊 hand。
// Modal.confirm 静态方法挂在 body 独立 root 上、cleanup 拆不掉（adbCases.test.tsx:123
// 踩过），所以每个用例结尾手动清残留确认框。
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { Modal } from "antd";
import { afterEach, describe, expect, it, vi } from "vitest";
import DrawerShell from "./DrawerShell";

afterEach(() => {
  cleanup();
  // 静态 Modal.confirm 挂 body 独立 root，cleanup 拆不掉（UsersTab.test.tsx:195 同款账）
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
});

/** body 独立 root 上的离开确认（静态 Modal.confirm 不进 RTL 的 container）。
 *  React 18 root 是异步挂载，同步查会扑空——waitFor 等的是**出现**这个断言，
 *  不是等副作用（agent-rules 禁的是 waitFor 包副作用点击，这里是合法用法）。 */
async function confirmBox(): Promise<HTMLElement> {
  return waitFor(() => {
    const el = document.querySelector(".ant-modal-confirm") as HTMLElement | null;
    if (!el) throw new Error("离开确认框未出现");
    return el;
  });
}

function clickIn(el: HTMLElement, testId: string): void {
  const btn = el.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
  if (!btn) throw new Error(`确认框里找不到 ${testId}`);
  fireEvent.click(btn);
}

/** Esc 走 antd Drawer 的真实键盘链路：rc-drawer 7.3 把 ESC 挂在 .ant-drawer 根
 *  节点的 onKeyDown 上（DrawerPopup.js 的 onPanelKeyDown），从面板内冒泡上去。 */
function pressEsc(): void {
  fireEvent.keyDown(document.querySelector(".ant-drawer-content") as HTMLElement,
    { key: "Escape", code: "Escape", keyCode: 27, which: 27 });
}

describe("DrawerShell dirty（P0-6 关闭拦截）", () => {
  it("不脏：× 直接关，onClose 收到一次调用，不弹确认", () => {
    const onClose = vi.fn();
    render(<DrawerShell open title="t" onClose={onClose}>内容</DrawerShell>);
    fireEvent.click(document.querySelector(".ant-drawer-close") as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".ant-modal-confirm")).toBeNull();
  });

  it("脏 + 点 ×：弹确认、onClose 一次都不许调；「放弃修改」才放行", async () => {
    const onClose = vi.fn();
    render(<DrawerShell open dirty title="t" onClose={onClose}>内容</DrawerShell>);
    fireEvent.click(document.querySelector(".ant-drawer-close") as HTMLElement);
    expect(onClose).not.toHaveBeenCalled();
    const box = await confirmBox();
    expect(box.textContent).toContain("放弃未保存的修改？");
    // 危险项（放弃）置红：danger 要真落到按钮上，不是只写在注释里
    expect((box.querySelector('[data-testid="shell-leave-confirm-discard"]') as HTMLElement)
      .className).toContain("ant-btn-dangerous");
    clickIn(box, "shell-leave-confirm-discard");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("脏 + Esc：同样被拦；「继续编辑」保持打开且 onClose 不被调", async () => {
    const onClose = vi.fn();
    render(<DrawerShell open dirty title="t" onClose={onClose}>编辑中的长文</DrawerShell>);
    pressEsc();
    expect(onClose).not.toHaveBeenCalled();
    const box = await confirmBox();
    clickIn(box, "shell-leave-confirm-keep");
    expect(onClose).not.toHaveBeenCalled();
    // 继续编辑：抽屉还在、内容一个字没丢
    expect(document.querySelector(".ant-drawer-open")).toBeTruthy();
    expect(document.querySelector(".ant-drawer-body")?.textContent).toContain("编辑中的长文");
  });

  it("脏 + 点遮罩：被拦（遮罩/×/Esc 三条路共用同一道闸）", async () => {
    const onClose = vi.fn();
    render(<DrawerShell open dirty title="t" onClose={onClose}>内容</DrawerShell>);
    fireEvent.click(document.querySelector(".ant-drawer-mask") as HTMLElement);
    expect(onClose).not.toHaveBeenCalled();
    await confirmBox();
  });

  it("确认在飞时连点 × 不叠第二层确认（同一时刻全站只许一个）", async () => {
    const onClose = vi.fn();
    render(<DrawerShell open dirty title="t" onClose={onClose}>内容</DrawerShell>);
    const closeBtn = document.querySelector(".ant-drawer-close") as HTMLElement;
    fireEvent.click(closeBtn);
    await confirmBox(); // 第一层已出现
    fireEvent.click(closeBtn);
    fireEvent.click(closeBtn);
    expect(document.querySelectorAll(".ant-modal-confirm").length).toBe(1);
  });

  it("确认弹出后父组件换了 onClose 闭包：放弃时调的是最新那一个", async () => {
    // 真实场景：确认框在飞期间轮询/输入触发重渲染，onClose 是新闭包；若确认框
    // 抓住弹出时刻的旧闭包，关的可能是旧状态（比如带着过期 id 的 setEditing(null)）。
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<DrawerShell open dirty title="t" onClose={first}>内容</DrawerShell>);
    fireEvent.click(document.querySelector(".ant-drawer-close") as HTMLElement);
    const box = await confirmBox();
    rerender(<DrawerShell open dirty title="t" onClose={second}>内容</DrawerShell>);
    clickIn(box, "shell-leave-confirm-discard");
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("dirty=true 且打开时挂 beforeunload；关掉或转不脏即摘除", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const { rerender } = render(<DrawerShell open dirty title="t">内容</DrawerShell>);
    expect(add.mock.calls.some((k) => k[0] === "beforeunload")).toBe(true);
    rerender(<DrawerShell open={false} dirty title="t">内容</DrawerShell>);
    expect(remove.mock.calls.some((k) => k[0] === "beforeunload")).toBe(true);
    // 不脏的打开不挂：没改东西拦人是找打
    add.mockClear();
    rerender(<DrawerShell open title="t">内容</DrawerShell>);
    expect(add.mock.calls.some((k) => k[0] === "beforeunload")).toBe(false);
    add.mockRestore();
    remove.mockRestore();
  });
});
