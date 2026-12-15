// S-1 / D682「执行现场」卡的五种状态（defectSceneCard.tsx）。
//
// 为什么单开一个测试文件而不是塞进 defectDetail.test.tsx：这张卡有**五种**互斥画法，
// 每一种都要单独钉；混在详情页那 10 个用例里，下次改文案的人分不清哪条在护哪一种。
//
// 这五种的存在理由只有一个：**取不到现场有四种不同的原因，说成同一句话就是撒谎**。
// 口径纪律（CLAUDE.md）：没取到 / 取到为空 / 没权限 是三句话，这里再加一句「取到过但被清了」。
// 所以每个用例断言的都是「这一种画成了这一种、且没有画成那一种」，成对写才有牙。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;
// 截图取字节走 URL.createObjectURL，jsdom 没实现（本卡只有带截图的用例会走到）。
if (!("createObjectURL" in URL)) {
  (URL as unknown as { createObjectURL: () => string }).createObjectURL = () => "blob:mock";
  (URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => {};
}

import DefectSceneCard from "./defectSceneCard";
import type { DefectScene } from "../api/defect";

function resp(status: number, json: unknown): Response {
  return {
    ok: status < 400, status,
    json: async () => JSON.parse(JSON.stringify(json)),
    blob: async () => new Blob(["x"], { type: "image/png" }),
    text: async () => "",
  } as unknown as Response;
}

/** ok 态的完整现场：一步断言失败 + 一次 500 + 一张截图。
 *  detail 的键名**照发射器抄**，不照本页组件抄（这一版吃过教训：夹具跟着组件写，
 *  组件读错键时测试照样绿）：
 *  · assertions 行 = `backend/app/shared/assertions.py:92` `_row()`
 *    → `{type, passed, expected, actual, error}` + 可选 `path` / `scope`；
 *  · response = `handlers.py` 的 `_response_view()`
 *    → `{status, headers, elapsed_ms, body_size, truncated, body}`，是 **status** 不是 status_code。 */
const OK: DefectScene = {
  scene_status: "ok", source_run_id: "r1", source_step_key: "step-a", source_row_no: 0,
  run: { id: "r1", subject_type: "scenario", subject_name: "下单场景", status: "failed",
    trigger: "manual", started_at: "2026-12-15T11:00:00+08:00",
    finished_at: "2026-12-15T11:00:07+08:00", elapsed_ms: 7000 },
  step: { step_key: "step-a", row_no: 0, kind: "h_api_case", status: "fail",
    subject_name: "创建订单", elapsed_ms: 1234,
    detail: {
      request: { method: "POST", url: "http://t/orders" },
      response: { status: 500, headers: {}, elapsed_ms: 1200, body_size: 42,
        truncated: false, body: '{"code":"500"}' },
      assertions: [{ type: "json_path_equals", path: "$.code", passed: false,
        expected: "0", actual: "500", error: null }],
    } },
  artifacts: [
    { step_key: "step-a", kind: "SCREENSHOT", ref: "a.png", bytes: 10 },
    { step_key: "step-a", kind: "LOG", ref: "run.log", bytes: 10 },
  ],
};

/** 只 mock scene 这一条腿：卡片是独立组件，别把详情页那套夹具拖进来。
 *  `fail` 是**必填**而非可选：写成 `fail?: number` 时 `"fail" in over` 收窄不出值，
 *  tsc 直接把 `undefined` 喂给 resp 的状态码 —— 假门（运行时才会拿到 undefined 状态）。 */
function mockScene(over: DefectScene | { fail: number } | null) {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (!/\/defects\/d1\/scene/.test(url)) return resp(404, { code: "not_found", message: "not mocked" });
    if (url.includes("/artifacts/")) return resp(200, "bytes");
    if (over === null) return resp(200, null);
    if ("fail" in over) return resp(over.fail, { code: "boom", message: "服务内部错误" });
    return resp(200, over);
  }) as unknown as typeof fetch;
}

function renderCard(): void {
  render(
    <MemoryRouter>
      <DefectSceneCard projectId="p1" defectId="d1" />
    </MemoryRouter>,
  );
}

/** 等到「请求落地」为止。**不能等 `defect-scene-card`** —— 那个容器在 loading 期就存在，
 *  等到它等于没等（第 8 个用例第一次就是这么假的：清掉重渲染后立刻断言，正文还在 loading，
 *  于是报「找不到 defect-scene-run」，看着像组件漏画）。加载中那句话是唯一只属于 loading 的标记，
 *  它消失的那一刻，五种状态里的某一种已经同步画上了。 */
async function settle(): Promise<void> {
  await waitFor(() => expect(screen.queryByText("执行现场加载中…")).toBeNull());
}

beforeEach(() => { cleanup(); localStorage.clear(); });

describe("D682 执行现场卡：五种状态各说各的话", () => {
  it("ok：断言的期望/实际原样画出来，run 名与步骤名都在", async () => {
    mockScene(OK);
    renderCard();
    await settle();
    expect(screen.getByTestId("defect-scene-card")).toBeTruthy();
    expect(screen.getByTestId("defect-scene-run").textContent).toContain("下单场景");
    expect(screen.getByTestId("defect-scene-run").textContent).toContain("创建订单");
    const rows = screen.getAllByTestId("defect-scene-assert-row");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("0");
    expect(rows[0].textContent).toContain("500");
    expect(screen.getByTestId("defect-scene-assert-mark").textContent).toBe("✗");
    // 五种专属标记都不许出现（画对了这一种，也得确认没顺手画成那几种）
    expect(screen.queryByTestId("defect-scene-none")).toBeNull();
    expect(screen.queryByTestId("defect-scene-missing")).toBeNull();
    expect(screen.queryByTestId("defect-scene-archived")).toBeNull();
    expect(screen.queryByTestId("defect-scene-error")).toBeNull();
  });

  // ↓↓ 这三条钉的是「detail 的键名读对了」。上一版组件读的是 expr/pass/status_code
  //    （发射器里根本没有这三个键），而夹具照组件写，于是列全画 — 而测试全绿。
  //    夹具的键名一律从 backend 抄，出处写在 OK 的注释里。
  it("ok：断言类型走中文词表 + path 拼在同一列（读的是 type/path，不是 expr）", async () => {
    mockScene(OK);
    renderCard();
    await settle();
    const cell = screen.getByTestId("defect-scene-assert-type");
    expect(cell.textContent).toContain("JSON 路径相等"); // ASSERT_TYPES 里的中文
    expect(cell.textContent).toContain("$.code");        // 可选 path 回显
  });

  it("ok：表外断言类型原样出原码，不编中文名", async () => {
    mockScene({ ...OK, step: { ...(OK.step as NonNullable<DefectScene["step"]>),
      detail: { assertions: [{ type: "xml_equals", passed: false, expected: "a", actual: "b" }] } } });
    renderCard();
    await settle();
    expect(screen.getByTestId("defect-scene-assert-type").textContent).toContain("xml_equals");
  });

  it("ok：请求摘要读 response.status（不是 status_code），并带出 method + url", async () => {
    mockScene(OK);
    renderCard();
    await settle();
    expect(screen.getByTestId("defect-scene-http").textContent)
      .toContain("POST http://t/orders → 500");
  });

  it("ok：断言没跑到实际值时，error 里的原因画出来，不许只剩一个 —", async () => {
    mockScene({ ...OK, step: { ...(OK.step as NonNullable<DefectScene["step"]>),
      detail: { assertions: [{ type: "json_path_equals", path: "$.code", passed: false,
        expected: "0", actual: null, error: "响应不是合法 JSON，无法按 jsonpath 断言" }] } } });
    renderCard();
    await settle();
    expect(screen.getByTestId("defect-scene-assert-row").textContent)
      .toContain("响应不是合法 JSON，无法按 jsonpath 断言");
  });

  it("ok：提取证据行没有 passed 键 —— 按未通过画，不谎报绿", async () => {
    // shared/extract._row 的行连 passed 都没有；后端口径是「缺键为假值、不参与全绿判定」。
    mockScene({ ...OK, step: { ...(OK.step as NonNullable<DefectScene["step"]>),
      detail: { assertions: [{ type: "extract", path: "orderId", expected: "必填", actual: "X-1" }] } } });
    renderCard();
    await settle();
    expect(screen.getByTestId("defect-scene-assert-mark").textContent).toBe("✗");
  });

  it("ok：运行终态走运行词表（failed = 断言失败），不是把原码贴出来", async () => {
    mockScene(OK);
    renderCard();
    await settle();
    // 词表串了（拿 STEP_STATUSES 的 pass/fail 去认 run 的 passed/failed）表现是原码外露。
    expect(screen.getByTestId("defect-scene-run").textContent).toContain("断言失败");
  });

  it("none：一句话说清「手工建的本来就没有」，且既不画错误态也不画重试", async () => {
    mockScene({ ...OK, scene_status: "none", run: null, step: null, artifacts: [],
      source_run_id: null, source_step_key: null, source_row_no: null });
    renderCard();
    await settle();
    const none = screen.getByTestId("defect-scene-none");
    expect(none.textContent).toContain("没有执行现场");
    expect(screen.queryByTestId("defect-scene-error")).toBeNull();
    expect(screen.queryByTestId("defect-scene-retry")).toBeNull();
    // 更要紧的反面：不许画成「取不到」。前者是正常状态，后者会让人以为系统在骗他。
    expect(screen.queryByText("执行现场取不到")).toBeNull();
  });

  it("archived：说过期、留步骤引用面，且不画成「没有现场」", async () => {
    mockScene({ ...OK, scene_status: "archived",
      step: { ...(OK.step as NonNullable<DefectScene["step"]>), detail: null },
      artifacts: [] });
    renderCard();
    await settle();
    expect(screen.getByTestId("defect-scene-archived").textContent).toContain("保留期");
    // 引用面还在就继续显示：步骤名是冷表里真有的东西，藏掉就是抹证据。
    expect(screen.getByTestId("defect-scene-run").textContent).toContain("创建订单");
    // 断言表不许留着（detail 已清，留表就是画一张空表装样子）
    expect(screen.queryAllByTestId("defect-scene-assert-row")).toHaveLength(0);
    expect(screen.queryByTestId("defect-scene-none")).toBeNull();
    expect(screen.queryByTestId("defect-scene-missing")).toBeNull();
  });

  it("missing：run 已删 —— 把 run id 说出来，这是唯一剩下的证据", async () => {
    mockScene({ ...OK, scene_status: "missing", run: null, step: null, artifacts: [] });
    renderCard();
    await settle();
    const box = screen.getByTestId("defect-scene-missing");
    expect(box.textContent).toContain("已被删除");
    expect(box.textContent).toContain("r1");
    expect(screen.queryByTestId("defect-scene-archived")).toBeNull();
  });

  it("no_perm：整张卡不渲染 —— 无权限不是置灰、也不是空态", async () => {
    mockScene({ ...OK, scene_status: "no_perm", run: null, step: null, artifacts: [] });
    renderCard();
    // 等一次请求落地（loading 期也是「有卡」，所以要等到 no_perm 之后容器整体消失）。
    await waitFor(() => expect(screen.queryByTestId("defect-scene-card")).toBeNull());
    expect(screen.queryByTestId("defect-scene-card")).toBeNull();
  });

  it("请求真失败：说「取不到」并给重试，绝不说成「没有现场」", async () => {
    mockScene({ fail: 500 });
    renderCard();
    await settle();
    expect(screen.getByTestId("defect-scene-error")).toBeTruthy();
    expect(screen.getByTestId("defect-scene-retry")).toBeTruthy();
    expect(screen.queryByTestId("defect-scene-none")).toBeNull();
  });

  it("数据集那一行（row_no>0）标出行号；row_no=0 不标", async () => {
    mockScene({ ...OK, source_row_no: 7,
      step: { ...(OK.step as NonNullable<DefectScene["step"]>), row_no: 7 } });
    renderCard();
    await settle();
    expect(screen.getByTestId("defect-scene-run").textContent).toContain("第 7 行");
    cleanup();
    mockScene(OK);
    renderCard();
    await settle();
    expect(screen.getByTestId("defect-scene-run").textContent).not.toContain("第 0 行");
  });
});
