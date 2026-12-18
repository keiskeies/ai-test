// components/ProjectScopePicker.tsx（页内项目选择框）直挂单测（2026-12-19 测试债 debt-h）。
// 此前 environments/projectVersions/versionView 三页间接画到它，文件本身零直接 import。
// 钉它自己的三件事：
//  · 无项目快照（project=null）时 Select 的 value 是 undefined（不冒充「已选」），
//    但 span 与「项目」前缀照常在场（组件不 return null，与 ProjectSwitcher 不同）；
//  · 有快照时画 testid=page-project-scope 的 span，含「项目」前缀；下拉选项来自
//    GET /projects?size=200，选中一个项目 = setProject 写 useAuth 快照；
//  · Select 的 value 是项目 id（不是名字）——options 加载完才显示 label，
//    加载前显示原始 id 是 antd 的诚实行为（不编一个名字）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ProjectScopePicker from "./ProjectScopePicker";
import { useAuth } from "../auth/store";
import type { ProjectOut } from "../auth/store";

const PROJECT: ProjectOut = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const OTHER: ProjectOut = { id: "p2", name: "其它项目", description: null, status: "normal",
  my_role: "READONLY", my_perms: ["*:read"] };

const calls: { url: string; method: string }[] = [];

function mockBackend(items: ProjectOut[]): void {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push({ url, method: "GET" });
    if (url.startsWith("/api/v1/projects?")) {
      return { ok: true, status: 200, json: async () => ({ items, next_cursor: null }) } as unknown as Response;
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ProjectScopePicker · 无快照", () => {
  it("project=null：span 与「项目」前缀照常在场，但 Select 不冒充已选（value=undefined）", () => {
    useAuth.setState({ project: null });
    mockBackend([PROJECT, OTHER]);
    render(<ProjectScopePicker />);
    const scope = screen.getByTestId("page-project-scope");
    expect(scope.textContent).toContain("项目");
    // antd Select 无 value 时画 placeholder（缺省「请选择」），不画任何项目 id
    expect(scope.textContent).not.toContain("p1");
    expect(scope.textContent).not.toContain("履约");
  });
});

describe("ProjectScopePicker · 有快照", () => {
  it("画 testid=page-project-scope，含「项目」前缀；选项加载完后显示项目名", async () => {
    useAuth.setState({ project: PROJECT });
    mockBackend([PROJECT, OTHER]);
    render(<ProjectScopePicker />);
    const scope = await screen.findByTestId("page-project-scope");
    expect(scope.textContent).toContain("项目");
    // options 加载完，Select 的 value=p1 匹配到 label「履约」
    await waitFor(() => expect(scope.textContent).toContain("履约"));
  });

  it("下拉选项来自 GET /projects?size=200；选中一个项目 = setProject 写 useAuth 快照", async () => {
    useAuth.setState({ project: PROJECT });
    mockBackend([PROJECT, OTHER]);
    render(<ProjectScopePicker />);
    await screen.findByTestId("page-project-scope");
    await waitFor(() => expect(calls.some((c) => c.url.includes("/projects?size=200"))).toBe(true));
    // 展开下拉
    const sel = screen.getByTestId("page-project-scope").querySelector(".ant-select-selector")!;
    fireEvent.mouseDown(sel);
    // 点「其它项目」选项
    const opt = await screen.findByText("其它项目", {}, { timeout: 2000 });
    fireEvent.click(opt);
    await waitFor(() => expect(useAuth.getState().project?.id).toBe("p2"));
  });
});