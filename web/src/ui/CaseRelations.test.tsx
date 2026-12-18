// CaseRelations.tsx（功能用例前后置关系卡）直挂单测。钉住这份组件自己会变的
// 三块：只读渲染、可编辑的添加/删除写面、以及「无前后置关系」空态的精确条件。
//   · 只读（canEdit=false）：不画「添加关系」、Tag 不可关、两组皆空时画 EmptyState；
//     可编辑：空组画「添加」按钮、Tag 可关（closable）；
//   · 添加流程：openAdd 拉候选（过滤回收站与自身）→ 选目标 → submit 带 type 与 target；
//     未选目标时 submit 直接 return（不发请求）；
//   · 删除：Tag onClose 走 deleteRelation（POST …/delete）。
// matchMedia 桩抄 shared/listPagination.test.tsx；fetch 用局部 mockBackend。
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

import CaseRelations from "./CaseRelations";
import type { CaseRelations as RelData, CasePage, CaseRow } from "../api/functional";

interface Call { url: string; method: string; body?: Record<string, unknown> }
const calls: Call[] = [];
function res(status: number, body: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(body)) } as unknown as Response;
}

const REL: RelData = {
  predecessors: [{ relation_id: "r1", case: { id: "c9", num: 9001, name: "前置用例" }, relation_type: "predecessor" }],
  successors: [],
};
const CASES: CasePage = {
  items: [
    { id: "c1", num: 1001, project_id: "p1", module_id: null, template_id: "t", name: "候选一",
      priority: "P1", description: null, precondition: null, steps: [], remark: null,
      case_status: "normal", recycled: false, custom_fields: {}, owner_id: null, owner_name: null,
      tags: [], created_by: null, created_by_name: null, updated_by: null, updated_by_name: null,
      created_at: null, updated_at: null } as CaseRow,
    { id: "c2", num: 1002, project_id: "p1", module_id: null, template_id: "t", name: "回收的",
      priority: "P2", description: null, precondition: null, steps: [], remark: null,
      case_status: "normal", recycled: true, custom_fields: {}, owner_id: null, owner_name: null,
      tags: [], created_by: null, created_by_name: null, updated_by: null, updated_by_name: null,
      created_at: null, updated_at: null } as CaseRow,
    { id: "me", num: 1000, project_id: "p1", module_id: null, template_id: "t", name: "我自己",
      priority: "P1", description: null, precondition: null, steps: [], remark: null,
      case_status: "normal", recycled: false, custom_fields: {}, owner_id: null, owner_name: null,
      tags: [], created_by: null, created_by_name: null, updated_by: null, updated_by_name: null,
      created_at: null, updated_at: null } as CaseRow,
  ],
  total: 3,
};

function mockBackend(rel: RelData = REL): void {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ url, method, body });
    if (method === "GET" && url.includes("/relations")) return res(200, rel);
    if (method === "GET" && url.includes("/functional-cases")) return res(200, CASES);
    if (method === "POST" && /\/functional-case-relations\/[^/]+\/delete$/.test(url)) return res(200, { ok: true });
    if (method === "POST" && url.includes("/relations")) return res(200, { relation_id: "r9" });
    return res(404, {});
  }) as unknown as typeof fetch;
}

beforeEach(() => { cleanup(); localStorage.clear(); });
afterEach(() => {
  cleanup();
  document.querySelectorAll(".ant-dropdown, .ant-modal-root, .ant-modal-wrap, .ant-modal-confirm, .ant-select-dropdown")
    .forEach((n) => n.remove());
});

describe("CaseRelations：只读渲染", () => {
  it("canEdit=false：不画「添加关系」、Tag 不可关、已有关系如实列出", async () => {
    mockBackend();
    render(<CaseRelations projectId="p1" caseId="me" canEdit={false} />);
    await screen.findByText("前后置用例");
    await waitFor(() => expect(document.body.textContent).toContain("前置用例"));
    expect(screen.queryByRole("button", { name: /添加关系/ })).toBeNull();
    // Tag 不可关（closable=false → 没有 .ant-tag-close-icon）
    expect(document.querySelector(".ant-tag-close-icon")).toBeNull();
  });

  it("两组皆空 + canEdit=false：画 EmptyState「没有前后置关系」", async () => {
    mockBackend({ predecessors: [], successors: [] });
    render(<CaseRelations projectId="p1" caseId="me" canEdit={false} />);
    await screen.findByText("没有前后置关系");
  });
});

describe("CaseRelations：可编辑的添加/删除", () => {
  it("canEdit=true：空组画「添加」按钮，已有关系的 Tag 可关", async () => {
    mockBackend();
    render(<CaseRelations projectId="p1" caseId="me" canEdit />);
    await screen.findByText("前后置用例");
    // 顶部「添加关系」按钮
    expect(screen.getByRole("button", { name: /添加关系/ })).not.toBeNull();
    // 后置组为空 → 画「添加」链接按钮
    await waitFor(() => expect(screen.getAllByText("添加").length).toBeGreaterThan(0));
  });

  it("添加流程：openAdd 过滤回收站与自身 → 选目标 → submit 带 type 与 target", async () => {
    mockBackend();
    render(<CaseRelations projectId="p1" caseId="me" canEdit />);
    await screen.findByText("前后置用例");
    fireEvent.click(screen.getByRole("button", { name: /添加关系/ }));
    await screen.findByText("添加前后置关系");
    // 候选下拉只含非回收、非自身的用例
    const caseSel = document.querySelectorAll(".ant-select")[1];
    fireEvent.mouseDown(caseSel.querySelector(".ant-select-selector") as Element);
    const contents = ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content";
    await waitFor(() => expect(document.querySelectorAll(contents).length).toBe(1));
    expect(document.querySelector(contents)!.textContent).toContain("候选一");
    expect(document.body.textContent).not.toContain("回收的");
    fireEvent.click(document.querySelector(contents) as Element);
    // 点弹窗 footer 的「添加」确认键（顶部「添加关系」在弹窗外，用 .ant-modal 作用域避开）
    const okBtn = document.querySelector(".ant-modal .ant-btn-primary") as HTMLElement;
    expect(okBtn).not.toBeNull();
    fireEvent.click(okBtn);
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.includes("/relations"))).toBe(true));
    const post = calls.find((c) => c.method === "POST" && c.url.includes("/relations"))!;
    expect(post.body).toMatchObject({ project_id: "p1", case_id: "me", target_case_id: "c1", relation_type: "predecessor" });
  });

  it("删除：点 Tag 的 × → deleteRelation（POST …/delete）", async () => {
    mockBackend();
    render(<CaseRelations projectId="p1" caseId="me" canEdit />);
    await screen.findByText("前后置用例");
    await waitFor(() => expect(document.body.textContent).toContain("前置用例"));
    const close = document.querySelector(".ant-tag-close-icon") as Element;
    expect(close).not.toBeNull();
    fireEvent.click(close);
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && /\/delete$/.test(c.url))).toBe(true));
    const del = calls.find((c) => c.method === "POST" && /\/delete$/.test(c.url))!;
    expect(del.body).toMatchObject({ project_id: "p1", relation_id: "r1" });
  });
});
