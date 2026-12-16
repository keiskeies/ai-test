"""0108：S-2（D683）—— 报告明细落到具体那次执行（`plan_report_item.dispatch_run_id` + 队列身份两列）。

台账 S-2 那行原本只写了「`plan_report_item.run_id`，要迁移 → 号位 0108」一行。落地时它是
**三列两张表**，而且列名不叫 `run_id` —— 两处偏离都有理由，逐条写在下面。

## 1. 这一列答哪一问，和它**不**答哪一问

`plan_report_item` 今天只有结论三格（`executed/executing/result`），它们是 `_link_result`
对**这个 subject 历史上所有非 debug run** 的条件计数折叠出来的
（`services._link_results` 的关键设计正是「没有任何 ORDER BY」）。于是报告那一行说得出
「这条当时判失败」，说不出「那是哪一次执行」—— 人看到失败想点进去看请求与断言，路断了。

本列补的是：**「这份报告作为执行容器，为这条关联投出去的那一条 run 是哪条」**。

它**不**答「这个 subject 最近一次执行是哪条」。后者是 D183 步 3 判断 1 拒绝的形状
（`run_record` 时刻列全是 DATETIME 精度 0、主键 uuid4 ⇒ 同秒两条 run 无确定全序），
那个拒绝今天原封不动：`tests/test_d183_plan_reports.py:205` 的反面清单照旧点名
`run_id / last_run_id / last_exec_report_id`，**本刀没有放宽那条断言一个字**。

## 2. 为什么叫 `dispatch_run_id` 而不是 `run_id`

同一张表上「一个 run 指针」有两种语义，只差在名字上：
- **「这个 subject 的代表性 run」** —— 需要一条选择规则，规则定不出 ⇒ 那张表上已禁；
- **「这份容器为这条关联投出去的那条 run」** —— 不需要选择规则，是投递那一刻
  **观察到的事实**，由写入方直接记下。

`run_id` 会被读成第一种（而那一种正是被禁的），`dispatch_run_id` 把「按什么身份指过去」
写进名字，与 `plan_record.current_report_id` / `run_record.report_id` 同族
（都是「投递关系」而不是「排序结果」）。附带好处：反面清单那条断言不必改写就继续有效。

## 3. 为什么还要给 `plan_execution_queue` 加两列（这块是本刀的全部难点）

只加 `dispatch_run_id` 一列的写法走不通，卡在一个真实的歧义上：

`run_record` **不认识关联行** —— 它只有 `subject_type/subject_id`，全仓
`grep -c link_id app/modules/execution/models.py` = 0。而 `plan.repeat_case`
（`testplan/models.py:98`，D292，对齐 MS「允许关联重复用例」）**开着时同一对象可以在
一个计划里挂多次**（`_plan_link_plan`：`if taken_seqs and not plan.repeat_case: return None`
—— 反过来开启时重复挂是合法的，seq = max+1，唯一键因此带 seq）。

⇒ 在开了 `repeat_case` 的计划里，一份容器会为同一个 subject 投出**两条 run**，
而明细行是按 `link_id` 一列一条的。这时「这一行对应哪一次执行」用
`run_record WHERE report_id=R AND subject_id=S` **回答不出来**（两行都满足）。
按 owner 裁定（2026-12-16，三选一里选「给队列表补身份」）：**把身份补在本来就认识
关联行的那张表上**，而不是在有歧义的一侧猜一条。

为什么是队列表，而不是别的两处：
- **`plan_execution_queue` 一行的身份本来就是「某报告的某条关联」**（`models.PlanExecutionQueue`
  类注释：「一行的身份就是『某计划的某份报告里的这个坑』」），而它今天**只能用位置表达**这件事 ——
  `num` 的定义是「与 `_plan_links` 的 ORDER BY 同序，第 N 行就是第 N 条关联」，
  那是一个**靠两侧写法一致才成立的约定**，不是数据。加 `link_id` 是把这个约定变成显式身份。
- 投递循环里 **run_id 已经在这只手上了**：`services.py:4281` `item.run_id = str(out.run_id)`
  —— 投出去的那一刻就知道「这条 link 对应这条 run」，今天它只进 HTTP 出参、用完就丢。
  加 `run_id` 列 = 把这个已经存在的事实留下来，不是新造一份真相。
- 另一条路（给 `run_record` 加 `plan_link_id`）更通用但明显出范围：动全仓最大的表 +
  四条投递腿 + ctx 多一格，那是「这条 run 是谁投的」的独立一刀，不是这张卡要的。
- 还有一条更省的路（只在无歧义时盖章、有歧义就留 NULL）被 owner 否了：那样开了
  repeat_case 的计划里这个功能对那几条静默无效。

于是收尾时「link → run」是一份从队列表读出来的**显式映射**，两条关联重复挂也各指各的 run。

## 4. 列选型（三列都可空、都不回填、都不建索引）

- `plan_execution_queue.link_id` `String(36)` **可空**：
  不写成 NOT NULL 的理由和 0026 给明细加列同一条 —— 表已有数据时加 NOT NULL 列，
  MySQL 会给存量行塞空串（本仓没有这个动作，但 0092/0104 一律避开这个形状），
  而「空串」比 NULL 更像一条真 link。存量队列行（开发库现查 **0 条**）本来就是
  「没有 link 身份」时代的行，NULL 就是它们的真话。新行由 `plan_execute` 恒填。
- `plan_execution_queue.run_id` `String(36)` **可空**：可空是这张表的既有分工 ——
  队列行覆盖**全部**关联（含投不出去的那几条：功能人工执行、压测不随计划投、handler 抛错），
  那些行永远没有 run。NULL 在这里读得出「这条没投出去 / 还没投出去」，
  正是类注释第 ② 条真理由要表达的东西。
- `plan_report_item.dispatch_run_id` `String(36)` **可空、不回填**：NULL 读得出**两句不同**
  的真话 —— ① 这份报告是**事后快照**（`plan_report_create` 建的行，它不是任何一次投递的
  容器，本来没有「它那一次」）；② 这条关联**根本没投出去**。回填或填空串都是把两句
  抹平成一句谎。不回填历史容器行（0092/0104 同款）：那件事当年没被记下来过，
  从今天的数据反查一个填进去 = 拿今天的知识冒充历史。
- **三列都不建索引**：新读路径只有「按 `report_id` 取这组队列行的 (link_id, run_id)」
  与「拿着已取出的明细行按主键取 run」，前者走已有的 `ix_plan_execution_queue_report_id`，
  后者走 PK。没有任何查询按这三列筛（判法同 0085 `run_record.plan_id`、0106 那三列、0107）。
- **零外键**（全库纪律，级联在 services）。指针不悬空的物理前提：
  `run_record` 永久保留不删（`taskcenter/services.py:472` 明写；保留期只搬
  `run_step_result`/`run_artifact` 的明细），所以 run 侧不会因为清理而消失。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0108`，
`EXPECT["0108"] = []`：纯加列、零新表 ⇒ 空清单，列那条腿由 alembic 渲染 up 的 DDL 现算）。

Revision ID: 0108
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0108"
down_revision: str | None = "0107"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # 列名一律字面量、不用变量，注释里不出现可被判定正则匹配的示例片段
    # （读迁移源码文本的判定会把示例名当成真列，0106/0107 同款）。
    op.add_column(
        "plan_report_item",
        sa.Column("dispatch_run_id", sa.String(length=36), nullable=True),
    )
    op.add_column(
        "plan_execution_queue",
        sa.Column("link_id", sa.String(length=36), nullable=True),
    )
    op.add_column(
        "plan_execution_queue",
        sa.Column("run_id", sa.String(length=36), nullable=True),
    )


def downgrade() -> None:
    # 三列各自 drop：都是纯加列，没有索引要连带脱，也没有别的表引用它们。
    op.drop_column("plan_execution_queue", "run_id")
    op.drop_column("plan_execution_queue", "link_id")
    op.drop_column("plan_report_item", "dispatch_run_id")
