// 功能用例详情（D301）：这一页此前**没有任何测试**，而它有 3 条写路径（保存 / 关注 / 附件）
// 与 7 个取数块。本文件钉的是本刀真正动过的东西：
//   - 用例内容四项（前置条件 / 步骤 / 备注 / 用例状态）在详情页可见且可改；
//   - 步骤的增删改与「两列全空的行不提交」；
//   - 只读项目里所有输入退成 disabled、没有保存与加步骤；
//   - 关注回执直接覆盖本页（不信本地翻转）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

import FunctionalCaseDetailPage from "./functionalCaseDetail";
import { useAuth } from "../auth/store";
import type { CaseDetail } from "../api/functional";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const READONLY = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };

const CASE: CaseDetail = {
  id: "c1", num: 100001, project_id: "p1", module_id: "m1", template_id: "tpl1",
  name: "登录成功", priority: "P0", description: "验证正确凭据能进首页",
  precondition: "已登录管理员账号", steps: [
    { desc: "打开登录页", expected: "看到账号密码框" },
    { desc: "填入正确凭据并提交", expected: "跳转到首页" },
  ],
  remark: "冒烟必跑", case_status: "underway", recycled: false, custom_fields: {},
  owner_id: "u2", owner_name: "李四", tags: ["回归"],
  version_id: null, version_name: null,
  created_by: "u1", created_by_name: "张三",
  updated_by: "u1", updated_by_name: "张三",
  created_at: "2026-11-23T10:00:00+08:00", updated_at: "2026-11-24T10:00:00+08:00",
  followed: false, follower_count: 1,
};

const calls: { url: string; method: string; body: unknown }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function mockBackend(over: { caseFail?: string; demandId?: string | null } = {}): void {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });

    if (url.includes("/projects/p1/members")) {
      return resp(200, { items: [{ user_id: "u2", account: "li", name: "李四" }] });
    }
    if (url.includes("/functional-modules/tree")) {
      return resp(200, { tree: [{ id: "m1", parent_id: null, name: "登录模块", sort: 0,
        status: "normal", case_count: 1, children: [] }], recycled: [] });
    }
    if (/\/functional-cases\/c1\/reviews/.test(url)) {
      return resp(200, { items: [{ review_id: "r1", review_name: "初评", status: "underway",
        result: "pending", re_review: false, pass_rate: 0, case_count: 12 }] });
    }
    if (/\/functional-cases\/c1\/comments/.test(url)) {
      return resp(200, { items: [], total: 0 });
    }
    if (/\/functional-cases\/c1\/relations/.test(url)) {
      return resp(200, { predecessors: [], successors: [] });
    }
    if (/\/templates\/tpl1(\?|$)/.test(url)) {
      return resp(200, { id: "tpl1", project_id: "p1", scene: "functional",
        name: "系统默认（功能用例）", description: null, internal: true, is_default: true,
        sort: 0, field_count: 0, created_at: null, updated_at: null, fields: [] });
    }
    // 详情本体：带 project_id 的精确匹配，别把 /reviews、/comments 也吞进来
    if (/\/functional-cases\/c1\?project_id=p1$/.test(url) && method === "GET") {
      if (over.caseFail) return resp(404, { code: "not_found", message: over.caseFail });
      // D330：demandId 用「键在不在」区分两种态——`undefined` 表示「本用例不关心这一列」，
      // `null` 表示后端明确回了「没绑需求」。两者混用的话，「未关联需求」那句文案就测不到
      // 它真正要防的东西：把 null 当成字段缺失渲染成空白。
      if ("demandId" in over) return resp(200, { ...CASE, demand_id: over.demandId });
      return resp(200, CASE);
    }
    if (/\/functional-cases\/c1\/follow$/.test(url) && method === "POST") {
      return resp(200, { following: true, follower_count: 3 });
    }
    if (/\/functional-cases\/c1\/unfollow$/.test(url) && method === "POST") {
      return resp(200, { following: false, follower_count: 1 });
    }
    if (/\/functional-cases\/c1$/.test(url) && method === "PATCH") {
      return resp(200, { ...CASE, ...(body as object) });
    }
    // 其余从属块（附件 / 自动化关联）各自兜住错误态，这里统一 404 让它们走自己的降级分支
    return resp(404, { code: "not_found", message: "not mocked" });
  });
}

function renderPage(): void {
  render(
    <MemoryRouter initialEntries={["/functional/cases/c1"]}>
      <Routes>
        <Route path="/functional/cases/:id" element={<FunctionalCaseDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** 等首屏七块取完（标题出来只代表详情本体到了，步骤表还要再等一次渲染）。 */
async function settle(): Promise<void> {
  await waitFor(() => expect(screen.getByTestId("fc-detail-title")).toBeTruthy());
  await waitFor(() => expect(screen.getByTestId("fcd-steps")).toBeTruthy());
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  mockBackend();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

afterEach(() => { cleanup(); });

describe("D301 功能用例详情：用例内容不再缺档", () => {
  it("前置条件 / 步骤 / 备注 / 用例状态都在页面上（此前详情页一个字都不显示）", async () => {
    renderPage();
    await settle();
    expect((screen.getByTestId("fcd-field-precondition") as HTMLTextAreaElement).value)
      .toBe("已登录管理员账号");
    expect((screen.getByTestId("fcd-field-remark") as HTMLTextAreaElement).value).toBe("冒烟必跑");
    // 步骤两行都有序号与两列内容
    expect((screen.getByTestId("fcd-step-desc-0") as HTMLTextAreaElement).value).toBe("打开登录页");
    expect((screen.getByTestId("fcd-step-expected-0") as HTMLTextAreaElement).value).toBe("看到账号密码框");
    expect((screen.getByTestId("fcd-step-desc-1") as HTMLTextAreaElement).value).toBe("填入正确凭据并提交");
    expect(screen.getByTestId("fcd-step-no-1").textContent).toBe("2");
    // 状态：码存 prepare/underway/completed，界面说中文
    expect(screen.getByTestId("fcd-status-tag").textContent).toBe("进行中");
    // 侧栏属性：模板名与「未绑版本」都如实报，不编一个版本出来
    expect(screen.getByTestId("fcd-template").textContent).toBe("系统默认（功能用例）");
    expect(screen.getByTestId("fcd-version").textContent).toBe("未绑版本");
    // 两栏结构：主栏 + 侧栏
    expect(screen.getByTestId("fcd-main")).toBeTruthy();
    expect(screen.getByTestId("fcd-side")).toBeTruthy();
  });

  it("改一步、加一行、删一行 → PATCH 带 steps_set，两列全空的行不进请求体", async () => {
    renderPage();
    await settle();

    fireEvent.change(screen.getByTestId("fcd-step-desc-0"), { target: { value: "打开登录页（新）" } });
    fireEvent.click(screen.getByTestId("fcd-step-add"));
    // 新增的空行：两列都空 → 不提交
    expect(screen.getByTestId("fcd-step-desc-2")).toBeTruthy();
    fireEvent.click(screen.getByTestId("fcd-step-del-1")); // 删掉原来第二行

    fireEvent.click(screen.getByTestId("fc-detail-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const body = calls.find((c) => c.method === "PATCH")!.body as {
      steps: { desc: string; expected: string }[]; steps_set: boolean; precondition_set: boolean;
    };
    expect(body.steps_set).toBe(true);
    expect(body.precondition_set).toBe(true);
    // 只剩改过的那一行；空行与删掉的行都不在
    expect(body.steps).toEqual([{ desc: "打开登录页（新）", expected: "看到账号密码框" }]);
  });

  it("切用例状态后保存：body.case_status 跟着变（不是只改界面）", async () => {
    renderPage();
    await settle();
    const sel = screen.getByTestId("fcd-field-status");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") ?? sel);
    const opt = await screen.findByText("已完成");
    fireEvent.click(opt);
    await waitFor(() => expect(screen.getByTestId("fcd-status-tag").textContent).toBe("已完成"));

    fireEvent.click(screen.getByTestId("fc-detail-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    expect((calls.find((c) => c.method === "PATCH")!.body as { case_status: string }).case_status)
      .toBe("completed");
  });

  it("只读项目：输入退成 disabled，没有保存按钮与「添加步骤」", async () => {
    useAuth.setState({ project: READONLY, ready: true });
    renderPage();
    await settle();
    expect((screen.getByTestId("fcd-field-precondition") as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByTestId("fcd-step-desc-0") as HTMLTextAreaElement).disabled).toBe(true);
    expect(screen.queryByTestId("fc-detail-save")).toBeNull();
    expect(screen.queryByTestId("fcd-step-add")).toBeNull();
    expect(screen.queryByTestId("fcd-step-del-0")).toBeNull();
    // 读的人仍能看到步骤内容——只读不等于看不见
    expect((screen.getByTestId("fcd-step-desc-0") as HTMLTextAreaElement).value).toBe("打开登录页");
  });

  it("关注：回执里的 following / follower_count 直接覆盖本页", async () => {
    renderPage();
    await settle();
    expect(screen.getByTestId("fc-detail-follow").textContent).toContain("关注");
    expect(screen.getByTestId("fc-detail-follow").getAttribute("data-followed")).toBe("0");
    fireEvent.click(screen.getByTestId("fc-detail-follow"));
    await waitFor(() => expect(screen.getByTestId("fc-detail-follow").getAttribute("data-followed")).toBe("1"));
    expect(screen.getByTestId("fc-detail-follow").textContent).toContain("已关注");
    expect(screen.getByTestId("fc-detail-follower-count").textContent).toContain("3");
  });

  it("详情没取到：画后端原话，不画空表单", async () => {
    mockBackend({ caseFail: "用例不存在或已删除" });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("fc-detail-load-error")).toBeTruthy());
    expect(screen.getByTestId("fc-detail-load-error").textContent).toContain("用例不存在或已删除");
    expect(screen.queryByTestId("fcd-steps")).toBeNull();
  });
});

// ── D330：需求单号在详情页的只读展示 ────────────────────────────────────────
// 钉的是「这一列真的接到了页面上」，不是「后端回了我就能显示」：
// 我先把 demand_id 加进了 CASE 类型与后端出参，然后才发现详情页根本没读它——
// 类型里有、API 里有、页面上没有，这种半落地在 tsc 与后端测试里都是绿的。
describe("D330 详情页需求单号", () => {
  it("后端回了单号：原样显示在侧栏属性里", async () => {
    mockBackend({ demandId: "REQ-1024" });
    renderPage();
    await settle();
    expect(screen.getByTestId("fcd-demand").textContent).toBe("REQ-1024");
  });

  it("后端回 null：画「未关联需求」而不是画空白", async () => {
    // null 这一格是分叉的另一半：只测有值那一路，「把 null 渲染成空白」也能过，
    // 而业主看到的就是一个看不出是没绑还是没渲染的空位（同 fcd-version 的「未绑版本」口径）。
    mockBackend({ demandId: null });
    renderPage();
    await settle();
    expect(screen.getByTestId("fcd-demand").textContent).toBe("未关联需求");
  });
});
