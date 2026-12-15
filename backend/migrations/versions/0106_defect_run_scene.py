"""0106：`defect` 加三列「执行现场」指针（S-1 / D682）。

`source_run_id`(36) / `source_step_key`(64) / `source_row_no`(int)，三列一起回答同一句话：
「这个缺陷是**哪一次执行**的**哪一步**提出来的」。三列是一个整体 —— 只存 run 不存步骤，
缺陷说的是「这次跑挂了」；只存步骤不存 run，step_key 在别的执行里同名即歧义
（`step_key` 是 step_graph 的 node.key，跨 run 不唯一）。

**类型选型逐列有出处，不是随手给的宽度**：
- `source_run_id` String(36) = 全库 id 宽度（`new_id()` 出 uuid4，`execution/models.py:19`）；
  无外键，与本仓零 FK 纪律一致（级联写在 services 里，见下）。
- `source_step_key` String(64) = **必须与 `run_step_result.step_key`（`execution/models.py:87`）
  逐字符同宽**。这两列是同一根指针的两半，宽度不一致时「写进得去、JOIN 不上的形状」
  是库里最难查的一类债（长的那个静默截断，短的那个报 1406，两种都发生在跑起来之后）。
- `source_row_no` Integer = 与 `run_step_result.row_no` 同型同义，含同一条约定：
  **0 表示「非数据集展开的那一行」，不是 NULL**。row_no 在这里可空而 0 有含义，是因为
  缺陷可以只指到 run 而不指到某一行；「没指步骤」由 `source_step_key IS NULL` 表达，
  不由 row_no 表达 —— 一个事实只有一个说法。

**三列全可空、零回填**（0092/0104 同款纪律）：存量缺陷不知道自己是哪次执行提出来的
（历史上根本没有这条路），回填等于替历史编一个当时没做过的关联。NULL = 「这个缺陷没有
执行现场」，是真实状态而不是缺数据：手工建的缺陷、评审提出的缺陷，本来就没有现场。

**不建索引**：全仓零条按 `source_run_id` 反查缺陷的查询 —— 唯一的读路径是先按
`defect.id` 取到这一行，再顺指针去读现场。无读收益的索引只付写代价，判法与
`run_record.plan_id`（0085：「不建索引：全仓按 plan 维过滤 run_record 的读查询 0 条」）
同一把尺。哪天要做「缺陷列表按来自哪次执行筛」，那是新增读面时的决定，随那条查询一起加。

**级联写在应用层**（零 FK 的必然结果）：删 run 时不回头清这三列 ——
`defect.source_run_id` 指向已不存在的 run 是**允许留下的**，读取侧（`defect_scene`）按
`scene_status="missing"` 如实说「现场已随执行记录删除」，而不是把缺陷一起删掉、
或静默画个空。这与 `run_record.report_id` 被删侧置 NULL 的做法刻意不同：那一列的读侧
是「报告成员列表」（成员列表里挂一条孤儿是真脏），这三列的读侧是一张要如实报状态的小卡。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0106`，
`EXPECT["0106"] = []`：不建新表，判定走整库快照差集的「列」那条腿）。

Revision ID: 0106
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0106"
down_revision: str | None = "0105"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # 表名与列名一律字面量、不用变量：本仓有**读迁移源码文本**的判定
    # （tests/test_d187_defect_models.py 的「模型列 ↔ 迁移列」双向比对就是正则扫本函数里
    # 那三行增列调用），表名写成变量它就看不见 —— 0014/0065 那两条循环加列就是这么被
    # 漏认过 7 列与 5 列的（`scripts/check_migration_down.py` 的 `_effects` 注释记着这次事故）。
    # 同理：注释里**不许**出现可被那条正则匹配的示例片段 —— 它会把示例里的占位名
    # 当成一条真列，判成「迁移有、模型没有」（本刀实测踩过）。
    op.add_column("defect", sa.Column("source_run_id", sa.String(length=36), nullable=True))
    op.add_column("defect", sa.Column("source_step_key", sa.String(length=64), nullable=True))
    op.add_column("defect", sa.Column("source_row_no", sa.Integer(), nullable=True))


def downgrade() -> None:
    # 没有索引要脱（本迁移不建索引），但逐列显式 drop：`source_row_no` 先删、指针最后删，
    # 与 up 的添加顺序相反 —— 万一哪天有人给这三列补了索引，顺序反了会撞
    # 「cannot drop column ... indexed」，而对称的顺序让那种改动只需在两侧各加一行。
    op.drop_column("defect", "source_row_no")
    op.drop_column("defect", "source_step_key")
    op.drop_column("defect", "source_run_id")
