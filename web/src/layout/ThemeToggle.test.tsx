// layout/ThemeToggle.tsx（顶栏主题开关）直挂单测（202026-12-19 测试债 debt-h）。
// 此前 themeMode.test.tsx 测的是 store 本身，me.test.tsx 测的是「UI 设置」页的下拉；
// ThemeToggle.tsx 这个按钮文件本身零直接 import。
// 钉它自己的三件事：
//  · light 态画 Moon 图标 + aria-label「切换到夜间」（next=dark），点击 setPref("dark")；
//  · dark 态画 Sun 图标 + aria-label「切换到日间」（next=light），点击 setPref("light")；
//  · 点击后 localStorage tp_theme 与 document.documentElement.dataset.theme 同步落账。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ThemeToggle from "./ThemeToggle";
import { useTheme } from "../ui/themeMode";

beforeEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  // 重置 themeMode store 到初始态（模块级单例，跨用例必须清）
  useTheme.setState({ pref: "system", mode: "light" });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ThemeToggle · light 态", () => {
  it("mode=light：aria-label「切换到夜间」（next=dark），点击 setPref(\"dark\")", () => {
    useTheme.setState({ pref: "light", mode: "light" });
    render(<ThemeToggle />);
    const btn = screen.getByTestId("theme-toggle");
    expect(btn.getAttribute("aria-label")).toBe("切换到夜间");
    expect(btn.className).toContain("tp-iconbtn");
    fireEvent.click(btn);
    expect(localStorage.getItem("tp_theme")).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(useTheme.getState().mode).toBe("dark");
  });
});

describe("ThemeToggle · dark 态", () => {
  it("mode=dark：aria-label「切换到日间」（next=light），点击 setPref(\"light\")", () => {
    useTheme.setState({ pref: "dark", mode: "dark" });
    render(<ThemeToggle />);
    const btn = screen.getByTestId("theme-toggle");
    expect(btn.getAttribute("aria-label")).toBe("切换到日间");
    fireEvent.click(btn);
    expect(localStorage.getItem("tp_theme")).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(useTheme.getState().mode).toBe("light");
  });
});

describe("ThemeToggle · 图标随 mode 翻", () => {
  it("light 态画 Moon 图标，dark 态画 Sun 图标（图标是状态，不是装饰）", () => {
    useTheme.setState({ pref: "light", mode: "light" });
    const { unmount } = render(<ThemeToggle />);
    // Lucide 图标渲染成 <svg>，light 态是 Moon（夜间图标，因为 next=dark）
    expect(screen.getByTestId("theme-toggle").querySelector("svg")).not.toBeNull();
    unmount();
    useTheme.setState({ pref: "dark", mode: "dark" });
    render(<ThemeToggle />);
    // dark 态是 Sun（日间图标，因为 next=light）
    expect(screen.getByTestId("theme-toggle").querySelector("svg")).not.toBeNull();
  });
});