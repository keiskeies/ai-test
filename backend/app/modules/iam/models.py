"""IAM 模型（S0 子集）：用户 / 项目 / 成员 / 角色模板 / 权限点 + org/workspace（§4.1）。

D269：组织从「仅建表」升为可管理的分组层——补 description/status、org_member、
project.organization_id。口径仍是单租户：组织只做分组与管理，不做租户隔离，
项目数据权限继续由 project_member 决定（设计文档 §4.1）。
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, Float, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, TimestampMixin, UtcDateTime, new_id

# 组织成员的角色（D269）：ORG_ADMIN 可管理本组织成员与项目归属；ORG_MEMBER 只读。
# 组织角色不参与项目数据权限解析——项目可见性仍按 project_member（单租户口径）。
ORG_ROLES: tuple[str, ...] = ("ORG_ADMIN", "ORG_MEMBER")

# D270 组织级用户组可承载的管理动作（与 org_services 的 _require_cap 一一对应）。
# 用户组只细化「谁能在组织层做什么」，不碰项目数据权限（仍是 project_member 的事）。
ORG_GROUP_PERMS: tuple[str, ...] = (
    "system:org:update",              # 改组织资料（名称/说明/状态）
    "system:org:member:manage",       # 管组织成员（加人/调角色/移出）
    "system:org:project:manage",      # 管项目归属（归档/移出）
    "system:org:group:manage",        # 管用户组本身（建/改/删组与组成员）
    "system:org:defect:manage",       # D271：管组织级缺陷状态流模板
)

# 升级迁移 0050 建出的默认组织；create_project 未指定组织时落到它（不存在则留空）。
DEFAULT_ORG_CODE = "default"

# 工作空间成员角色（0093）：词表与 ORG_ROLES 分开，因为两层的职责不同——
# 组织层管「谁能管组织本身」，空间层管「谁能管这个空间下的项目与成员」。
# 名字沿用 MS 的 WORKSPACE_ADMIN / WORKSPACE_MEMBER，前端 perms.ts 的 WRITE_TAIL 判定
# 与角色下拉都直接吃这两个字面值。
WORKSPACE_ADMIN = "WORKSPACE_ADMIN"
WORKSPACE_MEMBER = "WORKSPACE_MEMBER"
WORKSPACE_ROLES: tuple[str, ...] = (WORKSPACE_ADMIN, WORKSPACE_MEMBER)


class Org(TimestampMixin, Base):
    """§4.1 组织：D269 起是真实的管理/分组层（仍是单租户，不做隔离）。"""

    __tablename__ = "org"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), nullable=False)  # 对齐 project.name 的 200
    # code 是代码，必须全局唯一（同 app_user.account 的理由）；索引随 unique 自动建
    code: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="normal")  # normal/disabled


class OrgMember(TimestampMixin, Base):
    """组织成员（D269）。一个用户在一个组织里只有一条成员行（role_code 二选一）。"""

    __tablename__ = "org_member"
    __table_args__ = (UniqueConstraint("org_id", "user_id", name="uq_org_member"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    org_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    role_code: Mapped[str] = mapped_column(String(32), nullable=False, default="ORG_MEMBER")


class Workspace(TimestampMixin, Base):
    """§4.1「[三期] 启用,一期仅建表」。不建 (org_id, name) 唯一：蓝图未承诺 org 内禁重名。"""

    __tablename__ = "workspace"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    # 无主的 workspace 在 §4.1 里不存在（org_id 是该行的第一个字段）；索引留给三期按 org 列举
    org_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)


class WorkspaceMember(TimestampMixin, Base):
    """工作空间成员（0093，计划 D2 方案 B / G01）。

    词表独立于 ORG_ROLES：组织层管「谁能管组织」，空间层管「谁能管这个空间里的项目」。
    WORKSPACE_ADMIN 可管本空间的项目与成员；WORKSPACE_MEMBER 是默认值，兼容期与
    「项目成员」等价（6.1 的验收口径：切换空间只影响治理页与项目列表，不改项目内可见性）。
    回填来源 = org_member（ORG_ADMIN→WORKSPACE_ADMIN），迁移侧已做重行检查。
    """

    __tablename__ = "workspace_member"
    __table_args__ = (UniqueConstraint("workspace_id", "user_id", name="uq_workspace_member"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    workspace_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    role_code: Mapped[str] = mapped_column(
        String(32), nullable=False, default=WORKSPACE_MEMBER, server_default=WORKSPACE_MEMBER
    )


class WorkspaceQuota(TimestampMixin, Base):
    """工作空间配额（0093，计划 6.2 / G11）：一枚空间最多一行。

    两列 JSON 都**只存偏离默认的格子**，不是全量快照：
    - `limits` 的键集 = `quota_services.QUOTA_KEYS`（唯一真源在 `quota_services.py:41`；
      0093 的 docstring 写的 `iam/quota.py` 从来没建过，那是一份没落地的拆分方案）。缺省的键 = 不限。
    - `enabled_modules` 缺省跟随代码默认（全开），只有显式关掉的模块才写进来。
    存全量快照的后果：以后新增一格配额，所有历史行都携带那个时代不存在的键——
    那是把「当时没这项」写成谎话。缺省值改主意时不迁数据（见 6.2 的口径说明）。

    `hard_enforce=false` = 只告警不拦截（D9 先软后硬）。默认软，逐空间由业主确认后打开。
    零回填：没有配额的现状就是「全部不限 + 全开」，不需要行来表达。
    """

    __tablename__ = "workspace_quota"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    workspace_id: Mapped[str] = mapped_column(String(36), nullable=False, unique=True)
    limits: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    enabled_modules: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    hard_enforce: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="0")
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # 0130（对齐 MS Quota.java）：并发/压测时长/VUM 上限与资源池绑定。新列全部可空，
    # 存量行为 NULL = 当时没配过（按未设/不限读，不编默认数字）。
    max_threads: Mapped[int | None] = mapped_column(Integer, nullable=True)
    duration: Mapped[int | None] = mapped_column(Integer, nullable=True)
    vum_total: Mapped[float | None] = mapped_column(Float, nullable=True)
    vum_used: Mapped[float | None] = mapped_column(Float, nullable=True)
    # True = 使用平台默认（偏离值清空，生效值回落 system_parameter 默认）；None/False = 有偏离配置。
    use_default: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    # 资源池 id 逗号分隔串（对齐 MS resourcePool 字段；空/None = 不绑定）。
    resource_pool: Mapped[str | None] = mapped_column(String(1000), nullable=True)


class ProjectQuota(TimestampMixin, Base):
    """项目级配额（0130；对齐 MS Quota projectId 维度）：一枚项目最多一行。"""

    __tablename__ = "project_quota"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, unique=True)
    limits: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    enabled_modules: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    max_threads: Mapped[int | None] = mapped_column(Integer, nullable=True)
    duration: Mapped[int | None] = mapped_column(Integer, nullable=True)
    vum_total: Mapped[float | None] = mapped_column(Float, nullable=True)
    vum_used: Mapped[float | None] = mapped_column(Float, nullable=True)
    use_default: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    resource_pool: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class ProjectQuotaDefault(TimestampMixin, Base):
    """工作空间下的项目默认配额（0130；对齐 MS 项目默认配额 prefix+workspaceId）。"""

    __tablename__ = "project_quota_default"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    workspace_id: Mapped[str] = mapped_column(String(36), nullable=False, unique=True)
    limits: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    enabled_modules: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    max_threads: Mapped[int | None] = mapped_column(Integer, nullable=True)
    duration: Mapped[int | None] = mapped_column(Integer, nullable=True)
    vum_total: Mapped[float | None] = mapped_column(Float, nullable=True)
    resource_pool: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class User(TimestampMixin, Base):
    __tablename__ = "app_user"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    account: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    password_hash: Mapped[str] = mapped_column(String(128), nullable=False)
    is_system_admin: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="active")  # active/disabled
    prefs: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    # 0116 认证源（缺口 G24，设计 §4.3）：用户来源四列。
    # source：词表 local/ldap/cas/oidc/oauth2（= 认证提供者注册表键 + local）。
    # 存量行回填 local（加列前只有本地登录）。不加索引：唯一读路径是「拿到行看来源」。
    source: Mapped[str] = mapped_column(String(16), nullable=False, default="local", server_default="local")
    # external_id：外部认证源的用户唯一标识（LDAP uid / OIDC sub）。可空：本地用户恒 NULL。
    external_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    # phone：设计 §3.4 P1「用户 source+phone」的手机号位。
    phone: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # ldap_dn：LDAP 用户的 distinguished name，同步时写入。
    ldap_dn: Mapped[str | None] = mapped_column(String(255), nullable=True)


class AuthProviderConfig(TimestampMixin, Base):
    """认证提供者配置（0116，缺口 G24，设计 §4.3）——系统级，每行一个提供者。

    - provider_type：提供者类型（ldap/cas/oidc/oauth2），唯一键（同一类型只配一行）。
    - config：提供者配置 JSON，敏感键由服务层 Fernet 加密后落库
      （先例 notify/senders.py encrypt_config，不是 defect kv_setting 的明文）。
    - login_entry_enabled：登录页是否展示该提供者的 SSO 入口。
    """

    __tablename__ = "auth_provider_config"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    provider_type: Mapped[str] = mapped_column(String(16), nullable=False, unique=True)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="0")
    login_entry_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False,
                                                      server_default="0")
    config: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")


class Project(TimestampMixin, Base):
    __tablename__ = "project"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="normal")
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # D269：项目归属组织（可空=尚未归档）。只做分组，不参与数据权限。
    organization_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # 0093：项目归属工作空间（可空=回填时该项目还没有组织）。治理页与项目列表按它筛，
    # 项目内数据可见性仍由 project_member 决定（兼容期口径，见计划 6.1 验收）。
    workspace_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # 0098 生命周期两轴，都不折进 status（理由见迁移 docstring）：
    # status == "normal" 是现存读路径的谓词，新状态各走各的列，旧谓词继续为真。
    archived: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="0")
    # 软删用时间戳而不是布尔：回收站按删除时间倒序要「何时」，恢复要能置回 NULL，
    # 而 IS NULL / IS NOT NULL 同时表达「是否」——一份真相两件事（同 share_link.revoked_at）。
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True, index=True)
    deleted_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class ProjectMember(TimestampMixin, Base):
    __tablename__ = "project_member"
    __table_args__ = (UniqueConstraint("project_id", "user_id", name="uq_member"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    role_code: Mapped[str] = mapped_column(String(32), nullable=False)


class RoleTemplate(TimestampMixin, Base):
    __tablename__ = "role_template"

    code: Mapped[str] = mapped_column(String(32), primary_key=True)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    perms: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    builtin: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)


class CustomRole(TimestampMixin, Base):
    """自定义角色（§11.4.21 / D37 假设 1）：从内置模板复制后在权限树上裁剪的落库形态。

    - code 是 project_member.role_code 指向的键，全局唯一 UUID：四枚内置角色继续留在
      roles.BUILTIN_ROLES 常量（搬进表就要重裁 116 格权限矩阵，那是另一笔账），
      role_template 表仍是 bootstrap 播种的内置快照目录。
    - project_id = 「项目内一条自定义角色」的作用域（D37 原文）；名目在项目内唯一。
    - perms 是完整权限位/模式的字符串数组快照（复制来的模板位 + 裁剪后的结果），
      template_code 记「从哪个模板复制来」（审计与界面回显用；裁剪口径见计划假设 4）。
    """

    __tablename__ = "custom_role"
    __table_args__ = (UniqueConstraint("project_id", "name", name="uq_custom_role_project_name"),)

    code: Mapped[str] = mapped_column(String(64), primary_key=True)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    perms: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    template_code: Mapped[str] = mapped_column(String(32), nullable=False)


class PermPoint(Base):
    __tablename__ = "perm_point"

    code: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(128), nullable=False, default="")
    module: Mapped[str] = mapped_column(String(32), nullable=False, default="")


class UserApiKey(Base):
    """用户自助 API Key（D198）：只存 sha256，明文只在创建响应里出现一次。"""

    __tablename__ = "user_api_key"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    prefix: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    key_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), nullable=False)
    last_used_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    expires_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    # 0130：临时禁用位（NULL = 启用；非 NULL = 禁用，可再启用；revoked_at 是永久吊销不可逆）。
    disabled_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)


class OrgUserGroup(TimestampMixin, Base):
    """组织级用户组（D270 / 对齐 MS 的 OrganizationUserRole：一组 = 一份组织管理权限集）。

    - 作用域是**组织**（不是项目）：`perms` 只装 `ORG_GROUP_PERMS` 里的组织管理位，
      不参与 `perms_for_user`，因此不会给组员带来任何项目数据访问。
    - 名称在组织内唯一；同一用户可进多个组，能力取并集。
    - ORG_ADMIN 与系统管理员不需要进组（他们本来就持有全部组织管理位）。
    """

    __tablename__ = "org_user_group"
    __table_args__ = (UniqueConstraint("org_id", "name", name="uq_org_user_group_name"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    org_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 组织管理位的字符串数组快照（白名单见 ORG_GROUP_PERMS）。
    perms: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class OrgUserGroupMember(TimestampMixin, Base):
    """用户组成员（D270）。只允许组织成员进组——组不制造「组织外的隐形成员」。"""

    __tablename__ = "org_user_group_member"
    __table_args__ = (UniqueConstraint("group_id", "user_id", name="uq_org_user_group_member"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    group_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)


# ── 0130 用户组（对齐 MS Group.java / UserGroup.java / GroupPermission）──────────
GROUP_TYPES: tuple[str, ...] = ("SYSTEM", "WORKSPACE", "PROJECT")

# 工作空间级用户组可承载的管理位（白名单，schema 层 Literal 与此逐字一致）。
# 只决定「谁能在本空间做什么」；不放宽项目数据权限（项目可见性仍是 project_member）。
WORKSPACE_GROUP_PERMS: tuple[str, ...] = (
    "system:workspace:read",
    "system:workspace:update",
    "system:workspace:member:manage",
    "system:workspace:quota:manage",
    "system:workspace:audit:read",
)

# 项目级用户组不允许授予的前缀：system:*（平台治理位，项目角色一律 -system:* 拒绝）
# 与 auth:*（自助位），以及通配符 "*"（一票全权，MS 项目组权限树只给具体菜单/操作位）。
PROJECT_GROUP_DENY_PREFIXES: tuple[str, ...] = ("system:", "auth:")


class UserGroup(TimestampMixin, Base):
    """系统/工作空间/项目三类用户组（0130）。

    - type ∈ GROUP_TYPES；SYSTEM 组 scope_id 为空（全局）；WORKSPACE/PROJECT 组 scope_id
      分别为 workspace_id / project_id。
    - perms 是权限位字符串数组：SYSTEM 组存平台权限位（当前仅登记，平台 perms 解析器由
      core/service.py 收口，见交付报告 NEEDS SHARED）；WORKSPACE 组限于
      WORKSPACE_GROUP_PERMS；PROJECT 组限于非 system:/auth: 的具体项目权限位（并入
      project_services.perms_for，能力取并集）。
    - 名称在同一 (type, scope_id) 内唯一由服务层保证（scope_id 可空，DB 唯一约束在
      MySQL 上不约束 NULL，故不建 DB 唯一约束）。
    - is_global=True 是受保护组（MS「全局」开关）：不允许删除。
    """

    __tablename__ = "user_group"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    type: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    scope_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    is_global: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="0")
    perms: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class UserGroupMember(TimestampMixin, Base):
    """用户组成员（0130）。PROJECT 组要求目标已是项目成员，WORKSPACE 组要求已是空间成员。"""

    __tablename__ = "user_group_member"
    __table_args__ = (UniqueConstraint("group_id", "user_id", name="uq_user_group_member"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    group_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    # MS UserGroup.userId 的 sourceId：成员来源（如同步/手工/组织），可空 = 未记录来源。
    source_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
