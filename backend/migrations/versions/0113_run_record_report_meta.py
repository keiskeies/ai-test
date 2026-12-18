"""0113：run_record 加报告中心「重命名 / 删除=隐藏投影」两列（2026-12-17，设计 §29/§38 P1）。

## 为什么加在 run_record 上，而不是某域的私有表

报告中心是**跨域**的：接口 / 场景 / UI / ADB / 性能报告共用一个报告中心列表
（web/src/pages/{apiReports,uiReports,adbReports,performanceReports,reports}.tsx）。
设计 §29/§38 的「报告重命名 / 删除」是**所有域**的 P1 功能，不是 UI 专属。若把存储位
放某个域的私有表，只有那一域的报告能重命名 / 隐藏——功能残缺。run_record 是统一执行
记录表（subject_type 区分各域），title / hidden 加在它上面才能让所有域报告统一处理。

## 两列的语义（裁定 D）

- title VARCHAR(200) NULL：用户给这次执行起的报告名（MS 报告中心的重命名语义）。
  可空——空 = 用 subject_name 快照名兜底。**run 记录本体不可变**，title 是叠在上面的
  展示层，不改 subject_name（那是执行时刻的快照，改了报告详情就对不上当时的执行）。
- hidden SMALLINT NOT NULL DEFAULT 0：删除 = 从报告列表隐藏的投影，run_record 永不
  物理删（裁定 D）。0=可见，1=隐藏。报告列表读面 where hidden=0；「删除」动作只把
  hidden 置 1，行还在（run 记录是执行真相，不许被「删报告」连带抹掉）。

## 类型选型

- title：String(200) 与 subject_name 同档（快照名也是 200）。可空，无默认。
- hidden：SmallInteger NOT NULL server_default="0"，与同表 cancel_requested 同形
  （0014 那批的写法）——存量行落 0（可见），不回填、不编造历史。

## 零回填

纯加列，零 UPDATE。存量 run 行 title=NULL（用 subject_name 兜底）、hidden=0（可见），
与「加列前这些报告本来就可见、本来就没有自定义名」的事实一致。

## downgrade

逆序 drop 两列。title / hidden 是展示层叠加，drop 后 run_record 回到加列前形状，
执行真相（subject_name / stats / 明细三表）一行不动。
"""
from alembic import op
import sqlalchemy as sa


revision: str = "0113"
down_revision: str | None = "0112"


def upgrade() -> None:
    op.add_column("run_record", sa.Column("title", sa.String(length=200), nullable=True))
    op.add_column("run_record", sa.Column("hidden", sa.SmallInteger(),
                                       nullable=False, server_default="0"))


def downgrade() -> None:
    op.drop_column("run_record", "hidden")
    op.drop_column("run_record", "title")