// 工作台页内导航（D705）直挂单测：四条链接的地址与顺序、当前项标记、无障碍语义。
// 不重测 antd/router；只钉这一份组件自己会变的事。
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import WorkbenchTabs from "./WorkbenchTabs";

afterEach(() => { cleanup(); });

function renderAt(active: "dash" | "todo" | "focus" | "creation") {
  return render(<MemoryRouter><WorkbenchTabs active={active} /></MemoryRouter>);
}

describe("WorkbenchTabs：工作台四视图", () => {
  it("固定四条，顺序与文案就是 MS 工作台那一条", () => {
    renderAt("dash");
    const nav = screen.getByTestId("workbench-view-tabs");
    expect(nav.tagName).toBe("NAV");
    expect(nav.getAttribute("aria-label")).toBe("工作台视图");
    const links = screen.getAllByRole("link");
    expect(links.map((a) => a.textContent)).toEqual(["我的仪表盘", "我的待办", "我的关注", "我创建的"]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/", "/workbench/todo", "/workbench/focus", "/workbench/creation"]);
  });

  it("只有当前项带 aria-current=page，其它项没有", () => {
    renderAt("focus");
    const links = screen.getAllByRole("link");
    expect(links.map((a) => a.getAttribute("aria-current"))).toEqual([null, null, "page", null]);
  });

  it("不是 role=tab：页内的桶页签才是唯一的 tab 组", () => {
    renderAt("todo");
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
  });
});
