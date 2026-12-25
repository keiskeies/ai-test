// SideTabs.tsx（页内左侧竖向页签）直挂单测。钉住这份组件自己会变的几件事，
// 不重测 antd：
//   · entries 为空 → 整块不渲染（连卡都不挂）；
//   · 默认选中第一项；点第二项才切（只渲染当前分区，切走的块从 DOM 摘掉）；
//   · 窄屏 Select 的选项与当前值跟随 active；
//   · group 分段：只在 group 变化处插 .tp-side-tab-group 标题，无 group 时不画；
//   · tab 的 aria-label 只取 title（desc 不进无障碍名）。
// matchMedia 桩抄 shared/listPagination.test.tsx（antd Select 裸 jsdom 会炸）。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import SideTabs from "./SideTabs";
import type { SideTabEntry } from "./SideTabs";

beforeEach(() => { cleanup(); localStorage.clear(); });
afterEach(() => {
  cleanup();
  document.querySelectorAll(".ant-dropdown, .ant-modal-root, .ant-modal-wrap, .ant-modal-confirm, .ant-select-dropdown")
    .forEach((n) => n.remove());
});

const ENTRIES: SideTabEntry[] = [
  { key: "a", title: "角色", node: <div>角色面板</div> },
  { key: "b", title: "权限", desc: "谁能看什么", node: <div>权限面板</div> },
  { key: "c", title: "通知", node: <div>通知面板</div> },
];

describe("SideTabs：选中与切换", () => {
  it("默认选中第一项；只渲染当前分区，其余块不挂", () => {
    render(<SideTabs entries={ENTRIES} ariaLabel="项目设置" />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(3);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(tabs[1].getAttribute("aria-selected")).toBe("false");
    expect(document.querySelector(".tp-side-body")).not.toBeNull();
    // 面板内容就是 active 的 node
    expect(document.body.textContent).toContain("角色面板");
    expect(document.body.textContent).not.toContain("权限面板");
  });

  it("点第二项切换：aria-selected 翻转，面板换内容", () => {
    render(<SideTabs entries={ENTRIES} ariaLabel="项目设置" />);
    const tabs = screen.getAllByRole("tab");
    fireEvent.click(tabs[1]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("false");
    expect(tabs[1].getAttribute("aria-selected")).toBe("true");
    expect(document.body.textContent).toContain("权限面板");
    expect(document.body.textContent).not.toContain("角色面板");
  });

  it("entries 为空 → 整块不渲染（连卡都不挂）", () => {
    const { container } = render(<SideTabs entries={[]} ariaLabel="空" />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
  });
});

describe("SideTabs：无障碍名与 testid", () => {
  it("tab 的 aria-label 只取 title（desc 不进名字）", () => {
    render(<SideTabs entries={ENTRIES} ariaLabel="项目设置" />);
    // 「权限」带 desc=「谁能看什么」，但读屏念出的名字必须只有两个字
    expect(screen.getByRole("tab", { name: "权限" })).not.toBeNull();
    // 用精确 name 查询：若 desc 混进 aria-label，getByRole(name:"权限") 会找不到
    expect(() => screen.getByRole("tab", { name: "谁能看什么" })).toThrow();
  });

  it("tabTestId 前缀拼出每枚页签的 testid；root testId 罩住整卡", () => {
    render(<SideTabs entries={ENTRIES} testId="st-card" tabTestId="st-tab" bodyTestId="st-body" ariaLabel="项目设置" />);
    expect(screen.getByTestId("st-card")).not.toBeNull();
    expect(screen.getByTestId("st-tab-a")).not.toBeNull();
    expect(screen.getByTestId("st-tab-b")).not.toBeNull();
    expect(screen.getByTestId("st-body")).not.toBeNull();
  });
});

describe("SideTabs：窄屏下拉与分段标题", () => {
  it("窄屏 Select 选项 = 全部条目、当前值 = active", async () => {
    render(<SideTabs entries={ENTRIES} ariaLabel="项目设置" />);
    const sel = document.querySelector(".tp-side-select") as HTMLElement;
    expect(sel).not.toBeNull();
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
    const contents = ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content";
    await waitFor(() => expect(document.querySelectorAll(contents).length).toBe(3));
    const labels = Array.from(document.querySelectorAll(contents)).map((n) => n.textContent);
    expect(labels).toContain("角色");
    expect(labels).toContain("权限");
    expect(labels).toContain("通知");
  });

  it("带 group 的条目：分段标题只画在 group 变化处，无 group 时不画", () => {
    const grouped: SideTabEntry[] = [
      { key: "g1", title: "基础", group: "基础配置", node: <div>基础</div> },
      { key: "g2", title: "成员", group: "基础配置", node: <div>成员</div> },
      { key: "g3", title: "审计", group: "安全", node: <div>审计</div> },
    ];
    render(<SideTabs entries={grouped} ariaLabel="设置" />);
    const groups = document.querySelectorAll(".tp-side-tab-group");
    expect(groups).toHaveLength(2);
    expect(groups[0].textContent).toBe("基础配置");
    expect(groups[1].textContent).toBe("安全");
    // 无 group 的条目不画分段标题
    const plain: SideTabEntry[] = ENTRIES;
    cleanup();
    render(<SideTabs entries={plain} ariaLabel="设置" />);
   expect(document.querySelectorAll(".tp-side-tab-group")).toHaveLength(0);
 });
});

// D846：可选 URL 深链。只有显式传 urlKey 的调用方（项目设置）进地址栏；
// 不传的平台治理仍是旧行为（地址栏不动，也不需要 Router 上下文）。
describe("SideTabs：?tab= 深链（D846）", () => {
  function Loc() { const l = useLocation(); return <div data-testid="loc">{l.search}</div>; }
  function renderLinked(initial: string) {
    return render(
      <MemoryRouter initialEntries={[initial]}>
        <SideTabs entries={ENTRIES} ariaLabel="项目设置" urlKey="tab" />
        <Loc />
      </MemoryRouter>,
    );
  }
  it("带 ?tab=b 直接进第二块；无参数默认第一块", () => {
    renderLinked("/settings?tab=b");
    expect(screen.getAllByRole("tab")[1].getAttribute("aria-selected")).toBe("true");
    expect(document.body.textContent).toContain("权限面板");
    cleanup();
    renderLinked("/settings");
    expect(screen.getAllByRole("tab")[0].getAttribute("aria-selected")).toBe("true");
    expect(document.body.textContent).toContain("角色面板");
  });
  it("点页签把 ?tab= 写回地址", () => {
    renderLinked("/settings");
    fireEvent.click(screen.getAllByRole("tab")[2]);
    expect(screen.getByTestId("loc").textContent).toContain("tab=c");
    expect(document.body.textContent).toContain("通知面板");
  });
  it("?tab= 非法值回落第一块，不空页也不报错", () => {
    renderLinked("/settings?tab=no-such");
    expect(screen.getAllByRole("tab")[0].getAttribute("aria-selected")).toBe("true");
    expect(document.body.textContent).toContain("角色面板");
  });
});
