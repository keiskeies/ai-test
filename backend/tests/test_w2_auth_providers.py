"""W2 认证源（缺口 G24，设计 §4.3；迁移 0116 + 适配器注册表 + 配置服务 + 公开登录入口）。

真实语义守卫：
- 注册表形状：ldap/cas/oidc/oauth2 四个名字都在，每个适配器接口三动词齐全
  （authenticate/validate_config/sync_users）。
- authenticate stub 不真发 HTTP：monkeypatch httpx 的 AsyncClient.request 计数，
  authenticate/sync_users 后必须为 0。
- 配置服务：create→get→update→delete 全链路；未知类型 422；重复 409；
  敏感键落库加密、回显打码（不原样回显）。
- 公开 /auth/login-options：无鉴权可访问；只回 enabled 且 login_entry_enabled 的行；
  绝不含 config（内部配置）。
- 迁移 0116：app_user 四列 + auth_provider_config 表在真库存在（模型列 == 库列双向比对）。
"""
from __future__ import annotations

from sqlalchemy import select

# 本模块由 @service 注册路由；测试导入即 registration（main.py 的共享接线不在本文件职责内）。
import app.modules.iam.auth_provider_services  # noqa: F401
from app.modules.iam.auth_providers import (
    AUTH_PROVIDER_REGISTRY,
    AuthProviderAdapter,
    get_provider,
    registered_providers,
)

_BASE = "/api/v1"
_PROVIDERS = {"ldap", "cas", "oidc", "oauth2"}


# ══════════ 1. 注册表形状 ══════════


def test_registry_has_four_providers() -> None:
    """四个认证提供者名都在注册表（ldap/cas/oidc/oauth2）。"""
    assert set(AUTH_PROVIDER_REGISTRY.keys()) == _PROVIDERS
    assert registered_providers() == sorted(_PROVIDERS)


def test_adapters_implement_full_interface() -> None:
    """每个适配器是 AuthProviderAdapter 子类，三动词齐全（接口形状完整）。"""
    for name, cls in AUTH_PROVIDER_REGISTRY.items():
        assert issubclass(cls, AuthProviderAdapter), name
        assert cls.name == name
        for verb in ("authenticate", "validate_config", "sync_users"):
            assert hasattr(cls, verb), f"{name} 缺 {verb}"


def test_get_provider_unknown_raises() -> None:
    """未注册提供者 get_provider 抛 KeyError（服务层转 422 的事在服务，这里钉注册表侧）。"""
    import pytest

    with pytest.raises(KeyError):
        get_provider("no_such_provider")


# ══════════ 2. stub 不真发 HTTP ══════════


async def test_stub_makes_no_http() -> None:
    """四个提供者的 authenticate/sync_users stub：monkeypatch httpx 计数，调用后必须 0。

    判据同 test_gap8：测试客户端本身是 httpx（ASGITransport），所以这里不走 HTTP，
    直接调适配器方法，patch 期间 httpx.AsyncClient.request 计数必须为 0。
    """
    import httpx

    calls = {"n": 0}
    orig = httpx.AsyncClient.request

    async def _counting(self, *a, **kw):
        calls["n"] += 1
        return await orig(self, *a, **kw)

    httpx.AsyncClient.request = _counting
    try:
        for name in _PROVIDERS:
            adapter = get_provider(name, {"url": "https://x", "server_url": "https://x",
                                           "issuer": "https://x", "authorize_url": "https://x",
                                           "client_id": "cid"})
            out = await adapter.authenticate("u", "p")
            assert out is None, f"{name} authenticate stub 不应返回结果"
            users = await adapter.sync_users()
            assert users == [], f"{name} sync_users stub 应返回 []"
    finally:
        httpx.AsyncClient.request = orig
    assert calls["n"] == 0, "适配器 stub 发了真 HTTP"


# ══════════ 3. 配置服务：全链路 + 加密/打码 ══════════


async def test_provider_config_crud(session, make_user) -> None:
    """create→get→update→delete 全链路；敏感键落库加密、回显打码。"""
    from app.core.registry import REGISTRY
    from app.core.service import ServiceCtx
    from app.modules.iam import schemas as s
    from app.modules.iam.models import AuthProviderConfig

    user, _ = await make_user("w2-auth", admin=True)
    ctx = ServiceCtx(entry=None, user_id=user.id, db=session, is_system_admin=True,
                     perms={"system:auth:read", "system:auth:create",
                            "system:auth:update", "system:auth:delete"})

    # create：敏感键（password）落库前加密。
    spec = REGISTRY.get("auth_provider_create")
    assert spec is not None
    out = await spec.handler(
        s.AuthProviderConfigIn(provider_type="ldap", name="企业 LDAP", enabled=True,
                              login_entry_enabled=True,
                              config={"url": "ldap://x", "manager_password": "s3cret"},
                              sort_order=1),
        ctx)
    assert out.provider_type == "ldap" and out.name == "企业 LDAP"
    # 回显打码：敏感值不原样。
    assert out.config["manager_password"] != "s3cret"
    assert "s3cret" not in str(out.config)
    assert out.config["url"] == "ldap://x"  # 非敏感键原样

    # 落库的 config 里 manager_password 是密文（Fernet 串，不是明文）。
    row = (await session.execute(
        select(AuthProviderConfig)
        .where(AuthProviderConfig.provider_type == "ldap")
    )).scalar_one()
    assert row.config["manager_password"] != "s3cret"

    # get：回显打码。
    spec_get = REGISTRY.get("auth_provider_get")
    got = await spec_get.handler(s.AuthProviderGetIn(provider_type="ldap"), ctx)
    assert got.config["manager_password"] != "s3cret"

    # update：PATCH 语义——打码回显值视为未改，新值逐键加密。
    spec_upd = REGISTRY.get("auth_provider_update")
    masked_pwd = got.config["manager_password"]  # 前端把回显原样 PATCH 回来
    upd = await spec_upd.handler(
        s.AuthProviderUpdateIn(provider_type="ldap", name="改名了",
                              config={"manager_password": masked_pwd, "url": "ldap://y"}),
        ctx)
    assert upd.name == "改名了"
    assert upd.config["url"] == "ldap://y"
    # 打码值没毁密钥：库里 manager_password 仍是原密文（能解开回 s3cret）。
    from app.core.security import dec_key
    row2 = (await session.execute(
        select(AuthProviderConfig)
        .where(AuthProviderConfig.provider_type == "ldap")
    )).scalar_one()
    assert dec_key(row2.config["manager_password"]) == "s3cret"

    # delete。
    spec_del = REGISTRY.get("auth_provider_delete")
    await spec_del.handler(s.AuthProviderGetIn(provider_type="ldap"), ctx)
    gone = (await session.execute(
        select(AuthProviderConfig.id)
        .where(AuthProviderConfig.provider_type == "ldap")
    )).scalar_one_or_none()
    assert gone is None


async def test_provider_create_unknown_type_422(session, make_user) -> None:
    """未注册的 provider_type → 422（服务层转，注册表侧抛 KeyError 的事在注册表测）。"""
    from app.core.errors import ApiError
    from app.core.registry import REGISTRY
    from app.core.service import ServiceCtx
    from app.modules.iam import schemas as s

    user, _ = await make_user("w2-auth422", admin=True)
    ctx = ServiceCtx(entry=None, user_id=user.id, db=session, is_system_admin=True,
                     perms={"system:auth:create"})
    spec = REGISTRY.get("auth_provider_create")
    import pytest
    with pytest.raises(ApiError) as ei:
        await spec.handler(
            s.AuthProviderConfigIn(provider_type="nope", name="x"), ctx)
    assert ei.value.http_status == 422


async def test_provider_create_dup_409(session, make_user) -> None:
    """同一 provider_type 重复建 → 409。"""
    from app.core.errors import ApiError
    from app.core.registry import REGISTRY
    from app.core.service import ServiceCtx
    from app.modules.iam import schemas as s

    user, _ = await make_user("w2-auth409", admin=True)
    ctx = ServiceCtx(entry=None, user_id=user.id, db=session, is_system_admin=True,
                     perms={"system:auth:create"})
    spec = REGISTRY.get("auth_provider_create")
    await spec.handler(s.AuthProviderConfigIn(provider_type="cas", name="公司 SSO"), ctx)
    import pytest
    with pytest.raises(ApiError) as ei:
        await spec.handler(s.AuthProviderConfigIn(provider_type="cas", name="再来一次"), ctx)
    assert ei.value.http_status == 409


# ══════════ 4. 公开 /auth/login-options ══════════


async def test_login_options_public_and_minimal(client, session, make_user) -> None:
    """公开端点：无鉴权可访问；只回 enabled 且 login_entry_enabled 的行；绝不含 config。"""
    from app.core.registry import REGISTRY
    from app.core.service import ServiceCtx
    from app.modules.iam import schemas as s

    user, _ = await make_user("w2-lo", admin=True)
    ctx = ServiceCtx(entry=None, user_id=user.id, db=session, is_system_admin=True,
                     perms={"system:auth:create"})
    spec = REGISTRY.get("auth_provider_create")
    # 一条 enabled+login_entry_enabled（应出现在入口），一条 enabled 但不开入口（不出现）。
    await spec.handler(
        s.AuthProviderConfigIn(provider_type="ldap", name="企业 LDAP", enabled=True,
                              login_entry_enabled=True, config={"url": "ldap://x"}), ctx)
    await spec.handler(
        s.AuthProviderConfigIn(provider_type="oidc", name="内部 OIDC", enabled=True,
                              login_entry_enabled=False, config={"issuer": "https://x"}), ctx)

    # 无鉴权访问（不带 headers）。
    r = await client.get(_BASE + "/auth/login-options")
    assert r.status_code == 200, r.text
    body = r.json()
    assert "entries" in body
    types = {e["provider_type"] for e in body["entries"]}
    assert types == {"ldap"}, "只有 enabled+login_entry_enabled 的行该出现"
    for e in body["entries"]:
        assert "config" not in e, "登录入口绝不含 config（内部配置）"
        assert set(e.keys()) == {"provider_type", "name", "sort_order"}


# ══════════ 5. 迁移 0116：模型列 == 库列（真库反射） ══════════


async def test_migration_0116_user_columns(conn) -> None:
    """迁移 0116 的 app_user 四列在真库存在，且模型声明与库双向一致。"""
    from sqlalchemy import inspect

    from app.modules.iam.models import User

    def _read(sync_conn):
        insp = inspect(sync_conn)
        return {c["name"] for c in insp.get_columns("app_user")}

    got = await conn.run_sync(_read)
    declared = {c.key for c in User.__table__.columns}
    assert {"source", "external_id", "phone", "ldap_dn"} <= got
    assert got == declared, f"模型与库不一致：模型多 {sorted(declared - got)} / 库多 {sorted(got - declared)}"


async def test_migration_0116_provider_table(conn) -> None:
    """迁移 0116 的 auth_provider_config 表在真库存在，且模型列与库列双向一致。"""
    from sqlalchemy import inspect

    from app.modules.iam.models import AuthProviderConfig

    def _read(sync_conn):
        insp = inspect(sync_conn)
        return {c["name"] for c in insp.get_columns("auth_provider_config")}

    got = await conn.run_sync(_read)
    declared = {c.key for c in AuthProviderConfig.__table__.columns}
    assert got == declared, f"模型与库不一致：模型多 {sorted(declared - got)} / 库多 {sorted(got - declared)}"
