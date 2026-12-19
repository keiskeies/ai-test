"""UI 执行核（§6.3/§8.1，计划 T7 + G05/3.3）：Playwright 驱动，纯引擎无 DB，异常归一不抛。

与 1A 的 `core.py:run_api` 同层同风格：关键字参数 + 结构化结果，浏览器/网络一切异常
吸收成 `ok=False` / 命令行 `error`，绝不抛穿给引擎。驱动器**不认识资产**——元素由调用方
解析成 `{element_id: {name, locator_type, locator}}` 传进来（R94 分层的实质：资产住在
`ui_test`，驱动住在 `execution`，独立调试与场景步骤共用这一份代码，不可能跑出两种结论）。

G05（计划 3.3）把 R101 欠的账全部还清：upload/download/switch_frame/switch_window/
dialog_accept 五种 + drag/rightclick/dialog_dismiss 三种新原语 + if/loop 流程控制。
执行核覆盖**命令全集**：`ui_test/commands.py` 的 `COMMAND_TYPES` 有几种，这里就实现几种
（tests/test_ui_core.py 的契约回归把两边集合钉成相等——同源靠测试而不是 import）。

三条铁律，都被 tests/test_ui_core.py 钉着：
- **契约 4**：模块级零 `app.modules.*` import；`playwright` 在 `run_ui` 体内延迟 import
  （R95——「后端没装浏览器」绝不能表现为「整个后端起不来」）。命令词表/流程控制文法
  同样是**第二实现**，不许 import 领域模块共享 parser——两份文法由同一批测试期望锁死。
- **async API only**（R96）：sync API 在 `asyncio.run` 内直接抛异常（前置取证 1 实测），
  而 worker 的真实形态就是 `asyncio.run` 包一层协程。
- **fail ≠ error**：断言跑成了但结论不成立 = fail（橙）；这一步没能执行完（缺元素、超时、
  浏览器死了）= error（红）。两色在报告页是不同处置动作，串色等于伪造结论。

if/loop 的作用域与失败语义（与 ui_test/commands.py 注释块逐字同源，两实现不许漂）：
- if：input=条件（先走 ${var} 渲染，再 `==`/`!=` 比较或 truthy）；if_skip=N。成立 → 其后
  N 条按普通命令执行；不成立 → N 条逐条落 **skip 行**（R102 一条命令一行：不执行也有行，
  缺行和 skipped 是两回事），执行从分支之后继续。
- loop：input=轮数 1..100；loop_body=N。其后 N 条为循环体，每轮顺序执行；体内每条命令
  仍只有一行（step_key=命令 id），状态 = **最后一轮**结果，message 注记「第 r/R 轮」。
- **循环体内失败 = 中断整个循环**，随后按 fail_fast 停整案（该条 optional=true 只豁免
  它自己这一条命令，循环照常跑完剩余轮）。答案没有第二种：UI 步骤作用在同一页面状态上，
  一步失败说明页面已不在预期状态，继续循环只会把同一个错误再报 N 遍——红淹明细。
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import time
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from app.shared.vars import MissingVar, render

# sleep 的取消检查粒度：与 handlers.py 的 SLEEP_SLICE_MS 同值同意——500ms 兼顾
# 「点停止立刻生效」与「别把取消查询打爆」。
SLEEP_SLICE_MS = 500
# D5：每案制品硬上限。save_artifact 没有大小闸（前置取证 5），全命令截图会把制品
# 目录撑爆——裁掉的不截，但必须在 message 里说出口，静默不截是假绿。
MAX_SHOTS_PER_CASE = 2
MAX_DOM_PER_CASE = 1
# 下载制品的条数闸：下载字节直接进制品（save_artifact 没有大小闸，前置取证 5），而循环体
# 里可以放 download——100 轮循环 × 1 下载就是 100 个 blob 进库。条数与 D5 截图同思路：
# 每案硬上限，裁掉的走 overflow 在 message 里说出口，静默不存是假绿。
MAX_DOWNLOADS_PER_CASE = 2
# 单文件下载制品的字节上限：5 MiB——量级取「一屏截图的百倍、一次会话制品的零头」，
# 超了照常报文件名（save_var 仍存），只是不把内容归档；同样进 overflow 记账。
MAX_DOWNLOAD_BYTES = 5 * 1024 * 1024
# 循环轮数上限：与 ui_test/commands.MAX_LOOP_COUNT 同值（契约 4 禁止 import 领域模块，
# 词表常量本地重述、由 tests/test_ui_core.py 的同源断言钉住）。
MAX_LOOP_COUNT = 100
# 执行核支持的命令全集 = ui_test/commands.COMMAND_TYPES 全集（G05 后无缺口）。
# 故意本地硬编码而不是 import：契约 4 禁止 execution 认识领域模块；两边集合相等由
# test_ui_core 的词表契约回归共同钉住，与 BLOCKED 名单下线后的 T21 口径一致。
_SUPPORTED = frozenset({
    "open", "click", "dblclick", "input", "clear", "select", "hover", "key", "scroll",
    "wait_element", "wait_text", "sleep", "assert_text", "assert_element", "assert_title",
    "get_text", "get_attr", "screenshot", "js",
    "upload", "download", "switch_frame", "switch_window", "dialog_accept", "dialog_dismiss",
    "drag", "rightclick", "if", "loop",
    # 2026-12 对齐 MS：等待变体/扩展断言/提取/窗口大小/等待 URL/else/while/foreach
    "wait_for", "wait_url", "set_window_size", "extract",
    "assert_value", "assert_in_text", "assert_not_in_text", "assert_not_text",
    "assert_checked", "assert_not_checked", "assert_editable", "assert_not_editable",
    "else", "while", "foreach",
})
_ASSERT_TYPES = frozenset({
    "assert_text", "assert_element", "assert_title",
    "assert_value", "assert_in_text", "assert_not_in_text", "assert_not_text",
    "assert_checked", "assert_not_checked", "assert_editable", "assert_not_editable",
})
_CONTROL_TYPES = frozenset({"if", "else", "loop", "while", "foreach"})
_CONTROL_FIELD = {"if": "if_skip", "else": "else_skip", "loop": "loop_body",
                  "while": "loop_body", "foreach": "loop_body"}
_WAIT_STATES = ("visible", "exists", "hidden", "detached", "editable", "not_editable")
_WAIT_STATE_PW = {"visible": "visible", "exists": "attached", "hidden": "hidden",
                  "detached": "detached"}
_EXTRACT_TYPES = ("text", "value", "attr", "count", "url", "title", "window_count")
_WINDOW_SIZE_RE = re.compile(r"^\s*(\d+)\s*[xX]\s*(\d+)\s*$")
# 条件表达式：`A == B` / `A != B`，两侧渲染后去引号；无比较符走 truthy。
_COND_RE = re.compile(r"^(.*?)\s*(==|!=)\s*(.*)$", re.DOTALL)
_FALSY = ("", "0", "false", "none", "null")


@dataclass
class UiResult:
    """整案结论。ok=跑没跑起来（浏览器起得来），passed=断言全过——两层不能互推。"""

    ok: bool
    passed: bool
    commands: list[dict] = field(default_factory=list)   # {id,type,status,message,elapsed_ms,assertions,detail}
    vars: dict[str, str] = field(default_factory=dict)
    error: str | None = None
    artifacts: list[dict] = field(default_factory=list)  # [{kind:"SCREENSHOT"|"DOM"|"DOWNLOAD", blob, step_id, reason}]


def _stringify(value: Any) -> str:
    """进 vars 的值一律 str（1B T6 口径）；dict/list 用 ensure_ascii=False 保中文（勘误⑥）。"""
    if isinstance(value, str):
        return value
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    return str(value)


def _short(text: str, limit: int = 200) -> str:
    return text if len(text) <= limit else text[:limit] + "…(截断)"


def _esc(v: str) -> str:
    """引号串转义（link_text/label/value 等用引号包住值的定位器）。"""
    return v.replace("\\", "\\\\").replace('"', '\\"')


def _selector(loc: Mapping) -> str:
    """locator_type → Playwright selector（词表唯一真值 models.LOCATOR_TYPES，12 种）。

    前 5 种（id/css/xpath/name/text）是 R100 一期映射，语义不变；其余 7 种对齐 MS 的
    11 种定位类型：class_name/tag_name/link_text/partial_link_text/label/value/index。
    index 是文档顺序第 N 个元素（1 起，校验期已确保正整数），用 xpath `(//*)[N]` 表达。
    """
    t, v = loc.get("type"), str(loc.get("value", ""))
    if t == "id":
        return "#" + v
    if t == "css":
        return v
    if t == "xpath":
        return "xpath=" + v
    if t == "name":
        return "[name=" + v + "]"
    if t == "text":
        return "text=" + v          # Playwright 文本引擎（前置取证 1 实测可用）
    if t == "class_name":
        cls = v.strip()
        if cls == "":
            raise ValueError("class_name 定位器值为空")
        return "." + ".".join(cls.split())
    if t == "tag_name":
        tag = v.strip()
        if tag == "":
            raise ValueError("tag_name 定位器值为空")
        return tag
    if t == "link_text":
        return 'a:text-is("' + _esc(v) + '")'
    if t == "partial_link_text":
        return 'a:has-text("' + _esc(v) + '")'
    if t == "label":
        return 'internal:label="' + _esc(v) + '"'
    if t == "value":
        return '[value="' + _esc(v) + '"]'
    if t == "index":
        raw = v.strip()
        if not raw.isdigit() or int(raw) < 1:
            raise ValueError("index 定位器的值必须是正整数（1 起，文档顺序第 N 个元素），实际是 " + repr(v))
        return "xpath=(//*)[" + raw + "]"
    raise ValueError("未知定位器类型 " + repr(t) + "，支持 " + " / ".join(
        ("id", "css", "xpath", "text", "name", "class_name", "tag_name", "link_text",
         "partial_link_text", "label", "value", "index")))


def _resolve(step: Mapping, elements: Mapping, src_field: str = "element_id",
             inline_field: str = "inline_locator") -> tuple[str | None, str]:
    """命令 → (selector | None, 人话描述)。element_id 与 inline_locator 二选一（§7.2）。

    src_field/inline_field 让 drag 的第二定位器（target_*）复用同一套解析——两处各写
    一份迟早漂成两种方言（保存期校验的 _locator_problem 同理同源）。
    """
    eid = step.get(src_field)
    if eid is not None and str(eid) != "":
        el = elements.get(str(eid))
        if not isinstance(el, Mapping):
            return None, "元素库里没有元素 " + str(eid) + "（可能已被删除或不属于本项目）"
        loc: Mapping = {"type": el.get("locator_type"), "value": el.get("locator")}
        label = str(el.get("name") or eid) + "[" + str(el.get("locator_type")) + ":" \
            + str(el.get("locator")) + "]"
    else:
        raw = step.get(inline_field)
        if not isinstance(raw, Mapping):
            return None, "命令既没有 " + src_field + " 也没有 " + inline_field + "，没有定位目标"
        loc = raw
        label = str(loc.get("type")) + ":" + str(loc.get("value"))
    try:
        return _selector(loc), label
    except ValueError as e:
        return None, str(e)


def _has_locator(step: Mapping) -> bool:
    return (step.get("element_id") not in (None, "")) or (step.get("inline_locator") is not None)


def _render_maybe(text: Any, variables: dict[str, str]) -> tuple[str, str | None]:
    """${var} 渲染；未定义变量 → (原文, 错误)。快败口径转成命令行 error，不抛穿。"""
    if not isinstance(text, str):
        return _stringify(text), None
    try:
        return render(text, variables), None
    except MissingVar as e:
        return text, str(e)


def _unquote(x: str) -> str:
    x = x.strip()
    if len(x) >= 2 and x[0] == x[-1] and x[0] in "\"'":
        return x[1:-1]
    return x


def _eval_condition(raw: str, variables: dict[str, str]) -> tuple[bool | None, str | None]:
    """if 条件求值：渲染 → `==`/`!=` 比较（能转 float 按数比）→ 否则 truthy。

    返回 (True/False, None) 或 (None, 错误说明)——求值器住在执行核（保存期只查非空，
    这里不许再造第二份文法之外的规则）。truthy 口径逐字定死：空串/0/false/none/null
    （忽略大小写与首尾空白）算假，其余算真——「有值即真」不数「0」是假的宽容。
    """
    text, err = _render_maybe(raw, variables)
    if err is not None:
        return None, err
    m = _COND_RE.match(text)
    if m:
        left, op, right = _unquote(m.group(1)), m.group(2), _unquote(m.group(3))
        try:
            eq = float(left) == float(right)
        except ValueError:
            eq = left == right
        return (eq if op == "==" else not eq), None
    return text.strip().lower() not in _FALSY, None


def _is_int(x: Any) -> bool:
    return isinstance(x, int) and not isinstance(x, bool)


def _control_plan(steps: list, i: int, step: Mapping) -> tuple[int | None, str | None]:
    """控制命令的作用域计划：返回 (N | None, 拒绝原因 | None)。

    与保存期 _validate_control_spans 同一套规则的执行侧镜像（契约 4 不许共享代码）：
    数值非法 / 区间越界 / 区间内嵌套 / 区间内非 dict —— 一律拒绝原因（error 行，绝不
    「尽力而为」地猜一个区间跑）。保存期已拦住的畸形到这里属于旁路进入（历史数据、
    直接调 run_ui），防御不缺席。
    """
    t = step.get("type")
    field = _CONTROL_FIELD.get(t if isinstance(t, str) else "")
    if field is None:
        return None, "未知控制命令 " + repr(t)
    k = step.get(field)
    if not (_is_int(k) and k >= 1):
        return None, field + " 必须是正整数（" + str(t) + " 的作用域长度），实际是 " + repr(k)
    n: int = k
    if t == "loop":
        rounds = step.get("input")
        if isinstance(rounds, bool) or not (_is_int(rounds) and 1 <= rounds <= MAX_LOOP_COUNT):
            return None, "loop 的轮数必须是 1-" + str(MAX_LOOP_COUNT) + " 的整数，实际是 " \
                + repr(rounds)
    if t == "else":
        attached = False
        for j in range(i - 1, -1, -1):
            o = steps[j]
            if isinstance(o, Mapping) and o.get("type") == "if":
                ok = o.get("if_skip")
                attached = bool(_is_int(ok) and ok >= 1 and j + 1 + ok == i)
                break
        if not attached:
            return None, "else 必须紧跟在某个 if 的作用域之后（if 下标 + 1 + if_skip == else " \
                "下标），当前 else 没有归属的 if"
    if i + n >= len(steps):
        return None, t + " 的作用域越过用例末尾（罩住第 " + str(i + 1) + " 到 " + str(i + n) \
            + " 条，但全用例只有 " + str(len(steps)) + " 条命令）"
    for j in range(i + 1, i + 1 + n):
        target = steps[j]
        if not isinstance(target, Mapping):
            return None, t + " 作用域内的第 " + str(j) + " 条不是 JSON 对象"
        if target.get("type") in _CONTROL_TYPES:
            return None, "第 " + str(j) + " 条是 " + str(target.get("type")) + "，落在本条 " \
                + t + " 的作用域内：流程控制不嵌套（嵌套轮数在一条命令一行的记账模型里无法如实落账）"
    return n, None


def _row(a_type: str, passed: bool, expected: Any, actual: Any,
         error: str | None, path: str) -> dict:
    """断言行逐键同 shared/assertions.py 的 _row（R108）：{type,passed,expected,actual,error,path}。

    键名写错 DebugPanel 会静默渲染「期望 null」，所以这里单点构造，禁止手搓字典。
    path 对 UI 是定位器描述——字段复用不是语义冒充（DebugPanel 只把它当代码片段显示）。
    """
    return {"type": a_type, "passed": passed, "expected": expected,
            "actual": actual, "error": error, "path": path}


def _locator_error(e: Exception, label: str, timeout_ms: int) -> Exception:
    """Playwright 异常 → 人话异常。堆栈和 Call log 绝不能进报告（计划 T7 定位器条款）。"""
    from playwright.async_api import TimeoutError as PWTimeout

    if isinstance(e, PWTimeout):
        return RuntimeError("定位器 " + label + " 没找到，超时 "
                            + str(max(1, round(timeout_ms / 1000))) + "s")
    return RuntimeError("定位器 " + label + " 操作失败：" + type(e).__name__ + ": "
                        + _short(str(e), 150))


class _Cancelled(Exception):
    """sleep 切片轮询到取消旗标：用异常穿透，让主循环把该行记成 cancelled。"""


class _DeadlineHit(Exception):
    """sleep 切片撞到 max_runtime_ms：主循环据此记 error + 后续 skip + 整案 运行超时。"""


class _Browser:
    """会话状态容器（G05）：当前窗口 / 当前 frame / 原生弹窗队列 / 下载配额 / 全部窗口。

    执行核原先把 `page` 一路透传——那等于假设「永远只有一个窗口、没有 frame、弹窗会
    把页面冻死」。switch_window/switch_frame/dialog_*/download 四个机制都要求把这些
    状态集中到一个对象上，否则「当前 page」的读写会散落在十几处参数里必漏。

    - **弹窗不自动 accept/dismiss**：原生弹窗会冻结该 page 的 JS 引擎，「页面弹了东西
      用例就红」是诚实现象（错误文案教用户加 dialog_accept）。唯一的例外：同一个 page
      积压第二个弹窗时，第一个被自动 dismiss——不这么做页面永远僵死，后面的 dialog_accept
      连执行机会都没有，诚实反而无从谈起。积压账记进 overflow 在 message 说出口。
    - frame 作用域按 **page 身份**记：切窗口后各自回主文档（frame 句柄跨窗口无意义，
      假装继承是假绿）。
    """

    def __init__(self, context: Any, page: Any, overflow: list[str],
                 timeout_ms: int) -> None:
        self.context = context
        self.default_page = page
        self.page = page
        self.overflow = overflow
        self.timeout_ms = timeout_ms
        self.frames: dict[int, Any] = {}
        self.pending_dialogs: dict[int, Any] = {}
        self.auto_dismissed = 0
        self.download_count = 0
        context.on("page", self._on_page)
        self._instrument(page)

    def _on_page(self, page: Any) -> None:
        # 新窗口（window.open / target=_blank 点击产生）：超时口径与弹窗监听必须与
        # 初始页一致，否则「切过去的第一条命令」吃浏览器默认 30s，超时文案会指着错误方向。
        self._instrument(page)

    def _instrument(self, page: Any) -> None:
        page.set_default_timeout(self.timeout_ms)
        page.on("dialog", lambda d: self._on_dialog(page, d))

    def _on_dialog(self, page: Any, dialog: Any) -> None:
        key = id(page)
        old = self.pending_dialogs.get(key)
        if old is not None:
            self.auto_dismissed += 1
            self.overflow.append("同页积压的第 " + str(self.auto_dismissed)
                                 + " 个原生弹窗被自动关闭（前一个未被 dialog 命令处理，"
                                 "页面已冻结，不关掉后面一步都跑不动）")
            asyncio.ensure_future(old.dismiss())
        self.pending_dialogs[key] = dialog

    def scope(self) -> Any:
        """元素动作的作用域：当前 frame（若有）否则当前 page。

        Page 与 Frame 的 actionability 方法族（locator/click/fill/select_option/
        set_input_files/inner_text/query_selector…）签名一致，动作代码对两者同写。
        keyboard/mouse/evaluate/screenshot/goto 是 page 级，永远走 self.page。
        """
        return self.frames.get(id(self.page)) or self.page

    def set_frame(self, frame: Any | None) -> None:
        self.frames[id(self.page)] = frame

    @property
    def frame(self) -> Any | None:
        return self.frames.get(id(self.page))

    def pop_dialog(self) -> Any | None:
        return self.pending_dialogs.pop(id(self.page), None)

    def pages(self) -> list[Any]:
        return list(self.context.pages)

    def switch_page(self, page: Any) -> None:
        # 切窗口 = 换「当前 page」。旧 page 的 frame/弹窗记录保留（切回来仍是它的现场）；
        # 新 page 的超时与弹窗监听在 _instrument 已挂（context.on("page")），这里不重复。
        self.page = page


async def run_ui(commands: list[dict], *, elements: dict[str, dict],
                 variables: dict[str, str] | None = None, base_url: str | None = None,
                 headless: bool = True, browser_channel: str = "", auto_capture: bool = True,
                 timeout_ms: int = 10_000, max_runtime_ms: int | None = None,
                 should_cancel: Callable[[], Awaitable[bool]] | None = None) -> UiResult:
    """跑一条 UI 用例（§7.2 扁平命令列表 + G05 流程控制）。一切失败归一进行结果，不抛穿（同 run_api）。

    elements 由调用方解析好传入（驱动器不懂数据库，R94）；should_cancel 是异步探测，
    在每条命令前与 sleep 的每个 500ms 切片后被查询。

    auto_capture 是四处**自动**取证（命令失败自动截图/DOM × 主循环与循环体两处、
    整案终态截图）的总闸，对应 `ui_case.performance_mode` 的语义（§L15 裁定 A：
    performance_mode=True ⇒ auto_capture=False）。默认 True = 既有行为一条不改。
    用户自己写的 `screenshot` 命令是测试内容，**不受本开关影响**，永远照常执行。
    """
    from playwright.async_api import async_playwright  # R95：延迟 import，见模块 docstring

    vars_: dict[str, str] = {str(k): str(v) for k, v in (variables or {}).items()}
    result = UiResult(ok=False, passed=False, vars=vars_)
    deadline = None if max_runtime_ms is None else time.perf_counter() + max_runtime_ms / 1000
    budget = {"shot": MAX_SHOTS_PER_CASE, "dom": MAX_DOM_PER_CASE}
    overflow: list[str] = []   # 被配额裁掉/采集失败的账，最后写进命令行 message 说出口

    async def cancelled() -> bool:
        # `is None` 而不是 bool(should_cancel)：后者不窄化类型，mypy 在第二个操作数里
        # 仍当它可能是 None 而报「None not callable」。语义一字不差。
        return False if should_cancel is None else await should_cancel()

    async def capture(need: str, step_id: str, reason: str) -> None:
        """截图/DOM 采集，带 D5 配额；裁掉的记账，绝不静默不截。

        这是**无条件**采集器：自动取证的开关（auto_capture）不放在这里 —— 用户显式
        写的 `screenshot` 命令与四处自动取证走同一个采集器，开关若放这里会把用户命令
        一起闸掉。自动闸见 _run_commands/_run_control 内 `if auto_capture:` 的三处。"""
        if budget[need] <= 0:
            overflow.append(step_id + ": " + reason + "因每案制品配额（"
                            + str(MAX_SHOTS_PER_CASE) + " 图 + " + str(MAX_DOM_PER_CASE)
                            + " DOM）未采集")
            return
        budget[need] -= 1
        try:
            if need == "shot":
                blob = await b.page.screenshot(full_page=True)
                result.artifacts.append({"kind": "SCREENSHOT", "blob": blob,
                                         "step_id": step_id, "reason": reason})
            else:
                html = await b.page.content()
                result.artifacts.append({"kind": "DOM", "blob": html.encode("utf-8"),
                                         "step_id": step_id, "reason": reason})
        except Exception as e:  # noqa: BLE001 采集失败要说出口，不能让报告假装截过了
            overflow.append(step_id + ": " + reason + "采集失败 " + type(e).__name__
                            + ": " + _short(str(e), 120))

    b: _Browser | None = None
    try:
        async with async_playwright() as pw:
            launch_kw: dict[str, Any] = {"headless": headless}
            if browser_channel:
                launch_kw["channel"] = browser_channel
            try:
                browser = await pw.chromium.launch(**launch_kw)
            except Exception as e:  # noqa: BLE001 浏览器起不来 = 整案没跑成（ok=False），不抛穿
                result.error = ("浏览器启动失败（检查 chromium 是否已装，或配 "
                                "TP_UI_BROWSER_CHANNEL=chrome/msedge 用系统浏览器）："
                                + type(e).__name__ + ": " + _short(str(e), 200))
                for c in commands or []:
                    result.commands.append(_row_cmd(c, "skip", "浏览器未启动，未执行", 0))
                return result
            try:
                # accept_downloads=True：Chromium 的下载行为默认允许，但 Playwright 的
                # context 若关闭该开关，expect_download 永远等不到——download 命令会全红。
                # 开着它没有任何额外代价（不触发下载就什么都不发生）。
                context = await browser.new_context(accept_downloads=True)
                page = await context.new_page()
                b = _Browser(context, page, overflow, timeout_ms)
                await _run_commands(b, commands or [], elements, vars_, result,
                                    base_url, timeout_ms, deadline, cancelled, capture,
                                    auto_capture)
            finally:
                try:
                    await browser.close()
                except Exception:  # noqa: BLE001 收尾失败不该改写已得的结论
                    pass
    except Exception as e:  # noqa: BLE001 执行核必须吸收一切异常（同 run_api 的口径）
        result.error = result.error or ("执行核异常 " + type(e).__name__ + ": " + _short(str(e), 200))
    if overflow:
        tail = "制品提示：" + "；".join(overflow)
        if result.commands:
            m = result.commands[-1].get("message")
            result.commands[-1]["message"] = (str(m) + "；" + tail) if m else tail
        else:
            result.error = (result.error or "") + "；" + tail
    return result


def _row_cmd(step: Any, status: str, message: str | None, elapsed_ms: int) -> dict:
    sid = step.get("id") if isinstance(step, Mapping) else None
    typ = step.get("type") if isinstance(step, Mapping) else None
    return {"id": sid if isinstance(sid, str) else str(sid), "type": typ, "status": status,
            "message": message, "elapsed_ms": elapsed_ms, "assertions": [], "detail": {}}


class _Stopped:
    """主循环的中止状态：None | "timeout" | "cancel" | "fail_fast"。用对象包一层是因为
    嵌套控制流里多个函数都要读写它，非局部赋值（nonlocal）串三层函数不如一个容器清楚。"""

    def __init__(self) -> None:
        self.reason: str | None = None

    def skip_message(self) -> str:
        return ("运行超时（max_runtime_ms），未执行" if self.reason == "timeout"
                else "运行已中止（取消或前序失败），未执行")


async def _run_commands(b: _Browser, commands: list, elements: Mapping, vars_: dict[str, str],
                        result: UiResult, base_url: str | None, default_ms: int,
                        deadline: float | None, cancelled, capture, auto_capture: bool) -> None:
    """主循环：逐命令执行，红即停（fail_fast），停后剩余补 skip；D5 制品在这里记账。

    G05 起这是**下标遍历**而不是 for-each：if/loop 要整段消费/跳过其后的 N 条命令。
    R102 的「一条命令一行」不变量在这里靠三条纪律维持：①每条被消费的命令（含被 if
    跳过的、被 loop 折叠的）都必须产出行；②中止后的剩余（含控制流区间内的）逐条补
    skip 行；③loop 体内命令只留最后一轮的行（轮次注记在 message）。
    """
    result.ok = True  # 走到这里 = 浏览器起得来、页面建得起（「跑起来了」的最小事实）
    stopped = _Stopped()
    has_failure = False
    total = len(commands)
    i = 0

    def fail_stop(step: Mapping) -> None:
        nonlocal has_failure
        has_failure = True
        if not step.get("optional"):
            stopped.reason = "fail_fast"

    async def finalize_failure(row: dict, step: Mapping) -> None:
        # 失败自动制品（§6.3 + D5）：当场 1 图 + 1 DOM，配额内。
        # auto_capture=False（用例开 performance_mode）时整段跳过——这不是配额裁掉，
        # 是用户主动不要取证，故不写 overflow 账（写了反而是谎账）。
        if auto_capture:
            await capture("shot", row["id"], "命令失败自动截图")
            await capture("dom", row["id"], "命令失败自动 DOM 快照")
        fail_stop(step)

    while i < total:
        step = commands[i]
        row = _row_cmd(step, "pass", None, 0)
        if stopped.reason is not None:
            row.update(status="skip", message=stopped.skip_message(), elapsed_ms=0)
            result.commands.append(row)
            i += 1
            continue
        if not isinstance(step, Mapping):
            row.update(status="error", message="命令必须是 JSON 对象（§7.2），实际是 "
                       + type(step).__name__, elapsed_ms=0)
            result.commands.append(row)
            has_failure = True
            stopped.reason = "fail_fast"
            i += 1
            continue
        if deadline is not None and time.perf_counter() >= deadline:
            stopped.reason = "timeout"
            result.error = "运行超时：已达 max_runtime_ms 上限，剩余命令已跳过"
            row.update(status="skip", message=stopped.skip_message(), elapsed_ms=0)
            result.commands.append(row)
            i += 1
            continue
        if await cancelled():
            stopped.reason = "cancel"
            row.update(status="cancelled", message="运行已取消，本步未执行", elapsed_ms=0)
            result.commands.append(row)
            i += 1
            continue

        t = step.get("type")
        # 步骤开关（2026-12）：enabled 显式为 False = 该步不执行，落一条 skip 行。
        # 控制命令被禁用时整个作用域（含其后附着的 else 分支）一并跳过——否则分支体
        # 会在「条件步骤被禁用」的情况下裸跑，语义无法解释。缺省 key/True 一律启用
        # （历史 steps JSON 零迁移）。
        if step.get("enabled") is False:
            if t in _CONTROL_TYPES:
                plan_n, _why = _control_plan(commands, i, step)
                skip_body = plan_n or 0
                row.update(status="skip", message="步骤已禁用（未执行，含其后 "
                           + str(skip_body) + " 条）", elapsed_ms=0)
                result.commands.append(row)
                for j in range(i + 1, min(total, i + 1 + skip_body)):
                    result.commands.append(_row_cmd(
                        commands[j], "skip", "前序控制步骤已禁用，未执行", 0))
                consumed = 1 + skip_body
                j_next = i + consumed
                if (t == "if" and j_next < total and isinstance(commands[j_next], Mapping)
                        and commands[j_next].get("type") == "else"):
                    else_step = commands[j_next]
                    em, _ewhy = _control_plan(commands, j_next, else_step)
                    result.commands.append(_row_cmd(
                        else_step, "skip", "前序 if 已禁用，else 分支未执行", 0))
                    for j in range(j_next + 1, min(total, j_next + 1 + (em or 0))):
                        result.commands.append(_row_cmd(
                            commands[j], "skip", "前序控制步骤已禁用，未执行", 0))
                    consumed += 1 + (em or 0)
                i += consumed
            else:
                row.update(status="skip", message="步骤已禁用（未执行）", elapsed_ms=0)
                result.commands.append(row)
                i += 1
            continue
        if t in _CONTROL_TYPES:
            consumed = await _run_control(b, commands, i, elements, vars_, result,
                                          base_url, default_ms, deadline, cancelled,
                                          capture, stopped, auto_capture)
            has_failure = has_failure or consumed["has_failure"]
            i += consumed["advance"]
            continue

        t0 = time.perf_counter()
        try:
            message = await _exec_one(b, step, elements, vars_, result, base_url,
                                      default_ms, deadline, cancelled, capture, row)
            row["message"] = message
        except _Cancelled:
            row.update(status="cancelled", message="等待被取消",
                       elapsed_ms=int((time.perf_counter() - t0) * 1000))
            result.commands.append(row)
            stopped.reason = "cancel"
            i += 1
            continue
        except _DeadlineHit:
            row.update(status="error",
                       message="运行超时：已达 max_runtime_ms 上限，本步被中止",
                       elapsed_ms=int((time.perf_counter() - t0) * 1000))
            result.commands.append(row)
            result.error = "运行超时：已达 max_runtime_ms 上限，剩余命令已跳过"
            has_failure = True
            stopped.reason = "timeout"
            i += 1
            continue
        except Exception as e:  # noqa: BLE001 单命令一切意外 = error 行（红），不抛穿
            row.update(status="error", message=type(e).__name__ + ": " + _short(str(e), 180),
                       elapsed_ms=int((time.perf_counter() - t0) * 1000))
        row["elapsed_ms"] = int((time.perf_counter() - t0) * 1000)
        result.commands.append(row)
        if row["status"] in ("fail", "error"):
            await finalize_failure(row, step)
        i += 1

    # D5 终态截图：无论绿红都留一张现场（配额未尽时；裁掉的已记进 overflow 说出口）。
    # performance_mode（auto_capture=False）下跳过，同 finalize_failure 的口径。
    if auto_capture:
        last_id = result.commands[-1]["id"] if result.commands else "?"
        await capture("shot", last_id, "整案终态截图")
    result.passed = (not has_failure and result.error is None
                     and all(c["status"] in ("pass", "skip") for c in result.commands))


async def _exec_tracked(b: _Browser, step: Mapping, elements: Mapping, vars_: dict[str, str],
                        result: UiResult, base_url: str | None, default_ms: int,
                        deadline: float | None, cancelled, capture, row: dict) -> None:
    """把一条普通命令跑进给定 row（状态/消息/计时/异常归一全在这里，主循环与循环体共用）。

    抛 _Cancelled/_DeadlineHit 让调用方决定是「中断循环」还是「中断整案」；其余异常
    就地折成 error 行——这是「失败语义」与「记账形状」的分界点，两处调用必须同行为。
    """
    t0 = time.perf_counter()
    if step.get("enabled") is False:
        row.update(status="skip", message="步骤已禁用（未执行）", elapsed_ms=0)
        return
    try:
        message = await _exec_one(b, step, elements, vars_, result, base_url,
                                  default_ms, deadline, cancelled, capture, row)
        row["message"] = message
    except _Cancelled:
        row.update(status="cancelled", message="等待被取消",
                   elapsed_ms=int((time.perf_counter() - t0) * 1000))
        raise
    except _DeadlineHit:
        row.update(status="error", message="运行超时：已达 max_runtime_ms 上限，本步被中止",
                   elapsed_ms=int((time.perf_counter() - t0) * 1000))
        raise
    except Exception as e:  # noqa: BLE001 同主循环：意外 = error 行，不抛穿
        row.update(status="error", message=type(e).__name__ + ": " + _short(str(e), 180))
    row["elapsed_ms"] = int((time.perf_counter() - t0) * 1000)


async def _run_control(b: _Browser, commands: list, i: int, elements: Mapping,
                       vars_: dict[str, str], result: UiResult, base_url: str | None,
                       default_ms: int, deadline: float | None, cancelled, capture,
                       stopped: _Stopped, auto_capture: bool) -> dict:
    """执行 i 位的 if/loop。返回 {"advance": 消费条数(含自身), "has_failure": bool}。

    行形状（R102，见 docstring）：控制命令本身一行；体内命令各一行——if 假分支补 skip，
    loop 折叠成「最后一轮」的行。中止（取消/超时/fail_fast）落在体内时，本控制区间内
    未产行的命令由这里补齐 skip 行，区间外的交给主循环兜底。
    """
    step = commands[i]
    t = step.get("type")
    row = _row_cmd(step, "pass", None, 0)
    t0 = time.perf_counter()
    plan_n, why = _control_plan(commands, i, step)
    if why is not None:
        row.update(status="error", message=why, elapsed_ms=0)
        result.commands.append(row)
        # 拒绝执行时不猜作用域（advance 只算自身）：区间内的命令交回主循环逐条**按普通
        # 命令执行**——「控制命令没跑成」不等于「区间里的命令凭空消失」（缺行 ≠ skipped），
        # 而把它们一律补成 skip 又要求我们知道区间边界，恰恰是这次校验失败说不清的东西。
        return {"advance": 1, "has_failure": True}

    n = plan_n or 0
    body = list(commands[i + 1:i + 1 + n])
    has_failure = False

    if t == "if":
        cond, err = _eval_condition(str(step.get("input", "")), vars_)
        if err is not None:
            row.update(status="error", message="条件求值失败：" + err, elapsed_ms=0)
            result.commands.append(row)
            for j in body:
                result.commands.append(_row_cmd(j, "skip", "if 条件求值失败，未执行", 0))
            return {"advance": 1 + n, "has_failure": True}
        result.commands.append(row)
        if cond:
            row["message"] = "条件 " + repr(_short(str(step.get("input", "")), 60)) \
                + " 成立，其后 " + str(n) + " 条按普通命令执行"
            # 分支执行交回主循环：body 逐条走普通路径（各自的取消/超时/失败语义不另设规则）。
            return {"advance": 1, "has_failure": False}
        next_idx = i + 1 + n
        else_step = commands[next_idx] if next_idx < len(commands) else None
        else_ok = False
        em = 0
        if isinstance(else_step, Mapping) and else_step.get("type") == "else":
            em_raw, ewhy = _control_plan(commands, next_idx, else_step)
            else_ok = ewhy is None
            em = em_raw or 0
        row["message"] = "条件 " + repr(_short(str(step.get("input", "")), 60)) \
            + " 不成立，" + ("改执行 else 分支（其后 " + str(em) + " 条）" if else_ok
                           else "跳过其后 " + str(n) + " 条")
        for j in body:
            result.commands.append(_row_cmd(j, "skip",
                                            "if 条件不成立，本条被跳过（未执行 ≠ 缺行，R102）", 0))
        if else_ok and isinstance(else_step, Mapping):
            if else_step.get("enabled") is False:
                result.commands.append(_row_cmd(else_step, "skip", "else 步骤已禁用（未执行）", 0))
                for j in commands[next_idx + 1:next_idx + 1 + em]:
                    result.commands.append(_row_cmd(j, "skip", "else 步骤已禁用，未执行", 0))
                return {"advance": 1 + n + 1 + em, "has_failure": False}
            result.commands.append(_row_cmd(
                else_step, "pass", "if 条件不成立，执行 else 分支（其后 " + str(em) + " 条）", 0))
            # advance 停在 else 体第一条：主循环按普通命令逐条执行 else 体
            return {"advance": 1 + n + 1, "has_failure": False}
        return {"advance": 1 + n, "has_failure": False}

    if t == "else":
        # 走到这里 = 前面的 if 条件成立、if 体已经跑完：else 命令本身与 else 体都跳过。
        row.update(status="skip",
                   message="if 条件成立，else 分支未执行（跳过其后 " + str(n) + " 条）")
        result.commands.append(row)
        for j in body:
            result.commands.append(_row_cmd(j, "skip", "if 条件成立，else 分支未执行", 0))
        return {"advance": 1 + n, "has_failure": False}

    if t == "while":
        rows: dict[str, dict] = {}
        order: list[str] = []
        interrupted: str | None = None   # None | "fail" | "error" | "cancel" | "timeout" | "loop_timeout" | "cap"
        hard: Mapping | None = None
        done_rounds = 0
        cond_err: str | None = None
        loop_ms = step.get("timeout_ms")
        loop_deadline = (time.perf_counter() + loop_ms / 1000.0) \
            if (_is_int(loop_ms) and loop_ms > 0) else None
        for r in range(1, MAX_LOOP_COUNT + 1):
            if stopped.reason is not None or (deadline is not None and time.perf_counter() >= deadline):
                interrupted = "timeout" if (deadline is not None and time.perf_counter() >= deadline) \
                    else ("cancel" if stopped.reason == "cancel" else "fail")
                break
            if loop_deadline is not None and time.perf_counter() >= loop_deadline:
                interrupted = "loop_timeout"
                break
            if await cancelled():
                interrupted = "cancel"
                break
            cond, cerr = _eval_condition(str(step.get("input", "")), vars_)
            if cerr is not None:
                cond_err = cerr
                break
            if not cond:
                break
            broke_round = False
            for j in body:
                bid = str(j.get("id"))
                brow = rows.get(bid)
                if brow is None:
                    brow = _row_cmd(j, "pass", None, 0)
                    rows[bid] = brow
                    order.append(bid)
                try:
                    await _exec_tracked(b, j, elements, vars_, result, base_url,
                                        default_ms, deadline, cancelled, capture, brow)
                    brow["message"] = "第 " + str(r) + " 轮：" + str(brow.get("message") or "")
                except _Cancelled:
                    interrupted = "cancel"
                    broke_round = True
                    break
                except _DeadlineHit:
                    interrupted = "timeout"
                    broke_round = True
                    break
                if brow["status"] in ("fail", "error"):
                    if auto_capture:
                        await capture("shot", bid, "命令失败自动截图")
                        await capture("dom", bid, "命令失败自动 DOM 快照")
                    if not j.get("optional"):
                        interrupted = brow["status"]
                        hard = j
                        broke_round = True
                        break
            done_rounds = r
            if broke_round:
                break
        else:
            cond_still, cerr2 = _eval_condition(str(step.get("input", "")), vars_)
            if cerr2 is None and cond_still:
                interrupted = "cap"
        for j in body:
            if str(j.get("id")) not in rows:
                rows[str(j.get("id"))] = _row_cmd(
                    j, "skip", "while 未进入循环体或已中止，未执行", 0)
                order.append(str(j.get("id")))
        for bid in order:
            result.commands.append(rows[bid])
        result.commands.append(row)
        if cond_err is not None:
            row.update(status="error", message="while 条件求值失败：" + cond_err)
            has_failure = True
        elif interrupted is None:
            row["message"] = (("条件循环 " + str(done_rounds) + " 轮 × " + str(n)
                               + " 条，条件不再成立，全部完成") if done_rounds > 0
                              else "条件不成立，循环体未执行（0 轮）")
        elif interrupted == "cancel":
            row["message"] = "第 " + str(done_rounds) + " 轮被取消，while 中断"
            stopped.reason = "cancel"
        elif interrupted == "timeout":
            row["message"] = "第 " + str(done_rounds) + " 轮撞上运行时限，while 中断"
            row["status"] = "error"
            result.error = "运行超时：已达 max_runtime_ms 上限，剩余命令已跳过"
            stopped.reason = "timeout"
            has_failure = True
        elif interrupted == "loop_timeout":
            row.update(status="error", message="while 超出循环超时时间 " + str(loop_ms)
                       + "ms，第 " + str(done_rounds) + " 轮后中断")
            stopped.reason = "fail_fast"
            has_failure = True
        elif interrupted == "cap":
            row.update(status="error", message="while 跑满 " + str(MAX_LOOP_COUNT)
                       + " 轮后条件仍成立，达到最大循环轮数上限，中断循环")
            stopped.reason = "fail_fast"
            has_failure = True
        else:
            row["status"] = interrupted
            row["message"] = "第 " + str(done_rounds) + " 轮体内命令失败，中断整个 while" \
                "（该条 optional=true 可豁免自身）"
            if hard is not None and not hard.get("optional"):
                stopped.reason = "fail_fast"
            has_failure = True
        row["elapsed_ms"] = int((time.perf_counter() - t0) * 1000)
        return {"advance": 1 + n, "has_failure": has_failure}

    if t == "foreach":
        raw_items, rerr = _render_maybe(step.get("input"), vars_)
        parse_err: str | None = rerr
        items: list[str] = []
        if parse_err is None:
            s_raw = str(raw_items).strip()
            if s_raw == "":
                items = []
            elif s_raw.startswith("["):
                try:
                    parsed = json.loads(s_raw)
                except Exception as e:  # noqa: BLE001 数据源坏了 = error 行说人话
                    parse_err = "foreach 数据源不是合法 JSON 数组：" + type(e).__name__
                    parsed = None
                if parse_err is None:
                    if not isinstance(parsed, list):
                        parse_err = "foreach 数据源是 JSON 但不是数组：" + type(parsed).__name__
                    else:
                        items = [_stringify(x) for x in parsed]
            else:
                items = [p.strip() for p in s_raw.split(",") if p.strip() != ""]
        item_var = str(step.get("save_var") or "")
        if parse_err is not None or item_var == "":
            row.update(status="error", message=parse_err or "foreach 缺少 save_var（项变量名）",
                       elapsed_ms=0)
            result.commands.append(row)
            for j in body:
                result.commands.append(_row_cmd(j, "skip", "foreach 数据源/变量名非法，未执行", 0))
            return {"advance": 1 + n, "has_failure": True}
        if len(items) > MAX_LOOP_COUNT:
            row.update(status="error", message="foreach 数据项 " + str(len(items))
                       + " 个超过上限 " + str(MAX_LOOP_COUNT) + "，未执行（防爆量上限）", elapsed_ms=0)
            result.commands.append(row)
            for j in body:
                result.commands.append(_row_cmd(j, "skip", "foreach 数据项超上限，未执行", 0))
            return {"advance": 1 + n, "has_failure": True}
        if not items:
            row["message"] = "foreach 数据源为空，循环体未执行（0 项）"
            result.commands.append(row)
            for j in body:
                result.commands.append(_row_cmd(j, "skip", "foreach 数据源为空，未执行", 0))
            row["elapsed_ms"] = int((time.perf_counter() - t0) * 1000)
            return {"advance": 1 + n, "has_failure": False}
        rounds = len(items)
        rows = {}
        order = []
        interrupted = None
        hard = None
        done_rounds = 0
        for r, item in enumerate(items, start=1):
            if stopped.reason is not None or (deadline is not None and time.perf_counter() >= deadline):
                interrupted = "timeout" if (deadline is not None and time.perf_counter() >= deadline) \
                    else ("cancel" if stopped.reason == "cancel" else "fail")
                break
            if await cancelled():
                interrupted = "cancel"
                break
            vars_[item_var] = item
            broke_round = False
            for j in body:
                bid = str(j.get("id"))
                brow = rows.get(bid)
                if brow is None:
                    brow = _row_cmd(j, "pass", None, 0)
                    rows[bid] = brow
                    order.append(bid)
                try:
                    await _exec_tracked(b, j, elements, vars_, result, base_url,
                                        default_ms, deadline, cancelled, capture, brow)
                    brow["message"] = "第 " + str(r) + "/" + str(rounds) + " 项（$" + item_var \
                        + "=" + _short(item, 20) + "）：" + str(brow.get("message") or "")
                except _Cancelled:
                    interrupted = "cancel"
                    broke_round = True
                    break
                except _DeadlineHit:
                    interrupted = "timeout"
                    broke_round = True
                    break
                if brow["status"] in ("fail", "error"):
                    if auto_capture:
                        await capture("shot", bid, "命令失败自动截图")
                        await capture("dom", bid, "命令失败自动 DOM 快照")
                    if not j.get("optional"):
                        interrupted = brow["status"]
                        hard = j
                        broke_round = True
                        break
            done_rounds = r
            if broke_round:
                break
        for j in body:
            if str(j.get("id")) not in rows:
                rows[str(j.get("id"))] = _row_cmd(
                    j, "skip", "foreach 未进入循环体或已中止，未执行", 0)
                order.append(str(j.get("id")))
        for bid in order:
            result.commands.append(rows[bid])
        result.commands.append(row)
        if interrupted is None:
            row["message"] = "foreach 遍历 " + str(rounds) + " 项 × " + str(n) + " 条，全部完成"
        elif interrupted == "cancel":
            row["message"] = "第 " + str(done_rounds) + "/" + str(rounds) + " 项被取消，foreach 中断"
            stopped.reason = "cancel"
        elif interrupted == "timeout":
            row["message"] = "第 " + str(done_rounds) + "/" + str(rounds) + " 项撞上运行时限，foreach 中断"
            row["status"] = "error"
            result.error = "运行超时：已达 max_runtime_ms 上限，剩余命令已跳过"
            stopped.reason = "timeout"
            has_failure = True
        else:
            row["status"] = interrupted
            row["message"] = "第 " + str(done_rounds) + "/" + str(rounds)
            row["message"] += " 项体内命令失败，中断整个 foreach（该条 optional=true 可豁免自身）"
            if hard is not None and not hard.get("optional"):
                stopped.reason = "fail_fast"
            has_failure = True
        row["elapsed_ms"] = int((time.perf_counter() - t0) * 1000)
        return {"advance": 1 + n, "has_failure": has_failure}

    # —— loop ——
    rounds = int(str(step.get("input")))
    rows: dict[str, dict] = {}       # 体内命令 id → 行（每轮覆盖 = 「最后一轮结果」口径）
    order: list[str] = []
    interrupted: str | None = None   # None | "fail" | "error" | "cancel" | "timeout"
    done_rounds = 0
    hard: Mapping | None = None
    for r in range(1, rounds + 1):
        if stopped.reason is not None or (deadline is not None and time.perf_counter() >= deadline):
            interrupted = "timeout" if (deadline is not None and time.perf_counter() >= deadline) \
                else ("cancel" if stopped.reason == "cancel" else "fail")
            break
        if await cancelled():
            interrupted = "cancel"
            break
        broke_round = False
        for j in body:
            bid = str(j.get("id"))
            brow = rows.get(bid)
            if brow is None:
                brow = _row_cmd(j, "pass", None, 0)
                rows[bid] = brow
                order.append(bid)
            try:
                await _exec_tracked(b, j, elements, vars_, result, base_url,
                                    default_ms, deadline, cancelled, capture, brow)
                brow["message"] = "第 " + str(r) + "/" + str(rounds) + " 轮：" \
                    + str(brow.get("message") or "")
            except _Cancelled:
                interrupted = "cancel"
                broke_round = True
                break
            except _DeadlineHit:
                interrupted = "timeout"
                broke_round = True
                break
            if brow["status"] in ("fail", "error"):
                # 循环体内失败自动制品，闸与主循环 finalize_failure 同源（performance_mode
                # 下跳过，不写 overflow 账，口径同前）。
                if auto_capture:
                    await capture("shot", bid, "命令失败自动截图")
                    await capture("dom", bid, "命令失败自动 DOM 快照")
                if not j.get("optional"):
                    # 确定语义：体内非 optional 失败 = 中断整个循环（optional 只豁免这一条，
                    # 记账行已带 fail/error，循环照常跑完剩余轮）。
                    interrupted = brow["status"]
                    hard = j
                    broke_round = True
                    break
        done_rounds = r
        if broke_round:
            break
    # 体内没跑过任何轮的命令（第一轮就中断时后面的体命令）也要有行：skip。
    for j in body:
        if str(j.get("id")) not in rows:
            brow = _row_cmd(j, "skip", "循环在第 " + str(done_rounds or 1) + "/"
                            + str(rounds) + " 轮前中止，未执行", 0)
            rows[str(j.get("id"))] = brow
            order.append(str(j.get("id")))
    for bid in order:
        result.commands.append(rows[bid])
    result.commands.append(row)

    if interrupted is None:
        row["message"] = "循环 " + str(rounds) + " 轮 × " + str(n) + " 条，全部完成"
    elif interrupted == "cancel":
        row["message"] = "第 " + str(done_rounds) + "/" + str(rounds) + " 轮被取消，循环中断"
        stopped.reason = "cancel"
    elif interrupted == "timeout":
        row["message"] = "第 " + str(done_rounds) + "/" + str(rounds) + " 轮撞上运行时限，循环中断"
        row["status"] = "error"
        result.error = "运行超时：已达 max_runtime_ms 上限，剩余命令已跳过"
        stopped.reason = "timeout"
        has_failure = True
    else:  # fail / error：确定语义 = 中断整个循环 + fail_fast 停整案
        row["status"] = interrupted
        row["message"] = "第 " + str(done_rounds) + "/" + str(rounds) + " 轮体内命令失败，" \
            "中断整个循环（确定语义：UI 步骤作用在同一页面状态上，一步失败后继续只会把同一" \
            "错误再报 N 遍；该条 optional=true 可豁免自身）"
        if hard is not None and not hard.get("optional"):
            stopped.reason = "fail_fast"
        has_failure = True
    row["elapsed_ms"] = int((time.perf_counter() - t0) * 1000)
    return {"advance": 1 + n, "has_failure": has_failure}


async def _exec_one(b: _Browser, step: Mapping, elements: Mapping, vars_: dict[str, str],
                    result: UiResult, base_url: str | None, default_ms: int,
                    deadline: float | None, cancelled, capture, row: dict) -> str:
    """执行一条命令，返回 message。判定不成立 → row.status=fail 后正常返回；
    这一步跑不动 → 抛异常/置 error（fail/error 之分就钉在这一个函数里）。

    元素动作走 b.scope()（当前 frame 或当前 page）；键盘/鼠标/JS/截图/导航是 page 级。
    """
    t = step.get("type")
    tm = _cmd_timeout(step, default_ms)
    page = b.page
    scope = b.scope()

    if t not in _SUPPORTED:
        row["status"] = "error"
        return "未知命令类型 " + repr(t) + "（§7.2 + G05 全集 " + str(len(_SUPPORTED)) \
            + " 种，执行核全部有实现；词表漂移由 test_ui_core 契约回归钉住）"

    text, err = _render_maybe(step.get("input"), vars_)
    if err is not None:
        row["status"] = "error"
        return err

    if t == "open":
        url = text if "://" in text else (base_url or "").rstrip("/") + "/" + str(text).lstrip("/")
        await page.goto(url, timeout=tm)
        return "打开 " + url

    if t in ("click", "dblclick", "rightclick", "hover", "input", "clear", "select"):
        sel, label = _resolve(step, elements)
        if sel is None:
            row["status"] = "error"
            return label
        action = {"input": "fill", "clear": "clear_fill", "select": "select_option"}.get(t, t)
        try:
            if action == "fill":
                await scope.fill(sel, text, timeout=tm)
            elif action == "clear_fill":
                await scope.fill(sel, "", timeout=tm)
            elif action == "select_option":
                await scope.select_option(sel, text, timeout=tm)
            elif action == "dblclick":
                await scope.dblclick(sel, timeout=tm)
            elif action == "rightclick":
                await scope.click(sel, button="right", timeout=tm)
            elif action == "hover":
                await scope.hover(sel, timeout=tm)
            else:
                await scope.click(sel, timeout=tm)
        except Exception as e:  # noqa: BLE001 定位/动作失败 = error（红），说人话
            raise _locator_error(e, label, tm) from e
        return t + " " + label + (" ← " + _short(text, 60) if t == "input" else "")

    if t == "drag":
        # HTML5 draggable 在 Playwright 不响应合成事件（前置取证），drag_to 走真实鼠标
        # 按下-移动-抬起序列，对 HTML5 DnD 与自绘拖拽都成立；失败诚实报红。
        sel, label = _resolve(step, elements)
        if sel is None:
            row["status"] = "error"
            return "拖拽源：" + label
        tsel, tlabel = _resolve(step, elements, "target_element_id", "target_locator")
        if tsel is None:
            row["status"] = "error"
            return "拖拽目标：" + tlabel
        try:
            await scope.locator(sel).drag_to(scope.locator(tsel), timeout=tm)
        except Exception as e:  # noqa: BLE001
            raise _locator_error(e, label + " → " + tlabel, tm) from e
        return "拖拽 " + label + " → " + tlabel

    if t == "key":
        try:
            await page.keyboard.press(text)
        except Exception as e:  # noqa: BLE001
            row["status"] = "error"
            return "按键 " + repr(text) + " 失败：" + type(e).__name__ + ": " + _short(str(e), 150)
        return "按键 " + text

    if t == "scroll":
        if _has_locator(step):
            sel, label = _resolve(step, elements)
            if sel is None:
                row["status"] = "error"
                return label
            try:
                await scope.locator(sel).scroll_into_view_if_needed(timeout=tm)
            except Exception as e:  # noqa: BLE001
                raise _locator_error(e, label, tm) from e
            return "滚动到 " + label
        try:
            dy = int(text) if str(text).strip() != "" else 300
        except ValueError:
            row["status"] = "error"
            return "scroll 的 input 是像素数（无定位目标时），收到 " + repr(step.get("input"))
        await page.mouse.wheel(0, dy)
        return "滚动 " + str(dy) + "px"

    if t == "wait_element":
        sel, label = _resolve(step, elements)
        if sel is None:
            row["status"] = "error"
            return label
        try:
            await scope.wait_for_selector(sel, state="visible", timeout=tm)
        except Exception as e:  # noqa: BLE001 等不到 = 没跑成 = error（红）
            raise _locator_error(e, label, tm) from e
        return "等到 " + label

    if t == "wait_text":
        sel, label = _resolve(step, elements)
        if sel is None:
            row["status"] = "error"
            return label
        try:
            # 不能把 :has-text() 直接拼在选择器字符串后面：那只对 css 恰好合法，
            # 对 text= 引擎会解析成 0 个元素（实测 `text=密码登录:has-text("密码登录")`
            # → count 0，而 `text=密码登录` → count 1）——于是「text 定位器 + 等待文本」
            # 这一组合在超时前永远等不到，报的却是「含文本找不到」，指向了错误的方向
            # （KBook 接入时 3 条用例全红在这一句上）。用 locator().filter(has_text=)
            # 表达同一个语义，5 种定位器都成立。
            await scope.locator(sel).filter(has_text=text).first.wait_for(state="visible", timeout=tm)
        except Exception as e:  # noqa: BLE001
            raise _locator_error(e, label + " 含文本 " + _short(text, 40), tm) from e
        return "等到 " + label + " 含文本 " + repr(text)

    if t == "sleep":
        try:
            ms = int(str(text).strip())
        except ValueError:
            row["status"] = "error"
            return "sleep 的 input 必须是毫秒数，收到 " + repr(step.get("input"))
        left = max(0, ms)
        while True:
            # 切片睡眠 + 每片查取消（h_sleep 同款：一口气睡满会让「停止」等到超时才生效）
            if await cancelled():
                raise _Cancelled
            if deadline is not None and time.perf_counter() >= deadline:
                raise _DeadlineHit
            if left <= 0:
                break
            piece = min(left, SLEEP_SLICE_MS)
            await asyncio.sleep(piece / 1000.0)
            left -= piece
        return "等待 " + str(ms) + "ms"

    if t in _ASSERT_TYPES:
        return await _assert(b, step, elements, t, text, tm, row)

    if t in ("get_text", "get_attr"):
        sel, label = _resolve(step, elements)
        if sel is None:
            row["status"] = "error"
            return label
        try:
            if t == "get_text":
                value: Any = await scope.inner_text(sel, timeout=tm)
            else:
                value = await scope.get_attribute(sel, text, timeout=tm)
        except Exception as e:  # noqa: BLE001
            raise _locator_error(e, label, tm) from e
        sv = step.get("save_var")
        if isinstance(sv, str) and sv:
            vars_[sv] = _stringify(value if value is not None else "")
        return t + " " + label + (" → ${" + sv + "}" if isinstance(sv, str) and sv else "")

    if t == "screenshot":
        # 显式截图同样吃 D5 配额——命令级截图不能把失败截图的配额吃光（裁掉会记账说出口）
        await capture("shot", row["id"], "screenshot 命令")
        return "已截图"

    if t == "js":
        try:
            value = await page.evaluate(text)
        except Exception as e:  # noqa: BLE001 脚本崩 = 没跑成 = error，不是 fail
            row["status"] = "error"
            return "JS 执行失败 " + type(e).__name__ + ": " + _short(str(e), 150)
        sv = step.get("save_var")
        if isinstance(sv, str) and sv:
            vars_[sv] = _stringify(value)
        return "JS 结果 " + _short(_stringify(value), 120)

    if t == "upload":
        sel, label = _resolve(step, elements)
        if sel is None:
            row["status"] = "error"
            return label
        path = os.path.abspath(str(text))
        if not os.path.isfile(path):
            row["status"] = "error"
            return ("上传文件不存在：" + path + "（该路径在**执行机**文件系统上解析，"
                    "不在用例来源机器上——远程 worker 模式下先确认文件已随任务分发）")
        try:
            await scope.set_input_files(sel, path, timeout=tm)
        except Exception as e:  # noqa: BLE001
            raise _locator_error(e, label, tm) from e
        return "上传 " + os.path.basename(path) + " → " + label

    if t == "download":
        sel, label = _resolve(step, elements)
        if sel is None:
            row["status"] = "error"
            return label
        if b.download_count >= MAX_DOWNLOADS_PER_CASE:
            row["status"] = "error"
            return ("超过每案下载制品上限（" + str(MAX_DOWNLOADS_PER_CASE) + " 个/案，防循环体"
                    "把制品库灌满）；后续下载改存 URL 或拆用例——静默丢文件是假绿，这里直接红")
        b.download_count += 1
        try:
            async with page.expect_download(timeout=tm) as info:
                await scope.click(sel, timeout=tm)
            dl = await info.value
            name = dl.suggested_filename
            sv = step.get("save_var")
            if isinstance(sv, str) and sv:
                vars_[sv] = name
            blob: bytes | None = None
            note = ""
            try:
                p = await dl.path()
                if p is not None and os.path.getsize(p) <= MAX_DOWNLOAD_BYTES:
                    with open(p, "rb") as f:
                        blob = f.read()
                else:
                    note = "（超 " + str(MAX_DOWNLOAD_BYTES // (1024 * 1024)) + "MiB，文件名已存变量，内容未归档）"
            except Exception as e:  # noqa: BLE001 取字节失败不吞掉「下载发生了」这个事实
                note = "（制品归档失败 " + type(e).__name__ + ": " + _short(str(e), 100) + "）"
            if blob is not None:
                result.artifacts.append({"kind": "DOWNLOAD", "blob": blob,
                                         "step_id": row["id"], "reason": "下载文件 " + name})
            return "下载 " + label + " → " + name + note
        except Exception as e:  # noqa: BLE001 点了没下载/超时 = 没跑成 = error
            raise _locator_error(e, label + "（点击后 " + str(max(1, round(tm / 1000)))
                                 + "s 内没有发生下载）", tm) from e

    if t == "switch_frame":
        if isinstance(step.get("input"), str) and str(step.get("input")).strip().lower() == "top":
            had = b.frame is not None
            b.set_frame(None)
            return "回主文档" + ("" if had else "（本来就在主文档，幂等）")
        sel, label = _resolve(step, elements)
        if sel is None:
            row["status"] = "error"
            return label
        try:
            el = await scope.query_selector(sel)
        except Exception as e:  # noqa: BLE001
            raise _locator_error(e, label, tm) from e
        if el is None:
            row["status"] = "error"
            return "定位器 " + label + " 没找到，切不进 frame（超时 " \
                + str(max(1, round(tm / 1000))) + "s 内没有可用句柄）"
        frame = await el.content_frame()
        if frame is None:
            row["status"] = "error"
            return "元素 " + label + " 不是 iframe（content_frame 为空）——切 frame 只对 " \
                "iframe 元素有效，普通容器请用普通定位器"
        b.set_frame(frame)
        return "切入 frame " + label + "（此后元素动作都作用在 frame 内，switch_frame input=top 回主文档）"

    if t == "switch_window":
        pages = b.pages()
        raw = step.get("input")
        if raw is None or (isinstance(raw, str) and raw.strip() == ""):
            idx = -1
        elif raw == "last":
            idx = -1
        else:
            try:
                idx = int(str(raw))
            except ValueError:
                row["status"] = "error"
                return "switch_window 的 input 是窗口序号（0 起）或 last，收到 " + repr(raw)
            if idx < 0 or idx >= len(pages):
                row["status"] = "error"
                return "窗口序号 " + str(idx) + " 越界：当前只有 " + str(len(pages)) \
                    + " 个窗口（0 起；留空/last = 最后打开的窗口）"
        target = pages[idx]
        if target is b.page:
            return "切到窗口 " + str(idx) + "（当前就在这个窗口，幂等）"
        b.switch_page(target)
        try:
            url = _short(target.url or "", 60)
        except Exception:  # noqa: BLE001 url 读取失败不该改写「窗口已切过去」的事实
            url = "?"
        return "切到窗口 " + str(idx) + "（" + url + "，共 " + str(len(pages)) + " 个）"

    if t in ("dialog_accept", "dialog_dismiss"):
        d = b.pop_dialog()
        if d is None:
            row["status"] = "error"
            return ("当前页面没有待处理的原生弹窗（alert/confirm/prompt）。dialog 命令只处理"
                    "**还没被处理**的弹窗：它必须紧跟在触发弹窗的动作之后")
        verb = "accept" if t == "dialog_accept" else "dismiss"
        try:
            if verb == "accept":
                await d.accept()
            else:
                await d.dismiss()
        except Exception as e:  # noqa: BLE001 弹窗已被浏览器侧收掉等
            row["status"] = "error"
            return "处理弹窗失败 " + type(e).__name__ + ": " + _short(str(e), 150)
        return verb + " 弹窗 " + str(d.type) + "（" + _short(str(d.message), 60) + "）"

    if t == "set_window_size":
        m_sz = _WINDOW_SIZE_RE.match(text) if isinstance(text, str) else None
        if m_sz is None or int(m_sz.group(1)) <= 0 or int(m_sz.group(2)) <= 0:
            row["status"] = "error"
            return "set_window_size 的 input 必须是 宽x高（正整数像素，如 1280x720），收到 " \
                + repr(step.get("input"))
        w_sz, h_sz = int(m_sz.group(1)), int(m_sz.group(2))
        try:
            await page.set_viewport_size({"width": w_sz, "height": h_sz})
        except Exception as e:  # noqa: BLE001
            row["status"] = "error"
            return "设置窗口大小失败 " + type(e).__name__ + ": " + _short(str(e), 150)
        return "窗口大小 " + str(w_sz) + "×" + str(h_sz)

    if t == "wait_url":
        if not str(text).strip():
            row["status"] = "error"
            return "wait_url 需要 input（期望 URL 包含的子串）"
        try:
            await page.wait_for_url(re.compile(re.escape(str(text))), timeout=tm)
        except Exception:  # noqa: BLE001 等不到 = 没跑成 = error
            try:
                cur = page.url
            except Exception:  # noqa: BLE001
                cur = "?"
            row["status"] = "error"
            return ("等待 URL 包含 " + repr(_short(str(text), 80)) + " 超时 "
                    + str(max(1, round(tm / 1000))) + "s（当前 " + _short(str(cur), 120) + "）")
        return "等到 URL 包含 " + repr(_short(str(text), 80))

    if t == "wait_for":
        ws = step.get("wait_state")
        if ws not in _WAIT_STATES:
            row["status"] = "error"
            return "wait_for 的 wait_state 必须是 " + " / ".join(_WAIT_STATES) + "，收到 " + repr(ws)
        sel, label = _resolve(step, elements)
        if sel is None:
            row["status"] = "error"
            return label
        if ws in _WAIT_STATE_PW:
            try:
                await scope.wait_for_selector(sel, state=_WAIT_STATE_PW[ws], timeout=tm)
            except Exception as e:  # noqa: BLE001 等不到 = 没跑成 = error
                raise _locator_error(e, label + "（等待状态 " + str(ws) + "）", tm) from e
            return "等到 " + label + " " + str(ws)
        # editable / not_editable：轮询 is_editable，超时说话
        end_at = time.perf_counter() + tm / 1000.0
        want = ws == "editable"
        while True:
            try:
                loc_el = scope.locator(sel).first
                if await loc_el.count() > 0:
                    now_ed = await loc_el.is_editable()
                    if now_ed == want:
                        return "等到 " + label + " " + ("可编辑" if want else "不可编辑")
            except Exception:  # noqa: BLE001 元素还没出现等，继续等到超时
                pass
            if time.perf_counter() >= end_at:
                row["status"] = "error"
                return ("定位器 " + label + " 等待状态 " + str(ws) + " 超时 "
                        + str(max(1, round(tm / 1000))) + "s")
            await asyncio.sleep(0.1)

    if t == "extract":
        et = step.get("extract_type")
        if et not in _EXTRACT_TYPES:
            row["status"] = "error"
            return "extract 的 extract_type 必须是 " + " / ".join(_EXTRACT_TYPES) + "，收到 " + repr(et)
        label = ""
        value: Any
        if et == "url":
            value = page.url
        elif et == "title":
            value = await page.title()
        elif et == "window_count":
            value = len(b.pages())
        else:
            sel, label = _resolve(step, elements)
            if sel is None:
                row["status"] = "error"
                return label
            try:
                if et == "text":
                    value = await scope.inner_text(sel, timeout=tm)
                elif et == "value":
                    value = await scope.input_value(sel, timeout=tm)
                elif et == "attr":
                    if not str(text).strip():
                        row["status"] = "error"
                        return "extract 的 extract_type=attr 需要在 input 填属性名"
                    value = await scope.get_attribute(sel, text, timeout=tm)
                else:  # count
                    value = await scope.locator(sel).count()
            except Exception as e:  # noqa: BLE001 提取对象够不着 = 没跑成 = error
                raise _locator_error(e, label, tm) from e
        sv = step.get("save_var")
        if not isinstance(sv, str) or not sv:
            row["status"] = "error"
            return "extract 必须有 save_var（提取结果要存进的变量名）"
        vars_[sv] = _stringify(value if value is not None else "")
        return "提取 " + str(et) + (" ← " + label if label else "") + " → ${" + sv + "}"

    if t in _CONTROL_TYPES:
        # 不可达：主循环对控制命令走 _run_control，永远不会把控制命令派发到 _exec_one。
        # 留这一行而不是 assert：执行核吸收一切异常不抛穿的口径下，静默错比响亮错更难查。
        row["status"] = "error"
        return "控制命令 " + repr(t) + " 不应进入单命令执行器（主循环缺陷，请报缺陷）"

    row["status"] = "error"
    return "命令类型未实现（不应到达）: " + repr(t)


def _cmd_timeout(step: Mapping, default_ms: int) -> int:
    tm = step.get("timeout_ms")
    return tm if isinstance(tm, int) and not isinstance(tm, bool) and tm > 0 else default_ms


async def _assert(b: _Browser, step: Mapping, elements: Mapping, t: str, text: str,
                  tm: int, row: dict) -> str:
    """三种断言。判定不成立 → fail（橙）；连判定对象都没有 → error（红，走异常/置位）。

    assert_element 的语义就是「在不在」——等不到是**判定结论**（fail），不是没跑成；
    assert_text 找不到元素则连文本都没得读，属于没跑成（error），两色不混。
    断言作用在 b.scope()（当前 frame）——「切进 frame 断言 frame 里的文本」是 G05
    switch_frame 的原生组合，断言不许假装只认主文档。
    """
    scope = b.scope()
    if t == "assert_title":
        actual = await b.page.title()
        passed = text in actual
        row["assertions"] = [_row("assert_title", passed, text, actual, None, "page.title()")]
        row["status"] = "pass" if passed else "fail"
        return "标题" + ("含" if passed else "不含") + " " + repr(text) + "（实际 " + repr(actual) + "）"
    sel, label = _resolve(step, elements)
    if sel is None:
        row["status"] = "error"
        return label
    if t == "assert_element":
        try:
            await scope.wait_for_selector(sel, state="visible", timeout=tm)
            found = True
        except Exception:  # noqa: BLE001 TimeoutError 即「不在」——这是判定结论
            found = False
        expected = step.get("input")
        expect_absent = expected in (False, "absent", "false")
        passed = (not found) if expect_absent else found
        row["assertions"] = [_row("assert_element", passed,
                                  expected if expected is not None else "存在",
                                  "可见" if found else "未找到", None, label)]
        row["status"] = "pass" if passed else "fail"
        return "元素 " + label + (" " if found else " 未") + "可见"
    if t == "assert_value":
        try:
            await scope.wait_for_selector(sel, state="attached", timeout=tm)
            actual_val = await scope.input_value(sel, timeout=tm)
        except Exception as e:  # noqa: BLE001 判定对象够不着 = error
            raise _locator_error(e, label, tm) from e
        passed = actual_val == text
        row["assertions"] = [_row("assert_value", passed, text, _short(actual_val), None, label)]
        row["status"] = "pass" if passed else "fail"
        return "元素 " + label + " 值" + ("等于" if passed else "不等于") + " " + repr(text)

    if t in ("assert_checked", "assert_not_checked", "assert_editable", "assert_not_editable"):
        want = t in ("assert_checked", "assert_editable")
        try:
            await scope.wait_for_selector(sel, state="attached", timeout=tm)
            if t in ("assert_checked", "assert_not_checked"):
                actual_flag = bool(await scope.locator(sel).first.is_checked())
                what = "选中"
            else:
                actual_flag = bool(await scope.locator(sel).first.is_editable())
                what = "可编辑"
        except Exception as e:  # noqa: BLE001
            raise _locator_error(e, label, tm) from e
        passed = actual_flag if want else (not actual_flag)
        row["assertions"] = [_row(t, passed, want, actual_flag, None, label)]
        row["status"] = "pass" if passed else "fail"
        return "元素 " + label + " " + ("是" if actual_flag else "不是") + what

    try:
        await scope.wait_for_selector(sel, state="visible", timeout=tm)
        actual_text = await scope.inner_text(sel, timeout=tm)
    except Exception as e:  # noqa: BLE001 判定对象都没有 = error
        raise _locator_error(e, label, tm) from e
    if t == "assert_not_in_text":
        passed = text not in actual_text
        row["assertions"] = [_row(t, passed, text, _short(actual_text), None, label)]
        row["status"] = "pass" if passed else "fail"
        return "元素 " + label + " 文本" + ("不含" if passed else "意外包含") + " " + repr(text)
    if t == "assert_not_text":
        passed = actual_text.strip() != text.strip()
        row["assertions"] = [_row(t, passed, text, _short(actual_text), None, label)]
        row["status"] = "pass" if passed else "fail"
        return "元素 " + label + " 文本" + ("不等" if passed else "意外等于") + " " + repr(text)
    # assert_text / assert_in_text：包含语义（assert_text 的历史口径就是含——不改老语义）
    passed = text in actual_text
    a_type = "assert_in_text" if t == "assert_in_text" else "assert_text"
    row["assertions"] = [_row(a_type, passed, text, _short(actual_text), None, label)]
    row["status"] = "pass" if passed else "fail"
    return "元素 " + label + " 文本" + ("含" if passed else "不含") + " " + repr(text)
