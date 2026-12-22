"""JMeter JMX 构造原语（P1⑤ 接口导出 / P1⑥ 场景导出共用）。

为什么住 shared 而不是某个领域模块：⑤（api_test.export_services）与 ⑥（scenario.export_services）
都要造 JMX，但领域模块之间零横向 import（import-linter 契约 1）——api_test 不许 import
scenario，反之亦然。把「§7.1 request → JMeter 元件」这套纯构造逻辑沉到 shared，两域各取所需，
契约不破。这里全是**纯函数**（不碰库、不碰权限、不发 HTTP），与 shared/assertions.py 同层。

importer 侧的读法（importer_jmeter.py）是本文件每个元件形状的**唯一权威**：
- HTTPSampler.* 一律 stringProp 子元素（importer _prop：child.tag.endswith("Prop") 且 name 匹配）；
  enabled/testname/testclass 是 XML 属性。
- raw 体：postBodyRaw=true + 一个 name 为空的 Argument（use_equals 必须 true，否则 importer
  的「野写法」分支会把含 = 的 raw 体拆成 k=v）。
- 断言集合名拼写 Asserion.test_strings 是 JMeter 原样的拼写（importer 按这个读，别"纠正"）。
"""
from __future__ import annotations

from typing import Any
from urllib.parse import urlsplit

from lxml import etree

# §7.1 断言里 JMX 有对应元件的四类（其余如实降级，由调用方 note）。
JMX_ASSERT_OK = {"status_code", "body_contains", "json_path_equals", "response_time_lt"}


def form_pairs(content: str) -> list[tuple[str, str]] | None:
    """无转义 k=v&k=v 拆分；值含 & 或键重复拆不回去 → None（调用方如实降级）。"""
    pairs: list[tuple[str, str]] = []
    for seg in content.split("&"):
        if not seg:
            return None
        k, eq, v = seg.partition("=")
        if not eq or not k:
            return None
        pairs.append((k, v))
    if len({k for k, _ in pairs}) != len(pairs):  # 重复键：合并即有损
        return None
    return pairs


def jmx_el(parent: Any, tag: str, text: str | None = None, **attrs: str) -> Any:
    """造一个带文本的子元素（text=None = 空元素；parent=None = 独立根元素）。"""
    el = etree.SubElement(parent, tag) if parent is not None else etree.Element(tag)
    if text is not None:
        el.text = text
    for k, v in attrs.items():
        el.set(k, v)
    return el


def jmx_str_prop(parent: Any, name: str, value: str) -> None:
    """stringProp name=… 文本子元素（importer _prop 用 itertext 读，文本即值）。"""
    jmx_el(parent, "stringProp", value, name=name)


def jmx_bool_prop(parent: Any, name: str, value: bool) -> None:
    jmx_el(parent, "boolProp", "true" if value else "false", name=name)


def split_url(url: str, notes: list[str], where: str) -> tuple[str, str, str, str]:
    """§7.1 url → (protocol, domain, port, path)。拆不出 host 就整串进 path 并如实报。

    importer _sampler_url 的拼回口径：domain 为空且 path 含 :// → 直接回 path（原样无损）。
    """
    try:
        parts = urlsplit(url)
    except ValueError:
        notes.append(where + "：url 无法解析，整串按 path 导出（拼回无损）")
        return "http", "", "", url
    if not parts.netloc:
        notes.append(where + "：url 缺 host，整串按 path 导出（拼回无损）")
        return "http", "", "", url
    port = str(parts.port) if parts.port is not None else ""
    path = parts.path or "/"
    if parts.query:
        path = path + "?" + parts.query
    return parts.scheme or "http", parts.hostname or "", port, path


def add_args(sampler: Any, pairs: list[tuple[str, str]], where: str, notes: list[str]) -> None:
    """named Arguments（k=v 对）→ sampler 的 elementProp>collectionProp>elementProp 结构。"""
    ep = jmx_el(sampler, "elementProp", None, name="HTTPSamplerProxy.Arguments", elementType="Arguments")
    cp = jmx_el(ep, "collectionProp", None, name="Arguments.arguments")
    for k, v in pairs:
        item = jmx_el(cp, "elementProp", None, name=k, elementType="HTTPArgument")
        jmx_str_prop(item, "Argument.name", k)
        jmx_str_prop(item, "Argument.value", v)
        jmx_bool_prop(item, "HTTPArgument.use_equals", True)


def add_raw_body(sampler: Any, content: str) -> None:
    """raw 体（json/text/xml）→ postBodyRaw=true + 一个无名 Argument（importer 按 raw 读回）。

    use_equals 设 true：importer _args_of 有个「野写法」分支——name 空 + use_equals=false + 值含 =
    会把值拆成 k=v（误伤含 = 的 raw body，如 XML 属性）。raw body 统一 use_equals=true 绕开它。
    """
    jmx_bool_prop(sampler, "HTTPSampler.postBodyRaw", True)
    ep = jmx_el(sampler, "elementProp", None, name="HTTPSamplerProxy.Arguments", elementType="Arguments")
    cp = jmx_el(ep, "collectionProp", None, name="Arguments.arguments")
    item = jmx_el(cp, "elementProp", None, name="", elementType="HTTPArgument")
    jmx_str_prop(item, "Argument.name", "")
    jmx_str_prop(item, "Argument.value", content)
    jmx_bool_prop(item, "HTTPArgument.use_equals", True)


def add_header_manager(parent_ht: Any, headers: list[list[str]]) -> None:
    """headers → HeaderManager（importer _headers_of 认 Headers.headers 集合）。"""
    hm = jmx_el(parent_ht, "HeaderManager", None, testclass="HeaderManager",
                testname="HTTP Header管理器", enabled="true")
    cp = jmx_el(hm, "collectionProp", None, name="Headers.headers")
    for h in headers:
        nm, val = h[0], (h[1] if len(h) > 1 else "")
        item = jmx_el(cp, "elementProp", None, name=nm, elementType="Header")
        jmx_str_prop(item, "Header.name", nm)
        jmx_str_prop(item, "Header.value", val)


def add_auth(parent_ht: Any, auth: dict[str, Any], where: str, notes: list[str]) -> None:
    """auth basic → AuthManager（importer _auth_of 认 basic）；bearer 无 JMX 对应位如实降级。"""
    atype = auth.get("type")
    if atype == "basic":
        cfg = auth.get("config") or {}
        am = jmx_el(parent_ht, "AuthManager", None, testclass="AuthManager",
                    testname="HTTP Authorization管理器", enabled="true")
        cp = jmx_el(am, "collectionProp", None, name="AuthManager.auth_list")
        item = jmx_el(cp, "elementProp", None, name="Authorization", elementType="Authorization")
        jmx_str_prop(item, "Authorization.username", str(cfg.get("username") or ""))
        jmx_str_prop(item, "Authorization.password", str(cfg.get("password") or ""))
        jmx_str_prop(item, "Authorization.realm", "")
    elif atype == "bearer":
        notes.append(where + "：认证档位 bearer 在 JMX 无对应元件（仅 basic 有 AuthManager），未导出鉴权")
    elif atype not in (None, "none"):
        notes.append(where + "：认证档位 " + str(atype) + " 在 JMX 无对应元件，未导出鉴权")


def add_assertions(parent_ht: Any, assertions: list[dict[str, Any]], where: str, notes: list[str]) -> None:
    """§7.1 断言 → JMX 断言元件（只导 JMX_ASSERT_OK 四类，其余如实降级）。"""
    for a in assertions:
        atype = a.get("type")
        if atype not in JMX_ASSERT_OK:
            notes.append(where + "：断言类型 " + str(atype) + " 在 JMX 无对应元件，未导出（如实降级）")
            continue
        if atype == "status_code":
            exp = a.get("expected")
            if not (isinstance(exp, int) and 100 <= exp <= 599):
                notes.append(where + "：状态码断言期望值 " + repr(exp) + " 非合法状态码，未导出")
                continue
            ra = jmx_el(parent_ht, "ResponseAssertion", None, testclass="ResponseAssertion",
                        testname="响应断言", enabled="true")
            jmx_str_prop(ra, "Assertion.test_field", "Assertion.response_code")
            # 集合名拼写 Asserion 是 JMeter 原样的拼写（importer 也按这个拼写读，别"纠正"它）
            cp = jmx_el(ra, "collectionProp", None, name="Asserion.test_strings")
            jmx_el(cp, "stringProp", str(exp))
            jmx_str_prop(ra, "Assertion.test_type", "1")
            jmx_bool_prop(ra, "Assertion.assume_success", True)
        elif atype == "body_contains":
            exp = a.get("expected")
            if not isinstance(exp, str) or not exp:
                notes.append(where + "：文本断言期望值为空，未导出")
                continue
            ra = jmx_el(parent_ht, "ResponseAssertion", None, testclass="ResponseAssertion",
                        testname="响应断言", enabled="true")
            jmx_str_prop(ra, "Assertion.test_field", "Assertion.response_data")
            cp = jmx_el(ra, "collectionProp", None, name="Asserion.test_strings")
            jmx_el(cp, "stringProp", exp)
            jmx_str_prop(ra, "Assertion.test_type", "1")
            jmx_bool_prop(ra, "Assertion.assume_success", True)
        elif atype == "json_path_equals":
            jp = jmx_el(parent_ht, "JSONPathAssertion", None, testclass="JSONPathAssertion",
                        testname="JSON 断言", enabled="true")
            jmx_str_prop(jp, "JSON_PATH", str(a.get("path") or ""))
            jmx_str_prop(jp, "EXPECTED_VALUE", "" if a.get("expected") is None else str(a.get("expected")))
            jmx_bool_prop(jp, "JSONVALIDATION", True)
            jmx_bool_prop(jp, "EXPECT_NULL", False)
            jmx_bool_prop(jp, "INVERT", False)
            jmx_bool_prop(jp, "VALIDATE_TARGET", False)
            # D539：MS JSONPathAssertion 的 option ↔ comparator 是同一套 7 档语义。
            # MS 的 REGEX 档写 ASS_OPTION=REGEX + ISREGEX=true；其余档 ISREGEX=false + 大写 option。
            # 缺省 equals 不写 comparator，导出保持老 JMX 形状（回读不产生新键，往返深比才无损）。
            cmp_value = a.get("comparator") or "equals"
            if cmp_value == "regex":
                jmx_bool_prop(jp, "ISREGEX", True)
                jmx_str_prop(jp, "ASS_OPTION", "REGEX")
            else:
                jmx_bool_prop(jp, "ISREGEX", False)
                jmx_str_prop(jp, "ASS_OPTION", "EQUALS" if cmp_value == "equals" else cmp_value.upper())
        elif atype == "response_time_lt":
            tms = a.get("timeout_ms")
            if not (isinstance(tms, int) and 1 <= tms <= 120000):
                notes.append(where + "：时长断言 " + repr(tms) + " 超 §7.1 上限或缺失，未导出")
                continue
            da = jmx_el(parent_ht, "DurationAssertion", None, testclass="DurationAssertion",
                        testname="持续时间断言", enabled="true")
            jmx_str_prop(da, "Duration.value", str(tms))


def build_sampler(name: str, method: str, url: str, req: dict[str, Any],
                  notes: list[str], where: str) -> tuple[Any, Any]:
    """一个请求描述 → (HTTPSamplerProxy 元素, 伴生 hashTree)。

    sampler 自身只放请求行/参数/体/超时；头/鉴权/断言放伴生 hashTree（JMeter 作用域语义，
    importer 按「元素+兄弟 hashTree」配对下钻）。⑤ 接口导出与 ⑥ 场景 http_direct 步骤共用。
    """
    protocol, domain, port, path = split_url(url, notes, where)
    sampler = jmx_el(None, "HTTPSamplerProxy", None, testclass="HTTPSamplerProxy",
                     testname=name, enabled="true")
    jmx_str_prop(sampler, "HTTPSampler.domain", domain)
    jmx_str_prop(sampler, "HTTPSampler.port", port)
    jmx_str_prop(sampler, "HTTPSampler.protocol", protocol)
    jmx_str_prop(sampler, "HTTPSampler.path", path)
    jmx_str_prop(sampler, "HTTPSampler.method", method)
    jmx_str_prop(sampler, "HTTPSampler.responseTimeout", str(int(req.get("timeout_ms") or 10000)))
    jmx_bool_prop(sampler, "HTTPSampler.follow_redirects", True)
    jmx_bool_prop(sampler, "HTTPSampler.auto_redirects", False)
    jmx_bool_prop(sampler, "HTTPSampler.use_keepalive", True)

    body = req.get("body") or {"type": "none"}
    btype = body.get("type") or "none"
    content = body.get("content")
    params = req.get("params") or []

    if btype == "none" or content in (None, ""):
        if params:
            add_args(sampler, [(str(p[0]), str(p[1]) if len(p) > 1 else "") for p in params], where, notes)
    elif btype in ("json", "text", "xml"):
        add_raw_body(sampler, str(content))
    elif btype == "form":
        pairs = form_pairs(str(content))
        if pairs is None:
            notes.append(where + "：form 体含 & 或重复键拆不回 named 参数，整体降级为 raw text（语义有损）")
            add_raw_body(sampler, str(content))
        else:
            add_args(sampler, pairs, where, notes)
    elif btype == "form-data":
        notes.append(where + "：form-data 体在 JMX 无对应表达（需 multipart 元件），未导出请求体")
    else:
        notes.append(where + "：请求体类型 " + str(btype) + " 无 JMX 对应表达，未导出请求体")

    for key, label in (("path_params", "路径参数"), ("timeouts", "细分超时"),
                       ("connect_retries", "连接重试"), ("max_redirects", "重定向上限"),
                       ("pre_delay_ms", "前置等待"), ("post_delay_ms", "后置等待"),
                       ("pre_sql", "前置 SQL"), ("post_sql", "后置 SQL"), ("scripts", "前置/后置脚本")):
        if req.get(key) not in (None, "", [], {}):
            notes.append(where + "：" + label + " 在 JMX 无对应元件，未导出（如实降级）")

    ht = etree.Element("hashTree")
    headers = req.get("headers") or []
    if headers:
        add_header_manager(ht, [[str(h[0]), str(h[1]) if len(h) > 1 else ""] for h in headers])
    auth = req.get("auth")
    if isinstance(auth, dict):
        add_auth(ht, auth, where, notes)
    asserts = req.get("assertions") or []
    if asserts:
        add_assertions(ht, asserts, where, notes)
    return sampler, ht


def jmx_root(plan_name: str) -> tuple[Any, Any, Any]:
    """JMX 骨架：jmeterTestPlan > hashTree > TestPlan + hashTree > ThreadGroup + hashTree。

    返回 (root, top_ht, tg_ht)——调用方把元件挂进 tg_ht（线程组作用域）。线程组只是容器
    （importer 矩阵「ThreadGroup 支持」行：线程数/ramp-up 是执行参数不是定义），固定 1 线程/1 秒。
    """
    root = etree.Element("jmeterTestPlan", version="1.2", properties="5.0", jmeter="5.6.3")
    top_ht = etree.SubElement(root, "hashTree")
    tp = jmx_el(top_ht, "TestPlan", None, testclass="TestPlan", testname=plan_name, enabled="true")
    jmx_str_prop(tp, "TestPlan.comments", "")
    jmx_bool_prop(tp, "TestPlan.functional_mode", False)
    jmx_bool_prop(tp, "TestPlan.serialize_threadgroups", False)
    tp_ht = etree.SubElement(top_ht, "hashTree")
    tg = jmx_el(tp_ht, "ThreadGroup", None, testclass="ThreadGroup",
                testname="导出线程组", enabled="true")
    jmx_str_prop(tg, "ThreadGroup.num_threads", "1")
    jmx_str_prop(tg, "ThreadGroup.ramp_time", "1")
    jmx_bool_prop(tg, "ThreadGroup.scheduler", False)
    jmx_str_prop(tg, "ThreadGroup.duration", "")
    jmx_str_prop(tg, "ThreadGroup.on_sample_error", "continue")
    tg_ht = etree.SubElement(tp_ht, "hashTree")
    return root, top_ht, tg_ht


def serialize(root: Any) -> str:
    """lxml 树 → 带 XML 声明的 JMX 文本（UTF-8，与 importer 的解析入口同形）。"""
    xml = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
    return xml.decode("utf-8")
