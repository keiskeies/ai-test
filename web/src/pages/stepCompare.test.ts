// D682 ⑤ 三栏对照的纯逻辑单测。钉的是**口径**：四态各自说话、「没法比 ≠ 一样」、
// 行集按数据决定、被裁的正文不许当全文比。
//
// 为什么值一份独立单测而不是全靠组件测试：这四件事都是「同一份数据该说哪句话」的判断，
// jsdom 里渲染出来再抠 textContent 反而测不到（组件那侧另有渲染测试）。
// 夹具的字段名与后端 `RunStepCompareOut` 逐字一致（`web/src/api/report.ts` 的手写镜像），
// 后端改出参形状时这里与组件一起红，而不是等真浏览器里画出一栏 undefined。
import { describe, expect, it } from "vitest";
import type { CompareField, CompareSide, RunStepCompare } from "../api/report";
import {
  CODE_MAX_LINES, NO_CONTENT, OFFLOAD_NOTE, assertRowKey, assertRowStruck, assertRowsWithKeys, assertTypeOf,
  buildCompareRows, contentKeysOf, elapsedCell, elapsedDeltaText, hasContent, jsonCellText, noStepExtra,
  reasonText, sideHasContent, sideOffloaded, verdictOf,
} from "./stepCompare";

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

function field(over: Partial<CompareField> = {}): CompareField {
  return { key: "request", label: "请求体", comparable: true, changed: false, diff_keys: [], note: null, ...over };
}

function cmp(over: Partial<RunStepCompare> = {}): RunStepCompare {
  return {
    compare_status: "ok", reason: null, current: side(), baseline: side({ run_id: "run-1" }),
    fields: [], candidates_scanned: 3, baseline_at: 1, elapsed_delta_ms: 0, ...over,
  };
}

const rowOf = (c: RunStepCompare, key: string) => {
  const r = buildCompareRows(c).find((x) => x.key === key);
  if (!r) throw new Error("没有 " + key + " 这一行：" + buildCompareRows(c).map((x) => x.key).join(","));
  return r;
};

describe("行集按数据决定（与后端 _present 同一条口径）", () => {
  it("场景/接口步：请求 + 响应，不补「操作」那一行", () => {
    expect(contentKeysOf(side())).toEqual(["request", "response"]);
  });

  it("UI 步：只有「操作」+ 断言，绝不补出空白的请求/响应两行", () => {
    const ui = side({
      step_kind: "assert_element", message: "等到 登录页-密码登录Tab[text:密码登录]",
      request: null, response: null,
      assertions: [{ type: "assert_element", passed: false, path: "css:input" }],
    });
    expect(contentKeysOf(ui)).toEqual(["message", "assertions"]);
  });

  it("空对象 / 空数组 / 空串 = 没有内容（「那次没发请求」≠「报文全变了」）", () => {
    expect(hasContent({})).toBe(false);
    expect(hasContent([])).toBe(false);
    expect(hasContent("")).toBe(false);
    expect(hasContent(null)).toBe(false);
    expect(hasContent({ a: 1 })).toBe(true);
    expect(hasContent(0)).toBe(true); // 0 是个真值，不是「没取到」
  });

  it("缺侧 = 整栏这一格没有内容", () => {
    expect(sideHasContent(null, "request")).toBe(false);
    expect(sideHasContent(undefined, "request")).toBe(false);
    expect(sideHasContent(side({ elapsed_ms: null }), "elapsed")).toBe(false);
  });
});

describe("对照行", () => {
  it("已知项按固定语义顺序排，不随后端 fields 的先后漂", () => {
    // 后端把 elapsed 排在最后发；界面固定按「内容 → 请求 → 响应 → 断言 → 耗时」摆，
    // 于是每次对照的视线动线一样，也不会因为后端改了内部顺序就让耗时跑到报文前面。
    // （默认夹具还带 response，这里两侧都摘掉，行集才只由这三项决定。）
    const noResp = { response: null };
    const c = cmp({
      fields: [field({ key: "message", label: "操作" }), field({ key: "request" }),
        field({ key: "elapsed", label: "耗时", changed: true })],
      current: side({ message: "下单", ...noResp }), baseline: side({ message: "下单", ...noResp }),
    });
    expect(buildCompareRows(c).map((r) => r.key)).toEqual(["message", "request", "elapsed"]);
    expect(buildCompareRows(c).map((r) => r.label)).toEqual(["操作", "请求体", "耗时"]);
  });

  it("只有一侧有内容项 → 补一行，结论是「没法比」而不是「一样」", () => {
    const c = cmp({ current: side(), baseline: side({ request: null }), fields: [field({ key: "response" })] });
    const req = rowOf(c, "request");
    expect(req.changed).toBeNull();
    expect(verdictOf(req).text).toBe("没法比");
    expect(req.note).toContain("只有一侧");
  });

  it("两侧都有内容、后端却没发这一项的行 → 说「没返回比对结果」，不许套「只有一侧有内容」", () => {
    // 这一支正常流程到不了：后端 `_fields` 对每个命中的键都发一行（空侧也发 comparable=false）。
    // 真到了就是前后端的 `_present` 口径漂了 —— 把它说成「只有一侧落了这项内容」是替 bug 编一句
    // 听起来合理的话，排查的人会去查数据，而该查的是两端代码（本仓栽过的那类假解释）。
    const c = cmp({ current: side(), baseline: side({ run_id: "run-1" }), fields: [] });
    const req = rowOf(c, "request");
    expect(req.changed).toBeNull();
    expect(req.note).toBe("服务没有为这一项返回比对结果。");
    expect(req.note).not.toContain("只有一侧");
  });
  it("补出来的那一行落在它自己的位置上，不是表尾（请求体不许排在耗时后面）", () => {
    // 后端只给 response/elapsed 发差异行，request 只有一侧有内容 → 前端要补出这一行，
    // 而补行的位置若按「先 fields 后补」写，请求体就会掉到耗时后面（同一份数据在报告页是报文在上）。
    const c = cmp({ current: side(), baseline: side({ request: null }),
      fields: [field({ key: "response" }), field({ key: "elapsed", label: "耗时" })] });
    expect(buildCompareRows(c).map((r) => r.key)).toEqual(["request", "response", "elapsed"]);
  });

  it("后端以后新增的表外项排在已知项之后，且彼此保持后端发的顺序", () => {
    // fields 里 response 排在最前，但界面上它是已知项 → 仍按语义顺序在 request 之后；
    // vars/logs 后端发的顺序（vars 在前）保留。request 这一行由默认夹具的数据带出来。
    const c = cmp({ fields: [field({ key: "vars", label: "变量" }), field({ key: "response" }),
      field({ key: "logs", label: "日志" })] });
    expect(buildCompareRows(c).map((r) => r.key)).toEqual(["request", "response", "vars", "logs"]);
  });

  it("后端标 comparable=false 的行 → 「没法比」，note 用后端原文（不另写一份原因）", () => {
    const c = cmp({ fields: [field({ comparable: false, changed: false, note: "有一侧没有这项内容" })] });
    const r = rowOf(c, "request");
    expect(verdictOf(r)).toEqual({ text: "没法比", tone: "unknown" });
    expect(r.note).toBe("有一侧没有这项内容");
  });

  it("可比且无差 → 「一样」；有键可报的差 → 「N 处不同」", () => {
    expect(verdictOf(rowOf(cmp({ fields: [field()] }), "request"))).toEqual({ text: "一样", tone: "same" });
    const d = rowOf(cmp({ fields: [field({ changed: true, diff_keys: ["body", "url"] })] }), "request");
    expect(verdictOf(d).text).toBe("2 处不同");
  });

  it("耗时这类「没有键可报」的差 → 说「不同」，不因为 diff_keys 空而读成一样", () => {
    // 用 key 取行而不是 [0]：行集排序后 [0] 未必是后端 fields 的第一条（见上面的顺序测试）。
    const r = rowOf(cmp({ fields: [field({ key: "elapsed", label: "耗时", changed: true })] }), "elapsed");
    expect(verdictOf(r).text).toBe("不同");
  });

  it("断言行的差说「N 条断言有出入」，不说「N 处不同」", () => {
    const r = buildCompareRows(cmp({
      fields: [field({ key: "assertions", label: "断言", changed: true,
        diff_keys: ["json_path_equals·$.code", "code·$.data.id"] })],
      current: side({ assertions: [{ type: "json_path_equals", path: "$.code" }] }),
      baseline: side({ assertions: [{ type: "json_path_equals", path: "$.code" }] }),
    })).find((x) => x.key === "assertions")!;
    expect(verdictOf(r).text).toBe("2 条断言有出入");
  });

  it("某一栏在本行没内容 → baseMissing / curMissing 分别说", () => {
    const c = cmp({ current: side(), baseline: side({ response: null }), fields: [field({ key: "response" })] });
    const res = rowOf(c, "response");
    expect(res.baseMissing).toBe(true);
    expect(res.curMissing).toBe(false);
  });
});

describe("正文被裁过（外置）", () => {
  const marker = { _ref: "run-1/resp.json", truncated: true, bytes: 90000, head: '{"a":1' };

  it("后端逐样标记的 response / response.body 都算被裁", () => {
    expect(sideOffloaded(side({ offloaded: ["response"] }), "response")).toBe(true);
    expect(sideOffloaded(side({ offloaded: ["response.body"] }), "response")).toBe(true);
    expect(sideOffloaded(side({ offloaded: ["logs"] }), "response")).toBe(false);
  });

  it("marker 落在 offloaded 没覆盖的键上（request.body）也认得出 —— 否则人会拿预览推断契约改了", () => {
    const c = cmp({ baseline: side({ request: { method: "POST", url: "u", body: marker } }), fields: [field()] });
    expect(rowOf(c, "request").offloaded).toBe(true);
  });

  it("用户自己的 body 里恰好有个 head 字段 ≠ 预览（必须 _ref + truncated 同时命中）", () => {
    const c = cmp({ baseline: side({ request: { method: "POST", body: { head: "标题", _ref: "订单号" } } }),
      fields: [field()] });
    expect(rowOf(c, "request").offloaded).toBe(false);
  });

  it("被裁那一格的说法不带抄来的字节数/阈值（这些数没进 API）", () => {
    expect(OFFLOAD_NOTE).not.toMatch(/\d/);
  });
});

describe("耗时（单位只住 numfmt，这里只出语义）", () => {
  it("持平 / 慢 / 快 三档，数字按 fmtDuration 的分段", () => {
    expect(elapsedDeltaText(0)).toBe("与上次持平");
    expect(elapsedDeltaText(3766)).toBe("比上次慢 3.8 s");
    expect(elapsedDeltaText(-800)).toBe("比上次快 800 ms");
    expect(elapsedDeltaText(1)).toBe("比上次慢 1 ms"); // 不设容差：容差就是没依据的魔数
    expect(elapsedDeltaText(-1)).toBe("比上次快 1 ms");
  });

  it("差值只挂在「这次」那一格，左栏只报自己的数", () => {
    expect(elapsedCell(side({ elapsed_ms: 1234 }), 3766, false)).toBe("1.2 s");
    expect(elapsedCell(side({ elapsed_ms: 1234 }), 3766, true)).toBe("1.2 s · 比上次慢 3.8 s");
  });

  it("没记录耗时 → NO_DATA（半角连字符），不演成 0 ms", () => {
    expect(elapsedCell(side({ elapsed_ms: null }), 5, true)).toBe("-");
    expect(elapsedCell(null, 5, true)).toBe("-");
  });

  it("算不出差值（任一侧缺）时「这次」那一格也不硬凑一句", () => {
    expect(elapsedCell(side({ elapsed_ms: 900 }), null, true)).toBe("900 ms");
  });

  it("「没有内容」的哨兵与 NO_DATA 是两个字符（两件事不共用一个符号）", () => {
    expect(NO_CONTENT).toBe("—");
    expect(NO_CONTENT).not.toBe("-");
  });
});

describe("四种状态各自说话（拿不到基线不许退化成「没有差异」）", () => {
  it("后端带了 reason 就照抄（里面有「扫了几次、各卡在哪道门上」的数）", () => {
    const r = "往前找了 10 次正式执行，没有一次是「同一步且通过」的。";
    expect(reasonText(cmp({ compare_status: "no_baseline", reason: r }))).toBe(r);
  });

  it("命令行那半句只有报告页知道，补在 reason 后面", () => {
    expect(reasonText(cmp({ compare_status: "no_step", reason: "这一步没有明细行。" }), noStepExtra(true)))
      .toBe("这一步没有明细行。（UI/ADB 用例的命令行不落步骤明细，要对照请选它上面那一行用例。）");
    expect(reasonText(cmp({ compare_status: "no_step", reason: "这一步没有明细行。" }), noStepExtra(false)))
      .toBe("这一步没有明细行。");
  });

  it("reason 缺失的畸形回执：如实说没取回来，不替后端编一句原因", () => {
    expect(reasonText(cmp({ compare_status: "archived", reason: null })))
      .toBe("对照没取回来（服务回的内容不完整）。");
    expect(reasonText(cmp({ compare_status: "no_step", reason: null })))
      .toBe("这一步没有可对照的明细。");
  });
});

describe("断言行：对齐键与中文", () => {
  it("对齐键与后端 _assert_key 同式：type·path，两个键都没有退序号", () => {
    const seen = new Map<string, number>();
    expect(assertRowKey({ type: "json_path_equals", path: "$.code" }, 0, seen)).toBe("json_path_equals·$.code");
    const s2 = new Map<string, number>();
    expect(assertRowKey({}, 2, s2)).toBe("#2");
  });

  it("重复键加 #n（与后端同一条：否则两条各自第二行互相配上）", () => {
    const seen = new Map<string, number>();
    const k1 = assertRowKey({ type: "contains", path: "$.msg" }, 0, seen);
    const k2 = assertRowKey({ type: "contains", path: "$.msg" }, 1, seen);
    expect([k1, k2]).toEqual(["contains·$.msg", "contains·$.msg#2"]);
  });

  it("assertRowsWithKeys 出键，diff_keys 能落回具体某一行", () => {
    const rows = assertRowsWithKeys(side({ assertions: [{ type: "contains", path: "$.msg" },
      { type: "code", path: "$.data.id" }] }));
    expect(rows.map((r) => r.key)).toEqual(["contains·$.msg", "code·$.data.id"]);
    const keys = ["code·$.data.id", "contains·$.msg 只在上次"];
    expect(assertRowStruck(keys, "code·$.data.id")).toBe(true);
    expect(assertRowStruck(keys, "contains·$.msg")).toBe(true);
    expect(assertRowStruck(keys, "code")).toBe(false); // 前缀不能吃到别的键
  });

  it("断言类型的中文按域取，表外值原样出原码", () => {
    expect(assertTypeOf("ui_case", "assert_element")).toBe("断言元素");
    expect(assertTypeOf("adb_case", "assert_element")).not.toBe("assert_element");
    expect(assertTypeOf("api_case", "没见过的类型")).toBe("没见过的类型");
  });
});

describe("表内 JSON 显示", () => {
  it("不超出上限时整段给出，不说还剩几行", () => {
    const r = jsonCellText({ a: 1 });
    expect(r.hiddenLines).toBe(0);
    expect(r.text).toBe("{\n  \"a\": 1\n}");
  });

  it("超出上限时截尾并报「还剩多少行」（不折叠、不假装完整）", () => {
    const big = Object.fromEntries(Array.from({ length: 40 }, (_, i) => ["k" + i, i]));
    const r = jsonCellText(big);
    expect(r.text.split("\n").length).toBe(CODE_MAX_LINES);
    expect(r.hiddenLines).toBeGreaterThan(0);
  });

  it("null / undefined 画成 null 而不是空串（空串看起来像报文是空的）", () => {
    expect(jsonCellText(null).text).toBe("null");
    expect(jsonCellText(undefined).text).toBe("null");
  });
});
