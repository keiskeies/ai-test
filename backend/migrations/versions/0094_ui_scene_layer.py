"""0094：ui_case 场景化增列（对齐计划 D4，G04）。

D4 的判断是「ui_case 本身就是场景」——steps 就是场景步骤，不另起一套模型。
本迁移把场景语义需要的四个属性补到 ui_case 上，全部可空/有保守默认，零回填
（存量用例的场景属性 = 当时没这件事，列值必须表达「没设过」而不是编一个）：

- `browser`：浏览器取值词表的真源是执行器——execution/ui_core.py 只起 chromium，
  `browser_channel` 扩展为 ""(内置 chromium)/chrome/msedge（ui_core.py:203-209 的
  启动分支与报错文案就是词表的出处）。所以词表是三值 chromium/chrome/msedge，
  **不预抄 MS 的 firefox**：我们跑不了它，存一个执行器会拒绝的值 = 列会撒谎。
  NULL = 未指定（执行时落项目设置/全局默认），chromium = 显式指定内置核。
- `performance_mode`：MS 的「性能模式」= 跳过截图与等待放大、追求吞吐。执行器
  现在没有这条路，列先立写入方（编辑器开关）与读方（执行器分支归 3.2/3.3 的实现），
  server_default '0' 与存量语义一致（当时确实没开）。
- `variables`（JSON 列表 [{name,value,remark}]）：场景变量，步骤里 ${name} 引用。
  NULL = 无变量，不撒空数组——空数组与 NULL 在「复制用例」路径上语义相同，
  但 NULL 让「从没配过」在变更记录里可读。
- `suite_id`：UI 套件（测试集）归属，指向本迁移建的 ui_suite。NULL = 不在任何套件。
  建表而不是只加列：MS 的 UI 场景列表有「测试集合」维度且套件要参与执行入口
  （按套件跑），没有容器行就没有「这个集合里有什么」的查询落点。

ui_suite 形状照 ui_module 同族（项目内软分组 + 排序 + 回收站状态词表复用
STATUS_NORMAL/RECYCLED 的 ui 口径由服务层把关；名称项目内唯一——模块/用例两张表
都钉了 uq，套件按同族纪律钉）。

downgrade 逆序：先删引用方列（ui_case.suite_id），再删被引用表 ui_suite。
本迁移不删任何数据表之外的东西；ui_case 四列随 drop_column 消失，
drop 后那些场景配置无处可去——这正是 downgrade 的诚实语义（结构没了，配置没了），
不假装能保住。

Revision ID: 0094
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0094"
down_revision: str | None = "0093"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "ui_suite",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        # 词表同 ui_module.status（normal/recycled）：套件是分组容器，回收站语义跟模块走。
        sa.Column("status", sa.String(16), nullable=False, server_default="normal"),
        sa.Column("sort", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_by", sa.String(36), nullable=True),
        sa.Column("updated_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("project_id", "name", name="uq_ui_suite_project_name"),
    )

    op.add_column("ui_case", sa.Column("browser", sa.String(16), nullable=True))
    op.add_column("ui_case", sa.Column("performance_mode", sa.Boolean(),
                                       nullable=False, server_default="0"))
    op.add_column("ui_case", sa.Column("variables", sa.JSON(), nullable=True))
    op.add_column("ui_case", sa.Column("suite_id", sa.String(36), nullable=True))
    op.create_index("ix_ui_case_suite_id", "ui_case", ["suite_id"])


def downgrade() -> None:
    op.drop_index("ix_ui_case_suite_id", table_name="ui_case")
    op.drop_column("ui_case", "suite_id")
    op.drop_column("ui_case", "variables")
    op.drop_column("ui_case", "performance_mode")
    op.drop_column("ui_case", "browser")
    op.drop_table("ui_suite")
