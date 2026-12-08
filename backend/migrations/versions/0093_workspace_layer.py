"""0093：工作空间兼容层（对齐计划 D2 方案 B，G01）。

口径（业主 2026-12-08 授权自行裁量，Phase 0.3 结论）：

- **workspace 是「组织」的治理面，不是第二套租户**。0050 把 org 升成真实分组层后，
  组织承担「谁管哪些项目」；MS 的工作空间承担同一职责（组织→工作空间→项目三层里
  工作空间才是权限/配额载体）。方案 B 的做法：一张 org 对应一枚默认 workspace，
  `project.workspace_id` 从 `organization_id` 回填；org 字段保留双读，不删——
  组织页、组织用户组、组织级缺陷模板都还挂在 org 坐标系上，一刀切换会把它们悬空。
- **workspace 表本来就存在**（§4.1「三期启用，一期建表」，列 org_id+name）。
  本迁移不碰它的列，只补它缺的两张配套表和项目的归属列。
- **workspace_member 从 org_member 回填**（同一个人管同一个项目集合，不回填就是
  升级当天所有管理员在工作空间页变成路人）。角色映射：ORG_ADMIN→WORKSPACE_ADMIN、
  ORG_MEMBER→WORKSPACE_MEMBER，词表与 org 一致（两值，不参与项目数据权限——
  项目内可见性仍由 project_member 决定，这是兼容期的命门，用例钉它）。
- **workspace_quota 零回填**：配额行只在「有人显式改过配额」时存在。
  默认值是代码常量（iam/quota.py），表里只存偏离值——给每枚 workspace 撒一行
  server_default 的行 = 把「没配过」和「配成了默认」混成同一状态，quota.check()
  的分层（默认 → workspace 覆盖）就永远是猜。limits 用 JSON 字典，键集来自
  iam/quota.QUOTA_KEYS（词表唯一真源，B4 纪律）。
- `project.workspace_id` **可空**：空 = 未归属（与 organization_id 的可空口径一致），
  新建项目由 create_project 解析默认工作空间（代码路径，不在迁移里）。

downgrade 只脱结构（删两张新表、删一列），不删 workspace 行——workspace 表在
本迁移之前就有行（建表时点），删行会把「升级再降级」的用户数据弄丢；
两张新表与那一列才是本迁移的全部内容。

Revision ID: 0093
"""
from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

revision: str = "0093"
down_revision: str | None = "0092"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "workspace_member",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(36), nullable=False, index=True),
        sa.Column("user_id", sa.String(36), nullable=False, index=True),
        sa.Column("role_code", sa.String(32), nullable=False, server_default="WORKSPACE_MEMBER"),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("workspace_id", "user_id", name="uq_workspace_member"),
    )

    op.create_table(
        "workspace_quota",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(36), nullable=False, unique=True),
        # 只存「偏离默认的那几格」；键集词表在 iam/quota.py::QUOTA_KEYS。
        sa.Column("limits", sa.JSON(), nullable=False),
        # 模块开关同样只存显式开/关的项；缺省跟随代码默认（全开）。
        sa.Column("enabled_modules", sa.JSON(), nullable=False),
        # D9 先软后硬：false = 只告警不拦截。每枚 workspace 独立开关，
        # 硬拦截按业主确认逐空间打开。
        sa.Column("hard_enforce", sa.Boolean(), nullable=False, server_default="0"),
        sa.Column("updated_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )

    op.add_column("project", sa.Column("workspace_id", sa.String(36), nullable=True))
    op.create_index("ix_project_workspace_id", "project", ["workspace_id"])

    bind = op.get_bind()
    now = datetime.now(UTC).replace(tzinfo=None)

    # 每枚组织回填一枚同名 workspace（幂等：已有同名同 org 的行就复用——
    # 「降级再升级」或半途失败重试时不造双胞胎）。
    orgs = bind.execute(
        sa.text("SELECT id, name FROM org ORDER BY created_at")
    ).fetchall()
    for org_id, org_name in orgs:
        existed = bind.execute(
            sa.text("SELECT id FROM workspace WHERE org_id = :oid ORDER BY created_at LIMIT 1"),
            {"oid": org_id},
        ).first()
        ws_id = existed[0] if existed else str(uuid.uuid4())
        if not existed:
            bind.execute(
                sa.text(
                    "INSERT INTO workspace (id, org_id, name, created_at, updated_at)"
                    " VALUES (:id, :org_id, :name, :now, :now)"
                ),
                {"id": ws_id, "org_id": org_id, "name": org_name, "now": now},
            )
        bind.execute(
            sa.text("UPDATE project SET workspace_id = :ws WHERE organization_id = :oid"
                    " AND workspace_id IS NULL"),
            {"ws": ws_id, "oid": org_id},
        )
        # 无组织的项目（organization_id IS NULL，0050 之前允许）留空，由代码路径兜底。
        # 成员回填：org_member → workspace_member，角色映射见模块 docstring。
        # 同 (workspace, user) 已存在则跳过（重跑/降级再升级的幂等保险）。
        members = bind.execute(
            sa.text("SELECT user_id, role_code FROM org_member WHERE org_id = :oid"),
            {"oid": org_id},
        ).fetchall()
        for user_id, org_role in members:
            dup = bind.execute(
                sa.text("SELECT 1 FROM workspace_member WHERE workspace_id = :w AND user_id = :u"),
                {"w": ws_id, "u": user_id},
            ).first()
            if dup:
                continue
            bind.execute(
                sa.text(
                    "INSERT INTO workspace_member (id, workspace_id, user_id, role_code,"
                    " created_at, updated_at) VALUES (:id, :w, :u, :r, :now, :now)"
                ),
                {
                    "id": str(uuid.uuid4()), "w": ws_id, "u": user_id,
                    "r": "WORKSPACE_ADMIN" if org_role == "ORG_ADMIN" else "WORKSPACE_MEMBER",
                    "now": now,
                },
            )


def downgrade() -> None:
    op.drop_index("ix_project_workspace_id", table_name="project")
    op.drop_column("project", "workspace_id")
    op.drop_table("workspace_quota")
    op.drop_table("workspace_member")
