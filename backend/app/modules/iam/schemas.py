"""IAM schemas。"""
from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field


class LoginIn(BaseModel):
    account: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


class UserOut(BaseModel):
    id: str
    account: str
    name: str
    email: str | None = None
    # 0130：手机号（设计 §3.4 P1 的 users.phone 一直有列，出参此前没吐）。
    phone: str | None = None
    is_system_admin: bool = False
    status: str = "active"
    # D691（缺口 S5）：用户来源（0116 认证源四列之一）。词表 local/ldap/cas/oidc/oauth2
    # = 认证提供者注册表键 + local。模型默认 local，存量行已回填，这里直读 ORM 行即带出。
    source: str = "local"
    # D171：模型经 TimestampMixin（core/db.py:57）一直带着 created_at，出参此前没吐。
    # 本文件用 model_validate 直读 ORM 行，所以这里声明 datetime（读回即 tz-aware UTC，
    # JSON 层序列化成带偏移的 ISO）——与他模块 `str | None` + 构造点 iso() 同口径。
    created_at: datetime | None = None

    # D1440：用户列表「用户组」列（对齐 MS 用户表 用户组 列）——列表接口批量注入归属；
    # 其它出口（登录 / auth/me / 创建等）走默认空数组，不额外查库。
    groups: list[GroupRefOut] = Field(default_factory=list)

    model_config = {"from_attributes": True}


class LoginOut(BaseModel):
    # token 字段是历史契约（全端在读），只增不改名。
    token: str
    user: UserOut


class RefreshOut(BaseModel):
    """/auth/refresh 响应：只回新 access；新 refresh 走 Set-Cookie，不进 JSON body
    （body 里出现 refresh 等于把它递给任何能读响应的脚本，Cookie 的 HttpOnly 就白设了）。"""

    token: str


class UserCreateIn(BaseModel):
    account: str = Field(min_length=2, max_length=64, pattern="^[a-zA-Z0-9_.-]+$")
    name: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=8, max_length=128)
    email: str | None = None
    # 0130：手机号（P1 用户管理字段补齐；可空）。
    phone: str | None = Field(default=None, max_length=32)
    is_system_admin: bool = False


class UserListIn(BaseModel):
    # D244：高级搜索条件（JSON 串，形状同 shared/filters.py）；空串 = 没筛选。
    filter: str | None = None
    cursor: str | None = None
    size: int = Field(default=50, ge=1, le=200)


class UserStatusIn(BaseModel):
    user_id: str
    status: str = Field(pattern="^(active|disabled)$")


class UserUpdateIn(BaseModel):
    user_id: str
    name: str | None = Field(default=None, min_length=1, max_length=128)
    email: str | None = None
    # 0130：phone=None 保持原值；phone="" 清除；非空写入（与 email 的既有口径一致）。
    phone: str | None = Field(default=None, max_length=32)
    password: str | None = Field(default=None, min_length=8, max_length=128)


class PasswordChangeIn(BaseModel):
    old_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)


# ── 0130 用户删除 / 用户组分配 ───────────────────────────────────────────────
class UserDeleteIn(BaseModel):
    user_id: str


class UserGroupsIn(BaseModel):
    user_id: str


class UserGroupsSetIn(BaseModel):
    user_id: str
    group_ids: list[str] = Field(default_factory=list, max_length=100)


class UserGroupsOut(BaseModel):
    user_id: str
    group_ids: list[str] = Field(default_factory=list)
    items: list[GroupRefOut] = Field(default_factory=list)


class UserGroupsBatchAddIn(BaseModel):
    user_ids: list[str] = Field(min_length=1, max_length=200)
    group_ids: list[str] = Field(min_length=1, max_length=100)


class UserGroupsBatchFailure(BaseModel):
    user_id: str
    group_id: str
    reason: str


class UserGroupsBatchOut(BaseModel):
    added: int = 0
    skipped: int = 0
    failures: list[UserGroupsBatchFailure] = Field(default_factory=list)


class RoleTemplateListIn(BaseModel):
    pass


class RoleTemplateOut(BaseModel):
    code: str
    name: str
    perms: list[str] = []


# —— D37 §11.4.21 自定义角色（服务面见 role_services） ——
class CustomRoleOut(BaseModel):
    code: str
    project_id: str
    name: str
    perms: list[str] = []
    template_code: str


class CustomRoleListIn(BaseModel):
    project_id: str
    cursor: str | None = None
    size: int = Field(default=50, ge=1, le=200)


class RoleCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=128)
    template_code: str = Field(min_length=1, max_length=32)
    # 省略 = 模板位原样快照；传了 = 权限树裁剪后的完整位集（任意裁剪 + 任意勾选，D37 假设 4）
    perms: list[str] | None = None
    code: str | None = Field(default=None, max_length=64)


class RoleUpdateIn(BaseModel):
    project_id: str
    code: str
    name: str | None = Field(default=None, min_length=1, max_length=128)
    perms: list[str] | None = None


class RoleDeleteIn(BaseModel):
    project_id: str
    code: str


class RolePermTreeIn(BaseModel):
    project_id: str


class PermTreeNode(BaseModel):
    key: str
    title: str
    children: list[PermTreeNode] = []


class RolePermTreeOut(BaseModel):
    nodes: list[PermTreeNode] = []
    templates: list[RoleTemplateOut] = []


# 自引用模型（children: list[PermTreeNode]）必须显式 rebuild，否则 pydantic v2 留前向引用未解析。
PermTreeNode.model_rebuild()


# —— D40 §11.4.22 用户批量导入（服务面见 user_services；解析在 user_importers） ——
# 口径：复用 1E T4 的「冲突逐条跳过 + 报告」形状。行级问题不收 422——
# 「第几行为什么被跳过」必须是能对上粘贴原文的人话，所以约束放宽到这里、
# 逐条规则在 commit 里做（UserImportCommitIn 只管信封级：条数与初始密码强度）。
class UserImportPreviewIn(BaseModel):
    text: str = Field(default="", max_length=2_000_000)


class UserImportPreviewItem(BaseModel):
    line: int  # 粘贴原文的物理行号：回执与错误报告逐行可追溯的锚
    account: str
    name: str
    email: str | None = None
    exists: bool  # 库里已有同账号 = 冲突


class UserImportPreviewOut(BaseModel):
    new_count: int
    conflict_count: int
    items: list[UserImportPreviewItem] = []
    errors: list[str] = []  # 格式不合法行的人话（含行号）：这些行没进列表


class UserImportCommitItem(BaseModel):
    line: int = Field(ge=1)
    account: str = Field(default="", max_length=64)
    name: str = Field(default="", max_length=200)  # >128 走逐条人话失败，不在这里 422
    email: str | None = Field(default=None, max_length=300)
    strategy: str = Field(default="create", pattern="^(skip|create)$")  # 界面勾的「跳过」必须真被后端认


class UserImportCommitIn(BaseModel):
    items: list[UserImportCommitItem] = Field(min_length=1, max_length=500)
    # 整批共用初始密码（CSV 不带密码列；与单建「线下转交」同口径）。
    # R30 同自助改密：本服务 tool=False——密码不许从 agent 工具面进出。
    initial_password: str = Field(min_length=8, max_length=128)
    # 「导入为平台管理员」勾选框的后端参数（假门禁令：前端控件后端必须真认）。
    is_system_admin: bool = False


class UserImportRowOutcome(BaseModel):
    line: int
    account: str
    reason: str


class UserImportCommitOut(BaseModel):
    ok: bool  # False = 落库层炸、整批回滚（一条没写）；True 时 created/skipped/failed 就是全部事实
    created: int
    skipped: int
    failed: int
    failures: list[UserImportRowOutcome] = []  # 逐条失败（含行号人话），有效行照建
    skipped_detail: list[UserImportRowOutcome] = []  # 每条跳过为什么（勾了跳过 / 账号已存在）——「成3跳2」的账
    # 复用 T4 的 produced 形状：路由层的写入口全审计把它原样收进 diff——
    # 只含行号/账号/user_id，初始密码零踪迹。
    produced: list[dict[str, str]] = []


class ProjectIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=1000)
    # D269：归档到哪个组织。不传 = 默认组织（迁移 0050 建的那个），找不到就留空。
    organization_id: str | None = None


class ProjectUpdateIn(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=1000)
    # 6.3：归档开关（0098 生命周期轴，与 status 正交）。归档 = 只读态：新资产创建
    # 由各创建服务里的 ensure_project_writable 硬拦，这里只负责翻这一列。
    archived: bool | None = None


class ProjectOut(BaseModel):
    id: str
    name: str
    description: str | None = None
    status: str = "normal"
    my_role: str | None = None
    # 服务端权威权限模式串（§10.1 按钮级渲染）：角色模板可编辑，
    # 前端只按内置角色表猜会让自定义角色既看不见也说不清为什么看不见。
    my_perms: list[str] = []
    # 6.3 生命周期补充（全部可选、有默认值——老响应逐字节不变，只增不改）：
    # archived/deleted_at 是 0098 两轴；member_count 与 created_by 给项目列表列用，
    # 批量解析在 project_services（一次 GROUP BY + 一次用户名批查，不做 N+1）。
    archived: bool = False
    member_count: int | None = None
    created_by: str | None = None
    created_by_name: str | None = None
    deleted_at: str | None = None
    # D845：MS 项目首页「项目信息」有『创建时间：2026-12-02 16:53:57』（线上 DOM 实测），
    # 项目列表也带创建时间列。Project(TimestampMixin) 本来就有 created_at，只是 0137 的
    # ProjectOut 没带出去。可选 + 默认 None：老调用点不传时形状逐字节不变。
    created_at: datetime | None = None
    # D1421：MS 项目列表有「创建时间 / 更新时间」两列（实时站点 #/setting/project 表头实测）。
    # Project(TimestampMixin) 的 updated_at 本来就在库里，只是出参没带。可选 + 默认 None，
    # 老调用点不传时形状逐字节不变。
    updated_at: datetime | None = None


class MemberIn(BaseModel):
    role_code: str = Field(min_length=1, max_length=32)
    # 0130：项目用户组多组归属（可选；None = 不改组归属，[] = 清空本项目内组归属）。
    group_ids: list[str] | None = Field(default=None, max_length=100)


class GroupRefOut(BaseModel):
    """用户组引用（成员行内嵌的组标签：id/名称/类型/作用域）。"""

    id: str
    name: str
    type: str
    scope_id: str | None = None
    is_global: bool = False


# D1440：UserOut.groups 在 GroupRefOut 之后才可解析（本模块用 __future__ annotations）。
UserOut.model_rebuild()


class MemberOut(BaseModel):
    id: str
    project_id: str
    user_id: str
    role_code: str
    account: str | None = None
    name: str | None = None
    # 0130：成员页补齐 ID/邮箱/电话/项目用户组标签（对齐 MS Member.vue 列）。
    email: str | None = None
    phone: str | None = None
    group_ids: list[str] = Field(default_factory=list)
    groups: list[GroupRefOut] = Field(default_factory=list)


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


# ── 认证源（0116，缺口 G24，设计 §4.3）──


class AuthProviderConfigIn(BaseModel):
    """新建/更新认证提供者配置。config 里的敏感键由服务层 Fernet 加密后落库。"""

    provider_type: str = Field(min_length=1, max_length=16)
    name: str = Field(min_length=1, max_length=128)
    enabled: bool = False
    login_entry_enabled: bool = False
    config: dict[str, Any] = Field(default_factory=dict)
    sort_order: int = 0


class AuthProviderConfigOut(BaseModel):
    """认证提供者配置出参。config 逐键打码（敏感值不原样回显，同 notify 口径）。"""

    id: str
    provider_type: str
    name: str
    enabled: bool
    login_entry_enabled: bool
    config: dict[str, Any] = Field(default_factory=dict)
    sort_order: int
    created_at: datetime | None = None
    updated_at: datetime | None = None

    model_config = {"from_attributes": True}


class AuthProviderListIn(BaseModel):
    pass


class AuthProviderGetIn(BaseModel):
    provider_type: str


class AuthProviderUpdateIn(BaseModel):
    """更新认证提供者配置（PATCH 语义：config 逐键归并，敏感键回显打码值视为未改）。"""

    provider_type: str
    name: str | None = Field(default=None, min_length=1, max_length=128)
    enabled: bool | None = None
    login_entry_enabled: bool | None = None
    config: dict[str, Any] | None = None
    sort_order: int | None = None


class LoginOptionItem(BaseModel):
    """登录页 SSO 入口项（公开端点 /auth/login-options 的单项）。

    只回「登录页要画入口」所需的最小集合：provider_type + name + sort_order。
    绝不带 config（里面有 host/secret 等内部配置，登录页用不上也不该看见）。"""

    provider_type: str
    name: str
    sort_order: int


class LoginOptionsOut(BaseModel):
    """登录页可用 SSO 入口清单（公开，无需鉴权）。entries 空 = 只显示本地登录。"""

    entries: list[LoginOptionItem] = Field(default_factory=list)


class AuthProviderTestConnectIn(BaseModel):
    """0130：认证源测试连接（可携带未保存的 config 覆盖；敏感键可传明文或打码占位）。"""

    provider_type: str = Field(min_length=1, max_length=16)
    config: dict[str, Any] | None = None


class AuthProviderTestLoginIn(BaseModel):
    """0130：认证源测试登录（用适配器 authenticate；占位适配器如实返回未通过）。"""

    provider_type: str = Field(min_length=1, max_length=16)
    account: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=1, max_length=256)
    config: dict[str, Any] | None = None
