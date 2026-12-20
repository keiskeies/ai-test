// CaseList 回收 409「被场景引用」（D86）——用例侧。接口侧同形状的用例在
// pages/api.test.tsx（共用 ScenarioRefsBlockModal，两处都要各自钉住接线）。
// 手法照抄 uiElements/notifyChannels：global.fetch 全 mock。
// 三条最要紧的钉：
// ① 409 拦截弹窗点名引用场景与命中步骤（旧代码 `catch { /* toast */ }` 把 details 全丢了）；
// ② reason=missing_scenario_read → 说明需要 scenario:read 且 **不给 force**
//    （后端 case_services.py:269 对 hidden 连 force 一起拦，摆按钮 = 假门）；
// ③ 点 force → 第二个请求 body 里 force === true（fetch 调用序列断言，不只看 UI）。
// 正对照：200 正常删除仍删成功、success 照常、列表刷新。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConfigProvider, message, Modal } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import CaseList from "./CaseList";
import type { ApiDef, CaseRow } from "./api";

const DEF: ApiDef = {
  id: "d1", project_id: "p1", module_id: null, name: "查询订单", method: "GET",
  path: "/order/{id}", request: null, status: "complete", version: 1,
  owner_id: null, project_public: true,
};
function caseRow(over: Partial<CaseRow> = {}): CaseRow {
  return {
    id: "c1", project_id: "p1", definition_id: "d1", name: "已支付订单", priority: "P0",
    request: null, assertions: [], dataset_id: null, sort: 1, status: "normal",
    effective_request: { method: "GET", url: "https://x.test/order/1" } as never, ...over,
  };
}

const SCENARIOS = [
  { scenario_id: "s1", scenario_name: "下单主链路", step_keys: ["k1", "k2"] },
  { scenario_id: "s2", scenario_name: "回归集", step_keys: ["k9"] },
];

type DelBehavior = "blocked" | "hidden" | "ok" | "blocked_then_ok";

function mockBackend(rows: CaseRow[], deleteBehavior: DelBehavior, fullCount = 2) {
  let deleteTried = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST" && url.includes("/api-cases/c1/delete")) {
      deleteTried += 1;
      if (deleteBehavior === "ok" || (deleteBehavior === "blocked_then_ok" && deleteTried > 1)) {
        return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response;
      }
      // 用例侧 details 顶层键是 case_id（case_services._blocked:114），接口侧才是 definition_id
      const details = deleteBehavior === "hidden"
        ? { case_id: "c1", count: 3, scenarios: [], reason: "missing_scenario_read" }
        : { case_id: "c1", count: fullCount, scenarios: SCENARIOS };
      return { ok: false, status: 409, json: async () => ({
        code: "referenced_by_scenario", message: "该用例被引用，不能回收", details,
      }) } as unknown as Response;
    }
    // 这行被「按标记删 W4 探针」连带删过一次，留下 :64/:65 的孤儿三元分支 → esbuild 在 :64
    // 报 Unexpected "?"、整个文件不收集（门禁⑥ 的 numFailedTests=0 因此是假绿）。按 HEAD 原形恢复。
    return { ok: true, status: 200, json: async () => (url.includes("/api-cases?")
      ? { items: rows, next_cursor: null }
      : { items: [], next_cursor: null }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  cleanup();
  // RowActions 的 ⋯ 菜单挂在 body 上，且 antd 默认不销毁展开过的浮层：
  // 上一用例开过的菜单会带着 case-del 混进下一用例的「不在 DOM」断言（uiCases.test.tsx 同款）。
  document.querySelectorAll(".ant-dropdown").forEach((n) => n.remove());
  localStorage.clear();
});
// 本仓 vitest 未开 globals → RTL 自动 cleanup 没挂上（PlanListCard.test.tsx:10 同款注释）
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function renderList(rows: CaseRow[], deleteBehavior: DelBehavior, fullCount = 2) {
  mockBackend(rows, deleteBehavior, fullCount);
  // motion:false —— rc-motion 的 leave 动画在 jsdom 里不完成，destroyOnHidden 的弹窗
  // 关掉后节点会永远留在 DOM，「关掉弹窗」这条断言就测不了（与 motion 开关无关的
  // 生产行为，这里只是让卸载在测试里落得到）。
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <CaseList def={DEF} envId={null} perms={["*"]} />
    </ConfigProvider>,
  );
}

/** 行操作 = 行内圆形按钮（执行/编辑/复制/回收）+ ⋯ 菜单（调试/转压测/查看引用/执行历史）。
 *  次要动作要先展开菜单；expectId 传这一行菜单里必现的项，当「菜单真的展开了」的同步点。 */
async function openRowMenu(index = 0, expectId = "case-debug"): Promise<void> {
  const more = (await screen.findAllByTestId("case-row-actions-more"))[index];
  fireEvent.click(more);
  await waitFor(() => expect(screen.getByTestId(expectId)).toBeTruthy());
}

/** 点本行行内圆形「回收」→ 确认框里的 [回收]（限定在 Modal.confirm 内：行内圆形按钮的
 *  aria-label 也是「回收」，全局按角色查会撞到它自己；antd 两字按钮自动空格成「回 收」）。 */
async function confirmRecycle() {
  fireEvent.click(await screen.findByTestId("case-del"));
  // 等**刚开的那一层** Modal.confirm 框里的「回收」按钮出现（取最后一个：静态 Modal.confirm
  // 关掉的旧框仍留在 body 里；行内圆形按钮的 aria-label 也是「回收」，全局按角色查会撞到它自己；
  // 标题节点 antd 会画两份（.ant-modal-title + .ant-modal-confirm-title），也不能拿文字当锚点）。
  const okBtn = await waitFor(() => {
    const els = document.querySelectorAll(".ant-modal-confirm");
    const box = els[els.length - 1] as HTMLElement | undefined;
    if (!box) throw new Error("回收确认框没出现");
    const btn = within(box).queryByRole("button", { name: /^回\s*收$/ });
    if (!btn) throw new Error("确认框按钮还没出来");
    return btn;
  });
  fireEvent.click(okBtn);
}
function deleteBodies(): Record<string, unknown>[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]).includes("/api-cases/c1/delete"))
    .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
}
function listGets(): number {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]).includes("/api-cases?")).length;
}

describe("CaseList 回收 409「被场景引用」（D86）", () => {
  it("409 明细可见：弹窗点名每个引用场景与命中步骤", async () => {
    renderList([caseRow()], "blocked");
    await screen.findByTestId("case-row");
    await confirmRecycle();
    const box = await screen.findByTestId("case-scenario-block");
    expect(box.textContent).toContain("下单主链路");
    expect(box.textContent).toContain("k1、k2");
    expect(box.textContent).toContain("回归集");
    expect(box.textContent).toContain("k9");
    expect(box.textContent).toContain("回收不会删除用例");
    expect(box.textContent).toContain("restore 后原样回来");
    expect(box.querySelector("a")?.getAttribute("href")).toBe("#/scene/s1");
  });

  it("count 大于列出条数 → 说明「等 N 个场景」", async () => {
    renderList([caseRow()], "blocked", 7);
    await screen.findByTestId("case-row");
    await confirmRecycle();
    expect((await screen.findByTestId("case-scenario-block")).textContent).toContain("等 7 个场景");
  });

  it("明细被隐瞒（reason=missing_scenario_read）→ 说明需要 scenario:read，且不给 force 按钮", async () => {
    renderList([caseRow()], "hidden");
    await screen.findByTestId("case-row");
    await confirmRecycle();
    const box = await screen.findByTestId("case-scenario-block");
    expect(screen.getByTestId("case-scenario-block-hidden").textContent).toContain("scenario:read");
    expect(box.textContent).toContain("3");
    expect(box.textContent).toContain("未回收场景引用");
    // 旧缺陷回归钉：details 不许再化成一句 toast，也不许退化成「没人引用」
    expect(screen.queryByText(/还没有|无引用/)).toBeNull();
    // 后端对 hidden 连 force 一起拦 → UI 压根不摆这扇假门
    expect(screen.queryByTestId("case-scenario-block-force")).toBeNull();
  });

  it("点 [仍要回收] → 第二个请求 body force === true（fetch 调用序列断言）", async () => {
    renderList([caseRow()], "blocked_then_ok");
    await screen.findByTestId("case-row");
    await confirmRecycle();
    await screen.findByTestId("case-scenario-block");
    fireEvent.click(await screen.findByTestId("case-scenario-block-force"));
    await waitFor(() => expect(deleteBodies().length).toBe(2));
    expect("force" in deleteBodies()[0]).toBe(false);
    expect(deleteBodies()[1].force).toBe(true);
    expect(deleteBodies()[1].project_id).toBe("p1");
    await waitFor(() => expect(screen.queryByTestId("case-scenario-block")).toBeNull());
  });

  it("正对照：200 正常删除仍然删成功——body 不带 force、success 照常、列表刷新", async () => {
    const spy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    renderList([caseRow()], "ok");
    await screen.findByTestId("case-row");
    const before = listGets();
    await confirmRecycle();
    await waitFor(() => expect(deleteBodies().length).toBe(1));
    expect(deleteBodies()[0]).toEqual({ project_id: "p1" });
    await waitFor(() => expect(spy.mock.calls.some((c) => String(c[0]).includes("用例已放入回收站"))).toBe(true));
    expect(screen.queryByTestId("case-scenario-block")).toBeNull();
    await waitFor(() => expect(listGets()).toBeGreaterThan(before));
    spy.mockRestore();
  });
});

// ── 覆盖列（CaseList.tsx:336-341）两条腿逐字钉 ────────────────────────────────
// 实现口径（真实字面量抄自 CaseList.tsx:21-26，改动生产常量这里必红）：
//   OVERLAY_KEYS = [method, url, params, headers, auth, body, timeout_ms]
//   KEY_LABEL = { method:"方法", url:"URL", params:"参数", headers:"请求头",
//                 auth:"认证", body:"Body", timeout_ms:"超时" }
//   keys = OVERLAY_KEYS.filter(k => k in (r.request ?? {}))
//   有键 → Tag case-overlay：keys.map(k => KEY_LABEL[k]).join("/")
//   无键 → 蓝色 Tag case-inherit「全继承」；request 为 null/undefined 时
//   由 `?? {}` 守卫兜成空对象，同样走全继承腿。
describe("CaseList 覆盖列：case-overlay 键序/标签/分隔符 与 case-inherit 全继承", () => {
  function rowWithRequest(req: Record<string, unknown> | null | undefined): CaseRow {
    return caseRow({ id: "cx", name: "覆盖行", request: req as Record<string, unknown> | null });
  }

  it("命中键按 OVERLAY_KEYS 定序、KEY_LABEL 定名、\"/\" 拼接：request 键乱序塞入也只出 OVERLAY_KEYS 顺序", async () => {
    // 插入序刻意倒着写：若实现退化成 Object.keys(request) 顺序，第一条必红
    renderList([rowWithRequest({ timeout_ms: 10, body: {}, url: "/x", method: "POST" })], "ok");
    expect((await screen.findByTestId("case-overlay")).textContent).toBe("方法/URL/Body/超时");
    expect(screen.queryByTestId("case-inherit")).toBeNull();

    cleanup();
    renderList([rowWithRequest({ headers: {}, params: {} })], "ok");
    expect((await screen.findByTestId("case-overlay")).textContent).toBe("参数/请求头");

    cleanup();
    renderList([rowWithRequest({ auth: {} })], "ok");
    expect((await screen.findByTestId("case-overlay")).textContent).toBe("认证"); // 单键无分隔符
  });

  it("request 为空对象/null/undefined 都走「全继承」腿：?? {} 守卫兜住 null 与缺键", async () => {
    for (const req of [{}, null, undefined] as const) {
      cleanup();
      renderList([rowWithRequest(req)], "ok");
      const tag = await screen.findByTestId("case-inherit");
      expect(tag.textContent).toBe("全继承");
      expect(tag.className).toContain("ant-tag-blue"); // 蓝标是 inherit 腿的样式钉
      expect(screen.queryByTestId("case-overlay")).toBeNull();
    }
  });
});

// ── 调试 422 前置失败进结果面板（第二十二轮修复 3）─────────────────────────────
// 注释承诺的「缺变量/不可执行这类前置失败」在后端是两条码：validation_error
// （services.py:432，details.var）与 validation_failed（services.py:397，不可执行）。
// 旧守卫只认前者，「不可执行」落回裸 toast，面板与下一步话术永远出不来。
// 纯 UI 造不出「无有效请求」的用例（保存拒空 URL、api.tsx 必带请求对象），
// 所以按 legacy/agent 建的草稿定义的真实应答直接 stub /api-debug。
function mockDebugFail(code: string, msg: string, details: unknown) {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api-debug")) {
      return { ok: false, status: 422, json: async () => ({ code, message: msg, details }) } as unknown as Response;
    }
    if (url.includes("/api-cases?")) {
      return { ok: true, status: 200, json: async () => ({ items: [caseRow()], next_cursor: null }) } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => ({ items: [], next_cursor: null }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

async function debugOnceStubbed(code: string, msg: string, details: unknown) {
  mockDebugFail(code, msg, details);
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <CaseList def={DEF} envId={null} perms={["*"]} />
    </ConfigProvider>,
  );
  await openRowMenu(0, "case-debug");
  fireEvent.click(screen.getByTestId("case-debug"));
}

describe("调试 422 前置失败：面板 + 下一步，且不挂「让 Pilot 分析」", () => {
  it("validation_failed（不可执行）→ 面板出现且带后端原话", async () => {
    await debugOnceStubbed("validation_failed", "用例不可执行：定义无请求对象且用例未覆盖 url", null);
    const panel = await screen.findByTestId("case-debug-panel");
    expect(panel.textContent).toContain("用例不可执行：定义无请求对象且用例未覆盖 url");
  });

  it("validation_failed 无 var → 下一步给「编辑用例补上 URL」（旧守卫下整句都不存在）", async () => {
    await debugOnceStubbed("validation_failed", "用例不可执行：定义无请求对象且用例未覆盖 url", null);
    const panel = await screen.findByTestId("case-debug-panel");
    expect(panel.textContent).toContain("编辑用例补上 URL（或给接口定义补上请求对象）");
  });

  it("validation_error + details.var → 原有「绑数据集/定义变量」话术保持", async () => {
    await debugOnceStubbed("validation_error", "缺少变量：token", { var: "token" });
    const panel = await screen.findByTestId("case-debug-panel");
    expect(panel.textContent).toContain("缺少变量：token");
    expect(panel.textContent).toContain("绑一个数据集（执行时取首行供给变量）或在环境/全局配置里定义 token");
    // var 腿不许顺带带上不可执行的下一步
    expect(panel.textContent).not.toContain("编辑用例补上 URL");
  });

  it("前置失败不挂「让 Pilot 分析」：请求根本没发出去，草稿会写成「发了没回」的假话", async () => {
    await debugOnceStubbed("validation_failed", "用例不可执行：定义无请求对象且用例未覆盖 url", null);
    await screen.findByTestId("case-debug-panel");
    expect(screen.queryByTestId("debug-ask-pilot")).toBeNull();
  });

  it("非前置族的错误码（server_error）→ 面板不出现，仍归 toast 管", async () => {
    await debugOnceStubbed("server_error", "后端炸了", null);
    await waitFor(() => expect((global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .some((c) => String(c[0]).includes("/api-debug"))).toBe(true));
    // 给 catch 一个落定窗口后仍然没有面板（不是时序慢）
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("case-debug-panel")).toBeNull();
  });
});

// ── D228：接口用例「运行」（独立执行，落 api_case run）──────────────────────────
// 与「调试」共用后端执行链，但 trigger 记 manual；这里钉接线：POST 地址/入参、
// 通过/未通过两句话术、成功后刷新列表、没有 api:case:run 时不摆按钮。
function mockRun(passed: boolean) {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if ((init?.method ?? "GET").toUpperCase() === "POST" && url.includes("/api-cases/c1/run")) {
      return { ok: true, status: 200, json: async () => ({
        run_id: "r1", ok: true, passed, status: 200,
      }) } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => (url.includes("/api-cases?")
      ? { items: [caseRow()], next_cursor: null }
      : { items: [], next_cursor: null }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

function renderForRun(perms: string[], envId: string | null = "e1", onChanged?: () => void) {
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <CaseList def={DEF} envId={envId} perms={perms} onChanged={onChanged} />
    </ConfigProvider>,
  );
}

describe("D228 用例运行：POST /api-cases/{id}/run 与结论话术", () => {
  it("通过：入参带 project/case/env，回「执行通过」，并通知父级刷新", async () => {
    const ok = vi.spyOn(message, "success");
    const changed = vi.fn();
    mockRun(true);
    renderForRun(["*"], "e1", changed);
    await screen.findByTestId("case-row");
    fireEvent.click(await screen.findByTestId("case-run"));
    await waitFor(() => expect(ok).toHaveBeenCalled());
    expect(ok.mock.calls[0][0]).toContain("执行通过");
    const body = JSON.parse(String((global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .find((c) => String(c[0]).includes("/api-cases/c1/run"))?.[1]?.body)) as Record<string, unknown>;
    expect(body).toEqual({ project_id: "p1", case_id: "c1", env_id: "e1" });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("未通过：不说「通过」，回「断言未通过」", async () => {
    const warn = vi.spyOn(message, "warning");
    mockRun(false);
    renderForRun(["*"]);
    fireEvent.click(await screen.findByTestId("case-run"));
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(warn.mock.calls[0][0]).toContain("断言未通过");
  });

  it("没有 api:case:run 时不摆「运行」按钮（READONLY 的页面不画假门）", async () => {
    mockRun(true);
    renderForRun(["api:case:read", "api:debug:run"]);
    await screen.findByTestId("case-row");
    expect(screen.queryByTestId("case-run")).toBeNull();
  });
});

// ── 第二十三轮：列表取失败不许摊成「还没有用例」 ──
// 旧实现 `catch { setRows([]); }` + silent:true：GET 500/403 与「查到了 0 条」画同一张空态，
// 后端炸了会被读成「这个接口的用例被删空了」。第 7 处同款（datasets/reports/runs/scenes/
// api/adbCases 前六处已改）。Tab 计数同源：api.tsx:706 的「用例(N)」直接吃 onCount 的数。
function mockList(status: number | "fail_then_ok", code = "server_error") {
  let tries = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api-cases?")) {
      tries += 1;
      const fail = typeof status === "number" ? true : tries === 1;
      if (fail) {
        return { ok: false, status: typeof status === "number" ? status : 500,
          json: async () => ({ code, message: "列表取不到", details: {} }) } as unknown as Response;
      }
      // 成功分支的 json 行也被「按标记删探针」吃掉过（同上注）。取法由用例钉死：
      // 「回收站视图失败 → 下一次加载成功」在切回收站后 await case-row，故成功必须回一条。
      return { ok: true, status: 200,
        json: async () => ({ items: [caseRow()], next_cursor: null }) } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => ({ items: [], next_cursor: null }) } as unknown as Response;
  }) as unknown as typeof fetch;
}
function renderFailing(status: number | "fail_then_ok", code?: string,
  onCount?: (n: number | null) => void) {
  mockList(status, code);
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <CaseList def={DEF} envId={null} perms={["*"]} onCount={onCount} />
    </ConfigProvider>,
  );
}

describe("第二十三轮：用例列表取失败要说「没取到」", () => {
  it("500：亮横幅 + 空态改口，不许出现「还没有用例」；横幅没有 ×（× = 把失败抹成空列表）", async () => {
    renderFailing(500);
    const bar = await screen.findByTestId("case-load-error");
    expect(bar.textContent).toContain("用例列表没取到");
    expect(bar.textContent).toContain("可能是网络不通或后端没起");
    expect(screen.queryByText("还没有用例")).toBeNull();
    expect(document.querySelector(".ant-alert-close-icon")).toBeNull();
  });

  it("403：说「刷新不会改变结论」，不许翻译成「网络不通」", async () => {
    renderFailing(403, "forbidden");
    const bar = await screen.findByTestId("case-load-error");
    expect(bar.textContent).toContain("没有读取这个接口用例的权限");
    expect(bar.textContent).toContain("刷新不会改变结论");
    expect(bar.textContent).not.toContain("网络不通");
  });

  it("Tab 计数：失败后最后一次报的是 null，不是 0（api.tsx 收到 null 就只写「用例」）", async () => {
    const counts: (number | null)[] = [];
    renderFailing(500, "server_error", (n) => counts.push(n));
    await screen.findByTestId("case-load-error");
    expect(counts[counts.length - 1]).toBeNull();
  });

  it("回收站视图失败：说「回收站没取到」，不许说「回收站是空的」", async () => {
    renderFailing(500);
    await screen.findByTestId("case-load-error");
    fireEvent.click(screen.getByTestId("case-recycled-toggle"));
    expect(await screen.findByText("回收站列表没取到")).not.toBeNull();
    expect(screen.queryByText("回收站是空的")).toBeNull();
    expect(screen.getByText("回收站没取到，以上方的加载失败提示为准")).not.toBeNull();
  });

  it("下一次加载成功 → 横幅归零（failed 每次 load 先清，否则一次失败永远挂着）", async () => {
    renderFailing("fail_then_ok");
    await screen.findByTestId("case-load-error");
    fireEvent.click(screen.getByTestId("case-recycled-toggle"));
    await screen.findByTestId("case-row");
    expect(screen.queryByTestId("case-load-error")).toBeNull();
    expect(screen.queryByText("回收站没取到，以上方的加载失败提示为准")).toBeNull();
  });

  it("正对照：取成功不亮横幅，计数报真实条数", async () => {
    const counts: (number | null)[] = [];
    mockList("fail_then_ok");
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      return { ok: true, status: 200, json: async () => ({ items: [caseRow()], next_cursor: null }) } as unknown as Response;
    });
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <CaseList def={DEF} envId={null} perms={["*"]} onCount={(n) => counts.push(n)} />
      </ConfigProvider>,
    );
    await screen.findByTestId("case-row");
    expect(screen.queryByTestId("case-load-error")).toBeNull();
    expect(counts[counts.length - 1]).toBe(1);
  });
});

// ── 第三十三轮：数据集那腿取失败，不许把每行都标成「已删除」 ──
// 旧实现 `catch { setDatasets([]); }` + silent:true：/datasets 炸了 dsName 就是空表，
// 而列渲染写的是 dsName[id] ?? "已删除" —— 一次网络故障当场宣布「N 条用例的数据集都被删了」，
// 这是对数据的假陈述（不是降级）。dsDenied 单列：缺 api:dataset:read 重拉也不会有，
// 说「网络不通」会把权限问题误导成等一会儿就好。
function mockDs(dsStatus: number | "fail_then_ok") {
  // D508 后「数据集」列默认收起，而本组钉的就是这一列的口径句 → 显式全显
  //（默认显隐归 CaseList.d508.test.tsx）。beforeEach 已 clear，写在 render 前即可。
  localStorage.setItem("tp.listCols.api_case", JSON.stringify({ hidden: [] }));
  let dsTries = 0;
  const DS_OK = { items: [
    { id: "ds1", project_id: "p1", name: "订单参数", columns: ["id"], rows: [["1"]], row_count: 1 },
  ], next_cursor: null };
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/datasets?")) {
      dsTries += 1;
      const fail = typeof dsStatus === "number" ? true : dsTries === 1;
      if (fail) {
        return { ok: false, status: typeof dsStatus === "number" ? dsStatus : 500,
          json: async () => ({ code: "server_error", message: "数据集取不到", details: {} }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => DS_OK } as unknown as Response;
    }
    // 用例列表照常成功：本轴只动数据集这条腿
    return { ok: true, status: 200,
      json: async () => ({ items: [caseRow({ dataset_id: "ds1" })], next_cursor: null }) } as unknown as Response;
  }) as unknown as typeof fetch;
}
function renderWithDs(dsStatus: number | "fail_then_ok") {
  mockDs(dsStatus);
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <CaseList def={DEF} envId={null} perms={["*"]} />
    </ConfigProvider>,
  );
}

describe("第三十三轮：数据集取失败不许说成「已删除」", () => {
  it("500：数据集标签说「没取到」，不许宣布「已删除」", async () => {
    renderWithDs(500);
    const tag = await screen.findByTestId("case-dataset-tag");
    expect(tag.textContent).toBe("数据集没取到");
    expect(tag.textContent).not.toContain("已删除");
  });

  it("403：说缺 api:dataset:read，不许翻译成「网络不通」式的「没取到」", async () => {
    renderWithDs(403);
    const tag = await screen.findByTestId("case-dataset-tag");
    expect(tag.textContent).toBe("无数据集读取权限");
  });

  it("正对照：数据集取成功且 id 在里面 → 画真实名字", async () => {
    mockDs("fail_then_ok");
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/datasets?")) {
        return { ok: true, status: 200, json: async () => ({ items: [
          { id: "ds1", project_id: "p1", name: "订单参数", columns: ["id"], rows: [["1"]], row_count: 1 },
        ], next_cursor: null }) } as unknown as Response;
      }
      return { ok: true, status: 200,
        json: async () => ({ items: [caseRow({ dataset_id: "ds1" })], next_cursor: null }) } as unknown as Response;
    });
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <CaseList def={DEF} envId={null} perms={["*"]} />
      </ConfigProvider>,
    );
    const tag = await screen.findByTestId("case-dataset-tag");
    expect(tag.textContent).toBe("订单参数");
  });

  it("正对照：数据集取成功但 id 不在回包 → 仍说「已删除」（这才是真信号）", async () => {
    mockDs("fail_then_ok");
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/datasets?")) {
        return { ok: true, status: 200, json: async () => ({ items: [], next_cursor: null }) } as unknown as Response;
      }
      return { ok: true, status: 200,
        json: async () => ({ items: [caseRow({ dataset_id: "ds-missing" })], next_cursor: null }) } as unknown as Response;
    });
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <CaseList def={DEF} envId={null} perms={["*"]} />
      </ConfigProvider>,
    );
    const tag = await screen.findByTestId("case-dataset-tag");
    expect(tag.textContent).toBe("已删除");
  });
});

// ── D273：用例批量回收/恢复（正常视图批量回收，回收站批量恢复；不提供 force）────
// 与 api.tsx D251/D252 同口径：勾选 → Modal 确认 → POST batch-* 带 project_id + case_ids，
// 成功后清选择并重拉。批量条只在选中时出现（隐藏不是禁用）。
describe("CaseList 批量回收/恢复（D273）", () => {
  // Modal.confirm 静态弹窗挂 body 独立 root，cleanup 管不到；上一用例残留的确认框
  // 会让 .ant-modal-confirm 抓到旧的那个（按钮文案对不上）。每个用例前同步摘净。
  beforeEach(() => {
    Modal.destroyAll();
    document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  });
  function boxes(): HTMLElement[] {
    return Array.from(document.querySelectorAll('.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
  }
  function bodies(urlPart: string): Record<string, unknown>[] {
    return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => String(c[0]).includes(urlPart))
      .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
  }
  /** 批量入口 2026-12-11 从表上方横条改成行首竖排 ⋮ 菜单：勾选后先展开菜单，批量项才在 DOM 里。 */
  async function openBatch(): Promise<HTMLElement> {
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    return screen.findByTestId("case-batch-bar");
  }

  it("勾 2 行 → 批量回收：POST batch-delete 带这 2 个 case_ids；成功后清选择并重拉", async () => {
    const spy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    renderList([caseRow(), caseRow({ id: "c2", name: "第二用例" }), caseRow({ id: "c3", name: "第三用例" })], "ok");
    await screen.findAllByTestId("case-row");
    expect(screen.queryByTestId("case-batch-bar")).toBeNull();
    fireEvent.click(boxes()[0]);
    fireEvent.click(boxes()[1]);
    expect((await openBatch()).textContent).toContain("批量处理（选中 2 项）");
    fireEvent.click(screen.getByTestId("case-batch-delete"));
    fireEvent.click(await screen.findByRole("button", { name: "放入回收站" }));
    await waitFor(() => expect(bodies("/api-cases/batch-delete").length).toBe(1));
    expect(bodies("/api-cases/batch-delete")[0].project_id).toBe("p1");
    expect([...(bodies("/api-cases/batch-delete")[0].case_ids as string[])].sort()).toEqual(["c1", "c2"]);
    expect(spy.mock.calls.some((c) => String(c[0]).includes("2 条用例"))).toBe(true);
    // 选择清空后：行首竖排 ⋮ 与批量菜单一起消失（没有勾选就没有批量入口）
    await waitFor(() => expect(screen.queryByTestId("batch-menu-trigger")).toBeNull());
    expect(screen.queryByTestId("case-batch-bar")).toBeNull();
    spy.mockRestore();
  });

  it("回收站视图勾行 → 批量恢复：POST batch-restore 带 case_ids；取消选择清空", async () => {
    renderList([caseRow({ status: "recycled" }), caseRow({ id: "c2", name: "第二用例", status: "recycled" })], "ok");
    await screen.findAllByTestId("case-row");
    fireEvent.click(screen.getByTestId("case-recycled-toggle"));
    // 回收站视图的 mockBackend 仍返回同样行（桩不按 recycled 切片），菜单按 inRecycled 切到恢复
    fireEvent.click(boxes()[0]);
    await openBatch();
    expect(screen.getByTestId("case-batch-restore")).not.toBeNull();
    expect(screen.queryByTestId("case-batch-delete")).toBeNull();
    fireEvent.click(screen.getByTestId("case-batch-restore"));
    const m = await waitFor(() => {
      const el = document.querySelector(".ant-modal-confirm") as HTMLElement | null;
      if (!el) throw new Error("确认框未出现");
      return el;
    });
    fireEvent.click(within(m).getByRole("button", { name: /^恢\s*复$/ }));
    await waitFor(() => expect(bodies("/api-cases/batch-restore").length).toBe(1));
    expect(bodies("/api-cases/batch-restore")[0].case_ids).toEqual(["c1"]);
    await waitFor(() => expect(screen.queryByTestId("case-batch-bar")).toBeNull());
  });
});

// ── D333：用例关注星（重点：回收站视图里那枚星不能被前端自己摘掉）──────────────
describe("D333 用例关注", () => {
  /** 自带桩：mockBackend 只认 delete，关注回执要的是「操作后现查」的数字，得自己现算。 */
  function followMock(rows: CaseRow[], init: string[]) {
    const followed = new Set(init);
    const listUrls: string[] = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (/\/api-cases\/[^/?]+\/(un)?follow$/.test(url)) {
        const id = url.split("/api-cases/")[1].split("/")[0];
        if (url.endsWith("/unfollow")) followed.delete(id); else followed.add(id);
        return { ok: true, status: 200, json: async () => ({
          following: url.endsWith("/follow"), follower_count: followed.size }) } as unknown as Response;
      }
      if (url.includes("/api-cases?")) {
        listUrls.push(url);
        const wantF = new URL(url, "http://x").searchParams.get("followed_by_me") === "true";
        const items = rows.filter((r) => !wantF || followed.has(r.id))
          .map((r) => ({ ...r, followed: followed.has(r.id) }));
        return { ok: true, status: 200,
          json: async () => ({ items, next_cursor: null }) } as unknown as Response;
      }
      return { ok: true, status: 200,
        json: async () => ({ items: [], next_cursor: null }) } as unknown as Response;
    }) as unknown as typeof fetch;
    return { listUrls };
  }
  const renderWith = () => render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <CaseList def={DEF} envId={null} perms={["*"]} />
    </ConfigProvider>,
  );

  it("回收站视图里星照旧画、点得掉（后端 api_case_follow 不判回收站，前端不许先摘把手）", async () => {
    followMock([caseRow({ status: "recycled" })], ["c1"]);
    renderWith();
    await screen.findByTestId("case-follow-c1");
    fireEvent.click(screen.getByTestId("case-recycled-toggle"));
    await screen.findByTestId("case-follow-c1"); // 回收视图里那枚星还在
    expect(screen.getByTestId("case-follow-c1").getAttribute("data-followed")).toBe("1");
    // 视图轴开关在回收站页不出现（管「这一页给不给看」，与逐行摘星是两件事）
    expect(screen.queryByTestId("case-followed-only")).toBeNull();

    fireEvent.click(screen.getByTestId("case-follow-c1"));
    await waitFor(() => expect(screen.getByTestId("case-follow-c1")
      .getAttribute("data-followed")).toBe("0"));
    const call = (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .find((c) => /\/api-cases\/c1\/unfollow$/.test(String(c[0])));
    expect(JSON.parse(String(call![1]?.body))).toEqual({ project_id: "p1", case_id: "c1" });
  });

  it("「我关注的」上线的是 followed_by_me，且筛的是库里真关注的那行（含反向对照）", async () => {
    const h = followMock([caseRow(), caseRow({ id: "c2", name: "第二用例" })], ["c2"]);
    renderWith();
    await screen.findAllByTestId("case-row");
    expect(h.listUrls.some((u) => new URL(u, "http://x").searchParams.has("followed_by_me")))
      .toBe(false);

    fireEvent.click(screen.getByTestId("case-followed-only"));
    await waitFor(() => expect(screen.getAllByTestId("case-row").map((e) => e.textContent))
      .toEqual(["第二用例"]));
    const last = new URL(h.listUrls[h.listUrls.length - 1], "http://x").searchParams;
    expect(last.get("followed_by_me")).toBe("true");
    // 反向对照：没有这条，「把所有行都标成关注」的实现同样过
    fireEvent.click(screen.getByTestId("case-followed-only"));
    await waitFor(() => expect(screen.getAllByTestId("case-row")).toHaveLength(2));
  });
});

// ── D396：表头全选范围（接口用例列表是游标分页：无 total，只有 next_cursor）──
describe("D396 表头全选范围", () => {
  let posts: { url: string; body: Record<string, unknown> }[] = [];
  let gets: string[] = [];

  beforeEach(() => {
    Modal.destroyAll();
    document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  });

  /** 游标 = 已跳过的行数（字符串）。首屏 size=50 → cursor=50，全选再按 200 翻。 */
  function mockMany(total: number): void {
    posts = [];
    gets = [];
    const all = Array.from({ length: total }, (_, i) =>
      caseRow({ id: "c" + (i + 1), name: i === 0 ? "已支付订单" : "用例" + (i + 1) }));
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST" && url.includes("/api-cases/batch-")) {
        posts.push({ url, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
        return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response;
      }
      if (url.includes("/api-cases?")) {
        gets.push(url);
        const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
        const start = Number(q.get("cursor") ?? "0");
        const size = Number(q.get("size") ?? "50");
        const items = all.slice(start, start + size);
        const next = start + size < all.length ? String(start + size) : null;
        return { ok: true, status: 200,
          json: async () => ({ items, next_cursor: next }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => ({ items: [], next_cursor: null }) } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  const size200Gets = (): number => gets.filter((u) =>
    new URLSearchParams(u.slice(u.indexOf("?") + 1)).get("size") === "200").length;

  it("选择所有数据：按游标翻页拉全量，批量回收带全部 205 个 id", async () => {
    mockMany(205);
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <CaseList def={DEF} envId={null} perms={["*"]} />
      </ConfigProvider>,
    );
    await waitFor(() => expect(screen.getAllByTestId("case-row")).toHaveLength(10));

    // rc-table 在 tableLayout=fixed（D508）下会渲染一行 measure-row 复刻选择列表头，
    // 同一个 testid 两份——点表头那一份（第一份），同 api.test.tsx 的既有口径。
    fireEvent.click(screen.getAllByTestId("case-sel-scope")[0]);
    await waitFor(() => expect(screen.getByTestId("case-sel-menu")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("case-sel-menu")).getByText("选择所有数据（总数未知）"));
    // 全选要按游标翻页把 205 条拉回来（异步）：等行复选框落成勾上再展开菜单。
    await waitFor(() => {
      const bx = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type=checkbox]"));
      expect(bx.length > 0 && bx.every((b) => b.checked)).toBe(true);
    });
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    expect(screen.getByTestId("case-batch-bar").textContent).toContain("批量处理（选中 205 项）");
    expect(size200Gets()).toBe(2); // 200 + 5 两页

    fireEvent.click(screen.getByTestId("case-batch-delete"));
    const titles = await screen.findAllByText("把选中的 205 条用例放入回收站？");
    fireEvent.click(within(titles.at(-1)!.closest(".ant-modal") as HTMLElement)
      .getByRole("button", { name: /^放入回收站$/ }));
    await waitFor(() => {
      const call = posts.find((p) => p.url.includes("/api-cases/batch-delete"));
      expect(call).toBeTruthy();
      expect((call!.body as { case_ids: string[] }).case_ids.length).toBe(205);
    });
  });

  it("选择可见数据：只勾当前表格页 10 条，不发 size=200 的翻页请求", async () => {
    mockMany(205);
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <CaseList def={DEF} envId={null} perms={["*"]} />
      </ConfigProvider>,
    );
    await waitFor(() => expect(screen.getAllByTestId("case-row")).toHaveLength(10));
    const before = size200Gets();

    // rc-table 在 tableLayout=fixed（D508）下会渲染一行 measure-row 复刻选择列表头，
    // 同一个 testid 两份——点表头那一份（第一份），同 api.test.tsx 的既有口径。
    fireEvent.click(screen.getAllByTestId("case-sel-scope")[0]);
    await waitFor(() => expect(screen.getByTestId("case-sel-menu")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("case-sel-menu")).getByText("选择可见数据（共 10 条）"));
    await waitFor(() => {
      const bx = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type=checkbox]"));
      expect(bx.length > 0 && bx.every((b) => b.checked)).toBe(true);
    });
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    expect(screen.getByTestId("case-batch-bar").textContent).toContain("批量处理（选中 10 项）");
    expect(size200Gets()).toBe(before);
  });
});

// ── D417：空态自带主行动（三族 + 裁定 B 的回收站腿）────────────────────────
// 钉的四件事：
// ① 首次为空 → primary 就是「新建用例」本尊（复用 openCreate，和工具栏 case-new 同一个门）；
// ② 「我关注的」筛空 → 口径句改「当前筛选下没有关注中的用例」（旧指路句「点『看全部用例』」
//    指着要 canUpdate 才渲染的钮，是假门）+ 空态自带 case-empty-clear，点它 followed_by_me
//    真的从下一次请求里消失（fetch 断言，不只看 UI）；
// ③ 裁定 B：followedOnly 还开着就进回收站——空回收站说「回收站是空的」，不发筛选口径、
//    不给清除钮（回收站是数据集，不是被筛空的）；
// ④ 没有 api:case:create → 首次为空不摆新建钮；取数失败 → 两个钮都不出现（裁定 L：
//    错误态不请人清一个本来就没生效的筛选）。
describe("空态自带主行动（D417）", () => {
  /** 按 followed_by_me / recycled 真切片的桩：筛选轴与数据集轴各走各的。 */
  function d417Mock(rows: CaseRow[], followedIds: string[]) {
    const listUrls: string[] = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api-cases?")) {
        listUrls.push(url);
        const q = new URL(url, "http://x").searchParams;
        const items = q.get("recycled") === "true" ? []
          : rows.filter((r) => q.get("followed_by_me") !== "true" || followedIds.includes(r.id));
        return { ok: true, status: 200,
          json: async () => ({ items, next_cursor: null }) } as unknown as Response;
      }
      return { ok: true, status: 200,
        json: async () => ({ items: [], next_cursor: null }) } as unknown as Response;
    }) as unknown as typeof fetch;
    return { listUrls };
  }
  function renderD417(rows: CaseRow[], followedIds: string[], perms: string[]) {
    const h = d417Mock(rows, followedIds);
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <CaseList def={DEF} envId={null} perms={perms} />
      </ConfigProvider>,
    );
    return h;
  }
  const waitEmptyTitle = (t: string) => screen.findByText(t,
    { selector: ".ant-empty-description, .tp-empty-title" });

  it("首次为空：primary 是新建用例本尊，点开就是新建弹窗；没有清除钮", async () => {
    renderD417([], [], ["*"]);
    expect((await waitEmptyTitle("还没有用例")).textContent).toBe("还没有用例");
    expect(screen.queryByTestId("case-empty-clear")).toBeNull();
    fireEvent.click(await screen.findByTestId("case-new-empty"));
    await screen.findByTestId("case-modal");
  });

  it("「我关注的」筛空：口径句 + 自带清除钮；点清除后 followed_by_me 从请求里消失", async () => {
    const h = renderD417([caseRow()], [], ["*"]);
    await screen.findByTestId("case-new-empty"); // 先落在首次为空（有新建钮）
    fireEvent.click(screen.getByTestId("case-followed-only"));
    expect((await waitEmptyTitle("当前筛选下没有关注中的用例")).textContent)
      .toBe("当前筛选下没有关注中的用例");
    // 旧的指路句退役：那句指着 canUpdate 才渲染的把手，没权限的人照着找不到
    expect(document.body.textContent).not.toMatch(/点「看全部用例」/);
    // 筛选态换成清除钮（此时 canCreate 也不给新建钮——两族互斥）
    expect(screen.queryByTestId("case-new-empty")).toBeNull();
    fireEvent.click(screen.getByTestId("case-empty-clear"));
    await waitFor(() => expect(screen.getAllByTestId("case-row")).toHaveLength(1));
    const last = new URL(h.listUrls[h.listUrls.length - 1], "http://x").searchParams;
    expect(last.get("followed_by_me")).toBeNull();
    // 行回来了，空态整块退场（不是空态换了个钮，是压根不空了）
    await waitFor(() => expect(screen.queryByText("当前筛选下没有关注中的用例")).toBeNull());
  });

  it("裁定 B：开着「我关注的」进回收站 → 说「回收站是空的」，不给筛选口径也不给清除钮", async () => {
    renderD417([caseRow()], ["c1"], ["*"]);
    await screen.findByTestId("case-row");
    fireEvent.click(screen.getByTestId("case-followed-only")); // 关注着 c1 → 有行，不空
    await waitFor(() => expect(screen.getAllByTestId("case-row")).toHaveLength(1));
    fireEvent.click(screen.getByTestId("case-recycled-toggle"));
    expect((await waitEmptyTitle("回收站是空的")).textContent).toBe("回收站是空的");
    expect(document.body.textContent).not.toContain("当前筛选下没有关注中的用例");
    expect(screen.queryByTestId("case-empty-clear")).toBeNull();
    expect(screen.queryByTestId("case-new-empty")).toBeNull(); // 回收站里新建是假门
  });

  it("没有 api:case:create：首次为空不摆新建钮（后端会 403 的钮不摆）", async () => {
    renderD417([], [], ["api:case:read", "api:case:update"]);
    await waitEmptyTitle("还没有用例");
    expect(screen.queryByTestId("case-new-empty")).toBeNull();
    expect(screen.queryByTestId("case-empty-clear")).toBeNull();
  });

  it("裁定 L：取数失败 → 说「没取到」，清除/新建两个钮都不出现", async () => {
    renderFailing(500);
    expect((await waitEmptyTitle("用例没取到，以上方的加载失败提示为准")).textContent)
      .toBe("用例没取到，以上方的加载失败提示为准");
    expect(screen.queryByTestId("case-empty-clear")).toBeNull();
    expect(screen.queryByTestId("case-new-empty")).toBeNull();
  });
});