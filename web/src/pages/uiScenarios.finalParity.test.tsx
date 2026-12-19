// UI 场景最后收尾（0141）：计划关联 / 引用检查 / 批量回收防护 / 附件（上传·关联已有·移除）。
// 每个断言都从真实 fetch 层看 URL/body，组件行为与后端契约同口径。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Modal } from "antd";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import UiScenariosPage from "./uiScenarios";
import { useAuth } from "../auth/store";
import type { UiScenarioRow } from "../api/uiScenario";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const READONLY_PROJECT = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };
const ONE_STEP = [{ id: "u1", type: "open", input: "https://example.com" }];

function scenarioRow(id: string, over: Partial<UiScenarioRow> = {}): UiScenarioRow {
  return { id, project_id: "p1", module_id: null, name: "登录场景" + id, priority: "P2",
    enabled: true, steps: ONE_STEP, variables: null, environment_json: null, env_id: null,
    owner_id: null, project_public: true, status: "normal", step_count: 1, version: 1,
    last_run_at: null, last_run_status: null, updated_by: null, updated_by_name: null,
    created_at: null, updated_at: null, issues: [], ...over };
}

const FILE_BLOB = { id: "b1", sha256: "x".repeat(64), size: 1024, mime: "text/plain",
  original_name: "登录脚本.txt", created_at: null };
const ATT = { id: "l1", target_type: "ui_scenario", target_id: "sc1", role: "attachment",
  display_name: "登录脚本.txt", blob: FILE_BLOB, created_by: "u1", created_by_name: "张三",
  created_at: "2026-12-20T10:00:00Z" };

let posts: { url: string; body: Record<string, unknown> }[] = [];
let gets: string[] = [];
let attItems: unknown[] = [];

const deepResp = (json: unknown, status = 200) =>
  ({ ok: status < 400, status,
    json: async () => JSON.parse(JSON.stringify(json)) as unknown }) as unknown as Response;

function mockBackend(rows: UiScenarioRow[]): void {
  posts = []; gets = []; attItems = [ATT];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {};
    if (method === "GET") gets.push(url);
    if (url.startsWith("/api/v1/ui-scenarios?") && method === "GET") {
      return deepResp({ items: rows, recycled: [] });
    }
    if (url.startsWith("/api/v1/ui-modules?") && method === "GET") {
      return deepResp({ tree: [], recycled: [] });
    }
    if (url.startsWith("/api/v1/ui-elements?") && method === "GET") {
      return deepResp({ items: [], total: 0, next_cursor: null });
    }
    if (url.startsWith("/api/v1/envs?") && method === "GET") {
      return deepResp({ items: [], total: 0, next_cursor: null });
    }
    if (url.includes("/members") && method === "GET") {
      return deepResp({ items: [], total: 0, next_cursor: null });
    }
    if (url.startsWith("/api/v1/plans?") && method === "GET") {
      return deepResp({ items: [{ id: "pl1", project_id: "p1", name: "回归计划", description: null,
        archived: false, created_by: null, updated_by: null, created_at: null, updated_at: null }],
        total: 1, next_cursor: null });
    }
    if (method === "POST" && url === "/api/v1/plans/pl1/case-links/batch-create") {
      posts.push({ url, body });
      return deepResp({ created: 1, skipped: [] });
    }
    if (method === "POST" && url === "/api/v1/plan-case-refs") {
      posts.push({ url, body });
      return deepResp({ groups: [{ subject_id: "sc1", count: 1,
        plans: [{ plan_id: "pl1", plan_name: "回归计划" }] }], details_hidden: false });
    }
    if (url.startsWith("/api/v1/attachments?") && method === "GET") {
      return deepResp({ items: attItems });
    }
    if (url.endsWith("/attachments") && method === "POST") {
      posts.push({ url, body });
      return deepResp({ created: 1, skipped: 0 }, 201);
    }
    if (/\/attachments\/l1\/delete$/.test(url) && method === "POST") {
      posts.push({ url, body });
      return deepResp({ ok: true });
    }
    if (url.includes("/files/blobs") && method === "POST") {
      posts.push({ url, body });
      return deepResp({ blob: FILE_BLOB });
    }
    if (url.startsWith("/api/v1/files?") && method === "GET") {
      return deepResp({ items: [{ id: "f1", project_id: "p1", folder_id: null, name: "登录脚本.txt",
        description: null, tags: [], version: 1, is_latest: true, recycled: false,
        blob: FILE_BLOB, created_by: null, created_by_name: null, created_at: null,
        updated_at: null }], total: 1 });
    }
    if (method === "POST" && url === "/api/v1/ui-scenarios/batch-delete") {
      posts.push({ url, body });
      return deepResp({ ok: true });
    }
    if (method === "POST" && url.startsWith("/api/v1/ui-scenarios/")) {
      posts.push({ url, body });
      return deepResp({ ok: true });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

function renderPage() {
  return render(<MemoryRouter><UiScenariosPage /></MemoryRouter>);
}

async function openRowMenu(index: number, expectId: string): Promise<void> {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (screen.queryByTestId(expectId)) return;
    const more = screen.queryAllByTestId("ui-scenario-row-actions-more");
    if (more.length > index) fireEvent.click(more[index] as HTMLElement);
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("第 " + index + " 行菜单里没出现 " + expectId);
}

beforeEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root, .ant-dropdown, .ant-message, .ant-select-dropdown")
    .forEach((n) => n.remove());
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});
afterEach(() => {
  cleanup();
  Modal.destroyAll();
});

describe("UI 场景加入计划 / 查看引用 / 批量回收", () => {
  it("行菜单「加入计划」走通用 PlanPickerModal：POST batch-create 带 subject_type=ui_scenario", async () => {
    mockBackend([scenarioRow("sc1")]);
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    await openRowMenu(0, "ui-scenario-row-plan-sc1");
    fireEvent.click(screen.getByTestId("ui-scenario-row-plan-sc1"));
    await screen.findByTestId("ui-scenario-plan-pick-plan-name-pl1");
    fireEvent.click(screen.getByTestId("ui-scenario-plan-pick-plan-name-pl1"));
    fireEvent.click(screen.getByTestId("ui-scenario-plan-pick-submit"));
    await waitFor(() => expect(posts.some((p) =>
      p.url === "/api/v1/plans/pl1/case-links/batch-create")).toBe(true));
    const p = posts.find((x) => x.url === "/api/v1/plans/pl1/case-links/batch-create")!;
    expect(p.body).toMatchObject({ project_id: "p1", plan_id: "pl1",
      subject_type: "ui_scenario", subject_ids: ["sc1"] });
  });

  it("批量菜单「加入计划」也真实提交所选场景", async () => {
    mockBackend([scenarioRow("sc1"), scenarioRow("sc2")]);
    renderPage();
    await screen.findAllByTestId("ui-scenario-row-name");
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(
      ".ant-table-tbody tr.ant-table-row input[type=\"checkbox\"]"));
    fireEvent.click(boxes[0] as HTMLElement);
    await waitFor(() => expect(screen.getAllByTestId("batch-menu-trigger").length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByTestId("batch-menu-trigger")[0] as HTMLElement);
    fireEvent.click(await screen.findByTestId("ui-scenario-batch-plan"));
    await screen.findByTestId("ui-scenario-plan-pick-plan-name-pl1");
    fireEvent.click(screen.getByTestId("ui-scenario-plan-pick-plan-name-pl1"));
    fireEvent.click(screen.getByTestId("ui-scenario-plan-pick-submit"));
    await waitFor(() => expect(posts.some((p) =>
      p.url === "/api/v1/plans/pl1/case-links/batch-create"
      && (p.body.subject_ids as string[]).length === 1)).toBe(true));
  });

  it("查看引用：对 ui_scenario 发 POST /plan-case-refs（只计划轴），抽屉显示引用计划", async () => {
    mockBackend([scenarioRow("sc1")]);
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    await openRowMenu(0, "ui-scenario-row-refs");
    fireEvent.click(screen.getByTestId("ui-scenario-row-refs"));
    await waitFor(() => expect(posts.some((p) =>
      p.url === "/api/v1/plan-case-refs")).toBe(true));
    const p = posts.find((x) => x.url === "/api/v1/plan-case-refs")!;
    expect(p.body).toEqual({ project_id: "p1", subject_type: "ui_scenario", subject_ids: ["sc1"] });
    await waitFor(() => expect(document.body.textContent).toContain("回归计划"));
  });

  it("批量放入回收站走 /ui-scenarios/batch-delete（全有或全无），不再逐条 delete", async () => {
    mockBackend([scenarioRow("sc1"), scenarioRow("sc2")]);
    renderPage();
    await screen.findAllByTestId("ui-scenario-row-name");
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(
      ".ant-table-tbody tr.ant-table-row input[type=\"checkbox\"]"));
    fireEvent.click(boxes[0] as HTMLElement);
    await waitFor(() => expect(screen.getAllByTestId("batch-menu-trigger").length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByTestId("batch-menu-trigger")[0] as HTMLElement);
    fireEvent.click(await screen.findByTestId("ui-scenario-batch-recycle"));
    fireEvent.click(await screen.findByText("放入回收站"));
    await waitFor(() => expect(posts.some((p) =>
      p.url === "/api/v1/ui-scenarios/batch-delete")).toBe(true));
    const p = posts.find((x) => x.url === "/api/v1/ui-scenarios/batch-delete")!;
    expect(p.body).toEqual({ project_id: "p1", scenario_ids: ["sc1"] });
    expect(posts.some((x) => x.url.endsWith("/sc1/delete"))).toBe(false);
  });

  it("无 testplan:link:create：行/批量「加入计划」入口都不渲染", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend([scenarioRow("sc1")]);
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    await openRowMenu(0, "ui-scenario-row-refs");
    expect(screen.queryByTestId("ui-scenario-row-plan-sc1")).toBeNull();
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(
      ".ant-table-tbody tr.ant-table-row input[type=\"checkbox\"]"));
    fireEvent.click(boxes[0] as HTMLElement);
    await waitFor(() => expect(screen.getAllByTestId("batch-menu-trigger").length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByTestId("batch-menu-trigger")[0] as HTMLElement);
    await screen.findByTestId("ui-scenario-batch-bar");
    expect(screen.queryByTestId("ui-scenario-batch-plan")).toBeNull();
  });
});

describe("UI 场景附件", () => {
  it("附件入口按 target_type=ui_scenario 拉列表；上传走 blob→link；移除走 unlink", async () => {
    mockBackend([scenarioRow("sc1")]);
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    await openRowMenu(0, "ui-scenario-row-attachments-sc1");
    fireEvent.click(screen.getByTestId("ui-scenario-row-attachments-sc1"));
    await screen.findByTestId("ui-scenario-attachments-modal");
    await waitFor(() => expect(gets.some((u) =>
      u.includes("/attachments?") && u.includes("target_type=ui_scenario")
      && u.includes("target_id=sc1"))).toBe(true));
    await screen.findByText("登录脚本.txt");

    const input = screen.getByTestId("attachment-input");
    fireEvent.change(input, { target: { files: [new File(["hello"], "登录脚本.txt", { type: "text/plain" })] } });
    await waitFor(() => expect(posts.some((p) => p.url.endsWith("/files/blobs"))).toBe(true));
    await waitFor(() => expect(posts.some((p) => p.url.endsWith("/attachments")
      && p.body.target_type === "ui_scenario" && p.body.target_id === "sc1"
      && Array.isArray(p.body.blob_ids))).toBe(true));

    fireEvent.click(await screen.findByTestId("attachment-delete"));
    await waitFor(() => expect(posts.some((p) => /\/attachments\/l1\/delete$/.test(p.url))).toBe(true));
  });

  it("关联已有文件：列文件库现有文件 → linkAttachments 带 blob_ids 挂到 ui_scenario", async () => {
    mockBackend([scenarioRow("sc1")]);
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    await openRowMenu(0, "ui-scenario-row-attachments-sc1");
    fireEvent.click(screen.getByTestId("ui-scenario-row-attachments-sc1"));
    await screen.findByTestId("ui-scenario-relate-btn");
    fireEvent.click(screen.getByTestId("ui-scenario-relate-btn"));
    const sel = await screen.findByTestId("ui-scenario-relate-select");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
    const opt = await waitFor(() => {
      const found = Array.from(document.querySelectorAll(
        ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content"))
        .find((n) => (n.textContent ?? "").includes("登录脚本.txt"));
      if (!found) throw new Error("关联文件下拉里没有文件库条目");
      return found;
    });
    fireEvent.click(opt);
    fireEvent.click(screen.getByTestId("ui-scenario-relate-ok"));
    await waitFor(() => expect(posts.some((p) => p.url.endsWith("/attachments")
      && p.body.target_type === "ui_scenario" && p.body.target_id === "sc1"
      && (p.body.blob_ids as string[])[0] === "b1")).toBe(true));
  });

  it("只读成员能看附件但不能上传/关联/移除（无权限不渲染）", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend([scenarioRow("sc1")]);
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    await openRowMenu(0, "ui-scenario-row-attachments-sc1");
    fireEvent.click(screen.getByTestId("ui-scenario-row-attachments-sc1"));
    await screen.findByText("登录脚本.txt");
    expect(screen.queryByTestId("attachment-upload")).toBeNull();
    expect(screen.queryByTestId("attachment-delete")).toBeNull();
    expect(screen.queryByTestId("ui-scenario-relate-btn")).toBeNull();
  });
});
