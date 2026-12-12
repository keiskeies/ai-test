"""D506 请求级「自动重定向」——对齐 MS「其他设置」里与「跟随重定向」并列的第二档。

MS 那两档不是重复开关（源码 `ApiAdvancedConfig.vue` 勾选互斥、`MsHTTPSamplerProxy`
分别喂 JMeter 的 `setFollowRedirects` / `setAutoRedirects`）：
- **跟随重定向**：跟到最终页，只把最终响应给你（我方 D400 已有）；
- **自动重定向**：同样跟到最终页，但**每一跳留一份结果**（JMeter 的 RedirectAutomaton
  把每跳画成子结果）。排障时问的是「它到底是怎么跳到登录页的」，只看最终 200 答不出来。

所以我方的 auto_redirects = 跟随 + 每跳一条证据行（`type=redirect`，与 request_script /
request_sql 同为请求作用域的处置面），而不是再做一个语义相同的开关。

钉的语义：
1. 开启后每一跳留一行，按跳转顺序，含状态码与 Location。
2. 没开就没有跳行（含只开「跟随重定向」的老形状）——默认值必须等于上线前行为。
3. 单开 auto_redirects 本身就跟随：不配 follow_redirects 也要落到最终 200。
4. **两档同时为真不额外设后端那道门**：我方 auto 的语义是「跟随 + 每跳留痕」，是 follow 的
   超集，两个都开着没有哪一档被丢掉——不是假门。界面仍照 MS 的做法互斥勾选（勾一个另一个
   弹开），但后端不为此加校验：加在 `RequestObject` 上只管单条请求体，用例覆盖层合并出来的
   「定义开了跟随 + 用例开了自动」那条形状绕得过它，一个意图两种结果比不设更糟。
5. 存侧腿：schema 不声明 = 填了存不下（D397/D500 同款病），所以 normalize 后必须还在；
   没填不落键，别给每版快照凭空多个 null。
6. 超出重定向上限仍报失败：记录跳转链不改变「停在半路不是成功」的口径。
"""
from __future__ import annotations

import pytest
from fastapi import FastAPI, Response
from httpx import ASGITransport
from pydantic import ValidationError

from app.modules.api_test.protocol_schemas import normalize_overlay, normalize_request
from app.modules.api_test.schemas import RequestObject
from app.modules.execution.core import run_api

app = FastAPI()


@app.get("/r/{n}")
async def hop(n: int):
    if n <= 0:
        return Response(content='{"ok": true}', media_type="application/json")
    return Response(status_code=302, headers={"location": f"/r/{n - 1}"})


@app.get("/plain")
async def plain():
    return Response(content='{"ok": true}', media_type="application/json")


def _rows(result, kind: str = "redirect") -> list[dict]:
    return [a for a in (result.assertions or []) if a["type"] == kind]


async def test_auto_redirects_records_every_hop():
    r = await run_api({"method": "GET", "url": "http://t/r/2", "auto_redirects": True},
                      transport=ASGITransport(app=app))
    assert r.ok is True
    assert r.status == 200
    rows = _rows(r)
    assert len(rows) == 2  # 302 /r/1 → 302 /r/0 → 200
    assert [x["actual"] for x in rows] == ["302→ /r/1", "302→ /r/0"]
    assert all(x["scope"] == "request" and x["passed"] is True for x in rows)


async def test_follow_redirects_alone_records_nothing():
    """只开「跟随重定向」= 现状：跟到最终页，但不留每跳痕迹。"""
    r = await run_api({"method": "GET", "url": "http://t/r/2", "follow_redirects": True},
                      transport=ASGITransport(app=app))
    assert r.ok is True
    assert r.status == 200
    assert _rows(r) == []


async def test_auto_redirects_follows_without_the_other_switch():
    """单开 auto_redirects 就跟随：不配 follow_redirects、环境也没开，仍落到最终 200。"""
    r = await run_api({"method": "GET", "url": "http://t/r/3", "auto_redirects": True},
                      transport=ASGITransport(app=app))
    assert r.ok is True
    assert r.status == 200


async def test_no_hop_no_rows():
    """压根没跳就不画行——「0 跳」和「没记录」都是空，不必拿一条假行区分。"""
    r = await run_api({"method": "GET", "url": "http://t/plain", "auto_redirects": True},
                      transport=ASGITransport(app=app))
    assert r.ok is True
    assert _rows(r) == []


async def test_redirect_cap_still_fails_with_auto_redirects():
    """记录跳转链不改变失败口径：超上限仍是 TooManyRedirects，不是停在半路装成功。"""
    r = await run_api({"method": "GET", "url": "http://t/r/5", "auto_redirects": True,
                       "max_redirects": 2}, transport=ASGITransport(app=app))
    assert r.ok is False
    assert "TooManyRedirects" in (r.error or "")


# ── 存侧腿 ─────────────────────────────────────────────────────────────────
# 执行核读 req["auto_redirects"]，但请求要过 RequestObject / normalize_request 才落库；
# pydantic 丢未声明键 = 界面填了、调试试得出、保存后跑就没（D397/D500 同款病）。


def test_normalize_keeps_auto_redirects():
    out = normalize_request("http", {"method": "GET", "url": "http://x", "auto_redirects": True})
    assert out["auto_redirects"] is True


def test_absent_auto_redirects_stays_absent():
    out = normalize_request("http", {"method": "GET", "url": "http://x"})
    assert "auto_redirects" not in out


def test_false_is_stored_verbatim_like_the_sibling_switch():
    """填 false 照 `follow_redirects` 现有口径逐字存（normalize 只丢 None，不丢 False）。

    本意是给快照省个噪声键，但那要给这一档单开一条「false 不落键」的清洗规则——旁边的
    `follow_redirects: False` 今天就是原样进库的（实测 `normalize_request` 输出里有它）。
    同一张开关表两种存法，回显与 diff 迟早对不上；这里选择跟邻居一致，不另立规矩。
    """
    out = normalize_request("http", {"method": "GET", "url": "http://x", "auto_redirects": False})
    assert out["auto_redirects"] is False


async def test_both_switches_on_behaves_like_auto_redirects():
    """两档同时为真按「自动」那一档走（留痕），不静默退回只跟不记——也不设后端互斥校验，
    理由见模块 docstring 第 4 条：用例覆盖层能合出这个形状，只管单条请求体的门是假门。
    """
    r = await run_api({"method": "GET", "url": "http://t/r/2", "follow_redirects": True,
                       "auto_redirects": True}, transport=ASGITransport(app=app))
    assert r.ok is True
    assert len(_rows(r)) == 2


def test_both_switches_on_is_not_rejected_by_schema():
    """存侧同样不拒：拒了单条请求体，却拦不住合并后的请求，等于给同一意图两种结果。"""
    out = normalize_request("http", {"method": "GET", "url": "http://x",
                                     "follow_redirects": True, "auto_redirects": True})
    assert out["follow_redirects"] is True and out["auto_redirects"] is True


def test_non_boolean_auto_redirects_rejected():
    """非布尔的垃圾值拒；纯 `1`/`"true"` 照邻居字段（follow_redirects）的 lax 口径收。

    与 D499 对 int 档同一裁定：单给这一档套 StrictBool 会让它和旁边的开关口径不一致，
    界面上看不出差别，只让表单式调用方莫名 422。猜不得的是「给不出布尔的值」
    （列表、2.0、空串、"abc"），那些一律 422。
    """
    assert RequestObject.model_validate({"method": "GET", "url": "http://x",
                                         "auto_redirects": "true"}).auto_redirects is True
    for bad in ([True], 2.0, "", "abc"):
        with pytest.raises(ValidationError):
            RequestObject.model_validate({"method": "GET", "url": "http://x",
                                          "auto_redirects": bad})


# ── 覆盖层腿：三处白名单同字符串（D501 登记的假门就长在这格）─────────────────


def test_overlay_key_in_all_three_whitelists():
    """前端 OVERLAY_KEYS / 后端 CaseOverlay / 合并用的 PROTOCOL_OVERLAY_KEYS 必须同口径。

    少任何一处，用例编辑弹窗里的这一档就是「填得出、存不下、跑时无感」。
    """
    from app.modules.api_test.schemas import OVERLAY_KEYS
    from app.shared.protocol_specs import OVERLAY_KEYS as PROTOCOL_OVERLAY_KEYS

    assert "auto_redirects" in OVERLAY_KEYS
    assert "auto_redirects" in PROTOCOL_OVERLAY_KEYS["http"]


def test_overlay_stores_and_merges_auto_redirects():
    out = normalize_overlay("http", {"auto_redirects": True})
    assert out["auto_redirects"] is True
    absent = normalize_overlay("http", {"url": "/x"})
    assert "auto_redirects" not in absent


async def test_case_override_auto_redirects_is_consumed_by_run_api():
    """合并腿：定义没开任何重定向，用例覆盖 auto_redirects=true ⇒ 执行真的留跳行。

    这一格钉的是「用例里那一档改变执行」，不是「用例里那一档存进了 JSON」——前者才是
    D501 那类假门真正漏掉的部分。
    """
    merged = {"method": "GET", "url": "http://t/r/2"}
    merged.update(normalize_overlay("http", {"auto_redirects": True}))
    r = await run_api(merged, transport=ASGITransport(app=app))
    assert r.ok is True
    assert len(_rows(r)) == 2
