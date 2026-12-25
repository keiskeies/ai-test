// D855：/api-sync-sources 窄屏两级收列。jsdom 无排版——这里钉可判定代理面：宽档默认列集、
// ≤1439 收「最近同步」、≤1200 再收「归属模块」，收列不动列设置勾选。
// 真浏览器四档×侧栏两态 cw==sw 的实测另记（web/.tmp/r2-api-d855-measure.mjs）。
import { beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

let narrowMatches = false;
let narrowLayoutMatches = false;
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: q === "(max-width: 1439px)" ? narrowMatches
      : q === "(max-width: 1200px)" ? narrowLayoutMatches : false,
    media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ApiSyncSourcesPage from "./apiSyncSources";
import type { SyncSourceRow } from "../api/apiSync";
import { useAuth } from "../auth/store";

function src(id: string, url: string, over: Partial<SyncSourceRow> = {}): SyncSourceRow {
  return { id, project_id: "p1", url, source: "openapi3", module_id: null, last_result: null,
    created_at: "2026-12-01T08:00:00+00:00", updated_at: "2026-12-01T08:00:00+00:00", ...over };
}
const SOURCES: SyncSourceRow[] = [
  src("s1", "https://a.example.com/openapi.json", { module_id: "m1",
    last_result: { ok: true, created: 3, updated: 1, failed: 0, errors: [], fired_at: "2026-12-02T01:00:00+00:00" } }),
  src("s2", "https://b.example.com/swagger.json", { source: "swagger2" }),
];
const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

function mockBackend(): void {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const resp = (json: unknown) => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    if (url.includes("/api-sync-sources?")) return resp({ items: SOURCES });
    if (url.includes("/api-modules?")) return resp({ tree: [{ id: "m1", parent_id: null, name: "下单模块", sort: 1, status: "normal", count: 0, children: [] }], recycled: [] });
    return resp({ items: [] });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  cleanup();
  narrowMatches = false; narrowLayoutMatches = false;
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  mockBackend();
});

function renderPage(): void {
  render(<MemoryRouter><ApiSyncSourcesPage /></MemoryRouter>);
}
function thTexts(): string[] {
  return Array.from(document.querySelectorAll(".ant-table-thead th"))
    .map((n) => (n.textContent ?? "").trim()).filter(Boolean);
}
async function ready(): Promise<void> {
  // 窄档收掉「最近同步」后 sync-src-result-* / result-module-* 都不在屏上，锚点改认常驻的类型徽标。
  await screen.findAllByTestId("sync-src-tag");
  await waitFor(() => expect(thTexts()).toContain("文档 URL"));
}
function tableWidth(): number {
  const el = document.querySelector(".ant-table-content table") as HTMLElement | null;
  if (!el) throw new Error("找不到 .ant-table-content table：滚动锚点变了，本例断言面失效");
  return Number(el.style.width.replace("px", ""));
}

describe("D855 同步源：窄档两级收列", () => {
  it("宽档默认列集：文档 URL/类型/归属模块/最近同步/操作 + 勾选；更新时间默认藏", async () => {
    renderPage();
    await ready();
    expect(thTexts()).toEqual(["文档 URL", "类型", "归属模块", "最近同步", "操作"]);
    expect(document.querySelectorAll(".ant-table-thead th")).toHaveLength(6);
  });

  it("≤1439 收「最近同步」：表头消失、表宽按声明 220 变窄；≤1200 再收「归属模块」160", async () => {
    renderPage();
    await ready();
    const wideWidth = tableWidth();
    cleanup(); narrowMatches = true; narrowLayoutMatches = false;
    renderPage();
    await ready();
    expect(thTexts()).toEqual(["文档 URL", "类型", "归属模块", "操作"]);
    expect(tableWidth()).toBe(wideWidth - 220);
    cleanup(); narrowMatches = true; narrowLayoutMatches = true;
    renderPage();
    await ready();
    expect(thTexts()).toEqual(["文档 URL", "类型", "操作"]);
    expect(tableWidth()).toBe(wideWidth - 220 - 160);
  });

  it("窄档收列不动列设置：两列仍勾着；宽屏回来列原样回来", async () => {
    narrowMatches = true; narrowLayoutMatches = true;
    renderPage();
    await ready();
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    for (const k of ["last_result", "module"]) {
      const r = within(panel).getByTestId("lt-colrow-" + k);
      expect((within(r).getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    }
    cleanup(); narrowMatches = false; narrowLayoutMatches = false;
    renderPage();
    await ready();
    expect(thTexts()).toContain("最近同步");
    expect(thTexts()).toContain("归属模块");
  });
});
