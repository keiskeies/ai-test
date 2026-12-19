"""1C T4 + G05：§7.2 UI 命令协议与保存期校验（纯函数、无 DB）。

钉的是「保存期能不能拦住」：`empty_steps` 最重要——空用例跑起来「零步全绿」是假绿，
必须保存期就拦（与 R48 kind_not_available 同一诚实口径）。validate_commands 对任何
输入只产 issue、绝不抛异常——前端自由 JSON 不能变成 500。

G05（业主计划 3.3）解锁 R101 的 5 种并追加 drag/rightclick/dialog_dismiss/if/loop，
共 29 种；流程控制的作用域/失败语义在 commands.py 的模块注释里定死，这里钉结构闸：
区间不越界、不交叉、不嵌套。

前端 web/src/ui/commands.ts 是同一套规则的第二个实现；两边由**同一批用例表**钉住不漂
（case 名与本文件对齐，见该文件测试）。
"""
from __future__ import annotations

import copy

from app.modules.ui_test.commands import (
    BLOCKED_1C,
    COMMAND_CATEGORIES,
    COMMAND_TYPES,
    ELEMENT_TYPES,
    MAX_LOOP_COUNT,
    summarize,
    validate_commands,
)

# 需要定位器的 25 种（G05 + 2026-12 等待变体/扩展断言；drag 的定位器是拖拽源）
LOCATOR_REQUIRED = [
    "click", "dblclick", "input", "clear", "select", "hover", "rightclick", "drag",
    "wait_element", "wait_text", "assert_text", "assert_element",
    "get_text", "get_attr", "upload", "download",
    "wait_for", "assert_value", "assert_in_text", "assert_not_in_text", "assert_not_text",
    "assert_checked", "assert_not_checked", "assert_editable", "assert_not_editable",
]
# 不需要定位器的命令（页面级 + 弹窗 + 窗口；switch_frame 按需——input="top" 免定位器，
# 单独立用例；if/loop 有自己的必填补集，也单独立用例）
NO_LOCATOR = ["open", "sleep", "screenshot", "js", "assert_title", "key", "scroll",
              "dialog_accept", "dialog_dismiss", "switch_window"]
# 「必须有值」的 8 种（G05：+ upload/if；loop 的轮数由 bad_loop_count 报，见 commands.py 注释）
INPUT_REQUIRED = ["input", "key", "select", "js", "assert_text", "assert_title", "upload", "if"]


def step(t: str, **extra) -> dict:
    """一条最小可保存命令：需要定位器/输入值/扩展字段的类型自动补上。"""
    s: dict = {"id": "u1", "type": t, "element_id": None, "inline_locator": None,
               "input": None, "timeout_ms": None, "save_var": None, "optional": False}
    if t in LOCATOR_REQUIRED:
        s["element_id"] = "e1"
    if t in INPUT_REQUIRED:
        s["input"] = "v"
    if t in ("assert_value", "assert_in_text", "assert_not_in_text", "assert_not_text",
             "wait_url"):
        s["input"] = "v"
    if t == "switch_frame":
        s["element_id"] = "e1"  # 非 top 路径要定位器
    if t == "drag":
        s["target_element_id"] = "e2"
    if t == "if":
        s["if_skip"] = 1
    if t == "loop":
        s["input"] = "2"
        s["loop_body"] = 1
    if t == "wait_for":
        s["element_id"] = "e1"
        s["wait_state"] = "visible"
    if t == "extract":
        s["element_id"] = "e1"
        s["extract_type"] = "text"
        s["save_var"] = "extracted"
    if t == "set_window_size":
        s["input"] = "1280x720"
    if t == "else":
        s["else_skip"] = 1
    if t == "while":
        s["input"] = "1 == 1"
        s["loop_body"] = 1
    if t == "foreach":
        s["input"] = "${items}"
        s["save_var"] = "item"
        s["loop_body"] = 1
    s.update(extra)
    return s


def pair(t: str, **extra) -> list:
    """if/loop 的合法最小形态是**两条**：作用域必须罩得住至少一条后续命令。"""
    return [step(t, **extra), step("screenshot", id="u2")]


def doc_example() -> list:
    """§7.2 示例逐字誊写：`"<元素库id>"` 是占位符，补成真实 id；null 保持 None。"""
    return [{"id": "u1", "type": "click", "element_id": "e-login-btn", "inline_locator": None,
             "input": None, "timeout_ms": 10000, "save_var": None, "optional": False}]


def codes(issues) -> list[str]:
    return sorted(i["code"] for i in issues)


# —— 协议对齐试金石 ——

def test_doc_example_is_valid() -> None:
    """§7.2 的示例逐字对齐：零 issue。"""
    assert validate_commands(doc_example()) == []


def test_command_types_verbatim_from_blueprint() -> None:
    """前 24 个 type 逐字取自 §7.2 line 393 且顺序不动；G05 与 2026-12 对齐批次只许**尾部追加**。"""
    assert COMMAND_TYPES == (
        "open", "click", "dblclick", "input", "clear", "select", "hover", "key", "scroll",
        "wait_element", "wait_text", "sleep", "assert_text", "assert_element", "assert_title",
        "get_text", "get_attr", "screenshot", "js",
        "upload", "download", "switch_frame", "switch_window", "dialog_accept",
        "drag", "rightclick", "dialog_dismiss", "if", "loop",
        "wait_for", "wait_url", "set_window_size", "extract",
        "assert_value", "assert_in_text", "assert_not_in_text", "assert_not_text",
        "assert_checked", "assert_not_checked", "assert_editable", "assert_not_editable",
        "else", "while", "foreach",
    )
    assert len(COMMAND_TYPES) == 44
    assert COMMAND_TYPES[:24] == (
        "open", "click", "dblclick", "input", "clear", "select", "hover", "key", "scroll",
        "wait_element", "wait_text", "sleep", "assert_text", "assert_element", "assert_title",
        "get_text", "get_attr", "screenshot", "js",
        "upload", "download", "switch_frame", "switch_window", "dialog_accept")
    assert COMMAND_TYPES[24:29] == ("drag", "rightclick", "dialog_dismiss", "if", "loop")


def test_blocked_1c_is_empty() -> None:
    """G05 收口 R101：曾被拦的 5 种全部开放，空表保留（前端按成员关系渲染 disabled）。"""
    assert BLOCKED_1C == {}
    # 解锁不是口号：这 5 种的最小步必须真的零 issue（upload 另有 input/定位器必填）
    for t in ("upload", "download", "switch_frame", "switch_window", "dialog_accept"):
        assert codes(validate_commands([step(t)])) == [], t


def test_reblocking_names_the_batch(monkeypatch) -> None:
    """把表临时填回去，"未开放必须说清哪个批次"那句话仍然成立。

    空表下 command_not_available 分支不可达——不填就测不到，填了才测得到，所以用
    monkeypatch 造一条临时拦门。留这条的理由：将来某条命令确实要回炉（执行核坏了、
    依赖的机制被摘掉），得有人把「用户看到的那句话点名批次」这个口径继续钉着，
    否则回滚那天顺手把 message 改成"暂不支持"也没人拦。
    """
    from app.modules.ui_test import commands as cmds

    monkeypatch.setattr(cmds, "BLOCKED_1C", {"upload": "1C+"})
    issues = validate_commands([step("upload")])
    assert codes(issues) == ["command_not_available"]
    msg = issues[0]["message"]
    assert "1C+" in msg, "未开放必须说清哪个批次开放，否则用户以为是 bug"
    # 拦下就不再往下查定位器：continue 的功劳，同一命令只出一句话
    assert len(issues) == 1


def test_command_categories_seven_per_plan() -> None:
    """7 分类名逐字 = 计划 line 133；每条已定义命令恰好归一类，谁都不许没户口。"""
    assert [c["label"] for c in COMMAND_CATEGORIES] == [
        "浏览器操作", "弹窗操作", "元素操作", "鼠标操作", "输入操作", "流程控制", "UI 列表导入"]
    all_types = [t for c in COMMAND_CATEGORIES for t in c["types"]]
    assert sorted(all_types) == sorted(COMMAND_TYPES), "每条已定义命令恰好归一类，谁都不许没户口"
    assert len(all_types) == len(set(all_types)), "同一条命令不许进两个分类"


def test_element_types_match_authority_locator_types() -> None:
    """定位器词表唯一真值 models.LOCATOR_TYPES（对齐 MS 12 种），commands.ELEMENT_TYPES 是别名。"""
    assert ELEMENT_TYPES == (
        "id", "css", "xpath", "text", "name",
        "class_name", "tag_name", "link_text", "partial_link_text", "label", "value", "index",
    )


# —— 29 种 type 的最小合法步（if/loop 用两条的最小形态，单条必越界）——

def test_every_type_minimal_legal() -> None:
    def legal_seq(t: str) -> list:
        if t in ("if", "loop", "while", "foreach"):
            return pair(t)
        if t == "else":
            # else 必须紧贴某个 if 分支末尾：if 罩 1 条 → else 罩 1 条
            return [step("if", if_skip=1), step("screenshot", id="u2"),
                    step("else", else_skip=1, id="u3"), step("screenshot", id="u4")]
        return [step(t)]

    for t in COMMAND_TYPES:
        seq = legal_seq(t)
        assert codes(validate_commands(seq)) == [], (t, seq)


# —— element_id 与 inline_locator 二选一（§7.2 line 393）——

def test_locator_xor_one_is_enough() -> None:
    for t in LOCATOR_REQUIRED:
        assert validate_commands([step(t, element_id="e1", inline_locator=None)]) == [], t
        loc = {"type": "css", "value": "#btn"}
        assert validate_commands([step(t, element_id=None, inline_locator=loc)]) == [], t


def test_both_locators_rejected() -> None:
    for t in LOCATOR_REQUIRED:
        issues = validate_commands([step(t, element_id="e1", inline_locator={"type": "css", "value": "#b"})])
        assert codes(issues) == ["both_locators"], (t, issues)
        assert "二选一" in issues[0]["message"]


def test_missing_element_ref_for_locator_types() -> None:
    assert len(LOCATOR_REQUIRED) == 25
    for t in LOCATOR_REQUIRED:
        issues = validate_commands([step(t, element_id=None)])
        assert codes(issues) == ["missing_element_ref"], (t, issues)


def test_no_locator_types_ok_without_any() -> None:
    for t in NO_LOCATOR:
        assert validate_commands([step(t, element_id=None)]) == [], t


def test_bad_locator_shapes() -> None:
    bads = [{"type": "css"}, {"value": "#b"}, {"type": "jquery", "value": "#b"},
            {"type": "CSS", "value": "#b"}, {"type": "css", "value": ""},
            {"type": 3, "value": "#b"}, "css=#b", ["css", "#b"], 42]
    for bad in bads:
        issues = validate_commands([step("click", element_id=None, inline_locator=bad)])
        assert codes(issues) == ["bad_locator"], (bad, issues)


# —— drag 的第二定位器（源=element_id/inline_locator，目标=target_element_id/target_locator）——

def test_drag_needs_target_locator() -> None:
    issues = validate_commands([step("drag", target_element_id=None)])
    assert codes(issues) == ["missing_element_ref"]
    assert "拖拽目标" in issues[0]["message"], "要说缺的是目标而不是源"
    assert validate_commands([step("drag", target_element_id=None,
                                   target_locator={"type": "css", "value": "#dst"})]) == []


def test_drag_target_locator_xor_and_shape() -> None:
    issues = validate_commands([step("drag", target_element_id="e2",
                                     target_locator={"type": "css", "value": "#d"})])
    assert codes(issues) == ["both_locators"]
    issues = validate_commands([step("drag", target_element_id=None,
                                     target_locator={"type": "jquery", "value": "#d"})])
    assert codes(issues) == ["bad_locator"]
    assert "target_locator" in issues[0]["message"], "issue 要指名是哪个定位器坏了"


# —— switch_frame：input="top" 回主文档免定位器，否则必须能定位 iframe ——

def test_switch_frame_needs_locator_unless_top() -> None:
    issues = validate_commands([step("switch_frame", element_id=None)])
    assert codes(issues) == ["missing_element_ref"]
    assert "top" in issues[0]["message"], "要把回主文档的出口写进 issue"
    assert validate_commands([step("switch_frame", element_id=None, input="top")]) == []
    assert validate_commands([step("switch_frame", element_id=None, input=" TOP ")]) == []


# —— switch_window：input 可选，0 起整数或 last ——

def test_switch_window_input_shape() -> None:
    for ok in [None, 0, 3, "last"]:
        assert validate_commands([step("switch_window", input=ok)]) == [], ok
    for bad in ["2nd", -1, 1.5, ""]:
        issues = validate_commands([step("switch_window", input=bad)])
        assert codes(issues) == ["bad_switch_window"], (bad, issues)


# —— 流程控制 if：input + if_skip ——

def test_if_requires_condition_and_skip() -> None:
    assert validate_commands(pair("if")) == []
    issues = validate_commands([step("if", input=None, if_skip=1), step("screenshot", id="u2")])
    assert codes(issues) == ["missing_input"]
    for bad in [None, 0, -1, "2", 1.5, True]:
        issues = validate_commands([step("if", input="x", if_skip=bad), step("screenshot", id="u2")])
        assert codes(issues) == ["bad_if_skip"], (bad, issues)


# —— 流程控制 loop：轮数 + loop_body ——

def test_loop_requires_count_and_body() -> None:
    assert validate_commands(pair("loop")) == []
    # 轮数：1..100 的整数或纯数字串；bool 不算（True 是 int 子类，静默变 1 轮最坏）
    for bad in [None, "", 0, -1, 101, "101", "x", True, 1.5]:
        issues = validate_commands([step("loop", input=bad, loop_body=1), step("screenshot", id="u2")])
        assert "bad_loop_count" in codes(issues), (bad, issues)
    assert validate_commands(pair("loop", input=str(MAX_LOOP_COUNT))) == []
    for bad in [None, 0, -1, "2", True]:
        issues = validate_commands([step("loop", input="2", loop_body=bad), step("screenshot", id="u2")])
        assert "bad_loop_body" in codes(issues), (bad, issues)


def test_loop_failure_semantics_are_stated_in_issue() -> None:
    """计划 G05 红线：失败语义必须有确定答案——缺 loop_body 的报错里就要把答案说出口。"""
    issues = validate_commands([step("loop", input="2", loop_body=None), step("screenshot", id="u2")])
    msg = next(i["message"] for i in issues if i["code"] == "bad_loop_body")
    assert "中断整个循环" in msg and "fail_fast" in msg and "optional" in msg


# —— 作用域区间闸：越界 / 交叉 / 嵌套 ——

def test_control_scope_overflow() -> None:
    issues = validate_commands([step("if", if_skip=2), step("screenshot", id="u2")])
    assert codes(issues) == ["control_scope_overflow"]
    issues = validate_commands([step("loop", input="2", loop_body=2), step("screenshot", id="u2")])
    assert codes(issues) == ["control_scope_overflow"]


def test_control_scope_overlap() -> None:
    """扁平数组上「交叉」只有一条来路：后来者的起点已落在前者区间内——那条同时就是嵌套。
    所以两个 code 会一起出现：nested 报在先来者头上、overlap 报在后来者头上。
    overlap 是防御闸（万一将来允许嵌套，交叉仍要单独拦），这条用例把它连体关系钉死。"""
    seq = [step("loop", id="c1", input="2", loop_body=2), step("if", id="c2", input="x", if_skip=1),
           step("screenshot", id="u2"), step("screenshot", id="u3")]
    issues = validate_commands(seq)
    assert codes(issues) == ["control_scope_overlap", "nested_control"], issues
    by_code = {i["code"]: i for i in issues}
    assert by_code["nested_control"]["index"] == 0
    assert by_code["control_scope_overlap"]["index"] == 1, "交叉报在后来者（第 1 位的 if）头上"


def test_nested_control_rejected() -> None:
    seq = [step("loop", id="c1", input="2", loop_body=1), step("if", id="c2", input="x", if_skip=1),
           step("screenshot", id="u2")]
    issues = validate_commands(seq)
    assert codes(issues) == ["nested_control"], issues
    assert "不嵌套" in issues[0]["message"]


def test_sequential_controls_are_fine() -> None:
    """并列（不交叉、不嵌套）的 if/loop 是正常写法：if(1)+body / loop(1)+body / screenshot。"""
    seq = [step("if", id="u1", if_skip=1), step("click", id="u2"),
           step("loop", id="u3", input="2", loop_body=1), step("click", id="u4"),
           step("screenshot", id="u5")]
    assert validate_commands(seq) == []


# —— timeout / id / save_var ——

def test_bad_timeout_values() -> None:
    for bad in [0, -1, "10", 1.5, True]:
        issues = validate_commands([step("click", timeout_ms=bad)])
        assert codes(issues) == ["bad_timeout"], (bad, issues)
    assert validate_commands([step("click", timeout_ms=10000)]) == []
    assert validate_commands([step("click", timeout_ms=None)]) == [], "null=用默认超时"


def test_dup_id_points_at_second_row() -> None:
    issues = validate_commands([step("screenshot", id="u1"), step("screenshot", id="u1")])
    assert codes(issues) == ["dup_id"]
    assert issues[0]["index"] == 1


def test_bad_id_shapes() -> None:
    for bad in ["", "a b", "中文", "u1.", "u" * 41, 123, None]:
        issues = validate_commands([step("screenshot", id=bad)])
        assert codes(issues) == ["bad_id"], (bad, issues)


def test_bad_save_var() -> None:
    for bad in ["a b", "1a", "a-b", "中文", ""]:
        issues = validate_commands([step("get_text", save_var=bad)])
        assert codes(issues) == ["bad_save_var"], (bad, issues)
    assert validate_commands([step("get_text", save_var="user_name")]) == []
    assert validate_commands([step("get_text", save_var=None)]) == []


# —— empty_steps：假绿的闸门 ——

def test_empty_steps_blocked() -> None:
    issues = validate_commands([])
    assert codes(issues) == ["empty_steps"]
    assert "假绿" in issues[0]["message"], "要说清为什么空数组不能存"


# —— missing_input：这 8 类必须有值 ——

def test_missing_input_types() -> None:
    assert len(INPUT_REQUIRED) == 8
    for t in INPUT_REQUIRED:
        for bad in [None, "", 42]:
            if t == "if":  # if 要带合法 if_skip，否则 bad_if_skip 混进 issue 集
                issues = validate_commands([step(t, input=bad, if_skip=1),
                                            step("screenshot", id="u2")])
            else:
                issues = validate_commands([step(t, input=bad)])
            assert codes(issues) == ["missing_input"], (t, bad, issues)


def test_optional_is_not_input() -> None:
    """optional（失败继续）是 bool 开关，不参与 missing_input。"""
    assert validate_commands([step("click", optional=True)]) == []


# —— unknown_type ——

def test_unknown_type() -> None:
    for bad in ["kafka_send", "", 3, None]:
        issues = validate_commands([step("screenshot", type=bad)])
        assert codes(issues) == ["unknown_type"], (bad, issues)
    assert "kafka_send" in validate_commands([step("screenshot", type="kafka_send")])[0]["message"]


# —— 畸形输入绝不抛异常 ——

def test_garbage_inputs_return_issues_not_exceptions() -> None:
    garbage = [None, "", "abc", 42, {}, {"steps": "x"}, [[]], [[{"id": "u1", "type": "screenshot"}]],
               ["x"], [None], [{}], [{"id": "u1", "type": 3}], [1, 2]]
    for g in garbage:
        out = validate_commands(g)  # type: ignore[arg-type]
        assert isinstance(out, list), g
        assert out, "垃圾输入必须产 issue，不能静默当成合法序列"
        for i in out:
            assert set(i) == {"index", "code", "message"}, i
            assert isinstance(i["index"], int), i


def test_validate_does_not_mutate_input() -> None:
    steps = doc_example() + [step("click", inline_locator={"type": "css", "value": "#b"})]
    before = copy.deepcopy(steps)
    validate_commands(steps)
    assert steps == before


# —— summarize：§11.4.12 行摘要（后端孪生，与前端 summary 同一批期望串）——

SUMMARY_CASES = [
    ({"id": "u1", "type": "click", "element_id": "e1"}, "点击 登录按钮"),
    ({"id": "u1", "type": "click", "element_id": "e9"}, "点击 元素 e9"),
    ({"id": "u1", "type": "click", "inline_locator": {"type": "css", "value": "#submit"}},
     "点击 css:#submit"),
    ({"id": "u1", "type": "open", "input": "https://x/login"}, "打开 https://x/login"),
    ({"id": "u1", "type": "input", "element_id": "e1", "input": "admin"}, "输入 admin → 登录按钮"),
    ({"id": "u1", "type": "sleep", "input": "3000"}, "等待时间 3000 ms"),
    ({"id": "u1", "type": "assert_title", "input": "工作台"}, "断言标题 工作台"),
    ({"id": "u1", "type": "js", "input": "1+1"}, "执行JS 1+1"),
    ({"id": "u1", "type": "screenshot"}, "截图"),
    ({"id": "u1", "type": "dance"}, "dance"),
    # —— G05 ——
    ({"id": "u1", "type": "drag", "element_id": "e1", "target_element_id": "e1"},
     "拖拽 登录按钮 → 登录按钮"),
    ({"id": "u1", "type": "drag", "element_id": "e1"}, "拖拽 登录按钮 → （未指定目标）"),
    ({"id": "u1", "type": "upload", "element_id": "e1", "input": "C:/a.png"},
     "上传 C:/a.png → 登录按钮"),
    ({"id": "u1", "type": "download", "element_id": "e1", "save_var": "f"},
     "下载 登录按钮 → $f"),
    ({"id": "u1", "type": "switch_frame", "element_id": "e1"}, "切frame 登录按钮"),
    ({"id": "u1", "type": "switch_frame", "input": "top"}, "切frame 回主文档"),
    ({"id": "u1", "type": "switch_window"}, "切窗口 最后窗口"),
    ({"id": "u1", "type": "switch_window", "input": "last"}, "切窗口 last"),
    ({"id": "u1", "type": "if", "input": "$x == 1", "if_skip": 2}, "如果 $x == 1 跳过 2 条"),
    ({"id": "u1", "type": "loop", "input": "3", "loop_body": 2}, "循环 3 轮 × 2 条"),
    ({"id": "u1", "type": "rightclick", "element_id": "e1"}, "右键 登录按钮"),
    ({"id": "u1", "type": "dialog_dismiss"}, "关闭弹窗"),
]


def test_summarize_table() -> None:
    """与 web/src/ui/commands.test.ts 的 SUMMARY_CASES 逐字同串——两份实现的防漂锚点。"""
    names = {"e1": "登录按钮"}
    for cmd, expect in SUMMARY_CASES:
        assert summarize(cmd, names) == expect, cmd


def test_summarize_survives_garbage() -> None:
    for bad in [None, "abc", 42, [], {}, {"type": 3}]:
        assert isinstance(summarize(bad, {}), str)
