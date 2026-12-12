"""0100：各列表页加拖拽排序位 `sort`（2026-12-11，业主口径「所有列表页都加」）。

## 为什么是一把 `sort` 整数，而不是复用 created_at/id

用户拖出来的先后是一条**人工顺序**，没有别的列能表达它：created_at 是事实时间，
按它排会把拖拽结果当场抹掉。存一个整数是唯一诚实的落法（计划详情 plan_case_link
的 sort_order 已是同款先例，D206）。

## 为什么默认 0 且不是可空

0 = 「从未排过」。列表 ORDER BY 用 `shared.reorder.sort_key`：`sort = 0` 的行
整体排在排过的行之后、内部按各页原来的兜底键（id / created_at desc）稳定排列。
这样存量数据零回填，列表在没人拖过之前与今天逐字一致；新行出生 sort=0 也自然
落在末尾（业主口径：新建行排末尾）。可空会造出「NULL 到底是什么序」的悬空一格。

## 为什么一次迁移改九张表

九处是同一件事（列表拖拽排序），拆成九个迁移只会让 `alembic heads` 出现九个
并行分支的合并负担；一张 revision 里逐表 add_column，失败即整体回滚，库里
不会出现「一半表有 sort、一半没有」的半成品。ApiCase 与 UiSuite 早已有 sort
（api_case.sort / ui_suite.sort），本迁移不碰它们。

## downgrade

逐表 drop_column。注意：drop 之后用户拖出来的顺序会丢——这是降级的真实代价，
不在 downgrade 里偷偷转存到别处。
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0100"
down_revision: str | None = "0099"
branch_labels: str | None = None
depends_on: str | None = None

# 表名 → 该表模型里 sort 列的位置说明（写在这里给下一个人核对，不参与执行）
_TABLES = (
    "api_definition",
    "ui_case",
    "ui_element",
    "functional_case",
    "scenario",
    "defect",
    "adb_case",
    "file_entry",
    "plan_record",
)


def upgrade() -> None:
    for table in _TABLES:
        op.add_column(table, sa.Column("sort", sa.Integer(), nullable=False, server_default="0"))


def downgrade() -> None:
    for table in reversed(_TABLES):
        op.drop_column(table, "sort")
