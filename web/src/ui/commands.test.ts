// 1C T15：UI 命令列表内核（纯 TS）单测。Vitest 点名于 §5.3 / §14。
// validateCommands 与后端 test_ui_commands.py 是同一套规则的两个实现：下面的
// it() 名逐条对齐后端 test_* 函数名——这张用例表是两份实现不漂移的唯一防线。
import { describe, expect, it } from "vitest";
import {
  BLOCKED_1C,
  COMMAND_CATEGORIES,
  COMMAND_TYPES,
  ELEMENT_TYPES,
  MAX_LOOP_COUNT,
  duplicateAt,
  insertAfter,
  move,
  newCommand,
  nextId,
  removeAt,
  summary,
  updateAt,
  validateCommands,
  type UiCommand,
} from "./commands";

// 需要定位器的 25 种 / 不需要的 10 种 / 必须有值的 16 种（与后端测试同名常量）
const LOCATOR_REQUIRED = [
  "click", "dblclick", "input", "clear", "select", "hover", "rightclick", "drag",
  "wait_element", "wait_text", "assert_text", "assert_element",
  "get_text", "get_attr", "upload", "download",
  "wait_for", "assert_value", "assert_in_text", "assert_not_in_text", "assert_not_text",
  "assert_checked", "assert_not_checked", "assert_editable", "assert_not_editable",
];
const NO_LOCATOR = ["open", "sleep", "screenshot", "js", "assert_title", "key", "scroll",
  "dialog_accept", "dialog_dismiss", "switch_window"];
const INPUT_REQUIRED = ["input", "key", "select", "js", "assert_text", "assert_title", "upload", "if",
  "assert_value", "assert_in_text", "assert_not_in_text", "assert_not_text",
  "set_window_size", "wait_url", "while", "foreach"];

/** 一条最小可保存命令（后端同名 step() 的镜像）。 */
function step(t: string, extra: Partial<UiCommand> = {}): UiCommand {
  const s: UiCommand = {
    id: "u1", type: t, element_id: null, inline_locator: null,
    input: null, timeout_ms: null, save_var: null, optional: false,
  };
  if (LOCATOR_REQUIRED.includes(t)) s.element_id = "e1";
  if (INPUT_REQUIRED.includes(t)) s.input = "v";
  if (t === "switch_frame") s.element_id = "e1"; // 非 top 路径要定位器
  if (t === "drag") s.target_element_id = "e2";
  if (t === "if") s.if_skip = 1;
  if (t === "loop") { s.input = "2"; s.loop_body = 1; }
  if (t === "wait_for") s.wait_state = "visible";
  if (t === "extract") { s.extract_type = "text"; s.save_var = "txt"; s.element_id = "e1"; }
  if (t === "set_window_size") s.input = "1280x720";
  if (t === "while") { s.input = "count > 0"; s.loop_body = 1; }
  if (t === "foreach") { s.input = "a,b"; s.loop_body = 1; s.save_var = "item"; }
  if (t === "else") s.else_skip = 1;
  return { ...s, ...extra };
}

/** if/loop 的合法最小形态是**两条**：作用域必须罩得住至少一条后续命令。 */
function pair(t: string, extra: Partial<UiCommand> = {}): UiCommand[] {
  return [step(t, extra), step("screenshot", { id: "u2" })];
}

/** if + 否则分支的合法最小形态：四条（if 体 1 条，else 紧跟 if 作用域之后、else 体 1 条）。 */
function ifElsePair(): UiCommand[] {
  return [step("if"), step("screenshot", { id: "u2" }), step("else", { id: "u3" }),
    step("screenshot", { id: "u4" })];
}

/** §7.2 示例逐字誊写（与后端 doc_example 同构）。 */
function docExample(): UiCommand[] {
  return [{ id: "u1", type: "click", element_id: "e-login-btn", inline_locator: null,
    input: null, timeout_ms: 10000, save_var: null, optional: false }];
}

function codes(issues: { code: string }[]): string[] {
  return issues.map((i) => i.code).sort();
}

// —— 协议对齐试金石（case 名 = 后端 test_* 名）——

describe("协议对齐（与后端 test_ui_commands.py 逐条同名）", () => {
  it("doc_example_is_valid", () => {
    expect(validateCommands(docExample())).toEqual([]);
  });

  it("command_types_verbatim_from_blueprint", () => {
    expect(COMMAND_TYPES).toEqual([
      "open", "click", "dblclick", "input", "clear", "select", "hover", "key", "scroll",
      "wait_element", "wait_text", "sleep", "assert_text", "assert_element", "assert_title",
      "get_text", "get_attr", "screenshot", "js",
      "upload", "download", "switch_frame", "switch_window", "dialog_accept",
      "drag", "rightclick", "dialog_dismiss", "if", "loop",
      "wait_for", "wait_url", "set_window_size", "extract",
      "assert_value", "assert_in_text", "assert_not_in_text", "assert_not_text",
      "assert_checked", "assert_not_checked", "assert_editable", "assert_not_editable",
      "else", "while", "foreach",
    ]);
    expect(COMMAND_TYPES.length).toBe(44);
    // G05 的 5 种只许尾部追加：前 24 个逐字保持 §7.2 line 393 原序
    expect([...COMMAND_TYPES.slice(0, 24)]).toEqual([
      "open", "click", "dblclick", "input", "clear", "select", "hover", "key", "scroll",
      "wait_element", "wait_text", "sleep", "assert_text", "assert_element", "assert_title",
      "get_text", "get_attr", "screenshot", "js",
      "upload", "download", "switch_frame", "switch_window", "dialog_accept",
    ]);
  });

  it("blocked_1c_is_empty", () => {
    // G05 收口 R101：曾被拦的 5 种全部开放，空表保留（CommandParams 按成员关系渲染 disabled）
    expect(BLOCKED_1C).toEqual({});
    for (const t of ["upload", "download", "switch_frame", "switch_window", "dialog_accept"]) {
      expect(codes(validateCommands([step(t)])), t).toEqual([]); // 解锁不是口号
    }
  });

  it("command_categories_seven_per_plan", () => {
    // 7 分类名逐字 = 计划 line 133；每条命令恰好一类，谁都不许没户口
    expect(COMMAND_CATEGORIES.map((c) => c.label)).toEqual(
      ["浏览器操作", "弹窗操作", "元素操作", "鼠标操作", "输入操作", "流程控制", "UI 列表导入"]);
    const all = COMMAND_CATEGORIES.flatMap((c) => [...c.types]);
    expect([...all].sort()).toEqual([...COMMAND_TYPES].sort());
    expect(all.length).toBe(new Set(all).size); // 同一条命令不许进两个分类
  });

  it("element_types_is_five_per_R100", () => {
    // 2026-12：定位类型按 MS 对齐扩展为 12 种；前 5 个保持原序（R100 兼容）
    expect(ELEMENT_TYPES).toEqual([
      "id", "css", "xpath", "text", "name",
      "class_name", "tag_name", "link_text", "partial_link_text", "label", "value", "index",
    ]);
  });

  it("every_type_minimal_legal", () => {
    for (const t of COMMAND_TYPES) {
      const seq = t === "if" || t === "loop" || t === "while" || t === "foreach"
        ? pair(t)
        : t === "else" ? ifElsePair() : [step(t)];
      expect(codes(validateCommands(seq)), t).toEqual([]);
    }
  });

  it("wait_for_requires_known_wait_state", () => {
    expect(codes(validateCommands([step("wait_for", { wait_state: null })])).length).toBeGreaterThan(0);
    expect(codes(validateCommands([step("wait_for", { wait_state: "bogus" })]))).toContain("bad_wait_state");
    for (const st of ["visible", "exists", "hidden", "detached", "editable", "not_editable"]) {
      expect(codes(validateCommands([step("wait_for", { wait_state: st })])), st).toEqual([]);
    }
  });

  it("extract_requires_type_and_save_var", () => {
    expect(codes(validateCommands([step("extract", { extract_type: null })])).length).toBeGreaterThan(0);
    expect(codes(validateCommands([step("extract", { extract_type: "bogus" })]))).toContain("bad_extract_type");
    expect(codes(validateCommands([step("extract", { save_var: null })]))).toContain("missing_save_var");
    // attr 需要 input 指定属性名
    expect(codes(validateCommands([step("extract", { extract_type: "attr", input: null })]))).toContain("missing_input");
    // url/title 不要求定位器也不能给定位器
    expect(codes(validateCommands([step("extract", { extract_type: "url", save_var: "u",
      element_id: null, inline_locator: null })]))).toEqual([]);
    // url/title 不消费定位器：给了也不拦（不做多余拒绝），只是不参与语义
    expect(codes(validateCommands([step("extract", { extract_type: "url", save_var: "u",
      element_id: "e1" })]))).toEqual([]);
  });

  it("set_window_size_requires_WxH", () => {
    expect(codes(validateCommands([step("set_window_size", { input: "abc" })]))).toContain("bad_window_size");
    expect(codes(validateCommands([step("set_window_size", { input: "0x720" })]))).toContain("bad_window_size");
    expect(codes(validateCommands([step("set_window_size", { input: "1280X720" })]))).toEqual([]);
  });

  it("else_must_attach_to_if_and_cannot_be_orphan", () => {
    // 孤立的 else：没有归属 if → orphan_else
    expect(codes(validateCommands([step("else"), step("screenshot", { id: "u2" })]))).toContain("orphan_else");
    // 合法 if/else：if 体 1 条后紧跟 else → 通过
    expect(codes(validateCommands(ifElsePair()))).toEqual([]);
    // else 体内再嵌控制流 → nested_control
    expect(codes(validateCommands([
      step("if"), step("screenshot", { id: "u2" }),
      step("else", { id: "u3", else_skip: 2 }), step("loop", { id: "u4", input: "2", loop_body: 1 }),
      step("screenshot", { id: "u5" }),
    ]))).toContain("nested_control");
  });

  it("while_and_foreach_scopes_are_spans_like_loop", () => {
    expect(codes(validateCommands([step("while")]))).toContain("control_scope_overflow");
    expect(codes(validateCommands([step("foreach", { save_var: null }), step("screenshot", { id: "u2" })])))
      .toContain("missing_save_var");
  });

  it("locator_xor_one_is_enough", () => {
    for (const t of LOCATOR_REQUIRED) {
      expect(validateCommands([step(t, { element_id: "e1", inline_locator: null })]), t).toEqual([]);
      expect(validateCommands([step(t, {
        element_id: null, inline_locator: { type: "css", value: "#btn" },
      })]), t).toEqual([]);
    }
  });

  it("both_locators_rejected", () => {
    for (const t of LOCATOR_REQUIRED) {
      const issues = validateCommands([step(t, {
        element_id: "e1", inline_locator: { type: "css", value: "#b" },
      })]);
      expect(codes(issues), t).toEqual(["both_locators"]);
      expect(issues[0].message).toContain("二选一");
    }
  });

  it("missing_element_ref_for_locator_types", () => {
    expect(LOCATOR_REQUIRED.length).toBe(25);
    for (const t of LOCATOR_REQUIRED) {
      const issues = validateCommands([step(t, { element_id: null })]);
      expect(codes(issues), t).toEqual(["missing_element_ref"]);
    }
  });

  it("no_locator_types_ok_without_any", () => {
    for (const t of NO_LOCATOR) {
      expect(validateCommands([step(t, { element_id: null })]), t).toEqual([]);
    }
  });

  it("bad_locator_shapes", () => {
    const bads: unknown[] = [
      { type: "css" }, { value: "#b" }, { type: "jquery", value: "#b" },
      { type: "CSS", value: "#b" }, { type: "css", value: "" },
      { type: 3, value: "#b" }, "css=#b", ["css", "#b"], 42,
    ];
    for (const bad of bads) {
      const issues = validateCommands([step("click", { element_id: null, inline_locator: bad as never })]);
      expect(codes(issues), JSON.stringify(bad)).toEqual(["bad_locator"]);
    }
  });

  it("drag_needs_target_locator", () => {
    const issues = validateCommands([step("drag", { target_element_id: null })]);
    expect(codes(issues)).toEqual(["missing_element_ref"]);
    expect(issues[0].message).toContain("拖拽目标"); // 要说缺的是目标而不是源
    expect(validateCommands([step("drag", {
      target_element_id: null, target_locator: { type: "css", value: "#dst" },
    })])).toEqual([]);
  });

  it("drag_target_locator_xor_and_shape", () => {
    expect(codes(validateCommands([step("drag", {
      target_element_id: "e2", target_locator: { type: "css", value: "#d" },
    })]))).toEqual(["both_locators"]);
    const issues = validateCommands([step("drag", {
      target_element_id: null, target_locator: { type: "jquery", value: "#d" },
    })]);
    expect(codes(issues)).toEqual(["bad_locator"]);
    expect(issues[0].message).toContain("target_locator"); // 指名是哪个定位器坏了
  });

  it("switch_frame_needs_locator_unless_top", () => {
    const issues = validateCommands([step("switch_frame", { element_id: null })]);
    expect(codes(issues)).toEqual(["missing_element_ref"]);
    expect(issues[0].message).toContain("top"); // 把回主文档的出口写进 issue
    expect(validateCommands([step("switch_frame", { element_id: null, input: "top" })])).toEqual([]);
    expect(validateCommands([step("switch_frame", { element_id: null, input: " TOP " })])).toEqual([]);
  });

  it("switch_window_input_shape", () => {
    for (const ok of [null, 0, 3, "last"]) {
      expect(validateCommands([step("switch_window", { input: ok as never })]), String(ok)).toEqual([]);
    }
    for (const bad of ["2nd", -1, 1.5, ""]) {
      const issues = validateCommands([step("switch_window", { input: bad as never })]);
      expect(codes(issues), String(bad)).toEqual(["bad_switch_window"]);
    }
  });

  it("if_requires_condition_and_skip", () => {
    expect(validateCommands(pair("if"))).toEqual([]);
    expect(codes(validateCommands([step("if", { input: null, if_skip: 1 }), step("screenshot", { id: "u2" })])))
      .toEqual(["missing_input"]);
    for (const bad of [null, 0, -1, "2", 1.5, true]) {
      const issues = validateCommands([step("if", { input: "x", if_skip: bad as never }),
        step("screenshot", { id: "u2" })]);
      expect(codes(issues), String(bad)).toEqual(["bad_if_skip"]);
    }
  });

  it("loop_requires_count_and_body", () => {
    expect(validateCommands(pair("loop"))).toEqual([]);
    // 轮数：1..100 的整数或纯数字串；bool 不算（true 是数字的最坏伪装）
    for (const bad of [null, "", 0, -1, 101, "101", "x", true, 1.5]) {
      const issues = validateCommands([step("loop", { input: bad as never, loop_body: 1 }),
        step("screenshot", { id: "u2" })]);
      expect(codes(issues), String(bad)).toContain("bad_loop_count");
    }
    expect(validateCommands(pair("loop", { input: String(MAX_LOOP_COUNT) }))).toEqual([]);
    for (const bad of [null, 0, -1, "2", true]) {
      const issues = validateCommands([step("loop", { input: "2", loop_body: bad as never }),
        step("screenshot", { id: "u2" })]);
      expect(codes(issues), String(bad)).toContain("bad_loop_body");
    }
  });

  it("loop_failure_semantics_are_stated_in_issue", () => {
    // 计划 G05 红线：失败语义必须有确定答案——缺 loop_body 的报错里就要把答案说出口
    const issues = validateCommands([step("loop", { input: "2", loop_body: null }),
      step("screenshot", { id: "u2" })]);
    const msg = issues.find((i) => i.code === "bad_loop_body")!.message;
    expect(msg).toContain("中断整个循环");
    expect(msg).toContain("fail_fast");
    expect(msg).toContain("optional");
  });

  it("control_scope_overflow", () => {
    expect(codes(validateCommands([step("if", { if_skip: 2 }), step("screenshot", { id: "u2" })])))
      .toEqual(["control_scope_overflow"]);
    expect(codes(validateCommands([step("loop", { input: "2", loop_body: 2 }),
      step("screenshot", { id: "u2" })]))).toEqual(["control_scope_overflow"]);
  });

  it("control_scope_overlap", () => {
    // 扁平数组上「交叉」只有一条来路：后来者起点已在前者区间内——那条同时就是嵌套。
    // 两个 code 连体出现：nested 报在先来者头上、overlap 报在后来者头上。
    const issues = validateCommands([
      step("loop", { id: "c1", input: "2", loop_body: 2 }), step("if", { id: "c2", input: "x", if_skip: 1 }),
      step("screenshot", { id: "u2" }), step("screenshot", { id: "u3" }),
    ]);
    expect(codes(issues)).toEqual(["control_scope_overlap", "nested_control"]);
    const by = Object.fromEntries(issues.map((i) => [i.code, i.index]));
    expect(by.nested_control).toBe(0);
    expect(by.control_scope_overlap).toBe(1);
  });

  it("nested_control_rejected", () => {
    const issues = validateCommands([
      step("loop", { id: "c1", input: "2", loop_body: 1 }), step("if", { id: "c2", input: "x", if_skip: 1 }),
      step("screenshot", { id: "u2" }),
    ]);
    expect(codes(issues)).toEqual(["nested_control"]);
    expect(issues[0].message).toContain("不嵌套");
  });

  it("sequential_controls_are_fine", () => {
    // 并列（不交叉、不嵌套）的 if/loop 是正常写法
    expect(validateCommands([
      step("if", { id: "u1", if_skip: 1 }), step("click", { id: "u2" }),
      step("loop", { id: "u3", input: "2", loop_body: 1 }), step("click", { id: "u4" }),
      step("screenshot", { id: "u5" }),
    ])).toEqual([]);
  });

  it("bad_timeout_values", () => {
    for (const bad of [0, -1, "10", 1.5, true]) {
      const issues = validateCommands([step("click", { timeout_ms: bad as never })]);
      expect(codes(issues), String(bad)).toEqual(["bad_timeout"]);
    }
    expect(validateCommands([step("click", { timeout_ms: 10000 })])).toEqual([]);
    expect(validateCommands([step("click", { timeout_ms: null })])).toEqual([]); // null=默认超时
  });

  it("dup_id_points_at_second_row", () => {
    const issues = validateCommands([
      step("screenshot", { id: "u1" }), step("screenshot", { id: "u1" }),
    ]);
    expect(codes(issues)).toEqual(["dup_id"]);
    expect(issues[0].index).toBe(1);
  });

  it("bad_id_shapes", () => {
    for (const bad of ["", "a b", "中文", "u1.", "u".repeat(41), 123, null]) {
      const issues = validateCommands([step("screenshot", { id: bad as never })]);
      expect(codes(issues), String(bad)).toEqual(["bad_id"]);
    }
  });

  it("bad_save_var", () => {
    for (const bad of ["a b", "1a", "a-b", "中文", ""]) {
      const issues = validateCommands([step("get_text", { save_var: bad })]);
      expect(codes(issues), bad).toEqual(["bad_save_var"]);
    }
    expect(validateCommands([step("get_text", { save_var: "user_name" })])).toEqual([]);
    expect(validateCommands([step("get_text", { save_var: null })])).toEqual([]);
  });

  it("empty_steps_blocked", () => {
    const issues = validateCommands([]);
    expect(codes(issues)).toEqual(["empty_steps"]);
    expect(issues[0].message).toContain("假绿"); // 说清为什么空数组不能存
  });

  it("missing_input_types", () => {
    expect(INPUT_REQUIRED.length).toBe(16);
    for (const t of INPUT_REQUIRED) {
      for (const bad of [null, "", 42]) {
        // if/while/foreach 的作用域要罩得住至少一条后续命令，否则 control_scope_overflow 混进 issue 集
        const issues = t === "if" || t === "while" || t === "foreach"
          ? validateCommands([step(t, { input: bad as never }), step("screenshot", { id: "u2" })])
          : validateCommands([step(t, { input: bad as never })]);
        expect(codes(issues), t + String(bad)).toEqual(["missing_input"]);
      }
    }
  });

  it("optional_is_not_input", () => {
    expect(validateCommands([step("click", { optional: true })])).toEqual([]);
  });

  it("unknown_type", () => {
    for (const bad of ["kafka_send", "", 3, null]) {
      const issues = validateCommands([step("screenshot", { type: bad as never })]);
      expect(codes(issues), String(bad)).toEqual(["unknown_type"]);
    }
    expect(validateCommands([step("screenshot", { type: "kafka_send" })])[0].message)
      .toContain("kafka_send");
  });

  it("garbage_inputs_return_issues_not_exceptions", () => {
    const garbage: unknown[] = [
      null, "", "abc", 42, {}, { steps: "x" }, [[]], [[{ id: "u1", type: "screenshot" }]],
      ["x"], [null], [{}], [{ id: "u1", type: 3 }], [1, 2],
    ];
    for (const g of garbage) {
      const out = validateCommands(g);
      expect(Array.isArray(out), JSON.stringify(g)).toBe(true);
      expect(out.length, JSON.stringify(g)).toBeGreaterThan(0); // 垃圾必须产 issue
      for (const i of out) {
        expect(Object.keys(i).sort()).toEqual(["code", "index", "message"]);
        expect(Number.isInteger(i.index)).toBe(true);
      }
    }
  });
});

// —— summary：与后端 SUMMARY_CASES 逐字同串（两份实现的防漂锚点）——

const SUMMARY_CASES: [UiCommand, string][] = [
  [{ id: "u1", type: "click", element_id: "e1" }, "点击 登录按钮"],
  [{ id: "u1", type: "click", element_id: "e9" }, "点击 元素 e9"],
  [{ id: "u1", type: "click", inline_locator: { type: "css", value: "#submit" } }, "点击 css:#submit"],
  [{ id: "u1", type: "open", input: "https://x/login" }, "打开 https://x/login"],
  [{ id: "u1", type: "input", element_id: "e1", input: "admin" }, "输入 admin → 登录按钮"],
  [{ id: "u1", type: "sleep", input: "3000" }, "等待时间 3000 ms"],
  [{ id: "u1", type: "assert_title", input: "工作台" }, "断言标题 工作台"],
  [{ id: "u1", type: "js", input: "1+1" }, "执行JS 1+1"],
  [{ id: "u1", type: "screenshot" }, "截图"],
  [{ id: "u1", type: "dance" }, "dance"],
  // —— G05（与后端 SUMMARY_CASES 同批追加，逐字同串）——
  [{ id: "u1", type: "drag", element_id: "e1", target_element_id: "e1" }, "拖拽 登录按钮 → 登录按钮"],
  [{ id: "u1", type: "drag", element_id: "e1" }, "拖拽 登录按钮 → （未指定目标）"],
  [{ id: "u1", type: "upload", element_id: "e1", input: "C:/a.png" }, "上传 C:/a.png → 登录按钮"],
  [{ id: "u1", type: "download", element_id: "e1", save_var: "f" }, "下载 登录按钮 → $f"],
  [{ id: "u1", type: "switch_frame", element_id: "e1" }, "切frame 登录按钮"],
  [{ id: "u1", type: "switch_frame", input: "top" }, "切frame 回主文档"],
  [{ id: "u1", type: "switch_window" }, "切窗口 最后窗口"],
  [{ id: "u1", type: "switch_window", input: "last" }, "切窗口 last"],
  [{ id: "u1", type: "if", input: "$x == 1", if_skip: 2 }, "如果 $x == 1 跳过 2 条"],
  [{ id: "u1", type: "loop", input: "3", loop_body: 2 }, "循环 3 轮 × 2 条"],
  [{ id: "u1", type: "rightclick", element_id: "e1" }, "右键 登录按钮"],
  [{ id: "u1", type: "dialog_dismiss" }, "关闭弹窗"],
];

describe("summarize（§11.4.12 行摘要，前端真相）", () => {
  it("SUMMARY_CASES 与后端逐字一致", () => {
    const names: Record<string, string> = { e1: "登录按钮" };
    for (const [cmd, want] of SUMMARY_CASES) {
      expect(summary(cmd, names), JSON.stringify(cmd)).toBe(want);
    }
  });

  it("summarize_survives_garbage", () => {
    for (const bad of [null, "abc", 42, [], {}, { type: 3 }]) {
      expect(typeof summary(bad as never, {})).toBe("string");
    }
  });
});

// —— 列表操作：全部纯函数 + 不可变（graphOps 同款纪律）——

function list3(): UiCommand[] {
  return [
    step("open", { id: "u1", input: "http://x" }),
    step("click", { id: "u2", element_id: "e1" }),
    step("screenshot", { id: "u3" }),
  ];
}

describe("列表操作不可变", () => {
  it("每个操作后原数组逐字不变", () => {
    const src = list3();
    const before = JSON.stringify(src);
    insertAfter(src, 0, newCommand("hover"));
    removeAt(src, 1);
    move(src, 0, 2);
    duplicateAt(src, 1);
    updateAt(src, 0, { input: "changed" });
    expect(JSON.stringify(src)).toBe(before);
  });

  it("insertAfter 插到指定行之后，越界下标裁到合法范围", () => {
    const c = { id: "u9", type: "hover", element_id: "e1" };
    expect(insertAfter(list3(), 0, c).map((x) => x.id)).toEqual(["u1", "u9", "u2", "u3"]);
    expect(insertAfter(list3(), list3().length, c).map((x) => x.id)).toEqual(["u1", "u2", "u3", "u9"]);
    expect(insertAfter(list3(), -5, c).map((x) => x.id)).toEqual(["u9", "u1", "u2", "u3"]);
  });

  it("removeAt 越界返回等值新数组", () => {
    expect(removeAt(list3(), 9).map((x) => x.id)).toEqual(["u1", "u2", "u3"]);
    expect(removeAt(list3(), 1).map((x) => x.id)).toEqual(["u1", "u3"]);
  });

  it("move 重排；move 到自身位置 = 无变化", () => {
    expect(move(list3(), 0, 2).map((x) => x.id)).toEqual(["u2", "u3", "u1"]);
    expect(move(list3(), 2, 0).map((x) => x.id)).toEqual(["u3", "u1", "u2"]);
    expect(move(list3(), 1, 1)).toEqual(list3());
    expect(move(list3(), 1, 99).map((x) => x.id)).toEqual(["u1", "u3", "u2"]);
    expect(move(list3(), 9, 0)).toEqual(list3());
  });

  it("duplicateAt 返回 [新列表, 新命令]，新命令有新 id 且插在原位之后", () => {
    const src = list3();
    const [out, copy] = duplicateAt(src, 1);
    expect(copy).not.toBeNull();
    if (!copy) return;
    expect(copy.id).not.toBe("u2");
    expect(copy.type).toBe("click");
    expect(copy.element_id).toBe("e1");
    expect(out.map((x) => x.id)).toEqual(["u1", "u2", copy.id, "u3"]);
    expect(validateCommands(out)).toEqual([]);
  });

  it("duplicateAt 越界不改列表", () => {
    const src = list3();
    const [out, copy] = duplicateAt(src, 9);
    expect(out).toEqual(src);
    expect(copy).toBeNull();
  });

  it("updateAt 合并且不改嵌套原件", () => {
    const src = list3();
    const out = updateAt(src, 1, { inline_locator: { type: "css", value: "#a" }, element_id: null });
    expect(out[1].inline_locator).toEqual({ type: "css", value: "#a" });
    expect(src[1].inline_locator).toBeNull();
    expect(updateAt(src, 9, { type: "js" })).toEqual(src);
  });
});

describe("newCommand / nextId", () => {
  it("newCommand 产出可保存的底稿（需要定位器的类型带占位说明由 UI 补）", () => {
    const c = newCommand("click");
    expect(c.type).toBe("click");
    expect(c.optional).toBe(false);
    expect(c.id).toBe(""); // id 由调用方用 nextId 分配，保证唯一
    expect(summary(c, {})).toContain("点击");
  });

  it("nextId 空列表给 u1，已用递增", () => {
    expect(nextId([])).toBe("u1");
    expect(nextId(list3())).toBe("u4");
  });

  it("nextId 不复用已删除的 id", () => {
    const after = removeAt(list3(), 1); // u1,u3 —— u2 被删
    expect(nextId(after)).toBe("u4");
    expect(after.map((x) => x.id)).not.toContain(nextId(after));
  });

  it("nextId 对非 uN 风格 id 退回第一个空位", () => {
    const odd: UiCommand[] = [{ id: "foo", type: "screenshot" }, { id: "bar", type: "screenshot" }];
    expect(nextId(odd)).toBe("u1");
    const taken: UiCommand[] = [{ id: "u1", type: "screenshot" }, { id: "foo", type: "screenshot" }];
    expect(nextId(taken)).toBe("u2");
  });
});
