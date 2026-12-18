// 计划详情·记录结论弹窗（pages/planDetail/execModal.tsx）——此前零测试（债单 ①）。
//
// 弹窗自成一套状态（结论/备注/提交中/后端原话），body 只有一根 Select + 一根 TextArea。
// 测试钉的是它的诚实口径：
//  · open=false → 整个弹窗不渲染（ModalShell 的 open 门），零 fetch；
//  · 默认结论 pass，body 恰好 {project_id, link_ids, result}——空 comment 被丢，不上 wire；
//  · 选 fail → result=fail 上 wire；comment trim 后上 wire（全空格 → 丢键）；
//  · 成功 → onDone 被调（宿主据此关窗/重取），绝不自己重取；
//  · 后端拒绝 → 原话进 plan-func-exec-error（EchoBlock），弹窗留原地可重试；
//  · row=null 时点保存 → 零 fetch（submit 的 !row 早退）。
//
// fetch 全 mock；row 直接当 prop 传（不绕 planDetail 页）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import { FuncExecModal } from "./execModal";
import type { PlanLinkRow } from "../../api/plan";

/** 后端原话：独特到不可能被硬编码——前端翻译必被 toBe 抓。 */
const EXEC_FAIL_RAW = "结论写入失败：该关联已归档（码 0xexecm）";

const calls: { url: string; method: string; body: unknown }[] = [];

function link(over: Partial<PlanLinkRow> = {}): PlanLinkRow {
  return { id: "lkF", project_id: "p1", plan_id: "p1", subject_type: "functional_case",
    subject_id: "fc1", subject_name: "登录功能用例", env_id: null, created_by: null,
    created_at: null, updated_at: null, ...over };
}

interface Opts { /** 执行失败（message=EXEC_FAIL_RAW）。 */ fail?: boolean; }

function mockBackend(over: Opts = {}) {
  calls.length = 0;
  const handler = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    const resp = (status: number, json: unknown) => ({
      ok: status < 400, status,
      json: async () => JSON.parse(JSON.stringify(json)) as unknown,
    }) as unknown as Response;
    if (url === "/api/v1/plans/p1/functional-cases/execute" && method === "POST") {
      if (over.fail) return resp(409, { code: "conflict", message: EXEC_FAIL_RAW, details: {} });
      return resp(200, { ok: true });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  };
  global.fetch = vi.fn(handler) as unknown as typeof fetch;
  return handler;
}

const execCalls = () => calls.filter((c) => c.method === "POST"
  && c.url === "/api/v1/plans/p1/functional-cases/execute");

beforeEach(() => {
  cleanup();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderModal(over: {
  open?: boolean; row?: PlanLinkRow | null; opts?: Opts;
} = {}) {
  mockBackend(over.opts ?? {});
  const onDone = vi.fn();
  const onClose = vi.fn();
  render(
    <FuncExecModal open={over.open ?? true} row={over.row === undefined ? link() : over.row}
      planId="p1" projectId="p1" onClose={onClose} onDone={onDone} />,
  );
  return { onDone, onClose };
}

/** 打开结论 Select 并点一个选项（antd Select 的浮层挂在 body）。 */
async function pickResult(label: string): Promise<void> {
  fireEvent.mouseDown(screen.getByTestId("plan-func-exec-result")
    .querySelector(".ant-select-selector") as Element);
  const opt = await screen.findByText(label, {
    selector: ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content",
  });
  fireEvent.click(opt);
}

describe("FuncExecModal · 渲染门", () => {
  it("open=false → 弹窗不渲染，零 fetch", async () => {
    renderModal({ open: false });
    expect(screen.queryByTestId("plan-func-exec-modal")).toBeNull();
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toHaveLength(0);
  });

  it("open=true → 弹窗在场，标题带行对象名，结论 Select 与备注 TextArea 都在", () => {
    renderModal();
    expect(screen.getByTestId("plan-func-exec-modal")).toBeTruthy();
    expect(document.body.textContent).toContain("记录执行结论——登录功能用例");
    expect(screen.getByTestId("plan-func-exec-result")).toBeTruthy();
    expect(screen.getByTestId("plan-func-exec-comment")).toBeTruthy();
  });
});

describe("FuncExecModal · 提交 body", () => {
  it("默认 pass：body 恰好 {project_id, link_ids, result}——空 comment 被丢，不上 wire", async () => {
    const { onDone } = renderModal();
    fireEvent.click(screen.getByTestId("plan-func-exec-ok"));
    await waitFor(() => expect(execCalls()).toHaveLength(1));
    expect(execCalls()[0].body).toEqual({ project_id: "p1", link_ids: ["lkF"], result: "pass" });
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it("选 fail：result=fail 上 wire", async () => {
    renderModal();
    await pickResult("失败");
    fireEvent.click(screen.getByTestId("plan-func-exec-ok"));
    await waitFor(() => expect(execCalls()).toHaveLength(1));
    expect(execCalls()[0].body).toEqual({ project_id: "p1", link_ids: ["lkF"], result: "fail" });
  });

  it("comment trim 后上 wire；全空格 → 丢键（不发 comment: \"\"）", async () => {
    renderModal();
    fireEvent.change(screen.getByTestId("plan-func-exec-comment"),
      { target: { value: "  登录接口 500  " } });
    fireEvent.click(screen.getByTestId("plan-func-exec-ok"));
    await waitFor(() => expect(execCalls()).toHaveLength(1));
    expect(execCalls()[0].body).toEqual({ project_id: "p1", link_ids: ["lkF"],
      result: "pass", comment: "登录接口 500" });
  });

  it("全空格 comment → 丢键（trim 后空串走 undefined，不上 wire）", async () => {
    renderModal();
    fireEvent.change(screen.getByTestId("plan-func-exec-comment"), { target: { value: "   " } });
    fireEvent.click(screen.getByTestId("plan-func-exec-ok"));
    await waitFor(() => expect(execCalls()).toHaveLength(1));
    expect(execCalls()[0].body).toEqual({ project_id: "p1", link_ids: ["lkF"], result: "pass" });
    expect((execCalls()[0].body as { comment?: string }).comment).toBeUndefined();
  });
});

describe("FuncExecModal · 失败与空行", () => {
  it("后端拒绝 → 原话进 plan-func-exec-error，弹窗留原地（不 onDone）", async () => {
    const { onDone } = renderModal({ opts: { fail: true } });
    fireEvent.click(screen.getByTestId("plan-func-exec-ok"));
    await waitFor(() => expect(screen.getByTestId("plan-func-exec-error")).not.toBeNull());
    expect(document.body.textContent).toContain(EXEC_FAIL_RAW);
    expect(screen.getByTestId("plan-func-exec-modal")).toBeTruthy(); // 弹窗没关
    expect(onDone).toHaveBeenCalledTimes(0);
  });

  it("row=null 时点保存 → 零 fetch（submit 的 !row 早退）", async () => {
    const { onDone } = renderModal({ row: null });
    // 标题里行对象名缺席（row?.subject_name ?? ""），但弹窗仍渲染
    expect(screen.getByTestId("plan-func-exec-modal")).toBeTruthy();
    fireEvent.click(screen.getByTestId("plan-func-exec-ok"));
    await new Promise((r) => setTimeout(r, 30));
    expect(execCalls()).toHaveLength(0);
    expect(onDone).toHaveBeenCalledTimes(0);
    // 早退是「静默什么都不做」：不许把 link_ids:[row.id] 对 null 取值炸出的 TypeError
    // 冒充成后端拒绝（那会错误地点亮 plan-func-exec-error）。守卫在场 = 无错误条。
    expect(screen.queryByTestId("plan-func-exec-error")).toBeNull();
  });
});
