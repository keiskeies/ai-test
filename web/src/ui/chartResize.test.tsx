// D842：observeChartResize 单测——window resize 与容器 ResizeObserver 两条触发都要能
// 把 chart.resize() 叫到，且卸载时两边都原路摘掉（防监听器泄漏）。
import { afterEach, describe, expect, it, vi } from "vitest";
import { observeChartResize } from "./chartResize";

class FakeRO {
  static instances: FakeRO[] = [];
  cb: () => void; observed: Element[] = []; disconnected = false;
  constructor(cb: () => void) { this.cb = cb; FakeRO.instances.push(this); }
  observe(el: Element) { this.observed.push(el); }
  unobserve() {}
  disconnect() { this.disconnected = true; }
}

const origRO = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
afterEach(() => {
  (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = origRO;
  FakeRO.instances = [];
  vi.restoreAllMocks();
});

describe("observeChartResize", () => {
  it("window resize 触发 chart.resize()，返回的清理函数会摘掉同一个监听", () => {
    (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = FakeRO;
    const resize = vi.fn();
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const el = document.createElement("div");
    const stop = observeChartResize(el, { resize });
    const leg = add.mock.calls.find(([t]) => t === "resize");
    expect(leg).toBeTruthy();
    (leg![1] as () => void)();
    expect(resize).toHaveBeenCalledTimes(1);
    stop();
    expect(remove).toHaveBeenCalledWith("resize", leg![1]);
  });

  it("容器尺寸变化（侧栏折叠等 window 不变）也触发 chart.resize()，cleanup 断开观察", () => {
    (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = FakeRO;
    const resize = vi.fn();
    const el = document.createElement("div");
    const stop = observeChartResize(el, { resize });
    const ro = FakeRO.instances[0];
    expect(ro?.observed).toContain(el);
    ro!.cb();
    expect(resize).toHaveBeenCalledTimes(1);
    stop();
    expect(ro!.disconnected).toBe(true);
  });

  it("无 ResizeObserver 的环境（旧浏览器/jsdom 没桩）仍走 window resize，不抛错", () => {
    (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = undefined;
    const resize = vi.fn();
    const el = document.createElement("div");
    const stop = observeChartResize(el, { resize });
    expect(() => stop()).not.toThrow();
  });
});
