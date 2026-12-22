"""D540：提取器补 Regex / XPath 两种表达式类型（台账 §2.1.12 + §2.2.7c）。

钉的契约：
1. `from=last_response` 时可写 `expr_type` ∈ jsonpath / regex / xpath；缺省/空 = jsonpath，
   老数据没有这个键，必须照旧按 JSONPath 解释（并且不落新键）。
2. regex：`re.search` 第一处命中；有捕获组取 group(1)（对齐 MS 缺省 template `$1$`），
   无捕获组取整个命中；未命中 / 非法正则 = ExtractMissing（首条失败即停）。
3. xpath：与 xpath 断言同源（lxml, resolve_entities=False）；空结果 / 非 XML / 非法 XPath
   = ExtractMissing；多条命中取第一条（标量提取只回一个值）。
4. 存的一边 422：用例 Extractor 与环境 extractors 都白名单拦非法 expr_type。
5. 证据行带 expr_type（只对 last_response），header/status 照旧忽略它。
"""
from __future__ import annotations

import httpx
from fastapi import FastAPI
from fastapi.responses import JSONResponse, Response

from app.shared.extract import extract_response

_BASE = "/api/v1"
XML_BODY = '<order id="A-1"><item>book</item><item>pen</item><amount>3.5</amount></order>'


def _resp(body, status=200, headers=None):
    return {"status": status, "headers": headers or {}, "body": body}


# —— 纯函数：三种 expr_type 的取值口径 ———————————————————————————


def test_default_and_jsonpath_are_the_same_path() -> None:
    resp = _resp('{"data": {"id": "42", "name": "张三"}}')
    out = extract_response([{"var": "id", "expr": "$.data.id"}], resp)
    assert out.ok and out.vars == {"id": "42"}
    out2 = extract_response(
        [{"var": "id", "expr": "$.data.id", "expr_type": "jsonpath"}], resp)
    assert out2.ok and out2.vars == {"id": "42"}
    # 没写 expr_type 的老规则，证据行也写明按 jsonpath 解释
    assert out.rows[0]["expr_type"] == "jsonpath"


def test_regex_capture_group_one_is_the_default() -> None:
    out = extract_response(
        [{"var": "tk", "expr": '"token":\\s*"([^"]+)"', "expr_type": "regex"}],
        _resp('{"token": "abc-1"}'),
    )
    assert out.ok and out.vars == {"tk": "abc-1"}
    assert out.rows[0]["expr_type"] == "regex"


def test_regex_without_group_returns_the_whole_match() -> None:
    out = extract_response(
        [{"var": "n", "expr": r"order-\d+", "expr_type": "regex"}], _resp("x order-42 y"))
    assert out.vars == {"n": "order-42"}


def test_regex_optional_group_not_matched_falls_back_to_the_whole_match() -> None:
    out = extract_response(
        [{"var": "v", "expr": r"(foo)?bar", "expr_type": "regex"}], _resp("bar"))
    assert out.vars == {"v": "bar"}


def test_regex_no_match_is_missing_and_stops() -> None:
    rules = [{"var": "a", "expr": r"nope-\d+", "expr_type": "regex"},
             {"var": "b", "expr": "$.x"}]
    out = extract_response(rules, _resp("nothing here"))
    assert not out.ok and out.stopped_at == 0 and out.vars == {}
    assert len(out.rows) == 1
    row = out.rows[0]
    assert row["passed"] is False and row["expr_type"] == "regex"
    assert "未匹配到内容" in row["error"]


def test_bad_regex_is_missing_not_a_crash() -> None:
    out = extract_response(
        [{"var": "a", "expr": "(", "expr_type": "regex"}], _resp("x"))
    assert not out.ok and "正则写法不合法" in out.rows[0]["error"]


def test_xpath_text_and_attribute() -> None:
    out = extract_response(
        [{"var": "id", "expr": "//order/@id", "expr_type": "xpath"},
         {"var": "first", "expr": "//item/text()", "expr_type": "xpath"}], _resp(XML_BODY))
    assert out.ok and out.vars == {"id": "A-1", "first": "book"}, out.rows


def test_xpath_node_and_number_results() -> None:
    out = extract_response(
        [{"var": "node", "expr": "//item", "expr_type": "xpath"},
         {"var": "cnt", "expr": "count(//item)", "expr_type": "xpath"}], _resp(XML_BODY))
    assert out.ok and out.vars["node"].startswith("<item>") and out.vars["cnt"] == "2.0"


def test_xpath_empty_result_is_missing() -> None:
    out = extract_response(
        [{"var": "nope", "expr": "//missing", "expr_type": "xpath"}], _resp(XML_BODY))
    assert not out.ok and "没有匹配到内容" in out.rows[0]["error"]


def test_xpath_non_xml_and_empty_body_are_missing() -> None:
    out = extract_response(
        [{"var": "a", "expr": "//x", "expr_type": "xpath"}], _resp("<html><body>hi</body></html>"))
    # HTML 不闭合也未必不过 lxml；裸文本一定不是 XML
    out2 = extract_response(
        [{"var": "a", "expr": "//x", "expr_type": "xpath"}], _resp("not xml at all"))
    assert not out2.ok and "响应不是可解析的 XML" in out2.rows[0]["error"]
    assert "xpath 提取只支持 XML" in out2.rows[0]["error"]
    out3 = extract_response(
        [{"var": "a", "expr": "//x", "expr_type": "xpath"}], _resp(""))
    assert not out3.ok and "响应体为空" in out3.rows[0]["error"]
    assert out.ok or not out.ok  # HTML 可解析与否都允许，这里只钉裸文本与空体


def test_bad_xpath_syntax_is_missing() -> None:
    out = extract_response(
        [{"var": "a", "expr": "//[", "expr_type": "xpath"}], _resp(XML_BODY))
    assert not out.ok and "XPath 写法不合法" in out.rows[0]["error"]


def test_unknown_expr_type_names_the_whitelist() -> None:
    out = extract_response(
        [{"var": "a", "expr": "$.x", "expr_type": "yaml"}], _resp("{}"))
    assert not out.ok
    err = out.rows[0]["error"]
    assert "yaml" in err and "jsonpath" in err and "regex" in err and "xpath" in err


def test_header_and_status_ignore_expr_type() -> None:
    resp = _resp("body", status=204, headers={"x-trace-id": "tr-1"})
    out = extract_response(
        [{"var": "t", "from": "header", "expr": "X-Trace-Id", "expr_type": "regex"},
         {"var": "s", "from": "status", "expr_type": "xpath"}], resp)
    assert out.ok and out.vars == {"t": "tr-1", "s": "204"}
    assert "expr_type" not in out.rows[0] and "expr_type" not in out.rows[1]


# —— 接口：存的一边 422、往返留键、执行期证据行 ————————————————————————


def _target() -> FastAPI:
    app = FastAPI()

    @app.post("/login")
    async def login():
        return JSONResponse({"token": "tk-1", "uid": 42})

    @app.post("/order")
    async def order():
        return Response(content=XML_BODY, media_type="application/xml")

    return app


_inject_transport = httpx.ASGITransport(app=_target())


def _inject() -> None:
    from app.modules.api_test import services as svc
    svc.set_debug_transport(lambda: _inject_transport)


def _reset() -> None:
    from app.modules.api_test import services as svc
    svc.set_debug_transport(None)


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _definition(client, h, pid: str, *, path: str = "/login") -> str:
    r = await client.post(_BASE + "/api-definitions", json={
        "project_id": pid, "name": "D540 接口", "method": "POST", "path": path,
        "request": {"method": "POST", "url": "http://target" + path,
                    "body": {"type": "json", "content": "{}"},
                    "assertions": [{"type": "status_code", "expected": 200}]},
    }, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _case(client, h, pid: str, did: str, **kw):
    return await client.post(_BASE + "/api-cases", json={
        "project_id": pid, "definition_id": did, "name": "D540 用例", **kw}, headers=h)


async def _mk(client, h, pid: str, did: str, **kw) -> dict:
    r = await _case(client, h, pid, did, **kw)
    assert r.status_code == 201, f"创建用例失败 {r.status_code}: {r.text}"
    return r.json()


async def _run(client, h, pid: str, cid: str) -> dict:
    r = await client.post(_BASE + f"/api-cases/{cid}/run",
                          json={"project_id": pid, "case_id": cid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _run_detail(client, h, pid: str, cid: str) -> dict:
    rows = (await client.get(_BASE + "/runs", params={
        "project_id": pid, "subject_id": cid}, headers=h)).json()["items"]
    assert len(rows) == 1, f"期望恰好一条 run，实得 {len(rows)}"
    d = await client.get(_BASE + f"/runs/{rows[0]['id']}",
                         params={"project_id": pid}, headers=h)
    assert d.status_code == 200, d.text
    return d.json()


async def test_case_extractors_expr_type_roundtrip_and_default(client, make_user) -> None:
    _, h = await make_user("d540a", admin=True)
    pid = await _proj(client, h, "D540往返")
    did = await _definition(client, h, pid)
    rules = [
        {"var": "tk", "expr": '"token":\\s*"([^"]+)"', "expr_type": "regex"},
        {"var": "id", "expr": "//order/@id", "expr_type": "xpath"},
        {"var": "plain", "expr": "$.ok"},
        {"var": "tr", "from": "header", "expr": "X-Trace-Id"},
        {"var": "st", "from": "status"},
    ]
    c = await _mk(client, h, pid, did, extractors=rules)
    got = c["extractors"]
    assert [e.get("expr_type") for e in got] == ["regex", "xpath", None, None, None]
    assert "expr_type" not in got[2], "缺省 jsonpath 不落新键，老数据同形"
    assert got[0].get("from", "last_response") == "last_response"
    back = await client.get(_BASE + f"/api-cases/{c['id']}", params={"project_id": pid}, headers=h)
    assert back.status_code == 200 and back.json()["extractors"] == got


async def test_case_bad_expr_type_rejected_at_store(client, make_user) -> None:
    _, h = await make_user("d540b", admin=True)
    pid = await _proj(client, h, "D540校验")
    did = await _definition(client, h, pid)
    for bad in ("yaml", "JSONPath", 5):
        r = await _case(client, h, pid, did, extractors=[
            {"var": "tk", "expr": "$.x", "expr_type": bad}])
        assert r.status_code == 422, (bad, r.text)
    r = await _case(client, h, pid, did, extractors=[
        {"var": "tk", "expr": "$.x", "expr_type": "yaml"}])
    assert "jsonpath" in r.text and "regex" in r.text and "xpath" in r.text, r.text
    c = await _mk(client, h, pid, did)
    r4 = await client.patch(_BASE + f"/api-cases/{c['id']}", json={
        "project_id": pid, "case_id": c['id'],
        "extractors": [{"var": "tk", "expr": "$.x", "expr_type": "nope"}]}, headers=h)
    assert r4.status_code == 422, r4.text


async def test_run_regex_extractor_echoes_expr_type(client, make_user) -> None:
    _inject()
    try:
        _, h = await make_user("d540c", admin=True)
        pid = await _proj(client, h, "D540正则")
        did = await _definition(client, h, pid)
        cid = (await _mk(client, h, pid, did, extractors=[
            {"var": "tk", "expr": '"token":\\s*"([^"]+)"', "expr_type": "regex"},
            {"var": "uid", "expr": "$.uid"},
        ]))["id"]
        body = await _run(client, h, pid, cid)
        assert body["ok"] and body["passed"], body
        assert body["extracted"] == {"tk": "tk-1", "uid": "42"}, body.get("extracted")
        detail = await _run_detail(client, h, pid, cid)
        rows = [a for a in detail["assertions"] if a.get("scope") == "extract"]
        assert [r["expr_type"] for r in rows] == ["regex", "jsonpath"], rows
        assert rows[0]["actual"] == "tk-1" and rows[0]["passed"]
    finally:
        _reset()


async def test_run_xpath_extractor(client, make_user) -> None:
    _inject()
    try:
        _, h = await make_user("d540d", admin=True)
        pid = await _proj(client, h, "D540XPath")
        did = await _definition(client, h, pid, path="/order")
        cid = (await _mk(client, h, pid, did, extractors=[
            {"var": "id", "expr": "//order/@id", "expr_type": "xpath"},
        ]))["id"]
        body = await _run(client, h, pid, cid)
        assert body["ok"] and body["passed"], body
        assert body["extracted"] == {"id": "A-1"}
        detail = await _run_detail(client, h, pid, cid)
        rows = [a for a in detail["assertions"] if a.get("scope") == "extract"]
        assert rows[0]["expr_type"] == "xpath" and rows[0]["actual"] == "A-1"
    finally:
        _reset()


async def test_run_xpath_failure_stops_the_batch(client, make_user) -> None:
    _inject()
    try:
        _, h = await make_user("d540e", admin=True)
        pid = await _proj(client, h, "D540XPath负")
        did = await _definition(client, h, pid, path="/login")
        cid = (await _mk(client, h, pid, did, extractors=[
            {"var": "id", "expr": "//order/@id", "expr_type": "xpath"},
            {"var": "uid", "expr": "$.uid"},
        ]))["id"]
        body = await _run(client, h, pid, cid)
        assert body["ok"] and not body["passed"], body
        assert body["extracted"] == {}
        detail = await _run_detail(client, h, pid, cid)
        rows = [a for a in detail["assertions"] if a.get("scope") == "extract"]
        assert len(rows) == 1 and rows[0]["passed"] is False
        assert "响应不是可解析的 XML" in rows[0]["error"]
    finally:
        _reset()
