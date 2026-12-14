"""0104：R-1 T1 —— 执行报告对象的表结构（`docs/2026-12-12-ux-polish-plan.md` §R-1 / §10.2 T1）。

## 为什么是这五处加列加一张表

今天「一次计划执行」没有对象：`plan_execute` 在 HTTP 请求里循环调四域服务，接口用例同步跑完
才返回、其余投 Celery，返回给前端的只有一串 `run_id`（计划正文 §R-1 现状段）；报告是事后手动
生成的，`plan_report_item` 刻意不存 run 指针（`testplan/models.py` 里 PlanReportItem 的
docstring 就是为这件事写的）。于是「投下去了、跑到哪了、这批失败属于哪一份报告」三问在库里
都无处可查。MS 的形状是**报告即执行容器**：报告在投递前创建、执行中更新（`TestPlanReport.is*Executing`），
本迁移就是把我们缺的那半边容器列补齐，不自造批次号。

覆盖面 = §10.2 T1 那份改动清单的**全部四条**：`run_record.report_id`（§10.2 第 2 行）+
`plan_record` / `plan_report` / `plan_case_link` 三组列 + `plan_execution_queue` 一张表。

T1 只交付**结构与存量语义**：谁写谁读由 T2（投递点写 `report_id`）、T3（生命周期翻转
`is_*_executing` 与 queue 的 status）、T4（进度端点）接上，本刀零写入方。这与 0092/0102
「列先行、下一刀接线」的排法相同；不同之处只有一条，写在下面「与计划正文的偏差」第 3 点。

## 类型选型

- **无外键**（全库纪律，见 `plan_case_link` 类注释）：`report_id` / `plan_id` / `resource_id`
  都是纯指针，级联与清理由应用层同事务兑现（T3 的活）。
- `current_report_id` / `last_report_id`：`String(36)` **可空**。可空不是偷懒，是这一族的既有
  口径 —— `run_record.plan_id`（0085 / execution/models.py:33）就是「非计划入口 = NULL」的
  可空指针，NULL 在这里读得出话：「这行不是由报告投出来的」。
- `execution_times` / `issues_count`：`Integer` + `server_default "0"`（非空列一律带库级
  默认的全仓惯例，0014 注）。
- `plan_execution_queue.num`：`Integer` + **刻意不带 `server_default`**（与 `upgrade()` 里那段
  注释是同一条理由，正解写在这里一次）：取号是 T3 的职责，一次投递里每条都要填号，漏填时库级默认
  静默给 0 会让整批行的取号全等 ⇒ 串行互斥退化成「谁先被扫到谁先跑」，比当场报错难查得多。
  同表先例：`plan_functional_exec_history.seq`（`models.py:324`，Integer NOT NULL 无库级默认）。
  宽度取 `Integer` 有两个依据，不新开一档：计划两版的代码块（§R-1 与 §13.80 的改写版）写的都是
  `sa.Integer()`；而本仓的档位本身有分工 —— 全仓 `SmallInteger` 只出现在 7 个**布尔味**的列上
  （`enabled` × 5 / `fail_fast` / `cancel_requested`，
  `grep -rn "= mapped_column(SmallInteger" app/` 复现，7 处），而序号/取号那一族**从不使用**
  SmallInteger（`seq` / `sort` / `sort_order` / `num` 全是 `Integer`；唯一的宽度偏离是
  `agent/models.py:59` 的 `seq` **往上**用 `BigInteger`（事件序号防回绕），与收档无关 ——
  全仓另外三处就叫 `num` 的列（`defect` / `functional_case` / `review`）也都是 `Integer`）。
  给队列取号单独收一档 = 多一个「同族两档宽度」的口径分叉。
- `run_info` / `components`：`JSON` **可空**。`components` 尤其必须可空 ——
  `plan_report` 已有数据时加列，NOT NULL 会让生成路径当场 500（计划 §10.2 T1「风险」那条点名的
  就是它）；读不到时前端回落默认六段。
- `summary`：**本迁移不加**（见偏差第 1 点）。
- `is_*_executing`：`Boolean` + `nullable=False` + `server_default="0"`。「没在跑」是存量行的
  真值，不是「未知」，与 `plan_report_item.executed`（0026）/ `project.archived`（0098）同型。
- `plan_execution_queue.status`：`String(16)` + `server_default="queued"`。最长值 `queued`
  六个字符，16 是同族短枚举那一档（`run_record.trigger` / `run_record.status` /
  `plan_record.notify_event` 都是 String(16)，见 0102 的「为什么列宽 16」），不新造一档。
- `plan_execution_queue.created_at`：`DateTime` + `nullable=False`。迁移侧写 `sa.DateTime()` 是
  本仓所有时刻列的写法（0026 / 0043 / 0098 的 `deleted_at` 同型），UTC naive 由**模型侧**的
  `UtcDateTime` 负责（`app/core/db.py`：impl = DateTime，读回 attach UTC tzinfo）。⚠ 本仓
  `created_at` 有两种形状：挂 `UtcDateTime` 的出参带 `+00:00`，挂裸 `DateTime` 的不带
  （`run_record.started_at` 那一族）；这张队列表的读者与 `plan_report` / `run_record` 同族，
  所以模型侧走 `UtcDateTime` —— 与 `TimestampMixin` 逐字同型，不是新发明。

## 零回填

一条 UPDATE 都没有。存量行读出来 `NULL` / `0` / `false` 是它们的**真值**而不是「未知」：
历史报告当时确实不在执行中、历史计划当时确实没有「当前报告」、历史关联当时确实没有缺陷计数。
这与 0092（不替历史编判定）/ 0098（存量项目都在用）/ 0102（存量计划从未有过这个开关）
同一条纪律。`execution_times` 尤其不许回填：把历史 run 数出来填进去，等于用今天的口径替
历史补一份当时没记的账，而那份账永远说不清分母。

## 谁读它（T1 时点：本刀零读者）

`is_*_executing` 与 `plan_execution_queue.status` 的读者是 T3 的收尾判定与 T8 的超时收敛；
`last_status` / `last_report_id` / `issues_count` 的读者是 T4 的进度端点与 T5/T7 的报告页签；
`run_info` / `components` 的读者是 T4 的报告详情与 T6 的执行弹窗。T1 交出的是形状 +
「存量行为逐字不变」这条判据 —— 判据用例见
`backend/tests/test_r1_execution_report_schema.py`（列在、存量语义对、模型与迁移逐列互对）。

## 与计划正文的三处偏差（照 leader 裁决 t1-brief §五 执行）

1. **`plan_report.summary` 不在本迁移里**：计划 §R-1 的补列清单要求它，但 0098 已经建过
   （`0098_project_lifecycle.py:81`）并且 `plan_report_update` 已在写它。再 ADD COLUMN 是撞
   「Duplicate column name」的运行时炸，不是重复劳动。模型侧 `PlanReport.summary` 因此不动。
2. **队列表的计划列叫 `plan_id`**：§10.2 T1 那行写 `test_plan_id`、同节代码块写 `plan_id`，
   而列声明口径下全仓 `plan_id` **7 处** / `test_plan_id` **0 处**（复现：
   `grep -rcE "^    plan_id: Mapped" app/` —— 行首四个空格锚在类体，别用裸 `plan_id: Mapped`，
   那个数会把本文件与 `testplan/models.py` 里这句自述也算进去 ⇒ 8）；
   `plan_case_link.plan_id` 是既有先例。
3. **计划 §13.80 那版给队列表加了 `updated_at`、把 `created_at` 放开成可空**：本迁移以 §R-1
   代码块 + §10.2 的验收清单为准（`…/status/created_at`），即**不建 `updated_at`**；
   `created_at` 取 `nullable=False`：每行由服务端 `default` 写入，可空的时刻列在本仓只有
   「可空本身有意义」时才出现（0098 的 `deleted_at`），这里没有那层意义。
   索引则**建一个、不建一个**（与 §13.80 的写法部分一致）：
   - `report_id` 建 `ix_plan_execution_queue_report_id`。读者永远先按报告圈定这组行 —— T3 的收尾
     判定是「同报告还有没有 queued/running」（§R-1 第 3 步）、T4 的进度端点按 report_id 数
     queued/running，都是按 report_id 的范围扫；同族先例是 `plan_report_item.report_id`
     （0026 建索引 `ix_plan_report_item_report_id`，`test_d183_plan_reports.py` 钉着索引名）。
   - `status` 不建。理由与上一条无关，它自己站得住：status 是三值低基数列，而当下所有读者都已经
     先按 report_id 圈定（在「一次投递 × 用例数」这个范围内再按低基数列筛，索引选不出什么、
     只多付一次写代价），T8 的超时收敛是全表扫，也用不上。等真出现「跨报告按 status 的列表读」
     再补，补索引是另一条迁移。

## downgrade

逐列 drop + drop 队列表，**不删任何数据行**（0050/0093/0098 的「down 保数据」纪律）：
执行过报告的计划还在、写过总结的报告还在。降级的真实代价 = 「当前报告 / 已执行 N 次 /
四路执行中标记 / 队列」这几格丢失，报告本体与明细行不受影响（它们是 0026 的东西）。

`scripts/check_migration_down.py 0104` 在一次性库 `testpilot_downchk` 上真跑
upgrade → downgrade -1 → upgrade，`EXPECT["0104"] = ["plan_execution_queue"]`。

Revision ID: 0104
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0104"
down_revision: str | None = "0103"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# 四路执行中标记的词表：与 run_record.subject_type 的四域对齐（api / scenario / ui / adb），
# 顺序即建列顺序 —— 模型侧按同一顺序声明，两边对不上由测试判（不靠人眼）。
IS_EXECUTING = ("is_api_executing", "is_scene_executing", "is_ui_executing", "is_adb_executing")


def upgrade() -> None:
    # 1) plan_record：一次投递的「当前报告」指针 + 已执行次数
    op.add_column("plan_record", sa.Column("current_report_id", sa.String(36), nullable=True))
    op.add_column("plan_record",
                  sa.Column("execution_times", sa.Integer(), nullable=False, server_default="0"))
    # 2) plan_report：运行配置快照 + 模块开关树 + 四路执行中标记（summary 已在 0098，见文件头）
    op.add_column("plan_report", sa.Column("run_info", sa.JSON(), nullable=True))
    op.add_column("plan_report", sa.Column("components", sa.JSON(), nullable=True))
    for col in IS_EXECUTING:
        op.add_column("plan_report",
                      sa.Column(col, sa.Boolean(), nullable=False, server_default="0"))
    # 3) plan_case_link：关联行上的最近执行事实（last_* 是快照而非现算，issues_count 读时聚合）
    op.add_column("plan_case_link", sa.Column("last_report_id", sa.String(36), nullable=True))
    op.add_column("plan_case_link", sa.Column("last_status", sa.String(24), nullable=True))
    op.add_column("plan_case_link",
                  sa.Column("issues_count", sa.Integer(), nullable=False, server_default="0"))
    # 4) run_record：这次 run 属于哪份报告（§10.2 T1 明写「可空 + 索引」）
    op.add_column("run_record", sa.Column("report_id", sa.String(36), nullable=True))
    op.create_index("ix_run_record_report_id", "run_record", ["report_id"])
    # 5) 排队事实：一次投递 × 每个待执行行一条，status 词表 queued/running/done（T3 只消费这三值）
    op.create_table(
        "plan_execution_queue",
        sa.Column("id", sa.String(36), nullable=False, primary_key=True),
        sa.Column("plan_id", sa.String(36), nullable=False),
        sa.Column("report_id", sa.String(36), nullable=False),
        # 资源池本期恒为 NULL（计划 §10.1 第 2 条裁定「不做资源池」），列先留形
        sa.Column("resource_id", sa.String(36), nullable=True),
        sa.Column("run_mode", sa.String(16), nullable=False, server_default="serial"),
        # num：**故意不带 server_default**（§R-1 代码块原文如此，§13.80 那改写版给它补了 "0"，
        # 这里按 §R-1 不补）。完整理由只写在文件头「类型选型」那一节一次，别在这里抄第二份。
        sa.Column("num", sa.Integer(), nullable=False),
        sa.Column("execute_user", sa.String(36), nullable=True),
        sa.Column("status", sa.String(16), nullable=False, server_default="queued"),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )
    # 索引名手写（本仓口径 ix_<表>_<列>），与上面 run_record 那条同型。理由见文件头偏差第 3 点：
    # T3 的收尾判定与 T4 的进度端点都是「按 report_id 取这组行」，同族先例 plan_report_item.report_id。
    op.create_index("ix_plan_execution_queue_report_id", "plan_execution_queue", ["report_id"])


def downgrade() -> None:
    # 索引先显式脱再删表（与 run_record 那条同型）：MySQL 删表会连带删索引，但显式写出来
    # 这条 downgrade 才与 upgrade 的两腿一一对应，读的人不必去查引擎会不会顺手。
    op.drop_index("ix_plan_execution_queue_report_id", table_name="plan_execution_queue")
    op.drop_table("plan_execution_queue")
    op.drop_index("ix_run_record_report_id", table_name="run_record")
    op.drop_column("run_record", "report_id")
    op.drop_column("plan_case_link", "issues_count")
    op.drop_column("plan_case_link", "last_status")
    op.drop_column("plan_case_link", "last_report_id")
    for col in reversed(IS_EXECUTING):
        op.drop_column("plan_report", col)
    op.drop_column("plan_report", "components")
    op.drop_column("plan_report", "run_info")
    op.drop_column("plan_record", "execution_times")
    op.drop_column("plan_record", "current_report_id")
