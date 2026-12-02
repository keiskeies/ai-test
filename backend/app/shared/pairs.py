"""键值对（headers / query params）的形状口径。

为什么单独成模块（台账 §210.13）：同一份词表今天已有两份手抄且**已经漂了**——
`api_test/schemas.py:23 check_pairs` 认 2 元与 4 元（D288 加了「必填/描述」两位），
`performance/schemas.py:25 check_pairs` 只认 2 元。两份同名函数从出生起就没打过照面，
没有任何一条测试同时读它们。本模块是 scenario 侧的新增权威；把前两份并进来是 D379。

口径本身：两元 `["key","value"]`，宽端还可以四元 `["key","value","1|0","描述"]`；
逐项必须是 str，四元的第三位只能是 "1"/"0"、第四位最长 500 字。执行层只读前两位
（`execution/core.py:63/:65`），多出来的两位是**给界面的元信息**，不是要发出去的头。

宽度按**字段**声明（`allow_meta`，无默认值），不按模块盖章：
- `headers` 窄（2 元）：`scenario/engine/handlers.py:238` 是
  `seen = {str(k).lower() for k, _ in own}` —— 解包成两位，4 元当场
  `ValueError: too many values to unpack (expected 2)`；`performance/services.py:163`
  写死 `if len(h) == 2`。两处都不会把 4 元变成头。写入层一旦放行 4 元，前者是 500、
  后者是「填了、被丢掉、结果照报成功」，也就是 D378 登记的那个洞的形状。所以**窄不是待修的窄**。
- `params` 宽（2 或 4 元）：`api_test`（`schemas.py:171` 对 params+headers 用同一个宽校验，
  「必填/描述」两列由 D288 落在这里，前端确实在填）与场景的 `http_direct.config.params`
  共用同一条执行路径 —— `execution/core.py:62` 的 `(p[0], p[1])`（D288 注释：后两位是文档信息）。
  15:45 探针实测：场景 4 元 params 正常发出、4 元 headers 抛 `ValueError`。⇒ 宽窄的分界不是
  「哪个模块」，而是「哪个字段被谁按什么读法读」。同模块内 headers/params 一宽一窄是本口径
  的形状，不是不一致。

与两个 `check_pairs` 的区别是刻意的：那两个是 pydantic 校验器，用 `raise ValueError`；
本函数服务于「对任何输入都不抛异常」的 `graph.validate()`（step_graph 是用户自由 JSON，
畸形必须是 422 里的可读 issue，不是 500），所以返回问题列表而不是抛。⇒ 不能直接复用，
但词汇表只该有一份，故词表在这里、包装各端自己写。

文案为什么由 `allow_meta` 现拼而不是写死一句：并词表后两端共用同一处 raise，
写死的句子会把窄端也说成「或 4 元」——用户照做之后照样被拒，正是本卡要修的
「两端手抄」在文案维的复现。按声明宽度拼出来的两句与两端今天的原文**逐字相同**
（`test_d379_pairs_vocab.py` 的 W6 钉着）。
"""
from __future__ import annotations

from typing import Any

MAX_PAIR_LEN = 4
DESC_LIMIT = 500

_SHAPE_NARROW = '["key","value"]'
_SHAPE_WIDE = '["key","value"] 或 ["key","value","1|0","描述"]'


def pair_problems(item: Any, *, allow_meta: bool) -> list[str]:
    """单个键值对的形状问题（不抛）。合法返回空列表。

    `allow_meta` 是**强制关键字参数且没有默认值**，这是刻意的：两种默认值都会让
    「新调用点忘了表态」静默落到某一种宽度上——默认宽 = 复刻 D378（写了不执行的字段被放行），
    默认窄 = 把 D288 的接口参数元信息当场判死。让它 `TypeError` 才是要的失败方式。
    """
    widths = (2, MAX_PAIR_LEN) if allow_meta else (2,)
    shape = _SHAPE_WIDE if allow_meta else _SHAPE_NARROW
    if not isinstance(item, (list, tuple)):
        return ["必须是 " + shape + "，实际是 " + type(item).__name__]
    if len(item) not in widths:
        return ["键值对必须是 " + shape + " 形式"]
    if not all(isinstance(x, str) for x in item):
        return ["每一项必须是字符串，实际含 " + "/".join(
            sorted({type(x).__name__ for x in item if not isinstance(x, str)}))]
    if len(item) == MAX_PAIR_LEN:
        if item[2] not in ("0", "1"):
            return ['键值对第三位（必填）必须是 "1" 或 "0"，实际是 ' + repr(item[2])]
        if len(item[3]) > DESC_LIMIT:
            return ["参数描述最长 " + str(DESC_LIMIT) + " 字，实际 "
                    + str(len(item[3])) + " 字"]
    return []
