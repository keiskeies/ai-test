// 全局多页签（G12 / D7 / §6.7）的契约钉。口径分两层：
//  UI 层（ShellTabs）：列表页固定一个不可关页签、列表→列表原位替换、详情按 pathname
//  开可关页签且查询串跟着走、关当前页签先右后左跳相邻、注册守卫的页先确认后取消不关、
//  /login 与 /share 不入栈、刷新从 sessionStorage 恢复、实体名升级、ⓘ 诚实边界文案。
//  状态层（shellTabsStore.ts）：关闭落账只在路由真的到达目标时生效（改道不删页签）、
//  固定页签 requestClose 恒 null、排除路径不动栈。
// 「打开 5 个页签不丢状态」的诚实口径钉在 ⓘ 文案上（第 13 条），不假装页内临时态能恢复。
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
import { antdThemeFor } from "../ui/antdTheme";

function Harness() {
  const nav = useNavigate();
  const loc = useLocation();
  return (
    <div>
      <ShellTabs />
      <div data-testid="loc">{loc.pathname + loc.search}</div>
      <button data-testid="go-reports" onClick={() => nav("/reports")} />
      <button data-testid="go-defects" onClick={() => nav("/defects")} />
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

// Modal.confirm 静态弹窗与 Dropdown 弹层挂 body 独立 root，cleanup 管不到（口径同
// adbCases.test.tsx:122-126）；zustand 单例与 sessionStorage 跨用例必须复位。
function resetAll(): void {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root, .ant-dropdown").forEach((n) => n.remove());
  resetShellTabs();
  resetPageMeta();
}
beforeEach(resetAll);
afterEach(resetAll);

describe("ShellTabs UI 层", () => {
  it("列表页占一个不可关页签，标题取菜单叶子名", async () => {
    renderAt("/reports");
    await screen.findByTestId("shell-tab-0");
    expect(screen.getByTestId("shell-tab-0").textContent).toBe("报告中心");
    expect(screen.queryByTestId("shell-tab-close-0")).toBeNull(); // 固定页签不可关
  });

  it("列表 → 列表原位替换：全站只留一个固定页签", async () => {
    renderAt("/reports");
    await screen.findByTestId("shell-tab-0");
    fireEvent.click(screen.getByTestId("go-defects"));
    await waitFor(() => expect(tabTitles()).toEqual(["缺陷管理"]));
    expect(screen.queryByTestId("shell-tab-close-0")).toBeNull();
  });

  it("详情开可关页签；地址含查询串，点页签原样回去", async () => {
    renderAt("/reports");
    await screen.findByTestId("shell-tab-0");
    fireEvent.click(screen.getByTestId("go-scene-7q"));
    await waitFor(() => expect(tabTitles()).toEqual(["报告中心", "场景编排"]));
    expect(screen.getByTestId("shell-tab-1").getAttribute("title")).toBe("/scene/7?x=1");
    expect(screen.getByTestId("shell-tab-close-1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("shell-tab-0"));
    await waitFor(() => expect(locText()).toBe("/reports"));
    fireEvent.click(screen.getByTestId("shell-tab-1"));
    await waitFor(() => expect(locText()).toBe("/scene/7?x=1")); // 查询串跟着页签回来
  });

  it("关非当前页签：立删，地址不动", async () => {
    renderAt("/reports");
    await screen.findByTestId("shell-tab-0");
    fireEvent.click(screen.getByTestId("go-scene-7"));
    await waitFor(() => expect(locText()).toBe("/scene/7"));
    fireEvent.click(screen.getByTestId("shell-tab-0")); // 回列表，scene 页签变成非当前
    await waitFor(() => expect(locText()).toBe("/reports"));
    fireEvent.click(screen.getByTestId("shell-tab-close-1"));
    await waitFor(() => expect(tabTitles()).toEqual(["报告中心"]));
    expect(locText()).toBe("/reports");
  });

  it("关当前页签跳右侧相邻；没有右侧回落左侧", async () => {
    renderAt("/defects");
    await screen.findByTestId("shell-tab-0");
    fireEvent.click(screen.getByTestId("go-scene-7"));
    await waitFor(() => expect(locText()).toBe("/scene/7"));
    fireEvent.click(screen.getByTestId("go-scene-8"));
    await waitFor(() => expect(locText()).toBe("/scene/8"));
    // 页签序：缺陷管理(0) 场景编排7(1) 场景编排8(2)。切回中间那个再关 → 跳右侧 8
    fireEvent.click(screen.getByTestId("shell-tab-1"));
    await waitFor(() => expect(locText()).toBe("/scene/7"));
    fireEvent.click(screen.getByTestId("shell-tab-close-1"));
    await waitFor(() => expect(locText()).toBe("/scene/8"));
    await waitFor(() => expect(tabTitles()).toEqual(["缺陷管理", "场景编排"]));
  });

  it("只剩一个可关页签时关闭回落根路径（根是列表页，成为新固定页签）", async () => {
    renderAt("/scene/7");
    await screen.findByTestId("shell-tab-0");
    fireEvent.click(screen.getByTestId("shell-tab-close-0"));
    await waitFor(() => expect(locText()).toBe("/"));
    await waitFor(() => expect(tabTitles()).toEqual(["项目与工作台"]));
    expect(screen.queryByTestId("shell-tab-close-0")).toBeNull();
  });

  it("注册过守卫的页签关闭先确认：取消则页签与地址都不动，确认才关", async () => {
    const off = registerTabGuard("/scene/9", () => true);
    renderAt("/defects");
    await screen.findByTestId("shell-tab-0");
    fireEvent.click(screen.getByTestId("go-scene-9"));
    await waitFor(() => expect(locText()).toBe("/scene/9"));
    fireEvent.click(screen.getByTestId("shell-tab-close-1"));
    await screen.findByText("该页面可能有未保存内容", { selector: ".ant-modal-confirm-title" });
    fireEvent.click(screen.getByText("留在页面"));
    // 不赌 rc-motion 的 leave 动画在 jsdom 里跑完（口径同 shell.test.tsx:67-70）：
    // 等一帧收尾后手动摘弹窗，验证的是「取消 = 页签与地址都不动」，不是弹窗节点消失。
    await new Promise((r) => setTimeout(r, 50));
    Modal.destroyAll();
    document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
    expect(tabTitles()).toEqual(["缺陷管理", "场景编排"]); // 取消：页签没丢
    expect(locText()).toBe("/scene/9");                     // 取消：人还在原页
    // 再来一次，这回确认关闭 → 跳相邻并落账删除
    fireEvent.click(screen.getByTestId("shell-tab-close-1"));
    await screen.findByText("该页面可能有未保存内容", { selector: ".ant-modal-confirm-title" });
    fireEvent.click(screen.getByText("仍要关闭"));
    await waitFor(() => expect(locText()).toBe("/defects"));
    await waitFor(() => expect(tabTitles()).toEqual(["缺陷管理"]));
    off();
  });

  it("守卫说没有未保存内容 → 不拦（确认不许变成永远的假确认）", async () => {
    const off = registerTabGuard("/scene/9", () => false);
    renderAt("/defects");
    await screen.findByTestId("shell-tab-0");
    fireEvent.click(screen.getByTestId("go-scene-9"));
    await waitFor(() => expect(locText()).toBe("/scene/9"));
    fireEvent.click(screen.getByTestId("shell-tab-close-1"));
    await waitFor(() => expect(locText()).toBe("/defects"));
    expect(document.querySelector(".ant-modal-confirm")).toBeNull();
    off();
  });

  it("登录页/分享页不入栈（D7 第 4 条）", async () => {
    const { unmount } = renderAt("/login");
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByTestId("shell-tabs")).toBeNull();
    unmount(); resetShellTabs();
    const r2 = renderAt("/share/abc123");
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByTestId("shell-tabs")).toBeNull();
    r2.unmount(); resetShellTabs();
    // 栈里有页签时切去 /login：栈原样保留，活动页签不跟到壳外
    const r3 = renderAt("/reports");
    await screen.findByTestId("shell-tab-0");
    fireEvent.click(screen.getByTestId("go-login"));
    await waitFor(() => expect(locText()).toBe("/login"));
    expect(tabTitles()).toEqual(["报告中心"]);
  });

  it("组件重挂不丢栈：sessionStorage 持续落盘，重挂后集合还在", async () => {
    const { unmount } = renderAt("/reports");
    await screen.findByTestId("shell-tab-0");
    fireEvent.click(screen.getByTestId("go-scene-7"));
    await waitFor(() => expect(locText()).toBe("/scene/7"));
    expect(sessionStorage.getItem("tp_shell_tabs")).toContain("/scene/7"); // 每次变更都落盘
    unmount(); // ≈ 刷新（进程内近似：内存还在，看的是「没散架」）
    renderAt("/reports"); // 地址是 /reports（刷新后活动页由地址栏说了算）
    await waitFor(() => expect(tabTitles()).toEqual(["报告中心", "场景编排"]));
    expect(useShellTabsStore.getState().activeKey).toBe("/reports");
  });

  it("真·刷新水合：模块重新求值时从 sessionStorage 读回集合（活动页留给地址定夺）", async () => {
    syncLocation("/defects");
    syncLocation("/scene/7");
    // 模拟真刷新：内存清零（persist 只在写路径调用，这里 setState 不覆写存储），
    // 再重新求值模块 —— loadInitial 从 sessionStorage 水合。
    useShellTabsStore.setState({ tabs: [], activeKey: "", pendingClose: null });
    vi.resetModules();
    const fresh = await import("./shellTabsStore");
    expect(fresh.useShellTabsStore.getState().tabs.map((t: { key: string }) => t.key))
      .toEqual(["/defects", "/scene/7"]);
  });

  it("实体名升级：PageHead 报的标题盖过菜单名；路径不串味", async () => {
    renderAt("/scene/7");
    await screen.findByTestId("shell-tab-0");
    act(() => { usePageMeta.getState().setMeta({ path: "/scene/7", title: "登录场景" }); });
    await waitFor(() => expect(screen.getByTestId("shell-tab-0").textContent).toBe("登录场景"));
    // 别的路径的元数据不许改这个页签（防串味口径同 HeaderCrumbs）
    act(() => { usePageMeta.getState().setMeta({ path: "/defects", title: "干扰标题" }); });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByTestId("shell-tab-0").textContent).toBe("登录场景");
  });

  it("ⓘ 上写着诚实边界：恢复的是地址（含筛选参数），不吹页内临时状态", async () => {
    renderAt("/reports");
    const note = await screen.findByTestId("shell-tabs-note");
    fireEvent.mouseOver(note);
    fireEvent.mouseEnter(note);
    await waitFor(() => {
      const tip = document.querySelector(".ant-tooltip:not(.ant-tooltip-hidden) .ant-tooltip-inner");
      expect(tip?.textContent).toContain("地址栏仍是唯一真相");
      expect(tip?.textContent).toContain("不跨页签保留");
    }, { timeout: 4000 });
  });

  it("页签挤爆兜底：右端下拉列出全部页签并能跳转", async () => {
    renderAt("/reports");
    await screen.findByTestId("shell-tab-0");
    fireEvent.click(screen.getByTestId("go-scene-7"));
    await waitFor(() => expect(locText()).toBe("/scene/7"));
    fireEvent.click(screen.getByTestId("go-scene-8"));
    await waitFor(() => expect(locText()).toBe("/scene/8"));
    fireEvent.click(screen.getByTestId("shell-tabs-more"));
    const dd = await waitFor(() => document.querySelector(".ant-dropdown:not(.ant-dropdown-hidden)"));
    expect(dd).not.toBeNull();
    expect(dd!.querySelectorAll(".ant-dropdown-menu-item").length).toBe(3);
    const home = Array.from(dd!.querySelectorAll(".ant-dropdown-menu-item")).find((n) => n.textContent?.includes("报告中心"));
    fireEvent.click(home!);
    await waitFor(() => expect(locText()).toBe("/reports"));
  });
});

describe("shellTabs 状态层（直调）", () => {
  it("关当前页签先挂账：路由没到达目标（被拦/改道）就不删页签", () => {
    syncLocation("/reports");
    syncLocation("/scene/7");
    const target = requestClose("/scene/7");
    expect(target).toBe("/reports");
    expect(useShellTabsStore.getState().pendingClose?.key).toBe("/scene/7");
    // useBlocker 拦下跳转后用户改道去了别处（路由事件落在非目标地址）
    syncLocation("/defects");
    const st = useShellTabsStore.getState();
    expect(st.pendingClose).toBeNull();
    expect(st.tabs.some((t) => t.key === "/scene/7")).toBe(true); // 页签还在——没骗人
  });

  it("固定列表页签 requestClose 恒为 null（关不掉就不是删除问题）", () => {
    syncLocation("/reports");
    expect(requestClose("/reports")).toBeNull();
    expect(useShellTabsStore.getState().pendingClose).toBeNull();
  });

  it("排除路径：不入栈、不动活动页签", () => {
    expect(isTabExcluded("/login")).toBe(true);
    expect(isTabExcluded("/share/abc")).toBe(true);
    expect(isTabExcluded("/shared")).toBe(false); // 前缀判断按段来，别误伤近亲路径
    syncLocation("/reports");
    syncLocation("/share/abc");
    const st = useShellTabsStore.getState();
    expect(st.tabs.map((t) => t.key)).toEqual(["/reports"]);
    expect(st.activeKey).toBe("/reports");
  });

  it("同路径重访不重复堆页签，只刷新地址（查询串更新、标题保持实体名）", () => {
    syncLocation("/scene/7");
    syncLocation("/scene/7", "?x=1");
    const st = useShellTabsStore.getState();
    expect(st.tabs.length).toBe(1);
    expect(st.tabs[0].path).toBe("/scene/7?x=1");
  });
});
