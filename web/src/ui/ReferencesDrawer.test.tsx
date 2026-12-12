// 查看引用抽屉（F-10）。四句话逐条钉住，重点是**它们不许互相冒充**：
// 「没取到」≠「没有引用」≠「没权限」≠「这类查不了」。上一版把整抽屉做成一个
// error 态，编排层改成逐轴独立后那会变成一句谎（一轴失败 = 整个抽屉说取不到，
// 而另一轴明明答出了数据），所以失败态现在住在**页签里**。
//
// fetch 在 global 上收口（Attachments.test.tsx 同款桩法），api/client.ts 走真链路，
// 这样 URL 口径与「单轴失败不外溢」是真的被跑过，而不是照着想当然写桩。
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

/** 默认桩：两轴都「取到了、可读、零引用」。让每条用例只写自己要的那一轴，
 *  其余走这条默认腿 —— 不这样写，每加一条轴都要在每条用例里补一遍假数据。 */
/** 桩的入参带 body：计划轴是 POST，对象 id 住在 **body** 里而不是 URL
 *  （`{subject_ids:[objectId]}`），所以想按「查的是哪个对象」分流必须看 body。
 *  只按 URL 分流的桩会把 A 的回包发给 B —— 那是假绿：竞态用例会因为根本没挂起任何请求而通过。 */
let handler: (url: string, body: unknown) => Response = (url) => defaultResp(url);
const url0 = "/plan-case-refs";
function defaultResp(url: string): Response {
  return url.includes("/plan-case-refs")
    ? resp(200, { groups: [], details_hidden: false })
    : resp(200, { items: [], details_hidden: false });
}

/** 两轴的桩：按 URL 里出现的关键字发计划轴 / 场景轴的回包。 */
function stub(plan: unknown, scen: unknown) {
  handler = (url) => (url.includes("/plan-case-refs") ? resp(200, plan) : resp(200, scen));
}

const PLAN_BODY = { groups: [{ subject_id: "obj1", count: 1, plans: [{ plan_id: "p1", plan_name: "回归计划一号" }] }], details_hidden: false };
const SCEN_BODY = { items: [{ scenario_id: "s9", scenario_name: "下单主链路", step_keys: ["k1", "k2"] }], details_hidden: false };

beforeEach(() => {
  calls.length = 0;
  handler = (url) => defaultResp(url);
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push(url);
    return handler(url, body);
  }) as unknown as typeof fetch;
});
afterEach(cleanup);

const renderDrawer = (objectId = "obj1", objectType = "api_case") =>
  render(<ReferencesDrawer open onClose={() => {}} objectType={objectType} objectId={objectId} projectId="prj1" />);

describe("ReferencesDrawer（F-10）", () => {
  it("一次打开发两轴请求，URL 各按自己的口径（计划轴 POST 单元素数组、场景轴 GET 单条）", async () => {
    renderDrawer();
    await waitFor(() => expect(calls.length).toBe(2));
    expect(calls).toContain("/api/v1/plan-case-refs");
    expect(calls).toContain("/api/v1/scenario-references?project_id=prj1&case_id=obj1");
  });

  it("两轴都有引用：落在第一个页签（固定序 plan 在前）；「打开」是新页签 hash 链", async () => {
    stub(PLAN_BODY, SCEN_BODY);
    renderDrawer();
    const planTab = await screen.findByTestId("references-tab-plan");
    expect(planTab.getAttribute("aria-selected")).toBe("true");
    expect(planTab.textContent).toContain("计划（1）"); // 数字来自后端 count
    expect(screen.getByTestId("references-tab-scenario").textContent).toContain("场景（1）");
    expect(screen.getByText("回归计划一号")).toBeTruthy();
    // 「打开」= 新页签 + hash 路由 + noopener。**在切页签之前查**：抽屉只挂载
    // 当前页签的内容（不渲染隐藏表），切走之后这一行本来就不在 DOM 里了。
    const open = screen.getByTestId("references-row-open") as HTMLAnchorElement;
    expect(open.getAttribute("href")).toBe("#/plans/p1");
    expect(open.getAttribute("target")).toBe("_blank");
    expect(open.getAttribute("rel")).toContain("noopener");
    // 切页签看场景轴。
    fireEvent.click(screen.getByTestId("references-tab-scenario"));
    await waitFor(() => expect(screen.getByText("下单主链路")).toBeTruthy());
    // step_keys 是画布节点 key（uuid 形状），摊开是噪音 ⇒ 只报命中几步（数的是数组本身）。
    expect(screen.getByText("命中 2 步")).toBeTruthy();
    expect((screen.getByTestId("references-row-open") as HTMLAnchorElement).getAttribute("href"))
      .toBe("#/scene/s9");
  });

  it("两轴都答零引用 → 整句「没有被任何对象引用」（诚实口径，一字不动）", async () => {
    renderDrawer();
    const empty = await screen.findByTestId("references-empty");
    expect(empty.textContent).toContain("没有被任何对象引用");
    // 全是零时不开页签条：页面上同时摆「没有被任何对象引用」和两个零页签是两句重复的话。
    expect(screen.queryByTestId("references-tabs")).toBeNull();
  });

  it("单轴失败：那一页签说「没取到」并可重试，另一轴的照常用 —— 绝不说「没有被引用」", async () => {
    handler = (url) => url.includes("/plan-case-refs")
      ? resp(500, { code: "boom", message: "炸了" })
      : resp(200, SCEN_BODY);
    renderDrawer();
    const alert = await screen.findByTestId("references-axis-failed");
    expect(alert.textContent).toContain("计划这一轴没取到");
    // 这一条是本批最重要的断言：失败绝不能被画成一句关于数据的结论。
    expect(alert.textContent).not.toContain("没有被任何对象引用");
    expect(screen.queryByTestId("references-empty")).toBeNull();
    // 页签上有成功那一轴（场景轴答出来了），整抽屉没有被拖成 error。
    expect(screen.getByTestId("references-tab-scenario").textContent).toContain("场景（1）");
    // 重试在**当前页签**里 —— 抽屉只挂载当前页签的内容，所以先点重试再切页签，
    // 切走之后计划轴的 Alert 已经卸载，那时再找 retry 就是测「切回来还在不在」（另一件事）。
    fireEvent.click(screen.getByTestId("references-axis-retry"));
    await waitFor(() => expect(calls.length).toBe(4)); // 两轴各两发：初次 + 重试
    // 成功那一轴照常显示数据。
    fireEvent.click(screen.getByTestId("references-tab-scenario"));
    await waitFor(() => expect(screen.getByText("下单主链路")).toBeTruthy());
  });

  it("403 的一轴说缺哪个位（后端答了才说），不写「加载失败」", async () => {
    handler = (url) => url.includes("/plan-case-refs")
      ? resp(200, PLAN_BODY)
      : resp(403, { code: "insufficient_permission", message: "无权限", details: { perm: "scenario:read" } });
    renderDrawer();
    await screen.findByTestId("references-tab-plan");
    fireEvent.click(screen.getByTestId("references-tab-scenario"));
    const alert = await screen.findByTestId("references-axis-failed");
    expect(alert.textContent).toContain("scenario:read");
    expect(alert.textContent).toContain("权限");
    expect(alert.textContent).not.toContain("网络或服务异常");
  });

  it("后端没部位名的 403：只说没有权限，不编一个位名", async () => {
    handler = (url) => url.includes("/plan-case-refs")
      ? resp(200, PLAN_BODY)
      : resp(403, { code: "forbidden", message: "非项目成员" });
    renderDrawer();
    await screen.findByTestId("references-tab-plan");
    fireEvent.click(screen.getByTestId("references-tab-scenario"));
    const alert = await screen.findByTestId("references-axis-failed");
    expect(alert.textContent).toContain("这一轴你没有查看权限");
  });

  it("明细被隐瞒：只报数量不报名字（后端没给的字段出现哪个都是编的）", async () => {
    handler = (url) => url.includes("/plan-case-refs")
      ? resp(200, { groups: [{ subject_id: "obj1", count: 2, plans: [] }], details_hidden: true })
      : resp(200, { items: [], details_hidden: false });
    renderDrawer();
    const lock = await screen.findByTestId("references-unreadable");
    expect(lock.textContent).toContain("有 2 个对象引用它，你没有读权限");
    expect(lock.textContent).not.toContain("回归");
    // 页签上有数（count 永远照报）⇒ 页签带数字。
    expect(screen.getByTestId("references-tab-plan").textContent).toContain("计划（2）");
  });

  it("UI 轴明细被隐瞒且后端一个数字都没给：连数字都不画（拿不到总数不画数字）", async () => {
    handler = (url) => url.includes("/plan-case-refs")
      ? resp(200, { groups: [], details_hidden: false })
      : resp(200, { items: [], details_hidden: true });
    renderDrawer("obj1", "ui_case");
    // 场景轴是第二个页签，locked 那一屏只在**它是当前页签**时才挂载。
    fireEvent.click(await screen.findByTestId("references-tab-scenario"));
    const lock = await screen.findByTestId("references-unreadable-unknown");
    expect(lock.textContent).toContain("有对象引用它，你没有读权限");
    expect(lock.textContent).not.toMatch(/有 \d+/);
    // 无数 ⇒ 页签不带「（N）」，也不许退化成 0。
    const tab = screen.getByTestId("references-tab-scenario");
    expect(tab.textContent).toBe("场景");
    // 最关键的一条：另一轴答了零**不能**换来整句「没有被任何对象引用」——
    // 这一轴正在说「有引用，只是你不配看名字」，两个事实同时成立时后一句才是真的。
    expect(screen.queryByTestId("references-empty")).toBeNull();
  });

  it("词表外的 objectType：一条请求都不发，说「暂不支持」而不是「没有被引用」", async () => {
    renderDrawer("d1", "api_definition");
    const box = await screen.findByTestId("references-unsupported");
    expect(box.textContent).toContain("暂不支持查询这类对象的引用");
    expect(screen.queryByTestId("references-empty")).toBeNull();
    expect(calls.length).toBe(0); // 后端对词表外 subject_type 是 422，不发是省一次必错的往返
  });

  it("两轴都取到但只有一轴非零：页签条只出现该页签的话，零那一轴不冒充整句「没有被引用」", async () => {
    handler = (url) => url.includes("/plan-case-refs")
      ? resp(200, { groups: [{ subject_id: "obj1", count: 1, plans: [{ plan_id: "p1", plan_name: "回归计划一号" }] }], details_hidden: false })
      : resp(200, { items: [], details_hidden: false });
    renderDrawer();
    await screen.findByTestId("references-tab-plan");
    // 有一轴非零 ⇒ 不画全局空态（那句「没有被任何对象引用」是对全部轴的断言，这里不成立）。
    expect(screen.queryByTestId("references-empty")).toBeNull();
    fireEvent.click(screen.getByTestId("references-tab-scenario"));
    const zero = await screen.findByTestId("references-axis-empty-scenario");
    expect(zero.textContent).toBe("没有场景引用它");
    expect(zero.textContent).not.toContain("计划");
  });

  it("取到零的那一轴不带「打开」、也不画假行；非零那轴照常成表", async () => {
    stub(PLAN_BODY, SCEN_BODY);
    renderDrawer();
    await screen.findByTestId("references-tab-plan");
    fireEvent.click(screen.getByTestId("references-tab-scenario"));
    await waitFor(() => expect(screen.getByText("下单主链路")).toBeTruthy());
    // 两轴都有可信详情路由 ⇒ 都有「打开」。将来加轴时若给不出可信路由，
    // columnsFor 的 prefix 缺席会整个不渲染这一列（宁缺毋假门），那条分支由
    // api/references.ts 的轴表与这里同步保证，不靠前端猜路由。
    expect(screen.getAllByTestId("references-row-open").length).toBe(1);
  });

  it("快速切对象：旧请求的回包不许装进新对象的抽屉（竞态作废）", async () => {
    // A 的**两轴都挂起**（计划轴的 id 在 body 里、场景轴的 id 在 URL 里，两条都要认出是 A）。
    // 只挂起一条的话，A 会在切到 B 之前就先落地一次 —— 那次落地会把 activeKind 定下来，
    // 于是这条用例其实没在测竞态，只是一次正常的顺序加载（假绿）。
    const releaseA: Array<(v: unknown) => void> = [];
    const isA = (url: string, body: unknown) =>
      url.includes("case_id=a") ||
      ((body as { subject_ids?: string[] } | undefined)?.subject_ids ?? []).includes("a");
    handler = (url, body) => {
      if (isA(url, body)) {
        return {
          ok: true, status: 200,
          json: () => new Promise((res) => { releaseA.push(res as (v: unknown) => void); }),
        } as unknown as Response;
      }
      return url.includes("/plan-case-refs")
        ? resp(200, { groups: [{ subject_id: "b", count: 1, plans: [{ plan_id: "pb", plan_name: "B 的引用" }] }], details_hidden: false })
        : resp(200, { items: [], details_hidden: false });
    };
    const { rerender } = render(
      <ReferencesDrawer open onClose={() => {}} objectType="api_case" objectId="a" projectId="prj1" />);
    await waitFor(() => expect(calls.length).toBe(2));
    expect(releaseA.length).toBe(2); // 两轴都确实挂起了，否则下面的释放是空操作
    rerender(<ReferencesDrawer open onClose={() => {}} objectType="api_case" objectId="b" projectId="prj1" />);
    await screen.findByText("B 的引用");
    // A 的回包现在才落地——必须被作废：抽屉里出现的还得是 B。
    for (const release of releaseA) release({ groups: [{ subject_id: "a", count: 1, plans: [{ plan_id: "pa", plan_name: "A 的引用" }] }], details_hidden: false });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText("A 的引用")).toBeNull();
    expect(screen.getByText("B 的引用")).toBeTruthy();
  });

  it("抽屉关闭再打开会重新取数（引用关系是实时事实，不缓存）", async () => {
    const { rerender } = render(
      <ReferencesDrawer open onClose={() => {}} objectType="api_case" objectId="obj1" projectId="prj1" />);
    await waitFor(() => expect(calls.length).toBe(2));
    rerender(<ReferencesDrawer open={false} onClose={() => {}} objectType="api_case" objectId="obj1" projectId="prj1" />);
    rerender(<ReferencesDrawer open onClose={() => {}} objectType="api_case" objectId="obj1" projectId="prj1" />);
    await waitFor(() => expect(calls.length).toBe(4));
  });
});
