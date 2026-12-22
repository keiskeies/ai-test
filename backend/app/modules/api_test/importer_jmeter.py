"""C2 Phase 2.4：JMeter JMX 导入（保真矩阵版）——JMX 是 XML，炸弹面比 JSON 大得多。

**为什么这么解析（安全口径，全部实测钉过，见 c2_import 测试）**：
- lxml 安全解析器：`resolve_entities=False, no_network=True, dtd_validation=False,
  load_dtd=False`——内/外部实体都留在文本里不展开、不联网取 DTD（XXE 双路径实测：
  内部实体与 SYSTEM 外部实体的解析结果都是字面 `&x;`，零展开零外联）。
- str 先 `.encode("utf-8")` 再喂 fromstring：lxml 对带 encoding 声明的 str 直接抛
  ValueError（实测），先编码就没这条路。
- **深度闸 64，设计依据**：GUI 导出的 JMX 实际嵌套 ≤12 层（testPlan>hashTree>tg>
  hashTree>sampler>hashTree>manager>prop 才 8 层），64 = 5 倍余量；更要紧的是
  lxml 自带硬顶 256 层、触顶报 `Excessive depth in document: 256` 这种内部话术——
  64 < 256 保证中文人话错误先到，用户看到的永远是我们写的那句。
- 深度用正则预扫描（不真解析 XML，只数开合标签），所以炸树的输入**到不了**
  lxml 就已经被人话拒绝。
- 体积双保险：service 层粘贴 4MB / URL 2MB，本模块再兜 8MB（直接 import 调用的场景）。

**#{var} → ${var} 转换口径**（写侧门 shared/vars.py 的语法是权威）：
窄尺变量名与「函数(无嵌套括号参数)」两形才转——变量名形状一律用权威的 `IDENT_CORE` 派生，
本文件**不重抄字符类**（重抄就是 D367 S5 扫得到的表外抄本，权威改了这里不会跟着改）。
两形分别命中权威的 `_PAT` 与 `_FUNC_CALL_PAT`，转换后提交门必过；参数里带括号/非法名的（如
`#{__groovy(if(a>b))}`）保留字面 `#{...}`（门只盯 `${`，字面量安全过关），
但逐条 note「执行期不会被替换」——不转换是诚实，偷偷截断才是骗。

分级口径与 importer_postman/importer_har 相同：支持/降级/忽略/拒绝，
会让**条目**消失的一律「拒绝」且逐条进 errors；纯接口之外的面按类别聚合计数。
"""
from __future__ import annotations

import json
import re
from typing import Any

from lxml import etree

from app.modules.api_test.importers import (
    _METHOD_SET,
    ImportItem,
    ParseOutcome,
    _request_obj,
    normalize_path,
)
from app.shared.vars import IDENT_CORE

FIDELITY_MATRIX: dict[str, tuple[str, str]] = {
    "jmeterTestPlan/hashTree": ("支持", "hashTree 的「元素+兄弟hashTree」结构按 JMeter 作用域规则展开"),
    "ThreadGroup": ("支持", "线程组是容器：其下 HTTP 取样器逐条成接口；线程数/ramp-up 是执行参数不是定义，不落库"),
    "ThreadGroup.enabled=false": ("降级", "JMeter 停用开关在 §7.1 无概念位，定义照常导入并 note"),
    "HTTPSamplerProxy": ("支持", "method/path/domain/port/protocol → url；path 里的 query 拆进 params"),
    "HTTPSamplerProxy.method(非7法)": ("拒绝", "§7.1 method 是 7 值 Literal：该取样器整条不落库，但逐条点名方法名报出，绝不静默丢"),
    "HTTPSamplerProxy.enabled=false": ("降级", "同上：定义导入，停用状态不表达"),
    "HTTPSampler.connectTimeout": ("忽略", "建连/读回超时 §7.1 只有一个 timeout_ms 位，读回超时胜出（见下行）"),
    "HTTPSampler.responseTimeout": ("支持", "→ timeout_ms；越界或非数字回落 10000 并 note"),
    "HTTPSampler.postBodyRaw": ("支持", "raw 体：合法 JSON 归 json，否则 text（与 Postman raw 同判据）"),
    "sampler.Arguments(非raw)": ("支持", "POST/PUT/PATCH 的 Args 归 form；GET/DELETE 的 Args 归 query 参数"),
    "HeaderManager": ("支持", "Argument.name/value → §7.1 headers；值里的 #{var} 按转换口径处理"),
    "CookieManager": ("忽略", "JMeter 自动 cookiejar 与 §7.1 无 cookie 概念位同题：会话态不作固定凭据导入"),
    "AuthManager(Basic)": ("支持", "Authorization.type=0 → basic {username,password}"),
    "AuthManager(其它type)": ("忽略", "digest/_ntlm 等执行器无实现（request_auth 只有 basic/bearer）：该作用域按无鉴权导入并逐条 note（接口条目保留）"),
    "CacheManager/Counter等配置元件": ("忽略", "执行引擎侧行为，接口定义没有对应位，聚合计数"),
    "JSR223Sampler/Processor/Assertion": ("拒绝", "BeanShell/Groovy 脚本语义不可自动搬，逐条 note（不静默丢）"),
    "非HTTP取样器(JDBC/Java/TCP/JMS)": ("拒绝", "导入器只产 HTTP 接口定义（api_import_commit 的 §7.1 形状），逐条 note"),
    "CSVDataSet": ("拒绝", "引用本地 csv 文件，服务端不可达，逐条 note"),
    "ResponseAssertion(状态码)": ("支持", "测试字段是 Assertion.response_code 或含位值 2048(Response Code) → status_code 断言"),
    "ResponseAssertion(文本contains)": ("降级", "contains/matches 子集映射为 body_contains（substring 语义），取首个模式并 note"),
    "JSONPathAssertion": ("支持", "path+expected+ASS_OPTION → json_path_equals + comparator（7 档）；ISREGEX 缺省按 JMeter 默认 true 读成 regex；INVERT/EXPECT_NULL/VALIDATE_TARGET 无对应仍 note 后跳过；DOCUMENT 选项拒绝"),
    "DurationAssertion": ("支持", "duration → response_time_lt"),
    "Size/JMESearch/JSR223断言": ("拒绝", "无 §7.1 断言类型对应，逐条 note"),
    "UserDefinedVariables": ("忽略", "JMeter 变量→平台环境变量映射属环境模块职责，导入不越权建变量"),
    "变量占位 #{var}": ("降级", "合法标识符转 ${var}、无嵌套括号的函数转 ${fn(args)}；其余保留字面并逐条 note「执行期不会被替换」"),
    "控制器(Loop/If/Transaction等)": ("降级", "循环/条件语义属场景编排，接口定义不表达；其下取样器照常逐条抽出"),
}

_MAX_CHARS = 8 * 1024 * 1024
_MAX_DEPTH = 64  # 设计依据见模块 docstring：5 倍于 GUI 实测深度，且必须 < lxml 硬顶 256
_IDENT = re.compile(IDENT_CORE)
_FUNC_NO_PAREN = re.compile(IDENT_CORE + r"\([^()]*\)")
_JVAR_PAT = re.compile(r"#\{([^{}]*)\}")
# 预扫描用：开标签/闭标签/自闭合，带引号感知（属性值里的 > 不误判）；不做真解析。
_TAG_PAT = re.compile(r"<(/?)([A-Za-z_:][^\s/>]*)((?:[^>'\"]|\"[^\"']*\"|'[^']*')*?)(/?)>")
# 作用域内认识的「管理器/断言/配置」标签；不认识的走聚合 note，绝不猜。
_SCOPED_TAGS = {
    "HeaderManager", "CookieManager", "CacheManager", "AuthManager", "Arguments",
    "ResponseAssertion", "JSONPathAssertion", "DurationAssertion", "SizeAssertion",
    "JMESearchAssertion", "CSVDataSet", "Cookie",
}


def _scan_max_depth(text: str) -> int:
    """正则预扫描最大嵌套深度——拒绝炸树在 lxml 之前（见 _MAX_DEPTH 依据）。"""
    clean = re.sub(r"<!--.*?-->", " ", text, flags=re.S)
    clean = re.sub(r"<!\[CDATA\[.*?\]\]>", " ", clean, flags=re.S)
    depth = mx = 0
    for m in _TAG_PAT.finditer(clean):
        closing, _tag, _attrs, selfclose = m.groups()
        if closing:
            depth = max(0, depth - 1)
        elif not selfclose:
            depth += 1
            mx = max(mx, depth)
    return mx


# —————————————————————— JMX 小件 ——————————————————————

def _conv_vars(text: str, where: str, errors: list[str]) -> str:
    """JMeter 的 #{var} → 平台 ${var}；转不了的保留字面并逐条 note（矩阵「变量占位」行）。"""
    kept: list[str] = []

    def repl(m: re.Match) -> str:
        inner = m.group(1)
        if _IDENT.fullmatch(inner) or _FUNC_NO_PAREN.fullmatch(inner):
            return "${" + inner + "}"
        kept.append(inner)
        return m.group(0)

    out = _JVAR_PAT.sub(repl, text)
    if kept:
        shown = "、".join("#{" + k[:40] + "}" for k in kept[:3])
        more = f" 等 {len(kept)} 处" if len(kept) > 3 else ""
        errors.append(f"{where}：JMeter 表达式 {shown}{more} 不是平台占位语法（标识符或无嵌套括号的函数才可转），"
                      "按字面导入，执行期不会被替换")
    return out


def _name_of(el: etree._Element, fallback: str) -> str:
    """元件显示名：GUI 导出里 testname 是 **XML 属性**（实测），个别手写件写成子 Prop——两形都认。"""
    return _prop(el, "testname") or (el.get("testname") or "").strip() or fallback


def _prop(el: etree._Element, name: str) -> str | None:  # noqa: SLF001 - lxml 公开类型
    """直接子级 *Prop 里找 name=… 的字符串值（stringProp/elementProp 的 name 属性口径一致）。

    取 itertext() 而不是 .text：实体没展开时 `.text` 会在实体处**截断**（实测
    `Bearer &x; tail` 只剩 `Bearer `），itertext 把未展开实体按字面 `&x;` 拼回来——
    与「实体保持字面」的安全口径同步，值不会悄悄少一截。
    """
    for child in el:
        if child.tag.endswith("Prop") and child.get("name") == name:
            return "".join(child.itertext()).strip()
    return None


def _bool_prop(el: etree._Element, name: str) -> bool:
    return (_prop(el, name) or "").lower() == "true"


def _collection(el: etree._Element, prop_name: str) -> list[etree._Element]:
    """elementProp>collectionProp 或根 collectionProp → elementProp 子项列表。"""
    for child in el:
        if child.tag == "collectionProp" and child.get("name") == prop_name:
            return [x for x in child if x.tag == "elementProp"]
    return []


def _headers_of(el: etree._Element, where: str, errors: list[str]) -> list[list[str]]:
    out: list[list[str]] = []
    for hp in _collection(el, "Headers.headers"):
        nm = _prop(hp, "Header.name")
        if not nm:
            errors.append(f"{where}：HeaderManager 里有缺 Header.name 的条目，已忽略")
            continue
        val = _prop(hp, "Header.value") or ""
        out.append([nm, _conv_vars(val, where, errors)])
    return out


def _auth_of(el: etree._Element, where: str, errors: list[str]) -> dict | None:
    """AuthManager → §7.1 basic auth；digest/NTLM 拒绝并 note（矩阵 AuthManager 两行）。"""
    entries = _collection(el, "AuthManager.auth_list")
    if not entries:
        return None
    first = entries[0]
    mech = (_prop(first, "Authorization.mechanism") or "").lower()
    if not mech:  # 旧版 JMX 用 intProp Authorization.type：0=Basic 1=Digest 2=NTLM
        mech = {"0": "basic", "1": "digest", "2": "ntlm"}.get(_prop(first, "Authorization.type") or "", "")
    if mech not in ("basic", ""):
        errors.append(f"{where}：AuthManager 机制 {mech} 暂不支持导入（执行器只实现 basic/bearer），该作用域按无鉴权处理")
        return None
    if len(entries) > 1:
        errors.append(f"{where}：AuthManager 配了 {len(entries)} 条凭据（多 realm），只导入第一条")
    return {"type": "basic", "config": {"username": _prop(first, "Authorization.username") or "",
                                        "password": _prop(first, "Authorization.password") or ""}}


def _args_of(el: etree._Element) -> list[tuple[str, str, bool]]:
    """sampler 的 HTTPsampler.Arguments → [(name, value, use_equals)]；raw 体时 name 常为空。"""
    for child in el:
        if child.tag == "elementProp" and (child.get("name") or "").endswith("Arguments"):
            out: list[tuple[str, str, bool]] = []
            for ap in _collection(child, "Arguments.arguments"):
                nm = _prop(ap, "Argument.name") or ""
                val = _prop(ap, "Argument.value") or ""
                use_eq = (_prop(ap, "HTTPArgument.use_equals") or "true").lower() != "false"
                if not nm and not use_eq and "=" in val:  # 整串 k=v 的野写法
                    nm, _, val = val.partition("=")
                out.append((nm, val, use_eq))
            return out
    return []


def _assertions_of(elements: list[etree._Element], where: str,
                   errors: list[str]) -> list[dict[str, Any]]:
    """作用域内断言 → §7.1 assertions（矩阵四行：状态码/文本/JSONPath/时长支持，其余拒绝）。

    只吃调用方从本作用域 hashTree 收好的**直接子元素**列表——用 el.iter() 深扫会把
    嵌套控制器里的断言重复算进外层取样器，同一份 JMX 里出现两次同名断言。
    """
    out: list[dict[str, Any]] = []
    for a in elements:
        tag = a.tag.rsplit("}", 1)[-1]
        if tag == "ResponseAssertion":
            field = _prop(a, "Assertion.test_field") or ""
            strings = [s for cp in a.iter("collectionProp") if cp.get("name") == "Asserion.test_strings"
                       for s in ("".join(sp.itertext()) for sp in cp.iter("stringProp"))]  # itertext：同 _prop，防实体截断
            # 测试字段两形都认：GUI 写串名 Assertion.response_code，位值 2048 见旧导出
            if "response_code" in field or "2048" in field or "Response Code" in field:
                codes = [s for s in strings if s.isdigit()]
                if len(codes) == 1:
                    out.append({"type": "status_code", "expected": int(codes[0])})
                else:
                    errors.append(f"{where}：状态码断言期望值 {codes or '空'} 不是单一数字，§7.1 只存单值，已跳过")
            elif strings:
                op = _prop(a, "Assertion.test_type") or ""
                if op[:1] in ("1", "8") or op in ("1", "8"):  # contains/matches 位 → substring 语义够用
                    out.append({"type": "body_contains", "expected": strings[0]})
                    if len(strings) > 1:
                        errors.append(f"{where}：文本断言有 {len(strings)} 个模式，body_contains 只存首个，其余已跳过")
                    if op[:1] == "8":
                        errors.append(f"{where}：正则匹配断言降级为 body_contains（子串语义），正则语义未保留")
                else:
                    errors.append(f"{where}：文本断言 test_type={op}（否定/多模式位）无 §7.1 对应，已跳过")
        elif tag == "JSONPathAssertion":
            path, expected = _prop(a, "JSON_PATH") or "", _prop(a, "EXPECTED_VALUE") or ""
            flags = [n for n in ("INVERT", "EXPECT_NULL", "VALIDATE_TARGET") if _bool_prop(a, n)]
            option = (_prop(a, "ASS_OPTION") or "").strip()
            is_regex_raw = _prop(a, "ISREGEX")
            # JSONPathAssertion.isUseRegex() 缺省就是 true（property 没写时 getPropertyAsBoolean 给 true）——
            # 手写/野 JMX 常常只写 JSON_PATH+EXPECTED_VALUE，MS 也是 option 为空或 REGEX 时设 true。
            is_regex = is_regex_raw is None or is_regex_raw.lower() == "true"
            if flags:
                errors.append(f"{where}：JSONPath 断言带 {'/'.join(flags)} 语义位，§7.1 无对应位，已跳过")
            elif not path:
                pass
            elif option == "DOCUMENT":
                errors.append(f"{where}：JSONPath 断言 option=DOCUMENT（文档校验）§7.1 无对应，已跳过")
            elif option not in ("", "REGEX", "EQUALS", "CONTAINS", "NOT_CONTAINS", "NOT_EQUALS", "GT", "LT"):
                errors.append(f"{where}：JSONPath 断言 option={option!r} 无 §7.1 比较符对应，已跳过")
            elif option not in ("", "REGEX") and is_regex:
                # isUseRegex=true 时 JMeter 直接走正则分支，ASS_OPTION 根本不读——两种写法打架，不猜。
                errors.append(f"{where}：JSONPath 断言 ISREGEX=true 与 option={option} 冲突（JMeter 会按正则执行），已跳过")
            else:
                if option == "REGEX" or (option == "" and is_regex):
                    comparator = "regex"
                else:
                    comparator = option.lower() if option not in ("", "EQUALS") else "equals"
                row: dict[str, Any] = {"type": "json_path_equals", "path": path, "expected": expected}
                # equals 是缺省：不落 comparator 键，equals 行往返仍是原形状（深比无损）。
                if comparator != "equals":
                    row["comparator"] = comparator
                out.append(row)
        elif tag == "DurationAssertion":
            raw = _prop(a, "Duration.value") or ""
            if raw.isdigit() and 1 <= int(raw) <= 120000:
                out.append({"type": "response_time_lt", "timeout_ms": int(raw)})
            else:
                errors.append(f"{where}：时长断言 {raw!r} 缺失或超 §7.1 上限 120000ms，已跳过")
        elif tag in ("JSR223Assertion", "SizeAssertion", "JMESearchAssertion"):
            errors.append(f"{where}：{tag}「{_name_of(a, '未命名')}」无 §7.1 断言类型对应，已跳过（断言未导入）")
    return out


def _sampler_url(el: etree._Element) -> str:
    """HTTPSamplerProxy → 绝对 URL 串（protocol://domain:port/path），{{var}} 占位原样保留。"""
    protocol = (_prop(el, "HTTPSampler.protocol") or "http").rstrip(":").rstrip("/") or "http"
    domain = _prop(el, "HTTPSampler.domain") or ""
    port = _prop(el, "HTTPSampler.port") or ""
    path = _prop(el, "HTTPSampler.path") or "/"
    if not domain and "://" in path:  # path 直接写了全 URL 的导出口径
        return path
    netloc = domain + ((":" + port) if port else "")
    if not path.startswith("/"):
        path = "/" + path
    return f"{protocol}://{netloc}{path}"


def _build_item(el: etree._Element, ctx: dict[str, Any], trail: str) -> ImportItem | None:
    """一个 HTTPSamplerProxy + 作用域上下文（headers/auth/assertions）→ ImportItem。"""
    out: ParseOutcome = ctx["out"]
    errors = out.errors
    name = _name_of(el, "未命名取样器")
    where = f"{trail}{trail and ' / '}{name}"
    if (el.get("enabled") or "true").lower() == "false":
        errors.append(f"{where}：取样器在 JMeter 里被停用（enabled=false），§7.1 无停用开关，定义照常导入")
    method = (_prop(el, "HTTPSampler.method") or "GET").upper()
    if method not in _METHOD_SET:
        errors.append(f"{where}：不支持的 HTTP 方法 {method}，整条已忽略")
        return None
    url = _conv_vars(_sampler_url(el), where, errors)
    rest = url.split("://", 1)[1] if "://" in url else url
    path = normalize_path("/" + rest.split("/", 1)[1].split("?", 1)[0] if "/" in rest else "/")
    headers = list(ctx["headers"])
    auth = ctx["auth"]
    assertions = list(ctx["assertions"])
    # sampler 自己挂的同级管理器（element 后面的兄弟 hashTree）已由调用方合入 ctx；
    # 这里只处理 args/body/timeout。
    args = _args_of(el)
    body: dict[str, Any] | None = None
    params: list[list[str]] = []
    raw_bodies = [a for a in args if not a[0]]
    named = [(a[0], a[1]) for a in args if a[0]]
    if _bool_prop(el, "HTTPSampler.postBodyRaw") and raw_bodies:
        raw = _conv_vars(" ".join(a[1] for a in raw_bodies), where, errors)
        kind = "text"
        if raw[:1] in "{[":
            try:
                json.loads(raw)
                kind = "json"
            except json.JSONDecodeError:
                errors.append(f"{where}：raw 体首字符像 JSON 但解析失败，按 text 导入")
        body = {"type": kind, "content": raw or None}
    elif named:
        pairs = [[k, _conv_vars(v, where, errors)] for k, v in named]
        if method in ("POST", "PUT", "PATCH"):
            body = {"type": "form", "content": "&".join(f"{k}={v}" for k, v in pairs) or None}
        else:
            params = pairs
    tmo_raw = _prop(el, "HTTPSampler.responseTimeout") or ""
    timeout = 10000
    if tmo_raw:
        if tmo_raw.isdigit() and 1 <= int(tmo_raw) <= 120000:
            timeout = int(tmo_raw)
        else:
            errors.append(f"{where}：responseTimeout {tmo_raw!r} 非数字或超 §7.1 上限 120000ms，回落默认 10000")
    if _prop(el, "HTTPSampler.connectTimeout"):
        ctx["counters"]["connect_tmo"] += 1  # 忽略位：聚合计数（矩阵 connectTimeout 行）
    obj = _request_obj(method, url, params=params, headers=headers, body=body)
    obj["timeout_ms"] = timeout
    if auth is not None:
        obj["auth"] = auth
    if assertions:
        obj["assertions"] = assertions
    return ImportItem(name=name[:200], method=method, path=path or "/", request=obj,
                      source_ref=f"JMX {where}")


# —————————————————————— hashTree 作用域遍历 ——————————————————————

# 这些标签是「作用域内配置/断言」，由 _apply_managers 统一消费，配对循环跳过它们。
_MANAGER_TAGS = frozenset({
    "HeaderManager", "AuthManager", "CookieManager", "CacheManager", "Arguments",
    "UserDefinedVariables", "ResponseAssertion", "JSONPathAssertion", "DurationAssertion",
    "SizeAssertion", "JMESearchAssertion", "JSR223Assertion",
})


def _local(tag: Any) -> str:
    return str(tag).rsplit("}", 1)[-1]


def _apply_managers(kids: list[etree._Element], ctx: dict[str, Any], trail: str) -> dict[str, Any]:
    """作用域直接子级里的管理器/断言 → 新的子作用域 ctx（headers 同名覆盖、auth 覆盖、断言追加）。"""
    out: ParseOutcome = ctx["out"]
    headers = [list(h) for h in ctx["headers"]]
    auth = ctx["auth"]
    assertions = list(ctx["assertions"])
    counters: dict[str, int] = ctx["counters"]
    for k in kids:
        tag = _local(k.tag)
        name = _name_of(k, tag)
        where = f"{trail}{trail and ' / '}{name}"
        if tag == "HeaderManager":
            for nm, val in _headers_of(k, where, out.errors):
                idx = next((j for j, (kk, _) in enumerate(headers) if kk.lower() == nm.lower()), None)
                if idx is None:
                    headers.append([nm, val])
                else:
                    headers[idx] = [nm, val]  # 子层同名头覆盖父层（JMeter 作用域语义）
        elif tag == "AuthManager":
            got = _auth_of(k, where, out.errors)
            if got is not None:
                auth = got
        elif tag in ("ResponseAssertion", "JSONPathAssertion", "DurationAssertion",
                     "JSR223Assertion", "SizeAssertion", "JMESearchAssertion"):
            assertions += _assertions_of([k], where, out.errors)
        elif tag == "CookieManager":
            counters["cookie"] = counters.get("cookie", 0) + 1
        elif tag == "UserDefinedVariables" or tag == "Arguments":
            counters["udv"] = counters.get("udv", 0) + 1
        elif tag == "CSVDataSet":
            # 与 _node 同一句拒绝话术：CSV 配置在 GUI 里就常以兄弟元件出现，两条路径口径必须一致
            out.errors.append(f"{where}：CSVDataSet「{name}」引用本地 csv 文件，服务端不可达，已跳过（数据集未导入）")
        elif tag.startswith("JSR223"):
            out.errors.append(f"{where}：{tag}「{name}」是 BeanShell/Groovy 脚本，语义不可自动搬，已跳过（元件未导入）")
        elif tag in _SCOPED_TAGS:
            # 只聚合「认识但降级/忽略」的配置元件；取样器/控制器/线程组由 _node 处理，不进计数
            counters["cfg:" + tag] = counters.get("cfg:" + tag, 0) + 1
    return {**ctx, "headers": headers, "auth": auth, "assertions": assertions}


def _str_kids(ht: etree._Element | None) -> list[etree._Element]:
    if ht is None:
        return []
    return [c for c in ht if isinstance(getattr(c, "tag", None), str)]


def _walk(ht: etree._Element, ctx: dict[str, Any], trail: str) -> None:
    """一个 hashTree：先收本层管理器（与顺序无关，JMeter 语义），再按「元素+兄弟hashTree」配对下钻。"""
    kids = _str_kids(ht)
    scope_ctx = _apply_managers(kids, ctx, trail)
    i = 0
    while i < len(kids):
        el = kids[i]
        tag = _local(el.tag)
        scope: etree._Element | None = None
        if i + 1 < len(kids) and _local(kids[i + 1].tag) == "hashTree":
            scope = kids[i + 1]
            i += 2
        else:
            i += 1
        if tag in _MANAGER_TAGS:
            continue  # 已由 _apply_managers 消费
        _node(el, scope, scope_ctx, trail)


def _node(el: etree._Element, scope: etree._Element | None, ctx: dict[str, Any], trail: str) -> None:
    tag = _local(el.tag)
    testclass = el.get("testclass") or tag
    name = _name_of(el, tag)
    where = f"{trail}{trail and ' / '}{name}"
    out: ParseOutcome = ctx["out"]
    counters: dict[str, int] = ctx["counters"]
    if tag == "HTTPSamplerProxy" or testclass == "HTTPSamplerProxy":
        kids = _str_kids(scope)
        merged = _apply_managers(kids, ctx, where)
        item = _build_item(el, merged, trail)
        if item is not None:
            out.items.append(item)
        rest = [k for k in kids if _local(k.tag) not in _MANAGER_TAGS]
        if rest:
            counters["sampler_nest"] = counters.get("sampler_nest", 0) + len(rest)
        return
    if tag.startswith("JSR223") or testclass.startswith("JSR223"):
        out.errors.append(f"{where}：{testclass}「{name}」是 BeanShell/Groovy 脚本，语义不可自动搬，已跳过（元件未导入）")
        return  # 脚本元件不下钻：伴生元件错挂比不挂更糟
    if tag.endswith("Sampler") or testclass.endswith("Sampler"):
        out.errors.append(f"{where}：非 HTTP 取样器 {testclass}「{name}」，导入器只产 HTTP 接口定义，已跳过（元件未导入）")
        return  # 非 HTTP 作用域不猜：下钻只会把它的伴生元件错挂到别的接口上
    if tag == "CSVDataSet":
        out.errors.append(f"{where}：CSVDataSet「{name}」引用本地 csv 文件，服务端不可达，已跳过（数据集未导入）")
        return
    if (tag.endswith("ThreadGroup") or testclass.endswith("ThreadGroup")) and (el.get("enabled") or "true").lower() == "false":
        out.errors.append(f"{where}：线程组被停用（enabled=false），§7.1 无停用开关，其下取样器照常导入")
    if tag in ("TestPlan",) or tag.endswith("ThreadGroup") or testclass.endswith("ThreadGroup") \
            or tag.endswith("Controller") or testclass.endswith("Controller") or tag == "hashTree":
        if tag.endswith("Controller") or testclass.endswith("Controller"):
            counters["controller"] = counters.get("controller", 0) + 1
        if scope is not None:
            _walk(scope, ctx, where if tag != "TestPlan" else trail)
    elif scope is not None:  # 未知容器：不猜语义，但下钻找得到取样器就绝不丢接口
        _walk(scope, ctx, where)


def _counter_notes(counters: dict[str, int]) -> list[str]:
    """聚合计数 → 人话（矩阵「忽略」行的展示位；固定顺序保证预览可钉）。"""
    notes: list[str] = []
    if counters.get("connect_tmo"):
        notes.append(f"已忽略 {counters['connect_tmo']} 处建连超时（connectTimeout）：§7.1 只有 timeout_ms 一个位，读回超时胜出")
    if counters.get("controller"):
        notes.append(f"已降级 {counters['controller']} 个控制器（Loop/If/Transaction 等）：循环与条件语义属场景编排，其下取样器已逐条抽出")
    if counters.get("cookie"):
        notes.append(f"已忽略 {counters['cookie']} 个 CookieManager：§7.1 无 cookiejar 概念位，会话态不作固定凭据导入")
    if counters.get("udv"):
        notes.append(f"已忽略 {counters['udv']} 组 JMeter 变量定义（UserDefinedVariables/Arguments）：→平台变量映射属环境模块职责")
    if counters.get("sampler_nest"):
        notes.append(f"取样器作用域里出现 {counters['sampler_nest']} 个非管理器元件（嵌套超出 GUI 口径），其语义未表达（接口已抽出）")
    for key in sorted(k for k in counters if k.startswith("cfg:")):
        notes.append(f"已忽略 {counters[key]} 个 {key[4:]}：执行引擎侧配置，接口定义没有对应位（不是丢接口）")
    return notes


def parse(text: str) -> ParseOutcome:
    """JMX 文本 → ParseOutcome。永不抛：所有失败模式收成人话进 errors。"""
    out = ParseOutcome()
    errors = out.errors
    if not text or not text.strip():
        errors.append("内容为空：粘贴 JMX 文本或提供 URL")
        return out
    if len(text) > _MAX_CHARS:
        errors.append(f"JMX 文本约 {len(text) // 1024}KB，超过 8MB 上限（疑似生成/损坏文件），已拒绝")
        return out
    depth = _scan_max_depth(text)
    if depth > _MAX_DEPTH:
        errors.append(f"XML 嵌套深到 {depth} 层，超过 {_MAX_DEPTH} 层上限（GUI 导出实测 ≤12 层，超限视为炸弹输入），已拒绝")
        return out
    if re.search(r"<!DOCTYPE", text, re.I):
        errors.append("检测到 DOCTYPE 声明：安全解析器不加载外部 DTD、不展开实体（防 XXE），实体保持字面")
    if re.search(r"<!ENTITY", text, re.I):
        errors.append("检测到实体声明：值里的实体引用不会展开，将按字面导入")
    try:
        parser = etree.XMLParser(resolve_entities=False, no_network=True,
                                 dtd_validation=False, load_dtd=False)
        root = etree.fromstring(text.encode("utf-8"), parser=parser)
    except etree.XMLSyntaxError as e:
        errors.append("不是合法 XML：" + str(e).splitlines()[0][:160])
        return out
    except (ValueError, RecursionError) as e:  # 编码声明冲突 / 病态递归（lxml 内部）
        errors.append("XML 无法解析：" + type(e).__name__ + "：" + str(e)[:120])
        return out
    if _local(root.tag) != "jmeterTestPlan":
        errors.append(f"不是 JMeter JMX 文档：根元素是 {_local(root.tag)}，应为 jmeterTestPlan")
        return out
    counters: dict[str, int] = {}
    ctx: dict[str, Any] = {"out": out, "headers": [], "auth": None, "assertions": [], "counters": counters}
    top = [c for c in root if isinstance(getattr(c, "tag", None), str) and _local(c.tag) == "hashTree"]
    if not top:
        errors.append("JMX 缺顶层 hashTree：没有任何测试元素可解析")
        return out
    for ht in top:
        _walk(ht, ctx, "")
    errors.extend(_counter_notes(counters))
    if not out.items and not out.errors:
        errors.append("JMX 里没有任何 HTTP 取样器（HTTPSamplerProxy）：没有接口可导入")
    return out


