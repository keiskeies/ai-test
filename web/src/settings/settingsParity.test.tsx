// 0132 消息设置与公共脚本：逐行编辑/自定义模板，编辑器代码结果 Tabs/模板/草稿调试。
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({ matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }),
});
class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

import NotifySubscriptionTab from "./NotifySubscriptionTab";
import ScriptsPanel from "./ScriptsPanel";

const calls: { url: string; method: string; body: unknown }[] = [];
function resp(status: number, body: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(body)) } as unknown as Response;
}
afterEach(cleanup);

describe("消息设置 0132", () => {
  const SUB = { id: "s1", project_id: "p1", object_type: "DEFECT", event: "CREATE",
    channel_ids: ["c1"], receivers: ["CREATE_USER"], enabled: true,
    created_by: "admin", updated_at: null };
  const TPL = { id: "t1", project_id: "p1", object_type: "DEFECT", event: "CREATE",
    title: "自定义", content: "旧正文", updated_at: null };

  function mock(): void {
    calls.length = 0;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url, method, body });
      if (url.includes("/notify-channels")) return resp(200, { items: [
        { id: "c1", name: "研发群", type: "DINGTALK" }] });
      if (url.includes("/members")) return resp(200, { items: [] });
      if (url.includes("/notify-subscription-templates") && method === "GET") {
        return resp(200, { items: [TPL], variables: [{ key: "title", label: "标题" }] });
      }
      if (url.endsWith("/notify-subscription-templates") && method === "POST") {
        return resp(201, { ...TPL, ...(body as object), id: "t2" });
      }
      if (url.includes("/notify-subscription-templates/") && url.endsWith("/delete")) {
        return resp(200, { ok: true });
      }
      if (url.includes("/template-preview")) {
        return resp(200, { markdown: "自定义渲染正文", sample: true, custom: true });
      }
      if (/\/notify-subscriptions\/s1$/.test(url) && method === "PATCH") {
        return resp(200, { ...SUB, ...(body as object) });
      }
      if (url.includes("/notify-subscriptions")) return resp(200, { items: [SUB] });
      return resp(200, { items: [] });
    }) as unknown as typeof fetch;
  }

  it("逐行编辑：菜单进编辑弹窗，保存发 PATCH（渠道/接收人/启用）", async () => {
    mock();
    render(<NotifySubscriptionTab projectId="p1" canCreate canUpdate canDelete />);
    await screen.findByText("新建缺陷");
    fireEvent.click(await screen.findByTestId("notify-sub-row-actions-s1-more"));
    fireEvent.click(await screen.findByTestId("notify-sub-edit-s1"));
    await screen.findByTestId("notify-sub-edit-modal");
    fireEvent.click(screen.getByTestId("notify-sub-edit-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH"
      && c.url.endsWith("/notify-subscriptions/s1"))).toBe(true));
    expect(calls.find((c) => c.method === "PATCH")!.body).toMatchObject({
      project_id: "p1", channel_ids: ["c1"], receivers: ["CREATE_USER"], enabled: true,
    });
  });

  it("自定义模板：变量插入、保存 POST、删除 POST；预览标出走了自定义模板", async () => {
    mock();
    render(<NotifySubscriptionTab projectId="p1" canCreate canUpdate canDelete />);
    await screen.findByText("新建缺陷");
    fireEvent.click(await screen.findByTestId("notify-sub-preview-s1"));
    expect(await screen.findByTestId("notify-sub-preview-custom")).toBeTruthy();
    fireEvent.click(document.querySelector(".ant-modal-close")!);
    await waitFor(() => expect(document.querySelector(".ant-modal-wrap"))
      .not.toBeNull());
    fireEvent.click(screen.getByTestId("notify-sub-tpl-open"));
    fireEvent.click(await screen.findByTestId("notify-sub-tpl-edit-t1"));
    fireEvent.click(screen.getByTestId("notify-sub-tpl-var-title"));
    await waitFor(() => expect((screen.getByTestId("notify-sub-tpl-content") as HTMLTextAreaElement)
      .value).toContain("{{title}}"));
    fireEvent.click(screen.getByTestId("notify-sub-tpl-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.endsWith("/notify-subscription-templates"))).toBe(true));
    fireEvent.click(await screen.findByTestId("notify-sub-tpl-row-actions-t1-more"));
    fireEvent.click(await screen.findByTestId("notify-sub-tpl-del-t1"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.includes("/notify-subscription-templates/t1/delete"))).toBe(true));
  });
});

describe("公共脚本 0132", () => {
  const SCRIPT = { id: "sc1", project_id: "p1", name: "登录脚本", description: null,
    language: "python", content: "print('old')", enabled: true, version: 1, tags: [],
    created_by: null, created_by_name: null, created_at: null, updated_at: null };
  const TPL = { key: "json_parse", name: "解析 JSON", category: "数据", language: "python",
    description: "d", content: "ctx.vars['parsed'] = json.loads(ctx.vars.get('raw', '{}'))" };

  function mock(): void {
    calls.length = 0;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url, method, body });
      if (url.includes("/filter-meta")) return resp(200, { operators: [], labels: {},
        kinds: {}, unavailable: {}, supported_view_types: ["public_script"],
        view_label: "脚本", fields: [] });
      if (url.includes("/saved-views")) return resp(200, []);
      if (url.includes("/public-script-templates")) return resp(200, { items: [TPL] });
      if (url.includes("/public-scripts/debug-draft") && method === "POST") {
        return resp(200, { ok: true, vars: { parsed: { a: 1 } }, logs: ["keys=a"],
          error: null, truncated: false });
      }
      if (url.includes("/public-scripts?") && method === "GET") return resp(200, { items: [SCRIPT] });
      throw new Error("未 mock: " + method + " " + url);
    }) as unknown as typeof fetch;
  }

  it("选模板填入编辑器；测试运行发 debug-draft 并在结果 Tab 回显", async () => {
    mock();
    render(<ScriptsPanel projectId="p1" canCreate canUpdate canDelete
      canSaveView={false} canDeleteView={false} />);
    await screen.findByText("登录脚本");
    fireEvent.click(screen.getByTestId("script-edit"));
    await screen.findByTestId("script-template-select");
    fireEvent.mouseDown(screen.getByTestId("script-template-select")
      .querySelector(".ant-select-selector")!);
    const dd = await waitFor(() => {
      const ds = Array.from(document.querySelectorAll<HTMLElement>(".ant-select-dropdown"))
        .filter((d) => !d.className.includes("ant-select-dropdown-hidden"));
      expect(ds.at(-1)?.textContent).toContain("解析 JSON");
      return ds.at(-1)!;
    });
    const opt = Array.from(dd.querySelectorAll<HTMLElement>(".ant-select-item-option-content"))
      .find((n) => (n.textContent ?? "").includes("解析 JSON"))!;
    fireEvent.click(opt);
    await waitFor(() => expect((screen.getByPlaceholderText("脚本内容") as HTMLTextAreaElement)
      .value).toContain("ctx.vars['parsed']"));
    fireEvent.click(screen.getByTestId("script-draft-run"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.includes("/public-scripts/debug-draft"))).toBe(true));
    const req = calls.find((c) => c.url.includes("/public-scripts/debug-draft"))!;
    expect(req.body).toMatchObject({ project_id: "p1", language: "python" });
    expect((req.body as { content?: string }).content).toContain("json.loads");
    await waitFor(() => expect(screen.getByTestId("script-draft-result").textContent)
      .toContain("执行成功"));
  });
});
