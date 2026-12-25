// D858：/public-cases 首屏列集、列设置、窄屏两级收列。
// jsdom 无排版——「零溢出」量不了像素，本文件钉可判定代理面：默认可见列全等（5 根 th：
// 勾选 + 库名称/可见范围/条目数/操作）、列设置勾回/收起表头与 scroll.x 差值、窄档两级让位且不动偏好。
// 真浏览器四档两态复量另记（web/.tmp/track/measure-pc.mjs）。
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
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import PublicCasesPage from "./publicCases";
import { useAuth } from "../auth/store";

const PROJECT = {
  id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"],
};

const LIBS = [
  {
    id: "lib1", project_id: "p1", name: "回归公共库", description: "复用",
    visibility: "public", item_count: 1, created_by: "u1", created_by_name: "张三",
    created_at: "2026-11-23T02:00:00Z", updated_at: "2026-11-23T02:00:00Z",
    can_write: true, can_grant: true,
  },
  {
    id: "lib2", project_id: "p9", name: "支付受限库", description: null,
    visibility: "restricted", item_count: 0, created_by: "u9", created_by_name: "李四",
    created_at: "2026-11-22T02:00:00Z", updated_at: "2026-11-22T02:00:00Z",
    can_write: false, can_grant: false,
  },
];

function resp(json: unknown): Response {
  return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function mockBackend(): void {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/public-libraries?")) {
      if (url.includes("keyword=__none__")) return resp({ items: [], total: 0 });
      return resp({ items: LIBS, total: LIBS.length });
    }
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
  render(<ConfigProvider><MemoryRouter><PublicCasesPage /></MemoryRouter></ConfigProvider>);
  await screen.findByTestId("pc-open-lib1");
}

function thTexts(): string[] {
  return Array.from(document.querySelectorAll(".ant-table-thead th"))
    .map((n) => (n.textContent ?? "").trim());
}

async function toggleColumn(label: string): Promise<void> {
  fireEvent.click(await screen.findByTestId("pc-cols"));
  const panel = await screen.findByTestId("pc-col-panel");
  fireEvent.click(within(panel).getByLabelText(label));
}

function tableWidth(): number {
  const el = document.querySelector(".ant-table-content table") as HTMLElement | null;
  if (!el) throw new Error("找不到 .ant-table-content table：滚动锚点变了，本例断言面失效");
  return Number(el.style.width.replace("px", ""));
}

describe("D858 公共用例库：首屏列集 ≤8 / 列设置 / 窄档两级收列", () => {
  it("默认可见列：勾选 + 库名称/可见范围/条目数/操作 = 5 根 th；创建人/更新时间默认收起但仍在清单", async () => {
    await renderPage();
    expect(thTexts().filter(Boolean)).toEqual(["库名称", "可见范围", "条目数", "操作"]);
    expect(document.querySelectorAll(".ant-table-thead th")).toHaveLength(5);
    // 收起列仍在列设置清单里（藏 ≠ 删）：面板 5 条 checkbox，创建人/更新时间未勾。
    fireEvent.click(await screen.findByTestId("pc-cols"));
    const panel = await screen.findByTestId("pc-col-panel");
    expect(panel.querySelectorAll("input[type='checkbox']")).toHaveLength(5);
    expect((within(panel).getByLabelText("创建人") as HTMLInputElement).checked).toBe(false);
    expect((within(panel).getByLabelText("更新时间") as HTMLInputElement).checked).toBe(false);
    expect((within(panel).getByLabelText("可见范围") as HTMLInputElement).checked).toBe(true);
  });

  it("勾回「创建人」：表头出现且表宽差值恰是其声明宽（scroll.x 现算），收回去还原", async () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "publicCases.tsx"), "utf8");
    const m = /key: "created_by"[^}]*?width: (\d+)/.exec(src);
    if (!m) throw new Error("publicCases.tsx 里找不到创建人列的 width——抠法得同步改");
    const declared = Number(m[1]);
    await renderPage();
    const before = tableWidth();
    await toggleColumn("创建人");
    await waitFor(() => expect(thTexts()).toContain("创建人"));
    expect(tableWidth() - before).toBe(declared);
    await toggleColumn("创建人");
    await waitFor(() => expect(tableWidth()).toBe(before));
    expect(thTexts().filter(Boolean)).toEqual(["库名称", "可见范围", "条目数", "操作"]);
  });

  it("窄档两级：≤1439 收条目数、≤1200 再收可见范围；列设置勾选不受影响", async () => {
    await renderPage();
    expect(thTexts()).toContain("条目数");
    expect(thTexts()).toContain("可见范围");
    cleanup(); narrowMatches = true; narrowLayoutMatches = false;
    await renderPage();
    expect(thTexts().filter(Boolean)).toEqual(["库名称", "可见范围", "操作"]);
    expect(document.querySelectorAll(".ant-table-thead th")).toHaveLength(4);
    cleanup(); narrowMatches = true; narrowLayoutMatches = true;
    await renderPage();
    expect(thTexts().filter(Boolean)).toEqual(["库名称", "操作"]);
    expect(document.querySelectorAll(".ant-table-thead th")).toHaveLength(3);
    // 让位的是列、不是勾：窄档面板里两列仍在清单且勾着（不偷用户偏好）。
    fireEvent.click(await screen.findByTestId("pc-cols"));
    const panel = await screen.findByTestId("pc-col-panel");
    for (const label of ["条目数", "可见范围"]) {
      expect((within(panel).getByLabelText(label) as HTMLInputElement).checked).toBe(true);
    }
  });

  it("空表（筛选后 0 行）表头列集与有数据时一致，仍 ≤8 根", async () => {
    await renderPage();
    const withRows = thTexts();
    fireEvent.change(screen.getByTestId("pc-keyword"), { target: { value: "__none__" } });
    fireEvent.keyDown(screen.getByTestId("pc-keyword"), { key: "Enter", code: "Enter", keyCode: 13 });
    await waitFor(() => expect(document.querySelectorAll(".ant-table-tbody tr.ant-table-row")).toHaveLength(0));
    expect(thTexts()).toEqual(withRows);
    expect(document.querySelectorAll(".ant-table-thead th")).toHaveLength(5);
  });
});
