// P1⑦ 测试数据生成器前端：Body 区「生成示例数据」按钮 + Modal + 填入。
// 钉四件事：① type=json 时按钮出现（canGenerateSample+projectId 门内）；② 点按钮开 Modal；
// ③ 贴 schema 点生成 → POST /api-test-data-generate → 结果 + notes 如实展示；
// ④ 点「填入请求体」→ content 被写进 draft。非法 schema → 错误原话上屏（不吞）。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import { ConfigProvider, Modal } from "antd";
import RequestEditor, { toDraft } from "./RequestEditor";
import type { Draft } from "./RequestEditor";

const GEN_RESULT = { name: "abc", age: 30, email: "x@y.com" };
const GEN_NOTES = ["$.weird：含 oneOf 组合关键字，stdlib 生成器不支持，未生成（如实降级）"];

function mockGen(result: unknown = GEN_RESULT, notes: string[] = GEN_NOTES, status = 200) {
  const calls: Array<{ url: string; body: unknown }> = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url.includes("/api-test-data-generate")) {
      if (status !== 200) {
        return { ok: false, status, json: async () => ({ code: "invalid_json_schema", message: "JSON Schema 不是合法 JSON" }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => ({ data: result, notes }) } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
  }) as unknown as typeof fetch;
  return calls;
}

function renderEditor(props: Partial<Parameters<typeof RequestEditor>[0]> = {}) {
  const onChange = vi.fn();
  const value: Draft = { ...toDraft(null), body: { type: "json", content: "" } };
  const utils = render(
    <ConfigProvider>
      <RequestEditor value={value} onChange={onChange} testIdPrefix="req"
        projectId="p1" canGenerateSample {...props} />
    </ConfigProvider>,
  );
  return { ...utils, onChange, value };
}

beforeEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
});

describe("P1⑦ 生成示例数据（RequestEditor Body 区）", () => {
  it("type=json 时按钮出现；type=none 时不出现", async () => {
    mockGen();
    const { rerender } = renderEditor();
    // 先切到 Body 页签
    fireEvent.click(await screen.findByRole("tab", { name: "Body" }));
    expect(await screen.findByTestId("req-generate-sample")).not.toBeNull();
    // 切到 none → 按钮消失
    rerender(
      <ConfigProvider>
        <RequestEditor value={{ ...toDraft(null), body: { type: "none" } }} onChange={vi.fn()}
          testIdPrefix="req" projectId="p1" canGenerateSample />
      </ConfigProvider>,
    );
    fireEvent.click(screen.getByRole("tab", { name: "Body" }));
    expect(screen.queryByTestId("req-generate-sample")).toBeNull();
  });

  it("canGenerateSample=false 时按钮不渲染（无权限不给假门）", async () => {
    mockGen();
    renderEditor({ canGenerateSample: false });
    fireEvent.click(await screen.findByRole("tab", { name: "Body" }));
    expect(screen.queryByTestId("req-generate-sample")).toBeNull();
  });

  it("点按钮 → Modal 打开 → 贴 schema → 生成 → 结果 + notes 如实展示", async () => {
    const calls = mockGen();
    renderEditor();
    fireEvent.click(await screen.findByRole("tab", { name: "Body" }));
    fireEvent.click(screen.getByTestId("req-generate-sample"));
    // Modal 打开
    const modal = await screen.findByTestId("req-generate-sample-modal");
    expect(modal).not.toBeNull();
    // 贴 schema
    const schemaInput = screen.getByTestId("req-generate-sample-schema");
    fireEvent.change(schemaInput, { target: { value: JSON.stringify({ type: "object", properties: { name: { type: "string" } } }) } });
    // 点生成
    fireEvent.click(screen.getByTestId("req-generate-sample-run"));
    // 结果展示
    const result = await screen.findByTestId("req-generate-sample-result");
    expect(result.textContent).toContain("abc");
    // notes 降级如实展示（不谎称全部生成）
    const notes = await screen.findByTestId("req-generate-sample-notes");
    expect(notes.textContent).toContain("oneOf");
    // 请求体确实打了 POST /api-test-data-generate，带 project_id + json_schema
    const gen = calls.find((c) => c.url.includes("/api-test-data-generate"));
    expect(gen).toBeDefined();
    expect((gen!.body as Record<string, unknown>).project_id).toBe("p1");
    expect((gen!.body as Record<string, unknown>).json_schema).toContain("object");
  });

  it("点「填入请求体」→ content 被写进 draft", async () => {
    mockGen();
    const { onChange } = renderEditor();
    fireEvent.click(await screen.findByRole("tab", { name: "Body" }));
    fireEvent.click(screen.getByTestId("req-generate-sample"));
    fireEvent.change(screen.getByTestId("req-generate-sample-schema"), { target: { value: '{"type":"object"}' } });
    fireEvent.click(screen.getByTestId("req-generate-sample-run"));
    await screen.findByTestId("req-generate-sample-result");
    fireEvent.click(screen.getByTestId("req-generate-sample-fill"));
    // onChange 被调用，body.content 是生成结果
    expect(onChange).toHaveBeenCalled();
    const last = onChange.mock.calls[onChange.mock.calls.length - 1][0] as Draft;
    expect(last.body.type).toBe("json");
    expect(last.body.content).toContain("abc");
  });

  it("非法 schema → 422 → 错误原话上屏（不吞）", async () => {
    mockGen(null, [], 422);
    renderEditor();
    fireEvent.click(await screen.findByRole("tab", { name: "Body" }));
    fireEvent.click(screen.getByTestId("req-generate-sample"));
    fireEvent.change(screen.getByTestId("req-generate-sample-schema"), { target: { value: "{not json" } });
    fireEvent.click(screen.getByTestId("req-generate-sample-run"));
    const err = await screen.findByTestId("req-generate-sample-error");
    expect(err.textContent).toContain("合法 JSON");
  });
});
