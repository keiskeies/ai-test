"""0081：mock_rule 加 `match_req` 一列（D357 Mock 入站请求维度匹配，台账 §210.36）。

Mock 此前只有「方法 + 路径」匹配（`match_rule` 只读 `method`/`path`），`MockRule.headers`/`body`
是**响应**内容。本刀补上「按入站请求头/参数分流」：`match_req` 存
{"headers": {k: v}, "params": {k: v}}，留空即纯方法+路径匹配（今天的行为，零回填）。

只做请求头 + query 参数两个维度；**请求体（body）与 TCP mock 不做**（§783 裁定：
body 无稳定标量比较语义、TCP 属基础设施依赖）。本刀只加列；匹配在 `match_rule` 的
`req_ctx` 参数上（纯加参，老调用逐字不变），前端规则编辑器加「匹配条件」输入。

⚠ 纯加列在整库快照差集里看不见（没有新表），真判据在 `tests/test_d357_mock_req_match.py`：
列在、`match_rule` 请求维度命中/落空、同优先级时带条件者胜、无条件的老规则行为逐字不变。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0081`，
`EXPECT["0081"] = []`），demo 库禁跑（禁令）。

Revision ID: 0081
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0081"
down_revision: str | None = "0080"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("mock_rule",
                  sa.Column("match_req", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("mock_rule", "match_req")
