"""公开 Mock 路由（D201）：/mock/{service_id}/{path:path}。

Mock 的用途就是被外部调用，所以**不鉴权**；服务关闭/不存在/无匹配规则一律 404。
依赖只注入 get_db（不需要用户）；规则匹配逻辑与 @service 共用 `match_rule`。
"""
from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.mock.models import MockRule, MockService
from app.modules.mock.services import build_req_ctx, match_rule, render_rule_response

_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"]


def build_mock_router(*, get_db_dep: Any) -> APIRouter:
    router = APIRouter(tags=["mock"])

    async def serve_mock(service_id: str, path: str, request: Request,
                         db: AsyncSession = Depends(get_db_dep)):
        service = (await db.execute(select(MockService).where(
            MockService.id == service_id, MockService.enabled.is_(True)))).scalar_one_or_none()
        if service is None:
            return JSONResponse({"code": "mock_not_found", "message": "Mock 服务不存在或未启用"},
                                status_code=404)
        rules = (await db.execute(select(MockRule).where(
            MockRule.service_id == service_id))).scalars().all()
        full_path = "/" + path if path else "/"
        # 0127：读取请求体（JSON 按 body_json 参与条件与变量，原文给文本范围匹配）
        raw_body = ""
        try:
            raw_body = (await request.body()).decode("utf-8", errors="replace")
        except Exception:  # noqa: BLE001 — 读体失败不该把 Mock 打成 500
            raw_body = ""
        # D357：把入站请求的头与 query 参数喂给 match_rule，规则可声明 match_req 按
        # 这些维度分流；无条件规则（match_req 为 None）行为逐字不变。
        req_ctx = build_req_ctx(
            {k: v for k, v in request.headers.items()},
            {k: v for k, v in request.query_params.items()},
            rest={}, body=raw_body,
        )
        hit = match_rule(list(rules), request.method, full_path, req_ctx)
        if hit is None:
            return JSONResponse({"code": "mock_rule_not_found",
                                 "message": "没有匹配的 Mock 规则：" + request.method + " " + full_path},
                                status_code=404)
        if hit.delay_ms:
            await asyncio.sleep(min(hit.delay_ms, 5000) / 1000.0)
        # 0127：响应按 body_type（raw/json/xml/from_api/json_schema）+ 响应变量 + 编码 + 后置脚本渲染
        rendered = await render_rule_response(db, hit, req_ctx)
        headers = dict(rendered.get("headers") or {})
        media_type = headers.pop("Content-Type", None) or headers.pop("content-type", None)
        return Response(content=rendered.get("body") or "", status_code=rendered["status_code"],
                        headers=headers,
                        media_type=media_type or rendered.get("media_type") or "text/plain")

    # 一个 handler 挂 5 个方法时，`api_route(methods=[...])` 只产出一条 operationId 却出现在
    # 5 个 method 下 —— `openapi-typescript` 见重复 id 直接 abort，门禁 ⑥（gen:api）从 mock
    # 落地起就没跑通过。逐方法注册：路径、handler、鉴权口径全不变，只有 operationId 变唯一。
    for _method in _METHODS:
        router.add_api_route("/mock/{service_id}/{path:path}", serve_mock,
                             methods=[_method],
                             operation_id="serve_mock_" + _method.lower())

    return router


__all__ = ["build_mock_router"]
