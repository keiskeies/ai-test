"""缺陷域 schemas（D191 服务接线，契约来源 = D190 逐帧对账）。

词表唯一来源是 `models`（`DEFECT_CASE_TYPES` / `PRIORITIES`），这里只生成 pattern，
不抄字面量——与 ui_test/schemas.py 的同一条纪律。
`status` 自 D267 起是**项目级可配置 key**（slug pattern），是否存在由服务层按项目状态图
校验（非法 422 `invalid_status`）；不再在这里写死五态。

**与 MS 的形状差异**（D190 §5，逐条有意不跟）：
- 写操作不用 GET（MS 的 follow/unfollow 是 GET），也不借用 read 位。
- 页码分页保留本仓 `ge=1, le=200`（MS 是 `@Min(5) @Max(500)`）。
- `title` 上限 255（与 MS 前端 maxLength 对齐；MS 后端 `@Size(1,255)` 同值）。
- 不建 `platform` / `platform_bug_id`（不做第三方同步就没人写）；`template_id`/`num`
  已在 D192 交付，不再属于「差异」。
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from app.modules.defect.models import (
    DEFECT_CASE_TYPES,
    DEFECT_SEVERITIES,
    PRIORITIES,
)

_KEY_PATTERN = "^[a-z][a-z0-9_]{0,31}$"
_PRIORITY_PATTERN = "^(" + "|".join(PRIORITIES) + ")$"
_SEVERITY_PATTERN = "^(" + "|".join(DEFECT_SEVERITIES) + ")$"
_CASE_TYPE_PATTERN = "^(" + "|".join(DEFECT_CASE_TYPES) + ")$"

MAX_TAGS = 20
MAX_TAG_LEN = 32


def iso(dt: datetime | None) -> str | None:
    """datetime → 带时区偏移的 ISO；None 透传（第四处同款，合并留给后续重构）。"""
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


def _check_tags(tags: list[str] | None) -> list[str] | None:
    if tags is None:
        return None
    if len(tags) > MAX_TAGS:
        raise ValueError("标签最多 " + str(MAX_TAGS) + " 个")
    out: list[str] = []
    for t in tags:
        if not isinstance(t, str):
            raise ValueError("标签必须是字符串")
        v = t.strip()
        if not v:
            continue
        if len(v) > MAX_TAG_LEN:
            raise ValueError("单个标签最长 " + str(MAX_TAG_LEN) + " 字符")
        out.append(v)
    return out


# ══════════════════════════════ 缺陷本体 ══════════════════════════════
class DefectListIn(BaseModel):
    project_id: str
    # 页码制（D47-b）：缺陷列表是 MS 的 {current,pageSize,total} 形状。
    current: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=200)
    status: str | None = Field(default=None, pattern=_KEY_PATTERN)
    priority: str | None = Field(default=None, pattern=_PRIORITY_PATTERN)
    handle_user_id: str | None = None
    keyword: str | None = Field(default=None, max_length=255)
    tag: str | None = Field(default=None, max_length=MAX_TAG_LEN)
    template_id: str | None = None
    # 0126：对齐 MS 缺陷列表筛选（平台 / 平台状态 / 创建人）
    platform: str | None = Field(default=None, max_length=32)
    platform_status: str | None = Field(default=None, max_length=64)
    created_by: str | None = None
    # 0135：首页「未结」卡下钻用：只返回 status 不在 DEFECT_END_STATUSES 的未结缺陷
    unclosed: bool = False
    recycled: bool = False
    followed_by_me: bool = False
    # D216：高级搜索条件组（JSON 串，形状见 shared/filters.py）。与上面各快捷筛选
    # 并行 AND；空串=没筛选，坏条件 400 且带本页可筛清单。
    filter: str | None = None


class DefectCreateIn(BaseModel):
    project_id: str
    title: str = Field(min_length=1, max_length=255)
    description: str | None = None
    priority: str = Field(default="P2", pattern=_PRIORITY_PATTERN)
    # D280：来源自由文本（MS 是项目可配字典，本仓没有字典表）；严重程度四值词表。
    # 都可不填：未评估就是未评估，不编默认值。
    source: str | None = Field(default=None, max_length=64)
    severity: str | None = Field(default=None, pattern=_SEVERITY_PATTERN)
    # D289：MS v2 新建表单就带「状态」下拉。None = 项目状态图的起始态；
    # 显式值必须是该图里存在的 key（服务层校验，未知 422 invalid_status）。
    status: str | None = Field(default=None, pattern=_KEY_PATTERN)
    handle_user_id: str | None = None
    tags: list[str] = Field(default_factory=list)
    # None = 用场景默认模板；显式 id 必须属于本项目且 scene=bug。
    template_id: str | None = Field(default=None, min_length=1)
    # {field_id: 值}；值按字段类型校验（shared.custom_fields）。
    custom_fields: dict[str, Any] = Field(default_factory=dict)
    # S-1 / D682：执行现场指针（三列一组，见 models.Defect 列注释）。创建时可选：
    # 从报告页失败步「提缺陷」带来，手工建的缺陷不填。run 必须属于本项目且可读，
    # 否则 **404**（不是 422 —— 尺子见 services._check_scene_pointer）。
    source_run_id: str | None = Field(default=None, min_length=1, max_length=36)
    # 填了 run 才可以填步骤；该 step_key 必须是那次 run 真有的步（同样 404）。
    source_step_key: str | None = Field(default=None, min_length=1, max_length=64)
    # ge=0：0 是「非数据集行」的合法值（沿用 run_step_result.row_no 的约定），负数没有意义。
    source_row_no: int | None = Field(default=None, ge=0)

    @field_validator("tags")
    @classmethod
    def _tags(cls, v: list[str]) -> list[str]:
        return _check_tags(v) or []


class DefectUpdateIn(BaseModel):
    """PATCH 语义：None = 不改。

    `handle_user_set` / `description_set` 是「显式传了空值」的声明位（照 ui_test 的
    `module_set` 手法）：`handle_user_id: null` 必须能把处理人清空，而缺省字段不能
    顺手把处理人抹掉。`tags: null` 同样表示不改；清空标签请传 `[]`。
    """

    project_id: str
    defect_id: str
    title: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = None
    description_set: bool = False
    priority: str | None = Field(default=None, pattern=_PRIORITY_PATTERN)
    # D280：`source`/`severity` 的三态同 handle_user_set：不带 = 不改、带 null = 清空。
    source: str | None = Field(default=None, max_length=64)
    source_set: bool = False
    severity: str | None = Field(default=None, pattern=_SEVERITY_PATTERN)
    severity_set: bool = False
    handle_user_id: str | None = None
    handle_user_set: bool = False
    status: str | None = Field(default=None, pattern=_KEY_PATTERN)
    tags: list[str] | None = None
    # None = 不改模板；换了模板则新模板的必填字段必须有值（旧值按 field_id 自动带过去）。
    template_id: str | None = Field(default=None, min_length=1)
    # None = 不改自定义值；{} = 清空（会按新模板的必填规则校验）。
    custom_fields: dict[str, Any] | None = None
    # S-1 / D682：执行现场指针的三态。哨兵名沿用 `handle_user_id` → `handle_user_set`
    # 的既有手法（去掉类型后缀），不是另起一套：`source_run_id` → `source_run_set`、
    # `source_step_key` → `source_step_set`、`source_row_no` → `source_row_no_set`（无后缀可去）。
    # 为什么必须带哨兵而不是「传 null 就清」：前端编辑弹窗会把整个表单回传，其中
    # source_run_id 常常是 null（这缺陷本来没现场）—— 那种 null 是「没改」，
    # 看成「清空」会让任何一次改标题顺手抹掉别人的现场（D679 的假门形状）。
    source_run_id: str | None = Field(default=None, min_length=1, max_length=36)
    source_run_set: bool = False
    source_step_key: str | None = Field(default=None, min_length=1, max_length=64)
    source_step_set: bool = False
    source_row_no: int | None = Field(default=None, ge=0)
    source_row_no_set: bool = False

    @field_validator("tags")
    @classmethod
    def _tags(cls, v: list[str] | None) -> list[str] | None:
        return _check_tags(v)


class DefectGetIn(BaseModel):
    project_id: str
    defect_id: str


class DefectDeleteIn(BaseModel):
    project_id: str
    defect_id: str


class DefectPurgeIn(BaseModel):
    project_id: str
    defect_id: str
    # 彻底删除不可回退：逐字确认标题（照 ui_case_purge）。
    confirm_title: str = Field(min_length=1, max_length=255)


class DefectBatchIn(BaseModel):
    project_id: str
    defect_ids: list[str] = Field(min_length=1, max_length=500)


class DefectBatchUpdateIn(BaseModel):
    """批量编辑 = 标签三态（MS 批量弹窗当前只有「标签」一项，D190 §3）。

    add_tags：追加并去重；clear_tags：清空（忽略 tags）；replace_tags：以 tags 覆盖。
    """

    project_id: str
    defect_ids: list[str] = Field(min_length=1, max_length=500)
    action: Literal["add_tags", "clear_tags", "replace_tags"]
    tags: list[str] = Field(default_factory=list)

    @field_validator("tags")
    @classmethod
    def _tags(cls, v: list[str]) -> list[str]:
        return _check_tags(v) or []


class DefectOut(BaseModel):
    id: str
    num: int
    project_id: str
    template_id: str
    title: str
    description: str | None = None
    status: str
    priority: str
    # D280：来源/严重程度（空 = 未填/未评估）
    source: str | None = None
    severity: str | None = None
    handle_user_id: str | None = None
    handle_user_name: str | None = None
    tags: list[str] = []
    # {field_id: 值}；列表与详情同形（列表批量查，不 N+1）
    custom_fields: dict[str, Any] = {}
    recycled: bool = False
    created_by: str | None = None
    created_by_name: str | None = None
    updated_by: str | None = None
    updated_by_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None
    delete_user: str | None = None
    delete_user_name: str | None = None
    delete_time: str | None = None
    link_count: int = 0
    comment_count: int = 0
    follower_count: int = 0
    followed: bool = False
    # S-1 / D682：执行现场指针（列表与详情同形 —— 列表要能渲染「来自某次执行」并可点）。
    source_run_id: str | None = None
    source_step_key: str | None = None
    source_row_no: int | None = None
    # 缺口⑧：第三方平台身份（空 = 本地缺陷，未同步）。platform = 注册表键；
    # external_key = 平台侧单号；platform_status = 平台侧状态原样（与本地 status 两个轴）。
    platform: str | None = None
    external_key: str | None = None
    platform_status: str | None = None


# ══════════════════════════ S-1 / D682 执行现场卡 ══════════════════════════
# 状态词表提成命名别名，理由是**只抄一份**：services.py 里那五个分支常量
# （SCENE_NONE / SCENE_OK / …）必须与这里的 Literal 逐字相等，否则「服务发了个词表外的状态、
# pydantic 在校验时才炸」会变成运行时 500。别名让这条约束变成 mypy 能查的赋值检查
# （`SCENE_NONE: SceneStatus = "none"` 写错字面量是类型错误，不是线上事故）；
# 而 services 侧再写一遍 `Literal[...]` 就是第二份手抄，早晚一端偷偷扩容。
SceneStatus = Literal["none", "ok", "archived", "missing", "no_perm"]


class DefectSceneIn(BaseModel):
    project_id: str
    defect_id: str


class DefectSceneRun(BaseModel):
    """现场那一次执行的概要 —— 只取缺陷页要显示的，不复制 report_get 的整份投影。

    名字走 run_record.subject_name 的**快照列**：那条边存在的意义就是「对象删了还认得」，
    这里若回头去 join scenario 表，就把它最该扛住的场景让掉了。
    """

    id: str
    subject_type: str
    subject_name: str
    status: str
    trigger: str
    started_at: str | None = None
    finished_at: str | None = None
    elapsed_ms: int | None = None


class DefectSceneStep(BaseModel):
    step_key: str
    row_no: int
    kind: str
    status: str
    subject_name: str | None = None
    elapsed_ms: int | None = None
    # 该步的 request/response/断言/logs。归档步这里是 None（body 随保留期 shed），
    # 与「这步没有 detail」不可区分吗？—— 不：外层 scene_status 已经说了是哪一种。
    detail: dict[str, Any] | None = None


class DefectSceneArtifact(BaseModel):
    step_key: str | None = None
    kind: str
    ref: str
    bytes: int | None = None
    reason: str | None = None


class DefectSceneOut(BaseModel):
    """缺陷详情的「执行现场」卡。**永远 200**，五个状态靠 scene_status 分话。

    为什么不用 404/403 表达那几种：这张卡挂在缺陷详情页上，而这一页的主内容是这个人
    有权看的。用 HTTP 码区分就得让前端去猜「这个 404 是缺陷没有、还是现场没有、还是
    run 被删了」——那正是三态混用（口径纪律：没取到 / 取到为空 / 没权限 是三句话）。

    scene_status 词表（封闭集，前端对每一类各有一句文案，缺一类就有一类画成假空）：
    - `none`     这个缺陷没有执行现场（指针为空）—— 手工建的缺陷就是这个，正常状态；
    - `ok`       现场在，run/step/artifacts 都有值；
    - `archived` 现场已过保留期：run 已转冷表，步骤引用面还在、body 已清
                 （判法与 execution/report_services.py 的冷表回落同一条）；
    - `missing`  指针还在但 run 已被删（零 FK 的必然：删 run 不回头清指针，见 0106）；
    - `no_perm`  指针在、run 也在，但这个人没有 api:run:read —— **前端不渲染这张卡**，
                 不是置灰、不是空态（无权限的内容不渲染是全站口径）。
    """

    scene_status: Literal["none", "ok", "archived", "missing", "no_perm"]
    source_run_id: str | None = None
    source_step_key: str | None = None
    source_row_no: int | None = None
    # 缺口⑧：第三方平台身份（空 = 本地缺陷，未同步）。platform = 注册表键；
    # external_key = 平台侧单号；platform_status = 平台侧状态原样（与本地 status 两个轴）。
    platform: str | None = None
    external_key: str | None = None
    platform_status: str | None = None
    run: DefectSceneRun | None = None
    step: DefectSceneStep | None = None
    artifacts: list[DefectSceneArtifact] = []


class DefectExistsOut(BaseModel):
    exists: bool


class DefectBatchOut(BaseModel):
    ok: bool = True
    affected: int = 0


# ══════════════════════════════ 关联用例 ══════════════════════════════
class DefectLinkListIn(BaseModel):
    project_id: str
    defect_id: str


class DefectLinkAddIn(BaseModel):
    project_id: str
    defect_id: str
    case_type: str = Field(pattern=_CASE_TYPE_PATTERN)
    case_ids: list[str] = Field(min_length=1, max_length=200)


class DefectLinkRemoveIn(BaseModel):
    project_id: str
    defect_id: str
    link_id: str


class DefectLinkCandidateIn(BaseModel):
    project_id: str
    defect_id: str
    case_type: str = Field(pattern=_CASE_TYPE_PATTERN)
    keyword: str | None = Field(default=None, max_length=200)
    current: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=200)


class DefectLinkOut(BaseModel):
    id: str
    defect_id: str
    case_type: str
    case_id: str
    # 用例名与存在性由读侧按类型解析；对象被删后不隐藏关联行，而是诚实标 missing。
    case_name: str | None = None
    case_exists: bool = True
    # D1077：只读 join 回执（不进关联行、不落库）。对象缺失时四个字段一律 null。
    priority: str | None = None
    module_id: str | None = None
    module_path: str | None = None
    project_name: str | None = None
    created_by: str | None = None
    created_at: str | None = None


class DefectLinkListOut(BaseModel):
    items: list[DefectLinkOut] = []
    total: int = 0


class DefectLinkAddOut(BaseModel):
    created: int = 0
    skipped: int = 0


class DefectCaseOption(BaseModel):
    id: str
    name: str
    status: str | None = None


class DefectCaseOptionOut(BaseModel):
    items: list[DefectCaseOption] = []
    total: int = 0


# ══════════════════════════════ 评论 ══════════════════════════════
class DefectCommentListIn(BaseModel):
    project_id: str
    defect_id: str


class DefectCommentAddIn(BaseModel):
    project_id: str
    defect_id: str
    content: str = Field(min_length=1, max_length=5000)
    parent_id: str | None = None


class DefectCommentGetIn(BaseModel):
    project_id: str
    comment_id: str


class DefectCommentUpdateIn(BaseModel):
    project_id: str
    comment_id: str
    content: str = Field(min_length=1, max_length=5000)


class DefectCommentDeleteIn(BaseModel):
    project_id: str
    comment_id: str


class DefectCommentOut(BaseModel):
    id: str
    defect_id: str
    parent_id: str | None = None
    content: str
    reply_user_id: str | None = None
    reply_user_name: str | None = None
    created_by: str
    created_by_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None
    children: list[DefectCommentOut] = []


class DefectCommentListOut(BaseModel):
    items: list[DefectCommentOut] = []
    total: int = 0


# ══════════════════════════════ 关注 ══════════════════════════════
class DefectFollowIn(BaseModel):
    project_id: str
    defect_id: str


class DefectFollowOut(BaseModel):
    following: bool
    follower_count: int = 0


# ══════════════════════════════ 导出 ══════════════════════════════
class DefectExportIn(BaseModel):
    project_id: str
    defect_ids: list[str] | None = Field(default=None, max_length=500)
    # 0126：导出字段选择（MS IssueExportFieldSelect）；None/空 = 全部固定列，按请求顺序输出。
    columns: list[str] | None = Field(default=None, max_length=50)


class DefectExportColumnsIn(BaseModel):
    project_id: str


class DefectExportColumn(BaseModel):
    key: str
    label: str


class DefectExportColumnsOut(BaseModel):
    columns: list[DefectExportColumn] = []


class DefectExportOut(BaseModel):
    """CSV 文本由前端落地为文件；`notes` 如实报未导出项（沿用 api_export 形状）。"""

    filename: str
    content: str
    exported: int = 0
    notes: list[str] = []


# ══════════════════════════════ 状态流转（D267）══════════════════════════
class DefectFlowGetIn(BaseModel):
    project_id: str


class DefectFlowStatusIn(BaseModel):
    key: str = Field(pattern=_KEY_PATTERN)
    name: str = Field(min_length=1, max_length=32)
    is_start: bool = False
    is_end: bool = False


class DefectFlowEdgeIn(BaseModel):
    from_key: str = Field(pattern=_KEY_PATTERN)
    to_key: str = Field(pattern=_KEY_PATTERN)


class DefectFlowIn(BaseModel):
    """整份替换项目的缺陷状态图；空表保存即回到默认图（请用 reset）。"""

    project_id: str
    statuses: list[DefectFlowStatusIn] = Field(min_length=1, max_length=20)
    transitions: list[DefectFlowEdgeIn] = Field(default_factory=list, max_length=200)


class DefectFlowResetIn(BaseModel):
    project_id: str


class DefectFlowStatusOut(BaseModel):
    key: str
    name: str
    is_start: bool
    is_end: bool


class DefectFlowEdgeOut(BaseModel):
    from_key: str
    to_key: str


class DefectFlowOut(BaseModel):
    project_id: str
    customized: bool
    # D271：图从哪来——project / org / default（界面据此提示「继承组织模板」）。
    source: str = "default"
    start_key: str
    statuses: list[DefectFlowStatusOut] = []
    transitions: list[DefectFlowEdgeOut] = []


# ── D271 组织级状态流模板（MS: OrganizationStatusFlowSetting）────────────────
class OrgDefectFlowGetIn(BaseModel):
    org_id: str


class OrgDefectFlowIn(BaseModel):
    org_id: str
    statuses: list[DefectFlowStatusIn] = Field(min_length=1, max_length=20)
    transitions: list[DefectFlowEdgeIn] = Field(default_factory=list, max_length=200)


class OrgDefectFlowResetIn(BaseModel):
    org_id: str


class OrgDefectFlowOut(BaseModel):
    org_id: str
    customized: bool
    start_key: str
    statuses: list[DefectFlowStatusOut] = []
    transitions: list[DefectFlowEdgeOut] = []


# ══════════ F-10 反查轴：用例 → 挂着它的缺陷 ══════════
# 口径逐字对齐计划轴 `testplan/schemas.py` 的 PlanCaseRefs*（count 永远照报、
# 明细按读位给不给），只是那边按 subject_ids 批量、这边按单条对象（理由见 In 的注释）。
class DefectCaseReferencesIn(BaseModel):
    """HTTP 面是**单条查询**（scalar `case_id`），刻意不是 `case_ids: list`。

    路由由注册表投影而来，`core/service.py:568-591` 把 GET 的 payload 字段摊成 query
    参数，而 FastAPI 把「注解是序列 + 有默认值」的字段当**请求体**（GET 没有体 ⇒ 值静默
    停在默认值），必填 list 则连 query 参数都登记不上。写出来会得到一条「路由存在但永远
    读不到入参」的路由 —— 同一个坑在 `ui_test/schemas.py:630-641` 已实测记录过一次，
    批量口径一律住 `http=None` 的内部件（`ui_case_refs` / `scenario_case_refs` 同构）。
    本轮没有批量消费方（抽屉一次只问一个对象，见 `web/src/api/references.ts`），不预建。
    """

    project_id: str
    # 词表外当场 422（pattern 由 DEFECT_CASE_TYPES 生成，不抄字面量）。刻意不静默回空桶：
    # 空桶会被调用方读成「没有缺陷挂着它，放心删」，那是比 422 危险得多的静默漏拦
    # （计划轴 plan_case_refs 同一判断，`testplan/services.py:1733-1741`）。
    case_type: str = Field(pattern=_CASE_TYPE_PATTERN)
    case_id: str


class DefectCaseRefItem(BaseModel):
    defect_id: str
    # 项目内人读编号（100001 起，`models.py:120` 是 `Mapped[int]`）。前端列表 ID 列画它、
    # 不画裸 uuid —— 与缺陷列表 `defect_list` 的 ID 列同一个数（D192 口径）。
    # **类型裁定：保持 int，不许改成 str。** 本面承诺按 num 升序输出（判据④：越早提的越靠前，
    # `services.py::_defect_ref_rows` 用 tuple 自然序排），写成 str 会让排序变成字典序 ——
    # num 从 100001 起、理论上可长到 6 位以上（`project_num_next` 单调取号，项目内不复用），
    # 字典序下 `"100002" < "99999"`，「越早的越靠前」这条承诺当场翻掉。测试侧的比对同样是
    # JSON 整数（`tests/test_f10_defect_review_refs.py` 的 `test_defect_axis_reader_gets_details`）。
    num: int
    title: str
    # 原样输出工作流码值（DEFECT_STATUSES 或项目自定义 key，D267 起）；中文由前端词表翻，
    # 查不到就渲染原文，后端不编中文（`web/src/shared/*Vocab.ts` 同一纪律）。
    status: str


class DefectCaseReferencesOut(BaseModel):
    items: list[DefectCaseRefItem] = Field(default_factory=list)
    # **永远照报**：被隐瞒时 items 为空但 total 是真数。「有 3 个缺陷挂着它」和
    # 「没缺陷挂着它」是两个必须分得开的结论，把前者画成后者会放人删掉被引用的用例。
    total: int = 0
    # 有引用但说不出是谁（缺 `defect:defect:read`）→ True。「查不到是哪个」要说出口，
    # 不能退化成「没挂着」这种会让人误删的假安慰（`_plan_ref_groups` 原话）。
    details_hidden: bool = False

# ══════════════════════════ 缺口⑧：第三方缺陷平台 ══════════════════════════


class DefectPlatformOut(BaseModel):
    """一个已注册平台的展示位（defect_platform_list 的行）。"""
    name: str
    label: str
    configured: bool  # 平台配置（platform_url/token）是否已存（kv_setting 有行）


class DefectPlatformListIn(BaseModel):
    """平台列表入参：只要 project_id（列表是目录，不需要指定平台）。"""
    project_id: str


class DefectPlatformListOut(BaseModel):
    items: list[DefectPlatformOut] = Field(default_factory=list)


class DefectPlatformConfigIn(BaseModel):
    """平台配置写入（存 kv_setting，表名反射，不 import schedule 的 ORM）。

    project_id 必填（项目级配置：不同项目可连不同平台实例）；platform 必须是
    注册表里的名字；platform_url/token/project_key 是适配器的三个配置项。
    """
    project_id: str
    platform: str = Field(min_length=1, max_length=32)
    platform_url: str = Field(default="", max_length=500)
    token: str = Field(default="", max_length=500)
    project_key: str = Field(default="", max_length=128)


class DefectPlatformConfigOut(BaseModel):
    project_id: str
    platform: str
    platform_url: str
    project_key: str
    # token 不回显（安全：写进去就再也不出来）；configured 告诉前端「配没配过」。
    configured: bool


class DefectPlatformSyncIn(BaseModel):
    """触发一次同步（defect_platform_sync）。project_id + platform 必填。
    0126：可选 since（增量起点，ISO 时间串），透传给适配器 sync_issues(since=...)。"""
    project_id: str
    platform: str = Field(min_length=1, max_length=32)
    since: str | None = Field(default=None, max_length=64)


class DefectPlatformSyncOut(BaseModel):
    """一次同步的结果摘要。适配器尚未接入真实平台时 scanned/created/updated/skipped 为 0。"""
    platform: str
    synced: int
    # 平台适配器仍是占位（当前 jira/tapd/zentao/azure_devops 均未发真 HTTP）。
    stub: bool = True
    # 0126：同步结果分解（真实计数；stub 适配器返回空清单时全 0，不伪报）
    scanned: int = 0
    created: int = 0
    updated: int = 0
    skipped: int = 0


class DefectPlatformTransition(BaseModel):
    """平台侧一条状态转移边（来自适配器 transitions()）。"""

    from_key: str
    to_key: str


class DefectPlatformTransitionsIn(BaseModel):
    project_id: str
    defect_id: str


class DefectPlatformTransitionsOut(BaseModel):
    """缺陷详情「平台状态流转」只读面。

    诚实口径：平台状态（platform_status）是同步时落库的平台原样值；可用流转边来自适配器
    transitions()——一期适配器是占位骨架（未接真实平台），返回空列表时 transitions 为空，
    前端只展示已同步的平台状态与「暂无可流转」说明，不提供假的下拉。
    """

    defect_id: str
    platform: str | None = None
    external_key: str | None = None
    platform_status: str | None = None
    configured: bool = False
    transitions: list[DefectPlatformTransition] = []
    note: str = "transitions 来自平台适配器；占位适配器（未接真实平台）返回空列表时不提供流转入口"
