"""D494 判据刀：D400 那批字段必须穿过导出→导入活着回来。

D492 补的是键值行的三位，补完顺手量了一遍同一个请求对象的其余字段，四个洞原样还在：

- `path_params`：导出端只按 URL 里的 `{名称}` 写 `{"name","in":"path","required":true}`，
  **值、描述、停用位一个字都不进文件**；导入端 `_openapi_op` 的 loc 分支根本没有 `path`
  这一支——路径参数读进来就被丢掉。两头各丢一次。
- `timeouts`（连接/响应双超时）：导出没有落点，导入也没有读回。
- `follow_redirects`：同上。这三项都是「编辑页填了、导出文件里没有、重导入变回缺省」。
- `response`（D400 响应契约）：整个键消失。

这跟 D492/D378 是同一族：字段有消费方（执行核 `_expand_path` 真读 path_params）、有界面、
有存盘，只有导出这条通道没接。所以这一刀钉的是**往返**，不是"导出文件里有没有这几个字"。

钉的契约：
1. 三项平台独有语义走 `x-tp-*` 扩展（OpenAPI 没有对应概念位），扩展一律**只在需要时才写**：
   没填过的接口导出文件和 D494 之前逐字节相同。
2. 路径参数的值/描述/停用走 `x-tp-required` + 规范位 description + `x-tp-disabled`，
   但**导入端不读路径参数的 `required` 当必填**——OpenAPI 对 path 参数强制 `required: true`
   （规范原文：`in: path` 时该属性 REQUIRED 且 MUST be true），它表达的是"模板必须填"，
   不是界面上那个「必填」勾选框。混用会把「没勾必填」的路径参数重导入成勾上。
3. 外来文档里的路径参数（没带我们的扩展）不凭空长出 `path_params` 键：URL 里已经有 `{名称}`，
   值本来就是空，凭空加键等于让每一版快照多一项且 diff 出噪声。
4. 扩展内容按类型校验后再收，坏值如实丢掉而不是 422 整份文档（与 x-tp-assertions 同一口径）。
"""
from __future__ import annotations

import json
from typing import Any

from app.modules.api_test.export_services import build_openapi_doc
from app.modules.api_test.importers import parse_openapi3

BASE = "https://api.d494.example.com"


def _req(method: str, url: str, **kw: Any) -> dict[str, Any]:
    req: dict[str, Any] = {"method": method, "url": url, "params": [], "headers": [],
                           "body": {"type": "none"}, "timeout_ms": 10000, "assertions": []}
    req.update(kw)
    return req


def _roundtrip(request: dict[str, Any], path: str = "/order/{id}") -> dict[str, Any]:
    doc, notes = build_openapi_doc([("一条", "GET", path, request)])
    assert notes == [], notes
    out = parse_openapi3(json.dumps(doc, ensure_ascii=False))
    assert out.errors == [], out.errors
    assert len(out.items) == 1
    return out.items[0].request


# ————————————————— 1. 三项扩展：填了就回来 —————————————————

def test_timeouts_and_follow_redirects_survive() -> None:
    src = _req("GET", BASE + "/order/{id}",
               timeouts={"connect_ms": 5000, "response_ms": 6000}, follow_redirects=True)
    got = _roundtrip(src)
    assert got["timeouts"] == {"connect_ms": 5000, "response_ms": 6000}
    assert got["follow_redirects"] is True


def test_response_contract_survives() -> None:
    src = _req("GET", BASE + "/order/{id}", response={
        "headers": [["X-Trace", "1", "1", "链路号"]],
        "examples": [{"status": 201, "body": '{"ok":true}', "description": "建好了",
                      "headers": [["X-R", "2"]]}]})
    got = _roundtrip(src)
    assert got["response"] == src["response"]


# ————————————————— 2. 路径参数：值与元信息回来 —————————————————

# 三个名字都得是 URL 里的真占位：OpenAPI 要求 `in: path` 的参数名必须对应 path 里的模板表达式，
# 表里写了 URL 没有的名字是导不进 parameters 的（那种行单独钉，见下面的 orphan 一刀）。
PATH_URL = "/order/{id}/{sid}/{off}"


def test_path_param_values_and_meta_survive() -> None:
    src = _req("GET", BASE + PATH_URL, path_params=[
        ["id", "7"],                       # 只填值：两元
        ["sid", "9", "1", "会话号"],        # 勾必填 + 描述
        ["off", "0", "0", "", "0"],        # 停用
    ])
    got = _roundtrip(src, PATH_URL)
    assert got["path_params"] == src["path_params"], got["path_params"]


def test_path_param_row_order_survives() -> None:
    """深比对是列表比对：表的行序也得活着回来（parameters 数组顺序无语义，可按行序写）。"""
    src = _req("GET", BASE + PATH_URL, path_params=[["off", "3"], ["sid", "9"], ["id", "7"]])
    got = _roundtrip(src, PATH_URL)
    assert got["path_params"] == [["off", "3"], ["sid", "9"], ["id", "7"]], got["path_params"]


def test_path_param_not_in_url_is_reported_not_silently_dropped() -> None:
    """表里写了 URL 没有的名字：OpenAPI 放不下，但必须报出来，不许静默少一行。"""
    src = _req("GET", BASE + "/order/{id}", path_params=[["id", "7"], ["ghost", "x"]])
    doc, notes = build_openapi_doc([("一条", "GET", "/order/{id}", src)])
    assert any("ghost" in n for n in notes), notes
    got = parse_openapi3(json.dumps(doc, ensure_ascii=False)).items[0].request
    assert got["path_params"] == [["id", "7"]], got["path_params"]


def test_path_param_unchecked_required_is_not_invented() -> None:
    """OpenAPI 对 path 参数强制 required:true，导入端不许拿它当界面必填。"""
    src = _req("GET", BASE + "/order/{id}", path_params=[["id", "7", "0", "只填描述"]])
    got = _roundtrip(src)
    assert got["path_params"] == [["id", "7", "0", "只填描述"]], got["path_params"]
    # 而且导出文件里那条确实带着规范位 required:true（外部工具要的是规范形状）
    doc, _ = build_openapi_doc([("一条", "GET", "/order/{id}", src)])
    entry = [p for p in doc["paths"]["/order/{id}"]["get"]["parameters"]
             if p.get("in") == "path" and p["name"] == "id"][0]
    assert entry["required"] is True



# ————————————————— 3. 没填过的形状不许漂 —————————————————

def test_plain_request_bytes_unchanged() -> None:
    """没填这些字段的接口，导出文件与 D494 之前逐键相同（三个扩展一个都不许出现）。"""
    src = _req("GET", BASE + "/order/{id}", params=[["trace", "on"]])
    doc, notes = build_openapi_doc([("一条", "GET", "/order/{id}", src)])
    assert notes == [], notes
    op = doc["paths"]["/order/{id}"]["get"]
    assert not [k for k in op if k in ("x-tp-timeouts", "x-tp-follow-redirects", "x-tp-response")]
    assert op["parameters"] == [
        {"name": "id", "in": "path", "required": True, "schema": {"type": "string"}},
        {"name": "trace", "in": "query", "example": "on"}]
    got = parse_openapi3(json.dumps(doc, ensure_ascii=False)).items[0].request
    assert "path_params" not in got, got
    assert "timeouts" not in got and "follow_redirects" not in got and "response" not in got


def test_foreign_doc_path_param_does_not_grow_a_key() -> None:
    """外来 OpenAPI 的路径参数没有我们的扩展 ⇒ 不凭空产 path_params（URL 里已经有占位）。"""
    doc = {"openapi": "3.0.1", "servers": [{"url": BASE}],
           "paths": {"/order/{id}": {"get": {
               "summary": "外来", "responses": {"200": {"description": "ok"}},
               "parameters": [{"name": "id", "in": "path", "required": True,
                               "description": "订单号", "schema": {"type": "string"}}]}}}}
    out = parse_openapi3(json.dumps(doc, ensure_ascii=False))
    assert out.errors == []
    assert "path_params" not in out.items[0].request


# ————————————————— 4. 坏扩展丢掉而不是炸整份文档 —————————————————

def test_malformed_extensions_are_dropped_not_fatal() -> None:
    doc = {"openapi": "3.0.1", "servers": [{"url": BASE}],
           "paths": {"/x": {"get": {
               "summary": "坏扩展", "responses": {"200": {"description": "ok"}},
               "x-tp-timeouts": {"connect_ms": "abc"},
               "x-tp-follow-redirects": "yes",
               "x-tp-response": "不是对象"}}}}
    out = parse_openapi3(json.dumps(doc, ensure_ascii=False))
    assert out.errors == [], out.errors
    req = out.items[0].request
    for k in ("timeouts", "follow_redirects", "response"):
        assert k not in req, (k, req)
