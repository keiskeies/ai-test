// 文件管理页（D195）：目录树/列表/上传/只读门；F-23(a) 批量移动到目录。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { message } from "antd";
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
const READONLY = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };
// D337：升级边界的正面证据。READONLY 只带 `*:read`，create 与 update 一律没有，所以
// 「上传钮按 file:file:create 放」与「按 file:file:update 放」在只读角色下长得一模一样。
// 真正能区分两者的是「有 update、没有 create」这一格——改名的权限不该顺手换来往库投递。
const UPDATER = { ...PROJECT, my_role: "CUSTOM", my_perms: ["file:file:read", "file:file:update"] };
const CREATOR = { ...PROJECT, my_role: "CUSTOM", my_perms: ["file:file:read", "file:file:create"] };

const FILE = {
  id: "e1", project_id: "p1", folder_id: "f1", name: "设计稿.png", description: null,
  tags: ["设计"], version: 1, is_latest: true, recycled: false,
  blob: { id: "b1", sha256: "x".repeat(64), size: 2048, mime: "image/png", original_name: "设计稿.png" },
  created_by: "u1", created_by_name: "张三", updated_at: "2026-11-23T10:00:00+08:00",
};

// F-23(a) 批量移动要两条勾得动的行，以及一个「移进去」的目标目录（f2）。
// f2 是新加的第二根目录：移动的目标不该是文件当前所在的那根，否则「目录列变了」这件事
// 在断言里无法与「没变」区分。加目录不影响既有断言（它们只认「设计」存在）。
const FILE2 = { ...FILE, id: "e2", folder_id: "f1", name: "交互稿.png",
  blob: { ...FILE.blob, id: "b2", original_name: "交互稿.png" } };
const FOLDERS = [
  { id: "f1", parent_id: null, name: "设计", sort: 0, status: "normal", file_count: 2, children: [] },
  { id: "f2", parent_id: null, name: "归档", sort: 1, status: "normal", file_count: 0, children: [] },
];

const calls: { url: string; method: string; body: unknown }[] = [];

/** 列表桩：正常视图与回收站各给一份行（`recycled=true` 在请求里，桩照抄后端这条轴）。 */
let normalItems: unknown[] = [FILE];
let recycledItems: unknown[] = [];
/** PATCH 这些文件时回 409「同目录下文件重名」（后端 file_update 的重名分支原话）。 */
let patchConflict: string[] = [];
/** D639 ⑥：版本历史与用例引用的桩数据（用例里按需改）。 */
let versionsItems: unknown[] = [];
let relevanceItems: unknown[] = [];

// D222：文件页工具栏要的 /filter-meta（形状与后端 filter_registry 一致）。
// supported_view_types 必须含 file，否则工具栏按「本页不支持」画——
// 那会把「桩没 mock 到」演成「功能不存在」。
const FILE_META = {
  view_type: "file",
  fields: [
    { field: "name", label: "文件名", kind: "text",
      ops: ["CONTAINS", "EQUALS", "IN", "NOT_CONTAINS", "NOT_EQUALS", "NOT_IN"] },
    { field: "size", label: "文件大小", kind: "number",
      ops: ["EQUALS", "GT", "GTE", "LT", "LTE", "NOT_EQUALS"] },
  ],
  supported_view_types: ["file"],
  view_label: "文件库",
  operators: [], labels: {}, kinds: {}, unavailable: {},
};

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

beforeEach(() => {
  calls.length = 0;
  normalItems = [FILE]; recycledItems = []; patchConflict = [];
  versionsItems = []; relevanceItems = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    calls.push({ url, method, body });
    if (url.includes("/filter-meta")) return resp(200, FILE_META);
    if (url.includes("/saved-views")) return resp(200, []);
    if (url.includes("/file-folders/tree")) {
      return resp(200, { tree: FOLDERS, recycled: [] });
    }
    if (/\/files\?/.test(url) && method === "GET") {
      // 回收站轴照抄后端：`recycled=true` 才给回收态行
      const recycled = new URL(url, "http://x").searchParams.get("recycled") === "true";
      const items = recycled ? recycledItems : normalItems;
      return resp(200, { items, next_cursor: null, total: items.length });
    }
    if (url.includes("/files/upload") && method === "POST") return resp(200, FILE);
    // D639 ⑥：版本历史与用例引用的桩。versions/relevanceItems 可在用例里改。
    if (/\/files\/([^?]+)\/versions/.test(url) && method === "GET") {
      return resp(200, { items: versionsItems });
    }
    if (/\/files\/([^?]+)\/relevance/.test(url) && method === "GET") {
      return resp(200, { items: relevanceItems });
    }
    // 单行 PATCH = 移动目录的唯一后端入口（F-23a 批量 = 串行发这几条）
    const patchMatch = /\/files\/([^?]+)$/.exec(url);
    if (patchMatch && method === "PATCH") {
      const id = decodeURIComponent(patchMatch[1]);
      if (patchConflict.includes(id)) {
        return resp(409, { code: "conflict", message: "同目录下文件重名", details: { name: "同名" } });
      }
      const b = (body ?? {}) as { folder_id?: string | null };
      return resp(200, { ...FILE, id, folder_id: b.folder_id ?? null });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
});
afterEach(cleanup);

beforeEach(() => {
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

function renderPage(): void {
  render(<MemoryRouter><FilesPage /></MemoryRouter>);
}

/** 行操作合并为「下载 + ⋯」：编辑/删除要先展开菜单才点得到（2026-12-03 交互规范 §3）。 */
async function openRowMenu(index = 0): Promise<void> {
  fireEvent.click(screen.getAllByTestId("files-row-actions-more")[index]);
  await waitFor(() => expect(screen.getByTestId("files-edit")).toBeTruthy());
}

// ── F-23(a) 批量「移动到目录」的夹具：勾选 → 竖排 ⋮ 批量菜单 → 弹窗 ──────────────
/** 勾选表体第 1..n 行（antd 的 checkbox 在勾选列里，testid 不给它，按 DOM 顺序取）。 */
async function checkRows(n: number): Promise<void> {
  await waitFor(() => expect(document.querySelectorAll(".ant-table-tbody input[type=checkbox]").length)
    .toBeGreaterThanOrEqual(n));
  const boxes = Array.from(document.querySelectorAll(".ant-table-tbody input[type=checkbox]")) as HTMLInputElement[];
  for (let i = 0; i < n; i++) fireEvent.click(boxes[i]);
}

/** 展开表头勾选列右侧那枚竖排 ⋮（批量入口），返回批量分组标题是否出现。 */
async function openBatchMenu(): Promise<void> {
  await waitFor(() => expect(document.querySelector('[data-testid="batch-menu-trigger"]')).not.toBeNull());
  fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
  await waitFor(() => expect(screen.getByTestId("file-batch-bar")).toBeTruthy());
}

/** rc-select 的选项在 body 末尾浮层里；同页可能残留上一个已关的浮层，取最后一个。 */
function clickFolderOption(label: string): void {
  const dds = Array.from(document.querySelectorAll(
    ".ant-select-dropdown:not(.ant-select-dropdown-hidden)"));
  const dd = dds[dds.length - 1] as HTMLElement;
  const el = Array.from(dd.querySelectorAll(".ant-select-item-option-content"))
    .find((n) => n.textContent === label) as HTMLElement;
  fireEvent.click(el);
}

async function pickFolder(label: string): Promise<void> {
  const sel = await screen.findByTestId("file-batch-move-target");
  fireEvent.mouseDown(sel.querySelector(".ant-select-selector")!);
  await waitFor(() => {
    const dds = Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden)"));
    const dd = dds[dds.length - 1] as HTMLElement;
    expect(dd?.querySelectorAll(".ant-select-item-option-content").length).toBeGreaterThan(0);
  });
  clickFolderOption(label);
  await waitFor(() => expect((screen.getByTestId("file-batch-move-ok") as HTMLButtonElement).disabled).toBe(false));
}

/** 弹窗确定键：okButtonProps 的 testid 落在 antd 的 footer 主按钮上。 */
function moveOk(): HTMLButtonElement {
  return screen.getByTestId("file-batch-move-ok") as HTMLButtonElement;
}

const patchCalls = () => calls.filter((c) => c.method === "PATCH" && /\/files\//.test(c.url));

describe("文件管理 F-23(a) 批量移动到目录", () => {
  beforeEach(() => {
    normalItems = [FILE, FILE2];
  });

  it("有 file:file:update → 批量菜单里有「移动到」；无该位 → 整项不渲染（不是置灰）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    await checkRows(1);
    await openBatchMenu();
    expect(screen.getByTestId("file-batch-move")).toBeTruthy();

    // 反向格：READONLY 只有 *:read。口径是「无权限的入口不渲染」，所以判据是
    // queryByTestId(...) === null —— 断言 disabled 会把「画出来点不动」当成合规。
    cleanup();
    calls.length = 0;
    useAuth.setState({ project: READONLY });
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    await checkRows(1);
    await openBatchMenu();
    expect(screen.queryByTestId("file-batch-move")).toBeNull();
    // 这一格仍然给得出批量动作（导出所选），说明「移动到」不在是因为权限位、不是因为整组没了
    expect(screen.getByTestId("file-batch-export")).toBeTruthy();
  });

  it("回收站视图里没有「移动到」：回收态的文件先恢复才谈得上位置", async () => {
    recycledItems = [{ ...FILE, recycled: true }];
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    // PROJECT 有 file:folder:delete → 左树画回收站切换（无该位时才是工具栏的 file-recycled）
    await waitFor(() => expect(screen.getByTestId("module-recycled-toggle")).toBeTruthy());
    fireEvent.click(screen.getByTestId("module-recycled-toggle"));
    // 回收站视图成立：这一页发出了 recycled=true 的列表请求
    await waitFor(() => expect(calls.some((c) => /\/files\?/.test(c.url) && c.url.includes("recycled=true")))
      .toBe(true));
    await checkRows(1);
    await openBatchMenu();
    // 这批动作只有「批量彻底删除」；「移动到」整项不在 DOM —— 回收态的文件先恢复才谈得上位置
    expect(screen.getByTestId("file-batch-purge")).toBeTruthy();
    expect(screen.queryByTestId("file-batch-move")).toBeNull();
    expect(screen.queryByTestId("file-batch-recycle")).toBeNull();
  });

  it("勾两条 → 选目录 → 确认：两条 PATCH 带同一个 folder_id 与 folder_set，成功后清空勾选并重取", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    await checkRows(2);
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("file-batch-move"));

    // 确认文案要说清会动几条，且条数与实际发出去的一致
    expect((await screen.findByTestId("file-batch-move-count")).textContent).toContain("将移动 2 个文件");
    // 没选目录之前确认键不给按（「还没选」与「选到未分类」是两种状态，见 files.tsx 的 targetFolder）
    expect(moveOk().disabled).toBe(true);
    // 目录候选复用本页那份目录树（flattenFolders）+ 一条「未分类」
    const selEl = await screen.findByTestId("file-batch-move-target");
    fireEvent.mouseDown(selEl.querySelector(".ant-select-selector")!);
    await waitFor(() => expect(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content").length).toBe(3));
    clickFolderOption("归档");
    await waitFor(() => expect(moveOk().disabled).toBe(false));
    const listReqsBefore = calls.filter((c) => c.method === "GET" && /\/files\?/.test(c.url)).length;
    fireEvent.click(moveOk());

    await waitFor(() => expect(patchCalls().length).toBe(2));
    expect(patchCalls().map((c) => (c.body as { folder_id?: string }).folder_id))
      .toEqual([FOLDERS[1].id, FOLDERS[1].id]);
    for (const c of patchCalls()) {
      expect(c.body).toMatchObject({ project_id: "p1", folder_set: true });
    }
    // 成功后清空勾选 + 重取（列表与目录树都动了，两处都得重取）
    await waitFor(() => expect(calls.filter((c) => c.method === "GET" && /\/files\?/.test(c.url)).length)
      .toBeGreaterThan(listReqsBefore));
    await waitFor(() => expect(calls.filter((c) => c.url.includes("/file-folders/tree")).length)
      .toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(Array.from(
      document.querySelectorAll(".ant-table-tbody input[type=checkbox]") as NodeListOf<HTMLInputElement>)
      .every((b) => !b.checked)).toBe(true));
    expect(document.querySelector('[data-testid="batch-menu-trigger"]')).toBeNull();
  });

  it("移到「未分类」发的是 folder_id: null + folder_set: true（后端据此把 folder_id 写成 NULL）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    await checkRows(1);
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("file-batch-move"));
    await pickFolder("未分类");
    fireEvent.click(moveOk());
    await waitFor(() => expect(patchCalls().length).toBe(1));
    const body = patchCalls()[0].body as Record<string, unknown>;
    // 「键在、值为 null」是这条语义的全部：漏了键 = 后端不动目录，用户以为搬完了
    expect(body).toMatchObject({ project_id: "p1", folder_set: true });
    expect("folder_id" in body).toBe(true);
    expect(body.folder_id).toBeNull();
  });

  it("部分成功：第一条 409 → 播「成功 1 条，失败 1 条」，不许播成「已移动 2 条」", async () => {
    patchConflict = [FILE.id];
    const warnSpy = vi.spyOn(message, "warning").mockImplementation(() => ({}) as never);
    const okSpy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    try {
      renderPage();
      await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
      await checkRows(2);
      await openBatchMenu();
      fireEvent.click(screen.getByTestId("file-batch-move"));
      await pickFolder("归档");
      fireEvent.click(moveOk());
      await waitFor(() => expect(warnSpy.mock.calls.length).toBeGreaterThan(0));
      const said = warnSpy.mock.calls.map((c) => String(c[0])).join("|");
      expect(said).toContain("成功 1 条，失败 1 条");
      // 第一条失败为什么必须原话上桌（shared/batchRun.ts 的口径）
      expect(said).toContain("同目录下文件重名");
      // 不许把部分成功播成整批成功
      expect(okSpy.mock.calls.map((c) => String(c[0])).join("|")).toBe("");
    } finally {
      warnSpy.mockRestore(); okSpy.mockRestore();
    }
  });

  it("全部成功时播报带上目标目录名：文件不会在新目录之外凭空消失", async () => {
    const okSpy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    try {
      renderPage();
      await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
      await checkRows(1);
      await openBatchMenu();
      fireEvent.click(screen.getByTestId("file-batch-move"));
      await pickFolder("归档");
      fireEvent.click(moveOk());
      await waitFor(() => expect(okSpy.mock.calls.length).toBeGreaterThan(0));
      const said = okSpy.mock.calls.map((c) => String(c[0])).join("|");
      expect(said).toContain("已移动到「归档」");
      expect(said).toContain("1 条");
    } finally { okSpy.mockRestore(); }
  });
});

describe("文件管理", () => {
  it("D924：左树第一行是「我的文件」，点一下带 mine=true 重取，再点取消；树根叫「所有文件」", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    expect(screen.getByTestId("module-all").textContent).toBe("所有文件");
    const mineBtn = screen.getByTestId("file-tree-mine");
    expect(mineBtn.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByTestId("file-mine")).toBeNull();
    fireEvent.click(mineBtn);
    await waitFor(() => expect(calls.some((c) => c.url.includes("mine=true"))).toBe(true));
    expect(screen.getByTestId("file-tree-mine").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("file-tree-mine"));
    await waitFor(() => expect(screen.getByTestId("file-tree-mine").getAttribute("aria-pressed")).toBe("false"));
  });

  it("渲染目录树与文件行", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    expect(screen.getAllByText("设计").length).toBeGreaterThan(0);
    // D728：「大小」列已按 MS 10 列口径撤掉（大小仍在详情抽屉/版本历史），
    // 首屏改看「文件路径」这一列：无独立 path 字段时按「目录名/文件名」派生。
    expect(screen.getByText("设计/设计稿.png")).toBeTruthy();
    expect(screen.getByTestId("file-upload")).toBeTruthy();
  });

  it("上传：multipart 到 /files/upload 后重拉列表", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    const input = screen.getByTestId("file-input");
    fireEvent.change(input, { target: { files: [new File(["hello"], "a.txt", { type: "text/plain" })] } });
    await waitFor(() => expect(calls.some((c) => c.url.includes("/files/upload"))).toBe(true));
  });

  it("READONLY：上传钮不在，目录树不可管理", async () => {
    useAuth.setState({ project: READONLY });
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    expect(screen.queryByTestId("file-upload")).toBeNull();
    expect(screen.queryByTestId("module-add-root")).toBeNull();
  });

  it("D337 有改名权限、没有上传权限：上传钮不在", async () => {
    // 后端 `upload_file` 要的是 `file:file:create`（不是 update）。前端这一端若把门写成
    // update 或 read，这一格就会亮钮——按了必 403，正是 D337 在 `file:file:create`
    // 上抓到的「两头中间那一环」形状。
    useAuth.setState({ project: UPDATER });
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    expect(screen.queryByTestId("file-upload")).toBeNull();
  });

  it("D337 只有上传权限：上传钮在", async () => {
    // 反向哨：门写成 read/update 时这一格会消失，所以这条断言钉住「create 单独就够」。
    useAuth.setState({ project: CREATOR });
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    expect(screen.getByTestId("file-upload")).toBeTruthy();
  });

  it("行操作对位 MS：详情/下载/删除是常驻圆形图标，编辑/版本历史/用例引用收在 ⋯ 里", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    expect(screen.getByTestId("files-detail")).toBeTruthy();
    expect(screen.getByTestId("files-download")).toBeTruthy();
    expect(screen.getByTestId("files-delete")).toBeTruthy();
    // 菜单未展开时次要动作不在 DOM 里——编辑/只读抽屉入口仍收在 ⋯。
    expect(screen.queryByTestId("files-edit")).toBeNull();
    expect(screen.queryByTestId("files-versions")).toBeNull();
    await openRowMenu();
    fireEvent.click(screen.getByTestId("files-edit"));
    expect(await screen.findByTestId("file-save")).toBeTruthy();
  });

  it("READONLY：行操作有详情/下载 + ⋯（版本历史/用例引用是只读入口），但无编辑/删除/上传新版本", async () => {
    useAuth.setState({ project: READONLY });
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    expect(screen.getByTestId("files-detail")).toBeTruthy();
    expect(screen.getByTestId("files-download")).toBeTruthy();
    // D639：版本历史/用例引用是只读入口，READONLY 也看得见（⋯ 菜单因此存在）；
    // 但写入口（编辑/删除/上传新版本）一枚都不渲染。
    expect(screen.getByTestId("files-row-actions-more")).toBeTruthy();
    fireEvent.click(screen.getByTestId("files-row-actions-more"));
    expect(await screen.findByTestId("files-versions")).toBeTruthy();
    expect(screen.queryByTestId("files-edit")).toBeNull();
    expect(screen.queryByTestId("files-delete")).toBeNull();
    expect(screen.queryByTestId("files-upload-version")).toBeNull();
  });
});

// ── D222：文件管理页的 D47-a 三件套 ────────────────────────────────────────────
describe("文件管理 D222 高级搜索与列设置", () => {
  const lastListUrl = (): string => [...calls].reverse()
    .find((c) => c.method === "GET" && /\/files\?/.test(c.url))!.url;
  const listQuery = (): URLSearchParams => new URL(lastListUrl(), "http://x").searchParams;

  it("空条件不拼 filter；应用「文件名包含 设计」后下一次列表请求带条件 JSON", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    // 空条件整个参数不上线（不是 filter=）
    expect(listQuery().has("filter")).toBe(false);
    fireEvent.click(await screen.findByTestId("lt-search"));
    const panel = await screen.findByTestId("lt-panel");
    fireEvent.click(within(panel).getByTestId("lt-add-cond"));
    const cond = await within(panel).findByTestId("lt-cond-row");
    fireEvent.change(within(cond).getByTestId("lt-val-text"), { target: { value: "设计" } });
    fireEvent.click(within(panel).getByTestId("lt-apply"));
    await waitFor(() => expect(listQuery().get("filter")).toBeTruthy());
    // 字段名来自后端 meta 的第一项（name），前端不自列字段
    expect(JSON.parse(listQuery().get("filter")!)).toEqual({
      search_mode: "AND",
      conditions: [{ field: "name", operator: "CONTAINS", value: "设计" }],
    });
  });

  it("列设置勾上/勾掉「标签」只影响那一列（默认收起）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    const thead = (): string => document.querySelector(".ant-table-thead")?.textContent ?? "";
    // D728：按 MS 10 列口径，首屏默认收起描述/标签/创建人/更新人/创建时间五列。
    expect(thead()).not.toContain("标签");
    expect(thead()).toContain("文件路径");
    expect(thead()).not.toContain("创建时间");
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    expect(labels).toEqual(["文件名", "文件类型", "文件路径", "描述", "标签", "创建人", "更新人", "创建时间", "更新时间"]);
    const tags = boxes[labels.indexOf("标签")];
    expect(tags.checked).toBe(false);
    fireEvent.click(tags);
    await waitFor(() => expect(thead()).toContain("标签"));
    expect(thead()).toContain("文件路径");
    fireEvent.click(tags);
    await waitFor(() => expect(thead()).not.toContain("标签"));
    expect(thead()).toContain("文件路径");
  });
});

// ── D639 ⑥：版本历史 + 用例反向引用（列宽预算顶格，两个入口都走抽屉）──────────────
describe("文件版本历史与用例引用（D639）", () => {
  it("版本历史抽屉：拉 /versions 并画出版本行（最新带标）", async () => {
    versionsItems = [
      { id: "e1v2", version: 2, is_latest: true, name: "设计稿.png", size: 3000,
        mime: "image/png", created_by: "u1", created_by_name: "张三", created_at: "2026-11-24T10:00:00+08:00" },
      { id: "e1v1", version: 1, is_latest: false, name: "设计稿.png", size: 2048,
        mime: "image/png", created_by: "u1", created_by_name: "张三", created_at: "2026-11-23T10:00:00+08:00" },
    ];
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    fireEvent.click(screen.getAllByTestId("files-row-actions-more")[0]);
    fireEvent.click(await screen.findByTestId("files-versions"));
    const drawer = await screen.findByTestId("file-version-drawer");
    await waitFor(() => expect(within(drawer).queryAllByTestId(/^file-version-\d+$/).length).toBe(2));
    expect(within(drawer).getByTestId("file-version-2").textContent).toContain("最新");
    expect(calls.some((c) => c.method === "GET" && /\/files\/e1\/versions/.test(c.url))).toBe(true);
  });

  it("用例引用抽屉：拉 /relevance 并画出用例行，点行跳功能用例详情", async () => {
    relevanceItems = [
      { link_id: "l1", case_id: "c1", case_num: 100001, case_name: "登录用例",
        case_status: "normal", file_version: 1 },
    ];
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    fireEvent.click(screen.getAllByTestId("files-row-actions-more")[0]);
    fireEvent.click(await screen.findByTestId("files-relevance"));
    const drawer = await screen.findByTestId("file-relevance-drawer");
    const row = await within(drawer).findByTestId("file-relevance-c1");
    expect(row.textContent).toContain("登录用例");
    expect(row.textContent).toContain("#100001");
    expect(calls.some((c) => c.method === "GET" && /\/files\/e1\/relevance/.test(c.url))).toBe(true);
  });

  it("READONLY：版本历史/用例引用仍可见（只读），但没有「上传新版本」", async () => {
    useAuth.setState({ project: READONLY });
    renderPage();
    await waitFor(() => expect(screen.getByText("设计稿.png")).toBeTruthy());
    fireEvent.click(screen.getAllByTestId("files-row-actions-more")[0]);
    expect(await screen.findByTestId("files-versions")).toBeTruthy();
    expect(screen.getByTestId("files-relevance")).toBeTruthy();
    expect(screen.queryByTestId("files-upload-version")).toBeNull();
  });
});
