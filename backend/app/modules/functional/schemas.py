"""功能用例域 schemas（D193）。"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from app.modules.functional.models import (
    CASE_METHODS,
    CASE_STATUS_DEFAULT,
    CASE_STATUSES,
    CASE_TYPES,
    PRIORITIES,
    STEP_MODELS,
)

_PRIORITY_PATTERN = "^(" + "|".join(PRIORITIES) + ")$"
_CASE_STATUS_PATTERN = "^(" + "|".join(CASE_STATUSES) + ")$"
_CASE_TYPE_PATTERN = "^(" + "|".join(CASE_TYPES) + ")$"
_CASE_METHOD_PATTERN = "^(" + "|".join(CASE_METHODS) + ")$"
_STEP_MODEL_PATTERN = "^(" + "|".join(STEP_MODELS) + ")$"


def iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


class ModuleNode(BaseModel):
    id: str
    parent_id: str | None = None
    name: str
    sort: int = 0
    status: str = "normal"
    case_count: int = 0
    children: list[ModuleNode] = []


class ModuleTreeIn(BaseModel):
    project_id: str
    include_recycled: bool = False


class ModuleTreeOut(BaseModel):
    tree: list[ModuleNode] = []
    recycled: list[ModuleNode] = []


class ModuleCreateIn(BaseModel):
    project_id: str
    parent_id: str | None = None
    name: str = Field(min_length=1, max_length=200)
    sort: int = 0


class ModuleUpdateIn(BaseModel):
    project_id: str
    module_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    sort: int | None = None
    parent_id: str | None = None
    parent_set: bool = False


class ModuleGetIn(BaseModel):
    project_id: str
    module_id: str


class ModulePurgeIn(BaseModel):
    project_id: str
    module_id: str
    confirm_name: str = Field(min_length=1, max_length=200)


class ModulePurgeOut(BaseModel):
    ok: bool = True
    purged_modules: int = 0


class CaseListIn(BaseModel):
    project_id: str
    module_id: str | None = None
    unfiled_only: bool = False
    priority: str | None = Field(default=None, pattern=_PRIORITY_PATTERN)
    keyword: str | None = Field(default=None, max_length=255)
    # D283：标签精确筛选（FIND_IN_SET；空 = 不过滤）。与关键字/模块/关注/条件组并行 AND。
    tag: str | None = Field(default=None, max_length=200, description="标签（精确匹配一个标签）")
    recycled: bool = False
    # D234：「我关注的」视图轴（与模块/未分组/关键词/高级搜索并行 AND）。
    followed_by_me: bool = False
    # D219：高级搜索条件组（JSON 串，字段白名单见 services.FUNCTIONAL_CASE_LIST_FILTER）。
    filter: str | None = None
    # D295：版本筛选（可空 = 不过滤；只筛该版本绑定的用例）
    version_id: str | None = None
    # 0125：用例类型/执行方式筛选（可空 = 不过滤）
    case_type: str | None = Field(default=None, pattern=_CASE_TYPE_PATTERN)
    method: str | None = Field(default=None, pattern=_CASE_METHOD_PATTERN)
    current: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=200)


class CaseStep(BaseModel):
    """D289：功能用例的一行步骤（对齐 MS v2 表单的「步骤描述 / 预期结果」两列）。

    两列都允许空串（用户可能只写预期）；单行上限防整库变文档，行数上限在 list 上。
    """

    desc: str = Field(default="", max_length=2000)
    expected: str = Field(default="", max_length=2000)


def _check_demand(v: str | None) -> str | None:
    """需求单号（D330）：去首尾空格；**空白是 422，不是「当没给」**——清空走三态哨兵传 null。

    为什么空白要报错而不是静默折成 None：`demand_id` 可空，而「空」在这套模型里是 None，
    静默折值会让调用方以为改成功了（尤其是「传了空串其实想清空」那一路，正解是传 null）。
    空串会同时造出三种怪事——列表画一个点不动的空链接、高级搜索 `EQUALS ""` 筛出一批
    看不出绑了什么的行、复制时把一个非值当值随抄。缺陷 tags 同法先 strip 再判空
    （`defect/schemas.py:53`）。

    ⚠ 这里**没有** MS 的 `"other"` 哨兵：MS 拿它标「自由文本」，文本存在另一列
    `demand_name`（`batchRelateDemand:3527-3531`）。本仓只有一列、单号本身就是显示文本，
    照搬特判会把用户手打的「other」静默当成没绑。有意分歧，台账 §122.2。
    """
    if v is None:
        return None
    s = v.strip()
    if not s:
        raise ValueError("需求单号不能是空白；清空请传 null")
    if len(s) > 120:
        raise ValueError("需求单号最长 120 字符（与需求系统的单号同宽）")
    return s


class CaseCreateIn(BaseModel):
    project_id: str
    module_id: str | None = None
    name: str = Field(min_length=1, max_length=255)
    priority: str = Field(default="P2", pattern=_PRIORITY_PATTERN)
    description: str | None = None
    # D289：MS v2 用例表单的前置条件 / 分步步骤 / 备注 / 用例状态。
    precondition: str | None = None
    steps: list[CaseStep] = Field(default_factory=list, max_length=200)
    remark: str | None = None
    case_status: str = Field(default=CASE_STATUS_DEFAULT, pattern=_CASE_STATUS_PATTERN)
    # D281：责任人必须是本项目成员（服务层校验）；空 = 还没定人，不伪造默认指派。
    owner_id: str | None = None
    # D283：标签（去重保序，空列表 = 无标签）
    tags: list[str] = Field(default_factory=list)
    template_id: str | None = Field(default=None, min_length=1)
    # D295：所属项目版本；不传 = 服务层取默认版本
    version_id: str | None = None
    # D330：需求单号（自由文本，无第三方平台校验；空 = 未绑定）
    demand_id: str | None = None
    # 0125：MS 用例详情字段（全可空；词表外由 pattern 422 拦住）
    case_type: str | None = Field(default=None, pattern=_CASE_TYPE_PATTERN)
    method: str | None = Field(default=None, pattern=_CASE_METHOD_PATTERN)
    test_id: str | None = Field(default=None, max_length=64)
    other_test_name: str | None = Field(default=None, max_length=255)
    step_model: str | None = Field(default=None, pattern=_STEP_MODEL_PATTERN)
    step_description: str | None = None
    expected_result: str | None = None
    demand_platform: str | None = Field(default=None, max_length=64)
    demand_name: str | None = Field(default=None, max_length=255)
    custom_fields: dict[str, Any] = Field(default_factory=dict)

    _demand = field_validator("demand_id")(_check_demand)


class CaseUpdateIn(BaseModel):
    project_id: str
    case_id: str
    name: str | None = Field(default=None, min_length=1, max_length=255)
    priority: str | None = Field(default=None, pattern=_PRIORITY_PATTERN)
    description: str | None = None
    description_set: bool = False
    # D289：三态哨兵（不带 = 不改、带 null/[] = 清空、带值 = 改）；case_status 非空即改。
    precondition: str | None = None
    precondition_set: bool = False
    steps: list[CaseStep] | None = None
    steps_set: bool = False
    remark: str | None = None
    remark_set: bool = False
    case_status: str | None = Field(default=None, pattern=_CASE_STATUS_PATTERN)
    # D281：`owner_set` 三态——不带 = 不改、带 null = 清空、带值 = 改（同 handle_user_set）。
    owner_id: str | None = None
    owner_set: bool = False
    # D283：标签 None = 不改、[] = 清空（与 defect/api_definition 同款）
    tags: list[str] | None = None
    module_id: str | None = None
    module_set: bool = False
    template_id: str | None = Field(default=None, min_length=1)
    # D295：版本三态（None 不改、有值改）
    version_id: str | None = None
    version_set: bool = False
    # D330：需求单号三态（不带 = 不改、带 null = 解绑、带值 = 改），与 owner_set 同尺
    demand_id: str | None = None
    demand_id_set: bool = False
    # 0125：用例类型/执行方式/关联测试/步骤模型/需求平台级联的三态哨兵。
    # 不带 = 不改；带 null/"" = 清空（_set 为真时）；带值 = 改。
    case_type: str | None = Field(default=None, pattern=_CASE_TYPE_PATTERN)
    method: str | None = Field(default=None, pattern=_CASE_METHOD_PATTERN)
    test_id: str | None = Field(default=None, max_length=64)
    test_id_set: bool = False
    other_test_name: str | None = Field(default=None, max_length=255)
    other_test_name_set: bool = False
    step_model: str | None = Field(default=None, pattern=_STEP_MODEL_PATTERN)
    step_description: str | None = None
    step_description_set: bool = False
    expected_result: str | None = None
    expected_result_set: bool = False
    demand_platform: str | None = Field(default=None, max_length=64)
    demand_platform_set: bool = False
    demand_name: str | None = Field(default=None, max_length=255)
    demand_name_set: bool = False
    custom_fields: dict[str, Any] | None = None

    _demand = field_validator("demand_id")(_check_demand)


class CaseGetIn(BaseModel):
    project_id: str
    case_id: str


class CasePurgeIn(BaseModel):
    project_id: str
    case_id: str
    confirm_name: str = Field(min_length=1, max_length=255)


class CaseBatchIn(BaseModel):
    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)


class CaseBatchUpdateIn(BaseModel):
    """D232：批量编辑（只开放两个真实列：优先级 / 模块）。

    模块用 `module_set` 哨兵区分「不改」与「移到未分组（module_id=null）」：JSON 里
    `null` 与「字段缺省」在 Pydantic 里都是 None，没有哨兵就分不清（CaseUpdateIn 同款）。
    模板/自定义值不进批量：它们是「整份用例内容」的替换，批量改会把 N 条用例的值设成
    同一份，语义上不是「编辑」而是「覆盖」——不做。
    """

    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)
    priority: str | None = Field(default=None, pattern=_PRIORITY_PATTERN)
    # D330：需求单号——批量编辑的第三个字段，三态与 module_set 同尺
    demand_id: str | None = None
    demand_id_set: bool = False
    # 0125：批量关联需求时的平台/名称（与 demand_id 同一次三态一组写入）
    demand_platform: str | None = Field(default=None, max_length=64)
    demand_name: str | None = Field(default=None, max_length=255)
    module_id: str | None = None
    module_set: bool = False
    # D551：标签——批量编辑的第四个字段。与 module_set 同款哨兵区分「不改」与「清空」：
    # tags_set=true + 三个集合全空 = 清空标签；三个集合是「要加 / 要删」的原始标签名。
    # 替换 = 同时给 tags_add（全部新标签）与 tags_remove（全部旧标签）。
    tags_set: bool = False
    tags_add: list[str] = Field(default_factory=list)
    tags_remove: list[str] = Field(default_factory=list)
    tags_replace: list[str] | None = None

    # D330：与创建/更新同一个校验器。**漏这一行时批量会回 200 并把空串写进 N 行**
    # （实测过一次），所以 tests/test_d330_case_demand.py 里那条「三路都拒空白」是它的门。
    _demand = field_validator("demand_id")(_check_demand)


class CaseOut(BaseModel):
    id: str
    num: int
    project_id: str
    module_id: str | None = None
    template_id: str
    name: str
    priority: str
    description: str | None = None
    # D289：表单四项（steps 是解析后的数组，库里是 JSON 文本）
    precondition: str | None = None
    steps: list[CaseStep] = []
    remark: str | None = None
    case_status: str = CASE_STATUS_DEFAULT
    recycled: bool = False
    custom_fields: dict[str, Any] = {}
    # D281：责任人（空 = 还没定人）；`owner_name` 由列表一次批量解析，不画裸 UUID。
    owner_id: str | None = None
    owner_name: str | None = None
    # D283：标签（库里的逗号串在 service 一处 split）
    tags: list[str] = []
    # D295：版本（id + 名称展示）；旧数据为 None，前端画「—」
    version_id: str | None = None
    version_name: str | None = None
    # D330：需求单号（列表与详情都要带：只有详情带的话，列表按需求筛完看不出筛到了什么）
    demand_id: str | None = None
    # 0125：用例类型 / 执行方式 / 关联测试 / 步骤模型 / 需求平台级联
    case_type: str | None = None
    method: str | None = None
    test_id: str | None = None
    other_test_name: str | None = None
    step_model: str | None = None
    step_description: str | None = None
    expected_result: str | None = None
    demand_platform: str | None = None
    demand_name: str | None = None
    created_by: str | None = None
    created_by_name: str | None = None
    updated_by: str | None = None
    updated_by_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class CaseListRowOut(CaseOut):
    """D234：列表行带「我关注了没」。只在读路径出现，创建/更新回执仍是 CaseOut。"""

    followed: bool = False


class CaseDetailOut(CaseOut):
    """D234：详情现查关注态与人数（不存冗余列）。"""

    followed: bool = False
    follower_count: int = 0


class CaseFollowIn(BaseModel):
    project_id: str
    case_id: str


class CaseFollowOut(BaseModel):
    following: bool
    follower_count: int = 0



class CaseBatchOut(BaseModel):
    ok: bool = True
    affected: int = 0


class CaseBatchCopyIn(BaseModel):
    """D233：批量复制（副本进同一项目；可选目标模块与名称后缀）。

    模块同 `CaseBatchUpdateIn` 用 `module_set` 哨兵：缺省 = 各副本留在源用例自己的
    模块；`module_set=True` 时目标模块以 `module_id` 为准（null = 未分类）。
    评论与前后置关系刻意不复制——它们说的是「那一条用例」的事，不是副本的内容。
    """

    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)
    module_id: str | None = None
    module_set: bool = False
    name_suffix: str = Field(default="（副本）", max_length=32)


class CaseBatchCopyOut(BaseModel):
    ok: bool = True
    affected: int = 0
    case_ids: list[str] = []


class CaseBatchMoveIn(BaseModel):
    """D676：批量移动到模块（形状逐字对齐 `ApiDefBatchMoveIn` / `UiCaseBatchMoveIn`）。

    `module_id=None` = 移到「未分类」。这**不是**「不改」——端点的语义就是移动，
    前端要「不改」就别调它，所以不需要单条 PATCH / 批量编辑那种 `module_set` 声明位
    （多一个声明位就多一套前端分支，而四套批量移动长得一样正是它们能共用一个组件的前提）。
    全有或全无：任一 id 不在本项目的正常集合里 → 404 整批不动。
    上限 500 与本页 `CaseBatchIn`（批量回收/编辑/复制）同尺，也与前端「选择所有数据」同尺。
    """

    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)
    module_id: str | None = None


class CaseBatchMoveOut(BaseModel):
    """D676：批量移动回执（真实移动条数，便于前端把提示说准；与 api/ui/adb 三版同形）。"""

    ok: bool = True
    moved: int


# ══════════ 统计 ══════════
class CaseStatsIn(BaseModel):
    """D236：用例统计（对齐 MS `/report/test/case/count/getReport` 的 X 轴子集）。

    开放四个真实存在的分组轴：优先级（MS caselevel）、模块（MS 没有、但本仓
    模块树是基础视图）、创建人（MS creator）、责任人（MS maintainer，D281 有列后
    才开放）。MS 的 casetype 没有等价列——本仓没有用例类型；「用例状态」D289 起
    D291 起补 `case_status` 轴（D289 已把表单写入口做实，三态固定列出、缺的记 0）。

    `recycled` 是**视图开关**（与列表同口径），不是分组轴：正常/回收站各算一份，
    回收站总数额外单列（`recycled_total`），供页头一眼看清「多少在用、多少被删」。
    """

    project_id: str
    group_by: Literal["priority", "module", "creator", "owner", "case_status"] = "priority"
    recycled: bool = False


class CaseStatGroup(BaseModel):
    key: str
    label: str
    count: int = 0


class CaseStatsOut(BaseModel):
    total: int = 0
    recycled_total: int = 0
    group_by: str = "priority"
    groups: list[CaseStatGroup] = []


# ══════════ 评论 ══════════
class CaseCommentListIn(BaseModel):
    project_id: str
    case_id: str


class CaseCommentAddIn(BaseModel):
    project_id: str
    case_id: str
    content: str = Field(min_length=1, max_length=5000)
    parent_id: str | None = None


class CaseCommentGetIn(BaseModel):
    project_id: str
    comment_id: str


class CaseCommentUpdateIn(BaseModel):
    project_id: str
    comment_id: str
    content: str = Field(min_length=1, max_length=5000)


class CaseCommentDeleteIn(BaseModel):
    project_id: str
    comment_id: str


class CaseCommentOut(BaseModel):
    id: str
    case_id: str
    parent_id: str | None = None
    content: str
    reply_user_id: str | None = None
    reply_user_name: str | None = None
    created_by: str
    created_by_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None
    children: list[CaseCommentOut] = []


class CaseCommentListOut(BaseModel):
    items: list[CaseCommentOut] = []
    total: int = 0


# ══════════ 前后置关系 ══════════
class CaseBrief(BaseModel):
    id: str
    num: int
    name: str


class CaseRelationListIn(BaseModel):
    project_id: str
    case_id: str


class CaseRelationAddIn(BaseModel):
    project_id: str
    case_id: str
    target_case_id: str
    relation_type: Literal["predecessor", "successor"]


class CaseRelationDeleteIn(BaseModel):
    project_id: str
    relation_id: str


class CaseRelationOut(BaseModel):
    relation_id: str
    case: CaseBrief
    relation_type: str


class CaseRelationListOut(BaseModel):
    predecessors: list[CaseRelationOut] = []
    successors: list[CaseRelationOut] = []


# ══════════════════════════════ 脑图（D268）══════════════════════════════
class MinderCaseOut(BaseModel):
    """脑图里的用例叶：只带画节点要用的列（详情/编辑走用例本体的接口）。"""

    id: str
    num: int
    name: str
    priority: str


class MinderNodeOut(BaseModel):
    """脑图的树节点。`kind` 只有两种：module（真实模块）/ note（便签）。

    便签不承载用例（`cases` 永远为空），用例只挂在模块下——与 MS 同边界。
    """

    id: str
    kind: Literal["module", "note"]
    name: str
    parent_id: str | None = None
    sort: int = 0
    case_count: int = 0
    cases: list[MinderCaseOut] = []
    children: list[MinderNodeOut] = []


class MinderTreeIn(BaseModel):
    project_id: str


class MinderTreeOut(BaseModel):
    project_id: str
    nodes: list[MinderNodeOut] = []
    unfiled_cases: list[MinderCaseOut] = []
    total_cases: int = 0


class MinderNoteCreateIn(BaseModel):
    project_id: str
    parent_id: str | None = None
    name: str = Field(min_length=1, max_length=200)
    sort: int = 0


class MinderNoteUpdateIn(BaseModel):
    """PATCH 语义：None = 不改；`parent_set` 是「显式传了空值」的声明位（同模块口径）。"""

    project_id: str
    note_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    sort: int | None = None
    parent_id: str | None = None
    parent_set: bool = False


class MinderNoteGetIn(BaseModel):
    project_id: str
    note_id: str


# ══════════ D277：功能用例列表的评审/执行结论批量投影（一页一次，不逐行 N+1） ══════════


class CaseSummaryBatchIn(BaseModel):
    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)


class CaseSummaryOut(BaseModel):
    """一条用例的跨计划视图：最近一次评审的结论 + 最近一次人工执行结论。

    两者都**可能没有**（null = 这条用例从未进过评审 / 从未在任何计划里被执行）——
    没发生过不等于「未通过」，前端必须把 null 与 pass/fail 分开画。
    """

    case_id: str
    review_result: str | None = None  # pending/pass/fail（评审内该用例的当前结论）
    review_name: str | None = None    # 最近一次评审的名字（tooltip 用）
    exec_result: str | None = None    # pass/fail/blocked/skip（计划内人工结论）
    exec_at: str | None = None        # 该结论的执行时刻（ISO）


class CaseSummaryBatchOut(BaseModel):
    """只回仍存在且可见的用例（页面上被删/被私有化的行不回摘要，前端画「—」）。"""

    items: list[CaseSummaryOut] = Field(default_factory=list)
    total: int = 0


# ══════════ D292：功能用例 ↔ 自动化用例关联（「自动更新状态」的写入面） ══════════


class AutomationLinkIn(BaseModel):
    project_id: str
    case_id: str
    # D-TRACK-GAP5（缺口⑤）：加 perf_case——与 services.AUTOMATION_SUBJECT_TABLES 同一份名单，
    # 两边必须一起改（只改表不改 pattern = 关联写面 422；只改 pattern 不改表 = KeyError 500）。
    # 词表外仍 422：这条 pattern 就是「功能用例可关联哪些自动化对象」的正门。
    subject_type: str = Field(pattern="^(api_case|scenario|ui_case|adb_case|perf_case)$")
    subject_id: str = Field(min_length=1, max_length=36)


class AutomationLinkOut(BaseModel):
    id: str
    case_id: str
    subject_type: str
    subject_id: str
    subject_name: str | None = None
    created_by: str | None = None
    created_at: str | None = None


class AutomationLinkListIn(BaseModel):
    project_id: str
    case_id: str


class AutomationLinkDeleteIn(BaseModel):
    project_id: str
    case_id: str
    link_id: str


class AutomationLinkListOut(BaseModel):
    items: list[AutomationLinkOut] = Field(default_factory=list)
    total: int = 0


class AutomationStatusSyncIn(BaseModel):
    """worker 在 run 终态调用的回填入参（内部服务，不暴露给前端）。"""

    project_id: str
    run_id: str
    subject_type: str
    subject_id: str
    status: str = Field(pattern="^(passed|failed|error|fake_error)$")


# ══════════ 1.4 详情补齐：关联缺陷 / 变更历史（2026-12-08 对齐波 B1） ══════════


class CaseDefectListIn(BaseModel):
    project_id: str
    case_id: str


class CaseDefectOut(BaseModel):
    """关联到这条用例的一个缺陷。

    `link_id` + `defect_id` 一起回：解除关联走缺陷域既有的 `defect_link_remove`，
    它的入参正好要这两个 id，用例侧不再开第二条写腿（写入口只有一份）。
    `status` 是缺陷工作流状态码（显示名由前端缺陷域词表渲染），`recycled` 是回收站轴
    ——回收站里的缺陷仍算关联，前端要如实标出来，不静默消失。
    """

    link_id: str
    defect_id: str
    num: int
    title: str
    status: str
    priority: str
    # severity 可空：defect 表这列 nullable=True（defect 自己的 schema 也是 str|None）。
    # 写 str 会让「没填严重程度的缺陷」在构造出参时 ValidationError → 整页 500。
    severity: str | None
    recycled: bool = False
    handle_user_id: str | None = None


class CaseDefectListOut(BaseModel):
    items: list[CaseDefectOut] = Field(default_factory=list)
    total: int = 0


class CaseChangeListIn(BaseModel):
    project_id: str
    case_id: str
    current: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=100)


class CaseChangeOut(BaseModel):
    """一行变更流水（`object_change` 表，append-only）。

    `changes` 是 [{field, from, to}] 字段级前后值，口径与缺陷/环境时间线（D344）逐字
    同源；`actor_name` 现查（流水表只存 actor_id，名字不是不可变事实）。
    """

    id: str
    seq: int
    action: str
    entry: str
    actor_id: str | None = None
    actor_name: str | None = None
    ts: str | None = None
    changes: list[dict[str, Any]] | None = None


class CaseChangeListOut(BaseModel):
    items: list[CaseChangeOut] = Field(default_factory=list)
    total: int = 0


# ══════════ 缺口⑥：用例版本链（设计 §4.5，对齐 MS test_case 版本语义）══════════
# 同一条用例的多个版本共享 num（人读编号跨版本复用），靠 ref_id 区分血缘、
# is_latest 标记当前版本。编辑跨版本插新行（同 MS createNewVersionOrNot），
# 检出=以旧版本快照插新行（不改历史链）。

class CaseVersionRow(BaseModel):
    """版本链里的一行（一个版本 = 一行 functional_case）。"""

    id: str
    num: int
    name: str
    version_id: str | None = None
    version_name: str | None = None
    is_latest: bool = False
    created_by: str | None = None
    created_by_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class CaseVersionsIn(BaseModel):
    project_id: str
    case_id: str


class CaseVersionsOut(BaseModel):
    """按 ref_id 返回版本链（含非 latest），latest 行标 is_latest=true。"""

    ref_id: str
    items: list[CaseVersionRow] = Field(default_factory=list)


class CaseDiffField(BaseModel):
    """字段级对比的一行：字段名 + 两个版本的值。"""

    field: str
    label: str
    left: str | None = None
    right: str | None = None
    changed: bool = False


class CaseDiffIn(BaseModel):
    project_id: str
    ref_id: str
    left_id: str
    right_id: str


class CaseDiffOut(BaseModel):
    """字段级并排对比（名称/优先级/状态/步骤/前置/备注）。"""

    ref_id: str
    left: CaseVersionRow
    right: CaseVersionRow
    fields: list[CaseDiffField] = Field(default_factory=list)


class CaseCheckoutIn(BaseModel):
    """检出=以旧版本快照插新行（不改历史链，同 §4.5 裁定）。"""

    project_id: str
    case_id: str
    version_id: str


class CaseCheckoutOut(CaseOut):
    """检出回执 = 新行的完整 CaseOut（与 create/update 同形）。"""


# ══════════ 0125：版本写操作（创建版本 / 置为最新 / 删除版本）══════════


class CaseVersionCreateIn(BaseModel):
    """创建版本：以指定项目版本新建一行快照（同 MS createVersion）。
    version_id 必填且必须是本项目版本（服务层校验）；同血缘已有该版本 → 409。"""

    project_id: str
    case_id: str
    version_id: str = Field(min_length=1, max_length=36)


class CaseSetLatestIn(BaseModel):
    """置为最新：把血缘内某一版本行标成当前版本（is_latest=1，其余 0）。"""

    project_id: str
    case_id: str
    version_id: str = Field(min_length=1, max_length=36)


class CaseVersionDeleteIn(BaseModel):
    """删除某个历史版本行（同血缘；不允许删当前最新版本 / 唯一版本）。"""

    project_id: str
    case_id: str
    version_id: str = Field(min_length=1, max_length=36)


# ══════════ 0125：功能用例依赖图（批量生成依赖图）══════════


class CaseGraphIn(BaseModel):
    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)


class CaseGraphNode(BaseModel):
    id: str
    num: int
    name: str
    priority: str = "P2"
    module_id: str | None = None


class CaseGraphEdge(BaseModel):
    source: str
    target: str
    relation_type: str


class CaseGraphOut(BaseModel):
    nodes: list[CaseGraphNode] = []
    edges: list[CaseGraphEdge] = []
