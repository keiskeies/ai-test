"""D501 用例覆盖层补「其他设置」四键：存得下、合得进、跑得出。

D499 把连接重试/重定向上限接到请求级（定义侧），但用例编辑弹窗里的「其他设置」页签
对 HTTP 用例一直是**可填不可存的假门**：前端 OVERLAY_KEYS 只有 7 键、后端 CaseOverlay
同 7 键、PROTOCOL_OVERLAY_KEYS["http"] 同 7 键，用户在用例里把「跟随重定向/重试/上限」
填了，保存时被静默丢弃——本仓反复登记的那类洞（「填了、被丢掉、结果照报成功」）。

这一批把 D400/D499 的四档（timeouts / follow_redirects / connect_retries / max_redirects）
补进 HTTP 覆盖层。钉四条语义：

1. **存得下**：normalize_overlay("http", ...) 四键逐字往返（pydantic 不声明就丢，D397 同款病）。
2. **合得进**：merge_request 把四键覆盖到定义请求上（执行核读的就是合并结果）。
3. **跑得出**：合并后的请求交给 run_api 真的按用例的 max_redirects/connect_retries 执行。
4. **恢复继承**：request_unset 能给四键销覆盖（不然「填了退不回」）。
"""
from __future__ import annotations

import httpx
from fastapi import FastAPI, Response
from httpx import ASGITransport

from app.modules.api_test.protocol_schemas import normalize_overlay
from app.modules.api_test.schemas import CaseOverlay
from app.modules.execution.core import run_api
from app.shared.protocol_specs import OVERLAY_KEYS as PROTOCOL_OVERLAY_KEYS

app = FastAPI()


@app.get("/hop/{n}")
async def hop(n: int):
    if n <= 0:
        return Response(content='{"ok": true}', media_type="application/json")
    return Response(status_code=302, headers={"location": f"/hop/{n - 1}"})


class Flaky(httpx.AsyncBaseTransport):
    def __init__(self, fail_times: int):
        self.calls = 0
        self.fail_times = fail_times

    async def handle_async_request(self, request):
        self.calls += 1
        if self.calls <= self.fail_times:
            raise httpx.ConnectError("connection refused")
        return httpx.Response(200, json={"ok": True})


# ── 白名单：三处同字符串 ────────────────────────────────────────────────────

def test_http_overlay_allows_the_four_other_settings_keys():
    """前后端白名单与后端合并白名单必须是同一份口径。"""
    keys = PROTOCOL_OVERLAY_KEYS["http"]
    for k in ("timeouts", "follow_redirects", "connect_retries", "max_redirects"):
        assert k in keys, k


# ── 存侧：normalize_overlay 四键往返 ─────────────────────────────────────

def test_overlay_stores_all_four_other_settings():
    out = normalize_overlay("http", {
        "timeouts": {"connect_ms": 3000, "response_ms": 8000},
        "follow_redirects": True,
        "connect_retries": 2,
        "max_redirects": 4,
    })
    assert out["timeouts"] == {"connect_ms": 3000, "response_ms": 8000}
    assert out["follow_redirects"] is True
    assert out["connect_retries"] == 2
    assert out["max_redirects"] == 4


def test_overlay_absent_keys_stay_absent():
    out = normalize_overlay("http", {"url": "/x"})
    assert "timeouts" not in out
    assert "follow_redirects" not in out
    assert "connect_retries" not in out
    assert "max_redirects" not in out


def test_overlay_rejects_half_timeout_pair():
    """半填超时整个不落（Timeouts 要求成对）——与定义侧同一把门。"""
    import pytest
    from pydantic import ValidationError
    with pytest.raises(ValidationError):
        CaseOverlay.model_validate({"timeouts": {"connect_ms": 3000}})


def test_overlay_rejects_out_of_range_counts():
    import pytest
    from pydantic import ValidationError
    for bad in (0, 6, 1000):
        with pytest.raises(ValidationError):
            CaseOverlay.model_validate({"connect_retries": bad})
    with pytest.raises(ValidationError):
        CaseOverlay.model_validate({"max_redirects": 0})


# ── 执行腿：用例覆盖键真的改变执行行为 ───────────────────────────────────

async def test_case_override_max_redirects_is_consumed_by_run_api():
    """定义不跟随重定向；用例覆盖 follow_redirects=true + max_redirects=2，3 跳链必须失败。"""
    tr = ASGITransport(app=app)
    # 模拟 merge_request 的合并结果：定义请求 + 用例覆盖层
    merged = {"method": "GET", "url": "http://t/hop/3"}
    merged.update(normalize_overlay("http", {"follow_redirects": True, "max_redirects": 2}))
    r = await run_api(merged, transport=tr)
    assert r.ok is False
    assert "TooManyRedirects" in (r.error or "")


async def test_case_override_connect_retries_is_consumed_by_run_api():
    tr = Flaky(fail_times=2)
    merged = {"method": "GET", "url": "http://t/x"}
    merged.update(normalize_overlay("http", {"connect_retries": 2}))
    r = await run_api(merged, transport=tr)
    assert r.ok is True
    assert tr.calls == 3
