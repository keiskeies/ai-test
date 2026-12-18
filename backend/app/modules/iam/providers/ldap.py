"""LDAP 认证提供者（0116，缺口 G24，设计 §4.3）——一期 stub。

MS 参照（只读，勿抄 GPLv3 代码）：MS 的 LDAP 设置在 system-setting 的 LdapSetting.vue，
配置项是 url/manager_dn/manager_password/user_base/ object_id 等。一期只落配置形状，
authenticate() stub 返回 None，不发真 HTTP/LDAP 连接（测试钉住零调用）。
"""
from __future__ import annotations

from typing import Any

from app.modules.iam.auth_providers import AuthProviderAdapter, AuthResult, register_provider


@register_provider
class LdapAdapter(AuthProviderAdapter):
    """LDAP 认证提供者（一期 stub：零外呼）。

    config 形状（配置项对齐 MS LdapSetting.vue 的键名，值一期不消费）：
    - url：LDAP 服务地址（ldap:// 或 ldaps://）
    - manager_dn / manager_password：绑定管理员（敏感，服务层 Fernet 加密）
    - user_base：用户搜索 base DN
    - user_filter：用户过滤模板（如 (uid={0})）
    """

    name = "ldap"

    async def authenticate(self, account: str, password: str) -> AuthResult | None:
        """一期 stub：不发真 LDAP 连接，恒返回 None（未认证）。

        二期接真平台时在这里做 bind + search，成功返回 AuthResult。
        零外呼由 tests/test_w2_auth_providers.py 钉住。
        """
        return None

    async def validate_config(self) -> bool:
        """一期 stub：配置形状校验（不调外部服务）。url 存在即视为形状完整。"""
        return bool(self.config.get("url"))

    async def sync_users(self) -> list[dict[str, Any]]:
        """一期 stub：不从 LDAP 同步用户，恒返回 []。"""
        return []