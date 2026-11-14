"""环境 CRUD：金线上第一个真实 @service（HTTP 路由与 Agent 工具同源）。"""
from __future__ import annotations

from pydantic import BaseModel
from sqlalchemy import select

from app.core.errors import ApiError, Page, paginate
from app.core.service import ensure_project_access, service
from app.modules.env import schemas
from app.modules.env.models import Environment


def _out(e: Environment) -> schemas.EnvOut:
    return schemas.EnvOut(id=e.id, project_id=e.project_id, name=e.name, position=e.position, config=e.config)


@service(
    perm="env:config:create",
    effect="write",
    name="env_create",
    description="在项目中创建测试环境（含 base_url 等变量，S0 仅存储）",
    http={"method": "POST", "path": "/envs", "tags": ["env"], "status": 201},
    resident=False,
)
async def env_create(payload: schemas.EnvCreateIn, ctx) -> schemas.EnvOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:create")
    assert ctx.db is not None
    dup = (
        await ctx.db.execute(select(Environment).where(Environment.project_id == payload.project_id, Environment.name == payload.name))
    ).scalar_one_or_none()
    if dup is not None:
        raise ApiError("conflict", "环境名已存在", 409, {"name": payload.name})
    e = Environment(project_id=payload.project_id, name=payload.name, position=payload.position, config=payload.config)
    ctx.db.add(e)
    await ctx.db.commit()
    return _out(e)


@service(
    perm="env:config:read",
    effect="read",
    name="env_list",
    description="列出项目下的测试环境",
    http={"method": "GET", "path": "/envs", "tags": ["env"], "status": 200},
)
async def env_list(payload: schemas.EnvListIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:read")
    assert ctx.db is not None
    stmt = (
        select(Environment)
        .where(Environment.project_id == payload.project_id)
        .order_by(Environment.id)  # 游标列单键；position 由前端排序
    )
    page = await paginate(ctx.db, stmt, cursor_col=Environment.id, row_key=lambda r: r.id,
                          cursor=payload.cursor, size=payload.size)
    return Page(items=[_out(e) for e in page.items], next_cursor=page.next_cursor)


@service(
    perm="env:config:update",
    effect="write",
    name="env_update",
    description="修改测试环境（名称/顺序/变量）",
    http={"method": "PATCH", "path": "/envs/{env_id}", "tags": ["env"], "status": 200},
)
async def env_update(payload: schemas.EnvUpdateIn, ctx) -> schemas.EnvOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:update")
    assert ctx.db is not None
    e = (
        await ctx.db.execute(select(Environment).where(Environment.id == payload.env_id, Environment.project_id == payload.project_id))
    ).scalar_one_or_none()
    if e is None:
        raise ApiError("not_found", "环境不存在", 404, {"env_id": payload.env_id})
    if payload.name is not None:
        e.name = payload.name
    if payload.position is not None:
        e.position = payload.position
    if payload.config is not None:
        e.config = payload.config
    await ctx.db.commit()
    return _out(e)


@service(
    perm="env:config:delete",
    effect="destructive",
    name="env_delete",
    description="删除测试环境（不可逆；回收站 1A 起）",
    http={"method": "DELETE", "path": "/envs/{env_id}", "tags": ["env"], "status": 200},
)
async def env_delete(payload: schemas.EnvDeleteIn, ctx) -> schemas.OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:delete")
    assert ctx.db is not None
    e = (
        await ctx.db.execute(select(Environment).where(Environment.id == payload.env_id, Environment.project_id == payload.project_id))
    ).scalar_one_or_none()
    if e is None:
        raise ApiError("not_found", "环境不存在", 404, {"env_id": payload.env_id})
    await ctx.db.delete(e)
    await ctx.db.commit()
    return schemas.OkOut(ok=True)
