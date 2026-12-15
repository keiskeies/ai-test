// D679 UI 用例导出 / 导入的请求体与回执契约。这一刀接的是后端早已落地而界面零把手的
// 三个端点（POST /ui-case-export、/ui-case-import-preview、/ui-case-import-commit），
// 所以测试要钉的正是「界面真的按后端契约说话」：
//   · 导出勾选腿恒带 case_ids，顶栏那枚全量腿**整键不发**（空数组 = 「勾了 0 条」，
//     与「没勾 = 全量」是两件事，见 ui.ts 的 exportCases 注释）。
//   · 条数只认回执里的 exported / imported（服务端数出来的），不许拿本地行数冒充结论。
//   · 预览与提交发的是**同一份入参**（后端 UiCaseImportIn 的裁定：同一请求发两次），
//     这条只能靠比对两次的 body 钉住 —— 两份形状分叉是这段最容易坏又最难看见的坏法。
//   · 预览里读到非法条目时提交按钮不许按：后端整批拒绝、一条都不写。
//   · 导入是写：预览与提交两位都是 ui:case:create（后端刻意不走 :read），
//     所以只读成员只看得到导出，看不到导入。
// 手法照抄 uiCases.d678.test.tsx（fetch 层全 mock + useAuth.setState + message spy）。
import { beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider, Modal, message } from "antd";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import UiCasesPage from "./uiCases";
import { useAuth } from "../auth/store";
import type { UiCaseListRow } from "../api/ui";

type Row = UiCaseListRow;

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
// 只有读位：导出在后端是零写库的读动作（ui_case_export 的 ctx.require = ui:case:read），
// 而导入两位都是 create —— 这一档就是「只导得动、导不动」的分界。
const READONLY_PROJECT = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };

function uiCase(id: string, over: Partial<Row> = {}): Row {
  return { id, project_id: "p1", module_id: null, name: "登录冒烟" + id, priority: "P1",
    enabled: true, owner_id: null, project_public: true, status: "normal", step_count: 0,
    last_run_at: null, last_run_status: null, updated_by: null,
    created_at: null, updated_at: null, issues: [], ...over };
}

const TREE = [{ id: "m1", parent_id: null, name: "登录模块", sort: 0,
  status: "normal", case_count: 1, children: [] }];

type Stub = {
  /** 导出回执（默认 2 条、无说明）。 */
  exportOut?: { cases: unknown[]; exported: number; notes: string[] };
  exportStatus?: number;
  /** 预览回执（默认 1 条新增、全合法）。 */
  previewOut?: { new_count: number; conflict_count: number; invalid_count: number;
    items: Record<string, unknown>[]; notes: string[] };
  commitOut?: { imported: number; case_ids: string[]; names: string[]; renamed: unknown[];
    cleared_modules: string[]; cleared_suites: string[]; cleared_envs: string[]; notes: string[] };
  /** 提交改回此状态码（422 = 有非法条目整批不写）。 */
  commitStatus?: number;
};

let calls: { url: string; body: Record<string, unknown> }[] = [];

const itemOf = (over: Record<string, unknown> = {}) => ({
  index: 0, name: "登录冒烟c1", target_name: "登录冒烟c1", exists: false, exists_recycled: false,
  invalid: false, issues: [], warnings: [], module_cleared: false, suite_cleared: false,
  env_cleared: false, unknown_element_ids: [], ...over,
});

function mockBackend(rows: Row[], opts: Stub = {}) {
  calls = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const resp = (json: unknown, status = 200) => ({ ok: status < 400, status,
      json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    if (url.includes("/ui-modules?")) return resp({ tree: TREE, recycled: [] });
    if (url.includes("/ui-suites?")) return resp({ items: [], recycled: [] });
    if (url.includes("/filter-meta")) {
      return resp({ view_type: "ui_case", fields: [], supported_view_types: ["ui_case"], unavailable: {} });
    }
    if (url.includes("/saved-views")) return resp([]);
    if (url.includes("/projects/") && url.includes("/members")) return resp({ items: [], next_cursor: null });
    if (method === "POST" && url.includes("/ui-case-export")) {
      calls.push({ url, body });
      if (opts.exportStatus) {
        return resp({ code: "forbidden", message: "没有读取权限", details: null }, opts.exportStatus);
      }
      return resp(opts.exportOut ?? { cases: [{ name: "a" }, { name: "b" }], exported: 2, notes: [] });
    }
    if (method === "POST" && url.includes("/ui-case-import-preview")) {
      calls.push({ url, body });
      return resp(opts.previewOut ?? { new_count: 1, conflict_count: 0, invalid_count: 0,
        items: [itemOf()], notes: [] });
    }
    if (method === "POST" && url.includes("/ui-case-import-commit")) {
      calls.push({ url, body });
      if (opts.commitStatus) {
        return resp({ code: "validation_failed", message: "导入取消：1 条用例未通过校验，未写入任何一条",
          details: { items: [{ index: 0, name: "登录冒烟c1", issues: [{ code: "empty_steps" }] }] } },
        opts.commitStatus);
      }
      return resp(opts.commitOut ?? { imported: 1, case_ids: ["n1"], names: ["登录冒烟c1"],
        renamed: [], cleared_modules: [], cleared_suites: [], cleared_envs: [], notes: [] }, 201);
    }
    if (method === "POST" && url.includes("/ui-cases/")) { calls.push({ url, body }); return resp({ ok: true }); }
    if (method === "PATCH" && url.includes("/ui-cases/")) { calls.push({ url, body }); return resp(uiCase("c1")); }
    if (url.includes("/ui-cases?")) {
      const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      const pool = q.get("recycled") === "true" ? [] : rows;
      return resp({ items: pool, next_cursor: null, total: pool.length });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

const bodyOf = (frag: string) => {
  const hit = calls.find((c) => c.url.includes(frag));
  if (!hit) throw new Error("没有发出过 " + frag + "；实发：" + calls.map((c) => c.url).join(" , "));
  return hit.body;
};
const saw = (frag: string) => calls.some((c) => c.url.includes(frag));

function renderPage(): void {
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <MemoryRouter><UiCasesPage /></MemoryRouter>
    </ConfigProvider>,
  );
}

/** 顶栏那枚 ⋯（导入 / 全量导出）。 */
async function openMore(): Promise<void> {
  fireEvent.click(await screen.findByTestId("ui-case-more"));
  await waitFor(() => expect(document.querySelector(".ant-dropdown:not(.ant-dropdown-hidden)")).toBeTruthy());
}

/** 表头行首的竖排 ⋮（批量入口）。 */
async function openBatchMenu(): Promise<void> {
  await waitFor(() => expect(screen.getAllByTestId("batch-menu-trigger").length).toBeGreaterThan(0));
  fireEvent.click(screen.getAllByTestId("batch-menu-trigger")[0]);
  await screen.findByTestId("ui-case-batch-bar");
}
function boxes(): HTMLElement[] {
  return Array.from(document.querySelectorAll('.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
}

/** 往选文件把手灌一份文本文件。 */
function pickFile(text: string, filename = "用例.json"): void {
  fireEvent.change(screen.getByTestId("ui-case-import-file-input"),
    { target: { files: [new File([text], filename, { type: "application/json" })] } });
}

const EXPORT_FILE = JSON.stringify({ cases: [{ name: "登录冒烟c1", priority: "P1",
  enabled: true, steps: [{ action: "click", target: "e1" }] }] });

let okSpy: MockInstance<typeof message.success>;
let warnSpy: MockInstance<typeof message.warning>;
let errSpy: MockInstance<typeof message.error>;

beforeEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  document.querySelectorAll(".ant-dropdown").forEach((n) => n.remove());
  message.destroy();
  document.querySelectorAll(".ant-message").forEach((n) => n.remove());
  localStorage.clear();
  vi.restoreAllMocks();
  okSpy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
  warnSpy = vi.spyOn(message, "warning").mockImplementation(() => ({}) as never);
  errSpy = vi.spyOn(message, "error").mockImplementation(() => ({}) as never);
  // jsdom 没有 createObjectURL / revokeObjectURL：downloadBlob 的两步都得桩掉（api.test.tsx 同法），
  // createObjectURL 的入参就是「下载真的落地」的唯一证明点。
  (URL as { createObjectURL: unknown }).createObjectURL = vi.fn(() => "blob:fake");
  (URL as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

const okTexts = (): string[] => okSpy.mock.calls.map((c) => String(c[0]));
const warnTexts = (): string[] => warnSpy.mock.calls.map((c) => String(c[0]));
const errTexts = (): string[] => errSpy.mock.calls.map((c) => String(c[0]));

describe("D679 导出的两个入口", () => {
  it("顶栏全量导出：POST /ui-case-export **整键不发 case_ids**，条数读回执 exported", async () => {
    mockBackend([uiCase("c1"), uiCase("c2")], { exportOut: { cases: [], exported: 7, notes: [] } });
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    await openMore();
    expect((await screen.findByTestId("ui-case-export")).textContent).toBe("全量导出（不受筛选影响）");
    fireEvent.click(screen.getByTestId("ui-case-export"));
    await waitFor(() => expect(saw("/ui-case-export")).toBe(true));
    const b = bodyOf("/ui-case-export");
    expect(b.project_id).toBe("p1");
    // 「没勾 = 全量」这一腿必须整键不发：发空数组会被后端读成「勾了 0 条」
    expect(b).not.toHaveProperty("case_ids");
    // 后端桩回 exported=7 而屏上只有 2 行 → 提示必须说 7。拿 rows.length 冒充会立刻红。
    await waitFor(() => expect(okTexts().some((t) => t.includes("已导出 7 条"))).toBe(true));
    // 落触达：downloadBlob 把 blob 交给 createObjectURL
    expect((URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(0);
  });

  it("批量菜单的「导出选中」：恒带勾中的 case_ids", async () => {
    mockBackend([uiCase("c1"), uiCase("c2")]);
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    fireEvent.click(boxes()[0]);
    await openBatchMenu();
    expect(screen.getByTestId("ui-case-batch-export").textContent).toBe("导出选中");
    fireEvent.click(screen.getByTestId("ui-case-batch-export"));
    await waitFor(() => expect(saw("/ui-case-export")).toBe(true));
    expect(bodyOf("/ui-case-export").case_ids).toEqual(["c1"]);
  });

  it("notes 非空 → 走 warning 并报名数，不把带说明的导出说成一次干净导出", async () => {
    mockBackend([uiCase("c1")], { exportOut: { cases: [{ name: "a" }], exported: 1,
      notes: ["有 1 条引用的元素本项目不存在"] } });
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    await openMore();
    fireEvent.click(await screen.findByTestId("ui-case-export"));
    await waitFor(() => expect(warnTexts().some((t) => t.includes("另有 1 条说明"))).toBe(true));
    expect(okTexts().join(" ")).not.toContain("已导出");
  });

  it("只读成员：只看得到「全量导出」，看不到「导入」（导入两位都是 create 位）", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend([uiCase("c1")]);
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    await openMore();
    expect(await screen.findByTestId("ui-case-export")).toBeTruthy();
    expect(screen.queryByTestId("ui-case-import")).toBeNull();
  });
});

describe("D679 导入的两步（预览只读摊开 → 提交才落库）", () => {
  it("选文件即打预览：POST preview 带 project_id + cases，预览表逐条报判定", async () => {
    mockBackend([uiCase("c1")]);
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    await openMore();
    fireEvent.click(await screen.findByTestId("ui-case-import"));
    await screen.findByTestId("ui-case-import-file-input");
    pickFile(EXPORT_FILE);
    await waitFor(() => expect(saw("/ui-case-import-preview")).toBe(true));
    const b = bodyOf("/ui-case-import-preview");
    expect(b.project_id).toBe("p1");
    expect(Array.isArray(b.cases)).toBe(true);
    expect((b.cases as Record<string, unknown>[])[0].name).toBe("登录冒烟c1");
    // 「按文件里写的落」= 两个覆盖键都不发（发了就是把每条的归属改掉）。
    // 声明位同样必须缺席：补了 module_set/suite_set 之后，「只发声明位、不发 id」
    // 等于替用户选了「未分类」——默认档多一个泄漏键就变成默认帮你清归属。
    expect(b).not.toHaveProperty("module_id");
    expect(b).not.toHaveProperty("suite_id");
    expect(b).not.toHaveProperty("module_set");
    expect(b).not.toHaveProperty("suite_set");
    // 预览真的摊开了：数出来的那一条 + 它的判定，不是只有一句「已解析」
    expect(await screen.findByText(/新增 1/)).toBeTruthy();
    expect((await screen.findByTestId("ui-case-import-verdict-0")).textContent).toContain("新增");
  });

  it("提交发的是与预览**同一份入参**；回执读 imported", async () => {
    mockBackend([uiCase("c1")]);
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    await openMore();
    fireEvent.click(await screen.findByTestId("ui-case-import"));
    pickFile(EXPORT_FILE);
    await waitFor(() => expect(saw("/ui-case-import-preview")).toBe(true));
    fireEvent.click(await screen.findByTestId("ui-case-import-ok"));
    await waitFor(() => expect(saw("/ui-case-import-commit")).toBe(true));
    expect(bodyOf("/ui-case-import-commit")).toEqual(bodyOf("/ui-case-import-preview"));
    await waitFor(() => expect(okTexts().some((t) => t.includes("已导入 1 条"))).toBe(true));
    // 干净的导入不许染成黄色警告：后端 notes 末尾恒有一句「生成了新的用例 id」，
    // 拿 notes 非空当「有代价」的信号会让每次导入都喊一句狼。
    expect(warnTexts().join(" ")).toBe("");
  });

  it("整批落到指定模块 → 预览与提交都带 module_id，且哨兵不上线（未分类发 null）", async () => {
    mockBackend([uiCase("c1")]);
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    await openMore();
    fireEvent.click(await screen.findByTestId("ui-case-import"));
    pickFile(EXPORT_FILE);
    await waitFor(() => expect(saw("/ui-case-import-preview")).toBe(true));
    // 换落点必须**重打一次预览**：模块换了，「会不会被清空」的判定跟着变
    const sel = await screen.findByTestId("ui-case-import-module");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
    const contents = ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content";
    await waitFor(() => expect(Array.from(document.querySelectorAll(contents))
      .some((n) => (n.textContent ?? "") === "未分类")).toBe(true));
    fireEvent.click(Array.from(document.querySelectorAll(contents))
      .find((n) => (n.textContent ?? "") === "未分类") as Element);
    await waitFor(() => expect(calls.filter((c) => c.url.includes("/ui-case-import-preview")).length)
      .toBe(2));
    const prev = calls.filter((c) => c.url.includes("/ui-case-import-preview")).at(-1)!.body;
    expect(prev.module_id).toBeNull();
    // 只断言「null 发出去了」当年是**绿的**，而功能是坏的 —— 因为后端读的是声明位，
    // 不是 null 本身（`module_id=null` 的默认含义是「不发 = 按文件里写的落」）。
    // 所以这一档真正的契约是「null **且** module_set=true」，少一个键都到不了未分类。
    expect(prev.module_set).toBe(true);
    expect(JSON.stringify(prev)).not.toContain("__unfiled__");
    // 没动套件轴就不许带出套件的覆盖键（两轴各判各的）。
    expect(prev).not.toHaveProperty("suite_id");
    expect(prev).not.toHaveProperty("suite_set");
    fireEvent.click(await screen.findByTestId("ui-case-import-ok"));
    await waitFor(() => expect(saw("/ui-case-import-commit")).toBe(true));
    expect(bodyOf("/ui-case-import-commit")).toEqual(prev);
  });

  it("套件落点也有「未编组」：发 suite_set=true + null，且不带出模块轴", async () => {
    // 这一档曾被摘掉，理由是「后端分不出 null 与不发键」。后端补了 suite_set 之后
    // 那句前提不再成立，砍选项就成了白少一档 —— 这条钉住它别再被摘回去。
    mockBackend([uiCase("c1")]);
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    await openMore();
    fireEvent.click(await screen.findByTestId("ui-case-import"));
    pickFile(EXPORT_FILE);
    await waitFor(() => expect(saw("/ui-case-import-preview")).toBe(true));
    const sel = await screen.findByTestId("ui-case-import-suite");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
    const contents = ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content";
    await waitFor(() => expect(Array.from(document.querySelectorAll(contents))
      .some((n) => (n.textContent ?? "") === "未编组")).toBe(true));
    fireEvent.click(Array.from(document.querySelectorAll(contents))
      .find((n) => (n.textContent ?? "") === "未编组") as Element);
    await waitFor(() => expect(calls.filter((c) => c.url.includes("/ui-case-import-preview")).length)
      .toBe(2));
    const prev = calls.filter((c) => c.url.includes("/ui-case-import-preview")).at(-1)!.body;
    expect(prev.suite_id).toBeNull();
    expect(prev.suite_set).toBe(true);
    expect(JSON.stringify(prev)).not.toContain("__unfiled__");
    expect(prev).not.toHaveProperty("module_id");
    expect(prev).not.toHaveProperty("module_set");
  });

  it("预览读到非法条目：提交按钮按下没反应，一条都不写", async () => {
    mockBackend([uiCase("c1")], { previewOut: { new_count: 0, conflict_count: 0, invalid_count: 1,
      items: [itemOf({ invalid: true, target_name: "登录冒烟c1" })],
      notes: ["有 1 条未通过校验"] } });
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    await openMore();
    fireEvent.click(await screen.findByTestId("ui-case-import"));
    pickFile(EXPORT_FILE);
    await waitFor(() => expect(saw("/ui-case-import-preview")).toBe(true));
    expect((await screen.findByTestId("ui-case-import-invalid")).textContent).toContain("整批不会写入");
    const ok = await screen.findByTestId("ui-case-import-ok");
    expect((ok as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(ok);
    await new Promise((r) => setTimeout(r, 100));
    expect(saw("/ui-case-import-commit")).toBe(false);
  });

  it("文件不是本平台导出的（缺 cases 数组）→ 一句人话，不发预览请求", async () => {
    mockBackend([uiCase("c1")]);
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    await openMore();
    fireEvent.click(await screen.findByTestId("ui-case-import"));
    pickFile(JSON.stringify({ foo: 1 }));
    await new Promise((r) => setTimeout(r, 100));
    expect(saw("/ui-case-import-preview")).toBe(false);
    expect(errTexts().some((t) => t.includes("缺少非空 cases 数组"))).toBe(true);
  });

  it("文件不是合法 JSON → 一句人话，不发预览请求", async () => {
    mockBackend([uiCase("c1")]);
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    await openMore();
    fireEvent.click(await screen.findByTestId("ui-case-import"));
    pickFile("{不是 JSON");
    await new Promise((r) => setTimeout(r, 100));
    expect(saw("/ui-case-import-preview")).toBe(false);
    expect(errTexts().some((t) => t.includes("不是合法 JSON"))).toBe(true);
  });

  it("超过 200 条（后端上限）→ 本地先拦，不白跑一趟必然 422 的往返", async () => {
    mockBackend([uiCase("c1")]);
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    await openMore();
    fireEvent.click(await screen.findByTestId("ui-case-import"));
    pickFile(JSON.stringify({ cases: Array.from({ length: 201 }, (_v, i) => ({ name: "c" + i })) }));
    await new Promise((r) => setTimeout(r, 100));
    expect(saw("/ui-case-import-preview")).toBe(false);
    expect(errTexts().some((t) => t.includes("一次最多导入 200 条"))).toBe(true);
  });

  it("提交 422（整批不写）：说「未写入任何一条」并点名，绝不报成功", async () => {
    mockBackend([uiCase("c1")], { commitStatus: 422 });
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    await openMore();
    fireEvent.click(await screen.findByTestId("ui-case-import"));
    pickFile(EXPORT_FILE);
    await waitFor(() => expect(saw("/ui-case-import-preview")).toBe(true));
    fireEvent.click(await screen.findByTestId("ui-case-import-ok"));
    await waitFor(() => expect(saw("/ui-case-import-commit")).toBe(true));
    await new Promise((r) => setTimeout(r, 100));
    // client 已弹后端原话（这条断言的是页面**没有**再补一句成功）
    expect(okTexts().join(" ")).not.toContain("已导入");
    expect(errTexts().some((t) => t.includes("未写入任何一条"))).toBe(true);
  });

  it("被改写的输入（重名改名 / 清归属）走 warning，不当成一次干净的导入", async () => {
    mockBackend([uiCase("c1")], { commitOut: { imported: 2, case_ids: ["n1", "n2"],
      names: ["登录冒烟c1 (导入)", "登录冒烟c2"], renamed: [{ from: "登录冒烟c1", to: "登录冒烟c1 (导入)" }],
      cleared_modules: ["登录冒烟c1"], cleared_suites: [], cleared_envs: [],
      notes: ["1 条与现有用例重名，已自动改名", "导入生成了新的用例 id"] } });
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    await openMore();
    fireEvent.click(await screen.findByTestId("ui-case-import"));
    pickFile(EXPORT_FILE);
    await waitFor(() => expect(saw("/ui-case-import-preview")).toBe(true));
    fireEvent.click(await screen.findByTestId("ui-case-import-ok"));
    await waitFor(() => expect(saw("/ui-case-import-commit")).toBe(true));
    await waitFor(() => expect(warnTexts().some((t) => t.includes("已导入 2 条"))).toBe(true));
    // 绿色的「已导入」一条都不许有（共享的 FileTextPicker 自己那句「已读入…」是选文件的
    // 回执、与本刀无关，所以这里只按「已导入」这句话收口，不比总数）。
    expect(okTexts().filter((t) => t.includes("已导入")).join(" ")).toBe("");
  });
});
