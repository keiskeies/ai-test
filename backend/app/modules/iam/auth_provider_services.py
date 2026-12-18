"""认证提供者配置服务（0116，缺口 G24，设计 §4.3）。

系统级（不是项目级）：每个认证提供者（ldap/cas/oidc/oauth2）一行 auth_provider_config。
权限位走 system:auth:* 族（仅系统管理员可见/可写，同 system:user:* / system:org:* 口径）。

敏感键加解密：直接 import app.core.security 的 enc_key/dec_key（core 是共享底座，
不是领域模块——先例 platform_ops/services.py:14 与 model_cfg/services.py:14 同款，
不是跨领域 import notify）。回显逐键打码（mask_key 同款口径，敏感值不原样回显）。

公开端点 /auth/login-options 不走 @service（它是登录页的公开读，无鉴权、无审计、
无权限位——同 routes.py 的 /auth/login /auth/refresh 一样在 routes.py 手写）。
本文件只提供它要读的数据函数 login_options()。
"""
from __future__ import annotations

from typing import Any

from sqlalchemy import select

from app.core.errors import ApiError
from app.core.security import dec_key, enc_key, mask_key
from app.core.service import service
from app.modules.iam import schemas
from app.modules.iam.auth_providers import AUTH_PROVIDER_REGISTRY
from app.modules.iam.models import AuthProviderConfig

# D24 敏感键判定（与 notify/senders.py 同款词表）：键名（小写）含以下任一片段即「值需加密」。
SENSITIVE_SUBSTRINGS = ("token", "secret", "password", "api_key", "apikey", "credential")


def is_sensitive_key(key: str) -> bool:
    k = key.lower()
    return any(s in k for s in SENSITIVE_SUBSTRINGS)


def encrypt_config(config: dict[str, Any]) -> dict[str, Any]:
    """落库前：敏感键值 Fernet 加密；其余明文原样（非敏感键如 host/port 不加密，
    它们不是凭据，加密反而让配置页读不出「服务器地址是什么」）。"""
    return {k: (enc_key(v) if is_sensitive_key(k) and isinstance(v, str) and v else v)
            for k, v in config.items()}


def merge_config_for_update(stored: dict[str, Any], incoming: dict[str, Any]) -> dict[str, Any]:
    """PATCH 整体替换的归并：新值 == 当前打码回显 → 视为「没改」、保留旧密文
    （前端把回显原样 PATCH 回来不许毁密钥，也不许把 **** 当新值再加密一层）；
    其余新值逐键加密。**不许对 stored 的旧密文二次加密**——所以逐键判定而非整包重加密。
    （先例 notify/senders.py merge_config_for_update，同款口径。）"""
    masked = mask_config(stored)
    out: dict[str, Any] = {}
    for k, v in incoming.items():
        if k in stored and v == masked.get(k):
            out[k] = stored[k]
        else:
            out[k] = enc_key(v) if is_sensitive_key(k) and isinstance(v, str) and v else v
    return out


def mask_config(config: dict[str, Any]) -> dict[str, Any]:
    """回显逐键打码：敏感值只露末 4 位（mask_key 口径），非敏感值原样。
    解不开（主密钥变更）→ 如实回 ****(无法解密)，不 500（同 notify 口径）。"""
    out: dict[str, Any] = {}
    for k, v in config.items():
        if is_sensitive_key(k) and isinstance(v, str) and v:
            try:
                out[k] = mask_key(dec_key(v))
            except ApiError:
                out[k] = "****(无法解密)"
        else:
            out[k] = v
    return out


def _out(row: AuthProviderConfig) -> schemas.AuthProviderConfigOut:
    """ORM 行 → 出参（config 打码后回显，敏感值不原样）。"""
    return schemas.AuthProviderConfigOut(
        id=row.id, provider_type=row.provider_type, name=row.name,
        enabled=row.enabled, login_entry_enabled=row.login_entry_enabled,
        config=mask_config(row.config or {}), sort_order=row.sort_order,
        created_at=row.created_at, updated_at=row.updated_at,
    )


async def _get_row(db, provider_type: str) -> AuthProviderConfig:
    row = (await db.execute(
        select(AuthProviderConfig).where(AuthProviderConfig.provider_type == provider_type)
    )).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "认证提供者不存在", 404, {"provider_type": provider_type})
    return row


# ── 注册表投影（auth_provider_list 用它告诉前端「有哪些提供者类型可配」）──


def registered_provider_types() -> list[str]:
    """已注册的提供者类型（注册表键，ldap/cas/oidc/oauth2）。"""
    return sorted(AUTH_PROVIDER_REGISTRY.keys())


@service(
    perm="system:auth:read", effect="read", name="auth_provider_list",
    description="列出认证提供者配置（仅系统管理员；含可配类型清单）",
    http={"method": "GET", "path": "/system/auth-providers", "tags": ["system"]},
    tool=False,
)
async def auth_provider_list(payload: schemas.AuthProviderListIn, ctx) -> dict:
    ctx.require("system:auth:read")
    assert ctx.db is not None
    rows = (await ctx.db.execute(
        select(AuthProviderConfig).order_by(AuthProviderConfig.sort_order, AuthProviderConfig.id)
    )).scalars().all()
    return {
        "items": [_out(r).model_dump() for r in rows],
        "registered_types": registered_provider_types(),
    }


@service(
    perm="system:auth:read", effect="read", name="auth_provider_get",
    description="认证提供者配置详情（仅系统管理员；config 打码回显）",
    http={"method": "GET", "path": "/system/auth-providers/{provider_type}", "tags": ["system"]},
    tool=False,
)
async def auth_provider_get(payload: schemas.AuthProviderGetIn, ctx) -> schemas.AuthProviderConfigOut:
    ctx.require("system:auth:read")
    assert ctx.db is not None
    row = await _get_row(ctx.db, payload.provider_type)
    return _out(row)


@service(
    perm="system:auth:create", effect="write", name="auth_provider_create",
    description="新建认证提供者配置（仅系统管理员；敏感键 Fernet 加密落库）",
    http={"method": "POST", "path": "/system/auth-providers", "tags": ["system"], "status": 201},
    tool=False,
)
async def auth_provider_create(payload: schemas.AuthProviderConfigIn, ctx) -> schemas.AuthProviderConfigOut:
    ctx.require("system:auth:create")
    assert ctx.db is not None
    if payload.provider_type not in AUTH_PROVIDER_REGISTRY:
        raise ApiError("invalid_input", "未知的认证提供者类型", 422, {"provider_type": payload.provider_type})
    dup = (await ctx.db.execute(
        select(AuthProviderConfig.id).where(AuthProviderConfig.provider_type == payload.provider_type)
    )).scalar_one_or_none()
    if dup is not None:
        raise ApiError("conflict", "该认证提供者已配置", 409, {"provider_type": payload.provider_type})
    row = AuthProviderConfig(
        provider_type=payload.provider_type, name=payload.name,
        enabled=payload.enabled, login_entry_enabled=payload.login_entry_enabled,
        config=encrypt_config(payload.config), sort_order=payload.sort_order,
    )
    ctx.db.add(row)
    await ctx.db.commit()
    return _out(row)


@service(
    perm="system:auth:update", effect="write", name="auth_provider_update",
    description="更新认证提供者配置（仅系统管理员；PATCH 语义，config 逐键归并）",
    http={"method": "PATCH", "path": "/system/auth-providers/{provider_type}", "tags": ["system"]},
    tool=False,
)
async def auth_provider_update(payload: schemas.AuthProviderUpdateIn, ctx) -> schemas.AuthProviderConfigOut:
    ctx.require("system:auth:update")
    assert ctx.db is not None
    row = await _get_row(ctx.db, payload.provider_type)
    if payload.name is not None:
        row.name = payload.name
    if payload.enabled is not None:
        row.enabled = payload.enabled
    if payload.login_entry_enabled is not None:
        row.login_entry_enabled = payload.login_entry_enabled
    if payload.sort_order is not None:
        row.sort_order = payload.sort_order
    if payload.config is not None:
        # PATCH 归并：打码回显值视为未改，保留旧密文；新值逐键加密。
        row.config = merge_config_for_update(row.config or {}, payload.config)
    await ctx.db.commit()
    return _out(row)


@service(
    perm="system:auth:delete", effect="write", name="auth_provider_delete",
    description="删除认证提供者配置（仅系统管理员）",
    http={"method": "DELETE", "path": "/system/auth-providers/{provider_type}", "tags": ["system"]},
    tool=False,
)
async def auth_provider_delete(payload: schemas.AuthProviderGetIn, ctx) -> dict:
    ctx.require("system:auth:delete")
    assert ctx.db is not None
    row = await _get_row(ctx.db, payload.provider_type)
    await ctx.db.delete(row)
    await ctx.db.commit()
    return {"ok": True}


# ── 公开登录入口（routes.py 的 /auth/login-options 调它；无鉴权、无审计）──


async def login_options(db) -> schemas.LoginOptionsOut:
    """登录页可用 SSO 入口：只取 enabled 且 login_entry_enabled 的行，按 sort_order 排。

    为什么公开：登录页在登录前就要画入口，此时没有任何用户态——同 /auth/login 一样
    不鉴权。只回 provider_type/name/sort_order 最小集，绝不含 config（内部配置）。
    """
    rows = (await db.execute(
        select(AuthProviderConfig)
        .where(AuthProviderConfig.enabled.is_(True))
        .where(AuthProviderConfig.login_entry_enabled.is_(True))
        .order_by(AuthProviderConfig.sort_order, AuthProviderConfig.id)
    )).scalars().all()
    return schemas.LoginOptionsOut(
        entries=[schemas.LoginOptionItem(
            provider_type=r.provider_type, name=r.name, sort_order=r.sort_order)
            for r in rows]
    )