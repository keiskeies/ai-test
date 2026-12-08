"""0098：项目生命周期（归档/软删）+ 计划报告「总结」一列（对齐计划 6.6/6.2，G10/G03）。

两件不相干的事放同一刀，是因为它们都是「给已有表加可空/有真默认值的列」，
链上少一次 head 抖动，且两者都没有 DML 回填、没有新表。

## 一 project：archived / deleted_at / deleted_by

现状：`project` 只有 `status`（String(16)，全库恒为 "normal"，无任何写入口改它）。
MS 的项目治理有三态：在用、归档、进回收站。为什么不复用 `status` 装三态：

- `status == "normal"` 是**现存读路径的谓词**（iam/personal_services.py 的工作台项目列表、
  iam/project_services.py 的列表列）。把三态折进一列，所有读路径必须同时改成
  `in_(...)`，改漏一处就是「归档项目从工作台消失」或「已删项目还在列表里」——
  这种漏改在 jsdom 和单测里都不红。拆成两轴后，**旧谓词继续为真**（归档/软删的行
  status 仍是 normal，被新谓词单独挡掉），旧读路径不需要一起改就不会说谎，
  新谓词可以逐条点名加、逐条加用例。
- 与 defect 的两轴先例同构（defect 的 `status` + `recycled`，models.py:139 起那段判断）。

两轴各自选型的依据：

- `archived`：**Boolean**。归档是列表/详情上的一个开关，界面只问「是不是归档」，
  没人问「什么时候归档的」（MS 也没展示）。Boolean 与 defect.recycled /
  ui_case 的 status 词表里「normal/recycled 一轴一列」的既有口径一致。
- `deleted_at`：**DateTime 可空**而不是 Boolean。软删必须能回答两件事——回收站列表要按
  删除时间倒序展示（MS 回收站有这一列），恢复要把这格置回 NULL。Boolean 装不下「何时」，
  而时间戳能同时表达「是否」（IS NULL / IS NOT NULL），存一份真相。同 share_link 的
  `revoked_at`、`expires_at` 用时间戳表达可逆状态的做法。
- `deleted_by`：String(36) 可空。审计口径——「谁删的」在回收站的恢复/彻底删除按钮上要能
  回显，且 audit_log 之外这一格是列表页一次 JOIN 就能拿到的就近副本。

零回填：存量项目全部是在用项目，`archived=0 / deleted_at=NULL` 是它们的真值，
不是「未知」——与 0071 的 `fake_error server_default 0` 同一口径。

写入方（本轮 Phase 6.3 落地，列先行因为链尾只剩一枚、多枚 ALTER 合并省一次抖动）：
`project_update`（archived 开关）、新增 `project_archive`/`project_unarchive`、
`project_delete` 从硬删改软删（写 deleted_at/deleted_by，见 project_services 改造）。
读取方：项目列表/详情/工作台项目列表统一加 `deleted_at IS NULL`；归档谓词决定
「只读态」（归档项目不可新建资产，验收 6.3）。

## 二 plan_report：summary

MS 的报告有「报告总结」——生成后由人补写的一段结论。本仓报告的快照纪律
（PlanReport docstring §二 2）冻结的是**内容列**（status + 七个计数 + 明细行），
理由是那九格是「生成时刻聚合结果的副本」，重算就会漂。总结不是副本：它是生成之后
由人写的判断，快照里根本没有这个源。所以它是一条**可编辑列**，与 D210 的 `name`
同类（元数据可改、内容不动），不构成对快照语义的例外破坏。

- `summary`：Text 可空。NULL = 还没人写过（不是「总结为空」——写空的语义由空串承担）。
- 写入方 = `plan_report_update`（Phase 1.2 新增，perm testplan:report:update，与改名同权限位）；
  读取方 = 报告详情、报告预览（1.2 的 report-preview）、导出与分享的正文段。
- 副作用登记：`updated_at` 自此有第三个写入方（改名 / 改总结）。PlanReport docstring 里
  「改名之外没有任何路径动过内容」的断言口径，由 Phase 1.2 就地改为
  「改名与改总结之外没有路径动过内容」，并把不可变断言限定在 status + 七个计数上。

downgrade 只脱结构，不删数据：归档/软删过的项目、写过总结的报告，行都留着
（同 0050/0093 的「down 保数据」纪律）。软删的项目在 down 之后回到列表里——
这是可接受的降级后果，比把用户数据一起删掉好。

Revision ID: 0098
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0098"
down_revision: str | None = "0097"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("project", sa.Column("archived", sa.Boolean(), nullable=False, server_default="0"))
    op.add_column("project", sa.Column("deleted_at", sa.DateTime(), nullable=True))
    op.add_column("project", sa.Column("deleted_by", sa.String(36), nullable=True))
    # 回收站按删除时间倒序取一页，没索引就是全表扫。归档不建索引：
    # 项目总量是「一个部署几十到几百」量级，archived 的筛选发生在取回列表之后。
    op.create_index("ix_project_deleted_at", "project", ["deleted_at"])
    op.add_column("plan_report", sa.Column("summary", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("plan_report", "summary")
    op.drop_index("ix_project_deleted_at", table_name="project")
    op.drop_column("project", "deleted_by")
    op.drop_column("project", "deleted_at")
    op.drop_column("project", "archived")
