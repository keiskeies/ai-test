// 组织页（pages/orgs.tsx）的单测。jsdom 渲染（*.test.tsx → jsdom）。
//
// orgs.tsx 是一层薄页：登记页头元数据 + 把认证态折成 OrgTab 的 isSysAdmin。钉四件：
//   ① 页锚点 page-orgs 在场；
//   ② 标题「组织」与说明文案登记给 usePageMeta（2026-12-12 口径：PageHead 不再画大标题，
//      title/desc 进顶栏面包屑）——文案逐字，desc 是诚实口径的句子，改一个字就红；
//   ③ isSysAdmin 由 Boolean(user?.is_system_admin) 折算：系统管理员看到「新建组织」钮
//      （org-create），非系统管理员看不到；
//   ④ user 为 null（未登录/引导期）不炸，且传给 OrgTab 的 isSysAdmin 是**严格的 false**
//      （Boolean 归一，不是 undefined）——这是 orgs.tsx 这层页对 OrgTab 的契约：
//      OrgTab 的 prop 类型是 boolean，页面不许把 undefined 漏下去。
// 【不证明什么】OrgTab 内部的列表/成员/项目归属逻辑归 settings/OrgTab 自己的测试；
// 这里只钉 orgs.tsx 这层页面对 OrgTab 的接线口径。OrgTab 用 vi.importActual 包一层真组件，
// 既记录它收到的 isSysAdmin 实参，又不改它的真实渲染（按钮显隐仍是真 OrgTab 的行为）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ConfigProvider } from "antd";
import { MemoryRouter } from "react-router-dom";

// 记录 OrgTab 实收的 isSysAdmin 实参（用真组件包一层，不改渲染）。
const cap = vi.hoisted(() => ({ sysAdmin: [] as (boolean | undefined)[] }));
vi.mock("../settings/OrgTab", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../settings/OrgTab")>();
  const Real = actual.default;
  return {
    default: (props: { isSysAdmin: boolean }) => {
      cap.sysAdmin.push(props.isSysAdmin);
      return <Real {...props} />;
    },
  };
});

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import OrgsPage from "./orgs";
import { useAuth } from "../auth/store";
import type { UserOut } from "../auth/store";
import { usePageMeta, resetPageMeta } from "../layout/pageMeta";

const ORG = { id: "o1", name: "履约组", code: "LY", description: null, status: "normal",
  member_count: 3, project_count: 1, my_role: "ORG_MEMBER", my_perms: [], created_at: null };

function resp(json: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function user(isSysAdmin: boolean): UserOut {
  return { id: "u1", account: "zhangsan", name: "张三", email: null, is_system_admin: isSysAdmin, status: "active" };
}

/** 认证态一律驱动真 store（ProjectGate.test.tsx 同款），不 mock ../auth/store。 */
function signIn(u: UserOut | null): void {
  useAuth.setState({ user: u, project: null, ready: true, projectProbe: "idle" });
}

beforeEach(() => {
  cleanup();
  resetPageMeta();
  localStorage.clear();
  cap.sysAdmin.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/system/orgs/query")) return resp({ items: [ORG] });
    return resp({ items: [] });
  }) as unknown as typeof fetch;
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderPage() {
  return render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <MemoryRouter initialEntries={["/orgs"]}><OrgsPage /></MemoryRouter>,
    </ConfigProvider>,
  );
}

describe("orgs.tsx 页面锚点与页头元数据", () => {
  it("page-orgs 锚点在场", () => {
    signIn(user(false));
    renderPage();
    expect(screen.getByTestId("page-orgs")).not.toBeNull();
  });

  it("标题「组织」与说明文案登记给 usePageMeta（逐字）", async () => {
    signIn(user(false));
    renderPage();
    await Promise.resolve();
    const meta = usePageMeta.getState().meta;
    expect(meta?.title).toBe("组织");
    expect(meta?.desc).toBe("组织是平台级的分组与管理层：管成员与项目归属；项目数据的可见性仍由项目成员决定。");
  });
});

describe("isSysAdmin 折算（Boolean(user?.is_system_admin)）", () => {
  it("系统管理员 → 看到「新建组织」钮（org-create），OrgTab 实收 true", async () => {
    signIn(user(true));
    renderPage();
    const btn = await screen.findByTestId("org-create", {}, { timeout: 2000 });
    expect(btn).not.toBeNull();
    expect(cap.sysAdmin[cap.sysAdmin.length - 1]).toBe(true);
  });

  it("非系统管理员 → 不渲染「新建组织」钮，OrgTab 实收 false", async () => {
    signIn(user(false));
    renderPage();
    await screen.findByTestId("org-search", {}, { timeout: 2000 });
    expect(screen.queryByTestId("org-create")).toBeNull();
    expect(cap.sysAdmin[cap.sysAdmin.length - 1]).toBe(false);
  });

  it("user 为 null（引导期）不炸，OrgTab 实收严格 false（Boolean 归一，不是 undefined）", async () => {
    signIn(null);
    renderPage();
    expect(screen.getByTestId("page-orgs")).not.toBeNull();
    await screen.findByTestId("org-search", {}, { timeout: 2000 });
    expect(screen.queryByTestId("org-create")).toBeNull();
    // 关键：orgs.tsx 用 Boolean() 把 undefined 归一成 false 再交给 OrgTab。
    // 去掉 Boolean() 的话这里实收 undefined，toBe(false) 会红。
    expect(cap.sysAdmin[cap.sysAdmin.length - 1]).toBe(false);
  });
});