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

describe("fetchReferences 请求侧（F-10 编排）", () => {
  it("词表外的 objectType：一条请求都不发，并说「不支持」", async () => {
    const out = await fetchReferences("api_definition", "d1", "prj1");
    expect(hits.length).toBe(0); // 后端对词表外 subject_type 是 422，发出去只是把参数报错画进界面
    expect(out.groups).toEqual([]);
    expect(out.unsupported).toBe(true);
  });

  it("objectType 词表 = 后端 PLAN_LINK_SUBJECT_TYPES 六值（读后端源码钉，不许两边各写一份）", async () => {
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

  it("接口用例：并发两轴 —— POST /plan-case-refs + GET /scenario-references?case_id=", async () => {
    handler = (url) => url.includes("/plan-case-refs") ? resp(200, planOut(1)) : resp(200, scenOut(2));
    const out = await fetchReferences("api_case", "obj1", "prj1");
    const plan = hits.find((h) => h.url.endsWith("/plan-case-refs"));
    const scen = hits.find((h) => h.url.startsWith("/api/v1/scenario-references?"));
    expect(plan).toBeTruthy();
    expect(scen).toBeTruthy();
    // 计划轴是批量口径，抽屉一次只问一个对象 ⇒ 单元素数组，不另开端点也不拆成 N 次。
    expect(plan!.body).toEqual({ project_id: "prj1", subject_type: "api_case", subject_ids: ["obj1"] });
    // 场景轴是单条 GET（批量版 http=None，不许从前端调）。
    expect(scen!.url).toBe("/api/v1/scenario-references?project_id=prj1&case_id=obj1");
    expect(out.groups.map((g) => g.kind).sort()).toEqual(["plan", "scenario"]);
  });

  it("场景对象走 sub_scenario_id 而不是 case_id（拿 case_id 查场景恒不命中 = 骗人放心删的假空态）", async () => {
    handler = (url) => url.includes("/plan-case-refs") ? resp(200, planOut(0, [])) : resp(200, scenOut(1));
    await fetchReferences("scenario", "obj1", "prj1");
    const scen = hits.find((h) => h.url.startsWith("/api/v1/scenario-references?"))!;
    expect(scen.url).toBe("/api/v1/scenario-references?project_id=prj1&sub_scenario_id=obj1");
    expect(scen.url).not.toContain("case_id=obj1");
  });

  it("功能用例 / 压测用例：只有计划轴一发包（场景步骤物理上引用不到它们 ⇒ 发出去恒空 = 假页签）", async () => {
    for (const t of ["functional_case", "perf_case"] as const) {
      hits.length = 0;
      handler = (url) => url.includes("/plan-case-refs") ? resp(200, planOut(0, [])) : resp(200, scenOut(1));
      const out = await fetchReferences(t, "obj1", "prj1");
      expect(hits.length, t).toBe(1);
      expect(hits[0]!.url).toBe("/api/v1/plan-case-refs");
      expect(out.groups.map((g) => g.kind)).toEqual(["plan"]);
    }
  });

  it("UI / ADB 用例各打自己那条反查端点", async () => {
    const cases: Array<[string, string]> = [["ui_case", "/ui-case-references"], ["adb_case", "/adb-case-references"]];
    for (const [t, path] of cases) {
      hits.length = 0;
      handler = (url) => url.includes("/plan-case-refs")
        ? resp(200, planOut(0, []))
        : resp(200, { items: scenOut(1).items, details_hidden: false });
      await fetchReferences(t, "obj1", "prj1");
      expect(hits.some((h) => h.url === `/api/v1${path}?project_id=prj1&case_id=obj1`), t).toBe(true);
    }
  });

  it("id 里的特殊字符走 URLSearchParams 编码（不裸拼 query）", async () => {
    handler = (url) => url.includes("/plan-case-refs") ? resp(200, planOut(0, [])) : resp(200, scenOut(0));
    await fetchReferences("api_case", "a b&c", "prj1");
    expect(hits.find((h) => h.url.includes("scenario-references"))!.url).toContain("case_id=a+b%26c");
  });
});

describe("fetchReferences 归一侧（四态，逐句不许互相冒充）", () => {
  it("两轴都取到：plan 用后端 count，scenario 没有计数字段 ⇒ 数 items.length 且 total_known", async () => {
    handler = (url) => url.includes("/plan-case-refs") ? resp(200, planOut(3)) : resp(200, scenOut(2));
    const out = await fetchReferences("api_case", "obj1", "prj1");
    const plan = out.groups.find((g) => g.kind === "plan")!;
    const scen = out.groups.find((g) => g.kind === "scenario")!;
    expect(plan).toMatchObject({ fetched: true, readable: true, total_known: true, total: 3 });
    expect(plan.items).toEqual([{ id: "p1", name: "回归计划一号", step_keys: [] }]);
    // 场景轴三条端点都没有分页字段、_scan_refs 一趟扫完整份返回 ⇒ items.length 就是全量。
    expect(scen).toMatchObject({ fetched: true, readable: true, total_known: true, total: 2 });
    expect(scen.items![0]).toEqual({ id: "s0", name: "场景0", step_keys: ["k0"] });
  });

  it("后端没成这个对象的组 = 真零引用（后端答的零，不是我们猜的零）", async () => {
    handler = (url) => url.includes("/plan-case-refs") ? resp(200, { groups: [], details_hidden: false }) : resp(200, scenOut(0));
    const out = await fetchReferences("api_case", "obj1", "prj1");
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

  it("单轴 500 不把另一轴拖成失败：失败轴带 fetched=false，好轴照常", async () => {
    handler = (url) => url.includes("/plan-case-refs") ? resp(500, { code: "boom", message: "炸了" }) : resp(200, scenOut(1));
    const out = await fetchReferences("api_case", "obj1", "prj1");
    const plan = out.groups.find((g) => g.kind === "plan")!;
    const scen = out.groups.find((g) => g.kind === "scenario")!;
    // 失败轴必须**在** groups 里且可区分 —— 静默缺席会被画成「没有计划引用它」，那是假话。
    expect(plan).toMatchObject({ fetched: false, readable: false, total_known: false, total: null, failure: "request" });
    expect(scen).toMatchObject({ fetched: true, total: 1 });
  });

  it("单轴 403：failure=perm 并带上后端答的缺位名（details.perm 是契约字段）", async () => {
    handler = (url) => url.includes("/plan-case-refs") ? resp(200, planOut(1))
      : resp(403, { code: "insufficient_permission", message: "无权限", details: { perm: "scenario:read" } });
    const scen = (await fetchReferences("api_case", "obj1", "prj1")).groups.find((g) => g.kind === "scenario")!;
    expect(scen).toMatchObject({ fetched: false, failure: "perm", perm: "scenario:read" });
  });

  it("403 但后端没部位名：perm 留空，前端不编一个位名出来", async () => {
    handler = (url) => url.includes("/plan-case-refs") ? resp(200, planOut(1))
      : resp(403, { code: "forbidden", message: "非项目成员" });
    const scen = (await fetchReferences("api_case", "obj1", "prj1")).groups.find((g) => g.kind === "scenario")!;
    expect(scen.failure).toBe("perm");
    expect(scen.perm).toBeUndefined();
  });

  it("网络层直接抛（连响应都没有）：也算这一轴没取到，不外溢成整页失败", async () => {
    handler = (url) => {
      if (url.includes("/plan-case-refs")) throw new TypeError("Failed to fetch");
      return resp(200, scenOut(1));
    };
    const out = await fetchReferences("api_case", "obj1", "prj1");
    expect(out.groups.find((g) => g.kind === "plan")).toMatchObject({ fetched: false, failure: "request" });
    expect(out.groups.find((g) => g.kind === "scenario")).toMatchObject({ fetched: true });
  });

  it("两轴都失败也不抛：groups 两条都带 fetched=false，由界面逐轴说「没取到」", async () => {
    handler = () => resp(500, { code: "boom", message: "炸了" });
    const out = await fetchReferences("api_case", "obj1", "prj1");
    expect(out.groups.length).toBe(2);
    expect(out.groups.every((g) => g.fetched === false)).toBe(true);
  });

  it("轴请求全程 silent：单轴失败不许触发全局 toast（两句话会互相打架）", async () => {
    // 打**两轴都失败**：非 silent 时两发会弹两条 toast，这里要钉的是「一条都没有」。
    handler = () => resp(500, { code: "boom", message: "炸了" });
    const spy = message.error as unknown as ReturnType<typeof vi.fn>;
    spy.mockClear();
    await fetchReferences("api_case", "obj1", "prj1");
    expect(spy).not.toHaveBeenCalled();
  });
});
