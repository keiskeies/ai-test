"""0123：perf_case 关注人（D601，台账 gap-E :76）。

MS 性能测试列表行内 `关注 / 取消关注`（`GET /performance/test/follow/{id}`）在本仓
性能域零命中（`grep -rn follow app/modules/performance/` 当时为空）。本迁移建一张
`perf_case_follower`，把这一格补上。变更历史不建表：复用 `object_change`（台账 :76 原话
「变更历史可复用 objectchange」），写入腿在 `perf_case_update` 里 record_change，读取腿
是性能域自己的 change-list 端点（见 services.perf_case_change_list）。

形状逐字照 0075（api_definition/api_case/scenario_follower）与 0028（defect_follower）、
0043（plan_follower）：

- **复合主键 (case_id, user_id)**：同一人对同一用例只有一行，唯一性由主键给，不另建唯一键。
- **不建 `followed` 冗余列**：真相是「这一行在不在」。加一列布尔就得再管它的置位/清位，
  而那正是能写歪的地方（台账 §125.3，0075 文档串同一条纪律）。
- **`project_id` 冗余且带索引**：为的是「只看我关注的」那条列表 SQL 能直接按项目过滤，
  不用回表连主对象（同 0075 的理由）。
- **无外键**：全仓纪律。软删（回收站）**不清**关注行——与功能用例/场景同款：回收再恢复，
  关注还在（用户可能先关注等恢复）。perf_case 无 purge（无硬删出口），所以也没有 purge
  侧的级联可写；取关是唯一删除路径（perf_case_unfollow）。

## downgrade

drop 一张表：结构没了不是数据丢了（同 0075/0072/0074 的纯建表 down 口径）。

## 本迁移当前**未落 dev 库**

dev 库停在 0119，本迁移与 0120/0121/0122 一并等业主统一点头后再 upgrade。
测试库不受影响：conftest 会话开始跑 alembic upgrade head。

Revision ID: 0123
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0123"
down_revision: str | None = "0122"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "perf_case_follower",
        sa.Column("case_id", sa.String(36), primary_key=True),
        sa.Column("user_id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("perf_case_follower")
