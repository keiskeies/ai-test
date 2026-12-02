// W1/W3 新底座的契约测试：统一拖拽壳的高度夹紧、键盘调节、抬起才落盘，
// 以及持久化键的版本/项目隔离。原三处逐字复制的把手行为在这里钉一次。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { useResizableDrawer, defaultPanelHeight, maxPanelHeight, PANEL_MIN_H } from "./useResizableDrawer";
import { persistedUiKey } from "./usePersistedUiState";

HTMLElement.prototype.setPointerCapture = vi.fn();

beforeEach(() => localStorage.clear());

describe("useResizableDrawer", () => {
  it("默认 35vh clamp，指针拖动只在抬起时落盘，抬起后再移动不再改高度", () => {
    const { result } = renderHook(() => useResizableDrawer({
      storageKey: "debug-panel.ui", projectId: "p1",
    }));
    expect(result.current.height).toBe(defaultPanelHeight());
    const h = result.current.handleProps;
    act(() => h.onPointerDown?.({ clientY: 400, pointerId: 1, target: document.createElement("div") } as unknown as ReactPointerEvent<HTMLDivElement>));
    act(() => result.current.handleProps.onPointerMove?.({ clientY: 350, pointerId: 1, target: document.createElement("div") } as unknown as ReactPointerEvent<HTMLDivElement>));
    expect(result.current.height).toBe(Math.min(maxPanelHeight(), defaultPanelHeight() + 50));
    expect(localStorage.getItem(persistedUiKey("debug-panel.ui", "p1"))).toBeNull(); // 拖动中不写
    act(() => result.current.handleProps.onPointerUp?.({ pointerId: 1, target: document.createElement("div") } as unknown as ReactPointerEvent<HTMLDivElement>));
    expect(JSON.parse(localStorage.getItem(persistedUiKey("debug-panel.ui", "p1"))!).value)
      .toBe(Math.min(maxPanelHeight(), defaultPanelHeight() + 50));
    const committed = result.current.height;
    act(() => result.current.handleProps.onPointerMove?.({ clientY: 0, pointerId: 1, target: document.createElement("div") } as unknown as ReactPointerEvent<HTMLDivElement>));
    expect(result.current.height).toBe(committed);
  });

  it("方向键调高/调低并夹紧，Home/End 到上下限；role=separator 属性齐全", () => {
    const { result } = renderHook(() => useResizableDrawer({
      storageKey: "debug-panel.adb", projectId: "p2",
    }));
    const h = result.current.handleProps;
    expect(h.role).toBe("separator");
    expect(h.tabIndex).toBe(0);
    expect(h["aria-orientation"]).toBe("horizontal");
    const preventDefault = vi.fn();
    act(() => h.onKeyDown?.({ key: "ArrowUp", preventDefault } as unknown as ReactKeyboardEvent<HTMLDivElement>));
    expect(result.current.height).toBe(defaultPanelHeight() + 16);
    expect(preventDefault).toHaveBeenCalled();
    act(() => result.current.handleProps.onKeyDown?.({ key: "End", preventDefault } as unknown as ReactKeyboardEvent<HTMLDivElement>));
    expect(result.current.height).toBe(maxPanelHeight());
    act(() => result.current.handleProps.onKeyDown?.({ key: "Home", preventDefault } as unknown as ReactKeyboardEvent<HTMLDivElement>));
    expect(result.current.height).toBe(PANEL_MIN_H);
    act(() => result.current.handleProps.onKeyDown?.({ key: "ArrowDown", preventDefault } as unknown as ReactKeyboardEvent<HTMLDivElement>));
    expect(result.current.height).toBe(PANEL_MIN_H);
  });

  it("同一偏好键按项目隔离；版本不符的旧档回退默认值", () => {
    localStorage.setItem(persistedUiKey("debug-panel.scene", "p1"),
      JSON.stringify({ v: 1, value: 200 }));
    localStorage.setItem(persistedUiKey("debug-panel.scene", "p2"),
      JSON.stringify({ v: 0, value: 250 }));
    expect(renderHook(() => useResizableDrawer({ storageKey: "debug-panel.scene", projectId: "p1" }))
      .result.current.height).toBe(200);
    expect(renderHook(() => useResizableDrawer({ storageKey: "debug-panel.scene", projectId: "p2" }))
      .result.current.height).toBe(defaultPanelHeight());
  });
});
