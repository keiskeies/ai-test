// 「查看引用」编排层（F-10）的契约测试。
//
// 这一层的全部风险都在**它发了什么请求**与**它把响应归一成哪四句话**，所以两头都钉：
// 请求侧从 global.fetch 收口（同 ui/ReferencesDrawer.test.tsx 的桩法）—— 真链路的
// URL 口径也被钉住，而不只是内部函数互调；归一侧逐个断言 fetched/readable/total_known/total。
//
// 为什么值得单独一个文件而不是只测抽屉：抽屉只消费 `groups`，编排层写错一条 URL、
// 或者把「没权限」归成「没引用」，在抽屉的桩里**看不出来**（桩是我照着想当然写的）。
// 这一层测的是真形状 —— 后端三个响应模型我逐字读过，桩就照它们写。
import { beforeEach, describe, expect, it, vi } from "vitest";

// antd 在 node 环境里 import 不动（client.test.ts 同款桩）；本层唯一碰它的路径是
// client.ts 的错误 toast，而我们要钉的恰恰是「这条路径没被走到」，所以桩成可查的 spy。
vi.mock("antd", () => ({ message: { error: vi.fn() } }));

import { REFERENCE_OBJECT_TYPES, fetchReferences, isReferenceObjectType } from "./references";
import { message } from "antd";

interface Hit { url: string; body: unknown }

const hits: Hit[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

let handler: (url: string, body: unknown) => Response = () => resp(200, {});

beforeEach(() => {
  hits.length = 0;
  handler = () => resp(200, {});
  // node 环境（vitest 只有 *.test.tsx 走 jsdom，见 vitest.config.ts）没有这两样浏览器
  // API，而 api/client.ts 全走得到：getToken 读 localStorage、401 会写 location.hash。
  // 桩法与 client.test.ts 的 load() 同源 —— 不桩的话第一次 fetch 之前就 TypeError，
  // 表现是「每一轴都失败」，看起来像编排坏了，其实是缺全局对象（假失败，最难查的那种）。
  const store = new Map<string, string>();
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  (globalThis as Record<string, unknown>).location = { hash: "#/projects" };
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    hits.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return handler(url, init?.body ? JSON.parse(String(init.body)) : undefined);
  }) as unknown as typeof fetch;
});

/** 计划轴的标准回包（PlanCaseRefsOut：groups[{subject_id,count,plans[]}] + 整响应级 details_hidden）。 */
const planOut = (count: number, names: Array<[string, string]> = [["p1", "回归计划一号"]]) => ({
  groups: [{ subject_id: "obj1", count, plans: names.map(([plan_id, plan_name]) => ({ plan_id, plan_name })) }],
  details_hidden: false,
});
/** 场景轴的标准回包（ScenarioReferencesOut：只有 items，没有 total 字段）。 */
const scenOut = (n = 1) => ({
  items: Array.from({ length: n }, (_x, i) => ({
    scenario_id: "s" + i, scenario_name: "场景" + i, step_keys: ["k" + i],
  })),
});
/** 缺陷轴的标准回包（DefectCaseReferencesOut：items + **永远照报的 total** + details_hidden）。
 *  字段逐字核 `defect/schemas.py:465-488`：`num` 是 **int**（人读编号，裁定不许改成 str）。 */
const defectOut = (n = 1, over: Record<string, unknown> = {}) => ({
  items: Array.from({ length: n }, (_x, i) => ({
    defect_id: "d" + i, num: 100001 + i, title: "登录态过期" + i, status: "in_process",
  })),
  total: n, details_hidden: false, ...over,
});
/** 评审轴的标准回包（ReviewCaseReferencesOut；字段核 `review/schemas.py:467-493`）。 */
const reviewOut = (n = 1, over: Record<string, unknown> = {}) => ({
  items: Array.from({ length: n }, (_x, i) => ({
    review_id: "r" + i, num: 200001 + i, name: "12 月回归评审" + i, result: "pass",
  })),
  total: n, details_hidden: false, ...over,
});

/** 按端点分流的桩。**为什么必须按端点而不是「是不是计划轴」二分**：加一根轴就多一个 URL，
 *  二分的桩会把新轴的回包发成场景轴的形状（items 里是 scenario_id），归一后 id/name 全是
 *  undefined —— 那种桩下「缺陷轴那一页到底画了什么」根本测不到（假绿）。
 *  没点名的轴回「查过且为零」，让每条用例只写自己要的那一轴。
 *  分流顺序：defect / review 两条先判 —— 它们的路径都**含** "-case-references"，
 *  先落到「场景轴」那条兜底腿就会把缺陷的回包当成场景的。 */
function stubAxes(m: Partial<Record<"plan" | "scenario" | "defect" | "review", unknown>>) {
  handler = (url) => {
    if (url.includes("/plan-case-refs")) return resp(200, m.plan ?? { groups: [], details_hidden: false });
    if (url.includes("/defect-case-references")) return resp(200, m.defect ?? { items: [], total: 0, details_hidden: false });
    if (url.includes("/review-case-references")) return resp(200, m.review ?? { items: [], total: 0, details_hidden: false });
    return resp(200, m.scenario ?? scenOut(0));
  };
}

describe("fetchReferences 请求侧（F-10 编排）", () => {
  it("词表外的 objectType：一条请求都不发，并说「不支持」", async () => {
    const out = await fetchReferences("api_definition", "d1", "prj1");
    expect(hits.length).toBe(0); // 后端对词表外 subject_type 是 422，发出去只是把参数报错画进界面
    expect(out.groups).toEqual([]);
    expect(out.unsupported).toBe(true);
  });

  it("objectType 词表 = 后端 PLAN_LINK_SUBJECT_TYPES 全量（读后端源码钉，不许两边各写一份）", async () => {
    // 读源码而不是抄一份常量：抄的那份会在后端加第七类对象时悄悄落后，
    // 落后的表现是「这类对象查引用永远说不支持」——静默少功能，最难发现的那类。
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../../../backend/app/modules/testplan/schemas.py", import.meta.url), "utf8");
    const m = /PLAN_LINK_SUBJECT_TYPES\s*=\s*\(([^)]*)\)/.exec(src);
    expect(m).toBeTruthy();
    const back = [...m![1]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]).sort();
    expect([...REFERENCE_OBJECT_TYPES].sort()).toEqual(back);
    expect(isReferenceObjectType("perf_case")).toBe(true);
    expect(isReferenceObjectType("api_definition")).toBe(false);
  });

  it("接口用例：并发三轴 —— POST /plan-case-refs + GET /scenario-references?case_id= + GET /defect-case-references", async () => {
    stubAxes({ plan: planOut(1), scenario: scenOut(2), defect: defectOut(1) });
    const out = await fetchReferences("api_case", "obj1", "prj1");
    const plan = hits.find((h) => h.url.endsWith("/plan-case-refs"));
    const scen = hits.find((h) => h.url.startsWith("/api/v1/scenario-references?"));
    const defect = hits.find((h) => h.url.startsWith("/api/v1/defect-case-references?"));
    expect(plan).toBeTruthy();
    expect(scen).toBeTruthy();
    expect(defect).toBeTruthy();
    // 计划轴是批量口径，抽屉一次只问一个对象 ⇒ 单元素数组，不另开端点也不拆成 N 次。
    expect(plan!.body).toEqual({ project_id: "prj1", subject_type: "api_case", subject_ids: ["obj1"] });
    // 场景轴是单条 GET（批量版 http=None，不许从前端调）。
    expect(scen!.url).toBe("/api/v1/scenario-references?project_id=prj1&case_id=obj1");
    // 缺陷轴也是单条 GET，且**必须带 case_type**：后端按 (case_type, case_id) 查关联行。
    expect(defect!.url).toBe("/api/v1/defect-case-references?project_id=prj1&case_type=api_case&case_id=obj1");
    expect(out.groups.map((g) => g.kind).sort()).toEqual(["defect", "plan", "scenario"]);
  });

  it("场景对象走 sub_scenario_id 而不是 case_id（拿 case_id 查场景恒不命中 = 骗人放心删的假空态）", async () => {
    stubAxes({ plan: planOut(0, []), scenario: scenOut(1), defect: defectOut(0) });
    await fetchReferences("scenario", "obj1", "prj1");
    const scen = hits.find((h) => h.url.startsWith("/api/v1/scenario-references?"))!;
    expect(scen.url).toBe("/api/v1/scenario-references?project_id=prj1&sub_scenario_id=obj1");
    expect(scen.url).not.toContain("case_id=obj1");
    // 缺陷轴**不**跟着换成 sub_scenario_id：那张关联表的列就叫 case_id，
    // 场景作为被关联对象时值写在 case_id + case_type=scenario 上（defect/models.py 的关联表）。
    expect(hits.find((h) => h.url.startsWith("/api/v1/defect-case-references?"))!.url)
      .toContain("case_type=scenario&case_id=obj1");
  });

  it("压测用例：只有计划轴一发包（场景步骤引用不到它 ⇒ 发出去恒空；缺陷词表没有它 ⇒ 发出去恒 422）", async () => {
    stubAxes({ plan: planOut(0, []), scenario: scenOut(1), defect: defectOut(1), review: reviewOut(1) });
    const out = await fetchReferences("perf_case", "obj1", "prj1");
    expect(hits.length).toBe(1);
    expect(hits[0]!.url).toBe("/api/v1/plan-case-refs");
    expect(out.groups.map((g) => g.kind)).toEqual(["plan"]);
  });

  it("UI / ADB 用例各打自己那条场景反查端点（+ 各自的缺陷轴一发）", async () => {
    const cases: Array<[string, string]> = [["ui_case", "/ui-case-references"], ["adb_case", "/adb-case-references"]];
    for (const [t, path] of cases) {
      hits.length = 0;
      stubAxes({ plan: planOut(0, []), scenario: { items: scenOut(1).items, details_hidden: false }, defect: defectOut(0) });
      await fetchReferences(t, "obj1", "prj1");
      expect(hits.some((h) => h.url === `/api/v1${path}?project_id=prj1&case_id=obj1`), t).toBe(true);
      expect(hits.some((h) => h.url === `/api/v1/defect-case-references?project_id=prj1&case_type=${t}&case_id=obj1`), t).toBe(true);
    }
  });

  it("功能用例：三轴 = 计划 + 缺陷 + 评审（没有场景轴：场景步骤引用不到功能用例）", async () => {
    stubAxes({ plan: planOut(0, []), defect: defectOut(0), review: reviewOut(1) });
    const out = await fetchReferences("functional_case", "obj1", "prj1");
    expect(hits.length).toBe(3);
    expect(hits.map((h) => h.url.replace("/api/v1/", "").split("?")[0]).sort())
      .toEqual(["defect-case-references", "plan-case-refs", "review-case-references"]);
    // case_type 原样传 objectType：**没有转换表**（两边词表在这五个值上逐字相同，
    // 另写一份映射就是第二份真相，后端加值时它会悄悄落后）。
    expect(hits.find((h) => h.url.startsWith("/api/v1/defect-case-references?"))!.url)
      .toContain("case_type=functional_case");
    // 评审轴**不带 case_type**：那张关联表只有一种对象，入参模型里也没有这个字段
    // （review/schemas.py:455-464 只有 project_id / case_id）。
    const review = hits.find((h) => h.url.startsWith("/api/v1/review-case-references?"))!;
    expect(review.url).toBe("/api/v1/review-case-references?project_id=prj1&case_id=obj1");
    expect(review.url).not.toContain("case_type");
    expect(out.groups.map((g) => g.kind).sort()).toEqual(["defect", "plan", "review"]);
  });

  it("只有功能用例有评审轴（case_review_case 只关联功能用例 ⇒ 别类发出恒空 = 假页签）", async () => {
    for (const t of ["api_case", "scenario", "ui_case", "ui_scenario", "adb_case", "perf_case"] as const) {
      hits.length = 0;
      stubAxes({ plan: planOut(0, []), scenario: scenOut(0), defect: defectOut(0), review: reviewOut(2) });
      await fetchReferences(t, "obj1", "prj1");
      expect(hits.some((h) => h.url.includes("/review-case-references")), t).toBe(false);
    }
  });

  // 简报第 3 节那张表的实测面。**逐字钉死每格**：这一格数字是「抽屉打开几次请求」的
  // 唯一真相，将来谁给某类对象多挂一根轴（或少挂一根）都会红在这里 —— 那必须是有意为之，
  // 而不是「顺手加的轴没人注意」。每格的依据写在 references.ts 的 AXES.appliesTo 上。
  it("每类对象开一次抽屉发几发（3/3/3/3/3/3/1，上界从 2 抬到 3）", async () => {
    const table: Array<[string, number, string[]]> = [
      ["api_case", 3, ["plan", "scenario", "defect"]],
      ["scenario", 3, ["plan", "scenario", "defect"]],
      ["ui_case", 3, ["plan", "scenario", "defect"]],
      ["ui_scenario", 1, ["plan"]],
      ["adb_case", 3, ["plan", "scenario", "defect"]],
      ["functional_case", 3, ["plan", "defect", "review"]],
      ["perf_case", 1, ["plan"]],
    ];
    for (const [t, n, kinds] of table) {
      hits.length = 0;
      stubAxes({ plan: planOut(0, []), scenario: scenOut(0), defect: defectOut(0), review: reviewOut(0) });
      const out = await fetchReferences(t, "obj1", "prj1");
      expect(hits.length, t).toBe(n);
      expect(out.groups.map((g) => g.kind).sort(), t).toEqual([...kinds].sort());
    }
  });

  it("缺陷轴适用的五类 = 后端 DEFECT_CASE_TYPES（读后端源码钉，两边不许各写一份）", async () => {
    // 同上面 PLAN_LINK_SUBJECT_TYPES 那条的做法：抄一份常量会在后端加第六类可关联对象时
    // 悄悄落后，落后的表现是「这类对象开抽屉没有缺陷页签」——静默少功能，最难发现的那类。
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../../../backend/app/modules/defect/models.py", import.meta.url), "utf8");
    const m = /DEFECT_CASE_TYPES[^=]*=\s*\(([^)]*)\)/.exec(src);
    expect(m).toBeTruthy();
    const back = [...m![1]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]).sort();
    // 表观 = 实际发出去的轴（不是再抄一份列表）：拿五类逐个开抽屉，看缺陷轴在不在。
    stubAxes({ plan: planOut(0, []), scenario: scenOut(0), defect: defectOut(0), review: reviewOut(0) });
    const withDefect: string[] = [];
    for (const t of ["functional_case", "api_case", "scenario", "ui_case", "adb_case", "perf_case"] as const) {
      hits.length = 0;
      await fetchReferences(t, "obj1", "prj1");
      if (hits.some((h) => h.url.startsWith("/api/v1/defect-case-references?"))) withDefect.push(t);
    }
    expect(withDefect.sort()).toEqual(back);
    expect(back).not.toContain("perf_case");
  });

  it("id 里的特殊字符走 URLSearchParams 编码（不裸拼 query）", async () => {
    stubAxes({ plan: planOut(0, []), scenario: scenOut(0), defect: defectOut(0) });
    await fetchReferences("api_case", "a b&c", "prj1");
    expect(hits.find((h) => h.url.includes("scenario-references"))!.url).toContain("case_id=a+b%26c");
    // 三条 GET 共用同一套 URLSearchParams，所以缺陷轴也必须编码（裸拼会静默改 id）。
    expect(hits.find((h) => h.url.includes("defect-case-references"))!.url).toContain("case_id=a+b%26c");
  });
});

describe("fetchReferences 归一侧（四态，逐句不许互相冒充）", () => {
  it("三轴都取到：plan 用后端 count，scenario 没有计数字段 ⇒ 数 items.length 且 total_known", async () => {
    stubAxes({ plan: planOut(3), scenario: scenOut(2), defect: defectOut(1) });
    const out = await fetchReferences("api_case", "obj1", "prj1");
    const plan = out.groups.find((g) => g.kind === "plan")!;
    const scen = out.groups.find((g) => g.kind === "scenario")!;
    expect(plan).toMatchObject({ fetched: true, readable: true, total_known: true, total: 3 });
    expect(plan.items).toEqual([{ id: "p1", name: "回归计划一号", step_keys: [] }]);
    // 场景轴三条端点都没有分页字段、_scan_refs 一趟扫完整份返回 ⇒ items.length 就是全量。
    expect(scen).toMatchObject({ fetched: true, readable: true, total_known: true, total: 2 });
    expect(scen.items![0]).toEqual({ id: "s0", name: "场景0", step_keys: ["k0"] });
  });

  it("后端没成这个对象的组 = 真零引用（后端答的零，不是我们猜的零）—— 三轴都对", async () => {
    stubAxes({ plan: { groups: [], details_hidden: false }, scenario: scenOut(0), defect: defectOut(0) });
    const out = await fetchReferences("api_case", "obj1", "prj1");
    expect(out.groups.length).toBe(3); // 计划 + 场景 + 缺陷，少一轴就是少问一个人
    for (const g of out.groups) {
      expect(g).toMatchObject({ fetched: true, readable: true, total_known: true, total: 0 });
      expect(g.items).toEqual([]);
    }
  });

  it("计划轴明细被隐瞒：名字不给，但 count 仍是后端真数（后端口径：count 永远照报）", async () => {
    handler = (url) => url.includes("/plan-case-refs")
      ? resp(200, { groups: [{ subject_id: "obj1", count: 2, plans: [] }], details_hidden: true })
      : resp(200, scenOut(0));
    const plan = (await fetchReferences("api_case", "obj1", "prj1")).groups.find((g) => g.kind === "plan")!;
    expect(plan).toMatchObject({ fetched: true, readable: false, total_known: true, total: 2 });
    // 「没给」与「给了但为空」是两件事：这里必须是 undefined，不能用空数组冒充「没有引用」。
    expect(plan.items).toBeUndefined();
  });

  it("场景轴明细被隐瞒：连数字都没有 ⇒ total=null 且 total_known=false（拿不到总数不画数字）", async () => {
    handler = (url) => url.includes("/plan-case-refs") ? resp(200, planOut(0, []))
      : resp(200, { items: [], details_hidden: true });
    const scen = (await fetchReferences("ui_case", "obj1", "prj1")).groups.find((g) => g.kind === "scenario")!;
    expect(scen).toMatchObject({ fetched: true, readable: false, total_known: false, total: null });
    expect(scen.items).toBeUndefined();
  });

  it("单轴 500 不把别的轴拖成失败：失败轴带 fetched=false，好轴照常", async () => {
    handler = (url) => {
      if (url.includes("/plan-case-refs")) return resp(500, { code: "boom", message: "炸了" });
      if (url.includes("/defect-case-references")) return resp(200, defectOut(1));
      return resp(200, scenOut(1));
    };
    const out = await fetchReferences("api_case", "obj1", "prj1");
    const plan = out.groups.find((g) => g.kind === "plan")!;
    const scen = out.groups.find((g) => g.kind === "scenario")!;
    const defect = out.groups.find((g) => g.kind === "defect")!;
    // 失败轴必须**在** groups 里且可区分 —— 静默缺席会被画成「没有计划引用它」，那是假话。
    expect(plan).toMatchObject({ fetched: false, readable: false, total_known: false, total: null, failure: "request" });
    expect(scen).toMatchObject({ fetched: true, total: 1 });
    expect(defect).toMatchObject({ fetched: true, total: 1 });
  });

  it("单轴 403：failure=perm 并带上后端答的缺位名（details.perm 是契约字段）", async () => {
    handler = (url) => {
      if (url.includes("/scenario-references")) {
        return resp(403, { code: "insufficient_permission", message: "无权限", details: { perm: "scenario:read" } });
      }
      if (url.includes("/plan-case-refs")) return resp(200, planOut(1));
      return resp(200, url.includes("/defect-case-references") ? defectOut(1) : reviewOut(0));
    };
    const out = await fetchReferences("api_case", "obj1", "prj1");
    const scen = out.groups.find((g) => g.kind === "scenario")!;
    const defect = out.groups.find((g) => g.kind === "defect")!;
    expect(scen).toMatchObject({ fetched: false, failure: "perm", perm: "scenario:read" });
    // 同一根新轴没有跟着一起失败：三轴各自独立是本层的立身之本，与轴的条数无关。
    expect(defect).toMatchObject({ fetched: true });
  });

  it("403 但后端没部位名：perm 留空，前端不编一个位名出来", async () => {
    handler = (url) => {
      if (url.includes("/scenario-references")) return resp(403, { code: "forbidden", message: "非项目成员" });
      if (url.includes("/plan-case-refs")) return resp(200, planOut(1));
      return resp(200, url.includes("/defect-case-references") ? defectOut(0) : reviewOut(0));
    };
    const scen = (await fetchReferences("api_case", "obj1", "prj1")).groups.find((g) => g.kind === "scenario")!;
    expect(scen.failure).toBe("perm");
    expect(scen.perm).toBeUndefined();
  });

  it("网络层直接抛（连响应都没有）：也算这一轴没取到，不外溢成整页失败", async () => {
    handler = (url) => {
      if (url.includes("/plan-case-refs")) throw new TypeError("Failed to fetch");
      if (url.includes("/defect-case-references")) return resp(200, defectOut(1));
      return resp(200, scenOut(1));
    };
    const out = await fetchReferences("api_case", "obj1", "prj1");
    expect(out.groups.find((g) => g.kind === "plan")).toMatchObject({ fetched: false, failure: "request" });
    expect(out.groups.find((g) => g.kind === "scenario")).toMatchObject({ fetched: true });
  });

  it("三轴全失败也不抛：groups 三条都带 fetched=false，由界面逐轴说「没取到」", async () => {
    handler = () => resp(500, { code: "boom", message: "炸了" });
    const out = await fetchReferences("api_case", "obj1", "prj1");
    expect(out.groups.length).toBe(3); // 计划 + 场景 + 缺陷；少一条就是有一轴被静默丢了
    expect(out.groups.every((g) => g.fetched === false)).toBe(true);
  });

  it("轴请求全程 silent：单轴失败不许触发全局 toast（两句话会互相打架）", async () => {
    // 打**三轴都失败**：非 silent 时三发会弹三条 toast，这里要钉的是「一条都没有」。
    handler = () => resp(500, { code: "boom", message: "炸了" });
    const spy = message.error as unknown as ReturnType<typeof vi.fn>;
    spy.mockClear();
    await fetchReferences("api_case", "obj1", "prj1");
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("缺陷轴 / 评审轴的三态（口径逐字照抄计划轴，前端不另发明一份）", () => {
  // 后端两条 Out 的三态在 docstring 里写明「互不相同是本刀的立身之本」，前端必须同样分得开：
  //  查过且为零 / 有引用但看不见名字 / 非项目成员（→ 上一组的 fetched=false）。

  it("缺陷轴可读：total 用后端 total（不是 items.length），extra 摊 status / num 且不编字段", async () => {
    stubAxes({ plan: planOut(0, []), scenario: scenOut(0), defect: defectOut(2) });
    const g = (await fetchReferences("api_case", "obj1", "prj1")).groups.find((x) => x.kind === "defect")!;
    expect(g).toMatchObject({ fetched: true, readable: true, total_known: true, total: 2 });
    // id = 后端的 defect_id（**不是 num**：num 是人读编号，「打开」要主键，详情页按 id 取）。
    expect(g.items![0]).toEqual({
      id: "d0", name: "登录态过期0", extra: { num: 100001, status: "in_process" },
    });
    // 「没有这个键」而不是 step_keys: [] —— 缺陷响应体里没这一项，补空数组会把
    // 「没有『命中步骤』这一列」冒充成「有这一列、每行零步」（抽屉据此不画那一列）。
    expect("step_keys" in g.items![0]).toBe(false);
  });

  it("缺陷轴明细被隐瞒：items 必须是 undefined 而不是 []，但 total 仍是后端真数", async () => {
    // 后端隐瞒时 items 是**空数组**（defect/services.py:1339-1340 明写不许回 None），
    // 所以「看不见」与「没有」的区别只能由这一层做：照抄成 [] 就是替用户下
    // 「没缺陷挂着它，放心删」的结论 —— 而那正是这批反查轴存在的理由被推翻的那一刻。
    stubAxes({ plan: planOut(0, []), scenario: scenOut(0), defect: defectOut(0, { items: [], total: 3, details_hidden: true }) });
    const g = (await fetchReferences("api_case", "obj1", "prj1")).groups.find((x) => x.kind === "defect")!;
    expect(g).toMatchObject({ fetched: true, readable: false, total_known: true, total: 3 });
    expect(g.items).toBeUndefined();
  });

  it("缺陷轴查过且为零：items=[] 且 total=0（与上面那格必须长得不一样）", async () => {
    stubAxes({ plan: planOut(0, []), scenario: scenOut(0), defect: defectOut(0) });
    const g = (await fetchReferences("api_case", "obj1", "prj1")).groups.find((x) => x.kind === "defect")!;
    expect(g).toMatchObject({ fetched: true, readable: true, total_known: true, total: 0 });
    expect(g.items).toEqual([]);
  });

  it("评审轴可读：结果中文由抽屉查词表，本层只摊 result 原码（不许在这里翻中文）", async () => {
    stubAxes({ plan: planOut(0, []), defect: defectOut(0), review: reviewOut(1) });
    const g = (await fetchReferences("functional_case", "obj1", "prj1")).groups.find((x) => x.kind === "review")!;
    expect(g).toMatchObject({ fetched: true, readable: true, total_known: true, total: 1 });
    expect(g.items![0]).toEqual({ id: "r0", name: "12 月回归评审0", extra: { num: 200001, result: "pass" } });
    // 词表在抽屉侧（api/review.ts 的 RESULT_META），编排层翻中文就是第二份真相 +
    // 让「后端不编中文」这条口径在前端复现一遍。
    expect(JSON.stringify(g.items)).not.toContain("通过");
    expect("step_keys" in g.items![0]).toBe(false);
  });

  it("评审轴明细被隐瞒：items=undefined + total 照报（与缺陷轴同一条归一，不许两轴各写一份）", async () => {
    stubAxes({ plan: planOut(0, []), defect: defectOut(0), review: reviewOut(0, { items: [], total: 2, details_hidden: true }) });
    const g = (await fetchReferences("functional_case", "obj1", "prj1")).groups.find((x) => x.kind === "review")!;
    expect(g).toMatchObject({ fetched: true, readable: false, total_known: true, total: 2 });
    expect(g.items).toBeUndefined();
  });
});
