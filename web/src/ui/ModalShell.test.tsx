// ModalShell 的 dirty 拦截（P0-6）：与 DrawerShell.test.tsx 同一套闸门口径，只是宿主
// 换成弹窗——关闭路径是 ×/遮罩/Esc/调用方 onCancel，全被 onCancel 一处收口拦住。
// 文案/按钮/testid 与 DrawerShell 逐字相同：离开确认不该因宿主不同换说法。
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { Modal } from "antd";
import { afterEach, describe, expect, it, vi } from "vitest";
import ModalShell from "./ModalShell";

afterEach(() => {
  cleanup();
  // 静态 Modal.confirm 挂 body 独立 root，cleanup 拆不掉（UsersTab.test.tsx:195 同款账）
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
});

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

/** Esc 走 rc-dialog 真实链路：.ant-modal-wrap 的 onWrapperKeyDown（keyCode 27 → onCancel）。 */
function pressEsc(): void {
  fireEvent.keyDown(document.querySelector(".ant-modal-wrap") as HTMLElement,
    { key: "Escape", code: "Escape", keyCode: 27, which: 27 });
}

describe("ModalShell dirty（P0-6 关闭拦截）", () => {
  it("不脏：× 直通 onCancel，不弹确认", () => {
    const onCancel = vi.fn();
    render(<ModalShell open title="t" onCancel={onCancel}>内容</ModalShell>);
    fireEvent.click(document.querySelector(".ant-modal-close") as HTMLElement);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".ant-modal-confirm")).toBeNull();
  });

  it("脏 + 点 ×：弹确认、onCancel 一次都不许调；「放弃修改」才放行", async () => {
    const onCancel = vi.fn();
    render(<ModalShell open dirty title="t" onCancel={onCancel}>内容</ModalShell>);
    fireEvent.click(document.querySelector(".ant-modal-close") as HTMLElement);
    expect(onCancel).not.toHaveBeenCalled();
    const box = await confirmBox();
    expect(box.textContent).toContain("放弃未保存的修改？");
    // 危险项（放弃）置红：danger 类要真落到按钮上，不是只写在注释里
    expect((box.querySelector('[data-testid="shell-leave-confirm-discard"]') as HTMLElement)
      .className).toContain("ant-btn-dangerous");
    clickIn(box, "shell-leave-confirm-discard");
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("脏 + Esc：被拦；「继续编辑」保持打开且内容一个字不丢", async () => {
    const onCancel = vi.fn();
    render(<ModalShell open dirty title="t" onCancel={onCancel}>编辑中的长文</ModalShell>);
    pressEsc();
    expect(onCancel).not.toHaveBeenCalled();
    const box = await confirmBox();
    clickIn(box, "shell-leave-confirm-keep");
    expect(onCancel).not.toHaveBeenCalled();
    // 弹窗没关：wrap 没被 antd 打上 display:none（关闭动画落定后的形态）
    expect(document.querySelector(".ant-modal-wrap")).toBeTruthy();
    expect(document.querySelector(".ant-modal-body")?.textContent).toContain("编辑中的长文");
  });

  it("脏 + 点遮罩（wrap 本体）：被拦", async () => {
    const onCancel = vi.fn();
    render(<ModalShell open dirty title="t" onCancel={onCancel}>内容</ModalShell>);
    // rc-dialog 只认 e.target === wrap 的点击（内容区点击不算遮罩），fireEvent 打在
    // .ant-modal-wrap 节点上 target 就是它，与真浏览器点遮罩等价。
    fireEvent.click(document.querySelector(".ant-modal-wrap") as HTMLElement);
    expect(onCancel).not.toHaveBeenCalled();
    await confirmBox();
  });

  it("确认在飞时连点 × 不叠第二层确认", async () => {
    const onCancel = vi.fn();
    render(<ModalShell open dirty title="t" onCancel={onCancel}>内容</ModalShell>);
    const closeBtn = document.querySelector(".ant-modal-close") as HTMLElement;
    fireEvent.click(closeBtn);
    await confirmBox();
    fireEvent.click(closeBtn);
    fireEvent.click(closeBtn);
    expect(document.querySelectorAll(".ant-modal-confirm").length).toBe(1);
  });

  it("确认在飞时重渲染换 onCancel 闭包：放弃调最新那个；之后再关还能再拦", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<ModalShell open dirty title="t" onCancel={first}>内容</ModalShell>);
    fireEvent.click(document.querySelector(".ant-modal-close") as HTMLElement);
    const box = await confirmBox();
    rerender(<ModalShell open dirty title="t" onCancel={second}>内容</ModalShell>);
    clickIn(box, "shell-leave-confirm-discard");
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    // 闸门复位：受控 open 没变（调用方没真关）时，下一次关闭还要再拦一道。
    // 注：受控 open=true 的弹窗在 jsdom 里点 × 本就不自关，这里只验闸门重新武装。
    // 只拆确认框那层 root（主弹窗也住 .ant-modal-root，一锅端会把 × 也拆没）。
    document.querySelectorAll(".ant-modal-root").forEach((n) => {
      if (n.querySelector(".ant-modal-confirm")) n.remove();
    });
    fireEvent.click(document.querySelector(".ant-modal-close") as HTMLElement);
    await confirmBox();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("dirty=true 且打开时挂 beforeunload；关闭即摘除；不脏不挂", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const { rerender } = render(<ModalShell open dirty title="t">内容</ModalShell>);
    expect(add.mock.calls.some((k) => k[0] === "beforeunload")).toBe(true);
    rerender(<ModalShell open={false} dirty title="t">内容</ModalShell>);
    expect(remove.mock.calls.some((k) => k[0] === "beforeunload")).toBe(true);
    add.mockClear();
    rerender(<ModalShell open title="t">内容</ModalShell>);
    expect(add.mock.calls.some((k) => k[0] === "beforeunload")).toBe(false);
    add.mockRestore();
    remove.mockRestore();
  });
});
