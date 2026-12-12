// D105 自助改密入口的钉（shell 头像菜单 + ChangePasswordModal）：
// ① 菜单项「修改密码」对**任何已登录用户**可见——包括项目角色只有 ["*:read"] 的 READONLY。
//    这条反向钉住门禁口径：后端自助改密走平台级基础位 {"auth:*"}（core/service.py:213），
//    项目 perms 词表根本不保证含 auth:password:self；谁以后改成 can(perms,…) 这条先红（假门）。
// ② 未登录（user=null 的兜底态，正常被 RequireAuth 挡住）不渲染该项。
// ③ 点开弹窗：三字段齐全；两次新密码不一致 / 新密码不足 8 位 → 字段级人话报错，且**不发请求**。
// ④ 成功：POST /auth/password 且 body 恰好 {old_password,new_password}（确认位不上送）；
//    成功 toast「密码已修改」；弹窗关闭。
// ⑤ 403 bad_credentials → 中文「旧密码不正确」，原始 code 不许出现在页面上，弹窗保持打开可重试。
// ⑥ 其它错误（500）→ 后端中文 message 原样上屏，不许静默。
// ⑦ 二期模块入口（mcp/skills）已全部交付：不再有「未开放」哨兵；入口必须可点并落到
//    各自的设置子路由（/settings/mcp、/settings/skills），钉在下面「二期模块入口已翻真」。
//    D183 步 6a：plans 已翻成真页面（/plans），它不再属于这条；新形状（入口与断言同批翻，
//    口径同 nav.spec.mjs 的 wb-pilot-generate 先例）钉在下面的「nav-plans 已翻成正常入口」。
// ⑧ 项目切换器的空下拉分两条来路：取失败说「没取到」，真 0 个项目才留 antd 缺省句。
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConfigProvider, message } from "antd";
import zhCN from "antd/locale/zh_CN";
import { MemoryRouter, Route, Routes } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import Shell from "./shell";
import { resetShellTabs } from "./shellTabsStore";
import { modulesFor } from "./navMenu";
import PlatformGovernancePage from "../pages/platformGovernance";

// ProLayout 用 matchMedia 判断断点；jsdom 没有 matchMedia，桌面断点查询会落到「移动端」,
// 侧栏菜单整棵不渲染（实测：nav-mcp/nav-plans 找不到，而真浏览器 1440 一切正常）。
// 这里给一个「桌面」桩：matches=false 即不命中 max-width 查询。
beforeAll(() => {
  vi.stubGlobal("matchMedia", vi.fn().mockImplementation((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => undefined, removeListener: () => undefined,
    addEventListener: () => undefined, removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })));
});
afterAll(() => { vi.unstubAllGlobals(); });
import { useAuth } from "../auth/store";
import { setToken } from "../api/client";
import { primeProjectApp, resetProjectApps, useProjectApps } from "../shared/projectApps";
import { resetGlobalVersion, useGlobalVersion } from "../shared/globalVersion";
import { resetVersionOptions } from "../shared/versionOptions";
// D329：铃铛接线要读写盒子 store（模块级单例，跨用例必须清），轮询间隔从 API 常量取，
// 不在测试里重抄 30000——把数字抄第二遍的话，改常量的人不会知道这里要跟着改。
import { useInbox } from "../shared/inboxStore";
import { INBOX_POLL_MS } from "../api/notifyInbox";
import { antdThemeFor } from "../ui/antdTheme";

const USER = { id: "u1", account: "zhangsan", name: "张三", email: null,
  is_system_admin: false, status: "active" };
// 项目角色 READONLY 的真实生效模式：只有 *:read——后端对自助改密照样放行（{"auth:*"}），
// 所以菜单项必须在。这就是「按项目 perms 门禁 = 假门」的反例样本。
const READONLY_PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "READONLY", my_perms: ["*:read"] };

function res(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

/** motion:false 同 CaseList.test.tsx:77-84：rc-motion 的 leave 动画在 jsdom 里不完成，
 * destroyOnHidden 的弹窗关掉后节点会永远留在 DOM，「成功/关窗就卸载」这条断言测不了。
 * locale 跟 App.tsx:107 一致：缺省 emptyText（切换器空下拉的「暂无数据」）由它决定，
 * 不给 locale 就会渲染英文 "No data"，那条正对照会假红。 */
function renderShell() {
  return render(
    <ConfigProvider theme={antdThemeFor("light")} locale={zhCN}>
      <MemoryRouter><Shell /></MemoryRouter>
    </ConfigProvider>,
  );
}

/** 停在指定地址的壳：页签条固定段画的是**该地址所属模块**的二级项，
 *  侧栏画的是全站一级模块（2026-12-10 业主裁定「左侧是一级菜单，右侧 tab 是二级页面」）。
 *  断言某个二级项在不在，必须先站到它所属的模块里——它不再平铺在侧栏上。 */
function renderShellAt(path: string) {
  return render(
    <ConfigProvider theme={antdThemeFor("light")} locale={zhCN}>
      <MemoryRouter initialEntries={[path]}><Shell /></MemoryRouter>
    </ConfigProvider>,
  );
}

/** 头像菜单是 click 触发：点一下才挂弹层（与其它「更多/新建」菜单一致）。 */
async function openUserMenu() {
  const trigger = screen.getAllByTestId("user-menu").at(-1)!;
  fireEvent.click(trigger);
  return screen.findByTestId("menu-change-password", {}, { timeout: 2000 });
}

async function fill(pwOld: string, pwNew: string, pwConfirm: string) {
  fireEvent.change(screen.getByTestId("pwd-field-old"), { target: { value: pwOld } });
  fireEvent.change(screen.getByTestId("pwd-field-new"), { target: { value: pwNew } });
  fireEvent.change(screen.getByTestId("pwd-field-confirm"), { target: { value: pwConfirm } });
}

async function clickOk() {
  fireEvent.click(await screen.findByTestId("pwd-change-ok", {}, { timeout: 2000 }));
}

function toastText(): string {
  return Array.from(document.querySelectorAll(".ant-message")).map((n) => n.textContent).join("|");
}

beforeEach(() => {
  cleanup();
  message.destroy();
  setToken("t"); // client 的 refresh 分支要求有 token；本组测试的桩不返回 401，不会触发刷新
  // D318：侧栏按项目应用开关筛叶子，而那份缓存是模块级的。跨用例不清就会让每条用例
  // 继承上一条关掉的开关（上面的 nav-mock / nav-plans 用例会红得找不到原因）。
  resetProjectApps();
  // 全局版本与版本候选都是模块级 store：跨用例不清会让「默认最新版」那条用例继承上一条的答案。
  resetGlobalVersion();
  resetVersionOptions();
  useAuth.setState({ user: USER, project: READONLY_PROJECT, ready: true });
});

describe("D105 入口门禁", () => {
  it("READONLY（perms 只有 *:read）也看得到「修改密码」——门禁不是 can(项目 perms)", async () => {
    renderShell();
    expect(await openUserMenu()).not.toBeNull();
  });

  it("未登录兜底态（user=null）不渲染该项", async () => {
    useAuth.setState({ user: null, project: null, ready: true });
    renderShell();
    const trigger = screen.getAllByTestId("user-menu").at(-1)!;
    fireEvent.click(trigger);
    // 退出登录项照常渲染（证明弹层真打开了，不是没弹所以查不到）
    await screen.findByTestId("logout", {}, { timeout: 2000 });
    expect(screen.queryByTestId("menu-change-password")).toBeNull();
  });
});

describe("ChangePasswordModal 校验与提交", () => {
  it("点开菜单项 → 弹窗出现三字段", async () => {
    global.fetch = vi.fn(async () => res(200, { items: [] })) as unknown as typeof fetch;
    renderShell();
    fireEvent.click(await openUserMenu());
    expect(await screen.findByTestId("pwd-change-modal", {}, { timeout: 2000 })).not.toBeNull();
    screen.getByTestId("pwd-field-old");
    screen.getByTestId("pwd-field-new");
    screen.getByTestId("pwd-field-confirm");
  });

  it("两次新密码不一致 → 字段报错且不发改密请求", async () => {
    const f = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => res(200, { items: [] }));
    global.fetch = f as unknown as typeof fetch;
    renderShell();
    fireEvent.click(await openUserMenu());
    await screen.findByTestId("pwd-change-modal", {}, { timeout: 2000 });
    await fill("OldPass@9", "FreshPass@9", "FreshPass@0");
    await clickOk();
    expect(await screen.findByText("两次输入的新密码不一致", {}, { timeout: 2000 })).not.toBeNull();
    expect(f.mock.calls.filter((c) => String(c[0]).includes("/auth/password"))).toHaveLength(0);
    expect(screen.queryByTestId("pwd-change-modal")).not.toBeNull(); // 弹窗不关，可改后重试
  });

  it("新密码不足 8 位 → 人话报错且不发请求（与后端 min_length=8 对齐）", async () => {
    const f = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => res(200, { items: [] }));
    global.fetch = f as unknown as typeof fetch;
    renderShell();
    fireEvent.click(await openUserMenu());
    await screen.findByTestId("pwd-change-modal", {}, { timeout: 2000 });
    await fill("OldPass@9", "short", "short");
    await clickOk();
    expect(await screen.findByText("至少 8 位", {}, { timeout: 2000 })).not.toBeNull();
    expect(f.mock.calls.filter((c) => String(c[0]).includes("/auth/password"))).toHaveLength(0);
  });

  it("成功：POST /auth/password，body 恰好 {old_password,new_password}，toast「密码已修改」，弹窗关闭", async () => {
    const f = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input).includes("/auth/password") ? res(200, { ok: true }) : res(200, { items: [] }));
    global.fetch = f as unknown as typeof fetch;
    renderShell();
    fireEvent.click(await openUserMenu());
    await screen.findByTestId("pwd-change-modal", {}, { timeout: 2000 });
    await fill("OldPass@9", "FreshPass@9", "FreshPass@9");
    await clickOk();
    await waitFor(() => expect(toastText()).toContain("密码已修改"), { timeout: 2000 });
    const call = f.mock.calls.find((c) => String(c[0]) === "/api/v1/auth/password");
    expect(call).toBeTruthy();
    expect(String(call![0])).toBe("/api/v1/auth/password");
    const body = JSON.parse(String((call![1] as RequestInit | undefined)?.body));
    expect(body).toEqual({ old_password: "OldPass@9", new_password: "FreshPass@9" });
    await waitFor(() => expect(screen.queryByTestId("pwd-change-modal")).toBeNull(), { timeout: 2000 });
  });

  it("403 bad_credentials → 中文「旧密码不正确」，原始 code 不上屏，弹窗保持打开", async () => {
    const f = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input).includes("/auth/password")
        ? res(403, { code: "bad_credentials", message: "旧密码不正确", details: {} })
        : res(200, { items: [] }));
    global.fetch = f as unknown as typeof fetch;
    renderShell();
    fireEvent.click(await openUserMenu());
    await screen.findByTestId("pwd-change-modal", {}, { timeout: 2000 });
    await fill("WrongPass@9", "FreshPass@9", "FreshPass@9");
    await clickOk();
    await waitFor(() => expect(toastText()).toContain("旧密码不正确"), { timeout: 2000 });
    expect(toastText()).not.toContain("bad_credentials");
    expect(screen.queryByTestId("pwd-change-modal")).not.toBeNull();
  });

  it("其它失败（500）→ 后端中文 message 原样上屏，不静默", async () => {
    const f = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input).includes("/auth/password")
        ? res(500, { code: "internal", message: "服务内部错误", details: {} })
        : res(200, { items: [] }));
    global.fetch = f as unknown as typeof fetch;
    renderShell();
    fireEvent.click(await openUserMenu());
    await screen.findByTestId("pwd-change-modal", {}, { timeout: 2000 });
    await fill("OldPass@9", "FreshPass@9", "FreshPass@9");
    await clickOk();
    await waitFor(() => expect(toastText()).toContain("服务内部错误"), { timeout: 2000 });
    expect(screen.queryByTestId("pwd-change-modal")).not.toBeNull();
  });
});

describe("二期模块入口已翻真", () => {
  it("MCP / Skills 不再出现在导航里，改从「项目设置 → 平台管理」进入；直访路由仍可达", async () => {
    global.fetch = vi.fn(async () => res(200, { items: [] })) as unknown as typeof fetch;
    const { unmount } = render(
      <MemoryRouter initialEntries={["/settings/mcp"]}>
        <Routes>
          <Route path="/settings/mcp" element={<div data-testid="mcp-route-probe">/settings/mcp</div>} />
        </Routes>
      </MemoryRouter>,
    );
    // 路由本身不藏（深链/书签仍进得去）。
    expect(await screen.findByTestId("mcp-route-probe")).not.toBeNull();
    unmount();

    // 导航（侧栏的模块表 + 页签条的二级项）都不画这两枚（hidden）；入口在平台管理索引页。
    renderShellAt("/settings");
    await waitFor(() => expect(screen.getByTestId("nav-settings")).not.toBeNull());
    expect(screen.queryByTestId("nav-mcp")).toBeNull();
    expect(screen.queryByTestId("nav-skills")).toBeNull();
    cleanup();
    // 入口在平台治理的左侧 tab 里（2026-12-10 起是页内 tab，不占路由）。
    render(<MemoryRouter><PlatformGovernancePage /></MemoryRouter>);
    expect(screen.getByTestId("platform-tab-mcp")).not.toBeNull();
    expect(screen.getByTestId("platform-tab-skills")).not.toBeNull();
  });
});

// ── D183 步 6a：nav-plans 从 disabled+「未开放（计划三期）」翻成正常入口 ─────────
// 当年钉 disabled 是为了防「三期开放」式假承诺（排期被断言成已交付）；6a 兑现了入口
// （路由 /plans + 真页面），继续钉 disabled 就成了反向的谎（把已交付说成没交付）。
// 入口与断言同批翻（nav.spec.mjs 的 wb-pilot-generate 先例），新形状钉三件事：
// ① 叶子可点（不是 disabled 灰条）；
// ② 点了真去 /plans——探针路由接住 Outlet，「入口是真的」落在导航事实上，不靠 testid；
// ③ 没有 note 就一个字都不多：hover 不弹任何 Tooltip，也不许换成一句自夸的新文案。
describe("D183 步 6a nav-plans 已翻成正常入口", () => {
  it("叶子 enabled、hover 零 Tooltip（旧「未开放」与新自夸都不许有）", async () => {
    global.fetch = vi.fn(async () => res(200, { items: [] })) as unknown as typeof fetch;
    // 二级项在页签条上（侧栏只画一级模块）。I-1 后测试计划归「测试跟踪」，先站进该模块。
    renderShellAt("/functional/cases");
    const node = await screen.findByTestId("nav-plans");
    // 正对照：它确实在导航里且可点（翻过去 ≠ 摘掉整个入口）。页签条没有 disabled 位，
    // 所以这条现在钉的是「按钮可点」而不是「没有灰条类名」。
    const btn = node.closest("button")!;
    expect(btn.hasAttribute("disabled")).toBe(false);
    fireEvent.mouseOver(node);
    fireEvent.mouseEnter(node);
    // 等一帧 hover 触发窗口（Tooltip mouseEnterDelay 0.1s），再量「一个浮层都不许有」；
    // 二期入口全翻真后，这个断言是「没留旧 note」的唯一保险（选择器仍是真的）。
    await new Promise((r) => setTimeout(r, 350));
    const tips = Array.from(
      document.querySelectorAll(".ant-tooltip:not(.ant-tooltip-hidden) .ant-tooltip-inner"),
    ).map((n) => n.textContent).join("|");
    expect(tips).toBe("");
  });

  it("点了真去 /plans：地址挪到 /plans，页签条把这一项标成选中", async () => {
    global.fetch = vi.fn(async () => res(200, { items: [] })) as unknown as typeof fetch;
    // 正文不再是 <Outlet />（2026-12-10 改成常驻 pane，切页签不销毁），所以这里不再用
    // 探针路由接 Outlet，直接钉导航事实：地址动没动、页签条认不认这一页。
    renderShellAt("/functional/cases");
    // 二级项在页签条上（侧栏只画一级模块），点它就是切页面。I-1 后 plans 在测试跟踪排里。
    fireEvent.click(await screen.findByTestId("nav-plans", {}, { timeout: 2000 }));
    await waitFor(() => {
      expect(screen.getByTestId("shell-tabs").querySelector('[role="tab"][aria-selected="true"]')?.textContent)
        .toBe("测试计划");
    });
  });
});

// ── 平台治理入口（2026-12-03）：导航收敛，10 页统一从设置页「平台管理」进入 ─────────
// 旧断言钉的是「nav-notify 按身份显隐」。新 IA 下这些页对**所有身份**都不在导航里，
// 身份门禁仍在（设置页的 Tab 只对系统管理员显示）。这里钉两件事：
// ① 可见叶子集合不再含这些落点（不许悄悄回流）；② 平台管理索引页列出全部入口。
/** 平台治理的 11 个分区 key（页内 tab 标识，不是 URL）。 */
const PLATFORM_TAB_KEYS = [
  "models", "integrations", "resource-pools", "plugins", "mcp", "skills",
  "notify-channels", "system-parameters", "audit-logs", "system-dashboard", "version-view",
];
const PLATFORM_PATHS = [
  "/models", "/integrations", "/resource-pools", "/plugins", "/settings/mcp", "/settings/skills",
  "/notify/channels", "/settings/system-parameters", "/system/audit-logs", "/version-view",
  "/system/dashboard",
];

describe("平台治理入口：导航不再平铺、平台管理索引页承接", () => {
  it("可见叶子不含任何平台治理路径（系统管理员也一样）", () => {
    const paths = new Set(modulesFor(true, () => true).flatMap((m) => m.leaves.map((l) => l.to)));
    for (const p of PLATFORM_PATHS) expect(paths.has(p)).toBe(false);
  });

  it("平台治理页列出全部 11 个分区（左侧 tab，切 tab 不动路由）", () => {
    // 2026-12-10：索引卡片改成左侧垂直 tab；tab 是页内状态，不挂子路由。
    render(<MemoryRouter><PlatformGovernancePage /></MemoryRouter>);
    for (const k of PLATFORM_TAB_KEYS) {
      expect(screen.getByTestId(`platform-tab-${k}`)).not.toBeNull();
    }
  });
});

// ── D318 项目应用开关 → 导航叶子（后端 description 那句「项目菜单显示…」的兑现点）──────
// 形状钉三件：① 关掉的那一项整条不在 DOM（不是 disabled 灰条——灰条点了没动静就是假门，
// 口径同 D165 的 nav-notify）；② 没挂开关的邻居必须在（防「顺手多关」）；③ 全开正对照。
// 关开关走 primeProjectApp 而不是 fetch 桩：这条测的是「缓存说关 → 导航画不画」，
// 拉取本身（一次往返 / 失败全开 / 按项目隔离）在 shared/projectApps.test.tsx 里钉。
// 2026-12-10 起二级项在页签条上（侧栏只画一级模块），所以每条先站进所属模块。
describe("D318 应用开关关掉后导航不留灰条", () => {
  /** 壳读的是当前项目的缓存：先把项目绑好，再翻开关。 */
  function setFlag(key: Parameters<typeof primeProjectApp>[0], enabled: boolean): void {
    useProjectApps.getState().bind(READONLY_PROJECT.id);
    primeProjectApp(key, enabled);
  }

  it("关掉 mock.enable：nav-mock 不在 DOM，同模块的接口管理/场景编排/数据集照常在", async () => {
    global.fetch = vi.fn(async () => res(200, { items: [] })) as unknown as typeof fetch;
    setFlag("mock.enable", false);
    renderShellAt("/api");
    await waitFor(() => expect(screen.getByTestId("nav-datasets")).not.toBeNull());
    expect(screen.getByTestId("nav-api")).not.toBeNull();
    expect(screen.getByTestId("nav-scene")).not.toBeNull();
    expect(screen.queryByTestId("nav-mock")).toBeNull();
  });

  it("关掉 ui.test：元素库与 UI 用例都不在，侧栏的「UI 测试」模块也不画（整组空 = 假导航）", async () => {
    global.fetch = vi.fn(async () => res(200, { items: [] })) as unknown as typeof fetch;
    setFlag("ui.test", false);
    renderShellAt("/api");
    await waitFor(() => expect(screen.getByTestId("nav-api")).not.toBeNull());
    expect(screen.queryByTestId("nav-ui-elements")).toBeNull();
    expect(screen.queryByTestId("nav-ui-cases")).toBeNull();
    // 整组叶子被关空时，侧栏那一项一级模块跟着消失（没有落点的入口是假导航）。
    expect(screen.queryByTestId("nav-module-g-ui")).toBeNull();
    expect(screen.getByTestId("nav-module-g-api")).not.toBeNull();   // 正对照：筛子照常工作
  });

  it("关掉 testplan.enable：只收走测试计划；全部报告与运行记录留下", async () => {
    global.fetch = vi.fn(async () => res(200, { items: [] })) as unknown as typeof fetch;
    setFlag("testplan.enable", false);
    renderShellAt("/task-center");
    await waitFor(() => expect(screen.getByTestId("nav-task-center")).not.toBeNull());
    expect(screen.getByTestId("nav-runs")).not.toBeNull();
    expect(screen.queryByTestId("nav-plans")).toBeNull();
    // 全部报告混排所有执行对象类型的结论，不随测试计划开关消失（那是执行域，不是计划域）。
    expect(screen.getByTestId("nav-reports")).not.toBeNull();
  });

  it("正对照：缓存里没有 false 时 nav-mock / nav-ui-elements 都在", async () => {
    global.fetch = vi.fn(async () => res(200, { items: [] })) as unknown as typeof fetch;
    setFlag("mock.enable", true);
    setFlag("ui.test", true);
    const { unmount } = renderShellAt("/api");
    await waitFor(() => expect(screen.getByTestId("nav-mock")).not.toBeNull());
    unmount();
    cleanup();
    renderShellAt("/ui/elements");
    expect(await screen.findByTestId("nav-ui-elements")).not.toBeNull();
  });

  it("设置页翻开关（PATCH 成功后的 prime）当场改掉导航，不用刷新页面", async () => {
    global.fetch = vi.fn(async () => res(200, { items: [] })) as unknown as typeof fetch;
    renderShellAt("/api");
    expect(await screen.findByTestId("nav-mock")).not.toBeNull();
    // ProjectSettingsTab 保存成功后做的那一件事：primeProjectApp(key, checked)
    setFlag("mock.enable", false);
    await waitFor(() => expect(screen.queryByTestId("nav-mock")).toBeNull(), { timeout: 2000 });
    expect(screen.getByTestId("nav-api")).not.toBeNull();   // 没被这次改动带走
  });
});

// 项目切换器的空下拉有两条来路：真的一个项目都没有 vs 这次没取到。
// .catch(() => undefined) 时代两条都露 antd 缺省的「暂无数据」——对正坐在项目里的人
// 说「你没有项目」，既自相矛盾又不给原因（文案不许比代码多说一句，也不许少说一句）。
describe("项目切换器的空下拉分两条来路（shell.tsx:110-127）", () => {
  /** 展开顶栏那只下拉：mousedown 到 selector 上（RequestEditor.test.tsx:49 同款）。 */
  function openSwitcher(): void {
    const sel = screen.getByTestId("project-switcher").querySelector(".ant-select-selector")!;
    fireEvent.mouseDown(sel);
  }

  it("取项目列表 500 → 下拉里是「项目列表没取到…」那句，antd 的「暂无数据」一个字不出现", async () => {
    global.fetch = vi.fn(async () => res(500, { code: "http_500", message: "服务开小差了", details: {} })) as unknown as typeof fetch;
    renderShell();
    await waitFor(() => expect(screen.getByTestId("project-switcher")).not.toBeNull());
    openSwitcher();
    expect(await screen.findByText(
      "项目列表没取到，可能是网络不通——当前项目照常可用，重新进入本页可重试", {}, { timeout: 2000 },
    )).not.toBeNull();
    expect(screen.queryByText("暂无数据")).toBeNull();
  });

  it("取成功但 0 个项目：仍画 antd 缺省「暂无数据」，不许蹭失败句（正对照）", async () => {
    useAuth.setState({ project: null }); // 真·没项目的人
    global.fetch = vi.fn(async () => res(200, { items: [] })) as unknown as typeof fetch;
    renderShell();
    await waitFor(() => expect(screen.getByTestId("project-switcher")).not.toBeNull());
    openSwitcher();
    // findAll：antd 的 Empty 同时画 SVG <title> 与 .ant-empty-description，两处各一份文案
    expect((await screen.findAllByText("暂无数据", {}, { timeout: 2000 })).length).toBeGreaterThan(0);
    expect(screen.queryByText(/项目列表没取到/)).toBeNull();
  });
});

describe("侧栏形态：一级模块平铺（2026-12-10 业主裁定「左侧是一级菜单，右侧 tab 是二级页面」）", () => {
  it("展开态是平铺的模块项：没有 submenu，二级项不在侧栏（在页签条上）", async () => {
    global.fetch = vi.fn(async () => res(200, { items: [READONLY_PROJECT] })) as unknown as typeof fetch;
    const { container } = renderShell();
    await waitFor(() => expect(screen.getByTestId("sider-toggle")).not.toBeNull());
    // 品牌区在**侧栏顶部**（业主 2026-12-10「logo 和一级菜单都在左侧」）。
    // 顶栏的 logo 槽 ProLayout 仍会渲染成一个空 div（headerTitleRender=false），由 CSS
    // 的 :empty 收掉——这里钉的是「槽里一个孩子都没有」，不是「节点不存在」。
    const toggle = screen.getByTestId("sider-toggle");
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle.closest(".ant-pro-sider")).not.toBeNull();
    expect(container.querySelector(".ant-pro-global-header-logo")?.childElementCount ?? 0).toBe(0);
    expect(toggle.querySelector(".tp-logo-mark")).not.toBeNull();
    const sider = container.querySelector(".ant-pro-sider")!;
    expect(sider.querySelectorAll(".ant-menu-submenu").length).toBe(0);
    // 侧栏项数 == 可见模块数（模块表是唯一真相，不各写一份 8）。
    expect(sider.querySelectorAll(".ant-menu-item").length).toBe(modulesFor(false, () => true).length);
    expect(sider.querySelector('[data-testid="nav-module-g-work"]')).not.toBeNull();
    // 二级项不在侧栏：nav-* 锚点跟着叶子搬到了页签条。
    expect(sider.querySelector('[data-testid="nav-home"]')).toBeNull();
  });

  it("点侧栏品牌区折叠：仍是这些模块项，只剩图标", async () => {
    global.fetch = vi.fn(async () => res(200, { items: [READONLY_PROJECT] })) as unknown as typeof fetch;
    const { container } = renderShell();
    await waitFor(() => expect(screen.getByTestId("sider-toggle")).not.toBeNull());
    fireEvent.click(screen.getByTestId("sider-toggle"));
    await waitFor(() => {
      expect(container.querySelector(".ant-pro-sider.ant-layout-sider-collapsed")).not.toBeNull();
    });
    const sider = container.querySelector(".ant-pro-sider")!;
    const items = sider.querySelectorAll(".ant-menu-item");
    expect(items.length).toBe(modulesFor(false, () => true).length);
    items.forEach((s) => expect(s.querySelector("svg")).not.toBeNull());
    // 折叠态不画标题（只剩 logo），根节点带类供 CSS 把顶栏让到 56px。
    expect(screen.queryByText("TestPilot")).toBeNull();
    expect(container.querySelector(".ant-pro-layout.tp-sider-collapsed")).not.toBeNull();
  });
});

// ── 顶栏内容（2026-12-10 业主裁定「顶部不要面包屑，换成 tab」） ──────────────
describe("顶栏内容：项目选择器 + 页签条，没有面包屑", () => {
  it("页签条与项目选择器都在顶栏同一行里，面包屑不再渲染", async () => {
    useAuth.setState({ user: USER, project: READONLY_PROJECT, ready: true });
    global.fetch = vi.fn(async () => res(200, { items: [READONLY_PROJECT] })) as unknown as typeof fetch;
    const { container } = renderShell();
    const bar = await screen.findByTestId("shell-tabs");
    const header = container.querySelector(".ant-pro-global-header")!;
    expect(header.contains(bar)).toBe(true);
    expect(header.contains(screen.getByTestId("project-switcher"))).toBe(true);
    // 面包屑整个组件已删（HeaderCrumbs.tsx 不在仓里），锚点也不许再出现。
    expect(screen.queryByTestId("header-crumbs")).toBeNull();
    // 右侧全局操作区仍在顶栏内（内容槽不能把 actions 挤出去）
    expect(header.contains(screen.getByTestId("shell-search"))).toBe(true);
  });

  it("配置类模块（项目管理/系统设置）里顶栏不画项目选择器与版本选择器", async () => {
    // 业主 2026-12-10：「为何项目管理和系统设置模块展示的时候，还是没有隐藏掉」。
    // 这两颗是**业务列表的筛选器**；配置页本身就在管项目与版本，再摆一个筛选框会误导。
    // 项目管理的子页（环境/版本）自己带页内项目选择框，从哪儿选都清楚。
    global.fetch = vi.fn(async () => res(200, { items: [READONLY_PROJECT] })) as unknown as typeof fetch;
    useAuth.setState({ user: USER, project: READONLY_PROJECT, ready: true });
    const { unmount } = renderShellAt("/settings");
    await screen.findByTestId("shell-tabs");
    expect(screen.queryByTestId("project-switcher")).toBeNull();
    expect(screen.queryByTestId("global-version")).toBeNull();
    unmount(); cleanup();
    // 正对照：业务模块里两颗都在（别把"隐藏"写成"永远不画"）
    renderShellAt("/api");
    await screen.findByTestId("shell-tabs");
    expect(screen.getByTestId("project-switcher")).not.toBeNull();
  });

  it("页签条固定段画的是当前模块的二级页（/ 属于工作台）", async () => {
    useAuth.setState({ user: USER, project: READONLY_PROJECT, ready: true });
    global.fetch = vi.fn(async () => res(200, { items: [READONLY_PROJECT] })) as unknown as typeof fetch;
    renderShell();
    const bar = await screen.findByTestId("shell-tabs");
    expect(bar.getAttribute("role")).toBe("tablist");
    expect(screen.getByTestId("nav-home")).not.toBeNull();
  });

  it("顶栏版本选择默认落在项目最新版，而不是「全部版本」（业主 2026-12-11）", async () => {
    // 版本候选到货晚于首帧：默认值必须等候选来了再落，且落在 latest 那条上。
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/project-version-options")) {
        return res(200, [
          { id: "v1", name: "1.0", latest: false },
          { id: "v2", name: "2.0", latest: true },
        ]);
      }
      return res(200, { items: [] });
    }) as unknown as typeof fetch;
    renderShellAt("/api");
    const box = await screen.findByTestId("global-version");
    await waitFor(() => {
      expect(box.querySelector(".ant-select-selection-item")?.textContent ?? "").toContain("2.0");
    });
    expect(useGlobalVersion.getState().versionId).toBe("v2");
  });

  it("用户清空成「全部版本」后，默认最新版不再把它顶回来", () => {
    // 默认只落一次：清空是显式选择，晚到的默认值不能覆盖它（否则下拉会自己跳回去）。
    useGlobalVersion.getState().bind(READONLY_PROJECT.id);
    useGlobalVersion.getState().applyDefault(READONLY_PROJECT.id, "v2");
    expect(useGlobalVersion.getState().versionId).toBe("v2");
    useGlobalVersion.getState().setVersion(null);
    useGlobalVersion.getState().applyDefault(READONLY_PROJECT.id, "v2");
    expect(useGlobalVersion.getState().versionId).toBeNull();
  });
});

// ── 顶栏铃铛接线（D329 / 审计 A1）────────────────────────────────────────
// 铃铛本体的形状由 InboxBell.test.tsx 测；这一组只测**接线**：
// 入口在不在顶栏、轮询是不是由壳层启动、卸载是不是把定时器停了。
// 这三件事在 InboxBell 自己的测试里永远测不到（它是独立渲染的），
// 而它们坏了的后果是「铃铛画在页脚」「切页就不更新」「每开一次页多一条定时器」。
describe("顶栏铃铛接线（D329）", () => {
  /** 按路径分流的 fetch 桩：未读数走盒子，其余仍是项目列表。返回调用次数的计数器。 */
  function stubInbox(unread: number) {
    const calls: string[] = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/notify-inbox/unread-count")) return res(200, { unread });
      return res(200, { items: [READONLY_PROJECT] });
    }) as unknown as typeof fetch;
    return calls;
  }

  beforeEach(() => { useInbox.setState({ unread: 0 }); });

  it("铃铛在顶栏操作区，数字来自壳层启动时那一次未读数请求", async () => {
    const calls = stubInbox(4);
    const { container } = renderShell();
    const bell = await screen.findByTestId("inbox-bell", {}, { timeout: 2000 });
    expect(await within(bell).findByText("4", {}, { timeout: 2000 })).not.toBeNull();
    // 在顶栏那一条 flex 行里（ProLayout 的 actionsRender），不是被塞进内容区。
    expect(container.querySelector(".ant-pro-global-header")!.contains(bell)).toBe(true);
    // 真发过请求：只断「画了 4」的话，把数字写死在组件里也能绿。
    expect(calls.filter((u) => u.includes("/notify-inbox/unread-count")).length).toBe(1);
  });

  it("卸载后定时器停表，重复挂载不叠加轮询", async () => {
    vi.useFakeTimers();
    try {
      const calls = stubInbox(1);
      const count = () => calls.filter((u) => u.includes("/notify-inbox/unread-count")).length;
      const first = renderShell();
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(count()).toBe(1); // 挂载立刻拉一次（不等满 30s）
      await act(async () => { await vi.advanceTimersByTimeAsync(INBOX_POLL_MS); });
      expect(count()).toBe(2); // 定时器确实在跑
      first.unmount();
      const atUnmount = count();
      await act(async () => { await vi.advanceTimersByTimeAsync(INBOX_POLL_MS * 3); });
      expect(count()).toBe(atUnmount); // 卸载后一次都不该再发
      const second = renderShell();
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const afterRemount = count();
      expect(afterRemount).toBe(atUnmount + 1); // 新壳自己拉一次
      await act(async () => { await vi.advanceTimersByTimeAsync(INBOX_POLL_MS); });
      // 上一世的定时器还在跑的话这里是 +2（两条 30s 表），那正是
      // useEffect(() => { initInboxPolling(); }, []) 丢掉 cleanup 的返回值后的形状。
      expect(count()).toBe(afterRemount + 1);
      second.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("W3 顶栏可访问性与快捷键", () => {
  it("折叠开关暴露 aria-expanded；Ctrl+B 切换侧栏并同步偏好", async () => {
    localStorage.removeItem("tp_sider_collapsed");
    global.fetch = vi.fn(async () => res(200, { items: [READONLY_PROJECT] })) as unknown as typeof fetch;
    renderShell();
    await waitFor(() => expect(screen.getByTestId("sider-toggle")).not.toBeNull());
    const toggle = screen.getByTestId("sider-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("false"));
    expect(localStorage.getItem("tp_sider_collapsed")).toBe("1");
    localStorage.removeItem("tp_sider_collapsed");
  });

  it("用户菜单与搜索触发框都是原生 button（不是只读输入框假装的）", async () => {
    global.fetch = vi.fn(async () => res(200, { items: [READONLY_PROJECT] })) as unknown as typeof fetch;
    renderShell();
    await waitFor(() => expect(screen.getByTestId("user-menu")).not.toBeNull());
    const userBtn = screen.getAllByTestId("user-menu").at(-1)!;
    expect(userBtn.tagName).toBe("BUTTON");
    expect(userBtn.getAttribute("aria-label")).toContain("用户菜单");
    // 搜索触发框：必须是 button。曾是 readOnly 的 Input，看着能打字、点开只是弹面板。
    const search = screen.getByTestId("shell-search");
    expect(search.tagName).toBe("BUTTON");
    expect(search.getAttribute("type")).toBe("button");
    expect(search.getAttribute("aria-label")).toContain("全局快捷查找");
    // 不再有可聚焦的输入域（假输入框退场的判定口径）
    expect(search.querySelector("input")).toBeNull();
  });
});

// G12：多页签栏挂在壳里。行为全在 shellTabs.test.tsx，这里只钉「接线」这一环——
// 组件写好却没挂进 shell 时，那边 20 条全绿（它们自己 render 的是裸 <ShellTabs />）。
describe("G12 多页签栏已挂进壳层内容区", () => {
  it("渲染出带壳层例外类的页签条，且当前地址已入栈", async () => {
    // 状态层是模块级单例 + sessionStorage，跨用例继承会让「几个页签」不确定。
    resetShellTabs();
    global.fetch = vi.fn(async () => res(200, { items: [READONLY_PROJECT] })) as unknown as typeof fetch;
    renderShell();
    const bar = await waitFor(() => {
      const el = screen.getByTestId("shell-tabs");
      expect(el).not.toBeNull();
      return el;
    });
    expect(bar.getAttribute("role")).toBe("tablist");
    // 这个类是 fillHeight 契约里「页根规则排除壳层 chrome」的钩子：类名一旦被改，
    // 栏会静默继承页根那套 grow + 滚动槽负 margin（styles.css:599 的 :not 说明）。
    expect(bar.classList.contains("tp-shell-tabs")).toBe(true);
    expect(screen.getByTestId("shell-tab-0")).not.toBeNull();
  });
});
