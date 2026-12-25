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
    // ref 的真实形状是 `{run_id}/{uuid}.png`（实测 run_artifact.ref 与 detail.artifacts 摘要都是这个
    // 形状，见 defectSceneCard.tsx 的 SceneShot 注释）。上一版这里写的是裸 "a.png" —— 正好把
    // 「整根 ref 当制品名送进 URL」这个 404 bug 遮得严严实实：没有斜杠时切不切都一样。
    { step_key: "step-a", kind: "SCREENSHOT", ref: "r1/aaa0000000000000000000000000000a.png", bytes: 10 },
    { step_key: null, kind: "LOG", ref: "r1/run.log", bytes: 10 },
  ],
};

/** 只 mock scene 这一条腿：卡片是独立组件，别把详情页那套夹具拖进来。
 *  `fail` 是**必填**而非可选：写成 `fail?: number` 时 `"fail" in over` 收窄不出值，
 *  tsc 直接把 `undefined` 喂给 resp 的状态码 —— 假门（运行时才会拿到 undefined 状态）。
 *
 *  两个分支的**顺序**是有内容的：制品那条腿必须先判。上一版把「非 scene 一律 404」放在第一行，
 *  `/artifacts/` 那条分支物理上永远走不到 —— 截图那条腿从头到尾没被任何用例跑到过，
 *  于是组件把整根 ref（`{run_id}/{uuid}.png`）当制品名送进 URL 也照样全绿，
 *  而真后端对那个形状回 404，真浏览器里一张图都出不来（本轮真走查量到的）。
 *  `SHOT_OK_NAMES` 就是「这个 ref 该被切成什么才取得到字节」这把尺：送错名字 ⇒ 404 ⇒ 长不出 img。 */
const SHOT_OK_NAMES = new Set([
  "aaa0000000000000000000000000000a.png", "run.log",          // OK 夹具那两条
  "s4-fail.png", "s4-final.png", "case-shot.png", "shot.png",  // 下面 UI 汇总夹具那几条
]);

function mockScene(over: DefectScene | { fail: number } | null) {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/artifacts/")) {
      // 取 URL 最后一段 = 组件实际送进 {name} 的位置（decode 一次，%2F 要还原成 / 才认得出来）。
      const seg = decodeURIComponent(url.split("/artifacts/")[1].split("?")[0].split("/").pop() ?? "");
      return SHOT_OK_NAMES.has(seg) ? resp(200, "bytes")
        : resp(404, { code: "not_found", message: "artifact name 不对：" + seg });
    }
    if (!/\/defects\/d1\/scene/.test(url)) return resp(404, { code: "not_found", message: "not mocked" });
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

/** 夹具照**真库那一行**抄，不是照组件抄（本轮实测的真数据：run 24b82c8a… 的 `case` 节点，
 *  4 条命令，节点 detail.assertions 不存在、断言住在 s2/s3 的 commands 里，
 *  失败原因在 s4 的 message，截图两条 ref 内容相同、reason 不同）。
 *  上一版的 OK 只覆盖 API 步形状，于是这张卡对 UI/ADB 缺陷画成「无断言 + 无图 + 没说原因」
 *  而全部用例照绿 —— 假绿的形状就是「夹具里没有第二种 detail」。 */
const UI_CASE: DefectScene = {
  scene_status: "ok", source_run_id: "r1", source_step_key: "case", source_row_no: 0,
  run: { id: "r1", subject_type: "ui_case", subject_name: "未登录访问 /home", status: "error",
    trigger: "manual", started_at: "2026-12-02T18:01:04+08:00",
    finished_at: "2026-12-02T18:01:18+08:00", elapsed_ms: 14055 },
  step: { step_key: "case", row_no: 0, kind: "ui_case", status: "error",
    subject_name: "未登录访问 /home", elapsed_ms: 14055,
    detail: {
      vars: {}, error: null,
      // 节点自己的 assertions 恒空 —— 这正是上一版组件读那一键时什么都拿不到的原因。
      assertions: [],
      commands: [
        { id: "s1", type: "open", status: "pass", message: "", elapsed_ms: 800, assertions: [] },
        { id: "s2", type: "assert_element", status: "pass", message: "1 条通过", elapsed_ms: 120,
          assertions: [{ type: "assert_element", path: "登录页-密码登录Tab[text:密码登录]",
            passed: true, expected: "存在", actual: "可见", error: null }] },
        { id: "s3", type: "assert_element", status: "pass", message: "1 条通过", elapsed_ms: 90,
          assertions: [{ type: "assert_element", path: "登录页-邮箱输入框[css:input]",
            passed: true, expected: "存在", actual: "可见", error: null }] },
        { id: "s4", type: "assert_text", status: "error", elapsed_ms: 10013, assertions: [],
          message: "RuntimeError: 定位器 登录页-忘记密码[text:忘记密码] 没找到，超时 10s" },
      ],
      artifacts: [
        { kind: "SCREENSHOT", step_key: "s4", ref: "r1/s4-fail.png", bytes: 270469, reason: "命令失败自动截图" },
        { kind: "DOM", step_key: "s4", ref: "r1/s4.bin", bytes: 27029, reason: "命令失败自动 DOM 快照" },
        { kind: "SCREENSHOT", step_key: "s4", ref: "r1/s4-final.png", bytes: 270469, reason: "整案终态截图" },
      ],
    } },
  // 后端合并后的形状：detail 摘要在前（带 reason），表里同 ref 的不再重复。
  artifacts: [
    { step_key: "s4", kind: "SCREENSHOT", ref: "r1/s4-fail.png", bytes: 270469, reason: "命令失败自动截图" },
    { step_key: "s4", kind: "SCREENSHOT", ref: "r1/s4-final.png", bytes: 270469, reason: "整案终态截图" },
  ],
};

const uiStep = UI_CASE.step as NonNullable<DefectScene["step"]>;

describe("D682 现场卡：UI/ADB 用例汇总节点的形状（真走查量到的四个缺陷）", () => {
  it("断言住在 detail.commands 里 —— 节点 assertions 为空也要把表画出来", async () => {
    mockScene(UI_CASE);
    renderCard();
    await settle();
    const rows = screen.getAllByTestId("defect-scene-assert-row");
    expect(rows).toHaveLength(2);                 // s2 + s3，不是节点那一层的空数组
    expect(rows[0].textContent).toContain("存在");
    expect(rows[0].textContent).toContain("可见");
  });

  it("断言类型的中文按域取（assert_element = 断言元素），不直出裸码", async () => {
    mockScene(UI_CASE);
    renderCard();
    await settle();
    const cell = screen.getAllByTestId("defect-scene-assert-type")[0];
    expect(cell.textContent).toContain("断言元素");
    expect(cell.textContent).toContain("登录页-密码登录Tab");   // path 同列回显
  });

  it("失败原因说出来：全绿的断言表旁边必须有那句超时", async () => {
    mockScene(UI_CASE);
    renderCard();
    await settle();
    // 反直觉但真实：这一步的断言行**全是 ✓**（挂的是 s4，它没有断言行），
    // 所以没有这一栏时整张卡读起来像「什么都没失败」——那就是装没事。
    expect(screen.getAllByTestId("defect-scene-assert-mark").map((e) => e.textContent)).toEqual(["✓", "✓"]);
    const box = screen.getByTestId("defect-scene-step-error");
    expect(box.textContent).toContain("定位器 登录页-忘记密码");
    expect(box.textContent).toContain("失败原因");
  });

  it("API 步不画「失败原因」这一栏（原因在断言行的 error 里，两栏不叠）", async () => {
    mockScene(OK);
    renderCard();
    await settle();
    expect(screen.queryByTestId("defect-scene-step-error")).toBeNull();
  });

  it("截图取字节送的是制品名，不是整根 ref（送整根 = 真后端 404 = 一张图都没有）", async () => {
    mockScene(UI_CASE);
    renderCard();
    await settle();
    const shots = screen.getAllByTestId("defect-scene-shot");
    expect(shots).toHaveLength(2);   // DOM 快照不是图，不进这一栏
    // 直接看送进 URL 的那一段：夹具的白名单只认 basename，送错就取不到字节、上面就长不出 img。
    const urls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => String(c[0])).filter((u) => u.includes("/artifacts/"));
    expect(urls).toHaveLength(2);
    for (const u of urls) expect(u).not.toContain("%2F");
    // 比的是路径那一段（URL 后面还挂着 ?project_id=，整串 endsWith 会比到 query 上）。
    const paths = urls.map((u) => u.split("?")[0]);
    expect(paths).toContain("/api/v1/artifacts/r1/s4-fail.png");
    expect(paths).toContain("/api/v1/artifacts/r1/s4-final.png");
  });

  it("两张内容相同的截图各带自己的 reason，不让人猜哪张是哪张", async () => {
    mockScene(UI_CASE);
    renderCard();
    await settle();
    await waitFor(() => expect(
      screen.getAllByTestId("defect-scene-shot-reason").map((e) => e.textContent),
    ).toEqual(["命令失败自动截图", "整案终态截图"]));
  });

  it("取字节真失败只让那张图变一句话，断言表与另一张图照常在场", async () => {
    // 白名单之外的 ref：组件送对了 name 也取不到（字节被保留期清了就是这种形状）。
    mockScene({ ...UI_CASE,
      artifacts: [{ step_key: "s4", kind: "SCREENSHOT", ref: "r1/gone.png", bytes: 1, reason: "命令失败自动截图" }] });
    renderCard();
    await settle();
    // 截图取字节是 SceneShot 自己的 effect：settle() 只等「现场加载中…」消失，
    // 那一刻 404 的 Promise 可能还没落地。全量并行时这里曾抢跑（serially 必过），
    // 所以等失败文案出现后再断言（断言本身一字未改）。
    await waitFor(() => expect(screen.getByText(/gone.png/)).toBeTruthy());
    expect(screen.queryByTestId("defect-scene-shot")).toBeNull();
    expect(screen.getAllByTestId("defect-scene-assert-row")).toHaveLength(2);
  });

  it("ADB 汇总节点同形（域不同、判据同一把尺）", async () => {
    mockScene({ ...UI_CASE,
      step: { ...uiStep, kind: "adb_case",
        detail: { ...uiStep.detail as Record<string, unknown>,
          commands: [{ id: "d1", type: "assert_element", status: "fail", message: "控件未找到",
            assertions: [{ type: "assert_element", passed: false, expected: "存在", actual: "未找到" }] }] } } });
    renderCard();
    await settle();
    expect(screen.getAllByTestId("defect-scene-assert-row")).toHaveLength(1);
    expect(screen.getByTestId("defect-scene-step-error").textContent).toContain("控件未找到");
  });
});
