// 0135 缺陷剩余对齐：列表创建人/描述/平台/平台状态列与平台/创建人/未结筛选（含 URL 下钻初值）；
// 详情平台状态只读面（占位适配器空流转）、描述 Markdown 预览、附件关联已有文件入口。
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
class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import DefectsPage from "./defects";
import DefectDetailPage from "./defectDetail";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const ROW = {
  id: "d1", num: 100007, project_id: "p1", template_id: "tpl1",
  title: "支付回调超时", description: "**回调 30s 未到**", status: "in_process", priority: "P1",
  source: "客户反馈", severity: "major", handle_user_id: "u2", handle_user_name: "李四",
  tags: ["线上"], custom_fields: {}, recycled: false,
  created_by: "u1", created_by_name: "张三", updated_by: "u2", updated_by_name: "李四",
  created_at: "2026-11-20T10:00:00+08:00", updated_at: "2026-11-24T18:00:00+08:00",
  delete_user: null, delete_user_name: null, delete_time: null,
  link_count: 0, comment_count: 0, follower_count: 0, followed: false,
  source_run_id: null, source_step_key: null, source_row_no: null,
  platform: "jira", external_key: "JIRA-7", platform_status: "Open",
};

const META = {
  view_type: "defect", supported_view_types: ["defect"],
  fields: [{ key: "title", label: "标题", type: "text", ops: ["contains"] }],
};

let calls: { url: string; method: string; body: unknown }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function stubFetch(): void {
  calls = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.includes("/defect-statuses")) {
      return resp(200, { statuses: [{ key: "new", name: "新建" }, { key: "in_process", name: "处理中" },
        { key: "closed", name: "已关闭" }], transitions: [{ from: "new", to: "in_process" }],
        start_key: "new" });
    }
    if (url.includes("/filter-meta")) return resp(200, META);
    if (url.includes("/saved-views")) return resp(200, []);
    if (url.includes("/projects/p1/members")) {
      return resp(200, { items: [{ user_id: "u1", account: "zhang", name: "张三" },
        { user_id: "u2", account: "li", name: "李四" }] });
    }
    if (url.includes("/templates?")) {
      return resp(200, { items: [{ id: "tpl1", project_id: "p1", scene: "bug",
        name: "系统默认（缺陷）", description: null, internal: true, is_default: true,
        sort: 0, field_count: 0, created_at: null, updated_at: null }] });
    }
    if (/\/templates\/tpl1(\?|$)/.test(url)) {
      return resp(200, { id: "tpl1", project_id: "p1", scene: "bug", name: "系统默认（缺陷）",
        description: null, internal: true, is_default: true, sort: 0, field_count: 0,
        created_at: null, updated_at: null, fields: [] });
    }
    if (/\/defects\/d1\/platform-transitions/.test(url)) {
      return resp(200, { defect_id: "d1", platform: "jira", external_key: "JIRA-7",
        platform_status: "Open", configured: true, transitions: [],
        note: "transitions 来自平台适配器；占位适配器返回空列表" });
    }
    if (url.includes("/files?")) {
      return resp(200, { items: [{ id: "f1", project_id: "p1", folder_id: null, name: "日志.txt",
        description: null, tags: [], version: 1, is_latest: true, recycled: false,
        blob: { id: "blob1", sha256: "x", size: 10, mime: "text/plain", original_name: "日志.txt" },
        created_by: "u1", created_by_name: "张三", updated_at: null }], total: 1 });
    }
    if (/\/attachments\//.test(url) || url.includes("/attachments?")) {
      if (method === "GET") return resp(200, { items: [] });
      return resp(201, { created: 1, skipped: 0 });
    }
    if (/\/defects\/d1\/scene/.test(url)) {
      return resp(200, { scene_status: "none", source_run_id: null, source_step_key: null,
        source_row_no: null, run: null, step: null, artifacts: [] });
    }
    if (/\/object-changes/.test(url)) return resp(200, { items: [], total: 0 });
    if (/\/defects\/d1\/comments/.test(url)) return resp(200, { items: [], total: 0 });
    if (/\/defects\/d1\/case-links/.test(url)) return resp(200, { items: [], total: 0 });
    if (/\/defects\/d1(\?|$)/.test(url) && method === "GET") return resp(200, ROW);
    if (/\/defects\?/.test(url) && method === "GET") {
      return resp(200, { items: [ROW], next_cursor: null, total: 1 });
    }
    return resp(404, { code: "not_found", message: "not mocked: " + url });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  localStorage.setItem("tp.listCols.defect", JSON.stringify({ hidden: [] }));
  stubFetch();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("缺陷列表剩余（0135）", () => {
  function renderList(entry = "/defects") {
    render(<MemoryRouter initialEntries={[entry]}><DefectsPage /></MemoryRouter>);
  }

  it("URL 下钻初值进列表请求：unclosed/status/platform 透传，列上屏平台/创建人/描述", async () => {
    renderList("/defects?unclosed=1&status=in_process&platform=jira");
    await waitFor(() => expect(screen.getByTestId("defect-row-title")).toBeTruthy());
    const listCall = calls.find((c) => c.url.includes("/defects?") && c.method === "GET");
    expect(listCall?.url).toContain("unclosed=true");
    expect(listCall?.url).toContain("status=in_process");
    expect(listCall?.url).toContain("platform=jira");
    expect(screen.getByTestId("defect-row-platform").textContent).toBe("jira");
    expect(screen.getByTestId("defect-row-platform-status").textContent).toBe("Open");
    expect(screen.getByTestId("defect-row-creator").textContent).toBe("张三");
    expect(screen.getByTestId("defect-row-desc").textContent).toContain("回调");
  });

  it("筛选交互：平台输入透传；创建人下拉出现在筛选区", async () => {
    renderList();
    await waitFor(() => expect(screen.getByTestId("lt-search")).toBeTruthy());
    fireEvent.click(screen.getByTestId("lt-search"));
    await waitFor(() => expect(screen.getByTestId("defect-filter-platform")).toBeTruthy());
    fireEvent.change(screen.getByTestId("defect-filter-platform"), { target: { value: "tapd" } });
    await waitFor(() => {
      const last = [...calls].reverse().find((c) => c.url.includes("/defects?") && c.method === "GET");
      expect(last?.url).toContain("platform=tapd");
    });
    expect(screen.getByTestId("defect-filter-creator")).toBeTruthy();
    expect(screen.getByTestId("defect-filter-unclosed")).toBeTruthy();
  });
});

describe("缺陷详情剩余（0135）", () => {
  function renderDetail() {
    render(
      <MemoryRouter initialEntries={["/defects/d1"]}>
        <Routes><Route path="/defects/:id" element={<DefectDetailPage />} /></Routes>
      </MemoryRouter>,
    );
  }

  async function settled(): Promise<void> {
    await waitFor(() => expect(screen.getByTestId("defect-detail-title")).toBeTruthy());
  }

  it("平台卡：平台/外部单号/平台状态上屏；适配器空流转画诚实说明（不摆假下拉）", async () => {
    renderDetail();
    await settled();
    await waitFor(() => expect(screen.getByTestId("defect-platform-card")).toBeTruthy());
    expect(screen.getByTestId("defect-platform-name").textContent).toBe("jira");
    expect(screen.getByTestId("defect-platform-status").textContent).toContain("Open");
    expect(screen.getByTestId("defect-platform-transitions-empty").textContent)
      .toContain("暂无可流转的平台状态");
  });

  it("描述走本域统一 Markdown 渲染：**强调**渲染为 strong 且预览可见", async () => {
    renderDetail();
    await settled();
    const preview = screen.getByTestId("defect-detail-description-preview");
    expect(preview.textContent).toContain("回调 30s 未到");
    expect(preview.querySelector("strong")?.textContent).toBe("回调 30s 未到");
  });

  it("附件卡「关联已有文件」：打开拉文件库列表并出现选择器", async () => {
    renderDetail();
    await settled();
    fireEvent.click(screen.getByTestId("defect-attach-relate-open"));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/files?"))).toBe(true));
    await waitFor(() => expect(screen.getByText("选择文件库里的文件")).toBeTruthy());
    expect(document.querySelector(".ant-modal-title")?.textContent).toContain("关联已有文件");
    expect(screen.getByTestId("attachments")).toBeTruthy();
  });
});
