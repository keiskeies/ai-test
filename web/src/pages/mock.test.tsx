// API Mock 页（D201）：服务/规则渲染、建服务、只读门。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

import MockPage from "./mock";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const READONLY = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };
const SERVICE = {
  id: "s1", project_id: "p1", name: "订单 Mock", description: null, enabled: true,
  rule_count: 1, mock_base: "/mock/s1", created_at: null, updated_at: null,
};
const RULE = {
  id: "r1", project_id: "p1", service_id: "s1", name: "用户", method: "GET",
  path: "/users", match_type: "exact", status_code: 200, headers: null, body: "{}",
  delay_ms: 0, priority: 0, enabled: true, created_at: null, updated_at: null,
};

const calls: { url: string; method: string; body: unknown }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    calls.push({ url, method, body });
    if (url.includes("/mock-services?") && method === "GET") return resp(200, { items: [SERVICE] });
    if (/\/mock-services\/s1\/rules\?/.test(url) && method === "GET") return resp(200, { items: [RULE] });
    // D241：高级搜索三件套的依赖（元数据 / 个人视图）；不 mock 会命中下面的 throw，
    // 把「本测试没 mock」演成「筛选功能故障」。
    if (url.includes("/filter-meta?")) {
      return resp(200, {
        view_type: "mock_rule", view_label: "Mock 规则",
        supported_view_types: ["mock_rule"],
        fields: [
          { field: "name", label: "规则名", kind: "text",
            ops: ["CONTAINS", "NOT_CONTAINS", "EQUALS", "NOT_EQUALS"] },
          { field: "method", label: "请求方法", kind: "enum",
            ops: ["EQUALS", "NOT_EQUALS", "IN", "NOT_IN"] },
          { field: "enabled", label: "启用（1/0）", kind: "number",
            ops: ["EQUALS", "NOT_EQUALS", "GT", "LT", "BETWEEN"] },
        ],
        unavailable: {},
      });
    }
    if (url.includes("/saved-views?")) return resp(200, []);
    if (url.endsWith("/mock-services") && method === "POST") {
      return resp(201, { ...SERVICE, id: "s2", ...body as object });
    }
    // D357：新建规则（编辑器把 match_req 派发进 body 的门）
    if (url.endsWith("/mock-rules") && method === "POST") {
      return resp(201, { ...RULE, id: "r2", ...body as object });
    }
    // ⋯ 菜单的两条腿：服务启停（同一条 PATCH，原先是行内 Switch）、服务/规则删除（POST /delete）
    if (/\/mock-services\/s1$/.test(url) && method === "PATCH") {
      return resp(200, { ...SERVICE, ...(body as object) });
    }
    if (/\/mock-services\/s1\/delete$/.test(url) && method === "POST") return resp(200, { ok: true });
    if (/\/mock-rules\/r1\/delete$/.test(url) && method === "POST") return resp(200, { ok: true });
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});
afterEach(cleanup);

function renderPage(): void {
  render(<MemoryRouter><MockPage /></MemoryRouter>);
}

describe("API Mock", () => {
  it("渲染服务与规则", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("订单 Mock")).toBeTruthy());
    expect(screen.getByText("用户")).toBeTruthy();
    expect(screen.getByText("/users")).toBeTruthy();
    expect(screen.getByTestId("mock-service-new")).toBeTruthy();
  });

  it("新建服务：POST body", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("订单 Mock")).toBeTruthy());
    fireEvent.click(screen.getByTestId("mock-service-new"));
    fireEvent.change(screen.getByTestId("mock-service-name"), { target: { value: "支付 Mock" } });
    fireEvent.click(screen.getByTestId("mock-service-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/mock-services"));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({ project_id: "p1", name: "支付 Mock" });
    });
  });

  it("READONLY：新建/编辑/删除不在 DOM", async () => {
    useAuth.setState({ project: READONLY });
    renderPage();
    await waitFor(() => expect(screen.getByText("订单 Mock")).toBeTruthy());
    expect(screen.queryByTestId("mock-service-new")).toBeNull();
    expect(screen.queryByText("编辑")).toBeNull();
    expect(screen.queryByText("删除")).toBeNull();
  });
});

// ── D241：Mock 规则高级搜索 + 列设置 ─────────────────────────────────────────
function ruleReqs(): { url: string; method: string }[] {
  return calls.filter((c) => c.method === "GET" && /\/mock-services\/s1\/rules\?/.test(c.url));
}
describe("D241 Mock 规则高级搜索与列设置", () => {
  it("空条件不拼 filter；应用「规则名包含 用户」后规则请求带条件 JSON", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("用户")).toBeTruthy());
    expect(ruleReqs()[0].url).not.toContain("filter=");
    fireEvent.click(await screen.findByTestId("lt-search"));
    const panel = await screen.findByTestId("lt-panel");
    fireEvent.click(within(panel).getByTestId("lt-add-cond"));
    const cond = await within(panel).findByTestId("lt-cond-row");
    fireEvent.change(within(cond).getByTestId("lt-val-text"), { target: { value: "用户" } });
    const before = ruleReqs().length; // 基线在「应用」之前取：fetch 在桩里同步入队
    fireEvent.click(within(panel).getByTestId("lt-apply"));
    await waitFor(() => expect(ruleReqs().length).toBe(before + 1));
    const raw = new URLSearchParams(ruleReqs().at(-1)!.url.slice(ruleReqs().at(-1)!.url.indexOf("?") + 1))
      .get("filter");
    expect(JSON.parse(raw!)).toEqual({
      search_mode: "AND",
      conditions: [{ field: "name", operator: "CONTAINS", value: "用户" }],
    });
  });

  it("列设置勾掉「匹配」只藏那一列（其余表头原样，操作列不可隐藏）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("/users")).toBeTruthy());
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    expect(labels).toEqual(["顺序", "名称", "匹配", "响应", "启用"]);
    fireEvent.click(boxes[labels.indexOf("匹配")]);
    await waitFor(() => expect(screen.queryByText("/users")).toBeNull());
    expect(screen.getByText("用户")).toBeTruthy();
  });
});

// ── D357：入站请求维度匹配的编辑器派发腿 ─────────────────────────────────────
// 第 12 道差集：字段被写入（编辑器有输入框）⇒ 字段被派发（真进 save body），不是死 UI。
describe("D357 Mock 请求匹配条件派发", () => {
  it("编辑器填了 match_req 会带进 POST body（不填则不带，退化成纯路径匹配）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("用户")).toBeTruthy());
    fireEvent.click(screen.getByTestId("mock-rule-new"));
    fireEvent.change(screen.getByTestId("mock-rule-name"), { target: { value: "分流规则" } });
    fireEvent.change(screen.getByTestId("mock-rule-match-req"), {
      target: { value: '{"headers":{"X-Region":"cn"}}' },
    });
    fireEvent.click(screen.getByTestId("mock-rule-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/mock-rules"));
      expect(c).toBeTruthy();
      expect((c!.body as Record<string, unknown>).match_req)
        .toEqual({ headers: { "X-Region": "cn" } });
    });
  });

  it("不填 match_req 时 body 里 match_req 为空（后端按纯路径匹配，行为不变）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("用户")).toBeTruthy());
    fireEvent.click(screen.getByTestId("mock-rule-new"));
    fireEvent.change(screen.getByTestId("mock-rule-name"), { target: { value: "纯路径规则" } });
    fireEvent.click(screen.getByTestId("mock-rule-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/mock-rules"));
      expect(c).toBeTruthy();
      expect((c!.body as Record<string, unknown>).match_req ?? null).toBeNull();
    });
  });
});

// ── 2026-12-03 交互规范 §3.1：两张表的行操作都收成「主操作 + ⋯」───────────────────
/** 展开某一行的 ⋯（服务表与规则表各有各的 testId），等要点的菜单项进 DOM。 */
async function openRowMenu(moreTestId: string, index: number, want: string): Promise<void> {
  const more = await screen.findAllByTestId(moreTestId);
  fireEvent.click(more[index]);
  await waitFor(() => expect(screen.getByTestId(want)).toBeTruthy());
}

describe("行操作两目标", () => {
  it("服务：编辑留主位，启停进 ⋯ 且仍发同一条 PATCH（enabled 取反）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("订单 Mock")).toBeTruthy());
    // 合并前这里是一枚常驻 Switch；现在菜单没展开就没有第二个点击目标
    expect(screen.queryByTestId("mock-svc-toggle")).toBeNull();
    await openRowMenu("mock-svc-row-actions-more", 0, "mock-svc-toggle");
    fireEvent.click(screen.getByTestId("mock-svc-toggle"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "PATCH" && /\/mock-services\/s1$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({ project_id: "p1", enabled: false });
    });
  });

  it("服务：删除收在 ⋯ 末尾（危险项置底），点它发 POST /mock-services/s1/delete", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("订单 Mock")).toBeTruthy());
    await openRowMenu("mock-svc-row-actions-more", 0, "mock-svc-del");
    fireEvent.click(screen.getByTestId("mock-svc-del"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && /\/mock-services\/s1\/delete$/.test(c.url))).toBe(true));
  });

  it("规则：编辑留主位，删除进 ⋯ 并发 POST /mock-rules/r1/delete", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("用户")).toBeTruthy());
    expect(screen.queryByTestId("mock-rule-del")).toBeNull();
    await openRowMenu("mock-rule-row-actions-more", 0, "mock-rule-del");
    fireEvent.click(screen.getByTestId("mock-rule-del"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && /\/mock-rules\/r1\/delete$/.test(c.url))).toBe(true));
  });
});

// ── D417：空态自带主行动 ────────────────────────────────────────────────────
// 一个服务都没有时，页面有两处空态：服务表（mock-service-new-empty，同事先行修好）
// 和右侧「没选中服务」面板（mock-svc-pick-new，本批修的 :329 指路句）。
// 钉三件事：① 空服务的 right 面板 primary 是新建服务本尊，点开就是新建弹窗；
// ② 指路句「先新建一个」退役——钮就挂在句子旁边，不用再指路；
// ③ 没有 mock:mock:update（canEdit）→ 两处新建钮都不在 DOM（后端 403 的钮不摆）。
describe("空态自带主行动（D417）", () => {
  function mockNoServices(): void {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ url, method, body: init?.body });
      if (url.includes("/mock-services?") && method === "GET") return resp(200, { items: [] });
      if (url.endsWith("/mock-services") && method === "POST") {
        return resp(201, { ...SERVICE, id: "s2", ...((init?.body ?? {}) as object) });
      }
      throw new Error("未 mock 的请求: " + method + " " + url);
    }) as unknown as typeof fetch;
  }

  it("空服务：右侧面板自带新建服务钮，点开就是新建弹窗；指路句退役", async () => {
    mockNoServices();
    renderPage();
    const btn = await screen.findByTestId("mock-svc-pick-new");
    expect(btn.textContent).toContain("新建服务");
    // 服务表（先行的 mock-service-new-empty）与右侧面板各挂一个，两处都不许再写指路句
    expect(screen.getByTestId("mock-service-new-empty")).toBeTruthy();
    expect(document.body.textContent).not.toContain("先新建一个");
    fireEvent.click(btn);
    await screen.findByTestId("mock-service-name");
  });

  it("READONLY（无 mock:mock:update）：两处空态新建钮都不在 DOM", async () => {
    useAuth.setState({ project: READONLY });
    mockNoServices();
    renderPage();
    await waitFor(() => expect(screen.getAllByText("还没有 Mock 服务").length).toBe(2));
    expect(screen.queryByTestId("mock-svc-pick-new")).toBeNull();
    expect(screen.queryByTestId("mock-service-new-empty")).toBeNull();
  });
});
