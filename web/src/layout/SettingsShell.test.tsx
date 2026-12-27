// D931：系统设置左栏壳在窄档（≤1200）也恒为 rail，不再按 useNarrowLayout 折回横铺 chip。
// 宽度类改动由真浏览器量宽验收；这里只钉「窄档不出现 strip 类 / 不渲染 strip 版头」。
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import SettingsShell from "./SettingsShell";

// 模拟 ≤1200 的窄档：旧实现会据此切到 tp-settings-shell--strip；D931 后不应再受影响。
function stubNarrowMatchMedia() {
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
    matches: query.includes("1200"), media: query, onchange: null,
    addListener: () => undefined, removeListener: () => undefined,
    addEventListener: () => undefined, removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })));
}

function renderAt(pathname: string) {
  return render(
    <MemoryRouter initialEntries={[pathname]}>
      <SettingsShell><div data-testid="pane">pane</div></SettingsShell>
    </MemoryRouter>,
  );
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("系统设置左栏壳（D931）", () => {
  it("≤1200 窄档仍渲染 rail 左栏：壳上没有 --strip、导航是 --rail、没有 strip 版头", () => {
    stubNarrowMatchMedia();
    const { container } = renderAt("/system/users");
    const shell = container.querySelector(".tp-settings-shell") as HTMLElement;
    expect(shell).toBeTruthy();
    expect(shell.className).not.toContain("tp-settings-shell--strip");
    const nav = screen.getByTestId("system-settings-nav");
    expect(nav.className).toContain("tp-settings-nav--rail");
    expect(nav.className).not.toContain("tp-settings-nav--strip");
    expect(container.querySelector(".tp-settings-nav-head")).toBeNull();
    expect(screen.getByTestId("pane")).toBeTruthy();
  });

  it("D1670：左栏有拖拽把手 separator，拖拽改 grid 列宽并持久化", () => {
    stubNarrowMatchMedia();
    const { container } = renderAt("/system/users");
    const shell = container.querySelector(".tp-settings-shell") as HTMLElement;
    // jsdom 会把 minmax(0, …) 规范化成 minmax(0px, …)，只钉住左栏像素值 + 右侧 1fr。
    expect(shell.style.gridTemplateColumns).toContain("300px");
    expect(shell.style.gridTemplateColumns).toContain("1fr");
    const handle = screen.getByTestId("settings-nav-drag");
    expect(handle.getAttribute("role")).toBe("separator");
    expect(handle.getAttribute("aria-valuenow")).toBe("300");
    fireEvent.pointerDown(handle, { clientX: 300, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 360, pointerId: 1 });
    expect(shell.style.gridTemplateColumns).toContain("360px");
    fireEvent.pointerUp(handle, { clientX: 360, pointerId: 1 });
    const raw = localStorage.getItem("tp.ui._global.settings.shell.navWidth");
    expect(JSON.parse(raw!).value).toBe(360);
  });

  it("路径仍按冻结的 pathname 表高亮当前项（/system/users → users）", () => {
    stubNarrowMatchMedia();
    renderAt("/system/users");
    const links = screen.getAllByTestId(/^system-settings-nav-/);
    const current = links.filter((a) => a.getAttribute("aria-current") === "page");
    expect(current).toHaveLength(1);
    expect(current[0].getAttribute("data-testid")).toBe("system-settings-nav-users");
  });
});
