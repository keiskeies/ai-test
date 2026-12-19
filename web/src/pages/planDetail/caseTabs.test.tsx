// caseTabs.tsx 默认导出的直挂单测（测试债类别②：有 export default 却没被测试接走）。
//
// 与 planDetail.test.tsx 的分工：那边钉的是「整页懒挂进页签后」的端到端事实（挂载扇出、
// 页签切换、词表对表门、与其余页签共用的页面级接线）。这里反过来——**直接 render 默认
// 导出的 CaseTypeTab，props 直传**，证明组件本体的契约不借二手转译：
//   · 权限门：缺 testplan:link:read 时整节只画告警条，表格不渲染、/cases 零请求；
//   · 结论 join：status 按 link_id 注入，join 上画 Tag / 执行中，join 不上诚实画「—」；
//   · isFunc 分支：功能页签走功能结论四值 + 只读模块树；非功能页签走两轴折叠 + 无模块入口；
//   · 行操作矩阵：actCount<2 单钮原样画（含归档吞掉记录结论），actCount≥2 才套 RowActions；
//   · refreshToken 直增：外部「刷新」让本页签重取，且缺读权限时连重取的门也一起守；
//   · 错误/空态文案：后端原话留屏 + 错误变体空态；筛空态括号只提**当前活着**的条件。
// 数据面用与 planDetail.test.tsx 同族的 fetch 桩（记录 url/method/body，json 深拷回包）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import CaseTypeTab, { PLAN_TYPE_TABS } from "./caseTabs";
import { ENV_INHERIT } from "./cells";
import type { PlanFunctionalCaseRow, PlanLinkRow, PlanStatusOut } from "../../api/plan";
import type { PlanCaseTab } from "./caseTabs";

// antd 响应式观察器要 matchMedia，jsdom 没有（每个测试文件自己补）。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

// 关联行夹具：返回类型取手写镜像 PlanLinkRow（= PlanLinkOut + executor_id/sort_order）。
function link(id: string, over: Partial<PlanLinkRow> = {}): PlanLinkRow {
  return { id, project_id: "p1", plan_id: "p1", subject_type: "api_case", subject_id: "c1",
    subject_name: "登录用例", env_id: null, created_by: null, created_at: null,
    updated_at: null, ...over };
}

// 页级实时状态夹具：links 覆盖 lk1（passed）与 lk2（executing）；lk9 故意不在 links 里。
// status 覆盖全部关联、本页只画一页——lk9 正是「跨页常态」，join 不上必须画「—」。
function status(over: Record<string, unknown> = {}): PlanStatusOut {
  return {
    plan_id: "p1", project_id: "p1", name: "结算回归", archived: false,
    status: "in_progress", total: 3, passed: 2, failed: 1,
    executed: 3, executing: 1, not_executed: 0,
    pass_rate: 0.6, execute_rate: 0.8,
    links: [
      { link_id: "lk1", subject_type: "api_case", subject_id: "c1", subject_name: "登录用例",
        env_id: null, executed: true, executing: false, result: "passed" },
      { link_id: "lk2", subject_type: "api_case", subject_id: "c2", subject_name: "下单用例",
        env_id: "e1", executed: false, executing: true, result: "none" },
    ],
    ...over,
  } as unknown as PlanStatusOut;
}

// 后端模块树夹具：root「结算」挂 child「下单」，与 planDetail.test.tsx 同族但独立一棵。
const MODULE_TREE = {
  tree: [
    { id: "mod-root", name: "结算", parent_id: null, sort: 0, status: "normal",
      children: [{ id: "mod-child", name: "下单", parent_id: "mod-root", sort: 0, status: "normal", children: [] }] },
    { id: "mod-other", name: "履约", parent_id: null, sort: 1, status: "normal", children: [] },
  ],
  recycled: [],
};

const calls: { url: string; method: string; body: unknown }[] = [];

// 桩的可选开关。casesFail：首拉 503 一次（验错误条 + 重试恢复）。moduleTreeFail：模块树 503。
type Opts = {
  casesFail?: boolean;
  moduleTreeFail?: boolean;
  // 覆盖各类型的行集（默认功能三条 / 接口两条 / 场景一条 / UI 与性能为空）。
  byType?: Record<string, PlanLinkRow[]>;
  // 功能结论映射（/functional-cases 回包 items）；默认 [{link_id:"lkF",result:"pass",executed:true}]。
  functional?: PlanFunctionalCaseRow[];
};

function mockBackend(over: Opts = {}): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  calls.length = 0;
  let casesFailed = false;
  const handler = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    const resp = (status: number, json: unknown) => ({
      ok: status < 400, status,
      // 深拷同 planDetail.test.tsx：桩不许比真 fetch 更好说话——同引用两次 setState 会被
      // React 按同一性跳过，无限重取回路就永远测不出。
      json: async () => JSON.parse(JSON.stringify(json)) as unknown,
    }) as unknown as Response;
    if (url.startsWith("/api/v1/functional-modules/tree") && method === "GET") {
      if (over.moduleTreeFail) {
        return resp(503, { code: "module_tree_unavailable", message: "模块服务暂不可用", details: {} });
      }
      return resp(200, MODULE_TREE);
    }
    if (url.startsWith("/api/v1/plans/p1/functional-cases?") && method === "GET") {
      const items = over.functional ?? [
        { link_id: "lkF", case_id: "fc1", num: "FC-1", name: "登录功能用例", priority: "P1",
          module_id: "mod-root", result: "pass", comment: "手工核过", executed: true,
          executed_by: "u1", executed_at: "2026-11-19T09:00:00+08:00" },
      ];
      return resp(200, { items, next_cursor: null });
    }
    if (url.startsWith("/api/v1/plans/p1/cases?") && method === "GET") {
      if (over.casesFail && !casesFailed) {
        casesFailed = true;
        return resp(503, { code: "cases_unavailable", message: "类型服务暂不可用：分片超时", details: {} });
      }
      const byType: Record<string, PlanLinkRow[]> = over.byType ?? {
        functional: [
          link("lkF", { subject_type: "functional_case", subject_id: "fc1", subject_name: "登录功能用例" }),
          link("lkF2", { subject_type: "functional_case", subject_id: "fc2", subject_name: "下单功能用例" }),
          link("lkF3", { subject_type: "functional_case", subject_id: "fc3", subject_name: "履约功能用例" }),
        ],
        api: [link("lk1", { subject_id: "c1", subject_name: "登录用例" }),
          link("lk2", { subject_id: "c2", subject_name: "下单用例", env_id: "e1" }),
          link("lk9", { subject_id: "c9", subject_name: "跨页用例" })],
        api_scenario: [link("lkS1", { subject_type: "scenario", subject_id: "s1", subject_name: "结算主链路" })],
        ui: [], performance: [],
      };
      const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      const t = q.get("type") ?? "";
      if (!(t in byType)) {
        return resp(422, { code: "invalid_type", message: "type 不在页签词表内", details: {} });
      }
      let items: PlanLinkRow[] = byType[t];
      const kw = q.get("keyword");
      if (kw) items = items.filter((l) => l.subject_name.includes(kw));
      const mine = (q.get("mine_only") ?? "").toLowerCase() === "true";
      if (mine) items = items.filter((l) => l.executor_id === "u1");
      const moduleId = q.get("module_id");
      if (moduleId && t === "functional") {
        const fcModule: Record<string, string> = { fc1: "mod-root", fc2: "mod-child", fc3: "mod-other" };
        const subtree = new Set<string>([moduleId]);
        if (moduleId === "mod-root") subtree.add("mod-child");
        items = items.filter((l) => subtree.has(fcModule[l.subject_id] ?? ""));
      }
      const cur = Number(q.get("current") ?? "1");
      const size = Number(q.get("size") ?? "50");
      const start = (cur - 1) * size;
      return resp(200, { items: items.slice(start, start + size), next_cursor: null, total: items.length });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  };
  global.fetch = vi.fn(handler) as unknown as typeof fetch;
  return handler;
}

const gets = (frag: string) => calls.filter((c) => c.method === "GET" && c.url.includes(frag));
const qsOf = (url: string): URLSearchParams =>
  new URLSearchParams(url.slice(url.indexOf("?") + 1));

afterEach(() => {
  cleanup();
  // RowActions 的 ⋯ 菜单与 Modal.confirm 都挂在 body 上、antd 不销毁展开过的浮层：
  // 上一用例开过的菜单/弹窗会混进下一用例的「不在 DOM」断言（planDetail.test.tsx 同款对策）。
  document.querySelectorAll(".ant-dropdown, .ant-modal-confirm").forEach((n) => n.remove());
  localStorage.clear();
});

beforeEach(() => {
  cleanup();
  document.querySelectorAll(".ant-dropdown, .ant-modal-confirm").forEach((n) => n.remove());
  localStorage.clear();
});

const FULL_PERMS = ["testplan:link:read", "testplan:link:delete", "testplan:functional:execute"];

interface RenderOpts {
  tab?: PlanCaseTab;
  perms?: string[];
  status?: PlanStatusOut | null;
  archived?: boolean;
  refreshToken?: number;
  onStatusChanged?: () => void;
}

function renderTab(opts: RenderOpts = {}) {
  const tab = opts.tab ?? PLAN_TYPE_TABS[1]; // 默认接口页签（两轴折叠结论，无模块入口）
  const onStatusChanged = opts.onStatusChanged ?? (() => undefined);
  const view = render(
    <CaseTypeTab
      tab={tab}
      planId="p1"
      projectId="p1"
      perms={opts.perms ?? FULL_PERMS}
      status={opts.status === undefined ? status() : opts.status}
      archived={opts.archived ?? false}
      refreshToken={opts.refreshToken ?? 0}
      onStatusChanged={onStatusChanged}
    />,
  );
  return { ...view, onStatusChanged };
}

describe("CaseTypeTab（默认导出直挂）", () => {
  it("缺 testplan:link:read：整节只画告警条，表格不渲染、/cases 零请求（读门在 effect 里也守）", async () => {
    mockBackend();
    renderTab({ perms: ["testplan:link:delete"], onStatusChanged: vi.fn() });
    // 告警条在场、说人话；SectionCard（plan-detail-cases-api）整块不渲染——缺位不演空表。
    const alert = await screen.findByTestId("plan-detail-cases-noread-api");
    expect(alert.textContent).toContain("当前项目没有 testplan:link:read 权限");
    expect(screen.queryByTestId("plan-detail-cases-api")).toBeNull();
    expect(screen.queryByTestId("plan-case-kw-api")).toBeNull();
    // 读门是双保险：组件 return 告警条，load() 开头还有 canLinkRead 守卫——两处都断。
    await waitFor(() => expect(gets("/plans/p1/cases")).toHaveLength(0));
    expect(gets("/plans/p1/functional-modules/tree")).toHaveLength(0);
    expect(gets("/plans/p1/functional-cases?")).toHaveLength(0);
  });

  it("非功能页签：按 link_id join 实时状态，join 不上诚实画「—」（跨页常态，不现算）", async () => {
    mockBackend();
    renderTab({ tab: PLAN_TYPE_TABS[1] }); // api 页签
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lk1")).not.toBeNull());
    // lk1 被 status 覆盖（passed, executed, 非 executing）→ 画「通过」Tag，data-result 落原值。
    const passed = screen.getByTestId("plan-link-result-lk1");
    expect(passed.getAttribute("data-result")).toBe("passed");
    expect(passed.getAttribute("data-executing")).toBe("false");
    expect(passed.textContent).toContain("通过");
    expect(screen.queryByTestId("plan-link-executing-lk1")).toBeNull();
    // lk2 {executing:true, result:"none"} → 画「执行中」，且**不画**「未执行」（跑着≠没跑过）。
    const running = screen.getByTestId("plan-link-result-lk2");
    expect(running.getAttribute("data-executing")).toBe("true");
    expect(screen.getByTestId("plan-link-executing")).toBeTruthy();
    expect(running.textContent).not.toContain("未执行");
    // lk9 不在 status.links 里 → 「—」+ data-result="unknown"，后端没答就不编结论。
    const unknown = screen.getByTestId("plan-link-result-lk9");
    expect(unknown.getAttribute("data-result")).toBe("unknown");
    expect(unknown.textContent).toBe("—");
  });

  it("功能页签：结论走功能四值（精确原值），且只画模块树入口；/status 的两轴折叠不参与", async () => {
    mockBackend();
    renderTab({ tab: PLAN_TYPE_TABS[0] }); // functional 页签
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lkF")).not.toBeNull());
    // lkF 的结论来自 /functional-cases（result:"pass", executed:true）→ 精确画「通过」。
    await waitFor(() => expect(
      screen.getByTestId("plan-func-result-lkF").getAttribute("data-result"),
    ).toBe("pass"));
    const fc = screen.getByTestId("plan-func-result-lkF");
    expect(fc.textContent).toContain("通过");
    // lkF2/lkF3 不在结论映射里（不在前 200 条或没取到）→ 诚实画「—」，不拿 status 反推。
    expect(screen.getByTestId("plan-func-result-lkF2").getAttribute("data-result")).toBe("unknown");
    // 功能页签才画只读模块树入口；结论列不借 LinkResultCell（plan-link-result- 不出现）。
    expect(screen.getByTestId("plan-case-module-functional")).toBeTruthy();
    expect(screen.queryByTestId(/^plan-link-result-/)).toBeNull();
    // 功能结论独立取数：/functional-cases 恰一条、size 上限 200。
    await waitFor(() => expect(gets("/plans/p1/functional-cases?")).toHaveLength(1));
    expect(qsOf(gets("/plans/p1/functional-cases?")[0]!.url).get("size")).toBe("200");
  });

  it("非功能页签不画模块树入口（不摆一个用不上的选择器）", async () => {
    mockBackend();
    renderTab({ tab: PLAN_TYPE_TABS[1] }); // api 页签
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lk1")).not.toBeNull());
    expect(screen.queryByTestId("plan-case-module-api")).toBeNull();
    // 非功能页签也不拉模块树（loadModuleTree 的 isFunc 守卫）——零请求。
    expect(gets("/plans/p1/functional-modules/tree")).toHaveLength(0);
  });

  it("行操作矩阵：单动作原样画钮、归档吞掉记录结论；三动作才套 RowActions⋯", async () => {
    // ① 功能 + read+delete（无 functional:execute）：canExec=false → actCount=2（历史+摘除）
    //    → RowActions，主操作退成「历史」。
    mockBackend();
    renderTab({ tab: PLAN_TYPE_TABS[0], perms: ["testplan:link:read", "testplan:link:delete"] });
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lkF")).not.toBeNull());
    expect(screen.getAllByTestId("plan-case-row-actions").length).toBeGreaterThan(0);
    expect(screen.getByTestId("plan-func-history-lkF")).toBeTruthy(); // 主操作=历史
    expect(screen.queryByTestId("plan-func-exec-lkF")).toBeNull(); // 无 execute 权限 → 记录结论不渲染

    // ② 功能 + read+delete+execute + 归档：canExec 被 archived 吞 → actCount 回 2（历史+摘除）。
    mockBackend();
    cleanup();
    renderTab({ tab: PLAN_TYPE_TABS[0], archived: true });
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lkF")).not.toBeNull());
    expect(screen.getAllByTestId("plan-case-row-actions").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("plan-func-exec-lkF")).toBeNull(); // 归档是终态：记录结论钮消失
    expect(screen.getByTestId("plan-func-history-lkF")).toBeTruthy();

    // ③ 功能 + read+delete+execute（未归档）：actCount=3 → RowActions，主操作=「记录结论」。
    mockBackend();
    cleanup();
    renderTab({ tab: PLAN_TYPE_TABS[0] });
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lkF")).not.toBeNull());
    expect(screen.getAllByTestId("plan-case-row-actions").length).toBeGreaterThan(0);
    expect(screen.getByTestId("plan-func-exec-lkF")).toBeTruthy(); // 主操作=记录结论
  });

  it("接口页签只剩摘除一个把手：单动作原样画钮、不套 ⋯；缺 delete 权限则操作列整格不画", async () => {
    // ① 有 read+delete（无 functional:execute，非功能）：actCount=1 → 原样画「摘除」危险钮。
    mockBackend();
    renderTab({ tab: PLAN_TYPE_TABS[1], perms: ["testplan:link:read", "testplan:link:delete"] });
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lk1")).not.toBeNull());
    expect(screen.getByTestId("plan-case-remove-lk1")).toBeTruthy();
    expect(screen.queryByTestId("plan-case-row-actions")).toBeNull(); // 单动作不合并

    // ② 只有 read（无 delete）：actCount=0 → 操作列 render 返回 null，摘除钮不渲染。
    mockBackend();
    cleanup();
    renderTab({ tab: PLAN_TYPE_TABS[1], perms: ["testplan:link:read"] });
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lk1")).not.toBeNull());
    expect(screen.queryByTestId("plan-case-remove-lk1")).toBeNull();
    expect(screen.queryByTestId("plan-case-row-actions")).toBeNull();
  });

  it("refreshToken 直增：本页签重取（外部「刷新」的接线）；缺读权限时连重取的门也一起守", async () => {
    mockBackend();
    const { rerender } = renderTab({ tab: PLAN_TYPE_TABS[1], refreshToken: 0 });
    await waitFor(() => expect(gets("/plans/p1/cases")).toHaveLength(1));
    // 外部刷新（refreshToken 0→1）触发 load 重跑：首拉之外恰再多一条 /cases。
    rerender(
      <CaseTypeTab
        tab={PLAN_TYPE_TABS[1]} planId="p1" projectId="p1" perms={FULL_PERMS}
        status={status()} archived={false} refreshToken={1} onStatusChanged={() => undefined}
      />,
    );
    await waitFor(() => expect(gets("/plans/p1/cases")).toHaveLength(2));

    // 正对照：缺 link:read 时即便 refreshToken 再增，也一条 /cases 都不发（读门双保险）。
    mockBackend();
    cleanup();
    const noRead = renderTab({ tab: PLAN_TYPE_TABS[1], perms: [], refreshToken: 0 });
    await screen.findByTestId("plan-detail-cases-noread-api");
    noRead.rerender(
      <CaseTypeTab
        tab={PLAN_TYPE_TABS[1]} planId="p1" projectId="p1" perms={[]}
        status={status()} archived={false} refreshToken={1} onStatusChanged={() => undefined}
      />,
    );
    await waitFor(() => expect(gets("/plans/p1/cases")).toHaveLength(0));
  });

  it("首拉失败：错误条留后端原话，空态转 error 变体给「重试」把手；重试恢复画出行", async () => {
    mockBackend({ casesFail: true });
    renderTab({ tab: PLAN_TYPE_TABS[1] });
    // 错误条在场、message 是冻结措辞、description 是后端原话（独特到不可能被硬编码）。
    const alert = await screen.findByTestId("plan-detail-cases-error-api");
    expect(alert.textContent).toContain("这一类用例加载失败");
    expect(alert.textContent).toContain("类型服务暂不可用：分片超时");
    // 空态转 error 变体：title 改口「原因见上方错误条」，primary 给原地「重试」。
    expect(await screen.findByText("没取到这一类用例——原因见上方错误条")).toBeTruthy();
    const retry = screen.getByTestId("plan-case-retry-api");
    // antd Button 对两字 CJK 标签自动插空格（「重 试」），断言按去空格后的字面比对。
    expect(retry.textContent?.replace(/\s/g, "")).toContain("重试");
    // 点重试 → 再发一条 /cases（casesFailed 闩放行第二次）→ 画出行、错误条消失。
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lk1")).not.toBeNull());
    expect(gets("/plans/p1/cases")).toHaveLength(2);
    expect(screen.queryByTestId("plan-detail-cases-error-api")).toBeNull();
  });

  it("筛空态：括号只提当前活着的条件——开关活着不提「清空关键词」；两活才两个都提", async () => {
    // ① 只开「只看指派给我的」：桩里没有指派给 u1 的行 → 筛空；空态**不**提「清空关键词」
    //    （输入框本来是空的，指着它撒谎），只提「关掉「只看指派给我的」」。
    mockBackend({ byType: { api: [link("lk1", { subject_id: "c1", subject_name: "登录用例", executor_id: "u2" })] } });
    renderTab({ tab: PLAN_TYPE_TABS[1] });
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lk1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-case-mine-api"));
    const onlyMine = await screen.findByText("当前筛选下没有这一类用例（关掉「只看指派给我的」看全部）");
    expect(onlyMine.textContent).not.toContain("清空关键词");
    // 「清除筛选」一把把手清掉全部：点完条件都不在请求里、行回来。
    fireEvent.click(screen.getByTestId("plan-case-clear-api"));
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lk1")).not.toBeNull());
    const q = qsOf(gets("/plans/p1/cases").at(-1)!.url);
    expect(q.has("mine_only")).toBe(false);
    expect(q.has("keyword")).toBe(false);

    // ② 开关 + 关键词都活：空态把两个都提出来（「并」连接），一个都不藏。
    //    两个条件要**同时活着**才拼出双条件文案：先勾开关、再敲关键词回车，等行真的筛空。
    mockBackend({ byType: { api: [link("lk1", { subject_id: "c1", subject_name: "登录用例", executor_id: "u2" })] } });
    cleanup();
    renderTab({ tab: PLAN_TYPE_TABS[1] });
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lk1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-case-mine-api"));
    // 勾开关会触发一次重取（mine_only=true）；等它落地再敲关键词，否则两个条件的 state
    // 更新会撞在同一拍上、后一个 change 覆盖前一个（React 批处理 + 同一 render 周期）。
    await waitFor(() => expect(gets("/plans/p1/cases")).toHaveLength(2));
    const kw = screen.getByTestId("plan-case-kw-api") as HTMLInputElement;
    fireEvent.change(kw, { target: { value: "不存在的名字" } });
    // Input.Search 回车提交要 keyDown+keyUp 成对（planDetail.test.tsx:2198-2199 同款）。
    fireEvent.keyDown(kw, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    fireEvent.keyUp(kw, { key: "Enter", code: "Enter" });
    // 等最后一条请求把两个条件都带上（mine_only + keyword + current=1），再等行筛空。
    await waitFor(() => {
      const last = gets("/plans/p1/cases").at(-1);
      expect(last).toBeTruthy();
      const q = qsOf(last!.url);
      expect(q.get("mine_only")).toBe("true");
      expect(q.get("keyword")).toBe("不存在的名字");
      expect(q.get("current")).toBe("1");
    });
    await waitFor(() => expect(screen.queryByTestId("plan-case-row-lk1")).toBeNull());
    const both = await screen.findByText(
      "当前筛选下没有这一类用例（关掉「只看指派给我的」并清空关键词看全部）");
    expect(both).toBeTruthy();
  });

  it("环境列诚实：env_id 空画「沿用对象默认」，非空画短 id（生码不编名）", async () => {
    mockBackend();
    renderTab({ tab: PLAN_TYPE_TABS[1] });
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lk1")).not.toBeNull());
    // lk1 env_id=null → ENV_INHERIT（空 ≠「无环境」，执行时回落到对象自己的环境）。
    expect(screen.getByTestId("plan-case-env-lk1").textContent).toBe(ENV_INHERIT);
    // lk2 env_id="e1"（≤8 字符不截断）→ 原样画短 id。
    expect(screen.getByTestId("plan-case-env-lk2").textContent).toBe("e1");
  });
});