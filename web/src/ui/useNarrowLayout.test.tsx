// W4 窄屏降级底座：≤1200px 为真，桌面为假；Safari 老式 addListener 也要能退。
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useNarrowLayout } from "./useNarrowLayout";

afterEach(() => vi.unstubAllGlobals());

function stubMq(matches: boolean, modern = true) {
  const listeners = new Set<() => void>();
  const mq = {
    matches, media: "(max-width: 1200px)", onchange: null,
    addListener: (f: () => void) => listeners.add(f),
    removeListener: (f: () => void) => listeners.delete(f),
    addEventListener: modern ? (_: string, f: () => void) => listeners.add(f) : undefined,
    removeEventListener: modern ? (_: string, f: () => void) => listeners.delete(f) : undefined,
    dispatchEvent: () => false,
  };
  vi.stubGlobal("matchMedia", vi.fn(() => mq));
  return mq;
}

describe("useNarrowLayout", () => {
  it("宽屏 false、窄屏 true", () => {
    stubMq(false);
    expect(renderHook(() => useNarrowLayout()).result.current).toBe(false);
    vi.unstubAllGlobals();
    stubMq(true);
    expect(renderHook(() => useNarrowLayout()).result.current).toBe(true);
  });

  it("没有 matchMedia 的环境（jsdom / SSR）回落桌面分支", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(renderHook(() => useNarrowLayout()).result.current).toBe(false);
  });
});
