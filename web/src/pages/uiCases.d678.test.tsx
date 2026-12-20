// D678 UI 用例复制的请求体契约（单条 + 批量）。uiCases.test.tsx 那 55 条钉的是回收站/
// 分页/批量编组，一条都没碰复制 —— 而复制最容易在重构里悄悄坏的正是「点了发什么」：
//   · 名称留空必须**整个不带 name 键**。后端 name 是 min_length=1，多发一个 "" 就是当场 422；
//     而「源名 - 副本」这个名字的裁量权在后端一处（前端再拼一份就是两个名字）。
//   · 落点三态（跟随源 / 未分类 / 指定模块），JSON 里 null 只有一枚，所以「未分类」
//     必须靠 module_set 表达；只发 null 会被后端读成「跟随源」，副本留在原模块，
//     而把前端哨兵 "__unfiled__" 直接发出去会被后端当模块 id 查不到 → 404。
//   · 复制走 **create 位**（后端 ui_case_copy / ui_case_batch_copy 的 ctx.require 就是它），
//     不是 update；无权限的入口不渲染（不是置灰）。
//   · 回收行不给复制：后端 copy 与 get 同一道 status != "normal" 门，回收源回 404。
// 手法逐字照抄 api.test.tsx 的 D670 复制块（fetch 层全 mock + useAuth.setState 注权限 +
// 下拉项只在「当前可见的下拉」里取）。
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

// my_perms 显式给：patternsForProject 优先吃服务端下发的 my_perms（auth/perms.ts），
// 三档角色靠它就能精确造出「有 create 没有 delete」这类组合，不靠内置表兜底。
const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
// 有创建位、没有更新位/删除位：这是「复制挂在 create 上」与「挂在 update 上」唯一能分辨的
// 一格 —— 挂在 update 上时这一档看不见复制按钮（而它按后端契约是做得了的）。
const CREATE_ONLY = { ...PROJECT, my_role: "MEMBER",
  my_perms: ["ui:case:create", "ui:case:read", "ui:module:read"] };
const READONLY_PROJECT = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };

function uiCase(id: string, over: Partial<Row> = {}): Row {
  return { id, project_id: "p1", module_id: null, name: "登录冒烟" + id, priority: "P1",
    enabled: true, owner_id: null, project_public: true, status: "normal", step_count: 0,
    last_run_at: null, last_run_status: null, updated_by: null,
    created_at: null, updated_at: null, issues: [], ...over };
}

// 模块树必须给真节点：候选是 flatten(tree) 出来的，树空着就只能选「未分类」，
// 「指定模块」那条会红在「选项不存在」上，而不是红在它要钉的契约上。
const TREE = [{ id: "m1", parent_id: null, name: "登录模块", sort: 0,
  status: "normal", case_count: 1, children: [] }];

type Fail = { copyStatus?: number; batchCopyStatus?: number };

/** 记录每个 POST/PATCH 的 url + 解析后的 body（按 url 片段查）。 */
let calls: { url: string; body: Record<string, unknown> }[] = [];

function mockBackend(rows: Row[], opts: Fail & { recycled?: Row[] } = {}) {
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
    if (url.includes("/projects/") && url.includes("/members")) {
      return resp({ items: [], next_cursor: null });
    }
    // 单条复制：POST /ui-cases/{id}/copy → UiCaseOut（提示条读 out.name）
    if (method === "POST" && /\/ui-cases\/[^/]+\/copy$/.test(url)) {
      calls.push({ url, body });
      if (opts.copyStatus) {
        return resp({ code: "name_exists", message: "同名用例已存在", details: null }, opts.copyStatus);
      }
      return resp(uiCase("c-new", { name: String(body.name ?? "登录冒烟c1 - 副本") }), 201);
    }
    if (method === "POST" && url.includes("/ui-cases/batch-copy")) {
      calls.push({ url, body });
      if (opts.batchCopyStatus) {
        return resp({ code: "not_found", message: "有用例不存在或已回收", details: null },
          opts.batchCopyStatus);
      }
      const ids = Array.isArray(body.case_ids) ? body.case_ids : [];
      return resp({ copied: ids.length, case_ids: ids.map((i) => "copy-of-" + String(i)) }, 201);
    }
    if (method === "POST" && url.includes("/ui-cases/")) { calls.push({ url, body }); return resp({ ok: true }); }
    if (method === "PATCH" && url.includes("/ui-cases/")) { calls.push({ url, body }); return resp(uiCase("c1")); }
    if (url.includes("/ui-cases?")) {
      const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      const pool = q.get("recycled") === "true" ? opts.recycled ?? [] : rows;
      return resp({ items: pool, next_cursor: null, total: pool.length });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

const bodyOf = (frag: RegExp | string) => {
  const hit = calls.find((c) => (typeof frag === "string" ? c.url.includes(frag) : frag.test(c.url)));
  if (!hit) throw new Error("没有发出过 " + String(frag) + "；实发：" + calls.map((c) => c.url).join(" , "));
  return hit.body;
};

function renderPage(): void {
  // motion:false —— rc-motion 的 leave 动画在 jsdom 里不完成，弹窗关窗观察不到收尾态。
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <MemoryRouter><UiCasesPage /></MemoryRouter>
    </ConfigProvider>,
  );
}

/** 行尾横向 ⋯（本行操作）。expectId 当「菜单真展开了」的同步点，不靠猜动画。 */
async function openRowMenu(expectId: string, index = 0): Promise<void> {
  await waitFor(() => {
    if (screen.queryByTestId(expectId)) return;
    const more = screen.getAllByTestId("ui-case-row-actions-more");
    expect(more.length).toBeGreaterThan(index);
    fireEvent.click(more[index] as HTMLElement);
    expect(screen.getByTestId(expectId)).toBeTruthy();
  });
}

/** 下拉项只在「当前可见的下拉」里取：本页也画「登录模块」（左树），
 *  直接 findByText 会撞 Found multiple（api.test.tsx pickModule 同法）。 */
async function pickOption(testId: string, label: string): Promise<void> {
  const sel = await screen.findByTestId(testId);
  fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
  const contents = ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content";
  await waitFor(() => expect(Array.from(document.querySelectorAll(contents))
    .some((n) => (n.textContent ?? "") === label)).toBe(true));
  fireEvent.click(Array.from(document.querySelectorAll(contents))
    .find((n) => (n.textContent ?? "") === label) as Element);
}

async function openCopyModalViaRow(): Promise<void> {
  await openRowMenu("ui-case-copy");
  fireEvent.click(screen.getByTestId("ui-case-copy"));
  await screen.findByTestId("ui-case-copy-ok");
}

function boxes(): HTMLElement[] {
  return Array.from(document.querySelectorAll('.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
}

/** 批量入口在表头勾选列右侧的竖排 ⋮（行尾横向 ⋯ 只管本行）。 */
async function openBatchMenu(): Promise<void> {
  await waitFor(() => expect(screen.getAllByTestId("batch-menu-trigger").length).toBeGreaterThan(0));
  fireEvent.click(screen.getAllByTestId("batch-menu-trigger")[0]);
  await screen.findByTestId("ui-case-batch-bar");
}

// 提示条走 spyOn 而不是扫 document.body.textContent：antd 的 message 挂在 body 的独立
// root 上，cleanup 管不到，上一条用例那句「已复制为…」会带着离场动画混进下一条的
// **负向**断言（本文件实测：单跑一条绿、整文件跑就红）。spied 的调用记录是每用例重建的，
// 正负两条腿都不受残留影响（同 CaseList.test.tsx:319 / api.test.tsx:1298 的用法）。
// 只 spy success：复制这条路上后端与页面都不发 warning/error（要么成功回执、要么红字
// 由 client 弹），spy 一个用不到的口只会留个没人读的变量。
let okSpy: MockInstance<typeof message.success>;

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
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

/** 成功提示的文本集合（正向断言读它，不读 DOM）。 */
const okTexts = (): string[] => okSpy.mock.calls.map((c) => String(c[0]));

describe("D678 单条复制的权限门（隐藏不是禁用；位名照 case_services.py）", () => {
  it("有 create 位：行菜单里有「复制」", async () => {
    mockBackend([uiCase("c1")]);
    renderPage();
    await screen.findByTestId("ui-case-row-name");
    await openRowMenu("ui-case-copy");
    expect(screen.getByTestId("ui-case-copy").getAttribute("aria-label")).toBe("复制");
  });

  it("只有 create 位（无 update/delete）：复制仍在 —— 复制挂的是 create，不是 update", async () => {
    useAuth.setState({ project: CREATE_ONLY });
    mockBackend([uiCase("c1")]);
    renderPage();
    await screen.findByTestId("ui-case-row-name");
    await openRowMenu("ui-case-copy");
    expect(screen.getByTestId("ui-case-copy")).toBeTruthy();
  });

  it("READONLY（*:read）：菜单真点开而没有「复制」；查看引用不受权限位仍在其负向腿才成立", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend([uiCase("c1")]);
    renderPage();
    await screen.findByTestId("ui-case-row-name");
    // 不包权限位的「查看引用」当同步点：⋯ 恒有内容，所以「⋯ 不在 DOM」不是「复制没画」的证据
    await openRowMenu("ui-case-row-refs");
    expect(screen.queryByTestId("ui-case-copy")).toBeNull();
  });

  it("回收站行没有「复制」（后端对回收源回 404，摆把手就是假门）", async () => {
    mockBackend([uiCase("c1")], { recycled: [uiCase("c9", { status: "recycled" })] });
    renderPage();
    await screen.findByTestId("ui-case-row-name");
    fireEvent.click(screen.queryByTestId("module-recycled-toggle")
      ?? screen.getByTestId("ui-case-recycled"));
    await openRowMenu("ui-case-restore");
    expect(screen.queryByTestId("ui-case-copy")).toBeNull();
  });
});

describe("D678 单条复制的请求体契约", () => {
  it("名称留空 + 跟随源模块 → 只带 project_id/case_id，三个可选键一个都不发", async () => {
    mockBackend([uiCase("c1")]);
    renderPage();
    await screen.findByTestId("ui-case-row-name");
    await openCopyModalViaRow();
    fireEvent.click(screen.getByTestId("ui-case-copy-ok"));
    await waitFor(() => expect(calls.some((c) => /\/ui-cases\/c1\/copy$/.test(c.url))).toBe(true));
    const b = bodyOf(/\/ui-cases\/c1\/copy$/);
    expect(b).toEqual({ project_id: "p1", case_id: "c1" });
    expect(b).not.toHaveProperty("name");
    expect(b).not.toHaveProperty("module_id");
    expect(b).not.toHaveProperty("module_set");
  });

  it("选「未分类」→ module_set=true + module_id=null，且前端哨兵不许上线路", async () => {
    mockBackend([uiCase("c1")]);
    renderPage();
    await screen.findByTestId("ui-case-row-name");
    await openCopyModalViaRow();
    await pickOption("ui-case-copy-module", "未分类");
    fireEvent.click(screen.getByTestId("ui-case-copy-ok"));
    await waitFor(() => expect(calls.some((c) => /\/ui-cases\/c1\/copy$/.test(c.url))).toBe(true));
    const b = bodyOf(/\/ui-cases\/c1\/copy$/);
    expect(b.module_set).toBe(true);
    expect(b.module_id).toBeNull();
    expect(JSON.stringify(b)).not.toContain("__unfiled__");
  });

  it("填名称 + 指定真实模块 → 三个键都带真值，首尾空白吃掉", async () => {
    mockBackend([uiCase("c1")]);
    renderPage();
    await screen.findByTestId("ui-case-row-name");
    await openCopyModalViaRow();
    fireEvent.change(await screen.findByTestId("ui-case-copy-name"),
      { target: { value: "  登录冒烟 v2  " } });
    await pickOption("ui-case-copy-module", "登录模块");
    fireEvent.click(screen.getByTestId("ui-case-copy-ok"));
    await waitFor(() => expect(calls.some((c) => /\/ui-cases\/c1\/copy$/.test(c.url))).toBe(true));
    const b = bodyOf(/\/ui-cases\/c1\/copy$/);
    expect(b.name).toBe("登录冒烟 v2");
    expect(b.module_set).toBe(true);
    expect(b.module_id).toBe("m1");
  });

  it("只填纯空白名称 → 等于没填，一个 name 键都不发（后端 min_length=1，空串当场 422）", async () => {
    mockBackend([uiCase("c1")]);
    renderPage();
    await screen.findByTestId("ui-case-row-name");
    await openCopyModalViaRow();
    fireEvent.change(await screen.findByTestId("ui-case-copy-name"), { target: { value: "   " } });
    fireEvent.click(screen.getByTestId("ui-case-copy-ok"));
    await waitFor(() => expect(calls.some((c) => /\/ui-cases\/c1\/copy$/.test(c.url))).toBe(true));
    expect(bodyOf(/\/ui-cases\/c1\/copy$/)).not.toHaveProperty("name");
  });

  it("重名 409：弹窗留在原地改名重试，且绝不演成「已复制」", async () => {
    mockBackend([uiCase("c1")], { copyStatus: 409 });
    renderPage();
    await screen.findByTestId("ui-case-row-name");
    await openCopyModalViaRow();
    fireEvent.click(screen.getByTestId("ui-case-copy-ok"));
    await waitFor(() => expect(calls.some((c) => /\/ui-cases\/c1\/copy$/.test(c.url))).toBe(true));
    // 失败不关窗：改名重试的前提是弹窗还在
    expect(await screen.findByTestId("ui-case-copy-ok")).toBeTruthy();
    // 负向腿要等一个静置窗口再断：否则「压根还没走到那句提示」也会读成「没说要成功」，
    // 这条断言就成了恒真。静置之后 spy 仍是空的，才是真的没演成结论。
    await new Promise((r) => setTimeout(r, 100));
    expect(okTexts().join(" ")).not.toContain("已复制为");
  });
});

describe("D678 批量复制（走行首竖排 ⋮，不是横置批量条）", () => {
  it("勾 2 条 → 批量菜单有「批量复制」；POST batch-copy 带 case_ids，回执读 copied", async () => {
    mockBackend([uiCase("c1"), uiCase("c2")]);
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    fireEvent.click(boxes()[0]);
    fireEvent.click(boxes()[1]);
    await openBatchMenu();
    expect(screen.getByTestId("ui-case-batch-copy").textContent).toBe("批量复制");
    fireEvent.click(screen.getByTestId("ui-case-batch-copy"));
    await screen.findByTestId("ui-case-copy-ok");
    fireEvent.click(screen.getByTestId("ui-case-copy-ok"));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/ui-cases/batch-copy"))).toBe(true));
    const b = bodyOf("/ui-cases/batch-copy");
    expect(b.project_id).toBe("p1");
    expect([...(b.case_ids as string[])].sort()).toEqual(["c1", "c2"]);
    expect(b).not.toHaveProperty("name");
    expect(b).not.toHaveProperty("module_id");
    expect(b).not.toHaveProperty("module_set");
    // 提示条读后端 copied（真复制条数），不拿 selected.length 冒充结论。
    // 等的是 spy 的调用记录而不是 DOM：calls 里出现这一发只说明请求发出过，
    // 回执落地与弹提示之间还差一个微任务，直接读 spy 会偶发读到空。
    await waitFor(() => expect(okTexts()).toContain("已复制 2 条用例"));
  });

  it("勾多条时名字输入框禁用 —— 后端对「多条 + 指定名字」整批 422（副本互相撞名）", async () => {
    mockBackend([uiCase("c1"), uiCase("c2")]);
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    fireEvent.click(boxes()[0]);
    fireEvent.click(boxes()[1]);
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("ui-case-batch-copy"));
    const name = await screen.findByTestId("ui-case-copy-name");
    expect((name as HTMLInputElement).disabled).toBe(true);
  });

  it("只勾 1 条时可以指定名字，且落点三态与单条逐字同一套", async () => {
    mockBackend([uiCase("c1"), uiCase("c2")]);
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    fireEvent.click(boxes()[0]);
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("ui-case-batch-copy"));
    const name = await screen.findByTestId("ui-case-copy-name");
    expect((name as HTMLInputElement).disabled).toBe(false);
    fireEvent.change(name, { target: { value: "下单冒烟" } });
    await pickOption("ui-case-copy-module", "未分类");
    fireEvent.click(screen.getByTestId("ui-case-copy-ok"));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/ui-cases/batch-copy"))).toBe(true));
    const b = bodyOf("/ui-cases/batch-copy");
    expect(b.name).toBe("下单冒烟");
    expect(b.module_set).toBe(true);
    expect(b.module_id).toBeNull();
    expect(JSON.stringify(b)).not.toContain("__unfiled__");
  });

  it("无 create 位：批量菜单里没有「批量复制」", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend([uiCase("c1")]);
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    // READONLY 连勾选列都没有（无 delete/link 位）→ 批量入口整组不存在，
    // 这才是「批量复制对他不可达」的真原因；两句话都钉住。
    expect(boxes()).toHaveLength(0);
    expect(screen.queryByTestId("ui-case-batch-copy")).toBeNull();
  });

  it("整批 404（全有或全无）：绝不说「已复制」，弹窗留着改名重试", async () => {
    mockBackend([uiCase("c1"), uiCase("c2")], { batchCopyStatus: 404 });
    renderPage();
    await screen.findAllByTestId("ui-case-row-name");
    fireEvent.click(boxes()[0]);
    fireEvent.click(boxes()[1]);
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("ui-case-batch-copy"));
    await screen.findByTestId("ui-case-copy-ok");
    fireEvent.click(screen.getByTestId("ui-case-copy-ok"));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/ui-cases/batch-copy"))).toBe(true));
    // 失败不关窗（改名/改名单重试的前提）
    expect(await screen.findByTestId("ui-case-copy-ok")).toBeTruthy();
    // 静置窗口后再断负向腿：不然「还没走到那句提示」也会读成「没说要成功」，这条就恒真了。
    // 这里 mock 真回 404（不是忘了配），红的时候才指得向生产代码。
    await new Promise((r) => setTimeout(r, 100));
    expect(okTexts().join(" ")).not.toContain("已复制");
  });
});
