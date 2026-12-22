// D720：可拖拽分栏原语的契约测试。钉住：默认 50%、拖拽只在抬起时落盘、
// 键盘 ±5 / Home / End、双击复位、项目隔离与版本回退、宽度未知时不启动拖拽。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import ResizableSplit, {
  SPLIT_DEFAULT_PERCENT, SPLIT_KEYBOARD_STEP, SPLIT_MAX_PERCENT, SPLIT_MIN_PERCENT,
} from "./ResizableSplit";
import { persistedUiKey } from "./usePersistedUiState";

HTMLElement.prototype.setPointerCapture = vi.fn();
beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

const KEY = "functional-case-detail.split";
const PID = "5099851f-4646-4f1f-8aba-349b794e0e54";
const stored = (keyName = KEY, pid = PID): string | null => localStorage.getItem(persistedUiKey(keyName, pid));

function renderSplit(extra: Partial<Parameters<typeof ResizableSplit>[0]> = {}) {
  const view = render(
    <ResizableSplit
      storageKey={KEY}
      projectId={PID}
      left={<div data-testid="left">左栏</div>}
      right={<div data-testid="right">右栏</div>}
      {...extra}
    />,
  );
  return view;
}

/** 给分栏壳一个可测量的宽度（jsdom 没有排版引擎，getBoundingClientRect 恒为 0）。 */
function withWidth(width = 1000) {
  const root = screen.getByTestId("resizable-split");
  Object.defineProperty(root, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ width, height: 400, top: 0, left: 0, right: width, bottom: 400, x: 0, y: 0, toJSON: () => ({}) }),
  });
  return root;
}

const handle = () => screen.getByTestId("resizable-split-handle");
const leftWrap = () => screen.getByTestId("resizable-split").firstElementChild as HTMLElement;

describe("ResizableSplit（D720 可拖拽分栏原语）", () => {
  it("默认 50% 左右均分，分隔条 role=separator 且 aria 属性齐全", () => {
    renderSplit();
    const h = handle();
    expect(h.getAttribute("role")).toBe("separator");
    expect(h.getAttribute("tabindex")).toBe("0");
    expect(h.getAttribute("aria-orientation")).toBe("vertical");
    expect(h.getAttribute("aria-valuemin")).toBe(String(SPLIT_MIN_PERCENT));
    expect(h.getAttribute("aria-valuemax")).toBe(String(SPLIT_MAX_PERCENT));
    expect(h.getAttribute("aria-valuenow")).toBe(String(SPLIT_DEFAULT_PERCENT));
    expect(h.getAttribute("aria-valuetext")).toBe("50%");
    expect(leftWrap().style.flex).toBe("0 0 50%");
    expect(screen.getByTestId("left")).toBeTruthy();
    expect(screen.getByTestId("right")).toBeTruthy();
  });

  it("拖动中只改 draft 不落盘，pointerup 后才写 60%，抬起后的移动不再改宽", () => {
    renderSplit();
    withWidth(1000);
    fireEvent.pointerDown(handle(), { clientX: 400, pointerId: 1 });
    fireEvent.pointerMove(handle(), { clientX: 500, pointerId: 1 });
    expect(leftWrap().style.flex).toBe("0 0 60%");
    expect(handle().getAttribute("aria-valuenow")).toBe("60");
    expect(stored()).toBeNull();
    fireEvent.pointerUp(handle(), { clientX: 500, pointerId: 1 });
    expect(JSON.parse(stored()!).value).toBe(60);
    fireEvent.pointerMove(handle(), { clientX: 900, pointerId: 1 });
    expect(leftWrap().style.flex).toBe("0 0 60%");
  });

  it("拖过 80% 夹到 80，拖到负坐标夹到 20；pointercancel 丢弃本次 draft 不落盘", () => {
    renderSplit();
    withWidth(1000);
    fireEvent.pointerDown(handle(), { clientX: 400, pointerId: 1 });
    fireEvent.pointerMove(handle(), { clientX: 2000, pointerId: 1 });
    expect(leftWrap().style.flex).toBe("0 0 80%");
    fireEvent.pointerMove(handle(), { clientX: -500, pointerId: 1 });
    expect(leftWrap().style.flex).toBe("0 0 20%");
    fireEvent.pointerCancel(handle(), { pointerId: 1 });
    expect(leftWrap().style.flex).toBe("0 0 50%");
    expect(stored()).toBeNull();
  });

  it("方向键 ±5 并夹紧，Home/End 到上下限，键盘操作立即落盘", () => {
    renderSplit();
    fireEvent.keyDown(handle(), { key: "ArrowRight" });
    expect(leftWrap().style.flex).toBe("0 0 55%");
    expect(JSON.parse(stored()!).value).toBe(50 + SPLIT_KEYBOARD_STEP);
    fireEvent.keyDown(handle(), { key: "ArrowLeft" });
    expect(leftWrap().style.flex).toBe("0 0 50%");
    fireEvent.keyDown(handle(), { key: "End" });
    expect(leftWrap().style.flex).toBe("0 0 80%");
    fireEvent.keyDown(handle(), { key: "ArrowRight" });
    expect(leftWrap().style.flex).toBe("0 0 80%");
    fireEvent.keyDown(handle(), { key: "Home" });
    expect(leftWrap().style.flex).toBe("0 0 20%");
    fireEvent.keyDown(handle(), { key: "ArrowLeft" });
    expect(leftWrap().style.flex).toBe("0 0 20%");
  });

  it("双击分隔条复位到默认 50%", () => {
    renderSplit();
    fireEvent.keyDown(handle(), { key: "ArrowRight" });
    expect(leftWrap().style.flex).toBe("0 0 55%");
    fireEvent.doubleClick(handle());
    expect(leftWrap().style.flex).toBe("0 0 50%");
    expect(JSON.parse(stored()!).value).toBe(50);
  });

  it("同一偏好键按项目隔离，重挂载后恢复已存的 65%", () => {
    localStorage.setItem(persistedUiKey(KEY, PID), JSON.stringify({ v: 1, value: 65 }));
    localStorage.setItem(persistedUiKey(KEY, "other-project"), JSON.stringify({ v: 1, value: 30 }));
    const first = renderSplit();
    expect(leftWrap().style.flex).toBe("0 0 65%");
    first.unmount();
    renderSplit();
    expect(leftWrap().style.flex).toBe("0 0 65%");
  });

  it("旧版本存档回退默认值；宽度未知（jsdom 默认 0）时不启动拖拽、不写盘", () => {
    localStorage.setItem(persistedUiKey(KEY, PID), JSON.stringify({ v: 0, value: 70 }));
    renderSplit();
    expect(leftWrap().style.flex).toBe("0 0 50%");
    fireEvent.pointerDown(handle(), { clientX: 400, pointerId: 1 });
    fireEvent.pointerMove(handle(), { clientX: 500, pointerId: 1 });
    expect(leftWrap().style.flex).toBe("0 0 50%");
    fireEvent.pointerUp(handle(), { clientX: 500, pointerId: 1 });
    // 旧档原样留着（不因回退而重写），确认拖拽没有产生新的 v1 落盘。
    expect(stored()).toBe(JSON.stringify({ v: 0, value: 70 }));
  });
});
