"""工作台「我的待办」谓词的**唯一住所**（7.1 / G18 收口）。

为什么要从 services.py 拆出来：工作台统计卡的「待我执行 N」与待办列表页的列表必须是
**同一条谓词**（验收「计数与对应列表一致」）。原先谓词写在 workbench_stats 函数体里，
新列表端点若复制一份就是两把尺——计数与列表各说各话正是本卡要消灭的形状。
现在 stats 与 /workbench-todos 都从这里拿同一个 `Select`：count 是
`select(count).select_from(src.subquery())`，items 是 `src.limit(n)`，
一条 WHERE 两处吃，结构上就不可能漂移。

口径逐字沿用 D227（docstring 见 workbench/services.py 与 tests/test_d227_workbench_todos.py）：

- 待我执行 = 计划未归档 + 关联 `executor_id` = 我 + `subject_type=functional_case`
  + 功能用例未被回收 + `plan_functional_exec` 无该 link 行（尚无人工结论）。
  只认 functional_case：其余类型由计划「执行」自动跑，没有人工点结论的动作。
- 待我评审 = `review/queries.my_todo_review_ids`（评审页 my_todo 同一把尺，不在此另算）。
"""
from __future__ import annotations

from sqlalchemy import Select, exists, select

from app.modules.functional.models import FunctionalCase
from app.modules.review.models import CaseReview
from app.modules.review.queries import my_todo_review_ids
from app.modules.testplan.models import PlanCaseLink, PlanFunctionalExec, PlanRecord


def exec_todo_src(project_id: str, user_id: str) -> Select:
    """待我执行的源：列 = (link_id, plan_id, plan_name, case_id, case_name, num, priority)。

    排序键（计划更新时刻 desc, link sort_order, link id）是「最近计划里排前面的先做」，
    计数与分页列表共用，列表页第一屏与统计卡前 10 条因此同序。
    """
    no_exec = ~exists().where(PlanFunctionalExec.link_id == PlanCaseLink.id)
    return (
        select(PlanCaseLink.id, PlanCaseLink.plan_id, PlanRecord.name,
               PlanCaseLink.subject_id, FunctionalCase.name, FunctionalCase.num,
               FunctionalCase.priority)
        .join(PlanRecord, PlanRecord.id == PlanCaseLink.plan_id)
        .join(FunctionalCase, FunctionalCase.id == PlanCaseLink.subject_id)
        .where(PlanCaseLink.project_id == project_id,
               PlanCaseLink.subject_type == "functional_case",
               PlanCaseLink.executor_id == user_id,
               PlanRecord.archived.is_(False),
               FunctionalCase.status != "recycled",
               no_exec)
        .order_by(PlanRecord.updated_at.desc(), PlanCaseLink.sort_order, PlanCaseLink.id)
    )


def review_todo_src(project_id: str, user_id: str) -> Select:
    """待我评审的源：列 = (review_id, name, num)。谓词在 review/queries（D227 ③）。

    排序（创建时刻 desc, id desc）也住在源里——stats 前 10 条与列表页第一屏必须同序，
    否则「总数一致但第一屏不是同一批」又是一处计数与列表说两套话的形状。
    """
    return (
        select(CaseReview.id, CaseReview.name, CaseReview.num)
        .where(CaseReview.project_id == project_id,
               CaseReview.id.in_(my_todo_review_ids(user_id)))
        .order_by(CaseReview.created_at.desc(), CaseReview.id.desc())
    )
