"""0103：把默认版本守卫之前留下的 `version_id IS NULL` 资产挂回本项目的默认版本。

缺陷（2026-12-13，见 `app/core/versioning.py` 模块说明）：v1.0.0 原先只由**读路径**
（打开列表页 → options）惰性建行，创建路径只 SELECT。于是「新建项目后直接建资产、
中间没人打开过任何列表页」这条路上资产带 NULL 落库；下一步 options 把默认版本建出来
并应用为顶栏筛选条件，精确等值匹配不到 NULL 行 → 界面「共 0 条」，东西建出来了但
用户看不见。守卫已在 `core/versioning.default_version_id` 修好（新建不再产生 NULL），
这条迁移负责历史那批。

回填口径（宁窄勿宽，两条都是硬条件）：
1. 只认**本项目**的 open + latest 那一行 —— 无跨项目、拿不到就整组跳过，绝不编 id；
2. 只回填「比本项目**最早**那条版本行更老」的 NULL 资产。缺陷的唯一形状是「版本行还
   不存在时创建」。反过来的 NULL（资产比版本行更新）是用户显式解绑的结果
   （`version_update` / 编辑里把版本清空），那是事实不是孤儿，不许顺手救回来。
   界取 MIN(所有版本行) 而不是 open+latest 那一行的时间：用户后建版本并设为最新时，
   「最新」这行比项目第一个版本新，拿它当界会把「第一个版本之后的人为解绑」误判成孤儿。

dev 库实测：14 行 —— api_definition 4 / api_case 3 / functional_case 2 / perf_case 0 /
scenario 5，全部落在同一个已有版本行的项目里，且全部早于该项目的第一个版本行。
量具是两只只读探针（`backend/.tmp/sdd/null_version_backlog.py` 数成因，
`null_backfill_predict.py` 用本文件这段谓词预演改动集）：后者数到 14 行、
「被口径挡住」0 行、歧义项目 0 个 —— 即这个谓词命中全部 14 行、零条误伤。

downgrade 逐行退回 NULL，靠随本迁移建的账本表认行（0067 的 down 是整族 `SET NULL`，
那会把用户之后自己挂上的版本一起清掉 —— 数据丢了还看不出来，这里不照抄）。
账本用 `op.create_table` 而不用裸 SQL 建：`scripts/check_migration_down.py` 的判定清单
由 alembic 渲染这条 up 的 DDL 现算，裸 SQL 它看不见，判定会退化成「什么都不查也通过」。

Revision ID: 0103
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0103"
down_revision: str | None = "0102"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# 五个带版本的业务表，与 `app/core/versioning.resolve_version_id` 的写入口径同源：
# 以后新表带 version_id 要同时加进来，否则它享受不到守卫、也躲不过这条回填。
TABLES: tuple[str, ...] = (
    "api_definition",
    "api_case",
    "functional_case",
    "perf_case",
    "scenario",
)

LEDGER = "alembic_0103_version_backfill"

# 每个项目「挂哪个版本」+「时间界在哪」一条子查询算完，五个表共用同一段 —— 口径写五遍
# 就是五处会漂移的地方。
# `latest_rows = 1` 是必需的不是洁癖：「每项目同时只有一个 latest」只由服务层维持
# （`versioning/models.py` 的注释：set_latest 先全量置 false 再置 true），DB 层没有唯一索引
# —— 0065 只给 (project_id, name) 建了唯一约束。也就是说「两条 open+latest」是可达的
# （哪条路径漏一次置 false 就出现）。真出现时我不替用户猜哪条算默认，整组跳过：
# NULL 留着，界面上的「—」是诚实的，编一个 id 不是。
_JOIN = (
    " JOIN (SELECT project_id,"
    "             MIN(created_at) AS first_at,"
    "             SUM(status = 'open' AND latest = 1) AS latest_rows,"
    "             MIN(CASE WHEN status = 'open' AND latest = 1 THEN id END) AS version_id"
    "        FROM project_version GROUP BY project_id) f ON f.project_id = {t}.project_id"
)
# 多表 UPDATE 里 SET 必须在 WHERE **之前**（MySQL 的 UPDATE ... JOIN ... SET ... WHERE 语序；
# 把 SET 放最后实测 1064 语法错，第 1 步 upgrade 当场炸）。所以 JOIN 与 WHERE 分成两段。
_WHERE = (
    " WHERE {t}.version_id IS NULL AND {t}.created_at < f.first_at AND f.latest_rows = 1"
)


def upgrade() -> None:
    op.create_table(
        LEDGER,
        sa.Column("table_name", sa.String(64), nullable=False),
        sa.Column("row_id", sa.String(36), nullable=False),
        sa.Column("project_id", sa.String(36), nullable=False),
        sa.PrimaryKeyConstraint("table_name", "row_id"),
    )
    conn = op.get_bind()
    for t in TABLES:
        # 先记账、再改值：谓词里有 `version_id IS NULL`，改完就再也认不出这批行了。
        conn.execute(sa.text(
            f"INSERT INTO {LEDGER} (table_name, row_id, project_id)"
            f" SELECT '{t}', {t}.id, {t}.project_id FROM {t}"
            + _JOIN.format(t=t) + _WHERE.format(t=t)
        ))
        conn.execute(sa.text(
            f"UPDATE {t}" + _JOIN.format(t=t)
            + f" SET {t}.version_id = f.version_id" + _WHERE.format(t=t)
        ))


def downgrade() -> None:
    conn = op.get_bind()
    for t in TABLES:
        conn.execute(sa.text(
            f"UPDATE {t} JOIN {LEDGER} l ON l.table_name = '{t}' AND l.row_id = {t}.id"
            f" SET {t}.version_id = NULL"
        ))
    op.drop_table(LEDGER)
