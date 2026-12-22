"""断言引擎（§7.1 类型全集）：纯函数，无 IO；单条断言任何意外归一为失败行，绝不让执行核 500。

script 断言自 1B 起真求值（§8.5 受限沙箱），variables 只读传入：要改场景变量请用 script
步骤而不是断言——断言的职责是判定，不承担状态写入，避免「断言顺便改环境」这种查不出来的耦合。"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any

from lxml import etree

from app.shared.jsonpath import JsonPathMissing, jsonpath_get
from app.shared.sandbox import DEFAULT_TIMEOUT_S, run_script

Q = chr(34)  # 双引号常量，供少量字符串拼接处使用

# §7.1 断言类型全集；环境级全局断言复用同一张词表（env 写侧 422 校验用）。
ASSERTION_TYPES: tuple[str, ...] = (
    "status_code",
    "json_path_equals",
    "body_contains",
    "regex",
    "header_exists",
    "response_time_lt",
    "script",
    "xpath",
)

# D539 JSONPath 值断言比较符（对齐 MS JSONPathAssertion 的 7 档 option，缺省 = equals 兼容老数据）。
# 词表与前端 web/src/api/req.ts 的 ASSERT_COMPARATORS 由 assertionComparators.contract.test.ts 钉同源。
ASSERT_COMPARATORS: tuple[str, ...] = ("equals", "contains", "not_contains", "not_equals", "gt", "lt", "regex")


def assertion_config_problems(items: Any) -> list[str]:
    """环境/场景全局断言配置的入库校验；与 _eval_one 的必填口径同源。

    返回问题列表（空 = 合法），不抛异常——调用方统一转 422。
    """
    if items is None:
        return []
    if not isinstance(items, list):
        return ["assertions 必须是数组"]
    problems: list[str] = []
    for i, a in enumerate(items):
        if not isinstance(a, dict):
            problems.append("assertions[" + str(i) + "] 必须是对象")
            continue
        t = a.get("type")
        if t not in ASSERTION_TYPES:
            problems.append("assertions[" + str(i) + "].type 不支持：" + repr(t))
            continue
        if "enabled" in a and not isinstance(a["enabled"], bool):
            problems.append("assertions[" + str(i) + "].enabled 必须是布尔值")
        # comparator 缺省/None 都按 equals（老数据不带这个键）；空串不在词表里，也要判非法。
        cmp = a.get("comparator")
        if cmp is not None and cmp not in ASSERT_COMPARATORS:
            problems.append("assertions[" + str(i) + "].comparator 不支持：" + repr(cmp))
        exp = a.get("expected")
        if t in ("status_code", "json_path_equals", "body_contains") and exp is None:
            problems.append("assertions[" + str(i) + "]（" + str(t) + "）缺 expected")
        elif t in ("regex", "header_exists") and (not isinstance(exp, str) or not exp.strip()):
            problems.append("assertions[" + str(i) + "]（" + str(t) + "）expected 必须是非空字符串")
        elif t == "response_time_lt" and exp is None and a.get("timeout_ms") is None:
            problems.append("assertions[" + str(i) + "]（response_time_lt）缺 expected/timeout_ms 阈值")
        elif t == "script" and (not isinstance(a.get("code"), str) or not a["code"].strip()):
            problems.append("assertions[" + str(i) + "]（script）缺 code 正文")
        elif t == "xpath" and (not isinstance(a.get("path"), str) or not a["path"].strip()):
            problems.append("assertions[" + str(i) + "]（xpath）缺 path 表达式")
    return problems


@dataclass
class ResponseView:
    status: int
    headers: dict[str, str]  # 键已小写
    body_text: str | None
    elapsed_ms: int


def _num(x: Any) -> Any:
    if isinstance(x, (int, float)) and not isinstance(x, bool):
        return float(x)
    if isinstance(x, str):
        try:
            return float(x)
        except ValueError:
            return x
    return x


def _eq(actual: Any, expected: Any) -> bool:
    if actual == expected:
        return True
    na, ne = _num(actual), _num(expected)
    return type(na) is type(ne) and na == ne


def _text_of(value: Any) -> str:
    """比较符做字符串运算时的取值口径：照 MS DocumentUtils.objectToString 的常用档位。

    None → "null"、布尔小写、dict/list 走紧凑 JSON（Gson 无空格）。差异登记：Java 的 List.toString
    是 `[a, b]`（无引号、带空格），这里统一走 JSON——含中文、含引号的元素在 Java 侧本来就不可
    直读；数组上的 contains 只在标量路径上承诺等价。数字用 Python str（1.0 → "1.0"）。"""
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return str(value)


def _compare_values(actual: Any, expected: Any, comparator: str) -> tuple[bool, str | None]:
    """json_path_equals 的比较符求值 → (passed, error)。

    equals / not_equals 复用 _eq（'0'==0 数字归一，老语义不能因 D539 变）；gt/lt 照 MS 用十进制
    比较（Decimal(str) 避免 float 二进制误差把 0.1+0.2 那一类判歪）；regex 照 MS 的
    Pattern.matches() = 整串匹配（re.fullmatch，不是 search）。无法比较是求值错误，归 error。"""
    if comparator == "equals":
        return _eq(actual, expected), None
    if comparator == "not_equals":
        return not _eq(actual, expected), None
    if comparator in ("contains", "not_contains"):
        hit = _text_of(expected) in _text_of(actual)
        return (hit if comparator == "contains" else not hit), None
    if comparator in ("gt", "lt"):
        left, right = _text_of(actual), _text_of(expected)
        try:
            a_dec, e_dec = Decimal(left), Decimal(right)
            if not (a_dec.is_finite() and e_dec.is_finite()):
                # Java BigDecimal 不认 Infinity/NaN，照它「比较失败 → false」而不是让 IEEE 特殊值判过。
                raise InvalidOperation
            passed = a_dec > e_dec if comparator == "gt" else a_dec < e_dec
        except InvalidOperation:
            return False, "比较符 " + comparator + " 需要数值，无法比较：" + left[:80] + " 与 " + right[:80]
        return passed, None
    if comparator == "regex":
        pattern = "" if expected is None else _text_of(expected)
        try:
            return re.fullmatch(pattern, _text_of(actual)) is not None, None
        except re.error as e:
            return False, "正则写法不合法：" + str(e)
    return False, "不支持的比较符：" + repr(comparator)


def _row(a: dict, passed: bool, actual: Any = None, error: str | None = None) -> dict:
    row = {"type": a.get("type"), "passed": passed, "expected": a.get("expected"),
           "actual": actual, "error": error}
    # 回显 path：一个接口挂多条 jsonpath 断言时，结果卡得能看出是哪条在说话
    if a.get("path"):
        row["path"] = a["path"]
    return row


def _eval_one(a: dict, resp: ResponseView, variables: dict[str, Any] | None) -> dict:
    t = a.get("type")
    exp = a.get("expected")
    if t == "status_code":
        # D173：两个前端编辑器一个存 Number 一个存字符串，'200' 对 200 必须判过——
        # 与 json_path_equals 同一套 _eq 数字归一（'abc' 对 200 仍判不过）。
        return _row(a, _eq(resp.status, exp), resp.status)
    if t == "json_path_equals":
        comparator = a.get("comparator")
        if comparator is None:
            comparator = "equals"  # 缺键 = 老数据 = equals，不许把老断言判歪
        if comparator not in ASSERT_COMPARATORS:
            return _row(a, False, None, "不支持的比较符：" + repr(comparator))
        try:
            doc = json.loads(resp.body_text) if resp.body_text else None
        except (ValueError, TypeError):
            return _row(a, False, None, "响应不是合法 JSON，无法按 jsonpath 断言")
        try:
            actual = jsonpath_get(doc, a.get("path") or "$")
        except JsonPathMissing as e:
            return _row(a, False, None, str(e))
        passed, error = _compare_values(actual, exp, comparator)
        return _row(a, passed, actual, error)
    if t == "body_contains":
        return _row(a, str(exp) in (resp.body_text or ""), (resp.body_text or "")[:200])
    if t == "regex":
        # expected=正则正文；path 可选——给了先按 JSONPath 取字段再匹配，不给匹整份 body_text。
        # 已知风险（登记，不做半成品拦截）：re 无超时，灾难性回溯的写法（如 (a+)+b 配长文本）
        # 会拖住这一条求值。script 断言有 §8.5 沙箱时限兜底，regex 一期没有等价物；
        # signal/线程包装是半成品（跨平台/事件循环都有坑），宁可留账不偷偷上。
        pat = exp if isinstance(exp, str) else ("" if exp is None else str(exp))
        try:
            rx = re.compile(pat)
        except re.error as e:
            return _row(a, False, None, "正则写法不合法：" + str(e))
        if a.get("path"):
            try:
                doc = json.loads(resp.body_text) if resp.body_text else None
            except (ValueError, TypeError):
                return _row(a, False, None, "响应不是合法 JSON，无法按 jsonpath 断言")
            try:
                val = jsonpath_get(doc, str(a["path"]))
            except JsonPathMissing as e:
                return _row(a, False, None, str(e))
            text = val if isinstance(val, str) else json.dumps(val, ensure_ascii=False)
        else:
            text = resp.body_text or ""
        hit = rx.search(text)
        return _row(a, hit is not None, hit.group(0)[:120] if hit else text[:200])
    if t == "header_exists":
        return _row(a, str(exp).lower() in resp.headers, sorted(resp.headers)[:20])
    if t == "response_time_lt":
        limit = exp if exp is not None else a.get("timeout_ms")
        if limit is None:
            return _row(a, False, resp.elapsed_ms, "response_time_lt 缺少阈值（expected/timeout_ms）")
        return _row(a, resp.elapsed_ms < limit, resp.elapsed_ms)
    if t == "script":
        code = a.get("code")
        if not isinstance(code, str) or not code.strip():
            # 缺正文要在这一层说清楚，不能让执行核因为 KeyError 整条 500
            return _row(a, False, None, "script 断言缺少 code 正文，无法求值")
        view = {"status": resp.status, "headers": resp.headers, "body": resp.body_text,
                "elapsed_ms": resp.elapsed_ms}
        ms = a.get("timeout_ms")
        # 复用断言已有的 timeout_ms 字段做单条脚本上限；不传走 §8.5 默认 5s
        timeout_s = (ms / 1000) if isinstance(ms, (int, float)) and ms > 0 else None
        # 显式传「默认值本身」而不是 `**({} if None else {...})`：后者让 mypy 无法
        # 判断这个值会落到哪个形参，对 run_script 的每个关键字形参各报一次。
        # 传 DEFAULT_TIMEOUT_S 与省略该参数完全等价（它就是 run_script 的默认值）。
        res = run_script(code, ctx_vars=variables or {}, last_response=view,
                         timeout_s=DEFAULT_TIMEOUT_S if timeout_s is None else timeout_s)
        if res.ok:
            return _row(a, True, "脚本通过" + ("（日志 " + str(len(res.logs)) + " 行）" if res.logs else ""))
        err = str(res.error)[:600]
        if res.logs:
            err += " ｜脚本日志: " + " / ".join(res.logs)[:400]
        return _row(a, False, None, err)
    if t == "xpath":
        # D355：表达式落在 path 字段（与 json_path_equals 同位置，前端两处编辑器共用同一行形状）。
        expr = a.get("path")
        if not isinstance(expr, str) or not expr.strip():
            return _row(a, False, None, "xpath 断言缺少表达式：表达式写在 path 字段里")
        if not resp.body_text:
            return _row(a, False, None, "响应体为空，无法按 xpath 断言")
        try:
            # body_text 是 str，而带 `<?xml ... encoding=...?>` 的 str 会被 lxml 直接拒
            # （ValueError），所以编成 utf-8 交给解析器；不改写声明也不按声明换编码再编
            # （那是第二个编码真值源，失败方式是静默乱码）。resolve_entities=False 挡不住
            # XXE——lxml 默认就不读外部实体，它的作用是钉死默认值，防后来者为「回显是空串」打开它。
            tree = etree.fromstring(resp.body_text.encode("utf-8"),
                                    parser=etree.XMLParser(resolve_entities=False))
        except (etree.XMLSyntaxError, ValueError) as e:
            # 提示放后缀而不是括在「XML」后面：括号里写「HTML 不支持」会在放大上限
            # 触发时把原因说错（HTML 只是最常见的一种）
            return _row(a, False, None, "响应不是可解析的 XML：" + str(e)[:160]
                        + " ｜xpath 断言只支持 XML，HTML 正文请改用正则或响应包含")
        try:
            got = tree.xpath(expr)
        except etree.XPathError as e:
            return _row(a, False, None, "XPath 写法不合法：" + str(e)[:160])
        vals: list[Any] = []  # 混装 str|float，注释放宽：否则首个 append 把 vals 钉成 list[str]
        for g in (got if isinstance(got, list) else [got]):
            if isinstance(g, bool):
                vals.append("true" if g else "false")
            elif isinstance(g, (int, float)):
                vals.append(float(g))
            elif isinstance(g, str):
                vals.append(g)
            else:
                vals.append(etree.tostring(g, encoding="unicode"))
        if exp is None or exp == "":
            return _row(a, len(vals) > 0, (", ".join(str(v) for v in vals))[:200] or None)
        # 变量名与 regex 分支的 `hit`（Match|None）分开：同名会让 mypy 把 any() 的
        # bool 当成给 Match 变量重新赋值，报两条假错。
        matched = any(_eq(v, exp) or (v in ("true", "false") and v == str(exp).strip().lower())
                      for v in vals)
        return _row(a, matched, (", ".join(str(v) for v in vals))[:200])
    return _row(a, False, None, "未知断言类型: " + str(t))


def prune_rows(rows: list | None) -> list[dict]:
    """断言配置行的**入库口径**：丢掉值为 None 的键，其余逐字保留（含顺序）。

    为什么必须有它：断言编辑器的行是 `Partial<Assertion>`（`web/src/api/req.ts`），切类型
    会把上一类型的载荷键显式清零（`PropsPanel.tsx` / `RequestEditor.tsx`，防旧 `code`
    跟着 `status_code` 存进去），所以发上来的行天然带 `code: null` / `timeout_ms: null`。
    api_case 侧一直有 `model_dump(exclude_none=True)` 兜着（`api_test/case_services.py:48`），
    场景的 `common_assertions` 是 `list[dict[str, Any]]` 原样落 JSON——同一种断言在两张表里
    长得不一样，「保存 → GET 原样」这条资产往返就漏了（D77/D78 之后由门禁⑦ e2e 撞出来）。

    None 不落存储位与读取侧的缺省语义严格等价，所以老数据零迁移：`enabled` 认的就是
    「缺键/None/true 都算启用」（见 `evaluate` 的 D78 说明），`timeout_ms` / `path` /
    `expected` 的读取方全部 `.get()` 且 None 与缺键同路。**唯一必须显式留存的假值是
    `enabled: False`**——它是 D78 唯一有语义的关闭位，被顺手丢掉就等于把用户关掉的断言
    重新打开，比多存一个 null 严重得多，因此这里只按值筛 None、不碰 False。
    """
    return [{k: v for k, v in dict(r).items() if v is not None} for r in rows or []]


def evaluate(assertions: list[dict], resp: ResponseView, *,
             variables: dict[str, Any] | None = None) -> list[dict]:
    """variables 只读：script 断言能读 ctx.vars，但写不回执行上下文。

    enabled 语义（D78）：只有显式 `enabled is False` 的行跳过执行、**不产结果行**；
    缺键/None/true 都视为启用——老数据不带这个键，必须照旧执行（向后兼容唯一正确解）。
    选「不出现」而非「出现但标未启用」：结果行的 passed 是各判定口径
    （RunResult.passed / handlers 的 all(passed)）直接吃的输入，给未执行行填
    passed=True 会让报告画出一个「查过且通过」的假绿——比不出现更骗人。
    执行顺序 = 数组顺序（含 enabled 行按原相对顺序），这就是断言「排序」的全部语义。"""
    out = []
    for a in assertions or []:
        if a.get("enabled") is False:
            continue
        try:
            out.append(_eval_one(a, resp, variables))
        except Exception as e:  # noqa: BLE001 断言引擎任何意外都归一为失败行
            out.append(_row(a, False, None, type(e).__name__ + ": " + str(e)[:180]))
    return out
