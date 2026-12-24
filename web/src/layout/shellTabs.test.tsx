// 模块页签条（G12 / D7 / §6.7）的契约钉。业主裁定（2026-12-10）：「如果做 tab，就把二级
// 菜单都放进来」——栏分两段，口径也分两层钉：
//  固定段（导航）：整排是当前模块的可见二级菜单 + 左端模块名；菜单落点**不进历史段**
//  （同一页两个入口、其中一个还能关，是不可理解的）；切模块整排换掉，不跨模块残留。
//  历史段（可关）：只有详情页/菜单外页入栈；关当前先右后左跳相邻，历史清空回落所属列表页。
//  状态层（shellTabsStore.ts）：关闭落账只在路由真到达目标时生效（改道不删页签）、
//  菜单落点 requestClose 恒 null、排除路径不动栈。
// 「打开 5 个页签不丢状态」的诚实口径钉在 ⓘ 文案上（第 15 条），不假装页内临时态能恢复。
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider, Modal } from "antd";
import zhCN from "antd/locale/zh_CN";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";

// matchMedia 桩同 shell.test.tsx:38-45（jsdom 没有；antd 响应式观察器会碰它）。
beforeAll(() => {
  vi.stubGlobal("matchMedia", vi.fn().mockImplementation((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => undefined, removeListener: () => undefined,
    addEventListener: () => undefined, removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })));
});
afterAll(() => { vi.unstubAllGlobals(); });

import ShellTabs from "./ShellTabs";
import { resetPageMeta, usePageMeta } from "./pageMeta";
import {
  isTabExcluded, registerTabGuard, requestClose, resetShellTabs, syncLocation, useShellTabsStore,
} from "./shellTabsStore";
import { usePilot } from "../agent/store";
import { antdThemeFor } from "../ui/antdTheme";

// 执行中心 6 项、测试跟踪 7 项、API 测试 8 项（navMenu 的 g-task / g-tracking / g-api）。
// I-1（2026-12-12）：g-task 改名「执行中心」，plans 移入 g-tracking，reports 改名「全部报告」。
// D620（2026-12-18）：g-task 末尾加「分享管理」⇒ 5→6 项，TRACK_TABS 6→7、API_TABS 7→8 是
// 同一批登记漏改的连带。这条测试的设计意图就是「侧栏加了项、页签条没跟着加」时它必须红
// （见下面那段注释），所以它红了不是误报，是名册变了 —— 改这里，不要改栏。
// 这里把整排菜单写死成期望值：栏读的就是那份名册，名册被改动时这条会红——那是**故意的**，
// 因为「侧栏加了项、页签条没跟着加」正是这次改版要消灭的那类不一致。
const TASK_TABS = ["任务中心", "运行记录", "全部报告", "分析", "定时任务", "分享管理"];
const TRACK_TABS = ["功能用例", "公共用例库", "用例评审", "测试计划", "计划报告", "缺陷管理", "测试管理首页"];
// G16：接口报告是 API 模块的第 8 个落点（在这之前漏加，导致固定段条数与断言全部错位）。
// D514：快捷调试（navMenu.tsx:55 /api-quick-debug）加进 g-api 后名册漏了它，固定段多 1 项
// 导致下面按 index 断言的 11 条一起红。补回名册顺序，与 navMenu 的 g-api 逐项一致。
const API_TABS = ["接口首页", "接口管理", "接口用例", "快捷调试", "同步源", "场景编排", "数据集", "API Mock", "接口报告"];

function Harness() {
  const nav = useNavigate();
  const loc = useLocation();
  return (
    <div>
      <ShellTabs />
      <div data-testid="loc">{loc.pathname + loc.search}</div>
      <button data-testid="go-reports" onClick={() => nav("/reports")} />
      <button data-testid="go-defects" onClick={() => nav("/defects")} />
      <button data-testid="go-scene" onClick={() => nav("/scene")} />
      <button data-testid="go-scene-7q" onClick={() => nav("/scene/7?x=1")} />
      <button data-testid="go-scene-7" onClick={() => nav("/scene/7")} />
      <button data-testid="go-scene-8" onClick={() => nav("/scene/8")} />
      <button data-testid="go-scene-9" onClick={() => nav("/scene/9")} />
      <button data-testid="go-login" onClick={() => nav("/login")} />
    </div>
  );
}

function renderAt(path: string) {
  return render(
    <ConfigProvider theme={antdThemeFor("light")} locale={zhCN}>
      <MemoryRouter initialEntries={[path]}>
        <Routes><Route path="*" element={<Harness />} /></Routes>
      </MemoryRouter>
    </ConfigProvider>,
  );
}

const locText = () => screen.getByTestId("loc").textContent;
const tabTitles = () => Array.from(document.querySelectorAll('[role="tab"]')).map((n) => n.textContent);
const selectedTitles = () => Array.from(document.querySelectorAll('[role="tab"][aria-selected="true"]'))
  .map((n) => n.textContent);
// 固定段占前面 N 个 index，历史段从 N 开始数；按标题找 index 比硬写数字耐得住菜单加项。

// Modal.confirm 静态弹窗与 Dropdown 弹层挂 body 独立 root，cleanup 管不到（口径同
// adbCases.test.tsx:122-126）；zustand 单例与 sessionStorage 跨用例必须复位。
function resetAll(): void {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root, .ant-dropdown").forEach((n) => n.remove());
  resetShellTabs();
  resetPageMeta();
  usePilot.setState({ open: false });
}
beforeEach(resetAll);
afterEach(resetAll);

describe("固定段：当前模块的二级菜单整排进栏", () => {
  it("列表页画出所属模块的全部菜单项（模块名由侧栏高亮说，条上不再重复）", async () => {
    renderAt("/reports");
    await screen.findByRole("tab", { name: "全部报告" });
    expect(tabTitles()).toEqual(TASK_TABS);
    // 2026-12-10 起条上没有模块名 chip：侧栏已经高亮当前模块，两处各说一次就是两套真相。
    expect(screen.queryByTestId("shell-tabs-module")).toBeNull();
  });

  it("当前地址对应的那一项高亮，且固定段一个关闭按钮都没有", async () => {
    renderAt("/reports");
    await screen.findByRole("tab", { name: "全部报告" });
    expect(selectedTitles()).toEqual(["全部报告"]);
    expect(document.querySelectorAll('[data-testid^="shell-tab-close-"]').length).toBe(0);
  });

  it("详情页只亮历史段那一条：固定段的所属列表不跟着亮（一个 tablist 只有一个选中）", async () => {
    renderAt("/scene/7");
    await screen.findByTestId("shell-tab-" + API_TABS.indexOf("场景编排"));
    expect(tabTitles().slice(0, API_TABS.length)).toEqual(API_TABS);
    expect(selectedTitles()).toEqual(["场景编排"]);            // 亮的是历史段那条 /scene/7
    expect(screen.getByTestId("shell-tab-" + API_TABS.length).getAttribute("title")).toBe("/scene/7");
    // 固定段的「场景编排」不被当成当前项：它指向列表页，点它必须真能跳转
    fireEvent.click(screen.getByTestId("shell-tab-" + API_TABS.indexOf("场景编排")));
    await waitFor(() => expect(locText()).toBe("/scene"));
  });

  it("切模块 = 整排换掉：不残留上一个模块的项，也不累积成两排", async () => {
    renderAt("/reports");
    await screen.findByRole("tab", { name: "全部报告" });
    fireEvent.click(screen.getByTestId("go-defects"));
    await waitFor(() => expect(tabTitles()).toEqual(TRACK_TABS));
    expect(screen.queryByTestId("shell-tabs-module")).toBeNull();
  });

  it("点固定段切页面；重复点当前项不产生任何导航", async () => {
    renderAt("/reports");
    await screen.findByRole("tab", { name: "运行记录" });
    fireEvent.click(screen.getByRole("tab", { name: "运行记录" }));
    await waitFor(() => expect(locText()).toBe("/runs"));
    // /runs 仍是执行中心的菜单落点：固定段没变样，历史段仍是空
    expect(tabTitles()).toEqual(TASK_TABS);
    expect(useShellTabsStore.getState().tabs).toEqual([]);
  });

  it("菜单落点绝不进历史段（同一页面不会有两个入口，其中一个还能关）", async () => {
    renderAt("/reports");
    await screen.findByRole("tab", { name: "全部报告" });
    fireEvent.click(screen.getByTestId("go-defects"));
    await waitFor(() => expect(locText()).toBe("/defects"));
    expect(useShellTabsStore.getState().tabs).toEqual([]);
    expect(document.querySelectorAll('[data-testid^="shell-tab-close-"]').length).toBe(0);
  });

  it("动作叶子画成不可关的项：点击开 Pilot 窗、地址不动", async () => {
    renderAt("/");
    await screen.findByRole("tab", { name: "Pilot 试验台" });
    fireEvent.click(screen.getByRole("tab", { name: "Pilot 试验台" }));
    expect(usePilot.getState().open).toBe(true);
    expect(locText()).toBe("/");
  });

  it("菜单外页（/me）没有固定段，只留一条**不可关**的当前页项", async () => {
    // 不编第二套名字：/me 不在菜单里，就没有"它属于哪个模块"的答案（currentKey 返回空是
    // 有意的，它不回落工作台）。这种页补一条当前页项，否则条上一条都不亮 = 不知道在哪。
    // 它**不可关**：没有可回的列表页，关掉它没有去处，那个叉就是废的（业主 2026-12-10
    // 对「脱裤子放屁」的关闭钮原话）。标题取 URL 尾段，宁可朴素。
    renderAt("/me");
    await screen.findByTestId("shell-tabs");
    expect(screen.queryByTestId("shell-tabs-module")).toBeNull();
    expect(tabTitles()).toEqual(["me"]);
    expect(screen.queryByTestId("shell-tab-close-0")).toBeNull();
    expect(screen.getByTestId("shell-tab-0").getAttribute("aria-selected")).toBe("true");
  });

  it("菜单外页的当前页项：PageHead 声明了同路径标题就用真标题，不显示 URL 尾段", async () => {
    // D800：/workbench/todo|focus|creation、/me 这些页面不在菜单里，只走 activeShown 兜底条目；
    // 兜底条目不进历史段，历史段那条「标题升级」effect 碰不到它 —— 标题必须在这里认 meta。
    usePageMeta.setState({ meta: { path: "/me", title: "个人中心" } });
    renderAt("/me");
    await screen.findByTestId("shell-tabs");
    expect(tabTitles()).toEqual(["个人中心"]);
  });
});

describe("历史段：本窗口打开过的页面（可关）", () => {
  it("详情入栈落在菜单后面，标题是菜单叶子名；竖线分隔两段", async () => {
    renderAt("/scene");
    await screen.findByTestId("shell-tab-" + API_TABS.indexOf("场景编排")); // 固定段那一项
    fireEvent.click(screen.getByTestId("go-scene-7"));
    await waitFor(() => expect(tabTitles()).toEqual([...API_TABS, "场景编排"]));
    // span[aria-hidden] 而不是 [aria-hidden]：Lucide 的 svg 自带 aria-hidden，用后者会误中图标。
    const sep = screen.getByTestId("shell-tabs").querySelector('span[aria-hidden="true"]');
    expect(sep).not.toBeNull();
  });

  it("地址含查询串，点页签原样回去；点固定段回列表", async () => {
    renderAt("/scene");
    await screen.findByTestId("shell-tab-" + API_TABS.indexOf("场景编排")); // 固定段那一项
    fireEvent.click(screen.getByTestId("go-scene-7q"));
    await waitFor(() => expect(tabTitles()).toEqual([...API_TABS, "场景编排"]));
    const i = API_TABS.length;
    expect(screen.getByTestId("shell-tab-" + i).getAttribute("title")).toBe("/scene/7?x=1");
    expect(screen.getByTestId("shell-tab-close-" + i)).toBeTruthy();
    fireEvent.click(screen.getByTestId("shell-tab-" + (API_TABS.indexOf("场景编排"))));
    await waitFor(() => expect(locText()).toBe("/scene"));
    fireEvent.click(screen.getByTestId("shell-tab-" + i));
    await waitFor(() => expect(locText()).toBe("/scene/7?x=1")); // 查询串跟着页签回来
  });

  it("关非当前页签：立删，地址不动", async () => {
    renderAt("/scene/7");
    await screen.findByTestId("shell-tab-" + API_TABS.indexOf("场景编排")); // 固定段那一项
    const i = API_TABS.length;
    fireEvent.click(screen.getByTestId("go-scene-8"));
    await waitFor(() => expect(tabTitles()).toEqual([...API_TABS, "场景编排", "场景编排"]));
    fireEvent.click(screen.getByTestId("shell-tab-" + (API_TABS.indexOf("场景编排")))); // 回列表
    await waitFor(() => expect(locText()).toBe("/scene"));
    fireEvent.click(screen.getByTestId("shell-tab-close-" + i)); // 关第 7 项（非当前）
    await waitFor(() => expect(tabTitles()).toEqual([...API_TABS, "场景编排"]));
    expect(locText()).toBe("/scene");
    expect(screen.getByTestId("shell-tab-" + i).getAttribute("title")).toBe("/scene/8");
  });

  it("关当前页签跳右侧相邻；没有右侧回落左侧", async () => {
    renderAt("/scene/7");
    await screen.findByTestId("shell-tab-" + API_TABS.indexOf("场景编排")); // 固定段那一项
    fireEvent.click(screen.getByTestId("go-scene-8"));
    await waitFor(() => expect(locText()).toBe("/scene/8"));
    // 历史序：场景编排(7)=/scene/7、场景编排(8)=/scene/8。切回左边那个再关 → 跳右边 8
    const i = API_TABS.length;
    fireEvent.click(screen.getByTestId("shell-tab-" + i));
    await waitFor(() => expect(locText()).toBe("/scene/7"));
    fireEvent.click(screen.getByTestId("shell-tab-close-" + i));
    await waitFor(() => expect(locText()).toBe("/scene/8"));
    await waitFor(() => expect(tabTitles()).toEqual([...API_TABS, "场景编排"]));
  });

  it("关最后一个历史页签回落所属列表页（/scene/7 → /scene），不是甩到工作台", async () => {
    renderAt("/scene/7");
    await screen.findByTestId("shell-tab-" + API_TABS.indexOf("场景编排")); // 固定段那一项
    fireEvent.click(screen.getByTestId("shell-tab-close-" + API_TABS.length));
    await waitFor(() => expect(locText()).toBe("/scene"));
    // 历史段空了，栏仍在：固定段是导航，不因为没历史就消失
    expect(tabTitles()).toEqual(API_TABS);
    expect(screen.queryByTestId(/^shell-tab-close-/i)).toBeNull();
  });

  it("注册过守卫的页签关闭先确认：取消则页签与地址都不动，确认才关", async () => {
    const off = registerTabGuard("/scene/9", () => true);
    renderAt("/scene/9");
    await screen.findByTestId("shell-tab-" + API_TABS.indexOf("场景编排")); // 固定段那一项
    const i = API_TABS.length;
    fireEvent.click(screen.getByTestId("shell-tab-close-" + i));
    await screen.findByText("该页面可能有未保存内容", { selector: ".ant-modal-confirm-title" });
    fireEvent.click(screen.getByText("留在页面"));
    // 不赌 rc-motion 的 leave 动画在 jsdom 里跑完（口径同 shell.test.tsx:67-70）：
    // 等一帧收尾后手动摘弹窗，验证的是「取消 = 页签与地址都不动」，不是弹窗节点消失。
    await new Promise((r) => setTimeout(r, 50));
    Modal.destroyAll();
    document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
    expect(tabTitles()).toEqual([...API_TABS, "场景编排"]); // 取消：页签没丢
    expect(locText()).toBe("/scene/9");                       // 取消：人还在原页
    // 再来一次，这回确认关闭 → 跳所属列表页并落账删除
    fireEvent.click(screen.getByTestId("shell-tab-close-" + i));
    await screen.findByText("该页面可能有未保存内容", { selector: ".ant-modal-confirm-title" });
    fireEvent.click(screen.getByText("仍要关闭"));
    await waitFor(() => expect(locText()).toBe("/scene"));
    await waitFor(() => expect(tabTitles()).toEqual(API_TABS));
    off();
  });

  it("守卫说没有未保存内容 → 不拦（确认不许变成永远的假确认）", async () => {
    const off = registerTabGuard("/scene/9", () => false);
    renderAt("/scene/9");
    await screen.findByTestId("shell-tab-" + API_TABS.indexOf("场景编排")); // 固定段那一项
    fireEvent.click(screen.getByTestId("shell-tab-close-" + API_TABS.length));
    await waitFor(() => expect(locText()).toBe("/scene"));
    expect(document.querySelector(".ant-modal-confirm")).toBeNull();
    off();
  });
});

describe("边界与恢复", () => {
  it("登录页/分享页不入栈（D7 第 4 条）", async () => {
    const { unmount } = renderAt("/login");
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByTestId("shell-tabs")).toBeNull();
    unmount(); resetShellTabs();
    const r2 = renderAt("/share/abc123");
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByTestId("shell-tabs")).toBeNull();
    r2.unmount(); resetShellTabs();
    // 栈里有页签时切去 /login：历史段原样留着，活动页签不跟到壳外（真应用里 /login 在壳外，
    // 这条栏根本不挂载；harness 还挂着它，所以钉的是账，不是栏的形状）
    renderAt("/scene/7");
    await screen.findByTestId("shell-tab-" + API_TABS.indexOf("场景编排")); // 固定段那一项
    fireEvent.click(screen.getByTestId("go-login"));
    await waitFor(() => expect(locText()).toBe("/login"));
    const st = useShellTabsStore.getState();
    expect(st.tabs.map((t) => t.key)).toEqual(["/scene/7"]);
    expect(st.activeKey).toBe("/scene/7");
  });

  it("组件重挂不丢栈：sessionStorage 持续落盘，重挂后集合还在", async () => {
    const { unmount } = renderAt("/scene");
    await screen.findByTestId("shell-tab-" + API_TABS.indexOf("场景编排")); // 固定段那一项
    fireEvent.click(screen.getByTestId("go-scene-7"));
    await waitFor(() => expect(locText()).toBe("/scene/7"));
    expect(sessionStorage.getItem("tp_shell_tabs")).toContain("/scene/7"); // 每次变更都落盘
    unmount(); // ≈ 刷新（进程内近似：内存还在，看的是「没散架」）
    renderAt("/scene"); // 地址是 /scene（刷新后活动页由地址栏说了算）
    await waitFor(() => expect(tabTitles()).toEqual([...API_TABS, "场景编排"]));
    expect(useShellTabsStore.getState().activeKey).toBe("/scene");
  });

  it("真·刷新水合：模块重新求值时从 sessionStorage 读回集合（菜单落点本就不该在里面）", async () => {
    syncLocation("/defects", "");  // 菜单落点且固定段画着它：不进历史
    syncLocation("/scene/7", "");  // 详情：进历史
    // 模拟真刷新：内存清零（persist 只在写路径调用，这里 setState 不覆写存储），
    // 再重新求值模块 —— loadInitial 从 sessionStorage 水合。
    useShellTabsStore.setState({ tabs: [], activeKey: "", pendingClose: null });
    vi.resetModules();
    const fresh = await import("./shellTabsStore");
    expect(fresh.useShellTabsStore.getState().tabs.map((t: { key: string }) => t.key))
      .toEqual(["/scene/7"]);
  });

  it("实体名升级：PageHead 报的标题盖过菜单名；路径不串味", async () => {
    renderAt("/scene/7");
    const i = API_TABS.length;
    await screen.findByTestId("shell-tab-" + i);
    act(() => { usePageMeta.getState().setMeta({ path: "/scene/7", title: "登录场景" }); });
    await waitFor(() => expect(screen.getByTestId("shell-tab-" + i).textContent).toBe("登录场景"));
    // 别的路径的元数据不许改这个页签（防串味口径同 HeaderCrumbs）
    act(() => { usePageMeta.getState().setMeta({ path: "/defects", title: "干扰标题" }); });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByTestId("shell-tab-" + i).textContent).toBe("登录场景");
    // 固定段的菜单名不受页面元数据影响（它是导航名册，不是某个实体的标题）
    expect(screen.getByTestId("shell-tab-" + API_TABS.indexOf("场景编排")).textContent).toBe("场景编排");
  });

  it("条尾不再有「查看全部 / 说明」两个钮（业主 2026-12-10：顶栏每一格都要有用）", async () => {
    renderAt("/reports");
    await screen.findByRole("tab", { name: "全部报告" });
    expect(screen.queryByTestId("shell-tabs-more")).toBeNull();
    expect(screen.queryByTestId("shell-tabs-note")).toBeNull();
  });

  it("跨模块打开详情：固定段换排，历史段留两条，都能直接点回", async () => {
    // 跨模块的落点归侧栏管，这条栏只画当前模块 + 打开过的页面。
    renderAt("/reports");
    await screen.findByRole("tab", { name: "全部报告" });
    fireEvent.click(screen.getByTestId("go-scene-7"));
    await waitFor(() => expect(locText()).toBe("/scene/7"));
    fireEvent.click(screen.getByTestId("go-scene-8"));
    await waitFor(() => expect(locText()).toBe("/scene/8"));
    expect(tabTitles()).toEqual([...API_TABS, "场景编排", "场景编排"]);
    // 历史段两条都能点回（原来靠「更多」下拉跳，现在直接点条上的项）
    const hist = API_TABS.length;
    fireEvent.click(screen.getByTestId("shell-tab-" + hist));
    await waitFor(() => expect(locText()).toBe("/scene/7"));
    // 跳去同模块另一个菜单项：两个 scene 历史仍在栏上（它们属于这个模块，账也没被清）
    fireEvent.click(screen.getByTestId("shell-tab-" + API_TABS.indexOf("数据集")));
    await waitFor(() => expect(locText()).toBe("/datasets"));
    expect(tabTitles()).toEqual([...API_TABS, "场景编排", "场景编排"]);
  });
});

describe("shellTabs 状态层（直调）", () => {
  it("关当前页签先挂账：路由没到达目标（被拦/改道）就不删页签", () => {
    syncLocation("/scene/7", "");
    const target = requestClose("/scene/7");
    expect(target).toBe("/scene"); // 历史清空 → 回落所属列表页
    expect(useShellTabsStore.getState().pendingClose?.key).toBe("/scene/7");
    // useBlocker 拦下跳转后用户改道去了别处（路由事件落在非目标地址）
    syncLocation("/defects", "");
    const st = useShellTabsStore.getState();
    expect(st.pendingClose).toBeNull();
    expect(st.tabs.some((t) => t.key === "/scene/7")).toBe(true); // 页签还在——没骗人
  });

  it("菜单落点 requestClose 恒为 null（不在历史段里，天然关不掉）", () => {
    syncLocation("/reports", "");
    expect(requestClose("/reports")).toBeNull();
    expect(useShellTabsStore.getState().pendingClose).toBeNull();
    expect(useShellTabsStore.getState().tabs).toEqual([]);
  });

  it("隐藏叶子也不进历史：它是模块里的页，不是打开的东西", () => {
    // 业主 2026-12-10：「页面中的功能，点击之后又他妈加到头部的 tab 中去了」——
    // 平台治理里的资源池/版本视图/模型配置这些 hidden 叶子，每点一张卡片就往顶栏长
    // 一个可关 tab。它们和 /reports 一样是 PATH_TO_KEY 命中的菜单页，一律不进历史；
    // 条上的"我在哪"由页签条补一条不可关的当前页项（ShellTabs 的 activeShown 兜底，
    // 不在这一层测）。
    syncLocation("/notify/channels", "");
    expect(useShellTabsStore.getState().tabs).toEqual([]);
    syncLocation("/reports", "");
    expect(useShellTabsStore.getState().tabs).toEqual([]);
    // 正对照：真详情页（/scene/7）仍进历史，别把这条修成「什么都不进」
    syncLocation("/scene/7", "");
    expect(useShellTabsStore.getState().tabs.map((t) => t.key)).toEqual(["/scene/7"]);
  });

  it("关当前那个历史页签跳右侧相邻，不会误回落列表页", () => {
    syncLocation("/scene/7", "");
    syncLocation("/scene/8", "");
    syncLocation("/scene/9", "");
    syncLocation("/scene/8", ""); // 绕回中间那个，让它成为当前页签（顺序不变：7、8、9）
    // 当前是 /scene/8（中间那个），它右侧还有 /scene/9 → 跳右邻，而不是回列表页
    expect(requestClose("/scene/8")).toBe("/scene/9");
  });

  it("关非当前页签不产生跳转（返回 null，删除当场落账）", () => {
    syncLocation("/scene/7", "");
    syncLocation("/scene/8", ""); // 当前在 8
    expect(requestClose("/scene/7")).toBeNull();
    const st = useShellTabsStore.getState();
    expect(st.tabs.map((t) => t.key)).toEqual(["/scene/8"]);
    expect(st.pendingClose).toBeNull();
  });

  it("排除路径：不入栈、不动活动页签", () => {
    expect(isTabExcluded("/login")).toBe(true);
    expect(isTabExcluded("/share/abc")).toBe(true);
    expect(isTabExcluded("/shared")).toBe(false); // 前缀判断按段来，别误伤近亲路径
    syncLocation("/scene/7", "");
    syncLocation("/share/abc", "");
    const st = useShellTabsStore.getState();
    expect(st.tabs.map((t) => t.key)).toEqual(["/scene/7"]);
    expect(st.activeKey).toBe("/scene/7");
  });

  it("同路径重访不重复堆页签，只刷新地址（查询串更新、标题保持实体名）", () => {
    syncLocation("/scene/7", "");
    syncLocation("/scene/7", "?x=1");
    const st = useShellTabsStore.getState();
    expect(st.tabs.length).toBe(1);
    expect(st.tabs[0].path).toBe("/scene/7?x=1");
  });
});
