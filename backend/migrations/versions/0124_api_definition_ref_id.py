"""0124：api_definition 加跨版本引用 ID（ref_id）+ 唯一约束换版本作用域。

缺口 P2-9（发布版本机制，models.py:16 早已标注）：对齐 MeterSphere 的接口定义版本语义——
同一条接口的多个版本行共享 ref_id（血缘键），靠 (ref_id, version_id) 定位「某接口在某版本
的那一行」。MS 的做法（ApiDefinitionService.java:841 test.setRefId(oldApi.getRefId())）：
编辑时若目标版本无该接口，插入新行并原样继承旧行的 ref_id；每个 ref_id 只有一个 latest 版本。

本迁移做两件事：

1. 加 ref_id(String36, nullable=True, index=True)：跨版本引用 ID（血缘键）。
   存量回填：ref_id IS NULL 的行回填 ref_id = id（每条现有接口自成一条版本线，
   同 MS createNewVersionOrNot 首版语义：ref_id 缺省时用 id 自己；同 0115 对
   functional_case 的回填口径）。

2. 唯一约束 (project_id, name) → (project_id, name, version_id)：MS 语义下「同一条接口在
   不同版本各有一行」是合法的（靠 ref_id 串起版本线），旧约束 (project_id, name) 会把
   跨版本同名的第二个版本行挡在 1062 之外。换约束后「同版本内同名」仍有 DB 兜底
   （比 0115 对 functional_case 的纯 drop 更强），跨版本同名从此放行。

   ⚠ MySQL 唯一索引对 NULL 放行：version_id=NULL 的老行彼此**不受这把约束保护**，
   同版本（NULL）同名可以落库，靠应用层查重兜底（api_definition_create/copy/batch_copy
   的重名检查对 NULL 版本单独按 version_id IS NULL 查）。这是 MySQL 唯一索引的固有
   语义，不是本迁移的取舍——0115 同款，见其文档串。

   **本迁移未落 dev 库**：dev 库停在更早的版本，本迁移等业主统一点头后再 upgrade。
   测试库不受影响：conftest 会话开始跑 alembic upgrade head。

## downgrade

downgrade 分两步，且**先去重再重建旧约束**（同 0115 对 functional_case 的先删多余行再
重建旧约束口径）：
- 去重规则（确定性）：同 (project_id, name) 分组内保留 ref_id = id 的那一行（首版行，
  血缘起点），其余跨版本行删除。依据：ref_id = id 的行是这条版本线的「原始行」，
  其余行都是它的派生（create_version / 编辑插新行都从它派生）；保留原始行最贴近
  「回到没有发布版本机制之前」的语义。
- 然后 drop 新约束 (project_id, name, version_id)、drop ref_id 索引、drop ref_id 列、
  重建旧约束 (project_id, name)。

Revision ID: 0124
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0124"
down_revision: str | None = "0123"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 1. 加列（可空：回填前的旧行此刻为 NULL）
    op.add_column("api_definition",
                  sa.Column("ref_id", sa.String(36), nullable=True))
    op.create_index("ix_api_definition_ref_id", "api_definition", ["ref_id"])
    # 2. 存量回填：ref_id = id（每条现有接口自成一条版本线）。
    # 用 UPDATE ... WHERE ref_id IS NULL，与 0115 对 functional_case 的回填同款。
    op.execute("UPDATE api_definition SET ref_id = id WHERE ref_id IS NULL")
    # 3. 唯一约束换版本作用域：(project_id, name) → (project_id, name, version_id)。
    # 先 drop 旧约束（名字 = uq_apidef_project_name，0006_api_def.py:32 创建、models.py:21 声明），
    # 再 create 新约束。新约束沿用同一个名字，便于 models.py 与迁移对得上。
    op.drop_constraint("uq_apidef_project_name", "api_definition", type_="unique")
    op.create_unique_constraint("uq_apidef_project_name", "api_definition",
                                ["project_id", "name", "version_id"])


def downgrade() -> None:
    # 1. 去重：同 (project_id, name) 分组内保留 ref_id = id 的首版行，删其余派生行。
    # 依据见文档串；这里用 DELETE ... WHERE ref_id <> id 一把删掉所有非首版行。
    op.execute("DELETE FROM api_definition WHERE ref_id IS NOT NULL AND ref_id <> id")
    # 2. drop 新约束（项目+名字+版本三元组）。
    op.drop_constraint("uq_apidef_project_name", "api_definition", type_="unique")
    # 3. drop ref_id 索引 + 列（顺序反了 MySQL 会因列上还有索引而拒绝 drop column）。
    op.drop_index("ix_api_definition_ref_id", table_name="api_definition")
    op.drop_column("api_definition", "ref_id")
    # 4. 重建旧约束 (project_id, name)。去重后每组至多一行，重建不会撞 1062。
    op.create_unique_constraint("uq_apidef_project_name", "api_definition",
                                ["project_id", "name"])
