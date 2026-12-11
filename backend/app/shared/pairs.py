"""键值对（headers / query params）的形状口径。

为什么单独成模块（台账 §210.13）：同一份词表曾有**两份手抄且已经漂了**——
`api_test/schemas.py:23 check_pairs` 认 2 元与 4 元（D288 加了「必填/描述」两位），
`performance/schemas.py:25 check_pairs` 只认 2 元。两份同名函数从出生起就没打过照面，
没有任何一条测试同时读它们。本模块是 D378 建起来的权威，D379 已把前两份并成薄包装
（只剩宽度参数不同），执行侧的读法则由 D490 收进 `pair_kv`。

口径本身：两元 `["key","value"]`，宽端还可以四元 `["key","value","1|0","描述"]`；
逐项必须是 str，四元的第三位只能是 "1"/"0"、第四位最长 500 字。执行层只读前两位
（统一走下面的 `pair_kv`），多出来的两位是**给界面的元信息**，不是要发出去的头。

宽度按**字段**声明（`allow_meta`，无默认值），不按模块盖章：
- `headers` 窄（2 元）：场景的 `graph.validate` 与 perf 的 `check_pairs` 都声明 `allow_meta=False`。
- `params` 宽（2 或 4 元）：`api_test`（`schemas.py` 对 params+headers 用同一个宽校验，
  「必填/描述」两列由 D288 落在这里，前端确实在填）与场景的 `http_direct.config.params`
  共用同一条执行路径。⇒ 宽窄的分界不是「哪个模块」，而是「哪个字段被谁消费」。
  同模块内 headers/params 一宽一窄是本口径的形状，不是不一致。

【窄的理由换过一刀，别照抄旧句】D490 之前这两处窄是**被读侧逼出来的**——`handlers._apply_headers`
把整对解包成两位（4 元当场 `ValueError`），perf 写死 `if len(h) == 2`（4 元静默消失）。
现在所有发送口都走 `pair_kv`，读侧对宽度**失明**了，所以那两句理由已经过期。窄仍然窄，
但理由变成两条自己的话：
- **perf 保持窄**：裁定在台账 §210.15.1（收盘七十），perf 的词表只承诺名与值；转压测那一头
  把宽端整理成两元并写进 `ConvertDiscard`（D490），不是靠读侧丢。
- **场景 headers 保持窄**：`web/src/scene/` 没有 headers 编辑器，更没有元信息列 ⇒ 宽端在场景端
  没有消费方。没有消费方的宽度不放行（复刻 D378 的路线正是「先放行再发现没人读」）。

与两个 `check_pairs` 的区别是刻意的：那两个是 pydantic 校验器，用 `raise ValueError`；
`pair_problems` 服务于「对任何输入都不抛异常」的 `graph.validate()`（step_graph 是用户自由 JSON，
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


def pair_kv(item: Any) -> tuple[str, str]:
    """按键值对词表的读法取前两位（执行侧唯一读法）。

    为什么执行层不许写 `for k, v in pairs` 或 `if len(p) == 2`：词表的宽端比二元长，
    而这两写法对宽端的反应是**两种不同的错**——解包当场 `ValueError: too many values
    to unpack`（500），长度过滤则把这一对**静默丢掉**、请求照发照报成功（D378 那个洞）。
    这两句不是假设：D490 开工前实测过四个活体（`handlers._apply_headers` 与 `ws_exec.ws_roundtrip`
    解包炸 500、perf 的 `_build_request_kwargs` 与 `executor_map._request_kwargs` 让
    `["X-A","1","1","描述"]` 这个头凭空消失），四个都改成走本函数。多出来的槽位是给界面的元信息，
    执行只读前两位——那就按这个口径读，宽度归宽度校验管（`pair_problems`）。

    少于两位不是「窄一点的键值对」，是压根不成对：抛，不读成「名字 + 空值」装成一条合法头
    （宁抛不装绿的 D157 口径；`dict((k, v) for ...)` 原来也会抛，这里不能悄悄把它读没）。
    """
    if not isinstance(item, (list, tuple)) or len(item) < 2:
        raise ValueError("键值对至少要有名和值两位，实际是 " + repr(item)[:60])
    return str(item[0]), str(item[1])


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
