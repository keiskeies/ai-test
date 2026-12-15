// D682 ⑤ 对照弹窗的**接线与四态**测试。口径判断（同一份数据该说哪句话）由
// `stepCompare.test.ts` 钉，这里只钉组件才有的三件事：
//   1. 点开关才取数、取的参数对（不预取 = 换选中步骤不多打接口，这是本组件存在的理由之一）；
//   2. 四种 compare_status 各自画各自的形状，且**非 ok 绝不画「没有差异」**（口径纪律：
//      「没可比记录」画成「查过了没问题」是最坏的一种撒谎）；
//   3. 取不到时的重试钮只在该重试时出现。
// 版式（三栏会不会挤爆）不在这里测 —— jsdom 没有排版引擎，量不出列宽，归真浏览器实测。
//
// 断言一律走 `.textContent` 而不是 `toHaveTextContent`：本仓没装 jest-dom 的匹配器扩展，
// 那样写是 TS 报错 + 运行时 undefined（同 reportDetail.test.tsx:425 的写法）。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CompareField, CompareSide, CompareStatus, RunStepCompare } from "../api/report";
import { ApiErr } from "../api/client";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

const stepCompare = vi.fn();
vi.mock("../api/report", () => ({
  reportApi: { stepCompare: (...a: unknown[]) => stepCompare(...a) },
}));

import StepCompareModal from "./StepCompareModal";

function side(over: Partial<CompareSide> = {}): CompareSide {
  return {
    run_id: "run-2", started_at: "2026-12-14T02:00:00+00:00", trigger: "manual",
    subject_name: "创建订单", step_kind: "http", run_status: "failed", step_status: "fail",
    elapsed_ms: 5000, message: null,
    request: { method: "POST", url: "https://x/api/order", body: { a: 1 } },
    response: { status: 500, body: { code: "boom" } },
    assertions: [], offloaded: [], truncated: false, ...over,
  };
}

/** 两侧都「什么都没落到」的样子（archived / no_step 就是这样，只有状态与耗时）。 */
const bare = { message: null, request: null, response: null, assertions: [] };

function field(over: Partial<CompareField> = {}): CompareField {
  return { key: "request", label: "请求体", comparable: true, changed: false, diff_keys: [], note: null, ...over };
}

function cmp(over: Partial<RunStepCompare> = {}): RunStepCompare {
  // fields 覆盖两侧落下的每一项 + 恒行的耗时，与后端 `_fields` 的实际产物同形
  // （ok 下 `_fields` 末尾恒发一行耗时；漏了它，这一栏会被算成「没法比」，全绿判定也就跟着变）。
  return {
    compare_status: "ok", reason: null, current: side(), baseline: side({ run_id: "run-1" }),
    fields: [field({ changed: true, diff_keys: ["body"] }), field({ key: "response", label: "响应体" }),
      field({ key: "elapsed", label: "耗时", changed: false })],
    candidates_scanned: 3, baseline_at: 1, elapsed_delta_ms: 0, ...over,
  };
}

const textOf = (testId: string): string =>
  (screen.getAllByTestId(testId).map((n) => n.textContent ?? "").join(" "));

/** 点开弹窗并等它落到结果态（成功体或错误态，两者的 testid 不同，都要认）。 */
async function openAndRender(props: Partial<React.ComponentProps<typeof StepCompareModal>> = {}) {
  render(<StepCompareModal projectId="p1" runId="r1" stepKey="post" rowNo={0} {...props} />);
  fireEvent.click(screen.getByTestId("report-step-compare-open"));
  await waitFor(() => expect(
    screen.queryByTestId("step-compare-body") ?? screen.queryByTestId("step-compare-error"),
  ).toBeTruthy());
}

beforeEach(() => {
  cleanup();
  stepCompare.mockReset();
  stepCompare.mockResolvedValue(cmp());
});

describe("开关与取数", () => {
  it("没点开不取数（预取 = 每换一次选中步骤多打一次接口）", () => {
    render(<StepCompareModal projectId="p1" runId="r1" stepKey="post" rowNo={0} />);
    expect(stepCompare).not.toHaveBeenCalled();
    expect(screen.queryByTestId("step-compare-body")).toBeNull();
  });

  it("点开才取数，参数带 project_id / run_id / step_key / row_no", async () => {
    await openAndRender();
    expect(stepCompare).toHaveBeenCalledWith({ project_id: "p1", run_id: "r1", step_key: "post", row_no: 0 });
  });

  it("标题带上是在比哪一步（弹窗里只剩报文时，人要知道这不是别的步骤）", async () => {
    await openAndRender();
    expect(textOf("step-compare-modal")).toContain("上次成功对照 · post");
  });

  it("关掉了就卸载：重开是一次新挂载，不会留着上一次的数据", async () => {
    await openAndRender();
    // 关闭钮走 .ant-modal-close（同 ModalShell.test.tsx:40）：aria-label 在按钮和里面那层
    // span 上各挂一次，getByLabelText("Close") 会命中两个。抗不住 antd 换图标结构，但它本来也只是
    // 「走 antd 的正常关闭路径」，真正钉的是关掉之后必须卸载。    
    fireEvent.click(document.querySelector(".ant-modal-close") as HTMLElement);
    await waitFor(() => expect(screen.queryByTestId("step-compare-body")).toBeNull());
    stepCompare.mockResolvedValue(cmp({ compare_status: "no_baseline", reason: "换一个说法", baseline: null }));
    fireEvent.click(screen.getByTestId("report-step-compare-open"));
    await waitFor(() => expect(screen.queryByTestId("step-compare-reason")).toBeTruthy());
    expect(stepCompare).toHaveBeenCalledTimes(2);
    expect(textOf("step-compare-reason")).toContain("换一个说法");
  });
});

describe("ok —— 有对照面", () => {
  it("两栏 + 差异列都在，且只给「上次」那一侧开入口（人正站在这份报告里）", async () => {
    await openAndRender();
    // getAllByTestId 而不是 getByTestId：`scroll.y` 下 rc-table 把表头与正文拆成两张 <table>，
    // 列标题在两张里各渲染一次（拿同一套 <colgroup> 定宽），一个标题必然命中两个节点。
    expect(screen.getAllByTestId("step-compare-head-base").length).toBeGreaterThan(0);
    expect(screen.getAllByTestId("step-compare-head-cur").length).toBeGreaterThan(0);
    expect(textOf("step-compare-head")).toContain("差异");
    // 入口只给基线那一侧：当前这一侧不给（人正站在这份报告里，链接指向自己只会多开一个同样的页）。
    // 钉「没有一条指向这次」而不是「只有一条」：`scroll.y` 下表头被渲染两遍，条数是实现细节，
    // 「这次那一侧没有入口」才是这条设计里会说谎的那一面。
    const links = screen.getAllByTestId("step-compare-side-run");
    expect(links.length).toBeGreaterThan(0);
    for (const a of links) {
      expect(a.getAttribute("href")).toContain("#/reports/run-1");
      expect(a.getAttribute("href")).not.toContain("run-2");
      expect(a.getAttribute("target")).toBe("_blank");
    }
  });

  it("表头几列，每一行就几格（列对不齐正是上一版手搭 flex 的错法）", async () => {
    // 为什么值得钉：上一版把表头写成 3 栏 flex、正文写成 2 栏 flex，「这次」的标题比它的正文
    // 左移 74px，指到左边那栏的报文上（2026-12-15 真浏览器实测）。jsdom 没有排版引擎量不出像素
    // （偏移量全是 0，探针实测），但**格数**量得出 —— 格数不等就是同一类错位，先在这里拦住。
    // 真实像素对齐仍归真浏览器实测（文件头那条口径）。
    await openAndRender();
    const root = document.querySelector('[data-testid="step-compare-rows"]') as HTMLElement;
    const heads = [...root.querySelectorAll(".ant-table-header th")];
    expect(heads).toHaveLength(4);
    expect(heads[0].textContent).toBe("项");
    expect(heads[3].textContent).toContain("差异");
    for (const row of screen.getAllByTestId("step-compare-pair")) {
      expect(row.querySelectorAll("td")).toHaveLength(heads.length);
    }
  });

  it("每一项一行，两栏正文与差异结论都在同一行里（纵向滚不读串）", async () => {
    await openAndRender();
    const blocks = screen.getAllByTestId("step-compare-pair");
    expect(blocks.map((b) => b.getAttribute("data-key"))).toEqual(["request", "response", "elapsed"]);
    const req = blocks[0];
    expect(req.querySelector('[data-testid="step-compare-base-request"]')).toBeTruthy();
    expect(req.querySelector('[data-testid="step-compare-cur-request"]')).toBeTruthy();
    expect(req.querySelector('[data-testid="step-compare-verdict"]')).toBeTruthy();
  });

  it("差异列说「1 处不同」并带上后端给的键名原文", async () => {
    await openAndRender();
    expect(textOf("step-compare-verdict")).toContain("1 处不同");
    expect(textOf("step-compare-pair")).toContain("body");
  });

  it("全绿时报「每一项都比过了」并指下一个方向", async () => {
    // 三项全无可差才叫全绿：漏一项会让它掉进「没法比」（stuckCount>0），那是另一种话。
    stepCompare.mockResolvedValue(cmp({ fields: [field(), field({ key: "response", label: "响应体" }),
      field({ key: "elapsed", label: "耗时" })] }));
    await openAndRender();
    expect(textOf("step-compare-clean")).toContain("喂给它的数据和上游那一步");
  });

  it("「往前第 N 次」只在 N>1 时出现（命中在第 4 次是条有用的信息）", async () => {
    stepCompare.mockResolvedValue(cmp({ baseline_at: 4 }));
    await openAndRender();
    expect(textOf("step-compare-head-base")).toContain("往前第 4 次");
  });

  it("耗时那一行的差值只出现在「这次」那一格", async () => {
    stepCompare.mockResolvedValue(cmp({ elapsed_delta_ms: 1200,
      fields: [field(), field({ key: "response", label: "响应体" }),
        field({ key: "elapsed", label: "耗时", changed: true })] }));
    await openAndRender();
    expect(screen.getByTestId("step-compare-base-elapsed").textContent).not.toContain("比上次");
    expect(screen.getByTestId("step-compare-cur-elapsed").textContent).toContain("比上次慢 1.2 s");
  });
});

describe("非 ok —— 三种「没有可比记录」各有各的话，且一律不报「没有差异」", () => {
  const CASES: Array<[CompareStatus, string, Partial<RunStepCompare>]> = [
    ["no_baseline", "往前找了 3 次正式执行，没有一次是「同一步且通过」的。", {}],
    ["archived", "这一步的明细已过报告保留期，只剩状态与耗时。", { current: side(bare) }],
    ["no_step", "这次执行不产步骤级明细（直跑的接口/用例只留整次执行的请求与响应快照）",
      { current: null }],
  ];
  it.each(CASES)("%s", async (status, reason, over) => {
    stepCompare.mockResolvedValue(cmp({ compare_status: status, reason, baseline: null,
      current: side(), fields: [], ...over }));
    await openAndRender();
    expect(textOf("step-compare-reason")).toContain(reason);
    expect(screen.queryByTestId("step-compare-clean")).toBeNull();
    // 不画空表头：没有行就没有「上次成功 / 这次 / 差异」这一排，也不是一块白板。
    expect(screen.queryByTestId("step-compare-rows")).toBeNull();
  });

  it("命令行那一行的 no_step 补上「选它上面那一行用例」（后端不知道命令行这回事）", async () => {
    stepCompare.mockResolvedValue(cmp({ compare_status: "no_step", reason: "这一步没有明细行。",
      baseline: null, current: null, fields: [] }));
    await openAndRender({ isCmdRow: true });
    expect(textOf("step-compare-reason")).toContain("选它上面那一行用例");
  });

  it("扫描次数只在后端那句 reason 里出现一次（界面不另起一个数字出处）", async () => {
    stepCompare.mockResolvedValue(cmp({ compare_status: "no_baseline", baseline: null, fields: [],
      reason: "往前找了 7 次正式执行，没有一次是「同一步且通过」的。", candidates_scanned: 7 }));
    await openAndRender();
    expect(textOf("step-compare-body").match(/7/g)?.length).toBe(1);
  });
});

describe("取不到 vs 没有可比记录 —— 两句话，两个形状", () => {
  it("网络错误：说「没取到」并给重试（不画成「没有可比记录」）", async () => {
    stepCompare.mockRejectedValue(new Error("boom"));
    await openAndRender();
    expect(textOf("step-compare-error")).toContain("对照没取到");
    expect(screen.getByTestId("step-compare-retry")).toBeTruthy();
    expect(screen.queryByTestId("step-compare-reason")).toBeNull();
  });

  it.each(["not_found", "gone", "forbidden", "insufficient_permission"])("%s 之后重试不会变好 → 不给重试钮",
    async (code) => {
      stepCompare.mockRejectedValue(new ApiErr(code, "报告不存在", 404));
      await openAndRender();
      expect(screen.getByTestId("step-compare-error")).toBeTruthy();
      expect(screen.queryByTestId("step-compare-retry")).toBeNull();
    });

  it("bad_request 是可修的 → 保留重试", async () => {
    stepCompare.mockRejectedValue(new ApiErr("bad_request", "参数不对", 400));
    await openAndRender();
    expect(screen.getByTestId("step-compare-retry")).toBeTruthy();
  });

  it("点重试重新取数并画出结果", async () => {
    stepCompare.mockRejectedValueOnce(new Error("boom"));
    await openAndRender();
    fireEvent.click(screen.getByTestId("step-compare-retry"));
    await waitFor(() => expect(screen.queryByTestId("step-compare-rows")).toBeTruthy());
    expect(stepCompare).toHaveBeenCalledTimes(2);
  });

  it("ok 但两侧都没正文（契约破了）→ 说「结果不完整」，绝不留一块白板", async () => {
    stepCompare.mockResolvedValue(cmp({ fields: [], reason: null, current: side(bare), baseline: side(bare) }));
    await openAndRender();
    expect(textOf("step-compare-reason")).toContain("对照结果不完整");
    expect(textOf("step-compare-reason")).toContain("对照没取回来");
    expect(screen.queryByTestId("step-compare-clean")).toBeNull();
  });
});
