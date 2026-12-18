"""ZenTao 缺陷平台适配器（缺口⑧留位空壳，二期补）。

MS 参照：MS 一期没有 ZenTao 适配器（只 Tapd + Local），ZenTao 是留位。
本文件只占注册位：接口形状完整（四动词），实现全部是「未实现」的确定值。
二期接真实 ZenTao REST 时替换实现，调用方一行不改。
"""
from __future__ import annotations

from typing import Any

from app.modules.defect.platforms import IssuePlatformAdapter, register_platform


@register_platform
class ZentaoAdapter(IssuePlatformAdapter):
    """ZenTao 留位空壳。config = {platform_url, token, project_key}。"""

    name = "zentao"

    async def sync_issues(self, since: str | None = None) -> list[dict[str, Any]]:
        """留位：二期接 ZenTao REST 前恒空。"""
        return []

    async def pull(self, external_key: str) -> dict[str, Any] | None:
        """留位：二期实现。"""
        return None

    async def push(self, defect: dict[str, Any]) -> str:
        """留位：二期实现。"""
        raise NotImplementedError("ZenTao 适配器为留位空壳（二期实现）")

    async def transitions(self) -> list[dict[str, Any]]:
        """留位：二期实现。"""
        return []

