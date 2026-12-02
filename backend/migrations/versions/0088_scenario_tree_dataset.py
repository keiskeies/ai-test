"""0088：scenario 加 `tree_dataset` 一列（D392 / D352 CSV 场景级数据驱动，台账 §210.61.22）。

D352 五种变量类型里 CSV 那一格＝**场景级 group-share 数据驱动**：整棵 step_graph 包一层
「N 行循环」（一行＝一趟、整图每行跑一次），行与行共享游标语义（shareMode=group）。

存法（口径 §210.61.22 已裁）：`Scenario.tree_dataset: JSON`（nullable），形状
`{"columns": [...], "rows": [[...], ...]}`。MS 侧是 `CsvVariable`（上传的 `ApiFile`＋
`variableNames` 列头），本仓第一刀偏离＝**inline JSON 非文件**（场景无「文件资产挂变量」的
既有腿、零跨模块 import 守 scenario 独立性契约）；要接文件资产另开卡。

为什么**不建表**（同 0085 纯加列纪律）：行×列就是 scenario 的一份配置快照，跟
`variables`/`var_types`（models.py:30/34）同层、同读点，不需要独立表；建表＝给「一行场景配置」
多一张要 join 的表，零读点收益。`NULL`＝无数据集＝既有场景零行为变化（零回填、零 422 陷阱）。
不建索引：本列只在 run 装配期按 `scenario.id` 主键读一次（orchestration 两路装配点），没有
任何「按数据集列过滤场景」的读查询。

⚠ 纯加列在整库快照差集里看不见（没有新表），真断言在
`tests/test_d392_tree_dataset.py`：N 行场景跑一趟＝N 趟步明细（`row_no=pass_no`）、无数据集
场景零变化、export→import 往返不丢 `tree_dataset`。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0088`，
`EXPECT["0088"] = []`），demo 库禁跑（禁令）。

Revision ID: 0088
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0088"
down_revision: str | None = "0087"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("scenario", sa.Column("tree_dataset", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("scenario", "tree_dataset")
