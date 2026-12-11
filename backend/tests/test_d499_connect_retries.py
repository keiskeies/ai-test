"""D499 其他设置补 MS 两档：连接重试次数 + 重定向次数上限。

对齐 MS「其他设置」里的 重试周期 / 重定向次数。两档都是**执行语义**，不是文档面：
填了不消费就是本仓反复登记的那类洞（「填了、被丢掉、结果照报成功」），所以每档都钉到
真实发送行为上。

钉的四条语义：
1. **只重试"没到对面"的失败**（ConnectError/ConnectTimeout）。读超时、协议错误不重发——
   请求可能已被对面处理，重试＝复制副作用（下单/支付类接口重试一次就是两单）。
2. **不传 = 现状零重试**。默认值必须等于本功能上线前的行为，旧定义一字不配结果不变。
3. **上限封顶**。填 99 也只试 5+1 次——目标系统宕着的时候，999 次重试是把调试钮变成
   打靶脚本。
4. **重定向上限超了必须报失败**，不是静默停在最后一跳：停在 302 上把「没到最终页」
   报成 200 是假绿。httpx 的 TooManyRedirects 会落进 run_api 的统一异常吸收（ok=False、
   error 带类型名），这里钉它真的发生、且没超限时照旧跟随。
"""
from __future__ import annotations

import httpx
from fastapi import FastAPI, Response
from httpx import ASGITransport

from app.modules.execution.core import run_api

app = FastAPI()


@app.get("/r/{n}")
async def hop(n: int):
    if n <= 0:
        return Response(content='{"ok": true}', media_type="application/json")
    return Response(status_code=302, headers={"location": f"/r/{n - 1}"})


class Flaky(httpx.AsyncBaseTransport):
    """前 fail_times 次连接失败，之后正常 200。calls 记录真实连接尝试数。"""

    def __init__(self, fail_times: int, exc: Exception | None = None):
        self.calls = 0
        self.fail_times = fail_times
        self.exc = exc or httpx.ConnectError("connection refused")

    async def handle_async_request(self, request):
        self.calls += 1
        if self.calls <= self.fail_times:
            raise self.exc
        return httpx.Response(200, json={"ok": True})


async def test_connect_retries_recovers_from_transient_connect_error():
    tr = Flaky(fail_times=2)
    r = await run_api({"method": "GET", "url": "http://t/x", "connect_retries": 2}, transport=tr)
    assert r.ok is True
    assert tr.calls == 3  # 2 次失败 + 1 次成功


async def test_default_is_zero_retries_backward_compatible():
    tr = Flaky(fail_times=1)
    r = await run_api({"method": "GET", "url": "http://t/x"}, transport=tr)
    assert r.ok is False
    assert tr.calls == 1  # 不传 = 现状：一次都不补
    assert "ConnectError" in (r.error or "")


async def test_read_timeout_is_never_retried():
    # 读超时 = 请求可能已到达对面并产生副作用，重试就是复制副作用。
    tr = Flaky(fail_times=1, exc=httpx.ReadTimeout("read timed out"))
    r = await run_api({"method": "GET", "url": "http://t/x", "connect_retries": 3}, transport=tr)
    assert r.ok is False
    assert tr.calls == 1
    assert "ReadTimeout" in (r.error or "")


async def test_connect_retries_capped_at_five():
    tr = Flaky(fail_times=99)
    r = await run_api({"method": "GET", "url": "http://t/x", "connect_retries": 99}, transport=tr)
    assert r.ok is False
    assert tr.calls == 6  # 封顶 5 次重试 + 首次 1 次


async def test_max_redirects_exceeded_reports_failure():
    # /r/5 要 5 跳才到终点；上限 2 → TooManyRedirects，必须报失败而不是停在半路装成功。
    tr = ASGITransport(app=app)
    r = await run_api({"method": "GET", "url": "http://t/r/5", "follow_redirects": True,
                       "max_redirects": 2}, transport=tr)
    assert r.ok is False
    assert "TooManyRedirects" in (r.error or "")


async def test_max_redirects_within_cap_still_follows():
    tr = ASGITransport(app=app)
    r = await run_api({"method": "GET", "url": "http://t/r/3", "follow_redirects": True,
                       "max_redirects": 5}, transport=tr)
    assert r.ok is True
    assert r.status == 200
