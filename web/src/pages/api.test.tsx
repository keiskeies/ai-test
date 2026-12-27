// 1E T5 导出下载触达例（计划门禁「vitest 下载触达例」）。手法同 adbCases.test.tsx：
// fetch 全 mock 到 client 的 fetch 层、useAuth.setState 注项目/权限。
// 只钉导出这一件事（页面其余部分是既有契约，不重测）：
// ① [导出] 按 api:def:read 出现（回收站视图不出现）；
// ② 点击 → POST /api-export → 返回的 OpenAPI3 文档被存成 blob 并触发 <a download> 点击；
// ③ notes 非空时不假装干净（出 warning 口径的 message，不静默吞）。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { ConfigProvider, Modal, message } from "antd";

// antd 的响应式观察器要用 matchMedia，jsdom 没有（每个测试文件自己补）
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ApiPage from "./api";
import { useAuth } from "../auth/store";
import { ApiErr } from "../api/client";
import { sceneApi } from "../api/scene";
import { STATUSES, TRIGGERS } from "../shared/runVocab";
import type { ApiDef } from "../api/api";
import type { ModNode } from "../api/ModuleTree";

// 一期 DoD 判据第 3 条 UI 面（1E T9 补账）用的行夹具：行内 [删除] 钮要先有行才谈得上。
function def(over: Partial<ApiDef> = {}): ApiDef {
  return {
    id: "d1", project_id: "p1", module_id: null, name: "查询订单", method: "GET",
    path: "/order/{id}", request: null, status: "complete", version: 1,
    owner_id: null, project_public: true, description: null, tags: [], ...over,
  };
}

const DOC = {
  openapi: "3.0.1", info: { title: "TestPilot 接口导出", version: "1.0" },
  servers: [{ url: "https://api.x.test" }],
  paths: { "/order/{id}": { get: { summary: "查询订单" } } },
  components: { schemas: {} },
};

// P1⑤ JMX 导出：后端返回的 JMeter JMX 文本（.jmx 落盘内容）。最小合法 JMX 骨架即可——
// 前端只负责把它原样塞进 Blob 下载，内容正确性由后端 test_p1_jmx_export.py 的往返自证钉。
const JMX_DOC = '<?xml version="1.0" encoding="UTF-8"?>\n<jmeterTestPlan version="1.2"><hashTree/></jmeterTestPlan>';

/**
 * 批量入口 2026-12-11：行首勾选列右侧的竖排 ⋮（行尾横向 ⋯ 只管本行）。
 * 勾选后必须先展开这枚竖排 ⋮，批量项才在 DOM 里（这也是「不再插一层 DOM」的判据）。
 */
async function openBatchMenu(): Promise<HTMLElement> {
  fireEvent.click(screen.getAllByTestId("batch-menu-trigger")[0]);
  return screen.findByTestId("api-batch-bar");
}

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

/**
 * D47-b 步4b 的**服务端形状**桩：真按 query 参数过滤（module_ids 重复键 / keyword /
 * recycled）、按 current/size 切片、报 total；每次调用现拷一份全新响应体（真 fetch 每次
 * 解析出新的对象图——同引用交两次会把「取数落地把 load 依赖改脏 → 无限回路」的回路
 * 吃成假绿，reports/runs 转换都为这个付过学费）。
 * keyword 的大小写不敏感是**后端 SQL LIKE 的性质**，桩照抄这个契约；测试钉的是
 * 「我们把 keyword 原样送上线」，不是「浏览器替后端做了小写化」。
 * 返回 listUrls/detailUrls：列表与按 id 取回的调用序列，深链与页码的「恰好一次」全靠它数。
 */
function serverMock(rows: ApiDef[], opts: { tree?: ModNode[]; recycled?: ModNode[]; details?: ApiDef[] } = {}) {
  const listUrls: string[] = [];
  const detailUrls: string[] = [];
  const resp = (json: unknown, status = 200) =>
    ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api-modules")) {
      return resp({ tree: opts.tree ?? [], recycled: opts.recycled ?? [] });
    }
    // D513：协议词表（useProtocols 的唯一来源）。给 http+tcp 两档，tcp 已上线。
    if (url.includes("/api-protocols")) {
      return resp({ items: [
        { value: "http", label: "HTTP/HTTPS", enabled: true, batch: "已支持" },
        { value: "tcp", label: "TCP", enabled: true, batch: "已支持" },
      ], batch: "已支持" });
    }
    if (/\/api-definitions\?/.test(url)) {
      listUrls.push(url);
      const q = new URL(url, "http://x").searchParams;
      const size = Number(q.get("size") ?? "50");
      const current = Number(q.get("current") ?? "1");
      const kw = (q.get("keyword") ?? "").toLowerCase();
      const mids = q.getAll("module_ids");
      const wantRecycled = q.get("recycled") === "true";
      const proto = q.get("protocol");
      const hit = rows.filter((d) => {
        if ((d.status === "recycled") !== wantRecycled) return false;
        if (mids.length && !mids.includes(d.module_id ?? "__none")) return false;
        if (kw && !(d.name.toLowerCase().includes(kw) || d.path.toLowerCase().includes(kw))) return false;
        // D513：协议轴下推后端（缺省 protocol 视为 http，与后端 buildListQuery 同口径）
        if (proto && (d.protocol ?? "http") !== proto) return false;
        return true;
      });
      return resp({ items: hit.slice((current - 1) * size, (current - 1) * size + size),
        next_cursor: null, total: hit.length });
    }
    if (/\/api-definitions\/[^/?]/.test(url)) {
      detailUrls.push(url);
      const id = decodeURIComponent(url.split("/api-definitions/")[1].split("?")[0]);
      const one = (opts.details ?? rows).find((d) => d.id === id);
      return one ? resp(one)
        : resp({ code: "not_found", message: "接口不存在", details: null }, 404);
    }
    return resp({ items: [], next_cursor: null, tree: [], recycled: [], scopes: {} });
  }) as unknown as typeof fetch;
  return { listUrls, detailUrls };
}
function lastListQ(h: { listUrls: string[] }): URLSearchParams {
  return new URL(h.listUrls[h.listUrls.length - 1], "http://x").searchParams;
}
/** rc-input 的 Enter 有 keyLockRef：一次 keyDown 后锁住，到 keyUp 才放行——连按两次
 *  keyDown（中间只有 change）第二次会被静默吞掉。提交 Enter 一律按这对来。 */
function pressEnter(el: HTMLElement): void {
  fireEvent.keyDown(el, { key: "Enter", code: "Enter" });
  fireEvent.keyUp(el, { key: "Enter", code: "Enter" });
}

function mockBackend(notes: string[] = []) {
  const calls: string[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/api-jmx-export")) {
      return { ok: true, status: 200, json: async () => ({ jmx: JMX_DOC, exported: 1, notes }) } as unknown as Response;
    }
    if (url.includes("/api-export")) {
      return { ok: true, status: 200, json: async () => ({ openapi: DOC, exported: 1, notes }) } as unknown as Response;
    }
    // 页面其余拉取一律给空页：导出触达例不重测列表（那是既有契约）
    return { ok: true, status: 200, json: async () => ({
      items: [], next_cursor: null, tree: [], recycled: [], scopes: {},
    }) } as unknown as Response;
  }) as unknown as typeof fetch;
  return calls;
}

beforeEach(() => {
  cleanup();
  // Modal.confirm 的静态弹窗挂在 body 独立 root 上，cleanup 拆不掉（notifyChannels.test.tsx:122
  // 同款）：不清就把上一条残留的「接口放入回收站？」撞进下一条的 findByRole("dialog") 里，
  // 报「Found multiple elements」。
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  mockBackend();
  // jsdom 没有 createObjectURL：桩掉并记录 Blob（下载触达的证明点）
  (URL as { createObjectURL: unknown }).createObjectURL = vi.fn(() => "blob:fake");
  URL.revokeObjectURL = vi.fn();
  // 默认视图只给 MS 首屏前五列（ID/接口名称/请求类型/责任人/路径，api.tsx 的 API_DEFAULT_HIDDEN），
  // 这里点名的描述/标签/用例执行结果/取消/用例通过率/创建更新时间/版本/模块/接口状态/最近结果
  // 都在被藏的那 12 列里。本文件绝大多数用例问的是「某一列画什么」，
  // 不是「默认给哪几列」，所以统一放开全列——否则每处都得先点一遍齿轮。
  // 默认列集由下面 D47-a 的「默认视图」一节与 api.columns.contract.test.ts 单独钉。
  localStorage.setItem("tp.listCols.api", JSON.stringify({ hidden: [] }));
});

describe("接口列表页导出（1E T5）", () => {
  it("点 [导出] → POST /api-export → blob 落盘触发 <a download> 点击", async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await openApiMore();
    const btn = await screen.findByTestId("api-export");
    // D47-b 绊线放在**全文件最早挂载列表**的用例上（runs.test.tsx 同法，实测理由）：
    // 「取数落地把自己写的 state 塞回 load 依赖」这种回路，若绊线只在后面的页码块里，
    // 前面每条用例都带着一个不停发请求的后台回路跑完——整文件被拖垮、最后仍由页码块
    // 报红，但红得又慢又难归因。放在最前面 = 回路第一条就红，且只红一条。
    await new Promise((r) => setTimeout(r, 300));
    expect((global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => String(c[0])).filter((u) => u.includes("/api-definitions?"))).toHaveLength(1);
    fireEvent.click(btn);
    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    // 打了导出端点、带了 project
    const calls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
    expect(calls.some((u) => u.includes("/api-export"))).toBe(true);
    const body = (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .find((c) => String(c[0]).includes("/api-export"))?.[1]?.body as string;
    expect(JSON.parse(body).project_id).toBe("p1");
    // blob 内容就是后端给的 OpenAPI3 文档（可被导入向导吃回的那份，不是截图不是占位）
    const blobArg = (URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[0][0] as Blob;
    expect(blobArg).toBeInstanceOf(Blob);
    expect(await blobArg.text()).toContain('"openapi": "3.0.1"');
    expect(URL.revokeObjectURL).toHaveBeenCalled();
    clickSpy.mockRestore();
  });

  it("无 api:def:read 权限时 [导出] 不在 DOM（隐藏不是禁用）", async () => {
    // 服务端口径 my_perms 优先于内置角色表（perms.ts:45），所以给一个不含 :read 的显式 perms
    // 就能演「无读权限」——角色填 READONLY 也没用，它那张 `*:read` 表压根不会被查到。
    useAuth.setState({
      user: { id: "u2", account: "b", name: "李四", email: null, is_system_admin: false, status: "active" },
      project: { ...PROJECT, my_role: "READONLY", my_perms: ["api:def:update"] }, ready: true,
    });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("page-api");
    expect(screen.queryByTestId("api-export")).toBeNull();
  });

  it("notes 非空 → 出如实报 message，不静默", async () => {
    const warnSpy = vi.spyOn(message, "warning").mockImplementation(() => ({}) as never);
    mockBackend(["「草稿接口」没有请求（草稿），未导出（如实报）"]);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await openApiMore();
    fireEvent.click(await screen.findByTestId("api-export"));
    await waitFor(() => expect(warnSpy).toHaveBeenCalled());
    expect(String(warnSpy.mock.calls[0][0])).toContain("草稿接口");
    warnSpy.mockRestore();
    clickSpy.mockRestore();
  });

  // P1⑤ JMX 导出：与 OpenAPI 导出同口径，但打 /api-jmx-export、落盘 .jmx、内容是 JMX 文本。
  it("点 [全量导出 JMX] → POST /api-jmx-export → blob 落盘 .jmx", async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await openApiMore();
    fireEvent.click(await screen.findByTestId("api-export-jmx"));
    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    const calls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
    expect(calls.some((u) => u.includes("/api-jmx-export"))).toBe(true);
    const body = (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .find((c) => String(c[0]).includes("/api-jmx-export"))?.[1]?.body as string;
    expect(JSON.parse(body).project_id).toBe("p1");
    const blobArg = (URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[0][0] as Blob;
    expect(blobArg).toBeInstanceOf(Blob);
    expect(await blobArg.text()).toContain("<jmeterTestPlan");
    clickSpy.mockRestore();
  });

  it("JMX 导出 notes 非空 → 出如实报 message", async () => {
    const warnSpy = vi.spyOn(message, "warning").mockImplementation(() => ({}) as never);
    mockBackend(["「TCP 口」是 TCP 协议，JMX 导出只支持 HTTP，未导出"]);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await openApiMore();
    fireEvent.click(await screen.findByTestId("api-export-jmx"));
    await waitFor(() => expect(warnSpy).toHaveBeenCalled());
    expect(String(warnSpy.mock.calls[0][0])).toContain("TCP");
    warnSpy.mockRestore();
    clickSpy.mockRestore();
  });
});

// ── 行勾选导出（1E T5 补完的另一半）：批量条 [导出选中] 必须把 ids 原样带进请求体 ──
// 钉的是 §13 纪律 1 的假门反例：「勾了 3 条点导出、后端其实没收到 ids 悄悄全量」。
// 摘掉 exportDefs 里的 definition_ids 展开，第一条用例必红。
describe("接口列表行勾选导出（1E T5 补完）", () => {
  function mockRowsBackend(rows: ApiDef[]) {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api-export")) {
        return { ok: true, status: 200, json: async () => ({ openapi: DOC, exported: rows.length, notes: [] }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => (url.includes("/api-definitions")
        ? { items: rows, next_cursor: null }
        : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  function exportBodies(): Record<string, unknown>[] {
    return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => String(c[0]).includes("/api-export"))
      .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
  }
  function rowBoxes(): HTMLElement[] {
    return Array.from(document.querySelectorAll('.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
  }

  it("勾选 2 行 → [导出选中] 的 definition_ids 恰好是这 2 个 id", async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    mockRowsBackend([def({ id: "d1" }), def({ id: "d2", name: "创建订单" }), def({ id: "d3", name: "取消订单" })]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    expect((await screen.findAllByTestId("api-row")).length).toBe(3);
    // 未选中：批量条与 [导出选中] 都不在 DOM（不是禁用糊弄，是没有这个入口）
    expect(screen.queryByTestId("api-batch-bar")).toBeNull();
    expect(screen.queryByTestId("api-export-selected")).toBeNull();
    const boxes = rowBoxes();
    expect(boxes.length).toBe(3);
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[2]);
    expect((await openBatchMenu()).textContent).toContain("批量处理（选中 2 项）");
    fireEvent.click(screen.getByTestId("api-export-selected"));
    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    const bodies = exportBodies();
    expect(bodies.length).toBe(1);
    expect(bodies[0].project_id).toBe("p1");
    // 恰好是那 2 个：既不多半条（全量假门）也不少半条
    expect([...(bodies[0].definition_ids as string[])].sort()).toEqual(["d1", "d3"]);
    clickSpy.mockRestore();
  });

  it("勾选后点顶栏 [全量导出]：请求体仍不带 definition_ids（两入口各管各的口径）", async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    mockRowsBackend([def({ id: "d1" }), def({ id: "d2", name: "创建订单" })]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    expect((await screen.findAllByTestId("api-row")).length).toBe(2);
    fireEvent.click(rowBoxes()[0]);
    await openApiMore();
    fireEvent.click(screen.getByTestId("api-export")); // 全量按钮：有勾选也不许偷带 ids
    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    const bodies = exportBodies();
    expect(bodies.length).toBe(1);
    expect("definition_ids" in bodies[0]).toBe(false);
    clickSpy.mockRestore();
  });

  it("未选中：[全量导出] 走后端缺省全量分支（请求体无 definition_ids 键）", async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    mockRowsBackend([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    expect(screen.queryByTestId("api-export-selected")).toBeNull();
    await openApiMore();
    fireEvent.click(screen.getByTestId("api-export"));
    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    const bodies = exportBodies();
    expect(bodies.length).toBe(1);
    expect("definition_ids" in bodies[0]).toBe(false);
    clickSpy.mockRestore();
  });
});

// ── D251：批量回收（MS `/delete/batch` 等价面）────────────────────────────────
// 钉两件事：① 勾中的 ids 原样进请求体，成功后清选择+重拉；② 409 blocked 要给名字，
// 且整批不动、选择不丢——用户得能照着名单去解引用，而不是重新勾一遍。
describe("接口定义批量回收（D251）", () => {
  function mockBatchBackend(rows: ApiDef[], batch: { status: number; body: unknown }) {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST" && url.includes("/api-definitions/batch-delete")) {
        return { ok: batch.status < 400, status: batch.status,
          json: async () => batch.body } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => (url.includes("/api-definitions")
        ? { items: rows, next_cursor: null }
        : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  function rowBoxes(): HTMLElement[] {
    return Array.from(document.querySelectorAll('.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
  }
  function batchBodies(): Record<string, unknown>[] {
    return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => String(c[0]).includes("/api-definitions/batch-delete"))
      .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
  }
  function listGets(): string[] {
    return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => String(c[0])).filter((u) => u.includes("/api-definitions?"));
  }

  it("勾 2 行 → 确认 → POST batch-delete 恰好带这 2 个 id；成功后清选择并重拉", async () => {
    mockBatchBackend([def({ id: "d1" }), def({ id: "d2", name: "创建订单" }),
      def({ id: "d3", name: "取消订单" })], { status: 200, body: { ok: true } });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    expect((await screen.findAllByTestId("api-row")).length).toBe(3);
    fireEvent.click(rowBoxes()[0]);
    fireEvent.click(rowBoxes()[1]);
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("api-batch-delete"));

    fireEvent.click(await screen.findByRole("button", { name: "放入回收站" }));
    await waitFor(() => expect(batchBodies().length).toBe(1));
    expect(batchBodies()[0].project_id).toBe("p1");
    expect([...(batchBodies()[0].definition_ids as string[])].sort()).toEqual(["d1", "d2"]);
    // 成功后：勾选清空 ⇒ 行首竖排 ⋮ 与批量菜单一起消失，且列表重拉。
    await waitFor(() => expect(screen.queryByTestId("batch-menu-trigger")).toBeNull());
    expect(screen.queryByTestId("api-batch-bar")).toBeNull();
    await waitFor(() => expect(listGets().length).toBeGreaterThan(1));
  });

  // D398：表头「选择所有数据」——205 条 = 两页（200+5），批量回收带全部 id
  it("选择所有数据：按 200/页翻页拉全量，批量回收带全部 205 个 id", async () => {
    const all = Array.from({ length: 205 }, (_, i) =>
      def({ id: "d" + (i + 1), name: i === 0 ? "查询订单" : "接口" + (i + 1) }));
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const resp = (body: unknown) =>
        ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) }) as unknown as Response;
      if (method === "POST" && url.includes("/api-definitions/batch-delete")) return resp({ ok: true });
      if (url.includes("/api-definitions?")) {
        const q = new URL(url, "http://x").searchParams;
        const cur = Number(q.get("current") ?? 1);
        const size = Number(q.get("size") ?? 20);
        return resp({ items: all.slice((cur - 1) * size, cur * size), next_cursor: null, total: all.length });
      }
      return resp({ items: [], next_cursor: null, tree: [], recycled: [], scopes: {} });
    }) as unknown as typeof fetch;

    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("list-pager").textContent).toContain("共 205 条"));

    // 表格吸顶（sticky）会克隆一份表头，同一个 testid 出现两次——取第一份即可
    fireEvent.click(screen.getAllByTestId("api-sel-scope")[0]);
    await waitFor(() => expect(screen.getAllByTestId("api-sel-menu").length).toBeGreaterThan(0));
    fireEvent.click(within(screen.getAllByTestId("api-sel-menu")[0])
      .getByText("选择所有数据（共 205 条）"));
    // 全选要先按 200/页把 205 条拉回来（异步）：等行复选框落成勾上再展开菜单，
    // 否则会点早一步、菜单里还没有批量段。
    await waitFor(() => expect(rowBoxes().every((b) => (b as HTMLInputElement).checked)).toBe(true));
    expect((await openBatchMenu()).textContent).toContain("批量处理（选中 205 项）");
    const size200 = listGets().filter((u) => new URL(u, "http://x").searchParams.get("size") === "200");
    expect(size200.length).toBe(2); // 200 + 5 两页

    fireEvent.click(await screen.findByTestId("api-batch-delete"));
    fireEvent.click(await screen.findByRole("button", { name: "放入回收站" }));
    await waitFor(() => {
      const bodies = batchBodies();
      expect(bodies.length).toBe(1);
      expect((bodies[0].definition_ids as string[]).length).toBe(205);
    });
  });

  it("被场景引用 409 → 弹窗点名接口与场景数，整批不动、选择保留", async () => {
    mockBatchBackend([def({ id: "d1" }), def({ id: "d2", name: "创建订单" })], {
      status: 409,
      body: {
        code: "referenced_by_scenario",
        message: "有 1 个接口的用例被未回收场景引用：「查询订单」；整批一行未动。",
        details: { blocked: [{ definition_id: "d1", name: "查询订单", count: 2, scenarios: [] }] },
      },
    });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    expect((await screen.findAllByTestId("api-row")).length).toBe(2);
    fireEvent.click(rowBoxes()[0]);
    fireEvent.click(rowBoxes()[1]);
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("api-batch-delete"));
    fireEvent.click(await screen.findByRole("button", { name: "放入回收站" }));

    await waitFor(() => expect(document.body.textContent)
      .toContain("整批未删除：有接口被场景引用"));
    expect(document.body.textContent).toContain("查询订单（2 个场景）");
    // 整批不动：选择没被清掉，列表也没重拉
    expect((await openBatchMenu()).textContent).toContain("批量处理（选中 2 项）");
    expect(listGets().length).toBe(1);
  });
});

// ── D698：接口定义批量复制（对位 MS ApiDefinitionController.batchCopy）──────────────
// 钉：① 勾 2 行 → 批量复制 → POST batch-copy 恰好带这 2 个 id，成功后清选择并重拉；
//     ② 后端逐条回报（copied/failed），失败条目点名进 warning，不假装整批成功。
describe("接口定义批量复制（D698）", () => {
  function mockCopyBackend(rows: ApiDef[], batch: { status: number; body: unknown }) {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST" && url.includes("/api-definitions/batch-copy")) {
        return { ok: batch.status < 400, status: batch.status,
          json: async () => batch.body } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => (url.includes("/api-definitions")
        ? { items: rows, next_cursor: null }
        : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  function rowBoxes(): HTMLElement[] {
    return Array.from(document.querySelectorAll('.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
  }
  function copyBodies(): Record<string, unknown>[] {
    return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => String(c[0]).includes("/api-definitions/batch-copy"))
      .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
  }

  it("勾 2 行 → 批量复制 → POST batch-copy 恰好带这 2 个 id；成功后清选择并重拉", async () => {
    mockCopyBackend([def({ id: "d1" }), def({ id: "d2", name: "创建订单" }),
      def({ id: "d3", name: "取消订单" })],
      { status: 200, body: { ok: true,
        copied: [def({ id: "c1", name: "查询订单 - 副本" }), def({ id: "c2", name: "创建订单 - 副本" })],
        failed: [] } });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    expect((await screen.findAllByTestId("api-row")).length).toBe(3);
    fireEvent.click(rowBoxes()[0]);
    fireEvent.click(rowBoxes()[1]);
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("api-batch-copy"));
    // 批量复制 Modal：默认「跟随各自源所在模块」，直接确认
    fireEvent.click(await screen.findByTestId("api-batch-copy-ok"));
    await waitFor(() => expect(copyBodies().length).toBe(1));
    expect(copyBodies()[0].project_id).toBe("p1");
    expect([...(copyBodies()[0].definition_ids as string[])].sort()).toEqual(["d1", "d2"]);
    // 默认跟随源：不发 module_set / module_id
    expect(copyBodies()[0].module_set).toBeUndefined();
    expect(copyBodies()[0].module_id).toBeUndefined();
    // 成功后：勾选清空 ⇒ 批量菜单消失，且列表重拉
    await waitFor(() => expect(screen.queryByTestId("batch-menu-trigger")).toBeNull());
    expect(screen.queryByTestId("api-batch-bar")).toBeNull();
  });

  it("后端逐条回报：失败条目点名进 warning，不假装整批成功", async () => {
    mockCopyBackend([def({ id: "d1" }), def({ id: "d2", name: "创建订单" })],
      { status: 200, body: { ok: true,
        copied: [def({ id: "c2", name: "创建订单 - 副本" })],
        failed: [{ definition_id: "d1", code: "conflict", message: "接口名已存在" }] } });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    expect((await screen.findAllByTestId("api-row")).length).toBe(2);
    fireEvent.click(rowBoxes()[0]);
    fireEvent.click(rowBoxes()[1]);
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("api-batch-copy"));
    fireEvent.click(await screen.findByTestId("api-batch-copy-ok"));
    // 诚实回报：成功 1 个、失败 1 个，失败的逐条点名
    await waitFor(() => expect(document.body.textContent).toContain("已复制 1 个，1 个失败"));
    expect(document.body.textContent).toContain("接口名已存在");
  });
});


// ── 0124 缺口 P2-9：复制版本数据（对位 MS copyCaseByVersion）─────────────────────
// 钉：① 勾 2 行 → 复制版本数据 → 选源版本 → POST copy-by-version 恰好带 version_id + 这 2 个 id；
//     ② 后端逐条回报（copied/skipped），跳过条目点名进 warning，不假装整批成功。
describe("复制版本数据（0124 P2-9）", () => {
  const VERSIONS = [{ id: "v1", name: "v1.0.0", latest: true }, { id: "v2", name: "v2.0.0", latest: false }];
  function mockVerBackend(rows: ApiDef[], out: { status: number; body: unknown }) {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/project-version-options")) {
        return { ok: true, status: 200, json: async () => VERSIONS } as unknown as Response;
      }
      if (method === "POST" && url.includes("/api-definitions/copy-by-version")) {
        return { ok: out.status < 400, status: out.status, json: async () => out.body } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => (url.includes("/api-definitions")
        ? { items: rows, next_cursor: null }
        : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  function rowBoxes(): HTMLElement[] {
    return Array.from(document.querySelectorAll('.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
  }
  function copyVerBodies(): Record<string, unknown>[] {
    return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => String(c[0]).includes("/api-definitions/copy-by-version"))
      .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
  }
  /** 打开源版本下拉并点中文本匹配的选项（antd Select 浮层挂 document，同 CaseList.d685 pickOption 手法）。 */
  async function pickVerOption(label: string): Promise<void> {
    const sel = screen.getByTestId("api-copy-by-version-source");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") ?? sel);
    await waitFor(() => expect(document.querySelector(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden)")).toBeTruthy());
    const opts = Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option"));
    const hit = opts.find((o) => o.textContent?.includes(label));
    expect(hit, "选项「" + label + "」不在下拉里").toBeTruthy();
    fireEvent.click(hit!);
  }

  it("勾 2 行 → 复制版本数据 → 选源版本 → POST 恰好带 version_id + 这 2 个 id", async () => {
    mockVerBackend([def({ id: "d1" }), def({ id: "d2", name: "创建订单" }), def({ id: "d3", name: "取消订单" })],
      { status: 200, body: { ok: true, copied: [{ definition_id: "d1", moved: 2 }, { definition_id: "d2", moved: 1 }], skipped: [] } });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    expect((await screen.findAllByTestId("api-row")).length).toBe(3);
    fireEvent.click(rowBoxes()[0]);
    fireEvent.click(rowBoxes()[1]);
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("api-copy-by-version"));
    // 源版本下拉：选 v1（antd Select 浮层挂 document，用 pickVerOption 手法）
    await pickVerOption("v1.0.0");
    fireEvent.click(await screen.findByTestId("api-copy-by-version-ok"));
    await waitFor(() => expect(copyVerBodies().length).toBe(1));
    expect(copyVerBodies()[0].project_id).toBe("p1");
    expect(copyVerBodies()[0].version_id).toBe("v1");
    expect([...(copyVerBodies()[0].definition_ids as string[])].sort()).toEqual(["d1", "d2"]);
    // 成功后：勾选清空 ⇒ 批量菜单消失
    await waitFor(() => expect(screen.queryByTestId("batch-menu-trigger")).toBeNull());
  });

  it("后端回报跳过：跳过条目点名进 warning，不假装整批成功", async () => {
    mockVerBackend([def({ id: "d1" }), def({ id: "d2", name: "创建订单" })],
      { status: 200, body: { ok: true, copied: [{ definition_id: "d1", moved: 3 }], skipped: [{ definition_id: "d2", reason: "回收站" }] } });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    expect((await screen.findAllByTestId("api-row")).length).toBe(2);
    fireEvent.click(rowBoxes()[0]);
    fireEvent.click(rowBoxes()[1]);
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("api-copy-by-version"));
    await pickVerOption("v1.0.0");
    fireEvent.click(await screen.findByTestId("api-copy-by-version-ok"));
    // 诚实回报：复制 1 个、跳过 1 个，跳过的点名
    await waitFor(() => expect(document.body.textContent).toContain("1 个跳过"));
    expect(document.body.textContent).toContain("回收站");
  });
});

// ── D252：回收站批量恢复（与 D251 对称）────────────────────────────────────────
// 钉：① 回收站视图也能勾行，确认后 POST batch-restore 带 ids；② 404（有行不在回收站）
//     时整批不动、选择保留——用户得能照着错误改名单。
describe("回收站批量恢复（D252）", () => {
  const TRASH = [def({ id: "t1", name: "删掉的甲" }), def({ id: "t2", name: "删掉的乙" })];

  function mockTrashBackend(batch: { status: number; body: unknown }) {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST" && url.includes("/api-definitions/batch-restore")) {
        return { ok: batch.status < 400, status: batch.status,
          json: async () => batch.body } as unknown as Response;
      }
      if (url.includes("/api-definitions?")) {
        const recycled = url.includes("recycled=true");
        return { ok: true, status: 200, json: async () => ({
          items: recycled ? TRASH : [], next_cursor: null }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => ({
        items: [], next_cursor: null, tree: [], recycled: [] }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  function trashBoxes(): HTMLElement[] {
    return Array.from(document.querySelectorAll('.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
  }
  function restoreBodies(): Record<string, unknown>[] {
    return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => String(c[0]).includes("/api-definitions/batch-restore"))
      .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
  }

  it("回收站勾 2 行 → 恢复 → body 带这 2 个 id，成功后清选择并重拉", async () => {
    mockTrashBackend({ status: 200, body: { ok: true } });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("module-recycled-toggle"));
    expect((await screen.findAllByTestId("api-row")).length).toBe(2);
    fireEvent.click(trashBoxes()[0]);
    fireEvent.click(trashBoxes()[1]);
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("api-batch-restore"));

    const dlg = await screen.findByRole("dialog");
    // 恢复后的状态口径必须和列表徽标是同一套词（STATUS_TAG 的「完整」/「草稿」）。
    // 后端逐行按「有没有 request」定 complete/draft（services.py 的 restore/batch-restore
    // 两处），写成「已完成」就是拿一个页面上根本不存在的档位承诺结果。
    expect(dlg.textContent).toContain("回到「完整」");
    expect(dlg.textContent).not.toContain("已完成");
    fireEvent.click(within(dlg).getByRole("button", { name: /恢\s*复/ }));
    await waitFor(() => expect(restoreBodies().length).toBe(1));
    expect(restoreBodies()[0].project_id).toBe("p1");
    expect([...(restoreBodies()[0].definition_ids as string[])].sort()).toEqual(["t1", "t2"]);
    await waitFor(() => expect(screen.queryByTestId("api-batch-bar")).toBeNull());
    await waitFor(() => expect((global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => String(c[0])).filter((u) => u.includes("recycled=true")).length)
      .toBeGreaterThan(1));
  });

  it("404（有行不在回收站）→ 整批不动、选择保留", async () => {
    mockTrashBackend({ status: 404, body: {
      code: "not_found", message: "有接口不存在或不在回收站",
      details: { definition_ids: ["t2"] } } });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("module-recycled-toggle"));
    expect((await screen.findAllByTestId("api-row")).length).toBe(2);
    fireEvent.click(trashBoxes()[0]);
    fireEvent.click(trashBoxes()[1]);
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("api-batch-restore"));
    const dlg = await screen.findByRole("dialog");
    fireEvent.click(within(dlg).getByRole("button", { name: /恢\s*复/ }));

    await waitFor(() => expect(restoreBodies().length).toBe(1));
    // 选择保留：还能照着错误改名单重试
    expect((await openBatchMenu()).textContent).toContain("批量处理（选中 2 项）");
  });
});

// ── 一期 DoD 判据第 3 条「UI 面」（1E T9 补账）：本页 × 4 角色的按钮门控 ──────────
// 期望值一律从 perms.ts ROLE_PATTERNS 的字面量推导（不是「页面藏了就断言藏」的同义反复）：
//   PROJECT_ADMIN ["*","-system:*"]            → api:def:{create,read,delete} 全有
//   MEMBER ["*","-*:delete","-*:manage","-system:*"] → create/read 有、delete 被 -*:delete 拒
//   READONLY ["*:read","-system:*"]            → 只有 :read（导出按 read 位！）
// 前三条走 my_perms 缺省 → 前端内置表兜底路（patternsForProject 回落分支）；
// 最后一条证明按钮跟 my_perms 走、不跟写死的 role 字符串走。
async function openApiMore(): Promise<void> {
  fireEvent.click(screen.getByTestId("api-more"));
  // D1045：导出收进「导出」子菜单（对齐 MS「更多操作」→「导出」→ 格式二选一），
  // 子项 hover 才挂载。rc-menu 的 onMouseEnter 要原生 mouseover 衍生，三件套齐上
  // （StepListEditor.test.tsx:227 同款）；子菜单 mouseEnterDelay ~0.1s。
  const group = await screen.findByTestId("api-export-group");
  fireEvent.pointerOver(group);
  fireEvent.mouseOver(group);
  fireEvent.mouseEnter(group);
  await screen.findByTestId("api-export");
}

async function openApiRowMenu(scope: ParentNode = document): Promise<void> {
  const more = scope.querySelector('[data-testid="api-row-actions-more"]') as HTMLElement | null;
  if (!more) throw new Error("这一行没有 ⋯ 菜单（无权限或身份不对）");
  fireEvent.click(more);
  await waitFor(() => expect(document.querySelector('[data-testid="api-delete"], [data-testid="api-restore"]')).toBeTruthy());
}

// D670：行菜单里只有「复制」时（有 create 位、没有 delete 位），openApiRowMenu 那句
// 「等 delete/restore」永远等不到，会误报成「这一行没有菜单」。这条只等复制项。
async function openApiRowMenuForCopy(scope: ParentNode = document): Promise<void> {
  const more = scope.querySelector('[data-testid="api-row-actions-more"]') as HTMLElement | null;
  if (!more) throw new Error("这一行没有 ⋯ 菜单（无权限或身份不对）");
  fireEvent.click(more);
  await waitFor(() => expect(document.querySelector('[data-testid="api-copy"]')).toBeTruthy());
}

describe("接口页角色门控（判据第 3 条 UI 面）", () => {
  function mockRows(items: ApiDef[]) {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      return { ok: true, status: 200, json: async () => (url.includes("/api-definitions")
        ? { items, next_cursor: null }
        : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }

  it("内置表 PROJECT_ADMIN：新建/导入/导出/行内删除全在", async () => {
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal", my_role: "PROJECT_ADMIN" } });
    mockRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row"); // 行到位才谈得上行内按钮
    expect(screen.getByTestId("api-new")).not.toBeNull();
    await openApiMore();
    expect(screen.getByTestId("api-import")).not.toBeNull();
    expect(screen.getByTestId("api-export")).not.toBeNull();
    await openApiRowMenu();
    expect(screen.getByTestId("api-delete")).not.toBeNull();
  });

  it("内置表 READONLY：新建/导入/删除不在 DOM；导出仍显示（api:def:read 命中 *:read）", async () => {
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal", my_role: "READONLY" } });
    mockRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    expect(screen.queryByTestId("api-new")).toBeNull();
    await openApiMore();
    expect(screen.queryByTestId("api-import")).toBeNull();
    expect(screen.getByTestId("api-export")).not.toBeNull();
    // MS 形态：⋯ 菜单里是只读入口（查看用例/查看引用），写操作的圆形图标一个都不在。
    expect(screen.getByTestId("api-row-actions-more")).not.toBeNull();
    expect(screen.queryByTestId("api-run")).toBeNull();
    expect(screen.queryByTestId("api-edit")).toBeNull();
    expect(screen.queryByTestId("api-delete")).toBeNull();
    expect(screen.queryByTestId("api-copy")).toBeNull();
  });

  it("内置表 MEMBER：可新建/导出/复制，但 -*:delete 拒掉行内删除", async () => {
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal", my_role: "MEMBER" } });
    mockRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    expect(screen.getByTestId("api-new")).not.toBeNull();
    await openApiMore();
    expect(screen.getByTestId("api-export")).not.toBeNull();
    // D670 之后「没有 ⋯」不再是「没有删除」的等价说法：MEMBER 有 api:def:create，
    // 行菜单里合法地多一项「复制」。所以这里直接钉契约本身——回收不在。
    await openApiRowMenuForCopy();
    expect(screen.queryByTestId("api-delete")).toBeNull();
    expect(screen.getByTestId("api-copy")).not.toBeNull();
  });

  it("内置表 READONLY + 显式 api:def:create：复制回来、回收仍旧不在（D670 权限门口径）", async () => {
    // 服务端 my_perms 优先（perms.ts:45）：显式补一个 create 位，READONLY 角色名下按钮就该出现；
    // 同时不给 delete，行内删除仍旧不在——同一帧里两个方向都钉住。
    //
    // D670 把这条从「新建按钮」扩到「行内复制」：复制挂的是 api:def:create（后端守的同一个位），
    // 所以补位之后两枚按钮必须一起回来。若哪天有人把复制挂到 api:def:update 上，
    // 这一条会红——那正是「看得见按钮、点了 403」的错位形状。
    useAuth.setState({
      project: { id: "p1", name: "履约", description: null, status: "normal",
        my_role: "READONLY", my_perms: ["*:read", "api:def:create"] },
    });
    mockRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    expect(screen.getByTestId("api-new")).not.toBeNull();
    await openApiRowMenuForCopy();
    expect(screen.getByTestId("api-copy")).not.toBeNull();
    expect(screen.queryByTestId("api-delete")).toBeNull();
  });

  it("D670 无 api:def:create 的角色：行菜单里连「复制」都不渲染（不是置灰）", async () => {
    // 本仓口径：无权限的按钮不渲染。READONLY 既无 create 也无 delete ⇒ 行菜单整个不出现。
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal", my_role: "READONLY" } });
    mockRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    expect(screen.queryByTestId("api-copy")).toBeNull();
    expect(screen.queryByTestId("api-edit")).toBeNull();
    expect(screen.queryByTestId("api-delete")).toBeNull();
  });

  it("D670 回收站里的行不给复制：后端对回收态源直接 404，摆个必失败的按钮是骗人", async () => {
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal", my_role: "PROJECT_ADMIN" } });
    mockRows([def({ status: "recycled" })]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    // 回收站行 = MS 的 trash 按钮组：恢复/彻底删除直接是圆形图标，不挂正常行菜单。
    expect(screen.getByTestId("api-restore")).not.toBeNull();
    expect(screen.getByTestId("api-purge")).not.toBeNull();
    expect(screen.queryByTestId("api-copy")).toBeNull();
    expect(screen.queryByTestId("api-row-actions-more")).toBeNull();
  });
});

// D670 复制的请求体契约。上面的权限用例只钉了「按钮在不在」，没钉「点了发什么」——
// 而这两处最容易在重构里悄悄坏：
//   · 名称留空必须**整个不带 name 键**。后端是 min_length=1，多发一个 "" 就是当场 422，
//     而「- 副本」这个名字的裁量权在后端（两处各拼一份迟早分成两个名字）。
//   · 落点有三态（跟随源 / 未分类 / 指定模块），JSON 里 null 只有一枚，所以「未分类」
//     必须靠 module_set 表达；发 null 会被后端读成「跟随源」，副本留在原模块，
//     而把前端哨兵 "__unfiled__" 直接发出去则会被后端当模块 id 查不到 → 404。
describe("D670 复制接口的请求体契约", () => {
  // 模块树必须给真节点：候选是 flatten(tree) 出来的，树空着就只能选「未分类」，
  // 「指定模块」那条用例会红在「选项不存在」上，而不是红在它要钉的契约上。
  const TREE = [{
    id: "m-sub", parent_id: null, name: "下单", sort: 1, status: "normal", count: 0, children: [],
  }];
  function mockRows(items: ApiDef[]) {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/copy")) {
        return { ok: true, status: 201, json: async () => ({ ...def(), id: "d2", name: "查询订单 - 副本" }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => (url.includes("/api-definitions")
        ? { items, next_cursor: null }
        : { items: [], next_cursor: null, tree: TREE, recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  const bodyOf = (frag: string) => JSON.parse(
    ((global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .find((c) => String(c[0]).includes(frag))?.[1]?.body as string)) as Record<string, unknown>;
  async function openCopyModal(): Promise<void> {
    await openApiRowMenuForCopy();
    fireEvent.click(document.querySelector('[data-testid="api-copy"]') as HTMLElement);
    await screen.findByTestId("api-copy-ok");
  }
  // 选项必须限定在「当前可见的下拉」里取：模块树面板本身也画「下单」，
  // 直接 findByText 会撞上「Found multiple elements」（本仓同型写法见 3023 行）。
  async function pickModule(label: string): Promise<void> {
    const sel = await screen.findByTestId("api-copy-module");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector")!);
    const contents = ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content";
    await waitFor(() => expect(Array.from(document.querySelectorAll(contents))
      .some((n) => (n.textContent ?? "") === label)).toBe(true));
    fireEvent.click(Array.from(document.querySelectorAll(contents))
      .find((n) => (n.textContent ?? "") === label) as Element);
  }

  beforeEach(() => {
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal", my_role: "PROJECT_ADMIN" } });
  });

  it("名称留空 + 跟随源模块 → 只带 project_id/definition_id，三个可选键一个都不发", async () => {
    mockRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    await openCopyModal();
    fireEvent.click(screen.getByTestId("api-copy-ok"));
    await waitFor(() => expect((global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .some((c) => String(c[0]).includes("/api-definitions/d1/copy"))).toBe(true));
    const b = bodyOf("/copy");
    expect(b).toEqual({ project_id: "p1", definition_id: "d1" });
    expect("name" in b).toBe(false);
    expect("module_id" in b).toBe(false);
    expect("module_set" in b).toBe(false);
  });

  it("选「未分类」→ module_set=true + module_id=null，且前端哨兵不许上线路", async () => {
    mockRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    await openCopyModal();
    await pickModule("未分类");
    fireEvent.click(screen.getByTestId("api-copy-ok"));
    await waitFor(() => expect((global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .some((c) => String(c[0]).includes("/api-definitions/d1/copy"))).toBe(true));
    const b = bodyOf("/copy");
    expect(b.module_set).toBe(true);
    expect(b.module_id).toBeNull();
    expect(JSON.stringify(b)).not.toContain("__unfiled__");
  });

  it("填名称 + 指定真实模块 → 三个键都带真值，空白吃掉", async () => {
    mockRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    await openCopyModal();
    fireEvent.change(await screen.findByTestId("api-copy-name"), { target: { value: "  查询订单 v2  " } });
    await pickModule("下单");
    fireEvent.click(screen.getByTestId("api-copy-ok"));
    await waitFor(() => expect((global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .some((c) => String(c[0]).includes("/api-definitions/d1/copy"))).toBe(true));
    const b = bodyOf("/copy");
    expect(b.name).toBe("查询订单 v2");
    expect(b.module_set).toBe(true);
    expect(b.module_id).toBe("m-sub");
  });
});

// ── §11.5.1 违例修复一：详情抽屉的 [编辑] 是权限入口，按 api:def:update 隐藏（不是禁用）──
// 断言的是「不在 DOM」：disabled 的钮点不动但仍在骗人，蓝图明文要的是消失。
describe("详情抽屉 [编辑] 的写权限门（§11.5.1）", () => {
  function mockRows(items: ApiDef[]) {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      return { ok: true, status: 200, json: async () => (url.includes("/api-definitions")
        ? { items, next_cursor: null }
        : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }

  it("READONLY（内置表）：详情里 [编辑] 不在 DOM", async () => {
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal", my_role: "READONLY" } });
    mockRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-row"));
    await screen.findByTestId("api-detail-drawer");
    expect(screen.queryByTestId("detail-edit")).toBeNull();
    // 同帧对照：详情本身进得去（只读可见），缺的只是写入口
    expect(screen.getByTestId("detail-tab-def")).not.toBeNull();
  });

  it("有 api:def:update 的角色：[编辑] 在 DOM 且能打开编辑器", async () => {
    // my_perms 显式只给 update：钉的是「门看 api:def:update 这一位」，不是看 role 字符串
    useAuth.setState({
      project: { id: "p1", name: "履约", description: null, status: "normal",
        my_role: "READONLY", my_perms: ["*:read", "api:def:update"] },
    });
    mockRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-row"));
    const btn = await screen.findByTestId("detail-edit");
    expect(btn.getAttribute("disabled")).toBeNull(); // 是渲染出来的钮，不是 disabled 糊弄
    fireEvent.click(btn);
    // 全屏编辑器（width:100%）里能敲名字的输入框出现 = 编辑器真的开了
    expect(await screen.findByTestId("def-name")).not.toBeNull();
  });

  it("保存钮裁决钉死：新建流程里保存是可达的表单控件（渲染且不禁用）", async () => {
    // 只给 api:def:create 一位。此断言把两种回归钉红：把钮改成「canUpdate 才渲染」
    // （新建的人丢保存）或「可达但 disabled」（§11.5.1 禁止的灰钮糊弄）。
    useAuth.setState({
      project: { id: "p1", name: "履约", description: null, status: "normal",
        my_role: "READONLY", my_perms: ["api:def:create"] },
    });
    mockRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-new"));
    const save = await screen.findByTestId("api-save");
    expect(save.getAttribute("disabled")).toBeNull();
  });
});

// ── D287：新建接口页版式（左档案 / 右请求工作区 / 调试结果）──
// 2026-11-24 截图点名的问题：内容只堆在顶部、下半屏整块死白、字段标签与输入框同色。
// 版式契约钉在 DOM 上：两栏骨架、左栏标题与必填标记、右栏请求定义、参数空态可照做、
// 「断言提示归属断言页签」（旧版把这句话塞在左栏最底下）。
describe("新建接口页版式（D287）", () => {
  function mockEmpty() {
    global.fetch = vi.fn(async () => ({
      ok: true, status: 200,
      json: async () => ({ items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }),
    }) as unknown as Response) as unknown as typeof fetch;
  }

  it("两栏骨架 + 必填标记 + 断言提示落在断言页签", async () => {
    useAuth.setState({
      project: { id: "p1", name: "履约", description: null, status: "normal",
        my_role: "READONLY", my_perms: ["api:def:create"] },
    });
    mockEmpty();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-new"));
    const side = await screen.findByTestId("api-editor-side");
    expect(within(side).getByText("基本信息")).not.toBeNull();
    expect(within(side).getByText("接口名")).not.toBeNull();
    // 必填标记只落在接口名/路径上（路径是展示字段但保存必填，标记与 save() 的校验同源）
    expect(side.querySelectorAll(".tp-field-req")).toHaveLength(2);
    // 断言说明不再挂在左栏最底下
    expect(within(side).queryByText(/断言为空时/)).toBeNull();

    const req = await screen.findByTestId("api-editor-req");
    // D960：右列章节标题对齐 MS「请求参数 / 响应内容 / 其他信息」，旧名「请求定义」改名。
    expect(screen.getByText("请求参数")).not.toBeNull();
    // 参数页签空态：说清这张表是什么、下一步点哪里（旧版只有「暂无」）
    expect(within(req).getByText("还没有参数")).not.toBeNull();
    // 切到断言页签 → 同一句说明在这里出现
    fireEvent.click(within(req).getByRole("tab", { name: /^断言/ }));
    expect(await within(req).findByText(/断言为空时/)).not.toBeNull();
  });

  it("调试结果空态收成一行（不再是居中大空板），Body=none 给可照做的空态", async () => {
    useAuth.setState({
      project: { id: "p1", name: "履约", description: null, status: "normal",
        my_role: "READONLY", my_perms: ["api:def:create"] },
    });
    mockEmpty();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-new"));
    // D729：调试面板现在在 TEST 页签里（四个一级页签：API / TEST / CASE / MOCK）
    fireEvent.click(screen.getByTestId("api-editor-tab-test"));
    const panel = await screen.findByTestId("debug-panel");
    expect(within(panel).getByText("调试结果")).not.toBeNull();
    expect(panel.querySelector(".ant-empty")).toBeNull();
    // 回到 API 页签找请求编辑器的 Body 页签；type=none：给一块「当前不发送请求体」的空态，不是纯白
    fireEvent.click(screen.getByTestId("api-editor-tab-api"));
    fireEvent.click(await screen.findByRole("tab", { name: "请求体" }));
    expect(await screen.findByTestId("req-body-empty")).not.toBeNull();
    expect(screen.getByText("当前不发送请求体")).not.toBeNull();
  });
});

// ── 编辑器里的环境选择：调试用的 envId 必须在编辑界面可见可改 ──────────────
// 旧口径只有列表工具栏有环境下拉，全屏编辑抽屉盖住它，「调试」用的 envId 是一个
// 用户看不见也改不了的盲盒。这里钉两件事：① 抽屉里有独立的选择器；② 调试点的是
// 它当前选中的环境，不是列表页某个陈旧值。
describe("接口编辑器环境选择（与调试 env_id 同源）", () => {
  function mockEnv() {
    const debugBodies: Array<Record<string, unknown>> = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/envs?")) {
        return { ok: true, status: 200, json: async () => ({ items: [
          { id: "e1", project_id: "p1", name: "本地靶场", position: 0, config: {} },
          { id: "e2", project_id: "p1", name: "测试环境", position: 1, config: {} },
        ], next_cursor: null }) } as unknown as Response;
      }
      if (url.includes("/api-debug") && method === "POST") {
        debugBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return { ok: true, status: 200, json: async () => ({
          run_id: "r1", ok: true, passed: false, status: 200, headers: {},
          body_text: "{}", truncated: false, body_size: 2, elapsed_ms: 3,
          error: null, assertions: [], env_name: "测试环境" }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => (
        { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
    return debugBodies;
  }

  it("抽屉里能看到并切换环境；调试请求带的就是这里选中的 env_id", async () => {
    const bodies = mockEnv();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-new"));
    const select = await screen.findByTestId("api-editor-env-select");
    // 第一个环境自动选中（EnvSelect 既有口径），不是空着让人猜
    await waitFor(() => expect(select.textContent).toContain("本地靶场"));
    fireEvent.mouseDown(select.querySelector(".ant-select-selector")!);
    const option = await screen.findByText("测试环境");
    fireEvent.click(option);
    fireEvent.click(screen.getByTestId("api-debug"));
    await waitFor(() => expect(bodies.length).toBe(1));
    expect(bodies[0].env_id).toBe("e2");
  });
});

// ── D69：详情抽屉第三个 Tab「场景引用」（§11.4.3 Tabs [定义][用例(4)][场景引用(2)]）──
// mock 打在 sceneApi.references 上（消费端契约：带 definition_id 的引用查询）；
// 后端 GET /scenario-references 的真实响应只有 items[{scenario_id,scenario_name,step_keys}]
// ——没有「明细隐瞒」字段（该端点自己 require scenario:read，无权是 403 走错误分支），
// 所以这里钉两种必须可区分的空态：items 真空 →「还没有场景引用」；拉失败 → 错误原话+重试。
// 变异钉：① 摘掉 tab 按钮/守卫 → tab 断言红；② 把失败态与真空态渲染成同一种 → 错误态用例红。
describe("接口详情「场景引用」Tab（D69，§11.4.3）", () => {
  function mockRows(items: ApiDef[]) {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      return { ok: true, status: 200, json: async () => (url.includes("/api-definitions")
        ? { items, next_cursor: null }
        : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }

  async function openDetail() {
    mockRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-row"));
    await screen.findByTestId("api-detail-drawer");
  }

  it("tab 存在且能切；切过去才带 definition_id 请求；成功后列出场景与 #/scene/ 链接", async () => {
    const spy = vi.spyOn(sceneApi, "references").mockResolvedValue({
      items: [
        { scenario_id: "s1", scenario_name: "下单主链路", step_keys: ["k1", "k2"] },
        { scenario_id: "s2", scenario_name: "回归集", step_keys: [] },
      ],
    });
    await openDetail();
    // 计数风格与 用例(N) 一致：还没拿到数之前不显示括号
    expect(screen.getByTestId("detail-tab-refs").textContent).toBe("场景引用");
    // 没切 tab 之前不发引用请求（惰性取数，不是开抽屉就全量拉）
    expect(spy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("detail-tab-refs"));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(spy).toHaveBeenCalledWith({ project_id: "p1", definition_id: "d1" });
    // 两条引用都列出来，名字可点（hash 路由 #/scene/:id），命中步骤 key 如实附上
    const refs = await screen.findAllByTestId("detail-ref");
    expect(refs.length).toBe(2);
    expect(refs[0].textContent).toContain("下单主链路");
    expect(refs[0].textContent).toContain("k1、k2");
    expect(refs[0].querySelector("a")?.getAttribute("href")).toBe("#/scene/s1");
    // 拿到数之后 tab 回填计数
    expect(screen.getByTestId("detail-tab-refs").textContent).toBe("场景引用(2)");
    // 「无引用」空态不许混进来
    expect(screen.queryByTestId("detail-refs-empty")).toBeNull();
    spy.mockRestore();
  });

  it("items 真空 → 说「还没有场景引用」并回填 (0)；这不是失败态", async () => {
    const spy = vi.spyOn(sceneApi, "references").mockResolvedValue({ items: [] });
    await openDetail();
    fireEvent.click(screen.getByTestId("detail-tab-refs"));
    const empty = await screen.findByTestId("detail-refs-empty");
    expect(empty.textContent).toContain("还没有场景引用");
    expect(screen.queryByTestId("detail-refs-error")).toBeNull();
    expect(screen.getByTestId("detail-tab-refs").textContent).toBe("场景引用(0)");
    spy.mockRestore();
  });

  it("拉失败（如 403）→ 错误原话 + 重试入口可见，绝不画成「还没有场景引用」", async () => {
    // 「查不到是谁」要说出口：错误态画成空列表就是会让人误删的假安慰（§13 纪律 1）
    const spy = vi.spyOn(sceneApi, "references")
      .mockRejectedValue(new ApiErr("forbidden", "缺少权限：scenario:read", 403));
    await openDetail();
    fireEvent.click(screen.getByTestId("detail-tab-refs"));
    const err = await screen.findByTestId("detail-refs-error");
    expect(err.textContent).toContain("缺少权限：scenario:read");
    expect(screen.queryByTestId("detail-refs-empty")).toBeNull();
    // 失败不回填计数：tab 仍是裸「场景引用」，不装作数过了
    expect(screen.getByTestId("detail-tab-refs").textContent).toBe("场景引用");
    // 重试钮真的再发一次请求（不是死钮）
    expect(spy).toHaveBeenCalledTimes(1);
    fireEvent.click(within(err).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    spy.mockRestore();
  });
});

// ── G14 挂载腿：单接口详情的 MOCK 页签 ─────────────────────────────────────────
// ApiMockTab 自己的测试（api/ApiMockTab.test.tsx）测的是它的绑定面契约；这里只钉**挂载**
// 这一件事，因为挂载坏了组件测试全绿也照样看不见功能：
// ① 把手在（且不加权限条件——缺 mock:mock:read 时组件画 locked 态，藏把手等于说"本仓没这功能"）；
// ② 切过去才渲染面板并取数（惰性，开抽屉不顺手打 mock 请求）；
// ③ 缺读位时把手仍可点、面板画 locked，且一个请求都不发。
describe("接口详情「MOCK」Tab 挂载（G14）", () => {
  function mockRows(items: ApiDef[]) {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      return { ok: true, status: 200, json: async () => (url.includes("/api-definitions")
        ? { items, next_cursor: null }
        : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }

  function urlsHit(fragment: string): number {
    return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => String(c[0]).includes(fragment)).length;
  }

  async function openDetail() {
    mockRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-row"));
    await screen.findByTestId("api-detail-drawer");
  }

  it("把手在；默认不渲染面板也不取数，点下去才渲染并打 by-definition", async () => {
    await openDetail();
    expect(screen.getByTestId("detail-tab-mock").textContent).toBe("MOCK");
    expect(screen.queryByTestId("detail-mock")).toBeNull();
    expect(urlsHit("/mock-rules-by-definition")).toBe(0);
    fireEvent.click(screen.getByTestId("detail-tab-mock"));
    const panel = await screen.findByTestId("detail-mock");
    // 面板里就是那个组件本体（不是另写一份简化表）
    expect(within(panel).getByTestId("apimock-tab")).toBeTruthy();
    await waitFor(() => expect(urlsHit("/mock-rules-by-definition")).toBe(1));
    expect(within(panel).getByTestId("apimock-table")).toBeTruthy();
  });

  it("缺 mock:mock:read：把手仍在且能切，面板画 locked 且不打请求", async () => {
    // my_perms 优先于内置角色表（perms.ts:48），给一份只有接口读写的权限就能演"没有 mock 读位"
    useAuth.setState({ project: { ...PROJECT, my_perms: ["api:def:read", "api:def:update"] } });
    await openDetail();
    fireEvent.click(screen.getByTestId("detail-tab-mock"));
    const panel = await screen.findByTestId("detail-mock");
    expect(within(panel).getByTestId("apimock-no-gate").textContent).toContain("mock:mock:read");
    expect(urlsHit("/mock-rules-by-definition")).toBe(0);
  });
});

// ── D489 详情抽屉「变更记录」Tab（对齐 MS 编辑页右侧的变更记录）─────────────────
// 后端把 owner/module/version 的 id 换成人名，request 整体记并脱敏（test_d489 钉的是后端）。
// 这里只钉前端那三件会独自坏掉的事：
// ① 惰性取数（开抽屉不顺手打 changes）；
// ② **原样画后端换好的名字**——前端若自己再拿 id 去查成员表，画出来就是空（权限上也不许查）；
//    状态走 STATUS_TAG 词表（画 draft 是把数据库摊给人看），request 不进逐项、单独走折叠面板；
// ③ 取失败 ≠ 没改过：错误态与空态必须可区分，错误态给重试且不降级成「暂无变更记录」。
describe("接口详情「变更记录」Tab（D489）", () => {
  const ROWS = {
    total: 2,
    items: [
      {
        id: "c2", seq: 2, action: "api_definition_update", entry: "http",
        actor_id: "u9", actor_name: "张三", ts: "2026-12-11T02:00:00+00:00",
        changes: [
          { field: "name", from: "查询订单", to: "查询订单 v2" },
          { field: "status", from: "draft", to: "complete" },
          { field: "owner_id", from: "李四", to: "张三" },
          { field: "project_public", from: true, to: false },
          { field: "request", from: { method: "GET", url: "http://svc/x" },
            to: { method: "POST", url: "http://svc/login",
                  auth: { type: "basic", config: { password: "已设置" } } } },
        ],
      },
      {
        id: "c1", seq: 1, action: "api_definition_update", entry: "http",
        actor_id: null, actor_name: null, ts: null,
        changes: [{ field: "description", from: null, to: "补了说明" }],
      },
    ],
  };

  // 只有 changes 这一条路会 500：列表照旧 200，否则行都没有，错误态根本没机会画。
  function mockWith(changes: unknown, changesStatus = 200) {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const isChanges = url.includes("/changes");
      const status = isChanges ? changesStatus : 200;
      const json = isChanges
        ? (status >= 400 ? { code: "db_down", message: "库挂了" } : changes)
        : url.includes("/api-definitions")
          ? { items: [def()], next_cursor: null }
          : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} };
      return { ok: status < 400, status, json: async () => json } as unknown as Response;
    }) as unknown as typeof fetch;
  }

  function changesCalls(): string[] {
    return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => String(c[0])).filter((u) => u.includes("/changes"));
  }

  async function openChanges() {
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-row"));
    await screen.findByTestId("api-detail-drawer");
    fireEvent.click(screen.getByTestId("detail-tab-changes"));
    return screen.findByTestId("detail-changes");
  }

  it("把手在且惰性；切过去才按 id 取一次", async () => {
    mockWith(ROWS);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-row"));
    await screen.findByTestId("api-detail-drawer");
    expect(screen.getByTestId("detail-tab-changes").textContent).toBe("变更记录");
    expect(screen.queryByTestId("detail-changes")).toBeNull();
    expect(changesCalls()).toEqual([]);
    await openChanges();
    await waitFor(() => expect(changesCalls().length).toBe(1));
    expect(changesCalls()[0]).toContain("/api-definitions/d1/changes");
    expect(changesCalls()[0]).toContain("project_id=p1");
  });

  it("D817 五列表格：列名照 MS，名字用后端换好的，状态走词表，前后值分格", async () => {
    mockWith(ROWS);
    const panel = await openChanges();
    const table = await within(panel).findByTestId("detail-change-table");
    // 列名与列序逐字照 MS ChangeHistory.vue 的 el-table
    const heads = Array.from(table.querySelectorAll("th")).map((n) => n.textContent);
    expect(heads).toEqual(["操作时间", "操作人", "变更字段", "变更前", "变更后"]);
    // 一条流水一行（rowKey=id），不是「字段：旧 → 新」的卡片列表
    const rows = within(table).getAllByTestId("detail-change-row");
    expect(rows.length).toBe(2);
    const items = await screen.findAllByTestId("detail-change-item");
    // 变更前格 / 变更后格各自只放值（逐条对齐），字段名在「变更字段」列。
    // 第 1 条流水的 5 个字段里 request 走折叠面板，所以两格各 4 个 item；
    // 每个字段在「变更前」和「变更后」格各出现一次，顺序与 changes 一致。
    const cells = rows[0].querySelectorAll('[data-testid="detail-change-item"]');
    expect(Array.from(cells).map((n) => n.textContent))
      .toEqual(["查询订单", "草稿", "李四", "项目公开", "查询订单 v2", "完整", "张三", "私有"]);
    // draft/complete 换成列表同一份词表（草稿 / 完整），不是数据库原值
    expect(items.map((n) => n.textContent)).toContain("草稿");
    // 责任人：后端把 id 换成了人名，前端原样画——这里若自己拿 id 去查成员表，画出来就是空
    // （GET /members 要 ensure_member，非管理员成员根本查不动）。
    expect(items.map((n) => n.textContent)).toContain("李四");
    expect(items.map((n) => n.textContent)).toContain("项目公开");
    // ∅ 是「从来没设过」的口径，不是空字符串
    expect(rows[1].textContent).toContain("补了说明");
    expect(rows[1].querySelector('[data-testid="detail-change-item"]')!.textContent).toBe("∅");
    // 操作人也是后端给的人名；缺失时回落成「系统」而不是空白；时间走 fmtTime 的东八区口径
    expect(within(panel).getAllByTestId("detail-change-action").length).toBe(2);
    expect(panel.textContent).toContain("张三");
    expect(panel.textContent).toContain("系统");
    expect(rows[0].textContent).toContain("2026-12-11 10:00:00");
    // 张三 / 系统 两格分别在操作人列里，不是散在别处
    expect(within(rows[0]).getByTestId("detail-change-actor").textContent).toBe("张三");
    expect(within(rows[1]).getByTestId("detail-change-actor").textContent).toBe("系统");
    // 服务端 total=2 > 当前页 10 条 → 直接说「共 2 条」，这个数字来自服务端 total
    expect(panel.textContent).toContain("共 2 条");
  });

  it("request 不进逐项；折叠面板展开后并排前后两份", async () => {
    mockWith(ROWS);
    const panel = await openChanges();
    await screen.findAllByTestId("detail-change-item");
    // 逐项里出现「请求配置：{...}」这种行是没摊开的信号
    const items = screen.getAllByTestId("detail-change-item").map((n) => n.textContent).join("|");
    expect(items).not.toContain("请求配置");
    const box = within(panel).getByTestId("detail-change-request");
    // 折叠面板默认收起——不展开就断言内容在，测的是 antd 不是我们
    expect(box.textContent).not.toContain("http://svc/login");
    fireEvent.click(within(box).getByText("请求配置改了哪些"));
    await waitFor(() =>
      expect(within(box).getByTestId("detail-change-request-to").textContent)
        .toContain("http://svc/login"));
    const before = within(box).getByTestId("detail-change-request-from").textContent;
    const after = within(box).getByTestId("detail-change-request-to").textContent;
    expect(before).toContain("http://svc/x");
    // 脱敏后的占位照原样画出来：用户看得懂「配过 basic 口令」而读不到口令本身
    expect(after).toContain("已设置");
    // 口径写明白：脱敏发生在存的时候，不是这一层藏起来的
    expect(box.textContent).toContain("存的时候已经脱敏");
  });

  it("空态说清追溯口径；取失败画错误+重试，绝不退化成「暂无变更记录」", async () => {
    mockWith({ items: [], total: 0 });
    let panel = await openChanges();
    const empty = await within(panel).findByTestId("detail-changes-empty");
    expect(empty.textContent).toContain("暂无变更记录");
    expect(empty.textContent).toContain("不会追溯出现");
    expect(within(panel).queryByTestId("detail-changes-error")).toBeNull();

    // 同一个 Tab 换成 500：必须是错误态，且与空态可区分（§13 纪律 1）
    useAuth.setState({ project: { ...PROJECT } });
    mockWith(null, 500);
    cleanup();
    panel = await openChanges();
    const errBox = await within(panel).findByTestId("detail-changes-error");
    expect(errBox.textContent).toContain("库挂了");
    expect(within(panel).queryByTestId("detail-changes-empty")).toBeNull();
    // 重试按钮在，且点下去会再打一次。antd 给两字按钮插了个空格（画成「重 试」），
    // 所以用正则而不是字面量——这是 antd 的画法，不是我们的文案变了。
    expect(changesCalls().length).toBe(1);
    fireEvent.click(within(panel).getByText(/^重\s*试$/));
    await waitFor(() => expect(changesCalls().length).toBe(2));
  });
});

// ── §11.5.1 违例修复二：只读角色顶部横幅（挂在 ProjectGate，所有项目页共用这一份）──
describe("只读横幅（§11.5.1，经 ApiPage→ProjectGate 渲染）", () => {
  function mockRows(items: ApiDef[]) {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      return { ok: true, status: 200, json: async () => (url.includes("/api-definitions")
        ? { items, next_cursor: null }
        : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }

  it("READONLY：横幅出现，文案点出角色与「只读」", async () => {
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal", my_role: "READONLY" } });
    mockRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const banner = await screen.findByTestId("readonly-banner");
    expect(banner.textContent).toContain("READONLY");
    expect(banner.textContent).toContain("只读");
  });

  it("PROJECT_ADMIN：横幅不在 DOM", async () => {
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal", my_role: "PROJECT_ADMIN" } });
    mockRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    expect(screen.queryByTestId("readonly-banner")).toBeNull();
  });

  it("MEMBER：横幅不在 DOM（缺 delete 位不等于只读——单权限位反推会误判的正例）", async () => {
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal", my_role: "MEMBER" } });
    mockRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    expect(screen.queryByTestId("readonly-banner")).toBeNull();
  });
});

// ── D86：回收 409「被场景引用」必须摆到用户面前 ────────────────────────────────
// 后端 services._blocked_definition 把引用者、命中步骤、force 出口全拼进了错误体；
// 旧前端 `catch { /* toast */ }` 把这些全丢了。这里钉三件事：
// ① 409 拦截弹窗点名「场景名」+ 步骤 keys（不是只剩一句 toast）；
// ② reason=missing_scenario_read（明细被隐瞒）→ 照实说需要 scenario:read，且 **不给 force**
//    （后端 services.py:243 对 hidden 连 force 一起拦，摆按钮就是假门）；
// ③ 点 force 的第二步：第二个请求 body 里 force === true —— 用 fetch 调用序列断言，不只看 UI。
// 正对照：200 正常删除仍走通（不带 force 键、success 照常、列表刷新）。
describe("接口回收 409「被场景引用」（D86）", () => {
  const SCENARIOS = [
    { scenario_id: "s1", scenario_name: "下单主链路", step_keys: ["k1", "k2"] },
    { scenario_id: "s2", scenario_name: "回归集", step_keys: ["k9"] },
  ];
  // deleteBehavior：blocked=完整明细 409；hidden=明细被隐瞒 409；
  // ok=直接 200；blocked_then_ok=首次 409、force 重试 200（fullCount 决定 count 是否 > 列出条数）
  function mockDelete(deleteBehavior: "blocked" | "hidden" | "ok" | "blocked_then_ok", fullCount = 2) {
    let deleteTried = 0;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST" && url.includes("/api-definitions/d1/delete")) {
        deleteTried += 1;
        if (deleteBehavior === "ok" || (deleteBehavior === "blocked_then_ok" && deleteTried > 1)) {
          return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response;
        }
        const details = deleteBehavior === "hidden"
          ? { definition_id: "d1", count: 3, scenarios: [], reason: "missing_scenario_read" }
          : { definition_id: "d1", count: fullCount, scenarios: SCENARIOS };
        return { ok: false, status: 409, json: async () => ({
          code: "referenced_by_scenario", message: "该接口的用例被引用，不能回收", details,
        }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => (url.includes("/api-definitions?")
        ? { items: [def()], next_cursor: null }
        : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  function deleteBodies(): Record<string, unknown>[] {
    return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => String(c[0]).includes("/api-definitions/d1/delete"))
      .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
  }
  function listGets(): number {
    return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => String(c[0]).includes("/api-definitions?")).length;
  }
  // motion:false —— rc-motion 的 leave 动画在 jsdom 里不完成，destroyOnHidden 的
  // 弹窗关掉后节点会永远留在 DOM，「force 成功后弹窗关掉」这条断言就测不了。
  function renderApiPage() {
    return render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <MemoryRouter><ApiPage /></MemoryRouter>
      </ConfigProvider>);
  }
  async function confirmRecycle() {
    await openApiRowMenu();
    fireEvent.click(await screen.findByTestId("api-delete"));
    fireEvent.click(await screen.findByRole("button", { name: "放入回收站" }));
  }

  it("409 明细可见：弹窗点名每个引用场景与命中步骤，不是只剩一句 toast", async () => {
    mockDelete("blocked");
    renderApiPage();
    await screen.findByTestId("api-row");
    await confirmRecycle();
    const box = await screen.findByTestId("api-scenario-block");
    expect(box.textContent).toContain("下单主链路");
    expect(box.textContent).toContain("k1、k2");
    expect(box.textContent).toContain("回归集");
    expect(box.textContent).toContain("k9");
    // force 第二步的语义文案（来自后端 message 的口径，不许改）
    expect(box.textContent).toContain("回收不会删除用例");
    expect(box.textContent).toContain("restore 后原样回来");
    // 场景名可点（hash 路由 #/scene/:id），不是死文本
    expect(box.querySelector("a")?.getAttribute("href")).toBe("#/scene/s1");
  });

  it("count 大于列出条数 → 说明「等 N 个场景」（后端只回前 5 条明细）", async () => {
    mockDelete("blocked", 7);
    renderApiPage();
    await screen.findByTestId("api-row");
    await confirmRecycle();
    const box = await screen.findByTestId("api-scenario-block");
    expect(box.textContent).toContain("等 7 个场景");
  });

  it("明细被隐瞒（reason=missing_scenario_read）→ 照实说需要 scenario:read，且不给 force 按钮", async () => {
    mockDelete("hidden");
    renderApiPage();
    await screen.findByTestId("api-row");
    await confirmRecycle();
    const box = await screen.findByTestId("api-scenario-block");
    // 数量照报 + 「明细被隐瞒」说出口，不许退化成「没人引用」
    expect(screen.getByTestId("api-scenario-block-hidden").textContent).toContain("scenario:read");
    expect(box.textContent).toContain("3");
    expect(box.textContent).toContain("未回收场景引用");
    // 后端对 hidden 连 force 一起拦：摆一个按下去仍 409 的按钮是假门，必须压根没有
    expect(screen.queryByTestId("api-scenario-block-force")).toBeNull();
  });

  it("前端半边：无 scenario:read 时哪怕后端回了明细也按 hidden 口径走（notifyChannels 双保险同尺）", async () => {
    // 权限快照可能滞后于服务端：后端按当时的 perms 给了明细，前端这一侧没有
    // scenario:read 仍不许列名字/摆 force（照 notifyChannels.tsx:474 的
    // details_hidden || !maySeeSchedule 双保险口径）。
    useAuth.setState({
      project: { id: "p1", name: "履约", description: null, status: "normal",
        my_role: "READONLY", my_perms: ["api:def:read", "api:def:delete"] },
    });
    mockDelete("blocked");
    renderApiPage();
    await screen.findByTestId("api-row");
    await confirmRecycle();
    await screen.findByTestId("api-scenario-block");
    expect(screen.getByTestId("api-scenario-block-hidden").textContent).toContain("scenario:read");
    // 明细即便到了前端也不列出、更不给 force
    expect(screen.queryByTestId("api-scenario-block-item")).toBeNull();
    expect(screen.queryByTestId("api-scenario-block-force")).toBeNull();
  });

  it("点 [仍要回收] → 第二个请求 body force === true（fetch 调用序列断言）", async () => {
    mockDelete("blocked_then_ok");
    renderApiPage();
    await screen.findByTestId("api-row");
    await confirmRecycle();
    await screen.findByTestId("api-scenario-block");
    fireEvent.click(await screen.findByTestId("api-scenario-block-force"));
    await waitFor(() => expect(deleteBodies().length).toBe(2));
    // 第一步不带 force 键；第二步带 force:true（同一端点、同 project）
    expect("force" in deleteBodies()[0]).toBe(false);
    expect(deleteBodies()[1].force).toBe(true);
    expect(deleteBodies()[1].project_id).toBe("p1");
    // force 成功后弹窗关掉（不是留着让人再点一次）
    await waitFor(() => expect(screen.queryByTestId("api-scenario-block")).toBeNull());
  });

  it("正对照：200 正常删除仍然删成功——body 不带 force、success 照常、列表刷新", async () => {
    const spy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    mockDelete("ok");
    renderApiPage();
    await screen.findByTestId("api-row");
    const before = listGets();
    await confirmRecycle();
    await waitFor(() => expect(deleteBodies().length).toBe(1));
    expect(deleteBodies()[0]).toEqual({ project_id: "p1" });
    // 「已发出 delete 请求」≠「响应已回来」：success toast 在响应 resolve 之后才弹，
    // 满载时这里读到空 spy 是真空窗（延迟探针 40ms 下实测红过）——等 toast 本身。
    await waitFor(() => expect(spy.mock.calls.some((c) => String(c[0]).includes("已放入回收站"))).toBe(true));
    expect(screen.queryByTestId("api-scenario-block")).toBeNull();
    await waitFor(() => expect(listGets()).toBeGreaterThan(before));
    spy.mockRestore();
  });
});

// ── D79 可自决半条：列表补「负责人」「更新时间」两列（蓝图 :1376）────────────────
// 名字来自后端 join app_user 的 owner_name（前端拉成员表换名字在权限上是错的）；
// 时间走 shared/timefmt 的东八区换算——这里钉**具体钟点**而不是形状正则（ledger R68：
// 截 ISO/形状正则对「早 8 小时」完全无感，是「绿但错」的形状）。
// 2026-11-15T03:24:05+00:00 → 东八区只能是 11:24（列宽折秒，与 adbCases 同款口径）。
describe("接口列表「负责人 / 更新时间」两列（D79，蓝图 :1376）", () => {
  function mockRows(items: ApiDef[]) {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      return { ok: true, status: 200, json: async () => (url.includes("/api-definitions")
        ? { items, next_cursor: null }
        : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }

  it("表头两列都在，且按 MS 列序：责任人紧跟请求类型、路径随后，更新时间在状态之前", async () => {
    mockRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    const heads = Array.from(document.querySelectorAll(".ant-table-thead th")).map((th) => th.textContent);
    const iOwner = heads.indexOf("责任人");
    const iUpd = heads.indexOf("更新时间");
    expect(iOwner).toBeGreaterThan(-1);
    expect(iUpd).toBeGreaterThan(-1);
    // MS 首屏列序：请求类型 → 责任人 → 路径 → … → 更新时间 → … → 接口状态
    expect(heads.indexOf("请求类型")).toBeLessThan(iOwner);
    expect(iOwner).toBeLessThan(heads.indexOf("路径"));
    expect(iUpd).toBeGreaterThan(heads.indexOf("路径"));
    expect(iUpd).toBeLessThan(heads.indexOf("接口状态"));
  });

  it("有负责人 → 画后端回填的名字；owner_id 为 null → 画「—」", async () => {
    mockRows([
      def({ id: "d1", name: "有人管", owner_id: "u-owner-1", owner_name: "王五" }),
      def({ id: "d2", name: "没人管", owner_id: null, owner_name: null }),
    ]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    expect((await screen.findAllByTestId("api-row")).length).toBe(2);
    const cells = await screen.findAllByTestId("api-row-owner");
    expect(cells.map((c) => c.textContent)).toEqual(["王五", "—"]);
  });

  it("owner_id 有值但名字查不到（账号已删）→ 说「已删除 <短id>」，绝不画成「—」", async () => {
    // 查不到人 ≠ 没人负责：画「—」会把悬空负责人伪装成空缺（§13 纪律 1）
    mockRows([def({ owner_id: "u-deleted-0123456789", owner_name: null })]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const cell = await screen.findByTestId("api-row-owner");
    expect(cell.textContent).toBe("已删除 u-delete");
  });

  it("updated_at 画成东八区具体钟点：UTC 03:24:05 → 11:24（不是截断的 03:24）", async () => {
    mockRows([def({ updated_at: "2026-11-15T03:24:05+00:00" })]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const cell = await screen.findByTestId("api-row-updated");
    expect(cell.textContent).toBe("2026-11-15 11:24");
  });

  it("updated_at 缺失 → 画「—」，不画假时刻", async () => {
    mockRows([def({ updated_at: null })]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const cell = await screen.findByTestId("api-row-updated");
    expect(cell.textContent).toBe("—");
  });
});

// ── D80：「最近结果」hover 必须带 时间 + 环境（蓝图 :1376）──────────────────────
// 数据通路：GET /runs?subject_id=&size=1 → Badge{at,env} → Tooltip。后端
// _base_out 确实回填 env_name/created_at（execution/services.py `def _base_out` = 110，
// env_name 在 112、created_at 在 114；⚠ 别引 :103-109 —— 那是 _base_out **上面**一段
// 「执行进程中断」的收尾，行号一漂就点到无关代码，实读二字也就白写了）。
// 钉三件事：① 时间走 fmtTime 的具体钟点（R68：形状正则/截断对早 8 小时无感）；
// ② 缺哪个少哪个——env_name/created_at 为 null 时整段不出现，绝不出现「null」字样；
// ③ 徽标文本本身不变（e2e api.spec.mjs:63/96/107 按 toHaveText("200") 认，只许 hover 变胖）。
describe("最近结果 hover 时间与环境（D80，蓝图 :1376）", () => {
  function mockRun(row: Record<string, unknown> | null) {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = url.includes("/runs?")
        ? { items: row ? [row] : [], next_cursor: null }
        : url.includes("/api-definitions")
          ? { items: [def()], next_cursor: null }
          : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} };
      return { ok: true, status: 200, json: async () => json } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  const runRow = {
    id: "r1", subject_type: "api_definition", subject_id: "d1", subject_name: "查询订单",
    env_name: "测试环境", trigger: "debug", status: "passed", status_code: 200, elapsed_ms: 42,
    error: null, created_at: "2026-11-15T03:24:05+00:00", created_by_name: "张三",
  };

  it("hover = 触发词 · 耗时 · 东八区钟点 · 环境；徽标文本仍是状态码", async () => {
    mockRun(runRow);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const badge = await screen.findByTestId("run-badge");
    // e2e 契约先行：hover 变胖不许动徽标文本（api.spec.mjs:96 toHaveText("200")）
    expect(badge.textContent).toBe("200");
    // antd Tooltip：hover 目标元素后文案进 DOM（rc-trigger 异步渲染，findBy 等）
    fireEvent.mouseEnter(badge);
    const tip = await screen.findByText("✎调试 · 42ms · 2026-11-15 11:24 · 测试环境");
    // UTC 03:24:05 → 东八区只能是 11:24（R68 钉具体钟点，不钉形状）
    expect(tip.textContent).toContain("11:24");
  });

  it("env_name/created_at 为 null（不带环境的调试）→ 整段消失，绝不出现「null」字样", async () => {
    mockRun({ ...runRow, env_name: null, created_at: null });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const badge = await screen.findByTestId("run-badge");
    fireEvent.mouseEnter(badge);
    // 精确整串：多一个「 · null」都会红——「环境：null」与编一个假时刻同罪（§13 纪律 1）
    const tip = await screen.findByText("✎调试 · 42ms");
    expect(tip.textContent).not.toContain("null");
  });
});

// ── 第二十六轮：徽标不许自带触发词/状态副本（api.tsx 私有 TRIGGER_LABEL 的三处漂移）──
// 「最近结果」曾在本文件站点外那份 api.tsx 里手写词表，与权威表 shared/runVocab 漂出
// 三种实测病：agent 本页叫「✦Agent」而 runs 页/后端通知模板（notify/template.py）都叫
// Pilot；死键 case 是当年 422 事故（execution/services.py:34-35 R46：后端 pattern 没有
// case）；T9 的 queued/running/cancelled（services.py:23 六态，enqueue/runner 真写）在此
// 画成英文生码。现徽标改吃 TRIGGERS/STATUSES。断言从**导入的词表对象拼期望**——钉死
// runVocab 里的中文常量是 runVocab.test.ts 的职责，本层只钉「api 页真的吃了它」。
describe("最近结果徽标吃 shared/runVocab（私有触发词表已删）", () => {
  function mockRun(row: Record<string, unknown>) {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = url.includes("/runs?")
        ? { items: [row], next_cursor: null }
        : url.includes("/api-definitions")
          ? { items: [def()], next_cursor: null }
          : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} };
      return { ok: true, status: 200, json: async () => json } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  const base = {
    id: "r1", subject_type: "api_definition", subject_id: "d1", subject_name: "查询订单",
    env_name: null, status_code: 200, elapsed_ms: 42, error: null,
    created_at: null, created_by_name: "张三",
  };

  it("trigger=agent → Tooltip 是 runVocab 的 Pilot 词条，旧副本「✦Agent」绝迹", async () => {
    mockRun({ ...base, trigger: "agent", status: "passed" });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const badge = await screen.findByTestId("run-badge");
    fireEvent.mouseEnter(badge);
    // 期望串由 TRIGGERS.agent 拼出：改词表它自动跟着走；api.tsx 退回私有副本即红。
    const tip = await screen.findByText(TRIGGERS.agent.icon + TRIGGERS.agent.label + " · 42ms");
    expect(tip.textContent).not.toContain("Agent");
  });

  it("trigger=webhook（reserved 只裁筛选项，徽标不裁，口径 runVocab.ts:20-24）→ 照词表画，不降级成 ? 生码", async () => {
    mockRun({ ...base, trigger: "webhook", status: "passed" });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const badge = await screen.findByTestId("run-badge");
    fireEvent.mouseEnter(badge);
    const tip = await screen.findByText(TRIGGERS.webhook.icon + TRIGGERS.webhook.label + " · 42ms");
    // 旧副本没有 webhook 键 → 只能画原文；查 SELECTABLE_TRIGGERS 会降级成 "? webhook"。
    expect(tip.textContent).not.toContain("?");
    expect(tip.textContent).not.toBe("webhook · 42ms");
  });

  it("status=queued + status_code null（enqueue 写的半截态）→ 徽标文本与颜色都取自 STATUSES，不再画生码 queued", async () => {
    mockRun({ ...base, trigger: "debug", status: "queued", status_code: null });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const badge = await screen.findByTestId("run-badge");
    expect(badge.textContent).toBe(STATUSES.queued.label);
    expect(badge.textContent).not.toBe("queued");
    // 颜色同源：旧三元只认 passed/failed，queued 落 default 是巧合，不是吃了词表——
    // 钉 ant-tag-<color> 类名，词表改色这里跟着走。
    expect(badge.className).toContain("ant-tag-" + STATUSES.queued.color);
  });
});

// ── D81（[保存为用例] 半条）：详情-定义 Tab 响应面板旁的用例创建入口（蓝图 :1379）──
// 前提逐条对上：dbg != null 才出现（没跑过调试就没有可存的请求，摆死按钮是假门）；
// 无 api:case:create 不渲染（D47 隐藏派）。payload 口径钉 CaseList.save() 新建分支
// 的覆盖层语义：request=null（全继承）、assertions=[]（追加断言真 0 条，
// 「没校验」不许画成「全过」）、dataset_id=null（调试没有数据集概念）。
// 成功后：POST /api-cases 一次 → 自动切「用例」Tab → CaseList 拉列表 → Tab 文案回填 (1)。
describe("详情-定义 Tab [保存为用例]（D81，蓝图 :1379）", () => {
  const DBG = {
    run_id: "r9", ok: true, passed: true, status: 200, headers: {}, body_text: "{}",
    truncated: false, body_size: 2, elapsed_ms: 15, error: null, assertions: [], env_name: null,
  };
  // caseRows：/api-cases GET 返回的行（创建成功后切 Tab 时第二次 GET 给 1 行，
  // 模拟「后端真的多了一条」——Tab 计数从 CaseList.onCount 来，不是前端自加）。
  function mockDetail(caseRows: Array<Record<string, unknown>> = [], defOver: Partial<ApiDef> = {}) {
    let createTried = 0;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api-cases") && method === "GET") {
        return { ok: true, status: 200, json: async () => ({ items: createTried ? caseRows : [], next_cursor: null }) } as unknown as Response;
      }
      if (url.includes("/api-cases") && method === "POST") {
        createTried += 1;
        return { ok: true, status: 200, json: async () => ({ id: "c-new" }) } as unknown as Response;
      }
      if (url.includes("/api-debug")) {
        return { ok: true, status: 200, json: async () => DBG } as unknown as Response;
      }
      if (url.includes("/api-definitions")) {
        return { ok: true, status: 200, json: async () => ({ items: [def(defOver)], next_cursor: null }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => (
        { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
    return () => (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => String(c[0]).includes("/api-cases") && String(c[1]?.method ?? "") === "POST")
      .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
  }
  async function openDetailAndDebug() {
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-row"));
    await screen.findByTestId("api-detail-drawer");
  }

  it("调试前钮不在 DOM；调试后出现；点钮弹预填定义名的 Modal", async () => {
    mockDetail();
    await openDetailAndDebug();
    // 没跑过调试：入口压根不存在（不是 disabled 糊弄）
    expect(screen.queryByTestId("detail-save-case")).toBeNull();
    fireEvent.click(screen.getByTestId("detail-run"));
    const btn = await screen.findByTestId("detail-save-case");
    fireEvent.click(btn);
    const input = await screen.findByTestId("save-case-name");
    // 预填定义名（name 必填 min_length=1，给用户改，不是静默生成）
    expect((input as HTMLInputElement).value).toBe("查询订单");
  });

  it("改名创建 → POST /api-cases 的 body 是全继承口径；自动切用例 Tab 且计数回填 (1)", async () => {
    const caseBodies = mockDetail([{
      id: "c-new", project_id: "p1", definition_id: "d1", name: "已支付订单", priority: "P2",
      request: null, assertions: [], dataset_id: null, sort: 0, status: "normal",
      effective_request: { method: "GET", url: "/order/1" },
    }]);
    await openDetailAndDebug();
    fireEvent.click(screen.getByTestId("detail-run"));
    fireEvent.click(await screen.findByTestId("detail-save-case"));
    const input = await screen.findByTestId("save-case-name");
    fireEvent.change(input, { target: { value: "已支付订单" } });
    fireEvent.click(screen.getByTestId("detail-save-case-ok"));
    await waitFor(() => expect(caseBodies().length).toBe(1));
    const body = caseBodies()[0];
    expect(body).toEqual({
      project_id: "p1", definition_id: "d1", name: "已支付订单", priority: "P2",
      request: null, assertions: [], dataset_id: null,
    });
    // 当场可见：不用手动刷新就落在「用例」Tab，行来自后端 GET，计数来自 CaseList.onCount
    await screen.findByTestId("case-row");
    await waitFor(() => expect(screen.getByTestId("detail-tab-case").textContent).toContain("用例(1)"));
    // 弹窗关掉（不是留着让人再点一次造重复）
    expect(screen.queryByTestId("save-case-modal")).toBeNull();
  });

  it("弹窗文案按接口自带断言数说话：有断言就不许说「未校验」", async () => {
    // 后端把用例断言**追加**在接口断言之后一起判（case_services.py:37-41），不是替换。
    // 所以「追加 0 条」在接口自带断言的场合绝不等于「未校验」——
    // 那是一句假门话（§13 纪律 1），必须按实际条数报。
    mockDetail([], {
      request: { method: "GET", url: "/order/{id}",
        assertions: [{ type: "status", expected: 200 }, { type: "json_path", path: "$.id", expected: "1" }] },
    });
    await openDetailAndDebug();
    fireEvent.click(screen.getByTestId("detail-run"));
    fireEvent.click(await screen.findByTestId("detail-save-case"));
    const modal = await screen.findByTestId("save-case-modal");
    expect(modal.textContent).toContain("接口自带 2 条");
    expect(modal.textContent).toContain("= 2 条");
    expect(modal.textContent).not.toContain("未校验");
  });

  it("接口无自带断言时才说「未校验」——这条是上一条的正对照", async () => {
    mockDetail(); // def() 的 request 是 null → 接口 0 条断言
    await openDetailAndDebug();
    fireEvent.click(screen.getByTestId("detail-run"));
    fireEvent.click(await screen.findByTestId("detail-save-case"));
    const modal = await screen.findByTestId("save-case-modal");
    expect(modal.textContent).toContain("未校验");
    expect(modal.textContent).not.toContain("接口自带");
  });

  // ── D132：「保存为用例」弹窗报的断言条数不剔未启用，而引擎一条都不判 ──
  // 后端 shared/assertions.py:158 对 `enabled is False` 的行 continue——不执行、不产结果行
  // （D78 反假绿语义，test_assertions.py 钉死）。编辑器里 `-assert-enabled-` 开关关掉一行，
  // 它就真不判；弹窗若仍按总行数说「判 N 条」，文案承诺就兑现不了（§13 文案承诺→兑现）。

  it("D132 混合态：关掉一条后「判几条」必须只数启用的，未启用单独点名", async () => {
    mockDetail([], {
      request: { method: "GET", url: "/order/{id}", assertions: [
        { type: "status_code", expected: 200, enabled: true },
        { type: "json_path_equals", path: "$.id", expected: "1", enabled: false },
      ] },
    });
    await openDetailAndDebug();
    fireEvent.click(screen.getByTestId("detail-run"));
    fireEvent.click(await screen.findByTestId("detail-save-case"));
    const modal = await screen.findByTestId("save-case-modal");
    // 旧口径 filter((a)=>a.type) 会数成 2 →「自带 2 条 / = 2 条」。引擎实际只判 1 条，
    // 弹窗必须报 1：只数 enabled !== false 的行。
    expect(modal.textContent).toContain("启用 1 条");
    expect(modal.textContent).toContain("= 1 条");
    expect(modal.textContent).not.toContain("自带 2 条");
    expect(modal.textContent).not.toContain("= 2 条");
    // 未启用的 1 条不许静默吞掉：必须点名「不执行也不判」，否则用户以为它还在兜底。
    expect(modal.textContent).toContain("另有 1 条未启用，引擎不执行也不判");
  });

  it("D132 全关态：接口全是停用断言 = 0 条被引擎判，必须说「未校验」而不是「判 N 条」", async () => {
    mockDetail([], {
      request: { method: "GET", url: "/order/{id}", assertions: [
        { type: "status_code", expected: 200, enabled: false },
        { type: "body_contains", expected: "ok", enabled: false },
      ] },
    });
    await openDetailAndDebug();
    fireEvent.click(screen.getByTestId("detail-run"));
    fireEvent.click(await screen.findByTestId("detail-save-case"));
    const modal = await screen.findByTestId("save-case-modal");
    // 旧口径 defAssertCount=2 → 走「自带 2 条」分支，且 not「未校验」——两头都反了。
    // 引擎逐行 continue，一条都不产结果行，调试面板画「未校验」，弹窗必须同一句话。
    expect(modal.textContent).toContain("启用 0 条");
    expect(modal.textContent).toContain("另有 2 条未启用，引擎不执行也不判");
    expect(modal.textContent).toContain("未校验");
    expect(modal.textContent).not.toContain("自带 2 条");
    expect(modal.textContent).not.toContain("= 2 条");
  });

  it("D132 无停用行时口径不变——老文案「接口自带 N 条」仍在（防把混合态改成唯一态）", async () => {
    mockDetail([], {
      request: { method: "GET", url: "/order/{id}", assertions: [
        { type: "status_code", expected: 200 },
        { type: "json_path_equals", path: "$.id", expected: "1", enabled: true },
      ] },
    });
    await openDetailAndDebug();
    fireEvent.click(screen.getByTestId("detail-run"));
    fireEvent.click(await screen.findByTestId("detail-save-case"));
    const modal = await screen.findByTestId("save-case-modal");
    // 缺键 = 启用（D78），enabled: true 也是启用 → 都计入「自带 2 条」，且不得出现停用句式。
    expect(modal.textContent).toContain("接口自带 2 条");
    expect(modal.textContent).not.toContain("未启用");
  });

  it("名字清空 → 不发请求，出「用例名不能为空」", async () => {
    const caseBodies = mockDetail();
    const warnSpy = vi.spyOn(message, "warning").mockImplementation(() => ({}) as never);
    await openDetailAndDebug();
    fireEvent.click(screen.getByTestId("detail-run"));
    fireEvent.click(await screen.findByTestId("detail-save-case"));
    fireEvent.change(await screen.findByTestId("save-case-name"), { target: { value: "   " } });
    fireEvent.click(screen.getByTestId("detail-save-case-ok"));
    await waitFor(() => expect(warnSpy).toHaveBeenCalled());
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes("用例名不能为空"))).toBe(true);
    expect(caseBodies().length).toBe(0);
    warnSpy.mockRestore();
  });

  it("4xx 诚实路径：后端原话进 toast，弹窗不关（可改名重试）", async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api-cases") && method === "POST") {
        return { ok: false, status: 422, json: async () => ({
          code: "validation_error", message: "用例名重复", details: {} }) } as unknown as Response;
      }
      if (url.includes("/api-debug")) {
        return { ok: true, status: 200, json: async () => DBG } as unknown as Response;
      }
      if (url.includes("/api-definitions")) {
        return { ok: true, status: 200, json: async () => ({ items: [def()], next_cursor: null }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => (
        { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
    const errSpy = vi.spyOn(message, "error").mockImplementation(() => ({}) as never);
    await openDetailAndDebug();
    fireEvent.click(screen.getByTestId("detail-run"));
    fireEvent.click(await screen.findByTestId("detail-save-case"));
    fireEvent.click(await screen.findByTestId("detail-save-case-ok"));
    // client.ts 非 silent 请求自己 toast 后端信封 message（ApiErr.message），这里钉原话到了屏
    await waitFor(() => expect(errSpy).toHaveBeenCalledWith("用例名重复"));
    // 弹窗保持打开：失败不许把用户的名字一起吞掉
    expect(screen.queryByTestId("save-case-modal")).not.toBeNull();
    errSpy.mockRestore();
  });

  it("有 api:debug:run 无 api:case:create：调试成功后入口仍不在 DOM（门独立于调试位，隐藏不是禁用）", async () => {
    // 显式 perms 单独钉这一位：给足 api:debug:run（dbg 会真落成非 null，
    // 「调试过才有钮」这一半闸门已满足），只缺 api:case:create——
    // 若把 canCreateCase 从渲染条件里摘掉，这条必红。
    useAuth.setState({
      project: { id: "p1", name: "履约", description: null, status: "normal",
        my_role: "READONLY", my_perms: ["*:read", "api:debug:run"] },
    });
    mockDetail();
    await openDetailAndDebug();
    fireEvent.click(screen.getByTestId("detail-run"));
    // dbg 确实落成了非 null（调试面板换成有结果的样子）——闸门的另一半已经过了
    await screen.findByText("15 ms");
    expect(screen.queryByTestId("detail-save-case")).toBeNull();
    // 同帧对照：定义 Tab 进得去（只读可见），缺的只是写入口
    expect(screen.getByTestId("detail-def")).not.toBeNull();
  });

  it("有 api:case:create 无 api:def:update：入口照常出现（门看 case:create 位，不看角色串）", async () => {
    useAuth.setState({
      project: { id: "p1", name: "履约", description: null, status: "normal",
        my_role: "READONLY", my_perms: ["*:read", "api:debug:run", "api:case:create"] },
    });
    mockDetail();
    await openDetailAndDebug();
    fireEvent.click(screen.getByTestId("detail-run"));
    expect(await screen.findByTestId("detail-save-case")).not.toBeNull();
    // 同帧反向对照：没有 api:def:update，[编辑] 依旧不在
    expect(screen.queryByTestId("detail-edit")).toBeNull();
  });
});

// ── 第十八轮 D：api.tsx 七个零引用把手补测（审计轴③）───────────────────────────
// 每个把手都钉「行为」而不是「在 DOM」：删除/反转那行 production 代码必须有断言变红。
// 夹具按「错 fixture 陷阱」反推设计：搜索词/用例数按行 id 区分（错误分支给不同可见值），
// 同一 it 里多次 render 之间一律 cleanup()（getByTestId 撞双节点）。
describe("把手行为补测（api-search / api-project / api-clear-selection / def-module / def-public / detail-delete / detail-cases）", () => {
  function node(id: string, name: string, children: ModNode[] = []): ModNode {
    return { id, parent_id: null, name, sort: 0, status: "normal", count: 0, children };
  }
  // 一套全端点 mock：tree 喂模块树与 def-module 选项；cases 只挂在 d5 上
  // （按 URL 里的 definition_id 区分——若 mock 对任何 definition_id 都回同一份，
  // 「请求带错 id」与「Tab 计数写死」都能绿，就是 wrong-fixture 陷阱）。
  function mockFull(opts: {
    items?: ApiDef[]; tree?: ModNode[]; cases?: Array<Record<string, unknown>>;
  }) {
    const { items = [], tree = [], cases = [] } = opts;
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = url.includes("/api-modules")
        ? { tree, recycled: [] }
        : url.includes("/api-cases")
          ? { items: url.includes("definition_id=d5") ? cases : [], next_cursor: null }
          : url.includes("/api-definitions")
            ? { items, next_cursor: null }
            : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} };
      return { ok: true, status: 200, json: async () => json } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  function callsTo(part: string): string[] {
    return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => String(c[0])).filter((u) => u.includes(part));
  }
  function postBodiesTo(part: string): Record<string, unknown>[] {
    return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => String(c[0]).includes(part) && String(c[1]?.method ?? "").toUpperCase() === "POST")
      .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
  }
  function rowBoxes(): HTMLElement[] {
    return Array.from(document.querySelectorAll('.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
  }
  function rowLinks(): HTMLElement[] {
    return Array.from(document.querySelectorAll(".ant-table-tbody .ant-table-row")).map(
      (tr) => tr.querySelector('[data-testid="api-row"]') as HTMLElement);
  }
  // rc-select 的选项渲染在 body 末尾的浮层里；同页可能残留上一个已关的浮层，取最后一个
  function lastDropdown(): HTMLElement {
    const dds = Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden)"));
    return dds[dds.length - 1] as HTMLElement;
  }
  function optionContents(): (string | null)[] {
    return Array.from(lastDropdown().querySelectorAll(".ant-select-item-option-content"))
      .map((n) => n.textContent);
  }
  function clickOption(label: string): void {
    const el = Array.from(lastDropdown().querySelectorAll(".ant-select-item-option-content"))
      .find((n) => n.textContent === label) as HTMLElement;
    fireEvent.click(el);
  }

  it("api-search：打字零请求，Enter/放大镜/清空各提交恰好一条 keyword= 请求；「共 N 条」只跟服务端 total", async () => {
    // D47-b 步4b 契约（替换旧的「本地小写化子串过滤」）：本页不再在浏览器里过滤，
    // 大小写不敏感是后端 SQL LIKE 的性质（桩照抄该契约）。这里钉三件事：
    // ① 打字只动输入框，一条请求都不发；② 提交（Enter/放大镜/清空）各恰好一条请求，
    // keyword 原样（trim 后）上线；③ 「共 N 条」来自服务端 total，不是屏上行数现攒。
    const h = serverMock([
      def({ id: "d1", name: "查询订单", path: "/order/{id}" }),
      def({ id: "d2", name: "创建支付单", path: "/pay/create" }),
      def({ id: "d3", name: "退款查询 REFUND", path: "/refund/query" }),
    ]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    expect((await screen.findAllByTestId("api-row")).length).toBe(3);
    const search = screen.getByTestId("api-search");
    // 把手是 type=search 的输入框本体（data-testid 挂在 Input.Search 上穿透到 input）
    expect(search.tagName).toBe("INPUT");
    expect(search.getAttribute("placeholder")).toBe("搜索接口名称/路径/标签/描述");
    expect(search.closest(".ant-input-search")).not.toBeNull();
    const base = h.listUrls.length;
    // ① 打字 = 零请求（这是与服务端契约最硬的一条腿：打字若仍本地过滤，行集当场就红）
    fireEvent.change(search, { target: { value: " 查询 " } });
    await new Promise((r) => setTimeout(r, 120));
    expect(h.listUrls.length).toBe(base);
    expect(screen.getAllByTestId("api-row")).toHaveLength(3); // 行集纹丝不动
    // ② Enter 提交恰好一条，keyword 带着原样（trim 掉两端空白）上线
    pressEnter(search);
    await waitFor(() => expect(h.listUrls.length).toBe(base + 1));
    expect(lastListQ(h).get("keyword")).toBe("查询");
    expect(lastListQ(h).get("current")).toBe("1");
    await waitFor(() => expect(screen.getAllByTestId("api-row")).toHaveLength(2));
    // 「共 2 条」出自 total；旧的游标脚注「后面还有没取的」随页码模式一起退役
    expect(screen.getByTestId("list-pager").textContent).toContain("共 2 条");
    expect(document.body.textContent).not.toContain("后面还有没取的");
    // 大写路径词提交：浏览器不再小写化，但 keyword 照原样上线（大小写是后端的事）
    fireEvent.change(search, { target: { value: "/PAY/" } });
    const at = h.listUrls.length;
    pressEnter(search);
    await waitFor(() => expect(h.listUrls.length).toBe(at + 1));
    expect(lastListQ(h).get("keyword")).toBe("/PAY/");
    await waitFor(() => expect(screen.getAllByTestId("api-row")).toHaveLength(1));
    // ③ 放大镜钮 = 另一个提交口。词换成大写 REFUND（**新值才必然触发请求**——提交同值会被
    // React 合并，那是「筛选没变」的正确行为，不是提交口失灵）。大写原样上线：
    // 浏览器不再小写化，大小写不敏感是后端 SQL LIKE 的性质。
    fireEvent.change(search, { target: { value: "REFUND" } });
    const icon = (search.closest(".ant-input-search") as HTMLElement)
      .querySelector(".ant-input-search-button") as HTMLElement;
    const at2 = h.listUrls.length;
    fireEvent.click(icon);
    await waitFor(() => expect(h.listUrls.length).toBe(at2 + 1));
    expect(lastListQ(h).get("keyword")).toBe("REFUND");
    await waitFor(() => expect(screen.getAllByTestId("api-row")).toHaveLength(1));
    // ④ allowClear 清空也是提交口：一条不带 keyword 的请求，全量 + 「共 3 条」回来
    const at3 = h.listUrls.length;
    const wrap = search.closest(".ant-input-affix-wrapper") as HTMLElement;
    const clearIcon = wrap.querySelector(".ant-input-clear-icon");
    expect(clearIcon).not.toBeNull();
    fireEvent.click(clearIcon!);
    await waitFor(() => expect((search as HTMLInputElement).value).toBe(""));
    await waitFor(() => expect(h.listUrls.length).toBe(at3 + 1));
    expect(lastListQ(h).has("keyword")).toBe(false);
    await waitFor(() => expect(screen.getAllByTestId("api-row")).toHaveLength(3));
    expect(screen.getByTestId("list-pager").textContent).toContain("共 3 条");
    // ⑤ 纯空白提交 = 提交「不过滤」：生效关键词本来就是空，kw 同值合并 → 零新请求、
    // 永不上线 keyword（若空白被当成关键词拼进参数，这里的「has=false」与上一条一起兜住）
    fireEvent.change(search, { target: { value: "   " } });
    const at5 = h.listUrls.length;
    pressEnter(search);
    await new Promise((r) => setTimeout(r, 120));
    expect(h.listUrls.length).toBe(at5);
    expect(lastListQ(h).has("keyword")).toBe(false);
  });

  it("api-project：页面里不再复制一份项目名（顶栏项目切换器就是唯一一处）", async () => {
    // 2026-11-26 页头撤掉后，右上那枚「演示商城」Tag 一并去掉：它画的是当前项目，
    // 而顶栏切换器已经在画同一个名字——两处并列只会让人以为是两个不同的东西。
    mockFull({ items: [def()] });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    expect(screen.queryByTestId("api-project")).toBeNull();
  });

  it("bulk-clear：点「取消选择」批量分组整体消失、行复选框归零；再勾还能回来（不是点坏页面）", async () => {
    mockFull({ items: [def({ id: "d1" }), def({ id: "d2", name: "创建订单" }), def({ id: "d3", name: "取消订单" })] });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    fireEvent.click(rowBoxes()[0]);
    fireEvent.click(rowBoxes()[2]);
    expect((await openBatchMenu()).textContent).toContain("批量处理（选中 2 项）");
    const clear = screen.getByTestId("bulk-clear");
    expect(clear.textContent).toBe("取消选择");
    fireEvent.click(clear);
    // 整组批量项消失（不是「已选 0 项」空转）：标题、[导出选中]、本项一起没
    await waitFor(() => expect(screen.queryByTestId("api-batch-bar")).toBeNull());
    expect(screen.queryByTestId("bulk-clear")).toBeNull();
    expect(screen.queryByTestId("api-export-selected")).toBeNull();
    // selected 状态真的清空（rowSelection 受控回填），不是只把菜单藏了
    expect(rowBoxes().map((b) => (b as HTMLInputElement).checked)).toEqual([false, false, false]);
    // 正对照：清空不是把勾选功能点坏——再勾 1 条，批量分组与 [导出选中] 复原
    fireEvent.click(rowBoxes()[1]);
    await openBatchMenu();
    expect(screen.getByTestId("api-export-selected")).not.toBeNull();
  });

  it("def-module：选项 = flatten(tree)（子模块缩进在内）；选中后随 [保存] 以 module_id 进 POST body", async () => {
    mockFull({ tree: [node("m-a", "订单域"), node("m-b", "结算域"), node("m-c", "对账", [node("m-c-1", "日切")])] });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("page-api");
    fireEvent.click(await screen.findByTestId("api-new"));
    const sel = await screen.findByTestId("def-module");
    // value={form.module_id ?? undefined}：未选模块的新建画 placeholder「未分类」
    expect(sel.querySelector(".ant-select-selection-item")).toBeNull();
    expect(sel.querySelector(".ant-select-selection-placeholder")?.textContent).toBe("未分类");
    // 选项来自页面自己 load 回来的那棵树（flatten 摊平、层级用全角空格缩进）
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector")!);
    await waitFor(() => expect(optionContents()).toEqual(["订单域", "结算域", "对账", "　日切"]));
    clickOption("结算域");
    // 选中回填选择框 = value 真的经 form.module_id 流进 Select
    await waitFor(() => expect(sel.querySelector(".ant-select-selection-item")?.textContent).toBe("结算域"));
    // 名与路径必填：填上才发得出新建 POST（223-226 的新建分支）
    fireEvent.change(screen.getByTestId("def-name"), { target: { value: "新接口" } });
    fireEvent.change(screen.getByTestId("def-path"), { target: { value: "/x" } });
    fireEvent.click(screen.getByTestId("api-save"));
    await waitFor(() => expect(postBodiesTo("/api-definitions").length).toBe(1));
    expect(postBodiesTo("/api-definitions")[0])
      .toMatchObject({ project_id: "p1", name: "新接口", path: "/x", module_id: "m-b" });
  });

  it("def-module allowClear：清空回落「未分类」，保存 body 的 module_id 是 null（键在、值为 null）", async () => {
    mockFull({ tree: [node("m-a", "订单域"), node("m-b", "结算域")] });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("page-api");
    fireEvent.click(await screen.findByTestId("api-new"));
    const sel = await screen.findByTestId("def-module");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector")!);
    await waitFor(() => expect(optionContents()).toEqual(["订单域", "结算域"]));
    clickOption("结算域");
    await waitFor(() => expect(sel.querySelector(".ant-select-selection-item")?.textContent).toBe("结算域"));
    // allowClear：rc-select 的清空钮在有值时挂 .ant-select-clear，mousedown 触发 onChange(undefined)
    fireEvent.mouseEnter(sel);
    await waitFor(() => expect(sel.querySelector(".ant-select-clear")).not.toBeNull());
    fireEvent.mouseDown(sel.querySelector(".ant-select-clear")!);
    await waitFor(() => expect(sel.querySelector(".ant-select-selection-item")).toBeNull());
    expect(sel.querySelector(".ant-select-selection-placeholder")?.textContent).toBe("未分类");
    fireEvent.change(screen.getByTestId("def-name"), { target: { value: "未分类接口" } });
    fireEvent.change(screen.getByTestId("def-path"), { target: { value: "/y" } });
    fireEvent.click(screen.getByTestId("api-save"));
    await waitFor(() => expect(postBodiesTo("/api-definitions").length).toBe(1));
    const body = postBodiesTo("/api-definitions")[0];
    // v ?? null：清掉「?? null」后 module_id 成 undefined，JSON 序列化键整个消失 → 这条先红
    expect("module_id" in body).toBe(true);
    expect(body.module_id).toBeNull();
  });

  it("def-module 编辑回填：既有接口 module_id=m-b 经详情 [编辑] 打开编辑器，选择框直接画模块名「结算域」", async () => {
    // 杀 AP14：删掉 476 行 value={form.module_id ?? undefined}（受控值失联）后，
    // 编辑既有接口时选择框回落到 placeholder「未分类」——新建流 module_id 起步就是
    // null，两条既有 def-module 测试永远看不到这条回填，正是本条要补的洞。
    mockFull({
      items: [def({ id: "d9", name: "既有结算接口", module_id: "m-b" })],
      tree: [node("m-a", "订单域"), node("m-b", "结算域")],
    });
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <MemoryRouter><ApiPage /></MemoryRouter>
      </ConfigProvider>);
    await screen.findByTestId("api-row");
    // 编辑既有定义的路：行 → 详情抽屉 → [编辑] → 编辑器（def-name 在场）
    fireEvent.click(screen.getByTestId("api-row"));
    await screen.findByTestId("api-detail-drawer");
    fireEvent.click(await screen.findByTestId("detail-edit"));
    const nameInput = await screen.findByTestId("def-name");
    // 同帧对照：表单回填整条链走通（name 也来自 target），排除「编辑器压根没开」假阳性
    expect((nameInput as HTMLInputElement).value).toBe("既有结算接口");
    const sel = await screen.findByTestId("def-module");
    // 受控 value 命中 flatten(tree) 的选项 → 选择框画 label「结算域」而不是 id 或空
    await waitFor(() => expect(sel.querySelector(".ant-select-selection-item")?.textContent).toBe("结算域"));
    // placeholder 不许同时在场：未回填时这里会是「未分类」
    expect(sel.querySelector(".ant-select-selection-placeholder")?.textContent).not.toBe("未分类");
  });

  it("def-public：编辑既有接口整块不在 DOM；新建流初值 checked，点掉后以 project_public:false 入 POST", async () => {
    mockFull({ items: [def({ id: "d9", name: "私有接口", project_public: false })] });
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <MemoryRouter><ApiPage /></MemoryRouter>
      </ConfigProvider>);
    await screen.findByTestId("api-row");
    // editing !== "new"：编辑器开了（def-name 在）但开关整块不在（479 行的 editing === "new" 门）
    fireEvent.click(screen.getByTestId("api-row"));
    await screen.findByTestId("api-detail-drawer");
    fireEvent.click(await screen.findByTestId("detail-edit"));
    await screen.findByTestId("def-name");
    expect(screen.queryByTestId("def-public")).toBeNull();
    // 新建流：出现且初值 checked（form.project_public 缺省 true 经 checked= 画出）
    cleanup();
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <MemoryRouter><ApiPage /></MemoryRouter>
      </ConfigProvider>);
    fireEvent.click(await screen.findByTestId("api-new"));
    const sw = await screen.findByTestId("def-public");
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(sw.className).toContain("ant-switch-checked");
    // 点一下：受控 checked 跟着 form.project_public 翻转（摘 checked= 或反转 onChange 都红）
    fireEvent.click(sw);
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    expect(sw.className).not.toContain("ant-switch-checked");
    // 状态进 payload：关掉后创建 → body 里 project_public 是 false（不是 true、不是缺键）
    fireEvent.change(screen.getByTestId("def-name"), { target: { value: "私有新接口" } });
    fireEvent.change(screen.getByTestId("def-path"), { target: { value: "/p" } });
    fireEvent.click(screen.getByTestId("api-save"));
    await waitFor(() => expect(postBodiesTo("/api-definitions").length).toBe(1));
    expect(postBodiesTo("/api-definitions")[0])
      .toMatchObject({ project_id: "p1", name: "私有新接口", project_public: false });
  });

  it("detail-delete：详情抽屉 [回收站] 走二次确认 → POST /api-definitions/d7/delete 带 project 不带 force，成功后抽屉关；MEMBER 无此入口", async () => {
    const spy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    const renderApi = () => render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <MemoryRouter><ApiPage /></MemoryRouter>
      </ConfigProvider>);
    mockFull({ items: [def({ id: "d7", name: "待回收接口" })] });
    renderApi();
    await screen.findByTestId("api-row");
    fireEvent.click(screen.getByTestId("api-row"));
    await screen.findByTestId("api-detail-drawer");
    const del = await screen.findByTestId("detail-delete");
    expect(del.textContent).toBe("回收站");
    fireEvent.click(del);
    // 与列表侧同一个 removeDef 二次确认（Modal.confirm okText），不是点下即删
    fireEvent.click(await screen.findByRole("button", { name: "放入回收站" }));
    await waitFor(() => expect(postBodiesTo("/api-definitions/d7/delete").length).toBe(1));
    // body 恰好 {project_id}：不带 force（force 只许从 409 拦截弹窗进来）
    expect(postBodiesTo("/api-definitions/d7/delete")[0]).toEqual({ project_id: "p1" });
    // 成功回执 + 抽屉关掉（doRemoveDef 的 detail?.id === d.id → setDetail(null)）
    await waitFor(() => expect(spy.mock.calls.some((c) => String(c[0]).includes("已放入回收站"))).toBe(true));
    await waitFor(() => expect(screen.queryByTestId("api-detail-drawer")).toBeNull());
    spy.mockRestore();
    // 门控同帧对照：MEMBER（内置表 -*:delete 拒 delete、update 仍放行）详情里没这个钮，
    // 但 [编辑] 在——钉的是 524 行 canDelete 这一位，不是整个 extra 区。
    cleanup();
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal", my_role: "MEMBER" } });
    renderApi();
    await screen.findByTestId("api-row");
    fireEvent.click(screen.getByTestId("api-row"));
    await screen.findByTestId("api-detail-drawer");
    expect(screen.queryByTestId("detail-delete")).toBeNull();
    expect(screen.getByTestId("detail-edit")).not.toBeNull();
  });

  it("detail-cases：切「用例(N)」Tab 才带 definition_id 拉 /api-cases；行数与 Tab 计数跟真实数据走", async () => {
    mockFull({
      items: [def({ id: "d5", name: "带用例的接口" }), def({ id: "d6", name: "没用例的接口" })],
      cases: [
        { id: "c1", project_id: "p1", definition_id: "d5", name: "正常下单", priority: "P0",
          request: null, assertions: [], dataset_id: null, sort: 0, status: "normal" },
        { id: "c2", project_id: "p1", definition_id: "d5", name: "重复下单", priority: "P1",
          request: null, assertions: [], dataset_id: null, sort: 1, status: "normal" },
      ],
    });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    // 没开抽屉没切 Tab：一条 /api-cases 都不发（tab === "case" 守卫 + CaseList 惰性挂载）
    expect(callsTo("/api-cases").length).toBe(0);
    // 先开没用例的 d6：计数是后端给的真实 0（写死/从列表长度反推都会在这红）
    fireEvent.click(rowLinks()[1]);
    await screen.findByTestId("api-detail-drawer");
    fireEvent.click(screen.getByTestId("detail-tab-case"));
    await waitFor(() => expect(screen.getByTestId("detail-tab-case").textContent).toBe("用例(0)"));
    const panel = screen.getByTestId("detail-cases");
    expect(within(panel).queryAllByTestId("case-row").length).toBe(0);
    expect(callsTo("/api-cases")[0]).toContain("definition_id=d6");
    // 换 d5：行、计数、请求参数三处一起跟到「d5 有 2 条」
    fireEvent.click(rowLinks()[0]);
    await waitFor(() => expect(screen.getByTestId("detail-tab-case").textContent).toBe("用例(2)"));
    const p5 = screen.getByTestId("detail-cases");
    expect(within(p5).getAllByTestId("case-row").map((r) => r.textContent)).toEqual(["正常下单", "重复下单"]);
    // 参数化取数：两条 GET 各带自己的 definition_id（def.id 被换成别的值这红）
    expect(callsTo("/api-cases").length).toBe(2);
    expect(callsTo("/api-cases").some((u) => u.includes("definition_id=d5"))).toBe(true);
  });

  // D365：接口用例侧「转压测」的派发腿。case 行只有 effective_request 可执行时
  // 才露按钮；点击发 source_type=api_case 的 convert 请求，回执把丢弃项摊开。
  it("detail-cases：可执行用例露「转压测」→ 发 api_case convert、丢弃项逐条回显；无 performance:case:create 不渲染", async () => {
    const convertBodies: Record<string, unknown>[] = [];
    const perfCase = {
      id: "pc1", project_id: "p1", name: "正常下单（压测）", method: "GET", url: "/order/1",
      headers: [] as string[][], body: { type: "none", content: null }, assertions: [],
      concurrency: 10, duration_seconds: 5, ramp_up_seconds: 0, think_time_seconds: 0,
      timeout_ms: 10000, env_id: null, tags: [], description: null, status: "normal",
      project_public: true,
    };
    mockFull({
      items: [def({ id: "d5", name: "带用例的接口" })],
      cases: [{
        id: "c1", project_id: "p1", definition_id: "d5", name: "正常下单", priority: "P0",
        request: null, assertions: [], dataset_id: null, sort: 0, status: "normal",
        extractors: [], effective_request: { method: "GET", url: "/order/1" },
      }],
    });
    // 覆写 fetch：保留 mockFull 行为，另把 convert 端点打桩并记录 body
    const base = global.fetch as ReturnType<typeof vi.fn>;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/performance-cases/convert")) {
        convertBodies.push(JSON.parse(String(init?.body)));
        return { ok: true, status: 201, json: async () => ({
          perf_case: perfCase, source: { kind: "api_case", id: "c1", name: "正常下单" },
          discarded: [{ field: "assertions", reason: "按口径不搬断言（压测看吞吐/时延，不看逐条断言）" }],
        }) } as unknown as Response;
      }
      return base(input, init);
    }) as unknown as typeof fetch;

    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    fireEvent.click(rowLinks()[0]);
    await screen.findByTestId("api-detail-drawer");
    fireEvent.click(screen.getByTestId("detail-tab-case"));
    // CaseList 的行操作已合并成「运行 + ⋯」（2026-12-03 交互规范 §3）：转压测在菜单里，先展开
    fireEvent.click(await screen.findByTestId("case-row-actions-more"));
    const btn = await screen.findByTestId("case-convert-perf-c1");
    fireEvent.click(btn);
    await screen.findByTestId("case-convert-case");
    expect(screen.getByTestId("case-convert-case").textContent).toContain("正常下单（压测）");
    expect(screen.getByTestId("case-convert-discard-0").textContent).toContain("assertions");
    expect(convertBodies.length).toBe(1);
    expect(convertBodies[0]).toEqual({
      project_id: "p1", source_type: "api_case", source_id: "c1",
    });

    // 门控对照：显式 my_perms 只给读位（无 performance:case:create）→ 按钮整条不渲染。
    // 不用 my_role="MEMBER" 那条内置表：MEMBER 的 "*" 会放行 performance:case:create，判不出门控。
    cleanup();
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal", my_role: "MEMBER", my_perms: ["*:read"] } });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    fireEvent.click(rowLinks()[0]);
    await screen.findByTestId("api-detail-drawer");
    fireEvent.click(screen.getByTestId("detail-tab-case"));
    await screen.findByTestId("case-row");
    expect(screen.queryByTestId("case-convert-perf-c1")).toBeNull();
  });

  // ── 第五道差集（前端 fixture ↔ 后端 ApiDefinitionOut）：模块列 Tag 的「有值」分支 ──
  // 上面 :1135 那条带 module_id=m-b 的行断的是**编辑器选择框回填**，不是列——api.tsx:450-452
  // 的 truthy 分支（<Tag>{moduleName.get(id) ?? "已回收模块"}</Tag>）全文件没钉过。
  // 行锁定走 tr[data-row-key]（rowKey="id"，api.tsx:419），防「模块名恰好画在侧栏树」的假绿。
  it("模块列：module_id=m-b 且树里有 → 列画「结算域」；树里查不到的 id → 画「已回收模块」，都不画裸 id", async () => {
    mockFull({
      items: [
        def({ id: "d1", name: "有主接口", module_id: "m-b" }),
        def({ id: "d2", name: "孤儿接口", module_id: "m-zombie" }),
      ],
      // 树刻意非空：树为空时空 map 也能碰出回落文案，钉不出「查不到」这个语义
      tree: [node("m-a", "订单域"), node("m-b", "结算域")],
    });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    const tr = (id: string) => {
      const el = document.querySelector<HTMLElement>('tr[data-row-key="' + id + '"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    };
    // ① 命中：列画模块名，不是 id（侧栏树也有「结算域」，必须 within 行才不是假绿）
    expect(within(tr("d1")).getByText("结算域")).not.toBeNull();
    expect(tr("d1").textContent).not.toContain("m-b");
    // ② 查不到：回落「已回收模块」——模块被回收后列表不许画裸 uuid
    expect(within(tr("d2")).getByText("已回收模块")).not.toBeNull();
    expect(tr("d2").textContent).not.toContain("m-zombie");
  });
});

// 第八道差集第二十三轮（api.tsx）：本页取数是 silent:true 且 catch 里只有一句
// 「toast 已在 client 里弹」——那句注释本身就是假话，接口列表 500 后页面只剩
// 「还没有接口，点右上角新建」，把挂掉的请求演成实测零条。脚注同病：Page 没有 total
// （api.ts:76），只取一页 size=200 却写「共 N 条」。
// D47-b 步4b：脚注的账由服务端 total（ListPager）接手；「共」字有了后端作证。
// 失败语义换页码档：陈旧行 + 新 current 同屏 = 两把尺子量同一页，失败必须清行清 total
// （旧「失败不清行」的世界随本地过滤一起退役）。变异：catch 不 setDefs([]) → 第二、三条红。
describe("接口列表取数失败摊开说 + 「共 N 条」由服务端 total 作证", () => {
  function mockList(opts: { fail?: boolean } = {}): void {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api-definitions") && opts.fail) {
        return { ok: false, status: 500,
          json: async () => ({ code: "db_error", message: "接口库挂了", details: null }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => (url.includes("/api-definitions")
        ? { items: [def(), def({ id: "d2", name: "退款登记" })], next_cursor: null, total: 45 }
        : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  async function twoRows(): Promise<void> {
    await waitFor(() => expect(screen.getAllByTestId("api-row")).toHaveLength(2));
  }

  it("首屏 500：Alert 带后端原文，空态改口，脚注不报数", async () => {
    mockList({ fail: true });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const alert = await screen.findByTestId("api-def-load-error");
    expect(document.body.textContent).toContain("接口库挂了");
    expect(document.body.textContent).toContain("接口列表没取到");
    expect(document.body.textContent).not.toContain("还没有接口，点右上角新建");
    expect(document.body.textContent).toContain("本次列表加载失败，本行计数不作数");
    // 失败也没有 total：分页器整块不渲染，不许挂假「共 0 条」
    expect(screen.queryByTestId("list-pager")).toBeNull();
    // 不给 ×：关掉这条 = 空态改口成「还没有接口」，把挂掉的请求演成实测零条
    expect(alert.querySelector(".ant-alert-close-icon")).toBeNull();
  });

  it("点 [刷新] 挂了：清行清 total（页码模式不留两把尺子），Alert 与「计数不作数」都在", async () => {
    // 页码模式（D47-b）：陈旧行 + 新 current 同屏就是「我在第几页」的两把尺子，
    // 与后端禁 cursor+current 同罪——失败清行，故障仍由 Alert + 空态改口摊开说。
    mockList();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await twoRows();
    expect(screen.getByTestId("list-pager").textContent).toContain("共 45 条");
    global.fetch = vi.fn(async () => ({
      ok: false, status: 500,
      json: async () => ({ code: "db_error", message: "接口库挂了", details: null }),
    })) as unknown as typeof fetch;
    fireEvent.click(screen.getByTestId("api-reload"));
    await screen.findByTestId("api-def-load-error");
    expect(screen.queryByTestId("api-row")).toBeNull();
    expect(document.body.textContent).toContain("本次列表加载失败，本行计数不作数");
    expect(screen.queryByTestId("list-pager")).toBeNull(); // 陈旧「共 45 条」不留在空表下
    expect(document.body.textContent).toContain("接口列表没取到");
  });

  it("「共 45 条」来自响应 total 而不是屏上行数；成功路径脚注不再报本地计数", async () => {
    // 45 vs 屏上 2 行：数字对不上正是「total 只从响应来、不由行数现攒」的证明；
    // 旧的「本页取到 N 条（单页上限 200，后面还有没取的）」整句退役——页码模式下
    // 下一页永远点得到，那半句是假话。
    mockList();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await twoRows();
    expect(screen.getByTestId("list-pager").textContent).toContain("共 45 条");
    expect(document.body.textContent).not.toContain("单页上限 200");
    expect(document.body.textContent).not.toContain("后面还有没取的");
    expect(document.body.textContent).not.toContain("共 2 条"); // 本地行数不许冒充「共」
  });
});

// ── 第二十六轮：文案承诺 → 兑现 差集四处（本文件逐站钉死）───────────────────────
// (A) 徽标 silent catch 留空 → 「没取到」被 BadgeCell 画成肯定的「未运行」（故障演成缺席）；
// (B) 空态「点右上角新建」指着一个 canCreate=false 时压根不在 DOM 的钮；
//     （D417 续注：那整句指路话已随 D417 从 api.tsx 退役——first 分支现在是「还没有接口」
//     + 空态自带 api-new-empty 真钮，无权限分支整句逐字保留。下方站点 B 的 it 钉的
//     正是无权限腿：诚实句在、钮与指路话都不在。）
// (C) 详情「仅自己可见」与 visibility.py:13-25（项目管理员全见私有行）相反；
// (D) removeDef 承诺「点名是哪些场景」，services.py:236 hidden 分支只报数不点名。
// 变异即回退各站点那一处字面量，对应 it 必须红（B 站点的字面量现为无权限分支整句）。

describe("行徽标「运行记录没取到」与「未运行」分两句话（R26 站点 A）", () => {
  // 按 subject_id 分路由：d1 可整体失败（reject=网络/异常；500=回 5xx），d2 恒真空。
  // 失败行与真空行同屏，才能钉「两种空态可区分」不是各测各的。
  function mockRuns(d1Mode: "reject" | "500") {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/runs?")) {
        if (url.includes("subject_id=d1")) {
          if (d1Mode === "reject") throw new Error("network down");
          return { ok: false, status: 500,
            json: async () => ({ code: "db_error", message: "运行库挂了", details: null }) } as unknown as Response;
        }
        return { ok: true, status: 200,
          json: async () => ({ items: [], next_cursor: null }) } as unknown as Response;
      }
      if (url.includes("/api-definitions")) {
        return { ok: true, status: 200, json: async () => ({
          items: [def({ id: "d1", name: "取数失败行" }), def({ id: "d2", name: "真空行" })],
          next_cursor: null }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => (
        { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }

  it("某行 /runs 请求失败 → 该行改口「运行记录没取到」且不是 run-badge；真空行仍说「未运行」", async () => {
    mockRuns("reject");
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const rows = await screen.findAllByTestId("api-row");
    expect(rows.map((r) => r.textContent)).toEqual(["取数失败行", "真空行"]);
    const unk = await screen.findByTestId("run-badge-unknown");
    // 整串钉死「运行记录没取到」：回退 BadgeCell 的 unknown 分支或 catch 里的落态，本条必红
    expect(unk.textContent).toBe("运行记录没取到");
    // 失败不许冒充真徽标：run-badge 是 e2e（api.spec.mjs）认状态码的把手，一条都不许有
    expect(screen.queryByTestId("run-badge")).toBeNull();
    // 失败行的单元格不许是「未运行」，同帧真空行仍要肯定地说「未运行」（两句话不许并一句）
    const cells = Array.from(document.querySelectorAll(".ant-table-tbody .ant-table-cell"));
    const unkCell = unk.closest("td") as HTMLElement;
    expect(unkCell.textContent).toBe("运行记录没取到");
    expect(unkCell.textContent).not.toContain("未运行");
    const emptyCell = cells.find((td) => td.textContent === "未运行");
    expect(emptyCell).toBeDefined();
    expect(emptyCell!.textContent).toBe("未运行");
  });

  it("某行 /runs 回 500 → 同一句「运行记录没取到」，Tooltip 不指定是哪种失败", async () => {
    // reject 与 500 同落 unknown：silent catch 里前端分不清是网络断了、500 还是 403，
    // Tooltip 只说「可能是请求失败或无权查看」——精确整串，改写成断言某一种就红。
    mockRuns("500");
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    const unk = await screen.findByTestId("run-badge-unknown");
    expect(unk.textContent).toBe("运行记录没取到");
    expect(screen.queryByTestId("run-badge")).toBeNull();
    fireEvent.mouseEnter(unk);
    await screen.findByText(
      "这一行的运行记录没取到（可能是请求失败或无权查看），刷新后重试——不能把它当成「未运行」");
  });
});

// 站点 B/C/D 共用的权限与行夹具：my_perms 显式给（服务端口径优先，perms.ts:45）
function permsProject(myPerms: string[]) {
  return { id: "p1", name: "履约", description: null, status: "normal",
    my_role: "READONLY", my_perms: myPerms };
}
function oneRow(items: ApiDef[]) {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    return { ok: true, status: 200, json: async () => (url.includes("/api-definitions")
      ? { items, next_cursor: null }
      : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

it("无新建权限的空态不再指路：「还没有接口（你没有新建权限）」，且 [新建接口] 与那句指路话同屏消失（R26 站点 B）", async () => {
  // 「点右上角新建」指向的钮在 canCreate && !inRecycled 之后：指路话必须跟钮共存亡，
  // 句式照 uiCases.tsx / adbCases.tsx 已上线的诚实形状。
  // D417 续注：canCreate=true 的真分支已从「还没有接口，点右上角新建」改成
  // 「还没有接口」+ 空态自带 api-new-empty（复用工具栏同一个 openEditor("new")）；
  // 旧整串在全仓已无存活断言——e2e api.spec.mjs 现钉的是前缀「还没有接口」，
  // :1230 那条与空态无关（D132 断言语义），此前注释误记为它的正对照。
  // 本 it 仍钉无权限腿：诚实句整串在、工具栏钮与任何指路话都不在。
  useAuth.setState({ project: permsProject(["api:def:read"]) });
  oneRow([]);
  render(<MemoryRouter><ApiPage /></MemoryRouter>);
  expect((await screen.findByText("还没有接口（你没有新建权限）")).textContent)
    .toBe("还没有接口（你没有新建权限）");
  expect(screen.queryByTestId("api-new")).toBeNull();
  expect(document.body.textContent).not.toContain("点右上角新建");
});

it("详情抽屉 project_public:false → 「私有（仅自己与项目管理员可见）」，不说死的「仅自己可见」（R26 站点 C）", async () => {
  // visibility.py:13-25 _is_project_admin（系统管理员 / api:*:delete / *:delete）全见私有行；
  // 同文件 :512 开关文案「关掉后仅自己与项目管理员可见」才是同一口径。
  oneRow([def({ project_public: false })]);
  render(<MemoryRouter><ApiPage /></MemoryRouter>);
  fireEvent.click(await screen.findByTestId("api-row"));
  await screen.findByTestId("api-detail-drawer");
  expect(document.body.textContent).toContain("私有（仅自己与项目管理员可见）");
  expect(document.body.textContent).not.toContain("仅自己可见");
  // 同帧正对照：公开行仍走「项目公开」，这次改动没碰那条
  cleanup();
  oneRow([def({ project_public: true })]);
  render(<MemoryRouter><ApiPage /></MemoryRouter>);
  fireEvent.click(await screen.findByTestId("api-row"));
  await screen.findByTestId("api-detail-drawer");
  expect(document.body.textContent).toContain("项目公开");
});

it("回收确认文案不再承诺「点名是哪些场景」（引用明细要 scenario:read，R26 站点 D）", async () => {
  // services.py:236 hidden 分支只报数量刻意不点名；后端两条分支都给得出的下限才是可兑现的承诺。
  oneRow([def({ id: "d1", name: "待回收接口" })]);
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <MemoryRouter><ApiPage /></MemoryRouter>
    </ConfigProvider>);
  await screen.findByTestId("api-row");
  await openApiRowMenu();
  fireEvent.click(screen.getByTestId("api-delete"));
  const dialog = await screen.findByRole("dialog");
  // 新句整串钉死：把 removeDef 的 content 改回旧文案（或任意删掉 scenario:read 半句）都红
  expect(dialog.textContent).toContain(
    "其未回收用例若被场景引用会拒绝回收，并给出引用情况（引用明细要 scenario:read 才看得到）。");
  expect(dialog.textContent).not.toContain("点名是哪些场景");
  // D131：后端 services.py:275 只置定义 recycled，用例一行都不动。旧句「跟着接口一起进
  // 回收站」承诺了后端没做的事（用例不进回收站、正常列表里还在，只是回收期间 404 不可用）。
  // 新句整串钉死：把 content 改回旧句、或删掉「也不会跟着进回收站」半句，都红。
  expect(dialog.textContent).toContain(
    "「待回收接口」的用例不会删，也不会跟着进回收站：接口回收期间它们不可用，恢复接口后原样回归。");
  expect(dialog.textContent).not.toContain("跟着接口一起进回收站");
});

// 第二十六轮变异取证跑出的缺口：E1（摘掉 <ModuleTree loadError={loadError}/> 的接线）
// 17 条腿里唯一的两个 GREEN 之一——组件自己 M1~M3 钉得住「给了 loadError 就说人话」，
// 但没人钉「页面把 loadError 给了它」。不接线的后果具体在回收站视图：树与列表在同一把
// Promise.all 里（api.tsx:175）失败时一起停，recycledTree 留在初始 []，
// ModuleTree.tsx:191 于是画一句「回收站是空的」——把挂掉的请求演成实测零条。
describe("列表失败要传进模块树：回收站栏不许说「回收站是空的」（R26 站点 E 接线）", () => {
  it("首屏 500 后切回收站：这一栏说「回收站没取到…空着不等于真的没有」，不说「回收站是空的」", async () => {
    global.fetch = vi.fn(async () => ({
      ok: false, status: 500,
      json: async () => ({ code: "db_error", message: "接口库挂了", details: null }),
    })) as unknown as typeof fetch;
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-def-load-error");
    fireEvent.click(await screen.findByTestId("module-recycled-toggle"));
    const tip = await screen.findByTestId("module-tree-load-error");
    expect(tip.textContent).toContain("回收站没取到");
    expect(tip.textContent).toContain("空着不等于真的没有");
    expect(document.body.textContent).not.toContain("回收站是空的");
  });
});

// ── D180 切回收站的竞态窗口（api.tsx）──────────────────────────────────────
// 点击同步翻 inRecycled，行要等下一次 Promise.all 回包才换。那一格里活行会挂上回收站
// 模板：脚注说「回收站视图」，行尾长出 恢复/彻底删除（给活接口一个物理删除钮）。
// 回 500 的旧「永久态」（留行）随 D47-b 页码模式的失败清行退役，②改钉「清行后模板照旧不翻」。
// 普通跑法量不到在途窗口，故把带 recycled=true 的那次 GET 挂成手工 deferred。
// 半 1（脚注/空态读 shownRecycled）由 ①②③ 钉，半 2（行身份认 r.status）由 ④ 钉。
// 本页没有「删除人」列，说谎面只有模板与两钮。
describe("D180 切回收站：模板滞后于数据，不是滞后于点击", () => {
  const ok = (json: unknown, status = 200): Response =>
    ({ ok: status < 400, status, json: async () => json }) as unknown as Response;
  function deferredResp() {
    let resolve!: (r: Response) => void;
    const promise = new Promise<Response>((r) => { resolve = r; });
    return { promise, resolve };
  }
  /** 模块树立即回（带一个真模块，顺带钉「回收站视图」脚注前的「（选中模块）」不受影响），
   *  带 recycled=true 的列表挂在 deferred 上；正常列表给一条活接口。
   *  liveRows 可换：⑤ 要的是「初始列表本来就空」那一格——表里有行时 antd 不渲染 Empty，
   *  空态那条腿（api.tsx:437）在本文件里一次都没进过分支（leg1 变异本轮实测杀不死）。 */
  function mockRacyList(liveRows: ApiDef[] | null = null) {
    const dfd = deferredResp();
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api-modules")) {
        return ok({ tree: [{ id: "m1", parent_id: null, name: "交易域", sort: 1,
          status: "normal", count: 1, children: [] }], recycled: [] });
      }
      if (url.includes("/envs?")) return ok({ items: [], next_cursor: null });
      if (url.includes("recycled=true")) return dfd.promise;
      if (url.includes("/api-definitions")) {
        return ok({ items: liveRows ?? [def({ id: "d1", name: "活接口", status: "complete",
          owner_id: "u9", owner_name: "最后编辑的老李", updated_at: "2026-11-01T02:34:56+00:00" })],
        next_cursor: null });
      }
      if (url.includes("/recent-runs") || url.includes("/runs")) return ok({ items: [], next_cursor: null });
      throw new Error("未 mock 的请求: " + url);
    }) as unknown as typeof fetch;
    return dfd;
  }
  const recycledCalls = () => (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]).includes("/api-definitions") && String(c[0]).includes("recycled=true")).length;
  const rowTr = (id: string): HTMLElement => {
    const tr = document.querySelector<HTMLElement>('tr[data-row-key="' + id + '"]');
    expect(tr).not.toBeNull();
    return tr as HTMLElement;
  };

  it("① 点回收站 + 列表在途：活行不提前挂回收站模板（无彻底删除/无「回收站视图」字样）", async () => {
    const dfd = mockRacyList();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    fireEvent.click(screen.getByTestId("module-recycled-toggle"));
    await waitFor(() => expect(recycledCalls()).toBe(1)); // 显式前提：请求已在途
    expect(screen.queryByTestId("api-purge")).toBeNull();
    expect(screen.queryByTestId("api-restore")).toBeNull();
    expect(document.body.textContent).not.toContain("回收站视图");
    // 活行照常留着正常视图的把手（不是被隐藏掉就当没发生）
    expect(within(rowTr("d1")).getByTestId("api-detail")).not.toBeNull();
    // inRecycled 的本职照旧：钮说的是「请求要什么」
    // 切换钮改为图标钮（2026-11-22 设计改版），文案搬到 aria-label；可访问名与语义不变。
    expect(screen.getByTestId("module-recycled-toggle").getAttribute("aria-label")).toBe("退出回收站");
    dfd.resolve(ok({ items: [], next_cursor: null }));
    // 闸门用「回收站视图」而不是「回收站是空的」：后者模块树那一栏在点击当场就说了
    // （桩里 recycled 恒 []），慢网络下它先绿 = 断言赶在列表回包之前跑（本轮探针实测红过）。
    await waitFor(() => expect(document.body.textContent).toContain("回收站视图"));
  });

  it("② 点回收站 + 回 500（页码模式 = 清行）：活行下桌，模板与回收站字样都不翻，加载失败提示照常", async () => {
    // D47-b 步4b 改了失败语义：页码模式下失败清行清 total（陈旧行 + inRecycled 的新请求
    // 是两把尺子）。D180 的不变量仍然全在：模板只跟成功走——行没了，「回收站视图」字样、
    // 彻底删除/恢复两钮、「回收站是空的」空态都一个不许出现，谎面从根上没了。
    const dfd = mockRacyList();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    fireEvent.click(screen.getByTestId("module-recycled-toggle"));
    await waitFor(() => expect(recycledCalls()).toBe(1));
    dfd.resolve(ok({ code: "db_error", message: "接口库挂了", details: null }, 500));
    await screen.findByTestId("api-def-load-error");
    expect(document.body.textContent).toContain("接口库挂了");
    await waitFor(() => expect(screen.queryByTestId("api-row")).toBeNull()); // 页码模式清行
    expect(screen.queryByTestId("api-purge")).toBeNull();
    expect(screen.queryByTestId("api-restore")).toBeNull();
    expect(document.body.textContent).not.toContain("回收站视图");
    expect(document.body.textContent).not.toContain("回收站是空的"); // 失败不演空回收站
    expect(document.body.textContent).toContain("本次列表加载失败，本行计数不作数");
  });

  it("③ 成功落回回收站：两钮照常出现、脚注改口（正向对照，防「永远不显示」也全绿）", async () => {
    const dfd = mockRacyList();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    fireEvent.click(screen.getByTestId("module-recycled-toggle"));
    await waitFor(() => expect(recycledCalls()).toBe(1));
    dfd.resolve(ok({ items: [def({ id: "d9", name: "被回收的接口", status: "recycled" })],
    next_cursor: null }));
    await waitFor(() => expect(screen.getByTestId("api-restore")).not.toBeNull());
    expect(screen.getByTestId("api-purge")).not.toBeNull();
    expect(document.body.textContent).toContain("回收站视图");
  });

  it("④ 混合数据正对照：回收批次里混 status:complete 的行 → 该行只有详情/回收站把手，没有彻底删除", async () => {
    // 后端正常不给混合数据（列表按 status 过滤），这条钉的是半 2：行身份逐行认 r.status。
    const dfd = mockRacyList();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    fireEvent.click(screen.getByTestId("module-recycled-toggle"));
    await waitFor(() => expect(recycledCalls()).toBe(1));
    dfd.resolve(ok({ items: [
      def({ id: "d-real", name: "真回收接口", status: "recycled" }),
      def({ id: "d-mixed", name: "混进来的活接口", status: "complete" }),
    ], next_cursor: null }));
    await waitFor(() => expect(screen.getByTestId("api-purge")).not.toBeNull());
    expect(within(rowTr("d-real")).getByTestId("api-purge")).not.toBeNull();
    expect(within(rowTr("d-real")).getByTestId("api-restore")).not.toBeNull();
    expect(within(rowTr("d-mixed")).queryByTestId("api-purge")).toBeNull();
    expect(within(rowTr("d-mixed")).queryByTestId("api-restore")).toBeNull();
    expect(within(rowTr("d-mixed")).getByTestId("api-delete")).not.toBeNull();
    expect(within(rowTr("d-mixed")).getByTestId("api-detail")).not.toBeNull();
  });

  it("⑤ 空态那条腿：项目里本来就没接口 + 回收站请求在途 → 空态说「还没有接口」，不说「回收站是空的」", async () => {
    // leg1（空态模板 shownRecycled→inRecycled）在本文件里曾经杀不死：①②③④ 的初始列表
    // 恒带一行活接口，antd 有行就不渲染 Empty，那条腿一次都没进过分支。
    // 只查表格自己那份空态：模块树那一栏在点击当场就会说「回收站是空的」（桩里 recycled 恒 []），
    // 拿整页文本当断言会被兄弟组件满足（本轮探针实测红过的同一种假把手）。
    const dfd = mockRacyList([]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await waitFor(() => expect(document.querySelector(".ant-table-placeholder")).not.toBeNull());
    const emptyDesc = () => document
      .querySelector(".ant-table-placeholder .ant-empty-description, .ant-table-placeholder .tp-empty-title")?.textContent ?? "";
    expect(emptyDesc()).toContain("还没有接口");
    fireEvent.click(screen.getByTestId("module-recycled-toggle"));
    await waitFor(() => expect(recycledCalls()).toBe(1)); // 已在途
    expect(emptyDesc()).not.toContain("回收站是空的");
    dfd.resolve(ok({ items: [], next_cursor: null }));
    // 正对照：真取回空回收站后同一句必须改口，否则这条腿只是「永远不说」
    await waitFor(() => expect(emptyDesc()).toContain("回收站是空的"));
  });
});

// ── D134（api 站点，台账「复用 D134」）：空态按真实筛选态归因 ─────────────────────
// 旧空态拿未过滤的 defs.length 当尺子：只选模块、没输关键词而列表空时，怪「换个关键词」。
// 新三腿：有关键词怪关键词；只剩模块筛选怪模块；都没有走「还没有接口」。
// D47-b 步4b：过滤整体搬到服务端，空表 = 后端在当前条件下真没给行；归因仍读**已提交**
// 的筛选（kw 不是输入框现值）。桩按 keyword/module 真过滤，文案与请求参数得一起对才绿。
// 变异即红：归因链读 qText（打字未提交的关键词会抢锅）→ 第二条红；两分支文案对调 → 对应条红。
describe("D134 空态按真实筛选态归因（api.tsx）", () => {
  function node(id: string, name: string): ModNode {
    return { id, parent_id: null, name, sort: 0, status: "normal", count: 0, children: [] };
  }
  const emptyDesc = () => document
    .querySelector(".ant-table-placeholder .ant-empty-description, .ant-table-placeholder .tp-empty-title")?.textContent ?? "";
  async function selectModule(name: string): Promise<void> {
    const title = await waitFor(() => {
      const t = Array.from(document.querySelectorAll(".ant-tree-title"))
        .find((n) => (n.textContent ?? "").includes(name));
      if (!t) throw new Error("树里还没有「" + name + "」");
      return t;
    });
    fireEvent.click(title.closest(".ant-tree-node-content-wrapper") as HTMLElement);
  }

  it("只选模块、没输关键词：怪模块不怪关键词（桩真按 module_ids 过滤，行集与归因一起对）", async () => {
    const h = serverMock([def({ id: "d1", name: "订单查询", module_id: null })],
      { tree: [node("m1", "空的模块")] });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    expect((await screen.findAllByTestId("api-row")).length).toBe(1);
    await selectModule("空的模块");
    await waitFor(() => expect(screen.queryByTestId("api-row")).toBeNull());
    // 请求侧正对照：module_ids 真上了线（m1 没有子孙，重复键就只有它自己）
    expect(lastListQ(h).getAll("module_ids")).toEqual(["m1"]);
    expect(emptyDesc()).toBe("这个模块下没有接口（换个模块或看「未分类」）");
    expect(document.body.textContent).not.toContain("没有匹配的接口");
  });

  it("有关键词时仍怪关键词：模块半句不许抢走关键词半句", async () => {
    serverMock([def({ id: "d1", name: "订单查询", module_id: null })],
      { tree: [node("m1", "空的模块")] });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    fireEvent.change(screen.getByTestId("api-search"), { target: { value: "查无此接口" } });
    pressEnter(screen.getByTestId("api-search"));
    await waitFor(() => expect(screen.queryByTestId("api-row")).toBeNull());
    expect(emptyDesc()).toBe("没有匹配的接口，换个关键词试试");
    expect(document.body.textContent).not.toContain("这个模块下没有接口");
  });
});

// ── D47-a 续（api 站点接线）：三件套不能只自说自话 ────────────────────────────────
// ListToolbar.test.tsx 测的是组件自己（它往外回报什么）；这一节测的是**页面拿回报去做什么**
// ——组件测全绿而页面忘记接线的形态，正是「面板能填、按钮能点、列表一动不动」的假把手。
// ① 高级搜索的条件必须出现在打到 /api-definitions 的 filter= 参数里（本地 visible 过滤不算筛）；
// ② 枚举字段的候选值来自页面词表（METHODS）：工具栏自己不认识 GET/POST；
// ③ 列设置勾掉一列 → 表头那一列真消失，且偏好落盘（组件只回报，落盘是 useColumnPrefs）；
// ④ 高级搜索筛空时，空态怪高级搜索且排在关键词之前（D134 归因链新增的那条腿）。
// 变异即红：filterQuery 不进 URL → ①②红；valueOptions 不传 → ②红；applyColumnPrefs 不套
// 或 API_COL_CHOICES 的 key 与列 key 对不上 → ③红；hasAdv 分支删掉/挪到关键词之后 → ④红。
describe("D47-a api 页接线：条件真打进请求，列设置真改表头", () => {
  // 后端 filter_meta 的桩。字段/操作符只在这一份里出现：页面若自己藏了一份字段表，
  // 改这里就能看出它其实没在用后端给的那份。
  const META = {
    operators: ["CONTAINS", "EQUALS", "IN"],
    labels: { CONTAINS: "包含", EQUALS: "等于", IN: "属于" },
    kinds: { text: ["CONTAINS"], enum: ["IN"] },
    unavailable: {},
    supported_view_types: ["api"],
    view_label: "接口管理",
    fields: [
      { field: "name", label: "接口名称", kind: "text", ops: ["CONTAINS"] },
      { field: "method", label: "请求方法", kind: "enum", ops: ["IN"] },
    ],
  };

  /** rowsForFiltered=false 时带 filter 的请求回空表（用来演「筛没了」那一格）。 */
  function mockPage(items: ApiDef[], rowsForFiltered = true) {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.includes("/filter-meta")
        ? META
        : url.includes("/saved-views")
          ? []
          : url.includes("/api-modules")
            ? { tree: [], recycled: [] }
            : url.includes("/api-definitions")
              ? { items: url.includes("filter=") && !rowsForFiltered ? [] : items, next_cursor: null }
              : { items: [], next_cursor: null, scopes: {} };
      return { ok: true, status: 200, json: async () => body } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  function defCalls(): string[] {
    return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => String(c[0])).filter((u) => u.includes("/api-definitions"));
  }
  /** 最近一条列表请求里的 filter 参数；没带 = null（不是 {}，两者要能分开）。 */
  function sentFilter(): unknown {
    const hits = defCalls();
    const raw = new URL(hits[hits.length - 1], "http://x").searchParams.get("filter");
    return raw === null ? null : JSON.parse(raw);
  }
  async function openPanel(): Promise<HTMLElement> {
    fireEvent.click(await screen.findByTestId("lt-search"));
    return screen.findByTestId("lt-panel");
  }
  /** 浮层挂在 body 末尾，同页可能残留上一个已关的浮层 → 取最后一个（同 1004 段那批把手）。 */
  function lastDropdown(): HTMLElement {
    const dds = Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden)"));
    return dds[dds.length - 1] as HTMLElement;
  }
  /** 展开指定 testid 的 Select 并等候选落地，返回候选文案（口径同 reports.filters.test.tsx:111：
   *  AntD 的 Select 认 mouseDown，fireEvent.click 打在外层 wrapper 上压根不展开浮层）。 */
  async function openOptions(testid: string): Promise<(string | null)[]> {
    const sel = screen.getByTestId(testid).querySelector(".ant-select-selector") as HTMLElement;
    fireEvent.mouseDown(sel);
    await waitFor(() => {
      if (!lastDropdown()?.querySelector(".ant-select-item-option-content")) {
        throw new Error("浮层里一个候选都没有");
      }
    });
    return Array.from(lastDropdown().querySelectorAll(".ant-select-item-option-content"))
      .map((n) => n.textContent);
  }
  async function pickOption(testid: string, label: string): Promise<void> {
    await openOptions(testid);
    fireEvent.click(Array.from(lastDropdown().querySelectorAll(".ant-select-item-option-content"))
      .find((n) => n.textContent === label) as HTMLElement);
  }
  async function addCondition(): Promise<HTMLElement> {
    const panel = await openPanel();
    fireEvent.click(within(panel).getByTestId("lt-add-cond"));
    return within(panel).findByTestId("lt-cond-row");
  }
  const thead = () => document.querySelector(".ant-table-thead")?.textContent ?? "";
  const emptyDesc = () => document
    .querySelector(".ant-table-placeholder .ant-empty-description, .ant-table-placeholder .tp-empty-title")?.textContent ?? "";
  /** 从条件条进面板（条件已生效时入口上写的是摘要，testid 不变）。 */
  const clearBtn = () => screen.getByTestId("lt-clear");

  // 这个 describe 自带 clear（① 要验「没筛就不带 filter」，怕上一条留脏设置）。clear 会把
  // 文件级的「全列可见」种子一起擦掉，所以这里补回来：本节里 D276/D282/D325/D370 四条点的
  // 全是被默认藏起来的列。默认列集的口径只在「默认视图」那一条里验，它自己 removeItem。
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("tp.listCols.api", JSON.stringify({ hidden: [] }));
  });

  it("没筛就不带 filter 参数（空筛选拼一条 filter= 是骗人的参数）", async () => {
    mockPage([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    expect(sentFilter()).toBeNull();
  });

  it("高级搜索应用 → 打到 /api-definitions 的请求带后端那套 JSON，并重新拉列表", async () => {
    mockPage([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    const before = defCalls().length;
    const row = await addCondition();
    fireEvent.change(within(row).getByTestId("lt-val-text"), { target: { value: "订单" } });
    fireEvent.click(screen.getByTestId("lt-apply"));
    await waitFor(() => expect(defCalls().length).toBeGreaterThan(before));
    expect(sentFilter()).toEqual({
      search_mode: "AND", conditions: [{ field: "name", operator: "CONTAINS", value: "订单" }],
    });
  });

  it("枚举字段的候选来自页面词表（METHODS）→ 按数组发给后端", async () => {
    mockPage([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    await addCondition();
    await pickOption("lt-cond-field", "请求方法");
    // 页面给了候选 → 走多选下拉；候选就是 src/api/req.ts 的 METHODS，工具栏自己不认识方法名
    const opts = await openOptions("lt-val-multi");
    expect(opts).toContain("GET");
    expect(opts).toContain("DELETE");
    await pickOption("lt-val-multi", "GET");
    fireEvent.click(screen.getByTestId("lt-apply"));
    await waitFor(() => expect(sentFilter()).toEqual({
      search_mode: "AND", conditions: [{ field: "method", operator: "IN", value: ["GET"] }],
    }));
  });

  // 默认视图的列集（D740 换轴到 MS 首屏前五列）：7 格 th = 选择列 + ID + 接口名称 + 请求类型 +
  // 责任人 + 路径 + 操作；1440 档账 900 对容器实测 942，1680 档 1124（账在 api.columns.contract.test.ts）。
  // ≤8 是 D426 立下的硬尺（AGENTS.md §6）；1280 档 owner/path 由 narrowCols 条件列收掉，
  // 账剩 684 装进实测 782。选择列宽按 SELECT_COL_WIDTH_SCOPE=88 记账。
  // 这条同时把「藏 ≠ 删」钉死：被藏的 12 列全在列设置里，勾一下就回来了。
  it("默认视图：MS 首屏五列在屏内、藏 12 列都还在列设置里勾得回来", async () => {
    localStorage.removeItem("tp.listCols.api");   // 演「从没设过」
    mockPage([def({ description: "查询订单详情" })]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    expect(thead()).toContain("ID");
    expect(thead()).toContain("接口名称");
    expect(thead()).toContain("请求类型");
    expect(thead()).toContain("责任人");
    expect(thead()).toContain("路径");
    expect(thead()).not.toContain("接口状态");
    expect(thead()).not.toContain("最近结果");
    // 操作列 title 是空串（表头不写字），只能按「头条 = 选择列 + 5 数据列 + 操作 = 7 格」认；
    // 「装得下、不用横滚」这半句 jsdom 量不了，由 api.columns.contract.test.ts 的表宽账钉。
    expect(document.querySelectorAll(".ant-table-thead th")).toHaveLength(7);
    expect(screen.getByTestId("api-detail")).toBeTruthy();
    for (const gone of ["接口状态", "最近结果", "模块", "标签", "描述", "用例数", "用例执行结果", "取消", "用例通过率", "创建时间", "更新时间", "版本"]) {
      expect(thead(), `默认视图不该有「${gone}」：全开是 2202，1124 下横滚 1078 才够得着操作`)
        .not.toContain(gone);
    }
    // 2026-11-22：列设置从 ProTable options.setting 搬回工具条。options.setting 会让
    // ProTable 在卡片顶边自造一条只装一个齿轮的空工具栏（实测 1124×48），而项目里别处
    // 一律 options={false}。搬回来的另一头是这条孤栏必须真的消失。
    expect(document.querySelector(".ant-pro-table-list-toolbar-container")).toBeNull();

    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    // 面板列的是 API_COL_CHOICES 那 17 个可藏列（2026-12-11 补上 MS 的「ID」、
    // 2026-12-19 补上 MS 的「版本」与「路径」；D740 起 ID/路径 在默认首屏，版本仍在收起集）。操作列不进来——
    // 它带着恢复/彻底删除的入口，被勾掉等于把回收站的出口藏起来。
    expect(boxes).toHaveLength(17);
    expect(within(panel).queryByText("操作")).toBeNull();
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    // D1042：面板列序 = API_COL_CHOICES 声明序，已对齐 MS「表头显示字段」弹窗的已选字段
    // （ID → 接口名称 → 请求类型 → 责任人 → 路径 → 标签 → 版本 → 更新时间 → 用例数 → 用例执行结果 →
    // 用例通过率 → 接口状态 → 创建时间 → 描述）；模块 / 取消 / 最近结果是本站自备列，排在这 14 项之后。
    expect(labels).toEqual(["ID", "接口名称", "请求类型", "责任人", "路径", "标签", "版本", "更新时间", "用例数",
      "用例执行结果", "用例通过率", "接口状态", "创建时间", "描述", "模块", "取消", "最近结果"]);
    const byLabel = (t: string) => boxes[labels.indexOf(t)];
    // 勾选态 = 屏上真画的那几列：藏起来的 12 个框必须是未勾
    expect(labels.filter((_, i) => boxes[i].checked))
      .toEqual(["ID", "接口名称", "请求类型", "责任人", "路径"]);

    // 勾回来：描述立刻出现在表头（藏 ≠ 删）
    fireEvent.click(byLabel("描述"));
    await waitFor(() => expect(thead()).toContain("描述"));
    expect(await screen.findByTestId("api-desc-d1")).toBeTruthy();
    // 再勾掉「请求类型」：只藏点名的那一列，其余不动
    fireEvent.click(byLabel("请求类型"));
    await waitFor(() => expect(thead()).not.toContain("请求类型"));
    expect(screen.queryByTestId("api-method")).toBeNull();
    expect(thead()).toContain("责任人");
    expect(thead()).toContain("路径");
    // 偏好落工具条这一套的键（useColumnPrefs 写盘）；键在即「设置被记住」接上了
    const saved = JSON.parse(localStorage.getItem("tp.listCols.api") ?? "{}") as { hidden?: string[] };
    expect(saved.hidden).toContain("method");
    // 刚勾回来的那列不再算隐藏（order 里当然还有它，那是列序不是显隐）。
    expect(saved.hidden).not.toContain("desc");
  });

  // D1042：列设置面板的声明序已对齐 MS「表头显示字段」弹窗的已选字段（见上面 labels 断言）。
  // 这一条钉住「勾回来的列排在 MS 的位置」：面板序同时是 order 偏好的底稿（ListToolbar 的
  // baseOrder = pref?.order ?? all.map(key)），旧声明序下勾回接口状态会漂到责任人前面（真机复现过
  // AFTER-CHECK 列序：… 请求类型 / 接口状态 / 版本 / 责任人 …），对齐后状态回到用例数之后。
  it("D1042：勾回的列按 MS 列序排（接口状态在用例数之后，版本在责任人之前）", async () => {
    localStorage.removeItem("tp.listCols.api");
    mockPage([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    for (const key of ["tags", "version", "upd", "cases", "status"]) {
      fireEvent.click(within(within(panel).getByTestId("lt-colrow-" + key)).getByRole("checkbox"));
    }
    await waitFor(() => expect(thead()).toContain("接口状态"));
    const heads = Array.from(document.querySelectorAll(".ant-table-thead th")).map((th) => th.textContent ?? "");
    expect(heads.indexOf("责任人")).toBeLessThan(heads.indexOf("接口状态"));
    expect(heads.indexOf("路径")).toBeLessThan(heads.indexOf("标签"));
    expect(heads.indexOf("标签")).toBeLessThan(heads.indexOf("版本"));
    expect(heads.indexOf("版本")).toBeLessThan(heads.indexOf("更新时间"));
    expect(heads.indexOf("更新时间")).toBeLessThan(heads.indexOf("用例数"));
    expect(heads.indexOf("用例数")).toBeLessThan(heads.indexOf("接口状态"));
  });

  it("MS 对齐：ID 列默认可见，画前 8 位；列设置勾掉后消失、可再勾回", async () => {
    localStorage.removeItem("tp.listCols.api");
    mockPage([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    // D740 换轴到 MS 首屏前五列：ID 在默认列集（thead 首列），画前 8 位而非整条 UUID
    expect(thead()).toContain("ID");
    const cell = await screen.findByTestId("api-id-d1");
    expect(cell.textContent).toBe("d1".slice(0, 8));

    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const labels = (within(panel).getAllByRole("checkbox") as HTMLInputElement[])
      .map((b) => (b.closest("label")?.textContent ?? "").trim());
    const idBox = (within(panel).getAllByRole("checkbox") as HTMLInputElement[])[labels.indexOf("ID")];
    expect(idBox.checked, "ID 默认应是已勾（显示）").toBe(true);
    fireEvent.click(idBox);
    // 勾掉后表头与单元格一起消失（列设置真能收掉它）
    await waitFor(() => expect(thead()).not.toContain("ID"));
    expect(screen.queryByTestId("api-id-d1")).toBeNull();
  });

  it("D276 用例规模批量：一次请求带回三列；失败画「—」不画 0", async () => {
    mockPage([def()]);
    const base = global.fetch;
    const bodies: unknown[] = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("api-def-case-summary-batch")) {
        bodies.push(JSON.parse(String(init?.body)));
        return { ok: true, status: 200, json: async () => ({
          items: [{ definition_id: "d1", case_count: 3, executed: 2, passed: 2, failed: 0,
            running: 0, cancelled: 0, case_pass_rate: 2 / 3, result: "partial" }], total: 1 }) } as unknown as Response;
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    expect((await screen.findByTestId("api-cases-d1")).textContent).toContain("3");
    expect(screen.getByTestId("api-result-d1").textContent).toContain("部分执行");
    expect(screen.getByTestId("api-passrate-d1").textContent).toContain("67%");
    // 当前页一次批量，不是逐行 N+1
    expect(bodies).toEqual([{ project_id: PROJECT.id, definition_ids: ["d1"] }]);
  });

  it("D276 用例摘要失败：三列画「—」，绝不画成 0/未执行", async () => {
    mockPage([def()]);
    const base = global.fetch;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("api-def-case-summary-batch")) {
        return { ok: false, status: 503, json: async () => ({ code: "unavailable", message: "挂了" }) } as unknown as Response;
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    expect(screen.getByTestId("api-cases-d1").textContent).toBe("—");
    expect(screen.getByTestId("api-result-d1").textContent).toBe("—");
    expect(screen.getByTestId("api-passrate-d1").textContent).toBe("—");
  });

  it("D325 聚合态 fake_error：画「误报」，不借「未执行」也不借「部分执行」", async () => {
    mockPage([def()]);
    const base = global.fetch;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("api-def-case-summary-batch")) {
        // 后端真值形状：3 条全跑到终态、1 条通过、2 条误报（误报数不另立字段）
        return { ok: true, status: 200, json: async () => ({
          items: [{ definition_id: "d1", case_count: 3, executed: 3, passed: 1, failed: 0,
            running: 0, cancelled: 0, case_pass_rate: 1 / 3, result: "fake_error" }], total: 1 }) } as unknown as Response;
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    const badge = await screen.findByTestId("api-result-d1");
    expect(badge.textContent).toBe("误报");
    // 词表没这个词时渲染的是原文 "fake_error"（兜底纪律）——所以这句才证明 label 真加了
    expect(badge.textContent).not.toContain("fake_error");
    expect(screen.getByTestId("api-passrate-d1").textContent).toContain("33%");
  });

  it("D370 聚合态 cancelled：「取消」列画取消数、结果格画「已取消」，不借 fake_error/none", async () => {
    mockPage([def()]);
    const base = global.fetch;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("api-def-case-summary-batch")) {
        // 后端真值形状：全取消（无终态、无执行中）⇒ result=cancelled、executed=0、cancelled=2
        return { ok: true, status: 200, json: async () => ({
          items: [{ definition_id: "d1", case_count: 2, executed: 0, passed: 0, failed: 0,
            running: 0, cancelled: 2, case_pass_rate: 0, result: "cancelled" }], total: 1 }) } as unknown as Response;
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    // 「取消」计数列画 2（新增列，testid api-cancelled-d1）
    expect(screen.getByTestId("api-cancelled-d1").textContent).toBe("2");
    // 结果格画「已取消」——词表没这个词时兜底渲染原文 "cancelled"，所以这句才证明 label 真加了
    const badge = await screen.findByTestId("api-result-d1");
    expect(badge.textContent).toBe("已取消");
    expect(badge.textContent).not.toContain("cancelled");
  });

  it("高级搜索筛空 → 空态怪高级搜索；再输关键词也不抢走这句（归因链它在前）", async () => {
    mockPage([def()], false);                            // 带 filter 的请求回空表
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const row = await addCondition();
    fireEvent.change(within(row).getByTestId("lt-val-text"), { target: { value: "订单" } });
    fireEvent.click(screen.getByTestId("lt-apply"));
    await waitFor(() => expect(emptyDesc()).toContain("高级搜索"));
    fireEvent.change(screen.getByTestId("api-search"), { target: { value: "查无此接口" } });
    expect(emptyDesc()).toContain("高级搜索");
    expect(document.body.textContent).not.toContain("没有匹配的接口，换个关键词试试");
    // 空态让人「点上方条件条可清空」→ 那句指的路必须真能走通，否则是假门
    fireEvent.click(screen.getByTestId("lt-search"));
    fireEvent.click(await clearBtn());
    await waitFor(() => expect(sentFilter()).toBeNull());
  });

  // D282：接口描述/标签——列表两列、新建/编辑写入、详情展示。
  it("D282 列表画标签与描述（空画「—」）", async () => {
    mockPage([def({ description: "查询订单详情", tags: ["回归", "核心"] }),
      def({ id: "d2", name: "无标签接口" })]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-tags-d1");
    expect(screen.getByTestId("api-tags-d1").textContent).toContain("回归");
    expect(screen.getByTestId("api-desc-d1").textContent).toBe("查询订单详情");
    expect(screen.getByTestId("api-tags-d2").textContent).toBe("—");
    expect(screen.getByTestId("api-desc-d2").textContent).toBe("—");
  });

  it("D282 新建填描述与标签 → POST body 带 description/tags", async () => {
    mockPage([]);
    const inner = global.fetch as ReturnType<typeof vi.fn>;
    const bodies: Record<string, unknown>[] = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.body && String(init.method).toUpperCase() === "POST") {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      }
      return inner(input, init);
    }) as unknown as typeof fetch;
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-new"));
    fireEvent.change(await screen.findByTestId("def-name"), { target: { value: "带标签接口" } });
    fireEvent.change(screen.getByTestId("def-path"), { target: { value: "/tagged" } });
    fireEvent.change(screen.getByTestId("def-description"), { target: { value: "下单主链路" } });
    const tagInput = within(screen.getByTestId("def-tags")).getByRole("combobox");
    fireEvent.change(tagInput, { target: { value: "回归" } });
    fireEvent.keyDown(tagInput, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    await waitFor(() => expect(screen.getByTestId("def-tags").textContent).toContain("回归"));
    fireEvent.click(screen.getByTestId("api-save"));
    await waitFor(() => expect(bodies.length).toBe(1));
    expect(bodies[0]).toMatchObject({
      project_id: "p1", name: "带标签接口", description: "下单主链路", tags: ["回归"],
    });
  });

  it("D282 编辑预填两列，保存 PATCH 带 description_set 与 tags", async () => {
    mockPage([def({ description: "旧说明", tags: ["旧标签"] })]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-row"));
    await screen.findByTestId("detail-description");
    expect(screen.getByTestId("detail-description").textContent).toBe("旧说明");
    expect(screen.getByTestId("detail-tags").textContent).toContain("旧标签");
    fireEvent.click(await screen.findByTestId("detail-edit"));
    const desc = await screen.findByTestId("def-description");
    expect((desc as HTMLTextAreaElement).value).toBe("旧说明");
    expect(screen.getByTestId("def-tags").textContent).toContain("旧标签");
    fireEvent.change(desc, { target: { value: "新说明" } });
    const inner = global.fetch as ReturnType<typeof vi.fn>;
    const patches: Record<string, unknown>[] = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.body && String(init.method).toUpperCase() === "PATCH") {
        patches.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      }
      return inner(input, init);
    }) as unknown as typeof fetch;
    fireEvent.click(screen.getByTestId("api-save"));
    await waitFor(() => expect(patches.length).toBe(1));
    expect(patches[0]).toMatchObject({ description: "新说明", description_set: true, tags: ["旧标签"] });
  });

  // D295：版本名要看得见。此前详情里没有这一行——筛了版本也不知道这条属于哪个版本，
  // 那枚下拉就只剩「把列表变空」这一个可感知的效果。
  it("详情「版本」行：有版本画版本名，没绑说「未绑版本」（不画「—」）", async () => {
    mockPage([def({ id: "d1", name: "有版本", version_id: "v1", version_name: "v1.0.0" })]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-row"));
    expect((await screen.findByTestId("detail-version")).textContent).toBe("v1.0.0");
  });

  it("详情「版本」行：version_id 为空 → 「未绑版本」", async () => {
    mockPage([def({ id: "d1", name: "没有版本", version_id: null, version_name: null })]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-row"));
    expect((await screen.findByTestId("detail-version")).textContent).toBe("未绑版本");
  });

});

// ── D47-b 步4b：页码模式的前端半边（api.tsx）──────────────────────────────────
// 三件事各有一具被防住的谎：
// ① 模块点击把「节点 + 全部子孙」以**重复键** module_ids 上线（与步4a 的子树徽标配套），
//    且从第 7 页点也要 current=1——停在第 7 页换模块，落的是新条件下无关的切片；
// ② 点一次页码恰好一条 current=N（D127 换皮：load 把响应写回的 state 塞进自己依赖就是
//    无限回路），换档位必回第 1 页（AntD 钳过的页码不许替页面做主）；
// ③ 深链 ?def= 在第一页没这条时**恰好一次** GET /api-definitions/{id}——页码模式下
//    「第一页没有」不再等于「没有这条」，但也不许每帧都去按 id 敲门。
describe("D47-b 步4b 页码模式：module_ids 子树 / 页码漏斗 / 深链按 id 补取", () => {
  function node(id: string, name: string, children: ModNode[] = []): ModNode {
    return { id, parent_id: null, name, sort: 0, status: "normal", count: 0, children };
  }
  const TREE = [node("m-a", "订单域", [node("m-a-1", "子单", [node("m-a-1-1", "孙单")])]), node("m-b", "结算域")];
  /** 分页版桩：current/size 真切片，行集按页号规律生成（p<页>-<序>），total=137 → 7 页，
   *  够测「从第 7 页换筛选」与「停在第 3 页换档位」。 */
  function mockPages(): void {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api-modules")) return { ok: true, status: 200,
        json: async () => ({ tree: TREE, recycled: [] }) } as unknown as Response;
      if (url.includes("/api-definitions?")) {
        const q = new URL(url, "http://x").searchParams;
        const cur = q.get("current") ?? "1";
        const rows = cur === "7"
          ? [def({ id: "p7-1", name: "第7页接口" }), def({ id: "p7-2", name: "第7页接口2" })]
          : Array.from({ length: 10 }, (_, i) =>
            def({ id: "p" + cur + "-" + i, name: "第" + cur + "页接口" + i }));
        return { ok: true, status: 200, json: async () => ({ items: rows, next_cursor: null, total: 137 }) } as unknown as Response;
      }
      return { ok: true, status: 200,
        json: async () => ({ items: [], next_cursor: null, scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  const listUrls = () => (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .map((c) => String(c[0])).filter((u) => u.includes("/api-definitions?"));
  /** 页码一律走 .ant-pagination-item-N 类选择器：AntD 在两汉字按钮里插空格，文本断言不可用。 */
  function clickPage(n: number): void {
    fireEvent.click(screen.getByTestId("list-pager")
      .querySelector(`.ant-pagination-item-${n} a`) as Element);
  }
  async function pickPagerSize(prefix: string): Promise<void> {
    const sel = screen.getByTestId("list-pager").querySelector(
      ".ant-pagination-options-size-changer .ant-select-selector",
    ) as HTMLElement;
    fireEvent.mouseDown(sel);
    const contents = ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content";
    await waitFor(() => expect(Array.from(document.querySelectorAll(contents))
      .some((n) => (n.textContent ?? "").startsWith(prefix))).toBe(true));
    fireEvent.click(Array.from(document.querySelectorAll(contents))
      .find((n) => (n.textContent ?? "").startsWith(prefix)) as Element);
  }
  async function selectModule(name: string): Promise<void> {
    const title = await waitFor(() => {
      const t = Array.from(document.querySelectorAll(".ant-tree-title"))
        .find((n) => (n.textContent ?? "").includes(name));
      if (!t) throw new Error("树里还没有「" + name + "」");
      return t;
    });
    fireEvent.click(title.closest(".ant-tree-node-content-wrapper") as HTMLElement);
  }

  it("点「订单域」：module_ids 以重复键带上节点+全部子孙，一个兄弟都不多", async () => {
    const h = serverMock([def({ id: "d1", name: "孙单里的接口", module_id: "m-a-1-1" })],
      { tree: TREE });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    const before = h.listUrls.length;
    await selectModule("订单域");
    await waitFor(() => expect(h.listUrls.length).toBe(before + 1));
    const q = lastListQ(h);
    // 重复键（getAll 能拿回数组 = URL 上真是 module_ids=..&module_ids=..），
    // 集合恰好 = {m-a, m-a-1, m-a-1-1}：m-b 混进来是子树收集写错，漏 m-a-1-1 是漏子孙。
    expect([...q.getAll("module_ids")].sort()).toEqual(["m-a", "m-a-1", "m-a-1-1"]);
    expect(q.get("current")).toBe("1");
  });

  it("停在第 14 页（末页）点模块 → 下一条请求 current=1 且带子树 module_ids（筛选漏斗的回页）", async () => {
    mockPages();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("api-row")).toHaveLength(10));
    clickPage(14);
    await waitFor(() => expect(listUrls()[listUrls().length - 1]).toContain("current=14"));
    expect(screen.getByTestId("list-pager")
      .querySelector(".ant-pagination-item-14.ant-pagination-item-active")).toBeTruthy();
    const before = listUrls().length;
    await selectModule("订单域");
    await waitFor(() => expect(listUrls().length).toBe(before + 1));
    const q = new URL(listUrls()[listUrls().length - 1], "http://x").searchParams;
    expect(q.get("current")).toBe("1"); // 正对照：确实从第 14 页被漏斗拍回第 1 页
    expect([...q.getAll("module_ids")].sort()).toEqual(["m-a", "m-a-1", "m-a-1-1"]); // 且筛选真上了线
  });

  it("点第 2 页恰好一条 current=2（D127 换皮）；停在第 3 页换 50/页 → size=50&current=1", async () => {
    mockPages();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("api-row")).toHaveLength(10));
    await new Promise((r) => setTimeout(r, 300));
    expect(listUrls()).toHaveLength(1); // 页码块自带的 D127 绊线（文件级绊线在导出节）
    const before = listUrls().length;
    clickPage(2);
    await waitFor(() => expect(listUrls().length).toBe(before + 1));
    expect(listUrls()[listUrls().length - 1]).toContain("current=2");
    await waitFor(() => expect(screen.getAllByTestId("api-row").map((n) => n.textContent))
      .toEqual(expect.arrayContaining(["第2页接口0"])));
    // 换档位：AntD 自己会钳一个页码带过来，不转发它——线上一条 current=1 才算数
    clickPage(3);
    await waitFor(() => expect(listUrls()[listUrls().length - 1]).toContain("current=3"));
    const at = listUrls().length;
    await pickPagerSize("50");
    await waitFor(() => expect(listUrls().length).toBe(at + 1));
    const q = new URL(listUrls()[listUrls().length - 1], "http://x").searchParams;
    expect(q.get("size")).toBe("50");
    expect(q.get("current")).toBe("1");
    // 任何一条请求都不带 cursor：current+cursor 同传后端直接 400
    expect(listUrls().some((u) => new URL(u, "http://x").searchParams.has("cursor"))).toBe(false);
  });

  it("深链 ?def=d9（第一页没有）：按 id 恰好一次 GET，抽屉开的是 fetch-by-id 的行", async () => {
    const h = serverMock([def({ id: "d1", name: "第一页接口" })], {
      details: [def({ id: "d9", name: "藏在第 4 页的接口", path: "/deep/9" })],
    });
    render(<MemoryRouter initialEntries={["/api?def=d9"]}><ApiPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("api-detail-drawer")).not.toBeNull());
    // 标题在 Drawer header（api-detail-drawer 是内容区）；抽屉体里画的是 path
    expect(document.querySelector(".ant-drawer-title")?.textContent).toContain("藏在第 4 页的接口");
    expect(screen.getByTestId("api-detail-drawer").textContent).toContain("/deep/9");
    expect(h.detailUrls).toHaveLength(1);
    expect(h.detailUrls[0]).toContain("/api-definitions/d9?project_id=p1");
    // latch：等一切落地后再观察一拍，第二次按 id 敲门不许出现
    await new Promise((r) => setTimeout(r, 200));
    expect(h.detailUrls).toHaveLength(1);
  });

  it("深链 ?def=d9 且按 id 也取不到：抽屉不开，不编行，client 把后端原话 toast 出去", async () => {
    const errSpy = vi.spyOn(message, "error").mockImplementation(() => ({}) as never);
    const h = serverMock([def({ id: "d1", name: "第一页接口" })]);
    render(<MemoryRouter initialEntries={["/api?def=d9"]}><ApiPage /></MemoryRouter>);
    await waitFor(() => expect(h.detailUrls).toHaveLength(1));
    expect(screen.queryByTestId("api-detail-drawer")).toBeNull();
    await waitFor(() => expect(errSpy).toHaveBeenCalledWith("接口不存在"));
    expect(document.body.textContent).not.toContain("藏在第 4 页的接口"); // 没有行就是没有行
    errSpy.mockRestore();
  });

  it("深链命中已加载行：走本地命中，一次按 id 的请求都不发", async () => {
    const h = serverMock([def({ id: "d1", name: "第一页接口" })]);
    render(<MemoryRouter initialEntries={["/api?def=d1"]}><ApiPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("api-detail-drawer")).not.toBeNull());
    expect(document.querySelector(".ant-drawer-title")?.textContent).toContain("第一页接口");
    expect(h.detailUrls).toHaveLength(0);
  });

  it("深链打开后手动关掉：URL 上还挂着 ?def=，之后再刷新列表也不许把抽屉顶回来（latch 的本体）", async () => {
    // 这条是 deepRef 这个 latch **唯一**的可观察后果：消费过一次之后，defs 再变也不许重开抽屉。
    // 没有它，F9（把 latch 摘掉）活得好好的——页面看起来完全正常，代价是用户每次刷新列表
    // 刚关掉的抽屉都被查询串复活一次，而且没人知道自己是被什么打开的。
    // 「latch 存在」不可测，「关掉后不复活」可测：钉的是后者。
    const h = serverMock([def({ id: "d1", name: "第一页接口" })]);
    render(<MemoryRouter initialEntries={["/api?def=d1"]}><ApiPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("api-detail-drawer")).not.toBeNull());
    fireEvent.click(document.querySelector(".ant-drawer-close") as Element);
    await waitFor(() => expect(screen.queryByTestId("api-detail-drawer")).toBeNull());
    // 制造一次 defs 变化（换了一批全新对象的响应 = 真 fetch 每次的样子）
    const at = h.listUrls.length;
    fireEvent.click(screen.getByTestId("api-reload"));
    await waitFor(() => expect(h.listUrls.length).toBe(at + 1));
    await new Promise((r) => setTimeout(r, 200)); // 让 effect 有机会跑第二遍
    expect(screen.queryByTestId("api-detail-drawer")).toBeNull();
    expect(h.detailUrls).toHaveLength(0); // 也不该改而去敲按 id 的那条
  });
});

// ── D286 顶层标签精确筛选：与 keyword 是两个口，各打各的参数 ────────────────────
describe("D286 标签精确筛选", () => {
  it("api-tags-filter 回车 → 列表请求带 tag（trim 后上线），打字零请求", async () => {
    const h = serverMock([def({ tags: ["回归"] })]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    // 预设筛选住在高级搜索浮层里：先开面板，再操作筛选件（用户同一条路径）
    fireEvent.click(await screen.findByTestId("lt-search"));
    const input = await screen.findByTestId("api-tags-filter");
    expect(input.tagName).toBe("INPUT");
    const base = h.listUrls.length;
    fireEvent.change(input, { target: { value: "  回归  " } });
    await new Promise((r) => setTimeout(r, 120));
    expect(h.listUrls.length).toBe(base); // 打字不请求（筛在服务端）
    pressEnter(input);
    await waitFor(() => expect(h.listUrls.length).toBe(base + 1));
    expect(lastListQ(h).get("tag")).toBe("回归");
    expect(lastListQ(h).has("keyword")).toBe(false); // 两个口互不冒充
  });
});

// ── D333：接口定义关注（星 + 视图轴）───────────────────────────────────────────
// 自带一份 mockBackend 而不是改 serverMock：serverMock 是全文件二十来条用例共用的桩，
// 为两条新用例去动它的行形状，等于让二十条用例替我担保（改一处全表重跑的代价与噪音
// 都不必付）。这里只需要「列表 + 关注」两件事。
describe("D333 接口关注", () => {
  const TWO = [def({ id: "d1" }), def({ id: "d2", name: "退款", path: "/refund" })];

  function followMock(rows: ApiDef[], init: string[] = []) {
    const listUrls: string[] = [];
    const followed = new Set(init);
    const resp = (json: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    const rowWith = (r: ApiDef): ApiDef => ({ ...r, followed: followed.has(r.id) });
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api-modules")) return resp({ tree: [], recycled: [] });
      // 关注回执按「库里现在几行」现算（后端 follower_count 是操作后现查的行数，不是本次增量）
      if (/\/api-definitions\/[^/?]+\/(un)?follow$/.test(url)) {
        const id = decodeURIComponent(url.split("/api-definitions/")[1].split("/")[0]);
        if (url.endsWith("/unfollow")) followed.delete(id); else followed.add(id);
        return resp({ following: url.endsWith("/follow"), follower_count: followed.size });
      }
      if (/\/api-definitions\?/.test(url)) {
        listUrls.push(url);
        const q = new URL(url, "http://x").searchParams;
        const wantRecycled = q.get("recycled") === "true";
        const wantFollowed = q.get("followed_by_me") === "true";
        const hit = rows.filter((r) => (r.status === "recycled") === wantRecycled
          && (!wantFollowed || followed.has(r.id)));
        return resp({ items: hit.map(rowWith), next_cursor: null, total: hit.length });
      }
      if (/\/api-definitions\/[^/?]/.test(url)) {
        const id = decodeURIComponent(url.split("/api-definitions/")[1].split("?")[0]);
        const one = rows.find((r) => r.id === id);
        return one ? resp(rowWith(one)) : resp({ code: "not_found", message: "接口不存在" }, 404);
      }
      return resp({ items: [], next_cursor: null, tree: [], recycled: [] });
    }) as unknown as typeof fetch;
    return { listUrls, followed };
  }
  const listQs = (urls: string[]) => urls.map((u) => new URL(u, "http://x").searchParams);

  it("点星：POST /follow 带 project_id+definition_id，回执改本行且不重取整页", async () => {
    followMock(TWO);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-follow-d1");
    const star = (): HTMLElement => screen.getByTestId("api-follow-d1");
    expect(star().getAttribute("data-followed")).toBe("0");
    const listGets = () => (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => /\/api-definitions\?/.test(String(c[0]))).length;
    const before = listGets();

    fireEvent.click(star());
    await waitFor(() => expect(screen.getByTestId("api-follow-d1")
      .getAttribute("data-followed")).toBe("1"));
    const call = (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .find((c) => /\/api-definitions\/d1\/follow$/.test(String(c[0])));
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call![1]?.body))).toEqual({ project_id: "p1", definition_id: "d1" });
    expect(listGets()).toBe(before); // 以回执为准 ≠ 点完重取整页
  });

  it("「我关注的」上线的是 followed_by_me，且筛的是库里真关注的那几行（含反向对照）", async () => {
    const h = followMock(TWO, ["d2"]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-follow-d1");
    expect(listQs(h.listUrls).some((q) => q.has("followed_by_me"))).toBe(false);

    fireEvent.click(await screen.findByTestId("lt-search"));
    fireEvent.click(await screen.findByTestId("api-followed-only"));
    await waitFor(() => expect(screen.getAllByTestId("api-row").map((e) => e.textContent))
      .toEqual(["退款"]));
    expect(listQs(h.listUrls)[h.listUrls.length - 1].get("followed_by_me")).toBe("true");
    // 反向对照：只剩一行的断言若没有「关回来是两行」这条腿，把全行标成关注的实现同样过
    fireEvent.click(screen.getByTestId("api-followed-only"));
    await waitFor(() => expect(screen.getAllByTestId("api-row")).toHaveLength(2));
  });

  it("回收站视图里星照旧画、照旧点得掉（后端不判回收站，前端不许自己先摘把手）", async () => {
    followMock([def({ id: "t1", name: "删掉的甲", status: "recycled" })], ["t1"]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("module-recycled-toggle"));
    const star = await screen.findByTestId("api-follow-t1");
    expect(star.getAttribute("data-followed")).toBe("1");
    // 视图轴按钮在这一页不出现（它管「这一页给不给看」，与逐行摘星两件事）
    expect(screen.queryByTestId("api-followed-only")).toBeNull();

    fireEvent.click(star);
    await waitFor(() => expect(screen.getByTestId("api-follow-t1")
      .getAttribute("data-followed")).toBe("0"));
  });

  it("READONLY：没有星（写位），但「我关注的」读视图仍在", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "READONLY", my_perms: undefined } });
    followMock(TWO);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    expect(screen.queryByTestId("api-follow-d1")).toBeNull();
    fireEvent.click(await screen.findByTestId("lt-search"));
    expect(await screen.findByTestId("api-followed-only")).toBeTruthy();
  });
});

describe("D341 站内接口文档视图（A18，§137.2 裁定）", () => {
  // 文档视图的行 = 带 request 的完整接口（卡片要渲染 request JSON）；def() 缺省 request:null，
  // 这里显式给 request。桩桩照抄后端契约：doc-page 按 current/size 切片 + 报真 total，
  // 且**只收非回收行**（回收行不进入文档阅读面）。
  const DOC_ROWS = [
    { ...def({ id: "d1", name: "查询订单", request: { method: "GET", url: "https://api.x/order/1" } as never }),
      followed: false },
    { ...def({ id: "d2", name: "退款", path: "/refund", status: "recycled" }) },
  ];

  function docMock(opts: { rows?: ApiDef[]; fail?: boolean; totalOverride?: number } = {}) {
    const rows = opts.rows ?? DOC_ROWS.filter((r) => r.status !== "recycled");
    const docUrls: string[] = [];
    const resp = (json: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api-modules")) return resp({ tree: [], recycled: [] });
      if (url.includes("/api-definitions/doc-page")) {
        docUrls.push(url);
        if (opts.fail) return resp({ code: "boom", message: "后端炸了" }, 500);
        const q = new URL(url, "http://x").searchParams;
        const size = Number(q.get("size") ?? "20");
        const current = Number(q.get("current") ?? "1");
        const slice = rows.slice((current - 1) * size, (current - 1) * size + size);
        return resp({ items: slice, total: opts.totalOverride ?? rows.length,
          current, size: size });
      }
      // 列表页自身那一路给空页（本组用例只钉文档抽屉，不重测列表）
      if (/\/api-definitions\?/.test(url)) {
        return resp({ items: [], next_cursor: null, total: 0 });
      }
      return resp({ items: [], next_cursor: null, tree: [], recycled: [], scopes: {} });
    }) as unknown as typeof fetch;
    return { docUrls };
  }

  it("点 [文档] → GET /api-definitions/doc-page（带 project_id+current）→ 画可折叠卡片（方法+路径+请求 JSON）", async () => {
    const h = docMock();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const btn = await screen.findByTestId("api-view-doc");
    expect(screen.queryByTestId("api-doc-drawer")).toBeNull(); // 点之前抽屉没上桌
    fireEvent.click(btn);
    // 打的是 doc-page 端点，且带了项目与页码口径
    await waitFor(() => expect(h.docUrls.length).toBeGreaterThanOrEqual(1));
    const q = new URL(h.docUrls[0], "http://x").searchParams;
    expect(q.get("project_id")).toBe("p1");
    expect(q.get("current")).toBe("1");
    // 非回收行 d1 进文档面，回收行 d2 不进来（后端 doc-page 已把回收行挡在谓词外）
    const drawer = await screen.findByTestId("api-doc-drawer");
    expect(within(drawer).getByText("查询订单")).toBeTruthy();
    expect(within(drawer).queryByText("退款")).toBeNull();
    // 展开卡片，request JSON 渲染出来（卡片 body 是 api-doc-card）
    const panel = within(drawer).getByRole("button", { name: /查询订单/ });
    fireEvent.click(panel);
    const card = await screen.findByTestId("api-doc-card");
    expect(card.textContent).toContain("https://api.x/order/1");
  });

  it("空数据：doc-page 回空 items → 画「没有可浏览的接口文档」，不冒充有内容", async () => {
    docMock({ rows: [] });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-view-doc"));
    expect(await screen.findByTestId("api-doc-empty")).toBeTruthy();
  });

  it("拉挂：doc-page 500 → 摊开说 + 重试，卡片不泄漏", async () => {
    docMock({ fail: true });
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-view-doc"));
    expect(await screen.findByTestId("api-doc-error")).toBeTruthy();
    expect(screen.queryByTestId("api-doc-card")).toBeNull();
    // 重试把手在 DOM（点它再打一次 doc-page，本例不真发，只钉「能重试」这件事）
    expect(screen.getByTestId("api-doc-retry")).toBeTruthy();
  });

  it("无 api:def:read 权限：[文档] 不在 DOM（隐藏不是禁用）", async () => {
    useAuth.setState({
      user: { id: "u2", account: "b", name: "李四", email: null, is_system_admin: false, status: "active" },
      project: { ...PROJECT, my_role: "READONLY", my_perms: ["api:def:update"] }, ready: true,
    });
    docMock();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("page-api");
    expect(screen.queryByTestId("api-view-doc")).toBeNull();
  });

  it("回收站视图：[文档] 不出现（文档是阅读面，不是回收站的事）", async () => {
    docMock();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("module-recycled-toggle"));
    expect(screen.queryByTestId("api-view-doc")).toBeNull();
  });
});

// ── D400 基础信息：状态 + 责任人可写（api.tsx 的前端半边）───────────────────────
// 后端那侧钉的是「能不能写」（成员资格、三态、complete 要有请求）。这里钉的是**发不发**：
// ① 没改的字段整键不发——恒发 status 会和后端「按请求推导状态」抢同一列，恒发
//    owner_set 会在原负责人是已删账号时让「一个字没改的保存」当场 422；
// ② 新建留空请求 URL 时整个 request 不发 null——后端 RequestObject.url 是 min_length=1，
//    把清洗后的空 URL 递过去，用户先撞「url：String should have at least 1 character」，
//    连草稿都建不出来（MS 新建页就是「先占个名」这个形状）；
// ③ 责任人候选只来自成员表，但当前负责人哪怕不在成员表也要画得出名字，不能露裸 UUID。
describe("D400 编辑器的状态与责任人", () => {
  function member(id: string, name: string) {
    return { id: "pm-" + id, project_id: "p1", user_id: id, role_code: "MEMBER", account: id, name };
  }
  /** members 不传 = 成员接口回 500，用来验「取不到时画空下拉而不是崩」。 */
  function mockAll(items: ApiDef[], members?: Array<ReturnType<typeof member>>) {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/projects/") && url.includes("/members")) {
        if (members === undefined) {
          return { ok: false, status: 500, json: async () => ({ code: "boom" }) } as unknown as Response;
        }
        return { ok: true, status: 200,
          json: async () => ({ items: members, next_cursor: null }) } as unknown as Response;
      }
      const json = url.includes("/api-modules")
        ? { tree: [], recycled: [] }
        : url.includes("/api-definitions")
          ? { items, next_cursor: null }
          : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} };
      return { ok: true, status: 200, json: async () => json } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  /** 按方法抓 body：POST 与 PATCH 分开抓，别让「发错方法」蒙过断言。 */
  function bodiesBy(method: string): Record<string, unknown>[] {
    return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => String(c[1]?.method ?? "").toUpperCase() === method
        && String(c[0]).includes("/api-definitions"))
      .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
  }
  function openSelect(testId: string): void {
    const sel = document.querySelector('[data-testid="' + testId + '"]') as HTMLElement;
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector")!);
  }
  function optionTexts(): (string | null)[] {
    const dds = Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden)"));
    return Array.from(dds[dds.length - 1].querySelectorAll(".ant-select-item-option-content"))
      .map((n) => n.textContent);
  }
  function pick(label: string): void {
    const el = Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content"))
      .find((n) => n.textContent === label) as HTMLElement;
    fireEvent.click(el);
  }
  const chosen = (testId: string) => document
    .querySelector('[data-testid="' + testId + '"] .ant-select-selection-item')?.textContent;

  it("新建：状态起步「草稿」、责任人「未指派」；候选只来自成员接口", async () => {
    mockAll([], [member("u2", "李四"), member("u3", "王五")]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-new"));
    await screen.findByTestId("def-name");
    expect(chosen("def-status")).toBe("草稿");
    expect(document.querySelector('[data-testid="def-owner"] .ant-select-selection-item')).toBeNull();
    expect(document.querySelector('[data-testid="def-owner"] .ant-select-selection-placeholder')?.textContent)
      .toBe("未指派");
    openSelect("def-owner");
    await waitFor(() => expect(optionTexts()).toEqual(["李四", "王五"]));
  });

  it("新建留空请求 URL → POST 的 request 是 null（键在），一个键都不多发", async () => {
    mockAll([]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-new"));
    fireEvent.change(await screen.findByTestId("def-name"), { target: { value: "先占个名" } });
    fireEvent.change(screen.getByTestId("def-path"), { target: { value: "/todo" } });
    fireEvent.click(screen.getByTestId("api-save"));
    await waitFor(() => expect(bodiesBy("POST").length).toBe(1));
    const body = bodiesBy("POST")[0];
    // 键必须在、值是 null：省略键等于「没提交这个字段」，后端照旧按有无请求推导状态
    expect("request" in body).toBe(true);
    expect(body.request).toBeNull();
    // 状态没动过 = 不发，由后端那一判据给 draft；责任人同理
    expect("status" in body).toBe(false);
    expect("owner_id" in body).toBe(false);
  });

  it("新建填了 URL 并点「完整」→ POST 带 status=complete 与真 request；选人带 owner_id", async () => {
    mockAll([], [member("u2", "李四")]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-new"));
    fireEvent.change(await screen.findByTestId("def-name"), { target: { value: "查订单" } });
    fireEvent.change(screen.getByTestId("def-path"), { target: { value: "/order" } });
    fireEvent.change(screen.getByTestId("req-url"), { target: { value: "http://svc/order" } });
    openSelect("def-status");
    pick("完整");
    await waitFor(() => expect(chosen("def-status")).toBe("完整"));
    openSelect("def-owner");
    pick("李四");
    await waitFor(() => expect(chosen("def-owner")).toBe("李四"));
    fireEvent.click(screen.getByTestId("api-save"));
    await waitFor(() => expect(bodiesBy("POST").length).toBe(1));
    const body = bodiesBy("POST")[0];
    expect(body.status).toBe("complete");
    expect(body.owner_id).toBe("u2");
    expect((body.request as Record<string, unknown>).url).toBe("http://svc/order");
  });

  it("编辑一个字没改：PATCH 里 status / owner_id / owner_set 三键都不在", async () => {
    mockAll([def({ id: "d1", status: "complete", owner_id: "u9", owner_name: "赵六" })],
      [member("u2", "李四")]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-row"));
    await screen.findByTestId("api-detail-drawer");
    fireEvent.click(await screen.findByTestId("detail-edit"));
    // 同帧对照：受控值真回填了（不是「下拉压根没这两枚」造成的键缺失）
    await waitFor(() => expect(chosen("def-status")).toBe("完整"));
    expect(chosen("def-owner")).toBe("赵六");
    fireEvent.change(await screen.findByTestId("def-name"), { target: { value: "只改个名" } });
    fireEvent.click(screen.getByTestId("api-save"));
    await waitFor(() => expect(bodiesBy("PATCH").length).toBe(1));
    const body = bodiesBy("PATCH")[0];
    expect(body.name).toBe("只改个名");
    expect("status" in body).toBe(false);
    expect("owner_id" in body).toBe(false);
    expect("owner_set" in body).toBe(false);
  });

  it("编辑改状态与责任人 → PATCH 带 status 与 owner_id + owner_set:true", async () => {
    mockAll([def({ id: "d1", status: "complete", owner_id: "u9", owner_name: "赵六" })],
      [member("u2", "李四")]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-row"));
    await screen.findByTestId("api-detail-drawer");
    fireEvent.click(await screen.findByTestId("detail-edit"));
    await waitFor(() => expect(chosen("def-status")).toBe("完整"));
    openSelect("def-status");
    pick("草稿");
    await waitFor(() => expect(chosen("def-status")).toBe("草稿"));
    openSelect("def-owner");
    pick("李四");
    await waitFor(() => expect(chosen("def-owner")).toBe("李四"));
    fireEvent.click(screen.getByTestId("api-save"));
    await waitFor(() => expect(bodiesBy("PATCH").length).toBe(1));
    expect(bodiesBy("PATCH")[0]).toMatchObject({ status: "draft", owner_id: "u2", owner_set: true });
  });

  it("当前责任人不在成员表（管理员建的接口）→ 画名字，不画裸 UUID", async () => {
    // 成员表里只有李四，但这条接口的 owner 是 u9（管理员建的，或那人已不在项目里）
    mockAll([def({ id: "d1", status: "complete", owner_id: "u9", owner_name: "赵六" })],
      [member("u2", "李四")]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-row"));
    await screen.findByTestId("api-detail-drawer");
    fireEvent.click(await screen.findByTestId("detail-edit"));
    await waitFor(() => expect(chosen("def-owner")).toBe("赵六"));
    // 打开下拉：成员 + 当前负责人都在，用户能换人，也不会以为这格是空的
    openSelect("def-owner");
    await waitFor(() => expect(optionTexts()).toEqual(["李四", "赵六"]));
  });

  it("owner_name 为空（账号已删）→ 说「已删除 <id 前 8 位>」，不画空名字也不画全 UUID", async () => {
    mockAll([def({ id: "d1", status: "draft", owner_id: "3f2a1c90-7788-4b00-9aaa-bbbbbbbbbbbb",
      owner_name: null })], [member("u2", "李四")]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-row"));
    await screen.findByTestId("api-detail-drawer");
    fireEvent.click(await screen.findByTestId("detail-edit"));
    await waitFor(() => expect(chosen("def-owner")).toBe("已删除 3f2a1c90"));
  });

  it("成员接口 500 → 空下拉 + 那句「成员没取到」，新建流程不受影响", async () => {
    mockAll([], undefined);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId("api-new"));
    const hint = await screen.findByText("成员没取到：这枚下拉是空的，不是本项目没人");
    expect(hint).not.toBeNull();
    fireEvent.change(await screen.findByTestId("def-name"), { target: { value: "照样能建" } });
    fireEvent.change(screen.getByTestId("def-path"), { target: { value: "/ok" } });
    fireEvent.click(screen.getByTestId("api-save"));
    await waitFor(() => expect(bodiesBy("POST").length).toBe(1));
    expect(bodiesBy("POST")[0].name).toBe("照样能建");
  });
});

// ── D-1：「最近结果」三态（pending / unknown / 真值互斥）+ 分片并发 ─────────────
// 变异即红：① 删 BadgeCell 的 pending 分支 → 「在途」站红；② 把分片 Promise.all 退回
// 串行 for → 「并发」站 peak 从 10 掉回 1 红；③ 把 RUN_BADGE_CHUNK 改 20 → 「并发」站
// 20 行一锅端，peak 变 20，「同帧在途最多 10」红。
describe("最近结果 pending 态与分片并发（D-1）", () => {
  /** defs 先行；/runs 全部挂起在外部闸门里，由测试决定何时放行。 */
  function heldRuns(n: number) {
    const waiters: Array<() => void> = [];
    let active = 0;
    let peak = 0;
    const rows = Array.from({ length: n }, (_, i) => def({ id: "d" + (i + 1), name: "接口" + (i + 1) }));
    const resp = (json: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/runs?")) {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise<void>((res) => { waiters.push(res); });
        active -= 1;
        return resp({ items: [], next_cursor: null });
      }
      if (/\/api-definitions\?/.test(url)) return resp({ items: rows, next_cursor: null, total: rows.length });
      return resp({ items: [], next_cursor: null, tree: [], recycled: [], scopes: {} });
    }) as unknown as typeof fetch;
    return {
      /** 当前挂在闸门里的 /runs 请求数 */
      waiting: () => waiters.length,
      peak: () => peak,
      releaseAll: () => { const ws = waiters.splice(0); for (const w of ws) w(); },
    };
  }

  it("/runs 在途 → 徽标格画「—」+ run-badge-pending，绝不是「未运行」；结算后熄灭", async () => {
    const gate = heldRuns(1);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    // 请求确实已上线（不是「压根没发」骗过下面的断言）
    await waitFor(() => expect(gate.waiting()).toBeGreaterThanOrEqual(1));
    const pending = await screen.findByTestId("run-badge-pending");
    expect(pending.textContent).toBe("—");
    const cell = pending.closest("td") as HTMLElement;
    // 「还没问到」不许演成实测结论：在途格里既无「未运行」也无「没取到」
    expect(cell.textContent).not.toContain("未运行");
    expect(cell.textContent).not.toContain("运行记录没取到");
    // 三态互斥：pending 帧里 unknown 与真徽标一条都不许在同屏
    expect(screen.queryByTestId("run-badge-unknown")).toBeNull();
    expect(screen.queryByTestId("run-badge")).toBeNull();
    // Tooltip 口径整串钉死
    fireEvent.mouseEnter(pending);
    await screen.findByText("正在取最近结果");
    // 放行：真空行落回肯定的「未运行」，pending 整屏消失（收尾无值 → none/unknown，不再 pending）
    gate.releaseAll();
    await waitFor(() => expect(screen.queryByTestId("run-badge-pending")).toBeNull());
    expect((await screen.findAllByText("未运行")).length).toBe(1);
  });

  it("20 行同屏：/runs 同时在途的并发峰值 = 片宽 10（串行退回必掉回 1），两波取齐", async () => {
    const gate = heldRuns(20);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    // 第一片：10 条同时挂在闸门里（串行写法永远攒不出 >1）
    await waitFor(() => expect(gate.waiting()).toBe(10));
    // 第二片只有第一片结算后才发——此刻峰值必须恰好是片宽 10，不许 20 条一锅端
    expect(gate.peak()).toBe(10);
    expect(await screen.findAllByTestId("run-badge-pending")).toHaveLength(20);
    gate.releaseAll();
    // 第二波
    await waitFor(() => expect(gate.waiting()).toBe(10));
    gate.releaseAll();
    await waitFor(() => expect(screen.queryByTestId("run-badge-pending")).toBeNull());
    expect(gate.peak()).toBe(10);
  });
});

// ── D-4：403 与「加载失败」分流（api.tsx）────────────────────────────────────
// 病根：无读权限的人以前看到「接口列表加载失败」——缺权限被演成等一会儿就好。
// 现在三条腿：① 服务端 403 → 权限句（含「刷新不会改变结论」）；② 5xx → 后端原文 +
// 「接口列表加载失败」；③ 两者互斥且随最近一次失败切换，不许互换。
// 外加整页锁：既无 api:def:read 也无 api:def:create → 不渲染列表（apiHome 同款锁屏）。
describe("接口列表 403 与加载失败分流 + 整页锁（D-4）", () => {
  const DENIED_MSG = "你已不是本项目成员或没有读取接口列表的权限，刷新不会改变结论";
  function statusMock(status: number, message: string) {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api-definitions?")) {
        return { ok: false, status,
          json: async () => ({ code: "denied", message, details: null }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => (url.includes("/api-definitions")
        ? { items: [], next_cursor: null, total: 0 }
        : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }

  it("首屏 403：Alert 说权限句，绝不是「加载失败」句式", async () => {
    statusMock(403, "没有权限");
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const alert = await screen.findByTestId("api-def-load-error");
    expect(alert.textContent).toContain("没有接口列表的读取权限");
    expect(alert.textContent).toContain(DENIED_MSG);
    // 不许互换：403 屏上不得出现失败兜底句（「接口列表加载失败」是 5xx/网络的专属标题）
    expect(alert.textContent).not.toContain("接口列表加载失败");
    // 也不许把后端那句没信息量的「没有权限」顶替掉「刷新不会改变结论」
    expect(alert.querySelector(".ant-alert-close-icon")).toBeNull();
  });

  it("500 → 403 → 500：标题与描述跟着最近一次失败走，两句不互换", async () => {
    statusMock(500, "接口库挂了");
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    let alert = await screen.findByTestId("api-def-load-error");
    expect(alert.textContent).toContain("接口列表加载失败");
    expect(alert.textContent).toContain("接口库挂了");
    expect(alert.textContent).not.toContain(DENIED_MSG);
    // 换权限失败：翻成 403，点刷新重取
    statusMock(403, "没有权限");
    fireEvent.click(screen.getByTestId("api-reload"));
    await waitFor(() =>
      expect(screen.getByTestId("api-def-load-error").textContent).toContain("没有接口列表的读取权限"));
    expect(screen.getByTestId("api-def-load-error").textContent).not.toContain("接口列表加载失败");
    // 再翻回 500：权限句必须让位（不能停在上一句结论上）
    statusMock(500, "接口库挂了");
    fireEvent.click(screen.getByTestId("api-reload"));
    await waitFor(() =>
      expect(screen.getByTestId("api-def-load-error").textContent).toContain("接口列表加载失败"));
    alert = screen.getByTestId("api-def-load-error");
    expect(alert.textContent).not.toContain(DENIED_MSG);
  });

  it("读位建位都缺：整页锁屏，列表/新建/Alert 一概不渲染（隐藏不是禁用）", async () => {
    // 给一位 update 而不给 read/create：空数组会被 patternsForProject 兜底回角色表
    // （perms.ts:48 走 READONLY 的 *:read），演不出「服务端明说你没有读位」。
    useAuth.setState({
      project: { ...PROJECT, my_role: "READONLY", my_perms: ["api:def:update"] },
    });
    serverMock([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const gate = await screen.findByTestId("apidef-no-gate");
    expect(within(gate).getByTestId("apidef-no-gate-body")).not.toBeNull();
    expect(gate.textContent).toContain("缺少 api:def:read 权限，接口列表不可见");
    expect(within(gate).getByText("缺少 api:def:read 权限，接口列表不可见")).not.toBeNull();
    // 锁屏 = 没有列表、没有新建、也没有那条误诊的失败 Alert
    expect(screen.queryAllByTestId("api-row")).toHaveLength(0);
    expect(screen.queryByTestId("api-new")).toBeNull();
    expect(screen.queryByTestId("api-def-load-error")).toBeNull();
    // 页壳还在（page-api 挂在 ApiPage 包装层，锁的是工作台不是路由）
    expect(screen.getByTestId("page-api")).not.toBeNull();
  });

  it("只有建位：不被锁屏没收（api-new 可达），列表 403 由权限句解释", async () => {
    useAuth.setState({
      project: { ...PROJECT, my_role: "READONLY", my_perms: ["api:def:create"] },
    });
    statusMock(403, "没有权限");
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    expect(await screen.findByTestId("api-new")).not.toBeNull();
    expect(screen.queryByTestId("apidef-no-gate")).toBeNull();
    const alert = await screen.findByTestId("api-def-load-error");
    expect(alert.textContent).toContain(DENIED_MSG);
  });
});

// D513：接口列表协议筛选器进 URL。协议下拉本身在 ModuleTree 顶栏（D399 已落地），
// 这一刀补的是「URL 双向同步」：进场读 ?protocol= 还原协议轴，切换写回 URL（replace）。
// 验收口径：选 TCP 后列表只剩 TCP 且 URL 带 ?protocol=tcp，刷新后仍在。
/** 路由探针：MemoryRouter 不动 window.location，断言 URL 必须读路由自己的 location。 */
function LocationProbe(): null {
  const loc = useLocation();
  (globalThis as Record<string, unknown>).__tpLoc = loc.search;
  return null;
}

describe("D513 接口列表协议筛选器（URL 双向同步）", () => {
  function lastDropdown(): HTMLElement {
    const dds = Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden)"));
    return dds[dds.length - 1] as HTMLElement;
  }
  function clickOption(label: string): void {
    const el = Array.from(lastDropdown().querySelectorAll(".ant-select-item-option-content"))
      .find((n) => n.textContent === label) as HTMLElement;
    fireEvent.click(el);
  }

  it("进场读 ?protocol=tcp：协议下拉回显 TCP，列表请求带 protocol=tcp 且只剩 TCP 行", async () => {
    const h = serverMock([
      def({ id: "d1", name: "HTTP 接口", protocol: "http" }),
      def({ id: "d2", name: "TCP 口", protocol: "tcp", method: "TCP" }),
    ]);
    render(<MemoryRouter initialEntries={["/api?protocol=tcp"]}><ApiPage /></MemoryRouter>);
    // 协议下拉回显 TCP（ModuleTree 顶栏的 module-protocol）
    const sel = await screen.findByTestId("module-protocol");
    await waitFor(() => expect(sel.querySelector(".ant-select-selection-item")?.textContent).toBe("TCP"));
    // 列表请求带 protocol=tcp，且只剩 TCP 行
    await waitFor(() => expect(h.listUrls.length).toBeGreaterThan(0));
    expect(lastListQ(h).get("protocol")).toBe("tcp");
    await waitFor(() => expect(screen.queryAllByTestId("api-row")).toHaveLength(1));
    expect(screen.getByTestId("api-row").textContent).toContain("TCP 口");
  });

  it("切换协议写回 URL：选 TCP 后地址带 ?protocol=tcp，列表请求同带", async () => {
    const h = serverMock([
      def({ id: "d1", name: "HTTP 接口", protocol: "http" }),
      def({ id: "d2", name: "TCP 口", protocol: "tcp", method: "TCP" }),
    ]);
    render(<MemoryRouter><LocationProbe /><ApiPage /></MemoryRouter>);
    const sel = await screen.findByTestId("module-protocol");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector")!);
    clickOption("TCP");
    // 地址栏带 protocol=tcp（replace 写入，不堆历史）——读路由自己的 location
    await waitFor(() => expect((globalThis as Record<string, unknown>).__tpLoc).toContain("protocol=tcp"));
    // 列表请求也带 protocol=tcp，且只剩 TCP 行
    await waitFor(() => expect(lastListQ(h).get("protocol")).toBe("tcp"));
    await waitFor(() => expect(screen.queryAllByTestId("api-row")).toHaveLength(1));
    expect(screen.getByTestId("api-row").textContent).toContain("TCP 口");
  });
});

// D732：接口定义页的左栏顶栏对齐 MS 后，接口列表默认视图只筛 HTTP；首页「接口定义数」下钻
// ?drill=api_def 仍按全协议口径，URL 显式 ?protocol= 优先（大小写归一）。
// 钉：① 默认挂载首屏只发一次请求，协议轴 protocol=http 同时上线到列表与模块树；
// ② 大写 ?protocol=HTTP 归一；③ drill 入口不带 protocol（带 status=complete 条件）；
// ④ 清空协议（全部协议）后请求不带 protocol；⑤ 非 HTTP 协议筛空才给「清除筛选」，点它把轴清掉。
describe("D732 接口列表默认 HTTP 协议视图", () => {
  function lastDropdown2(): HTMLElement {
    const dds = Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden)"));
    return dds[dds.length - 1] as HTMLElement;
  }
  function optionByText(label: string): HTMLElement | undefined {
    return Array.from(lastDropdown2().querySelectorAll(".ant-select-item-option-content"))
      .find((n) => n.textContent === label) as HTMLElement | undefined;
  }
  async function pickProtocol(label: string): Promise<void> {
    const sel = await screen.findByTestId("module-protocol");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector")!);
    await waitFor(() => expect(optionByText(label)).toBeTruthy(), { timeout: 4000 });
    fireEvent.click(optionByText(label)!);
  }
  const emptyDesc = () => document
    .querySelector(".ant-table-placeholder .ant-empty-description, .ant-table-placeholder .tp-empty-title")?.textContent ?? "";

  it("默认没带 protocol：首屏请求带 protocol=http（列表 + 模块树），300ms 内只发一次列表请求，URL 不写默认值", async () => {
    const h = serverMock([def({ id: "d1", name: "HTTP 接口", protocol: "http" })]);
    render(<MemoryRouter><LocationProbe /><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    await new Promise((r) => setTimeout(r, 300));
    const listCalls = h.listUrls.filter((u) => u.includes("/api-definitions?"));
    expect(listCalls).toHaveLength(1);
    expect(new URL(listCalls[0], "http://x").searchParams.get("protocol")).toBe("http");
    // 模块树的请求也带同一条协议轴（两边同源，不会「树全、列表筛」）
    const calls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
    const mod = calls.filter((u) => u.includes("/api-modules"));
    expect(mod.length).toBeGreaterThan(0);
    expect(new URL(mod[0], "http://x").searchParams.get("protocol")).toBe("http");
    // 默认视图不往地址栏写 protocol（只有用户改过 / URL 带进来才写）
    expect(String((globalThis as Record<string, unknown>).__tpLoc ?? "")).not.toContain("protocol=");
  });

  it("?protocol=HTTP（首页协议下钻的大写写法）大小写归一：请求带 protocol=http，回显 HTTP", async () => {
    const h = serverMock([def({ id: "d1", name: "HTTP 接口", protocol: "http" })]);
    render(<MemoryRouter initialEntries={["/api?protocol=HTTP"]}><ApiPage /></MemoryRouter>);
    const sel = await screen.findByTestId("module-protocol");
    await waitFor(() => expect(sel.querySelector(".ant-select-selection-item")?.textContent).toBe("HTTP"));
    await waitFor(() => expect(h.listUrls.length).toBeGreaterThan(0));
    expect(lastListQ(h).get("protocol")).toBe("http");
    expect(await screen.findAllByTestId("api-row")).toHaveLength(1);
  });

  it("?drill=api_def（接口定义数下钻）：没有 protocol 参数，filter 带 status=complete（全协议口径）", async () => {
    const h = serverMock([
      def({ id: "d1", name: "HTTP 接口", protocol: "http" }),
      def({ id: "d2", name: "TCP 口", protocol: "tcp", method: "TCP" }),
    ]);
    render(<MemoryRouter initialEntries={["/api?drill=api_def"]}><ApiPage /></MemoryRouter>);
    await waitFor(() => expect(h.listUrls.length).toBeGreaterThan(0));
    const q = lastListQ(h);
    expect(q.get("protocol")).toBeNull();
    const f = JSON.parse(q.get("filter") ?? "{}") as { conditions?: { field: string; value: string }[] };
    expect((f.conditions ?? []).some((c) => c.field === "status" && c.value === "complete")).toBe(true);
    // 全协议：http 行与 tcp 行都在（不被默认 HTTP 截掉）
    await waitFor(() => expect(screen.queryAllByTestId("api-row")).toHaveLength(2));
  });

  it("选「全部协议」（清空下拉）→ URL 删掉 protocol，列表请求不再带 protocol，两行都回来", async () => {
    const h = serverMock([
      def({ id: "d1", name: "HTTP 接口", protocol: "http" }),
      def({ id: "d2", name: "TCP 口", protocol: "tcp", method: "TCP" }),
    ]);
    render(<MemoryRouter><LocationProbe /><ApiPage /></MemoryRouter>);
    await waitFor(() => expect(h.listUrls.length).toBeGreaterThan(0));
    expect(lastListQ(h).get("protocol")).toBe("http");
    const sel = await screen.findByTestId("module-protocol");
    await waitFor(() => expect(sel.querySelector(".ant-select-clear")).not.toBeNull());
    fireEvent.mouseDown(sel.querySelector(".ant-select-clear")!);
    await waitFor(() => expect(lastListQ(h).get("protocol")).toBeNull());
    expect(String((globalThis as Record<string, unknown>).__tpLoc)).not.toContain("protocol=");
    await waitFor(() => expect(screen.queryAllByTestId("api-row")).toHaveLength(2));
  });

  it("默认 HTTP 筛空（空列表）：仍是「还没有接口」空态，不给 api-empty-clear", async () => {
    serverMock([]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await waitFor(() => expect(document.querySelector(".ant-table-placeholder")).not.toBeNull());
    expect(emptyDesc()).toBe("还没有接口");
    expect(screen.queryByTestId("api-empty-clear")).toBeNull();
    expect(screen.getByTestId("api-new-empty")).not.toBeNull();
  });

  it("切 TCP 筛空才给「清除筛选」，点它把协议轴清掉（请求不带 protocol，URL 无 protocol）", async () => {
    const h = serverMock([def({ id: "d1", name: "HTTP 接口", protocol: "http" })]);
    render(<MemoryRouter><LocationProbe /><ApiPage /></MemoryRouter>);
    await screen.findAllByTestId("api-row");
    await pickProtocol("TCP");
    await waitFor(() => expect(screen.queryByTestId("api-row")).toBeNull());
    const clear = await screen.findByTestId("api-empty-clear");
    fireEvent.click(clear);
    await waitFor(() => expect(lastListQ(h).get("protocol")).toBeNull());
    expect(String((globalThis as Record<string, unknown>).__tpLoc)).not.toContain("protocol=");
    await screen.findAllByTestId("api-row");
  });
});

// D1043：接口详情抽屉的基础信息对齐 MS 接口编辑页「基础信息」六格。
// MS 是名称 / 责任人 / 模块 / 状态 / 标签 / 描述（标签、描述我方已有）；我方只读详情
// 此前只画了版本 / 标签 / 描述——责任人、模块、状态三格没有，读一条接口不知道它归谁、
// 在哪个模块、什么状态。这里补的是「同一份口径」，不另起一套词表：
//  · 责任人：owner_name 是后端 join 回填的人名；owner_id 有人但 owner_name 为 null = 账号已删，
//    必须说「已删除 <前 8 位>」而不是画「—」（同列表 D79 的账）。
//  · 模块：moduleName 是父层用同一棵树算好的 map；查不到 = 模块已回收 →「已回收模块」，不画裸 uuid。
//  · 状态：STATUS_TAG + StatusDot，与列表「接口状态」列同一份词表。
describe("D1043 详情抽屉基础信息：责任人 / 模块 / 状态", () => {
  function node(id: string, name: string, children: ModNode[] = []): ModNode {
    return { id, parent_id: null, name, sort: 0, status: "normal", count: 0, children };
  }
  /** 树与定义同屏：树非空才钉得死「查不到 → 已回收模块」这个语义（空 map 也会碰出回落文案）。 */
  function mockDetail(items: ApiDef[]): void {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.includes("/api-modules")
        ? { tree: [node("m-a", "订单域"), node("m-b", "结算域")], recycled: [] }
        : url.includes("/api-definitions")
          ? { items, next_cursor: null, total: items.length }
          : { items: [], next_cursor: null, scopes: {} };
      return { ok: true, status: 200, json: async () => body } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  /** 按行锁点开那条接口的详情：同页可能有多条（三条口径各一条），findByTestId 会「found multiple」。 */
  async function openDetail(id: string): Promise<HTMLElement> {
    await screen.findAllByTestId("api-row");
    const tr = document.querySelector<HTMLElement>('tr[data-row-key="' + id + '"]');
    expect(tr).not.toBeNull();
    const link = tr!.querySelector<HTMLElement>('[data-testid="api-row"]');
    expect(link).not.toBeNull();
    fireEvent.click(link as HTMLElement);
    const drawer = await screen.findByTestId("api-detail-drawer");
    expect(drawer.textContent).toContain("定义");
    return drawer;
  }

  it("责任人：owner_name 画名字；owner_id 为 null 画「—」；owner_id 在但名字查不到 →「已删除 <前8位>」", async () => {
    mockDetail([
      def({ id: "d1", name: "有人管", owner_id: "u1", owner_name: "王五" }),
      def({ id: "d2", name: "没人管", owner_id: null, owner_name: null }),
      def({ id: "d3", name: "账号已删", owner_id: "u-deleted-0123456789", owner_name: null }),
    ]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    // 三条同屏（def id 即 rowKey）：逐个点开，抽屉同一时刻只挂一份 DetailBody——
    // 所以每开下一条前先关掉上一个（点抽屉关闭钮不如直接重渲：cleanup 后再 render 最干净）。
    let drawer = await openDetail("d1");
    expect(within(drawer).getByTestId("detail-owner").textContent).toBe("王五");
    expect(drawer.textContent).not.toContain("u1");
    cleanup();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    drawer = await openDetail("d2");
    expect(within(drawer).getByTestId("detail-owner").textContent).toBe("—");
    cleanup();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    drawer = await openDetail("d3");
    // 不画成「—」（那是「没填」），也不画全 UUID；与列表列口径一致：已删除 + 前 8 位
    expect(within(drawer).getByTestId("detail-owner").textContent).toBe("已删除 u-delete");
  });

  it("模块：树里命中画模块名；module_id 为空画「—」；查不到 →「已回收模块」，不画裸 id", async () => {
    mockDetail([
      def({ id: "d1", name: "有模块", module_id: "m-b" }),
      def({ id: "d2", name: "未分类", module_id: null }),
      def({ id: "d3", name: "孤儿", module_id: "m-zombie" }),
    ]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const drawer = await openDetail("d1");
    // within 抽屉：侧栏树也有「结算域」，必须锁在抽屉内才不是假绿
    expect(within(drawer).getByTestId("detail-module").textContent).toBe("结算域");
    expect(within(drawer).getByTestId("detail-module").textContent).not.toContain("m-b");
    // 关掉抽屉（Drawer 的 × / 取消）后换下一条：直接 cleanup 重渲，避免依赖抽屉关闭按钮锚点
    cleanup();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    expect(within(await openDetail("d2")).getByTestId("detail-module").textContent).toBe("—");
    cleanup();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    expect(within(await openDetail("d3")).getByTestId("detail-module").textContent).toBe("已回收模块");
  });

  it("状态：complete →「完整」、draft →「草稿」，与列表状态列同一份词表（StatusDot 点+字）", async () => {
    mockDetail([def({ id: "d1", name: "完整接口", status: "complete" })]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const drawer = await openDetail("d1");
    const dot = within(drawer).getByTestId("detail-status");
    expect(dot.textContent).toBe("完整");
    expect(dot.className).toContain("tp-dot--ok");
    cleanup();
    mockDetail([def({ id: "d1", name: "草稿接口", status: "draft" })]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const dd = within(await openDetail("d1")).getByTestId("detail-status");
    expect(dd.textContent).toBe("草稿");
    expect(dd.className).toContain("tp-dot--warn");
  });
});

// D1044：接口详情抽屉补「创建时间 / 更新时间」两格。
// 列表有这两列（:1927 / :1965），只读详情此前没有这两个时刻。字段与列表同源（ApiDef.created_at /
// updated_at，后端 ApiDefOut 已出参），只差把值摆到详情里。
// 口径同 shared/timefmt：UTC 存 / Asia/Shanghai 展示，详情到秒（同变更记录 :3399 的 datetimeFormat）。
// 空 / 非法 → fmtTime 回 null → 画「—」，不编假时刻，也不截 ISO 串（那是 UTC 钟点假绿）。
// 「创建人」本轮不做：ApiDefOut 没有这个键，库里 api_definition.created_by 全为 NULL 且创建入口
// 从不写值——不能拿 owner_id 冒充创建人。
describe("D1044 详情抽屉补创建时间 / 更新时间", () => {
  function node(id: string, name: string, children: ModNode[] = []): ModNode {
    return { id, parent_id: null, name, sort: 0, status: "normal", count: 0, children };
  }
  function mockDetail(items: ApiDef[]): void {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.includes("/api-modules")
        ? { tree: [node("m-a", "订单域")], recycled: [] }
        : url.includes("/api-definitions")
          ? { items, next_cursor: null, total: items.length }
          : { items: [], next_cursor: null, scopes: {} };
      return { ok: true, status: 200, json: async () => body } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  async function openDetail(id: string): Promise<HTMLElement> {
    await screen.findAllByTestId("api-row");
    const tr = document.querySelector<HTMLElement>('tr[data-row-key="' + id + '"]');
    expect(tr).not.toBeNull();
    fireEvent.click(tr!.querySelector('[data-testid="api-row"]') as HTMLElement);
    return screen.findByTestId("api-detail-drawer");
  }

  it("创建时间 / 更新时间走 fmtTime 东八区到秒：UTC 09:52:43 → 17:52:43，不是截 ISO 串", async () => {
    mockDetail([def({ id: "d1", name: "有时间的接口",
      created_at: "2026-11-20T09:52:43+00:00", updated_at: "2026-12-12T03:18:47+00:00" })]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const drawer = await openDetail("d1");
    const created = within(drawer).getByTestId("detail-created");
    const updated = within(drawer).getByTestId("detail-updated");
    expect(created.textContent).toBe("2026-11-20 17:52:43");
    expect(updated.textContent).toBe("2026-12-12 11:18:47");
    // 不是把 UTC 钟点直接截出来
    expect(created.textContent).not.toContain("09:52:43");
    expect(updated.textContent).not.toContain("03:18:47");
  });

  it("时间缺字段 → 画「—」不画假时刻；两格在「描述」之后、描述区最后", async () => {
    mockDetail([def({ id: "d1", name: "没时间", created_at: null, updated_at: undefined })]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    const drawer = await openDetail("d1");
    expect(within(drawer).getByTestId("detail-created").textContent).toBe("—");
    expect(within(drawer).getByTestId("detail-updated").textContent).toBe("—");
    const labels = [...drawer.querySelectorAll(".ant-descriptions-item-label")].map((e) => e.textContent);
    expect(labels).toEqual(["责任人", "模块", "状态", "版本", "标签", "描述", "创建时间", "更新时间"]);
  });
});

// ── D1045：接口定义页「更多操作」菜单对齐 MS ─────────────────────────────────────
// MS 的接口定义页头（ApiModuleHeader.vue）把「导入」摆第一、导出收成「导出」子菜单再
// 二选格式。本仓只有 OpenAPI3（= MS Swagger3.0 格式，POST /api-export）与 JMeter JMX
// 两个真导出口，没有 MS 格式导出端点：菜单只列这两种，不摆点了就 404 的假项。
describe("D1045 接口定义页「更多操作」对齐 MS：导出收成格式子菜单", () => {
  /** 可见的菜单项 / 子菜单标题（antd 浮层 portal 进 body，已关的浮层挂着 -hidden）。 */
  function visibleMenuItems(): HTMLElement[] {
    return Array.from(document.querySelectorAll<HTMLElement>(
      ".ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item, "
      + ".ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-submenu-title"))
      .filter((el) => el.closest(".ant-dropdown-hidden") === null);
  }
  const label = (el: HTMLElement) => (el.textContent ?? "").replace(/\s+/g, "");
  function mockMenuRows(items: ApiDef[]) {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      return { ok: true, status: 200, json: async () => (url.includes("/api-definitions")
        ? { items, next_cursor: null }
        : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  function hoverSubmenu(group: HTMLElement): void {
    fireEvent.pointerOver(group);
    fireEvent.mouseOver(group);
    fireEvent.mouseEnter(group);
  }

  it("PROJECT_ADMIN：顶层只有 导入 / 导出；导出子菜单两格式按 MS 顺序，且不编 MeterSphere 导出格式", async () => {
    mockMenuRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    fireEvent.click(screen.getByTestId("api-more"));
    await screen.findByTestId("api-export-group");
    expect(visibleMenuItems().map(label)).toEqual(["导入", "导出"]);
    hoverSubmenu(screen.getByTestId("api-export-group"));
    await waitFor(() => expect(screen.getByTestId("api-export")).toBeTruthy(), { timeout: 4000 });
    const sub = screen.getByTestId("api-export").closest("ul.ant-dropdown-menu") as HTMLElement;
    const subItems = Array.from(sub.children).filter((el) => el.classList.contains("ant-dropdown-menu-item"));
    // label() 压掉了文案里的空格，比较时也按压掉后的写法。
    expect(subItems.map((el) => label(el as HTMLElement))).toEqual(["导出Swagger3.0格式（全量）", "导出JMX格式（全量）"]);
    expect(sub.textContent).not.toContain("MeterSphere");
  });

  it("READONLY：顶层只剩「导出」，子菜单仍有两格式（导出按 api:def:read 位，不是新建位）", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "READONLY", my_perms: ["*:read"] }, ready: true });
    mockMenuRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-row");
    expect(screen.queryByTestId("api-new")).toBeNull();
    fireEvent.click(screen.getByTestId("api-more"));
    await screen.findByTestId("api-export-group");
    expect(visibleMenuItems().map(label)).toEqual(["导出"]);
    expect(screen.queryByTestId("api-import")).toBeNull();
    hoverSubmenu(screen.getByTestId("api-export-group"));
    await waitFor(() => expect(screen.getByTestId("api-export")).toBeTruthy(), { timeout: 4000 });
    expect(screen.getByTestId("api-export-jmx")).toBeTruthy();
  });

  it("无 api:def:read 无 api:def:create：更多操作整枚不在 DOM（不是空菜单或置灰）", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "READONLY", my_perms: ["api:def:update"] }, ready: true });
    mockMenuRows([def()]);
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("page-api");
    expect(screen.queryByTestId("api-more")).toBeNull();
    expect(screen.queryByTestId("api-export-group")).toBeNull();
  });

  it("子菜单两个格式项各自打原端点：JMX 走 /api-jmx-export，不误触 /api-export", async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    mockBackend();
    render(<MemoryRouter><ApiPage /></MemoryRouter>);
    await screen.findByTestId("api-more");
    fireEvent.click(screen.getByTestId("api-more"));
    await screen.findByTestId("api-export-group");
    hoverSubmenu(screen.getByTestId("api-export-group"));
    await waitFor(() => expect(screen.getByTestId("api-export")).toBeTruthy(), { timeout: 4000 });
    fireEvent.click(screen.getByTestId("api-export-jmx"));
    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    const calls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
    expect(calls.some((u) => u.includes("/api-jmx-export"))).toBe(true);
    expect(calls.some((u) => u.includes("/api-export"))).toBe(false);
    clickSpy.mockRestore();
  });
});
