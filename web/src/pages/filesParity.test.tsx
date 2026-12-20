// 0132 文件管理对齐：详情抽屉（缩略图/前后切换/JAR）、批量 ZIP、跨类型引用与 PULL。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import FilesPage from "./files";
import { useAuth } from "../auth/store";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({ matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }),
});
class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const FOLDERS = [{ id: "f1", parent_id: null, name: "设计", sort: 0, status: "normal",
  module_type: "repository", repository_path: "file:///D:/repo", has_repository_token: true,
  file_count: 2, children: [] }];
const blob = (id: string, mime: string) => ({
  id, sha256: "s", size: 2048, mime, original_name: "设计稿.png", created_at: null,
});
const FILE = { id: "e1", project_id: "p1", folder_id: "f1", name: "设计稿.png",
  description: "设计", tags: ["设计"], version: 1, is_latest: true, recycled: false,
  blob: blob("b1", "image/png"), load_jar: false, created_by: "u1", created_by_name: "张三",
  created_at: "2026-11-24T10:00:00+08:00", updated_at: "2026-11-24T10:00:00+08:00" };
const FILE2 = { ...FILE, id: "e2", name: "需求.docx", blob: blob("b2",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document"), tags: [] };

type Call = { url: string; method: string; body?: unknown };
let calls: Call[] = [];
let relevanceItems: unknown[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

beforeEach(() => {
  calls = []; relevanceItems = [];
  localStorage.clear();
  (URL as unknown as { createObjectURL: unknown }).createObjectURL = vi.fn(() => "blob:thumb");
  (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    calls.push({ url, method, body });
    if (url.includes("/filter-meta")) return resp(200, { view_type: "file", fields: [],
      operators: [], labels: {}, kinds: {}, unavailable: {}, supported_view_types: ["file"] });
    if (url.includes("/saved-views")) return resp(200, []);
    if (url.includes("/file-folders/tree")) return resp(200, { tree: FOLDERS, recycled: [] });
    if (/\/files\?/.test(url) && method === "GET") {
      return resp(200, { items: [FILE, FILE2], next_cursor: null, total: 2 });
    }
    if (/\/files\/[^?]+\/content/.test(url)) {
      return { ok: true, status: 200,
        blob: async () => new Blob(["img"], { type: "image/png" }) } as unknown as Response;
    }
    if (/\/files\/[^?]+\/relevance/.test(url) && method === "GET") {
      return resp(200, { items: relevanceItems });
    }
    if (/\/files\/[^?]+\/relevance\/pull/.test(url) && method === "POST") {
      return resp(200, { ok: true, updated: 1, merged: 0 });
    }
    if (url.includes("/files/download-zip") && method === "POST") {
      return { ok: true, status: 200,
        blob: async () => new Blob(["zip"], { type: "application/zip" }) } as unknown as Response;
    }
    if (/\/files\/[^?]+$/.test(url) && method === "PATCH") {
      const id = decodeURIComponent(/\/files\/([^?]+)$/.exec(url)![1]);
      const b = (body ?? {}) as Record<string, unknown>;
      return resp(200, { ...(id === "e2" ? FILE2 : FILE), ...b });
    }
    if (url.includes("/file-repositories/connect") && method === "POST") {
      return resp(200, { ok: true, branches: ["main"], message: null });
    }
    if (url.includes("/file-repositories/") && url.includes("/commits")) {
      return resp(200, { items: [{ id: "c1", folder_id: "f1", commit_id: "abcdef1234567890",
        message: "init", author: "dev", committed_at: "2026-11-24T10:00:00+08:00",
        created_at: "2026-11-24T10:00:00+08:00" }] });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
});
afterEach(cleanup);

function renderPage() {
  render(<MemoryRouter><FilesPage /></MemoryRouter>);
}
async function openMenu(index: number): Promise<void> {
  fireEvent.click(screen.getAllByTestId("files-row-actions-more")[index]);
}

describe("文件管理 0132 对齐", () => {
  it("详情抽屉：图片显示缩略图，前后切换，JAR 开关发 PATCH load_jar", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    // 对位 MS：详情是常驻圆形图标，不再先展开 ⋯ 菜单。
    fireEvent.click((await screen.findAllByTestId("files-detail"))[0]);
    const drawer = await screen.findByTestId("file-detail-drawer");
    await waitFor(() => expect(within(drawer).getByTestId("file-detail-thumb")).toBeTruthy());
    expect(within(drawer).getByTestId("file-detail-prev").hasAttribute("disabled")).toBe(true);
    expect(within(drawer).getByTestId("file-detail-next").hasAttribute("disabled")).toBe(false);
    fireEvent.click(within(drawer).getByTestId("file-detail-load-jar"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH"
      && c.url.includes("/files/e1"))).toBe(true));
    expect((calls.find((c) => c.method === "PATCH")!.body as { load_jar?: boolean }).load_jar)
      .toBe(true);
    fireEvent.click(within(drawer).getByTestId("file-detail-next"));
    await waitFor(() => expect(within(drawer).getByTestId("file-detail-no-thumb")).toBeTruthy());
    expect(drawer.textContent).toContain("需求.docx");
  });

  it("批量 ZIP：勾选后从批量菜单发 POST /files/download-zip", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    await waitFor(() => expect(document.querySelectorAll(
      ".ant-table-tbody input[type=checkbox]").length).toBeGreaterThanOrEqual(2));
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(
      ".ant-table-tbody input[type=checkbox]"));
    fireEvent.click(boxes[0]); fireEvent.click(boxes[1]);
    fireEvent.click(await screen.findByTestId("batch-menu-trigger").catch(() =>
      document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!));
    fireEvent.click(await screen.findByTestId("file-batch-zip"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.includes("/files/download-zip"))).toBe(true));
    const req = calls.find((c) => c.url.includes("/files/download-zip"))!;
    expect((req.body as { file_ids?: string[] }).file_ids).toEqual(["e1", "e2"]);
  });

  it("用例引用：跨类型标签叫得出名字；有更新位时可点 PULL", async () => {
    relevanceItems = [
      { link_id: "l1", case_id: "a1", target_type: "api_definition", case_num: 7,
        case_name: "登录接口", case_status: "normal", file_version: 1 },
    ];
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    await openMenu(0);
    fireEvent.click(await screen.findByTestId("files-relevance"));
    await screen.findByTestId("file-relevance-a1");
    expect(screen.getByTestId("file-relevance-target-type").textContent).toBe("接口定义");
    fireEvent.click(screen.getByTestId("file-relevance-pull"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.includes("/files/e1/relevance/pull"))).toBe(true));
  });

  it("Git 仓库面板：测试连接列出分支，提交历史画出 commit 行", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    fireEvent.click(screen.getByTestId("file-repo-open"));
    const modal = await screen.findByTestId("file-repo-modal");
    fireEvent.click(within(modal).getByTestId("file-repo-connect"));
    await waitFor(() => expect((screen.getByTestId("file-repo-msg") as HTMLElement).textContent)
      .toContain("连接成功"));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/file-repositories/connect"))).toBe(true));
    fireEvent.click(screen.getByTestId("file-repo-commits"));
    await waitFor(() => expect(screen.getByTestId("file-repo-commit-list").textContent)
      .toContain("init"));
  });
});
