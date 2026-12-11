"""执行核 run_api：ASGITransport 内存靶，无真实网络。Review Focus 2 钉在此。"""
import json
from urllib.parse import parse_qsl

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response
from httpx import ASGITransport

from app.modules.execution.core import MAX_BODY_CHARS, run_api

app = FastAPI()


@app.post("/echo")
async def echo(request: Request):
    return JSONResponse({"echo": await request.json(), "auth": request.headers.get("authorization"),
                         "q": dict(request.query_params)})


@app.post("/form")
async def form_echo(request: Request):
    # 不用 request.form()：那要 python-multipart（venv 未装）。直接读线上原始字节，
    # 测试侧自己 parse_qsl——钉的本来就是「发出去的到底是什么」。
    raw = (await request.body()).decode("utf-8")
    return JSONResponse({"form": dict(parse_qsl(raw, keep_blank_values=True)),
                         "ct": request.headers.get("content-type")})


@app.get("/big")
async def big():
    return Response(content="x" * 2_000_000, media_type="text/plain")


@app.get("/bin")
async def bin_():
    return Response(content=b"\x00\x01", media_type="application/octet-stream")


TR = ASGITransport(app=app)


async def test_run_api_vars_and_assertions():
    req = {"method": "POST", "url": "${base}/echo", "params": [["t", "${tenants}"]],
           "headers": [["Authorization", "Bearer ${token}"]],
           "body": {"type": "json", "content": "{\"a\": 1}"},
           "assertions": [{"type": "status_code", "expected": 200},
                          {"type": "json_path_equals", "path": "$.auth", "expected": "Bearer tk"}]}
    r = await run_api(req, variables={"base": "http://t", "token": "tk", "tenants": "a"}, transport=TR)
    assert r.ok and r.passed() and r.status == 200
    body = json.loads(r.body_text)
    assert body["echo"] == {"a": 1}      # 请求体真的送达
    assert body["q"] == {"t": "a"}       # 渲染后的 query 送达
    assert all(x["passed"] for x in r.assertions)


async def test_truncate_and_binary():
    r = await run_api({"method": "GET", "url": "http://t/big"}, transport=TR)
    assert r.truncated and len(r.body_text) <= MAX_BODY_CHARS
    b = await run_api({"method": "GET", "url": "http://t/bin"}, transport=TR)
    assert b.body_text is None and b.body_size == 2
    assert not b.truncated


async def test_connect_error_not_raise():
    r = await run_api({"method": "GET", "url": "http://127.0.0.1:1/x", "timeout_ms": 500})
    assert not r.ok and r.error and r.status is None


async def test_missing_var_raises_up():
    import pytest

    from app.shared.vars import MissingVar
    with pytest.raises(MissingVar):
        await run_api({"method": "GET", "url": "${nope}/x"}, transport=TR)


# —— D172：form body 的 urlencoded content 不许被静默清空 ——


def _form_req(content):
    return {"method": "POST", "url": "http://t/form", "body": {"type": "form", "content": content}}


async def test_form_urlencoded_string_reaches_target():
    """导入器真实产出的 k=v&k=v 串必须原样送达——旧行为 json.loads 失败 → {} 静默清空。"""
    r = await run_api(_form_req("a=1&b=2"), transport=TR)
    assert r.ok and r.status == 200
    got = json.loads(r.body_text)
    assert got["form"] == {"a": "1", "b": "2"}
    assert "application/x-www-form-urlencoded" in got["ct"]


async def test_form_json_object_and_pairs_still_work():
    """JSON 对象串 / pairs 列表串是既有合法形状，退回逻辑不许碰它们。"""
    for content in ('{"a": "1", "b": "2"}', '[["a", "1"], ["b", "2"]]'):
        r = await run_api(_form_req(content), transport=TR)
        assert r.ok and json.loads(r.body_text)["form"] == {"a": "1", "b": "2"}


async def test_form_blank_value_kept():
    """a= 的空值是合法表单值（keep_blank_values），不许丢键；无 '=' 的段按
    parse_qsl 既定语义收成空值对（裁定指定的唯一算法，不发明第二种形状）。"""
    r = await run_api(_form_req("a=&b=2"), transport=TR)
    assert r.ok and json.loads(r.body_text)["form"] == {"a": "", "b": "2"}
    r2 = await run_api(_form_req("a=&b"), transport=TR)
    assert r2.ok and json.loads(r2.body_text)["form"] == {"a": "", "b": ""}


async def test_form_garbage_raises_human_message():
    """非空垃圾串（parse_qsl 一个 pair 都出不来，如 '&&'）：宁抛不装绿（D157 纪律）。
    ValueError 沿调用链上抛，不是 ok=False；消息必须带人话 + 原文前 80 字符（超长截断）。"""
    import pytest

    garbage = "&&"
    with pytest.raises(ValueError) as ei:
        await run_api(_form_req(garbage), transport=TR)
    msg = str(ei.value)
    assert "form body 无法解析" in msg and garbage in msg
    long = "&" * 200
    with pytest.raises(ValueError) as ei2:
        await run_api(_form_req(long), transport=TR)
    assert "&" * 80 in str(ei2.value) and "&" * 81 not in str(ei2.value)


async def test_form_empty_whitespace_none_and_non_str_unchanged():
    """空串/纯空白/None → 空 data 合法；dict/pairs 列表直传照旧。"""
    for content in ("", "   ", None):
        r = await run_api(_form_req(content), transport=TR)
        assert r.ok and json.loads(r.body_text)["form"] == {}
    for content in ({"a": "1"}, [["a", "1"]]):
        r = await run_api(_form_req(content), transport=TR)
        assert r.ok and json.loads(r.body_text)["form"] == {"a": "1"}


# —— D489：form-data（multipart）的文本字段档，钉的是**线上字节形状** ——


@app.post("/multipart")
async def multipart_echo(request: Request):
    # 不用 request.form()：那要 python-multipart（venv 未装）。而且本来就该直接看原始字节——
    # 「是不是一个不带 filename 的普通文本段」只有从字节才判得出来。
    raw = (await request.body()).decode("utf-8", errors="replace")
    return JSONResponse({"raw": raw, "ct": request.headers.get("content-type")})


def _fd_req(content):
    return {"method": "POST", "url": "http://t/multipart", "body": {"type": "form-data", "content": content}}


async def _fd_raw(content):
    r = await run_api(_fd_req(content), transport=TR)
    assert r.ok, r.error
    got = json.loads(r.body_text)
    return got["ct"], got["raw"]


async def test_form_data_sends_plain_text_parts():
    """字段发成 `Content-Disposition: form-data; name="x"` + 裸值：无 filename、无分段 Content-Type。

    这两条是「文本字段」与「文件段」的唯一分界——多了任何一条，服务端就把它当上传文件收。
    """
    ct, raw = await _fd_raw('[["a", "1"], ["b", "2"]]')
    assert ct.startswith("multipart/form-data; boundary=")
    assert 'Content-Disposition: form-data; name="a"' in raw
    assert 'Content-Disposition: form-data; name="b"' in raw
    assert "\r\n1\r\n" in raw and "\r\n2\r\n" in raw
    assert "filename" not in raw
    assert "Content-Type" not in raw.split("\r\n\r\n", 1)[1]  # 分段里不许有类型头（头部区的没有）


async def test_form_data_accepts_same_shapes_as_form():
    """pairs 列表 / JSON 对象串 / JSON 对象 / k=v&k=v 串读成同一张字段表（与 form 档同源）。"""
    expect = 'name="a"'
    for content in ('[["a", "1"]]', '{"a": "1"}', {"a": "1"}, [["a", "1"]], "a=1"):
        ct, raw = await _fd_raw(content)
        assert ct.startswith("multipart/form-data"), content
        assert expect in raw and "\r\n1\r\n" in raw, content


async def test_form_data_meta_columns_ignored():
    """第三位（必填）与第四位（描述）照 params 口径忽略——界面元信息不进线上。"""
    _, raw = await _fd_raw('[["a", "1", "1", "租户编号"]]')
    assert "租户编号" not in raw
    assert "\r\n1\r\n" in raw


async def test_form_data_renders_vars():
    """字段值走 ${var} 渲染（与整棵请求树同一口径），否则变量档在这张表里是假的。"""
    r = await run_api(_fd_req('[["t", "${tenants}"]]'), variables={"tenants": "acme"}, transport=TR)
    assert r.ok and "\r\nacme\r\n" in json.loads(r.body_text)["raw"]


async def test_form_data_empty_field_table_raises():
    """一个字段都没有 → 宁抛不装绿（D157）：发出去是「有 multipart 头却一段都没有」的坏请求。"""
    import pytest

    for content in ("", "   ", None, "[]", {}):
        with pytest.raises(ValueError) as ei:
            await run_api(_fd_req(content), transport=TR)
        assert "form-data" in str(ei.value)


async def test_form_data_garbage_raises_human_message():
    """正文不是字段表（裸标量、垃圾串、字段形状不对）一律抛人话，不静默发半截。"""
    import pytest

    with pytest.raises(ValueError) as ei:
        await run_api(_fd_req('"just a string"'), transport=TR)   # JSON 出个 str
    assert "字段表" in str(ei.value)
    with pytest.raises(ValueError) as ei2:
        await run_api(_fd_req('[{"a": 1}]'), transport=TR)         # 列表里塞对象
    assert '["名","值"]' in str(ei2.value)