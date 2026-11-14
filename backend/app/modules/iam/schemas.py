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
