"""@service 装饰器：一次标注 → HTTP 路由 / OpenAPI / 工具 schema / 权限位 / 审计。"""
from __future__ import annotations

import inspect
from typing import get_type_hints
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError
from app.core.registry import REGISTRY, ToolSpec

Effect = Literal["read", "write", "destructive"]


@dataclass
class ServiceCtx:
    """service 执行上下文：入口、当前用户、会话、项目权限集合。"""

    entry: Literal["http", "agent", "schedule"]
    user_id: str
    user_name: str = ""
    is_system_admin: bool = False
    perms: set[str] = field(default_factory=set)
    db: AsyncSession | None = None
    session_id: str | None = None  # agent 入口时的会话 id（审计关联）

    def require(self, perm: str) -> None:
        from app.modules.iam.roles import match_perm

        if not match_perm(self.perms, perm):
            raise ApiError("insufficient_permission", "缺少权限：" + perm, 403)


def service(
    *,
    perm: str,
    effect: Effect,
    name: str,
    description: str,
    http: dict[str, Any] | None | object = ...,
    tool: bool = True,
    resident: bool = False,
) -> Callable:
    """装饰 service 函数：函数签名必须是 (payload: BaseModel, ctx: ServiceCtx) -> BaseModel。

    http 省略 → 默认 POST /{name}；http=None → 不生成 HTTP 路由（仅工具/内部）。
    """
    if ":" not in perm:
        raise ValueError(f"perm 必须是 module:action 形式：{perm}")

    def deco(fn: Callable[..., Awaitable[Any]]):
        sig = inspect.signature(fn)
        params = list(sig.parameters.values())
        if len(params) < 2:
            raise ValueError(f"service 函数必须声明 (payload, ctx)：{name}")
        try:
            hints = get_type_hints(fn)
        except Exception:  # pragma: no cover
            hints = {}
        model = hints.get(params[0].name, params[0].annotation)
        if not (isinstance(model, type) and issubclass(model, BaseModel)):
            raise ValueError(f"service payload 必须是 Pydantic 模型：{name}")
        ret = hints.get("return", sig.return_annotation)
        http_conf: dict[str, Any] | None
        if http is ...:
            http_conf = {"method": "POST", "path": "/" + name, "tags": [perm.split(":")[0]], "status": 200}
        else:
            http_conf = http  # type: ignore[assignment]
        schema = model.model_json_schema()
        spec = ToolSpec(
            name=name,
            description=description,
            json_schema=schema,
            perm=perm,
            effect=effect,
            handler=fn,
            model=model,
            tool=tool,
            resident=resident,
            http=http_conf,
        )
        REGISTRY.register(spec)
        fn.__service__ = spec  # type: ignore[attr-defined]
        return fn

    return deco


# —— 权限解析钩子：core 不 import modules（import-linter），由组装层注入 ——
PermsResolver = Callable[[AsyncSession, str, bool, str], Awaitable[set[str] | None]]
_perms_resolver: PermsResolver | None = None


def set_perms_resolver(fn: PermsResolver) -> None:
    """组装层（main/bootstrap）注入：(db, user_id, is_system_admin, project_id) -> perms|None。

    返回 None 表示「不可见」（非成员或项目不存在，调用方统一 403 forbidden）。
    """
    global _perms_resolver
    _perms_resolver = fn


async def resolve_project_perms(db: AsyncSession, user_id: str, is_admin: bool, project_id: str) -> set[str] | None:
    if _perms_resolver is None:  # pragma: no cover
        raise RuntimeError("perms resolver 未注入")
    return await _perms_resolver(db, user_id, is_admin, project_id)


async def build_ctx(
    db: AsyncSession,
    user,
    payload: BaseModel | dict[str, Any],
    *,
    entry: str,
) -> ServiceCtx:
    """由 HTTP 请求构造 ctx；payload 带 project_id 时执行数据权限门。"""
    data = payload if isinstance(payload, dict) else payload.model_dump()
    project_id = data.get("project_id")
    if project_id:
        perms = await resolve_project_perms(db, user.id, user.is_system_admin, project_id)
        if perms is None:
            raise ApiError("forbidden", "无此项目权限", 403)
    else:
        perms = {"*"} if user.is_system_admin else set()
    return ServiceCtx(
        entry=entry,  # type: ignore[arg-type]
        user_id=user.id,
        user_name=user.name,
        is_system_admin=user.is_system_admin,
        perms=perms,
        db=db,
    )


async def ensure_project_access(ctx: ServiceCtx, project_id: str) -> None:
    """service 体内的数据权限门（agent 入口同样生效）；非成员与不存在同 403。"""
    if ctx.is_system_admin:
        return
    assert ctx.db is not None
    perms = await resolve_project_perms(ctx.db, ctx.user_id, ctx.is_system_admin, project_id)
    if perms is None:
        raise ApiError("forbidden", "无此项目权限", 403)
    ctx.perms = perms


def build_router() -> APIRouter:
    """由注册表生成全部 HTTP 路由（金线：路由=注册表的投影）。"""
    from app.core.db import get_db
    from app.core.security import get_current_user

    router = APIRouter()
    for spec in REGISTRY.all():
        if spec.http is None:
            continue
        _add_route(router, spec, get_db, get_current_user)
    return router


def _add_route(router: APIRouter, spec: ToolSpec, get_db_dep, get_user_dep) -> None:
    method = spec.http["method"].upper()
    status = spec.http.get("status", 200)
    ret = inspect.signature(spec.handler).return_annotation
    response_model = ret if isinstance(ret, type) and issubclass(ret, BaseModel) else None

    async def endpoint(payload, db=Depends(get_db_dep), user=Depends(get_user_dep)):
        ctx = await build_ctx(db, user, payload, entry="http")
        ctx.require(spec.perm)
        result = await spec.handler(payload, ctx)
        return result.model_dump() if isinstance(result, BaseModel) else result

    from app.modules.iam.models import User as _User

    endpoint.__annotations__ = {"payload": spec.model, "db": AsyncSession, "user": _User, "return": dict}

    router.add_api_route(
        spec.http["path"],
        endpoint,
        methods=[method],
        tags=spec.http.get("tags", [spec.domain]),
        status_code=status,
        response_model=response_model,
        summary=spec.description,
    )
