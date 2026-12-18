"""0117：public_script 加 tags 列（D639 P1，公共脚本标签）。

## 为什么加这一列

MS v2.10 的公共脚本（自定义脚本）列表带标签轴：脚本多了以后靠标签分拣（「前置处理」
「断言辅助」「数据构造」…）。本仓 public_script 此前只有 name/description/language，
脚本一多就只能靠名字搜。加 tags 后列表能按标签筛（FIND_IN_SET），与 defect/functional_case/
filelib 的标签口径一致（逗号串、去重保序、空 = 无标签，见 app/shared/tags.py）。

## 类型选型

String(500) 可空，与 filelib.file_entry.tags 同宽（同为项目内自由标签，不是中央字典）。
不加索引：唯一读路径是列表筛选的 FIND_IN_SET 与详情回显，全仓零高基数反查。
零回填：存量脚本 tags 全 NULL = 「没有标签」，与加列前事实一致。

## downgrade

drop 一列。脚本本体（内容/版本/启用态）一行不动。
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0117"
down_revision: str | None = "0116"


def upgrade() -> None:
    op.add_column("public_script", sa.Column("tags", sa.String(length=500), nullable=True))


def downgrade() -> None:
    op.drop_column("public_script", "tags")
