// D1101：文件管理列表 / 缩略图两视图切换。默认列表（10 列 + 列偏好原样），
// 切到缩略图只换壳：同一份 rows / 筛选 / 页码，不重新取数、不请求图片字节。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import FilesPage from "./files";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const FILE = {
  id: "e1", project_id: "p1", folder_id: "f1", name: "设计稿.png", description: null,
  tags: ["设计"], version: 1, is_latest: true, recycled: false,
  blob: { id: "b1", sha256: "x".repeat(64), size: 2048, mime: "image/png", original_name: "设计稿.png" },
  created_by: "u1", created_by_name: "张三", updated_at: "2026-11-23T10:00:00+08:00",
};
const FILE2 = { ...FILE, id: "e2", name: "交互稿.png",
  blob: { ...FILE.blob, id: "b2", original_name: "交互稿.png" } };
const FILE3 = { ...FILE, id: "e3", name: "性能脚本.jmx",
  blob: { ...FILE.blob, id: "b3", size: 4096, mime: "application/xml", original_name: "性能脚本.jmx" } };
const FOLDERS = [
  { id: "f1", parent_id: null, name: "设计", sort: 0, status: "normal", file_count: 3, children: [] },
];
const FILE_META = {
  view_type: "file", fields: [], supported_view_types: ["file"], view_label: "文件库",
  operators: [], labels: {}, kinds: {}, unavailable: {},
};
const calls: { url: string; method: string }[] = [];
let normalItems: unknown[] = [FILE, FILE2, FILE3];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

beforeEach(() => {
  calls.length = 0; normalItems = [FILE, FILE2, FILE3];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });
    if (url.includes("/filter-meta")) return resp(200, FILE_META);
    if (url.includes("/saved-views")) return resp(200, []);
    if (url.includes("/file-folders/tree")) return resp(200, { tree: FOLDERS, recycled: [] });
    if (/\/files\?/.test(url) && method === "GET") {
      return resp(200, { items: normalItems, next_cursor: null, total: normalItems.length });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});
afterEach(cleanup);

function renderPage(): void {
  render(<MemoryRouter><FilesPage /></MemoryRouter>);
}

describe("文件管理列表 / 缩略图视图切换（D1101）", () => {
  it("默认列表：有表无墙；点缩略图钮切到卡片墙，再点列表钮回表（切换不重新取数）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    expect(screen.queryByTestId("file-grid")).toBeNull();
    expect(document.querySelector(".ant-table")).not.toBeNull();
    expect(screen.getByTestId("files-view-list").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("files-view-grid").getAttribute("aria-pressed")).toBe("false");
    const listReqsBefore = calls.filter((c) => c.method === "GET" && /\/files\?/.test(c.url)).length;
    const contentReqsBefore = calls.filter((c) => c.url.includes("/content")).length;

    fireEvent.click(screen.getByTestId("files-view-grid"));
    await waitFor(() => expect(screen.getByTestId("file-grid")).toBeTruthy());
    expect(document.querySelector(".ant-table")).toBeNull();
    expect(screen.getByTestId("files-view-grid").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getAllByTestId(/^file-card-e\d$/).length).toBe(3);
    expect(screen.getByTestId("file-card-e1").textContent).toContain("设计稿.png");
    expect(screen.getByTestId("file-card-e1").textContent).toContain("PNG");
    expect(screen.getByTestId("file-card-e3").textContent).toContain("XML");
    // 同一份 rows：不重新拉列表；也不为了封面去拉图片字节
    expect(calls.filter((c) => c.method === "GET" && /\/files\?/.test(c.url)).length)
      .toBe(listReqsBefore);
    expect(calls.filter((c) => c.url.includes("/content")).length).toBe(contentReqsBefore);
    expect(screen.getByText(/文件按内容去重/)).toBeTruthy();

    fireEvent.click(screen.getByTestId("files-view-list"));
    await waitFor(() => expect(document.querySelector(".ant-table")).not.toBeNull());
    expect(screen.queryByTestId("file-grid")).toBeNull();
    expect(screen.getByTestId("files-view-list").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("设计稿.png")).toBeTruthy();
  });

  it("缩略图卡整卡可点：打开同一个文件详情抽屉", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    fireEvent.click(screen.getByTestId("files-view-grid"));
    await screen.findByTestId("file-grid");
    fireEvent.click(screen.getByTestId("file-card-e2"));
    await screen.findByTestId("file-detail-drawer");
    expect(screen.getByTestId("file-detail-drawer").textContent).toContain("交互稿.png");
  });

  it("空目录在缩略图视图里仍用同一套空态文案与主行动（添加文件）", async () => {
    normalItems = [];
    renderPage();
    await waitFor(() => expect(screen.getByText("这个目录还没有文件")).toBeTruthy());
    fireEvent.click(screen.getByTestId("files-view-grid"));
    await screen.findByTestId("file-grid");
    expect(screen.getByText("这个目录还没有文件")).toBeTruthy();
    expect(screen.getByTestId("file-upload-empty")).toBeTruthy();
    expect(screen.queryAllByTestId(/^file-card-/).length).toBe(0);
  });
});