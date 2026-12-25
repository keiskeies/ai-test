"""用例评审域 schemas（D194）。"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.modules.review.models import (
    PASS_RULES,
    RESULT_ACTIONS,
    REVIEW_STAGES,
)

_PASS_RULE_PATTERN = "^(" + "|".join(PASS_RULES) + ")$"
_ACTION_PATTERN = "^(" + "|".join(RESULT_ACTIONS) + ")$"
_STAGE_PATTERN = "^(" + "|".join(REVIEW_STAGES) + ")$"


def iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


# ══════════ 评审模块树 ══════════
class ReviewModuleNode(BaseModel):
    id: str
    parent_id: str | None = None
    name: str
    sort: int = 0
    status: str = "normal"
    review_count: int = 0
    children: list[ReviewModuleNode] = []


class ReviewModuleTreeIn(BaseModel):
    project_id: str
    include_recycled: bool = False


class ReviewModuleTreeOut(BaseModel):
    tree: list[ReviewModuleNode] = []
    recycled: list[ReviewModuleNode] = []


class ReviewModuleCreateIn(BaseModel):
    project_id: str
    parent_id: str | None = None
    name: str = Field(min_length=1, max_length=200)
    sort: int = 0


class ReviewModuleUpdateIn(BaseModel):
    project_id: str
    module_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    sort: int | None = None
    parent_id: str | None = None
    parent_set: bool = False


class ReviewModuleGetIn(BaseModel):
    project_id: str
    module_id: str


class ReviewModulePurgeIn(BaseModel):
    project_id: str
    module_id: str
    confirm_name: str = Field(min_length=1, max_length=200)


class ReviewModulePurgeOut(BaseModel):
    ok: bool = True
    purged_modules: int = 0


# ══════════ 评审 ══════════
class ReviewListIn(BaseModel):
    project_id: str
    module_id: str | None = None
    unfiled_only: bool = False
    keyword: str | None = Field(default=None, max_length=255)
    status: Literal["not_started", "in_review", "completed"] | None = None
    created_by_me: bool = False
    reviewing_me: bool = False
    my_todo: bool = False
    # D334：只看我关注的（视图轴）。与 created_by_me / reviewing_me 同族——问的是「我和
    # 这一行的关系」，所以不进 filter 白名单（理由见 services 的 CASE_REVIEW_LIST_FILTER）。
    followed_by_me: bool = False
    # D221：高级搜索条件组（JSON 串，形状见 shared/filter_registry）。与 module_id /
    # unfiled_only / keyword / status / 我相关三开关这些顶层轴并行 AND；None 或空串 = 没筛选。
    filter: str | None = None
    # D291：标签精确筛选（FIND_IN_SET，与功能用例/场景/计划同口径）。
    tag: str | None = Field(default=None, max_length=200)
    current: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=200)


class ReviewCreateIn(BaseModel):
    project_id: str
    module_id: str | None = None
    name: str = Field(min_length=1, max_length=255)
    description: str | None = None
    pass_rule: str = Field(default="single", pattern=_PASS_RULE_PATTERN)
    tags: list[str] = Field(default_factory=list)
    start_at: datetime | None = None
    end_at: datetime | None = None
    case_ids: list[str] = Field(default_factory=list, max_length=500)
    reviewer_ids: list[str] = Field(default_factory=list, max_length=200)


class ReviewUpdateIn(BaseModel):
    project_id: str
    review_id: str
    name: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = None
    module_id: str | None = None
    module_set: bool = False
    start_at: datetime | None = None
    start_at_set: bool = False
    end_at: datetime | None = None
    end_at_set: bool = False
    # 显式拒收：通过规则创建后不可改（MS 同语义），传了不同值 → 422
    pass_rule: str | None = Field(default=None, pattern=_PASS_RULE_PATTERN)
    # D291：None = 不改；[] = 清空；有值 = 改（与功能用例/计划同款哨兵）。
    tags: list[str] | None = None
    # 0125：编辑评审时可整体替换评审人（对齐 MS TestCaseReviewEdit userIds）。
    # None = 不改；[] = 清空所有评审人；有值 = 给评审内全部用例 replace 成这些人。
    reviewer_ids: list[str] | None = Field(default=None, max_length=200)
    # 0125：评审生命周期阶段（编辑态可改；单独端点 review_stage_update 同口径）。
    stage: str | None = Field(default=None, pattern=_STAGE_PATTERN)


class ReviewStageIn(BaseModel):
    """0125：评审生命周期流转（Prepare/Underway/Completed/Finished/Archived）。"""

    project_id: str
    review_id: str
    stage: str = Field(pattern=_STAGE_PATTERN)


class ReviewGetIn(BaseModel):
    project_id: str
    review_id: str


class ReviewDeleteIn(BaseModel):
    project_id: str
    review_id: str
    confirm_name: str = Field(min_length=1, max_length=255)


class ReviewerOut(BaseModel):
    user_id: str
    name: str | None = None


class ReviewOut(BaseModel):
    id: str
    num: int
    project_id: str
    module_id: str | None = None
    name: str
    description: str | None = None
    pass_rule: str
    tags: list[str] = []
    start_at: str | None = None
    end_at: str | None = None
    started: bool = False
    status: str = "not_started"
    # 0125：生命周期阶段（prepare/underway/completed/finished/archived）；旧数据按 status 回退
    stage: str = "prepare"
    case_count: int = 0
    pass_count: int = 0
    resolved_count: int = 0
    pass_rate: float = 0
    reviewer_count: int = 0
    # 0125：评审人姓名列表（去重后按名字；列表「评审人」列展示用）
    reviewer_names: list[str] = []
    created_by: str | None = None
    created_by_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class ReviewListOut(BaseModel):
    items: list[ReviewOut] = []


# ══════════ D334：评审关注人（审计 A7）══════════
# 出参拆两张的理由与 D333 的 ApiDefOut/…ListRowOut/…DetailOut 逐字相同：`followed` 是
# 「当前登录人」的属性，不是评审的属性。挂在共用的 ReviewOut 上，review_create /
# review_update 那两条写路径的回执就都得给它个值——而那一路根本没人查关注表，只能默认
# False，于是「刚点完关注，改个描述回执告诉我没关注」。拆开后写路径仍是 ReviewOut。


class ReviewListRowOut(ReviewOut):
    """列表行：带「我关注了没」。只在列表读路径出现。"""

    followed: bool = False


class ReviewDetailOut(ReviewOut):
    """详情：现查关注态与关注人数（不存冗余列，真相是 follower 行在不在）。"""

    followed: bool = False
    follower_count: int = 0


class ReviewFollowIn(BaseModel):
    project_id: str
    review_id: str


class ReviewFollowOut(BaseModel):
    following: bool
    follower_count: int = 0


# ══════════ 1.6 评审流程化（2026-12-08 对齐波 B1）══════════


class ReviewStartIn(BaseModel):
    project_id: str
    review_id: str


class ReviewReviewerResultOut(BaseModel):
    """一位评审人在该评审里的结论分布。

    `assigned` = 分派给他、且仍在评审里的用例数；`pass/fail` = 他本人最新有效结论
    （active result）的 pass/fail 条数；`pending` = assigned - pass - fail。
    各评审人的数字**不能相加当作评审总数**——multiple 规则下一条用例分派给多人会
    在每人行各计一次，用例级合计永远看 `ReviewDistributionOut.case_count`（与列表
    同源的那份）。
    """

    user_id: str
    name: str | None = None
    assigned: int = 0
    pass_count: int = 0
    fail_count: int = 0
    pending_count: int = 0


class ReviewDistributionOut(ReviewDetailOut):
    """评审详情（含关注态）+ 评审人结果分布。

    继承 ReviewDetailOut：用例级合计（status/case_count/pass_count/resolved_count/
    pass_rate）与服务端 `_summary` 一次算出，和列表行是**同一函数同一口径**——前端
    详情页只发这一枪就拿到「合计 + 人员分布 + 关注态」，不再自己扫用例表二次聚合
    （对齐计划 1.6 的「同一处取数」）。
    未分派给任何人但有结论的用例没有「人」可归属，只进合计、不进任何一行人员分布。
    """

    reviewer_results: list[ReviewReviewerResultOut] = []


class ReviewBatchMoveIn(BaseModel):
    """D334：评审批量移模块（MS `TestCaseReviewController.java:170 /batch/move` 的等价面）。

    全有或全无：任一 id 不存在 → 404 整批不动（勾的是「这一批」，不是「能移的那几条」）。
    `module_id=null` = 移到未分类，与单条 PATCH 的 `module_set` + `module_id=null` 同口径；
    目标模块在回收站 → 404（`_module` 默认不给回收模块），移到回收模块等于把评审藏进
    一棵看不见的树里，那不是「移动」而是「丢弃」。
    """

    project_id: str
    review_ids: list[str] = Field(min_length=1, max_length=500)
    module_id: str | None = None


class ReviewBatchMoveOut(BaseModel):
    moved: int


# ══════════ 评审内的用例 ══════════
class ReviewCaseListIn(BaseModel):
    project_id: str
    review_id: str
    result: Literal["pending", "pass", "fail"] | None = None
    reviewer_id: str | None = None
    todo_only: bool = False
    keyword: str | None = Field(default=None, max_length=255)
    # 0125：模块树筛选（含子树）+ 未分类 + 排序（对齐 MS TestReviewTestCaseList 模块/排序）
    module_id: str | None = None
    unfiled_only: bool = False
    sort_by: Literal["sort", "num", "name", "updated_at", "result"] = "sort"
    sort_order: Literal["asc", "desc"] = "asc"
    current: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=200)


class ReviewReportOut(BaseModel):
    """0125：评审报告（读时聚合，同 _summary 口径）。"""

    review_id: str
    review_name: str
    num: int
    status: str
    stage: str
    pass_rule: str
    pass_rate: float
    case_count: int
    pass_count: int
    fail_count: int
    pending_count: int
    resolved_count: int
    start_at: str | None = None
    end_at: str | None = None
    created_by_name: str | None = None
    generated_at: str
    reviewer_results: list["ReviewReviewerResultOut"] = []
    cases: list[dict] = []


class ReviewCaseOut(BaseModel):
    id: str
    review_id: str
    case_id: str
    case_name: str | None = None
    case_exists: bool = True
    result: str = "pending"
    re_review: bool = False
    reviewers: list[ReviewerOut] = []
    updated_at: str | None = None
    # D880：评审详情主表按 MS 线上补齐的只读列（全部带默认值，老回执形状仍可反序列化）。
    num: int | None = None
    priority: str | None = None
    tags: list[str] = []
    owner_id: str | None = None
    owner_name: str | None = None
    module_id: str | None = None
    module_path: str | None = None
    project_name: str | None = None
    created_at: str | None = None


class ReviewCaseListOut(BaseModel):
    items: list[ReviewCaseOut] = []
    total: int = 0


# ══════════ D342：评审脑图（作用域树，只读投影 + 结论字段） ══════════
class ReviewMinderIn(BaseModel):
    """评审脑图入参：一棵评审的作用域树（只画本评审挂进的功能用例 + 用到的模块）。"""

    project_id: str
    review_id: str


class ReviewMinderCaseOut(BaseModel):
    """评审脑图里的用例行。

    `id` = 功能用例本体 id（与共享 `CaseMindmap` 的绑定键同键）；写侧批结论走已有
    `review_case_submit` / `review_case_re_review`（按 review_id + case_id 定位，不新开结构写）。
    `result` 三值 pending/pass/fail（models.CASE_RESULTS）＝ 该用例在本评审里的当前结论；
    逐人意见是 per-reviewer 的，读侧不往节点上塌缩成「某条意见」，走既有用例详情。
    """

    id: str
    num: int
    name: str
    priority: str
    module_id: str | None = None
    result: str = "pending"
    re_review: bool = False


class ReviewMinderNodeOut(BaseModel):
    """评审脑图树节点：只有模块（kind 恒 module，无便签层）。没挂进本评审的模块被裁掉。

    `kind` 恒 "module"，留着是为了前端直接复用功能脑图那套 `MinderNode`/`MinderTree`
    出参形状，不另起一套 DTO（D342 口径 §134.2）。
    """

    id: str
    kind: str = "module"
    name: str
    parent_id: str | None = None
    sort: int = 0
    case_count: int = 0
    cases: list[ReviewMinderCaseOut] = []
    children: list[ReviewMinderNodeOut] = []


class ReviewMinderTreeOut(BaseModel):
    project_id: str
    review_id: str
    nodes: list[ReviewMinderNodeOut] = []
    unfiled_cases: list[ReviewMinderCaseOut] = []
    total_cases: int = 0


class ReviewCaseAssociateIn(BaseModel):
    project_id: str
    review_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)
    reviewer_ids: list[str] | None = None


class ReviewCaseAssociateOut(BaseModel):
    created: int = 0
    skipped: int = 0


class ReviewCaseDisassociateIn(BaseModel):
    project_id: str
    review_id: str
    case_id: str


class ReviewCaseBatchDisassociateIn(BaseModel):
    project_id: str
    review_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)


class ReviewCaseReviewersIn(BaseModel):
    project_id: str
    review_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)
    reviewer_ids: list[str] = Field(default_factory=list, max_length=200)
    mode: Literal["replace", "append"] = "replace"


class ReviewCaseReviewersOut(BaseModel):
    affected: int = 0


class ReviewSubmitIn(BaseModel):
    project_id: str
    review_id: str
    case_id: str
    action: str = Field(pattern=_ACTION_PATTERN)
    comment: str | None = Field(default=None, max_length=5000)


class ReviewBatchSubmitIn(BaseModel):
    project_id: str
    review_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)
    action: str = Field(pattern=_ACTION_PATTERN)
    comment: str | None = Field(default=None, max_length=5000)


class ReviewBatchSubmitOut(BaseModel):
    affected: int = 0
    skipped: list[str] = []


class ReviewCaseReReviewIn(BaseModel):
    project_id: str
    review_id: str
    case_id: str


class ReviewCaseBatchReReviewIn(BaseModel):
    project_id: str
    review_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)


class ReviewResultOut(BaseModel):
    id: str
    user_id: str
    user_name: str | None = None
    action: str
    comment: str | None = None
    active: bool = False
    created_at: str | None = None


class ReviewResultHistoryOut(BaseModel):
    items: list[ReviewResultOut] = []


class ReviewCaseReviewsIn(BaseModel):
    project_id: str
    case_id: str


class CaseReviewLinkOut(BaseModel):
    review_id: str
    review_num: int
    review_name: str
    status: str
    result: str
    re_review: bool = False
    case_count: int = 0
    pass_rate: float = 0


class ReviewCaseReviewsOut(BaseModel):
    items: list[CaseReviewLinkOut] = []


class AutoReReviewIn(BaseModel):
    project_id: str
    case_id: str


class AutoReReviewOut(BaseModel):
    affected: int = 0


# ══════════ F-10 反查轴：功能用例 → 覆盖它的评审 ══════════
# 口径逐字对齐计划轴 `testplan/schemas.py` 的 PlanCaseRefs*（count 永远照报、明细按读位
# 给不给），只是那边按 subject_ids 批量、这边按单条对象。行字段名与本批的缺陷轴
# `DefectCaseRefItem`（num/title）同形 —— 两行的语义都是「引用方的头 + 一条关系信息」，
# 不必各起一套前缀。评审列表已有的 `CaseReviewLinkOut` 用 review_num/review_name 是它自己的
# 历史形状（它还要带 status/case_count/pass_rate，是详情卡不是反查行），本面不抄它。
class ReviewCaseReferencesIn(BaseModel):
    """HTTP 面是**单条查询**（scalar `case_id`），刻意不是 `case_ids: list`。

    GET 把必填 list 摊成 query 会得到一条「路由存在但永远读不到入参」的路由，坑的完整实测
    记录在 `ui_test/schemas.py` 的 `UiCaseReferencesIn` 与本批的 `DefectCaseReferencesIn`，
    此处不抄第三份。本轮没有批量消费方（「查看引用」抽屉一次只问一个对象），不预建。
    """

    project_id: str
    case_id: str


class ReviewCaseRefItem(BaseModel):
    review_id: str
    # 项目内人读编号（uq_case_review_project_num；`review/models.py:52` 是 `Mapped[int]`）。
    # 画它、不画裸 uuid —— 与评审列表 ID 列同一个数。
    # **类型裁定：保持 int，不许改成 str。** 本面承诺按 num 升序 + review_id 次键输出
    # （判据④，`services.py::review_case_references` 用 tuple 自然序排），写成 str 会让排序
    # 变成字典序 —— num 由 `project_num_next` 单调取号、位数会长，字典序下
    # `"100002" < "99999"`，「越早开的评审越靠前」这条承诺当场翻掉。测试侧的比对同样是
    # JSON 整数（`tests/test_f10_defect_review_refs.py` 的
    # `test_review_axis_reader_gets_details_with_result`）。与缺陷轴 `DefectCaseRefItem.num`
    # 同裁定、同理由。
    num: int
    name: str
    # CASE_RESULTS 码值：这条用例在**该评审里**的当前结论（关联行上的 result，唯一写入口是
    # 提交/重审）。这条轴比计划轴多一个真信息：计划只回答「挂着」，评审还回答「评审到哪一步」。
    # 中文由前端词表翻，后端不编（`web/src/shared/*Vocab.ts` 同一纪律）。
    result: str


class ReviewCaseReferencesOut(BaseModel):
    items: list[ReviewCaseRefItem] = Field(default_factory=list)
    # **永远照报**：被隐瞒时 items 为空但 total 是真数。「有 2 个评审覆盖它」和「没有任何评审
    # 覆盖它」是两个必须分得开的结论，把前者画成后者会放人删掉正在被评审的用例。
    total: int = 0
    # 有引用但说不出是谁（缺 `review:review:read`）→ True。「查不到是哪个评审」要说出口，
    # 不能退化成「没评审覆盖」这种会让人误删的假安慰（`_plan_ref_groups` 原话）。
    details_hidden: bool = False


# ══════════ 评论（D675）══════════
# 字段与 `functional/schemas.py` 的 `CaseComment*` / `defect/schemas.py` 的 `DefectComment*`
# 逐字同形（含 max_length=5000 与「不 strip」的空白正文口径：三套评论里任何一套都不做
# strip，单独给评审加一条更严的规则就是让「同样一句空格」在三个页面得到两种答案）。
# 唯一必然的差别还是被评论对象的定位：这里要 review_id + case_id 两根。
class ReviewCaseCommentListIn(BaseModel):
    project_id: str
    review_id: str
    case_id: str


class ReviewCaseCommentAddIn(BaseModel):
    project_id: str
    review_id: str
    case_id: str
    content: str = Field(min_length=1, max_length=5000)
    parent_id: str | None = None


class ReviewCaseCommentUpdateIn(BaseModel):
    project_id: str
    comment_id: str
    content: str = Field(min_length=1, max_length=5000)


class ReviewCaseCommentDeleteIn(BaseModel):
    project_id: str
    comment_id: str


class ReviewCaseCommentOut(BaseModel):
    id: str
    review_id: str
    case_id: str
    parent_id: str | None = None
    content: str
    reply_user_id: str | None = None
    reply_user_name: str | None = None
    created_by: str
    created_by_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None
    children: list[ReviewCaseCommentOut] = []


class ReviewCaseCommentListOut(BaseModel):
    items: list[ReviewCaseCommentOut] = []
    total: int = 0


class ReviewCaseCommentBatchOut(BaseModel):
    """删除回执：与 `CaseBatchOut` / `DefectBatchOut` 同义。本域没有批量评论面，
    所以 affected 恒为 1，但形状照两份金线留齐——三套评论的回执形状不同就是债。"""

    ok: bool = True
    affected: int = 0
