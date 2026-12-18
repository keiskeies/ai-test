"""缺陷第三方平台适配器注册表（缺口⑧，设计 §4.4 适配器模式）。

MS 参照（只读，勿抄 GPLv3 代码）：test-track/backend/.../service/issue/platform/ 下
AbstractIssuePlatform.java（抽象基类）+ IssueFactory.java（工厂）+ LocalPlatform.java（本地）
+ TapdPlatform.java + TapdRestUtils.java（Tapd 适配器）。MS 一期也只有 Tapd + Local，
Jira/AzureDevops/Zentao 是留位——与我们设计一致。

**本包形状**：抽象基类 IssuePlatformAdapter（接口 sync_issues/pull/push/transitions +
平台标识）+ REGISTRY（name → 适配器类）。一期实现 jira / tapd 两个适配器骨架
（HTTP 调用骨架 + 配置项 platform_url/token/project_key；真实同步逻辑先 stub，
接口形状完整），zentao / azure_devops 留注册位（空壳）。

**为什么适配器不发真 HTTP**：一期没有可连的真实第三方平台，同步逻辑 stub 成「返回空 /
抛 NotImplemented 之外不真发请求」；接口形状完整是为二期接真平台时不改调用方。
sync stub 不真发 HTTP 这条由 tests/test_gap8_defect_platform.py 钉住（monkeypatch
httpx 断言零调用）。
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any


class IssuePlatformAdapter(ABC):
    """第三方缺陷平台适配器抽象基类（接口对齐 MS IssuesPlatform）。

    四个接口动词（设计 §4.4）：
    - sync_issues：从平台拉取缺陷清单（增量/全量），落 defect 表的 platform/external_key。
    - pull：按 external_key 拉单条缺陷详情。
    - push：把本地缺陷推送到平台（建/更新外部单）。
    - transitions：拉平台的状态转移边（供 defect flow 映射）。

    一期全部是 stub：不发真 HTTP，返回空/NotImplemented 之外的确定值。
    """

    #: 平台标识（注册表 key，也是 defect.platform 列存的值）。
    name: str = ""

    def __init__(self, config: dict[str, Any] | None = None) -> None:
        """config = {platform_url, token, project_key}（来自 defect 平台配置）。"""
        self.config: dict[str, Any] = config or {}

    @abstractmethod
    async def sync_issues(self, since: str | None = None) -> list[dict[str, Any]]:
        """从平台拉缺陷清单；返回 [{external_key, title, status, ...}]。stub 返回 []。"""

    @abstractmethod
    async def pull(self, external_key: str) -> dict[str, Any] | None:
        """按 external_key 拉单条；不存在返回 None。"""

    @abstractmethod
    async def push(self, defect: dict[str, Any]) -> str:
        """推送本地缺陷到平台，返回平台 external_key。"""

    @abstractmethod
    async def transitions(self) -> list[dict[str, Any]]:
        """平台状态转移边 [{from, to}]。"""


# ── 注册表：name → 适配器类 ──────────────────────────────────────────────
# 一期实现 jira / tapd；zentao / azure_devops 留注册位（空壳，二期补）。
PLATFORM_REGISTRY: dict[str, type[IssuePlatformAdapter]] = {}


def register_platform(cls: type[IssuePlatformAdapter]) -> type[IssuePlatformAdapter]:
    """类装饰器：把适配器类登记进注册表（name 必须在类上声明）。"""
    if not cls.name:
        raise ValueError("适配器类必须声明 name")
    PLATFORM_REGISTRY[cls.name] = cls
    return cls


def get_adapter(name: str, config: dict[str, Any] | None = None) -> IssuePlatformAdapter:
    """按平台名取适配器实例；未注册的平台抛 KeyError（调用方转 404/422）。"""
    cls = PLATFORM_REGISTRY.get(name)
    if cls is None:
        raise KeyError(name)
    return cls(config)


def registered_platforms() -> list[str]:
    """已注册平台名（含留位空壳），供 defect_platform_list 展示。"""
    return sorted(PLATFORM_REGISTRY.keys())


# import 子模块以触发 @register_platform 登记（放文件尾避免循环 import）。
from app.modules.defect.platforms import azure_devops as _azure  # noqa: E402,F401
from app.modules.defect.platforms import jira as _jira  # noqa: E402,F401
from app.modules.defect.platforms import tapd as _tapd  # noqa: E402,F401
from app.modules.defect.platforms import zentao as _zentao  # noqa: E402,F401

