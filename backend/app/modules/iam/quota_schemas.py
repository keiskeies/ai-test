"""工作空间 / 项目配额 schemas（计划 6.2 / G1，D9 先软后硬；0130 对齐 MS Quota.java）。

`quota.check()` 的唯一入口是 `quota_services.check_quota`（同形注册表服务
`workspace_quota_check`，跨模块走 REGISTRY 不 import——与 defect 调 org_cap_check 同口径）。
0130 起词表对齐 MS：模块开关为 workstation/track/api/ui/performance/report；配额字段补齐
max_threads/duration/vum_total/vum_used/use_default/资源池绑定；新增项目配额与项目默认配额。
"""
from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class WorkspaceQuotaGetIn(BaseModel):
    workspace_id: str


class WorkspaceQuotaOut(BaseModel):
    workspace_id: str
    # 生效值 = 平台默认被本空间偏离值覆盖后的结果；None = 不限。
    limits: dict[str, int | None] = Field(default_factory=dict)
    # 平台默认（limits 同形状；界面「恢复默认」与依据说明用）。
    defaults: dict[str, int | None] = Field(default_factory=dict)
    # 各计数格的当前用量。
    usage: dict[str, int] = Field(default_factory=dict)
    # 模块开关的生效值（词表 = QUOTA_MODULES；缺省全开，只有显式 False 落库）。
    enabled_modules: dict[str, bool] = Field(default_factory=dict)
    # True = 超限硬拦截；False = 只在响应里带告警、不阻断（D9 默认）。
    hard_enforce: bool = False
    # 当前已超限的键（界面红字提示；软模式下也只有这里说话）。
    exceeded: list[str] = Field(default_factory=list)
    updated_by: str | None = None
    # 0130 扩展字段（对齐 MS：并发/时长/VUM/资源池绑定/是否使用默认）。
    max_threads: int | None = None
    duration: int | None = None
    vum_total: float | None = None
    vum_used: float | None = None
    use_default: bool = False
    resource_pool: list[str] = Field(default_factory=list)
    # 平台默认的扩展值（max_threads/duration/vum_total/resource_pool），供界面展示依据。
    defaults_extra: dict[str, Any] = Field(default_factory=dict)


class WorkspaceQuotaUpdateIn(BaseModel):
    workspace_id: str
    # 只提交要改的格子；值 null = 该格回到不限/默认。
    limits: dict[str, int | None] | None = None
    enabled_modules: dict[str, bool] | None = None
    hard_enforce: bool | None = None
    max_threads: int | None = None
    duration: int | None = None
    vum_total: float | None = None
    vum_used: float | None = None
    use_default: bool | None = None
    resource_pool: list[str] | None = None


class WorkspaceQuotaResetIn(BaseModel):
    workspace_id: str


class WorkspaceQuotaDeleteIn(BaseModel):
    workspace_id: str


class QuotaDefaultGetIn(BaseModel):
    pass


class QuotaDefaultOut(BaseModel):
    limits: dict[str, int | None] = Field(default_factory=dict)
    enabled_modules: dict[str, bool] = Field(default_factory=dict)
    max_threads: int | None = None
    duration: int | None = None
    vum_total: float | None = None
    resource_pool: list[str] = Field(default_factory=list)


class QuotaDefaultUpdateIn(BaseModel):
    limits: dict[str, int | None] | None = None
    enabled_modules: dict[str, bool] | None = None
    max_threads: int | None = None
    duration: int | None = None
    vum_total: float | None = None
    resource_pool: list[str] | None = None


class WorkspaceQuotaListIn(BaseModel):
    q: str = Field(default="", max_length=100)


class WorkspaceQuotaRowOut(BaseModel):
    workspace_id: str
    workspace_name: str
    org_name: str | None = None
    member_count: int = 0
    project_count: int = 0
    hard_enforce: bool = False
    # SYSTEM_ADMIN / WORKSPACE_ADMIN / WORKSPACE_MEMBER——前端按它决定编辑入口画不画
    # （给普通成员挂一颗必 403 的编辑钮就是假门）。
    my_role: str | None = None
    # 本空间的偏离值（不是生效值；列表页只给概览，编辑抽屉里给生效值）。
    limits: dict[str, int | None] = Field(default_factory=dict)
    max_threads: int | None = None
    duration: int | None = None
    vum_total: float | None = None
    vum_used: float | None = None
    use_default: bool = False
    resource_pool: list[str] = Field(default_factory=list)


class QuotaCheckIn(BaseModel):
    """跨模块内部口：计数配额核验（kind ∈ QUOTA_KEYS）。

    workspace_id 与 target_project_id 二选一：模块服务的插入点手里通常只有
    project_id，这里故意不叫 project_id——它不是 R157 的「当前项目作用域」入参
    （本口不授予任何项目数据权限），只是「这笔新增落在哪个项目」的定位键。
    """

    workspace_id: str | None = None
    target_project_id: str | None = None
    kind: str = Field(min_length=1, max_length=32)
    adding: int = Field(default=1, ge=1)
    # 模块开关核验键（∈ QUOTA_MODULES）：模块服务的插入点顺手把「这次新增属于哪个
    # 模块」带进来；不传 = 只核计数格。停用模块在硬模式下 409 module_disabled。
    module: str | None = Field(default=None, max_length=32)


class QuotaCheckOut(BaseModel):
    ok: bool = True
    # 软模式超限时的可读告警（硬模式直接 409 quota_exceeded，不会走到这里）。
    warning: str | None = None
    exceeded: bool = False
    usage: int | None = None
    limit: int | None = None
    hard_enforce: bool = False


# ══════════ 项目配额（0130，对齐 MS MxProjectQuota）══════════
# 全部用 target_project_id 而非 project_id：授权来自「系统管理员或该项目所属空间管理员」
# （不是项目成员制），与 workspace_project_assign 同口径，避免误接成 R157 项目作用域口。
class ProjectQuotaGetIn(BaseModel):
    target_project_id: str


class ProjectQuotaOut(BaseModel):
    project_id: str
    project_name: str | None = None
    workspace_id: str | None = None
    # 是否存在项目配额行；False = 从未配置过（不受项目级配额约束，只受空间配额约束）。
    configured: bool = False
    use_default: bool = True
    limits: dict[str, int | None] = Field(default_factory=dict)
    enabled_modules: dict[str, bool] = Field(default_factory=dict)
    max_threads: int | None = None
    duration: int | None = None
    vum_total: float | None = None
    vum_used: float | None = None
    resource_pool: list[str] = Field(default_factory=list)
    hard_enforce: bool = False
    # 该工作空间的项目默认配额（无论本项目是否 configured 都给，供界面「使用默认」预览）。
    defaults: dict[str, Any] = Field(default_factory=dict)
    usage: dict[str, int] = Field(default_factory=dict)
    exceeded: list[str] = Field(default_factory=list)
    updated_by: str | None = None
    updated_at: str | None = None


class ProjectQuotaUpdateIn(BaseModel):
    target_project_id: str
    limits: dict[str, int | None] | None = None
    enabled_modules: dict[str, bool] | None = None
    max_threads: int | None = None
    duration: int | None = None
    vum_total: float | None = None
    vum_used: float | None = None
    use_default: bool | None = None
    resource_pool: list[str] | None = None


class ProjectQuotaResetIn(BaseModel):
    target_project_id: str


class ProjectQuotaDeleteIn(BaseModel):
    target_project_id: str


class ProjectQuotaListIn(BaseModel):
    workspace_id: str | None = None
    q: str = Field(default="", max_length=100)
    only_configured: bool = False


class ProjectQuotaRowOut(BaseModel):
    project_id: str
    project_name: str
    workspace_id: str | None = None
    workspace_name: str | None = None
    configured: bool = False
    use_default: bool = True
    limits: dict[str, int | None] = Field(default_factory=dict)
    enabled_modules: dict[str, bool] = Field(default_factory=dict)
    max_threads: int | None = None
    duration: int | None = None
    vum_total: float | None = None
    vum_used: float | None = None
    resource_pool: list[str] = Field(default_factory=list)
    hard_enforce: bool = False
    usage: dict[str, int] = Field(default_factory=dict)
    exceeded: list[str] = Field(default_factory=list)
    updated_by: str | None = None


class ProjectQuotaListOut(BaseModel):
    items: list[ProjectQuotaRowOut] = Field(default_factory=list)


class ProjectQuotaDefaultGetIn(BaseModel):
    workspace_id: str


class ProjectQuotaDefaultOut(BaseModel):
    workspace_id: str
    limits: dict[str, int | None] = Field(default_factory=dict)
    enabled_modules: dict[str, bool] = Field(default_factory=dict)
    max_threads: int | None = None
    duration: int | None = None
    vum_total: float | None = None
    resource_pool: list[str] = Field(default_factory=list)
    updated_by: str | None = None
    updated_at: str | None = None


class ProjectQuotaDefaultUpdateIn(BaseModel):
    workspace_id: str
    limits: dict[str, int | None] | None = None
    enabled_modules: dict[str, bool] | None = None
    max_threads: int | None = None
    duration: int | None = None
    vum_total: float | None = None
    resource_pool: list[str] | None = None
