// D857：/schedules 窄屏两级收列。jsdom 无排版——这里钉可判定代理面：宽档默认列集、
// ≤1439 收「调度」「连续失败」、≤1200 再收「启用」，收列不动列设置勾选。
// 真浏览器四档×侧栏两态 cw==sw 的实测另记（web/.tmp/r2-schedules-measure.mjs）。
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

import SchedulesPage from "./schedules";
import type { TaskRow } from "./schedules";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const ROW: TaskRow = {
  id: "t1", project_id: "p1", name: "夜间回归", subject_type: "scenario", subject_id: "s1",
  cron: "0 2 * * *", env_id: null, enabled: 1, notify_channel_ids: [],
  last_run: null, consecutive_failures: 0, created_at: null, updated_at: null,
};

function mockBackend(): void {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const resp = (json: unknown) => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    if (url.includes("/schedule-tasks?")) return resp({ items: [ROW], next_cursor: null });
    if (url.includes("/scenarios?")) return resp({ items: [{ id: "s1", name: "履约场景A" }], next_cursor: null });
    return resp({ items: [], next_cursor: null });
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
  render(<MemoryRouter><SchedulesPage /></MemoryRouter>);
}
function thTexts(): string[] {
  return Array.from(document.querySelectorAll(".ant-table-thead th"))
    .map((n) => (n.textContent ?? "").trim()).filter(Boolean);
}
async function ready(): Promise<void> {
  await screen.findByTestId("schedule-view-t1");
  await waitFor(() => expect(thTexts()).toContain("最近结果"));
}
function tableWidth(): number {
  const el = document.querySelector(".ant-table-content table") as HTMLElement | null;
  if (!el) throw new Error("找不到 .ant-table-content table：滚动锚点变了，本例断言面失效");
  return Number(el.style.width.replace("px", ""));
}

describe("D857 定时任务：窄档两级收列", () => {
  it("宽档默认列集：名称/主体/调度/启用/最近结果/连续失败/操作 + 勾选 = 8 根 th", async () => {
    renderPage();
    await ready();
    expect(thTexts()).toEqual(["名称", "主体", "调度", "启用", "最近结果", "连续失败", "操作"]);
    expect(document.querySelectorAll(".ant-table-thead th")).toHaveLength(8);
  });

  it("≤1439 收「调度」「连续失败」；≤1200 再收「启用」：表头消失、表宽按声明宽变窄", async () => {
    renderPage();
    await ready();
    const wideWidth = tableWidth();
    cleanup(); narrowMatches = true; narrowLayoutMatches = false;
    renderPage();
    await ready();
    expect(thTexts()).toEqual(["名称", "主体", "启用", "最近结果", "操作"]);
    expect(tableWidth()).toBe(wideWidth - 170 - 90);
    cleanup(); narrowMatches = true; narrowLayoutMatches = true;
    renderPage();
    await ready();
    expect(thTexts()).toEqual(["名称", "主体", "最近结果", "操作"]);
    expect(tableWidth()).toBe(wideWidth - 170 - 90 - 80);
    // 窄档表宽的地板：定宽和 580 + 勾选 72 + 名称下限 170 = 822（1024 展开 cw 830 内）。
    expect(tableWidth()).toBe(822);
  });

  it("窄档收列不动列设置：三列仍勾着；宽屏回来列原样回来", async () => {
    narrowMatches = true; narrowLayoutMatches = true;
    renderPage();
    await ready();
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    for (const k of ["cron", "consecutive_failures", "enabled"]) {
      const r = within(panel).getByTestId("lt-colrow-" + k);
      expect((within(r).getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    }
    cleanup(); narrowMatches = false; narrowLayoutMatches = false;
    renderPage();
    await ready();
    expect(thTexts()).toContain("调度");
    expect(thTexts()).toContain("连续失败");
    expect(thTexts()).toContain("启用");
  });
});
