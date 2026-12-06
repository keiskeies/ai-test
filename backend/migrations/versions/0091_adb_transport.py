"""0091：adb_device 加 `transport` 与 `hw_serial` 两列（D410 / 计划 §4.1）。

为什么要加列而不是塞进 `last_state` JSON：

- `transport` 是**执行核每条命令前都要读的判别式**（连接计划矩阵的唯一入参），而且
  `ADB_DEVICE_LIST_FILTER` 要能筛「连接方式」——JSON 里的值既不能进 WHERE 也不能进白名单。
- `hw_serial`（`getprop ro.serialno` 的一次性快照）是**设备身份键**：无线设备的 `ip:port`
  每次重启都漂（§2.5），要靠它把新地址认领回同一行；认领是 join 查询，不是逐行解 JSON。

`transport` 默认 `tcpip`＝**现状语义**（现存设备全是「先 adb connect 再入库」的经典网络通路），
所以本迁移**零回填**：给历史行写别的值等于替它们编一个没发生过的接入方式（D410-b）。
`connect_type`（wifi/usb 粗分类）一字不动——它一列两义才是问题，解法是加第三维而不是改它。

`serial` 列宽 `String(64)` 不改类型：`wireless_mdns` 存 dns-sd 实例名（§2.9）也够放，
取值域变宽是**语义**变化，不是长度变化。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0091`，
`EXPECT["0091"] = []`）。

Revision ID: 0091
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0091"
down_revision: str | None = "0090"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "adb_device",
        sa.Column("transport", sa.String(length=16), nullable=False,
                  server_default="tcpip"),
    )
    op.add_column(
        "adb_device",
        sa.Column("hw_serial", sa.String(length=64), nullable=True),
    )
    # 认领是「按硬件序列号找那一行」的点查，没索引就是全表扫（心跳每 15s 一轮）。
    op.create_index("ix_adb_device_hw_serial", "adb_device", ["hw_serial"])


def downgrade() -> None:
    op.drop_index("ix_adb_device_hw_serial", table_name="adb_device")
    op.drop_column("adb_device", "hw_serial")
    op.drop_column("adb_device", "transport")
