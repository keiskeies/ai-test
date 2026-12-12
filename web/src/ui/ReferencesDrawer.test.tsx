// 查看引用抽屉（F-10）四态：引用存在 / 无引用 / 部分不可读 / 加载失败（含重试）。
// fetch 在 global 上收口（Attachments.test.tsx 同款桩法），api/client.ts 走真链路，
// 这样 URL 口径（/api/v1/references?object_type=&object_id=）也被钉住而不只是组件内桩。
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// antd Table 的响应式列在 jsdom 里要 matchMedia（ApiRelationsTab.test.tsx 同款桩）。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ReferencesDrawer from "./ReferencesDrawer";

const calls: string[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

let handler: (url: string) => Response = () => resp(200, { groups: [] });

beforeEach(() => {
  calls.length = 0;
  handler = () => resp(200, { groups: [] });
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    return handler(url);
  }) as unknown as typeof fetch;
});
afterEach(cleanup);

const PLAN_ITEM = {
  id: "p1", name: "回归计划一号", status: "in_progress", project_name: "电商平台",
  last_run: { status: "passed", at: "2026-12-01T03:24:05+00:00" },
};
const SCEN_ITEM = {
  id: "s9", name: "下单主链路", status: "active", project_name: null,
  last_run: null,
};

describe("ReferencesDrawer（F-10）", () => {
  it("请求口径：GET /api/v1/references?object_type=&object_id=（契约逐字）", async () => {
    render(<ReferencesDrawer open onClose={() => {}} objectType="api_definition" objectId="d 1" />);
    await waitFor(() => expect(calls.length).toBe(1));
    // id 里带空格 → URLSearchParams 编码成 %20（不许裸拼 query）
    expect(calls[0]).toBe("/api/v1/references?object_type=api_definition&object_id=d+1");
  });

  it("引用存在：只画非空页签、落在第一个；列全；「打开」是新页签 hash 链", async () => {
    handler = () => resp(200, { groups: [
      // 后端即便乱序回，前端也按固定五类序排；total=0 的 review 不出现。
      { kind: "scenario", total: 1, readable: true, items: [SCEN_ITEM] },
      { kind: "plan", total: 1, readable: true, items: [PLAN_ITEM] },
      { kind: "review", total: 0, readable: true, items: [] },
    ] });
    render(<ReferencesDrawer open onClose={() => {}} objectType="api_definition" objectId="d1" />);
    // 落在第一个有内容的页签 = plan（固定序里在 scenario 之前）
    const planTab = await screen.findByTestId("references-tab-plan");
    expect(planTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("references-tab-scenario")).toBeTruthy();
    expect(screen.queryByTestId("references-tab-review")).toBeNull(); // 空页签不显示
    // plan 页签内容：名称/状态/项目/最近执行都画上
    expect(screen.getByText("回归计划一号")).toBeTruthy();
    expect(screen.getByText("电商平台")).toBeTruthy();
    // 状态中文化走 STATUSES（passed → 通过）；最近执行时刻按 Asia/Shanghai 换算
    expect(screen.getByText("通过")).toBeTruthy();
    expect(screen.getByText(/2026-12-01 11:24/)).toBeTruthy();
    // 「打开」= 新页签 + hash 路由 + noopener
    const open = screen.getByTestId("references-row-open") as HTMLAnchorElement;
    expect(open.getAttribute("href")).toBe("#/plans/p1");
    expect(open.getAttribute("target")).toBe("_blank");
    expect(open.getAttribute("rel")).toContain("noopener");
    // 切页签：scenario 的 last_run=null 画 —（不是「未执行」也不是一串假时刻）
    fireEvent.click(screen.getByTestId("references-tab-scenario"));
    await waitFor(() => expect(screen.getByText("下单主链路")).toBeTruthy());
    expect(screen.getAllByText("-").length).toBeGreaterThan(0);
  });

  it("自动化用例页签：没有子类型字段 → 不画「打开」（宁缺毋假门）", async () => {
    handler = () => resp(200, { groups: [
      { kind: "auto_case", total: 1, readable: true,
        items: [{ id: "u1", name: "登录用例", status: "active", project_name: "P", last_run: null }] },
    ] });
    render(<ReferencesDrawer open onClose={() => {}} objectType="api_definition" objectId="d1" />);
    await screen.findByText("登录用例");
    expect(screen.queryByTestId("references-row-open")).toBeNull();
  });

  it("无引用：诚实口径整句「没有被任何对象引用」", async () => {
    handler = () => resp(200, { groups: [{ kind: "plan", total: 0, readable: true, items: [] }] });
    render(<ReferencesDrawer open onClose={() => {}} objectType="scenario" objectId="s1" />);
    const empty = await screen.findByTestId("references-empty");
    expect(empty.textContent).toContain("没有被任何对象引用");
  });

  it("部分不可读：只报数量不报名字；可读组照常显示", async () => {
    handler = () => resp(200, { groups: [
      { kind: "defect", total: 2, readable: false }, // 后端契约：不给 items
      { kind: "plan", total: 1, readable: true, items: [PLAN_ITEM] },
    ] });
    render(<ReferencesDrawer open onClose={() => {}} objectType="api_definition" objectId="d1" />);
    await screen.findByTestId("references-tab-plan");
    fireEvent.click(screen.getByTestId("references-tab-defect"));
    const lock = await screen.findByTestId("references-unreadable");
    // N 来自后端 total；名字一个都不许出现（出现即是编造）
    expect(lock.textContent).toContain("有 2 个对象引用它，你没有读权限");
    expect(lock.textContent).not.toContain("回归");
  });

  it("未知 kind：页签垫底并用原始 code（宁可生码，不可撒谎）", async () => {
    handler = () => resp(200, { groups: [
      { kind: "wat_thing", total: 1, readable: true,
        items: [{ id: "w1", name: "怪东西", status: "active", project_name: null, last_run: null }] },
    ] });
    render(<ReferencesDrawer open onClose={() => {}} objectType="api_definition" objectId="d1" />);
    const tab = await screen.findByTestId("references-tab-wat_thing");
    expect(tab.textContent).toContain("wat_thing");
  });

  it("加载失败：error 空态 + 重试成功转好；重试按钮真的重新发请求", async () => {
    let fail = true;
    handler = () => {
      if (fail) return resp(500, { code: "boom", message: "炸了" });
      return resp(200, { groups: [{ kind: "plan", total: 1, readable: true, items: [PLAN_ITEM] }] });
    };
    render(<ReferencesDrawer open onClose={() => {}} objectType="api_definition" objectId="d1" />);
    const err = await screen.findByTestId("references-error");
    expect(err.textContent).toContain("引用信息没加载出来");
    fail = false; // 桩修好：重试这一发走正常腿（不翻这个开关，重试永远 500）
    fireEvent.click(screen.getByTestId("references-retry"));
    await waitFor(() => expect(screen.getByText("回归计划一号")).toBeTruthy());
    expect(calls.length).toBe(2); // 第一次 + 重试各一发
  });

  it("快速切对象：旧请求的回包不许装进新对象的抽屉（竞态作废）", async () => {
    let releaseA: ((v: unknown) => void) | null = null;
    handler = (url) => {
      if (url.includes("object_id=a")) {
        return {
          ok: true, status: 200,
          json: () => new Promise((res) => { releaseA = res; }),
        } as unknown as Response;
      }
      return resp(200, { groups: [{ kind: "plan", total: 1, readable: true,
        items: [{ id: "pb", name: "B 的引用", status: "in_progress", project_name: null, last_run: null }] }] });
    };
    const { rerender } = render(
      <ReferencesDrawer open onClose={() => {}} objectType="scenario" objectId="a" />);
    await waitFor(() => expect(calls.length).toBe(1));
    rerender(<ReferencesDrawer open onClose={() => {}} objectType="scenario" objectId="b" />);
    await screen.findByText("B 的引用");
    // A 的回包现在才落地——必须被作废：抽屉里出现的还得是 B。
    // （releaseA 的赋值发生在 Promise 回调里，CFA 看不见，调用处要显式放宽类型；
    //   真没赋上就是 null，下面一发调用会直接 TypeError 报红，不会假绿。）
    const release = releaseA as ((v: unknown) => void) | null;
    expect(release).toBeTruthy();
    release?.({ groups: [{ kind: "plan", total: 1, readable: true,
      items: [{ id: "pa", name: "A 的引用", status: "in_progress", project_name: null, last_run: null }] }] });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText("A 的引用")).toBeNull();
    expect(screen.getByText("B 的引用")).toBeTruthy();
  });

  it("抽屉关闭再打开会重新取数（引用关系是实时事实，不缓存）", async () => {
    const { rerender } = render(
      <ReferencesDrawer open onClose={() => {}} objectType="scenario" objectId="s1" />);
    await waitFor(() => expect(calls.length).toBe(1));
    rerender(<ReferencesDrawer open={false} onClose={() => {}} objectType="scenario" objectId="s1" />);
    rerender(<ReferencesDrawer open onClose={() => {}} objectType="scenario" objectId="s1" />);
    await waitFor(() => expect(calls.length).toBe(2));
  });
});
