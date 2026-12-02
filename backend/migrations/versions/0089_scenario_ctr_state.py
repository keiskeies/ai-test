"""0089：scenario 加 `ctr_state` 一列（D394 COUNTER 全局持久游标，比 MS 宽的自研扩展）。

三格 COUNTER 里全局持久那一格＝跨 run 的活值游标：`Scenario.ctr_state: JSON`（nullable），
形状 `{name: int}`（每个 counter_global 变量一行活值游标指针）。镜像 0088 tree_dataset 的
纯加列纪律——行级游标跟 variables/var_types/tree_dataset 同层同读点，不建独立表（建表＝给
「一行场景配置」多一张要 join 的表，零读点收益）；也不走 Redis（守 scenario 独立性契约、
本仓无 Redis 常驻游标先例）。

`NULL`＝旧场景/没跑过＝既有零行为变化（零回填、零 422 陷阱）。不建索引：本列只在 run 装配
期按 `scenario.id` 主键读一次（manual 支认领窗），没有任何「按游标列过滤场景」的读查询。

⚠ 纯加列在整库快照差集里看不见（没有新表），真断言在 `tests/test_d394_ctr_global.py`：
两并发 manual run 同场景拿到**不同**活值（run1 得 start、run2 得 start+inc，无双用）、
失败 run 也消费一格、锁 end 后恒 end、NULL 旧场景零变化、导出/导入不往返 ctr_state（执行残留）。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0089`，
`EXPECT["0089"] = []`），demo 库禁跑（禁令）。

Revision ID: 0089
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0089"
down_revision: str | None = "0088"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("scenario", sa.Column("ctr_state", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("scenario", "ctr_state")
