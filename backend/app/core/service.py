"""@service 装饰器：一次标注 → HTTP 路由 / OpenAPI / 工具 schema / 权限位 / 审计。"""
from __future__ import annotations

import inspect
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Literal, get_type_hints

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
        from app.core.permissions import match_perm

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


_audit_writer = None


def set_audit_writer(fn) -> None:
    """审计写入口注入（core 不 import modules；组装层接 audit.services.record）。"""
    global _audit_writer
    _audit_writer = fn


async def _http_audit(db, *, user_id, action, target, ok, diff=None) -> None:
    if _audit_writer is None:  # pragma: no cover
        return
    await _audit_writer(db, user_id=user_id, entry="http", action=action, target=target, ok=ok, diff=diff)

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
        # R30：平台级动作的基础位。任何认证用户都有 auth:*（自助改密这类"只作用于自己"的动作）；
        # 系统管理员全局 *。项目级权限位必须带 project_id 走 resolver —— 平台级与项目级不互相渗漏。
        perms = {"*"} if user.is_system_admin else {"auth:*"}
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


def build_router(*, get_db_dep, get_user_dep, user_model) -> APIRouter:
    """由注册表生成全部 HTTP 路由（金线：路由=注册表的投影）。

    依赖（get_db / get_current_user / User 模型）由组装层注入，
    core 不 import modules（import-linter 契约）。
    """
    router = APIRouter()
    for spec in REGISTRY.all():
        if spec.http is None:
            continue
        _add_route(router, spec, get_db_dep, get_user_dep, user_model)
    return router


_BODY_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def _add_route(router: APIRouter, spec: ToolSpec, get_db_dep, get_user_dep, user_model) -> None:
    """路由 = 注册表投影：
    - body 方法（POST/PUT/PATCH/DELETE）→ payload 走 request body
    - GET → 路径参数 {xxx}（与 payload 字段同名）+ 其余标量字段走 query
    """
    import inspect as _i

    method = spec.http["method"].upper()
    status = spec.http.get("status", 200)
    hints = get_type_hints(spec.handler)
    ret = hints.get("return", inspect.signature(spec.handler).return_annotation)
    response_model = (
        ret
        if isinstance(ret, type) and issubclass(ret, BaseModel) and ret not in (BaseModel,) and ret.__name__ != "Page"
        else None
    )

    path_params = re.findall(r"\{(\w+)\}", spec.http["path"])
    model_fields = spec.model.model_fields
    db_p = _i.Parameter("db", _i.Parameter.POSITIONAL_OR_KEYWORD, annotation=AsyncSession, default=Depends(get_db_dep))
    user_p = _i.Parameter("user", _i.Parameter.POSITIONAL_OR_KEYWORD, annotation=user_model, default=Depends(get_user_dep))

    if method in _BODY_METHODS:
        inj = [pp for pp in path_params if pp in model_fields]

        async def endpoint(**kw):
            db = kw.pop("db")
            user = kw.pop("user")
            uid = user.id  # 先取标量：commit/rollback 会过期 ORM 实例，之后再触属性 = 同步 IO
            body = kw.pop("payload", None) or {}
            merged = dict(body)
            merged.update(kw)  # 路径参数覆盖 body（path 为准）
            target = str(merged.get("project_id") or "")
            try:
                payload = spec.model.model_validate(merged)
                ctx = await build_ctx(db, user, merged, entry="http")
                ctx.require(spec.perm)
                out = _dump(await spec.handler(payload, ctx))
            except Exception as exc:  # 写入口全审计：失败也落（ok=False + 原因）
                await db.rollback()
                msg = getattr(exc, "message", None) or str(exc)
                await _http_audit(db, user_id=uid, action=spec.name, target=target,
                                  ok=False, diff={"error": str(msg)[:500]})
                await db.commit()
                raise
            diff = {"produced": out["produced"]} if isinstance(out, dict) and out.get("produced") else None
            await _http_audit(db, user_id=uid, action=spec.name, target=target, ok=True, diff=diff)
            await db.commit()
            return out
        endpoint.__name__ = method.lower() + "_" + spec.name
        body_model = spec.model
        if inj:  # 路径参数注入的字段从 body schema 中剔除（path 为准）
            from pydantic import create_model

            body_model = create_model(
                spec.name + "_body",
                **{k: (fi.annotation, fi) for k, fi in model_fields.items() if k not in inj},
            )
        if inj:
            params = [_i.Parameter(pp, _i.Parameter.POSITIONAL_OR_KEYWORD, annotation=str) for pp in inj]
            params.append(_i.Parameter("payload", _i.Parameter.POSITIONAL_OR_KEYWORD, annotation=body_model | None, default=None))
        else:
            params = [_i.Parameter("payload", _i.Parameter.POSITIONAL_OR_KEYWORD, annotation=body_model, default=...)]
        endpoint.__signature__ = _i.Signature(params + [db_p, user_p], return_annotation=dict)
    else:  # GET：路径参数 + query 合并为 payload
        async def endpoint(**kw):
            db = kw.pop("db")
            user = kw.pop("user")
            ctx = await build_ctx(db, user, kw, entry="http")
            ctx.require(spec.perm)
            return _dump(await spec.handler(spec.model.model_validate(kw), ctx))

        endpoint.__name__ = "get_" + spec.name
        required, optional = [], []
        for pp in path_params:
            required.append(_i.Parameter(pp, _i.Parameter.POSITIONAL_OR_KEYWORD, annotation=str))
        for qname, f_ in model_fields.items():
            if qname in path_params:
                continue
            if f_.is_required():
                required.append(_i.Parameter(qname, _i.Parameter.POSITIONAL_OR_KEYWORD, annotation=f_.annotation))
            else:
                optional.append(_i.Parameter(qname, _i.Parameter.POSITIONAL_OR_KEYWORD, annotation=f_.annotation, default=f_.default))
        endpoint.__signature__ = _i.Signature(required + [db_p, user_p] + optional, return_annotation=dict)

    router.add_api_route(
        spec.http["path"],
        endpoint,
        methods=[method],
        tags=spec.http.get("tags", [spec.domain]),
        status_code=status,
        response_model=response_model,
        summary=spec.description,
    )


def _dump(result: Any) -> Any:
    from app.core.errors import Page as _Page

    if isinstance(result, _Page):
        return {"items": [_dump(x) for x in result.items], "next_cursor": result.next_cursor}
    return result.model_dump() if isinstance(result, BaseModel) else result

