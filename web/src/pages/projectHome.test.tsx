// 项目首页 C-5 门：「失败 TOP1」的标题与副行口径。
// 标题两侧（本页与 workbench.tsx）统一叫「失败 TOP1」，对象类型进副行，且类型只许
// 从载荷的 subject_type 经共用词表 shared/runVocab 翻译——本页不许写死「场景」二字：
// 后端今天只聚合 stype=="scenario" 的行（workbench/services.py:341），那是实现巧合，
// 不是载荷事实；载荷里根本没有 subject_type 字段（TopFailScenario，:72-75），
// 副行今天就该只说「失败 N 次」，等后端补了字段自动带出类型（未知码原样生码）。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import ProjectHomePage from "./projectHome";
import { useAuth } from "../auth/store";

const PROJECT = {
  id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"], archived: false,
  member_count: 3, created_by: "u1", created_by_name: "张三", deleted_at: null,
};

/** 一张最小的合法 WorkbenchStats：runs_7d=0 让趋势段走空态（不拉 echarts 懒块），
 *  top_fail 由用例覆写。fixture 对象名刻意不含「场景」二字——副行若被写死类型，
 *  断言「屏上不出现『场景』」才抓得住。 */
function statsWith(topFail: Record<string, unknown> | null) {
  return {
    window: { days: 7, since: "2026-12-05", until: "2026-12-12" },
    assets: { api_definition: 0, api_case: 0, scenario: 0, ui_case: 0, adb_case: 0 },
    runs_7d: 0, pass_rate: null,
    top_fail: topFail,
    daily: [],
    recent_runs: [], my_recent_edits: [], my_recent_edits_types: ["api_definition"],
  };
}

function mockBackend(stats: Record<string, unknown>, project: Record<string, unknown> = PROJECT): void {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const resp = (json: unknown) =>
      ({ ok: true, status: 200, json: async () => json }) as unknown as Response;
    if (url.startsWith("/api/v1/projects/p1/members")) return resp({ items: MEMBERS });
    if (url.startsWith("/api/v1/projects/p1")) return resp(project);
    if (url.startsWith("/api/v1/workbench-stats")) return resp(stats);
    if (url.startsWith("/api/v1/env-groups")) return resp({ items: [] });
    if (url.startsWith("/api/v1/public-scripts")) return resp({ items: [] });
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
}

function renderPage(): void {
  render(
    <MemoryRouter initialEntries={["/projects/p1/home"]}>
      <Routes>
        <Route path="/projects/:id/home" element={<ProjectHomePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

const MEMBERS = [
  { id: "m1", project_id: "p1", user_id: "u1", role_code: "PROJECT_ADMIN", account: "admin",
    name: "管理员", email: null },
  { id: "m2", project_id: "p1", user_id: "u2", role_code: "MEMBER", account: "tester",
    name: "测试员", email: null },
];

beforeEach(() => {
  cleanup();
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: null, ready: true,
  });
});

describe("C-5 失败 TOP1（标题统一 + 副行对象类型只认载荷）", () => {
  /** 等统计条落地并返回 TOP1 卡节点。 */
  async function topFailCard(): Promise<HTMLElement> {
    renderPage();
    return await waitFor(() => {
      const n = screen.getByTestId("ph-top-fail");
      expect(n.textContent).toContain("失败 TOP1");
      return n;
    });
  }

  it("标题是「失败 TOP1」（不带对象类型后缀）；载荷没有 subject_type → 副行只报次数，绝不写死「场景」", async () => {
    // 今天的后端载荷就是这样（TopFailScenario 三字段）：这一条钉的是
    // 「字段缺席时副行闭嘴」——把 "场景" 写死进 hint 的改法在这里红。
    mockBackend(statsWith({ subject_id: "x1", subject_name: "登录链路", fail_count: 3 }));
    const card = await topFailCard();
    // 卡标题逐字 = 共享口径（workbench.tsx 那半的「失败 TOP1 场景」是要被统一掉的对象）
    expect(card.querySelector(".tp-stat-label")!.textContent).toBe("失败 TOP1");
    expect(card.textContent).toContain("登录链路");
    expect(card.textContent).toContain("失败 3 次");
    expect(card.textContent).not.toContain("场景");
  });

  it("载荷带 subject_type=ui_case → 副行经共用词表画出「UI 用例」（不是本地第二张映射的产物）", async () => {
    // 后端补字段后的前向腿：翻译必须走 shared/runVocab（UI 用例是它的既有词条），
    // 若在本页私设第二张映射表而漏了这一码，这里画出的就不是「UI 用例」。
    mockBackend(statsWith({
      subject_id: "u1", subject_name: "登录链路", fail_count: 3, subject_type: "ui_case",
    }));
    const card = await topFailCard();
    expect(card.textContent).toContain("UI 用例 · 失败 3 次");
  });

  it("未知类型码原样生码（宁可生码，不可瞎翻译/不可藏掉）", async () => {
    mockBackend(statsWith({
      subject_id: "k1", subject_name: "下单链路", fail_count: 2, subject_type: "k6_perf",
    }));
    const card = await topFailCard();
    expect(card.textContent).toContain("k6_perf · 失败 2 次");
  });

  it("没有失败记录 → 副行说「窗口内没有失败记录」，不是空串也不是 0 次", async () => {
    mockBackend(statsWith(null));
    const card = await topFailCard();
    expect(card.textContent).toContain("窗口内没有失败记录");
    expect(card.textContent).not.toContain("失败 0 次");
  });
});

// D847：项目首页「项目信息」改成 MS 的左资料卡 + 右图标入口，补上创建时间。
describe("D847 项目首页项目信息版式", () => {
  it("左卡：名称/描述/管理员/创建人/项目成员/创建时间；管理员只认 PROJECT_ADMIN 成员", async () => {
    mockBackend(statsWith(null), { ...PROJECT, created_at: "2026-12-02T09:52:23Z" });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ph-summary")).toBeTruthy());
    const card = screen.getByTestId("ph-summary");
    expect(card.textContent).toContain("履约");
    await waitFor(() => expect(screen.getByTestId("ph-summary-admin").textContent).toBe("管理员"));
    expect(card.textContent).toContain("管理员：管理员");
    expect(card.textContent).not.toContain("测试员");
    expect(screen.getByTestId("ph-summary-creator").textContent).toBe("张三");
    expect(screen.getByTestId("ph-summary-members").textContent).toBe("3");
    // 创建时间走 fmtTime（Asia/Shanghai，带秒），UTC 09:52:23Z → 17:52:23
    expect(screen.getByTestId("ph-summary-created").textContent).toBe("2026-12-02 17:52:23");
  });
  it("老后端不带 created_at → 创建时间画「—」，不画假时间", async () => {
    mockBackend(statsWith(null));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ph-summary")).toBeTruthy());
    expect(screen.getByTestId("ph-summary-created").textContent).toBe("-");
  });
  it("右卡：七条入口齐全；项目成员→设置、项目环境→环境管理、文件管理→文件页、用户组→设置深链", async () => {
    mockBackend(statsWith(null));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ph-project-entries")).toBeTruthy());
    const entries = screen.getByTestId("ph-project-entries");
    for (const t of ["项目成员", "用户组与权限", "项目环境", "文件管理", "自定义代码片段", "操作日志", "应用管理"]) {
      expect(entries.textContent).toContain(t);
    }
    expect(screen.getByTestId("ph-entry-members")).toBeTruthy();
    expect(screen.getByTestId("ph-entry-envs")).toBeTruthy();
    expect(screen.getByTestId("ph-entry-files")).toBeTruthy();
    // 本仓没有对应页面的两条入口是禁用态（不画死链）
    expect((screen.getByTestId("ph-entry-snippets") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("ph-entry-apps") as HTMLButtonElement).disabled).toBe(true);
  });
});
