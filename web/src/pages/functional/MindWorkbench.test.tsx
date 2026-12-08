// 1.5 脑图工作视图（B2）的组件测试。手法与 adbCases.test.tsx / CaseMindmap.test.tsx 同款：
// fetch 桩到 client 的 fetch 层、useAuth.setState 注项目/权限、matchMedia 补 jsdom 缺口。
// 钉的契约：
// ① 取数走 /functional-mind/tree（服务端单一真相）；total_nodes 与树里数出来严格相等
//    （mindNodeCount 只做对账，不做渲染口径）；
// ② 点用例叶跳详情页路由 /functional/cases/{id}；
// ③ badge「编步骤」按 functional:case:update 出现；保存走既有 PATCH，两列全空的行不进请求体；
// ④ 无读权限 = locked 空态且一次请求都不发（不是先 403 再画错误）；
// ⑤ 取数失败是 error 空态（诚实口径句），重试按钮能再拉一次；
// ⑥ > 500 节点先降级（深层叶不在 DOM）+ 横幅报总数，「展开全部」才画出来；
// ⑦ 空项目是 first 空态，不是空白。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ConfigProvider } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import MindWorkbench from "./MindWorkbench";
import { mindNodeCount } from "./mindLayout";
import { useAuth } from "../../auth/store";
import { resetProjectApps } from "../../shared/projectApps";

/** 与 /functional-mind/tree 响应逐字段同形（后端 mind_schemas.MindWorkbenchOut）。 */
function treeBody(over: Record<string, unknown> = {}) {
  return {
    project_id: "p1", module_id: null,
    nodes: [{
      id: "m1", kind: "module", name: "登录", parent_id: null, sort: 0, case_count: 1,
      cases: [{ id: "c1", num: 100001, name: "登录成功", priority: "P1",
        steps: [{ desc: "打开", expected: "可见" }], step_count: 1 }],
      children: [],
    }],
    unfiled_cases: [{ id: "c2", num: 100002, name: "散用例", priority: "P2", steps: [], step_count: 0 }],
    module_count: 1, total_cases: 2,
    // 画面口径：1 模块 + 1 模块叶 + 1 未归类合成组 + 1 组内叶
    total_nodes: 4, ...over,
  };
}

/** >500 节点的深树：root(1叶) → 中层(1叶) → 深层(496叶) = 3 模块 + 498 叶 = 501 节点。 */
function bigTreeBody() {
  const deep = {
    id: "m3", kind: "module", name: "深层", parent_id: "m2", sort: 0, case_count: 496,
    cases: Array.from({ length: 496 }, (_, i) => ({
      id: "d" + i, num: 200000 + i, name: "深用例" + i, priority: "P3", steps: [], step_count: 0,
    })),
    children: [],
  };
  return treeBody({
    nodes: [{
      id: "m1", kind: "module", name: "根层", parent_id: null, sort: 0, case_count: 1,
      cases: [{ id: "cr", num: 1, name: "根层叶", priority: "P1", steps: [], step_count: 0 }],
      children: [{
        id: "m2", kind: "module", name: "中层", parent_id: "m1", sort: 0, case_count: 1,
        cases: [{ id: "cm", num: 2, name: "中层叶", priority: "P1", steps: [], step_count: 0 }],
        children: [deep],
      }],
    }],
    unfiled_cases: [], module_count: 3, total_cases: 498, total_nodes: 501,
  });
}

const deepResp = (json: unknown, status = 200) =>
  ({ ok: status < 400, status,
    json: async () => JSON.parse(JSON.stringify(json)) as unknown }) as unknown as Response;

let treeReqs: string[] = [];
let patches: { url: string; body: Record<string, unknown> }[] = [];

function mockBackend(body: unknown, opts: { fail?: boolean } = {}) {
  treeReqs = [];
  patches = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET" && url.includes("/functional-mind/tree")) {
      treeReqs.push(url);
      if (opts.fail) return deepResp({ code: "db_error", message: "库挂了", details: null }, 500);
      return deepResp(body);
    }
    if (method === "PATCH" && url.includes("/functional-cases/")) {
      patches.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      return deepResp({ ok: true });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

function renderWb(over: { moduleId?: string; onCaseSaved?: (id: string) => void } = {}) {
  return render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="/" element={
            <MindWorkbench projectId="p1" moduleId={over.moduleId} onCaseSaved={over.onCaseSaved} />
          } />
          <Route path="/functional/cases/:id" element={<div>详情屏</div>} />
        </Routes>
      </MemoryRouter>
    </ConfigProvider>,
  );
}

beforeEach(() => {
  cleanup();
  resetProjectApps(); // minder.enable 走「读不到 = 全开」回落，不必再桩开关接口
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: { id: "p1", name: "履约", description: null, status: "normal",
      my_role: "PROJECT_ADMIN", my_perms: ["*"] } as never,
    ready: true,
  });
});

describe("脑图工作视图", () => {
  it("渲染模块/用例叶/未分类组；服务端计数与树里数出来一致", async () => {
    mockBackend(treeBody());
    renderWb();
    await waitFor(() => expect(screen.getByTestId("minder-case-c1")).toBeTruthy());
    expect(screen.getByTestId("mind-workbench")).toBeTruthy();
    expect(screen.getByTestId("minder-module-m1").textContent).toContain("登录");
    // minder-unfiled 是合成组的组头（「未分类用例」+ 计数 Tag）；组内用例叶另有 testid
    expect(screen.getByTestId("minder-unfiled").textContent).toContain("未分类用例");
    expect(screen.getByTestId("minder-case-c2").textContent).toContain("散用例");
    expect(screen.getByTestId("minder-total").textContent).toContain("共 2 条用例");
    expect(treeReqs).toHaveLength(1);
    expect(treeReqs[0]).toContain("project_id=p1");
    expect(treeReqs[0]).not.toContain("module_id");
    // 单一真相对账：响应体里服务端给的 total_nodes 必须等于「树里画得出的节点数」
    expect(mindNodeCount(treeBody() as never)).toBe(4);
  });

  it("moduleId 透传到查询串", async () => {
    mockBackend(treeBody({ module_id: "m2" }));
    renderWb({ moduleId: "m2" });
    await waitFor(() => expect(screen.getByTestId("minder-case-c1")).toBeTruthy());
    expect(treeReqs[0]).toContain("module_id=m2");
  });

  it("点用例叶跳详情页路由", async () => {
    mockBackend(treeBody());
    renderWb();
    await waitFor(() => expect(screen.getByTestId("minder-case-c1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("minder-case-c1"));
    await waitFor(() => expect(screen.getByText("详情屏")).toBeTruthy());
  });

  it("只读成员：树照画，但「编步骤」入口整块不在 DOM", async () => {
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal",
      my_role: "READONLY", my_perms: ["*:read", "-system:*"] } as never });
    mockBackend(treeBody());
    renderWb();
    await waitFor(() => expect(screen.getByTestId("minder-case-c1")).toBeTruthy());
    expect(screen.queryByTestId("mind-edit-c1")).toBeNull();
  });

  it("编步骤抽屉：回填既有步骤，保存走既有 PATCH，空行不进请求体", async () => {
    const saved = vi.fn();
    mockBackend(treeBody());
    renderWb({ onCaseSaved: saved });
    await waitFor(() => expect(screen.getByTestId("mind-edit-c1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("mind-edit-c1"));
    // badge 的 stopPropagation：开抽屉不能顺带跳详情
    const desc = await screen.findByLabelText("步骤1描述");
    expect((desc as HTMLInputElement).value).toBe("打开");
    fireEvent.change(desc, { target: { value: " 打开改 " } });
    fireEvent.click(screen.getByTestId("step-add")); // 加一行两列全空的
    fireEvent.click(screen.getByTestId("step-save"));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0].url).toContain("/functional-cases/c1");
    expect(patches[0].body).toEqual({
      project_id: "p1",
      steps: [{ desc: "打开改", expected: "可见" }], // trim + 空行丢弃
      steps_set: true,
    });
    await waitFor(() => expect(saved).toHaveBeenCalledWith("c1"));
    // 保存后重拉（不本地臆造新树）
    expect(treeReqs).toHaveLength(2);
  });

  it("无读权限：locked 空态，一次请求都不发", async () => {
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal",
      my_role: "GUEST", my_perms: [] } as never });
    mockBackend(treeBody());
    renderWb();
    await waitFor(() => expect(screen.getByTestId("mind-locked")).toBeTruthy());
    expect(treeReqs).toHaveLength(0);
  });

  it("取数失败：error 空态带诚实口径句，重试按钮再拉一次", async () => {
    mockBackend(treeBody(), { fail: true });
    renderWb();
    await waitFor(() => expect(screen.getByTestId("mind-load-error")).toBeTruthy());
    const box = screen.getByTestId("mind-load-error");
    expect(box.textContent).toContain("库挂了");
    expect(box.textContent).toContain("空着不等于项目里没有用例");
    fireEvent.click(within(box).getByRole("button", { name: /重新加载/ }));
    await waitFor(() => expect(treeReqs).toHaveLength(2));
  });

  it("空项目是 first 空态而不是空白", async () => {
    mockBackend(treeBody({ nodes: [], unfiled_cases: [], module_count: 0, total_cases: 0, total_nodes: 0 }));
    renderWb();
    await waitFor(() => expect(screen.getByTestId("mind-empty")).toBeTruthy());
    expect(screen.getByTestId("mind-empty").textContent).toContain("还没有模块或用例");
  });

  it(">500 节点：默认只画前 2 层 + 横幅报总数，展开全部才画深层叶", async () => {
    mockBackend(bigTreeBody());
    renderWb();
    await waitFor(() => expect(screen.getByTestId("minder-case-cr")).toBeTruthy());
    const banner = screen.getByTestId("mind-degraded");
    expect(banner.textContent).toContain("共 501 个节点");
    expect(banner.textContent).toContain("已折叠低层");
    // 前 2 层：根层/中层的叶在，深层整棵不在
    expect(screen.getByTestId("minder-case-cm")).toBeTruthy();
    expect(screen.queryByTestId("minder-case-d0")).toBeNull();
    // 对账口径自身也要对得上深树（否则降级阈值就是空中楼阁）
    expect(mindNodeCount(bigTreeBody() as never)).toBe(501);
    fireEvent.click(screen.getByTestId("mind-expand"));
    await waitFor(() => expect(screen.getByTestId("minder-case-d0")).toBeTruthy());
    expect(screen.getByTestId("mind-expand").textContent).toContain("收回低层");
  });
});
