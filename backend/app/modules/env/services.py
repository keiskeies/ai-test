"""环境 CRUD：金线上第一个真实 @service（HTTP 路由与 Agent 工具同源）。"""
from __future__ import annotations

from pydantic import BaseModel
from sqlalchemy import select

from app.core.errors import ApiError, OkOut, Page, paginate
from app.core.service import ensure_project_access, service
from app.modules.env import schemas
from app.modules.env.models import Environment, GlobalConfig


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
async def env_delete(payload: schemas.EnvDeleteIn, ctx) -> OkOut:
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
    return OkOut(ok=True)


SCOPES = ("VAR", "HEADER", "ASSERT", "EXTRACT")


@service(
    perm="env:config:read", effect="read", name="global_config_get",
    description="读取项目级全局配置（变量/请求头/断言/提取四类作用域）",
    http={"method": "GET", "path": "/envs/global-config", "tags": ["env"]},
    resident=False,
)
async def global_config_get(payload: schemas.GlobalConfigGetIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:read")
    assert ctx.db is not None
    rows = (
        await ctx.db.execute(select(GlobalConfig).where(GlobalConfig.project_id == payload.project_id))
    ).scalars().all()
    found = {r.scope_type: (r.items or []) for r in rows}
    return schemas.GlobalConfigOut(scopes={sc: found.get(sc, []) for sc in SCOPES})


@service(
    perm="env:config:update", effect="write", name="global_config_update",
    description="覆盖式保存某一作用域的全局配置（整段提交，不做增量合并）",
    http={"method": "POST", "path": "/envs/global-config", "tags": ["env"]},
    resident=False,
)
async def global_config_update(payload: schemas.GlobalConfigUpdateIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:update")
    assert ctx.db is not None
    for pair in payload.items:
        if len(pair) != 2 or not all(isinstance(x, str) for x in pair):
            raise ApiError("validation_error", "配置项必须是 [key, value] 二元组", 422)
    row = (
        await ctx.db.execute(select(GlobalConfig).where(
            GlobalConfig.project_id == payload.project_id, GlobalConfig.scope_type == payload.scope_type))
    ).scalar_one_or_none()
    if row is None:
        ctx.db.add(GlobalConfig(project_id=payload.project_id, scope_type=payload.scope_type,
                               items=[list(p) for p in payload.items]))
    else:
        row.items = [list(p) for p in payload.items]
    await ctx.db.commit()
    return OkOut(ok=True)


async def resolve_env(db, *, project_id: str, env_id: str | None) -> tuple[dict, list, int | None]:
    """分层合并（§7.5 优先级链的全局/环境两层）：返回 (vars, headers, timeout_ms)。

    vars = 全局 VAR ∪ 环境 vars（环境覆盖同名）；headers 同理且大小写不敏感去重；
    env_id 指定但不在本项目 → 404（与不存在同码，不泄露存在性）。
    """
    assert db is not None, "resolve_env 需要 session"
    g = (
        await db.execute(select(GlobalConfig).where(GlobalConfig.project_id == project_id))
    ).scalars().all()
    by_scope = {r.scope_type: (r.items or []) for r in g}
    pairs: dict[str, str] = {}
    for k, v in by_scope.get("VAR", []):
        pairs[str(k)] = str(v)
    headers: list[list[str]] = []
    for k, v in by_scope.get("HEADER", []):
        headers.append([str(k), str(v)])
    timeout_ms: int | None = None
    if env_id:
        env = (
            await db.execute(select(Environment).where(
                Environment.id == env_id, Environment.project_id == project_id))
        ).scalar_one_or_none()
        if env is None:
            raise ApiError("not_found", "环境不存在", 404, {"env_id": env_id})
        cfg = env.config or {}
        for k, v in cfg.get("vars") or []:
            pairs[str(k)] = str(v)
        env_hdrs = [[str(k), str(v)] for k, v in cfg.get("headers") or []]
        env_keys = {k.lower() for k, _v in env_hdrs}
        headers = [h for h in headers if h[0].lower() not in env_keys] + env_hdrs
        t = cfg.get("timeout_ms")
        if isinstance(t, int) and t > 0:
            timeout_ms = t
    return pairs, headers, timeout_ms


@service(
    perm="env:config:read", effect="read", name="env_resolve",
    description="解析生效的变量/请求头/超时（全局⊕环境合并结果；供执行链路内部调用）",
    http=None, tool=False, resident=False,
)
async def env_resolve(payload: schemas.EnvResolveIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:read")
    assert ctx.db is not None
    vars_, headers_, timeout_ = await resolve_env(ctx.db, project_id=payload.project_id, env_id=payload.env_id)
    env_name = None
    if payload.env_id:
        e = await ctx.db.get(Environment, payload.env_id)
        env_name = e.name if e else None
    return schemas.EnvResolveOut(vars=[[k, v] for k, v in vars_.items()],
                                 headers=headers_, timeout_ms=timeout_, env_name=env_name)
