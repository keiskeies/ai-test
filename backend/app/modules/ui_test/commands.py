"""UI 命令协议与保存期校验（设计 §7.2）：纯函数、不开 DB 会话、不做 IO。

（D348 起本文件 import `models` 拿词表——只取常量，不碰 Base/会话，所以「无 IO」这条
仍然成立；此前它自己抄了一份 `ELEMENT_TYPES`，是词表的第二份真值。）

UI 用例的 steps 是**扁平命令数组**（不像 step_graph 有树与 key 层级），所以 issue 按
数组 `index` 定位，不需要 key+path。对外唯一契约：**任何输入都返回 issue 列表，绝不
抛异常** —— steps 是前端自由 JSON，畸形命令必须是 422 里的可读问题，不是 500。

`empty_steps` 是这批 code 里最重要的一个：空用例跑起来「零步全绿」是假绿，必须保存期
就拦（§13 纪律 1；R48 把场景里没人执行的 kind 拦在保存期，这里是同一口径）。

前端 web/src/ui/commands.ts 是同一套规则的第二份实现（画布要即时反馈，不能等 422）；
两份由 test_ui_commands.py 与 commands.test.ts 里**同一批用例表**钉住不漂，后端仍是
最终真相。summarize() 是前端 summary() 的后端孪生（供测试与 Pilot 展示）——刻意**不是**
「后端算好前端显示」，改文案不该发后端。
"""
from __future__ import annotations

import re
from typing import Any

from app.modules.ui_test.models import LOCATOR_TYPES

# 前 24 种逐字取自蓝图 §7.2 line 393 的枚举串（open|click|…|dialog_accept），顺序即
# 原文顺序，不发明、不改名、不重排。G05 波次（业主计划 3.3）在**尾部追加** 5 种：
# drag / rightclick / dialog_dismiss（补鼠标与弹窗原语）与 if / loop（流程控制）。
# 追加不重排：历史 steps JSON、行摘要、e2e 锚点都按老顺序引用，插入中间是全线震动。
COMMAND_TYPES: tuple[str, ...] = (
    "open", "click", "dblclick", "input", "clear", "select", "hover", "key", "scroll",
    "wait_element", "wait_text", "sleep", "assert_text", "assert_element", "assert_title",
    "get_text", "get_attr", "screenshot", "js",
    "upload", "download", "switch_frame", "switch_window", "dialog_accept",
    "drag", "rightclick", "dialog_dismiss", "if", "loop",
    # 2026-12：对齐 MeterSphere 常用指令/等待变体/扩展断言/提取/控制流，全部尾部追加
    # （前 29 种顺序一字不动：历史 steps JSON 与行摘要按老顺序引用）。
    "wait_for", "wait_url", "set_window_size", "extract",
    "assert_value", "assert_in_text", "assert_not_in_text", "assert_not_text",
    "assert_checked", "assert_not_checked", "assert_editable", "assert_not_editable",
    "else", "while", "foreach",
)
# R101 曾拦的 5 种（upload/download/switch_frame/switch_window/dialog_accept）在 G05
# 波次全部开放：执行核 execution/ui_core.py 给出真实实现（set_input_files /
# expect_download / content_frame / context.pages / dialog 事件），不再是「半做等于做假」。
# 空表保留而不删键：前端 commands.ts / CommandParams 按成员关系渲染 disabled 选项，
# 留一张空表是零破坏的向后兼容，「现在没有任何被拦的命令」本身是被
# test_blocked_1c_is_empty 钉住的可断言事实。
BLOCKED_1C: dict[str, str] = {}
# R100/D2：蓝图自相矛盾——§4.4 表列 5 种（ID/CSS/XPATH/TEXT/NAME），§6.3 写「定位器六
# 类型」。一期按**表**做 5 个（表是字段定义，更接近数据契约），第 6 个待业主点名（候选
# placeholder）。表里是大写枚举名，小写入库（与全站词表一致）。
# D348/B1：这里曾经自己抄了一遍字面量。词表唯一真值是 `models.LOCATOR_TYPES`（`schemas.py`
# 的入库 pattern 与 `execution/ui_core._selector` 的分支都从它长），`test_d348_locator_parity`
# 同时钉「不许再出现第二份声明」与「每个词都得有执行分支」。名字保留 ELEMENT_TYPES 是对外契约。
ELEMENT_TYPES: tuple[str, ...] = LOCATOR_TYPES

# 需要定位器的 16 种（24 种原语 − open/sleep/screenshot/js/assert_title/key/scroll 这 7 个
# 页面级命令，再 + G05 的 rightclick/drag/upload/download；drag 的定位器是**拖拽源**，
# 目标走 target_element_id/target_locator，见下）。open 有 URL 无元素；assert_title 断言的
# 是页面标题；key/scroll 可以页面级按键/滚轮，不需要元素。
# switch_frame 不在此列：它是否要定位器取决于 input 是不是 "top"（回主文档不需要），
# 这个条件分支写在 validate_commands 里，不塞进静态表——表是「恒需要」，它是「按需」。
LOCATOR_REQUIRED = frozenset({
    "click", "dblclick", "input", "clear", "select", "hover", "rightclick", "drag",
    "wait_element", "wait_text", "assert_text", "assert_element",
    "get_text", "get_attr", "upload", "download",
    # 2026-12 扩展断言/等待变体（都要作用在某个元素上）
    "wait_for", "assert_value", "assert_in_text", "assert_not_in_text", "assert_not_text",
    "assert_checked", "assert_not_checked", "assert_editable", "assert_not_editable",
})
# wait_for 的等待状态词表（对齐 MS wait_for_ele_* 六种口径；小写下划线入库）。
WAIT_STATES: tuple[str, ...] = ("visible", "exists", "hidden", "detached", "editable", "not_editable")
# extract 的提取类型词表（对齐 MS cmdExtractElement/cmdExtractWindow：元素信息 + 窗口信息）。
EXTRACT_TYPES: tuple[str, ...] = ("text", "value", "attr", "count", "url", "title", "window_count")
EXTRACT_LOCATOR_TYPES = frozenset({"text", "value", "attr", "count"})
# set_window_size 的输入格式：宽 x 高（正整数像素；x 不区分大小写）。
WINDOW_SIZE_RE = re.compile(r"^\s*(\d+)\s*[xX]\s*(\d+)\s*$")
# §7.2/T4 点名的「必须有值」6 种 + G05 的 2 种 + 2026-12 扩展断言/等待/控制流：
# input 字段为空 = 这一步没有对象可操作。
# loop/while/foreach 的 input 语义各由自己的分支校验（轮数/条件/数据源），不塞进
# missing_input 混成同一个 code；assert_value/文本类断言、set_window_size、wait_url、
# while/foreach 的 input 是必填串，进本表统一报 missing_input。
INPUT_REQUIRED = frozenset({"input", "key", "select", "js", "assert_text", "assert_title",
                            "upload", "if", "assert_value", "assert_in_text",
                            "assert_not_in_text", "assert_not_text", "set_window_size",
                            "wait_url", "while", "foreach"})

MAX_ID_LENGTH = 40  # 命令 id 会写进 run_step_result.step_key（R102），长度口径同场景 key 段
# 循环轮数上限 100 的设计依据：UI 层循环的对象是「同一页面上的重复操作」，量级上限就是
# 一页列表的行数（本页系统分页尺寸 20/50，留一倍余量）；超过 100 轮的诉求属于参数化
# 回放，归场景层。且每轮都要在**整案** MAX_RUNTIME_MS 预算内跑完，这里再设一道闸，
# 死循环写不进库里（执行核同样拒越界值，双闸同源常量）。
MAX_LOOP_COUNT = 100
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1," + str(MAX_ID_LENGTH) + r"}$")
_SAVE_VAR_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
Issue = dict[str, Any]

# §6.3 括号里的中文命令名（§11.4.12 行摘要用）；js/screenshot 的惯用叫法是「执行JS/截图」。
# 键顺序与 COMMAND_TYPES 逐一对应——前端 INSERTABLE_UI 由 Object.keys(LABELS) 生成，
# 这里的顺序就是命令面板的插入顺序。
_LABELS: dict[str, str] = {
    "open": "打开", "click": "点击", "dblclick": "双击", "input": "输入", "clear": "清除",
    "select": "选择", "hover": "悬停", "key": "按键", "scroll": "滚动",
    "wait_element": "等待元素", "wait_text": "等待文本", "sleep": "等待时间",
    "assert_text": "断言文本", "assert_element": "断言元素", "assert_title": "断言标题",
    "get_text": "获取文本", "get_attr": "获取属性", "screenshot": "截图", "js": "执行JS",
    "upload": "上传", "download": "下载", "switch_frame": "切frame",
    "switch_window": "切窗口", "dialog_accept": "处理弹窗",
    "drag": "拖拽", "rightclick": "右键", "dialog_dismiss": "关闭弹窗",
    "if": "如果", "loop": "循环",
    "wait_for": "等待状态", "wait_url": "等待地址", "set_window_size": "设置窗口大小",
    "extract": "数据提取",
    "assert_value": "断言值", "assert_in_text": "断言包含", "assert_not_in_text": "断言不包含",
    "assert_not_text": "断言文本不等", "assert_checked": "断言选中",
    "assert_not_checked": "断言未选中", "assert_editable": "断言可编辑",
    "assert_not_editable": "断言不可编辑",
    "else": "否则", "while": "当循环", "foreach": "遍历",
}

# 指令面板 7 分类，分类名逐字取自业主对齐计划 line 133 的括号原文：
# 「浏览器操作、弹窗操作、元素操作、鼠标操作、输入操作、流程控制、UI 列表导入」。
# 归属口径：按**动作作用在什么上**分——页面级归浏览器操作，原生弹窗归弹窗操作，
# 断言/读取/文件类要定位元素的归元素操作，鼠标手势归鼠标操作，键盘/表单归输入操作。
# upload/download 放「元素操作」：两者都必须指向一个元素（文件 input / 触发下载的元素），
# 文件只是它们的参数，不是作用对象。
# 「UI 列表导入」一期是**空组**：它的实体是元素库/场景视图的「从列表导入元素」入口
# （D1 的面），不是一种 step 命令。保留空条目是诚实的「分类存在、暂无命令」，
# 而不是让第七分类静默蒸发——分类数与计划对不上时读代码的人无从知道是漏了还是裁了。
COMMAND_CATEGORIES: tuple[dict[str, Any], ...] = (
    {"key": "browser", "label": "浏览器操作",
     "types": ("open", "sleep", "js", "screenshot", "switch_frame", "switch_window",
               "set_window_size", "wait_url")},
    {"key": "dialog", "label": "弹窗操作",
     "types": ("dialog_accept", "dialog_dismiss")},
    {"key": "element", "label": "元素操作",
     "types": ("wait_element", "wait_text", "wait_for", "assert_element", "assert_text",
               "assert_title", "assert_value", "assert_in_text", "assert_not_in_text",
               "assert_not_text", "assert_checked", "assert_not_checked", "assert_editable",
               "assert_not_editable", "extract", "get_text", "get_attr", "upload", "download")},
    {"key": "mouse", "label": "鼠标操作",
     "types": ("click", "dblclick", "rightclick", "hover", "scroll", "drag")},
    {"key": "input", "label": "输入操作",
     "types": ("input", "clear", "select", "key")},
    {"key": "flow", "label": "流程控制", "types": ("if", "else", "loop", "while", "foreach")},
    {"key": "list_import", "label": "UI 列表导入", "types": ()},
)

# —— 流程控制：确定作用域与失败语义（计划 G05 点名「必须有确定答案」，不许含糊）——
#
# 作用域（扁平数组上的**区间**，无嵌套）：
#   if   input=条件表达式；扩展字段 if_skip=N（int≥1）。条件成立 → 其后 N 条按普通命令
#        执行；不成立 → 那 N 条逐条落 **skip 行**（R102「一条命令一行」不变量：不执行
#        也要有行可查，缺行和 skipped 是两回事），执行从分支之后继续。
#   loop input=轮数（1..MAX_LOOP_COUNT）；扩展字段 loop_body=N（int≥1）。其后 N 条构成
#        **循环体**，每轮顺序执行一遍；循环体里的命令仍只有一行 run_step_result
#        （step_key=命令 id），状态是**最后一轮**的结果，message 带「第 x/y 轮」注记。
#        这是 R102 行模型下的确定口径：轮级明细要另开行形状，那得动表结构（本波禁止）。
#   if/loop 出现在另一条 if/loop 的作用域区间内 = nested_control，保存期就拒。一期不做
#   嵌套：嵌套循环的轮数在「一条命令一行」里无法如实记账，宁可拒也不记糊。
#
# 失败语义（确定答案，两问都答死）：
#   ① 循环体内命令失败 = **中断整个循环**，随后按 fail_fast 停整案。理由：UI 步骤作用在
#      同一个页面状态上，一步失败说明页面已不在预期状态，继续循环只会让后面每一轮把同一
#      个错误再报 N 遍——「继续」买到的不是信息是噪音，红淹明细。
#   ② 失败的那条命令 optional=true 时照常豁免：只记录不中断（中断豁免的作用域是**这一条
#      命令**，不是「这一轮」更不是「整个循环」），与循环外的 optional 语义逐字相同。
#   if 分支内的失败与普通命令完全一致（fail_fast 停案，optional 豁免），不给分支另设规则。
#
# 条件表达式：input 先走全站同一套 `${var}` 渲染（shared/vars.render，执行核逐条渲染），
# 渲染后的字面串再做极简比较：`A == B` / `A != B`（两侧去引号，能转 float 就按数比），
# 无比较符时按 truthy（空串/0/false/none/null 之外算真）。求值器住在执行核，契约 4 禁止
# execution import 领域模块，共享不了 parser——保存期只查非空，解析错误留给执行期 error 行，
# 这里不许再造第二个 parser（两份文法必然漂移）。

# missing_input 的人话尾巴（保存期 issue 的 message 后缀）。
_MISSING_INPUT_WHY: dict[str, str] = {
    "input": "要知道往元素里填什么",
    "key": "要知道按哪个键（如 Enter）",
    "select": "要选哪个选项值",
    "js": "要执行什么脚本",
    "assert_text": "要断言什么文本",
    "assert_title": "要断言什么标题",
    "upload": "要知道上传哪个文件（执行机本地路径；远程 worker 模式下文件必须在 worker 机器上存在）",
    "if": "要有条件表达式（如 ${count} == 3；不成立时跳过其后 if_skip 条命令）",
    "assert_value": "要断言元素值等于什么",
    "assert_in_text": "要断言元素文本包含什么",
    "assert_not_in_text": "要断言元素文本不包含什么",
    "assert_not_text": "要断言元素文本不等于什么",
    "set_window_size": "要知道窗口大小，格式 宽x高（像素），如 1280x720",
    "wait_url": "要知道等待 URL 包含的子串",
    "while": "要有循环条件表达式（成立时重复执行其后 loop_body 条）",
    "foreach": "要有数据源表达式（变量/JSON 数组/逗号分隔串），每项赋给 save_var 指定变量",
}


def _is_int(x: Any) -> bool:
    return isinstance(x, int) and not isinstance(x, bool)


def _text(x: Any) -> bool:
    return isinstance(x, str) and x.strip() != ""


def _has_locator(step: dict) -> bool:
    return step.get("element_id") is not None or step.get("inline_locator") is not None


def _to_top(x: Any) -> bool:
    """switch_frame 的回主文档开关：input 为 "top"（忽略大小写与首尾空白）。"""
    return isinstance(x, str) and x.strip().lower() == "top"


def _locator_problem(loc: Any, field: str = "inline_locator") -> str | None:
    """{type∈ELEMENT_TYPES, value 非空串} 的对象校验（§7.2 就地定位）。

    `field` 只改 message 里的字段名：drag 的目标用 target_locator，形状与
    inline_locator 逐字相同，校验逻辑必须同源——两处各写一份迟早漂成两种方言。
    """
    if not isinstance(loc, dict):
        return field + " 必须是 {type, value} 对象，实际是 " + type(loc).__name__
    t = loc.get("type")
    if t not in ELEMENT_TYPES:
        return (field + ".type " + repr(t or "(未填)") + " 不是定位器类型；支持（§4.4 表 + "
                "MS 11 种，词表唯一真值 models.LOCATOR_TYPES）：" + " / ".join(ELEMENT_TYPES))
    if not _text(loc.get("value")):
        return field + ".value 不能为空：定位器类型后面得真的写出表达式"
    if t == "index":
        raw = loc.get("value")
        if not (isinstance(raw, str) and raw.strip().isdigit() and int(raw.strip()) >= 1):
            return field + ".value 为 index 类型时必须是正整数（1 起，文档顺序第 N 个元素）：实际是 " + repr(raw)
    return None


def _loop_count(x: Any) -> int | None:
    """循环轮数：接受 int 或纯数字串（JSON 数字输入框给的就是字符串），范围 1..MAX_LOOP_COUNT。

    返回 None = 非法（缺失、非数字、0、负数、越界、布尔）。bool 单独排除：True 是 int 的
    子类，不排的话 `input: true` 会静默变成「循环 1 轮」。
    """
    if isinstance(x, bool):
        return None
    if _is_int(x):
        n: int = x
    elif isinstance(x, str) and x.strip().isdigit():
        n = int(x.strip())
    else:
        return None
    return n if 1 <= n <= MAX_LOOP_COUNT else None


_CONTROL_TYPES: tuple[str, ...] = ("if", "else", "loop", "while", "foreach")
# 控制命令 → 作用域长度字段名。else 的 else_skip 是它的「否则分支」体长度。
_CONTROL_FIELD: dict[str, str] = {
    "if": "if_skip", "else": "else_skip", "loop": "loop_body",
    "while": "loop_body", "foreach": "loop_body",
}


def _control_span(step: dict) -> int | None:
    """控制命令的作用域长度（区间 = 该命令之后的 N 条）；非控制命令或数值非法返回 None。

    数值非法时保存路径已在该条上报过对应的 bad_*，嵌套扫描就不再做区间判定——
    用坏值扫出来的 nested_control 是在给同一条命令报第二个互相矛盾的错。
    """
    t = step.get("type")
    field = _CONTROL_FIELD.get(t if isinstance(t, str) else "")
    if field is None:
        return None
    k = step.get(field)
    return k if _is_int(k) and k >= 1 else None


def _element_ref(step: dict, element_names: dict[str, str]) -> str:
    """行摘要里的元素段：元素名优先，查不到退回 id 原文，就地定位显示 type:value。"""
    eid = step.get("element_id")
    if isinstance(eid, str) and eid != "":
        if isinstance(element_names, dict):
            name = element_names.get(eid)
            if isinstance(name, str) and name != "":
                return name
        return "元素 " + eid
    loc = step.get("inline_locator")
    if isinstance(loc, dict):
        # 先各绑一个局部名再判类型：`x.get(k) if isinstance(x.get(k), str)` 让 mypy
        # 在两个不同的调用之间丢失窄化（它不假设两次 get 返回同一个值），于是
        # `t + ":" + v` 报「None 不能相加」。绑定后判定与使用读的是同一个对象。
        raw_t = loc.get("type")
        raw_v = loc.get("value")
        t = raw_t if isinstance(raw_t, str) else "?"
        v = raw_v if isinstance(raw_v, str) else "?"
        return t + ":" + v
    return ""


def _target_ref(step: dict, element_names: dict[str, str]) -> str:
    """drag 目标段：target_element_id/target_locator，形状与主定位器同源（_locator 一套）。"""
    eid = step.get("target_element_id")
    if isinstance(eid, str) and eid != "":
        if isinstance(element_names, dict):
            name = element_names.get(eid)
            if isinstance(name, str) and name != "":
                return name
        return "元素 " + eid
    return _element_ref({"inline_locator": step.get("target_locator")}, element_names) \
        if isinstance(step.get("target_locator"), dict) else ""


def _short(x: Any, limit: int = 60) -> str:
    return x if isinstance(x, str) and len(x) <= limit else (repr(x) if isinstance(x, str) else str(x))


def summarize(step: Any, element_names: dict[str, str]) -> str:
    """§11.4.12 每行「命令名 + 关键参数摘要」。对任何输入都返回字符串，绝不抛。

    这是前端 summary() 的后端孪生（测试与 Pilot 展示用）；界面显示的是前端那份。
    """
    if not isinstance(step, dict):
        return "命令（" + type(step).__name__ + "）"
    t = step.get("type")
    if not isinstance(t, str) or t == "":
        return "命令（未填类型）"
    label = _LABELS.get(t, t)
    if t in LOCATOR_REQUIRED and not _has_locator(step):
        return label + " （未指定元素）"
    obj = _element_ref(step, element_names)
    if t == "input":
        return label + " " + _short(step.get("input")) + (" → " + obj if obj else "")
    if t == "sleep":
        val = step.get("input")
        return label + (" " + _short(val) + " ms" if val is not None else " （未填）")
    if t in ("open", "assert_title", "assert_text", "wait_text", "key", "js", "select"):
        val = step.get("input")
        return label + (" " + _short(val) if val is not None else " （未填）")
    if t == "wait_element":
        return label + " " + (obj or "（未指定元素）")
    if t in ("get_text", "get_attr"):
        head = label + " " + (obj or "（未指定元素）")
        sv = step.get("save_var")
        return head + (" → $" + sv if isinstance(sv, str) and sv != "" else "")
    if t == "scroll":
        return label + (" " + _short(step.get("input")) if _text(step.get("input")) else "")
    # —— G05 新增/解锁 ——
    if t == "drag":
        return label + " " + (obj or "（未指定源）") + " → " + (_target_ref(step, element_names) or "（未指定目标）")
    if t == "upload":
        return label + " " + _short(step.get("input")) + (" → " + obj if obj else "")
    if t == "download":
        sv = step.get("save_var")
        return label + " " + (obj or "（未指定元素）") \
            + (" → $" + sv if isinstance(sv, str) and sv != "" else "")
    if t == "switch_frame":
        if _to_top(step.get("input")):
            return label + " 回主文档"
        return label + " " + (obj or "（未指定元素）")
    if t == "switch_window":
        return label + (" " + _short(step.get("input")) if _text(step.get("input")) else " 最后窗口")
    if t == "if":
        head = label + " " + _short(step.get("input"))
        k = step.get("if_skip")
        return head + (" 跳过 " + str(k) + " 条" if _is_int(k) else "")
    if t == "loop":
        k = step.get("loop_body")
        return label + " " + _short(step.get("input")) + " 轮" + (" × " + str(k) + " 条" if _is_int(k) else "")
    # —— 2026-12 对齐 MS：等待变体/扩展断言/提取/控制流 ——
    if t == "wait_for":
        st = step.get("wait_state")
        return label + " " + (obj or "（未指定元素）") \
            + ("（" + str(st) + "）" if isinstance(st, str) and st != "" else "（未指定状态）")
    if t in ("wait_url", "set_window_size"):
        val = step.get("input")
        return label + (" " + _short(val) if val is not None else " （未填）")
    if t == "extract":
        et = step.get("extract_type")
        sv = step.get("save_var")
        head = label + " " + (str(et) if isinstance(et, str) and et != "" else "（未选类型）")
        if et in EXTRACT_LOCATOR_TYPES and obj:
            head += " ← " + obj
        return head + (" → $" + sv if isinstance(sv, str) and sv != "" else "")
    if t in ("assert_value", "assert_in_text", "assert_not_in_text", "assert_not_text"):
        val = step.get("input")
        return label + (" " + _short(val) if val is not None else " （未填）")
    if t == "else":
        k = step.get("else_skip")
        return label + ("跳过 " + str(k) + " 条" if _is_int(k) else "")
    if t == "while":
        k = step.get("loop_body")
        return label + " " + _short(step.get("input")) + " 成立时循环" \
            + (" × " + str(k) + " 条" if _is_int(k) else "")
    if t == "foreach":
        k = step.get("loop_body")
        sv = step.get("save_var")
        return label + " " + _short(step.get("input")) \
            + (" → $" + sv if isinstance(sv, str) and sv != "" else "") \
            + (" × " + str(k) + " 条" if _is_int(k) else "")
    return label + (" " + obj if obj else "")


def validate_commands(steps: object) -> list[Issue]:
    """保存期校验：返回 issue 列表（空 = 可保存）。对任何输入都不抛异常、不改入参。"""
    issues: list[Issue] = []

    def issue(index: int, code: str, message: str) -> None:
        issues.append({"index": index, "code": code, "message": message})

    if not isinstance(steps, list):
        issue(-1, "bad_step",
              "UI 命令序列必须是 JSON 数组（§7.2 steps），实际是 " + type(steps).__name__)
        return issues
    if not steps:
        issue(-1, "empty_steps",
              "命令序列不能为空：空用例跑起来「零步全绿」是假绿，保存期就拦（§7.2/§13 纪律 1）")
        return issues

    seen: set[str] = set()
    dicts: list[tuple[int, dict]] = []  # 合法 dict 行，供 save 尾部做一次控制流区间扫描
    for i, step in enumerate(steps):
        if not isinstance(step, dict):
            issue(i, "bad_step", "命令必须是 JSON 对象（§7.2），实际是 " + type(step).__name__)
            continue

        sid = step.get("id")
        # 判定内联而不是存进 id_ok：中间变量会让 isinstance 的窄化失效，下面
        # seen.add(sid) 就还是 Any|None（R102 的行键必须是 str）。
        if not (isinstance(sid, str) and _ID_RE.fullmatch(sid)):
            issue(i, "bad_id",
                  "命令 id " + repr(sid if isinstance(sid, str) or sid is None else str(sid))
                  + " 不合法：只允许字母数字下划线短横线，长 1-" + str(MAX_ID_LENGTH)
                  + "（id 会写进 run_step_result.step_key，R102）")
        elif sid in seen:
            issue(i, "dup_id", "命令 id " + repr(sid) + " 重复；同一用例内必须唯一"
                  + "（步骤明细以 id 为行键，R102）")
        else:
            seen.add(sid)

        t = step.get("type")
        if t not in COMMAND_TYPES:
            issue(i, "unknown_type", "未知命令类型 " + repr(t if isinstance(t, str) or t is None
                  else str(t)) + "；命令全集共 " + str(len(COMMAND_TYPES)) + " 种："
                  + "|".join(COMMAND_TYPES))
            continue
        if t in BLOCKED_1C:
            issue(i, "command_not_available",
                  t + " 命令要到 " + BLOCKED_1C[t] + " 批次才开放（R101：文件选择/下载监听/"
                  "frame 与窗口句柄/原生弹窗各需独立机制，半做等于做假），现在保存会被拒绝")
            continue

        dicts.append((i, step))

        if t in LOCATOR_REQUIRED:
            eid = step.get("element_id")
            loc = step.get("inline_locator")
            if eid is not None and loc is not None:
                issue(i, "both_locators",
                      "element_id 与 inline_locator 二选一（§7.2 line 393）：两个都给了，"
                      "运行时不知道听谁的")
            elif eid is None and loc is None:
                issue(i, "missing_element_ref", t + " 需要定位目标：选一个元素库元素，"
                      "或用 inline_locator 就地定位")
            elif eid is None:
                prob = _locator_problem(loc)
                if prob is not None:
                    issue(i, "bad_locator", prob)

        # drag 的第二定位器（拖拽目标）：与主定位器同样的二选一 + 形状校验，同源函数。
        if t == "drag":
            teid = step.get("target_element_id")
            tloc = step.get("target_locator")
            if teid is not None and tloc is not None:
                issue(i, "both_locators",
                      "target_element_id 与 target_locator 二选一（拖拽目标与主定位器同规矩）："
                      "两个都给了，运行时不知道听谁的")
            elif teid is None and tloc is None:
                issue(i, "missing_element_ref", "drag 需要拖拽目标：选一个元素库元素，"
                      "或用 target_locator 就地定位（源用 element_id/inline_locator，"
                      "目标用 target_element_id/target_locator）")
            elif teid is None:
                prob = _locator_problem(tloc, "target_locator")
                if prob is not None:
                    issue(i, "bad_locator", prob)

        # switch_frame 的条件定位器：input="top" 回主文档（不需要定位器），否则必须给。
        if t == "switch_frame" and not _to_top(step.get("input")):
            if not _has_locator(step):
                issue(i, "missing_element_ref", "switch_frame 需要定位要进入的 iframe 元素"
                      "（选元素库元素或 inline_locator 就地定位）；想回主文档把 input 填 top")

        # wait_for：等待状态词表 + 定位器（定位器走上面的 LOCATOR_REQUIRED 分支）。
        if t == "wait_for":
            ws = step.get("wait_state")
            if ws not in WAIT_STATES:
                issue(i, "bad_wait_state", "wait_for 必须有 wait_state（等待状态）："
                      + " / ".join(WAIT_STATES) + "；实际是 " + repr(ws))

        # extract：提取类型词表；元素类提取要定位器（二选一），属性类要属性名，
        # 结果必须存进变量（save_var 必填，否则提取结果无处可去 = 假命令）。
        if t == "extract":
            et = step.get("extract_type")
            if et not in EXTRACT_TYPES:
                issue(i, "bad_extract_type", "extract 必须有 extract_type（提取类型）："
                      + " / ".join(EXTRACT_TYPES) + "；实际是 " + repr(et))
            elif et in EXTRACT_LOCATOR_TYPES:
                eid = step.get("element_id")
                loc = step.get("inline_locator")
                if eid is not None and loc is not None:
                    issue(i, "both_locators", "element_id 与 inline_locator 二选一（extract 同规矩）："
                          "两个都给了，运行时不知道听谁的")
                elif eid is None and loc is None:
                    issue(i, "missing_element_ref", "extract 的 extract_type=" + str(et)
                          + " 需要定位目标：选一个元素库元素，或用 inline_locator 就地定位")
                elif eid is None:
                    prob = _locator_problem(loc)
                    if prob is not None:
                        issue(i, "bad_locator", prob)
                if et == "attr" and not _text(step.get("input")):
                    issue(i, "missing_input", "extract 的 extract_type=attr 必须在 input 填属性名")
            sv_extract = step.get("save_var")
            if not _text(sv_extract):
                issue(i, "missing_save_var", "extract 必须有 save_var：提取结果要存进的变量名"
                      "（后续命令用 ${变量名} 引用）")
            elif not (isinstance(sv_extract, str) and bool(_SAVE_VAR_RE.fullmatch(sv_extract))):
                issue(i, "bad_save_var", "save_var " + repr(sv_extract) + " 不是合法变量名")

        # set_window_size：宽 x 高（正整数像素）。
        if t == "set_window_size" and _text(step.get("input")):
            raw_sz = step.get("input")
            m_sz = WINDOW_SIZE_RE.match(raw_sz) if isinstance(raw_sz, str) else None
            if m_sz is None or int(m_sz.group(1)) <= 0 or int(m_sz.group(2)) <= 0:
                issue(i, "bad_window_size", "set_window_size 的 input 必须是 宽x高（正整数像素，"
                      "如 1280x720），实际是 " + repr(raw_sz))

        tm = step.get("timeout_ms")
        if tm is not None and not (_is_int(tm) and tm > 0):
            issue(i, "bad_timeout", "timeout_ms 给了就必须是正整数毫秒（§7.2 示例 10000），"
                  "实际是 " + repr(tm))

        sv = step.get("save_var")
        if sv is not None and not (isinstance(sv, str) and bool(_SAVE_VAR_RE.fullmatch(sv))):
            issue(i, "bad_save_var", "save_var " + repr(sv) + " 不是合法变量名：只能是字母/数字/"
                  "下划线，且不能以数字开头（get_text/get_attr/js/download 的结果要存进变量）")

        # switch_window 可选指定窗口（0 起整数或 last）；不填=最后打开的窗口。
        if t == "switch_window":
            w = step.get("input")
            if w is not None and not (w == "last" or (_is_int(w) and w >= 0)):
                issue(i, "bad_switch_window", "switch_window 的 input 给窗口序号（0 起整数）"
                      "或 last（最后打开的窗口）；留空同 last。实际是 " + repr(w))

        if t == "if":
            # 空 input 由下面 INPUT_REQUIRED 的 missing_input 统一报（if 在其表内，
            # 尾巴文案同源 _MISSING_INPUT_WHY["if"]）——这里只报分支长度，一处一个 code。
            k = step.get("if_skip")
            if not (_is_int(k) and k >= 1):
                issue(i, "bad_if_skip", "if 必须有 if_skip（正整数）：条件不成立时跳过其后 "
                      "if_skip 条命令——这是扁平数组上的分支长度，N 条之后恢复执行。实际是 "
                      + repr(k))
        elif t == "loop":
            if _loop_count(step.get("input")) is None:
                issue(i, "bad_loop_count", "loop 的 input 是轮数：1-" + str(MAX_LOOP_COUNT)
                      + " 的整数（数字或纯数字串）。上限是防死循环写进库（每轮还要在整案"
                      "时限预算内跑完），大批量回放属于参数化场景，不归 UI 循环。实际是 "
                      + repr(step.get("input")))
            k = step.get("loop_body")
            if not (_is_int(k) and k >= 1):
                issue(i, "bad_loop_body", "loop 必须有 loop_body（正整数）：其后 loop_body "
                      "条命令构成循环体，每轮顺序执行一遍。循环体内命令失败 = 中断整个循环"
                      "并按 fail_fast 停案（该条 optional=true 可豁免）。实际是 " + repr(k))
        elif t == "else":
            k = step.get("else_skip")
            if not (_is_int(k) and k >= 1):
                issue(i, "bad_else_skip", "else 必须有 else_skip（正整数）：否则分支的 "
                      "else_skip 条命令构成 else 体。实际是 " + repr(k))
        elif t in ("while", "foreach"):
            k = step.get("loop_body")
            if not (_is_int(k) and k >= 1):
                issue(i, "bad_loop_body", t + " 必须有 loop_body（正整数）：其后 loop_body "
                      "条命令构成循环体，每轮顺序执行一遍。实际是 " + repr(k))
            if t == "foreach":
                iv = step.get("save_var")
                if not _text(iv):
                    issue(i, "missing_save_var", "foreach 必须有 save_var：当前项要存进的变量名"
                          "（循环体内用 ${变量名} 引用当前项）")
                elif not (isinstance(iv, str) and bool(_SAVE_VAR_RE.fullmatch(iv))):
                    issue(i, "bad_save_var", "foreach 的 save_var " + repr(iv)
                          + " 不是合法变量名：只能是字母/数字/下划线，且不能以数字开头")

        if t in INPUT_REQUIRED and not _text(step.get("input")):
            issue(i, "missing_input", t + " 必须有 input：" + _MISSING_INPUT_WHY[t])

    _validate_control_spans(steps, dicts, issue)
    return issues


def _validate_control_spans(steps: list, dicts: list[tuple[int, dict]],
                            issue) -> None:
    """控制命令作用域区间的整体校验：区间不越界、命令不被两条控制流同时罩住、不嵌套、
    else 必须紧跟在某个 if 的作用域之后（否则分支没有归属）。

    放在逐条校验之后：单条命令的 if_skip/loop_body/else_skip 缺失已在逐条报过，这里只吃
    **数值合法**的区间，坏值不再二次发明矛盾 issue。
    """
    total = len(steps)
    by_index = {i: s for i, s in dicts}
    covered: dict[int, tuple[int, str]] = {}  # 被罩住的下标 → (控制命令下标, 类型)
    for i, step in dicts:
        t = step.get("type")
        if t not in _CONTROL_TYPES:
            continue
        n = _control_span(step)
        if n is None:
            continue  # 长度非法：逐条路径已报 bad_if_skip / bad_loop_body / bad_else_skip
        if t == "else":
            # else 必须紧贴某个 if 分支末尾（if 下标 + 1 + if_skip == else 下标）：
            # 否则分支挂在最近的 if 上；没有这个几何关系就是没主的分支（错误顺序无法执行）。
            attached = any(
                isinstance(o, dict) and o.get("type") == "if"
                and isinstance(o.get("if_skip"), int) and not isinstance(o.get("if_skip"), bool)
                and o.get("if_skip") >= 1 and j + 1 + o.get("if_skip") == i
                for j, o in by_index.items()
            )
            if not attached:
                issue(i, "orphan_else",
                      "else 必须紧跟在某个 if 的作用域之后（if 下标 + 1 + if_skip == else 下标）："
                      "没有归属 if 的否则分支执行顺序无法确定")
        if i + n >= total:
            word = _CONTROL_FIELD[t]
            issue(i, "control_scope_overflow",
                  (t + " 的作用域越过用例末尾：" + word + "=" + str(n) + " 要罩住第 "
                   + str(i + 1) + " 到 " + str(i + n) + " 条，但全用例只有 " + str(total)
                   + " 条命令（下标从 0 起，本条命令在 " + str(i) + " 位）"))
            continue
        for j in range(i + 1, i + 1 + n):
            owner = covered.get(j)
            if owner is not None:
                issue(i, "control_scope_overlap",
                      "第 " + str(j) + " 条命令同时落在 " + str(owner[0]) + " 位 " + owner[1]
                      + " 和本条 " + t + " 的作用域里：扁平数组上的分支/循环体不许交叉，"
                        "执行顺序无法确定（要并行就拆成两条用例）")
                break
            covered[j] = (i, t)
            target = steps[j]
            if isinstance(target, dict) and target.get("type") in _CONTROL_TYPES:
                issue(i, "nested_control",
                      "第 " + str(j) + " 条是 " + str(target.get("type"))
                      + "，落在了本条 " + t + " 的作用域内：流程控制不嵌套（if/else/loop/"
                        "while/foreach 之间互不嵌套）。"
                        "理由：「一条命令一行 run_step_result」的记账模型下，嵌套循环的"
                        "轮数无法如实落账（内层每轮都会覆盖外层的行状态），宁可拒也不记糊")
