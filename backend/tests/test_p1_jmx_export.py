"""P1⑤ 接口 JMX 导出：JMeter JMX 逆映射 + **导入往返自证**（本任务的命门）。

与 test_api_export.py（OpenAPI 往返）同构，三个方向都钉：
① 往返自证（核心验收）：build_jmx_doc 产出的 JMX 文本喂 importer_jmeter.parse，
   §7.1 request 逐字段深比对无损（method/url/params/headers/body/timeout/assertions）；
② 降级如实报：form-data 体 / bearer 鉴权 / regex 断言 / extras（path_params 等）
   在 JMX 无对应元件 → notes 点名「未导出/降级」，parse 后这些位确实缺（不谎称无损）；
③ 服务层分支：非 HTTP（tcp/sql）如实报未导出、草稿（无 request）如实报、勾选过滤、
   重复 id 422、缺失 id 404。

importer_jmeter.parse 是纯函数（不占 HTTP/库），故①②可在纯函数层钉死；③走 client。
"""
from __future__ import annotations

import json
from typing import Any

from app.modules.api_test import importer_jmeter
from app.modules.api_test.export_services import build_jmx_doc

BASE = "https://api.jmxrt.example.com"


def _req(method: str, url: str, **kw: Any) -> dict[str, Any]:
    req: dict[str, Any] = {"method": method, "url": url, "params": [], "headers": [],
                           "body": {"type": "none"}, "timeout_ms": 10000, "assertions": []}
    req.update(kw)
    return req


# 刁钻形状：query+header+非默认 timeout+断言 / json 体 / form 体 / text 体（含 &）/ xml 体 / 断言全家桶
DEFS: list[dict[str, Any]] = [
    {"name": "查询订单", "method": "GET", "path": "/order/{id}", "request": _req(
        "GET", BASE + "/order/{id}",
        params=[["trace", "on"], ["lang", "zh"]], headers=[["X-Tenant", "t1"]],
        timeout_ms=15000, assertions=[{"type": "status_code", "expected": 200}])},
    {"name": "创建订单", "method": "POST", "path": "/order", "request": _req(
        "POST", BASE + "/order", headers=[["Content-Type", "application/json"]],
        body={"type": "json", "content": json.dumps({"sku": "A-1", "count": 2}, ensure_ascii=False)})},
    {"name": "表单改单", "method": "PATCH", "path": "/order", "request": _req(
        "PATCH", BASE + "/order", body={"type": "form", "content": "status=paid&note=ok"})},
    {"name": "文本回传", "method": "PUT", "path": "/order/{id}/text", "request": _req(
        "PUT", BASE + "/order/{id}/text", body={"type": "text", "content": "hello & world"})},
    {"name": "断言全家桶", "method": "GET", "path": "/assert", "request": _req(
        "GET", BASE + "/assert",
        assertions=[{"type": "status_code", "expected": 201},
                    {"type": "body_contains", "expected": "ok"},
                    {"type": "json_path_equals", "path": "$.data.id", "expected": "42"},
                    {"type": "response_time_lt", "timeout_ms": 2000}])},
    {"name": "basic鉴权", "method": "GET", "path": "/basic", "request": _req(
        "GET", BASE + "/basic", auth={"type": "basic", "config": {"username": "u", "password": "p"}})},
]


def _entries():
    return [(d["name"], d["method"], d["path"], d["request"]) for d in DEFS]


def _roundtrip(jmx: str) -> dict[str, dict[str, Any]]:
    """JMX 文本 → parse → {name: request}；parse 必须零错误（有错说明导出形状 importer 吃不下）。"""
    out = importer_jmeter.parse(jmx)
    assert out.errors == [], out.errors
    return {it.name: it.request for it in out.items}


# —————————————————————— ① 往返自证：build_jmx_doc 是 importer_jmeter 的逆 ——————————————————————

def test_roundtrip_is_lossless() -> None:
    jmx, notes = build_jmx_doc(_entries())
    assert notes == [], notes  # 这批形状全部可无损表达，不该有任何降级 note
    got = _roundtrip(jmx)
    assert len(got) == len(DEFS), (len(got), [d["name"] for d in DEFS])
    for d in DEFS:
        assert got[d["name"]] == d["request"], (d["name"], got[d["name"]], d["request"])


def test_jmx_is_valid_jmeter_document() -> None:
    jmx, _ = build_jmx_doc(_entries())
    # 必须是带 XML 声明的 JMeter 测试计划根（不是私有 JSON——这是「真 JMX」的证明）
    assert jmx.startswith("<?xml") and "<jmeterTestPlan" in jmx
    assert "<TestPlan" in jmx and "<ThreadGroup" in jmx and "<HTTPSamplerProxy" in jmx


# —————————————————————— ② 降级如实报：JMX 无对应位 → notes 点名，parse 后确实缺 ——————————————————————

def test_form_data_body_is_reported_not_faked() -> None:
    jmx, notes = build_jmx_doc([("fd", "POST", "/fd", _req(
        "POST", BASE + "/fd", body={"type": "form-data", "content": "[[\"note\",\"a&b\"]]"}))])
    assert any("form-data" in n and "未导出" in n for n in notes), notes
    got = _roundtrip(jmx)["fd"]
    assert got["body"]["type"] == "none", got  # 体确实没导出（不谎称无损）


def test_bearer_auth_is_reported_not_faked() -> None:
    jmx, notes = build_jmx_doc([("ba", "GET", "/ba", _req(
        "GET", BASE + "/ba", auth={"type": "bearer", "config": {"token": "abc"}}))])
    assert any("bearer" in n for n in notes), notes
    got = _roundtrip(jmx)["ba"]
    assert "auth" not in got or got.get("auth") is None, got


def test_unmappable_assertion_is_reported_not_faked() -> None:
    jmx, notes = build_jmx_doc([("rx", "GET", "/rx", _req(
        "GET", BASE + "/rx", assertions=[{"type": "regex", "expected": "ok"}]))])
    assert any("regex" in n and "未导出" in n for n in notes), notes
    got = _roundtrip(jmx)["rx"]
    assert got["assertions"] == [], got  # regex 断言确实没导出


def test_extras_without_jmx_position_are_reported() -> None:
    jmx, notes = build_jmx_doc([("pp", "GET", "/pp/{id}", _req(
        "GET", BASE + "/pp/{id}", path_params=[["id", "42"]]))])
    assert any("路径参数" in n for n in notes), notes
    got = _roundtrip(jmx)["pp"]
    assert "path_params" not in got, got  # extras 确实没导出（importer 吃回的 request 无此位）


def test_xml_body_degrades_to_text_content_lossless() -> None:
    # 降级如实标：raw 体在 importer 只分 json/text（首字符 {[ 且可解析 → json，否则 text），
    # 没有 xml 档——xml 体往返后 type 变 text，但 content 逐字无损（不谎称 type 也无损）。
    jmx, notes = build_jmx_doc([("xml", "POST", "/x", _req(
        "POST", BASE + "/x", body={"type": "xml", "content": "<a b=\"1\">x</a>"}))])
    got = _roundtrip(jmx)["xml"]
    assert got["body"]["type"] == "text", got  # 降级：xml 丢失（变 text）
    assert got["body"]["content"] == "<a b=\"1\">x</a>", got  # 内容无损


def test_url_without_host_is_normalized_not_claimed_lossless() -> None:
    # url 缺 host：整串进 path 并 note；importer 会按 protocol://domain:port/path 拼回（补 http://），
    # 所以不承诺逐字无损——如实断言「有 note + url 被规范化」，不谎称无损。
    jmx, notes = build_jmx_doc([("nh", "GET", "/nh", _req("GET", "/just/a/path"))])
    assert any("缺 host" in n or "无法解析" in n for n in notes), notes
    got = _roundtrip(jmx)["nh"]
    assert got["url"] == "http:///just/a/path", got  # importer 拼回口径：protocol:// + 空 netloc + path
# —————————————————————— ③ 服务层分支：/api/v1/api-jmx-export ——————————————————————

async def _setup(client, make_user, name: str):
    _, h = await make_user(name)
    r = await client.post("/api/v1/projects", json={"name": name + "_proj"}, headers=h)
    return h, r.json()["id"]


async def _mkdef(client, h, pid, d):
    r = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": d["name"], "method": d["method"],
        "path": d["path"], "request": d["request"]}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _jmx_export(client, h, pid, ids=None):
    body: dict[str, Any] = {"project_id": pid}
    if ids is not None:
        body["definition_ids"] = ids
    r = await client.post("/api/v1/api-jmx-export", json=body, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def test_service_export_all_http_roundtrips(client, make_user) -> None:
    h, pid = await _setup(client, make_user, "jmx1")
    ids = {d["name"]: await _mkdef(client, h, pid, d) for d in DEFS}
    out = await _jmx_export(client, h, pid)
    assert out["exported"] == len(DEFS) and out["notes"] == [], out
    got = _roundtrip(out["jmx"])
    assert set(got) == set(ids), (set(got), set(ids))
    for d in DEFS:
        assert got[d["name"]] == d["request"], d["name"]


async def test_service_selection_and_errors(client, make_user) -> None:
    h, pid = await _setup(client, make_user, "jmx2")
    ids = {d["name"]: await _mkdef(client, h, pid, d) for d in DEFS}
    # 勾选过滤：只导一条
    one = await _jmx_export(client, h, pid, ids=[ids["创建订单"]])
    assert one["exported"] == 1 and set(_roundtrip(one["jmx"])) == {"创建订单"}
    # 重复 id → 422
    r = await client.post("/api/v1/api-jmx-export", json={
        "project_id": pid, "definition_ids": [ids["创建订单"], ids["创建订单"]]}, headers=h)
    assert r.status_code == 422, r.text
    # 缺失 id → 404
    r = await client.post("/api/v1/api-jmx-export", json={
        "project_id": pid, "definition_ids": ["不存在id"]}, headers=h)
    assert r.status_code == 404, r.text


async def test_service_skips_non_http_and_draft(client, make_user) -> None:
    h, pid = await _setup(client, make_user, "jmx3")
    await _mkdef(client, h, pid, DEFS[0])
    # 非 HTTP 接口（tcp）：如实报「未导出」，不进 JMX
    r = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "TCP 口", "protocol": "tcp",
        "request": {"host": "127.0.0.1", "port": 9, "payload": "x"}}, headers=h)
    assert r.status_code == 201, r.text
    # 草稿（无 request）：如实报「没有请求」
    r = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "草稿", "method": "GET", "path": "/draft"}, headers=h)
    assert r.status_code == 201, r.text
    out = await _jmx_export(client, h, pid)
    assert out["exported"] == 1, out
    assert any("TCP" in n and "未导出" in n for n in out["notes"]), out["notes"]
    assert any("草稿" in n or "没有请求" in n for n in out["notes"]), out["notes"]
    assert set(_roundtrip(out["jmx"])) == {"查询订单"}

