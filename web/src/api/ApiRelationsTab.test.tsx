// ApiRelationsTab 接口依赖关系单测（收敛测试债③：detail-relations 等零引用 testid 的宿主）。
// D505：对齐 MS「其他信息 → 依赖关系」的前置/后置两清单。钉的是语义边界（只是标注、
// 不自动执行）与权限口径（无权限不渲染添加/删除，不是置灰）。fetch mock 到 client 层
// （vi.stubGlobal，照 EnvPanel.advanced.test.tsx 的既有口径）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ApiRelationsTab from "./ApiRelationsTab";
import type { ApiDef } from "./api";

const DEF: ApiDef = {
  id: "d1", project_id: "p1", module_id: null, name: "创建订单",
  method: "POST", path: "/order/create", request: null, status: "complete",
  version: 1, owner_id: null, project_public: false,
};
const PRE_ROW = { id: "r-pre", name: "登录", method: "POST", path: "/auth/login" };
const POST_ROW = { id: "r-post", name: "下单", method: "POST", path: "/order/buy" };

const res = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

let lastPost: Record<string, unknown> | null = null;
let lastDel: string | null = null;
let mode: "ok" | "fail" | "empty-pre" | "empty-post" = "ok";
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  // 写操作：POST /api-definitions/relations（建）与 DELETE /api-definitions/{id}/relations/{rid}（删）。
  // 列表读：GET /api-definitions/{id}/relations?direction=PRE|POST —— 用 method+direction 精确分流，
  // 不用 url.includes("/relations") 一把抓（那会把写操作也截走）。
  if (method === "POST") { lastPost = JSON.parse(String(init?.body)); return res({}); }
  if (method === "DELETE") { lastDel = url; return res({}); }
  if (mode === "fail") return res({ code: "http_500", message: "库炸了" }, 500);
  if (url.includes("direction=PRE")) return res({ items: mode === "empty-pre" ? [] : [PRE_ROW] });
  return res({ items: mode === "empty-post" ? [] : [POST_ROW] });
});

beforeEach(() => {
  lastPost = null; lastDel = null; mode = "ok";
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("ApiRelationsTab 依赖关系（D505）", () => {
  it("加载后画前置/后置两清单（行 testid 锚点）", async () => {
    render(<ApiRelationsTab def={DEF} canEdit />);
    await waitFor(() => expect(screen.getByTestId("api-relation-pre-row")).toBeTruthy());
    expect(screen.getByTestId("api-relation-post-row")).toBeTruthy();
    expect(screen.getByTestId("api-relation-hint").textContent).toContain("不会在调试/运行时自动先跑");
  });

  it("canEdit=false：添加/删除按钮不渲染（无权限不置灰）", async () => {
    render(<ApiRelationsTab def={DEF} canEdit={false} />);
    await waitFor(() => expect(screen.getByTestId("api-relation-pre-row")).toBeTruthy());
    expect(screen.queryByTestId("api-relation-add")).toBeNull();
    expect(screen.queryByTestId("api-relation-remove-r-pre")).toBeNull();
  });

  it("添加流程：点添加 → 表单出现 → 填 id → 确定 → POST 带 source/target", async () => {
    render(<ApiRelationsTab def={DEF} canEdit />);
    await waitFor(() => expect(screen.getByTestId("api-relation-pre-row")).toBeTruthy());
    fireEvent.click(screen.getByTestId("api-relation-add"));
    const form = screen.getByTestId("api-relation-add-form");
    const input = form.querySelector("input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "d-target" } });
    fireEvent.click(screen.getByTestId("api-relation-add-ok"));
    await waitFor(() => expect(lastPost).not.toBeNull());
    expect(lastPost).toMatchObject({ project_id: "p1", source_id: "d1", target_id: "d-target" });
  });

  it("取消依赖 → DELETE 打到该行关系", async () => {
    render(<ApiRelationsTab def={DEF} canEdit />);
    await waitFor(() => expect(screen.getByTestId("api-relation-remove-r-pre")).toBeTruthy());
    fireEvent.click(screen.getByTestId("api-relation-remove-r-pre"));
    await waitFor(() => expect(lastDel).not.toBeNull());
    expect(lastDel).toContain("/api-definitions/d1/relations/r-pre");
  });

  it("前置空态画带把手的 EmptyState（可添加前置接口）", async () => {
    mode = "empty-pre";
    render(<ApiRelationsTab def={DEF} canEdit />);
    await waitFor(() => expect(screen.getByTestId("api-relation-empty-add")).toBeTruthy());
  });

  it("后置空态无把手（语义不同：反查结论，动作住在别人页签）", async () => {
    mode = "empty-post";
    render(<ApiRelationsTab def={DEF} canEdit />);
    await waitFor(() => expect(screen.getByTestId("api-relation-post-empty")).toBeTruthy());
  });

  it("加载失败：画错误 Alert（含重试），不画成空态", async () => {
    mode = "fail";
    render(<ApiRelationsTab def={DEF} canEdit />);
    await waitFor(() => expect(screen.getByText(/依赖清单没拉到/)).toBeTruthy());
    // antd 给两字按钮插空格（「重 试」），去空格再匹配；错误 Alert 的 action 槽里必须有重试入口
    const btns = Array.from(document.querySelectorAll("button"));
    expect(btns.some((b) => (b.textContent ?? "").replace(/\s/g, "").includes("重试"))).toBe(true);
  });
});