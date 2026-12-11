"""键值对（headers / query params）的形状口径。

为什么单独成模块（台账 §210.13）：同一份词表曾有**两份手抄且已经漂了**——
`api_test/schemas.py:23 check_pairs` 认 2 元与 4 元（D288 加了「必填/描述」两位），
`performance/schemas.py:25 check_pairs` 只认 2 元。两份同名函数从出生起就没打过照面，
没有任何一条测试同时读它们。本模块是 D378 建起来的权威，D379 已把前两份并成薄包装
（只剩宽度参数不同），执行侧的读法则由 D490 收进 `pair_kv`。

口径本身（宽度只能是 2、4 或 5，逐项必须是 str）：
- 2 元 `["key","value"]`：窄端的形状，也是宽端「一个元信息都没填」时的形状。
- 4 元 `["key","value","1|0","描述"]`：第三位 = 必填，第四位最长 500 字 —— D288 的界面元信息。
- 5 元 `[…,"描述","1|0"]`：第五位 = 这一行的**启用开关**，`"0"` = 用户关掉了它（D491，对齐 MS
  参数表每行的开关）。缺省（只有 2/4 位）就是启用，与断言的 `enabled: bool = True` 同一约定；
  写侧**只在关掉时才长第五位**，所以「启用」在库里有两种写法（4 元与第五位为 "1" 的 5 元），
  而读的口径只有一个：**只有 `"0"` 算关**（`pair_enabled`）。尾随默认值一律省略，
  于是同一份语义只有一种存储形状，`变更记录` 的 diff 不会因为改版式而噪声一片。

执行层只读前两位（`pair_kv`）并按第五位决定这一行发不发（`pair_rows`），多出来的槽位都是
**给界面的元信息**，不是要发出去的东西。写侧的对应物是 `pair_wide`：外部来源（导入器读到
`required` / `description` / 我们自己的 `x-tp-disabled`）要落成键值对时只许走它（D492）。

宽度按**字段**声明（`allow_meta`，无默认值），不按模块盖章：
- `headers` 窄（只认 2 元）：场景的 `graph.validate` 与 perf 的 `check_pairs` 都声明 `allow_meta=False`。
- `params` 宽（2 / 4 / 5 元）：`api_test`（`schemas.py` 对 params+headers+path_params 用同一条宽校验，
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

MAX_PAIR_LEN = 5         # 宽端最长：名 + 值 + 必填 + 描述 + 启用
META_PAIR_LEN = 4        # 「有必填/描述、没写启用开关」的形状（D288 交付的就是这一档）
DESC_LIMIT = 500

_SHAPE_NARROW = '["key","value"]'
_SHAPE_WIDE = ('["key","value"] 或 ["key","value","1|0","描述"] '
               '或 ["key","value","1|0","描述","1|0"]')
_WIDTHS_WIDE = (2, META_PAIR_LEN, MAX_PAIR_LEN)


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
    widths = _WIDTHS_WIDE if allow_meta else (2,)
    shape = _SHAPE_WIDE if allow_meta else _SHAPE_NARROW
    if not isinstance(item, (list, tuple)):
        return ["必须是 " + shape + "，实际是 " + type(item).__name__]
    if len(item) not in widths:
        return ["键值对必须是 " + shape + " 形式"]
    if not all(isinstance(x, str) for x in item):
        return ["每一项必须是字符串，实际含 " + "/".join(
            sorted({type(x).__name__ for x in item if not isinstance(x, str)}))]
    if len(item) >= META_PAIR_LEN:
        if item[2] not in ("0", "1"):
            return ['键值对第三位（必填）必须是 "1" 或 "0"，实际是 ' + repr(item[2])]
        if len(item[3]) > DESC_LIMIT:
            return ["参数描述最长 " + str(DESC_LIMIT) + " 字，实际 "
                    + str(len(item[3])) + " 字"]
    if len(item) == MAX_PAIR_LEN and item[4] not in ("0", "1"):
        return ['键值对第五位（启用开关）必须是 "1" 或 "0"，实际是 ' + repr(item[4])]
    return []


def pair_enabled(item: Any) -> bool:
    """这一行启不启用：**只有第五位是 `"0"` 才算关**。

    为什么不写 `item[4] == "1"`：那样「有没有第五位」就变成两种互斥的存储形状，而库里
    D491 之前根本不存在第五位——所有旧行（2 元与 4 元）都会被读成"关掉"，等于一次改版式
    把全仓的键值对全关发不出去。缺省即启用，与断言的 `enabled: bool = True` 同一约定。

    窄端（2 元）与整项不是列表都返回 True：本函数不是校验器，宽度归 `pair_problems` 管；
    在这里抛会把「读一个开关」和「判形状」两件事绑死，而发送口需要在畸形行已被写入门
    拦住的前提下**只问开关**。

    推论（别在此基础上编保证）：**关掉的行必然有 5 位**，所以它不可能"短得读不出名和值"。
    因此下面 `pair_rows` 里"先过滤再取位"这个顺序**不是**"关掉的坏行因此不会抛"的护身符——
    那种形状压根存不出来。它的用处只有一条：将来词表若允许更短的带开关行，语义不用重定。
    """
    if not isinstance(item, (list, tuple)) or len(item) < MAX_PAIR_LEN:
        return True
    return item[4] != "0"


def pair_rows(items: Any) -> list[tuple[str, str]]:
    """执行侧唯一取表读法：跳过关掉的行，剩下的按 `pair_kv` 取前两位。

    为什么不各发送口自己写 `[pair_kv(p) for p in rows]`：那样第五位只是"存得进来"，
    用户关掉一行、请求照发——这正是 D378 登记的反面（填了被丢）的对偶：**关掉了却没停**。
    它与 D490 的读法门是同一族，只是方向相反，所以收在权威里一处，别处只许调用。

    启用却不成对的行照旧抛（`pair_kv` 的宁抛不装绿），本函数不吞它：`items` 为 None/空 → []，
    与原来 `req.get("headers") or []` 的口径一致。
    """
    return [pair_kv(p) for p in (items or []) if pair_enabled(p)]


def pair_wide(key: str, value: str, *, required: bool = False,
              description: str = "", enabled: bool = True) -> list[str]:
    """外部来源（导入 / 导出回读）→ 宽端键值对的唯一写法（D492）。

    与 `pair_problems` 的窄/宽口径同源：**能收外部元信息的入口必须产宽端形状**，且
    只在真的需要时才长宽——规则与前端 `web/src/api/req.ts` 的 `writePair` 逐条对应：
    - 两个元信息都没填 → 两元（`["k","v"]`）。导入"什么都没标"的 OpenAPI 文档若一律写四元，
      每个导入进来的接口都凭空多两位，`变更记录` 的 diff 全是噪声。
    - 只填了必填或描述 → 四元。
    - 只关掉了启用开关 → 五元（先补齐 3/4 位再挂第五位，词表只认 2/4/5）。
    - 既填元信息又关掉开关 → 五元。

    为什么收在权威里而不是 importers 里自己拼一份：这正是 D490 把读法收进 `pair_kv` 的
    同一件事——写侧各拼一份就有第二份词表，而 D492 之前**根本没有写侧**（导入器一律硬写两元，
    所以 `required`/`description` 读进来就被丢掉、关掉的行被导入成开着的）。
    """
    out: list[str] = [str(key), str(value)]
    desc = str(description)
    if required or desc.strip():
        out.extend(["1" if required else "0", desc])
    if not enabled:
        while len(out) < META_PAIR_LEN:
            out.extend(["0", ""])
        out.append("0")
    return out
