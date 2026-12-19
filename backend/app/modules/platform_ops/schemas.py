"""平台运维 schemas（D203）。"""
from __future__ import annotations

from datetime import UTC, datetime

from pydantic import BaseModel, Field


def iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


# ══════════ 服务集成 ══════════
class IntegrationMetaIn(BaseModel):
    project_id: str


class IntegrationMetaOut(BaseModel):
    kinds: list[str]


class IntegrationListIn(BaseModel):
    project_id: str
    keyword: str | None = Field(default=None, max_length=200)
    enabled_only: bool = False


class IntegrationGetIn(BaseModel):
    project_id: str
    integration_id: str


class IntegrationCreateIn(BaseModel):
    project_id: str
    kind: str = Field(pattern="^(github|gitlab|gitee)$")
    name: str = Field(min_length=1, max_length=200)
    base_url: str = Field(min_length=1, max_length=500)
    token: str | None = Field(default=None, max_length=500)
    description: str | None = None
    enabled: bool = True


class IntegrationUpdateIn(BaseModel):
    project_id: str
    integration_id: str
    # 空串 = 清除 token；None = 保留原值（与 model_cfg 的「留空=保留」同口径，
    # 区别只是这里没有 separate clear 开关：想清就传 ""）。
    token: str | None = Field(default=None, max_length=500)
    name: str | None = Field(default=None, min_length=1, max_length=200)
    base_url: str | None = Field(default=None, min_length=1, max_length=500)
    description: str | None = None
    enabled: bool | None = None


class IntegrationDeleteIn(BaseModel):
    project_id: str
    integration_id: str


class IntegrationStatusIn(BaseModel):
    project_id: str
    integration_id: str
    enabled: bool


class IntegrationOut(BaseModel):
    id: str
    project_id: str
    kind: str
    name: str
    base_url: str
    has_token: bool = False
    token_hint: str | None = None
    description: str | None = None
    enabled: bool = True
    created_by: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class IntegrationListOut(BaseModel):
    items: list[IntegrationOut] = []


class IntegrationTestIn(BaseModel):
    project_id: str
    integration_id: str


class IntegrationTestOut(BaseModel):
    # 连通性测试结果：不落库、不回显令牌；authenticated=False 表示本次未携带令牌（匿名探测）。
    ok: bool
    message: str
    http_status: int | None = None
    authenticated: bool = False


# ══════════ 资源池 ══════════
class PoolListIn(BaseModel):
    project_id: str
    keyword: str | None = Field(default=None, max_length=200)
    enabled_only: bool = False


class PoolGetIn(BaseModel):
    project_id: str
    pool_id: str


class PoolCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    kind: str = Field(default="local", pattern="^(api|ui|adb|local)$")
    description: str | None = None
    capacity: int = Field(default=1, ge=1, le=1000)
    enabled: bool = True


class PoolUpdateIn(BaseModel):
    project_id: str
    pool_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    kind: str | None = Field(default=None, pattern="^(api|ui|adb|local)$")
    description: str | None = None
    capacity: int | None = Field(default=None, ge=1, le=1000)
    enabled: bool | None = None


class PoolDeleteIn(BaseModel):
    project_id: str
    pool_id: str


class PoolOut(BaseModel):
    id: str
    # 0138：project_id=None 表示系统级资源池（仅系统管理员在 /system/* 下管理）。
    project_id: str | None = None
    name: str
    kind: str
    description: str | None = None
    capacity: int = 1
    enabled: bool = True
    created_by: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class PoolListOut(BaseModel):
    items: list[PoolOut] = []


# ── 系统级资源池（0138；payload 不含 project_id，仅系统管理员） ──
class SystemPoolListIn(BaseModel):
    keyword: str | None = Field(default=None, max_length=200)
    enabled_only: bool = False


class SystemPoolGetIn(BaseModel):
    pool_id: str


class SystemPoolCreateIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    kind: str = Field(default="local", pattern="^(api|ui|adb|local)$")
    description: str | None = None
    capacity: int = Field(default=1, ge=1, le=1000)
    enabled: bool = True


class SystemPoolUpdateIn(BaseModel):
    pool_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    kind: str | None = Field(default=None, pattern="^(api|ui|adb|local)$")
    description: str | None = None
    capacity: int | None = Field(default=None, ge=1, le=1000)
    enabled: bool | None = None


class SystemPoolStatusIn(BaseModel):
    pool_id: str
    enabled: bool


class SystemPoolDeleteIn(BaseModel):
    pool_id: str


# ══════════ 插件 ══════════
class PluginMetaIn(BaseModel):
    project_id: str


class PluginMetaOut(BaseModel):
    kinds: list[str]
    note: str


class PluginListIn(BaseModel):
    project_id: str
    keyword: str | None = Field(default=None, max_length=200)
    enabled_only: bool = False


class PluginGetIn(BaseModel):
    project_id: str
    plugin_id: str


class PluginCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    kind: str = Field(default="protocol", pattern="^(protocol|assertion)$")
    version: str = Field(default="1.0.0", min_length=1, max_length=32)
    description: str | None = None
    config: str = Field(default="{}", max_length=20_000)
    enabled: bool = True


class PluginUpdateIn(BaseModel):
    project_id: str
    plugin_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    kind: str | None = Field(default=None, pattern="^(protocol|assertion)$")
    version: str | None = Field(default=None, min_length=1, max_length=32)
    description: str | None = None
    config: str | None = Field(default=None, max_length=20_000)
    enabled: bool | None = None


class PluginDeleteIn(BaseModel):
    project_id: str
    plugin_id: str


class PluginStatusIn(BaseModel):
    project_id: str
    plugin_id: str
    enabled: bool


class PluginOut(BaseModel):
    id: str
    # 0138：project_id=None 表示系统级插件登记项（仅系统管理员在 /system/* 下管理）。
    project_id: str | None = None
    name: str
    kind: str
    version: str
    description: str | None = None
    config: str
    enabled: bool = True
    # 运行时是否可装载：恒 False 是**这版的事实**（models.plugin 的边界），
    # 前端据此把「已启用」与「已装载」分开说，不拿开关冒充能力。
    loadable: bool = False
    created_by: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class PluginListOut(BaseModel):
    items: list[PluginOut] = []


# ── 系统级插件（0138；payload 不含 project_id，仅系统管理员） ──
class SystemPluginMetaIn(BaseModel):
    pass


class SystemPluginListIn(BaseModel):
    keyword: str | None = Field(default=None, max_length=200)
    enabled_only: bool = False


class SystemPluginGetIn(BaseModel):
    plugin_id: str


class SystemPluginCreateIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    kind: str = Field(default="protocol", pattern="^(protocol|assertion)$")
    version: str = Field(default="1.0.0", min_length=1, max_length=32)
    description: str | None = None
    config: str = Field(default="{}", max_length=20_000)
    enabled: bool = True


class SystemPluginUpdateIn(BaseModel):
    plugin_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    kind: str | None = Field(default=None, pattern="^(protocol|assertion)$")
    version: str | None = Field(default=None, min_length=1, max_length=32)
    description: str | None = None
    config: str | None = Field(default=None, max_length=20_000)
    enabled: bool | None = None


class SystemPluginStatusIn(BaseModel):
    plugin_id: str
    enabled: bool


class SystemPluginDeleteIn(BaseModel):
    plugin_id: str


# ══════════ 系统信息 ══════════
class SystemInfoIn(BaseModel):
    pass


class SystemInfoOut(BaseModel):
    version: str
    migration_head: str | None = None
    edition: str
    licensed: bool
    license_enforced: bool
    note: str


class LicenseIn(BaseModel):
    pass


class LicenseOut(BaseModel):
    edition: str
    licensed: bool
    enforced: bool
    expires_at: str | None = None
    features: dict[str, bool] = {}
    note: str
    # 0130：授权管理扩展字段（只增不改——老字段语义与社区版回退值保持原样）。
    status: str | None = None
    valid: bool | None = None
    corporation: str | None = None
    product: str | None = None
    license_version: str | None = None
    serial_no: str | None = None
    count: int | None = None
    remark: str | None = None
    errors: list[str] = []
    has_license: bool = False
    updated_at: str | None = None
    updated_by: str | None = None


class LicenseValidateIn(BaseModel):
    # 支持原始 JSON 或 Base64(JSON)；上限 200K 字符（授权体是纯文本元数据，不会更大）。
    license_code: str = Field(min_length=1, max_length=200_000)


class LicenseValidateOut(BaseModel):
    valid: bool
    errors: list[str] = []
    edition: str | None = None
    corporation: str | None = None
    product: str | None = None
    license_version: str | None = None
    serial_no: str | None = None
    expires_at: str | None = None
    expired: bool = False
    count: int | None = None
    remark: str | None = None
    features: dict[str, bool] = {}
    status: str = "invalid"


class LicenseUpdateIn(LicenseValidateIn):
    pass


# ══════════ 模块开关 / 显示品牌 / 全局邮件（对齐 MS 系统参数设置）══════════
class SystemModulesIn(BaseModel):
    pass


class SystemModulesUpdateIn(BaseModel):
    # 只提交要改的模块开关；未知模块键 422，不静默忽略。
    modules: dict[str, bool]


class SystemModulesOut(BaseModel):
    modules: dict[str, bool] = {}
    updated_at: str | None = None


class SystemDisplayIn(BaseModel):
    pass


class SystemDisplayUpdateIn(BaseModel):
    logo: str | None = Field(default=None, max_length=2000)
    sys_title: str | None = Field(default=None, max_length=100)
    login_image: str | None = Field(default=None, max_length=2000)
    login_logo: str | None = Field(default=None, max_length=2000)
    login_title: str | None = Field(default=None, max_length=100)
    page_title: str | None = Field(default=None, max_length=100)
    theme_style: str | None = Field(default=None, pattern="^(theme-default|theme-light|theme-customize)$")
    theme_color: str | None = Field(default=None, pattern="^(#[0-9a-fA-F]{6})?$")
    css: str | None = Field(default=None, max_length=20_000)


class SystemDisplayOut(BaseModel):
    logo: str = ""
    sys_title: str = ""
    login_image: str = ""
    login_logo: str = ""
    login_title: str = ""
    page_title: str = ""
    theme_style: str = "theme-default"
    theme_color: str = ""
    css: str = ""
    updated_at: str | None = None


class SmtpConfigIn(BaseModel):
    pass


class SmtpConfigUpdateIn(BaseModel):
    host: str | None = Field(default=None, max_length=255)
    # HTTP 包装层会把默认值重新灌回 model_fields_set，无法区分「没传」与「显式 null」：
    # 一律按值判定，None = 保留原值（端口不提供单独清除语义，改为重配新端口）。
    port: int | None = Field(default=None, ge=1, le=65535)
    account: str | None = Field(default=None, max_length=255)
    # 口令三态：None = 保留原值；"" = 清除；非空 = Fernet 加密落库。永不回显。
    password: str | None = Field(default=None, max_length=500)
    from_addr: str | None = Field(default=None, max_length=255)
    recipient: str | None = Field(default=None, max_length=1000)
    ssl: bool | None = None
    tls: bool | None = None


class SmtpConfigOut(BaseModel):
    host: str = ""
    port: int | None = None
    account: str = ""
    has_password: bool = False
    password_hint: str | None = None
    from_addr: str = ""
    recipient: str = ""
    ssl: bool = False
    tls: bool = False
    updated_at: str | None = None


class SmtpTestIn(BaseModel):
    """测试连接/测试发信：只覆盖本次传入的字段，其余取已存配置；结果不落库。"""

    host: str | None = Field(default=None, max_length=255)
    port: int | None = Field(default=None, ge=1, le=65535)
    account: str | None = Field(default=None, max_length=255)
    password: str | None = Field(default=None, max_length=500)
    from_addr: str | None = Field(default=None, max_length=255)
    recipient: str | None = Field(default=None, max_length=1000)
    ssl: bool | None = None
    tls: bool | None = None
    # True = 连上并登录后再发一封测试邮件；False = 只验证连接与登录。
    send_test: bool = True


class SmtpTestOut(BaseModel):
    ok: bool
    message: str
    sent_to: str | None = None


# ══════════ 系统参数 ══════════
class SystemParametersIn(BaseModel):
    pass


class SystemParametersUpdateIn(BaseModel):
    values: dict[str, str]


class SystemParametersOut(BaseModel):
    values: dict[str, str]
    updated_at: str | None = None
