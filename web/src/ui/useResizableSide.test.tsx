// D1670：px 左栏拖拽原语（useResizableSide）+ MasterDetailRow 的 opt-in 拖拽。
// 钉住：默认宽、拖拽只在 pointerup 落盘、夹紧 200–480、键盘 ±16 / Home / End、双击复位、
// 项目隔离持久化、resizable 关闭时把手不渲染（存量 12 个调用点零变化）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderHook } from "@testing-library/react";
import MasterDetail, { MasterDetailRow } from "./MasterDetail";
import {
  SIDE_KEYBOARD_STEP, SIDE_MAX_WIDTH, SIDE_MIN_WIDTH, clampSideWidth, useResizableSide,
} from "./useResizableSide";
import { persistedUiKey } from "./usePersistedUiState";

HTMLElement.prototype.setPointerCapture = vi.fn();
// antd 响应式观察器要 matchMedia，jsdom 没有（全仓同款桩，抄 MasterDetail.test.tsx）。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({ matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }),
});
beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

const KEY = "api-definition.tree.width";
const PID = "5099851f-4646-4f1f-8aba-349b794e0e54";
const stored = (keyName = KEY, pid = PID): string | null => localStorage.getItem(persistedUiKey(keyName, pid));

function renderSide(overrides: Partial<Parameters<typeof useResizableSide>[0]> = {}) {
  return renderHook(() => useResizableSide({
    storageKey: KEY, defaultWidth: 288, projectId: PID, ...overrides,
  }));
}

describe("useResizableSide（px 左栏拖拽原语）", () => {
  it("默认 288，separator 的 aria 属性齐全", () => {
    const { result } = renderSide();
    expect(result.current.width).toBe(288);
    const h = result.current.handleProps;
    expect(h.role).toBe("separator");
    expect(h.tabIndex).toBe(0);
    expect(h["aria-orientation"]).toBe("vertical");
    expect(h["aria-valuemin"]).toBe(SIDE_MIN_WIDTH);
    expect(h["aria-valuemax"]).toBe(SIDE_MAX_WIDTH);
    expect(h["aria-valuenow"]).toBe(288);
    expect(h["aria-valuetext"]).toBe("288px");
    expect(h["aria-label"]).toBe("调整左栏宽度");
  });

  it("拖动中只改 draft 不落盘；pointerup 落盘 328 后移动不再改宽", () => {
    const { result } = renderSide();
    act(() => { (result.current.handleProps.onPointerDown as any)({ button: 0, clientX: 300, pointerId: 1, target: document.body, preventDefault() {} }); });
    act(() => { (result.current.handleProps.onPointerMove as any)({ clientX: 340 }); });
    expect(result.current.width).toBe(328);
    expect(stored()).toBeNull();
    act(() => { (result.current.handleProps.onPointerUp as any)({ clientX: 340 }); });
    expect(JSON.parse(stored()!).value).toBe(328);
    act(() => { (result.current.handleProps.onPointerMove as any)({ clientX: 900 }); });
    expect(result.current.width).toBe(328);
  });

  it("夹紧 200–480；pointercancel 丢弃草稿且不落盘", () => {
    const { result } = renderSide();
    act(() => { (result.current.handleProps.onPointerDown as any)({ button: 0, clientX: 300, pointerId: 1, target: document.body, preventDefault() {} }); });
    act(() => { (result.current.handleProps.onPointerMove as any)({ clientX: 3000 }); });
    expect(result.current.width).toBe(SIDE_MAX_WIDTH);
    act(() => { (result.current.handleProps.onPointerMove as any)({ clientX: -3000 }); });
    expect(result.current.width).toBe(SIDE_MIN_WIDTH);
    act(() => { (result.current.handleProps.onPointerCancel as any)(); });
    expect(result.current.width).toBe(288);
    expect(stored()).toBeNull();
  });

  it("方向键 ±16、Home/End 到上下限，键盘立即落盘", () => {
    const { result } = renderSide();
    act(() => { (result.current.handleProps.onKeyDown as any)({ key: "ArrowRight", preventDefault() {} }); });
    expect(result.current.width).toBe(288 + SIDE_KEYBOARD_STEP);
    expect(JSON.parse(stored()!).value).toBe(288 + SIDE_KEYBOARD_STEP);
    act(() => { (result.current.handleProps.onKeyDown as any)({ key: "End", preventDefault() {} }); });
    expect(result.current.width).toBe(SIDE_MAX_WIDTH);
    act(() => { (result.current.handleProps.onKeyDown as any)({ key: "Home", preventDefault() {} }); });
    expect(result.current.width).toBe(SIDE_MIN_WIDTH);
    act(() => { (result.current.handleProps.onKeyDown as any)({ key: "ArrowLeft", preventDefault() {} }); });
    expect(result.current.width).toBe(SIDE_MIN_WIDTH);
  });

  it("双击复位到默认宽；重挂载恢复已存值；项目间隔离", () => {
    localStorage.setItem(persistedUiKey(KEY, PID), JSON.stringify({ v: 1, value: 360 }));
    localStorage.setItem(persistedUiKey(KEY, "other-project"), JSON.stringify({ v: 1, value: 230 }));
    const first = renderSide();
    expect(first.result.current.width).toBe(360);
    act(() => { (first.result.current.handleProps.onDoubleClick as any)(); });
    expect(first.result.current.width).toBe(288);
    expect(JSON.parse(stored()!).value).toBe(288);
    first.unmount();
    const second = renderSide();
    expect(second.result.current.width).toBe(288);
    const other = renderSide({ projectId: "other-project" });
    expect(other.result.current.width).toBe(230);
  });

  it("坏档（超界 / NaN）回退夹紧后仍可用", () => {
    expect(clampSideWidth(Number.NaN)).toBe(SIDE_MIN_WIDTH);
    expect(clampSideWidth(20)).toBe(SIDE_MIN_WIDTH);
    expect(clampSideWidth(9999)).toBe(SIDE_MAX_WIDTH);
    localStorage.setItem(persistedUiKey(KEY, PID), JSON.stringify({ v: 1, value: 9999 }));
    const { result } = renderSide();
    expect(result.current.width).toBe(SIDE_MAX_WIDTH);
  });
});

describe("MasterDetailRow 可拖拽 opt-in（D1670）", () => {
  it("resizable 不传时无把手（存量布局零变化）", () => {
    const { container } = render(<MasterDetailRow side={<div>左</div>}><div>右</div></MasterDetailRow>);
    expect(container.querySelector("[data-testid='md-side-drag']")).toBeNull();
    expect((container.querySelector(".tp-fill-side") as HTMLElement).style.flex).toContain("288px");
  });

  it("resizable 时渲染把手、拖拽写 flex 与持久化；无 side 不渲染把手", () => {
    const { container } = render(
      <MasterDetail resizable sideStorageKey={KEY} projectId={PID} side={<div>左</div>}><div>右</div></MasterDetail>,
    );
    const h = screen.getByTestId("md-side-drag");
    expect(h.getAttribute("role")).toBe("separator");
    fireEvent.pointerDown(h, { clientX: 200, pointerId: 1 });
    fireEvent.pointerMove(h, { clientX: 260, pointerId: 1 });
    expect((container.querySelector(".tp-fill-side") as HTMLElement).style.flex).toContain("348px");
    fireEvent.pointerUp(h, { clientX: 260, pointerId: 1 });
    expect(JSON.parse(stored()!).value).toBe(348);
    const { container: c2 } = render(<MasterDetail resizable sideStorageKey={KEY} projectId={PID}><div>右</div></MasterDetail>);
    expect(c2.querySelector("[data-testid='md-side-drag']")).toBeNull();
  });
});


describe("D1675 useResizableSide invert（右栏）", () => {
  it("invert：往左拖变宽、键盘 ← 加宽 / → 收窄；不 invert 时方向相反", () => {
    const { result } = renderSide({ invert: true });
    expect(result.current.width).toBe(288);
    act(() => { (result.current.handleProps.onPointerDown as any)({ button: 0, clientX: 400, pointerId: 1, target: document.body, preventDefault() {} }); });
    act(() => { (result.current.handleProps.onPointerMove as any)({ clientX: 360 }); });
    expect(result.current.width).toBe(328);
    act(() => { (result.current.handleProps.onPointerUp as any)({ clientX: 360 }); });
    expect(JSON.parse(stored()!).value).toBe(328);
    act(() => { (result.current.handleProps.onKeyDown as any)({ key: "ArrowLeft", preventDefault() {} }); });
    expect(result.current.width).toBe(344);
    act(() => { (result.current.handleProps.onKeyDown as any)({ key: "ArrowRight", preventDefault() {} }); });
    expect(result.current.width).toBe(328);
  });
});

