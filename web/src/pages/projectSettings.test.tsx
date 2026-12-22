// D718 项目设置顶部四视图的行为用例：默认落「项目成员」，可切到「项目信息」，
// 「更多选项」折叠能开合，且顶部视图条不占用 role="tab"（角色门控那套断言还在 settings.test.tsx）。
import { beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import { ProjectSettingsShell } from "./projectSettings";
import { useAuth } from "../auth/store";

function renderShell() {
  return render(
    <MemoryRouter>
      <ProjectSettingsShell members={<div data-testid="stub-members">成员占位</div>} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  cleanup();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: { id: "p1", name: "履约", description: "合同履约测试", status: "normal",
      my_role: "PROJECT_ADMIN", my_perms: ["*"] },
    ready: true,
  });
});

describe("项目设置顶部四视图", () => {
  it("四枚视图入口齐全，默认落「项目成员」，不占用 role=tab", () => {
    renderShell();
    const tabs = screen.getByTestId("project-settings-tabs");
    expect(tabs.getAttribute("aria-label")).toBe("项目设置视图");
    expect(screen.getByTestId("project-settings-tab-info").textContent).toBe("项目信息");
    expect(screen.getByTestId("project-settings-tab-members").textContent).toBe("项目成员");
    expect(screen.getByTestId("project-settings-tab-envs").textContent).toBe("项目环境");
    expect(screen.getByTestId("project-settings-tab-files").textContent).toBe("文件管理");
    expect(screen.getByTestId("project-settings-tab-members").getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("project-settings-tab-info").getAttribute("aria-current")).toBeNull();
    expect(screen.getByTestId("stub-members")).not.toBeNull();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
  });

  it("切到「项目信息」：只读展示项目快照，成员视图卸载；切回成员视图还在", () => {
    renderShell();
    fireEvent.click(screen.getByTestId("project-settings-tab-info"));
    const info = screen.getByTestId("project-settings-info");
    expect(info.textContent).toContain("履约");
    expect(info.textContent).toContain("合同履约测试");
    expect(info.textContent).toContain("项目管理员");
    expect(info.textContent).toContain("正常");
    expect(screen.queryByTestId("stub-members")).toBeNull();
    expect(screen.getByTestId("project-settings-tab-info").getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByTestId("project-settings-tab-members"));
    expect(screen.getByTestId("stub-members")).not.toBeNull();
    expect(screen.queryByTestId("project-settings-info")).toBeNull();
  });

  it("项目描述为空走 NO_DATA，不编内容", () => {
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal",
      my_role: "READONLY", my_perms: ["*:read"] } });
    renderShell();
    fireEvent.click(screen.getByTestId("project-settings-tab-info"));
    expect(screen.getByTestId("project-settings-info").textContent).toContain("只读");
    expect(screen.getByTestId("project-settings-info").textContent).toContain("-");
  });

  it("「更多选项」折叠默认收起，点击展开六项，再点收起", () => {
    renderShell();
    const more = screen.getByTestId("project-settings-more");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("project-settings-more-panel")).toBeNull();
    fireEvent.click(more);
    expect(screen.getByTestId("project-settings-more").getAttribute("aria-expanded")).toBe("true");
    const panel = screen.getByTestId("project-settings-more-panel");
    for (const name of ["模版管理", "消息设置", "操作日志", "版本管理", "应用管理", "自定义代码片段"]) {
      expect(panel.textContent).toContain(name);
    }
    expect(panel.querySelectorAll("a")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("project-settings-more"));
    expect(screen.queryByTestId("project-settings-more-panel")).toBeNull();
  });
});
