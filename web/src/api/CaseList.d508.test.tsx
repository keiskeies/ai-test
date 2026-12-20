/**
 * D508 用例列表列设置 + 表宽账（规范「首屏可见列（含勾选列与操作列）≤ 8」）。
 *
 * 这张表此前从未接列设置：11 个数据列 + 勾选列 + 操作列 = 13 根 th 全画，抽屉 974px
 * 视口下等比压缩，「用例」名列实测只有 66px（文字竖排折行）。同 api.tsx / ApiCaseView
 * 的口径收口：默认可见收在规范上限内，其余列默认收起但仍能在列设置里勾回来（藏 ≠ 删）；
 * tableLayout=fixed + scroll.x 现算，名列吃盈余而不是被摊薄。
 *
 * D509 加了「执行结果 / 通过率」两列并把它们设为默认可见（MS 用例列表就摆这两列），
 * 于是把「数据集」挤出默认可见：勾 + 用例/优先级/覆盖/可执行/执行结果/通过率 + 操作
 * = 8 根，正好顶在规范上限。下面的期望值按 D509 后的形状写。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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

const KEY = "tp.listCols.api_case";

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
    effective_request: { method: "GET", url: "https://x.test/order" } as never,
    // 每列都给真值：默认收起的列只有在「数据在、列没画」时才红得准
    extractors: [{ var: "tk", expr: "$.data.token", from: "last_response" }],
    version_id: "v9", version_name: "v2.1",
    owner_id: "u1", owner_name: "系统管理员",
    created_at: "2026-12-01T03:24:00+00:00", updated_at: "2026-12-02T03:24:00+00:00",
    // D509 两列默认可见，同样给真值：1 过 1 挂 → 结果看最新、比率看历史
    last_run_status: "passed", last_run_id: "run-1",
    last_run_at: "2026-12-02T03:24:00+00:00",
    pass_total: 2, pass_passed: 1, pass_rate: 0.5,
    ...over,
  };
}

function mockBackend(rows: CaseRow[]): void {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes("/datasets")) {
      return { ok: true, status: 200, json: async () => ({ items: [], next_cursor: null }) } as unknown as Response;
    }
    return { ok: true, status: 200,
      json: async () => ({ items: rows, next_cursor: null }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

function renderList(): void {
  render(<ConfigProvider theme={{ token: { motion: false } }}>
    <CaseList def={DEF} envId={null} perms={["*"]} />
  </ConfigProvider>);
}

const thead = () => [...document.querySelectorAll(".ant-table-thead th")]
  .map((th) => th.textContent?.trim() ?? "");

beforeEach(() => { cleanup(); localStorage.clear(); });

describe("D508 用例列表默认可见列 ≤ 8", () => {
  it("默认视图：勾选 + 6 个数据列 + 操作共 8 根 th（规范上限），收起的列不画但数据还在行里", async () => {
    localStorage.removeItem(KEY);   // 演「从没设过」
    mockBackend([caseRow()]);
    renderList();
    await screen.findByTestId("case-row");
    // 操作列对位 MeterSphere 用例列表，表头写字「操作」；首根空串是勾选列。
    expect(thead()).toEqual(["", "用例", "优先级", "覆盖", "可执行", "执行结果", "通过率", "操作"]);
    expect(screen.getByTestId("case-row")).toBeTruthy();   // 用例名照画
    for (const gone of ["状态", "标签", "数据集", "追加断言", "提取器", "版本", "创建人", "创建时间", "更新时间"]) {
      expect(thead(), `默认视图不该有「${gone}」：13 根 th 把名列挤到 66px`).not.toContain(gone);
    }
    // 藏 ≠ 没数据：默认收起列的单元格一律不画
    expect(document.querySelector('[data-testid="case-dataset-tag"]')).toBeNull();
    expect(document.querySelector('[data-testid="case-extractor-tag"]')).toBeNull();
    expect(document.querySelector('[data-testid="case-version-c1"]')).toBeNull();
  });

  it("列设置入口：13 个可藏列全在面板里，点一下「提取器」立刻回到表头并落盘", async () => {
    localStorage.removeItem(KEY);
    mockBackend([caseRow()]);
    renderList();
    await screen.findByTestId("case-row");
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const labels = within(panel).getAllByRole("checkbox")
      .map((b) => (b.closest("label")?.textContent ?? "").trim());
    // 面板 = 全部可藏列（操作列不进来：它带着回收/彻底删除的出口）
    expect(labels).toEqual(["用例", "优先级", "状态", "标签", "覆盖", "数据集", "追加断言", "提取器",
      "可执行", "执行结果", "通过率", "版本", "创建人", "创建时间", "更新时间"]);
    const byLabel = (t: string) => {
      const boxes = within(panel).getAllByRole("checkbox");
      return boxes[labels.indexOf(t)] as HTMLInputElement;
    };
    expect(labels.filter((_, i) => (within(panel).getAllByRole("checkbox")[i] as HTMLInputElement).checked))
      .toEqual(["用例", "优先级", "覆盖", "可执行", "执行结果", "通过率"]);
    fireEvent.click(byLabel("提取器"));
    await screen.findByTestId("case-extractor-tag");
    expect(thead()).toContain("提取器");
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as { hidden?: string[] };
    expect(saved.hidden).toContain("ds");
    expect(saved.hidden).not.toContain("ex2");
  });

  it("fixed 布局 + 操作列钉右：scroll.x 现算后名列吃盈余，操作不随横滚跑丢", async () => {
    localStorage.removeItem(KEY);
    mockBackend([caseRow()]);
    renderList();
    await screen.findByTestId("case-row");
    expect(document.querySelector(".ant-table-layout-fixed")).toBeTruthy();
    expect(document.querySelector(".ant-table-cell-fix-right")).toBeTruthy();
  });

  it("用户把列全勾回来：15 列 + 勾选 + 操作 = 17 根 th（列设置不裁列，横滚兜住）", async () => {
    // 显式 pref 全显：hidden 里一个键都没有
    localStorage.setItem(KEY, JSON.stringify({ hidden: [] }));
    mockBackend([caseRow()]);
    renderList();
    await screen.findByTestId("case-row");
    expect(document.querySelectorAll(".ant-table-thead th")).toHaveLength(17);
    // 默认收起列的显式 pref 腿：勾回来就得真画（applyColumnPrefs 按 pref，不再看 defaultHidden）
    expect(screen.getByTestId("case-version-c1").textContent).toBe("v2.1");
    expect(screen.getByTestId("case-owner-c1").textContent).toBe("系统管理员");
  });
});
