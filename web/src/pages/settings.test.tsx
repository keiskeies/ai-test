// 系统设置页（§11.4.27）——一期 DoD 判据第 3 条「UI 面」（1E T9 补账）的角色门控用例。
// 本页是「审计可见性」的界面证据（§11.4.26）：审计 Tab 的双闸门 = is_system_admin 且
// system:audit:read（settings.tsx:24）——两个方向都要钉：
//   ① READONLY/MEMBER/PROJECT_ADMIN 都看不到审计与平台用户 Tab（前两者按位、第三者被 isSysAdmin 拦）；
//   ② 系统管理员看得到审计 Tab，点开真的拉 GET /audit；
//   ③ 成员管理按钮跟 my_perms 走不跟 role 字符串走（READONLY 角色 + 显式 project:member:manage → 按钮回来）。
// 期望值从 perms.ts ROLE_PATTERNS 字面量 + settings.tsx 的 isSysAdmin 双闸推导，非同义反复。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// antd 的响应式观察器要用 matchMedia，jsdom 没有（每个测试文件自己补）
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import SettingsPage from "./settings";
import { useAuth } from "../auth/store";

function setUser(isSysAdmin: boolean) {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: isSysAdmin, status: "active" },
    ready: true,
  });
}

function mockBackend(auditRows: unknown[] = []) {
  const calls: string[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const body = url.includes("/members")
      ? { items: [{ id: "m1", project_id: "p1", user_id: "u1", role_code: "READONLY", account: "a", name: "张三" }] }
      : url.includes("/roles")
        ? { items: [{ code: "READONLY", name: "只读" }, { code: "MEMBER", name: "成员" }] }
        : { items: auditRows, next_cursor: null };
    return { ok: true, status: 200, json: async () => body } as unknown as Response;
  }) as unknown as typeof fetch;
  return calls;
}

function renderPage() {
  return render(<MemoryRouter><SettingsPage /></MemoryRouter>);
}

beforeEach(() => {
  cleanup();
  setUser(false);
  useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal",
    my_role: "PROJECT_ADMIN", my_perms: ["*"] } });
  mockBackend();
});

describe("设置页 Tab 角色门控（判据第 3 条 UI 面 / §11.4.26 审计可见性）", () => {
  it("READONLY：审计/平台用户 Tab 不在，成员 Tab 在且无「添加成员」钮（*:read 不含 member:manage）", async () => {
    setUser(false);
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal",
      my_role: "READONLY", my_perms: ["*:read", "-system:*"] } });
    renderPage();
    await screen.findByTestId("tab-members");
    expect(screen.queryByRole("tab", { name: "审计日志" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "平台用户" })).toBeNull();
    expect(screen.queryByTestId("member-add")).toBeNull();
    // 角色列降级成静态 Tag（不是 Select）——同一权限位的第二处证据。
    // tab-members 是常驻壳（MembersTab.tsx:134 无条件渲染），Tag 要等 /members 的
    // 行数据落地才画——只等壳在延迟探针下真实读到空表（getByTestId 抛）。等内容。
    await screen.findByTestId("member-role-static");
    expect(screen.getByTestId("member-role-static")).not.toBeNull();
  });

  it("MEMBER（-*:manage 拒 member:manage）：同样没有审计 Tab 与成员管理钮", async () => {
    setUser(false);
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal",
      my_role: "MEMBER", my_perms: ["*", "-*:delete", "-*:manage", "-system:*"] } });
    renderPage();
    await screen.findByTestId("tab-members");
    expect(screen.queryByRole("tab", { name: "审计日志" })).toBeNull();
    expect(screen.queryByTestId("member-add")).toBeNull();
  });

  it("项目管理员（非平台管理员）：能管成员，但审计 Tab 被 isSysAdmin 闸拦住（位有也不给看）", async () => {
    setUser(false);
    renderPage(); // PROJECT + my_perms ["*"]：system:audit:read 位是有的
    await screen.findByTestId("tab-members");
    expect(screen.getByTestId("member-add")).not.toBeNull(); // project:member:manage 命中 *
    expect(screen.queryByRole("tab", { name: "审计日志" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "平台用户" })).toBeNull();
  });

  it("系统管理员：本页也不再有平台用户/审计日志 Tab（它们已拆成 /system/users、/system/audit-logs 独立页）", async () => {
    setUser(true);
    renderPage();
    await screen.findByTestId("tab-members");
    // 2026-12-02：平台级两页已移出；这里钉的是「不再回来」，避免拆完又长出一个双入口。
    expect(screen.queryByRole("tab", { name: "审计日志" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "平台用户" })).toBeNull();
  });

  it("消息设置 Tab 按 notify:subscription:read 渲染：窄位集（无 notify:*）时整块不画", async () => {
    // D320：反向腿。上面两条都用 ["*"]，任何位名都命中——写死 show:true 也不会红，
    // 所以「读位决定入口」必须单独钉一次。这里给一份只有 project:member:read 的位集
    // （成员 Tab 的 show 恒真，所以页仍在，只是消息设置必须消失）；把 settings.tsx
    // 的 canReadSubscriptions 换成常量 true，本行红。
    setUser(false);
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal",
      my_role: "MEMBER", my_perms: ["project:member:read"] } });
    renderPage();
    await screen.findByTestId("tab-members");
    expect(screen.queryByRole("tab", { name: "消息设置" })).toBeNull();
    // 内置 READONLY（["*:read"]）按词表应当命中——读位以 :read 结尾不是随手写的
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal",
      my_role: "READONLY", my_perms: ["*:read"] } });
    cleanup();
    renderPage();
    await screen.findByTestId("tab-members");
    expect(screen.getByRole("tab", { name: "消息设置" })).not.toBeNull();
  });

  it("成员钮跟 my_perms 走：READONLY 角色 + 服务端显式 project:member:manage → 钮回来", async () => {
    // 服务端 my_perms 优先（perms.ts:45）：显式位补上，role 字符串写 READONLY 也照样给按钮；
    // 审计仍旧没有——那是 isSysAdmin 闸，与位集无关，两件事在同一个用例里分得清。
    setUser(false);
    useAuth.setState({ project: { id: "p1", name: "履约", description: null, status: "normal",
      my_role: "READONLY", my_perms: ["*:read", "project:member:manage"] } });
    renderPage();
    await screen.findByTestId("tab-members");
    expect(screen.getByTestId("member-add")).not.toBeNull();
    // member-role（可管时的 Select）长在 /members 的行里，行数据后到——等内容再数。
    await waitFor(() => expect(screen.getByTestId("member-role")).not.toBeNull());
    expect(screen.queryByRole("tab", { name: "审计日志" })).toBeNull();
  });
});

// ── settings-body / settings-tabs（settings.tsx:59/64）补账 ──────────────────
// settings-body 的钉法（2026-12-01 改）：抬头那行「当前项目「X」·我的角色 Y」整体删除——
// 项目名顶栏切换器就是它，同屏画两遍不增信息（业主指认多余）。口径与 api.tsx:1684、
// bench.tsx:105 的「项目名不在页面里复制第二份」一致。故 body.children[0] 就是页签壳
// （抬头复活即红），且「当前项目」「我的角色」两个字样都不许再出现在 body 里。
// settings-tabs 的钉法（2026-12-10 换成左侧竖向页签 ui/SideTabs）：
// ① testid 落在壳根（同时罩住左侧栏与右内容，挪走就红）；
// ② 未点开的分区不在 DOM、切走的分区从 DOM 摘掉，再切回是重新挂载并重新拉数
//    （请求计数 +1，藏起来的 pane 不会）——SideTabs 只渲染 active 那一块；
// ③ 分区集合由权限推导，但**顺序来自 settings.tsx 的静态表**：项目级一段（成员/角色/执行配置/
//    模板与字段/缺陷状态/消息设置）在前。权限只剔除、不重排——这条正是 2026-11-26 重组
//    要钉住的不变量：同一功能在不同角色下位置相同。
// D192：「模板与字段」按 project:template:read 渲染（四枚内置角色的 glob 都盖得住）。
// D267：「缺陷状态」按 defect:flow:manage；D320：「消息设置」按 notify:subscription:read。

/** 当前页签栏的标签序列（按 DOM 顺序——静态表顺序就是它，增删/换序都会红）。
 *  取 aria-label 而不是 textContent：2026-12-10 起每枚页签在标题下面还有一行说明小字，
 *  textContent 会把说明拼进来。读屏念出来的、以及 getByRole({name}) 命中的都是 aria-label
 *  那个干净标题（下面「非平台管理员」用例用 getByRole 命中「执行配置」就是这条的活证据）。 */
function tabLabels(): string[] {
  return screen.getAllByRole("tab").map((t) => t.getAttribute("aria-label") ?? "");
}

describe("settings-body：抬头已删，页签壳是第一个子节点（settings.tsx:59-65）", () => {
  it("settings-body：「当前项目/我的角色」抬头不再渲染（两种角色都不许出现），body 第一子节点就是页签壳", async () => {
    // 非平台管理员腿
    setUser(false);
    renderPage();
    const body = await screen.findByTestId("settings-body");
    expect(screen.queryByText(/我的角色/)).toBeNull();
    expect(body.textContent).not.toContain("当前项目");
    expect(body.textContent).not.toContain("我的角色");
    // 抬头删掉后页签壳顶上来：第一直接子节点即壳根（把抬头加回去即红）
    expect(body.children[0].className).toContain("tp-side-card");
    cleanup();
    // 平台管理员腿：同样不该因为「是管理员」就把抬头带回来
    setUser(true);
    renderPage();
    const body2 = await screen.findByTestId("settings-body");
    expect(body2.textContent).not.toContain("当前项目");
    expect(body2.textContent).not.toContain("我的角色");
    expect(body2.textContent).not.toContain("平台管理员");
    expect(body2.children[0].className).toContain("tp-side-card");
  });
});

describe("settings-tabs：根挂点 / 切走真销毁 / 分区集合按权限（settings.tsx:34-64）", () => {
  it("settings-tabs：testid 就在壳根上（左侧页签与右内容都在它罩内）", async () => {
    renderPage();
    await screen.findByTestId("tab-members");
    const root = screen.getByTestId("settings-tabs");
    expect(root.className).toContain("tp-side-card"); // 挪到抬头段/外层 div 上即红
    expect(within(root).getAllByRole("tab").length).toBeGreaterThan(0); // 罩住页签栏
    expect(within(root).getByTestId("tab-members")).not.toBeNull(); // 罩住内容
  });

  it("settings-tabs：未点开的分区不在 DOM；切走的分区从 DOM 消失；切回是重挂载并重新拉数（不是隐藏复用）", async () => {
    const calls = mockBackend();
    renderPage();
    await screen.findByTestId("tab-members");
    // 初始只挂 members 一块：roles/audit 的面板 DOM 压根不存在（不是 display:none）
    expect(screen.queryByTestId("tab-roles")).toBeNull();
    expect(screen.queryByTestId("tab-audit")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "角色" }));
    await screen.findByTestId("tab-roles");
    // 切走的一刻：上一块分区整个从 DOM 摘掉——SideTabs 只渲染 active 那一块；
    // 若改成「都挂上、用 display:none 藏」，本行 waitFor 超时红。
    await waitFor(() => expect(screen.queryByTestId("tab-members")).toBeNull());
    // 重挂载的行为证据（DOM 缺席之外再加一手）：RolesTab 每次激活都重新拉权限树。
    // 隐藏式 pane 只会在首挂时拉一次，计数停在 1。
    const treeGets = () => calls.filter((u) => u.includes("/role-perm-tree")).length;
    await waitFor(() => expect(treeGets()).toBe(1));

    fireEvent.click(screen.getByRole("tab", { name: "项目成员" }));
    await waitFor(() => expect(screen.queryByTestId("tab-roles")).toBeNull());
    expect(await screen.findByTestId("tab-members")).not.toBeNull(); // 切回：重新挂载

    fireEvent.click(screen.getByRole("tab", { name: "角色" }));
    await screen.findByTestId("tab-roles");
    await waitFor(() => expect(treeGets()).toBe(2)); // 第二次激活 = 第二次请求（销毁重建的铁证）
  });

  it("settings-tabs：非平台管理员即使 my_perms=[\"*\"] 也只有 项目成员/角色/执行配置/模板与字段/缺陷状态/消息设置——平台用户/审计日志 都被 isSysAdmin 闸掉", async () => {
    setUser(false);
    renderPage(); // PROJECT_ADMIN + ["*"]：system:* 与 model:cfg:* 位「有」，但 isSysAdmin=false
    await screen.findByTestId("tab-members");
    // 有序全量集合：多一枚少一枚换序都红。项目级 6 枚在前（角色紧跟成员，不再排到平台段后面）。
    // 2026-12-02：服务集成/资源池/插件登记拆成独立页（/integrations 等），本页不再有「集成与资源」。
    // D267：「缺陷状态」是项目级配置（defect:flow:manage），不跟 isSysAdmin 走——["*"] 角色必须有。
    // D320：「消息设置」是项目级订阅（notify:subscription:read），同理不跟 isSysAdmin 走。
    // 2026-12-10：「配置导航」与「平台管理」都已撤出本页——前者是两个侧栏模块的复读，
    // 后者搬去系统设置下的独立页（/platform）。本页只剩项目级配置。
    // 0130：追加「用户组与权限」「操作日志」两枚（既有 6 项顺序不变，静态表追加在末尾）。
    expect(tabLabels()).toEqual(["项目成员", "角色", "执行配置", "模板与字段", "缺陷状态", "消息设置",
      "用户组与权限", "操作日志"]);
  });

  it("settings-tabs：系统管理员在这页也不多出 Tab——仍是项目级那 6 枚", async () => {
    setUser(true); // patternsForProject 短路 ["*"]
    renderPage();
    await screen.findByTestId("tab-members");
    // D270：组织已移出本页，独立成 /orgs。
    // D265/D266：MCP / Skills 收成独立页；2026-11-26：模型配置独立成 /models；
    // 2026-12-02：集成与资源拆成三页，平台用户 / 审计日志也各自成页——本页只剩项目级配置。
    // 2026-12-03：平台治理页收进「平台管理」索引（仅系统管理员）。
    // 平台级的东西整体搬去 /platform 了，管理员在这页也不多出 Tab。
    // 0130：追加「用户组与权限」「操作日志」两枚（既有 6 项顺序不变，静态表追加在末尾）。
    expect(tabLabels()).toEqual(["项目成员", "角色", "执行配置", "模板与字段", "缺陷状态", "消息设置",
      "用户组与权限", "操作日志"]);
  });
});
