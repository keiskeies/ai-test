"""0070：误报规则加主体轴（D325）。

`fake_error` 表自 0035 起只有 `pattern` + `match_type`，规则无法说明「拿什么去比」——
执行期只能猜一个主体，猜错就是假命中（响应码里含 "500" 与响应体里含 "500" 是两回事）。
对齐 MeterSphere 的 `ErrorReportLibrary.errorCode`（Response Code / Headers / Data）。

- `subject DEFAULT 'any'`：既有行一律按「响应码+响应头+响应体」拼合文本比对。
  不选 MS 的「未知主体＝不匹配」：那会让升级前建好的规则集体静默失效，
  用户看到的是「规则还在但再也不生效」——比多命中更难查（假阴性）。
- `match_type` 沿用 0035 的 String(16)（`not_contains` 12 字符够放），不加宽、不改默认值，
  新增的 not_contains/equals/starts_with/ends_with 由 schema 与 shared/fake_error.py 双端守词表。

这条 down 在临时库真跑过 upgrade 0070 → downgrade -1（落 0069）→ upgrade 0070，并直接查
`information_schema.columns` 钉 `fake_error.subject` 真消失、真回来（2026-11-28，demo 库禁跑）。
跑法当时不是 `check_migration_down.py 0070`：那条脚本走 `downgrade -1`，只能验链尾，链尾是
0071，传 0070 当场拒跑；而它当时纯加列只有空 EXPECT 清单，drop_column 写错表名列名它看不见。
**同一天的后半段已把那个洞堵上**——判定清单由 alembic 渲染这条 rev 的 up 现算
（`scripts/check_migration_down.py::_effects`），查库改成整库快照做差集（`snap()`），纯加列的
链尾也有真断言；0070 不再是链尾时才需要一次性脚本，轮到它当链尾时直接跑通用脚本即可。

Revision ID: 0070
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0070"
down_revision: str | None = "0069"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "fake_error",
        sa.Column("subject", sa.String(16), nullable=False, server_default="any"),
    )


def downgrade() -> None:
    op.drop_column("fake_error", "subject")
