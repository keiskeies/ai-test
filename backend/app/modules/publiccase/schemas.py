"""跨项目公共用例库 schemas（D294）。"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.modules.publiccase.models import CASE_STATUS_DEFAULT


def iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


class CaseStep(BaseModel):
    """与 functional.schemas.CaseStep 同形；本模块不横向 import functional。"""

    desc: str = Field(default="", max_length=2000)
    expected: str = Field(default="", max_length=2000)


# ══════════ 库 ══════════
class LibraryListIn(BaseModel):
    """project_id 是「当前项目」视角：列表只回这个项目可见的库。"""

    project_id: str
    keyword: str | None = Field(default=None, max_length=200)
    current: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=200)


class LibraryOut(BaseModel):
    id: str
    project_id: str
    name: str
    description: str | None = None
    visibility: str = "public"
    item_count: int = 0
    created_by: str | None = None
    created_by_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None
    # 前端据此画写/授权按钮：只有库所属项目成员为真（public 也只是可读）。
    can_write: bool = False
    can_grant: bool = False


class LibraryDetailOut(LibraryOut):
    granted_project_ids: list[str] = []


class LibraryCreateIn(BaseModel):
    project_id: str  # 归属项目
    name: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=1000)
    visibility: Literal["public", "restricted"] = "public"


class LibraryUpdateIn(BaseModel):
    project_id: str
    library_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=1000)
    description_set: bool = False
    visibility: Literal["public", "restricted"] | None = None


class LibraryGetIn(BaseModel):
    project_id: str
    library_id: str


class LibraryDeleteIn(BaseModel):
    project_id: str
    library_id: str


class GrantIn(BaseModel):
    """全量替换授权名单：project_ids=[] 表示清空（restricted 库变成无人可读）。"""

    project_id: str
    library_id: str
    project_ids: list[str] = Field(default_factory=list, max_length=200)


class GrantOut(BaseModel):
    ok: bool = True
    library_id: str
    granted_project_ids: list[str] = []


# ══════════ 条目 ══════════
class ItemListIn(BaseModel):
    project_id: str
    library_id: str
    current: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=200)


class ItemAddIn(BaseModel):
    project_id: str  # 源项目 = 库归属项目
    library_id: str
    case_id: str


class ItemOut(BaseModel):
    id: str
    library_id: str
    case_name: str
    priority: str
    description: str | None = None
    precondition: str | None = None
    steps: list[CaseStep] = []
    remark: str | None = None
    case_status: str = CASE_STATUS_DEFAULT
    tags: list[str] = []
    source_project_id: str
    source_case_id: str
    added_by: str | None = None
    added_by_name: str | None = None
    created_at: str | None = None


class ItemCopyIn(BaseModel):
    """复制条目到当前项目（project_id = 目标项目）。"""

    project_id: str
    item_id: str


class ItemCopyOut(BaseModel):
    ok: bool = True
    case_id: str
    num: int
    name: str
