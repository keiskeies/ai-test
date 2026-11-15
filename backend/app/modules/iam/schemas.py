"""IAM schemas。"""
from __future__ import annotations

from pydantic import BaseModel, Field


class LoginIn(BaseModel):
    account: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


class UserOut(BaseModel):
    id: str
    account: str
    name: str
    email: str | None = None
    is_system_admin: bool = False
    status: str = "active"

    model_config = {"from_attributes": True}


class LoginOut(BaseModel):
    token: str
    user: UserOut


class UserCreateIn(BaseModel):
    account: str = Field(min_length=2, max_length=64, pattern="^[a-zA-Z0-9_.-]+$")
    name: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=8, max_length=128)
    email: str | None = None
    is_system_admin: bool = False


class UserListIn(BaseModel):
    cursor: str | None = None
    size: int = Field(default=50, ge=1, le=200)


class UserStatusIn(BaseModel):
    user_id: str
    status: str = Field(pattern="^(active|disabled)$")


class UserUpdateIn(BaseModel):
    user_id: str
    name: str | None = Field(default=None, min_length=1, max_length=128)
    email: str | None = None
    password: str | None = Field(default=None, min_length=8, max_length=128)


class PasswordChangeIn(BaseModel):
    old_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)


class RoleTemplateListIn(BaseModel):
    pass


class RoleTemplateOut(BaseModel):
    code: str
    name: str
    perms: list[str] = []


class ProjectIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=1000)


class ProjectUpdateIn(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=1000)


class ProjectOut(BaseModel):
    id: str
    name: str
    description: str | None = None
    status: str = "normal"
    my_role: str | None = None
    # 服务端权威权限模式串（§10.1 按钮级渲染）：角色模板可编辑，
    # 前端只按内置角色表猜会让自定义角色既看不见也说不清为什么看不见。
    my_perms: list[str] = []


class MemberIn(BaseModel):
    role_code: str = Field(min_length=1, max_length=32)


class MemberOut(BaseModel):
    id: str
    project_id: str
    user_id: str
    role_code: str
    account: str | None = None
    name: str | None = None


class RoleOut(BaseModel):
    code: str
    name: str
    builtin: bool = True
    perms: list[str] = []

    model_config = {"from_attributes": True}

class MemberCandidateIn(BaseModel):
    """项目内「按账号/姓名找人」：把 UUID 的查找权限降到项目范围（见 project_services）。"""

    project_id: str
    q: str = Field(default="", max_length=64)
    size: int = Field(default=20, ge=1, le=50)


class MemberCandidateOut(BaseModel):
    id: str
    account: str
    name: str
    is_member: bool = False
