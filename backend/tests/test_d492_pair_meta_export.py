"""D492 判据刀：键值行的必填 / 描述 / 启用开关必须穿过导出→导入活着回来。

这张卡是**切片 4 的前置**，不是它的附属。业主给的 MS 截图里请求头那一表有描述列，
但在动手画这一列之前先量了一遍消费方，结果是"一个都没有"：

- `execution/core` 按口径只读前两位（必填/描述是文档面，D288 自己写的），这不算洞；
- 真洞在**导出**：`export_services._operation` 原来对 params/headers 只写
  `{"name","in","example"}` —— 必填位与描述位**一个字都不进文件**；
- 第二个洞在**导入**：`importers` 三个入口（`_openapi_op` 的 query/header 两支 + `_pair_list`）
  一律硬写两位 `[名, 值]`，外部文档里的 `required` / `description` 读都不读；
- 第三个洞是 D491 漏在导出侧的那一刀：关掉的行导出后没有落点，重导入就变成**开着的行**。

⇒ 只在前端加一列 = 「填了、被丢掉」的复刻（D378 那一族，本仓反复登记）。所以顺序是
先把写侧与往返接通，再画列。

钉的契约：
1. 导出的参数对象用 OpenAPI 的**规范位**承载元信息（`required` / `description`），
   启用开关没有规范位 ⇒ 走 `x-tp-disabled` 扩展；三个位都**只在需要时才写**（两元行
   导出后仍是干净的 `{"name","in","example"}`，改版式不会把每份导出文件撑大）。
2. 导入读回同一套位（外加 Postman 的 `disabled`），形状一律由 `pairs.pair_wide` 决定——
   词表只有一份，导入器不许自己拼宽度。
3. 导出→导入 §7.1 深比对逐字段相等，含四元与五元行。
4. 没标元信息的外部文档形状**不变**（仍是两元）：这条钉的是"别把往返当借口改老形状"。
"""
from __future__ import annotations

import json
from typing import Any

from app.modules.api_test.export_services import build_openapi_doc
from app.modules.api_test.importers import parse_openapi3, parse_postman
from app.shared.pairs import pair_problems, pair_wide

BASE = "https://api.meta.example.com"


def _req(method: str, url: str, **kw: Any) -> dict[str, Any]:
    req: dict[str, Any] = {"method": method, "url": url, "params": [], "headers": [],
                           "body": {"type": "none"}, "timeout_ms": 10000, "assertions": []}
    req.update(kw)
    return req


# —————————————————————— 1. 写侧：pair_wide 只长在真需要的时候 ——————————————————————

def test_pair_wide_widths() -> None:
    assert pair_wide("a", "1") == ["a", "1"]
    assert pair_wide("a", "1", required=True) == ["a", "1", "1", ""]
    assert pair_wide("a", "1", description="页码") == ["a", "1", "0", "页码"]
    # 只关掉开关：先补齐 3/4 位再挂第五位（词表只认 2/4/5）
    assert pair_wide("a", "1", enabled=False) == ["a", "1", "0", "", "0"]
    assert pair_wide("a", "1", required=True, description="页码", enabled=False) == \
           ["a", "1", "1", "页码", "0"]
    # 描述只有空白 = 没填：不许凭空白长出四元
    assert pair_wide("a", "1", description="   ") == ["a", "1"]


def test_pair_wide_output_is_always_vocabulary_legal() -> None:
    """写侧产出的每个形状，权威读侧都必须判合法（否则导入器自己产 422）。"""
    for row in (
        pair_wide("a", "1"),
        pair_wide("a", "1", required=True),
        pair_wide("a", "1", description="描述"),
        pair_wide("a", "1", enabled=False),
        pair_wide("a", "1", required=True, description="描述", enabled=False),
    ):
        assert pair_problems(row, allow_meta=True) == []


# —————————————————————— 2. 导出：元信息进文件 ——————————————————————

_META_DEFS: list[dict[str, Any]] = [
    {"name": "带元信息的查询", "method": "GET", "path": "/order", "request": _req(
        "GET", BASE + "/order",
        # 两元 / 四元必填 / 四元只有描述 / 五元关掉 / 五元必填又关掉 —— 五种形状一次过
        params=[["plain", "0"], ["page", "1", "1", "页码，从 1 开始"],
                ["lang", "zh", "0", "语言"], ["gone", "x", "0", "", "0"],
                ["half", "y", "1", "必填但停用", "0"]],
        headers=[["X-Tenant", "t1", "1", "租户号"], ["X-Off", "z", "0", "", "0"]])},
]


def _params_of(doc: dict[str, Any], path: str = "/order") -> list[dict[str, Any]]:
    op = doc["paths"][path]["get"]
    return [p for p in op["parameters"] if p.get("in") in ("query", "header")]


def test_export_carries_meta_in_canonical_slots() -> None:
    doc, notes = build_openapi_doc([(d["name"], d["method"], d["path"], d["request"]) for d in _META_DEFS])
    assert notes == [], notes
    by = {(p["in"], p["name"]): p for p in _params_of(doc)}
    # 两元行保持干净：没有 required / description / x-tp-disabled 三个键
    assert by["query", "plain"] == {"name": "plain", "in": "query", "example": "0"}
    # 必填 → OpenAPI 规范位 required；描述 → 规范位 description
    assert by["query", "page"]["required"] is True
    assert by["query", "page"]["description"] == "页码，从 1 开始"
    # 只有描述、不必填 ⇒ 不写 required（query/header 参数在 OpenAPI 里缺省就是 false）
    assert "required" not in by["query", "lang"]
    assert by["query", "lang"]["description"] == "语言"
    # 停用 → 扩展位（OpenAPI 没有"先不发"的概念位；整条不写会连名与值一起丢）
    assert by["query", "gone"]["x-tp-disabled"] is True
    assert by["query", "half"]["x-tp-disabled"] is True and by["query", "half"]["required"] is True
    assert by["header", "X-Tenant"]["required"] is True
    assert by["header", "X-Tenant"]["description"] == "租户号"
    assert by["header", "X-Off"]["x-tp-disabled"] is True


# —————————————————————— 3. 往返：§7.1 逐字段回来 ——————————————————————

def test_roundtrip_keeps_meta_and_enable_flag() -> None:
    doc, _notes = build_openapi_doc(
        [(d["name"], d["method"], d["path"], d["request"]) for d in _META_DEFS])
    out = parse_openapi3(json.dumps(doc, ensure_ascii=False))
    assert out.errors == []
    assert len(out.items) == 1
    got = out.items[0].request
    want = _META_DEFS[0]["request"]
    assert got["params"] == want["params"], got["params"]
    assert got["headers"] == want["headers"], got["headers"]


def test_import_reads_meta_of_foreign_doc() -> None:
    """外来 OpenAPI（不是我们导出的）里的 required / description 也不再被丢掉。"""
    doc = {"openapi": "3.0.0", "servers": [{"url": BASE}],
           "paths": {"/x": {"get": {
               "summary": "外来", "responses": {"200": {"description": "ok"}},
               "parameters": [
                   {"name": "page", "in": "query", "required": True,
                    "description": "页码", "example": "1"},
                   {"name": "X-Tenant", "in": "header", "required": True,
                    "description": "租户号", "schema": {"type": "string", "example": "t"}},
                   {"name": "plain", "in": "query", "example": "0"}]}}}}
    out = parse_openapi3(json.dumps(doc, ensure_ascii=False))
    assert out.errors == []
    req = out.items[0].request
    assert ["page", "1", "1", "页码"] in req["params"]
    assert ["X-Tenant", "t", "1", "租户号"] in req["headers"]
    # 没标元信息的条目仍是两元（老形状不动）
    assert ["plain", "0"] in req["params"]


def test_postman_disabled_row_stays_disabled() -> None:
    """Postman 的 `disabled` 是同一概念的另一个键名；不读它 = 导入后自己开了。"""
    doc = {"info": {"name": "p"}, "item": [{
        "name": "关掉一条头", "request": {
            "method": "POST", "url": BASE + "/p",
            "header": [{"key": "X-On", "value": "1"},
                       {"key": "X-Off", "value": "2", "disabled": True}]}}]}
    out = parse_postman(json.dumps(doc, ensure_ascii=False))
    assert out.errors == []
    assert ["X-On", "1"] in out.items[0].request["headers"]
    assert ["X-Off", "2", "0", "", "0"] in out.items[0].request["headers"]


# —————————————————————— 4. 老形状不许漂 ——————————————————————

def test_plain_doc_unchanged_and_old_roundtrip_still_lossless() -> None:
    doc, notes = build_openapi_doc([
        ("普通", "GET", "/a", _req("GET", BASE + "/a",
                                   params=[["trace", "on"]], headers=[["X-Tenant", "t1"]]))])
    assert notes == [], notes
    assert _params_of(doc, "/a") == [
        {"name": "trace", "in": "query", "example": "on"},
        {"name": "X-Tenant", "in": "header", "example": "t1"}]
    out = parse_openapi3(json.dumps(doc, ensure_ascii=False))
    assert out.items[0].request["params"] == [["trace", "on"]]
    assert out.items[0].request["headers"] == [["X-Tenant", "t1"]]
