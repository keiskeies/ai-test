"""平台运维域（D203）：服务集成 / 资源池 / 插件登记（0138 起资源池/插件支持系统级作用域）。

四条边界写在这里，防止「登记表」被读成「已接上」：

- `service_integration` 只存配置（token 走 Fernet）。列表与 CRUD **不发任何出站请求**；
  唯一出站是手动触发的 `integration_test`（0138）：SSRF 闸 + 5 秒超时 + 不跟随重定向 +
  trust_env=False，结果不落库；无令牌时如实标明匿名探测，不拿空结果冒充连通。
- `resource_pool` 只登记容量与启停；**调度器仍是一个 Celery worker**。
  有行不等于有消费者 —— 台账里明写。`project_id IS NULL` = 系统级登记项（仅系统管理员
  经 `/system/resource-pools*` 管理），非空 = 项目级（存量语义不变）。
- `plugin` 只登记清单（名称/类型/版本/配置 JSON）；**没有装载点**。
  协议与断言仍硬编码在 `shared/assertions.py`，这里不做动态 import（任意代码执行是独立安全题）。
  `project_id IS NULL` = 系统级插件登记项（仅系统管理员经 `/system/plugins*` 管理）。
"""
from __future__ import annotations

from sqlalchemy import Boolean, Integer, JSON, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, new_id

INTEGRATION_KINDS: tuple[str, ...] = ("github", "gitlab", "gitee")
POOL_KINDS: tuple[str, ...] = ("api", "ui", "adb", "local")
PLUGIN_KINDS: tuple[str, ...] = ("protocol", "assertion")
SYSTEM_PARAMETER_KEYS: tuple[str, ...] = (
    "site_name", "site_url", "prometheus_url", "selenium_grid_url", "help_url",
)
# D692（缺口 A3 品牌定制）：URL 键集合——只有这些键做 http(s) URL 校验。
# site_name 是文本键（系统显示名），不在其中，跳过 URL 校验（见 services 的校验循环）。
SYSTEM_PARAMETER_URL_KEYS: frozenset[str] = frozenset({
    "site_url", "prometheus_url", "selenium_grid_url", "help_url",
})


class ServiceIntegration(ProjectScopedMixin, TimestampMixin, Base):
    """三方服务配置（C4）。名称项目内唯一；token 加密存储、回显只给末 4 位。"""

    __tablename__ = "service_integration"
    __table_args__ = (
        UniqueConstraint("project_id", "name", name="uq_service_integration_project_name"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    kind: Mapped[str] = mapped_column(String(24), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    base_url: Mapped[str] = mapped_column(String(500), nullable=False)
    token_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class ResourcePool(TimestampMixin, Base):
    """执行资源池（C6）。容量只是登记值；调度消费者未接（模块 docstring）。

    `project_id IS NULL` = 系统级注册项（0138）：同一张表、同一组字段，存量项目行语义不变。
    系统级重名由服务层守卫（MySQL UNIQUE 不约束 NULL）；项目级仍靠 DB 唯一约束兜底。
    """

    __tablename__ = "resource_pool"
    __table_args__ = (
        UniqueConstraint("project_id", "name", name="uq_resource_pool_project_name"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    kind: Mapped[str] = mapped_column(String(24), nullable=False, default="local")
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    capacity: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class Plugin(TimestampMixin, Base):
    """插件清单（C7）。登记 ≠ 装载；没有 import 入口。0138 起 project_id 可空（NULL=系统级）。"""

    __tablename__ = "plugin"
    __table_args__ = (
        UniqueConstraint("project_id", "name", name="uq_plugin_project_name"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    kind: Mapped[str] = mapped_column(String(24), nullable=False, default="protocol")
    version: Mapped[str] = mapped_column(String(32), nullable=False, default="1.0.0")
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    config: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class SystemParameter(TimestampMixin, Base):
    """平台级基础参数（站点/监控/浏览器网格/帮助文档），不保存任何密钥。

    0130 起同一个 kv 表还承载三个 JSON 配置块（词表见 services 的 *_PARAM_KEY）：
    `system_modules`（模块开关）、`system_display`（显示品牌，含 CSS 原文）、
    `smtp_config`（全局邮件，口令走 Fernet 密文 `password_enc`，不存明文）。
    """

    __tablename__ = "system_parameter"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[str] = mapped_column(Text, nullable=False, default="")
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class SystemLicense(TimestampMixin, Base):
    """授权码存储（对齐 MS License.java，本地只校验结构与有效期）。

    全表最多一行（id 恒为 "current"）：没有行 = 从未上传过授权，按社区版口径读。
    `license_code` 存上传的原文（JSON 或 Base64 JSON），`valid` 是上次保存/校验的结论；
    是否过期在读取时按 `expires_at` 现算，不把「保存时有效」冒充成「永远有效」。
    """

    __tablename__ = "system_license"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    license_code: Mapped[str | None] = mapped_column(Text, nullable=True)
    edition: Mapped[str | None] = mapped_column(String(32), nullable=True)
    corporation: Mapped[str | None] = mapped_column(String(200), nullable=True)
    product: Mapped[str | None] = mapped_column(String(128), nullable=True)
    license_version: Mapped[str | None] = mapped_column(String(32), nullable=True)
    serial_no: Mapped[str | None] = mapped_column(String(128), nullable=True)
    expires_at: Mapped[str | None] = mapped_column(String(40), nullable=True)
    count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    remark: Mapped[str | None] = mapped_column(Text, nullable=True)
    features: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    status: Mapped[str | None] = mapped_column(String(16), nullable=True)
    valid: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    errors: Mapped[list | None] = mapped_column(JSON, nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
