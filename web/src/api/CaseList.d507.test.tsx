/**
 * D507 用例列表「版本」列（前端侧）——对齐 MS ApiCaseSimpleList 的 versionId 列。
 *
 * 后端 D295 起就把 version_name 一页一次解析好放进 CaseOut 了——「库里算得出 ≠
 * 接口给了 ≠ 界面画得出」这条链断在最后一环：CaseRow 没这个字段，列也画不出。
 * 这一份只钉画得出来、且口径诚实：绑了显名，没绑/版本已删都画「—」，
 * 不许把 version_id 的 UUID 残渣画上去冒充版本。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConfigProvider } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import CaseList from "./CaseList";
import type { ApiDef, CaseRow } from "./api";

const DEF: ApiDef = {
  id: "d1", project_id: "p1", module_id: null, name: "查询订单", method: "GET",
  path: "/order", status: "complete", version: 1,
  owner_id: null, project_public: true,
  request: { method: "GET", url: "https://x.test/order" } as never,
};

function caseRow(over: Partial<CaseRow> = {}): CaseRow {
  return {
    id: "c1", project_id: "p1", definition_id: "d1", name: "登录后查询", priority: "P1",
    request: null, assertions: [], dataset_id: null, sort: 1, status: "normal",
    effective_request: { method: "GET", url: "https://x.test/order" } as never, ...over,
  };
}

async function openList(rows: CaseRow[]): Promise<void> {
  global.fetch = vi.fn(async () => ({
    ok: true, status: 200,
    json: async () => ({ items: rows, next_cursor: null }),
  })) as unknown as typeof fetch;
  // D508 后「版本」列默认收起，而本文件钉的就是这一列 → 显式全显
  //（默认显隐归 CaseList.d508.test.tsx）。
  localStorage.setItem("tp.listCols.api_case", JSON.stringify({ hidden: [] }));
  render(<ConfigProvider theme={{ token: { motion: false } }}>
    <CaseList def={DEF} envId={null} perms={["*"]} />
  </ConfigProvider>);
  await screen.findByTestId("case-row");
}

beforeEach(() => { cleanup(); localStorage.clear(); });

describe("D507 用例列表版本列", () => {
  it("绑了版本 → 画版本名", async () => {
    await openList([caseRow({ version_id: "v9", version_name: "v2.1" })]);
    expect(screen.getByTestId("case-version-c1").textContent).toBe("v2.1");
  });

  it("没绑版本 → 「—」，不编出版本名", async () => {
    await openList([caseRow()]);
    expect(screen.getByTestId("case-version-c1").textContent).toBe("—");
  });

  it("version_id 有值但版本已删（name 解析不出）→ 还是「—」，不画 UUID", async () => {
    await openList([caseRow({ version_id: "deadbeef-0000", version_name: null })]);
    const cell = screen.getByTestId("case-version-c1");
    expect(cell.textContent).toBe("—");
    expect(document.body.textContent).not.toContain("deadbeef");
  });
});
