// 项目列表页（G10）组件测试：fetch 全 mock，钉的是「诚实口径 + 门禁显隐 + 逐字确认」：
// ① keyset 无 total → 页脚画「已取到 N 条」，**永远不出现**「共 N 条」；
// ② keyword/只看已归档是本地筛，筛空时的 filtered 空态带「清除筛选」把手；
// ③ 归档走 PATCH {archived:true}；MEMBER（my_perms 带 -*:delete）看不见「移入回收站」；
// ④ 移入回收站要逐字输入项目名才可提交（后端 confirm_name 全等，前端把 409 提前）；
// ⑤ 回收站抽屉是页码分页（有真实 total），恢复走 POST restore、彻底删除再走逐字确认。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { ConfigProvider } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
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
  created_at: "2026-12-02T09:52:23Z", updated_at: "2026-12-05T09:52:23Z",
};
const ARCHIVED = {
  id: "p2", name: "旧数据迁移", description: null, status: "normal",
  my_role: "MEMBER", my_perms: ["*", "-*:delete", "-*:manage", "-system:*", "-agent:full:*"],
  archived: true, member_count: 2, created_by: "u2", created_by_name: "李四", deleted_at: null,
};
const RECYCLED = {
  id: "p3", name: "试运行的项目", description: null, deleted_at: "2026-12-01T08:00:00",
  deleted_by: "u1", deleted_by_name: "张三", my_role: "PROJECT_ADMIN",
};

function setUser(isSysAdmin: boolean) {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: isSysAdmin, status: "active" },
    project: { id: "p1", name: "履约回归", description: null, status: "normal", my_role: "PROJECT_ADMIN", my_perms: ["*"] },
    ready: true,
  });
}

interface Call { url: string; method: string; body: string | null }

/** D269 组织下拉的测试行（只取弹窗要用的字段，与后端 OrgItem 出参同形）。 */
const ORG_A = { id: "org1", name: "履约事业部", code: "LY", description: null, status: "normal",
  member_count: 3, project_count: 1, my_role: "ORG_ADMIN", my_perms: [], created_at: null };

/** fetch 全 mock。注意 /projects? 带问号才认列表——详情 GET /projects/p1 走兜底分支。 */
function mockBackend(opts: { failProjects?: boolean; failOrgs?: boolean; orgs?: unknown[] } = {}) {
  const calls: Call[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = (init?.body as string) ?? null;
    calls.push({ url, method, body });
    if (url.includes("/projects?")) {
      if (opts.failProjects) return { ok: false, status: 500, json: async () => ({ code: "boom", message: "炸了" }) } as unknown as Response;
      return { ok: true, status: 200, json: async () => ({ items: [ACTIVE, ARCHIVED], next_cursor: null }) } as unknown as Response;
    }
    if (url.includes("/project-recycle")) {
      return { ok: true, status: 200, json: async () => ({ items: [RECYCLED], next_cursor: null, total: 1 }) } as unknown as Response;
    }
    if (url.includes("/system/orgs/query")) {
      if (opts.failOrgs) return { ok: false, status: 500, json: async () => ({ code: "boom", message: "炸了" }) } as unknown as Response;
      return { ok: true, status: 200, json: async () => ({ items: opts.orgs ?? [ORG_A] }) } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response;
  }) as unknown as typeof fetch;
  return calls;
}

const findCall = (calls: Call[], method: string, frag: string) =>
  calls.find((c) => c.method === method && c.url.includes(frag));

beforeEach(() => { cleanup(); localStorage.clear(); setUser(true); mockBackend(); });

describe("项目列表页", () => {
  it("keyset 列表：画「已取到 N 条」，绝不出现「共 N 条」", async () => {
    const calls = mockBackend();
    render(<MemoryRouter><ProjectsPage /></MemoryRouter>);
    expect(await screen.findByTestId("proj-home-p1")).not.toBeNull();
    // size=200 = 后端 paginate 硬上限（api/projects.ts 注释）
    expect(calls.some((c) => c.url.includes("/projects?size=200"))).toBe(true);
    const footer = await screen.findByTestId("projects-footer");
    expect(footer.textContent).toContain("已取到 2 条");
    expect(footer.textContent).not.toMatch(/共\s*\d+\s*条/);
    // 归档行有 Tag（member_count / created_by_name 的投影由列渲染保证，这里钉 Tag）
    expect(screen.getByTestId("proj-archived-tag")).not.toBeNull();
  });

  it("取数失败：空列表显形成「没取到」，有重试把手，页脚不报数", async () => {
    mockBackend({ failProjects: true });
    render(<MemoryRouter><ProjectsPage /></MemoryRouter>);
    expect(await screen.findByTestId("projects-empty-error")).not.toBeNull();
    expect(await screen.findByTestId("projects-retry")).not.toBeNull();
    const footer = await screen.findByTestId("projects-footer");
    expect(footer.textContent).toContain("取数失败");
    expect(footer.textContent).not.toMatch(/共\s*\d+\s*条/);
  });

  it("本地筛选：命中 1 条时脚注口径是「本地筛」；筛空给 filtered + 清除筛选", async () => {
    mockBackend();
    render(<MemoryRouter><ProjectsPage /></MemoryRouter>);
    await screen.findByTestId("proj-home-p1");
    const kw = screen.getByTestId("projects-keyword") as HTMLInputElement;
    fireEvent.change(kw, { target: { value: "迁移" } });
    await screen.findByTestId("proj-home-p2");
    expect(screen.queryByTestId("proj-home-p1")).toBeNull();
    expect(screen.getByTestId("projects-footer").textContent).toContain("本地筛");
    fireEvent.change(kw, { target: { value: "绝对不存在zzz" } });
    const empty = await screen.findByTestId("projects-empty-filtered");
    expect(empty.textContent).toContain("当前筛选下没有项目");
    // filtered 空态必须承认口径：「是在已取到的 N 条里筛的，不代表库里没有」
    expect(empty.textContent).toContain("不代表库里没有");
    fireEvent.click(screen.getByTestId("projects-clear-filter"));
    await screen.findByTestId("proj-home-p1");
  });

  it("只看已归档：checkbox 只留 archived 行", async () => {
    mockBackend();
    render(<MemoryRouter><ProjectsPage /></MemoryRouter>);
    await screen.findByTestId("proj-home-p1");
    // antd 把 data-testid 透传给**内层 input**（实测 outerHTML：label > span.ant-checkbox > input，
    // testid 在 input 上），所以 getByTestId 拿到的就是可点的那个节点——先例见
    // caseReviews.test.tsx 对 review-followed-only 的同一写法。
    fireEvent.click(screen.getByTestId("projects-only-archived"));
    await screen.findByTestId("proj-home-p2");
    expect(screen.queryByTestId("proj-home-p1")).toBeNull();
  });

  it("管理员归档：⋯ 菜单里的归档走 PATCH {archived:true}", async () => {
    const calls = mockBackend();
    render(<MemoryRouter><ProjectsPage /></MemoryRouter>);
    await screen.findByTestId("proj-home-p1");
    fireEvent.click(screen.getByTestId("proj-ops-p1-more"));
    fireEvent.click(await screen.findByTestId("proj-archive-p1"));
    await waitFor(() => {
      const patch = findCall(calls, "PATCH", "/projects/p1");
      expect(patch).toBeTruthy();
      expect(JSON.parse(patch!.body!)).toEqual({ archived: true });
    });
  });

  it("MEMBER 行（-*:delete）：有取消归档，没有「移入回收站」", async () => {
    setUser(false); // 只有 p2 一行是 MEMBER 的权限形态；非系统管理员才按行判
    mockBackend();
    render(<MemoryRouter><ProjectsPage /></MemoryRouter>);
    await screen.findByTestId("proj-home-p2");
    fireEvent.click(screen.getByTestId("proj-ops-p2-more"));
    const item = await screen.findByTestId("proj-archive-p2");
    // p2.archived=true → 菜单项文案是「取消归档」
    expect(item.textContent).toContain("取消归档");
    expect(screen.queryByTestId("proj-delete-p2")).toBeNull();
  });

  it("移入回收站：逐字输入项目名才可提交，提交带 confirm_name", async () => {
    const calls = mockBackend();
    render(<MemoryRouter><ProjectsPage /></MemoryRouter>);
    await screen.findByTestId("proj-home-p1");
    fireEvent.click(screen.getByTestId("proj-ops-p1-more"));
    fireEvent.click(await screen.findByTestId("proj-delete-p1"));
    const ok = await screen.findByTestId("proj-delete-modal-ok");
    const input = (await screen.findByTestId("proj-delete-modal-input")) as HTMLInputElement;
    expect((ok as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: "履约" } }); // 前缀不算数
    expect((ok as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: "履约回归" } });
    expect((ok as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(ok);
    await waitFor(() => {
      const post = findCall(calls, "POST", "/projects/p1/delete");
      expect(post).toBeTruthy();
      expect(JSON.parse(post!.body!)).toEqual({ project_id: "p1", confirm_name: "履约回归" });
    });
  });

  it("回收站抽屉：页码分页有真实 total，恢复走 POST restore；彻底删除再逐字确认", async () => {
    const calls = mockBackend();
    render(<MemoryRouter><ProjectsPage /></MemoryRouter>);
    await screen.findByTestId("proj-home-p1");
    fireEvent.click(screen.getByTestId("projects-recycle-btn"));
    // 回收站行渲染出来（p3 的恢复钮在抽屉里）
    const restore = await screen.findByTestId("recycle-restore-p3");
    // 页码分页有 total → ListPager 才许画「共 1 条」（与主列表的 keyset 无 total 正好相对）
    expect(document.body.textContent).toContain("共 1 条");
    fireEvent.click(restore);
    await waitFor(() => {
      const post = findCall(calls, "POST", "/projects/p3/restore");
      expect(post).toBeTruthy();
      expect(JSON.parse(post!.body!)).toEqual({ project_id: "p3" });
    });
    // 恢复成功后 loadRecycle 重取 → 表格重渲染；p3 是 PROJECT_ADMIN 行，⋯ 里挂「彻底删除」
    const more = await screen.findByTestId("recycle-ops-p3-more");
    fireEvent.click(more);
    fireEvent.click(await screen.findByTestId("recycle-purge-p3"));
    const ok = await screen.findByTestId("recycle-purge-modal-ok");
    expect((ok as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(await screen.findByTestId("recycle-purge-modal-input"),
      { target: { value: "试运行的项目" } });
    expect((ok as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(ok);
    await waitFor(() => {
      const post = findCall(calls, "POST", "/projects/p3/purge");
      expect(post).toBeTruthy();
      expect(JSON.parse(post!.body!)).toEqual({ project_id: "p3", confirm_name: "试运行的项目" });
    });
  });

  it("回收站取数失败：显形「没取到，不是它是空的」+ 重试，不画假空态", async () => {
    const calls = mockBackend();
    // 在默认 mock 之上把回收站改成 500（列表仍正常，只有抽屉坏）
    const base = global.fetch as unknown as (i: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/project-recycle")) {
        calls.push({ url: String(input), method: "GET", body: null });
        return { ok: false, status: 500, json: async () => ({ code: "boom", message: "回收站炸了" }) } as unknown as Response;
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    render(<MemoryRouter><ProjectsPage /></MemoryRouter>);
    await screen.findByTestId("proj-home-p1");
    fireEvent.click(screen.getByTestId("projects-recycle-btn"));
    const empty = await screen.findByTestId("recycle-empty-error");
    expect(empty.textContent).toContain("回收站没取到，不是它是空的");
    expect(screen.getByTestId("recycle-retry")).not.toBeNull();
  });
});

/** antd Modal 不 destroyOnClose：关后节点仍在 DOM，只有 .ant-modal-wrap 被置
 *  display:none（SceneEditor.test.tsx:59 / adbDevices.purge.test.tsx:351 记过的同一个坑）。
 *  注意本仓 ModalShell 的 data-testid 落在 .ant-modal-root 上，wrap 是它的**子级**
 *  （实测 probe：closest 找不到 wrap），所以这里用 querySelector。 */
function createModalVisible(): boolean {
  const root = screen.queryByTestId("create-project-modal");
  const wrap = root?.querySelector(".ant-modal-wrap") as HTMLElement | null;
  return wrap != null && wrap.style.display !== "none";
}

// P0-1（2026-12-12）：ProjectGate「你还没有项目」→ /projects?create=1 直达新建弹窗，
// 且 query 消费一次即清（刷新不重弹、地址栏可分享）。
describe("?create=1 直达新建弹窗", () => {
  it("带 create=1 进站 → 新建弹窗直接打开", async () => {
    mockBackend();
    render(<MemoryRouter initialEntries={["/projects?create=1"]}><ProjectsPage /></MemoryRouter>);
    expect(await screen.findByTestId("create-project-modal")).not.toBeNull();
  });

  it("消费后从 URL 清掉（replace）：router 的 search 不再含 create；关窗后不再自动弹", async () => {
    mockBackend();
    let lastSearch = "?create=1";
    function Probe() {
      lastSearch = new URLSearchParams(useLocation().search).toString();
      return null;
    }
    // ConfigProvider motion:false：antd 的退场动画没跑完前 Modal DOM 还在，
    // 「关窗后查不到」要等动画，显式关掉 motion 免掉这层时序噪声。
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <MemoryRouter initialEntries={["/projects?create=1"]}>
          <Probe />
          <ProjectsPage />
        </MemoryRouter>
      </ConfigProvider>,
    );
    const modal = await screen.findByTestId("create-project-modal");
    // P0-1 的核心纪律：query 消费一次即清，否则刷新/分享链接会反复弹窗。
    await waitFor(() => expect(lastSearch).not.toContain("create"));
    fireEvent.click(within(modal).getByTestId("create-project-cancel"));
    await waitFor(() => expect(createModalVisible()).toBe(false));
    // 再等一轮宏任务：若 effect 没消费 query，任何重渲染都不该再把它弹回来
    await new Promise((r) => setTimeout(r, 0));
    expect(createModalVisible()).toBe(false);
  });

  it("不带 create → 弹窗不开（反证）", async () => {
    mockBackend();
    render(<MemoryRouter initialEntries={["/projects"]}><ProjectsPage /></MemoryRouter>);
    await screen.findByTestId("proj-home-p1");
    expect(screen.queryByTestId("create-project-modal")).toBeNull();
  });
});

// D1421：项目列表对齐 MS 表头（名称/描述/成员/创建人/创建时间/更新时间/操作）。
// 时间换算走 fmtTime（UTC 存 / 上海显示）；缺字段 → 「—」不编；「我的角色/状态」默认收起进列设置，
// 归档 Tag 挂在名称旁（proj-archived-tag 不依赖「状态」列开没开）。
describe("D1421 项目列表：创建/更新时间列 + 列设置", () => {
  it("宽档表头含创建时间/更新时间；单元格按上海时区换算，缺 updated_at 画「—」", async () => {
    mockBackend();
    render(<MemoryRouter><ProjectsPage /></MemoryRouter>);
    await screen.findByTestId("proj-home-p1");
    const heads = Array.from(document.querySelectorAll(".ant-table-thead th")).map((th) => (th.textContent ?? "").trim());
    expect(heads).toEqual(["", "名称", "描述", "成员", "创建人", "创建时间", "更新时间", "操作"]);
    const row = screen.getByTestId("proj-home-p1").closest("tr") as HTMLElement;
    expect(row.textContent).toContain("2026-12-02 17:52");
    expect(row.textContent).toContain("2026-12-05 17:52");
    // ARCHIVED 行没有 created_at/updated_at → 两格都是「—」（不编假时间）；
    // 归档 Tag 挂在名称旁，默认列集（「状态」列收起）里仍可见
    const archivedRow = screen.getByTestId("proj-home-p2").closest("tr") as HTMLElement;
    const archivedTimes = Array.from(archivedRow.querySelectorAll("td")).slice(5, 7).map((td) => td.textContent);
    expect(archivedTimes).toEqual(["-", "-"]);
    expect(screen.getByTestId("proj-archived-tag").textContent).toBe("已归档");
  });

  it("列设置：我的角色/状态默认未勾；勾回后表头出现且偏好落盘", async () => {
    mockBackend();
    render(<MemoryRouter><ProjectsPage /></MemoryRouter>);
    await screen.findByTestId("proj-home-p1");
    fireEvent.click(screen.getByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const myRole = within(within(panel).getByTestId("lt-colrow-my_role")).getByRole("checkbox") as HTMLInputElement;
    const status = within(within(panel).getByTestId("lt-colrow-status")).getByRole("checkbox") as HTMLInputElement;
    expect(myRole.checked).toBe(false);
    expect(status.checked).toBe(false);
    fireEvent.click(myRole);
    await waitFor(() => {
      const heads = Array.from(document.querySelectorAll(".ant-table-thead th")).map((th) => (th.textContent ?? "").trim());
      expect(heads).toContain("我的角色");
    });
    const saved = JSON.parse(localStorage.getItem("tp.listCols.projects") ?? "{}") as { hidden?: string[] };
    expect(saved.hidden).not.toContain("my_role");
  });
});

// D269：新建项目可选归属组织（后端 ProjectIn 已收 organization_id，这里钉前端接上）。
describe("新建项目的组织归属（D269）", () => {
  it("打开弹窗取组织列表；选中组织后 create 带 organization_id", async () => {
    const calls = mockBackend();
    render(<MemoryRouter><ProjectsPage /></MemoryRouter>);
    await screen.findByTestId("proj-home-p1");
    fireEvent.click(screen.getByTestId("projects-create-btn"));
    const modal = await screen.findByTestId("create-project-modal");
    // 弹窗打开才取组织（低频动作不常挂请求）；下拉出现且带测试组织名
    await waitFor(() => expect(calls.some((c) => c.url.includes("/system/orgs/query"))).toBe(true));
    const select = await within(modal).findByTestId("create-org-select");
    expect(select).not.toBeNull();
    fireEvent.change(within(modal).getByTestId("create-name-input"), { target: { value: "新项目" } });
    // rc-select 的下拉由 mouseDown 打开（click 不触发），选项在 document 级门户里
    fireEvent.mouseDown(select.closest(".ant-select")!.querySelector(".ant-select-selector")!);
    const option = (Array.from(document.querySelectorAll(".ant-select-item-option")) as HTMLElement[])
      .find((o) => (o.textContent ?? "").includes("履约事业部"));
    expect(option).not.toBeUndefined();
    fireEvent.click(option!);
    fireEvent.click(within(modal).getByTestId("create-project-ok"));
    await waitFor(() => {
      const post = findCall(calls, "POST", "/projects");
      expect(post).toBeTruthy();
      expect(JSON.parse(post!.body!)).toMatchObject({ name: "新项目", organization_id: "org1" });
    });
  });

  it("组织列表取失败：不摆假下拉，创建仍可进行（organization_id 为 null）", async () => {
    const calls = mockBackend({ failOrgs: true });
    render(<MemoryRouter><ProjectsPage /></MemoryRouter>);
    await screen.findByTestId("proj-home-p1");
    fireEvent.click(screen.getByTestId("projects-create-btn"));
    const modal = await screen.findByTestId("create-project-modal");
    await waitFor(() => expect(calls.some((c) => c.url.includes("/system/orgs/query"))).toBe(true));
    expect(within(modal).queryByTestId("create-org-select")).toBeNull();
    fireEvent.change(within(modal).getByTestId("create-name-input"), { target: { value: "新项目" } });
    fireEvent.click(within(modal).getByTestId("create-project-ok"));
    await waitFor(() => {
      const post = findCall(calls, "POST", "/projects");
      expect(post).toBeTruthy();
      expect(JSON.parse(post!.body!)).toMatchObject({ name: "新项目", organization_id: null });
    });
  });
});
