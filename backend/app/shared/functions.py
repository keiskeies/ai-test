"""占位符函数库 `${__*}`（D353；词法/转义/写门/存量裁定见台账 §174、§178、§179）。

本模块是**纯叶子**（只 import 标准库，不 import app 任何模块）：它只负责「给定函数名与
参数串，算出字符串」；「什么时候把 `${__…}` 当函数、未注册/参数错怎么报错、`$$` 转义」
这些词法决策全在 `app/shared/vars.py` 的渲染器里（单一收口点，四条渲染腿都经它）。

MS 拼写（MeterSphere v2.10 `constants.js` 的 `JMETER_FUNC`）：首批落三个——
`${__UUID()}` / `${__Random(min,max)}` / `${__time([pattern][,offset])}`。

口径（**有意偏离 MS、比 MS 更严，不许写「对齐 MS」**——见台账 §178.1）：
- MS 对未知函数名静默降级成变量名（`CompoundVariable.java:217` 原样吐 `${名}`），我们
  未注册名 → `UnknownFunc` → 422（透传字面量会原样进密码字段发靶机＝假绿）。
- 参数个数/取值违规 → 各函数抛 `ValueError`，由 `vars._eval_func` 包成 `FuncArgs` → 422。
  这里只抛 `ValueError`（不引 `vars`），保持本模块是叶子、不成循环依赖。
单趟不变式由 `vars.render` 的 `re.sub` 保证：函数只求值一次，替换值不再回扫
（D368 的「实发请求只有一个来源」＋ D352 有状态变量落地后，双趟会白耗一个计数器）。
"""
from __future__ import annotations

import random
import time
import uuid
from collections.abc import Callable


def _arg_count(fn: str, n: int, lo: int, hi: int) -> None:
    """参数个数越界抛 ValueError（由 vars 侧包成 422，不在此处引入异常类）。"""
    if not (lo <= n <= hi):
        raise ValueError(f"${{{fn}(…)}} 参数个数须为 {lo}-{hi} 个，实际 {n} 个")


def _fn_uuid(args: list[str]) -> str:
    """`${__UUID()}` → 32 位 hex（无连字符，可直接进 URL/header）。0 参。"""
    _arg_count("__UUID", len(args), 0, 0)
    return uuid.uuid4().hex


def _fn_random(args: list[str]) -> str:
    """`${__Random(min,max)}` → [min,max] 闭区间随机整数字符串。

    比 MS 更严：MS `__Random` 是 2-3 参（第 3 参 outputFormat），我们只取 min/max、
    不接第 3 参——不接一个自己从不读的「格式化串」（那是 D384 那族写入无读方洞）。
    """
    _arg_count("__Random", len(args), 2, 2)
    try:
        lo = int(args[0].strip())
        hi = int(args[1].strip())
    except ValueError as e:
        raise ValueError("min/max 必须是整数") from e
    if lo > hi:
        raise ValueError(f"min 不得大于 max（{lo} > {hi}）")
    return str(random.randint(lo, hi))


def _fn_time(args: list[str]) -> str:
    """`${__time([pattern][,offset])}` → 时间字符串。

    - 0 参：当前 UTC epoch **毫秒**（MS `__time()` 语义）。
    - 1 参：`time.strftime(pattern)`（pattern 用 Python strftime 记法，非 JMeter 的 `HH`/`h`）。
    - 2 参：pattern + offset（offset 为**整秒**，可带 `+`/`-`），在 epoch 上加减后格式化。
    比 MS 更严：MS offset 支持 `+HH:mm:ss` 等相对式，我们只认整秒，其余 422。
    """
    _arg_count("__time", len(args), 0, 2)
    if not args:
        return str(int(time.time() * 1000))
    pattern = args[0]
    if len(args) == 1:
        return time.strftime(pattern, time.gmtime())
    try:
        offset = int(args[1].lstrip("+"))
    except ValueError as e:
        raise ValueError(f"offset 必须是整秒（实际 {args[1]!r}）") from e
    return time.strftime(pattern, time.gmtime(time.time() + offset))


# 函数名 → 求值器（求值器入参是拆好参的 list[str]，返回 str；参数违规抛 ValueError）。
# 渲染器（vars._eval_func）按名取；未知名抛 UnknownFunc（比 MS 更严的偏离项，见模块 docstring）。
FUNCTIONS: dict[str, Callable[[list[str]], str]] = {
    "__UUID": _fn_uuid,
    "__Random": _fn_random,
    "__time": _fn_time,
}
