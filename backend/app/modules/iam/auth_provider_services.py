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

import asyncio
from typing import Any
from urllib.parse import urlparse

import httpx
from sqlalchemy import select

from app.core.errors import ApiError
from app.core.security import dec_key, enc_key, mask_key
from app.core.service import service
from app.modules.iam import schemas
from app.modules.iam.auth_providers import AUTH_PROVIDER_REGISTRY, get_provider
from app.modules.iam.models import AuthProviderConfig

# 测试连接出站超时（秒）：探测用户填的地址必须有界，避免请求线程被不可达主机挂住。
PROBE_TIMEOUT_SECONDS = 5.0
# LDAP 默认端口（IANA 标准：ldap 389 / ldaps 636）——配置未写端口时按协议默认连。
LDAP_DEFAULT_PORTS = {"ldap": 389, "ldaps": 636}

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


# ── 0130：认证源测试连接 / 测试登录（不落库；不打真 HTTP 的适配器 stub 语义保持不变）──


def _merge_probe_config(stored_raw: dict[str, Any], incoming: dict[str, Any] | None) -> dict[str, Any]:
    """把已存配置（敏感值已加密）解成明文，再叠上本次传入的未保存覆盖值。

    打码回显原样送回 = 视为未改（保留已存明文），与 merge_config_for_update 同口径。
    """
    masked = mask_config(stored_raw)
    out: dict[str, Any] = {}
    for k, v in stored_raw.items():
        if is_sensitive_key(k) and isinstance(v, str) and v:
            try:
                out[k] = dec_key(v)
            except ApiError:
                out[k] = ""
        else:
            out[k] = v
    for k, v in (incoming or {}).items():
        if k in stored_raw and v == masked.get(k):
            continue
        out[k] = v
    return out


async def _probe_config(db, provider_type: str, incoming: dict[str, Any] | None) -> dict[str, Any]:
    if provider_type not in AUTH_PROVIDER_REGISTRY:
        raise ApiError("invalid_input", "未知的认证提供者类型", 422,
                       {"provider_type": provider_type})
    row = (await db.execute(select(AuthProviderConfig).where(
        AuthProviderConfig.provider_type == provider_type))).scalar_one_or_none()
    stored = (row.config or {}) if row is not None else {}
    return _merge_probe_config(stored, incoming)


async def _probe_tcp(host: str, port: int, timeout: float) -> None:
    """TCP 连通性探测（单测可 monkeypatch 本函数；不发送任何 LDAP 协议报文）。"""
    reader, writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=timeout)
    writer.close()
    del reader
    try:
        await writer.wait_closed()
    except Exception:  # noqa: BLE001
        pass


async def _probe_http(url: str, timeout: float) -> int:
    """HTTP GET 探测（单测可 monkeypatch 本函数；不跟随重定向、不发送凭据）。"""
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=False,
                                       trust_env=False) as client:
        resp = await client.get(url)
        return int(resp.status_code)


def _ldap_target(config: dict[str, Any]) -> tuple[str, int]:
    raw = str(config.get("url") or "").strip()
    if not raw:
        raise ApiError("invalid_input", "LDAP 配置缺少 url（如 ldap://host:389）", 422, {})
    p = urlparse(raw)
    scheme = (p.scheme or "").lower()
    if scheme not in LDAP_DEFAULT_PORTS or not p.hostname:
        raise ApiError("invalid_input", "LDAP url 必须是 ldap:// 或 ldaps:// 且带主机名", 422,
                       {"url": raw})
    try:
        port = p.port or LDAP_DEFAULT_PORTS[scheme]
    except ValueError as e:
        raise ApiError("invalid_input", "LDAP url 端口不合法", 422, {"url": raw}) from e
    return p.hostname, int(port)


def _sso_url(provider_type: str, config: dict[str, Any]) -> str:
    key = {"cas": "server_url", "oidc": "issuer", "oauth2": "authorize_url"}[provider_type]
    raw = str(config.get(key) or config.get("url") or "").strip()
    if not raw:
        raise ApiError("invalid_input", f"{provider_type} 配置缺少 {key}", 422, {key: None})
    p = urlparse(raw)
    if p.scheme not in ("http", "https") or not p.netloc:
        raise ApiError("invalid_input", f"{key} 必须是 http(s) URL", 422, {key: raw})
    return raw


@service(
    perm="system:auth:update", effect="write", name="auth_provider_test_connect",
    description="测试认证源连接（可带未保存 config；LDAP 仅 TCP 连通性探测，CAS/OIDC/OAuth2 探测 HTTP）",
    http={"method": "POST", "path": "/system/auth-providers/{provider_type}/test-connect",
          "tags": ["system"]},
    tool=False,
)
async def auth_provider_test_connect(payload: schemas.AuthProviderTestConnectIn,
                                     ctx) -> dict:
    ctx.require("system:auth:update")
    assert ctx.db is not None
    config = await _probe_config(ctx.db, payload.provider_type, payload.config)
    if payload.provider_type == "ldap":
        host, port = _ldap_target(config)
        target = f"{host}:{port}"
        try:
            await _probe_tcp(host, port, PROBE_TIMEOUT_SECONDS)
        except Exception as e:  # noqa: BLE001 —— 出站失败转成可读结果，不抛 500
            return {"ok": False, "provider_type": "ldap", "target": target,
                    "message": "连接失败：" + type(e).__name__ + "：" + str(e)[:200]}
        return {"ok": True, "provider_type": "ldap", "target": target,
                "message": "TCP 连接成功（仅验证主机端口可达，未执行 LDAP 绑定校验）"}
    url = _sso_url(payload.provider_type, config)
    try:
        status = await _probe_http(url, PROBE_TIMEOUT_SECONDS)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "provider_type": payload.provider_type, "target": url,
                "message": "连接失败：" + type(e).__name__ + "：" + str(e)[:200]}
    ok = 200 <= status < 400
    return {"ok": ok, "provider_type": payload.provider_type, "target": url,
            "status": status,
            "message": ("连接成功：HTTP " + str(status)) if ok
                       else ("连接可达但返回异常状态：HTTP " + str(status))}


@service(
    perm="system:auth:update", effect="write", name="auth_provider_test_login",
    description="测试认证源登录（调用适配器 authenticate；占位适配器如实返回未通过）",
    http={"method": "POST", "path": "/system/auth-providers/{provider_type}/test-login",
          "tags": ["system"]},
    tool=False,
)
async def auth_provider_test_login(payload: schemas.AuthProviderTestLoginIn, ctx) -> dict:
    ctx.require("system:auth:update")
    assert ctx.db is not None
    config = await _probe_config(ctx.db, payload.provider_type, payload.config)
    adapter = get_provider(payload.provider_type, config)
    result = await adapter.authenticate(payload.account, payload.password)
    if result is None:
        return {"ok": False, "provider_type": payload.provider_type, "user": None,
                "message": "认证未通过（当前认证源适配器为占位实现或凭据不正确，未接真实认证服务器）"}
    return {"ok": True, "provider_type": payload.provider_type,
            "user": {"external_id": result.external_id, "name": result.name,
                     "email": result.email},
            "message": "认证成功"}