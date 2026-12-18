// D553：用例依赖图谱抽屉（RelationGraphDrawer）直接挂载单测。此前只有详情页消费链
// 顺手点到 rg-drawer/rg-empty，本体这条零测试 import 的生产文件没被接走（债单 ①）。
// 钉的是「同一份关系的另一种画法」：relations → 前置/当前/后置 三层节点 + 边、
// 空态/加载态/错误态三态不混、elk 挂了回落三列纵排不白屏、导出序列化 SVG。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { message } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

// D553：抽屉渲染真 @xyflow/react，需要 xyflow 的两件 jsdom 垫片（与 functionalCaseDetail.test
// 同款口径）：ResizeObserver 量容器/节点尺寸、DOMMatrixReadOnly 解析 viewport transform。
// 本文件不断言任何几何，只需要挂载不炸。
class FakeResizeObserver { observe(): void {} unobserve(): void {} disconnect(): void {} }
(globalThis as Record<string, unknown>).ResizeObserver = FakeResizeObserver;
class FakeDOMMatrixReadOnly { m22 = 1; constructor(_css?: string) {} }
(window as unknown as Record<string, unknown>).DOMMatrixReadOnly = FakeDOMMatrixReadOnly;

// downloadBlob 走这两个 jsdom 没实现的 API（导出图片用）。
URL.createObjectURL = vi.fn(() => "blob:fake") as unknown as typeof URL.createObjectURL;
URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL;

import RelationGraphDrawer from "./RelationGraphDrawer";
import type { CaseRelations } from "../../api/functional";

const calls: { url: string; method: string }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

const REL: CaseRelations = {
  predecessors: [{ relation_id: "r1", case: { id: "c9", num: 9, name: "前置用例" },
    relation_type: "predecessor" }],
  successors: [{ relation_id: "r2", case: { id: "c8", num: 8, name: "后置用例" },
    relation_type: "successor" }],
};

function mockBackend(opts: { relations?: CaseRelations; fail?: boolean } = {}): void {
  global.fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: (_init?.method ?? "GET").toUpperCase() });
    if (/\/functional-cases\/c1\/relations/.test(url)) {
      if (opts.fail) return resp(500, { code: "boom", message: "炸了" });
      return resp(200, opts.relations ?? { predecessors: [], successors: [] });
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
}

function renderDrawer(props: { relations?: CaseRelations; fail?: boolean; caseName?: string } = {}) {
  mockBackend({ relations: props.relations, fail: props.fail });
  const onClose = vi.fn();
  const view = render(
    <RelationGraphDrawer open projectId="p1" caseId="c1"
      caseName={props.caseName ?? "登录成功"} onClose={onClose} />);
  return { ...view, onClose };
}

beforeEach(() => { calls.length = 0; localStorage.clear(); message.destroy(); });
afterEach(() => { cleanup(); message.destroy(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
describe("D553 依赖图谱抽屉：三层图与三态", () => {
  it("有前后置：画前置/当前/后置三节点，图例计数对，URL 带 project_id", async () => {
    renderDrawer({ relations: REL });
    await screen.findByTestId("rg-drawer");
    await screen.findByTestId("rg-canvas");
    await waitFor(() => expect(screen.getByTestId("rg-node-pre-0")).toBeTruthy());
    expect(screen.getByTestId("rg-node-cur").textContent).toContain("登录成功");
    expect(screen.getByTestId("rg-node-post-0").textContent).toContain("后置用例");
    expect(screen.getByText("前置 1")).toBeTruthy();
    expect(screen.getByText("后置 1")).toBeTruthy();
    const relCall = calls.find((c) => c.url.includes("/functional-cases/c1/relations"));
    expect(relCall).toBeTruthy();
    expect(relCall!.url).toContain("project_id=p1");
  });

  it("没有关系：诚实空态「当前没有前后置关系」，不画节点不摆假门", async () => {
    renderDrawer();
    await screen.findByTestId("rg-empty");
    expect(screen.getByTestId("rg-empty").textContent).toContain("当前没有前后置关系");
    expect(screen.queryByTestId("rg-node-cur")).toBeNull();
    expect(screen.queryByText("前置 1")).toBeNull();
  });

  it("加载未完成：画「图谱加载中…」占位，不闪空态", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((res) => { release = res; });
    global.fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: "GET" });
      if (/\/functional-cases\/c1\/relations/.test(url)) { await gate; return resp(200, REL); }
      throw new Error("未 mock: " + url);
    }) as unknown as typeof fetch;
    render(<RelationGraphDrawer open projectId="p1" caseId="c1" caseName="登录成功" onClose={() => undefined} />);
    expect(screen.getByTestId("rg-loading").textContent).toBe("图谱加载中…");
    expect(screen.queryByTestId("rg-node-cur")).toBeNull();
    release();
    await waitFor(() => expect(screen.getByTestId("rg-node-cur")).toBeTruthy());
  });

  it("取数失败：错误态「不代表没有关系」+ 重试把手，重试后出图", async () => {
    let failFirst = true;
    global.fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: "GET" });
      if (/\/functional-cases\/c1\/relations/.test(url)) {
        if (failFirst) { failFirst = false; return resp(500, { code: "boom", message: "x" }); }
        return resp(200, REL);
      }
      throw new Error("unmocked: " + url);
    }) as unknown as typeof fetch;
    render(<RelationGraphDrawer open projectId="p1" caseId="c1" caseName="登录成功" onClose={() => undefined} />);
    await screen.findByTestId("rg-error");
    expect(screen.getByTestId("rg-error").textContent).toContain("不代表没有关系");
    // antd <Button> 对两字文案会在字间插空格（DOM 里是「重 试」），用正则容忍。
    const actions = screen.getByTestId("rg-error").querySelector(".tp-empty-actions");
    const retryBtn = within(actions as HTMLElement).getByText(/重\s*试/).closest("button");
    fireEvent.click(retryBtn as HTMLButtonElement);
    await waitFor(() => expect(screen.getByTestId("rg-node-cur")).toBeTruthy());
    expect(screen.queryByTestId("rg-error")).toBeNull();
  });

  it("导出图片：画布已出 svg → 序列化落盘（downloadBlob 走 createObjectURL）", async () => {
    renderDrawer({ relations: REL });
    await screen.findByTestId("rg-canvas");
    await waitFor(() => expect(screen.getByTestId("rg-node-cur")).toBeTruthy());
    fireEvent.click(screen.getByTestId("rg-export"));
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalled());
    expect(URL.revokeObjectURL).toHaveBeenCalled();
  });

  it("关闭按钮走 onClose", async () => {
    const { onClose } = renderDrawer({ relations: REL });
    await screen.findByTestId("rg-drawer");
    fireEvent.click(screen.getByTestId("rg-cancel"));
    expect(onClose).toHaveBeenCalled();
  });

  it("只有后置没有前置：照样画两节点，图例只数后置", async () => {
    renderDrawer({ relations: { predecessors: [], successors: [
      { relation_id: "r2", case: { id: "c8", num: 8, name: "后置用例" }, relation_type: "successor" },
] } });
    await screen.findByTestId("rg-drawer");
    await waitFor(() => expect(screen.getByTestId("rg-node-post-0")).toBeTruthy());
    expect(screen.getByTestId("rg-node-cur")).toBeTruthy();
    expect(screen.queryByTestId("rg-node-pre-0")).toBeNull();
    expect(screen.getByText("后置 1")).toBeTruthy();
  });

});

describe("D553 依赖图谱抽屉：elk 回落", () => {
  it("elk 挂掉 → 回落左中右三列纵排，节点齐全不白屏", async () => {
    mockBackend({ relations: REL });
    vi.resetModules();
    let elkCalls = 0;
    vi.doMock("elkjs/lib/elk.bundled.js", () => ({
      default: class DeadELK {
        async layout(): Promise<never> { elkCalls++; throw new Error("elk is dead"); }
      },
    }));
    const mod = await import("./RelationGraphDrawer");
    const Drawer = mod.default;
    render(<Drawer open projectId="p1" caseId="c1" caseName="登录成功" onClose={() => undefined} />);
    await screen.findByTestId("rg-drawer");
    await waitFor(() => expect(elkCalls).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getByTestId("rg-node-cur")).toBeTruthy());
    expect(screen.getByTestId("rg-node-pre-0")).toBeTruthy();
    expect(screen.getByTestId("rg-node-post-0")).toBeTruthy();
    expect(screen.queryByTestId("rg-error")).toBeNull();
    vi.doUnmock("elkjs/lib/elk.bundled.js");
    vi.resetModules();
  });

});
