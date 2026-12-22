"""D539：json_path_equals 比较符的 JMX 往返与 JMeter 读回语义（纯函数，不起服务）。

双向都钉：
① 6 个非 equals 比较符导出 → importer_jmeter.parse 零 errors → 逐字段深比无损；
   equals（缺省）导出保持老 JMX 形状（ISREGEX=false + ASS_OPTION=EQUALS），回读不带 comparator 键。
② 手写/老 JMX 的读法：ISREGEX 缺键按 JMeter 默认 true 读成 regex；ISREGEX=false + ASS_OPTION
   → 对应 comparator；冲突写法、DOCUMENT、未知 option 如实进 errors 不猜。
"""
from __future__ import annotations

from typing import Any

from app.modules.api_test import importer_jmeter
from app.modules.api_test.export_services import build_jmx_doc

BASE = "https://api.jmxcmp.example.com"


def _req(**kw: Any) -> dict[str, Any]:
    req: dict[str, Any] = {"method": "GET", "url": BASE + "/x", "params": [], "headers": [],
                           "body": {"type": "none"}, "timeout_ms": 10000, "assertions": []}
    req.update(kw)
    return req


def _assertion(**kw: Any) -> dict[str, Any]:
    a = {"type": "json_path_equals", "path": "$.data.value", "expected": "10"}
    a.update(kw)
    return a


def _one(assertion: dict[str, Any]) -> str:
    jmx, _notes = build_jmx_doc([("cmp", "GET", "/x", _req(assertions=[assertion]))])
    return jmx


def test_every_comparator_roundtrips_losslessly() -> None:
    for cmp in ("contains", "not_contains", "not_equals", "gt", "lt", "regex"):
        jmx = _one(_assertion(comparator=cmp))
        out = importer_jmeter.parse(jmx)
        assert out.errors == [], (cmp, out.errors)
        got = out.items[0].request["assertions"][0]
        assert got == _assertion(comparator=cmp), (cmp, got)


def test_equals_is_default_and_roundtrips_without_new_key() -> None:
    for a in (_assertion(), _assertion(comparator="equals")):
        out = importer_jmeter.parse(_one(a))
        assert out.errors == [], out.errors
        got = out.items[0].request["assertions"][0]
        assert "comparator" not in got and got["expected"] == "10"


def test_export_writes_isregex_and_ass_option() -> None:
    from lxml import etree

    def props(cmp: str) -> dict[str, str]:
        root = etree.fromstring(_one(_assertion(comparator=cmp)).encode("utf-8"))
        jp = root.find(".//JSONPathAssertion")
        assert jp is not None
        return {c.get("name"): (c.text or "") for c in jp if c.get("name") in ("ISREGEX", "ASS_OPTION")}

    assert props("regex") == {"ISREGEX": "true", "ASS_OPTION": "REGEX"}
    assert props("contains") == {"ISREGEX": "false", "ASS_OPTION": "CONTAINS"}
    assert props("not_contains") == {"ISREGEX": "false", "ASS_OPTION": "NOT_CONTAINS"}
    assert props("not_equals") == {"ISREGEX": "false", "ASS_OPTION": "NOT_EQUALS"}
    assert props("gt") == {"ISREGEX": "false", "ASS_OPTION": "GT"}
    assert props("lt") == {"ISREGEX": "false", "ASS_OPTION": "LT"}
    assert props("equals") == {"ISREGEX": "false", "ASS_OPTION": "EQUALS"}


def _minimal(extra: str) -> str:
    """手写 JMX 的最小样本：JSONPathAssertion 只写 JSON_PATH/EXPECTED_VALUE 加 extra 的 prop。"""
    return """<?xml version="1.0" encoding="UTF-8"?>
<jmeterTestPlan version="1.2" properties="5.0">
  <hashTree>
    <TestPlan testclass="TestPlan" testname="p" enabled="true"/>
    <hashTree>
      <ThreadGroup testclass="ThreadGroup" testname="g" enabled="true">
        <stringProp name="ThreadGroup.num_threads">1</stringProp>
        <stringProp name="ThreadGroup.ramp_time">1</stringProp>
        <boolProp name="ThreadGroup.scheduler">false</boolProp>
      </ThreadGroup>
      <hashTree>
        <HTTPSamplerProxy testclass="HTTPSamplerProxy" testname="s" enabled="true">
          <stringProp name="HTTPSampler.domain">api.jmxcmp.example.com</stringProp>
          <stringProp name="HTTPSampler.path">/x</stringProp>
          <stringProp name="HTTPSampler.method">GET</stringProp>
        </HTTPSamplerProxy>
        <hashTree>
          <JSONPathAssertion testclass="JSONPathAssertion" testname="j" enabled="true">
            <stringProp name="JSON_PATH">$.a</stringProp>
            <stringProp name="EXPECTED_VALUE">10</stringProp>
""" + extra + """
          </JSONPathAssertion>
        </hashTree>
      </hashTree>
    </hashTree>
  </hashTree>
</jmeterTestPlan>"""


def _parse_one(extra: str):
    out = importer_jmeter.parse(_minimal(extra))
    return out


def test_import_default_isregex_true_when_prop_missing() -> None:
    """野生 JMX 常不写 ISREGEX：JMeter getPropertyAsBoolean 缺省 true ⇒ 必须读成 regex 不是 equals。"""
    out = _parse_one("")
    assert out.errors == [], out.errors
    got = out.items[0].request["assertions"][0]
    assert got["type"] == "json_path_equals" and got["comparator"] == "regex"
    assert got["expected"] == "10"


def test_import_isregex_false_reads_ass_option() -> None:
    out = _parse_one("<boolProp name=\"ISREGEX\">false</boolProp>\n"
                     "            <stringProp name=\"ASS_OPTION\">CONTAINS</stringProp>")
    assert out.errors == [], out.errors
    got = out.items[0].request["assertions"][0]
    assert got["comparator"] == "contains"
    # 大写 option → 小写 comparator，其余字段不动
    assert got["path"] == "$.a" and got["expected"] == "10"


def test_import_isregex_false_without_option_is_equals_no_key() -> None:
    """ISREGEX=false + option 空 → MS 的「相等」：不落 comparator 键，保持旧形状。"""
    out = _parse_one("<boolProp name=\"ISREGEX\">false</boolProp>")
    assert out.errors == [], out.errors
    got = out.items[0].request["assertions"][0]
    assert "comparator" not in got


def test_import_regex_option_and_isregex_true() -> None:
    out = _parse_one("<boolProp name=\"ISREGEX\">true</boolProp>\n"
                     "            <stringProp name=\"ASS_OPTION\">REGEX</stringProp>")
    assert out.errors == [], out.errors
    assert out.items[0].request["assertions"][0]["comparator"] == "regex"


def test_import_conflicting_isregex_and_option_is_reported() -> None:
    out = _parse_one("<boolProp name=\"ISREGEX\">true</boolProp>\n"
                     "            <stringProp name=\"ASS_OPTION\">CONTAINS</stringProp>")
    assert any("冲突" in e for e in out.errors), out.errors
    assert out.items and out.items[0].request["assertions"] == []


def test_import_document_option_and_unknown_option_are_rejected_loudly() -> None:
    out = _parse_one("<boolProp name=\"ISREGEX\">false</boolProp>\n"
                     "            <stringProp name=\"ASS_OPTION\">DOCUMENT</stringProp>")
    assert any("DOCUMENT" in e for e in out.errors), out.errors
    assert out.items[0].request["assertions"] == []
    out2 = _parse_one("<boolProp name=\"ISREGEX\">false</boolProp>\n"
                      "            <stringProp name=\"ASS_OPTION\">WHATEVER</stringProp>")
    assert any("WHATEVER" in e for e in out2.errors), out2.errors
    assert out2.items[0].request["assertions"] == []
