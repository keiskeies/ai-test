"""Jira 缺陷平台适配器（缺口⑧一期骨架）。

MS 参照：MS 一期没有 Jira 适配器（只 Tapd + Local），Jira 是留位。我们按设计 §4.4
把 Jira 列为一期实现，但真实同步逻辑 stub——一期没有可连的真实 Jira 实例，
接口形状完整即可，二期接真平台时不改调用方。

**不抄 MS 代码**（GPLv3）：本文件是本仓自写的适配器骨架，只对齐接口形状。
"""
from __future__ import annotations

from typing import Any

from app.modules.defect.platforms import IssuePlatformAdapter, register_platform


@register_platform
class JiraAdapter(IssuePlatformAdapter):
    """Jira 适配器骨架。config = {platform_url, token, project_key}。

    一期 stub：sync_issues 返回 []，pull 返回 None，push 抛 NotImplemented，
    transitions 返回 []。**不真发 HTTP**（tests/test_gap8 钉住）。
    """

    name = "jira"

    async def sync_issues(self, since: str | None = None) -> list[dict[str, Any]]:
        """一期 stub：不真发 HTTP，返回空清单。二期接 Jira REST /rest/api/3/search。"""
        return []

    async def pull(self, external_key: str) -> dict[str, Any] | None:
        """一期 stub：不真发 HTTP，返回 None（未同步过）。"""
        return None

    async def push(self, defect: dict[str, Any]) -> str:
        """一期 stub：推送未实现（无真实 Jira 可推）。"""
        raise NotImplementedError("Jira push 一期未实现（无真实平台可推）")

    async def transitions(self) -> list[dict[str, Any]]:
        """一期 stub：返回空转移边。"""
        return []

