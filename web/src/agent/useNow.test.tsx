// @vitest-environment jsdom
// 本仓默认环境是 node（vitest.config 的 environmentMatchGlobs 只放 *.test.tsx 走 jsdom）。
// useNow 是 React hook + window.setInterval + Date.now，必须 jsdom + renderHook。
//
// useNow(active) 钉四件「静默出错就没人发现」的事：
//   ① 空闲（active=false）不建心跳——没有 run 在飞还每秒重渲染整条会话流，既费电
//      又让「静止的屏幕」看起来在忙（源码注释明写的产品约束）；
//   ② 活跃（active=true）才建 setInterval，且每秒把 now 推到新的 Date.now()；
//   ③ active 由 false→true 时**立刻**打一次拍（setNow(Date.now())），不等满第一个 1000ms；
//   ④ 卸载 / active 转 false 时 clearInterval——否则离开页面后表还在跑（泄漏）。
// 用假定时器钉「每秒一次」与「卸载停表」，用 setSystemTime 钉「推到新读数」。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useNow } from "./useNow";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("useNow：空闲不建心跳", () => {
  it("active=false 时不 setInterval（不空转重渲染）", () => {
    const spy = vi.spyOn(window, "setInterval");
    const { result } = renderHook(() => useNow(false));
    expect(spy).not.toHaveBeenCalled();
    // 仍然有一个初始读数（Date.now()），不是 0 / undefined
    expect(typeof result.current).toBe("number");
    spy.mockRestore();
  });
});

describe("useNow：活跃建心跳并每秒推进", () => {
  it("active=true 建一个 1000ms 的 interval", () => {
    const spy = vi.spyOn(window, "setInterval");
    renderHook(() => useNow(true));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(expect.any(Function), 1000);
    spy.mockRestore();
  });

  it("每过 1000ms 把 now 推到新的 Date.now()", () => {
    const t0 = 1_700_000_000_000;
    vi.setSystemTime(t0);
    const { result } = renderHook(() => useNow(true));
    expect(result.current).toBe(t0); // 挂载即拍一次（active 转 true 的立刻拍）
    act(() => { vi.advanceTimersByTime(1000); });
    expect(result.current).toBe(t0 + 1000);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(result.current).toBe(t0 + 2000);
  });

  it("active 由 false→true 时立刻打一次拍，不等满第一个 1000ms", () => {
    const t0 = 1_700_000_000_000;
    vi.setSystemTime(t0);
    const { result, rerender } = renderHook(({ active }) => useNow(active),
      { initialProps: { active: false } });
    // 空闲态先走一段时间（假定时器下不推进读数）
    act(() => { vi.advanceTimersByTime(5000); });
    const idleValue = result.current;
    // 切到活跃：立刻拍一次（读数跳到当前系统时间），而不是等 1000ms
    vi.setSystemTime(t0 + 9000);
    rerender({ active: true });
    expect(result.current).toBe(t0 + 9000);
    // 与空闲态的值不同（证明是「活跃时重拍」而不是沿用旧读数）
    expect(result.current).not.toBe(idleValue);
  });
});

describe("useNow：卸载 / 转空闲停表", () => {
  it("卸载时 clearInterval（离开页面后表不再跑）", () => {
    const clear = vi.spyOn(window, "clearInterval");
    const { unmount } = renderHook(() => useNow(true));
    expect(clear).not.toHaveBeenCalled(); // 挂载时不该清
    unmount();
    expect(clear).toHaveBeenCalledTimes(1); // 卸载清一次
    clear.mockRestore();
  });

  it("active 由 true→false 时清掉 interval", () => {
    const clear = vi.spyOn(window, "clearInterval");
    const { rerender } = renderHook(({ active }) => useNow(active),
      { initialProps: { active: true } });
    rerender({ active: false });
    expect(clear).toHaveBeenCalledTimes(1);
    clear.mockRestore();
  });
});