import json

from app.shared.assertions import ResponseView, evaluate, prune_rows

R = ResponseView(status=200, headers={"content-type": "application/json", "x-trace": "t1"},
                 body_text="""{"code": 0, "data": {"token": "tk"}}""", elapsed_ms=120)


def _res(a):
    return evaluate(a, R)[0]


def test_all_types():
    assert _res([{"type": "status_code", "expected": 200}])["passed"]
    assert not _res([{"type": "status_code", "expected": 500}])["passed"]
    assert _res([{"type": "json_path_equals", "path": "$.data.token", "expected": "tk"}])["passed"]
    assert _res([{"type": "json_path_equals", "path": "$.code", "expected": "0"}])["passed"]  # 数字归一
    f = _res([{"type": "json_path_equals", "path": "$.nope", "expected": 1}])
    assert not f["passed"] and "路径不存在" in f["error"]
    assert _res([{"type": "body_contains", "expected": "token"}])["passed"]
    assert _res([{"type": "header_exists", "expected": "X-Trace"}])["passed"]
    assert _res([{"type": "response_time_lt", "expected": 1000}])["passed"]
    assert not _res([{"type": "response_time_lt", "timeout_ms": 50}])["passed"]  # 兼容 timeout_ms
    # 1B 起 script 断言真求值（§8.5）；旧的「恒失败并注明 1B 开放」已失效，
    # 留在那里就是一行自相矛盾的绿，故一并改写。
    ok = _res([{"type": "script", "code": "assert True"}])
    assert ok["passed"] is True
    bad = _res([{"type": "script", "code": "assert 1 == 2"}])
    assert not bad["passed"] and "AssertionError" in bad["error"]
    no = _res([{"type": "script"}])
    assert not no["passed"] and "code" in no["error"]
    u = _res([{"type": "weird"}])
    assert not u["passed"] and "未知断言类型" in u["error"]


def test_empty_assertions():
    assert evaluate([], R) == []


def test_status_code_string_expected_numeric_normalized():
    """D173：两个前端编辑器一个存 Number 一个存字符串——'200' 对 200 响应必须判过
    （与 json_path_equals 同一套 _eq 数字归一）；非数字串/'500' 仍判不过，数字路照旧。"""
    assert _res([{"type": "status_code", "expected": "200"}])["passed"]
    assert not _res([{"type": "status_code", "expected": "abc"}])["passed"]
    assert not _res([{"type": "status_code", "expected": "500"}])["passed"]
    assert _res([{"type": "status_code", "expected": 200}])["passed"]
    assert not _res([{"type": "status_code", "expected": 500}])["passed"]


def test_result_echoes_path():
    """多条 jsonpath 断言同时跑时，结果卡要能看出是哪条：path 必须回显。"""
    rows = evaluate([
        {"type": "json_path_equals", "path": "$.data.token", "expected": "tk"},
        {"type": "json_path_equals", "path": "$.code", "expected": 1},
    ], R)
    assert [r["path"] for r in rows] == ["$.data.token", "$.code"]
    assert rows[0]["passed"] and not rows[1]["passed"]
    # 非 jsonpath 类型不硬塞 path 键，前端才不会以为有路径可显示
    assert "path" not in _res([{"type": "status_code", "expected": 200}])


# —— D78 补的两件：regex 类型 + enabled 启用开关（顺序/跳过） ——


def test_regex_hits_and_misses():
    """regex：expected=正则正文；re.search 语义（部分匹配即通过），判定用 search 不是 match。"""
    ok = _res([{"type": "regex", "expected": r'"token":\s*"tk"'}])
    assert ok["passed"] and ok["actual"] == '"token": "tk"'  # actual 回显命中片段
    # search 而非 match：不锚定行首也算命中（"code" 在正文中部）
    assert _res([{"type": "regex", "expected": r"code"}])["passed"]
    miss = _res([{"type": "regex", "expected": r"^NOPE-\d+$"}])
    assert not miss["passed"] and miss["error"] is None  # 没命中是业务结论，不是错误
    assert miss["actual"].startswith("{")  # actual 给响应节选，报告能看出在比什么


def test_regex_bad_pattern_has_its_own_error():
    """坏正则：判 False + 原话点名「正则写法不合法」，不许糊成断言失败或 500。"""
    f = _res([{"type": "regex", "expected": "(unclosed["}])
    assert not f["passed"] and f["error"].startswith("正则写法不合法：")


def test_regex_with_path():
    """path 先取字段再匹配；取不到值复用 JsonPathMissing 通路。"""
    # 锚定 ^tk$：拿整份 body_text 冒充「path 取到的值」会因锚点不过而红——path 真被用上了
    assert _res([{"type": "regex", "path": "$.data.token", "expected": r"^tk$"}])["passed"]
    miss = _res([{"type": "regex", "path": "$.nope", "expected": "x"}])
    assert not miss["passed"] and "路径不存在" in miss["error"]
    # 非字符串字段序列化后再匹配（$.data 是对象）
    assert _res([{"type": "regex", "path": "$.data", "expected": "tk"}])["passed"]


def test_regex_non_json_with_path():
    """响应非 JSON 但给了 path：复用 json_path_equals 那句「响应不是合法 JSON」。"""
    plain = ResponseView(status=200, headers={}, body_text="plain text", elapsed_ms=1)
    f = evaluate([{"type": "regex", "path": "$.a", "expected": "plain"}], plain)[0]
    assert not f["passed"] and f["error"] == "响应不是合法 JSON，无法按 jsonpath 断言"
    # 不带 path 时非 JSON 响应照常匹 body_text
    assert evaluate([{"type": "regex", "expected": "plain"}], plain)[0]["passed"]


def test_enabled_skips_only_explicit_false():
    """enabled 三态：False 跳过且**不产结果行**；true/缺键都执行——缺键是老数据，
    它们必须照旧执行，这条就是向后兼容的钉。"""
    rows = evaluate([
        {"type": "status_code", "expected": 500, "enabled": False},  # 关掉：库里是没过的那条
        {"type": "status_code", "expected": 200, "enabled": True},
        {"type": "status_code", "expected": 200},                    # 老数据：无 enabled 键
    ], R)
    assert len(rows) == 2, "enabled=False 的行不许以「假绿行」混进结果——不出现才是对的"
    assert all(r["passed"] for r in rows)
    # 全关 → 结果空（各判定口径 all([]) = True：一步没有启用的断言 = 没有门）
    assert evaluate([{"type": "status_code", "expected": 500, "enabled": False}], R) == []


def test_rows_follow_assertion_order():
    """排序（D78）：结果行顺序 == 数组顺序——乱序数组、乱序 enabled 都要保住相对顺序。"""
    rows = evaluate([
        {"type": "body_contains", "expected": "tk", "enabled": False},
        {"type": "response_time_lt", "expected": 1000},
        {"type": "status_code", "expected": 500},
        {"type": "body_contains", "expected": "nope"},
    ], R)
    assert [r["type"] for r in rows] == ["response_time_lt", "status_code", "body_contains"]


def test_prune_rows_drops_none_keeps_false():
    """入库口径（门禁⑦ e2e 撞出来的形状漂移）：null 占位键不占存储位，False 关闭位必须留。

    `enabled: False` 是 D78 唯一有语义的关闭值——把它当空值丢掉等于把用户关掉的断言
    重新打开，比多存一个 null 严重，所以这里按值筛 None 而不是「筛掉所有假值」。
    """
    assert prune_rows([
        {"type": "json_path_equals", "path": "$.status", "expected": "ok",
         "timeout_ms": None, "code": None},
        {"type": "status_code", "expected": 200, "enabled": False},
    ]) == [
        {"type": "json_path_equals", "path": "$.status", "expected": "ok"},
        {"type": "status_code", "expected": 200, "enabled": False},
    ]
    assert prune_rows(None) == []
    assert prune_rows([]) == []


def test_prune_rows_is_read_equivalent_for_every_type():
    """剪枝前后必须判得一模一样：这钉的是「None 不落库 = 零语义变化」，老数据因此零迁移。

    八种类型逐个过——`response_time_lt` 与 `script` 读 timeout_ms、`script` 读 code、
    `regex`/`json_path_equals`/`xpath` 读 path，任何一个读取方把 None 和缺键走成两条路就会红。
    """
    raw = [
        {"type": "status_code", "expected": 200, "path": None, "code": None},
        {"type": "json_path_equals", "path": "$.data.token", "expected": "tk", "timeout_ms": None},
        {"type": "body_contains", "expected": "token", "code": None},
        {"type": "regex", "expected": "^tk$", "path": "$.data.token", "timeout_ms": None},
        {"type": "header_exists", "expected": "x-trace", "timeout_ms": None},
        {"type": "response_time_lt", "expected": None, "timeout_ms": 1000},  # 阈值走 timeout_ms
        {"type": "script", "code": "assert True", "timeout_ms": None, "path": None},
        # D355：xpath 的表达式也在 path 上，缺键与显式 None 必须走同一条路（这里都判不过，
        # 因为 R 是 JSON 正文——剪枝前后一致才是这条要钉的东西）
        {"type": "xpath", "path": "//token", "expected": None, "code": None},
    ]
    pruned = evaluate(prune_rows(raw), R)
    assert [r["passed"] for r in evaluate(raw, R)] == [r["passed"] for r in pruned]
    # 逐行点名而非 all()：xpath 在 JSON 正文上必然判不过（它只吃 XML，见 D355 报错文案），
    # 那是断言语义不是剪枝副作用。写成 all() 会让这条红在「加了个只吃 XML 的类型」时
    # 以错误的理由红，所以七行 True + xpath 那行单独钉它红在哪句提示上。
    assert [r["passed"] for r in pruned if r["type"] != "xpath"] == [True] * 7
    assert not pruned[-1]["passed"] and "不是可解析的 XML" in pruned[-1]["error"]


# —— D355：xpath 断言（表达式落在 path 字段，只吃 XML 正文） ——————————————————

XML = ('<orders><order id="1"><status>PAID</status></order>'
       '<order id="2"><status/></order></orders>')
XR = ResponseView(status=200, headers={"content-type": "application/xml"},
                  body_text=XML, elapsed_ms=12)


def _x(expr, expected=None, resp=XR):
    return evaluate([{"type": "xpath", "path": expr, "expected": expected}], resp)[0]


def test_xpath_evaluator_domain():
    """五类返回形状各自归一：float / str / 节点集序列化 / bool / 属性串。

    这五条钉的是「回显能不能给人看」：`//order` 若回显成 `<Element object at 0x…>`
    报告里就没有取证价值，而 lxml 默认就是这么返回节点的。
    """
    assert _x("count(//order)", "2")["passed"]          # 数字归一：float 2.0 vs "2"
    assert _x("count(//order)", "2")["actual"] == "2.0"
    assert not _x("count(//order)", "3")["passed"]
    assert _x("//status/text()", "PAID")["passed"]      # 节点集里任一拍等即过
    assert not _x("//status/text()", "NEW")["passed"]
    assert _x("//order/@id", "2")["passed"]             # 属性是 str，走 _eq 数字归一
    row = _x("//order")
    assert row["passed"] and "<status/>" in row["actual"] and "Element object" not in row["actual"]
    assert _x("count(//order)>1", "true")["passed"]
    assert _x("count(//order)>1", "TRUE")["passed"]     # 布尔期望大小写无关
    assert not _x("count(//order)>1", "false")["passed"]
    assert not _x("//nope")["passed"]                   # 空表达式期望 = 存在性判定


def test_xpath_hints_are_loud():
    """四类失败各有专属文案：缺表达式 / 空 body / 非 XML / 语法错。

    「不是可解析的 XML」那句必须把 HTML 提示放**后缀**：括号里写死「HTML 不支持」会在
    实体放大上限触发时把原因说错（那时正文根本不是 HTML）。
    """
    assert "缺少表达式" in _x(None)["error"]
    assert "缺少表达式" in _x("   ")["error"]
    empty = ResponseView(status=200, headers={}, body_text="", elapsed_ms=1)
    assert "响应体为空" in _x("//a", None, empty)["error"]
    assert _x("//a", None, empty)["passed"] is False
    none_body = ResponseView(status=200, headers={}, body_text=None, elapsed_ms=1)
    assert "响应体为空" in _x("//a", None, none_body)["error"]
    html = _x("//br", None, ResponseView(200, {}, "<html><br></html>", 1))
    assert not html["passed"] and "不是可解析的 XML" in html["error"] and "HTML" in html["error"]
    bad = _x("//[")
    assert not bad["passed"] and "XPath 写法不合法" in bad["error"]


def test_xpath_accepts_xml_with_encoding_declaration():
    """带 `<?xml … encoding="UTF-8"?>` 的正文必须判得动。

    body_text 是 str，而**带声明的 str** 会被 lxml 直接 ValueError 拒掉，
    所以分支先 encode("utf-8") 再交给解析器。少了那一步，这条在真实 XML 响应上必红，
    而失败文案长得像「用户 XML 写错了」。
    """
    doc = '<?xml version="1.0" encoding="UTF-8"?>' + XML
    r = _x("count(//order)", "2", ResponseView(200, {}, doc, 1))
    assert r["passed"], r["error"]


def test_xpath_does_not_read_external_entities(tmp_path):
    """XXE：文档照样解析、实体不展开 ⇒ 证据是**回显里没有金丝雀**，不是「报错」。

    这条的期望值是从实测读出来的（台账 §163.2）：`resolve_entities=False` 下 lxml
    解析成功、`//r` 命中、passed=True、actual 是 `<r>&x;</r>`。第一版我按「希望它报错」
    写成 passed=False，那会造出一道永远绿的门——它断言的是一个根本不发生的事件。

    正对照必须有：同一份文档在 `resolve_entities=True` 下**要真能读出金丝雀**，
    否则「挡住」只是断言了一个本来就取不到的东西（两侧同结果＝覆盖面 0）。
    """
    from lxml import etree

    canary = tmp_path / "d355-canary.txt"
    needle = "CANARY-LEAKED-9c2e"
    canary.write_text(needle, encoding="ascii")
    doc = ('<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///'
           + str(canary).replace("\\", "/") + '">]><r>&x;</r>')

    row = _x("//r", None, ResponseView(200, {}, doc, 1))
    assert row["passed"], row["error"]  # 解析成功＝passed=True（这是实测行为，不是宽容）
    assert needle not in str(row["actual"]) and needle not in str(row["error"])
    assert "&x;" in str(row["actual"])  # 实体字面留着＝确实没展开

    leaked = etree.tostring(
        etree.fromstring(doc.encode("utf-8"), parser=etree.XMLParser(resolve_entities=True)),
        encoding="unicode")
    assert needle in leaked, "正对照失效：resolve_entities=True 也读不到金丝雀 ⇒ 上面的「挡住」未取证"


def test_xpath_entity_bomb_is_blocked():
    """十亿笑声：lxml 的放大上限拦下它，走「不是可解析的 XML」那条文案。

    样本的 DOCTYPE 必须**语法完整**（`]>` 后面要有 `>`）——少一个 `>` 时测到的是
    语法错而不是放大，同一条绿灯护的东西完全不同（本轮草稿阶段真踩过）。
    """
    bomb = ('<?xml version="1.0"?><!DOCTYPE d [<!ENTITY a "aaaaaaaaaa">'
            '<!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">'
            '<!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">'
            '<!ENTITY e "&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;">'
            '<!ENTITY f "&e;&e;&e;&e;&e;&e;&e;&e;&e;&e;">'
            '<!ENTITY g "&f;&f;&f;&f;&f;&f;&f;&f;&f;&f;">]>'
            "<r>&g;</r>")
    r = _x("//r", None, ResponseView(200, {}, bomb, 1))
    assert not r["passed"] and "不是可解析的 XML" in r["error"]
    assert "amplification" in r["error"], "报错文案不是放大上限 ⇒ 拦它的不是这条机制，需重新取证"


def test_xpath_type_accepted_by_schema():
    """入库闸：`xpath` 必须在 api_test 的词表里（前端表由契约测试钉同源，这条钉后端）。"""
    from app.modules.api_test.schemas import ASSERTION_TYPES

    assert "xpath" in ASSERTION_TYPES


# —— D539：json_path_equals 的 7 档比较符（MS JSONPathAssertion option 对齐） ——

CR = ResponseView(status=200, headers={"content-type": "application/json"},
                  body_text=json.dumps({"code": 0, "data": {"token": "tk", "msg": "hello world",
                                                 "n": 10, "f": 2.5, "items": ["a", "b"],
                                                 "obj": {"k": "v"}, "nil": None, "ok": True}}),
                  elapsed_ms=10)


def _c(path, comparator, expected, resp=CR):
    a = {"type": "json_path_equals", "path": path, "expected": expected}
    if comparator is not None:
        a["comparator"] = comparator
    return evaluate([a], resp)[0]


def test_comparator_absent_and_equals_keep_old_semantics():
    """缺键 / comparator=equals 走同一个 _eq：'0'==0 的数字归一必须原样保留，老数据不变。"""
    for comparator in (None, "equals"):
        assert _c("$.code", comparator, "0")["passed"]
        assert _c("$.data.token", comparator, "tk")["passed"]
        assert not _c("$.data.token", comparator, "t")["passed"]
        # equals 不做包含：'hello world' 的期望 'hello' 不通过（那是 contains 的活）
        assert not _c("$.data.msg", comparator, "hello")["passed"]


def test_comparator_contains_not_contains_not_equals():
    assert _c("$.data.msg", "contains", "lo wor")["passed"]
    assert not _c("$.data.msg", "contains", "nope")["passed"]
    assert _c("$.data.msg", "not_contains", "nope")["passed"]
    assert not _c("$.data.msg", "not_contains", "hello")["passed"]
    assert _c("$.data.token", "not_equals", "other")["passed"]
    assert not _c("$.data.token", "not_equals", "tk")["passed"]
    # not_equals 也走 _eq 数字归一：'0' 与 0 相等 ⇒ 否定为 False
    assert not _c("$.code", "not_equals", "0")["passed"]


def test_comparator_contains_stringifies_objects_like_ms():
    """MS DocumentUtils.objectToString：dict/list 紧凑 JSON、None='null'、bool 小写、数字用 str。"""
    assert _c("$.data.obj", "contains", '"k":"v"')["passed"]
    assert _c("$.data.items", "contains", '"a"')["passed"]
    assert _c("$.data.nil", "contains", "null")["passed"]
    assert _c("$.data.ok", "contains", "true")["passed"]
    assert _c("$.data.n", "contains", "1")["passed"]  # 10 含 1
    assert _c("$.data.f", "contains", "2.5")["passed"]


def test_comparator_gt_lt_numeric():
    assert _c("$.data.n", "gt", 9)["passed"]
    assert _c("$.data.n", "gt", "9.5")["passed"]
    assert not _c("$.data.n", "gt", 10)["passed"]
    assert _c("$.data.n", "lt", 11)["passed"]
    assert not _c("$.data.n", "lt", "2")["passed"]
    assert _c("$.data.f", "gt", "2.4")["passed"]
    assert _c("$.data.f", "lt", "2.6")["passed"]
    assert not _c("$.data.f", "gt", "2.50")["passed"]  # Decimal 比较：2.5 == 2.50，不是 >


def test_comparator_gt_lt_non_numeric_is_error_and_false():
    for cmp in ("gt", "lt"):
        bad = _c("$.data.token", cmp, 3)
        assert not bad["passed"] and "需要数值" in bad["error"]
        bad2 = _c("$.data.n", cmp, "abc")
        assert not bad2["passed"] and "需要数值" in bad2["error"]
    # 非有限值（Infinity/NaN 字符串）也判不了，不给 IEEE 特殊值开后门
    assert not _c("$.data.token", "gt", "Infinity")["passed"]


def test_comparator_regex_is_full_match():
    """MS regex 分支是 Pattern.matches()＝整串；'t' 不能匹 'tk'，必须写 't.*'。"""
    assert _c("$.data.token", "regex", "tk")["passed"]
    assert _c("$.data.token", "regex", "t.")["passed"]
    assert not _c("$.data.token", "regex", "t")["passed"]
    assert _c("$.data.n", "regex", r"1\d")["passed"]
    assert not _c("$.data.n", "regex", "1")["passed"]
    bad = _c("$.data.token", "regex", "(unclosed[")
    assert not bad["passed"] and bad["error"].startswith("正则写法不合法：")


def test_comparator_invalid_is_loud_not_silently_equals():
    row = _c("$.data.token", "nonsense", "tk")
    assert not row["passed"] and "不支持的比较符" in row["error"]


def test_comparator_validation_and_schema():
    import pytest

    from app.modules.api_test.schemas import ASSERTION_TYPES, Assertion
    from app.shared.assertions import ASSERT_COMPARATORS, assertion_config_problems

    assert "json_path_equals" in ASSERTION_TYPES
    assert len(ASSERT_COMPARATORS) == 7 and len(set(ASSERT_COMPARATORS)) == 7
    # 配置校验：缺键/None/词表内都可以，词表外（含空串）报出来
    assert assertion_config_problems([{"type": "json_path_equals", "path": "$.a", "expected": 1}]) == []
    assert assertion_config_problems([{"type": "json_path_equals", "path": "$.a", "expected": 1, "comparator": None}]) == []
    for cmp in ASSERT_COMPARATORS:
        assert assertion_config_problems([{"type": "json_path_equals", "path": "$.a", "expected": 1, "comparator": cmp}]) == []
    bad = assertion_config_problems([{"type": "json_path_equals", "path": "$.a", "expected": 1, "comparator": "nope"}])
    assert bad and "comparator" in bad[0] and "不支持" in bad[0]
    assert assertion_config_problems([{"type": "json_path_equals", "path": "$.a", "expected": 1, "comparator": ""}])
    # pydantic 模型同样把词表外值挡在 422
    assert Assertion(type="json_path_equals", path="$.a", expected=1, comparator="gt").comparator == "gt"
    assert Assertion(type="json_path_equals", path="$.a", expected=1).comparator is None
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        Assertion(type="json_path_equals", path="$.a", expected=1, comparator="nope")
    with pytest.raises(ValidationError):
        Assertion(type="json_path_equals", path="$.a", expected=1, comparator="")


def test_comparator_rows_keep_exact_key_set():
    """结果行键集不变（ADB/UI 有精确 set 断言）：comparator 不新塞结果键。"""
    rows = evaluate([{"type": "json_path_equals", "path": "$.data.token", "expected": "tk", "comparator": "contains"}], CR)
    assert set(rows[0]) == {"type", "passed", "expected", "actual", "error", "path"}
    assert rows[0]["error"] is None


def test_default_equals_comparator_prunes_null_cleanly():
    from app.modules.api_test.schemas import Assertion
    from app.shared.assertions import prune_rows

    a = Assertion(type="json_path_equals", path="$.code", expected="0", comparator="equals")
    dumped = a.model_dump(exclude_none=True)
    assert dumped["comparator"] == "equals"
    assert "comparator" not in Assertion(type="json_path_equals", expected=1).model_dump(exclude_none=True)
    assert prune_rows([{"type": "json_path_equals", "path": "$.a", "expected": 1, "comparator": None}]) == [
        {"type": "json_path_equals", "path": "$.a", "expected": 1}]
