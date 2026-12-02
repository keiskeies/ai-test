// 缺陷详情（D302）：这一页此前同样零覆盖。本刀补的是「有数据但页面不显示」的两处：
//   ① 编号（num）——列表有 ID 列、详情从未出现，用户报缺陷时只能贴标题；
//   ② 回收站态（recycled / 删除人 / 删除时间）——详情与正常缺陷长得一模一样；
//  外加档案（创建人 / 最后更新人），payload 里一直有这两个名字。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import DefectDetailPage from "./defectDetail";
import { useAuth } from "../auth/store";
import type { DefectRow } from "../api/defect";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const DEFECT: DefectRow = {
  id: "d1", num: 100007, project_id: "p1", template_id: "tpl1",
  title: "支付回调超时", description: "回调 30s 未到", status: "in_process", priority: "P1",
  source: "客户反馈", severity: "major", handle_user_id: "u2", handle_user_name: "李四",
  tags: ["线上"], custom_fields: {}, recycled: false,
  created_by: "u1", created_by_name: "张三", updated_by: "u2", updated_by_name: "李四",
  created_at: "2026-11-20T10:00:00+08:00", updated_at: "2026-11-24T18:00:00+08:00",
  delete_user: null, delete_user_name: null, delete_time: null,
  link_count: 0, comment_count: 0, follower_count: 0, followed: false,
};

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function mockBackend(over: { defect?: Partial<DefectRow>; fail?: string; history?: unknown[] } = {}): void {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    // D344：变更历史读面（POST /object-changes）。给就画，不给回空 items（页面按「暂无」渲染）。
    if (/\/object-changes/.test(url)) {
      return resp(200, { items: over.history ?? [], total: (over.history ?? []).length });
    }
    if (/\/defects\/d1\/comments/.test(url)) return resp(200, { items: [], total: 0 });
    if (/\/defects\/d1\/case-links/.test(url)) return resp(200, { items: [], total: 0 });
    if (url.includes("/projects/p1/members")) {
      return resp(200, { items: [{ user_id: "u2", account: "li", name: "李四" }] });
    }
    if (/\/templates\/tpl1(\?|$)/.test(url)) {
      return resp(200, { id: "tpl1", project_id: "p1", scene: "bug", name: "系统默认（缺陷）",
        description: null, internal: true, is_default: true, sort: 0, field_count: 0,
        created_at: null, updated_at: null, fields: [] });
    }
    if (/\/defects\/d1\?project_id=p1$/.test(url) && method === "GET") {
      if (over.fail) return resp(404, { code: "not_found", message: over.fail });
      return resp(200, { ...DEFECT, ...(over.defect ?? {}) });
    }
    // 状态图拉不到就按内置常量渲染（页面本来就允许），这里故意不给
    return resp(404, { code: "not_found", message: "not mocked" });
  }) as unknown as typeof fetch;
}

function renderPage(): void {
  render(
    <MemoryRouter initialEntries={["/defects/d1"]}>
      <Routes>
        <Route path="/defects/:id" element={<DefectDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

async function settle(): Promise<void> {
  await waitFor(() => expect(screen.getByTestId("defect-detail-title")).toBeTruthy());
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

describe("D302 缺陷详情：编号 / 回收站态 / 档案", () => {
  it("编号与档案都在：报缺陷时能贴号，出分歧时能看谁改的", async () => {
    mockBackend();
    renderPage();
    await settle();
    expect(screen.getByTestId("defect-detail-num").textContent).toContain("100007");
    expect(screen.getByTestId("defect-detail-created-by").textContent).toContain("张三");
    expect(screen.getByTestId("defect-detail-updated-by").textContent).toContain("李四");
    // 正常行不摆回收站横幅——否则「在回收站」这句话对每条缺陷都成立
    expect(screen.queryByTestId("defect-detail-recycled")).toBeNull();
  });

  it("在回收站：横幅说清删除人与时间，档案里也留一行删除", async () => {
    mockBackend({ defect: { recycled: true, status: "closed",
      delete_user: "u2", delete_user_name: "李四", delete_time: "2026-11-25T09:00:00+08:00" } });
    renderPage();
    await settle();
    const banner = screen.getByTestId("defect-detail-recycled");
    expect(banner.textContent).toContain("回收站");
    expect(banner.textContent).toContain("李四");
    expect(banner.textContent).toContain("2026-11-25");
    // 工作流状态与回收站是两个轴：横幅里必须写明「状态不受影响」，免得用户以为状态被改了
    expect(banner.textContent).toContain("工作流状态");
  });

  it("详情没取到：画后端原话", async () => {
    mockBackend({ fail: "缺陷不存在或已被删除" });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("defect-detail-load-error")).toBeTruthy());
    expect(screen.getByTestId("defect-detail-load-error").textContent)
      .toContain("缺陷不存在或已被删除");
    expect(screen.queryByTestId("defect-detail-num")).toBeNull();
  });

  it("只读成员：看得到内容与编号，没有保存按钮", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] } });
    mockBackend();
    renderPage();
    await settle();
    expect(screen.getByTestId("defect-detail-num").textContent).toContain("100007");
    expect(screen.queryByTestId("defect-detail-save")).toBeNull();
    expect((screen.getByTestId("defect-detail-title-input") as HTMLInputElement).disabled).toBe(true);
  });
});

describe("D344 缺陷详情：变更历史", () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    useAuth.setState({
      user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
      project: PROJECT, ready: true,
    });
  });

  it("有变更记录：按 seq 倒序画每条的前后值", async () => {
    mockBackend({ history: [
      { id: "c2", seq: 2, action: "defect_update", entry: "http", actor_id: "u2",
        ts: "2026-11-24T18:00:00Z",
        changes: [{ field: "title", from: "登录失败", to: "登录超时" }] },
      { id: "c1", seq: 1, action: "defect_update", entry: "http", actor_id: null,
        ts: "2026-11-20T10:00:00Z",
        changes: [{ field: "priority", from: "P1", to: "P0" }] },
    ] });
    renderPage();
    await waitFor(() => expect(screen.getAllByTestId("defect-history-row")).toHaveLength(2));
    const rows = screen.getAllByTestId("defect-history-row");
    expect(rows).toHaveLength(2);
    // 最新（seq=2）在前
    expect(rows[0].textContent).toContain("登录失败");
    expect(rows[0].textContent).toContain("登录超时");
    // actor_id 在成员里解得出名字（u2=李四）；解不出的那条（null）画「系统」
    expect(rows[0].textContent).toContain("李四");
    expect(rows[1].textContent).toContain("系统");
  });

  it("空态：还从没被改过就如实空，不造一条", async () => {
    mockBackend(); // 不给 history
    renderPage();
    await settle();
    await waitFor(() => expect(screen.getByTestId("defect-history-empty")).toBeTruthy());
    expect(screen.getByTestId("defect-history-empty").textContent).toContain("暂无变更记录");
    expect(screen.queryByTestId("defect-history-row")).toBeNull();
  });
});
