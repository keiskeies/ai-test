"""D399：协议词表服务（前端下拉/筛选/禁用提示的唯一真相）。

只读、无 DB：词表常量在 `app.shared.protocol_specs`，本服务负责鉴权与出参形状。
未上线的协议 `enabled=false` 原样下发——前端画禁用项并写明批次，不做「点得动但跑不了」。
"""
from __future__ import annotations

from app.core.service import ensure_project_access, service
from app.modules.api_test import schemas
from app.shared.protocol_specs import PROTOCOLS


@service(
    perm="api:def:read",
    effect="read",
    name="api_protocols",
    description="列出接口协议词表（enabled=false 的协议尚未上线，前端置灰并显示批次）",
    http={"method": "GET", "path": "/api-protocols", "tags": ["api_test"], "status": 200},
    tool=False,
)
async def api_protocols(payload: schemas.ApiProtocolListIn, ctx) -> schemas.ApiProtocolListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    return schemas.ApiProtocolListOut(items=[schemas.ApiProtocolItem(**p) for p in PROTOCOLS])
