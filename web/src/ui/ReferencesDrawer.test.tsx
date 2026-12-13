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

/** 桩的入参带 body：计划轴是 POST，对象 id 住在 **body** 里而不是 URL
 *  （`{subject_ids:[objectId]}`），所以想按「查的是哪个对象」分流必须看 body。
 *  只按 URL 分流的桩会把 A 的回包发给 B —— 那是假绿：竞态用例会因为根本没挂起任何请求而通过。 */
let handler: (url: string, body: unknown) => Response = (url) => defaultResp(url);
// 原先这里有一句 `const url0 = "/plan-case-refs"`：HEAD 上它就只有声明、零引用
// （`git show HEAD:<本文件> | grep -n url0` 只出第 35 行那一行），本刀的桩重写之后
// 更不可能有人用了，删。留着不是「以后也许用得上」，是一条 eslint warning 长期
// 混在门禁输出里 —— 那会让下一条**真的**warning 被当成背景噪音放过去。
/** 四条轴各自的「查过且为零」回包，形状逐字照各条端点的 Out（桩要长得像真响应，
 *  否则后端加的字段在桩里不存在、少字段也测不出来）。
 *  分流顺序：defect / review 两条**必须**先于那条兜底腿判 —— 它们的路径都含
 *  "-case-references"，落到「其余都算场景轴」那条就会把缺陷的回包当成场景的形状。 */
function defaultResp(url: string): Response {
  if (url.includes("/plan-case-refs")) return resp(200, { groups: [], details_hidden: false });
  if (url.includes("/defect-case-references")) return resp(200, { items: [], total: 0, details_hidden: false });
  if (url.includes("/review-case-references")) return resp(200, { items: [], total: 0, details_hidden: false });
  return resp(200, { items: [], details_hidden: false });
}

/** 按轴点名的桩：没点名的轴走 defaultResp（零引用），每条用例只写自己要的那几轴。
 *  原来是 `stub(plan, scen)` 二分 —— 加一根轴之后那种桩会把缺陷/评审的回包发成场景轴的
 *  形状（items 里是 scenario_id），归一后 id/name 全是 undefined，「这一页到底画了什么」
 *  根本测不到（假绿）。 */
function stubAxes(m: Partial<Record<"plan" | "scenario" | "defect" | "review", unknown>>) {
  handler = (url) => {
    if (url.includes("/plan-case-refs")) return resp(200, m.plan ?? { groups: [], details_hidden: false });
    if (url.includes("/defect-case-references")) return resp(200, m.defect ?? { items: [], total: 0, details_hidden: false });
    if (url.includes("/review-case-references")) return resp(200, m.review ?? { items: [], total: 0, details_hidden: false });
    return resp(200, m.scenario ?? { items: [], details_hidden: false });
  };
}

const PLAN_BODY = { groups: [{ subject_id: "obj1", count: 1, plans: [{ plan_id: "p1", plan_name: "回归计划一号" }] }], details_hidden: false };
const SCEN_BODY = { items: [{ scenario_id: "s9", scenario_name: "下单主链路", step_keys: ["k1", "k2"] }], details_hidden: false };
/** 缺陷轴回包：字段逐字核 `defect/schemas.py:465-488`。status 用词表内的 in_process（→ 处理中），
 *  num 是 int 人读编号（100001）—— 它**不该出现在表里**，所以下面有一条用例专门钉这件事。 */
const DEFECT_BODY = {
  items: [{ defect_id: "d7", num: 100001, title: "登录态过期后白屏", status: "in_process" }],
  total: 1, details_hidden: false,
};
/** 评审轴回包：字段核 `review/schemas.py:467-493`；result=pass → 词表里的「通过」。 */
const REVIEW_BODY = {
  items: [{ review_id: "r4", num: 200001, name: "12 月回归评审", result: "pass" }],
  total: 1, details_hidden: false,
};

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
  it("接口用例一次发三轴请求，URL 各按自己的口径（计划轴 POST 单元素数组、场景/缺陷轴 GET 单条）", async () => {
    renderDrawer();
    await waitFor(() => expect(calls.length).toBe(3));
    expect(calls).toContain("/api/v1/plan-case-refs");
    expect(calls).toContain("/api/v1/scenario-references?project_id=prj1&case_id=obj1");
    expect(calls).toContain("/api/v1/defect-case-references?project_id=prj1&case_type=api_case&case_id=obj1");
  });

  // 页签条的**顺序**由这里的字面数组钉，而顺序是裁定过的（缺陷/评审追加在末尾、不重排前两轴：
  // 页签序 = 用户点开抽屉第一眼落在哪一轴）。谁把 KIND_TABS 重排，这条会红。
  it("页签序：计划 → 场景 → 缺陷（四类既有对象的首屏不因新轴而变）", async () => {
    stubAxes({ plan: PLAN_BODY, scenario: SCEN_BODY, defect: DEFECT_BODY });
    renderDrawer();
    await screen.findByTestId("references-tab-plan");
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.getAttribute("data-testid")))
      .toEqual(["references-tab-plan", "references-tab-scenario", "references-tab-defect"]);
  });

  it("缺陷页签是真数据：标题、状态中文查 defect.ts 的词表、「打开」指 #/defects/<defect_id>", async () => {
    stubAxes({ plan: PLAN_BODY, scenario: SCEN_BODY, defect: DEFECT_BODY });
    renderDrawer();
    await screen.findByTestId("references-tab-plan");
    fireEvent.click(screen.getByTestId("references-tab-defect"));
    await waitFor(() => expect(screen.getByText("登录态过期后白屏")).toBeTruthy());
    expect(screen.getByTestId("references-tab-defect").textContent).toContain("缺陷（1）");
    // 中文来自 `api/defect.ts:88-94` 的 STATUS_META（in_process → 处理中）。抽屉里若另抄一份
    // 状态中文，这份词表改了它就悄悄说谎 —— 所以这里钉的是「画出来的是词表那个词」。
    expect(screen.getByText("处理中")).toBeTruthy();
    // 「打开」用 defect_id 而不是 num（num 是人读编号、不是主键，详情页按 id 取）。
    expect((screen.getByTestId("references-row-open") as HTMLAnchorElement).getAttribute("href"))
      .toBe("#/defects/d7");
    // 这一列**整列不该出现**：缺陷响应里没有 step_keys ⇒ 画它每行都是一个「-」。
    expect(screen.queryByText("命中 1 步")).toBeNull();
    expect(screen.queryByText("命中步骤")).toBeNull();
    // num 也不画（详情页头部已经印着同一个数，抽屉再占一列是重复）。
    expect(screen.queryByText("100001")).toBeNull();
  });

  it("功能用例：页签是 计划 / 缺陷 / 评审（没有场景页签 —— 那一轴根本没发请求）", async () => {
    stubAxes({ plan: PLAN_BODY, defect: DEFECT_BODY, review: REVIEW_BODY });
    renderDrawer("obj1", "functional_case");
    await waitFor(() => expect(calls.length).toBe(3));
    await screen.findByTestId("references-tab-plan");
    expect(screen.getAllByRole("tab").map((t) => t.getAttribute("data-testid")))
      .toEqual(["references-tab-plan", "references-tab-defect", "references-tab-review"]);
    expect(screen.queryByTestId("references-tab-scenario")).toBeNull();
    expect(calls.some((u) => u.includes("scenario-references"))).toBe(false);
  });

  it("评审页签：当前结论中文查 review.ts 的词表、「打开」指 #/reviews/<review_id>", async () => {
    stubAxes({ plan: PLAN_BODY, defect: DEFECT_BODY, review: REVIEW_BODY });
    renderDrawer("obj1", "functional_case");
    await screen.findByTestId("references-tab-plan");
    fireEvent.click(screen.getByTestId("references-tab-review"));
    await waitFor(() => expect(screen.getByText("12 月回归评审")).toBeTruthy());
    // pass → 「通过」，来自 `api/review.ts:270-274` 的 RESULT_META（同样不许在抽屉里抄第二份）。
    expect(screen.getByText("通过")).toBeTruthy();
    expect((screen.getByTestId("references-row-open") as HTMLAnchorElement).getAttribute("href"))
      .toBe("#/reviews/r4");
    expect(screen.queryByText("命中步骤")).toBeNull();
  });

  it("词表外的状态/结论原样输出原码（R112：没见过的不许演成见过的）", async () => {
    stubAxes({
      defect: { items: [{ defect_id: "d8", num: 100002, title: "自定义工作流那条", status: "verifying" }], total: 1, details_hidden: false },
    });
    renderDrawer();
    await screen.findByTestId("references-tab-plan");
    fireEvent.click(screen.getByTestId("references-tab-defect"));
    await waitFor(() => expect(screen.getByText("自定义工作流那条")).toBeTruthy());
    expect(screen.getByText("verifying")).toBeTruthy();
  });

  // 上一条只管「说的是什么」，这条管「说得下放不下」。原码可以很长，而状态机是自定义图 ⇒
  // 后端哪天多发一个没进词表的码位是必然会发生的事，不是假想。jsdom 没有排版引擎，
  // 这条只能钉**声明**（内容被允许截断），真截断在真浏览器量：
  // web/.tmp/f10-tag-check.mjs 实测 tdOverflow / bodyOverflow / docHScroll 全 0。
  it("词表外原码不许顶破列宽：状态 Tag 声明为可截断", async () => {
    stubAxes({
      defect: { items: [{ defect_id: "d8", num: 1, title: "长码位那条",
        status: "weird_status_code_that_is_long" }], total: 1, details_hidden: false },
    });
    renderDrawer();
    await screen.findByTestId("references-tab-plan");
    fireEvent.click(screen.getByTestId("references-tab-defect"));
    const tag = await screen.findByText("weird_status_code_that_is_long");
    // jsdom 不做排版，所以量的那条（scrollWidth vs clientWidth）在这里没有意义 ——
    // 钉的是 style 上写了「允许截断」这件事本身：漏了它，长原码就会把 110px 那一列顶出
    // 一条横向溢出（真浏览器改前实测 +29px）。
    const st = (tag as HTMLElement).style;
    expect(st.maxWidth, "Tag 没限宽 ⇒ 长原码顶破列宽").toBe("100%");
    expect(st.overflow).toBe("hidden");
    expect(st.textOverflow).toBe("ellipsis");
  });

  it("两轴都有引用：落在第一个页签（固定序 plan 在前）；「打开」是新页签 hash 链", async () => {
    stubAxes({ plan: PLAN_BODY, scenario: SCEN_BODY });
    renderDrawer();
    const planTab = await screen.findByTestId("references-tab-plan");
    expect(planTab.getAttribute("aria-selected")).toBe("true");
    expect(planTab.textContent).toContain("计划（1）"); // 数字来自后端 count
    expect(screen.getByTestId("references-tab-scenario").textContent).toContain("场景（1）");
    expect(screen.getByText("回归计划一号")).toBeTruthy();
    // 计划轴的「命中步骤」列**照旧画着**（列在、值是 NO_DATA）：那一列对计划轴给不出值，
    // 但那是既有行为、被 planReportRow 一类的口径钉着，本刀只把它从缺陷/评审两轴摘掉，
    // 不顺手改计划轴。这条断言钉的就是「我没顺手改」。
    expect(screen.getByText("命中步骤")).toBeTruthy();
    expect(screen.getAllByText("-").length).toBeGreaterThan(0);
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

  it("三轴都答零引用 → 整句「没有被任何对象引用」（诚实口径，一字不动）", async () => {
    renderDrawer();
    await waitFor(() => expect(calls.length).toBe(3));
    const empty = await screen.findByTestId("references-empty");
    expect(empty.textContent).toContain("没有被任何对象引用");
    // 全是零时不开页签条：页面上同时摆「没有被任何对象引用」和三个零页签是两句重复的话。
    expect(screen.queryByTestId("references-tabs")).toBeNull();
  });

  it("单轴失败：那一页签说「没取到」并可重试，别轴的照常用 —— 绝不说「没有被引用」", async () => {
    handler = (url) => {
      if (url.includes("/plan-case-refs")) return resp(500, { code: "boom", message: "炸了" });
      if (url.includes("/scenario-references")) return resp(200, SCEN_BODY);
      return defaultResp(url); // 缺陷轴：查过且为零
    };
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
    await waitFor(() => expect(calls.length).toBe(6)); // 三轴各两发：初次 + 重试
    // 成功那一轴照常显示数据。
    fireEvent.click(screen.getByTestId("references-tab-scenario"));
    await waitFor(() => expect(screen.getByText("下单主链路")).toBeTruthy());
  });

  it("403 的一轴说缺哪个位（后端答了才说），不写「加载失败」", async () => {
    stubAxes({ plan: PLAN_BODY });
    handler = (url) => (url.includes("/plan-case-refs") ? resp(200, PLAN_BODY)
      : resp(403, { code: "insufficient_permission", message: "无权限", details: { perm: "scenario:read" } }));
    renderDrawer();
    await screen.findByTestId("references-tab-plan");
    fireEvent.click(screen.getByTestId("references-tab-scenario"));
    const alert = await screen.findByTestId("references-axis-failed");
    expect(alert.textContent).toContain("scenario:read");
    expect(alert.textContent).toContain("权限");
    expect(alert.textContent).not.toContain("网络或服务异常");
  });

  it("后端没部位名的 403：只说没有权限，不编一个位名", async () => {
    handler = (url) => (url.includes("/plan-case-refs") ? resp(200, PLAN_BODY)
      : resp(403, { code: "forbidden", message: "非项目成员" }));
    renderDrawer();
    await screen.findByTestId("references-tab-plan");
    fireEvent.click(screen.getByTestId("references-tab-scenario"));
    const alert = await screen.findByTestId("references-axis-failed");
    expect(alert.textContent).toContain("这一轴你没有查看权限");
  });

  it("明细被隐瞒：只报数量不报名字（后端没给的字段出现哪个都是编的）", async () => {
    stubAxes({ plan: { groups: [{ subject_id: "obj1", count: 2, plans: [] }], details_hidden: true } });
    renderDrawer();
    const lock = await screen.findByTestId("references-unreadable");
    expect(lock.textContent).toContain("有 2 个对象引用它，你没有读权限");
    expect(lock.textContent).not.toContain("回归");
    // 页签上有数（count 永远照报）⇒ 页签带数字。
    expect(screen.getByTestId("references-tab-plan").textContent).toContain("计划（2）");
  });

  it("缺陷轴明细被隐瞒：报「有 3 个缺陷挂着它」的数、不报任何一个名字", async () => {
    // 后端隐瞒时 items 是 []、total 是真数（defect/services.py:1339-1345）；归一层把它变成
    // items=undefined，抽屉因此走 locked 而不是「画一张空表」。
    stubAxes({ defect: { items: [], total: 3, details_hidden: true } });
    renderDrawer();
    await screen.findByTestId("references-tab-plan");
    fireEvent.click(screen.getByTestId("references-tab-defect"));
    const lock = await screen.findByTestId("references-unreadable");
    expect(lock.textContent).toContain("有 3 个对象引用它，你没有读权限");
    expect(screen.queryByText("登录态过期后白屏")).toBeNull();
    // 数字照报 ⇒ 页签带数字（这一轴的 total 永远可信，与场景轴「隐瞒时一个数都不给」不同）。
    expect(screen.getByTestId("references-tab-defect").textContent).toContain("缺陷（3）");
  });

  it("UI 轴明细被隐瞒且后端一个数字都没给：连数字都不画（拿不到总数不画数字）", async () => {
    stubAxes({ scenario: { items: [], details_hidden: true } });
    renderDrawer("obj1", "ui_case");
    await waitFor(() => expect(calls.length).toBe(3));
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

  it("三轴都取到但只有一轴非零：页签条只出现该页签的话，零那一轴不冒充整句「没有被引用」", async () => {
    stubAxes({ plan: PLAN_BODY });
    renderDrawer();
    await waitFor(() => expect(calls.length).toBe(3));
    await screen.findByTestId("references-tab-plan");
    // 有一轴非零 ⇒ 不画全局空态（那句「没有被任何对象引用」是对全部轴的断言，这里不成立）。
    expect(screen.queryByTestId("references-empty")).toBeNull();
    fireEvent.click(screen.getByTestId("references-tab-scenario"));
    const zero = await screen.findByTestId("references-axis-empty-scenario");
    expect(zero.textContent).toBe("没有场景引用它");
    expect(zero.textContent).not.toContain("计划");
    // 新轴答零时说自己的那一类，不共用别人的句子。
    fireEvent.click(screen.getByTestId("references-tab-defect"));
    const zeroDefect = await screen.findByTestId("references-axis-empty-defect");
    expect(zeroDefect.textContent).toBe("没有缺陷引用它");
  });

  it("取到零的那一轴不带「打开」、也不画假行；非零那轴照常成表", async () => {
    stubAxes({ plan: PLAN_BODY, scenario: SCEN_BODY });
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
    // A 的**三轴都挂起**（计划轴的 id 在 body 里、场景/缺陷轴的 id 在 URL 里，三条都要认出是 A）。
    // 只挂起一部分的话，A 会在切到 B 之前就先落地一次 —— 那次落地会把 activeKind 定下来，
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
    await waitFor(() => expect(calls.length).toBe(3));
    expect(releaseA.length).toBe(3); // 三轴都确实挂起了，否则下面的释放是空操作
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
    await waitFor(() => expect(calls.length).toBe(3));
    rerender(<ReferencesDrawer open={false} onClose={() => {}} objectType="api_case" objectId="obj1" projectId="prj1" />);
    rerender(<ReferencesDrawer open onClose={() => {}} objectType="api_case" objectId="obj1" projectId="prj1" />);
    await waitFor(() => expect(calls.length).toBe(6));
  });

  // 压测用例只有计划轴一轴（依据见 api/references.ts 的 AXES 与 references.test.ts 那张请求数表）。
  // 这里要钉的不是「发几发」（那边钉了），而是**只有一轴时这一轴的话要说对**：
  // 零引用时那句「没有被任何对象引用」在只查过一轴的情况下也说得出，是因为那一轴真的答了零；
  // 而这一轴一失败，整个抽屉就没有任何一句关于数据的结论可下了。
  it("压测用例：只有一轴，零引用时仍说整句「没有被任何对象引用」", async () => {
    renderDrawer("obj1", "perf_case");
    await waitFor(() => expect(calls.length).toBe(1));
    expect(await screen.findByTestId("references-empty")).toBeTruthy();
  });

  it("压测用例：那一轴失败时一句数据结论都不下（唯一的一轴没取到 = 什么都不知道）", async () => {
    handler = () => resp(500, { code: "boom", message: "炸了" });
    renderDrawer("obj1", "perf_case");
    const alert = await screen.findByTestId("references-axis-failed");
    expect(alert.textContent).toContain("计划这一轴没取到");
    expect(screen.queryByTestId("references-empty")).toBeNull();
  });
});
