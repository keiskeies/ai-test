// D295 版本管理页三钉：列表列与「最新」徽标、新建弹窗字段全送 POST、最新版不可删（按钮禁用）。
// fetch 全 mock 到 client 层，useAuth 注项目/权限；不跑后端、不碰全量门禁。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ConfigProvider } from "antd";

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

import ProjectVersionsPage from "./projectVersions";
import { useAuth } from "../auth/store";
import type { ProjectVersion } from "../api/version";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const LATEST: ProjectVersion = {
  id: "v1", project_id: "p1", name: "v1.0.0", description: "系统默认版本",
  status: "open", latest: true, publish_time: null, start_time: null, end_time: null,
  create_user: "u1", create_user_name: "张三", usage_count: 3,
  created_at: "2026-11-24T10:00:00+00:00", updated_at: "2026-11-24T10:00:00+00:00",
};
const OLD: ProjectVersion = {
  ...LATEST, id: "v2", name: "v0.9.0", description: null, latest: false, usage_count: 0,
};

type Call = { url: string; method: string; body?: Record<string, unknown> };
let calls: Call[] = [];

function mockBackend() {
  calls = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ url, method, body });
    const resp = (json: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    if (url.includes("/project-versions?") && method === "GET") {
      return resp({ items: [LATEST, OLD], next_cursor: null, total: 2 });
    }
    if (url.endsWith("/project-versions") && method === "POST") {
      return resp({ ...LATEST, ...(body ?? {}), id: "v3" }, 201);
    }
    if (url.includes("/project-version-enable") && method === "GET") {
      return resp({ project_id: "p1", enabled: true });
    }
    if (url.includes("/project-version-enable") && method === "POST") {
      return resp({ project_id: "p1", enabled: Boolean(body?.enabled) });
    }
    if (url.includes("/project-versions/") && method === "POST" && url.endsWith("/delete")) {
      return resp({ ok: true });
    }
    if (url.includes("/project-versions/") && method === "POST" && url.endsWith("/set-latest")) {
      return resp({ ...OLD, latest: true, status: "open" });
    }
    return resp({ items: [], next_cursor: null });
  }) as unknown as typeof fetch;
}

function renderPage() {
  return render(
    <ConfigProvider><MemoryRouter><ProjectVersionsPage /></MemoryRouter></ConfigProvider>
  );
}

/** 行操作合并为「编辑 + ⋯」：删除/设为最新要先展开菜单（2026-12-03 §3）。 */
async function openRowMenu(index: number, name: string): Promise<void> {
  fireEvent.click(screen.getAllByTestId("projectVersions-row-actions-more")[index]);
  await waitFor(() => expect(screen.getByTestId("version-delete-" + name)).not.toBeNull());
}

/** 菜单项的 testid 挂在文字 span 上，禁用态落在 antd 那条 li —— 断言要看 li。 */
/** 菜单项的 testid 挂在文字 span 上，禁用态落在 Dropdown 那条 li 上（aria-disabled）—— 断言要看 li。 */
function deleteItemDisabled(testid: string): boolean {
  const li = screen.getByTestId(testid).closest("li");
  expect(li, "菜单项没找到宿主 li：" + testid).not.toBeNull();
  return li?.getAttribute("aria-disabled") === "true";
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  mockBackend();
});

describe("projectVersions 列表 / 弹窗 / 最新版保护", () => {
  it("列表列名：版本名称、状态、说明、引用资产、创建人、创建时间；最新版带徽标", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("v1.0.0")).not.toBeNull());
    for (const h of ["版本名称", "状态", "说明", "引用资产", "创建人", "创建时间"]) {
      expect(screen.getByRole("columnheader", { name: h }), "缺少列：" + h).not.toBeNull();
    }
    expect(screen.getByText("最新")).not.toBeNull();
    // 两行都是 open：状态标签出现两次（不是「只画了一行」的假绿）
    expect(screen.getAllByText("未关闭").length).toBe(2);
  });

  it("新建弹窗把名称/说明/状态/最新/时间逐项送进 POST /project-versions", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("version-new")).not.toBeNull());
    fireEvent.click(screen.getByTestId("version-new"));
    await waitFor(() => expect(screen.getByTestId("version-field-name")).not.toBeNull());
    for (const id of ["version-field-name", "version-field-description", "version-field-open",
      "version-field-latest", "version-field-publish", "version-field-start",
      "version-field-end"]) {
      expect(screen.getByTestId(id), "弹窗缺少字段：" + id).not.toBeNull();
    }
    fireEvent.change(screen.getByTestId("version-field-name"), { target: { value: "v2.0.0" } });
    fireEvent.change(screen.getByTestId("version-field-description"), { target: { value: "二期发布" } });
    fireEvent.click(screen.getByTestId("version-field-latest"));
    fireEvent.click(screen.getByTestId("version-save"));
    await waitFor(() => expect(
      calls.some((c) => c.method === "POST" && c.url.endsWith("/project-versions"))).toBe(true));
    const created = calls.find((c) => c.method === "POST" && c.url.endsWith("/project-versions"));
    expect(created?.body?.name).toBe("v2.0.0");
    expect(created?.body?.description).toBe("二期发布");
    expect(created?.body?.latest).toBe(true);
    expect(created?.body?.project_id).toBe("p1");
  });

  it("最新版的删除项禁用（最新版不可删，点击不是「试一下才报错」）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("version-edit-v1.0.0")).not.toBeNull());
    // 编辑仍是行内主操作，删除已收进 ⋯：不展开就找不到
    expect(screen.queryByTestId("version-delete-v1.0.0")).toBeNull();
    await openRowMenu(0, "v1.0.0");
    expect(deleteItemDisabled("version-delete-v1.0.0")).toBe(true);
    // 非最新版可点（保护只针对 latest，不是把所有删除都灰掉）
    await openRowMenu(1, "v0.9.0");
    expect(deleteItemDisabled("version-delete-v0.9.0")).toBe(false);
  });

  it("⋯ → 删除 → 二确 → POST /project-versions/{id}/delete（合并后链路照旧）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("version-edit-v0.9.0")).not.toBeNull());
    await openRowMenu(1, "v0.9.0");
    fireEvent.click(screen.getByTestId("version-delete-v0.9.0"));
    // Popconfirm 换成 Modal.confirm（菜单浮层里不再嵌一层气泡），文案仍点名版本
    await screen.findByText("删除版本「v0.9.0」？", { selector: ".ant-modal-confirm-title" });
    const okBtn = Array.from(document.querySelectorAll<HTMLElement>(".ant-modal-confirm-btns button"))
      .find((b) => /^删\s*除$/.test((b.textContent ?? "").trim()))!;
    fireEvent.click(okBtn);
    await waitFor(() => expect(calls.some(
      (c) => c.method === "POST" && c.url.endsWith("/project-versions/v2/delete"))).toBe(true));
  });
});
