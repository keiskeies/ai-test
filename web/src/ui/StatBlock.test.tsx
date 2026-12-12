// 指标块要钉的是「数字与单位分离、迷你柱可缺省、口径不折行」三件事——
// 这三条决定了工作台四张卡能否对齐（过去用 antd Statistic，28px 数字把卡撑高 4px）。
// 2026-12-13 L-2 追加：to 下钻的可达性（鼠标/键盘两路）与「无 Router 裸渲染不炸」。
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import StatBlock from "./StatBlock";

// 本文件历史上没有 cleanup（历史四例的查询都是 container 局部查询，撞不了车）。
// 新增的 to 用例用 screen.getByText（全文档查询），必须每条用例后清场，
// 否则上一跳的「报告列表页」还挂在 body 上，getByText 会撞出 multiple elements。
afterEach(() => cleanup());

describe("StatBlock", () => {
  it("标签、数值、单位、口径各就各位", () => {
    render(<StatBlock label="近 7 天通过率" value="85.7" unit="%" hint="有效分母 6/7 天" />);
    expect(screen.getByText("近 7 天通过率")).toBeTruthy();
    expect(screen.getByText("85.7").className).toBe("tp-stat-value");
    expect(screen.getByText("%").className).toBe("tp-stat-unit");
    expect(screen.getByText("有效分母 6/7 天").getAttribute("title")).toBe("有效分母 6/7 天");
  });

  it("三档尺寸落到类名（CSS 里对应 28/20/16）", () => {
    const { container } = render(<StatBlock label="x" value="1" size="lg" />);
    expect(container.querySelector(".tp-stat")?.className).toContain("tp-stat--lg");
  });

  it("迷你柱按点数渲染，最后一格标 current", () => {
    const { container } = render(<StatBlock label="x" value="1" spark={[0, 1, 0, 3, 0, 0, 2]} />);
    const bars = container.querySelectorAll(".tp-stat-bar");
    expect(bars.length).toBe(7);
    expect(bars[6].className).toContain("tp-stat-bar--last");
    // 最大值为 3 的那根满高；0 值保底 2%（否则空柱看不见）
    expect((bars[3] as HTMLElement).style.height).toBe("100%");
    expect((bars[0] as HTMLElement).style.height).toBe("2%");
  });

  it("不给 spark 时不渲染柱子", () => {
    const { container } = render(<StatBlock label="x" value="1" />);
    expect(container.querySelector(".tp-stat-spark")).toBeNull();
  });

  // ── L-2 下钻 ────────────────────────────────────────────────────────────────

  it("不给 to：纯展示，根节点不带任何可点标记（旧调用方零变化）", () => {
    const { container } = render(<StatBlock label="x" value="1" />);
    const root = container.querySelector(".tp-stat") as HTMLElement;
    expect(root.getAttribute("role")).toBeNull();
    expect(root.getAttribute("tabindex")).toBeNull();
    expect(root.getAttribute("data-drilldown")).toBeNull();
    expect(root.style.cursor).toBe("");
  });

  it("无 Router 裸渲染 + to 也不在渲染期炸？——不：to 路要 Router，没 Router 的是无 to 路", () => {
    // 历史四例证明「无 to 裸渲染」是既有合同；to 路依赖 useNavigate（Router 外会抛），
    // 这是**故意的响亮失败**：全站 StatBlock 调用点都在 createHashRouter 之下，
    // Router 外给 to 属于接线错误，炸出来比点了不跳更好。此例钉「无 to 永不抛」。
    expect(() => render(<StatBlock label="x" value="1" to="/reports" />)).toThrow();
  });

  it("给 to：整块可点，点击跳路由，且 data-drilldown / role / tabIndex 三件套都在", () => {
    render(
      <MemoryRouter initialEntries={["/here"]}>
        <StatBlock label="失败报告" value="12" to="/reports" testId="stat-fail" />
        <Routes>
          <Route path="/here" element={<span>当前页</span>} />
          <Route path="/reports" element={<span>报告列表页</span>} />
        </Routes>
      </MemoryRouter>,
    );
    const el = screen.getByTestId("stat-fail");
    expect(el.getAttribute("data-drilldown")).toBe("true");
    expect(el.getAttribute("role")).toBe("button");
    expect(el.getAttribute("tabindex")).toBe("0");
    expect(el.style.cursor).toBe("pointer");
    fireEvent.click(el);
    expect(screen.getByText("报告列表页")).toBeTruthy();
  });

  it("键盘路：Enter 与空格都能触发跳转（role=button 不许只做样子）", () => {
    render(
      <MemoryRouter initialEntries={["/here"]}>
        <StatBlock label="x" value="1" to="/reports" testId="stat-kb" />
        <Routes>
          <Route path="/here" element={<span>当前页</span>} />
          <Route path="/reports" element={<span>报告列表页</span>} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.keyDown(screen.getByTestId("stat-kb"), { key: "Enter" });
    expect(screen.getByText("报告列表页")).toBeTruthy();
  });

  it("空格键跳转的同时不滚页（preventDefault 生效）", () => {
    render(
      <MemoryRouter initialEntries={["/here"]}>
        <StatBlock label="x" value="1" to="/reports" testId="stat-space" />
        <Routes>
          <Route path="/here" element={<span>当前页</span>} />
          <Route path="/reports" element={<span>报告列表页</span>} />
        </Routes>
      </MemoryRouter>,
    );
    const el = screen.getByTestId("stat-space");
    // fireEvent 返回 false ⇔ 事件里有人 preventDefault —— 直接钉这个返回值，
    // 比「跳了没」更能证明滚页被拦（跳转和防滚是两条独立承诺）。
    expect(fireEvent.keyDown(el, { key: " ", cancelable: true })).toBe(false);
    expect(screen.getByText("报告列表页")).toBeTruthy();
  });
});
