"""变量模板 `${var}` 渲染 + 分层合并（§7.5）；D353 起同一条渲染腿还收占位符函数与转义。

`render` 现在认三类占位符（单趟，替换值不回扫）：
- `${名}` 普通变量——未定义抛 MissingVar（快败语义不变，调试/执行入口统一转 422）。
- `${__名(参)}` 函数（函数库见 `shared/functions.py`，比 MS 更严的口径见其模块 docstring）——
  注册则求值；未注册抛 UnknownFunc、参数违规抛 FuncArgs，两者都是 MissingVar 子类、同路 422。
- `$${` 转义——落一个字面 `${`、后面原样保留（`$${x}` → 字面 `${x}`），字面量只能靠它得到。
写侧门 `check_placeholders` 与渲染器共用同一份词法（普通变量 `_PAT` ＋ 函数调用 `_FUNC_CALL_PAT`，
函数名仍从 `_PAT` 捕获组派生，不在本文件另抄一份 IDENT 字符类）。
"""
from __future__ import annotations

import random
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from app.shared.functions import FUNCTIONS

_PAT = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}")


# ── D367 写侧门（§206.4）───────────────────────────────────────────────────────
# 窄尺就是上面的 `_PAT` 本身：它是 `render` 真正替换得了的形状，另写一条就是第 8 份词法抄本
# （§206.4 第 2 项禁止），而且会让「校验认为合法的东西」和「渲染器认得的东西」各说一套话——
# 那正是本门要消灭的病。宽尺只多做一件事：把用户「写得出」但渲染器会原样发出的 `${…}` 也捞出来。
_WIDE_PAT = re.compile(r"\$\{[^}]*}")


def _group_body(pattern: str) -> str:
    """抠出 pattern 里唯一捕获组的内容（与门 `test_d367_ident_lexeme_parity.py` S1 同一套括号配对规则）。"""
    assert _PAT.groups == 1, "权威 _PAT 的分组数不是 1 ⇒ 派生规则要重定，别拿第一个括号凑数"
    i = pattern.index("(")
    depth = 0
    for j in range(i, len(pattern)):
        if pattern[j] == "(":
            depth += 1
        elif pattern[j] == ")":
            depth -= 1
            if depth == 0:
                return pattern[i + 1 : j]
    raise AssertionError("_PAT 括号不配对")


# 变量名的唯一权威形状＝`_PAT` 的捕获组（§206.4 第 2 项：合成一份，`Extractor.var` 那种手抄
# fullmatch 一律搬到这里，D353 以后只改一处）。
_VAR_NAME_PAT = re.compile(_group_body(_PAT.pattern))

# 变量名核心的**裸形状**（同一条派生腿，§206.4 第 2 项）：给「手里没有 `${}` 包裹、只想按
# 变量名形状设门」的消费方用。此前 JMeter 导入器为判 `#{var}` 能否转成 `${var}` 手抄了一份
# 字符类——那是 S5 扫得到的第 8 份抄本（权威改了它不会跟着改，正是本门要消灭的病）。
# 注意这是**形状**而非门：它不抛错，要不要拦由消费方自己定。
IDENT_CORE = _group_body(_PAT.pattern)

# D353 占位符函数库 + `$$` 转义（§174.10 四态词法；比 MS 更严，口径见 functions.py 模块 docstring）。
# 运行期渲染器用的**合并**正则，函数/变量名一律从 `_PAT` 的捕获组派生（`_group_body`，**不是再抄一遍
# IDENT 字符类**——那会触发 D367 S2 的「vars.py 恰好 1 份」红）。单次 `re.sub` 收掉三类：
#   无捕获组   `$${`            转义——落一个字面 `${`、后面原样保留（`$${x}` → 字面 `${x}`，x 不再求值）
#   组1 + 组2  `${名(参)}`      函数调用——注册表求值；未注册 UnknownFunc；参数错 FuncArgs
#   组3        `${名}`          普通变量（**含裸 `${__名}` 无括号那种**）——未定义仍 MissingVar
# 括号是区分「函数」与「变量」的唯一词法标记：`${__UUID}` 无括号＝变量（快败 MissingVar 不动），
# `${__UUID()}` 带括号＝函数。非函数、非合法标识符的形状（`${a-b}`、`${a${b}}` 外层、`${}`）
# 一条备选都不匹配 → 原样放过。单趟不变式仍成立（`re.sub` 只扫一遍、替换值不回扫 ⇒
# D368 的「实发请求只有一个来源」不被动）。备选顺序＝最左优先：`$${` 先于 `${…}`。
_PLACEHOLDER = re.compile(
    r"\$\$\{"
    r"|\$\{(" + _group_body(_PAT.pattern) + r")\(([^()]*)\)\}"
    r"|\$\{(" + _group_body(_PAT.pattern) + r")\}"
)

# 写侧门（`check_placeholders`）放行「函数调用形状」的尺子：`_PAT`（普通变量）之外，再认一条
# `${名(参)}`（D353 函数库求值／UnknownFunc／FuncArgs 都算「渲染器认得」）。名字仍从 `_PAT` 捕获组
# 派生、参数不嵌套无花括号——**不新抄一份 IDENT 字符类**（保 D367 S2「vars.py 恰好 1 份」）。
# 未注册的函数名照旧放行（与「未定义变量照旧存、运行期才 422」同一口径）：写门只问「形状认不认得」，
# 注册与否是运行期 `UnknownFunc` 的事。
_FUNC_CALL_PAT = re.compile(r"\$\{(" + _group_body(_PAT.pattern) + r")\(([^()]*)\)\}")


def _balanced(text: str, start: int) -> str:
    r"""从 start 起取到花括号配平为止。

    宽尺 `\$\{[^}]*}` 对 `${{json}}` 的命中是**截断串** `${{json}`——把它当作用户原话引用出去
    就是造假（§206.4 第 3 项），所以报错文案一律用这里的配平串。
    """
    depth = 0
    for i in range(start, len(text)):
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
            if depth == 0:
                return text[start : i + 1]
    return text[start:]


def _why(span: str) -> str:
    inner = span[2:-1]
    if "{" in inner:
        return "嵌套/多重花括号不被支持"
    if not inner:
        return "花括号里是空的"
    return "变量名只能是非数字开头的字母/数字/下划线（要与 ${变量} 的渲染写法一致）"


def check_placeholders(text: str, *, where: str) -> str:
    """写侧门：文本里每一个「看起来像 `${…}`」的东西都必须是 `render` 替换得了的形状。

    判据是宽尺（写得出）与「窄尺（渲染器认得）＝普通变量 `_PAT` ＋ 函数调用 `_FUNC_CALL_PAT`」
    的 `(起点, 命中原文)` 序列逐项相等（§206.4 第 3 项）。不等就 422，点名到第几个字、
    引用用户真正写下的那段（配平串，不是宽尺的截断串）、说清为什么。

    只管写入侧（第 1 项）：执行期语义一个字不动——`${a-b}` 过去原样发出、今天照旧原样发出；
    改的是「这种形状根本存不进来」。D353 起，函数调用形状 `${名(参)}` 也被渲染器认得
    （注册求值 / 未注册 UnknownFunc / 参数错 FuncArgs，都是渲染器接得住的形状），故一并放行；
    未注册名照存（与「未定义变量照存、运行期才 422」同口径），注册与否归运行期。
    """
    if "${" not in text:
        return text
    wide = [(m.start(), m.group(0)) for m in _WIDE_PAT.finditer(text)]
    nar = {(m.start(), m.group(0)) for m in _PAT.finditer(text)}
    nar |= {(m.start(), m.group(0)) for m in _FUNC_CALL_PAT.finditer(text)}
    bad = [(pos, span) for pos, span in wide if (pos, span) not in nar]
    if not bad:
        return text
    detail = "；".join(
        f"第 {pos} 字起 {_balanced(text, pos)}（{_why(_balanced(text, pos))}）" for pos, span in bad[:5]
    )
    more = f"（共 {len(bad)} 处，仅列前 5）" if len(bad) > 5 else ""
    raise ValueError(f"{where} 里有渲染器不认的变量占位符：{detail}{more}")


def check_var_name(name: str, *, where: str = "变量名") -> str:
    """变量名门：与 `${}` 里的写法逐字同一份词法（权威＝`_PAT` 的捕获组，不是第二份描述）。"""
    if not _VAR_NAME_PAT.fullmatch(name or ""):
        raise ValueError(f"{where}只能是非数字开头的字母/数字/下划线（要与 ${{变量}} 的写法一致）")
    return name



class MissingVar(Exception):
    """模板引用了未定义变量。"""

    def __init__(self, name: str) -> None:
        super().__init__("未定义变量: ${" + name + "}")
        self.name = name


class UnknownFunc(MissingVar):
    """`${__未注册名(…)}` 求值失败（§174.10 ②：未注册函数比 MS 更严，不透传、报 422）。

    是 MissingVar 子类 ⇒ 四条渲染腿的 `except MissingVar` 零改动就接住；
    `name` 仍可读（`handlers` 拼「缺少变量：${__名}」成立），`str(e)` 用本类的人话文案。
    """

    def __init__(self, name: str) -> None:
        # 直接给 Exception.__init__ 传整句（args 是单元素 tuple，str(e) 才是整句、不是首字符）；
        # 只 set name（handlers 的文案要它），不 set MissingVar 那句「未定义变量」。
        Exception.__init__(self,
                           "占位符函数 ${__" + name + "} 未在函数库注册，无法求值。"
                           "有意比 MS 更严：MS 会静默把它降级成变量名，我们会把字面量原样发给靶机＝假绿。"
                           "请改用函数库已注册的名字，或去掉括号按变量处理。")
        self.name = name


class FuncArgs(MissingVar):
    """`${__名(参)}` 参数违规（各求值器抛 ValueError，这里包成 422；§174.10 ① 的取值越界腿）。

    同为 MissingVar 子类：四条腿零改动接住。`name`＝函数名，`str(e)` 带出具体哪条参数错。
    """

    def __init__(self, name: str, detail: str) -> None:
        Exception.__init__(self, "占位符函数 ${__" + name + "} 参数：" + detail)
        self.name = name


def _eval_func(name: str, argstr: str | None) -> str:
    """求值 `${__名(参数串)}`。`argstr` 是括号内的原始串（None/空＝无参调用）。

    参数按 `,` 拆（首批三函数无嵌套/引号需求，JMeter 同口径）；空参调用与 None 同义。
    注册表没有 ⇒ UnknownFunc；函数抛 ValueError（参数错）⇒ FuncArgs。二者均沿 MissingVar 同路 422。
    """
    if name not in FUNCTIONS:
        raise UnknownFunc(name)
    args = [a.strip() for a in argstr.split(",")] if argstr else []
    try:
        return str(FUNCTIONS[name](args))
    except ValueError as e:
        raise FuncArgs(name, str(e)) from e


def render(text: str, variables: Mapping[str, str]) -> str:
    """渲染三类占位符：`${名}` 变量（未定义抛 MissingVar，快败语义不动）、
    `${__名(参)}` 函数（注册求值 / 未注册 UnknownFunc / 参数错 FuncArgs）、
    `$${` 转义（落字面 `${`，后面原样保留、不再求值）。

    单趟不变式：`_PLACEHOLDER.sub` 只扫一遍，替换值不回扫（D368 的「实发请求只有一个来源」）。
    匹配不到的形状（`${a-b}`、`${a${b}}` 外层、`${}`）原样放过，与既有行为逐字一致。
    """
    def rep(m: re.Match) -> str:
        if m.group(3) is not None:
            key = m.group(3)
            if key not in variables:
                raise MissingVar(key)
            return str(variables[key])
        if m.group(1) is not None:
            return _eval_func(m.group(1), m.group(2))
        return "${"  # `$${` 转义组：落字面美元符+花括号，后面原样保留

    return _PLACEHOLDER.sub(rep, text)


def render_deep(obj: Any, variables: Mapping[str, str]) -> Any:
    """递归渲染 dict/list/tuple/str 内的所有 ${var}；返回新对象，不改入参。"""
    if isinstance(obj, str):
        return render(obj, variables)
    if isinstance(obj, Mapping):
        return {k: render_deep(v, variables) for k, v in obj.items()}
    if isinstance(obj, list):
        return [render_deep(v, variables) for v in obj]
    if isinstance(obj, tuple):
        return tuple(render_deep(v, variables) for v in obj)
    return obj


def merge_vars(*layers: Mapping[str, str] | None) -> dict[str, str]:
    """后层覆盖前层（调用方按 全局→环境→用例→数据集行→调试临时 的顺序传层）。"""
    out: dict[str, str] = {}
    for layer in layers:
        for k, v in (layer or {}).items():
            out[str(k)] = str(v)
    return out


# ── D352 参数化变量（§178 降级为「存储位置已定」；本刀只做无状态的 LIST 腿）──────────
# MS 的 LIST 是装配期 `split(",")` 展开成 `name_1…name_n` 具名变量（`ElementUtil.java:799-806`）、
# 引用方写死下标 ⇒ **无状态**，不需要「一次引用算哪一次」的计数轴探针（那条探针是给 COUNTER/
# RANDOM/CSV 的有状态腿留的）。本函数把那条腿落到渲染器的收口点（和 `render` 同文件、同样
# 只碰标准库的叶子纪律）：给定一份常量变量层与一份「哪个 key 是 list」的类型表，展开出带下标
# 的具名变量。

# 语义（可证伪、逐条有门 test_d352_list_vars.py）：
# - `var_types[k] == "list"`：`variables[k]` 按 `,` 切成 n 段（逐段 strip、丢空段），写入
#   `k_1…k_n`（**1 起**，与 MS 下标一致）。**基名 `k` 原样保留**（仍＝那条逗号串本身，可被
#   `${k}` 引用），展开是**加法**不是替换——不删用户存的那个值。
# - 空串 / 全空段 ⇒ n=0 ⇒ 不加任何带下标的键（基名仍保留空串）。
# - 非 "list" 类型（counter/random/csv/未知）本函数**一律不展开**：counter 读走 expand_ctr_vars
#   （D391）、random 读走 expand_random_vars（D393）、csv 读走 tree_dataset 的 N 趟循环（D392）
#   各有自己的读点；本函数（LIST 展开器）只认 "list"、对其余一律透传不碰（未知类型不展开、
#   存了不读只针对未知/未标类型，不再覆盖 counter/random/csv）。
# - `var_types` 为 None/空 ⇒ 原样返回（＝全是常量的既有行为，零变化）。


def expand_list_vars(variables: Mapping[str, str],
                     var_types: Mapping[str, str] | None) -> dict[str, str]:
    """装配期把 LIST 类型变量展开成 `k_1…k_n`；返回**新** dict，不改入参。

    只有 `var_types` 里值等于 `"list"` 的键才展开；其余键（含未标类型）原样带过。
    展开是加法：`k` 保留原逗号串，另加 `k_1…k_n`。
    """
    out = {str(k): str(v) for k, v in (variables or {}).items()}
    if not var_types:
        return out
    for key, vtype in var_types.items():
        if str(vtype) != "list":
            continue
        if key not in out:
            continue  # 类型表指了个变量层没有的键：不造值，跳过
        parts = [p.strip() for p in str(out[key]).split(",")]
        parts = [p for p in parts if p != ""]
        for i, p in enumerate(parts, 1):
            out[f"{key}_{i}"] = p
    return out


# ── D391 COUNTER（§178.5 第二刀）：有状态 4 格变量 start/end/increment/format ──
# 与 expand_list_vars 同纪律：纯叶子（只碰标准库）、返回新 dict、只认自己那格类型值
# "counter"，不扩 expand_list_vars（它 :58-65 正对照钉着「非 list 一律不动」，扩了翻红）。
# 作用域＝线程内/按 run：游标活在装配后的 ctx.vars，随 run 消亡；全局跨 run 需持久载体，
# 是另一条腿（对齐审计 §5），本刀不实现。
# 两键分工（reader-seam）：
#   - 普通键 `ctx.vars[name]` ＝ **活计数器值**（str）。`${name}` 走 render 纯查普通键（见
#     `render` 上），只有普通键读得到——值若藏进预留键，`${name}` 会渲染出 4 格配置串本身
#     （"1:3:1:"）而非计数＝「存了不读」假绿。
#   - 预留键 `ctx.vars["__ctr_"+name]` ＝ **4 格配置串**（与值层原串同形），handler 推进时读它
#     拿 start/end/increment。config（配置）与 value（活值）分住两键、互不污染。


@dataclass(frozen=True)
class Ctr:
    """COUNTER 4 格。start/end/increment 是 int；format 是自由串（可空、可含 ':'），
    本刀只存不读（对齐 machine_spec 的 fmt 占位纪律，避免「存了不读」假绿）。"""
    start: int
    end: int
    increment: int
    format: str = ""


CTR_PREFIX = "__ctr_"
_CTR_MAXSPLIT = 3  # 只切 3 刀：start / end / increment / format（format 兜底，可含分隔符）


def pack_ctr(start: int, end: int, increment: int, fmt: str = "") -> str:
    """4 格 → 值层打包串（顺序 start:end:increment:format；空 format 保留尾分隔符）。"""
    return f"{start}:{end}:{increment}:{fmt}"


def unpack_ctr(s: str) -> Ctr:
    """值层 4 格打包串 → Ctr。格式错**响亮失败**（不静默吞、不编默认值）。

    用 `split(':', 3)`：顶格 4 段，第 4 段（format）可含 ':'（如 "a:b:c"）全归 format、不误切。
    数值三格逐格 int()（可负、可 0）；非整数 / 段数 <3 ⇒ ValueError。
    """
    if not isinstance(s, str):
        raise ValueError(f"COUNTER 打包串必须是字符串，收到 {type(s).__name__}")
    parts = s.split(":", _CTR_MAXSPLIT)
    if len(parts) < 3:
        raise ValueError(f"COUNTER 打包串需 ≥ start:end:increment 三格，收到 {s!r}（{len(parts)} 段）")
    cells: dict[str, str] = {"start": parts[0], "end": parts[1], "increment": parts[2]}
    ints: dict[str, int] = {}
    for cell, raw in cells.items():
        try:
            ints[cell] = int(raw.strip())
        except ValueError:
            raise ValueError(f"COUNTER {cell} 格必须为整数，收到 {raw!r}（整串 {s!r}）") from None
    fmt = parts[3] if len(parts) == 4 else ""
    return Ctr(ints["start"], ints["end"], ints["increment"], fmt)


def ctr_next(cur: int, end: int, increment: int) -> int:
    """数值推进核：返回「下一格要用的活值」（JMeter `__counter` 有界语义、推进前取值）。

    与 machine_spec `step` 的 newcur 逐点对齐：
      - inc==0 ⇒ 恒 cur（无推进）。
      - inc>0：cur+inc 越上界（> end）⇒ 锁 end；否则 cur+inc。
      - inc<0：cur+inc 越下界（< end）⇒ 锁 end；否则 cur+inc。
    有界＝到 end 即锁死，后续恒 end。
    """
    if increment == 0:
        return cur
    cand = cur + increment
    if increment > 0 and cand > end:
        return end
    if increment < 0 and cand < end:
        return end
    return cand


def expand_ctr_vars(variables: Mapping[str, str],
                    var_types: Mapping[str, str] | None) -> dict[str, str]:
    """装配期 seed COUNTER：普通键活值＝str(start)、预留键 `__ctr_<name>`＝4 格配置串。

    返回**新** dict（不改入参）。只动 `var_types[name]=="counter"` 的键；其余键（含 LIST 展开后
    的 `k_1…k_n`、random/csv/未知/未标）原样带过、**不造任何 `__ctr_`**（护住 test_d352_list_vars
    非 list 不动的正对照）。counter 键值非合法 4 格串 ⇒ ValueError。
    """
    out = {str(k): str(v) for k, v in (variables or {}).items()}
    if not var_types:
        return out
    for name, vtype in var_types.items():
        if str(vtype) != "counter":
            continue
        if name not in out:
            continue  # 类型表指了个值层没有的键：不造值，跳过（同 expand_list_vars 纪律）
        packed = out[name]
        cell = unpack_ctr(packed)  # 格式错在此响亮抛
        out[str(name)] = str(cell.start)             # 普通键活值：${name} 读它（首读＝start）
        out[CTR_PREFIX + str(name)] = packed          # 预留键配置：h_foreach 推进时读它
    return out



@dataclass(frozen=True)
class Rnd:
    """RANDOM 3 格（COUNTER 4 格减 increment）。min/max 是 int；format 是自由串（可空、
    可含 ':'），本刀只存不读（占位，对齐 COUNTER format 的「存不读」纪律）。"""
    min: int
    max: int
    format: str = ""


_RND_MAXSPLIT = 2  # 只切 2 刀：min / max / format（format 兜底，可含分隔符）


def pack_random(mini: int, maxi: int, fmt: str = "") -> str:
    """3 格 → 值层打包串（顺序 min:max:format；空 format 保留尾分隔符，同 pack_ctr）。"""
    return f"{mini}:{maxi}:{fmt}"


def unpack_random(s: str) -> Rnd:
    """值层 3 格打包串 → Rnd。格式错**响亮失败**（不静默吞、不编默认值，同 unpack_ctr）。

    用 `split(':', 2)`：顶格 3 段，第 3 段（format）可含 ':'（如 "a:b"）全归 format、不误切。
    数值两格逐格 int()（可负、可 0）；非整数 / 段数 <2 ⇒ ValueError。
    """
    if not isinstance(s, str):
        raise ValueError(f"RANDOM 打包串必须是字符串，收到 {type(s).__name__}")
    parts = s.split(":", _RND_MAXSPLIT)
    if len(parts) < 2:
        raise ValueError(f"RANDOM 打包串需 ≥ min:max 两格，收到 {s!r}（{len(parts)} 段）")
    cells: dict[str, str] = {"min": parts[0], "max": parts[1]}
    ints: dict[str, int] = {}
    for cell, raw in cells.items():
        try:
            ints[cell] = int(raw.strip())
        except ValueError:
            raise ValueError(f"RANDOM {cell} 格必须为整数，收到 {raw!r}（整串 {s!r}）") from None
    fmt = parts[2] if len(parts) == 3 else ""
    return Rnd(ints["min"], ints["max"], fmt)


def expand_random_vars(variables: Mapping[str, str],
                       var_types: Mapping[str, str] | None,
                       seed: str) -> dict[str, str]:
    """装配期 seed RANDOM：普通键活值＝`random.Random(f"{seed}::{name}")` 抽的 [min,max] 值。

    **无状态**（无预留键、无游标、无推进）：与 COUNTER 分工对照——COUNTER 藏 4 格配置串进
    预留键 `__ctr_<name>`、h_foreach 跨趟推进；RANDOM 的活值就是最终值，`${name}` 走 `render`
    纯查普通键直接读到（不藏预留键、不然渲染出 `min:max:format` 配置串本身＝「存了不读」假绿）。

    seed-once 口径（变量轴、非 D353 函数轴）：per-var 独立 seed `f"{seed}::{name}"` ⇒ 同 seed
    同 name 恒同值、run 内恒定；不同 seed（新 run）不同值＝真随机。**不逐 occurrence 重抽**。

    只认 `var_types[name]=="random"` 的键；其余键原样带过、**不碰任何 counter 键**（护住 D391）；
    `var_types` 为 None/空 ⇒ 原样返回（零变化）；类型表指了个值层没有的键不造值、跳过。
    返回**新** dict（不改入参，同 expand_ctr_vars 纪律）。
    """
    out = {str(k): str(v) for k, v in (variables or {}).items()}
    if not var_types:
        return out
    for name, vtype in var_types.items():
        if str(vtype) != "random":
            continue
        if name not in out:
            continue  # 类型表指了个值层没有的键：不造值，跳过（同 expand_ctr_vars 纪律）
        rnd = unpack_random(out[name])  # 格式错在此响亮抛
        out[str(name)] = str(random.Random(f"{seed}::{str(name)}").randint(rnd.min, rnd.max))
    return out


# D394：COUNTER 全局持久游标（比 MS 宽的自研扩展，非 parity 缺口；MS 的 COUNTER 是纯
# per-run 内存 CounterConfig、无跨 run 持久）。三格 COUNTER 互不串扰：线程局部＝D391
# （expand_ctr_vars 只匹配字面 "counter"）、无游标＝普通变量、全局持久＝本刀
# （var_types[name]=="counter_global"、活值游标存 scenario.ctr_state）。
# 认领核＝resume-once：第 2 个及以后的 run 从持久游标续跑、不回 start；state=None/空
# （旧场景、没跑过）⇒ 首格 start＝既有场景零行为变化（同 0088 tree_dataset 的 NULL 纪律）。


def ctr_global_claim(state: Mapping[str, int] | None, name: str, packed: str) -> int:
    """装配期认领：本 run 该用哪个活值＝持久游标（若已存）否则首格 start（resume-once）。

    只读、幂等、不改入参 state；「谁先锁到行」的并发去重由 orchestration 的
    `with_for_update()` 认领窗承担（DB 腿），纯函数不模拟并发。
    """
    start = unpack_ctr(packed).start  # 格式错在此响亮抛
    if state and name in state:
        return int(state[name])
    return start


def ctr_global_commit(state: Mapping[str, int] | None, name: str, packed: str,
                      claimed: int) -> dict[str, int]:
    """认领期 reserve（§210.61.43）：把指针**推进到下一格**并落回新 dict（不改进参）。

    挂到装配期认领那把锁里（claim 拿到本 run 用值的同一事务内、commit 前完成）：
    推进用 ctr_next（有界）⇒ 越 end 锁 end、后续恒 end。返回**新** dict（拷入参 state
    ＋更新 name 一格），非本变量原样带过。
    """
    cell = unpack_ctr(packed)
    new_state = dict(state or {})
    new_state[name] = ctr_next(claimed, cell.end, cell.increment)
    return new_state
