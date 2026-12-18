"""0112：缺口② 计划评论表 `plan_comment`（2026-12-17，设计 §3.2 缺口②）。

## 为什么是一张新表，而不是往既有表上加列

评论的真相是「某人就某个计划说了一句话」。本仓评论**按域分表**（defect_comment 0028 /
functional_case_comment 0033 / case_review_comment 0105 / plan_comment 本条），MS 把三域
评论压进一张 `test_case_comment` 靠的是判别列 `type`（CASE/PLAN/REVIEW），本仓那张表
对计划评论而言恒为 PLAN ⇒ 不建判别列，表名本身就是类型（`plan_comment`）。

## 列集合逐字段对齐三份金线

与 `functional_case_comment`（0033，一根父指针）/ `case_review_comment`（0105，两根父指针）
**同形**：`id / <父指针> / parent_id / content / reply_user_id / created_by / created_at /
updated_at` + 冗余 `project_id`。计划评论只有一根父指针 `plan_id`（评论对象是整个计划，
不是计划里的某条用例），所以列集合与功能用例评论（一根 case_id）逐列同形，只是父指针
从 case_id 换成 plan_id。这是被评论对象的身份决定的，不是分叉。

MS 侧 `TestCaseComment.java` 另有 `type` / `status` 两列刻意**不建**：本仓按域分表后
type 恒为 PLAN；status 是 MS「提交结论时顺带往评论流记一笔留痕」的产物，本仓的留痕落在
各自结论表，评论表里这一族值没有任何写入方——有列没写入方就是债（同 0105 不建 notifier
的裁定，`defect/models.py:249`）。

无外键（全库纪律）：级联写在应用层同事务——`_purge_plan`（删计划时按 plan_id 删净本表）
与 `plan_comment_delete`（删父评论连子回复）。

## 类型选型

- `content`：`Text`（三份金线同档）。长度上限是入参层的 `max_length=5000`
  （`testplan/schemas.py` PlanCommentAddIn），不在库里再钉一道。
- `reply_user_id`：`String(36)` **可空**、**不建索引**。只在渲染「回复 @某人」时随本批行
  一起解名（`_user_names` 一次 in 查），没有「按被回复者查我的评论」这种读者（三份金线
  同样不带索引）。用户被删后悬空由前端按未知用户渲染。
- `created_by`：`String(36)` **非空**。评论必须答得出是谁说的。
- 四根 id 列 `String(36)`：与全仓所有 id 列同档。
- `created_at` / `updated_at`：`sa.DateTime()` + `nullable=False`。迁移侧写裸 `DateTime`
  是本仓所有时刻列的写法（0028/0033/0105 的评论表逐字同型），UTC naive 由**模型侧**的
  `UtcDateTime`（`TimestampMixin`）负责。

## 索引

`project_id` / `plan_id` / `parent_id` 三根各建一条单列索引（`index=True` 交给 alembic
命名 = `ix_<表>_<列>`，正是本仓手写口径）。读者形状：列表页按 `project_id + plan_id`
两条件取这组行；`parent_id` 那条服务于「删父评论连子回复」那条 DELETE 与 reply_user
解名的父子拼接。与 0033（功能用例评论，同样是单父指针）逐列同形。

## 零回填

新建表，没有存量行，一条 UPDATE 都没有。

## downgrade

`drop_table("plan_comment")` + 先显式脱掉三条索引。这张表只装计划评论，降级 = 计划里的
讨论丢失，计划本体、关联行、报告一行都不动（它们是计划域别的东西）——所以 downgrade 之后
`upgrade` 回来是干净的空表。MySQL 删表会连带删掉表上的索引，这里仍逐条 `drop_index`：
与 upgrade 里 `index=True` 生成的三条索引一一对应（0105 的 downgrade 同法）。

Revision ID: 0112
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0112"
down_revision: str | None = "0111"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "plan_comment"
# 三根带索引的列：upgrade 建索引与 downgrade 脱索引共用这一份名单，
# 两边漏一条就当场对不上（不靠人眼数）。顺序即建表时的列顺序。
_INDEXED = ("project_id", "plan_id", "parent_id")


def upgrade() -> None:
    op.create_table(
        _TABLE,
        sa.Column("id", sa.String(36), nullable=False, primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("plan_id", sa.String(36), nullable=False, index=True),
        sa.Column("parent_id", sa.String(36), nullable=True, index=True),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("reply_user_id", sa.String(36), nullable=True),
        sa.Column("created_by", sa.String(36), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )


def downgrade() -> None:
    for col in _INDEXED:
        op.drop_index(f"ix_{_TABLE}_{col}", table_name=_TABLE)
    op.drop_table(_TABLE)
