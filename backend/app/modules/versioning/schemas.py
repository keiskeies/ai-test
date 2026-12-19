"""项目版本 schemas（D295）。"""
from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, Field, field_validator

from app.modules.versioning.models import VERSION_STATUSES


class VersionCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=200)
    status: str = "open"
    latest: bool = False
    publish_time: datetime | None = None
    start_time: datetime | None = None
    end_time: datetime | None = None

    @field_validator("status")
    @classmethod
    def _s(cls, v: str) -> str:
        if v not in VERSION_STATUSES:
            raise ValueError("版本状态必须是 open/closed")
        return v


class VersionUpdateIn(BaseModel):
    project_id: str
    version_id: str
    name: str | None = Field(default=None, min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=200)
    description_set: bool = False
    status: str | None = None
    latest: bool | None = None
    publish_time: datetime | None = None
    publish_time_set: bool = False
    start_time: datetime | None = None
    start_time_set: bool = False
    end_time: datetime | None = None
    end_time_set: bool = False

    @field_validator("status")
    @classmethod
    def _s(cls, v: str | None) -> str | None:
        if v is not None and v not in VERSION_STATUSES:
            raise ValueError("版本状态必须是 open/closed")
        return v


VERSION_SORT_FIELDS: tuple[str, ...] = (
    "name", "status", "publish_time", "start_time", "end_time", "created_at", "create_user")


class VersionListIn(BaseModel):
    project_id: str
    keyword: str | None = Field(default=None, max_length=100)
    include_closed: bool = True
    # 0132（MS MxProjectVersion 列筛选/排序）：状态筛选 + 创建人筛选 + 排序列/方向。
    status: str | None = Field(default=None, pattern="^(open|closed)$")
    create_user: str | None = Field(default=None, max_length=36)
    order_by: str = Field(default="created_at", pattern="^(" + "|".join(VERSION_SORT_FIELDS) + ")$")
    order_dir: str = Field(default="desc", pattern="^(asc|desc)$")
    current: int = Field(default=1, ge=1)
    size: int = Field(default=50, ge=1, le=200)


class VersionOut(BaseModel):
    id: str
    project_id: str
    name: str
    description: str | None = None
    status: str
    latest: bool = False
    publish_time: str | None = None
    start_time: str | None = None
    end_time: str | None = None
    create_user: str | None = None
    create_user_name: str | None = None
    usage_count: int = 0
    created_at: str | None = None
    updated_at: str | None = None


class VersionGetIn(BaseModel):
    project_id: str
    version_id: str


class VersionDeleteIn(BaseModel):
    project_id: str
    version_id: str


class VersionDeleteCheckOut(BaseModel):
    """删除前预检（MS MxProjectVersion checkForDelete）：把会拦删除的两条原因先摊开。"""
    version_id: str
    can_delete: bool = True
    latest: bool = False
    in_use: bool = False
    blockers: list[str] = Field(default_factory=list)
    usage: VersionUsageOut | None = None


class VersionUsageOut(BaseModel):
    version_id: str
    functional_case: int = 0
    scenario: int = 0
    api_definition: int = 0
    api_case: int = 0
    perf_case: int = 0
    total: int = 0


class VersionAssetOut(BaseModel):
    """版本视图里的一类资产。`count` 含回收站（与删除拦截同一口径），
    `live_count` 只算在库行——回收站里的资产不该被算成「这个版本的内容」。"""

    key: str
    label: str
    count: int = 0
    live_count: int = 0
    # 前端跳转路径（该资产的列表页）；没有独立列表页的（接口用例挂在定义详情里）给 None
    route: str | None = None


class VersionOverviewOut(BaseModel):
    version: VersionOut
    assets: list[VersionAssetOut] = Field(default_factory=list)
    total: int = 0
    live_total: int = 0


class VersionEnableIn(BaseModel):
    project_id: str
    enabled: bool


class VersionEnableOut(BaseModel):
    project_id: str
    enabled: bool


class VersionOptionsIn(BaseModel):
    project_id: str


class VersionOptionOut(BaseModel):
    id: str
    name: str
    latest: bool = False
