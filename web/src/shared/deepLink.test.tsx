/**
 * L-4 跨页落地不丢上下文：深链定位与「返回按来源」的契约。
 *
 * 这里钉的是**判断本身**，不是某个页面的渲染：`pickDeepLinkHit` / `backTarget` 是纯函数，
 * `useRowDeepLink` 用 renderHook 直接喂行与 loading —— 组件渲染测不到「旧行还在屏上时
 * 来了新定位意图」这种时序（它要卡在两次取数之间的一帧），而那一帧正是谎的藏身处。
 * 组件那一侧的接线（CaseList 的翻页/横幅、性能报告的返回钮）在
 * `CaseList.deep.test.tsx` 与 `performanceReport.test.tsx` 里钉。
 */
import { describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { backTarget, pickDeepLinkHit, useRowDeepLink } from "./deepLink";

interface Row { id: string }
const rowsOf = (...ids: string[]): Row[] => ids.map((id) => ({ id }));

describe("pickDeepLinkHit：只认已加载行", () => {
  const FIVE = rowsOf("a", "b", "c", "d", "e");
  it("带的 id 在行里 → 返回它本身", () => {
    expect(pickDeepLinkHit(FIVE, "c")).toBe("c");
  });
  it("带的 id 不在行里 / 没带 / 行还没到 → 一律 null（绝不编一行出来）", () => {
    expect(pickDeepLinkHit(FIVE, "zz")).toBeNull();
    expect(pickDeepLinkHit(FIVE, null)).toBeNull();
    expect(pickDeepLinkHit(FIVE, "")).toBeNull();
    expect(pickDeepLinkHit([], "a")).toBeNull();
  });
});

describe("backTarget：来源必须由入口明说，且要对上名单", () => {
  const ALLOWED = ["/performance-reports", "/performance-cases"];
  it("入口声明过的来源 → 回它", () => {
    expect(backTarget("performance-reports", ALLOWED, "/performance-cases")).toBe("/performance-reports");
    expect(backTarget("/performance-cases", ALLOWED, "/x")).toBe("/performance-cases");
  });
  it("首尾斜杠的不同写法是同一个去处", () => {
    expect(backTarget("/performance-reports/", ALLOWED, "/x")).toBe("/performance-reports");
  });
  it("没声明 / 声明了个名单外的串 → 退回默认去处（不拿用户可改的地址拼跳转）", () => {
    expect(backTarget(null, ALLOWED, "/performance-cases")).toBe("/performance-cases");
    expect(backTarget("", ALLOWED, "/performance-cases")).toBe("/performance-cases");
    // 名单外 = 名单外。这一条挡的是「?from=任意串」被人拿去把别人送去 catch-all
    expect(backTarget("/settings", ALLOWED, "/performance-cases")).toBe("/performance-cases");
    expect(backTarget("../../etc", ALLOWED, "/performance-cases")).toBe("/performance-cases");
  });
});

describe("useRowDeepLink：认行、翻页一次、结论跟着当前行走", () => {
  it("命中：返回该 id，并把索引交给 onHit（客户端翻页靠它切页码）", async () => {
    const onHit = vi.fn();
    const { result } = renderHook(({ rows }) => useRowDeepLink({ target: "c3", rows, onHit }),
      { initialProps: { rows: rowsOf("c1", "c2", "c3", "c4") } });
    await waitFor(() => expect(result.current.hitId).toBe("c3"));
    expect(onHit).toHaveBeenCalledTimes(1);
    expect(onHit).toHaveBeenCalledWith("c3", 2);
    expect(result.current.missed).toBe(false);
  });

  it("没带定位意图 → 全静默：不认、不说没找到", async () => {
    const onHit = vi.fn();
    const { result } = renderHook(({ rows }) => useRowDeepLink({ target: null, rows, onHit }),
      { initialProps: { rows: rowsOf("c1") } });
    // 给一轮微任务让它有机会犯错，然后要求它什么都没做
    await waitFor(() => expect(result.current.hitId).toBeNull());
    expect(onHit).not.toHaveBeenCalled();
    expect(result.current.missed).toBe(false);
  });

  it("取数在途一律不结算（含旧行还挂在屏上时带来的新意图）", async () => {
    // 这一条是 L-4 唯一的时序命门：换接口时 load 依赖 def.id 重取
    // （api/CaseList.tsx:374），旧行此刻还在 dataSource 里。
    // 拿旧行认新意图 = 把上一个接口的某一行标成「你要找的这条」。
    const { result, rerender } = renderHook(
      ({ rows, loading }: { rows: Row[]; loading: boolean }) =>
        useRowDeepLink({ target: "c9", rows, loading }),
      { initialProps: { rows: rowsOf("c9", "c1"), loading: true } });
    await Promise.resolve();
    expect(result.current.hitId).toBeNull();
    expect(result.current.missed).toBe(false);
    // 落地：新行里没有它 → 此刻才可以说「不在这一批里」
    rerender({ rows: rowsOf("c1", "c2"), loading: false });
    await waitFor(() => expect(result.current.missed).toBe(true));
    expect(result.current.hitId).toBeNull();
  });

  it("空列表不判「没找到」：那时该说话的是空态", async () => {
    const { result } = renderHook(({ rows }) => useRowDeepLink({ target: "c9", rows }),
      { initialProps: { rows: [] as Row[] } });
    await Promise.resolve();
    expect(result.current.missed).toBe(false);
    expect(result.current.hitId).toBeNull();
  });

  it("翻页每 target 只做一次：用户自己翻到第 3 页后不许被拽回去", async () => {
    const onHit = vi.fn();
    const { rerender } = renderHook(({ rows }) => useRowDeepLink({ target: "c1", rows, onHit }),
      { initialProps: { rows: rowsOf("c1", "c2") } });
    await waitFor(() => expect(onHit).toHaveBeenCalledTimes(1));
    // 同一条用例，后续取数换了三批行（含行内编辑后的新数组身份）
    rerender({ rows: rowsOf("c1", "c3") });
    rerender({ rows: rowsOf("c1", "c4") });
    rerender({ rows: rowsOf("c1", "c5") });
    await waitFor(() => expect(onHit).toHaveBeenCalledTimes(1));
  });

  it("结论跟着当前行走：那条用例后来不在行里了，高亮必须撤掉", async () => {
    const { result, rerender } = renderHook(({ rows }) => useRowDeepLink({ target: "c2", rows }),
      { initialProps: { rows: rowsOf("c1", "c2") } });
    await waitFor(() => expect(result.current.hitId).toBe("c2"));
    // 它被回收了 / 被筛掉了 —— 继续亮着就是指着一条不存在的关系
    rerender({ rows: rowsOf("c1", "c3") });
    await waitFor(() => expect(result.current.hitId).toBeNull());
    expect(result.current.missed).toBe(true);
  });

  it("换一个 target 就重新结算，并再交一次翻页意图", async () => {
    const onHit = vi.fn();
    const { result, rerender } = renderHook(
      ({ target, rows }: { target: string; rows: Row[] }) => useRowDeepLink({ target, rows, onHit }),
      { initialProps: { target: "c1", rows: rowsOf("c1", "c2") } });
    await waitFor(() => expect(result.current.hitId).toBe("c1"));
    rerender({ target: "c2", rows: rowsOf("c1", "c2") });
    await waitFor(() => expect(result.current.hitId).toBe("c2"));
    expect(onHit).toHaveBeenCalledTimes(2);
    expect(onHit).toHaveBeenLastCalledWith("c2", 1);
  });

  it("滚动只做一次：同一批行反复落地不抢用户的滚动位置", async () => {
    // jsdom 没实现 scrollIntoView（原型上根本没这个属性），补一个可计数的桩：
    // 钉的是「调了几次、找的是不是那个节点」，真实滚动距离只能在真浏览器量（AGENTS.md §6）。
    const spy = vi.fn();
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
    const host = document.createElement("div");
    host.setAttribute("data-row-id", "c2");
    document.body.appendChild(host);
    proto.scrollIntoView = spy;
    try {
      const { rerender } = renderHook(({ rows }) => useRowDeepLink({ target: "c2", rows }),
        { initialProps: { rows: rowsOf("c1", "c2") } });
      await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
      rerender({ rows: rowsOf("c1", "c2", "c3") });
      rerender({ rows: rowsOf("c2") });
      await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
      // 找的是那条带 data-row-id 的行，不是随便第一个节点
      expect((spy.mock.instances as unknown[])[0]).toBe(host);
    } finally {
      delete proto.scrollIntoView;
      host.remove();
    }
  });
});
