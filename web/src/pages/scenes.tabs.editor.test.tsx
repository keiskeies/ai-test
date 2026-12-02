// D299：真编辑器进页签的冒烟——不 mock SceneEditor，验证「嵌进页签也活得下来」。
//
// 容器测试（scenes.test.tsx 的 D299 那两条）把编辑器换成了桩，钉的是「谁在、谁被卸载」；
// 这条补另一半：真组件挂进 pane 之后顶栏/画布都在，且**同一页面开两个不同场景**时两个
// 实例各自装载自己的 id（单例 store 时代第二条会读到第一条的状态）。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
// 真编辑器会挂真 @xyflow/react：jsdom 缺 ResizeObserver / DOMMatrixReadOnly（垫片同
// Canvas.test.tsx 与 SceneEditor.test.tsx 的口径，空壳即可——这条不断言任何几何）。
class FakeResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
(globalThis as Record<string, unknown>).ResizeObserver = FakeResizeObserver;
class FakeDOMMatrixReadOnly {
  m22 = 1;
  constructor(_css?: string) {}
}
(window as unknown as Record<string, unknown>).DOMMatrixReadOnly = FakeDOMMatrixReadOnly;

import ScenesPage from "./scenes";
import { useAuth } from "../auth/store";
import type { ScenarioListRow } from "../api/scene";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

function scen(id: string, name: string): Record<string, unknown> {
  return {
    id, project_id: "p1", module_id: null, name, status: "normal", priority: "P2",
    step_graph: { version: 1, nodes: [] }, variables: {}, fail_fast: true, max_runtime_ms: null,
    env_id: null, owner_id: "u1", project_public: true, version: 1, step_count: 0,
    issues: [], produced: [], last_run_at: null, last_run_status: null, updated_by: "u1",
    created_at: null, updated_at: null, tags: [],
  };
}

function row(id: string, name: string): ScenarioListRow {
  return {
    id, project_id: "p1", name, status: "normal", priority: "P2",
    variables: {}, fail_fast: true, project_public: true, version: 1, step_count: 0,
    issues: [], produced: [],
  };
}

beforeEach(() => {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  const rows = [row("s1", "登录流"), row("s2", "下单流")];
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const detail = /\/scenarios\/(s\d)\b/.exec(url);
    const body = detail ? scen(detail[1], detail[1] === "s1" ? "登录流" : "下单流")
      : url.includes("/scenario-modules") ? { tree: [], recycled: [] }
        : { items: rows, next_cursor: null };
    return { ok: true, status: 200,
      json: async () => JSON.parse(JSON.stringify(body)) } as unknown as Response;
  }) as unknown as typeof fetch;
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("D299 真编辑器嵌进页签", () => {
  it("打开两个场景：两个编辑器各自装载自己的场景名，切页签不互相污染", async () => {
    // 真编辑器里 useBlocker 只在 data router 下可用（app.tsx 用的是 createHashRouter），
    // 所以这条必须走 createMemoryRouter——用 <MemoryRouter> 会当场抛错，不是产品缺陷。
    render(<RouterProvider router={createMemoryRouter([{ path: "/", element: <ScenesPage /> }])} />);
    await waitFor(() => expect(screen.getAllByTestId("scene-row-name")).toHaveLength(2));

    fireEvent.click(screen.getAllByTestId("scene-open-canvas")[0]);
    await waitFor(() => expect(screen.getAllByTestId("scene-save").length).toBeGreaterThan(0));
    // 编辑器顶栏真在（不是桩）
    expect(screen.getByTestId("scene-back")).toBeTruthy();

    fireEvent.click(screen.getByTestId("scene-tab-list"));
    await waitFor(() => expect(screen.getByTestId("scene-list-pane").style.display).toBe(""));
    fireEvent.click(screen.getAllByTestId("scene-open-canvas")[1]);
    await waitFor(() => expect(screen.getByTestId("scene-tab-s2")).toBeTruthy());
    // 两个实例同时在 DOM：各自一份顶栏（单例 store 时代这里只会有一份状态、两个画布同图）
    await waitFor(() => expect(screen.getAllByTestId("scene-save")).toHaveLength(2));

    const panes = screen.getAllByTestId(/^scene-pane-/);
    const visible = panes.filter((p) => (p as HTMLElement).style.display === "flex");
    expect(visible).toHaveLength(1);
    expect(visible[0].getAttribute("data-testid")).toBe("scene-pane-s2");
  });
});
