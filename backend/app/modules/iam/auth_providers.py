"""IAM 认证提供者适配器注册表（缺口 G24，设计 §4.3）。

MS 参照（只读，勿抄 GPLv3 代码）：MS 的认证源在 system-setting 的 MxAuth.vue
（企业版 xpack），LDAP 设置独立页签。MS 一期也只有 LDAP + CAS，OIDC/OAuth2 是留位。

**本包形状**：抽象基类 AuthProviderAdapter（接口 authenticate/validate_config/sync_users +
平台标识）+ REGISTRY（name → 适配器类）。一期实现 ldap/cas/oidc/oauth2 四个适配器骨架
（authenticate() stub 返回 None，不发真 HTTP），接口形状完整是为二期接真平台时不改调用方。

**为什么适配器不发真 HTTP**：一期没有可连的真实 LDAP/SSO 服务器，authenticate() stub 成
「返回 None / 不发请求」；接口形状完整是为二期接真平台时不改调用方。
authenticate() stub 不真发 HTTP 这条由 tests/test_w2_auth_providers.py 钉住
（monkeypatch httpx 断言零调用）。
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any


@dataclass
class AuthResult:
    """认证成功时的结果（二期接真平台时填充）。"""

    external_id: str
    name: str
    email: str | None = None
    ldap_dn: str | None = None


class AuthProviderAdapter(ABC):
    """认证提供者适配器抽象基类（接口对齐 MS AuthProvider）。

    三个接口动词（设计 §4.3）：
    - authenticate：用账号+口令尝试认证，成功返回 AuthResult，失败返回 None。
    - validate_config：校验配置形状是否完整（不调外部服务）。
    - sync_users：从提供者同步用户清单（LDAP 场景），一期返回 []。

    一期全部是 stub：不发真 HTTP，authenticate 返回 None，validate_config 返回 True，
    sync_users 返回 []。
    """

    #: 提供者标识（注册表 key，也是 auth_provider_config.provider_type 列存的值）。
    name: str = ""

    def __init__(self, config: dict[str, Any] | None = None) -> None:
        """config = 提供者配置（来自 auth_provider_config.config，敏感键已 Fernet 加密）。"""
        self.config: dict[str, Any] = config or {}

    @abstractmethod
    async def authenticate(self, account: str, password: str) -> AuthResult | None:
        """用账号+口令尝试认证；成功返回 AuthResult，失败返回 None。stub 返回 None。"""

    @abstractmethod
    async def validate_config(self) -> bool:
        """校验配置形状是否完整（不调外部服务）。stub 返回 True。"""

    @abstractmethod
    async def sync_users(self) -> list[dict[str, Any]]:
        """从提供者同步用户清单；返回 [{external_id, name, email, ...}]。stub 返回 []。"""


# ── 注册表：name → 适配器类 ──────────────────────────────────────────────
# 一期实现 ldap/cas/oidc/oauth2 四个适配器骨架；二期接真平台时不改调用方。
AUTH_PROVIDER_REGISTRY: dict[str, type[AuthProviderAdapter]] = {}


def register_provider(cls: type[AuthProviderAdapter]) -> type[AuthProviderAdapter]:
    """类装饰器：把适配器类登记进注册表（name 必须在类上声明）。"""
    if not cls.name:
        raise ValueError("适配器类必须声明 name")
    AUTH_PROVIDER_REGISTRY[cls.name] = cls
    return cls


def get_provider(name: str, config: dict[str, Any] | None = None) -> AuthProviderAdapter:
    """按提供者名取适配器实例；未注册的抛 KeyError（调用方转 404/422）。"""
    cls = AUTH_PROVIDER_REGISTRY.get(name)
    if cls is None:
        raise KeyError(name)
    return cls(config)


def registered_providers() -> list[str]:
    """已注册提供者名（含留位空壳），供 auth_provider_list 展示。"""
    return sorted(AUTH_PROVIDER_REGISTRY.keys())


# import 子模块以触发 @register_provider 登记（放文件尾避免循环 import；
# 子模块 import 本文件的基类/装饰器时，本文件已执行到尾部、所需名字都已定义）。
from app.modules.iam.providers import cas as _cas  # noqa: E402,F401
from app.modules.iam.providers import ldap as _ldap  # noqa: E402,F401
from app.modules.iam.providers import oauth2 as _oauth2  # noqa: E402,F401
from app.modules.iam.providers import oidc as _oidc  # noqa: E402,F401