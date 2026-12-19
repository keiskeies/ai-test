// 0132 项目设置 · 模板与字段对齐：步骤模型/基础字段/字段默认值与排序/复制/问题模板。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { message } from "antd";
import ProjectMetaTab from "./ProjectMetaTab";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({ matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }),
});
class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

const calls: { url: string; method: string; body: unknown }[] = [];
const FIELD1 = { id: "f1", project_id: "p1", scene: "bug", name: "严重程度", field_key: "severity",
  type: "input", description: null, sort: 0, internal: false, options: [], template_count: 0,
  created_at: null, updated_at: null };
const FIELD2 = { ...FIELD1, id: "f2", name: "复现概率", field_key: "rate" };
const TEMPLATE = { id: "t1", project_id: "p1", scene: "bug", name: "系统默认（缺陷）",
  description: null, internal: true, is_default: true, sort: 0, field_count: 1,
  step_model: "STEP", base_fields: null, created_at: null, updated_at: null };
const ISSUE = { id: "i1", project_id: "p1", platform: "Jira", name: "Jira 缺陷模板",
  description: "d", title: "t", content: "c", fields: [], internal: false,
  created_at: null, updated_at: null };

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

beforeEach(() => {
  calls.length = 0; localStorage.clear();
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.includes("/filter-meta?")) return resp(200, { operators: [], labels: {},
      kinds: {}, unavailable: {}, supported_view_types: ["template", "custom_field"], view_label: "模板",
      fields: [] });
    if (url.includes("/saved-views?")) return resp(200, []);
    if (url.includes("/templates?") && method === "GET") return resp(200, { items: [TEMPLATE] });
    if (url.includes("/custom-fields?") && method === "GET") return resp(200, { items: [FIELD1, FIELD2] });
    if (url.includes("/template-enable-config")) return resp(200, { scenes: { functional: "project", bug: "project" } });
    if (url.includes("/num-config?")) return resp(200, { project_id: "p1", scene: "bug", prefix: "QC-",
      start_num: 200001, step: 5 });
    if (url.includes("/issue-templates?") && method === "GET") return resp(200, { items: [ISSUE] });
    if (url.endsWith("/issue-templates") && method === "POST") {
      return resp(201, { ...ISSUE, id: "i2", ...(body as object) });
    }
    if (url.endsWith("/templates") && method === "POST") {
      return resp(201, { ...TEMPLATE, id: "t9", internal: false, is_default: false,
        ...(body as object), fields: [] });
    }
    if (/\/templates\/t1\/duplicate$/.test(url) && method === "POST") {
      return resp(201, { ...TEMPLATE, id: "t9", name: "系统默认（缺陷）_copy", internal: false });
    }
    if (/\/custom-fields\/f1\/copy$/.test(url) && method === "POST") {
      return resp(201, { ...FIELD1, id: "f9", name: "严重程度_copy", field_key: "severity_copy" });
    }
    if (/\/templates\/t1$/.test(url) && method === "PATCH") return resp(200, { ...TEMPLATE, ...(body as object) });
    if (url.endsWith("/custom-fields") && method === "POST") {
      return resp(201, { ...FIELD1, id: "f9", ...(body as object) });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
});
afterEach(cleanup);

function renderTab(): void {
  render(<ProjectMetaTab projectId="p1" canCreate canUpdate canDelete canSaveView canDeleteView />);
}

describe("ProjectMetaTab 0132", () => {
  it("新建模板：步骤模型/基础字段/默认值与字段排序进 POST", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByText("系统默认（缺陷）")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pm-template-new"));
    fireEvent.change(await screen.findByTestId("pm-template-name"), { target: { value: "缺陷模板A" } });
    // 基础字段：precondition 默认启用，标必填；把 steps 停用
    fireEvent.click(screen.getByTestId("pm-base-required-precondition"));
    fireEvent.click(screen.getByTestId("pm-base-enabled-steps"));
    // 勾选两个自定义字段，把 f2 上移成第 0 位，给 f2 填默认值
    const f1Row = screen.getAllByText("严重程度").at(-1)!.closest("tr")!;
    fireEvent.click(f1Row.querySelectorAll("input[type=checkbox]")[0]);
    const f2Row = screen.getAllByText("复现概率").at(-1)!.closest("tr")!;
    fireEvent.click(f2Row.querySelectorAll("input[type=checkbox]")[0]);
    fireEvent.click(screen.getByTestId("pm-tpl-up-f2"));
    fireEvent.change(screen.getByTestId("pm-tpl-default-f2"), { target: { value: "3" } });
    fireEvent.click(screen.getByTestId("pm-template-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.endsWith("/templates"))).toBe(true));
    const body = calls.find((c) => c.method === "POST" && c.url.endsWith("/templates"))!
      .body as { step_model: string; base_fields: { key: string; enabled: boolean;
        required: boolean }[]; fields: { field_id: string; sort: number; default_value?: unknown }[] };
    expect(body.step_model).toBe("STEP");
    expect(body.base_fields.find((b) => b.key === "precondition"))
      .toMatchObject({ enabled: true, required: true });
    expect(body.base_fields.find((b) => b.key === "steps"))
      .toMatchObject({ enabled: false });
    expect(body.fields.map((f) => f.field_id)).toEqual(["f2", "f1"]);
    expect(body.fields[0]).toMatchObject({ field_id: "f2", sort: 0, default_value: 3 });
    expect(body.fields[1]).toMatchObject({ field_id: "f1", sort: 1 });
  });

  it("模板复制与字段复制各自发 POST 到 duplicate / copy", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByText("系统默认（缺陷）")).toBeTruthy());
    fireEvent.click(screen.getAllByTestId("pm-template-row-actions-more")[0]);
    fireEvent.click(await screen.findByTestId("pm-template-duplicate"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.endsWith("/templates/t1/duplicate"))).toBe(true));
    fireEvent.click(screen.getAllByTestId("pm-field-row-actions-more")[0]);
    fireEvent.click(await screen.findByTestId("pm-field-copy"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.endsWith("/custom-fields/f1/copy"))).toBe(true));
  });

  it("字段名含点号被拦下（不发 POST）", async () => {
    const warn = vi.spyOn(message, "warning").mockImplementation(() => ({}) as never);
    try {
      renderTab();
      await waitFor(() => expect(screen.getByText("严重程度")).toBeTruthy());
      fireEvent.click(screen.getByTestId("pm-field-new"));
      fireEvent.change(screen.getByTestId("pm-field-name"), { target: { value: "a.b" } });
      fireEvent.change(screen.getByTestId("pm-field-key"), { target: { value: "ab" } });
      fireEvent.click(screen.getByTestId("pm-field-save"));
      await waitFor(() => expect(warn.mock.calls.some((c) => String(c[0]).includes("句点")))
        .toBe(true));
      expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/custom-fields"))).toBe(false);
    } finally { warn.mockRestore(); }
  });

  it("问题模板页签：列出现有模板，新建发 POST /issue-templates", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByText("系统默认（缺陷）")).toBeTruthy());
    fireEvent.click(screen.getByText("问题模板"));
    await waitFor(() => expect(screen.getByTestId("pm-issue-table").textContent)
      .toContain("Jira 缺陷模板"));
    expect(screen.getByTestId("pm-issue-name-cell").textContent).toBe("Jira 缺陷模板");
    fireEvent.click(screen.getByTestId("pm-issue-new"));
    fireEvent.change(await screen.findByTestId("pm-issue-name"), { target: { value: "本地模板" } });
    fireEvent.click(screen.getByTestId("pm-issue-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.endsWith("/issue-templates"))).toBe(true));
    expect(calls.find((c) => c.method === "POST" && c.url.endsWith("/issue-templates"))!.body)
      .toMatchObject({ project_id: "p1", platform: "Local", name: "本地模板" });
  });
});
