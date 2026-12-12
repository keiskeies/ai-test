/**
 * D504 用例列表补 MS 三列（前端侧）：创建人 / 创建时间 / 更新时间。
 *
 * 后端出参已带三字段（test_d504_case_list_columns.py 钉了名字解析、时间戳、批量查）。
 * 这一份钉渲染口径：
 * 1. 创建人画人名；账号已删（owner_name 为 null 但 owner_id 在）说「已删除 前8位」，
 *    不画空名字也不画整条 UUID。
 * 2. 没填负责人（owner_id 空）画「—」——「没人负责」与「账号已删」是两句话。
 * 3. 两个时间按展示时区（Asia/Shanghai）渲染：UTC 03:24 → 11:24，不带秒。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ConfigProvider } from "antd";

import CaseList from "./CaseList";
import type { ApiDef, CaseRow } from "./api";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

const DEF: ApiDef = {
  id: "d1", project_id: "p1", module_id: null, name: "查询订单", method: "GET",
  path: "/order/{id}", request: null, status: "complete", version: 1,
  owner_id: null, project_public: true,
};

function row(over: Partial<CaseRow> = {}): CaseRow {
  return {
    id: "c1", project_id: "p1", definition_id: "d1", name: "已支付订单", priority: "P0",
    request: null, assertions: [], dataset_id: null, sort: 1, status: "normal",
    effective_request: { method: "GET", url: "https://x.test/order/1" } as never,
    owner_id: "u1", owner_name: "系统管理员",
    created_at: "2026-12-01T03:24:05+00:00", updated_at: "2026-12-02T03:24:05+00:00",
    ...over,
  };
}

function mock(rows: CaseRow[]) {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    return { ok: true, status: 200, json: async () => (url.includes("/api-cases?")
      ? { items: rows, next_cursor: null } : { items: [], next_cursor: null }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

function renderList(rows: CaseRow[]) {
  mock(rows);
  // D508 后创建人/创建时间/更新时间默认收起，而本文件钉的就是这三列 → 显式全显。
  localStorage.setItem("tp.listCols.api_case", JSON.stringify({ hidden: [] }));
  render(<ConfigProvider theme={{ token: { motion: false } }}>
    <CaseList def={DEF} envId={null} perms={["*"]} />
  </ConfigProvider>);
}

beforeEach(() => { cleanup(); localStorage.clear(); });

describe("D504 用例列表三列", () => {
  it("创建人画人名；创建/更新时间按东八区、不带秒", async () => {
    renderList([row()]);
    expect((await screen.findByTestId("case-owner-c1")).textContent).toBe("系统管理员");
    expect((await screen.findByTestId("case-created-c1")).textContent).toBe("2026-12-01 11:24");
    expect((await screen.findByTestId("case-updated-c1")).textContent).toBe("2026-12-02 11:24");
  });

  it("账号已删（有 owner_id 没名字）→「已删除 前8位」，不画空名字也不画整条 UUID", async () => {
    renderList([row({ owner_name: null, owner_id: "abcdef1234567890" })]);
    expect((await screen.findByTestId("case-owner-c1")).textContent).toBe("已删除 abcdef12");
  });

  it("没填负责人 →「—」", async () => {
    renderList([row({ owner_id: null, owner_name: null })]);
    const tr = await screen.findByTestId("case-row");
    const tds = [...(tr.closest("tr") as HTMLTableRowElement).querySelectorAll("td")]
      .map((td) => td.textContent?.trim() ?? "");
    // 创建人这一格只画「—」，不是空串（空串读起来像「忘了渲染」）
    expect(tds).toContain("—");
    expect(document.querySelector('[data-testid="case-owner-c1"]')).toBeNull();
  });
});
