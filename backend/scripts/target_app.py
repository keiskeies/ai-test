"""靶场应用（:9999）：业主演示 + e2e 的假业务系统。1A 执行引擎复用。

启动：backend/.venv/Scripts/python.exe scripts/target_app.py
"""
from __future__ import annotations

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


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=9999, log_level="warning")
