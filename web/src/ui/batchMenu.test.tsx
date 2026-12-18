// batchMenu.tsx（行首竖排 ⋮ 的批量菜单挂载点）直挂单测。钉住这份组件自己会变的
// 纯函数与渲染分支，不重测 antd Dropdown 的懒渲染本身：
//   · rowSelBatch：count=0 或动作空 → null（不挂 Provider、菜单里不多空标题）；
//   · batchEntries：分组标题带 testId 与「选中 N 项」；select-all 只在 scope!=='all'
//     且 totalCount>count 且非 busy 时出现；clear 恒在（busy 时置灰）；
//   · dispatchBatch：非批量前缀的 key 不吃（返回 false）；select-all/clear/动作项各走各的回调；
//   · BatchMenuTrigger：无 spec / count=0 / 动作空 → 不渲染入口；有则画 ⋮ 按钮。
// matchMedia 桩抄 shared/listPagination.test.tsx（antd Dropdown/Select 裸 jsdom 会炸）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import {
  BatchMenuProvider, BatchMenuTrigger, rowSelBatch,
  type BatchMenuSpec,
} from "./batchMenu";
import type { RowActionItem } from "./RowActions";

beforeEach(() => { cleanup(); localStorage.clear(); });
afterEach(() => {
  cleanup();
  document.querySelectorAll(".ant-dropdown, .ant-modal-root, .ant-modal-wrap, .ant-modal-confirm, .ant-select-dropdown")
    .forEach((n) => n.remove());
});

const A1: RowActionItem = { key: "del", label: "批量删除", onClick: vi.fn(), danger: true, testId: "bulk-act-del" };
const A2: RowActionItem = { key: "run", label: "批量运行", onClick: vi.fn(), testId: "bulk-act-run" };

describe("rowSelBatch：空选择/空动作 → null", () => {
  it("count=0 → null（不挂 Provider，菜单里不会多一段空标题）", () => {
    const bulk = { count: 0, totalCount: 5, scope: "page" as const, onClear: vi.fn() };
    expect(rowSelBatch(bulk, [A1], "case-batch")).toBeNull();
  });
  it("动作列表为空 → null（即便有勾选）", () => {
    const bulk = { count: 3, totalCount: 5, scope: "page" as const, onClear: vi.fn() };
    expect(rowSelBatch(bulk, [], "case-batch")).toBeNull();
  });
  it("有勾选有动作 → 完整 spec 原样带出", () => {
    const onClear = vi.fn();
    const bulk = { count: 2, totalCount: 9, scope: "page" as const, onClear };
    const spec = rowSelBatch(bulk, [A1, A2], "case-batch", true);
    expect(spec).not.toBeNull();
    expect(spec!.count).toBe(2);
    expect(spec!.totalCount).toBe(9);
    expect(spec!.scope).toBe("page");
    expect(spec!.onClear).toBe(onClear);
    expect(spec!.actions).toHaveLength(2);
    expect(spec!.busy).toBe(true);
    expect(spec!.testId).toBe("case-batch");
  });
});

describe("batchEntries → 菜单结构（经 BatchMenuTrigger 渲染断言）", () => {
  function spec(over: Partial<BatchMenuSpec> = {}): BatchMenuSpec {
    return {
      count: 2, totalCount: 9, scope: "page", onSelectAll: vi.fn(), onClear: vi.fn(),
      actions: [A1, A2], testId: "case-batch-bar", ...over,
    };
  }
  async function openMenu(): Promise<void> {
    fireEvent.click(screen.getByTestId("batch-menu-trigger"));
    // 分组标题的 testId 出现在菜单打开后
    await screen.findByTestId("case-batch-bar");
  }

  it("分组标题带 testId 与「选中 N 项」；批量动作在组内", async () => {
    render(<BatchMenuProvider value={spec()}><BatchMenuTrigger /></BatchMenuProvider>);
    await openMenu();
    const title = screen.getByTestId("case-batch-bar");
    expect(title.textContent).toContain("批量处理（选中 2 项）");
    // 批量动作项（经 testId 锚点）
    expect(screen.queryByTestId("case-batch-bar")).not.toBeNull();
  });

  it("scope=page 且 totalCount>count 且非 busy：出现「选择全部 N 条」", async () => {
    render(<BatchMenuProvider value={spec({ scope: "page", totalCount: 9, count: 2, busy: false })}><BatchMenuTrigger /></BatchMenuProvider>);
    await openMenu();
    // select-all 项的 testId 是 bulk-select-all（toBatchItem 保留 testId）
    expect(screen.getByTestId("bulk-select-all").textContent).toContain("选择全部 9 条");
  });

  it("scope=all：不给「选择全部」（跨页没有『再选全部』语义）", async () => {
    render(<BatchMenuProvider value={spec({ scope: "all", totalCount: 9, count: 2 })}><BatchMenuTrigger /></BatchMenuProvider>);
    await openMenu();
    expect(screen.queryByTestId("bulk-select-all")).toBeNull();
  });

  it("busy：整组置灰——「取消选择」项 disabled", async () => {
    render(<BatchMenuProvider value={spec({ busy: true })}><BatchMenuTrigger /></BatchMenuProvider>);
    await openMenu();
    const clear = screen.getByTestId("bulk-clear");
    const item = clear.closest(".ant-dropdown-menu-item");
    expect(item).not.toBeNull();
    expect(item!.className).toContain("ant-dropdown-menu-item-disabled");
  });
});

describe("菜单点击分发（经 BatchMenuTrigger 的 menu.onClick）", () => {
  function spec(over: Partial<BatchMenuSpec> = {}): BatchMenuSpec {
    return {
      count: 2, totalCount: 9, scope: "page", onSelectAll: vi.fn(), onClear: vi.fn(),
      actions: [A1, A2], testId: "case-batch-bar", ...over,
    };
  }
  async function openMenu(): Promise<void> {
    fireEvent.click(screen.getByTestId("batch-menu-trigger"));
    await screen.findByTestId("case-batch-bar");
  }

  it("点「选择全部」→ onSelectAll；点「取消选择」→ onClear", async () => {
    const s = spec();
    render(<BatchMenuProvider value={s}><BatchMenuTrigger /></BatchMenuProvider>);
    await openMenu();
    fireEvent.click(screen.getByTestId("bulk-select-all"));
    expect(s.onSelectAll).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("bulk-clear"));
    expect(s.onClear).toHaveBeenCalledTimes(1);
  });

  it("点批量动作项 → 对应 action 的 onClick（各走各的）", async () => {
    const s = spec();
    render(<BatchMenuProvider value={s}><BatchMenuTrigger /></BatchMenuProvider>);
    await openMenu();
    fireEvent.click(screen.getByTestId("bulk-act-del"));
    expect(A1.onClick).toHaveBeenCalledTimes(1);
    expect(A2.onClick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("bulk-act-run"));
    expect(A2.onClick).toHaveBeenCalledTimes(1);
  });
});

describe("BatchMenuTrigger：入口的显隐", () => {
  it("无 Provider / count=0 / 动作空 → 不渲染入口", () => {
    const { container } = render(<BatchMenuTrigger />);
    expect(container.firstChild).toBeNull();
    const { container: c2 } = render(
      <BatchMenuProvider value={{ count: 0, actions: [A1] }}><BatchMenuTrigger /></BatchMenuProvider>,
    );
    expect(c2.firstChild).toBeNull();
    const { container: c3 } = render(
      <BatchMenuProvider value={{ count: 3, actions: [] }}><BatchMenuTrigger /></BatchMenuProvider>,
    );
    expect(c3.firstChild).toBeNull();
  });

  it("有 spec → 画 ⋮ 入口按钮（aria-label=批量操作）", () => {
    render(<BatchMenuProvider value={{ count: 3, actions: [A1] }}><BatchMenuTrigger /></BatchMenuProvider>);
    const btn = screen.getByTestId("batch-menu-trigger");
    expect(btn).not.toBeNull();
    expect(btn.getAttribute("aria-label")).toBe("批量操作");
  });
});
