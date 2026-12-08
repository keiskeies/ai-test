"""0097：mock_rule 绑定接口定义（对齐计划 2.3，G14 的单接口 MOCK Tab）。

Mock 域的现状是「服务 → 规则」两层：规则挂在 mock_service 下，按 method+path 匹配。
MS 的接口详情有 MOCK Tab——「这个接口的 Mock 规则」。两种接法里选了显式绑定：

- **加一列 `api_definition_id`（可空，NULL = 未绑定）**：从接口 MOCK Tab 创建的规则
  显式记住「为谁而生」。接口改 path 不动 Mock（Mock 匹配的是 mock 服务的
  path，本来就与接口真实 path 解耦——这正是 Mock 的意义）；列表反查
  「这个接口有哪些 Mock」是一次索引命中。
- 没选的路线：拿 method+path 猜关联。接口 path 一改 Mock「消失」，
  用户视角是「我配的 Mock 没了」——静默断链，本仓不接受（同「定义不出选哪条
  的指针列不建」判据的反面：这列定义得出，就建）。

零回填：存量规则本来就不是从某个接口建的，NULL 是它们的真话。
写入口 = mock 规则 create/update（绑定/解绑）与 api MOCK Tab 的创建路径；
读方 = MOCK Tab 列表与规则详情回显。删除接口定义不级联删规则（接口进回收站时
Mock 还得继续演——Mock 的存在理由常常就是「后端还没写好/已经下线」）。

downgrade 删列：绑定关系随列消失，规则本体与 mock 服务不动。

Revision ID: 0097
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0097"
down_revision: str | None = "0096"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("mock_rule", sa.Column("api_definition_id", sa.String(36), nullable=True))
    op.create_index("ix_mock_rule_api_definition_id", "mock_rule", ["api_definition_id"])


def downgrade() -> None:
    op.drop_index("ix_mock_rule_api_definition_id", table_name="mock_rule")
    op.drop_column("mock_rule", "api_definition_id")
