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

from app.modules.api_test.models import ApiCase, ApiDefinition
from app.modules.defect.models import DEFECT_END_STATUSES, Defect
from app.modules.functional.models import FunctionalCase
from app.modules.review.models import CaseReview
from app.modules.review.queries import my_todo_review_ids
from app.modules.scenario.models import Scenario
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


# ————— D614：待办补六桶。判据逐条锚在现有列上，零迁移、零新端点（台账 E §1.D 258-265）。
# 每桶一条 Select，与 exec/review 两桶同形：count 用 subquery、列表用 offset/limit，
# 谓词只此一份。回收/归档态如实带出，不藏行（与关注页同一条口径）。 —————


def todo_case_src(project_id: str, user_id: str) -> Select:
    """待我处理的功能用例桶（D614）：我创建的、未完结的。

    判据 = `created_by == 我 AND case_status IN (prepare, underway) AND status == normal`
    （MS `track_case`：`create_user=我 AND status NOT IN (Trash,Completed)`；本仓无 Trash 列，
    回收用 `status`，故取 `status == normal` + `case_status` 未完成两轴）。
    列 = (id, name, num, case_status)。
    """
    return (
        select(FunctionalCase.id, FunctionalCase.name, FunctionalCase.num, FunctionalCase.case_status)
        .where(FunctionalCase.project_id == project_id,
               FunctionalCase.created_by == user_id,
               FunctionalCase.status == "normal",
               FunctionalCase.case_status.in_(("prepare", "underway")))
        .order_by(FunctionalCase.created_at.desc(), FunctionalCase.id)
    )


def todo_plan_src(project_id: str, user_id: str) -> Select:
    """待我处理的计划桶（D614）：我是负责人、未归档。

    判据 = `owner_id == 我 AND archived == False`（MS `track_plan` 的 principal 半边；
    本仓计划无持久状态列，只有 archived 一个真相——见 testplan/models.py:7 注，
    故「未完结」= 未归档，不抄 MS 的 status IN (Prepare,Underway)）。
    列 = (id, name)。
    """
    return (
        select(PlanRecord.id, PlanRecord.name)
        .where(PlanRecord.project_id == project_id,
               PlanRecord.owner_id == user_id,
               PlanRecord.archived.is_(False))
        .order_by(PlanRecord.updated_at.desc(), PlanRecord.id)
    )


def todo_defect_src(project_id: str, user_id: str) -> Select:
    """待我处理的缺陷桶（D614）：我提的、未关闭。

    判据 = `created_by == 我 AND status NOT IN (closed, rejected) AND recycled == False`
    （MS `track_issue`：creator=我 AND status NOT IN 11 个完成态；本仓终态集 = DEFECT_END_STATUSES
    = {closed, rejected}，见 defect/models.py:50，取同一集合，不另抄 11 词表）。
    列 = (id, title, num, status)。
    """
    return (
        select(Defect.id, Defect.title, Defect.num, Defect.status)
        .where(Defect.project_id == project_id,
               Defect.created_by == user_id,
               Defect.recycled.is_(False),
               Defect.status.notin_(DEFECT_END_STATUSES))
        .order_by(Defect.created_at.desc(), Defect.id)
    )


def todo_api_def_src(project_id: str, user_id: str) -> Select:
    """待我处理的接口定义桶（D614）：我负责、未完成。

    判据 = `owner_id == 我 AND status == draft`（MS api_definition：user_id=我 AND
    status IN (Prepare,Underway)；本仓 api_test 资产表**没有 created_by**，只有 owner_id，
    故按负责人落，桶名写实「待我处理的接口」不叫「我创建的接口」——台账 E 262 明令）。
    本仓接口定义只有 draft/complete 两态（api_test/models.py:32），未完成 = draft。
    列 = (id, name, status)。
    """
    return (
        select(ApiDefinition.id, ApiDefinition.name, ApiDefinition.status)
        .where(ApiDefinition.project_id == project_id,
               ApiDefinition.owner_id == user_id,
               ApiDefinition.status == "draft")
        .order_by(ApiDefinition.updated_at.desc(), ApiDefinition.id)
    )


def todo_api_case_src(project_id: str, user_id: str) -> Select:
    """待我处理的接口用例桶（D614）：我负责、未回收。

    判据 = `owner_id == 我 AND status == normal`（MS api_case：create_user_id=我 AND
    case_status IN (Prepare,Underway)；本仓 api_case 无 case_status 列，只有 status
    normal/recycled 一轴，故取未回收；「待更新」整块不收——台账 E 263 判为独立工程）。
    列 = (id, name, status)。
    """
    return (
        select(ApiCase.id, ApiCase.name, ApiCase.status)
        .where(ApiCase.project_id == project_id,
               ApiCase.owner_id == user_id,
               ApiCase.status == "normal")
        .order_by(ApiCase.updated_at.desc(), ApiCase.id)
    )


def todo_scenario_src(project_id: str, user_id: str) -> Select:
    """待我处理的场景桶（D614）：我负责、未回收。

    判据 = `owner_id == 我 AND status == normal`（MS api_automation：principal=我 AND
    status IN (Prepare,Underway)；本仓 Scenario 有 owner_id 与 created_by 两列，
    台账 E 264 说这条语义最干净、按 owner_id 落）。
    列 = (id, name, status)。
    """
    return (
        select(Scenario.id, Scenario.name, Scenario.status)
        .where(Scenario.project_id == project_id,
               Scenario.owner_id == user_id,
               Scenario.status == "normal")
        .order_by(Scenario.updated_at.desc(), Scenario.id)
    )
