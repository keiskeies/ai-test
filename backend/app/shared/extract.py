"""提取器（D356）：从一次响应里按声明取变量 —— 场景 extract 步骤与接口用例共用同一份实现。

为什么住 `app/shared/` 而不是留在 `scenario/engine/handlers.py`：
接口用例（api_test）与场景引擎（scenario）**都在 import-linter 契约 1 的 independence 清单里**，
两者横向 import 会直接把那条契约判破。执行核（execution）也不许认识领域模块（契约 4）。
⇒ 两侧唯一都能正向到达的层就是 shared。搬过来之后 handlers 只做「StepOutcome 的形状」，
取值的口径（三来源、取不到就报错、一律 str）只有一份。

三来源与 `cookie`/`url` 的缺席口径见 `EXTRACT_SOURCES`；「取不到就当空串」的宽容刻意不做
（沿用 h_extract 的裁定，台账 §143.3）：提取失败通常意味着上游换了字段，静默给空值会让
后面每一步都拿着空 token 去跑，报错时报在第三步第四节。
"""
from __future__ import annotations

import json
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from lxml import etree

from app.shared.jsonpath import JsonPathMissing, jsonpath_get

# 提取来源词表：D348/B11。cookie/url 有意缺席——响应对象上没有它们（cookie 在 ctx.cookies，
# url 在渲染前的请求里），硬接要先定语义，那是分叉不是补分支。
# **移动注意**：本行字面量的形状被 `web/src/api/extractSources.contract.test.ts` 按正则抠
# （`^EXTRACT_SOURCES[^=]*=\s*\(([^)]*)\)`），换文件要同步改那份测试的抓取路径。
EXTRACT_SOURCES: tuple[str, ...] = ("last_response", "header", "status")

# D540：`from=last_response` 时的表达式类型（对齐 MS 的 Regex / JSONPath / XPath 三档）。
# 缺省/空 = jsonpath（老数据没有这个键，必须照旧按 JSONPath 解释）。
# **移动注意**：本行字面量被 `web/src/api/extractExprTypes.contract.test.ts` 按正则抠，
# 换文件要同步改那份测试的抓取路径。
EXTRACT_EXPR_TYPES: tuple[str, ...] = ("jsonpath", "regex", "xpath")


class ExtractMissing(Exception):
    """提取规则取不到值（来源非法、头不存在、响应体不合法都归这一类）。"""


def stringify(value: Any) -> str:
    """进 vars 的值一律 str（T6 口径）；dict/list 用 ensure_ascii=False 保中文（勘误⑥）。"""
    if isinstance(value, str):
        return value
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    return str(value)


def _as_doc(resp: Mapping) -> Any:
    """响应快照的 body → 可 jsonpath 的文档。不是 JSON 就明说，别静默给 None。"""
    body = resp.get("body")
    if body is None:
        return None
    if isinstance(body, (dict, list)):
        return body
    try:
        return json.loads(body)
    except (ValueError, TypeError):
        raise JsonPathMissing("响应体不是合法 JSON，无法按路径提取") from None


def _body_text(resp: Mapping) -> str:
    """响应体原文：regex / xpath 按原文字符串匹配（不再经过 JSON 解析）。"""
    body = resp.get("body")
    if body is None:
        return ""
    if isinstance(body, str):
        return body
    if isinstance(body, (dict, list)):
        return json.dumps(body, ensure_ascii=False)
    return str(body)


def _regex_value(resp: Mapping, expr: Any) -> Any:
    r"""正则提取（D540）：`re.search` 第一处命中；有捕获组取第 1 组，否则取整个命中。

    MS RegexExtractor 的缺省 template 是 `$1$`（第 1 个捕获组）、`$0$` 是整个命中——
    这里就按这个缺省：`token=(\w+)` 取 `token` 后面的值，`abc-\d+` 取整段。
    可选组存在但本次没参与匹配时（group(1) is None）退回整个命中，别把 None 当值。
    """
    pattern = "" if expr is None else str(expr)
    if not pattern.strip():
        raise ExtractMissing('from="last_response" 时 expr 不能为空')
    try:
        rx = re.compile(pattern)
    except re.error as e:
        raise ExtractMissing("正则写法不合法：" + str(e)) from None
    m = rx.search(_body_text(resp))
    if m is None:
        raise ExtractMissing("正则 " + pattern + " 未匹配到内容")
    if rx.groups >= 1 and m.group(1) is not None:
        return m.group(1)
    return m.group(0)


def _xpath_value(resp: Mapping, expr: Any) -> Any:
    """XPath 提取（D540）：XML 解析口径与 xpath 断言同源（D355），多条命中取第一条。

    标量提取只能给一个值：`//order/@id` 命中多个时取第一个（不是逗号拼成一串），
    要全量请改用断言。结果是节点的用 `etree.tostring` 原样回显 XML。
    """
    text = "" if expr is None else str(expr)
    if not text.strip():
        raise ExtractMissing('from="last_response" 时 expr 不能为空')
    body = _body_text(resp)
    if not body.strip():
        raise ExtractMissing("响应体为空，无法按 xpath 提取")
    try:
        # 与 assertions.py 的 xpath 分支同口径：编成 utf-8 交给解析器（带 encoding 声明的
        # str 会被 lxml 拒），resolve_entities=False 钉死「不读外部实体」。
        tree = etree.fromstring(body.encode("utf-8"), parser=etree.XMLParser(resolve_entities=False))
    except (etree.XMLSyntaxError, ValueError) as e:
        raise ExtractMissing("响应不是可解析的 XML：" + str(e)[:160]
                             + " ｜xpath 提取只支持 XML，HTML 正文请改用正则") from None
    try:
        got = tree.xpath(text)
    except etree.XPathError as e:
        raise ExtractMissing("XPath 写法不合法：" + str(e)[:160]) from None
    vals = got if isinstance(got, list) else [got]
    if not vals:
        raise ExtractMissing("XPath " + text + " 没有匹配到内容")
    g = vals[0]
    if isinstance(g, bool):
        return "true" if g else "false"
    if isinstance(g, (int, float)):
        return float(g)
    if isinstance(g, str):
        return g
    return etree.tostring(g, encoding="unicode")


def extract_value(resp: Mapping, src: Any, expr: Any, expr_type: Any = None) -> Any:
    """按 `from` 从响应里取值；取不到抛 `ExtractMissing`，文案点名来源与目标。

    `resp` 的键是 `status` / `headers` / `body`（= `_resp_view` 与引擎 `_response_view`
    共用的那份「last_response 形状」，不是 ResponseView，也不是 httpx.Response）。

    非法来源必须**响亮报错**而不是当成 body JSONPath 悄悄跑——`header` 与 `headers`
    只差一个字母，悄悄跑会给出一个「取到了但值是空」的结论。

    D540：`expr_type` 只在 `from=last_response` 时生效（None/"" = jsonpath，老数据同形）；
    regex / xpath 的取法分别见 `_regex_value` / `_xpath_value`。未知类型同样响亮报错。
    """
    if src in (None, "", "last_response"):
        if expr_type in (None, ""):
            kind = "jsonpath"
        elif isinstance(expr_type, str) and expr_type in EXTRACT_EXPR_TYPES:
            kind = expr_type
        else:
            raise ExtractMissing("提取表达式类型 " + repr(expr_type) + " 不支持，可选："
                                 + " / ".join(EXTRACT_EXPR_TYPES))
        if kind == "jsonpath":
            try:
                return jsonpath_get(_as_doc(resp), str(expr))
            except JsonPathMissing as e:
                raise ExtractMissing("表达式 " + str(expr) + " 取不到值（" + str(e) + "）") from None
        if kind == "regex":
            return _regex_value(resp, expr)
        return _xpath_value(resp, expr)
    if src == "header":
        name = str(expr or "").strip().lower()
        if not name:
            raise ExtractMissing('from="header" 时 expr 要写响应头名（如 X-Trace-Id）')
        headers = resp.get("headers") or {}
        if name not in headers:
            raise ExtractMissing("响应头 " + str(expr) + " 不存在，本响应有："
                                 + "、".join(sorted(headers)[:20]))
        return headers[name]
    if src == "status":
        status = resp.get("status")
        if status is None:
            raise ExtractMissing("响应里没有 status 可取")
        return status
    raise ExtractMissing("提取来源 " + repr(src) + " 不支持，可选："
                         + " / ".join(EXTRACT_SOURCES)
                         + "（expr 在 header 时是头名、status 时忽略）")


@dataclass
class ExtractOutcome:
    """一批规则的结论：`vars` 交给调用方回写，`rows` 交给报告回显。

    `stopped_at` 是首条失败的规则下标（None = 全过）。失败即停，所以 `rows` 里
    `[stopped_at]` 那行是唯一的失败行，它之后一条都不该存在——存在就是判定漏了闸。
    """

    vars: dict[str, str] = field(default_factory=dict)
    rows: list[dict] = field(default_factory=list)
    stopped_at: int | None = None

    @property
    def ok(self) -> bool:
        return self.stopped_at is None


def _row(rule: Mapping, passed: bool, value: Any, error: str | None) -> dict:
    src = str(rule.get("from") or "last_response")
    row = {"type": "extract", "scope": "extract", "var": str(rule.get("var") or ""),
           "from": src, "path": str(rule.get("expr") or ""), "expr": rule.get("expr"),
           "expected": "从 " + src + " 取 " + str(rule.get("var") or ""),
           "actual": None if error else stringify(value),
           "value": None if error else stringify(value),
           "passed": passed, "error": error}
    if src == "last_response":
        # D540：证据行带上本次用的表达式类型（老数据的默认值也显式写出，读报告能区分）
        row["expr_type"] = str(rule.get("expr_type") or "jsonpath")
    return row


def extract_response(rules: Any, resp: Mapping) -> ExtractOutcome:
    """按顺序跑一批提取规则；首条取不到就停，把「哪条、凭什么、差在哪」原话交出去。

    规则形状：`{var, expr, from}`（from 缺省 = last_response）。
    非 Mapping 的规则行 = 数据坏了，同样按失败行说清楚，不 `KeyError` 炸穿调用方。
    """
    out = ExtractOutcome()
    for idx, rule in enumerate(rules or []):
        if not isinstance(rule, Mapping):
            out.rows.append({"type": "extract", "scope": "extract", "var": "", "from": "",
                             "path": "", "passed": False,
                             "expected": "提取规则必须是对象（含 var 与 expr）",
                             "actual": None,
                             "error": "提取规则必须是对象（含 var 与 expr），收到 "
                                      + repr(rule)[:60]})
            out.stopped_at = idx
            return out
        var = str(rule.get("var") or "")
        if not var:
            out.rows.append(_row(rule, False, None, "提取规则缺少 var（要写回变量表的什么名字）"))
            out.stopped_at = idx
            return out
        try:
            value = extract_value(resp, rule.get("from"), rule.get("expr"), rule.get("expr_type"))
        except ExtractMissing as e:
            out.rows.append(_row(rule, False, None, "提取失败：变量 " + var + " —— " + str(e)))
            out.stopped_at = idx
            return out
        out.vars[var] = stringify(value)
        out.rows.append(_row(rule, True, value, None))
    return out


def apply_extractors(result: Any, extractors: Any) -> dict[str, str]:
    """把用例的提取器作用在一次 `RunResult` 上：写 `result.extracted` + 追加证据行 + 交回变量。

    三件事必须同时发生，缺任何一件这条腿就没有取证价值：
    - **变量**（返回值）：腿 B 靠它把值送回场景上下文；
    - **`result.extracted`**：单接口调试/运行的响应字段，「提取到了什么」直接可见；
    - **断言表里的证据行**（`scope="extract"`）：`save_run` 只把 `result.assertions`
      落进 `run_record.assertions`，报告页读的就是那一列 —— 不追加进去，
      历史里就看不见提取，「回显」只剩下当场那一次响应。

    没有提取器时**一律不动**（`extracted` 保持 None、断言表原样返回）：老用例的
    请求/响应快照必须逐字不变，否则「资产往返」那条门会因为我新增的字段而红。
    失败追加的是失败行（不是异常）——响应已经拿到了，把它丢掉等于销毁证据。

    任一条失败 ⇒ `extracted` 是空字典（成功的几条也不写）。这与 h_extract 的既有口径
    一致：变量表要么按这份声明成套更新，要么保持原值。半途写回会让后续步骤一半读新
    一半读旧，而报告只会显示「提取到了两个变量」。
    """
    if not extractors:
        return {}
    view = {"status": getattr(result, "status", None),
            "headers": getattr(result, "headers", None) or {},
            "body": getattr(result, "body_text", None)}
    out = extract_response(extractors, view)
    result.extracted = dict(out.vars) if out.ok else {}
    result.assertions = list(getattr(result, "assertions", None) or []) + out.rows
    return dict(out.vars) if out.ok else {}
