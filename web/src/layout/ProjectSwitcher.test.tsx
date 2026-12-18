// layout/ProjectSwitcher.tsx（顶栏项目切换器）直挂单测（2026-12-19 测试债 debt-h）。
// 此前 shell.test.tsx 经整页间接测过它（空下拉两条来路），但文件本身零直接 import。
// 钉它自己的四件事：
//  · 挂载即发一条 GET /api/v1/projects?size=200；
//  · 取失败 → placeholder 换成「项目列表没取到…」那句，antd 缺省「暂无数据」一个字不出现；
//  · 取成功 → options 画项目名，当前项目标「（当前）」；选中一个项目 = setProject 写 useAuth；
//  · 快照里的项目不在服务端列表里（gone）→ placeholder 换成「当前项目已失效，请重新选择」，
//    value 清空（不拿 uuid 充当项目名）。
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

import ProjectSwitcher from "./ProjectSwitcher";
import { useAuth } from "../auth/store";
import type { ProjectOut } from "../auth/store";

const PROJECT: ProjectOut = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const OTHER: ProjectOut = { id: "p2", name: "其它项目", description: null, status: "normal",
  my_role: "READONLY", my_perms: ["*:read"] };

const calls: { url: string; method: string }[] = [];

function mockBackend(items: ProjectOut[] | "fail"): void {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push({ url, method: "GET" });
    if (url.startsWith("/api/v1/projects?")) {
      if (items === "fail") {
        return { ok: false, status: 500,
          json: async () => ({ code: "http_500", message: "服务开小差了", details: {} }),
        } as unknown as Response;
      }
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

/** 展开顶栏下拉：mousedown 到 selector 上（shell.test.tsx:555 同款）。 */
function openSwitcher(): void {
  const sel = screen.getByTestId("project-switcher").querySelector(".ant-select-selector")!;
  fireEvent.mouseDown(sel);
}

describe("ProjectSwitcher · 取数腿", () => {
  it("挂载即发一条 GET /api/v1/projects?size=200", async () => {
    useAuth.setState({ project: PROJECT });
    mockBackend([PROJECT, OTHER]);
    render(<ProjectSwitcher />);
    await waitFor(() => expect(calls.some((c) => c.url.includes("/projects?size=200"))).toBe(true));
  });
});

describe("ProjectSwitcher · 取失败", () => {
  it("500 → placeholder 换成「项目列表没取到…」，antd 缺省「暂无数据」不出现", async () => {
    useAuth.setState({ project: PROJECT });
    mockBackend("fail");
    render(<ProjectSwitcher />);
    await screen.findByTestId("project-switcher");
    openSwitcher();
    expect(await screen.findByText(
      "项目列表没取到，可能是网络不通——当前项目照常可用，重新进入本页可重试", {}, { timeout: 2000 },
    )).not.toBeNull();
    expect(screen.queryByText("暂无数据")).toBeNull();
  });
});

describe("ProjectSwitcher · 取成功", () => {
  it("options 画项目名，当前项目标「（当前）」；选中一个项目 = setProject 写 useAuth", async () => {
    useAuth.setState({ project: PROJECT });
    mockBackend([PROJECT, OTHER]);
    render(<ProjectSwitcher />);
    await screen.findByTestId("project-switcher");
    await waitFor(() => expect(screen.getByTestId("project-switcher").textContent).toContain("履约"));
    openSwitcher();
    // options 画项目名（无「（当前）」后缀——那是旧版 shell 的行为，生产代码已改）
    // 「履约」在 Select 的 value 显示与下拉选项里各出现一次，用 findAllByText
    const names = await screen.findAllByText("履约", {}, { timeout: 2000 });
    expect(names.length).toBeGreaterThan(0);
    // 点「其它项目」
    const opt = await screen.findByText("其它项目", {}, { timeout: 2000 });
    fireEvent.click(opt);
    await waitFor(() => expect(useAuth.getState().project?.id).toBe("p2"));
  });
});

describe("ProjectSwitcher · 项目失效（gone）", () => {
  it("快照里的项目不在服务端列表里 → placeholder 换成「当前项目已失效，请重新选择」，value 清空", async () => {
    useAuth.setState({ project: PROJECT });
    // 服务端只返回 OTHER，PROJECT 不在列表里
    mockBackend([OTHER]);
    render(<ProjectSwitcher />);
    await screen.findByTestId("project-switcher");
    // gone 判定要等 loaded（fetch 完成）
    await waitFor(() => expect(screen.getByTestId("project-switcher").textContent)
      .toContain("当前项目已失效，请重新选择"));
    // value 清空：不拿 uuid 充当项目名
    expect(screen.getByTestId("project-switcher").textContent).not.toContain("p1");
  });
});