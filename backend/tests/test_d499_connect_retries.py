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
import pytest
from fastapi import FastAPI, Response
from httpx import ASGITransport
from pydantic import ValidationError

from app.modules.api_test.protocol_schemas import normalize_request
from app.modules.api_test.schemas import RequestObject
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


# ── 存侧腿：schema 不声明 = 填了存不下（D397 Timeouts 的同款病）────────────────
# 执行核读 req["connect_retries"]，但请求要过 schemas.RequestObject / normalize_request
# 才落到库里；pydantic 静默丢未声明键 ⇒ 界面上填了、请求体里也发了、存完再跑就没了。
# 调试请求腿走的是同一个 normalize_request，所以这一格同时钉住「调试试得出、保存后跑不出来」
# 这种最难查的形状。


def test_definition_request_stores_both_counts():
    out = normalize_request("http", {"method": "GET", "url": "http://x",
                                     "connect_retries": 2, "max_redirects": 3})
    assert out["connect_retries"] == 2
    assert out["max_redirects"] == 3


def test_absent_counts_stay_absent():
    """没填不落键：exclude_none 口径，别给每版请求快照凭空多两个 null。"""
    out = normalize_request("http", {"method": "GET", "url": "http://x"})
    assert "connect_retries" not in out
    assert "max_redirects" not in out


def test_zero_and_out_of_range_counts_rejected():
    """0 不是「不重试」的写法（不写才是不重试），越界值当场 422，不静默夹到边界。

    夹到边界 = 用户填 99 存成 5、界面回显 5，配置悄悄变了；拒绝才看得见。
    执行核那层保留 min(,5) 封顶，是因为调试请求体不经 schema 的旧数据也得有上限。
    """
    for bad in (0, -1, 6, 1000):
        with pytest.raises(ValidationError):
            RequestObject.model_validate({"method": "GET", "url": "http://x",
                                          "connect_retries": bad})
    with pytest.raises(ValidationError):
        RequestObject.model_validate({"method": "GET", "url": "http://x", "max_redirects": 0})


def test_non_integral_count_is_rejected():
    """非整数一律拒（1.5 / "3.5" 都不是"几次"）；但纯数字串照 timeout_ms 的口径转换。

    本 schema 所有 int 字段（timeout_ms:297 等）都是 pydantic lax：表单式客户端发
    "3" 就按 3 收，这不是"猜"——猜是给不出来的值编一个（空串、"abc" 一律 422）。
    单独把这两档设成 StrictInt 会让它们和邻居字段口径不一致，界面上看不出差别，
    只会让表单式调用方在这两档上莫名 422。
    """
    for bad in (1.5, "3.5"):
        with pytest.raises(ValidationError):
            RequestObject.model_validate({"method": "GET", "url": "http://x",
                                          "connect_retries": bad})
    assert RequestObject.model_validate({"method": "GET", "url": "http://x",
                                         "connect_retries": "3"}).connect_retries == 3
    for junk in ("", "abc"):
        with pytest.raises(ValidationError):
            RequestObject.model_validate({"method": "GET", "url": "http://x",
                                          "connect_retries": junk})
