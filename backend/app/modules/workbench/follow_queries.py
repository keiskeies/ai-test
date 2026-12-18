"""工作台「我的关注 / 我创建」谓词的**唯一住所**（7.1 / G18 收口，D238 语义不变）。

与 todo_queries.py 同一个理由：工作台贡献卡的「我关注 N / 我创建 N」与关注列表页
（workbenchFocus）/ 创建列表页（workbenchCreation）的列表必须是同一条谓词。
count = `select(count).select_from(src.subquery())`，items = `src.offset().limit()`，
两条查询吃同一个 Select，计数与列表分叉在结构上就不成立。

口径逐字沿用 D238（tests/test_d238_workbench_contribution.py 钉着）：

- 我关注：三张关注表按 (project_id, user_id) 现查，「关注过」的真相是**这行在不在**
  （复合主键表，无 followed 冗余列）。对象行 outerjoin 只为取名字——关注行在、
  对象行不在（理论形状；删除路径同事务清关注，plan_delete 等）时计数不受影响，
  名字给空串由前端回显对象 id。
- 我创建：只有两张表有 created_by（功能用例 normal / 缺陷非回收）。接口/场景/UI/ADB
  没有创建者列，不拿 owner_id（负责人）冒充——那是 D238 点名的假形状。
- 缺陷「近 7 天」窗口（贡献卡 defect_created_7d）是**卡专用**的第二把尺：
  `created_7d` 谓词只叠在共享源上，列表页列全部并在页面上说清两数之别。
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import Select, select

from app.modules.api_test.models import (
    ApiCase,
    ApiCaseFollower,
    ApiDefinition,
    ApiDefinitionFollower,
)
from app.modules.defect.models import Defect, DefectFollower
from app.modules.functional.models import (
    STATUS_NORMAL as FUNCTIONAL_STATUS_NORMAL,
)
from app.modules.functional.models import FunctionalCase, FunctionalCaseFollower
from app.modules.review.models import CaseReview, CaseReviewFollower
from app.modules.scenario.models import Scenario, ScenarioFollower
from app.modules.testplan.models import PlanFollower, PlanRecord


def followed_plan_src(project_id: str, user_id: str) -> Select:
    """我关注的计划：列 = (plan_id, plan_name, archived, followed_at)。"""
    return (
        select(PlanFollower.plan_id, PlanRecord.name, PlanRecord.archived,
               PlanFollower.created_at)
        .outerjoin(PlanRecord, PlanRecord.id == PlanFollower.plan_id)
        .where(PlanFollower.project_id == project_id, PlanFollower.user_id == user_id)
        .order_by(PlanFollower.created_at.desc(), PlanFollower.plan_id)
    )


def followed_case_src(project_id: str, user_id: str) -> Select:
    """我关注的功能用例：列 = (case_id, case_name, num, status, followed_at)。

    不过滤 status=recycled：贡献卡计的是关注行数（回收站用例的关注行还在表里），
    列表若滤掉就成了「计数 5、列表 4」。回收态由 items 的 status 列如实带出。
    """
    return (
        select(FunctionalCaseFollower.case_id, FunctionalCase.name, FunctionalCase.num,
               FunctionalCase.status, FunctionalCaseFollower.created_at)
        .outerjoin(FunctionalCase, FunctionalCase.id == FunctionalCaseFollower.case_id)
        .where(FunctionalCaseFollower.project_id == project_id,
               FunctionalCaseFollower.user_id == user_id)
        .order_by(FunctionalCaseFollower.created_at.desc(), FunctionalCaseFollower.case_id)
    )


def followed_defect_src(project_id: str, user_id: str) -> Select:
    """我关注的缺陷：列 = (defect_id, title, num, recycled, followed_at)。同上，不过滤回收。"""
    return (
        select(DefectFollower.defect_id, Defect.title, Defect.num, Defect.recycled,
               DefectFollower.created_at)
        .outerjoin(Defect, Defect.id == DefectFollower.defect_id)
        .where(DefectFollower.project_id == project_id, DefectFollower.user_id == user_id)
        .order_by(DefectFollower.created_at.desc(), DefectFollower.defect_id)
    )


def created_case_src(project_id: str, user_id: str) -> Select:
    """我创建的功能用例（normal，D238 口径）：列 = (id, name, num, priority, created_at)。"""
    return (
        select(FunctionalCase.id, FunctionalCase.name, FunctionalCase.num,
               FunctionalCase.priority, FunctionalCase.created_at)
        .where(FunctionalCase.project_id == project_id,
               FunctionalCase.created_by == user_id,
               FunctionalCase.status == FUNCTIONAL_STATUS_NORMAL)
        .order_by(FunctionalCase.created_at.desc(), FunctionalCase.id)
    )


def created_defect_src(project_id: str, user_id: str, *, since: datetime | None = None) -> Select:
    """我创建的缺陷（非回收）；`since` 传入时叠近 7 天窗（贡献卡的那把尺）。

    列 = (id, title, num, status, created_at)。窗口谓词只有一个写法留在这里：
    stats 的 defect_created_7d 与列表端点的 total_7d 都调 `since=` 版，不各写一遍比较式。
    """
    conds = [Defect.project_id == project_id, Defect.created_by == user_id,
             Defect.recycled.is_(False)]
    if since is not None:
        conds.append(Defect.created_at >= since)
    return (
        select(Defect.id, Defect.title, Defect.num, Defect.status, Defect.created_at)
        .where(*conds)
        .order_by(Defect.created_at.desc(), Defect.id)
    )


def followed_scenario_src(project_id: str, user_id: str) -> Select:
    """我关注的场景：列 = (scenario_id, name, status, followed_at)。"""
    return (
        select(ScenarioFollower.scenario_id, Scenario.name, Scenario.status,
               ScenarioFollower.created_at)
        .outerjoin(Scenario, Scenario.id == ScenarioFollower.scenario_id)
        .where(ScenarioFollower.project_id == project_id,
               ScenarioFollower.user_id == user_id)
        .order_by(ScenarioFollower.created_at.desc(), ScenarioFollower.scenario_id)
    )


def followed_review_src(project_id: str, user_id: str) -> Select:
    """我关注的用例评审：列 = (review_id, name, num, followed_at)。

    评审不存 status（见 review/models.py 注），故无回收态列——与缺陷/用例不同。
    """
    return (
        select(CaseReviewFollower.review_id, CaseReview.name, CaseReview.num,
               CaseReviewFollower.created_at)
        .outerjoin(CaseReview, CaseReview.id == CaseReviewFollower.review_id)
        .where(CaseReviewFollower.project_id == project_id,
               CaseReviewFollower.user_id == user_id)
        .order_by(CaseReviewFollower.created_at.desc(), CaseReviewFollower.review_id)
    )


def followed_api_definition_src(project_id: str, user_id: str) -> Select:
    """我关注的接口定义：列 = (definition_id, name, status, followed_at)。"""
    return (
        select(ApiDefinitionFollower.definition_id, ApiDefinition.name,
               ApiDefinition.status, ApiDefinitionFollower.created_at)
        .outerjoin(ApiDefinition, ApiDefinition.id == ApiDefinitionFollower.definition_id)
        .where(ApiDefinitionFollower.project_id == project_id,
               ApiDefinitionFollower.user_id == user_id)
        .order_by(ApiDefinitionFollower.created_at.desc(),
                  ApiDefinitionFollower.definition_id)
    )


def followed_api_case_src(project_id: str, user_id: str) -> Select:
    """我关注的接口用例：列 = (case_id, name, status, followed_at)。"""
    return (
        select(ApiCaseFollower.case_id, ApiCase.name, ApiCase.status,
               ApiCaseFollower.created_at)
        .outerjoin(ApiCase, ApiCase.id == ApiCaseFollower.case_id)
        .where(ApiCaseFollower.project_id == project_id,
               ApiCaseFollower.user_id == user_id)
        .order_by(ApiCaseFollower.created_at.desc(), ApiCaseFollower.case_id)
    )
