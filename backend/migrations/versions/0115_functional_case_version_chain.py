"""0115：functional_case 加版本链两列（ref_id/is_latest）+ drop num 唯一约束。

缺口⑥（用例版本链，设计 §4.5）：对齐 MeterSphere 的 test_case 版本语义——
同一条用例的多个版本共享 num（人读编号跨版本复用，TestCaseService.java:572
setNum(oldTestCase.getNum()) 原样继承），靠 ref_id 区分血缘、is_latest 标记当前版本。

本仓现状：UniqueConstraint("project_id", "num")（models.py:59）是有意为之的数据
完整性根。但「编辑即插新行」语义下同一条用例的所有版本行 (project_id, num,
ref_id) 完全相同、只有 id 不同（MS TestCaseService.java:572-573 setNum/setRefId
原样继承），任何含这三列的约束都会让插新行必撞。处置（lead 拍板，选项 2 对齐 MS）：
- 加 ref_id(String36, nullable=True, index=True)：血缘键。首版 ref_id=id（同 MS
  createNewVersionOrNot 首版语义：ref_id 缺省时用 id 自己）。
- 加 is_latest(SMALLINT NOT NULL DEFAULT 1)：当前版本标记。同 ref_id 血缘内唯一 latest。
- **drop 旧唯一约束 (project_id, num)，不加任何 num 相关唯一约束**（对齐 MS）。
  版本链里同一条用例的所有版本行 (project_id, num, ref_id) 完全相同、只有 id 不同，
  任何含这三列的约束都会让插新行必撞。MS test_case 本体无任何 num 相关唯一约束
  （V2__metersphere_ddl.sql:248 只有 PRIMARY KEY(id)），防重靠应用层
  createNewVersionOrNot + ref_id 血缘 + latest 标记。num 的并发防线是
  project_num_next 取号服务（services.py:197 MAX(num)+1），不是 DB 约束。
- 存量回填：现有行 ref_id IS NULL → 回填 ref_id = id（首版语义），is_latest=1。

downgrade 处置（别留坑）：旧约束 project_id+num 在「同 num 多行」上会撞。先把
同 (project_id,num) 下非 latest 的行删掉（那些是历史版本，回退到无版本链状态时
只保留 latest——历史版本链是新增能力，回退时不需要保留），再 add 回旧约束 +
drop 两列。
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0115"
down_revision: str | None = "0114"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 1. 加两列（先加列再回填，最后改约束——顺序反了会撞旧约束）
    op.add_column("functional_case",
                  sa.Column("ref_id", sa.String(36), nullable=True))
    op.add_column("functional_case",
                  sa.Column("is_latest", sa.SmallInteger(), nullable=False,
                            server_default="1"))
    op.create_index("ix_functional_case_ref_id", "functional_case", ["ref_id"])
    # 2. 存量回填：ref_id = id（首版语义），is_latest 已由 server_default 给 1
    op.execute("UPDATE functional_case SET ref_id = id WHERE ref_id IS NULL")
    # 3. drop 旧的两列唯一约束，**不加任何 num 相关唯一约束**（对齐 MS）。
    # 为什么：版本链里同一条用例的所有版本行 (project_id, num, ref_id) 完全相同、
    # 只有 id 不同（MS TestCaseService.java:572-573 setNum/setRefId 原样继承），
    # 任何含 (project_id, num, ref_id) 的约束都会让插新行必撞。MS test_case 本体
    # 无任何 num 相关唯一约束（V2__metersphere_ddl.sql:248 只有 PRIMARY KEY(id)），
    # 防重靠应用层 createNewVersionOrNot + ref_id 血缘 + latest 标记。num 的并发
    # 防线是 project_num_next 取号服务（services.py:197 MAX(num)+1），不是 DB 约束。
    op.drop_constraint("uq_functional_case_project_num", "functional_case",
                       type_="unique")


def downgrade() -> None:
    # 处置（见文件头）：同 (project_id,num) 下非 latest 的行是历史版本，回退到无版本链
    # 状态时只保留 latest——历史版本链是新增能力，回退时不需要保留。删掉它们旧约束
    # project_id+num 才不会撞。
    op.execute(
        "DELETE FROM functional_case WHERE is_latest = 0 AND ref_id IS NOT NULL"
    )
    op.create_unique_constraint("uq_functional_case_project_num",
                                "functional_case", ["project_id", "num"])
    op.drop_index("ix_functional_case_ref_id", table_name="functional_case")
    op.drop_column("functional_case", "is_latest")
    op.drop_column("functional_case", "ref_id")
