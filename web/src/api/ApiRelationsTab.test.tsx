/**
 * D505 接口依赖关系（前端侧）：详情「依赖关系」页签的两个清单。
 *
 * 后端语义与方向已由 test_d505_definition_relations.py 钉死。这一份钉前端：
 * 1. PRE/POST 两个清单各画各的（同一接口在两边看到的是不同集合）。
 * 2. 页面上明说「只是标注、不会自动执行」——这是与 MS 一致但最容易被人误解的一条，
 *    画成假门（暗示会自动带跑）比不做更糟。
 * 3. 可编辑时能添加/取消；只读时不摆添加钮（假把手）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider } from "antd";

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
  id: "d1", project_id: "p1", module_id: null, name: "查询订单", method: "GET",
  path: "/order", request: null, status: "complete", version: 1,
  owner_id: null, project_public: true,
};

const PRE = [{ id: "b1", name: "用户登录", method: "POST", path: "/login" }];
const POST = [{ id: "c1", name: "下单", method: "POST", path: "/order" }];

function mock(over: { pre?: unknown; post?: unknown } = {}) {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: (init?.method ?? "GET").toUpperCase(), body: init?.body as string | undefined });
    if (url.includes("direction=PRE")) {
      return { ok: true, status: 200, json: async () => ({ items: over.pre ?? PRE }) } as unknown as Response;
    }
    if (url.includes("direction=POST")) {
      return { ok: true, status: 200, json: async () => ({ items: over.post ?? POST }) } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response;
  }) as unknown as typeof fetch;
  return calls;
}

function renderTab(canEdit = true) {
  render(<ConfigProvider theme={{ token: { motion: false } }}>
    <ApiRelationsTab def={DEF} canEdit={canEdit} />
  </ConfigProvider>);
}

beforeEach(() => { cleanup(); localStorage.clear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("D505 依赖关系页签", () => {
  it("PRE/POST 两个清单各画各的", async () => {
    mock();
    renderTab();
    expect((await screen.findByTestId("api-relation-pre-row")).textContent).toContain("用户登录");
    expect((await screen.findByTestId("api-relation-post-row")).textContent).toContain("下单");
  });

  it("明说「只是标注、不会自动执行」——不画假门", async () => {
    mock();
    renderTab();
    const hint = await screen.findByTestId("api-relation-hint");
    expect(hint.textContent).toContain("不会在调试/运行时自动先跑");
    expect(hint.textContent).toContain("场景编排");
  });

  it("可编辑：添加前置 → POST 到 /api-definitions/relations，body 带 source/target", async () => {
    const calls = mock({ pre: [] });
    renderTab(true);
    fireEvent.click(await screen.findByTestId("api-relation-add"));
    const box = (await screen.findByTestId("api-relation-add-form")).querySelector("input")!;
    fireEvent.change(box, { target: { value: "b1" } });
    fireEvent.click(screen.getByTestId("api-relation-add-ok"));
    await waitFor(() => {
      const add = calls.find((c) => c.method === "POST" && c.url.includes("/api-definitions/relations"));
      expect(add).toBeTruthy();
      expect(JSON.parse(add!.body!)).toEqual({ project_id: "p1", source_id: "d1", target_id: "b1" });
    });
  });

  it("可编辑：取消依赖走 DELETE，路径带 target id", async () => {
    const calls = mock();
    renderTab(true);
    fireEvent.click(await screen.findByTestId("api-relation-remove-b1"));
    await waitFor(() => {
      const rm = calls.find((c) => c.method === "DELETE");
      expect(rm).toBeTruthy();
      expect(rm!.url).toContain("/api-definitions/d1/relations/b1");
    });
  });

  it("只读：不摆添加钮，也不摆取消栏（假把手）", async () => {
    mock();
    renderTab(false);
    await screen.findByTestId("api-relation-pre-row");
    expect(screen.queryByTestId("api-relation-add")).toBeNull();
    expect(screen.queryByTestId("api-relation-remove-b1")).toBeNull();
  });

  // D417 空态自带主行动：前置侧的空态自己就是入口（此前只有一句灰字，钮在标题行最右边，
  // 用户读完要自己抬头找）。后置侧**刻意没有**钮 —— 那一侧唯一的动作住在别的接口身上，
  // 在这里画一枚就是假门，所以它也一起被断言（缺的那一枚同样要有人钉住，否则哪天有人
  // 「顺手补齐」也无人拦）。
  it("前置空态自带「添加前置接口」，点它展开的就是页签上方那张表单", async () => {
    const calls = mock({ pre: [] });
    renderTab(true);
    const btn = await screen.findByTestId("api-relation-empty-add");
    expect(btn.textContent).toBe("添加前置接口");
    // 空态里的说明句要说清「依赖不会自动执行」——这半句是本页最容易误解的事实，
    // 整句钉住（改文案要连着改这里，不许顺手改成「自动生效」那种假话）。
    expect(btn.closest(".tp-empty")?.textContent)
      .toContain("执行时不会自动带跑");
    fireEvent.click(btn);
    expect(screen.getByTestId("api-relation-add-form")).not.toBeNull();
    // 表单开着的这一刻，空态里那枚钮必须消失：同一屏两枚入口做同一件事，
    // 而表单上挂着「取消」，两枚并存会让人不确定哪一枚才算数。
    expect(screen.queryByTestId("api-relation-empty-add")).toBeNull();
    // 点它本身不发任何请求（只是展开表单，不是替用户填）
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("只读时前置空态不带钮；后置空态任何情况下都不带钮（那一侧没有可给的行动）", async () => {
    mock({ pre: [], post: [] });
    renderTab(false);
    await screen.findByText("还没有接口把我当前置");
    expect(screen.queryByTestId("api-relation-empty-add")).toBeNull();
    // 两个空态都在，且都没有把手（无权限的入口不渲染，不是置灰）
    expect(screen.getByText("还没有前置接口")).not.toBeNull();
    expect(document.querySelectorAll(".tp-empty-actions")).toHaveLength(0);
  });
});