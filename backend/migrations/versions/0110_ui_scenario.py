"""0110：UI 场景实体（`ui_scenario`）—— 多步骤组合 + 环境 + 变量，一次执行一份报告。

设计文档 §4.7 把 `ui_scenario` 立成与 `ui_case`（扁平命令列表）、`ui_suite`（纯分组）并列的
第三个 UI 一等对象。区别在执行语义：ui_case 是「一条命令列表跑一遍」，ui_scenario 是「把多条
步骤组合起来、带自己的环境与变量、跑一次出一份报告」—— 对齐 MeterSphere 的同名实体
（`ui_scenario` 表，字段见其 V115__1.20__release.sql 的 scenario_definition / environment_json /
variables 三件套）。

## 1. 这张表存什么

- `steps`（JSON，NOT NULL）：步骤数组，与 ui_case.steps 同款扁平命令列表（§7.2 协议），
  **不是**画布 DAG——UI 场景的步骤仍是顺序命令，组合体现在「一个场景多步、可引用环境/变量」，
  不引入 scenario 的 node/edge 图（那套是接口场景的，UI 场景用不上，照抄只会多一层没人读的图）。
- `variables`（JSON，可空）：场景级变量（名字→值），执行时喂给步骤的参数插值。NULL = 从未配过，
  与 {}（配过且清空）有别——同 ui_case.variables 的口径。
- `environment_json`（JSON，可空）：场景级环境映射（MS 同名）。一期只落列不消费——执行核
  （execution/ui_core.py）今天读的是 run 级 env_id；环境映射的执行语义留给后续批次，本条只
  把「场景能说出自己绑哪套环境」这一格立起来（有 schema 没写入方是本仓判据禁的病，所以执行
  接线与这张表同批落，见 W1 派发的 ui_scenario_run service）。
- `env_id`（可空）：场景默认环境，与 ui_case.env_id 同义（执行器解析入口）。

## 2. 为什么带 version（ui_case 特意不带，这张带）

§4.7 点名「版本管理」。ui_case 在 R104 明确不做乐观锁（多人同编一条命令列表概率低），但
UI 场景是多步骤组合资产、复用/引用面更广，MS 同款表也带 version 列。这里的 version 是**场景
内容版本号**（每次保存 +1），不是乐观锁令牌——前端不必携带旧值，冲突语义另说。R104 那条
「ui_case 无 version」的决定钉在 test_ui_models.py，与本表无关，不互相污染。

## 3. 唯一键与回收

`uq_ui_scenario_project_name(project_id, name)`：与 ui_case / ui_element / ui_suite 同款——
项目内同名唯一（含回收墓碑，删除走软删两态 status normal/recycled，不真删行）。
零外键（全库纪律）：module_id / env_id / owner_id 都只是指针，级联在 services 显式编码。

## 4. 索引口径

只有主键 + 唯一键。project_id / module_id / env_id 的读路径都是「拿着 project_id 取整页再过滤」
或「按主键取整行」，唯一键已覆盖 project_id 前缀；不建冗余索引（0109 同款纪律：读路径不
筛的列不建索引）。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（scripts/check_migration_down.py 0110，
EXPECT["0110"] = ["ui_scenario"]）：建一张表、掉一张表，正是「只属于这条 rev 的东西」的可验形式。

Revision ID: 0110
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0110"
down_revision: str | None = "0109"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # 列名一律字面量、不用变量（读迁移源码文本的判定会把示例名当成真列，0106/0107/0108/0109 同款）。
    # 列宽 36 = 主键/指针的文本长（UUID 串），全仓 id 列同款。
    op.create_table(
        "ui_scenario",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("module_id", sa.String(36), nullable=True, index=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("steps", sa.JSON(), nullable=False),
        sa.Column("variables", sa.JSON(), nullable=True),
        sa.Column("environment_json", sa.JSON(), nullable=True),
        sa.Column("env_id", sa.String(36), nullable=True, index=True),
        sa.Column("priority", sa.String(4), nullable=False, server_default="P2"),
        sa.Column("enabled", sa.SmallInteger(), nullable=False, server_default="1"),
        sa.Column("owner_id", sa.String(36), nullable=True, index=True),
        sa.Column("project_public", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("status", sa.String(16), nullable=False, server_default="normal"),
        sa.Column("step_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("last_run_at", sa.DateTime(), nullable=True),
        sa.Column("last_run_status", sa.String(16), nullable=True),
        sa.Column("updated_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("project_id", "name", name="uq_ui_scenario_project_name"),
    )


def downgrade() -> None:
    # 只建了这一张表、零索引零外键，按表名直接还原即可。
    op.drop_table("ui_scenario")

