"""计划域 schemas（D183 步 1）。"""

from __future__ import annotations

from datetime import UTC, datetime

from pydantic import BaseModel, Field, field_validator


def iso(dt: datetime | None) -> str | None:
    """datetime → 带时区偏移的 ISO；None 透传。

    第三处同款（scenario/services.py:46、ui_test/schemas.iso:25 各有一份）——合并要动
    已交付面，本刀不合并；两处口径一致，出现第四个消费者时一起做（ui_test 同款注释的口径）。
    """
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


# 0126：计划执行配置词表（与 models.PLAN_EXECUTION_MODES 等同一份；前端按此展示）
PLAN_EXECUTION_MODES: tuple[str, ...] = ("serial", "parallel")
PLAN_ENVIRONMENT_TYPES: tuple[str, ...] = ("JSON", "GROUP")
PLAN_MANUAL_STATUSES: tuple[str, ...] = ("prepare", "underway", "finished", "completed")


class PlanCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    # 描述不设 max_length：列是 Text，MS 的计划描述能写整页；长度上限卡多少没有业务依据，
    # 拍一个数字只会让「写到一半保存失败」变成玄学 bug。
    description: str | None = None
    # D211：所属模块（可空 = 未分组）。服务层验「同项目存在」，不在 schema 里验。
    module_id: str | None = None
    # D279：测试阶段/计划与实际起止/责任人（对齐 MS 计划表单的六列）。全部可选；
    # 两对时间的先后顺序由服务层校验（结束早于开始 → 422），owner_id 必须为本项目成员。
    # 空 = 未填（不编默认值：没填的计划开始时间就是没有，不是「今天」）。
    stage: str | None = Field(default=None, max_length=32)
    planned_start: datetime | None = None
    planned_end: datetime | None = None
    actual_start: datetime | None = None
    actual_end: datetime | None = None
    owner_id: str | None = None
    # D285：标签（去空白/去重保序，空 = 无标签；存法见 shared/tags.py）
    tags: list[str] = Field(default_factory=list)
    # D292：MS 计划表单两个开关。默认 false = 老行为（不自动回填、不许重复关联）。
    automatic_status_update: bool = False
    repeat_case: bool = False
    # S-7：「执行完通知」三值。默认 none = 老行为（手动 run 零通知），与列的 server_default 同值
    # ——两处默认必须同一个词，否则「前端没发这一键」与「库里存量行」会落成两种配置。
    # 词表校验在服务层（_check_notify_event）：pydantic 的 Literal 会把枚外值报成
    # 「字段校验失败」而不是「这个词不行、可选这三个」，而 422 的 details.allowed 是契约字段。
    notify_event: str = "none"
    # 0126：执行配置（对齐 MS 计划执行配置：环境类型 / 环境组 / 执行模式）。缺省 = 老行为。
    execution_mode: str = "serial"
    environment_type: str = "JSON"
    environment_group_id: str | None = None
    # 0126：手动状态（MS 计划状态列）；None = 未设置，前端按实时现算状态展示。
    manual_status: str | None = None


class PlanListIn(BaseModel):
    project_id: str
    # 页码制（D47-b 口径，MS 页脚 {current, pageSize, total}）。本端点**只做页码**，
    # 不挂 cursor：新页没有键集的历史包袱，摆两种模式 = 给前端「我在哪」两套真相
    # （core/errors.paginate_page docstring 同一判断）。
    current: int = Field(default=1, ge=1)
    size: int = Field(default=50, ge=1, le=200)
    # D211：按模块过滤。给 module_id = 该模块**及其整棵子树**（MS 左树点父节点看全子树）；
    # unassigned=True = 只看未分组（module_id 为空的计划）。两者互斥（服务层 422）。
    module_id: str | None = None
    unassigned: bool = False
    # D212：高级搜索（§11.5.1 / D47-a 铺到计划列表）。JSON 串——GET query 装不下嵌套对象
    # （filter_registry.parse_filter_json 的注释）。能筛哪些字段由 services.PLAN_LIST_FILTER
    # 登记，入参模型只负责「收下一个条件」，不在这里抄字段名。
    filter: str | None = None
    # D231：只看我关注的计划（plan_follower 里当前用户的行）。与模块/未分组/条件组并行 AND；
    # 不作为高级搜索字段（「关注」是视图轴，不是计划表上的列——同缺陷 followed_by_me 的口径）。
    followed_by_me: bool = False
    # D285：标签精确筛选（FIND_IN_SET；全空白 = 不过滤）。与模块/条件组/关注并行 AND。
    tag: str | None = Field(default=None, max_length=200)


class PlanGetIn(BaseModel):
    project_id: str
    plan_id: str


class PlanUpdateIn(BaseModel):
    """普通更新路径改不了归档，且**不静默丢弃** `archived`。

    为什么不是「模型里干脆没有 archived 字段」就完事：**未知键被默默丢掉是全仓的默认行为，
    不是哪条路由的特殊构造**——pydantic 的 `extra` 默认就是 `ignore`，而全仓没有任何一个模型
    声明过 `forbid`（`grep -rn 'extra=' app/ --include=*.py | grep -c forbid` = 0，实测）。
    于是 `{"archived": true}` 在校验那一层就被丢掉、调用方拿到 200，以为归档成功了，实际
    什么都没发生。带路径参数的路由还有一层 `create_model` 重建（core/service.py:374-387），
    它**不改变**这个后果：不带路径参数的 `plan_create` 同样吞未知键（本轮对照实测过，
    台账第六十轮勘误记的就是我先前把它当成了病因）。这正是计划 §三 4 骂过的病（开关说允许、
    实现偷偷去重），单向门更不能这么骗。所以这里**显式声明** archived 一枚只做拒收的哨兵字段：
    声明过的字段才会被校验，值一到就 422 说清去哪。显式传 null = 没打算改，放行（返回 None）。
    """

    project_id: str
    plan_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = None
    archived: bool | None = None
    # D211：移动/移出模块用 `module_set` 显式哨兵（parent_set 同款）——否则「不传」与
    # 「传 null」在 pydantic 里分不出来，移出模块（module_id=null）就成了做不到的事。
    module_set: bool = False
    module_id: str | None = None
    # D279：测试阶段/计划与实际起止/责任人。五个可清空位都用 `*_set` 哨兵显式区分
    # 「不带」（不动）与「带 null」（清空）——review.ReviewUpdateIn.start_at_set 同款；
    # 否则「把我从责任人里摘掉」在 pydantic 里与「这次不改责任人」分不开。
    stage: str | None = Field(default=None, max_length=32)
    stage_set: bool = False
    planned_start: datetime | None = None
    planned_start_set: bool = False
    planned_end: datetime | None = None
    planned_end_set: bool = False
    actual_start: datetime | None = None
    actual_start_set: bool = False
    actual_end: datetime | None = None
    actual_end_set: bool = False
    owner_id: str | None = None
    owner_set: bool = False
    # D285：标签三态——None = 不改、[] = 清空、带值 = 覆盖（与 api/functional/scenario 同款）
    tags: list[str] | None = None
    # D292：两个布尔开关（非三态：表单总是整单提交，传了就改）。
    automatic_status_update: bool | None = None
    repeat_case: bool | None = None
    # S-7：「执行完通知」用 `str | None = None`（None = 本次不改），**不发明 `notify_event_set`**。
    # 上面那批 `*_set` 哨兵解决的是「可清空位」的问题：`stage=null` 想说「清空」而
    # 不带 stage 想说「不动」，两者在 pydantic 里都是 None，分不开（类 docstring 整段在讲这件事）。
    # 这一列**没有「清空」这个动作** —— 它的最低档就是 `"none"` 这个真值，
    # 「不通知」是发 `"notify_event": "none"` 得到的，而 None 从此只代表「这次没带这一栏」。
    # 再加一枚哨兵就是给同一个事实立第二把尺（而且它永远只有一个可能的值 true）。
    notify_event: str | None = None
    # R-6（0109）：计划记住的投递级资源池默认值，可空可清空，用 `resource_pool_set`
    # 显式哨兵区分「不带」（不动这一格）与「带 null」（清空）——否则「不改」与「清空」
    # 在 pydantic 里都是同一个 None，只能二选一，而两个选项都是事故：当成「不改」则
    # 清空永远发不出去（弹窗里点「不指定池」静默失败）；当成「清空」则
    # web/src/pages/plans.tsx:213-220 那种整单 PATCH（只发自己那几格 + 六个 *_set、
    # **不发** resource_pool_set）每一次改名字都会把这个计划的池抹掉，200 回执、
    # 配置已死。带了哨兵则 plans.tsx 一个字节不用改（它不发这个哨兵 ⇒ 不动这一格），
    # 弹窗清空发 `resource_pool_set: true, resource_pool_id: null`。
    # 同款先例：`module_set`（本文件 :96-99）；**反例**：`notify_event`（上一条）——
    # 那一列没有「清空」这个动作，最低档是 "none" 这个真值，None 只代表「这次没带」。
    resource_pool_set: bool = False
    resource_pool_id: str | None = None
    # 0126：执行配置三格（None = 本次不改；environment_group_set 显式哨兵允许清空环境组）。
    execution_mode: str | None = None
    environment_type: str | None = None
    environment_group_set: bool = False
    environment_group_id: str | None = None
    # 0126：手动状态（None = 本次不改；带 manual_status_set=true + null = 清空；词表外 422）。
    manual_status: str | None = None
    manual_status_set: bool = False

    @field_validator("archived")
    @classmethod
    def _reject_archived(cls, v: bool | None) -> None:
        if v is not None:
            raise ValueError(
                "archived 不能从更新路径修改：归档走 POST /plans/{plan_id}/archive"
                "（testplan:plan:manage，且无反归档路径）"
            )
        return None


class PlanDeleteIn(BaseModel):
    project_id: str
    plan_id: str


class PlanBatchDeleteIn(BaseModel):
    """D209：批量删除计划（MS `/delete/batch`）。全有或全无：任一 id 不在本项目 → 404 整批不动。"""

    project_id: str
    # D395：上限 500 与前端「选择所有数据」同尺（统计接口的 plan_ids 仍按列表上限 200，不跟）。
    plan_ids: list[str] = Field(min_length=1, max_length=500)


class PlanArchiveIn(BaseModel):
    project_id: str
    plan_id: str


# ══════════ D211：计划模块树 ══════════
class PlanModuleTreeIn(BaseModel):
    project_id: str


class PlanModuleNode(BaseModel):
    id: str
    parent_id: str | None = None
    name: str
    sort: int
    # 本模块直属计划数（不含子模块；含归档计划——archive 不改 module_id，见 models.PlanModule）
    plan_count: int = 0
    children: list[PlanModuleNode] = Field(default_factory=list)


class PlanModuleTreeOut(BaseModel):
    nodes: list[PlanModuleNode]
    # 未分组的计划数（module_id 为空）。树里没有「未分组」这个假节点——它不是模块，
    # 是一类没有模块的计划；前端把它渲染成树旁边的一条入口，而不是混进树数据。
    unassigned_count: int = 0


class PlanModuleCreateIn(BaseModel):
    project_id: str
    parent_id: str | None = None
    name: str = Field(min_length=1, max_length=200)
    sort: int = 0


class PlanModuleGetIn(BaseModel):
    project_id: str
    module_id: str


class PlanModuleUpdateIn(BaseModel):
    """改名 / 移动（parent_set 哨兵）/ 排序。防环与同父重名在服务层。"""

    project_id: str
    module_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    parent_set: bool = False
    parent_id: str | None = None
    sort: int | None = None


class PlanCopyIn(BaseModel):
    """D208：复制计划。只有 `name` 可选，其余全从源计划抄。

    - 不给 `name` → 抄 MS 的命名形状 `<源名>_<5 位随机>_COPY`（截断到 200，后缀先保）；
      给了就按给的来（先过同项目重名 409 与 200 上限）。
    - **不抄执行结论**：MS 复制计划时把功能用例行重置为 Prepare，我们对应地不复制
      plan_functional_exec / history 与 plan_report——复制出来的是「同一批用例、全新的
      一轮执行」，而不是把上一轮的通过率一起搬过去（搬过去 = 新计划一开始就声称跑过）。
    - 归档位不抄：复制件是**可用的新计划**（archived=False），MS 同样把 status 复位 Prepare。
    """

    project_id: str
    plan_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)


class PlanOut(BaseModel):
    id: str
    project_id: str
    name: str
    description: str | None = None
    archived: bool
    module_id: str | None = None
    # D279：阶段/计划与实际起止/责任人（owner_name 由读路一次批量解析，列表不画裸 UUID）
    stage: str | None = None
    planned_start: str | None = None
    planned_end: str | None = None
    actual_start: str | None = None
    actual_end: str | None = None
    owner_id: str | None = None
    owner_name: str | None = None
    # D285：标签数组（空数组 = 无标签；空 ≠ 取数失败，取数失败整行不出）
    tags: list[str] = Field(default_factory=list)
    # D292：MS 表单两个开关（写回显，不能只写不读）。
    automatic_status_update: bool = False
    repeat_case: bool = False
    # S-7：执行完通知（写回显同上一条；缺这一位的话表单重开永远显示「不通知」，
    # 用户以为没保存上——那是把后端已经存对的值说成没存）。
    notify_event: str = "none"
    # R-6（0109）：计划记住的资源池（投递级默认值）。写回显同 notify_event——缺这一位
    # 执行配置弹窗重开永远显示「没选池」，用户以为没保存上；可空 = 没选过 / 已清空。
    resource_pool_id: str | None = None
    # 0126：执行配置扩展（缺行 = 默认值）。
    execution_mode: str = "serial"
    environment_type: str = "JSON"
    environment_group_id: str | None = None
    environment_group_name: str | None = None
    manual_status: str | None = None
    # 0126：计划定时任务摘要（来自 schedule_task，subject_type=plan；无定时 = None/false）。
    schedule_task_id: str | None = None
    schedule_cron: str | None = None
    schedule_enabled: bool | None = None
    created_by: str | None = None
    created_by_name: str | None = None
    updated_by: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class PlanListRowOut(PlanOut):
    """D231 列表行 = PlanOut + 「我是否关注」。

    只回答「我」这一位，不塞 follower_count：列表若带关注总数，就得为每页再做一次
    GROUP BY（本页用不上，纯为凑列），而「有多少人关注」是详情页的问题
    （PlanDetailOut 给，plan_get 单独一次 count）。写路径（create/update/archive/copy）
    仍返回 PlanOut——新建/改名不改变关注关系，凭空补两位「不是从库里读的」才是谎。
    """

    followed: bool = False


class PlanDetailOut(PlanOut):
    """D231 详情 = PlanOut + 我是否关注 + 关注总数（现查 plan_follower 两问，不存冗余列）。"""

    followed: bool = False
    follower_count: int = 0


class PlanFollowIn(BaseModel):
    """关注/取消关注入参（路径带 plan_id，service 的 create_model 合并）。"""

    project_id: str
    plan_id: str


class PlanFollowOut(BaseModel):
    """关注态回执：following = 操作后的真相（幂等：重复关注仍 True，重复取关仍 False）；
    follower_count 是操作后现查的行数，不返回「本次影响了多少」。"""

    following: bool
    follower_count: int = 0


# ══════════ 步 2：plan_case_link 关联行 ══════════

# 关联可收的 subject 词表（models.PlanCaseLink docstring 有拒收 inline/api_definition 的理由）。
# 放在 schemas 顶层：写入口校验与单测读同一份，两处不可能分叉。
# D204 加入 functional_case：功能用例在计划里是**人工执行**（没有 run_record），
# 结论落 plan_functional_exec，见 models.PlanFunctionalExec 的 docstring。
# D340：性能用例可挂进计划（读侧）。perf_case 不进 _PLAN_RUN_SERVICES（plan_execute 对它
# 走 svc_name is None 分支、如实回报「请在关联行单独执行」），但结论读 perf_run 表（压测
# 不写 run_record，见 §173.2），计划状态/报告因此能算出性能关联行的「已执行/通过」。
# 2026-12-12：ui_scenario（UI 场景）进计划词表——与 ui_case 同在 UI 域，但它是独立实体
# （多步合一执行、独立 run_record.subject_type）；执行同样不随 plan_execute 批量投递
# （四路投递契约不变），计划状态/报告按 run_record 的 (subject_type, subject_id) 现算。
PLAN_LINK_SUBJECT_TYPES = ("api_case", "scenario", "ui_case", "ui_scenario", "adb_case", "functional_case", "perf_case")


class PlanLinkCreateIn(BaseModel):
    """单条关联（`POST /plans/{plan_id}/case-links` 的入参）。

    F-11 没把这一面并进批量版、也没改它的形状：`tests/test_d183_plan_links.py` 逐条钉着
    它的 409 文案与 env 抄口径（`test_duplicate_409_same_plan_cross_plan_allowed:270`、
    `test_four_subject_types_written_and_read:190`，实测 2026-12-13 该文件 13 passed）。
    批量版走它**体内的规则**（`services._plan_link_plan`，2026-12-13 打开核对在 services.py:1416），
    不走它的错误形状——「已在计划中」在单条是 409，在批量是 `skipped(already_linked)`，
    见 `plan_link_batch_create` 的裁定 3。
    """

    project_id: str
    plan_id: str
    subject_type: str
    subject_id: str = Field(min_length=1, max_length=36)
    # 可选覆盖：传了就用它（先过归属校验），没传则能抄就抄（scenario/ui_case 的 env_id）。
    # 抄不到留空 = 执行时沿用该 subject 自己的默认口径（§四 末段，三种 subject 不同源）。
    env_id: str | None = None


class PlanLinkListIn(BaseModel):
    project_id: str
    plan_id: str
    # 页码制（D47-b 口径 + plan_list 同款判断）：只做页码、不挂 cursor，
    # 两种模式并存 = 对「我在哪」给两套真相。
    current: int = Field(default=1, ge=1)
    size: int = Field(default=50, ge=1, le=200)
    # D300：按 subject_type 过滤（计划详情「功能/接口/场景/UI/性能」分页签用）。
    # None = 不过滤（全部）。词表外的值 422 而不是静默回空表——「这一类型还没挂用例」
    # 与「你筛的类型根本不存在」在界面上必须能分开，否则分页脚会给出一个假的 0。
    subject_type: str | None = None


class PlanLinkDeleteIn(BaseModel):
    project_id: str
    plan_id: str
    link_id: str


# Phase 1.1（MS 计划详情五个类型页签）：MS 的页签词表 → 本仓 subject_type 词表的唯一映射。
# 放在 schemas 顶层（与 PLAN_LINK_SUBJECT_TYPES 同一纪律）：写校验与单测读同一份，不分叉。
# adb_case 在本仓可挂进计划（D292 词表里有它），但 **MS v2.10 的五个页签没有 ADB 这一页**——
# 映射表里故意没有它，`plan_cases_by_type` 收到词表外的 type 走 422（不是静默空表）。
# 五个键逐字 =  parity 计划与前端页签的 type 取值，两边不许各起一套拼写。
PLAN_CASE_TYPE_TABS: dict[str, str] = {
    "functional": "functional_case",
    "api": "api_case",
    "api_scenario": "scenario",
    "ui": "ui_case",
    "performance": "perf_case",
}


class PlanCasesByTypeIn(BaseModel):
    """Phase 1.1：按 MS 类型页签读计划关联行（type 过滤 + 关键词 + 页码分页）。

    与 PlanLinkListIn 的分工：那条按**本仓词表**（subject_type 六值）过滤，本条按
    **MS 页签词表**（五值）过滤——两个词表各管各的入口，映射只在 services 里查
    PLAN_CASE_TYPE_TABS 一处。keyword 打在 subject_name 快照列上（关联行的名字快照，
    与 link_list 的排序列同源，不 join 用例本体——用例改名不许让分页脚跳数）。
    """

    project_id: str
    plan_id: str
    type: str
    keyword: str | None = Field(default=None, max_length=100)
    # F-5「只看指派给我的」：为真时只回 executor_id == 当前用户的关联行。
    # **身份不进入参**——这里只有一个 bool，当前用户由服务端从 ctx.user_id 取
    # （core/service.py:44，认证层构造）。若改成让调用方自报 user_id，任何人都能
    # 查别人的待办，那是把鉴权推给前端。
    # 只看 executor_id 一个字段：关联行（plan_case_link）根本没有 owner_id 列，
    # 「计划负责人」是另一张表的另一个概念——拿它参与 OR 会把「计划是某甲的」
    # 说成「这条由某甲执行」。
    mine_only: bool = False
    # 缺口①（2026-12-17）：功能用例页签的**模块子树过滤**。只对 type=functional 有意义——
    # 其余四类（api/scenario/ui/perf）的关联行没有功能模块归属（functional_case.module_id
    # 才指 functional_module），收到 module_id 时服务层忽略（理由钉在 plan_cases_by_type）。
    # 前端只在功能页签渲染模块过滤入口，所以用户永远看不到「选了模块却没过滤」的矛盾态。
    module_id: str | None = Field(default=None)
    # 页码制（plan_list / plan_link_list 同款裁决：只做页码、不挂 cursor）。
    current: int = Field(default=1, ge=1)
    size: int = Field(default=50, ge=1, le=200)


class PlanLinkAssignIn(BaseModel):
    """D206：批量指派执行人。`executor_id=None` = 取消指派（不是「不改」）。"""

    project_id: str
    plan_id: str
    link_ids: list[str] = Field(min_length=1, max_length=200)
    executor_id: str | None = None


class PlanLinkAssignOut(BaseModel):
    updated: int


class PlanLinkSortIn(BaseModel):
    """D206：拖拽排序。`link_ids` 的先后就是新顺序（列表下标 → sort_order）。"""

    project_id: str
    plan_id: str
    link_ids: list[str] = Field(min_length=1, max_length=500)


class PlanLinkSortOut(BaseModel):
    updated: int


class PlanLinkBatchDeleteIn(BaseModel):
    """D206：批量取消关联（全有或全无：任一 link 不在本计划 → 404，一行都不删）。
    D398：上限 500 与前端「选择所有数据」同尺。"""

    project_id: str
    plan_id: str
    link_ids: list[str] = Field(min_length=1, max_length=500)


class PlanLinkBatchDeleteOut(BaseModel):
    updated: int


# ══════════ F-11：批量把可执行用例挂进计划（四站列表的「添加到测试计划」写面） ══════════

# 批量创建跳过原因的稳定码。写在这里而不是散在 service 的 return 里：
# 前端按它分叉文案、Agent 按它分叉后续动作，字符串本身是对外契约（同
# PLAN_LINK_SUBJECT_TYPES 的「写入口与测试读同一份」纪律，本文件 :284 段首注释）。
# 刻意**不是中文句子**——中文归 description/前端词表，改措辞不该改断言。
# 前三个是 F-11 简报定的；第四个 subject_disabled 是**按盘补的**：单条版对停用用例说的是
# 一句独立的话（services.py:1361 的 409 + details.name，测试 test_d183_plan_links.py:667 钉着），
# 批量只有三值可塞就只能把它谎报成「这条没了」——那是把还能启用的东西说成数据丢了。
# 顺序即优先级无意义，纯词表。
PLAN_LINK_SKIP_REASONS = ("already_linked", "subject_missing", "duplicate_in_request", "subject_disabled")


class PlanLinkBatchCreateIn(BaseModel):
    """F-11：一次把同类型的多个对象挂进同一个计划。

    词表用 `subject_type` + `subject_ids`（单条版 `PlanLinkCreateIn` 的复数），不采纳
    计划原文的 `items: [{case_id, …}]`：同一张 `plan_case_link` 表上长出第二套字段名，
    迟早漂一边（单条版入参/出参/表列三处都叫 `subject_*`，见 `PlanLinkCreateIn` 与
    `models.PlanCaseLink`）。

    `subject_type` 是**单值**：批量入口本来就在某一个域的列表里勾选，一次批量天然同类型；
    一批混类型会让「哪几条因为哪一类失败」变成说不清的话。

    `env_id` 一个批次一个环境（与单条版同口径）：需要「同一批用例两个环境」的场景，
    在前端是两次批量，不该在请求体里造 per-row 环境的第二套形状。
    """

    project_id: str
    plan_id: str
    subject_type: str
    # 上限 500 与 PlanLinkBatchDeleteIn.link_ids 同尺（本文件 :391 的 D398 注释
    # 「上限 500 与前端『选择所有数据』同尺」）——加与删是同一个「全选」手势的两面，
    # 两头各拍一个数就会出现「删得掉、加不回」。别另起一个数。
    # **单个 id 刻意不加 max_length=36**（单条版 `PlanLinkCreateIn.subject_id` 有）：
    # 一个写长的 id 是**行级**问题，按裁定 3 该进 skipped(subject_missing)，而不是把整批
    # 500 条一起 422 掉。String(36) 的列本来就装不下它，查不到 = subject_missing，
    # 答案是同一句真话，只是不再连坐。
    subject_ids: list[str] = Field(min_length=1, max_length=500)
    env_id: str | None = None


class PlanLinkSkip(BaseModel):
    """一条没建成的原因。逐条带原因、不合并、不静默（部分成功的可观察后果）。"""

    subject_id: str
    # 取值见 PLAN_LINK_SKIP_REASONS；稳定码，前端与 Agent 都按它分叉。
    reason: str
    detail: dict[str, object] | None = None


class PlanLinkBatchCreateOut(BaseModel):
    """回执口径：`created + len(skipped) == len(subject_ids)`（**按请求原文**计，不是去重后）。

    等式由 `plan_link_batch_create` 的 docstring 负责成立、由测试逐条钉住。它是**对账**
    而不是安全边界：勾 200 条里 2 条已在计划中，界面要能同时说出「加了 198、跳过 2」，
    而不是只报一个数让人猜剩下的去哪了。

    按**原文**而不是「去重后」计，是为了让这一句在任何 `repeat_case` 取值下都真：开着
    允许重复时同一 id 写两遍会建出两行（seq 0/1），「去重后 = 1」与「created = 2」当场矛盾。

    **刻意不回建成的行**：本模块任何列表口的单次上限是 200（`PlanLinkListIn.size` 的
    `le=200`，本文件 :319），而这里一次能建 500 条 —— 回显它会造出一个比本模块读端点
    允许返回的更大的列表。要建成的行就查 `plan_link_list`（它是关联行的真相来源，
    `tests/test_f11_plan_batch_add.py` 的断言也走那里，不看回执自算的数）。
    """

    created: int
    skipped: list[PlanLinkSkip] = Field(default_factory=list)


# —— D335① 内部对象反查（计划轴删除保护，不暴露 HTTP；六域经 REGISTRY 调它）——
class PlanCaseRefsIn(BaseModel):
    """对象钥匙反查：入参 `project_id + subject_type + subject_ids`（**不带 plan_id**）。

    批量口径：回收 / 彻底删除一次牵出一个对象，逐个问是 N+1；词表外 subject_type
    由服务端 422（`PLAN_LINK_SUBJECT_TYPES` 单份，写入口与测试读同一份）。
    """

    project_id: str
    subject_type: str
    subject_ids: list[str] = Field(default_factory=list)


class PlanRefItem(BaseModel):
    plan_id: str
    plan_name: str


class PlanRefGroup(BaseModel):
    subject_id: str  # 被挂着的对象 id
    count: int = 0  # 挂着它的未归档计划数：**永远照报**，拦不拦由数据决定，不由查看权限决定
    # 计划明细；调用方无 testplan:plan:read 时为空列表（数量可见、名字不可见）
    plans: list[PlanRefItem] = []


class PlanCaseRefsOut(BaseModel):
    groups: list[PlanRefGroup] = []
    # True = 有引用但明细被隐瞒（调用方缺 testplan:plan:read）；据此说明「为什么列表是空的」
    details_hidden: bool = False


class PlanLinkUpdateIn(BaseModel):
    """关联行**只改 env**——subject 改不了（那是另一条关联，删了重挂）。

    为什么不学步 1 给 subject 摆拒收哨兵：**未知键被默默丢掉是全仓默认行为**（pydantic
    `extra` 默认 ignore，全仓没有一个模型声明过 forbid——`grep -c forbid` 实测 0），
    带路径参数的路由再经 `create_model` 按声明字段重建 body 模型（core/service.py:374-395），
    两条路都通向同一后果：本模型不声明 subject_*，`{"subject_id": ...}` 就在校验那一步静默
    丢弃。PlanUpdateIn 那颗哨兵之所以有效，靠的是「服务**声明过**这个字段」（声明过才会被
    校验），不是靠 create_model 做了什么特别的事。接受这一处丢键的代价，是因为「悄悄忽略
    没用的键」≠「假装归档成功」：调用方拿到的 200 只回执 env，没有任何一列声称 subject 动了。
    归档那种**单向门**才必须 422 指路。

    env 的三态用显式哨兵，不靠 None 猜：不带 env_id = 不动（plan_update 对 None 的同款
    口径）；env_id 给字符串 = 换绑（先过归属校验）；clear_env=true = 清空。**两个同时给
    是 422**——「换成 A 同时清空」是说不清的一句话，别替调用方猜。
    """

    project_id: str
    plan_id: str
    link_id: str
    env_id: str | None = None
    clear_env: bool = False


class PlanLinkOut(BaseModel):
    id: str
    project_id: str
    plan_id: str
    subject_type: str
    subject_id: str
    subject_name: str
    env_id: str | None = None
    # D206：指派执行人与手工排序位（见 models.PlanCaseLink 的逐列口径）
    executor_id: str | None = None
    sort_order: int = 0
    # D292：同计划同对象的第 N 次关联（repeat_case=true 时 >0）。
    seq: int = 0
    created_by: str | None = None
    created_at: str | None = None
    # updated_at 在场因为**有写入方**：TimestampMixin 的 onupdate 在 env 改绑时刷新
    # （services.plan_link_update 是唯一动列的更新路径），读方 = plan_link_list 自己
    # （plan_record 的 updated_at 同款「列表展示列」口径）。挂名不写/不读的列不进（§六 1）。
    updated_at: str | None = None


# ══════════ D204：计划内功能用例（人工执行） ══════════


class PlanFunctionalListIn(BaseModel):
    """功能用例列表：页码制（与 plan_link_list 同尺），支持模块/关键字/结论筛选。"""

    project_id: str
    plan_id: str
    current: int = Field(default=1, ge=1)
    size: int = Field(default=50, ge=1, le=200)
    keyword: str | None = Field(default=None, max_length=100)
    module_id: str | None = None
    # none = 尚未给结论（含从未执行）；四值见 models.PLAN_FUNCTIONAL_RESULTS。
    result: str | None = None


class PlanFunctionalStepResultIn(BaseModel):
    """步骤级执行结果（MS TestPlanCaseStepResultsItem.vue：四态 + 实际结果 ≤500 字）。"""

    index: int = Field(ge=0)
    result: str
    actual_result: str | None = Field(default=None, max_length=500)


class PlanFunctionalStepResultOut(BaseModel):
    index: int
    result: str = "none"
    actual_result: str | None = None


class PlanFunctionalCaseStepOut(BaseModel):
    """用例步骤（functional_case.steps 的只读投影，不含执行结果）。"""

    index: int
    desc: str = ""
    expected: str = ""


class PlanFunctionalExecuteIn(BaseModel):
    """给一批关联写执行结论（单条 = 列表里传一个 link_id）。

    结论词表由 services 对 models.PLAN_FUNCTIONAL_RESULTS 校验（一处定义，不在这里
    再抄一份字面量——两份词表会各自漂移）。comment 是给人看的备注，Text 不限长。
    0126：`actual_result`（整体实际结果，≤500 字）与 `steps`（步骤级四态结果）可选；
    不传 = 只改结论（老调用方 / 批量记录结论），不动已存的步骤现场。
    """

    project_id: str
    plan_id: str
    link_ids: list[str] = Field(min_length=1, max_length=200)
    result: str
    comment: str | None = None
    actual_result: str | None = Field(default=None, max_length=500)
    steps: list[PlanFunctionalStepResultIn] | None = Field(default=None, max_length=200)


class PlanFunctionalHistoryIn(BaseModel):
    project_id: str
    plan_id: str
    link_id: str
    # D218：页码分页（MS 页脚口径）。历史是 append-only 流水，一条用例反复改判后能长得
    # 很长；一次全量返回在「执行 200 次」的用例上就是一次没有上限的响应。默认 20 与
    # 其余列表页同尺；current/size 的边界由 pydantic 拦，负数不落到 OFFSET。
    current: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=200)


class PlanFunctionalCaseOut(BaseModel):
    """计划内功能用例行：关联 + 用例快照字段 + 当前结论（无结论时 result = none）。"""

    link_id: str
    case_id: str
    num: int
    name: str
    priority: str
    module_id: str | None = None
    result: str = "none"
    comment: str | None = None
    executed: bool = False
    executed_by: str | None = None
    executed_at: str | None = None
    # D206：指派执行人与手工排序位（executed_by 是「谁真跑了」，executor_id 是「指派给谁」）
    executor_id: str | None = None
    sort_order: int = 0


class PlanFunctionalDetailOut(PlanFunctionalCaseOut):
    """详情 = 列表行 + 用例描述/自定义字段 + 0126 步骤级执行现场。"""

    description: str | None = None
    custom_fields: dict[str, str] = {}
    # 0126：MS 用例详情字段（0125 迁移加在 functional_case 上，全可空）
    precondition: str | None = None
    steps: list[PlanFunctionalCaseStepOut] = Field(default_factory=list)
    remark: str | None = None
    step_model: str | None = None
    step_description: str | None = None
    expected_result: str | None = None
    case_type: str | None = None
    # 0126：步骤级执行现场（plan_functional_detail_exec；未保存过 = None/空）
    actual_result: str | None = None
    step_results: list[PlanFunctionalStepResultOut] = Field(default_factory=list)


# ══════════ D342：计划脑图（作用域树，只读投影 + 结论字段） ══════════
class PlanMinderIn(BaseModel):
    """计划脑图入参：一棵计划的作用域树（只画本计划挂进的功能用例 + 用到的模块）。"""

    project_id: str
    plan_id: str


class PlanMinderCaseOut(BaseModel):
    """计划脑图里的用例行。

    `id` = 功能用例本体 id（与共享 `CaseMindmap` 的绑定键同键，详情/编辑走用例本体接口）；
    `link_id` 是本计划里这条关联的写键——树上批结论/指派走 `plan_functional_case_execute` /
    `plan_link_assign`，不新开结构写端点（D342 口径：模块与用例结构写一律回功能用例页做）。
    """

    id: str
    num: int
    name: str
    priority: str
    link_id: str
    module_id: str | None = None
    result: str = "none"
    comment: str | None = None
    executed: bool = False
    executed_by: str | None = None
    executed_at: str | None = None
    executor_id: str | None = None


class PlanMinderNodeOut(BaseModel):
    """计划脑图的树节点：只有模块（kind 恒 module，无便签层——便签是功能用例域的东西）。

    用例叶只挂模块，与共享 `CaseMindmap` 同边界；没挂进本计划的模块被裁掉，
    所以树只画「本计划用到的模块子树」。`kind` 恒 "module"（无便签层），留着是为了
    前端直接复用功能脑图那套 `MinderNode`/`MinderTree` 出参形状，不另起一套 DTO。
    """

    id: str
    kind: str = "module"
    name: str
    parent_id: str | None = None
    sort: int = 0
    case_count: int = 0
    cases: list[PlanMinderCaseOut] = []
    children: list[PlanMinderNodeOut] = []


class PlanMinderTreeOut(BaseModel):
    project_id: str
    plan_id: str
    nodes: list[PlanMinderNodeOut] = []
    unfiled_cases: list[PlanMinderCaseOut] = []
    total_cases: int = 0


class PlanFunctionalHistoryOut(BaseModel):
    id: str
    seq: int
    result: str
    comment: str | None = None
    executed_by: str | None = None
    created_at: str | None = None


# ══════════ D207：计划缺陷清单（只读聚合） ══════════


class PlanBugListIn(BaseModel):
    """计划内缺陷清单：页码制（plan_link_list 同尺），只读、去重。

    口径 = MS 的 `ExtTestCaseMapper.getTestPlanBug`（取证：计划内用例关联的缺陷，
    distinct）：一条缺陷可被多条计划内用例指向，这里只出一道。
    """

    project_id: str
    plan_id: str
    current: int = Field(default=1, ge=1)
    size: int = Field(default=50, ge=1, le=200)
    # 只筛不搜：状态/优先级由缺陷词表约束，关键字搜标题（与缺陷列表同字段）。
    status: str | None = None
    priority: str | None = None
    keyword: str | None = Field(default=None, max_length=255)


class PlanBugOut(BaseModel):
    """计划缺陷行 = 缺陷本体字段的只读投影（**不存快照**，读时现取）。"""

    id: str
    num: int
    title: str
    status: str
    priority: str
    handle_user_id: str | None = None
    handle_user_name: str | None = None
    tags: list[str] = Field(default_factory=list)
    created_at: str | None = None
    updated_at: str | None = None


# ══════════ 步 3：实时状态现算（只读投影，不落库） ══════════

# 计划展示态的词表（services._plan_display 是唯一的产出口）。四值里三个是现算的、
# archived 是库里唯一的真相——它优先于一切现算值（归档件照实报数，但 status 取归档）。
PLAN_DISPLAY_STATUSES = ("not_started", "in_progress", "completed", "archived")
# 关联行的「终态结论」词表：none = 没有任何终态 run（含从未跑与跑在中两种情形，
# 区分它们的是 executing 布尔，不塞进这个枚举——「执行中」不是「结论」）。
# D325 加 fake_error（误报）：它既不是 passed 也不是 failed——把只跑出误报的关联折成
# passed 会凭空抬高通过率，折成 failed 又把规则库白配（误报的定义就是「已知问题、
# 这次不追究」）。计数口径同 MS 的 executedCount = 未通过 + 误报 + 通过：计已执行、
# 不计通过、不计失败。
LINK_RESULTS = ("none", "passed", "failed", "fake_error")


class PlanStatusIn(BaseModel):
    project_id: str
    plan_id: str


# ══════════ D275：列表页的状态/规模批量投影（一页一次，不逐行 N+1） ══════════


class PlanStatusBatchIn(BaseModel):
    """判据与 plan_status 逐字同源：同一份关联谓词、同一份 _link_result/_rates/_plan_display，
    只是把「一个计划」换成「当前页的一批计划」。上限 200 与列表 size 上限同尺。"""

    project_id: str
    plan_ids: list[str] = Field(min_length=1, max_length=200)


class PlanSubjectCountsOut(BaseModel):
    """关联行按 subject_type 的规模（MS 列表的「各类型用例数」）。
    词表内每类各一格；词汇表外的值进不了库（写入口 422），所以没有 other 兜底格。"""

    functional_case: int = 0
    api_case: int = 0
    scenario: int = 0
    ui_case: int = 0
    ui_scenario: int = 0
    adb_case: int = 0
    perf_case: int = 0


class PlanStatusSummaryOut(BaseModel):
    """一个计划的列表级状态摘要——字段与 PlanStatusOut 的汇总区逐项对齐（links 明细除外），
    另加 counts。**不返回 links**：列表页不需要明细，返回它是给一页 50 个计划付 50 份明细的钱。"""

    plan_id: str
    archived: bool
    status: str
    total: int
    passed: int
    failed: int
    # D325：只出误报的关联占这一格——计 executed、不计 passed/failed（口径同 MS
    # executedCount = 未通过 + 误报 + 通过）。没有这一格，total ≠ passed+failed+fake_error
    # +not_executed 的账就对不上，界面只能把误报藏进「未通过」里。
    # D363：被取消的 **run 条数**——计 total 的分母口径之外单列，不进 executed/passed/failed。
    # 与其余四格不同分母：其余数的是「关联条数」，这一格数的是「run 条数」（同一条关联取消两次
    # 记 2，取消后又重跑成功的关联照样进这一格）⇒ 这一格可以大于 total，不是算错。
    # 恒等式仍是 total = passed + failed + fake_error + not_executed（取消留在未执行里）。
    cancelled: int
    fake_error: int
    executed: int
    executing: int
    not_executed: int
    pass_rate: float
    execute_rate: float
    counts: PlanSubjectCountsOut


class PlanStatusBatchOut(BaseModel):
    """只回**当前仍存在**的计划（页面上被删掉的行不回摘要，前端画「—」而不是编一个 0）。
    total = 本次实际返回的条数，调用方拿它和请求条数对账，不必猜。"""

    items: list[PlanStatusSummaryOut] = Field(default_factory=list)
    total: int = 0


class PlanLinkStatusOut(BaseModel):
    """一条关联的现算结论。三问全是**与顺序无关**的「有没有过…」（services._link_result）：

    - executed：该关联存在至少一条**终态**（passed/failed/error/fake_error）run（§六 3 的
      「已执行」定义）；
    - executing：存在 queued/running 的 run——界面据此显示「执行中」而不是「没跑过」；
      它与 executed 可以同时为真（跑完过、此刻又在跑），两个布尔各答各的，不互相吞；
    - result：有终态时取 passed/failed/fake_error（终态里出现过 failed/error 即 failed，
      保守口径，见 services 的步 3 判断 2；只有误报命中时为 fake_error，优先级见
      services 的 D325 条款——真失败永远压过误报），没终态恒 none。**queued/running 不进
      这个枚举**——把非 passed 当失败 = 照 execution/models.py:26 那句错注释写代码（步 3
      判断 1）。
    """

    link_id: str
    subject_type: str
    subject_id: str
    subject_name: str
    env_id: str | None = None
    executed: bool
    executing: bool
    result: str


class PlanStatusOut(BaseModel):
    """计划实时状态：**每次查询现算，库里一个展示态列都没有**（§二 1）。

    分母口径（§六 3，业主裁死）：pass_rate = passed ÷ **total**；execute_rate =
    executed ÷ **total**。**未执行（含执行中）拉低通过率**——「跑一半」不算跑完，
    执行率不许在还有一堆用例在机器上跑着的时候先走到 1.0。空计划两个率都是 0.0，
    不是 1.0：「空集合全部已执行」在逻辑上是空真，在界面上是说谎。
    """

    plan_id: str
    project_id: str
    name: str
    archived: bool
    status: str
    total: int
    passed: int
    failed: int
    # D325：结论为误报的关联条数（计 executed、不计 passed/failed）。恒等式
    # total = passed + failed + fake_error + not_executed 由用例钉住——少了这一格，
    # 只出误报的关联要么凭空消失、要么被塞进「未通过」抬高失败数。
    # D363：被取消的 **run 条数**——计 total 的分母口径之外单列，不进 executed/passed/failed。
    # 与其余四格不同分母：其余数的是「关联条数」，这一格数的是「run 条数」（同一条关联取消两次
    # 记 2，取消后又重跑成功的关联照样进这一格）⇒ 这一格可以大于 total，不是算错。
    # 恒等式仍是 total = passed + failed + fake_error + not_executed（取消留在未执行里）。
    cancelled: int
    fake_error: int
    executed: int
    executing: int
    # 口径里的「未执行」= total − executed，**含执行中的那部分**（§六 3：queued/running
    # 在执行率里算未执行）。per-link 的 none/executing 两布尔负责把「没跑过」与「跑着」
    # 在明细里分开，汇总不混。
    not_executed: int
    pass_rate: float
    execute_rate: float
    links: list[PlanLinkStatusOut]


# ══════════ 步 4：plan_report / plan_report_item（生成 = 一次性快照） ══════════


class PlanReportCreateIn(BaseModel):
    project_id: str
    plan_id: str
    # 报告名可选：不给就在生成时刻抄计划名（「<计划名> 报告」）。留空不是「没写」——
    # name 列非空，写入方 = plan_report_create，读方 = 列表/详情（判据 1）。
    name: str | None = Field(default=None, min_length=1, max_length=200)


class PlanReportListIn(BaseModel):
    project_id: str
    plan_id: str
    # 页码制（plan_list / plan_link_list 同款裁决：只做页码、不挂 cursor）。
    current: int = Field(default=1, ge=1)
    size: int = Field(default=50, ge=1, le=200)


class PlanReportGetIn(BaseModel):
    project_id: str
    report_id: str


class PlanReportPreviewIn(BaseModel):
    """Phase 1.2：报告预览的入参 = 计划定位（与 PlanStatusIn 同形，不共用类：
    两条端点的参数 schema 各归各，日后一边加筛选不许牵连另一边）。"""

    project_id: str
    plan_id: str


class PlanReportItemListIn(BaseModel):
    """报告明细分页入参（步 5）。

    页码制（plan_report_list / plan_link_list 同款裁决：只做页码、不挂 cursor，
    两种模式并存 = 对「我在哪」给两套真相）；size 上限 200 与 paginate_page 的夹取同尺。
    报告详情端点（GET /plan-reports/{report_id}）**不带**这两个字段——它的形状是
    头 + 全量 items，快照逐字节用例钉的就是它，分页只走这一条新路径。
    """

    project_id: str
    report_id: str
    current: int = Field(default=1, ge=1)
    size: int = Field(default=50, ge=1, le=200)


class PlanReportDeleteIn(BaseModel):
    project_id: str
    report_id: str


class PlanRunDeleteIn(BaseModel):
    """D672：删一条**执行记录**（`run_record` 的一行）。

    与 `PlanReportDeleteIn` 是两回事，别混：那份删的是「一次投递生成的执行容器」，
    本份删的是「容器里的一条记录」。形状不同的一条硬证据是执行中判据：容器可以
    整份删（`plan_report_delete` 没有任何执行中判据，本轮已复验），单条记录**不行**——
    正在跑的 run 被删掉，worker 跑完回来写结果时行已没了，那不是「少一条记录」而是
    一次真实执行静默消失且没有任何回执（用户看到的是「我明明跑了，报告里没有」）。
    所以本份要 409（见 services.py 的 `run_record_delete`）。

    `run_id` 是 `run_record.id`。它**不是** `plan_case_link` 的行 id：
    `PlanReportItem` 压根不存 run 指针（models.py 明写「不存任何 run 指针」），
    所以「删哪条记录」只能由 run 自己的 id 来问，不能从明细行反推。
    """

    project_id: str
    run_id: str


class PlanReportRenameIn(BaseModel):
    """D210：报告改名（MS `/reName` 的同位）。只改 `name` 一个字段。

    报告是**内容快照**（计数/明细/生成时状态全部冻结），`name` 是元数据——MS 允许改名，
    我们此前把「没有 update 服务」当成不可改的整行，改名的需求只能删了重生成（丢快照），
    那是把「内容不可改」错读成「标题也不能改」。本服务只写 name 一列，不碰任何计数/明细，
    updated_at 会随之变（改名是一次真写），快照内容仍逐字节可对。
    """

    project_id: str
    report_id: str
    name: str = Field(min_length=1, max_length=200)


class PlanReportSummaryUpdateIn(BaseModel):
    """Phase 1.2：写报告总结（MS 报告「报告总结」的同位）。只改 `summary` 一列。

    与改名同族：总结是**可编辑元数据**（models.PlanReport docstring：0098 起 updated_at
    的第三个写入方就是它），快照冻结族 = status + 七个计数 + 明细行，从第一天起就不含
    summary——它有源可抄的是那九格，总结在生成时刻根本没有源。

    三态口径 = PlanUpdateIn 的 `*_set` 哨兵先例（本仓未知键静默忽略是全局行为，
    「不带 summary」与「带了但为 null」在 pydantic 层不可区分，必须显式开关注表）：
    - `summary_set` 缺省 False ⇒ 本请求不动 summary（改了个别的字段顺手带上本模型时不误伤）；
    - `summary_set=true` + `summary` 为字符串（含空串）⇒ 写入该值（空串 = 写过但清空）；
    - `summary_set=true` + `summary=null` ⇒ 清空回 NULL（NULL = 还没人写过，两态在
      models docstring 里就是分开定义的，界面上「从未填写」与「填写后清空」要能分辨）。
    """

    project_id: str
    report_id: str
    summary: str | None = Field(default=None, max_length=2000)
    summary_set: bool = False


# ─────────────────────────────────────────────────────────────────────────────
# 缺口②（2026-12-17）：计划评论（plan_comment）schemas。
# 形状照 review/schemas.py:501 ReviewCaseComment* 同族（仓里第三、第四份评论 schema）。
# 与 review 的分工：review 评论挂 (review_id, case_id) 二元归属，计划评论只挂 plan_id
# （评论对象是整个计划，不是计划里的某条用例）。两层嵌套、children 同形递归。
# ─────────────────────────────────────────────────────────────────────────────


class PlanCommentListIn(BaseModel):
    """读某计划的评论树（顶层 + 各自 children）。perm testplan:plan:read。"""

    project_id: str
    plan_id: str


class PlanCommentAddIn(BaseModel):
    """发评论。content 1..5000（与 review/defect/functional 三份评论同尺）。
    parent_id 非空 = 回复某条顶层评论（**只能挂顶层**，不能回复的再回复——两层封顶，
    与 MS 同语义；服务层校验父评论存在且同 plan、且本身是顶层）。"""

    project_id: str
    plan_id: str
    content: str = Field(min_length=1, max_length=5000)
    parent_id: str | None = None


class PlanCommentUpdateIn(BaseModel):
    """改评论正文（仅创建人）。content 1..5000。"""

    project_id: str
    comment_id: str
    content: str = Field(min_length=1, max_length=5000)


class PlanCommentDeleteIn(BaseModel):
    """删评论（仅创建人；父删连子删，应用层同事务）。"""

    project_id: str
    comment_id: str


class PlanCommentOut(BaseModel):
    """评论一行（含 children 两层嵌套）。名字列由服务层从 user 表填（_user_names）。"""

    id: str
    plan_id: str
    parent_id: str | None = None
    content: str
    reply_user_id: str | None = None
    reply_user_name: str | None = None
    created_by: str
    created_by_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None
    children: list[PlanCommentOut] = []


class PlanCommentListOut(BaseModel):
    items: list[PlanCommentOut] = []
    total: int = 0


class PlanCommentBatchOut(BaseModel):
    """删除回执：与 CaseBatchOut / DefectBatchOut / ReviewCaseCommentBatchOut 同义。
    本域没有批量评论面，affected 恒为 1，但形状照金线留齐——四套评论回执不同形就是债。"""

    ok: bool = True
    affected: int = 0


class PlanReportSummaryOut(BaseModel):
    """总结写入回包：只回总结本体与报告定位，不整行回报告头。

    不返回 PlanReportListRowOut 是有意的：写入方只动了 summary 一格，回一整行
    「别的格子也没变」的快照是多余承诺（列表行的重新获取归列表自己的刷新路径）。
    summary 原样回显写入结果，前端据此区分 NULL（未填写）与 ""（已清空）。
    """

    report_id: str
    plan_id: str
    summary: str | None = None
    updated_at: str | None = None


class PlanReportItemOut(BaseModel):
    """报告明细行 = 生成时刻的副本。每个键都是抄下来的值，读取路径零重算、零 join。"""

    id: str
    report_id: str
    link_id: str
    subject_type: str
    subject_id: str
    subject_name: str  # 生成时刻的快照名（此后改用例不动这里）
    env_id: str | None = None  # 生成时刻关联行环境值的副本（此后改绑不动这里）
    executed: bool
    executing: bool
    # 词表与步 3 的 LINK_RESULTS 同一份（none/passed/failed/fake_error）：结论由生成路径从 run_record
    # 现算后**抄进来**（§三 3 那个环在这一刀闭合）——存的是结论与计数，**不是「最近一次 run」那种
    # 需要选择规则的指针**（run_record 同秒无全序，「最近一次 run」这条路不承诺，步 3 判断 1 的 (b) 路）。
    result: str
    # S-2（D683 / 0108）：这份报告**作为执行容器**为这条关联投出去的那一条 run。它同样是
    # 「抄下来的值」（收尾时从 plan_execution_queue 的 (link_id, run_id) 抄），读取路径仍然
    # 零 join、零重算 —— 加这一列没有破坏本模型那句口径。
    # 为 None 有两种含义（都是真话，不是缺数据）：这份报告是事后快照（它不是任何一次投递的
    # 容器）、或这条关联根本没投出去（功能人工执行 / 压测 / handler 抛错）。逐字依据见 0108。
    dispatch_run_id: str | None = None
    # created_at/updated_at 进 payload 不是为了「显示修改时间」（行不可变，二者恒等），
    # 是为了让**快照逐字节断言**读到它们：任何路径碰过某行明细，updated_at 一跳，
    # 前后两次读报告的 payload 就不相等——时间列成了「谁都没动过这行」的证人（判据 2 的
    # 形状本身就消费这两列；判据 1 的读侧由此成立）。
    created_at: str | None = None
    updated_at: str | None = None


class PlanReportOut(BaseModel):
    """报告头 + 明细。数字 = 生成时刻的一份副本（§二 2）：

    pass_rate / execute_rate / not_executed 是**读时从存量计数派生**的纯函数
    （口径逐字 = 步 3 的 PlanStatusOut：分母 = total、空计划 0.0 不是 1.0），
    不是独立存列——存两份会各自漂移的数 = §三 2 那类病。status 是生成时刻
    _plan_display 的快照**列**：之后归档/新 run 都不动它，读取路径不许现算
    （「读取路径改成现算」正是本刀变异自证点名要杀的形状）。
    """

    id: str
    project_id: str
    plan_id: str
    name: str
    status: str
    total: int
    passed: int
    failed: int
    # D325：快照里的误报条数——必须存列（不是派生数）：读路径零现算，历史报告里没有
    # 这一格就无处可报。恒等式 total = passed + failed + fake_error + not_executed。
    # D363：被取消的 **run 条数**——计 total 的分母口径之外单列，不进 executed/passed/failed。
    # 与其余四格不同分母：其余数的是「关联条数」，这一格数的是「run 条数」（同一条关联取消两次
    # 记 2，取消后又重跑成功的关联照样进这一格）⇒ 这一格可以大于 total，不是算错。
    # 恒等式仍是 total = passed + failed + fake_error + not_executed（取消留在未执行里）。
    cancelled: int
    fake_error: int
    executed: int
    executing: int
    not_executed: int
    pass_rate: float
    execute_rate: float
    # Phase 1.2：报告总结（可编辑元数据，与 name 同族；0098 加列，写入方 = plan_report_update）。
    # None = 从未写过 ≠ ""（写过又清空）——两态在 models docstring 里就是分开定义的。
    # 不属于上面冻结的那族计数副本（它们有源可抄、这一格没有源），故不进快照语义的判定族。
    summary: str | None = None
    # R-6（Task 4）：报告详情说得出「这次跑在哪个池」。值来自投递快照 `run_info.resource_pool_name`
    # （投递那一刻的池名副本，池改名/删除不回头动它）。没选池的投递与事后快照报告（run_info
    # 整列 NULL）都是 **None 且键在**——`_dump` 是裸 model_dump() 无 exclude_none（core/service.py:663），
    # 可空字段永远序列化成 null 而不是消失（test_d183_plan_reports.py:259-263 钉的形状）。
    resource_pool_name: str | None = None
    created_by: str | None = None
    created_at: str | None = None
    updated_at: str | None = None
    items: list[PlanReportItemOut]


class PlanReportListRowOut(BaseModel):
    """列表行 = 报告头，**不带 items**（列表不为每行明细付一次查询；明细归详情）。"""

    id: str
    project_id: str
    plan_id: str
    name: str
    status: str
    total: int
    passed: int
    failed: int
    # D363：被取消的 **run 条数**——计 total 的分母口径之外单列，不进 executed/passed/failed。
    # 与其余四格不同分母：其余数的是「关联条数」，这一格数的是「run 条数」（同一条关联取消两次
    # 记 2，取消后又重跑成功的关联照样进这一格）⇒ 这一格可以大于 total，不是算错。
    # 恒等式仍是 total = passed + failed + fake_error + not_executed（取消留在未执行里）。
    cancelled: int
    fake_error: int
    executed: int
    executing: int
    not_executed: int
    pass_rate: float
    execute_rate: float
    # Phase 1.2：与 PlanReportOut.summary 同一列（列表/预览/详情三个读面、一份真相）。
    summary: str | None = None
    # 0135：触发方式（manual/schedule/agent）与执行容器耗时（毫秒）。两格都可空：
    # 存量行 = 当时没记过，前端画「—」，不编默认值。
    trigger_mode: str | None = None
    elapsed_ms: int | None = None
    created_by: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class PlanReportBatchDeleteIn(BaseModel):
    """0135：批量删除计划报告（跨计划报告中心勾选删除）。上限 500 与同族批量同尺。"""

    project_id: str
    report_ids: list[str] = Field(min_length=1, max_length=500)


class PlanReportBatchDeleteOut(BaseModel):
    ok: bool = True
    deleted: int = 0
    skipped: int = 0        # 请求里不属于本项目/已不存在的 id 数（如实报，不静默吞）


class PlanReportComponentsOut(BaseModel):
    """0135：报告内容分区开关树（overview/summary/functional/api/ui/perf）。
    读面固定六键（存量行 components 为 NULL 时回落全开）；写面只改这六键。"""

    report_id: str
    components: dict[str, bool] = Field(default_factory=dict)
    note: str = "六段分区开关（overview/summary/functional/api/ui/perf）；关闭的分区不在报告详情渲染，明细表始终保留"


class PlanReportComponentsUpdateIn(BaseModel):
    project_id: str
    report_id: str
    components: dict[str, bool] = Field(default_factory=dict)


class PlanReportBreakdownRow(BaseModel):
    subject_type: str
    result: str
    executing: bool = False
    count: int = 0


class PlanReportSectionsOut(BaseModel):
    """0135：报告详情分区数据（区块开关 + 快照明细按类型/结论聚合，读路径零 join）。"""

    report_id: str
    components: dict[str, bool] = Field(default_factory=dict)
    breakdown: list[PlanReportBreakdownRow] = Field(default_factory=list)
    note: str = "breakdown 来自 plan_report_item 快照明细，按 subject_type + result + executing 分组计数"


class PlanReportCrossListIn(BaseModel):
    """缺口③：跨计划报告中心（GET /plan-reports）——列**本项目所有计划**的报告，
    不挂 plan_id（那是 plan_report_list 的归属谓词）。MS /test/plan/report/list/
    {goPage}/{pageSize} 的同位：项目内跨计划翻报告，筛选项对齐 MS 的 name /
    testPlanName / creator 三件套（QueryTestPlanReportRequest 的前三个字段）。

    可见性同 plan_report_list：project_id 单谓词（判断 1 的列表侧），归档计划的
    报告不藏（与 plan_list 含归档同尺）。"""

    project_id: str
    # 页码制（plan_report_list / plan_list 同款裁决：只做页码、不挂 cursor）。
    current: int = Field(default=1, ge=1)
    size: int = Field(default=50, ge=1, le=200)
    # 三个筛选项全部可空 = 不过滤；关键词走 LIKE（与 plan_link_list 的 keyword 同尺：
    # 报告名/计划名是展示文本，模糊匹配是对的；标签那种精确集合才用 FIND_IN_SET）。
    name: str | None = None          # 报告名关键词
    test_plan_name: str | None = None  # 所属计划名关键词
    creator: str | None = None       # 创建人姓名关键词（解析后的姓名上打，不是 id）


class PlanReportCrossRowOut(BaseModel):
    """跨计划报告中心行 = 报告头 + 所属计划名 + 创建人姓名。

    与 PlanReportListRowOut 同一份头投影（七个计数 + 两率 + summary），差别只有两列：
    跨计划视图必须能告诉用户「这条报告是哪个计划的、谁建的」——单计划列表里这两格
    是上下文（页头已知计划、创建人列可省），跨计划里它们是行的身份，缺了就分不清行。
    计划名与创建人姓名**一次批量解析**（_user_names + plan_id IN 查询），绝不逐行 join。"""

    id: str
    project_id: str
    plan_id: str
    plan_name: str | None = None      # 所属计划名（计划被删则为 None——报告是快照，孤儿报告仍列得出）
    name: str
    status: str
    total: int
    passed: int
    failed: int
    cancelled: int
    fake_error: int
    executed: int
    executing: int
    not_executed: int
    pass_rate: float
    execute_rate: float
    summary: str | None = None
    trigger_mode: str | None = None
    elapsed_ms: int | None = None
    created_by: str | None = None
    created_by_name: str | None = None  # 创建人姓名（解析失败则 None，前端画 —）
    created_at: str | None = None
    updated_at: str | None = None


class PlanReportExportOut(BaseModel):
    """D230：报告导出的 JSON 载体（content 是自包含 HTML 文本，前端落地为 .html 文件）。

    为什么不是 FileResponse：本仓所有端点都经 @service 注册表（权限矩阵/审计/OpenAPI
    同一张网），raw 路由会漏一张；defect_export 的 CSV 文本载体是同一条先例。
    media_type 由后端给死（text/html; charset=utf-8）：前端只负责 Blob 落地，不猜类型。
    item_count 是**本次实际导出的明细行数**（= 快照明细数，不是计划当下关联数）。
    """

    filename: str
    media_type: str
    content: str
    item_count: int


class PlanPreviewTypeStat(BaseModel):
    """分类型统计一行 = 一个 subject_type 的实时折叠（口径见 services 端 docstring）。"""

    subject_type: str
    total: int
    passed: int
    failed: int
    fake_error: int
    executed: int
    executing: int
    not_executed: int
    # 与 _rates 同式：分母 = 本类型 total，空类型 0.0 不是 1.0（率不在前端重算）。
    pass_rate: float
    execute_rate: float


class PlanReportPreviewOut(BaseModel):
    """Phase 1.2：计划详情「报告预览」屏的回包（MS 报告页同屏信息量的本仓形状）。

    三块数据的**时间语义**不同，回包用形状把它们分开，界面上不许互相冒充：
    - `report`：最近一份**已生成报告**的头（含 summary）。None = 这个计划还没生成过
      报告——是「还没有」，不是 0（分页脚式的假 0 正是验收句要杀的形状）。数字是冻结快照。
    - 分类型统计 + 结果分类 + env_ids：**实时**现算（与 /status 同一个 _aggregate_links
      折叠，plan_status/plan_report_create/本预览三处共用一份代码——两套判定 = 两份真相）。
    - `pool_state`/`pool_note`：资源池/执行器的**诚实占位**，但占的是**一半**的谎外的另一半真话：
      这一格答的是「本批每条对象各自跑在哪台执行器上」（api_test/ui/adb 的执行进程、perf 的
      进程内协程都不把落点记到计划可读的位置，perf 侧先例见
      performance/report_services.py 的 `state="not_collected"` 注）。**它不答、也不许被读成
      「计划没配资源池」**：计划级池绑定是生效的（计划记着池 → 投递前校验 → 投递那一刻把池名
      盖进报告快照），从平台资源池登记表编一个名字上屏仍然禁止（那是给「逐条落点」造假证据）。
      两种「没有」是两句话，`services.py` 的 `_PREVIEW_POOL_NOTE` 旁边记着依据。

    率与 not_executed 全部出自 _rates/同一恒等式（`总数 = 通过 + 失败 + 误报 + 未执行`；
    functional 的 blocked/skip 折进 failed 的口径与 _functional_result 一致，前端不重算）。
    """

    plan_id: str
    project_id: str
    report: PlanReportListRowOut | None = None
    types: list[PlanPreviewTypeStat]
    # 结果分类五格（验收句「测试结果 / 缺陷 / 失败 / 阻塞 / 跳过」的本仓口径）：
    # failed 在上面 report（快照）与 types（实时）里；blocked/skip 只对 functional_case 存在，
    # 直接从 plan_functional_exec 的原始 result 数出来（列表显示原始值、率折进 failed，
    # 与 _functional_result/plan_functional_case_list 的口径同一份）。
    # bug_count = 计划内用例关联的缺陷条数（去重，与 plan_bug_list 同一条 join：
    # 回收站缺陷不计——两处各写一份 join 就是「预览说 3 个、清单页列 2 条」的产房）。
    bug_count: int
    blocked: int
    skipped: int
    # 运行环境：计划关联行里出现过的 env_id（去重、升序）。空列表 = 全部行都「沿用对象默认」
    # （link env_id 为 NULL 的执行语义，见 ENV_INHERIT），不是「环境都有问题」。
    env_ids: list[str]
    pool_state: str
    pool_note: str


class PlanExecuteIn(BaseModel):
    """D225：执行计划（把计划里全部可运行关联对象各投一次 worker）。

    只带定位，不带「只跑某几条」这类子集条件——选择子集是列表勾选批量操作的活，
    与「执行整个计划」是两种意图；混进一个入参会变成两套语义共用一条路径。
    """

    project_id: str
    plan_id: str


class PlanExecuteItemOut(BaseModel):
    """逐关联对象的结果：投递成功给 run_id，没投出去给 reason（人话，可直接上屏）。

    成功与跳过共用一条形状而不是两个数组：页面按关联顺序一排到底，
    「第 3 条为什么没跑」不需要用户在两份列表里对 id。
    """

    link_id: str
    subject_type: str
    subject_id: str
    subject_name: str
    run_id: str | None = None
    reason: str | None = None


class PlanExecuteOut(BaseModel):
    plan_id: str
    submitted: int
    skipped: int
    items: list[PlanExecuteItemOut]
    # R-1 T3（裁决 3.1）：这一次投递建出的**执行容器**（plan_report.id）。零关联计划不建
    # 报告（裁决 12）⇒ 那一趟这一格是 None，不是空串：「没有这一次投递」与「有一份报告但
    # 里面没东西」是两件事，后者该是一个查得到的 id。前端拿它直接跳报告统计页签，
    # 不必再靠「刷新列表找最新一份」猜自己刚投的那一份。
    report_id: str | None = None


class PlanRunTerminalIn(BaseModel):
    """R-1 T3（裁决 8）：run 落终态后问一句「要不要收尾我这批所属的那份报告」。

    **只有 run_id 一个字段**，裁决 4 原本列的七格（project_id/subject_type/subject_id/
    status/report_id/plan_id）全部从 run 行现读。让调用方抄一份事实进 payload 就是造第二份
    会漂的真相，尤其 status —— 调用方抄一个、run 行另有一个时，读侧没有仲裁办法。
    不带 project_id 也不是漏：归属判定由 run 行自己给（行上有 project_id），
    加进来只是把「谁在调」伪装成「谁有权」。
    """

    run_id: str


class PlanRunTerminalOut(BaseModel):
    """收尾结果：三个布尔把「什么都没做」的三种真相分开，它们不是一回事。

    - `handled=False`：这一条 run 与计划报告无关（report_id 为 NULL 的非计划入口，或 run
      行根本不存在）。这是绝大多数 run 的正常形状，不是失败。
    - `handled=True` 且 `finished=False`：报告还挂着 queued/running 的 run，**这次不收尾**
      （四路标记此刻仍为真才是诚实的）。
    - `handled=True` 且 `finished=True`：这批全落终态，队列残留已归 done。

    通知方（`app/shared/plan_terminal.py`）不看返回值也不看异常 —— 裁决 4 把「吞」定在桥里，
    这一格形状是给 T4 的调试入口与将来的 T8 收敛用的。
    """

    handled: bool
    finished: bool
    report_id: str | None = None
