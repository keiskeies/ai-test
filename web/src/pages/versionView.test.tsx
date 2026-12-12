// D296 版本视图页三钉：
// ①默认落在最新版，且卡片数字取 live_count（在库），回收站差额另说一句；
// ②五类资产按后端给定顺序画，label 原样（接口用例没有独立列表页 → 不画「去查看」）；
// ③「去查看」带 ?version_id= 跳转（列表落地即已筛好，不是跳到裸列表）。
// fetch 全 mock 到 client 层；不跑后端。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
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

import VersionViewPage from "./versionView";
import { useAuth } from "../auth/store";
import type { ProjectVersion } from "../api/version";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const LATEST: ProjectVersion = {
  id: "v2", project_id: "p1", name: "v2.0.0", description: "本次迭代",
  status: "open", latest: true, publish_time: null, start_time: null, end_time: null,
  create_user: "u1", create_user_name: "张三", usage_count: 5,
  created_at: "2026-11-24T10:00:00+00:00", updated_at: "2026-11-24T10:00:00+00:00",
};
const OLD: ProjectVersion = {
  ...LATEST, id: "v1", name: "v1.0.0", description: null, latest: false, status: "closed",
  usage_count: 1,
};

type Call = { url: string; method: string };
let calls: Call[] = [];
// D-6 三腿用注入开关：listStatus/overviewStatus 非 200 时对应端点回该状态码。
let listStatus = 200;
let overviewStatus = 200;

function overviewFor(id: string) {
  const version = id === LATEST.id ? LATEST : OLD;
  return {
    version,
    assets: [
      // 功能用例：3 条在库、共 5 条（2 条在回收站）——两个口径都要能看见
      { key: "functional_case", label: "功能用例", count: 5, live_count: 3,
        route: "/functional/cases" },
      { key: "scenario", label: "场景", count: 2, live_count: 2, route: "/scene" },
      { key: "api_definition", label: "接口定义", count: 1, live_count: 1, route: "/api" },
      // 接口用例没有独立列表页 → route=null
      { key: "api_case", label: "接口用例", count: 4, live_count: 4, route: null },
      { key: "perf_case", label: "性能用例", count: 0, live_count: 0, route: "/performance-cases" },
    ],
    total: 12,
    live_total: 10,
  };
}

function mockBackend() {
  calls = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });
    const resp = (json: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    if (url.includes("/project-versions?") && method === "GET") {
      // resp 的签名是 (json, status)——参数顺序写反时状态码会被当 body、信封没了，
      // 403/500 全降级成「请求失败」，两条腿都分辨不出（这次就是它）。
      if (listStatus !== 200) return resp({ code: "boom", message: "版本服务未就绪" }, listStatus);
      return resp({ items: [LATEST, OLD], next_cursor: null, total: 2 });
    }
    const m = /\/project-versions\/([^/?]+)\/overview/.exec(url);
    if (m && method === "GET") {
      if (overviewStatus !== 200) return resp({ code: "boom", message: "概览服务未就绪" }, overviewStatus);
      return resp(overviewFor(decodeURIComponent(m[1])));
    }
    return resp({ items: [], next_cursor: null });
  }) as unknown as typeof fetch;
}

/** 落点探针：跳转后的完整 URL（含 query）才说明「带版本筛过去了」。 */
function Landing() {
  const loc = useLocation();
  return <div data-testid="landing">{loc.pathname + loc.search}</div>;
}

function renderPage() {
  return render(
    <ConfigProvider>
      <MemoryRouter initialEntries={["/version-view"]}>
        <Routes>
          <Route path="/version-view" element={<VersionViewPage />} />
          <Route path="/functional/cases" element={<Landing />} />
          <Route path="/scene" element={<Landing />} />
          <Route path="/api" element={<Landing />} />
          <Route path="/performance-cases" element={<Landing />} />
        </Routes>
      </MemoryRouter>
    </ConfigProvider>,
  );
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  listStatus = 200;
  overviewStatus = 200;
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  mockBackend();
});

describe("版本视图（D296）", () => {
  it("默认落在最新版；卡片画在库数并单独说明回收站差额", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("vv-asset-functional_case")).toBeTruthy());

    // 默认取 latest（v2.0.0），不是列表第一条的顺序碰巧
    expect(screen.getByTestId("vv-meta").textContent).toContain("v2.0.0");
    expect(screen.getByTestId("vv-latest")).toBeTruthy();

    // 正文数字是在库（3），回收站的 2 条另起一句——不能合并成一个 5 糊过去
    expect(screen.getByTestId("vv-asset-count-functional_case").textContent).toBe("3");
    expect(screen.getByTestId("vv-asset-total-functional_case").textContent).toContain("另在回收站 2 条");

    // 没有回收站差额的资产：直接说「共 N 条」
    expect(screen.getByTestId("vv-asset-total-scenario").textContent).toContain("共 2 条");
  });

  it("五类资产按后端顺序画；接口用例没有列表页 → 不画「去查看」", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("vv-assets")).toBeTruthy());
    const cards = Array.from(screen.getByTestId("vv-assets").children)
      .map((n) => n.textContent ?? "");
    expect(cards.length).toBe(5);
    // 顺序即后端 ASSET_META 的顺序（前端不重排）
    expect(cards[0]).toContain("功能用例");
    expect(cards[4]).toContain("性能用例");

    expect(screen.queryByTestId("vv-goto-api_case")).toBeNull();
    expect(screen.getByTestId("vv-asset-api_case").textContent).toContain("在接口定义详情里看");
  });

  it("「去查看」带 ?version_id= 跳到已筛好的列表", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("vv-goto-functional_case")).toBeTruthy());
    fireEvent.click(screen.getByTestId("vv-goto-functional_case"));
    await waitFor(() => expect(screen.getByTestId("landing")).toBeTruthy());
    expect(screen.getByTestId("landing").textContent).toBe("/functional/cases?version_id=v2");
  });

  it("换版本后重新取该版本的视图（不是把上一个版本的数留着）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("vv-meta").textContent).toContain("v2.0.0"));

    fireEvent.mouseDown(screen.getByTestId("vv-select").querySelector(".ant-select-selector")!);
    await waitFor(() => expect(
      document.querySelectorAll(
        ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option").length,
    ).toBe(2));
    const old = Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option"))
      .find((n) => (n.textContent ?? "").includes("v1.0.0"))!;
    fireEvent.click(old);

    await waitFor(() => expect(screen.getByTestId("vv-meta").textContent).toContain("v1.0.0"));
    expect(screen.getByTestId("vv-status").textContent).toBe("已关闭");
    // overview 请求确实带了新版本 id
    expect(calls.some((c) => c.url.includes("/project-versions/v1/overview"))).toBe(true);
  });
});

// ── D-6 权限门三腿（2026-12-12 计划）──────────────────────────────────────────
describe("版本视图 · D-6 权限门三腿", () => {
  it("缺 project:version:read：整页 locked，版本端点一条都不打", async () => {
    // my_perms 非空即压过 PROJECT_ADMIN 的角色兜底（patternsForProject 的优先级）——
    // 这正是「自定义角色只给了一部分位」的真实形状。
    useAuth.setState({
      user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
      project: { ...PROJECT, my_perms: ["project:read"] }, ready: true,
    });
    renderPage();
    const gate = await screen.findByTestId("vv-no-gate");
    expect(gate.textContent).toContain("缺少 project:version:read 权限");
    expect(screen.getByTestId("vv-no-gate-body").textContent).toContain("刷新不会改变结论");
    // 不演「加载失败」，也不摆那具读必然 403 的工作台。
    expect(gate.textContent).not.toContain("加载失败");
    expect(screen.queryByTestId("vv-workbench")).toBeNull();
    expect(calls.filter((c) => c.url.includes("/project-versions"))).toHaveLength(0);
  });

  it("进场后角色被改：清单 403 画 vv-denied（locked 句），不画 vv-error", async () => {
    listStatus = 403;
    renderPage();
    const denied = await screen.findByTestId("vv-denied");
    expect(denied.textContent).toContain("缺少 project:version:read 权限");
    expect(screen.getByTestId("vv-denied-body").textContent).toContain("刷新不会改变结论");
    // 两条句子互斥：error 那条道（含重试把手）整条不许出现。
    expect(screen.queryByTestId("vv-error")).toBeNull();
    expect(screen.queryByTestId("vv-error-retry")).toBeNull();
  });

  it("清单 500：vv-error + 重试把手，不许冒充 locked；点重试真再拉一次", async () => {
    listStatus = 500;
    renderPage();
    const err = await screen.findByTestId("vv-error");
    expect(err.textContent).toContain("版本服务未就绪");
    expect(screen.queryByTestId("vv-denied")).toBeNull();
    expect(screen.queryByTestId("vv-no-gate")).toBeNull();
    const before = calls.filter((c) => c.url.includes("/project-versions?")).length;
    fireEvent.click(screen.getByTestId("vv-error-retry"));
    await waitFor(() => expect(
      calls.filter((c) => c.url.includes("/project-versions?")).length,
    ).toBeGreaterThan(before));
  });
});
