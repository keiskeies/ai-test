// G15 · 同步源管理页（apiSyncSources.tsx）组件测试。fetch 全 mock，harness 抄
// notifyChannels.test.tsx（deepCopied 每次新对象图、calls 记账、未 mock 的 URL 直接 throw）。
// 最要紧的钉：
// ① 「立即同步」真发 POST，成功回执（新增/更新/失败计数 + errors 原话）与失败原因都上屏，
//    失败绝不出现「同步完成」字样——点击=成功是这张页最不能犯的谎；
// ② 删除二确取消 ⇒ 零 /delete 请求；确认 ⇒ 恰好一条 POST …/delete（body 逐字）；
// ③ 取数失败 ≠ 空列表：load-error Alert 带原话，空态说「未取到」；被筛空时空态说
//    「当前筛选下没有同步源」并给清除筛选；
// ④ 门 = api:def:create（后端 HTTP 派发对 GET 也验这一位）：*:read 角色整页 PermEmpty，
//    连列表 GET 都不发；
// ⑤ 创建/编辑 body 逐字段 = SyncSourceIn/UpdateIn（module_id 永远在场 = 后端显式可清空）。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Modal, message } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ApiSyncSourcesPage, { LastSyncCell } from "./apiSyncSources";
import type { SyncSourceRow } from "../api/apiSync";
import { useAuth } from "../auth/store";

function src(id: string, url: string, over: Partial<SyncSourceRow> = {}): SyncSourceRow {
  return { id, project_id: "p1", url, source: "openapi3", module_id: null, last_result: null,
    created_at: "2026-12-01T08:00:00+00:00", updated_at: "2026-12-01T08:00:00+00:00", ...over };
}

const SOURCES: SyncSourceRow[] = [
  src("s1", "https://a.example.com/openapi.json", { module_id: "m1",
    last_result: { ok: true, created: 3, updated: 1, failed: 0, errors: [], fired_at: "2026-12-02T01:00:00+00:00" } }),
  src("s2", "https://b.example.com/swagger.json", { source: "swagger2", module_id: "zzzmissing",
    last_result: { ok: false, reason: "拉取文档失败：connect timeout", fired_at: "2026-12-02T02:00:00+00:00" } }),
  src("s3", "https://c.example.com/petstore.json", { source: "openapi3" }),
];

const MODULE_TREE = { tree: [{ id: "m1", parent_id: null, name: "下单模块", sort: 1, status: "normal",
  count: 0, children: [] }], recycled: [] };

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const calls: { url: string; init?: RequestInit }[] = [];
const listReqs = () => calls.filter((c) => c.url.includes("/api-sync-sources?"));
function bodyOf(urlPart: string, method: string): unknown {
  const c = calls.find((x) => x.url.includes(urlPart) && x.init?.method === method);
  return c ? JSON.parse(String(c.init?.body)) : undefined;
}

function deepCopied(json: unknown): unknown {
  return JSON.parse(JSON.stringify(json)) as unknown;
}

type ListResp = SyncSourceRow[] | { error: string };
interface Cfg {
  list?: ListResp[]; // 逐次应答（用尽后停在最后一条）
  modules?: "ok" | "403";
  run?: { ok: true; body?: Record<string, unknown> } | { ok: false; code: string; message: string };
}

function mockBackend(cfg: Cfg = {}) {
  calls.length = 0;
  const seq = { list: 0 };
  const listAt = (): ListResp => (cfg.list ?? [SOURCES])[Math.min(seq.list++, (cfg.list ?? [SOURCES]).length - 1)];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const resp = (status: number, json: unknown) =>
      ({ ok: status >= 200 && status < 300, status, json: async () => deepCopied(json) }) as unknown as Response;
    if (url.includes("/api-sync-sources?")) {
      const r = listAt();
      return Array.isArray(r) ? resp(200, { items: r }) : resp(503, { code: "db_down", message: r.error });
    }
    if (url.includes("/api-modules?")) {
      if ((cfg.modules ?? "ok") === "403") {
        return resp(403, { code: "insufficient_permission", message: "缺少权限：api:module:read" });
      }
      return resp(200, MODULE_TREE);
    }
    const run = url.match(/\/api-sync-sources\/([^/?]+)\/run$/);
    if (run) {
      const r = cfg.run ?? { ok: true as const };
      if (r.ok === false) return resp(502, { code: r.code, message: r.message });
      return resp(200, { ok: true, created: 5, updated: 2, failed: 0, errors: [], reason: null, ...(r.body ?? {}) });
    }
    const del = url.match(/\/api-sync-sources\/([^/?]+)\/delete$/);
    if (del) return resp(200, { ok: true });
    if (/^https?:\/\/api\.t\.test\/api-sync-sources$/.test(url) || url.endsWith("/api-sync-sources")) {
      const b = JSON.parse(String(init?.body)) as SyncSourceRow;
      return resp(201, { ...src("new1", b.url), source: b.source, module_id: b.module_id ?? null });
    }
    const pat = url.match(/\/api-sync-sources\/([^/?]+)$/);
    if (pat && init?.method === "PATCH") {
      const b = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const old = SOURCES.find((s) => s.id === pat[1]) ?? SOURCES[0];
      return resp(200, { ...old, ...b });
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
}

function shownRows(): string[] {
  return Array.from(document.querySelectorAll("[data-testid^='sync-src-result-']"))
    .map((n) => (n.getAttribute("data-testid") ?? "").replace("sync-src-result-", ""));
}

async function openRowMenu(id: string): Promise<void> {
  const i = shownRows().indexOf(id);
  fireEvent.click(screen.getAllByTestId("sync-src-row-actions-more")[i]);
  await waitFor(() => expect(screen.getByTestId("sync-src-edit-" + id)).not.toBeNull());
}

/** 打开 .ant-select（testid 挂外层）并点一个选项；选项只在最后一个可见下拉里找。 */
async function pickOption(selTestid: string, label: string): Promise<void> {
  fireEvent.mouseDown(screen.getByTestId(selTestid).querySelector(".ant-select-selector")!);
  await waitFor(() => expect(
    document.querySelector(".ant-select-dropdown:not(.ant-select-dropdown-hidden)")).not.toBeNull());
  const dds = document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden)");
  fireEvent.click(within(dds[dds.length - 1] as HTMLElement).getByText(label));
}

beforeEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  message.destroy();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

describe("同步源列表", () => {
  it("三行渲染：URL / 类型徽标 / 最近同步 ✓✗从没同步过 / 模块名与降级 id + D127 恰好一条列表 GET", async () => {
    mockBackend();
    render(<MemoryRouter><ApiSyncSourcesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("sync-src-result-s2")).not.toBeNull());

    await new Promise((r) => setTimeout(r, 300));
    expect(listReqs()).toHaveLength(1);

    expect(screen.getByText("https://a.example.com/openapi.json")).not.toBeNull();
    const tags = screen.getAllByTestId("sync-src-tag").map((n) => n.textContent);
    expect(tags.filter((t) => t === "OpenAPI 3")).toHaveLength(2);
    expect(tags.filter((t) => t === "Swagger 2")).toHaveLength(1);

    // 最近同步三态：✓ 成功（带计数）/ ✗ 失败（原因进 Tooltip 的 ellipsis 文本）/ 从没同步过
    expect(screen.getByTestId("sync-src-result-s1").textContent).toContain("✓ 同步成功");
    expect(screen.getByTestId("sync-src-result-s1").textContent).toContain("新增 3 · 更新 1");
    expect(screen.getByTestId("sync-src-result-s2").textContent).toContain("✗ 同步失败");
    expect(screen.getByTestId("sync-src-result-s3").textContent).toContain("从没同步过");

    // 模块名来自 /api-modules；树里查不到（zzzmissing）→ 截断 id，绝不编名字
    expect(screen.getByTestId("sync-src-module-s1").textContent).toBe("下单模块");
    expect(screen.getByTestId("sync-src-module-s2").textContent).toContain("zzzmissi…");
    expect(screen.getByTestId("sync-src-module-s3").textContent).toBe("未归属");
  });

  it("列表 503 → load-error Alert 带后端原话，空态说「未取到」而不是「还没有」", async () => {
    mockBackend({ list: [{ error: "数据库连接失败" }] });
    render(<MemoryRouter><ApiSyncSourcesPage /></MemoryRouter>);
    const alert = await screen.findByTestId("sync-src-load-error");
    expect(alert.textContent).toContain("同步源列表没取到");
    expect(screen.getByTestId("sync-src-load-error").textContent).toContain("数据库连接失败");
    const empty = await screen.findByTestId("sync-src-empty");
    expect(empty.textContent).toContain("同步源列表未取到，以上方提示为准");
    expect(empty.textContent).not.toContain("还没有同步源");
  });

  it("取到 0 条 → 「还没有同步源」+ 新建把手；筛空 → 「当前筛选下没有同步源」+ 清除筛选真的清", async () => {
    mockBackend({ list: [[]] });
    render(<MemoryRouter><ApiSyncSourcesPage /></MemoryRouter>);
    const first = await screen.findByTestId("sync-src-empty");
    expect(first.textContent).toContain("还没有同步源");
    expect(screen.getByTestId("sync-src-create-empty")).not.toBeNull();
    cleanup();

    mockBackend();
    render(<MemoryRouter><ApiSyncSourcesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("sync-src-result-s1")).not.toBeNull());

    fireEvent.change(screen.getByTestId("sync-src-search"), { target: { value: "不存在的关键字" } });
    const empty = await screen.findByTestId("sync-src-empty");
    expect(empty.textContent).toContain("当前筛选下没有同步源");
    expect(empty.textContent).not.toContain("还没有同步源");

    fireEvent.click(screen.getByTestId("sync-src-empty-clear"));
    await waitFor(() => expect(screen.getByTestId("sync-src-result-s1")).not.toBeNull());
    expect((screen.getByTestId("sync-src-search") as HTMLInputElement).value).toBe("");

    // 类型筛选同样能把三行筛到只剩一行（Swagger 2 只有 s2）
    await pickOption("sync-src-filter-source", "Swagger 2（swagger2）");
    await waitFor(() => expect(shownRows()).toEqual(["s2"]));
  });
});

describe("立即同步（真发网络，成败都原话上屏）", () => {
  it("成功回执 → 弹窗逐项报新增/更新/失败，列表 reload 后「最近同步」同口径刷新", async () => {
    mockBackend({ list: [SOURCES, [src("s1", "https://a.example.com/openapi.json", {
      module_id: "m1",
      last_result: { ok: true, created: 5, updated: 2, failed: 0, errors: [], fired_at: "2026-12-03T01:00:00+00:00" } })]] });
    render(<MemoryRouter><ApiSyncSourcesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("sync-src-run-s1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("sync-src-run-s1"));

    await waitFor(() => expect(screen.getByTestId("sync-run-result")).not.toBeNull());
    expect(calls.some((c) => c.url.endsWith("/api-sync-sources/s1/run") && c.init?.method === "POST")).toBe(true);
    expect(bodyOf("/run", "POST")).toEqual({ project_id: "p1", source_id: "s1" });
    const txt = screen.getByTestId("sync-run-result").textContent!;
    expect(txt).toContain("同步完成：新增 5 · 更新 2 · 失败 0");
    // 弹窗关闭前列表已第二次取数（失败回执也要落表：runOne 成功/失败两条路都 await reload）
    expect(listReqs()).toHaveLength(2);
    fireEvent.click(screen.getByTestId("sync-run-close"));
    await waitFor(() => expect(screen.queryByTestId("sync-run-result")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("sync-src-result-s1").textContent).toContain("新增 5 · 更新 2"));
  });

  it("部分失败（failed>0）→ warning 口径 + errors 后端原话，不说「同步完成」式纯成功", async () => {
    mockBackend({ run: { ok: true, body: { created: 0, updated: 0, failed: 3, errors: ["接口 X：字段类型不认识"] } } });
    render(<MemoryRouter><ApiSyncSourcesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("sync-src-run-s1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("sync-src-run-s1"));
    await waitFor(() => expect(screen.getByTestId("sync-run-alert").className).toContain("ant-alert-warning"));
    const txt = screen.getByTestId("sync-run-result").textContent!;
    expect(txt).toContain("3 条未导入");
    expect(txt).toContain("整批回滚");
    expect(screen.getByTestId("sync-run-errors").textContent).toContain("接口 X：字段类型不认识");
  });

  it("失败（后端 502 原话）→ 弹窗红色 + reason 逐字，且绝不出现成功字样/成功 toast", async () => {
    mockBackend({ run: { ok: false, code: "fetch_failed", message: "拉取文档失败：SSRF 拦截（目标解析到内网 10.0.0.1）" } });
    render(<MemoryRouter><ApiSyncSourcesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("sync-src-run-s1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("sync-src-run-s1"));

    await waitFor(() => expect(screen.getByTestId("sync-run-alert").className).toContain("ant-alert-error"));
    const txt = screen.getByTestId("sync-run-result").textContent!;
    expect(txt).toContain("拉取文档失败：SSRF 拦截（目标解析到内网 10.0.0.1）");
    expect(screen.getByTestId("sync-run-reason").textContent)
      .toContain("拉取文档失败：SSRF 拦截（目标解析到内网 10.0.0.1）");
    expect(txt).not.toContain("同步完成");
    // 成功 toast 一条都不许有（adbCaseDetail 同款读法：数 toast 内容里有没有成功话术）
    const toasts = Array.from(document.querySelectorAll(".ant-message-notice-content"))
      .map((n) => n.textContent ?? "");
    expect(toasts.filter((t) => t.includes("同步成功") || t.includes("同步完成"))).toHaveLength(0);
    // 失败也要 reload：后端已把 {ok:false, reason} 写进 last_result，表要跟弹窗口径一致
    expect(listReqs()).toHaveLength(2);
  });

  it("run 请求压根没送达（网络层 reject）→ 也有一句人话，不是死寂", async () => {
    mockBackend();
    const real = global.fetch as unknown as ReturnType<typeof vi.fn>;
    let n = 0;
    const base = real.getMockImplementation()!;
    real.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/run")) { n += 1; throw new TypeError("Failed to fetch"); }
      return base(input, init);
    });
    render(<MemoryRouter><ApiSyncSourcesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("sync-src-run-s1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("sync-src-run-s1"));
    await waitFor(() => expect(screen.getByTestId("sync-run-alert").className).toContain("ant-alert-error"));
    expect(screen.getByTestId("sync-run-result").textContent).toContain("同步请求未能送达后端");
    expect(n).toBe(1);
  });
});

describe("删除（二确不可越过）", () => {
  async function openDeleteConfirm(): Promise<void> {
    await waitFor(() => expect(screen.getByTestId("sync-src-result-s1")).not.toBeNull());
    await openRowMenu("s1");
    fireEvent.click(screen.getByTestId("sync-src-remove-s1"));
    await waitFor(() => expect(document.querySelector(".ant-modal-confirm")).not.toBeNull());
  }
  function confirmBtn(re: RegExp): HTMLElement {
    const btn = Array.from(document.querySelectorAll<HTMLButtonElement>(".ant-modal-confirm-btns button"))
      .find((b) => re.test(b.textContent ?? ""));
    if (!btn) throw new Error("找不到确认钮 " + re);
    return btn;
  }

  it("点「取消」→ 零 /delete 请求，行还在", async () => {
    mockBackend();
    render(<MemoryRouter><ApiSyncSourcesPage /></MemoryRouter>);
    await openDeleteConfirm();
    fireEvent.click(confirmBtn(/取\s*消/));
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.filter((c) => c.url.endsWith("/delete"))).toHaveLength(0);
    expect(screen.getByTestId("sync-src-result-s1")).not.toBeNull();
  });

  it("确认删除 → 恰好一条 POST …/s1/delete（body 两键逐字），行从表里消失", async () => {
    mockBackend();
    render(<MemoryRouter><ApiSyncSourcesPage /></MemoryRouter>);
    await openDeleteConfirm();
    fireEvent.click(confirmBtn(/^删\s*除$/));
    await waitFor(() => expect(screen.queryByTestId("sync-src-result-s1")).toBeNull());
    const dels = calls.filter((c) => c.url.endsWith("/api-sync-sources/s1/delete"));
    expect(dels).toHaveLength(1);
    expect(dels[0].init?.method).toBe("POST");
    expect(JSON.parse(String(dels[0].init?.body))).toEqual({ project_id: "p1", source_id: "s1" });
  });
});

describe("新建 / 编辑（body 逐字段 = 后端入参模型）", () => {
  it("新建：POST /api-sync-sources body 恰好四键（module_id 缺席时为 null，不是省掉）", async () => {
    mockBackend();
    render(<MemoryRouter><ApiSyncSourcesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("sync-src-result-s1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("sync-src-create"));
    fireEvent.change(screen.getByTestId("sync-src-field-url"), { target: { value: " https://new.example.com/oas.json " } });
    fireEvent.click(screen.getByTestId("sync-src-save"));
    // Drawer 关闭后 children 仍挂在 DOM（DrawerShell 不带 destroyOnClose）——等请求落地，不等抽屉消失
    await waitFor(() => expect(calls.some((x) => x.url.endsWith("/api-sync-sources")
      && x.init?.method === "POST")).toBe(true));
    const c = calls.find((x) => x.url.endsWith("/api-sync-sources") && x.init?.method === "POST");
    expect(c).toBeTruthy();
    expect(JSON.parse(String(c!.init?.body))).toEqual({
      project_id: "p1", url: "https://new.example.com/oas.json", source: "openapi3", module_id: null,
    });
    // 新行由后端回执 upsert 进表（不整表重拉也行，但列表 GET 仍恰好 1 条 = 没有回路）
    expect(screen.getByTestId("sync-src-result-new1")).not.toBeNull();
    expect(listReqs()).toHaveLength(1);
  });

  it("编辑：URL 去空格、module 从「下单模块」换成清空 → PATCH body 五键且 module_id 为 null（显式清空）", async () => {
    mockBackend();
    render(<MemoryRouter><ApiSyncSourcesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("sync-src-result-s1")).not.toBeNull());
    await openRowMenu("s1");
    fireEvent.click(screen.getByTestId("sync-src-edit-s1"));
    await waitFor(() => expect(screen.getByTestId("sync-src-field-url")).not.toBeNull());
    // 回显 = 行现值；模块下拉显示树里的名字
    expect((screen.getByTestId("sync-src-field-url") as HTMLInputElement).value)
      .toBe("https://a.example.com/openapi.json");
    expect(screen.getByTestId("sync-src-field-module").textContent).toContain("下单模块");

    fireEvent.change(screen.getByTestId("sync-src-field-url"), { target: { value: "  https://a.example.com/v3.json  " } });
    // allowClear 清空模块：rc-select 的清空钮在有值时挂 .ant-select-clear，mousedown 触发
    // onChange(undefined)（api.test.tsx:1586 同款手法）
    const modSel = screen.getByTestId("sync-src-field-module");
    fireEvent.mouseEnter(modSel);
    await waitFor(() => expect(modSel.querySelector(".ant-select-clear")).not.toBeNull());
    fireEvent.mouseDown(modSel.querySelector(".ant-select-clear")!);
    fireEvent.click(screen.getByTestId("sync-src-save"));
    await waitFor(() => expect(calls.some((x) => x.url.endsWith("/api-sync-sources/s1")
      && x.init?.method === "PATCH")).toBe(true));
    const p = calls.find((x) => x.url.endsWith("/api-sync-sources/s1") && x.init?.method === "PATCH");
    expect(p).toBeTruthy();
    expect(JSON.parse(String(p!.init?.body))).toEqual({
      project_id: "p1", source_id: "s1", url: "https://a.example.com/v3.json", source: "openapi3", module_id: null,
    });
  });

  it("URL 留空点保存 → 不发请求，警告说缺什么", async () => {
    mockBackend();
    render(<MemoryRouter><ApiSyncSourcesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("sync-src-result-s1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("sync-src-create"));
    fireEvent.change(screen.getByTestId("sync-src-field-url"), { target: { value: "   " } });
    fireEvent.click(screen.getByTestId("sync-src-save"));
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.filter((c) => c.init?.method === "POST" && c.url.endsWith("/api-sync-sources"))).toHaveLength(0);
    expect(document.body.textContent).toContain("URL 不能为空");
  });
});

describe("权限门（api:def:create 是派发层真验的那一位）", () => {
  it("*:read 角色 → 整页 PermEmpty（点名 api:def:create），零 /api-sync-sources 请求", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] } });
    mockBackend();
    render(<MemoryRouter><ApiSyncSourcesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("perm-empty-lock")).not.toBeNull());
    expect(document.body.textContent).toContain("api:def:create");
    expect(screen.queryByTestId("sync-src-create")).toBeNull();
    expect(calls.filter((c) => c.url.includes("/api-sync-sources"))).toHaveLength(0);
  });
});

describe("模块名是第二趟数据（拿不到就降级，绝不编名字）", () => {
  it("/api-modules 403 → 已知 id 显示截断 id，未归属仍是「未归属」，页面其余照常", async () => {
    mockBackend({ modules: "403" });
    render(<MemoryRouter><ApiSyncSourcesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("sync-src-result-s1")).not.toBeNull());
    await waitFor(() => expect(screen.getByTestId("sync-src-module-s1").textContent).toContain("m1"));
    expect(screen.getByTestId("sync-src-module-s1").textContent).not.toContain("下单模块");
    expect(screen.getByTestId("sync-src-module-s3").textContent).toBe("未归属");
  });
});

describe("LastSyncCell（纯逻辑：脏数据不猜成成功/失败）", () => {
  const cell = (lr: SyncSourceRow["last_result"]) => render(
    <LastSyncCell row={src("x", "u", { last_result: lr })} />).container.textContent;
  it("ok 字段不是布尔 → 「结果形状异常」，不给 ✓/✗", () => {
    expect(cell({ ok: "yes" } as unknown as SyncSourceRow["last_result"])).toContain("结果形状异常");
    expect(cell({ note: "history" } as unknown as SyncSourceRow["last_result"])).toContain("结果形状异常");
  });
  it("ok:true 但计数不是数字 → 计数位打 ? 而不是 0（不把缺数当零）", () => {
    expect(cell({ ok: true })).toContain("新增 ? · 更新 ?");
  });
  it("ok:false 无 reason → 明说后端没给原因", () => {
    expect(cell({ ok: false })).toContain("后端未给原因");
  });
});
