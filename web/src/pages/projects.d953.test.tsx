// D953：/projects 窄档收列（D931 1024–1200 恒 rail 后的 tableOver 修回归）。
// D1421 加了「创建时间 / 更新时间」并按 MS 改表头（成员/我的角色/状态进列设置默认收起）后重排：
// ≤1439（useNarrowColumns）收「描述 + 成员」；≤1200（useNarrowLayout）再收「创建人 + 更新时间」。
// 只钉列集裁决（jsdom 不排版，像素在真浏览器里量：web/.tmp/r3wp-d953-measure.mjs）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

let narrowColsMatches = false;
let narrowLayoutMatches = false;
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: q === "(max-width: 1439px)" ? narrowColsMatches
      : q === "(max-width: 1200px)" ? narrowLayoutMatches : false,
    media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ProjectsPage from "./projects";
import { useAuth } from "../auth/store";

const ACTIVE = {
  id: "p1", name: "履约回归", description: "主链路回归", status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"], archived: false,
  member_count: 5, created_by: "u1", created_by_name: "张三", deleted_at: null,
};

beforeEach(() => {
  cleanup();
  narrowColsMatches = false; narrowLayoutMatches = false;
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: true, status: "active" },
    project: { id: "p1", name: "履约回归", description: null, status: "normal", my_role: "PROJECT_ADMIN", my_perms: ["*"] },
    ready: true,
  });
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const ok = (json: unknown) => ({ ok: true, status: 200, json: async () => json }) as unknown as Response;
    if (url.includes("/projects?")) return ok({ items: [ACTIVE], next_cursor: null });
    return ok({});
  }) as unknown as typeof fetch;
});
afterEach(cleanup);

function ths(): string[] {
  const head = document.querySelector(".ant-table-thead");
  expect(head).not.toBeNull();
  return [...(head as Element).querySelectorAll("th")].map((n) => (n.textContent ?? "").trim());
}

async function renderSettled(): Promise<void> {
  render(<MemoryRouter><ProjectsPage /></MemoryRouter>);
  await screen.findByTestId("proj-home-p1");
}

describe("D953 /projects 窄档收列：定宽 788 → 562（≤1439）→ 322（≤1200）", () => {
  it("宽档（两开关全 false）：桌面 7 数据列 + 勾选列都在场（我的角色/状态默认收起不进表头）", async () => {
    await renderSettled();
    const t = ths();
    expect(t).toEqual(["", "名称", "描述", "成员", "创建人", "创建时间", "更新时间", "操作"]);
    expect(t).not.toContain("我的角色");
    expect(t).not.toContain("状态");
  });

  it("≤1439：只收「描述、成员」，名称/创建人/创建时间/更新时间/操作与行锚点不动", async () => {
    narrowColsMatches = true;
    await renderSettled();
    const t = ths();
    expect(t).toEqual(["", "名称", "创建人", "创建时间", "更新时间", "操作"]);
    expect(t).not.toContain("描述");
    expect(t).not.toContain("成员");
    expect(screen.getByTestId("proj-home-p1")).not.toBeNull();
    expect(screen.getByTestId("proj-ops-p1-more")).not.toBeNull();
  });

  it("≤1200：再收「创建人、更新时间」；名称/创建时间/操作与行锚点仍在", async () => {
    narrowColsMatches = true; narrowLayoutMatches = true;
    await renderSettled();
    const t = ths();
    expect(t).toEqual(["", "名称", "创建时间", "操作"]);
    expect(t).not.toContain("描述");
    expect(t).not.toContain("创建人");
    expect(t).not.toContain("更新时间");
    expect(screen.getByTestId("proj-home-p1")).not.toBeNull();
    expect(screen.getByTestId("proj-ops-p1-more")).not.toBeNull();
  });
});
