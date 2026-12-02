"""0077：接口用例加 `extractors` 一列（D356，审计 B8 第二刀）。

`api_case` 加一列 JSON：`{var, expr, from}` 数组，`from` 词表 = `shared/extract.py`
的 `EXTRACT_SOURCES` 三选（词表不动，见台账 §165.2）。

为什么是**新列**而不是塞进 `request` 覆盖层：
- `request` 的键集是「请求形状」（`OVERLAY_KEYS`：method/url/params/headers/body/timeout…），
  提取器发生在**响应回来之后**，不是发出去的东西的一部分。塞进去会让「定义←用例」的
  按键合并把一个执行期动作当成请求覆盖项，`merge_request` 得为它特判一条。
- 塞进 `request["assertions"]` 更糟：那会让提取行进入断言判定口径（`RunResult.passed()`
  直接 `all(a["passed"])`），一条「取不到 token」从「这步没跑完」变成「断言没过」，
  报告结论就变了。

为什么可空且无默认：没配提取器是绝大多数用例的真实现状，`None` 与「空数组」在执行侧
同路（`apply_extractors` 空值直接返回，不建 `extracted` 键），老数据零迁移、
老用例的请求/响应快照逐字不变。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0077`，
`EXPECT["0077"] = []`），demo 库禁跑（禁令）。
⚠ 纯加列在整库快照差集里是「没有新表」，所以它的真断言在 `tests/test_d356_case_extractors.py`
（列写得进、读得出、清得掉，且执行后真产出变量）。

Revision ID: 0077
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0077"
down_revision: str | None = "0076"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("api_case", sa.Column("extractors", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("api_case", "extractors")
