// D854：/project-versions 首屏列集、列设置、窄屏两级收列。
// jsdom 无排版——「零溢出」量不了像素，本文件钉可判定代理面：默认可见列全等（8 根 th）、
// 列设置勾回/收起表头与 scroll.x 差值、窄档两级让位且不动偏好。真浏览器四档两态复量另记。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ConfigProvider } from "antd";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// 两条窄档 query 各听一个开关（useNarrowColumns 1439 / useNarrowLayout 1200）。
// 两者都在 useState 初始化器里同步读 matchMedia ⇒ 翻开关必须在 render 前。
let narrowMatches = false;
let narrowLayoutMatches = false;
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: q === "(max-width: 1439px)" ? narrowMatches
      : q === "(max-width: 1200px)" ? narrowLayoutMatches : false,
    media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

import ProjectVersionsPage from "./projectVersions";
import { useAuth } from "../auth/store";
import type { ProjectVersion } from "../api/version";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const LATEST: ProjectVersion = {
  id: "v1", project_id: "p1", name: "v1.0.0", description: "系统默认版本",
  status: "open", latest: true, publish_time: "2026-11-01T10:00:00+00:00", start_time: null, end_time: null,
  create_user: "u1", create_user_name: "张三", usage_count: 3,
  created_at: "2026-11-24T10:00:00+00:00", updated_at: "2026-11-24T10:00:00+00:00",
};
const OLD: ProjectVersion = { ...LATEST, id: "v2", name: "v0.9.0", description: null,
  latest: false, usage_count: 0 };

function mockBackend(): void {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const resp = (json: unknown) => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    if (url.includes("/project-versions?") && url.includes("keyword=__none__")) {
      return resp({ items: [], next_cursor: null, total: 0 });
    }
    if (url.includes("/project-versions?")) return resp({ items: [LATEST, OLD], next_cursor: null, total: 2 });
    if (url.includes("/project-version-enable")) return resp({ project_id: "p1", enabled: true });
    return resp({ items: [], next_cursor: null });
  }) as unknown as typeof fetch;
}

afterEach(cleanup);
beforeEach(() => {
  cleanup();
  narrowMatches = false; narrowLayoutMatches = false;
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  mockBackend();
});

async function renderPage(): Promise<void> {
  render(<ConfigProvider><MemoryRouter><ProjectVersionsPage /></MemoryRouter></ConfigProvider>);
  await screen.findByTestId("version-status-v1");
}

function thTexts(): string[] {
  return Array.from(document.querySelectorAll(".ant-table-thead th"))
    .map((n) => (n.textContent ?? "").trim());
}

async function toggleColumn(key: string): Promise<void> {
  fireEvent.click(await screen.findByTestId("lt-cols"));
  const panel = await screen.findByTestId("lt-col-panel");
  const row = within(panel).getByTestId("lt-colrow-" + key);
  fireEvent.click(within(row).getByRole("checkbox") as HTMLInputElement);
}

function tableWidth(): number {
  const el = document.querySelector(".ant-table-content table") as HTMLElement | null;
  if (!el) throw new Error("找不到 .ant-table-content table：滚动锚点变了，本例断言面失效");
  return Number(el.style.width.replace("px", ""));
}

describe("D854 版本管理：首屏列集 ≤8 / 列设置 / 窄档两级收列", () => {
  it("默认可见列全等：勾选 + 版本名称/状态/说明/引用资产/创建人/创建时间 + 操作 = 8 根 th", async () => {
    await renderPage();
    expect(thTexts().filter(Boolean)).toEqual(["版本名称", "状态", "说明", "引用资产", "创建人", "创建时间"]);
    expect(document.querySelectorAll(".ant-table-thead th")).toHaveLength(8);
    // 收起列仍在列设置清单里（藏 ≠ 删）：面板 11 行 = VERSION_COL_CHOICES 条数（10 数据列 + 操作）。
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    expect(panel.querySelectorAll("[data-testid^='lt-colrow-']")).toHaveLength(11);
  });

  it("勾回「发布时间」：表头出现且表宽差值恰是其声明宽（scroll.x 现算），收回去还原", async () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "projectVersions.tsx"), "utf8");
    const m = /key: "publish_time"[^}]*?width: (\d+)/.exec(src);
    if (!m) throw new Error("projectVersions.tsx 里找不到发布时间列的 width——抠法得同步改");
    const declared = Number(m[1]);
    await renderPage();
    const before = tableWidth();
    await toggleColumn("publish_time");
    await waitFor(() => expect(thTexts()).toContain("发布时间"));
    expect(tableWidth() - before).toBe(declared);
    await toggleColumn("publish_time");
    await waitFor(() => expect(tableWidth()).toBe(before));
    expect(thTexts().filter(Boolean)).toEqual(["版本名称", "状态", "说明", "引用资产", "创建人", "创建时间"]);
  });

  it("窄档两级：≤1439 收创建人、≤1200 再收创建时间；宽档阳性对照，列设置勾选不受影响", async () => {
    await renderPage();
    expect(thTexts()).toContain("创建人");
    expect(thTexts()).toContain("创建时间");
    cleanup(); narrowMatches = true; narrowLayoutMatches = false;
    await renderPage();
    expect(thTexts().filter(Boolean)).toEqual(["版本名称", "状态", "说明", "引用资产", "创建时间"]);
    expect(document.querySelectorAll(".ant-table-thead th")).toHaveLength(7);
    cleanup(); narrowMatches = true; narrowLayoutMatches = true;
    await renderPage();
    expect(thTexts().filter(Boolean)).toEqual(["版本名称", "状态", "说明", "引用资产"]);
    expect(document.querySelectorAll(".ant-table-thead th")).toHaveLength(6);
    // 让位的是列、不是勾：窄档面板里两列仍在清单且勾着（不偷用户偏好）。
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    for (const k of ["create_user_name", "created_at"]) {
      const row = within(panel).getByTestId("lt-colrow-" + k);
      expect((within(row).getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    }
  });

  it("空表（筛选后 0 行）表头列集与有数据时一致，仍 ≤8 根", async () => {
    await renderPage();
    const withRows = thTexts();
    // 关键词是服务端查询参数：onChange 进 state → load 依赖变化自动重拉（mock 按 keyword=__none__ 返 0 条）。
    fireEvent.change(screen.getByTestId("version-search"), { target: { value: "__none__" } });
    await waitFor(() => expect(document.querySelectorAll(".ant-table-tbody tr.ant-table-row")).toHaveLength(0));
    expect(thTexts()).toEqual(withRows);
    expect(document.querySelectorAll(".ant-table-thead th")).toHaveLength(8);
  });
});
