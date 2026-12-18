"""CAS 认证提供者（0116，缺口 G24，设计 §4.3）——一期 stub。

MS 参照（只读）：MS 的 SSO 里 CAS 是社区版能配的一种。CAS 协议是「重定向到 CAS 服务
登录 → 带 ticket 回来 → 服务端验 ticket」，不是一问一答的口令认证。一期只落配置形状，
authenticate() stub 返回 None（CAS 没有「用账号+口令直接换结果」的同步路径，
真正的登录是浏览器重定向流，二期接）。
"""
from __future__ import annotations

from typing import Any

from app.modules.iam.auth_providers import AuthProviderAdapter, AuthResult, register_provider


@register_provider
class CasAdapter(AuthProviderAdapter):
    """CAS 认证提供者（一期 stub：零外呼）。

    config 形状：
    - server_url：CAS 服务地址（如 https://cas.example.com/cas）
    - service_url：本系统回调地址（CAS validate 时带回）
    """

    name = "cas"

    async def authenticate(self, account: str, password: str) -> AuthResult | None:
        """一期 stub：CAS 是重定向流，没有同步口令认证路径，恒返回 None。

        二期接真平台时走 ticket 校验（/p3/serviceValidate），不是这里的一问一答。
        """
        return None

    async def validate_config(self) -> bool:
        """一期 stub：server_url 存在即视为形状完整。"""
        return bool(self.config.get("server_url"))

    async def sync_users(self) -> list[dict[str, Any]]:
        """一期 stub：CAS 不提供用户清单同步，恒返回 []。"""
        return []