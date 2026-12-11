"""D502 请求级等待：前置等待 / 后置等待（对齐 MS 前置/后置操作的「等待控制器」）。

MS 的前置/后置操作里有一档「等待控制器」（毫秒）。我方场景层早有 sleep 步骤，但请求
级没有——在「一条请求」的语境里想等一会儿（等异步任务落库、等缓存过期）只能塞进
前置脚本写 time.sleep，那会占满脚本沙箱超时、失败文案还是「脚本超时」。

两档都是**执行语义**，钉四条：
1. 真的等：前置等待在发送前生效、后置等待在响应后生效（用时钟差验证）。
2. 默认零：不传 = 一个毫秒都不等，旧定义一字不配结果不变。
3. 上限封顶：填 999999 也只等 MAX_WAIT_MS——单条请求把 worker 挂住是定时队列的天敌。
4. 存侧：两键进 RequestObject / CaseOverlay，没填不落键。
"""
from __future__ import annotations

import time

import httpx
import pytest
from pydantic import ValidationError

from app.modules.api_test.protocol_schemas import normalize_overlay, normalize_request
from app.modules.api_test.schemas import CaseOverlay, RequestObject
from app.modules.execution.core import MAX_WAIT_MS, run_api


class Echo(httpx.AsyncBaseTransport):
    async def handle_async_request(self, request):
        return httpx.Response(200, json={"ok": True})


async def test_pre_wait_delays_before_send():
    t0 = time.perf_counter()
    r = await run_api({"method": "GET", "url": "http://t/x", "pre_delay_ms": 150},
                      transport=Echo())
    elapsed = (time.perf_counter() - t0) * 1000
    assert r.ok is True
    assert elapsed >= 140


async def test_post_wait_delays_after_response():
    t0 = time.perf_counter()
    r = await run_api({"method": "GET", "url": "http://t/x", "post_delay_ms": 150},
                      transport=Echo())
    elapsed = (time.perf_counter() - t0) * 1000
    assert r.ok is True
    assert elapsed >= 140


async def test_absent_waits_are_zero():
    t0 = time.perf_counter()
    await run_api({"method": "GET", "url": "http://t/x"}, transport=Echo())
    assert (time.perf_counter() - t0) * 1000 < 100  # 不传就一个毫秒都不等


async def test_wait_is_capped():
    # 封顶后实际只等 MAX_WAIT_MS；这里用一个远大于封顶的值验证「不会等满」
    t0 = time.perf_counter()
    await run_api({"method": "GET", "url": "http://t/x", "pre_delay_ms": MAX_WAIT_MS * 100},
                  transport=Echo())
    elapsed = (time.perf_counter() - t0) * 1000
    assert elapsed < MAX_WAIT_MS * 2


def test_definition_stores_waits():
    out = normalize_request("http", {"method": "GET", "url": "http://x",
                                     "pre_delay_ms": 200, "post_delay_ms": 300})
    assert out["pre_delay_ms"] == 200
    assert out["post_delay_ms"] == 300


def test_absent_waits_stay_absent():
    out = normalize_request("http", {"method": "GET", "url": "http://x"})
    assert "pre_delay_ms" not in out
    assert "post_delay_ms" not in out


def test_overlay_stores_waits():
    out = normalize_overlay("http", {"pre_delay_ms": 100})
    assert out["pre_delay_ms"] == 100


def test_negative_and_over_cap_rejected_at_write():
    for bad in (-1, MAX_WAIT_MS + 1):
        with pytest.raises(ValidationError):
            RequestObject.model_validate({"method": "GET", "url": "http://x", "pre_delay_ms": bad})
    with pytest.raises(ValidationError):
        CaseOverlay.model_validate({"post_delay_ms": -1})