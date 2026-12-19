"""工作台「我的关注 / 我创建」谓词的**唯一住所**（7.1 / G18 收口，D238 语义不变）。

与 todo_queries.py 同一个理由：工作台贡献卡的「我关注 N / 我创建 N」与关注列表页
（workbenchFocus）/ 创建列表页（workbenchCreation）的列表必须是同一条谓词。
count = `select(count).select_from(src.subquery())`，items = `src.offset().limit()`，
两条查询吃同一个 Select，计数与列表分叉在结构上就不成立。

口径逐字沿用 D238（tests/test_d238_workbench_contribution.py 钉着），覆盖面按 D612 加宽：

- 我关注：三张关注表按 (project_id, user_id) 现查，「关注过」的真相是**这行在不在**
  （复合主键表，无 followed 冗余列）。对象行 outerjoin 只为取名字——关注行在、
  对象行不在（理论形状；删除路径同事务清关注，plan_delete 等）时计数不受影响，
  名字给空串由前端回显对象 id。
- 我创建：**四桶**，每桶一条具名 Select，判据是「这张表真有一列 created_by 且建时真写了
  值」——功能用例（normal）/ 缺陷（非回收）/ 场景（非回收）/ 性能用例（非回收）。
  不拿 owner_id（负责人）冒充——那是 D238 点名的假形状。
- **另四类算不出来，且这不是「还没做」**（D612 要求逐域回模型层查过，台账 E K15 的教训
  正是注释与库表不符）：api_test 的 ApiDefinition / ApiCase 与 adb_test 的 AdbCase 三张表
  **没有 created_by 列**（`grep created_by backend/app/modules/{api_test,adb_test}/models.py`
  零命中，只有 owner_id / updated_by）；ui_test/models.py:92 那个 created_by 属于
  **UiSuite**（`class UiSuite` 在 :70），UiCase（:96 起）同样只有 owner_id / updated_by。
  加这四类需要「加列 + 迁移 + 回填历史行」，本刀不做（迁移属破坏性动作，要业主点头）；
  算不出来就不给数，更不许拿资产总数或 owner_id 冒充。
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

# D612：新两域的状态常量按本文件既有写法逐个起别名（同 FUNCTIONAL_STATUS_NORMAL），
# 不写裸 "normal"：裸字面量与上游词表在改动时会分叉，别名让「这是那张表的状态词表」
# 在 import 处就说清。performance/models.py 不导出常量（只有 default="normal"，:49），
# 所以那条取字面量并点名行号，不凭空造一个上游没有的常量名。
from app.modules.performance.models import PerfCase, PerfCaseFollower
from app.modules.review.models import CaseReview, CaseReviewFollower
from app.modules.scenario.models import (
    STATUS_NORMAL as SCENARIO_STATUS_NORMAL,
)
from app.modules.scenario.models import Scenario, ScenarioFollower
from app.modules.testplan.models import PlanFollower, PlanRecord

# 性能用例的 normal/recycled 两态在 performance/models.py:49 只以 default="normal" 的
# 形式存在（该模块不导出 STATUS_NORMAL/STATUS_RECYCLED，与 functional/scenario 不同）。
# 这里就地取一次值：读端两处（本谓词 + services.py 若要点名）都引这个常量，不散成裸串。
PERF_STATUS_NORMAL = "normal"


def followed_plan_src(project_id: str, user_id: str) -> Select:
    """我关注的计划：列 = (plan_id, plan_name, archived, followed_at)。"""
    return (
        select(PlanFollower.plan_id, PlanRecord.name, PlanRecord.archived,
               PlanFollower.created_at)
        .outerjoin(PlanRecord, PlanRecord.id == PlanFollower.plan_id)
        .where(PlanFollower.project_id == project_id, PlanFollower.user_id == user_id)
        .order_by(PlanFollower.created_at.desc(), PlanFollower.plan_id)
    )


def followed_case_src(project_id: str, user_id: str, *, version_id: str | None = None) -> Select:
    """我关注的功能用例：列 = (case_id, case_name, num, status, followed_at)。

    不过滤 status=recycled：贡献卡计的是关注行数（回收站用例的关注行还在表里），
    列表若滤掉就成了「计数 5、列表 4」。回收态由 items 的 status 列如实带出。
    version_id（0137）传入时叠在 FunctionalCase.version_id 上（版本选择列）。
    """
    stmt = (
        select(FunctionalCaseFollower.case_id, FunctionalCase.name, FunctionalCase.num,
               FunctionalCase.status, FunctionalCaseFollower.created_at)
        .outerjoin(FunctionalCase, FunctionalCase.id == FunctionalCaseFollower.case_id)
        .where(FunctionalCaseFollower.project_id == project_id,
               FunctionalCaseFollower.user_id == user_id)
        .order_by(FunctionalCaseFollower.created_at.desc(), FunctionalCaseFollower.case_id)
    )
    if version_id:
        stmt = stmt.where(FunctionalCase.version_id == version_id)
    return stmt


def followed_defect_src(project_id: str, user_id: str) -> Select:
    """我关注的缺陷：列 = (defect_id, title, num, recycled, followed_at)。同上，不过滤回收。"""
    return (
        select(DefectFollower.defect_id, Defect.title, Defect.num, Defect.recycled,
               DefectFollower.created_at)
        .outerjoin(Defect, Defect.id == DefectFollower.defect_id)
        .where(DefectFollower.project_id == project_id, DefectFollower.user_id == user_id)
        .order_by(DefectFollower.created_at.desc(), DefectFollower.defect_id)
    )



def created_case_src(project_id: str, user_id: str, *, version_id: str | None = None,
                     since: datetime | None = None) -> Select:
    """我创建的功能用例（normal，D238 口径）：列 = (id, name, num, priority, created_at)。

    `since`（0137）给「本周新增」用：同一份源叠 created_at >= since，与缺陷的 since 参数同形。
    version_id 叠在 FunctionalCase.version_id 上（只影响列表端点，不影响贡献卡计数）。
    """
    conds = [FunctionalCase.project_id == project_id,
             FunctionalCase.created_by == user_id,
             FunctionalCase.status == FUNCTIONAL_STATUS_NORMAL]
    if version_id:
        conds.append(FunctionalCase.version_id == version_id)
    if since is not None:
        conds.append(FunctionalCase.created_at >= since)
    return (
        select(FunctionalCase.id, FunctionalCase.name, FunctionalCase.num,
               FunctionalCase.priority, FunctionalCase.created_at)
        .where(*conds)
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


def created_scenario_src(project_id: str, user_id: str, *, version_id: str | None = None,
                         since: datetime | None = None) -> Select:
    """我创建的场景（D612）：列 = (id, name, status, created_at)。

    判据 = created_by == 我 AND status == normal。两列都是真列：scenario/models.py:69
    的 created_by（nullable String(36)，D292 注）+ :27 的 status（normal/recycled，
    软删两态 R53）。**建时真写值**——写入点 scenario/services.py:471 建场景那一刻同时写
    created_by=ctx.user_id 与 updated_by，所以这不是「有列没人填」的死列。

    回收态必须滤掉：与功能用例同一条纪律（回收站里的不算「我创建的资产」，否则回收一条
    再重建会让同一个名字在两处各算一次）。version_id / since（0137）按需叠加。
    """
    conds = [Scenario.project_id == project_id,
             Scenario.created_by == user_id,
             Scenario.status == SCENARIO_STATUS_NORMAL]
    if version_id:
        conds.append(Scenario.version_id == version_id)
    if since is not None:
        conds.append(Scenario.created_at >= since)
    return (
        select(Scenario.id, Scenario.name, Scenario.status, Scenario.created_at)
        .where(*conds)
        .order_by(Scenario.created_at.desc(), Scenario.id)
    )


def created_perf_case_src(project_id: str, user_id: str, *, version_id: str | None = None,
                          since: datetime | None = None) -> Select:
    """我创建的性能用例（D612）：列 = (id, name, status, created_at)。

    判据 = created_by == 我 AND status == normal。performance/models.py:51 的
    created_by（index=True）+ :49 的 status（normal/recycled，见该模型 :27 的类注）。
    建时真写值，写入点**五处**（services.py:885 新建 / :1072 复制 / :1220 从接口场景转出 /
    :1769 jmx 导入 / :1842 场景转压测），五处一律 created_by=ctx.user_id +
    created_by_name=ctx.user_name or ctx.user_id——所以从别的域**转出来**的用例也算创建者
    本人的（转出口径由那个动作的服务方定，本谓词只认列上的值，不猜来路）。

    注意别拿 PerfRun 的 created_by（models.py:128）冒充：那是**执行/报告**的创建者，
    问的是「谁建的用例」，不是「谁跑的」。
    """
    conds = [PerfCase.project_id == project_id,
             PerfCase.created_by == user_id,
             PerfCase.status == PERF_STATUS_NORMAL]
    if version_id:
        conds.append(PerfCase.version_id == version_id)
    if since is not None:
        conds.append(PerfCase.created_at >= since)
    return (
        select(PerfCase.id, PerfCase.name, PerfCase.status, PerfCase.created_at)
        .where(*conds)
        .order_by(PerfCase.created_at.desc(), PerfCase.id)
    )


def followed_scenario_src(project_id: str, user_id: str, *,
                          version_id: str | None = None) -> Select:
    """我关注的场景：列 = (scenario_id, name, status, followed_at)。version_id 同功能用例。"""
    stmt = (
        select(ScenarioFollower.scenario_id, Scenario.name, Scenario.status,
               ScenarioFollower.created_at)
        .outerjoin(Scenario, Scenario.id == ScenarioFollower.scenario_id)
        .where(ScenarioFollower.project_id == project_id,
               ScenarioFollower.user_id == user_id)
        .order_by(ScenarioFollower.created_at.desc(), ScenarioFollower.scenario_id)
    )
    if version_id:
        stmt = stmt.where(Scenario.version_id == version_id)
    return stmt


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


def followed_api_definition_src(project_id: str, user_id: str, *,
                                version_id: str | None = None) -> Select:
    """我关注的接口定义：列 = (definition_id, name, status, followed_at)。"""
    stmt = (
        select(ApiDefinitionFollower.definition_id, ApiDefinition.name,
               ApiDefinition.status, ApiDefinitionFollower.created_at)
        .outerjoin(ApiDefinition, ApiDefinition.id == ApiDefinitionFollower.definition_id)
        .where(ApiDefinitionFollower.project_id == project_id,
               ApiDefinitionFollower.user_id == user_id)
        .order_by(ApiDefinitionFollower.created_at.desc(),
                  ApiDefinitionFollower.definition_id)
    )
    if version_id:
        stmt = stmt.where(ApiDefinition.version_id == version_id)
    return stmt


def followed_api_case_src(project_id: str, user_id: str, *,
                          version_id: str | None = None) -> Select:
    """我关注的接口用例：列 = (case_id, name, status, followed_at)。"""
    stmt = (
        select(ApiCaseFollower.case_id, ApiCase.name, ApiCase.status,
               ApiCaseFollower.created_at)
        .outerjoin(ApiCase, ApiCase.id == ApiCaseFollower.case_id)
        .where(ApiCaseFollower.project_id == project_id,
               ApiCaseFollower.user_id == user_id)
        .order_by(ApiCaseFollower.created_at.desc(), ApiCaseFollower.case_id)
    )
    if version_id:
        stmt = stmt.where(ApiCase.version_id == version_id)
    return stmt


def followed_perf_case_src(project_id: str, user_id: str, *,
                           version_id: str | None = None) -> Select:
    """我关注的压测用例（D601，台账 gap-E :76）：列 = (case_id, name, status, followed_at)。

    不过滤 recycled：与 followed_case_src 同一条纪律——计数吃关注表行数，列表对回收对象
    **不过滤**，回收站里的关注行还挂在计数里，列表若滤掉就成了「计数 5、列表 4」。
    回收态由 items 的 status 列如实带出（本页只标 Tag 不藏行）。
    """
    stmt = (
        select(PerfCaseFollower.case_id, PerfCase.name, PerfCase.status,
               PerfCaseFollower.created_at)
        .outerjoin(PerfCase, PerfCase.id == PerfCaseFollower.case_id)
        .where(PerfCaseFollower.project_id == project_id,
               PerfCaseFollower.user_id == user_id)
        .order_by(PerfCaseFollower.created_at.desc(), PerfCaseFollower.case_id)
    )
    if version_id:
        stmt = stmt.where(PerfCase.version_id == version_id)
    return stmt
