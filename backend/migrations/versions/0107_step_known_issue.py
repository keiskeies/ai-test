"""0107：步骤级「已知问题」标记表 `run_step_known_issue`（S-1 / D682 ⑤ 的「标记为已知问题」腿）。

计划 ⑤ 原话：「『标记为已知问题』写 `fake_error` 并留操作人」。**业主 2026-12-15 裁定按
「新列不改口径」落地**：只记录谁标的、什么时候标的，**不改 `run_record.status`、不写
`fake_error`、不动任何通过率**（`fake_error` 是 D325 由误报规则算出来的结论，人手一按就把
一次真实故障从分子挪进「已执行、不追究」，那是产品裁定而不是这条记录该顺手做的事）。

**为什么是一张表，而不是给 `run_step_result` 加三列**：加列是这个改动最短的写法，但它会
**静默吃掉人敲下的结论**。保留期清理（`taskcenter/services.retention_cleanup`）搬冷表时
只取 `run_archive` 那 10 列镜像面（`taskcenter/services.py:461-470`），随后 **DELETE 整批
`run_step_result` 行**（同文件 :472-473）。标在热表列上的标记于是活不过 90 天保留期 ——
过了期报告显示「没人标过」，而它其实标过，这比不记更坏：人正是为了「这件事我们早就知道、
别再查了」才标的，那句话过期蒸发等于替历史改口。本仓对「过了保留期还要留下」的事实，
一律走独立引用面而不是热表列 —— 先例是 `run_archive` 自己（它存在的唯一理由就是
「引用面留、body shed」）。表 keyed by (run_id, step_key, row_no)，与 `run_step_result`
的复合 PK 同键同义，所以标记跟着那一步走，与热表行在不在无关。

**一行 = 当前是标记状态，撤销 = 删行**（而不是加一个 `cleared_at` 的两态列）：
「现在是已知问题吗」是这张表唯一被读的问题，两态列会让每个读腿都多背一条
`WHERE cleared_at IS NULL` —— 漏一处就是一个已撤销的标记复活。谁标的、什么时候、
撤销过几次，审计流（`@service` 的审计腿，`core/service.py` 的 `_audit_writer`）本来就记，
不在这里抄第二份。

**列选型逐条有出处**：
- 三列复合 PK `(run_id, step_key, row_no)` = 抄 `run_archive`（`execution/models.py:145-147`）
  与 `run_step_result` 的同名复合 PK；宽度逐字符对齐 `run_step_result`
  （`run_id` String(36) = 全库 id 宽度、`step_key` String(64)、`row_no` Integer 且
  **0 表示「非数据集展开的那一行」，不是 NULL**）。宽度不一致是库里最难查的债：
  写进得去、JOIN 不上，两种坏法都发生在跑起来之后。PK 已保证同键唯一，
  **不再叠一份同名 UniqueConstraint**（同 `run_archive` 那条注释：多一份就是 ORM 有、
  DDL 没有的漂移面，会被建表形状门判成多余索引）。
- `note` 用 **Text 可空**，不给定长：判据是仓内自由文本的既有选型
  （`functional/models.py:74` / `publiccase/models.py:55` 的 `remark` 都是 Text）。
  编一个 500 或 2000 出来就是魔数，而「为什么刚好是这个字数」没有答案。可空是因为
  「标记」这个动作本身已经说完主事实，note 是补充说明，不能强制人写一段话才准标记。
- `marked_by` String(36) **NOT NULL** + `marked_at` **DateTime NOT NULL**：id 宽度同全库
  String(36)。为什么不可空：任务卡原话是「标记为已知问题…**并留操作人**」，可空就是允许这个
  功能把自己最要紧的那半丢掉（界面上就会出现「已知问题 · 标记人 —」这种半句话）。唯一的写腿
  是那个 `@service`，它手里恒有 `ctx.user_id`（`core/service.py:46` 是必填字段，不是 Optional）
  与当前时刻，所以 NOT NULL 不约束任何真实使用方，只是把要求写成约束而不是靠注释提醒。
  `marked_at` 用裸 `DateTime`（naive UTC）**而不是 `UtcDateTime()`**：与同域
  `run_event.ts`（`execution/models.py:115`）同一选型，读腿走本模块既有的 `iso_dt`。
  关键是**和同载荷的其它时间列同族**：报告详情发的 started_at / finished_at / 制品 created_at
  全是裸列（`iso_dt` 对它出裸串），标记时间若挂 `UtcDateTime` 就会在同一份载荷里多出一种
  带 `+00:00` 的形状 —— 那正是 `web/src/shared/timefmt.ts` 表头记着的 R68 事故源。
  `UtcDateTime` 那一族只覆盖 TimestampMixin 的 created_at/updated_at。

**零回填、零外键、不建索引**（0092/0104/0106 同款纪律）：这张表新建，没有存量可回填。
零 FK 守本仓纪律（级联在 services 里）。不建索引：读路径只有两种，都走 PK ——
① 报告详情页拿 (run_id, step_key, row_no) 精确取一条；② 报告详情列表按 `run_id IN (...)`
取这一场的所有标记，`run_id` 是 PK 前缀，已经是最左前缀索引。没有第二种形状的查询，
所以没有第二条索引的收益（判法同 0085 `run_record.plan_id` 与 0106 那三列）。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0107`，
`EXPECT["0107"] = ["run_step_known_issue"]`：新建表走「表」那条腿的整库快照差集）。

Revision ID: 0107
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0107"
down_revision: str | None = "0106"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # 表名与列名一律字面量、不用变量，且注释里不出现可被判定正则匹配的示例片段 ——
    # 依据见 0106 同款注释（读迁移源码文本的判定会把示例名当成真列）。
    op.create_table(
        "run_step_known_issue",
        sa.Column("run_id", sa.String(length=36), nullable=False),
        sa.Column("step_key", sa.String(length=64), nullable=False),
        sa.Column("row_no", sa.Integer(), nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("marked_by", sa.String(length=36), nullable=False),
        sa.Column("marked_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("run_id", "step_key", "row_no", name="pk_run_step_known_issue"),
    )


def downgrade() -> None:
    # 整表 drop：这张表只被本端点读写，没有外部引用面需要留。
    # 撤销这条迁移会连带丢掉已打的标记 —— 与所有 down 的语义一致，不额外做备份。
    op.drop_table("run_step_known_issue")
