"""0087：报告保留期冷表 `run_archive`（D389 / 蓝图 §8.8，台账 §210.61）。

蓝图 §8.8 拆成三条：① 步骤明细转冷表 run_archive；② 明细删（热表）；③ 报告列表与统计
永久保留。本表承载 ①：镜像 `run_step_result` 的步骤引用面（每归档 run 的每个
step_key/row_no 一行），去掉 `detail`/`vars_snapshot` 两个重 body JSON（§210.61.18 第 2 点：
body 随保留期 shed，永久的是步骤树形状＋状态＋时延）。

复合 PK `(run_id, step_key, row_no)`＝热表 `run_step_result` 的 `uq_step_run_key_row`
同源（execution/models.py:68），兼作幂等/去重撞键面；不设代理 `id`、不叠 TimestampMixin、
不叠 archived_at（§210.61.18 第 2 点 PK 裁定：首列 run_id 已服务两处读者回落的前缀读，
少一列＝少一个迁移漂移面）。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0087`，
§210.61.13：建表形状同 0082/0083/0084，纯 create/drop ⇒ ⑧ 可跑）。

Revision ID: 0087
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0087"
down_revision: str | None = "0086"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "run_archive",
        # 前 3 列＝复合 PK（照 0084 干净形：primary_key=True 单声明，不叠 PrimaryKeyConstraint）
        sa.Column("run_id", sa.String(36), nullable=False, primary_key=True),
        sa.Column("step_key", sa.String(64), nullable=False, primary_key=True),
        sa.Column("row_no", sa.Integer(), nullable=False, primary_key=True),
        # 步骤形状＋状态＋时延（镜像 run_step_result 的引用面，无 body）
        sa.Column("kind", sa.String(24), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("parent_step_key", sa.String(64), nullable=True),
        sa.Column("subject_name", sa.String(200), nullable=True),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("elapsed_ms", sa.Integer(), nullable=True),
        sa.Column("row_total", sa.Integer(), nullable=True),
    )


def downgrade() -> None:
    op.drop_table("run_archive")
