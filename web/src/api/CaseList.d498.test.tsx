/**
 * D498 用例侧的「生成断言」：MS 的推荐断言住在用例的断言面板里，我方 D497 只接了接口定义。
 *
 * 为什么这条必须有：接口定义上**刻意不给**生成按钮（定义是契约，机器填的期望值会被别人
 * 当真的），于是「调试完顺手钉几条」这条高频路径整条缺失——用例正是该接的地方：
 * 用例断言是可追加、可当场改的草稿，不是对外契约。
 *
 * 2026-12-11 真实浏览器实测改设计：调试钮原来只有行操作那一个入口，而编辑弹窗（antd Modal）
 * 的 .ant-modal-wrap 全屏 pointer-events:auto——弹窗开着时行操作在遮罩后面点不到。
 * 于是「编辑弹窗开着 + 面板在列表下方」这条 jsdom 里全绿的路径，在真界面是死路
 * （AGENTS §6：jsdom 没有排版引擎，遮罩拦点测不出来）。改法照抄 D497 编辑抽屉：
 * 调试入口搬进弹窗里，发的是**未保存的草稿请求**（/api-debug 的 request 腿），
 * 结果面板也长在弹窗里，「生成断言」与草稿同屏。
 *
 * 钉的四条：
 * 1. **调试在弹窗里发草稿**：POST /api-debug 带 request（草稿的 URL）与 subject_definition_id
 *    （编辑既有用例时记录挂回接口名下），不带 case_id——跑的是未保存覆盖层，不是库内旧值。
 * 2. **补的是用例的追加断言，不是定义断言**：写回的 draft.assertions 走 save() 的
 *    assertions 通道，定义断言只读列出、不参与。
 * 3. **新建路径也接得住**：先点新建再调试，创建请求体带着补的断言。
 * 4. **列表行上的调试只报告**：面板在遮罩外没有可写回的草稿表，画生成钮是假门；
 *    非 HTTP 不画弹窗内调试（TCP/SQL 的响应不是 JSON 契约，生成器给不出合法路径）。
 *
 * 手法照抄 CaseList.d356.test.tsx：global.fetch 全 mock + fetch 调用序列断言（不看 UI 猜 payload）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  path: "/order/{id}", status: "complete", version: 1,
  owner_id: null, project_public: true,
  // 定义带请求对象：新建用例才不会被「URL 为空：接口没有请求对象，用例必须自己填」
  // 挡在 save() 第一步，测到的是断言通道而不是 URL 校验。
  request: { method: "GET", url: "https://x.test/order/1", params: [], headers: [],
    auth: { type: "none" }, body: { type: "none" }, timeout_ms: 10000,
    assertions: [] } as never,
};

const TCP_DEF: ApiDef = { ...DEF, id: "d2", name: "库存探针", protocol: "tcp", method: "TCP" };

function caseRow(over: Partial<CaseRow> = {}): CaseRow {
  return {
    id: "c1", project_id: "p1", definition_id: "d1", name: "已支付订单", priority: "P0",
    request: null, assertions: [], dataset_id: null, sort: 1, status: "normal",
    effective_request: { method: "GET", url: "https://x.test/order/1" } as never, ...over,
  };
}

const DEBUG_RESULT = {
  run_id: "r1", ok: true, passed: false, status: 200, headers: {},
  body_text: '{"code":0,"msg":"ok"}', truncated: false, body_size: 18,
  elapsed_ms: 12, error: null, env_name: "本地", assertions: [],
};

function mockBackend(rows: CaseRow[], debugFail?: { code: string; message: string; varName?: string }) {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST" && url.includes("/api-debug")) {
      if (debugFail) {
        return { ok: false, status: 422, json: async () => ({
          code: debugFail.code, message: debugFail.message,
          details: debugFail.varName ? { var: debugFail.varName } : {},
        }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => DEBUG_RESULT } as unknown as Response;
    }
    if (method === "POST" && url.endsWith("/api-cases")) {
      return { ok: true, status: 200, json: async () => caseRow({ id: "c9" }) } as unknown as Response;
    }
    if (method === "PATCH" && url.includes("/api-cases/c1")) {
      return { ok: true, status: 200, json: async () => caseRow() } as unknown as Response;
    }
    return { ok: true, status: 200,
      json: async () => (url.includes("/api-cases?")
        ? { items: rows, next_cursor: null } : { items: [], next_cursor: null }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

function renderList(def: ApiDef = DEF) {
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <CaseList def={def} envId={"env-1"} perms={["*"]} />
    </ConfigProvider>,
  );
}

function debugBodies(): Record<string, unknown>[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]).includes("/api-debug"))
    .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
}

function bodiesOf(sub: string, method: string): Record<string, unknown>[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]).includes(sub)
      && ((c[1]?.method ?? "GET").toUpperCase() === method))
    .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
}

/** POST /api-cases 是「创建」，得与 /api-cases/<id>/run 那类区分开，只看以它结尾的。 */
function createBodies(): Record<string, unknown>[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]).endsWith("/api-cases"))
    .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
}

/** 行操作 = 行内圆形按钮（执行/编辑/复制/回收）+ ⋯（调试/转压测/查看引用/执行历史）：
 *  编辑直接点行内按钮；调试在 ⋯ 里，先展开菜单再点。两条路都只走一次点击，不弱化行为断言。 */
async function clickRowAction(testId: string): Promise<void> {
  await screen.findByTestId("case-row");
  if (screen.queryByTestId(testId)) {
    fireEvent.click(screen.getByTestId(testId));
    return;
  }
  fireEvent.click((await screen.findAllByTestId("case-row-actions-more"))[0]);
  fireEvent.click(await screen.findByTestId(testId));
}

beforeEach(() => { cleanup(); localStorage.clear(); message.destroy(); });
afterEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll(".ant-message-notice-wrapper").forEach((n) => n.remove());
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe("D498 编辑弹窗里的调试 + 「生成断言」", () => {
  it("编辑弹窗里调试发的是草稿：request 腿 + 归属回接口，不跑库内旧值", async () => {
    mockBackend([caseRow()]);
    renderList();
    await clickRowAction("case-edit");
    await screen.findByTestId("case-modal");
    fireEvent.click(await screen.findByTestId("case-modal-debug"));
    await screen.findByTestId("case-modal-debug-panel");
    const body = debugBodies()[0];
    expect((body.request as Record<string, unknown>).url).toBe("https://x.test/order/1");
    expect(body.subject_definition_id).toBe("d1");
    expect(body.case_id).toBeUndefined();
  });

  it("生成断言补进追加断言，保存走 PATCH 的 assertions 通道", async () => {
    mockBackend([caseRow()]);
    renderList();
    await clickRowAction("case-edit");
    await screen.findByTestId("case-modal");
    fireEvent.click(await screen.findByTestId("case-modal-debug"));
    fireEvent.click(await screen.findByTestId("debug-suggest"));
    expect(await screen.findByText(/已补进.*追加断言/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: /^保\s*存$/ }));
    await waitFor(() => expect(bodiesOf("/api-cases/c1", "PATCH").length).toBe(1));
    expect(bodiesOf("/api-cases/c1", "PATCH")[0].assertions).toEqual([
      { type: "status_code", expected: 200 },
      { type: "json_path_equals", path: "$.code", expected: 0 },
      { type: "json_path_equals", path: "$.msg", expected: "ok" },
    ]);
  });

  it("新建路径也接得住：先点新建再调试，创建请求体带着补的断言", async () => {
    mockBackend([caseRow()]);
    renderList();
    fireEvent.click(await screen.findByTestId("case-new"));
    fireEvent.change(await screen.findByTestId("case-name"), { target: { value: "新用例" } });
    fireEvent.click(await screen.findByTestId("case-modal-debug"));
    fireEvent.click(await screen.findByTestId("debug-suggest"));
    const body0 = debugBodies()[0];
    expect(body0.subject_definition_id).toBeUndefined();
    fireEvent.click(await screen.findByRole("button", { name: /^创\s*建$/ }));
    await waitFor(() => expect(createBodies().length).toBe(1));
    const body = createBodies()[0];
    expect(body.name).toBe("新用例");
    expect((body.assertions as unknown[]).length).toBe(3);
  });

  it("草稿缺变量：前置失败进弹窗内面板并给下一步，不是裸 toast 就完事", async () => {
    mockBackend([caseRow()], { code: "validation_error", message: "缺少变量：oid", varName: "oid" });
    renderList();
    await clickRowAction("case-edit");
    await screen.findByTestId("case-modal");
    fireEvent.click(await screen.findByTestId("case-modal-debug"));
    const panel = await screen.findByTestId("case-modal-debug-panel");
    // 话术必须是草稿口径：request 腿从不取数据集行，对它说「绑一个数据集」是假话。
    expect(panel.textContent).toContain("不读数据集行");
    expect(panel.textContent).toContain("环境/全局配置里定义 oid");
  });

  it("列表行上的调试只报告：遮罩外没有可写回的草稿表，不给生成钮", async () => {
    mockBackend([caseRow()]);
    renderList();
    await clickRowAction("case-debug");
    await screen.findByTestId("debug-panel");
    expect(screen.queryByTestId("debug-suggest")).toBeNull();
    expect(screen.queryByTestId("case-modal-debug")).toBeNull();
  });

  it("TCP 用例的弹窗不画草稿调试：响应不是 JSON 契约，生成器给不出合法路径", async () => {
    mockBackend([caseRow({ definition_id: "d2",
      effective_request: { host: "127.0.0.1", port: 9000, data: "PING" } as never })]);
    renderList(TCP_DEF);
    await clickRowAction("case-edit");
    await screen.findByTestId("case-modal");
    expect(screen.queryByTestId("case-modal-debug")).toBeNull();
  });
});
