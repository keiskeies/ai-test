"""0109：R-6 —— 计划记住资源池（`plan_record.resource_pool_id`），投递级配置的默认值。

执行配置层（R-6）让计划能说出「这一批通常跑在哪个资源池上」。做之前物理上没有任何东西读
资源池：`resource_pool` 表有完整 CRUD，执行路径却对它零引用（`_run_info_snapshot()`
`testplan/services.py:3738-3740` 里那一格恒 null）—— 登记了一堆池，跑的时候一个都不认。
本列就是让执行路径第一次碰资源池的那一格。

## 1. 这一列答哪一问

答的是：**这个计划投递级配置的默认值是什么池** —— 执行按钮弹配置框时预填、`plan_execute`
投递前校验，都读这一格。它**不**答「这次跑完在哪个池」：那是投递那一刻的快照
（`run_info.resource_pool_id` + 名字，键已预留），池后来改名/删除不回头动历史报告的说法。

写入方 = `plan_update` 带 `resource_pool_set` 哨兵的分支（无哨兵 = 整单 PATCH 不动这一格；
哨兵是「传 null 清空」与「不传不改」在 pydantic 里分得开的唯一办法，理由同
`module_id`/`module_set`，`schemas.py:96-99`）。读取方 = `plan_execute` 的 `_verify_pool`
（归档门之后、`_plan_links()` 之前：三条腿一起满足「一条不投、一份报告不生、
`execution_times` 不加」）、执行配置弹窗的预填、报告详情 `run_info` 快照这一格。

## 2. 为什么不复用 `plan_execution_queue.resource_id`

那张表上唯一的 `resource_id` 现在装的是**被排队的对象**（`lk.subject_id`，台账 §6.5 修正②，
`services.py:4234`），MS 同位表的 `resourceId` 同样是**被排队的用例 id** —— 池是**投递级**
事实（一批 N 行共用一个），压进逐行的 `resource_id` 会把两个不同层级塞进同一格，
毁掉那张表唯一有用的第二问。所以池的身份进 `plan_record`（计划级设置）+ 投递快照，
**不进**队列行；那条 `resource_id` 与 `num` 一个字节不动。

## 3. 为什么可空、不回填、不建索引

- 可空：`plan_record` 加列一律可空（0092/0104/0108 同款先例），存量行 NULL = **「没选过池」**。
- 不回填：这一格当时根本不存在，从今天的池表反查一个填进去 = 拿今天的知识冒充历史
  （同 0104 的「存量 0 是真值」）；且 NULL 是有实际读法的一档（「没配置池 = 不校验、照旧投递」），
  回填反而抹掉了这一档。
- 不建索引：唯一读路径是**拿着计划主键取整行**（预填与校验都先有 `plan_record` 行），
  没有任何查询按 `resource_pool_id` 筛。零外键（全库纪律，级联在 services）：
  池被删不回头清这一格（本仓 `resource_pool_delete` 是裸 `db.delete`），悬空/停用的池
  由 `_verify_pool` 报 400 让人去弹窗改绑 —— 报错是让用户看见的唯一出口。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0109`，
`EXPECT["0109"] = []`：纯加列、零新表 ⇒ 空清单，列那条腿由 alembic 渲染 up 的 DDL 现算）。
实测凭据（2026-12-16 现跑，同一台机器同一份代码）：upgrade 后版本 `0109`、**124 张表 / 1251 列**；
downgrade -1 后版本 `0108`、掉表 `[]`、掉列 `['plan_record.resource_pool_id']`；再 upgrade → `0109`、
124/1251 原样。掉表为空 + 掉列恰好本列，正是「纯加列」这句话的可验形式。同一组数字也记在
`docs/2026-12-14-metersphere-parity-ledger.md` §5 的 R-6 行。

Revision ID: 0109
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0109"
down_revision: str | None = "0108"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # 列名一律字面量、不用变量，注释里不出现可被判定正则匹配的示例片段
    # （读迁移源码文本的判定会把示例名当成真列，0106/0107/0108 同款）。
    # 列宽 36 = 资源池主键的文本长（UUID 串），全仓 id 列同款（如 plan_record.id 本身）。
    op.add_column(
        "plan_record",
        sa.Column("resource_pool_id", sa.String(length=36), nullable=True),
    )


def downgrade() -> None:
    # 纯加一列、零索引零外键，按列名直接还原即可。
    op.drop_column("plan_record", "resource_pool_id")
