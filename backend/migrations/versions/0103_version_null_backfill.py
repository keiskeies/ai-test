"""0103：把历史遗留的 `version_id IS NULL` 资产挂回本项目的默认版本。

口径的来由（业主 2026-12-13 裁定「保留回填，改 0065 的口径」）：`0065` 当年写明
「旧数据不回填假版本，前端画「—」」，这条迁移是对那句话的**有意推翻**，不是遗漏。
推翻成立的理由是口径变严了：0065 担心的是「编一个版本号出来」，而本迁移只把行挂到
**本项目库里已经存在**的 open+latest 那一行（就是顶栏筛选用掉的那一行），挂不上就整组
跳过 —— 没有任何 id 是造出来的，那句话担心的东西在这个谓词下不存在。

本文件的初稿把这批行说成「默认版本守卫的缺陷孤儿」，**那个归因是错的，已被实测推翻**，
留在这里防止下一个人照抄：守卫与 `resolve_version_id` 的十二个调用点都随 `dcd9187`
（2026-12-02）落地，dev 库最早那条 `project_version` 行是 2026-11-25，而这 14 行的
`created_at` 在 2026-11-14～11-24；再量一遍「2026-12-02 之后创建且仍为 NULL」＝ 五张表
全是 0 行。也就是说缺陷在 dev 上一个孤儿都没留下，这 14 行是 0065 自己选择不回填的
旧数据。守卫（`app/core/versioning.py` 模块说明）负责的是另一件事：让**新建**的资产不再
落 NULL —— 那条是修缺陷，这条是收旧账，两件事各自成立。

回填口径（宁窄勿宽，两条都是硬条件）：
1. 只认**本项目**的 open + latest 那一行 —— 无跨项目、拿不到就整组跳过，绝不编 id；
2. 只回填「比本项目**最早**那条版本行更老」的 NULL 资产（严格 `<`）。界取 MIN(所有版本行)
   而不是 open+latest 那一行的时间：用户后建版本并设为最新时，「最新」这行比项目第一个
   版本新，拿它当界会把「第一个版本之后的人为解绑」误判成孤儿。同一秒内创建的也一律不动
   （两侧都是 DATETIME(0) 秒精度，`<` 是刻意偏保守：少改几行只是旧账晚收一天）。
   残余风险要认明：如果用户对一条「比最早版本行更老」的资产**主动解绑**过，这次回填会把
   解绑抹掉。能兜住是因为账本表逐行记住了这批主键 —— `downgrade` 精确退回，不猜。

dev 库实测：14 行 —— api_definition 4 / api_case 3 / functional_case 2 / perf_case 0 /
scenario 5，全部落在同一个已有版本行的项目里，且全部早于该项目的第一个版本行。
量具是两只只读探针（`backend/.tmp/sdd/null_version_backlog.py` 数成因，
`null_backfill_predict.py` **import 本文件的 `_JOIN`/`_WHERE`** 预演改动集，所以预演
与真跑的谓词不可能漂移）：dev 数到 14 行、被口径挡住 0 行、歧义项目 0 个。
e2e 库（`pnpm e2e` 自起时会 upgrade 到这里）会改 **2515 行、分布在 1128 个项目**（去重后；
分表项目数 545/424/21/68/814 互相重叠，相加无意义）。NULL 总数 14700 行里剩下的两部分：
**3159 行**被上面第 2 条口径挡住（人为解绑或默认版本歧义），**9026 行**落在**一个版本行
都没有**的项目 —— 那批没版本可挂，被那个 INNER JOIN 天然跳过，不是漏网。

downgrade 逐行退回 NULL，靠随本迁移建的账本表认行（0067 的 down 是整族 `SET NULL`，
那会把用户之后自己挂上的版本一起清掉 —— 数据丢了还看不出来，这里不照抄）。
账本用 `op.create_table` 而不用裸 SQL 建：`scripts/check_migration_down.py` 的判定清单
由 alembic 渲染这条 up 的 DDL 现算，裸 SQL 它看不见，判定会退化成「什么都不查也通过」。
代价是这张表没有 ORM 模型（全仓唯一一张「链上表在 `Base.metadata` 之外」的），
`migrations/env.py` 头部写明：不进 autogenerate 清单的表，autogenerate 生成的 diff
就是「这张表该删掉」—— 将来谁跑 `alembic revision --autogenerate` 要盯住这一条。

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
