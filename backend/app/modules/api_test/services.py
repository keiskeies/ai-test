"""api_definition @service 四件套（金线全形：HTTP+工具+权限+审计）。"""
from __future__ import annotations

from pydantic import BaseModel
from sqlalchemy import select

from app.core.errors import ApiError, Page, paginate
from app.core.service import ensure_project_access, service
from app.modules.api_test import schemas
from app.modules.api_test.models import ApiDefinition
from app.shared.visibility import assert_row_visible, visible_clause


def _produced(e: ApiDefinition) -> list[dict]:
    return [{"kind": "api_definition", "id": e.id, "name": e.name, "link": "/api/definition/" + e.id}]


def _out(e: ApiDefinition, produced: bool = False) -> schemas.ApiDefOut:
    return schemas.ApiDefOut(
        id=e.id, project_id=e.project_id, module_id=e.module_id, name=e.name, method=e.method, path=e.path,
        request=e.request, status=e.status, version=e.version,
        owner_id=e.owner_id, project_public=e.project_public,
        produced=(_produced(e) if produced else []),
    )


def _norm_method(m: str) -> str:
    m = m.upper()
    if m not in {"GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"}:
        raise ApiError("validation_failed", "不支持的 HTTP 方法：" + m, 422, {"method": m})
    return m


@service(
    perm="api:def:create",
    effect="write",
    name="api_definition_create",
    description="创建 API 接口定义（request 为 §7.1 请求对象；name+project 唯一）",
    http={"method": "POST", "path": "/api-definitions", "tags": ["api_test"], "status": 201},
)
async def api_definition_create(payload: schemas.ApiDefCreateIn, ctx) -> schemas.ApiDefOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:create")
    assert ctx.db is not None
    dup = (
        await ctx.db.execute(select(ApiDefinition).where(ApiDefinition.project_id == payload.project_id,
                                                          ApiDefinition.name == payload.name))
    ).scalar_one_or_none()
    if dup is not None:
        raise ApiError("conflict", "接口名已存在", 409, {"name": payload.name})
    method = _norm_method(payload.method)
    req = payload.request.model_dump(exclude_none=True) if payload.request else None
    e = ApiDefinition(project_id=payload.project_id, module_id=payload.module_id, name=payload.name,
                      method=method, path=payload.path, request=req,
                      status="complete" if payload.request else "draft",
                      owner_id=ctx.user_id, project_public=payload.project_public)
    ctx.db.add(e)
    await ctx.db.commit()
    return _out(e, produced=True)


@service(
    perm="api:def:read",
    effect="read",
    name="api_definition_list",
    description="列出项目下的 API 接口定义",
    http={"method": "GET", "path": "/api-definitions", "tags": ["api_test"], "status": 200},
)
async def api_definition_list(payload: schemas.ApiDefListIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    assert ctx.db is not None
    stmt = (
        select(ApiDefinition)
        .where(ApiDefinition.project_id == payload.project_id, visible_clause(ApiDefinition, ctx))
        .order_by(ApiDefinition.id)
    )
    page = await paginate(ctx.db, stmt, cursor_col=ApiDefinition.id, row_key=lambda r: r.id,
                          cursor=payload.cursor, size=payload.size)
    return Page(items=[_out(e) for e in page.items], next_cursor=page.next_cursor)


@service(
    perm="api:def:read",
    effect="read",
    name="api_definition_get",
    description="获取单个 API 接口定义",
    http={"method": "GET", "path": "/api-definitions/{definition_id}", "tags": ["api_test"], "status": 200},
)
async def api_definition_get(payload: schemas.ApiDefGetIn, ctx) -> schemas.ApiDefOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    assert ctx.db is not None
    e = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(e, ctx, what="接口定义不存在")
    return _out(e)


@service(
    perm="api:def:update",
    effect="write",
    name="api_definition_update",
    description="更新 API 接口定义（乐观锁：version 不匹配 → 409 conflict）",
    http={"method": "PATCH", "path": "/api-definitions/{definition_id}", "tags": ["api_test"], "status": 200},
)
async def api_definition_update(payload: schemas.ApiDefUpdateIn, ctx) -> schemas.ApiDefOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:update")
    assert ctx.db is not None
    e = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(e, ctx, what="接口定义不存在")
    if e.version != payload.version:
        raise ApiError("conflict", "版本冲突：他人已修改，请刷新后重试", 409,
                       {"current_version": e.version, "your_version": payload.version})
    if payload.name is not None:
        e.name = payload.name
    if payload.path is not None:
        e.path = payload.path
    if payload.request is not None:
        e.request = payload.request.model_dump(exclude_none=True)
        e.method = payload.request.method
        e.status = "complete"
    if payload.module_id is not None:
        e.module_id = payload.module_id
    if payload.project_public is not None:
        e.project_public = payload.project_public
    e.version += 1
    await ctx.db.commit()
    return _out(e, produced=True)


async def _fetch(db, project_id: str, definition_id: str) -> ApiDefinition:
    e = (
        await db.execute(select(ApiDefinition).where(ApiDefinition.id == definition_id,
                                                      ApiDefinition.project_id == project_id))
    ).scalar_one_or_none()
    if e is None:
        raise ApiError("not_found", "接口定义不存在", 404, {"definition_id": definition_id})
    return e
