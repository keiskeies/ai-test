"""用户组 schemas（0130，对齐 MS Group.java / UserGroup.java / GroupPermission）。

三类用户组：SYSTEM（scope_id 空，平台级权限位）/ WORKSPACE（scope_id=workspace_id，
仅可承载 `WORKSPACE_GROUP_PERMS`）/ PROJECT（scope_id=project_id，承载具体项目权限位）。
权限位是否合法在服务层按类型校验（422 invalid_input 带原因），不放宽成任意字符串。
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from app.modules.iam.schemas import GroupRefOut

GroupType = Literal["SYSTEM", "WORKSPACE", "PROJECT"]


class GroupRef(GroupRefOut):
    pass


class GroupOut(BaseModel):
    id: str
    name: str
    description: str | None = None
    type: str
    scope_id: str | None = None
    is_global: bool = False
    perms: list[str] = Field(default_factory=list)
    member_count: int = 0
    created_by: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class GroupListIn(BaseModel):
    group_type: str | None = Field(default=None, pattern="^(SYSTEM|WORKSPACE|PROJECT)$")
    scope_id: str | None = None
    q: str = Field(default="", max_length=100)


class GroupListOut(BaseModel):
    items: list[GroupOut] = Field(default_factory=list)


class GroupGetIn(BaseModel):
    group_id: str


class GroupCreateIn(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    type: GroupType
    scope_id: str | None = None
    description: str | None = Field(default=None, max_length=2000)
    perms: list[str] = Field(default_factory=list, max_length=200)
    is_global: bool = False


class GroupUpdateIn(BaseModel):
    group_id: str
    name: str | None = Field(default=None, min_length=1, max_length=128)
    description: str | None = Field(default=None, max_length=2000)
    perms: list[str] | None = Field(default=None, max_length=200)
    is_global: bool | None = None


class GroupDeleteIn(BaseModel):
    group_id: str


class GroupMemberListIn(BaseModel):
    group_id: str
    q: str = Field(default="", max_length=100)


class GroupMemberOut(BaseModel):
    id: str
    group_id: str
    user_id: str
    account: str | None = None
    name: str | None = None
    email: str | None = None
    phone: str | None = None
    source_id: str | None = None
    created_at: str | None = None


class GroupMemberSetIn(BaseModel):
    group_id: str
    # user_id 与 account 至少给一个；都给时以 user_id 为准。
    user_id: str | None = None
    account: str | None = Field(default=None, max_length=64)
    source_id: str | None = Field(default=None, max_length=36)


class GroupMemberRemoveIn(BaseModel):
    group_id: str
    user_id: str


class GroupPermCatalogIn(BaseModel):
    group_type: GroupType


class GroupPermItem(BaseModel):
    key: str
    label: str


class GroupPermCatalogOut(BaseModel):
    group_type: str
    perms: list[GroupPermItem] = Field(default_factory=list)


# ── 项目用户组（project_id 顶层字段：走 ensure_project_access，项目成员制授权）──
class ProjectGroupListIn(BaseModel):
    project_id: str
    q: str = Field(default="", max_length=100)


class ProjectGroupCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=128)
    description: str | None = Field(default=None, max_length=2000)
    perms: list[str] = Field(default_factory=list, max_length=200)


class ProjectGroupUpdateIn(BaseModel):
    project_id: str
    group_id: str
    name: str | None = Field(default=None, min_length=1, max_length=128)
    description: str | None = Field(default=None, max_length=2000)
    perms: list[str] | None = Field(default=None, max_length=200)


class ProjectGroupDeleteIn(BaseModel):
    project_id: str
    group_id: str


class ProjectGroupMemberListIn(BaseModel):
    project_id: str
    group_id: str
    q: str = Field(default="", max_length=100)


class ProjectGroupMemberSetIn(BaseModel):
    project_id: str
    group_id: str
    user_id: str


class ProjectGroupMemberRemoveIn(BaseModel):
    project_id: str
    group_id: str
    user_id: str


class ProjectMemberGroupsSetIn(BaseModel):
    project_id: str
    user_id: str
    group_ids: list[str] = Field(default_factory=list, max_length=100)


class ProjectMemberGroupsGetIn(BaseModel):
    project_id: str
    user_id: str


class ProjectMemberGroupsOut(BaseModel):
    project_id: str
    user_id: str
    group_ids: list[str] = Field(default_factory=list)
    groups: list[GroupRef] = Field(default_factory=list)
