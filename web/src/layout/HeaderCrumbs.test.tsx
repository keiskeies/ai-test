// 顶栏面包屑的组件契约。它是「我在哪」的唯一回答，四条口径各钉一条：
//   ① 层级来自菜单（trail 由 shell 用 navMenu.trailFor 算好传入），面包屑自己不编字符串；
//   ② 菜单叶子不重复尾节点（否则「接口管理 / 接口管理」）；
//   ③ 详情页（当前路由不是叶子）追加页面声明的标题，并且上一级可回跳列表；
//   ④ 上一页的声明不许串到这一页（store 里的 path 与当前 pathname 不等就作废）。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ConfigProvider } from "antd";
import { MemoryRouter } from "react-router-dom";
import HeaderCrumbs from "./HeaderCrumbs";
import { resetPageMeta, usePageMeta } from "./pageMeta";
import { trailFor } from "./navMenu";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

function renderAt(path: string, trail = trailFor(path)) {
  return render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <MemoryRouter initialEntries={[path]}>
        <HeaderCrumbs trail={trail} />
      </MemoryRouter>
    </ConfigProvider>,
  );
}

beforeEach(() => { cleanup(); resetPageMeta(); });
afterEach(() => cleanup());

describe("顶栏面包屑", () => {
  it("菜单叶子：画「分组 / 页面」，尾节点就是菜单项名字", () => {
    renderAt("/api");
    const nav = screen.getByTestId("header-crumbs");
    expect(nav.textContent).toBe("API 测试接口管理");
    expect(screen.getByTestId("crumb-current").textContent).toBe("接口管理");
  });

  it("菜单叶子上页面就算另报了同名标题也不重复一段", () => {
    usePageMeta.setState({ meta: { path: "/api", title: "接口管理" } });
    renderAt("/api");
    // 两段（分组 + 页面），不是三段「接口管理 / 接口管理」。
    // 数 .ant-breadcrumb-link 而不是 li：antd 把分隔符也画成 li。
    expect(screen.getByTestId("header-crumbs").querySelectorAll(".ant-breadcrumb-link")).toHaveLength(2);
  });

  it("详情页：追加页面标题，上一级是真链接（可回列表）", () => {
    usePageMeta.setState({ meta: { path: "/plans/p1", title: "计划详情" } });
    renderAt("/plans/p1");
    expect(screen.getByTestId("crumb-current").textContent).toBe("计划详情");
    const link = screen.getByRole("link", { name: "测试计划" });
    expect(link.getAttribute("href")).toBe("/plans");
  });

  it("上一页的声明不串味：path 对不上就退回菜单叶子", () => {
    usePageMeta.setState({ meta: { path: "/defects", title: "缺陷管理" } });
    renderAt("/plans/p1");
    expect(screen.getByTestId("crumb-current").textContent).toBe("测试计划");
  });

  it("说明挂在尾节点的悬停触发器上（不是删掉）", () => {
    usePageMeta.setState({ meta: { path: "/api", title: "接口管理", desc: "左侧模块树、右侧列表。" } });
    renderAt("/api");
    expect(screen.getByTestId("crumb-desc")).not.toBeNull();
  });

  it("既不在菜单里、页面也没声明：整条不画（不编一段假路径）", () => {
    const { container } = renderAt("/me", []);
    expect(container.innerHTML).toBe("");
  });
});
