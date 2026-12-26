// 系统设置分组导航（D719）：两组共 15 项，文案/顺序与 MS 系统设置左栏一致；
// 链接一律是既有路由（navTargets 契约门另扫），且组件是纯静态——渲染不发任何请求。
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import SystemSettingsNav, { SYSTEM_SETTINGS_GROUPS } from "./systemSettingsNav";

function renderNav(current?: string) {
  return render(
    <MemoryRouter>
      <SystemSettingsNav current={current} />
    </MemoryRouter>,
  );
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("系统设置分组导航（D719）", () => {
  it("两组：系统 9 项 + 工作空间 6 项，顺序照 MS 设置左栏", () => {
    expect(SYSTEM_SETTINGS_GROUPS.map((g) => g.title)).toEqual(["系统", "工作空间"]);
    expect(SYSTEM_SETTINGS_GROUPS.map((g) => g.items.length)).toEqual([9, 6]);
    expect(SYSTEM_SETTINGS_GROUPS[0].items.map((i) => i.label)).toEqual([
      "用户", "工作空间", "用户组与权限", "测试资源池", "系统参数设置", "配额管理",
      "授权管理", "操作日志", "插件管理",
    ]);
    expect(SYSTEM_SETTINGS_GROUPS[1].items.map((i) => i.label)).toEqual([
      "成员", "服务集成", "配额管理", "项目管理", "环境管理", "操作日志",
    ]);
  });

  it("渲染 15 个链接，href 都是真实路由（含系统参数设置）", () => {
    renderNav();
    const links = screen.getAllByTestId(/^system-settings-nav-/);
    expect(links).toHaveLength(15);
    expect(screen.getByTestId("system-settings-nav-system-parameters").getAttribute("href"))
      .toBe("/settings/system-parameters");
    expect(screen.getByTestId("system-settings-nav-users").getAttribute("href")).toBe("/system/users");
    expect(screen.getByTestId("system-settings-nav-workspace-operating-logs").getAttribute("href"))
      .toBe("/workspace/operating-logs");
    // 没有独立路由的两项都落到 /workspaces，并用 title 说明入口在页内。
    const member = screen.getByTestId("system-settings-nav-members");
    expect(member.getAttribute("href")).toBe("/workspaces");
    expect(member.getAttribute("title")).toContain("成员");
    expect(screen.getByTestId("system-settings-nav-workspace-quota").getAttribute("title"))
      .toContain("配额");
  });

  it("current 命中哪项只给那一项 aria-current=page；不在名单里则一个都不高亮", () => {
    const { unmount } = renderNav("system-parameters");
    const links = screen.getAllByTestId(/^system-settings-nav-/);
    const current = links.filter((a) => a.getAttribute("aria-current") === "page");
    expect(current).toHaveLength(1);
    expect(current[0].getAttribute("data-testid")).toBe("system-settings-nav-system-parameters");
    unmount();
    renderNav("dashboard");
    expect(screen.getAllByTestId(/^system-settings-nav-/)
      .filter((a) => a.getAttribute("aria-current") === "page")).toHaveLength(0);
  });

  it("是 <nav> 不是 role=tab：不会和页内 antd Tabs 的 getAllByRole(tab) 撞车；也不发请求", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    renderNav();
    const nav = screen.getByTestId("system-settings-nav");
    expect(nav.tagName).toBe("NAV");
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(within(nav).getAllByRole("link")).toHaveLength(15);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("D1112 组标题是带图标与箭头的折叠按钮：默认展开 9+6 项，点一次收本组再点展开", () => {
    renderNav();
    const sys = screen.getByTestId("settings-nav-group-toggle-system");
    const ws = screen.getByTestId("settings-nav-group-toggle-workspace");
    expect(sys.getAttribute("aria-expanded")).toBe("true");
    expect(ws.getAttribute("aria-expanded")).toBe("true");
    // 组标题内的图标与箭头是装饰（aria-hidden），读屏只念组名。
    expect(sys.querySelectorAll("svg[aria-hidden='true']")).toHaveLength(2);
    expect(sys.textContent).toBe("系统");
    expect(ws.textContent).toBe("工作空间");
    act(() => { sys.click(); });
    expect(sys.getAttribute("aria-expanded")).toBe("false");
    expect(ws.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByTestId(/^system-settings-nav-/)).toHaveLength(6);
    expect(screen.queryByTestId("system-settings-nav-users")).toBeNull();
    act(() => { sys.click(); });
    expect(sys.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByTestId(/^system-settings-nav-/)).toHaveLength(15);
  });
});
