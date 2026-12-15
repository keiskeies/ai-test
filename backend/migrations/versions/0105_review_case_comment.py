"""0105：D675 评审用例评论表 `case_review_comment`。

## 为什么是一张新表，而不是往既有表上加列

评论的真相是「某人就某对象说了一句话」，与本域的 `case_review_result`（结论历史）不是一件事：
结论历史回答「这条用例现在算通过吗、谁判的」，评论回答「为什么、有什么补充」，两者写入方与
生命周期都不同（结论历史 append-only 且随重新提审置 `active=False`，评论可改可删）。
把它们塞进同一张表要么给结论列加一个「无结论」的空值，要么给评论加一个「不是结论」的假 action。

也不是「往 `functional_case_comment` 加一根 review_id」：那张表的 `case_id` 说的是功能用例本体，
而这里评的是「**这个评审里的**这条用例」——同一用例可以同时在三个评审里，各自一套讨论。
MS 把三域评论压进一张 `test_case_comment` 靠的是判别列 `type`（CASE/PLAN/REVIEW），
本仓的评论本来就按域分表（`defect_comment` / `functional_case_comment`），于是那个判别列
恒为 REVIEW ⇒ 不建，改成把被评论对象用两根指针（review_id + case_id）钉住。

## 列集合逐字段对齐两份金线

与 `defect_comment`（0028）/ `functional_case_comment`（0033）**同形**：
`id / <父指针> / parent_id / content / reply_user_id / created_by / created_at / updated_at`
+ 冗余 `project_id`。差别只有父指针的根数（缺陷一根 `defect_id`、功能用例一根 `case_id`、
评审两根 `review_id + case_id`），这是被评论对象的身份决定的，不是分叉。

MS 侧 `TestCaseComment.java:9-25` 另有两列刻意**不建**：

- `type`（`TestCaseCommentType`）：跨域判别列，本仓按域分表后它只有一个取值。
- `status`（`TestCaseReviewCommentStatus` = Pass/UnPass/Again/RuleChange/ForcePass/
  ForceUnPass/StatusChange）：那是 MS「提交结论时顺带往评论流记一笔留痕」的产物
  （`TestCaseCommentService.java:74-82`，由 `TestReviewTestCaseService.java:401/516/644` 调）。
  本仓的留痕落在 `case_review_result`（append-only，比评论列得清），评论表里这一族值
  **没有任何写入方**——有列没写入方就是债，同 defect 不建 `notifier` 的裁定
  （`defect/models.py:249`）。

无外键（全库纪律）：级联写在应用层同事务——`review_delete` / `review_case_disassociate` /
`review_case_batch_disassociate` 三处，语义对齐 MS 的
`deleteByBelongIdAndCaseId`（`TestReviewTestCaseService.java:156`）。

## 类型选型

- `content`：`Text`。评论正文是富文本基座存 HTML/Markdown 的地方，`String(n)` 那一档
  在这族列上没有先例（两份金线都是 TEXT）；长度上限是入参层的 `max_length=5000`
  （`review/schemas.py`，与 defect/functional 的评论入参同值），不在库里再钉一道 ——
  库里钉 5000 而 TEXT 不钉，将来放宽入参时会多一处要记着同步的地方。
- `reply_user_id`：`String(36)` **可空**、**不建索引**。它只在渲染「回复 @某人」时随
  本批行一起解名（`_user_names` 一次 in 查），没有「按被回复者查我的评论」这种读者；
  两份金线同样不带索引，这里加就是第三份形状。用户被删后悬空由前端按未知用户渲染。
- `created_by`：`String(36)` **非空**。评论必须答得出是谁说的——不是可选展示位。
  （`case_review.created_by` 可空是它的历史形状，本表跟 defect/functional 的评论，不跟它。）
- 四根 id 列 `String(36)`：与全仓所有 id 列同档。
- `created_at` / `updated_at`：`sa.DateTime()` + `nullable=False`。迁移侧写裸 `DateTime`
  是本仓所有时刻列的写法（0028/0033 的评论表逐字同型），UTC naive 由**模型侧**的
  `UtcDateTime`（`TimestampMixin`）负责，读回时 attach tzinfo ⇒ 出参带 `+00:00`，
  与 defect/functional 的评论出参同一个形状。

## 索引

`project_id` / `review_id` / `case_id` / `parent_id` 四根各建一条单列索引，与 0028/0033
那两张评论表逐列同形（`index=True` 交给 alembic 命名 = `ix_<表>_<列>`，正是本仓手写口径）。
读者形状：列表页永远按 `project_id + review_id + case_id` 三条件取这组行，MySQL 挑
 `review_id` 或 `case_id` 都能把范围收到「一个评审 × 一条用例」；`parent_id` 那条服务于
「删父评论连子回复」那条 DELETE 与 `reply_user` 解名的父子拼接。
不建复合索引的依据：0028/0033 在同形状的查询上都没建，这里单建一条就是三张评论表两档
索引策略；将来真要按 (review_id, case_id) 排序扫再单独一条迁移补，那时三张表一起改。

## 零回填

新建表，没有存量行，一条 UPDATE 都没有。

## downgrade

`drop_table("case_review_comment")` + 先显式脱掉四条索引。这张表只装评论，降级 = 评审里的
讨论丢失，评审本体、关联行、结论历史一行都不动（它们是 0031 的东西）——所以 downgrade 之后
`upgrade` 回来是干净的空表，不需要任何前置数据修复。
MySQL 删表会连带删掉表上的索引，这里仍逐条 `drop_index`：与 upgrade 里 `index=True` 生成的
四条索引（`ix_<表>_<列>`，名字由测试从真库读回来钉）一一对应，读的人不必去查引擎会不会顺手
（0104 的 downgrade 同法）。

Revision ID: 0105
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0105"
down_revision: str | None = "0104"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "case_review_comment"
# 四根带索引的列：upgrade 建索引与 downgrade 脱索引共用这一份名单，
# 两边漏一条就当场对不上（不靠人眼数）。顺序即建表时的列顺序。
_INDEXED = ("project_id", "review_id", "case_id", "parent_id")


def upgrade() -> None:
    op.create_table(
        _TABLE,
        sa.Column("id", sa.String(36), nullable=False, primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("review_id", sa.String(36), nullable=False, index=True),
        sa.Column("case_id", sa.String(36), nullable=False, index=True),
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
