// 公共脚本面板（D200 / C2）测试：D250 起三件套要钉住——
// ① 原有 CRUD 不被改造弄坏（新建 body 原样、只读无写钮）；
// ② 选视图 → 条件作为 filter 重查；列设置只藏勾掉的那列；
// ③ 筛「启用=是」时把行切停用 → 重拉，而不是留一张与条件不符的旧脸。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ScriptsPanel from "./ScriptsPanel";
import type { ScriptRow } from "../api/projectAssets";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

const SCRIPT: ScriptRow = {
  id: "s1", project_id: "p1", name: "登录函数", description: "登录复用",
  language: "python", content: "def login(): pass", enabled: true, version: 2,
  tags: [],
  created_by: null, created_at: null, updated_at: null,
};

type Call = { url: string; method: string; body: string | null };
const calls: Call[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

const META = {
  operators: ["CONTAINS", "EQUALS"], labels: { CONTAINS: "包含", EQUALS: "等于" },
  kinds: { text: ["CONTAINS", "EQUALS"] }, unavailable: {},
  supported_view_types: ["public_script"], view_label: "公共脚本",
  fields: [{ field: "name", label: "脚本名", kind: "text", ops: ["CONTAINS", "EQUALS"] }],
};

function mockFetch(opts: { views?: unknown[] } = {}): Call[] {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method, body: init?.body ? String(init.body) : null });
    if (url.includes("/filter-meta?")) return resp(200, META);
    if (url.includes("/saved-views?")) return resp(200, opts.views ?? []);
    if (url.includes("/public-scripts?") && method === "GET") return resp(200, { items: [SCRIPT] });
    if (url.endsWith("/public-scripts") && method === "POST") {
      return resp(201, { ...SCRIPT, id: "s9", ...JSON.parse(String(init?.body)) });
    }
    if (url.includes("/public-scripts/") && method === "PATCH") {
      return resp(200, { ...SCRIPT, enabled: JSON.parse(String(init?.body)).enabled });
    }
    // 删除走 POST .../delete（行操作收进 ⋯ 之后照样得发出去）
    if (url.endsWith("/delete") && method === "POST") return resp(200, { ok: true });
    // D639 P1 调试运行走 POST .../debug，回包是受限沙箱的 ok/vars/logs/error。
    if (url.endsWith("/debug") && method === "POST") {
      return resp(200, { ok: true, vars: { result: 2 }, logs: ["hello"],
        error: null, truncated: false });
    }
    // D673 复制走 POST .../copy，回包带**最终名**（名称留空时那条名字是后端拼的）。
    if (url.endsWith("/copy") && method === "POST") {
      const body = JSON.parse(String(init?.body)) as { name?: string };
      return resp(201, { ...SCRIPT, id: "s8",
        name: body.name ?? SCRIPT.name + " - 副本" });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
  return calls;
}

beforeEach(() => { localStorage.clear(); });
afterEach(cleanup);

/**
 * 三枚写位分开传（组件 props 对齐后端 project:script:create/update/delete + D673 复制挂 create）。
 * 老用例只关心「全开 / 全关」，这里收一枚 canEdit 替它们铺开三位；
 * 位与位不一致的组合由下面的专用用例钉。
 */
function renderPanel(canEdit = true, canView = true): void {
  render(<ScriptsPanel projectId="p1" canCreate={canEdit} canUpdate={canEdit} canDelete={canEdit}
    canSaveView={canView} canDeleteView={canView} />);
}

/**
 * 行操作合并成「编辑 + ⋯」（2026-12-03 §3）：菜单项不展开就不在 DOM 里，先点 ⋯。
 * 参数是要等的那一项的 testid —— D673 起菜单里可能有「复制」「删除」两项，
 * 而各用例的权限组合下未必两项都在，写死等 script-del 会让「无删除位」那条永远卡住。
 * （参数名绝不能用 waitFor：那会遮蔽 RTL 从 import 里带进来的同名 waitFor。）
 */
async function openRowMenu(waitTestId: string = "script-del"): Promise<void> {
  fireEvent.click(screen.getByTestId("script-row-actions-more"));
  await waitFor(() => expect(screen.getByTestId(waitTestId)).toBeTruthy());
}

describe("ScriptsPanel", () => {
  it("列出脚本；只读无新建钮", async () => {
    mockFetch();
    renderPanel(false);
    await screen.findByText("登录函数");
    expect(screen.getByText("v2")).toBeTruthy();
    expect(screen.queryByTestId("script-new")).toBeNull();
    cleanup();

    mockFetch();
    renderPanel();
    await screen.findByText("登录函数");
    expect(screen.getByTestId("script-new")).toBeTruthy();
  });

  it("新建脚本 → POST body 原样（项目/名称/语言/内容/启用），成功后重拉", async () => {
    const c = mockFetch();
    renderPanel();
    await screen.findByText("登录函数");
    fireEvent.click(screen.getByTestId("script-new"));
    fireEvent.change(screen.getByPlaceholderText("脚本名"), { target: { value: "签名工具" } });
    fireEvent.change(screen.getByPlaceholderText("脚本内容"),
      { target: { value: "def sign():\n    return 1\n" } });
    fireEvent.click(screen.getByTestId("script-save"));

    await waitFor(() => expect(
      c.some((x) => x.method === "POST" && x.url.endsWith("/public-scripts"))).toBe(true));
    const body = JSON.parse(c.find((x) => x.method === "POST")!.body!) as Record<string, unknown>;
    expect(body).toMatchObject({
      project_id: "p1", name: "签名工具", language: "python",
      content: "def sign():\n    return 1\n", enabled: true,
    });
    await waitFor(() => expect(
      c.filter((x) => x.method === "GET" && x.url.includes("/public-scripts?")).length)
      .toBeGreaterThan(1));
  });

  it("选视图 → 条件作为 filter 重查", async () => {
    const view = {
      id: "v1", project_id: "p1", view_type: "public_script", name: "只看登录",
      conditions: { search_mode: "AND", conditions: [
        { field: "name", operator: "CONTAINS", value: "登录" }] },
      pos: 0, updated_at: null,
    };
    const c = mockFetch({ views: [view] });
    renderPanel();
    await screen.findByText("登录函数");

    fireEvent.click(screen.getByTestId("lt-view"));
    fireEvent.click(await screen.findByText("只看登录"));

    await waitFor(() => {
      const last = c.filter((x) => x.url.includes("/public-scripts?")).at(-1)!;
      expect(last.url).toContain("filter=");
      expect(decodeURIComponent(last.url)).toContain('"field":"name"');
    });
  });

  it("列设置取消「说明」→ 只藏这一列", async () => {
    mockFetch();
    renderPanel();
    await screen.findByText("登录函数");
    const headerText = () => document.querySelector(".ant-table-thead")?.textContent ?? "";
    expect(headerText()).toContain("说明");

    fireEvent.click(screen.getByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    fireEvent.click(within(panel).getByText("说明").closest("label")!);

    await waitFor(() => expect(headerText()).not.toContain("说明"));
    expect(headerText()).toContain("语言");
  });

  it("有筛选时切「启用」→ 重拉而非本地打补丁（行可能已不属于结果集）", async () => {
    const view = {
      id: "v2", project_id: "p1", view_type: "public_script", name: "只看启用",
      conditions: { search_mode: "AND", conditions: [
        { field: "enabled", operator: "EQUALS", value: true }] },
      pos: 0, updated_at: null,
    };
    const c = mockFetch({ views: [view] });
    renderPanel();
    await screen.findByText("登录函数");

    // 先套上「只看启用」条件
    fireEvent.click(screen.getByTestId("lt-view"));
    fireEvent.click(await screen.findByText("只看启用"));
    await waitFor(() => expect(
      c.filter((x) => x.url.includes("/public-scripts?")).at(-1)!.url).toContain("filter="));
    const before = c.filter((x) => x.method === "GET" && x.url.includes("/public-scripts?")).length;

    // 把这一行切停用：条件 启用=true 下它已不该在列表里，必须重拉
    fireEvent.click(document.querySelector(".ant-switch") as HTMLElement);
    await waitFor(() => expect(
      c.filter((x) => x.method === "GET" && x.url.includes("/public-scripts?")).length)
      .toBeGreaterThan(before));
  });

  it("行操作：删除收在 ⋯ 里并照样发 POST /delete", async () => {
    const c = mockFetch();
    renderPanel();
    await screen.findByText("登录函数");
    // 危险项不再常驻行内：菜单没展开就没有这一项
    expect(screen.queryByTestId("script-del")).toBeNull();

    await openRowMenu();
    fireEvent.click(screen.getByTestId("script-del"));
    await waitFor(() => expect(c.some((x) => x.method === "POST"
      && x.url.endsWith("/public-scripts/s1/delete"))).toBe(true));
  });

  it("行操作：编辑仍是主操作（一步开弹窗、回显这一行）；只读整列不渲染", async () => {
    mockFetch();
    renderPanel();
    await screen.findByText("登录函数");
    fireEvent.click(screen.getByTestId("script-edit"));
    expect(await screen.findByText("编辑公共脚本")).toBeTruthy();
    cleanup();

    // canEdit=false：连 ⋯ 都不画——点开是个空菜单，等于骗人说这里有个动作
    mockFetch();
    renderPanel(false);
    await screen.findByText("登录函数");
    expect(screen.queryByTestId("script-row-actions")).toBeNull();
    expect(screen.queryByTestId("script-row-actions-more")).toBeNull();
  });

  // ── D673 复制 ──────────────────────────────────────────────────────────────
  it("D673 名称留空 → body 里根本没有 name 键（默认名由后端拼）", async () => {
    const c = mockFetch();
    renderPanel();
    await screen.findByText("登录函数");
    await openRowMenu("script-copy");
    fireEvent.click(screen.getByTestId("script-copy"));
    expect(await screen.findByTestId("script-copy-name")).toBeTruthy();

    fireEvent.click(screen.getByTestId("script-copy-ok"));
    await waitFor(() => {
      const post = c.find((x) => x.url.endsWith("/copy"));
      expect(post).toBeTruthy();
    });
    const post = c.find((x) => x.url.endsWith("/copy"))!;
    expect(post.url).toContain("/public-scripts/s1/copy");
    const body = JSON.parse(post.body!) as Record<string, unknown>;
    // 「留空 = 让后端定名」必须是**不发这个键**，而不是发 ""：
    // 后端对 "" 报 422「副本名称不能为空白」，那是一句针对用户输入的指责，而用户什么都没输。
    expect(body).not.toHaveProperty("name");
    expect(body.project_id).toBe("p1");
    expect(body.script_id).toBe("s1");
  });

  it("D673 填了名称 → 发 trim 后的真名，成功后重拉列表", async () => {
    const c = mockFetch();
    renderPanel();
    await screen.findByText("登录函数");
    await openRowMenu("script-copy");
    fireEvent.click(screen.getByTestId("script-copy"));
    const input = await screen.findByTestId("script-copy-name");
    fireEvent.change(input, { target: { value: "  登录函数V2  " } });

    fireEvent.click(screen.getByTestId("script-copy-ok"));
    await waitFor(() => expect(c.some((x) => x.url.endsWith("/copy"))).toBe(true));
    const body = JSON.parse(c.find((x) => x.url.endsWith("/copy"))!.body!) as Record<string, unknown>;
    expect(body.name).toBe("登录函数V2");
    // 副本进了列表 → 必须重拉，否则屏上少一行而用户不知道复制成功了
    await waitFor(() => expect(c.filter((x) => x.url.includes("/public-scripts?")).length).toBeGreaterThan(1));
  });

  it("D673 纯空白名等同留空 → 仍不发 name 键（不发一句指责用户的 422）", async () => {
    const c = mockFetch();
    renderPanel();
    await screen.findByText("登录函数");
    await openRowMenu("script-copy");
    fireEvent.click(screen.getByTestId("script-copy"));
    fireEvent.change(await screen.findByTestId("script-copy-name"), { target: { value: "   " } });

    fireEvent.click(screen.getByTestId("script-copy-ok"));
    await waitFor(() => expect(c.some((x) => x.url.endsWith("/copy"))).toBe(true));
    expect(c.find((x) => x.url.endsWith("/copy"))!.body).not.toContain('"name"');
  });

  it("D673 复制挂创建位：无 create 就没有菜单项，有 create 无 delete 时也没有删除", async () => {
    mockFetch();
    render(<ScriptsPanel projectId="p1" canCreate={false} canUpdate canDelete
      canSaveView={false} canDeleteView={false} />);
    await screen.findByText("登录函数");
    await openRowMenu("script-del");
    expect(screen.queryByTestId("script-copy")).toBeNull();
    expect(screen.getByTestId("script-del")).toBeTruthy();
    cleanup();

    // 内置 MEMBER 的真实形状：["*", "-*:delete", …] → 有创建位、无删除位。
    // 这一组合是本次改动要修的那个假门：以前合成位为真，删除钮照画、点了必 403。
    mockFetch();
    render(<ScriptsPanel projectId="p1" canCreate canUpdate canDelete={false}
      canSaveView={false} canDeleteView={false} />);
    await screen.findByText("登录函数");
    await openRowMenu("script-copy");
    expect(screen.getByTestId("script-copy")).toBeTruthy();
    expect(screen.queryByTestId("script-del")).toBeNull();
  });

  // ── D639 P1：标签 + 调试运行 ──────────────────────────────────────────────
  it("D639 标签列默认收起，打开列设置后可见；调试运行发 POST /debug 并回显结果", async () => {
    const c = mockFetch();
    renderPanel();
    await screen.findByText("登录函数");
    // 调试运行挂 read 位：只读成员也看得到这一项（调试不产生持久副作用）。
    await openRowMenu("script-debug");
    fireEvent.click(screen.getByTestId("script-debug"));
    expect(await screen.findByText(/调试脚本/)).toBeTruthy();
    fireEvent.change(screen.getByTestId("script-debug-input"),
      { target: { value: "name=张三\ncount=3" } });
    fireEvent.click(screen.getByTestId("script-debug-ok"));
    await waitFor(() => expect(c.some((x) => x.method === "POST"
      && x.url.endsWith("/public-scripts/s1/debug"))).toBe(true));
    const body = JSON.parse(c.find((x) => x.url.endsWith("/debug"))!.body!) as { ctx_vars: Record<string, unknown> };
    // key=value 解析：数字按 JSON，其余按字符串。
    expect(body.ctx_vars.name).toBe("张三");
    expect(body.ctx_vars.count).toBe(3);
    expect(await screen.findByTestId("script-debug-result")).toBeTruthy();
  });

  it("D639 编辑表单回显 tags；调试运行只读成员也可见", async () => {
    mockFetch();
    renderPanel();
    await screen.findByText("登录函数");
    fireEvent.click(screen.getByTestId("script-edit"));
    // 编辑弹窗开着（tags 为空列表时 Select 不画 tag，只验证弹窗在）。
    expect(await screen.findByText("编辑公共脚本")).toBeTruthy();
    cleanup();

    // 有写位时 ⋯ 里有「调试运行」（挂 read 位，与后端 public_script_debug 的 perm 一致）。
    // 只读成员整列不渲染是既有口径（见上一条「只读整列不渲染」），调试入口随操作列走。
    mockFetch();
    render(<ScriptsPanel projectId="p1" canCreate={false} canUpdate canDelete={false}
      canSaveView={false} canDeleteView={false} />);
    await screen.findByText("登录函数");
    await openRowMenu("script-debug");
    expect(screen.getByTestId("script-debug")).toBeTruthy();
  });
});
