"""执行核 run_api：ASGITransport 内存靶，无真实网络。Review Focus 2 钉在此。"""
import json

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response
from httpx import ASGITransport

from app.modules.execution.core import MAX_BODY_CHARS, run_api

app = FastAPI()


@app.post("/echo")
async def echo(request: Request):
    return JSONResponse({"echo": await request.json(), "auth": request.headers.get("authorization"),
                         "q": dict(request.query_params)})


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