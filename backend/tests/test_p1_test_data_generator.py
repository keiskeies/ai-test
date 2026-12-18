"""P1⑦ 测试数据生成器：JSON Schema → 测试数据（纯函数，对齐 MS TestDataGenerator）。

按业主裁定 6 条判据钉测（纯函数层，不占 HTTP/库）：
① 典型 schema 覆盖：object/array/enum/default/pattern/minLength-maxLength/format → 类型正确；
② 枚举值在枚举内（钉测）；
③ default 优先（有 default 用 default）；
④ pattern 匹配（re.fullmatch 钉测）；
⑤ 诚实降级：oneOf/anyOf/非法 pattern/不支持 type → notes 点名，不谎称全部生成；
⑥ 不引 faker（stdlib random/re/string 实现）。
service 层另验：非法 JSON → 422（不吞）。
"""
from __future__ import annotations

import json
import re

from app.modules.api_test.test_data_generator import generate_test_data


def _gen(schema: dict) -> tuple[dict, list[str]]:
    return generate_test_data(json.dumps(schema, ensure_ascii=False))


# ① 典型 schema 覆盖：每个字段的类型/形状正确
def test_typical_schema_types() -> None:
    schema = {
        "type": "object",
        "properties": {
            "s": {"type": "string"},
            "i": {"type": "integer"},
            "f": {"type": "number"},
            "b": {"type": "boolean"},
            "arr": {"type": "array", "items": {"type": "string"}},
            "obj": {"type": "object", "properties": {"x": {"type": "integer"}}},
        },
    }
    data, notes = _gen(schema)
    assert notes == [], notes
    assert isinstance(data["s"], str)
    assert isinstance(data["i"], int) and not isinstance(data["i"], bool)
    assert isinstance(data["f"], (int, float))
    assert isinstance(data["b"], bool)
    assert isinstance(data["arr"], list) and all(isinstance(x, str) for x in data["arr"])
    assert isinstance(data["obj"], dict) and isinstance(data["obj"]["x"], int)


# ② 枚举值在枚举内
def test_enum_value_in_enum() -> None:
    schema = {"type": "object", "properties": {
        "status": {"type": "string", "enum": ["active", "inactive", "pending"]},
        "level": {"type": "integer", "enum": [1, 2, 3]},
    }}
    for _ in range(20):  # 多次随机，钉「必在枚举内」而非碰巧一次
        data, notes = _gen(schema)
        assert notes == [], notes
        assert data["status"] in {"active", "inactive", "pending"}, data["status"]
        assert data["level"] in {1, 2, 3}, data["level"]


# ③ default 优先
def test_default_wins() -> None:
    schema = {"type": "object", "properties": {
        "name": {"type": "string", "default": "fixed-name"},
        "age": {"type": "integer", "default": 42, "minimum": 0, "maximum": 100},
        "flag": {"type": "boolean", "default": True},
    }}
    for _ in range(10):
        data, notes = _gen(schema)
        assert notes == [], notes
        assert data["name"] == "fixed-name"
        assert data["age"] == 42
        assert data["flag"] is True


# ④ pattern 匹配（re.fullmatch 钉测）
def test_pattern_matches() -> None:
    cases = [
        ("[A-Z]{3}-[0-9]{4}", r"^[A-Z]{3}-[0-9]{4}$"),
        ("1[0-9]{10}", r"^1[0-9]{10}$"),
        ("\\d{6}", r"^\d{6}$"),
        ("[a-f0-9]{8}", r"^[a-f0-9]{8}$"),
    ]
    for pat, check in cases:
        schema = {"type": "object", "properties": {"code": {"type": "string", "pattern": pat}}}
        for _ in range(10):
            data, notes = _gen(schema)
            assert notes == [], notes
            assert re.fullmatch(check, data["code"]), (pat, data["code"])


# ④b minLength/maxLength 长度约束
def test_min_max_length() -> None:
    schema = {"type": "object", "properties": {
        "short": {"type": "string", "minLength": 2, "maxLength": 5},
        "long": {"type": "string", "minLength": 10, "maxLength": 12},
    }}
    for _ in range(10):
        data, notes = _gen(schema)
        assert notes == [], notes
        assert 2 <= len(data["short"]) <= 5, data["short"]
        assert 10 <= len(data["long"]) <= 12, data["long"]


# ④c format 生成（date-time/date/email/ipv4 格式合法）
def test_formats_valid() -> None:
    schema = {"type": "object", "properties": {
        "dt": {"type": "string", "format": "date-time"},
        "d": {"type": "string", "format": "date"},
        "email": {"type": "string", "format": "email"},
        "ip": {"type": "string", "format": "ipv4"},
    }}
    for _ in range(10):
        data, notes = _gen(schema)
        assert notes == [], notes
        assert re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", data["dt"]), data["dt"]
        assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", data["d"]), data["d"]
        assert re.fullmatch(r"[A-Za-z0-9]+@[A-Za-z0-9]+\.com", data["email"]), data["email"]
        assert re.fullmatch(r"(\d{1,3}\.){3}\d{1,3}", data["ip"]), data["ip"]


# ④d integer/number 的 minimum/maximum 约束
def test_numeric_bounds() -> None:
    schema = {"type": "object", "properties": {
        "age": {"type": "integer", "minimum": 18, "maximum": 65},
        "score": {"type": "number", "minimum": 0.0, "maximum": 100.0},
    }}
    for _ in range(20):
        data, notes = _gen(schema)
        assert notes == [], notes
        assert 18 <= data["age"] <= 65, data["age"]
        assert 0.0 <= data["score"] <= 100.0, data["score"]


# ④e array items 单 schema / tuple 数组
def test_array_items() -> None:
    schema = {"type": "object", "properties": {
        "tags": {"type": "array", "items": {"type": "string"}},
        "pair": {"type": "array", "items": [{"type": "string"}, {"type": "integer"}]},
    }}
    data, notes = _gen(schema)
    assert notes == [], notes
    assert isinstance(data["tags"], list) and all(isinstance(x, str) for x in data["tags"])
    assert isinstance(data["pair"], list) and len(data["pair"]) == 2
    assert isinstance(data["pair"][0], str) and isinstance(data["pair"][1], int)


# ④f allOf 合并
def test_allof_merged() -> None:
    schema = {"type": "object", "allOf": [
        {"type": "object", "properties": {"a": {"type": "string"}}},
        {"type": "object", "properties": {"b": {"type": "integer"}}},
    ]}
    data, notes = _gen(schema)
    assert notes == [], notes
    assert isinstance(data.get("a"), str)
    assert isinstance(data.get("b"), int)


# ⑤ 诚实降级：oneOf/anyOf 点名
def test_combinator_degrades_named() -> None:
    schema = {"type": "object", "properties": {
        "either": {"oneOf": [{"type": "string"}, {"type": "integer"}]},
    }}
    data, notes = _gen(schema)
    joined = "\n".join(notes)
    assert "oneOf" in joined, notes
    assert data.get("either") is None


def test_anyof_degrades_named() -> None:
    schema = {"type": "object", "properties": {
        "x": {"anyOf": [{"type": "string"}]},
    }}
    data, notes = _gen(schema)
    assert any("anyOf" in n for n in notes), notes


# ⑤b 非法 pattern → 降级点名（不吞）
def test_invalid_pattern_degrades() -> None:
    schema = {"type": "object", "properties": {
        "bad": {"type": "string", "pattern": "[unclosed"},
    }}
    data, notes = _gen(schema)
    assert any("pattern" in n for n in notes), notes
    # 回退随机串（仍是 str，不崩）
    assert isinstance(data["bad"], str)


# ⑤c 复杂 pattern（分支/前瞻）→ 降级点名
def test_complex_pattern_degrades() -> None:
    schema = {"type": "object", "properties": {
        "complex": {"type": "string", "pattern": "(foo|bar)|^baz$"},
    }}
    data, notes = _gen(schema)
    assert any("分支" in n or "前瞻" in n or "命名组" in n for n in notes), notes
    assert isinstance(data["complex"], str)


# ⑤d 不支持的 type → 点名
def test_unsupported_type_named() -> None:
    schema = {"type": "object", "properties": {
        "weird": {"type": "null"},
    }}
    data, notes = _gen(schema)
    assert any("null" in n for n in notes), notes


# 非法 JSON → ValueError（service 层转 422）
def test_invalid_json_raises() -> None:
    try:
        generate_test_data("{not json")
        raise AssertionError("应抛 ValueError")
    except ValueError as e:
        assert "合法 JSON" in str(e) or "JSON" in str(e)


def test_non_object_root_raises() -> None:
    try:
        generate_test_data("[1,2,3]")
        raise AssertionError("应抛 ValueError")
    except ValueError as e:
        assert "对象" in str(e)


# service 层：非法 JSON → 422（不吞，调用方看见原话）
async def test_service_invalid_json_422(client, make_user) -> None:
    _, h = await make_user("tdg_user")
    r = await client.post("/api/v1/projects", json={"name": "tdg_proj"}, headers=h)
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    r2 = await client.post("/api/v1/api-test-data-generate",
                           json={"project_id": pid, "json_schema": "{not json"}, headers=h)
    assert r2.status_code == 422, r2.text
    body = r2.json()
    assert "JSON" in json.dumps(body, ensure_ascii=False), body


async def test_service_valid_schema_200(client, make_user) -> None:
    """正常 schema → 200 + data 是 dict + notes 是 list。"""
    _, h = await make_user("tdg_user2")
    r = await client.post("/api/v1/projects", json={"name": "tdg_proj2"}, headers=h)
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    schema = {"type": "object", "properties": {
        "name": {"type": "string"}, "age": {"type": "integer", "minimum": 1, "maximum": 99}}}
    r2 = await client.post("/api/v1/api-test-data-generate",
                           json={"project_id": pid, "json_schema": json.dumps(schema)}, headers=h)
    assert r2.status_code == 200, r2.text
    body = r2.json()
    assert isinstance(body["data"], dict)
    assert isinstance(body["notes"], list)
    assert body["notes"] == []
