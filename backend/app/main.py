"""TestPilot 后端应用组装入口。"""
from __future__ import annotations

from fastapi import FastAPI


def create_app() -> FastAPI:
    app = FastAPI(title="TestPilot", version="0.1.0", docs_url="/api/docs", openapi_url="/api/v1/openapi.json")

    @app.get("/api/v1/healthz")
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    return app
