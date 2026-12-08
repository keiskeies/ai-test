"""D347：HAR 导入（审计 A15，§147 只落接口定义腿；HAR→场景 / MS 自有导出包另裁不做）。

HAR 浏览器录制 → 接口定义。覆盖：
1. 词表：source 集含 har（前端 ImportSource 与后端 IMPORT_SOURCES 同源）。
2. 解析腿（纯函数，静态）：entry→§7.1 请求、queryString→params、headers 丢 Host、
   postData 按 mimeType 归 json/form/text、坏条目收人话进 errors 不抛。
3. 预览/提交腿（DB）：HAR 走 /api-import-preview + /api-import-commit，冲突键 method+归一路径。
"""
from __future__ import annotations

import json

from app.modules.api_test import importers

_BASE = "/api/v1"


# ══════════ 1. 词表 ══════════
def test_import_sources_include_har() -> None:
    from app.modules.api_test.schemas import IMPORT_SOURCES

    assert "har" in IMPORT_SOURCES
    # 与既有三源并存，不是替换（第四源是新增，前五源一个不缺）。
    assert {"openapi3", "swagger2", "postman"} <= IMPORT_SOURCES


# ══════════ 2. 解析腿（纯函数） ══════════
def _har(entries: list[dict]) -> str:
    return json.dumps({"log": {"version": "1.2", "entries": entries}})


def test_har_single_entry_full() -> None:
    har = _har([{
        "request": {
            "method": "POST",
            "url": "https://api.example.com/orders?asc=true&n=2",
            "queryString": [{"name": "asc", "value": "true"}, {"name": "n", "value": "2"}],
            "headers": [
                {"name": "Host", "value": "api.example.com"},
                {"name": "Content-Type", "value": "application/json"},
                {"name": "X-Token", "value": "t1"},
            ],
            "postData": {"mimeType": "application/json", "text": '{"a": 1}'},
        },
    }])
    out = importers.parse_har(har)
    assert out.errors == []
    assert len(out.items) == 1
    it = out.items[0]
    assert it.method == "POST" and it.path == "/orders"
    assert it.request["url"] == "https://api.example.com/orders?asc=true&n=2"
    # queryString 落到 params [[k,v]]
    assert it.request["params"] == [["asc", "true"], ["n", "2"]]
    # Host 被丢，其余 header 保留（顺序保持）
    assert it.request["headers"] == [["Content-Type", "application/json"], ["X-Token", "t1"]]
    # json 体
    assert it.request["body"] == {"type": "json", "content": '{"a": 1}'}
    assert it.request["assertions"] == []


def test_har_form_and_text_bodies() -> None:
    har = _har([
        {"request": {"method": "POST", "url": "https://h/x",
                     "postData": {"mimeType": "application/x-www-form-urlencoded",
                                  "text": "a=1&b=2"}}},
        {"request": {"method": "GET", "url": "https://h/y"}},
    ])
    out = importers.parse_har(har)
    assert out.errors == []
    assert out.items[0].request["body"] == {"type": "form", "content": "a=1&b=2"}
    # 无 postData ⇒ none 体
    assert out.items[1].request["body"] == {"type": "none"}


def test_har_bad_json_body_reports_but_keeps_json_type() -> None:
    har = _har([{"request": {"method": "POST", "url": "https://h/z",
                             "postData": {"mimeType": "application/json", "text": "{notjson"}}}])
    out = importers.parse_har(har)
    # mime 显式是 json ⇒ 类型保持 json（不丢条目、不降成 text），坏体报人话进 errors。
    assert any("JSON" in e for e in out.errors)
    assert out.items[0].request["body"]["type"] == "json"
    assert out.items[0].request["body"]["content"] == "{notjson"


def test_har_missing_log_and_empty_entries() -> None:
    assert importers.parse_har('{"foo": 1}').errors, "缺 log 应报人话"
    assert importers.parse_har(_har([])).errors, "空 entries 应报人话"
    out = importers.parse_har(_har([{"response": {"status": 200}}]))
    assert out.errors, "缺 request 应报人话不抛"


def test_har_unknown_method_skipped() -> None:
    out = importers.parse_har(_har([{"request": {"method": "CONNECT", "url": "https://h/c"}}]))
    assert out.items == []
    assert any("CONNECT" in e for e in out.errors)


# ══════════ 3. 预览/提交腿（DB） ══════════
async def test_har_preview_and_commit(client, make_user) -> None:
    _, h = await make_user("d347a", admin=True)
    r = await client.post(_BASE + "/projects", json={"name": "D347 HAR"}, headers=h)
    assert r.status_code == 201, r.text
    pid = r.json()["id"]

    har = _har([
        {"request": {"method": "POST", "url": "https://api.example.com/login",
                     "headers": [{"name": "Host", "value": "api.example.com"},
                                 {"name": "Content-Type", "value": "application/json"}],
                     "postData": {"mimeType": "application/json", "text": '{"u": "a"}'}}},
    ])
    prev = await client.post(_BASE + "/api-import-preview",
                             json={"project_id": pid, "source": "har", "text": har}, headers=h)
    assert prev.status_code == 200, prev.text
    body = prev.json()
    assert body["new_count"] == 1 and body["conflict_count"] == 0
    item = body["items"][0]
    assert item["method"] == "POST" and item["path"] == "/login"
    assert item["exists"] is False

    # 提交：走覆盖/新增流程落库
    commit = await client.post(_BASE + "/api-import-commit", json={
        "project_id": pid,
        "items": [{
            "name": item["name"], "method": item["method"], "path": item["path"],
            "request": item["request"], "strategy": "overwrite", "definition_id": None,
        }],
    }, headers=h)
    assert commit.status_code == 200, commit.text
    assert commit.json()["created"] == 1

    # 再预览一次同一 HAR：现在该键已存在 ⇒ 冲突
    prev2 = await client.post(_BASE + "/api-import-preview",
                              json={"project_id": pid, "source": "har", "text": har}, headers=h)
    assert prev2.json()["conflict_count"] == 1 and prev2.json()["new_count"] == 0


async def test_har_bad_source_rejected(client, make_user) -> None:
    _, h = await make_user("d347b", admin=True)
    r = await client.post(_BASE + "/projects", json={"name": "D347 源"}, headers=h)
    pid = r.json()["id"]
    # 探针源换过：这一条原本拿 `jmeter` 当"我们不认的格式"，P0 Phase 2.4 之后 jmeter 是
    # 受支持源（白名单六源），拿它当反例会一直绿得没意义。soapui 是没解析器的那一类。
    bad = await client.post(_BASE + "/api-import-preview",
                            json={"project_id": pid, "source": "soapui",
                                  "text": "{}"}, headers=h)
    assert bad.status_code == 422
