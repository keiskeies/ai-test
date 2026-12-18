"""0116：认证源（缺口 G24，设计 §4.3）—— app_user 补四列 + 新建 auth_provider_config 表。

## 1. app_user 补四列

设计 §4.3 点名 User 模型补 source / external_id / phone / ldap_dn。MS 参照：
test_case 用户表的 source 列（User.vue:47「来源」列）区分本地用户与 LDAP 同步用户。

- source：String(16) NOT NULL DEFAULT "local"。词表 local/ldap/cas/oidc/oauth2
  （= 认证提供者注册表键 + local）。存量行全部回填 local（加列前只有本地登录）。
  不加索引：唯一读路径是「拿到行看来源」，全仓零反查（判法同 defect 的 platform 列，0114）。
- external_id：String(128) 可空。外部认证源的用户唯一标识（LDAP uid / OIDC sub）。
  不加唯一键：同一外部 id 在不同提供者可重复，且本地用户恒 NULL。
- phone：String(32) 可空。设计 §3.4 P1「用户 source+phone」的手机号位。
- ldap_dn：String(255) 可空。LDAP 用户的 distinguished name，同步时写入。

## 2. auth_provider_config 表

系统级认证提供者配置（不是项目级）。每行 = 一个认证提供者（ldap/cas/oidc/oauth2 各一行）。

- provider_type：String(16) NOT NULL，唯一键（同一提供者只配一行）。
- name：String(128) NOT NULL。展示名（「企业 LDAP」「公司 SSO」）。
- enabled：Boolean NOT NULL DEFAULT 0。启用后该提供者的用户可登录（一期 stub 不真连）。
- login_entry_enabled：Boolean NOT NULL DEFAULT 0。登录页是否展示该提供者的 SSO 入口。
- config：JSON NOT NULL。提供者配置（host/port/base_url/binding 等），敏感键由服务层
  Fernet 加密后落库（先例 notify/senders.py encrypt_config，不是 defect kv_setting 的明文）。
- sort_order：Integer NOT NULL DEFAULT 0。登录页入口展示顺序（小在前）。

created_at/updated_at 走 TimestampMixin 同款两列（DATETIME NOT NULL，无 server_default——
同 0110 的口径：默认值在应用层，不在 DDL 层）。

## 3. 零外键

全库纪律（同 0110/0114）：config 里的指针（如有）只是指针，级联在服务层显式编码。

down：先 drop 表，再 drop 四列。存量用户回到加列前形状（source 列删掉后无残留）。
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0116"
down_revision: str | None = "0115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 1. app_user 补四列（列名一律字面量，读迁移源码文本的判定会把示例名当成真列）。
    op.add_column("app_user", sa.Column("source", sa.String(length=16), nullable=False,
                                       server_default="local"))
    op.add_column("app_user", sa.Column("external_id", sa.String(length=128), nullable=True))
    op.add_column("app_user", sa.Column("phone", sa.String(length=32), nullable=True))
    op.add_column("app_user", sa.Column("ldap_dn", sa.String(length=255), nullable=True))
    # 存量行 source 由 server_default 回填 local（加列前只有本地登录，零 UPDATE）。

    # 2. auth_provider_config 表（系统级，每行一个认证提供者）。
    op.create_table(
        "auth_provider_config",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("provider_type", sa.String(16), nullable=False),
        sa.Column("name", sa.String(128), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("login_entry_enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("config", sa.JSON(), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("provider_type", name="uq_auth_provider_type"),
    )


def downgrade() -> None:
    # 逆序：先 drop 表（新能力整体回退），再 drop 四列。
    op.drop_table("auth_provider_config")
    op.drop_column("app_user", "ldap_dn")
    op.drop_column("app_user", "phone")
    op.drop_column("app_user", "external_id")
    op.drop_column("app_user", "source")