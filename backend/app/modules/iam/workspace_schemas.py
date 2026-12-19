"""工作空间层 schemas（计划 6.1 / G1，方案 B）。

口径（与 org_schemas 同族）：工作空间是「可见 / 可切换 / 可配额」的治理分组层，
**不是**行级租户边界——本模块不改任何既有项目读路径谓词，项目数据可见性仍由
project_member 决定。
"""
from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.modules.iam.schemas import GroupRefOut

# 逐字等于 iam.models.WORKSPACE_ROLES（测试钉死两边一致）。
WorkspaceRole = Literal["WORKSPACE_ADMIN", "WORKSPACE_MEMBER"]


class WorkspaceIn(BaseModel):
    # 工作空间必须有主（workspace.org_id 非空，见 models.Workspace docstring）；
    # 新建口仅系统管理员（与 org_create 同口径）。
    org_id: str
    name: str = Field(min_length=1, max_length=200)
    # 0138：描述（对齐 MS SystemWorkspace 的名称+描述；可空 = 未填写）。
    description: str | None = Field(default=None, max_length=1000)


class WorkspaceListIn(BaseModel):
    q: str = Field(default="", max_length=100)
    org_id: str | None = None


class WorkspaceOut(BaseModel):
    id: str
    org_id: str
    org_name: str | None = None
    name: str
    # 0138：描述（存量行无存值 → null，UI 画 —）。
    description: str | None = None
    member_count: int = 0
    project_count: int = 0
    # 系统管理员 = SYSTEM_ADMIN；空间管理员/成员 = WORKSPACE_ADMIN/WORKSPACE_MEMBER；
    # 非成员在列表里根本不出现。
    my_role: str | None = None
    created_at: datetime | None = None


class WorkspaceGetIn(BaseModel):
    workspace_id: str


class WorkspaceUpdateIn(BaseModel):
    # 0138：name 变为可选（None = 不改名，保留原校验长度）；description None = 不改、空串 = 清除。
    workspace_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=1000)


class WorkspaceDeleteIn(BaseModel):
    workspace_id: str


class WorkspaceMemberListIn(BaseModel):
    workspace_id: str


class WorkspaceMemberOut(BaseModel):
    id: str
    workspace_id: str
    user_id: str
    role_code: str
    account: str | None = None
    name: str | None = None
    # 0130：对齐 MS 成员弹窗列（邮箱/手机号/用户组标签）。
    email: str | None = None
    phone: str | None = None
    group_ids: list[str] = Field(default_factory=list)
    groups: list[GroupRefOut] = Field(default_factory=list)
    # 6.2 软告警通道：成员数超限但未开硬拦截时给一句可读提示（不阻断）；None = 无告警。
    quota_warning: str | None = None


class WorkspaceMemberSetIn(BaseModel):
    # 与 org_member_set 同口径：按账号定位用户，服务端查 app_user。
    workspace_id: str
    account: str = Field(min_length=1, max_length=64)
    role_code: WorkspaceRole
    # 0130：本工作空间内 WORKSPACE 用户组归属；None = 不改，[] = 清空本空间的组归属。
    group_ids: list[str] | None = Field(default=None, max_length=100)
    # 配额口径（6.2）：仅新增成员时计成员数配额；改角色不计数。
    # （不是 R157 的「当前项目作用域」入参——本模块没有项目作用域。）


class WorkspaceMemberBatchSetIn(BaseModel):
    workspace_id: str
    accounts: list[str] = Field(min_length=1, max_length=200)
    role_code: WorkspaceRole
    group_ids: list[str] | None = Field(default=None, max_length=100)


class WorkspaceMemberBatchRemoveIn(BaseModel):
    workspace_id: str
    user_ids: list[str] = Field(min_length=1, max_length=200)


class WorkspaceMemberAddToProjectIn(BaseModel):
    """0138：把本空间成员批量加入某项目（target_project_id 必须在空间内；无顶层 project_id）。"""

    workspace_id: str
    target_project_id: str
    user_ids: list[str] = Field(min_length=1, max_length=200)
    # 项目角色（内置或该项目自定义角色，服务端校验）；缺省 MEMBER。
    role_code: str = Field(default="MEMBER", min_length=1, max_length=32)


class WorkspaceProjectMemberAddItem(BaseModel):
    user_id: str
    account: str | None = None
    # added / already_member / failed
    status: str
    reason: str | None = None


class WorkspaceProjectMemberAddOut(BaseModel):
    target_project_id: str
    added: int = 0
    skipped: int = 0
    failed: int = 0
    items: list[WorkspaceProjectMemberAddItem] = Field(default_factory=list)


class WorkspaceMemberBatchFailure(BaseModel):
    account: str | None = None
    user_id: str | None = None
    reason: str


class WorkspaceMemberRemoveIn(BaseModel):
    workspace_id: str
    user_id: str


class WorkspaceProjectListIn(BaseModel):
    workspace_id: str


class WorkspaceProjectOut(BaseModel):
    id: str
    name: str
    description: str | None = None
    status: str = "normal"
    # 6.2 软告警通道：仅 assign 回显时有意义（项目数软超限提示）；列表里恒为 None。
    quota_warning: str | None = None
    # 0138：当前调用者是否能在该项目上管理成员（project:member:manage）。
    # 成员抽屉「批量加入项目」的项目候选按它过滤——不给按下去必然 403 的假门。
    can_manage_members: bool = False


class WorkspaceProjectAssignIn(BaseModel):
    workspace_id: str
    # 故意不叫 project_id：这不是「当前项目作用域」入参（R157 的口径），
    # 而是「要被归档进本空间」的目标项目；授权来自空间角色，不是项目成员制。
    target_project_id: str


class WorkspaceMineIn(BaseModel):
    pass


class WorkspaceMineOut(BaseModel):
    workspace_id: str
    name: str
    org_id: str
    org_name: str | None = None
    role_code: str
