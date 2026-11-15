"""靶场应用（:9999，TP_TARGET_PORT 可覆盖）：业主演示 + e2e 的假业务系统。1A 执行引擎复用。

启动：backend/.venv/Scripts/python.exe scripts/target_app.py
端口 9999 是 e2e lane 的固定约定（playwright webServer 钉死它）；并行工具（如
scripts/verify_worker.py）要起一份自己的靶场时必须换端口，用 TP_TARGET_PORT 指路。
"""
from __future__ import annotations

import asyncio
import os

import uvicorn
from fastapi import FastAPI, Header, HTTPException

app = FastAPI(title="TestPilot 靶场", docs_url="/docs")

_TOKEN = "tk-demo"  # 与种子 token 变量一致：静态演示令牌（e2e 可重放）


@app.post("/login")
async def login(payload: dict) -> dict:
    if payload.get("username") == "demo" and payload.get("password") == "demo123":
        return {"token": _TOKEN, "user": {"id": 1, "name": "演示用户"}}
    raise HTTPException(401, {"code": "bad_credentials", "message": "账号或密码错误"})


@app.get("/order/{order_id}")
async def order(order_id: str, authorization: str | None = Header(default=None)) -> dict:
    if authorization != "Bearer " + _TOKEN:
        raise HTTPException(401, {"code": "unauthorized", "message": "缺少或错误的令牌"})
    return {"order_id": order_id, "status": "PAID", "amount": 99.0,
            "items": [{"sku": "A-1", "qty": 2, "price": 49.5}]}


@app.get("/healthz")
async def healthz() -> dict:
    return {"status": "ok"}


# ── 1B 加的两个「不完美」靶（§14：执行核自测要有可控 delay / 错误接口）────────────
# 没有这两件，引擎的超时、取消、重试、loop.while 退出条件全都能在「一切顺利」下测绿：
# 呼吸高亮要一个真跑得够慢的窗口才看得见，重试要一个真会失败的前几次才谈得上。


@app.get("/slow")
async def slow(ms: int = 500) -> dict:
    """睡 ms 毫秒再返回，上限 10s。给「运行中」留出可观察窗口（T21 呼吸高亮、取消）。

    钳上限而不是拒绝：调用方是测试与演示，写歪一个 0 或 999999 不该变成 4xx，
    但也绝不能让一个手滑把 worker 占住几分钟——占住 worker 是会连带拖垮别人的测试。
    """
    await asyncio.sleep(min(max(ms, 0), 10_000) / 1000)
    return {"slept_ms": min(max(ms, 0), 10_000), "status": "ok"}


# 每个 key 独立计数。**必须按 key 计**：全局计数的话同一条 e2e 跑第二遍时计数早已耗尽，
# 「前 N 次失败」变成「永远成功」，测试就退化成绿锁（本项目反复栽的那类）。
# 调用方每次用自己的唯一 key（如 run_id / 随机串），从而可重放。
_FLAKY: dict[str, int] = {}
_FLAKY_MAX = 1000  # 防泄漏：key 由调用方随便编，攒够就把早期的清掉


@app.get("/flaky")
async def flaky(key: str, fail_first: int = 1) -> dict:
    """同一个 key 的前 fail_first 次返回 500，之后返回 200。

    验 loop.while「三次后条件成立退出」、失败重试、以及 fail_fast 两种取向。
    """
    seen = _FLAKY.get(key, 0)
    _FLAKY[key] = seen + 1
    if len(_FLAKY) > _FLAKY_MAX:
        for stale in list(_FLAKY)[: _FLAKY_MAX // 2]:
            _FLAKY.pop(stale, None)
    attempt = seen + 1
    if attempt <= fail_first:
        raise HTTPException(500, {"code": "flaky_upstream",
                                  "message": f"第 {attempt} 次调用失败（前 {fail_first} 次设计为失败）"})
    return {"attempt": attempt, "status": "ok"}


@app.delete("/flaky")
async def flaky_reset(key: str) -> dict:
    """清掉某个 key 的计数，让同一条用例能原样重放。"""
    _FLAKY.pop(key, None)
    return {"reset": key}



if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("TP_TARGET_PORT", "9999")),
                log_level="warning")
