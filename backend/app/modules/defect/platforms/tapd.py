"""Tapd 缺陷平台适配器（缺口⑧一期骨架）。

MS 参照（只读，勿抄 GPLv3 代码）：test-track/backend/.../service/issue/platform/
TapdPlatform.java + TapdRestUtils.java——MS 一期唯一真实现的第三方平台。
本文件是**本仓自写**的适配器骨架，只对齐接口形状（sync/pull/push/transitions +
配置项 platform_url/token/project_key），不抄 MS 的 REST 细节。

一期 stub：不真发 HTTP，接口形状完整。二期接真实 Tapd OpenAPI 时不改调用方。
"""
from __future__ import annotations

from typing import Any

from app.modules.defect.platforms import IssuePlatformAdapter, register_platform


@register_platform
class TapdAdapter(IssuePlatformAdapter):
    """Tapd 适配器骨架。config = {platform_url, token, project_key}。

    一期 stub：sync_issues 返回 []，pull 返回 None，push 抛 NotImplemented，
    transitions 返回 []。**不真发 HTTP**（tests/test_gap8 钉住）。
    """

    name = "tapd"

    async def sync_issues(self, since: str | None = None) -> list[dict[str, Any]]:
        """一期 stub：不真发 HTTP，返回空清单。二期接 Tapd OpenAPI story/list。"""
        return []

    async def pull(self, external_key: str) -> dict[str, Any] | None:
        """一期 stub：不真发 HTTP，返回 None（未同步过）。"""
        return None

    async def push(self, defect: dict[str, Any]) -> str:
        """一期 stub：推送未实现（无真实 Tapd 可推）。"""
        raise NotImplementedError("Tapd push 一期未实现（无真实平台可推）")

    async def transitions(self) -> list[dict[str, Any]]:
        """一期 stub：返回空转移边。"""
        return []

