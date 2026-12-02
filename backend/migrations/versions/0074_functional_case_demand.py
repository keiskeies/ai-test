"""0074：功能用例绑定需求单号（D330，审计 A9）。

`functional_case` 加一列 `demand_id`。MS 是 `demand_id varchar(120)` + `demand_name`
两列（`V78__v1.8_release.sql:78` 加列，`TestCaseService.batchRelateDemand:3518-3557` 写入），
**我们只加一列**，理由不是省事而是 MS 自己的代码给了形状：

- `batchRelateDemand:3530-3531`：`if (!equals(demandId, "other")) demandName = EMPTY;`
  —— 需求名**只在手打单号那一路存在**。表单同构（`CaseBaseInfo.vue:261` 的
  `v-if="form.demandId === 'other'"` 才显出 demandName 输入框）。
- 我们的 UI 没有需求平台选择器（`platform_ops` 的 `integration:*` 是 git 仓库集成，
  审计 :159-160 已排除），所以我们的 `demand_id` 恒等于 MS 的 `"other"` 那一路：
  用户手打的那串字同时是标识和显示文本。再加一列就是台账 §4-① 否掉 `EXECUTOR`/
  `MAINTAINER` 的同一个形状——**画得出来、解不出人的死选项**。
  ⚠ 将来真接 Azure/禅道时，选择器要「id 与显示名分离」，那时 `demand_name` 才是有消费方的列。

- **长度取 120 与 MS 同宽**（不取本仓惯用的 36/64）：这一列装的是**别家系统的单号**，
  长度不归我们定。截断需求单号比截断标题更坏——单号是对外的检索键，截了就查不回来，
  而且截断是静默的（MySQL 非严格模式）或 1406（严格模式），两种都不如给够宽度。
- **`index=True`**：MS 在列表高级搜索里按它筛（`ExtTestCaseMapper.xml:112-120`：
  `demand_id in (...)` / `demand_name like`），我们也开同一个筛选项（见
  `FUNCTIONAL_CASE_LIST_FILTER` 的 `demand_id`）。无索引时这是一张表的 LIKE 全扫。
  这也符合本仓「每列答得出谁写谁读」的口径：写 = create/update/批量编辑/批量复制，
  读 = 详情展示 + 列表出参 + 高级搜索。
- **可空、无默认**：没绑需求是真实常态（MS 也是 `null`），不拿空串冒充「已绑定但没写」。

这条 down 与 0072/0073 同法在临时库真跑 upgrade → downgrade -1 → upgrade
（`scripts/check_migration_down.py 0074`，`EXPECT["0074"] = []`），demo 库禁跑（禁令）。
⚠ 纯加列在整库快照差集里是「没有新表」，所以它的真断言在 `tests/test_d330_case_demand.py`
（列写进去、读回来、清空、按它筛得出行）。

Revision ID: 0074
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0074"
down_revision: str | None = "0073"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("functional_case", sa.Column("demand_id", sa.String(120), nullable=True))
    op.create_index("ix_functional_case_demand_id", "functional_case", ["demand_id"])


def downgrade() -> None:
    # 先删索引再删列：MySQL 的 drop_column 不会替连带索引收尾，反过来会留一条指向
    # 不存在列的索引（0065 的 version_id 同法：drop_index 在前、drop_column 在后）。
    op.drop_index("ix_functional_case_demand_id", table_name="functional_case")
    op.drop_column("functional_case", "demand_id")
